import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { AccentColor, Cents, CurrencyCode, TransactionType } from '@/types'

interface MovementRowProps {
  description: string
  subtitle?: string
  amount: Cents
  type: TransactionType
  currency?: CurrencyCode
  iconName?: string
  color?: AccentColor
  /** Treat a transfer as an inflow when viewing the destination account. */
  incoming?: boolean
  badge?: string
  highlighted?: boolean
  onClick?: () => void
  className?: string
}

/**
 * Shared transaction movement row matching the redesign conventions:
 * - Expenses appear in fg without a minus sign ($87.30)
 * - Inflows (income or incoming transfer) appear in pos green with '+' (+$16,500.00)
 */
export function MovementRow({
  description,
  subtitle,
  amount,
  type,
  currency = 'MXN',
  iconName = 'Repeat',
  color = 'gray',
  incoming = false,
  badge,
  highlighted = false,
  onClick,
  className,
}: MovementRowProps) {
  const isInflow = type === 'income' || (type === 'transfer' && incoming)
  const formatted = formatMoney(Math.abs(amount), currency)

  const content = (
    <>
      <CategoryAvatar name={iconName} color={color} size="md" />
      <span className="min-w-0 flex-1 text-left">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[14px] font-medium leading-tight text-[var(--fg)]">
            {description}
          </span>
          {badge && (
            <span className="shrink-0 rounded-full bg-[var(--cir)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ciri)]">
              {badge}
            </span>
          )}
        </span>
        {subtitle && (
          <span className="mt-0.5 block truncate text-[12px] text-[var(--mut)]">{subtitle}</span>
        )}
      </span>
      <span
        className={cn(
          'shrink-0 text-right text-[14px] font-semibold tabular-nums',
          isInflow ? 'text-[var(--pos)]' : 'text-[var(--fg)]',
        )}
      >
        {isInflow ? `+${formatted}` : formatted}
      </span>
    </>
  )

  const sharedClasses = cn(
    'flex min-h-[48px] w-full items-center gap-3 rounded-xl px-2 py-1.5 transition-colors duration-150 motion-reduce:transition-none',
    highlighted && 'bg-[var(--ctrl)]',
    onClick && 'cursor-pointer hover:bg-[var(--ctrl)]/70',
    className,
  )

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={sharedClasses}>
        {content}
      </button>
    )
  }

  return <div className={sharedClasses}>{content}</div>
}
