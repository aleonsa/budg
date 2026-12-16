package mcpserver

import (
	"slices"
	"strings"
	"testing"
)

func baseEnv() map[string]string {
	return map[string]string{
		"DATABASE_URL":   "postgres://budg_api:secret@db.example.com:5432/postgres?sslmode=verify-full",
		"MCP_AUTH_TOKEN": strings.Repeat("t", 32),
		"MCP_USER_ID":    "421d22c6-1f2f-465f-aaf8-27ffcbfcb920",
	}
}

func load(env map[string]string) (Config, error) {
	return LoadConfig(func(key string) string { return env[key] })
}

func TestLoadConfigDefaults(t *testing.T) {
	cfg, err := load(baseEnv())
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != "8081" || cfg.EnableWrites || cfg.Location.String() != "America/Mexico_City" || !slices.Equal(cfg.Toolsets, allToolsets) {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
}

func TestLoadConfigToolsets(t *testing.T) {
	tests := map[string]struct {
		raw  string
		want []string
	}{
		"default when empty":     {"", allToolsets},
		"whitespace default":     {"   ", allToolsets},
		"explicit core":          {"core", []string{ToolsetCore}},
		"multiple with spaces":   {"core, planning, cards", []string{ToolsetCore, ToolsetPlanning, ToolsetCards}},
		"case and deduplication": {"CORE,planning,core,LOANS,admin", []string{ToolsetCore, ToolsetPlanning, ToolsetLoans, ToolsetAdmin}},
		"empty future group":     {"cards", []string{ToolsetCards}},
	}
	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			env := baseEnv()
			env["MCP_TOOLSETS"] = tc.raw
			cfg, err := load(env)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !slices.Equal(cfg.Toolsets, tc.want) {
				t.Fatalf("toolsets = %v, want %v", cfg.Toolsets, tc.want)
			}
		})
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	tests := map[string]map[string]string{
		"missing database url":      {"DATABASE_URL": ""},
		"non-postgres database url": {"DATABASE_URL": "mysql://u:p@h/db"},
		"short auth token":          {"MCP_AUTH_TOKEN": "short"},
		"missing auth token":        {"MCP_AUTH_TOKEN": ""},
		"bad user id":               {"MCP_USER_ID": "not-a-uuid"},
		"bad port":                  {"PORT": "99999"},
		"bad environment":           {"APP_ENV": "staging"},
		"bad writes flag":           {"MCP_ENABLE_WRITES": "maybe"},
		"writes without secret":     {"MCP_ENABLE_WRITES": "true"},
		"writes with short secret":  {"MCP_ENABLE_WRITES": "true", "MCP_CONFIRMATION_SECRET": "short"},
		"ttl out of range":          {"MCP_CONFIRMATION_TTL_SECONDS": "5"},
		"timeout out of range":      {"MCP_TOOL_TIMEOUT_SECONDS": "0"},
		"bad timezone":              {"MCP_TIMEZONE": "Mars/Base"},
		"unknown toolset":           {"MCP_TOOLSETS": "core,unknown"},
		"trailing comma toolset":    {"MCP_TOOLSETS": "core,"},
		"empty entry toolset":       {"MCP_TOOLSETS": "core,,planning"},
		"production without verify": {"APP_ENV": "production", "DATABASE_URL": "postgres://u:p@h:5432/db?sslmode=require"},
	}
	for name, override := range tests {
		t.Run(name, func(t *testing.T) {
			env := baseEnv()
			for k, v := range override {
				env[k] = v
			}
			_, err := load(env)
			if err == nil {
				t.Fatal("expected an error")
			}
			// Credentials must never be echoed back in an error message.
			for _, secret := range []string{"secret@", env["MCP_AUTH_TOKEN"]} {
				if secret != "" && strings.Contains(err.Error(), secret) {
					t.Fatalf("error leaks a credential: %v", err)
				}
			}
		})
	}
}

func TestLoadConfigEnablesWritesWithSecret(t *testing.T) {
	env := baseEnv()
	env["MCP_ENABLE_WRITES"] = "true"
	env["MCP_CONFIRMATION_SECRET"] = strings.Repeat("s", 20)
	cfg, err := load(env)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.EnableWrites || len(cfg.ConfirmationSecret) != 20 {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func basePublicEnv() map[string]string {
	env := baseEnv()
	env["MCP_PUBLIC_ADDR"] = ":8082"
	env["MCP_PUBLIC_RESOURCE_URL"] = "https://mcp-budg.example.com/mcp"
	env["MCP_OAUTH_ISSUER"] = "https://project.supabase.co/auth/v1"
	env["MCP_OAUTH_JWKS_URL"] = "https://project.supabase.co/auth/v1/.well-known/jwks.json"
	env["MCP_OAUTH_CLIENT_IDS"] = "claude-client-id"
	return env
}

func TestLoadConfigPublicDisabledIgnoresOAuthVars(t *testing.T) {
	env := baseEnv()
	env["MCP_PUBLIC_ADDR"] = "   "
	env["MCP_PUBLIC_RESOURCE_URL"] = "not-a-url"
	env["MCP_OAUTH_ISSUER"] = "http://insecure"
	env["MCP_OAUTH_JWKS_URL"] = "ftp://invalid"
	env["MCP_OAUTH_CLIENT_IDS"] = ",,"

	cfg, err := load(env)
	if err != nil {
		t.Fatalf("unexpected error when MCP_PUBLIC_ADDR is empty: %v", err)
	}
	if cfg.PublicAddr != "" || cfg.PublicResourceURL != "" || cfg.OAuthIssuer != "" || cfg.OAuthJWKSURL != "" || len(cfg.OAuthClientIDs) != 0 {
		t.Fatalf("expected empty public config when disabled, got %+v", cfg)
	}
}

func TestLoadConfigPublicEnabled(t *testing.T) {
	env := basePublicEnv()
	env["MCP_PUBLIC_ADDR"] = " 127.0.0.1:8082 "
	env["MCP_OAUTH_CLIENT_IDS"] = " client-a , client-b , client-a "

	cfg, err := load(env)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.PublicAddr != "127.0.0.1:8082" {
		t.Fatalf("PublicAddr = %q, want 127.0.0.1:8082", cfg.PublicAddr)
	}
	if cfg.PublicResourceURL != "https://mcp-budg.example.com/mcp" {
		t.Fatalf("PublicResourceURL = %q", cfg.PublicResourceURL)
	}
	if cfg.OAuthIssuer != "https://project.supabase.co/auth/v1" {
		t.Fatalf("OAuthIssuer = %q", cfg.OAuthIssuer)
	}
	if cfg.OAuthJWKSURL != "https://project.supabase.co/auth/v1/.well-known/jwks.json" {
		t.Fatalf("OAuthJWKSURL = %q", cfg.OAuthJWKSURL)
	}
	if !slices.Equal(cfg.OAuthClientIDs, []string{"client-a", "client-b"}) {
		t.Fatalf("OAuthClientIDs = %v, want [client-a client-b]", cfg.OAuthClientIDs)
	}
}

func TestLoadConfigPublicRejectsInvalidValues(t *testing.T) {
	tests := map[string]struct {
		key     string
		val     string
		wantVar string
	}{
		"addr missing port":         {"MCP_PUBLIC_ADDR", "8082", "MCP_PUBLIC_ADDR"},
		"addr port zero":            {"MCP_PUBLIC_ADDR", ":0", "MCP_PUBLIC_ADDR"},
		"addr port out of range":    {"MCP_PUBLIC_ADDR", ":70000", "MCP_PUBLIC_ADDR"},
		"addr non-numeric port":     {"MCP_PUBLIC_ADDR", ":http", "MCP_PUBLIC_ADDR"},
		"addr collides with PORT":   {"MCP_PUBLIC_ADDR", ":8081", "MCP_PUBLIC_ADDR"},
		"resource missing":          {"MCP_PUBLIC_RESOURCE_URL", "", "MCP_PUBLIC_RESOURCE_URL"},
		"resource http":             {"MCP_PUBLIC_RESOURCE_URL", "http://mcp-secret.example.com/mcp", "MCP_PUBLIC_RESOURCE_URL"},
		"resource wrong path":       {"MCP_PUBLIC_RESOURCE_URL", "https://mcp-secret.example.com/other", "MCP_PUBLIC_RESOURCE_URL"},
		"resource trailing slash":   {"MCP_PUBLIC_RESOURCE_URL", "https://mcp-secret.example.com/mcp/", "MCP_PUBLIC_RESOURCE_URL"},
		"resource root path":        {"MCP_PUBLIC_RESOURCE_URL", "https://mcp-secret.example.com", "MCP_PUBLIC_RESOURCE_URL"},
		"resource with query":       {"MCP_PUBLIC_RESOURCE_URL", "https://mcp-secret.example.com/mcp?foo=bar", "MCP_PUBLIC_RESOURCE_URL"},
		"resource with fragment":    {"MCP_PUBLIC_RESOURCE_URL", "https://mcp-secret.example.com/mcp#frag", "MCP_PUBLIC_RESOURCE_URL"},
		"resource with userinfo":    {"MCP_PUBLIC_RESOURCE_URL", "https://user:pass@mcp-secret.example.com/mcp", "MCP_PUBLIC_RESOURCE_URL"},
		"resource missing hostname": {"MCP_PUBLIC_RESOURCE_URL", "https://:443/mcp", "MCP_PUBLIC_RESOURCE_URL"},
		"issuer missing":            {"MCP_OAUTH_ISSUER", "", "MCP_OAUTH_ISSUER"},
		"issuer http":               {"MCP_OAUTH_ISSUER", "http://secret-proj.supabase.co/auth/v1", "MCP_OAUTH_ISSUER"},
		"issuer no host":            {"MCP_OAUTH_ISSUER", "https:///auth/v1", "MCP_OAUTH_ISSUER"},
		"issuer trailing slash":     {"MCP_OAUTH_ISSUER", "https://project.supabase.co/auth/v1/", "MCP_OAUTH_ISSUER"},
		"issuer with query":         {"MCP_OAUTH_ISSUER", "https://secret-proj.supabase.co/auth/v1?x=1", "MCP_OAUTH_ISSUER"},
		"issuer with fragment":      {"MCP_OAUTH_ISSUER", "https://secret-proj.supabase.co/auth/v1#f", "MCP_OAUTH_ISSUER"},
		"issuer with userinfo":      {"MCP_OAUTH_ISSUER", "https://u:p@secret-proj.supabase.co/auth/v1", "MCP_OAUTH_ISSUER"},
		"jwks missing":              {"MCP_OAUTH_JWKS_URL", "", "MCP_OAUTH_JWKS_URL"},
		"jwks http":                 {"MCP_OAUTH_JWKS_URL", "http://secret-proj.supabase.co/jwks.json", "MCP_OAUTH_JWKS_URL"},
		"jwks no host":              {"MCP_OAUTH_JWKS_URL", "https:///jwks.json", "MCP_OAUTH_JWKS_URL"},
		"jwks with fragment":        {"MCP_OAUTH_JWKS_URL", "https://secret-proj.supabase.co/jwks.json#f", "MCP_OAUTH_JWKS_URL"},
		"jwks with userinfo":        {"MCP_OAUTH_JWKS_URL", "https://u:p@secret-proj.supabase.co/jwks.json", "MCP_OAUTH_JWKS_URL"},
		"client ids missing":        {"MCP_OAUTH_CLIENT_IDS", "", "MCP_OAUTH_CLIENT_IDS"},
		"client ids whitespace":     {"MCP_OAUTH_CLIENT_IDS", "   ", "MCP_OAUTH_CLIENT_IDS"},
		"client ids trailing comma": {"MCP_OAUTH_CLIENT_IDS", "secret-client,", "MCP_OAUTH_CLIENT_IDS"},
		"client ids empty entry":    {"MCP_OAUTH_CLIENT_IDS", "secret-client,,other", "MCP_OAUTH_CLIENT_IDS"},
	}

	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			env := basePublicEnv()
			env[tc.key] = tc.val
			_, err := load(env)
			if err == nil {
				t.Fatal("expected an error")
			}
			if !strings.Contains(err.Error(), tc.wantVar) {
				t.Fatalf("error %q does not name variable %q", err.Error(), tc.wantVar)
			}
			if tc.val != "" && strings.TrimSpace(tc.val) != "" && strings.Contains(err.Error(), strings.TrimSpace(tc.val)) {
				t.Fatalf("error %q leaks variable value %q", err.Error(), tc.val)
			}
		})
	}
}
