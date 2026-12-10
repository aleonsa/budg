package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/aleonsa/budg/backend/internal/store"
)

const maxLoanAmountCents int64 = 1_000_000_000_000

// --- list_credit_card_statements ---

type listCreditCardStatementsArgs struct {
	AccountID string `json:"accountId"`
}

type creditCardStatementView struct {
	ID                    string `json:"id"`
	AccountID             string `json:"accountId"`
	CycleStartDate        string `json:"cycleStartDate"`
	CycleEndDate          string `json:"cycleEndDate"`
	PaymentDueDate        string `json:"paymentDueDate"`
	StatementBalanceCents int64  `json:"statementBalanceCents"`
	MinimumPaymentCents   *int64 `json:"minimumPaymentCents"`
	PaidAmountCents       int64  `json:"paidAmountCents"`
	RemainingCents        int64  `json:"remainingCents"`
	Status                string `json:"status"`
}

func newListCreditCardStatementsTool(data ReadStore, userID string) Tool {
	return Tool{
		Definition: ToolDefinition{
			Name: "list_credit_card_statements",
			Description: "Lista los estados de cuenta confirmados de una tarjeta de crédito: fechas de corte y vencimiento, " +
				"saldo del estado, pago mínimo, monto pagado, monto restante y estado (pending, partial, paid, overdue).",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["accountId"],
				"properties": {
					"accountId": {"type": "string", "description": "ID de la tarjeta de crédito, resuelto con list_accounts"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[listCreditCardStatementsArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.AccountID) == "" {
				return errorResult("accountId es requerido.", false), nil
			}
			accounts, err := data.ListAccounts(ctx, userID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			account, ok := findAccountByID(accounts, args.AccountID)
			if !ok || account.Type != "credit" {
				return errorResult("La cuenta indicada no existe o no es una tarjeta de crédito.", false), nil
			}
			statements, err := data.ListCreditCardStatements(ctx, userID, account.ID)
			if err != nil {
				if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrInvalidAccountShape) {
					return errorResult("La cuenta indicada no existe o no es una tarjeta de crédito.", false), nil
				}
				return resourceLookupError(ctx, err)
			}
			views := make([]creditCardStatementView, 0, len(statements))
			for _, st := range statements {
				remaining := st.StatementBalanceCents - st.PaidAmountCents
				if remaining < 0 {
					remaining = 0
				}
				views = append(views, creditCardStatementView{
					ID:                    st.ID,
					AccountID:             st.AccountID,
					CycleStartDate:        st.CycleStartDate,
					CycleEndDate:          st.CycleEndDate,
					PaymentDueDate:        st.PaymentDueDate,
					StatementBalanceCents: st.StatementBalanceCents,
					MinimumPaymentCents:   st.MinimumPaymentCents,
					PaidAmountCents:       st.PaidAmountCents,
					RemainingCents:        remaining,
					Status:                st.Status,
				})
			}
			return successResult(
				fmt.Sprintf("%d estado(s) de cuenta", len(views)),
				map[string]any{
					"accountId":   account.ID,
					"accountName": account.Name,
					"statements":  views,
				},
			)
		},
	}
}

// --- pay_credit_card ---

type payCreditCardArgs struct {
	FromAccountID         string  `json:"fromAccountId"`
	CreditCardAccountID   string  `json:"creditCardAccountId"`
	CreditCardStatementID *string `json:"creditCardStatementId"`
	AmountCents           *int64  `json:"amountCents"`
	Date                  *string `json:"date"`
	Description           *string `json:"description"`
}

func oldestUnpaidStatement(statements []store.CreditCardStatement) (store.CreditCardStatement, bool) {
	var best store.CreditCardStatement
	found := false
	for _, st := range statements {
		if st.Status == "paid" {
			continue
		}
		if !found ||
			st.PaymentDueDate < best.PaymentDueDate ||
			(st.PaymentDueDate == best.PaymentDueDate && st.CycleEndDate < best.CycleEndDate) ||
			(st.PaymentDueDate == best.PaymentDueDate && st.CycleEndDate == best.CycleEndDate && st.ID < best.ID) {
			best = st
			found = true
		}
	}
	return best, found
}

func findStatementByID(statements []store.CreditCardStatement, id string) (store.CreditCardStatement, bool) {
	for _, st := range statements {
		if st.ID == id {
			return st, true
		}
	}
	return store.CreditCardStatement{}, false
}

func newPayCreditCardTool(data Store, confirmer *Confirmer, userID, currentDate string) Tool {
	const toolName = "pay_credit_card"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Registra el pago de una tarjeta de crédito como transferencia desde una cuenta de débito ligada a un estado de cuenta. " +
				"Si creditCardStatementId es null, selecciona el estado pendiente o vencido más antiguo; si amountCents es null, paga el saldo restante de ese estado. " +
				"Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["fromAccountId", "creditCardAccountId", "creditCardStatementId", "amountCents", "date", "description"],
				"properties": {
					"fromAccountId": {"type": "string", "description": "ID de la cuenta de débito origen, resuelto con list_accounts"},
					"creditCardAccountId": {"type": "string", "description": "ID de la tarjeta de crédito destino, resuelto con list_accounts"},
					"creditCardStatementId": {"type": ["string", "null"], "description": "ID del estado de cuenta (de list_credit_card_statements). null elige el estado pendiente/vencido más antiguo"},
					"amountCents": {"type": ["integer", "null"], "minimum": 1, "description": "Monto a pagar en centavos. null paga el restante del estado elegido"},
					"date": {"type": ["string", "null"], "description": "Fecha YYYY-MM-DD del pago. null usa la fecha actual"},
					"description": {"type": ["string", "null"], "maxLength": 240, "description": "Descripción del pago. null genera una descripción automática"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[payCreditCardArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.FromAccountID) == "" {
				return errorResult("fromAccountId es requerido.", false), nil
			}
			if strings.TrimSpace(args.CreditCardAccountID) == "" {
				return errorResult("creditCardAccountId es requerido.", false), nil
			}
			if args.FromAccountID == args.CreditCardAccountID {
				return errorResult("La cuenta origen y la tarjeta destino deben ser distintas.", false), nil
			}
			if args.CreditCardStatementID != nil && strings.TrimSpace(*args.CreditCardStatementID) == "" {
				return errorResult("creditCardStatementId no puede quedar vacío; usa null para elegir el más antiguo.", false), nil
			}
			if args.AmountCents != nil && *args.AmountCents <= 0 {
				return errorResult("amountCents debe ser mayor a cero.", false), nil
			}
			date := currentDate
			if args.Date != nil {
				if err := validateOptionalDate(*args.Date); err != nil || *args.Date == "" {
					return errorResult("date debe ser null o una fecha válida YYYY-MM-DD.", false), nil
				}
				date = *args.Date
			}
			if msg := validateOptionalText("description", args.Description, maxResourceDescriptionLength); msg != "" {
				return errorResult(msg, false), nil
			}

			accounts, err := data.ListAccounts(ctx, userID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			fromAccount, ok := findAccountByID(accounts, args.FromAccountID)
			if !ok || fromAccount.Type != "debit" || !fromAccount.IsActive {
				return errorResult("La cuenta origen debe ser una cuenta de débito activa del usuario.", false), nil
			}
			cardAccount, ok := findAccountByID(accounts, args.CreditCardAccountID)
			if !ok || cardAccount.Type != "credit" || !cardAccount.IsActive {
				return errorResult("La cuenta destino debe ser una tarjeta de crédito activa del usuario.", false), nil
			}
			if !fromAccount.BalanceTrackingEnabled || !cardAccount.BalanceTrackingEnabled {
				return errorResult("Ambas cuentas deben tener seguimiento de saldo habilitado para ligar el pago al estado de cuenta.", false), nil
			}
			if fromAccount.Currency != cardAccount.Currency {
				return errorResult("Las cuentas deben usar la misma moneda.", false), nil
			}

			// Handle confirmed retries even if the defaulted statement became
			// paid on the first execution (so oldestUnpaidStatement would now
			// point elsewhere or find nothing).
			if token := ConfirmationTokenFromContext(ctx); token != "" && confirmer.Verify(token, userID, toolName, raw) == nil {
				key := stableIdempotencyKey(token)
				txs, err := data.ListTransactions(ctx, userID)
				if err != nil {
					return resourceLookupError(ctx, err)
				}
				for _, tx := range txs {
					if tx.IdempotencyKey != nil && *tx.IdempotencyKey == key {
						return successResult("Pago de tarjeta registrado.", map[string]any{
							"executed":              true,
							"transactionId":         tx.ID,
							"creditCardStatementId": tx.CreditCardStatementID,
							"amountCents":           tx.Amount,
						})
					}
				}
			}

			statements, err := data.ListCreditCardStatements(ctx, userID, cardAccount.ID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			var statement store.CreditCardStatement
			if args.CreditCardStatementID != nil {
				st, found := findStatementByID(statements, *args.CreditCardStatementID)
				if !found {
					return errorResult("El estado de cuenta indicado no existe para esa tarjeta.", false), nil
				}
				statement = st
			} else {
				st, found := oldestUnpaidStatement(statements)
				if !found {
					return errorResult("No hay estados de cuenta pendientes ni vencidos para esa tarjeta.", false), nil
				}
				statement = st
			}

			remaining := statement.StatementBalanceCents - statement.PaidAmountCents
			if remaining < 0 {
				remaining = 0
			}
			amount := remaining
			if args.AmountCents != nil {
				amount = *args.AmountCents
			}
			if amount <= 0 {
				return errorResult("El estado de cuenta indicado ya está pagado; especifica amountCents si deseas registrar un pago adicional.", false), nil
			}

			description := fmt.Sprintf("Pago %s (corte %s)", cardAccount.Name, statement.CycleEndDate)
			if args.Description != nil {
				description = strings.TrimSpace(*args.Description)
			}

			proposal := map[string]any{
				"fromAccountId":         fromAccount.ID,
				"fromAccountName":       fromAccount.Name,
				"creditCardAccountId":   cardAccount.ID,
				"creditCardAccountName": cardAccount.Name,
				"creditCardStatementId": statement.ID,
				"cycleEndDate":          statement.CycleEndDate,
				"paymentDueDate":        statement.PaymentDueDate,
				"statementBalanceCents": statement.StatementBalanceCents,
				"paidAmountCents":       statement.PaidAmountCents,
				"remainingCents":        remaining,
				"amountCents":           amount,
				"date":                  date,
				"description":           description,
			}

			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Pago de tarjeta de crédito pendiente de confirmación.", proposal,
				func(auditCtx context.Context) (ToolResult, error) {
					key := stableIdempotencyKey(ConfirmationTokenFromContext(auditCtx))
					cardID := cardAccount.ID
					stmtID := statement.ID
					created, err := data.CreateTransaction(auditCtx, userID, store.TransactionInput{
						AccountID:             fromAccount.ID,
						Type:                  "transfer",
						Amount:                amount,
						Date:                  date,
						Description:           description,
						TransferToAccount:     &cardID,
						CreditCardStatementID: &stmtID,
						IdempotencyKey:        &key,
					})
					if err != nil {
						if replay, replayErr, ok := idempotentDeletedReplayResult(err, "El pago de tarjeta ya se había registrado y después fue eliminado; no se repitió.", "transactionId"); ok {
							return replay, replayErr
						}
						return resourceMutationError(auditCtx, err)
					}
					return successResult("Pago de tarjeta registrado.", map[string]any{
						"executed":              true,
						"transactionId":         created.ID,
						"creditCardStatementId": stmtID,
						"amountCents":           created.Amount,
					})
				})
		},
	}
}

// --- list_loans ---

type listLoansArgs struct {
	IncludePaidOff bool `json:"includePaidOff"`
}

type loanView struct {
	ID                  string  `json:"id"`
	AccountID           string  `json:"accountId"`
	Description         string  `json:"description"`
	Lender              *string `json:"lender"`
	PrincipalCents      int64   `json:"principalCents"`
	RemainingCents      int64   `json:"remainingCents"`
	AnnualRateBps       int64   `json:"annualRateBps"`
	TermMonths          int     `json:"termMonths"`
	MonthlyPaymentCents int64   `json:"monthlyPaymentCents"`
	StartDate           string  `json:"startDate"`
	DayOfMonth          int     `json:"dayOfMonth"`
	Status              string  `json:"status"`
}

func toLoanView(l store.Loan) loanView {
	return loanView{
		ID:                  l.ID,
		AccountID:           l.AccountID,
		Description:         l.Description,
		Lender:              l.Lender,
		PrincipalCents:      l.PrincipalCents,
		RemainingCents:      l.RemainingCents,
		AnnualRateBps:       l.AnnualRateBps,
		TermMonths:          l.TermMonths,
		MonthlyPaymentCents: l.MonthlyPaymentCents,
		StartDate:           l.StartDate,
		DayOfMonth:          l.DayOfMonth,
		Status:              l.Status,
	}
}

func newListLoansTool(data ReadStore, userID string) Tool {
	return Tool{
		Definition: ToolDefinition{
			Name:        "list_loans",
			Description: "Lista los préstamos del usuario con capital inicial, saldo restante, mensualidad, tasa anual (bps) y estado. Por defecto solo préstamos activos.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["includePaidOff"],
				"properties": {
					"includePaidOff": {"type": ["boolean", "null"], "description": "Incluir préstamos ya liquidados. Usa null si no aplica."}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[listLoansArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			items, err := data.ListLoans(ctx, userID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			views := make([]loanView, 0, len(items))
			var activeRemaining int64
			for _, l := range items {
				if l.Status == "paid_off" && !args.IncludePaidOff {
					continue
				}
				if l.Status == "active" && l.RemainingCents > 0 {
					activeRemaining += l.RemainingCents
				}
				views = append(views, toLoanView(l))
			}
			return successResult(
				fmt.Sprintf("%d préstamo(s)", len(views)),
				map[string]any{
					"loans":                     views,
					"activeRemainingTotalCents": activeRemaining,
				},
			)
		},
	}
}

// --- get_loan ---

type getLoanArgs struct {
	LoanID string `json:"loanId"`
}

type loanPaymentView struct {
	ID                 string  `json:"id"`
	Sequence           int     `json:"sequence"`
	DueDate            string  `json:"dueDate"`
	PrincipalCents     int64   `json:"principalCents"`
	InterestCents      int64   `json:"interestCents"`
	TotalCents         int64   `json:"totalCents"`
	PaidPrincipalCents *int64  `json:"paidPrincipalCents"`
	PaidInterestCents  *int64  `json:"paidInterestCents"`
	PaidTotalCents     *int64  `json:"paidTotalCents"`
	Status             string  `json:"status"`
	TransactionID      *string `json:"transactionId"`
	PaidAt             *string `json:"paidAt"`
}

func nextPendingLoanPayment(payments []store.LoanPayment) (store.LoanPayment, bool) {
	var best store.LoanPayment
	found := false
	for _, p := range payments {
		if p.Status != "pending" {
			continue
		}
		if !found || p.Sequence < best.Sequence {
			best = p
			found = true
		}
	}
	return best, found
}

func newGetLoanTool(data ReadStore, userID string) Tool {
	return Tool{
		Definition: ToolDefinition{
			Name:        "get_loan",
			Description: "Obtiene el detalle de un préstamo y su calendario completo de pagos (mensualidades pagadas, aportaciones a capital, ajustes y mensualidades pendientes).",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["loanId"],
				"properties": {
					"loanId": {"type": "string", "description": "ID del préstamo, resuelto con list_loans"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[getLoanArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.LoanID) == "" {
				return errorResult("loanId es requerido.", false), nil
			}
			loan, payments, err := data.GetLoan(ctx, userID, args.LoanID)
			if err != nil {
				if errors.Is(err, store.ErrNotFound) {
					return errorResult("El préstamo indicado no existe.", false), nil
				}
				return resourceLookupError(ctx, err)
			}
			views := make([]loanPaymentView, 0, len(payments))
			var paidCount, pendingCount int
			for _, p := range payments {
				switch p.Status {
				case "paid":
					paidCount++
				case "pending":
					pendingCount++
				}
				views = append(views, loanPaymentView{
					ID:                 p.ID,
					Sequence:           p.Sequence,
					DueDate:            p.DueDate,
					PrincipalCents:     p.PrincipalCents,
					InterestCents:      p.InterestCents,
					TotalCents:         p.TotalCents,
					PaidPrincipalCents: p.PaidPrincipalCents,
					PaidInterestCents:  p.PaidInterestCents,
					PaidTotalCents:     p.PaidTotalCents,
					Status:             p.Status,
					TransactionID:      p.TransactionID,
					PaidAt:             p.PaidAt,
				})
			}
			dataPayload := map[string]any{
				"loan":         toLoanView(loan),
				"payments":     views,
				"paidCount":    paidCount,
				"pendingCount": pendingCount,
			}
			if next, ok := nextPendingLoanPayment(payments); ok {
				dataPayload["nextPaymentId"] = next.ID
				dataPayload["nextDueDate"] = next.DueDate
				dataPayload["nextTotalCents"] = next.TotalCents
			}
			return successResult(
				fmt.Sprintf("Préstamo %s: %d pendiente(s), %d pagado(s)", loan.Description, pendingCount, paidCount),
				dataPayload,
			)
		},
	}
}

// --- pay_loan_installment ---

type payLoanInstallmentArgs struct {
	LoanID             string  `json:"loanId"`
	PaymentID          *string `json:"paymentId"`
	Date               *string `json:"date"`
	PaidTotalCents     *int64  `json:"paidTotalCents"`
	PaidPrincipalCents *int64  `json:"paidPrincipalCents"`
	PaidInterestCents  *int64  `json:"paidInterestCents"`
	CategoryID         *string `json:"categoryId"`
}

func newPayLoanInstallmentTool(data Store, confirmer *Confirmer, userID, currentDate string) Tool {
	const toolName = "pay_loan_installment"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Registra el pago de la siguiente mensualidad pendiente de un préstamo (crea el gasto en la cuenta del préstamo y recalcula el calendario). " +
				"Si paymentId es null, elige la siguiente mensualidad pendiente. Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["loanId", "paymentId", "date", "paidTotalCents", "paidPrincipalCents", "paidInterestCents", "categoryId"],
				"properties": {
					"loanId": {"type": "string", "description": "ID del préstamo, resuelto con list_loans"},
					"paymentId": {"type": ["string", "null"], "description": "ID de la mensualidad pendiente (de get_loan). null elige la siguiente mensualidad pendiente"},
					"date": {"type": ["string", "null"], "description": "Fecha YYYY-MM-DD del pago. null usa la fecha actual"},
					"paidTotalCents": {"type": ["integer", "null"], "minimum": 1, "description": "Monto total pagado en centavos si difiere del programado. null usa el total programado"},
					"paidPrincipalCents": {"type": ["integer", "null"], "minimum": 0, "description": "Capital pagado en centavos. null usa el capital programado"},
					"paidInterestCents": {"type": ["integer", "null"], "minimum": 0, "description": "Interés pagado en centavos. null usa el interés programado"},
					"categoryId": {"type": ["string", "null"], "description": "Categoría de gasto opcional (de list_categories). null si no aplica"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[payLoanInstallmentArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.LoanID) == "" {
				return errorResult("loanId es requerido.", false), nil
			}
			if args.PaymentID != nil && strings.TrimSpace(*args.PaymentID) == "" {
				return errorResult("paymentId no puede quedar vacío; usa null para elegir la siguiente mensualidad.", false), nil
			}
			date := currentDate
			if args.Date != nil {
				if err := validateOptionalDate(*args.Date); err != nil || *args.Date == "" {
					return errorResult("date debe ser null o una fecha válida YYYY-MM-DD.", false), nil
				}
				date = *args.Date
			}
			if args.PaidTotalCents != nil && (*args.PaidTotalCents <= 0 || *args.PaidTotalCents > maxLoanAmountCents) {
				return errorResult("paidTotalCents debe ser mayor a cero.", false), nil
			}
			if args.PaidPrincipalCents != nil && (*args.PaidPrincipalCents < 0 || *args.PaidPrincipalCents > maxLoanAmountCents) {
				return errorResult("paidPrincipalCents no puede ser negativo.", false), nil
			}
			if args.PaidInterestCents != nil && (*args.PaidInterestCents < 0 || *args.PaidInterestCents > maxLoanAmountCents) {
				return errorResult("paidInterestCents no puede ser negativo.", false), nil
			}
			if args.CategoryID != nil && strings.TrimSpace(*args.CategoryID) == "" {
				return errorResult("categoryId no puede quedar vacío; usa null si no aplica.", false), nil
			}
			category, ok, err := lookupCategory(ctx, data, userID, args.CategoryID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			if !ok || (args.CategoryID != nil && category.Kind != "expense") {
				return errorResult("La categoría de gasto indicada no existe o no pertenece al usuario.", false), nil
			}

			loan, payments, err := data.GetLoan(ctx, userID, args.LoanID)
			if err != nil {
				if errors.Is(err, store.ErrNotFound) {
					return errorResult("El préstamo indicado no existe.", false), nil
				}
				return resourceLookupError(ctx, err)
			}
			nextPending, hasPending := nextPendingLoanPayment(payments)

			// Execute confirmed calls directly through the store so idempotent
			// retries succeed even if the settled installment is no longer pending.
			if token := ConfirmationTokenFromContext(ctx); token != "" && confirmer.Verify(token, userID, toolName, raw) == nil {
				targetID := ""
				if args.PaymentID != nil {
					targetID = *args.PaymentID
				} else if hasPending {
					targetID = nextPending.ID
				}
				auditCtx := store.WithChangeAudit(ctx, toolName, stableIdempotencyKey(token))
				paid, err := data.PayLoanInstallment(auditCtx, userID, args.LoanID, targetID, store.PayLoanPaymentInput{
					Date:               date,
					CategoryID:         args.CategoryID,
					PaidTotalCents:     args.PaidTotalCents,
					PaidPrincipalCents: args.PaidPrincipalCents,
					PaidInterestCents:  args.PaidInterestCents,
				})
				if err != nil {
					if replay, replayErr, ok := idempotentDeletedReplayResult(err, "El pago de préstamo ya se había registrado y después se deshizo; no se repitió.", "paymentId"); ok {
						return replay, replayErr
					}
					return resourceMutationError(auditCtx, err)
				}
				paidTotal := paid.TotalCents
				if paid.PaidTotalCents != nil {
					paidTotal = *paid.PaidTotalCents
				}
				return successResult("Mensualidad de préstamo pagada.", map[string]any{
					"executed":       true,
					"loanId":         loan.ID,
					"paymentId":      paid.ID,
					"sequence":       paid.Sequence,
					"paidTotalCents": paidTotal,
					"transactionId":  paid.TransactionID,
				})
			}

			if !hasPending {
				return errorResult("El préstamo no tiene mensualidades pendientes.", false), nil
			}
			target := nextPending
			if args.PaymentID != nil {
				var found bool
				for _, p := range payments {
					if p.ID == *args.PaymentID {
						found = true
						break
					}
				}
				if !found {
					return errorResult("La mensualidad indicada no existe en este préstamo.", false), nil
				}
				if *args.PaymentID != nextPending.ID {
					return errorResult("Solo se puede pagar la siguiente mensualidad pendiente en orden.", false), nil
				}
			}

			paidTotal := target.TotalCents
			if args.PaidTotalCents != nil {
				paidTotal = *args.PaidTotalCents
			}
			principal := target.PrincipalCents
			if args.PaidPrincipalCents != nil {
				principal = *args.PaidPrincipalCents
			}
			interest := target.InterestCents
			if args.PaidInterestCents != nil {
				interest = *args.PaidInterestCents
			}
			if args.PaidTotalCents != nil && paidTotal < target.TotalCents && args.PaidPrincipalCents == nil {
				return errorResult("Si paidTotalCents es menor al monto programado, especifica paidPrincipalCents.", false), nil
			}
			if principal > loan.RemainingCents || principal+interest > paidTotal {
				return errorResult("El desglose de capital e interés no coincide con el total pagado ni con el saldo restante.", false), nil
			}

			proposal := map[string]any{
				"loanId":             loan.ID,
				"loanDescription":    loan.Description,
				"paymentId":          target.ID,
				"sequence":           target.Sequence,
				"dueDate":            target.DueDate,
				"date":               date,
				"paidTotalCents":     paidTotal,
				"paidPrincipalCents": principal,
				"paidInterestCents":  interest,
				"categoryId":         args.CategoryID,
			}
			if args.CategoryID != nil {
				proposal["categoryName"] = category.Name
			}
			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Pago de mensualidad de préstamo pendiente de confirmación.", proposal,
				func(_ context.Context) (ToolResult, error) {
					return ToolResult{}, errors.New("unreachable confirmed loan pay")
				})
		},
	}
}

// --- add_loan_extra_payment ---

type addLoanExtraPaymentArgs struct {
	LoanID      string  `json:"loanId"`
	AmountCents int64   `json:"amountCents"`
	Date        *string `json:"date"`
	CategoryID  *string `json:"categoryId"`
}

func newAddLoanExtraPaymentTool(data Store, confirmer *Confirmer, userID, currentDate string) Tool {
	const toolName = "add_loan_extra_payment"
	return Tool{
		Definition: ToolDefinition{
			Name: toolName,
			Description: "Registra una aportación adicional a capital en un préstamo activo (crea el gasto en la cuenta del préstamo y recalcula el calendario reduciendo el plazo). " +
				"Requiere confirmación explícita.",
			InputSchema: json.RawMessage(`{
				"type": "object",
				"additionalProperties": false,
				"required": ["loanId", "amountCents", "date", "categoryId"],
				"properties": {
					"loanId": {"type": "string", "description": "ID del préstamo, resuelto con list_loans"},
					"amountCents": {"type": "integer", "minimum": 1, "description": "Monto de la aportación a capital en centavos"},
					"date": {"type": ["string", "null"], "description": "Fecha YYYY-MM-DD de la aportación. null usa la fecha actual"},
					"categoryId": {"type": ["string", "null"], "description": "Categoría de gasto opcional (de list_categories). null si no aplica"}
				}
			}`),
		},
		Handler: func(ctx context.Context, raw json.RawMessage) (ToolResult, error) {
			args, bad := decodeToolArgs[addLoanExtraPaymentArgs](raw)
			if bad != nil {
				return *bad, nil
			}
			if strings.TrimSpace(args.LoanID) == "" {
				return errorResult("loanId es requerido.", false), nil
			}
			if args.AmountCents <= 0 || args.AmountCents > maxLoanAmountCents {
				return errorResult("amountCents debe ser mayor a cero.", false), nil
			}
			date := currentDate
			if args.Date != nil {
				if err := validateOptionalDate(*args.Date); err != nil || *args.Date == "" {
					return errorResult("date debe ser null o una fecha válida YYYY-MM-DD.", false), nil
				}
				date = *args.Date
			}
			if args.CategoryID != nil && strings.TrimSpace(*args.CategoryID) == "" {
				return errorResult("categoryId no puede quedar vacío; usa null si no aplica.", false), nil
			}
			category, ok, err := lookupCategory(ctx, data, userID, args.CategoryID)
			if err != nil {
				return resourceLookupError(ctx, err)
			}
			if !ok || (args.CategoryID != nil && category.Kind != "expense") {
				return errorResult("La categoría de gasto indicada no existe o no pertenece al usuario.", false), nil
			}

			loan, _, err := data.GetLoan(ctx, userID, args.LoanID)
			if err != nil {
				if errors.Is(err, store.ErrNotFound) {
					return errorResult("El préstamo indicado no existe.", false), nil
				}
				return resourceLookupError(ctx, err)
			}

			if token := ConfirmationTokenFromContext(ctx); token != "" && confirmer.Verify(token, userID, toolName, raw) == nil {
				key := stableIdempotencyKey(token)
				auditCtx := store.WithChangeAudit(ctx, toolName, key)
				extra, schedule, err := data.AddLoanExtraPayment(auditCtx, userID, args.LoanID, store.ExtraLoanPaymentInput{
					AmountCents:    args.AmountCents,
					Date:           date,
					CategoryID:     args.CategoryID,
					IdempotencyKey: &key,
				})
				if err != nil {
					if replay, replayErr, ok := idempotentDeletedReplayResult(err, "La aportación a capital ya se había registrado y después se deshizo; no se repitió.", "paymentId"); ok {
						return replay, replayErr
					}
					return resourceMutationError(auditCtx, err)
				}
				pendingRemaining := 0
				for _, p := range schedule {
					if p.Status == "pending" {
						pendingRemaining++
					}
				}
				return successResult("Aportación a capital registrada.", map[string]any{
					"executed":                     true,
					"loanId":                       loan.ID,
					"paymentId":                    extra.ID,
					"amountCents":                  extra.TotalCents,
					"transactionId":                extra.TransactionID,
					"pendingInstallmentsRemaining": pendingRemaining,
				})
			}

			if loan.Status == "paid_off" || loan.RemainingCents <= 0 {
				return errorResult("El préstamo ya está liquidado.", false), nil
			}
			if args.AmountCents > loan.RemainingCents {
				return errorResult("La aportación excede el saldo restante del préstamo.", false), nil
			}

			proposal := map[string]any{
				"loanId":               loan.ID,
				"loanDescription":      loan.Description,
				"amountCents":          args.AmountCents,
				"date":                 date,
				"remainingBeforeCents": loan.RemainingCents,
				"remainingAfterCents":  loan.RemainingCents - args.AmountCents,
				"categoryId":           args.CategoryID,
			}
			if args.CategoryID != nil {
				proposal["categoryName"] = category.Name
			}
			return confirmedMutation(ctx, confirmer, userID, toolName, raw,
				"Aportación a capital de préstamo pendiente de confirmación.", proposal,
				func(_ context.Context) (ToolResult, error) {
					return ToolResult{}, errors.New("unreachable confirmed loan extra payment")
				})
		},
	}
}
