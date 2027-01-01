import { useMemo, useState, type FormEvent } from 'react'
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import { ChatTriggerButton } from '@/components/agent/ChatTriggerButton'
import { BudgLogo } from '@/components/common/BudgLogo'
import { HeroAmount } from '@/components/common/HeroAmount'
import { SegmentedPill } from '@/components/ui'
import {
  deriveAccountSummary,
  useAccounts,
  useBudgets,
  useCategories,
  useRules,
  useTransactions,
} from '@/hooks/useQueries'
import {
  deriveBudgetProgressForDate,
  getBudgetCycle,
  selectApplicableBudgets,
} from '@/lib/budget-period'
import { accountCardBackground } from '@/lib/colors'
import { capitalizeFirst, today } from '@/lib/date'
import { formatMoney, formatMoneyWhole } from '@/lib/format'
import { normalizeText, parseCaptureText } from '@/lib/local-parser'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/agent'
import { useQuickActionStore } from '@/stores/quickAction'
import type { Account, Budget, Category, Cents, Rule, Transaction } from '@/types'
import { CalendarView } from './CalendarView'
import { CategoryMosaicView, type MosaicCategoryItem } from './CategoryMosaicView'
import {
  DailySpendingView,
  DayReceiptCard,
  UNCATEGORIZED_KEY,
  type DailyCategoryChip,
} from './DailySpendingView'

type PrimaryHomeView = 'days' | 'categories'
type InitialHomeView = PrimaryHomeView | 'calendar'

const EMPTY_ACCOUNTS: Account[] = []
const EMPTY_TRANSACTIONS: Transaction[] = []
const EMPTY_BUDGETS: Budget[] = []
const EMPTY_CATEGORIES: Category[] = []
const EMPTY_RULES: Rule[] = []

type QuickInputKind = 'question' | 'expense' | 'income' | 'transfer'

function classifyQuickInput(raw: string, categories: readonly Category[]): QuickInputKind {
  const trimmed = raw.trim()
  if (!trimmed) return 'question'
  if (trimmed.includes('?') || trimmed.includes('¿')) return 'question'

  const norm = normalizeText(trimmed)
  if (
    /^(?:cuant[oa]s?|cual(?:es)?|como|donde|cuando|que|quien|por\s+que|busca|muestra|dime|lista|resume|resumen|compara)\b/.test(
      norm,
    ) ||
    /\b(?:mas\s+de|menos\s+de|mayor(?:es)?\s+(?:a|que)|menor(?:es)?\s+(?:a|que)|arriba\s+de|abajo\s+de)\b/.test(
      norm,
    )
  ) {
    return 'question'
  }

  if (/^(?:transferi|transfiere|traspase|traspasa|movi|pase|transferencia|traspaso)\b/.test(norm)) {
    return 'transfer'
  }

  if (/^(?:gaste|pague|compre)\b/.test(norm)) {
    return 'expense'
  }

  if (
    /^(?:recibi|cobre|ingrese|gane|me\s+pagaron|me\s+depositaron|deposito|reembolso)\b/.test(
      norm,
    ) ||
    /\b(?:nomina|sueldo|salario|aguinaldo|reembolso|dividendo|dividendos|rendimiento|rendimientos)\b/.test(
      norm,
    )
  ) {
    return 'income'
  }

  for (const cat of categories) {
    if (cat.kind !== 'income') continue
    const normCat = normalizeText(cat.name)
    if (
      normCat.length >= 3 &&
      new RegExp(`\\b${normCat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(norm)
    ) {
      return 'income'
    }
  }

  return 'expense'
}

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

function formatBudgetPeriodSuffix(budget: Budget, asOfIso: string, todayIso: string): string {
  if (budget.period === 'monthly') return ''
  const cycle = getBudgetCycle(budget, asOfIso)
  const isCurrentCycle = Boolean(cycle && todayIso >= cycle.start && todayIso <= cycle.end)
  if (budget.period === 'weekly') return isCurrentCycle ? ' esta semana' : ' en esa semana'
  return isCurrentCycle ? ' este año' : ' en ese año'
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
  const [quickInput, setQuickInput] = useState('')

  const accountsQ = useAccounts()
  const transactionsQ = useTransactions()
  const budgetsQ = useBudgets()
  const categoriesQ = useCategories()
  const rulesQ = useRules()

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
  const rules = rulesQ.data ?? EMPTY_RULES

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

  // B3 + m12 + n4 + s1: Select the MOST RECENT applicable global budget first (matching BudgetsPage)
  // and use it for monthly pace only if its period is monthly; otherwise fall through to category monthly budgets.
  const applicableMonthlyGlobalUntil = useMemo(() => {
    if (monthCtx.isFutureMonth) return undefined
    const latestGlobal = selectApplicableBudgets(
      untilBudgetProgress.filter((b) => b.categoryId === null),
      untilIso,
    )[0]
    return latestGlobal?.period === 'monthly' ? latestGlobal : undefined
  }, [untilBudgetProgress, monthCtx.isFutureMonth, untilIso])

  const applicableMonthlyCategoryUntil = useMemo(
    () => applicableCategoryBudgetsUntil.filter((b) => b.period === 'monthly'),
    [applicableCategoryBudgetsUntil],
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
        const budget = cat ? budgetByCategory.get(cat.id) : undefined
        return {
          id,
          category: cat,
          name: cat?.name ?? 'Sin categoría',
          amount,
          transactions: txs,
          budget,
          budgetPeriodSuffix:
            budget && monthCtx.asOfIso
              ? formatBudgetPeriodSuffix(budget, monthCtx.asOfIso, todayIso)
              : '',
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
  }, [monthExpenses, categoryMap, applicableCategoryBudgetsAsOf, monthCtx.asOfIso, todayIso])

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

  // B2 + B3 + m12 + n1 + n3 + n4: Cycle-accurate category budget or pace line
  const paceSummary = useMemo(() => {
    if (monthCtx.isFutureMonth) return null

    if (effectiveCategoryFilter && primaryView === 'days') {
      if (effectiveCategoryFilter === UNCATEGORIZED_KEY) return null
      const catBudget = applicableCategoryBudgetsUntil.find(
        (b) => b.categoryId === effectiveCategoryFilter,
      )
      if (!catBudget || catBudget.amount <= 0) return null
      const suffix = formatBudgetPeriodSuffix(catBudget, untilIso, todayIso)
      return {
        prefix: catBudget.remaining >= 0 ? 'Te quedan ' : 'Te pasaste por ',
        highlight: `${formatMoneyWhole(Math.abs(catBudget.remaining))} de ${formatMoneyWhole(catBudget.amount)}${suffix}`,
        positive: catBudget.remaining >= 0,
      }
    }

    let monthlyBudgetTotal: Cents = 0
    let comparedSpent: Cents = 0
    let scopeSuffix = ''

    if (applicableMonthlyGlobalUntil) {
      monthlyBudgetTotal = applicableMonthlyGlobalUntil.amount
      comparedSpent = heroSpentCents
    } else if (applicableMonthlyCategoryUntil.length > 0) {
      const budgetedIds = new Set(
        applicableMonthlyCategoryUntil
          .map((b) => b.categoryId)
          .filter((id): id is string => id !== null),
      )
      monthlyBudgetTotal = applicableMonthlyCategoryUntil.reduce((sum, b) => sum + b.amount, 0)
      comparedSpent = monthExpenses
        .filter(
          (tx) => tx.date <= untilIso && tx.categoryId !== null && budgetedIds.has(tx.categoryId),
        )
        .reduce((sum, tx) => sum + tx.amount, 0)
      scopeSuffix = ' en lo presupuestado'
    } else {
      return null
    }

    if (monthlyBudgetTotal <= 0) return null

    const expectedAtDay = Math.round((monthlyBudgetTotal / monthCtx.daysInMonth) * untilDay)
    const delta = expectedAtDay - comparedSpent
    return {
      prefix: delta >= 0 ? 'Vas bien: ' : 'Vas rápido: ',
      highlight:
        delta >= 0
          ? `${formatMoneyWhole(delta)} por debajo de tu ritmo${scopeSuffix}`
          : `${formatMoneyWhole(-delta)} por encima de tu ritmo${scopeSuffix}`,
      positive: delta >= 0,
    }
  }, [
    monthCtx.isFutureMonth,
    monthCtx.daysInMonth,
    effectiveCategoryFilter,
    primaryView,
    applicableCategoryBudgetsUntil,
    applicableMonthlyGlobalUntil,
    applicableMonthlyCategoryUntil,
    heroSpentCents,
    monthExpenses,
    untilIso,
    untilDay,
    todayIso,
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

  const activeAccountCards = useMemo(
    () =>
      deriveAccountSummary(
        accounts.filter((account) => account.isActive),
        [],
      ),
    [accounts],
  )

  const trimmedQuickInput = quickInput.trim()
  const quickInputKind = useMemo(
    () => (trimmedQuickInput ? classifyQuickInput(trimmedQuickInput, categories) : 'question'),
    [trimmedQuickInput, categories],
  )
  const parsedQuickInput = useMemo(() => {
    if (!trimmedQuickInput || quickInputKind === 'question') return null
    return parseCaptureText(trimmedQuickInput, {
      accounts,
      categories,
      rules,
      transactions,
      kind: quickInputKind === 'income' ? 'income' : 'expense',
      referenceDate: todayIso,
    })
  }, [trimmedQuickInput, quickInputKind, accounts, categories, rules, transactions, todayIso])

  const quickMatchedCategory = parsedQuickInput?.categoryId
    ? categoryMap.get(parsedQuickInput.categoryId)
    : undefined
  const quickHasAmount =
    quickInputKind !== 'question' &&
    Boolean(parsedQuickInput?.amountCents && parsedQuickInput.amountCents > 0)
  const quickActionLabel = !trimmedQuickInput
    ? 'Guardar'
    : quickHasAmount
      ? quickInputKind === 'transfer'
        ? 'Mover dinero'
        : quickMatchedCategory
          ? `Guardar en ${quickMatchedCategory.name}`
          : quickInputKind === 'income'
            ? 'Registrar ingreso'
            : 'Registrar'
      : 'Preguntar'

  const handleQuickSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!trimmedQuickInput) return
    if (quickHasAmount) {
      const actionType =
        quickInputKind === 'income'
          ? 'income'
          : quickInputKind === 'transfer'
            ? 'transfer'
            : 'movement'
      useQuickActionStore.getState().openQuickAction(actionType, undefined, trimmedQuickInput)
    } else {
      useAgentStore.getState().openWithDraft(trimmedQuickInput)
    }
    setQuickInput('')
  }

  // B4 + n2: Fits cleanly at 320px with breathing room on both tabs
  const topBar = (
    <header className="sticky top-0 z-30 flex min-h-14 items-center gap-1 bg-[var(--bg)]/95 py-2 pt-safe backdrop-blur supports-[backdrop-filter]:bg-[var(--bg)]/90 sm:gap-2 lg:static lg:min-h-0 lg:bg-transparent lg:py-0 lg:backdrop-blur-none">
      <BudgLogo size={26} className="sm:hidden" />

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
        className="ml-auto min-w-0 flex-1 max-w-[232px] lg:ml-0"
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
      <div className="mx-auto max-w-2xl lg:max-w-[1120px] lg:pt-4">
        {topBar}
        <h1 className="sr-only">Inicio</h1>
        <div role="status" className="flex h-64 items-center justify-center">
          <span className="text-xs text-[var(--mut)]">Cargando…</span>
        </div>
      </div>
    )
  }

  if (isError) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 lg:max-w-[1120px] lg:pt-4">
        {topBar}
        <h1 className="sr-only">Inicio</h1>
        <div
          role="alert"
          className="rounded-[20px] bg-[var(--surf)] px-4 py-8 text-center text-sm text-[var(--neg)]"
        >
          No se pudo cargar el inicio.
        </div>
      </div>
    )
  }

  const calendarMonthDate = new Date(monthCtx.year, monthCtx.month, monthCtx.todayDayInMonth ?? 1)
  const showReceiptAside = !monthCtx.isFutureMonth && primaryView === 'days'
  const showAccountsAside = activeAccountCards.length > 0
  const showRightAside = !calendarOpen && (showReceiptAside || showAccountsAside)

  return (
    <div
      className={cn(
        'mx-auto max-w-2xl pb-2',
        calendarOpen
          ? 'space-y-3 lg:max-w-3xl lg:pt-4'
          : 'lg:grid lg:max-w-[1120px] lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start lg:gap-7 lg:pt-5 xl:grid-cols-[minmax(0,1fr)_372px]',
      )}
    >
      <div className="flex min-w-0 flex-col gap-3 lg:gap-5">
        {/* Desktop Quick Capture / Ask Pill */}
        {!calendarOpen && (
          <form
            onSubmit={handleQuickSubmit}
            className="hidden h-[60px] items-center gap-3 rounded-[30px] bg-[var(--surf)] pl-[22px] pr-2 focus-within:ring-2 focus-within:ring-[var(--fg)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--bg)] lg:flex"
          >
            <input
              type="text"
              value={quickInput}
              onChange={(event) => setQuickInput(event.target.value)}
              aria-label="Registrar o buscar"
              placeholder="Registra o pregunta: 250 tacos ayer"
              className="h-11 min-w-0 flex-1 bg-transparent text-[17px] text-[var(--fg)] placeholder:text-[var(--mut)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!trimmedQuickInput}
              className="inline-flex h-11 min-h-[44px] shrink-0 items-center justify-center rounded-[22px] bg-[var(--fg)] px-5 text-[14px] font-semibold text-[var(--inv)] transition-opacity disabled:opacity-40"
            >
              {quickActionLabel}
            </button>
          </form>
        )}

        {topBar}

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
            <div className="pt-0.5 lg:pt-1">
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
                    <span className="text-sm font-semibold text-[var(--fg)]">
                      {capitalizeFirst(monthCtx.fullLabel)}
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
                <p className="text-xs text-[var(--mut)]">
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
                renderReceipt={false}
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

      {/* Right Column on Desktop (stacked below on mobile): Day Receipt + Accounts */}
      {showRightAside && (
        <aside
          className={cn(
            'mt-3 space-y-5 lg:sticky lg:top-5 lg:mt-0',
            !showReceiptAside && 'hidden lg:block',
          )}
        >
          {showReceiptAside && (
            <DayReceiptCard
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
            />
          )}

          {showAccountsAside && (
            <section aria-label="Resumen de cuentas" className="hidden lg:block">
              <h2 className="mb-2.5 text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
                Cuentas
              </h2>
              <div className="flex flex-col gap-1.5">
                {activeAccountCards.map((account) => (
                  <Link
                    key={account.id}
                    to={account.type === 'credit' ? `/accounts/${account.id}` : '/accounts'}
                    style={{ background: accountCardBackground(account) }}
                    className="flex min-h-[58px] items-center justify-between gap-3 rounded-[16px] px-[18px] text-[14px] font-semibold text-white transition-transform hover:brightness-105 active:scale-[0.98] motion-reduce:transition-none"
                  >
                    <span className="truncate">{account.name}</span>
                    <span className="shrink-0 tabular-nums">
                      {formatMoney(account.balanceOrDebt, account.currency)}
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </aside>
      )}
    </div>
  )
}
