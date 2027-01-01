import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useAccounts,
  useCategories,
  useRecurringTransactions,
  useTransactions,
} from '@/hooks/useQueries'
import { api } from '@/lib/api'
import { useToastStore } from '@/stores/toast'
import type { Account, Category, RecurringTransaction, Transaction } from '@/types'
import RecurringTransactionsPage from './RecurringTransactionsPage'

vi.mock('@/hooks/useQueries', () => ({
  useAccounts: vi.fn(),
  useCategories: vi.fn(),
  useRecurringTransactions: vi.fn(),
  useTransactions: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  api: {
    createRecurringTransaction: vi.fn(),
    updateRecurringTransaction: vi.fn(),
    deleteRecurringTransaction: vi.fn(),
  },
}))

vi.mock('@/lib/api/loans', () => ({
  loanApi: { list: vi.fn().mockResolvedValue([]) },
}))

const account: Account = {
  id: 'acct-1',
  name: 'Nómina BBVA',
  type: 'debit',
  institution: 'BBVA',
  last4: '1234',
  currency: 'MXN',
  balance: 100_000,
  isActive: true,
}

const category: Category = {
  id: 'cat-1',
  name: 'Salud',
  kind: 'expense',
  color: 'green',
  icon: 'HeartPulse',
  parentId: null,
  isSystem: false,
  order: 1,
}

const recurring: RecurringTransaction = {
  id: 'recurring-1',
  accountId: account.id,
  categoryId: category.id,
  description: 'Membresía del gym',
  merchant: 'Gym',
  amount: 89900,
  frequency: 'monthly',
  startDate: '2026-07-01',
  nextDate: '2026-08-01',
  isActive: true,
}

function setQueries({
  accountData = [account],
  categoryData = [category],
  recurringData = [recurring],
  transactionData = [],
}: {
  accountData?: Account[]
  categoryData?: Category[]
  recurringData?: RecurringTransaction[]
  transactionData?: Transaction[]
} = {}) {
  vi.mocked(useAccounts).mockReturnValue({ data: accountData, isLoading: false } as ReturnType<
    typeof useAccounts
  >)
  vi.mocked(useCategories).mockReturnValue({ data: categoryData, isLoading: false } as ReturnType<
    typeof useCategories
  >)
  vi.mocked(useRecurringTransactions).mockReturnValue({
    data: recurringData,
    isLoading: false,
  } as ReturnType<typeof useRecurringTransactions>)
  vi.mocked(useTransactions).mockReturnValue({
    data: transactionData,
    isLoading: false,
  } as ReturnType<typeof useTransactions>)
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RecurringTransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return queryClient
}

function formatLocalIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function makePastMonthlyDate(now: Date, monthsAgo: number, preferredDay?: number): string {
  const baseOffset = preferredDay !== undefined && preferredDay > now.getDate() ? 1 : 0
  const targetYear = now.getFullYear()
  const targetMonth = now.getMonth() - (monthsAgo + baseOffset)
  const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate()
  const day = Math.min(preferredDay ?? now.getDate(), lastDay)
  return formatLocalIso(new Date(targetYear, targetMonth, day))
}

describe('RecurringTransactionsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    setQueries()
    vi.mocked(api.createRecurringTransaction).mockResolvedValue(recurring)
    vi.mocked(api.updateRecurringTransaction).mockResolvedValue(recurring)
    vi.mocked(api.deleteRecurringTransaction).mockResolvedValue()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders annualized hero, active recurring payments with resolved account, category, amount, and charge date', () => {
    renderPage()

    expect(screen.getByRole('heading', { name: 'Suscripciones' })).toBeInTheDocument()
    expect(screen.getByText('Pagas al año')).toBeInTheDocument()
    expect(screen.getByText('$10,788')).toBeInTheDocument()
    expect(screen.getByText('$899 al mes en 1 suscripción')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Próximos 30 días' })).toBeInTheDocument()
    expect(screen.getByText('Membresía del gym')).toBeInTheDocument()
    expect(screen.getByText(/Gym · Nómina BBVA · Salud/)).toBeInTheDocument()
    expect(screen.getByText('$899')).toBeInTheDocument()
    expect(screen.getByText(/Cobra el 1 ago/)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Membresía del gym' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('does not present a stale next charge date for paused subscriptions', () => {
    setQueries({ recurringData: [{ ...recurring, isActive: false }] })
    renderPage()

    expect(screen.getByText('En pausa')).toBeInTheDocument()
    expect(screen.queryByText(/Cobra el/)).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Membresía del gym' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
  })

  it('toggles active state in one tap via the switch control', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('switch', { name: 'Membresía del gym' }))

    await waitFor(() => expect(api.updateRecurringTransaction).toHaveBeenCalledOnce())
    expect(api.updateRecurringTransaction).toHaveBeenCalledWith('recurring-1', {
      accountId: 'acct-1',
      categoryId: 'cat-1',
      description: 'Membresía del gym',
      merchant: 'Gym',
      amount: 89900,
      frequency: 'monthly',
      startDate: '2026-07-01',
      isActive: false,
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recurring-transactions'] })
  })

  it('detects repeated monthly charges, hides the suggestion after Agregarla, and schedules startDate strictly after today (B2-2, B2-3)', async () => {
    const user = userEvent.setup()
    const now = new Date()
    const todayIso = formatLocalIso(now)
    const repeatedCharges: Transaction[] = [0, 1, 2].map((monthsAgo, i) => ({
      id: `tx-${i}`,
      accountId: 'acct-1',
      type: 'expense',
      amount: 59_900,
      categoryId: 'cat-1',
      date: makePastMonthlyDate(now, monthsAgo),
      description: 'Gimnasio Mensual',
      merchant: 'Gimnasio',
      isReconciled: false,
      createdAt: makePastMonthlyDate(now, monthsAgo),
    }))
    setQueries({ transactionData: repeatedCharges })
    renderPage()

    expect(screen.getByText('Gimnasio se repite cada mes')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Agregarla' }))
    await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledOnce())
    const submitted = vi.mocked(api.createRecurringTransaction).mock.calls[0][0]
    expect(submitted).toEqual(
      expect.objectContaining({
        accountId: 'acct-1',
        categoryId: 'cat-1',
        description: 'Gimnasio',
        merchant: 'Gimnasio',
        amount: 59_900,
        frequency: 'monthly',
      }),
    )
    // B2-3: startDate must be strictly after today so process does not duplicate today's charge
    expect(submitted.startDate > todayIso).toBe(true)
    // B2-2: suggestion disappears immediately upon success so a second tap cannot duplicate it
    await waitFor(() => {
      expect(screen.queryByText('Gimnasio se repite cada mes')).not.toBeInTheDocument()
    })
  })

  it('preserves end-of-month anchor day instead of drifting to day 28 (R2-3)', async () => {
    const user = userEvent.setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const endOfMonthCharges = (dates: string[]): Transaction[] =>
        dates.map((date, i) => ({
          id: `eom-${i}`,
          accountId: 'acct-1',
          type: 'expense',
          amount: 59_900,
          categoryId: 'cat-1',
          date,
          description: 'Renta Mensual',
          merchant: 'Renta',
          isReconciled: false,
          createdAt: date,
        }))

      // M3 + R2-3: Charged today on Jan 31 -> creates on Feb 28 (does not skip February or double-charge today)
      // and immediately realigns startDate to Jan 31 via PUT (includeToday=false keeps nextDate=Feb 28 and anchor=31)
      vi.setSystemTime(new Date(2026, 0, 31, 12))
      setQueries({
        transactionData: endOfMonthCharges(['2026-01-31', '2025-12-31', '2025-11-30']),
      })
      renderPage()
      await user.click(screen.getByRole('button', { name: 'Agregarla' }))
      await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledTimes(1))
      expect(vi.mocked(api.createRecurringTransaction).mock.calls[0][0].startDate).toBe(
        '2026-02-28',
      )
      await waitFor(() => expect(api.updateRecurringTransaction).toHaveBeenCalledTimes(1))
      expect(vi.mocked(api.updateRecurringTransaction).mock.calls[0]).toEqual([
        recurring.id,
        expect.objectContaining({
          startDate: '2026-01-31',
          isActive: true,
        }),
      ])
      cleanup()

      // Charged Jan 31, today is Feb 5 -> sends Jan 31 so backend aligns nextDate=Feb 28 and keeps anchor 31
      vi.setSystemTime(new Date(2026, 1, 5, 12))
      setQueries({
        transactionData: endOfMonthCharges(['2026-01-31', '2025-12-31', '2025-11-30']),
      })
      renderPage()
      await user.click(screen.getByRole('button', { name: 'Agregarla' }))
      await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledTimes(2))
      expect(vi.mocked(api.createRecurringTransaction).mock.calls[1][0].startDate).toBe(
        '2026-01-31',
      )
      cleanup()

      // Charged Jan 31, today is Mar 1 -> jumps from original date to Mar 31 (never Mar 28)
      vi.setSystemTime(new Date(2026, 2, 1, 12))
      setQueries({
        transactionData: endOfMonthCharges(['2026-01-31', '2025-12-31', '2025-11-30']),
      })
      renderPage()
      await user.click(screen.getByRole('button', { name: 'Agregarla' }))
      await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledTimes(3))
      expect(vi.mocked(api.createRecurringTransaction).mock.calls[2][0].startDate).toBe(
        '2026-03-31',
      )
      cleanup()

      // M3 partial failure: if anchor realignment PUT fails, warn user to review start date
      vi.setSystemTime(new Date(2026, 0, 31, 12))
      vi.mocked(api.updateRecurringTransaction).mockRejectedValueOnce(new Error('network'))
      useToastStore.getState().dismiss()
      setQueries({
        transactionData: endOfMonthCharges(['2026-01-31', '2025-12-31', '2025-11-30']),
      })
      renderPage()
      await user.click(screen.getByRole('button', { name: 'Agregarla' }))
      await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledTimes(4))
      await waitFor(() => {
        expect(useToastStore.getState().current?.message).toMatch(/revisa la fecha.*31/i)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces inline error inside suggestion card when Agregarla fails (B2-4)', async () => {
    const user = userEvent.setup()
    vi.mocked(api.createRecurringTransaction).mockRejectedValueOnce(new Error('offline'))
    const now = new Date()
    const repeatedCharges: Transaction[] = [0, 1, 2].map((monthsAgo, i) => ({
      id: `tx-fail-${i}`,
      accountId: 'acct-1',
      type: 'expense',
      amount: 59_900,
      categoryId: 'cat-1',
      date: makePastMonthlyDate(now, monthsAgo, 3),
      description: 'Gimnasio Mensual',
      merchant: 'Gimnasio',
      isReconciled: false,
      createdAt: makePastMonthlyDate(now, monthsAgo, 3),
    }))
    setQueries({ transactionData: repeatedCharges })
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregarla' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo agregar la suscripción. Intenta de nuevo.',
    )
    expect(screen.getByText('Gimnasio se repite cada mes')).toBeInTheDocument()
  })

  it('allows dismissing a detected suggestion', async () => {
    const user = userEvent.setup()
    const now = new Date()
    const repeatedCharges: Transaction[] = [0, 1, 2].map((monthsAgo, i) => ({
      id: `tx-dismiss-${i}`,
      accountId: 'acct-1',
      type: 'expense',
      amount: 59_900,
      categoryId: 'cat-1',
      date: makePastMonthlyDate(now, monthsAgo, 3),
      description: 'Gimnasio Mensual',
      merchant: 'Gimnasio',
      isReconciled: false,
      createdAt: makePastMonthlyDate(now, monthsAgo, 3),
    }))
    setQueries({ transactionData: repeatedCharges })
    renderPage()

    expect(screen.getByText('Gimnasio se repite cada mes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ignorar' }))
    expect(screen.queryByText('Gimnasio se repite cada mes')).not.toBeInTheDocument()
  })

  it('detects suggestions across the year boundary on Jan 1 and schedules the upcoming Jan charge', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2027, 0, 1, 0, 15))
    const user = userEvent.setup()
    const repeatedCharges: Transaction[] = ['2026-12-03', '2026-11-03', '2026-10-03'].map(
      (date, i) => ({
        id: `tx-newyear-${i}`,
        accountId: 'acct-1',
        type: 'expense',
        amount: 59_900,
        categoryId: 'cat-1',
        date,
        description: 'Gimnasio Mensual',
        merchant: 'Gimnasio',
        isReconciled: false,
        createdAt: date,
      }),
    )
    setQueries({ transactionData: repeatedCharges })
    renderPage()

    expect(screen.getByText('Gimnasio se repite cada mes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Agregarla' }))
    await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createRecurringTransaction).mock.calls[0][0].startDate).toBe('2027-01-03')
  })

  it('excludes MSI installments and loan payments from recurring suggestions (B2-1)', () => {
    const now = new Date()
    const msiInstallments: Transaction[] = [0, 1, 2].map((monthsAgo, i) => ({
      id: `msi-${i}`,
      accountId: 'acct-1',
      type: 'expense',
      amount: 75_000,
      categoryId: 'cat-1',
      date: makePastMonthlyDate(now, monthsAgo, 5),
      description: 'Tele 4K (1/12)',
      merchant: 'Liverpool',
      msiPurchaseId: 'msi-purchase-1',
      isReconciled: false,
      createdAt: makePastMonthlyDate(now, monthsAgo, 5),
    }))
    const loanInstallments: Transaction[] = [0, 1, 2].map((monthsAgo, i) => ({
      id: `loan-tx-${i}`,
      accountId: 'acct-1',
      type: 'expense',
      amount: 640_428,
      categoryId: 'cat-1',
      date: makePastMonthlyDate(now, monthsAgo, 13),
      description: `KIA K4 Hatchback 2027 — mensualidad ${i + 1}`,
      merchant: 'Inbursa',
      isReconciled: false,
      createdAt: makePastMonthlyDate(now, monthsAgo, 13),
    }))
    setQueries({ transactionData: [...msiInstallments, ...loanInstallments] })
    renderPage()

    expect(screen.queryByText(/se repite cada mes/)).not.toBeInTheDocument()
  })

  it('creates a monthly subscription and refreshes recurring transaction data', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Agregar suscripción' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar suscripción' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Descripción' }), '  Música  ')
    await user.type(within(dialog).getByRole('textbox', { name: 'Comercio' }), 'Spotify')
    await user.type(within(dialog).getByRole('textbox', { name: 'Monto' }), '129.50')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Categoría' }), 'cat-1')
    await user.clear(within(dialog).getByLabelText('Inicio'))
    await user.type(within(dialog).getByLabelText('Inicio'), '2026-08-15')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar' }))

    await waitFor(() => expect(api.createRecurringTransaction).toHaveBeenCalledOnce())
    expect(vi.mocked(api.createRecurringTransaction).mock.calls[0][0]).toEqual({
      accountId: 'acct-1',
      categoryId: 'cat-1',
      description: 'Música',
      merchant: 'Spotify',
      amount: 12_950,
      frequency: 'monthly',
      startDate: '2026-08-15',
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recurring-transactions'] })
  })

  it('edits every user-controlled field after expanding a subscription row', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: /Membresía del gym/i }))
    await user.click(screen.getByRole('button', { name: 'Editar Membresía del gym' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar suscripción' })
    const description = within(dialog).getByRole('textbox', { name: 'Descripción' })
    const amount = within(dialog).getByRole('textbox', { name: 'Monto' })
    await user.clear(description)
    await user.type(description, '  Gym premium  ')
    await user.clear(amount)
    await user.type(amount, '999.50')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Categoría' }), '')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Frecuencia' }), 'yearly')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Estado' }), 'inactive')
    await user.clear(within(dialog).getByLabelText('Inicio'))
    await user.type(within(dialog).getByLabelText('Inicio'), '2026-09-15')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(api.updateRecurringTransaction).toHaveBeenCalledOnce())
    expect(api.updateRecurringTransaction).toHaveBeenCalledWith('recurring-1', {
      accountId: 'acct-1',
      categoryId: null,
      description: 'Gym premium',
      merchant: 'Gym',
      amount: 99_950,
      frequency: 'yearly',
      startDate: '2026-09-15',
      isActive: false,
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recurring-transactions'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('requires destructive confirmation before deleting a subscription', async () => {
    const user = userEvent.setup()
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: /Membresía del gym/i }))
    await user.click(screen.getByRole('button', { name: 'Eliminar Membresía del gym' }))
    expect(api.deleteRecurringTransaction).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Eliminar suscripción' })
    expect(dialog).toHaveTextContent('Los movimientos ya registrados se conservarán')
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar suscripción' }))

    await waitFor(() => expect(api.deleteRecurringTransaction).toHaveBeenCalledWith('recurring-1'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recurring-transactions'] })
  })

  it('renders loading and query-error states without false empty data or dead create button, and degrades on secondary errors (B1)', async () => {
    const user = userEvent.setup()
    vi.mocked(useRecurringTransactions).mockReturnValue({
      data: undefined,
      isLoading: true,
    } as ReturnType<typeof useRecurringTransactions>)
    renderPage()

    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.queryByText('Sin suscripciones registradas')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Agregar suscripción' })).not.toBeInTheDocument()
    cleanup()

    const refetch = vi.fn()
    vi.mocked(useRecurringTransactions).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as unknown as ReturnType<typeof useRecurringTransactions>)
    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar las suscripciones')
    expect(screen.queryByRole('button', { name: 'Agregar suscripción' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetch).toHaveBeenCalledOnce()
    cleanup()

    // Secondary failure (accounts/categories) must NOT hide loaded subscriptions or switches
    const refetchAccounts = vi.fn()
    setQueries()
    vi.mocked(useAccounts).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: refetchAccounts,
    } as unknown as ReturnType<typeof useAccounts>)
    renderPage()

    expect(screen.getByText('Membresía del gym')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Membresía del gym' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar cuentas o categorías.',
    )
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetchAccounts).toHaveBeenCalledOnce()
  })
})
