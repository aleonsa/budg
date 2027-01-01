import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Account, Category, Transaction } from '@/types'
import { DayGroupHeader, TransactionRow } from './TransactionRow'

const account: Account = {
  id: 'checking',
  name: 'Cuenta Nómina',
  type: 'debit',
  institution: 'Banco Uno',
  last4: '1234',
  currency: 'MXN',
  isActive: true,
}

const category: Category = {
  id: 'food',
  name: 'Alimentos',
  kind: 'expense',
  color: 'orange',
  icon: 'ShoppingCart',
  parentId: null,
  isSystem: true,
  order: 1,
}

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    accountId: 'checking',
    type: 'expense',
    amount: 12345,
    categoryId: 'food',
    date: '2026-07-18',
    description: 'Supermercado',
    merchant: 'Mercado Central',
    isReconciled: false,
    createdAt: '2026-07-18',
    ...overrides,
  }
}

describe('TransactionRow', () => {
  it('shows expense context without minus sign, status, and handles row selection', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <TransactionRow
        transaction={transaction({ msiPurchaseId: 'msi-1' })}
        category={category}
        account={account}
        showAccount
        expanded={false}
        onClick={onClick}
      />,
    )

    expect(screen.getByText('Supermercado')).toBeInTheDocument()
    expect(screen.getByText('Alimentos, Cuenta Nómina, Mercado Central')).toBeInTheDocument()
    expect(screen.getByText('MSI')).toBeInTheDocument()
    expect(screen.getByText('$123.45')).toBeInTheDocument()
    expect(screen.getByText('pendiente')).toBeInTheDocument()

    const rowButton = screen.getByRole('button')
    expect(rowButton).toHaveAttribute('aria-expanded', 'false')
    await user.click(rowButton)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('shows income as a positive reconciled amount', () => {
    render(<TransactionRow transaction={transaction({ type: 'income', isReconciled: true })} />)

    expect(screen.getByText('+$123.45')).toBeInTheDocument()
    expect(screen.queryByText('pendiente')).not.toBeInTheDocument()
  })

  it('shows an outgoing transfer without a plus sign', () => {
    render(<TransactionRow transaction={transaction({ type: 'transfer', isReconciled: true })} />)

    expect(screen.getByText('$123.45')).toBeInTheDocument()
    expect(screen.queryByText('+$123.45')).not.toBeInTheDocument()
  })

  it('shows an incoming transfer as positive when viewed from the destination account', () => {
    const destination: Account = {
      id: 'savings',
      name: 'Cuenta Ahorro',
      type: 'debit',
      institution: 'Banco Uno',
      last4: '9876',
      currency: 'MXN',
      isActive: true,
    }
    const transfer = transaction({
      type: 'transfer',
      categoryId: null,
      merchant: undefined,
      transferToAccountId: 'savings',
      isReconciled: true,
    })

    const { rerender } = render(
      <TransactionRow
        transaction={transfer}
        account={account}
        transferAccount={destination}
        perspectiveAccountId="savings"
        showAccount
      />,
    )

    expect(screen.getByText('+$123.45')).toBeInTheDocument()
    expect(screen.getByText('Entre cuentas, Cuenta Nómina → Cuenta Ahorro')).toBeInTheDocument()

    rerender(
      <TransactionRow
        transaction={transfer}
        account={account}
        transferAccount={destination}
        perspectiveAccountId="checking"
        showAccount
      />,
    )

    expect(screen.getByText('$123.45')).toBeInTheDocument()
    expect(screen.getByText('Entre cuentas, Cuenta Nómina → Cuenta Ahorro')).toBeInTheDocument()
  })
})

describe('DayGroupHeader', () => {
  it('shows day heading with relative Hoy/Ayer labels and day expense total', () => {
    const { rerender } = render(
      <DayGroupHeader
        date="2026-07-18"
        totalSpent={5000}
        totalIncome={12000}
        referenceDate="2026-07-18"
      />,
    )

    expect(screen.getByText(/Hoy, sábado 18/i)).toBeInTheDocument()
    expect(screen.getByText('$50.00')).toBeInTheDocument()

    rerender(
      <DayGroupHeader
        date="2026-07-17"
        totalSpent={0}
        totalIncome={12000}
        referenceDate="2026-07-18"
      />,
    )
    expect(screen.getByText(/Ayer, viernes 17/i)).toBeInTheDocument()
    expect(screen.getByText('+$120.00')).toBeInTheDocument()
  })

  it('omits total when day has neither expenses nor income', () => {
    render(
      <DayGroupHeader
        date="2026-07-12"
        totalSpent={0}
        totalIncome={0}
        referenceDate="2026-07-18"
      />,
    )
    expect(screen.getByText('Domingo 12')).toBeInTheDocument()
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument()
  })
})
