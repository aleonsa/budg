import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useTransactionFilters } from '@/stores/transactionFilters'
import type { Account, Category, Transaction } from '@/types'
import { useFilteredTransactions } from './useFilteredTransactions'

const transactions: Transaction[] = [
  {
    id: 'groceries',
    accountId: 'checking',
    type: 'expense',
    amount: 12500,
    categoryId: 'food',
    date: '2026-07-18',
    description: 'Despensa semanal',
    merchant: 'Mercado Central',
    isReconciled: true,
    createdAt: '2026-07-18',
  },
  {
    id: 'coffee',
    accountId: 'credit',
    type: 'expense',
    amount: 8500,
    categoryId: 'food',
    date: '2026-07-12',
    description: 'Café con equipo',
    merchant: 'Nómada',
    isReconciled: false,
    createdAt: '2026-07-12',
  },
  {
    id: 'salary',
    accountId: 'checking',
    type: 'income',
    amount: 250000,
    categoryId: 'salary',
    date: '2026-07-01',
    description: 'Nómina',
    isReconciled: true,
    createdAt: '2026-07-01',
  },
  {
    id: 'transfer',
    accountId: 'checking',
    type: 'transfer',
    amount: 40000,
    categoryId: null,
    date: '2026-07-05',
    description: 'Ahorro mensual',
    transferToAccountId: 'savings',
    isReconciled: true,
    createdAt: '2026-07-05',
  },
  {
    id: 'old',
    accountId: 'checking',
    type: 'expense',
    amount: 1000,
    categoryId: 'food',
    date: '2026-06-30',
    description: 'Mes anterior',
    isReconciled: true,
    createdAt: '2026-06-30',
  },
]

const accounts: Account[] = [
  {
    id: 'checking',
    name: 'Nómina BBVA',
    type: 'debit',
    institution: 'BBVA',
    last4: '1234',
    currency: 'MXN',
    isActive: true,
  },
  {
    id: 'credit',
    name: 'Tarjeta Nu',
    type: 'credit',
    institution: 'Nu',
    last4: '5678',
    currency: 'MXN',
    isActive: true,
  },
  {
    id: 'savings',
    name: 'Ahorro viaje',
    type: 'debit',
    institution: 'BBVA',
    last4: '9999',
    currency: 'MXN',
    isActive: true,
  },
]

const categories: Category[] = [
  {
    id: 'food',
    name: 'Súper',
    kind: 'expense',
    color: 'orange',
    icon: 'ShoppingCart',
    parentId: null,
    isSystem: false,
    order: 1,
  },
  {
    id: 'salary',
    name: 'Nómina',
    kind: 'income',
    color: 'green',
    icon: 'Briefcase',
    parentId: null,
    isSystem: false,
    order: 2,
  },
]

function setFilters(overrides: Partial<ReturnType<typeof useTransactionFilters.getState>> = {}) {
  useTransactionFilters.setState({
    search: '',
    type: 'all',
    accountId: null,
    categoryId: null,
    month: '2026-07',
    ...overrides,
  })
}

afterEach(() => setFilters())

describe('useFilteredTransactions', () => {
  it('keeps only transactions from the selected month', () => {
    setFilters()

    const { result } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.filtered.map((tx) => tx.id)).toEqual([
      'groceries',
      'coffee',
      'salary',
      'transfer',
    ])
  })

  it('searches descriptions and merchants without case sensitivity', () => {
    setFilters({ search: 'MERCADO' })
    const { result, rerender } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['groceries'])

    act(() => result.current.filters.setSearch('café'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['coffee'])
  })

  it('searches account, category, transfer destination, accents, and multiple terms', () => {
    setFilters({ search: 'super' })
    const { result, rerender } = renderHook(() =>
      useFilteredTransactions(transactions, accounts, categories),
    )

    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['groceries', 'coffee', 'old'])

    act(() => result.current.filters.setSearch('nu nomada'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['coffee'])

    act(() => result.current.filters.setSearch('viaje'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['transfer'])

    act(() => result.current.filters.setSearch('anterior'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['old'])
  })

  it.each([
    ['type', { type: 'income' as const }, ['salary']],
    ['account', { accountId: 'credit' }, ['coffee']],
    ['category', { categoryId: 'food' }, ['groceries', 'coffee']],
  ])('applies the %s filter', (_name, filter, expectedIds) => {
    setFilters(filter)

    const { result } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.filtered.map((tx) => tx.id)).toEqual(expectedIds)
  })

  it('intersects month, type, account, category, and search filters', () => {
    setFilters({
      search: 'nómada',
      type: 'expense',
      accountId: 'credit',
      categoryId: 'food',
    })

    const { result } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['coffee'])
  })

  it('includes transfers when filtering by either source or destination account', () => {
    setFilters({ accountId: 'savings' })
    const { result, rerender } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['transfer'])

    act(() => result.current.filters.setAccount('checking'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['groceries', 'salary', 'transfer'])

    act(() => {
      result.current.filters.setAccount('savings')
      result.current.filters.setType('transfer')
    })
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['transfer'])

    act(() => result.current.filters.setType('expense'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual([])
  })

  it('excludes transfers when combining account and category filters', () => {
    setFilters({ accountId: 'checking', categoryId: 'food' })
    const { result, rerender } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.filtered.map((tx) => tx.id)).toEqual(['groceries'])

    act(() => result.current.filters.setAccount('savings'))
    rerender()
    expect(result.current.filtered.map((tx) => tx.id)).toEqual([])
  })

  it('A1-5: keeps current month filter when search yields no active chips (1-char or stopword)', () => {
    setFilters({ month: '2026-07', search: 'a' })
    const { result } = renderHook(() => useFilteredTransactions(transactions))

    expect(result.current.activeChips).toHaveLength(0)
    expect(result.current.filtered.map((tx) => tx.id)).not.toContain('old')
    expect(result.current.filtered.map((tx) => tx.id)).toEqual([
      'groceries',
      'coffee',
      'salary',
      'transfer',
    ])
  })
})
