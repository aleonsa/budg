// Command mcp serves Budg's data and tools to MCP clients over streamable
// HTTP. It is meant to run on a private network (Tailscale) behind a static
// bearer token; see docs/mcp-server.md.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	// The runtime image has no zoneinfo, so MCP_TIMEZONE needs the embedded copy.
	_ "time/tzdata"

	"github.com/aleonsa/budg/backend/internal/agent"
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

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           mcpserver.NewHandler(server, cfg.AuthToken, pool.Ping, logger),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      cfg.ToolTimeout + 15*time.Second,
		IdleTimeout:       120 * time.Second,
	}

	serverErr := make(chan error, 1)
	go func() {
		logger.Info("mcp server starting", "addr", srv.Addr, "environment", cfg.Environment, "writes_enabled", cfg.EnableWrites, "toolsets", cfg.Toolsets)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErr <- err
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case err := <-serverErr:
		return err
	case <-stop:
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	logger.Info("mcp server shutting down")
	return srv.Shutdown(shutdownCtx)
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
