package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aleonsa/budg/backend/internal/agent"
	"github.com/aleonsa/budg/backend/internal/store"
)

// confirmationTokenField is the extra argument MCP write tools accept. The
// agent's own schemas forbid unknown properties, so the adapter strips it and
// hands it to the handler through the context, exactly where the in-app agent
// loop puts it.
const confirmationTokenField = "confirmationToken"

const instructions = `Budg: finanzas personales de un solo usuario. Todos los montos están en centavos enteros (10000 = MXN 100.00). Las fechas son YYYY-MM-DD.
Resuelve IDs con list_accounts y list_categories antes de usarlos. Las herramientas de escritura nunca ejecutan en la primera llamada: devuelven una propuesta y un confirmationToken. Muestra la propuesta al usuario y, solo con su aprobación explícita, repite la llamada con los mismos argumentos más ese confirmationToken.`

const writeFlowNote = " Flujo de escritura: la primera llamada, sin confirmationToken, solo propone y devuelve un token; " +
	"tras la aprobación explícita del usuario, repite los mismos argumentos con confirmationToken para ejecutar."

// Options configures New. Store must satisfy the full agent store even when
// writes are disabled; with EnableWrites false the write tools are simply never
// registered, so no code path can reach a mutating store method.
type Options struct {
	Store        agent.Store
	Confirmer    *agent.Confirmer
	UserID       string
	EnableWrites bool
	Location     *time.Location
	ToolTimeout  time.Duration
	Now          func() time.Time
	Logger       *slog.Logger
	Version      string
}

type adapter struct {
	opts Options
}

// New builds the MCP server and registers one MCP tool per agent tool.
func New(opts Options) (*mcp.Server, error) {
	if opts.Store == nil {
		return nil, errors.New("store is required")
	}
	if opts.UserID == "" {
		return nil, errors.New("user id is required")
	}
	if opts.EnableWrites && opts.Confirmer == nil {
		return nil, errors.New("confirmer is required when writes are enabled")
	}
	if opts.Location == nil {
		opts.Location = time.UTC
	}
	if opts.ToolTimeout <= 0 {
		opts.ToolTimeout = 30 * time.Second
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	if opts.Version == "" {
		opts.Version = "dev"
	}

	a := &adapter{opts: opts}
	reads, writes, err := a.registries()
	if err != nil {
		return nil, err
	}

	server := mcp.NewServer(
		&mcp.Implementation{Name: "budg-mcp", Version: opts.Version},
		&mcp.ServerOptions{Instructions: instructions, Logger: opts.Logger},
	)
	for _, def := range reads.Definitions() {
		tool, err := toMCPTool(def, false)
		if err != nil {
			return nil, err
		}
		server.AddTool(tool, a.handler(def.Name, false))
	}
	if writes != nil {
		for _, def := range writes.Definitions() {
			tool, err := toMCPTool(def, true)
			if err != nil {
				return nil, err
			}
			server.AddTool(tool, a.handler(def.Name, true))
		}
	}
	return server, nil
}

// registries builds fresh registries bound to today's date in the configured
// zone. The agent tools capture the current date at construction, so a long
// lived process must not reuse registries across midnight.
func (a *adapter) registries() (reads, writes *agent.ToolRegistry, err error) {
	today := a.opts.Now().In(a.opts.Location).Format("2006-01-02")
	reads = agent.NewToolRegistry()
	if err := agent.RegisterReadOnlyTools(reads, a.opts.Store, a.opts.UserID, today); err != nil {
		return nil, nil, fmt.Errorf("register read tools: %w", err)
	}
	if !a.opts.EnableWrites {
		return reads, nil, nil
	}
	writes = agent.NewToolRegistry()
	if err := agent.RegisterMutationTools(writes, a.opts.Store, a.opts.Confirmer, a.opts.UserID, today); err != nil {
		return nil, nil, fmt.Errorf("register write tools: %w", err)
	}
	return reads, writes, nil
}

func (a *adapter) handler(name string, mutating bool) mcp.ToolHandler {
	return func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		started := time.Now()
		ctx, cancel := context.WithTimeout(ctx, a.opts.ToolTimeout)
		defer cancel()
		ctx = store.WithChangeSource(ctx, store.ChangeSourceMCP)

		arguments := req.Params.Arguments
		if mutating {
			var token string
			var err error
			arguments, token, err = splitConfirmationToken(arguments)
			if err != nil {
				return toolError("Argumentos inválidos para la herramienta."), nil
			}
			ctx = agent.WithConfirmationToken(ctx, token)
		}

		reads, writes, err := a.registries()
		if err != nil {
			a.opts.Logger.Error("build tool registries failed", "tool", name)
			return toolError("Error interno al ejecutar la herramienta."), nil
		}
		registry := reads
		if mutating {
			registry = writes
		}

		result, err := registry.Call(ctx, name, arguments)
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				a.opts.Logger.Warn("tool call interrupted", "tool", name, "error", ctxErr)
				return toolError("La herramienta tardó demasiado o fue cancelada."), nil
			}
			// Only the tool name is logged: arguments and results are
			// financial data and must not reach the log pipeline.
			a.opts.Logger.Error("tool call failed", "tool", name, "mutating", mutating)
			return toolError("Error interno al ejecutar la herramienta."), nil
		}

		a.opts.Logger.Info("tool call", "tool", name, "mutating", mutating,
			"status", string(result.Status), "duration_ms", time.Since(started).Milliseconds())
		return toCallToolResult(result)
	}
}

func toMCPTool(def agent.ToolDefinition, mutating bool) (*mcp.Tool, error) {
	var schema map[string]any
	if err := json.Unmarshal(def.InputSchema, &schema); err != nil {
		return nil, fmt.Errorf("tool %q input schema: %w", def.Name, err)
	}
	description := def.Description
	annotations := &mcp.ToolAnnotations{
		ReadOnlyHint:  !mutating,
		OpenWorldHint: boolPtr(false),
	}
	if mutating {
		properties, ok := schema["properties"].(map[string]any)
		if !ok {
			return nil, fmt.Errorf("tool %q input schema has no properties", def.Name)
		}
		properties[confirmationTokenField] = map[string]any{
			"type":        "string",
			"description": "Token devuelto por la propuesta previa. Omítelo en la primera llamada.",
		}
		description += writeFlowNote
		annotations.DestructiveHint = boolPtr(strings.HasPrefix(def.Name, "delete_"))
	} else {
		annotations.IdempotentHint = true
	}
	return &mcp.Tool{
		Name:        def.Name,
		Description: description,
		InputSchema: schema,
		Annotations: annotations,
	}, nil
}

// splitConfirmationToken removes confirmationToken from the arguments and
// returns the remainder untouched so the token still verifies against the
// exact arguments it was issued for.
func splitConfirmationToken(raw json.RawMessage) (json.RawMessage, string, error) {
	if len(raw) == 0 {
		return json.RawMessage(`{}`), "", nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, "", err
	}
	var token string
	if encoded, ok := fields[confirmationTokenField]; ok {
		if err := json.Unmarshal(encoded, &token); err != nil {
			return nil, "", err
		}
		delete(fields, confirmationTokenField)
	}
	rest, err := json.Marshal(fields)
	if err != nil {
		return nil, "", err
	}
	return rest, token, nil
}

func toCallToolResult(result agent.ToolResult) (*mcp.CallToolResult, error) {
	payload, err := json.Marshal(result)
	if err != nil {
		return nil, fmt.Errorf("marshal tool result: %w", err)
	}
	return &mcp.CallToolResult{
		Content: []mcp.Content{&mcp.TextContent{Text: string(payload)}},
		IsError: result.Status == agent.ToolStatusError,
	}, nil
}

func toolError(message string) *mcp.CallToolResult {
	return &mcp.CallToolResult{
		Content: []mcp.Content{&mcp.TextContent{Text: message}},
		IsError: true,
	}
}

func boolPtr(v bool) *bool { return &v }
