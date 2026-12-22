// Package mcpserver exposes Budg's existing agent tool registry as a Model
// Context Protocol server. It adds no financial logic of its own: reads and
// confirmation-gated writes are the same handlers the in-app agent uses, bound
// to a single configured user.
package mcpserver

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	minAuthTokenLength = 32
	minSecretLength    = 16
)

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// Config is the process configuration, resolved from environment variables.
type Config struct {
	Port         string
	Environment  string
	LogLevel     slog.Level
	DatabaseURL  string
	AuthToken    string
	UserID       string
	EnableWrites bool
	// ConfirmationSecret signs write confirmation tokens. Required only when
	// writes are enabled; it is never defaulted so a restart cannot silently
	// change what an outstanding token authorizes.
	ConfirmationSecret []byte
	ConfirmationTTL    time.Duration
	Location           *time.Location
	ToolTimeout        time.Duration
	Toolsets           []string
	PublicAddr         string
	PublicResourceURL  string
	OAuthIssuer        string
	OAuthJWKSURL       string
	OAuthClientIDs     []string
}

// LoadConfig reads configuration through getenv so tests do not touch the
// process environment. Every failure message names the variable, never its
// value: the values include credentials.
func LoadConfig(getenv func(string) string) (Config, error) {
	cfg := Config{
		Port:        orDefault(getenv("PORT"), "8081"),
		Environment: orDefault(getenv("APP_ENV"), "development"),
		DatabaseURL: getenv("DATABASE_URL"),
		AuthToken:   getenv("MCP_AUTH_TOKEN"),
		UserID:      strings.TrimSpace(getenv("MCP_USER_ID")),
	}

	port, err := strconv.Atoi(cfg.Port)
	if err != nil || port < 1 || port > 65535 {
		return Config{}, errors.New("PORT must be an integer between 1 and 65535")
	}
	switch cfg.Environment {
	case "development", "test", "production":
	default:
		return Config{}, errors.New("APP_ENV must be development, test, or production")
	}
	if err := cfg.LogLevel.UnmarshalText([]byte(strings.ToLower(orDefault(getenv("LOG_LEVEL"), "info")))); err != nil {
		return Config{}, errors.New("LOG_LEVEL must be debug, info, warn, or error")
	}

	if cfg.DatabaseURL == "" {
		return Config{}, errors.New("DATABASE_URL is required")
	}
	databaseURL, err := url.Parse(cfg.DatabaseURL)
	if err != nil || (databaseURL.Scheme != "postgres" && databaseURL.Scheme != "postgresql") || databaseURL.Host == "" {
		return Config{}, errors.New("DATABASE_URL must be a valid PostgreSQL URL")
	}
	if cfg.Environment == "production" && databaseURL.Query().Get("sslmode") != "verify-full" {
		return Config{}, errors.New("production DATABASE_URL must use sslmode=verify-full")
	}

	if len(cfg.AuthToken) < minAuthTokenLength {
		return Config{}, fmt.Errorf("MCP_AUTH_TOKEN must be at least %d characters", minAuthTokenLength)
	}
	if !uuidPattern.MatchString(cfg.UserID) {
		return Config{}, errors.New("MCP_USER_ID must be a UUID")
	}

	enableWrites, err := boolEnv(getenv("MCP_ENABLE_WRITES"))
	if err != nil {
		return Config{}, errors.New("MCP_ENABLE_WRITES must be true or false")
	}
	cfg.EnableWrites = enableWrites
	if cfg.EnableWrites {
		secret := getenv("MCP_CONFIRMATION_SECRET")
		if len(secret) < minSecretLength {
			return Config{}, fmt.Errorf("MCP_CONFIRMATION_SECRET must be at least %d characters when writes are enabled", minSecretLength)
		}
		cfg.ConfirmationSecret = []byte(secret)
	}

	ttlSeconds, err := boundedInt(getenv("MCP_CONFIRMATION_TTL_SECONDS"), 300, 30, 1800)
	if err != nil {
		return Config{}, errors.New("MCP_CONFIRMATION_TTL_SECONDS must be an integer between 30 and 1800")
	}
	cfg.ConfirmationTTL = time.Duration(ttlSeconds) * time.Second

	toolTimeoutSeconds, err := boundedInt(getenv("MCP_TOOL_TIMEOUT_SECONDS"), 30, 1, 120)
	if err != nil {
		return Config{}, errors.New("MCP_TOOL_TIMEOUT_SECONDS must be an integer between 1 and 120")
	}
	cfg.ToolTimeout = time.Duration(toolTimeoutSeconds) * time.Second

	location, err := time.LoadLocation(orDefault(getenv("MCP_TIMEZONE"), "America/Mexico_City"))
	if err != nil {
		return Config{}, errors.New("MCP_TIMEZONE must be a valid IANA time zone")
	}
	cfg.Location = location

	toolsets, err := parseToolsets(getenv("MCP_TOOLSETS"))
	if err != nil {
		return Config{}, err
	}
	cfg.Toolsets = toolsets

	if publicAddr := strings.TrimSpace(getenv("MCP_PUBLIC_ADDR")); publicAddr != "" {
		_, pubPortStr, err := net.SplitHostPort(publicAddr)
		if err != nil {
			return Config{}, errors.New("MCP_PUBLIC_ADDR must be a valid host:port address")
		}
		pubPort, err := strconv.Atoi(pubPortStr)
		if err != nil || pubPort < 1 || pubPort > 65535 {
			return Config{}, errors.New("MCP_PUBLIC_ADDR port must be an integer between 1 and 65535")
		}
		if pubPort == port {
			return Config{}, errors.New("MCP_PUBLIC_ADDR must use a different port than PORT")
		}
		cfg.PublicAddr = publicAddr

		resourceURL := strings.TrimSpace(getenv("MCP_PUBLIC_RESOURCE_URL"))
		if _, err := parsePublicResourceURL(resourceURL); err != nil {
			return Config{}, errors.New("MCP_PUBLIC_RESOURCE_URL must be an https URL with path /mcp")
		}
		cfg.PublicResourceURL = resourceURL

		issuer := strings.TrimSpace(getenv("MCP_OAUTH_ISSUER"))
		// jwt.WithIssuer compares exactly; a trailing slash would make every
		// Supabase token fail with 401 and send Claude into a login loop.
		if !isValidHTTPSURL(issuer, false) || strings.HasSuffix(issuer, "/") {
			return Config{}, errors.New("MCP_OAUTH_ISSUER must be a valid https URL without a trailing slash")
		}
		cfg.OAuthIssuer = issuer

		jwksURL := strings.TrimSpace(getenv("MCP_OAUTH_JWKS_URL"))
		if !isValidHTTPSURL(jwksURL, true) {
			return Config{}, errors.New("MCP_OAUTH_JWKS_URL must be a valid https URL")
		}
		cfg.OAuthJWKSURL = jwksURL

		clientIDs, err := parseClientIDs(getenv("MCP_OAUTH_CLIENT_IDS"))
		if err != nil {
			return Config{}, err
		}
		cfg.OAuthClientIDs = clientIDs
	}

	return cfg, nil
}

func parsePublicResourceURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "/mcp" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil, errors.New("invalid public resource URL")
	}
	return u, nil
}

func isValidHTTPSURL(raw string, allowQuery bool) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	if !allowQuery && (u.RawQuery != "" || u.ForceQuery) {
		return false
	}
	return true
}

func parseClientIDs(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, errors.New("MCP_OAUTH_CLIENT_IDS must be a non-empty comma-separated list")
	}
	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	ids := make([]string, 0, len(parts))
	for _, part := range parts {
		id := strings.TrimSpace(part)
		if id == "" {
			return nil, errors.New("MCP_OAUTH_CLIENT_IDS must be a non-empty comma-separated list")
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	return ids, nil
}

func orDefault(value, fallback string) string {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	return value
}

func boolEnv(value string) (bool, error) {
	if strings.TrimSpace(value) == "" {
		return false, nil
	}
	return strconv.ParseBool(strings.TrimSpace(value))
}

func boundedInt(value string, fallback, min, max int) (int, error) {
	if strings.TrimSpace(value) == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || n < min || n > max {
		return 0, errors.New("out of range")
	}
	return n, nil
}
