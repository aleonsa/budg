package store

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrMSIRequiresCreditAccount prevents callers outside the frontend from
// scheduling an MSI purchase on a debit account.
var ErrMSIRequiresCreditAccount = errors.New("msi purchase requires a credit account")

// MSIPurchase mirrors the public.msi_purchases table. JSON tags use the
// camelCase contract the frontend already depends on.
type MSIPurchase struct {
	ID                  string    `json:"id"`
	UserID              string    `json:"-"`
	AccountID           string    `json:"accountId"`
	CategoryID          *string   `json:"categoryId"`
	Description         string    `json:"description"`
	Merchant            *string   `json:"merchant,omitempty"`
	TotalAmount         int64     `json:"totalAmount"`
	InstallmentAmount   int64     `json:"installmentAmount"`
	InstallmentCount    int       `json:"installmentCount"`
	InstallmentsPaid    int       `json:"installmentsPaid"`
	StartDate           string    `json:"startDate"`
	NextInstallmentDate *string   `json:"nextInstallmentDate,omitempty"`
	Status              string    `json:"status"`
	CreatedAt           time.Time `json:"-"`
	UpdatedAt           time.Time `json:"-"`
}

// MSIPurchaseInput captures user-controlled fields when scheduling a new
// MSI purchase. Create expands it into one expense transaction per month.
type MSIPurchaseInput struct {
	AccountID        string  `json:"accountId"`
	CategoryID       *string `json:"categoryId"`
	Description      string  `json:"description"`
	Merchant         *string `json:"merchant"`
	TotalAmount      int64   `json:"totalAmount"`
	InstallmentCount int     `json:"installmentCount"`
	StartDate        string  `json:"startDate"`
	IdempotencyKey   *string `json:"-"`
}

const msiPurchaseColumns = `id, user_id, account_id, category_id, description, merchant,
	total_amount, installment_amount, installment_count, installments_paid,
	start_date::text, next_installment_date::text, status, created_at, updated_at`

const msiPurchaseSelectColumns = `m.id, m.user_id, m.account_id, m.category_id, m.description, m.merchant,
	m.total_amount, m.installment_amount, m.installment_count, m.installments_paid,
	m.start_date::text, m.next_installment_date::text, m.status, m.created_at, m.updated_at`

func normalizeMSIPurchaseDates(m *MSIPurchase) {
	if len(m.StartDate) >= 10 {
		m.StartDate = m.StartDate[:10]
	}
	if m.NextInstallmentDate != nil && len(*m.NextInstallmentDate) >= 10 {
		truncated := (*m.NextInstallmentDate)[:10]
		m.NextInstallmentDate = &truncated
	}
}

func scanMSIPurchase(row pgx.Row, m *MSIPurchase) error {
	err := row.Scan(
		&m.ID, &m.UserID, &m.AccountID, &m.CategoryID, &m.Description, &m.Merchant,
		&m.TotalAmount, &m.InstallmentAmount, &m.InstallmentCount, &m.InstallmentsPaid,
		&m.StartDate, &m.NextInstallmentDate, &m.Status, &m.CreatedAt, &m.UpdatedAt,
	)
	if err != nil {
		return err
	}
	normalizeMSIPurchaseDates(m)
	return nil
}

func scanMSIPurchaseWithProgress(row pgx.Row, m *MSIPurchase, asOf string) error {
	var installmentDates []string
	err := row.Scan(
		&m.ID, &m.UserID, &m.AccountID, &m.CategoryID, &m.Description, &m.Merchant,
		&m.TotalAmount, &m.InstallmentAmount, &m.InstallmentCount, &m.InstallmentsPaid,
		&m.StartDate, &m.NextInstallmentDate, &m.Status, &m.CreatedAt, &m.UpdatedAt,
		&installmentDates,
	)
	if err != nil {
		return err
	}
	normalizeMSIPurchaseDates(m)
	*m = DeriveMSIPurchaseProgress(*m, installmentDates, asOf)
	return nil
}

// DeriveMSIPurchaseProgress computes installmentsPaid, nextInstallmentDate, and
// status from generated installment transaction dates as of asOf (YYYY-MM-DD).
// Purchases with no linked installment transactions preserve their stored values.
func DeriveMSIPurchaseProgress(m MSIPurchase, installmentDates []string, asOf string) MSIPurchase {
	if len(installmentDates) == 0 {
		return m
	}
	paid := 0
	var nextDate *string
	for _, rawDate := range installmentDates {
		d := rawDate
		if len(d) >= 10 {
			d = d[:10]
		}
		if d <= asOf {
			paid++
		} else if nextDate == nil || d < *nextDate {
			candidate := d
			nextDate = &candidate
		}
	}
	if paid > m.InstallmentCount {
		paid = m.InstallmentCount
	}
	m.InstallmentsPaid = paid
	// Generated installments are managed atomically (never edited or deleted
	// individually), so having no future installment date means the schedule is done.
	if paid >= m.InstallmentCount || nextDate == nil {
		m.Status = "completed"
		m.NextInstallmentDate = nil
	} else {
		m.Status = "active"
		m.NextInstallmentDate = nextDate
	}
	return m
}

func sortMSIPurchases(items []MSIPurchase) {
	sort.Slice(items, func(i, j int) bool {
		iDone := items[i].Status == "completed"
		jDone := items[j].Status == "completed"
		if iDone != jDone {
			return !iDone
		}
		iNext := items[i].NextInstallmentDate
		jNext := items[j].NextInstallmentDate
		if (iNext == nil) != (jNext == nil) {
			return iNext != nil
		}
		if iNext != nil && jNext != nil && *iNext != *jNext {
			return *iNext < *jNext
		}
		if items[i].StartDate != items[j].StartDate {
			return items[i].StartDate > items[j].StartDate
		}
		return items[i].ID < items[j].ID
	})
}

// MSIPurchaseRepository is the concrete pgx implementation.
type MSIPurchaseRepository struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

// NewMSIPurchaseRepository builds an MSIPurchaseRepository bound to the pool.
func NewMSIPurchaseRepository(pool *pgxpool.Pool) *MSIPurchaseRepository {
	return &MSIPurchaseRepository{pool: pool, now: time.Now}
}

// WithNow overrides the clock used to derive MSI installment progress.
func (r *MSIPurchaseRepository) WithNow(now func() time.Time) *MSIPurchaseRepository {
	if now == nil {
		now = time.Now
	}
	r.now = now
	return r
}

func (r *MSIPurchaseRepository) currentDate() string {
	_, date := currentLocalDate(r.now)
	return date
}

func loadMSIPurchaseWithProgress(ctx context.Context, tx pgx.Tx, userID, id, asOf string, m *MSIPurchase) error {
	return scanMSIPurchaseWithProgress(tx.QueryRow(ctx, `
		SELECT `+msiPurchaseSelectColumns+`, COALESCE(inst.dates, ARRAY[]::text[])
		FROM public.msi_purchases AS m
		LEFT JOIN (
			SELECT msi_purchase_id, ARRAY_AGG(date::text ORDER BY date ASC) AS dates
			FROM public.transactions
			WHERE user_id = $1 AND msi_purchase_id = $2
			GROUP BY msi_purchase_id
		) AS inst ON inst.msi_purchase_id = m.id
		WHERE m.user_id = $1 AND m.id = $2
	`, userID, id), m, asOf)
}

// List returns every MSI purchase owned by the user with installment progress
// derived from generated installment transactions as of today.
func (r *MSIPurchaseRepository) List(ctx context.Context, userID string) ([]MSIPurchase, error) {
	asOf := r.currentDate()
	out := make([]MSIPurchase, 0)
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+msiPurchaseSelectColumns+`, COALESCE(inst.dates, ARRAY[]::text[])
			FROM public.msi_purchases AS m
			LEFT JOIN (
				SELECT msi_purchase_id, ARRAY_AGG(date::text ORDER BY date ASC) AS dates
				FROM public.transactions
				WHERE user_id = $1 AND msi_purchase_id IS NOT NULL
				GROUP BY msi_purchase_id
			) AS inst ON inst.msi_purchase_id = m.id
			WHERE m.user_id = $1
		`, userID)
		if err != nil {
			return fmt.Errorf("list msi purchases: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var m MSIPurchase
			if err := scanMSIPurchaseWithProgress(rows, &m, asOf); err != nil {
				return fmt.Errorf("scan msi purchase: %w", err)
			}
			out = append(out, m)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	sortMSIPurchases(out)
	return out, nil
}

// Create charges the full principal against tracked available credit and
// schedules historical-only monthly expenses. This avoids charging the card
// again when future installments appear in reports.
func (r *MSIPurchaseRepository) Create(ctx context.Context, userID string, in MSIPurchaseInput) (MSIPurchase, error) {
	asOf := r.currentDate()
	var m MSIPurchase
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		replayID, replay, err := beginIdempotentCreate(ctx, tx, userID, in.IdempotencyKey, "msi_purchase", in)
		if err != nil {
			return err
		}
		if replay {
			err := loadMSIPurchaseWithProgress(ctx, tx, userID, replayID, asOf, &m)
			if errors.Is(err, pgx.ErrNoRows) {
				return newIdempotencyReplayDeletedError(replayID)
			}
			return err
		}
		accounts, err := lockTransactionAccounts(ctx, tx, userID, []string{in.AccountID})
		if err != nil {
			return err
		}
		account := accounts[in.AccountID]
		if account.typeName != "credit" {
			return ErrMSIRequiresCreditAccount
		}
		if !account.trackingEnabled {
			return ErrBalanceTrackingNotEnabled
		}

		installmentAmount := in.TotalAmount / int64(in.InstallmentCount)
		inserted := true
		err = tx.QueryRow(ctx, `
			INSERT INTO public.msi_purchases (
				user_id, account_id, category_id, description, merchant,
				total_amount, installment_amount, installment_count,
				start_date, next_installment_date, idempotency_key
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10)
			ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
			RETURNING `+msiPurchaseColumns,
			userID, in.AccountID, in.CategoryID, in.Description, in.Merchant,
			in.TotalAmount, installmentAmount, in.InstallmentCount, in.StartDate, in.IdempotencyKey,
		).Scan(
			&m.ID, &m.UserID, &m.AccountID, &m.CategoryID, &m.Description, &m.Merchant,
			&m.TotalAmount, &m.InstallmentAmount, &m.InstallmentCount, &m.InstallmentsPaid,
			&m.StartDate, &m.NextInstallmentDate, &m.Status, &m.CreatedAt, &m.UpdatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) && in.IdempotencyKey != nil {
			inserted = false
			if err := scanMSIPurchase(tx.QueryRow(ctx, `
				SELECT `+msiPurchaseColumns+`
				FROM public.msi_purchases
				WHERE user_id = $1 AND idempotency_key = $2
			`, userID, *in.IdempotencyKey), &m); err != nil {
				return err
			}
			if !sameMaterialMSIPurchase(m, in) {
				return ErrIdempotencyConflict
			}
		} else if err != nil {
			return err
		}
		if !inserted {
			if err := loadMSIPurchaseWithProgress(ctx, tx, userID, m.ID, asOf, &m); err != nil {
				return err
			}
			return completeIdempotentCreate(ctx, tx, userID, in.IdempotencyKey, "msi_purchase", m.ID)
		}

		if err := applyMSIPurchaseBalance(ctx, tx, userID, m.ID, in.TotalAmount, account); err != nil {
			return err
		}
		if err := insertMSIInstallments(ctx, tx, userID, m.ID, in); err != nil {
			return err
		}
		if err := loadMSIPurchaseWithProgress(ctx, tx, userID, m.ID, asOf, &m); err != nil {
			return err
		}
		if err := completeIdempotentCreate(ctx, tx, userID, in.IdempotencyKey, "msi_purchase", m.ID); err != nil {
			return err
		}
		return recordChangeLog(ctx, tx, userID, ChangeEntityMSIPurchase, m.ID, nil, msiSnapshotFromPurchase(m))
	})
	if err != nil {
		return MSIPurchase{}, fmt.Errorf("create msi purchase: %w", err)
	}
	return m, nil
}

// Update replaces an MSI purchase and its generated schedule atomically. A
// purchase that originally affected tracked credit keeps affecting it; legacy
// or pre-tracking purchases remain historical to avoid double charging.
func (r *MSIPurchaseRepository) Update(ctx context.Context, userID, id string, in MSIPurchaseInput) (MSIPurchase, error) {
	asOf := r.currentDate()
	var m MSIPurchase
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		var existing MSIPurchase
		if err := scanMSIPurchase(tx.QueryRow(ctx, `
			SELECT `+msiPurchaseColumns+`
			FROM public.msi_purchases
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, id), &existing); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		var err error
		m, err = updateMSIPurchaseTx(ctx, tx, userID, id, existing, in, asOf)
		if err != nil {
			return err
		}
		return recordChangeLog(ctx, tx, userID, ChangeEntityMSIPurchase, m.ID,
			msiSnapshotFromPurchase(existing), msiSnapshotFromPurchase(m))
	})
	if err != nil {
		return MSIPurchase{}, fmt.Errorf("update msi purchase: %w", err)
	}
	return m, nil
}

func updateMSIPurchaseTx(
	ctx context.Context,
	tx pgx.Tx,
	userID, id string,
	existing MSIPurchase,
	in MSIPurchaseInput,
	asOf string,
) (MSIPurchase, error) {
	if existing.InstallmentsPaid > 0 {
		return MSIPurchase{}, ErrMSIPurchaseHasPaidInstallments
	}

	if err := lockMSIInstallments(ctx, tx, userID, id); err != nil {
		return MSIPurchase{}, err
	}
	entries, hadPurchaseEntry, err := loadMSIRelatedBalanceEntries(ctx, tx, userID, id)
	if err != nil {
		return MSIPurchase{}, err
	}
	accountIDs := []string{existing.AccountID, in.AccountID}
	for _, entry := range entries {
		accountIDs = append(accountIDs, entry.accountID)
	}
	accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
	if err != nil {
		return MSIPurchase{}, err
	}
	newAccount := accounts[in.AccountID]
	if newAccount.typeName != "credit" {
		return MSIPurchase{}, ErrMSIRequiresCreditAccount
	}
	if hadPurchaseEntry && !newAccount.trackingEnabled {
		return MSIPurchase{}, ErrBalanceTrackingNotEnabled
	}
	if !hadPurchaseEntry &&
		(existing.AccountID != in.AccountID || existing.TotalAmount != in.TotalAmount ||
			existing.InstallmentCount != in.InstallmentCount || existing.StartDate != in.StartDate) {
		return MSIPurchase{}, ErrMSILegacyBalanceChange
	}
	if err := reverseTransactionBalanceEntries(ctx, tx, userID, entries, accounts); err != nil {
		return MSIPurchase{}, err
	}
	if err := deleteMSIInstallmentsAndEntries(ctx, tx, userID, id); err != nil {
		return MSIPurchase{}, err
	}

	var m MSIPurchase
	installmentAmount := in.TotalAmount / int64(in.InstallmentCount)
	if err := scanMSIPurchase(tx.QueryRow(ctx, `
		UPDATE public.msi_purchases SET
			account_id = $3,
			category_id = $4,
			description = $5,
			merchant = $6,
			total_amount = $7,
			installment_amount = $8,
			installment_count = $9,
			installments_paid = LEAST(installments_paid, $9),
			start_date = $10,
			next_installment_date = $10,
			status = CASE WHEN installments_paid >= $9 THEN 'completed' ELSE 'active' END,
			updated_at = now()
		WHERE user_id = $1 AND id = $2
		RETURNING `+msiPurchaseColumns,
		userID, id, in.AccountID, in.CategoryID, in.Description, in.Merchant,
		in.TotalAmount, installmentAmount, in.InstallmentCount, in.StartDate,
	), &m); err != nil {
		return MSIPurchase{}, err
	}
	if hadPurchaseEntry {
		if err := applyMSIPurchaseBalance(ctx, tx, userID, id, in.TotalAmount, newAccount); err != nil {
			return MSIPurchase{}, err
		}
	}
	if err := insertMSIInstallments(ctx, tx, userID, id, in); err != nil {
		return MSIPurchase{}, err
	}
	if err := loadMSIPurchaseWithProgress(ctx, tx, userID, id, asOf, &m); err != nil {
		return MSIPurchase{}, err
	}
	return m, nil
}

// Delete reverses any tracked principal charge before removing the purchase
// and every generated installment.
func (r *MSIPurchaseRepository) Delete(ctx context.Context, userID, id string) error {
	asOf := r.currentDate()
	err := RunScoped(ctx, r.pool, userID, func(ctx context.Context, tx pgx.Tx) error {
		var existing MSIPurchase
		if err := scanMSIPurchase(tx.QueryRow(ctx, `
			SELECT `+msiPurchaseColumns+`
			FROM public.msi_purchases
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, id), &existing); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		hadPaidInstallments := existing.InstallmentsPaid > 0
		if _, audited := ChangeAuditFromContext(ctx); audited {
			var derived MSIPurchase
			if err := loadMSIPurchaseWithProgress(ctx, tx, userID, id, asOf, &derived); err != nil {
				return err
			}
			hadPaidInstallments = derived.InstallmentsPaid > 0
		}
		reversedEntries, hadPurchaseEntry, err := deleteMSIPurchaseTx(ctx, tx, userID, id, existing.AccountID)
		if err != nil {
			return err
		}
		return recordChangeLog(ctx, tx, userID, ChangeEntityMSIPurchase, id,
			newMSIDeleteSnapshot(existing, hadPaidInstallments, hadPurchaseEntry, reversedEntries), nil)
	})
	if err != nil {
		return fmt.Errorf("delete msi purchase: %w", err)
	}
	return nil
}

func deleteMSIPurchaseTx(ctx context.Context, tx pgx.Tx, userID, id, accountID string) ([]balanceEntry, bool, error) {
	if err := lockMSIInstallments(ctx, tx, userID, id); err != nil {
		return nil, false, err
	}
	entries, hadPurchaseEntry, err := loadMSIRelatedBalanceEntries(ctx, tx, userID, id)
	if err != nil {
		return nil, false, err
	}
	accountIDs := []string{accountID}
	for _, entry := range entries {
		accountIDs = append(accountIDs, entry.accountID)
	}
	accounts, err := lockTransactionAccounts(ctx, tx, userID, accountIDs)
	if err != nil {
		return nil, false, err
	}
	if err := reverseTransactionBalanceEntries(ctx, tx, userID, entries, accounts); err != nil {
		return nil, false, err
	}
	if err := deleteMSIInstallmentsAndEntries(ctx, tx, userID, id); err != nil {
		return nil, false, err
	}
	_, err = tx.Exec(ctx, `DELETE FROM public.msi_purchases WHERE user_id = $1 AND id = $2`, userID, id)
	return entries, hadPurchaseEntry, err
}

func insertMSIInstallments(ctx context.Context, tx pgx.Tx, userID, purchaseID string, in MSIPurchaseInput) error {
	tag, err := tx.Exec(ctx, `
			INSERT INTO public.transactions (
				user_id, account_id, type, amount, category_id, date,
				description, merchant, msi_purchase_id, affects_balance
			)
			SELECT
				$1,
				$2,
				'expense',
				CASE
					WHEN installment.number = $5::int
						THEN $4::bigint - (($4::bigint / $5::int) * ($5::int - 1))
					ELSE $4::bigint / $5::int
				END,
				$3,
				($6::date + ((installment.number - 1) * interval '1 month'))::date,
				$7 || ' (' || installment.number || '/' || $5::text || ')',
				$8,
				$9,
				false
			FROM generate_series(1, $5::int) AS installment(number)
		`,
		userID, in.AccountID, in.CategoryID, in.TotalAmount, in.InstallmentCount,
		in.StartDate, in.Description, in.Merchant, purchaseID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != int64(in.InstallmentCount) {
		return fmt.Errorf("create msi installments: inserted %d rows, want %d", tag.RowsAffected(), in.InstallmentCount)
	}
	return nil
}

func sameMaterialMSIPurchase(existing MSIPurchase, requested MSIPurchaseInput) bool {
	return existing.AccountID == requested.AccountID &&
		equalOptionalString(existing.CategoryID, requested.CategoryID) &&
		existing.Description == requested.Description &&
		equalOptionalString(existing.Merchant, requested.Merchant) &&
		existing.TotalAmount == requested.TotalAmount &&
		existing.InstallmentCount == requested.InstallmentCount &&
		existing.StartDate == requested.StartDate
}

func applyMSIPurchaseBalance(ctx context.Context, tx pgx.Tx, userID, purchaseID string, amount int64, account lockedAccount) error {
	if !account.trackingEnabled {
		return nil
	}
	if err := updateMaterializedBalance(ctx, tx, userID, account, -amount); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO public.account_balance_entries (
			user_id, account_id, msi_purchase_id, kind, delta_cents
		)
		VALUES ($1, $2, $3, 'msi_purchase', $4)
	`, userID, account.id, purchaseID, -amount)
	return err
}

func loadMSIRelatedBalanceEntries(ctx context.Context, tx pgx.Tx, userID, purchaseID string) ([]balanceEntry, bool, error) {
	rows, err := tx.Query(ctx, `
		SELECT entry.account_id, entry.delta_cents, entry.msi_purchase_id IS NOT NULL
		FROM public.account_balance_entries AS entry
		LEFT JOIN public.transactions AS transaction ON transaction.id = entry.transaction_id
		WHERE entry.user_id = $1
		  AND (entry.msi_purchase_id = $2 OR transaction.msi_purchase_id = $2)
		FOR UPDATE OF entry
	`, userID, purchaseID)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	entries := make([]balanceEntry, 0)
	hadPurchaseEntry := false
	for rows.Next() {
		var entry balanceEntry
		var isPurchaseEntry bool
		if err := rows.Scan(&entry.accountID, &entry.delta, &isPurchaseEntry); err != nil {
			return nil, false, err
		}
		entries = append(entries, entry)
		hadPurchaseEntry = hadPurchaseEntry || isPurchaseEntry
	}
	return entries, hadPurchaseEntry, rows.Err()
}

func lockMSIInstallments(ctx context.Context, tx pgx.Tx, userID, purchaseID string) error {
	rows, err := tx.Query(ctx, `
		SELECT id
		FROM public.transactions
		WHERE user_id = $1 AND msi_purchase_id = $2
		ORDER BY id
		FOR UPDATE
	`, userID, purchaseID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
	}
	return rows.Err()
}

func deleteMSIInstallmentsAndEntries(ctx context.Context, tx pgx.Tx, userID, purchaseID string) error {
	if _, err := tx.Exec(ctx, `
		DELETE FROM public.transactions
		WHERE user_id = $1 AND msi_purchase_id = $2
	`, userID, purchaseID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		DELETE FROM public.account_balance_entries
		WHERE user_id = $1 AND msi_purchase_id = $2
	`, userID, purchaseID)
	return err
}
