import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useAccounts,
  useBudgets,
  useCategories,
  useTransactions,
  useRecurringTransactions,
  useMSIPurchases,
  useYieldReconciliations,
} from '@/hooks/useQueries'
import { api } from '@/lib/api'
import { loanApi } from '@/lib/api/loans'
import type {
  Account,
  Budget,
  Category,
  CreditCardStatement,
  MSIPurchase,
  RecurringTransaction,
  Transaction,
  YieldReconciliation,
} from '@/types'
import StatsPage from './StatsPage'

vi.mock('@/hooks/useQueries', () => ({
  useAccounts: vi.fn(),
  useBudgets: vi.fn(),
  useCategories: vi.fn(),
  useTransactions: vi.fn(),
  useRecurringTransactions: vi.fn(),
  useMSIPurchases: vi.fn(),
  useYieldReconciliations: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  api: {
    getCreditCardStatements: vi.fn(),
  },
}))

vi.mock('@/lib/api/loans', () => ({
  loanApi: {
    list: vi.fn(),
    get: vi.fn(),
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
    order: 1,
  },
  {
    id: 'rent',
    name: 'Renta',
    kind: 'expense',
    color: 'blue',
    icon: 'House',
    parentId: null,
    isSystem: false,
    order: 2,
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

const accounts: Account[] = [
  {
    id: 'checking',
    name: 'Cuenta Nómina',
    type: 'debit',
    institution: 'Banco',
    last4: '1111',
    currency: 'MXN',
    balance: 100000,
    isActive: true,
  },
  {
    id: 'card',
    name: 'Tarjeta Azul',
    type: 'credit',
    institution: 'Banco',
    last4: '2222',
    currency: 'MXN',
    creditLimit: 200000,
    availableCredit: 100000,
    isActive: true,
  },
]

function tx(
  id: string,
  overrides: Partial<Transaction> & Pick<Transaction, 'type' | 'amount' | 'date'>,
): Transaction {
  return {
    id,
    accountId: 'checking',
    categoryId: null,
    description: id,
    isReconciled: true,
    createdAt: overrides.date,
    ...overrides,
  }
}

const transactions: Transaction[] = [
  tx('salary-july', { type: 'income', amount: 100000, date: '2026-07-15', categoryId: 'salary' }),
  tx('food-msi', {
    type: 'expense',
    amount: 30000,
    date: '2026-07-02',
    categoryId: 'food',
    accountId: 'card',
    msiPurchaseId: 'laptop',
  }),
  tx('food-cash', {
    type: 'expense',
    amount: 20000,
    date: '2026-07-10',
    categoryId: 'food',
    accountId: 'card',
  }),
  tx('rent-july', { type: 'expense', amount: 25000, date: '2026-07-01', categoryId: 'rent' }),
  tx('uncategorized', { type: 'expense', amount: 5000, date: '2026-07-18', accountId: 'card' }),
  tx('transfer', {
    type: 'transfer',
    amount: 9000,
    date: '2026-07-19',
    accountId: 'card',
    transferToAccountId: 'checking',
  }),
  tx('salary-june', { type: 'income', amount: 50000, date: '2026-06-15', categoryId: 'salary' }),
  tx('expense-june', { type: 'expense', amount: 60000, date: '2026-06-20', categoryId: 'food' }),
]

const budgets: Budget[] = [
  {
    id: 'food-budget',
    categoryId: 'food',
    amount: 40000,
    period: 'monthly',
    startDate: '2026-01-01',
  },
  {
    id: 'rent-budget',
    categoryId: 'rent',
    amount: 10000,
    period: 'monthly',
    startDate: '2026-01-01',
  },
]

function setQueries({
  transactionData = transactions,
  categoryData = categories,
  accountData = accounts,
  budgetData = budgets,
  recurringData = [],
  msiData = [],
  yieldData = [],
  loading = false,
}: {
  transactionData?: Transaction[]
  categoryData?: Category[]
  accountData?: Account[]
  budgetData?: Budget[]
  recurringData?: RecurringTransaction[]
  msiData?: MSIPurchase[]
  yieldData?: YieldReconciliation[]
  loading?: boolean
} = {}) {
  vi.mocked(useTransactions).mockReturnValue({
    data: transactionData,
    isLoading: loading,
  } as ReturnType<typeof useTransactions>)
  vi.mocked(useCategories).mockReturnValue({ data: categoryData, isLoading: loading } as ReturnType<
    typeof useCategories
  >)
  vi.mocked(useAccounts).mockReturnValue({ data: accountData, isLoading: loading } as ReturnType<
    typeof useAccounts
  >)
  vi.mocked(useBudgets).mockReturnValue({ data: budgetData, isLoading: loading } as ReturnType<
    typeof useBudgets
  >)
  vi.mocked(useRecurringTransactions).mockReturnValue({
    data: recurringData,
    isLoading: loading,
  } as ReturnType<typeof useRecurringTransactions>)
  vi.mocked(useMSIPurchases).mockReturnValue({
    data: msiData,
    isLoading: loading,
  } as ReturnType<typeof useMSIPurchases>)
  vi.mocked(useYieldReconciliations).mockReturnValue({
    data: yieldData,
    isLoading: loading,
  } as ReturnType<typeof useYieldReconciliations>)
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <StatsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return {
    ...view,
    rerenderPage: () =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <StatsPage />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
  }
}

function metric(label: string) {
  return screen.getByText(label, { selector: 'p' }).parentElement!
}

describe('StatsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 20, 12))
    vi.mocked(loanApi.list).mockResolvedValue([])
    vi.mocked(loanApi.get).mockResolvedValue({
      loan: {
        id: 'loan-default',
        accountId: 'checking',
        description: 'Préstamo',
        principalCents: 0,
        remainingCents: 0,
        annualRateBps: 0,
        monthlyPaymentCents: 0,
        termMonths: 0,
        dayOfMonth: 1,
        startDate: '2026-01-01',
        status: 'paid_off',
      },
      payments: [],
    })
    vi.mocked(api.getCreditCardStatements).mockResolvedValue([])
    setQueries()
  })

  afterEach(() => vi.useRealTimers())

  it('shows loading while any source query is loading', () => {
    setQueries({ loading: true })
    renderPage()

    expect(screen.getByRole('heading', { name: 'Estadísticas' })).toBeInTheDocument()
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.queryByText('Periodo actual')).not.toBeInTheDocument()
  })

  it('shows an accessible failure with retry instead of an empty state when a query fails', () => {
    const refetch = vi.fn()
    vi.mocked(useTransactions).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('transactions unavailable'),
      refetch,
    } as unknown as ReturnType<typeof useTransactions>)
    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar las estadísticas.')
    expect(screen.queryByText('Sin datos suficientes')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it('shows the empty state after transactions load empty', () => {
    setQueries({ transactionData: [] })
    renderPage()

    expect(screen.getByText('Sin datos suficientes')).toBeInTheDocument()
    expect(screen.getByText('Registra movimientos para ver estadísticas.')).toBeInTheDocument()
  })

  it('uses the empty state when transaction query data is unavailable', () => {
    vi.mocked(useTransactions).mockReturnValue({ data: undefined, isLoading: false } as ReturnType<
      typeof useTransactions
    >)
    renderPage()

    expect(screen.getByText('Sin datos suficientes')).toBeInTheDocument()
  })

  it('keeps metrics available when category, account, and budget query data are unavailable', () => {
    vi.mocked(useCategories).mockReturnValue({ data: undefined, isLoading: false } as ReturnType<
      typeof useCategories
    >)
    vi.mocked(useAccounts).mockReturnValue({ data: undefined, isLoading: false } as ReturnType<
      typeof useAccounts
    >)
    vi.mocked(useBudgets).mockReturnValue({ data: undefined, isLoading: false } as ReturnType<
      typeof useBudgets
    >)
    renderPage()

    expect(metric('Ingresos')).toHaveTextContent('$1,000.00')
    expect(screen.queryByText('Gastos por categoría')).not.toBeInTheDocument()
    expect(screen.queryByText('Cuenta más usada')).not.toBeInTheDocument()
    expect(screen.queryByText('Presupuesto más excedido')).not.toBeInTheDocument()
  })

  it('degrades gracefully with an inline retry banner when budgets query fails instead of hiding Stats (B1)', () => {
    const refetchBudgets = vi.fn()
    vi.mocked(useBudgets).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: refetchBudgets,
    } as unknown as ReturnType<typeof useBudgets>)
    renderPage()

    expect(screen.getByText('Te sobró en julio, hasta hoy')).toBeInTheDocument()
    expect(metric('Ingresos')).toHaveTextContent('$1,000.00')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Algunas secciones (categorías, cuentas o presupuestos) no se pudieron cargar.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetchBudgets).toHaveBeenCalledOnce()
  })

  it('calculates current-month metrics and excludes transfers from movement averages', () => {
    renderPage()

    expect(screen.getByText(/julio de 2026/i)).toBeInTheDocument()
    expect(metric('Ingresos')).toHaveTextContent('$1,000.00')
    expect(metric('Gastos')).toHaveTextContent('$800.00')
    expect(metric('Ahorro neto')).toHaveTextContent('$200.00')
    expect(metric('Ahorro neto')).toHaveTextContent('5 movimientos')
    expect(metric('Tasa de ahorro')).toHaveTextContent('20%')
    expect(metric('Promedio diario')).toHaveTextContent('$40.00')
    expect(metric('Gasto por mov.')).toHaveTextContent('$200.00')
  })

  it('defaults to the current calendar month when MSI installments exist in the future', () => {
    setQueries({
      transactionData: [
        ...transactions,
        tx('future-msi', {
          type: 'expense',
          amount: 99900,
          date: '2028-01-02',
          categoryId: 'food',
          accountId: 'card',
          msiPurchaseId: 'laptop',
        }),
      ],
    })
    renderPage()

    expect(screen.getByText(/julio de 2026/i)).toBeInTheDocument()
    expect(metric('Gastos')).toHaveTextContent('$800.00')
    expect(metric('Gastos')).not.toHaveTextContent('$999.00')
    expect(screen.queryByText(/ene 28/i)).not.toBeInTheDocument()
  })

  it('navigates between months and shows zeroes for a month without movements', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }))
    expect(screen.getByText(/junio de 2026/i)).toBeInTheDocument()
    expect(metric('Ingresos')).toHaveTextContent('$500.00')
    expect(metric('Gastos')).toHaveTextContent('$600.00')

    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    expect(screen.getByText(/agosto de 2026/i)).toBeInTheDocument()
    expect(metric('Ingresos')).toHaveTextContent('$0.00')
    expect(metric('Gastos')).toHaveTextContent('$0.00')
    expect(metric('Ahorro neto')).toHaveTextContent('0 movimientos')
  })

  it('advances the current period after a calendar-month rollover', () => {
    const page = renderPage()
    expect(screen.getByText(/julio de 2026/i)).toBeInTheDocument()

    vi.setSystemTime(new Date(2026, 7, 1, 0, 1))
    page.rerenderPage()

    expect(screen.getByText(/agosto de 2026/i)).toBeInTheDocument()
  })

  it('calculates category shares, budget excess, account usage, and MSI load', () => {
    renderPage()

    const expenseSection = screen.getByRole('heading', {
      name: 'Gastos por categoría',
    }).parentElement!
    expect(within(expenseSection).getByText('Comida')).toBeInTheDocument()
    expect(within(expenseSection).getByText('63%')).toBeInTheDocument()
    expect(within(expenseSection).getByText('Renta')).toBeInTheDocument()
    expect(within(expenseSection).getByText('31%')).toBeInTheDocument()
    expect(
      within(expenseSection).getByRole('progressbar', {
        name: 'Participación de Comida en gastos por categoría',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('Mayor categoría de gasto').parentElement).toHaveTextContent(
      'Comida · $500.00',
    )
    expect(screen.getByText('Presupuesto más excedido').parentElement).toHaveTextContent(
      'Renta · 250%',
    )
    expect(screen.getByText('Cuenta más usada').parentElement).toHaveTextContent(
      'Tarjeta Azul · 3 movs.',
    )
    expect(screen.getByText('Carga MSI mensual').parentElement).toHaveTextContent('$300.00')
  })

  it('orders monthly trends newest first and preserves negative net values', () => {
    renderPage()

    const trend = screen.getByRole('heading', { name: 'Tendencia mensual' }).parentElement!
    const july = within(trend).getByText(/jul 26/i)
    const june = within(trend).getByText(/jun 26/i)
    expect(july.compareDocumentPosition(june) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(trend).getByText('$200')).toBeInTheDocument()
    expect(within(trend).getByText('-$100')).toBeInTheDocument()
  })

  it('reports a global budget using all eligible expense categories', () => {
    setQueries({
      transactionData: [
        tx('food-expense', {
          type: 'expense',
          amount: 1200,
          date: '2026-07-20',
          categoryId: 'food',
        }),
        tx('rent-expense', {
          type: 'expense',
          amount: 800,
          date: '2026-07-20',
          categoryId: 'rent',
        }),
        tx('uncategorized-expense', {
          type: 'expense',
          amount: 500,
          date: '2026-07-20',
          categoryId: null,
        }),
      ],
      budgetData: [
        {
          id: 'global',
          categoryId: null,
          amount: 2000,
          period: 'monthly',
          startDate: '2026-07-01',
        },
      ],
    })
    renderPage()

    expect(screen.getByText('Presupuesto más excedido').parentElement).toHaveTextContent(
      'General · 125%',
    )
    expect(screen.getByText('Mayor categoría de gasto').parentElement).toHaveTextContent(
      'Comida · $12.00',
    )
  })

  it('gives the latest active global budget precedence over overlapping scopes', () => {
    setQueries({
      transactionData: [
        tx('food-expense', {
          type: 'expense',
          amount: 1200,
          date: '2026-07-20',
          categoryId: 'food',
        }),
        tx('rent-expense', {
          type: 'expense',
          amount: 800,
          date: '2026-07-20',
          categoryId: 'rent',
        }),
        tx('uncategorized-expense', {
          type: 'expense',
          amount: 500,
          date: '2026-07-20',
          categoryId: null,
        }),
      ],
      budgetData: [
        {
          id: 'old-global',
          categoryId: null,
          amount: 100,
          period: 'monthly',
          startDate: '2026-07-01',
        },
        {
          id: 'food',
          categoryId: 'food',
          amount: 100,
          period: 'monthly',
          startDate: '2026-07-10',
        },
        {
          id: 'latest-global',
          categoryId: null,
          amount: 1500,
          period: 'monthly',
          startDate: '2026-07-15',
        },
        {
          id: 'future-global',
          categoryId: null,
          amount: 1,
          period: 'monthly',
          startDate: '2026-07-21',
        },
      ],
    })
    renderPage()

    expect(screen.getByText('Presupuesto más excedido').parentElement).toHaveTextContent(
      'General · 167%',
    )
  })

  it.each([
    ['weekly', '2026-07-15', '120%'],
    ['monthly', '2026-06-15', '210%'],
    ['yearly', '2025-08-01', '210%'],
  ] as const)(
    'uses the canonical %s budget cycle for the selected period',
    (period, startDate, expected) => {
      setQueries({
        transactionData: [
          tx('old-food', {
            type: 'expense',
            amount: 900,
            date: '2026-07-10',
            categoryId: 'food',
          }),
          tx('current-food', {
            type: 'expense',
            amount: 1200,
            date: '2026-07-20',
            categoryId: 'food',
          }),
        ],
        budgetData: [
          {
            id: 'weekly-food',
            categoryId: 'food',
            amount: 1000,
            period,
            startDate,
          },
        ],
      })
      renderPage()

      expect(screen.getByText('Presupuesto más excedido').parentElement).toHaveTextContent(
        `Comida · ${expected}`,
      )
    },
  )

  it('does not activate a budget before its start date', () => {
    setQueries({
      transactionData: [
        tx('food-before-budget', {
          type: 'expense',
          amount: 2000,
          date: '2026-07-20',
          categoryId: 'food',
        }),
      ],
      budgetData: [
        {
          id: 'future-food',
          categoryId: 'food',
          amount: 1000,
          period: 'monthly',
          startDate: '2026-07-21',
        },
      ],
    })
    renderPage()

    expect(screen.queryByText('Presupuesto más excedido')).not.toBeInTheDocument()
  })

  it('handles missing category and account references with a negative savings insight', () => {
    setQueries({
      transactionData: [
        tx('small-income', {
          type: 'income',
          amount: 1000,
          date: '2026-07-20',
          categoryId: 'salary',
          accountId: 'missing-account',
        }),
        tx('orphan-expense', {
          type: 'expense',
          amount: 2000,
          date: '2026-07-20',
          categoryId: 'missing',
          accountId: 'missing-account',
        }),
      ],
      budgetData: [
        {
          id: 'orphan-budget',
          categoryId: 'missing',
          amount: 1000,
          period: 'monthly',
          startDate: '2026-01-01',
        },
      ],
    })
    renderPage()

    expect(metric('Tasa de ahorro')).toHaveTextContent('-100%')
    expect(screen.getByText('Presupuesto más excedido').parentElement).toHaveTextContent('— · 200%')
    expect(screen.queryByText('Cuenta más usada')).not.toBeInTheDocument()
    expect(screen.queryByText('Mayor categoría de gasto')).not.toBeInTheDocument()
  })

  it('uses zero movement denominators for a transfer-only latest month', () => {
    setQueries({
      transactionData: [
        tx('transfer-only', {
          type: 'transfer',
          amount: 10000,
          date: '2026-07-20',
          transferToAccountId: 'card',
        }),
      ],
      budgetData: [],
    })
    renderPage()

    expect(metric('Ahorro neto')).toHaveTextContent('0 movimientos')
    expect(metric('Gasto por mov.')).toHaveTextContent('$0.00')
    expect(screen.queryByText('Gastos por categoría')).not.toBeInTheDocument()
    expect(screen.queryByText('Ingresos por categoría')).not.toBeInTheDocument()
    expect(screen.queryByText('Cuenta más usada')).not.toBeInTheDocument()
  })

  it('renders the net worth timeline chart with reconstructed values', () => {
    renderPage()

    expect(
      screen.getByRole('img', {
        name: 'Evolución del patrimonio: activos, deuda y patrimonio neto en el tiempo',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Patrimonio' })).toBeInTheDocument()
    // Chart legend series names.
    expect(screen.getByText('Activos')).toBeInTheDocument()
    expect(screen.getByText('Deuda')).toBeInTheDocument()
  })

  it('switches to the 3M preset and aggregates the whole window', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: '3M' }))

    // May 1 – Jul 20: incomes 1500, expenses 1400.
    expect(metric('Ingresos')).toHaveTextContent('$1,500.00')
    expect(metric('Gastos')).toHaveTextContent('$1,400.00')
    expect(metric('Ahorro neto')).toHaveTextContent('7 movimientos')
    expect(screen.getByText('Carga MSI del periodo').parentElement).toHaveTextContent('$300.00')
    expect(screen.queryByText('Carga MSI mensual')).not.toBeInTheDocument()
  })

  it('shows period-over-period deltas on the key metric cards', () => {
    renderPage()

    // July income 1000 vs June income 500 → +100%; expense 800 vs 600 → +33%.
    expect(metric('Ingresos')).toHaveTextContent('vs anterior +100%')
    expect(metric('Gastos')).toHaveTextContent('vs anterior +33%')
  })

  it('supports a custom date range', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Personalizado' }))
    fireEvent.change(screen.getByLabelText('Inicio del rango'), {
      target: { value: '2026-06-01' },
    })
    fireEvent.change(screen.getByLabelText('Fin del rango'), {
      target: { value: '2026-06-30' },
    })

    expect(metric('Ingresos')).toHaveTextContent('$500.00')
    expect(metric('Gastos')).toHaveTextContent('$600.00')
  })

  it('ranks top shops in Dónde más compras with visit count and falls back to description', () => {
    setQueries({
      transactionData: [
        tx('oxxo-1', {
          type: 'expense',
          amount: 5000,
          date: '2026-07-05',
          categoryId: 'food',
          merchant: 'OXXO',
        }),
        tx('oxxo-2', {
          type: 'expense',
          amount: 3000,
          date: '2026-07-12',
          categoryId: 'food',
          merchant: 'OXXO',
        }),
        tx('uber', {
          type: 'expense',
          amount: 2000,
          date: '2026-07-15',
          categoryId: 'transport' as unknown as string,
          merchant: 'Uber',
        }),
      ],
      budgetData: [],
    })
    renderPage()

    const section = screen.getByRole('heading', { name: 'Dónde más compras' }).parentElement!
    expect(within(section).getByText(/OXXO/)).toBeInTheDocument()
    expect(within(section).getByText('2 veces')).toBeInTheDocument()
    expect(within(section).getByText('$80.00')).toBeInTheDocument()
    expect(within(section).getByText(/Uber/)).toBeInTheDocument()
    expect(within(section).getByText('1 vez')).toBeInTheDocument()
  })

  it('hides Dónde más compras when there are no expenses in the range', () => {
    setQueries({
      transactionData: [
        tx('salary-only', {
          type: 'income',
          amount: 50000,
          date: '2026-07-15',
          categoryId: 'salary',
        }),
      ],
      budgetData: [],
    })
    renderPage()
    expect(screen.queryByRole('heading', { name: 'Dónde más compras' })).not.toBeInTheDocument()
  })

  it('selects any of the last 12 months from the paired bar chart and scrubs Saldo que viene', () => {
    const recurringData: RecurringTransaction[] = [
      {
        id: 'rec-1',
        accountId: 'checking',
        categoryId: null,
        description: 'Internet Fibra',
        amount: 50000,
        frequency: 'monthly',
        startDate: '2026-07-01',
        nextDate: '2026-07-25',
        isActive: true,
      },
    ]
    setQueries({ recurringData })
    renderPage()

    expect(screen.getByText('Te sobró en julio, hasta hoy')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Lo que cambió' })).toBeInTheDocument()

    // Tap June bar in the 12-month bar chart
    const juneBtn = screen.getByRole('button', { name: 'junio' })
    fireEvent.click(juneBtn)
    expect(juneBtn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Te faltó en junio')).toBeInTheDocument()

    // Scrub Saldo que viene to day 5 (2026-07-25 -> Internet Fibra)
    const scrubber = screen.getByRole('slider', { name: 'Día proyectado' })
    const dot = screen.getByTestId('scrubber-dot')
    const initialLeft = dot.style.left
    fireEvent.change(scrubber, { target: { value: '5' } })
    expect(screen.getByText('25 jul')).toBeInTheDocument()
    expect(screen.getAllByText('Internet Fibra').length).toBeGreaterThanOrEqual(2)
    expect(dot.style.left).not.toBe(initialLeft)
    expect(scrubber.getAttribute('aria-valuetext')).toContain('25 jul')
    expect(scrubber.getAttribute('aria-valuetext')).toContain('Internet Fibra')
  })

  it('compares month hero against the exact previous calendar month without bleeding into two months back (B4-1)', () => {
    vi.setSystemTime(new Date(2026, 2, 31, 12)) // 2026-03-31
    setQueries({
      transactionData: [
        tx('jan-payroll', {
          type: 'income',
          amount: 800_000,
          date: '2026-01-30',
          categoryId: 'salary',
        }),
        tx('feb-income', {
          type: 'income',
          amount: 500_000,
          date: '2026-02-15',
          categoryId: 'salary',
        }),
        tx('mar-income', {
          type: 'income',
          amount: 500_000,
          date: '2026-03-15',
          categoryId: 'salary',
        }),
      ],
      budgetData: [],
    })
    renderPage()

    expect(screen.getByText('Te sobró en marzo, hasta hoy')).toBeInTheDocument()
    expect(screen.getByText('$0 más que en febrero')).toBeInTheDocument()
    expect(screen.queryByText(/\$8,000 menos que en febrero/)).not.toBeInTheDocument()
  })

  it('shows year in hero for prior years, neutral copy for future months, and scopes yield narrative to selected month (B4-7, B4-8)', () => {
    const savings: Account = {
      id: 'savings',
      name: 'Nu Cajita',
      type: 'debit',
      institution: 'Nu',
      last4: '0001',
      currency: 'MXN',
      balance: 10_000_000,
      annualYieldBps: 1200,
      balanceTrackingEnabled: true,
      isActive: true,
    }
    const yieldData: YieldReconciliation[] = [
      {
        id: 'r1',
        accountId: 'savings',
        transactionId: 'tx-y',
        date: '2026-07-15',
        periodStart: '2026-06-15',
        balanceBefore: 10_000_000,
        balanceAfter: 10_039_200,
        yield: 39_200,
        adjustment: 0,
        estimatedYield: 39_000,
        annualYieldBps: 1200,
        annualYieldTiers: null,
        allocations: [],
      },
    ]
    setQueries({ accountData: [...accounts, savings], yieldData })
    renderPage()

    expect(screen.getByText(/de rendimiento/)).toBeInTheDocument()

    // Navigate to June 2026 -> July yield must NOT appear in June narrative
    fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }))
    expect(screen.queryByText(/\$392.*de rendimiento/)).not.toBeInTheDocument()

    // Navigate to August 2026 (future month) -> should say "Este mes aún no empieza"
    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    expect(screen.getByText(/Este mes aún no empieza/i)).toBeInTheDocument()

    // Navigate back into December 2025 -> hero must include year 2025
    for (let i = 0; i < 8; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }))
    }
    expect(screen.getByText('Te sobró en diciembre de 2025')).toBeInTheDocument()
  })

  it('renders the cash flow forecast section with 45D default horizon, dual curves, note, and schedule (B4-9, B4-10)', () => {
    const recurringData: RecurringTransaction[] = [
      {
        id: 'rec-1',
        accountId: 'checking',
        categoryId: null,
        description: 'Internet Fibra',
        amount: 50000,
        frequency: 'monthly',
        startDate: '2026-07-01',
        nextDate: '2026-08-05',
        isActive: true,
      },
    ]
    const msiData: MSIPurchase[] = [
      {
        id: 'msi-1',
        accountId: 'card',
        categoryId: null,
        description: 'Laptop Trabajo',
        totalAmount: 1200000,
        installmentAmount: 100000,
        installmentCount: 12,
        installmentsPaid: 2,
        startDate: '2026-05-15',
        nextInstallmentDate: '2026-08-15',
        status: 'active',
      },
    ]
    setQueries({ recurringData, msiData })
    renderPage()

    expect(screen.getByRole('heading', { name: 'Proyección de liquidez' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '45D' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '30D' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '60D' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '+ Ritmo habitual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByText('Con ritmo')).toBeInTheDocument()
    expect(screen.getByText('Compromisos')).toBeInTheDocument()
    expect(
      screen.getByText(/Los promedios usan tus movimientos de los últimos 90 días/),
    ).toBeInTheDocument()
    expect(screen.getByText('Ingreso promedio (90d): $16.67/día')).toBeInTheDocument()
    expect(screen.getByText('Gasto promedio (90d): $15.56/día')).toBeInTheDocument()
    expect(screen.getByText(/Gasto adicional a compromisos:/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '+ Ritmo habitual' }))
    expect(screen.getByRole('button', { name: '+ Ritmo habitual' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.queryByText(/Gasto adicional a compromisos:/)).not.toBeInTheDocument()

    // Upcoming commitments timeline (45D window Jul 20..Sep 3 includes Aug 5 and Sep 1)
    expect(screen.getAllByText('Internet Fibra').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Laptop Trabajo (3/12)')).toBeInTheDocument()
  })

  it('uses real pending loan schedule (no early-paid double count or phantom final installments) and charges overdue statements/loans today (A1, A2)', async () => {
    const activeLoan = {
      id: 'loan-1',
      accountId: 'checking',
      description: 'Auto K4',
      lender: 'Inbursa',
      principalCents: 2_000_000,
      remainingCents: 100_000,
      annualRateBps: 1200,
      monthlyPaymentCents: 500_000,
      termMonths: 36,
      dayOfMonth: 25,
      startDate: '2024-01-25',
      status: 'active' as const,
    }
    vi.mocked(loanApi.list).mockResolvedValue([activeLoan])
    // Today is 2026-07-20:
    // - Jul 25 installment was ALREADY paid early (status: 'paid') -> must NOT appear
    // - Only 1 final pending installment exists on Aug 25 for $1,005 -> must appear ONCE (not twice!)
    // - Plus an overdue pending installment on Jul 10 -> must still be deducted today (A2)
    vi.mocked(loanApi.get).mockResolvedValue({
      loan: activeLoan,
      payments: [
        {
          id: 'p-overdue',
          loanId: 'loan-1',
          sequence: 34,
          dueDate: '2026-07-10',
          principalCents: 40_000,
          interestCents: 5_000,
          totalCents: 45_000,
          status: 'pending',
          createdAt: '2026-07-01T00:00:00Z',
        },
        {
          id: 'p-early-paid',
          loanId: 'loan-1',
          sequence: 35,
          dueDate: '2026-07-25',
          principalCents: 490_000,
          interestCents: 10_000,
          totalCents: 500_000,
          paidAt: '2026-07-18',
          status: 'paid',
          createdAt: '2026-07-01T00:00:00Z',
        },
        {
          id: 'p-final',
          loanId: 'loan-1',
          sequence: 36,
          dueDate: '2026-08-25',
          principalCents: 100_000,
          interestCents: 500,
          totalCents: 100_500,
          status: 'pending',
          createdAt: '2026-07-01T00:00:00Z',
        },
      ],
    })
    // Multiple statements on the same card: an older unlinked overdue cycle (May) MUST NOT stack
    // on top of the latest cycle (June); only the latest cycleEndDate statement counts (R2).
    const oldOverdueStatement: CreditCardStatement = {
      id: 'st-old-overdue',
      accountId: 'card',
      cycleStartDate: '2026-05-01',
      cycleEndDate: '2026-05-31',
      paymentDueDate: '2026-06-15',
      statementBalance: 80_000,
      paidAmount: 0,
      status: 'overdue',
      confirmedAt: '2026-06-01T00:00:00Z',
    }
    const latestOverdueStatement: CreditCardStatement = {
      id: 'st-overdue',
      accountId: 'card',
      cycleStartDate: '2026-06-01',
      cycleEndDate: '2026-06-30',
      paymentDueDate: '2026-07-15',
      statementBalance: 40_000,
      paidAmount: 10_000,
      status: 'overdue',
      confirmedAt: '2026-07-01T00:00:00Z',
    }
    vi.mocked(api.getCreditCardStatements).mockResolvedValue([
      oldOverdueStatement,
      latestOverdueStatement,
    ])
    renderPage()

    await waitFor(() => {
      expect(screen.getByText('Pagas Tarjeta Azul (vencido)')).toBeInTheDocument()
      expect(screen.getByText('Pagas Auto K4 (vencido)')).toBeInTheDocument()
    })
    // Early-paid Jul 25 installment and old May statement must NOT be counted; exactly 3 scheduled events:
    // overdue loan ($450) + latest overdue card ($300) + 1 final loan installment ($1,005) = $1,755.00
    expect(screen.getByText('Calendario de pagos (3)')).toBeInTheDocument()
    expect(screen.getByText('Pagas Auto K4')).toBeInTheDocument()
    expect(screen.getByText('-$1,755.00')).toBeInTheDocument()
  })

  it('detects liquidity risk and highlights negative minimum balance', () => {
    const poorAccounts: Account[] = [
      {
        id: 'checking',
        name: 'Nómina',
        type: 'debit',
        institution: 'Banco',
        last4: '1111',
        currency: 'MXN',
        balance: 10000, // $100 MXN
        isActive: true,
      },
    ]
    const recurringData: RecurringTransaction[] = [
      {
        id: 'rec-heavy',
        accountId: 'checking',
        categoryId: null,
        description: 'Renta Depto',
        amount: 1500000, // $15,000 MXN -> overdraws
        frequency: 'monthly',
        startDate: '2026-07-01',
        nextDate: '2026-08-05',
        isActive: true,
      },
    ]
    setQueries({ accountData: poorAccounts, recurringData })
    renderPage()

    expect(screen.getByText('Riesgo de liquidez')).toBeInTheDocument()
  })

  it('switches forecast horizon to 60D on click', () => {
    renderPage()
    const btn60 = screen.getByRole('button', { name: '60D' })
    fireEvent.click(btn60)
    expect(btn60).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '45D' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('summarizes savings yields with configured and realized rates', () => {
    const savings: Account = {
      id: 'savings',
      name: 'Nu Cajita',
      type: 'debit',
      institution: 'Nu',
      last4: '0001',
      currency: 'MXN',
      balance: 10_000_000,
      annualYieldTiers: [
        { upToCents: 5_000_000, annualYieldBps: 1500 },
        { upToCents: null, annualYieldBps: 700 },
      ],
      balanceTrackingEnabled: true,
      isActive: true,
    }
    const yieldData: YieldReconciliation[] = [
      {
        id: 'r1',
        accountId: 'savings',
        transactionId: 'tx',
        date: '2026-07-15',
        periodStart: '2026-06-15',
        balanceBefore: 10_000_000,
        balanceAfter: 10_100_000,
        yield: 100_000,
        adjustment: 0,
        estimatedYield: 98_000,
        annualYieldBps: 1200,
        annualYieldTiers: null,
        allocations: [],
      },
    ]
    setQueries({ accountData: [...accounts, savings], yieldData })
    renderPage()

    const section = screen.getByRole('heading', { name: 'Rendimientos' }).parentElement!
    expect(within(section).getByText('Nu Cajita')).toBeInTheDocument()
    expect(within(section).getByText('11%')).toBeInTheDocument()
    expect(within(section).getByText('12.17%')).toBeInTheDocument()
    expect(within(section).getAllByText('$1,000.00').length).toBeGreaterThan(0)
  })

  it('hides the yields section without yield accounts', () => {
    renderPage()
    expect(screen.queryByRole('heading', { name: 'Rendimientos' })).not.toBeInTheDocument()
  })

  it('B5: displays exact category amounts on mobile and divides category percentages by total including uncategorized', () => {
    setQueries({
      transactionData: [
        tx('inc-cat', { type: 'income', amount: 50_000, categoryId: 'salary', date: '2026-07-10' }),
        tx('inc-uncat', { type: 'income', amount: 50_000, categoryId: null, date: '2026-07-11' }),
        tx('exp-cat', { type: 'expense', amount: 30_000, categoryId: 'food', date: '2026-07-12' }),
        tx('exp-uncat', { type: 'expense', amount: 30_000, categoryId: null, date: '2026-07-13' }),
      ],
    })
    renderPage()

    const incomeSection = screen.getByRole('heading', {
      name: 'Ingresos por categoría',
    }).parentElement!
    expect(within(incomeSection).getAllByText('$500.00')).toHaveLength(2)
    expect(within(incomeSection).getAllByText('$500.00')[0]).not.toHaveClass('hidden')
    expect(within(incomeSection).getByText('Sin categoría')).toBeInTheDocument()
    expect(within(incomeSection).getAllByText('50%')).toHaveLength(2)

    const expenseSection = screen.getByRole('heading', {
      name: 'Gastos por categoría',
    }).parentElement!
    expect(within(expenseSection).getAllByText('$300.00')).toHaveLength(2)
    expect(within(expenseSection).getAllByText('$300.00')[0]).not.toHaveClass('hidden')
    expect(within(expenseSection).getByText('Sin categoría')).toBeInTheDocument()
    expect(within(expenseSection).getAllByText('50%')).toHaveLength(2)
  })
})
