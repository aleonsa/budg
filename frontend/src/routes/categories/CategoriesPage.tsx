import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Plus } from 'lucide-react'
import { EmptyState } from '@/components/common/EmptyState'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { CategoryIconPicker } from '@/components/common/CategoryIconPicker'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label, Progress } from '@/components/ui'
import { api } from '@/lib/api'
import { deriveBudgetProgressForDate, getBudgetCycle } from '@/lib/budget-period'
import { categoryPalette } from '@/lib/colors'
import { capitalizeFirst, today } from '@/lib/date'
import { formatMoney, formatMoneyWhole } from '@/lib/format'
import { queryKeys } from '@/lib/query-keys'
import { useBudgets, useCategories, useRules, useTransactions } from '@/hooks/useQueries'
import { useToastStore } from '@/stores/toast'
import type {
  AccentColor,
  BudgetWithProgress,
  Category,
  CategoryKind,
  Cents,
  Rule,
  Transaction,
} from '@/types'
import {
  getFrequentMerchantSuggestions,
  matchRuleForQuery,
  normalizeRuleText,
} from './rule-matcher'

const COLOR_OPTIONS: AccentColor[] = [
  'blue',
  'green',
  'red',
  'purple',
  'yellow',
  'orange',
  'cyan',
  'pink',
  'gray',
]

const COLOR_LABELS: Record<AccentColor, string> = {
  blue: 'Azul',
  green: 'Verde',
  red: 'Rojo',
  purple: 'Morado',
  yellow: 'Amarillo',
  orange: 'Naranja',
  cyan: 'Cian',
  pink: 'Rosa',
  gray: 'Gris',
}

const FIELD_INPUT_CLASS =
  'h-11 rounded-[14px] border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:ring-[var(--fg)]/20'
const FIELD_SELECT_CLASS =
  'h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:opacity-50'
const FIELD_LABEL_CLASS = 'text-[13px] font-medium text-[var(--mut)]'
const FORM_ALERT_CLASS =
  'rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]'

function latestMonthKey(txs: Transaction[]): string {
  const currentDate = today()
  const activity = txs.filter((t) => t.type !== 'transfer' && t.date <= currentDate)
  if (activity.length === 0) return currentDate.slice(0, 7)
  return activity
    .reduce((latest, t) => (t.date > latest ? t.date : latest), activity[0].date)
    .slice(0, 7)
}

function formatRuleMeta(rule: Rule): string {
  const fieldLabel = rule.field === 'merchant' ? 'Comercio' : 'Desc.'
  const opLabel = rule.operator === 'startsWith' ? 'empieza con' : 'contiene'
  return `${fieldLabel} · ${opLabel} · P${rule.priority}`
}

function amountInMonth(
  txs: Transaction[],
  monthKey: string,
  categoryId: string,
  type: 'expense' | 'income',
): Cents {
  return txs
    .filter((t) => t.type === type && t.categoryId === categoryId && t.date.startsWith(monthKey))
    .reduce((s, t) => s + t.amount, 0)
}

function formatCategorySpend(cents: Cents): string {
  return Math.abs(cents) % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-')
  const d = new Date(Number(y), Number(m) - 1, 1)
  return capitalizeFirst(d.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }))
}

function capitalize(value: string): string {
  return capitalizeFirst(value.trim())
}

function CategoriesTopBar({ onCreateCategory }: { onCreateCategory?: () => void }) {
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
        Categorías y reglas
      </h1>
      {onCreateCategory && (
        <button
          type="button"
          onClick={onCreateCategory}
          aria-label="Crear categoría"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60 active:scale-[0.98] motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Categoría</span>
        </button>
      )}
    </header>
  )
}

export default function CategoriesPage() {
  const catQ = useCategories()
  const txQ = useTransactions()
  const budQ = useBudgets()
  const rulesQ = useRules()
  const queryClient = useQueryClient()
  const showToast = useToastStore((s) => s.show)

  // Live tester & inline expansion state
  const [testQuery, setTestQuery] = useState('')
  const [expandedCatId, setExpandedCatId] = useState<string | null>(null)
  const [quickWord, setQuickWord] = useState('')
  const [quickRuleError, setQuickRuleError] = useState<string | null>(null)

  // Category CRUD modal state
  const [isCategoryPanelOpen, setIsCategoryPanelOpen] = useState(false)
  const [editingCategory, setEditingCategory] = useState<Category | null>(null)
  const [deletingCategory, setDeletingCategory] = useState<Category | null>(null)
  const [fName, setFName] = useState('')
  const [fKind, setFKind] = useState<CategoryKind>('expense')
  const [fColor, setFColor] = useState<AccentColor>('blue')
  const [fIcon, setFIcon] = useState('Tag')
  const [formError, setFormError] = useState('')

  // Advanced rule modal & delete confirmation state
  const [isRulePanelOpen, setIsRulePanelOpen] = useState(false)
  const [deletingRule, setDeletingRule] = useState<Rule | null>(null)
  const [fRuleField, setFRuleField] = useState<Rule['field']>('merchant')
  const [fRuleOperator, setFRuleOperator] = useState<Rule['operator']>('contains')
  const [fRuleValue, setFRuleValue] = useState('')
  const [fRuleCategory, setFRuleCategory] = useState('')
  const [ruleFormError, setRuleFormError] = useState('')

  function invalidateCategoryQueries() {
    queryClient.invalidateQueries({ queryKey: queryKeys.categories })
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
  }

  function invalidateAfterCategoryDelete() {
    invalidateCategoryQueries()
    queryClient.invalidateQueries({ queryKey: queryKeys.rules })
    queryClient.invalidateQueries({ queryKey: queryKeys.budgets })
    queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
    queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases })
    queryClient.invalidateQueries({ queryKey: queryKeys.recurringTransactions })
  }

  function invalidateRuleQueries() {
    queryClient.invalidateQueries({ queryKey: queryKeys.rules })
  }

  const createCatMut = useMutation({
    mutationFn: api.createCategory,
    onSuccess: invalidateCategoryQueries,
  })
  const updateCatMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Category> }) =>
      api.updateCategory(id, patch),
    onSuccess: invalidateCategoryQueries,
  })
  const deleteCatMut = useMutation({
    mutationFn: (id: string) => api.deleteCategory(id),
    onSuccess: invalidateAfterCategoryDelete,
  })

  const createRuleMut = useMutation({
    mutationFn: api.createRule,
    onSuccess: invalidateRuleQueries,
  })
  const quickRuleMut = useMutation({
    mutationFn: api.createRule,
    onSuccess: () => {
      setQuickWord('')
      setQuickRuleError(null)
      invalidateRuleQueries()
    },
    onError: () => {
      setQuickRuleError('No se pudo agregar la regla. Intenta de nuevo.')
    },
  })
  const toggleRuleMut = useMutation({
    mutationFn: (id: string) => api.toggleRule(id),
    onSuccess: invalidateRuleQueries,
  })
  const deleteRuleMut = useMutation({
    mutationFn: (id: string) => api.deleteRule(id),
    onSuccess: invalidateRuleQueries,
  })

  const categories = useMemo(() => catQ.data ?? [], [catQ.data])
  const transactions = useMemo(() => txQ.data ?? [], [txQ.data])
  const budgets = useMemo(() => budQ.data ?? [], [budQ.data])
  const rules = useMemo(() => rulesQ.data ?? [], [rulesQ.data])

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories])
  const matchResult = useMemo(
    () => matchRuleForQuery(testQuery, rules, categories),
    [testQuery, rules, categories],
  )
  const merchantSuggestions = useMemo(
    () => getFrequentMerchantSuggestions(transactions, rules),
    [transactions, rules],
  )

  const openCreateCategoryPanel = () => {
    createCatMut.reset()
    setEditingCategory(null)
    setFName('')
    setFKind('expense')
    setFColor('blue')
    setFIcon('Tag')
    setFormError('')
    setIsCategoryPanelOpen(true)
  }

  const openEditCategoryPanel = (category: Category) => {
    updateCatMut.reset()
    setEditingCategory(category)
    setFName(category.name)
    setFKind(category.kind)
    setFColor(category.color)
    setFIcon(category.icon)
    setFormError('')
    setIsCategoryPanelOpen(true)
  }

  const closeCategoryPanel = () => {
    createCatMut.reset()
    updateCatMut.reset()
    setEditingCategory(null)
    setFormError('')
    setIsCategoryPanelOpen(false)
  }

  const openDeleteCategoryPanel = (category: Category) => {
    deleteCatMut.reset()
    setDeletingCategory(category)
  }

  const closeDeleteCategoryPanel = () => {
    deleteCatMut.reset()
    setDeletingCategory(null)
  }

  const openRulePanel = (preset?: {
    field?: Rule['field']
    value?: string
    categoryId?: string
  }) => {
    createRuleMut.reset()
    setFRuleField(preset?.field ?? 'merchant')
    setFRuleOperator('contains')
    setFRuleValue(preset?.value ?? '')
    setFRuleCategory(preset?.categoryId ?? '')
    setRuleFormError('')
    setIsRulePanelOpen(true)
  }

  const closeRulePanel = () => {
    createRuleMut.reset()
    setRuleFormError('')
    setIsRulePanelOpen(false)
  }

  const handleCategorySubmit = () => {
    if (!fName.trim()) {
      setFormError('Ingresa un nombre para la categoría.')
      return
    }
    if (editingCategory) {
      updateCatMut.reset()
      updateCatMut.mutate(
        {
          id: editingCategory.id,
          patch: { name: fName.trim(), color: fColor, icon: fIcon || 'Tag' },
        },
        { onSuccess: closeCategoryPanel },
      )
      return
    }
    createCatMut.reset()
    createCatMut.mutate(
      {
        name: fName.trim(),
        kind: fKind,
        color: fColor,
        icon: fIcon || 'Tag',
        parentId: null,
      },
      { onSuccess: closeCategoryPanel },
    )
  }

  const handleRuleSubmit = () => {
    if (!fRuleValue.trim() || !fRuleCategory) {
      setRuleFormError('Ingresa un valor y elige una categoría destino.')
      return
    }
    setRuleFormError('')
    createRuleMut.reset()
    createRuleMut.mutate(
      {
        field: fRuleField,
        operator: fRuleOperator,
        value: fRuleValue.trim(),
        categoryId: fRuleCategory,
        isActive: true,
      },
      { onSuccess: closeRulePanel },
    )
  }

  const handleQuickAddWord = (categoryId: string) => {
    const word = quickWord.trim()
    if (!word || quickRuleMut.isPending) return
    const normalizedWord = normalizeRuleText(word)
    const duplicate = rules.some(
      (r) => r.categoryId === categoryId && normalizeRuleText(r.value) === normalizedWord,
    )
    if (duplicate) {
      setQuickRuleError('Esa palabra ya existe en esta categoría.')
      return
    }
    setQuickRuleError(null)
    quickRuleMut.mutate({
      field: 'description',
      operator: 'contains',
      value: word,
      categoryId,
      isActive: true,
    })
  }

  const openDeleteRulePanel = (rule: Rule) => {
    deleteRuleMut.reset()
    setDeletingRule(rule)
  }

  const closeDeleteRulePanel = () => {
    if (deleteRuleMut.isPending) return
    deleteRuleMut.reset()
    setDeletingRule(null)
  }

  const confirmDeleteRule = () => {
    if (!deletingRule || deleteRuleMut.isPending) return
    const target = deletingRule
    deleteRuleMut.reset()
    deleteRuleMut.mutate(target.id, {
      onSuccess: () => {
        setDeletingRule(null)
        showToast(`Quitaste ${capitalize(target.value)}`)
      },
    })
  }

  const activeCategoryMutation = editingCategory ? updateCatMut : createCatMut

  const categoryPanel = (
    <MockActionPanel
      open={isCategoryPanelOpen}
      title={editingCategory ? 'Editar categoría' : 'Crear categoría'}
      description={
        editingCategory
          ? 'Actualiza el nombre, color o icono de esta categoría.'
          : 'Configura una categoría para gastos o ingresos.'
      }
      submitLabel={editingCategory ? 'Guardar cambios' : 'Crear'}
      submitting={activeCategoryMutation.isPending}
      onClose={closeCategoryPanel}
      onSubmit={handleCategorySubmit}
    >
      <div className="space-y-1.5">
        <Label htmlFor="category-name" className={FIELD_LABEL_CLASS}>
          Nombre
        </Label>
        <Input
          id="category-name"
          placeholder="Ej. Mascotas"
          className={FIELD_INPUT_CLASS}
          value={fName}
          aria-invalid={Boolean(formError)}
          aria-describedby={formError ? 'category-name-error' : undefined}
          onChange={(e) => {
            setFName(e.target.value)
            if (formError) setFormError('')
          }}
        />
        {formError && (
          <p id="category-name-error" role="alert" className={FORM_ALERT_CLASS}>
            {formError}
          </p>
        )}
        {activeCategoryMutation.isError && (
          <p role="alert" className={FORM_ALERT_CLASS}>
            {activeCategoryMutation.error instanceof Error
              ? activeCategoryMutation.error.message
              : editingCategory
                ? 'No se pudo actualizar la categoría.'
                : 'No se pudo crear la categoría.'}
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="category-kind" className={FIELD_LABEL_CLASS}>
            Tipo
          </Label>
          <select
            id="category-kind"
            className={FIELD_SELECT_CLASS}
            value={fKind}
            onChange={(e) => setFKind(e.target.value as CategoryKind)}
            disabled={Boolean(editingCategory)}
          >
            <option value="expense">Gasto</option>
            <option value="income">Ingreso</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="category-color" className={FIELD_LABEL_CLASS}>
            Color
          </Label>
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="h-9 w-9 shrink-0 rounded-full border border-[var(--line)]/60"
              style={{ backgroundColor: categoryPalette(fColor).vivid }}
            />
            <select
              id="category-color"
              className={FIELD_SELECT_CLASS}
              value={fColor}
              onChange={(e) => setFColor(e.target.value as AccentColor)}
            >
              {COLOR_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {COLOR_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="space-y-1.5">
        <p className={FIELD_LABEL_CLASS}>Icono</p>
        <CategoryIconPicker value={fIcon} color={fColor} onChange={setFIcon} />
      </div>
    </MockActionPanel>
  )

  const deleteCategoryPanel = (
    <MockActionPanel
      open={deletingCategory !== null}
      title="Eliminar categoría"
      description={`¿Eliminar “${deletingCategory?.name ?? ''}”? También se eliminarán sus reglas y presupuestos asociados. Esta acción no se puede deshacer.`}
      submitLabel="Eliminar categoría"
      submitVariant="destructive"
      submitting={deleteCatMut.isPending}
      onClose={closeDeleteCategoryPanel}
      onSubmit={() => {
        if (!deletingCategory) return
        deleteCatMut.reset()
        deleteCatMut.mutate(deletingCategory.id, { onSuccess: closeDeleteCategoryPanel })
      }}
    >
      {deleteCatMut.error && (
        <p role="alert" className={FORM_ALERT_CLASS}>
          {deleteCatMut.error instanceof Error
            ? deleteCatMut.error.message
            : 'No se pudo eliminar la categoría.'}
        </p>
      )}
    </MockActionPanel>
  )

  const deleteRulePanel = (
    <MockActionPanel
      open={deletingRule !== null}
      title="Eliminar regla"
      description={`¿Eliminar la regla “${deletingRule?.value ?? ''}”? Los movimientos ya registrados no cambiarán.`}
      submitLabel="Eliminar regla"
      submitVariant="destructive"
      submitting={deleteRuleMut.isPending}
      onClose={closeDeleteRulePanel}
      onSubmit={confirmDeleteRule}
    >
      {deleteRuleMut.error && (
        <p role="alert" className={FORM_ALERT_CLASS}>
          No se pudo eliminar la regla. Intenta de nuevo.
        </p>
      )}
    </MockActionPanel>
  )

  const rulePanel = (
    <MockActionPanel
      open={isRulePanelOpen}
      title="Crear regla"
      description="Automatiza la categorización por comercio o descripción."
      submitLabel="Crear"
      submitting={createRuleMut.isPending}
      onClose={closeRulePanel}
      onSubmit={handleRuleSubmit}
    >
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="rule-field" className={FIELD_LABEL_CLASS}>
            Campo
          </Label>
          <select
            id="rule-field"
            className={FIELD_SELECT_CLASS}
            value={fRuleField}
            onChange={(e) => setFRuleField(e.target.value as Rule['field'])}
          >
            <option value="merchant">Comercio</option>
            <option value="description">Descripción</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rule-operator" className={FIELD_LABEL_CLASS}>
            Operador
          </Label>
          <select
            id="rule-operator"
            className={FIELD_SELECT_CLASS}
            value={fRuleOperator}
            onChange={(e) => setFRuleOperator(e.target.value as Rule['operator'])}
          >
            <option value="contains">Contiene</option>
            <option value="startsWith">Empieza con</option>
          </select>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="rule-value" className={FIELD_LABEL_CLASS}>
          Valor
        </Label>
        <Input
          id="rule-value"
          placeholder="Ej. Uber"
          className={FIELD_INPUT_CLASS}
          value={fRuleValue}
          onChange={(e) => {
            setFRuleValue(e.target.value)
            if (ruleFormError) setRuleFormError('')
          }}
          aria-invalid={
            Boolean((ruleFormError && !fRuleValue.trim()) || createRuleMut.error) || undefined
          }
          aria-describedby={
            (ruleFormError && !fRuleValue.trim()) || createRuleMut.error
              ? 'rule-create-error'
              : undefined
          }
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="rule-category" className={FIELD_LABEL_CLASS}>
          Categoría destino
        </Label>
        <select
          id="rule-category"
          className={FIELD_SELECT_CLASS}
          value={fRuleCategory}
          aria-invalid={
            Boolean((ruleFormError && !fRuleCategory) || createRuleMut.error) || undefined
          }
          aria-describedby={
            (ruleFormError && !fRuleCategory) || createRuleMut.error
              ? 'rule-create-error'
              : undefined
          }
          onChange={(e) => {
            setFRuleCategory(e.target.value)
            if (ruleFormError) setRuleFormError('')
          }}
        >
          <option value="">Selecciona…</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      {(ruleFormError || createRuleMut.error) && (
        <p id="rule-create-error" role="alert" className={FORM_ALERT_CLASS}>
          {createRuleMut.error ? 'No se pudo crear la regla. Intenta de nuevo.' : ruleFormError}
        </p>
      )}
    </MockActionPanel>
  )

  const isLoading = catQ.isLoading || txQ.isLoading || budQ.isLoading || rulesQ.isLoading

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <CategoriesTopBar />
        <div role="status" aria-live="polite" className="space-y-2.5">
          <p className="text-xs text-[var(--mut)]">Cargando…</p>
          <div className="h-32 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-20 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-20 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
        </div>
      </div>
    )
  }

  if (catQ.isError) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <CategoriesTopBar />
        <div className="space-y-3 rounded-[20px] bg-[var(--surf)] px-5 py-8 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar las categorías y reglas.
          </p>
          <button
            type="button"
            onClick={() => {
              void catQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ctrl)] px-5 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  if (categories.length === 0) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <CategoriesTopBar onCreateCategory={openCreateCategoryPanel} />
        <EmptyState
          className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
          title="Sin categorías"
          description="No hay categorías configuradas todavía."
          action={
            <Button
              size="lg"
              className="min-h-[44px] rounded-full px-6"
              onClick={openCreateCategoryPanel}
            >
              Crear categoría
            </Button>
          }
        />
        {categoryPanel}
        {rulePanel}
      </div>
    )
  }

  const monthKey = latestMonthKey(transactions)
  const monthLabel = formatMonthLabel(monthKey)

  const expenseCats = categories
    .filter((c) => c.kind === 'expense')
    .sort((a, b) => a.order - b.order)
  const incomeCats = categories.filter((c) => c.kind === 'income').sort((a, b) => a.order - b.order)

  const rulesByCategory = new Map<string, Rule[]>()
  const orphanedRules: Rule[] = []
  for (const rule of rules) {
    if (!categoryMap.has(rule.categoryId)) {
      orphanedRules.push(rule)
      continue
    }
    const list = rulesByCategory.get(rule.categoryId) ?? []
    list.push(rule)
    rulesByCategory.set(rule.categoryId, list)
  }

  const asOf = today()
  const budgetByCat = new Map<string, BudgetWithProgress>()
  for (const budget of deriveBudgetProgressForDate(budgets, transactions, asOf)) {
    if (
      !budget.categoryId ||
      !categoryMap.has(budget.categoryId) ||
      getBudgetCycle(budget, asOf) === null
    ) {
      continue
    }
    const selected = budgetByCat.get(budget.categoryId)
    if (
      !selected ||
      budget.startDate > selected.startDate ||
      (budget.startDate === selected.startDate && budget.id > selected.id)
    ) {
      budgetByCat.set(budget.categoryId, budget)
    }
  }

  const renderCategoryCard = (cat: Category) => {
    const tone = categoryPalette(cat.color)
    const catRules = rulesByCategory.get(cat.id) ?? []
    const spent = amountInMonth(transactions, monthKey, cat.id, cat.kind)
    const budget = cat.kind === 'expense' ? budgetByCat.get(cat.id) : undefined
    const overBudget = (budget?.progress ?? 0) > 1
    const isExpanded = expandedCatId === cat.id
    const rulesSubtitle =
      catRules.length === 0
        ? 'Sin reglas'
        : `${catRules.length} ${catRules.length === 1 ? 'regla' : 'reglas'}`

    return (
      <div key={cat.id} className="overflow-hidden rounded-[20px] bg-[var(--surf)]">
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => {
            setExpandedCatId((curr) => (curr === cat.id ? null : cat.id))
            setQuickWord('')
            setQuickRuleError(null)
          }}
          className="flex min-h-[64px] w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--ctrl)]/35"
        >
          <CategoryAvatar name={cat.icon} color={cat.color} size="md" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate font-semibold text-[var(--fg)]">{cat.name}</span>
              {cat.isSystem && (
                <span className="shrink-0 rounded-full bg-[var(--ctrl)] px-2 py-0.5 text-[10px] font-medium text-[var(--mut)]">
                  Sistema
                </span>
              )}
            </span>
            <span className="block text-xs text-[var(--mut)]">{rulesSubtitle}</span>
            {budget && (
              <span className="mt-1.5 flex items-center gap-2">
                <Progress
                  value={budget.progress}
                  variant={overBudget ? 'warning' : 'default'}
                  accent={overBudget ? undefined : cat.color}
                  aria-label={`Uso del presupuesto de ${cat.name}`}
                  className="h-1 flex-1"
                />
                <span className="shrink-0 text-[11px] tabular-nums text-[var(--mut)]">
                  {formatMoney(budget.spent)} / {formatMoney(budget.amount)}
                </span>
              </span>
            )}
          </span>
          <span className="shrink-0 text-right">
            {spent > 0 ? (
              <span className="font-semibold tabular-nums text-[var(--fg)]">
                {formatCategorySpend(spent)}
              </span>
            ) : (
              <span className="text-xs text-[var(--mut)]">Sin movimiento</span>
            )}
          </span>
        </button>

        {isExpanded && (
          <div className="budg-anim-rise space-y-3 px-4 pb-4 pt-1">
            <div>
              <p className="mb-2 text-[13px] text-[var(--mut)]">Va aquí si dice</p>
              {catRules.length === 0 ? (
                <p className="text-xs text-[var(--mut)]">
                  Todavía no hay palabras para esta categoría.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {catRules.map((rule) => (
                    <span
                      key={rule.id}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full pl-4 pr-0.5 text-[13px] font-semibold ${
                        rule.isActive ? '' : 'border border-dashed border-[var(--line)]'
                      }`}
                      style={
                        rule.isActive
                          ? { backgroundColor: tone.soft, color: tone.ink }
                          : { backgroundColor: 'var(--ctrl)', color: 'var(--mut)' }
                      }
                    >
                      <button
                        type="button"
                        aria-label={
                          rule.isActive
                            ? `Desactivar regla ${rule.value}`
                            : `Activar regla ${rule.value}`
                        }
                        onClick={() => {
                          toggleRuleMut.reset()
                          toggleRuleMut.mutate(rule.id)
                        }}
                        className="inline-flex min-h-[44px] items-center gap-1.5 pr-1"
                        title={`${rule.isActive ? 'Pausar regla' : 'Activar regla'} (${formatRuleMeta(rule)})`}
                      >
                        <span>{capitalize(rule.value)}</span>
                        <span className="rounded-full bg-[var(--well)] px-2 py-0.5 text-[10px] font-medium">
                          {formatRuleMeta(rule)}
                        </span>
                        {!rule.isActive && <span className="text-[11px] font-normal">(pausa)</span>}
                      </button>
                      <button
                        type="button"
                        aria-label={`Quitar ${rule.value}`}
                        disabled={deleteRuleMut.isPending}
                        onClick={() => openDeleteRulePanel(rule)}
                        className="grid h-11 w-11 place-items-center rounded-full hover:bg-[var(--well)] disabled:opacity-50"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Quick inline word input */}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                handleQuickAddWord(cat.id)
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                aria-label="Palabra nueva"
                placeholder="Agregar palabra"
                value={quickWord}
                onChange={(e) => {
                  setQuickWord(e.target.value)
                  if (quickRuleError) setQuickRuleError(null)
                }}
                className="h-12 min-w-0 flex-1 rounded-full border-0 bg-[var(--ctrl)] px-[18px] text-[16px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
              />
              <button
                type="submit"
                aria-label="Agregar"
                disabled={quickRuleMut.isPending || !quickWord.trim()}
                className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[var(--fg)] text-[var(--inv)] transition-transform active:scale-95 disabled:opacity-45 motion-reduce:transition-none"
              >
                <Plus className="h-5 w-5" strokeWidth={2.4} aria-hidden="true" />
              </button>
            </form>

            {quickRuleError && (
              <p role="alert" className="text-xs text-[var(--neg)]">
                {quickRuleError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)]/40 pt-2">
              <button
                type="button"
                onClick={() => openRulePanel({ categoryId: cat.id })}
                className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
              >
                Regla avanzada
              </button>
              {!cat.isSystem && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Editar ${cat.name}`}
                    onClick={() => openEditCategoryPanel(cat)}
                    className="min-h-[44px] rounded-full px-3.5 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--ctrl)]"
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    aria-label={`Eliminar ${cat.name}`}
                    onClick={() => openDeleteCategoryPanel(cat)}
                    className="min-h-[44px] rounded-full px-3.5 text-xs font-semibold text-[var(--neg)] hover:bg-[var(--ros)]"
                  >
                    Eliminar
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-6">
      <CategoriesTopBar onCreateCategory={openCreateCategoryPanel} />

      {/* Live Rule Tester ("Prueba una compra") */}
      {rulesQ.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[var(--surf)] px-4 py-4">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar las reglas. Aún puedes ver y editar tus categorías.
          </p>
          <button
            type="button"
            onClick={() => {
              void rulesQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      ) : (
        <section className="rounded-[20px] bg-[var(--piz)] p-4 text-[var(--pizi)]">
          <p className="font-semibold">Prueba una compra</p>
          <input
            type="text"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            aria-label="Comercio de prueba"
            placeholder="Ej. Uber Eats"
            className="my-2.5 h-12 w-full rounded-[14px] border-0 bg-[var(--surf)] px-3.5 text-[16px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
          />
          <p className="text-sm">
            {!testQuery.trim()
              ? 'Escribe un comercio y te digo dónde cae.'
              : matchResult.status === 'match'
                ? `Va en ${matchResult.category.name}${matchResult.kind === 'income' ? ' (ingreso)' : ''} porque dice “${matchResult.rule.value}”.`
                : matchResult.status === 'ambiguous'
                  ? 'Hay más de una regla empatada. Se queda sin categoría hasta ajustar prioridad o texto.'
                  : 'Ninguna regla aplica. Se queda sin categoría.'}
          </p>
        </section>
      )}

      {(txQ.isError || budQ.isError) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[var(--surf)] px-4 py-3">
          <p role="alert" className="text-xs font-medium text-[var(--neg)]">
            No se pudieron cargar los montos del mes o presupuestos.
          </p>
          <button
            type="button"
            onClick={() => {
              if (txQ.isError) void txQ.refetch?.()
              if (budQ.isError) void budQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      )}

      {toggleRuleMut.error && (
        <p role="alert" className="text-xs text-[var(--neg)]">
          No se pudo actualizar la regla. Intenta de nuevo.
        </p>
      )}

      {/* Expense Categories + Inline Rules */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--mut)]">
            Gasto · {expenseCats.length}
          </h2>
          <span className="text-xs text-[var(--mut)]">{monthLabel}</span>
        </div>
        <div className="space-y-2">{expenseCats.map(renderCategoryCard)}</div>
      </section>

      {/* Income Categories + Inline Rules */}
      {incomeCats.length > 0 && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-[var(--mut)]">
            Ingreso · {incomeCats.length}
          </h2>
          <div className="space-y-2">{incomeCats.map(renderCategoryCard)}</div>
        </section>
      )}

      {/* Frequent Merchants Suggestions */}
      {merchantSuggestions.length > 0 && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-[var(--mut)]">
            Sugerencias · comercios frecuentes
          </h2>
          <div className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-4 py-1">
            {merchantSuggestions.map((item) => (
              <div
                key={item.merchant}
                className="flex min-h-[54px] items-center justify-between gap-3"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-semibold text-[var(--fg)]">
                    {item.merchant}
                  </span>
                  <span className="shrink-0 rounded-full bg-[var(--ctrl)] px-2 py-0.5 text-xs font-medium tabular-nums text-[var(--mut)]">
                    {item.count}x
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => openRulePanel({ field: 'merchant', value: item.merchant })}
                  className="min-h-[44px] shrink-0 rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
                >
                  Crear regla
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Orphaned Rules (when destination category was deleted) */}
      {orphanedRules.length > 0 && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-[var(--mut)]">
            Reglas sin categoría
          </h2>
          <div className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-4 py-1">
            {orphanedRules.map((rule) => (
              <div key={rule.id} className="flex min-h-[54px] items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="block truncate text-sm font-medium text-[var(--fg)]">
                    «{rule.value}»
                  </span>
                  <span className="block text-[11px] text-[var(--mut)]">
                    {formatRuleMeta(rule)}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={rule.isActive ? 'Desactivar regla' : 'Activar regla'}
                    onClick={() => {
                      toggleRuleMut.reset()
                      toggleRuleMut.mutate(rule.id)
                    }}
                    className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-3 text-xs font-semibold text-[var(--fg)]"
                  >
                    {rule.isActive ? 'Activa' : 'Inactiva'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Quitar ${rule.value}`}
                    onClick={() => openDeleteRulePanel(rule)}
                    className="min-h-[44px] rounded-full px-3 text-xs font-semibold text-[var(--neg)] hover:bg-[var(--ros)]"
                  >
                    Eliminar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {categoryPanel}
      {deleteCategoryPanel}
      {rulePanel}
      {deleteRulePanel}
    </div>
  )
}
