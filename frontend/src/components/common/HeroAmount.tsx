import type { Cents, CurrencyCode } from '@/types'
import { splitMoneyParts } from '@/lib/format'
import { cn } from '@/lib/utils'

interface HeroAmountProps {
  value: Cents
  currency?: CurrencyCode
  size?: 'md' | 'lg'
  className?: string
}

/**
 * Large tabular monetary hero with integer emphasis and muted decimal cents.
 */
export function HeroAmount({ value, currency = 'MXN', size = 'lg', className }: HeroAmountProps) {
  const { integer, decimal } = splitMoneyParts(value, currency)

  return (
    <div
      className={cn('inline-flex items-baseline tabular-nums', className)}
      aria-label={`${integer}${decimal}`}
    >
      <span
        className={cn(
          'font-semibold leading-[1.08] tracking-[-0.045em] text-[var(--fg)]',
          size === 'lg'
            ? 'text-[44px] sm:text-[54px] lg:text-[64px]'
            : 'text-[34px] sm:text-[42px]',
        )}
      >
        {integer}
      </span>
      {decimal && (
        <span
          className={cn(
            'font-semibold tracking-[-0.02em] text-[var(--mut)]',
            size === 'lg'
              ? 'text-[22px] sm:text-[24px] lg:text-[28px]'
              : 'text-[18px] sm:text-[20px]',
          )}
        >
          {decimal}
        </span>
      )}
    </div>
  )
}
