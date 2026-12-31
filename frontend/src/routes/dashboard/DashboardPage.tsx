import { useMemo, useState } from 'react'
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { ChatTriggerButton } from '@/components/agent/ChatTriggerButton'
import { BudgLogo } from '@/components/common/BudgLogo'
import { HeroAmount } from '@/components/common/HeroAmount'
import { SegmentedPill } from '@/components/ui'
import { useAccounts, useBudgets, useCategories, useTransactions } from '@/hooks/useQueries'
import { deriveBudgetProgressForDate, selectApplicableBudgets } from '@/lib/budget-period'
import { today } from '@/lib/date'
import { formatMoneyWhole } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useQuickActionStore } from '@/stores/quickAction'
import type { Account, Budget, BudgetPeriod, Category, Cents, Transaction } from '@/types'
import { CalendarView } from './CalendarView'
import { CategoryMosaicView, type MosaicCategoryItem } from './CategoryMosaicView'
import { DailySpendingView, UNCATEGORIZED_KEY, type DailyCategoryChip } from './DailySpendingView'

type PrimaryHomeView = 'days' | 'categories'
type InitialHomeView = PrimaryHomeView | 'calendar'

const EMPTY_ACCOUNTS: Account[] = []
const EMPTY_TRANSACTIONS: Transaction[] = []
const EMPTY_BUDGETS: Budget[] = []
const EMPTY_CATEGORIES: Category[] = []

const VIEW_OPTIONS = [
  { value: 'days' as const, label: 'Por día' },
  { value: 'categories' as const, label: 'Por categoría' },
]

const monthNameFormatter = new Intl.DateTimeFormat('es-MX', { month: 'long' })
const monthYearFormatter = new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' })

function parseLocalDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}

function toIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function periodQualifier(period: BudgetPeriod): string {
  if (period === 'weekly') return ' esta semana'
  if (period === 'yearly') return ' este año'
  return ''
}

interface MonthContext {
  year: number
  month: number
  daysInMonth: number
  startIso: string
  endIso: string
  asOfIso: string
  maxSelectableDay: number
  isFutureMonth: boolean
  todayDayInMonth: number | null
  shortLabel: string
  fullLabel: string
}

function getMonthContext(offset: number, todayIso: string): MonthContext {
  const base = parseLocalDate(todayIso)
  const target = new Date(base.getFullYear(), base.getMonth() + offset, 1)
  const year = target.getFullYear()
  const month = target.getMonth()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const isCurrentMonth = offset === 0
  const isFutureMonth = offset > 0
  const maxSelectableDay = isFutureMonth
    ? 0
    : isCurrentMonth
      ? Math.min(base.getDate(), daysInMonth)
      : daysInMonth
  const startIso = toIsoDate(year, month, 1)
  const endIso = toIsoDate(year, month, daysInMonth)
  const asOfIso = isFutureMonth ? '' : isCurrentMonth ? todayIso : endIso
  const shortLabel =
    year === base.getFullYear()
      ? monthNameFormatter.format(target)
      : monthYearFormatter.format(target)

  return {
    year,
    month,
    daysInMonth,
    startIso,
    endIso,
    asOfIso,
    maxSelectableDay,
    isFutureMonth,
    todayDayInMonth: isCurrentMonth ? base.getDate() : null,
    shortLabel,
    fullLabel: monthYearFormatter.format(target),
  }
}

interface DashboardPageProps {
  initialView?: InitialHomeView
}

export default function DashboardPage({ initialView = 'days' }: DashboardPageProps = {}) {
  const [primaryView, setPrimaryView] = useState<PrimaryHomeView>(
    initialView === 'categories' ? 'categories' : 'days',
  )
  const [calendarOpen, setCalendarOpen] = useState(initialView === 'calendar')
  const [monthOffset, setMonthOffset] = useState(0)
  const [monthPickerOpen, setMonthPickerOpen] = useState(false)
  const [selectedDayOverride, setSelectedDayOverride] = useState<{
    offset: number
    day: number
  } | null>(null)
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null)

  const accountsQ = useAccounts()
  const transactionsQ = useTransactions()
  const budgetsQ = useBudgets()
  const categoriesQ = useCategories()

  const todayIso = today()
  const baseDate = useMemo(() => parseLocalDate(todayIso), [todayIso])
  const monthCtx = useMemo(() => getMonthContext(monthOffset, todayIso), [monthOffset, todayIso])

  const selectedDay = monthCtx.isFutureMonth
    ? 1
    : selectedDayOverride && selectedDayOverride.offset === monthOffset
      ? Math.min(monthCtx.maxSelectableDay, Math.max(1, selectedDayOverride.day))
      : monthCtx.maxSelectableDay

  const isLoading =
    accountsQ.isLoading || transactionsQ.isLoading || budgetsQ.isLoading || categoriesQ.isLoading
  const isError =
    accountsQ.isError || transactionsQ.isError || budgetsQ.isError || categoriesQ.isError

  const accounts = accountsQ.data ?? EMPTY_ACCOUNTS
  const transactions = transactionsQ.data ?? EMPTY_TRANSACTIONS
  const budgets = budgetsQ.data ?? EMPTY_BUDGETS
  const categories = categoriesQ.data ?? EMPTY_CATEGORIES

  const categoryMap = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  )
  const accountMap = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  )

  // B1: Strictly cut transactions at asOf (today for current month, full month for past, empty for future)
  const monthTransactions = useMemo(() => {
    if (monthCtx.isFutureMonth) return EMPTY_TRANSACTIONS
    return transactions.filter((tx) => tx.date >= monthCtx.startIso && tx.date <= monthCtx.asOfIso)
  }, [transactions, monthCtx.isFutureMonth, monthCtx.startIso, monthCtx.asOfIso])

  const monthExpenses = useMemo(
    () => monthTransactions.filter((tx) => tx.type === 'expense'),
    [monthTransactions],
  )

  const untilDay = primaryView === 'categories' ? monthCtx.maxSelectableDay : selectedDay
  const untilIso = monthCtx.isFutureMonth
    ? ''
    : toIsoDate(monthCtx.year, monthCtx.month, Math.max(1, untilDay))

  // Compute budget progress as of asOfIso (for mosaic) and untilIso (for scrubber/chip pace)
  const asOfBudgetProgress = useMemo(
    () =>
      monthCtx.isFutureMonth
        ? []
        : deriveBudgetProgressForDate(budgets, transactions, monthCtx.asOfIso),
    [budgets, transactions, monthCtx.isFutureMonth, monthCtx.asOfIso],
  )

  const untilBudgetProgress = useMemo(
    () =>
      monthCtx.isFutureMonth ? [] : deriveBudgetProgressForDate(budgets, transactions, untilIso),
    [budgets, transactions, monthCtx.isFutureMonth, untilIso],
  )

  const applicableCategoryBudgetsAsOf = useMemo(
    () =>
      monthCtx.isFutureMonth
        ? []
        : selectApplicableBudgets(
            asOfBudgetProgress.filter((b) => b.categoryId !== null),
            monthCtx.asOfIso,
          ),
    [asOfBudgetProgress, monthCtx.isFutureMonth, monthCtx.asOfIso],
  )

  const applicableCategoryBudgetsUntil = useMemo(
    () =>
      monthCtx.isFutureMonth
        ? []
        : selectApplicableBudgets(
            untilBudgetProgress.filter((b) => b.categoryId !== null),
            untilIso,
          ),
    [untilBudgetProgress, monthCtx.isFutureMonth, untilIso],
  )

  // B3 + m12: Monthly budgets only for monthly pace (so weekly/yearly global doesn't suppress monthly category budgets)
  const applicableMonthlyBudgetsUntil = useMemo(
    () =>
      monthCtx.isFutureMonth
        ? []
        : selectApplicableBudgets(
            untilBudgetProgress.filter((b) => b.period === 'monthly'),
            untilIso,
          ),
    [untilBudgetProgress, monthCtx.isFutureMonth, untilIso],
  )

  // Category spend totals for chips (includes "Sin categoría" per m10) and mosaic
  const { categoryChips, mosaicItems, totalMonthExpenseCents } = useMemo(() => {
    const byCat = new Map<string, { amount: Cents; txs: Transaction[] }>()
    let total = 0

    for (const tx of monthExpenses) {
      total += tx.amount
      const key =
        tx.categoryId && categoryMap.has(tx.categoryId) ? tx.categoryId : UNCATEGORIZED_KEY
      const bucket = byCat.get(key) ?? { amount: 0, txs: [] }
      bucket.amount += tx.amount
      bucket.txs.push(tx)
      byCat.set(key, bucket)
    }

    const budgetByCategory = new Map(
      applicableCategoryBudgetsAsOf
        .filter((b) => b.categoryId !== null)
        .map((b) => [b.categoryId as string, b]),
    )

    const mosaic: MosaicCategoryItem[] = Array.from(byCat.entries())
      .map(([id, { amount, txs }]) => {
        const cat = id === UNCATEGORIZED_KEY ? null : (categoryMap.get(id) ?? null)
        return {
          id,
          category: cat,
          name: cat?.name ?? 'Sin categoría',
          amount,
          transactions: txs,
          budget: cat ? budgetByCategory.get(cat.id) : undefined,
        }
      })
      .sort((a, b) => b.amount - a.amount)

    const chips: DailyCategoryChip[] = mosaic.map((item) => ({
      categoryId: item.id,
      name: item.name,
      icon: item.category?.icon ?? 'Tag',
      color: item.category?.color ?? 'gray',
      amount: item.amount,
    }))

    return { categoryChips: chips, mosaicItems: mosaic, totalMonthExpenseCents: total }
  }, [monthExpenses, categoryMap, applicableCategoryBudgetsAsOf])

  const effectiveCategoryFilter =
    selectedCategoryId && categoryChips.some((c) => c.categoryId === selectedCategoryId)
      ? selectedCategoryId
      : null

  const heroSpentCents = useMemo(() => {
    if (monthCtx.isFutureMonth) return 0
    if (primaryView === 'categories') return totalMonthExpenseCents
    return monthExpenses
      .filter((tx) => {
        if (tx.date > untilIso) return false
        if (!effectiveCategoryFilter) return true
        const key =
          tx.categoryId && categoryMap.has(tx.categoryId) ? tx.categoryId : UNCATEGORIZED_KEY
        return key === effectiveCategoryFilter
      })
      .reduce((sum, tx) => sum + tx.amount, 0)
  }, [
    monthCtx.isFutureMonth,
    primaryView,
    totalMonthExpenseCents,
    monthExpenses,
    untilIso,
    effectiveCategoryFilter,
    categoryMap,
  ])

  // B2 + B3 + m12: Cycle-accurate category budget or pace line (only global OR budgeted categories)
  const paceSummary = useMemo(() => {
    if (monthCtx.isFutureMonth) return null

    if (effectiveCategoryFilter && primaryView === 'days') {
      if (effectiveCategoryFilter === UNCATEGORIZED_KEY) return null
      const catBudget = applicableCategoryBudgetsUntil.find(
        (b) => b.categoryId === effectiveCategoryFilter,
      )
      if (!catBudget || catBudget.amount <= 0) return null
      const suffix = periodQualifier(catBudget.period)
      return {
        prefix: catBudget.remaining >= 0 ? 'Te quedan ' : 'Te pasaste por ',
        highlight: `${formatMoneyWhole(Math.abs(catBudget.remaining))} de ${formatMoneyWhole(catBudget.amount)}${suffix}`,
        positive: catBudget.remaining >= 0,
      }
    }

    if (applicableMonthlyBudgetsUntil.length === 0) return null

    const globalMonthly = applicableMonthlyBudgetsUntil.find((b) => b.categoryId === null)
    let monthlyBudgetTotal: Cents = 0
    let comparedSpent: Cents = 0

    if (globalMonthly) {
      monthlyBudgetTotal = globalMonthly.amount
      comparedSpent = heroSpentCents
    } else {
      const budgetedIds = new Set(
        applicableMonthlyBudgetsUntil
          .map((b) => b.categoryId)
          .filter((id): id is string => id !== null),
      )
      monthlyBudgetTotal = applicableMonthlyBudgetsUntil.reduce((sum, b) => sum + b.amount, 0)
      comparedSpent = monthExpenses
        .filter(
          (tx) => tx.date <= untilIso && tx.categoryId !== null && budgetedIds.has(tx.categoryId),
        )
        .reduce((sum, tx) => sum + tx.amount, 0)
    }

    if (monthlyBudgetTotal <= 0) return null

    const expectedAtDay = Math.round((monthlyBudgetTotal / monthCtx.daysInMonth) * untilDay)
    const delta = expectedAtDay - comparedSpent
    return {
      prefix: delta >= 0 ? 'Vas bien: ' : 'Vas rápido: ',
      highlight:
        delta >= 0
          ? `${formatMoneyWhole(delta)} por debajo de tu ritmo`
          : `${formatMoneyWhole(-delta)} por encima de tu ritmo`,
      positive: delta >= 0,
    }
  }, [
    monthCtx.isFutureMonth,
    monthCtx.daysInMonth,
    effectiveCategoryFilter,
    primaryView,
    applicableCategoryBudgetsUntil,
    applicableMonthlyBudgetsUntil,
    heroSpentCents,
    monthExpenses,
    untilIso,
    untilDay,
  ])

  const filteredChip = effectiveCategoryFilter
    ? categoryChips.find((c) => c.categoryId === effectiveCategoryFilter)
    : undefined

  const headingText = `${
    filteredChip && primaryView === 'days'
      ? `${filteredChip.name} en ${monthCtx.shortLabel}`
      : `Gastado en ${monthCtx.shortLabel}`
  }${
    !monthCtx.isFutureMonth && primaryView === 'days' && untilDay < monthCtx.maxSelectableDay
      ? `, hasta el ${untilDay}`
      : ''
  }`

  const handleShiftMonth = (delta: number) => {
    setMonthOffset((prev) => prev + delta)
    setSelectedDayOverride(null)
    setSelectedCategoryId(null)
  }

  const handleCalendarMonthChange = (nextDate: Date) => {
    const nextOffset =
      (nextDate.getFullYear() - baseDate.getFullYear()) * 12 +
      (nextDate.getMonth() - baseDate.getMonth())
    setMonthOffset(nextOffset)
    setSelectedDayOverride(null)
    setSelectedCategoryId(null)
  }

  // B4: Fits cleanly at 320px (no MobileUserMenu; Préstamos, Ajustes & Cerrar sesión reachable via Más/Ajustes)
  const topBar = (
    <header className="sticky top-0 z-30 flex min-h-14 items-center gap-1.5 bg-[var(--bg)]/95 py-2 pt-safe backdrop-blur supports-[backdrop-filter]:bg-[var(--bg)]/90">
      <BudgLogo size={28} />

      <SegmentedPill
        options={VIEW_OPTIONS}
        value={calendarOpen ? null : primaryView}
        onChange={(next) => {
          setCalendarOpen(false)
          setPrimaryView(next)
          if (next === 'categories') setSelectedCategoryId(null)
        }}
        ariaLabel="Vista de inicio"
        mode="tabs"
        tone="surface"
        className="ml-auto min-w-0 flex-1 max-w-[232px]"
      />

      <button
        type="button"
        onClick={() => setCalendarOpen((open) => !open)}
        aria-label="Calendario"
        aria-pressed={calendarOpen}
        title="Calendario"
        className={cn(
          'flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors',
          calendarOpen
            ? 'bg-[var(--fg)] text-[var(--inv)]'
            : 'bg-[var(--seg)] text-[var(--fg)] hover:bg-[var(--ctrl)]',
        )}
      >
        <CalendarIcon className="h-5 w-5" aria-hidden="true" />
      </button>

      <ChatTriggerButton className="sm:hidden" />
    </header>
  )

  if (isLoading) {
    return (
      <>
        {topBar}
        <h1 className="sr-only">Inicio</h1>
        <div className="flex h-64 items-center justify-center">
          <span className="text-xs text-[var(--mut)]">Cargando…</span>
        </div>
      </>
    )
  }

  if (isError) {
    return (
      <>
        {topBar}
        <h1 className="sr-only">Inicio</h1>
        <div role="alert" className="py-10 text-center text-sm text-[var(--neg)]">
          No se pudo cargar el inicio.
        </div>
      </>
    )
  }

  const calendarMonthDate = new Date(monthCtx.year, monthCtx.month, monthCtx.todayDayInMonth ?? 1)

  return (
    <>
      {topBar}

      <div className="mx-auto max-w-2xl space-y-4 py-3">
        {calendarOpen ? (
          <>
            <h1 className="sr-only">Calendario de {monthCtx.fullLabel}</h1>
            <CalendarView
              transactions={transactions}
              categories={categoryMap}
              monthDate={calendarMonthDate}
              onMonthChange={handleCalendarMonthChange}
              onAddTransactionForDate={(dateStr) =>
                useQuickActionStore.getState().openQuickAction('movement', dateStr)
              }
            />
          </>
        ) : (
          <>
            {/* Hero Header with Month Picker on Title Tap */}
            <div>
              <h1 className="m-0">
                <button
                  type="button"
                  onClick={() => setMonthPickerOpen((open) => !open)}
                  aria-expanded={monthPickerOpen}
                  className="-ml-2 inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 text-[15px] font-medium text-[var(--mut)] transition-colors hover:bg-[var(--ctrl)] hover:text-[var(--fg)]"
                >
                  <span>{headingText}</span>
                  <ChevronDown
                    className={cn(
                      'h-4 w-4 transition-transform duration-150 motion-reduce:transition-none',
                      monthPickerOpen && 'rotate-180',
                    )}
                    aria-hidden="true"
                  />
                </button>
              </h1>

              {monthPickerOpen && (
                <div
                  role="region"
                  aria-label="Selector de mes"
                  className="mt-1.5 mb-2 flex items-center justify-between gap-2 rounded-2xl bg-[var(--surf)] px-2 py-1.5 shadow-[0_2px_8px_var(--sh)]"
                >
                  <button
                    type="button"
                    onClick={() => handleShiftMonth(-1)}
                    aria-label="Mes anterior"
                    className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
                  >
                    <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                  </button>
                  <div className="flex items-center gap-2 text-center">
                    <span className="text-sm font-semibold capitalize text-[var(--fg)]">
                      {monthCtx.fullLabel}
                    </span>
                    {monthOffset !== 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setMonthOffset(0)
                          setSelectedDayOverride(null)
                          setSelectedCategoryId(null)
                        }}
                        className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)]"
                      >
                        Hoy
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleShiftMonth(1)}
                    aria-label="Mes siguiente"
                    className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
                  >
                    <ChevronRight className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
              )}

              <HeroAmount value={heroSpentCents} size="lg" className="mt-0.5" />

              {monthCtx.isFutureMonth ? (
                <p className="mt-1.5 text-[14px] text-[var(--mut)]">Este mes aún no empieza.</p>
              ) : (
                paceSummary && (
                  <p className="mt-1.5 text-[14px] text-[var(--mut)]">
                    {paceSummary.prefix}
                    <span
                      className={cn(
                        'font-semibold',
                        paceSummary.positive ? 'text-[var(--pos)]' : 'text-[var(--neg)]',
                      )}
                    >
                      {paceSummary.highlight}
                    </span>
                  </p>
                )
              )}
            </div>

            {monthCtx.isFutureMonth ? (
              <div className="rounded-[22px] bg-[var(--surf)] p-6 text-center">
                <p className="text-sm font-semibold text-[var(--fg)]">
                  Sin gastos registrados en {monthCtx.shortLabel}
                </p>
                <p className="mt-1 text-xs text-[var(--mut)]">
                  Los cargos programados aparecerán conforme avance el mes.
                </p>
              </div>
            ) : primaryView === 'days' ? (
              <DailySpendingView
                year={monthCtx.year}
                month={monthCtx.month}
                daysInMonth={monthCtx.daysInMonth}
                maxSelectableDay={monthCtx.maxSelectableDay}
                selectedDay={selectedDay}
                todayDayInMonth={monthCtx.todayDayInMonth}
                transactions={monthTransactions}
                categories={categoryMap}
                accounts={accountMap}
                categoryChips={categoryChips}
                selectedCategoryId={effectiveCategoryFilter}
                onSelectDay={(day) => setSelectedDayOverride({ offset: monthOffset, day })}
                onToggleCategory={(catId) =>
                  setSelectedCategoryId((prev) => (prev === catId ? null : catId))
                }
              />
            ) : (
              <CategoryMosaicView
                monthLabel={monthCtx.shortLabel}
                items={mosaicItems}
                totalExpenseCents={totalMonthExpenseCents}
              />
            )}
          </>
        )}
      </div>
    </>
  )
}
