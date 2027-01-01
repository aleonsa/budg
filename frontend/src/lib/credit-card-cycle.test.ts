import { describe, expect, it } from 'vitest'
import type { CreditCardStatement, Transaction } from '@/types'
import { getCreditCardCycles, sumCycleTransactions } from './credit-card-cycle'

const transaction = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  accountId: 'credit-1',
  type: 'expense',
  amount: 21_000,
  categoryId: null,
  date: '2026-07-20',
  description: 'Movimiento',
  affectsBalance: true,
  isReconciled: true,
  createdAt: '2026-07-20',
  ...overrides,
})

describe('getCreditCardCycles', () => {
  it('builds open and previous cycles after cut day', () => {
    expect(getCreditCardCycles(12, 28, '2026-07-22')).toEqual({
      open: {
        startDate: '2026-07-13',
        endDate: '2026-08-12',
        paymentDueDate: '2026-08-28',
      },
      previous: {
        startDate: '2026-06-13',
        endDate: '2026-07-12',
        paymentDueDate: '2026-07-28',
      },
    })
  })

  it('moves due date to next month when due day precedes cut day', () => {
    expect(getCreditCardCycles(28, 10, '2026-02-10').open).toEqual({
      startDate: '2026-01-29',
      endDate: '2026-02-28',
      paymentDueDate: '2026-03-10',
    })
  })

  it('clamps cycle days in short months', () => {
    expect(getCreditCardCycles(31, 5, '2026-04-30').open).toEqual({
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      paymentDueDate: '2026-05-05',
    })
  })
})

describe('sumCycleTransactions', () => {
  it('subtracts unallocated card payments and ignores payments already applied to statements', () => {
    const transactions = [
      transaction({}),
      transaction({
        id: 'cash-advance',
        type: 'transfer',
        amount: 5_000,
        transferToAccountId: 'debit-1',
      }),
      transaction({ id: 'refund', type: 'income', amount: 1_000 }),
      transaction({
        id: 'card-payment',
        accountId: 'debit-1',
        type: 'transfer',
        amount: 6_000,
        transferToAccountId: 'credit-1',
      }),
      transaction({
        id: 'statement-payment',
        accountId: 'debit-1',
        type: 'transfer',
        amount: 3_000,
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
      }),
    ]

    expect(
      sumCycleTransactions(transactions, 'credit-1', '2026-07-13', '2026-08-12', '2026-07-22'),
    ).toBe(19_000)
  })

  it('A3-1: subtracts statement overpayment excess limited to linked payments dated in that cycle', () => {
    const statements: CreditCardStatement[] = [
      {
        id: 'statement-1',
        accountId: 'credit-1',
        cycleStartDate: '2026-06-13',
        cycleEndDate: '2026-07-12',
        paymentDueDate: '2026-07-28',
        statementBalance: 40_000,
        paidAmount: 90_000, // $100 earlier + $800 "Todo" = $500 excess over statement
        status: 'paid',
        confirmedAt: '2026-07-13T00:00:00Z',
      },
    ]
    const transactions: Transaction[] = [
      transaction({ id: 'buy-1', amount: 17_500, date: '2026-07-20' }),
      transaction({
        id: 'pay-all',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
        type: 'transfer',
        amount: 80_000,
        date: '2026-07-22',
      }),
    ]

    // Open cycle (2026-07-13..2026-08-12): $175 purchases - $500 excess = -$325 (clamped to $0 at estimate)
    expect(
      sumCycleTransactions(
        transactions,
        'credit-1',
        '2026-07-13',
        '2026-08-12',
        '2026-07-22',
        statements,
      ),
    ).toBe(-32_500)

    // Subsequent cycle (2026-08-13..2026-09-12) has no linked payment dated inside it -> excess is NOT subtracted again
    expect(
      sumCycleTransactions(
        [...transactions, transaction({ id: 'buy-next', amount: 10_000, date: '2026-08-20' })],
        'credit-1',
        '2026-08-13',
        '2026-09-12',
        '2026-08-25',
        statements,
      ),
    ).toBe(10_000)
  })

  it('attributes overpayment excess chronologically when an overdue statement is paid across cycles without double-counting', () => {
    const statements: CreditCardStatement[] = [
      {
        id: 'statement-1',
        accountId: 'credit-1',
        cycleStartDate: '2026-06-13',
        cycleEndDate: '2026-07-12',
        paymentDueDate: '2026-07-28',
        statementBalance: 40_000,
        paidAmount: 90_000,
        status: 'paid',
        confirmedAt: '2026-07-13T00:00:00Z',
      },
    ]
    const transactions: Transaction[] = [
      transaction({ id: 'buy-c1', amount: 20_000, date: '2026-07-18' }),
      // Partial payment in cycle 1 ($100 <= $400 statement balance -> $0 excess in cycle 1)
      transaction({
        id: 'pay-c1',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
        type: 'transfer',
        amount: 10_000,
        date: '2026-07-20',
      }),
      transaction({ id: 'buy-c2', amount: 60_000, date: '2026-08-18' }),
      // Overpayment in cycle 2 ($100 + $800 - $400 = $500 excess belongs entirely to cycle 2)
      transaction({
        id: 'pay-c2',
        accountId: 'debit-1',
        transferToAccountId: 'credit-1',
        creditCardStatementId: 'statement-1',
        type: 'transfer',
        amount: 80_000,
        date: '2026-08-20',
      }),
    ]

    expect(
      sumCycleTransactions(
        transactions,
        'credit-1',
        '2026-07-13',
        '2026-08-12',
        '2026-08-25',
        statements,
      ),
    ).toBe(20_000)

    expect(
      sumCycleTransactions(
        transactions,
        'credit-1',
        '2026-08-13',
        '2026-09-12',
        '2026-08-25',
        statements,
      ),
    ).toBe(10_000)
  })
})
