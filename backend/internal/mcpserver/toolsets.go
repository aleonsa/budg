package mcpserver

import (
	"errors"
	"slices"
	"strings"
)

const (
	ToolsetCore     = "core"
	ToolsetCards    = "cards"
	ToolsetLoans    = "loans"
	ToolsetPlanning = "planning"
	ToolsetAdmin    = "admin"
)

var allToolsets = []string{
	ToolsetCore,
	ToolsetCards,
	ToolsetLoans,
	ToolsetPlanning,
	ToolsetAdmin,
}

var validToolsets = map[string]struct{}{
	ToolsetCore:     {},
	ToolsetCards:    {},
	ToolsetLoans:    {},
	ToolsetPlanning: {},
	ToolsetAdmin:    {},
}

// toolToolset classifies every known MCP tool into its functional group.
var toolToolset = map[string]string{
	// core: primary reads, transactions, and change-log undo.
	"list_accounts":          ToolsetCore,
	"list_categories":        ToolsetCore,
	"search_transactions":    ToolsetCore,
	"get_financial_summary":  ToolsetCore,
	"get_cash_flow_forecast": ToolsetCore,
	"create_transaction":     ToolsetCore,
	"update_transaction":     ToolsetCore,
	"delete_transaction":     ToolsetCore,
	"list_recent_changes":    ToolsetCore,
	"undo_change":            ToolsetCore,

	// planning: budgets, savings goals, recurring templates, MSI, and yields.
	"list_budgets":                 ToolsetPlanning,
	"create_budget":                ToolsetPlanning,
	"update_budget":                ToolsetPlanning,
	"delete_budget":                ToolsetPlanning,
	"list_savings_goals":           ToolsetPlanning,
	"create_savings_goal":          ToolsetPlanning,
	"update_savings_goal":          ToolsetPlanning,
	"delete_savings_goal":          ToolsetPlanning,
	"list_recurring_transactions":  ToolsetPlanning,
	"create_recurring_transaction": ToolsetPlanning,
	"update_recurring_transaction": ToolsetPlanning,
	"delete_recurring_transaction": ToolsetPlanning,
	"list_msi_purchases":           ToolsetPlanning,
	"create_msi_purchase":          ToolsetPlanning,
	"update_msi_purchase":          ToolsetPlanning,
	"delete_msi_purchase":          ToolsetPlanning,
	"list_account_yields":          ToolsetPlanning,
	"reconcile_account_yield":      ToolsetPlanning,

	// cards: credit card statements and payments.
	"list_credit_card_statements": ToolsetCards,
	"pay_credit_card":             ToolsetCards,

	// loans: loan listing, detail, installments, and extra principal payments.
	"list_loans":             ToolsetLoans,
	"get_loan":               ToolsetLoans,
	"pay_loan_installment":   ToolsetLoans,
	"add_loan_extra_payment": ToolsetLoans,

	// admin: account and category lifecycle and balance reconciliation.
	"create_account":            ToolsetAdmin,
	"update_account":            ToolsetAdmin,
	"reconcile_account_balance": ToolsetAdmin,
	"create_category":           ToolsetAdmin,
	"update_category":           ToolsetAdmin,
}

// toolDescriptions provides short Spanish descriptions with one concrete
// arguments example per tool, tailored for small local models. They live in
// the MCP adapter so internal/agent definitions stay untouched.
var toolDescriptions = map[string]string{
	"list_accounts":                `Lista las cuentas con saldo y crédito disponible. Ejemplo: {"includeInactive": false}`,
	"list_categories":              `Lista las categorías de gasto o ingreso. Ejemplo: {"kind": "expense"}`,
	"search_transactions":          `Busca movimientos por fecha, tipo, cuenta o categoría. Ejemplo: {"startDate": "2026-12-01", "accountId": "Banamex Oro", "limit": 20}`,
	"get_financial_summary":        `Resume ingresos, gastos y balance neto en un rango de fechas. Ejemplo: {"startDate": "2026-12-01", "endDate": "2026-12-31"}`,
	"get_cash_flow_forecast":       `Proyecta saldo líquido y pagos programados a 30, 60 o 90 días. Ejemplo: {"daysAhead": 30}`,
	"list_recent_changes":          `Lista los cambios recientes registrados en la bitácora. Ejemplo: {"limit": 10}`,
	"create_transaction":           `Registra un gasto, ingreso o transferencia. Ejemplo: {"type": "expense", "amount": "250.50", "accountId": "4915", "categoryId": "Comida", "date": "2026-12-03", "description": "Tacos"}`,
	"update_transaction":           `Corrige monto, categoría, fecha, descripción o comercio de un movimiento. Ejemplo: {"transactionId": "<uuid>", "amount": "300.00", "categoryId": "Comida"}`,
	"delete_transaction":           `Elimina un movimiento existente por su ID. Ejemplo: {"transactionId": "<uuid>"}`,
	"undo_change":                  `Deshace un cambio de la bitácora por su ID. Ejemplo: {"changeId": "<uuid>"}`,
	"list_budgets":                 `Lista presupuestos con monto, gastado y restante del ciclo actual. Ejemplo: {}`,
	"create_budget":                `Crea un presupuesto semanal, mensual o anual (categoryId null = general). Ejemplo: {"categoryId": "Comida", "amount": "4000.00", "period": "monthly", "startDate": "2026-12-01"}`,
	"update_budget":                `Reemplaza un presupuesto; consulta list_budgets primero y envía todos los campos actuales (categoryId null = general). Ejemplo: {"budgetId": "<uuid>", "categoryId": "Comida", "amount": "4500.00", "period": "monthly", "startDate": "2026-12-01"}`,
	"delete_budget":                `Elimina un presupuesto existente por su ID. Ejemplo: {"budgetId": "<uuid>"}`,
	"list_savings_goals":           `Lista metas de ahorro con progreso y monto restante. Ejemplo: {"includeCompleted": false}`,
	"create_savings_goal":          `Crea una meta de ahorro con saldo inicial cero. Ejemplo: {"name": "Fondo de emergencia", "targetAmount": "50000.00", "accountId": "Nómina", "order": 0}`,
	"update_savings_goal":          `Reemplaza una meta de ahorro; consulta list_savings_goals primero y envía todos los campos actuales (usa null para dejarlo vacío). Ejemplo: {"goalId": "<uuid>", "name": "Vacaciones", "targetAmount": "20000.00", "targetDate": "2027-06-01", "accountId": "Nómina", "order": 1}`,
	"delete_savings_goal":          `Elimina una meta de ahorro por su ID. Ejemplo: {"goalId": "<uuid>"}`,
	"list_recurring_transactions":  `Lista gastos recurrentes y su próxima fecha de aplicación. Ejemplo: {"includeInactive": false}`,
	"create_recurring_transaction": `Crea una plantilla de gasto recurrente mensual o anual. Ejemplo: {"accountId": "4915", "categoryId": "Suscripciones", "description": "Spotify", "amount": "129.00", "frequency": "monthly", "startDate": "2026-12-01"}`,
	"update_recurring_transaction": `Reemplaza un gasto recurrente; consulta list_recurring_transactions primero y envía todos los campos actuales (usa null para dejarlo vacío). Ejemplo: {"recurringId": "<uuid>", "accountId": "4915", "categoryId": "Suscripciones", "description": "Spotify", "merchant": "Spotify", "amount": "149.00", "frequency": "monthly", "startDate": "2026-12-01", "isActive": true}`,
	"delete_recurring_transaction": `Elimina una plantilla de gasto recurrente por su ID. Ejemplo: {"recurringId": "<uuid>"}`,
	"list_msi_purchases":           `Lista compras a meses sin intereses con cuotas y deuda restante. Ejemplo: {"status": "active"}`,
	"create_msi_purchase":          `Registra una compra a meses sin intereses en una tarjeta de crédito. Ejemplo: {"accountId": "Banamex Oro", "categoryId": "Tecnología", "description": "Laptop", "totalAmount": "18000.00", "installmentCount": 12, "startDate": "2026-12-01"}`,
	"update_msi_purchase":          `Reemplaza una compra MSI y regenera su calendario; consulta list_msi_purchases primero y envía todos los campos actuales (usa null para dejarlo vacío). Ejemplo: {"msiPurchaseId": "<uuid>", "accountId": "Banamex Oro", "categoryId": "Tecnología", "description": "Laptop", "merchant": "Apple", "totalAmount": "18000.00", "installmentCount": 6, "startDate": "2026-12-01"}`,
	"delete_msi_purchase":          `Elimina una compra MSI por su ID. Ejemplo: {"msiPurchaseId": "<uuid>"}`,
	"list_account_yields":          `Lista cuentas de ahorro con tasa anual y rendimiento estimado. Ejemplo: {}`,
	"reconcile_account_yield":      `Concilia el saldo real de una cuenta de ahorro y registra rendimientos. Ejemplo: {"accountId": "Nómina", "expectedBudgBalance": "10000.00", "currentBalance": "10120.50"}`,
	"list_credit_card_statements":  `Lista los estados de cuenta confirmados de una tarjeta de crédito. Ejemplo: {"accountId": "Banamex Oro"}`,
	"pay_credit_card":              `Registra el pago de una tarjeta de crédito desde una cuenta de débito (omite amount o creditCardStatementId para pagar el restante del estado pendiente más antiguo). Ejemplo: {"fromAccountId": "Nómina", "creditCardAccountId": "4915", "amount": "3500.00", "date": "2026-12-03"}`,
	"list_loans":                   `Lista préstamos con capital inicial, saldo restante, mensualidad y estado. Ejemplo: {"includePaidOff": false}`,
	"get_loan":                     `Obtiene el detalle de un préstamo y su calendario de pagos. Ejemplo: {"loanId": "<uuid>"}`,
	"pay_loan_installment":         `Registra el pago de la siguiente mensualidad pendiente de un préstamo. Ejemplo: {"loanId": "<uuid>", "date": "2026-12-03", "categoryId": "Créditos"}`,
	"add_loan_extra_payment":       `Registra una aportación adicional a capital en un préstamo activo. Ejemplo: {"loanId": "<uuid>", "amount": "5000.00", "date": "2026-12-03", "categoryId": "Créditos"}`,
	"create_account":               `Crea una cuenta de débito o tarjeta de crédito con seguimiento de saldo. Ejemplo: {"name": "Nu Débito", "type": "debit", "institution": "Nu", "last4": "1234", "currency": "MXN", "balance": "1000.00"}`,
	"update_account":               `Actualiza campos de una cuenta (isActive false desactiva; omite o envía null para no cambiar). Ejemplo: {"accountId": "Banamex Oro", "creditLimit": "50000.00"}`,
	"reconcile_account_balance":    `Concilia el saldo real de una cuenta (débito: saldo actual; crédito: crédito disponible). Ejemplo: {"accountId": "Nómina", "currentAmount": "12500.50"}`,
	"create_category":              `Crea una categoría de gasto o ingreso. Ejemplo: {"name": "Cafeterías", "kind": "expense", "parentId": "Comida"}`,
	"update_category":              `Actualiza campos de una categoría existente (omite o envía null para no cambiar). Ejemplo: {"categoryId": "Comida", "name": "Comida y Restaurantes"}`,
}

// parseToolsets parses a comma-separated MCP_TOOLSETS env value. An empty value
// enables all toolsets to stay backwards-compatible with existing MCP clients;
// small-model clients like Hermes opt into a smaller subset (e.g. "core").
func parseToolsets(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return slices.Clone(allToolsets), nil
	}
	parts := strings.Split(raw, ",")
	return validateToolsets(parts)
}

func validateToolsets(list []string) ([]string, error) {
	if len(list) == 0 {
		return slices.Clone(allToolsets), nil
	}
	seen := make(map[string]struct{}, len(list))
	result := make([]string, 0, len(list))
	for _, entry := range list {
		name := strings.ToLower(strings.TrimSpace(entry))
		if name == "" {
			return nil, errors.New("MCP_TOOLSETS must be a comma-separated list of: core, cards, loans, planning, admin")
		}
		if _, ok := validToolsets[name]; !ok {
			return nil, errors.New("MCP_TOOLSETS must be a comma-separated list of: core, cards, loans, planning, admin")
		}
		if _, dup := seen[name]; dup {
			continue
		}
		seen[name] = struct{}{}
		result = append(result, name)
	}
	return result, nil
}

func toolsetSet(list []string) map[string]struct{} {
	set := make(map[string]struct{}, len(list))
	for _, name := range list {
		set[name] = struct{}{}
	}
	return set
}

func isToolInToolsets(toolName string, enabled map[string]struct{}) bool {
	group, ok := toolToolset[toolName]
	if !ok {
		return false
	}
	_, active := enabled[group]
	return active
}
