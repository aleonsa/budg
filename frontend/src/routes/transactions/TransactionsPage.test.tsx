import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '@/stores/toast'
import { useTransactionFilters } from '@/stores/transactionFilters'
import type { Account, Category, Transaction } from '@/types'

const mocks = vi.hoisted(() => ({
  useTransactions: vi.fn(),
  useCategories: vi.fn(),
  useAccounts: vi.fn(),
  createRule: vi.fn(),
  createMutate: vi.fn(),
  updateMutate: vi.fn(),
  deleteMutate: vi.fn(),
  createReset: vi.fn(),
  updateReset: vi.fn(),
  deleteReset: vi.fn(),
  createMSIMutate: vi.fn(),
  createMSIReset: vi.fn(),
  createState: { isPending: false, error: null as Error | null },
  updateState: { isPending: false, error: null as Error | null },
  deleteState: { isPending: false, error: null as Error | null },
  createMSIState: { isPending: false, error: null as Error | null },
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      createRule: mocks.createRule,
    },
  }
})

vi.mock('@/hooks/useMSIPurchaseMutations', () => ({
  useCreateMSIPurchase: () => ({
    ...mocks.createMSIState,
    mutate: mocks.createMSIMutate,
    reset: mocks.createMSIReset,
  }),
}))

vi.mock('@/hooks/useQueries', () => ({
  useTransactions: mocks.useTransactions,
  useCategories: mocks.useCategories,
  useAccounts: mocks.useAccounts,
}))

vi.mock('@/hooks/useTransactionMutations', () => ({
  useCreateTransaction: () => ({
    ...mocks.createState,
    mutate: mocks.createMutate,
    reset: mocks.createReset,
  }),
  useUpdateTransaction: () => ({
    ...mocks.updateState,
    mutate: mocks.updateMutate,
    reset: mocks.updateReset,
  }),
  useDeleteTransaction: () => ({
    ...mocks.deleteState,
    mutate: mocks.deleteMutate,
    reset: mocks.deleteReset,
  }),
}))

import TransactionsPage from './TransactionsPage'

const accounts: Account[] = [
  {
    id: 'checking',
    name: 'Cuenta Nómina',
    type: 'debit',
    institution: 'Banco Uno',
    last4: '1234',
    currency: 'MXN',
    isActive: true,
  },
  {
    id: 'credit',
    name: 'Tarjeta Oro',
    type: 'credit',
    institution: 'Banco Uno',
    last4: '5555',
    currency: 'MXN',
    creditLimit: 100000,
    availableCredit: 100000,
    balanceTrackingEnabled: true,
    isActive: true,
  },
  {
    id: 'savings',
    name: 'Cuenta Ahorro',
    type: 'debit',
    institution: 'Banco Uno',
    last4: '9876',
    currency: 'MXN',
    isActive: true,
  },
]

const categories: Category[] = [
  {
    id: 'food',
    name: 'Alimentos',
    kind: 'expense',
    color: 'orange',
    icon: 'ShoppingCart',
    parentId: null,
    isSystem: true,
    order: 1,
  },
  {
    id: 'transport',
    name: 'Transporte',
    kind: 'expense',
    color: 'blue',
    icon: 'Car',
    parentId: null,
    isSystem: true,
    order: 2,
  },
  {
    id: 'salary',
    name: 'Nómina',
    kind: 'income',
    color: 'green',
    icon: 'Briefcase',
    parentId: null,
    isSystem: true,
    order: 3,
  },
]

const transactions: Transaction[] = [
  {
    id: 'expense-1',
    accountId: 'checking',
    type: 'expense',
    amount: 12345,
    categoryId: 'food',
    date: '2026-07-18',
    description: 'Supermercado',
    merchant: 'Mercado Central',
    isReconciled: false,
    createdAt: '2026-07-18',
  },
  {
    id: 'income-1',
    accountId: 'checking',
    type: 'income',
    amount: 250000,
    categoryId: 'salary',
    date: '2026-07-01',
    description: 'Nómina mensual',
    isReconciled: true,
    createdAt: '2026-07-01',
  },
]

let queryClient: QueryClient

function loadedQueries(items: Transaction[] = transactions) {
  mocks.useTransactions.mockReturnValue({ isLoading: false, data: items })
  mocks.useCategories.mockReturnValue({ isLoading: false, data: categories })
  mocks.useAccounts.mockReturnValue({ isLoading: false, data: accounts })
}

function page() {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function renderPage() {
  return render(page())
}

beforeEach(() => {
  vi.clearAllMocks()
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  useToastStore.getState().dismiss()
  Object.assign(mocks.createState, { isPending: false, error: null })
  Object.assign(mocks.updateState, { isPending: false, error: null })
  Object.assign(mocks.deleteState, { isPending: false, error: null })
  Object.assign(mocks.createMSIState, { isPending: false, error: null })
  mocks.createReset.mockImplementation(() => {
    mocks.createState.error = null
  })
  mocks.updateReset.mockImplementation(() => {
    mocks.updateState.error = null
  })
  mocks.deleteReset.mockImplementation(() => {
    mocks.deleteState.error = null
  })
  loadedQueries()
  useTransactionFilters.setState({
    search: '',
    type: 'all',
    accountId: null,
    categoryId: null,
    month: '2026-07',
  })
})

describe('TransactionsPage', () => {
  it('shows loading until every transaction dependency is ready', () => {
    mocks.useCategories.mockReturnValue({ isLoading: true, data: undefined })

    renderPage()

    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Busca o pregunta algo')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Agregar' })).toBeInTheDocument()
  })

  it('shows an accessible error when a transaction dependency fails', () => {
    mocks.useTransactions.mockReturnValue({
      isLoading: false,
      isError: true,
      error: new Error('Sin conexión'),
      data: undefined,
    })

    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar los movimientos. Intenta de nuevo más tarde.',
    )
    expect(screen.queryByPlaceholderText('Busca o pregunta algo')).not.toBeInTheDocument()
  })

  it('shows empty state and opens and closes its add modal', async () => {
    loadedQueries([])
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText('Sin movimientos')).toBeInTheDocument()
    expect(screen.getByText('No hay movimientos registrados en este mes.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Agregar movimiento' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })
    expect(within(dialog).getByText('Captura rápida de movimiento.')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByRole('dialog', { name: 'Agregar movimiento' })).not.toBeInTheDocument()
  })

  it('lets the generic add button switch between expense, income, and transfer', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })

    expect(within(dialog).getByRole('button', { name: 'Gasto' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(dialog).getByRole('combobox', { name: 'Categoría' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Ingreso' }))
    expect(within(dialog).getByRole('button', { name: 'Ingreso' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(dialog).getByRole('combobox', { name: 'Categoría' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Transfer' }))
    expect(within(dialog).getByRole('button', { name: 'Transfer' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(dialog).getByRole('combobox', { name: 'Destino' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox', { name: 'Categoría' })).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Comercio (opcional)')).not.toBeInTheDocument()
  })

  it('manages focus, keyboard dismissal, and scroll lock for the transaction modal', async () => {
    const user = userEvent.setup()
    renderPage()
    const trigger = screen.getByRole('button', { name: 'Agregar' })

    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })
    const close = within(dialog).getByRole('button', { name: 'Cerrar' })
    const submit = within(dialog).getByRole('button', { name: 'Agregar' })

    expect(close).toHaveFocus()
    expect(document.body).toHaveStyle({ overflow: 'hidden' })

    await user.tab({ shift: true })
    expect(submit).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Agregar movimiento' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(document.body).not.toHaveStyle({ overflow: 'hidden' })
  })

  it('ignores Escape and backdrop dismissal while transaction creation is pending', async () => {
    mocks.createState.isPending = true
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })

    await user.keyboard('{Escape}')
    await user.click(dialog.parentElement!)

    expect(dialog).toBeInTheDocument()
  })

  it('renders grouped populated results with redesigned formatting', () => {
    renderPage()

    expect(screen.getAllByText('$123.45')).toHaveLength(3)
    expect(screen.getAllByText('+$2,500.00')).toHaveLength(3)
    expect(screen.getByText('Supermercado')).toBeInTheDocument()
    expect(screen.getByText('Nómina mensual')).toBeInTheDocument()
    expect(screen.getByText('Alimentos, Cuenta Nómina, Mercado Central')).toBeInTheDocument()
  })

  it('shows dynamic search hero summary and lets users dismiss individual parsed chips', async () => {
    const user = userEvent.setup()
    renderPage()

    const search = screen.getByRole('textbox', { name: 'Buscar o preguntar' })
    await user.type(search, 'más de 500')

    const summary = screen.getByRole('region', { name: 'Resumen de búsqueda' })
    expect(within(summary).getByText('Recibiste')).toBeInTheDocument()
    expect(within(summary).getByText('$2,500.00')).toBeInTheDocument()
    expect(within(summary).getByText(/en 1 ingreso/i)).toBeInTheDocument()
    expect(screen.queryByText('Supermercado')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Quitar filtro Más de $500' }))
    expect(screen.getByText('Supermercado')).toBeInTheDocument()
  })

  it('recategorizes inline in one tap and creates a rule from the inline suggestion', async () => {
    mocks.updateMutate.mockImplementation((_value: unknown, options?: { onSuccess?: () => void }) =>
      options?.onSuccess?.(),
    )
    mocks.createRule.mockResolvedValue({
      id: 'rule-1',
      field: 'merchant',
      operator: 'contains',
      value: 'Mercado Central',
      categoryId: 'transport',
      isActive: true,
      priority: 1,
    })

    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    expect(screen.getByText('Cambia la categoría')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Transporte' }))
    expect(mocks.updateMutate).toHaveBeenCalledWith(
      { id: 'expense-1', patch: { categoryId: 'transport' } },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )

    expect(screen.getByText('¿Mercado Central siempre en Transporte?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sí, siempre' }))

    expect(mocks.createRule).toHaveBeenCalledWith(
      {
        field: 'merchant',
        operator: 'contains',
        value: 'Mercado Central',
        categoryId: 'transport',
        isActive: true,
      },
      expect.anything(),
    )
    expect(useToastStore.getState().current?.message).toBe('Regla creada para Mercado Central')
  })

  it('keeps MSI installments read-only when expanded inline', async () => {
    loadedQueries([
      {
        ...transactions[0],
        msiPurchaseId: 'msi-1',
      },
    ])
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    expect(
      screen.getByText('Edita o elimina la compra completa desde Cuentas.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Cambia la categoría')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
  })

  it('creates an expense and closes the modal after success', async () => {
    mocks.createMutate.mockImplementation((_value: unknown, options?: { onSuccess?: () => void }) =>
      options?.onSuccess?.(),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Monto' }), '25.50')
    await user.clear(within(dialog).getByLabelText('Fecha'))
    await user.type(within(dialog).getByLabelText('Fecha'), '2026-07-20')
    await user.type(within(dialog).getByRole('textbox', { name: 'Descripción' }), '  Almuerzo  ')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Categoría' }), 'food')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar' }))

    expect(mocks.createMutate).toHaveBeenCalledWith(
      {
        type: 'expense',
        amount: 2550,
        date: '2026-07-20',
        description: 'Almuerzo',
        accountId: 'checking',
        categoryId: 'food',
        merchant: undefined,
        transferToAccountId: undefined,
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
    expect(screen.queryByText('Agregar movimiento')).not.toBeInTheDocument()
  })

  it('creates MSI through the expense form instead of a normal transaction', async () => {
    mocks.createMSIMutate.mockImplementation(
      (_value: unknown, options?: { onSuccess?: () => void }) => options?.onSuccess?.(),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })
    await user.click(within(dialog).getByRole('button', { name: 'A MSI' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Monto total' }), '1200')
    await user.type(within(dialog).getByRole('textbox', { name: 'Descripción' }), 'Laptop')
    await user.click(within(dialog).getByRole('button', { name: 'Agregar' }))

    expect(mocks.createMSIMutate).toHaveBeenCalledWith(
      {
        accountId: 'credit',
        categoryId: null,
        description: 'Laptop',
        merchant: undefined,
        totalAmount: 120000,
        installmentCount: 12,
        startDate: expect.any(String),
        idempotencyKey: expect.any(String),
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
    expect(mocks.createMutate).not.toHaveBeenCalled()
  })

  it('expands row inline, edits seeded data, and closes after update success', async () => {
    mocks.updateMutate.mockImplementation((_value: unknown, options?: { onSuccess?: () => void }) =>
      options?.onSuccess?.(),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Editar' }))

    expect(screen.getByText('Editar movimiento')).toBeInTheDocument()
    const description = screen.getByRole('textbox', { name: 'Descripción' })
    expect(description).toHaveValue('Supermercado')
    await user.clear(description)
    await user.type(description, 'Supermercado corregido')
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    expect(mocks.updateMutate).toHaveBeenCalledWith(
      {
        id: 'expense-1',
        patch: {
          type: 'expense',
          amount: 12345,
          date: '2026-07-18',
          description: 'Supermercado corregido',
          accountId: 'checking',
          categoryId: 'food',
          merchant: 'Mercado Central',
          transferToAccountId: undefined,
        },
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
    expect(screen.queryByText('Editar movimiento')).not.toBeInTheDocument()
  })

  it('cancels deletion without mutating', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))

    const confirmation = screen.getByRole('alertdialog', { name: 'Eliminar movimiento' })
    expect(within(confirmation).getByText(/Supermercado/)).toBeInTheDocument()
    expect(mocks.deleteMutate).not.toHaveBeenCalled()

    await user.click(within(confirmation).getByRole('button', { name: 'Cancelar' }))
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('manages focus, keyboard dismissal, and backdrop dismissal for deletion', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    const confirmation = screen.getByRole('alertdialog', { name: 'Eliminar movimiento' })
    const cancel = within(confirmation).getByRole('button', { name: 'Cancelar' })
    const confirm = within(confirmation).getByRole('button', { name: 'Eliminar movimiento' })

    expect(cancel).toHaveFocus()
    await user.tab({ shift: true })
    expect(confirm).toHaveFocus()
    await user.tab()
    expect(cancel).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Eliminar' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    const reopened = screen.getByRole('alertdialog', { name: 'Eliminar movimiento' })
    await user.click(reopened.parentElement!)

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Eliminar' })).toHaveFocus()
  })

  it('ignores Escape and backdrop dismissal while deletion is pending', async () => {
    mocks.deleteState.isPending = true
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    const confirmation = screen.getByRole('alertdialog', { name: 'Eliminar movimiento' })

    await user.keyboard('{Escape}')
    await user.click(confirmation.parentElement!)

    expect(confirmation).toBeInTheDocument()
  })

  it('confirms deletion, closes confirmation, and shows toast after success', async () => {
    mocks.deleteMutate.mockImplementation((_id: string, options?: { onSuccess?: () => void }) =>
      options?.onSuccess?.(),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    const confirmation = screen.getByRole('alertdialog', { name: 'Eliminar movimiento' })
    await user.click(within(confirmation).getByRole('button', { name: 'Eliminar movimiento' }))

    expect(mocks.deleteMutate).toHaveBeenCalledWith(
      'expense-1',
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(useToastStore.getState().current?.message).toBe('Eliminaste Supermercado')
  })

  it('disables form actions while create is pending', async () => {
    mocks.createState.isPending = true
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    const dialog = screen.getByRole('dialog', { name: 'Agregar movimiento' })

    expect(within(dialog).getByRole('button', { name: 'Guardando…' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('clears a create error after close and reopen', async () => {
    const user = userEvent.setup()
    const view = renderPage()

    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    mocks.createState.error = new Error('No se pudo guardar')
    view.rerender(page())
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo guardar')

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(screen.getByRole('button', { name: 'Agregar' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('clears an update error after cancel and reopen', async () => {
    const user = userEvent.setup()
    const view = renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Editar' }))
    mocks.updateState.error = new Error('No se pudo actualizar')
    view.rerender(page())
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo actualizar')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Editar' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('disables destructive actions while deletion is pending', async () => {
    mocks.deleteState.isPending = true
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    const confirmation = screen.getByRole('alertdialog', { name: 'Eliminar movimiento' })

    expect(within(confirmation).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(within(confirmation).getByRole('button', { name: 'Eliminando…' })).toBeDisabled()
  })

  it('clears a deletion error after cancel and reopen', async () => {
    const user = userEvent.setup()
    const view = renderPage()

    await user.click(screen.getByRole('button', { name: /Supermercado/ }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    mocks.deleteState.error = new Error('No se pudo eliminar')
    view.rerender(page())
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo eliminar')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows incoming transfers as positive when filtering by destination account without skewing totals', async () => {
    loadedQueries([
      ...transactions,
      {
        id: 'transfer-1',
        accountId: 'checking',
        type: 'transfer',
        amount: 40000,
        categoryId: null,
        date: '2026-07-05',
        description: 'Ahorro mensual',
        transferToAccountId: 'savings',
        isReconciled: true,
        createdAt: '2026-07-05',
      },
    ])
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Abrir filtros' }))
    await user.click(screen.getByRole('button', { name: 'Cuenta Ahorro · 9876' }))
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))

    const summary = screen.getByRole('region', { name: 'Resumen de búsqueda' })
    expect(within(summary).getByText('Moviste')).toBeInTheDocument()
    expect(within(summary).getByText('$400.00')).toBeInTheDocument()
    expect(within(summary).getByText(/en 1 transferencia/i)).toBeInTheDocument()
    expect(screen.getByText('Ahorro mensual')).toBeInTheDocument()
    expect(screen.getByText('Entre cuentas, Cuenta Nómina → Cuenta Ahorro')).toBeInTheDocument()
    expect(screen.getByText('+$400.00')).toBeInTheDocument()
  })

  it('A1-1: excludes future MSI installments from Gastaste hero and matches count to expense denominator', async () => {
    loadedQueries([
      {
        id: 'exp-past',
        accountId: 'credit',
        type: 'expense',
        amount: 20_000,
        categoryId: 'food',
        date: '2026-07-10',
        description: 'Laptop - mensualidad 1/12',
        msiPurchaseId: 'msi-1',
        isReconciled: true,
        createdAt: '2026-07-10',
      },
      {
        id: 'exp-future',
        accountId: 'credit',
        type: 'expense',
        amount: 20_000,
        categoryId: 'food',
        date: '2099-08-10',
        description: 'Laptop - mensualidad 2/12',
        msiPurchaseId: 'msi-1',
        isReconciled: false,
        createdAt: '2026-07-10',
      },
      {
        id: 'inc-match',
        accountId: 'checking',
        type: 'income',
        amount: 50_000,
        categoryId: 'salary',
        date: '2026-07-10',
        description: 'Reembolso Laptop',
        isReconciled: true,
        createdAt: '2026-07-10',
      },
    ])
    const user = userEvent.setup()
    renderPage()

    await user.type(screen.getByRole('textbox', { name: 'Buscar o preguntar' }), 'Laptop')
    const summary = screen.getByRole('region', { name: 'Resumen de búsqueda' })
    expect(within(summary).getByText('Gastaste')).toBeInTheDocument()
    expect(within(summary).getByText('$200.00')).toBeInTheDocument()
    expect(within(summary).getByText(/en 1 gasto\b/i)).toBeInTheDocument()
    expect(within(summary).getByText(/\$200\.00 programados/i)).toBeInTheDocument()
  })

  it('A1-4: shows the monthly summary bar even when no search or filter is active', () => {
    renderPage()

    const monthSummary = screen.getByRole('region', { name: 'Resumen del mes' })
    expect(monthSummary).toHaveTextContent('2 movimientos')
    expect(monthSummary).toHaveTextContent('$123.45')
    expect(monthSummary).toHaveTextContent('+$2,500.00')
  })
})
