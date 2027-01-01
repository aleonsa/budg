import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBudgets, useCategories, useRules, useTransactions } from '@/hooks/useQueries'
import { api } from '@/lib/api'
import type { Budget, Category, Rule, Transaction } from '@/types'
import CategoriesPage from './CategoriesPage'

vi.mock('@/hooks/useQueries', () => ({
  useBudgets: vi.fn(),
  useCategories: vi.fn(),
  useTransactions: vi.fn(),
  useRules: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  api: {
    createCategory: vi.fn(),
    updateCategory: vi.fn(),
    deleteCategory: vi.fn(),
    createRule: vi.fn(),
    toggleRule: vi.fn(),
    deleteRule: vi.fn(),
  },
}))

const categories: Category[] = [
  {
    id: 'food',
    name: 'Comida',
    kind: 'expense',
    color: 'orange',
    icon: 'Utensils',
    parentId: null,
    isSystem: false,
    order: 2,
  },
  {
    id: 'rent',
    name: 'Renta',
    kind: 'expense',
    color: 'blue',
    icon: 'House',
    parentId: null,
    isSystem: true,
    order: 1,
  },
  {
    id: 'salary',
    name: 'Sueldo',
    kind: 'income',
    color: 'green',
    icon: 'Wallet',
    parentId: null,
    isSystem: false,
    order: 3,
  },
]

const rules: Rule[] = [
  {
    id: 'rule-uber-eats',
    field: 'description',
    operator: 'contains',
    value: 'uber eats',
    categoryId: 'food',
    isActive: true,
    priority: 1,
  },
  {
    id: 'rule-rent',
    field: 'description',
    operator: 'startsWith',
    value: 'Depa',
    categoryId: 'rent',
    isActive: true,
    priority: 2,
  },
]

const transactions: Transaction[] = [
  {
    id: 'rent-july',
    accountId: 'checking',
    type: 'expense',
    amount: 12000,
    categoryId: 'rent',
    date: '2026-07-02',
    description: 'Renta julio',
    isReconciled: true,
    createdAt: '2026-07-02',
  },
  {
    id: 'food-july',
    accountId: 'checking',
    type: 'expense',
    amount: 6000,
    categoryId: 'food',
    date: '2026-07-20',
    description: 'Supermercado',
    merchant: 'Chedraui',
    isReconciled: true,
    createdAt: '2026-07-20',
  },
  {
    id: 'salary-july',
    accountId: 'checking',
    type: 'income',
    amount: 100000,
    categoryId: 'salary',
    date: '2026-07-15',
    description: 'Nómina',
    isReconciled: true,
    createdAt: '2026-07-15',
  },
  {
    id: 'food-june',
    accountId: 'checking',
    type: 'expense',
    amount: 99000,
    categoryId: 'food',
    date: '2026-06-30',
    description: 'Mes anterior',
    isReconciled: true,
    createdAt: '2026-06-30',
  },
]

const budgets: Budget[] = [
  {
    id: 'rent-budget',
    categoryId: 'rent',
    amount: 10000,
    period: 'monthly',
    startDate: '2026-01-01',
  },
]

function setQueries({
  categoryData = categories,
  transactionData = transactions,
  budgetData = budgets,
  ruleData = rules,
  loading = false,
}: {
  categoryData?: Category[]
  transactionData?: Transaction[]
  budgetData?: Budget[]
  ruleData?: Rule[]
  loading?: boolean
} = {}) {
  vi.mocked(useCategories).mockReturnValue({ data: categoryData, isLoading: loading } as ReturnType<
    typeof useCategories
  >)
  vi.mocked(useTransactions).mockReturnValue({
    data: transactionData,
    isLoading: loading,
  } as ReturnType<typeof useTransactions>)
  vi.mocked(useBudgets).mockReturnValue({ data: budgetData, isLoading: loading } as ReturnType<
    typeof useBudgets
  >)
  vi.mocked(useRules).mockReturnValue({ data: ruleData, isLoading: loading } as ReturnType<
    typeof useRules
  >)
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CategoriesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return queryClient
}

describe('CategoriesPage (unified Categorías y reglas)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 20, 12))
    setQueries()
    vi.mocked(api.createCategory).mockResolvedValue(categories[0])
    vi.mocked(api.updateCategory).mockResolvedValue()
    vi.mocked(api.deleteCategory).mockResolvedValue()
    vi.mocked(api.createRule).mockResolvedValue(rules[0])
    vi.mocked(api.toggleRule).mockResolvedValue()
    vi.mocked(api.deleteRule).mockResolvedValue()
  })

  afterEach(() => vi.useRealTimers())

  it('shows loading while any required dataset is loading', () => {
    setQueries({ loading: true })
    renderPage()

    expect(screen.getByRole('heading', { name: 'Categorías y reglas' })).toBeInTheDocument()
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.queryByText('Sin categorías')).not.toBeInTheDocument()
  })

  it('shows an accessible failure instead of an empty state when a query fails', () => {
    vi.mocked(useCategories).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('categories unavailable'),
    } as ReturnType<typeof useCategories>)
    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar las categorías y reglas.',
    )
  })

  it('evaluates active rules live in the Prueba una compra tester', async () => {
    const user = userEvent.setup()
    renderPage()

    const input = screen.getByRole('textbox', { name: 'Comercio de prueba' })
    expect(screen.getByText('Escribe un comercio y te digo dónde cae.')).toBeInTheDocument()

    await user.type(input, 'Pedido Uber Eats')
    expect(screen.getByText('Va en Comida porque dice “uber eats”.')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, 'Depa 402')
    expect(screen.getByText('Va en Renta porque dice “Depa”.')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, 'Tienda desconocida')
    expect(screen.getByText('Ninguna regla aplica. Se queda sin categoría.')).toBeInTheDocument()
  })

  it('expands a category inline to add, toggle, and delete rule chips', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: /Comida/i }))
    expect(screen.getByText('Va aquí si dice')).toBeInTheDocument()

    // Quick add word
    await user.type(screen.getByRole('textbox', { name: 'Palabra nueva' }), 'tacos')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await waitFor(() => expect(api.createRule).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createRule).mock.calls[0][0]).toEqual({
      field: 'description',
      operator: 'contains',
      value: 'tacos',
      categoryId: 'food',
      isActive: true,
    })

    // Toggle existing rule
    await user.click(screen.getByRole('button', { name: 'Desactivar regla uber eats' }))
    await waitFor(() => expect(api.toggleRule).toHaveBeenCalledWith('rule-uber-eats'))

    // Delete existing rule chip requires explicit confirmation (B4-3)
    await user.click(screen.getByRole('button', { name: 'Quitar uber eats' }))
    expect(api.deleteRule).not.toHaveBeenCalled()
    const deleteRuleDialog = screen.getByRole('dialog', { name: 'Eliminar regla' })
    await user.click(within(deleteRuleDialog).getByRole('button', { name: 'Cancelar' }))
    expect(api.deleteRule).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Quitar uber eats' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Eliminar regla' })).getByRole('button', {
        name: 'Eliminar regla',
      }),
    )
    await waitFor(() => expect(api.deleteRule).toHaveBeenCalledWith('rule-uber-eats'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rules'] })
  })

  it('uses evaluateRules precedence (priority, ambiguity, startsWith, kind) in the live tester (B4-2)', async () => {
    const user = userEvent.setup()
    const transport: Category = {
      id: 'transport',
      name: 'Transporte',
      kind: 'expense',
      color: 'blue',
      icon: 'Car',
      parentId: null,
      isSystem: false,
      order: 4,
    }
    setQueries({
      categoryData: [...categories, transport],
      ruleData: [
        {
          id: 'r-uber-p1',
          field: 'description',
          operator: 'contains',
          value: 'uber',
          categoryId: 'transport',
          isActive: true,
          priority: 1,
        },
        {
          id: 'r-uber-eats-p2',
          field: 'description',
          operator: 'contains',
          value: 'uber eats',
          categoryId: 'food',
          isActive: true,
          priority: 2,
        },
        {
          id: 'r-tie-a',
          field: 'description',
          operator: 'contains',
          value: 'cafe',
          categoryId: 'food',
          isActive: true,
          priority: 1,
        },
        {
          id: 'r-tie-b',
          field: 'description',
          operator: 'contains',
          value: 'ruta',
          categoryId: 'transport',
          isActive: true,
          priority: 1,
        },
        {
          id: 'r-inc',
          field: 'description',
          operator: 'contains',
          value: 'nomina',
          categoryId: 'salary',
          isActive: true,
          priority: 1,
        },
      ],
    })
    renderPage()

    const input = screen.getByRole('textbox', { name: 'Comercio de prueba' })
    // Priority 1 ('uber' -> Transporte) beats priority 2 ('uber eats' -> Comida)
    await user.type(input, 'uber eats')
    expect(screen.getByText(/Va en Transporte porque dice “uber”\./)).toBeInTheDocument()

    // Tie on priority + length + operator across categories -> ambiguous
    await user.clear(input)
    await user.type(input, 'cafe ruta')
    expect(screen.getByText(/empatada/i)).toBeInTheDocument()

    // Income rule clearly labeled as ingreso
    await user.clear(input)
    await user.type(input, 'pago nomina')
    expect(screen.getByText(/Va en Sueldo \(ingreso\) porque dice “nomina”\./)).toBeInTheDocument()
  })

  it('rejects duplicate quick words inside a category without calling createRule (B4-12)', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Comida/i }))
    await user.type(screen.getByRole('textbox', { name: 'Palabra nueva' }), 'Uber Eats')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))

    expect(api.createRule).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Esa palabra ya existe en esta categoría.')
  })

  it('invalidates cascaded rules, budgets, transactions, MSI, and recurring queries when deleting a category (B4-4)', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: /Comida/i }))
    await user.click(screen.getByRole('button', { name: 'Eliminar Comida' }))
    const deleteDialog = screen.getByRole('dialog', { name: 'Eliminar categoría' })
    expect(deleteDialog).toHaveTextContent(/reglas y presupuestos/i)
    await user.click(within(deleteDialog).getByRole('button', { name: 'Eliminar categoría' }))

    await waitFor(() => expect(api.deleteCategory).toHaveBeenCalledWith('food'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['categories'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rules'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['budgets'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['msi'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recurring-transactions'] })
  })

  it('shows an async category create failure, retains the form, and does not invalidate queries', async () => {
    const user = userEvent.setup()
    let rejectCreate!: (error: Error) => void
    vi.mocked(api.createCategory).mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectCreate = reject
        }),
    )
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Crear categoría' }))
    const dialog = screen.getByRole('dialog', { name: 'Crear categoría' })
    const nameInput = within(dialog).getByRole('textbox', { name: 'Nombre' })
    await user.type(nameInput, 'Mascotas')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Tipo' }), 'income')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Color' }), 'purple')
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))

    expect(within(dialog).getByRole('button', { name: 'Guardando…' })).toBeDisabled()
    rejectCreate(new Error('No se pudo crear la categoría.'))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'No se pudo crear la categoría.',
    )
    expect(nameInput).toHaveValue('Mascotas')
    expect(within(dialog).getByRole('combobox', { name: 'Tipo' })).toHaveValue('income')
    expect(within(dialog).getByRole('combobox', { name: 'Color' })).toHaveValue('purple')
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('selects the most recent active category budget, ignores future budgets, and applies a new monthly budget to earlier month expenses', () => {
    setQueries({
      budgetData: [
        {
          id: 'older-monthly',
          categoryId: 'food',
          amount: 10000,
          period: 'monthly',
          startDate: '2026-01-01',
        },
        {
          id: 'newer-weekly',
          categoryId: 'food',
          amount: 5000,
          period: 'weekly',
          startDate: '2026-07-15',
        },
        {
          id: 'future-budget',
          categoryId: 'food',
          amount: 100,
          period: 'weekly',
          startDate: '2026-07-21',
        },
        {
          id: 'new-monthly-rent',
          categoryId: 'rent',
          amount: 10000,
          period: 'monthly',
          startDate: '2026-07-20',
        },
      ],
    })
    renderPage()

    expect(
      screen.getByText(
        (_, element) =>
          element?.children.length === 0 && element?.textContent === '$60.00 / $50.00',
        { selector: 'span' },
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        (_, element) =>
          element?.children.length === 0 && element?.textContent === '$120.00 / $100.00',
        { selector: 'span' },
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/\$1\.00/)).not.toBeInTheDocument()
  })

  it('ignores later transfers when selecting displayed month and uses local Auckland month without activity', () => {
    setQueries({
      transactionData: [
        ...transactions,
        {
          id: 'august-transfer',
          accountId: 'checking',
          type: 'transfer',
          amount: 50000,
          categoryId: null,
          date: '2026-08-01',
          description: 'Transferencia futura',
          transferToAccountId: 'savings',
          isReconciled: true,
          createdAt: '2026-08-01',
        },
      ],
    })
    renderPage()
    expect(screen.getByText(/julio de 2026/i)).toBeInTheDocument()
    cleanup()

    try {
      vi.stubEnv('TZ', 'Pacific/Auckland')
      vi.setSystemTime(new Date('2026-07-31T12:30:00Z'))
      setQueries({ transactionData: [], budgetData: [] })
      renderPage()
      expect(screen.getByText(/agosto de 2026/i)).toBeInTheDocument()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('opens the create panel from the empty state and creates a category', async () => {
    const user = userEvent.setup()
    setQueries({ categoryData: [], transactionData: [], budgetData: [], ruleData: [] })
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    expect(screen.getByText('Sin categorías')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Crear categoría' })[0])
    await user.type(screen.getByPlaceholderText('Ej. Mascotas'), 'Mascotas')
    await user.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)

    await waitFor(() => expect(api.createCategory).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createCategory).mock.calls[0][0]).toEqual({
      name: 'Mascotas',
      kind: 'expense',
      color: 'blue',
      icon: 'Tag',
      parentId: null,
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['categories'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('groups expense and income categories with monthly spending and budget progress', () => {
    renderPage()

    expect(screen.getByRole('heading', { name: 'Gasto · 2' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Ingreso · 1' })).toBeInTheDocument()
    expect(screen.getByText(/julio de 2026/i)).toBeInTheDocument()
    expect(screen.getByText('Sistema')).toBeInTheDocument()
    expect(screen.getByText('$120')).toBeInTheDocument()
    expect(
      screen.getByText(
        (_, element) =>
          element?.children.length === 0 && element?.textContent === '$120.00 / $100.00',
        { selector: 'span' },
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('$60')).toBeInTheDocument()
    expect(screen.getByText('$1,000')).toBeInTheDocument()
    expect(screen.queryByText('$990')).not.toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Uso del presupuesto de Renta' }),
    ).toBeInTheDocument()
  })

  it('creates a category with selected type, color, and icon picker', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Crear categoría' }))
    await user.type(screen.getByPlaceholderText('Ej. Mascotas'), '  Bonos  ')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo' }), 'income')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Color' }), 'purple')
    await user.click(screen.getByRole('button', { name: 'Icono' }))
    await user.click(screen.getByRole('option', { name: 'Bonos (Award)' }))
    await user.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)

    await waitFor(() => expect(api.createCategory).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createCategory).mock.calls[0][0]).toEqual({
      name: 'Bonos',
      kind: 'income',
      color: 'purple',
      icon: 'Award',
      parentId: null,
    })
  })

  it('edits and deletes non-system categories while protecting system categories', async () => {
    const user = userEvent.setup()
    renderPage()

    // System category Renta has no edit/delete buttons
    await user.click(screen.getByRole('button', { name: /Renta/i }))
    expect(screen.queryByRole('button', { name: 'Editar Renta' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Eliminar Renta' })).not.toBeInTheDocument()

    // Non-system category Comida can be edited and deleted
    await user.click(screen.getByRole('button', { name: /Comida/i }))
    await user.click(screen.getByRole('button', { name: 'Editar Comida' }))
    const editDialog = screen.getByRole('dialog', { name: 'Editar categoría' })
    expect(within(editDialog).getByRole('combobox', { name: 'Tipo' })).toBeDisabled()
    await user.clear(within(editDialog).getByRole('textbox', { name: 'Nombre' }))
    await user.type(within(editDialog).getByRole('textbox', { name: 'Nombre' }), 'Alimentos')
    await user.click(within(editDialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() =>
      expect(api.updateCategory).toHaveBeenCalledWith('food', {
        name: 'Alimentos',
        color: 'orange',
        icon: 'Utensils',
      }),
    )

    await user.click(screen.getByRole('button', { name: 'Eliminar Comida' }))
    const deleteDialog = screen.getByRole('dialog', { name: 'Eliminar categoría' })
    await user.click(within(deleteDialog).getByRole('button', { name: 'Eliminar categoría' }))
    await waitFor(() => expect(api.deleteCategory).toHaveBeenCalledWith('food'))
  })

  it('rejects a blank category name without calling the API', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Crear categoría' }))
    const dialog = screen.getByRole('dialog', { name: 'Crear categoría' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), '   ')
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))

    expect(api.createCategory).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Ingresa un nombre para la categoría.',
    )
  })

  it('shows field, operator, and priority on rule chips, ignores future MSI in latestMonthKey, and renders rule delete error only once (B4-5, 68)', async () => {
    const user = userEvent.setup()
    vi.mocked(api.deleteRule).mockRejectedValueOnce(new Error('offline'))
    setQueries({
      transactionData: [
        ...transactions,
        {
          id: 'future-msi',
          accountId: 'checking',
          type: 'expense',
          amount: 50_000,
          categoryId: 'food',
          date: '2027-02-15',
          description: 'MSI futuro',
          msiPurchaseId: 'msi-1',
          isReconciled: false,
          createdAt: '2026-07-20',
        },
      ],
    })
    renderPage()

    // Future MSI in 2027 must not push latestMonthKey into 2027
    expect(screen.getByText(/julio de 2026/i)).toBeInTheDocument()

    // B4-5: chip exposes field, operator, and priority
    await user.click(screen.getByRole('button', { name: /Renta/i }))
    expect(screen.getByText('Desc. · empieza con · P2')).toBeInTheDocument()

    // Failed rule delete shows alert only once (inside dialog, not duplicated behind)
    await user.click(screen.getByRole('button', { name: 'Quitar Depa' }))
    const dialog = screen.getByRole('dialog', { name: 'Eliminar regla' })
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar regla' }))
    await waitFor(() => {
      expect(screen.getAllByRole('alert')).toHaveLength(1)
    })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('No se pudo eliminar la regla')
  })

  it('keeps categories and rule tester usable when secondary transactions or budgets queries fail and hides create action while loading (B1)', async () => {
    const user = userEvent.setup()
    const refetchTx = vi.fn()
    vi.mocked(useTransactions).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: refetchTx,
    } as unknown as ReturnType<typeof useTransactions>)
    renderPage()

    expect(screen.getByText('Comida')).toBeInTheDocument()
    expect(screen.getByLabelText('Comercio de prueba')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar los montos del mes o presupuestos.',
    )
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetchTx).toHaveBeenCalledOnce()
    cleanup()

    setQueries({ loading: true })
    renderPage()
    expect(screen.queryByRole('button', { name: 'Crear categoría' })).not.toBeInTheDocument()
  })
})
