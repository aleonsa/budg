// Package auth verifies Supabase-issued JWTs using the project's JWKS and
// exposes the authenticated user through the request context. Identity always
// comes from the verified token; handlers never trust a client-supplied user.
package auth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/lestrrat-go/httprc/v3"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jwt"
)

// User is the verified identity extracted from a Supabase access token.
type User struct {
	ID    string
	Email string
}

// Claims holds the verified user identity and OAuth token metadata extracted
// from a Supabase access token.
type Claims struct {
	User     User
	ClientID string
	// IsOAuthClient is true when the token carries a non-empty client_id claim
	// of any type, i.e. it was issued to a third-party OAuth client. null or ""
	// is treated as a normal session so a GoTrue quirk can't lock out the app.
	IsOAuthClient bool
	Expiration    time.Time
}

type contextKey struct{}

var userContextKey = contextKey{}

// ErrNoUser is returned when the context carries no authenticated user.
var ErrNoUser = errors.New("no authenticated user in context")

// Verifier validates access tokens against a JWKS and enforces issuer,
// audience, signature, and expiration.
type Verifier struct {
	keyOption jwt.ParseOption
	issuer    string
	audience  string
}

// Config holds the verification parameters resolved from environment.
type Config struct {
	Issuer   string
	Audience string
}

// NewVerifier builds a verifier from a key-bearing parse option such as
// jwt.WithKeySet. Callers supply the trusted JWKS; symmetric secrets are never
// accepted because no HS* key is ever provided.
func NewVerifier(keyOption jwt.ParseOption, cfg Config) *Verifier {
	return &Verifier{keyOption: keyOption, issuer: cfg.Issuer, audience: cfg.Audience}
}

// initialFetchTimeout bounds the first JWKS download.
var initialFetchTimeout = 10 * time.Second

// NewCachedKeyOption builds a jwk.Cache-backed key option that refreshes the
// JWKS on its own schedule so the process never blocks a request on network I/O
// after the initial fetch.
func NewCachedKeyOption(ctx context.Context, jwksURL string) (jwt.ParseOption, error) {
	cache, err := jwk.NewCache(ctx, httprc.NewClient())
	if err != nil {
		return nil, fmt.Errorf("create jwks cache: %w", err)
	}
	// Register waits for the first successful fetch and does not return on a
	// failed one, so bound the initial fetch; ctx still owns the cache.
	fetchCtx, cancel := context.WithTimeout(ctx, initialFetchTimeout)
	defer cancel()
	if err := cache.Register(fetchCtx, jwksURL); err != nil {
		return nil, fmt.Errorf("register jwks url: %w", err)
	}
	if _, err := cache.Refresh(fetchCtx, jwksURL); err != nil {
		return nil, fmt.Errorf("initial jwks refresh: %w", err)
	}
	set, err := cache.CachedSet(jwksURL)
	if err != nil {
		return nil, fmt.Errorf("cached jwks set: %w", err)
	}
	return jwt.WithKeySet(set), nil
}

// VerifyClaims parses and validates a raw token string, returning the verified
// user identity along with OAuth client_id and expiration claims.
func (v *Verifier) VerifyClaims(_ context.Context, raw string) (Claims, error) {
	token, err := jwt.Parse([]byte(raw),
		v.keyOption,
		jwt.WithValidate(true),
		jwt.WithIssuer(v.issuer),
		jwt.WithAudience(v.audience),
		jwt.WithAcceptableSkew(30*time.Second),
	)
	if err != nil {
		return Claims{}, fmt.Errorf("verify token: %w", err)
	}

	sub, ok := token.Subject()
	if !ok || sub == "" {
		return Claims{}, errors.New("token has no subject")
	}

	claims := Claims{
		User: User{ID: sub},
	}
	var email string
	if err := token.Get("email", &email); err == nil {
		claims.User.Email = email
	}
	var rawClientID any
	if err := token.Get("client_id", &rawClientID); err == nil {
		claims.IsOAuthClient = rawClientID != nil && rawClientID != ""
	}
	var clientID string
	if err := token.Get("client_id", &clientID); err == nil {
		claims.ClientID = clientID
	}
	if exp, ok := token.Expiration(); ok {
		claims.Expiration = exp
	}
	return claims, nil
}

// Verify parses and validates a raw token string, returning the user identity.
func (v *Verifier) Verify(ctx context.Context, raw string) (User, error) {
	claims, err := v.VerifyClaims(ctx, raw)
	if err != nil {
		return User{}, err
	}
	return claims.User, nil
}

// Middleware returns HTTP middleware that rejects requests without a valid
// bearer token and stores the verified user in the request context.
func (v *Verifier) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := bearerToken(r)
		if err != nil {
			writeUnauthorized(w)
			return
		}

		claims, err := v.VerifyClaims(r.Context(), raw)
		// Tokens issued to third-party OAuth clients (e.g. the Claude MCP
		// connector) are only valid for budg-mcp, never for the REST API.
		if err != nil || claims.IsOAuthClient {
			writeUnauthorized(w)
			return
		}
		user := claims.User

		next.ServeHTTP(w, r.WithContext(ContextWithUser(r.Context(), user)))
	})
}

// FromContext returns the authenticated user stored by the middleware.
func FromContext(ctx context.Context) (User, error) {
	user, ok := ctx.Value(userContextKey).(User)
	if !ok {
		return User{}, ErrNoUser
	}
	return user, nil
}

// ContextWithUser stores a verified user in the context. The middleware uses it
// after verification; it is also the composition point for future onboarding
// flows and handler tests that need an authenticated context.
func ContextWithUser(ctx context.Context, user User) context.Context {
	return context.WithValue(ctx, userContextKey, user)
}

func bearerToken(r *http.Request) (string, error) {
	header := r.Header.Get("Authorization")
	if header == "" {
		return "", errors.New("missing authorization header")
	}
	const prefix = "Bearer "
	if len(header) <= len(prefix) || !strings.EqualFold(header[:len(prefix)], prefix) {
		return "", errors.New("authorization header is not a bearer token")
	}
	token := strings.TrimSpace(header[len(prefix):])
	if token == "" {
		return "", errors.New("bearer token is empty")
	}
	return token, nil
}

func writeUnauthorized(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = w.Write([]byte(`{"error":{"code":"unauthorized","message":"a valid access token is required"}}`))
}
