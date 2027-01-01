import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { Account, Category, StatementReconciliation } from '@/types'
import { StatementReconciliationPanel } from './StatementReconciliationPanel'

vi.mock('@/lib/api', () => ({
  api: {
    reconcileStatement: vi.fn(),
    createTransaction: vi.fn(),
    confirmCreditCardStatement: vi.fn(),
  },
}))

const card: Account = {
  id: 'credit-1',
  name: 'Joy',
  type: 'credit',
  institution: 'Banamex',
  last4: '4321',
  currency: 'MXN',
  creditLimit: 100_000,
  availableCredit: 50_000,
  isActive: true,
}
const debit: Account = {
  id: 'debit-1',
  name: 'Platinum',
  type: 'debit',
  institution: 'Banamex',
  last4: '1111',
  currency: 'MXN',
  balance: 500_000,
  isActive: true,
}
const categories: Category[] = [
  {
    id: 'food',
    name: 'Comida',
    kind: 'expense',
    color: 'orange',
    icon: 'Utensils',
    parentId: null,
    isSystem: false,
    order: 1,
  },
]

function reconciliation(): StatementReconciliation {
  return {
    statement: {
      issuer: 'banamex',
      product: 'JOY BANAMEX',
      cardLast4: '4321',
      periodStart: '2026-06-08',
      periodEnd: '2026-07-08',
      paymentDueDate: '2026-08-03',
      paymentToAvoidInterest: 125_050,
      minimumPayment: 15_000,
      totalCharges: 125_050,
      totalCredits: 90_000,
      warnings: ['charges_total_mismatch'],
    },
    movements: [
      {
        line: 1,
        operationDate: '2026-06-10',
        postingDate: '2026-06-10',
        description: 'CAFE DEMO',
        amount: 8_550,
        direction: 'charge',
        status: 'matched',
        transactionId: 'tx-1',
      },
      {
        line: 2,
        operationDate: '2026-06-12',
        postingDate: '2026-06-12',
        description: 'SU ABONO...GRACIAS',
        amount: 90_000,
        direction: 'credit',
        status: 'missing',
        transactionId: null,
      },
      {
        line: 3,
        operationDate: '2026-06-30',
        postingDate: '2026-07-02',
        description: 'SERVICIO RECURRENTE',
        amount: 106_500,
        direction: 'charge',
        status: 'missing',
        transactionId: null,
      },
      {
        line: 4,
        operationDate: '2026-07-01',
        postingDate: '2026-07-01',
        description: 'DISPONIBLE BANAMEX',
        amount: 50_000,
        direction: 'charge',
        installment: { number: 9, total: 24 },
        status: 'installment_unmatched',
        transactionId: null,
      },
    ],
    onlyInBudg: [
      { id: 'tx-9', date: '2026-06-25', type: 'expense', description: 'Tacos', amount: 4_200 },
    ],
    summary: {
      matched: 1,
      missing: 2,
      installmentsMatched: 0,
      installmentsUnmatched: 1,
      onlyInBudg: 1,
      missingCharges: 106_500,
      missingCredits: 90_000,
    },
  }
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <StatementReconciliationPanel
        open
        onClose={vi.fn()}
        account={card}
        debitAccounts={[debit]}
        categories={categories}
      />
    </QueryClientProvider>,
  )
}

async function uploadPdf() {
  const user = userEvent.setup()
  const file = new File(['%PDF-1.7'], 'estado.pdf', { type: 'application/pdf' })
  await user.upload(screen.getByLabelText('Estado de cuenta (PDF)'), file)
  return { user, file }
}

describe('StatementReconciliationPanel', () => {
  beforeEach(() => {
    vi.mocked(api.reconcileStatement).mockReset().mockResolvedValue(reconciliation())
    vi.mocked(api.createTransaction)
      .mockReset()
      .mockResolvedValue({} as never)
    vi.mocked(api.confirmCreditCardStatement)
      .mockReset()
      .mockResolvedValue({} as never)
  })

  it('shows the parsed statement, warnings, and reconciliation groups', async () => {
    renderPanel()
    const { file } = await uploadPdf()

    expect(api.reconcileStatement).toHaveBeenCalledWith('credit-1', file)
    expect(await screen.findByText(/JOY BANAMEX · corte/)).toBeInTheDocument()
    expect(screen.getByText('1 ya registrados')).toBeInTheDocument()
    expect(screen.getByText('2 faltantes')).toBeInTheDocument()
    expect(screen.getByText(/suma de cargos leídos no cuadra/)).toBeInTheDocument()
    expect(screen.getByText(/DISPONIBLE BANAMEX 9\/24/)).toBeInTheDocument()
    expect(screen.getByText(/Tacos/)).toBeInTheDocument()
    expect(screen.queryByText('CAFE DEMO')).not.toBeInTheDocument()
  })

  it('creates missing movements with stable idempotency keys and re-runs the comparison', async () => {
    renderPanel()
    const { user, file } = await uploadPdf()
    await screen.findByText('2 faltantes')

    expect(screen.getByLabelText('Registrar SU ABONO...GRACIAS')).not.toBeChecked()
    await user.click(screen.getByLabelText('Registrar SU ABONO...GRACIAS'))
    await user.selectOptions(screen.getByLabelText('Categoría SERVICIO RECURRENTE'), 'food')
    await user.click(screen.getByRole('button', { name: 'Registrar 2 movimiento(s)' }))

    await waitFor(() => expect(api.createTransaction).toHaveBeenCalledTimes(2))
    expect(api.createTransaction).toHaveBeenNthCalledWith(
      1,
      {
        amount: 90_000,
        date: '2026-06-12',
        description: 'SU ABONO...GRACIAS',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        type: 'transfer',
        categoryId: null,
      },
      { idempotencyKey: expect.stringMatching(/^stmt-[\w-]+-2026-07-08-2-90000$/) },
    )
    expect(api.createTransaction).toHaveBeenNthCalledWith(
      2,
      {
        amount: 106_500,
        date: '2026-06-30',
        description: 'SERVICIO RECURRENTE',
        accountId: 'credit-1',
        type: 'expense',
        categoryId: 'food',
      },
      { idempotencyKey: expect.stringMatching(/^stmt-[\w-]+-2026-07-08-3-106500$/) },
    )
    await waitFor(() => expect(api.reconcileStatement).toHaveBeenCalledTimes(2))
    expect(api.reconcileStatement).toHaveBeenLastCalledWith('credit-1', file)
  })

  it('skips unchecked rows and records refunds as income', async () => {
    renderPanel()
    const { user } = await uploadPdf()
    await screen.findByText('2 faltantes')

    await user.click(screen.getByLabelText('Registrar SERVICIO RECURRENTE'))
    await user.click(screen.getByLabelText('Registrar SU ABONO...GRACIAS'))
    await user.selectOptions(screen.getByLabelText('Tipo de abono SU ABONO...GRACIAS'), 'income')
    await user.click(screen.getByRole('button', { name: 'Registrar 1 movimiento(s)' }))

    await waitFor(() => expect(api.createTransaction).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.createTransaction).mock.calls[0][0]).toMatchObject({
      accountId: 'credit-1',
      type: 'income',
      amount: 90_000,
    })
  })

  it('saves the statement cut using the parsed values', async () => {
    renderPanel()
    const { user } = await uploadPdf()
    await screen.findByText('2 faltantes')

    await user.click(screen.getByRole('button', { name: 'Guardar corte en budg' }))

    await waitFor(() =>
      expect(api.confirmCreditCardStatement).toHaveBeenCalledWith('credit-1', {
        cycleStartDate: '2026-06-08',
        cycleEndDate: '2026-07-08',
        paymentDueDate: '2026-08-03',
        statementBalance: 125_050,
        minimumPayment: 15_000,
      }),
    )
    expect(await screen.findByText('Corte guardado en budg.')).toBeInTheDocument()
  })

  it('keeps registering after a row fails and preserves choices on re-run', async () => {
    vi.mocked(api.createTransaction)
      .mockRejectedValueOnce(new Error('Request failed: 409'))
      .mockResolvedValue({} as never)
    renderPanel()
    const { user } = await uploadPdf()
    await screen.findByText('2 faltantes')

    await user.click(screen.getByLabelText('Registrar SU ABONO...GRACIAS'))
    await user.selectOptions(screen.getByLabelText('Categoría SERVICIO RECURRENTE'), 'food')
    await user.click(screen.getByRole('button', { name: 'Registrar 2 movimiento(s)' }))

    expect(await screen.findByText(/1 registrado\(s\), 1 con error/)).toBeInTheDocument()
    expect(api.createTransaction).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(api.reconcileStatement).toHaveBeenCalledTimes(2))
    expect(screen.getByText(/no se pudo registrar/)).toBeInTheDocument()
    expect(screen.getByLabelText('Categoría SERVICIO RECURRENTE')).toHaveValue('food')
    expect(screen.getByLabelText('Registrar SU ABONO...GRACIAS')).toBeChecked()
  })

  it('blocks registering and saving until a card mismatch is confirmed', async () => {
    const mismatched = reconciliation()
    mismatched.statement.warnings = ['card_last4_mismatch']
    vi.mocked(api.reconcileStatement).mockResolvedValue(mismatched)
    renderPanel()
    const { user } = await uploadPdf()
    await screen.findByText('2 faltantes')

    expect(screen.queryByRole('button', { name: /^Registrar \d/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar corte en budg' })).toBeDisabled()

    await user.click(screen.getByLabelText(/Confirmo que este estado de cuenta es de Joy/))
    expect(screen.getByRole('button', { name: 'Registrar 1 movimiento(s)' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Guardar corte en budg' })).toBeEnabled()
  })

  it('explains missing last4 clearly when account.last4 is empty and still blocks until confirmed', async () => {
    const mismatched = reconciliation()
    mismatched.statement.warnings = ['card_last4_mismatch']
    vi.mocked(api.reconcileStatement).mockResolvedValue(mismatched)

    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <StatementReconciliationPanel
          open
          onClose={vi.fn()}
          account={{ ...card, last4: '' }}
          debitAccounts={[debit]}
          categories={categories}
        />
      </QueryClientProvider>,
    )

    const { user } = await uploadPdf()
    await screen.findByText('2 faltantes')

    expect(
      screen.getByText(/no tiene últimos 4 dígitos guardados \(el PDF termina en 4321\)/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/••\)/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Registrar \d/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar corte en budg' })).toBeDisabled()

    await user.click(
      screen.getByLabelText('Confirmo que este estado de cuenta (••4321) es de Joy.'),
    )
    expect(screen.getByRole('button', { name: 'Registrar 1 movimiento(s)' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Guardar corte en budg' })).toBeEnabled()
  })

  it('shows Todo cuadra only when reconciled cleanly and notes post-cut transactions', async () => {
    const data = reconciliation()
    data.statement.warnings = []
    data.movements = data.movements.filter((m) => m.status === 'matched')
    data.onlyInBudg = [
      { id: 'tx-post', date: '2026-07-10', type: 'expense', description: 'Uber', amount: 8_730 },
    ]
    data.summary = {
      matched: 1,
      missing: 0,
      installmentsMatched: 0,
      installmentsUnmatched: 0,
      onlyInBudg: 1,
      missingCharges: 0,
      missingCredits: 0,
    }
    vi.mocked(api.reconcileStatement).mockResolvedValue(data)
    renderPanel()
    await uploadPdf()
    await screen.findByText('0 faltantes')

    expect(screen.getByText('Diferencia con el banco')).toBeInTheDocument()
    expect(screen.getByText('Todo cuadra')).toBeInTheDocument()
    expect(screen.getByText(/entra en el siguiente corte/)).toBeInTheDocument()
  })

  it('A3-3: does not show Todo cuadra when warnings, unmatched installments, or in-period onlyInBudg remain, and says Cuadrará al registrar before applying', async () => {
    // 1. Default reconciliation has charges_total_mismatch, 1 unmatched installment ($500), and 1 in-period onlyInBudg ($42)
    renderPanel()
    const { user } = await uploadPdf()
    await screen.findByText('2 faltantes')

    await user.click(screen.getByLabelText('Registrar SU ABONO...GRACIAS'))
    expect(screen.queryByText('Todo cuadra')).not.toBeInTheDocument()
    expect(
      screen.getByText('Revisa mensualidades, sobrantes del periodo o totales del PDF'),
    ).toBeInTheDocument()

    // 2. Clean reconciliation with only missing movements checked -> Cuadrará al registrar (not Todo cuadra yet!)
    const clean = reconciliation()
    clean.statement.warnings = []
    clean.movements = clean.movements.filter((m) => m.status !== 'installment_unmatched')
    clean.onlyInBudg = []
    clean.summary.installmentsUnmatched = 0
    clean.summary.onlyInBudg = 0
    vi.mocked(api.reconcileStatement).mockResolvedValue(clean)

    await user.click(screen.getByRole('button', { name: 'Subir otro PDF' }))
    await uploadPdf()
    await screen.findByText('2 faltantes')

    await user.click(screen.getByLabelText('Registrar SU ABONO...GRACIAS'))
    expect(screen.getByText('Cuadrará al registrar')).toBeInTheDocument()
    expect(screen.queryByText('Todo cuadra')).not.toBeInTheDocument()
  })

  it('A3-1: reconciles cleanly to Todo cuadra when bank PDF has one full $800 payment matching the single linked payment', async () => {
    const matchedSinglePayment: StatementReconciliation = {
      statement: {
        issuer: 'banamex',
        product: 'JOY BANAMEX',
        cardLast4: '4321',
        periodStart: '2026-07-13',
        periodEnd: '2026-08-12',
        paymentDueDate: '2026-08-28',
        paymentToAvoidInterest: 0,
        minimumPayment: 0,
        totalCharges: 17_500,
        totalCredits: 80_000,
        warnings: [],
      },
      movements: [
        {
          line: 1,
          operationDate: '2026-07-20',
          postingDate: '2026-07-20',
          description: 'SUPERMERCADO',
          amount: 17_500,
          direction: 'charge',
          status: 'matched',
          transactionId: 'tx-1',
        },
        {
          line: 2,
          operationDate: '2026-07-22',
          postingDate: '2026-07-22',
          description: 'SU PAGO...GRACIAS',
          amount: 80_000,
          direction: 'credit',
          status: 'matched',
          transactionId: 'pay-all-1',
        },
      ],
      onlyInBudg: [],
      summary: {
        matched: 2,
        missing: 0,
        installmentsMatched: 0,
        installmentsUnmatched: 0,
        onlyInBudg: 0,
        missingCharges: 0,
        missingCredits: 0,
      },
    }
    vi.mocked(api.reconcileStatement).mockResolvedValue(matchedSinglePayment)
    renderPanel()
    await uploadPdf()
    await screen.findByText('2 ya registrados')

    expect(screen.getByText('$0.00')).toBeInTheDocument()
    expect(screen.getByText('Todo cuadra')).toBeInTheDocument()
    expect(screen.getByText('2 de 2 movimientos cuadran')).toBeInTheDocument()
  })

  it('66-opus-a3r2 menor: includes unmatched in-period transfer in the bank discrepancy amount', async () => {
    const withTransferOnlyInBudg = reconciliation()
    withTransferOnlyInBudg.statement.warnings = []
    withTransferOnlyInBudg.movements = withTransferOnlyInBudg.movements.filter(
      (m) => m.status === 'matched',
    )
    withTransferOnlyInBudg.onlyInBudg = [
      {
        id: 'tx-transfer-only',
        type: 'transfer',
        amount: 50_000,
        date: '2026-07-02',
        description: 'Pago duplicado',
      },
    ]
    withTransferOnlyInBudg.summary = {
      matched: 1,
      missing: 0,
      installmentsMatched: 0,
      installmentsUnmatched: 0,
      onlyInBudg: 1,
      missingCharges: 0,
      missingCredits: 0,
    }
    vi.mocked(api.reconcileStatement).mockResolvedValue(withTransferOnlyInBudg)
    renderPanel()
    await uploadPdf()

    expect(await screen.findByText('$500.00')).toBeInTheDocument()
    expect(
      screen.getByText('Revisa mensualidades, sobrantes del periodo o totales del PDF'),
    ).toBeInTheDocument()
  })

  it('shows readable upload errors', async () => {
    vi.mocked(api.reconcileStatement).mockRejectedValue(
      new Error('Por ahora solo se soportan estados de cuenta de tarjeta Banamex.'),
    )
    renderPanel()
    await uploadPdf()

    expect(await screen.findByRole('alert')).toHaveTextContent(/Banamex/)
  })
})
