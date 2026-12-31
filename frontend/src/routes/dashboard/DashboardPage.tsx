import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { ChevronLeft, ChevronRight, LayoutGrid, Calendar as CalendarIcon } from 'lucide-react'
import { Header } from '@/components/layout/Header'
import { CalendarView } from './CalendarView'
import { useQuickActionStore } from '@/stores/quickAction'
import { Amount } from '@/components/common/Amount'
import { CategoryIcon } from '@/components/common/CategoryIcon'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Badge, Button, Card, Progress, Separator } from '@/components/ui'
import { Input, Label } from '@/components/ui'
import {
  deriveAccountSummary,
  deriveGoalProgress,
  deriveTotalBalance,
  deriveTotalDebt,
  useAccounts,
  useBudgets,
  useCategories,
  useMSIPurchases,
  useSavingsGoals,
  useTransactions,
} from '@/hooks/useQueries'
import { useCreateTransaction } from '@/hooks/useTransactionMutations'
import { useCreateMSIPurchase } from '@/hooks/useMSIPurchaseMutations'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { TransactionForm, type TransactionFormValue } from '@/features/transactions/TransactionForm'
import { formatMoney, toCents } from '@/lib/format'
import { cn } from '@/lib/utils'
import { deriveBudgetProgressForDate, selectApplicableBudgets } from '@/lib/budget-period'
import { today } from '@/lib/date'
import { api } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import type {
  BudgetWithProgress,
  Category,
  Cents,
  SavingsGoalWithProgress,
  Transaction,
} from '@/types'

const monthFormatter = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
  year: 'numeric',
})

type DashboardAction = 'expense' | 'income' | 'transfer' | 'account' | null

function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`
}

function localDateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseLocalDate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function getPeriod(offset = 0) {
  const base = parseLocalDate(today())
  const date = new Date(base.getFullYear(), base.getMonth() + offset, 1)
  const start = new Date(date.getFullYear(), date.getMonth(), 1)
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0)
  const reference = new Date(
    date.getFullYear(),
    date.getMonth(),
    Math.min(base.getDate(), end.getDate()),
  )

  return {
    label: monthFormatter.format(date),
    start: localDateKey(start),
    end: localDateKey(end),
    asOf: localDateKey(reference),
  }
}

function filterTransactionsByPeriod(transactions: Transaction[], start: string, asOf: string) {
  return transactions.filter((tx) => tx.date >= start && tx.date <= asOf)
}

function sumTransactions(transactions: Transaction[], type: Transaction['type']) {
  return transactions.filter((tx) => tx.type === type).reduce((sum, tx) => sum + tx.amount, 0)
}

function buildCategoryRanking(
  transactions: Transaction[],
  categories: Map<string, Category>,
  type: 'expense' | 'income',
) {
  const total = sumTransactions(transactions, type)
  const byCategory = new Map<string, Cents>()

  for (const tx of transactions) {
    if (tx.type !== type || !tx.categoryId) continue
    byCategory.set(tx.categoryId, (byCategory.get(tx.categoryId) ?? 0) + tx.amount)
  }

  return [...byCategory.entries()]
    .map(([categoryId, amount]) => ({
      category: categories.get(categoryId),
      amount,
      percentage: total > 0 ? amount / total : 0,
    }))
    .filter((item): item is { category: Category; amount: Cents; percentage: number } =>
      Boolean(item.category),
    )
    .sort((a, b) => b.amount - a.amount)
}

function MetricCard({
  label,
  value,
  tone = 'default',
  detail,
}: {
  label: string
  value: Cents
  tone?: 'default' | 'green' | 'red'
  detail?: string
}) {
  const toneClass =
    tone === 'green'
      ? 'text-[hsl(var(--color-green))]'
      : tone === 'red'
        ? 'text-[hsl(var(--color-red))]'
        : 'text-foreground'

  return (
    <Card className="min-w-[10.5rem] flex-1 shrink-0 snap-start p-3.5 sm:min-w-0">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <Amount
        value={value}
        signed={value < 0}
        size="sm"
        className={`mt-1 block truncate ${toneClass}`}
      />
      {detail && <p className="mt-1 text-[11px] text-muted-foreground truncate">{detail}</p>}
    </Card>
  )
}

function PeriodSelector({
  label,
  onPrev,
  onNext,
}: {
  label: string
  onPrev: () => void
  onNext: () => void
}) {
  return (
    <Card className="p-2.5">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          onClick={onPrev}
          aria-label="Periodo anterior"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="text-center">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Periodo
          </p>
          <p className="text-sm font-semibold capitalize">{label}</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          onClick={onNext}
          aria-label="Periodo siguiente"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </Card>
  )
}

function QuickActions({
  onAction,
}: {
  onAction: (action: Exclude<DashboardAction, null>) => void
}) {
  return (
    <Card className="p-3.5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Button size="sm" className="h-9 text-xs font-medium" onClick={() => onAction('expense')}>
          Agregar gasto
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-9 text-xs font-medium"
          onClick={() => onAction('income')}
        >
          Agregar ingreso
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-9 text-xs font-medium"
          onClick={() => onAction('transfer')}
        >
          Transferencia
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-9 text-xs font-medium"
          onClick={() => onAction('account')}
        >
          Nueva cuenta
        </Button>
      </div>
    </Card>
  )
}

function DashboardMockPanel({
  action,
  accounts,
  categories,
  onClose,
}: {
  action: DashboardAction
  accounts: import('@/types').Account[]
  categories: import('@/types').Category[]
  onClose: () => void
}) {
  const createTx = useCreateTransaction()
  const createMSI = useCreateMSIPurchase()
  const msiIdempotencyKey = useRef(crypto.randomUUID())
  const queryClient = useQueryClient()
  const createAcc = useMutation({
    mutationFn: api.createAccount,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
    },
  })

  const [accName, setAccName] = useState('')
  const [accType, setAccType] = useState<'debit' | 'credit'>('debit')
  const [accBalance, setAccBalance] = useState('')
  const [nameValidationError, setNameValidationError] = useState(false)

  const closePanel = () => {
    createTx.reset()
    createMSI.reset()
    msiIdempotencyKey.current = crypto.randomUUID()
    createAcc.reset()
    setAccName('')
    setAccType('debit')
    setAccBalance('')
    setNameValidationError(false)
    onClose()
  }

  if (!action) return null

  const title = {
    expense: 'Agregar gasto',
    income: 'Agregar ingreso',
    transfer: 'Nueva transferencia',
    account: 'Nueva cuenta',
  }[action]

  const handleTx = (value: TransactionFormValue) => {
    createTx.reset()
    createMSI.reset()
    if (value.msiInstallmentCount) {
      createMSI.mutate(
        {
          accountId: value.accountId,
          categoryId: value.categoryId,
          description: value.description,
          merchant: value.merchant,
          totalAmount: value.amount,
          installmentCount: value.msiInstallmentCount,
          startDate: value.date,
          idempotencyKey: msiIdempotencyKey.current,
        },
        { onSuccess: closePanel },
      )
      return
    }
    createTx.mutate(
      {
        type: value.type,
        amount: value.amount,
        date: value.date,
        description: value.description,
        accountId: value.accountId,
        categoryId: value.categoryId,
        merchant: value.merchant,
        transferToAccountId: value.transferToAccountId || undefined,
      },
      { onSuccess: closePanel },
    )
  }

  const handleAccount = () => {
    if (!accName.trim()) {
      setNameValidationError(true)
      return
    }
    setNameValidationError(false)
    const balance = toCents(accBalance)
    createAcc.reset()
    createAcc.mutate(
      {
        name: accName.trim(),
        type: accType,
        institution: 'Banco',
        last4: '0000',
        currency: 'MXN',
        ...(accType === 'credit'
          ? { creditLimit: balance, availableCredit: balance }
          : { balance }),
      },
      { onSuccess: closePanel },
    )
  }

  const accountError = createAcc.error
    ? 'No se pudo crear la cuenta. Intenta de nuevo.'
    : nameValidationError
      ? 'Ingresa un nombre de cuenta.'
      : null

  return (
    <MockActionPanel
      open
      title={title}
      description="Captura rápida desde el dashboard."
      submitLabel="Guardar"
      onClose={closePanel}
      onSubmit={action === 'account' ? handleAccount : undefined}
      submitting={createTx.isPending || createMSI.isPending || createAcc.isPending}
    >
      {action === 'account' ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="dashboard-account-name">Nombre de cuenta</Label>
            <Input
              id="dashboard-account-name"
              placeholder="Ej. Nómina BBVA"
              value={accName}
              aria-invalid={Boolean(accountError)}
              aria-describedby={accountError ? 'dashboard-account-error' : undefined}
              onChange={(e) => {
                setAccName(e.target.value)
                setNameValidationError(false)
              }}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="dashboard-account-type">Tipo</Label>
              <select
                id="dashboard-account-type"
                className="h-8 w-full rounded-[7px] border border-input bg-background px-2.5 text-[13px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                value={accType}
                onChange={(e) => setAccType(e.target.value as 'debit' | 'credit')}
              >
                <option value="debit">Débito</option>
                <option value="credit">Crédito</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="dashboard-account-balance">Saldo inicial</Label>
              <Input
                id="dashboard-account-balance"
                placeholder="$0.00"
                inputMode="decimal"
                value={accBalance}
                onChange={(e) => setAccBalance(e.target.value)}
              />
            </div>
          </div>
          {accountError && (
            <p id="dashboard-account-error" role="alert" className="text-xs text-destructive">
              {accountError}
            </p>
          )}
        </>
      ) : (
        <>
          <TransactionForm
            accounts={accounts}
            categories={categories}
            lockedType={
              action === 'transfer' ? 'transfer' : action === 'income' ? 'income' : 'expense'
            }
            allowMSI={action === 'expense'}
            onSubmit={handleTx}
            onCancel={closePanel}
            submitting={createTx.isPending || createMSI.isPending}
            submitLabel="Agregar"
          />
          {(createTx.error || createMSI.error) && (
            <p role="alert" className="text-xs text-destructive">
              No se pudo crear el movimiento. Intenta de nuevo.
            </p>
          )}
        </>
      )}
    </MockActionPanel>
  )
}

function MonthlyOverview({ income, expenses }: { income: Cents; expenses: Cents }) {
  const netSavings = income - expenses
  const savingsRate = income > 0 ? netSavings / income : 0

  return (
    <Card className="p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Overview mensual</p>
          <p className="text-xs text-muted-foreground truncate">Ingresos, gastos y ahorro neto.</p>
        </div>
        <Badge
          variant={netSavings >= 0 ? 'muted' : 'outline'}
          className={cn('shrink-0', netSavings < 0 && 'border-destructive text-destructive')}
        >
          {formatPercent(savingsRate)} ahorro
        </Badge>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
        <div className="min-w-0 rounded-md bg-muted/40 p-2">
          <p className="text-muted-foreground truncate">Ingresos</p>
          <p className="mt-1 font-semibold tabular-nums truncate text-[hsl(var(--color-green))]">
            {formatMoney(income)}
          </p>
        </div>
        <div className="min-w-0 rounded-md bg-muted/40 p-2">
          <p className="text-muted-foreground truncate">Gastos</p>
          <p className="mt-1 font-semibold tabular-nums truncate text-[hsl(var(--color-red))]">
            {formatMoney(expenses)}
          </p>
        </div>
        <div className="min-w-0 rounded-md bg-muted/40 p-2">
          <p className="text-muted-foreground truncate">Ahorro</p>
          <p
            className={cn(
              'mt-1 font-semibold tabular-nums truncate',
              netSavings < 0 && 'text-destructive',
            )}
          >
            {formatMoney(netSavings)}
          </p>
        </div>
      </div>
    </Card>
  )
}

function BudgetAlerts({
  budgets,
  categories,
}: {
  budgets: BudgetWithProgress[]
  categories: Map<string, Category>
}) {
  const critical = budgets
    .filter((budget) => budget.progress >= 0.8)
    .sort((a, b) => {
      const aExceeded = a.progress > 1
      const bExceeded = b.progress > 1
      if (aExceeded !== bExceeded) return aExceeded ? -1 : 1
      return b.progress - a.progress
    })
    .slice(0, 3)

  return (
    <Card className="p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Presupuestos críticos</p>
          <p className="text-xs text-muted-foreground">Excedidos o cerca del límite.</p>
        </div>
        <Link to="/budgets" className="text-xs text-muted-foreground hover:text-foreground">
          Ver todos
        </Link>
      </div>
      <div className="mt-3 space-y-3">
        {critical.length === 0 ? (
          <p className="rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">
            Sin alertas de presupuesto en este periodo.
          </p>
        ) : (
          critical.map((budget) => {
            const category = budget.categoryId ? categories.get(budget.categoryId) : undefined
            const isExceeded = budget.progress > 1
            return (
              <div key={budget.id} className="flex items-center gap-2">
                <CategoryIcon
                  name={category?.icon ?? 'HelpCircle'}
                  color={category?.color ?? 'gray'}
                  className="h-7 w-7"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium">{category?.name ?? 'General'}</span>
                    <span
                      className={
                        isExceeded
                          ? 'shrink-0 tabular-nums text-destructive'
                          : 'shrink-0 tabular-nums text-muted-foreground'
                      }
                    >
                      {formatPercent(budget.progress)}
                    </span>
                  </div>
                  <Progress
                    value={budget.progress}
                    variant={isExceeded ? 'warning' : 'default'}
                    accent={isExceeded ? undefined : category?.color}
                    aria-label={`Uso del presupuesto de ${category?.name ?? 'General'}`}
                    className="mt-1.5"
                  />
                </div>
              </div>
            )
          })
        )}
      </div>
    </Card>
  )
}

function DistributionCard({
  title,
  description,
  items,
  empty,
}: {
  title: string
  description: string
  items: ReturnType<typeof buildCategoryRanking>
  empty: string
}) {
  return (
    <Card className="p-3.5">
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="mt-3 space-y-3">
        {items.length === 0 ? (
          <p className="rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">{empty}</p>
        ) : (
          items.slice(0, 5).map(({ category, amount, percentage }) => (
            <div key={category.id} className="flex items-center gap-2">
              <CategoryIcon name={category.icon} color={category.color} className="h-7 w-7" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium">{category.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatMoney(amount)} · {formatPercent(percentage)}
                  </span>
                </div>
                <Progress
                  value={percentage}
                  accent={category.color}
                  aria-label={`Participación de ${category.name} en ${title.toLocaleLowerCase()}`}
                  className="mt-1.5"
                />
              </div>
            </div>
          ))
        )}
      </div>
    </Card>
  )
}

function DebtAndMSI({ purchases }: { purchases: ReturnType<typeof useMSIPurchases>['data'] }) {
  const active = (purchases ?? []).filter((purchase) => purchase.status === 'active')
  const monthlyPayment = active.reduce((sum, purchase) => sum + purchase.installmentAmount, 0)

  return (
    <Card className="p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">MSI y deuda</p>
          <p className="text-xs text-muted-foreground">Mensualidad comprometida.</p>
        </div>
        <Badge accent="purple">{active.length}</Badge>
      </div>
      <Amount value={monthlyPayment} size="lg" className="mt-3 block" />
      <div className="mt-3 space-y-2">
        {active.slice(0, 3).map((purchase) => (
          <div key={purchase.id} className="flex items-center justify-between gap-3 text-xs">
            <span className="truncate text-muted-foreground">{purchase.description}</span>
            <span className="shrink-0 font-medium tabular-nums">
              {formatMoney(purchase.installmentAmount)}
            </span>
          </div>
        ))}
      </div>
      <Link
        to="/accounts"
        className="mt-3 block text-xs text-muted-foreground hover:text-foreground"
      >
        Ver cuentas
      </Link>
    </Card>
  )
}

function GoalsOverview({ goals }: { goals: SavingsGoalWithProgress[] }) {
  const active = goals.filter((goal) => !goal.isCompleted)
  const target = goals.reduce((sum, goal) => sum + goal.targetAmount, 0)
  const saved = goals.reduce((sum, goal) => sum + goal.currentAmount, 0)
  const progress = target > 0 ? saved / target : 0

  return (
    <Card className="p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Metas</p>
          <p className="text-xs text-muted-foreground">Progreso agregado de ahorro.</p>
        </div>
        <Badge variant="muted">{active.length} activas</Badge>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Progress
          value={progress}
          variant={progress >= 1 ? 'success' : 'default'}
          aria-label="Progreso total de metas"
          className="flex-1"
        />
        <span className="w-11 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
          {formatPercent(progress)}
        </span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {formatMoney(saved)} de {formatMoney(target)}
      </p>
      <Link to="/goals" className="mt-3 block text-xs text-muted-foreground hover:text-foreground">
        Ver metas
      </Link>
    </Card>
  )
}

function RecentMovements({
  transactions,
  categories,
}: {
  transactions: Transaction[]
  categories: Map<string, Category>
}) {
  return (
    <Card className="p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Últimos movimientos</p>
          <p className="text-xs text-muted-foreground">Actividad reciente de tus cuentas.</p>
        </div>
        <Link to="/transactions" className="text-xs text-muted-foreground hover:text-foreground">
          Ver todos
        </Link>
      </div>
      <div className="mt-3 space-y-3">
        {transactions.slice(0, 5).map((tx, index) => {
          const category = tx.categoryId ? categories.get(tx.categoryId) : undefined
          const isIncome = tx.type === 'income'
          return (
            <div key={tx.id}>
              {index > 0 && <Separator className="mb-3" />}
              <div className="flex items-center gap-3">
                <CategoryIcon name={category?.icon ?? 'Repeat'} color={category?.color ?? 'gray'} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{tx.description}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {tx.merchant ?? tx.date}
                  </p>
                </div>
                <Amount value={isIncome ? tx.amount : -tx.amount} signed size="sm" />
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

interface DashboardPageProps {
  initialTab?: 'calendar' | 'overview'
}

export default function DashboardPage({ initialTab = 'calendar' }: DashboardPageProps = {}) {
  const [action, setAction] = useState<DashboardAction>(null)
  const [dashboardTab, setDashboardTab] = useState<'calendar' | 'overview'>(initialTab)
  const [periodOffset, setPeriodOffset] = useState(0)
  const accountsQ = useAccounts()
  const transactionsQ = useTransactions()
  const msiQ = useMSIPurchases()
  const goalsQ = useSavingsGoals()
  const budgetsQ = useBudgets()
  const categoriesQ = useCategories()

  const isLoading =
    accountsQ.isLoading ||
    transactionsQ.isLoading ||
    msiQ.isLoading ||
    goalsQ.isLoading ||
    budgetsQ.isLoading ||
    categoriesQ.isLoading

  if (isLoading) {
    return (
      <>
        <Header title="Inicio financiero" subtitle="Centro de control" showAssistant />
        <div className="flex h-64 items-center justify-center">
          <span className="text-xs text-muted-foreground">Cargando…</span>
        </div>
      </>
    )
  }

  if (
    accountsQ.isError ||
    transactionsQ.isError ||
    msiQ.isError ||
    goalsQ.isError ||
    budgetsQ.isError ||
    categoriesQ.isError
  ) {
    return (
      <>
        <Header title="Inicio financiero" subtitle="Centro de control" showAssistant />
        <div role="alert" className="py-10 text-center text-sm text-destructive">
          No se pudo cargar el dashboard.
        </div>
      </>
    )
  }

  const accounts = accountsQ.data ?? []
  const transactions = transactionsQ.data ?? []
  const msiPurchases = msiQ.data ?? []
  const goals = goalsQ.data ?? []
  const budgets = budgetsQ.data ?? []
  const categories = categoriesQ.data ?? []

  const categoryMap = new Map(categories.map((category) => [category.id, category]))
  const period = getPeriod(periodOffset)
  const periodTransactions = filterTransactionsByPeriod(transactions, period.start, period.asOf)
  const accountSummary = deriveAccountSummary(accounts, msiPurchases)
  const availableFunds = deriveTotalBalance(accountSummary)
  const debt = deriveTotalDebt(accountSummary)
  const netWorth = availableFunds - debt
  const monthIncome = sumTransactions(periodTransactions, 'income')
  const monthExpenses = sumTransactions(periodTransactions, 'expense')
  const budgetProgress = selectApplicableBudgets(
    deriveBudgetProgressForDate(budgets, transactions, period.asOf),
    period.asOf,
  )
  const goalProgress = deriveGoalProgress(goals)
  const expenseDistribution = buildCategoryRanking(periodTransactions, categoryMap, 'expense')
  const incomeDistribution = buildCategoryRanking(periodTransactions, categoryMap, 'income')

  return (
    <>
      <Header title="Inicio financiero" subtitle="Centro de control" showAssistant />

      <div className="space-y-3 py-3">
        {/* Top Sub-tabs Switcher */}
        <div className="flex items-center justify-between border-b border-border/60 pb-2">
          <div
            className="flex items-center gap-1 rounded-lg bg-muted/60 p-1 text-xs"
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={dashboardTab === 'calendar'}
              onClick={() => setDashboardTab('calendar')}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                dashboardTab === 'calendar'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <CalendarIcon className="h-3.5 w-3.5" />
              <span>Calendario</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={dashboardTab === 'overview'}
              onClick={() => setDashboardTab('overview')}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                dashboardTab === 'overview'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>Resumen</span>
            </button>
          </div>
        </div>

        {dashboardTab === 'overview' ? (
          <>
            <PeriodSelector
              label={period.label}
              onPrev={() => setPeriodOffset((o) => o - 1)}
              onNext={() => setPeriodOffset((o) => o + 1)}
            />
            <QuickActions onAction={setAction} />

            <div className="w-full max-w-full overflow-x-auto snap-x snap-mandatory scrollbar-hide pb-1">
              <div className="flex w-max min-w-full gap-2.5 sm:w-auto sm:grid sm:grid-cols-4">
                <MetricCard
                  label="Disponible"
                  value={availableFunds}
                  tone="green"
                  detail="Fondos operativos"
                />
                <MetricCard
                  label="Gasto mes"
                  value={monthExpenses}
                  tone="red"
                  detail="Periodo seleccionado"
                />
                <MetricCard label="Deuda" value={debt} tone="red" detail="Tarjetas y crédito" />
                <MetricCard
                  label="Patrimonio"
                  value={netWorth}
                  tone={netWorth >= 0 ? 'green' : 'red'}
                  detail="Disponible menos deuda"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.1fr_0.9fr]">
              <div className="space-y-3">
                <MonthlyOverview income={monthIncome} expenses={monthExpenses} />
                <BudgetAlerts budgets={budgetProgress} categories={categoryMap} />
                <DistributionCard
                  title="Distribución de gastos"
                  description="Top categorías del periodo."
                  items={expenseDistribution}
                  empty="No hay gastos registrados en este periodo."
                />
                <RecentMovements transactions={transactions} categories={categoryMap} />
              </div>

              <div className="space-y-3">
                <DistributionCard
                  title="Distribución de ingresos"
                  description="Fuentes de ingreso del periodo."
                  items={incomeDistribution}
                  empty="No hay ingresos registrados en este periodo."
                />
                <DebtAndMSI purchases={msiPurchases} />
                <GoalsOverview goals={goalProgress} />
              </div>
            </div>
          </>
        ) : (
          <CalendarView
            transactions={transactions}
            categories={categoryMap}
            onAddTransactionForDate={(dateStr) =>
              useQuickActionStore.getState().openQuickAction('movement', dateStr)
            }
          />
        )}
      </div>

      <DashboardMockPanel
        action={action}
        accounts={accounts}
        categories={categories}
        onClose={() => setAction(null)}
      />
    </>
  )
}
