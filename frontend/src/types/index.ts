/**
 * budg — Domain Types
 * Money is stored in cents (integer) to avoid floating-point errors.
 * See decision log: cents throughout the model, formatters handle display.
 */

export type ID = string
export type ISODate = string // 'YYYY-MM-DD'
export type Cents = number // integer, minor units (centavos)
export type CurrencyCode = 'MXN' | 'USD'

/** Accent color keys used across the app. */
export type AccentColor =
  'blue' | 'green' | 'red' | 'purple' | 'yellow' | 'orange' | 'cyan' | 'pink' | 'gray'

// ── Category ────────────────────────────────────────────────
export type CategoryKind = 'expense' | 'income'

export interface Category {
  id: ID
  name: string
  kind: CategoryKind
  color: AccentColor
  icon: string // lucide icon name
  parentId: ID | null // subcategories (optional in v1)
  isSystem: boolean // cannot delete/edit core (defaults)
  order: number
}

// ── Account (debit/credit) ─────────────────────────────────
export type AccountType = 'debit' | 'credit'
export type AccountColor = 'black' | 'navy' | 'forest' | 'plum' | 'wine'

export interface Account {
  id: ID
  name: string // 'Nómina BBVA', 'Cred Platino'
  type: AccountType
  institution: string
  last4: string
  color?: AccountColor | null
  currency: CurrencyCode

  // debit fields
  balance?: Cents

  // credit fields
  creditLimit?: Cents
  availableCredit?: Cents
  statementCutDay?: number // 1–28
  paymentDueDay?: number // día límite de pago
  balanceTrackingEnabled?: boolean
  balanceTrackingStartedAt?: string

  // savings yield (debit only)
  annualYieldBps?: number | null // 1200 = 12% anual
  annualYieldTiers?: YieldTier[] | null // tasa por tramos; reemplaza la tasa plana

  yieldReconciledOn?: ISODate | null

  isActive: boolean
}

// ── Transaction ────────────────────────────────────────────
export type TransactionType = 'expense' | 'income' | 'transfer'

export interface Transaction {
  id: ID
  accountId: ID
  type: TransactionType
  amount: Cents // always positive; sign is derived from `type`
  categoryId: ID | null
  date: ISODate
  description: string
  merchant?: string
  msiPurchaseId?: ID // if this is an MSI installment
  transferToAccountId?: ID // if type === 'transfer'
  creditCardStatementId?: ID // payment applied to a confirmed statement
  affectsBalance?: boolean
  isReconciled: boolean
  createdAt: ISODate
}

// ── Credit card statement ───────────────────────────────────
export type CreditCardStatementStatus = 'pending' | 'partial' | 'paid' | 'overdue'

export interface CreditCardStatement {
  id: ID
  accountId: ID
  cycleStartDate: ISODate
  cycleEndDate: ISODate
  paymentDueDate: ISODate
  statementBalance: Cents
  minimumPayment?: Cents
  paidAmount: Cents
  status: CreditCardStatementStatus
  confirmedAt: string
}

export interface CreditCardStatementInput {
  cycleStartDate: ISODate
  cycleEndDate: ISODate
  paymentDueDate: ISODate
  statementBalance: Cents
  minimumPayment?: Cents
}

// ── Savings yield tiers ────────────────────────────────────
export interface YieldTier {
  /** Cap of this band in cents; null = uncapped final band. */
  upToCents: number | null
  annualYieldBps: number
}

// ── Savings yield reconciliation ───────────────────────────
export interface YieldReconciliation {
  id: ID
  accountId: ID
  transactionId: ID | null
  date: ISODate
  periodStart: ISODate
  balanceBefore: Cents
  balanceAfter: Cents
  yield: Cents
  adjustment: Cents
  estimatedYield: Cents
  annualYieldBps: number | null
  annualYieldTiers: YieldTier[] | null
  allocations: Array<{ goalId: ID; amount: Cents }>
}

export interface YieldReconciliationInput {
  currentBalance: Cents
  yieldAmount: Cents
  categoryId: ID | null
  date: ISODate
}

// ── Statement reconciliation (PDF) ─────────────────────────
export type StatementMovementStatus =
  'matched' | 'missing' | 'installment_matched' | 'installment_unmatched'

export interface StatementMovement {
  line: number
  operationDate: ISODate
  postingDate: ISODate
  description: string
  amount: Cents
  direction: 'charge' | 'credit'
  installment?: { number: number; total: number }
  status: StatementMovementStatus
  transactionId: ID | null
}

export interface StatementHeader {
  issuer: string
  product: string
  cardLast4: string
  periodStart: ISODate
  periodEnd: ISODate
  paymentDueDate: ISODate
  paymentToAvoidInterest: Cents
  minimumPayment: Cents | null
  totalCharges: Cents
  totalCredits: Cents
  warnings: string[]
}

export interface StatementReconciliation {
  statement: StatementHeader
  movements: StatementMovement[]
  onlyInBudg: Array<{
    id: ID
    date: ISODate
    type: TransactionType
    description: string
    amount: Cents
    msiPurchaseId?: ID
  }>
  summary: {
    matched: number
    missing: number
    installmentsMatched: number
    installmentsUnmatched: number
    onlyInBudg: number
    missingCharges: Cents
    missingCredits: Cents
  }
}

// ── MSI Purchase (meses sin intereses) ─────────────────────
export interface MSIPurchase {
  id: ID
  accountId: ID // credit card
  description: string
  merchant?: string
  totalAmount: Cents
  installmentAmount: Cents // totalAmount / installmentCount (last absorbs remainder)
  installmentCount: number // e.g. 12
  installmentsPaid: number // how many have been charged
  startDate: ISODate // month of first installment
  nextInstallmentDate?: ISODate
  categoryId: ID | null
  status: 'active' | 'completed'
}

// ── Recurring Transaction (subscriptions) ────────────────────
export type RecurringTransactionFrequency = 'monthly' | 'yearly'

export interface RecurringTransaction {
  id: ID
  accountId: ID
  categoryId: ID | null
  description: string
  merchant?: string
  amount: Cents
  frequency: RecurringTransactionFrequency
  startDate: ISODate
  nextDate: ISODate
  isActive: boolean
}

// ── Savings Goal ───────────────────────────────────────────
export interface SavingsGoal {
  id: ID
  name: string
  targetAmount: Cents
  currentAmount: Cents
  targetDate?: ISODate
  accountId: ID | null // where the money lives (optional)
  isCompleted: boolean
  order: number
}

export interface SavingsAccountOverview {
  accountId: ID
  accountName: string
  balance: Cents
  allocatedAmount: Cents
  unallocatedAmount: Cents
}

export interface SavingsAllocationActivity {
  id: ID
  goalId: ID
  goalName: string
  accountId: ID | null
  accountName: string | null
  transactionId: ID | null
  amount: Cents
  kind: 'opening' | 'manual' | 'transfer' | 'allocation' | 'release' | 'reallocation'
  date: ISODate
}

export interface SavingsOverview {
  totalAllocated: Cents
  totalAccountBalance: Cents
  totalUnallocated: Cents
  accounts: SavingsAccountOverview[]
  recentActivity: SavingsAllocationActivity[]
}

// ── Budget ─────────────────────────────────────────────────
export type BudgetPeriod = 'weekly' | 'monthly' | 'yearly'

export interface Budget {
  id: ID
  categoryId: ID | null // null = global budget
  amount: Cents // limit for the period
  period: BudgetPeriod
  startDate: ISODate // activation date; weekly/yearly anchor, monthly activation month
}

// ── Categorization Rule ────────────────────────────────────
export interface Rule {
  id: ID
  field: 'merchant' | 'description'
  operator: 'contains' | 'startsWith'
  value: string
  categoryId: ID
  isActive: boolean
  priority: number
}

// ── Derived types (computed in queries, not persisted) ─────

export interface AccountWithSummary extends Account {
  // debit
  balanceOrDebt: Cents // balance for debit, current debt for credit
  // credit extras
  activeMSICount?: number
  nextMSIPayment?: Cents
  utilizationRate?: number // availableCredit / creditLimit (0–1)
}

export interface BudgetWithProgress extends Budget {
  spent: Cents
  remaining: Cents
  progress: number // 0–1
}

export interface CategoryWithSpent extends Category {
  spent: Cents
  percentage: number // 0–1 of total spending
}

export interface SavingsGoalWithProgress extends SavingsGoal {
  progress: number // 0–1
  remaining: Cents
}
