package agent

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/aleonsa/budg/backend/internal/config"
	"github.com/aleonsa/budg/backend/internal/store"
)

func TestListRecentChangesTool(t *testing.T) {
	now := time.Date(2026, 8, 14, 15, 0, 0, 0, time.UTC)
	undoneAt := now.Add(10 * time.Minute)
	undoOf := "chg-1"

	txAfter, _ := json.Marshal(store.Transaction{
		ID: "tx-1", AccountID: "acc-bbva", Type: "expense", Amount: 5500,
		Date: "2026-08-14", Description: "Café",
	})
	budgetBefore, _ := json.Marshal(store.Budget{
		ID: "bud-1", Amount: 500000, Period: "monthly", StartDate: "2026-08-01",
	})
	yieldAfter, _ := json.Marshal(store.YieldReconciliation{
		ID: "yld-1", AccountID: "acc-nu", Date: "2026-08-14", YieldCents: 12500,
	})

	data := &fakeReadStore{
		changeLogs: []store.AgentChangeLog{
			{
				ID: "chg-3", CreatedAt: now.Add(10 * time.Minute), Source: store.ChangeSourceMCP,
				Tool: "undo_change", EntityType: store.ChangeEntityTransaction, EntityID: "tx-1",
				Before: txAfter, UndoOf: &undoOf,
			},
			{
				ID: "chg-2", CreatedAt: now.Add(5 * time.Minute), Source: store.ChangeSourceAppAgent,
				Tool: "reconcile_account_yield", EntityType: store.ChangeEntityYieldReconciliation, EntityID: "yld-1",
				After: yieldAfter,
			},
			{
				ID: "chg-1", CreatedAt: now, Source: store.ChangeSourceMCP,
				Tool: "create_transaction", EntityType: store.ChangeEntityTransaction, EntityID: "tx-1",
				After: txAfter, UndoneAt: &undoneAt,
			},
			{
				ID: "chg-0", CreatedAt: now.Add(-time.Hour), Source: store.ChangeSourceAppAgent,
				Tool: "delete_budget", EntityType: store.ChangeEntityBudget, EntityID: "bud-1",
				Before: budgetBefore,
			},
		},
	}

	registry, err := NewReadOnlyToolRegistry(data, testUser, "2026-08-14")
	if err != nil {
		t.Fatalf("NewReadOnlyToolRegistry: %v", err)
	}

	res := callTool(t, registry, "list_recent_changes", `{"limit":2}`)
	if res.Status != ToolStatusSuccess {
		t.Fatalf("status = %s (%s), want success", res.Status, res.Summary)
	}
	var payload struct {
		Count   int                `json:"count"`
		Changes []recentChangeView `json:"changes"`
	}
	if err := json.Unmarshal(res.Data, &payload); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	if payload.Count != 2 || len(payload.Changes) != 2 {
		t.Fatalf("count = %d/%d, want 2", payload.Count, len(payload.Changes))
	}
	if payload.Changes[0].UndoOf == nil || *payload.Changes[0].UndoOf != "chg-1" {
		t.Fatalf("expected undoOf chg-1, got %+v", payload.Changes[0])
	}
	if payload.Changes[0].Summary == "" || payload.Changes[1].Summary == "" {
		t.Fatalf("expected readable summaries, got %+v", payload.Changes)
	}

	// Null limit uses default (10) and returns all 4 entries.
	resAll := callTool(t, registry, "list_recent_changes", `{"limit":null}`)
	if resAll.Status != ToolStatusSuccess {
		t.Fatalf("null limit status = %s", resAll.Status)
	}
	if err := json.Unmarshal(resAll.Data, &payload); err != nil {
		t.Fatalf("unmarshal all payload: %v", err)
	}
	if payload.Count != 4 || !payload.Changes[2].Undone {
		t.Fatalf("expected 4 changes with chg-1 undone, got %+v", payload)
	}

	// Out-of-range limits fail cleanly.
	for _, bad := range []string{`{"limit":0}`, `{"limit":51}`} {
		badRes := callTool(t, registry, "list_recent_changes", bad)
		if badRes.Status != ToolStatusError {
			t.Fatalf("args %s: status = %s, want error", bad, badRes.Status)
		}
	}
}

func TestUndoChangeToolProposeThenExecuteAndRejections(t *testing.T) {
	now := time.Now().UTC()
	undoneAt := now.Add(-time.Minute)
	undoOf := "chg-active"
	txAfter, _ := json.Marshal(store.Transaction{
		ID: "tx-1", AccountID: "acc-bbva", Type: "expense", Amount: 12000,
		Date: "2026-08-14", Description: "Comida",
	})

	data := sampleWriteStore()
	data.changeLogs = []store.AgentChangeLog{
		{
			ID: "chg-active", CreatedAt: now.Add(-2 * time.Hour), Source: store.ChangeSourceMCP,
			Tool: "create_transaction", EntityType: store.ChangeEntityTransaction, EntityID: "tx-1",
			After: txAfter,
		},
		{
			ID: "chg-undone", CreatedAt: now.Add(-time.Hour), Source: store.ChangeSourceMCP,
			Tool: "create_transaction", EntityType: store.ChangeEntityTransaction, EntityID: "tx-2",
			After: txAfter, UndoneAt: &undoneAt,
		},
		{
			ID: "chg-old", CreatedAt: now.Add(-31 * 24 * time.Hour), Source: store.ChangeSourceMCP,
			Tool: "create_transaction", EntityType: store.ChangeEntityTransaction, EntityID: "tx-3",
			After: txAfter,
		},
		{
			ID: "chg-undo-entry", CreatedAt: now.Add(-30 * time.Minute), Source: store.ChangeSourceMCP,
			Tool: "undo_change", EntityType: store.ChangeEntityTransaction, EntityID: "tx-1",
			Before: txAfter, UndoOf: &undoOf,
		},
	}
	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	registry := mustMutationRegistry(t, data, confirmer)

	// Rejections before proposing.
	for _, tc := range []struct {
		name string
		args string
	}{
		{"empty id", `{"changeId":"   "}`},
		{"not found", `{"changeId":"chg-missing"}`},
		{"already undone", `{"changeId":"chg-undone"}`},
		{"expired", `{"changeId":"chg-old"}`},
		{"undo entry cannot be undone", `{"changeId":"chg-undo-entry"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := callTool(t, registry, "undo_change", tc.args)
			if res.Status != ToolStatusError {
				t.Fatalf("status = %s, want error", res.Status)
			}
			if data.undoCalls != 0 {
				t.Fatalf("undoCalls = %d, want 0", data.undoCalls)
			}
		})
	}

	// Step 1: propose.
	args := `{"changeId":"chg-active"}`
	proposalRes := callTool(t, registry, "undo_change", args)
	if proposalRes.Status != ToolStatusSuccess {
		t.Fatalf("proposal status = %s (%s)", proposalRes.Status, proposalRes.Summary)
	}
	if data.undoCalls != 0 {
		t.Fatalf("undo executed without confirmation")
	}
	var proposal struct {
		ConfirmationToken    string `json:"confirmationToken"`
		RequiresConfirmation bool   `json:"requiresConfirmation"`
	}
	if err := json.Unmarshal(proposalRes.Data, &proposal); err != nil {
		t.Fatalf("decode proposal: %v", err)
	}
	if !proposal.RequiresConfirmation || proposal.ConfirmationToken == "" {
		t.Fatalf("expected confirmation token, got %+v", proposal)
	}

	// Step 2: confirm with MCP source.
	tool, ok := registry.lookup("undo_change")
	if !ok {
		t.Fatal("undo_change not registered")
	}
	ctx := store.WithChangeSource(WithConfirmationToken(context.Background(), proposal.ConfirmationToken), store.ChangeSourceMCP)
	execRes, err := tool.Handler(ctx, json.RawMessage(args))
	if err != nil {
		t.Fatalf("confirmed undo_change: %v", err)
	}
	if execRes.Status != ToolStatusSuccess {
		t.Fatalf("confirmed status = %s (%s)", execRes.Status, execRes.Summary)
	}
	if data.undoCalls != 1 || data.undoID != "chg-active" || data.undoMaxAge != store.DefaultChangeUndoWindow {
		t.Fatalf("unexpected undo call: calls=%d id=%q maxAge=%v", data.undoCalls, data.undoID, data.undoMaxAge)
	}
	if !data.hasAuditCtx || data.lastAudit.Source != store.ChangeSourceMCP || data.lastAudit.Tool != "undo_change" || data.lastAudit.IdempotencyKey == "" {
		t.Fatalf("unexpected audit ctx: ok=%v meta=%+v", data.hasAuditCtx, data.lastAudit)
	}

	// Store sentinel errors translate to safe, clear user errors.
	for _, storeErr := range []error{
		store.ErrChangeAlreadyUndone,
		store.ErrChangeExpired,
		store.ErrChangeStateChanged,
		store.ErrChangeNotReversible,
		store.ErrYieldReconciliationNotLatest,
		store.ErrInsufficientGoalAllocation,
	} {
		data.undoErr = storeErr
		errRes, err := tool.Handler(ctx, json.RawMessage(args))
		if err != nil {
			t.Fatalf("handler error for %v: %v", storeErr, err)
		}
		if errRes.Status != ToolStatusError {
			t.Fatalf("expected error ToolResult for %v, got %s", storeErr, errRes.Status)
		}
	}
}

func TestAll16MutationToolsPropagateChangeAudit(t *testing.T) {
	balance := int64(250_000)
	creditAvail := int64(500_000)
	creditLimit := int64(1_000_000)
	baseStore := func() *fakeWriteStore {
		s := sampleWriteStore()
		s.accounts = []store.Account{
			{ID: "acc-bbva", Name: "BBVA", Type: "debit", Currency: "MXN", BalanceCents: &balance, BalanceTrackingEnabled: true, IsActive: true},
			{ID: "acc-banamex", Name: "Banamex", Type: "credit", Currency: "MXN", AvailableCreditCents: &creditAvail, CreditLimitCents: &creditLimit, BalanceTrackingEnabled: true, IsActive: true},
		}
		s.categories = []store.Category{
			{ID: "cat-food", Name: "Comida", Kind: "expense"},
			{ID: "cat-yield", Name: "Rendimientos", Kind: "income"},
		}
		s.transactions = []store.Transaction{{ID: "tx-1", AccountID: "acc-bbva", Type: "expense", Amount: 5000, Date: "2026-08-14", Description: "Café"}}
		s.budgets = []store.Budget{{ID: "bud-1", Amount: 500000, Period: "monthly", StartDate: "2026-08-01"}}
		s.savingsGoals = []store.SavingsGoal{{ID: "goal-1", Name: "Viaje", TargetAmount: 100000}}
		s.recurring = []store.RecurringTransaction{{ID: "rec-1", AccountID: "acc-bbva", Description: "Renta", Amount: 1000000, Frequency: "monthly", StartDate: "2026-08-01", NextDate: "2026-09-01", IsActive: true}}
		s.msiPurchases = []store.MSIPurchase{{ID: "msi-1", AccountID: "acc-banamex", Description: "Monitor", TotalAmount: 120000, InstallmentCount: 6, StartDate: "2026-08-01", Status: "active"}}
		s.creditCardStatements = map[string][]store.CreditCardStatement{
			"acc-banamex": {{
				ID: "stmt-1", AccountID: "acc-banamex", CycleStartDate: "2026-07-01", CycleEndDate: "2026-07-31",
				PaymentDueDate: "2026-08-20", StatementBalanceCents: 150000, PaidAmountCents: 0, Status: "pending",
			}},
		}
		s.loans = []store.Loan{{
			ID: "loan-1", AccountID: "acc-bbva", Description: "Auto", PrincipalCents: 10000000,
			RemainingCents: 8000000, AnnualRateBps: 1200, TermMonths: 24, MonthlyPaymentCents: 470000,
			StartDate: "2026-01-15", DayOfMonth: 15, Status: "active",
		}}
		s.loanPayments = map[string][]store.LoanPayment{
			"loan-1": {{
				ID: "lp-1", LoanID: "loan-1", Sequence: 1, DueDate: "2026-08-15",
				PrincipalCents: 390000, InterestCents: 80000, TotalCents: 470000, Status: "pending",
			}},
		}
		return s
	}

	cases := []struct {
		tool string
		args string
	}{
		{"create_transaction", `{"type":"expense","amountCents":5000,"accountId":"acc-bbva","categoryId":"cat-food","date":"2026-08-14","description":"Café","merchant":null,"transferToAccountId":null}`},
		{"update_transaction", `{"transactionId":"tx-1","amountCents":6000,"categoryId":null,"date":null,"description":null,"merchant":null}`},
		{"delete_transaction", `{"transactionId":"tx-1"}`},
		{"create_budget", `{"categoryId":null,"amountCents":500000,"period":"monthly","startDate":"2026-09-01"}`},
		{"update_budget", `{"budgetId":"bud-1","categoryId":null,"amountCents":600000,"period":"monthly","startDate":"2026-08-01"}`},
		{"delete_budget", `{"budgetId":"bud-1"}`},
		{"create_savings_goal", `{"name":"Fondo","targetAmountCents":100000,"targetDate":null,"accountId":null,"order":0}`},
		{"update_savings_goal", `{"goalId":"goal-1","name":"Viaje 2","targetAmountCents":200000,"targetDate":null,"accountId":null,"order":0}`},
		{"delete_savings_goal", `{"goalId":"goal-1"}`},
		{"create_recurring_transaction", `{"accountId":"acc-bbva","categoryId":null,"description":"Luz","merchant":null,"amountCents":50000,"frequency":"monthly","startDate":"2026-09-01"}`},
		{"update_recurring_transaction", `{"recurringId":"rec-1","accountId":"acc-bbva","categoryId":null,"description":"Renta 2","merchant":null,"amountCents":1100000,"frequency":"monthly","startDate":"2026-08-01","isActive":true}`},
		{"delete_recurring_transaction", `{"recurringId":"rec-1"}`},
		{"create_msi_purchase", `{"accountId":"acc-banamex","categoryId":null,"description":"Laptop","merchant":null,"totalAmountCents":1200000,"installmentCount":12,"startDate":"2026-09-01"}`},
		{"update_msi_purchase", `{"msiPurchaseId":"msi-1","accountId":"acc-banamex","categoryId":null,"description":"Monitor 2","merchant":null,"totalAmountCents":120000,"installmentCount":6,"startDate":"2026-08-01"}`},
		{"delete_msi_purchase", `{"msiPurchaseId":"msi-1"}`},
		{"reconcile_account_yield", `{"accountId":"acc-bbva","expectedBudgBalanceCents":250000,"currentBalanceCents":255000,"yieldAmountCents":null,"categoryId":"cat-yield","date":"2026-08-14"}`},
		{"pay_credit_card", `{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":"2026-08-14","description":null}`},
		{"pay_loan_installment", `{"loanId":"loan-1","paymentId":null,"date":"2026-08-14","paidTotalCents":null,"paidPrincipalCents":null,"paidInterestCents":null,"categoryId":"cat-food"}`},
		{"add_loan_extra_payment", `{"loanId":"loan-1","amountCents":500000,"date":"2026-08-14","categoryId":"cat-food"}`},
		{"create_account", `{"name":"Nu Débito","type":"debit","institution":"Nu","last4":"1234","color":null,"currency":"MXN","balanceCents":100000,"creditLimitCents":null,"availableCreditCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":900}`},
		{"update_account", `{"accountId":"acc-bbva","name":"BBVA Nómina","institution":null,"last4":null,"color":null,"currency":null,"isActive":null,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`},
		{"reconcile_account_balance", `{"accountId":"acc-bbva","currentAmountCents":260000}`},
		{"create_category", `{"name":"Mascotas","kind":"expense","color":"orange","icon":"PawPrint","parentId":null,"order":5}`},
		{"update_category", `{"categoryId":"cat-food","name":"Restaurantes","color":null,"icon":null,"parentId":null,"order":null}`},
	}

	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	for _, tc := range cases {
		t.Run(tc.tool, func(t *testing.T) {
			data := baseStore()
			registry := mustMutationRegistry(t, data, confirmer)
			proposalRes := callTool(t, registry, tc.tool, tc.args)
			if proposalRes.Status != ToolStatusSuccess {
				t.Fatalf("proposal failed: %s", proposalRes.Summary)
			}
			var prop struct {
				ConfirmationToken string `json:"confirmationToken"`
			}
			if err := json.Unmarshal(proposalRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
				t.Fatalf("expected confirmationToken, got %s (%v)", string(proposalRes.Data), err)
			}
			tool, _ := registry.lookup(tc.tool)
			ctx := store.WithChangeSource(WithConfirmationToken(context.Background(), prop.ConfirmationToken), store.ChangeSourceMCP)
			execRes, err := tool.Handler(ctx, json.RawMessage(tc.args))
			if err != nil {
				t.Fatalf("execute %s: %v", tc.tool, err)
			}
			if execRes.Status != ToolStatusSuccess {
				t.Fatalf("execute %s status = %s (%s)", tc.tool, execRes.Status, execRes.Summary)
			}
			if !data.hasAuditCtx {
				t.Fatalf("%s did not propagate ChangeAuditMeta", tc.tool)
			}
			if data.lastAudit.Source != store.ChangeSourceMCP {
				t.Fatalf("%s source = %q, want %q", tc.tool, data.lastAudit.Source, store.ChangeSourceMCP)
			}
			if data.lastAudit.Tool != tc.tool {
				t.Fatalf("%s tool = %q, want %q", tc.tool, data.lastAudit.Tool, tc.tool)
			}
			if wantKey := stableIdempotencyKey(prop.ConfirmationToken); data.lastAudit.IdempotencyKey != wantKey {
				t.Fatalf("%s idempotencyKey = %q, want %q", tc.tool, data.lastAudit.IdempotencyKey, wantKey)
			}
		})
	}
}

func TestServiceChatSetsAppAgentChangeSource(t *testing.T) {
	data := sampleWriteStore()
	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	args := `{"type":"expense","amountCents":10000,"accountId":"acc-bbva","categoryId":null,"date":"2026-08-14","description":"Tacos","merchant":null,"transferToAccountId":null}`

	token, _, err := confirmer.Issue(testUser, "create_transaction", json.RawMessage(args))
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}

	provider := &scriptedProvider{responses: []ModelResponse{
		{
			FinishReason: FinishReasonToolCalls,
			ToolCalls:    []ToolCall{{ID: "c1", Name: "create_transaction", Arguments: json.RawMessage(args)}},
		},
		{
			FinishReason: FinishReasonCompleted,
			Output:       json.RawMessage(`{"status":"completed","message":"Listo","summary":"ok","artifacts":[]}`),
		},
	}}
	service, err := NewService(provider, data, confirmer, config.AgentConfig{
		MaxSteps: 4, MaxToolCalls: 8, MaxOutputTokens: 512,
	})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	res, err := service.Chat(context.Background(), testUser, userTurn("Confirmo"), nil, token, nil)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if res.Outcome != OutcomeCompleted {
		t.Fatalf("outcome = %s, want completed", res.Outcome)
	}
	if !data.hasAuditCtx || data.lastAudit.Source != store.ChangeSourceAppAgent || data.lastAudit.Tool != "create_transaction" {
		t.Fatalf("unexpected audit meta: ok=%v meta=%+v", data.hasAuditCtx, data.lastAudit)
	}
}
