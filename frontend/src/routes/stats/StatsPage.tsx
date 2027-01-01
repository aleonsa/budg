import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQueries, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Input, Progress } from '@/components/ui'
import { EmptyState } from '@/components/common/EmptyState'
import { TrendChart } from '@/components/common/TrendChart'
import { api } from '@/lib/api'
import { loanApi } from '@/lib/api/loans'
import { categoryPalette } from '@/lib/colors'
import { formatMoney, formatMoneyCompact, formatMoneyWhole } from '@/lib/format'
import { capitalizeFirst, formatDate, today } from '@/lib/date'
import { deriveBudgetProgressForDate, selectApplicableBudgets } from '@/lib/budget-period'
import { queryKeys } from '@/lib/query-keys'
import {
  previousRange,
  rangeDays,
  resolveRange,
  snapshotDates,
  type RangePreset,
} from '@/lib/stats-range'
import { netWorthTimeline } from '@/lib/net-worth-timeline'
import {
  addDaysISO,
  computeCashFlowForecast,
  historicalDailyCashFlow,
  type ExtraScheduledEventInput,
} from '@/lib/cash-flow-forecast'
import { cn } from '@/lib/utils'
import {
  blendedAnnualYieldBps,
  effectiveAnnualRateBps,
  estimateAccountYield,
  formatBps,
  sumYield,
} from '@/lib/yield'
import {
  useTransactions,
  useCategories,
  useAccounts,
  useBudgets,
  useRecurringTransactions,
  useMSIPurchases,
  useYieldReconciliations,
} from '@/hooks/useQueries'
import type { Transaction, Category, Cents, AccentColor } from '@/types'

// ── Local helpers ────────────────────────────────────────────

interface PeriodData {
  income: Cents
  expense: Cents
  net: Cents
}

const MONTH_LETTERS = ['E', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const

const monthOnlyFmt = new Intl.DateTimeFormat('es-MX', { month: 'long' })
const monthYearFmt = new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' })
const shortDayMonthFmt = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' })

function formatStatAmount(cents: Cents): string {
  return Math.abs(cents) % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function monthKeyForDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function shiftMonth(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split('-').map(Number)
  return monthKeyForDate(new Date(year, month - 1 + delta, 1))
}

function formatMonthOnly(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number)
  return monthOnlyFmt.format(new Date(year, month - 1, 1))
}

function formatMonthForHero(monthKey: string, currentYear: string): string {
  const [year, month] = monthKey.split('-').map(Number)
  const d = new Date(year, month - 1, 1)
  return String(year) !== currentYear ? monthYearFmt.format(d) : monthOnlyFmt.format(d)
}

function formatShortDayMonth(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number)
  return shortDayMonthFmt.format(new Date(year, month - 1, day)).replace(/\.$/, '')
}

/** Group transactions by month and compute income/expense/net per month. */
function monthlyBreakdown(txs: Transaction[]): Array<PeriodData & { key: string; label: string }> {
  const months = new Map<string, { income: Cents; expense: Cents }>()

  for (const t of txs) {
    const monthKey = t.date.slice(0, 7)
    const entry = months.get(monthKey) ?? { income: 0, expense: 0 }
    if (t.type === 'income') entry.income += t.amount
    else if (t.type === 'expense') entry.expense += t.amount
    months.set(monthKey, entry)
  }

  return Array.from(months.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, v]) => {
      const [y, m] = key.split('-')
      const label = new Date(Number(y), Number(m) - 1, 1).toLocaleDateString('es-MX', {
        month: 'short',
        year: '2-digit',
      })
      return { key, label, income: v.income, expense: v.expense, net: v.income - v.expense }
    })
}

function inRange(txs: Transaction[], start: string, end: string): Transaction[] {
  return txs.filter((t) => t.date >= start && t.date <= end)
}

function sumPeriod(txs: Transaction[]): PeriodData {
  let income = 0
  let expense = 0
  for (const t of txs) {
    if (t.type === 'income') income += t.amount
    else if (t.type === 'expense') expense += t.amount
  }
  return { income, expense, net: income - expense }
}

interface CatBreakdown {
  category: Category
  amount: Cents
  pct: number
}

/** Spending per category inside a date range, sorted desc. Includes "Sin categoría" row so shares sum to 100%. */
function spendingByCategory(
  txs: Transaction[],
  categories: Category[],
  type: 'expense' | 'income',
): CatBreakdown[] {
  const categoryIds = new Set(categories.map((c) => c.id))
  const totals = new Map<string, Cents>()
  let total = 0
  let uncategorized = 0
  for (const t of txs) {
    if (t.type !== type) continue
    total += t.amount
    if (!t.categoryId || !categoryIds.has(t.categoryId)) {
      uncategorized += t.amount
      continue
    }
    totals.set(t.categoryId, (totals.get(t.categoryId) ?? 0) + t.amount)
  }

  const rows: CatBreakdown[] = categories
    .filter((c) => totals.has(c.id))
    .map((c) => ({
      category: c,
      amount: totals.get(c.id) ?? 0,
      pct: total > 0 ? (totals.get(c.id) ?? 0) / total : 0,
    }))

  if (rows.length > 0 && uncategorized > 0) {
    rows.push({
      category: {
        id: '__uncategorized__',
        name: 'Sin categoría',
        kind: type,
        color: 'gray',
        icon: 'Tag',
        parentId: null,
        isSystem: false,
        order: Number.MAX_SAFE_INTEGER,
      },
      amount: uncategorized,
      pct: total > 0 ? uncategorized / total : 0,
    })
  }

  return rows.sort((a, b) => b.amount - a.amount)
}

interface ShopTotal {
  name: string
  amount: Cents
  count: number
  pct: number
  color: AccentColor
}

/** Expenses grouped by merchant or description inside a date range, sorted desc. */
function topShops(txs: Transaction[], categoryMap: Map<string, Category>, limit = 5): ShopTotal[] {
  const totals = new Map<
    string,
    { amount: Cents; count: number; largestTx: Cents; color: AccentColor }
  >()
  let total = 0
  for (const t of txs) {
    if (t.type !== 'expense') continue
    const label = t.merchant?.trim() || t.description.trim()
    if (!label) continue
    const color = t.categoryId ? (categoryMap.get(t.categoryId)?.color ?? 'gray') : 'gray'
    const current = totals.get(label)
    if (current) {
      current.amount += t.amount
      current.count += 1
      if (t.amount > current.largestTx) {
        current.largestTx = t.amount
        current.color = color
      }
    } else {
      totals.set(label, { amount: t.amount, count: 1, largestTx: t.amount, color })
    }
    total += t.amount
  }
  return Array.from(totals.entries())
    .map(([name, info]) => ({
      name,
      amount: info.amount,
      count: info.count,
      pct: total > 0 ? info.amount / total : 0,
      color: info.color,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit)
}

/** Signed percentage change between two amounts, null when not comparable. */
function deltaPct(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null
  return (current - previous) / Math.abs(previous)
}

function formatDelta(pct: number | null): string {
  if (pct === null) return '—'
  const sign = pct > 0 ? '+' : ''
  return `${sign}${Math.round(pct * 100)}%`
}

// ── Sub-components ───────────────────────────────────────────

function StatsTopBar() {
  return (
    <header className="flex min-h-[44px] items-center gap-1 pt-2">
      <Link
        to="/more"
        aria-label="Volver"
        className="-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none sm:hidden"
      >
        <ChevronLeft className="h-6 w-6" aria-hidden="true" />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
        Estadísticas
      </h1>
    </header>
  )
}

function MetricCard({
  label,
  value,
  accent,
  sub,
}: {
  label: string
  value: string
  accent?: 'green' | 'red' | 'blue' | 'purple' | 'yellow'
  sub?: string
}) {
  const colorClass = accent
    ? {
        green: 'text-[var(--pos)]',
        red: 'text-[var(--neg)]',
        blue: 'text-[var(--pizi)]',
        purple: 'text-[var(--ciri)]',
        yellow: 'text-[var(--warn)]',
      }[accent]
    : 'text-[var(--fg)]'

  return (
    <div className="rounded-[18px] bg-[var(--surf)] p-3.5">
      <p className="text-[11px] leading-tight text-[var(--mut)]">{label}</p>
      <p className={cn('mt-1 text-sm font-semibold leading-tight tabular-nums', colorClass)}>
        {value}
      </p>
      {sub && <p className="mt-0.5 text-[11px] text-[var(--mut)]">{sub}</p>}
    </div>
  )
}

function CategoryBarRow({
  name,
  metric,
  color,
  amount,
  pct,
  maxAmount,
}: {
  name: string
  metric: string
  color: AccentColor
  amount: Cents
  pct: number
  maxAmount: Cents
}) {
  const barPct = maxAmount > 0 ? amount / maxAmount : 0
  return (
    <div className="flex items-center gap-2 py-1.5">
      <span className="w-20 shrink-0 truncate text-xs font-medium text-[var(--fg)] sm:w-24">
        {name}
      </span>
      <Progress
        value={barPct}
        accent={color}
        aria-label={`Participación de ${name} en ${metric}`}
        className="h-2 flex-1"
      />
      <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-[var(--mut)]">
        {Math.round(pct * 100)}%
      </span>
      <span className="w-[76px] shrink-0 text-right text-[11px] font-semibold tabular-nums text-[var(--fg)] sm:w-[88px]">
        {formatMoney(amount)}
      </span>
    </div>
  )
}

function InsightRow({
  label,
  value,
  accent,
}: {
  label: string
  value: string
  accent?: AccentColor
}) {
  const colorClass = accent
    ? {
        green: 'text-[var(--pos)]',
        red: 'text-[var(--neg)]',
        blue: 'text-[var(--pizi)]',
        purple: 'text-[var(--ciri)]',
        yellow: 'text-[var(--warn)]',
        orange: 'text-[var(--terri)]',
        cyan: 'text-[var(--peti)]',
        pink: 'text-[var(--rosi)]',
        gray: 'text-[var(--mut)]',
      }[accent]
    : 'text-[var(--fg)]'

  return (
    <div className="flex items-center justify-between gap-2 py-2.5">
      <span className="text-xs text-[var(--mut)]">{label}</span>
      <span className={cn('truncate text-right text-xs font-semibold tabular-nums', colorClass)}>
        {value}
      </span>
    </div>
  )
}

const PRESETS: Array<{ id: RangePreset; label: string }> = [
  { id: 'month', label: 'Mes' },
  { id: '3m', label: '3M' },
  { id: '6m', label: '6M' },
  { id: '12m', label: '12M' },
  { id: 'ytd', label: 'Año' },
  { id: 'custom', label: 'Personalizado' },
]

// ── Page ─────────────────────────────────────────────────────

export default function StatsPage() {
  const txQ = useTransactions()
  const catQ = useCategories()
  const accQ = useAccounts()
  const budQ = useBudgets()
  const recQ = useRecurringTransactions()
  const msiQ = useMSIPurchases()
  const yieldsQ = useYieldReconciliations()
  const loansQ = useQuery({ queryKey: queryKeys.loans, queryFn: loanApi.list })
  const activeLoans = useMemo(
    () => (loansQ.data ?? []).filter((loan) => loan.status === 'active' && loan.remainingCents > 0),
    [loansQ.data],
  )
  const loanDetailQueries = useQueries({
    queries: activeLoans.map((loan) => ({
      queryKey: [...queryKeys.loans, loan.id],
      queryFn: () => loanApi.get(loan.id),
    })),
  })
  const activeCreditAccounts = useMemo(
    () => (accQ.data ?? []).filter((account) => account.isActive && account.type === 'credit'),
    [accQ.data],
  )
  const statementQueries = useQueries({
    queries: activeCreditAccounts.map((account) => ({
      queryKey: queryKeys.creditCardStatements(account.id),
      queryFn: () => api.getCreditCardStatements(account.id),
    })),
  })

  const currentDate = today()
  const currentMonthKey = currentDate.slice(0, 7)
  const [preset, setPreset] = useState<RangePreset>('month')
  const [monthKey, setMonthKey] = useState(currentMonthKey)
  const [customStart, setCustomStart] = useState(() => {
    const [y, m] = currentMonthKey.split('-').map(Number)
    const start = new Date(y, m - 3, 1)
    return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(
      start.getDate(),
    ).padStart(2, '0')}`
  })
  const [customEnd, setCustomEnd] = useState(currentDate)
  const [forecastHorizon, setForecastHorizon] = useState<30 | 45 | 60 | 90>(45)
  const [includeDiscretionary, setIncludeDiscretionary] = useState(true)
  const [showAllEvents, setShowAllEvents] = useState(false)
  const [scrubDay, setScrubDay] = useState(0)
  const previousCurrentMonth = useRef(currentMonthKey)

  useEffect(() => {
    const previous = previousCurrentMonth.current
    if (previous === currentMonthKey) return
    previousCurrentMonth.current = currentMonthKey
    setMonthKey((selected) => (selected === previous ? currentMonthKey : selected))
  }, [currentMonthKey])

  const range = useMemo(() => {
    try {
      return resolveRange(preset, {
        anchor: currentDate,
        monthKey,
        custom: { start: customStart, end: customEnd },
      })
    } catch {
      return resolveRange('month', { anchor: currentDate })
    }
  }, [preset, monthKey, customStart, customEnd, currentDate])

  const isLoading = txQ.isLoading || catQ.isLoading || accQ.isLoading || budQ.isLoading

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        <StatsTopBar />
        <div role="status" aria-live="polite" className="space-y-2.5">
          <p className="text-xs text-[var(--mut)]">Cargando…</p>
          <div className="h-32 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-44 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-28 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
        </div>
      </div>
    )
  }

  if (txQ.isError) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        <StatsTopBar />
        <div className="space-y-3 rounded-[20px] bg-[var(--surf)] px-5 py-8 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar las estadísticas.
          </p>
          <button
            type="button"
            onClick={() => {
              void txQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ctrl)] px-5 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  const transactions = txQ.data ?? []
  const categories = catQ.data ?? []
  const accounts = accQ.data ?? []
  const budgets = budQ.data ?? []

  if (transactions.length === 0) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        <StatsTopBar />
        <EmptyState
          className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
          title="Sin datos suficientes"
          description="Registra movimientos para ver estadísticas."
        />
      </div>
    )
  }

  const historicalTransactions = transactions.filter(
    (transaction) => transaction.date <= currentDate,
  )
  const monthsData = monthlyBreakdown(historicalTransactions)
  const monthsMap = new Map(monthsData.map((m) => [m.key, m]))
  const rolling12Months = Array.from({ length: 12 }, (_, idx) => {
    const key = shiftMonth(currentMonthKey, -(11 - idx))
    const [, monthStr] = key.split('-')
    const monthIndex = Number(monthStr) - 1
    const entry = monthsMap.get(key)
    return {
      key,
      letter: MONTH_LETTERS[monthIndex] ?? 'M',
      fullName: formatMonthOnly(key),
      income: entry?.income ?? 0,
      expense: entry?.expense ?? 0,
    }
  })
  const max12BarCents = Math.max(1, ...rolling12Months.flatMap((m) => [m.income, m.expense]))

  const rangeTxs = inRange(historicalTransactions, range.start, range.end)
  const prevMonthKey = shiftMonth(monthKey, -1)
  const prev =
    preset === 'month'
      ? resolveRange('month', { anchor: currentDate, monthKey: prevMonthKey })
      : previousRange(range)
  const prevTxs = inRange(historicalTransactions, prev.start, prev.end)

  const { income, expense, net } = sumPeriod(rangeTxs)
  const prevPeriod = sumPeriod(prevTxs)
  const savingsRate = income > 0 ? net / income : 0
  const txCount = rangeTxs.filter((t) => t.type !== 'transfer').length
  const expenseTxCount = rangeTxs.filter((t) => t.type === 'expense').length
  const elapsedDays = Math.max(
    1,
    rangeDays({ start: range.start, end: range.end < currentDate ? range.end : currentDate }),
  )

  const catMap = new Map(categories.map((c) => [c.id, c]))
  const expenseDist = spendingByCategory(rangeTxs, categories, 'expense')
  const prevExpenseDist = spendingByCategory(prevTxs, categories, 'expense')
  const incomeDist = spendingByCategory(rangeTxs, categories, 'income')
  const maxExpense = expenseDist[0]?.amount ?? 1
  const maxIncome = incomeDist[0]?.amount ?? 1
  const shops = topShops(rangeTxs, catMap)
  const maxShopAmount = shops[0]?.amount ?? 1

  // Net worth timeline
  const worthPoints = netWorthTimeline(accounts, transactions, snapshotDates(range))

  // Cash flow forecast
  const recurring = recQ.data ?? []
  const msi = msiQ.data ?? []
  const yieldReconciliations = yieldsQ.data ?? []
  const forecastEndDate = addDaysISO(currentDate, forecastHorizon)
  const extraScheduledEvents: ExtraScheduledEventInput[] = []
  activeLoans.forEach((loan, index) => {
    const payments = loanDetailQueries[index]?.data?.payments ?? []
    for (const payment of payments) {
      if (payment.status !== 'pending' || payment.totalCents <= 0) continue
      const isOverdue = payment.dueDate < currentDate
      const effectiveDate = isOverdue ? currentDate : payment.dueDate
      if (effectiveDate > forecastEndDate) continue
      extraScheduledEvents.push({
        date: effectiveDate,
        type: 'loan',
        description: isOverdue
          ? `Pagas ${loan.description} (vencido)`
          : `Pagas ${loan.description}`,
        merchant: loan.lender ?? null,
        amountCents: payment.totalCents,
        accountId: loan.accountId,
      })
    }
  })
  activeCreditAccounts.forEach((card, index) => {
    const statements = statementQueries[index]?.data ?? []
    let latestStatement = statements[0]
    for (const st of statements) {
      if (
        !latestStatement ||
        st.cycleEndDate > latestStatement.cycleEndDate ||
        (st.cycleEndDate === latestStatement.cycleEndDate &&
          st.paymentDueDate > latestStatement.paymentDueDate)
      ) {
        latestStatement = st
      }
    }
    if (!latestStatement || latestStatement.status === 'paid') return
    const remaining = Math.max(0, latestStatement.statementBalance - latestStatement.paidAmount)
    if (remaining <= 0) return
    if (latestStatement.paymentDueDate > forecastEndDate) return
    const isOverdue = latestStatement.paymentDueDate < currentDate
    const effectiveDate = isOverdue ? currentDate : latestStatement.paymentDueDate
    extraScheduledEvents.push({
      date: effectiveDate,
      type: 'card',
      description: isOverdue ? `Pagas ${card.name} (vencido)` : `Pagas ${card.name}`,
      amountCents: remaining,
      accountId: card.id,
    })
  })
  const hasForecastSourceError =
    recQ.isError ||
    msiQ.isError ||
    loansQ.isError ||
    loanDetailQueries.some((query) => query.isError) ||
    statementQueries.some((query) => query.isError)

  const { dailyIncomeCents: dailyIncomeRate, dailyExpenseCents: dailyBurnRate } =
    historicalDailyCashFlow(
      historicalTransactions,
      accounts,
      currentDate,
      new Set(
        yieldReconciliations
          .map((rec) => rec.transactionId)
          .filter((id): id is string => id !== null),
      ),
    )
  const forecast = computeCashFlowForecast({
    accounts,
    recurringTransactions: recurring,
    msiPurchases: msi,
    extraScheduledEvents,
    currentDate,
    horizonDays: forecastHorizon,
    averageDailyExpenseCents: includeDiscretionary ? dailyBurnRate : undefined,
    discretionaryDailyIncomeRateCents: includeDiscretionary ? dailyIncomeRate : 0,
  })

  // Scrubber state mapped onto forecast.timeline
  const timeline = forecast.timeline
  const maxScrubIdx = Math.max(0, timeline.length - 1)
  const activeScrubIdx = Math.min(maxScrubIdx, Math.max(0, scrubDay))
  const scheduledValues = timeline.map((pt) => pt.scheduledBalanceCents)
  const realisticValues = timeline.map((pt) => pt.discretionaryBalanceCents)
  const scrubValues = includeDiscretionary ? realisticValues : scheduledValues
  const allCurveValues = includeDiscretionary
    ? [...scheduledValues, ...realisticValues]
    : scheduledValues
  const scrubMinVal = Math.min(0, ...allCurveValues)
  const scrubMaxVal = Math.max(1, ...allCurveValues)
  const scrubSpan = Math.max(1, scrubMaxVal - scrubMinVal)
  const scrubX = (idx: number) => 4 + (maxScrubIdx > 0 ? (idx / maxScrubIdx) * 306 : 0)
  const scrubY = (val: Cents) => 102 - ((val - scrubMinVal) / scrubSpan) * 92
  const buildCurvePath = (values: Cents[]) =>
    values
      .map(
        (val, idx) => `${idx === 0 ? 'M' : 'L'}${scrubX(idx).toFixed(1)} ${scrubY(val).toFixed(1)}`,
      )
      .join(' ')
  const scrubPath = buildCurvePath(scrubValues)
  const scheduledBaselinePath = buildCurvePath(scheduledValues)
  const scrubArea = `${scrubPath} L310 106 L4 106 Z`
  const currentScrubPoint = timeline[activeScrubIdx]
  const lastTimelinePoint = timeline[maxScrubIdx]
  const currentScrubVal = scrubValues[activeScrubIdx] ?? forecast.startingLiquidBalanceCents
  const scrubDotLeftPct = (scrubX(activeScrubIdx) / 314) * 100
  const scrubDotTopPct = (scrubY(currentScrubVal) / 110) * 100
  const eventsByDate = new Map<string, string[]>()
  for (const ev of forecast.events) {
    const existing = eventsByDate.get(ev.date) ?? []
    existing.push(ev.description)
    eventsByDate.set(ev.date, existing)
  }
  const minBalanceDate = includeDiscretionary
    ? forecast.minRealisticDate
    : forecast.minScheduledDate
  const scrubEvents = currentScrubPoint ? eventsByDate.get(currentScrubPoint.date) : undefined
  const scrubReason = scrubEvents?.length
    ? scrubEvents.join(' · ')
    : currentScrubPoint && currentScrubPoint.date === minBalanceDate && activeScrubIdx > 0
      ? 'Tu punto más bajo'
      : 'Desliza para ver cada día'

  // Savings yields
  const yieldAccounts = accounts.filter(
    (account) =>
      account.type === 'debit' &&
      account.isActive &&
      ((account.annualYieldBps ?? 0) > 0 ||
        account.annualYieldTiers?.some((tier) => tier.annualYieldBps > 0) ||
        yieldReconciliations.some((rec) => rec.accountId === account.id)),
  )
  const yearStart = `${currentDate.slice(0, 4)}-01-01`
  const monthStart = `${currentDate.slice(0, 7)}-01`
  const mxnYieldAccountIds = new Set(
    yieldAccounts.filter((account) => account.currency === 'MXN').map((account) => account.id),
  )
  const mxnYieldReconciliations = yieldReconciliations.filter((rec) =>
    mxnYieldAccountIds.has(rec.accountId),
  )
  const yieldYearToDate = sumYield(mxnYieldReconciliations, yearStart, currentDate)
  const yieldThisMonth = sumYield(mxnYieldReconciliations, monthStart, currentDate)
  const yieldRangeEnd = range.end < currentDate ? range.end : currentDate
  const yieldInSelectedRange =
    range.start <= currentDate ? sumYield(mxnYieldReconciliations, range.start, yieldRangeEnd) : 0
  const yieldMonthlyEstimate = yieldAccounts
    .filter((account) => account.currency === 'MXN')
    .reduce((sum, account) => sum + estimateAccountYield(account, currentDate).monthly, 0)

  // Narrative insights ("Lo que cambió")
  const topCat = expenseDist.find((item) => item.category.id !== '__uncategorized__')
  const prevCatAmounts = new Map(prevExpenseDist.map((item) => [item.category.id, item.amount]))
  let biggestJump: { name: string; diff: Cents; topTx?: string } | null = null
  for (const item of expenseDist) {
    if (item.category.id === '__uncategorized__') continue
    const prevAmt = prevCatAmounts.get(item.category.id) ?? 0
    const diff = item.amount - prevAmt
    if (diff > 0 && (!biggestJump || diff > biggestJump.diff)) {
      const largestInCat = rangeTxs
        .filter((t) => t.type === 'expense' && t.categoryId === item.category.id)
        .sort((a, b) => b.amount - a.amount)[0]
      biggestJump = {
        name: item.category.name,
        diff,
        topTx: largestInCat?.merchant?.trim() || largestInCat?.description.trim(),
      }
    }
  }

  // Preserved Insights
  const accountMap = new Map(accounts.map((a) => [a.id, a]))
  const accountUsage = new Map<string, number>()
  for (const t of rangeTxs) {
    if (t.type === 'transfer') continue
    accountUsage.set(t.accountId, (accountUsage.get(t.accountId) ?? 0) + 1)
  }
  const topAccountId = Array.from(accountUsage.entries()).sort((a, b) => b[1] - a[1])[0]?.[0]
  const topAccount = topAccountId ? accountMap.get(topAccountId) : undefined

  const referenceDate = range.end < currentDate ? range.end : currentDate
  const exceededBudgets =
    range.start > currentDate
      ? []
      : selectApplicableBudgets(
          deriveBudgetProgressForDate(budgets, historicalTransactions, referenceDate),
          referenceDate,
        )
          .filter((budget) => budget.progress > 1)
          .sort((a, b) => b.progress - a.progress)
  const topExceeded = exceededBudgets[0]

  const currentYear = currentDate.slice(0, 4)
  const isFutureMonth = preset === 'month' && monthKey > currentMonthKey
  const heroMonthLabel = formatMonthForHero(monthKey, currentYear)
  const prevMonthLabel = formatMonthForHero(prevMonthKey, currentYear)
  const heroTitle =
    preset === 'month'
      ? isFutureMonth
        ? `Este mes aún no empieza (${heroMonthLabel})`
        : `${net >= 0 ? 'Te sobró en' : 'Te faltó en'} ${heroMonthLabel}${monthKey === currentMonthKey ? ', hasta hoy' : ''}`
      : net >= 0
        ? 'Te sobró en el periodo'
        : 'Te faltó en el periodo'
  const netDiff = net - prevPeriod.net
  const heroComparison = isFutureMonth
    ? 'Los movimientos de este mes aparecerán cuando inicie'
    : preset === 'month'
      ? `${formatStatAmount(Math.abs(netDiff))} ${netDiff >= 0 ? 'más que en' : 'menos que en'} ${prevMonthLabel}`
      : `${formatStatAmount(Math.abs(netDiff))} ${netDiff >= 0 ? 'más' : 'menos'} que el periodo anterior`

  const isLiquidityRisk = includeDiscretionary
    ? forecast.minRealisticBalanceCents < 0
    : forecast.minScheduledBalanceCents < 0

  return (
    <div className="mx-auto max-w-4xl space-y-4 pb-6">
      <StatsTopBar />

      {(catQ.isError || accQ.isError || budQ.isError) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[var(--surf)] px-4 py-3">
          <p role="alert" className="text-xs font-medium text-[var(--neg)]">
            Algunas secciones (categorías, cuentas o presupuestos) no se pudieron cargar.
          </p>
          <button
            type="button"
            onClick={() => {
              if (catQ.isError) void catQ.refetch?.()
              if (accQ.isError) void accQ.refetch?.()
              if (budQ.isError) void budQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Range & Period Selector */}
      <section className="space-y-2.5">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Periodo de análisis"
        >
          {PRESETS.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={preset === option.id}
              onClick={() => setPreset(option.id)}
              className={`min-h-[44px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                preset === option.id
                  ? 'bg-[var(--fg)] text-[var(--inv)]'
                  : 'bg-[var(--surf)] text-[var(--fg)] hover:bg-[var(--ctrl)]'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        {preset === 'month' ? (
          <div className="flex items-center justify-between rounded-[18px] bg-[var(--surf)] px-3 py-1.5">
            <span className="text-xs font-medium text-[var(--mut)]">Periodo</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Mes anterior"
                onClick={() => setMonthKey((month) => shiftMonth(month, -1))}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <time
                dateTime={`${monthKey}-01`}
                aria-live="polite"
                className="min-w-32 text-center text-xs font-semibold text-[var(--fg)]"
              >
                {capitalizeFirst(
                  new Date(`${monthKey}-01T00:00:00`).toLocaleDateString('es-MX', {
                    month: 'long',
                    year: 'numeric',
                  }),
                )}
              </time>
              <button
                type="button"
                aria-label="Mes siguiente"
                onClick={() => setMonthKey((month) => shiftMonth(month, 1))}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : preset === 'custom' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] bg-[var(--surf)] p-3">
            <span className="text-xs font-medium text-[var(--mut)]">Rango</span>
            <div className="flex items-center gap-1.5">
              <Input
                type="date"
                aria-label="Inicio del rango"
                className="h-10 w-[138px] text-xs"
                value={customStart}
                max={customEnd}
                onChange={(e) => setCustomStart(e.target.value)}
              />
              <span className="text-xs text-[var(--mut)]">a</span>
              <Input
                type="date"
                aria-label="Fin del rango"
                className="h-10 w-[138px] text-xs"
                value={customEnd}
                min={customStart}
                onChange={(e) => setCustomEnd(e.target.value)}
              />
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-[18px] bg-[var(--surf)] px-4 py-3">
            <span className="text-xs font-medium text-[var(--mut)]">Periodo</span>
            <time dateTime={range.start} aria-live="polite" className="text-xs font-semibold">
              {formatDate(range.start)} – {formatDate(range.end)}
            </time>
          </div>
        )}
      </section>

      {/* Hero */}
      <section className="pt-1">
        <p className="text-[15px] text-[var(--mut)]">{heroTitle}</p>
        <p
          className={`mt-0.5 text-[44px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums sm:text-[52px] ${
            net < 0 ? 'text-[var(--neg)]' : 'text-[var(--fg)]'
          }`}
        >
          {formatStatAmount(Math.abs(net))}
        </p>
        <p className="mt-0.5 text-[14px] text-[var(--mut)] tabular-nums">{heroComparison}</p>

        {/* Interactive 12-Month Paired Bar Chart */}
        <div
          role="group"
          aria-label="Últimos 12 meses"
          className="-mx-1 mt-4 flex h-[190px] items-end gap-[2px]"
        >
          {rolling12Months.map((col) => {
            const selected = preset === 'month' && monthKey === col.key
            const incomeH =
              col.income > 0 ? Math.max(4, Math.round((col.income / max12BarCents) * 144)) : 0
            const expenseH =
              col.expense > 0 ? Math.max(4, Math.round((col.expense / max12BarCents) * 144)) : 0
            return (
              <button
                key={col.key}
                type="button"
                aria-label={col.fullName}
                aria-pressed={selected}
                onClick={() => {
                  setPreset('month')
                  setMonthKey(col.key)
                }}
                className="flex h-[190px] min-w-0 flex-1 flex-col items-center justify-end"
              >
                <span
                  className="flex items-end gap-[2px] transition-opacity duration-200 motion-reduce:transition-none"
                  style={{ opacity: selected ? 1 : 0.5 }}
                >
                  <span
                    className="w-[9px] rounded-[3px] bg-[var(--salv)]"
                    style={{ height: `${incomeH}px` }}
                  />
                  <span
                    className="w-[9px] rounded-[3px] bg-[var(--terrv)]"
                    style={{ height: `${expenseH}px` }}
                  />
                </span>
                <span
                  className={`mt-2 grid h-6 w-6 place-items-center rounded-full text-xs font-semibold ${
                    selected ? 'bg-[var(--fg)] text-[var(--inv)]' : 'text-[var(--mut)]'
                  }`}
                >
                  {col.letter}
                </span>
              </button>
            )
          })}
        </div>

        {/* Entró / Salió Tonal Cards */}
        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <div className="rounded-[18px] bg-[var(--sal)] px-4 py-3.5 text-[var(--sali)]">
            <span className="block text-[13px]">Entró</span>
            <span className="block text-[22px] font-semibold tabular-nums">
              {formatStatAmount(income)}
            </span>
          </div>
          <div className="rounded-[18px] bg-[var(--terr)] px-4 py-3.5 text-[var(--terri)]">
            <span className="block text-[13px]">Salió</span>
            <span className="block text-[22px] font-semibold tabular-nums">
              {formatStatAmount(expense)}
            </span>
          </div>
        </div>
      </section>

      {/* Saldo que viene (Interactive Liquidity Forecast Scrubber) */}
      <section className="space-y-3 rounded-[20px] bg-[var(--surf)] p-[18px]">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
              Saldo que viene
            </h2>
            {isLiquidityRisk && (
              <span className="rounded-full bg-[var(--ros)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--neg)]">
                Riesgo de liquidez
              </span>
            )}
          </div>
          <span className="text-[13px] text-[var(--mut)]">
            {activeScrubIdx === 0 || !currentScrubPoint
              ? 'Hoy'
              : formatShortDayMonth(currentScrubPoint.date)}
          </span>
        </div>

        <div>
          <p
            className={`text-[28px] font-semibold tracking-[-0.03em] tabular-nums ${
              currentScrubVal < 0 ? 'text-[var(--neg)]' : 'text-[var(--fg)]'
            }`}
          >
            {formatStatAmount(currentScrubVal)}
          </p>
          <p className="text-[13px] text-[var(--mut)]">{scrubReason}</p>
        </div>

        {/* SVG Scrubber */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--mut)] tabular-nums">
            <span>Máx. {formatMoneyCompact(scrubMaxVal)}</span>
            <div className="flex items-center gap-3">
              {includeDiscretionary && (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-[2px] w-3 rounded-full bg-[var(--pizi)]"
                    />
                    Con ritmo
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-[2px] w-3 border-t-2 border-dashed border-[var(--mut)]"
                    />
                    Compromisos
                  </span>
                </>
              )}
            </div>
          </div>
          <div className="scrub relative h-[132px] w-full rounded-[10px] focus-within:ring-2 focus-within:ring-[var(--fg)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--surf)] sm:h-[160px]">
            <svg
              aria-hidden="true"
              viewBox="0 0 314 110"
              preserveAspectRatio="none"
              className="block h-full w-full"
            >
              <path d={scrubArea} fill="var(--pizv)" fillOpacity={0.18} />
              {includeDiscretionary && (
                <path
                  d={scheduledBaselinePath}
                  fill="none"
                  stroke="var(--mut)"
                  strokeWidth={1.75}
                  strokeDasharray="4 4"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              <path
                d={scrubPath}
                fill="none"
                stroke="var(--pizi)"
                strokeWidth={2.5}
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-1 top-1 w-[1.5px] -translate-x-1/2 bg-[var(--fg)]"
              style={{ left: `${scrubDotLeftPct}%` }}
            />
            <span
              aria-hidden="true"
              data-testid="scrubber-dot"
              className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-[var(--surf)] bg-[var(--fg)] shadow-sm"
              style={{ left: `${scrubDotLeftPct}%`, top: `${scrubDotTopPct}%` }}
            />
            <input
              type="range"
              min={0}
              max={maxScrubIdx}
              value={activeScrubIdx}
              aria-label="Día proyectado"
              aria-valuetext={
                currentScrubPoint
                  ? `${activeScrubIdx === 0 ? 'Hoy' : formatShortDayMonth(currentScrubPoint.date)}: ${formatStatAmount(currentScrubVal)}, ${scrubReason}`
                  : undefined
              }
              onChange={(e) => setScrubDay(Number(e.target.value))}
              className="absolute inset-0 m-0 h-full w-full cursor-ew-resize touch-pan-y opacity-0"
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-[var(--mut)] tabular-nums">
            <span>Hoy</span>
            <span>Mín. {formatMoneyCompact(scrubMinVal)}</span>
            <span>{lastTimelinePoint ? formatShortDayMonth(lastTimelinePoint.date) : ''}</span>
          </div>
        </div>

        {hasForecastSourceError && (
          <p
            role="alert"
            className="rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]"
          >
            No se pudieron cargar todos los compromisos programados. La proyección puede estar
            incompleta.
          </p>
        )}

        {/* Preserved Forecast Controls & KPIs */}
        <div className="space-y-3 border-t border-[var(--line)]/50 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--mut)]">
              Proyección de liquidez
            </h3>
            <div className="flex flex-wrap items-center gap-1">
              {([30, 45, 60, 90] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={forecastHorizon === h}
                  onClick={() => {
                    setForecastHorizon(h)
                    setScrubDay((prevIdx) => Math.min(prevIdx, h))
                  }}
                  className={`min-h-[44px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                    forecastHorizon === h
                      ? 'bg-[var(--fg)] text-[var(--inv)]'
                      : 'bg-[var(--ctrl)] text-[var(--fg)]'
                  }`}
                >
                  {h}D
                </button>
              ))}
              <button
                type="button"
                aria-pressed={includeDiscretionary}
                onClick={() => setIncludeDiscretionary((v) => !v)}
                title="Comparar compromisos con ingreso y gasto promedio de los últimos 90 días"
                className={`min-h-[44px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                  includeDiscretionary
                    ? 'bg-[var(--piz)] text-[var(--pizi)]'
                    : 'bg-[var(--ctrl)] text-[var(--mut)]'
                }`}
              >
                + Ritmo habitual
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
              <span className="text-[10px] uppercase tracking-wider text-[var(--mut)]">
                Saldo actual
              </span>
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--fg)]">
                {formatMoney(forecast.startingLiquidBalanceCents)}
              </p>
              <span className="text-[10px] text-[var(--mut)]">Cuentas de débito</span>
            </div>
            <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
              <span className="text-[10px] uppercase tracking-wider text-[var(--mut)]">
                Compromisos {forecastHorizon}d
              </span>
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--neg)]">
                -{formatMoney(forecast.totalScheduledOutflowCents)}
              </p>
              <span className="text-[10px] text-[var(--mut)]">
                {forecast.events.length} pagos programados
              </span>
            </div>
            <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
              <span className="text-[10px] uppercase tracking-wider text-[var(--mut)]">
                Punto más bajo
              </span>
              <p
                className={cn(
                  'mt-0.5 text-xs font-semibold tabular-nums',
                  isLiquidityRisk ? 'text-[var(--neg)]' : 'text-[var(--pizi)]',
                )}
              >
                {formatMoney(
                  includeDiscretionary
                    ? forecast.minRealisticBalanceCents
                    : forecast.minScheduledBalanceCents,
                )}
              </p>
              <span className="text-[10px] text-[var(--mut)]">el {formatDate(minBalanceDate)}</span>
            </div>
            <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
              <span className="text-[10px] uppercase tracking-wider text-[var(--mut)]">
                Saldo final {forecastHorizon}d
              </span>
              <p
                className={cn(
                  'mt-0.5 text-xs font-semibold tabular-nums',
                  (includeDiscretionary
                    ? forecast.projectedRealisticBalanceCents
                    : forecast.projectedScheduledBalanceCents) < 0
                    ? 'text-[var(--neg)]'
                    : 'text-[var(--fg)]',
                )}
              >
                {formatMoney(
                  includeDiscretionary
                    ? forecast.projectedRealisticBalanceCents
                    : forecast.projectedScheduledBalanceCents,
                )}
              </p>
              <span className="text-[10px] text-[var(--mut)]">
                {includeDiscretionary
                  ? `+${formatMoney(dailyIncomeRate)} ingreso · -${formatMoney(forecast.additionalDailyExpenseCents)} gasto/día`
                  : 'solo fijos y MSI'}
                {forecast.totalExpectedYieldCents > 0 &&
                  ` · +${formatMoney(forecast.totalExpectedYieldCents)} rendimientos`}
              </span>
            </div>
          </div>

          <div className="space-y-1 text-[11px] text-[var(--mut)]">
            <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
              <span>Ingreso promedio (90d): {formatMoney(dailyIncomeRate)}/día</span>
              <span>Gasto promedio (90d): {formatMoney(dailyBurnRate)}/día</span>
              {includeDiscretionary && (
                <span>
                  Gasto adicional a compromisos: {formatMoney(forecast.additionalDailyExpenseCents)}
                  /día
                </span>
              )}
            </div>
            <p>
              Los promedios usan tus movimientos de los últimos 90 días y descuentan los compromisos
              programados para no contarlos dos veces.
            </p>
          </div>

          {/* Upcoming payments timeline */}
          {forecast.events.length > 0 && (
            <div className="border-t border-[var(--line)]/50 pt-2.5">
              <div className="flex items-center justify-between pb-1.5">
                <span className="text-xs font-medium text-[var(--mut)]">
                  Calendario de pagos ({forecast.events.length})
                </span>
                {forecast.events.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllEvents((v) => !v)}
                    className="min-h-[44px] rounded-full px-3 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--ctrl)]"
                  >
                    {showAllEvents ? 'Ver menos' : `Ver todos (${forecast.events.length})`}
                  </button>
                )}
              </div>
              <div className="divide-y divide-[var(--line)]/40">
                {(showAllEvents ? forecast.events : forecast.events.slice(0, 5)).map((ev) => (
                  <div key={ev.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          ev.type === 'msi'
                            ? 'bg-[var(--cir)] text-[var(--ciri)]'
                            : ev.type === 'loan'
                              ? 'bg-[var(--pet)] text-[var(--peti)]'
                              : ev.type === 'card'
                                ? 'bg-[var(--piz)] text-[var(--pizi)]'
                                : 'bg-[var(--terr)] text-[var(--terri)]'
                        }`}
                      >
                        {ev.type === 'msi'
                          ? 'MSI'
                          : ev.type === 'loan'
                            ? 'Préstamo'
                            : ev.type === 'card'
                              ? 'Tarjeta'
                              : 'Recurrente'}
                      </span>
                      <div className="min-w-0 truncate">
                        <p className="truncate text-xs font-semibold text-[var(--fg)]">
                          {ev.description}
                        </p>
                        <span className="text-[11px] text-[var(--mut)]">
                          {formatDate(ev.date)} · {ev.accountName}
                        </span>
                      </div>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-xs font-semibold text-[var(--neg)]">
                        -{formatMoney(ev.amountCents)}
                      </p>
                      <span className="text-[10px] text-[var(--mut)]">
                        Queda {formatMoney(ev.projectedBalanceAfterCents)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Dónde más compras & Lo que cambió */}
      <div className={`grid gap-4 ${shops.length > 0 ? 'lg:grid-cols-2 lg:items-start' : ''}`}>
        {shops.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
              Dónde más compras
            </h2>
            <div className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-[18px] py-1.5">
              {shops.map((shop) => (
                <div key={shop.name} className="py-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-[var(--fg)]">
                      {shop.name}{' '}
                      <span className="font-normal text-[var(--mut)]">
                        {shop.count === 1 ? '1 vez' : `${shop.count} veces`}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-[var(--fg)]">
                      {formatMoney(shop.amount)}
                    </span>
                  </div>
                  <span
                    aria-hidden="true"
                    className="mt-2 block h-1.5 rounded-[3px]"
                    style={{
                      width: `${Math.max(4, Math.round((shop.amount / maxShopAmount) * 100))}%`,
                      backgroundColor: categoryPalette(shop.color).vivid,
                    }}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Lo que cambió */}
        <section className="rounded-[20px] bg-[var(--surf)] p-[18px]">
          <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
            Lo que cambió
          </h2>
          <div className="mt-2 space-y-1.5 text-[14px] text-[var(--fg)]">
            {topCat ? (
              <p>
                Tu mayor gasto es <strong>{topCat.category.name}</strong>, con{' '}
                {Math.round(topCat.pct * 100)}% del total.
              </p>
            ) : (
              <p className="text-[var(--mut)]">Sin gastos categorizados en este periodo.</p>
            )}
            {biggestJump && (
              <p>
                <strong>{biggestJump.name}</strong> subió {formatStatAmount(biggestJump.diff)}{' '}
                respecto al periodo anterior
                {biggestJump.topTx ? ` (${biggestJump.topTx})` : ''}.
              </p>
            )}
            {yieldInSelectedRange > 0 && (
              <p>
                Ahorro te dio <strong>{formatStatAmount(yieldInSelectedRange)}</strong> de
                rendimiento{' '}
                {preset === 'month' && monthKey === currentMonthKey
                  ? 'este mes'
                  : preset === 'month'
                    ? `en ${heroMonthLabel}`
                    : 'en este periodo'}
                .
              </p>
            )}
          </div>

          <div className="mt-3 divide-y divide-[var(--line)]/40 border-t border-[var(--line)]/50 pt-1">
            {topCat && (
              <InsightRow
                label="Mayor categoría de gasto"
                value={`${topCat.category.name} · ${formatMoney(topCat.amount)}`}
                accent={topCat.category.color}
              />
            )}
            {topExceeded && (
              <InsightRow
                label="Presupuesto más excedido"
                value={`${
                  topExceeded.categoryId
                    ? (catMap.get(topExceeded.categoryId)?.name ?? '—')
                    : 'General'
                } · ${Math.round(topExceeded.progress * 100)}%`}
                accent="red"
              />
            )}
            {topAccount && (
              <InsightRow
                label="Cuenta más usada"
                value={`${topAccount.name} · ${accountUsage.get(topAccount.id)} movs.`}
                accent="blue"
              />
            )}
            <InsightRow
              label={preset === 'month' ? 'Carga MSI mensual' : 'Carga MSI del periodo'}
              value={formatMoney(
                rangeTxs.filter((t) => t.msiPurchaseId).reduce((s, t) => s + t.amount, 0),
              )}
              accent="purple"
            />
          </div>
        </section>
      </div>

      {/* Detailed Key Metrics */}
      <section className="space-y-3 pt-1">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <MetricCard
            label="Ingresos"
            value={formatMoney(income)}
            accent="green"
            sub={`vs anterior ${formatDelta(deltaPct(income, prevPeriod.income))}`}
          />
          <MetricCard
            label="Gastos"
            value={formatMoney(expense)}
            accent="red"
            sub={`vs anterior ${formatDelta(deltaPct(expense, prevPeriod.expense))}`}
          />
          <MetricCard
            label="Ahorro neto"
            value={formatMoney(net)}
            accent={net >= 0 ? 'green' : 'red'}
            sub={`${txCount} movimientos`}
          />
          <MetricCard
            label="Tasa de ahorro"
            value={`${Math.round(savingsRate * 100)}%`}
            accent={savingsRate >= 0.1 ? 'green' : savingsRate >= 0 ? 'yellow' : 'red'}
          />
          <MetricCard
            label="Promedio diario"
            value={formatMoney(Math.round(expense / elapsedDays))}
          />
          <MetricCard
            label="Gasto por mov."
            value={formatMoney(expenseTxCount > 0 ? Math.round(expense / expenseTxCount) : 0)}
          />
        </div>
      </section>

      {/* Patrimonio */}
      {worthPoints.length >= 2 && (
        <section className="space-y-2.5">
          <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
            Patrimonio
          </h2>
          <div className="rounded-[20px] bg-[var(--surf)] p-4">
            <TrendChart
              labels={worthPoints.map((p) => formatDate(p.date))}
              series={[
                { name: 'Activos', color: 'green', values: worthPoints.map((p) => p.assets) },
                { name: 'Deuda', color: 'red', values: worthPoints.map((p) => p.debt) },
                {
                  name: 'Patrimonio',
                  color: 'blue',
                  filled: true,
                  values: worthPoints.map((p) => p.net),
                },
              ]}
              formatValue={formatMoneyCompact}
              ariaLabel="Evolución del patrimonio: activos, deuda y patrimonio neto en el tiempo"
              height={190}
            />
          </div>
        </section>
      )}

      {/* Rendimientos */}
      {(yieldAccounts.length > 0 || yieldsQ.isError) && (
        <section className="space-y-2.5">
          <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
            Rendimientos
          </h2>
          {yieldsQ.isError && (
            <p
              role="alert"
              className="rounded-[16px] bg-[var(--surf)] px-4 py-3 text-xs font-medium text-[var(--neg)]"
            >
              No se pudo cargar el historial de rendimientos.
            </p>
          )}
          {yieldAccounts.length > 0 && (
            <div className="space-y-3 rounded-[20px] bg-[var(--surf)] p-4">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
                  <p className="text-[10px] text-[var(--mut)]">Este año</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--pos)]">
                    {formatMoney(yieldYearToDate)}
                  </p>
                </div>
                <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
                  <p className="text-[10px] text-[var(--mut)]">Este mes</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--pos)]">
                    {formatMoney(yieldThisMonth)}
                  </p>
                </div>
                <div className="rounded-[14px] bg-[var(--bg)] p-2.5">
                  <p className="text-[10px] text-[var(--mut)]">Estimado mensual</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--fg)]">
                    {formatMoney(yieldMonthlyEstimate)}
                  </p>
                </div>
              </div>
              <div className="divide-y divide-[var(--line)]/40">
                <div className="grid grid-cols-4 gap-2 pb-1.5 text-[10px] uppercase tracking-wider text-[var(--mut)]">
                  <span>Cuenta</span>
                  <span className="text-right">Tasa</span>
                  <span className="text-right">Real 12m</span>
                  <span className="text-right">Año</span>
                </div>
                {yieldAccounts.map((account) => {
                  const history = yieldReconciliations.filter((rec) => rec.accountId === account.id)
                  return (
                    <div key={account.id} className="grid grid-cols-4 gap-2 py-2 text-xs">
                      <span className="truncate font-medium text-[var(--fg)]">{account.name}</span>
                      <span className="text-right tabular-nums">
                        {formatBps(
                          blendedAnnualYieldBps(
                            account.balance ?? 0,
                            account.annualYieldBps,
                            account.annualYieldTiers,
                          ),
                        )}
                      </span>
                      <span className="text-right tabular-nums">
                        {formatBps(effectiveAnnualRateBps(history, currentDate))}
                      </span>
                      <span className="text-right font-semibold tabular-nums text-[var(--pos)]">
                        {formatMoney(sumYield(history, yearStart, currentDate), account.currency)}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Gastos e Ingresos por categoría */}
      {(expenseDist.length > 0 || incomeDist.length > 0) && (
        <div
          className={`grid gap-4 ${
            expenseDist.length > 0 && incomeDist.length > 0 ? 'lg:grid-cols-2 lg:items-start' : ''
          }`}
        >
          {expenseDist.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
                Gastos por categoría
              </h2>
              <div className="rounded-[20px] bg-[var(--surf)] p-4">
                {expenseDist.slice(0, 8).map((item) => (
                  <CategoryBarRow
                    key={item.category.id}
                    name={item.category.name}
                    metric="gastos por categoría"
                    color={item.category.color}
                    amount={item.amount}
                    pct={item.pct}
                    maxAmount={maxExpense}
                  />
                ))}
              </div>
            </section>
          )}

          {incomeDist.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
                Ingresos por categoría
              </h2>
              <div className="rounded-[20px] bg-[var(--surf)] p-4">
                {incomeDist.map((item) => (
                  <CategoryBarRow
                    key={item.category.id}
                    name={item.category.name}
                    metric="ingresos por categoría"
                    color={item.category.color}
                    amount={item.amount}
                    pct={item.pct}
                    maxAmount={maxIncome}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Tendencia mensual */}
      <section className="space-y-2.5">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Tendencia mensual
        </h2>
        <div className="overflow-hidden rounded-[20px] bg-[var(--surf)]">
          <div className="grid grid-cols-4 gap-2 border-b border-[var(--line)]/50 px-4 py-2.5 text-[10px] uppercase tracking-wider text-[var(--mut)]">
            <span>Mes</span>
            <span className="text-right">Ingresos</span>
            <span className="text-right">Gastos</span>
            <span className="text-right">Neto</span>
          </div>
          {[...monthsData].reverse().map((m) => (
            <div
              key={m.key}
              className="grid grid-cols-4 gap-2 border-b border-[var(--line)]/40 px-4 py-2.5 last:border-0"
            >
              <span className="truncate text-xs font-medium text-[var(--fg)]">
                {capitalizeFirst(m.label)}
              </span>
              <span className="text-right text-xs tabular-nums text-[var(--pos)]">
                {formatMoneyCompact(m.income)}
              </span>
              <span className="text-right text-xs tabular-nums text-[var(--neg)]">
                {formatMoneyCompact(m.expense)}
              </span>
              <span
                className={cn(
                  'text-right text-xs font-semibold tabular-nums',
                  m.net >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]',
                )}
              >
                {formatMoneyCompact(m.net)}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
