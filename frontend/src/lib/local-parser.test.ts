import { describe, expect, it } from 'vitest'
import { evaluateRules, parseAmountStringToCents, parseCaptureText } from './local-parser'
import type { Account, Category, Rule, Transaction } from '@/types'

const ACCOUNTS: Account[] = [
  {
    id: 'acc-debit-1',
    name: 'Débito Nómina',
    type: 'debit',
    institution: 'BBVA',
    last4: '4021',
    currency: 'MXN',
    balance: 2_400_000,
    isActive: true,
  },
  {
    id: 'acc-credit-1',
    name: 'Crédito Oro',
    type: 'credit',
    institution: 'Banamex',
    last4: '8830',
    currency: 'MXN',
    creditLimit: 3_000_000,
    availableCredit: 2_300_000,
    balanceTrackingEnabled: true,
    isActive: true,
  },
  {
    id: 'acc-savings-1',
    name: 'Cajita Nu',
    type: 'debit',
    institution: 'Nu',
    last4: '1177',
    currency: 'MXN',
    balance: 5_230_000,
    annualYieldBps: 900,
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
    id: 'cat-super',
    name: 'Súper',
    kind: 'expense',
    color: 'green',
    icon: 'ShoppingCart',
    parentId: null,
    isSystem: true,
    order: 2,
  },
  {
    id: 'cat-transport',
    name: 'Transporte',
    kind: 'expense',
    color: 'blue',
    icon: 'Car',
    parentId: null,
    isSystem: true,
    order: 3,
  },
  {
    id: 'cat-home',
    name: 'Casa',
    kind: 'expense',
    color: 'yellow',
    icon: 'Home',
    parentId: null,
    isSystem: true,
    order: 4,
  },
  {
    id: 'cat-subs',
    name: 'Suscripciones',
    kind: 'expense',
    color: 'purple',
    icon: 'Repeat',
    parentId: null,
    isSystem: true,
    order: 5,
  },
  {
    id: 'cat-health',
    name: 'Salud',
    kind: 'expense',
    color: 'pink',
    icon: 'HeartPulse',
    parentId: null,
    isSystem: true,
    order: 6,
  },
  {
    id: 'cat-leisure',
    name: 'Ocio',
    kind: 'expense',
    color: 'cyan',
    icon: 'Film',
    parentId: null,
    isSystem: true,
    order: 7,
  },
  {
    id: 'cat-salary',
    name: 'Nómina',
    kind: 'income',
    color: 'green',
    icon: 'Briefcase',
    parentId: null,
    isSystem: true,
    order: 8,
  },
]

const REF_DATE = '2026-12-18'

describe('parseAmountStringToCents', () => {
  it('converts decimal and mil/k amounts cleanly without floating-point errors', () => {
    expect(parseAmountStringToCents('19.99', 1)).toBe(1_999)
    expect(parseAmountStringToCents('436.50', 1)).toBe(43_650)
    expect(parseAmountStringToCents('1,250.5', 1)).toBe(125_050)
    expect(parseAmountStringToCents('1.2', 1000)).toBe(120_000)
    expect(parseAmountStringToCents('1.15', 1000)).toBe(115_000)
    expect(parseAmountStringToCents('0.5', 1000)).toBe(50_000)
    expect(parseAmountStringToCents('0', 1)).toBeNull()
    expect(parseAmountStringToCents('1.234', 1)).toBeNull()
  })
})

describe('parseCaptureText — examples from design spec', () => {
  const baseContext = {
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    referenceDate: REF_DATE,
  }

  it('parses "250 tacos ayer"', () => {
    const result = parseCaptureText('250 tacos ayer', baseContext)
    expect(result).toEqual({
      amountCents: 25_000,
      msiMonths: null,
      date: '2026-12-17',
      dateMatched: true,
      accountId: null,
      categoryId: 'cat-food',
      categorySource: 'dictionary',
      description: 'Tacos',
      ambiguous: { amount: false, account: false, category: false, date: false },
    })
  })

  it('parses "Chedraui 436.50 con crédito"', () => {
    const result = parseCaptureText('Chedraui 436.50 con crédito', baseContext)
    expect(result).toMatchObject({
      amountCents: 43_650,
      msiMonths: null,
      date: null,
      dateMatched: false,
      accountId: 'acc-credit-1',
      categoryId: 'cat-super',
      categorySource: 'dictionary',
      description: 'Chedraui',
    })
  })

  it('parses "uber 95 con débito"', () => {
    const result = parseCaptureText('uber 95 con débito', baseContext)
    expect(result).toMatchObject({
      amountCents: 9_500,
      msiMonths: null,
      accountId: 'acc-debit-1',
      categoryId: 'cat-transport',
      description: 'Uber',
    })
  })

  it('parses "tele 8999 a 12 msi" and infers single active credit card', () => {
    const result = parseCaptureText('tele 8999 a 12 msi', baseContext)
    expect(result).toMatchObject({
      amountCents: 899_900,
      msiMonths: 12,
      accountId: 'acc-credit-1',
      categoryId: 'cat-home',
      description: 'Tele',
    })
  })

  it('parses "1.2 mil dentista antier" and "1.5k dentista anteayer"', () => {
    expect(parseCaptureText('1.2 mil dentista antier', baseContext)).toMatchObject({
      amountCents: 120_000,
      date: '2026-12-16',
      dateMatched: true,
      categoryId: 'cat-health',
      description: 'Dentista',
    })
    expect(parseCaptureText('1.5k dentista anteayer', baseContext)).toMatchObject({
      amountCents: 150_000,
      date: '2026-12-16',
      dateMatched: true,
      categoryId: 'cat-health',
      description: 'Dentista',
    })
  })

  it('parses "180 pizza ayer con crédito" and cleans leading verbs and prepositions', () => {
    expect(parseCaptureText('gasté $180 en pizza ayer con crédito', baseContext)).toMatchObject({
      amountCents: 18_000,
      date: '2026-12-17',
      accountId: 'acc-credit-1',
      categoryId: 'cat-food',
      description: 'Pizza',
    })
  })

  it('handles month and year rollover on relative dates', () => {
    const result = parseCaptureText('100 cafe antier', {
      ...baseContext,
      referenceDate: '2026-01-01',
    })
    expect(result.date).toBe('2025-12-30')
  })

  it('accepts arbitrary MSI months in 2..60 and rejects out-of-range values', () => {
    expect(parseCaptureText('laptop 18000 a 18 msi', baseContext).msiMonths).toBe(18)
    expect(parseCaptureText('mueble 24000 a 24 meses sin intereses', baseContext).msiMonths).toBe(
      24,
    )
    expect(parseCaptureText('curso 3000 a 60 meses', baseContext).msiMonths).toBe(60)
    expect(parseCaptureText('cosa 500 a 1 msi', baseContext).msiMonths).toBeNull()
    expect(parseCaptureText('auto 100000 a 72 msi', baseContext).msiMonths).toBeNull()
  })
})

describe('parseCaptureText — category priority (rules, history, name, dictionary)', () => {
  it('prefers more specific rule ("uber eats" over "uber") at same priority and respects priority order', () => {
    const rules: Rule[] = [
      {
        id: 'r-uber',
        field: 'description',
        operator: 'contains',
        value: 'uber',
        categoryId: 'cat-transport',
        isActive: true,
        priority: 10,
      },
      {
        id: 'r-uber-eats',
        field: 'description',
        operator: 'contains',
        value: 'uber eats',
        categoryId: 'cat-food',
        isActive: true,
        priority: 10,
      },
      {
        id: 'r-inactive',
        field: 'description',
        operator: 'contains',
        value: 'uber eats',
        categoryId: 'cat-leisure',
        isActive: false,
        priority: 1,
      },
    ]

    const result = parseCaptureText('240 uber eats ayer', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      rules,
      referenceDate: REF_DATE,
    })

    expect(result.categoryId).toBe('cat-food')
    expect(result.categorySource).toBe('rule')
  })

  it('respects lower priority number over longer rule value', () => {
    const rules: Rule[] = [
      {
        id: 'r-high-priority',
        field: 'description',
        operator: 'contains',
        value: 'amazon',
        categoryId: 'cat-home',
        isActive: true,
        priority: 1,
      },
      {
        id: 'r-low-priority',
        field: 'description',
        operator: 'contains',
        value: 'amazon prime',
        categoryId: 'cat-subs',
        isActive: true,
        priority: 20,
      },
    ]

    const evaluated = evaluateRules('Amazon Prime', rules, CATEGORIES)
    expect(evaluated.categoryId).toBe('cat-home')
  })

  it('uses user transaction history when no rule matches', () => {
    const history: Transaction[] = [
      {
        id: 'tx-1',
        accountId: 'acc-credit-1',
        type: 'expense',
        amount: 35_000,
        categoryId: 'cat-leisure',
        date: '2026-12-10',
        description: 'Steam Store',
        merchant: 'Steam',
        isReconciled: true,
        createdAt: '2026-12-10',
      },
    ]

    const result = parseCaptureText('499 steam hoy', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      transactions: history,
      referenceDate: REF_DATE,
    })

    expect(result.categoryId).toBe('cat-leisure')
    expect(result.categorySource).toBe('history')
    expect(result.date).toBe(REF_DATE)
  })

  it('matches category name directly and supports income kind', () => {
    const result = parseCaptureText('16.5 mil nómina hoy con bbva', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      kind: 'income',
      referenceDate: REF_DATE,
    })

    expect(result.amountCents).toBe(1_650_000)
    expect(result.accountId).toBe('acc-debit-1')
    expect(result.categoryId).toBe('cat-salary')
    expect(result.categorySource).toBe('category-name')
  })

  it('never returns hardcoded IDs when user lacks matching categories', () => {
    const result = parseCaptureText('250 tacos ayer', {
      accounts: ACCOUNTS,
      categories: [],
      referenceDate: REF_DATE,
    })
    expect(result.categoryId).toBeNull()
    expect(result.categorySource).toBeNull()
  })
})

describe('parseCaptureText — account matching and ambiguity handling', () => {
  it('matches account by institution, name, savings, and last4', () => {
    expect(
      parseCaptureText('300 gasolina con banamex', {
        accounts: ACCOUNTS,
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }).accountId,
    ).toBe('acc-credit-1')

    expect(
      parseCaptureText('300 gasolina con 8830', {
        accounts: ACCOUNTS,
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }),
    ).toMatchObject({
      amountCents: 30_000,
      accountId: 'acc-credit-1',
    })

    expect(
      parseCaptureText('500 libros con ahorro', {
        accounts: ACCOUNTS,
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }).accountId,
    ).toBe('acc-savings-1')
  })

  it('leaves amount unresolved when multiple unmarked numbers make it ambiguous', () => {
    const result = parseCaptureText('250 tacos y 95 uber', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      referenceDate: REF_DATE,
    })

    expect(result.amountCents).toBeNull()
    expect(result.ambiguous.amount).toBe(true)
    expect(result.categoryId).toBeNull()
    expect(result.ambiguous.category).toBe(true)
  })

  it('resolves amount when only one number has explicit currency marker', () => {
    const result = parseCaptureText('2 tacos $50', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      referenceDate: REF_DATE,
    })

    expect(result.amountCents).toBe(5_000)
    expect(result.ambiguous.amount).toBe(false)
  })

  it('leaves account unresolved when multiple credit cards match "con crédito" or MSI', () => {
    const twoCreditCards: Account[] = [
      ...ACCOUNTS,
      {
        id: 'acc-credit-2',
        name: 'Nu Crédito',
        type: 'credit',
        institution: 'Nu',
        last4: '9911',
        currency: 'MXN',
        creditLimit: 2_000_000,
        availableCredit: 2_000_000,
        balanceTrackingEnabled: true,
        isActive: true,
      },
    ]

    const result = parseCaptureText('tele 8999 a 12 msi', {
      accounts: twoCreditCards,
      categories: CATEGORIES,
      referenceDate: REF_DATE,
    })

    expect(result.amountCents).toBe(899_900)
    expect(result.msiMonths).toBe(12)
    expect(result.accountId).toBeNull()
    expect(result.ambiguous.account).toBe(true)
  })

  it('leaves date unresolved when conflicting relative dates appear', () => {
    const result = parseCaptureText('200 cena ayer y antier', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      referenceDate: REF_DATE,
    })
    expect(result.date).toBeNull()
    expect(result.ambiguous.date).toBe(true)
  })

  it('returns empty unresolved result for blank input', () => {
    const result = parseCaptureText('   ', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      referenceDate: REF_DATE,
    })
    expect(result.amountCents).toBeNull()
    expect(result.description).toBe('')
  })

  it('handles startsWith rules, conflicting tied rules, and tied history categories', () => {
    const tiedRules: Rule[] = [
      {
        id: 'r1',
        field: 'description',
        operator: 'startsWith',
        value: 'uber',
        categoryId: 'cat-transport',
        isActive: true,
        priority: 5,
      },
      {
        id: 'r2',
        field: 'description',
        operator: 'contains',
        value: 'uber',
        categoryId: 'cat-food',
        isActive: true,
        priority: 5,
      },
    ]
    // startsWith beats contains on same priority & length
    expect(evaluateRules('Uber viaje', tiedRules, CATEGORIES).categoryId).toBe('cat-transport')

    const conflictRules: Rule[] = [
      {
        id: 'r1',
        field: 'description',
        operator: 'contains',
        value: 'mercado',
        categoryId: 'cat-super',
        isActive: true,
        priority: 5,
      },
      {
        id: 'r2',
        field: 'description',
        operator: 'contains',
        value: 'mercado',
        categoryId: 'cat-home',
        isActive: true,
        priority: 5,
      },
    ]
    const conflict = parseCaptureText('200 mercado', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      rules: conflictRules,
      referenceDate: REF_DATE,
    })
    expect(conflict.categoryId).toBeNull()
    expect(conflict.ambiguous.category).toBe(true)

    const tiedHistory: Transaction[] = [
      {
        id: 'h1',
        accountId: 'acc-debit-1',
        type: 'expense',
        amount: 10_000,
        categoryId: 'cat-food',
        date: '2026-12-01',
        description: 'Oxxo',
        isReconciled: true,
        createdAt: '2026-12-01',
      },
      {
        id: 'h2',
        accountId: 'acc-debit-1',
        type: 'expense',
        amount: 10_000,
        categoryId: 'cat-super',
        date: '2026-12-02',
        description: 'Oxxo',
        isReconciled: true,
        createdAt: '2026-12-02',
      },
    ]
    const histConflict = parseCaptureText('80 oxxo', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      transactions: tiedHistory,
      referenceDate: REF_DATE,
    })
    expect(histConflict.categoryId).toBeNull()
    expect(histConflict.ambiguous.category).toBe(true)
  })

  it('marks ambiguous accounts when institution, last4, or generic debit/savings collide', () => {
    const collidingAccounts: Account[] = [
      {
        id: 'a1',
        name: 'BBVA Débito',
        type: 'debit',
        institution: 'BBVA',
        last4: '1234',
        currency: 'MXN',
        balance: 100_000,
        isActive: true,
      },
      {
        id: 'a2',
        name: 'BBVA Ahorro',
        type: 'debit',
        institution: 'BBVA',
        last4: '1234',
        currency: 'MXN',
        balance: 100_000,
        annualYieldBps: 500,
        isActive: true,
      },
      {
        id: 'a3',
        name: 'Santander Débito',
        type: 'debit',
        institution: 'Santander',
        last4: '5678',
        currency: 'MXN',
        balance: 100_000,
        isActive: true,
      },
    ]

    expect(
      parseCaptureText('200 cena con bbva', {
        accounts: collidingAccounts,
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }).ambiguous.account,
    ).toBe(true)

    expect(
      parseCaptureText('200 cena con 1234', {
        accounts: collidingAccounts,
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }).ambiguous.account,
    ).toBe(true)

    expect(
      parseCaptureText('200 cena con débito', {
        accounts: collidingAccounts,
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }).ambiguous.account,
    ).toBe(true)

    expect(
      parseCaptureText('200 cena', {
        accounts: [],
        categories: CATEGORIES,
        referenceDate: REF_DATE,
      }).accountId,
    ).toBeNull()
  })

  it('ignores negative numbers and handles rounding on k/mil decimals', () => {
    expect(parseAmountStringToCents('1.234565', 1000)).toBe(123_457)
    expect(parseAmountStringToCents('abc', 1)).toBeNull()
    const neg = parseCaptureText('-250 tacos', {
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      referenceDate: REF_DATE,
    })
    expect(neg.amountCents).toBeNull()
  })
})
