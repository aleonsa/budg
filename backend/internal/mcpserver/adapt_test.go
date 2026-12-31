package mcpserver

import (
	"encoding/json"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aleonsa/budg/backend/internal/agent"
	"github.com/aleonsa/budg/backend/internal/store"
)

func int64Ptr(v int64) *int64 { return &v }

func TestParsePesosToCents(t *testing.T) {
	pos := int64Ptr(1)
	nonNeg := int64Ptr(0)

	valid := []struct {
		name string
		raw  string
		min  *int64
		want int64
	}{
		{"whole", "250", pos, 25000},
		{"one decimal", "250.5", pos, 25050},
		{"two decimals", "250.50", pos, 25050},
		{"one cent", "0.01", pos, 1},
		{"leading dot two decimals", ".50", pos, 50},
		{"leading dot one decimal", ".5", pos, 50},
		{"negative leading dot", "-.50", nil, -50},
		{"trimmed", "  12.34 ", pos, 1234},
		{"zero allowed when min 0", "0", nonNeg, 0},
		{"zero decimals allowed when min 0", "0.00", nonNeg, 0},
		{"negative allowed when no min", "-250.50", nil, -25050},
		{"max int64 exact", "92233720368547758.07", nil, math.MaxInt64},
		{"min int64 exact", "-92233720368547758.08", nil, math.MinInt64},
	}
	for _, tc := range valid {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parsePesosToCents(tc.raw, tc.min)
			if err != nil {
				t.Fatalf("parsePesosToCents(%q) unexpected error: %v", tc.raw, err)
			}
			if got != tc.want {
				t.Fatalf("parsePesosToCents(%q) = %d, want %d", tc.raw, got, tc.want)
			}
		})
	}

	invalid := []struct {
		name string
		raw  string
		min  *int64
	}{
		{"empty", "", pos},
		{"whitespace", "   ", pos},
		{"three decimals", "250.505", pos},
		{"three trailing zeros", "250.500", pos},
		{"trailing dot", "250.", pos},
		{"bare dot", ".", pos},
		{"leading dot three decimals", ".505", pos},
		{"currency symbol", "$250.50", pos},
		{"thousands comma", "1,250.50", pos},
		{"plus sign", "+250.50", pos},
		{"scientific", "1e2", pos},
		{"letters", "abc", pos},
		{"two dots", "1.2.3", pos},
		{"zero rejected for min 1", "0", pos},
		{"zero cents rejected for min 1", "0.00", pos},
		{"negative rejected for min 1", "-10.00", pos},
		{"negative rejected for min 0", "-0.01", nonNeg},
		{"negative zero rejected for min 0", "-0", nonNeg},
		{"positive overflow", "92233720368547758.08", nil},
		{"negative overflow", "-92233720368547758.09", nil},
		{"huge overflow", "99999999999999999999", nil},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			if got, err := parsePesosToCents(tc.raw, tc.min); err == nil {
				t.Fatalf("parsePesosToCents(%q) = %d, want error", tc.raw, got)
			}
		})
	}
}

func TestFormatCents(t *testing.T) {
	cases := map[int64]string{
		0:             "$0.00",
		1:             "$0.01",
		50:            "$0.50",
		25050:         "$250.50",
		150000:        "$1500.00",
		-25050:        "-$250.50",
		-5:            "-$0.05",
		math.MinInt64: "-$92233720368547758.08",
	}
	for cents, want := range cases {
		if got := formatCents(cents); got != want {
			t.Errorf("formatCents(%d) = %q, want %q", cents, got, want)
		}
	}
}

func TestNormalizeRef(t *testing.T) {
	cases := map[string]string{
		"Nómina":           "nomina",
		"No\u0301mina":     "nomina", // NFD combining acute accent
		"  BANAMEX  Oró  ": "banamex oro",
		"Alimentación":     "alimentacion",
		"Año Nuevo":        "ano nuevo",
		"Crédito Pingüino": "credito pinguino",
	}
	for in, want := range cases {
		if got := normalizeRef(in); got != want {
			t.Errorf("normalizeRef(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestResolveAccountRef(t *testing.T) {
	accounts := []store.Account{
		{ID: "90405133-59ae-408a-9ebf-c56ac82f3437", Name: "Nómina", Last4: "1234", Type: "debit", Institution: "BBVA", IsActive: true},
		{ID: "a1111111-1111-4111-8111-111111111111", Name: "Banamex Oro", Last4: "4915", Type: "credit", Institution: "Banamex", IsActive: true},
		{ID: "b2222222-2222-4222-8222-222222222222", Name: "Banamex Clásica", Last4: "4915", Type: "credit", Institution: "Banamex", IsActive: true},
	}

	// Exact UUID (case-insensitive)
	if id, errRes := resolveAccountRef("accountId", "90405133-59AE-408A-9EBF-C56AC82F3437", accounts); errRes != nil || id != accounts[0].ID {
		t.Fatalf("UUID lookup: id=%q err=%+v", id, errRes)
	}
	// Accent/case-insensitive name
	if id, errRes := resolveAccountRef("accountId", "  nomina ", accounts); errRes != nil || id != accounts[0].ID {
		t.Fatalf("name lookup: id=%q err=%+v", id, errRes)
	}
	// Unique last4 (plain and with non-digit prefixes like * or x)
	for _, ref := range []string{"1234", "*1234", "x1234", "****-1234"} {
		if id, errRes := resolveAccountRef("accountId", ref, accounts); errRes != nil || id != accounts[0].ID {
			t.Fatalf("last4 lookup %q: id=%q err=%+v", ref, id, errRes)
		}
	}

	// Active account preferred when an inactive account shares the same name or last4
	withInactive := []store.Account{
		{ID: "a1111111-1111-4111-8111-111111111111", Name: "Banamex Oro", Last4: "4915", Type: "credit", IsActive: true},
		{ID: "b2222222-2222-4222-8222-222222222222", Name: "Banamex Oro", Last4: "4915", Type: "credit", IsActive: false},
		{ID: "c3333333-3333-4333-8333-333333333333", Name: "Cerrada Única", Last4: "9999", Type: "debit", IsActive: false},
	}
	if id, errRes := resolveAccountRef("accountId", "banamex oro", withInactive); errRes != nil || id != withInactive[0].ID {
		t.Fatalf("active preference by name: id=%q err=%+v", id, errRes)
	}
	if id, errRes := resolveAccountRef("accountId", "*4915", withInactive); errRes != nil || id != withInactive[0].ID {
		t.Fatalf("active preference by last4: id=%q err=%+v", id, errRes)
	}
	// Single inactive match still resolves (e.g. searching historical transactions).
	if id, errRes := resolveAccountRef("accountId", "cerrada unica", withInactive); errRes != nil || id != withInactive[2].ID {
		t.Fatalf("single inactive match: id=%q err=%+v", id, errRes)
	}
	// Two inactive accounts with the same name remain ambiguous.
	twoInactive := []store.Account{
		{ID: "b2222222-2222-4222-8222-222222222222", Name: "Vieja", Last4: "8888", Type: "credit", IsActive: false},
		{ID: "c3333333-3333-4333-8333-333333333333", Name: "Vieja", Last4: "7777", Type: "credit", IsActive: false},
	}
	if _, errRes := resolveAccountRef("accountId", "vieja", twoInactive); errRes == nil {
		t.Fatal("expected ambiguity error when two inactive accounts share a name")
	} else {
		assertCandidatesError(t, *errRes, 2, "list_accounts")
	}

	// Ambiguous active last4 -> error with both candidates and nextActions
	if _, errRes := resolveAccountRef("accountId", "*4915", accounts); errRes == nil {
		t.Fatal("expected ambiguity error for duplicate active last4")
	} else {
		assertCandidatesError(t, *errRes, 2, "list_accounts")
	}

	// Partial match ("Banamex") -> not resolved blindly; returns candidates and nextActions
	if _, errRes := resolveAccountRef("accountId", "Banamex", accounts); errRes == nil {
		t.Fatal("expected error for partial account name")
	} else {
		assertCandidatesError(t, *errRes, 2, "list_accounts")
	}

	// Non-existent account -> error with available accounts as candidates and nextActions
	if _, errRes := resolveAccountRef("accountId", "Inexistente", accounts); errRes == nil {
		t.Fatal("expected error for unknown account")
	} else {
		assertCandidatesError(t, *errRes, 3, "list_accounts")
	}
}

func TestResolveCategoryRef(t *testing.T) {
	categories := []store.Category{
		{ID: "c1111111-1111-4111-8111-111111111111", Name: "Alimentación", Kind: "expense"},
		{ID: "c2222222-2222-4222-8222-222222222222", Name: "Otros", Kind: "expense"},
		{ID: "c3333333-3333-4333-8333-333333333333", Name: "Otros", Kind: "income"},
	}

	if id, errRes := resolveCategoryRef("categoryId", "alimentacion", categories); errRes != nil || id != categories[0].ID {
		t.Fatalf("category name lookup: id=%q err=%+v", id, errRes)
	}
	if id, errRes := resolveCategoryRef("categoryId", categories[0].ID, categories); errRes != nil || id != categories[0].ID {
		t.Fatalf("category UUID lookup: id=%q err=%+v", id, errRes)
	}
	if _, errRes := resolveCategoryRef("categoryId", "otros", categories); errRes == nil {
		t.Fatal("expected ambiguity error for duplicate category name")
	} else {
		assertCandidatesError(t, *errRes, 2, "list_categories")
	}
	if _, errRes := resolveCategoryRef("categoryId", "Desconocida", categories); errRes == nil {
		t.Fatal("expected error for unknown category")
	} else {
		assertCandidatesError(t, *errRes, 3, "list_categories")
	}
}

func assertCandidatesError(t *testing.T, res agent.ToolResult, wantCandidates int, wantActionSubstr string) {
	t.Helper()
	if res.Status != agent.ToolStatusError {
		t.Fatalf("status = %q, want error", res.Status)
	}
	var payload struct {
		Candidates []map[string]any `json:"candidates"`
	}
	if err := json.Unmarshal(res.Data, &payload); err != nil {
		t.Fatalf("unmarshal error data: %v (%s)", err, string(res.Data))
	}
	if len(payload.Candidates) != wantCandidates {
		t.Fatalf("candidates = %d, want %d (%s)", len(payload.Candidates), wantCandidates, string(res.Data))
	}
	if len(res.NextActions) == 0 || !strings.Contains(strings.Join(res.NextActions, " "), wantActionSubstr) {
		t.Fatalf("nextActions = %v, want to mention %q", res.NextActions, wantActionSubstr)
	}
}

func TestEnrichResultAddsFormattedAmountsAndNextActions(t *testing.T) {
	raw := json.RawMessage(`{"totalCents":25050,"monthlyOutflowCentsApprox":100000,"items":[{"amountCents":5000},{"amountCents":-1234}]}`)
	got, err := enrichResult("search_transactions", agent.ToolResult{
		Status:      agent.ToolStatusSuccess,
		Summary:     "2 movimientos",
		Data:        raw,
		NextActions: []string{},
	})
	if err != nil {
		t.Fatal(err)
	}
	var data map[string]any
	if err := json.Unmarshal(got.Data, &data); err != nil {
		t.Fatal(err)
	}
	if data["totalCents"] != float64(25050) || data["total"] != "$250.50" {
		t.Fatalf("unexpected total enrichment: %+v", data)
	}
	if data["monthlyOutflowCentsApprox"] != float64(100000) || data["monthlyOutflowApprox"] != "$1000.00" {
		t.Fatalf("unexpected monthlyOutflow enrichment: %+v", data)
	}
	items := data["items"].([]any)
	first := items[0].(map[string]any)
	second := items[1].(map[string]any)
	if first["amountCents"] != float64(5000) || first["amount"] != "$50.00" {
		t.Fatalf("unexpected first item: %+v", first)
	}
	if second["amountCents"] != float64(-1234) || second["amount"] != "-$12.34" {
		t.Fatalf("unexpected second item: %+v", second)
	}

	// Error without nextActions receives a concrete action.
	errRes, err := enrichResult("delete_transaction", agent.ToolResult{
		Status:      agent.ToolStatusError,
		Summary:     "El movimiento indicado no existe.",
		NextActions: []string{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(errRes.NextActions) == 0 || !strings.Contains(errRes.NextActions[0], "search_transactions") {
		t.Fatalf("expected concrete nextAction for missing transaction, got %v", errRes.NextActions)
	}
}

func TestEveryAgentToolIsClassifiedAndDescribed(t *testing.T) {
	confirmer, err := agent.NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	a := &adapter{opts: Options{
		Store:        &fakeStore{},
		Confirmer:    confirmer,
		UserID:       testUserID,
		EnableWrites: true,
		Location:     time.UTC,
		Now:          func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) },
	}}
	reads, writes, err := a.registries()
	if err != nil {
		t.Fatal(err)
	}
	for _, def := range append(reads.Definitions(), writes.Definitions()...) {
		group, ok := toolToolset[def.Name]
		if !ok {
			t.Errorf("agent tool %q is missing from toolToolset map", def.Name)
		}
		if _, valid := validToolsets[group]; !valid {
			t.Errorf("agent tool %q maps to unknown toolset %q", def.Name, group)
		}
		desc, ok := toolDescriptions[def.Name]
		if !ok || !strings.Contains(desc, "Ejemplo:") {
			t.Errorf("agent tool %q must have a short Spanish description with an example in toolDescriptions", def.Name)
		}
	}
	// Pre-mapped change-log tools from PR 1 must belong to core.
	for _, name := range []string{"list_recent_changes", "undo_change"} {
		if got := toolToolset[name]; got != ToolsetCore {
			t.Errorf("%q toolset = %q, want %q", name, got, ToolsetCore)
		}
	}
}

func TestDecodeAmountText(t *testing.T) {
	valid := map[string]string{
		`"250.50"`: "250.50",
		`".50"`:    ".50",
		`250.5`:    "250.5",
		`50`:       "50",
		`-10.25`:   "-10.25",
	}
	for raw, want := range valid {
		got, ok := decodeAmountText(json.RawMessage(raw))
		if !ok || got != want {
			t.Errorf("decodeAmountText(%s) = (%q, %v), want (%q, true)", raw, got, ok, want)
		}
	}
	for _, raw := range []string{`true`, `false`, `{}`, `[]`} {
		if got, ok := decodeAmountText(json.RawMessage(raw)); ok {
			t.Errorf("decodeAmountText(%s) = (%q, true), want false", raw, got)
		}
	}
}

func TestFullReplacementUpdateSchemas(t *testing.T) {
	confirmer, err := agent.NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	a := &adapter{opts: Options{
		Store:        &fakeStore{},
		Confirmer:    confirmer,
		UserID:       testUserID,
		EnableWrites: true,
		Location:     time.UTC,
		Now:          func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) },
	}}
	_, writes, err := a.registries()
	if err != nil {
		t.Fatal(err)
	}
	defs := make(map[string]agent.ToolDefinition)
	for _, d := range writes.Definitions() {
		defs[d.Name] = d
	}

	// Full-replacement updates must keep nullable fields in required, explain
	// "null para dejarlo vacío", tell the model to query list_* first, and
	// include categoryId/merchant where applicable in their examples.
	fullUpdates := map[string]struct {
		wantRequired []string
		wantListTool string
		wantExamples []string
	}{
		"update_recurring_transaction": {
			wantRequired: []string{"recurringId", "accountId", "categoryId", "description", "merchant", "amount", "frequency", "startDate", "isActive"},
			wantListTool: "list_recurring_transactions",
			wantExamples: []string{`"categoryId"`, `"merchant"`},
		},
		"update_msi_purchase": {
			wantRequired: []string{"msiPurchaseId", "accountId", "categoryId", "description", "merchant", "totalAmount", "installmentCount", "startDate"},
			wantListTool: "list_msi_purchases",
			wantExamples: []string{`"categoryId"`, `"merchant"`},
		},
		"update_savings_goal": {
			wantRequired: []string{"goalId", "name", "targetAmount", "targetDate", "accountId", "order"},
			wantListTool: "list_savings_goals",
			wantExamples: []string{`"targetDate"`, `"accountId"`},
		},
		"update_budget": {
			wantRequired: []string{"budgetId", "categoryId", "amount", "period", "startDate"},
			wantListTool: "list_budgets",
			wantExamples: []string{`"categoryId"`},
		},
	}

	for name, tc := range fullUpdates {
		t.Run(name, func(t *testing.T) {
			spec, tool, err := buildMCPTool(defs[name], true)
			if err != nil {
				t.Fatal(err)
			}
			if !spec.fullReplace {
				t.Fatalf("%s must be marked fullReplace", name)
			}
			schema := tool.InputSchema.(map[string]any)
			req, _ := schema["required"].([]string)
			for _, field := range tc.wantRequired {
				if !slices.Contains(req, field) {
					t.Errorf("%s required = %v, missing %q", name, req, field)
				}
			}
			props := schema["properties"].(map[string]any)
			for _, nullableField := range []string{"categoryId", "merchant", "targetDate", "accountId"} {
				prop, ok := props[nullableField].(map[string]any)
				if !ok || !schemaAllowsNull(prop["type"]) {
					continue
				}
				desc, _ := prop["description"].(string)
				if !strings.Contains(strings.ToLower(desc), "usa null para dejarlo vacío") {
					t.Errorf("%s.%s description = %q, want 'usa null para dejarlo vacío'", name, nullableField, desc)
				}
				if strings.Contains(strings.ToLower(desc), "omítelo") {
					t.Errorf("%s.%s description must not invite omitting: %q", name, nullableField, desc)
				}
			}
			if !strings.Contains(tool.Description, tc.wantListTool) {
				t.Errorf("%s description must mention %q: %q", name, tc.wantListTool, tool.Description)
			}
			for _, snippet := range tc.wantExamples {
				if !strings.Contains(tool.Description, snippet) {
					t.Errorf("%s description example missing %s: %q", name, snippet, tool.Description)
				}
			}
		})
	}

	// Partial PATCH updates (update_transaction, update_account, update_category)
	// and creates keep nullable fields optional (omitting means unchanged/default).
	patchTools := map[string]struct {
		wantRequired []string
		wantOptional []string
	}{
		"create_transaction": {
			wantRequired: []string{"type", "amount", "accountId", "date", "description"},
			wantOptional: []string{"categoryId", "merchant", "transferToAccountId"},
		},
		"update_transaction": {
			wantRequired: []string{"transactionId"},
			wantOptional: []string{"amount", "categoryId", "date", "description", "merchant"},
		},
		"create_account": {
			wantRequired: []string{"name", "type", "currency"},
			wantOptional: []string{"institution", "last4", "color", "balance", "creditLimit", "availableCredit", "statementCutDay", "paymentDueDay", "annualYieldBps"},
		},
		"update_account": {
			wantRequired: []string{"accountId"},
			wantOptional: []string{"name", "institution", "last4", "color", "currency", "isActive", "creditLimit", "statementCutDay", "paymentDueDay", "annualYieldBps"},
		},
		"update_category": {
			wantRequired: []string{"categoryId"},
			wantOptional: []string{"name", "color", "icon", "parentId", "order"},
		},
	}
	for name, tc := range patchTools {
		spec, tool, err := buildMCPTool(defs[name], true)
		if err != nil {
			t.Fatal(err)
		}
		if spec.fullReplace {
			t.Errorf("%s must not be marked fullReplace", name)
		}
		schema := tool.InputSchema.(map[string]any)
		req, _ := schema["required"].([]string)
		for _, field := range tc.wantRequired {
			if !slices.Contains(req, field) {
				t.Errorf("%s required = %v, missing %q", name, req, field)
			}
		}
		for _, opt := range tc.wantOptional {
			if slices.Contains(req, opt) {
				t.Errorf("%s should keep nullable %q out of required: %v", name, opt, req)
			}
		}
	}
}

func TestFinanceToolsFieldTranslationSpecs(t *testing.T) {
	confirmer, err := agent.NewConfirmer([]byte("0123456789abcdef0123456789abcdef"), 5*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	a := &adapter{opts: Options{
		Store:        &fakeStore{},
		Confirmer:    confirmer,
		UserID:       testUserID,
		EnableWrites: true,
		Location:     time.UTC,
		Now:          func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) },
	}}
	reads, writes, err := a.registries()
	if err != nil {
		t.Fatal(err)
	}
	defs := make(map[string]struct {
		def      agent.ToolDefinition
		mutating bool
	})
	for _, d := range reads.Definitions() {
		defs[d.Name] = struct {
			def      agent.ToolDefinition
			mutating bool
		}{d, false}
	}
	for _, d := range writes.Definitions() {
		defs[d.Name] = struct {
			def      agent.ToolDefinition
			mutating bool
		}{d, true}
	}

	cases := map[string]struct {
		wantAmounts  map[string]string // mcpName -> agentName
		wantAccounts []string
		wantCategory []string
		wantPlainIDs []string // must NOT be resolved as account or category refs
	}{
		"list_credit_card_statements": {
			wantAccounts: []string{"accountId"},
		},
		"pay_credit_card": {
			wantAmounts:  map[string]string{"amount": "amountCents"},
			wantAccounts: []string{"fromAccountId", "creditCardAccountId"},
			wantPlainIDs: []string{"creditCardStatementId"},
		},
		"get_loan": {
			wantPlainIDs: []string{"loanId"},
		},
		"pay_loan_installment": {
			wantAmounts: map[string]string{
				"paidTotal":     "paidTotalCents",
				"paidPrincipal": "paidPrincipalCents",
				"paidInterest":  "paidInterestCents",
			},
			wantCategory: []string{"categoryId"},
			wantPlainIDs: []string{"loanId", "paymentId"},
		},
		"add_loan_extra_payment": {
			wantAmounts:  map[string]string{"amount": "amountCents"},
			wantCategory: []string{"categoryId"},
			wantPlainIDs: []string{"loanId"},
		},
		"create_account": {
			wantAmounts: map[string]string{
				"balance":         "balanceCents",
				"creditLimit":     "creditLimitCents",
				"availableCredit": "availableCreditCents",
			},
		},
		"update_account": {
			wantAmounts:  map[string]string{"creditLimit": "creditLimitCents"},
			wantAccounts: []string{"accountId"},
		},
		"reconcile_account_balance": {
			wantAmounts:  map[string]string{"currentAmount": "currentAmountCents"},
			wantAccounts: []string{"accountId"},
		},
		"create_category": {
			wantCategory: []string{"parentId"},
		},
		"update_category": {
			wantCategory: []string{"categoryId", "parentId"},
		},
		"undo_change": {
			wantPlainIDs: []string{"changeId"},
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			entry, ok := defs[name]
			if !ok {
				t.Fatalf("tool %q not registered in agent", name)
			}
			spec, _, err := buildMCPTool(entry.def, entry.mutating)
			if err != nil {
				t.Fatal(err)
			}
			if len(spec.amountFields) != len(tc.wantAmounts) {
				t.Fatalf("amountFields = %+v, want %+v", spec.amountFields, tc.wantAmounts)
			}
			for mcpField, agentField := range tc.wantAmounts {
				got, ok := spec.amountFields[mcpField]
				if !ok || got.agentField != agentField {
					t.Errorf("amountField[%q] = %+v (ok=%v), want agentField=%q", mcpField, got, ok, agentField)
				}
			}
			for _, field := range tc.wantAccounts {
				if _, ok := spec.accountFields[field]; !ok {
					t.Errorf("expected %q to be an account ref field", field)
				}
			}
			for _, field := range tc.wantCategory {
				if _, ok := spec.categoryFields[field]; !ok {
					t.Errorf("expected %q to be a category ref field", field)
				}
			}
			for _, field := range tc.wantPlainIDs {
				if _, ok := spec.knownFields[field]; !ok {
					t.Errorf("expected %q in knownFields", field)
				}
				if _, ok := spec.accountFields[field]; ok {
					t.Errorf("%q must NOT be resolved as an account ref", field)
				}
				if _, ok := spec.categoryFields[field]; ok {
					t.Errorf("%q must NOT be resolved as a category ref", field)
				}
			}
		})
	}
}
