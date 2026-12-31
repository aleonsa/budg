import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CaptureSheet } from './CaptureSheet'
import { useAgentStore } from '@/stores/agent'
import type { Account, Category, Rule, Transaction } from '@/types'

const ACCOUNTS: Account[] = [
  {
    id: 'acc-debit',
    name: 'Débito BBVA',
    type: 'debit',
    institution: 'BBVA',
    last4: '4021',
    currency: 'MXN',
    balance: 2_000_000,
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

const CATEGORIES: Category[] = [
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
  {
    id: 'cat-home',
    name: 'Casa',
    kind: 'expense',
    color: 'yellow',
    icon: 'Home',
    parentId: null,
    isSystem: true,
    order: 2,
  },
  {
    id: 'cat-salary',
    name: 'Nómina',
    kind: 'income',
    color: 'green',
    icon: 'Briefcase',
    parentId: null,
    isSystem: true,
    order: 3,
  },
]

const TRANSACTIONS: Transaction[] = [
  {
    id: 'tx-1',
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
  {
    id: 'tx-2',
    accountId: 'acc-debit',
    type: 'expense',
    amount: 6_800,
    categoryId: 'cat-food',
    date: '2026-12-15',
    description: 'Cafetería',
    merchant: 'Café Central',
    isReconciled: true,
    createdAt: '2026-12-15',
  },
]

const RULES: Rule[] = [
  {
    id: 'rule-1',
    field: 'description',
    operator: 'contains',
    value: 'tacos',
    categoryId: 'cat-food',
    isActive: true,
    priority: 1,
  },
]

describe('CaptureSheet', () => {
  afterEach(() => {
    document.body.style.overflow = ''
    useAgentStore.getState().setOpen(false)
    useAgentStore.getState().clearDraft()
  })

  function renderSheet(overrides: Partial<React.ComponentProps<typeof CaptureSheet>> = {}) {
    const onSubmit = vi.fn()
    const onClose = vi.fn()
    const utils = render(
      <CaptureSheet
        open
        initialType="expense"
        accounts={ACCOUNTS}
        categories={CATEGORIES}
        rules={RULES}
        transactions={TRANSACTIONS}
        submitting={false}
        submitError={null}
        onClose={onClose}
        onSubmit={onSubmit}
        {...overrides}
      />,
    )
    return { ...utils, onSubmit, onClose }
  }

  it('does not auto-focus free-text input and requires explicit Guardar after selecting a category', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    const freeTextInput = screen.getByRole('textbox', { name: 'Escribe tu movimiento' })
    expect(freeTextInput).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'Cerrar' })).toHaveFocus()

    // Enter 250 via on-screen keypad + physical keyboard
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '5' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: '0' })

    // Selecting a category must NOT save
    const foodBtn = screen.getByRole('button', { name: 'Comida' })
    await user.click(foodBtn)
    expect(foodBtn).toHaveAttribute('aria-pressed', 'true')
    expect(onSubmit).not.toHaveBeenCalled()

    // Explicit Guardar submits once
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      type: 'expense',
      amount: 25_000,
      categoryId: 'cat-food',
      description: 'Comida',
      accountId: 'acc-debit',
    })
  })

  it('prefills without saving when tapping a frequent expense', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.click(screen.getByRole('button', { name: /Cafetería/ }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('$68')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 6_800,
        description: 'Cafetería',
        merchant: 'Café Central',
        categoryId: 'cat-food',
      }),
    )
  })

  it('parses free-text MSI and sends full totalAmount (never divided) with arbitrary months 2..60', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'tele 8999 a 18 msi',
    )
    expect(screen.getByText('$8,999')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'expense',
        amount: 899_900,
        msiInstallmentCount: 18,
        accountId: 'acc-credit',
        categoryId: 'cat-home',
        description: 'Tele',
      }),
    )
  })

  it('reuses the same Idempotency-Key on retry and regenerates it when payload changes', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Comida' }))

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(onSubmit).toHaveBeenCalledTimes(2)
    const firstKey = onSubmit.mock.calls[0][0].idempotencyKey
    const retryKey = onSubmit.mock.calls[1][0].idempotencyKey
    expect(retryKey).toBe(firstKey)

    // Edit amount -> new key
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit.mock.calls[2][0].idempotencyKey).not.toBe(firstKey)
  })

  it('opens the existing assistant with draft text when the parser cannot resolve cleanly', async () => {
    const user = userEvent.setup()
    const { onClose } = renderSheet()

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      '250 tacos y 95 uber',
    )
    const askBtn = screen.getByRole('button', { name: 'Habla con budg' })
    expect(askBtn).toBeInTheDocument()

    await user.click(askBtn)
    expect(onClose).toHaveBeenCalledOnce()
    expect(useAgentStore.getState().open).toBe(true)
    expect(useAgentStore.getState().draft).toBe('250 tacos y 95 uber')
  })

  it('preserves defaultDate, arbitrary dates, and optional description/merchant across modes', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet({ defaultDate: '2026-11-05' })

    expect(screen.getByLabelText('Fecha')).toHaveValue('2026-11-05')

    await user.click(screen.getByRole('button', { name: 'Mover' }))
    await user.click(screen.getByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: '0' }))

    await user.click(screen.getByRole('button', { name: 'Detalles' }))
    await user.type(screen.getByLabelText('Descripción (opcional)'), 'Pago mensual')
    await user.type(screen.getByLabelText('Comercio (opcional)'), 'Banamex')

    await user.click(screen.getByRole('button', { name: /Guardar movimiento/ }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'transfer',
        amount: 10_000,
        date: '2026-11-05',
        description: 'Pago mensual',
        merchant: 'Banamex',
        categoryId: null,
        accountId: 'acc-debit',
        transferToAccountId: 'acc-credit',
      }),
    )
  })

  it('shows validation errors for zero amount, invalid MSI range, and same-account transfer', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(screen.getByText('Ingresa un monto mayor a cero.')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Sin MSI' }))
    const msiInput = screen.getByLabelText('Meses sin intereses')
    await user.clear(msiInput)
    await user.type(msiInput, '61')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(screen.getByText('Elige entre 2 y 60 meses.')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()

    // Same-account transfer validation when only 1 account exists
    renderSheet({ accounts: [ACCOUNTS[0]], initialType: 'transfer' })
    const saveButtons = screen.getAllByRole('button', { name: 'Guardar' })
    await user.click(saveButtons[saveButtons.length - 1])
    expect(screen.getByText('Selecciona una cuenta de destino.')).toBeInTheDocument()
  })

  it('supports decimal input, backspace, date presets, income mode, and Escape close', async () => {
    const user = userEvent.setup()
    const { onSubmit, onClose } = renderSheet()

    await user.click(screen.getByRole('button', { name: 'Ingreso' }))
    await user.click(screen.getByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: 'Punto decimal' }))
    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '5' }))
    expect(screen.getByText('$1.25')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Hoy' }))
    await user.click(screen.getByRole('button', { name: 'Ayer' }))
    await user.click(screen.getByRole('button', { name: 'Nómina' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'income',
        amount: 125,
        categoryId: 'cat-salary',
      }),
    )

    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('refuses to silently assume defaults when free-text date, account, or MSI is ambiguous', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      '250 tacos el 15 con santander',
    )

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(
      screen.getByText(
        'No se entendió la fecha del texto. Elige la fecha exacta antes de guardar.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Confirma la cuenta antes de guardar.')).toBeInTheDocument()

    // Explicitly resolve both date and account -> now Guardar succeeds
    await user.click(screen.getByRole('button', { name: 'Ayer' }))
    await user.selectOptions(screen.getByLabelText('Cuenta'), 'acc-credit')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledOnce()
  })
})
