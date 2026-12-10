package mcpserver

import (
	"context"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aleonsa/budg/backend/internal/agent"
	"github.com/aleonsa/budg/backend/internal/store"
)

type auditCapturingStore struct {
	*fakeStore
	lastSource string
	lastAudit  store.ChangeAuditMeta
	hasAudit   bool
}

func (s *auditCapturingStore) CreateTransaction(ctx context.Context, userID string, in store.TransactionInput) (store.Transaction, error) {
	s.mu.Lock()
	s.lastSource = store.ChangeSourceFromContext(ctx)
	s.lastAudit, s.hasAudit = store.ChangeAuditFromContext(ctx)
	s.mu.Unlock()
	return s.fakeStore.CreateTransaction(ctx, userID, in)
}

func TestMCPHandlerSetsMCPChangeSourceAndExposesChangeLogTools(t *testing.T) {
	// Read-only server exposes list_recent_changes and hides undo_change.
	roSession := connect(t, &fakeStore{}, false)
	roTools := listTools(t, roSession)
	tool, ok := roTools["list_recent_changes"]
	if !ok {
		t.Fatal("list_recent_changes missing from read-only server")
	}
	if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
		t.Fatal("list_recent_changes must be annotated read-only")
	}
	if _, exposed := roTools["undo_change"]; exposed {
		t.Fatal("undo_change exposed with writes disabled")
	}

	// Write-enabled server sets source='mcp' on confirmed mutations.
	capturing := &auditCapturingStore{fakeStore: &fakeStore{}}
	confirmer, err := agent.NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	server, err := New(Options{
		Store:        capturing,
		Confirmer:    confirmer,
		UserID:       testUserID,
		EnableWrites: true,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	if _, err := server.Connect(ctx, serverTransport, nil); err != nil {
		t.Fatal(err)
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil).Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })

	args := createTransactionArgs("50.00")
	token := proposalToken(t, session, args)
	args[confirmationTokenField] = token

	res, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "create_transaction",
		Arguments: args,
	})
	if err != nil {
		t.Fatalf("confirmed call: %v", err)
	}
	if res.IsError {
		t.Fatalf("confirmed call returned error: %+v", decodeResult(t, res))
	}

	capturing.mu.Lock()
	defer capturing.mu.Unlock()
	if capturing.lastSource != store.ChangeSourceMCP {
		t.Fatalf("source = %q, want %q", capturing.lastSource, store.ChangeSourceMCP)
	}
	if !capturing.hasAudit || capturing.lastAudit.Source != store.ChangeSourceMCP || capturing.lastAudit.Tool != "create_transaction" || capturing.lastAudit.IdempotencyKey == "" {
		t.Fatalf("unexpected audit meta: ok=%v meta=%+v", capturing.hasAudit, capturing.lastAudit)
	}
}
