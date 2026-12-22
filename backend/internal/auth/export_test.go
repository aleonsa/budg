package auth

import "time"

// SetInitialFetchTimeoutForTest shortens the first JWKS download timeout.
func SetInitialFetchTimeoutForTest(d time.Duration) (restore func()) {
	prev := initialFetchTimeout
	initialFetchTimeout = d
	return func() { initialFetchTimeout = prev }
}
