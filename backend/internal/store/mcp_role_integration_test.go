package store_test

import (
	"context"
	"errors"
	"net/url"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/aleonsa/budg/backend/internal/store"
)

const defaultLocalMCPPassword = "local-mcp-pw"

// setupMCPPool opens a pool authenticated as budg_mcp. It uses
// TEST_MCP_DATABASE_URL if set; otherwise it derives the budg_mcp DSN from
// TEST_DATABASE_URL using the standard local bootstrap password.
func setupMCPPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	mcpURL := os.Getenv("TEST_MCP_DATABASE_URL")
	if mcpURL == "" {
		baseURL := os.Getenv("TEST_DATABASE_URL")
		if baseURL == "" {
			t.Skip("TEST_DATABASE_URL and TEST_MCP_DATABASE_URL are not set")
		}
		parsed, err := url.Parse(baseURL)
		if err != nil {
			t.Fatalf("parse TEST_DATABASE_URL: %v", err)
		}
		parsed.User = url.UserPassword("budg_mcp", defaultLocalMCPPassword)
		mcpURL = parsed.String()
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool, err := store.NewPostgresPool(ctx, mcpURL)
	if err != nil {
		t.Fatalf("new mcp postgres pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func cleanupMCPUsers(t *testing.T, ctx context.Context, admin *pgxpool.Pool, userIDs ...string) {
	t.Helper()
	tables := []string{
		"public.agent_change_log",
		"public.create_idempotency_receipts",
		"public.account_yield_reconciliations",
		"public.savings_goal_allocations",
		"public.loan_payments",
		"public.loans",
		"public.credit_card_statements",
		"public.transactions",
		"public.msi_purchases",
		"public.recurring_transactions",
		"public.budgets",
		"public.savings_goals",
		"public.rules",
		"public.accounts",
		"public.categories",
	}
	for _, userID := range userIDs {
		for _, table := range tables {
			if _, err := admin.Exec(ctx, `DELETE FROM `+table+` WHERE user_id = $1`, userID); err != nil {
				t.Fatalf("cleanup %s for %s: %v", table, userID, err)
			}
		}
	}
}

func TestMCPRoleIdentityAttributesAndPolicies(t *testing.T) {
	mcpPool := setupMCPPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var currentUser string
	if err := mcpPool.QueryRow(ctx, `SELECT current_user`).Scan(&currentUser); err != nil {
		t.Fatalf("query current_user: %v", err)
	}
	if currentUser != "budg_mcp" {
		t.Fatalf("current_user = %q, want budg_mcp", currentUser)
	}

	var statementTimeout, idleTimeout, searchPath string
	if err := mcpPool.QueryRow(ctx, `SHOW statement_timeout`).Scan(&statementTimeout); err != nil {
		t.Fatalf("show statement_timeout: %v", err)
	}
	if statementTimeout != "15s" {
		t.Fatalf("statement_timeout = %q, want 15s", statementTimeout)
	}
	if err := mcpPool.QueryRow(ctx, `SHOW idle_in_transaction_session_timeout`).Scan(&idleTimeout); err != nil {
		t.Fatalf("show idle_in_transaction_session_timeout: %v", err)
	}
	if idleTimeout != "15s" {
		t.Fatalf("idle_in_transaction_session_timeout = %q, want 15s", idleTimeout)
	}
	if err := mcpPool.QueryRow(ctx, `SHOW search_path`).Scan(&searchPath); err != nil {
		t.Fatalf("show search_path: %v", err)
	}
	if searchPath != "public, pg_catalog" {
		t.Fatalf("search_path = %q, want %q", searchPath, "public, pg_catalog")
	}

	admin := newAdminPool(t, ctx)
	defer admin.Close()

	var canLogin, bypassRLS, isSuper bool
	if err := admin.QueryRow(ctx, `
		SELECT rolcanlogin, rolbypassrls, rolsuper
		FROM pg_roles
		WHERE rolname = 'budg_mcp'
	`).Scan(&canLogin, &bypassRLS, &isSuper); err != nil {
		t.Fatalf("query pg_roles for budg_mcp: %v", err)
	}
	if !canLogin || bypassRLS || isSuper {
		t.Fatalf("budg_mcp attributes = (login=%t, bypassrls=%t, super=%t), want (true, false, false)", canLogin, bypassRLS, isSuper)
	}

	expectedPolicies := map[string]string{
		"categories":                    "categories_user_scoped",
		"accounts":                      "accounts_user_scoped",
		"transactions":                  "transactions_user_scoped",
		"budgets":                       "budgets_user_scoped",
		"savings_goals":                 "savings_goals_user_scoped",
		"rules":                         "rules_user_scoped",
		"msi_purchases":                 "msi_purchases_user_scoped",
		"recurring_transactions":        "recurring_transactions_user_scoped",
		"account_balance_entries":       "account_balance_entries_user_scoped",
		"credit_card_statements":        "credit_card_statements_user_scoped",
		"savings_goal_allocations":      "savings_goal_allocations_user_scoped",
		"create_idempotency_receipts":   "create_idempotency_receipts_user_scoped",
		"account_yield_reconciliations": "account_yield_reconciliations_user_scoped",
		"loans":                         "loans_user_scoped",
		"loan_payments":                 "loan_payments_user_scoped",
		"agent_change_log":              "agent_change_log_user_scoped",
	}
	rows, err := admin.Query(ctx, `
		SELECT tablename, policyname, roles::text[]
		FROM pg_policies
		WHERE schemaname = 'public'
	`)
	if err != nil {
		t.Fatalf("query pg_policies: %v", err)
	}
	defer rows.Close()

	seen := make(map[string]bool, len(expectedPolicies))
	for rows.Next() {
		var tableName, policyName string
		var roles []string
		if err := rows.Scan(&tableName, &policyName, &roles); err != nil {
			t.Fatalf("scan pg_policies: %v", err)
		}
		if expectedName, ok := expectedPolicies[tableName]; ok && policyName == expectedName {
			if !slices.Contains(roles, "budg_api") || !slices.Contains(roles, "budg_mcp") {
				t.Fatalf("policy %s.%s roles = %v, want both budg_api and budg_mcp", tableName, policyName, roles)
			}
			seen[tableName] = true
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate pg_policies: %v", err)
	}
	for tableName, policyName := range expectedPolicies {
		if !seen[tableName] {
			t.Fatalf("missing expected policy %s on public.%s", policyName, tableName)
		}
	}
}

func TestMCPRoleReadWriteAndRLSIsolation(t *testing.T) {
	mcpPool := setupMCPPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	admin := newAdminPool(t, ctx)
	defer admin.Close()

	userA := seedTestUser(t, ctx, admin)
	userB := seedAuthUser(t, ctx, admin, "22222222-2222-2222-2222-222222222222", "mcp-other-user@budg.local")
	cleanupMCPUsers(t, ctx, admin, userA, userB)
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		cAdmin := newAdminPool(t, cleanCtx)
		defer cAdmin.Close()
		cleanupMCPUsers(t, cleanCtx, cAdmin, userA, userB)
	})

	// Seed an active tiered-yield debit account and an expense category for each user.
	// Using annual_yield_tiers verifies budg_mcp can execute valid_annual_yield_tiers(jsonb)
	// when account balances are updated via transactions.
	const tiersJSON = `[{"upToCents": 2500000, "annualYieldBps": 1500}, {"upToCents": null, "annualYieldBps": 700}]`
	var accountA, accountB, categoryA, categoryB string
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.accounts (
			user_id, name, type, institution, last4, currency,
			balance_cents, balance_tracking_enabled, balance_tracking_started_at,
			annual_yield_tiers
		)
		VALUES ($1, 'Debit A', 'debit', 'Nu', '1111', 'MXN', 100000, true, now(), $2::jsonb)
		RETURNING id::text
	`, userA, tiersJSON).Scan(&accountA); err != nil {
		t.Fatalf("seed accountA: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.accounts (
			user_id, name, type, institution, last4, currency,
			balance_cents, balance_tracking_enabled, balance_tracking_started_at
		)
		VALUES ($1, 'Debit B', 'debit', 'Nu', '2222', 'MXN', 200000, true, now())
		RETURNING id::text
	`, userB).Scan(&accountB); err != nil {
		t.Fatalf("seed accountB: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.categories (user_id, name, kind, color, icon, sort_order)
		VALUES ($1, 'Food A', 'expense', 'blue', 'Utensils', 1)
		RETURNING id::text
	`, userA).Scan(&categoryA); err != nil {
		t.Fatalf("seed categoryA: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.categories (user_id, name, kind, color, icon, sort_order)
		VALUES ($1, 'Food B', 'expense', 'green', 'Utensils', 1)
		RETURNING id::text
	`, userB).Scan(&categoryB); err != nil {
		t.Fatalf("seed categoryB: %v", err)
	}

	agentStore := store.NewAgentStore(mcpPool)

	// Read isolation on accounts and categories.
	accountsA, err := agentStore.ListAccounts(ctx, userA)
	if err != nil {
		t.Fatalf("ListAccounts userA as budg_mcp: %v", err)
	}
	if len(accountsA) != 1 || accountsA[0].ID != accountA {
		t.Fatalf("ListAccounts userA = %+v, want only %s", accountsA, accountA)
	}
	categoriesA, err := agentStore.ListCategories(ctx, userA)
	if err != nil {
		t.Fatalf("ListCategories userA as budg_mcp: %v", err)
	}
	if len(categoriesA) != 1 || categoriesA[0].ID != categoryA {
		t.Fatalf("ListCategories userA = %+v, want only %s", categoriesA, categoryA)
	}

	// Write + update + change log + undo as budg_mcp.
	txKey := "mcp-role-tx-1"
	txCtx := store.WithChangeAudit(store.WithChangeSource(ctx, store.ChangeSourceMCP), "create_transaction", txKey)
	affectsBalance := true
	createdTx, err := agentStore.CreateTransaction(txCtx, userA, store.TransactionInput{
		AccountID:      accountA,
		Type:           "expense",
		Amount:         12500,
		CategoryID:     &categoryA,
		Date:           "2026-09-01",
		Description:    "Coffee",
		AffectsBalance: &affectsBalance,
		IdempotencyKey: &txKey,
	})
	if err != nil {
		t.Fatalf("CreateTransaction as budg_mcp: %v", err)
	}

	// Update exercises FOR UPDATE on account_balance_entries, balance update on
	// accounts (including valid_annual_yield_tiers check), and read-only guard on
	// loan_payments, savings_goal_allocations, and account_yield_reconciliations.
	newDesc := "Coffee & pastry"
	newAmt := int64(15000)
	updateCtx := store.WithChangeAudit(store.WithChangeSource(ctx, store.ChangeSourceMCP), "update_transaction", "mcp-role-tx-upd-1")
	updatedTx, err := agentStore.UpdateTransaction(updateCtx, userA, createdTx.ID, store.TransactionPatch{
		Description: &newDesc,
		Amount:      &newAmt,
	})
	if err != nil {
		t.Fatalf("UpdateTransaction as budg_mcp: %v", err)
	}
	if updatedTx.Amount != newAmt || updatedTx.Description != newDesc {
		t.Fatalf("updatedTx = %+v, want amount=%d desc=%q", updatedTx, newAmt, newDesc)
	}

	// User B must not see or modify user A's rows.
	txsB, err := agentStore.ListTransactions(ctx, userB)
	if err != nil {
		t.Fatalf("ListTransactions userB as budg_mcp: %v", err)
	}
	if len(txsB) != 0 {
		t.Fatalf("userB saw %d transactions from userA, want 0", len(txsB))
	}
	logsB, err := agentStore.ListChangeLogs(ctx, userB, 10)
	if err != nil {
		t.Fatalf("ListChangeLogs userB as budg_mcp: %v", err)
	}
	if len(logsB) != 0 {
		t.Fatalf("userB saw %d change logs from userA, want 0", len(logsB))
	}
	if err := agentStore.DeleteTransaction(ctx, userB, createdTx.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("userB DeleteTransaction(userA tx) = %v, want ErrNotFound", err)
	}

	// Unscoped raw query without app.user_id must return 0 rows (NOBYPASSRLS + FORCE RLS).
	rows, err := mcpPool.Query(ctx, `SELECT id FROM public.transactions WHERE user_id = $1`, userA)
	if err != nil {
		t.Fatalf("unscoped select transactions: %v", err)
	}
	var unscopedCount int
	for rows.Next() {
		unscopedCount++
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		t.Fatalf("unscoped select rows err: %v", err)
	}
	if unscopedCount != 0 {
		t.Fatalf("unscoped query as budg_mcp returned %d rows, want 0", unscopedCount)
	}

	// Budget create + change log + undo_change as budg_mcp.
	budgetKey := "mcp-role-budget-1"
	budgetCtx := store.WithChangeAudit(store.WithChangeSource(ctx, store.ChangeSourceMCP), "create_budget", budgetKey)
	createdBudget, err := agentStore.CreateBudget(budgetCtx, userA, store.BudgetInput{
		CategoryID:     &categoryA,
		Amount:         500000,
		Period:         "monthly",
		StartDate:      "2026-09-01",
		IdempotencyKey: &budgetKey,
	})
	if err != nil {
		t.Fatalf("CreateBudget as budg_mcp: %v", err)
	}
	logsA, err := agentStore.ListChangeLogs(ctx, userA, 10)
	if err != nil {
		t.Fatalf("ListChangeLogs userA as budg_mcp: %v", err)
	}
	if len(logsA) == 0 || logsA[0].EntityID != createdBudget.ID {
		t.Fatalf("latest change log = %+v, want budget %s", logsA, createdBudget.ID)
	}
	if _, err := agentStore.UndoChange(ctx, userA, logsA[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("UndoChange as budg_mcp: %v", err)
	}
	budgetsA, err := agentStore.ListBudgets(ctx, userA)
	if err != nil {
		t.Fatalf("ListBudgets userA after undo: %v", err)
	}
	if len(budgetsA) != 0 {
		t.Fatalf("budgets after undo = %d, want 0", len(budgetsA))
	}

	// Delete the transaction as budg_mcp to cover deleteTransactionTx.
	if err := agentStore.DeleteTransaction(ctx, userA, createdTx.ID); err != nil {
		t.Fatalf("DeleteTransaction userA as budg_mcp: %v", err)
	}
}

func TestMCPRoleLeastPrivilegeDeniesExcludedTablesAndWrites(t *testing.T) {
	mcpPool := setupMCPPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	admin := newAdminPool(t, ctx)
	defer admin.Close()
	userA := seedTestUser(t, ctx, admin)

	deniedQueries := []struct {
		name  string
		query string
		args  []any
	}{
		{
			name:  "select excluded table public.goose_db_version",
			query: `SELECT 1 FROM public.goose_db_version LIMIT 1`,
		},
		{
			name:  "update balance disallowed on public.credit_card_statements",
			query: `UPDATE public.credit_card_statements SET statement_balance_cents = 0 WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "delete disallowed on public.credit_card_statements",
			query: `DELETE FROM public.credit_card_statements WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "delete disallowed on public.loans",
			query: `DELETE FROM public.loans WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "update disallowed on read-only public.rules",
			query: `UPDATE public.rules SET is_active = false WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "delete disallowed on read-only public.rules",
			query: `DELETE FROM public.rules WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "delete disallowed on append/update-only public.agent_change_log",
			query: `DELETE FROM public.agent_change_log WHERE user_id = $1`,
			args:  []any{userA},
		},
	}

	for _, tc := range deniedQueries {
		t.Run(tc.name, func(t *testing.T) {
			err := store.RunScoped(ctx, mcpPool, userA, func(ctx context.Context, tx pgx.Tx) error {
				_, execErr := tx.Exec(ctx, tc.query, tc.args...)
				return execErr
			})
			if err == nil {
				t.Fatalf("expected insufficient_privilege error for %q, got nil", tc.name)
			}
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
				t.Fatalf("%s: err = %v, want PostgreSQL SQLSTATE 42501 (insufficient_privilege)", tc.name, err)
			}
		})
	}
}

// TestMCPRoleAllAgentWriteFlowsAndUndo exercises every write tool surface in
// AgentStore (create/update/delete for transactions, budgets, savings goals,
// recurring transactions, and MSI purchases, plus yield reconciliation, a
// credit_card_statement-linked transfer update, and undo_change) connected as
// budg_mcp so any missing table, column, or lock grant fails immediately.
func TestMCPRoleAllAgentWriteFlowsAndUndo(t *testing.T) {
	mcpPool := setupMCPPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	admin := newAdminPool(t, ctx)
	defer admin.Close()

	userID := seedTestUser(t, ctx, admin)
	cleanupMCPUsers(t, ctx, admin, userID)
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		cAdmin := newAdminPool(t, cleanCtx)
		defer cAdmin.Close()
		cleanupMCPUsers(t, cleanCtx, cAdmin, userID)
	})

	const tiersJSON = `[{"upToCents": 2500000, "annualYieldBps": 1500}, {"upToCents": null, "annualYieldBps": 700}]`
	var debitID, creditID, expenseCatID, incomeCatID, statementID string
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.accounts (
			user_id, name, type, institution, last4, currency,
			balance_cents, balance_tracking_enabled, balance_tracking_started_at,
			annual_yield_tiers
		)
		VALUES ($1, 'Debit Yield', 'debit', 'Nu', '1111', 'MXN', 500000, true, now() - interval '10 days', $2::jsonb)
		RETURNING id::text
	`, userID, tiersJSON).Scan(&debitID); err != nil {
		t.Fatalf("seed debit account: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.accounts (
			user_id, name, type, institution, last4, currency,
			credit_limit_cents, available_credit_cents, statement_cut_day, payment_due_day,
			balance_tracking_enabled, balance_tracking_started_at
		)
		VALUES ($1, 'Credit Card', 'credit', 'Banamex', '4915', 'MXN', 1000000, 900000, 15, 5, true, now() - interval '10 days')
		RETURNING id::text
	`, userID).Scan(&creditID); err != nil {
		t.Fatalf("seed credit account: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.categories (user_id, name, kind, color, icon, sort_order)
		VALUES ($1, 'Food', 'expense', 'blue', 'Utensils', 1)
		RETURNING id::text
	`, userID).Scan(&expenseCatID); err != nil {
		t.Fatalf("seed expense category: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.categories (user_id, name, kind, color, icon, sort_order)
		VALUES ($1, 'Interest', 'income', 'green', 'TrendingUp', 2)
		RETURNING id::text
	`, userID).Scan(&incomeCatID); err != nil {
		t.Fatalf("seed income category: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.credit_card_statements (
			user_id, account_id, cycle_start_date, cycle_end_date, payment_due_date, statement_balance_cents
		)
		VALUES ($1, $2, '2026-08-16', '2026-09-15', '2026-10-05', 100000)
		RETURNING id::text
	`, userID, creditID).Scan(&statementID); err != nil {
		t.Fatalf("seed credit_card_statement: %v", err)
	}

	nowUTC := time.Now().UTC()
	yesterday := nowUTC.AddDate(0, 0, -1).Format(time.DateOnly)
	today := nowUTC.Format(time.DateOnly)
	nextMonth := nowUTC.AddDate(0, 1, 0).Format(time.DateOnly)

	agentStore := store.NewAgentStore(mcpPool)
	mcpAudit := func(tool, key string) context.Context {
		return store.WithChangeAudit(store.WithChangeSource(ctx, store.ChangeSourceMCP), tool, key)
	}
	latestLogID := func(label string) string {
		t.Helper()
		logs, err := agentStore.ListChangeLogs(ctx, userID, 1)
		if err != nil {
			t.Fatalf("%s: ListChangeLogs: %v", label, err)
		}
		if len(logs) == 0 {
			t.Fatalf("%s: expected at least one change log entry", label)
		}
		return logs[0].ID
	}
	undoByID := func(label, logID, key string) {
		t.Helper()
		if _, err := agentStore.UndoChange(mcpAudit("undo_change", key), userID, logID, store.DefaultChangeUndoWindow); err != nil {
			t.Fatalf("%s: UndoChange(%s): %v", label, logID, err)
		}
	}
	undoLatest := func(label, key string) {
		t.Helper()
		undoByID(label, latestLogID(label), key)
	}

	// 1. Transactions: create -> update -> delete -> undo.
	txKey := "all-flows-tx-create"
	affectsBalance := true
	tx, err := agentStore.CreateTransaction(mcpAudit("create_transaction", txKey), userID, store.TransactionInput{
		AccountID:      debitID,
		Type:           "expense",
		Amount:         10000,
		CategoryID:     &expenseCatID,
		Date:           yesterday,
		Description:    "Lunch",
		AffectsBalance: &affectsBalance,
		IdempotencyKey: &txKey,
	})
	if err != nil {
		t.Fatalf("CreateTransaction: %v", err)
	}
	txDesc := "Lunch updated"
	if _, err := agentStore.UpdateTransaction(mcpAudit("update_transaction", "all-flows-tx-upd"), userID, tx.ID, store.TransactionPatch{
		Description: &txDesc,
	}); err != nil {
		t.Fatalf("UpdateTransaction: %v", err)
	}
	if err := agentStore.DeleteTransaction(mcpAudit("delete_transaction", "all-flows-tx-del"), userID, tx.ID); err != nil {
		t.Fatalf("DeleteTransaction: %v", err)
	}
	undoLatest("transaction delete", "all-flows-tx-undo")

	// 2. Statement-linked transfer: update + undo as budg_mcp exercises
	// SELECT ... FOR KEY SHARE on public.credit_card_statements.
	adminTxRepo := store.NewTransactionRepository(admin)
	stmtTransfer, err := adminTxRepo.Create(ctx, userID, store.TransactionInput{
		AccountID:             debitID,
		Type:                  "transfer",
		Amount:                50000,
		Date:                  yesterday,
		Description:           "Pago tarjeta",
		TransferToAccount:     &creditID,
		CreditCardStatementID: &statementID,
		AffectsBalance:        &affectsBalance,
	})
	if err != nil {
		t.Fatalf("seed statement-linked transfer: %v", err)
	}
	stmtNewDesc := "Pago tarjeta Banamex"
	updatedStmtTx, err := agentStore.UpdateTransaction(mcpAudit("update_transaction", "all-flows-stmt-tx-upd"), userID, stmtTransfer.ID, store.TransactionPatch{
		Description: &stmtNewDesc,
	})
	if err != nil {
		t.Fatalf("UpdateTransaction on credit_card_statement transfer as budg_mcp: %v", err)
	}
	if updatedStmtTx.Description != stmtNewDesc {
		t.Fatalf("updated statement transfer description = %q, want %q", updatedStmtTx.Description, stmtNewDesc)
	}
	undoLatest("statement-linked transfer update", "all-flows-stmt-tx-undo")
	txsAfterStmtUndo, err := agentStore.ListTransactions(ctx, userID)
	if err != nil {
		t.Fatalf("ListTransactions after statement undo: %v", err)
	}
	foundRestored := false
	for _, item := range txsAfterStmtUndo {
		if item.ID == stmtTransfer.ID {
			if item.Description != "Pago tarjeta" {
				t.Fatalf("statement transfer description after undo = %q, want %q", item.Description, "Pago tarjeta")
			}
			foundRestored = true
		}
	}
	if !foundRestored {
		t.Fatalf("statement transfer %s missing after undo", stmtTransfer.ID)
	}

	// 3. Budgets: create -> update -> delete -> undo.
	budgetKey := "all-flows-budget-create"
	budget, err := agentStore.CreateBudget(mcpAudit("create_budget", budgetKey), userID, store.BudgetInput{
		CategoryID:     &expenseCatID,
		Amount:         300000,
		Period:         "monthly",
		StartDate:      yesterday,
		IdempotencyKey: &budgetKey,
	})
	if err != nil {
		t.Fatalf("CreateBudget: %v", err)
	}
	budgetAmt := int64(350000)
	if _, err := agentStore.UpdateBudget(mcpAudit("update_budget", "all-flows-budget-upd"), userID, budget.ID, store.BudgetPatch{
		Amount: &budgetAmt,
	}); err != nil {
		t.Fatalf("UpdateBudget: %v", err)
	}
	if err := agentStore.DeleteBudget(mcpAudit("delete_budget", "all-flows-budget-del"), userID, budget.ID); err != nil {
		t.Fatalf("DeleteBudget: %v", err)
	}
	undoLatest("budget delete", "all-flows-budget-undo")

	// 4. Savings goals: create -> update -> delete -> undo.
	goalKey := "all-flows-goal-create"
	goal, err := agentStore.CreateSavingsGoal(mcpAudit("create_savings_goal", goalKey), userID, store.SavingsGoalInput{
		Name:           "Emergency",
		TargetAmount:   500000,
		AccountID:      &debitID,
		IdempotencyKey: &goalKey,
	})
	if err != nil {
		t.Fatalf("CreateSavingsGoal: %v", err)
	}
	goalName := "Emergency Fund"
	if _, err := agentStore.UpdateSavingsGoal(mcpAudit("update_savings_goal", "all-flows-goal-upd"), userID, goal.ID, store.SavingsGoalPatch{
		Name: &goalName,
	}); err != nil {
		t.Fatalf("UpdateSavingsGoal: %v", err)
	}
	if err := agentStore.DeleteSavingsGoal(mcpAudit("delete_savings_goal", "all-flows-goal-del"), userID, goal.ID); err != nil {
		t.Fatalf("DeleteSavingsGoal: %v", err)
	}
	undoLatest("savings goal delete", "all-flows-goal-undo")

	// 5. Recurring transactions: create -> update -> delete -> undo.
	recKey := "all-flows-rec-create"
	rec, err := agentStore.CreateRecurringTransaction(mcpAudit("create_recurring_transaction", recKey), userID, store.RecurringTransactionInput{
		AccountID:      debitID,
		CategoryID:     &expenseCatID,
		Description:    "Internet",
		Amount:         59900,
		Frequency:      "monthly",
		StartDate:      nextMonth,
		IdempotencyKey: &recKey,
	})
	if err != nil {
		t.Fatalf("CreateRecurringTransaction: %v", err)
	}
	activeTrue := true
	materializeFalse := false
	if _, err := agentStore.UpdateRecurringTransaction(mcpAudit("update_recurring_transaction", "all-flows-rec-upd"), userID, rec.ID, store.RecurringTransactionUpdateInput{
		AccountID:              debitID,
		CategoryID:             &expenseCatID,
		Description:            "Internet Fiber",
		Amount:                 69900,
		Frequency:              "monthly",
		StartDate:              nextMonth,
		IsActive:               &activeTrue,
		MaterializeOccurrences: &materializeFalse,
	}); err != nil {
		t.Fatalf("UpdateRecurringTransaction: %v", err)
	}
	if err := agentStore.DeleteRecurringTransaction(mcpAudit("delete_recurring_transaction", "all-flows-rec-del"), userID, rec.ID); err != nil {
		t.Fatalf("DeleteRecurringTransaction: %v", err)
	}
	undoLatest("recurring delete", "all-flows-rec-undo")

	// 6. MSI purchases: create -> update -> delete -> undo.
	msiKey := "all-flows-msi-create"
	msi, err := agentStore.CreateMSIPurchase(mcpAudit("create_msi_purchase", msiKey), userID, store.MSIPurchaseInput{
		AccountID:        creditID,
		CategoryID:       &expenseCatID,
		Description:      "Monitor",
		TotalAmount:      60000,
		InstallmentCount: 6,
		StartDate:        nextMonth,
		IdempotencyKey:   &msiKey,
	})
	if err != nil {
		t.Fatalf("CreateMSIPurchase: %v", err)
	}
	if _, err := agentStore.UpdateMSIPurchase(mcpAudit("update_msi_purchase", "all-flows-msi-upd"), userID, msi.ID, store.MSIPurchaseInput{
		AccountID:        creditID,
		CategoryID:       &expenseCatID,
		Description:      "Monitor 4K",
		TotalAmount:      90000,
		InstallmentCount: 6,
		StartDate:        nextMonth,
	}); err != nil {
		t.Fatalf("UpdateMSIPurchase: %v", err)
	}
	if err := agentStore.DeleteMSIPurchase(mcpAudit("delete_msi_purchase", "all-flows-msi-del"), userID, msi.ID); err != nil {
		t.Fatalf("DeleteMSIPurchase: %v", err)
	}
	undoLatest("msi delete", "all-flows-msi-undo")

	// 7. Account yield reconciliation: fund the goal via admin so ReconcileYield
	// + UndoChange also exercise savings_goal_allocations INSERT/DELETE and the
	// enforce_savings_allocation_currency trigger as budg_mcp.
	if _, err := store.NewSavingsGoalRepository(admin).Contribute(ctx, userID, goal.ID, 50000); err != nil {
		t.Fatalf("fund savings goal: %v", err)
	}
	accountsBefore, err := agentStore.ListAccounts(ctx, userID)
	if err != nil {
		t.Fatalf("ListAccounts before yield: %v", err)
	}
	var debitBalanceBefore int64
	for _, acc := range accountsBefore {
		if acc.ID == debitID {
			debitBalanceBefore = *acc.BalanceCents
		}
	}
	yieldKey := "all-flows-yield-rec"
	if _, err := agentStore.ReconcileYield(mcpAudit("reconcile_account_yield", yieldKey), userID, debitID, store.YieldReconciliationInput{
		CurrentBalanceCents: debitBalanceBefore + 1500,
		YieldCents:          1500,
		CategoryID:          &incomeCatID,
		Date:                today,
		IdempotencyKey:      &yieldKey,
	}); err != nil {
		t.Fatalf("ReconcileYield as budg_mcp: %v", err)
	}
	if _, err := agentStore.ListYieldReconciliations(ctx, userID); err != nil {
		t.Fatalf("ListYieldReconciliations as budg_mcp: %v", err)
	}
	undoLatest("yield reconciliation", "all-flows-yield-undo")

	// 8. Credit card statements read + pay_credit_card + undo as budg_mcp.
	stmts, err := agentStore.ListCreditCardStatements(ctx, userID, creditID)
	if err != nil || len(stmts) == 0 {
		t.Fatalf("ListCreditCardStatements as budg_mcp: err=%v len=%d", err, len(stmts))
	}
	payCardKey := "all-flows-pay-card"
	if _, err := agentStore.CreateTransaction(mcpAudit("pay_credit_card", payCardKey), userID, store.TransactionInput{
		AccountID:             debitID,
		Type:                  "transfer",
		Amount:                25000,
		Date:                  yesterday,
		Description:           "Pago tarjeta MCP",
		TransferToAccount:     &creditID,
		CreditCardStatementID: &statementID,
		AffectsBalance:        &affectsBalance,
		IdempotencyKey:        &payCardKey,
	}); err != nil {
		t.Fatalf("pay_credit_card as budg_mcp: %v", err)
	}
	undoLatest("pay credit card", "all-flows-pay-card-undo")

	// 9. Loans: seed via admin, then list, get, pay installment, add extra payment,
	// and undo both as budg_mcp.
	seededLoan, err := store.NewLoanRepository(admin).Create(ctx, userID, store.LoanInput{
		AccountID:           debitID,
		Description:         "Auto MCP",
		PrincipalCents:      1_000_000,
		AnnualRateBps:       1200,
		TermMonths:          12,
		MonthlyPaymentCents: 88_849,
		StartDate:           "2026-08-15",
		DayOfMonth:          15,
	})
	if err != nil {
		t.Fatalf("seed loan: %v", err)
	}
	loansList, err := agentStore.ListLoans(ctx, userID)
	if err != nil || len(loansList) == 0 {
		t.Fatalf("ListLoans as budg_mcp: err=%v len=%d", err, len(loansList))
	}
	_, loanSchedule, err := agentStore.GetLoan(ctx, userID, seededLoan.ID)
	if err != nil || len(loanSchedule) == 0 {
		t.Fatalf("GetLoan as budg_mcp: err=%v len=%d", err, len(loanSchedule))
	}
	if _, err := agentStore.PayLoanInstallment(mcpAudit("pay_loan_installment", "all-flows-loan-pay"), userID, seededLoan.ID, loanSchedule[0].ID, store.PayLoanPaymentInput{
		Date:       "2026-08-15",
		CategoryID: &expenseCatID,
	}); err != nil {
		t.Fatalf("PayLoanInstallment as budg_mcp: %v", err)
	}
	loanPayLogID := latestLogID("pay loan installment")
	extraKey := "all-flows-loan-extra"
	if _, _, err := agentStore.AddLoanExtraPayment(mcpAudit("add_loan_extra_payment", extraKey), userID, seededLoan.ID, store.ExtraLoanPaymentInput{
		AmountCents:    100_000,
		Date:           "2026-08-20",
		CategoryID:     &expenseCatID,
		IdempotencyKey: &extraKey,
	}); err != nil {
		t.Fatalf("AddLoanExtraPayment as budg_mcp: %v", err)
	}
	loanExtraLogID := latestLogID("add loan extra payment")
	undoByID("loan extra payment", loanExtraLogID, "all-flows-loan-extra-undo")
	undoByID("loan installment", loanPayLogID, "all-flows-loan-pay-undo")

	// 10. Accounts: create -> update -> reconcile -> undo reconcile -> undo update -> undo create.
	openAccBal := int64(200_000)
	newAcc, err := agentStore.CreateAccount(mcpAudit("create_account", "all-flows-acc-create"), userID, store.AccountInput{
		Name:         "Cuenta MCP",
		Type:         "debit",
		Institution:  "Nu",
		Last4:        "7777",
		Currency:     "MXN",
		BalanceCents: &openAccBal,
		TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount as budg_mcp: %v", err)
	}
	accNewName := "Cuenta MCP Editada"
	if _, err := agentStore.UpdateAccount(mcpAudit("update_account", "all-flows-acc-upd"), userID, newAcc.ID, store.AccountPatch{
		Name: &accNewName,
	}); err != nil {
		t.Fatalf("UpdateAccount as budg_mcp: %v", err)
	}
	accUpdLogID := latestLogID("update account")
	if _, err := agentStore.ReconcileAccountBalance(mcpAudit("reconcile_account_balance", "all-flows-acc-rec"), userID, newAcc.ID, 225_000); err != nil {
		t.Fatalf("ReconcileAccountBalance as budg_mcp: %v", err)
	}
	accRecLogID := latestLogID("reconcile account balance")
	undoByID("reconcile account balance", accRecLogID, "all-flows-acc-rec-undo")
	undoByID("update account", accUpdLogID, "all-flows-acc-upd-undo")
	// Separate unused account to verify undo create_account (checks linked records + DELETE).
	unusedBal := int64(10_000)
	if _, err := agentStore.CreateAccount(mcpAudit("create_account", "all-flows-acc-unused"), userID, store.AccountInput{
		Name:         "Cuenta Temporal",
		Type:         "debit",
		Institution:  "Nu",
		Last4:        "8888",
		Currency:     "MXN",
		BalanceCents: &unusedBal,
		TrackBalance: true,
	}); err != nil {
		t.Fatalf("CreateAccount unused as budg_mcp: %v", err)
	}
	undoLatest("create account unused", "all-flows-acc-unused-undo")

	// 11. Categories: create -> update -> undo update -> undo create (exercises rules guard + DELETE).
	newCat, err := agentStore.CreateCategory(mcpAudit("create_category", "all-flows-cat-create"), userID, store.CategoryInput{
		Name:      "Mascotas MCP",
		Kind:      "expense",
		Color:     "orange",
		Icon:      "PawPrint",
		SortOrder: 5,
	})
	if err != nil {
		t.Fatalf("CreateCategory as budg_mcp: %v", err)
	}
	catNewName := "Veterinario MCP"
	if _, err := agentStore.UpdateCategory(mcpAudit("update_category", "all-flows-cat-upd"), userID, newCat.ID, store.CategoryPatch{
		Name: &catNewName,
	}); err != nil {
		t.Fatalf("UpdateCategory as budg_mcp: %v", err)
	}
	undoLatest("update category", "all-flows-cat-upd-undo")
	// Separate unused category to verify undo create_category (checks public.rules + DELETE).
	if _, err := agentStore.CreateCategory(mcpAudit("create_category", "all-flows-cat-unused"), userID, store.CategoryInput{
		Name:      "Categoría Temporal",
		Kind:      "expense",
		Color:     "gray",
		Icon:      "Tag",
		SortOrder: 6,
	}); err != nil {
		t.Fatalf("CreateCategory unused as budg_mcp: %v", err)
	}
	undoLatest("create category unused", "all-flows-cat-unused-undo")
}
