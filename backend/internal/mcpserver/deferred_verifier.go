package mcpserver

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"

	"github.com/aleonsa/budg/backend/internal/auth"
)

// ClaimsVerifier validates an access token and returns its claims.
type ClaimsVerifier interface {
	VerifyClaims(ctx context.Context, raw string) (auth.Claims, error)
}

var errVerifierNotReady = errors.New("token verifier not ready")

// DeferredVerifier lets the public listener start before the JWKS has been
// fetched, so a Supabase outage at boot never takes down the private listener.
// Until Set is called, /mcp answers 503 (see requireReady).
type DeferredVerifier struct {
	v atomic.Pointer[auth.Verifier]
}

// Set installs the loaded verifier. Safe for concurrent use.
func (d *DeferredVerifier) Set(v *auth.Verifier) { d.v.Store(v) }

// Ready reports whether a verifier has been installed.
func (d *DeferredVerifier) Ready() bool { return d.v.Load() != nil }

// VerifyClaims delegates to the installed verifier.
func (d *DeferredVerifier) VerifyClaims(ctx context.Context, raw string) (auth.Claims, error) {
	v := d.v.Load()
	if v == nil {
		return auth.Claims{}, errVerifierNotReady
	}
	return v.VerifyClaims(ctx, raw)
}

func requireReady(ready func() bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ready() {
			w.Header().Set("Retry-After", "10")
			http.Error(w, "authorization temporarily unavailable", http.StatusServiceUnavailable)
			return
		}
		next.ServeHTTP(w, r)
	})
}
