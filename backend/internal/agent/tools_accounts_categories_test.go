package agent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/aleonsa/budg/backend/internal/store"
)

func TestCreateAndUpdateAccountTools(t *testing.T) {
	data := sampleWriteStore()
	data.accounts[0].BalanceTrackingEnabled = true
	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	registry := mustMutationRegistry(t, data, confirmer)

	// 1) create_account (credit) propose -> confirm.
	createArgs := `{"name":"Nu Crédito","type":"credit","institution":"Nu","last4":"9012","color":"navy","currency":"MXN","balanceCents":null,"creditLimitCents":3000000,"availableCreditCents":2500000,"statementCutDay":15,"paymentDueDay":5,"annualYieldBps":null}`
	propRes := callTool(t, registry, "create_account", createArgs)
	if propRes.Status != ToolStatusSuccess || data.accountCreateCalls != 0 {
		t.Fatalf("create_account proposal status=%s calls=%d (%s)", propRes.Status, data.accountCreateCalls, propRes.Summary)
	}
	var prop struct {
		ConfirmationToken string `json:"confirmationToken"`
	}
	if err := json.Unmarshal(propRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("expected confirmation token: %v", err)
	}

	createTool, _ := registry.lookup("create_account")
	execRes, err := createTool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(createArgs))
	if err != nil || execRes.Status != ToolStatusSuccess || data.accountCreateCalls != 1 {
		t.Fatalf("create_account confirmed failed: err=%v status=%s calls=%d", err, execRes.Status, data.accountCreateCalls)
	}
	if !data.accountCreateInput.TrackBalance || data.accountCreateInput.Type != "credit" ||
		data.accountCreateInput.CreditLimitCents == nil || *data.accountCreateInput.CreditLimitCents != 3_000_000 ||
		data.accountCreateInput.Color == nil || *data.accountCreateInput.Color != "navy" {
		t.Fatalf("unexpected accountCreateInput: %+v", data.accountCreateInput)
	}

	// 1b) create_account (debit) with optional institution, last4, and color omitted/null.
	optArgs := `{"name":"Ahorro","type":"debit","institution":null,"last4":null,"color":"forest","currency":"MXN","balanceCents":500000,"creditLimitCents":null,"availableCreditCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":900}`
	optProp := callTool(t, registry, "create_account", optArgs)
	if optProp.Status != ToolStatusSuccess {
		t.Fatalf("create_account optional proposal failed: %s", optProp.Summary)
	}
	if err := json.Unmarshal(optProp.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("expected confirmation token for optional create_account: %v", err)
	}
	optExec, err := createTool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(optArgs))
	if err != nil || optExec.Status != ToolStatusSuccess || data.accountCreateCalls != 2 {
		t.Fatalf("create_account optional confirmed failed: err=%v status=%s calls=%d", err, optExec.Status, data.accountCreateCalls)
	}
	if data.accountCreateInput.Institution != "" || data.accountCreateInput.Last4 != "" ||
		data.accountCreateInput.Color == nil || *data.accountCreateInput.Color != "forest" {
		t.Fatalf("unexpected optional accountCreateInput: %+v", data.accountCreateInput)
	}

	// Rejections on create_account.
	for _, bad := range []string{
		`{"name":"Bad","type":"debit","institution":"Nu","last4":"12","color":null,"currency":"MXN","balanceCents":100,"creditLimitCents":null,"availableCreditCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"name":"Bad","type":"debit","institution":"Nu","last4":"1234","color":"purple","currency":"MXN","balanceCents":100,"creditLimitCents":null,"availableCreditCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"name":"Bad","type":"debit","institution":"Nu","last4":"1234","color":null,"currency":"MXN","balanceCents":null,"creditLimitCents":null,"availableCreditCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"name":"Bad","type":"debit","institution":"Nu","last4":"1234","color":null,"currency":"MXN","balanceCents":100,"creditLimitCents":1000,"availableCreditCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"name":"Bad","type":"credit","institution":"Nu","last4":"1234","color":null,"currency":"MXN","balanceCents":100,"creditLimitCents":1000,"availableCreditCents":1000,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"name":"Bad","type":"credit","institution":"Nu","last4":"1234","color":null,"currency":"MXN","balanceCents":null,"creditLimitCents":1000,"availableCreditCents":1000,"statementCutDay":30,"paymentDueDay":null,"annualYieldBps":null}`,
	} {
		if res := callTool(t, registry, "create_account", bad); res.Status != ToolStatusError {
			t.Fatalf("create_account bad %s: status=%s, want error", bad, res.Status)
		}
	}

	// 2) update_account (partial: deactivate + color) propose -> confirm.
	updateArgs := `{"accountId":"acc-bbva","name":null,"institution":null,"last4":null,"color":"plum","currency":null,"isActive":false,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`
	updProp := callTool(t, registry, "update_account", updateArgs)
	if updProp.Status != ToolStatusSuccess || data.accountUpdateCalls != 0 {
		t.Fatalf("update_account proposal failed: %s", updProp.Summary)
	}
	if err := json.Unmarshal(updProp.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("expected token: %v", err)
	}
	updTool, _ := registry.lookup("update_account")
	updExec, err := updTool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(updateArgs))
	if err != nil || updExec.Status != ToolStatusSuccess || data.accountUpdateCalls != 1 {
		t.Fatalf("update_account confirmed failed: err=%v status=%s calls=%d", err, updExec.Status, data.accountUpdateCalls)
	}
	if data.accountUpdatePatch.IsActive == nil || *data.accountUpdatePatch.IsActive != false ||
		!data.accountUpdatePatch.Color.Set || data.accountUpdatePatch.Color.Value == nil || *data.accountUpdatePatch.Color.Value != "plum" ||
		data.accountUpdatePatch.Name != nil || data.accountUpdatePatch.CreditLimitCents.Set ||
		data.accountUpdatePatch.AnnualYieldBps.Set {
		t.Fatalf("update_account must be partial; got patch=%+v", data.accountUpdatePatch)
	}

	// Rejections on update_account: all null, invalid color, bad last4, credit field on debit, yield on credit, unknown account.
	for _, bad := range []string{
		`{"accountId":"acc-bbva","name":null,"institution":null,"last4":null,"color":null,"currency":null,"isActive":null,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"accountId":"acc-bbva","name":null,"institution":null,"last4":null,"color":"magenta","currency":null,"isActive":null,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"accountId":"acc-bbva","name":null,"institution":null,"last4":"12","color":null,"currency":null,"isActive":null,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"accountId":"acc-bbva","name":null,"institution":null,"last4":null,"color":null,"currency":null,"isActive":null,"creditLimitCents":500000,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
		`{"accountId":"acc-banamex","name":null,"institution":null,"last4":null,"color":null,"currency":null,"isActive":null,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":900}`,
		`{"accountId":"missing","name":"X","institution":null,"last4":null,"color":null,"currency":null,"isActive":null,"creditLimitCents":null,"statementCutDay":null,"paymentDueDay":null,"annualYieldBps":null}`,
	} {
		if res := callTool(t, registry, "update_account", bad); res.Status != ToolStatusError {
			t.Fatalf("update_account bad %s: status=%s, want error", bad, res.Status)
		}
	}
}

func TestReconcileAccountBalanceTool(t *testing.T) {
	data := sampleWriteStore()
	data.accounts[0].BalanceTrackingEnabled = true
	untrackedBal := int64(50_000)
	data.accounts = append(data.accounts, store.Account{
		ID: "acc-untracked", Name: "Legacy", Type: "debit", Currency: "MXN",
		BalanceCents: &untrackedBal, BalanceTrackingEnabled: false, IsActive: true,
	})
	confirmer, _ := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	registry := mustMutationRegistry(t, data, confirmer)

	// Propose debit reconciliation.
	args := `{"accountId":"acc-bbva","currentAmountCents":2600000}`
	propRes := callTool(t, registry, "reconcile_account_balance", args)
	if propRes.Status != ToolStatusSuccess || data.accountReconcileCalls != 0 {
		t.Fatalf("reconcile proposal failed: %s (calls=%d)", propRes.Summary, data.accountReconcileCalls)
	}
	var prop struct {
		ConfirmationToken string `json:"confirmationToken"`
		Proposal          struct {
			PreviousAmountCents int64 `json:"previousAmountCents"`
			CurrentAmountCents  int64 `json:"currentAmountCents"`
			DeltaCents          int64 `json:"deltaCents"`
		} `json:"proposal"`
	}
	if err := json.Unmarshal(propRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("unmarshal proposal: %v", err)
	}
	if prop.Proposal.PreviousAmountCents != 2_540_050 || prop.Proposal.DeltaCents != 59_950 {
		t.Fatalf("unexpected reconcile proposal: %+v", prop.Proposal)
	}

	tool, _ := registry.lookup("reconcile_account_balance")
	execRes, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(args))
	if err != nil || execRes.Status != ToolStatusSuccess || data.accountReconcileCalls != 1 || data.accountReconcileAmount != 2_600_000 {
		t.Fatalf("reconcile confirmed failed: err=%v status=%s calls=%d amt=%d", err, execRes.Status, data.accountReconcileCalls, data.accountReconcileAmount)
	}

	// Rejections: untracked, same balance (delta=0), negative credit available.
	for _, bad := range []string{
		`{"accountId":"acc-untracked","currentAmountCents":60000}`,
		`{"accountId":"acc-bbva","currentAmountCents":2540050}`,
		`{"accountId":"acc-banamex","currentAmountCents":-100}`,
	} {
		if res := callTool(t, registry, "reconcile_account_balance", bad); res.Status != ToolStatusError {
			t.Fatalf("reconcile bad %s: status=%s, want error", bad, res.Status)
		}
	}
}

func TestCreateAndUpdateCategoryTools(t *testing.T) {
	data := sampleWriteStore()
	confirmer, _ := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	registry := mustMutationRegistry(t, data, confirmer)

	// 1) create_category with defaults + valid same-kind parentId.
	createArgs := `{"name":"Café","kind":"expense","color":null,"icon":null,"parentId":"cat-food","order":null}`
	propRes := callTool(t, registry, "create_category", createArgs)
	if propRes.Status != ToolStatusSuccess || data.categoryCreateCalls != 0 {
		t.Fatalf("create_category proposal failed: %s", propRes.Summary)
	}
	var prop struct {
		ConfirmationToken string `json:"confirmationToken"`
	}
	if err := json.Unmarshal(propRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("expected token: %v", err)
	}
	createTool, _ := registry.lookup("create_category")
	execRes, err := createTool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(createArgs))
	if err != nil || execRes.Status != ToolStatusSuccess || data.categoryCreateCalls != 1 {
		t.Fatalf("create_category confirmed failed: err=%v status=%s calls=%d", err, execRes.Status, data.categoryCreateCalls)
	}
	if data.categoryCreateInput.Color != defaultCategoryColor || data.categoryCreateInput.Icon != defaultCategoryIcon ||
		data.categoryCreateInput.ParentID == nil || *data.categoryCreateInput.ParentID != "cat-food" {
		t.Fatalf("unexpected categoryCreateInput: %+v", data.categoryCreateInput)
	}

	// Rejections on create_category: parent kind mismatch, bad color, bad kind.
	for _, bad := range []string{
		`{"name":"X","kind":"expense","color":null,"icon":null,"parentId":"cat-salary","order":null}`,
		`{"name":"X","kind":"expense","color":"magenta","icon":null,"parentId":null,"order":null}`,
		`{"name":"X","kind":"transfer","color":null,"icon":null,"parentId":null,"order":null}`,
	} {
		if res := callTool(t, registry, "create_category", bad); res.Status != ToolStatusError {
			t.Fatalf("create_category bad %s: status=%s, want error", bad, res.Status)
		}
	}

	// 2) update_category (partial).
	updArgs := `{"categoryId":"cat-food","name":"Comida y Restaurantes","color":null,"icon":null,"parentId":null,"order":null}`
	updProp := callTool(t, registry, "update_category", updArgs)
	if updProp.Status != ToolStatusSuccess || data.categoryUpdateCalls != 0 {
		t.Fatalf("update_category proposal failed: %s", updProp.Summary)
	}
	if err := json.Unmarshal(updProp.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("expected token: %v", err)
	}
	updTool, _ := registry.lookup("update_category")
	updExec, err := updTool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(updArgs))
	if err != nil || updExec.Status != ToolStatusSuccess || data.categoryUpdateCalls != 1 {
		t.Fatalf("update_category confirmed failed: err=%v status=%s calls=%d", err, updExec.Status, data.categoryUpdateCalls)
	}
	if data.categoryUpdatePatch.Name == nil || *data.categoryUpdatePatch.Name != "Comida y Restaurantes" ||
		data.categoryUpdatePatch.Color != nil || data.categoryUpdatePatch.Icon != nil ||
		data.categoryUpdatePatch.ParentID.Set || data.categoryUpdatePatch.SortOrder != nil {
		t.Fatalf("update_category must be partial; got patch=%+v", data.categoryUpdatePatch)
	}

	// Rejections on update_category: all null, self-parent, mismatched parent kind.
	for _, bad := range []string{
		`{"categoryId":"cat-food","name":null,"color":null,"icon":null,"parentId":null,"order":null}`,
		`{"categoryId":"cat-food","name":null,"color":null,"icon":null,"parentId":"cat-food","order":null}`,
		`{"categoryId":"cat-food","name":null,"color":null,"icon":null,"parentId":"cat-salary","order":null}`,
	} {
		if res := callTool(t, registry, "update_category", bad); res.Status != ToolStatusError {
			t.Fatalf("update_category bad %s: status=%s, want error", bad, res.Status)
		}
	}
}

func TestSummarizeChangeLogForNewFinanceEntities(t *testing.T) {
	cases := []struct {
		entry    store.AgentChangeLog
		contains []string
	}{
		{
			entry: store.AgentChangeLog{
				Tool: "pay_loan_installment", EntityType: store.ChangeEntityLoanPayment, EntityID: "lp-1",
				Before: json.RawMessage(`{"sequence":2,"totalCents":470000,"dueDate":"2026-08-15"}`),
				After:  json.RawMessage(`{"sequence":2,"paidTotalCents":470000,"paidAt":"2026-08-14"}`),
			},
			contains: []string{"Registró", "pago de préstamo", "mensualidad 2", "$4700.00"},
		},
		{
			entry: store.AgentChangeLog{
				Tool: "add_loan_extra_payment", EntityType: store.ChangeEntityLoanPayment, EntityID: "lp-extra",
				After: json.RawMessage(`{"sequence":0,"paidTotalCents":1000000,"paidAt":"2026-08-14"}`),
			},
			contains: []string{"Registró", "pago de préstamo", "aportación a capital", "$10000.00"},
		},
		{
			entry: store.AgentChangeLog{
				Tool: "reconcile_account_balance", EntityType: store.ChangeEntityAccount, EntityID: "acc-1",
				Before: json.RawMessage(`{"name":"BBVA","type":"debit","last4":"4321"}`),
				After:  json.RawMessage(`{"name":"BBVA","type":"debit","last4":"4321"}`),
			},
			contains: []string{"Concilió saldo de", "cuenta", "BBVA", "4321"},
		},
		{
			entry: store.AgentChangeLog{
				Tool: "create_account", EntityType: store.ChangeEntityAccount, EntityID: "acc-2",
				After: json.RawMessage(`{"name":"Ahorro","type":"debit","last4":""}`),
			},
			contains: []string{"Creó", "cuenta", "Ahorro (debit)"},
		},
		{
			entry: store.AgentChangeLog{
				Tool: "create_category", EntityType: store.ChangeEntityCategory, EntityID: "cat-1",
				After: json.RawMessage(`{"name":"Mascotas","kind":"expense"}`),
			},
			contains: []string{"Creó", "categoría", "Mascotas", "expense"},
		},
	}

	for _, tc := range cases {
		got := summarizeChangeLog(tc.entry)
		for _, want := range tc.contains {
			if !strings.Contains(got, want) {
				t.Errorf("summarizeChangeLog(%s) = %q, want substring %q", tc.entry.Tool, got, want)
			}
		}
	}
}
