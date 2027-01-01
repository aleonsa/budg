import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccentColor, Account, Budget, Category, Rule, Transaction } from '@/types'
import { useAgentStore } from '@/stores/agent'
import { useQuickActionStore } from '@/stores/quickAction'
import DashboardPage from './DashboardPage'

const state = vi.hoisted(() => ({
  accounts: { data: [] as Account[], isLoading: false, isError: false },
  transactions: { data: [] as Transaction[], isLoading: false, isError: false },
  budgets: { data: [] as Budget[], isLoading: false, isError: false },
  categories: { data: [] as Category[], isLoading: false, isError: false },
  rules: { data: [] as Rule[], isLoading: false, isError: false },
}))

vi.mock('@/hooks/useQueries', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useQueries')>('@/hooks/useQueries')
  return {
    ...actual,
    useAccounts: () => state.accounts,
    useTransactions: () => state.transactions,
    useBudgets: () => state.budgets,
    useCategories: () => state.categories,
    useRules: () => state.rules,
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
    state.rules = { data: [], isLoading: false, isError: false }
    useQuickActionStore.getState().closeQuickAction()
    useAgentStore.getState().reset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows loading state with h1 while any query is pending', () => {
    state.budgets.isLoading = true
    renderPage()

    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Habla con budg' })).toBeInTheDocument()
  })

  it('shows alert error state with h1 when a query fails', () => {
    state.transactions.isError = true
    renderPage()

    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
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
    expect(screen.getByText('Toca Volver para ver todas')).toBeInTheDocument()

    // Collapse again
    await user.click(screen.getByRole('button', { name: /Volver a categorías desde Comida/i }))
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

  it('B1: excludes movements after asOf (today) across Por día, Por categoría, scrubber, and future months', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.budgets.data = [
      {
        id: 'bud-global',
        categoryId: null,
        amount: 100_000, // $1,000
        period: 'monthly',
        startDate: '2026-07-01',
      },
      {
        id: 'bud-food',
        categoryId: 'cat-food',
        amount: 100_000,
        period: 'monthly',
        startDate: '2026-07-01',
      },
    ]
    state.transactions.data = [
      makeTx('tx-past', 'expense', 10_000, 'cat-food', '2026-07-10', 'Tacos'),
      makeTx('tx-future-msi', 'expense', 90_000, 'cat-food', '2026-07-25', 'MSI futuro'),
      makeTx('tx-aug', 'expense', 90_000, 'cat-food', '2026-08-05', 'MSI agosto'),
    ]

    renderPage()

    // Por día: $100.00 (NOT $1,000.00) and scrubber max is today (20)
    expect(screen.getByLabelText('$100.00')).toBeInTheDocument()
    const slider = screen.getByRole('slider', { name: 'Día del mes' })
    expect(slider).toHaveAttribute('max', '20')
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('$0.00'))

    // Por categoría: ALSO $100.00, future MSI NOT in top 3
    await user.click(screen.getByRole('tab', { name: 'Por categoría' }))
    expect(screen.getByLabelText('$100.00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Comida/ }))
    expect(screen.getByText('Tacos')).toBeInTheDocument()
    expect(screen.queryByText('MSI futuro')).not.toBeInTheDocument()

    // Future month (August): $0.00 with clear note that month hasn't started yet (n5: no "Sin gastos registrados")
    await user.click(screen.getByRole('button', { name: /Gastado en julio/i }))
    await user.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    expect(screen.getByLabelText('$0.00')).toBeInTheDocument()
    expect(screen.getByText(/Este mes aún no empieza/i)).toBeInTheDocument()
    expect(screen.queryByText(/Sin gastos registrados/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/ritmo/i)).not.toBeInTheDocument()
  })

  it('B2: compares weekly and yearly category budgets against their own cycle spend and states the period', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    const travel = makeCategory('cat-travel', 'Viajes', 'expense', 'blue')
    state.categories.data = [food, travel]
    state.budgets.data = [
      {
        id: 'bud-food-week',
        categoryId: 'cat-food',
        amount: 50_000, // $500 weekly
        period: 'weekly',
        startDate: '2026-07-06',
      },
      {
        id: 'bud-travel-year',
        categoryId: 'cat-travel',
        amount: 200_000, // $2,000 yearly
        period: 'yearly',
        startDate: '2026-01-01',
      },
    ]
    // Today is Mon 2026-07-20 -> current weekly cycle (Mon Jul 20..Sun Jul 26) has only $800; earlier in July had $800
    state.transactions.data = [
      makeTx('tx-1', 'expense', 40_000, 'cat-food', '2026-07-06', 'Comida 1'),
      makeTx('tx-2', 'expense', 40_000, 'cat-food', '2026-07-13', 'Comida 2'),
      makeTx('tx-3', 'expense', 40_000, 'cat-food', '2026-07-20', 'Comida 3'),
      makeTx('tx-4', 'expense', 40_000, 'cat-food', '2026-07-20', 'Comida 4'),
      makeTx('tx-y', 'expense', 50_000, 'cat-travel', '2026-03-10', 'Vuelo marzo'),
      makeTx('tx-y2', 'expense', 20_000, 'cat-travel', '2026-07-10', 'Hotel julio'),
    ]

    renderPage()

    // Filtering by Comida chip on day 20 (current week): $800 this week vs $500 limit -> "esta semana"
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    expect(screen.getByText(/Te pasaste por/)).toBeInTheDocument()
    expect(screen.getByText(/\$300 de \$500 esta semana/)).toBeInTheDocument()

    // n1: scrubbing to earlier week (July 8) must say "en esa semana", NOT "esta semana"
    fireEvent.change(screen.getByRole('slider', { name: 'Día del mes' }), {
      target: { value: '8' },
    })
    expect(screen.getByText(/\$100 de \$500 en esa semana/)).toBeInTheDocument()
    expect(screen.queryByText(/esta semana/)).not.toBeInTheDocument()

    // Return to day 20 and check Viajes yearly budget ("este año")
    fireEvent.change(screen.getByRole('slider', { name: 'Día del mes' }), {
      target: { value: '20' },
    })
    await user.click(screen.getByRole('button', { name: 'Viajes' }))
    expect(screen.getByText(/Te quedan/)).toBeInTheDocument()
    expect(screen.getByText(/\$1,300 de \$2,000 este año/)).toBeInTheDocument()

    // Mosaic expanded tile also states "esta semana" for current week
    await user.click(screen.getByRole('tab', { name: 'Por categoría' }))
    await user.click(screen.getByRole('button', { name: /Comida/ }))
    expect(screen.getByText(/Te pasaste por \$300 de \$500 esta semana/)).toBeInTheDocument()
  })

  it('B3/m12/n3/n4/n8: partial monthly budgets compare only budgeted categories with exact delta and ignore superseded older monthly budgets', () => {
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    const rent = makeCategory('cat-rent', 'Renta', 'expense', 'yellow')
    const superCat = makeCategory('cat-super', 'Súper', 'expense', 'green')
    state.categories.data = [food, rent, superCat]
    state.budgets.data = [
      {
        id: 'bud-global-yearly',
        categoryId: null,
        amount: 5_000_000,
        period: 'yearly',
        startDate: '2026-01-01',
      },
      {
        id: 'bud-food-monthly',
        categoryId: 'cat-food',
        amount: 300_000, // $3,000 monthly -> expected at day 20/31 = $1,935 -> minus $100 = $1,835
        period: 'monthly',
        startDate: '2026-07-01',
      },
      {
        id: 'bud-super-old-monthly',
        categoryId: 'cat-super',
        amount: 500_000, // old monthly superseded by newer weekly below -> MUST NOT enter monthly pace (n4)
        period: 'monthly',
        startDate: '2026-01-01',
      },
      {
        id: 'bud-super-new-weekly',
        categoryId: 'cat-super',
        amount: 100_000,
        period: 'weekly',
        startDate: '2026-07-06',
      },
    ]
    state.transactions.data = [
      makeTx('tx-rent', 'expense', 1_500_000, 'cat-rent', '2026-07-01', 'Renta'),
      makeTx('tx-food', 'expense', 10_000, 'cat-food', '2026-07-10', 'Tacos'),
      makeTx('tx-super', 'expense', 50_000, 'cat-super', '2026-07-10', 'Chedraui'),
    ]

    renderPage()

    expect(screen.getByText(/Vas bien:/)).toBeInTheDocument()
    expect(
      screen.getByText(/\$1,835 por debajo de tu ritmo en lo presupuestado/),
    ).toBeInTheDocument()
  })

  it('B4/m6/m7/m8: omits MobileUserMenu from Inicio, preserves calendar tab state, syncs month, and renders h1 in all states', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.transactions.data = [makeTx('tx-1', 'expense', 25_000, 'cat-food', '2026-06-15', 'Junio')]

    renderPage()

    // B4: No MobileUserMenu ("Cuenta") button in Inicio header
    expect(screen.queryByRole('button', { name: 'Cuenta' })).not.toBeInTheDocument()

    // Switch to Por categoría and June, then open Calendar
    await user.click(screen.getByRole('tab', { name: 'Por categoría' }))
    await user.click(screen.getByRole('button', { name: /Gastado en julio/i }))
    await user.click(screen.getByRole('button', { name: 'Mes anterior' }))

    const calBtn = screen.getByRole('button', { name: 'Calendario' })
    await user.click(calBtn)

    // m6: neither Por día nor Por categoría is selected while in Calendar
    expect(screen.getByRole('tab', { name: 'Por día' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByRole('tab', { name: 'Por categoría' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    // m8 & m7: heading h1 exists in calendar view and starts on June (synced from Inicio)
    expect(
      screen.getByRole('heading', { level: 1, name: /Calendario de junio de 2026/i }),
    ).toBeInTheDocument()

    // Navigate calendar to May, then toggle Calendar button off -> returns to Por categoría on May!
    await user.click(screen.getByRole('button', { name: 'Mes anterior' }))
    await user.click(calBtn)
    expect(screen.getByRole('tab', { name: 'Por categoría' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('button', { name: /Gastado en mayo/i })).toBeInTheDocument()
  })

  it('m3/m4/m10/m11: manages focus and valid HTML in mosaic, handles unknown/uncategorized chip, merchant, and transfers in receipt', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.transactions.data = [
      {
        ...makeTx('tx-food', 'expense', 25_000, 'cat-food', '2026-07-20', 'Tacos'),
        merchant: 'El Güero',
      },
      makeTx('tx-orphan', 'expense', 15_000, 'deleted-cat', '2026-07-20', 'Cosa rara'),
      {
        ...makeTx('tx-transfer', 'transfer', 50_000, null, '2026-07-20', 'A ahorro'),
        transferToAccountId: 'acc-2',
      },
    ]

    renderPage()

    // m10: "Sin categoría" chip appears for orphan/uncategorized expense
    expect(screen.getByRole('button', { name: 'Sin categoría' })).toBeInTheDocument()
    // m11: merchant appears in receipt and transfer is labeled "Entre cuentas", shows "$500.00" without "+", & excluded from Gasto del día ($400.00)
    expect(screen.getByText(/El Güero/)).toBeInTheDocument()
    expect(screen.getByText(/Entre cuentas/)).toBeInTheDocument()
    expect(screen.getByText('$500.00')).toBeInTheDocument()
    expect(screen.queryByText('+$500.00')).not.toBeInTheDocument()
    expect(screen.getByText('Gasto del día').parentElement).toHaveTextContent('$400.00')

    // m3/m4: opening and closing a mosaic tile moves focus into expanded region and restores it to tile button
    await user.click(screen.getByRole('tab', { name: 'Por categoría' }))
    const foodTile = screen.getByRole('button', { name: /Comida/ })
    await user.click(foodTile)

    const closeTileBtn = screen.getByRole('button', { name: /Volver a categorías/i })
    expect(closeTileBtn).toHaveFocus()
    expect(screen.getByRole('region', { name: 'Comida' })).toBeInTheDocument()

    await user.click(closeTileBtn)
    expect(screen.getByRole('button', { name: /Comida/ })).toHaveFocus()
  })

  it('restored: picks latest applicable budget, prioritizes global over category for pace, and caps 14 stacked bar segments within 136px (m9)', () => {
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
      'green',
      'blue',
      'yellow',
      'purple',
    ]
    state.categories.data = colors.map((c, i) =>
      makeCategory(`cat-${i}`, `Cat ${i + 1}`, 'expense', c),
    )
    state.budgets.data = [
      {
        id: 'bud-old-global',
        categoryId: null,
        amount: 1_000_000, // older global ($10,000)
        period: 'monthly',
        startDate: '2026-01-01',
      },
      {
        id: 'bud-new-global',
        categoryId: null,
        amount: 62_000, // latest global ($620/month -> $400 expected by Jul 20)
        period: 'monthly',
        startDate: '2026-07-01',
      },
      {
        id: 'bud-cat-0',
        categoryId: 'cat-0',
        amount: 5_000_000, // huge category budget should NOT override latest global
        period: 'monthly',
        startDate: '2026-07-01',
      },
    ]
    // 14 categories on July 20, $100 each -> $1,400 total > $400 expected -> "Vas rápido: $1,000 por encima"
    state.transactions.data = colors.map((_, i) =>
      makeTx(`tx-${i}`, 'expense', 10_000, `cat-${i}`, '2026-07-20', `Gasto ${i + 1}`),
    )

    renderPage()

    expect(screen.getByText(/Vas rápido:/)).toBeInTheDocument()
    expect(screen.getByText(/\$1,000 por encima de tu ritmo/)).toBeInTheDocument()

    // m9: 14 segments on day 20 must stay inside 136px container (baseline 3px + segments + margins <= 136px)
    const barsContainer = screen.getByTestId('daily-bars')
    const day20Col = barsContainer.querySelector('[data-day="20"]')!
    const segs = Array.from(day20Col.querySelectorAll<HTMLElement>('[data-bar-seg="true"]'))
    expect(segs).toHaveLength(14)
    const totalHeight = segs.reduce(
      (sum, el) =>
        sum + parseInt(el.style.height || '0', 10) + parseInt(el.style.marginBottom || '0', 10),
      3,
    )
    expect(totalHeight).toBeLessThanOrEqual(136)
  })

  it('R1: does not steal focus when new transactions arrive while a mosaic category is open', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    state.transactions.data = [makeTx('tx-1', 'expense', 25_000, 'cat-food', '2026-07-10', 'Tacos')]

    const { rerender } = render(
      <MemoryRouter>
        <DashboardPage initialView="categories" />
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: /Comida/ }))
    const closeBtn = screen.getByRole('button', { name: /Volver a categorías desde Comida/i })
    expect(closeBtn).toHaveFocus()

    // Move focus elsewhere (e.g. title button or chat input)
    const titleBtn = screen.getByRole('button', { name: /Gastado en julio/i })
    titleBtn.focus()
    expect(titleBtn).toHaveFocus()

    // New transaction arrives -> component re-renders with fresh data
    state.transactions = {
      ...state.transactions,
      data: [
        ...state.transactions.data,
        makeTx('tx-2', 'expense', 15_000, 'cat-food', '2026-07-12', 'Café'),
      ],
    }
    rerender(
      <MemoryRouter>
        <DashboardPage initialView="categories" />
      </MemoryRouter>,
    )

    expect(screen.getByText('Café')).toBeInTheDocument()
    expect(titleBtn).toHaveFocus()
    expect(closeBtn).not.toHaveFocus()
  })

  it('desktop quick bar routes expenses to CaptureSheet with prefilled text and questions to assistant', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    state.categories.data = [food]
    renderPage()

    const input = screen.getByRole('textbox', { name: 'Registrar o buscar' })
    const submitBtn = screen.getByRole('button', { name: 'Guardar' })
    expect(submitBtn).toBeDisabled()

    await user.type(input, '250 tacos ayer')
    const saveCatBtn = screen.getByRole('button', { name: 'Guardar en Comida' })
    expect(saveCatBtn).toBeEnabled()

    await user.click(saveCatBtn)
    expect(useQuickActionStore.getState()).toMatchObject({
      isOpen: true,
      action: 'movement',
      initialText: '250 tacos ayer',
    })
    expect(input).toHaveValue('')

    await user.type(input, '¿cuánto gasté en comida?')
    const askBtn = screen.getByRole('button', { name: 'Preguntar' })
    await user.click(askBtn)
    expect(useAgentStore.getState()).toMatchObject({
      open: true,
      draft: '¿cuánto gasté en comida?',
    })
  })

  it('renders desktop Cuentas aside with active debit balance and credit debt links', () => {
    state.accounts.data = [
      makeAccount('acc-debit', 'Débito'),
      {
        id: 'acc-credit',
        name: 'Crédito',
        type: 'credit',
        institution: 'Nu',
        last4: '8830',
        currency: 'MXN',
        balance: -684_030,
        creditLimit: 3_000_000,
        availableCredit: 2_315_970,
        isActive: true,
      },
      {
        ...makeAccount('acc-inactive', 'Archivada'),
        isActive: false,
      },
    ]
    renderPage()

    const debitLink = screen.getByRole('link', { name: /Débito/ })
    expect(debitLink).toHaveAttribute('href', '/accounts')
    expect(debitLink).toHaveTextContent('$20,000.00')

    const creditLink = screen.getByRole('link', { name: /Crédito/ })
    expect(creditLink).toHaveAttribute('href', '/accounts/acc-credit')
    expect(creditLink).toHaveTextContent('$6,840.30')

    expect(screen.queryByRole('link', { name: /Archivada/ })).not.toBeInTheDocument()
  })

  it('33-opus-p4r3 s1 & s3: ignores superseded monthly global budget when a newer weekly global applies and keeps day-1 slider full-width', () => {
    vi.setSystemTime(new Date(2026, 6, 1, 12)) // 2026-07-01 (day 1)
    state.budgets.data = [
      {
        id: 'bud-global-old-monthly',
        categoryId: null,
        amount: 1_000_000,
        period: 'monthly',
        startDate: '2026-01-01',
      },
      {
        id: 'bud-global-new-weekly',
        categoryId: null,
        amount: 200_000,
        period: 'weekly',
        startDate: '2026-07-01',
      },
    ]
    renderPage()

    expect(screen.queryByText(/de tu ritmo/)).not.toBeInTheDocument()
    const slider = screen.getByRole('slider', { name: 'Día del mes' })
    expect(slider).toHaveClass('w-full')
  })

  it('77-carbon B2/M1/M6: routes incomes to income tab, questions with amounts to assistant, applies rules, has focus-within ring, and omits empty aside', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const food = makeCategory('cat-food', 'Comida', 'expense', 'orange')
    const superCat = makeCategory('cat-super', 'Súper', 'expense', 'green')
    const salary = makeCategory('cat-salary', 'Nómina', 'income', 'green')
    state.categories.data = [food, superCat, salary]
    state.rules.data = [
      {
        id: 'rule-1',
        field: 'description',
        operator: 'contains',
        value: 'oxxo',
        categoryId: 'cat-super',
        priority: 1,
        isActive: true,
      },
    ]
    renderPage()

    const input = screen.getByRole('textbox', { name: 'Registrar o buscar' })
    expect(input.closest('form')).toHaveClass('focus-within:ring-2')

    // Income phrase opens CaptureSheet in income mode (not expense!)
    await user.type(input, 'recibí 15000 nómina hoy')
    await user.click(screen.getByRole('button', { name: 'Guardar en Nómina' }))
    expect(useQuickActionStore.getState()).toMatchObject({
      isOpen: true,
      action: 'income',
      initialText: 'recibí 15000 nómina hoy',
    })
    useQuickActionStore.getState().closeQuickAction()

    // Question with number routes to assistant (not CaptureSheet!)
    await user.type(input, '¿gasté más de 500 en comida?')
    await user.click(screen.getByRole('button', { name: 'Preguntar' }))
    expect(useQuickActionStore.getState().isOpen).toBe(false)
    expect(useAgentStore.getState()).toMatchObject({
      open: true,
      draft: '¿gasté más de 500 en comida?',
    })
    useAgentStore.getState().reset()

    // Comparison query without question mark also routes to assistant
    await user.type(input, 'más de 500')
    await user.click(screen.getByRole('button', { name: 'Preguntar' }))
    expect(useQuickActionStore.getState().isOpen).toBe(false)
    expect(useAgentStore.getState().draft).toBe('más de 500')
    useAgentStore.getState().reset()

    // User rules apply to quick capture label
    await user.type(input, '120 oxxo')
    expect(screen.getByRole('button', { name: 'Guardar en Súper' })).toBeInTheDocument()
  })

  it('77-carbon M2 & M6: keeps slider DOM value synced on pointer clicks and omits empty aside without accounts', () => {
    state.accounts.data = []
    const { container } = renderPage('categories')
    expect(container.querySelector('aside')).toBeNull()

    const { unmount } = renderPage('days')
    const sliders = screen.getAllByRole('slider', { name: 'Día del mes' })
    const slider = sliders[sliders.length - 1] as HTMLInputElement
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 310,
      top: 0,
      right: 310,
      bottom: 200,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    // Today is 20/31. Click day 5 (x=45 -> floor(45/310 * 31) + 1 = 5), simulate browser setting wrong native value before pointerUp
    fireEvent.pointerDown(slider, { clientX: 45, pointerId: 1 })
    fireEvent.change(slider, { target: { value: '3' } })
    fireEvent.pointerUp(slider, { clientX: 45, pointerId: 1 })
    expect(slider.value).toBe('5')
    unmount()
  })
})
