import { describe, expect, it } from 'vitest'
import { accentClasses, accentSoft, accentSolid, categoryPalette } from './colors'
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
})
