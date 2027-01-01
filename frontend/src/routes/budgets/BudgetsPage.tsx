import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { EmptyState } from '@/components/common/EmptyState'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label } from '@/components/ui'
import { useBudgets, useCategories, useTransactions } from '@/hooks/useQueries'
import { categoryPalette } from '@/lib/colors'
import { formatMoney, formatMoneyWhole, toCents, centsToInput } from '@/lib/format'
import {
  deriveBudgetProgressForDate,
  getBudgetCycle,
  selectApplicableBudgets,
} from '@/lib/budget-period'
import { capitalizeFirst, today } from '@/lib/date'
import { api } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import type { BudgetPeriod, BudgetWithProgress, Cents, Category, Transaction } from '@/types'

const periodLabel: Record<BudgetPeriod, string> = {
  weekly: 'Semanal',
  monthly: 'Mensual',
  yearly: 'Anual',
}

const periodLimitLabel: Record<BudgetPeriod, string> = {
  weekly: 'Límite a la semana',
  monthly: 'Límite al mes',
  yearly: 'Límite al año',
}

const monthYearFormatter = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
  year: 'numeric',
})

const monthOnlyFormatter = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
})

const DAY_MS = 24 * 60 * 60 * 1000
const FIELD_INPUT_CLASS =
  'h-11 rounded-[14px] border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:ring-[var(--fg)]/20'
const FIELD_SELECT_CLASS =
  'h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:opacity-50'
const FIELD_LABEL_CLASS = 'text-[13px] font-medium text-[var(--mut)]'
const FORM_ALERT_CLASS =
  'rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]'

function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`
}

function formatBudgetAmount(cents: Cents): string {
  return Math.abs(cents) % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function localDateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function monthKeyForDate(date: Date) {
  return localDateKey(new Date(date.getFullYear(), date.getMonth(), 1)).slice(0, 7)
}

function shiftMonth(monthKey: string, delta: number) {
  const [year, month] = monthKey.split('-').map(Number)
  return monthKeyForDate(new Date(year, month - 1 + delta, 1))
}

function monthEnd(monthKey: string) {
  const [year, month] = monthKey.split('-').map(Number)
  return localDateKey(new Date(year, month, 0))
}

function formatMonthLabel(monthKey: string) {
  const [year, month] = monthKey.split('-').map(Number)
  return capitalizeFirst(monthYearFormatter.format(new Date(year, month - 1, 1)))
}

function formatMonthOnly(monthKey: string) {
  const [year, month] = monthKey.split('-').map(Number)
  return monthOnlyFormatter.format(new Date(year, month - 1, 1))
}

function parseIsoUtc(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

function getCycleTiming(
  budget: Pick<BudgetWithProgress, 'period' | 'startDate'>,
  asOf: string,
  isCurrentMonth: boolean,
): { elapsedDays: number; totalDays: number; markerPct: number | null } {
  const cycle = getBudgetCycle(budget, asOf)
  if (!cycle) return { elapsedDays: 0, totalDays: 1, markerPct: null }
  const startMs = parseIsoUtc(cycle.start).getTime()
  const endMs = parseIsoUtc(cycle.end).getTime()
  const asOfMs = parseIsoUtc(asOf).getTime()
  const totalDays = Math.max(1, Math.round((endMs - startMs) / DAY_MS) + 1)
  const clampedAsOf = Math.min(endMs, Math.max(startMs, asOfMs))
  const elapsedDays = Math.max(1, Math.round((clampedAsOf - startMs) / DAY_MS) + 1)
  if (!isCurrentMonth && budget.period === 'monthly') {
    return { elapsedDays: totalDays, totalDays, markerPct: null }
  }
  const markerPct = Math.min(98, Math.max(2, (elapsedDays / totalDays) * 100))
  return { elapsedDays, totalDays, markerPct }
}

function computePaceSuggestion(
  spent: Cents,
  elapsedDays: number,
  totalDays: number,
  period: BudgetPeriod,
): Cents {
  const minElapsed = period === 'weekly' ? 2 : period === 'yearly' ? 14 : 5
  if (spent <= 0 || elapsedDays < minElapsed || totalDays <= 0) return 0
  const projected = (spent / elapsedDays) * totalDays
  return Math.max(10_000, Math.ceil(projected / 10_000) * 10_000)
}

function getSliderBounds(
  currentCents: Cents,
  spentCents: Cents,
  suggestedCents: Cents,
): {
  minPesos: number
  maxPesos: number
  stepPesos: number
} {
  const currentPesos = Math.round(currentCents / 100)
  const spentPesos = Math.round(spentCents / 100)
  const baseMaxPesos = Math.max(currentPesos, spentPesos)
  const cappedSuggestedPesos = Math.min(Math.round(suggestedCents / 100), baseMaxPesos * 2)
  const maxRefPesos = Math.max(baseMaxPesos, cappedSuggestedPesos)
  const stepPesos = currentPesos < 500 ? 50 : 100
  const minPesos = currentPesos < 500 ? Math.min(stepPesos, Math.max(50, currentPesos)) : 500
  const maxPesos = Math.max(8_000, Math.ceil((maxRefPesos * 1.4) / 500) * 500)
  return { minPesos, maxPesos, stepPesos }
}

function getUnbudgetedSpending(
  transactions: Transaction[],
  categories: Category[],
  budgetedCategoryIds: Set<string>,
  hasGlobalBudget: boolean,
  monthStart: string,
  asOf: string,
) {
  if (hasGlobalBudget) return []
  const spentByCategory = new Map<string, Cents>()

  for (const transaction of transactions) {
    if (
      transaction.type !== 'expense' ||
      !transaction.categoryId ||
      transaction.date < monthStart ||
      transaction.date > asOf ||
      budgetedCategoryIds.has(transaction.categoryId)
    ) {
      continue
    }

    spentByCategory.set(
      transaction.categoryId,
      (spentByCategory.get(transaction.categoryId) ?? 0) + transaction.amount,
    )
  }

  return [...spentByCategory.entries()]
    .map(([categoryId, spent]) => ({
      category: categories.find((category) => category.id === categoryId),
      spent,
    }))
    .filter((item): item is { category: Category; spent: Cents } => Boolean(item.category))
    .sort((a, b) => b.spent - a.spent)
}

function BudgetsTopBar({ onCreate }: { onCreate?: () => void }) {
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
        Presupuestos
      </h1>
      {onCreate && (
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60 active:scale-[0.98] motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Crear</span>
        </button>
      )}
    </header>
  )
}

export default function BudgetsPage() {
  const [isBudgetPanelOpen, setIsBudgetPanelOpen] = useState(false)
  const [editingBudget, setEditingBudget] = useState<BudgetWithProgress | null>(null)
  const [deletingBudget, setDeletingBudget] = useState<BudgetWithProgress | null>(null)
  const [expandedBudgetId, setExpandedBudgetId] = useState<string | null>(null)
  const [draftLimits, setDraftLimits] = useState<Record<string, Cents>>({})
  const [inlineErrorId, setInlineErrorId] = useState<string | null>(null)
  const currentDate = today()
  const currentMonthKey = currentDate.slice(0, 7)
  const [selectedMonth, setSelectedMonth] = useState(currentMonthKey)
  const previousCurrentMonth = useRef(currentMonthKey)
  const budgetsQuery = useBudgets()
  const transactionsQuery = useTransactions()
  const categoriesQuery = useCategories()
  const queryClient = useQueryClient()

  const [fCategory, setFCategory] = useState('')
  const [fLimit, setFLimit] = useState('')
  const [fPeriod, setFPeriod] = useState<BudgetPeriod>('monthly')
  const [limitValidationError, setLimitValidationError] = useState(false)

  useEffect(() => {
    const previous = previousCurrentMonth.current
    if (previous === currentMonthKey) return
    previousCurrentMonth.current = currentMonthKey
    setSelectedMonth((selected) => (selected === previous ? currentMonthKey : selected))
  }, [currentMonthKey])

  const createMut = useMutation({
    mutationFn: api.createBudget,
    onSuccess: invalidateBudgetQueries,
  })

  const updateMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<BudgetWithProgress> }) =>
      api.updateBudget(id, patch),
    onSuccess: invalidateBudgetQueries,
  })

  const inlineLimitMut = useMutation({
    mutationFn: ({ id, amount }: { id: string; amount: Cents }) => api.updateBudget(id, { amount }),
    onSuccess: async (_data, variables) => {
      await invalidateBudgetQueries()
      clearDraftLimit(variables.id)
    },
  })

  const deleteMut = useMutation({
    mutationFn: api.deleteBudget,
    onSuccess: invalidateBudgetQueries,
  })

  function invalidateBudgetQueries() {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.budgets }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
    ])
  }

  const openPanel = (prefillCategoryId = '') => {
    createMut.reset()
    setEditingBudget(null)
    setFCategory(prefillCategoryId)
    setFLimit('')
    setFPeriod('monthly')
    setLimitValidationError(false)
    setIsBudgetPanelOpen(true)
  }

  const openEditPanel = (budget: BudgetWithProgress) => {
    updateMut.reset()
    setEditingBudget(budget)
    setFCategory(budget.categoryId ?? '')
    setFLimit(centsToInput(budget.amount))
    setFPeriod(budget.period)
    setLimitValidationError(false)
    setIsBudgetPanelOpen(true)
  }

  const closePanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingBudget(null)
    setLimitValidationError(false)
    setIsBudgetPanelOpen(false)
  }

  const openDeletePanel = (budget: BudgetWithProgress) => {
    deleteMut.reset()
    setDeletingBudget(budget)
  }

  const closeDeletePanel = () => {
    deleteMut.reset()
    setDeletingBudget(null)
  }

  const clearDraftLimit = (budgetId: string) => {
    setDraftLimits((prev) => {
      if (!(budgetId in prev)) return prev
      const next = { ...prev }
      delete next[budgetId]
      return next
    })
  }

  const commitInlineLimit = (budget: BudgetWithProgress, nextAmount: Cents) => {
    if (nextAmount <= 0 || nextAmount === budget.amount || inlineLimitMut.isPending) return
    setInlineErrorId(null)
    inlineLimitMut.reset()
    inlineLimitMut.mutate(
      { id: budget.id, amount: nextAmount },
      {
        onError: () => {
          setInlineErrorId(budget.id)
        },
      },
    )
  }

  const handleSubmit = () => {
    const amount = toCents(fLimit)
    if (amount <= 0) {
      setLimitValidationError(true)
      return
    }
    setLimitValidationError(false)
    if (editingBudget) {
      updateMut.reset()
      updateMut.mutate(
        {
          id: editingBudget.id,
          patch: {
            categoryId: fCategory || null,
            amount,
            period: fPeriod,
          },
        },
        {
          onSuccess: () => {
            clearDraftLimit(editingBudget.id)
            closePanel()
          },
        },
      )
      return
    }
    createMut.reset()
    createMut.mutate(
      {
        categoryId: fCategory || null,
        amount,
        period: fPeriod,
        startDate: today(),
      },
      { onSuccess: closePanel },
    )
  }

  const isLoading =
    budgetsQuery.isLoading || transactionsQuery.isLoading || categoriesQuery.isLoading

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <BudgetsTopBar onCreate={() => openPanel()} />
        <div role="status" aria-live="polite" className="space-y-2.5">
          <p className="text-xs text-[var(--mut)]">Cargando…</p>
          <div className="h-28 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-20 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-20 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
        </div>
      </div>
    )
  }

  if (budgetsQuery.isError || transactionsQuery.isError || categoriesQuery.isError) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <BudgetsTopBar />
        <div className="space-y-3 rounded-[20px] bg-[var(--surf)] px-5 py-8 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar los presupuestos.
          </p>
          <button
            type="button"
            onClick={() => {
              if (budgetsQuery.isError) void budgetsQuery.refetch?.()
              if (transactionsQuery.isError) void transactionsQuery.refetch?.()
              if (categoriesQuery.isError) void categoriesQuery.refetch?.()
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ctrl)] px-5 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  const budgets = budgetsQuery.data ?? []
  const transactions = transactionsQuery.data ?? []
  const categories = categoriesQuery.data ?? []
  const budgetError = createMut.error
    ? 'No se pudo crear el presupuesto. Intenta de nuevo.'
    : updateMut.error
      ? 'No se pudo actualizar el presupuesto. Intenta de nuevo.'
      : limitValidationError
        ? 'Ingresa un límite mayor a cero.'
        : null
  const activeMutation = editingBudget ? updateMut : createMut

  const budgetPanel = (
    <MockActionPanel
      open={isBudgetPanelOpen}
      title={editingBudget ? 'Editar presupuesto' : 'Crear presupuesto'}
      description={
        editingBudget
          ? 'Actualiza el límite, categoría o periodo de este presupuesto.'
          : 'Define límite, categoría y periodo.'
      }
      submitLabel={editingBudget ? 'Guardar cambios' : 'Crear'}
      submitting={activeMutation.isPending}
      onClose={closePanel}
      onSubmit={handleSubmit}
    >
      <div className="space-y-1.5">
        <Label htmlFor="budget-category" className={FIELD_LABEL_CLASS}>
          Categoría
        </Label>
        <select
          id="budget-category"
          className={FIELD_SELECT_CLASS}
          value={fCategory}
          onChange={(e) => setFCategory(e.target.value)}
        >
          <option value="">General (sin categoría)</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="budget-limit" className={FIELD_LABEL_CLASS}>
            Límite
          </Label>
          <Input
            id="budget-limit"
            placeholder="$0.00"
            inputMode="decimal"
            className={FIELD_INPUT_CLASS}
            value={fLimit}
            aria-invalid={Boolean(budgetError)}
            aria-describedby={budgetError ? 'budget-limit-error' : undefined}
            onChange={(e) => {
              setFLimit(e.target.value)
              setLimitValidationError(false)
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="budget-period" className={FIELD_LABEL_CLASS}>
            Periodo
          </Label>
          <select
            id="budget-period"
            className={FIELD_SELECT_CLASS}
            value={fPeriod}
            onChange={(e) => setFPeriod(e.target.value as BudgetPeriod)}
          >
            <option value="monthly">Mensual</option>
            <option value="weekly">Semanal</option>
            <option value="yearly">Anual</option>
          </select>
        </div>
      </div>
      {budgetError && (
        <p id="budget-limit-error" role="alert" className={FORM_ALERT_CLASS}>
          {budgetError}
        </p>
      )}
    </MockActionPanel>
  )

  if (budgets.length === 0) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <BudgetsTopBar onCreate={() => openPanel()} />
        <EmptyState
          className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
          title="Sin presupuestos"
          description="Crea un presupuesto para trackear tu gasto por categoría."
          action={
            <Button
              size="lg"
              className="min-h-[44px] rounded-full px-6"
              onClick={() => openPanel()}
            >
              Crear presupuesto
            </Button>
          }
        />
        {budgetPanel}
      </div>
    )
  }

  const categoryMap = new Map(categories.map((category) => [category.id, category]))
  const deleteTargetCategory = deletingBudget?.categoryId
    ? categoryMap.get(deletingBudget.categoryId)
    : undefined
  const deletePanel = (
    <MockActionPanel
      open={deletingBudget !== null}
      title="Eliminar presupuesto"
      description="¿Eliminar este presupuesto? Esta acción no se puede deshacer."
      submitLabel="Eliminar presupuesto"
      submitVariant="destructive"
      submitting={deleteMut.isPending}
      onClose={closeDeletePanel}
      onSubmit={() => {
        if (!deletingBudget) return
        deleteMut.reset()
        deleteMut.mutate(deletingBudget.id, { onSuccess: closeDeletePanel })
      }}
    >
      {deletingBudget && (
        <div className="flex items-center gap-3 rounded-[16px] bg-[var(--bg)] p-3 text-xs">
          <CategoryAvatar
            name={deleteTargetCategory?.icon ?? 'HelpCircle'}
            color={deleteTargetCategory?.color ?? 'gray'}
            size="sm"
          />
          <div className="min-w-0">
            <p className="truncate font-semibold text-[var(--fg)]">
              {deleteTargetCategory?.name ?? 'General'} · {periodLabel[deletingBudget.period]}
            </p>
            <p className="mt-0.5 text-[var(--mut)]">Límite {formatMoney(deletingBudget.amount)}</p>
          </div>
        </div>
      )}
      {deleteMut.error && (
        <p role="alert" className={FORM_ALERT_CLASS}>
          No se pudo eliminar el presupuesto. Intenta de nuevo.
        </p>
      )}
    </MockActionPanel>
  )

  const isCurrentMonth = selectedMonth === currentMonthKey
  const selectedAsOf = isCurrentMonth ? currentDate : monthEnd(selectedMonth)
  const activeBudgets = deriveBudgetProgressForDate(budgets, transactions, selectedAsOf).filter(
    (budget) => getBudgetCycle(budget, selectedAsOf) !== null,
  )
  const applicableBudgets = selectApplicableBudgets(activeBudgets, selectedAsOf).sort((a, b) => {
    const aExceeded = a.progress > 1
    const bExceeded = b.progress > 1
    if (aExceeded !== bExceeded) return aExceeded ? -1 : 1
    return b.progress - a.progress
  })

  const effectiveBudgets = applicableBudgets.map((budget) => {
    const effectiveLimit = draftLimits[budget.id] ?? budget.amount
    const remaining = effectiveLimit - budget.spent
    const progress = effectiveLimit > 0 ? budget.spent / effectiveLimit : 0
    return {
      ...budget,
      effectiveLimit,
      effectiveRemaining: remaining,
      effectiveProgress: progress,
    }
  })

  const totalSpent = effectiveBudgets.reduce((sum, budget) => sum + budget.spent, 0)
  const totalLimit = effectiveBudgets.reduce((sum, budget) => sum + budget.effectiveLimit, 0)
  const totalRemaining = totalLimit - totalSpent
  const totalProgress = totalLimit > 0 ? totalSpent / totalLimit : 0
  const exceededBudgets = effectiveBudgets.filter((budget) => budget.effectiveProgress > 1)
  const nearLimitBudgets = effectiveBudgets.filter(
    (budget) => budget.effectiveProgress >= 0.8 && budget.effectiveProgress <= 1,
  )
  const criticalBudgets = [...exceededBudgets, ...nearLimitBudgets].slice(0, 3)

  const budgetedCategoryIds = new Set(
    applicableBudgets
      .map((budget) => budget.categoryId)
      .filter((categoryId): categoryId is string => Boolean(categoryId)),
  )
  const unbudgetedSpending = getUnbudgetedSpending(
    transactions,
    categories,
    budgetedCategoryIds,
    applicableBudgets.some((budget) => budget.categoryId === null),
    `${selectedMonth}-01`,
    selectedAsOf,
  )

  const [selectedYear, selectedMonthNum] = selectedMonth.split('-').map(Number)
  const daysInSelectedMonth = new Date(selectedYear, selectedMonthNum, 0).getDate()
  const todayDay = Number(currentDate.slice(8, 10))
  const remainingDaysInMonth = Math.max(1, daysInSelectedMonth - todayDay)
  const monthOnly = formatMonthOnly(selectedMonth)
  const monthlyBudgets = effectiveBudgets.filter((budget) => budget.period === 'monthly')
  const monthlyRemaining = monthlyBudgets.reduce(
    (sum, budget) => sum + budget.effectiveRemaining,
    0,
  )
  const perCycleDailyCents = effectiveBudgets.reduce((sum, budget) => {
    if (budget.period === 'monthly') {
      return sum + Math.round(budget.effectiveRemaining / remainingDaysInMonth)
    }
    const timing = getCycleTiming(budget, selectedAsOf, isCurrentMonth)
    const remainingCycleDays = Math.max(1, timing.totalDays - timing.elapsedDays)
    return sum + Math.round(budget.effectiveRemaining / remainingCycleDays)
  }, 0)

  const heroHeading =
    effectiveBudgets.length === 0
      ? `Sin presupuestos en ${monthOnly}`
      : totalRemaining >= 0
        ? isCurrentMonth
          ? `Te quedan para ${monthOnly}`
          : `Te quedaron en ${monthOnly}`
        : 'Te pasaste por'

  const heroSubtitle =
    effectiveBudgets.length === 0
      ? 'Cambia de mes o crea un presupuesto.'
      : totalRemaining >= 0
        ? isCurrentMonth
          ? monthlyBudgets.length === effectiveBudgets.length
            ? `${formatMoneyWhole(Math.round(totalRemaining / remainingDaysInMonth))} al día hasta fin de mes`
            : monthlyBudgets.length > 0 && monthlyRemaining >= 0
              ? `${formatMoneyWhole(Math.round(monthlyRemaining / remainingDaysInMonth))} al día en mensuales hasta fin de mes`
              : `${formatMoneyWhole(Math.max(0, perCycleDailyCents))} al día según tus periodos`
          : `Periodo cerrado · ${formatPercent(totalProgress)} usado`
        : 'Sube un límite o baja el ritmo'

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-6">
      <BudgetsTopBar onCreate={() => openPanel()} />

      {/* Hero + Month Selector */}
      <section className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-0.5 rounded-full bg-[var(--surf)] px-1 py-0.5">
            <button
              type="button"
              aria-label="Mes anterior"
              onClick={() => setSelectedMonth((month) => shiftMonth(month, -1))}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <time
              dateTime={`${selectedMonth}-01`}
              aria-live="polite"
              className="min-w-[116px] text-center text-[13px] font-semibold text-[var(--fg)]"
            >
              {formatMonthLabel(selectedMonth)}
            </time>
            <button
              type="button"
              aria-label="Mes siguiente"
              disabled={selectedMonth >= currentMonthKey}
              onClick={() => setSelectedMonth((month) => shiftMonth(month, 1))}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)] disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <span
            className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${
              effectiveBudgets.length === 0
                ? 'bg-[var(--ctrl)] text-[var(--mut)]'
                : totalRemaining < 0
                  ? 'bg-[var(--ros)] text-[var(--neg)]'
                  : 'bg-[var(--sal)] text-[var(--pos)]'
            }`}
          >
            {effectiveBudgets.length === 0
              ? 'Sin presupuestos'
              : totalRemaining < 0
                ? 'Excedido'
                : 'En control'}
          </span>
        </div>

        <div className="pt-2">
          <p className="text-[15px] text-[var(--mut)]">{heroHeading}</p>
          <p
            className={`mt-0.5 text-[44px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums sm:text-[52px] ${
              effectiveBudgets.length > 0 && totalRemaining < 0
                ? 'text-[var(--neg)]'
                : 'text-[var(--fg)]'
            }`}
          >
            {formatBudgetAmount(Math.abs(totalRemaining))}
          </p>
          <p className="mt-0.5 text-[14px] text-[var(--mut)]">{heroSubtitle}</p>
        </div>

        {effectiveBudgets.length > 0 && (
          <div className="pt-2">
            <div
              role="progressbar"
              aria-label="Uso total del presupuesto"
              aria-valuenow={Math.round(totalProgress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--track)]"
            >
              <div
                className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                style={{
                  width: `${Math.min(100, Math.max(0, totalProgress * 100))}%`,
                  backgroundColor: totalProgress > 1 ? 'var(--neg)' : 'var(--fg)',
                }}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-[var(--mut)] tabular-nums">
              <span>
                Gastado{' '}
                <strong className="font-semibold text-[var(--fg)]">
                  {formatMoney(totalSpent)}
                </strong>{' '}
                de{' '}
                <strong className="font-semibold text-[var(--fg)]">
                  {formatMoney(totalLimit)}
                </strong>
              </span>
              <span className={totalProgress > 1 ? 'font-semibold text-[var(--neg)]' : undefined}>
                {formatPercent(totalProgress)} usado
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Budget Cards */}
      <section aria-label="Presupuestos por categoría" className="space-y-2">
        {effectiveBudgets.length === 0 ? (
          <div className="rounded-[20px] bg-[var(--surf)] p-4 text-sm text-[var(--mut)]">
            Sin presupuestos activos en este periodo.
          </div>
        ) : (
          effectiveBudgets.map((budget) => {
            const category = budget.categoryId ? categoryMap.get(budget.categoryId) : undefined
            const name = category?.name ?? 'General'
            const tone = categoryPalette(category?.color ?? 'gray')
            const isExceeded = budget.effectiveRemaining < 0
            const { elapsedDays, totalDays, markerPct } = getCycleTiming(
              budget,
              selectedAsOf,
              isCurrentMonth,
            )
            const cycleFraction = totalDays > 0 ? elapsedDays / totalDays : 1
            const isAheadOfPace =
              !isExceeded &&
              (budget.effectiveProgress > cycleFraction || budget.effectiveProgress >= 0.8)
            const isExpanded = expandedBudgetId === budget.id
            const suggestedCents = computePaceSuggestion(
              budget.spent,
              elapsedDays,
              totalDays,
              budget.period,
            )
            const { minPesos, maxPesos, stepPesos } = getSliderBounds(
              budget.amount,
              budget.spent,
              suggestedCents,
            )
            const sliderPesos = Math.min(
              maxPesos,
              Math.max(minPesos, Math.round(budget.effectiveLimit / 100)),
            )
            const hasDraftChange =
              budget.id in draftLimits && draftLimits[budget.id] !== budget.amount

            const statusColor = isExceeded
              ? 'text-[var(--neg)]'
              : isAheadOfPace
                ? 'text-[var(--warn)]'
                : 'text-[var(--mut)]'

            const statusText = isExceeded
              ? `Te pasaste ${formatBudgetAmount(Math.abs(budget.effectiveRemaining))}`
              : `Quedan ${formatBudgetAmount(budget.effectiveRemaining)}`

            return (
              <div key={budget.id} className="overflow-hidden rounded-[20px] bg-[var(--surf)]">
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() =>
                    setExpandedBudgetId((current) => (current === budget.id ? null : budget.id))
                  }
                  className="flex min-h-[68px] w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[var(--ctrl)]/40"
                >
                  <CategoryAvatar
                    name={category?.icon ?? 'HelpCircle'}
                    color={category?.color ?? 'gray'}
                    size="md"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-semibold text-[var(--fg)]">{name}</span>
                        {budget.period !== 'monthly' && (
                          <span className="shrink-0 rounded-full bg-[var(--ctrl)] px-2 py-0.5 text-[11px] font-medium text-[var(--mut)]">
                            {periodLabel[budget.period]}
                          </span>
                        )}
                      </span>
                      <span
                        className={`shrink-0 text-[13px] font-medium tabular-nums ${statusColor}`}
                      >
                        {statusText}
                      </span>
                    </span>
                    <span
                      role="progressbar"
                      aria-label={`Uso del presupuesto de ${name}`}
                      aria-valuenow={Math.round(budget.effectiveProgress * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="relative mt-2.5 block h-[10px] rounded-[5px] bg-[var(--track)]"
                    >
                      <span
                        className="absolute inset-y-0 left-0 rounded-[5px] transition-[width] duration-300 motion-reduce:transition-none"
                        style={{
                          width: `${Math.min(100, Math.max(0, budget.effectiveProgress * 100))}%`,
                          backgroundColor: isExceeded ? 'var(--neg)' : tone.vivid,
                        }}
                      />
                      {markerPct !== null && (
                        <span
                          aria-hidden="true"
                          className="absolute -top-[3px] h-[16px] w-[2px] rounded-[1px] bg-[var(--fg)]"
                          style={{ left: `${markerPct}%` }}
                        />
                      )}
                    </span>
                  </span>
                </button>

                {isExpanded && (
                  <div className="budg-anim-rise space-y-2.5 px-4 pb-4 pt-1">
                    <div className="flex items-center justify-between text-xs text-[var(--mut)] tabular-nums">
                      <span>
                        Gastado {formatMoney(budget.spent)} · {periodLabel[budget.period]}
                      </span>
                      <span>{formatPercent(budget.effectiveProgress)}</span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[13px] text-[var(--mut)]">
                        {periodLimitLabel[budget.period]}
                      </span>
                      <button
                        type="button"
                        onClick={() => openEditPanel(budget)}
                        className="-mr-2 inline-flex min-h-[44px] min-w-[44px] items-center justify-end rounded-lg px-2 text-[22px] font-semibold tabular-nums text-[var(--fg)] underline-offset-4 hover:underline"
                        title="Editar límite exacto"
                      >
                        {formatBudgetAmount(budget.effectiveLimit)}
                      </button>
                    </div>

                    <input
                      type="range"
                      min={minPesos}
                      max={maxPesos}
                      step={stepPesos}
                      value={sliderPesos}
                      disabled={inlineLimitMut.isPending}
                      aria-label={`Límite de ${name}`}
                      onChange={(e) => {
                        const nextCents = Number(e.target.value) * 100
                        setInlineErrorId(null)
                        setDraftLimits((prev) => ({ ...prev, [budget.id]: nextCents }))
                      }}
                      onPointerUp={() => {
                        const target = draftLimits[budget.id]
                        if (target !== undefined) commitInlineLimit(budget, target)
                      }}
                      className="block h-11 w-full cursor-pointer touch-pan-y accent-[var(--fg)] disabled:opacity-50"
                    />

                    {hasDraftChange && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={inlineLimitMut.isPending}
                          onClick={() => commitInlineLimit(budget, draftLimits[budget.id])}
                          className="min-h-[44px] flex-1 rounded-full bg-[var(--fg)] px-4 text-[13px] font-semibold text-[var(--inv)] disabled:opacity-50"
                        >
                          {inlineLimitMut.isPending
                            ? 'Guardando…'
                            : `Guardar ${formatBudgetAmount(draftLimits[budget.id])}`}
                        </button>
                        <button
                          type="button"
                          disabled={inlineLimitMut.isPending}
                          onClick={() => clearDraftLimit(budget.id)}
                          className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-medium text-[var(--fg)]"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}

                    {suggestedCents > 0 && suggestedCents !== budget.effectiveLimit && (
                      <button
                        type="button"
                        disabled={inlineLimitMut.isPending}
                        onClick={() => {
                          setInlineErrorId(null)
                          setDraftLimits((prev) => ({ ...prev, [budget.id]: suggestedCents }))
                        }}
                        className="flex min-h-[48px] w-full items-center justify-center rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60 disabled:opacity-50"
                      >
                        Usar {formatMoneyWhole(suggestedCents)}, según tu ritmo
                      </button>
                    )}

                    {inlineErrorId === budget.id && (
                      <p role="alert" className="text-xs text-[var(--neg)]">
                        No se pudo actualizar el límite. Intenta de nuevo.
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        aria-label={`Editar presupuesto de ${name}`}
                        onClick={() => openEditPanel(budget)}
                        className="min-h-[44px] rounded-full px-3.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--ctrl)]"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        aria-label={`Eliminar presupuesto de ${name}`}
                        onClick={() => openDeletePanel(budget)}
                        className="min-h-[44px] rounded-full px-3.5 text-xs font-medium text-[var(--neg)] hover:bg-[var(--ros)]"
                      >
                        Eliminar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}

        {effectiveBudgets.length > 0 && (
          <p className="pt-1.5 text-center text-[13px] text-[var(--mut)]">
            La línea marca en qué punto del mes vas
          </p>
        )}
      </section>

      {/* Critical budgets alert & Unbudgeted spending */}
      {(criticalBudgets.length > 0 || unbudgetedSpending.length > 0) && (
        <div
          className={`grid gap-4 ${
            criticalBudgets.length > 0 && unbudgetedSpending.length > 0
              ? 'lg:grid-cols-2 lg:items-start'
              : ''
          }`}
        >
          {criticalBudgets.length > 0 && (
            <section className="rounded-[20px] bg-[var(--surf)] p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--fg)]">Atención</h2>
                  <p className="text-xs text-[var(--mut)]">
                    {exceededBudgets.length > 0
                      ? `${exceededBudgets.length} excedida${exceededBudgets.length === 1 ? '' : 's'}`
                      : null}
                    {exceededBudgets.length > 0 && nearLimitBudgets.length > 0 ? ' · ' : null}
                    {nearLimitBudgets.length > 0
                      ? `${nearLimitBudgets.length} cerca del límite`
                      : null}
                  </p>
                </div>
                <span className="rounded-full bg-[var(--ctrl)] px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[var(--fg)]">
                  {criticalBudgets.length}
                </span>
              </div>
              <div className="mt-3 space-y-2.5">
                {criticalBudgets.map((budget) => {
                  const category = budget.categoryId
                    ? categoryMap.get(budget.categoryId)
                    : undefined
                  const name = category?.name ?? 'General'
                  const isExceeded = budget.effectiveProgress > 1
                  return (
                    <div
                      key={budget.id}
                      className="flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <CategoryAvatar
                          name={category?.icon ?? 'HelpCircle'}
                          color={category?.color ?? 'gray'}
                          size="sm"
                        />
                        <span className="truncate font-medium text-[var(--fg)]">{name}</span>
                      </div>
                      <span
                        className={`shrink-0 font-semibold tabular-nums ${
                          isExceeded ? 'text-[var(--neg)]' : 'text-[var(--warn)]'
                        }`}
                      >
                        {formatPercent(budget.effectiveProgress)} · {formatMoney(budget.spent)}
                      </span>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* Unbudgeted spending */}
          {unbudgetedSpending.length > 0 && (
            <section className="rounded-[20px] bg-[var(--surf)] p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--fg)]">Sin presupuesto</h2>
                  <p className="text-xs text-[var(--mut)]">
                    Categorías con gasto en este periodo fuera de tus límites.
                  </p>
                </div>
                <span className="rounded-full bg-[var(--ctrl)] px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[var(--fg)]">
                  {unbudgetedSpending.length}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {unbudgetedSpending.map(({ category, spent }) => (
                  <div key={category.id} className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <CategoryAvatar name={category.icon} color={category.color} size="sm" />
                      <span className="truncate text-sm font-medium text-[var(--fg)]">
                        {category.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums text-[var(--fg)]">
                        {formatMoney(spent)}
                      </span>
                      <button
                        type="button"
                        onClick={() => openPanel(category.id)}
                        aria-label={`Crear presupuesto para ${category.name}`}
                        className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--ctrl)] px-3 text-xs font-medium text-[var(--fg)] hover:bg-[var(--line)]/60"
                      >
                        + Límite
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {budgetPanel}
      {deletePanel}
    </div>
  )
}
