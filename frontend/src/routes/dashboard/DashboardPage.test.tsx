import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccentColor, Account, Budget, Category, Transaction } from '@/types'
import { useQuickActionStore } from '@/stores/quickAction'
import DashboardPage from './DashboardPage'

const state = vi.hoisted(() => ({
  accounts: { data: [] as Account[], isLoading: false, isError: false },
  transactions: { data: [] as Transaction[], isLoading: false, isError: false },
  budgets: { data: [] as Budget[], isLoading: false, isError: false },
  categories: { data: [] as Category[], isLoading: false, isError: false },
}))

vi.mock('@/hooks/useQueries', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useQueries')>('@/hooks/useQueries')
  return {
    ...actual,
    useAccounts: () => state.accounts,
    useTransactions: () => state.transactions,
    useBudgets: () => state.budgets,
    useCategories: () => state.categories,
  }
})

const makeCategory = (
  id: string,
  name: string,
  kind: Category['kind'] = 'expense',
  color: AccentColor = 'orange',
): Category => ({
  id,
  name,
  kind,
  color,
  icon: kind === 'expense' ? 'Utensils' : 'Briefcase',
  parentId: null,
  isSystem: true,
  order: 0,
})

const makeAccount = (id: string, name: string): Account => ({
  id,
  name,
  type: 'debit',
  institution: 'BBVA',
  last4: '4021',
  currency: 'MXN',
  balance: 2_000_000,
  isActive: true,
})

const makeTx = (
  id: string,
  type: Transaction['type'],
  amount: number,
  categoryId: string | null,
  date: string,
  description = id,
): Transaction => ({
  id,
  accountId: 'acc-1',
  type,
  amount,
  categoryId,
  date,
  description,
  isReconciled: true,
  createdAt: date,
})

function renderPage(initialView?: 'days' | 'categories' | 'calendar') {
  return render(
    <MemoryRouter>
      <DashboardPage initialView={initialView} />
    </MemoryRouter>,
  )
}

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 6, 20, 12)) // 2026-07-20
    state.accounts = { data: [makeAccount('acc-1', 'Débito')], isLoading: false, isError: false }
    state.transactions = { data: [], isLoading: false, isError: false }
    state.budgets = { data: [], isLoading: false, isError: false }
    state.categories = { data: [], isLoading: false, isError: false }
    useQuickActionStore.getState().closeQuickAction()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows loading state while any query is pending', () => {
    state.budgets.isLoading = true
    renderPage()

    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Habla con budg' })).toBeInTheDocument()
  })

  it('shows alert error state when a query fails', () => {
    state.transactions.isError = true
    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo cargar el inicio.')
  })

  it('defaults to Por día, hides pace line without budgets, and shows empty day receipt', () => {
    renderPage()

    expect(screen.getByRole('tab', { name: 'Por día' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Por categoría' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    expect(screen.getByLabelText('$0.00')).toBeInTheDocument()
    expect(screen.queryByText(/ritmo/i)).not.toBeInTheDocument()
    expect(screen.getByText('Este día no registraste movimientos.')).toBeInTheDocument()
    expect(screen.getByText('Gasto del día')).toBeInTheDocument()
  })

  it('renders pace line with budget, interactive day scrubber, category chips, and receipt excluding income from daily expense total', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    const transport = makeCategory('cat-trans', 'Transporte', 'expense', 'blue')
    const salary = makeCategory('cat-sal', 'Nómina', 'income', 'green')
    state.categories.data = [food, transport, salary]
    state.budgets.data = [
      {
        id: 'bud-global',
        categoryId: null,
        amount: 2_000_000, // $20,000 monthly
        period: 'monthly',
        startDate: '2026-07-01',
      },
      {
        id: 'bud-food',
        categoryId: 'cat-food',
        amount: 100_000, // $1,000 monthly
        period: 'monthly',
        startDate: '2026-07-01',
      },
    ]
    state.transactions.data = [
      makeTx('tx-1', 'expense', 30_000, 'cat-food', '2026-07-10', 'Tacos'),
      makeTx('tx-2', 'expense', 20_000, 'cat-trans', '2026-07-20', 'Uber'),
      makeTx('tx-3', 'income', 1_500_000, 'cat-sal', '2026-07-20', 'Nómina'),
    ]

    renderPage()

    // Cumulative spend up to July 20 = $500.00 ($300 + $200); income excluded
    expect(screen.getByLabelText('$500.00')).toBeInTheDocument()
    expect(screen.getByText(/Vas bien:/)).toBeInTheDocument()
    expect(screen.getByText(/por debajo de tu ritmo/)).toBeInTheDocument()

    // Day 20 receipt shows Uber ($200) and Nómina (+$15,000), Gasto del día = $200.00
    expect(screen.getByText('Uber')).toBeInTheDocument()
    expect(screen.getByText('+$15,000.00')).toBeInTheDocument()
    expect(screen.getByText('2 movimientos')).toBeInTheDocument()
    expect(screen.getByText('Gasto del día').parentElement).toHaveTextContent('$200.00')

    // Scrub range to day 10 -> hero drops to $300.00 and shows Tacos
    const range = screen.getByRole('slider', { name: 'Día del mes' })
    fireEvent.change(range, { target: { value: '10' } })
    expect(screen.getByLabelText('$300.00')).toBeInTheDocument()
    expect(screen.getByText('Tacos')).toBeInTheDocument()
    expect(screen.getByText('1 movimiento')).toBeInTheDocument()

    // Filter by Comida chip -> shows category budget remaining ($700 de $1,000)
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    expect(screen.getByText(/Te quedan/)).toBeInTheDocument()
    expect(screen.getByText(/\$700 de \$1,000/)).toBeInTheDocument()
  })

  it('switches months by tapping the title and governs both Por día and Por categoría', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.transactions.data = [
      makeTx('tx-june', 'expense', 45_000, 'cat-food', '2026-06-15', 'Cena junio'),
      makeTx('tx-july', 'expense', 12_000, 'cat-food', '2026-07-18', 'Café julio'),
    ]

    renderPage()
    expect(screen.getByLabelText('$120.00')).toBeInTheDocument()

    // Tap title to open month selector and go to June
    await user.click(screen.getByRole('button', { name: /Gastado en julio/i }))
    await user.click(screen.getByRole('button', { name: 'Mes anterior' }))

    expect(screen.getByRole('button', { name: /Gastado en junio/i })).toBeInTheDocument()
    expect(screen.getByLabelText('$450.00')).toBeInTheDocument()

    // Switch to Por categoría -> still shows June's $450.00
    await user.click(screen.getByRole('tab', { name: 'Por categoría' }))
    expect(screen.getByLabelText('$450.00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Comida/ })).toHaveTextContent('$450')

    // Return to current month via Hoy button
    await user.click(screen.getByRole('button', { name: 'Hoy' }))
    expect(screen.getByLabelText('$120.00')).toBeInTheDocument()
  })

  it('handles 0, 1, and 10 categories cleanly in Por categoría and expands/collapses detail with budget and top 3', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

    // 0 categories
    const { unmount } = renderPage('categories')
    expect(screen.getByText(/Sin gastos en julio/i)).toBeInTheDocument()
    unmount()

    // 1 category with budget & 4 transactions -> expands showing top 3 and budget bar
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.budgets.data = [
      {
        id: 'b-1',
        categoryId: 'cat-food',
        amount: 50_000, // $500
        period: 'monthly',
        startDate: '2026-07-01',
      },
    ]
    state.transactions.data = [
      makeTx('tx-1', 'expense', 30_000, 'cat-food', '2026-07-05', 'Sushi'),
      makeTx('tx-2', 'expense', 25_000, 'cat-food', '2026-07-08', 'Pizza'),
      makeTx('tx-3', 'expense', 10_000, 'cat-food', '2026-07-10', 'Tacos'),
      makeTx('tx-4', 'expense', 5_000, 'cat-food', '2026-07-12', 'Café'),
    ]

    const oneCat = renderPage('categories')
    const foodTile = screen.getByRole('button', { name: /Comida/ })
    expect(foodTile).toHaveAttribute('aria-expanded', 'false')
    await user.click(foodTile)

    expect(screen.getByText(/Te pasaste por \$200 de \$500/)).toBeInTheDocument()
    expect(screen.getByText('Sushi')).toBeInTheDocument()
    expect(screen.getByText('Pizza')).toBeInTheDocument()
    expect(screen.getByText('Tacos')).toBeInTheDocument()
    expect(screen.queryByText('Café')).not.toBeInTheDocument()
    expect(screen.getByText('Toca otra vez para volver')).toBeInTheDocument()

    // Collapse again
    await user.click(screen.getByRole('button', { name: /Comida/ }))
    expect(screen.getByText('Toca una categoría para abrirla')).toBeInTheDocument()
    oneCat.unmount()

    // Many (10) categories
    const colors: AccentColor[] = [
      'orange',
      'green',
      'blue',
      'yellow',
      'purple',
      'pink',
      'cyan',
      'red',
      'gray',
      'orange',
    ]
    state.categories.data = colors.map((c, i) =>
      makeCategory(`cat-${i}`, `Cat ${i + 1}`, 'expense', c),
    )
    state.budgets.data = []
    state.transactions.data = colors.map((_, i) =>
      makeTx(`tx-${i}`, 'expense', (10 - i) * 10_000, `cat-${i}`, '2026-07-15', `Gasto ${i + 1}`),
    )

    renderPage('categories')
    for (let i = 1; i <= 10; i++) {
      expect(screen.getByRole('button', { name: new RegExp(`Cat ${i}\\b`) })).toBeInTheDocument()
    }
  })

  it('opens CalendarView from the header icon button and preserves "+ Agregar" with selected date', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.transactions.data = [makeTx('tx-1', 'expense', 25_000, 'cat-food', '2026-07-20', 'Tacos')]

    renderPage()

    const calBtn = screen.getByRole('button', { name: 'Calendario' })
    expect(calBtn).toHaveAttribute('aria-pressed', 'false')

    await user.click(calBtn)
    expect(calBtn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Mayor gasto')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Agregar/ }))
    expect(useQuickActionStore.getState().isOpen).toBe(true)
    expect(useQuickActionStore.getState().defaultDate).toBe('2026-07-20')

    // Tapping Por categoría returns from calendar view
    await user.click(screen.getByRole('tab', { name: 'Por categoría' }))
    expect(calBtn).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: /Comida/ })).toBeInTheDocument()
  })
})
