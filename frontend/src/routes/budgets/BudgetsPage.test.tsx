import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Budget, Category, Transaction } from '@/types'
import { api } from '@/lib/api'
import BudgetsPage from './BudgetsPage'

const state = vi.hoisted(() => ({
  budgets: { data: [] as Budget[], isLoading: false, isError: false },
  categories: { data: [] as Category[], isLoading: false, isError: false },
  transactions: { data: [] as Transaction[], isLoading: false, isError: false },
  invalidate: vi.fn(),
  reset: vi.fn(),
  payloads: [] as unknown[],
}))

vi.mock('@/hooks/useQueries', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useQueries')>('@/hooks/useQueries')
  return {
    ...actual,
    useBudgets: () => state.budgets,
    useCategories: () => state.categories,
    useTransactions: () => state.transactions,
  }
})

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate }),
  useMutation: (options: {
    mutationFn?: (payload: never) => unknown
    onSuccess?: (data: unknown, payload: never) => unknown
  }) => {
    const [isPending, setIsPending] = useState(false)
    const [error, setError] = useState<Error | null>(null)
    const mutate = (
      payload: unknown,
      callbacks?: { onSuccess?: () => void; onError?: (err: Error) => void },
    ) => {
      state.payloads.push(payload)
      setIsPending(true)
      setError(null)
      void (async () => {
        try {
          const result = await options.mutationFn?.(payload as never)
          await options.onSuccess?.(result, payload as never)
          callbacks?.onSuccess?.()
        } catch (cause) {
          const err = cause instanceof Error ? cause : new Error(String(cause))
          setError(err)
          callbacks?.onError?.(err)
        } finally {
          setIsPending(false)
        }
      })()
    }
    return {
      isPending,
      error,
      mutate,
      reset: () => {
        state.reset()
        setIsPending(false)
        setError(null)
      },
    }
  },
}))

vi.mock('@/lib/api', () => ({
  api: { createBudget: vi.fn(), updateBudget: vi.fn(), deleteBudget: vi.fn() },
}))

const category = (id: string, name: string): Category => ({
  id,
  name,
  kind: 'expense',
  color: 'blue',
  icon: 'ShoppingCart',
  parentId: null,
  isSystem: true,
  order: 0,
})

const budget = (id: string, categoryId: string | null, amount: number): Budget => ({
  id,
  categoryId,
  amount,
  period: 'monthly',
  startDate: '2026-07-01',
})

const expense = (
  id: string,
  categoryId: string | null,
  amount: number,
  date = '2026-07-10',
): Transaction => ({
  id,
  accountId: 'account-1',
  type: 'expense',
  amount,
  categoryId,
  date,
  description: id,
  isReconciled: false,
  createdAt: date,
})

function renderPage() {
  return render(
    <MemoryRouter>
      <BudgetsPage />
    </MemoryRouter>,
  )
}

async function flushMutation() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('BudgetsPage', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 20, 12))
    state.budgets = { data: [], isLoading: false, isError: false }
    state.categories = { data: [], isLoading: false, isError: false }
    state.transactions = { data: [], isLoading: false, isError: false }
    state.invalidate.mockReset()
    state.reset.mockReset()
    state.payloads.length = 0
    vi.mocked(api.createBudget).mockReset()
    vi.mocked(api.updateBudget).mockReset()
    vi.mocked(api.deleteBudget).mockReset()
  })

  afterEach(() => vi.useRealTimers())

  it('keeps budget content hidden while any dependency loads', () => {
    state.categories.isLoading = true

    renderPage()

    expect(screen.getByRole('heading', { name: 'Presupuestos' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Crear' })).not.toBeInTheDocument()
    expect(screen.queryByText('Sin presupuestos')).not.toBeInTheDocument()
    expect(screen.queryByText('La línea marca en qué punto del mes vas')).not.toBeInTheDocument()
  })

  it.each(['budgets', 'categories', 'transactions'] as const)(
    'announces a %s query error without rendering false empty data and offers retry',
    (query) => {
      const refetch = vi.fn()
      Object.assign(state[query], { isError: true, refetch })

      renderPage()

      expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar los presupuestos')
      expect(screen.queryByText('Sin presupuestos')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
      expect(refetch).toHaveBeenCalledOnce()
    },
  )

  it('creates the first budget from its empty-state action', async () => {
    state.categories.data = [category('food', 'Comida')]
    renderPage()

    expect(screen.getByText('Sin presupuestos')).toBeInTheDocument()
    expect(
      screen.getByText('Crea un presupuesto para trackear tu gasto por categoría.'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Crear presupuesto' }))
    expect(screen.getByText('Define límite, categoría y periodo.')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Comida' })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('combobox', { name: 'Categoría' }), {
      target: { value: 'food' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Límite' }), {
      target: { value: '350' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)
    await flushMutation()

    expect(api.createBudget).toHaveBeenCalledWith({
      categoryId: 'food',
      amount: 35_000,
      period: 'monthly',
      startDate: '2026-07-20',
    })
  })

  it('prioritizes exceeded, near-limit, and healthy budgets and exposes unbudgeted spending', () => {
    state.categories.data = [
      category('food', 'Comida'),
      category('transport', 'Transporte'),
      category('fun', 'Diversión'),
      category('health', 'Salud'),
    ]
    state.budgets.data = [
      budget('healthy', 'fun', 100_000),
      budget('near', 'transport', 100_000),
      budget('over', 'food', 100_000),
    ]
    state.transactions.data = [
      expense('food-spend', 'food', 120_000),
      expense('transport-spend', 'transport', 80_000),
      expense('fun-spend', 'fun', 20_000),
      expense('health-spend', 'health', 30_000),
      expense('old-health', 'health', 990_000, '2026-06-30'),
    ]

    renderPage()

    expect(screen.getByText('Julio de 2026')).toBeInTheDocument()
    expect(screen.getByText('Te quedan para julio')).toBeInTheDocument()
    expect(screen.getByText('En control')).toBeInTheDocument()
    expect(screen.getByText('73% usado')).toBeInTheDocument()
    expect(screen.getByText('La línea marca en qué punto del mes vas')).toBeInTheDocument()
    expect(screen.getByText('Te pasaste $200')).toBeInTheDocument()
    expect(screen.getByText('Quedan $200')).toBeInTheDocument()
    expect(screen.getByText('Quedan $800')).toBeInTheDocument()
    expect(screen.getByText('Atención')).toBeInTheDocument()
    expect(screen.getByText('Sin presupuesto')).toBeInTheDocument()
    expect(screen.getByText('Salud')).toBeInTheDocument()
    expect(screen.getByText('$300.00')).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Uso total del presupuesto' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Uso del presupuesto de Comida' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mes siguiente' })).toBeDisabled()
  })

  it('expands a budget card inline, previews slider changes without API spam, and applies pace suggestion', async () => {
    state.categories.data = [category('super', 'Súper')]
    state.budgets.data = [budget('super-budget', 'super', 500_000)]
    state.transactions.data = [expense('super-1', 'super', 388_800, '2026-07-10')]

    renderPage()

    const rowButton = screen.getByRole('button', { name: /Súper/i })
    expect(rowButton).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(rowButton)
    expect(rowButton).toHaveAttribute('aria-expanded', 'true')

    const slider = screen.getByRole('slider', { name: 'Límite de Súper' })
    fireEvent.change(slider, { target: { value: '6000' } })
    expect(api.updateBudget).not.toHaveBeenCalled()

    // M2: releasing pointer on slider must NOT save without clicking Guardar
    fireEvent.pointerUp(slider)
    await flushMutation()
    expect(api.updateBudget).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar $6,000' }))
    await flushMutation()
    expect(api.updateBudget).toHaveBeenCalledWith('super-budget', { amount: 600_000 })

    // Clicking pace suggestion loads draft; touching/releasing slider still must NOT save (M2)
    const suggestionButton = screen.getByRole('button', { name: /Usar \$[\d,]+, según tu ritmo/ })
    fireEvent.click(suggestionButton)
    fireEvent.pointerUp(slider)
    await flushMutation()
    expect(api.updateBudget).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Guardar \$[\d,]+/ }))
    await flushMutation()
    expect(api.updateBudget).toHaveBeenCalledTimes(2)
  })

  it('surfaces inline error and preserves chosen draft for one-tap retry when slider update fails (B1-8)', async () => {
    vi.mocked(api.updateBudget).mockRejectedValueOnce(new Error('network'))
    state.categories.data = [category('super', 'Súper')]
    state.budgets.data = [budget('super-budget', 'super', 500_000)]

    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /Súper/i }))
    const slider = screen.getByRole('slider', { name: 'Límite de Súper' })
    fireEvent.change(slider, { target: { value: '6500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar $6,500' }))
    await flushMutation()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo actualizar el límite')
    // Draft stays intact so the user can retry without redoing the gesture
    expect(screen.getByRole('button', { name: 'Guardar $6,500' })).toBeInTheDocument()
  })

  it('hides pace suggestion on day 1 and avoids inflating daily pace with yearly budgets (B1-5, B1-6)', () => {
    vi.setSystemTime(new Date(2026, 6, 1, 12))
    state.categories.data = [category('rent', 'Renta'), category('travel', 'Viajes')]
    state.budgets.data = [
      budget('rent-budget', 'rent', 1_000_000),
      {
        id: 'travel-yearly',
        categoryId: 'travel',
        amount: 3_650_000,
        period: 'yearly',
        startDate: '2026-01-01',
      },
    ]
    state.transactions.data = [expense('rent-day1', 'rent', 500_000, '2026-07-01')]

    renderPage()

    // Monthly remaining is $5,000 across 30 remaining days -> ~$167/day, NOT inflated by $36,500 yearly limit
    expect(screen.getByText('$167 al día en mensuales hasta fin de mes')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Renta/i }))
    expect(
      screen.queryByRole('button', { name: /Usar \$[\d,]+, según tu ritmo/ }),
    ).not.toBeInTheDocument()
  })

  it('keeps slider min, max, and step fixed while dragging (B1-1)', () => {
    state.categories.data = [category('super', 'Súper'), category('coffee', 'Café')]
    state.budgets.data = [
      budget('super-budget', 'super', 500_000),
      budget('coffee-budget', 'coffee', 30_000),
    ]

    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /Súper/i }))
    const superSlider = screen.getByRole('slider', { name: 'Límite de Súper' })
    const initialMax = superSlider.getAttribute('max')
    expect(initialMax).toBe('8000')

    fireEvent.change(superSlider, { target: { value: '8000' } })
    expect(superSlider.getAttribute('max')).toBe('8000')

    fireEvent.click(screen.getByRole('button', { name: /Café/i }))
    const coffeeSlider = screen.getByRole('slider', { name: 'Límite de Café' })
    const initialMin = coffeeSlider.getAttribute('min')
    const initialStep = coffeeSlider.getAttribute('step')
    fireEvent.change(coffeeSlider, { target: { value: '700' } })
    expect(coffeeSlider.getAttribute('min')).toBe(initialMin)
    expect(coffeeSlider.getAttribute('step')).toBe(initialStep)
  })

  it('navigates past months, uses month-end snapshots, and cannot move into the future', () => {
    state.categories.data = [category('food', 'Comida')]
    state.budgets.data = [{ ...budget('food-budget', 'food', 10_000), startDate: '2026-01-01' }]
    state.transactions.data = [
      expense('june-expense', 'food', 6_000, '2026-06-30'),
      expense('july-expense', 'food', 2_000, '2026-07-05'),
      expense('future-july-expense', 'food', 9_000, '2026-07-21'),
    ]
    renderPage()

    const previous = screen.getByRole('button', { name: 'Mes anterior' })
    const next = screen.getByRole('button', { name: 'Mes siguiente' })
    expect(screen.getByText('Julio de 2026')).toBeInTheDocument()
    expect(screen.getByText('$20.00')).toBeInTheDocument()
    expect(next).toBeDisabled()

    fireEvent.click(previous)
    expect(screen.getByText('Junio de 2026')).toBeInTheDocument()
    expect(screen.getByText('$60.00')).toBeInTheDocument()
    expect(next).toBeEnabled()

    fireEvent.click(next)
    expect(screen.getByText('Julio de 2026')).toBeInTheDocument()
    expect(next).toBeDisabled()
  })

  it('scopes unbudgeted spending and active definitions to the selected month and prefills quick limit', () => {
    state.categories.data = [category('food', 'Comida'), category('health', 'Salud')]
    state.budgets.data = [budget('food-budget', 'food', 10_000)]
    state.transactions.data = [
      expense('june-health', 'health', 3_000, '2026-06-10'),
      expense('july-health', 'health', 4_000, '2026-07-10'),
      expense('future-health', 'health', 5_000, '2026-07-21'),
    ]
    renderPage()

    expect(screen.getByText('$40.00')).toBeInTheDocument()
    expect(screen.queryByText('$50.00')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Crear presupuesto para Salud' }))
    expect(screen.getByRole('combobox', { name: 'Categoría' })).toHaveValue('health')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))

    fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }))
    expect(screen.getByText('Sin presupuestos activos en este periodo.')).toBeInTheDocument()
    expect(screen.getByText('$30.00')).toBeInTheDocument()
    expect(screen.queryByText('$40.00')).not.toBeInTheDocument()
  })

  it('creates a categorized weekly budget with local date and invalidates dependent queries', async () => {
    state.categories.data = [category('food', 'Comida')]
    state.budgets.data = [budget('existing', 'food', 10_000)]
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Categoría' }), {
      target: { value: 'food' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Periodo' }), {
      target: { value: 'weekly' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Límite' }), {
      target: { value: '2500.50' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)
    await flushMutation()

    expect(state.payloads).toEqual([
      { categoryId: 'food', amount: 250_050, period: 'weekly', startDate: '2026-07-20' },
    ])
    expect(state.invalidate).toHaveBeenCalledTimes(2)
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['budgets'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
    expect(screen.queryByText('Define límite, categoría y periodo.')).not.toBeInTheDocument()
  })

  it('shows aggregate over-limit state for a general budget without unbudgeted categories', () => {
    state.budgets.data = [
      {
        id: 'general',
        categoryId: null,
        amount: 10_000,
        period: 'yearly',
        startDate: '2026-01-01',
      },
    ]
    state.transactions.data = [
      expense('uncategorized', null, 12_500),
      expense('categorized', 'food', 2_500),
    ]
    renderPage()

    expect(screen.getByText('Te pasaste por')).toBeInTheDocument()
    expect(screen.getByText('Sube un límite o baja el ritmo')).toBeInTheDocument()
    expect(screen.getByText('Excedido')).toBeInTheDocument()
    expect(screen.getByText('150% usado')).toBeInTheDocument()
    expect(screen.getAllByText('General')).not.toHaveLength(0)
    expect(screen.getByText('Anual')).toBeInTheDocument()
    expect(screen.queryByText('Sin presupuesto')).not.toBeInTheDocument()
  })

  it('uses calendar months while weekly and yearly periods stay anchored', () => {
    state.categories.data = [
      category('weekly', 'Semanal cat'),
      category('monthly', 'Mensual cat'),
      category('yearly', 'Anual cat'),
    ]
    state.budgets.data = [
      { ...budget('weekly-budget', 'weekly', 50_000), period: 'weekly', startDate: '2026-07-01' },
      { ...budget('monthly-budget', 'monthly', 50_000), startDate: '2026-06-25' },
      { ...budget('yearly-budget', 'yearly', 50_000), period: 'yearly', startDate: '2025-09-15' },
    ]
    state.transactions.data = [
      expense('weekly-before-cycle', 'weekly', 1_111, '2026-07-14'),
      expense('weekly-current', 'weekly', 2_222, '2026-07-15'),
      expense('monthly-before-start', 'monthly', 3_333, '2026-06-24'),
      expense('monthly-cycle-start', 'monthly', 1_111, '2026-06-25'),
      expense('monthly-current', 'monthly', 4_444, '2026-07-10'),
      expense('monthly-next-cycle', 'monthly', 7_777, '2026-07-25'),
      expense('yearly-before-start', 'yearly', 5_555, '2025-09-14'),
      expense('yearly-cycle-start', 'yearly', 2_222, '2025-09-15'),
      expense('yearly-later', 'yearly', 6_666, '2026-06-30'),
      expense('yearly-next-cycle', 'yearly', 8_888, '2026-09-15'),
    ]
    renderPage()

    expect(screen.getByText('$155.54')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Semanal cat/i }))
    expect(screen.getByText(/Gastado \$22\.22/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Mensual cat/i }))
    expect(screen.getByText(/Gastado \$44\.44/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Anual cat/i }))
    expect(screen.getByText(/Gastado \$88\.88/)).toBeInTheDocument()
  })

  it('shows expenses from before a monthly budget was created in the same month', () => {
    state.categories.data = [category('food', 'Comida')]
    state.budgets.data = [{ ...budget('food-budget', 'food', 10_000), startDate: '2026-07-20' }]
    state.transactions.data = [
      expense('earlier-expense', 'food', 4_000, '2026-07-05'),
      expense('today-expense', 'food', 2_000, '2026-07-20'),
    ]

    renderPage()

    expect(screen.getByText('$60.00')).toBeInTheDocument()
  })

  it('aggregates only the latest active global scope without future or overlapping budgets', () => {
    state.categories.data = [category('food', 'Comida'), category('rent', 'Renta')]
    state.budgets.data = [
      { ...budget('old-global', null, 10_000), startDate: '2026-07-01' },
      { ...budget('food-old', 'food', 5_000), startDate: '2026-07-01' },
      { ...budget('food-latest', 'food', 7_000), startDate: '2026-07-10' },
      { ...budget('latest-global', null, 20_000), startDate: '2026-07-15' },
      { ...budget('future-global', null, 90_000), startDate: '2026-07-21' },
      { ...budget('future-rent', 'rent', 80_000), startDate: '2026-07-21' },
    ]
    state.transactions.data = [
      expense('food-current', 'food', 4_000, '2026-07-20'),
      expense('rent-current', 'rent', 2_000, '2026-07-20'),
      expense('future-in-cycle', 'food', 10_000, '2026-07-21'),
    ]

    renderPage()

    expect(screen.getByText('$60.00')).toBeInTheDocument()
    expect(screen.getByText('$200.00')).toBeInTheDocument()
    expect(screen.getByText('30% usado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /General/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Comida/i })).not.toBeInTheDocument()
  })

  it('creates default monthly and general yearly budgets with valid payloads', async () => {
    state.budgets.data = [budget('existing', 'food', 10_000)]
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)
    expect(state.payloads).toHaveLength(0)
    const limit = screen.getByRole('textbox', { name: 'Límite' })
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un límite mayor a cero.')
    expect(limit).toHaveAttribute('aria-invalid', 'true')
    expect(limit).toHaveAccessibleDescription('Ingresa un límite mayor a cero.')
    fireEvent.change(limit, { target: { value: '100' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)
    await flushMutation()

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Límite' }), { target: { value: '1200' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Periodo' }), {
      target: { value: 'yearly' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)
    await flushMutation()

    expect(state.payloads).toEqual([
      { categoryId: null, amount: 10_000, period: 'monthly', startDate: '2026-07-20' },
      { categoryId: null, amount: 120_000, period: 'yearly', startDate: '2026-07-20' },
    ])
    expect(api.createBudget).toHaveBeenCalledTimes(2)
  })

  it('keeps budget panel open and announces API rejection without invalidating', async () => {
    vi.mocked(api.createBudget).mockRejectedValueOnce(new Error('offline'))
    state.budgets.data = [budget('existing', 'food', 10_000)]
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    const limit = screen.getByRole('textbox', { name: 'Límite' })
    fireEvent.change(limit, { target: { value: '300' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Crear' }).at(-1)!)
    await flushMutation()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo crear el presupuesto')
    expect(screen.getByRole('heading', { name: 'Crear presupuesto' })).toBeInTheDocument()
    expect(limit).toHaveValue('300')
    expect(limit).toHaveAttribute('aria-invalid', 'true')
    expect(limit).toHaveAccessibleDescription('No se pudo crear el presupuesto. Intenta de nuevo.')
    expect(state.invalidate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('edits a budget from its expanded card with prefilled values', async () => {
    state.categories.data = [category('food', 'Comida')]
    state.budgets.data = [budget('food-budget', 'food', 10_000)]
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /Comida/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Editar presupuesto de Comida' }))

    expect(screen.getByRole('heading', { name: 'Editar presupuesto' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Límite' })).toHaveValue('100.00')
    expect(screen.getByRole('combobox', { name: 'Categoría' })).toHaveValue('food')
    expect(screen.getByRole('combobox', { name: 'Periodo' })).toHaveValue('monthly')

    fireEvent.change(screen.getByRole('textbox', { name: 'Límite' }), {
      target: { value: '500' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Periodo' }), {
      target: { value: 'weekly' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateBudget).toHaveBeenCalledWith('food-budget', {
      categoryId: 'food',
      amount: 50_000,
      period: 'weekly',
    })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['budgets'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('keeps the edit panel open and announces API rejection without invalidating', async () => {
    vi.mocked(api.updateBudget).mockRejectedValueOnce(new Error('offline'))
    state.categories.data = [category('food', 'Comida')]
    state.budgets.data = [budget('food-budget', 'food', 10_000)]
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /Comida/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Editar presupuesto de Comida' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Límite' }), {
      target: { value: '250' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo actualizar el presupuesto')
    expect(screen.getByRole('heading', { name: 'Editar presupuesto' })).toBeInTheDocument()
    expect(state.invalidate).not.toHaveBeenCalled()
  })

  it('deletes a budget after explicit confirmation and cancels cleanly', async () => {
    state.categories.data = [category('food', 'Comida')]
    state.budgets.data = [budget('food-budget', 'food', 10_000)]
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /Comida/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar presupuesto de Comida' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(api.deleteBudget).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar presupuesto de Comida' }))
    expect(screen.getByRole('heading', { name: 'Eliminar presupuesto' })).toBeInTheDocument()
    expect(screen.getByText('Comida · Mensual')).toBeInTheDocument()
    expect(screen.getByText('Límite $100.00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar presupuesto' }))
    await flushMutation()

    expect(api.deleteBudget).toHaveBeenCalledWith('food-budget')
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['budgets'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })
})
