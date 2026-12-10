package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aleonsa/budg/backend/internal/agent"
	"github.com/aleonsa/budg/backend/internal/store"
)

type amountFieldSpec struct {
	agentField string
	minCents   *int64
	nullable   bool
}

// toolSpec captures the bidirectional mapping between one MCP tool's
// small-model schema (pesos decimal strings, account/category names) and the
// underlying internal/agent tool schema (integer cents, UUIDs).
type toolSpec struct {
	name                string
	mutating            bool
	fullReplace         bool
	knownFields         map[string]struct{}
	requiredMCPFields   []string
	amountFields        map[string]amountFieldSpec
	accountFields       map[string]bool
	categoryFields      map[string]bool
	nullableAgentFields []string
}

// isFullReplacementUpdate reports whether a tool performs PUT-style full
// replacement where null clears a field (every update_* except the PATCH-style
// updates where null means "unchanged").
func isFullReplacementUpdate(name string) bool {
	if !strings.HasPrefix(name, "update_") {
		return false
	}
	switch name {
	case "update_transaction", "update_account", "update_category":
		return false
	default:
		return true
	}
}

func buildMCPTool(def agent.ToolDefinition, mutating bool) (toolSpec, *mcp.Tool, error) {
	var schema map[string]any
	dec := json.NewDecoder(bytes.NewReader(def.InputSchema))
	dec.UseNumber()
	if err := dec.Decode(&schema); err != nil {
		return toolSpec{}, nil, fmt.Errorf("tool %q input schema: %w", def.Name, err)
	}

	rawProps, _ := schema["properties"].(map[string]any)
	if mutating && rawProps == nil {
		return toolSpec{}, nil, fmt.Errorf("tool %q input schema has no properties", def.Name)
	}

	fullReplace := isFullReplacementUpdate(def.Name)
	spec := toolSpec{
		name:           def.Name,
		mutating:       mutating,
		fullReplace:    fullReplace,
		knownFields:    make(map[string]struct{}, len(rawProps)),
		amountFields:   make(map[string]amountFieldSpec),
		accountFields:  make(map[string]bool),
		categoryFields: make(map[string]bool),
	}

	newProps := make(map[string]any, len(rawProps)+1)
	agentToMCP := make(map[string]string, len(rawProps))
	nullableByAgent := make(map[string]bool, len(rawProps))

	for origName, rawProp := range rawProps {
		propMap, ok := rawProp.(map[string]any)
		if !ok {
			newProps[origName] = rawProp
			spec.knownFields[origName] = struct{}{}
			agentToMCP[origName] = origName
			continue
		}

		nullable := schemaAllowsNull(propMap["type"])
		if nullable {
			nullableByAgent[origName] = true
			spec.nullableAgentFields = append(spec.nullableAgentFields, origName)
		}

		if strings.HasSuffix(origName, "Cents") && len(origName) > len("Cents") && schemaIsInteger(propMap["type"]) {
			mcpName := strings.TrimSuffix(origName, "Cents")
			minCents := extractMinInt64(propMap["minimum"])
			spec.amountFields[mcpName] = amountFieldSpec{
				agentField: origName,
				minCents:   minCents,
				nullable:   nullable,
			}
			spec.knownFields[mcpName] = struct{}{}
			agentToMCP[origName] = mcpName
			newProps[mcpName] = buildAmountPropertySchema(minCents, nullable, fullReplace)
			continue
		}

		cloned := cloneSchemaMap(propMap)
		if isAccountRefField(origName) {
			spec.accountFields[origName] = nullable
			cloned["description"] = accountFieldDescription(origName, nullable, fullReplace)
		} else if isCategoryRefField(def.Name, origName) {
			spec.categoryFields[origName] = nullable
			cloned["description"] = categoryFieldDescription(origName, nullable, fullReplace)
		} else if nullable && fullReplace {
			existing, _ := cloned["description"].(string)
			if strings.TrimSpace(existing) == "" {
				cloned["description"] = "Usa null para dejarlo vacío."
			} else {
				cloned["description"] = existing + " Usa null para dejarlo vacío."
			}
		}
		spec.knownFields[origName] = struct{}{}
		agentToMCP[origName] = origName
		newProps[origName] = cloned
	}
	sort.Strings(spec.nullableAgentFields)

	// Recompute required: for PUT-style full replacements keep every field
	// (including nullable ones) required so omitting a field cannot silently
	// wipe stored values; for creates, reads, and patch-style updates allow
	// omitting nullable fields.
	if rawReq, ok := schema["required"].([]any); ok {
		required := make([]string, 0, len(rawReq))
		for _, item := range rawReq {
			origName, ok := item.(string)
			if !ok {
				continue
			}
			if !fullReplace && nullableByAgent[origName] {
				continue
			}
			if mcpName, exists := agentToMCP[origName]; exists {
				required = append(required, mcpName)
			}
		}
		if len(required) > 0 {
			schema["required"] = required
			if fullReplace {
				spec.requiredMCPFields = append([]string(nil), required...)
				sort.Strings(spec.requiredMCPFields)
			}
		} else {
			delete(schema, "required")
		}
	}

	description := def.Description
	if short, ok := toolDescriptions[def.Name]; ok {
		description = short
	}

	annotations := &mcp.ToolAnnotations{
		ReadOnlyHint:  !mutating,
		OpenWorldHint: boolPtr(false),
	}
	if mutating {
		newProps[confirmationTokenField] = map[string]any{
			"type":        "string",
			"description": "Token devuelto por la propuesta previa. Omítelo en la primera llamada.",
		}
		description += writeFlowNote
		annotations.DestructiveHint = boolPtr(strings.HasPrefix(def.Name, "delete_"))
	} else {
		annotations.IdempotentHint = true
	}
	schema["properties"] = newProps

	return spec, &mcp.Tool{
		Name:        def.Name,
		Description: description,
		InputSchema: schema,
		Annotations: annotations,
	}, nil
}

func isAccountRefField(name string) bool {
	return name == "accountId" || strings.HasSuffix(name, "AccountId")
}

func isCategoryRefField(toolName, name string) bool {
	if name == "categoryId" || strings.HasSuffix(name, "CategoryId") {
		return true
	}
	return name == "parentId" && (toolName == "create_category" || toolName == "update_category")
}

func schemaAllowsNull(t any) bool {
	list, ok := t.([]any)
	if !ok {
		return false
	}
	for _, item := range list {
		if s, ok := item.(string); ok && s == "null" {
			return true
		}
	}
	return false
}

func schemaIsInteger(t any) bool {
	switch v := t.(type) {
	case string:
		return v == "integer"
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s == "integer" {
				return true
			}
		}
	}
	return false
}

func extractMinInt64(raw any) *int64 {
	switch v := raw.(type) {
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return &n
		}
	case float64:
		n := int64(v)
		return &n
	}
	return nil
}

func cloneSchemaMap(src map[string]any) map[string]any {
	dst := make(map[string]any, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func buildAmountPropertySchema(minCents *int64, nullable, fullReplace bool) map[string]any {
	var propType any = "string"
	if nullable {
		propType = []string{"string", "null"}
	}
	var desc string
	switch {
	case minCents != nil && *minCents >= 1:
		desc = `Monto en pesos como texto decimal positivo (máximo 2 decimales), ej. "250.50".`
	case minCents != nil && *minCents == 0:
		desc = `Monto en pesos como texto decimal (>= 0, máximo 2 decimales), ej. "120.50".`
	default:
		desc = `Monto en pesos como texto decimal (máximo 2 decimales), ej. "10000.00".`
	}
	if nullable {
		if fullReplace {
			desc += " Usa null para dejarlo vacío."
		} else {
			desc += " Usa null u omítelo si no aplica."
		}
	}
	return map[string]any{
		"type":        propType,
		"description": desc,
	}
}

func accountFieldDescription(name string, nullable, fullReplace bool) string {
	base := `Cuenta por UUID, nombre o últimos 4 dígitos (ej. "Banamex Oro" o "4915").`
	switch name {
	case "transferToAccountId":
		return base + " Requerido solo si type es transfer; usa null en otro caso."
	case "fromAccountId":
		base = `Cuenta de débito origen por UUID, nombre o últimos 4 dígitos (ej. "Nómina" o "1234").`
	case "creditCardAccountId":
		base = `Tarjeta de crédito destino por UUID, nombre o últimos 4 dígitos (ej. "Banamex Oro" o "4915").`
	}
	if nullable {
		if fullReplace {
			return base + " Usa null para dejarlo vacío."
		}
		return base + " Usa null u omítelo si no aplica."
	}
	return base
}

func categoryFieldDescription(name string, nullable, fullReplace bool) string {
	base := `Categoría por UUID o nombre (ej. "Comida").`
	if name == "parentId" {
		base = `Categoría padre del mismo tipo por UUID o nombre (ej. "Comida").`
	}
	if nullable {
		if fullReplace {
			return base + " Usa null para dejarlo vacío."
		}
		return base + " Usa null u omítelo si no aplica."
	}
	return base
}

// translateArguments converts MCP-facing arguments (decimal peso strings and
// account/category names or last4) into the exact agent JSON schema (integer
// cents and canonical UUIDs). Because this runs BEFORE confirmation token
// signing/verification in internal/agent, the HMAC always binds resolved IDs
// and exact cents.
func (a *adapter) translateArguments(ctx context.Context, spec toolSpec, raw json.RawMessage) (json.RawMessage, *agent.ToolResult, error) {
	fields := make(map[string]json.RawMessage)
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null")) {
		if err := json.Unmarshal(trimmed, &fields); err != nil {
			res := adapterError("Argumentos inválidos para la herramienta.", nil, "revisa el formato JSON de los argumentos e intenta de nuevo")
			return nil, &res, nil
		}
	}

	for key := range fields {
		if _, ok := spec.knownFields[key]; !ok {
			res := adapterError(
				fmt.Sprintf("Argumento desconocido: %q.", key),
				map[string]any{"field": key},
				"revisa los parámetros aceptados por la herramienta e intenta de nuevo",
			)
			return nil, &res, nil
		}
	}

	if spec.fullReplace {
		for _, reqField := range spec.requiredMCPFields {
			if _, ok := fields[reqField]; !ok {
				res := adapterError(
					fmt.Sprintf("Falta el campo requerido %q; envía todos los campos actuales (usa null para dejarlo vacío).", reqField),
					map[string]any{"field": reqField},
					fullReplaceNextAction(spec.name),
				)
				return nil, &res, nil
			}
		}
	}

	var (
		accounts       []store.Account
		accountsLoaded bool
		categories     []store.Category
		catsLoaded     bool
	)
	loadAccounts := func() ([]store.Account, *agent.ToolResult, error) {
		if accountsLoaded {
			return accounts, nil, nil
		}
		list, err := a.opts.Store.ListAccounts(ctx, a.opts.UserID)
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, nil, ctxErr
			}
			res := adapterRetryableError("No se pudieron consultar las cuentas del usuario. Intenta de nuevo.", "intenta de nuevo o usa list_accounts")
			return nil, &res, nil
		}
		accounts = list
		accountsLoaded = true
		return accounts, nil, nil
	}
	loadCategories := func() ([]store.Category, *agent.ToolResult, error) {
		if catsLoaded {
			return categories, nil, nil
		}
		list, err := a.opts.Store.ListCategories(ctx, a.opts.UserID)
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, nil, ctxErr
			}
			res := adapterRetryableError("No se pudieron consultar las categorías del usuario. Intenta de nuevo.", "intenta de nuevo o usa list_categories")
			return nil, &res, nil
		}
		categories = list
		catsLoaded = true
		return categories, nil, nil
	}

	// Process keys in deterministic order so validation errors are reproducible.
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	out := make(map[string]json.RawMessage, len(fields)+len(spec.nullableAgentFields))
	for _, key := range keys {
		val := bytes.TrimSpace(fields[key])
		isNull := bytes.Equal(val, []byte("null"))

		if amountSpec, ok := spec.amountFields[key]; ok {
			if isNull {
				if !amountSpec.nullable {
					res := adapterError(
						fmt.Sprintf(`%s es requerido como texto decimal en pesos, por ejemplo "250.50".`, key),
						map[string]any{"field": key},
						fmt.Sprintf(`envía %s como texto decimal con máximo 2 decimales, por ejemplo "250.50"`, key),
					)
					return nil, &res, nil
				}
				out[amountSpec.agentField] = json.RawMessage("null")
				continue
			}
			text, ok := decodeAmountText(val)
			if !ok {
				res := adapterError(
					fmt.Sprintf(`%s debe ser un monto decimal en pesos, por ejemplo "250.50".`, key),
					map[string]any{"field": key},
					fmt.Sprintf(`envía %s como texto decimal (ej. "250.50")`, key),
				)
				return nil, &res, nil
			}
			cents, err := parsePesosToCents(text, amountSpec.minCents)
			if err != nil {
				res := adapterError(
					fmt.Sprintf("%s inválido: %s.", key, err.Error()),
					map[string]any{"field": key},
					fmt.Sprintf(`corrige %s a un monto decimal válido con máximo 2 decimales (ej. "250.50")`, key),
				)
				return nil, &res, nil
			}
			out[amountSpec.agentField] = json.RawMessage(strconv.FormatInt(cents, 10))
			continue
		}

		if nullable, ok := spec.accountFields[key]; ok {
			if isNull {
				if !nullable {
					res := adapterError(
						fmt.Sprintf("%s es requerido.", key),
						map[string]any{"field": key},
						"usa list_accounts para consultar las cuentas disponibles",
					)
					return nil, &res, nil
				}
				out[key] = json.RawMessage("null")
				continue
			}
			var ref string
			if err := json.Unmarshal(val, &ref); err != nil {
				res := adapterError(
					fmt.Sprintf("%s debe ser texto (UUID, nombre o últimos 4 dígitos).", key),
					map[string]any{"field": key},
					"usa list_accounts y pasa el nombre exacto, últimos 4 dígitos o UUID como texto",
				)
				return nil, &res, nil
			}
			list, errRes, err := loadAccounts()
			if err != nil {
				return nil, nil, err
			}
			if errRes != nil {
				return nil, errRes, nil
			}
			resolvedID, errRes := resolveAccountRef(key, ref, list)
			if errRes != nil {
				return nil, errRes, nil
			}
			encoded, err := json.Marshal(resolvedID)
			if err != nil {
				return nil, nil, err
			}
			out[key] = encoded
			continue
		}

		if nullable, ok := spec.categoryFields[key]; ok {
			if isNull {
				if !nullable {
					res := adapterError(
						fmt.Sprintf("%s es requerido.", key),
						map[string]any{"field": key},
						"usa list_categories para consultar las categorías disponibles",
					)
					return nil, &res, nil
				}
				out[key] = json.RawMessage("null")
				continue
			}
			var ref string
			if err := json.Unmarshal(val, &ref); err != nil {
				res := adapterError(
					fmt.Sprintf("%s debe ser texto (UUID o nombre de categoría).", key),
					map[string]any{"field": key},
					"usa list_categories y pasa el nombre exacto o UUID como texto",
				)
				return nil, &res, nil
			}
			list, errRes, err := loadCategories()
			if err != nil {
				return nil, nil, err
			}
			if errRes != nil {
				return nil, errRes, nil
			}
			resolvedID, errRes := resolveCategoryRef(key, ref, list)
			if errRes != nil {
				return nil, errRes, nil
			}
			encoded, err := json.Marshal(resolvedID)
			if err != nil {
				return nil, nil, err
			}
			out[key] = encoded
			continue
		}

		out[key] = fields[key]
	}

	// Fill omitted nullable fields with explicit null for create/read/patch
	// tools so omitting an optional parameter and passing null canonicalize to
	// the same confirmation payload. Full-replacement updates require every
	// field explicitly above.
	if !spec.fullReplace {
		for _, agentField := range spec.nullableAgentFields {
			if _, exists := out[agentField]; !exists {
				out[agentField] = json.RawMessage("null")
			}
		}
	}

	translated, err := json.Marshal(out)
	if err != nil {
		return nil, nil, fmt.Errorf("marshal translated arguments: %w", err)
	}
	return translated, nil, nil
}

// decodeAmountText extracts the raw decimal text from either a JSON string
// ("250.50") or a JSON number literal (250.5) via json.Number so no float64
// conversion ever touches the value.
func decodeAmountText(val json.RawMessage) (string, bool) {
	dec := json.NewDecoder(bytes.NewReader(val))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return "", false
	}
	switch v := parsed.(type) {
	case string:
		return v, true
	case json.Number:
		return v.String(), true
	default:
		return "", false
	}
}

func fullReplaceNextAction(toolName string) string {
	switch toolName {
	case "update_budget":
		return "consulta list_budgets primero y envía todos los campos actuales (usa null para dejarlo vacío)"
	case "update_savings_goal":
		return "consulta list_savings_goals primero y envía todos los campos actuales (usa null para dejarlo vacío)"
	case "update_recurring_transaction":
		return "consulta list_recurring_transactions primero y envía todos los campos actuales (usa null para dejarlo vacío)"
	case "update_msi_purchase":
		return "consulta list_msi_purchases primero y envía todos los campos actuales (usa null para dejarlo vacío)"
	default:
		return "consulta la lista del recurso primero y envía todos los campos actuales (usa null para dejarlo vacío)"
	}
}

// parsePesosToCents converts a decimal peso string (e.g. "250.50") to exact
// integer cents without floating-point arithmetic. Rejects >2 decimals,
// invalid syntax, overflow, and values below minCents when set.
func parsePesosToCents(raw string, minCents *int64) (int64, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, errors.New("el monto no puede estar vacío")
	}

	negative := false
	if s[0] == '-' {
		if minCents != nil && *minCents >= 0 {
			return 0, errors.New("no puede ser negativo")
		}
		negative = true
		s = s[1:]
		if s == "" {
			return 0, errors.New("formato decimal inválido")
		}
	} else if s[0] == '+' {
		return 0, errors.New(`formato decimal inválido; usa solo dígitos y punto opcional, ej. "250.50"`)
	}

	wholeStr := s
	fracStr := ""
	if dot := strings.IndexByte(s, '.'); dot >= 0 {
		if strings.IndexByte(s[dot+1:], '.') >= 0 {
			return 0, errors.New("formato decimal inválido")
		}
		wholeStr = s[:dot]
		fracStr = s[dot+1:]
		if fracStr == "" {
			return 0, errors.New("formato decimal inválido")
		}
		if len(fracStr) > 2 {
			return 0, errors.New("admite máximo 2 decimales")
		}
	}
	if wholeStr == "" && fracStr == "" {
		return 0, errors.New("formato decimal inválido")
	}

	maxAbs := uint64(math.MaxInt64)
	if negative {
		maxAbs = uint64(math.MaxInt64) + 1
	}

	var whole uint64
	for i := 0; i < len(wholeStr); i++ {
		c := wholeStr[i]
		if c < '0' || c > '9' {
			return 0, errors.New(`formato decimal inválido; usa solo dígitos y punto opcional, ej. "250.50"`)
		}
		d := uint64(c - '0')
		if whole > (maxAbs-d)/10 {
			return 0, errors.New("monto fuera de rango")
		}
		whole = whole*10 + d
	}

	var frac uint64
	for i := 0; i < len(fracStr); i++ {
		c := fracStr[i]
		if c < '0' || c > '9' {
			return 0, errors.New(`formato decimal inválido; usa solo dígitos y punto opcional, ej. "250.50"`)
		}
		frac = frac*10 + uint64(c-'0')
	}
	if len(fracStr) == 1 {
		frac *= 10
	}

	if whole > (maxAbs-frac)/100 {
		return 0, errors.New("monto fuera de rango")
	}
	total := whole*100 + frac

	var cents int64
	if negative {
		if total == uint64(math.MaxInt64)+1 {
			cents = math.MinInt64
		} else {
			cents = -int64(total)
		}
	} else {
		cents = int64(total)
	}

	if minCents != nil && cents < *minCents {
		switch {
		case *minCents == 1:
			return 0, errors.New("debe ser mayor a cero")
		case *minCents == 0:
			return 0, errors.New("no puede ser negativo")
		default:
			return 0, fmt.Errorf("debe ser al menos %s", formatCents(*minCents))
		}
	}
	return cents, nil
}

// formatCents formats integer cents as a readable peso string (e.g. "$250.50",
// "-$10.05") using exact integer math.
func formatCents(cents int64) string {
	neg := cents < 0
	var abs uint64
	if neg {
		abs = uint64(-(cents + 1)) + 1
	} else {
		abs = uint64(cents)
	}
	whole := abs / 100
	frac := abs % 100
	if neg {
		return fmt.Sprintf("-$%d.%02d", whole, frac)
	}
	return fmt.Sprintf("$%d.%02d", whole, frac)
}

// normalizeRef folds case, Spanish/Latin diacritics (NFC and NFD), and
// repeated whitespace so user-typed account and category names match reliably.
func normalizeRef(s string) string {
	lower := strings.ToLower(s)
	var b strings.Builder
	b.Grow(len(lower))
	for _, r := range lower {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(foldLatinDiacritic(r))
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func foldLatinDiacritic(r rune) rune {
	switch r {
	case 'á', 'à', 'â', 'ä', 'ã', 'å':
		return 'a'
	case 'é', 'è', 'ê', 'ë':
		return 'e'
	case 'í', 'ì', 'î', 'ï':
		return 'i'
	case 'ó', 'ò', 'ô', 'ö', 'õ', 'ø':
		return 'o'
	case 'ú', 'ù', 'û', 'ü':
		return 'u'
	case 'ñ':
		return 'n'
	case 'ç':
		return 'c'
	case 'ý', 'ÿ':
		return 'y'
	default:
		return r
	}
}

type accountCandidate struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Last4       string `json:"last4,omitempty"`
	Type        string `json:"type"`
	Institution string `json:"institution,omitempty"`
	IsActive    bool   `json:"isActive"`
}

func toAccountCandidates(accounts []store.Account) []accountCandidate {
	out := make([]accountCandidate, 0, len(accounts))
	for _, acc := range accounts {
		out = append(out, accountCandidate{
			ID:          acc.ID,
			Name:        acc.Name,
			Last4:       acc.Last4,
			Type:        acc.Type,
			Institution: acc.Institution,
			IsActive:    acc.IsActive,
		})
	}
	return out
}

func formatAccountLabels(accounts []store.Account) string {
	labels := make([]string, 0, len(accounts))
	for _, acc := range accounts {
		label := acc.Name
		if acc.Last4 != "" {
			label += " (*" + acc.Last4 + ")"
		}
		labels = append(labels, label)
	}
	return strings.Join(labels, ", ")
}

func digitsOnly(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

func resolveAccountRef(field, input string, accounts []store.Account) (string, *agent.ToolResult) {
	trimmed := strings.TrimSpace(input)
	const nextAction = "usa list_accounts para ver las cuentas y especifica el nombre exacto, últimos 4 dígitos o UUID"

	if trimmed == "" {
		res := adapterError(
			fmt.Sprintf("%s no puede estar vacío.", field),
			map[string]any{"field": field, "input": input, "candidates": toAccountCandidates(accounts)},
			nextAction,
		)
		return "", &res
	}

	if uuidPattern.MatchString(trimmed) {
		for _, acc := range accounts {
			if strings.EqualFold(acc.ID, trimmed) {
				return acc.ID, nil
			}
		}
		res := adapterError(
			fmt.Sprintf("No se encontró la cuenta %q.", trimmed),
			map[string]any{"field": field, "input": input, "candidates": toAccountCandidates(accounts)},
			nextAction,
		)
		return "", &res
	}

	norm := normalizeRef(trimmed)
	last4Query := digitsOnly(trimmed)
	exact := make([]store.Account, 0, 2)
	seen := make(map[string]struct{}, 2)
	for _, acc := range accounts {
		nameMatch := normalizeRef(acc.Name) == norm
		last4Match := len(last4Query) == 4 && acc.Last4 != "" && acc.Last4 == last4Query
		if nameMatch || last4Match {
			if _, dup := seen[acc.ID]; !dup {
				seen[acc.ID] = struct{}{}
				exact = append(exact, acc)
			}
		}
	}
	if len(exact) == 1 {
		return exact[0].ID, nil
	}
	if len(exact) > 1 {
		// If a closed account shares a name or last4 with a single active
		// account, prefer the active one instead of failing as ambiguous.
		activeExact := make([]store.Account, 0, len(exact))
		for _, acc := range exact {
			if acc.IsActive {
				activeExact = append(activeExact, acc)
			}
		}
		if len(activeExact) == 1 {
			return activeExact[0].ID, nil
		}
		res := adapterError(
			fmt.Sprintf("La cuenta %q es ambigua; candidatas: %s.", trimmed, formatAccountLabels(exact)),
			map[string]any{"field": field, "input": input, "candidates": toAccountCandidates(exact)},
			nextAction,
		)
		return "", &res
	}

	partial := make([]store.Account, 0)
	for _, acc := range accounts {
		if strings.Contains(normalizeRef(acc.Name), norm) ||
			(acc.Institution != "" && strings.Contains(normalizeRef(acc.Institution), norm)) ||
			(last4Query != "" && acc.Last4 != "" && strings.Contains(acc.Last4, last4Query)) {
			partial = append(partial, acc)
		}
	}
	candidates := partial
	if len(candidates) == 0 {
		candidates = accounts
	}
	summary := fmt.Sprintf("No se encontró la cuenta %q.", trimmed)
	if len(partial) > 0 {
		summary = fmt.Sprintf("No se encontró coincidencia exacta para la cuenta %q; candidatas: %s.", trimmed, formatAccountLabels(partial))
	}
	res := adapterError(
		summary,
		map[string]any{"field": field, "input": input, "candidates": toAccountCandidates(candidates)},
		nextAction,
	)
	return "", &res
}

type categoryCandidate struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

func toCategoryCandidates(categories []store.Category) []categoryCandidate {
	out := make([]categoryCandidate, 0, len(categories))
	for _, cat := range categories {
		out = append(out, categoryCandidate{
			ID:   cat.ID,
			Name: cat.Name,
			Kind: cat.Kind,
		})
	}
	return out
}

func formatCategoryLabels(categories []store.Category) string {
	labels := make([]string, 0, len(categories))
	for _, cat := range categories {
		labels = append(labels, fmt.Sprintf("%s (%s)", cat.Name, cat.Kind))
	}
	return strings.Join(labels, ", ")
}

func resolveCategoryRef(field, input string, categories []store.Category) (string, *agent.ToolResult) {
	trimmed := strings.TrimSpace(input)
	const nextAction = "usa list_categories para ver las categorías y especifica el nombre exacto o UUID"

	if trimmed == "" {
		res := adapterError(
			fmt.Sprintf("%s no puede estar vacío; usa null si no aplica.", field),
			map[string]any{"field": field, "input": input, "candidates": toCategoryCandidates(categories)},
			nextAction,
		)
		return "", &res
	}

	if uuidPattern.MatchString(trimmed) {
		for _, cat := range categories {
			if strings.EqualFold(cat.ID, trimmed) {
				return cat.ID, nil
			}
		}
		res := adapterError(
			fmt.Sprintf("No se encontró la categoría %q.", trimmed),
			map[string]any{"field": field, "input": input, "candidates": toCategoryCandidates(categories)},
			nextAction,
		)
		return "", &res
	}

	norm := normalizeRef(trimmed)
	exact := make([]store.Category, 0, 2)
	for _, cat := range categories {
		if normalizeRef(cat.Name) == norm {
			exact = append(exact, cat)
		}
	}
	if len(exact) == 1 {
		return exact[0].ID, nil
	}
	if len(exact) > 1 {
		res := adapterError(
			fmt.Sprintf("La categoría %q es ambigua; candidatas: %s.", trimmed, formatCategoryLabels(exact)),
			map[string]any{"field": field, "input": input, "candidates": toCategoryCandidates(exact)},
			nextAction,
		)
		return "", &res
	}

	partial := make([]store.Category, 0)
	for _, cat := range categories {
		if strings.Contains(normalizeRef(cat.Name), norm) {
			partial = append(partial, cat)
		}
	}
	candidates := partial
	if len(candidates) == 0 {
		candidates = categories
	}
	summary := fmt.Sprintf("No se encontró la categoría %q.", trimmed)
	if len(partial) > 0 {
		summary = fmt.Sprintf("No se encontró coincidencia exacta para la categoría %q; candidatas: %s.", trimmed, formatCategoryLabels(partial))
	}
	res := adapterError(
		summary,
		map[string]any{"field": field, "input": input, "candidates": toCategoryCandidates(candidates)},
		nextAction,
	)
	return "", &res
}

// enrichResult adds readable peso strings alongside every integer *Cents field
// in result.Data without removing or mutating existing JSON keys, and ensures
// every error carries at least one concrete nextAction.
func enrichResult(toolName string, result agent.ToolResult) (agent.ToolResult, error) {
	if len(result.Data) > 0 {
		dec := json.NewDecoder(bytes.NewReader(result.Data))
		dec.UseNumber()
		var parsed any
		if err := dec.Decode(&parsed); err != nil {
			return agent.ToolResult{}, fmt.Errorf("decode tool result data: %w", err)
		}
		addFormattedAmounts(parsed)
		encoded, err := json.Marshal(parsed)
		if err != nil {
			return agent.ToolResult{}, fmt.Errorf("encode enriched tool result data: %w", err)
		}
		result.Data = encoded
	}
	if result.Status == agent.ToolStatusError && len(result.NextActions) == 0 {
		result.NextActions = defaultNextActions(toolName, result.Summary)
	}
	return result, nil
}

func addFormattedAmounts(v any) {
	switch node := v.(type) {
	case map[string]any:
		extras := make(map[string]string)
		for k, child := range node {
			addFormattedAmounts(child)
			displayKey, ok := centsDisplayKey(k)
			if !ok {
				continue
			}
			if _, exists := node[displayKey]; exists {
				continue
			}
			num, ok := child.(json.Number)
			if !ok {
				continue
			}
			cents, err := num.Int64()
			if err != nil {
				continue
			}
			extras[displayKey] = formatCents(cents)
		}
		for k, formatted := range extras {
			node[k] = formatted
		}
	case []any:
		for _, elem := range node {
			addFormattedAmounts(elem)
		}
	}
}

func centsDisplayKey(key string) (string, bool) {
	if strings.HasSuffix(key, "Cents") && len(key) > len("Cents") {
		return strings.TrimSuffix(key, "Cents"), true
	}
	if key == "monthlyOutflowCentsApprox" {
		return "monthlyOutflowApprox", true
	}
	return "", false
}

func defaultNextActions(toolName, summary string) []string {
	norm := normalizeRef(summary)
	switch {
	case strings.Contains(norm, "estado de cuenta"):
		return []string{"usa list_credit_card_statements para consultar los estados de cuenta disponibles"}
	case strings.Contains(norm, "cuenta"):
		return []string{"usa list_accounts para verificar las cuentas disponibles"}
	case strings.Contains(norm, "categoria"):
		return []string{"usa list_categories para verificar las categorías disponibles"}
	case strings.Contains(norm, "movimiento"):
		return []string{"usa search_transactions para consultar los IDs de movimientos"}
	case strings.Contains(norm, "presupuesto"):
		return []string{"usa list_budgets para consultar los IDs de presupuestos"}
	case strings.Contains(norm, "meta"):
		return []string{"usa list_savings_goals para consultar los IDs de metas de ahorro"}
	case strings.Contains(norm, "recurrente"):
		return []string{"usa list_recurring_transactions para consultar los IDs de gastos recurrentes"}
	case strings.Contains(norm, "msi"):
		return []string{"usa list_msi_purchases para consultar los IDs de compras MSI"}
	case strings.Contains(norm, "prestamo") || strings.Contains(norm, "mensualidad"):
		return []string{"usa list_loans o get_loan para consultar los IDs de préstamos y mensualidades"}
	case strings.Contains(norm, "bitacora") || toolName == "undo_change":
		return []string{"usa list_recent_changes para consultar los cambios recientes"}
	case strings.Contains(norm, "rendimiento") || strings.Contains(norm, "saldo de budg"):
		return []string{"usa list_account_yields para consultar el saldo actual y vuelve a proponer"}
	}
	if strings.HasPrefix(toolName, "update_") || strings.HasPrefix(toolName, "delete_") {
		return []string{"consulta la lista del recurso correspondiente para verificar su ID y vuelve a intentar"}
	}
	return []string{"revisa los argumentos e intenta de nuevo"}
}

func adapterError(summary string, data any, nextActions ...string) agent.ToolResult {
	return newAdapterError(summary, data, false, nextActions...)
}

func adapterRetryableError(summary string, nextActions ...string) agent.ToolResult {
	return newAdapterError(summary, nil, true, nextActions...)
}

func newAdapterError(summary string, data any, retryable bool, nextActions ...string) agent.ToolResult {
	var raw json.RawMessage
	if data != nil {
		if encoded, err := json.Marshal(data); err == nil {
			raw = encoded
		}
	}
	if len(nextActions) == 0 {
		nextActions = []string{"revisa los argumentos e intenta de nuevo"}
	}
	return agent.ToolResult{
		Status:      agent.ToolStatusError,
		Summary:     summary,
		Data:        raw,
		Retryable:   retryable,
		NextActions: nextActions,
	}
}
