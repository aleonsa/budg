// Command mcp serves Budg's data and tools to MCP clients over streamable
// HTTP. It serves a private Tailscale listener behind a static bearer token
// and, when MCP_PUBLIC_ADDR is configured, a separate OAuth-only public
// listener; see docs/mcp-server.md.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	// The runtime image has no zoneinfo, so MCP_TIMEZONE needs the embedded copy.
	_ "time/tzdata"

	"github.com/aleonsa/budg/backend/internal/agent"
	"github.com/aleonsa/budg/backend/internal/auth"
	"github.com/aleonsa/budg/backend/internal/mcpserver"
	"github.com/aleonsa/budg/backend/internal/store"
)

const version = "0.1.0"

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe /healthz on the local port and exit (used by the container HEALTHCHECK)")
	flag.Parse()

	if *healthcheck {
		if err := probe(os.Getenv("PORT")); err != nil {
			fmt.Fprintln(os.Stderr, "healthcheck failed")
			os.Exit(1)
		}
		return
	}

	cfg, err := mcpserver.LoadConfig(os.Getenv)
	if err != nil {
		slog.Error("configuration is invalid", "error", err)
		os.Exit(1)
	}
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: cfg.LogLevel}))
	if err := run(cfg, logger); err != nil {
		logger.Error("server failed", "error", err)
		os.Exit(1)
	}
}

func run(cfg mcpserver.Config, logger *slog.Logger) error {
	pool, err := store.NewPostgresPool(context.Background(), cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	var confirmer *agent.Confirmer
	if cfg.EnableWrites {
		confirmer, err = agent.NewConfirmer(cfg.ConfirmationSecret, cfg.ConfirmationTTL)
		if err != nil {
			return err
		}
	}

	server, err := mcpserver.New(mcpserver.Options{
		Store:        store.NewAgentStore(pool),
		Confirmer:    confirmer,
		UserID:       cfg.UserID,
		EnableWrites: cfg.EnableWrites,
		Toolsets:     cfg.Toolsets,
		Location:     cfg.Location,
		ToolTimeout:  cfg.ToolTimeout,
		Logger:       logger,
		Version:      version,
	})
	if err != nil {
		return err
	}

	privateSrv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           mcpserver.NewHandler(server, cfg.AuthToken, pool.Ping, logger),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      cfg.ToolTimeout + 15*time.Second,
		IdleTimeout:       120 * time.Second,
	}

	servers := []namedServer{
		{
			name: "private",
			srv:  privateSrv,
			onStart: func() {
				logger.Info("mcp server starting", "addr", privateSrv.Addr, "environment", cfg.Environment, "writes_enabled", cfg.EnableWrites, "toolsets", cfg.Toolsets)
			},
		},
	}

	if cfg.PublicAddr != "" {
		jwksCtx, cancelJWKS := context.WithCancel(context.Background())
		defer cancelJWKS()

		// Load the JWKS in the background: a Supabase outage at boot must not
		// stop the private Tailscale listener. /mcp answers 503 until ready.
		verifier := &mcpserver.DeferredVerifier{}
		go loadVerifier(jwksCtx, cfg, verifier, logger)

		publicHandler, err := mcpserver.NewPublicHandler(mcpserver.PublicHandlerOptions{
			Server:           server,
			Verifier:         verifier,
			ResourceURL:      cfg.PublicResourceURL,
			Issuer:           cfg.OAuthIssuer,
			UserID:           cfg.UserID,
			AllowedClientIDs: cfg.OAuthClientIDs,
			Logger:           logger,
		})
		if err != nil {
			return err
		}
		publicSrv := &http.Server{
			Addr:              cfg.PublicAddr,
			Handler:           publicHandler,
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       15 * time.Second,
			WriteTimeout:      cfg.ToolTimeout + 15*time.Second,
			IdleTimeout:       120 * time.Second,
		}
		servers = append(servers, namedServer{
			name: "public",
			srv:  publicSrv,
			onStart: func() {
				logger.Info("mcp public oauth server starting", "addr", publicSrv.Addr)
			},
		})
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	return serveAll(ctx, servers, 20*time.Second, logger)
}

// Overridable in tests.
var (
	jwksRetryMin = 2 * time.Second
	jwksRetryMax = time.Minute
	newKeyOption = auth.NewCachedKeyOption
)

// loadVerifier fetches the JWKS, retrying with exponential backoff until it
// succeeds or ctx is cancelled, then installs the verifier.
func loadVerifier(ctx context.Context, cfg mcpserver.Config, dst *mcpserver.DeferredVerifier, logger *slog.Logger) {
	wait := jwksRetryMin
	for {
		attemptCtx, cancelAttempt := context.WithCancel(ctx)
		keyOption, err := newKeyOption(attemptCtx, cfg.OAuthJWKSURL)
		if err == nil {
			// attemptCtx owns the JWKS refresh loop and lives until ctx ends.
			context.AfterFunc(ctx, cancelAttempt)
			dst.Set(auth.NewVerifier(keyOption, auth.Config{
				Issuer:   cfg.OAuthIssuer,
				Audience: "authenticated",
			}))
			logger.Info("mcp public oauth verifier ready")
			return
		}
		cancelAttempt()
		logger.Warn("mcp public oauth jwks unavailable, retrying", "retry_in", wait)
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = min(wait*2, jwksRetryMax)
	}
}

type namedServer struct {
	name    string
	srv     *http.Server
	onStart func()
}

func serveAll(ctx context.Context, servers []namedServer, shutdownTimeout time.Duration, logger *slog.Logger) error {
	listeners := make([]net.Listener, 0, len(servers))
	for _, s := range servers {
		ln, err := net.Listen("tcp", s.srv.Addr)
		if err != nil {
			for _, open := range listeners {
				_ = open.Close()
			}
			return fmt.Errorf("listen %s server: %w", s.name, err)
		}
		listeners = append(listeners, ln)
	}

	serverErr := make(chan error, len(servers))
	var wg sync.WaitGroup
	for i, s := range servers {
		ln := listeners[i]
		wg.Add(1)
		go func(s namedServer, ln net.Listener) {
			defer wg.Done()
			if s.onStart != nil {
				s.onStart()
			}
			if err := s.srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				serverErr <- fmt.Errorf("%s server: %w", s.name, err)
			}
		}(s, ln)
	}

	var runErr error
	select {
	case err := <-serverErr:
		runErr = err
	case <-ctx.Done():
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	logger.Info("mcp server shutting down")

	var errs []error
	if runErr != nil {
		errs = append(errs, runErr)
	}
	for _, s := range servers {
		if err := s.srv.Shutdown(shutdownCtx); err != nil {
			errs = append(errs, fmt.Errorf("shutdown %s server: %w", s.name, err))
		}
	}
	wg.Wait()
	return errors.Join(errs...)
}

func probe(port string) error {
	if port == "" {
		port = "8081"
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("unexpected status %d", resp.StatusCode)
	}
	return nil
}
