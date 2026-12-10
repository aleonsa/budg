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

// ChangeLogRepository reads and reverses entries in public.agent_change_log.
type ChangeLogRepository struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

// NewChangeLogRepository builds a ChangeLogRepository bound to pool.
func NewChangeLogRepository(pool *pgxpool.Pool) *ChangeLogRepository {
	return &ChangeLogRepository{pool: pool}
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
// scoped transaction: it verifies the entry has not already been undone, falls
// within maxAge, matches the resource's current state, applies the inverse
// operation, marks undone_at on the original entry, and inserts the undo's own
// change log row linked via undo_of.
func (r *ChangeLogRepository) Undo(ctx context.Context, userID, id string, maxAge time.Duration) (UndoChangeResult, error) {
	if maxAge <= 0 {
		maxAge = DefaultChangeUndoWindow
	}
	now := r.currentTime()
	_, asOf := currentLocalDate(func() time.Time { return now })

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
			undoBefore, undoAfter, err = undoRecurringTransactionChange(ctx, tx, userID, original)
		case ChangeEntityMSIPurchase:
			undoBefore, undoAfter, err = undoMSIPurchaseChange(ctx, tx, userID, original, asOf)
		case ChangeEntityYieldReconciliation:
			undoBefore, undoAfter, err = undoYieldReconciliationChange(ctx, tx, userID, original)
		default:
			return ErrChangeNotReversible
		}
		if err != nil {
			return translateUndoForeignKeyError(err)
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

func translateUndoForeignKeyError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23503" {
		return fmt.Errorf("%w: referenced resource no longer exists", ErrChangeNotReversible)
	}
	return err
}

func snapshotMatchesJSON(current any, expected json.RawMessage) (bool, error) {
	actualRaw, err := json.Marshal(current)
	if err != nil {
		return false, err
	}
	var actualVal, expectedVal any
	decActual := json.NewDecoder(bytes.NewReader(actualRaw))
	decActual.UseNumber()
	if err := decActual.Decode(&actualVal); err != nil {
		return false, err
	}
	decExpected := json.NewDecoder(bytes.NewReader(expected))
	decExpected.UseNumber()
	if err := decExpected.Decode(&expectedVal); err != nil {
		return false, err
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
		if err := deleteTransactionTx(ctx, tx, userID, current); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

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
		entries, err := loadTransactionBalanceEntries(ctx, tx, userID, current.ID)
		if err != nil {
			return nil, nil, err
		}
		accountIDs := append(transactionAccountIDs(current), transactionAccountIDs(target)...)
		for _, balEntry := range entries {
			accountIDs = append(accountIDs, balEntry.accountID)
		}
		accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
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
		if err := applyTransactionEffects(ctx, tx, userID, restored, accounts); err != nil {
			return nil, nil, err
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
		var target Transaction
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		if target.MSIPurchaseID != nil {
			return nil, nil, ErrChangeNotReversible
		}
		if err := validateTransactionShape(target); err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrChangeNotReversible, err)
		}
		accounts, err := lockTransactionAccounts(ctx, tx, userID, transactionAccountIDs(target))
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
		if err := applyTransactionEffects(ctx, tx, userID, recreated, accounts); err != nil {
			return nil, nil, err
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

func deleteTransactionTx(ctx context.Context, tx pgx.Tx, userID string, existing Transaction) error {
	if err := ensureTransactionMutableTx(ctx, tx, userID, existing); err != nil {
		return err
	}
	entries, err := loadTransactionBalanceEntries(ctx, tx, userID, existing.ID)
	if err != nil {
		return err
	}
	accountIDs := transactionAccountIDs(existing)
	for _, balEntry := range entries {
		accountIDs = append(accountIDs, balEntry.accountID)
	}
	accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
	if err != nil {
		return err
	}
	if err := reverseTransactionBalanceEntries(ctx, tx, userID, entries, accounts); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `DELETE FROM public.transactions WHERE user_id = $1 AND id = $2`, userID, existing.ID)
	return err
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

func recurringOccurrencesFromDates(startDate, nextDate, frequency string) (int, error) {
	start, err := time.Parse(time.DateOnly, startDate)
	if err != nil {
		return 0, err
	}
	next, err := time.Parse(time.DateOnly, nextDate)
	if err != nil {
		return 0, err
	}
	var occ int
	switch frequency {
	case "monthly":
		occ = (next.Year()-start.Year())*12 + int(next.Month()-start.Month())
	case "yearly":
		occ = next.Year() - start.Year()
	default:
		return 0, fmt.Errorf("unsupported recurring frequency %q", frequency)
	}
	if occ < 0 {
		occ = 0
	}
	return occ, nil
}

func undoRecurringTransactionChange(ctx context.Context, tx pgx.Tx, userID string, entry AgentChangeLog) (any, any, error) {
	switch {
	case isCreateChange(entry):
		var current RecurringTransaction
		if err := scanRecurringTransaction(tx.QueryRow(ctx, `
			SELECT `+recurringTransactionColumns+`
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
		var current RecurringTransaction
		if err := scanRecurringTransaction(tx.QueryRow(ctx, `
			SELECT `+recurringTransactionColumns+`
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
		var target RecurringTransaction
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		occurrences, err := recurringOccurrencesFromDates(target.StartDate, target.NextDate, target.Frequency)
		if err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrChangeNotReversible, err)
		}
		var restored RecurringTransaction
		if err := scanRecurringTransaction(tx.QueryRow(ctx, `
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
			RETURNING `+recurringTransactionColumns,
			userID, entry.EntityID, target.AccountID, target.CategoryID, target.Description,
			target.Merchant, target.Amount, target.Frequency, target.StartDate,
			target.NextDate, target.IsActive, occurrences,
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
		var target RecurringTransaction
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		occurrences, err := recurringOccurrencesFromDates(target.StartDate, target.NextDate, target.Frequency)
		if err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrChangeNotReversible, err)
		}
		var recreated RecurringTransaction
		if err := scanRecurringTransaction(tx.QueryRow(ctx, `
			INSERT INTO public.recurring_transactions (
				id, user_id, account_id, category_id, description, merchant,
				amount, frequency, start_date, next_date, is_active, occurrences_generated
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			RETURNING `+recurringTransactionColumns,
			entry.EntityID, userID, target.AccountID, target.CategoryID, target.Description,
			target.Merchant, target.Amount, target.Frequency, target.StartDate,
			target.NextDate, target.IsActive, occurrences,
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
		var lockedID string
		if err := tx.QueryRow(ctx, `
			SELECT id FROM public.msi_purchases WHERE user_id = $1 AND id = $2 FOR UPDATE
		`, userID, entry.EntityID).Scan(&lockedID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, ErrChangeStateChanged
			}
			return nil, nil, err
		}
		var current MSIPurchase
		if err := loadMSIPurchaseWithProgress(ctx, tx, userID, entry.EntityID, asOf, &current); err != nil {
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		if err := deleteMSIPurchaseTx(ctx, tx, userID, entry.EntityID, current.AccountID); err != nil {
			return nil, nil, err
		}
		return current, nil, nil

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
		var current MSIPurchase
		if err := loadMSIPurchaseWithProgress(ctx, tx, userID, entry.EntityID, asOf, &current); err != nil {
			return nil, nil, err
		}
		matches, err := snapshotMatchesJSON(current, entry.After)
		if err != nil {
			return nil, nil, err
		}
		if !matches {
			return nil, nil, ErrChangeStateChanged
		}
		var target MSIPurchase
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
		return current, restored, nil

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
		var target MSIPurchase
		if err := json.Unmarshal(entry.Before, &target); err != nil {
			return nil, nil, fmt.Errorf("%w: invalid before snapshot", ErrChangeNotReversible)
		}
		if target.InstallmentsPaid > 0 {
			return nil, nil, fmt.Errorf("%w: deleted MSI purchase already had paid installments", ErrChangeNotReversible)
		}
		accounts, err := lockTransactionAccounts(ctx, tx, userID, []string{target.AccountID})
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, nil, fmt.Errorf("%w: credit account no longer exists", ErrChangeNotReversible)
			}
			return nil, nil, err
		}
		account := accounts[target.AccountID]
		if account.typeName != "credit" || !account.trackingEnabled {
			return nil, nil, fmt.Errorf("%w: credit account is no longer eligible for MSI", ErrChangeNotReversible)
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
		if err := applyMSIPurchaseBalance(ctx, tx, userID, m.ID, in.TotalAmount, account); err != nil {
			return nil, nil, err
		}
		if err := insertMSIInstallments(ctx, tx, userID, m.ID, in); err != nil {
			return nil, nil, err
		}
		if err := loadMSIPurchaseWithProgress(ctx, tx, userID, m.ID, asOf, &m); err != nil {
			return nil, nil, err
		}
		return nil, m, nil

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
