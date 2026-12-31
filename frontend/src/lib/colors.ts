import type { AccentColor, Account } from '@/types'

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

const DEBIT_SWATCHES = ['var(--ink0)', 'var(--forest)', 'var(--navy)'] as const

/** Deterministic card swatch color for accounts without a persisted color field. */
export function accountCardColor(
  account: Pick<Account, 'type' | 'annualYieldBps' | 'annualYieldTiers'>,
  index = 0,
): string {
  if (account.type === 'credit') return 'var(--navy)'
  if ((account.annualYieldBps ?? 0) > 0 || (account.annualYieldTiers?.length ?? 0) > 0) {
    return 'var(--forest)'
  }
  return DEBIT_SWATCHES[index % DEBIT_SWATCHES.length]
}
