import { today } from '@/lib/date'
import { formatMoney, formatMoneyWhole } from '@/lib/format'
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

const AMBIGUOUS_MERCHANT_ISSUERS = new Set(['plata', 'rappi'])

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
  'g',
  'mg',
  'ml',
  'cm',
  'mm',
  'km',
  'metros',
  'mt',
  'mts',
  'oz',
  'lb',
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
  'ano',
  'anos',
])

const ATTACHED_UNIT_RE =
  /^\d+(?:[.,]\d+)?(?:ml|l|lt|lts|g|gr|kg|mg|cm|mm|km|mts|mt|oz|lb|pza|pzas|hrs|hr|min)$/i

const FOREIGN_CURRENCY_WORDS = new Set([
  'dolar',
  'dolares',
  'dlls',
  'dls',
  'dl',
  'usd',
  'us$',
  'ar$',
  'ars',
  'cad',
  'cop',
  'clp',
  'euro',
  'euros',
  'eur',
  'libra',
  'libras',
  'gbp',
  'yen',
  'yenes',
  'jpy',
])

const FOREIGN_CURRENCY_TOKEN_RE =
  /^(?:(?:us|usd|ar|ars|cad|eur|gbp|cop|clp)\$\d|(?:usd|eur|cad|gbp|ars|dlls|dls)\d|[€£]\d)|(?:\d(?:usd|eur|cad|gbp|ars|dlls|dls|[€£]))$/i

const MILLION_WORDS = new Set(['millon', 'millones', 'm', 'mdp', 'mm'])
const ATTACHED_MILLION_RE = /^\d+(?:[.,]\d+)?(?:m|mdp|mm)$/i

const SPANISH_MSI_WORDS: Readonly<Record<string, number>> = {
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciocho: 18,
  veinte: 20,
  veinticuatro: 24,
  treinta: 30,
  'treinta y seis': 36,
  'cuarenta y ocho': 48,
  sesenta: 60,
}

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

function findFixedMerchantSpans(normalized: string): Span[] {
  const spans: Span[] = []
  for (const m of normalized.matchAll(/\b7\s*(?:-\s*11|-?\s*eleven)\b/g)) {
    if (m.index !== undefined) spans.push({ start: m.index, end: m.index + m[0].length })
  }
  return spans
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

  // 3. Valid MSI patterns (digits or Spanish number words):
  //    - "[a] N msi" / "[a] doce msi"
  //    - "[a] N meses sin intereses" / "[a] seis meses sin intereses"
  //    - "a N meses" (ONLY when NOT part of a range like "6 a 12 meses")
  const wordAlternation = Object.keys(SPANISH_MSI_WORDS)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|')
  const validMsiRe = new RegExp(
    `(?<![\\p{L}\\d.,])(?:(?:a\\s+)?(?:(\\d{1,2})|(${wordAlternation}))\\s*(?:msi|meses\\s+sin\\s+intereses)|a\\s+(?:(\\d{1,2})|(${wordAlternation}))\\s*meses)\\b`,
    'gu',
  )
  const found: Array<{ months: number; start: number; length: number; outOfRange: boolean }> = []

  for (const match of mask.normalized.matchAll(validMsiRe)) {
    if (match.index === undefined) continue
    const explicitDigits = match[1]
    const explicitWord = match[2]
    const aMesesDigits = match[3]
    const aMesesWord = match[4]

    const months =
      explicitDigits !== undefined
        ? Number(explicitDigits)
        : explicitWord !== undefined
          ? SPANISH_MSI_WORDS[explicitWord]
          : aMesesDigits !== undefined
            ? Number(aMesesDigits)
            : SPANISH_MSI_WORDS[aMesesWord]

    // Exclude ascending duration ranges such as "6 a 12 meses" or "0 a 6 meses"
    if (aMesesDigits !== undefined || aMesesWord !== undefined) {
      const before = mask.normalized.slice(0, match.index)
      const rangeStart = before.match(/(?:^|\s)(\d+)\s*$/)
      if (rangeStart && Number(rangeStart[1]) < months) continue
    }

    const outOfRange =
      !Number.isInteger(months) || months < MIN_MSI_MONTHS || months > MAX_MSI_MONTHS
    found.push({ months, start: match.index, length: match[0].length, outOfRange })
  }

  for (const item of found) {
    blankSpan(mask, item.start, item.length)
  }

  // 4. Explicit "sin msi" / "sin meses sin intereses" opts out cleanly without leaving "sin" behind
  let hasExplicitNoMsi = false
  for (const noMsi of mask.normalized.matchAll(/\bsin\s+(?:msi|meses\s+sin\s+intereses)\b/g)) {
    if (noMsi.index !== undefined) {
      hasExplicitNoMsi = true
      blankSpan(mask, noMsi.index, noMsi[0].length)
    }
  }

  // 5. Catch any remaining bare "msi" / "meses sin intereses" (e.g. "8999 msi", "tele a msi")
  // so MSI is never silently dropped into a regular one-tap expense.
  let hasLeftoverMsi = false
  for (const leftover of mask.normalized.matchAll(
    /\b(?:a\s+)?(?:msi|meses\s+sin\s+intereses)\b/g,
  )) {
    if (leftover.index !== undefined) {
      hasLeftoverMsi = true
      blankSpan(mask, leftover.index, leftover[0].length)
    }
  }

  if (hasLeftoverMsi || (hasExplicitNoMsi && found.length > 0)) {
    return { msiMonths: null, ambiguous: true }
  }

  if (found.length === 0) return { msiMonths: null, ambiguous: false }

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
  const fixedMerchants = findFixedMerchantSpans(mask.normalized)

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
        const span = { start: match.index, end: match.index + match[0].length }
        if (fixedMerchants.some((merchantSpan) => spansOverlap(merchantSpan, span))) continue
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

  // Record negated or non-bank account phrases ("sin tarjeta de crédito", "tarjeta de regalo", "tarjeta metro", "credito infonavit")
  const excludedSpans: Span[] = []
  const exclusionPatterns = [
    /\bsin\s+(?:la\s+)?(?:(?:tarjeta|cuenta)\s+(?:de\s+)?(?:credito|debito|ahorro|tdc|tdd)|tarjeta|credito|debito|tdc|tdd|cuenta)\b/g,
    /\btarjeta\s+(?:de\s+)?(?:regalo|metro|metrobus|transporte|puntos|lealtad|departamental|sim|madre|grafica|video|sonido|memoria|sd|presentacion|postal|navidad|cumpleanos|felicitacion)\b/g,
    /\b(?:pago\s+(?:de\s+)?)?credito\s+(?:infonavit|fovissste|hipotecario|automotriz|fonacot|coppel|elektra)\b/g,
    /\bnota\s+de\s+credito\b/g,
  ]
  for (const re of exclusionPatterns) {
    for (const m of mask.normalized.matchAll(re)) {
      if (m.index !== undefined) excludedSpans.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  const isExcluded = (span: Span) => excludedSpans.some((exc) => spansOverlap(exc, span))

  // Flag "pago/abono/recarga (de/a) tarjeta/crédito" as ambiguous account without stripping description
  const cardAsPaymentTargetRe =
    /\b(?:pago|abono|recarga)\s+(?:de\s+|a\s+)?(?:la\s+)?(?:tarjeta(?:\s+(?:de\s+)?(?:credito|debito))?|credito|tdc)\b/g
  for (const m of mask.normalized.matchAll(cardAsPaymentTargetRe)) {
    if (m.index === undefined) continue
    const span = { start: m.index, end: m.index + m[0].length }
    if (isExcluded(span)) continue
    constraints.push({ accountIds: new Set<ID>(), span: { start: 0, end: 0 } })
    consumedSpans.push(span)
  }

  // 1. Explicit last4 with account context ("con 8830", "tarjeta 4021", "terminación 8830")
  const last4Re =
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:tarjeta|cuenta)?\s*|tarjeta\s+|termina(?:cion)?\s+(?:en\s+)?)(\d{4})\b/g
  for (const match of mask.normalized.matchAll(last4Re)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isExcluded(span)) continue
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
  const termToIds = new Map<
    string,
    { ids: Set<ID>; requiresPreposition: boolean; strictConOrTarjetaOnly?: boolean }
  >()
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

  // Include unknown Mexican issuers so "con santander" produces an empty constraint -> ambiguous.
  // Issuers that double as delivery apps / materials ("rappi", "plata") only count as unknown
  // banks when preceded by "con" or "tarjeta" (so "comida en rappi" is not treated as a bank).
  for (const issuer of KNOWN_ISSUERS) {
    if (!termToIds.has(issuer)) {
      termToIds.set(issuer, {
        ids: new Set<ID>(),
        requiresPreposition: true,
        strictConOrTarjetaOnly: AMBIGUOUS_MERCHANT_ISSUERS.has(issuer),
      })
    }
  }

  const sortedTerms = Array.from(termToIds.entries()).sort((a, b) => b[0].length - a[0].length)
  for (const [term, { ids, requiresPreposition, strictConOrTarjetaOnly }] of sortedTerms) {
    const prepKeywords = strictConOrTarjetaOnly ? 'con' : 'con|en|desde|por'
    const prepPart = requiresPreposition
      ? `(?:\\b(?:${prepKeywords})\\s+(?:la\\s+|el\\s+)?(?:(?:tarjeta|cuenta)\\s+(?:de\\s+)?(?:credito|debito|ahorro)\\s+|(?:credito|debito|ahorro)\\s+|(?:tarjeta|cuenta)\\s+)?|\\b(?:tarjeta|cuenta)\\s+(?:de\\s+)?(?:credito|debito|ahorro)?\\s*)`
      : `(?:\\b(?:con|en|desde)\\s+(?:la\\s+|el\\s+)?(?:(?:tarjeta|cuenta)\\s+(?:de\\s+)?)?)?`

    const re = new RegExp(`${prepPart}\\b${escapeRegex(term)}\\b`, 'g')
    for (const match of mask.normalized.matchAll(re)) {
      if (match.index === undefined) continue
      const span = { start: match.index, end: match.index + match[0].length }
      if (isExcluded(span)) continue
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
      if (/\b(?:credito|tdc)\b/.test(matchedText)) {
        scopedIds = new Set(
          Array.from(scopedIds).filter((id) => active.find((a) => a.id === id)?.type === 'credit'),
        )
      } else if (/\b(?:debito|tdd)\b/.test(matchedText)) {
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

  // 3. Generic account type phrases (ALWAYS check debit BEFORE credit/tarjeta)
  const debitPatterns = [
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:(?:tarjeta|cuenta)\s+(?:de\s+)?)?(?:debito|tdd)|(?:tarjeta|cuenta)\s+(?:de\s+)?debito|(?:(?:con|en|desde)\s+(?:la\s+)?)?tdd)\b/g,
    /\bdebito(?=\s*[.,;:!?]*$)/g,
  ]
  for (const debitRe of debitPatterns) {
    for (const match of mask.normalized.matchAll(debitRe)) {
      if (match.index === undefined) continue
      const span = { start: match.index, end: match.index + match[0].length }
      if (isExcluded(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
      const debitIds = new Set(active.filter((a) => a.type === 'debit').map((a) => a.id))
      addConstraint(debitIds, match.index, match[0].length, true)
    }
  }

  const savingsRe =
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:cuenta\s+(?:de\s+)?)?ahorro|cuenta\s+(?:de\s+)?ahorro)\b/g
  for (const match of mask.normalized.matchAll(savingsRe)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isExcluded(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
    const savingsIds = new Set(active.filter(isSavingsAccount).map((a) => a.id))
    addConstraint(savingsIds, match.index, match[0].length)
  }

  // Credit / TDC / generic "tarjeta" (respecting excludedSpans for regalo, metro, infonavit, sin tarjeta)
  const creditPatterns = [
    /\b(?:(?:con|en|desde)\s+(?:la\s+)?(?:tarjeta\s+(?:de\s+)?)?(?:credito|tdc)|tarjeta\s+(?:de\s+)?credito|(?:con|en|desde)\s+(?:la\s+)?tarjeta|(?:(?:con|en|desde)\s+(?:la\s+)?)?tdc)\b/g,
    /\b(?:credito|tarjeta)(?=\s*[.,;:!?]*$)/g,
  ]
  for (const creditRe of creditPatterns) {
    for (const match of mask.normalized.matchAll(creditRe)) {
      if (match.index === undefined) continue
      const span = { start: match.index, end: match.index + match[0].length }
      if (isExcluded(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
      const creditIds = new Set(active.filter((a) => a.type === 'credit').map((a) => a.id))
      addConstraint(creditIds, match.index, match[0].length)
    }
  }

  // Also catch conjunctions like "con débito y crédito" where the second type follows "y"/"o"
  const conjTypeRe =
    /\b(?:y|o)\s+(?:la\s+)?(?:tarjeta\s+(?:de\s+)?)?(credito|debito|ahorro|tdc|tdd)\b/g
  for (const match of mask.normalized.matchAll(conjTypeRe)) {
    if (match.index === undefined || constraints.length === 0) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isExcluded(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
    const kind = match[1]
    const ids = new Set(
      active
        .filter((a) =>
          kind === 'credito' || kind === 'tdc'
            ? a.type === 'credit'
            : kind === 'ahorro'
              ? isSavingsAccount(a)
              : a.type === 'debit',
        )
        .map((a) => a.id),
    )
    addConstraint(ids, match.index, match[0].length, kind === 'debito' || kind === 'tdd')
  }

  // Blank all consumed account spans from the text mask
  for (const c of constraints) {
    blankSpan(mask, c.span.start, c.span.end - c.span.start)
  }

  // Mid-sentence bare account words ("250 crédito tacos", "250 tarjeta tacos") are ambiguous rather than silently using first account
  for (const match of mask.normalized.matchAll(/\b(?:credito|debito|tarjeta)\b/g)) {
    if (match.index === undefined) continue
    const span = { start: match.index, end: match.index + match[0].length }
    if (isExcluded(span) || consumedSpans.some((s) => spansOverlap(s, span))) continue
    constraints.push({ accountIds: new Set<ID>(), span: { start: 0, end: 0 } })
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
  tokenIndex: number
  rawCore: string
}

function findProductNumberSpans(normalized: string): Span[] {
  const spans: Span[] = []
  const patterns = [
    /\b(?:iphone|ipad|playstation|ps|windows|ruta)\s+\d+\b/g,
    /\b(?:carrera|maraton)\s+(?:de\s+)?\d+\s*k\b/g,
    /\b\d+\s*k\s+(?:carrera|maraton)\b/g,
  ]
  for (const re of patterns) {
    for (const m of normalized.matchAll(re)) {
      if (m.index !== undefined) spans.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  return spans
}

function findUnitRangeSpans(normalized: string): Span[] {
  const spans: Span[] = []
  const rangeRe =
    /\b\d+\s+a\s+\d+\s*(?:meses|mes|dias|dia|semanas|semana|anos|ano|horas|hora|litros|kilos|kg)\b/g
  for (const m of normalized.matchAll(rangeRe)) {
    if (m.index !== undefined) spans.push({ start: m.index, end: m.index + m[0].length })
  }
  return spans
}

const CONJUNCTION_WORDS = new Set(['y', 'o', 'e', 'u', 'mas', 'ni', '+'])

function isLeadingQuantityAndTrailingPrice(
  candidates: readonly AmountCandidate[],
  tokens: ReadonlyArray<{ raw: string; start: number; end: number }>,
): boolean {
  if (candidates.length !== 2) return false
  const [first, second] = candidates
  if (first.explicitCurrency || !/^(?:[1-9]|1[0-2])$/.test(first.rawCore)) return false
  if (second.cents <= first.cents) return false

  // First candidate must be at start of phrase (optionally after leading verb like "compre")
  const allowedLeadVerb = first.tokenIndex === 1 && LEADING_VERBS_RE.test(tokens[0].raw)
  if (first.tokenIndex !== 0 && !allowedLeadVerb) return false

  // Second candidate must end the phrase
  if (second.tokenIndex !== tokens.length - 1) return false

  const middleTokens = tokens.slice(first.tokenIndex + 1, second.tokenIndex)
  if (middleTokens.length < 1 || middleTokens.length > 2) return false
  if (
    middleTokens.some((t) => {
      const clean = t.raw.replace(/[.,;:!?]+$/, '')
      return CONJUNCTION_WORDS.has(clean) || /\d/.test(clean)
    })
  ) {
    return false
  }

  // Require at least one plural noun word (e.g. "tacos", "cafes", "tortas") after the count
  const firstNoun = middleTokens[0].raw.replace(/[.,;:!?]+$/, '')
  return firstNoun.length >= 3 && firstNoun.endsWith('s') && !EDGE_STOPWORD_RE.test(firstNoun)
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
  const fixedMerchantSpans = findFixedMerchantSpans(norm)
  const unitRangeSpans = findUnitRangeSpans(norm)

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
  let sawFixedMerchantNumber = false
  let sawUnitNumber = false

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const prev = i > 0 ? tokens[i - 1] : null
    const prev2 = i > 1 ? tokens[i - 2] : null
    const next = i + 1 < tokens.length ? tokens[i + 1] : null

    if (!/\d/.test(token.raw)) continue

    const tokenSpan = { start: token.start, end: token.end }

    // Fixed store names with digits ("7 eleven", "7-11")
    if (fixedMerchantSpans.some((span) => spansOverlap(span, tokenSpan))) {
      sawFixedMerchantNumber = true
      continue
    }

    // Variable product/race numbers ("iphone 15", "ruta 100", "carrera 10k")
    if (productSpans.some((span) => spansOverlap(span, tokenSpan))) {
      sawProductNumber = true
      continue
    }

    // Ascending unit ranges ("6 a 12 meses")
    if (unitRangeSpans.some((span) => spansOverlap(span, tokenSpan))) {
      sawUnitNumber = true
      continue
    }

    // Check separated leading sign or dollar sign ("- 250", "$ 250")
    const prevIsSign = prev !== null && /^[-−–]$/.test(prev.raw)
    const prevIsDollar = prev !== null && prev.raw === '$'

    const spanStart = prevIsDollar ? prev.start : token.start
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

    // Reject attached foreign currency ("20usd", "US$20", "€20") or attached million ("1.5m")
    if (FOREIGN_CURRENCY_TOKEN_RE.test(core) || ATTACHED_MILLION_RE.test(core)) {
      sawInvalidOrExcluded = true
      continue
    }

    // Attached physical units ("600ml", "500g", "2kg")
    if (ATTACHED_UNIT_RE.test(core)) {
      sawUnitNumber = true
      continue
    }

    // Check prefix foreign currency word ("USD 20", "usd $20", "EUR 15")
    const prevClean = prev ? prev.raw.replace(/^[([.,;:!?]+|[.,;:!?)]+$/g, '') : ''
    const prevBeforeDollarClean =
      prevIsDollar && prev2 ? prev2.raw.replace(/^[([.,;:!?]+|[.,;:!?)]+$/g, '') : ''
    if (
      (prevClean && FOREIGN_CURRENCY_WORDS.has(prevClean)) ||
      (prevBeforeDollarClean && FOREIGN_CURRENCY_WORDS.has(prevBeforeDollarClean))
    ) {
      sawInvalidOrExcluded = true
      continue
    }

    // Extract optional attached '$'
    let explicitCurrency = prevIsDollar
    if (core.startsWith('$')) {
      explicitCurrency = true
      core = core.slice(1)
    }

    // Support attached MXN / pesos ("250mxn", "250pesos")
    const attachedMxnMatch = core.match(/^(.*\d)(mxn|pesos)$/i)
    if (attachedMxnMatch) {
      explicitCurrency = true
      core = attachedMxnMatch[1]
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

    if (nextClean && (MILLION_WORDS.has(nextClean) || FOREIGN_CURRENCY_WORDS.has(nextClean))) {
      sawInvalidOrExcluded = true
      continue
    }

    if (nextClean === 'meses') {
      // Trailing "N meses" (2..60) after an amount candidate (e.g. "tele 8999 12 meses") may be
      // an unintended MSI term missing "a"/"msi" -> flag ambiguous; leading "renta 3 meses 9000" is a duration unit.
      const n = Number(core)
      if (
        candidates.length > 0 &&
        Number.isInteger(n) &&
        n >= MIN_MSI_MONTHS &&
        n <= MAX_MSI_MONTHS
      ) {
        sawInvalidOrExcluded = true
      } else {
        sawUnitNumber = true
      }
      continue
    }

    if (
      nextClean &&
      (UNIT_WORDS.has(nextClean) || (nextClean === 'metro' && tokens[i + 2]?.raw === 'de'))
    ) {
      sawUnitNumber = true
      continue
    }

    let finalTokenIndex = i
    if (!attachedK && (nextClean === 'mil' || nextClean === 'k')) {
      multiplier = 1000
      spanEnd = next!.end
      finalTokenIndex = i + 1
    } else if (nextClean === 'pesos' || nextClean === 'mxn') {
      explicitCurrency = true
      spanEnd = next!.end
      finalTokenIndex = i + 1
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

    candidates.push({
      cents,
      start: spanStart,
      end: spanEnd,
      explicitCurrency,
      tokenIndex: finalTokenIndex,
      rawCore: multiplier === 1000 ? `${core}k` : core,
    })
  }

  if (candidates.length === 0) {
    return {
      amountCents: null,
      ambiguous:
        sawInvalidOrExcluded || sawProductNumber || sawFixedMerchantNumber || sawUnitNumber,
    }
  }

  if (candidates.length === 1) {
    const only = candidates[0]
    if ((sawInvalidOrExcluded || sawProductNumber) && !only.explicitCurrency) {
      return { amountCents: null, ambiguous: true }
    }
    blankSpan(mask, only.start, only.end - only.start)
    return { amountCents: only.cents, ambiguous: false }
  }

  // Multiple candidates: explicit currency ($, pesos, mxn) disambiguates — NEVER mil/k
  const explicit = candidates.filter((item) => item.explicitCurrency)
  if (explicit.length === 1 && !sawInvalidOrExcluded) {
    blankSpan(mask, explicit[0].start, explicit[0].end - explicit[0].start)
    return { amountCents: explicit[0].cents, ambiguous: false }
  }

  // Leading item quantity + plural noun + trailing total price (e.g. "3 tacos 60")
  if (
    !sawInvalidOrExcluded &&
    !sawProductNumber &&
    isLeadingQuantityAndTrailingPrice(candidates, tokens)
  ) {
    const price = candidates[1]
    blankSpan(mask, price.start, price.end - price.start)
    return { amountCents: price.cents, ambiguous: false }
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

// ── Natural search query parser ─────────────────────────────

export type SearchChipKind =
  | 'minAmount'
  | 'maxAmount'
  | 'dateRange'
  | 'accountType'
  | 'account'
  | 'txType'
  | 'msi'
  | 'category'
  | 'term'

export interface SearchFilterPredicateContext {
  accountsById: ReadonlyMap<ID, Account>
  categoriesById: ReadonlyMap<ID, Category>
}

export interface SearchFilterChip {
  key: string
  kind: SearchChipKind
  label: string
  predicate: (tx: Transaction, ctx: SearchFilterPredicateContext) => boolean
}

export interface SearchParserContext {
  accounts: readonly Account[]
  categories: readonly Category[]
  transactions?: readonly Transaction[]
  referenceDate?: ISODate
}

export interface ParsedSearchQuery {
  chips: SearchFilterChip[]
  /** True when the user asks for analysis, comparisons, or advice beyond local filtering. */
  needsAgent: boolean
}

const SPANISH_MONTHS = [
  { names: ['enero'], label: 'Enero', short: 'ene', month: 1 },
  { names: ['febrero'], label: 'Febrero', short: 'feb', month: 2 },
  { names: ['marzo'], label: 'Marzo', short: 'mar', month: 3 },
  { names: ['abril'], label: 'Abril', short: 'abr', month: 4 },
  { names: ['mayo'], label: 'Mayo', short: 'may', month: 5 },
  { names: ['junio'], label: 'Junio', short: 'jun', month: 6 },
  { names: ['julio'], label: 'Julio', short: 'jul', month: 7 },
  { names: ['agosto'], label: 'Agosto', short: 'ago', month: 8 },
  { names: ['septiembre', 'setiembre'], label: 'Septiembre', short: 'sep', month: 9 },
  { names: ['octubre'], label: 'Octubre', short: 'oct', month: 10 },
  { names: ['noviembre'], label: 'Noviembre', short: 'nov', month: 11 },
  { names: ['diciembre'], label: 'Diciembre', short: 'dic', month: 12 },
] as const

const SEARCH_STOPWORDS = new Set([
  'cuanto',
  'cuanta',
  'cuantos',
  'cuantas',
  'gaste',
  'gasto',
  'pague',
  'compre',
  'peso',
  'pesos',
  'mxn',
  'este',
  'esta',
  'estos',
  'estas',
  'mes',
  'los',
  'las',
  'del',
  'por',
  'que',
  'con',
  'para',
  'cual',
  'busca',
  'buscar',
  'fue',
  'fueron',
  'en',
  'de',
  'el',
  'la',
  'un',
  'una',
  'unos',
  'unas',
  'mi',
  'mis',
  'me',
  'se',
  'al',
  'lo',
  'como',
  'todo',
  'todos',
  'todas',
  'hay',
  'tuve',
])

const AGENT_INTENT_RE =
  /\b(?:por\s+que|como\s+voy|compara\w*|tendencia\w*|proyeccion\w*|recomiend\w*|consejo\w*|ahorrar|presupuesto\w*|metas?|prestamos?|suscripcion\w*|en\s+que\s+gaste\s+mas|cual\s+fue\s+(?:mi\s+)?mayor|mas\s+caro|resumen\s+del\s+mes|resumen\s+anual)\b/

function formatSearchAmountLabel(cents: Cents): string {
  return cents % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function isoMonthRange(year: number, month: number): { start: ISODate; end: ISODate } {
  const mm = String(month).padStart(2, '0')
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
  }
}

function formatDateRangeLabel(start: ISODate, end: ISODate): string {
  const [, sm, sd] = start.split('-').map(Number)
  const [, em, ed] = end.split('-').map(Number)
  if (sm === em) {
    return `Del ${sd} al ${ed}`
  }
  const sShort = SPANISH_MONTHS[(sm || 1) - 1]?.short ?? ''
  const eShort = SPANISH_MONTHS[(em || 1) - 1]?.short ?? ''
  return `Del ${sd} ${sShort} al ${ed} ${eShort}`
}

function transactionHaystack(tx: Transaction, ctx: SearchFilterPredicateContext): string {
  return normalizeText(
    [
      tx.description,
      tx.merchant ?? '',
      tx.categoryId ? (ctx.categoriesById.get(tx.categoryId)?.name ?? '') : '',
      ctx.accountsById.get(tx.accountId)?.name ?? '',
      tx.transferToAccountId ? (ctx.accountsById.get(tx.transferToAccountId)?.name ?? '') : '',
    ]
      .filter(Boolean)
      .join(' '),
  )
}

function capitalizeWord(value: string): string {
  return value ? value[0].toLocaleUpperCase('es-MX') + value.slice(1) : ''
}

function matchDictionaryCategoryAnyKind(
  token: string,
  categories: readonly Category[],
): Category | null {
  const expenseMatch = matchCategoryFromDictionary(
    token,
    categories.filter((c) => c.kind === 'expense'),
    'expense',
  )
  if (expenseMatch.categoryId && !expenseMatch.ambiguous) {
    return categories.find((c) => c.id === expenseMatch.categoryId) ?? null
  }
  const incomeMatch = matchCategoryFromDictionary(
    token,
    categories.filter((c) => c.kind === 'income'),
    'income',
  )
  if (incomeMatch.categoryId && !incomeMatch.ambiguous) {
    return categories.find((c) => c.id === incomeMatch.categoryId) ?? null
  }
  return null
}

/**
 * Pure local parser for natural-language transaction search & queries.
 * Produces individually toggleable filter chips and flags `needsAgent` when the
 * user's query asks for analysis or advice beyond local filtering.
 */
export function parseSearchQuery(query: string, context: SearchParserContext): ParsedSearchQuery {
  const trimmed = query.trim().normalize('NFC')
  if (!trimmed) {
    return { chips: [], needsAgent: false }
  }

  const refDate = context.referenceDate ?? today()
  const [refYear, refMonth, refDay] = refDate.split('-').map(Number)
  const mask: TextMask = {
    original: trimmed,
    normalized: toAlignedNormalized(trimmed),
  }
  const fullNormalized = mask.normalized
  const chips: SearchFilterChip[] = []
  const seenKeys = new Set<string>()

  const pushChip = (chip: SearchFilterChip) => {
    if (seenKeys.has(chip.key)) return
    seenKeys.add(chip.key)
    chips.push(chip)
  }

  const consume = (re: RegExp): RegExpMatchArray | null => {
    const match = mask.normalized.match(re)
    if (!match || match.index === undefined) return null
    blankSpan(mask, match.index, match[0].length)
    return match
  }

  // 1. Amount bounds (integer cents)
  const minMatch =
    consume(
      /\b(?:mas\s+de|mayor(?:es)?\s+(?:a|que)|arriba\s+de)\s*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(mil|k)?(?:\s*(?:pesos?|mxn))?\b/,
    ) ??
    consume(/(?:^|\s)(>=?)\s*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(mil|k)?(?:\s*(?:pesos?|mxn))?\b/)
  if (minMatch) {
    const isSymbol = minMatch[1] === '>' || minMatch[1] === '>='
    const inclusive = minMatch[1] === '>='
    const numRaw = isSymbol ? minMatch[2] : minMatch[1]
    const mult = (isSymbol ? minMatch[3] : minMatch[2]) ? 1000 : 1
    const cents = parseAmountStringToCents(numRaw, mult)
    if (cents !== null) {
      pushChip({
        key: 'min',
        kind: 'minAmount',
        label: `Más de ${formatSearchAmountLabel(cents)}`,
        predicate: (tx) => (inclusive ? tx.amount >= cents : tx.amount > cents),
      })
    }
  }

  const maxMatch =
    consume(
      /\b(?:menos\s+de|menor(?:es)?\s+(?:a|que)|abajo\s+de|debajo\s+de)\s*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(mil|k)?(?:\s*(?:pesos?|mxn))?\b/,
    ) ??
    consume(/(?:^|\s)(<=?)\s*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(mil|k)?(?:\s*(?:pesos?|mxn))?\b/)
  if (maxMatch) {
    const isSymbol = maxMatch[1] === '<' || maxMatch[1] === '<='
    const inclusive = maxMatch[1] === '<='
    const numRaw = isSymbol ? maxMatch[2] : maxMatch[1]
    const mult = (isSymbol ? maxMatch[3] : maxMatch[2]) ? 1000 : 1
    const cents = parseAmountStringToCents(numRaw, mult)
    if (cents !== null) {
      pushChip({
        key: 'max',
        kind: 'maxAmount',
        label: `Menos de ${formatSearchAmountLabel(cents)}`,
        predicate: (tx) => (inclusive ? tx.amount <= cents : tx.amount < cents),
      })
    }
  }

  // 2. Relative & calendar date ranges
  const addDateChip = (start: ISODate, end: ISODate, label: string) => {
    pushChip({
      key: 'when',
      kind: 'dateRange',
      label,
      predicate: (tx) => tx.date >= start && tx.date <= end,
    })
  }

  const refUTC = new Date(Date.UTC(refYear, (refMonth || 1) - 1, refDay || 1))
  const dayOfWeekMon0 = (refUTC.getUTCDay() + 6) % 7

  if (consume(/\b(?:antier|anteayer)\b/)) {
    const d = shiftISODate(refDate, -2)
    addDateChip(d, d, 'Antier')
  } else if (consume(/\bayer\b/)) {
    const d = shiftISODate(refDate, -1)
    addDateChip(d, d, 'Ayer')
  } else if (consume(/\bhoy\b/)) {
    addDateChip(refDate, refDate, 'Hoy')
  } else if (consume(/\b(?:la\s+)?semana\s+pasada\b/)) {
    const mondayThisWeek = shiftISODate(refDate, -dayOfWeekMon0)
    const start = shiftISODate(mondayThisWeek, -7)
    const end = shiftISODate(mondayThisWeek, -1)
    addDateChip(start, end, formatDateRangeLabel(start, end))
  } else if (consume(/\b(?:esta\s+)?semana\b/)) {
    const start = shiftISODate(refDate, -dayOfWeekMon0)
    addDateChip(start, refDate, 'Esta semana')
  } else if (consume(/\b(?:la\s+|esta\s+)?quincena\b/)) {
    const mm = String(refMonth).padStart(2, '0')
    const startDay = refDay >= 15 ? 15 : 1
    const start = `${refYear}-${mm}-${String(startDay).padStart(2, '0')}`
    addDateChip(start, refDate, `Desde el ${startDay}`)
  } else if (consume(/\beste\s+mes\b/)) {
    const { start } = isoMonthRange(refYear, refMonth)
    addDateChip(start, refDate, 'Este mes')
  } else if (consume(/\b(?:el\s+)?mes\s+pasado\b/)) {
    const prevYear = refMonth === 1 ? refYear - 1 : refYear
    const prevMonth = refMonth === 1 ? 12 : refMonth - 1
    const { start, end } = isoMonthRange(prevYear, prevMonth)
    const label = SPANISH_MONTHS[prevMonth - 1]?.label ?? `${prevYear}-${prevMonth}`
    addDateChip(start, end, label)
  } else {
    for (const entry of SPANISH_MONTHS) {
      const pattern = new RegExp(
        `\\b(?:en\\s+|de\\s+)?(?:${entry.names.join('|')})(?:\\s+(?:de\\s+)?(20\\d{2}))?\\b`,
      )
      const monthMatch = consume(pattern)
      if (monthMatch) {
        const explicitYear = monthMatch[1] ? Number(monthMatch[1]) : null
        const targetYear = explicitYear ?? (entry.month > refMonth ? refYear - 1 : refYear)
        const { start, end } = isoMonthRange(targetYear, entry.month)
        const label =
          explicitYear && explicitYear !== refYear ? `${entry.label} ${explicitYear}` : entry.label
        addDateChip(start, end, label)
        break
      }
    }
  }

  // 3. Account type or explicitly prefixed account ("con débito", "con crédito", "con BBVA")
  // Check débito BEFORE crédito/tarjeta so "tarjeta de débito" never resolves as credit.
  if (consume(/\b(?:(?:con|en|de)\s+)?(?:la\s+)?(?:tarjeta\s+de\s+)?debito\b/)) {
    pushChip({
      key: 'acc',
      kind: 'accountType',
      label: 'Débito',
      predicate: (tx, ctx) =>
        ctx.accountsById.get(tx.accountId)?.type === 'debit' ||
        (tx.type === 'transfer' &&
          tx.transferToAccountId != null &&
          ctx.accountsById.get(tx.transferToAccountId)?.type === 'debit'),
    })
  } else if (
    consume(
      /\b(?:(?:con|en|de)\s+)?(?:la\s+)?(?:tarjeta\s+de\s+)?(?:credito|tarjeta)\b(?!\s+(?:hipotecari[oa]|infonavit|automotriz|de\s+auto|personal|educativ[oa]|de\s+regalo|metro|movilidad))/,
    )
  ) {
    pushChip({
      key: 'acc',
      kind: 'accountType',
      label: 'Crédito',
      predicate: (tx, ctx) =>
        ctx.accountsById.get(tx.accountId)?.type === 'credit' ||
        (tx.type === 'transfer' &&
          tx.transferToAccountId != null &&
          ctx.accountsById.get(tx.transferToAccountId)?.type === 'credit'),
    })
  } else {
    // Match specific account preceded by "con" or "en":
    // 1) exact account name (longest first so "BBVA Platino" beats "BBVA", while "BBVA" picks exact "BBVA"),
    // 2) exact last4 digits,
    // 3) institution name matching ALL accounts of that institution.
    const sortedByName = [...context.accounts].sort((a, b) => b.name.length - a.name.length)
    let accountMatched = false

    for (const acc of sortedByName) {
      const normName = normalizeText(acc.name)
      if (normName.length < 2) continue
      const re = new RegExp(`\\b(?:con|en)\\s+(?:la\\s+|mi\\s+)?${escapeRegex(normName)}\\b`)
      if (consume(re)) {
        pushChip({
          key: `acc:${acc.id}`,
          kind: 'account',
          label: acc.name,
          predicate: (tx) =>
            tx.accountId === acc.id ||
            (tx.type === 'transfer' && tx.transferToAccountId === acc.id),
        })
        accountMatched = true
        break
      }
    }

    if (!accountMatched) {
      for (const acc of sortedByName) {
        const digits = acc.last4.trim()
        if (digits.length !== 4) continue
        const re = new RegExp(`\\b(?:con|en)\\s+(?:la\\s+|mi\\s+)?${escapeRegex(digits)}\\b`)
        if (consume(re)) {
          pushChip({
            key: `acc:${acc.id}`,
            kind: 'account',
            label: acc.name,
            predicate: (tx) =>
              tx.accountId === acc.id ||
              (tx.type === 'transfer' && tx.transferToAccountId === acc.id),
          })
          accountMatched = true
          break
        }
      }
    }

    if (!accountMatched) {
      const byInstitution = new Map<string, { label: string; ids: Set<ID> }>()
      for (const acc of context.accounts) {
        const normInst = normalizeText(acc.institution)
        if (normInst.length < 2) continue
        const existing = byInstitution.get(normInst)
        if (existing) {
          existing.ids.add(acc.id)
        } else {
          byInstitution.set(normInst, { label: acc.institution.trim(), ids: new Set([acc.id]) })
        }
      }
      const sortedInsts = Array.from(byInstitution.entries()).sort(
        (a, b) => b[0].length - a[0].length,
      )
      for (const [normInst, group] of sortedInsts) {
        const re = new RegExp(`\\b(?:con|en)\\s+(?:la\\s+|mi\\s+)?${escapeRegex(normInst)}\\b`)
        if (consume(re)) {
          pushChip({
            key: `inst:${normInst}`,
            kind: 'account',
            label: group.label,
            predicate: (tx) =>
              group.ids.has(tx.accountId) ||
              (tx.type === 'transfer' &&
                tx.transferToAccountId != null &&
                group.ids.has(tx.transferToAccountId)),
          })
          break
        }
      }
    }
  }

  // 4. Transaction type / MSI
  if (consume(/\b(?:ingresos?|recibi|gane)\b/)) {
    pushChip({
      key: 'type:income',
      kind: 'txType',
      label: 'Ingresos',
      predicate: (tx) => tx.type === 'income',
    })
  } else if (consume(/\btransferencias?\b/)) {
    pushChip({
      key: 'type:transfer',
      kind: 'txType',
      label: 'Transferencias',
      predicate: (tx) => tx.type === 'transfer',
    })
  } else if (consume(/\b(?:gastos|egresos?)\b/)) {
    pushChip({
      key: 'type:expense',
      kind: 'txType',
      label: 'Gastos',
      predicate: (tx) => tx.type === 'expense',
    })
  }

  if (consume(/\bmsi\b/)) {
    pushChip({
      key: 'msi',
      kind: 'msi',
      label: 'MSI',
      predicate: (tx) => Boolean(tx.msiPurchaseId),
    })
  }

  // 5. Remaining tokens -> Categories (exact name or dictionary fallback) & free-text terms
  const remainingCleaned = mask.normalized.replace(/[¿?¡!,.;:()"]/g, ' ')
  const originalCleaned = mask.original.replace(/[¿?¡!,.;:()"]/g, ' ')

  // Check multi-word category names first
  const multiWordCategories = [...context.categories]
    .filter((c) => normalizeText(c.name).includes(' '))
    .sort((a, b) => b.name.length - a.name.length)
  let remainingText = remainingCleaned
  for (const cat of multiWordCategories) {
    const normCat = normalizeText(cat.name)
    const re = new RegExp(`\\b${escapeRegex(normCat)}\\b`)
    if (re.test(remainingText)) {
      remainingText = remainingText.replace(re, ' ')
      pushChip({
        key: `c:${cat.id}`,
        kind: 'category',
        label: cat.name,
        predicate: (tx, ctx) =>
          tx.categoryId === cat.id || transactionHaystack(tx, ctx).includes(normCat),
      })
    }
  }

  const normalizedTokens = remainingText.split(/\s+/).filter(Boolean)
  const originalTokenLookup = new Map<string, string>()
  for (const origToken of originalCleaned.split(/\s+/).filter(Boolean)) {
    const norm = normalizeText(origToken)
    if (norm && !originalTokenLookup.has(norm)) {
      originalTokenLookup.set(norm, origToken)
    }
  }

  const txs = context.transactions ?? []

  for (const token of normalizedTokens) {
    if (token.length < 2 || SEARCH_STOPWORDS.has(token)) continue

    const byName = context.categories.find((c) => normalizeText(c.name) === token)
    if (byName) {
      pushChip({
        key: `c:${byName.id}`,
        kind: 'category',
        label: byName.name,
        predicate: (tx, ctx) =>
          tx.categoryId === byName.id || transactionHaystack(tx, ctx).includes(token),
      })
      continue
    }

    const matchesExistingText =
      txs.some(
        (t) =>
          normalizeText(t.description).includes(token) ||
          (t.merchant ? normalizeText(t.merchant).includes(token) : false),
      ) || context.accounts.some((a) => normalizeText(a.name).includes(token))

    if (!matchesExistingText) {
      const dictCategory = matchDictionaryCategoryAnyKind(token, context.categories)
      if (dictCategory) {
        pushChip({
          key: `c:${dictCategory.id}`,
          kind: 'category',
          label: dictCategory.name,
          predicate: (tx, ctx) =>
            tx.categoryId === dictCategory.id || transactionHaystack(tx, ctx).includes(token),
        })
        continue
      }
    }

    const displayToken = originalTokenLookup.get(token) ?? token
    pushChip({
      key: `w:${token}`,
      kind: 'term',
      label: capitalizeWord(displayToken),
      predicate: (tx, ctx) => transactionHaystack(tx, ctx).includes(token),
    })
  }

  const hasQuestionMark = trimmed.includes('?') || trimmed.includes('¿')
  const needsAgent =
    AGENT_INTENT_RE.test(fullNormalized) ||
    (chips.length === 0 && (hasQuestionMark || fullNormalized.split(/\s+/).length >= 3))

  return { chips, needsAgent }
}
