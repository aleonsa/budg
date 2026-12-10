package store_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/aleonsa/budg/backend/internal/store"
)

func TestRecurringMaterializationAppliesBalanceExactlyOnce(t *testing.T) {
	pool, userID := setupPool(t, "public.recurring_transactions")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	balance := int64(10000)
	account, err := store.NewAccountRepository(pool).Create(ctx, userID, store.AccountInput{
		Name: "Recurring Account", Type: "debit", Institution: "Bank", Last4: "3001",
		Currency: "MXN", BalanceCents: &balance,
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	if _, err := store.NewAccountRepository(pool).EnableBalanceTracking(ctx, userID, account.ID, balance); err != nil {
		t.Fatalf("enable balance tracking: %v", err)
	}
	now := time.Date(2026, 8, 14, 18, 0, 0, 0, time.UTC)
	repository := store.NewRecurringTransactionRepository(pool).WithNow(func() time.Time { return now })
	today := "2026-08-14"
	idempotencyKey := "recurring-create-test"
	createdRecurring, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Historical recurring test", Amount: 100,
		Frequency: "monthly", StartDate: today, IdempotencyKey: &idempotencyKey,
	})
	if err != nil {
		t.Fatalf("create recurring transaction: %v", err)
	}
	replayed, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Historical recurring test", Amount: 100,
		Frequency: "monthly", StartDate: today, IdempotencyKey: &idempotencyKey,
	})
	if err != nil || replayed.ID != createdRecurring.ID {
		t.Fatalf("idempotent replay = %+v, %v; want id %s", replayed, err, createdRecurring.ID)
	}
	_, err = repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Different", Amount: 100,
		Frequency: "monthly", StartDate: today, IdempotencyKey: &idempotencyKey,
	})
	if !errors.Is(err, store.ErrIdempotencyConflict) {
		t.Fatalf("conflicting replay error = %v, want ErrIdempotencyConflict", err)
	}
	createdCounts := make(chan int, 2)
	errorsChannel := make(chan error, 2)
	var wait sync.WaitGroup
	for i := 0; i < 2; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			created, err := repository.Process(ctx, userID)
			createdCounts <- created
			errorsChannel <- err
		}()
	}
	wait.Wait()
	close(createdCounts)
	close(errorsChannel)
	totalCreated := 0
	for err := range errorsChannel {
		if err != nil {
			t.Fatalf("process recurring transaction: %v", err)
		}
	}
	for created := range createdCounts {
		totalCreated += created
	}
	if totalCreated != 1 {
		t.Fatalf("total created = %d, want 1", totalCreated)
	}

	var transactionID string
	var affectsBalance bool
	if err := admin.QueryRow(ctx, `
		SELECT id, affects_balance
		FROM public.transactions
		WHERE user_id = $1 AND account_id = $2 AND description = 'Historical recurring test'
	`, userID, account.ID).Scan(&transactionID, &affectsBalance); err != nil {
		t.Fatalf("query materialized transaction: %v", err)
	}
	if !affectsBalance {
		t.Fatal("recurring transaction affects_balance = false, want true")
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", 9900)
	assertTransactionLedger(t, ctx, admin, transactionID, map[string]int64{account.ID: -100})
}

func TestRecurringUpdateRealignsFutureScheduleAndDeleteKeepsHistory(t *testing.T) {
	pool, userID := setupPool(t, "public.recurring_transactions")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	account, err := store.NewAccountRepository(pool).Create(ctx, userID, store.AccountInput{
		Name: "Recurring CRUD Account", Type: "debit", Institution: "Bank", Last4: "3002", Currency: "MXN",
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	now := time.Date(2026, 8, 14, 18, 0, 0, 0, time.UTC)
	repository := store.NewRecurringTransactionRepository(pool).WithNow(func() time.Time { return now })
	today := time.Date(2026, 8, 14, 0, 0, 0, 0, time.UTC)
	created, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Original subscription", Amount: 100,
		Frequency: "monthly", StartDate: today.Format("2006-01-02"),
	})
	if err != nil {
		t.Fatalf("create recurring transaction: %v", err)
	}
	active := true
	updated, err := repository.Update(ctx, userID, created.ID, store.RecurringTransactionUpdateInput{
		AccountID: account.ID, Description: "Updated subscription", Amount: 250,
		Frequency: "yearly", StartDate: today.AddDate(-1, 0, 0).Format("2006-01-02"), IsActive: &active,
	})
	if err != nil {
		t.Fatalf("update recurring transaction: %v", err)
	}
	nextDate, err := time.Parse("2006-01-02", updated.NextDate)
	if err != nil || !nextDate.After(today) {
		t.Fatalf("realigned next date = %q, %v; want future date", updated.NextDate, err)
	}
	if count, err := repository.Process(ctx, userID); err != nil || count != 0 {
		t.Fatalf("process after update = %d, %v; want 0, nil", count, err)
	}
	var historicalAmount int64
	if err := admin.QueryRow(ctx, `
		SELECT amount FROM public.transactions
		WHERE user_id = $1 AND description = 'Original subscription'
	`, userID).Scan(&historicalAmount); err != nil {
		t.Fatalf("query historical transaction: %v", err)
	}
	if historicalAmount != 100 {
		t.Fatalf("historical transaction amount = %d, want original amount 100", historicalAmount)
	}

	if err := repository.Delete(ctx, userID, created.ID); err != nil {
		t.Fatalf("delete recurring transaction: %v", err)
	}
	if err := repository.Delete(ctx, userID, created.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("second delete error = %v, want ErrNotFound", err)
	}
	var historicalCount int
	if err := admin.QueryRow(ctx, `
		SELECT count(*) FROM public.transactions
		WHERE user_id = $1 AND description = 'Original subscription'
	`, userID).Scan(&historicalCount); err != nil {
		t.Fatalf("count historical transactions: %v", err)
	}
	if historicalCount != 1 {
		t.Fatalf("historical transaction count = %d, want 1", historicalCount)
	}
}

func TestRecurringUpdateCanSkipOverdueMaterialization(t *testing.T) {
	pool, userID := setupPool(t, "public.recurring_transactions")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	account, err := store.NewAccountRepository(pool).Create(ctx, userID, store.AccountInput{
		Name: "Agent recurring account", Type: "debit", Institution: "Bank", Last4: "3003", Currency: "MXN",
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	now := time.Date(2026, 8, 14, 18, 0, 0, 0, time.UTC)
	repository := store.NewRecurringTransactionRepository(pool).WithNow(func() time.Time { return now })
	today := "2026-08-14"
	created, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Do not materialize", Amount: 100,
		Frequency: "monthly", StartDate: today,
	})
	if err != nil {
		t.Fatalf("create recurring: %v", err)
	}
	active := false
	materialize := false
	if _, err := repository.Update(ctx, userID, created.ID, store.RecurringTransactionUpdateInput{
		AccountID: account.ID, Description: "Do not materialize", Amount: 100,
		Frequency: "monthly", StartDate: today, IsActive: &active, MaterializeOccurrences: &materialize,
	}); err != nil {
		t.Fatalf("pause recurring: %v", err)
	}

	var count int
	if err := admin.QueryRow(ctx, `
		SELECT count(*) FROM public.transactions
		WHERE user_id = $1 AND description = 'Do not materialize'
	`, userID).Scan(&count); err != nil {
		t.Fatalf("count generated transactions: %v", err)
	}
	if count != 0 {
		t.Fatalf("generated transactions = %d, want 0", count)
	}
}

func TestRecurringCreateWithPastStartDateDoesNotBackfillBalance(t *testing.T) {
	pool, userID := setupPool(t, "public.recurring_transactions")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	balance := int64(100000)
	account, err := store.NewAccountRepository(pool).Create(ctx, userID, store.AccountInput{
		Name: "Past Start Account", Type: "debit", Institution: "Bank", Last4: "3004",
		Currency: "MXN", BalanceCents: &balance,
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	if _, err := store.NewAccountRepository(pool).EnableBalanceTracking(ctx, userID, account.ID, balance); err != nil {
		t.Fatalf("enable balance tracking: %v", err)
	}

	now := time.Date(2026, 8, 14, 18, 0, 0, 0, time.UTC) // 12:00 CDMX on 2026-08-14
	repository := store.NewRecurringTransactionRepository(pool).WithNow(func() time.Time { return now })

	// Past startDate whose day of month already passed -> nextDate aligns to next month.
	pastMissed, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Past subscription", Amount: 5000,
		Frequency: "monthly", StartDate: "2026-01-05",
	})
	if err != nil {
		t.Fatalf("create past recurring transaction: %v", err)
	}
	if pastMissed.NextDate != "2026-09-05" {
		t.Fatalf("pastMissed.NextDate = %q, want 2026-09-05", pastMissed.NextDate)
	}
	processed, err := repository.Process(ctx, userID)
	if err != nil || processed != 0 {
		t.Fatalf("process after past create = %d, %v; want 0, nil", processed, err)
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", balance)

	// Past startDate whose occurrence lands on today -> only today materializes, never earlier months.
	pastDueToday, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Due today subscription", Amount: 2000,
		Frequency: "monthly", StartDate: "2026-05-14",
	})
	if err != nil {
		t.Fatalf("create past-due-today recurring transaction: %v", err)
	}
	if pastDueToday.NextDate != "2026-08-14" {
		t.Fatalf("pastDueToday.NextDate = %q, want 2026-08-14", pastDueToday.NextDate)
	}
	processed, err = repository.Process(ctx, userID)
	if err != nil || processed != 1 {
		t.Fatalf("process for past-due-today = %d, %v; want 1, nil", processed, err)
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", balance-2000)

	var txDate string
	var txCount int
	if err := admin.QueryRow(ctx, `
		SELECT count(*), min(date::text)
		FROM public.transactions
		WHERE user_id = $1 AND account_id = $2 AND description = 'Due today subscription'
	`, userID, account.ID).Scan(&txCount, &txDate); err != nil {
		t.Fatalf("query materialized transactions: %v", err)
	}
	if txCount != 1 || txDate != "2026-08-14" {
		t.Fatalf("materialized = (%d, %q), want (1, 2026-08-14)", txCount, txDate)
	}

	// Verify occurrences_generated was persisted so next_date advanced to 2026-09-14 (not 2026-06-14).
	var storedNextDate string
	var storedOccurrences int
	if err := admin.QueryRow(ctx, `
		SELECT next_date::text, occurrences_generated
		FROM public.recurring_transactions
		WHERE user_id = $1 AND id = $2
	`, userID, pastDueToday.ID).Scan(&storedNextDate, &storedOccurrences); err != nil {
		t.Fatalf("query recurring state: %v", err)
	}
	if storedNextDate != "2026-09-14" || storedOccurrences != 4 {
		t.Fatalf("recurring state = (%q, %d), want (2026-09-14, 4)", storedNextDate, storedOccurrences)
	}

	// Advancing clock to 2026-09-05 materializes only the aligned future occurrence.
	now = time.Date(2026, 9, 5, 18, 0, 0, 0, time.UTC)
	processed, err = repository.Process(ctx, userID)
	if err != nil || processed != 1 {
		t.Fatalf("process on 2026-09-05 = %d, %v; want 1, nil", processed, err)
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", balance-2000-5000)
}

func TestRecurringProcessUsesMexicoCityCutoff(t *testing.T) {
	pool, userID := setupPool(t, "public.recurring_transactions")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	admin := newAdminPool(t, ctx)
	defer admin.Close()

	balance := int64(50000)
	account, err := store.NewAccountRepository(pool).Create(ctx, userID, store.AccountInput{
		Name: "CDMX Cutoff Account", Type: "debit", Institution: "Bank", Last4: "3005",
		Currency: "MXN", BalanceCents: &balance,
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	if _, err := store.NewAccountRepository(pool).EnableBalanceTracking(ctx, userID, account.ID, balance); err != nil {
		t.Fatalf("enable balance tracking: %v", err)
	}

	// 19:00 CDMX on 2026-08-14 is already 2026-08-15 01:00 UTC.
	now := time.Date(2026, 8, 15, 1, 0, 0, 0, time.UTC)
	repository := store.NewRecurringTransactionRepository(pool).WithNow(func() time.Time { return now })

	scheduledTomorrow, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "Tomorrow charge", Amount: 1000,
		Frequency: "monthly", StartDate: "2026-08-15",
	})
	if err != nil {
		t.Fatalf("create tomorrow recurring: %v", err)
	}
	if scheduledTomorrow.NextDate != "2026-08-15" {
		t.Fatalf("scheduledTomorrow.NextDate = %q, want 2026-08-15", scheduledTomorrow.NextDate)
	}

	// A past template on the 14th created at 19:00 CDMX on Aug 14 aligns to Aug 14 (still today in CDMX).
	pastSameDayCDMX, err := repository.Create(ctx, userID, store.RecurringTransactionInput{
		AccountID: account.ID, Description: "CDMX same day", Amount: 500,
		Frequency: "monthly", StartDate: "2026-07-14",
	})
	if err != nil {
		t.Fatalf("create CDMX same day recurring: %v", err)
	}
	if pastSameDayCDMX.NextDate != "2026-08-14" {
		t.Fatalf("pastSameDayCDMX.NextDate = %q, want 2026-08-14", pastSameDayCDMX.NextDate)
	}

	// At 19:00 CDMX (01:00 UTC next day), only the Aug 14 occurrence fires; Aug 15 does not.
	processed, err := repository.Process(ctx, userID)
	if err != nil || processed != 1 {
		t.Fatalf("process at 19:00 CDMX = %d, %v; want 1, nil", processed, err)
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", balance-500)

	// Still Aug 14 at 23:59:59 CDMX (05:59:59 UTC): Aug 15 still must not fire.
	now = time.Date(2026, 8, 15, 5, 59, 59, 0, time.UTC)
	processed, err = repository.Process(ctx, userID)
	if err != nil || processed != 0 {
		t.Fatalf("process at 23:59:59 CDMX = %d, %v; want 0, nil", processed, err)
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", balance-500)

	// At 00:00:00 CDMX on Aug 15 (06:00:00 UTC): Aug 15 fires once.
	now = time.Date(2026, 8, 15, 6, 0, 0, 0, time.UTC)
	processed, err = repository.Process(ctx, userID)
	if err != nil || processed != 1 {
		t.Fatalf("process at 00:00:00 CDMX = %d, %v; want 1, nil", processed, err)
	}
	assertAccountAmount(t, ctx, admin, account.ID, "balance_cents", balance-500-1000)

	var chargeDate string
	if err := admin.QueryRow(ctx, `
		SELECT date::text
		FROM public.transactions
		WHERE user_id = $1 AND account_id = $2 AND description = 'Tomorrow charge'
	`, userID, account.ID).Scan(&chargeDate); err != nil {
		t.Fatalf("query tomorrow charge: %v", err)
	}
	if chargeDate != "2026-08-15" {
		t.Fatalf("tomorrow charge date = %q, want 2026-08-15", chargeDate)
	}
}
