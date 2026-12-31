package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aleonsa/budg/backend/internal/store"
)

const (
	defaultRecentChangesLimit = 10
	maxRecentChangesLimit     = 50
)

type listRecentChangesArgs struct {
	Limit *int `json:"limit"`
}

type recentChangeView struct {
	ID         string  `json:"id"`
	CreatedAt  string  `json:"createdAt"`
	Source     string  `json:"source"`
	Tool       string  `json:"tool"`
	EntityType string  `json:"entityType"`
	EntityID   string  `json:"entityId"`
	Summary    string  `json:"summary"`
	Undone     bool    `json:"undone"`
	UndoneAt   *string `json:"undoneAt"`
	UndoOf     *string `json:"undoOf"`
}

func newListRecentChangesTool(data ReadStore, userID string) Tool {
	return Tool{
		Definition: ToolDefinition{
			Name:        "list_recent_changes",
			Description: "Lista los cambios recientes registrados en la bitácora del agente (MCP o asistente interno), con resumen legible, origen y si ya fueron deshechos.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["limit"],
				"properties": {
					"limit": {
						"type": ["integer", "null"],
						"minimum": 1,
						"maximum": 50,
						"description": "Cantidad máxima de cambios recientes a devolver (por defecto 10, máximo 50). null usa el límite por defecto."
					}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[listRecentChangesArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			limit := defaultRecentChangesLimit
			if args.Limit != nil {
				if *args.Limit < 1 || *args.Limit > maxRecentChangesLimit {
					return errorResult(fmt.Sprintf("limit debe estar entre 1 y %d.", maxRecentChangesLimit), false), nil
				}
				limit = *args.Limit
			}
			entries, err := data.ListChangeLogs(ctx, userID, limit)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			views := make([]recentChangeView, 0, len(entries))
			for _, entry := range entries {
				views = append(views, buildRecentChangeView(entry))
			}
			return successResult(
				fmt.Sprintf("%d cambio(s) reciente(s)", len(views)),
				map[string]any{
					"count":   len(views),
					"changes": views,
				},
			)
		},
	}
}

type undoChangeArgs struct {
	ChangeID string `json:"changeId"`
}

func newUndoChangeTool(data Store, confirmer *Confirmer, userID string) Tool {
	const toolName = "undo_change"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Deshace un cambio reciente de la bitácora del agente (últimos 30 días) si el recurso no cambió después. " +
				"No se puede deshacer una reversión previa. Requiere confirmación explícita antes de ejecutarse.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["changeId"],
				"properties": {
					"changeId": {
						"type": "string",
						"description": "ID del cambio en la bitácora a deshacer, obtenido con list_recent_changes"
					}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[undoChangeArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.ChangeID) == "" {
				return errorResult("changeId es requerido.", false), nil
			}

			// Confirmed calls execute directly against the store's atomic
			// transaction so idempotent retries of the same confirmation token
			// succeed cleanly instead of tripping the pre-proposal UndoneAt check.
			if token := ConfirmationTokenFromContext(ctx); token != "" && confirmer.Verify(token, userID, toolName, raw) == nil {
				auditCtx := store.WithChangeAudit(ctx, toolName, stableIdempotencyKey(token))
				undone, err := data.UndoChange(auditCtx, userID, args.ChangeID, store.DefaultChangeUndoWindow)
				if err != nil {
					if errors.Is(err, store.ErrNotFound) {
						return errorResult("El cambio indicado no existe en la bitácora.", false), nil
					}
					return resourceMutationError(ctx, err)
				}
				return successResult("Cambio deshecho.", map[string]any{
					"executed":     true,
					"changeId":     args.ChangeID,
					"undoChangeId": undone.UndoChange.ID,
					"entityType":   undone.EntityType,
					"entityId":     undone.EntityID,
				})
			}

			entry, err := data.GetChangeLog(ctx, userID, args.ChangeID)
			if err != nil {
				if errors.Is(err, store.ErrNotFound) {
					return errorResult("El cambio indicado no existe en la bitácora.", false), nil
				}
				return resourceLookupError(ctx, err)
			}
			if entry.UndoOf != nil {
				return errorResult("No se puede deshacer una reversión; vuelve a aplicar el cambio manualmente si lo necesitas.", false), nil
			}
			if entry.UndoneAt != nil {
				return errorResult("Ese cambio ya fue deshecho y no se puede deshacer dos veces.", false), nil
			}
			if time.Since(entry.CreatedAt) > store.DefaultChangeUndoWindow {
				return errorResult("Ese cambio supera el límite de 30 días para deshacer.", false), nil
			}

			view := buildRecentChangeView(entry)
			proposal := map[string]any{
				"changeId":   entry.ID,
				"tool":       entry.Tool,
				"entityType": entry.EntityType,
				"entityId":   entry.EntityID,
				"source":     entry.Source,
				"createdAt":  view.CreatedAt,
				"summary":    view.Summary,
			}
			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Reversión de cambio pendiente de confirmación.", proposal,
				func(_ context.Context) (ToolResult, error) {
					return ToolResult{}, errors.New("unreachable confirmed undo")
				})
		},
	}
}

func buildRecentChangeView(entry store.AgentChangeLog) recentChangeView {
	var undoneAt *string
	if entry.UndoneAt != nil {
		formatted := entry.UndoneAt.UTC().Format(time.RFC3339)
		undoneAt = &formatted
	}
	return recentChangeView{
		ID:         entry.ID,
		CreatedAt:  entry.CreatedAt.UTC().Format(time.RFC3339),
		Source:     entry.Source,
		Tool:       entry.Tool,
		EntityType: entry.EntityType,
		EntityID:   entry.EntityID,
		Summary:    summarizeChangeLog(entry),
		Undone:     entry.UndoneAt != nil,
		UndoneAt:   undoneAt,
		UndoOf:     entry.UndoOf,
	}
}

func summarizeChangeLog(entry store.AgentChangeLog) string {
	action := changeActionLabel(entry)
	entity := changeEntityLabel(entry.EntityType)
	detail := changeSnapshotDetail(entry)
	if detail != "" {
		return fmt.Sprintf("%s %s: %s", action, entity, detail)
	}
	return fmt.Sprintf("%s %s (%s)", action, entity, entry.EntityID)
}

func changeActionLabel(entry store.AgentChangeLog) string {
	if entry.UndoOf != nil {
		return "Deshizo cambio en"
	}
	if entry.Tool == "reconcile_account_balance" {
		return "Concilió saldo de"
	}
	if entry.Tool == "pay_credit_card" || entry.Tool == "pay_loan_installment" || entry.Tool == "add_loan_extra_payment" {
		return "Registró"
	}
	switch {
	case len(entry.Before) == 0 && len(entry.After) > 0:
		if entry.EntityType == store.ChangeEntityYieldReconciliation {
			return "Registró"
		}
		return "Creó"
	case len(entry.Before) > 0 && len(entry.After) > 0:
		return "Editó"
	case len(entry.Before) > 0 && len(entry.After) == 0:
		return "Eliminó"
	default:
		return entry.Tool
	}
}

func changeEntityLabel(entityType string) string {
	switch entityType {
	case store.ChangeEntityTransaction:
		return "movimiento"
	case store.ChangeEntityBudget:
		return "presupuesto"
	case store.ChangeEntitySavingsGoal:
		return "meta de ahorro"
	case store.ChangeEntityRecurringTransaction:
		return "gasto recurrente"
	case store.ChangeEntityMSIPurchase:
		return "compra MSI"
	case store.ChangeEntityYieldReconciliation:
		return "conciliación de rendimientos"
	case store.ChangeEntityLoanPayment:
		return "pago de préstamo"
	case store.ChangeEntityAccount:
		return "cuenta"
	case store.ChangeEntityCategory:
		return "categoría"
	default:
		return entityType
	}
}

func changeSnapshotDetail(entry store.AgentChangeLog) string {
	raw := entry.After
	if len(raw) == 0 {
		raw = entry.Before
	}
	if len(raw) == 0 {
		return ""
	}
	switch entry.EntityType {
	case store.ChangeEntityTransaction:
		var tx store.Transaction
		if json.Unmarshal(raw, &tx) == nil {
			return fmt.Sprintf("%s (%s, %s)", tx.Description, formatPesos(tx.Amount), tx.Date)
		}
	case store.ChangeEntityBudget:
		var b store.Budget
		if json.Unmarshal(raw, &b) == nil {
			return fmt.Sprintf("%s (%s, desde %s)", formatPesos(b.Amount), b.Period, b.StartDate)
		}
	case store.ChangeEntitySavingsGoal:
		var g store.SavingsGoal
		if json.Unmarshal(raw, &g) == nil {
			return fmt.Sprintf("%s (meta %s)", g.Name, formatPesos(g.TargetAmount))
		}
	case store.ChangeEntityRecurringTransaction:
		var r store.RecurringTransaction
		if json.Unmarshal(raw, &r) == nil {
			return fmt.Sprintf("%s (%s, %s)", r.Description, formatPesos(r.Amount), r.Frequency)
		}
	case store.ChangeEntityMSIPurchase:
		var m store.MSIPurchase
		if json.Unmarshal(raw, &m) == nil {
			return fmt.Sprintf("%s (%s en %d meses)", m.Description, formatPesos(m.TotalAmount), m.InstallmentCount)
		}
	case store.ChangeEntityYieldReconciliation:
		var y store.YieldReconciliation
		if json.Unmarshal(raw, &y) == nil {
			return fmt.Sprintf("rendimiento %s (%s)", formatPesos(y.YieldCents), y.Date)
		}
	case store.ChangeEntityLoanPayment:
		var lp store.LoanPayment
		if json.Unmarshal(raw, &lp) == nil {
			amount := lp.TotalCents
			if lp.PaidTotalCents != nil {
				amount = *lp.PaidTotalCents
			}
			date := lp.DueDate
			if lp.PaidAt != nil {
				date = *lp.PaidAt
			}
			if lp.Sequence == 0 {
				return fmt.Sprintf("aportación a capital (%s, %s)", formatPesos(amount), date)
			}
			return fmt.Sprintf("mensualidad %d (%s, %s)", lp.Sequence, formatPesos(amount), date)
		}
	case store.ChangeEntityAccount:
		var a store.Account
		if json.Unmarshal(raw, &a) == nil {
			if a.Last4 != "" {
				return fmt.Sprintf("%s (%s, ••••%s)", a.Name, a.Type, a.Last4)
			}
			return fmt.Sprintf("%s (%s)", a.Name, a.Type)
		}
	case store.ChangeEntityCategory:
		var c store.Category
		if json.Unmarshal(raw, &c) == nil {
			return fmt.Sprintf("%s (%s)", c.Name, c.Kind)
		}
	}
	return ""
}

func formatPesos(cents int64) string {
	sign := ""
	if cents < 0 {
		sign = "-"
		cents = -cents
	}
	return fmt.Sprintf("%s$%d.%02d", sign, cents/100, cents%100)
}
