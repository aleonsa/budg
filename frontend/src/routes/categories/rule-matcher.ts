import type { Category, Rule, Transaction } from '@/types'

export function normalizeRuleText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
}

export interface RuleMatchResult {
  rule: Rule
  category: Category
}

/**
 * Evaluate active categorization rules against a user-entered purchase/merchant query.
 * Respects operator (`startsWith` vs `contains`), accent-insensitive, breaking ties by
 * rule priority (ascending) then longest matched pattern.
 */
export function matchRuleForQuery(
  query: string,
  rules: Rule[],
  categoryMap: Map<string, Category>,
): RuleMatchResult | null {
  const normalizedQuery = normalizeRuleText(query)
  if (!normalizedQuery) return null

  const active = [...rules]
    .filter((r) => r.isActive && categoryMap.has(r.categoryId))
    .sort((a, b) => {
      const lenDiff = b.value.trim().length - a.value.trim().length
      if (lenDiff !== 0) return lenDiff
      return a.priority - b.priority
    })

  for (const rule of active) {
    const needle = normalizeRuleText(rule.value)
    if (!needle) continue
    const matched =
      rule.operator === 'startsWith'
        ? normalizedQuery.startsWith(needle)
        : normalizedQuery.includes(needle)
    if (matched) {
      const category = categoryMap.get(rule.categoryId)
      if (category) return { rule, category }
    }
  }

  return null
}

export interface MerchantSuggestion {
  merchant: string
  count: number
  hasRule: boolean
}

export function getFrequentMerchantSuggestions(
  transactions: Pick<Transaction, 'merchant' | 'type'>[],
  rules: Rule[],
): MerchantSuggestion[] {
  const counts = new Map<string, number>()
  for (const t of transactions) {
    if (t.type === 'transfer' || !t.merchant?.trim()) continue
    const key = t.merchant.trim()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const activeRuleValues = rules
    .filter((r) => r.isActive)
    .map((r) => ({ operator: r.operator, needle: normalizeRuleText(r.value) }))
    .filter((r) => r.needle.length > 0)

  return Array.from(counts.entries())
    .map(([merchant, count]) => {
      const norm = normalizeRuleText(merchant)
      const hasRule = activeRuleValues.some((r) =>
        r.operator === 'startsWith' ? norm.startsWith(r.needle) : norm.includes(r.needle),
      )
      return { merchant, count, hasRule }
    })
    .filter((item) => !item.hasRule)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
}
