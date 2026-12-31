import { useMemo, useRef } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, MessageCircle, SlidersHorizontal, Tag } from 'lucide-react'
import {
  deriveGoalProgress,
  useBudgets,
  useRecurringTransactions,
  useSavingsGoals,
  useTransactions,
} from '@/hooks/useQueries'
import { loanApi, type Loan } from '@/lib/api/loans'
import { deriveBudgetProgressForDate, selectApplicableBudgets } from '@/lib/budget-period'
import { today } from '@/lib/date'
import { formatMoneyWhole } from '@/lib/format'
import { queryKeys } from '@/lib/query-keys'
import { useAgentStore } from '@/stores/agent'
import type { Cents, Transaction } from '@/types'

const FALLBACK_BARS = [38, 55, 47, 70, 52, 88, 64, 76, 58, 92, 81, 100]

function getLast12MonthKeys(referenceDate: string): string[] {
  const [year, month] = referenceDate.split('-').map(Number)
  return Array.from({ length: 12 }, (_, idx) => {
    const d = new Date(year, month - 1 - (11 - idx), 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
}

function deriveMonthlySavingsBars(
  transactions: Transaction[],
  todayStr: string,
): { heights: number[]; avgSavingsCents: Cents; activeMonths: number } {
  const months = getLast12MonthKeys(todayStr)
  const monthIndex = new Map(months.map((key, idx) => [key, idx]))
  const netByMonth = new Array<Cents>(12).fill(0)
  const hasActivity = new Array<boolean>(12).fill(false)

  for (const tx of transactions) {
    if (tx.date > todayStr) continue
    if (tx.type !== 'income' && tx.type !== 'expense') continue
    const idx = monthIndex.get(tx.date.slice(0, 7))
    if (idx === undefined) continue
    hasActivity[idx] = true
    netByMonth[idx] += tx.type === 'income' ? tx.amount : -tx.amount
  }

  const activeIndices = hasActivity
    .map((active, idx) => (active ? idx : -1))
    .filter((idx) => idx >= 0)

  if (activeIndices.length === 0) {
    return { heights: FALLBACK_BARS, avgSavingsCents: 0, activeMonths: 0 }
  }

  const totalNet = activeIndices.reduce((sum, idx) => sum + netByMonth[idx], 0)
  const avgSavingsCents = Math.round(totalNet / activeIndices.length)

  const activeVals = activeIndices.map((idx) => netByMonth[idx])
  const minVal = Math.min(0, ...activeVals)
  const maxVal = Math.max(0, ...activeVals)
  const span = Math.max(1, maxVal - minVal)

  const heights = netByMonth.map((val, idx) => {
    if (!hasActivity[idx]) return 16
    const normalized = (val - minVal) / span
    return Math.round(20 + normalized * 80)
  })

  return { heights, avgSavingsCents, activeMonths: activeIndices.length }
}

/**
 * Estimate remaining payments using the same monthly interest amortization step
 * as `LoansPage`, accounting for `annualRateBps` instead of dividing principal by P&I.
 */
function estimateRemainingLoanPayments(loan: Loan): number {
  if (loan.remainingCents <= 0 || loan.monthlyPaymentCents <= 0) return 0
  const monthlyRate = loan.annualRateBps / 10_000 / 12
  const maxSteps = Math.max(loan.termMonths + 24, 600)
  let balance = loan.remainingCents
  let count = 0
  while (balance > 0 && count < maxSteps) {
    const interest = Math.round(balance * monthlyRate)
    if (loan.monthlyPaymentCents <= interest) return 0
    const principalPaid = loan.monthlyPaymentCents - interest
    balance = Math.max(0, balance - principalPaid)
    count += 1
  }
  return count
}

export default function MorePage() {
  const openAssistant = useAgentStore((s) => s.setOpen)
  const assistantButtonRef = useRef<HTMLButtonElement>(null)
  const currentDate = today()

  const budgetsQ = useBudgets()
  const transactionsQ = useTransactions()
  const goalsQ = useSavingsGoals()
  const recurringQ = useRecurringTransactions()
  const loansQ = useQuery({ queryKey: queryKeys.loans, queryFn: loanApi.list })

  const budgets = useMemo(() => budgetsQ.data ?? [], [budgetsQ.data])
  const transactions = useMemo(() => transactionsQ.data ?? [], [transactionsQ.data])
  const goals = useMemo(() => goalsQ.data ?? [], [goalsQ.data])
  const recurring = useMemo(() => recurringQ.data ?? [], [recurringQ.data])
  const loans = useMemo(() => loansQ.data ?? [], [loansQ.data])

  // 1. Budgets metric (requires both budgets and transactions)
  const budgetSummary = useMemo(() => {
    if (budgetsQ.isLoading || transactionsQ.isLoading) {
      return { pct: 0, value: '…', subtitle: 'cargando' }
    }
    if (budgetsQ.isError || transactionsQ.isError) {
      return { pct: 0, value: '—', subtitle: 'no se pudo cargar' }
    }
    const derived = deriveBudgetProgressForDate(budgets, transactions, currentDate)
    const applicable = selectApplicableBudgets(derived, currentDate)
    if (applicable.length === 0) {
      return { pct: 0, value: 'Sin límites', subtitle: 'crea un presupuesto' }
    }
    const totalLimit = applicable.reduce((sum, b) => sum + b.amount, 0)
    const totalSpent = applicable.reduce((sum, b) => sum + b.spent, 0)
    const remaining = totalLimit - totalSpent
    const pct = totalLimit > 0 ? Math.min(100, Math.max(0, (totalSpent / totalLimit) * 100)) : 0
    return {
      pct,
      value: formatMoneyWhole(Math.abs(remaining)),
      subtitle: remaining >= 0 ? 'te quedan este mes' : 'te pasaste este mes',
    }
  }, [
    budgetsQ.isLoading,
    budgetsQ.isError,
    transactionsQ.isLoading,
    transactionsQ.isError,
    budgets,
    transactions,
    currentDate,
  ])

  // 2. Goals metric
  const goalSummary = useMemo(() => {
    if (goalsQ.isLoading) return { pct: 0, value: '…', subtitle: 'cargando' }
    if (goalsQ.isError) return { pct: 0, value: '—', subtitle: 'no se pudo cargar' }
    if (goals.length === 0) {
      return { pct: 0, value: '0%', subtitle: 'crea tu primera meta' }
    }
    const withProgress = deriveGoalProgress(goals)
    const totalTarget = withProgress.reduce((sum, g) => sum + g.targetAmount, 0)
    const totalCurrent = withProgress.reduce((sum, g) => sum + g.currentAmount, 0)
    const pct = totalTarget > 0 ? Math.min(100, Math.max(0, (totalCurrent / totalTarget) * 100)) : 0
    return {
      pct,
      value: `${Math.round(pct)}%`,
      subtitle: goals.length === 1 ? 'de tu meta' : `de tus ${goals.length} metas`,
    }
  }, [goalsQ.isLoading, goalsQ.isError, goals])

  // 3. Stats metric (12-month bars + avg monthly savings)
  const statsSummary = useMemo(() => {
    if (transactionsQ.isLoading) {
      return { heights: FALLBACK_BARS, value: '…', subtitle: 'cargando' }
    }
    if (transactionsQ.isError) {
      return { heights: FALLBACK_BARS, value: '—', subtitle: 'no se pudo cargar' }
    }
    const derived = deriveMonthlySavingsBars(transactions, currentDate)
    if (derived.activeMonths === 0) {
      return { heights: derived.heights, value: '$0', subtitle: 'sin movimientos todavía' }
    }
    const roundedUnits = Math.round(Math.abs(derived.avgSavingsCents) / 100)
    const subtitle =
      roundedUnits === 0
        ? 'en equilibrio al mes'
        : derived.avgSavingsCents > 0
          ? 'ahorras al mes en promedio'
          : 'déficit mensual en promedio'
    return {
      heights: derived.heights,
      value: formatMoneyWhole(Math.abs(derived.avgSavingsCents)),
      subtitle,
    }
  }, [transactionsQ.isLoading, transactionsQ.isError, transactions, currentDate])

  // 4. Subscriptions metric
  const subsSummary = useMemo(() => {
    if (recurringQ.isLoading) return { value: '…', subtitle: 'cargando' }
    if (recurringQ.isError) return { value: '—', subtitle: 'no se pudo cargar' }
    const active = recurring.filter((r) => r.isActive)
    if (active.length === 0) {
      return { value: '$0', subtitle: 'sin pagos activos' }
    }
    const annualCents = active.reduce(
      (sum, item) => sum + (item.frequency === 'monthly' ? item.amount * 12 : item.amount),
      0,
    )
    const monthlyCents = Math.round(annualCents / 12)
    return {
      value: formatMoneyWhole(monthlyCents),
      subtitle: `al mes en ${active.length} ${active.length === 1 ? 'pago' : 'pagos'}`,
    }
  }, [recurringQ.isLoading, recurringQ.isError, recurring])

  // 5. Loans metric (amortized with annualRateBps)
  const loansSummary = useMemo(() => {
    if (loansQ.isLoading) return { value: '…', subtitle: 'cargando' }
    if (loansQ.isError) return { value: '—', subtitle: 'no se pudo cargar' }
    if (loans.length === 0) {
      return { value: 'Sin préstamos', subtitle: 'agrega tu financiamiento' }
    }
    const activeLoans = loans.filter((l) => l.status !== 'paid_off' && l.remainingCents > 0)
    if (activeLoans.length === 0) {
      return { value: '$0', subtitle: 'liquidado' }
    }
    const totalRemaining = activeLoans.reduce((sum, l) => sum + l.remainingCents, 0)
    const estimatedPayments = activeLoans.reduce(
      (sum, l) => sum + estimateRemainingLoanPayments(l),
      0,
    )
    return {
      value: formatMoneyWhole(totalRemaining),
      subtitle:
        estimatedPayments > 0
          ? `te faltan ${estimatedPayments} ${estimatedPayments === 1 ? 'pago' : 'pagos'}`
          : `${activeLoans.length} ${activeLoans.length === 1 ? 'préstamo activo' : 'préstamos activos'}`,
    }
  }, [loansQ.isLoading, loansQ.isError, loans])

  return (
    <div className="mx-auto max-w-2xl space-y-3 pb-6">
      <header className="flex min-h-[44px] items-center justify-between pt-2">
        <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-[var(--fg)]">Más</h1>
        <button
          ref={assistantButtonRef}
          type="button"
          aria-label="Habla con budg"
          onClick={() => openAssistant(true, assistantButtonRef.current)}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[var(--seg)] text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none"
        >
          <MessageCircle className="h-5 w-5" aria-hidden="true" />
        </button>
      </header>

      <nav aria-label="Módulos secundarios" className="grid grid-cols-2 gap-2">
        {/* Presupuestos */}
        <Link
          to="/budgets"
          className="flex min-h-[138px] flex-col rounded-[22px] bg-[var(--ocr)] p-4 text-[var(--ocri)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          <span className="text-[14px] font-semibold">Presupuestos</span>
          <span
            aria-hidden="true"
            className="my-3.5 block h-2 overflow-hidden rounded-[4px] bg-[var(--well)]"
          >
            <span
              className="block h-full rounded-[4px] bg-[var(--ocrv)]"
              style={{ width: `${budgetSummary.pct}%` }}
            />
          </span>
          <span className="mt-auto text-[22px] font-semibold tracking-[-0.03em] tabular-nums">
            {budgetSummary.value}
          </span>
          <span className="text-[13px]">{budgetSummary.subtitle}</span>
        </Link>

        {/* Metas */}
        <Link
          to="/goals"
          className="flex min-h-[138px] flex-col rounded-[22px] bg-[var(--sal)] p-4 text-[var(--sali)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          <span className="text-[14px] font-semibold">Metas</span>
          <span
            aria-hidden="true"
            className="my-3.5 block h-2 overflow-hidden rounded-[4px] bg-[var(--well)]"
          >
            <span
              className="block h-full rounded-[4px] bg-[var(--salv)]"
              style={{ width: `${goalSummary.pct}%` }}
            />
          </span>
          <span className="mt-auto text-[22px] font-semibold tracking-[-0.03em] tabular-nums">
            {goalSummary.value}
          </span>
          <span className="text-[13px]">{goalSummary.subtitle}</span>
        </Link>

        {/* Estadísticas (col-span-2) */}
        <Link
          to="/stats"
          className="col-span-2 flex min-h-[138px] flex-col rounded-[22px] bg-[var(--piz)] p-4 text-[var(--pizi)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          <span className="text-[14px] font-semibold">Estadísticas</span>
          <span aria-hidden="true" className="my-2.5 flex h-10 items-end gap-1">
            {statsSummary.heights.map((height, index) => (
              <span
                key={index}
                className="flex-1 rounded-[3px] bg-[var(--pizv)]"
                style={{ height: `${height}%` }}
              />
            ))}
          </span>
          <span className="mt-auto text-[22px] font-semibold tracking-[-0.03em] tabular-nums">
            {statsSummary.value}
          </span>
          <span className="text-[13px]">{statsSummary.subtitle}</span>
        </Link>

        {/* Suscripciones */}
        <Link
          to="/subscriptions"
          className="flex min-h-[138px] flex-col rounded-[22px] bg-[var(--cir)] p-4 text-[var(--ciri)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          <span className="text-[14px] font-semibold">Suscripciones</span>
          <span className="mt-auto text-[22px] font-semibold tracking-[-0.03em] tabular-nums">
            {subsSummary.value}
          </span>
          <span className="text-[13px]">{subsSummary.subtitle}</span>
        </Link>

        {/* Préstamos */}
        <Link
          to="/loans"
          className="flex min-h-[138px] flex-col rounded-[22px] bg-[var(--pet)] p-4 text-[var(--peti)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          <span className="text-[14px] font-semibold">Préstamos</span>
          <span className="mt-auto text-[22px] font-semibold tracking-[-0.03em] tabular-nums">
            {loansSummary.value}
          </span>
          <span className="text-[13px]">{loansSummary.subtitle}</span>
        </Link>
      </nav>

      {/* Bottom white links card */}
      <div className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-[18px] py-1">
        <Link
          to="/categories"
          className="flex min-h-[54px] items-center gap-3 font-medium text-[var(--fg)] transition-opacity active:opacity-75"
        >
          <Tag className="h-5 w-5 shrink-0 text-[var(--mut)]" aria-hidden="true" />
          <span className="flex-1">Categorías y reglas</span>
          <ChevronRight
            className="h-[18px] w-[18px] shrink-0 text-[var(--mut)]"
            aria-hidden="true"
          />
        </Link>
        <Link
          to="/settings"
          className="flex min-h-[54px] items-center gap-3 font-medium text-[var(--fg)] transition-opacity active:opacity-75"
        >
          <SlidersHorizontal className="h-5 w-5 shrink-0 text-[var(--mut)]" aria-hidden="true" />
          <span className="flex-1">Ajustes</span>
          <ChevronRight
            className="h-[18px] w-[18px] shrink-0 text-[var(--mut)]"
            aria-hidden="true"
          />
        </Link>
      </div>
    </div>
  )
}
