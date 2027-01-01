import { describe, expect, it } from 'vitest'
import type { Account, MSIPurchase, RecurringTransaction, Transaction } from '@/types'
import {
  addDaysISO,
  computeCashFlowForecast,
  historicalDailyCashFlow,
  projectLoanOccurrences,
  projectMSIOccurrences,
  projectRecurringOccurrences,
  sampleForecastTimeline,
} from './cash-flow-forecast'
import { estimateYieldCents } from './yield'

describe('cash-flow-forecast', () => {
  it('uses only recent posted cash-flow, excluding future, historical-only and reconciled yields', () => {
    const accounts: Account[] = [
      {
        id: 'cash',
        name: 'Cash',
        type: 'debit',
        institution: 'Bank',
        last4: '1234',
        currency: 'MXN',
        isActive: true,
      },
      {
        id: 'card',
        name: 'Card',
        type: 'credit',
        institution: 'Bank',
        last4: '5678',
        currency: 'MXN',
        isActive: true,
      },
    ]
    const tx = (
      id: string,
      type: Transaction['type'],
      amount: number,
      date: string,
      accountId = 'cash',
      affectsBalance = true,
    ): Transaction => ({
      id,
      type,
      amount,
      date,
      accountId,
      affectsBalance,
      categoryId: null,
      description: id,
      isReconciled: true,
      createdAt: date,
    })
    const history = [
      tx('salary', 'income', 900_000, '2026-08-14'),
      tx('yield', 'income', 90_000, '2026-08-14'),
      tx('card-refund', 'income', 90_000, '2026-08-14', 'card'),
      tx('expense', 'expense', 450_000, '2026-08-14'),
      tx('old', 'income', 900_000, '2026-05-01'),
      tx('future', 'income', 900_000, '2026-08-16'),
      tx('historical-only', 'expense', 900_000, '2026-08-14', 'cash', false),
      tx('transfer', 'transfer', 900_000, '2026-08-14'),
    ]
    expect(historicalDailyCashFlow(history, accounts, '2026-08-14', new Set(['yield']))).toEqual({
      dailyIncomeCents: 10_000,
      dailyExpenseCents: 5_000,
    })
  })

  describe('addDaysISO', () => {
    it('adds days across month boundaries', () => {
      expect(addDaysISO('2026-08-15', 5)).toBe('2026-08-20')
      expect(addDaysISO('2026-08-30', 5)).toBe('2026-09-04')
      expect(addDaysISO('2026-12-30', 5)).toBe('2027-01-04')
    })
  })

  describe('projectRecurringOccurrences', () => {
    it('projects monthly occurrences anchored to day of month', () => {
      const item: RecurringTransaction = {
        id: 'rec-1',
        accountId: 'acc-1',
        categoryId: null,
        description: 'Netflix',
        amount: 21900,
        frequency: 'monthly',
        startDate: '2026-01-05',
        nextDate: '2026-08-05',
        isActive: true,
      }
      const dates = projectRecurringOccurrences(item, '2026-08-01', '2026-10-15')
      expect(dates).toEqual(['2026-08-05', '2026-09-05', '2026-10-05'])
    })

    it('clamps 31st anchor on short months without drifting anchor', () => {
      const item: RecurringTransaction = {
        id: 'rec-rent',
        accountId: 'acc-1',
        categoryId: null,
        description: 'Renta',
        amount: 500000,
        frequency: 'monthly',
        startDate: '2026-01-31',
        nextDate: '2026-01-31',
        isActive: true,
      }
      const dates = projectRecurringOccurrences(item, '2026-01-31', '2026-04-05')
      expect(dates).toEqual(['2026-01-31', '2026-02-28', '2026-03-31'])
    })

    it('ignores inactive recurring items', () => {
      const item: RecurringTransaction = {
        id: 'rec-old',
        accountId: 'acc-1',
        categoryId: null,
        description: 'Gym',
        amount: 50000,
        frequency: 'monthly',
        startDate: '2026-01-01',
        nextDate: '2026-08-01',
        isActive: false,
      }
      expect(projectRecurringOccurrences(item, '2026-08-01', '2026-09-01')).toEqual([])
    })
  })

  describe('projectMSIOccurrences', () => {
    it('projects future installments up to remaining count', () => {
      const msi: MSIPurchase = {
        id: 'msi-laptop',
        accountId: 'acc-card',
        categoryId: null,
        description: 'Laptop',
        totalAmount: 1200000,
        installmentAmount: 100000,
        installmentCount: 12,
        installmentsPaid: 9,
        startDate: '2025-11-15',
        nextInstallmentDate: '2026-08-15',
        status: 'active',
      }
      const items = projectMSIOccurrences(msi, '2026-08-01', '2026-11-01')
      expect(items).toEqual([
        { date: '2026-08-15', installmentNumber: 10 },
        { date: '2026-09-15', installmentNumber: 11 },
        { date: '2026-10-15', installmentNumber: 12 },
      ])
    })

    it('returns empty for completed MSI', () => {
      const msi: MSIPurchase = {
        id: 'msi-done',
        accountId: 'acc-card',
        categoryId: null,
        description: 'Phone',
        totalAmount: 600000,
        installmentAmount: 100000,
        installmentCount: 6,
        installmentsPaid: 6,
        startDate: '2025-01-01',
        status: 'completed',
      }
      expect(projectMSIOccurrences(msi, '2026-08-01', '2026-09-01')).toEqual([])
    })
  })

  describe('computeCashFlowForecast', () => {
    const mockAccounts: Account[] = [
      {
        id: 'acc-checking',
        name: 'BBVA Nómina',
        type: 'debit',
        institution: 'BBVA',
        last4: '1234',
        currency: 'MXN',
        balance: 5000000, // $50,000 MXN
        isActive: true,
      },
      {
        id: 'acc-inactive',
        name: 'Cuenta Vieja',
        type: 'debit',
        institution: 'Santander',
        last4: '0000',
        currency: 'MXN',
        balance: 1000000, // $10,000 MXN (inactive, should be excluded)
        isActive: false,
      },
      {
        id: 'acc-credit',
        name: 'Tarjeta Banamex',
        type: 'credit',
        institution: 'Banamex',
        last4: '8890',
        currency: 'MXN',
        creditLimit: 8000000,
        availableCredit: 6000000,
        isActive: true,
      },
    ]

    const mockRecurring: RecurringTransaction[] = [
      {
        id: 'rec-rent',
        accountId: 'acc-checking',
        categoryId: null,
        description: 'Renta Depto',
        merchant: 'Inmobiliaria',
        amount: 1500000, // $15,000 MXN
        frequency: 'monthly',
        startDate: '2026-01-05',
        nextDate: '2026-08-05',
        isActive: true,
      },
      {
        id: 'rec-netflix',
        accountId: 'acc-credit',
        categoryId: null,
        description: 'Netflix',
        merchant: 'Netflix',
        amount: 24900, // $249 MXN
        frequency: 'monthly',
        startDate: '2026-01-10',
        nextDate: '2026-08-10',
        isActive: true,
      },
    ]

    const mockMSI: MSIPurchase[] = [
      {
        id: 'msi-fridge',
        accountId: 'acc-credit',
        categoryId: null,
        description: 'Refrigerador',
        merchant: 'Liverpool',
        totalAmount: 1800000,
        installmentAmount: 150000, // $1,500 MXN
        installmentCount: 12,
        installmentsPaid: 6,
        startDate: '2026-02-15',
        nextInstallmentDate: '2026-08-15',
        status: 'active',
      },
    ]

    it('computes starting liquid balance using only active debit accounts', () => {
      const forecast = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
      })

      expect(forecast.startingLiquidBalanceCents).toBe(5000000)
      expect(forecast.projectedScheduledBalanceCents).toBe(5000000)
      expect(forecast.isLiquidityRisk).toBe(false)
      expect(forecast.timeline).toHaveLength(31) // Day 0 to 30
    })

    it('projects scheduled recurring and MSI events chronologically with running balance', () => {
      const forecast = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: mockRecurring,
        msiPurchases: mockMSI,
        currentDate: '2026-08-01',
        horizonDays: 30,
      })

      // Events:
      // Aug 05: Renta ($15,000) -> 50,000 - 15,000 = 35,000
      // Aug 10: Netflix ($249) -> 35,000 - 249 = 34,751
      // Aug 15: Refrigerador ($1,500) -> 34,751 - 1,500 = 33,251
      expect(forecast.events).toHaveLength(3)
      expect(forecast.events[0]).toMatchObject({
        date: '2026-08-05',
        description: 'Renta Depto',
        amountCents: 1500000,
        projectedBalanceAfterCents: 3500000,
      })
      expect(forecast.events[1]).toMatchObject({
        date: '2026-08-10',
        description: 'Netflix',
        amountCents: 24900,
        projectedBalanceAfterCents: 3475100,
      })
      expect(forecast.events[2]).toMatchObject({
        date: '2026-08-15',
        description: 'Refrigerador (7/12)',
        amountCents: 150000,
        projectedBalanceAfterCents: 3325100,
      })

      expect(forecast.totalRecurringOutflowCents).toBe(1524900)
      expect(forecast.totalMSIOutflowCents).toBe(150000)
      expect(forecast.totalScheduledOutflowCents).toBe(1674900)
      expect(forecast.projectedScheduledBalanceCents).toBe(3325100)
      expect(forecast.minScheduledBalanceCents).toBe(3325100)
      expect(forecast.minScheduledDate).toBe('2026-08-15')
    })

    it('detects liquidity risk when projected balance drops below zero', () => {
      const tightAccounts: Account[] = [
        {
          id: 'acc-tight',
          name: 'Nómina',
          type: 'debit',
          institution: 'BBVA',
          last4: '1111',
          currency: 'MXN',
          balance: 1000000, // $10,000 MXN
          isActive: true,
        },
      ]

      const forecast = computeCashFlowForecast({
        accounts: tightAccounts,
        recurringTransactions: mockRecurring, // Renta is $15,000 -> drops to -$5,000
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
      })

      expect(forecast.isLiquidityRisk).toBe(true)
      expect(forecast.minScheduledBalanceCents).toBe(-524900)
      expect(forecast.minScheduledDate).toBe('2026-08-10')
    })

    it('applies daily discretionary burn rate to realistic balance trajectory', () => {
      const forecast = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
        discretionaryDailyBurnRateCents: 50000, // $500/day
      })

      // 30 days * $500 = $15,000 burn
      expect(forecast.totalDiscretionaryBurnCents).toBe(1500000)
      expect(forecast.projectedScheduledBalanceCents).toBe(5000000)
      expect(forecast.projectedRealisticBalanceCents).toBe(3500000)
      expect(forecast.minRealisticBalanceCents).toBe(3500000)
      expect(forecast.minRealisticDate).toBe('2026-08-31')
    })

    it('adds daily average income to the realistic trajectory, netting against burn', () => {
      const forecast = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
        discretionaryDailyBurnRateCents: 50000, // $500/day expense
        discretionaryDailyIncomeRateCents: 80000, // $800/day income
      })

      // 30 days * ($800 - $500) = +$9,000 net
      expect(forecast.totalDiscretionaryIncomeCents).toBe(2400000)
      expect(forecast.totalDiscretionaryBurnCents).toBe(1500000)
      expect(forecast.projectedScheduledBalanceCents).toBe(5000000)
      expect(forecast.projectedRealisticBalanceCents).toBe(5900000)
      // Net inflow is positive, so the trajectory only rises from day 0.
      expect(forecast.minRealisticBalanceCents).toBe(5000000)
      expect(forecast.minRealisticDate).toBe('2026-08-01')
    })

    it('subtracts committed payments from projected average spending before adding daily burn', () => {
      const scheduled: RecurringTransaction = {
        id: 'rent',
        accountId: 'acc-checking',
        categoryId: null,
        description: 'Renta',
        amount: 90_000,
        frequency: 'monthly',
        startDate: '2026-07-10',
        nextDate: '2026-08-10',
        isActive: true,
      }
      const forecast = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: [scheduled],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
        averageDailyExpenseCents: 5_000,
        discretionaryDailyIncomeRateCents: 10_000,
      })
      expect(forecast.totalScheduledOutflowCents).toBe(90_000)
      expect(forecast.additionalDailyExpenseCents).toBe(2_000)
      expect(forecast.totalDiscretionaryBurnCents).toBe(60_000)
      expect(forecast.projectedRealisticBalanceCents).toBe(5_150_000)

      const fullyCommitted = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: [scheduled],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
        averageDailyExpenseCents: 1_000,
      })
      expect(fullyCommitted.additionalDailyExpenseCents).toBe(0)
      expect(fullyCommitted.projectedRealisticBalanceCents).toBe(
        fullyCommitted.projectedScheduledBalanceCents,
      )
    })

    it('ignores negative discretionary income rates', () => {
      const forecast = computeCashFlowForecast({
        accounts: mockAccounts,
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
        discretionaryDailyIncomeRateCents: -1000,
      })

      expect(forecast.totalDiscretionaryIncomeCents).toBe(0)
      expect(forecast.projectedRealisticBalanceCents).toBe(forecast.projectedScheduledBalanceCents)
    })
  })

  describe('expected yield', () => {
    it('adds daily savings yield to the projected balance', () => {
      const accounts: Account[] = [
        {
          id: 'savings',
          name: 'Ahorro',
          type: 'debit',
          institution: 'Nu',
          last4: '0001',
          currency: 'MXN',
          balance: 3_650_000,
          annualYieldTiers: [
            { upToCents: 2_500_000, annualYieldBps: 1500 },
            { upToCents: null, annualYieldBps: 700 },
          ],
          isActive: true,
        },
      ]
      const forecast = computeCashFlowForecast({
        accounts,
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
      })
      const expectedYield = estimateYieldCents(3_650_000, null, 30, accounts[0].annualYieldTiers)
      expect(forecast.totalExpectedYieldCents).toBe(expectedYield)
      expect(forecast.projectedScheduledBalanceCents).toBe(3_650_000 + expectedYield)
      expect(forecast.minScheduledBalanceCents).toBe(3_650_000)

      const withoutYield = computeCashFlowForecast({
        accounts,
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
        includeYield: false,
      })
      expect(withoutYield.totalExpectedYieldCents).toBe(0)
      expect(withoutYield.projectedScheduledBalanceCents).toBe(3_650_000)
    })
  })

  describe('sampleForecastTimeline', () => {
    it('samples timeline points down to target count including bounds', () => {
      const forecast = computeCashFlowForecast({
        accounts: [
          {
            id: 'a1',
            name: 'BBVA',
            type: 'debit',
            institution: 'BBVA',
            last4: '1',
            currency: 'MXN',
            balance: 1000,
            isActive: true,
          },
        ],
        recurringTransactions: [],
        msiPurchases: [],
        currentDate: '2026-08-01',
        horizonDays: 30,
      })

      expect(forecast.timeline).toHaveLength(31)
      const sampled = sampleForecastTimeline(forecast.timeline, 11)
      expect(sampled.length).toBeLessThanOrEqual(11)
      expect(sampled[0].date).toBe('2026-08-01')
      expect(sampled[sampled.length - 1].date).toBe('2026-08-31')
    })
  })

  describe('45-day horizon, loans, and card statement events (B4-10)', () => {
    it('projects active loan due dates and incorporates loan and card outflows over 45 days', () => {
      const loanDates = projectLoanOccurrences(
        {
          status: 'active',
          remainingCents: 1_000_000,
          monthlyPaymentCents: 100_000,
          startDate: '2026-01-13',
          dayOfMonth: 13,
        },
        '2026-08-01',
        '2026-09-15',
      )
      expect(loanDates).toEqual(['2026-08-13', '2026-09-13'])

      const forecast = computeCashFlowForecast({
        accounts: [
          {
            id: 'debit-1',
            name: 'Nómina',
            type: 'debit',
            institution: 'BBVA',
            last4: '1111',
            currency: 'MXN',
            balance: 500_000,
            isActive: true,
          },
          {
            id: 'card-1',
            name: 'Tarjeta Azul',
            type: 'credit',
            institution: 'BBVA',
            last4: '2222',
            currency: 'MXN',
            isActive: true,
          },
        ],
        recurringTransactions: [],
        msiPurchases: [],
        extraScheduledEvents: [
          {
            date: '2026-08-13',
            type: 'loan',
            description: 'Pagas Préstamo Auto',
            amountCents: 100_000,
            accountId: 'debit-1',
          },
          {
            date: '2026-08-20',
            type: 'card',
            description: 'Pagas Tarjeta Azul',
            amountCents: 150_000,
            accountId: 'card-1',
          },
        ],
        currentDate: '2026-08-01',
        horizonDays: 45,
      })

      expect(forecast.timeline).toHaveLength(46)
      expect(forecast.totalScheduledOutflowCents).toBe(250_000)
      expect(forecast.events.map((ev) => [ev.type, ev.description, ev.amountCents])).toEqual([
        ['loan', 'Pagas Préstamo Auto', 100_000],
        ['card', 'Pagas Tarjeta Azul', 150_000],
      ])
      expect(forecast.projectedScheduledBalanceCents).toBe(250_000)
    })
  })
})
