import { useMemo, useState } from 'react'
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { ChatTriggerButton } from '@/components/agent/ChatTriggerButton'
import { BudgLogo } from '@/components/common/BudgLogo'
import { HeroAmount } from '@/components/common/HeroAmount'
import { MobileUserMenu } from '@/components/layout/MobileUserMenu'
import { SegmentedPill } from '@/components/ui'
import { useAccounts, useBudgets, useCategories, useTransactions } from '@/hooks/useQueries'
import { deriveBudgetProgressForDate, selectApplicableBudgets } from '@/lib/budget-period'
import { today } from '@/lib/date'
import { formatMoneyWhole } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useQuickActionStore } from '@/stores/quickAction'
import type { Account, Budget, Category, Cents, Transaction } from '@/types'
import { CalendarView } from './CalendarView'
import { CategoryMosaicView, type MosaicCategoryItem } from './CategoryMosaicView'
import { DailySpendingView } from './DailySpendingView'

const EMPTY_ACCOUNTS: Account[] = []
const EMPTY_TRANSACTIONS: Transaction[] = []
const EMPTY_BUDGETS: Budget[] = []
const EMPTY_CATEGORIES: Category[] = []

type HomeView = 'days' | 'categories' | 'calendar'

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

interface MonthContext {
  year: number
  month: number
  daysInMonth: number
  startIso: string
  endIso: string
  asOfIso: string
  defaultDay: number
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
  const defaultDay = isCurrentMonth ? Math.min(base.getDate(), daysInMonth) : daysInMonth
  const startIso = toIsoDate(year, month, 1)
  const endIso = toIsoDate(year, month, daysInMonth)
  const asOfIso = isCurrentMonth ? todayIso : endIso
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
    defaultDay,
    todayDayInMonth: isCurrentMonth ? base.getDate() : null,
    shortLabel,
    fullLabel: monthYearFormatter.format(target),
  }
}

interface DashboardPageProps {
  initialView?: HomeView
}

export default function DashboardPage({ initialView = 'days' }: DashboardPageProps = {}) {
  const [view, setView] = useState<HomeView>(initialView)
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
  const monthCtx = useMemo(() => getMonthContext(monthOffset, todayIso), [monthOffset, todayIso])

  const selectedDay =
    selectedDayOverride && selectedDayOverride.offset === monthOffset
      ? Math.min(monthCtx.daysInMonth, Math.max(1, selectedDayOverride.day))
      : monthCtx.defaultDay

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

  const monthTransactions = useMemo(
    () => transactions.filter((tx) => tx.date >= monthCtx.startIso && tx.date <= monthCtx.endIso),
    [transactions, monthCtx.startIso, monthCtx.endIso],
  )

  const monthExpenses = useMemo(
    () => monthTransactions.filter((tx) => tx.type === 'expense'),
    [monthTransactions],
  )

  const allBudgetProgress = useMemo(
    () => deriveBudgetProgressForDate(budgets, transactions, monthCtx.asOfIso),
    [budgets, transactions, monthCtx.asOfIso],
  )

  const applicableBudgets = useMemo(
    () => selectApplicableBudgets(allBudgetProgress, monthCtx.asOfIso),
    [allBudgetProgress, monthCtx.asOfIso],
  )

  const applicableCategoryBudgets = useMemo(
    () =>
      selectApplicableBudgets(
        allBudgetProgress.filter((b) => b.categoryId !== null),
        monthCtx.asOfIso,
      ),
    [allBudgetProgress, monthCtx.asOfIso],
  )

  // Category spend totals for chips (only known categories) and mosaic (includes uncategorized)
  const { chipCategories, mosaicItems, totalMonthExpenseCents } = useMemo(() => {
    const byCat = new Map<string, { amount: Cents; txs: Transaction[] }>()
    let total = 0

    for (const tx of monthExpenses) {
      total += tx.amount
      const key =
        tx.categoryId && categoryMap.has(tx.categoryId) ? tx.categoryId : '__uncategorized__'
      const bucket = byCat.get(key) ?? { amount: 0, txs: [] }
      bucket.amount += tx.amount
      bucket.txs.push(tx)
      byCat.set(key, bucket)
    }

    const budgetByCategory = new Map(
      applicableCategoryBudgets
        .filter((b) => b.categoryId !== null)
        .map((b) => [b.categoryId as string, b]),
    )

    const mosaic: MosaicCategoryItem[] = Array.from(byCat.entries())
      .map(([id, { amount, txs }]) => {
        const cat = id === '__uncategorized__' ? null : (categoryMap.get(id) ?? null)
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

    const chips = mosaic
      .filter((item): item is MosaicCategoryItem & { category: Category } => item.category !== null)
      .map((item) => ({
        categoryId: item.id,
        category: item.category,
        amount: item.amount,
      }))

    return { chipCategories: chips, mosaicItems: mosaic, totalMonthExpenseCents: total }
  }, [monthExpenses, categoryMap, applicableCategoryBudgets])

  const effectiveCategoryFilter =
    selectedCategoryId && chipCategories.some((c) => c.categoryId === selectedCategoryId)
      ? selectedCategoryId
      : null

  const untilDay = view === 'categories' ? monthCtx.defaultDay : selectedDay
  const untilIso = toIsoDate(monthCtx.year, monthCtx.month, untilDay)

  const heroSpentCents = useMemo(() => {
    if (view === 'categories') return totalMonthExpenseCents
    return monthExpenses
      .filter(
        (tx) =>
          tx.date <= untilIso &&
          (!effectiveCategoryFilter || tx.categoryId === effectiveCategoryFilter),
      )
      .reduce((sum, tx) => sum + tx.amount, 0)
  }, [view, totalMonthExpenseCents, monthExpenses, untilIso, effectiveCategoryFilter])

  // Pace calculation using budget-period.ts; hidden when no applicable budget exists
  const paceSummary = useMemo(() => {
    if (effectiveCategoryFilter && view === 'days') {
      const catBudget = applicableCategoryBudgets.find(
        (b) => b.categoryId === effectiveCategoryFilter,
      )
      if (!catBudget || catBudget.amount <= 0) return null
      const remaining = catBudget.amount - heroSpentCents
      return {
        prefix: remaining >= 0 ? 'Te quedan ' : 'Te pasaste por ',
        highlight: `${formatMoneyWhole(Math.abs(remaining))} de ${formatMoneyWhole(catBudget.amount)}`,
        positive: remaining >= 0,
      }
    }

    const globalMonthly = applicableBudgets.find(
      (b) => b.categoryId === null && b.period === 'monthly',
    )
    const monthlyBudgetTotal = globalMonthly
      ? globalMonthly.amount
      : applicableBudgets
          .filter((b) => b.categoryId !== null && b.period === 'monthly')
          .reduce((sum, b) => sum + b.amount, 0)

    if (monthlyBudgetTotal <= 0) return null

    const expectedAtDay = Math.round((monthlyBudgetTotal / monthCtx.daysInMonth) * untilDay)
    const delta = expectedAtDay - heroSpentCents
    return {
      prefix: delta >= 0 ? 'Vas bien: ' : 'Vas rápido: ',
      highlight:
        delta >= 0
          ? `${formatMoneyWhole(delta)} por debajo de tu ritmo`
          : `${formatMoneyWhole(-delta)} por encima de tu ritmo`,
      positive: delta >= 0,
    }
  }, [
    applicableBudgets,
    applicableCategoryBudgets,
    effectiveCategoryFilter,
    view,
    heroSpentCents,
    monthCtx.daysInMonth,
    untilDay,
  ])

  const filteredCategory = effectiveCategoryFilter
    ? categoryMap.get(effectiveCategoryFilter)
    : undefined

  const headingText = `${
    filteredCategory && view === 'days'
      ? `${filteredCategory.name} en ${monthCtx.shortLabel}`
      : `Gastado en ${monthCtx.shortLabel}`
  }${view === 'days' && untilDay < monthCtx.defaultDay ? `, hasta el ${untilDay}` : ''}`

  const handleShiftMonth = (delta: number) => {
    setMonthOffset((prev) => prev + delta)
    setSelectedDayOverride(null)
    setSelectedCategoryId(null)
  }

  const topBar = (
    <header className="sticky top-0 z-30 flex min-h-14 items-center gap-2 bg-[var(--bg)]/95 py-2 pt-safe backdrop-blur supports-[backdrop-filter]:bg-[var(--bg)]/90">
      <BudgLogo size={32} />

      <div className="ml-auto flex items-center gap-1.5">
        <SegmentedPill
          options={VIEW_OPTIONS}
          value={view === 'categories' ? 'categories' : 'days'}
          onChange={(next) => {
            setView(next)
            if (next === 'categories') setSelectedCategoryId(null)
          }}
          ariaLabel="Vista de inicio"
          mode="tabs"
          tone="surface"
          className="w-[210px] sm:w-[230px]"
        />

        <button
          type="button"
          onClick={() => setView((prev) => (prev === 'calendar' ? 'days' : 'calendar'))}
          aria-label="Calendario"
          aria-pressed={view === 'calendar'}
          title="Calendario"
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors',
            view === 'calendar'
              ? 'bg-[var(--fg)] text-[var(--inv)]'
              : 'bg-[var(--seg)] text-[var(--fg)] hover:bg-[var(--ctrl)]',
          )}
        >
          <CalendarIcon className="h-5 w-5" aria-hidden="true" />
        </button>

        <ChatTriggerButton className="sm:hidden" />
        <MobileUserMenu />
      </div>
    </header>
  )

  if (isLoading) {
    return (
      <>
        {topBar}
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
        <div role="alert" className="py-10 text-center text-sm text-[var(--neg)]">
          No se pudo cargar el inicio.
        </div>
      </>
    )
  }

  return (
    <>
      {topBar}

      <div className="mx-auto max-w-2xl space-y-4 py-3">
        {view === 'calendar' ? (
          <CalendarView
            transactions={transactions}
            categories={categoryMap}
            onAddTransactionForDate={(dateStr) =>
              useQuickActionStore.getState().openQuickAction('movement', dateStr)
            }
          />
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

              {paceSummary && (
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
              )}
            </div>

            {view === 'days' ? (
              <DailySpendingView
                year={monthCtx.year}
                month={monthCtx.month}
                daysInMonth={monthCtx.daysInMonth}
                selectedDay={selectedDay}
                todayDayInMonth={monthCtx.todayDayInMonth}
                transactions={monthTransactions}
                categories={categoryMap}
                accounts={accountMap}
                categoryTotals={chipCategories}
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
