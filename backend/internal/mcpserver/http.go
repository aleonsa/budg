package mcpserver

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	mcpauth "github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/aleonsa/budg/backend/internal/auth"
)

func newStreamableHandler(server *mcp.Server, logger *slog.Logger, disableLocalhostProtection bool) http.Handler {
	return mcp.NewStreamableHTTPHandler(
		func(*http.Request) *mcp.Server { return server },
		&mcp.StreamableHTTPOptions{
			Stateless:                  true,
			Logger:                     logger,
			DisableLocalhostProtection: disableLocalhostProtection,
		},
	)
}

// NewHandler serves the MCP endpoint at /mcp behind the bearer token, plus two
// unauthenticated probes that reveal nothing about the data: /healthz (process
// liveness) and /readyz (database reachability).
//
// The transport is stateless: no session survives in memory, so a restart (for
// example the planned reboot of the home server) never strands a client with a
// stale session id.
func NewHandler(server *mcp.Server, authToken string, ping func(context.Context) error, logger *slog.Logger) http.Handler {
	streamable := newStreamableHandler(server, logger, false)

	mux := http.NewServeMux()
	mux.Handle("/mcp", requireBearer(authToken, streamable))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		w.Header().Set("Content-Type", "application/json")
		if err := ping(ctx); err != nil {
			logger.Warn("readiness check failed")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"status":"unavailable"}`))
			return
		}
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	return mux
}

// PublicHandlerOptions configures the public OAuth-protected MCP HTTP handler.
type PublicHandlerOptions struct {
	Server *mcp.Server
	// Verifier validates Supabase access tokens. If it also implements
	// Ready() bool (see DeferredVerifier), /mcp answers 503 until it is ready.
	Verifier         ClaimsVerifier
	ResourceURL      string
	Issuer           string
	UserID           string
	AllowedClientIDs []string
	Logger           *slog.Logger
}

// NewPublicHandler serves only the OAuth-protected /mcp endpoint and the two
// RFC 9728 Protected Resource Metadata paths. Every other route (including
// /healthz and /readyz) returns 404. It never accepts the static bearer token.
func NewPublicHandler(opts PublicHandlerOptions) (http.Handler, error) {
	if opts.Server == nil {
		return nil, errors.New("server is required")
	}
	if v, ok := opts.Verifier.(*auth.Verifier); opts.Verifier == nil || (ok && v == nil) {
		return nil, errors.New("verifier is required")
	}
	resourceURL, err := parsePublicResourceURL(opts.ResourceURL)
	if err != nil {
		return nil, errors.New("valid https resource URL with path /mcp is required")
	}
	if !isValidHTTPSURL(opts.Issuer, false) {
		return nil, errors.New("valid https issuer URL is required")
	}
	if opts.UserID == "" {
		return nil, errors.New("user id is required")
	}
	allowedClients := make(map[string]struct{}, len(opts.AllowedClientIDs))
	for _, id := range opts.AllowedClientIDs {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			return nil, errors.New("allowed client IDs must not contain empty values")
		}
		allowedClients[trimmed] = struct{}{}
	}
	if len(allowedClients) == 0 {
		return nil, errors.New("at least one allowed client ID is required")
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}

	prmURL := fmt.Sprintf("%s://%s/.well-known/oauth-protected-resource%s", resourceURL.Scheme, resourceURL.Host, resourceURL.Path)
	prmHandler := mcpauth.ProtectedResourceMetadataHandler(&oauthex.ProtectedResourceMetadata{
		Resource:               opts.ResourceURL,
		AuthorizationServers:   []string{opts.Issuer},
		BearerMethodsSupported: []string{"header"},
	})

	// The tunnel may reach this listener over loopback with a public Host
	// header. DNS-rebinding protection targets unauthenticated local servers;
	// here every /mcp request is authenticated with OAuth first.
	streamable := newStreamableHandler(opts.Server, logger, true)
	oauthMiddleware := requireOAuth(opts.Verifier, prmURL, opts.UserID, allowedClients, logger)

	ready := func() bool { return true }
	if r, ok := opts.Verifier.(interface{ Ready() bool }); ok {
		ready = r.Ready
	}

	mux := http.NewServeMux()
	mux.Handle("/mcp", requireReady(ready, oauthMiddleware(streamable)))
	mux.Handle("/.well-known/oauth-protected-resource", prmHandler)
	mux.Handle("/.well-known/oauth-protected-resource/mcp", prmHandler)
	return mux, nil
}
