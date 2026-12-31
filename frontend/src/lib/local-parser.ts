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
    msi: boolean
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

const KNOWN_ISSUERS = [
  'bbva',
  'banamex',
  'citibanamex',
  'santander',
  'hsbc',
  'banorte',
  'scotiabank',
  'amex',
  'american express',
  'inbursa',
  'nu',
  'hey banco',
  'mercado pago',
  'mercadopago',
  'plata',
  'rappi',
  'stori',
  'uala',
  'azteca',
  'bancoppel',
  'afirme',
  'banregio',
  'banbajio',
] as const

const UNIT_WORDS = new Set([
  'litro',
  'litros',
  'lt',
  'lts',
  'kg',
  'kilo',
  'kilos',
  'gramo',
  'gramos',
  'gr',
  'ml',
  'cm',
  'km',
  'metro',
  'metros',
  'pieza',
  'piezas',
  'pza',
  'pzas',
  'unidad',
  'unidades',
  'hora',
  'horas',
  'hr',
  'hrs',
  'minuto',
  'minutos',
  'min',
  'dia',
  'dias',
  'semana',
  'semanas',
  'mes',
  'meses',
  'ano',
  'anos',
])

const FOREIGN_CURRENCY_WORDS = new Set([
  'dolar',
  'dolares',
  'usd',
  'euro',
  'euros',
  'eur',
  'libra',
  'libras',
  'gbp',
])

const MILLION_WORDS = new Set(['millon', 'millones'])

const SPANISH_HUNDRED_WORDS =
  '(?:cien|ciento|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos)'

const LEADING_VERBS_RE = /^\s*(?:gaste|pague|compre|recibi|cobre|ingrese|transferi|movi)\b/
const EDGE_STOPWORD_RE = /^(?:en|de|con|el|la|los|las|a|por|un|una|al|del|para|desde)$/i
const MIN_MSI_MONTHS = 2
const MAX_MSI_MONTHS = 60
/** Matches keypad's 8-integer-digit limit ($99,999,999.99). */
export const MAX_CAPTURE_AMOUNT_CENTS: Cents = 9_999_999_999

/** Normalize text to lowercase ASCII without diacritics for deterministic matching. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

/**
 * Normalize an NFC string to lowercase ASCII while keeping exact 1:1 UTF-16 index
 * alignment with the NFC original so span blanking never shifts characters.
 */
function toAlignedNormalized(nfc: string): string {
  let out = ''
  for (let i = 0; i < nfc.length; i++) {
    const ch = nfc[i]
    const stripped = ch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
    out += stripped.length > 0 ? stripped[0] : ch.toLowerCase()
  }
  return out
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
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(raw)) return null
  const cleaned = raw.replace(/,/g, '')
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

  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_CAPTURE_AMOUNT_CENTS) return null
  return total
}

interface TextMask {
  original: string
  normalized: string
}

function blankSpan(mask: TextMask, start: number, length: number): void {
  if (length <= 0 || start < 0) return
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

interface Span {
  start: number
  end: number
}

function spansOverlap(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end
}

function extractMsi(mask: TextMask): { msiMonths: number | null; ambiguous: boolean } {
  // 1. Conflicting disjunctive terms like "a 3 o 6 msi" or "3/6 meses sin intereses"
  const multiTermRe =
    /\b(?:a\s+)?\d{1,2}\s*(?:o|y|\/|-)\s*\d{1,2}\s*(?:msi|meses\s+sin\s+intereses)\b/g
  const multiMatches = Array.from(mask.normalized.matchAll(multiTermRe))
  if (multiMatches.length > 0) {
    for (const m of multiMatches) {
      if (m.index !== undefined) blankSpan(mask, m.index, m[0].length)
    }
    return { msiMonths: null, ambiguous: true }
  }

  // 2. Malformed decimal before MSI like "2.12 msi"
  const decimalMsiRe = /(?<![\p{L}\d])\d+[.,]\d+\s*(?:msi|meses\s+sin\s+intereses)\b/gu
  const decimalMsiMatches = Array.from(mask.normalized.matchAll(decimalMsiRe))
  if (decimalMsiMatches.length > 0) {
    for (const m of decimalMsiMatches) {
      if (m.index !== undefined) blankSpan(mask, m.index, m[0].length)
    }
    return { msiMonths: null, ambiguous: true }
  }

  // 3. Valid MSI patterns ONLY:
  //    - "[a] N msi"
  //    - "[a] N meses sin intereses"
  //    - "a N meses" (ONLY when NOT part of a range like "6 a 12 meses")
  const validMsiRe =
    /(?<![\p{L}\d.,])(?:(?:a\s+)?(\d{1,2})\s*(?:msi|meses\s+sin\s+intereses)|a\s+(\d{1,2})\s*meses)\b/gu
  const found: Array<{ months: number; start: number; length: number; outOfRange: boolean }> = []

  for (const match of mask.normalized.matchAll(validMsiRe)) {
    if (match.index === undefined) continue
    const explicitMsiDigits = match[1]
    const aMesesDigits = match[2]

    const digits = explicitMsiDigits ?? aMesesDigits
    const months = Number(digits)

    // Exclude ascending duration ranges such as "6 a 12 meses" or "0 a 6 meses"
    if (aMesesDigits !== undefined) {
      const before = mask.normalized.slice(0, match.index)
      const rangeStart = before.match(/(?:^|\s)(\d+)\s*$/)
      if (rangeStart && Number(rangeStart[1]) < months) continue
    }

    const outOfRange =
      !Number.isInteger(months) || months < MIN_MSI_MONTHS || months > MAX_MSI_MONTHS
    found.push({ months, start: match.index, length: match[0].length, outOfRange })
  }

  if (found.length === 0) return { msiMonths: null, ambiguous: false }

  for (const item of found) {
    blankSpan(mask, item.start, item.length)
  }

  if (found.length > 1 || found[0].outOfRange) {
    return { msiMonths: null, ambiguous: true }
  }

  return { msiMonths: found[0].months, ambiguous: false }
}

function extractRelativeDate(
  mask: TextMask,
  referenceDate: ISODate,
): { date: ISODate | null; dateMatched: boolean; ambiguous: boolean } {
  const offsets = new Set<number>()
  let unsupported = false

  // 1. "antes de ayer" MUST be matched before "ayer"
  for (const match of mask.normalized.matchAll(/\bantes\s+de\s+ayer\b/g)) {
    if (match.index !== undefined) {
      offsets.add(-2)
      blankSpan(mask, match.index, match[0].length)
    }
  }

  // 2. Supported relative date keywords
  for (const match of mask.normalized.matchAll(/\b(antier|anteayer|ayer|hoy)\b/g)) {
    if (match.index === undefined) continue
    const token = match[1]
    if (token === 'antier' || token === 'anteayer') offsets.add(-2)
    else if (token === 'ayer') offsets.add(-1)
    else offsets.add(0)
    blankSpan(mask, match.index, match[0].length)
  }

  // 3. Unsupported date expressions (flag ambiguous.date and blank so their numbers aren't money)
  const unsupportedPatterns = [
    /\bhace\s+\d+\s*(?:dias?|semanas?|mes(?:es)?|anos?)\b/g,
    /\bel\s+(?:[12]\d|3[01]|0?[1-9])\b(?:\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre))?/g,
    /\b(?:el\s+)?(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/g,
    /\banoche\b/g,
    /(?<![\p{L}\d])\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?(?![\p{L}\d])/gu,
  ]

  for (const re of unsupportedPatterns) {
    for (const match of mask.normalized.matchAll(re)) {
      if (match.index !== undefined) {
        unsupported = true
        blankSpan(mask, match.index, match[0].length)
      }
    }
  }

  if (unsupported || offsets.size > 1) {
    return { date: null, dateMatched: false, ambiguous: true }
  }

  if (offsets.size === 0) {
    return { date: null, dateMatched: false, ambiguous: false }
  }

  const [delta] = offsets
  return {
    date: shiftISODate(referenceDate, delta),
    dateMatched: true,
    ambiguous: false,
  }
}

interface AccountConstraint {
  accountIds: Set<ID>
  span: Span
  isGenericDebit?: boolean
}

function extractAccount(
  mask: TextMask,
  accounts: readonly Account[],
  categories: readonly Category[],
  hasMsi: boolean,
): { accountId: ID | null; ambiguous: boolean } {
  const active = accounts.filter((account) => account.isActive)
  const categoryNames = new Set(categories.map((c) => normalizeText(c.name).trim()))
  const constraints: AccountConstraint[] = []
  const consumedSpans: Span[] = []

  const addConstraint = (
    accountIds: Set<ID>,
    start: number,
    length: number,
    isGenericDebit = false,
  ) => {
    const span = { start, end: start + length }
    constraints.push({ accountIds, span, isGenericDebit })
    consumedSpans.push(span)
  }

  // Record negated phrases ("sin tarjeta", "sin crédito") so generic rules ignore them
  const negatedSpans: Span[] = []
  for (const m of mask.normalized.matchAll(
    /\bsin\s+(?:la\s+)?(?:tarjeta|credito|debito|cuenta)\b/g,
  )) {
    if (m.index !== undefined) negatedSpans.push({ start: m.index, end: m.index + m[0].length })
  }
  const isNegated = (span: Span) => negatedSpans.some((neg) => spansOverlap(neg, span))

  // 1. Explicit last4 with account context ("con 8830", "tarjeta 4021", "terminación 8830")
  const last4Re =
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:tarjeta|cuenta)?\s*|tarjeta\s+|termina(?:cion)?\s+(?:en\s+)?)(\d{4})\b/g
  for (const match of mask.normalized.matchAll(last4Re)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isNegated(span)) continue
    const digits = match[1]
    const ids = new Set(active.filter((a) => a.last4 === digits).map((a) => a.id))
    addConstraint(ids, match.index, match[0].length)
  }

  // 2. Explicit account name or institution mentions (collect ALL non-overlapping mentions)
  interface NamedHit {
    ids: Set<ID>
    start: number
    length: number
    termLength: number
  }
  const namedHits: NamedHit[] = []

  // Group active accounts by normalized name and normalized institution
  const termToIds = new Map<string, { ids: Set<ID>; requiresPreposition: boolean }>()
  for (const account of active) {
    const normName = normalizeText(account.name).trim()
    const normInst = normalizeText(account.institution).trim()

    if (normName.length >= 2) {
      const entry = termToIds.get(normName) ?? {
        ids: new Set<ID>(),
        requiresPreposition: categoryNames.has(normName) || !normName.includes(' '),
      }
      entry.ids.add(account.id)
      // Require preposition if name collides with a category name (e.g. account "Comida")
      if (categoryNames.has(normName)) entry.requiresPreposition = true
      termToIds.set(normName, entry)
    }
    if (normInst.length >= 2 && normInst !== 'banco') {
      const entry = termToIds.get(normInst) ?? {
        ids: new Set<ID>(),
        requiresPreposition: categoryNames.has(normInst),
      }
      entry.ids.add(account.id)
      if (categoryNames.has(normInst)) entry.requiresPreposition = true
      termToIds.set(normInst, entry)
    }
  }

  // Include unknown Mexican issuers so "con santander" produces an empty constraint -> ambiguous
  for (const issuer of KNOWN_ISSUERS) {
    if (!termToIds.has(issuer)) {
      termToIds.set(issuer, { ids: new Set<ID>(), requiresPreposition: true })
    }
  }

  const sortedTerms = Array.from(termToIds.entries()).sort((a, b) => b[0].length - a[0].length)
  for (const [term, { ids, requiresPreposition }] of sortedTerms) {
    const prepPart = requiresPreposition
      ? `(?:\\b(?:con|en|desde|por)\\s+(?:la\\s+|el\\s+)?(?:(?:tarjeta|cuenta)\\s+(?:de\\s+)?(?:credito|debito|ahorro)\\s+|(?:credito|debito|ahorro)\\s+|(?:tarjeta|cuenta)\\s+)?|\\b(?:tarjeta|cuenta)\\s+(?:de\\s+)?(?:credito|debito|ahorro)?\\s*)`
      : `(?:\\b(?:con|en|desde)\\s+(?:la\\s+|el\\s+)?(?:(?:tarjeta|cuenta)\\s+(?:de\\s+)?)?)?`

    const re = new RegExp(`${prepPart}\\b${escapeRegex(term)}\\b`, 'g')
    for (const match of mask.normalized.matchAll(re)) {
      if (match.index === undefined) continue
      const span = { start: match.index, end: match.index + match[0].length }
      if (isNegated(span)) continue
      if (consumedSpans.some((s) => spansOverlap(s, span))) continue
      if (
        namedHits.some((hit) =>
          spansOverlap({ start: hit.start, end: hit.start + hit.length }, span),
        )
      ) {
        continue
      }
      // If the match also includes an explicit type word like "con crédito bbva", also check type
      const matchedText = match[0]
      let scopedIds = new Set(ids)
      if (/\bcredito\b/.test(matchedText)) {
        scopedIds = new Set(
          Array.from(scopedIds).filter((id) => active.find((a) => a.id === id)?.type === 'credit'),
        )
      } else if (/\bdebito\b/.test(matchedText)) {
        scopedIds = new Set(
          Array.from(scopedIds).filter((id) => active.find((a) => a.id === id)?.type === 'debit'),
        )
      } else if (/\bahorro\b/.test(matchedText)) {
        scopedIds = new Set(
          Array.from(scopedIds).filter((id) => {
            const acc = active.find((a) => a.id === id)
            return acc ? isSavingsAccount(acc) : false
          }),
        )
      }
      namedHits.push({
        ids: scopedIds,
        start: match.index,
        length: match[0].length,
        termLength: term.length,
      })
    }
  }

  for (const hit of namedHits) {
    addConstraint(hit.ids, hit.start, hit.length)
  }

  // 3. Generic account type phrases (ALWAYS check debit BEFORE credit/tarjeta; require con/en/desde or "tarjeta de ...")
  const debitRe =
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:(?:tarjeta|cuenta)\s+de\s+)?debito|(?:tarjeta|cuenta)\s+de\s+debito)\b/g
  for (const match of mask.normalized.matchAll(debitRe)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isNegated(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
    const debitIds = new Set(active.filter((a) => a.type === 'debit').map((a) => a.id))
    addConstraint(debitIds, match.index, match[0].length, true)
  }

  const savingsRe =
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:cuenta\s+de\s+)?ahorro|cuenta\s+de\s+ahorro)\b/g
  for (const match of mask.normalized.matchAll(savingsRe)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isNegated(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
    const savingsIds = new Set(active.filter(isSavingsAccount).map((a) => a.id))
    addConstraint(savingsIds, match.index, match[0].length)
  }

  // Credit / generic "con tarjeta" (never match bare "tarjeta de regalo", "tarjeta metro", or bare "credito infonavit")
  const creditRe =
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:tarjeta\s+de\s+)?credito|tarjeta\s+de\s+credito|(?:con|en|desde)\s+(?:la\s+)?tarjeta(?!\s+de\s+(?:debito|regalo|metro|transporte)|\s+metro)\b)\b/g
  for (const match of mask.normalized.matchAll(creditRe)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isNegated(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
    const creditIds = new Set(active.filter((a) => a.type === 'credit').map((a) => a.id))
    addConstraint(creditIds, match.index, match[0].length)
  }

  // Also catch conjunctions like "con débito y crédito" where the second type follows "y"/"o"
  const conjTypeRe = /\b(?:y|o)\s+(?:la\s+)?(?:tarjeta\s+de\s+)?(credito|debito|ahorro)\b/g
  for (const match of mask.normalized.matchAll(conjTypeRe)) {
    if (match.index === undefined || constraints.length === 0) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (consumedSpans.some((s) => spansOverlap(s, span))) continue
    const kind = match[1]
    const ids = new Set(
      active
        .filter((a) =>
          kind === 'credito'
            ? a.type === 'credit'
            : kind === 'ahorro'
              ? isSavingsAccount(a)
              : a.type === 'debit',
        )
        .map((a) => a.id),
    )
    addConstraint(ids, match.index, match[0].length, kind === 'debito')
  }

  // Blank all consumed account spans from the text mask
  for (const c of constraints) {
    blankSpan(mask, c.span.start, c.span.end - c.span.start)
  }

  // 4. MSI requires an active credit card with balanceTrackingEnabled
  if (hasMsi) {
    const trackedCreditIds = new Set(
      active.filter((a) => a.type === 'credit' && a.balanceTrackingEnabled).map((a) => a.id),
    )
    constraints.push({ accountIds: trackedCreditIds, span: { start: 0, end: 0 } })
  }

  if (constraints.length === 0) return { accountId: null, ambiguous: false }

  // Intersect all constraints
  let intersection = new Set(constraints[0].accountIds)
  for (let i = 1; i < constraints.length; i++) {
    const next = constraints[i].accountIds
    intersection = new Set(Array.from(intersection).filter((id) => next.has(id)))
  }

  if (intersection.size === 0) return { accountId: null, ambiguous: true }
  if (intersection.size === 1) {
    const [onlyId] = intersection
    return { accountId: onlyId, ambiguous: false }
  }

  // If the only constraint was generic "debito", prefer the single non-savings debit account
  const allGenericDebit = constraints.every((c) => c.isGenericDebit)
  if (allGenericDebit) {
    const operating = active.filter((a) => intersection.has(a.id) && !isSavingsAccount(a))
    if (operating.length === 1) return { accountId: operating[0].id, ambiguous: false }
  }

  return { accountId: null, ambiguous: true }
}

interface AmountCandidate {
  cents: Cents
  start: number
  end: number
  explicitCurrency: boolean
}

function findProductNumberSpans(normalized: string): Span[] {
  const spans: Span[] = []
  const patterns = [
    /\b(?:iphone|ipad|playstation|ps|windows|ruta)\s+\d+\b/g,
    /\b7\s*-?\s*eleven\b/g,
  ]
  for (const re of patterns) {
    for (const m of normalized.matchAll(re)) {
      if (m.index !== undefined) spans.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  return spans
}

function extractAmount(
  mask: TextMask,
  accounts: readonly Account[],
): { amountCents: Cents | null; ambiguous: boolean } {
  const norm = mask.normalized

  // 1. Reject compound "mil" patterns ("2 mil 500", "2 mil quinientos", "mil 500")
  const compoundMilPatterns = [
    new RegExp(`\\b\\d+(?:[.,]\\d+)?\\s*(?:mil|k)\\s+(?:\\d+|${SPANISH_HUNDRED_WORDS})\\b`, 'g'),
    /(?<!\d)\bmil\s+\d+\b/g,
  ]
  for (const re of compoundMilPatterns) {
    if (re.test(norm)) {
      return { amountCents: null, ambiguous: true }
    }
  }

  // 2. Reject spaced thousands after '$' like "$1 250"
  if (/\$\s*\d{1,3}\s+\d{3}\b/.test(norm)) {
    return { amountCents: null, ambiguous: true }
  }

  const activeLast4s = new Set(accounts.filter((a) => a.isActive).map((a) => a.last4))
  const productSpans = findProductNumberSpans(norm)

  // Tokenize non-whitespace chunks with their start/end indices
  const tokens: Array<{ raw: string; start: number; end: number }> = []
  for (const m of norm.matchAll(/\S+/g)) {
    if (m.index !== undefined) {
      tokens.push({ raw: m[0], start: m.index, end: m.index + m[0].length })
    }
  }

  const candidates: AmountCandidate[] = []
  let sawInvalidOrExcluded = false
  let sawProductNumber = false

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const prev = i > 0 ? tokens[i - 1] : null
    const next = i + 1 < tokens.length ? tokens[i + 1] : null

    if (!/\d/.test(token.raw)) continue

    // Check product/merchant numbers ("iphone 15", "7 eleven", "ruta 100")
    if (productSpans.some((span) => spansOverlap(span, { start: token.start, end: token.end }))) {
      sawProductNumber = true
      continue
    }

    // Check separated leading sign or dollar sign ("- 250", "$ 250")
    const prevIsSign = prev !== null && /^[-−–]$/.test(prev.raw)
    const prevIsDollar = prev !== null && prev.raw === '$'

    let spanStart = prevIsDollar ? prev.start : token.start
    let spanEnd = token.end

    // Strip wrapping parentheses "(250)" and trailing sentence punctuation "250." (only when dot is trailing)
    let core = token.raw
    if (core.startsWith('(') && core.endsWith(')')) {
      core = core.slice(1, -1)
    }
    if (/[.,;:!?]$/.test(core) && !/^\d+[.,]$/.test(core)) {
      core = core.slice(0, -1)
    } else if (/^\d+\.$/.test(core)) {
      // e.g. "250." — strip trailing dot only from core, keep it in span so description has no stray "."
      core = core.slice(0, -1)
    }

    // Reject negative numbers ("-250", "−250", "–250", "- 250")
    if (prevIsSign || /^[-−–]/.test(core)) {
      sawInvalidOrExcluded = true
      continue
    }

    // Reject percentages ("50%", "$20%")
    if (core.includes('%') || next?.raw === '%') {
      sawInvalidOrExcluded = true
      continue
    }

    // Extract optional attached '$'
    let explicitCurrency = prevIsDollar
    if (core.startsWith('$')) {
      explicitCurrency = true
      core = core.slice(1)
    }

    // Check attached or following multiplier / currency / unit / million words
    let multiplier: 1 | 1000 = 1
    let attachedK = false
    if (/k$/i.test(core) && core.length > 1) {
      attachedK = true
      multiplier = 1000
      core = core.slice(0, -1)
    }

    const nextClean = next ? next.raw.replace(/[.,;:!?)]+$/, '') : ''

    if (
      nextClean &&
      (MILLION_WORDS.has(nextClean) ||
        FOREIGN_CURRENCY_WORDS.has(nextClean) ||
        UNIT_WORDS.has(nextClean))
    ) {
      sawInvalidOrExcluded = true
      continue
    }

    if (!attachedK && (nextClean === 'mil' || nextClean === 'k')) {
      multiplier = 1000
      spanEnd = next!.end
    } else if (nextClean === 'pesos' || nextClean === 'mxn') {
      explicitCurrency = true
      spanEnd = next!.end
    }

    // Exclude standalone active account last4 (e.g. "gasolina 8830")
    if (!explicitCurrency && multiplier === 1 && /^\d{4}$/.test(core) && activeLast4s.has(core)) {
      sawInvalidOrExcluded = true
      continue
    }

    // Validate ENTIRE numeric core — never extract a slice!
    const cents = parseAmountStringToCents(core, multiplier)
    if (cents === null) {
      sawInvalidOrExcluded = true
      continue
    }

    candidates.push({ cents, start: spanStart, end: spanEnd, explicitCurrency })
  }

  if (candidates.length === 0) {
    return { amountCents: null, ambiguous: sawInvalidOrExcluded || sawProductNumber }
  }

  if (candidates.length === 1) {
    const only = candidates[0]
    if ((sawInvalidOrExcluded || sawProductNumber) && !only.explicitCurrency) {
      return { amountCents: null, ambiguous: true }
    }
    blankSpan(mask, only.start, only.end - only.start)
    return { amountCents: only.cents, ambiguous: false }
  }

  // Multiple candidates: only explicit currency ($, pesos, mxn) disambiguates — NEVER mil/k
  const explicit = candidates.filter((item) => item.explicitCurrency)
  if (explicit.length === 1) {
    blankSpan(mask, explicit[0].start, explicit[0].end - explicit[0].start)
    return { amountCents: explicit[0].cents, ambiguous: false }
  }

  return { amountCents: null, ambiguous: true }
}

function extractDescription(mask: TextMask): string {
  const verbMatch = mask.normalized.match(LEADING_VERBS_RE)
  if (verbMatch && verbMatch.index !== undefined) {
    blankSpan(mask, verbMatch.index, verbMatch[0].length)
  }

  const tokens = mask.original
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[([.,;:-]+|[)\],;:-]+$/g, ''))
    .filter(Boolean)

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
  context: CaptureParserContext,
): {
  categoryId: ID | null
  categorySource: CategoryMatchSource | null
  ambiguous: boolean
} {
  const kind = context.kind ?? 'expense'
  const scopedCategories = context.categories.filter((category) => category.kind === kind)
  const normalizedDesc = normalizeText(description).trim()
  if (scopedCategories.length === 0 || !normalizedDesc) {
    return { categoryId: null, categorySource: null, ambiguous: false }
  }

  const validCategoryIds = new Set(scopedCategories.map((category) => category.id))
  const rules = context.rules ?? []

  // 1. Active user rules evaluated strictly against cleaned text (no amount/account/date)
  const descRuleMatch = evaluateRules(normalizedDesc, rules, scopedCategories, kind)
  if (descRuleMatch.ambiguous) {
    return { categoryId: null, categorySource: null, ambiguous: true }
  }
  if (descRuleMatch.categoryId) {
    return { categoryId: descRuleMatch.categoryId, categorySource: 'rule', ambiguous: false }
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
  const nameMatch = matchCategoryByName(normalizedDesc, scopedCategories)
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
  const dictMatch = matchCategoryFromDictionary(normalizedDesc, scopedCategories, kind)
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
  const nfc = input.trim().normalize('NFC')
  if (!nfc) {
    return {
      amountCents: null,
      msiMonths: null,
      date: null,
      dateMatched: false,
      accountId: null,
      categoryId: null,
      categorySource: null,
      description: '',
      ambiguous: { amount: false, account: false, category: false, date: false, msi: false },
    }
  }

  const referenceDate = context.referenceDate ?? today()
  const mask: TextMask = {
    original: nfc,
    normalized: toAlignedNormalized(nfc),
  }

  const msiResult = extractMsi(mask)
  const dateResult = extractRelativeDate(mask, referenceDate)
  const accountResult = extractAccount(
    mask,
    context.accounts,
    context.categories,
    msiResult.msiMonths !== null,
  )
  const amountResult = extractAmount(mask, context.accounts)
  const description = extractDescription(mask)
  const categoryResult = resolveCategory(description, context)

  return {
    amountCents: amountResult.amountCents,
    msiMonths: msiResult.msiMonths,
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
      msi: msiResult.ambiguous,
    },
  }
}
