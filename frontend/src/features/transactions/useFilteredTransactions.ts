import { useMemo } from 'react'
import { parseSearchQuery, type ParsedSearchQuery, type SearchFilterChip } from '@/lib/local-parser'
import type { Account, Category, ISODate, Transaction } from '@/types'
import { useTransactionFilters } from '@/stores/transactionFilters'

const EMPTY_SET: ReadonlySet<string> = new Set()

export interface UseFilteredTransactionsOptions {
  disabledChipKeys?: ReadonlySet<string>
  referenceDate?: ISODate
}

/**
 * Filters transactions by natural-language search (via `parseSearchQuery`) and
 * explicit store filters (type, account, category, month).
 */
export function useFilteredTransactions(
  transactions: Transaction[],
  accounts: Account[] = [],
  categories: Category[] = [],
  options: UseFilteredTransactionsOptions = {},
) {
  const filters = useTransactionFilters()
  const disabledChipKeys = options.disabledChipKeys ?? EMPTY_SET
  const referenceDate = options.referenceDate

  const parsedQuery: ParsedSearchQuery = useMemo(
    () =>
      parseSearchQuery(filters.search, {
        accounts,
        categories,
        transactions,
        referenceDate,
      }),
    [filters.search, accounts, categories, transactions, referenceDate],
  )

  const activeChips: SearchFilterChip[] = useMemo(
    () => parsedQuery.chips.filter((chip) => !disabledChipKeys.has(chip.key)),
    [parsedQuery.chips, disabledChipKeys],
  )

  const filtered = useMemo(() => {
    const accountsById = new Map(accounts.map((account) => [account.id, account]))
    const categoriesById = new Map(categories.map((category) => [category.id, category]))
    const hasActiveSearch = Boolean(filters.search.trim()) && activeChips.length > 0

    return transactions.filter((tx) => {
      // Text search is global only when at least one search chip is active;
      // single letters, stopwords, or dismissed chips keep the current month filter.
      if (!hasActiveSearch && !tx.date.startsWith(filters.month)) return false

      // Explicit type filter
      if (filters.type !== 'all' && tx.type !== filters.type) return false

      // Explicit account filter (transfers belong to both source and destination accounts)
      if (
        filters.accountId &&
        tx.accountId !== filters.accountId &&
        !(tx.type === 'transfer' && tx.transferToAccountId === filters.accountId)
      ) {
        return false
      }

      // Explicit category filter
      if (filters.categoryId && tx.categoryId !== filters.categoryId) return false

      // Parsed natural-language search chips
      if (hasActiveSearch) {
        const predCtx = { accountsById, categoriesById }
        if (!activeChips.every((chip) => chip.predicate(tx, predCtx))) return false
      }

      return true
    })
  }, [
    transactions,
    filters.month,
    filters.type,
    filters.accountId,
    filters.categoryId,
    filters.search,
    accounts,
    categories,
    activeChips,
  ])

  return { filtered, filters, parsedQuery, activeChips }
}
