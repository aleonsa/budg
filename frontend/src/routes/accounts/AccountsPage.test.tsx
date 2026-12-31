import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account, Category, CreditCardStatement, MSIPurchase, Transaction } from '@/types'
import { api } from '@/lib/api'
import AccountsPage from './AccountsPage'

const state = vi.hoisted(() => ({
  accounts: { data: [] as Account[], isLoading: false, isError: false },
  msi: { data: [] as MSIPurchase[], isLoading: false, isError: false },
  categories: { data: [] as Category[], isLoading: false, isError: false },
  transactions: { data: [] as Transaction[], isLoading: false, isError: false },
  statements: {} as Record<
    string,
    { data: CreditCardStatement[]; isLoading: boolean; isError: boolean }
  >,
  invalidate: vi.fn(),
  reset: vi.fn(),
  payloads: [] as unknown[],
}))

vi.mock('@/lib/date', async () => ({
  ...(await vi.importActual<typeof import('@/lib/date')>('@/lib/date')),
  today: () => '2026-07-22',
}))

vi.mock('@/hooks/useQueries', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useQueries')>('@/hooks/useQueries')
  return {
    ...actual,
    useAccounts: () => state.accounts,
    useMSIPurchases: () => state.msi,
    useCategories: () => state.categories,
    useTransactions: () => state.transactions,
    useCreditCardStatements: (accountId: string) =>
      state.statements[accountId] ?? { data: [], isLoading: false, isError: false },
    useYieldReconciliations: () => ({ data: [], isLoading: false, isError: false }),
    useSavingsGoals: () => ({ data: [], isLoading: false, isError: false }),
  }
})

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate }),
  useMutation: (options: { mutationFn?: (payload: never) => unknown; onSuccess?: () => void }) => {
    const [isPending, setIsPending] = useState(false)
    const [error, setError] = useState<Error | null>(null)
    const mutate = (payload: unknown, callbacks?: { onSuccess?: () => void }) => {
      state.payloads.push(payload)
      setIsPending(true)
      setError(null)
      void (async () => {
        try {
          await options.mutationFn?.(payload as never)
          options.onSuccess?.()
          callbacks?.onSuccess?.()
        } catch (cause) {
          setError(cause instanceof Error ? cause : new Error(String(cause)))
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
  api: {
    createAccount: vi.fn(),
    updateAccount: vi.fn(),
    deleteAccount: vi.fn(),
    createMSIPurchase: vi.fn(),
    updateMSIPurchase: vi.fn(),
    deleteMSIPurchase: vi.fn(),
    reconcileYield: vi.fn(),
    undoYieldReconciliation: vi.fn(),
  },
}))

const debit = (overrides: Partial<Account> = {}): Account => ({
  id: 'debit-1',
  name: 'Nómina',
  type: 'debit',
  institution: 'BBVA',
  last4: '1111',
  currency: 'MXN',
  balance: 30_000,
  isActive: true,
  ...overrides,
})

const credit = (overrides: Partial<Account> = {}): Account => ({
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
  isActive: true,
  ...overrides,
})

const msi = (overrides: Partial<MSIPurchase> = {}): MSIPurchase => ({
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

const tx = (overrides: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1',
  accountId: 'credit-1',
  type: 'expense',
  amount: 12_500,
  categoryId: null,
  date: '2026-07-20',
  description: 'Súper',
  affectsBalance: true,
  isReconciled: true,
  createdAt: '2026-07-20',
  ...overrides,
})

const statement = (overrides: Partial<CreditCardStatement> = {}): CreditCardStatement => ({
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
  ...overrides,
})

const expenseCategory = (overrides: Partial<Category> = {}): Category => ({
  id: 'cat-tech',
  name: 'Tecnología',
  kind: 'expense',
  color: 'blue',
  icon: 'Laptop',
  isSystem: false,
  order: 1,
  ...overrides,
  parentId: overrides.parentId ?? null,
})

function renderPage() {
  return render(
    <MemoryRouter>
      <AccountsPage />
    </MemoryRouter>,
  )
}

async function flushMutation() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('AccountsPage', () => {
  beforeEach(() => {
    state.accounts = { data: [], isLoading: false, isError: false }
    state.msi = { data: [], isLoading: false, isError: false }
    state.categories = { data: [], isLoading: false, isError: false }
    state.transactions = { data: [], isLoading: false, isError: false }
    state.statements = {}
    state.invalidate.mockReset()
    state.reset.mockReset()
    state.payloads.length = 0
    vi.mocked(api.createAccount).mockReset()
    vi.mocked(api.updateAccount).mockReset()
    vi.mocked(api.deleteAccount).mockReset()
    vi.mocked(api.createMSIPurchase).mockReset()
    vi.mocked(api.updateMSIPurchase).mockReset()
    vi.mocked(api.deleteMSIPurchase).mockReset()
  })

  it('shows loading until both account and MSI queries settle', () => {
    state.msi.isLoading = true

    renderPage()

    expect(screen.getByRole('heading', { name: 'Cuentas' })).toBeInTheDocument()
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.queryByText('Sin cuentas registradas')).not.toBeInTheDocument()
  })

  it.each(['accounts', 'msi'] as const)(
    'announces a %s query error without rendering false empty data',
    (query) => {
      state[query].isError = true

      renderPage()

      expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar las cuentas')
      expect(screen.queryByText('Sin cuentas registradas')).not.toBeInTheDocument()
      expect(screen.queryByText('Patrimonio estimado')).not.toBeInTheDocument()
    },
  )

  it('creates the first account from the empty-state header action', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Sin cuentas registradas')).toBeInTheDocument()
    expect(
      screen.getByText('Agrega tarjetas de débito o crédito para empezar.'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    expect(screen.getByRole('textbox', { name: 'Nombre' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Saldo inicial' })).toBeInTheDocument()

    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Primera cuenta')
    await user.type(screen.getByRole('textbox', { name: 'Saldo inicial' }), '75.50')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()

    expect(api.createAccount).toHaveBeenCalledWith({
      name: 'Primera cuenta',
      type: 'debit',
      institution: 'Banco',
      last4: '0000',
      currency: 'MXN',
      balance: 7_550,
    })
  })

  it('edits and deletes an MSI purchase from its credit card', async () => {
    state.accounts.data = [credit()]
    state.categories.data = [expenseCategory()]
    state.msi.data = [msi()]
    const user = userEvent.setup()
    renderPage()

    expect(screen.queryByRole('button', { name: 'Registrar MSI' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /1 MSI activo/ }))
    await user.click(screen.getByRole('button', { name: 'Editar MSI Laptop' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar compra a MSI' })
    const description = within(dialog).getByRole('textbox', { name: 'Descripción' })
    expect(description).toHaveValue('Laptop')
    await user.clear(description)
    await user.type(description, 'Laptop Pro')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateMSIPurchase).toHaveBeenCalledWith('msi-1', {
      accountId: 'credit-1',
      categoryId: null,
      description: 'Laptop Pro',
      merchant: 'Tienda Tech',
      totalAmount: 24_000,
      installmentCount: 12,
      startDate: '2026-04-01',
    })

    await user.click(screen.getByRole('button', { name: 'Eliminar MSI Laptop' }))
    const confirmation = screen.getByRole('dialog', { name: 'Eliminar compra a MSI' })
    expect(confirmation).toHaveTextContent('Laptop')
    await user.click(within(confirmation).getByRole('button', { name: 'Eliminar compra' }))
    await flushMutation()

    expect(api.deleteMSIPurchase).toHaveBeenCalledWith('msi-1')
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['msi'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('renders negative net worth, debit share, credit health, and active MSI details', async () => {
    const user = userEvent.setup()
    state.accounts.data = [debit(), credit()]
    state.msi.data = [msi(), msi({ id: 'done', status: 'completed', installmentAmount: 9_999 })]

    renderPage()
    await user.click(screen.getByRole('button', { name: /1 MSI activo/ }))

    expect(screen.getByText('Negativo')).toBeInTheDocument()
    expect(screen.getByText('-$500.00')).toBeInTheDocument()
    expect(screen.getByText('100% del total')).toBeInTheDocument()
    expect(screen.getByText('Alto')).toBeInTheDocument()
    expect(screen.getByText('80% usado')).toBeInTheDocument()
    expect(screen.getByText('Corte')).toHaveTextContent('12')
    expect(screen.getByText('Pago')).toHaveTextContent('28')
    expect(screen.getByText('Laptop')).toBeInTheDocument()
    expect(screen.getAllByText('$20.00/mes')).toHaveLength(3)
    expect(screen.getByText('Carga mensual total').nextElementSibling).toHaveTextContent(
      '$20.00/mes',
    )
    expect(screen.getByText('Compras a MSI').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Uso global').parentElement).toHaveTextContent('80%')
    expect(
      screen.getByRole('progressbar', { name: 'Uso de crédito de Tarjeta Oro' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Cuotas pagadas de Laptop' }),
    ).toBeInTheDocument()
  })

  it('treats zero net worth as non-negative and applies credit utilization boundaries', () => {
    state.accounts.data = [
      debit({ balance: 70_000 }),
      credit({ id: 'moderate', name: 'Moderada', availableCredit: 50_000 }),
      credit({ id: 'healthy', name: 'Saludable card', availableCredit: 80_000 }),
    ]

    renderPage()

    expect(screen.getByText('Positivo')).toBeInTheDocument()
    // Net worth $0.00 plus a $0.00 next-statement estimate per configured card.
    expect(screen.getAllByText('$0.00')).toHaveLength(3)
    expect(screen.getByText('Moderado')).toBeInTheDocument()
    expect(screen.getByText('Saludable')).toBeInTheDocument()
    expect(screen.getByText('50% usado')).toBeInTheDocument()
    expect(screen.getByText('20% usado')).toBeInTheDocument()
    expect(screen.getByText('Uso global').parentElement).toHaveTextContent('35%')
  })

  it('handles zero credit limits and MSI rows without optional merchant or payment date', async () => {
    const user = userEvent.setup()
    state.accounts.data = [
      debit({ balance: 0 }),
      credit({
        creditLimit: 0,
        availableCredit: 0,
        statementCutDay: undefined,
        paymentDueDay: undefined,
      }),
      credit({
        id: 'credit-without-limit',
        name: 'Sin límite configurado',
        creditLimit: undefined,
        availableCredit: undefined,
        statementCutDay: undefined,
        paymentDueDay: undefined,
      }),
    ]
    state.msi.data = [
      msi({
        description: 'Curso',
        merchant: undefined,
        installmentCount: 4,
        installmentsPaid: 4,
        nextInstallmentDate: undefined,
      }),
    ]
    renderPage()
    await user.click(screen.getByRole('button', { name: /1 MSI activo/ }))

    expect(screen.getByText('Positivo')).toBeInTheDocument()
    expect(screen.getByText('0% del total')).toBeInTheDocument()
    expect(screen.getAllByText('Saludable')).toHaveLength(2)
    expect(screen.getAllByText('0% usado')).toHaveLength(2)
    expect(screen.getByText('Uso global').parentElement).toHaveTextContent('0%')
    expect(screen.getByText('Curso')).toBeInTheDocument()
    expect(screen.getByText('4/4')).toBeInTheDocument()
    expect(screen.queryByText(/restan/)).not.toBeInTheDocument()
    expect(screen.queryByText('Corte')).not.toBeInTheDocument()
    expect(screen.queryByText('Pago')).not.toBeInTheDocument()
  })

  it('shows the next statement estimate with cycle progress and days to cut', () => {
    state.accounts.data = [credit()]
    state.transactions.data = [tx({})]

    renderPage()

    expect(screen.getByText('Saldo al siguiente corte')).toBeInTheDocument()
    expect(screen.getByText('faltan 21 días')).toBeInTheDocument()
    expect(screen.getByText('$125.00')).toBeInTheDocument()
    expect(screen.getByText(/compras del ciclo \$125\.00/)).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Días transcurridos del ciclo de Tarjeta Oro' }),
    ).toBeInTheDocument()
  })

  it('adds unpaid statement remainders to the next statement estimate', () => {
    state.accounts.data = [credit()]
    state.transactions.data = [tx({})]
    state.statements['credit-1'] = {
      data: [statement({ status: 'pending', paidAmount: 0 })],
      isLoading: false,
      isError: false,
    }

    renderPage()

    expect(screen.getByText('$525.00')).toBeInTheDocument()
    expect(screen.queryByText(/sin confirmar/)).not.toBeInTheDocument()
  })

  it('subtracts an unallocated card payment from the full next-statement balance', () => {
    state.accounts.data = [credit()]
    state.transactions.data = [
      tx({}),
      tx({
        id: 'card-payment',
        accountId: 'debit-1',
        type: 'transfer',
        amount: 20_000,
        transferToAccountId: 'credit-1',
      }),
    ]
    state.statements['credit-1'] = {
      data: [statement({ status: 'pending', paidAmount: 0 })],
      isLoading: false,
      isError: false,
    }

    renderPage()

    expect(screen.getByText('$325.00')).toBeInTheDocument()
    expect(screen.getByText(/compras del ciclo -\$75\.00/)).toBeInTheDocument()
  })

  it('warns when the last cut passed without confirmation', () => {
    state.accounts.data = [credit()]

    renderPage()

    expect(screen.getByText('Corte del 12 jul sin confirmar')).toBeInTheDocument()
  })

  it('flags overdue statements instead of the unconfirmed warning', () => {
    state.accounts.data = [credit()]
    state.statements['credit-1'] = {
      data: [statement({ status: 'overdue', paidAmount: 5_000 })],
      isLoading: false,
      isError: false,
    }

    renderPage()

    expect(screen.getByText(/Pago vencido · corte 12 jul/)).toBeInTheDocument()
    expect(screen.getByText(/\$350\.00 restantes/)).toBeInTheDocument()
    expect(screen.queryByText(/sin confirmar/)).not.toBeInTheDocument()
  })

  it('collapses MSI rows behind a summary until expanded', async () => {
    const user = userEvent.setup()
    state.accounts.data = [credit()]
    state.msi.data = [msi()]

    renderPage()

    expect(screen.queryByText('Laptop')).not.toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: /1 MSI activo/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)

    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Laptop')).toBeInTheDocument()

    await user.click(toggle)

    expect(screen.queryByText('Laptop')).not.toBeInTheDocument()
  })

  it('creates debit and credit accounts with normalized payloads and invalidates summaries', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    expect(state.payloads).toHaveLength(0)
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), '  Ahorro  ')
    await user.type(screen.getByRole('textbox', { name: 'Institución' }), '  Santander  ')
    await user.type(screen.getByRole('textbox', { name: 'Saldo inicial' }), '123.45')
    await user.type(screen.getByRole('textbox', { name: 'Últimos 4' }), '9876')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()

    expect(state.payloads[0]).toEqual({
      name: 'Ahorro',
      type: 'debit',
      institution: 'Santander',
      last4: '9876',
      currency: 'MXN',
      balance: 12_345,
    })

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Crédito')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo' }), 'credit')
    await user.type(screen.getByRole('textbox', { name: 'Límite de crédito' }), '5000')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()

    expect(state.payloads[1]).toEqual({
      name: 'Crédito',
      type: 'credit',
      institution: 'Banco',
      last4: '0000',
      currency: 'MXN',
      creditLimit: 500_000,
      availableCredit: 500_000,
    })
    expect(state.invalidate).toHaveBeenCalledTimes(4)
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
    expect(api.createAccount).toHaveBeenCalledTimes(2)
  })

  it('keeps account panel open and announces API rejection without invalidating', async () => {
    vi.mocked(api.createAccount).mockRejectedValueOnce(new Error('offline'))
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    const name = screen.getByRole('textbox', { name: 'Nombre' })
    await user.type(name, 'Cuenta fallida')
    await user.type(screen.getByRole('textbox', { name: 'Saldo inicial' }), '100')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo crear la cuenta')
    expect(screen.getByRole('heading', { name: 'Agregar cuenta' })).toBeInTheDocument()
    expect(name).toHaveValue('Cuenta fallida')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription('No se pudo crear la cuenta. Intenta de nuevo.')
    expect(state.invalidate).not.toHaveBeenCalled()

    await user.type(name, ' editada')
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo crear la cuenta')

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('edits a debit account through the real API mutation without changing its type', async () => {
    state.accounts.data = [debit()]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    expect(within(dialog).getByRole('combobox', { name: 'Tipo' })).toBeDisabled()
    expect(within(dialog).getByRole('textbox', { name: 'Saldo inicial' })).toHaveValue('300.00')
    await user.clear(within(dialog).getByRole('textbox', { name: 'Nombre' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Nómina principal')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenCalledWith('debit-1', {
      name: 'Nómina principal',
      institution: 'BBVA',
      last4: '1111',
      balance: 30_000,
      annualYieldBps: null,
      annualYieldTiers: null,
    })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('creates a credit account with a starting debt as availableCredit', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Tarjeta Nueva')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo' }), 'credit')
    await user.type(screen.getByRole('textbox', { name: 'Límite de crédito' }), '10000')
    await user.type(screen.getByRole('textbox', { name: 'Deuda actual' }), '2500')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()

    expect(state.payloads[0]).toEqual({
      name: 'Tarjeta Nueva',
      type: 'credit',
      institution: 'Banco',
      last4: '0000',
      currency: 'MXN',
      creditLimit: 1_000_000,
      availableCredit: 750_000,
    })
  })

  it('edits a credit account, seeding and updating its current debt', async () => {
    state.accounts.data = [credit()]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Editar Tarjeta Oro/ }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    // creditLimit 100_000, availableCredit 20_000 -> current debt is 80_000 ($800.00).
    expect(within(dialog).getByRole('textbox', { name: 'Límite de crédito' })).toHaveValue(
      '1000.00',
    )
    expect(within(dialog).getByRole('textbox', { name: 'Deuda actual' })).toHaveValue('800.00')

    await user.clear(within(dialog).getByRole('textbox', { name: 'Deuda actual' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Deuda actual' }), '350.50')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenCalledWith('credit-1', {
      name: 'Tarjeta Oro',
      institution: 'Banamex',
      last4: '2222',
      creditLimit: 100_000,
      availableCredit: 64_950,
    })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('edits a tracked credit limit without directly patching available credit', async () => {
    state.accounts.data = [credit({ balanceTrackingEnabled: true })]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Editar Tarjeta Oro/ }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    const limit = within(dialog).getByRole('textbox', { name: 'Límite de crédito' })
    expect(within(dialog).getByRole('textbox', { name: 'Deuda actual' })).toBeDisabled()
    expect(limit).toBeEnabled()
    await user.clear(limit)
    await user.type(limit, '1500')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenCalledWith('credit-1', {
      name: 'Tarjeta Oro',
      institution: 'Banamex',
      last4: '2222',
      creditLimit: 150_000,
    })
  })

  it('confirms and deletes an account through the real API mutation', async () => {
    state.accounts.data = [debit()]
    vi.mocked(api.deleteAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Eliminar Nómina' }))
    const dialog = screen.getByRole('dialog', { name: 'Eliminar cuenta' })
    expect(dialog).toHaveTextContent('¿Eliminar “Nómina”?')
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar cuenta' }))
    await flushMutation()

    expect(api.deleteAccount).toHaveBeenCalledWith('debit-1')
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
  })

  it('resets the account mutation before retrying a failed create', async () => {
    vi.mocked(api.createAccount).mockRejectedValue(new Error('offline'))
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Cuenta fallida')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()
    const resetCount = state.reset.mock.calls.length

    await user.click(screen.getByRole('button', { name: 'Agregar' }))

    expect(state.reset).toHaveBeenCalledTimes(resetCount + 1)
  })

  it('saves a flat rate, tiered rates, and clears them on edit', async () => {
    state.accounts.data = [debit({ annualYieldBps: 1250 })]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Nu Cajita')
    await user.type(screen.getByRole('textbox', { name: 'Saldo inicial' }), '1000')
    await user.type(screen.getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' }), '12.5')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()
    expect(state.payloads[0]).toMatchObject({ name: 'Nu Cajita', annualYieldBps: 1250 })
    expect(state.payloads[0]).not.toHaveProperty('annualYieldTiers')

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Stori')
    await user.type(screen.getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' }), '15')
    await user.click(screen.getByRole('button', { name: '+ Agregar tramo (tasa con límite)' }))
    await user.type(screen.getByRole('textbox', { name: 'Límite tramo 1 (pesos)' }), '25000')
    await user.type(screen.getByRole('textbox', { name: 'Tasa anual tramo 2 (%)' }), '7')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    await flushMutation()
    expect(state.payloads[1]).toMatchObject({
      name: 'Stori',
      annualYieldTiers: [
        { upToCents: 2_500_000, annualYieldBps: 1500 },
        { upToCents: null, annualYieldBps: 700 },
      ],
    })
    expect(state.payloads[1]).not.toHaveProperty('annualYieldBps')

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    const rate = screen.getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' })
    expect(rate).toHaveValue('12.5')
    await user.clear(rate)
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()
    expect(state.payloads[2]).toMatchObject({
      id: 'debit-1',
      patch: { annualYieldBps: null, annualYieldTiers: null },
    })
  })

  it('prefills tiers on edit and validates the ladder', async () => {
    state.accounts.data = [
      debit({
        annualYieldTiers: [
          { upToCents: 2_500_000, annualYieldBps: 1500 },
          { upToCents: null, annualYieldBps: 700 },
        ],
      }),
    ]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    expect(screen.getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' })).toHaveValue('15')
    expect(screen.getByRole('textbox', { name: 'Límite tramo 1 (pesos)' })).toHaveValue('25000')
    expect(screen.getByRole('textbox', { name: 'Tasa anual tramo 2 (%)' })).toHaveValue('7')

    await user.clear(screen.getByRole('textbox', { name: 'Límite tramo 1 (pesos)' }))
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    expect(screen.getByText(/Revisa los tramos/)).toBeInTheDocument()
    expect(state.payloads).toHaveLength(0)
  })

  it('turns the remaining tier into a flat rate when removing the final band', async () => {
    state.accounts.data = [
      debit({
        annualYieldTiers: [
          { upToCents: 2_500_000, annualYieldBps: 1500 },
          { upToCents: null, annualYieldBps: 700 },
        ],
      }),
    ]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    await user.click(screen.getByRole('button', { name: 'Quitar tramo 2' }))

    expect(screen.getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' })).toHaveValue('15')
    expect(screen.getByRole('textbox', { name: 'Límite tramo 1 (pesos)' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Límite tramo 1 (pesos)' })).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()
    expect(state.payloads[0]).toMatchObject({
      id: 'debit-1',
      patch: { annualYieldBps: 1500, annualYieldTiers: null },
    })
  })

  it('rejects an invalid yield percentage', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Ahorro')
    await user.type(screen.getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' }), '150')
    await user.click(screen.getByRole('button', { name: 'Agregar' }))

    expect(screen.getByText(/Revisa los tramos/)).toBeInTheDocument()
    expect(state.payloads).toHaveLength(0)
  })

  it('shows estimated yield on savings accounts and opens reconciliation', async () => {
    state.accounts.data = [
      debit({
        annualYieldBps: 1200,
        balance: 3_650_000,
        balanceTrackingEnabled: true,
        balanceTrackingStartedAt: '2026-06-22T00:00:00Z',
        yieldReconciledOn: '2026-07-12',
      }),
    ]
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText(/Rinde 12% anual/)).toBeInTheDocument()
    expect(screen.getByText(/generados desde/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Conciliar rendimientos' }))
    expect(screen.getByRole('dialog', { name: 'Conciliar rendimientos' })).toBeInTheDocument()
  })

  it('B5: shows exact non-compact amounts for operating funds and total debt in NetWorthHero', () => {
    state.accounts.data = [
      debit({ balance: 1_234_567 }), // $12,345.67
      credit({ creditLimit: 2_000_000, availableCredit: 1_543_210 }), // debt $4,567.90
    ]
    renderPage()

    expect(screen.getByText('Fondos operativos').parentElement).toHaveTextContent('$12,345.67')
    expect(screen.getByText('Deuda total').parentElement).toHaveTextContent('$4,567.90')
  })
})
