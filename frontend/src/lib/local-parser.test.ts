import { describe, expect, it } from 'vitest'
import {
  evaluateRules,
  parseAmountStringToCents,
  parseCaptureText,
  parseSearchQuery,
} from './local-parser'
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
      ambiguous: { amount: false, account: false, category: false, date: false, msi: false },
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
    expect(neg.ambiguous.amount).toBe(true)
  })
})

describe('parseCaptureText — adversarial regression tables (B1-B4 & Minors 1-7)', () => {
  const ctx = {
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    referenceDate: REF_DATE,
  }

  it.each([
    '1,2 mil tacos',
    '1,2k tacos',
    '$12,50 cafe',
    '$1,25 cafe',
    '$1 250 renta',
    '$1,2500 renta',
    '1.250,50 renta',
    '.50 chicle',
    '2 mil 500 renta',
    '2 mil quinientos',
    'mil 500 renta',
    '- 250 tacos',
    '−250 tacos',
    '–250 tacos',
    '-250 tacos',
    '0 tacos',
    '1.250 tacos',
    '250.555 tacos',
    '250tacos',
    '999999999999 casa',
  ])(
    'B1/M3/M7: rejects malformed, compound, negative, zero, or out-of-range amount "%s"',
    (input) => {
      const result = parseCaptureText(input, ctx)
      expect(result.amountCents).toBeNull()
      expect(result.ambiguous.amount).toBe(true)
    },
  )

  it.each([
    'tacos el 15',
    'el 15 tacos',
    'tacos hace 3 dias',
    'gas 20 litros',
    '3 kg tortilla',
    '50% descuento',
    '$20% x',
    '1 millon casa',
    '2 millones casa',
    '20 dolares amazon',
    '$20 usd amazon',
    '20 euros',
    'gasolina 8830',
    'carrera 10k 450',
    'iphone 15',
    'iphone 15 pro',
    'ipad 10',
    'playstation 5',
    'ps 5',
    'windows 11',
    '7 eleven',
    'ruta 100',
    'iphone 15 18999',
  ])('B2: never mistakes non-money number in "%s" for an amount', (input) => {
    const result = parseCaptureText(input, ctx)
    expect(result.amountCents).toBeNull()
    expect(result.ambiguous.amount || result.ambiguous.date).toBe(true)
  })

  it('B2: preserves "uber 95" and explicit currency in "funda iphone 15 $299"', () => {
    expect(parseCaptureText('uber 95', ctx).amountCents).toBe(9_500)
    expect(parseCaptureText('funda iphone 15 $299', ctx).amountCents).toBe(29_900)
  })

  it.each([
    '3 meses',
    'netflix 219 2 meses',
    'renta 2 meses 16000',
    'gimnasio 3 meses 1500',
    'ropa bebe 3 meses 450',
    'bebe 12 meses 300',
    'seguro 6 meses 4500 con débito',
    'leche 6 a 12 meses 350',
  ])('B3: does not treat non-MSI duration "%s" as MSI or credit card', (input) => {
    const result = parseCaptureText(input, ctx)
    expect(result.msiMonths).toBeNull()
    expect(result.accountId).not.toBe('acc-credit-1')
  })

  it.each(['tele 8999 a 3 o 6 msi', '2.12 msi 500'])(
    'B3: marks conflicting or malformed MSI "%s" as unresolved with ambiguous.msi',
    (input) => {
      const result = parseCaptureText(input, ctx)
      expect(result.msiMonths).toBeNull()
      expect(result.ambiguous.msi).toBe(true)
    },
  )

  it.each(['500 con tarjeta de débito', '500 tarjeta de debito'])(
    'B4: resolves "%s" to debit, never credit',
    (input) => {
      const result = parseCaptureText(input, ctx)
      expect(result.accountId).toBe('acc-debit-1')
      expect(result.ambiguous.account).toBe(false)
    },
  )

  it.each([
    '300 cena con débito y crédito',
    '300 cena con bbva y banamex',
    '500 pago banamex desde bbva',
    '300 tacos con crédito bbva',
    '300 cena con credito santander',
    'tele 8999 a 12 msi con santander',
    'tele 8999 a 12 msi con débito',
  ])('B4/M4: marks conflicting or unknown account mention "%s" as null + ambiguous', (input) => {
    const result = parseCaptureText(input, ctx)
    expect(result.accountId).toBeNull()
    expect(result.ambiguous.account).toBe(true)
  })

  it.each([
    '300 cena sin tarjeta',
    '500 tarjeta de regalo',
    '500 recarga tarjeta metro',
    '200 pago credito infonavit',
  ])('B4: does not resolve negated or incidental "%s" to credit card', (input) => {
    const result = parseCaptureText(input, ctx)
    expect(result.accountId).toBeNull()
  })

  it('M1/M2: resolves "antes de ayer" to antier and flags unsupported dates as ambiguous.date', () => {
    expect(parseCaptureText('250 tacos antes de ayer', ctx)).toMatchObject({
      date: '2026-12-16',
      dateMatched: true,
      ambiguous: expect.objectContaining({ date: false }),
    })

    for (const input of [
      '250 tacos el 15',
      '250 tacos el lunes',
      '250 tacos anoche',
      '250 tacos 15/12',
      '250 tacos hace 3 dias',
    ]) {
      const result = parseCaptureText(input, ctx)
      expect(result.date).toBeNull()
      expect(result.ambiguous.date).toBe(true)
    }
  })

  it('M4: does not auto-select credit card without balanceTrackingEnabled for MSI', () => {
    const untrackedAccounts: Account[] = [
      ACCOUNTS[0],
      { ...ACCOUNTS[1], balanceTrackingEnabled: false },
    ]
    const result = parseCaptureText('tele 8999 a 12 msi', {
      ...ctx,
      accounts: untrackedAccounts,
    })
    expect(result.msiMonths).toBe(12)
    expect(result.accountId).toBeNull()
    expect(result.ambiguous.account).toBe(true)
  })

  it('M5: evaluates rules only against cleaned text (not account name or amount)', () => {
    const rules: Rule[] = [
      {
        id: 'r-bank',
        field: 'description',
        operator: 'contains',
        value: 'banamex',
        categoryId: 'cat-subs',
        isActive: true,
        priority: 1,
      },
      {
        id: 'r-num',
        field: 'description',
        operator: 'contains',
        value: '200',
        categoryId: 'cat-leisure',
        isActive: true,
        priority: 1,
      },
    ]

    expect(parseCaptureText('300 cena con banamex', { ...ctx, rules }).categoryId).toBe('cat-food')
    expect(parseCaptureText('200 cena', { ...ctx, rules }).categoryId).toBe('cat-food')
  })

  it('M6: cleans currency spacing, punctuation, NFC accents, and avoids hijacking category words as accounts', () => {
    expect(parseCaptureText('$ 250 tacos', ctx)).toMatchObject({
      amountCents: 25_000,
      description: 'Tacos',
    })
    expect(parseCaptureText('(250) tacos', ctx)).toMatchObject({
      amountCents: 25_000,
      description: 'Tacos',
    })
    expect(parseCaptureText('e\u0301 200 cafe\u0301', ctx)).toMatchObject({
      amountCents: 20_000,
      description: 'É café',
    })

    const accountNamedComida: Account = {
      ...ACCOUNTS[0],
      id: 'acc-comida',
      name: 'Comida',
      institution: 'Vales',
    }
    const result = parseCaptureText('200 comida', {
      ...ctx,
      accounts: [...ACCOUNTS, accountNamedComida],
    })
    expect(result.accountId).toBeNull()
    expect(result.description).toBe('Comida')
  })
})

describe('parseCaptureText — P3 round 2 regressions (B3, B4, Minors 1-3)', () => {
  const ctx = {
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    referenceDate: REF_DATE,
  }

  it('P3r2 B3: treats "en/por rappi" and "en plata" as merchant/noun unless user owns the account or uses con/tarjeta', () => {
    for (const input of ['300 comida en rappi', '300 comida por rappi', '500 collar en plata']) {
      const result = parseCaptureText(input, ctx)
      expect(result.accountId).toBeNull()
      expect(result.ambiguous.account).toBe(false)
    }

    for (const input of ['300 comida con rappi', '300 comida con tarjeta plata']) {
      const result = parseCaptureText(input, ctx)
      expect(result.accountId).toBeNull()
      expect(result.ambiguous.account).toBe(true)
    }

    const withRappiAccount: Account[] = [
      ...ACCOUNTS,
      {
        id: 'acc-rappi',
        name: 'RappiCard',
        type: 'credit',
        institution: 'Rappi',
        last4: '5544',
        currency: 'MXN',
        creditLimit: 1_500_000,
        availableCredit: 1_200_000,
        balanceTrackingEnabled: true,
        isActive: true,
      },
    ]
    expect(
      parseCaptureText('300 comida en rappi', { ...ctx, accounts: withRappiAccount }).accountId,
    ).toBe('acc-rappi')
  })

  it.each([
    ['250 tacos crédito', 'acc-credit-1'],
    ['250 tacos tarjeta credito', 'acc-credit-1'],
    ['250 tacos tarjeta', 'acc-credit-1'],
    ['250 tacos con tdc', 'acc-credit-1'],
    ['250 tacos tdc', 'acc-credit-1'],
    ['250 tacos débito', 'acc-debit-1'],
    ['250 tacos tarjeta debito', 'acc-debit-1'],
    ['250 tacos con tdd', 'acc-debit-1'],
    ['250 tacos tdd', 'acc-debit-1'],
  ])(
    'P3r2 B4: resolves "%s" to %s and strips account words from description',
    (input, expected) => {
      const result = parseCaptureText(input, ctx)
      expect(result.accountId).toBe(expected)
      expect(result.ambiguous.account).toBe(false)
      expect(result.description).toBe('Tacos')
    },
  )

  it('P3r2 B4: marks bare/abbreviated credit words as ambiguous when 0 or >1 credit cards exist, while keeping exceptions clean', () => {
    const twoCredits: Account[] = [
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
    const noCredits: Account[] = [ACCOUNTS[0]]

    for (const input of [
      '250 tacos crédito',
      '250 tacos tarjeta',
      '250 tacos con tdc',
      '250 tacos tdc',
    ]) {
      const rMulti = parseCaptureText(input, { ...ctx, accounts: twoCredits })
      expect(rMulti.accountId).toBeNull()
      expect(rMulti.ambiguous.account).toBe(true)

      const rNone = parseCaptureText(input, { ...ctx, accounts: noCredits })
      expect(rNone.accountId).toBeNull()
      expect(rNone.ambiguous.account).toBe(true)
    }

    for (const exception of [
      '500 tarjeta de regalo',
      '500 recarga tarjeta metro',
      '200 pago credito infonavit',
      '300 cena sin tarjeta',
    ]) {
      const rExc = parseCaptureText(exception, ctx)
      expect(rExc.accountId).toBeNull()
      expect(rExc.ambiguous.account).toBe(false)
    }
  })

  it.each([
    'USD 20 amazon',
    'usd $20 amazon',
    'EUR 15 spotify',
    '20usd amazon',
    'US$20 amazon',
    '€20 cafe',
    '1.5 m casa',
    '1.5m casa',
    '2 mdp depa',
    'carrera 10k',
  ])(
    'P3r2 M1: rejects prefix/attached foreign currency, million shorthand, or race distance "%s"',
    (input) => {
      const result = parseCaptureText(input, ctx)
      expect(result.amountCents).toBeNull()
      expect(result.ambiguous.amount).toBe(true)
    },
  )

  it('P3r2 M2: parses Spanish word MSI months and flags bare "msi" without losing MSI silently', () => {
    expect(parseCaptureText('tele 8999 a doce msi', ctx)).toMatchObject({
      amountCents: 899_900,
      msiMonths: 12,
      accountId: 'acc-credit-1',
      description: 'Tele',
      ambiguous: expect.objectContaining({ msi: false }),
    })

    for (const input of ['8999 msi', 'tele 8999 msi']) {
      const result = parseCaptureText(input, ctx)
      expect(result.amountCents).toBe(899_900)
      expect(result.msiMonths).toBeNull()
      expect(result.ambiguous.msi).toBe(true)
    }
  })

  it('P3r2 M3: parses everyday Mexican phrases cleanly without forcing manual keypad', () => {
    expect(parseCaptureText('15 metro', ctx)).toMatchObject({
      amountCents: 1_500,
      categoryId: 'cat-transport',
      description: 'Metro',
      ambiguous: expect.objectContaining({ amount: false }),
    })

    expect(parseCaptureText('20 metro ayer', ctx)).toMatchObject({
      amountCents: 2_000,
      date: '2026-12-17',
      dateMatched: true,
      categoryId: 'cat-transport',
      description: 'Metro',
    })

    expect(parseCaptureText('200 en el 7 eleven', ctx)).toMatchObject({
      amountCents: 20_000,
      date: null,
      description: '7 eleven',
      ambiguous: expect.objectContaining({ amount: false, date: false }),
    })

    expect(parseCaptureText('50 en 7-11', ctx)).toMatchObject({
      amountCents: 5_000,
      date: null,
      description: '7-11',
      ambiguous: expect.objectContaining({ amount: false, date: false }),
    })

    expect(parseCaptureText('7 eleven 85', ctx)).toMatchObject({
      amountCents: 8_500,
      description: '7 eleven',
      ambiguous: expect.objectContaining({ amount: false }),
    })

    expect(parseCaptureText('3 tacos 60', ctx)).toMatchObject({
      amountCents: 6_000,
      categoryId: 'cat-food',
      description: '3 tacos',
      ambiguous: expect.objectContaining({ amount: false }),
    })

    expect(parseCaptureText('2 litros leche 60', ctx)).toMatchObject({
      amountCents: 6_000,
      description: '2 litros leche',
      ambiguous: expect.objectContaining({ amount: false }),
    })

    expect(parseCaptureText('coca 600ml 18', ctx)).toMatchObject({
      amountCents: 1_800,
      description: 'Coca 600ml',
      ambiguous: expect.objectContaining({ amount: false }),
    })

    expect(parseCaptureText('250mxn', ctx)).toMatchObject({
      amountCents: 25_000,
      ambiguous: expect.objectContaining({ amount: false }),
    })
  })
})

describe('parseCaptureText — P3 round 3 regressions (Minors 1, 2, 9, 10)', () => {
  const ctx = {
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    referenceDate: REF_DATE,
  }

  it.each([
    '500 pago de tarjeta',
    '200 pago tarjeta',
    '200 recarga tarjeta',
    '500 pago tarjeta de crédito',
    '300 abono a tarjeta',
  ])('P3r3 M1: marks account as ambiguous on "%s" instead of charging credit card', (input) => {
    const result = parseCaptureText(input, ctx)
    expect(result.accountId).toBeNull()
    expect(result.ambiguous.account).toBe(true)
  })

  it.each([
    '200 cena sin tarjeta de crédito',
    '200 cena sin tarjeta credito',
    '200 cena sin tarjeta de débito',
  ])('P3r3 M2: does not select credit/debit on negated "%s"', (input) => {
    const result = parseCaptureText(input, ctx)
    expect(result.accountId).toBeNull()
    expect(result.ambiguous.account).toBe(false)
  })

  it.each(['20 dlls amazon', '20 dls amazon', 'AR$ 200 cena', 'ar$200 cena', 'tele 8999 12 meses'])(
    'P3r3 M9: flags "%s" as ambiguous amount instead of saving MXN or lump-sum silently',
    (input) => {
      const result = parseCaptureText(input, ctx)
      expect(result.amountCents).toBeNull()
      expect(result.ambiguous.amount).toBe(true)
    },
  )

  it.each(['250 crédito tacos', '250 tarjeta tacos', '250 débito tacos'])(
    'P3r3 M9: flags mid-sentence bare account word "%s" as ambiguous instead of defaulting to first account',
    (input) => {
      const result = parseCaptureText(input, ctx)
      expect(result.accountId).toBeNull()
      expect(result.ambiguous.account).toBe(true)
    },
  )

  it('P3r3 M10: understands explicit "sin msi" cleanly without leaving "sin" in description or flagging ambiguous.msi', () => {
    const result = parseCaptureText('tele 8999 sin msi', ctx)
    expect(result.amountCents).toBe(899_900)
    expect(result.msiMonths).toBeNull()
    expect(result.ambiguous.msi).toBe(false)
    expect(result.description).toBe('Tele')
  })

  it.each([
    ['gym 500 1 mes', 50_000],
    ['renta 3 meses 9000', 900_000],
    ['comida 3 dias 450', 45_000],
    ['2 semanas despensa 800', 80_000],
    ['1 dia estacionamiento 200', 20_000],
    ['20 pen drive', 2_000],
  ])(
    'P3r4 M5: resolves clear amount in "%s" (%i cents) while keeping "tele 8999 12 meses" ambiguous',
    (input, expectedCents) => {
      const result = parseCaptureText(input, ctx)
      expect(result.amountCents).toBe(expectedCents)
      expect(result.ambiguous.amount).toBe(false)
    },
  )
})

describe('parseSearchQuery', () => {
  // Reference date: Friday, 2026-12-18
  const REF_DATE = '2026-12-18'
  const SEARCH_TXS: Transaction[] = [
    {
      id: 'tx-sushi',
      accountId: 'acc-credit-1',
      type: 'expense',
      amount: 47_600,
      categoryId: 'cat-food',
      date: '2026-12-12',
      description: 'Sushi',
      isReconciled: true,
      createdAt: '2026-12-12',
    },
    {
      id: 'tx-comida',
      accountId: 'acc-debit-1',
      type: 'expense',
      amount: 12_000,
      categoryId: 'cat-food',
      date: '2026-12-10',
      description: 'Comida corrida',
      isReconciled: true,
      createdAt: '2026-12-10',
    },
    {
      id: 'tx-cafe-today',
      accountId: 'acc-debit-1',
      type: 'expense',
      amount: 6_800,
      categoryId: 'cat-food',
      date: '2026-12-18',
      description: 'Cafetería',
      isReconciled: true,
      createdAt: '2026-12-18',
    },
    {
      id: 'tx-uber-today',
      accountId: 'acc-credit-1',
      type: 'expense',
      amount: 8_730,
      categoryId: 'cat-transport',
      date: '2026-12-18',
      description: 'Uber',
      isReconciled: true,
      createdAt: '2026-12-18',
    },
    {
      id: 'tx-chedraui-yesterday',
      accountId: 'acc-credit-1',
      type: 'expense',
      amount: 87_960,
      categoryId: 'cat-super',
      date: '2026-12-17',
      description: 'Chedraui',
      isReconciled: true,
      createdAt: '2026-12-17',
    },
    {
      id: 'tx-dentista',
      accountId: 'acc-credit-1',
      type: 'expense',
      amount: 80_000,
      categoryId: 'cat-health',
      date: '2026-12-15',
      description: 'Dentista',
      msiPurchaseId: 'msi-1',
      isReconciled: true,
      createdAt: '2026-12-15',
    },
    {
      id: 'tx-nomina',
      accountId: 'acc-debit-1',
      type: 'income',
      amount: 1_650_000,
      categoryId: null,
      date: '2026-12-15',
      description: 'Nómina',
      isReconciled: true,
      createdAt: '2026-12-15',
    },
    {
      id: 'tx-transfer',
      accountId: 'acc-debit-1',
      transferToAccountId: 'acc-savings-1',
      type: 'transfer',
      amount: 200_000,
      categoryId: null,
      date: '2026-11-20',
      description: 'Ahorro mensual',
      isReconciled: true,
      createdAt: '2026-11-20',
    },
  ]

  const searchCtx = {
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    transactions: SEARCH_TXS,
    referenceDate: REF_DATE,
  }
  const predCtx = {
    accountsById: new Map(ACCOUNTS.map((a) => [a.id, a])),
    categoriesById: new Map(CATEGORIES.map((c) => [c.id, c])),
  }

  function runSearch(query: string) {
    const parsed = parseSearchQuery(query, searchCtx)
    const matched = SEARCH_TXS.filter((tx) => parsed.chips.every((c) => c.predicate(tx, predCtx)))
    return { parsed, ids: matched.map((t) => t.id) }
  }

  it('returns empty chips and needsAgent=false for blank input', () => {
    expect(parseSearchQuery('   ', searchCtx)).toEqual({ chips: [], needsAgent: false })
  })

  it('parses "comida la semana pasada" into previous Mon-Sun range + category Comida', () => {
    const { parsed, ids } = runSearch('comida la semana pasada')
    expect(parsed.chips.map((c) => c.label)).toEqual(['Del 7 al 13', 'Comida'])
    expect(ids).toEqual(['tx-sushi', 'tx-comida'])
    expect(parsed.needsAgent).toBe(false)
  })

  it('parses amount bounds in integer cents including mil/k and comparison symbols', () => {
    const gt500 = runSearch('más de 500')
    expect(gt500.parsed.chips.map((c) => c.label)).toEqual(['Más de $500'])
    expect(gt500.ids).toEqual(['tx-chedraui-yesterday', 'tx-dentista', 'tx-nomina', 'tx-transfer'])

    const lt100 = runSearch('menos de 100')
    expect(lt100.parsed.chips.map((c) => c.label)).toEqual(['Menos de $100'])
    expect(lt100.ids).toEqual(['tx-cafe-today', 'tx-uber-today'])

    const sym = runSearch('>= 1 mil')
    expect(sym.parsed.chips[0].label).toBe('Más de $1,000')
    expect(sym.ids).toEqual(['tx-nomina', 'tx-transfer'])
  })

  it('parses relative dates: hoy, ayer, antier, esta semana, quincena, mes pasado, named months', () => {
    expect(runSearch('hoy').ids).toEqual(['tx-cafe-today', 'tx-uber-today'])
    expect(runSearch('con crédito ayer').ids).toEqual(['tx-chedraui-yesterday'])
    expect(runSearch('esta semana').parsed.chips[0].label).toBe('Esta semana')
    expect(runSearch('esta semana').ids).toEqual([
      'tx-cafe-today',
      'tx-uber-today',
      'tx-chedraui-yesterday',
      'tx-dentista',
      'tx-nomina',
    ])
    expect(runSearch('la quincena').parsed.chips[0].label).toBe('Desde el 15')
    expect(runSearch('mes pasado').parsed.chips[0].label).toBe('Noviembre')
    expect(runSearch('mes pasado').ids).toEqual(['tx-transfer'])
    expect(runSearch('noviembre').ids).toEqual(['tx-transfer'])
  })

  it('parses accounts (credit, debit, explicit by name/last4) and transaction types/MSI', () => {
    expect(runSearch('con débito').ids).toEqual([
      'tx-comida',
      'tx-cafe-today',
      'tx-nomina',
      'tx-transfer',
    ])
    expect(runSearch('con 8830').parsed.chips[0].label).toBe('Crédito Oro')
    expect(runSearch('con 8830').ids).toEqual([
      'tx-sushi',
      'tx-uber-today',
      'tx-chedraui-yesterday',
      'tx-dentista',
    ])
    expect(runSearch('ingresos').ids).toEqual(['tx-nomina'])
    expect(runSearch('transferencias').ids).toEqual(['tx-transfer'])
    expect(runSearch('msi').ids).toEqual(['tx-dentista'])
  })

  it('distinguishes literal user merchants ("uber") from dictionary fallback ("doctor" -> Salud)', () => {
    const uber = runSearch('uber')
    expect(uber.parsed.chips[0]).toMatchObject({ kind: 'term', label: 'Uber' })
    expect(uber.ids).toEqual(['tx-uber-today'])

    const doctor = runSearch('doctor')
    expect(doctor.parsed.chips[0]).toMatchObject({ kind: 'category', label: 'Salud' })
    expect(doctor.ids).toEqual(['tx-dentista'])
  })

  it('flags analytical or advisory questions with needsAgent=true', () => {
    expect(parseSearchQuery('¿en qué gasté más este mes?', searchCtx).needsAgent).toBe(true)
    expect(parseSearchQuery('cómo voy con mi presupuesto', searchCtx).needsAgent).toBe(true)
    expect(parseSearchQuery('¿por qué gasté tanto?', searchCtx).needsAgent).toBe(true)
    expect(parseSearchQuery('cuánto en uber', searchCtx).needsAgent).toBe(false)
  })

  it('A1-2: prefers exact account name for "con bbva" and matches all accounts for an institution', () => {
    const bbvaAccounts: Account[] = [
      {
        id: 'acc-bbva',
        name: 'BBVA',
        type: 'debit',
        institution: 'BBVA',
        last4: '1001',
        currency: 'MXN',
        isActive: true,
      },
      {
        id: 'acc-bbva-plat',
        name: 'BBVA Platino',
        type: 'credit',
        institution: 'BBVA',
        last4: '2002',
        currency: 'MXN',
        isActive: true,
      },
      {
        id: 'acc-nu-deb',
        name: 'Débito Nu',
        type: 'debit',
        institution: 'Nu',
        last4: '3003',
        currency: 'MXN',
        isActive: true,
      },
      {
        id: 'acc-nu-cred',
        name: 'Crédito Nu',
        type: 'credit',
        institution: 'Nu',
        last4: '4004',
        currency: 'MXN',
        isActive: true,
      },
    ]
    const bbvaTxs: Transaction[] = [
      {
        id: 'tx-bbva',
        accountId: 'acc-bbva',
        type: 'expense',
        amount: 10_000,
        categoryId: 'cat-food',
        date: '2026-12-18',
        description: 'Tacos',
        isReconciled: true,
        createdAt: '2026-12-18',
      },
      {
        id: 'tx-bbva-plat',
        accountId: 'acc-bbva-plat',
        type: 'expense',
        amount: 20_000,
        categoryId: 'cat-food',
        date: '2026-12-18',
        description: 'Sushi',
        isReconciled: true,
        createdAt: '2026-12-18',
      },
      {
        id: 'tx-nu-deb',
        accountId: 'acc-nu-deb',
        type: 'expense',
        amount: 5_000,
        categoryId: 'cat-food',
        date: '2026-12-18',
        description: 'Café',
        isReconciled: true,
        createdAt: '2026-12-18',
      },
      {
        id: 'tx-nu-cred',
        accountId: 'acc-nu-cred',
        type: 'expense',
        amount: 15_000,
        categoryId: 'cat-food',
        date: '2026-12-18',
        description: 'Pizza',
        isReconciled: true,
        createdAt: '2026-12-18',
      },
    ]
    const ctxLocal = {
      accounts: bbvaAccounts,
      categories: CATEGORIES,
      transactions: bbvaTxs,
      referenceDate: REF_DATE,
    }
    const pCtx = {
      accountsById: new Map(bbvaAccounts.map((a) => [a.id, a])),
      categoriesById: new Map(CATEGORIES.map((c) => [c.id, c])),
    }

    const exact = parseSearchQuery('con bbva', ctxLocal)
    expect(exact.chips.map((c) => c.label)).toEqual(['BBVA'])
    expect(
      bbvaTxs.filter((t) => exact.chips.every((c) => c.predicate(t, pCtx))).map((t) => t.id),
    ).toEqual(['tx-bbva'])

    const platino = parseSearchQuery('con bbva platino', ctxLocal)
    expect(platino.chips.map((c) => c.label)).toEqual(['BBVA Platino'])
    expect(
      bbvaTxs.filter((t) => platino.chips.every((c) => c.predicate(t, pCtx))).map((t) => t.id),
    ).toEqual(['tx-bbva-plat'])

    const inst = parseSearchQuery('con nu', ctxLocal)
    expect(inst.chips.map((c) => c.label)).toEqual(['Nu'])
    expect(
      bbvaTxs.filter((t) => inst.chips.every((c) => c.predicate(t, pCtx))).map((t) => t.id),
    ).toEqual(['tx-nu-deb', 'tx-nu-cred'])
  })

  it('A1-3: resolves "tarjeta de débito", "más de 500 pesos", "crédito hipotecario", and "gastos"', () => {
    const extraTxs: Transaction[] = [
      ...SEARCH_TXS,
      {
        id: 'tx-hipoteca',
        accountId: 'acc-debit-1',
        type: 'expense',
        amount: 1_200_000,
        categoryId: 'cat-home',
        date: '2026-12-05',
        description: 'Pago crédito hipotecario',
        isReconciled: true,
        createdAt: '2026-12-05',
      },
    ]
    const ctxExtra = { ...searchCtx, transactions: extraTxs }

    const debitCard = parseSearchQuery('tarjeta de débito', ctxExtra)
    expect(debitCard.chips.map((c) => c.label)).toEqual(['Débito'])
    expect(
      extraTxs
        .filter((t) => debitCard.chips.every((c) => c.predicate(t, predCtx)))
        .every((t) => predCtx.accountsById.get(t.accountId)?.type === 'debit'),
    ).toBe(true)

    const pesos = parseSearchQuery('más de 500 pesos', ctxExtra)
    expect(pesos.chips.map((c) => c.label)).toEqual(['Más de $500'])
    expect(
      extraTxs.filter((t) => pesos.chips.every((c) => c.predicate(t, predCtx))).length,
    ).toBeGreaterThan(0)

    const mortgage = parseSearchQuery('crédito hipotecario', ctxExtra)
    expect(mortgage.chips.some((c) => c.kind === 'accountType')).toBe(false)
    expect(
      extraTxs.filter((t) => mortgage.chips.every((c) => c.predicate(t, predCtx))).map((t) => t.id),
    ).toEqual(['tx-hipoteca'])

    const onlyExpenses = parseSearchQuery('gastos', ctxExtra)
    expect(onlyExpenses.chips.map((c) => c.label)).toEqual(['Gastos'])
    expect(
      extraTxs
        .filter((t) => onlyExpenses.chips.every((c) => c.predicate(t, predCtx)))
        .every((t) => t.type === 'expense'),
    ).toBe(true)
  })
})
