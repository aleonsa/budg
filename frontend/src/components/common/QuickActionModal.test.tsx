import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuickActionModal } from './QuickActionModal'
import { Toast } from './Toast'
import { useQuickActionStore } from '@/stores/quickAction'
import { useToastStore } from '@/stores/toast'

const createTxMutate = vi.fn()
const createMsiMutate = vi.fn()
const createAccMutate = vi.fn()
const deleteTransactionMock = vi.fn()
const deleteMSIPurchaseMock = vi.fn()
const invalidateQueriesMock = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    createAccount: vi.fn(),
    deleteTransaction: (...args: unknown[]) => deleteTransactionMock(...args),
    deleteMSIPurchase: (...args: unknown[]) => deleteMSIPurchaseMock(...args),
  },
}))

vi.mock('@/hooks/useQueries', () => ({
  useAccounts: () => ({
    data: [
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
    ],
  }),
  useCategories: () => ({
    data: [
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
    ],
  }),
  useRules: () => ({ data: [] }),
  useTransactions: () => ({ data: [] }),
}))

vi.mock('@/hooks/useTransactionMutations', () => ({
  useCreateTransaction: () => ({
    isPending: false,
    error: null,
    mutate: createTxMutate,
    reset: vi.fn(),
  }),
}))

vi.mock('@/hooks/useMSIPurchaseMutations', () => ({
  useCreateMSIPurchase: () => ({
    isPending: false,
    error: null,
    mutate: createMsiMutate,
    reset: vi.fn(),
  }),
}))

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: invalidateQueriesMock }),
  useMutation: () => ({
    isPending: false,
    error: null,
    mutate: createAccMutate,
    reset: vi.fn(),
  }),
}))

describe('QuickActionModal', () => {
  afterEach(() => {
    vi.clearAllMocks()
    useQuickActionStore.getState().closeQuickAction()
    useToastStore.getState().dismiss()
  })

  it('saves on one tap on category with Idempotency-Key, shows Undo toast, and awaits DELETE on Undo', async () => {
    const user = userEvent.setup()
    createTxMutate.mockImplementation((_input, opts) => opts?.onSuccess?.({ id: 'tx-created-1' }))
    deleteTransactionMock.mockResolvedValue(undefined)
    useQuickActionStore.getState().openQuickAction('movement')

    render(
      <>
        <QuickActionModal />
        <Toast />
      </>,
    )

    await user.click(screen.getByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))

    expect(createTxMutate).toHaveBeenCalledOnce()
    const firstKey = createTxMutate.mock.calls[0][0].idempotencyKey
    expect(createTxMutate.mock.calls[0][0]).toMatchObject({
      type: 'expense',
      amount: 12_000,
      categoryId: 'cat-food',
      description: 'Comida',
      idempotencyKey: expect.any(String),
    })
    expect(useQuickActionStore.getState().isOpen).toBe(false)
    expect(screen.getByRole('status')).toHaveTextContent('$120.00 en Comida')

    // Click Deshacer -> awaits deleteTransaction and dismisses toast
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await waitFor(() => {
      expect(deleteTransactionMock).toHaveBeenCalledWith('tx-created-1')
    })
    expect(invalidateQueriesMock).toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Reopening after Undo produces a brand new Idempotency-Key
    useQuickActionStore.getState().openQuickAction('movement')
    await user.click(await screen.findByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    expect(createTxMutate.mock.calls[1][0].idempotencyKey).not.toBe(firstKey)
  })

  it('surfaces an error message in the toast when Undo DELETE fails', async () => {
    const user = userEvent.setup()
    createTxMutate.mockImplementation((_input, opts) => opts?.onSuccess?.({ id: 'tx-fail-undo' }))
    deleteTransactionMock.mockRejectedValue(new Error('network down'))
    useQuickActionStore.getState().openQuickAction('movement')

    render(
      <>
        <QuickActionModal />
        <Toast />
      </>,
    )

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))

    expect(await screen.findByText('No se pudo deshacer el movimiento.')).toBeInTheDocument()
  })

  it('routes MSI capture to POST /v1/msi-purchases with full totalAmount and supports Undo', async () => {
    const user = userEvent.setup()
    createMsiMutate.mockImplementation((_input, opts) => opts?.onSuccess?.({ id: 'msi-created-1' }))
    deleteMSIPurchaseMock.mockResolvedValue(undefined)
    useQuickActionStore.getState().openQuickAction('expense')

    render(
      <>
        <QuickActionModal />
        <Toast />
      </>,
    )

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'cena 6000 a 6 msi',
    )
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(createMsiMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-credit',
        totalAmount: 600_000,
        installmentCount: 6,
        idempotencyKey: expect.any(String),
      }),
      expect.any(Object),
    )
    expect(screen.getByRole('status')).toHaveTextContent('(6 MSI)')

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await waitFor(() => {
      expect(deleteMSIPurchaseMock).toHaveBeenCalledWith('msi-created-1')
    })
  })

  it('preserves account creation workflow for action="account"', async () => {
    const user = userEvent.setup()
    createAccMutate.mockImplementation((_input, opts) => opts?.onSuccess?.())
    useQuickActionStore.getState().openQuickAction('account')

    render(<QuickActionModal />)

    expect(screen.getByRole('heading', { name: 'Nueva cuenta' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(screen.getByText('Ingresa un nombre de cuenta.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Nombre de cuenta'), 'Ahorro Nu')
    await user.type(screen.getByLabelText('Saldo inicial'), '5000')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(createAccMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Ahorro Nu',
        type: 'debit',
        balance: 500_000,
      }),
      expect.any(Object),
    )
  })
})
