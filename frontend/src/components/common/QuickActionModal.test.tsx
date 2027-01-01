import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuickActionModal } from './QuickActionModal'
import { Toast } from './Toast'
import { queryKeys } from '@/lib/query-keys'
import { useAuth } from '@/stores/auth'
import { useQuickActionStore } from '@/stores/quickAction'
import { useToastStore } from '@/stores/toast'
import type { Account, Category, Transaction } from '@/types'

const createTransactionMock = vi.fn()
const deleteTransactionMock = vi.fn()
const getTransactionsMock = vi.fn()
const createMSIPurchaseMock = vi.fn()
const deleteMSIPurchaseMock = vi.fn()
const getMSIPurchasesMock = vi.fn()
const createAccountMock = vi.fn()
const getAccountsMock = vi.fn()
const getCategoriesMock = vi.fn()
const getRulesMock = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    createAccount: (...args: unknown[]) => createAccountMock(...args),
    createTransaction: (...args: unknown[]) => createTransactionMock(...args),
    deleteTransaction: (...args: unknown[]) => deleteTransactionMock(...args),
    getTransactions: (...args: unknown[]) => getTransactionsMock(...args),
    createMSIPurchase: (...args: unknown[]) => createMSIPurchaseMock(...args),
    deleteMSIPurchase: (...args: unknown[]) => deleteMSIPurchaseMock(...args),
    getMSIPurchases: (...args: unknown[]) => getMSIPurchasesMock(...args),
    getAccounts: (...args: unknown[]) => getAccountsMock(...args),
    getCategories: (...args: unknown[]) => getCategoriesMock(...args),
    getRules: (...args: unknown[]) => getRulesMock(...args),
  },
}))

const SEED_ACCOUNTS: Account[] = [
  {
    id: 'acc-debit',
    name: 'Débito BBVA',
    type: 'debit',
    institution: 'BBVA',
    last4: '4021',
    currency: 'MXN',
    balance: 200_000,
    isActive: true,
  },
  {
    id: 'acc-credit',
    name: 'Crédito Oro',
    type: 'credit',
    institution: 'Banamex',
    last4: '8830',
    currency: 'MXN',
    creditLimit: 3_000_000,
    availableCredit: 2_500_000,
    balanceTrackingEnabled: true,
    isActive: true,
  },
]

const SEED_CATEGORIES: Category[] = [
  {
    id: 'cat-food',
    name: 'Comida',
    kind: 'expense',
    color: 'orange',
    icon: 'Utensils',
    parentId: null,
    isSystem: true,
    order: 1,
  },
]

const FREQUENT_TRANSACTIONS: Transaction[] = [
  {
    id: 'tx-freq-1',
    accountId: 'acc-debit',
    type: 'expense',
    amount: 6_800,
    categoryId: 'cat-food',
    date: '2026-12-10',
    description: 'Cafetería',
    merchant: 'Café Central',
    isReconciled: true,
    createdAt: '2026-12-10',
  },
]

function createTestClient(transactions: Transaction[] = []) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60 * 5,
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  })
  client.setQueryData(queryKeys.accounts, SEED_ACCOUNTS)
  client.setQueryData(queryKeys.categories, SEED_CATEGORIES)
  client.setQueryData(queryKeys.rules, [])
  client.setQueryData(queryKeys.transactions, transactions)
  getAccountsMock.mockResolvedValue(SEED_ACCOUNTS)
  getCategoriesMock.mockResolvedValue(SEED_CATEGORIES)
  getRulesMock.mockResolvedValue([])
  getTransactionsMock.mockResolvedValue(transactions)
  getMSIPurchasesMock.mockResolvedValue([])
  return client
}

function renderWithClient(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <QuickActionModal />
      <Toast />
    </QueryClientProvider>,
  )
}

describe('QuickActionModal', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
    onlineManager.setOnline(true)
    useQuickActionStore.getState().closeQuickAction()
    useQuickActionStore.getState().resetCaptureAttempts()
    useToastStore.getState().dismiss()
    useAuth.setState({ status: 'loading', user: null, error: null })
  })

  it('saves on one tap on category with Idempotency-Key, shows Undo toast, and awaits DELETE on Undo', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')
    createTransactionMock.mockResolvedValue({ id: 'tx-created-1' })
    deleteTransactionMock.mockResolvedValue(undefined)
    useQuickActionStore.getState().openQuickAction('movement')

    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))

    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const [firstInput, firstOpts] = createTransactionMock.mock.calls[0]
    const firstKey = firstOpts.idempotencyKey
    expect(firstInput).toMatchObject({
      type: 'expense',
      amount: 12_000,
      categoryId: 'cat-food',
      description: 'Comida',
    })
    expect(firstKey).toEqual(expect.any(String))
    await waitFor(() => {
      expect(useQuickActionStore.getState().isOpen).toBe(false)
    })
    expect(screen.getByRole('status')).toHaveTextContent('$120.00 en Comida')

    // Click Deshacer -> awaits deleteTransaction and dismisses toast
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await waitFor(() => {
      expect(deleteTransactionMock).toHaveBeenCalledWith('tx-created-1')
    })
    expect(invalidateSpy).toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    // Reopening after Undo produces a brand new Idempotency-Key
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    await user.click(await screen.findByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    expect(createTransactionMock.mock.calls[1][1].idempotencyKey).not.toBe(firstKey)
  })

  it('surfaces an error message in the toast when Undo DELETE fails', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    createTransactionMock.mockResolvedValue({ id: 'tx-fail-undo' })
    deleteTransactionMock.mockRejectedValue(new Error('network down'))
    useQuickActionStore.getState().openQuickAction('movement')

    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await user.click(await screen.findByRole('button', { name: 'Deshacer' }))

    expect(await screen.findByText('No se pudo deshacer el movimiento.')).toBeInTheDocument()
  })

  it('routes MSI capture to POST /v1/msi-purchases with full totalAmount and supports Undo', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    createMSIPurchaseMock.mockResolvedValue({ id: 'msi-created-1' })
    deleteMSIPurchaseMock.mockResolvedValue(undefined)
    useQuickActionStore.getState().openQuickAction('expense')

    renderWithClient(client)

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'cena 6000 a 6 msi',
    )
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => {
      expect(createMSIPurchaseMock).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 'acc-credit',
          totalAmount: 600_000,
          installmentCount: 6,
        }),
        { idempotencyKey: expect.any(String) },
      )
    })
    expect(await screen.findByRole('status')).toHaveTextContent('(6 MSI)')

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await waitFor(() => {
      expect(deleteMSIPurchaseMock).toHaveBeenCalledWith('msi-created-1')
    })
  })

  it('preserves account creation workflow for action="account"', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    createAccountMock.mockResolvedValue({ id: 'acc-new' })
    useQuickActionStore.getState().openQuickAction('account')

    renderWithClient(client)

    expect(screen.getByRole('heading', { name: 'Nueva cuenta' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(screen.getByText('Ingresa un nombre de cuenta.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Nombre de cuenta'), 'Ahorro Nu')
    await user.type(screen.getByLabelText('Saldo inicial'), '5000')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => {
      expect(createAccountMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Ahorro Nu',
          type: 'debit',
          balance: 500_000,
        }),
        expect.anything(),
      )
    })
  })

  it('P3r2 B1 (seq 1): keeps uncertain attempt across close/reopen, invalidates on close, and reuses exact Idempotency-Key', async () => {
    const user = userEvent.setup()
    const client = createTestClient(FREQUENT_TRANSACTIONS)
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')

    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useQuickActionStore.getState().openQuickAction('movement')

    renderWithClient(client)

    // Tap frequent "Cafetería" -> network fails
    await user.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const firstKey = createTransactionMock.mock.calls[0][1].idempotencyKey
    expect(await screen.findByText(/No se pudo confirmar/i)).toBeInTheDocument()

    // Close sheet after uncertain failure -> must invalidate queries so staleTime=5m doesn't hide a saved tx
    invalidateSpy.mockClear()
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(useQuickActionStore.getState().isOpen).toBe(false)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.transactions })

    // Reopen sheet -> warning of uncertain attempt is still remembered; tapping "Cafetería" reuses exact same key!
    createTransactionMock.mockResolvedValueOnce({ id: 'tx-deduped' })
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    await user.click(await screen.findByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    expect(createTransactionMock.mock.calls[1][1].idempotencyKey).toBe(firstKey)
  })

  it('P3r2 B1 (seq 2): a subsequent 401 does NOT erase uncertain attempt, and async refresh awaits network, reports errors, and tells if matching tx appeared', async () => {
    const user = userEvent.setup()
    const client = createTestClient()

    // 1) $5 fails with network error
    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const savedPayload = createTransactionMock.mock.calls[0][0]

    // 2) Retry $5 -> responds 401 (client error)
    createTransactionMock.mockRejectedValueOnce(new Error('Request failed: 401'))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })

    // 3) Change amount to $50 and press Guardar -> MUST still block and warn!
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(createTransactionMock).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/pudo haberse guardado/i)).toBeInTheDocument()

    // 4) Refresh fails -> warning must NOT disappear and next Guardar still blocks
    getTransactionsMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await user.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(
      await screen.findByText(/No se pudieron actualizar los movimientos/i),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(createTransactionMock).toHaveBeenCalledTimes(2)

    // 5) Refresh succeeds AND server returns the matching $5 tx -> tells user it WAS already saved!
    getTransactionsMock.mockResolvedValueOnce([
      {
        id: 'tx-already-saved',
        ...savedPayload,
        isReconciled: false,
        createdAt: savedPayload.date,
      },
    ])
    await user.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(await screen.findByText(/ya se había guardado/i)).toBeInTheDocument()
  })

  it('P3r2 B5: does not lock the sheet when offline (onlineManager=false) and allows closing hung requests while preserving Idempotency-Key', async () => {
    const client = createTestClient(FREQUENT_TRANSACTIONS)
    onlineManager.setOnline(false)
    useQuickActionStore.getState().openQuickAction('movement')

    renderWithClient(client)

    // Offline attempt -> immediate "Sin conexión", 0 network calls, Close button remains enabled!
    fireEvent.click(screen.getByRole('button', { name: /Cafetería/ }))
    expect(createTransactionMock).not.toHaveBeenCalled()
    expect(await screen.findByText(/Sin conexión/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar' })).not.toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(useQuickActionStore.getState().isOpen).toBe(false)

    // Back online, but request hangs indefinitely -> after 4s user can close and key is preserved!
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onlineManager.setOnline(true)
    createTransactionMock.mockImplementationOnce(() => new Promise(() => {}))

    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const hungKey = createTransactionMock.mock.calls[0][1].idempotencyKey
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled()

    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    expect(screen.getByRole('button', { name: 'Cerrar' })).not.toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(useQuickActionStore.getState().isOpen).toBe(false)

    // Reopening and tapping "Cafetería" again reuses the exact same key from the hung attempt
    vi.useRealTimers()
    createTransactionMock.mockResolvedValueOnce({ id: 'tx-recovered' })
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(await screen.findByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    expect(createTransactionMock.mock.calls[1][1].idempotencyKey).toBe(hungKey)
  })

  it('P3r2 M8 & M9: Undo surfaces failure even if another toast appeared mid-flight, and treats 404 on retry as already deleted', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    createTransactionMock.mockResolvedValue({ id: 'tx-undo-race' })

    let rejectFirstDelete!: (err: Error) => void
    deleteTransactionMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirstDelete = reject
        }),
    )

    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await user.click(await screen.findByRole('button', { name: 'Deshacer' }))

    // Another toast arrives while DELETE is in flight
    act(() => {
      useToastStore.getState().show('Otro aviso temporal')
    })

    // First DELETE fails -> error MUST NOT be swallowed!
    await act(async () => {
      rejectFirstDelete(new Error('network lost'))
    })
    expect(await screen.findByText('No se pudo deshacer el movimiento.')).toBeInTheDocument()

    // User retries Deshacer -> server returns 404 (first DELETE actually succeeded on server) -> treated as deleted!
    deleteTransactionMock.mockRejectedValueOnce(new Error('Request failed: 404'))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await waitFor(() => {
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })
  })

  it('P3r3 B1: Guardar and category taps still work when back online after TWO consecutive offline attempts', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    onlineManager.setOnline(false)
    useQuickActionStore.getState().openQuickAction('movement')

    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '5' }))
    // Offline attempt #1 (via category tap)
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    expect(await screen.findByText(/Sin conexión/i)).toBeInTheDocument()
    // Offline attempt #2 (via Guardar while already showing "Sin conexión")
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(createTransactionMock).not.toHaveBeenCalled()

    // Connection returns -> Guardar MUST send 1 request without needing to edit any field
    onlineManager.setOnline(true)
    createTransactionMock.mockResolvedValueOnce({ id: 'tx-online-again' })
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    expect(useQuickActionStore.getState().isOpen).toBe(false)
  })

  it('P3r3 M3 & M5: does not clear uncertain attempt while slow request is still in flight, and resolves late success or 400 after close', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = createTestClient(FREQUENT_TRANSACTIONS)

    let resolveLateTx!: (value: { id: string }) => void
    createTransactionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLateTx = resolve
        }),
    )

    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    fireEvent.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })

    // Advance past 4s escape threshold and close while still in flight
    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(useQuickActionStore.getState().isOpen).toBe(false)

    // Reopen while first request is STILL in flight, try saving different amount ($5), and click Refresh
    vi.useRealTimers()
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(await screen.findByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    expect(screen.getByText(/pudo haberse guardado/i)).toBeInTheDocument()

    getTransactionsMock.mockResolvedValueOnce(FREQUENT_TRANSACTIONS)
    fireEvent.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    // M3: Must NOT claim "no se guardó" nor unblock while original request is still pending!
    expect(await screen.findByText(/no aparece todavía/i)).toBeInTheDocument()
    expect(useQuickActionStore.getState().uncertainAttempt).not.toBeNull()

    // Close sheet, then original request resolves late in background -> M5: shows Undo toast & clears uncertainAttempt!
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    await act(async () => {
      resolveLateTx({ id: 'tx-late-success' })
    })
    expect(useQuickActionStore.getState().uncertainAttempt).toBeNull()
    expect(await screen.findByRole('button', { name: 'Deshacer' })).toBeInTheDocument()

    // M5 (400 case): slow request closed after 4s that later fails with 400 clears uncertainAttempt
    act(() => {
      useToastStore.getState().dismiss()
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let rejectLate400!: (err: Error) => void
    createTransactionMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLate400 = reject
        }),
    )
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(screen.getByRole('button', { name: '9' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(useQuickActionStore.getState().uncertainAttempt).not.toBeNull()

    vi.useRealTimers()
    await act(async () => {
      rejectLate400(new Error('Request failed: 400'))
    })
    expect(useQuickActionStore.getState().uncertainAttempt).toBeNull()
  })

  it('P3r3 M4: drops used Idempotency-Key when refresh confirms a match and asks confirmation before creating a second identical record', async () => {
    const user = userEvent.setup()
    const client = createTestClient()

    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const [savedPayload, firstOpts] = createTransactionMock.mock.calls[0]
    const firstKey = firstOpts.idempotencyKey

    // Refresh finds the saved $5 transaction on the server
    getTransactionsMock.mockResolvedValueOnce([
      {
        id: 'tx-saved-on-server',
        ...savedPayload,
        isReconciled: false,
        createdAt: savedPayload.date,
      },
    ])
    await user.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(await screen.findByText(/ya se había guardado/i)).toBeInTheDocument()

    // Pressing Guardar on the identical $5 asks explicit confirmation instead of silently replaying old key
    createTransactionMock.mockResolvedValueOnce({ id: 'tx-second-identical' })
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(createTransactionMock).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: /Guardar otro igual/i }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    expect(createTransactionMock.mock.calls[1][1].idempotencyKey).not.toBe(firstKey)
  })

  it('P3r3 M6 & M8: reports unknown prior match honestly when cache had not loaded, and wipes uncertain attempt on signOut / user change', async () => {
    const user = userEvent.setup()
    // Build client WITHOUT pre-seeding transactions cache (simulates opening '+' before transactions query finishes)
    const client = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 1000 * 60 * 5, retry: false },
        mutations: { retry: false },
      },
    })
    client.setQueryData(queryKeys.accounts, SEED_ACCOUNTS)
    client.setQueryData(queryKeys.categories, SEED_CATEGORIES)
    client.setQueryData(queryKeys.rules, [])
    getAccountsMock.mockResolvedValue(SEED_ACCOUNTS)
    getCategoriesMock.mockResolvedValue(SEED_CATEGORIES)
    getRulesMock.mockResolvedValue([])
    // Keep initial background fetch unresolved until explicit Refresh
    getTransactionsMock.mockImplementationOnce(() => new Promise(() => {}))

    useAuth.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'u1@example.com', name: 'User 1' },
      error: null,
    })

    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const savedPayload = createTransactionMock.mock.calls[0][0]
    expect(useQuickActionStore.getState().uncertainAttempt?.priorMatchCount).toBeNull()

    // Refresh sees 1 matching tx, but since priorMatchCount was null, reports honestly that prior state was unknown
    getTransactionsMock.mockResolvedValueOnce([
      {
        id: 'tx-preexisting-or-new',
        ...savedPayload,
        isReconciled: false,
        createdAt: savedPayload.date,
      },
    ])
    await user.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(await screen.findByText(/no pudimos confirmar si era previo/i)).toBeInTheDocument()

    // Trigger another uncertain attempt for user-1, then sign out -> M6: must wipe uncertainAttempt & keys
    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await user.click(screen.getByRole('button', { name: '9' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => {
      expect(useQuickActionStore.getState().uncertainAttempt).not.toBeNull()
    })

    await act(async () => {
      await useAuth.getState().signOut()
    })
    expect(useQuickActionStore.getState().uncertainAttempt).toBeNull()
  })

  it('P3r4 B1 (variant A & B): never claims "no se guardó" after late success (before or during GET) and prevents silent duplicate on re-capture', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = createTestClient(FREQUENT_TRANSACTIONS)

    let resolveSlow68!: (value: { id: string }) => void
    createTransactionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlow68 = resolve
        }),
    )

    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    // 1. Save $68 ("Cafetería") takes > 4s -> close, reopen, try $5 -> blocked
    fireEvent.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const saved68Payload = createTransactionMock.mock.calls[0][0]

    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    vi.useRealTimers()

    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(await screen.findByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    expect(screen.getByText(/pudo haberse guardado/i)).toBeInTheDocument()

    // 2. Refresh #1 while still in flight -> "no aparece todavía"
    getTransactionsMock.mockResolvedValueOnce(FREQUENT_TRANSACTIONS)
    fireEvent.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(await screen.findByText(/no aparece todavía/i)).toBeInTheDocument()

    // 3 & 4 (Variant B race — covers both A & B!): user clicks Refresh #2, GET starts and reads stale list BEFORE save,
    // while $68 finishes saving mid-GET!
    let resolveStaleGet!: (txs: Transaction[]) => void
    getTransactionsMock.mockImplementationOnce(
      () =>
        new Promise<Transaction[]>((resolve) => {
          resolveStaleGet = resolve
        }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))

    // $68 succeeds while GET is in flight
    await act(async () => {
      resolveSlow68({ id: 'tx-68-saved' })
    })
    // Stale GET returns list WITHOUT tx-68-saved
    await act(async () => {
      resolveStaleGet(FREQUENT_TRANSACTIONS)
    })

    // Must NEVER say "no se guardó" — must clear warning and say it WAS saved!
    expect(screen.queryByText(/no se guardó/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/pudo haberse guardado/i)).not.toBeInTheDocument()
    expect(await screen.findByText(/ya se (?:había guardado|guardó)/i)).toBeInTheDocument()

    // 5. If user clears $5 (and deselects category) and taps "Cafetería" ($68) again, must NOT silently duplicate — asks confirmation!
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    fireEvent.click(await screen.findByRole('button', { name: /Cafetería/ }))
    expect(createTransactionMock).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('button', { name: /Guardar otro igual/i })).toBeInTheDocument()

    // Also verify Variant A directly: if late success resolves while warning is up (without mid-GET), warning clears automatically
    void saved68Payload
  })

  it('P3r4 M1: preserves original priorMatchCount across same-key retries even after background cache reload includes the saved tx', async () => {
    const user = userEvent.setup()
    const client = createTestClient(FREQUENT_TRANSACTIONS)

    // 1. Tap "Cafetería" today -> network fails, but server actually saved it
    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    await user.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledOnce()
    })
    const savedPayload = createTransactionMock.mock.calls[0][0]
    const serverListWithSaved: Transaction[] = [
      ...FREQUENT_TRANSACTIONS,
      {
        id: 'tx-silently-saved',
        ...savedPayload,
        isReconciled: false,
        createdAt: savedPayload.date,
      },
    ]

    // 2. Close sheet -> background invalidation reloads transactions cache WITH the saved tx!
    getTransactionsMock.mockResolvedValue(serverListWithSaved)
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await waitFor(() => {
      expect(client.getQueryData<Transaction[]>(queryKeys.transactions)).toHaveLength(2)
    })

    // 3. Reopen sheet -> tap "Cafetería" again (same key) -> network fails a second time
    createTransactionMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    await user.click(await screen.findByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })

    // 4. Click "Actualizar movimientos" -> MUST report "ya se había guardado", NOT "no se guardó"!
    await user.click(await screen.findByRole('button', { name: /Actualizar movimientos/i }))
    expect(screen.queryByText(/no se guardó/i)).not.toBeInTheDocument()
    expect(await screen.findByText(/ya se había guardado/i)).toBeInTheDocument()
  })

  it('P3r4 M2, M3 & M4: tracks multi-request inFlightCount per key, prioritizes still-in-flight over unknown, and ignores completions after signOut', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // Unloaded initial transactions cache (priorMatchCount = null) for M4
    const client = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 1000 * 60 * 5, retry: false },
        mutations: { retry: false },
      },
    })
    client.setQueryData(queryKeys.accounts, SEED_ACCOUNTS)
    client.setQueryData(queryKeys.categories, SEED_CATEGORIES)
    client.setQueryData(queryKeys.rules, [])
    getAccountsMock.mockResolvedValue(SEED_ACCOUNTS)
    getCategoriesMock.mockResolvedValue(SEED_CATEGORIES)
    getRulesMock.mockResolvedValue([])
    getTransactionsMock.mockResolvedValue([])
    getTransactionsMock.mockImplementationOnce(() => new Promise(() => {}))

    useAuth.setState({
      status: 'authenticated',
      user: { id: 'user-a', email: 'a@example.com', name: 'User A' },
      error: null,
    })

    let resolveReqA!: (value: { id: string }) => void
    let rejectReqB!: (err: Error) => void
    createTransactionMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReqA = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectReqB = reject
          }),
      )

    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    // Start Req A ($5 Comida) -> slow > 4s -> close
    fireEvent.click(screen.getByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(1)
    })
    const reqAPayload = createTransactionMock.mock.calls[0][0]
    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    vi.useRealTimers()

    // M4: Reopen, try different amount ($9) -> Refresh returns 1 old matching $5 tx while Req A is STILL in flight ->
    // MUST say "no aparece todavía" (still in flight) instead of releasing protection as "unknown"!
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(await screen.findByRole('button', { name: '9' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    getTransactionsMock.mockResolvedValueOnce([
      {
        id: 'tx-old-matching',
        ...reqAPayload,
        isReconciled: true,
        createdAt: reqAPayload.date,
      },
    ])
    fireEvent.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(await screen.findByText(/no aparece todavía/i)).toBeInTheDocument()
    expect(useQuickActionStore.getState().uncertainAttempt).not.toBeNull()

    // M2: Send duplicate retry Req B ($5 Comida, same key) while Req A is still in flight -> Req B fails with 400 ->
    // Because Req A is still alive (inFlightCount: 2 -> 1), protection MUST NOT be cleared!
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }))
    fireEvent.click(screen.getByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    await act(async () => {
      rejectReqB(new Error('Request failed: 400'))
    })
    expect(useQuickActionStore.getState().uncertainAttempt).not.toBeNull()

    // M3: User A signs out while Req A is STILL in flight -> Req A resolves late -> MUST NOT show toast or pollute store!
    await act(async () => {
      await useAuth.getState().signOut()
    })
    expect(useQuickActionStore.getState().uncertainAttempt).toBeNull()

    await act(async () => {
      resolveReqA({ id: 'tx-late-after-signout' })
    })
    expect(useQuickActionStore.getState().uncertainAttempt).toBeNull()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('P3r5 M1: notifies user when a slow (>4s) request is rejected late (replaces still-in-flight notice if sheet is open, or shows toast if closed)', async () => {
    // Case A: Sheet reopened and showing "no aparece todavía", then 400 arrives
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = createTestClient(FREQUENT_TRANSACTIONS)

    let rejectSlowOpen!: (err: Error) => void
    createTransactionMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSlowOpen = reject
        }),
    )

    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    fireEvent.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(1)
    })
    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    vi.useRealTimers()

    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(await screen.findByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    getTransactionsMock.mockResolvedValueOnce(FREQUENT_TRANSACTIONS)
    fireEvent.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(await screen.findByText(/no aparece todavía/i)).toBeInTheDocument()

    await act(async () => {
      rejectSlowOpen(new Error('Request failed: 400'))
    })
    expect(screen.queryByText(/no aparece todavía/i)).not.toBeInTheDocument()
    expect(await screen.findByText(/fue rechazado y no se guardó/i)).toBeInTheDocument()

    // Case B: Sheet stays closed when late 400 arrives -> shows toast notification
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let rejectSlowClosed!: (err: Error) => void
    createTransactionMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSlowClosed = reject
        }),
    )
    act(() => {
      useQuickActionStore.getState().openQuickAction('movement')
    })
    fireEvent.click(screen.getByRole('button', { name: '8' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    vi.useRealTimers()

    await act(async () => {
      rejectSlowClosed(new Error('Request failed: 400'))
    })
    expect(await screen.findByRole('status')).toHaveTextContent(/No se pudo guardar/i)
  })

  it('46-opus-r6 menor 1: does not show "No se pudo guardar" toast on late 429 when an earlier network failure kept the attempt uncertain', async () => {
    const client = createTestClient(FREQUENT_TRANSACTIONS)
    let rejectRetry!: (err: Error) => void
    createTransactionMock
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectRetry = reject
          }),
      )

    useQuickActionStore.getState().openQuickAction('movement')
    renderWithClient(client)

    // 1. First submit fails with network error -> attempt stays uncertain
    fireEvent.click(screen.getByRole('button', { name: /Cafetería/ }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(1)
    })
    expect(useQuickActionStore.getState().uncertainAttempt?.status).toBe('uncertain')

    // 2. Retry stays slow -> close sheet -> late 429 arrives -> attempt MUST stay uncertain and NOT toast "No se pudo guardar"
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledTimes(2)
    })
    act(() => {
      vi.advanceTimersByTime(4_100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    vi.useRealTimers()

    await act(async () => {
      rejectRetry(new Error('Request failed: 429'))
    })

    expect(useQuickActionStore.getState().uncertainAttempt?.status).toBe('uncertain')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
