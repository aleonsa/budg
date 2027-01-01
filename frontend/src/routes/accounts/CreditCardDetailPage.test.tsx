import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { Account, CreditCardStatement, MSIPurchase, Transaction } from '@/types'
import CreditCardDetailPage from './CreditCardDetailPage'

const state = vi.hoisted(() => ({
  today: '2026-07-22',
  accounts: [] as Account[],
  transactions: [] as Transaction[],
  statements: [] as CreditCardStatement[],
  msi: [] as MSIPurchase[],
  invalidate: vi.fn(),
}))

vi.mock('@/lib/date', () => ({ today: () => state.today }))

vi.mock('@/hooks/useQueries', () => ({
  useAccounts: () => ({ data: state.accounts, isLoading: false, isError: false }),
  useTransactions: () => ({ data: state.transactions, isLoading: false, isError: false }),
  useCreditCardStatements: () => ({ data: state.statements, isLoading: false, isError: false }),
  useCategories: () => ({ data: [], isLoading: false, isError: false }),
  useMSIPurchases: () => ({ data: state.msi, isLoading: false, isError: false }),
}))

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate }),
  useMutation: (options: {
    mutationFn: (value?: unknown) => Promise<unknown>
    onSuccess?: () => void
  }) => {
    const [isPending, setIsPending] = useState(false)
    const [error, setError] = useState<Error | null>(null)
    return {
      isPending,
      error,
      reset: () => setError(null),
      mutate: (value?: unknown) => {
        setIsPending(true)
        void options.mutationFn(value).then(
          () => {
            options.onSuccess?.()
            setIsPending(false)
          },
          (cause) => {
            setError(cause instanceof Error ? cause : new Error(String(cause)))
            setIsPending(false)
          },
        )
      },
    }
  },
}))

vi.mock('@/lib/api', () => ({
  api: {
    confirmCreditCardStatement: vi.fn(),
    enableBalanceTracking: vi.fn(),
    reconcileBalance: vi.fn(),
    createTransaction: vi.fn(),
    updateAccount: vi.fn(),
  },
}))

const credit: Account = {
  id: 'credit-1',
  name: 'Tarjeta Oro',
  type: 'credit',
  institution: 'Banamex',
  last4: '2222',
  currency: 'MXN',
  creditLimit: 100_000,
  availableCredit: 20_000,
  statementCutDay: 12,
  paymentDueDay: 28,
  balanceTrackingEnabled: false,
  isActive: true,
}

const debit: Account = {
  id: 'debit-1',
  name: 'Nómina',
  type: 'debit',
  institution: 'BBVA',
  last4: '1111',
  currency: 'MXN',
  balance: 50_000,
  balanceTrackingEnabled: false,
  isActive: true,
}

const transaction = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  accountId: 'credit-1',
  type: 'expense',
  amount: 12_500,
  categoryId: null,
  date: '2026-07-20',
  description: 'Supermercado',
  affectsBalance: true,
  isReconciled: true,
  createdAt: '2026-07-20',
  ...overrides,
})

const statement: CreditCardStatement = {
  id: 'statement-1',
  accountId: 'credit-1',
  cycleStartDate: '2026-06-13',
  cycleEndDate: '2026-07-12',
  paymentDueDate: '2026-07-28',
  statementBalance: 40_000,
  minimumPayment: 4_000,
  paidAmount: 10_000,
  status: 'partial',
  confirmedAt: '2026-07-13T00:00:00Z',
}

const msiPurchase = (overrides: Partial<MSIPurchase> = {}): MSIPurchase => ({
  id: 'msi-1',
  accountId: 'credit-1',
  description: 'Laptop',
  merchant: 'Tienda Tech',
  totalAmount: 24_000,
  installmentAmount: 2_000,
  installmentCount: 12,
  installmentsPaid: 3,
  startDate: '2026-04-01',
  nextInstallmentDate: '2026-08-15',
  categoryId: null,
  status: 'active',
  ...overrides,
})

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/accounts/credit-1']}>
      <Routes>
        <Route path="/accounts/:accountId" element={<CreditCardDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

async function flushMutation() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('CreditCardDetailPage', () => {
  beforeEach(() => {
    state.today = '2026-07-22'
    state.accounts = [credit, debit]
    state.transactions = [
      transaction({}),
      transaction({ id: 'previous', date: '2026-07-01', amount: 30_000 }),
      transaction({
        id: 'cash-advance',
        type: 'transfer',
        amount: 5_000,
        transferToAccountId: 'debit-1',
        description: 'Disposición de efectivo',
      }),
      transaction({
        id: 'future',
        date: '2026-08-01',
        amount: 99_900,
        description: 'Compra futura',
      }),
    ]
    state.statements = []
    state.msi = []
    state.invalidate.mockReset()
    vi.mocked(api.confirmCreditCardStatement).mockReset().mockResolvedValue(statement)
    vi.mocked(api.enableBalanceTracking).mockReset().mockResolvedValue(credit)
    vi.mocked(api.reconcileBalance).mockReset().mockResolvedValue(credit)
    vi.mocked(api.createTransaction)
      .mockReset()
      .mockResolvedValue(transaction({ type: 'transfer' }))
    vi.mocked(api.updateAccount).mockReset().mockResolvedValue()
  })

  it('shows debt, open-cycle purchases, and Budg estimate for last cut', () => {
    renderPage()

    expect(screen.getByRole('heading', { name: 'Tarjeta Oro' })).toBeInTheDocument()
    expect(screen.getByText('Debes hoy').nextElementSibling).toHaveTextContent('$800.00')
    expect(screen.getByText('Saldo estimado al corte').previousElementSibling).toHaveTextContent(
      '$175.00',
    )
    expect(screen.getByText('Compras netas al momento: $175.00')).toBeInTheDocument()
    expect(screen.getByText(/Estimación de budg · \$300\.00/)).toBeInTheDocument()
    expect(screen.getByText('Saldo automático pendiente')).toBeInTheDocument()
    expect(screen.queryByText('Compra futura')).not.toBeInTheDocument()
    expect(
      within(screen.getByText('Disposición de efectivo').closest('button')!).getByText('$50.00'),
    ).toBeInTheDocument()
  })

  it('warns prominently when the last cut passed without confirmation', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Corte del 12 jul 2026 sin confirmar')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Confirmar ahora' }))
    expect(screen.getByRole('dialog', { name: 'Confirmar estado de cuenta' })).toBeInTheDocument()
  })

  it('adds unpaid statement remainder to the next statement estimate', () => {
    state.statements = [statement]

    renderPage()

    expect(screen.getByText('Saldo estimado al corte').previousElementSibling).toHaveTextContent(
      '$475.00',
    )
    expect(
      screen.getByText('Compras del ciclo $175.00 + saldo anterior $300.00'),
    ).toBeInTheDocument()
  })

  it('subtracts an unallocated payment before carrying the previous statement balance', () => {
    state.transactions.push(
      transaction({
        id: 'card-payment',
        accountId: 'debit-1',
        type: 'transfer',
        amount: 20_000,
        transferToAccountId: 'credit-1',
        description: 'Abono a tarjeta',
      }),
    )
    state.statements = [statement]

    renderPage()

    expect(screen.getByText('Saldo estimado al corte').previousElementSibling).toHaveTextContent(
      '$275.00',
    )
    expect(
      screen.getByText('Compras del ciclo -$25.00 + saldo anterior $300.00'),
    ).toBeInTheDocument()
    expect(screen.getByText('Abono a tarjeta')).toBeInTheDocument()
    expect(screen.getByText('+$200.00')).toBeInTheDocument()
  })

  it('flags overdue statements with a red banner and payment action', async () => {
    state.statements = [{ ...statement, status: 'overdue' }]
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Pago vencido · corte 12 jul 2026')).toBeInTheDocument()
    expect(screen.queryByText(/sin confirmar/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Pagar ahora' }))
    expect(screen.getByRole('dialog', { name: 'Pagar tarjeta' })).toBeInTheDocument()
  })

  it('shows MSI purchases with segmented progress and allows collapsing', async () => {
    state.msi = [
      msiPurchase({}),
      msiPurchase({ id: 'msi-2', description: 'Celular', installmentAmount: 8_000 }),
    ]
    const user = userEvent.setup()
    renderPage()

    const toggle = screen.getByRole('button', { name: /Mostrar MSI de Tarjeta Oro/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Laptop')).toBeInTheDocument()
    expect(screen.getByText('Celular')).toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Laptop')).not.toBeInTheDocument()
  })

  it('confirms previous statement against bank amount', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Confirmar estado' }))
    const dialog = screen.getByRole('dialog', { name: 'Confirmar estado de cuenta' })
    const balance = within(dialog).getByRole('textbox', {
      name: 'Saldo para no generar intereses',
    })
    expect(balance).toHaveValue('300')
    await user.clear(balance)
    await user.type(balance, '425.50')
    await user.click(within(dialog).getByRole('button', { name: 'Confirmar saldo' }))
    await flushMutation()

    expect(api.confirmCreditCardStatement).toHaveBeenCalledWith('credit-1', {
      cycleStartDate: '2026-06-13',
      cycleEndDate: '2026-07-12',
      paymentDueDate: '2026-07-28',
      statementBalance: 42_550,
      minimumPayment: undefined,
    })
  })

  it('rejects an empty bank statement balance', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Confirmar estado' }))
    const dialog = screen.getByRole('dialog', { name: 'Confirmar estado de cuenta' })
    const balance = within(dialog).getByRole('textbox', {
      name: 'Saldo para no generar intereses',
    })
    await user.clear(balance)
    await user.click(within(dialog).getByRole('button', { name: 'Confirmar saldo' }))

    expect(within(dialog).getByRole('alert')).toHaveTextContent('Ingresa un saldo válido')
    expect(api.confirmCreditCardStatement).not.toHaveBeenCalled()
  })

  it('rejects a malformed optional minimum payment', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Confirmar estado' }))
    const dialog = screen.getByRole('dialog', { name: 'Confirmar estado de cuenta' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Pago mínimo (opcional)' }), 'x')
    await user.click(within(dialog).getByRole('button', { name: 'Confirmar saldo' }))

    expect(within(dialog).getByRole('alert')).toHaveTextContent('Ingresa un saldo válido')
    expect(api.confirmCreditCardStatement).not.toHaveBeenCalled()
  })

  it('activates credit tracking with available credit, not current debt', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Activar con saldo actual' }))
    await flushMutation()

    expect(api.enableBalanceTracking).toHaveBeenCalledWith('credit-1', 20_000)
  })

  it('lets user pick Mínimo, Sin intereses, or Todo and sends idempotent payment transfer', async () => {
    state.statements = [{ ...statement, paidAmount: 1_000 }]
    state.accounts = [
      { ...credit, balanceTrackingEnabled: true },
      { ...debit, balanceTrackingEnabled: true },
    ]
    const user = userEvent.setup()
    renderPage()

    // Switch to Mínimo ($40 - $10 already paid = $30.00) and verify explanation + button label
    await user.click(screen.getByRole('button', { name: /Mínimo/ }))
    expect(
      screen.getByText('Evitas el recargo, pero el resto genera intereses.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Registrar pago de $30.00' })).toBeInTheDocument()

    // Switch back to Sin intereses ($390.00) and pay
    await user.click(screen.getByRole('button', { name: /Sin intereses/ }))
    await user.click(screen.getByRole('button', { name: 'Registrar pago de $390.00' }))
    const dialog = screen.getByRole('dialog', { name: 'Pagar tarjeta' })
    expect(within(dialog).getByRole('textbox', { name: 'Monto' })).toHaveValue('390')
    await user.click(within(dialog).getByRole('button', { name: 'Registrar pago' }))
    await flushMutation()

    expect(api.enableBalanceTracking).not.toHaveBeenCalled()
    expect(api.createTransaction).toHaveBeenCalledWith(
      {
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
        type: 'transfer',
        amount: 39_000,
        categoryId: null,
        date: '2026-07-22',
        description: 'Pago Tarjeta Oro',
        affectsBalance: true,
      },
      { idempotencyKey: expect.any(String) },
    )
  })

  it('reconciles entered debt as available credit', async () => {
    state.accounts = [
      { ...credit, balanceTrackingEnabled: true },
      { ...debit, balanceTrackingEnabled: true },
    ]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Conciliar deuda' }))
    const dialog = screen.getByRole('dialog', { name: 'Conciliar deuda' })
    const debt = within(dialog).getByRole('textbox', { name: 'Deuda actual' })
    await user.clear(debt)
    await user.type(debt, '1250')
    await user.click(within(dialog).getByRole('button', { name: 'Conciliar' }))
    await flushMutation()

    expect(api.reconcileBalance).toHaveBeenCalledWith('credit-1', -25_000)
  })

  it('opens PDF statement reconciliation even before balance tracking is enabled', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Comparar con el PDF del banco/ }))
    const dialog = screen.getByRole('dialog', { name: 'Comparar con el banco' })
    expect(within(dialog).getByLabelText('Estado de cuenta (PDF)')).toBeInTheDocument()
  })

  it('omits empty last4 cleanly in header and edits card from Editar tarjeta button', async () => {
    state.accounts = [{ ...credit, last4: '', institution: 'Banamex' }, debit]
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Banamex')).toBeInTheDocument()
    expect(screen.queryByText(/••/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Editar tarjeta' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Últimos 4 (opcional)' }), '9988')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenCalledWith(
      'credit-1',
      expect.objectContaining({ last4: '9988' }),
    )
  })

  it('A3-1: paying Todo sends a single linked transfer and subtracts overpayment excess from open-cycle estimate', async () => {
    state.statements = [statement] // statementBalance = $400, paidAmount = $100 -> remainder = $300
    state.accounts = [
      { ...credit, balanceTrackingEnabled: true }, // total debt = $800 (80_000)
      { ...debit, balanceTrackingEnabled: true },
    ]
    const user = userEvent.setup()
    const { unmount } = renderPage()

    await user.click(screen.getByRole('button', { name: /Todo/ }))
    await user.click(screen.getByRole('button', { name: 'Registrar pago de $800.00' }))
    const dialog = screen.getByRole('dialog', { name: 'Pagar tarjeta' })
    expect(within(dialog).getByRole('textbox', { name: 'Monto' })).toHaveValue('800')
    await user.click(within(dialog).getByRole('button', { name: 'Registrar pago' }))
    await flushMutation()

    // Single transfer matching bank PDF 1-to-1 (no split, no partial failure)
    expect(api.createTransaction).toHaveBeenCalledTimes(1)
    expect(api.createTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        creditCardStatementId: 'statement-1',
        amount: 80_000,
        type: 'transfer',
        description: 'Pago Tarjeta Oro',
      }),
      { idempotencyKey: expect.any(String) },
    )
    unmount()

    // After server records that single $800 payment linked to statement-1:
    // paidAmount = 90_000 ($500 excess over $400), debt = $0 -> open-cycle estimate drops from $175 to $0.00
    state.accounts = [
      { ...credit, availableCredit: 100_000, balanceTrackingEnabled: true },
      { ...debit, balanceTrackingEnabled: true },
    ]
    state.statements = [{ ...statement, paidAmount: 90_000, status: 'paid' }]
    state.transactions.push(
      transaction({
        id: 'pay-all-1',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
        type: 'transfer',
        amount: 80_000,
        date: '2026-07-22',
        description: 'Pago Tarjeta Oro',
      }),
    )

    renderPage()
    expect(screen.getByText('Debes hoy').nextElementSibling).toHaveTextContent('$0.00')
    expect(screen.getByText('Saldo estimado al corte').previousElementSibling).toHaveTextContent(
      '$0.00',
    )
  })

  it('A3-2: still allows paying open-cycle debt when the latest statement is already paid', async () => {
    state.statements = [{ ...statement, status: 'paid', paidAmount: 40_000 }]
    state.accounts = [
      { ...credit, balanceTrackingEnabled: true }, // currentDebt = $800
      { ...debit, balanceTrackingEnabled: true },
    ]
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Corte pagado')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Pagar tarjeta' }))
    const dialog = screen.getByRole('dialog', { name: 'Pagar tarjeta' })
    expect(within(dialog).getByRole('combobox', { name: 'Aplicar al estado' })).toHaveValue('')
    expect(within(dialog).getByRole('textbox', { name: 'Monto' })).toHaveValue('800')
  })

  it('A3-4 & A3-5: subtracts post-cut payments from unconfirmed estimate and paid amount from minimum', () => {
    // Unconfirmed cut with $300 estimate + $300 unallocated payment after cut -> $0.00 remaining, button disabled
    state.accounts = [
      { ...credit, balanceTrackingEnabled: true },
      { ...debit, balanceTrackingEnabled: true },
    ]
    state.transactions.push(
      transaction({
        id: 'pay-after-cut',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        type: 'transfer',
        amount: 30_000,
        date: '2026-07-15',
        description: 'Pago previo',
      }),
    )
    const { unmount } = renderPage()

    const payBtn = screen.getByRole('button', { name: 'Registrar pago de $0.00' })
    expect(payBtn).toBeDisabled()
    unmount()

    // Confirmed statement with minimum $40 and $100 already paid -> minimum remaining is $0
    state.statements = [statement] // minimumPayment: 4_000, paidAmount: 10_000
    renderPage()
    expect(screen.getByRole('button', { name: /Mínimo/ })).toHaveTextContent('$0')
  })

  it('keeps previousEstimate at $0.00 after crossing cut day when Todo overpaid the prior statement', () => {
    // Day after next cut (2026-08-12 -> now 2026-08-13), before Aug 12 statement is confirmed:
    // Jul 12 statement ($400) had $100 earlier + $800 "Todo" payment on Jul 22 ($500 excess),
    // covering $500 of Jul 13..Aug 12 purchases. Debt is $0.00 and previousEstimate must be $0.00.
    state.today = '2026-08-13'
    state.accounts = [
      { ...credit, availableCredit: 100_000, balanceTrackingEnabled: true },
      { ...debit, balanceTrackingEnabled: true },
    ]
    state.statements = [{ ...statement, paidAmount: 90_000, status: 'paid' }]
    state.transactions = [
      transaction({
        id: 'buy-jul20',
        amount: 50_000,
        date: '2026-07-20',
        description: 'Compra julio',
      }),
      transaction({
        id: 'pay-all-jul22',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
        type: 'transfer',
        amount: 80_000,
        date: '2026-07-22',
        description: 'Pago Tarjeta Oro',
      }),
    ]

    renderPage()

    expect(screen.getByText('Debes hoy').nextElementSibling).toHaveTextContent('$0.00')
    expect(screen.getByText(/Estimación de budg · \$0\.00/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Registrar pago de $0.00' })).toBeDisabled()
  })
})
