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
  color: 'black',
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
  color: 'navy',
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

  it('shows loading until account and MSI queries settle', () => {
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
    },
  )

  it('creates the first account with optional empty institution and last4', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Sin cuentas registradas')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    const dialog = screen.getByRole('dialog', { name: 'Nueva cuenta' })

    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Primera cuenta')
    await user.type(within(dialog).getByRole('textbox', { name: 'Saldo de hoy' }), '75.50')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    await flushMutation()

    expect(api.createAccount).toHaveBeenCalledWith({
      name: 'Primera cuenta',
      type: 'debit',
      institution: '',
      last4: '',
      color: 'black',
      currency: 'MXN',
      balance: 7_550,
    })
  })

  it('validates mandatory name and 4-digit optional last4', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    const dialog = screen.getByRole('dialog', { name: 'Nueva cuenta' })

    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('El nombre es obligatorio.')

    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Prueba')
    await user.type(within(dialog).getByRole('textbox', { name: 'Últimos 4 (opcional)' }), '12')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Ingresa exactamente 4 dígitos o déjalo vacío.',
    )
    expect(api.createAccount).not.toHaveBeenCalled()
  })

  it('switches cards in the wallet stack and shows recent movements for the selected card', async () => {
    state.accounts.data = [debit(), credit()]
    state.transactions.data = [
      tx({
        id: 'c1',
        accountId: 'credit-1',
        description: 'Uber',
        amount: 8_730,
        date: '2026-07-22',
      }),
      tx({
        id: 'd1',
        accountId: 'debit-1',
        description: 'Cafetería',
        amount: 6_800,
        date: '2026-07-21',
      }),
    ]
    const user = userEvent.setup()
    renderPage()

    // Credit is selected by default
    expect(screen.getByRole('heading', { name: 'Lo último en Tarjeta Oro' })).toBeInTheDocument()
    expect(screen.getByText('Uber')).toBeInTheDocument()
    expect(screen.queryByText('Cafetería')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Pagar la tarjeta' })).toHaveAttribute(
      'href',
      '/accounts/credit-1',
    )

    // Switch to debit card
    await user.click(screen.getByRole('button', { name: /Nómina/ }))
    expect(screen.getByRole('heading', { name: 'Lo último en Nómina' })).toBeInTheDocument()
    expect(screen.getByText('Cafetería')).toBeInTheDocument()
    expect(screen.queryByText('Uber')).not.toBeInTheDocument()
  })

  it('creates an Ahorro account as debit with yield and chosen card color', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    const dialog = screen.getByRole('dialog', { name: 'Nueva cuenta' })

    await user.click(within(dialog).getByRole('button', { name: 'Ahorro' }))
    await user.click(within(dialog).getByRole('button', { name: 'Ciruela' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Cajita Nu')
    await user.type(within(dialog).getByRole('textbox', { name: 'Saldo de hoy' }), '20000')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    await flushMutation()

    expect(api.createAccount).toHaveBeenCalledWith({
      name: 'Cajita Nu',
      type: 'debit',
      institution: '',
      last4: '',
      color: 'plum',
      currency: 'MXN',
      balance: 2_000_000,
      annualYieldBps: 900,
    })
  })

  it('creates a credit account with starting debt as availableCredit and custom color', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    const dialog = screen.getByRole('dialog', { name: 'Nueva cuenta' })

    await user.click(within(dialog).getByRole('button', { name: 'Crédito' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Tarjeta Nueva')
    await user.type(within(dialog).getByRole('textbox', { name: 'Límite de crédito' }), '10000')
    await user.type(within(dialog).getByRole('textbox', { name: 'Deuda actual' }), '2500')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    await flushMutation()

    expect(api.createAccount).toHaveBeenCalledWith({
      name: 'Tarjeta Nueva',
      type: 'credit',
      institution: '',
      last4: '',
      color: 'navy',
      currency: 'MXN',
      creditLimit: 1_000_000,
      availableCredit: 750_000,
      statementCutDay: 12,
      paymentDueDay: 2,
    })
  })

  it('A2-1: does not show fake cut/due days when editing a credit card without schedule', async () => {
    state.accounts.data = [credit({ statementCutDay: undefined, paymentDueDay: undefined })]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Tarjeta Oro' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    expect(within(dialog).getByText('Día de corte sin definir')).toBeInTheDocument()
    expect(within(dialog).queryByText('Corta el día 12')).not.toBeInTheDocument()
  })

  it('R3-1: shows sin definir for due day when editing a credit card with cut day but no due day', async () => {
    state.accounts.data = [credit({ statementCutDay: 12, paymentDueDay: undefined })]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Tarjeta Oro' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    expect(within(dialog).getByText('Corta el día 12')).toBeInTheDocument()
    expect(within(dialog).getByText('sin definir')).toBeInTheDocument()
    expect(within(dialog).queryByText('pagas el 2')).not.toBeInTheDocument()
  })

  it('A2-2: excludes future MSI installments from Lo último en so today spending stays visible', () => {
    state.accounts.data = [credit()]
    state.transactions.data = [
      tx({ id: 'today-1', date: '2026-07-22', description: 'Café de hoy', amount: 6_800 }),
      tx({ id: 'fut-1', date: '2026-08-15', description: 'MSI cuota 2', msiPurchaseId: 'msi-1' }),
      tx({ id: 'fut-2', date: '2026-09-15', description: 'MSI cuota 3', msiPurchaseId: 'msi-1' }),
      tx({ id: 'fut-3', date: '2026-10-15', description: 'MSI cuota 4', msiPurchaseId: 'msi-1' }),
      tx({ id: 'fut-4', date: '2026-11-15', description: 'MSI cuota 5', msiPurchaseId: 'msi-1' }),
    ]

    renderPage()

    const recent = screen.getByRole('region', { name: 'Lo último en Tarjeta Oro' })
    expect(within(recent).getByText('Café de hoy')).toBeInTheDocument()
    expect(within(recent).queryByText('MSI cuota 2')).not.toBeInTheDocument()
  })

  it('A2-3: surfaces overdue and unconfirmed alerts for non-selected credit cards and lets user jump to them', async () => {
    const card1 = credit({ id: 'credit-1', name: 'Tarjeta Uno' })
    const card2 = credit({ id: 'credit-2', name: 'Tarjeta Dos' })
    state.accounts.data = [card1, card2]
    state.statements['credit-1'] = {
      data: [statement({ accountId: 'credit-1', status: 'paid', paidAmount: 40_000 })],
      isLoading: false,
      isError: false,
    }
    state.statements['credit-2'] = {
      data: [
        statement({
          id: 'st-2',
          accountId: 'credit-2',
          status: 'overdue',
          statementBalance: 50_000,
          paidAmount: 0,
        }),
      ],
      isLoading: false,
      isError: false,
    }
    const user = userEvent.setup()
    renderPage()

    // Card 1 is selected by default, yet Card 2's overdue alert is visible and clickable
    const jumpAlert = screen.getByRole('button', { name: /Tarjeta Dos.*Pago vencido/i })
    expect(jumpAlert).toBeInTheDocument()

    await user.click(jumpAlert)
    expect(screen.getByRole('heading', { name: 'Lo último en Tarjeta Dos' })).toBeInTheDocument()
  })

  it('A2-4: preserves yield tiers when toggling Ahorro -> Débito -> Ahorro during edit', async () => {
    state.accounts.data = [
      debit({
        annualYieldBps: null,
        annualYieldTiers: [
          { upToCents: 2_500_000, annualYieldBps: 1500 },
          { upToCents: null, annualYieldBps: 700 },
        ],
      }),
    ]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    await user.click(within(dialog).getByRole('button', { name: 'Débito' }))
    await user.click(within(dialog).getByRole('button', { name: 'Ahorro' }))

    expect(within(dialog).getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' })).toHaveValue(
      '15',
    )
    expect(within(dialog).getByRole('textbox', { name: 'Tasa anual tramo 2 (%)' })).toHaveValue('7')

    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()
    expect(api.updateAccount).toHaveBeenCalledWith(
      'debit-1',
      expect.objectContaining({
        annualYieldTiers: [
          { upToCents: 2_500_000, annualYieldBps: 1500 },
          { upToCents: null, annualYieldBps: 700 },
        ],
      }),
    )
  })

  it('A2-11: displays total credit limit alongside available credit on selected credit card', () => {
    state.accounts.data = [credit({ creditLimit: 3_000_000, availableCredit: 2_315_970 })]

    renderPage()

    expect(screen.getByText(/Disp\. \$23,159\.70 \/ \$30,000\.00/)).toBeInTheDocument()
  })

  it('edits credit debt, keeps panel open on API failure without invalidating, and resets before retry', async () => {
    state.accounts.data = [credit()]
    vi.mocked(api.updateAccount).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Tarjeta Oro' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    const debtInput = within(dialog).getByRole('textbox', { name: 'Deuda actual' })
    expect(debtInput).toHaveValue('800.00')
    await user.clear(debtInput)
    await user.type(debtInput, '350.50')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(within(dialog).getByRole('alert')).toHaveTextContent('No se pudo actualizar la cuenta')
    expect(state.invalidate).not.toHaveBeenCalled()

    const resetsBeforeRetry = state.reset.mock.calls.length
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(state.reset.mock.calls.length).toBeGreaterThan(resetsBeforeRetry)
    expect(api.updateAccount).toHaveBeenLastCalledWith(
      'credit-1',
      expect.objectContaining({ creditLimit: 100_000, availableCredit: 64_950 }),
    )
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] })
  })

  it('handles zero credit limit, credit health boundaries, unconfirmed cut, and unallocated payment in next statement estimate', () => {
    state.accounts.data = [
      credit({
        id: 'zero',
        name: 'Cero',
        creditLimit: 0,
        availableCredit: 0,
        statementCutDay: undefined,
      }),
    ]
    const { rerender } = renderPage()
    expect(screen.getByText('Saludable')).toBeInTheDocument()

    state.accounts.data = [
      credit({ id: 'mod', name: 'Moderada', creditLimit: 100_000, availableCredit: 50_000 }),
    ]
    state.transactions.data = [
      tx({ id: 'buy', accountId: 'mod', amount: 15_000, date: '2026-07-15' }),
      tx({
        id: 'pay',
        accountId: 'debit-1',
        transferToAccountId: 'mod',
        type: 'transfer',
        amount: 5_000,
        date: '2026-07-18',
      }),
    ]
    state.statements['mod'] = { data: [], isLoading: false, isError: false }
    rerender(
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>,
    )
    expect(screen.getByText('Moderado')).toBeInTheDocument()
    expect(screen.getByText(/Corte del 12 jul sin confirmar/)).toBeInTheDocument()
    expect(screen.getByText('$100.00')).toBeInTheDocument()

    state.accounts.data = [
      credit({ id: 'high', name: 'Alta', creditLimit: 100_000, availableCredit: 20_000 }),
    ]
    rerender(
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>,
    )
    expect(screen.getByText('Alto')).toBeInTheDocument()
  })

  it('removes last yield tier back to flat rate and clears yield when switched to Débito on edit', async () => {
    state.accounts.data = [
      debit({
        annualYieldBps: null,
        annualYieldTiers: [
          { upToCents: 2_500_000, annualYieldBps: 1500 },
          { upToCents: null, annualYieldBps: 700 },
        ],
      }),
    ]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    await user.click(within(dialog).getByRole('button', { name: 'Quitar tramo 2' }))
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenCalledWith(
      'debit-1',
      expect.objectContaining({ annualYieldBps: 1500, annualYieldTiers: null }),
    )

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    const dialog2 = screen.getByRole('dialog', { name: 'Editar cuenta' })
    await user.click(within(dialog2).getByRole('button', { name: 'Débito' }))
    await user.click(within(dialog2).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenLastCalledWith(
      'debit-1',
      expect.objectContaining({ annualYieldBps: null, annualYieldTiers: null }),
    )
  })

  it('renders MSI rows without optional merchant or next installment date', async () => {
    state.accounts.data = [credit()]
    state.msi.data = [
      msi({
        description: 'Curso',
        merchant: undefined,
        installmentCount: 4,
        installmentsPaid: 4,
        nextInstallmentDate: undefined,
      }),
    ]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /1 MSI activo/ }))
    expect(screen.getByText('Curso')).toBeInTheDocument()
    expect(screen.getByText('4/4')).toBeInTheDocument()
  })

  it('edits and deletes an MSI purchase from its credit card', async () => {
    state.accounts.data = [credit()]
    state.categories.data = [expenseCategory()]
    state.msi.data = [msi()]
    const user = userEvent.setup()
    renderPage()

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
  })

  it('renders cycle alerts, overdue warning, and next statement estimate on selected credit card', () => {
    state.accounts.data = [credit()]
    state.transactions.data = [tx({ amount: 15_000, date: '2026-07-15' })]
    state.statements['credit-1'] = {
      data: [statement({ status: 'overdue', statementBalance: 40_000, paidAmount: 10_000 })],
      isLoading: false,
      isError: false,
    }
    renderPage()

    expect(screen.getByText(/Pago vencido/)).toBeInTheDocument()
    expect(screen.getByText('Saldo al siguiente corte')).toBeInTheDocument()
    expect(screen.getByText('$450.00')).toBeInTheDocument()
  })

  it('edits a debit account without allowing switching to credit', async () => {
    state.accounts.data = [debit()]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Nómina' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar cuenta' })
    expect(within(dialog).getByRole('button', { name: 'Crédito' })).toBeDisabled()
    expect(within(dialog).getByRole('textbox', { name: 'Saldo de hoy' })).toHaveValue('300.00')
    await user.clear(within(dialog).getByRole('textbox', { name: 'Nombre' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Nómina principal')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await flushMutation()

    expect(api.updateAccount).toHaveBeenCalledWith('debit-1', {
      name: 'Nómina principal',
      institution: 'BBVA',
      last4: '1111',
      color: 'black',
      balance: 30_000,
      annualYieldBps: null,
      annualYieldTiers: null,
    })
  })

  it('edits a tracked credit limit without directly patching available credit', async () => {
    state.accounts.data = [credit({ balanceTrackingEnabled: true })]
    vi.mocked(api.updateAccount).mockResolvedValue()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar Tarjeta Oro' }))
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
      color: 'navy',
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

  it('saves tiered yield rates and rejects invalid yield percentage', async () => {
    state.accounts.data = [debit()]
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar cuenta' }))
    const dialog = screen.getByRole('dialog', { name: 'Nueva cuenta' })
    await user.click(within(dialog).getByRole('button', { name: 'Ahorro' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Stori')
    const rate1 = within(dialog).getByRole('textbox', { name: 'Tasa anual tramo 1 (%)' })
    await user.clear(rate1)
    await user.type(rate1, '150')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Revisa los tramos')

    await user.clear(rate1)
    await user.type(rate1, '15')
    await user.click(
      within(dialog).getByRole('button', { name: '+ Agregar tramo (tasa con límite)' }),
    )
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Límite tramo 1 (pesos)' }),
      '25000',
    )
    await user.type(within(dialog).getByRole('textbox', { name: 'Tasa anual tramo 2 (%)' }), '7')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar cuenta' }))
    await flushMutation()

    expect(api.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Stori',
        type: 'debit',
        annualYieldTiers: [
          { upToCents: 2_500_000, annualYieldBps: 1500 },
          { upToCents: null, annualYieldBps: 700 },
        ],
      }),
    )
  })

  it('shows estimated yield on savings accounts and opens reconciliation', async () => {
    state.accounts.data = [
      debit({
        balance: 3_650_000,
        annualYieldBps: 1200,
        yieldReconciledOn: '2026-07-12',
      }),
    ]
    const user = userEvent.setup()
    renderPage()

    expect(screen.getAllByText(/Rinde 12% anual/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/generados desde/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Conciliar rendimientos' }))
    expect(screen.getByRole('dialog', { name: 'Conciliar rendimientos' })).toBeInTheDocument()
  })

  it('shows exact non-compact amounts for operating funds, total debt, and net worth', () => {
    state.accounts.data = [
      debit({ balance: 1_234_567 }),
      credit({ creditLimit: 2_000_000, availableCredit: 1_543_211 }),
    ]

    renderPage()

    const summary = screen.getByRole('region', { name: 'Resumen patrimonial' })
    expect(within(summary).getByText('Fondos operativos').parentElement).toHaveTextContent(
      '$12,345.67',
    )
    expect(within(summary).getByText('Deuda total').parentElement).toHaveTextContent('$4,567.89')
    expect(within(summary).getByText('Patrimonio neto').parentElement).toHaveTextContent(
      '$7,777.78',
    )
  })

  it('A2-7 & A2-11: surfaces loading/error state for recent movements and displays credit limit on card', () => {
    state.accounts.data = [credit({ creditLimit: 2_000_000, availableCredit: 1_500_000 })]
    state.transactions = { data: [], isLoading: false, isError: true }

    const { rerender } = renderPage()

    expect(screen.getByText(/Disp\. \$15,000 \/ \$20,000/)).toBeInTheDocument()
    const recent = screen.getByRole('region', { name: 'Lo último en Tarjeta Oro' })
    expect(within(recent).getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar los movimientos recientes.',
    )
    expect(within(recent).queryByText('Sin movimientos recientes.')).not.toBeInTheDocument()

    state.transactions = { data: [], isLoading: true, isError: false }
    rerender(
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>,
    )
    expect(within(recent).getByRole('status')).toHaveTextContent('Cargando movimientos…')
  })
})
