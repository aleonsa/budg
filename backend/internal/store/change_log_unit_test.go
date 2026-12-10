package store

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestChangeAuditContextHelpers(t *testing.T) {
	ctx := context.Background()
	if _, ok := ChangeAuditFromContext(ctx); ok {
		t.Fatal("plain context must not carry change audit metadata")
	}
	if got := ChangeSourceFromContext(ctx); got != "" {
		t.Fatalf("source = %q, want empty", got)
	}

	// Fallback source when WithChangeAudit is called without WithChangeSource.
	ctxDefault := WithChangeAudit(ctx, "create_budget", "key-1")
	meta, ok := ChangeAuditFromContext(ctxDefault)
	if !ok || meta.Source != ChangeSourceAppAgent || meta.Tool != "create_budget" || meta.IdempotencyKey != "key-1" {
		t.Fatalf("unexpected default audit meta: ok=%v meta=%+v", ok, meta)
	}

	// Explicit MCP source is preserved.
	ctxMCP := WithChangeAudit(WithChangeSource(ctx, ChangeSourceMCP), "delete_transaction", "key-2")
	meta, ok = ChangeAuditFromContext(ctxMCP)
	if !ok || meta.Source != ChangeSourceMCP || meta.Tool != "delete_transaction" || meta.IdempotencyKey != "key-2" {
		t.Fatalf("unexpected mcp audit meta: ok=%v meta=%+v", ok, meta)
	}
}

func TestSnapshotMatchesJSON(t *testing.T) {
	tx := Transaction{
		ID:             "tx-1",
		AccountID:      "acc-1",
		Type:           "expense",
		Amount:         9_007_199_254_740_993, // > 2^53 to verify UseNumber precision
		Date:           "2026-08-14",
		Description:    "Prueba",
		AffectsBalance: true,
		CreatedAt:      "2026-08-14",
	}
	// Reordered keys and whitespace (simulating Postgres jsonb output).
	reordered := json.RawMessage(`{
		"description": "Prueba",
		"amount": 9007199254740993,
		"id": "tx-1",
		"accountId": "acc-1",
		"type": "expense",
		"categoryId": null,
		"date": "2026-08-14",
		"affectsBalance": true,
		"isReconciled": false,
		"createdAt": "2026-08-14"
	}`)
	match, err := snapshotMatchesJSON(tx, reordered)
	if err != nil {
		t.Fatalf("snapshotMatchesJSON: %v", err)
	}
	if !match {
		t.Fatal("expected snapshots to match")
	}

	tx.Amount = 9_007_199_254_740_992
	match, err = snapshotMatchesJSON(tx, reordered)
	if err != nil {
		t.Fatalf("snapshotMatchesJSON diff: %v", err)
	}
	if match {
		t.Fatal("expected 1-cent difference beyond float64 precision to be detected")
	}
}

func TestMSIPersistedSnapshotIgnoresDerivedProgress(t *testing.T) {
	nextA := "2026-08-01"
	nextB := "2026-09-01"
	atCreate := MSIPurchase{
		ID: "msi-1", AccountID: "acc-1", Description: "Monitor",
		TotalAmount: 600_000, InstallmentAmount: 100_000, InstallmentCount: 6,
		InstallmentsPaid: 0, StartDate: "2026-08-01", NextInstallmentDate: &nextA, Status: "active",
	}
	afterMonth := atCreate
	afterMonth.InstallmentsPaid = 1
	afterMonth.NextInstallmentDate = &nextB
	afterMonth.Status = "active"

	raw, err := json.Marshal(msiSnapshotFromPurchase(atCreate))
	if err != nil {
		t.Fatalf("marshal persisted snapshot: %v", err)
	}
	matches, err := snapshotMatchesJSON(msiSnapshotFromPurchase(afterMonth), raw)
	if err != nil || !matches {
		t.Fatalf("persisted MSI snapshot should still match after derived progress advances: matches=%t err=%v", matches, err)
	}
}

func TestAlignRecreatedRecurringSchedule(t *testing.T) {
	today := time.Date(2026, 8, 20, 0, 0, 0, 0, time.UTC)

	// Past nextDate while deleted: realign to first occurrence >= today.
	past := recurringChangeSnapshot{
		RecurringTransaction: RecurringTransaction{
			StartDate: "2026-01-15",
			NextDate:  "2026-06-15",
			Frequency: "monthly",
		},
		OccurrencesGenerated: 5,
	}
	occ, next, err := alignRecreatedRecurringSchedule(past, today)
	if err != nil {
		t.Fatalf("align past recurring: %v", err)
	}
	if occ != 8 || next != "2026-09-15" {
		t.Fatalf("aligned = (occ=%d, next=%q), want (8, 2026-09-15)", occ, next)
	}

	// Same-day occurrence: includeToday=true keeps today.
	sameDay := recurringChangeSnapshot{
		RecurringTransaction: RecurringTransaction{
			StartDate: "2026-01-20",
			NextDate:  "2026-06-20",
			Frequency: "monthly",
		},
		OccurrencesGenerated: 5,
	}
	occ, next, err = alignRecreatedRecurringSchedule(sameDay, today)
	if err != nil || occ != 7 || next != "2026-08-20" {
		t.Fatalf("same-day aligned = (occ=%d, next=%q, err=%v), want (7, 2026-08-20)", occ, next, err)
	}

	// Future nextDate: preserved verbatim with stored OccurrencesGenerated.
	future := recurringChangeSnapshot{
		RecurringTransaction: RecurringTransaction{
			StartDate: "2026-01-15",
			NextDate:  "2026-10-15",
			Frequency: "monthly",
		},
		OccurrencesGenerated: 9,
	}
	occ, next, err = alignRecreatedRecurringSchedule(future, today)
	if err != nil || occ != 9 || next != "2026-10-15" {
		t.Fatalf("future preserved = (occ=%d, next=%q, err=%v), want (9, 2026-10-15)", occ, next, err)
	}
}

func TestTranslateUndoConstraintError(t *testing.T) {
	for _, code := range []string{"23503", "23505"} {
		err := translateUndoConstraintError(&pgconn.PgError{Code: code})
		if !errors.Is(err, ErrChangeNotReversible) {
			t.Fatalf("pg code %s err = %v, want ErrChangeNotReversible", code, err)
		}
	}
	other := &pgconn.PgError{Code: "40001"}
	if got := translateUndoConstraintError(other); got != other {
		t.Fatalf("unexpected translation for code 40001: %v", got)
	}
}
