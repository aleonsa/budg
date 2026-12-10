package mcpserver

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aleonsa/budg/backend/internal/agent"
	"github.com/aleonsa/budg/backend/internal/store"
)

const (
	testUserID    = "421d22c6-1f2f-465f-aaf8-27ffcbfcb920"
	testAccountID = "90405133-59ae-408a-9ebf-c56ac82f3437"
)

// fakeStore implements only what these tests exercise. The embedded nil
// agent.Store makes any other store method panic, so a write path that the
// tests did not anticipate fails loudly instead of passing silently.
type fakeStore struct {
	agent.Store

	mu      sync.Mutex
	users   []string
	creates []store.TransactionInput
}

func (f *fakeStore) record(userID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.users = append(f.users, userID)
}

func (f *fakeStore) ListAccounts(_ context.Context, userID string) ([]store.Account, error) {
	f.record(userID)
	balance := int64(150000)
	return []store.Account{{
		ID: testAccountID, Name: "Nómina", Type: "debit", Institution: "Banco",
		Last4: "1234", Currency: "MXN", BalanceCents: &balance, IsActive: true,
	}}, nil
}

func (f *fakeStore) ListCategories(_ context.Context, userID string) ([]store.Category, error) {
	f.record(userID)
	return []store.Category{}, nil
}

func (f *fakeStore) ListTransactions(_ context.Context, userID string) ([]store.Transaction, error) {
	f.record(userID)
	return []store.Transaction{}, nil
}

func (f *fakeStore) ListBudgets(_ context.Context, userID string) ([]store.Budget, error) {
	f.record(userID)
	return []store.Budget{}, nil
}

func (f *fakeStore) ListSavingsGoals(_ context.Context, userID string) ([]store.SavingsGoal, error) {
	f.record(userID)
	return []store.SavingsGoal{}, nil
}

func (f *fakeStore) ListRecurringTransactions(_ context.Context, userID string) ([]store.RecurringTransaction, error) {
	f.record(userID)
	return []store.RecurringTransaction{}, nil
}

func (f *fakeStore) ListMSIPurchases(_ context.Context, userID string) ([]store.MSIPurchase, error) {
	f.record(userID)
	return []store.MSIPurchase{}, nil
}

func (f *fakeStore) ListYieldReconciliations(_ context.Context, userID string) ([]store.YieldReconciliation, error) {
	f.record(userID)
	return []store.YieldReconciliation{}, nil
}

func (f *fakeStore) CreateTransaction(_ context.Context, userID string, in store.TransactionInput) (store.Transaction, error) {
	f.record(userID)
	f.mu.Lock()
	f.creates = append(f.creates, in)
	f.mu.Unlock()
	return store.Transaction{ID: "8ff40936-75b2-4ff1-9096-8f456e69b906"}, nil
}

func (f *fakeStore) writeCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.creates)
}

func connect(t *testing.T, fake *fakeStore, enableWrites bool) *mcp.ClientSession {
	t.Helper()
	var confirmer *agent.Confirmer
	if enableWrites {
		var err error
		confirmer, err = agent.NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
		if err != nil {
			t.Fatal(err)
		}
	}
	server, err := New(Options{
		Store:        fake,
		Confirmer:    confirmer,
		UserID:       testUserID,
		EnableWrites: enableWrites,
		Now:          func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatal(err)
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
	return session
}

func listTools(t *testing.T, session *mcp.ClientSession) map[string]*mcp.Tool {
	t.Helper()
	result, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	tools := make(map[string]*mcp.Tool, len(result.Tools))
	for _, tool := range result.Tools {
		tools[tool.Name] = tool
	}
	return tools
}

func decodeResult(t *testing.T, result *mcp.CallToolResult) agent.ToolResult {
	t.Helper()
	if len(result.Content) != 1 {
		t.Fatalf("content parts = %d, want 1", len(result.Content))
	}
	text, ok := result.Content[0].(*mcp.TextContent)
	if !ok {
		t.Fatalf("content type = %T, want *mcp.TextContent", result.Content[0])
	}
	var decoded agent.ToolResult
	if err := json.Unmarshal([]byte(text.Text), &decoded); err != nil {
		t.Fatalf("decode tool result: %v (%s)", err, text.Text)
	}
	return decoded
}

func createTransactionArgs(amountCents int) map[string]any {
	return map[string]any{
		"type": "expense", "amountCents": amountCents, "accountId": testAccountID,
		"categoryId": nil, "date": "2026-12-03", "description": "Tacos",
		"merchant": nil, "transferToAccountId": nil,
	}
}

func proposalToken(t *testing.T, session *mcp.ClientSession, args map[string]any) string {
	t.Helper()
	result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	var data struct {
		ConfirmationToken string `json:"confirmationToken"`
		Executed          bool   `json:"executed"`
	}
	if err := json.Unmarshal(decodeResult(t, result).Data, &data); err != nil {
		t.Fatal(err)
	}
	if data.Executed || data.ConfirmationToken == "" {
		t.Fatalf("expected a proposal with a token, got %+v", data)
	}
	return data.ConfirmationToken
}

func TestReadOnlyServerCannotWrite(t *testing.T) {
	fake := &fakeStore{}
	session := connect(t, fake, false)
	tools := listTools(t, session)

	for _, name := range []string{"list_accounts", "list_categories", "search_transactions", "get_financial_summary", "list_budgets", "list_savings_goals", "list_msi_purchases", "get_cash_flow_forecast", "list_credit_card_statements", "list_loans", "get_loan"} {
		tool, ok := tools[name]
		if !ok {
			t.Fatalf("read tool %q is missing", name)
		}
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("tool %q is not annotated read-only", name)
		}
	}
	for name := range tools {
		for _, prefix := range []string{"create_", "update_", "delete_", "reconcile_", "pay_", "add_", "undo_"} {
			if strings.HasPrefix(name, prefix) {
				t.Errorf("write tool %q is exposed with writes disabled", name)
			}
		}
	}

	// A direct call to a write tool must fail and must not reach the store.
	if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: createTransactionArgs(5000)}); err == nil {
		t.Fatal("create_transaction succeeded with writes disabled")
	}
	if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "list_accounts", Arguments: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	if got := fake.writeCount(); got != 0 {
		t.Fatalf("store writes = %d, want 0", got)
	}
}

func TestReadToolsAreScopedToConfiguredUser(t *testing.T) {
	fake := &fakeStore{}
	session := connect(t, fake, false)

	// A client-supplied userId must be rejected, never honored.
	result, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "list_accounts",
		Arguments: map[string]any{"userId": "00000000-0000-4000-8000-000000000000"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError {
		t.Fatal("list_accounts accepted an unexpected userId argument")
	}

	if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "list_accounts", Arguments: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.users) == 0 {
		t.Fatal("store was never queried")
	}
	for _, user := range fake.users {
		if user != testUserID {
			t.Fatalf("store queried for user %q, want %q", user, testUserID)
		}
	}
}

func TestWriteToolsRequireConfirmationRoundTrip(t *testing.T) {
	fake := &fakeStore{}
	session := connect(t, fake, true)
	tools := listTools(t, session)

	create, ok := tools["create_transaction"]
	if !ok {
		t.Fatal("create_transaction is not exposed with writes enabled")
	}
	if create.Annotations == nil || create.Annotations.ReadOnlyHint {
		t.Error("create_transaction must not be annotated read-only")
	}
	schema, _ := json.Marshal(create.InputSchema)
	if !strings.Contains(string(schema), confirmationTokenField) {
		t.Error("write tool schema does not advertise confirmationToken")
	}
	if del := tools["delete_transaction"]; del == nil || del.Annotations == nil || del.Annotations.DestructiveHint == nil || !*del.Annotations.DestructiveHint {
		t.Error("delete_transaction must be annotated destructive")
	}
	readSchema, _ := json.Marshal(tools["list_accounts"].InputSchema)
	if strings.Contains(string(readSchema), confirmationTokenField) {
		t.Error("read tool schema must not advertise confirmationToken")
	}

	token := proposalToken(t, session, createTransactionArgs(5000))
	if got := fake.writeCount(); got != 0 {
		t.Fatalf("proposal wrote %d rows, want 0", got)
	}

	t.Run("a token for different arguments does not execute", func(t *testing.T) {
		args := createTransactionArgs(999999)
		args[confirmationTokenField] = token
		result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		_ = decodeResult(t, result)
		if got := fake.writeCount(); got != 0 {
			t.Fatalf("tampered arguments wrote %d rows, want 0", got)
		}
	})

	t.Run("a forged token does not execute", func(t *testing.T) {
		args := createTransactionArgs(5000)
		args[confirmationTokenField] = "forged.token"
		if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args}); err != nil {
			t.Fatal(err)
		}
		if got := fake.writeCount(); got != 0 {
			t.Fatalf("forged token wrote %d rows, want 0", got)
		}
	})

	t.Run("the matching token executes exactly once per call with a stable idempotency key", func(t *testing.T) {
		args := createTransactionArgs(5000)
		args[confirmationTokenField] = token
		for range 2 {
			result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args})
			if err != nil {
				t.Fatal(err)
			}
			if result.IsError {
				t.Fatalf("confirmed call failed: %+v", decodeResult(t, result))
			}
		}
		fake.mu.Lock()
		defer fake.mu.Unlock()
		if len(fake.creates) != 2 {
			t.Fatalf("store received %d creates, want 2 (the replay is deduplicated by the store)", len(fake.creates))
		}
		first, second := fake.creates[0], fake.creates[1]
		if first.IdempotencyKey == nil || second.IdempotencyKey == nil || *first.IdempotencyKey != *second.IdempotencyKey {
			t.Fatal("replaying the same confirmation must reuse the same idempotency key")
		}
		if first.Amount != 5000 {
			t.Fatalf("amount = %d, want 5000", first.Amount)
		}
	})
}

func TestSplitConfirmationToken(t *testing.T) {
	rest, token, err := splitConfirmationToken(json.RawMessage(`{"a":1,"confirmationToken":"abc"}`))
	if err != nil || token != "abc" || string(rest) != `{"a":1}` {
		t.Fatalf("got rest=%s token=%q err=%v", rest, token, err)
	}
	rest, token, err = splitConfirmationToken(nil)
	if err != nil || token != "" || string(rest) != `{}` {
		t.Fatalf("empty: rest=%s token=%q err=%v", rest, token, err)
	}
	if _, _, err := splitConfirmationToken(json.RawMessage(`{"confirmationToken":5}`)); err == nil {
		t.Fatal("expected error for a non-string token")
	}
	if _, _, err := splitConfirmationToken(json.RawMessage(`[`)); err == nil {
		t.Fatal("expected error for malformed arguments")
	}
}

func TestNewValidatesOptions(t *testing.T) {
	if _, err := New(Options{UserID: testUserID}); err == nil {
		t.Error("expected error without a store")
	}
	if _, err := New(Options{Store: &fakeStore{}}); err == nil {
		t.Error("expected error without a user id")
	}
	if _, err := New(Options{Store: &fakeStore{}, UserID: testUserID, EnableWrites: true}); err == nil {
		t.Error("expected error when writes are enabled without a confirmer")
	}
}
