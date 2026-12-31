package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aleonsa/budg/backend/internal/auth"
	"github.com/aleonsa/budg/backend/internal/store"
)

// AccountStore is the subset of the repository the handlers need. Declared
// here (the consumer) so tests can substitute a stub without a live
// database. Method signatures use the concrete repository's types so
// *store.AccountRepository satisfies it structurally.
type AccountStore interface {
	List(ctx context.Context, userID string) ([]store.Account, error)
	Create(ctx context.Context, userID string, in store.AccountInput) (store.Account, error)
	Update(ctx context.Context, userID, id string, patch store.AccountPatch) (store.Account, error)
	EnableBalanceTracking(ctx context.Context, userID, id string, currentAmount int64) (store.Account, error)
	ReconcileBalance(ctx context.Context, userID, id string, currentAmount int64) (store.Account, error)
	Delete(ctx context.Context, userID, id string) error
}

type accountsHandler struct {
	store AccountStore
}

func (h *accountsHandler) list(w http.ResponseWriter, r *http.Request) {
	user, err := auth.FromContext(r.Context())
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, errorResponse{
			Error: apiError{Code: "unauthorized", Message: "a valid access token is required"},
		})
		return
	}
	accounts, err := h.store.List(r.Context(), user.ID)
	if err != nil {
		writeInternalError(w, r, err, "could not list accounts")
		return
	}
	writeJSON(w, http.StatusOK, accountsResponse{Data: accounts})
}

func (h *accountsHandler) create(w http.ResponseWriter, r *http.Request) {
	user, err := auth.FromContext(r.Context())
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, errorResponse{
			Error: apiError{Code: "unauthorized", Message: "a valid access token is required"},
		})
		return
	}
	var in store.AccountInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: "request body is not valid JSON"},
		})
		return
	}
	if msg := validateAccountInput(in); msg != "" {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: msg},
		})
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Institution = strings.TrimSpace(in.Institution)
	in.TrackBalance = true
	created, err := h.store.Create(r.Context(), user.ID, in)
	if err != nil {
		writeInternalError(w, r, err, "could not create account")
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (h *accountsHandler) update(w http.ResponseWriter, r *http.Request) {
	user, err := auth.FromContext(r.Context())
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, errorResponse{
			Error: apiError{Code: "unauthorized", Message: "a valid access token is required"},
		})
		return
	}
	id := chi.URLParam(r, "id")
	if id == "" {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: "account id is required"},
		})
		return
	}
	var patch store.AccountPatch
	if err := decodeJSON(r, &patch); err != nil {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: "request body is not valid JSON"},
		})
		return
	}
	if msg := validateAccountPatch(patch); msg != "" {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: msg},
		})
		return
	}
	if patch.Name != nil {
		trimmed := strings.TrimSpace(*patch.Name)
		patch.Name = &trimmed
	}
	updated, err := h.store.Update(r.Context(), user.ID, id, patch)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, errorResponse{
				Error: apiError{Code: "not_found", Message: "account was not found"},
			})
			return
		}
		if errors.Is(err, store.ErrDirectBalancePatchForbidden) {
			writeJSON(w, http.StatusConflict, errorResponse{
				Error: apiError{Code: "balance_tracking_conflict", Message: "tracked balances must be changed through reconciliation"},
			})
			return
		}
		if errors.Is(err, store.ErrSavingsAccountCurrencyManaged) {
			writeJSON(w, http.StatusConflict, errorResponse{Error: apiError{Code: "savings_currency_managed", Message: "account currency cannot change after savings have been allocated"}})
			return
		}
		if errors.Is(err, store.ErrInvalidAccountShape) {
			writeJSON(w, http.StatusBadRequest, errorResponse{
				Error: apiError{Code: "invalid_request", Message: "account fields do not form a valid account"},
			})
			return
		}
		writeInternalError(w, r, err, "could not update account")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

type currentAmountRequest struct {
	CurrentAmount *int64 `json:"currentAmount"`
}

func (h *accountsHandler) enableBalanceTracking(w http.ResponseWriter, r *http.Request) {
	h.handleCurrentAmountMutation(w, r, true)
}

func (h *accountsHandler) reconcileBalance(w http.ResponseWriter, r *http.Request) {
	h.handleCurrentAmountMutation(w, r, false)
}

func (h *accountsHandler) handleCurrentAmountMutation(w http.ResponseWriter, r *http.Request, enable bool) {
	user, err := auth.FromContext(r.Context())
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, errorResponse{
			Error: apiError{Code: "unauthorized", Message: "a valid access token is required"},
		})
		return
	}
	id := chi.URLParam(r, "id")
	if id == "" {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: "account id is required"},
		})
		return
	}
	var request currentAmountRequest
	if err := decodeJSON(r, &request); err != nil || request.CurrentAmount == nil {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: "currentAmount is required"},
		})
		return
	}

	var account store.Account
	if enable {
		account, err = h.store.EnableBalanceTracking(r.Context(), user.ID, id, *request.CurrentAmount)
	} else {
		account, err = h.store.ReconcileBalance(r.Context(), user.ID, id, *request.CurrentAmount)
	}
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, errorResponse{
				Error: apiError{Code: "not_found", Message: "account was not found"},
			})
		case errors.Is(err, store.ErrBalanceTrackingAlreadyEnabled):
			writeJSON(w, http.StatusConflict, errorResponse{
				Error: apiError{Code: "balance_tracking_conflict", Message: "balance tracking is already enabled"},
			})
		case errors.Is(err, store.ErrBalanceTrackingNotEnabled), errors.Is(err, store.ErrDirectBalancePatchForbidden):
			writeJSON(w, http.StatusConflict, errorResponse{
				Error: apiError{Code: "balance_tracking_conflict", Message: "balance tracking is not enabled"},
			})
		case errors.Is(err, store.ErrInvalidAccountShape):
			writeJSON(w, http.StatusBadRequest, errorResponse{
				Error: apiError{Code: "invalid_request", Message: "account fields do not form a valid account"},
			})
		default:
			writeInternalError(w, r, err, "could not update account balance tracking")
		}
		return
	}
	writeJSON(w, http.StatusOK, account)
}

func (h *accountsHandler) delete(w http.ResponseWriter, r *http.Request) {
	user, err := auth.FromContext(r.Context())
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, errorResponse{
			Error: apiError{Code: "unauthorized", Message: "a valid access token is required"},
		})
		return
	}
	id := chi.URLParam(r, "id")
	if id == "" {
		writeJSON(w, http.StatusBadRequest, errorResponse{
			Error: apiError{Code: "invalid_request", Message: "account id is required"},
		})
		return
	}
	if err := h.store.Delete(r.Context(), user.ID, id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, errorResponse{
				Error: apiError{Code: "not_found", Message: "account was not found"},
			})
			return
		}
		writeInternalError(w, r, err, "could not delete account")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type accountsResponse struct {
	Data []store.Account `json:"data"`
}

// validateAccountInput returns a human-readable error message or "" when ok.
// The database's accounts_type_fields CHECK constraint is the source of
// truth for the debit/credit field-shape invariant; this only rejects the
// obviously invalid cases early so clients get fast, friendly feedback
// instead of a raw constraint-violation error.
func validTiersMessage(accountType string, tiers []store.YieldTier) bool {
	if accountType != "debit" {
		return len(tiers) == 0
	}
	if len(tiers) == 0 {
		return true
	}
	if len(tiers) > 8 {
		return false
	}
	var previous int64
	for i, tier := range tiers {
		if tier.AnnualYieldBps < 0 || tier.AnnualYieldBps > store.MaxAnnualYieldBps {
			return false
		}
		if tier.UpToCents == nil {
			return i == len(tiers)-1
		}
		if *tier.UpToCents <= previous {
			return false
		}
		previous = *tier.UpToCents
	}
	return false
}

func validateAccountInput(in store.AccountInput) string {
	if strings.TrimSpace(in.Name) == "" {
		return "name is required"
	}
	if in.Type != "debit" && in.Type != "credit" {
		return "type must be 'debit' or 'credit'"
	}
	if in.Institution != "" && strings.TrimSpace(in.Institution) == "" {
		return "institution cannot be blank whitespace"
	}
	if !store.ValidAccountLast4(in.Last4) {
		return "last4 must be 4 digits or empty"
	}
	if in.Color != nil && !store.ValidAccountColor(*in.Color) {
		return "color must be one of: black, navy, forest, plum, wine"
	}
	if in.Currency != "MXN" && in.Currency != "USD" {
		return "currency must be 'MXN' or 'USD'"
	}
	if in.AnnualYieldBps != nil &&
		(in.Type != "debit" || *in.AnnualYieldBps < 0 || *in.AnnualYieldBps > store.MaxAnnualYieldBps) {
		return "annualYieldBps must be between 0 and 10000 and only applies to debit accounts"
	}
	if !validTiersMessage(in.Type, in.AnnualYieldTiers) {
		return "annualYieldTiers must be a ladder of 1-8 bands with increasing positive upToCents in cents, rates between 0 and 10000, and an uncapped final band"
	}
	if in.Type == "debit" {
		if in.BalanceCents == nil {
			return "balance is required for debit accounts"
		}
		if in.CreditLimitCents != nil || in.AvailableCreditCents != nil ||
			in.StatementCutDay != nil || in.PaymentDueDay != nil {
			return "debit accounts cannot set credit fields"
		}
	}
	if in.Type == "credit" {
		if in.BalanceCents != nil {
			return "credit accounts cannot set balance"
		}
		if in.CreditLimitCents == nil || in.AvailableCreditCents == nil {
			return "creditLimit and availableCredit are required for credit accounts"
		}
	}
	return ""
}

func validateAccountPatch(patch store.AccountPatch) string {
	if patch.Name != nil && strings.TrimSpace(*patch.Name) == "" {
		return "name cannot be blank"
	}
	if patch.Institution.Set && patch.Institution.Value != nil &&
		*patch.Institution.Value != "" && strings.TrimSpace(*patch.Institution.Value) == "" {
		return "institution cannot be blank whitespace"
	}
	if patch.Last4.Set && patch.Last4.Value != nil && !store.ValidAccountLast4(*patch.Last4.Value) {
		return "last4 must be 4 digits or empty"
	}
	if patch.Color.Set && patch.Color.Value != nil && !store.ValidAccountColor(*patch.Color.Value) {
		return "color must be one of: black, navy, forest, plum, wine"
	}
	if patch.Currency != nil && *patch.Currency != "MXN" && *patch.Currency != "USD" {
		return "currency must be 'MXN' or 'USD'"
	}
	return ""
}
