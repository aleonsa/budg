import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAccounts, useCategories } from '@/hooks/useQueries'
import { loanApi, type Loan, type LoanPayment } from '@/lib/api/loans'
import LoansPage from './LoansPage'
import type { Category } from '@/types'

vi.mock('@/hooks/useQueries', () => ({ useAccounts: vi.fn(), useCategories: vi.fn() }))
vi.mock('@/lib/api/loans', () => ({
  loanApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    pay: vi.fn(),
    extra: vi.fn(),
    reconcile: vi.fn(),
    undo: vi.fn(),
    calculate: vi.fn(),
  },
}))

const loan: Loan = {
  id: 'loan-1',
  accountId: 'acct-1',
  description: 'K4',
  lender: 'Inbursa',
  principalCents: 27690000,
  remainingCents: 27690000,
  annualRateBps: 1373,
  monthlyPaymentCents: 640428,
  termMonths: 60,
  dayOfMonth: 13,
  startDate: '2026-12-13',
  status: 'active',
}
const payment: LoanPayment = {
  id: 'payment-1',
  loanId: loan.id,
  sequence: 1,
  dueDate: '2026-12-13',
  principalCents: 323608,
  interestCents: 316820,
  totalCents: 640428,
  status: 'pending',
  createdAt: '2026-10-14T10:00:00Z',
}

function renderPage(path = '/loans') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/loans" element={<LoansPage />} />
          <Route path="/loans/:loanId" element={<LoansPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useAccounts).mockReturnValue({
    data: [
      {
        id: 'acct-1',
        name: 'Platinum',
        type: 'debit',
        currency: 'MXN',
        isActive: true,
        balanceTrackingEnabled: true,
      },
    ],
    isLoading: false,
  } as ReturnType<typeof useAccounts>)
  vi.mocked(useCategories).mockReturnValue({
    data: [] as Category[],
    isLoading: false,
  } as ReturnType<typeof useCategories>)
  vi.mocked(loanApi.list).mockResolvedValue([loan])
  vi.mocked(loanApi.get).mockResolvedValue({ loan, payments: [payment] })
  vi.mocked(loanApi.create).mockResolvedValue(loan)
  vi.mocked(loanApi.pay).mockResolvedValue({ ...payment, status: 'paid' })
  vi.mocked(loanApi.extra).mockResolvedValue(undefined)
  vi.mocked(loanApi.reconcile).mockResolvedValue({ ...payment, status: 'adjustment' })
  vi.mocked(loanApi.calculate).mockResolvedValue({
    interestSavedCents: 10000,
    monthsSaved: 2,
    newPayoffDate: '2031-09-13',
    estimated: true,
    schedule: [],
  })
})
afterEach(cleanup)

describe('LoansPage', () => {
  it('creates only loan terms using the vehicle-only quotation preset', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Nuevo préstamo' }))
    await user.click(screen.getByRole('button', { name: 'Usar cotización K4' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() =>
      expect(loanApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 'acct-1',
          principalCents: 27690000,
          annualRateBps: 1373,
          monthlyPaymentCents: 640428,
          startDate: '2026-12-13',
          termMonths: 60,
        }),
        expect.any(String),
      ),
    )
    expect(loanApi.pay).not.toHaveBeenCalled()
    expect(loanApi.extra).not.toHaveBeenCalled()
  })

  it('keeps insurance and total charge separate from capital applied', async () => {
    const user = userEvent.setup()
    renderPage('/loans/loan-1')
    await user.click(await screen.findByRole('button', { name: 'Registrar el pago de diciembre' }))
    const panel = screen.getByRole('dialog')
    const total = within(panel).getByLabelText(
      'Total real cobrado (incluye seguros / otros cargos)',
    )
    await user.clear(total)
    await user.type(total, '6741.18')
    await user.click(within(panel).getByRole('button', { name: 'Guardar' }))
    await waitFor(() =>
      expect(loanApi.pay).toHaveBeenCalledWith(
        loan.id,
        payment.id,
        expect.objectContaining({
          paidTotalCents: 674118,
          paidPrincipalCents: 323608,
          paidInterestCents: 316820,
        }),
      ),
    )
  })

  it('simulates without recording an expense or prepayment', async () => {
    const user = userEvent.setup()
    renderPage('/loans/loan-1')
    const amount = await screen.findByLabelText('Monto (MXN)')
    await user.type(amount, '10000')
    await user.click(screen.getByRole('button', { name: 'Simular' }))
    await screen.findByText('Interés estimado ahorrado')
    expect(loanApi.calculate).toHaveBeenCalledWith(
      loan.id,
      expect.objectContaining({ amountCents: 1000000 }),
    )
    expect(loanApi.extra).not.toHaveBeenCalled()
    expect(loanApi.pay).not.toHaveBeenCalled()
    await user.clear(amount)
    expect(screen.queryByText('Interés estimado ahorrado')).not.toBeInTheDocument()
  })

  it('renders the interactive SVG balance curve, previews slider prepayment, and confirms via dialog', async () => {
    const user = userEvent.setup()
    renderPage('/loans/loan-1')

    expect(await screen.findByText('Te falta pagar')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Curva de saldo con y sin abono' })).toBeInTheDocument()
    expect(screen.getByText('Tus pagos')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Desliza para simular' })).toBeDisabled()

    const slider = screen.getByRole('slider', { name: 'Abono a capital' })
    fireEvent.change(slider, { target: { value: '25000' } })
    expect(loanApi.extra).not.toHaveBeenCalled()

    const applyButton = screen.getByRole('button', { name: 'Abonar $25,000' })
    expect(applyButton).toBeEnabled()
    await user.click(applyButton)

    const dialog = screen.getByRole('dialog', { name: 'Aportación a capital' })
    expect(within(dialog).getByLabelText('Monto aplicado íntegramente a capital')).toHaveValue(
      25000,
    )
    expect(loanApi.extra).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))
    await waitFor(() =>
      expect(loanApi.extra).toHaveBeenCalledWith(
        loan.id,
        expect.objectContaining({ amountCents: 2_500_000 }),
        expect.any(String),
      ),
    )
  })

  it('caps slider at remaining balance below $1,000, allows exact payoff, propagates simulated date, and keeps Nuevo préstamo in detail (B2-7, B2-8, B2-9)', async () => {
    const user = userEvent.setup()
    const smallLoan: Loan = { ...loan, remainingCents: 85_050 }
    vi.mocked(loanApi.get).mockResolvedValue({ loan: smallLoan, payments: [payment] })
    renderPage('/loans/loan-1')

    // B2-7: dragging to max settles exact $850.50 without exceeding debt
    const slider = await screen.findByRole('slider', { name: 'Abono a capital' })
    expect(screen.getByRole('button', { name: 'Nuevo préstamo' })).toBeInTheDocument()
    fireEvent.change(slider, { target: { value: slider.getAttribute('max')! } })
    const applyBtn = screen.getByRole('button', { name: 'Abonar $850.50' })
    expect(applyBtn).toBeEnabled()

    // M1: future simulated date must NOT carry over to the real prepayment dialog (defaults to today)
    const simDate = screen.getByLabelText('Fecha de aportación')
    fireEvent.change(simDate, { target: { value: '2099-03-15' } })
    await user.click(applyBtn)

    const dialog = screen.getByRole('dialog', { name: 'Aportación a capital' })
    expect(within(dialog).getByLabelText('Monto aplicado íntegramente a capital')).toHaveValue(
      850.5,
    )
    expect(within(dialog).getByLabelText('Fecha')).not.toHaveValue('2099-03-15')
  })

  it('shows a retryable error state when loan detail fails to load without calling list or stacking content (B1)', async () => {
    const user = userEvent.setup()
    vi.mocked(loanApi.get)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        loan,
        payments: [payment],
      })
    renderPage('/loans/loan-1')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudieron cargar los préstamos o cuentas.',
    )
    expect(loanApi.list).not.toHaveBeenCalled()
    expect(screen.queryByText('Te falta pagar')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Te falta pagar')).toBeInTheDocument()
  })

  it('keeps loans list visible with an inline retry banner when secondary accounts query fails (B1)', async () => {
    const user = userEvent.setup()
    const refetchAccounts = vi.fn()
    vi.mocked(useAccounts).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: refetchAccounts,
    } as unknown as ReturnType<typeof useAccounts>)
    renderPage('/loans')

    expect(await screen.findByText('K4')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar las cuentas de pago.',
    )
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetchAccounts).toHaveBeenCalledOnce()
  })
})
