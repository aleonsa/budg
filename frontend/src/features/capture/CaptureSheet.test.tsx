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

  it('does not auto-focus free-text or Cerrar, and saves in one tap on category with double-tap guard', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    const freeTextInput = screen.getByRole('textbox', { name: 'Escribe tu movimiento' })
    expect(freeTextInput).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'Cerrar' })).not.toHaveFocus()
    expect(screen.getByRole('dialog')).toHaveFocus()

    // Enter 250 via keypad + physical keyboard
    await user.click(screen.getByRole('button', { name: '2' }))
    await user.click(screen.getByRole('button', { name: '5' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: '0' })

    // Synchronous double-tap on category fires ONLY ONE save
    const foodBtn = screen.getByRole('button', { name: 'Comida' })
    fireEvent.click(foodBtn)
    fireEvent.click(foodBtn)

    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      type: 'expense',
      amount: 25_000,
      categoryId: 'cat-food',
      description: 'Comida',
      accountId: 'acc-debit',
    })
  })

  it('saves in one tap when tapping a frequent expense with double-tap protection', () => {
    const { onSubmit } = renderSheet()
    const freqBtn = screen.getByRole('button', { name: /Cafetería/ })

    fireEvent.click(freqBtn)
    fireEvent.click(freqBtn)

    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 6_800,
        description: 'Cafetería',
        merchant: 'Café Central',
        categoryId: 'cat-food',
      }),
    )
  })

  it('requires explicit Guardar for MSI (category tap only selects) and sends full totalAmount', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'tele 8999 a 18 msi',
    )
    expect(screen.getByText('$8,999')).toBeInTheDocument()
    expect(screen.getByText('Monto total (18 MSI)')).toBeInTheDocument()

    // Tapping a category while MSI is enabled ONLY selects, does not auto-save
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    expect(onSubmit).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'expense',
        amount: 899_900,
        msiInstallmentCount: 18,
        accountId: 'acc-credit',
        categoryId: 'cat-food',
        description: 'Tele',
      }),
    )
  })

  it('B4: binds Idempotency-Key to final payload and warns on edits after uncertain network/5xx failure', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    const { onSubmit, rerender } = renderSheet({
      transactions: [],
      submitErrorKind: null,
      onRefreshTransactions: onRefresh,
    })

    // Type 50 via text -> Guardar -> edit 50->500->50 -> same payload => same Idempotency-Key
    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Detalles' }))
    await user.type(screen.getByLabelText('Descripción (opcional)'), 'Pan')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    const key1 = onSubmit.mock.calls[0][0].idempotencyKey

    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit.mock.calls[1][0].idempotencyKey).toBe(key1)

    // Simulate uncertain network/5xx failure
    rerender(
      <CaptureSheet
        open
        initialType="expense"
        accounts={ACCOUNTS}
        categories={CATEGORIES}
        rules={RULES}
        transactions={[]}
        submitting={false}
        submitError="No se pudo confirmar si el movimiento se guardó."
        submitErrorKind="uncertain"
        onRefreshTransactions={onRefresh}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )

    // Changing payload after uncertain error blocks creating a second record until refreshed
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/El intento anterior pudo haberse guardado/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Actualizar movimientos/i }))
    expect(onRefresh).toHaveBeenCalledOnce()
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

  it('preserves defaultDate, arbitrary dates, and optional description/merchant in Mover', async () => {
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

  it('B1: drops values that disappear when editing/clearing free text and resets on Mover', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()
    const input = screen.getByRole('textbox', { name: 'Escribe tu movimiento' })

    await user.type(input, 'tele 8999 a 12 msi')
    await user.clear(input)
    await user.type(input, 'tele 8999')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 899_900,
        accountId: 'acc-debit',
      }),
    )
    expect(onSubmit.mock.calls[0][0].msiInstallmentCount).toBeUndefined()

    await user.clear(input)
    await user.type(input, '250 tacos ayer con crédito')
    await user.clear(input)
    await user.type(input, 'uber')
    expect(screen.getByText('$0')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, '250 tacos ayer')
    await user.click(screen.getByRole('button', { name: 'Mover' }))
    expect(screen.getByText('$0')).toBeInTheDocument()
  })

  it('B2: blocks both one-tap category save and Guardar when ambiguous.* is unresolved', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      '250 tacos el 15 con santander',
    )

    // Tapping a category while date & account are ambiguous MUST NOT save
    await user.click(screen.getByRole('button', { name: 'Comida' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(
      screen.getByText(
        'No se entendió la fecha del texto. Elige la fecha exacta antes de guardar.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Confirma la cuenta antes de guardar.')).toBeInTheDocument()

    // Resolving both date and account lets Guardar succeed
    await user.click(screen.getByRole('button', { name: 'Ayer' }))
    await user.selectOptions(screen.getByLabelText('Cuenta'), 'acc-credit')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('B3: preserves manual amount edits over free-text re-parsing', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet()
    const input = screen.getByRole('textbox', { name: 'Escribe tu movimiento' })

    await user.type(input, '250 tacos')
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await user.click(screen.getByRole('button', { name: '9' }))
    await user.type(input, ' ')

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 25_900,
        categoryId: 'cat-food',
      }),
    )
  })

  it('B5: rejects selecting the same account as transfer destination without silent substitution', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet({ initialType: 'transfer' })

    await user.click(screen.getByRole('button', { name: '1' }))
    await user.click(screen.getByRole('button', { name: '0' }))
    await user.selectOptions(screen.getByLabelText('Cuenta destino'), 'acc-debit')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-debit')

    await user.click(screen.getByRole('button', { name: /Guardar/ }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('La cuenta de destino debe ser distinta.')).toBeInTheDocument()
  })

  it('B6/M4: submits on Enter after typing physical keyboard digits with comma decimal without closing', async () => {
    const user = userEvent.setup()
    const { onSubmit, onClose } = renderSheet()
    const dialog = screen.getByRole('dialog')

    await user.type(screen.getByRole('textbox', { name: 'Escribe tu movimiento' }), 'tacos')
    dialog.focus()
    fireEvent.keyDown(dialog, { key: '1' })
    fireEvent.keyDown(dialog, { key: ',' })
    fireEvent.keyDown(dialog, { key: '5' })
    fireEvent.keyDown(dialog, { key: 'Enter' })

    expect(onClose).not.toHaveBeenCalled()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 150,
        categoryId: 'cat-food',
      }),
    )
  })

  it('B7/M1: shows frequent expenses OR category grid (not both) and blocks closing while submitting', async () => {
    const user = userEvent.setup()
    const { onClose } = renderSheet({ submitting: true })

    expect(screen.getByRole('button', { name: /Cafetería/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Comida' })).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('validates zero amount and out-of-range MSI months', async () => {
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
  })
})
