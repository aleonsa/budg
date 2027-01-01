import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useBudgets,
  useRecurringTransactions,
  useSavingsGoals,
  useTransactions,
} from '@/hooks/useQueries'
import { loanApi, type Loan } from '@/lib/api/loans'
import { useAgentStore } from '@/stores/agent'
import type { Budget, RecurringTransaction, SavingsGoal, Transaction } from '@/types'
import MorePage from './MorePage'

vi.mock('@/hooks/useQueries', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useQueries')>('@/hooks/useQueries')
  return {
    ...actual,
    useBudgets: vi.fn(),
    useTransactions: vi.fn(),
    useSavingsGoals: vi.fn(),
    useRecurringTransactions: vi.fn(),
  }
})

vi.mock('@/lib/api/loans', () => ({
  loanApi: { list: vi.fn() },
}))

function setData({
  budgets = [],
  transactions = [],
  goals = [],
  recurring = [],
  loans = [],
}: {
  budgets?: Budget[]
  transactions?: Transaction[]
  goals?: SavingsGoal[]
  recurring?: RecurringTransaction[]
  loans?: Loan[]
} = {}) {
  vi.mocked(useBudgets).mockReturnValue({ data: budgets, isLoading: false } as ReturnType<
    typeof useBudgets
  >)
  vi.mocked(useTransactions).mockReturnValue({
    data: transactions,
    isLoading: false,
  } as ReturnType<typeof useTransactions>)
  vi.mocked(useSavingsGoals).mockReturnValue({ data: goals, isLoading: false } as ReturnType<
    typeof useSavingsGoals
  >)
  vi.mocked(useRecurringTransactions).mockReturnValue({
    data: recurring,
    isLoading: false,
  } as ReturnType<typeof useRecurringTransactions>)
  vi.mocked(loanApi.list).mockResolvedValue(loans)
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/more']}>
        <MorePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('MorePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setData()
  })

  afterEach(() => {
    useAgentStore.getState().setOpen(false)
  })

  it('degrades gracefully with empty datasets without NaN and links to every destination', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByRole('heading', { name: 'Más' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Presupuestos/i })).toHaveAttribute('href', '/budgets')
    expect(screen.getByRole('link', { name: /Metas/i })).toHaveAttribute('href', '/goals')
    expect(screen.getByRole('link', { name: /Estadísticas/i })).toHaveAttribute('href', '/stats')
    expect(screen.getByRole('link', { name: /Suscripciones/i })).toHaveAttribute(
      'href',
      '/subscriptions',
    )
    expect(screen.getByRole('link', { name: /Préstamos/i })).toHaveAttribute('href', '/loans')
    expect(screen.getByRole('link', { name: /Categorías y reglas/i })).toHaveAttribute(
      'href',
      '/categories',
    )
    expect(screen.getByRole('link', { name: /Ajustes/i })).toHaveAttribute('href', '/settings')
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Habla con budg' }))
    expect(useAgentStore.getState().open).toBe(true)
  })

  it('displays live metrics across all 5 bento cards', async () => {
    const now = new Date()
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const txDate = `${currentMonth}-01`
    setData({
      budgets: [
        {
          id: 'b1',
          categoryId: null,
          amount: 1_000_000,
          period: 'monthly',
          startDate: `${currentMonth}-01`,
        },
      ],
      transactions: [
        {
          id: 't1',
          accountId: 'a1',
          type: 'income',
          amount: 1_500_000,
          categoryId: null,
          date: txDate,
          description: 'Nómina',
          isReconciled: false,
          createdAt: txDate,
        },
        {
          id: 't2',
          accountId: 'a1',
          type: 'expense',
          amount: 400_000,
          categoryId: 'c1',
          date: txDate,
          description: 'Súper',
          isReconciled: false,
          createdAt: txDate,
        },
      ],
      goals: [
        {
          id: 'g1',
          name: 'Fondo',
          targetAmount: 1_000_000,
          currentAmount: 600_000,
          accountId: 'a1',
          isCompleted: false,
          order: 0,
        },
      ],
      recurring: [
        {
          id: 'r1',
          accountId: 'a1',
          categoryId: 'c1',
          description: 'Spotify',
          amount: 13_900,
          frequency: 'monthly',
          startDate: txDate,
          nextDate: txDate,
          isActive: true,
        },
      ],
      loans: [
        {
          id: 'l1',
          accountId: 'a1',
          description: 'Auto',
          principalCents: 20_000_000,
          remainingCents: 14_820_000,
          annualRateBps: 1390,
          termMonths: 60,
          monthlyPaymentCents: 500_000,
          startDate: '2025-01-01',
          dayOfMonth: 3,
          status: 'active',
        },
      ],
    })

    renderPage()

    expect(screen.getByText('$6,000')).toBeInTheDocument()
    expect(screen.getByText('te quedan este mes')).toBeInTheDocument()
    expect(screen.getByText('60%')).toBeInTheDocument()
    expect(screen.getByText('de tu meta')).toBeInTheDocument()
    expect(screen.getByText('$11,000')).toBeInTheDocument()
    expect(screen.getByText('ahorras al mes en promedio')).toBeInTheDocument()
    expect(screen.getByText('$139')).toBeInTheDocument()
    expect(screen.getByText('al mes en 1 pago')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('$148,200')).toBeInTheDocument())
    // B3-3: $148,200 at 13.90% annual with $5,000 monthly payment amortizes in 37 payments (not 30)
    expect(screen.getByText('te faltan 37 pagos')).toBeInTheDocument()
  })

  it('shows loading and error states per card instead of fake full-budget or empty metrics (B3-3)', () => {
    vi.mocked(useBudgets).mockReturnValue({
      data: [
        {
          id: 'b1',
          categoryId: null,
          amount: 1_000_000,
          period: 'monthly',
          startDate: '2026-01-01',
        },
      ],
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useBudgets>)
    vi.mocked(useTransactions).mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    } as ReturnType<typeof useTransactions>)
    vi.mocked(useSavingsGoals).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    } as ReturnType<typeof useSavingsGoals>)

    renderPage()

    expect(screen.queryByText('$10,000')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Presupuestos/i })).toHaveTextContent(/Cargando/i)
    expect(screen.getByRole('link', { name: /Metas/i })).toHaveTextContent(/No se pudo cargar/i)
  })

  it('avoids double negative sign when average monthly savings is a deficit (B3-6)', () => {
    const now = new Date()
    const txDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
    setData({
      transactions: [
        {
          id: 't-exp',
          accountId: 'a1',
          type: 'expense',
          amount: 250_000,
          categoryId: 'c1',
          date: txDate,
          description: 'Gasto',
          isReconciled: false,
          createdAt: txDate,
        },
      ],
    })

    renderPage()

    const statsLink = screen.getByRole('link', { name: /Estadísticas/i })
    expect(statsLink).toHaveTextContent('$2,500')
    expect(statsLink).not.toHaveTextContent('-$2,500')
    expect(statsLink).toHaveTextContent('déficit mensual en promedio')
  })
})
