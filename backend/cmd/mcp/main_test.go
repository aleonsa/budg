package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwt"

	"github.com/aleonsa/budg/backend/internal/mcpserver"
)

func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve free port: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	return addr
}

func TestServeAllRunsBothListenersAndShutsDownCleanly(t *testing.T) {
	addr1 := freeAddr(t)
	addr2 := freeAddr(t)

	srv1 := &http.Server{
		Addr: addr1,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("private"))
		}),
	}
	srv2 := &http.Server{
		Addr: addr2,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("public"))
		}),
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- serveAll(ctx, []namedServer{
			{name: "private", srv: srv1},
			{name: "public", srv: srv2},
		}, 5*time.Second, slog.New(slog.DiscardHandler))
	}()

	client := &http.Client{Timeout: time.Second}
	waitGet := func(url, want string) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			resp, err := client.Get(url)
			if err == nil {
				body, _ := io.ReadAll(resp.Body)
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK && string(body) == want {
					return
				}
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %s to return %q", url, want)
	}

	waitGet("http://"+addr1, "private")
	waitGet("http://"+addr2, "public")

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("serveAll returned error on clean shutdown: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for serveAll shutdown")
	}
}

func TestServeAllCleansUpWhenSecondBindFails(t *testing.T) {
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer occupied.Close()

	addr1 := freeAddr(t)
	srv1 := &http.Server{Addr: addr1, Handler: http.NewServeMux()}
	srv2 := &http.Server{Addr: occupied.Addr().String(), Handler: http.NewServeMux()}

	err = serveAll(context.Background(), []namedServer{
		{name: "private", srv: srv1},
		{name: "public", srv: srv2},
	}, 2*time.Second, slog.New(slog.DiscardHandler))
	if err == nil {
		t.Fatal("expected bind error for occupied address")
	}

	// The first address must have been closed so it can be rebound immediately.
	ln, err := net.Listen("tcp", addr1)
	if err != nil {
		t.Fatalf("first listener was not closed on bind failure: %v", err)
	}
	_ = ln.Close()
}

func TestLoadVerifierRetriesUntilJWKSAvailable(t *testing.T) {
	prevMin, prevMax, prevLoad := jwksRetryMin, jwksRetryMax, newKeyOption
	t.Cleanup(func() { jwksRetryMin, jwksRetryMax, newKeyOption = prevMin, prevMax, prevLoad })
	jwksRetryMin, jwksRetryMax = time.Millisecond, 5*time.Millisecond

	attempts := 0
	newKeyOption = func(context.Context, string) (jwt.ParseOption, error) {
		attempts++
		if attempts < 3 {
			return nil, errors.New("jwks unavailable")
		}
		return jwt.WithValidate(true), nil
	}

	dst := &mcpserver.DeferredVerifier{}
	done := make(chan struct{})
	go func() {
		loadVerifier(t.Context(), mcpserver.Config{OAuthJWKSURL: "https://example.test/jwks.json"}, dst, slog.New(slog.DiscardHandler))
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("loadVerifier did not finish")
	}
	if !dst.Ready() || attempts != 3 {
		t.Fatalf("ready = %v after %d attempts, want ready after 3", dst.Ready(), attempts)
	}
}

func TestLoadVerifierStopsWhenContextCancelled(t *testing.T) {
	prevMin, prevLoad := jwksRetryMin, newKeyOption
	t.Cleanup(func() { jwksRetryMin, newKeyOption = prevMin, prevLoad })
	jwksRetryMin = time.Hour
	newKeyOption = func(context.Context, string) (jwt.ParseOption, error) {
		return nil, errors.New("jwks unavailable")
	}

	ctx, cancel := context.WithCancel(t.Context())
	dst := &mcpserver.DeferredVerifier{}
	done := make(chan struct{})
	go func() {
		loadVerifier(ctx, mcpserver.Config{}, dst, slog.New(slog.DiscardHandler))
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("loadVerifier ignored cancellation")
	}
	if dst.Ready() {
		t.Fatal("verifier ready without a JWKS")
	}
}
