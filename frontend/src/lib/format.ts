import type { Cents, CurrencyCode } from '@/types'

const LOCALE = 'es-MX'

const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  MXN: '$',
  USD: 'US$',
}

/**
 * Format cents as a currency string.
 * @example formatMoney(199990) → "$1,999.90"
 */
export function formatMoney(cents: Cents, currency: CurrencyCode = 'MXN'): string {
  const value = Math.abs(cents) / 100
  const formatted = new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)
  const sign = cents < 0 && value !== 0 ? '-' : ''
  return `${sign}${CURRENCY_SYMBOLS[currency]}${formatted}`
}

/**
 * Format cents as compact currency (no decimals for large amounts).
 * @example formatMoneyCompact(199990) → "$2,000"
 */
export function formatMoneyCompact(cents: Cents, currency: CurrencyCode = 'MXN'): string {
  const value = Math.round(Math.abs(cents) / 100)
  const formatted = new Intl.NumberFormat(LOCALE, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
  const sign = cents < 0 && value !== 0 ? '-' : ''
  return `${sign}${CURRENCY_SYMBOLS[currency]}${formatted}`
}

/**
 * Format cents rounded to whole currency units without decimals.
 * @example formatMoneyWhole(388840) → "$3,888"
 */
export function formatMoneyWhole(cents: Cents, currency: CurrencyCode = 'MXN'): string {
  const roundedUnits = Math.round(Math.abs(cents) / 100)
  const formatted = new Intl.NumberFormat(LOCALE, {
    maximumFractionDigits: 0,
  }).format(roundedUnits)
  const sign = cents < 0 && roundedUnits !== 0 ? '-' : ''
  return `${sign}${CURRENCY_SYMBOLS[currency]}${formatted}`
}

/**
 * Split a formatted monetary value into integer and decimal parts for hero displays.
 * @example splitMoneyParts(1030260) → { integer: "$10,302", decimal: ".60" }
 */
export function splitMoneyParts(
  cents: Cents,
  currency: CurrencyCode = 'MXN',
): { integer: string; decimal: string } {
  const formatted = formatMoney(cents, currency)
  const dotIndex = formatted.lastIndexOf('.')
  if (dotIndex === -1) return { integer: formatted, decimal: '' }
  return {
    integer: formatted.slice(0, dotIndex),
    decimal: formatted.slice(dotIndex),
  }
}

/**
 * Convert a user-entered float string to cents.
 * @example toCents("19.99") → 1999
 */
export function toCents(input: string): Cents {
  const normalized = input.replace(/[^0-9.-]/g, '')
  const negative = normalized.startsWith('-')
  const unsigned = negative ? normalized.slice(1) : normalized

  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(unsigned)) return 0

  const [whole = '0', fraction = ''] = unsigned.split('.')
  const wholeCents = Number(whole || '0') * 100
  const fractionCents = Number(fraction.slice(0, 2).padEnd(2, '0'))
  const roundedCents = wholeCents + fractionCents + (Number(fraction[2] ?? '0') >= 5 ? 1 : 0)

  if (!Number.isSafeInteger(roundedCents)) return 0
  return negative ? -roundedCents : roundedCents
}

/**
 * Convert cents to a plain decimal string (for form inputs).
 * @example centsToInput(1999) → "19.99"
 */
export function centsToInput(cents: Cents): string {
  return (cents / 100).toFixed(2)
}
