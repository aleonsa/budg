package mcpserver

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"log/slog"
	"net/http"
	"strings"
	"time"

	mcpauth "github.com/modelcontextprotocol/go-sdk/auth"

	"github.com/aleonsa/budg/backend/internal/auth"
)

const (
	bearerPrefix   = "Bearer "
	oauthClockSkew = 30 * time.Second
)

// requireBearer rejects every request that does not carry the configured
// static token. Both sides are hashed first so the comparison is constant time
// and independent of the token length.
func requireBearer(token string, next http.Handler) http.Handler {
	want := sha256.Sum256([]byte(token))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get("Authorization")
		if !strings.HasPrefix(header, bearerPrefix) {
			unauthorized(w)
			return
		}
		got := sha256.Sum256([]byte(strings.TrimPrefix(header, bearerPrefix)))
		if subtle.ConstantTimeCompare(got[:], want[:]) != 1 {
			unauthorized(w)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="budg-mcp"`)
	http.Error(w, "unauthorized", http.StatusUnauthorized)
}

// requireOAuth validates a Supabase-issued OAuth JWT using the shared JWKS
// verifier and enforces that both client_id and sub match the configured
// allowlists. Missing or invalid tokens return 401 with WWW-Authenticate
// pointing to the PRM document; valid tokens with a disallowed client_id or
// sub return 403.
func requireOAuth(
	verifier *auth.Verifier,
	resourceMetadataURL string,
	expectedUserID string,
	allowedClients map[string]struct{},
	logger *slog.Logger,
) func(http.Handler) http.Handler {
	tokenVerifier := func(ctx context.Context, raw string, _ *http.Request) (*mcpauth.TokenInfo, error) {
		claims, err := verifier.VerifyClaims(ctx, raw)
		if err != nil || claims.Expiration.IsZero() {
			logger.Warn("oauth request rejected", "reason", "invalid")
			// Return ErrInvalidToken directly so RequireBearerToken never echoes
			// internal JWT parser errors in the HTTP response body.
			return nil, mcpauth.ErrInvalidToken
		}
		return &mcpauth.TokenInfo{
			UserID:     claims.User.ID,
			Expiration: claims.Expiration,
			Extra: map[string]any{
				"client_id": claims.ClientID,
			},
		}, nil
	}

	bearerMiddleware := mcpauth.RequireBearerToken(tokenVerifier, &mcpauth.RequireBearerTokenOptions{
		ResourceMetadataURL: resourceMetadataURL,
		ClockSkew:           oauthClockSkew,
	})

	return func(next http.Handler) http.Handler {
		authorize := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			info := mcpauth.TokenInfoFromContext(r.Context())
			if info == nil {
				logger.Warn("oauth request rejected", "reason", "invalid")
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			clientID, _ := info.Extra["client_id"].(string)
			if _, ok := allowedClients[clientID]; !ok || clientID == "" {
				logger.Warn("oauth request rejected", "reason", "forbidden")
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			if subtle.ConstantTimeCompare([]byte(info.UserID), []byte(expectedUserID)) != 1 {
				logger.Warn("oauth request rejected", "reason", "forbidden")
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
		return bearerMiddleware(authorize)
	}
}
