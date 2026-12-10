package agent

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/aleonsa/budg/backend/internal/store"
)

func TestListCreditCardStatementsTool(t *testing.T) {
	minPay := int64(25_000)
	data := sampleStore()
	data.creditCardStatements = map[string][]store.CreditCardStatement{
		"acc-banamex": {
			{
				ID: "stmt-new", AccountID: "acc-banamex",
				CycleStartDate: "2026-07-16", CycleEndDate: "2026-08-15", PaymentDueDate: "2026-09-05",
				StatementBalanceCents: 200_000, MinimumPaymentCents: &minPay, PaidAmountCents: 50_000, Status: "partial",
			},
			{
				ID: "stmt-paid", AccountID: "acc-banamex",
				CycleStartDate: "2026-06-16", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05",
				StatementBalanceCents: 100_000, PaidAmountCents: 100_000, Status: "paid",
			},
		},
	}
	registry, err := NewReadOnlyToolRegistry(data, testUser, "2026-08-14")
	if err != nil {
		t.Fatalf("NewReadOnlyToolRegistry: %v", err)
	}

	res := callTool(t, registry, "list_credit_card_statements", `{"accountId":"acc-banamex"}`)
	if res.Status != ToolStatusSuccess {
		t.Fatalf("status = %s (%s)", res.Status, res.Summary)
	}
	var payload struct {
		AccountID  string                    `json:"accountId"`
		Statements []creditCardStatementView `json:"statements"`
	}
	if err := json.Unmarshal(res.Data, &payload); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if payload.AccountID != "acc-banamex" || len(payload.Statements) != 2 {
		t.Fatalf("unexpected payload: %+v", payload)
	}
	if payload.Statements[0].RemainingCents != 150_000 || payload.Statements[0].Status != "partial" {
		t.Fatalf("first statement = %+v, want remaining 150000 partial", payload.Statements[0])
	}
	if payload.Statements[1].RemainingCents != 0 {
		t.Fatalf("paid statement remaining = %d, want 0", payload.Statements[1].RemainingCents)
	}

	// Non-credit account and missing accountId are rejected.
	for _, bad := range []string{`{"accountId":"acc-bbva"}`, `{"accountId":""}`, `{"accountId":"missing"}`} {
		errRes := callTool(t, registry, "list_credit_card_statements", bad)
		if errRes.Status != ToolStatusError {
			t.Fatalf("args %s: status = %s, want error", bad, errRes.Status)
		}
	}
}

func TestPayCreditCardToolDefaultsAndConfirmFlow(t *testing.T) {
	data := sampleWriteStore()
	data.accounts[0].BalanceTrackingEnabled = true
	data.creditCardStatements = map[string][]store.CreditCardStatement{
		"acc-banamex": {
			{
				ID: "stmt-newer", AccountID: "acc-banamex",
				CycleStartDate: "2026-07-16", CycleEndDate: "2026-08-15", PaymentDueDate: "2026-09-05",
				StatementBalanceCents: 300_000, PaidAmountCents: 0, Status: "pending",
			},
			{
				ID: "stmt-oldest-overdue", AccountID: "acc-banamex",
				CycleStartDate: "2026-06-16", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05",
				StatementBalanceCents: 200_000, PaidAmountCents: 40_000, Status: "overdue",
			},
			{
				ID: "stmt-already-paid", AccountID: "acc-banamex",
				CycleStartDate: "2026-05-16", CycleEndDate: "2026-06-15", PaymentDueDate: "2026-07-05",
				StatementBalanceCents: 100_000, PaidAmountCents: 100_000, Status: "paid",
			},
		},
	}

	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	registry := mustMutationRegistry(t, data, confirmer)

	// Default statement -> oldest unpaid (stmt-oldest-overdue) and default amount -> remaining (160_000).
	args := `{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`
	proposalRes := callTool(t, registry, "pay_credit_card", args)
	if proposalRes.Status != ToolStatusSuccess {
		t.Fatalf("proposal failed: %s", proposalRes.Summary)
	}
	if data.createCalls != 0 {
		t.Fatalf("proposal executed write: createCalls=%d", data.createCalls)
	}
	var prop struct {
		ConfirmationToken    string `json:"confirmationToken"`
		RequiresConfirmation bool   `json:"requiresConfirmation"`
		Proposal             struct {
			CreditCardStatementID string `json:"creditCardStatementId"`
			AmountCents           int64  `json:"amountCents"`
			Date                  string `json:"date"`
		} `json:"proposal"`
	}
	if err := json.Unmarshal(proposalRes.Data, &prop); err != nil {
		t.Fatalf("unmarshal proposal: %v", err)
	}
	if !prop.RequiresConfirmation || prop.ConfirmationToken == "" {
		t.Fatalf("expected confirmation token, got %+v", prop)
	}
	if prop.Proposal.CreditCardStatementID != "stmt-oldest-overdue" || prop.Proposal.AmountCents != 160_000 || prop.Proposal.Date != "2026-08-14" {
		t.Fatalf("unexpected default proposal: %+v", prop.Proposal)
	}

	// Confirm with valid token executes once.
	tool, _ := registry.lookup("pay_credit_card")
	confirmedCtx := WithConfirmationToken(context.Background(), prop.ConfirmationToken)
	execRes, err := tool.Handler(confirmedCtx, json.RawMessage(args))
	if err != nil {
		t.Fatalf("confirmed call: %v", err)
	}
	if execRes.Status != ToolStatusSuccess || data.createCalls != 1 {
		t.Fatalf("status=%s calls=%d (%s)", execRes.Status, data.createCalls, execRes.Summary)
	}
	if data.createInput.Type != "transfer" || data.createInput.AccountID != "acc-bbva" ||
		data.createInput.TransferToAccount == nil || *data.createInput.TransferToAccount != "acc-banamex" ||
		data.createInput.CreditCardStatementID == nil || *data.createInput.CreditCardStatementID != "stmt-oldest-overdue" ||
		data.createInput.Amount != 160_000 || data.createInput.IdempotencyKey == nil {
		t.Fatalf("unexpected transfer input: %+v", data.createInput)
	}

	// Retry with same token after statement became paid returns existing tx without creating another.
	key := *data.createInput.IdempotencyKey
	stmtID := "stmt-oldest-overdue"
	data.transactions = append(data.transactions, store.Transaction{
		ID: "new-tx-id", Type: "transfer", Amount: 160_000, AccountID: "acc-bbva",
		CreditCardStatementID: &stmtID, IdempotencyKey: &key,
	})
	data.creditCardStatements["acc-banamex"] = nil
	retryRes, err := tool.Handler(confirmedCtx, json.RawMessage(args))
	if err != nil {
		t.Fatalf("retry call: %v", err)
	}
	if retryRes.Status != ToolStatusSuccess || data.createCalls != 1 {
		t.Fatalf("retry status=%s calls=%d, want success with 1 create call", retryRes.Status, data.createCalls)
	}

	// Altered arguments re-propose instead of executing.
	data.creditCardStatements["acc-banamex"] = []store.CreditCardStatement{{
		ID: "stmt-newer", AccountID: "acc-banamex", CycleEndDate: "2026-08-15", PaymentDueDate: "2026-09-05",
		StatementBalanceCents: 300_000, PaidAmountCents: 0, Status: "pending",
	}}
	altered := `{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":"stmt-newer","amountCents":50000,"date":"2026-08-14","description":"Abono"}`
	alteredRes, err := tool.Handler(confirmedCtx, json.RawMessage(altered))
	if err != nil || alteredRes.Status != ToolStatusSuccess || data.createCalls != 1 {
		t.Fatalf("altered args should re-propose without executing: err=%v status=%s calls=%d", err, alteredRes.Status, data.createCalls)
	}
}

func TestPayCreditCardToolErrors(t *testing.T) {
	data := sampleWriteStore()
	data.accounts[0].BalanceTrackingEnabled = true
	usdBal := int64(50_000)
	data.accounts = append(data.accounts,
		store.Account{ID: "acc-usd", Name: "USD Debit", Type: "debit", Currency: "USD", BalanceCents: &usdBal, BalanceTrackingEnabled: true, IsActive: true},
		store.Account{ID: "acc-untracked", Name: "Untracked", Type: "debit", Currency: "MXN", BalanceCents: &usdBal, BalanceTrackingEnabled: false, IsActive: true},
	)
	data.creditCardStatements = map[string][]store.CreditCardStatement{
		"acc-banamex": {{
			ID: "stmt-paid", AccountID: "acc-banamex", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05",
			StatementBalanceCents: 100_000, PaidAmountCents: 100_000, Status: "paid",
		}},
	}
	confirmer, _ := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	registry := mustMutationRegistry(t, data, confirmer)

	for _, bad := range []string{
		`{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-bbva","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`,
		`{"fromAccountId":"acc-banamex","creditCardAccountId":"acc-bbva","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`,
		`{"fromAccountId":"acc-usd","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`,
		`{"fromAccountId":"acc-untracked","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`,
		`{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`,
		`{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":"stmt-paid","amountCents":null,"date":null,"description":null}`,
		`{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":"stmt-missing","amountCents":1000,"date":null,"description":null}`,
		`{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":"stmt-paid","amountCents":0,"date":null,"description":null}`,
		`{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":"stmt-paid","amountCents":1000,"date":"bad-date","description":null}`,
	} {
		res := callTool(t, registry, "pay_credit_card", bad)
		if res.Status != ToolStatusError {
			t.Fatalf("args %s: status=%s, want error", bad, res.Status)
		}
	}
}

func TestListLoansAndGetLoanTools(t *testing.T) {
	paidAmt := int64(470_000)
	paidAt := "2026-07-15"
	data := sampleStore()
	data.loans = []store.Loan{
		{ID: "loan-active", AccountID: "acc-bbva", Description: "Auto", PrincipalCents: 10_000_000, RemainingCents: 8_000_000, AnnualRateBps: 1200, TermMonths: 24, MonthlyPaymentCents: 470_000, StartDate: "2026-06-15", DayOfMonth: 15, Status: "active"},
		{ID: "loan-done", AccountID: "acc-bbva", Description: "Personal", PrincipalCents: 2_000_000, RemainingCents: 0, AnnualRateBps: 1000, TermMonths: 12, MonthlyPaymentCents: 175_000, StartDate: "2025-01-15", DayOfMonth: 15, Status: "paid_off"},
	}
	data.loanPayments = map[string][]store.LoanPayment{
		"loan-active": {
			{ID: "lp-1", LoanID: "loan-active", Sequence: 1, DueDate: "2026-07-15", PrincipalCents: 370_000, InterestCents: 100_000, TotalCents: 470_000, PaidTotalCents: &paidAmt, Status: "paid", PaidAt: &paidAt},
			{ID: "lp-2", LoanID: "loan-active", Sequence: 2, DueDate: "2026-08-15", PrincipalCents: 375_000, InterestCents: 95_000, TotalCents: 470_000, Status: "pending"},
			{ID: "lp-3", LoanID: "loan-active", Sequence: 3, DueDate: "2026-09-15", PrincipalCents: 380_000, InterestCents: 90_000, TotalCents: 470_000, Status: "pending"},
		},
	}
	registry, err := NewReadOnlyToolRegistry(data, testUser, "2026-08-14")
	if err != nil {
		t.Fatalf("NewReadOnlyToolRegistry: %v", err)
	}

	// Default excludes paid_off.
	res := callTool(t, registry, "list_loans", `{"includePaidOff":null}`)
	if res.Status != ToolStatusSuccess {
		t.Fatalf("list_loans failed: %s", res.Summary)
	}
	var listPayload struct {
		Loans                     []loanView `json:"loans"`
		ActiveRemainingTotalCents int64      `json:"activeRemainingTotalCents"`
	}
	if err := json.Unmarshal(res.Data, &listPayload); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(listPayload.Loans) != 1 || listPayload.Loans[0].ID != "loan-active" || listPayload.ActiveRemainingTotalCents != 8_000_000 {
		t.Fatalf("unexpected list_loans payload: %+v", listPayload)
	}

	// includePaidOff=true returns both.
	resAll := callTool(t, registry, "list_loans", `{"includePaidOff":true}`)
	if err := json.Unmarshal(resAll.Data, &listPayload); err != nil || len(listPayload.Loans) != 2 {
		t.Fatalf("includePaidOff=true got %d loans (err=%v), want 2", len(listPayload.Loans), err)
	}

	// get_loan returns full schedule and nextPaymentId.
	getRes := callTool(t, registry, "get_loan", `{"loanId":"loan-active"}`)
	if getRes.Status != ToolStatusSuccess {
		t.Fatalf("get_loan failed: %s", getRes.Summary)
	}
	var getPayload struct {
		Loan          loanView          `json:"loan"`
		Payments      []loanPaymentView `json:"payments"`
		PaidCount     int               `json:"paidCount"`
		PendingCount  int               `json:"pendingCount"`
		NextPaymentID string            `json:"nextPaymentId"`
	}
	if err := json.Unmarshal(getRes.Data, &getPayload); err != nil {
		t.Fatalf("unmarshal get_loan: %v", err)
	}
	if getPayload.Loan.ID != "loan-active" || len(getPayload.Payments) != 3 ||
		getPayload.PaidCount != 1 || getPayload.PendingCount != 2 || getPayload.NextPaymentID != "lp-2" {
		t.Fatalf("unexpected get_loan payload: %+v", getPayload)
	}

	if missing := callTool(t, registry, "get_loan", `{"loanId":"missing"}`); missing.Status != ToolStatusError {
		t.Fatalf("missing loan status=%s, want error", missing.Status)
	}
}

func TestPayLoanInstallmentAndExtraPaymentTools(t *testing.T) {
	data := sampleWriteStore()
	data.loans = []store.Loan{{
		ID: "loan-1", AccountID: "acc-bbva", Description: "Auto", PrincipalCents: 10_000_000,
		RemainingCents: 5_000_000, AnnualRateBps: 1200, TermMonths: 24, MonthlyPaymentCents: 470_000,
		StartDate: "2026-01-15", DayOfMonth: 15, Status: "active",
	}}
	data.loanPayments = map[string][]store.LoanPayment{
		"loan-1": {
			{ID: "lp-1", LoanID: "loan-1", Sequence: 1, DueDate: "2026-08-15", PrincipalCents: 420_000, InterestCents: 50_000, TotalCents: 470_000, Status: "pending"},
			{ID: "lp-2", LoanID: "loan-1", Sequence: 2, DueDate: "2026-09-15", PrincipalCents: 425_000, InterestCents: 45_000, TotalCents: 470_000, Status: "pending"},
		},
	}
	data.loanExtraSchedule = []store.LoanPayment{{ID: "lp-2", Status: "pending"}}

	confirmer, _ := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	registry := mustMutationRegistry(t, data, confirmer)

	// 1) pay_loan_installment: propose then confirm.
	payArgs := `{"loanId":"loan-1","paymentId":null,"date":null,"paidTotalCents":null,"paidPrincipalCents":null,"paidInterestCents":null,"categoryId":"cat-food"}`
	propRes := callTool(t, registry, "pay_loan_installment", payArgs)
	if propRes.Status != ToolStatusSuccess || data.loanPayCalls != 0 {
		t.Fatalf("pay proposal status=%s calls=%d (%s)", propRes.Status, data.loanPayCalls, propRes.Summary)
	}
	var prop struct {
		ConfirmationToken string `json:"confirmationToken"`
		Proposal          struct {
			PaymentID string `json:"paymentId"`
			Sequence  int    `json:"sequence"`
		} `json:"proposal"`
	}
	if err := json.Unmarshal(propRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
		t.Fatalf("unmarshal pay proposal: %v (%s)", err, string(propRes.Data))
	}
	if prop.Proposal.PaymentID != "lp-1" || prop.Proposal.Sequence != 1 {
		t.Fatalf("unexpected pay proposal: %+v", prop.Proposal)
	}

	payTool, _ := registry.lookup("pay_loan_installment")
	execRes, err := payTool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(payArgs))
	if err != nil || execRes.Status != ToolStatusSuccess || data.loanPayCalls != 1 || data.loanPayPaymentID != "lp-1" {
		t.Fatalf("confirmed pay failed: err=%v status=%s calls=%d pid=%s", err, execRes.Status, data.loanPayCalls, data.loanPayPaymentID)
	}

	// Out-of-order paymentId, lower total without principal, income category are rejected.
	for _, bad := range []string{
		`{"loanId":"loan-1","paymentId":"lp-2","date":null,"paidTotalCents":null,"paidPrincipalCents":null,"paidInterestCents":null,"categoryId":null}`,
		`{"loanId":"loan-1","paymentId":"lp-1","date":null,"paidTotalCents":300000,"paidPrincipalCents":null,"paidInterestCents":null,"categoryId":null}`,
		`{"loanId":"loan-1","paymentId":"lp-1","date":null,"paidTotalCents":null,"paidPrincipalCents":null,"paidInterestCents":null,"categoryId":"cat-salary"}`,
	} {
		if res := callTool(t, registry, "pay_loan_installment", bad); res.Status != ToolStatusError {
			t.Fatalf("pay bad args %s: status=%s, want error", bad, res.Status)
		}
	}

	// 2) add_loan_extra_payment: propose then confirm.
	extraArgs := `{"loanId":"loan-1","amountCents":1000000,"date":"2026-08-14","categoryId":null}`
	extraPropRes := callTool(t, registry, "add_loan_extra_payment", extraArgs)
	if extraPropRes.Status != ToolStatusSuccess || data.loanExtraCalls != 0 {
		t.Fatalf("extra proposal status=%s calls=%d (%s)", extraPropRes.Status, data.loanExtraCalls, extraPropRes.Summary)
	}
	var extraProp struct {
		ConfirmationToken string `json:"confirmationToken"`
		Proposal          struct {
			RemainingBeforeCents int64 `json:"remainingBeforeCents"`
			RemainingAfterCents  int64 `json:"remainingAfterCents"`
		} `json:"proposal"`
	}
	if err := json.Unmarshal(extraPropRes.Data, &extraProp); err != nil || extraProp.ConfirmationToken == "" {
		t.Fatalf("unmarshal extra proposal: %v", err)
	}
	if extraProp.Proposal.RemainingBeforeCents != 5_000_000 || extraProp.Proposal.RemainingAfterCents != 4_000_000 {
		t.Fatalf("unexpected extra proposal: %+v", extraProp.Proposal)
	}

	extraTool, _ := registry.lookup("add_loan_extra_payment")
	extraExecRes, err := extraTool.Handler(WithConfirmationToken(context.Background(), extraProp.ConfirmationToken), json.RawMessage(extraArgs))
	if err != nil || extraExecRes.Status != ToolStatusSuccess || data.loanExtraCalls != 1 {
		t.Fatalf("confirmed extra failed: err=%v status=%s calls=%d", err, extraExecRes.Status, data.loanExtraCalls)
	}
	if data.loanExtraInput.IdempotencyKey == nil || *data.loanExtraInput.IdempotencyKey != stableIdempotencyKey(extraProp.ConfirmationToken) {
		t.Fatalf("extra idempotency key mismatch: %+v", data.loanExtraInput.IdempotencyKey)
	}

	// Exceeding remaining balance is rejected.
	if res := callTool(t, registry, "add_loan_extra_payment", `{"loanId":"loan-1","amountCents":6000000,"date":null,"categoryId":null}`); res.Status != ToolStatusError {
		t.Fatalf("excess extra status=%s, want error", res.Status)
	}
}
