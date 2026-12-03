package mcpserver

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const testToken = "0123456789abcdef0123456789abcdef-token"

func newTestHandler(t *testing.T, ping func(context.Context) error) http.Handler {
	t.Helper()
	server, err := New(Options{Store: &fakeStore{}, UserID: testUserID, Now: func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) }})
	if err != nil {
		t.Fatal(err)
	}
	return NewHandler(server, testToken, ping, slog.New(slog.DiscardHandler))
}

func TestMCPEndpointRequiresBearerToken(t *testing.T) {
	handler := newTestHandler(t, func(context.Context) error { return nil })
	const initialize = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}`

	do := func(authorization string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(initialize))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if authorization != "" {
			req.Header.Set("Authorization", authorization)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	for name, header := range map[string]string{
		"missing":      "",
		"wrong scheme": "Basic " + testToken,
		"wrong token":  "Bearer " + testToken + "x",
		"empty bearer": "Bearer ",
	} {
		rec := do(header)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: status = %d, want 401", name, rec.Code)
		}
		if rec.Header().Get("WWW-Authenticate") == "" {
			t.Errorf("%s: missing WWW-Authenticate header", name)
		}
	}

	if rec := do("Bearer " + testToken); rec.Code != http.StatusOK {
		t.Fatalf("valid token: status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestEndToEndOverHTTP(t *testing.T) {
	ts := httptest.NewServer(newTestHandler(t, func(context.Context) error { return nil }))
	defer ts.Close()

	transport := &mcp.StreamableClientTransport{
		Endpoint:   ts.URL + "/mcp",
		HTTPClient: &http.Client{Transport: bearerRoundTripper{token: testToken}},
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil).Connect(context.Background(), transport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "list_accounts", Arguments: map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError {
		t.Fatalf("list_accounts returned an error: %+v", decodeResult(t, result))
	}
}

type bearerRoundTripper struct{ token string }

func (b bearerRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	clone.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(clone)
}

func TestProbesAreUnauthenticated(t *testing.T) {
	healthy := newTestHandler(t, func(context.Context) error { return nil })
	broken := newTestHandler(t, func(context.Context) error { return errors.New("db down") })

	for path, tc := range map[string]struct {
		handler http.Handler
		want    int
	}{
		"/healthz": {broken, http.StatusOK},
		"/readyz":  {healthy, http.StatusOK},
	} {
		rec := httptest.NewRecorder()
		tc.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != tc.want {
			t.Errorf("%s: status = %d, want %d", path, rec.Code, tc.want)
		}
	}

	rec := httptest.NewRecorder()
	broken.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("/readyz with a failing database: status = %d, want 503", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "db down") {
		t.Error("/readyz leaked the underlying error")
	}
}
