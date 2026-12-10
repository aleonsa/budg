package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SavingsGoal mirrors the public.savings_goals table. JSON tags use the camelCase
// contract the frontend already depends on.
type SavingsGoal struct {
	ID            string    `json:"id"`
	UserID        string    `json:"-"`
	Name          string    `json:"name"`
	TargetAmount  int64     `json:"targetAmount"`
	CurrentAmount int64     `json:"currentAmount"`
	TargetDate    *string   `json:"targetDate"`
	AccountID     *string   `json:"accountId"`
	IsCompleted   bool      `json:"isCompleted"`
	SortOrder     int       `json:"order"`
	CreatedAt     time.Time `json:"-"`
	UpdatedAt     time.Time `json:"-"`
}

// SavingsGoalInput captures user-controlled fields on create.
type SavingsGoalInput struct {
	Name           string  `json:"name"`
	TargetAmount   int64   `json:"targetAmount"`
	CurrentAmount  int64   `json:"currentAmount"`
	TargetDate     *string `json:"targetDate"`
	AccountID      *string `json:"accountId"`
	SortOrder      int     `json:"order"`
	IdempotencyKey *string `json:"-"`
}

// SavingsGoalPatch describes a partial update. Nullable fields use Field[string]
// so callers can distinguish "omitted" from "explicitly cleared to null".
type SavingsGoalPatch struct {
	Name         *string       `json:"name"`
	TargetAmount *int64        `json:"targetAmount"`
	TargetDate   Field[string] `json:"targetDate"`
	AccountID    Field[string] `json:"accountId"`
	SortOrder    *int          `json:"order"`
}

const savingsGoalColumns = `id, user_id, name, target_amount, current_amount, target_date, account_id, is_completed, sort_order, created_at, updated_at`

func scanSavingsGoal(row pgx.Row, g *SavingsGoal) error {
	return row.Scan(
		&g.ID, &g.UserID, &g.Name, &g.TargetAmount, &g.CurrentAmount,
		&g.TargetDate, &g.AccountID, &g.IsCompleted, &g.SortOrder, &g.CreatedAt, &g.UpdatedAt,
	)
}

// SavingsGoalRepository is the concrete pgx implementation.
type SavingsGoalRepository struct {
	pool *pgxpool.Pool
}

// NewSavingsGoalRepository builds a SavingsGoalRepository bound to the pool.
func NewSavingsGoalRepository(pool *pgxpool.Pool) *SavingsGoalRepository {
	return &SavingsGoalRepository{pool: pool}
}

// List returns every savings goal owned by the user, ordered by sort order.
func (r *SavingsGoalRepository) List(ctx context.Context, userID string) ([]SavingsGoal, error) {
	out := make([]SavingsGoal, 0)
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+savingsGoalColumns+`
			FROM public.savings_goals
			WHERE user_id = $1
			ORDER BY sort_order ASC, name ASC
		`, userID)
		if err != nil {
			return fmt.Errorf("list savings goals: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var g SavingsGoal
			if err := scanSavingsGoal(rows, &g); err != nil {
				return fmt.Errorf("scan savings goal: %w", err)
			}
			out = append(out, g)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Create inserts a new user-scoped savings goal and returns the stored row.
func (r *SavingsGoalRepository) Create(ctx context.Context, userID string, in SavingsGoalInput) (SavingsGoal, error) {
	if in.CurrentAmount != 0 {
		return SavingsGoal{}, ErrInvalidTransactionShape
	}
	var g SavingsGoal
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		replayID, replay, err := beginIdempotentCreate(ctx, tx, userID, in.IdempotencyKey, "savings_goal", in)
		if err != nil {
			return err
		}
		if replay {
			err := scanSavingsGoal(tx.QueryRow(ctx, `SELECT `+savingsGoalColumns+` FROM public.savings_goals WHERE user_id = $1 AND id = $2`, userID, replayID), &g)
			if errors.Is(err, pgx.ErrNoRows) {
				return newIdempotencyReplayDeletedError(replayID)
			}
			return err
		}
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			INSERT INTO public.savings_goals (user_id, name, target_amount, current_amount, target_date, account_id, is_completed, sort_order)
			VALUES ($1, $2, $3, $4, $5, $6, $4 >= $3, $7)
			RETURNING `+savingsGoalColumns,
			userID, in.Name, in.TargetAmount, in.CurrentAmount, in.TargetDate, in.AccountID, in.SortOrder,
		), &g); err != nil {
			return err
		}
		if err := completeIdempotentCreate(ctx, tx, userID, in.IdempotencyKey, "savings_goal", g.ID); err != nil {
			return err
		}
		return recordChangeLog(ctx, tx, userID, ChangeEntitySavingsGoal, g.ID, nil, g)
	})
	if err != nil {
		return SavingsGoal{}, fmt.Errorf("create savings goal: %w", err)
	}
	return g, nil
}

// Update applies a partial update to a savings goal owned by userID.
func (r *SavingsGoalRepository) Update(ctx context.Context, userID, id string, patch SavingsGoalPatch) (SavingsGoal, error) {
	datePresent, dateVal := patch.TargetDate.Set, patch.TargetDate.Value
	accPresent, accVal := patch.AccountID.Set, patch.AccountID.Value

	var g SavingsGoal
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		var existing SavingsGoal
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			SELECT `+savingsGoalColumns+`
			FROM public.savings_goals
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, id), &existing); err != nil {
			return err
		}
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			UPDATE public.savings_goals SET
				name           = COALESCE($3, name),
				target_amount  = COALESCE($4, target_amount),
				target_date    = CASE WHEN $5::boolean THEN $6 ELSE target_date END,
				account_id     = CASE WHEN $7::boolean THEN $8 ELSE account_id END,
				is_completed   = CASE
					WHEN $4::bigint IS NOT NULL
						THEN current_amount >= $4
					ELSE is_completed
				END,
				sort_order     = COALESCE($9, sort_order),
				updated_at     = now()
			WHERE user_id = $1 AND id = $2
			RETURNING `+savingsGoalColumns,
			userID, id,
			patch.Name, patch.TargetAmount,
			datePresent, dateVal,
			accPresent, accVal,
			patch.SortOrder,
		), &g); err != nil {
			return err
		}
		return recordChangeLog(ctx, tx, userID, ChangeEntitySavingsGoal, g.ID, existing, g)
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SavingsGoal{}, ErrNotFound
		}
		return SavingsGoal{}, fmt.Errorf("update savings goal: %w", err)
	}
	return g, nil
}

// Contribute atomically applies an amount to a goal. Negative amounts reverse a
// contribution without allowing the stored balance to fall below zero.
func (r *SavingsGoalRepository) Contribute(ctx context.Context, userID, id string, amount int64) (SavingsGoal, error) {
	var g SavingsGoal
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		existing, err := lockSavingsGoal(ctx, tx, userID, id)
		if err != nil {
			return err
		}
		effectiveAmount := amount
		if existing.CurrentAmount+effectiveAmount < 0 {
			effectiveAmount = -existing.CurrentAmount
		}
		if effectiveAmount == 0 {
			g = existing
			return nil
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO public.savings_goal_allocations (
				user_id, goal_id, account_id, amount_cents, kind, occurred_on
			)
			VALUES ($1, $2, $3, $4, 'manual', (now() AT TIME ZONE 'America/Mexico_City')::date)
		`, userID, id, existing.AccountID, effectiveAmount); err != nil {
			return err
		}
		g, err = applySavingsGoalDelta(ctx, tx, userID, id, effectiveAmount, existing.AccountID)
		return err
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, ErrNotFound) {
			return SavingsGoal{}, ErrNotFound
		}
		return SavingsGoal{}, fmt.Errorf("contribute to savings goal: %w", err)
	}
	return g, nil
}

// Delete removes a savings goal owned by userID.
func (r *SavingsGoalRepository) Delete(ctx context.Context, userID, id string) error {
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		var deleted SavingsGoal
		if err := scanSavingsGoal(tx.QueryRow(ctx, `
			DELETE FROM public.savings_goals
			WHERE user_id = $1 AND id = $2
			RETURNING `+savingsGoalColumns,
			userID, id,
		), &deleted); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		return recordChangeLog(ctx, tx, userID, ChangeEntitySavingsGoal, deleted.ID, deleted, nil)
	})
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return ErrNotFound
		}
		return fmt.Errorf("delete savings goal: %w", err)
	}
	return nil
}
