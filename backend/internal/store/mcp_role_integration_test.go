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
			name:  "select excluded table public.rules",
			query: `SELECT 1 FROM public.rules LIMIT 1`,
		},
		{
			name:  "select excluded table public.loans",
			query: `SELECT 1 FROM public.loans LIMIT 1`,
		},
		{
			name:  "select excluded table public.credit_card_statements",
			query: `SELECT 1 FROM public.credit_card_statements LIMIT 1`,
		},
		{
			name:  "select excluded table public.goose_db_version",
			query: `SELECT 1 FROM public.goose_db_version LIMIT 1`,
		},
		{
			name:  "delete disallowed on public.accounts",
			query: `DELETE FROM public.accounts WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "delete disallowed on public.categories",
			query: `DELETE FROM public.categories WHERE user_id = $1`,
			args:  []any{userA},
		},
		{
			name:  "delete disallowed on read-only public.loan_payments",
			query: `DELETE FROM public.loan_payments WHERE user_id = $1`,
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
