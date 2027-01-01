import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBudgets, useCategories, useRules, useTransactions } from '@/hooks/useQueries'
import { api } from '@/lib/api'
import type { Budget, Category, Rule, Transaction } from '@/types'
import RulesPage from './RulesPage'

vi.mock('@/hooks/useQueries', () => ({
  useBudgets: vi.fn(),
  useCategories: vi.fn(),
  useRules: vi.fn(),
  useTransactions: vi.fn(),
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
    id: 'transport',
    name: 'Transporte',
    kind: 'expense',
    color: 'blue',
    icon: 'Car',
    parentId: null,
    isSystem: false,
    order: 1,
  },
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
]

const rules: Rule[] = [
  {
    id: 'uber-rule',
    field: 'merchant',
    operator: 'contains',
    value: 'UBER',
    categoryId: 'transport',
    isActive: true,
    priority: 1,
  },
  {
    id: 'coffee-rule',
    field: 'description',
    operator: 'startsWith',
    value: 'Café',
    categoryId: 'food',
    isActive: false,
    priority: 2,
  },
]

function transaction(
  id: string,
  overrides: Partial<Transaction> & Pick<Transaction, 'type'>,
): Transaction {
  return {
    id,
    accountId: 'checking',
    amount: 1000,
    categoryId: null,
    date: '2026-07-20',
    description: '',
    isReconciled: true,
    createdAt: '2026-07-20',
    ...overrides,
  }
}

const transactions: Transaction[] = [
  transaction('uber-1', { type: 'expense', merchant: 'Uber', description: 'Viaje' }),
  transaction('coffee-1', { type: 'expense', merchant: 'Café Uno', description: 'Latte' }),
  transaction('coffee-2', { type: 'expense', merchant: 'Café Uno', description: 'Latte' }),
  transaction('coffee-3', { type: 'expense', merchant: 'Café Uno', description: 'Latte' }),
]

function setQueries({
  transactionData = transactions,
  categoryData = categories,
  ruleData = rules,
  budgetData = [] as Budget[],
}: {
  transactionData?: Transaction[]
  categoryData?: Category[]
  ruleData?: Rule[]
  budgetData?: Budget[]
} = {}) {
  vi.mocked(useTransactions).mockReturnValue({
    data: transactionData,
    isLoading: false,
  } as ReturnType<typeof useTransactions>)
  vi.mocked(useCategories).mockReturnValue({ data: categoryData, isLoading: false } as ReturnType<
    typeof useCategories
  >)
  vi.mocked(useRules).mockReturnValue({ data: ruleData, isLoading: false } as ReturnType<
    typeof useRules
  >)
  vi.mocked(useBudgets).mockReturnValue({ data: budgetData, isLoading: false } as ReturnType<
    typeof useBudgets
  >)
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RulesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return queryClient
}

describe('RulesPage (unified route)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setQueries()
    vi.mocked(api.createRule).mockResolvedValue(rules[0])
    vi.mocked(api.toggleRule).mockResolvedValue(undefined)
    vi.mocked(api.deleteRule).mockResolvedValue(undefined)
  })

  it('renders the unified Categorías y reglas view with merchant suggestions and creates an advanced rule', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    expect(screen.getByRole('heading', { name: 'Categorías y reglas' })).toBeInTheDocument()
    expect(screen.getByText('Café Uno')).toBeInTheDocument()
    expect(screen.getByText('3x')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Crear regla' }))
    const dialog = screen.getByRole('dialog', { name: 'Crear regla' })
    expect(within(dialog).getByRole('textbox', { name: 'Valor' })).toHaveValue('Café Uno')
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Operador' }),
      'startsWith',
    )
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Categoría destino' }),
      'food',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))

    await waitFor(() => expect(api.createRule).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createRule).mock.calls[0][0]).toEqual({
      field: 'merchant',
      operator: 'startsWith',
      value: 'Café Uno',
      categoryId: 'food',
      isActive: true,
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rules'] })
  })

  it('keeps orphaned rules actionable when their destination category is missing', async () => {
    const user = userEvent.setup()
    setQueries({
      categoryData: [categories[1]],
      transactionData: [],
      ruleData: [rules[0]],
    })
    renderPage()

    expect(screen.getByText('«UBER»')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Desactivar regla' }))
    await waitFor(() => expect(api.toggleRule).toHaveBeenCalledWith('uber-rule'))
  })

  it('announces rules query failure with retry while keeping categories visible and editable (B4-13)', async () => {
    const user = userEvent.setup()
    const refetch = vi.fn()
    vi.mocked(useRules).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as unknown as ReturnType<typeof useRules>)
    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar las reglas. Aún puedes ver y editar tus categorías.',
    )
    expect(screen.getByText('Transporte')).toBeInTheDocument()
    expect(screen.getByText('Comida')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it('shows loading state while rules are pending', () => {
    vi.mocked(useRules).mockReturnValue({
      data: undefined,
      isLoading: true,
    } as ReturnType<typeof useRules>)
    renderPage()

    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.queryByText('Prueba una compra')).not.toBeInTheDocument()
  })

  it('requires value and category, trims value, and supports description + startsWith', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Transporte/i }))
    await user.click(screen.getByRole('button', { name: 'Regla avanzada' }))
    const dialog = screen.getByRole('dialog', { name: 'Crear regla' })

    // Blank value does not submit and announces validation error
    await user.type(within(dialog).getByRole('textbox', { name: 'Valor' }), '   ')
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))
    expect(api.createRule).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Ingresa un valor y elige una categoría destino.',
    )

    // Missing category does not submit
    await user.clear(within(dialog).getByRole('textbox', { name: 'Valor' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Valor' }), '  Nómina  ')
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Categoría destino' }),
      '',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))
    expect(api.createRule).not.toHaveBeenCalled()

    // Complete with description + startsWith -> trimmed payload
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Campo' }), 'description')
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Operador' }),
      'startsWith',
    )
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Categoría destino' }),
      'transport',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))

    await waitFor(() => expect(api.createRule).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createRule).mock.calls[0][0]).toEqual({
      field: 'description',
      operator: 'startsWith',
      value: 'Nómina',
      categoryId: 'transport',
      isActive: true,
    })
  })

  it('keeps rejected rule creation open, invalidates only on retry, and surfaces toggle failure/retry', async () => {
    const user = userEvent.setup()
    vi.mocked(api.createRule)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(rules[0])
    vi.mocked(api.toggleRule)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined)
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    // Create rule fails -> stays open, no invalidation -> retry succeeds
    await user.click(screen.getByRole('button', { name: 'Crear regla' }))
    const dialog = screen.getByRole('dialog', { name: 'Crear regla' })
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Categoría destino' }),
      'food',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No se pudo crear la regla')
    expect(invalidate).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Crear' }))
    await waitFor(() => expect(api.createRule).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rules'] }))

    // Toggle rule fails -> alert shown -> retry clears alert and succeeds
    await user.click(screen.getByRole('button', { name: /Transporte/i }))
    const toggleBtn = screen.getByRole('button', { name: 'Desactivar regla UBER' })
    await user.click(toggleBtn)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo actualizar la regla')

    await user.click(toggleBtn)
    await waitFor(() => expect(api.toggleRule).toHaveBeenCalledTimes(2))
  })
})
