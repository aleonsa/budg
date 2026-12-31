package httpapi_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	"github.com/aleonsa/budg/backend/internal/httpapi"
	"github.com/aleonsa/budg/backend/internal/store"
)

// stubAccountStore is an in-memory AccountStore for handler tests.
type stubAccountStore struct {
	listErr         error
	createErr       error
	updateErr       error
	enableErr       error
	reconcileErr    error
	deleteErr       error
	listResult      []store.Account
	createInput     store.AccountInput
	updateID        string
	updatePatch     store.AccountPatch
	enableID        string
	enableAmount    int64
	reconcileID     string
	reconcileAmount int64
	deleteID        string
	createResult    store.Account
	updateResult    store.Account
	enableResult    store.Account
	reconcileResult store.Account
}

func (s *stubAccountStore) List(_ context.Context, _ string) ([]store.Account, error) {
	return s.listResult, s.listErr
}

func (s *stubAccountStore) Create(_ context.Context, _ string, in store.AccountInput) (store.Account, error) {
	s.createInput = in
	return s.createResult, s.createErr
}

func (s *stubAccountStore) Update(_ context.Context, _, id string, patch store.AccountPatch) (store.Account, error) {
	s.updateID = id
	s.updatePatch = patch
	return s.updateResult, s.updateErr
}

func (s *stubAccountStore) EnableBalanceTracking(_ context.Context, _, id string, currentAmount int64) (store.Account, error) {
	s.enableID = id
	s.enableAmount = currentAmount
	return s.enableResult, s.enableErr
}

func (s *stubAccountStore) ReconcileBalance(_ context.Context, _, id string, currentAmount int64) (store.Account, error) {
	s.reconcileID = id
	s.reconcileAmount = currentAmount
	return s.reconcileResult, s.reconcileErr
}

func (s *stubAccountStore) Delete(_ context.Context, _, id string) error {
	s.deleteID = id
	return s.deleteErr
}

func newAccountsRouter(stub AccountStoreForTest) http.Handler {
	return httpapi.NewRouter(httpapi.Options{
		Database:       readyDatabase(),
		AuthMiddleware: authenticatedMiddleware,
		Accounts:       stub,
	})
}

// Alias so we don't leak the unexported interface into the public API.
type AccountStoreForTest = httpapi.AccountStore

func TestListAccountsReturnsData(t *testing.T) {
	t.Parallel()
	balance := int64(1845000)
	stub := &stubAccountStore{
		listResult: []store.Account{
			{ID: "acc-1", UserID: "user-1", Name: "Nómina", Type: "debit", Institution: "BBVA", Last4: "4521", Currency: "MXN", BalanceCents: &balance, IsActive: true},
		},
	}
	router := newAccountsRouter(stub)

	rec := doRequest(router, http.MethodGet, "/v1/accounts", "")

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body struct {
		Data []store.Account `json:"data"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if len(body.Data) != 1 || body.Data[0].ID != "acc-1" {
		t.Fatalf("data = %+v, want [acc-1]", body.Data)
	}
}

func TestListAccountsReportsInternalError(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{listErr: errors.New("connection lost")}
	router := newAccountsRouter(stub)

	rec := doRequest(router, http.MethodGet, "/v1/accounts", "")

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
}

func TestCreateAccountPersistsAndReturnsCreated(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{
		createResult: store.Account{
			ID: "acc-new", UserID: "user-1", Name: "Nómina", Type: "debit",
			Institution: "BBVA", Last4: "4521", Currency: "MXN", IsActive: true,
		},
	}
	router := newAccountsRouter(stub)

	body := `{"name":"Nómina","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1845000}`
	rec := doRequest(router, http.MethodPost, "/v1/accounts", body)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body=%s)", rec.Code, rec.Body.String())
	}
	if stub.createInput.Name != "Nómina" || stub.createInput.Type != "debit" {
		t.Fatalf("captured input = %+v", stub.createInput)
	}
	if stub.createInput.BalanceCents == nil || *stub.createInput.BalanceCents != 1845000 {
		t.Fatalf("captured balance = %+v, want 1845000", stub.createInput.BalanceCents)
	}
	if !stub.createInput.TrackBalance {
		t.Fatal("created account must start with balance tracking enabled")
	}
	var got store.Account
	if err := json.NewDecoder(rec.Body).Decode(&got); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if got.ID != "acc-new" {
		t.Fatalf("id = %q, want acc-new", got.ID)
	}
}

func TestCreateAccountAcceptsYieldTiers(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{createResult: store.Account{ID: "acc-new"}}
	router := newAccountsRouter(stub)
	body := `{"name":"Ahorro","type":"debit","institution":"Nu","last4":"0001","currency":"MXN","balance":5000000,"annualYieldTiers":[{"upToCents":2500000,"annualYieldBps":1500},{"upToCents":null,"annualYieldBps":700}]}`

	rec := doRequest(router, http.MethodPost, "/v1/accounts", body)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body=%s)", rec.Code, rec.Body.String())
	}
	if len(stub.createInput.AnnualYieldTiers) != 2 ||
		stub.createInput.AnnualYieldTiers[0].UpToCents == nil ||
		*stub.createInput.AnnualYieldTiers[0].UpToCents != 2_500_000 ||
		stub.createInput.AnnualYieldTiers[1].UpToCents != nil {
		t.Fatalf("captured tiers = %+v", stub.createInput.AnnualYieldTiers)
	}
}

func TestCreateAccountAcceptsOptionalMetadataAndColor(t *testing.T) {
	t.Parallel()
	color := "navy"
	stub := &stubAccountStore{
		createResult: store.Account{
			ID: "acc-opt", UserID: "user-1", Name: "Viajes", Type: "debit",
			Institution: "", Last4: "", Color: &color, Currency: "MXN", IsActive: true,
		},
	}
	router := newAccountsRouter(stub)

	body := `{"name":"Viajes","type":"debit","currency":"MXN","balance":200000,"color":"navy"}`
	rec := doRequest(router, http.MethodPost, "/v1/accounts", body)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body=%s)", rec.Code, rec.Body.String())
	}
	if stub.createInput.Institution != "" || stub.createInput.Last4 != "" {
		t.Fatalf("institution/last4 = %q/%q, want empty strings", stub.createInput.Institution, stub.createInput.Last4)
	}
	if stub.createInput.Color == nil || *stub.createInput.Color != "navy" {
		t.Fatalf("captured color = %v, want navy", stub.createInput.Color)
	}
	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode raw: %v", err)
	}
	if raw["institution"] != "" || raw["last4"] != "" || raw["color"] != "navy" {
		t.Fatalf("response shape = %+v, want institution=\"\" last4=\"\" color=\"navy\"", raw)
	}
}

func TestCreateAccountAcceptsExplicitNullMetadataAndColor(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{
		createResult: store.Account{
			ID: "acc-null", UserID: "user-1", Name: "Ahorro", Type: "debit",
			Institution: "", Last4: "", Color: nil, Currency: "MXN", IsActive: true,
		},
	}
	router := newAccountsRouter(stub)

	body := `{"name":"Ahorro","type":"debit","institution":null,"last4":null,"color":null,"currency":"MXN","balance":0}`
	rec := doRequest(router, http.MethodPost, "/v1/accounts", body)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body=%s)", rec.Code, rec.Body.String())
	}
	if stub.createInput.Institution != "" || stub.createInput.Last4 != "" || stub.createInput.Color != nil {
		t.Fatalf("captured input = %+v", stub.createInput)
	}
	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode raw: %v", err)
	}
	colorVal, hasColor := raw["color"]
	if !hasColor || colorVal != nil {
		t.Fatalf("color field = (%v, exists=%v), want explicit null", colorVal, hasColor)
	}
}

func TestCreateAccountRejectsInvalidPayload(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{}
	router := newAccountsRouter(stub)

	cases := []struct {
		name string
		body string
	}{
		{"malformed json", `{"name":`},
		{"missing name", `{"type":"debit","institution":"BBVA","last4":"4521","currency":"MXN"}`},
		{"bad type", `{"name":"X","type":"savings","institution":"BBVA","last4":"4521","currency":"MXN"}`},
		{"whitespace institution", `{"name":"X","type":"debit","institution":"   ","last4":"4521","currency":"MXN","balance":1000}`},
		{"bad last4 letters", `{"name":"X","type":"debit","institution":"BBVA","last4":"45AB","currency":"MXN","balance":1000}`},
		{"bad last4 length", `{"name":"X","type":"debit","institution":"BBVA","last4":"451","currency":"MXN","balance":1000}`},
		{"bad color", `{"name":"X","type":"debit","currency":"MXN","balance":1000,"color":"purple"}`},
		{"empty color", `{"name":"X","type":"debit","currency":"MXN","balance":1000,"color":""}`},
		{"bad currency", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"EUR"}`},
		{"debit without balance", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN"}`},
		{"debit with credit field", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","creditLimit":1000}`},
		{"credit with balance", `{"name":"X","type":"credit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000}`},
		{"credit without limit", `{"name":"X","type":"credit","institution":"BBVA","last4":"4521","currency":"MXN","availableCredit":1000}`},
		{"credit without available credit", `{"name":"X","type":"credit","institution":"BBVA","last4":"4521","currency":"MXN","creditLimit":1000}`},
		{"credit with yield tiers", `{"name":"X","type":"credit","institution":"BBVA","last4":"4521","currency":"MXN","creditLimit":1000,"availableCredit":1000,"annualYieldTiers":[{"upToCents":null,"annualYieldBps":1000}]}`},
		{"capped final yield tier", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"upToCents":1000,"annualYieldBps":1000}]}`},
		{"descending yield caps", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"upToCents":2000,"annualYieldBps":1000},{"upToCents":1000,"annualYieldBps":900},{"upToCents":null,"annualYieldBps":800}]}`},
		{"yield rate above maximum", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"upToCents":null,"annualYieldBps":10001}]}`},
		{"yield tier without rate", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"upToCents":null}]}`},
		{"yield tier with null rate", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"upToCents":null,"annualYieldBps":null}]}`},
		{"yield tier without cap", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"annualYieldBps":1000}]}`},
		{"yield tier with unknown field", `{"name":"X","type":"debit","institution":"BBVA","last4":"4521","currency":"MXN","balance":1000,"annualYieldTiers":[{"upToCents":null,"annualYieldBps":1000,"extra":true}]}`},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rec := doRequest(router, http.MethodPost, "/v1/accounts", tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 for %s (body=%s)", rec.Code, tc.name, rec.Body.String())
			}
		})
	}
}

func TestUpdateAccountAppliesPatchAndReturnsUpdated(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{
		updateResult: store.Account{ID: "acc-1", Name: "Renamed"},
	}
	router := newAccountsRouter(stub)

	body := `{"name":"  Renamed  ","isActive":false}`
	rec := doRequest(router, http.MethodPatch, "/v1/accounts/acc-1", body)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	if stub.updateID != "acc-1" {
		t.Fatalf("captured id = %q, want acc-1", stub.updateID)
	}
	if stub.updatePatch.Name == nil || *stub.updatePatch.Name != "Renamed" {
		t.Fatalf("captured name patch = %+v, want trimmed \"Renamed\"", stub.updatePatch.Name)
	}
	if stub.updatePatch.IsActive == nil || *stub.updatePatch.IsActive != false {
		t.Fatalf("captured isActive patch = %+v", stub.updatePatch.IsActive)
	}
}

func TestUpdateAccountClearsNullableFieldExplicitly(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{updateResult: store.Account{ID: "acc-1"}}
	router := newAccountsRouter(stub)

	// Explicit null clears statementCutDay; omitted fields stay untouched.
	body := `{"statementCutDay":null,"annualYieldTiers":null}`
	rec := doRequest(router, http.MethodPatch, "/v1/accounts/acc-1", body)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	if !stub.updatePatch.StatementCutDay.Set {
		t.Fatal("statementCutDay patch presence not captured, want Set=true for explicit null")
	}
	if stub.updatePatch.StatementCutDay.Value != nil {
		t.Fatalf("statementCutDay value = %v, want nil (explicit clear)", *stub.updatePatch.StatementCutDay.Value)
	}
	if !stub.updatePatch.AnnualYieldTiers.Set || stub.updatePatch.AnnualYieldTiers.Value != nil {
		t.Fatalf("annualYieldTiers patch = %+v, want explicit clear", stub.updatePatch.AnnualYieldTiers)
	}
}

// TestUpdateAccountOmittedFieldLeavesItUnset proves the other half: a body
// that never mentions a nullable field must leave Set false.
func TestUpdateAccountOmittedFieldLeavesItUnset(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{updateResult: store.Account{ID: "acc-1"}}
	router := newAccountsRouter(stub)

	rec := doRequest(router, http.MethodPatch, "/v1/accounts/acc-1", `{"name":"Renamed"}`)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	if stub.updatePatch.StatementCutDay.Set {
		t.Fatalf("statementCutDay patch = %+v, want Set=false when omitted", stub.updatePatch.StatementCutDay)
	}
	if stub.updatePatch.BalanceCents.Set {
		t.Fatalf("balance patch = %+v, want Set=false when omitted", stub.updatePatch.BalanceCents)
	}
	if stub.updatePatch.Color.Set {
		t.Fatalf("color patch = %+v, want Set=false when omitted", stub.updatePatch.Color)
	}
	if stub.updatePatch.Institution.Set || stub.updatePatch.Last4.Set {
		t.Fatalf("institution/last4 patch = %+v/%+v, want Set=false when omitted", stub.updatePatch.Institution, stub.updatePatch.Last4)
	}
}

func TestUpdateAccountColorAndMetadataValidation(t *testing.T) {
	t.Parallel()

	t.Run("sets color and clears optional metadata", func(t *testing.T) {
		t.Parallel()
		stub := &stubAccountStore{updateResult: store.Account{ID: "acc-1"}}
		rec := doRequest(newAccountsRouter(stub), http.MethodPatch, "/v1/accounts/acc-1", `{"color":"forest","institution":"","last4":null}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		if !stub.updatePatch.Color.Set || stub.updatePatch.Color.Value == nil || *stub.updatePatch.Color.Value != "forest" {
			t.Fatalf("color patch = %+v, want forest", stub.updatePatch.Color)
		}
		if !stub.updatePatch.Institution.Set || !stub.updatePatch.Last4.Set {
			t.Fatalf("institution/last4 patches not marked Set: %+v / %+v", stub.updatePatch.Institution, stub.updatePatch.Last4)
		}
	})

	t.Run("clears color with explicit null", func(t *testing.T) {
		t.Parallel()
		stub := &stubAccountStore{updateResult: store.Account{ID: "acc-1"}}
		rec := doRequest(newAccountsRouter(stub), http.MethodPatch, "/v1/accounts/acc-1", `{"color":null}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		if !stub.updatePatch.Color.Set || stub.updatePatch.Color.Value != nil {
			t.Fatalf("color patch = %+v, want explicit null", stub.updatePatch.Color)
		}
	})

	badBodies := []struct {
		name string
		body string
	}{
		{"invalid color", `{"color":"purple"}`},
		{"empty color", `{"color":""}`},
		{"invalid last4", `{"last4":"12"}`},
		{"whitespace institution", `{"institution":"   "}`},
		{"blank name", `{"name":"   "}`},
	}
	for _, tc := range badBodies {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			stub := &stubAccountStore{}
			rec := doRequest(newAccountsRouter(stub), http.MethodPatch, "/v1/accounts/acc-1", tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 for %s (body=%s)", rec.Code, tc.name, rec.Body.String())
			}
		})
	}
}

func TestUpdateAccountReportsNotFound(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{updateErr: store.ErrNotFound}
	router := newAccountsRouter(stub)

	rec := doRequest(router, http.MethodPatch, "/v1/accounts/missing", `{"name":"X"}`)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

func TestUpdateTrackedAccountBalanceReportsConflict(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{updateErr: store.ErrDirectBalancePatchForbidden}
	rec := doRequest(newAccountsRouter(stub), http.MethodPatch, "/v1/accounts/acc-1", `{"balance":100}`)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 (body=%s)", rec.Code, rec.Body.String())
	}
}

func TestAccountBalanceTrackingEndpoints(t *testing.T) {
	t.Parallel()

	t.Run("enable", func(t *testing.T) {
		stub := &stubAccountStore{enableResult: store.Account{ID: "acc-1", BalanceTrackingEnabled: true}}
		rec := doRequest(newAccountsRouter(stub), http.MethodPost, "/v1/accounts/acc-1/balance-tracking", `{"currentAmount":12345}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		if stub.enableID != "acc-1" || stub.enableAmount != 12345 {
			t.Fatalf("captured enable = (%q, %d)", stub.enableID, stub.enableAmount)
		}
	})

	t.Run("reconcile", func(t *testing.T) {
		stub := &stubAccountStore{reconcileResult: store.Account{ID: "acc-2", BalanceTrackingEnabled: true}}
		rec := doRequest(newAccountsRouter(stub), http.MethodPost, "/v1/accounts/acc-2/reconcile-balance", `{"currentAmount":0}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		if stub.reconcileID != "acc-2" || stub.reconcileAmount != 0 {
			t.Fatalf("captured reconcile = (%q, %d)", stub.reconcileID, stub.reconcileAmount)
		}
	})
}

func TestAccountBalanceTrackingEndpointErrors(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		path       string
		body       string
		stub       *stubAccountStore
		wantStatus int
	}{
		{"missing amount", "/v1/accounts/acc-1/balance-tracking", `{}`, &stubAccountStore{}, http.StatusBadRequest},
		{"not found", "/v1/accounts/acc-1/balance-tracking", `{"currentAmount":1}`, &stubAccountStore{enableErr: store.ErrNotFound}, http.StatusNotFound},
		{"already enabled", "/v1/accounts/acc-1/balance-tracking", `{"currentAmount":1}`, &stubAccountStore{enableErr: store.ErrBalanceTrackingAlreadyEnabled}, http.StatusConflict},
		{"reconcile disabled", "/v1/accounts/acc-1/reconcile-balance", `{"currentAmount":1}`, &stubAccountStore{reconcileErr: store.ErrBalanceTrackingNotEnabled}, http.StatusConflict},
		{"invalid shape", "/v1/accounts/acc-1/balance-tracking", `{"currentAmount":1}`, &stubAccountStore{enableErr: store.ErrInvalidAccountShape}, http.StatusBadRequest},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rec := doRequest(newAccountsRouter(tc.stub), http.MethodPost, tc.path, tc.body)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (body=%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
		})
	}
}

func TestDeleteAccountReturnsNoContent(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{}
	router := newAccountsRouter(stub)

	rec := doRequest(router, http.MethodDelete, "/v1/accounts/acc-1", "")

	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", rec.Code)
	}
	if stub.deleteID != "acc-1" {
		t.Fatalf("captured id = %q, want acc-1", stub.deleteID)
	}
}

func TestDeleteAccountReportsNotFound(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{deleteErr: store.ErrNotFound}
	router := newAccountsRouter(stub)

	rec := doRequest(router, http.MethodDelete, "/v1/accounts/missing", "")

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

func TestAccountsRejectUnauthenticatedRequests(t *testing.T) {
	t.Parallel()
	stub := &stubAccountStore{}
	// No auth middleware wired.
	router := httpapi.NewRouter(httpapi.Options{
		Database: readyDatabase(),
		Accounts: stub,
	})

	rec := doRequest(router, http.MethodGet, "/v1/accounts", "")

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}
