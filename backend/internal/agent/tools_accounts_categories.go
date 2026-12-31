package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/aleonsa/budg/backend/internal/store"
)

const (
	maxCategoryIconLength = 64
	defaultCategoryColor  = "gray"
	defaultCategoryIcon   = "tag"
)

var validCategoryColors = map[string]struct{}{
	"blue": {}, "green": {}, "red": {}, "purple": {}, "yellow": {},
	"orange": {}, "cyan": {}, "pink": {}, "gray": {},
}

// --- create_account ---

type createAccountArgs struct {
	Name                 string  `json:"name"`
	Type                 string  `json:"type"`
	Institution          *string `json:"institution"`
	Last4                *string `json:"last4"`
	Color                *string `json:"color"`
	Currency             string  `json:"currency"`
	BalanceCents         *int64  `json:"balanceCents"`
	CreditLimitCents     *int64  `json:"creditLimitCents"`
	AvailableCreditCents *int64  `json:"availableCreditCents"`
	StatementCutDay      *int    `json:"statementCutDay"`
	PaymentDueDay        *int    `json:"paymentDueDay"`
	AnnualYieldBps       *int    `json:"annualYieldBps"`
}

func validateCreateAccountArgs(args createAccountArgs) string {
	if msg := validateRequiredText("name", args.Name, maxResourceNameLength); msg != "" {
		return msg
	}
	if args.Type != "debit" && args.Type != "credit" {
		return "type debe ser debit o credit."
	}
	if args.Institution != nil && *args.Institution != "" {
		if msg := validateOptionalText("institution", args.Institution, maxResourceNameLength); msg != "" {
			return msg
		}
	}
	if args.Last4 != nil && !store.ValidAccountLast4(*args.Last4) {
		return "last4 debe tener exactamente 4 dígitos o quedar vacío."
	}
	if args.Color != nil && !store.ValidAccountColor(*args.Color) {
		return "color debe ser uno de: black, navy, forest, plum o wine."
	}
	if args.Currency != "MXN" && args.Currency != "USD" {
		return "currency debe ser MXN o USD."
	}
	if args.Type == "debit" {
		if args.BalanceCents == nil {
			return "balanceCents es requerido para cuentas de débito."
		}
		if args.CreditLimitCents != nil || args.AvailableCreditCents != nil ||
			args.StatementCutDay != nil || args.PaymentDueDay != nil {
			return "Una cuenta de débito no admite campos de crédito."
		}
		if args.AnnualYieldBps != nil && (*args.AnnualYieldBps < 0 || *args.AnnualYieldBps > store.MaxAnnualYieldBps) {
			return "annualYieldBps debe estar entre 0 y 10000."
		}
		return ""
	}
	if args.BalanceCents != nil || args.AnnualYieldBps != nil {
		return "Una cuenta de crédito no admite balanceCents ni annualYieldBps."
	}
	if args.CreditLimitCents == nil || args.AvailableCreditCents == nil {
		return "creditLimitCents y availableCreditCents son requeridos para cuentas de crédito."
	}
	if *args.CreditLimitCents < 0 || *args.AvailableCreditCents < 0 {
		return "creditLimitCents y availableCreditCents no pueden ser negativos."
	}
	if args.StatementCutDay != nil && (*args.StatementCutDay < 1 || *args.StatementCutDay > 28) {
		return "statementCutDay debe estar entre 1 y 28."
	}
	if args.PaymentDueDay != nil && (*args.PaymentDueDay < 1 || *args.PaymentDueDay > 31) {
		return "paymentDueDay debe estar entre 1 y 31."
	}
	return ""
}

func newCreateAccountTool(data Store, confirmer *Confirmer, userID string) Tool {
	const toolName = "create_account"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Crea una cuenta de débito o tarjeta de crédito con seguimiento automático de saldo habilitado. " +
				"Para débito usa balanceCents (y opcional annualYieldBps); para crédito usa creditLimitCents y availableCreditCents (y opcionales statementCutDay y paymentDueDay). " +
				"institution, last4 y color son opcionales (usa null si no se indican). Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["name", "type", "institution", "last4", "color", "currency", "balanceCents", "creditLimitCents", "availableCreditCents", "statementCutDay", "paymentDueDay", "annualYieldBps"],
				"properties": {
					"name": {"type": "string", "minLength": 1, "maxLength": 120},
					"type": {"type": "string", "enum": ["debit", "credit"]},
					"institution": {"type": ["string", "null"], "maxLength": 120, "description": "Banco o institución (opcional; null si no se indica)"},
					"last4": {"type": ["string", "null"], "description": "Últimos 4 dígitos de la cuenta o tarjeta (exactamente 4 dígitos, o null si no se indican)"},
					"color": {"type": ["string", "null"], "enum": ["black", "navy", "forest", "plum", "wine", null], "description": "Color de la tarjeta (opcional; null si no se indica)"},
					"currency": {"type": "string", "enum": ["MXN", "USD"]},
					"balanceCents": {"type": ["integer", "null"], "description": "Saldo inicial en centavos (requerido para debit; null para credit)"},
					"creditLimitCents": {"type": ["integer", "null"], "minimum": 0, "description": "Límite de crédito en centavos (requerido para credit; null para debit)"},
					"availableCreditCents": {"type": ["integer", "null"], "minimum": 0, "description": "Crédito disponible actual en centavos (requerido para credit; null para debit)"},
					"statementCutDay": {"type": ["integer", "null"], "minimum": 1, "maximum": 28, "description": "Día de corte (1-28, solo credit; null si no aplica)"},
					"paymentDueDay": {"type": ["integer", "null"], "minimum": 1, "maximum": 31, "description": "Día límite de pago (1-31, solo credit; null si no aplica)"},
					"annualYieldBps": {"type": ["integer", "null"], "minimum": 0, "maximum": 10000, "description": "Tasa anual de rendimiento en puntos base (100 = 1%, solo debit; null si no aplica)"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[createAccountArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if msg := validateCreateAccountArgs(args); msg != "" {
				return errorResult(msg, false), nil
			}
			var institution, last4 string
			if args.Institution != nil {
				institution = strings.TrimSpace(*args.Institution)
			}
			if args.Last4 != nil {
				last4 = *args.Last4
			}
			proposal := map[string]any{
				"name":     strings.TrimSpace(args.Name),
				"type":     args.Type,
				"currency": args.Currency,
			}
			if institution != "" {
				proposal["institution"] = institution
			}
			if last4 != "" {
				proposal["last4"] = last4
			}
			if args.Color != nil {
				proposal["color"] = *args.Color
			}
			if args.Type == "debit" {
				proposal["balanceCents"] = *args.BalanceCents
				if args.AnnualYieldBps != nil {
					proposal["annualYieldBps"] = *args.AnnualYieldBps
				}
			} else {
				proposal["creditLimitCents"] = *args.CreditLimitCents
				proposal["availableCreditCents"] = *args.AvailableCreditCents
				if args.StatementCutDay != nil {
					proposal["statementCutDay"] = *args.StatementCutDay
				}
				if args.PaymentDueDay != nil {
					proposal["paymentDueDay"] = *args.PaymentDueDay
				}
			}
			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Creación de cuenta pendiente de confirmación.", proposal,
				func(auditCtx context.Context) (ToolResult, error) {
					created, err := data.CreateAccount(auditCtx, userID, store.AccountInput{
						Name:                 strings.TrimSpace(args.Name),
						Type:                 args.Type,
						Institution:          institution,
						Last4:                last4,
						Color:                args.Color,
						Currency:             args.Currency,
						BalanceCents:         args.BalanceCents,
						CreditLimitCents:     args.CreditLimitCents,
						AvailableCreditCents: args.AvailableCreditCents,
						StatementCutDay:      args.StatementCutDay,
						PaymentDueDay:        args.PaymentDueDay,
						AnnualYieldBps:       args.AnnualYieldBps,
						TrackBalance:         true,
					})
					if err != nil {
						if replay, replayErr, ok := idempotentDeletedReplayResult(err, "La cuenta ya se había creado y después fue eliminada; no se recreó.", "accountId"); ok {
							return replay, replayErr
						}
						return resourceMutationError(auditCtx, err)
					}
					return successResult("Cuenta creada.", map[string]any{
						"executed":  true,
						"accountId": created.ID,
					})
				})
		},
	}
}

// --- update_account ---

type updateAccountArgs struct {
	AccountID        string  `json:"accountId"`
	Name             *string `json:"name"`
	Institution      *string `json:"institution"`
	Last4            *string `json:"last4"`
	Color            *string `json:"color"`
	Currency         *string `json:"currency"`
	IsActive         *bool   `json:"isActive"`
	CreditLimitCents *int64  `json:"creditLimitCents"`
	StatementCutDay  *int    `json:"statementCutDay"`
	PaymentDueDay    *int    `json:"paymentDueDay"`
	AnnualYieldBps   *int    `json:"annualYieldBps"`
}

func newUpdateAccountTool(data Store, confirmer *Confirmer, userID string) Tool {
	const toolName = "update_account"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Actualiza campos de una cuenta existente (nombre, institución, últimos 4 dígitos, color, moneda, estado activo/inactivo, " +
				"límite o días de corte/pago en crédito, o tasa anual en débito). Un campo en null significa 'no cambiar'. " +
				"Para desactivar una cuenta usa isActive=false; para ajustar el saldo usa reconcile_account_balance. Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["accountId", "name", "institution", "last4", "color", "currency", "isActive", "creditLimitCents", "statementCutDay", "paymentDueDay", "annualYieldBps"],
				"properties": {
					"accountId": {"type": "string", "description": "ID de la cuenta, resuelto con list_accounts"},
					"name": {"type": ["string", "null"], "minLength": 1, "maxLength": 120, "description": "Nuevo nombre. null para no cambiarlo"},
					"institution": {"type": ["string", "null"], "maxLength": 120, "description": "Nueva institución (o cadena vacía para quitarla). null para no cambiarla"},
					"last4": {"type": ["string", "null"], "description": "Nuevos últimos 4 dígitos (o cadena vacía para quitarlos). null para no cambiarlos"},
					"color": {"type": ["string", "null"], "enum": ["black", "navy", "forest", "plum", "wine", null], "description": "Nuevo color de tarjeta. null para no cambiarlo"},
					"currency": {"type": ["string", "null"], "enum": ["MXN", "USD", null], "description": "Nueva moneda. null para no cambiarla"},
					"isActive": {"type": ["boolean", "null"], "description": "false para desactivar, true para reactivar. null para no cambiarlo"},
					"creditLimitCents": {"type": ["integer", "null"], "minimum": 0, "description": "Nuevo límite de crédito en centavos (solo credit). null para no cambiarlo"},
					"statementCutDay": {"type": ["integer", "null"], "minimum": 1, "maximum": 28, "description": "Nuevo día de corte 1-28 (solo credit). null para no cambiarlo"},
					"paymentDueDay": {"type": ["integer", "null"], "minimum": 1, "maximum": 31, "description": "Nuevo día límite de pago 1-31 (solo credit). null para no cambiarlo"},
					"annualYieldBps": {"type": ["integer", "null"], "minimum": 0, "maximum": 10000, "description": "Nueva tasa anual en bps 0-10000 (solo debit). null para no cambiarla"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[updateAccountArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.AccountID) == "" {
				return errorResult("accountId es requerido.", false), nil
			}
			if args.Name == nil && args.Institution == nil && args.Last4 == nil && args.Color == nil &&
				args.Currency == nil && args.IsActive == nil && args.CreditLimitCents == nil &&
				args.StatementCutDay == nil && args.PaymentDueDay == nil && args.AnnualYieldBps == nil {
				return errorResult("No hay cambios que aplicar; especifica al menos un campo distinto de null.", false), nil
			}
			if msg := validateOptionalText("name", args.Name, maxResourceNameLength); msg != "" {
				return errorResult(msg, false), nil
			}
			if args.Institution != nil && *args.Institution != "" {
				if msg := validateOptionalText("institution", args.Institution, maxResourceNameLength); msg != "" {
					return errorResult(msg, false), nil
				}
			}
			if args.Last4 != nil && !store.ValidAccountLast4(*args.Last4) {
				return errorResult("last4 debe tener exactamente 4 dígitos o quedar vacío.", false), nil
			}
			if args.Color != nil && !store.ValidAccountColor(*args.Color) {
				return errorResult("color debe ser uno de: black, navy, forest, plum o wine.", false), nil
			}
			if args.Currency != nil && *args.Currency != "MXN" && *args.Currency != "USD" {
				return errorResult("currency debe ser MXN o USD.", false), nil
			}
			if args.CreditLimitCents != nil && *args.CreditLimitCents < 0 {
				return errorResult("creditLimitCents no puede ser negativo.", false), nil
			}
			if args.StatementCutDay != nil && (*args.StatementCutDay < 1 || *args.StatementCutDay > 28) {
				return errorResult("statementCutDay debe estar entre 1 y 28.", false), nil
			}
			if args.PaymentDueDay != nil && (*args.PaymentDueDay < 1 || *args.PaymentDueDay > 31) {
				return errorResult("paymentDueDay debe estar entre 1 y 31.", false), nil
			}
			if args.AnnualYieldBps != nil && (*args.AnnualYieldBps < 0 || *args.AnnualYieldBps > store.MaxAnnualYieldBps) {
				return errorResult("annualYieldBps debe estar entre 0 y 10000.", false), nil
			}

			existing, ok, err := lookupAccount(ctx, data, userID, args.AccountID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			if !ok {
				return errorResult("La cuenta indicada no existe.", false), nil
			}
			if existing.Type == "debit" && (args.CreditLimitCents != nil || args.StatementCutDay != nil || args.PaymentDueDay != nil) {
				return errorResult("Una cuenta de débito no admite campos de crédito.", false), nil
			}
			if existing.Type == "credit" && args.AnnualYieldBps != nil {
				return errorResult("Una cuenta de crédito no admite annualYieldBps.", false), nil
			}

			proposal := map[string]any{
				"accountId":   existing.ID,
				"accountName": existing.Name,
			}
			patch := store.AccountPatch{}
			if args.Name != nil {
				trimmed := strings.TrimSpace(*args.Name)
				patch.Name = &trimmed
				proposal["name"] = trimmed
			}
			if args.Institution != nil {
				trimmed := strings.TrimSpace(*args.Institution)
				patch.Institution = store.Field[string]{Set: true, Value: &trimmed}
				proposal["institution"] = trimmed
			}
			if args.Last4 != nil {
				patch.Last4 = store.Field[string]{Set: true, Value: args.Last4}
				proposal["last4"] = *args.Last4
			}
			if args.Color != nil {
				patch.Color = store.Field[string]{Set: true, Value: args.Color}
				proposal["color"] = *args.Color
			}
			if args.Currency != nil {
				patch.Currency = args.Currency
				proposal["currency"] = *args.Currency
			}
			if args.IsActive != nil {
				patch.IsActive = args.IsActive
				proposal["isActive"] = *args.IsActive
			}
			if args.CreditLimitCents != nil {
				patch.CreditLimitCents = store.Field[int64]{Set: true, Value: args.CreditLimitCents}
				proposal["creditLimitCents"] = *args.CreditLimitCents
			}
			if args.StatementCutDay != nil {
				patch.StatementCutDay = store.Field[int]{Set: true, Value: args.StatementCutDay}
				proposal["statementCutDay"] = *args.StatementCutDay
			}
			if args.PaymentDueDay != nil {
				patch.PaymentDueDay = store.Field[int]{Set: true, Value: args.PaymentDueDay}
				proposal["paymentDueDay"] = *args.PaymentDueDay
			}
			if args.AnnualYieldBps != nil {
				patch.AnnualYieldBps = store.Field[int]{Set: true, Value: args.AnnualYieldBps}
				proposal["annualYieldBps"] = *args.AnnualYieldBps
			}

			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Actualización de cuenta pendiente de confirmación.", proposal,
				func(auditCtx context.Context) (ToolResult, error) {
					updated, err := data.UpdateAccount(auditCtx, userID, args.AccountID, patch)
					if err != nil {
						return resourceMutationError(auditCtx, err)
					}
					return successResult("Cuenta actualizada.", map[string]any{
						"executed":  true,
						"accountId": updated.ID,
					})
				})
		},
	}
}

// --- reconcile_account_balance ---

type reconcileAccountBalanceArgs struct {
	AccountID          string `json:"accountId"`
	CurrentAmountCents int64  `json:"currentAmountCents"`
}

func newReconcileAccountBalanceTool(data Store, confirmer *Confirmer, userID string) Tool {
	const toolName = "reconcile_account_balance"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Concilia el saldo real de una cuenta con seguimiento de saldo habilitado (para débito es el saldo actual; " +
				"para crédito es el crédito disponible actual). Registra un ajuste en el libro de saldos. Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["accountId", "currentAmountCents"],
				"properties": {
					"accountId": {"type": "string", "description": "ID de la cuenta con seguimiento de saldo, resuelto con list_accounts"},
					"currentAmountCents": {"type": "integer", "description": "Saldo real en centavos (débito: saldo actual; crédito: crédito disponible actual, >= 0)"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[reconcileAccountBalanceArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.AccountID) == "" {
				return errorResult("accountId es requerido.", false), nil
			}
			account, ok, err := lookupAccount(ctx, data, userID, args.AccountID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			if !ok {
				return errorResult("La cuenta indicada no existe.", false), nil
			}
			if !account.BalanceTrackingEnabled {
				return errorResult("La cuenta requiere seguimiento de saldo habilitado para conciliar.", false), nil
			}

			var previousAmount int64
			switch account.Type {
			case "debit":
				if account.BalanceCents == nil {
					return errorResult("La cuenta tiene un estado de saldo inválido para esta operación.", false), nil
				}
				previousAmount = *account.BalanceCents
			case "credit":
				if account.CreditLimitCents == nil || account.AvailableCreditCents == nil {
					return errorResult("La cuenta tiene un estado de saldo inválido para esta operación.", false), nil
				}
				if args.CurrentAmountCents < 0 {
					return errorResult("currentAmountCents no puede ser negativo para cuentas de crédito.", false), nil
				}
				previousAmount = *account.AvailableCreditCents
			default:
				return errorResult("La cuenta tiene un tipo inválido para esta operación.", false), nil
			}

			if token := ConfirmationTokenFromContext(ctx); token != "" && confirmer.Verify(token, userID, toolName, raw) == nil {
				auditCtx := store.WithChangeAudit(ctx, toolName, stableIdempotencyKey(token))
				updated, err := data.ReconcileAccountBalance(auditCtx, userID, args.AccountID, args.CurrentAmountCents)
				if err != nil {
					if replay, replayErr, ok := idempotentDeletedReplayResult(err, "La conciliación de saldo ya se había aplicado y después se deshizo; no se repitió.", "accountId"); ok {
						return replay, replayErr
					}
					return resourceMutationError(auditCtx, err)
				}
				return successResult("Saldo de cuenta conciliado.", map[string]any{
					"executed":           true,
					"accountId":          updated.ID,
					"currentAmountCents": args.CurrentAmountCents,
					"deltaCents":         args.CurrentAmountCents - previousAmount,
				})
			}

			if args.CurrentAmountCents == previousAmount {
				return errorResult("El saldo actual de la cuenta ya coincide con currentAmountCents; no hace falta conciliar.", false), nil
			}
			proposal := map[string]any{
				"accountId":           account.ID,
				"accountName":         account.Name,
				"accountType":         account.Type,
				"previousAmountCents": previousAmount,
				"currentAmountCents":  args.CurrentAmountCents,
				"deltaCents":          args.CurrentAmountCents - previousAmount,
			}
			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Conciliación de saldo de cuenta pendiente de confirmación.", proposal,
				func(_ context.Context) (ToolResult, error) {
					return ToolResult{}, errors.New("unreachable confirmed account reconciliation")
				})
		},
	}
}

// --- create_category ---

type createCategoryArgs struct {
	Name     string  `json:"name"`
	Kind     string  `json:"kind"`
	Color    *string `json:"color"`
	Icon     *string `json:"icon"`
	ParentID *string `json:"parentId"`
	Order    *int    `json:"order"`
}

func newCreateCategoryTool(data Store, confirmer *Confirmer, userID string) Tool {
	const toolName = "create_category"
	return Tool{
		Definition: ToolDefinition{
			Name:        toolName,
			Description: "Crea una categoría de gasto o ingreso. Color, ícono y orden toman valores por defecto si se envían como null. Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["name", "kind", "color", "icon", "parentId", "order"],
				"properties": {
					"name": {"type": "string", "minLength": 1, "maxLength": 120},
					"kind": {"type": "string", "enum": ["expense", "income"]},
					"color": {"type": ["string", "null"], "enum": ["blue", "green", "red", "purple", "yellow", "orange", "cyan", "pink", "gray", null], "description": "Color de la categoría. null usa gray"},
					"icon": {"type": ["string", "null"], "minLength": 1, "maxLength": 64, "description": "Nombre del ícono. null usa tag"},
					"parentId": {"type": ["string", "null"], "description": "ID de categoría padre del mismo tipo (de list_categories). null si es raíz"},
					"order": {"type": ["integer", "null"], "minimum": 0, "description": "Orden de despliegue (>= 0). null usa 0"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[createCategoryArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if msg := validateRequiredText("name", args.Name, maxResourceNameLength); msg != "" {
				return errorResult(msg, false), nil
			}
			if args.Kind != "expense" && args.Kind != "income" {
				return errorResult("kind debe ser expense o income.", false), nil
			}
			color := defaultCategoryColor
			if args.Color != nil {
				if _, ok := validCategoryColors[*args.Color]; !ok {
					return errorResult("color debe ser uno de: blue, green, red, purple, yellow, orange, cyan, pink o gray.", false), nil
				}
				color = *args.Color
			}
			icon := defaultCategoryIcon
			if args.Icon != nil {
				if msg := validateOptionalText("icon", args.Icon, maxCategoryIconLength); msg != "" {
					return errorResult(msg, false), nil
				}
				icon = strings.TrimSpace(*args.Icon)
			}
			order := 0
			if args.Order != nil {
				if *args.Order < 0 {
					return errorResult("order no puede ser negativo.", false), nil
				}
				order = *args.Order
			}
			var parentName string
			if args.ParentID != nil {
				if strings.TrimSpace(*args.ParentID) == "" {
					return errorResult("parentId no puede quedar vacío; usa null si no tiene categoría padre.", false), nil
				}
				parent, ok, err := lookupCategory(ctx, data, userID, args.ParentID)
				if err != nil {
					return resourceLookupError(ctx, err)
				}
				if !ok || parent.Kind != args.Kind {
					return errorResult("La categoría padre indicada no existe o no coincide con el tipo.", false), nil
				}
				parentName = parent.Name
			}

			proposal := map[string]any{
				"name":     strings.TrimSpace(args.Name),
				"kind":     args.Kind,
				"color":    color,
				"icon":     icon,
				"parentId": args.ParentID,
				"order":    order,
			}
			if parentName != "" {
				proposal["parentName"] = parentName
			}
			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Creación de categoría pendiente de confirmación.", proposal,
				func(auditCtx context.Context) (ToolResult, error) {
					created, err := data.CreateCategory(auditCtx, userID, store.CategoryInput{
						Name:      strings.TrimSpace(args.Name),
						Kind:      args.Kind,
						Color:     color,
						Icon:      icon,
						ParentID:  args.ParentID,
						SortOrder: order,
					})
					if err != nil {
						if replay, replayErr, ok := idempotentDeletedReplayResult(err, "La categoría ya se había creado y después fue eliminada; no se recreó.", "categoryId"); ok {
							return replay, replayErr
						}
						return resourceMutationError(auditCtx, err)
					}
					return successResult("Categoría creada.", map[string]any{
						"executed":   true,
						"categoryId": created.ID,
					})
				})
		},
	}
}

// --- update_category ---

type updateCategoryArgs struct {
	CategoryID string  `json:"categoryId"`
	Name       *string `json:"name"`
	Color      *string `json:"color"`
	Icon       *string `json:"icon"`
	ParentID   *string `json:"parentId"`
	Order      *int    `json:"order"`
}

func newUpdateCategoryTool(data Store, confirmer *Confirmer, userID string) Tool {
	const toolName = "update_category"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Actualiza campos de una categoría existente (nombre, color, ícono, categoría padre u orden). " +
				"Un campo en null significa 'no cambiar'. No elimina categorías. Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["categoryId", "name", "color", "icon", "parentId", "order"],
				"properties": {
					"categoryId": {"type": "string", "description": "ID de la categoría, resuelto con list_categories"},
					"name": {"type": ["string", "null"], "minLength": 1, "maxLength": 120, "description": "Nuevo nombre. null para no cambiarlo"},
					"color": {"type": ["string", "null"], "enum": ["blue", "green", "red", "purple", "yellow", "orange", "cyan", "pink", "gray", null], "description": "Nuevo color. null para no cambiarlo"},
					"icon": {"type": ["string", "null"], "minLength": 1, "maxLength": 64, "description": "Nuevo ícono. null para no cambiarlo"},
					"parentId": {"type": ["string", "null"], "description": "Nueva categoría padre del mismo tipo. null para no cambiarla"},
					"order": {"type": ["integer", "null"], "minimum": 0, "description": "Nuevo orden (>= 0). null para no cambiarlo"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[updateCategoryArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.CategoryID) == "" {
				return errorResult("categoryId es requerido.", false), nil
			}
			if args.Name == nil && args.Color == nil && args.Icon == nil &&
				args.ParentID == nil && args.Order == nil {
				return errorResult("No hay cambios que aplicar; especifica al menos un campo distinto de null.", false), nil
			}
			if msg := validateOptionalText("name", args.Name, maxResourceNameLength); msg != "" {
				return errorResult(msg, false), nil
			}
			if args.Color != nil {
				if _, ok := validCategoryColors[*args.Color]; !ok {
					return errorResult("color debe ser uno de: blue, green, red, purple, yellow, orange, cyan, pink o gray.", false), nil
				}
			}
			if msg := validateOptionalText("icon", args.Icon, maxCategoryIconLength); msg != "" {
				return errorResult(msg, false), nil
			}
			if args.Order != nil && *args.Order < 0 {
				return errorResult("order no puede ser negativo.", false), nil
			}
			if args.ParentID != nil && strings.TrimSpace(*args.ParentID) == "" {
				return errorResult("parentId no puede quedar vacío; usa null para no cambiarlo.", false), nil
			}

			categories, err := data.ListCategories(ctx, userID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			existing, ok := findCategoryByID(categories, args.CategoryID)
			if !ok {
				return errorResult("La categoría indicada no existe.", false), nil
			}

			var parentName string
			if args.ParentID != nil {
				if *args.ParentID == args.CategoryID {
					return errorResult("Una categoría no puede ser su propia categoría padre.", false), nil
				}
				parent, ok := findCategoryByID(categories, *args.ParentID)
				if !ok || parent.Kind != existing.Kind {
					return errorResult("La categoría padre indicada no existe o no coincide con el tipo.", false), nil
				}
				parentName = parent.Name
			}

			proposal := map[string]any{
				"categoryId":   existing.ID,
				"categoryName": existing.Name,
			}
			patch := store.CategoryPatch{}
			if args.Name != nil {
				trimmed := strings.TrimSpace(*args.Name)
				patch.Name = &trimmed
				proposal["name"] = trimmed
			}
			if args.Color != nil {
				patch.Color = args.Color
				proposal["color"] = *args.Color
			}
			if args.Icon != nil {
				trimmed := strings.TrimSpace(*args.Icon)
				patch.Icon = &trimmed
				proposal["icon"] = trimmed
			}
			if args.ParentID != nil {
				patch.ParentID = store.Field[string]{Set: true, Value: args.ParentID}
				proposal["parentId"] = *args.ParentID
				proposal["parentName"] = parentName
			}
			if args.Order != nil {
				patch.SortOrder = args.Order
				proposal["order"] = *args.Order
			}

			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Actualización de categoría pendiente de confirmación.", proposal,
				func(auditCtx context.Context) (ToolResult, error) {
					updated, err := data.UpdateCategory(auditCtx, userID, args.CategoryID, patch)
					if err != nil {
						return resourceMutationError(auditCtx, err)
					}
					return successResult("Categoría actualizada.", map[string]any{
						"executed":   true,
						"categoryId": updated.ID,
					})
				})
		},
	}
}
