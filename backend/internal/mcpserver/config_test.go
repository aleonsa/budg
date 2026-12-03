package mcpserver

import (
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
	if cfg.Port != "8081" || cfg.EnableWrites || cfg.Location.String() != "America/Mexico_City" {
		t.Fatalf("unexpected defaults: %+v", cfg)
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
