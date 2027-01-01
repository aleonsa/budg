import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CaptureSheet } from './CaptureSheet'
import { today } from '@/lib/date'
import { useAgentStore } from '@/stores/agent'
import { usePreferences } from '@/stores/preferences'
import { useQuickActionStore } from '@/stores/quickAction'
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
    useQuickActionStore.getState().resetCaptureAttempts()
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

  it('P3r2 B2: frequent expense respects manually chosen account and date, and keeps them on retry', async () => {
    const user = userEvent.setup()
    const { onSubmit, rerender } = renderSheet()

    // Select Crédito and Ayer BEFORE tapping frequent "Cafetería" (whose history is on acc-debit)
    await user.selectOptions(screen.getByLabelText('Cuenta'), 'acc-credit')
    await user.click(screen.getByRole('button', { name: 'Hoy' }))
    await user.click(screen.getByRole('button', { name: 'Ayer' }))

    await user.click(screen.getByRole('button', { name: /Cafetería/ }))
    expect(onSubmit).toHaveBeenCalledOnce()
    const firstPayload = onSubmit.mock.calls[0][0]
    expect(firstPayload.accountId).toBe('acc-credit')
    expect(firstPayload.date).not.toBe(
      today(), // must be Ayer, not reset to Hoy
    )

    // Simulate 400/error retry: pressing Guardar must still send the exact same Ayer date, account, and key
    rerender(
      <CaptureSheet
        open
        initialType="expense"
        accounts={ACCOUNTS}
        categories={CATEGORIES}
        rules={RULES}
        transactions={TRANSACTIONS}
        submitting={false}
        submitError="No se pudo guardar el movimiento."
        submitErrorKind="client"
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(onSubmit.mock.calls[1][0]).toMatchObject({
      accountId: 'acc-credit',
      date: firstPayload.date,
      idempotencyKey: firstPayload.idempotencyKey,
    })
  })

  it('P3r2 B3: allows confirming the already-displayed account (even with only 1 account)', async () => {
    const user = userEvent.setup()
    const singleAccount = [ACCOUNTS[0]]
    const { onSubmit } = renderSheet({ accounts: singleAccount })

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      '300 comida con santander',
    )

    // Even with a single account where <select> cannot fire onChange, user has an explicit button to confirm it
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Confirma la cuenta antes de guardar.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Usar Débito BBVA/i }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      amount: 30_000,
      accountId: 'acc-debit',
    })
  })

  it('P3r2 B3 & M2: never drops MSI silently without credit card and provides "Sin MSI" escape for ambiguous MSI', async () => {
    const user = userEvent.setup()
    const debitOnly = [ACCOUNTS[0]]
    const { onSubmit } = renderSheet({ accounts: debitOnly })
    const input = screen.getByRole('textbox', { name: 'Escribe tu movimiento' })

    // Case 1: Ambiguous MSI ("a 3 o 6 msi") without credit card shows error and "Sin MSI" escape
    await user.type(input, 'tele 8999 a 3 o 6 msi')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/plazo de MSI/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sin MSI' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit.mock.calls[0][0].msiInstallmentCount).toBeUndefined()

    // Case 2: Valid MSI in text ("tele 8999 a 12 msi") without credit card must NOT offer debit for MSI nor save silently
    await user.clear(input)
    await user.type(input, 'tele 8999 a 12 msi')
    expect(screen.queryByRole('button', { name: /Usar Débito BBVA/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText(/tarjeta de crédito/i).length).toBeGreaterThan(0)

    // Explicit opt-out via "Sin MSI" restores debit account confirmation and lets user save as regular expense
    await user.click(screen.getByRole('button', { name: 'Sin MSI' }))
    await user.click(screen.getByRole('button', { name: /Usar Débito BBVA/i }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(onSubmit.mock.calls[1][0]).toMatchObject({
      amount: 899_900,
      accountId: 'acc-debit',
    })
    expect(onSubmit.mock.calls[1][0].msiInstallmentCount).toBeUndefined()
  })

  it('P3r2 M4: tapping a category when category is the only ambiguity saves in one tap without stale error', async () => {
    const user = userEvent.setup()
    const categoriesWithLeisure: Category[] = [
      ...CATEGORIES,
      {
        id: 'cat-leisure',
        name: 'Ocio',
        kind: 'expense',
        color: 'cyan',
        icon: 'Film',
        parentId: null,
        isSystem: true,
        order: 4,
      },
    ]
    const { onSubmit } = renderSheet({ categories: categoriesWithLeisure, rules: [] })

    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      '250 cine con tacos',
    )
    await user.click(screen.getByRole('button', { name: 'Comida' }))

    expect(
      screen.queryByText('Hay varias categorías posibles en el texto. Elige una.'),
    ).not.toBeInTheDocument()
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      amount: 25_000,
      categoryId: 'cat-food',
    })
  })

  it('P3r2 M5 & M6: clearing keypad does not lock $0 over new text, and clearing all text drops stale manual amount', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderSheet({ transactions: [] })
    const input = screen.getByRole('textbox', { name: 'Escribe tu movimiento' })

    // M6: press 5, delete it on keypad, then type "250 tacos" -> must parse $250, not stay at $0
    await user.click(screen.getByRole('button', { name: '5' }))
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await user.type(input, '250 tacos')
    expect(screen.getByText('$250')).toBeInTheDocument()

    // M5: manually tweak to $259, clear all text, and type "95 casa" -> must show $95, not $259
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await user.click(screen.getByRole('button', { name: '9' }))
    expect(screen.getByText('$259')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, '95 casa')
    expect(screen.getByText('$95')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Casa' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 9_500,
        categoryId: 'cat-home',
      }),
    )
  })

  it('P3r2 M10 & M11: holds submit lock across microtasks on two different categories and enforces >=44px mode pills', async () => {
    const { onSubmit } = renderSheet({ transactions: [] })

    for (const label of ['Gasto', 'Ingreso', 'Mover']) {
      expect(screen.getByRole('button', { name: label }).className).toContain('min-h-[44px]')
    }

    fireEvent.click(screen.getByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: '0' }))

    fireEvent.click(screen.getByRole('button', { name: 'Comida' }))
    await Promise.resolve()
    fireEvent.click(screen.getByRole('button', { name: 'Casa' }))

    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('Visual V1-V3: with MSI and 2 credit cards, never preselects or offers debit accounts and uses non-clipping flex-wrap pills', async () => {
    const user = userEvent.setup()
    const realAppAccounts: Account[] = [
      {
        id: 'acc-ahorro',
        name: 'Ahorro',
        type: 'debit',
        institution: 'Nu',
        last4: '1111',
        currency: 'MXN',
        balance: 500_000,
        annualYieldBps: 900,
        isActive: true,
      },
      {
        id: 'acc-efectivo',
        name: 'Efectivo',
        type: 'debit',
        institution: 'Banco',
        last4: '0000',
        currency: 'MXN',
        balance: 100_000,
        isActive: true,
      },
      {
        id: 'acc-nomina',
        name: 'Nómina',
        type: 'debit',
        institution: 'BBVA',
        last4: '4021',
        currency: 'MXN',
        balance: 900_000,
        isActive: true,
      },
      {
        id: 'acc-tdc-1',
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
      {
        id: 'acc-tdc-2',
        name: 'Nu Crédito',
        type: 'credit',
        institution: 'Nu',
        last4: '9911',
        currency: 'MXN',
        creditLimit: 2_000_000,
        availableCredit: 1_800_000,
        balanceTrackingEnabled: true,
        isActive: true,
      },
      {
        id: 'acc-tdc-untracked',
        name: 'Vieja TDC',
        type: 'credit',
        institution: 'HSBC',
        last4: '7777',
        currency: 'MXN',
        creditLimit: 1_000_000,
        availableCredit: 1_000_000,
        balanceTrackingEnabled: false,
        isActive: true,
      },
    ]

    const { onSubmit } = renderSheet({ accounts: realAppAccounts, transactions: [] })
    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'tele 8999 a 12 msi',
    )

    // V1: Account pill must NOT preselect "Ahorro" or any debit account, and "Usar ..." buttons offer ONLY tracked credit cards
    const accountSelect = screen.getByLabelText('Cuenta') as HTMLSelectElement
    expect(accountSelect.value).toBe('')
    expect(screen.queryByRole('button', { name: /Usar Ahorro/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Usar Efectivo/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Usar Nómina/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Usar Vieja TDC/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Usar Crédito Oro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Usar Nu Crédito' })).toBeInTheDocument()

    // V2: Context pills row uses flex-wrap instead of clipping overflow-x-auto + justify-center
    const pillsRow = accountSelect.closest('div')?.parentElement
    expect(pillsRow?.className).toContain('flex-wrap')
    expect(pillsRow?.className).not.toContain('overflow-x-auto')

    // Picking one of the tracked credit cards resolves account ambiguity and allows saving MSI
    await user.click(screen.getByRole('button', { name: 'Usar Nu Crédito' }))
    expect(accountSelect.value).toBe('acc-tdc-2')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 899_900,
        accountId: 'acc-tdc-2',
        msiInstallmentCount: 12,
      }),
    )
  })

  it('P3r5 B1: never silently swaps a user-chosen ineligible account (untracked TDC or debit) to another credit card on MSI', async () => {
    const user = userEvent.setup()
    const accountsWithUntrackedAndTwoTracked: Account[] = [
      {
        id: 'acc-nomina',
        name: 'Nómina',
        type: 'debit',
        institution: 'BBVA',
        last4: '4021',
        currency: 'MXN',
        balance: 900_000,
        isActive: true,
      },
      {
        id: 'acc-oro',
        name: 'Oro',
        type: 'credit',
        institution: 'Banamex',
        last4: '8830',
        currency: 'MXN',
        creditLimit: 3_000_000,
        availableCredit: 2_500_000,
        balanceTrackingEnabled: true,
        isActive: true,
      },
      {
        id: 'acc-nu',
        name: 'Nu',
        type: 'credit',
        institution: 'Nu',
        last4: '9911',
        currency: 'MXN',
        creditLimit: 2_000_000,
        availableCredit: 1_800_000,
        balanceTrackingEnabled: true,
        isActive: true,
      },
      {
        id: 'acc-vieja',
        name: 'Vieja',
        type: 'credit',
        institution: 'HSBC',
        last4: '7777',
        currency: 'MXN',
        creditLimit: 1_000_000,
        availableCredit: 1_000_000,
        balanceTrackingEnabled: false,
        isActive: true,
      },
    ]

    // 1. User chooses "Vieja" (untracked credit), types "tele 8999 a 12 msi", presses Guardar -> MUST NOT submit on Oro!
    const { onSubmit, unmount } = renderSheet({
      accounts: accountsWithUntrackedAndTwoTracked,
      transactions: [],
    })
    await user.selectOptions(screen.getByLabelText('Cuenta'), 'acc-vieja')
    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'tele 8999 a 12 msi',
    )
    expect((screen.getByLabelText('Cuenta') as HTMLSelectElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/tarjeta de crédito con saldo automático/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Usar Oro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Usar Nu' })).toBeInTheDocument()
    unmount()

    // 2. Even with ONLY ONE tracked credit card (ACCOUNTS), if user explicitly chose debit ("Débito BBVA"), MSI must NOT swap to Crédito Oro!
    const singleTracked = renderSheet({ accounts: ACCOUNTS, transactions: [] })
    await user.selectOptions(screen.getByLabelText('Cuenta'), 'acc-debit')
    await user.type(
      screen.getByRole('textbox', { name: 'Escribe tu movimiento' }),
      'tele 8999 a 12 msi',
    )
    expect((screen.getByLabelText('Cuenta') as HTMLSelectElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(singleTracked.onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/tarjeta de crédito con saldo automático/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Usar Crédito Oro' })).toBeInTheDocument()
  })

  it('uses preferred defaultAccountId from preferences store and falls back when missing or inactive', async () => {
    const user = userEvent.setup()
    usePreferences.setState({ defaultAccountId: 'acc-credit' })

    try {
      const { onSubmit, unmount } = renderSheet({ accounts: ACCOUNTS, transactions: [] })
      expect((screen.getByLabelText('Cuenta') as HTMLSelectElement).value).toBe('acc-credit')

      // Tap amount 120 and category Comida -> submits with preferred defaultAccountId
      await user.click(screen.getByRole('button', { name: '1' }))
      await user.click(screen.getByRole('button', { name: '2' }))
      await user.click(screen.getByRole('button', { name: '0' }))
      await user.click(screen.getByRole('button', { name: 'Comida' }))
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acc-credit' }))
      unmount()

      // Missing/deleted preferred ID falls back to first active account
      usePreferences.setState({ defaultAccountId: 'acc-deleted' })
      renderSheet({ accounts: ACCOUNTS, transactions: [] })
      expect((screen.getByLabelText('Cuenta') as HTMLSelectElement).value).toBe('acc-debit')
    } finally {
      usePreferences.setState({ defaultAccountId: null })
    }
  })

  it('79-opus B1: resolves transfer accounts in any order without guessing defaults or hiding ambiguous dates', async () => {
    const user = userEvent.setup()
    const nu: Account = {
      id: 'acc-nu',
      name: 'Nu',
      type: 'debit',
      institution: 'Nu',
      last4: '1177',
      currency: 'MXN',
      balance: 500_000,
      annualYieldBps: 900,
      isActive: true,
    }
    const bbva: Account = {
      id: 'acc-bbva',
      name: 'BBVA',
      type: 'debit',
      institution: 'BBVA',
      last4: '4021',
      currency: 'MXN',
      balance: 1_000_000,
      isActive: true,
    }
    const hsbc: Account = {
      id: 'acc-hsbc',
      name: 'HSBC',
      type: 'debit',
      institution: 'HSBC',
      last4: '9988',
      currency: 'MXN',
      balance: 800_000,
      isActive: true,
    }

    // 1. Reversed order ("a nu de bbva" and "a nu desde bbva") must NEVER invert to nu -> bbva
    for (const phrase of ['moví 500 a nu de bbva', 'moví 500 a nu desde bbva']) {
      const reversed = renderSheet({
        initialType: 'transfer',
        initialText: phrase,
        accounts: [nu, bbva],
        transactions: [],
      })
      expect(screen.getByLabelText('Cuenta origen')).toHaveValue('acc-bbva')
      expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-nu')
      await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
      expect(reversed.onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'transfer',
          amount: 50_000,
          accountId: 'acc-bbva',
          transferToAccountId: 'acc-nu',
        }),
      )
      reversed.unmount()
    }

    // 2. Origin only ("moví 500 de bbva"): fills origin=BBVA, leaves destination empty and blocks Guardar
    const originOnly = renderSheet({
      initialType: 'transfer',
      initialText: 'moví 500 de bbva',
      accounts: [nu, bbva],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('acc-bbva')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
    expect(originOnly.onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Selecciona una cuenta de destino.')).toBeInTheDocument()
    originOnly.unmount()

    // 3. Leading "de 500" ("transferencia de 500 de bbva a nu"): strips amount first, resolves BBVA -> Nu (NOT default HSBC)
    const leadingDeAmount = renderSheet({
      initialType: 'transfer',
      initialText: 'transferencia de 500 de bbva a nu',
      accounts: [hsbc, nu, bbva],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('acc-bbva')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-nu')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
    expect(leadingDeAmount.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'transfer',
        amount: 50_000,
        accountId: 'acc-bbva',
        transferToAccountId: 'acc-nu',
      }),
    )
    leadingDeAmount.unmount()

    // 4. Unknown account ("transferí 500 de banorte a nu"): leaves origin empty (NOT HSBC) and blocks Guardar
    const unknownOrigin = renderSheet({
      initialType: 'transfer',
      initialText: 'transferí 500 de banorte a nu',
      accounts: [hsbc, nu, bbva],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-nu')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
    expect(unknownOrigin.onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Confirma la cuenta de origen antes de guardar.')).toBeInTheDocument()
    unknownOrigin.unmount()

    // 5. Unrecognized date ("el viernes" / "el 15"): still resolves BBVA -> Nu, does NOT silently accept today, and blocks Guardar until date chosen
    for (const phrase of [
      'transferí 500 de bbva a nu el viernes',
      'transferí 500 de bbva a nu el 15',
    ]) {
      const badDate = renderSheet({
        initialType: 'transfer',
        initialText: phrase,
        accounts: [hsbc, nu, bbva],
        transactions: [],
      })
      expect(screen.getByLabelText('Cuenta origen')).toHaveValue('acc-bbva')
      expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-nu')
      expect(screen.getByRole('button', { name: 'Elige fecha' })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
      expect(badDate.onSubmit).not.toHaveBeenCalled()
      expect(screen.getByText(/No se entendió la fecha del texto/i)).toBeInTheDocument()
      badDate.unmount()
    }

    // 6. Ambiguous destination ("transferí 2500 a bbva" with 2 BBVA accounts): prefills amount, leaves BOTH empty, blocks Guardar
    const bbvaDebit: Account = {
      ...bbva,
      id: 'acc-bbva-debit',
      name: 'Débito BBVA',
    }
    const bbvaPlatino: Account = {
      ...bbva,
      id: 'acc-bbva-2',
      name: 'BBVA Platino',
      last4: '5555',
    }
    const ambiguous = renderSheet({
      initialType: 'transfer',
      initialText: 'transferí 2500 a bbva',
      accounts: [bbvaDebit, nu, bbvaPlatino],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($2,500.00)' }))
    expect(ambiguous.onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Selecciona una cuenta de origen.')).toBeInTheDocument()
    expect(screen.getByText('Confirma la cuenta de destino antes de guardar.')).toBeInTheDocument()
    ambiguous.unmount()
  })

  it('82-opus R1: handles determiners and "(cuenta|tarjeta) de" wrappers without inverting or guessing', async () => {
    const user = userEvent.setup()
    const cuentaBbva: Account = {
      id: 'acc-cuenta-bbva',
      name: 'Cuenta BBVA',
      type: 'debit',
      institution: 'BBVA',
      last4: '4021',
      currency: 'MXN',
      balance: 1_000_000,
      isActive: true,
    }
    const ahorroNu: Account = {
      id: 'acc-ahorro-nu',
      name: 'Ahorro Nu',
      type: 'debit',
      institution: 'Nu',
      last4: '1177',
      currency: 'MXN',
      balance: 500_000,
      annualYieldBps: 900,
      isActive: true,
    }
    const oroCredit: Account = {
      id: 'acc-oro',
      name: 'Oro',
      type: 'credit',
      institution: 'Citibanamex',
      last4: '8830',
      currency: 'MXN',
      creditLimit: 3_000_000,
      availableCredit: 2_500_000,
      balanceTrackingEnabled: true,
      isActive: true,
    }
    const hsbc: Account = {
      id: 'acc-hsbc',
      name: 'HSBC',
      type: 'debit',
      institution: 'HSBC',
      last4: '9988',
      currency: 'MXN',
      balance: 800_000,
      isActive: true,
    }

    // 1. "moví 500 a mi cuenta de ahorro" -> destination=Ahorro Nu, origin EMPTY (NOT ahorro -> Cuenta BBVA!)
    const savingsDest = renderSheet({
      initialType: 'transfer',
      initialText: 'moví 500 a mi cuenta de ahorro',
      accounts: [cuentaBbva, ahorroNu],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-ahorro-nu')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
    expect(savingsDest.onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Selecciona una cuenta de origen.')).toBeInTheDocument()
    savingsDest.unmount()

    // 2. "moví 500 a la tarjeta de nu" -> destination=Ahorro Nu, origin EMPTY (NOT nu -> Oro!)
    const nuCardDest = renderSheet({
      initialType: 'transfer',
      initialText: 'moví 500 a la tarjeta de nu',
      accounts: [cuentaBbva, ahorroNu, oroCredit],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-ahorro-nu')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
    expect(nuCardDest.onSubmit).not.toHaveBeenCalled()
    nuCardDest.unmount()

    // 3. "moví 500 a la cuenta de nu" -> destination=Ahorro Nu, origin EMPTY (NOT origin=Nu!)
    const nuAccountDest = renderSheet({
      initialType: 'transfer',
      initialText: 'moví 500 a la cuenta de nu',
      accounts: [hsbc, ahorroNu, cuentaBbva],
      transactions: [],
    })
    expect(screen.getByLabelText('Cuenta origen')).toHaveValue('')
    expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-ahorro-nu')
    await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
    expect(nuAccountDest.onSubmit).not.toHaveBeenCalled()
    nuAccountDest.unmount()

    // 4. Both orders with "mi/la/el" and "(cuenta|tarjeta) de" resolve cleanly
    for (const phrase of [
      'moví 500 de mi cuenta de bbva a mi cuenta de ahorro',
      'moví 500 a mi cuenta de ahorro desde la cuenta de bbva',
      'moví 500 del bbva al ahorro',
    ]) {
      const both = renderSheet({
        initialType: 'transfer',
        initialText: phrase,
        accounts: [ahorroNu, cuentaBbva, oroCredit],
        transactions: [],
      })
      expect(screen.getByLabelText('Cuenta origen')).toHaveValue('acc-cuenta-bbva')
      expect(screen.getByLabelText('Cuenta destino')).toHaveValue('acc-ahorro-nu')
      await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
      expect(both.onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'transfer',
          amount: 50_000,
          accountId: 'acc-cuenta-bbva',
          transferToAccountId: 'acc-ahorro-nu',
        }),
      )
      both.unmount()
    }

    // 5. Bare "a mi cuenta" or unparsed/extra-preposition text leaves both empty and blocks Guardar
    for (const phrase of [
      'moví 500 a mi cuenta',
      'moví 500 a fondo de emergencia de bbva',
      'ayer moví 500 de bbva a nu',
    ]) {
      const uncertain = renderSheet({
        initialType: 'transfer',
        initialText: phrase,
        accounts: [cuentaBbva, ahorroNu],
        transactions: [],
      })
      expect(screen.getByLabelText('Cuenta origen')).toHaveValue('')
      expect(screen.getByLabelText('Cuenta destino')).toHaveValue('')
      await user.click(screen.getByRole('button', { name: 'Guardar movimiento ($500.00)' }))
      expect(uncertain.onSubmit).not.toHaveBeenCalled()
      uncertain.unmount()
    }
  })
})
