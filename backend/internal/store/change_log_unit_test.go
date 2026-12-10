package store

import (
	"context"
	"encoding/json"
	"testing"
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

func TestRecurringOccurrencesFromDates(t *testing.T) {
	occ, err := recurringOccurrencesFromDates("2026-01-31", "2026-04-30", "monthly")
	if err != nil || occ != 3 {
		t.Fatalf("monthly occ = %d, err = %v, want 3", occ, err)
	}
	occ, err = recurringOccurrencesFromDates("2024-02-29", "2027-02-28", "yearly")
	if err != nil || occ != 3 {
		t.Fatalf("yearly occ = %d, err = %v, want 3", occ, err)
	}
}
