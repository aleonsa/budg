package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// AgentStore composes the repository methods the agent's tools depend on
// (see internal/agent.Store). It exists only because AccountRepository,
// CategoryRepository, and TransactionRepository each expose same-named
// List/Create/Update/Delete methods: one struct embedding all three could not
// satisfy an interface requiring distinctly named methods without this small
// adapter. It carries no logic of its own.
type AgentStore struct {
	accounts             *AccountRepository
	categories           *CategoryRepository
	transactions         *TransactionRepository
	budgets              *BudgetRepository
	savingsGoals         *SavingsGoalRepository
	recurring            *RecurringTransactionRepository
	msiPurchases         *MSIPurchaseRepository
	yields               *AccountYieldRepository
	creditCardStatements *CreditCardStatementRepository
	loans                *LoanRepository
	changeLogs           *ChangeLogRepository
}

func (s *AgentStore) ListChangeLogs(ctx context.Context, userID string, limit int) ([]AgentChangeLog, error) {
	return s.changeLogs.List(ctx, userID, limit)
}

func (s *AgentStore) GetChangeLog(ctx context.Context, userID, id string) (AgentChangeLog, error) {
	return s.changeLogs.Get(ctx, userID, id)
}

func (s *AgentStore) UndoChange(ctx context.Context, userID, id string, maxAge time.Duration) (UndoChangeResult, error) {
	return s.changeLogs.Undo(ctx, userID, id, maxAge)
}

func (s *AgentStore) ListYieldReconciliations(ctx context.Context, userID string) ([]YieldReconciliation, error) {
	return s.yields.List(ctx, userID)
}

func (s *AgentStore) ReconcileYield(ctx context.Context, userID, accountID string, in YieldReconciliationInput) (YieldReconciliationResult, error) {
	return s.yields.Reconcile(ctx, userID, accountID, in)
}

func (s *AgentStore) ListAccounts(ctx context.Context, userID string) ([]Account, error) {
	return s.accounts.List(ctx, userID)
}

func (s *AgentStore) ListCategories(ctx context.Context, userID string) ([]Category, error) {
	return s.categories.List(ctx, userID)
}

func (s *AgentStore) ListTransactions(ctx context.Context, userID string) ([]Transaction, error) {
	return s.transactions.List(ctx, userID)
}

func (s *AgentStore) ListBudgets(ctx context.Context, userID string) ([]Budget, error) {
	return s.budgets.List(ctx, userID)
}

func (s *AgentStore) ListSavingsGoals(ctx context.Context, userID string) ([]SavingsGoal, error) {
	return s.savingsGoals.List(ctx, userID)
}

func (s *AgentStore) ListRecurringTransactions(ctx context.Context, userID string) ([]RecurringTransaction, error) {
	return s.recurring.List(ctx, userID)
}

func (s *AgentStore) ListMSIPurchases(ctx context.Context, userID string) ([]MSIPurchase, error) {
	return s.msiPurchases.List(ctx, userID)
}

func (s *AgentStore) CreateTransaction(ctx context.Context, userID string, in TransactionInput) (Transaction, error) {
	return s.transactions.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateTransaction(ctx context.Context, userID, id string, patch TransactionPatch) (Transaction, error) {
	return s.transactions.Update(ctx, userID, id, patch)
}

func (s *AgentStore) DeleteTransaction(ctx context.Context, userID, id string) error {
	return s.transactions.Delete(ctx, userID, id)
}

func (s *AgentStore) CreateBudget(ctx context.Context, userID string, in BudgetInput) (Budget, error) {
	return s.budgets.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateBudget(ctx context.Context, userID, id string, patch BudgetPatch) (Budget, error) {
	return s.budgets.Update(ctx, userID, id, patch)
}

func (s *AgentStore) DeleteBudget(ctx context.Context, userID, id string) error {
	return s.budgets.Delete(ctx, userID, id)
}

func (s *AgentStore) CreateSavingsGoal(ctx context.Context, userID string, in SavingsGoalInput) (SavingsGoal, error) {
	return s.savingsGoals.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateSavingsGoal(ctx context.Context, userID, id string, patch SavingsGoalPatch) (SavingsGoal, error) {
	return s.savingsGoals.Update(ctx, userID, id, patch)
}

func (s *AgentStore) DeleteSavingsGoal(ctx context.Context, userID, id string) error {
	return s.savingsGoals.Delete(ctx, userID, id)
}

func (s *AgentStore) CreateRecurringTransaction(ctx context.Context, userID string, in RecurringTransactionInput) (RecurringTransaction, error) {
	return s.recurring.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateRecurringTransaction(ctx context.Context, userID, id string, in RecurringTransactionUpdateInput) (RecurringTransaction, error) {
	return s.recurring.Update(ctx, userID, id, in)
}

func (s *AgentStore) DeleteRecurringTransaction(ctx context.Context, userID, id string) error {
	return s.recurring.Delete(ctx, userID, id)
}

func (s *AgentStore) CreateMSIPurchase(ctx context.Context, userID string, in MSIPurchaseInput) (MSIPurchase, error) {
	return s.msiPurchases.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateMSIPurchase(ctx context.Context, userID, id string, in MSIPurchaseInput) (MSIPurchase, error) {
	return s.msiPurchases.Update(ctx, userID, id, in)
}

func (s *AgentStore) DeleteMSIPurchase(ctx context.Context, userID, id string) error {
	return s.msiPurchases.Delete(ctx, userID, id)
}

func (s *AgentStore) ListCreditCardStatements(ctx context.Context, userID, accountID string) ([]CreditCardStatement, error) {
	return s.creditCardStatements.List(ctx, userID, accountID)
}

func (s *AgentStore) ListLoans(ctx context.Context, userID string) ([]Loan, error) {
	return s.loans.List(ctx, userID)
}

func (s *AgentStore) GetLoan(ctx context.Context, userID, id string) (Loan, []LoanPayment, error) {
	return s.loans.Get(ctx, userID, id)
}

func (s *AgentStore) PayLoanInstallment(ctx context.Context, userID, loanID, paymentID string, in PayLoanPaymentInput) (LoanPayment, error) {
	return s.loans.Pay(ctx, userID, loanID, paymentID, in)
}

func (s *AgentStore) AddLoanExtraPayment(ctx context.Context, userID, loanID string, in ExtraLoanPaymentInput) (LoanPayment, []LoanPayment, error) {
	return s.loans.AddExtraPayment(ctx, userID, loanID, in)
}

func (s *AgentStore) CreateAccount(ctx context.Context, userID string, in AccountInput) (Account, error) {
	return s.accounts.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateAccount(ctx context.Context, userID, id string, patch AccountPatch) (Account, error) {
	return s.accounts.Update(ctx, userID, id, patch)
}

func (s *AgentStore) ReconcileAccountBalance(ctx context.Context, userID, id string, currentAmount int64) (Account, error) {
	return s.accounts.ReconcileBalance(ctx, userID, id, currentAmount)
}

func (s *AgentStore) CreateCategory(ctx context.Context, userID string, in CategoryInput) (Category, error) {
	return s.categories.Create(ctx, userID, in)
}

func (s *AgentStore) UpdateCategory(ctx context.Context, userID, id string, patch CategoryPatch) (Category, error) {
	return s.categories.Update(ctx, userID, id, patch)
}

// NewAgentStore wires every repository the agent tool registry needs onto one
// pool. Both the API process and the MCP process build the same set, so the
// composition lives here instead of being duplicated per binary.
func NewAgentStore(pool *pgxpool.Pool) *AgentStore {
	return &AgentStore{
		accounts:             NewAccountRepository(pool),
		categories:           NewCategoryRepository(pool),
		transactions:         NewTransactionRepository(pool),
		budgets:              NewBudgetRepository(pool),
		savingsGoals:         NewSavingsGoalRepository(pool),
		recurring:            NewRecurringTransactionRepository(pool),
		msiPurchases:         NewMSIPurchaseRepository(pool),
		yields:               NewAccountYieldRepository(pool),
		creditCardStatements: NewCreditCardStatementRepository(pool),
		loans:                NewLoanRepository(pool),
		changeLogs:           NewChangeLogRepository(pool),
	}
}
