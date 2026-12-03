package agent

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestToolRegistryCall(t *testing.T) {
	registry := NewToolRegistry()
	var gotArgs json.RawMessage
	if err := registry.Register(Tool{
		Definition: ToolDefinition{
			Name:        "echo",
			Description: "echo",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{}}`),
		},
		Handler: func(_ context.Context, args json.RawMessage) (ToolResult, error) {
			gotArgs = args
			return ToolResult{Status: ToolStatusSuccess, Summary: "ok", NextActions: []string{}}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := registry.Register(Tool{
		Definition: ToolDefinition{
			Name:        "broken",
			Description: "returns an invalid result",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{}}`),
		},
		Handler: func(context.Context, json.RawMessage) (ToolResult, error) {
			return ToolResult{Status: "weird", Summary: "x"}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}

	t.Run("runs the handler and defaults empty arguments to an object", func(t *testing.T) {
		result, err := registry.Call(context.Background(), "echo", nil)
		if err != nil || result.Status != ToolStatusSuccess {
			t.Fatalf("Call() = %+v, %v", result, err)
		}
		if string(gotArgs) != "{}" {
			t.Fatalf("handler arguments = %q, want {}", gotArgs)
		}
	})
	t.Run("unknown tool", func(t *testing.T) {
		if _, err := registry.Call(context.Background(), "nope", nil); !errors.Is(err, ErrUnknownTool) {
			t.Fatalf("err = %v, want ErrUnknownTool", err)
		}
	})
	t.Run("invalid JSON arguments", func(t *testing.T) {
		if _, err := registry.Call(context.Background(), "echo", json.RawMessage(`{`)); err == nil {
			t.Fatal("expected error for malformed arguments")
		}
	})
	t.Run("invalid handler result", func(t *testing.T) {
		if _, err := registry.Call(context.Background(), "broken", nil); err == nil {
			t.Fatal("expected error for invalid tool result")
		}
	})
}
