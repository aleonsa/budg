package store_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aleonsa/budg/backend/internal/store"
)

func setupChangeLogTest(t *testing.T) (*store.AgentStore, *store.AccountRepository, *store.CategoryRepository, *store.SavingsGoalRepository, string) {
	t.Helper()
	pool, userID := setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()
	for _, table := range []string{
		"public.account_yield_reconciliations",
		"public.savings_goal_allocations",
		"public.transactions",
		"public.msi_purchases",
		"public.recurring_transactions",
		"public.budgets",
		"public.savings_goals",
		"public.accounts",
		"public.categories",
	} {
		if _, err := admin.Exec(ctx, `DELETE FROM `+table+` WHERE user_id = $1`, userID); err != nil {
			t.Fatalf("cleanup %s: %v", table, err)
		}
	}
	return store.NewAgentStore(pool),
		store.NewAccountRepository(pool),
		store.NewCategoryRepository(pool),
		store.NewSavingsGoalRepository(pool),
		userID
}

func auditCtx(source, tool, key string) context.Context {
	return store.WithChangeAudit(store.WithChangeSource(context.Background(), source), tool, key)
}

func TestAgentChangeLogMigrationAndRLS(t *testing.T) {
	pool, userA := setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	// Verify RLS + FORCE RLS are active on public.agent_change_log.
	var rowSecurity, forceRowSecurity bool
	if err := admin.QueryRow(ctx, `
		SELECT relrowsecurity, relforcerowsecurity
		FROM pg_class
		WHERE oid = 'public.agent_change_log'::regclass
	`).Scan(&rowSecurity, &forceRowSecurity); err != nil {
		t.Fatalf("query agent_change_log RLS: %v", err)
	}
	if !rowSecurity || !forceRowSecurity {
		t.Fatalf("agent_change_log RLS = %t/%t, want true/true", rowSecurity, forceRowSecurity)
	}

	// Verify unique idempotency index exists.
	var hasUniqueIndex bool
	if err := admin.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM pg_indexes
			WHERE schemaname = 'public' AND tablename = 'agent_change_log'
			  AND indexname = 'agent_change_log_idempotency_idx'
		)
	`).Scan(&hasUniqueIndex); err != nil {
		t.Fatalf("query unique index: %v", err)
	}
	if !hasUniqueIndex {
		t.Fatal("agent_change_log_idempotency_idx is missing")
	}

	// Seed a second user and clean their rows.
	userB := seedAuthUser(t, ctx, admin, "22222222-2222-2222-2222-222222222222", "other-user@budg.local")
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		cAdmin := newAdminPool(t, cleanCtx)
		defer cAdmin.Close()
		_, _ = cAdmin.Exec(cleanCtx, `DELETE FROM public.agent_change_log WHERE user_id = $1`, userB)
		_, _ = cAdmin.Exec(cleanCtx, `DELETE FROM public.budgets WHERE user_id IN ($1, $2)`, userA, userB)
	})
	_, _ = admin.Exec(ctx, `DELETE FROM public.budgets WHERE user_id = $1`, userA)

	agentStore := store.NewAgentStore(pool)
	keyA := "idem-rls-1"
	_, err := agentStore.CreateBudget(auditCtx(store.ChangeSourceMCP, "create_budget", keyA), userA, store.BudgetInput{
		Amount: 500000, Period: "monthly", StartDate: "2026-08-01", IdempotencyKey: &keyA,
	})
	if err != nil {
		t.Fatalf("CreateBudget userA: %v", err)
	}

	// Unscoped query as budg_api must see 0 rows.
	var unscopedCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM public.agent_change_log`).Scan(&unscopedCount); err != nil {
		t.Fatalf("unscoped count: %v", err)
	}
	if unscopedCount != 0 {
		t.Fatalf("unscoped count = %d, want 0", unscopedCount)
	}

	// User B cannot list, get, or undo User A's change log.
	logsA, err := agentStore.ListChangeLogs(ctx, userA, 10)
	if err != nil || len(logsA) != 1 {
		t.Fatalf("userA logs = %d, err = %v, want 1", len(logsA), err)
	}
	logsB, err := agentStore.ListChangeLogs(ctx, userB, 10)
	if err != nil || len(logsB) != 0 {
		t.Fatalf("userB logs = %d, err = %v, want 0", len(logsB), err)
	}
	if _, err := agentStore.GetChangeLog(ctx, userB, logsA[0].ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("userB GetChangeLog err = %v, want ErrNotFound", err)
	}
	if _, err := agentStore.UndoChange(ctx, userB, logsA[0].ID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("userB UndoChange err = %v, want ErrNotFound", err)
	}
}

func TestAgentChangeLogAtomicityAndNoHTTPLogging(t *testing.T) {
	agentStore, accountsRepo, _, _, userID := setupChangeLogTest(t)
	ctx := context.Background()

	balance := int64(100_000)
	debit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Débito", Type: "debit", Institution: "Banco", Last4: "1111", Currency: "MXN",
		BalanceCents: &balance,
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	if !debit.BalanceTrackingEnabled {
		if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, debit.ID, balance); err != nil {
			t.Fatalf("enable tracking: %v", err)
		}
	}

	// 1. Direct API call (no ChangeAudit in context) must NOT create a log entry.
	if _, err := agentStore.CreateTransaction(ctx, userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 5000, Date: "2026-08-14", Description: "HTTP Directo",
	}); err != nil {
		t.Fatalf("direct CreateTransaction: %v", err)
	}
	logs, err := agentStore.ListChangeLogs(ctx, userID, 10)
	if err != nil || len(logs) != 0 {
		t.Fatalf("HTTP direct write created %d change logs (err=%v), want 0", len(logs), err)
	}

	// 2. Write fails -> no change log row is inserted.
	keyFail := "idem-write-fail"
	if _, err := agentStore.CreateTransaction(auditCtx(store.ChangeSourceMCP, "create_transaction", keyFail), userID, store.TransactionInput{
		AccountID: "00000000-0000-4000-8000-000000000099", Type: "expense", Amount: 5000, Date: "2026-08-14", Description: "Cuenta inexistente",
		IdempotencyKey: &keyFail,
	}); err == nil {
		t.Fatal("expected CreateTransaction with missing account to fail")
	}
	logs, err = agentStore.ListChangeLogs(ctx, userID, 10)
	if err != nil || len(logs) != 0 {
		t.Fatalf("failed write left %d change logs (err=%v), want 0", len(logs), err)
	}

	// 3. Change log INSERT fails -> write is rolled back atomically.
	adminCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, adminCtx)
	defer admin.Close()

	_, err = admin.Exec(adminCtx, `
		CREATE OR REPLACE FUNCTION public.test_fail_change_log_insert()
		RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.tool = 'trigger_forced_failure' THEN
				RAISE EXCEPTION 'injected change log failure';
			END IF;
			RETURN NEW;
		END;
		$$;
		DROP TRIGGER IF EXISTS test_fail_change_log_trigger ON public.agent_change_log;
		CREATE TRIGGER test_fail_change_log_trigger
			BEFORE INSERT ON public.agent_change_log
			FOR EACH ROW EXECUTE FUNCTION public.test_fail_change_log_insert();
	`)
	if err != nil {
		t.Fatalf("install failure trigger: %v", err)
	}
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		cAdmin := newAdminPool(t, cleanCtx)
		defer cAdmin.Close()
		_, _ = cAdmin.Exec(cleanCtx, `DROP TRIGGER IF EXISTS test_fail_change_log_trigger ON public.agent_change_log`)
		_, _ = cAdmin.Exec(cleanCtx, `DROP FUNCTION IF EXISTS public.test_fail_change_log_insert()`)
	})

	txsBefore, err := agentStore.ListTransactions(ctx, userID)
	if err != nil {
		t.Fatalf("list transactions before: %v", err)
	}
	keyRollback := "idem-log-fail"
	if _, err := agentStore.CreateTransaction(auditCtx(store.ChangeSourceMCP, "trigger_forced_failure", keyRollback), userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 20_000, Date: "2026-08-14", Description: "Debe hacer rollback",
		IdempotencyKey: &keyRollback,
	}); err == nil {
		t.Fatal("expected CreateTransaction to fail when change log insert fails")
	}
	txsAfter, err := agentStore.ListTransactions(ctx, userID)
	if err != nil {
		t.Fatalf("list transactions after: %v", err)
	}
	if len(txsAfter) != len(txsBefore) {
		t.Fatalf("transaction count = %d, want %d (rollback failed)", len(txsAfter), len(txsBefore))
	}
	accounts, err := accountsRepo.List(ctx, userID)
	if err != nil {
		t.Fatalf("list accounts: %v", err)
	}
	if *accounts[0].BalanceCents != 95_000 {
		t.Fatalf("account balance = %d, want 95000 (balance change was not rolled back)", *accounts[0].BalanceCents)
	}
}

func TestAgentChangeLogUndoLifecycleAcrossEntities(t *testing.T) {
	agentStore, accountsRepo, categoriesRepo, goalsRepo, userID := setupChangeLogTest(t)
	ctx := context.Background()

	debitBal := int64(200_000)
	debit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Nómina", Type: "debit", Institution: "BBVA", Last4: "1234", Currency: "MXN",
		BalanceCents: &debitBal,
	})
	if err != nil {
		t.Fatalf("create debit: %v", err)
	}
	if !debit.BalanceTrackingEnabled {
		if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, debit.ID, debitBal); err != nil {
			t.Fatalf("enable debit tracking: %v", err)
		}
	}
	creditLimit := int64(1_000_000)
	creditAvail := int64(1_000_000)
	credit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Oro", Type: "credit", Institution: "Banamex", Last4: "4915", Currency: "MXN",
		CreditLimitCents: &creditLimit, AvailableCreditCents: &creditAvail,
	})
	if err != nil {
		t.Fatalf("create credit: %v", err)
	}
	if !credit.BalanceTrackingEnabled {
		if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, credit.ID, creditAvail); err != nil {
			t.Fatalf("enable credit tracking: %v", err)
		}
	}
	incomeCat, err := categoriesRepo.Create(ctx, userID, store.CategoryInput{Name: "Rendimientos", Kind: "income", Color: "green", Icon: "sparkles"})
	if err != nil {
		t.Fatalf("create income cat: %v", err)
	}

	// --- 1. Transaction: create -> undo (delete), recreate via update/delete -> undo ---
	key1 := "k-tx-create"
	tx, err := agentStore.CreateTransaction(auditCtx(store.ChangeSourceMCP, "create_transaction", key1), userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 10_000, Date: "2026-08-14", Description: "Café",
		IdempotencyKey: &key1,
	})
	if err != nil {
		t.Fatalf("create tx: %v", err)
	}
	// Idempotent replay must NOT add a second change log entry.
	if _, err := agentStore.CreateTransaction(auditCtx(store.ChangeSourceMCP, "create_transaction", key1), userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 10_000, Date: "2026-08-14", Description: "Café",
		IdempotencyKey: &key1,
	}); err != nil {
		t.Fatalf("replay create tx: %v", err)
	}
	logs, err := agentStore.ListChangeLogs(ctx, userID, 10)
	if err != nil || len(logs) != 1 {
		t.Fatalf("after replay logs = %d (err=%v), want 1", len(logs), err)
	}
	createLogID := logs[0].ID

	// Undo create_transaction -> deletes tx, restores balance, records undo_of.
	undoKey1 := "k-undo-tx-create"
	undoRes, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", undoKey1), userID, createLogID, store.DefaultChangeUndoWindow)
	if err != nil {
		t.Fatalf("undo create tx: %v", err)
	}
	if undoRes.UndoChange.UndoOf == nil || *undoRes.UndoChange.UndoOf != createLogID || undoRes.OriginalChange.UndoneAt == nil {
		t.Fatalf("unexpected undo result: %+v", undoRes)
	}
	txs, _ := agentStore.ListTransactions(ctx, userID)
	if len(txs) != 0 {
		t.Fatalf("transactions after undo create = %d, want 0", len(txs))
	}
	// Replaying undo with SAME idempotency key succeeds idempotently.
	replayUndo, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", undoKey1), userID, createLogID, store.DefaultChangeUndoWindow)
	if err != nil || replayUndo.UndoChange.ID != undoRes.UndoChange.ID {
		t.Fatalf("replay undo failed: res=%+v err=%v", replayUndo, err)
	}
	// Undoing again with a DIFFERENT key must fail with ErrChangeAlreadyUndone.
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-again"), userID, createLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeAlreadyUndone) {
		t.Fatalf("second undo err = %v, want ErrChangeAlreadyUndone", err)
	}

	// Update + Delete + Undo delete (recreates with same ID) + Undo update.
	key2 := "k-tx-2"
	tx2, err := agentStore.CreateTransaction(auditCtx(store.ChangeSourceAppAgent, "create_transaction", key2), userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 25_000, Date: "2026-08-14", Description: "Original",
		IdempotencyKey: &key2,
	})
	if err != nil {
		t.Fatalf("create tx2: %v", err)
	}
	newDesc := "Editada"
	newAmt := int64(30_000)
	if _, err := agentStore.UpdateTransaction(auditCtx(store.ChangeSourceAppAgent, "update_transaction", "k-tx-upd"), userID, tx2.ID, store.TransactionPatch{
		Description: &newDesc, Amount: &newAmt,
	}); err != nil {
		t.Fatalf("update tx2: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 5)
	updateLogID := logs[0].ID

	// Now delete tx2, then undo delete -> recreates tx2 with same ID and edited values.
	if err := agentStore.DeleteTransaction(auditCtx(store.ChangeSourceMCP, "delete_transaction", "k-tx-del"), userID, tx2.ID); err != nil {
		t.Fatalf("delete tx2: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 5)
	deleteLogID := logs[0].ID
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-tx-del"), userID, deleteLogID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo delete tx2: %v", err)
	}
	// Now undo the earlier update -> restores "Original" and 25_000!
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-tx-upd"), userID, updateLogID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo update tx2: %v", err)
	}
	txs, _ = agentStore.ListTransactions(ctx, userID)
	if len(txs) != 1 || txs[0].ID != tx2.ID || txs[0].Description != "Original" || txs[0].Amount != 25_000 {
		t.Fatalf("tx after undo update = %+v", txs)
	}
	_ = tx

	// --- 2. Undo-of-undo rejected + State changed detection ---
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 5)
	// logs[0] is the undo entry for update_transaction: undoing an undo is forbidden.
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-of-undo"), userID, logs[0].ID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("undo of undo err = %v, want ErrChangeNotReversible", err)
	}

	// Create a fresh transaction via agent, mutate it directly via HTTP (unlogged),
	// and verify undoing the agent's create fails with ErrChangeStateChanged.
	keyStale := "k-tx-stale-create"
	txStale, err := agentStore.CreateTransaction(auditCtx(store.ChangeSourceMCP, "create_transaction", keyStale), userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 5_000, Date: "2026-08-14", Description: "Antes de edición directa",
		IdempotencyKey: &keyStale,
	})
	if err != nil {
		t.Fatalf("create txStale: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	staleCreateLogID := logs[0].ID
	stillDesc := "Modificado directo"
	if _, err := agentStore.UpdateTransaction(ctx, userID, txStale.ID, store.TransactionPatch{Description: &stillDesc}); err != nil {
		t.Fatalf("direct update txStale: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-stale"), userID, staleCreateLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeStateChanged) {
		t.Fatalf("stale undo err = %v, want ErrChangeStateChanged", err)
	}

	// --- 3. 30-day expiration ---
	bKey := "k-bud-old"
	budget, err := agentStore.CreateBudget(auditCtx(store.ChangeSourceMCP, "create_budget", bKey), userID, store.BudgetInput{
		Amount: 300_000, Period: "monthly", StartDate: "2026-08-01", IdempotencyKey: &bKey,
	})
	if err != nil {
		t.Fatalf("create budget: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	oldLogID := logs[0].ID
	adminCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	admin := newAdminPool(t, adminCtx)
	defer admin.Close()
	if _, err := admin.Exec(adminCtx, `UPDATE public.agent_change_log SET created_at = now() - interval '31 days' WHERE id = $1`, oldLogID); err != nil {
		t.Fatalf("backdate change log: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-old"), userID, oldLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeExpired) {
		t.Fatalf("expired undo err = %v, want ErrChangeExpired", err)
	}

	// --- 4. Budget update & delete undo ---
	updBudgetAmt := int64(450_000)
	if _, err := agentStore.UpdateBudget(auditCtx(store.ChangeSourceMCP, "update_budget", "k-bud-upd"), userID, budget.ID, store.BudgetPatch{Amount: &updBudgetAmt}); err != nil {
		t.Fatalf("update budget: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-bud-upd"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo budget update: %v", err)
	}
	if err := agentStore.DeleteBudget(auditCtx(store.ChangeSourceMCP, "delete_budget", "k-bud-del"), userID, budget.ID); err != nil {
		t.Fatalf("delete budget: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-bud-del"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo budget delete: %v", err)
	}
	budgets, _ := agentStore.ListBudgets(ctx, userID)
	if len(budgets) != 1 || budgets[0].Amount != 300_000 {
		t.Fatalf("budgets after undo = %+v", budgets)
	}

	// --- 5. Savings goal: empty delete reversible, funded delete NOT reversible ---
	gKey := "k-goal-create"
	goal, err := agentStore.CreateSavingsGoal(auditCtx(store.ChangeSourceMCP, "create_savings_goal", gKey), userID, store.SavingsGoalInput{
		Name: "Viaje", TargetAmount: 500_000, IdempotencyKey: &gKey,
	})
	if err != nil {
		t.Fatalf("create goal: %v", err)
	}
	if err := agentStore.DeleteSavingsGoal(auditCtx(store.ChangeSourceMCP, "delete_savings_goal", "k-goal-del-0"), userID, goal.ID); err != nil {
		t.Fatalf("delete empty goal: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-goal-del-0"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo empty goal delete: %v", err)
	}
	// Fund the goal, then delete it -> undo must fail with ErrChangeNotReversible.
	if _, err := goalsRepo.Contribute(ctx, userID, goal.ID, 50_000); err != nil {
		t.Fatalf("contribute goal: %v", err)
	}
	if err := agentStore.DeleteSavingsGoal(auditCtx(store.ChangeSourceMCP, "delete_savings_goal", "k-goal-del-funded"), userID, goal.ID); err != nil {
		t.Fatalf("delete funded goal: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-goal-del-funded"), userID, logs[0].ID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("undo funded goal delete err = %v, want ErrChangeNotReversible", err)
	}

	// --- 6. Recurring transaction create -> update -> undo ---
	rKey := "k-rec-create"
	rec, err := agentStore.CreateRecurringTransaction(auditCtx(store.ChangeSourceMCP, "create_recurring_transaction", rKey), userID, store.RecurringTransactionInput{
		AccountID: debit.ID, Description: "Internet", Amount: 59_900, Frequency: "monthly", StartDate: "2027-01-15", IdempotencyKey: &rKey,
	})
	if err != nil {
		t.Fatalf("create recurring: %v", err)
	}
	activeTrue := true
	materializeFalse := false
	if _, err := agentStore.UpdateRecurringTransaction(auditCtx(store.ChangeSourceMCP, "update_recurring_transaction", "k-rec-upd"), userID, rec.ID, store.RecurringTransactionUpdateInput{
		AccountID: debit.ID, Description: "Internet Fibra", Amount: 69_900, Frequency: "monthly", StartDate: "2027-01-15",
		IsActive: &activeTrue, MaterializeOccurrences: &materializeFalse,
	}); err != nil {
		t.Fatalf("update recurring: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-rec-upd"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo recurring update: %v", err)
	}
	recs, _ := agentStore.ListRecurringTransactions(ctx, userID)
	if len(recs) != 1 || recs[0].Description != "Internet" || recs[0].Amount != 59_900 {
		t.Fatalf("recurring after undo = %+v", recs)
	}

	// --- 7. MSI purchase create -> undo ---
	mKey := "k-msi-create"
	_, err = agentStore.CreateMSIPurchase(auditCtx(store.ChangeSourceMCP, "create_msi_purchase", mKey), userID, store.MSIPurchaseInput{
		AccountID: credit.ID, Description: "Monitor", TotalAmount: 600_000, InstallmentCount: 6, StartDate: "2027-02-01", IdempotencyKey: &mKey,
	})
	if err != nil {
		t.Fatalf("create msi: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-msi-create"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo msi create: %v", err)
	}
	msis, _ := agentStore.ListMSIPurchases(ctx, userID)
	if len(msis) != 0 {
		t.Fatalf("msi purchases after undo = %d, want 0", len(msis))
	}

	// --- 8. Yield reconciliation reconcile -> undo ---
	yKey := "k-yield-rec"
	accountsBefore, _ := accountsRepo.List(ctx, userID)
	var curDebitBal int64
	for _, a := range accountsBefore {
		if a.ID == debit.ID {
			curDebitBal = *a.BalanceCents
		}
	}
	_, err = agentStore.ReconcileYield(auditCtx(store.ChangeSourceMCP, "reconcile_account_yield", yKey), userID, debit.ID, store.YieldReconciliationInput{
		CurrentBalanceCents: curDebitBal + 1_500,
		YieldCents:          1_500,
		CategoryID:          &incomeCat.ID,
		Date:                "2026-08-14",
		IdempotencyKey:      &yKey,
	})
	if err != nil {
		t.Fatalf("reconcile yield: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-yield"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo yield reconciliation: %v", err)
	}
	accountsAfter, _ := accountsRepo.List(ctx, userID)
	for _, a := range accountsAfter {
		if a.ID == debit.ID && *a.BalanceCents != curDebitBal {
			t.Fatalf("debit balance after yield undo = %d, want %d", *a.BalanceCents, curDebitBal)
		}
	}
}

// Hallazgo 1 + 6: Updating a due recurring template with materialization must
// capture before AFTER materializing so undoing the edit restores template
// fields without rewinding next_date/occurrences_generated and duplicating
// charges on the next Process.
func TestAgentChangeLogUndoRecurringMaterializedUpdateNoDuplicate(t *testing.T) {
	pool, userID := setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()
	for _, table := range []string{"public.transactions", "public.recurring_transactions", "public.accounts"} {
		if _, err := admin.Exec(ctx, `DELETE FROM `+table+` WHERE user_id = $1`, userID); err != nil {
			t.Fatalf("cleanup %s: %v", table, err)
		}
	}

	accountsRepo := store.NewAccountRepository(pool)
	txRepo := store.NewTransactionRepository(pool)
	clock := time.Date(2026, 8, 20, 18, 0, 0, 0, time.UTC)
	recurringRepo := store.NewRecurringTransactionRepository(pool).WithNow(func() time.Time { return clock })
	changeLogRepo := store.NewChangeLogRepository(pool).WithNow(func() time.Time { return clock })

	initialBal := int64(500_000)
	debit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Débito", Type: "debit", Institution: "BBVA", Last4: "1234", Currency: "MXN",
		BalanceCents: &initialBal,
	})
	if err != nil {
		t.Fatalf("create debit: %v", err)
	}
	if !debit.BalanceTrackingEnabled {
		if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, debit.ID, initialBal); err != nil {
			t.Fatalf("enable tracking: %v", err)
		}
	}

	// Create a template on 2026-08-20 (next_date=2026-08-20), then backdate it
	// so two occurrences (2026-07-15 and 2026-08-15) are due.
	rec, err := recurringRepo.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: debit.ID, Description: "Internet", Amount: 50_000,
		Frequency: "monthly", StartDate: "2026-07-15",
	})
	if err != nil {
		t.Fatalf("create recurring: %v", err)
	}
	if _, err := admin.Exec(ctx, `
		UPDATE public.recurring_transactions
		SET next_date = '2026-07-15', occurrences_generated = 0
		WHERE id = $1
	`, rec.ID); err != nil {
		t.Fatalf("backdate recurring: %v", err)
	}

	// Update with MaterializeOccurrences=true via audited context.
	activeTrue := true
	materializeTrue := true
	if _, err := recurringRepo.Update(auditCtx(store.ChangeSourceMCP, "update_recurring_transaction", "k-rec-mat-upd"), userID, rec.ID, store.RecurringTransactionUpdateInput{
		AccountID: debit.ID, Description: "Internet Nuevo", Amount: 60_000,
		Frequency: "monthly", StartDate: "2026-07-15",
		IsActive: &activeTrue, MaterializeOccurrences: &materializeTrue,
	}); err != nil {
		t.Fatalf("update recurring: %v", err)
	}

	// Two past occurrences (July 15 and Aug 15) should have been materialized.
	txsBeforeUndo, err := txRepo.List(ctx, userID)
	if err != nil {
		t.Fatalf("list transactions before undo: %v", err)
	}
	if len(txsBeforeUndo) != 2 {
		t.Fatalf("materialized tx count = %d, want 2", len(txsBeforeUndo))
	}

	logs, err := changeLogRepo.List(ctx, userID, 5)
	if err != nil || len(logs) != 1 {
		t.Fatalf("change logs = %d (err=%v), want 1", len(logs), err)
	}

	// Undo the update: description and amount revert to "Internet"/50_000,
	// while next_date stays on 2026-09-15 (occurrences_generated=2).
	if _, err := changeLogRepo.Undo(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-rec-mat"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo recurring update: %v", err)
	}

	// Running Process again must create ZERO duplicate transactions.
	processed, err := recurringRepo.Process(ctx, userID)
	if err != nil {
		t.Fatalf("process after undo: %v", err)
	}
	if processed != 0 {
		t.Fatalf("Process after undo created %d duplicate transactions, want 0", processed)
	}
	txsAfterProcess, err := txRepo.List(ctx, userID)
	if err != nil {
		t.Fatalf("list transactions after process: %v", err)
	}
	if len(txsAfterProcess) != 2 {
		t.Fatalf("total transactions = %d, want 2", len(txsAfterProcess))
	}
	recs, err := recurringRepo.List(ctx, userID)
	if err != nil || len(recs) != 1 {
		t.Fatalf("list recurring = %d (err=%v), want 1", len(recs), err)
	}
	if recs[0].Description != "Internet" || recs[0].Amount != 50_000 || recs[0].NextDate != "2026-09-15" {
		t.Fatalf("restored recurring = %+v, want Internet/50000/2026-09-15", recs[0])
	}
	accounts, _ := accountsRepo.List(ctx, userID)
	if *accounts[0].BalanceCents != initialBal-100_000 {
		t.Fatalf("balance = %d, want %d (must not double-charge)", *accounts[0].BalanceCents, initialBal-100_000)
	}
}

// Hallazgo 4 + 6: Recreating a deleted recurring template whose next_date fell
// in the past while deleted realigns to the first occurrence >= today so
// Process does not backfill missed charges.
func TestAgentChangeLogUndoDeletedRecurringRealignsPastNextDate(t *testing.T) {
	pool, userID := setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()
	for _, table := range []string{"public.transactions", "public.recurring_transactions", "public.accounts"} {
		if _, err := admin.Exec(ctx, `DELETE FROM `+table+` WHERE user_id = $1`, userID); err != nil {
			t.Fatalf("cleanup %s: %v", table, err)
		}
	}

	accountsRepo := store.NewAccountRepository(pool)
	now := time.Date(2026, 8, 10, 18, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	recurringRepo := store.NewRecurringTransactionRepository(pool).WithNow(clock)
	changeLogRepo := store.NewChangeLogRepository(pool).WithNow(clock)

	bal := int64(300_000)
	debit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Débito", Type: "debit", Institution: "BBVA", Last4: "1234", Currency: "MXN",
		BalanceCents: &bal,
	})
	if err != nil {
		t.Fatalf("create debit: %v", err)
	}
	rec, err := recurringRepo.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: debit.ID, Description: "Gimnasio", Amount: 80_000,
		Frequency: "monthly", StartDate: "2026-08-15",
	})
	if err != nil {
		t.Fatalf("create recurring: %v", err)
	}
	if err := recurringRepo.Delete(auditCtx(store.ChangeSourceMCP, "delete_recurring_transaction", "k-rec-del-realign"), userID, rec.ID); err != nil {
		t.Fatalf("delete recurring: %v", err)
	}
	logs, err := changeLogRepo.List(ctx, userID, 1)
	if err != nil || len(logs) != 1 {
		t.Fatalf("list logs = %d (err=%v), want 1", len(logs), err)
	}

	// Advance clock past 2026-08-15 (still within 30-day undo window).
	now = time.Date(2026, 8, 25, 18, 0, 0, 0, time.UTC)
	if _, err := changeLogRepo.Undo(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-rec-del-realign"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo recurring delete: %v", err)
	}
	recs, err := recurringRepo.List(ctx, userID)
	if err != nil || len(recs) != 1 {
		t.Fatalf("recurring after undo = %d (err=%v), want 1", len(recs), err)
	}
	if recs[0].NextDate != "2026-09-15" {
		t.Fatalf("recreated recurring nextDate = %q, want 2026-09-15", recs[0].NextDate)
	}
	created, err := recurringRepo.Process(ctx, userID)
	if err != nil || created != 0 {
		t.Fatalf("Process after realigned recreate created %d (err=%v), want 0", created, err)
	}
}

// Hallazgo 2: Delete->recreate must replay ONLY the ledger effects actually
// reversed by Delete, never inventing balance charges for historical
// pre-tracking transactions/MSI, and must reject with ErrChangeNotReversible
// when the account's tracking baseline changed after the delete.
func TestAgentChangeLogUndoDeletedHistoricalTransactionAndMSI(t *testing.T) {
	agentStore, accountsRepo, _, _, userID := setupChangeLogTest(t)
	ctx := context.Background()
	adminCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, adminCtx)
	defer admin.Close()

	// --- Case A: Historical transaction (created before tracking) ---
	debitBal := int64(200_000)
	debit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Débito Histórica", Type: "debit", Institution: "BBVA", Last4: "2222", Currency: "MXN",
		BalanceCents: &debitBal,
	})
	if err != nil {
		t.Fatalf("create debit: %v", err)
	}
	// Simulate pre-tracking legacy account (balance_tracking_enabled=false).
	if _, err := admin.Exec(adminCtx, `
		UPDATE public.accounts
		SET balance_tracking_enabled = false, balance_tracking_started_at = NULL
		WHERE id = $1
	`, debit.ID); err != nil {
		t.Fatalf("disable debit tracking: %v", err)
	}
	if _, err := admin.Exec(adminCtx, `DELETE FROM public.account_balance_entries WHERE account_id = $1`, debit.ID); err != nil {
		t.Fatalf("clear debit entries: %v", err)
	}

	histTx, err := agentStore.CreateTransaction(ctx, userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 45_000, Date: "2026-06-01", Description: "Gasto histórico",
	})
	if err != nil {
		t.Fatalf("create historical tx: %v", err)
	}
	// Now user enables balance tracking with confirmed balance 200_000.
	if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, debit.ID, 200_000); err != nil {
		t.Fatalf("enable debit tracking: %v", err)
	}
	// Agent deletes the historical tx (0 ledger entries reversed; balance stays 200_000).
	if err := agentStore.DeleteTransaction(auditCtx(store.ChangeSourceMCP, "delete_transaction", "k-del-hist-tx"), userID, histTx.ID); err != nil {
		t.Fatalf("delete historical tx: %v", err)
	}
	logs, _ := agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-del-hist-tx"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo historical tx delete: %v", err)
	}
	accounts, _ := accountsRepo.List(ctx, userID)
	for _, a := range accounts {
		if a.ID == debit.ID && *a.BalanceCents != 200_000 {
			t.Fatalf("debit balance after recreating historical tx = %d, want 200000", *a.BalanceCents)
		}
	}
	var histEntryCount int
	if err := admin.QueryRow(adminCtx, `SELECT COUNT(*) FROM public.account_balance_entries WHERE transaction_id = $1`, histTx.ID).Scan(&histEntryCount); err != nil {
		t.Fatalf("count historical ledger entries: %v", err)
	}
	if histEntryCount != 0 {
		t.Fatalf("recreated historical tx created %d ledger entries, want 0", histEntryCount)
	}

	// --- Case B: Tracked transaction deleted, then account reconciled -> NotReversible ---
	trackedTx, err := agentStore.CreateTransaction(ctx, userID, store.TransactionInput{
		AccountID: debit.ID, Type: "expense", Amount: 10_000, Date: "2026-08-14", Description: "Gasto tracked",
	})
	if err != nil {
		t.Fatalf("create tracked tx: %v", err)
	}
	if err := agentStore.DeleteTransaction(auditCtx(store.ChangeSourceMCP, "delete_transaction", "k-del-tracked-tx"), userID, trackedTx.ID); err != nil {
		t.Fatalf("delete tracked tx: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	delTrackedLogID := logs[0].ID
	// Reconcile balance AFTER the delete -> establishes a new baseline.
	if _, err := accountsRepo.ReconcileBalance(ctx, userID, debit.ID, 180_000); err != nil {
		t.Fatalf("reconcile debit balance: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-del-reconciled-tx"), userID, delTrackedLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("undo delete after reconcile err = %v, want ErrChangeNotReversible", err)
	}

	// --- Case C: Historical MSI (no principal ledger entry) on now-tracked card ---
	creditLimit := int64(1_000_000)
	creditAvail := int64(800_000)
	credit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Tarjeta Histórica", Type: "credit", Institution: "Banamex", Last4: "4915", Currency: "MXN",
		CreditLimitCents: &creditLimit, AvailableCreditCents: &creditAvail,
	})
	if err != nil {
		t.Fatalf("create credit: %v", err)
	}
	if _, err := admin.Exec(adminCtx, `
		UPDATE public.accounts
		SET balance_tracking_enabled = false, balance_tracking_started_at = NULL
		WHERE id = $1
	`, credit.ID); err != nil {
		t.Fatalf("disable credit tracking: %v", err)
	}
	if _, err := admin.Exec(adminCtx, `DELETE FROM public.account_balance_entries WHERE account_id = $1`, credit.ID); err != nil {
		t.Fatalf("clear credit entries: %v", err)
	}
	// Seed a legacy pre-tracking MSI purchase with 0 ledger entries and future start_date.
	var legacyMSIID string
	if err := admin.QueryRow(adminCtx, `
		INSERT INTO public.msi_purchases (
			user_id, account_id, description, total_amount, installment_amount,
			installment_count, installments_paid, start_date, next_installment_date, status
		)
		VALUES ($1, $2, 'TV Legacy', 1800000, 300000, 6, 0, '2027-06-01', '2027-06-01', 'active')
		RETURNING id::text
	`, userID, credit.ID).Scan(&legacyMSIID); err != nil {
		t.Fatalf("seed legacy msi: %v", err)
	}
	// Now enable tracking on the card with available credit 800_000.
	if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, credit.ID, 800_000); err != nil {
		t.Fatalf("enable credit tracking: %v", err)
	}
	// Agent deletes the legacy MSI (no principal entry reversed -> available credit stays 800_000).
	if err := agentStore.DeleteMSIPurchase(auditCtx(store.ChangeSourceMCP, "delete_msi_purchase", "k-del-legacy-msi"), userID, legacyMSIID); err != nil {
		t.Fatalf("delete legacy msi: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-del-legacy-msi"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo legacy msi delete: %v", err)
	}
	accounts, _ = accountsRepo.List(ctx, userID)
	for _, a := range accounts {
		if a.ID == credit.ID && *a.AvailableCreditCents != 800_000 {
			t.Fatalf("credit available after recreating legacy MSI = %d, want 800000 (must not double-charge)", *a.AvailableCreditCents)
		}
	}

	// --- Case D: Tracked MSI deleted, then card reconciled -> NotReversible ---
	trackedMSI, err := agentStore.CreateMSIPurchase(ctx, userID, store.MSIPurchaseInput{
		AccountID: credit.ID, Description: "Silla", TotalAmount: 120_000, InstallmentCount: 6, StartDate: "2027-05-01",
	})
	if err != nil {
		t.Fatalf("create tracked msi: %v", err)
	}
	if err := agentStore.DeleteMSIPurchase(auditCtx(store.ChangeSourceMCP, "delete_msi_purchase", "k-del-tracked-msi"), userID, trackedMSI.ID); err != nil {
		t.Fatalf("delete tracked msi: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	delTrackedMSILogID := logs[0].ID
	if _, err := accountsRepo.ReconcileBalance(ctx, userID, credit.ID, 750_000); err != nil {
		t.Fatalf("reconcile credit: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-del-reconciled-msi"), userID, delTrackedMSILogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("undo tracked MSI delete after reconcile err = %v, want ErrChangeNotReversible", err)
	}
}

// Hallazgo 3: MSI change log compares only persisted fields, so passing an
// installment due date does not invalidate undoing create_msi_purchase.
func TestAgentChangeLogUndoMSIAfterInstallmentDatePasses(t *testing.T) {
	pool, userID := setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()
	for _, table := range []string{"public.transactions", "public.msi_purchases", "public.accounts"} {
		if _, err := admin.Exec(ctx, `DELETE FROM `+table+` WHERE user_id = $1`, userID); err != nil {
			t.Fatalf("cleanup %s: %v", table, err)
		}
	}

	accountsRepo := store.NewAccountRepository(pool)
	msiRepo := store.NewMSIPurchaseRepository(pool)
	// First installment is due on 2026-08-01; create while today is 2026-07-25,
	// then undo when today is 2026-08-15 (within 30 days, after 1st installment date).
	now := time.Now().UTC()
	changeLogRepo := store.NewChangeLogRepository(pool).WithNow(func() time.Time { return now })

	creditLimit := int64(1_000_000)
	creditAvail := int64(1_000_000)
	credit, err := accountsRepo.Create(ctx, userID, store.AccountInput{
		Name: "Oro", Type: "credit", Institution: "Banamex", Last4: "4915", Currency: "MXN",
		CreditLimitCents: &creditLimit, AvailableCreditCents: &creditAvail,
	})
	if err != nil {
		t.Fatalf("create credit: %v", err)
	}
	if !credit.BalanceTrackingEnabled {
		if _, err := accountsRepo.EnableBalanceTracking(ctx, userID, credit.ID, creditAvail); err != nil {
			t.Fatalf("enable tracking: %v", err)
		}
	}

	// Start date already in the past relative to current clock after creation, or
	// advance clock by 15 days (within 30-day undo window) past startDate.
	startDate := now.AddDate(0, 0, 5).Format(time.DateOnly)
	key := "k-msi-date-advance"
	if _, err := msiRepo.Create(auditCtx(store.ChangeSourceMCP, "create_msi_purchase", key), userID, store.MSIPurchaseInput{
		AccountID: credit.ID, Description: "Teclado", TotalAmount: 300_000, InstallmentCount: 3,
		StartDate: startDate, IdempotencyKey: &key,
	}); err != nil {
		t.Fatalf("create msi: %v", err)
	}
	logs, err := changeLogRepo.List(ctx, userID, 1)
	if err != nil || len(logs) != 1 {
		t.Fatalf("list logs = %d (err=%v), want 1", len(logs), err)
	}

	// Advance clock 10 days so startDate has passed (1st installment is now "paid"
	// by DeriveMSIPurchaseProgress), still within 30 days of created_at.
	now = now.AddDate(0, 0, 10)
	if _, err := changeLogRepo.Undo(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-msi-date-advance"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo msi create after installment date passed: %v", err)
	}
	msis, err := msiRepo.List(ctx, userID)
	if err != nil || len(msis) != 0 {
		t.Fatalf("msi purchases after undo = %d (err=%v), want 0", len(msis), err)
	}
}

func cleanupFinanceToolTables(t *testing.T, ctx context.Context, userID string) {
	t.Helper()
	admin := newAdminPool(t, ctx)
	defer admin.Close()
	for _, table := range []string{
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
	} {
		if _, err := admin.Exec(ctx, `DELETE FROM `+table+` WHERE user_id = $1`, userID); err != nil {
			t.Fatalf("cleanup %s: %v", table, err)
		}
	}
}

func TestFinanceToolsChangeLogIdempotencyAndUndo(t *testing.T) {
	pool, userID := setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	cleanupFinanceToolTables(t, ctx, userID)
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cleanCancel()
		cleanupFinanceToolTables(t, cleanCtx, userID)
	})

	agentStore := store.NewAgentStore(pool)
	statementsRepo := store.NewCreditCardStatementRepository(pool)
	loansRepo := store.NewLoanRepository(pool)
	rulesRepo := store.NewRuleRepository(pool)

	// --- 1. create_account: audit + idempotent retry + undo unused vs undo with movements ---
	openBal := int64(500_000)
	accKey1 := "k-fin-acc-create-1"
	debit, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", accKey1), userID, store.AccountInput{
		Name: "Nómina MCP", Type: "debit", Institution: "BBVA", Last4: "1111", Currency: "MXN",
		BalanceCents: &openBal, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount debit: %v", err)
	}
	// Idempotent retry must return the exact same account without duplicating.
	debitReplay, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", accKey1), userID, store.AccountInput{
		Name: "Nómina MCP", Type: "debit", Institution: "BBVA", Last4: "1111", Currency: "MXN",
		BalanceCents: &openBal, TrackBalance: true,
	})
	if err != nil || debitReplay.ID != debit.ID {
		t.Fatalf("CreateAccount replay = %+v (err=%v), want id=%s", debitReplay, err, debit.ID)
	}

	// Create a second unused account and undo its creation -> deleted cleanly.
	unusedBal := int64(10_000)
	accKeyUnused := "k-fin-acc-unused"
	unusedAcc, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", accKeyUnused), userID, store.AccountInput{
		Name: "Temporal", Type: "debit", Institution: "Nu", Last4: "2222", Currency: "MXN",
		BalanceCents: &unusedBal, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount unused: %v", err)
	}
	logs, err := agentStore.ListChangeLogs(ctx, userID, 1)
	if err != nil || len(logs) == 0 || logs[0].EntityID != unusedAcc.ID {
		t.Fatalf("expected change log for unusedAcc, got %+v (%v)", logs, err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-acc-unused"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo unused create_account: %v", err)
	}
	// Replay of undone create_account must report ErrIdempotencyReplayDeleted.
	if _, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", accKeyUnused), userID, store.AccountInput{
		Name: "Temporal", Type: "debit", Institution: "Nu", Last4: "2222", Currency: "MXN",
		BalanceCents: &unusedBal, TrackBalance: true,
	}); !errors.Is(err, store.ErrIdempotencyReplayDeleted) {
		t.Fatalf("replay undone create_account err = %v, want ErrIdempotencyReplayDeleted", err)
	}

	// --- 2. update_account -> undo restores before ---
	creditLimit := int64(1_000_000)
	creditAvail := int64(800_000)
	credit, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", "k-fin-acc-credit"), userID, store.AccountInput{
		Name: "Oro", Type: "credit", Institution: "Banamex", Last4: "3333", Currency: "MXN",
		CreditLimitCents: &creditLimit, AvailableCreditCents: &creditAvail, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount credit: %v", err)
	}
	newName := "Oro Renombrada"
	inactive := false
	if _, err := agentStore.UpdateAccount(auditCtx(store.ChangeSourceMCP, "update_account", "k-fin-acc-upd"), userID, credit.ID, store.AccountPatch{
		Name: &newName, IsActive: &inactive,
	}); err != nil {
		t.Fatalf("UpdateAccount: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-acc-upd"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo update_account: %v", err)
	}
	accs, _ := agentStore.ListAccounts(ctx, userID)
	for _, a := range accs {
		if a.ID == credit.ID && (a.Name != "Oro" || !a.IsActive) {
			t.Fatalf("credit account after undo = %+v, want Oro active", a)
		}
	}

	// --- 3. reconcile_account_balance: idempotent retry + undo keeps ledger sum exact ---
	recKey := "k-fin-reconcile-bal"
	if _, err := agentStore.ReconcileAccountBalance(auditCtx(store.ChangeSourceMCP, "reconcile_account_balance", recKey), userID, debit.ID, 550_000); err != nil {
		t.Fatalf("ReconcileAccountBalance: %v", err)
	}
	// Retry with same key must be a no-op (even if called again).
	reconciledReplay, err := agentStore.ReconcileAccountBalance(auditCtx(store.ChangeSourceMCP, "reconcile_account_balance", recKey), userID, debit.ID, 550_000)
	if err != nil || reconciledReplay.BalanceCents == nil || *reconciledReplay.BalanceCents != 550_000 {
		t.Fatalf("reconcile replay = %+v (%v)", reconciledReplay, err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-rec-bal"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo reconcile_account_balance: %v", err)
	}
	admin := newAdminPool(t, ctx)
	defer admin.Close()
	var ledgerSum int64
	if err := admin.QueryRow(ctx, `SELECT COALESCE(SUM(delta_cents), 0) FROM public.account_balance_entries WHERE user_id = $1 AND account_id = $2`, userID, debit.ID).Scan(&ledgerSum); err != nil {
		t.Fatalf("sum account_balance_entries: %v", err)
	}
	if ledgerSum != openBal {
		t.Fatalf("ledger sum after reconcile undo = %d, want %d", ledgerSum, openBal)
	}

	// --- 4. pay_credit_card (transfer linked to statement) -> undo deletes transfer ---
	stmt, err := statementsRepo.Confirm(ctx, userID, credit.ID, store.CreditCardStatementInput{
		CycleStartDate: "2026-07-01", CycleEndDate: "2026-07-31", PaymentDueDate: "2026-08-20",
		StatementBalanceCents: 150_000,
	})
	if err != nil {
		t.Fatalf("confirm statement: %v", err)
	}
	payCardKey := "k-fin-pay-card"
	_, err = agentStore.CreateTransaction(auditCtx(store.ChangeSourceMCP, "pay_credit_card", payCardKey), userID, store.TransactionInput{
		AccountID: debit.ID, Type: "transfer", Amount: 150_000, Date: "2026-08-14",
		Description: "Pago Oro", TransferToAccount: &credit.ID, CreditCardStatementID: &stmt.ID,
		IdempotencyKey: &payCardKey,
	})
	if err != nil {
		t.Fatalf("pay_credit_card CreateTransaction: %v", err)
	}
	stmtsAfterPay, _ := agentStore.ListCreditCardStatements(ctx, userID, credit.ID)
	if len(stmtsAfterPay) != 1 || stmtsAfterPay[0].PaidAmountCents != 150_000 {
		t.Fatalf("statement after pay = %+v, want paid=150000", stmtsAfterPay)
	}
	// A freshly created account that receives a non-affecting (or any) transaction cannot be undone.
	txAccBal := int64(50_000)
	txAcc, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", "k-fin-acc-with-tx"), userID, store.AccountInput{
		Name: "Con Movimiento", Type: "debit", Institution: "BBVA", Last4: "4444", Currency: "MXN",
		BalanceCents: &txAccBal, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount with tx: %v", err)
	}
	txAccCreateLogs, _ := agentStore.ListChangeLogs(ctx, userID, 1)
	affectsFalse := false
	if _, err := agentStore.CreateTransaction(ctx, userID, store.TransactionInput{
		AccountID: txAcc.ID, Type: "expense", Amount: 1_000, Date: "2026-08-14",
		Description: "Registro histórico", AffectsBalance: &affectsFalse,
	}); err != nil {
		t.Fatalf("create tx on txAcc: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-acc-with-tx"), userID, txAccCreateLogs[0].ID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("undo create_account with linked tx err = %v, want ErrChangeNotReversible", err)
	}

	logs, _ = agentStore.ListChangeLogs(ctx, userID, 10)
	var payCardLogID string
	for _, entry := range logs {
		if entry.Tool == "pay_credit_card" {
			payCardLogID = entry.ID
			break
		}
	}
	if payCardLogID == "" {
		t.Fatal("missing pay_credit_card change log entry")
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-pay-card"), userID, payCardLogID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo pay_credit_card: %v", err)
	}
	stmtsAfterUndo, _ := agentStore.ListCreditCardStatements(ctx, userID, credit.ID)
	if len(stmtsAfterUndo) != 1 || stmtsAfterUndo[0].PaidAmountCents != 0 {
		t.Fatalf("statement after undo = %+v, want paid=0", stmtsAfterUndo)
	}

	// --- 5. Loans: pay_loan_installment & add_loan_extra_payment -> idempotent retry + undo ---
	loan, err := loansRepo.Create(ctx, userID, store.LoanInput{
		AccountID: debit.ID, Description: "Préstamo Auto",
		PrincipalCents: 1_000_000, AnnualRateBps: 1200, TermMonths: 12, MonthlyPaymentCents: 88_849,
		StartDate: "2026-08-15", DayOfMonth: 15,
	})
	if err != nil {
		t.Fatalf("create loan: %v", err)
	}
	_, schedule, err := agentStore.GetLoan(ctx, userID, loan.ID)
	if err != nil || len(schedule) == 0 {
		t.Fatalf("GetLoan: %v (len=%d)", err, len(schedule))
	}
	firstPayment := schedule[0]
	payLoanKey := "k-fin-loan-pay-1"
	paidInst, err := agentStore.PayLoanInstallment(auditCtx(store.ChangeSourceMCP, "pay_loan_installment", payLoanKey), userID, loan.ID, firstPayment.ID, store.PayLoanPaymentInput{
		Date: "2026-08-15",
	})
	if err != nil {
		t.Fatalf("PayLoanInstallment: %v", err)
	}
	// Idempotent retry (even with empty paymentID simulating defaulted next-pending shift) returns same payment.
	paidReplay, err := agentStore.PayLoanInstallment(auditCtx(store.ChangeSourceMCP, "pay_loan_installment", payLoanKey), userID, loan.ID, "", store.PayLoanPaymentInput{
		Date: "2026-08-15",
	})
	if err != nil || paidReplay.ID != paidInst.ID {
		t.Fatalf("PayLoanInstallment replay = %+v (%v), want id=%s", paidReplay, err, paidInst.ID)
	}
	// Extra payment -> logged -> undo extra -> undo installment.
	extraKey := "k-fin-loan-extra-1"
	extraPay, _, err := agentStore.AddLoanExtraPayment(auditCtx(store.ChangeSourceMCP, "add_loan_extra_payment", extraKey), userID, loan.ID, store.ExtraLoanPaymentInput{
		AmountCents: 200_000, Date: "2026-08-20", IdempotencyKey: &extraKey,
	})
	if err != nil {
		t.Fatalf("AddLoanExtraPayment: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 2)
	if len(logs) < 2 || logs[0].EntityID != extraPay.ID || logs[1].EntityID != paidInst.ID {
		t.Fatalf("unexpected loan change logs: %+v", logs)
	}
	// Undoing installment before extra must fail (only latest loan payment can be undone).
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-loan-oob"), userID, logs[1].ID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("out-of-order loan undo err = %v, want ErrChangeNotReversible", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-loan-extra"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo extra loan payment: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-loan-inst"), userID, logs[1].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo loan installment: %v", err)
	}
	// Retry after undo must return ErrIdempotencyReplayDeleted.
	if _, err := agentStore.PayLoanInstallment(auditCtx(store.ChangeSourceMCP, "pay_loan_installment", payLoanKey), userID, loan.ID, firstPayment.ID, store.PayLoanPaymentInput{
		Date: "2026-08-15",
	}); !errors.Is(err, store.ErrIdempotencyReplayDeleted) {
		t.Fatalf("replay undone loan pay err = %v, want ErrIdempotencyReplayDeleted", err)
	}

	// --- 6. Categories: create_category + idempotency + update_category + undo (unused vs referenced by rule) ---
	catKey := "k-fin-cat-create"
	cat, err := agentStore.CreateCategory(auditCtx(store.ChangeSourceMCP, "create_category", catKey), userID, store.CategoryInput{
		Name: "Mascotas", Kind: "expense", Color: "orange", Icon: "PawPrint", SortOrder: 1,
	})
	if err != nil {
		t.Fatalf("CreateCategory: %v", err)
	}
	catReplay, err := agentStore.CreateCategory(auditCtx(store.ChangeSourceMCP, "create_category", catKey), userID, store.CategoryInput{
		Name: "Mascotas", Kind: "expense", Color: "orange", Icon: "PawPrint", SortOrder: 1,
	})
	if err != nil || catReplay.ID != cat.ID {
		t.Fatalf("CreateCategory replay = %+v (%v), want id=%s", catReplay, err, cat.ID)
	}
	catNewName := "Veterinario"
	if _, err := agentStore.UpdateCategory(auditCtx(store.ChangeSourceMCP, "update_category", "k-fin-cat-upd"), userID, cat.ID, store.CategoryPatch{
		Name: &catNewName,
	}); err != nil {
		t.Fatalf("UpdateCategory: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 2)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-cat-upd"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo update_category: %v", err)
	}
	// Create a second category linked to a rule -> undo create_category must refuse with ErrChangeNotReversible.
	linkedCat, err := agentStore.CreateCategory(auditCtx(store.ChangeSourceMCP, "create_category", "k-fin-cat-linked"), userID, store.CategoryInput{
		Name: "Con Regla", Kind: "expense", Color: "blue", Icon: "Tag", SortOrder: 2,
	})
	if err != nil {
		t.Fatalf("CreateCategory linked: %v", err)
	}
	if _, err := rulesRepo.Create(ctx, userID, store.RuleInput{
		Field: "description", Operator: "contains", Value: "vet", CategoryID: linkedCat.ID, IsActive: true,
	}); err != nil {
		t.Fatalf("create rule: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-cat-linked"), userID, logs[0].ID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeNotReversible) {
		t.Fatalf("undo linked create_category err = %v, want ErrChangeNotReversible", err)
	}

	// Unused category creation CAN be undone (deleted).
	unusedCat, err := agentStore.CreateCategory(auditCtx(store.ChangeSourceMCP, "create_category", "k-fin-cat-unused"), userID, store.CategoryInput{
		Name: "Borrable", Kind: "expense", Color: "gray", Icon: "Tag", SortOrder: 3,
	})
	if err != nil {
		t.Fatalf("CreateCategory unused: %v", err)
	}
	logs, _ = agentStore.ListChangeLogs(ctx, userID, 1)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-fin-undo-cat-unused"), userID, logs[0].ID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo unused create_category: %v", err)
	}
	cats, _ := agentStore.ListCategories(ctx, userID)
	for _, c := range cats {
		if c.ID == unusedCat.ID {
			t.Fatalf("unused category %s still exists after undo", unusedCat.ID)
		}
	}
}

func TestFinanceToolsMCPGrants(t *testing.T) {
	_, _ = setupPool(t, "public.agent_change_log")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	var exists bool
	if err := admin.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'budg_mcp')`).Scan(&exists); err != nil {
		t.Fatalf("check budg_mcp role: %v", err)
	}
	if !exists {
		t.Skip("budg_mcp role not present; migration 00025 not applied")
	}

	checks := []struct {
		table string
		priv  string
		want  bool
	}{
		{"public.credit_card_statements", "SELECT", true},
		{"public.credit_card_statements", "INSERT", false},
		{"public.credit_card_statements", "UPDATE", false},
		{"public.credit_card_statements", "DELETE", false},
		{"public.loans", "SELECT", true},
		{"public.loans", "UPDATE", true},
		{"public.loans", "INSERT", false},
		{"public.loans", "DELETE", false},
		{"public.loan_payments", "SELECT", true},
		{"public.loan_payments", "INSERT", true},
		{"public.loan_payments", "UPDATE", true},
		{"public.loan_payments", "DELETE", true},
		{"public.accounts", "SELECT", true},
		{"public.accounts", "INSERT", true},
		{"public.accounts", "UPDATE", true},
		{"public.accounts", "DELETE", true},
		{"public.categories", "SELECT", true},
		{"public.categories", "INSERT", true},
		{"public.categories", "UPDATE", true},
		{"public.categories", "DELETE", true},
		{"public.rules", "SELECT", true},
		{"public.rules", "INSERT", false},
		{"public.rules", "UPDATE", false},
		{"public.rules", "DELETE", false},
	}
	for _, c := range checks {
		var got bool
		if err := admin.QueryRow(ctx, `SELECT has_table_privilege('budg_mcp', $1, $2)`, c.table, c.priv).Scan(&got); err != nil {
			t.Fatalf("has_table_privilege(%s, %s): %v", c.table, c.priv, err)
		}
		if got != c.want {
			t.Errorf("budg_mcp %s on %s = %t, want %t", c.priv, c.table, got, c.want)
		}
	}
}

func TestUndoAccountLegacySnapshotsWithoutColor(t *testing.T) {
	agentStore, accountsRepo, _, _, userID := setupChangeLogTest(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	admin := newAdminPool(t, ctx)
	defer admin.Close()

	stripColor := func(logID string) {
		t.Helper()
		if _, err := admin.Exec(ctx, `
			UPDATE public.agent_change_log
			SET before = CASE WHEN before IS NOT NULL THEN before - 'color' ELSE NULL END,
			    after  = CASE WHEN after  IS NOT NULL THEN after  - 'color' ELSE NULL END
			WHERE user_id = $1 AND id = $2
		`, userID, logID); err != nil {
			t.Fatalf("strip color from change log %s: %v", logID, err)
		}
	}

	latestLogID := func() string {
		t.Helper()
		logs, err := agentStore.ListChangeLogs(ctx, userID, 1)
		if err != nil || len(logs) == 0 {
			t.Fatalf("ListChangeLogs = (%+v, %v), want at least 1 entry", logs, err)
		}
		return logs[0].ID
	}

	// 1. Legacy create_account snapshot without color -> undo deletes account.
	unusedBal := int64(10_000)
	unusedAcc, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", "k-legacy-create-ok"), userID, store.AccountInput{
		Name: "Legacy Create", Type: "debit", Institution: "BBVA", Last4: "1111", Currency: "MXN",
		BalanceCents: &unusedBal, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount unused: %v", err)
	}
	createLogID := latestLogID()
	stripColor(createLogID)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-legacy-undo-create-ok"), userID, createLogID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo legacy create_account: %v", err)
	}
	accs, err := accountsRepo.List(ctx, userID)
	if err != nil {
		t.Fatalf("list accounts after undo create: %v", err)
	}
	for _, a := range accs {
		if a.ID == unusedAcc.ID {
			t.Fatalf("account %s still exists after undoing legacy create_account", unusedAcc.ID)
		}
	}

	// 2. Legacy update_account snapshot without color -> undo restores before.
	openBal := int64(100_000)
	acc, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", "k-legacy-base"), userID, store.AccountInput{
		Name: "Nómina", Type: "debit", Institution: "BBVA", Last4: "2222", Currency: "MXN",
		BalanceCents: &openBal, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount base: %v", err)
	}
	renamed := "Nómina Editada"
	if _, err := agentStore.UpdateAccount(auditCtx(store.ChangeSourceMCP, "update_account", "k-legacy-upd-ok"), userID, acc.ID, store.AccountPatch{
		Name: &renamed,
	}); err != nil {
		t.Fatalf("UpdateAccount: %v", err)
	}
	updLogID := latestLogID()
	stripColor(updLogID)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-legacy-undo-upd-ok"), userID, updLogID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo legacy update_account: %v", err)
	}
	accs, err = accountsRepo.List(ctx, userID)
	if err != nil {
		t.Fatalf("list accounts after undo update: %v", err)
	}
	var restored *store.Account
	for i := range accs {
		if accs[i].ID == acc.ID {
			restored = &accs[i]
		}
	}
	if restored == nil || restored.Name != "Nómina" || restored.Color != nil {
		t.Fatalf("account after legacy update undo = %+v, want Name=Nómina Color=nil", restored)
	}

	// 3. Legacy reconcile_account_balance snapshot without color -> undo restores balance.
	if _, err := agentStore.ReconcileAccountBalance(auditCtx(store.ChangeSourceMCP, "reconcile_account_balance", "k-legacy-rec-ok"), userID, acc.ID, 125_000); err != nil {
		t.Fatalf("ReconcileAccountBalance: %v", err)
	}
	recLogID := latestLogID()
	stripColor(recLogID)
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-legacy-undo-rec-ok"), userID, recLogID, store.DefaultChangeUndoWindow); err != nil {
		t.Fatalf("undo legacy reconcile_account_balance: %v", err)
	}
	accs, err = accountsRepo.List(ctx, userID)
	if err != nil {
		t.Fatalf("list accounts after undo reconcile: %v", err)
	}
	restored = nil
	for i := range accs {
		if accs[i].ID == acc.ID {
			restored = &accs[i]
		}
	}
	if restored == nil || restored.BalanceCents == nil || *restored.BalanceCents != openBal {
		t.Fatalf("account after legacy reconcile undo = %+v, want balance=%d", restored, openBal)
	}

	// 4a. Legacy create_account snapshot vs non-null color added later -> ErrChangeStateChanged.
	colorAcc, err := agentStore.CreateAccount(auditCtx(store.ChangeSourceMCP, "create_account", "k-legacy-create-color-diff"), userID, store.AccountInput{
		Name: "Con Color", Type: "debit", Institution: "Nu", Last4: "3333", Currency: "MXN",
		BalanceCents: &unusedBal, TrackBalance: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount colorAcc: %v", err)
	}
	createColorLogID := latestLogID()
	stripColor(createColorLogID)
	navy := "navy"
	if _, err := accountsRepo.Update(ctx, userID, colorAcc.ID, store.AccountPatch{
		Color: store.Field[string]{Set: true, Value: &navy},
	}); err != nil {
		t.Fatalf("set color on colorAcc: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-legacy-undo-create-color-diff"), userID, createColorLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeStateChanged) {
		t.Fatalf("undo legacy create_account after setting color err = %v, want ErrChangeStateChanged", err)
	}

	// 4b. Legacy update_account snapshot vs non-null color added later -> ErrChangeStateChanged.
	renamed2 := "Nómina Dos"
	if _, err := agentStore.UpdateAccount(auditCtx(store.ChangeSourceMCP, "update_account", "k-legacy-upd-color-diff"), userID, acc.ID, store.AccountPatch{
		Name: &renamed2,
	}); err != nil {
		t.Fatalf("UpdateAccount acc: %v", err)
	}
	updColorLogID := latestLogID()
	stripColor(updColorLogID)
	if _, err := accountsRepo.Update(ctx, userID, acc.ID, store.AccountPatch{
		Color: store.Field[string]{Set: true, Value: &navy},
	}); err != nil {
		t.Fatalf("set color on acc: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-legacy-undo-upd-color-diff"), userID, updColorLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeStateChanged) {
		t.Fatalf("undo legacy update_account after setting color err = %v, want ErrChangeStateChanged", err)
	}

	// 4c. Non-null color changed to a different non-null color -> ErrChangeStateChanged.
	forest := "forest"
	if _, err := agentStore.UpdateAccount(auditCtx(store.ChangeSourceMCP, "update_account", "k-color-forest"), userID, acc.ID, store.AccountPatch{
		Color: store.Field[string]{Set: true, Value: &forest},
	}); err != nil {
		t.Fatalf("UpdateAccount color=forest: %v", err)
	}
	forestLogID := latestLogID()
	wine := "wine"
	if _, err := accountsRepo.Update(ctx, userID, acc.ID, store.AccountPatch{
		Color: store.Field[string]{Set: true, Value: &wine},
	}); err != nil {
		t.Fatalf("UpdateAccount color=wine directly: %v", err)
	}
	if _, err := agentStore.UndoChange(auditCtx(store.ChangeSourceMCP, "undo_change", "k-undo-color-forest"), userID, forestLogID, store.DefaultChangeUndoWindow); !errors.Is(err, store.ErrChangeStateChanged) {
		t.Fatalf("undo update_account after color changed forest->wine err = %v, want ErrChangeStateChanged", err)
	}
}
