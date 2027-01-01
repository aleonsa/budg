import { evaluateRules } from '@/lib/local-parser'
import type { Category, CategoryKind, Rule, Transaction } from '@/types'

export function normalizeRuleText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
}

export type RuleMatchResult =
  | { status: 'match'; rule: Rule; category: Category; kind: CategoryKind }
  | { status: 'ambiguous'; kind: CategoryKind }
  | { status: 'none' }

/**
 * Evaluate active categorization rules using the exact same `evaluateRules` engine
 * as CaptureSheet (priority ASC, value length DESC, startsWith before contains,
 * ambiguity detection), checking expense rules first and income rules second.
 */
export function matchRuleForQuery(
  query: string,
  rules: readonly Rule[],
  categories: readonly Category[],
): RuleMatchResult {
  if (!query.trim()) return { status: 'none' }

  const categoryMap = new Map(categories.map((c) => [c.id, c]))

  for (const kind of ['expense', 'income'] as const) {
    const res = evaluateRules(query, rules, categories, kind)
    if (res.ambiguous) return { status: 'ambiguous', kind }
    if (res.rule && res.categoryId) {
      const category = categoryMap.get(res.categoryId)
      if (category) return { status: 'match', rule: res.rule, category, kind }
    }
  }

  return { status: 'none' }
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
