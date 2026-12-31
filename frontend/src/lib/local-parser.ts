import { today } from '@/lib/date'
import type {
  Account,
  Category,
  CategoryKind,
  Cents,
  ID,
  ISODate,
  Rule,
  Transaction,
} from '@/types'

export type CategoryMatchSource = 'rule' | 'history' | 'category-name' | 'dictionary'

export interface CaptureParserContext {
  accounts: readonly Account[]
  categories: readonly Category[]
  rules?: readonly Rule[]
  transactions?: readonly Transaction[]
  kind?: CategoryKind
  referenceDate?: ISODate
}

export interface ParsedCaptureResult {
  amountCents: Cents | null
  msiMonths: number | null
  date: ISODate | null
  dateMatched: boolean
  accountId: ID | null
  categoryId: ID | null
  categorySource: CategoryMatchSource | null
  description: string
  ambiguous: {
    amount: boolean
    account: boolean
    category: boolean
    date: boolean
  }
}

interface DictionaryEntry {
  categoryAliases: readonly string[]
  keywords: readonly string[]
}

const EXPENSE_DICTIONARY: readonly DictionaryEntry[] = [
  {
    categoryAliases: ['comida', 'alimentos', 'restaurantes', 'alimentos y bebidas'],
    keywords: [
      'taco',
      'tacos',
      'comida',
      'cena',
      'desayuno',
      'pizza',
      'sushi',
      'torta',
      'tortas',
      'cafe',
      'cafeteria',
      'restaurante',
      'antojo',
      'hamburguesa',
      'pan',
    ],
  },
  {
    categoryAliases: ['super', 'supermercado', 'despensa'],
    keywords: [
      'super',
      'supermercado',
      'chedraui',
      'mercado',
      'despensa',
      'fruta',
      'verdura',
      'walmart',
      'soriana',
      'costco',
      'heb',
      'la comer',
    ],
  },
  {
    categoryAliases: ['transporte', 'movilidad'],
    keywords: [
      'uber',
      'taxi',
      'metro',
      'gasolina',
      'camion',
      'estacionamiento',
      'didi',
      'casetas',
      'caseta',
      'metrobus',
    ],
  },
  {
    categoryAliases: ['casa', 'hogar', 'servicios', 'vivienda'],
    keywords: [
      'luz',
      'cfe',
      'internet',
      'agua',
      'gas',
      'renta',
      'ferreteria',
      'tele',
      'television',
      'mueble',
      'muebles',
    ],
  },
  {
    categoryAliases: ['suscripciones', 'suscripcion', 'streaming'],
    keywords: ['netflix', 'spotify', 'icloud', 'suscripcion', 'suscripciones', 'disney', 'youtube'],
  },
  {
    categoryAliases: ['salud', 'medico', 'medicina'],
    keywords: ['farmacia', 'doctor', 'dentista', 'medicina', 'consulta', 'salud', 'hospital'],
  },
  {
    categoryAliases: ['ocio', 'entretenimiento', 'salidas'],
    keywords: ['cine', 'boliche', 'concierto', 'bar', 'juego', 'ocio', 'salidas', 'teatro'],
  },
]

const INCOME_DICTIONARY: readonly DictionaryEntry[] = [
  {
    categoryAliases: ['nomina', 'salario', 'sueldo'],
    keywords: ['nomina', 'quincena', 'sueldo', 'salario'],
  },
  {
    categoryAliases: ['rendimiento', 'rendimientos', 'inversiones'],
    keywords: ['rendimiento', 'rendimientos', 'intereses', 'dividendo'],
  },
  {
    categoryAliases: ['venta', 'ventas'],
    keywords: ['venta', 'vendi'],
  },
  {
    categoryAliases: ['reembolso', 'reembolsos'],
    keywords: ['reembolso', 'devolucion'],
  },
]

const LEADING_VERBS_RE = /^\s*(?:gaste|pague|compre|recibi|cobre|ingrese|transferi|movi)\b/
const EDGE_STOPWORD_RE = /^(?:en|de|con|el|la|los|las|a|por|un|una|al|del|para)$/i
const MIN_MSI_MONTHS = 2
const MAX_MSI_MONTHS = 60

/** Normalize text to lowercase ASCII without diacritics for deterministic matching. */
export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function shiftISODate(iso: ISODate, deltaDays: number): ISODate {
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays))
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Parse an unsigned decimal string with an integer multiplier (1 or 1000) directly
 * into integer cents without floating-point arithmetic.
 */
export function parseAmountStringToCents(raw: string, multiplier: 1 | 1000 = 1): Cents | null {
  const cleaned = raw.replace(/,/g, '')
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null

  const [wholeStr = '0', fracStr = ''] = cleaned.split('.')
  if (multiplier === 1 && fracStr.length > 2) return null

  const shift = multiplier === 1000 ? 5 : 2
  const scale = multiplier === 1000 ? 100_000 : 100
  const wholeCents = Number(wholeStr) * scale
  if (!Number.isSafeInteger(wholeCents)) return null

  const keptFrac = fracStr.slice(0, shift).padEnd(shift, '0')
  const roundDigit = fracStr.length > shift ? Number(fracStr[shift]) : 0
  const fracCents = Number(keptFrac) + (roundDigit >= 5 ? 1 : 0)
  const total = wholeCents + fracCents

  if (!Number.isSafeInteger(total) || total <= 0) return null
  return total
}

interface TextMask {
  original: string
  normalized: string
}

function blankSpan(mask: TextMask, start: number, length: number): void {
  const spaces = ' '.repeat(length)
  mask.original = mask.original.slice(0, start) + spaces + mask.original.slice(start + length)
  mask.normalized = mask.normalized.slice(0, start) + spaces + mask.normalized.slice(start + length)
}

function isSavingsAccount(account: Account): boolean {
  return (
    account.type === 'debit' &&
    ((account.annualYieldBps ?? 0) > 0 ||
      (account.annualYieldTiers?.length ?? 0) > 0 ||
      normalizeText(account.name).includes('ahorro'))
  )
}

interface MatchSpan {
  index: number
  length: number
}

function extractMsi(mask: TextMask): number | null {
  const match = mask.normalized.match(
    /\b(?:a\s+)?(\d{1,2})\s*(?:msi|meses(?:\s+sin\s+intereses)?)\b/,
  )
  if (!match || match.index === undefined) return null
  const months = Number(match[1])
  if (!Number.isInteger(months) || months < MIN_MSI_MONTHS || months > MAX_MSI_MONTHS) {
    return null
  }
  blankSpan(mask, match.index, match[0].length)
  return months
}

function extractRelativeDate(
  mask: TextMask,
  referenceDate: ISODate,
): { date: ISODate | null; dateMatched: boolean; ambiguous: boolean } {
  const matches = Array.from(mask.normalized.matchAll(/\b(antier|anteayer|ayer|hoy)\b/g))
  if (matches.length === 0) return { date: null, dateMatched: false, ambiguous: false }

  const offsets = new Set<number>()
  for (const match of matches) {
    const token = match[1]
    if (token === 'antier' || token === 'anteayer') offsets.add(-2)
    else if (token === 'ayer') offsets.add(-1)
    else offsets.add(0)
  }

  for (const match of matches) {
    if (match.index !== undefined) blankSpan(mask, match.index, match[0].length)
  }

  if (offsets.size > 1) {
    return { date: null, dateMatched: false, ambiguous: true }
  }

  const [delta] = offsets
  return {
    date: shiftISODate(referenceDate, delta),
    dateMatched: true,
    ambiguous: false,
  }
}

function extractAccount(
  mask: TextMask,
  accounts: readonly Account[],
  hasMsi: boolean,
): { accountId: ID | null; ambiguous: boolean } {
  const active = accounts.filter((account) => account.isActive)
  if (active.length === 0) return { accountId: null, ambiguous: false }

  // 1. Explicit last4 with account context ("con 8830", "tarjeta 4021", "terminación 8830")
  const last4Match = mask.normalized.match(
    /\b(?:(?:con|en)\s+(?:la\s+)?(?:tarjeta|cuenta)?\s*|tarjeta\s+|termina(?:cion)?\s+(?:en\s+)?)(\d{4})\b/,
  )
  if (last4Match && last4Match.index !== undefined) {
    const digits = last4Match[1]
    const matches = active.filter((account) => account.last4 === digits)
    if (matches.length === 1) {
      blankSpan(mask, last4Match.index, last4Match[0].length)
      return { accountId: matches[0].id, ambiguous: false }
    }
    if (matches.length > 1) {
      blankSpan(mask, last4Match.index, last4Match[0].length)
      return { accountId: null, ambiguous: true }
    }
  }

  // 2. Account name or institution mention (prefer longest specific token)
  const tokenCandidates: Array<{ account: Account; token: string; span: MatchSpan }> = []
  for (const account of active) {
    const terms = [normalizeText(account.name).trim(), normalizeText(account.institution).trim()]
    const uniqueTerms = Array.from(new Set(terms.filter((term) => term.length >= 2)))
    for (const term of uniqueTerms) {
      const re = new RegExp(
        `(?:\\b(?:con|en|de)\\s+(?:la\\s+|el\\s+)?(?:tarjeta\\s+(?:de\\s+)?|cuenta\\s+(?:de\\s+)?)?)?\\b${escapeRegex(term)}\\b`,
      )
      const match = mask.normalized.match(re)
      if (match && match.index !== undefined) {
        tokenCandidates.push({
          account,
          token: term,
          span: { index: match.index, length: match[0].length },
        })
      }
    }
  }

  if (tokenCandidates.length > 0) {
    const maxLen = Math.max(...tokenCandidates.map((item) => item.token.length))
    const best = tokenCandidates.filter((item) => item.token.length === maxLen)
    const distinctIds = Array.from(new Set(best.map((item) => item.account.id)))
    blankSpan(mask, best[0].span.index, best[0].span.length)
    if (distinctIds.length === 1) {
      return { accountId: distinctIds[0], ambiguous: false }
    }
    return { accountId: null, ambiguous: true }
  }

  // 3. Generic account type phrases ("con crédito", "con débito", "con ahorro")
  const creditMatch = mask.normalized.match(
    /\b(?:(?:con|en)\s+)?(?:la\s+)?(?:tarjeta\s+de\s+)?(credito|tarjeta)\b/,
  )
  if (creditMatch && creditMatch.index !== undefined) {
    blankSpan(mask, creditMatch.index, creditMatch[0].length)
    const creditAccounts = active.filter((account) => account.type === 'credit')
    if (creditAccounts.length === 1) return { accountId: creditAccounts[0].id, ambiguous: false }
    return { accountId: null, ambiguous: creditAccounts.length > 1 }
  }

  const savingsMatch = mask.normalized.match(
    /\b(?:(?:con|en)\s+)?(?:la\s+)?(?:cuenta\s+de\s+)?ahorro\b/,
  )
  if (savingsMatch && savingsMatch.index !== undefined) {
    blankSpan(mask, savingsMatch.index, savingsMatch[0].length)
    const savingsAccounts = active.filter(isSavingsAccount)
    if (savingsAccounts.length === 1) return { accountId: savingsAccounts[0].id, ambiguous: false }
    return { accountId: null, ambiguous: savingsAccounts.length > 1 }
  }

  const debitMatch = mask.normalized.match(
    /\b(?:(?:con|en)\s+)?(?:la\s+)?(?:tarjeta\s+de\s+|cuenta\s+de\s+)?debito\b/,
  )
  if (debitMatch && debitMatch.index !== undefined) {
    blankSpan(mask, debitMatch.index, debitMatch[0].length)
    const debitAccounts = active.filter((account) => account.type === 'debit')
    if (debitAccounts.length === 1) return { accountId: debitAccounts[0].id, ambiguous: false }
    const operatingDebits = debitAccounts.filter((account) => !isSavingsAccount(account))
    if (operatingDebits.length === 1) return { accountId: operatingDebits[0].id, ambiguous: false }
    return { accountId: null, ambiguous: debitAccounts.length > 1 }
  }

  // 4. MSI implies a credit card account when unambiguous
  if (hasMsi) {
    const creditAccounts = active.filter((account) => account.type === 'credit')
    const trackedCredit = creditAccounts.filter((account) => account.balanceTrackingEnabled)
    const pool = trackedCredit.length > 0 ? trackedCredit : creditAccounts
    if (pool.length === 1) return { accountId: pool[0].id, ambiguous: false }
    return { accountId: null, ambiguous: pool.length > 1 }
  }

  return { accountId: null, ambiguous: false }
}

interface AmountCandidate {
  cents: Cents
  index: number
  length: number
  explicitCurrency: boolean
}

function extractAmount(mask: TextMask): { amountCents: Cents | null; ambiguous: boolean } {
  const candidates: AmountCandidate[] = []

  // Match numbers with optional currency prefix ($), thousands commas, optional decimals,
  // and optional multiplier (mil/k) or currency suffix (pesos/mxn).
  const re =
    /(?<![\p{L}\d])(-)?(\$)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*(mil|k)\b|\s*(pesos|mxn)\b)?(?![\p{L}\d])/giu

  for (const match of mask.normalized.matchAll(re)) {
    if (match.index === undefined) continue
    const [, negative, dollar, intPart, fracPart, multToken, currencySuffix] = match
    if (negative) continue

    const multiplier: 1 | 1000 = multToken ? 1000 : 1
    const rawNum = fracPart !== undefined ? `${intPart}.${fracPart}` : intPart
    const cents = parseAmountStringToCents(rawNum, multiplier)
    if (cents === null) continue

    candidates.push({
      cents,
      index: match.index,
      length: match[0].length,
      explicitCurrency: Boolean(dollar || multToken || currencySuffix),
    })
  }

  if (candidates.length === 0) return { amountCents: null, ambiguous: false }

  if (candidates.length === 1) {
    blankSpan(mask, candidates[0].index, candidates[0].length)
    return { amountCents: candidates[0].cents, ambiguous: false }
  }

  // If exactly one candidate is explicitly marked as currency/multiplier (e.g. "2 tacos $50"),
  // prefer that one without guessing between unmarked numbers.
  const explicit = candidates.filter((item) => item.explicitCurrency)
  if (explicit.length === 1) {
    blankSpan(mask, explicit[0].index, explicit[0].length)
    return { amountCents: explicit[0].cents, ambiguous: false }
  }

  return { amountCents: null, ambiguous: true }
}

function extractDescription(mask: TextMask): string {
  const verbMatch = mask.normalized.match(LEADING_VERBS_RE)
  if (verbMatch && verbMatch.index !== undefined) {
    blankSpan(mask, verbMatch.index, verbMatch[0].length)
  }

  const tokens = mask.original.trim().split(/\s+/).filter(Boolean)
  while (tokens.length > 0 && EDGE_STOPWORD_RE.test(tokens[0])) {
    tokens.shift()
  }
  while (tokens.length > 0 && EDGE_STOPWORD_RE.test(tokens[tokens.length - 1])) {
    tokens.pop()
  }

  const joined = tokens.join(' ').trim()
  if (!joined) return ''
  return joined.charAt(0).toUpperCase() + joined.slice(1)
}

/**
 * Evaluate active user rules ordered by priority ASC, then specificity (value length DESC),
 * then startsWith before contains. Returns null if no rule matches or if top rules conflict.
 */
export function evaluateRules(
  text: string,
  rules: readonly Rule[],
  categories: readonly Category[],
  kind: CategoryKind = 'expense',
): { categoryId: ID | null; rule: Rule | null; ambiguous: boolean } {
  const normalizedTarget = normalizeText(text).trim()
  if (!normalizedTarget) return { categoryId: null, rule: null, ambiguous: false }

  const validCategoryIds = new Set(
    categories.filter((category) => category.kind === kind).map((category) => category.id),
  )

  const matching = rules
    .filter((rule) => rule.isActive && validCategoryIds.has(rule.categoryId))
    .map((rule) => ({ rule, needle: normalizeText(rule.value).trim() }))
    .filter(({ rule, needle }) => {
      if (!needle) return false
      if (rule.operator === 'startsWith') return normalizedTarget.startsWith(needle)
      return normalizedTarget.includes(needle)
    })

  if (matching.length === 0) return { categoryId: null, rule: null, ambiguous: false }

  matching.sort((a, b) => {
    if (a.rule.priority !== b.rule.priority) return a.rule.priority - b.rule.priority
    if (a.needle.length !== b.needle.length) return b.needle.length - a.needle.length
    if (a.rule.operator !== b.rule.operator) return a.rule.operator === 'startsWith' ? -1 : 1
    return 0
  })

  const top = matching[0]
  const tiedDifferentCategory = matching.some(
    (candidate) =>
      candidate.rule.priority === top.rule.priority &&
      candidate.needle.length === top.needle.length &&
      candidate.rule.operator === top.rule.operator &&
      candidate.rule.categoryId !== top.rule.categoryId,
  )

  if (tiedDifferentCategory) {
    return { categoryId: null, rule: null, ambiguous: true }
  }

  return { categoryId: top.rule.categoryId, rule: top.rule, ambiguous: false }
}

function matchCategoryFromHistory(
  normalizedDesc: string,
  transactions: readonly Transaction[],
  validCategoryIds: ReadonlySet<ID>,
  kind: CategoryKind,
): { categoryId: ID | null; ambiguous: boolean } {
  if (normalizedDesc.length < 2) return { categoryId: null, ambiguous: false }

  const counts = new Map<ID, { count: number; latestDate: ISODate }>()

  for (const tx of transactions) {
    if (tx.type !== kind || !tx.categoryId || !validCategoryIds.has(tx.categoryId)) continue
    const candidates = [tx.merchant, tx.description]
      .filter((value): value is string => Boolean(value?.trim()))
      .map((value) => normalizeText(value).trim())

    const matched = candidates.some((candidate) => {
      if (candidate === normalizedDesc) return true
      if (candidate.length >= 3 && normalizedDesc.length >= 3) {
        return (
          new RegExp(`\\b${escapeRegex(normalizedDesc)}\\b`).test(candidate) ||
          new RegExp(`\\b${escapeRegex(candidate)}\\b`).test(normalizedDesc)
        )
      }
      return false
    })

    if (!matched) continue

    const entry = counts.get(tx.categoryId) ?? { count: 0, latestDate: '' }
    entry.count += 1
    if (tx.date > entry.latestDate) entry.latestDate = tx.date
    counts.set(tx.categoryId, entry)
  }

  if (counts.size === 0) return { categoryId: null, ambiguous: false }

  const ranked = Array.from(counts.entries()).sort((a, b) => b[1].count - a[1].count)
  if (ranked.length > 1 && ranked[0][1].count === ranked[1][1].count) {
    return { categoryId: null, ambiguous: true }
  }

  return { categoryId: ranked[0][0], ambiguous: false }
}

function matchCategoryByName(
  normalizedText: string,
  categories: readonly Category[],
): { categoryId: ID | null; ambiguous: boolean } {
  const matches = categories
    .map((category) => ({ category, name: normalizeText(category.name).trim() }))
    .filter(
      ({ name }) =>
        name.length >= 2 && new RegExp(`\\b${escapeRegex(name)}\\b`).test(normalizedText),
    )

  if (matches.length === 0) return { categoryId: null, ambiguous: false }
  const maxLen = Math.max(...matches.map((item) => item.name.length))
  const best = matches.filter((item) => item.name.length === maxLen)
  if (best.length === 1) return { categoryId: best[0].category.id, ambiguous: false }
  return { categoryId: null, ambiguous: true }
}

function matchCategoryFromDictionary(
  normalizedText: string,
  categories: readonly Category[],
  kind: CategoryKind,
): { categoryId: ID | null; ambiguous: boolean } {
  const dictionary = kind === 'income' ? INCOME_DICTIONARY : EXPENSE_DICTIONARY
  const matchedIds = new Set<ID>()

  for (const entry of dictionary) {
    const keywordHit = entry.keywords.some((keyword) =>
      new RegExp(`\\b${escapeRegex(keyword)}\\b`).test(normalizedText),
    )
    if (!keywordHit) continue

    const targetCategory = categories.find((category) => {
      const normalizedName = normalizeText(category.name).trim()
      return entry.categoryAliases.some(
        (alias) => normalizedName === alias || normalizedName.includes(alias),
      )
    })

    if (targetCategory) matchedIds.add(targetCategory.id)
  }

  if (matchedIds.size === 1) {
    const [onlyId] = matchedIds
    return { categoryId: onlyId, ambiguous: false }
  }
  return { categoryId: null, ambiguous: matchedIds.size > 1 }
}

function resolveCategory(
  description: string,
  fullText: string,
  context: CaptureParserContext,
): {
  categoryId: ID | null
  categorySource: CategoryMatchSource | null
  ambiguous: boolean
} {
  const kind = context.kind ?? 'expense'
  const scopedCategories = context.categories.filter((category) => category.kind === kind)
  if (scopedCategories.length === 0) {
    return { categoryId: null, categorySource: null, ambiguous: false }
  }

  const validCategoryIds = new Set(scopedCategories.map((category) => category.id))
  const normalizedDesc = normalizeText(description).trim()
  const normalizedFull = normalizeText(fullText).trim()
  const rules = context.rules ?? []

  // 1. Active user rules (priority + specificity)
  const descRuleMatch = normalizedDesc
    ? evaluateRules(normalizedDesc, rules, scopedCategories, kind)
    : { categoryId: null, rule: null, ambiguous: false }
  if (descRuleMatch.ambiguous) {
    return { categoryId: null, categorySource: null, ambiguous: true }
  }
  if (descRuleMatch.categoryId) {
    return { categoryId: descRuleMatch.categoryId, categorySource: 'rule', ambiguous: false }
  }

  const fullRuleMatch = evaluateRules(normalizedFull, rules, scopedCategories, kind)
  if (fullRuleMatch.ambiguous) {
    return { categoryId: null, categorySource: null, ambiguous: true }
  }
  if (fullRuleMatch.categoryId) {
    return { categoryId: fullRuleMatch.categoryId, categorySource: 'rule', ambiguous: false }
  }

  // 2. Historical transactions
  const historyMatch = matchCategoryFromHistory(
    normalizedDesc,
    context.transactions ?? [],
    validCategoryIds,
    kind,
  )
  if (historyMatch.ambiguous) {
    return { categoryId: null, categorySource: null, ambiguous: true }
  }
  if (historyMatch.categoryId) {
    return { categoryId: historyMatch.categoryId, categorySource: 'history', ambiguous: false }
  }

  // 3. Direct category name
  const nameMatch = matchCategoryByName(normalizedDesc || normalizedFull, scopedCategories)
  if (nameMatch.ambiguous) {
    return { categoryId: null, categorySource: null, ambiguous: true }
  }
  if (nameMatch.categoryId) {
    return {
      categoryId: nameMatch.categoryId,
      categorySource: 'category-name',
      ambiguous: false,
    }
  }

  // 4. Base Spanish dictionary mapped to user's real categories
  const dictMatch = matchCategoryFromDictionary(
    normalizedDesc || normalizedFull,
    scopedCategories,
    kind,
  )
  if (dictMatch.ambiguous) {
    return { categoryId: null, categorySource: null, ambiguous: true }
  }
  if (dictMatch.categoryId) {
    return { categoryId: dictMatch.categoryId, categorySource: 'dictionary', ambiguous: false }
  }

  return { categoryId: null, categorySource: null, ambiguous: false }
}

/**
 * Pure local parser for free-text transaction capture.
 * Resolves amount (integer cents), MSI (2..60), relative date, account, category,
 * and cleaned description strictly against user data. Ambiguous fields stay null.
 */
export function parseCaptureText(
  input: string,
  context: CaptureParserContext,
): ParsedCaptureResult {
  const trimmed = input.trim()
  if (!trimmed) {
    return {
      amountCents: null,
      msiMonths: null,
      date: null,
      dateMatched: false,
      accountId: null,
      categoryId: null,
      categorySource: null,
      description: '',
      ambiguous: { amount: false, account: false, category: false, date: false },
    }
  }

  const referenceDate = context.referenceDate ?? today()
  const mask: TextMask = {
    original: trimmed,
    normalized: normalizeText(trimmed),
  }

  const msiMonths = extractMsi(mask)
  const dateResult = extractRelativeDate(mask, referenceDate)
  const accountResult = extractAccount(mask, context.accounts, msiMonths !== null)
  const amountResult = extractAmount(mask)
  const description = extractDescription(mask)
  const categoryResult = resolveCategory(description, trimmed, context)

  return {
    amountCents: amountResult.amountCents,
    msiMonths,
    date: dateResult.date,
    dateMatched: dateResult.dateMatched,
    accountId: accountResult.accountId,
    categoryId: categoryResult.categoryId,
    categorySource: categoryResult.categorySource,
    description,
    ambiguous: {
      amount: amountResult.ambiguous,
      account: accountResult.ambiguous,
      category: categoryResult.ambiguous,
      date: dateResult.ambiguous,
    },
  }
}
