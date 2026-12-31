import type { AccentColor, Account, AccountColor } from '@/types'

/**
 * Accent color system — maps persisted AccentColor names to the redesign
 * tonal category families (soft surface, ink text/icon, vivid chart/bar)
 * without modifying persisted category data.
 */

export interface CategoryTone {
  soft: string
  ink: string
  vivid: string
}

const CATEGORY_TONES: Record<AccentColor, CategoryTone> = {
  orange: { soft: 'var(--terr)', ink: 'var(--terri)', vivid: 'var(--terrv)' },
  green: { soft: 'var(--sal)', ink: 'var(--sali)', vivid: 'var(--salv)' },
  blue: { soft: 'var(--piz)', ink: 'var(--pizi)', vivid: 'var(--pizv)' },
  yellow: { soft: 'var(--ocr)', ink: 'var(--ocri)', vivid: 'var(--ocrv)' },
  purple: { soft: 'var(--cir)', ink: 'var(--ciri)', vivid: 'var(--cirv)' },
  pink: { soft: 'var(--ros)', ink: 'var(--rosi)', vivid: 'var(--rosv)' },
  red: { soft: 'var(--ros)', ink: 'var(--rosi)', vivid: 'var(--rosv)' },
  cyan: { soft: 'var(--pet)', ink: 'var(--peti)', vivid: 'var(--petv)' },
  gray: { soft: 'var(--neutro)', ink: 'var(--neutroi)', vivid: 'var(--neutrov)' },
}

export function categoryPalette(color: AccentColor = 'gray'): CategoryTone {
  return CATEGORY_TONES[color]
}

/** Full CSS color value (for inline styles, e.g. SVG fills and bars). */
export const accentSolid: Record<AccentColor, string> = {
  blue: CATEGORY_TONES.blue.vivid,
  green: CATEGORY_TONES.green.vivid,
  red: CATEGORY_TONES.red.vivid,
  purple: CATEGORY_TONES.purple.vivid,
  yellow: CATEGORY_TONES.yellow.vivid,
  orange: CATEGORY_TONES.orange.vivid,
  cyan: CATEGORY_TONES.cyan.vivid,
  pink: CATEGORY_TONES.pink.vivid,
  gray: CATEGORY_TONES.gray.vivid,
}

/** Soft background CSS value (for pill backgrounds, icon circles). */
export const accentSoft: Record<AccentColor, string> = {
  blue: CATEGORY_TONES.blue.soft,
  green: CATEGORY_TONES.green.soft,
  red: CATEGORY_TONES.red.soft,
  purple: CATEGORY_TONES.purple.soft,
  yellow: CATEGORY_TONES.yellow.soft,
  orange: CATEGORY_TONES.orange.soft,
  cyan: CATEGORY_TONES.cyan.soft,
  pink: CATEGORY_TONES.pink.soft,
  gray: CATEGORY_TONES.gray.soft,
}

/**
 * Tailwind class combos for accent-colored elements.
 * Returns ink text color, soft background, and vivid bar fill.
 */
export function accentClasses(color: AccentColor): {
  text: string
  bg: string
  solid: string
} {
  const map: Record<AccentColor, { text: string; bg: string; solid: string }> = {
    orange: {
      text: 'text-[var(--terri)]',
      bg: 'bg-[var(--terr)]',
      solid: 'bg-[var(--terrv)]',
    },
    green: {
      text: 'text-[var(--sali)]',
      bg: 'bg-[var(--sal)]',
      solid: 'bg-[var(--salv)]',
    },
    blue: {
      text: 'text-[var(--pizi)]',
      bg: 'bg-[var(--piz)]',
      solid: 'bg-[var(--pizv)]',
    },
    yellow: {
      text: 'text-[var(--ocri)]',
      bg: 'bg-[var(--ocr)]',
      solid: 'bg-[var(--ocrv)]',
    },
    purple: {
      text: 'text-[var(--ciri)]',
      bg: 'bg-[var(--cir)]',
      solid: 'bg-[var(--cirv)]',
    },
    pink: {
      text: 'text-[var(--rosi)]',
      bg: 'bg-[var(--ros)]',
      solid: 'bg-[var(--rosv)]',
    },
    red: {
      text: 'text-[var(--rosi)]',
      bg: 'bg-[var(--ros)]',
      solid: 'bg-[var(--rosv)]',
    },
    cyan: {
      text: 'text-[var(--peti)]',
      bg: 'bg-[var(--pet)]',
      solid: 'bg-[var(--petv)]',
    },
    gray: {
      text: 'text-[var(--neutroi)]',
      bg: 'bg-[var(--neutro)]',
      solid: 'bg-[var(--neutrov)]',
    },
  }
  return map[color]
}

export interface AccountCardSwatch {
  id: AccountColor
  label: string
  bg: string
  swatch: string
}

export const ACCOUNT_CARD_SWATCHES: readonly AccountCardSwatch[] = [
  { id: 'black', label: 'Negro', bg: 'var(--ink0)', swatch: '#171717' },
  { id: 'navy', label: 'Azul marino', bg: 'var(--navy)', swatch: '#2a3f57' },
  { id: 'forest', label: 'Bosque', bg: 'var(--forest)', swatch: '#36513f' },
  { id: 'plum', label: 'Ciruela', bg: '#4f4166', swatch: '#4f4166' },
  { id: 'wine', label: 'Vino', bg: '#6b3a48', swatch: '#6b3a48' },
]

const ACCOUNT_CARD_BG_BY_ID: Record<AccountColor, string> = {
  black: 'var(--ink0)',
  navy: 'var(--navy)',
  forest: 'var(--forest)',
  plum: '#4f4166',
  wine: '#6b3a48',
}

export function isAccountSavingsLike(
  account: Pick<Account, 'type' | 'annualYieldBps' | 'annualYieldTiers' | 'name'>,
): boolean {
  if (account.type !== 'debit') return false
  const hasYield =
    (account.annualYieldBps != null && account.annualYieldBps > 0) ||
    (account.annualYieldTiers?.some((tier) => tier.annualYieldBps > 0) ?? false)
  if (hasYield) return true
  return account.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .includes('ahorro')
}

export function defaultAccountColor(
  account: Pick<Account, 'type' | 'annualYieldBps' | 'annualYieldTiers' | 'name'>,
): AccountColor {
  if (account.type === 'credit') return 'navy'
  return isAccountSavingsLike(account) ? 'forest' : 'black'
}

export function accountCardBackground(
  account: Pick<Account, 'type' | 'color' | 'annualYieldBps' | 'annualYieldTiers' | 'name'>,
): string {
  if (account.color && account.color in ACCOUNT_CARD_BG_BY_ID) {
    return ACCOUNT_CARD_BG_BY_ID[account.color]
  }
  return ACCOUNT_CARD_BG_BY_ID[defaultAccountColor(account)]
}
