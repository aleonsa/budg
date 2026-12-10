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
	destID := "acc-banamex"
	data.transactions = append(data.transactions, store.Transaction{
		ID: "new-tx-id", Type: "transfer", Amount: 160_000, AccountID: "acc-bbva",
		TransferToAccount: &destID, CreditCardStatementID: &stmtID,
		Date: data.createInput.Date, Description: data.createInput.Description,
		IdempotencyKey: &key,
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

func TestPayCreditCardStateChangeRejectsOldConfirmationToken(t *testing.T) {
	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	defaultArgs := `{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":null,"description":null}`

	t.Run("oldest statement paid elsewhere while newer statement remains", func(t *testing.T) {
		data := sampleWriteStore()
		data.accounts[0].BalanceTrackingEnabled = true
		data.creditCardStatements = map[string][]store.CreditCardStatement{
			"acc-banamex": {
				{ID: "stmt-nov", AccountID: "acc-banamex", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05", StatementBalanceCents: 200_000, PaidAmountCents: 0, Status: "overdue"},
				{ID: "stmt-dec", AccountID: "acc-banamex", CycleEndDate: "2026-08-15", PaymentDueDate: "2026-09-05", StatementBalanceCents: 300_000, PaidAmountCents: 0, Status: "pending"},
			},
		}
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_credit_card", defaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		if err := json.Unmarshal(propRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
			t.Fatalf("expected proposal token, got %s (%v)", string(propRes.Data), err)
		}

		// User pays Nov from the web app before confirming.
		data.creditCardStatements["acc-banamex"][0].PaidAmountCents = 200_000
		data.creditCardStatements["acc-banamex"][0].Status = "paid"

		tool, _ := registry.lookup("pay_credit_card")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(defaultArgs))
		if err != nil {
			t.Fatalf("handler err: %v", err)
		}
		if data.createCalls != 0 {
			t.Fatalf("expected 0 transfers when statement changed, got %d", data.createCalls)
		}
		var reprop struct {
			RequiresConfirmation bool   `json:"requiresConfirmation"`
			ConfirmationToken    string `json:"confirmationToken"`
			Proposal             struct {
				CreditCardStatementID string `json:"creditCardStatementId"`
				AmountCents           int64  `json:"amountCents"`
			} `json:"proposal"`
		}
		if err := json.Unmarshal(res.Data, &reprop); err != nil {
			t.Fatalf("unmarshal reproposal: %v", err)
		}
		if !reprop.RequiresConfirmation || reprop.Proposal.CreditCardStatementID != "stmt-dec" || reprop.Proposal.AmountCents != 300_000 || reprop.ConfirmationToken == prop.ConfirmationToken {
			t.Fatalf("expected fresh reproposal for stmt-dec, got %+v", reprop)
		}
	})

	t.Run("only unpaid statement paid elsewhere returns error without transfer", func(t *testing.T) {
		data := sampleWriteStore()
		data.accounts[0].BalanceTrackingEnabled = true
		data.creditCardStatements = map[string][]store.CreditCardStatement{
			"acc-banamex": {
				{ID: "stmt-nov", AccountID: "acc-banamex", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05", StatementBalanceCents: 200_000, PaidAmountCents: 0, Status: "overdue"},
			},
		}
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_credit_card", defaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		if err := json.Unmarshal(propRes.Data, &prop); err != nil || prop.ConfirmationToken == "" {
			t.Fatalf("expected proposal token")
		}

		// Paid via web app -> no unpaid statements left.
		data.creditCardStatements["acc-banamex"][0].PaidAmountCents = 200_000
		data.creditCardStatements["acc-banamex"][0].Status = "paid"

		tool, _ := registry.lookup("pay_credit_card")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(defaultArgs))
		if err != nil {
			t.Fatalf("handler err: %v", err)
		}
		if res.Status != ToolStatusError || data.createCalls != 0 {
			t.Fatalf("status=%s calls=%d, want error with 0 transfers", res.Status, data.createCalls)
		}
	})

	t.Run("partial payment elsewhere changes remaining and invalidates token", func(t *testing.T) {
		data := sampleWriteStore()
		data.accounts[0].BalanceTrackingEnabled = true
		data.creditCardStatements = map[string][]store.CreditCardStatement{
			"acc-banamex": {
				{ID: "stmt-nov", AccountID: "acc-banamex", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05", StatementBalanceCents: 200_000, PaidAmountCents: 0, Status: "overdue"},
			},
		}
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_credit_card", defaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		data.creditCardStatements["acc-banamex"][0].PaidAmountCents = 80_000
		data.creditCardStatements["acc-banamex"][0].Status = "partial"

		tool, _ := registry.lookup("pay_credit_card")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(defaultArgs))
		if err != nil || data.createCalls != 0 {
			t.Fatalf("expected 0 transfers on remaining change, err=%v calls=%d", err, data.createCalls)
		}
		var reprop struct {
			RequiresConfirmation bool `json:"requiresConfirmation"`
			Proposal             struct {
				AmountCents int64 `json:"amountCents"`
			} `json:"proposal"`
		}
		_ = json.Unmarshal(res.Data, &reprop)
		if !reprop.RequiresConfirmation || reprop.Proposal.AmountCents != 120_000 {
			t.Fatalf("expected reproposal for 120000, got %+v", reprop)
		}
	})

	t.Run("default date crossing midnight invalidates token and future date adds note", func(t *testing.T) {
		data := sampleWriteStore()
		data.accounts[0].BalanceTrackingEnabled = true
		data.creditCardStatements = map[string][]store.CreditCardStatement{
			"acc-banamex": {
				{ID: "stmt-nov", AccountID: "acc-banamex", CycleEndDate: "2026-07-15", PaymentDueDate: "2026-08-05", StatementBalanceCents: 200_000, PaidAmountCents: 0, Status: "overdue"},
			},
		}
		toolDay1 := newPayCreditCardTool(data, confirmer, testUser, "2026-08-14")
		propRes, err := toolDay1.Handler(context.Background(), json.RawMessage(defaultArgs))
		if err != nil {
			t.Fatalf("propose day 1: %v", err)
		}
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		// Midnight passes: tool constructed with next CDMX date.
		toolDay2 := newPayCreditCardTool(data, confirmer, testUser, "2026-08-15")
		res, err := toolDay2.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(defaultArgs))
		if err != nil || data.createCalls != 0 {
			t.Fatalf("expected 0 transfers across midnight, err=%v calls=%d", err, data.createCalls)
		}
		var reprop struct {
			RequiresConfirmation bool `json:"requiresConfirmation"`
			Proposal             struct {
				Date string `json:"date"`
			} `json:"proposal"`
		}
		_ = json.Unmarshal(res.Data, &reprop)
		if !reprop.RequiresConfirmation || reprop.Proposal.Date != "2026-08-15" {
			t.Fatalf("expected reproposal for 2026-08-15, got %+v", reprop)
		}

		// Future date proposal includes explicit futurePaymentNote.
		futureArgs := `{"fromAccountId":"acc-bbva","creditCardAccountId":"acc-banamex","creditCardStatementId":null,"amountCents":null,"date":"2026-08-20","description":null}`
		futureRes, err := toolDay1.Handler(context.Background(), json.RawMessage(futureArgs))
		if err != nil || futureRes.Status != ToolStatusSuccess {
			t.Fatalf("future propose failed: err=%v status=%s", err, futureRes.Status)
		}
		var futureProp struct {
			Proposal struct {
				FuturePaymentNote string `json:"futurePaymentNote"`
			} `json:"proposal"`
		}
		_ = json.Unmarshal(futureRes.Data, &futureProp)
		if futureProp.Proposal.FuturePaymentNote == "" {
			t.Fatalf("expected futurePaymentNote in proposal for future date, got %s", string(futureRes.Data))
		}
	})
}

func TestLoanToolsStateChangeValidationAndRetry(t *testing.T) {
	confirmer, err := NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatalf("NewConfirmer: %v", err)
	}
	payDefaultArgs := `{"loanId":"loan-1","paymentId":null,"date":null,"paidTotalCents":null,"paidPrincipalCents":null,"paidInterestCents":null,"categoryId":null}`

	newLoanStore := func() *fakeWriteStore {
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
		return data
	}

	t.Run("installment paid elsewhere while next remains invalidates token", func(t *testing.T) {
		data := newLoanStore()
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_loan_installment", payDefaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		// Installment #1 paid from the web app -> #2 is now nextPending.
		data.loanPayments["loan-1"][0].Status = "paid"

		tool, _ := registry.lookup("pay_loan_installment")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(payDefaultArgs))
		if err != nil || data.loanPayCalls != 0 {
			t.Fatalf("expected 0 loan payments when next installment shifted, err=%v calls=%d", err, data.loanPayCalls)
		}
		var reprop struct {
			RequiresConfirmation bool `json:"requiresConfirmation"`
			Proposal             struct {
				PaymentID string `json:"paymentId"`
			} `json:"proposal"`
		}
		_ = json.Unmarshal(res.Data, &reprop)
		if !reprop.RequiresConfirmation || reprop.Proposal.PaymentID != "lp-2" {
			t.Fatalf("expected reproposal for lp-2, got %+v", reprop)
		}
	})

	t.Run("only pending installment paid elsewhere returns error without payment", func(t *testing.T) {
		data := newLoanStore()
		data.loanPayments["loan-1"] = data.loanPayments["loan-1"][:1]
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_loan_installment", payDefaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		data.loanPayments["loan-1"][0].Status = "paid"

		tool, _ := registry.lookup("pay_loan_installment")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(payDefaultArgs))
		if err != nil {
			t.Fatalf("handler err: %v", err)
		}
		if res.Status != ToolStatusError || data.loanPayCalls != 0 {
			t.Fatalf("status=%s calls=%d, want error with 0 loan payments", res.Status, data.loanPayCalls)
		}
	})

	t.Run("confirmed pay_loan_installment rejects remaining below principal", func(t *testing.T) {
		data := newLoanStore()
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_loan_installment", payDefaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		// Remaining balance dropped below scheduled principal before confirm.
		data.loans[0].RemainingCents = 100_000

		tool, _ := registry.lookup("pay_loan_installment")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(payDefaultArgs))
		if err != nil {
			t.Fatalf("handler err: %v", err)
		}
		if res.Status != ToolStatusError || data.loanPayCalls != 0 {
			t.Fatalf("status=%s calls=%d, want error with 0 store calls", res.Status, data.loanPayCalls)
		}
	})

	t.Run("idempotent retry of executed pay_loan_installment returns recorded payment", func(t *testing.T) {
		data := newLoanStore()
		registry := mustMutationRegistry(t, data, confirmer)
		propRes := callTool(t, registry, "pay_loan_installment", payDefaultArgs)
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		// Simulate that attempt 1 already committed and recorded agent_change_log.
		key := stableIdempotencyKey(prop.ConfirmationToken)
		paidAt := "2026-08-14"
		paidTotal := int64(470_000)
		paidPrin := int64(420_000)
		paidInt := int64(50_000)
		afterJSON, _ := json.Marshal(store.LoanPayment{
			ID: "lp-1", LoanID: "loan-1", Sequence: 1, DueDate: "2026-08-15",
			PrincipalCents: 420_000, InterestCents: 50_000, TotalCents: 470_000,
			PaidPrincipalCents: &paidPrin, PaidInterestCents: &paidInt, PaidTotalCents: &paidTotal,
			Status: "paid", PaidAt: &paidAt,
		})
		data.changeLogs = []store.AgentChangeLog{{
			ID: "log-1", Tool: "pay_loan_installment", EntityType: store.ChangeEntityLoanPayment,
			EntityID: "lp-1", After: afterJSON, IdempotencyKey: &key,
		}}
		data.loanPayments["loan-1"][0].Status = "paid"

		tool, _ := registry.lookup("pay_loan_installment")
		res, err := tool.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(payDefaultArgs))
		if err != nil || res.Status != ToolStatusSuccess || data.loanPayCalls != 0 {
			t.Fatalf("retry failed: err=%v status=%s calls=%d", err, res.Status, data.loanPayCalls)
		}
	})

	t.Run("add_loan_extra_payment midnight drift and confirmed validation", func(t *testing.T) {
		data := newLoanStore()
		extraArgs := `{"loanId":"loan-1","amountCents":1000000,"date":null,"categoryId":null}`
		toolDay1 := newAddLoanExtraPaymentTool(data, confirmer, testUser, "2026-08-14")
		propRes, err := toolDay1.Handler(context.Background(), json.RawMessage(extraArgs))
		if err != nil || propRes.Status != ToolStatusSuccess {
			t.Fatalf("extra propose day1: err=%v status=%s", err, propRes.Status)
		}
		var prop struct {
			ConfirmationToken string `json:"confirmationToken"`
		}
		_ = json.Unmarshal(propRes.Data, &prop)

		// Crossing midnight invalidates token and re-proposes with new date.
		toolDay2 := newAddLoanExtraPaymentTool(data, confirmer, testUser, "2026-08-15")
		res, err := toolDay2.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(extraArgs))
		if err != nil || data.loanExtraCalls != 0 {
			t.Fatalf("expected 0 extra payments across midnight: err=%v calls=%d", err, data.loanExtraCalls)
		}
		var reprop struct {
			RequiresConfirmation bool `json:"requiresConfirmation"`
			Proposal             struct {
				Date string `json:"date"`
			} `json:"proposal"`
		}
		_ = json.Unmarshal(res.Data, &reprop)
		if !reprop.RequiresConfirmation || reprop.Proposal.Date != "2026-08-15" {
			t.Fatalf("expected reproposal for 2026-08-15, got %+v", reprop)
		}

		// Loan becoming paid_off before confirm fails validation without hitting store.
		data.loans[0].Status = "paid_off"
		data.loans[0].RemainingCents = 0
		paidOffRes, err := toolDay1.Handler(WithConfirmationToken(context.Background(), prop.ConfirmationToken), json.RawMessage(extraArgs))
		if err != nil || paidOffRes.Status != ToolStatusError || data.loanExtraCalls != 0 {
			t.Fatalf("paid_off confirm: err=%v status=%s calls=%d, want error with 0 calls", err, paidOffRes.Status, data.loanExtraCalls)
		}
	})
}
