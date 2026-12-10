package mcpserver

import (
	"context"
	"encoding/base64"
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
	testUserID       = "421d22c6-1f2f-465f-aaf8-27ffcbfcb920"
	testAccountID    = "90405133-59ae-408a-9ebf-c56ac82f3437"
	testAccountID2   = "a1111111-1111-4111-8111-111111111111"
	testCategoryID   = "c1111111-1111-4111-8111-111111111111"
	testCategoryIDIn = "c2222222-2222-4222-8222-222222222222"
)

// fakeStore implements only what these tests exercise. The embedded nil
// agent.Store makes any other store method panic, so a write path that the
// tests did not anticipate fails loudly instead of passing silently.
type fakeStore struct {
	agent.Store

	mu           sync.Mutex
	users        []string
	accounts     []store.Account
	categories   []store.Category
	transactions []store.Transaction
	creates      []store.TransactionInput
	reconciles   []store.YieldReconciliationInput
}

func (f *fakeStore) record(userID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.users = append(f.users, userID)
}

func (f *fakeStore) ListAccounts(_ context.Context, userID string) ([]store.Account, error) {
	f.record(userID)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.accounts != nil {
		return f.accounts, nil
	}
	balance := int64(150000)
	creditLimit := int64(500000)
	availCredit := int64(420000)
	return []store.Account{
		{
			ID: testAccountID, Name: "Nómina", Type: "debit", Institution: "Banco",
			Last4: "1234", Currency: "MXN", BalanceCents: &balance,
			BalanceTrackingEnabled: true, IsActive: true,
		},
		{
			ID: testAccountID2, Name: "Banamex Oro", Type: "credit", Institution: "Banamex",
			Last4: "4915", Currency: "MXN", CreditLimitCents: &creditLimit,
			AvailableCreditCents: &availCredit, IsActive: true,
		},
	}, nil
}

func (f *fakeStore) ListCategories(_ context.Context, userID string) ([]store.Category, error) {
	f.record(userID)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.categories != nil {
		return f.categories, nil
	}
	return []store.Category{
		{ID: testCategoryID, Name: "Alimentación", Kind: "expense"},
		{ID: testCategoryIDIn, Name: "Intereses", Kind: "income"},
	}, nil
}

func (f *fakeStore) ListTransactions(_ context.Context, userID string) ([]store.Transaction, error) {
	f.record(userID)
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.transactions, nil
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

func (f *fakeStore) ReconcileYield(_ context.Context, userID, _ string, in store.YieldReconciliationInput) (store.YieldReconciliationResult, error) {
	f.record(userID)
	f.mu.Lock()
	f.reconciles = append(f.reconciles, in)
	f.mu.Unlock()
	return store.YieldReconciliationResult{
		Reconciliation: store.YieldReconciliation{
			ID:         "d1111111-1111-4111-8111-111111111111",
			YieldCents: in.YieldCents,
		},
	}, nil
}

func (f *fakeStore) writeCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.creates)
}

func connect(t *testing.T, fake *fakeStore, enableWrites bool, toolsets ...string) *mcp.ClientSession {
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
		Toolsets:     toolsets,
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

func createTransactionArgs(amount string) map[string]any {
	return map[string]any{
		"type": "expense", "amount": amount, "accountId": testAccountID,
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
	if result.IsError {
		t.Fatalf("proposal failed unexpectedly: %+v", decodeResult(t, result))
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

	// Default toolsets enable all groups for backwards compatibility with existing clients.
	for _, name := range []string{
		"list_accounts", "list_categories", "search_transactions", "get_financial_summary", "get_cash_flow_forecast",
		"list_budgets", "list_savings_goals", "list_recurring_transactions", "list_msi_purchases", "list_account_yields",
	} {
		tool, ok := tools[name]
		if !ok {
			t.Fatalf("read tool %q is missing", name)
		}
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("tool %q is not annotated read-only", name)
		}
		if !strings.Contains(tool.Description, "Ejemplo:") {
			t.Errorf("tool %q description lacks example: %q", name, tool.Description)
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
	if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: createTransactionArgs("50.00")}); err == nil {
		t.Fatal("create_transaction succeeded with writes disabled")
	}
	if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "list_accounts", Arguments: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	if got := fake.writeCount(); got != 0 {
		t.Fatalf("store writes = %d, want 0", got)
	}
}

func TestToolsetFiltering(t *testing.T) {
	t.Run("explicit core hides planning tools", func(t *testing.T) {
		session := connect(t, &fakeStore{}, true, ToolsetCore)
		tools := listTools(t, session)
		for _, name := range []string{"list_accounts", "list_categories", "search_transactions", "get_financial_summary", "get_cash_flow_forecast", "create_transaction", "update_transaction", "delete_transaction"} {
			if _, ok := tools[name]; !ok {
				t.Errorf("expected core tool %q to be registered", name)
			}
		}
		for _, hidden := range []string{"list_budgets", "create_budget", "list_savings_goals", "list_msi_purchases", "list_recurring_transactions", "list_account_yields", "reconcile_account_yield"} {
			if _, ok := tools[hidden]; ok {
				t.Errorf("planning tool %q must not be exposed in core-only toolset", hidden)
			}
		}
	})

	t.Run("core plus planning exposes planning tools", func(t *testing.T) {
		session := connect(t, &fakeStore{}, true, ToolsetCore, ToolsetPlanning)
		tools := listTools(t, session)
		for _, name := range []string{"list_accounts", "create_transaction", "list_budgets", "create_budget", "list_savings_goals", "list_msi_purchases", "reconcile_account_yield"} {
			if _, ok := tools[name]; !ok {
				t.Errorf("expected tool %q to be registered", name)
			}
		}
	})

	t.Run("empty future toolsets are valid", func(t *testing.T) {
		for _, emptyGroup := range []string{ToolsetCards, ToolsetLoans, ToolsetAdmin} {
			session := connect(t, &fakeStore{}, true, emptyGroup)
			tools := listTools(t, session)
			if len(tools) != 0 {
				t.Errorf("toolset %q registered %d tools, want 0", emptyGroup, len(tools))
			}
		}
	})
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
	decodedErr := decodeResult(t, result)
	if len(decodedErr.NextActions) == 0 {
		t.Fatal("rejected unknown argument must include nextActions")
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
	if strings.Contains(string(schema), `"amountCents"`) || !strings.Contains(string(schema), `"amount"`) {
		t.Errorf("create_transaction schema must expose amount (not amountCents): %s", string(schema))
	}
	if del := tools["delete_transaction"]; del == nil || del.Annotations == nil || del.Annotations.DestructiveHint == nil || !*del.Annotations.DestructiveHint {
		t.Error("delete_transaction must be annotated destructive")
	}
	readSchema, _ := json.Marshal(tools["list_accounts"].InputSchema)
	if strings.Contains(string(readSchema), confirmationTokenField) {
		t.Error("read tool schema must not advertise confirmationToken")
	}

	token := proposalToken(t, session, createTransactionArgs("50.00"))
	if got := fake.writeCount(); got != 0 {
		t.Fatalf("proposal wrote %d rows, want 0", got)
	}

	t.Run("a token for different arguments does not execute", func(t *testing.T) {
		args := createTransactionArgs("9999.99")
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
		args := createTransactionArgs("50.00")
		args[confirmationTokenField] = "forged.token"
		if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args}); err != nil {
			t.Fatal(err)
		}
		if got := fake.writeCount(); got != 0 {
			t.Fatalf("forged token wrote %d rows, want 0", got)
		}
	})

	t.Run("the matching token executes exactly once per call with a stable idempotency key", func(t *testing.T) {
		args := createTransactionArgs("50.00")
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

// TestConfirmationTokenBindsResolvedIDsAndCents explicitly verifies the
// critical security/reliability invariant: the HMAC inside confirmationToken is
// signed over the resolved UUIDs and integer cents (never raw names or peso
// strings), and repeating the call with the same user arguments (or equivalent
// references) resolves identically and verifies.
func TestConfirmationTokenBindsResolvedIDsAndCents(t *testing.T) {
	fake := &fakeStore{}
	session := connect(t, fake, true)

	userArgs := map[string]any{
		"type":        "expense",
		"amount":      "250.50",
		"accountId":   "nomina",       // accentless lowercase name
		"categoryId":  "alimentacion", // accentless lowercase category name
		"date":        "2026-12-03",
		"description": "Supermercado",
	}

	// Step 1: propose with friendly name/pesos arguments (omitting optional nulls).
	proposalRes, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "create_transaction",
		Arguments: userArgs,
	})
	if err != nil {
		t.Fatal(err)
	}
	if proposalRes.IsError {
		t.Fatalf("proposal returned error: %+v", decodeResult(t, proposalRes))
	}
	var proposalData struct {
		ConfirmationToken string         `json:"confirmationToken"`
		Proposal          map[string]any `json:"proposal"`
	}
	if err := json.Unmarshal(decodeResult(t, proposalRes).Data, &proposalData); err != nil {
		t.Fatal(err)
	}
	if proposalData.ConfirmationToken == "" {
		t.Fatal("missing confirmationToken")
	}
	// Proposal JSON keeps amountCents and adds readable peso string.
	if proposalData.Proposal["amountCents"] != float64(25050) || proposalData.Proposal["amount"] != "$250.50" {
		t.Fatalf("proposal missing formatted amount alongside cents: %+v", proposalData.Proposal)
	}

	// Decode the token payload directly and verify it signed resolved IDs + cents.
	encodedPayload, _, ok := strings.Cut(proposalData.ConfirmationToken, ".")
	if !ok {
		t.Fatalf("malformed token %q", proposalData.ConfirmationToken)
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(encodedPayload)
	if err != nil {
		t.Fatalf("decode token payload: %v", err)
	}
	var signed struct {
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(payloadBytes, &signed); err != nil {
		t.Fatalf("unmarshal token payload: %v", err)
	}
	if signed.Arguments["accountId"] != testAccountID {
		t.Fatalf("token signed accountId = %v, want resolved UUID %q", signed.Arguments["accountId"], testAccountID)
	}
	if signed.Arguments["categoryId"] != testCategoryID {
		t.Fatalf("token signed categoryId = %v, want resolved UUID %q", signed.Arguments["categoryId"], testCategoryID)
	}
	if signed.Arguments["amountCents"] != float64(25050) {
		t.Fatalf("token signed amountCents = %v, want 25050", signed.Arguments["amountCents"])
	}
	if _, hasRawAmount := signed.Arguments["amount"]; hasRawAmount {
		t.Fatalf("token must sign translated agent arguments, not raw amount: %+v", signed.Arguments)
	}

	// Step 2a: changing account to a different one must NOT verify/execute.
	wrongAccountArgs := map[string]any{
		"type":                 "expense",
		"amount":               "250.50",
		"accountId":            "4915", // Banamex Oro, not Nómina
		"categoryId":           "alimentacion",
		"date":                 "2026-12-03",
		"description":          "Supermercado",
		confirmationTokenField: proposalData.ConfirmationToken,
	}
	if _, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: wrongAccountArgs}); err != nil {
		t.Fatal(err)
	}
	if got := fake.writeCount(); got != 0 {
		t.Fatalf("different account wrote %d rows, want 0", got)
	}

	// Step 2b: repeating with the exact same user arguments verifies and executes.
	confirmSame := map[string]any{
		"type":                 "expense",
		"amount":               "250.50",
		"accountId":            "nomina",
		"categoryId":           "alimentacion",
		"date":                 "2026-12-03",
		"description":          "Supermercado",
		confirmationTokenField: proposalData.ConfirmationToken,
	}
	execRes, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: confirmSame})
	if err != nil {
		t.Fatal(err)
	}
	if execRes.IsError {
		t.Fatalf("confirm with identical user args failed: %+v", decodeResult(t, execRes))
	}
	var execData struct {
		Executed bool `json:"executed"`
	}
	if err := json.Unmarshal(decodeResult(t, execRes).Data, &execData); err != nil {
		t.Fatal(err)
	}
	if !execData.Executed {
		t.Fatal("confirm with identical user args did not execute")
	}

	// Step 2c: equivalent reference (prefixed last4 + accented category + JSON
	// number 250.5 + explicit nulls) resolves to the exact same canonical
	// payload and verifies too.
	confirmEquivalent := map[string]any{
		"type":                 "expense",
		"amount":               250.5,
		"accountId":            "*1234",
		"categoryId":           "Alimentación",
		"date":                 "2026-12-03",
		"description":          "Supermercado",
		"merchant":             nil,
		"transferToAccountId":  nil,
		confirmationTokenField: proposalData.ConfirmationToken,
	}
	execRes2, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: confirmEquivalent})
	if err != nil {
		t.Fatal(err)
	}
	if execRes2.IsError {
		t.Fatalf("confirm with equivalent user args failed: %+v", decodeResult(t, execRes2))
	}

	fake.mu.Lock()
	defer fake.mu.Unlock()
	// fakeStore records every CreateTransaction call; in Postgres the store
	// deduplicates both replays because they share the same IdempotencyKey.
	if len(fake.creates) != 2 {
		t.Fatalf("creates = %d, want 2", len(fake.creates))
	}
	if fake.creates[0].IdempotencyKey == nil || fake.creates[1].IdempotencyKey == nil ||
		*fake.creates[0].IdempotencyKey != *fake.creates[1].IdempotencyKey {
		t.Fatalf("both confirmations must share the same IdempotencyKey: got %v and %v", fake.creates[0].IdempotencyKey, fake.creates[1].IdempotencyKey)
	}
	for i, created := range fake.creates {
		if created.AccountID != testAccountID || created.Amount != 25050 || created.CategoryID == nil || *created.CategoryID != testCategoryID {
			t.Fatalf("create[%d] = %+v, want account=%s cat=%s amount=25050", i, created, testAccountID, testCategoryID)
		}
	}
}

func TestReferenceResolutionAndFormattingEndToEnd(t *testing.T) {
	catID := testCategoryID
	fake := &fakeStore{
		transactions: []store.Transaction{
			{ID: "tx-1", Type: "expense", Amount: 25050, AccountID: testAccountID2, CategoryID: &catID, Date: "2026-12-02", Description: "Cena"},
			{ID: "tx-2", Type: "expense", Amount: 10000, AccountID: testAccountID, CategoryID: nil, Date: "2026-12-01", Description: "Otro"},
		},
	}
	session := connect(t, fake, true, ToolsetCore, ToolsetPlanning)

	// Read tool accepts account last4 and accentless category name, returns cents + readable pesos.
	res, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "search_transactions",
		Arguments: map[string]any{"accountId": "4915", "categoryId": "alimentacion"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError {
		t.Fatalf("search_transactions failed: %+v", decodeResult(t, res))
	}
	var searchData map[string]any
	if err := json.Unmarshal(decodeResult(t, res).Data, &searchData); err != nil {
		t.Fatal(err)
	}
	if searchData["count"] != float64(1) || searchData["totalCents"] != float64(25050) || searchData["total"] != "$250.50" {
		t.Fatalf("unexpected search_transactions data: %+v", searchData)
	}
	txList := searchData["transactions"].([]any)
	firstTx := txList[0].(map[string]any)
	if firstTx["amountCents"] != float64(25050) || firstTx["amount"] != "$250.50" {
		t.Fatalf("transaction missing formatted amount: %+v", firstTx)
	}

	// Transfer resolves both accountId (by name) and transferToAccountId (by last4).
	transferRes, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name: "create_transaction",
		Arguments: map[string]any{
			"type":                "transfer",
			"amount":              "1200",
			"accountId":           "nomina",
			"transferToAccountId": "4915",
			"date":                "2026-12-03",
			"description":         "Pago tarjeta",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if transferRes.IsError {
		t.Fatalf("transfer proposal failed: %+v", decodeResult(t, transferRes))
	}
	var transferData struct {
		Proposal map[string]any `json:"proposal"`
	}
	if err := json.Unmarshal(decodeResult(t, transferRes).Data, &transferData); err != nil {
		t.Fatal(err)
	}
	if transferData.Proposal["accountName"] != "Nómina" || transferData.Proposal["transferToAccountName"] != "Banamex Oro" || transferData.Proposal["amount"] != "$1200.00" {
		t.Fatalf("unexpected transfer proposal: %+v", transferData.Proposal)
	}

	// JSON numbers (parsed via json.Number without floats) and ".50" are accepted.
	for name, tc := range map[string]struct {
		amount    any
		wantCents float64
		wantText  string
	}{
		"json number":  {250.5, 25050, "$250.50"},
		"leading dot":  {".50", 50, "$0.50"},
		"whole number": {42, 4200, "$42.00"},
	} {
		t.Run("accepts "+name, func(t *testing.T) {
			args := createTransactionArgs("1.00")
			args["amount"] = tc.amount
			r, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args})
			if err != nil {
				t.Fatal(err)
			}
			if r.IsError {
				t.Fatalf("expected amount=%v to succeed, got %+v", tc.amount, decodeResult(t, r))
			}
			var data struct {
				Proposal map[string]any `json:"proposal"`
			}
			if err := json.Unmarshal(decodeResult(t, r).Data, &data); err != nil {
				t.Fatal(err)
			}
			if data.Proposal["amountCents"] != tc.wantCents || data.Proposal["amount"] != tc.wantText {
				t.Fatalf("proposal = %+v, want amountCents=%v amount=%q", data.Proposal, tc.wantCents, tc.wantText)
			}
		})
	}

	// Invalid amount (>2 decimals, negative, zero, or non-string/number) returns JSON error with nextActions.
	for name, badAmount := range map[string]any{
		"three decimals":        "250.505",
		"numeric three decimal": 250.505,
		"negative":              "-10.00",
		"zero":                  "0",
		"boolean":               true,
	} {
		t.Run("rejects "+name, func(t *testing.T) {
			args := createTransactionArgs("50.00")
			args["amount"] = badAmount
			r, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_transaction", Arguments: args})
			if err != nil {
				t.Fatal(err)
			}
			if !r.IsError {
				t.Fatalf("expected error for amount=%v", badAmount)
			}
			decoded := decodeResult(t, r)
			if len(decoded.NextActions) == 0 {
				t.Fatalf("error for %s missing nextActions", name)
			}
		})
	}

	// Full-replacement update_* rejects omitted nullable fields instead of wiping them silently.
	t.Run("update_recurring_transaction rejects omitted merchant", func(t *testing.T) {
		r, err := session.CallTool(context.Background(), &mcp.CallToolParams{
			Name: "update_recurring_transaction",
			Arguments: map[string]any{
				"recurringId": "e1111111-1111-4111-8111-111111111111",
				"accountId":   "nomina",
				"categoryId":  "alimentacion",
				"description": "Spotify",
				"amount":      "149.00",
				"frequency":   "monthly",
				"startDate":   "2026-12-01",
				"isActive":    true,
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if !r.IsError {
			t.Fatal("expected error when merchant is omitted in update_recurring_transaction")
		}
		decoded := decodeResult(t, r)
		if len(decoded.NextActions) == 0 || !strings.Contains(decoded.NextActions[0], "list_recurring_transactions") {
			t.Fatalf("expected nextAction mentioning list_recurring_transactions, got %v", decoded.NextActions)
		}
	})

	// Raw amountCents is rejected because the MCP schema exposes amount.
	t.Run("rejects raw amountCents field", func(t *testing.T) {
		r, err := session.CallTool(context.Background(), &mcp.CallToolParams{
			Name: "create_transaction",
			Arguments: map[string]any{
				"type": "expense", "amountCents": 5000, "accountId": "nomina",
				"date": "2026-12-03", "description": "Tacos",
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if !r.IsError {
			t.Fatal("expected error when passing raw amountCents")
		}
	})

	// reconcile_account_yield accepts negative/zero balances (no minimum) and rejects negative yieldAmount.
	t.Run("reconcile_account_yield respects per-field sign rules", func(t *testing.T) {
		negBal := int64(-5000)
		negFake := &fakeStore{
			accounts: []store.Account{{
				ID: testAccountID, Name: "Nómina", Type: "debit", Last4: "1234",
				Currency: "MXN", BalanceCents: &negBal, BalanceTrackingEnabled: true, IsActive: true,
			}},
		}
		negSession := connect(t, negFake, true, ToolsetPlanning)

		okRes, err := negSession.CallTool(context.Background(), &mcp.CallToolParams{
			Name: "reconcile_account_yield",
			Arguments: map[string]any{
				"accountId":           "nomina",
				"expectedBudgBalance": "-50.00",
				"currentBalance":      "0.00",
				"yieldAmount":         "0",
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if okRes.IsError {
			t.Fatalf("expected negative balance / zero yield to succeed, got %+v", decodeResult(t, okRes))
		}

		badYield, err := negSession.CallTool(context.Background(), &mcp.CallToolParams{
			Name: "reconcile_account_yield",
			Arguments: map[string]any{
				"accountId":           "nomina",
				"expectedBudgBalance": "-50.00",
				"currentBalance":      "0.00",
				"yieldAmount":         "-1.00",
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if !badYield.IsError {
			t.Fatal("expected negative yieldAmount to fail")
		}
	})

	// Ambiguous or missing references return candidates + nextActions without mutating.
	t.Run("ambiguous account returns candidates and nextActions", func(t *testing.T) {
		bal := int64(10000)
		ambFake := &fakeStore{
			accounts: []store.Account{
				{ID: testAccountID, Name: "Banamex", Last4: "1111", Type: "credit", BalanceCents: &bal, IsActive: true},
				{ID: testAccountID2, Name: "Banamex", Last4: "2222", Type: "credit", BalanceCents: &bal, IsActive: true},
			},
		}
		ambSession := connect(t, ambFake, true)
		r, err := ambSession.CallTool(context.Background(), &mcp.CallToolParams{
			Name: "create_transaction",
			Arguments: map[string]any{
				"type": "expense", "amount": "20.00", "accountId": "banamex",
				"date": "2026-12-03", "description": "Café",
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if !r.IsError {
			t.Fatal("expected ambiguity error")
		}
		assertCandidatesError(t, decodeResult(t, r), 2, "list_accounts")
		if ambFake.writeCount() != 0 {
			t.Fatal("ambiguous account must never write")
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
	if _, err := New(Options{Store: &fakeStore{}, UserID: testUserID, Toolsets: []string{"bogus"}}); err == nil {
		t.Error("expected error for unknown toolset")
	}
}
