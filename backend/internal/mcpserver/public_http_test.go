package mcpserver

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jwt"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aleonsa/budg/backend/internal/auth"
)

const (
	testPublicResourceURL = "https://mcp-budg.example.com/mcp"
	testExpectedPRMURL    = "https://mcp-budg.example.com/.well-known/oauth-protected-resource/mcp"
	testOAuthIssuer       = "https://project.supabase.co/auth/v1"
	testAllowedClientID   = "claude-oauth-client"
	testOtherUserID       = "99999999-9999-4999-8999-999999999999"
)

type oauthTestFixture struct {
	privateKey jwk.Key
	handler    http.Handler
	server     *mcp.Server
	verifier   *auth.Verifier
	logs       *bytes.Buffer
}

func newOAuthTestFixture(t *testing.T) oauthTestFixture {
	t.Helper()

	rawKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate ec key: %v", err)
	}
	priv, err := jwk.Import(rawKey)
	if err != nil {
		t.Fatalf("import private key: %v", err)
	}
	if err := priv.Set(jwk.KeyIDKey, "test-es256-key"); err != nil {
		t.Fatalf("set kid: %v", err)
	}
	if err := priv.Set(jwk.AlgorithmKey, jwa.ES256()); err != nil {
		t.Fatalf("set alg: %v", err)
	}
	pub, err := priv.PublicKey()
	if err != nil {
		t.Fatalf("derive public key: %v", err)
	}
	pubSet := jwk.NewSet()
	if err := pubSet.AddKey(pub); err != nil {
		t.Fatalf("add public key: %v", err)
	}
	jwksJSON, err := json.Marshal(pubSet)
	if err != nil {
		t.Fatalf("marshal jwks: %v", err)
	}

	jwksServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(jwksJSON)
	}))
	t.Cleanup(jwksServer.Close)

	jwksCtx, cancelJWKS := context.WithCancel(context.Background())
	t.Cleanup(cancelJWKS)

	keyOption, err := auth.NewCachedKeyOption(jwksCtx, jwksServer.URL)
	if err != nil {
		t.Fatalf("NewCachedKeyOption: %v", err)
	}
	verifier := auth.NewVerifier(keyOption, auth.Config{
		Issuer:   testOAuthIssuer,
		Audience: "authenticated",
	})

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))

	server, err := New(Options{
		Store:  &fakeStore{},
		UserID: testUserID,
		Now:    func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) },
		Logger: logger,
	})
	if err != nil {
		t.Fatalf("mcpserver.New: %v", err)
	}

	handler, err := NewPublicHandler(PublicHandlerOptions{
		Server:           server,
		Verifier:         verifier,
		ResourceURL:      testPublicResourceURL,
		Issuer:           testOAuthIssuer,
		UserID:           testUserID,
		AllowedClientIDs: []string{testAllowedClientID},
		Logger:           logger,
	})
	if err != nil {
		t.Fatalf("NewPublicHandler: %v", err)
	}

	return oauthTestFixture{
		privateKey: priv,
		handler:    handler,
		server:     server,
		verifier:   verifier,
		logs:       &logBuf,
	}
}

func (f oauthTestFixture) signToken(t *testing.T, customize func(*jwt.Builder) *jwt.Builder) string {
	t.Helper()
	b := jwt.NewBuilder().
		Issuer(testOAuthIssuer).
		Audience([]string{"authenticated"}).
		Subject(testUserID).
		Claim("client_id", testAllowedClientID).
		Claim("email", "sensitive-user@example.com").
		IssuedAt(time.Now()).
		Expiration(time.Now().Add(time.Hour))
	if customize != nil {
		b = customize(b)
	}
	tok, err := b.Build()
	if err != nil {
		t.Fatalf("build token: %v", err)
	}
	signed, err := jwt.Sign(tok, jwt.WithKey(jwa.ES256(), f.privateKey))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return string(signed)
}

func postToolsList(handler http.Handler, authHeader string) *httptest.ResponseRecorder {
	const body = `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestPublicMCPEndpointAcceptsValidOAuthToken(t *testing.T) {
	f := newOAuthTestFixture(t)
	token := f.signToken(t, nil)

	rec := postToolsList(f.handler, "Bearer "+token)
	if rec.Code != http.StatusOK {
		t.Fatalf("tools/list status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "list_accounts") {
		t.Fatalf("tools/list body missing expected tool: %s", rec.Body.String())
	}

	// Verify full MCP Streamable HTTP client handshake and ListTools over HTTP.
	ts := httptest.NewServer(f.handler)
	defer ts.Close()
	transport := &mcp.StreamableClientTransport{
		Endpoint:   ts.URL + "/mcp",
		HTTPClient: &http.Client{Transport: bearerRoundTripper{token: token}},
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "claude-test", Version: "0"}, nil).Connect(context.Background(), transport, nil)
	if err != nil {
		t.Fatalf("client connect: %v", err)
	}
	defer session.Close()
	listed, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}
	if len(listed.Tools) == 0 {
		t.Fatal("ListTools returned no tools")
	}
}

func TestPublicMCPEndpointAcceptsTokenWithinClockSkew(t *testing.T) {
	f := newOAuthTestFixture(t)
	token := f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
		return b.IssuedAt(time.Now().Add(-time.Hour)).Expiration(time.Now().Add(-15 * time.Second))
	})

	rec := postToolsList(f.handler, "Bearer "+token)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 within 30s skew; body = %s", rec.Code, rec.Body.String())
	}
}

func TestPublicMCPEndpointRejectsInvalidAndUnauthorizedRequests(t *testing.T) {
	f := newOAuthTestFixture(t)

	// Build an HS256 token.
	hsTok, err := jwt.NewBuilder().
		Issuer(testOAuthIssuer).
		Audience([]string{"authenticated"}).
		Subject(testUserID).
		Claim("client_id", testAllowedClientID).
		IssuedAt(time.Now()).
		Expiration(time.Now().Add(time.Hour)).
		Build()
	if err != nil {
		t.Fatalf("build hs256 token: %v", err)
	}
	hsSigned, err := jwt.Sign(hsTok, jwt.WithKey(jwa.HS256(), []byte("symmetric-secret-key")))
	if err != nil {
		t.Fatalf("sign hs256 token: %v", err)
	}

	// Build a token signed by a different ES256 key not in JWKS.
	otherRawKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate other ec key: %v", err)
	}
	otherPriv, err := jwk.Import(otherRawKey)
	if err != nil {
		t.Fatalf("import other key: %v", err)
	}
	_ = otherPriv.Set(jwk.KeyIDKey, "test-es256-key")
	otherSigned, err := jwt.Sign(hsTok, jwt.WithKey(jwa.ES256(), otherPriv))
	if err != nil {
		t.Fatalf("sign with other key: %v", err)
	}

	// Token without exp claim.
	noExpTok, err := jwt.NewBuilder().
		Issuer(testOAuthIssuer).
		Audience([]string{"authenticated"}).
		Subject(testUserID).
		Claim("client_id", testAllowedClientID).
		IssuedAt(time.Now()).
		Build()
	if err != nil {
		t.Fatalf("build no-exp token: %v", err)
	}
	noExpSigned, err := jwt.Sign(noExpTok, jwt.WithKey(jwa.ES256(), f.privateKey))
	if err != nil {
		t.Fatalf("sign no-exp token: %v", err)
	}

	cases := map[string]string{
		"missing header":        "",
		"wrong scheme":          "Basic " + testToken,
		"empty bearer":          "Bearer ",
		"static MCP_AUTH_TOKEN": "Bearer " + testToken,
		"expired past skew": "Bearer " + f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
			return b.IssuedAt(time.Now().Add(-2 * time.Hour)).Expiration(time.Now().Add(-2 * time.Minute))
		}),
		"missing exp": "Bearer " + string(noExpSigned),
		"bad issuer": "Bearer " + f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
			return b.Issuer("https://evil.example.com/auth/v1")
		}),
		"bad audience": "Bearer " + f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
			return b.Audience([]string{"anon"})
		}),
		"hs256 token":         "Bearer " + string(hsSigned),
		"unknown signing key": "Bearer " + string(otherSigned),
	}

	wantMetadata := `resource_metadata="` + testExpectedPRMURL + `"`
	for name, authHeader := range cases {
		t.Run(name, func(t *testing.T) {
			rec := postToolsList(f.handler, authHeader)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("status = %d, want 401; body = %s", rec.Code, rec.Body.String())
			}
			wwwAuth := rec.Header().Get("WWW-Authenticate")
			if !strings.HasPrefix(wwwAuth, "Bearer ") || !strings.Contains(wwwAuth, wantMetadata) {
				t.Fatalf("WWW-Authenticate = %q, want Bearer with %s", wwwAuth, wantMetadata)
			}
		})
	}
}

func TestPublicMCPEndpointRejectsForbiddenSubOrClientID(t *testing.T) {
	f := newOAuthTestFixture(t)

	// Token with no client_id (Supabase app session JWT).
	noClientTok, err := jwt.NewBuilder().
		Issuer(testOAuthIssuer).
		Audience([]string{"authenticated"}).
		Subject(testUserID).
		Claim("email", "sensitive-user@example.com").
		IssuedAt(time.Now()).
		Expiration(time.Now().Add(time.Hour)).
		Build()
	if err != nil {
		t.Fatalf("build no-client token: %v", err)
	}
	noClientSigned, err := jwt.Sign(noClientTok, jwt.WithKey(jwa.ES256(), f.privateKey))
	if err != nil {
		t.Fatalf("sign no-client token: %v", err)
	}

	cases := map[string]string{
		"missing client_id": string(noClientSigned),
		"non-string client_id": f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
			return b.Claim("client_id", 12345)
		}),
		"disallowed client_id": f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
			return b.Claim("client_id", "untrusted-client-id")
		}),
		"other sub": f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
			return b.Subject(testOtherUserID)
		}),
	}

	for name, tok := range cases {
		t.Run(name, func(t *testing.T) {
			rec := postToolsList(f.handler, "Bearer "+tok)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403; body = %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestPublicProtectedResourceMetadataExactJSON(t *testing.T) {
	f := newOAuthTestFixture(t)
	const wantJSON = `{"resource":"https://mcp-budg.example.com/mcp","authorization_servers":["https://project.supabase.co/auth/v1"],"bearer_methods_supported":["header"]}`

	for _, path := range []string{
		"/.well-known/oauth-protected-resource",
		"/.well-known/oauth-protected-resource/mcp",
	} {
		t.Run("GET "+path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			f.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
				t.Fatalf("Content-Type = %q, want application/json", ct)
			}
			got := strings.TrimSpace(rec.Body.String())
			if got != wantJSON {
				t.Fatalf("PRM body =\n%s\nwant:\n%s", got, wantJSON)
			}
		})

		t.Run("OPTIONS "+path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			f.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodOptions, path, nil))
			if rec.Code != http.StatusNoContent {
				t.Fatalf("status = %d, want 204", rec.Code)
			}
		})

		t.Run("POST "+path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			f.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, nil))
			if rec.Code != http.StatusMethodNotAllowed {
				t.Fatalf("status = %d, want 405", rec.Code)
			}
		})
	}
}

func TestPublicHandlerReturns404ForUnlistedRoutes(t *testing.T) {
	f := newOAuthTestFixture(t)

	for _, path := range []string{
		"/",
		"/healthz",
		"/readyz",
		"/v1/accounts",
		"/.well-known/openid-configuration",
		"/.well-known/oauth-protected-resource/other",
		"/mcp/extra",
	} {
		rec := httptest.NewRecorder()
		f.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET %s: status = %d, want 404", path, rec.Code)
		}
	}
}

func TestPublicOAuthLogsGenericReasonWithoutSecrets(t *testing.T) {
	f := newOAuthTestFixture(t)
	badIssToken := f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
		return b.Issuer("https://evil.example.com/auth/v1")
	})
	otherSubToken := f.signToken(t, func(b *jwt.Builder) *jwt.Builder {
		return b.Subject(testOtherUserID)
	})

	_ = postToolsList(f.handler, "Bearer "+badIssToken)
	_ = postToolsList(f.handler, "Bearer "+otherSubToken)

	logged := f.logs.String()
	if !strings.Contains(logged, "reason=invalid") {
		t.Errorf("expected reason=invalid in logs, got: %s", logged)
	}
	if !strings.Contains(logged, "reason=forbidden") {
		t.Errorf("expected reason=forbidden in logs, got: %s", logged)
	}
	for _, secret := range []string{badIssToken, otherSubToken, testOtherUserID, testAllowedClientID, "sensitive-user@example.com"} {
		if strings.Contains(logged, secret) {
			t.Errorf("logs leaked sensitive value %q: %s", secret, logged)
		}
	}
}

func TestPrivateListenerUnchangedByPublicOAuth(t *testing.T) {
	f := newOAuthTestFixture(t)
	privateHandler := NewHandler(f.server, testToken, func(context.Context) error { return nil }, slog.New(slog.DiscardHandler))

	// Private listener still rejects an OAuth JWT and accepts the static token.
	oauthJWT := f.signToken(t, nil)
	if rec := postToolsList(privateHandler, "Bearer "+oauthJWT); rec.Code != http.StatusUnauthorized {
		t.Fatalf("private listener accepted OAuth JWT: status = %d, want 401", rec.Code)
	}
	if rec := postToolsList(privateHandler, "Bearer "+testToken); rec.Code != http.StatusOK {
		t.Fatalf("private listener rejected static token: status = %d, want 200", rec.Code)
	}
	// Private listener still serves health probes and does not expose PRM.
	for path, want := range map[string]int{
		"/healthz":                              http.StatusOK,
		"/readyz":                               http.StatusOK,
		"/.well-known/oauth-protected-resource": http.StatusNotFound,
	} {
		rec := httptest.NewRecorder()
		privateHandler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != want {
			t.Errorf("private GET %s: status = %d, want %d", path, rec.Code, want)
		}
	}
}

func TestNewPublicHandlerValidatesOptions(t *testing.T) {
	f := newOAuthTestFixture(t)
	keyOpt := jwt.WithKeySet(jwk.NewSet())
	verifier := auth.NewVerifier(keyOpt, auth.Config{Issuer: testOAuthIssuer, Audience: "authenticated"})

	valid := func() PublicHandlerOptions {
		return PublicHandlerOptions{
			Server:           f.server,
			Verifier:         verifier,
			ResourceURL:      testPublicResourceURL,
			Issuer:           testOAuthIssuer,
			UserID:           testUserID,
			AllowedClientIDs: []string{testAllowedClientID},
		}
	}

	cases := map[string]func(*PublicHandlerOptions){
		"nil server":       func(o *PublicHandlerOptions) { o.Server = nil },
		"nil verifier":     func(o *PublicHandlerOptions) { o.Verifier = nil },
		"bad resource url": func(o *PublicHandlerOptions) { o.ResourceURL = "http://insecure.example.com/mcp" },
		"bad issuer":       func(o *PublicHandlerOptions) { o.Issuer = "http://insecure.example.com/auth/v1" },
		"empty user id":    func(o *PublicHandlerOptions) { o.UserID = "" },
		"empty client ids": func(o *PublicHandlerOptions) { o.AllowedClientIDs = nil },
		"blank client id":  func(o *PublicHandlerOptions) { o.AllowedClientIDs = []string{"  "} },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			opts := valid()
			mutate(&opts)
			if _, err := NewPublicHandler(opts); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestPublicMCPEndpointAcceptsLoopbackTunnelWithPublicHost(t *testing.T) {
	f := newOAuthTestFixture(t)
	token := f.signToken(t, nil)

	// A tunnel such as cloudflared may connect over loopback while forwarding
	// the public Host header; DNS-rebinding protection must not reject it.
	const body = `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
	req.Host = "mcp-budg.example.com"
	req = req.WithContext(context.WithValue(req.Context(), http.LocalAddrContextKey,
		&net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 8082}))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	f.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
}

func TestPublicMCPEndpointReturns503UntilVerifierReady(t *testing.T) {
	f := newOAuthTestFixture(t)
	deferred := &DeferredVerifier{}
	handler, err := NewPublicHandler(PublicHandlerOptions{
		Server:           f.server,
		Verifier:         deferred,
		ResourceURL:      testPublicResourceURL,
		Issuer:           testOAuthIssuer,
		UserID:           testUserID,
		AllowedClientIDs: []string{testAllowedClientID},
	})
	if err != nil {
		t.Fatalf("NewPublicHandler: %v", err)
	}
	token := f.signToken(t, nil)

	rec := postToolsList(handler, "Bearer "+token)
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("before ready: status = %d retry-after = %q, want 503 with Retry-After", rec.Code, rec.Header().Get("Retry-After"))
	}

	// Metadata does not depend on the JWKS and stays available.
	prm := httptest.NewRecorder()
	handler.ServeHTTP(prm, httptest.NewRequest(http.MethodGet, "/.well-known/oauth-protected-resource/mcp", nil))
	if prm.Code != http.StatusOK {
		t.Fatalf("PRM before ready: status = %d, want 200", prm.Code)
	}

	deferred.Set(f.verifier)
	if rec := postToolsList(handler, "Bearer "+token); rec.Code != http.StatusOK {
		t.Fatalf("after ready: status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
}
