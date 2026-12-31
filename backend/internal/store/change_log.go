package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	ChangeSourceMCP      = "mcp"
	ChangeSourceAppAgent = "app_agent"

	ChangeEntityTransaction          = "transaction"
	ChangeEntityBudget               = "budget"
	ChangeEntitySavingsGoal          = "savings_goal"
	ChangeEntityRecurringTransaction = "recurring_transaction"
	ChangeEntityMSIPurchase          = "msi_purchase"
	ChangeEntityYieldReconciliation  = "yield_reconciliation"
	ChangeEntityLoanPayment          = "loan_payment"
	ChangeEntityAccount              = "account"
	ChangeEntityCategory             = "category"

	// DefaultChangeUndoWindow is the maximum age of a logged change that can be
	// reversed via Undo.
	DefaultChangeUndoWindow = 30 * 24 * time.Hour

	defaultChangeLogLimit = 10
	maxChangeLogLimit     = 50
)

var (
	ErrChangeAlreadyUndone = errors.New("change has already been undone")
	ErrChangeExpired       = errors.New("change is outside the undo window")
	ErrChangeStateChanged  = errors.New("resource state has changed since this entry was recorded")
	ErrChangeNotReversible = errors.New("change cannot be safely reversed")
)

// ChangeAuditMeta carries the audit metadata attached by a confirmed agent
// tool call so the store can record the change log row inside the same
// database transaction as the write.
type ChangeAuditMeta struct {
	Source         string
	Tool           string
	IdempotencyKey string
}

type (
	changeSourceContextKey struct{}
	changeAuditContextKey  struct{}
)

// WithChangeSource tags ctx with the agent origin ("mcp" or "app_agent").
func WithChangeSource(ctx context.Context, source string) context.Context {
	if source == "" {
		return ctx
	}
	return context.WithValue(ctx, changeSourceContextKey{}, source)
}

// ChangeSourceFromContext returns the origin attached by WithChangeSource, or "".
func ChangeSourceFromContext(ctx context.Context) string {
	source, _ := ctx.Value(changeSourceContextKey{}).(string)
	return source
}

// WithChangeAudit attaches audit metadata for a mutating agent tool call.
// Calls without WithChangeAudit (such as direct HTTP API requests) are not
// recorded in agent_change_log.
func WithChangeAudit(ctx context.Context, tool, idempotencyKey string) context.Context {
	source := ChangeSourceFromContext(ctx)
	if source != ChangeSourceMCP && source != ChangeSourceAppAgent {
		source = ChangeSourceAppAgent
	}
	return context.WithValue(ctx, changeAuditContextKey{}, ChangeAuditMeta{
		Source:         source,
		Tool:           tool,
		IdempotencyKey: idempotencyKey,
	})
}

// ChangeAuditFromContext returns the audit metadata attached by
// WithChangeAudit, if any.
func ChangeAuditFromContext(ctx context.Context) (ChangeAuditMeta, bool) {
	meta, ok := ctx.Value(changeAuditContextKey{}).(ChangeAuditMeta)
	if !ok || strings.TrimSpace(meta.Tool) == "" {
		return ChangeAuditMeta{}, false
	}
	return meta, true
}

// AgentChangeLog mirrors one row in public.agent_change_log.
type AgentChangeLog struct {
	ID             string          `json:"id"`
	UserID         string          `json:"-"`
	CreatedAt      time.Time       `json:"createdAt"`
	Source         string          `json:"source"`
	Tool           string          `json:"tool"`
	EntityType     string          `json:"entityType"`
	EntityID       string          `json:"entityId"`
	Before         json.RawMessage `json:"before"`
	After          json.RawMessage `json:"after"`
	IdempotencyKey *string         `json:"-"`
	UndoneAt       *time.Time      `json:"undoneAt"`
	UndoOf         *string         `json:"undoOf"`
}

// UndoChangeResult summarizes a completed undo operation and its log entries.
type UndoChangeResult struct {
	OriginalChange AgentChangeLog `json:"originalChange"`
	UndoChange     AgentChangeLog `json:"undoChange"`
	EntityType     string         `json:"entityType"`
	EntityID       string         `json:"entityId"`
}

type ledgerEffectSnapshot struct {
	AccountID  string `json:"accountId"`
	DeltaCents int64  `json:"deltaCents"`
}

type transactionDeleteSnapshot struct {
	Transaction
	ReversedLedgerEntries []ledgerEffectSnapshot `json:"reversedLedgerEntries"`
}

type recurringChangeSnapshot struct {
	RecurringTransaction
	OccurrencesGenerated int `json:"occurrencesGenerated"`
}

// msiPersistedSnapshot captures only the persisted columns of msi_purchases so
// time-derived progress (installmentsPaid, nextInstallmentDate, status) does
// not falsely invalidate undo once a scheduled installment date passes.
type msiPersistedSnapshot struct {
	ID                string  `json:"id"`
	AccountID         string  `json:"accountId"`
	CategoryID        *string `json:"categoryId"`
	Description       string  `json:"description"`
	Merchant          *string `json:"merchant,omitempty"`
	TotalAmount       int64   `json:"totalAmount"`
	InstallmentAmount int64   `json:"installmentAmount"`
	InstallmentCount  int     `json:"installmentCount"`
	StartDate         string  `json:"startDate"`
}

type msiDeleteSnapshot struct {
	msiPersistedSnapshot
	HadPaidInstallments   bool                   `json:"hadPaidInstallments"`
	HadPurchaseEntry      bool                   `json:"hadPurchaseEntry"`
	ReversedLedgerEntries []ledgerEffectSnapshot `json:"reversedLedgerEntries"`
}

func toLedgerEffectSnapshots(entries []balanceEntry) []ledgerEffectSnapshot {
	out := make([]ledgerEffectSnapshot, 0, len(entries))
	for _, entry := range entries {
		out = append(out, ledgerEffectSnapshot{
			AccountID:  entry.accountID,
			DeltaCents: entry.delta,
		})
	}
	return out
}

func newTransactionDeleteSnapshot(tx Transaction, reversedEntries []balanceEntry) transactionDeleteSnapshot {
	return transactionDeleteSnapshot{
		Transaction:           tx,
		ReversedLedgerEntries: toLedgerEffectSnapshots(reversedEntries),
	}
}

func msiSnapshotFromPurchase(m MSIPurchase) msiPersistedSnapshot {
	return msiPersistedSnapshot{
		ID:                m.ID,
		AccountID:         m.AccountID,
		CategoryID:        m.CategoryID,
		Description:       m.Description,
		Merchant:          m.Merchant,
		TotalAmount:       m.TotalAmount,
		InstallmentAmount: m.InstallmentAmount,
		InstallmentCount:  m.InstallmentCount,
		StartDate:         m.StartDate,
	}
}

func newMSIDeleteSnapshot(m MSIPurchase, hadPaid, hadPurchaseEntry bool, reversedEntries []balanceEntry) msiDeleteSnapshot {
	return msiDeleteSnapshot{
		msiPersistedSnapshot:  msiSnapshotFromPurchase(m),
		HadPaidInstallments:   hadPaid,
		HadPurchaseEntry:      hadPurchaseEntry,
		ReversedLedgerEntries: toLedgerEffectSnapshots(reversedEntries),
	}
}

const changeLogColumns = `id, user_id, created_at, source, tool, entity_type, entity_id::text,
	before::text, after::text, idempotency_key, undone_at, undo_of::text`

func scanChangeLog(row pgx.Row, entry *AgentChangeLog) error {
	var beforeText, afterText *string
	err := row.Scan(
		&entry.ID, &entry.UserID, &entry.CreatedAt, &entry.Source, &entry.Tool,
		&entry.EntityType, &entry.EntityID, &beforeText, &afterText,
		&entry.IdempotencyKey, &entry.UndoneAt, &entry.UndoOf,
	)
	if err != nil {
		return err
	}
	if beforeText != nil {
		entry.Before = json.RawMessage(*beforeText)
	} else {
		entry.Before = nil
	}
	if afterText != nil {
		entry.After = json.RawMessage(*afterText)
	} else {
		entry.After = nil
	}
	return nil
}

// marshalNullableSnapshot encodes value as a JSON string (never []byte) because
// this package uses pgx's simple protocol, where []byte binds as bytea.
func marshalNullableSnapshot(value any) (any, error) {
	if value == nil {
		return nil, nil
	}
	if raw, ok := value.(json.RawMessage); ok {
		if len(raw) == 0 {
			return nil, nil
		}
		return string(raw), nil
	}
	payload, err := json.Marshal(value)
	if err != nil {
		return nil, fmt.Errorf("marshal change log snapshot: %w", err)
	}
	return string(payload), nil
}

func nullableKey(key string) *string {
	if strings.TrimSpace(key) == "" {
		return nil
	}
	return &key
}

// recordChangeLog inserts an audit row inside tx when ctx carries
// ChangeAuditMeta. Direct HTTP callers never attach ChangeAuditMeta, so this
// is a no-op for them. Any error rolls back the caller's RunScoped transaction.
func recordChangeLog(
	ctx context.Context,
	tx pgx.Tx,
	userID, entityType, entityID string,
	before, after any,
) error {
	meta, ok := ChangeAuditFromContext(ctx)
	if !ok {
		return nil
	}
	beforeJSON, err := marshalNullableSnapshot(before)
	if err != nil {
		return err
	}
	afterJSON, err := marshalNullableSnapshot(after)
	if err != nil {
		return err
	}
	// ON CONFLICT DO NOTHING preserves the original log entry if a confirmed
	// update/delete is retried with the same confirmation token.
	_, err = tx.Exec(ctx, `
		INSERT INTO public.agent_change_log (
			user_id, source, tool, entity_type, entity_id, before, after, idempotency_key
		)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
		ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
	`, userID, meta.Source, meta.Tool, entityType, entityID, beforeJSON, afterJSON, nullableKey(meta.IdempotencyKey))
	if err != nil {
		return fmt.Errorf("record agent change log: %w", err)
	}
	return nil
}

// lookupAuditIdempotency checks whether an audited operation with key was
// already recorded in agent_change_log for userID. Callers that do not have a
// dedicated create_idempotency_receipts resource type (accounts, categories,
// balance reconciliations, loan installment payments) use this to make
// confirmed agent retries idempotent without schema changes.
func lookupAuditIdempotency(
	ctx context.Context,
	tx pgx.Tx,
	userID, key, expectedEntityType string,
) (entityID string, undone bool, found bool, err error) {
	if strings.TrimSpace(key) == "" {
		return "", false, false, nil
	}
	var entityType string
	var undoneAt *time.Time
	err = tx.QueryRow(ctx, `
		SELECT entity_type, entity_id::text, undone_at
		FROM public.agent_change_log
		WHERE user_id = $1 AND idempotency_key = $2
	`, userID, key).Scan(&entityType, &entityID, &undoneAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, false, nil
	}
	if err != nil {
		return "", false, false, err
	}
	if entityType != expectedEntityType {
		return "", false, false, ErrIdempotencyConflict
	}
	return entityID, undoneAt != nil, true, nil
}

// recordChangeLogStrict inserts an audit row and fails with
// ErrIdempotencyConflict if a concurrent transaction already claimed the same
// idempotency_key, rolling back the duplicate write.
func recordChangeLogStrict(
	ctx context.Context,
	tx pgx.Tx,
	userID, entityType, entityID string,
	before, after any,
) error {
	meta, ok := ChangeAuditFromContext(ctx)
	if !ok {
		return nil
	}
	beforeJSON, err := marshalNullableSnapshot(before)
	if err != nil {
		return err
	}
	afterJSON, err := marshalNullableSnapshot(after)
	if err != nil {
		return err
	}
	key := nullableKey(meta.IdempotencyKey)
	if key == nil {
		_, err = tx.Exec(ctx, `
			INSERT INTO public.agent_change_log (
				user_id, source, tool, entity_type, entity_id, before, after, idempotency_key
			)
			VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, NULL)
		`, userID, meta.Source, meta.Tool, entityType, entityID, beforeJSON, afterJSON)
		if err != nil {
			return fmt.Errorf("record agent change log: %w", err)
		}
		return nil
	}
	var insertedID string
	err = tx.QueryRow(ctx, `
		INSERT INTO public.agent_change_log (
			user_id, source, tool, entity_type, entity_id, before, after, idempotency_key
		)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
		ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
		RETURNING id
	`, userID, meta.Source, meta.Tool, entityType, entityID, beforeJSON, afterJSON, key).Scan(&insertedID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrIdempotencyConflict
	}
	if err != nil {
		return fmt.Errorf("record agent change log: %w", err)
	}
	return nil
}

// ChangeLogRepository reads and reverses entries in public.agent_change_log.
type ChangeLogRepository struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

// NewChangeLogRepository builds a ChangeLogRepository bound to pool.
func NewChangeLogRepository(pool *pgxpool.Pool) *ChangeLogRepository {
	return &ChangeLogRepository{pool: pool, now: time.Now}
}

// WithNow overrides the clock used for undo window checks and local Mexico City
// calendar dates.
func (r *ChangeLogRepository) WithNow(now func() time.Time) *ChangeLogRepository {
	if now == nil {
		now = time.Now
	}
	r.now = now
	return r
}

func (r *ChangeLogRepository) currentTime() time.Time {
	if r.now != nil {
		return r.now()
	}
	return time.Now()
}

// List returns the user's most recent agent change log entries, newest first.
func (r *ChangeLogRepository) List(ctx context.Context, userID string, limit int) ([]AgentChangeLog, error) {
	if limit <= 0 {
		limit = defaultChangeLogLimit
	}
	if limit > maxChangeLogLimit {
		limit = maxChangeLogLimit
	}
	out := make([]AgentChangeLog, 0, limit)
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+changeLogColumns+`
			FROM public.agent_change_log
			WHERE user_id = $1
			ORDER BY created_at DESC, id DESC
			LIMIT $2
		`, userID, limit)
		if err != nil {
			return fmt.Errorf("list agent change log: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var entry AgentChangeLog
			if err := scanChangeLog(rows, &entry); err != nil {
				return fmt.Errorf("scan agent change log: %w", err)
			}
			out = append(out, entry)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Get fetches one change log entry owned by userID.
func (r *ChangeLogRepository) Get(ctx context.Context, userID, id string) (AgentChangeLog, error) {
	var entry AgentChangeLog
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		if err := scanChangeLog(tx.QueryRow(ctx, `
			SELECT `+changeLogColumns+`
			FROM public.agent_change_log
			WHERE user_id = $1 AND id = $2
		`, userID, id), &entry); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		return nil
	})
	if err != nil {
		return AgentChangeLog{}, fmt.Errorf("get agent change log: %w", err)
	}
	return entry, nil
}

// Undo atomically validates and reverses one change log entry inside a single
// scoped transaction: it verifies the entry has not already been undone, is not
// itself an undo entry, falls within maxAge, matches the resource's current
// state, applies the inverse operation, marks undone_at on the original entry,
// and inserts the undo's own change log row linked via undo_of.
func (r *ChangeLogRepository) Undo(ctx context.Context, userID, id string, maxAge time.Duration) (UndoChangeResult, error) {
	if maxAge <= 0 {
		maxAge = DefaultChangeUndoWindow
	}
	now := r.currentTime()
	today, asOf := currentLocalDate(func() time.Time { return now })

	meta, hasMeta := ChangeAuditFromContext(ctx)
	source := ChangeSourceFromContext(ctx)
	tool := "undo_change"
	var idempotencyKey *string
	if hasMeta {
		source = meta.Source
		if strings.TrimSpace(meta.Tool) != "" {
			tool = meta.Tool
		}
		idempotencyKey = nullableKey(meta.IdempotencyKey)
	}
	if source != ChangeSourceMCP && source != ChangeSourceAppAgent {
		source = ChangeSourceAppAgent
	}

	var result UndoChangeResult
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		// Replay of an already-completed undo confirmation returns the
		// previously recorded undo entry instead of failing with AlreadyUndone.
		if idempotencyKey != nil {
			var existingUndo AgentChangeLog
			err := scanChangeLog(tx.QueryRow(ctx, `
				SELECT `+changeLogColumns+`
				FROM public.agent_change_log
				WHERE user_id = $1 AND idempotency_key = $2
			`, userID, *idempotencyKey), &existingUndo)
			if err == nil {
				if existingUndo.UndoOf == nil || *existingUndo.UndoOf != id {
					return ErrIdempotencyConflict
				}
				var orig AgentChangeLog
				if err := scanChangeLog(tx.QueryRow(ctx, `
					SELECT `+changeLogColumns+`
					FROM public.agent_change_log
					WHERE user_id = $1 AND id = $2
				`, userID, id), &orig); err != nil {
					return err
				}
				result = UndoChangeResult{
					OriginalChange: orig,
					UndoChange:     existingUndo,
					EntityType:     existingUndo.EntityType,
					EntityID:       existingUndo.EntityID,
				}
				return nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}

		var original AgentChangeLog
		if err := scanChangeLog(tx.QueryRow(ctx, `
			SELECT `+changeLogColumns+`
			FROM public.agent_change_log
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, id), &original); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		if original.UndoOf != nil {
			return fmt.Errorf("%w: undo entries cannot be undone", ErrChangeNotReversible)
		}
		if original.UndoneAt != nil {
			return ErrChangeAlreadyUndone
		}
		if now.Sub(original.CreatedAt) > maxAge {
			return ErrChangeExpired
		}

		var undoBefore, undoAfter any
		var err error
		switch original.EntityType {
		case ChangeEntityTransaction:
			undoBefore, undoAfter, err = undoTransactionChange(ctx, tx, userID, original)
		case ChangeEntityBudget:
			undoBefore, undoAfter, err = undoBudgetChange(ctx, tx, userID, original)
		case ChangeEntitySavingsGoal:
			undoBefore, undoAfter, err = undoSavingsGoalChange(ctx, tx, userID, original)
		case ChangeEntityRecurringTransaction:
			undoBefore, undoAfter, err = undoRecurringTransactionChange(ctx, tx, userID, original, today)
		case ChangeEntityMSIPurchase:
			undoBefore, undoAfter, err = undoMSIPurchaseChange(ctx, tx, userID, original, asOf)
		case ChangeEntityYieldReconciliation:
			undoBefore, undoAfter, err = undoYieldReconciliationChange(ctx, tx, userID, original)
		case ChangeEntityLoanPayment:
			undoBefore, undoAfter, err = undoLoanPaymentChange(ctx, tx, userID, original)
		case ChangeEntityAccount:
			undoBefore, undoAfter, err = undoAccountChange(ctx, tx, userID, original)
		case ChangeEntityCategory:
			undoBefore, undoAfter, err = undoCategoryChange(ctx, tx, userID, original)
		default:
			return ErrChangeNotReversible
		}
		if err != nil {
			return translateUndoConstraintError(err)
		}

		var undoneAt time.Time
		if err := tx.QueryRow(ctx, `
			UPDATE public.agent_change_log
			SET undone_at = now()
			WHERE user_id = $1 AND id = $2 AND undone_at IS NULL
			RETURNING undone_at
		`, userID, original.ID).Scan(&undoneAt); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrChangeAlreadyUndone
			}
			return err
		}
		original.UndoneAt = &undoneAt

		beforeJSON, err := marshalNullableSnapshot(undoBefore)
		if err != nil {
			return err
		}
		afterJSON, err := marshalNullableSnapshot(undoAfter)
		if err != nil {
			return err
		}
		var undoEntry AgentChangeLog
		if err := scanChangeLog(tx.QueryRow(ctx, `
			INSERT INTO public.agent_change_log (
				user_id, source, tool, entity_type, entity_id,
				before, after, idempotency_key, undo_of
			)
			VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)
			RETURNING `+changeLogColumns,
			userID, source, tool, original.EntityType, original.EntityID,
			beforeJSON, afterJSON, idempotencyKey, original.ID,
		), &undoEntry); err != nil {
			return err
		}

		result = UndoChangeResult{
			OriginalChange: original,
			UndoChange:     undoEntry,
			EntityType:     original.EntityType,
			EntityID:       original.EntityID,
		}
		return nil
	})
	if err != nil {
		return UndoChangeResult{}, fmt.Errorf("undo change: %w", err)
	}
	return result, nil
}

func translateUndoConstraintError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23503":
			return fmt.Errorf("%w: referenced resource no longer exists", ErrChangeNotReversible)
		case "23505":
			return fmt.Errorf("%w: recreated resource conflicts with an existing unique record", ErrChangeNotReversible)
		}
	}
	return err
}

// hasTrackingBaselineChangedSince checks whether an account's balance tracking
// baseline was turned off, newly enabled, or reconciled after since. Replaying
// deleted ledger deltas onto a newer baseline would double-count or drift the
// account balance.
func hasTrackingBaselineChangedSince(ctx context.Context, tx pgx.Tx, userID string, account lockedAccount, since time.Time) (bool, error) {
	if !account.trackingEnabled {
		return true, nil
	}
	if account.trackingStartedAt != nil && account.trackingStartedAt.After(since) {
		return true, nil
	}
	var baselineChanged bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM public.account_balance_entries
			WHERE user_id = $1
			  AND account_id = $2
			  AND kind IN ('opening', 'reconciliation')
			  AND created_at > $3
		)
	`, userID, account.id, since).Scan(&baselineChanged); err != nil {
		return false, err
	}
	return baselineChanged, nil
}

func decodeSnapshotValue(raw []byte) (any, error) {
	var val any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&val); err != nil {
		return nil, err
	}
	return val, nil
}

func snapshotMatchesJSON(current any, expected json.RawMessage) (bool, error) {
	actualRaw, err := json.Marshal(current)
	if err != nil {
		return false, err
	}
	actualVal, err := decodeSnapshotValue(actualRaw)
	if err != nil {
		return false, err
	}
	expectedVal, err := decodeSnapshotValue(expected)
	if err != nil {
		return false, err
	}
	return reflect.DeepEqual(actualVal, expectedVal), nil
}

// Pre-00026 account snapshots predate the color column and omit the "color"
// key; treat a missing key as null so those entries remain undoable.
func accountSnapshotMatchesJSON(current Account, expected json.RawMessage) (bool, error) {
	actualRaw, err := json.Marshal(current)
	if err != nil {
		return false, err
	}
	actualVal, err := decodeSnapshotValue(actualRaw)
	if err != nil {
		return false, err
	}
	expectedVal, err := decodeSnapshotValue(expected)
	if err != nil {
		return false, err
	}
	if obj, ok := expectedVal.(map[string]any); ok {
		if _, exists := obj["color"]; !exists {
			obj["color"] = nil
		}
	}
	return reflect.DeepEqual(actualVal, expectedVal), nil
}

func isCreateChange(entry AgentChangeLog) bool {
	return len(entry.Before) == 0 && len(entry.After) > 0
}

func isUpdateChange(entry AgentChangeLog) bool {
	return len(entry.Before) > 0 && len(entry.After) > 0
}

func isDeleteChange(entry AgentChangeLog) bool {
	return len(entry.Before) > 0 && len(entry.After) == 0
}

// --- Transaction undo ---

func undoTransactionChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current Transaction
		if err := scanTransaction(tx.QueryRow(ctx, `
			SELECT `+transactionColumns+`
			FROM public.transactions
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		reversedEntries, err := deleteTransactionTx(ctx, tx, userID, current)
		if err != nil {
			return nil, nil, err
		}
		return newTransactionDeleteSnapshot(current, reversedEntries), nil, nil

	case isUpdateChange(entry):
		var current Transaction
		if err := scanTransaction(tx.QueryRow(ctx, `
			SELECT `+transactionColumns+`
			FROM public.transactions
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target Transaction
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		if err := ensureTransactionMutableTx(ctx, tx, userID, current); err != nil {
			return nil, nil, err
		}
		if target.MSIPurchaseID != nil {
			return nil, nil, ErrChangeNotReversible
		}
		if err := validateTransactionShape(target); err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrChangeNotReversible, err)
		}
		balanceShapeChanged := current.AccountID != target.AccountID ||
			current.Type != target.Type ||
			current.Amount != target.Amount ||
			!equalOptionalString(current.TransferToAccount, target.TransferToAccount) ||
			current.AffectsBalance != target.AffectsBalance ||
			!equalOptionalString(current.CreditCardStatementID, target.CreditCardStatementID)

		var accounts map[string]lockedAccount
		var entries []balanceEntry
		if balanceShapeChanged {
			entries, err = loadTransactionBalanceEntries(ctx, tx, userID, current.ID)
			if err != nil {
				return nil, nil, err
			}
			accountIDs := append(transactionAccountIDs(current), transactionAccountIDs(target)...)
			for _, balEntry := range entries {
				accountIDs = append(accountIDs, balEntry.accountID)
			}
			accounts, err = lockTransactionAccounts(ctx, tx, userID, accountIDs)
			if err != nil {
				if errors.Is(err, ErrNotFound) {
					return nil, nil, fmt.Errorf("%w: account no longer exists", ErrChangeNotReversible)
				}
				return nil, nil, err
			}
			if err := validateTransactionAccounts(target, accounts); err != nil {
				return nil, nil, err
			}
			if err := validateTransactionStatement(ctx, tx, userID, target); err != nil {
				return nil, nil, err
			}
			if err := validateStatementBalanceTracking(target, accounts); err != nil {
				return nil, nil, err
			}
			if err := reverseTransactionBalanceEntries(ctx, tx, userID, entries, accounts); err != nil {
				return nil, nil, err
			}
			if _, err := tx.Exec(ctx, `
				DELETE FROM public.account_balance_entries
				WHERE user_id = $1 AND transaction_id = $2
			`, userID, current.ID); err != nil {
				return nil, nil, err
			}
		}

		var restored Transaction
		if err := scanTransaction(tx.QueryRow(ctx, `
			UPDATE public.transactions SET
				account_id               = $3,
				type                     = $4,
				amount                   = $5,
				category_id              = $6,
				date                     = $7,
				description              = $8,
				merchant                 = $9,
				msi_purchase_id          = $10,
				transfer_to_account_id   = $11,
				credit_card_statement_id = $12,
				is_reconciled            = $13,
				affects_balance          = $14,
				updated_at               = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+transactionColumns,
			userID, current.ID, target.AccountID, target.Type, target.Amount,
			target.CategoryID, target.Date, target.Description, target.Merchant,
			target.MSIPurchaseID, target.TransferToAccount, target.CreditCardStatementID,
			target.IsReconciled, target.AffectsBalance,
		), &restored); err != nil {
			return nil, nil, err
		}
		if balanceShapeChanged {
			if err := applyTransactionEffects(ctx, tx, userID, restored, accounts); err != nil {
				return nil, nil, err
			}
		}
		return current, restored, nil

	case isDeleteChange(entry):
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM public.transactions WHERE user_id = $1 AND id = $2
			)
		`, userID, entry.EntityID).Scan(&exists); err != nil {
			return nil, nil, err
		}
		if exists {
			return nil, nil, ErrChangeStateChanged
		}
		var target transactionDeleteSnapshot
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		if target.MSIPurchaseID != nil {
			return nil, nil, ErrChangeNotReversible
		}
		if err := validateTransactionShape(target.Transaction); err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrChangeNotReversible, err)
		}
		accountIDs := transactionAccountIDs(target.Transaction)
		for _, eff := range target.ReversedLedgerEntries {
			accountIDs = append(accountIDs, eff.AccountID)
		}
		accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, nil, fmt.Errorf("%w: account no longer exists", ErrChangeNotReversible)
			}
			return nil, nil, err
		}
		if err := validateTransactionAccounts(target.Transaction, accounts); err != nil {
			return nil, nil, err
		}
		if err := validateTransactionStatement(ctx, tx, userID, target.Transaction); err != nil {
			return nil, nil, err
		}
		if len(target.ReversedLedgerEntries) > 0 {
			if err := validateStatementBalanceTracking(target.Transaction, accounts); err != nil {
				return nil, nil, err
			}
			for _, eff := range target.ReversedLedgerEntries {
				account, ok := accounts[eff.AccountID]
				if !ok {
					return nil, nil, fmt.Errorf("%w: ledger account no longer exists", ErrChangeNotReversible)
				}
				changed, err := hasTrackingBaselineChangedSince(ctx, tx, userID, account, entry.CreatedAt)
				if err != nil {
					return nil, nil, err
				}
				if changed {
					return nil, nil, fmt.Errorf("%w: account balance tracking baseline changed after delete", ErrChangeNotReversible)
				}
			}
		}

		var recreated Transaction
		if err := scanTransaction(tx.QueryRow(ctx, `
			INSERT INTO public.transactions (
				id, user_id, account_id, type, amount, category_id, date,
				description, merchant, msi_purchase_id, transfer_to_account_id,
				credit_card_statement_id, affects_balance, is_reconciled
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
			RETURNING `+transactionColumns,
			entry.EntityID, userID, target.AccountID, target.Type, target.Amount,
			target.CategoryID, target.Date, target.Description, target.Merchant,
			target.MSIPurchaseID, target.TransferToAccount, target.CreditCardStatementID,
			target.AffectsBalance, target.IsReconciled,
		), &recreated); err != nil {
			return nil, nil, err
		}
		// Replay ONLY the ledger effects that Delete actually reversed; a
		// historical transaction that had no ledger entries stays ledger-free.
		for _, eff := range target.ReversedLedgerEntries {
			account := accounts[eff.AccountID]
			if err := updateMaterializedBalance(ctx, tx, userID, account, eff.DeltaCents); err != nil {
				return nil, nil, err
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO public.account_balance_entries (
					user_id, account_id, transaction_id, kind, delta_cents
				)
				VALUES ($1, $2, $3, 'transaction', $4)
			`, userID, eff.AccountID, recreated.ID, eff.DeltaCents); err != nil {
				return nil, nil, err
			}
		}
		return nil, recreated, nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}

func ensureTransactionMutableTx(ctx context.Context, tx pgx.Tx, userID string, existing Transaction) error {
	if existing.MSIPurchaseID != nil {
		return ErrMSIInstallmentManaged
	}
	if managed, err := transactionHasLoanPayment(ctx, tx, userID, existing.ID); err != nil {
		return err
	} else if managed {
		return ErrLoanPaymentManaged
	}
	if managed, err := transactionHasSavingsAllocation(ctx, tx, userID, existing.ID); err != nil {
		return err
	} else if managed {
		return ErrSavingsTransactionManaged
	}
	if managed, err := transactionHasYieldReconciliation(ctx, tx, userID, existing.ID); err != nil {
		return err
	} else if managed {
		return ErrYieldTransactionManaged
	}
	return nil
}

func deleteTransactionTx(ctx context.Context, tx pgx.Tx, userID string, existing Transaction) ([]balanceEntry, error) {
	if err := ensureTransactionMutableTx(ctx, tx, userID, existing); err != nil {
		return nil, err
	}
	entries, err := loadTransactionBalanceEntries(ctx, tx, userID, existing.ID)
	if err != nil {
		return nil, err
	}
	accountIDs := transactionAccountIDs(existing)
	for _, balEntry := range entries {
		accountIDs = append(accountIDs, balEntry.accountID)
	}
	accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
	if err != nil {
		return nil, err
	}
	if err := reverseTransactionBalanceEntries(ctx, tx, userID, entries, accounts); err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `DELETE FROM public.transactions WHERE user_id = $1 AND id = $2`, userID, existing.ID)
	return entries, err
}

// --- Budget undo ---

func undoBudgetChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current Budget
		if err := scanBudget(tx.QueryRow(ctx, `
			SELECT `+budgetColumns+`
			FROM public.budgets
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.budgets WHERE user_id = $1 AND id = $2`, userID, entry.EntityID); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

	case isUpdateChange(entry):
		var current Budget
		if err := scanBudget(tx.QueryRow(ctx, `
			SELECT `+budgetColumns+`
			FROM public.budgets
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target Budget
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		var restored Budget
		if err := scanBudget(tx.QueryRow(ctx, `
			UPDATE public.budgets SET
				category_id = $3,
				amount      = $4,
				period      = $5,
				start_date  = $6,
				updated_at  = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+budgetColumns,
			userID, entry.EntityID, target.CategoryID, target.Amount, target.Period, target.StartDate,
		), &restored); err != nil {
			return nil, nil, err
		}
		return current, restored, nil

	case isDeleteChange(entry):
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM public.budgets WHERE user_id = $1 AND id = $2
			)
		`, userID, entry.EntityID).Scan(&exists); err != nil {
			return nil, nil, err
		}
		if exists {
			return nil, nil, ErrChangeStateChanged
		}
		var target Budget
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		var recreated Budget
		if err := scanBudget(tx.QueryRow(ctx, `
			INSERT INTO public.budgets (id, user_id, category_id, amount, period, start_date)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING `+budgetColumns,
			entry.EntityID, userID, target.CategoryID, target.Amount, target.Period, target.StartDate,
		), &recreated); err != nil {
			return nil, nil, err
		}
		return nil, recreated, nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}

// --- Savings goal undo ---

func undoSavingsGoalChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current SavingsGoal
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			SELECT `+savingsGoalColumns+`
			FROM public.savings_goals
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.savings_goals WHERE user_id = $1 AND id = $2`, userID, entry.EntityID); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

	case isUpdateChange(entry):
		var current SavingsGoal
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			SELECT `+savingsGoalColumns+`
			FROM public.savings_goals
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target SavingsGoal
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		var restored SavingsGoal
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			UPDATE public.savings_goals SET
				name          = $3,
				target_amount = $4,
				target_date   = $5,
				account_id    = $6,
				is_completed  = current_amount >= $4::bigint,
				sort_order    = $7,
				updated_at    = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+savingsGoalColumns,
			userID, entry.EntityID, target.Name, target.TargetAmount,
			target.TargetDate, target.AccountID, target.SortOrder,
		), &restored); err != nil {
			return nil, nil, err
		}
		return current, restored, nil

	case isDeleteChange(entry):
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM public.savings_goals WHERE user_id = $1 AND id = $2
			)
		`, userID, entry.EntityID).Scan(&exists); err != nil {
			return nil, nil, err
		}
		if exists {
			return nil, nil, ErrChangeStateChanged
		}
		var target SavingsGoal
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		// Deleting a funded goal cascades its savings_goal_allocations rows,
		// which cannot be safely reconstructed from the goal snapshot alone.
		if target.CurrentAmount != 0 {
			return nil, nil, fmt.Errorf("%w: deleted savings goal had allocated funds", ErrChangeNotReversible)
		}
		var recreated SavingsGoal
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			INSERT INTO public.savings_goals (
				id, user_id, name, target_amount, current_amount, target_date,
				account_id, is_completed, sort_order
			)
			VALUES ($1, $2, $3, $4, 0, $5, $6, 0::bigint >= $4::bigint, $7)
			RETURNING `+savingsGoalColumns,
			entry.EntityID, userID, target.Name, target.TargetAmount,
			target.TargetDate, target.AccountID, target.SortOrder,
		), &recreated); err != nil {
			return nil, nil, err
		}
		return nil, recreated, nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}

// --- Recurring transaction undo ---

func alignRecreatedRecurringSchedule(target recurringChangeSnapshot, today time.Time) (int, string, error) {
	next, err := time.Parse(time.DateOnly, target.NextDate)
	if err != nil {
		return 0, "", err
	}
	// If the template's next_date fell behind while deleted, realign to the
	// first occurrence >= today so the next Process does not backfill missed
	// charges (matching PR0's no-backfill rule).
	if next.Before(today) {
		return alignRecurringSchedule(target.StartDate, target.Frequency, today, true)
	}
	return target.OccurrencesGenerated, target.NextDate, nil
}

func undoRecurringTransactionChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog, today time.Time) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current recurringChangeSnapshot
		if err := scanRecurringTransactionSnapshot(tx.QueryRow(ctx, `
			SELECT `+recurringTransactionSnapshotColumns+`
			FROM public.recurring_transactions
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.recurring_transactions WHERE user_id = $1 AND id = $2`, userID, entry.EntityID); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

	case isUpdateChange(entry):
		var current recurringChangeSnapshot
		if err := scanRecurringTransactionSnapshot(tx.QueryRow(ctx, `
			SELECT `+recurringTransactionSnapshotColumns+`
			FROM public.recurring_transactions
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target recurringChangeSnapshot
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		var restored recurringChangeSnapshot
		if err := scanRecurringTransactionSnapshot(tx.QueryRow(ctx, `
			UPDATE public.recurring_transactions SET
				account_id            = $3,
				category_id           = $4,
				description           = $5,
				merchant              = $6,
				amount                = $7,
				frequency             = $8,
				start_date            = $9,
				next_date             = $10,
				is_active             = $11,
				occurrences_generated = $12,
				updated_at            = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+recurringTransactionSnapshotColumns,
			userID, entry.EntityID, target.AccountID, target.CategoryID, target.Description,
			target.Merchant, target.Amount, target.Frequency, target.StartDate,
			target.NextDate, target.IsActive, target.OccurrencesGenerated,
		), &restored); err != nil {
			return nil, nil, err
		}
		return current, restored, nil

	case isDeleteChange(entry):
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM public.recurring_transactions WHERE user_id = $1 AND id = $2
			)
		`, userID, entry.EntityID).Scan(&exists); err != nil {
			return nil, nil, err
		}
		if exists {
			return nil, nil, ErrChangeStateChanged
		}
		var target recurringChangeSnapshot
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		occurrences, nextDate, err := alignRecreatedRecurringSchedule(target, today)
		if err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrChangeNotReversible, err)
		}
		var recreated recurringChangeSnapshot
		if err := scanRecurringTransactionSnapshot(tx.QueryRow(ctx, `
			INSERT INTO public.recurring_transactions (
				id, user_id, account_id, category_id, description, merchant,
				amount, frequency, start_date, next_date, is_active, occurrences_generated
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			RETURNING `+recurringTransactionSnapshotColumns,
			entry.EntityID, userID, target.AccountID, target.CategoryID, target.Description,
			target.Merchant, target.Amount, target.Frequency, target.StartDate,
			nextDate, target.IsActive, occurrences,
		), &recreated); err != nil {
			return nil, nil, err
		}
		return nil, recreated, nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}

// --- MSI purchase undo ---

func undoMSIPurchaseChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog, asOf string) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var locked MSIPurchase
		if err := scanMSIPurchase(tx.QueryRow(ctx, `
			SELECT `+msiPurchaseColumns+`
			FROM public.msi_purchases
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &locked); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		currentSnap := msiSnapshotFromPurchase(locked)
		matches, err := snapshotMatchesJSON(currentSnap, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var derived MSIPurchase
		if err := loadMSIPurchaseWithProgress(ctx, tx, userID, entry.EntityID, asOf, &derived); err != nil {
			return nil, nil, err
		}
		reversedEntries, hadPurchaseEntry, err := deleteMSIPurchaseTx(ctx, tx, userID, entry.EntityID, locked.AccountID)
		if err != nil {
			return nil, nil, err
		}
		return newMSIDeleteSnapshot(locked, derived.InstallmentsPaid > 0, hadPurchaseEntry, reversedEntries), nil, nil

	case isUpdateChange(entry):
		var locked MSIPurchase
		if err := scanMSIPurchase(tx.QueryRow(ctx, `
			SELECT `+msiPurchaseColumns+`
			FROM public.msi_purchases
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &locked); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		currentSnap := msiSnapshotFromPurchase(locked)
		matches, err := snapshotMatchesJSON(currentSnap, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target msiPersistedSnapshot
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		restored, err := updateMSIPurchaseTx(ctx, tx, userID, entry.EntityID, locked, MSIPurchaseInput{
			AccountID:        target.AccountID,
			CategoryID:       target.CategoryID,
			Description:      target.Description,
			Merchant:         target.Merchant,
			TotalAmount:      target.TotalAmount,
			InstallmentCount: target.InstallmentCount,
			StartDate:        target.StartDate,
		}, asOf)
		if err != nil {
			return nil, nil, err
		}
		return currentSnap, msiSnapshotFromPurchase(restored), nil

	case isDeleteChange(entry):
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM public.msi_purchases WHERE user_id = $1 AND id = $2
			)
		`, userID, entry.EntityID).Scan(&exists); err != nil {
			return nil, nil, err
		}
		if exists {
			return nil, nil, ErrChangeStateChanged
		}
		var target msiDeleteSnapshot
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		if target.HadPaidInstallments {
			return nil, nil, fmt.Errorf("%w: deleted MSI purchase already had paid installments", ErrChangeNotReversible)
		}
		accountIDs := []string{target.AccountID}
		for _, eff := range target.ReversedLedgerEntries {
			accountIDs = append(accountIDs, eff.AccountID)
		}
		accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, nil, fmt.Errorf("%w: credit account no longer exists", ErrChangeNotReversible)
			}
			return nil, nil, err
		}
		account := accounts[target.AccountID]
		if account.typeName != "credit" {
			return nil, nil, fmt.Errorf("%w: account is no longer a credit account", ErrChangeNotReversible)
		}
		if target.HadPurchaseEntry {
			changed, err := hasTrackingBaselineChangedSince(ctx, tx, userID, account, entry.CreatedAt)
			if err != nil {
				return nil, nil, err
			}
			if changed {
				return nil, nil, fmt.Errorf("%w: credit account balance tracking baseline changed after delete", ErrChangeNotReversible)
			}
		} else if len(target.ReversedLedgerEntries) > 0 {
			// Legacy per-installment ledger entries cannot be reconstructed by
			// applying a principal entry.
			return nil, nil, fmt.Errorf("%w: deleted legacy MSI purchase had per-installment ledger entries", ErrChangeNotReversible)
		}

		in := MSIPurchaseInput{
			AccountID:        target.AccountID,
			CategoryID:       target.CategoryID,
			Description:      target.Description,
			Merchant:         target.Merchant,
			TotalAmount:      target.TotalAmount,
			InstallmentCount: target.InstallmentCount,
			StartDate:        target.StartDate,
		}
		installmentAmount := in.TotalAmount / int64(in.InstallmentCount)
		var m MSIPurchase
		if err := scanMSIPurchase(tx.QueryRow(ctx, `
			INSERT INTO public.msi_purchases (
				id, user_id, account_id, category_id, description, merchant,
				total_amount, installment_amount, installment_count,
				start_date, next_installment_date
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
			RETURNING `+msiPurchaseColumns,
			entry.EntityID, userID, in.AccountID, in.CategoryID, in.Description, in.Merchant,
			in.TotalAmount, installmentAmount, in.InstallmentCount, in.StartDate,
		), &m); err != nil {
			return nil, nil, err
		}
		// Replay the principal charge ONLY if Delete actually reversed one.
		// Historical pre-tracking MSI purchases stay ledger-free on recreate.
		if target.HadPurchaseEntry {
			if err := applyMSIPurchaseBalance(ctx, tx, userID, m.ID, in.TotalAmount, account); err != nil {
				return nil, nil, err
			}
		}
		if err := insertMSIInstallments(ctx, tx, userID, m.ID, in); err != nil {
			return nil, nil, err
		}
		return nil, msiSnapshotFromPurchase(m), nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}

// --- Yield reconciliation undo ---

func undoYieldReconciliationChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	if !isCreateChange(entry) {
		return nil, nil, fmt.Errorf("%w: yield reconciliation undo cannot be redone automatically", ErrChangeNotReversible)
	}
	current, err := loadYieldReconciliation(ctx, tx, userID, entry.EntityID, true)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return nil, nil, ErrChangeStateChanged
		}
		return nil, nil, err
	}
	matches, err := snapshotMatchesJSON(current, entry.After)
	if err != nil {
		return nil, nil, err
	}
	if !matches {
		return nil, nil, ErrChangeStateChanged
	}
	if _, err := undoYieldReconciliationTx(ctx, tx, userID, current.AccountID, current.ID); err != nil {
		return nil, nil, err
	}
	return current, nil, nil
}

// --- Loan payment undo ---

func undoLoanPaymentChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	if entry.UndoOf != nil || len(entry.After) == 0 {
		return nil, nil, fmt.Errorf("%w: loan payment undo cannot be redone automatically", ErrChangeNotReversible)
	}
	var current LoanPayment
	if err := scanLoanPayment(tx.QueryRow(ctx, `
		SELECT `+loanPaymentColumns+`
		FROM public.loan_payments
		WHERE user_id = $1 AND id = $2
		FOR UPDATE
	`, userID, entry.EntityID), &current); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, ErrChangeStateChanged
		}
		return nil, nil, err
	}
	matches, err := snapshotMatchesJSON(current, entry.After)
	if err != nil {
		return nil, nil, err
	}
	if !matches {
		return nil, nil, ErrChangeStateChanged
	}
	if err := undoLoanPaymentTx(ctx, tx, userID, current.LoanID, current.ID); err != nil {
		if errors.Is(err, ErrLoanInvalid) {
			return nil, nil, fmt.Errorf("%w: only the latest loan payment can be undone", ErrChangeNotReversible)
		}
		return nil, nil, err
	}
	return current, nil, nil
}

// --- Account undo ---

func accountHasLinkedRecords(ctx context.Context, tx pgx.Tx, userID, accountID string) (bool, error) {
	var linked bool
	err := tx.QueryRow(ctx, `
		SELECT
			EXISTS (SELECT 1 FROM public.transactions WHERE user_id = $1 AND (account_id = $2 OR transfer_to_account_id = $2))
			OR EXISTS (SELECT 1 FROM public.credit_card_statements WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.savings_goals WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.savings_goal_allocations WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.msi_purchases WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.recurring_transactions WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.loans WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.account_yield_reconciliations WHERE user_id = $1 AND account_id = $2)
			OR EXISTS (SELECT 1 FROM public.account_balance_entries WHERE user_id = $1 AND account_id = $2 AND kind <> 'opening')
	`, userID, accountID).Scan(&linked)
	return linked, err
}

func undoAccountChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current Account
		if err := scanAccount(tx.QueryRow(ctx, `
			SELECT `+accountColumns+`
			FROM public.accounts
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := accountSnapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		linked, err := accountHasLinkedRecords(ctx, tx, userID, entry.EntityID)
		if err != nil {
			return nil, nil, err
		}
		if linked {
			return nil, nil, fmt.Errorf("%w: account has movements or linked records", ErrChangeNotReversible)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.accounts WHERE user_id = $1 AND id = $2`, userID, entry.EntityID); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

	case isUpdateChange(entry):
		var current Account
		if err := scanAccount(tx.QueryRow(ctx, `
			SELECT `+accountColumns+`
			FROM public.accounts
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := accountSnapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target Account
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}

		if entry.Tool == "reconcile_account_balance" {
			if !current.BalanceTrackingEnabled {
				return nil, nil, ErrChangeStateChanged
			}
			// Reject undo if any subsequent balance ledger entry occurred after
			// this reconciliation, even when opposing movements net to zero.
			var newerLedgerEntry bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1
					FROM public.account_balance_entries
					WHERE user_id = $1 AND account_id = $2 AND created_at > $3
				)
			`, userID, entry.EntityID, entry.CreatedAt).Scan(&newerLedgerEntry); err != nil {
				return nil, nil, err
			}
			if newerLedgerEntry {
				return nil, nil, ErrChangeStateChanged
			}
			var delta int64
			switch current.Type {
			case "debit":
				if current.BalanceCents == nil || target.BalanceCents == nil {
					return nil, nil, ErrChangeNotReversible
				}
				delta = *target.BalanceCents - *current.BalanceCents
				if _, err := tx.Exec(ctx, `
					UPDATE public.accounts
					SET balance_cents = $3, updated_at = now()
					WHERE user_id = $1 AND id = $2
				`, userID, entry.EntityID, *target.BalanceCents); err != nil {
					return nil, nil, err
				}
			case "credit":
				if current.AvailableCreditCents == nil || target.AvailableCreditCents == nil {
					return nil, nil, ErrChangeNotReversible
				}
				delta = *target.AvailableCreditCents - *current.AvailableCreditCents
				if _, err := tx.Exec(ctx, `
					UPDATE public.accounts
					SET available_credit_cents = $3, updated_at = now()
					WHERE user_id = $1 AND id = $2
				`, userID, entry.EntityID, *target.AvailableCreditCents); err != nil {
					return nil, nil, err
				}
			default:
				return nil, nil, ErrChangeNotReversible
			}
			if delta != 0 {
				if _, err := tx.Exec(ctx, `
					INSERT INTO public.account_balance_entries (user_id, account_id, kind, delta_cents)
					VALUES ($1, $2, 'reconciliation', $3)
				`, userID, entry.EntityID, delta); err != nil {
					return nil, nil, err
				}
			}
			var restored Account
			if err := scanAccount(tx.QueryRow(ctx, `
				SELECT `+accountColumns+` FROM public.accounts WHERE user_id = $1 AND id = $2
			`, userID, entry.EntityID), &restored); err != nil {
				return nil, nil, err
			}
			return current, restored, nil
		}

		if target.Currency != current.Currency {
			var hasSavingsAllocations bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM public.savings_goal_allocations
					WHERE user_id = $1 AND account_id = $2
				)
			`, userID, entry.EntityID).Scan(&hasSavingsAllocations); err != nil {
				return nil, nil, err
			}
			if hasSavingsAllocations {
				return nil, nil, ErrSavingsAccountCurrencyManaged
			}
		}
		tiersDBValue, err := yieldTiersDBValue(target.AnnualYieldTiers)
		if err != nil {
			return nil, nil, err
		}
		var restored Account
		if err := scanAccount(tx.QueryRow(ctx, `
			UPDATE public.accounts SET
				name                   = $3,
				institution            = $4,
				last4                  = $5,
				color                  = $6,
				currency               = $7,
				is_active              = $8,
				balance_cents          = $9,
				credit_limit_cents     = $10,
				available_credit_cents = $11,
				statement_cut_day      = $12,
				payment_due_day        = $13,
				annual_yield_bps       = $14,
				annual_yield_tiers     = $15::jsonb,
				updated_at             = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+accountColumns,
			userID, entry.EntityID, target.Name, target.Institution, target.Last4,
			target.Color, target.Currency, target.IsActive, target.BalanceCents,
			target.CreditLimitCents, target.AvailableCreditCents,
			target.StatementCutDay, target.PaymentDueDay,
			target.AnnualYieldBps, tiersDBValue,
		), &restored); err != nil {
			return nil, nil, err
		}
		return current, restored, nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}

// --- Category undo ---

func categoryHasLinkedRecords(ctx context.Context, tx pgx.Tx, userID, categoryID string) (bool, error) {
	var linked bool
	err := tx.QueryRow(ctx, `
		SELECT
			EXISTS (SELECT 1 FROM public.transactions WHERE user_id = $1 AND category_id = $2)
			OR EXISTS (SELECT 1 FROM public.budgets WHERE user_id = $1 AND category_id = $2)
			OR EXISTS (SELECT 1 FROM public.msi_purchases WHERE user_id = $1 AND category_id = $2)
			OR EXISTS (SELECT 1 FROM public.recurring_transactions WHERE user_id = $1 AND category_id = $2)
			OR EXISTS (SELECT 1 FROM public.rules WHERE user_id = $1 AND category_id = $2)
			OR EXISTS (SELECT 1 FROM public.categories WHERE user_id = $1 AND parent_id = $2)
	`, userID, categoryID).Scan(&linked)
	return linked, err
}

func undoCategoryChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current Category
		if err := scanCategory(tx.QueryRow(ctx, `
			SELECT `+categoryColumns+`
			FROM public.categories
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		linked, err := categoryHasLinkedRecords(ctx, tx, userID, entry.EntityID)
		if err != nil {
			return nil, nil, err
		}
		if linked {
			return nil, nil, fmt.Errorf("%w: category has movements or linked records", ErrChangeNotReversible)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.categories WHERE user_id = $1 AND id = $2`, userID, entry.EntityID); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

	case isUpdateChange(entry):
		var current Category
		if err := scanCategory(tx.QueryRow(ctx, `
			SELECT `+categoryColumns+`
			FROM public.categories
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, entry.EntityID), &current); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target Category
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		var restored Category
		if err := scanCategory(tx.QueryRow(ctx, `
			UPDATE public.categories SET
				name       = $3,
				color      = $4,
				icon       = $5,
				parent_id  = $6,
				sort_order = $7,
				updated_at = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+categoryColumns,
			userID, entry.EntityID, target.Name, target.Color, target.Icon,
			target.ParentID, target.SortOrder,
		), &restored); err != nil {
			return nil, nil, err
		}
		return current, restored, nil

	default:
		return nil, nil, ErrChangeNotReversible
	}
}
