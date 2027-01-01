import { describe, expect, it } from 'vitest'
import {
  centsToInput,
  formatMoney,
  formatMoneyCompact,
  formatMoneyWhole,
  splitMoneyParts,
  toCents,
} from './format'

describe('money formatting', () => {
  it('formats MXN and USD cents without losing precision', () => {
    expect(formatMoney(199_990)).toBe('$1,999.90')
    expect(formatMoney(199_990, 'USD')).toBe('US$1,999.90')
    expect(formatMoney(-50_000)).toBe('-$500.00')
  })

  it('formats large amounts compactly', () => {
    expect(formatMoneyCompact(1_250_000)).toBe('$12.5 k')
    expect(formatMoneyCompact(-1_250_000, 'USD')).toBe('-US$12.5 k')
    expect(formatMoneyCompact(-49)).toBe('$0')
    expect(formatMoneyCompact(-50)).toBe('-$1')
  })

  it('converts user input to cents', () => {
    expect(toCents('$1,234.56')).toBe(123_456)
    expect(toCents('-19.995')).toBe(-2_000)
    expect(toCents('10.075')).toBe(1_008)
    expect(toCents('-10.075')).toBe(-1_008)
    expect(toCents('.75')).toBe(75)
    expect(toCents('12.')).toBe(1_200)
    expect(toCents('not a number')).toBe(0)
    expect(toCents('9007199254740991')).toBe(0)
  })

  it('converts cents to fixed decimal input', () => {
    expect(centsToInput(1_999)).toBe('19.99')
  })

  it('formats rounded whole currency amounts', () => {
    expect(formatMoneyWhole(388_840)).toBe('$3,888')
    expect(formatMoneyWhole(388_850)).toBe('$3,889')
    expect(formatMoneyWhole(-12_500, 'USD')).toBe('-US$125')
    expect(formatMoneyWhole(-40)).toBe('$0')
  })

  it('splits formatted currency into integer and decimal parts', () => {
    expect(splitMoneyParts(1_030_260)).toEqual({ integer: '$10,302', decimal: '.60' })
    expect(splitMoneyParts(0)).toEqual({ integer: '$0', decimal: '.00' })
  })
})
