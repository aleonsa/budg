import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuickActionModal } from './QuickActionModal'
import { useQuickActionStore } from '@/stores/quickAction'
import { useToastStore } from '@/stores/toast'

const createTxMutate = vi.fn()
const createMsiMutate = vi.fn()
const createAccMutate = vi.fn()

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
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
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

  it('submits a transaction with Idempotency-Key and shows confirmation toast without Undo', async () => {
    const user = userEvent.setup()
    createTxMutate.mockImplementation((_input, opts) => opts?.onSuccess?.())
    useQuickActionStore.getState().openQuickAction('movement')

    render(<QuickActionModal />)

    await user.click(screen.getByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(createTxMutate).toHaveBeenCalledOnce()
    expect(createTxMutate.mock.calls[0][0]).toMatchObject({
      type: 'expense',
      amount: 12_000,
      categoryId: 'cat-food',
      description: 'Comida',
      idempotencyKey: expect.any(String),
    })
    expect(useToastStore.getState().current?.message).toBe('$120.00 en Comida')
    expect(useQuickActionStore.getState().isOpen).toBe(false)
  })

  it('routes MSI capture to POST /v1/msi-purchases with full totalAmount', async () => {
    const user = userEvent.setup()
    createMsiMutate.mockImplementation((_input, opts) => opts?.onSuccess?.())
    useQuickActionStore.getState().openQuickAction('expense')

    render(<QuickActionModal />)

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
    expect(useToastStore.getState().current?.message).toContain('(6 MSI)')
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
