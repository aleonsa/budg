import { describe, expect, it } from 'vitest'
import { accentClasses, accentSoft, accentSolid, accountCardColor, categoryPalette } from './colors'
import type { AccentColor } from '@/types'

describe('colors mapping', () => {
  it.each<[AccentColor, string, string, string]>([
    ['orange', 'var(--terr)', 'var(--terri)', 'var(--terrv)'],
    ['green', 'var(--sal)', 'var(--sali)', 'var(--salv)'],
    ['blue', 'var(--piz)', 'var(--pizi)', 'var(--pizv)'],
    ['yellow', 'var(--ocr)', 'var(--ocri)', 'var(--ocrv)'],
    ['purple', 'var(--cir)', 'var(--ciri)', 'var(--cirv)'],
    ['pink', 'var(--ros)', 'var(--rosi)', 'var(--rosv)'],
    ['red', 'var(--ros)', 'var(--rosi)', 'var(--rosv)'],
    ['cyan', 'var(--pet)', 'var(--peti)', 'var(--petv)'],
    ['gray', 'var(--neutro)', 'var(--neutroi)', 'var(--neutrov)'],
  ])('maps %s to redesign tonal tokens', (color, soft, ink, vivid) => {
    expect(categoryPalette(color)).toEqual({ soft, ink, vivid })
    expect(accentSoft[color]).toBe(soft)
    expect(accentSolid[color]).toBe(vivid)
    const classes = accentClasses(color)
    expect(classes.bg).toContain(soft)
    expect(classes.text).toContain(ink)
    expect(classes.solid).toContain(vivid)
  })

  it('defaults categoryPalette to neutral gray tone', () => {
    expect(categoryPalette()).toEqual({
      soft: 'var(--neutro)',
      ink: 'var(--neutroi)',
      vivid: 'var(--neutrov)',
    })
  })

  it('assigns deterministic card swatch colors by account type and yield', () => {
    expect(accountCardColor({ type: 'credit' })).toBe('var(--navy)')
    expect(accountCardColor({ type: 'debit', annualYieldBps: 900 })).toBe('var(--forest)')
    expect(
      accountCardColor({
        type: 'debit',
        annualYieldTiers: [{ upToCents: 2_500_000, annualYieldBps: 1000 }],
      }),
    ).toBe('var(--forest)')
    expect(accountCardColor({ type: 'debit' }, 0)).toBe('var(--ink0)')
    expect(accountCardColor({ type: 'debit' }, 1)).toBe('var(--forest)')
    expect(accountCardColor({ type: 'debit' }, 2)).toBe('var(--navy)')
  })
})
