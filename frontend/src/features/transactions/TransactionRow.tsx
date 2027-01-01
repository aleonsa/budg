import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { today } from '@/lib/date'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { Transaction, Category, Account } from '@/types'

interface TransactionRowProps {
  transaction: Transaction
  category?: Category
  account?: Account
  transferAccount?: Account
  perspectiveAccountId?: string
  showAccount?: boolean
  expanded?: boolean
  onClick?: () => void
}

/** Single transaction row — redesigned with tonal avatar and no minus sign on expenses. */
export function TransactionRow({
  transaction: tx,
  category,
  account,
  transferAccount,
  perspectiveAccountId,
  showAccount = false,
  expanded,
  onClick,
}: TransactionRowProps) {
  const isIncomingTransfer =
    tx.type === 'transfer' &&
    perspectiveAccountId !== undefined &&
    tx.transferToAccountId === perspectiveAccountId
  const isInflow = tx.type === 'income' || isIncomingTransfer
  const isMSI = !!tx.msiPurchaseId

  const accountLabel =
    showAccount && account
      ? tx.type === 'transfer' && transferAccount
        ? `${account.name} → ${transferAccount.name}`
        : account.name
      : null

  const categoryLabel =
    tx.type === 'transfer' ? 'Entre cuentas' : (category?.name ?? 'Sin categoría')

  const subtitleParts = [
    categoryLabel,
    accountLabel,
    tx.merchant && tx.merchant.toLowerCase() !== tx.description.toLowerCase() ? tx.merchant : null,
  ].filter(Boolean)

  const formattedAmount = formatMoney(Math.abs(tx.amount))

  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      className="flex min-h-[58px] w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-[var(--ctrl)]/55 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
    >
      <CategoryAvatar
        name={category?.icon ?? 'Repeat'}
        color={category?.color ?? 'gray'}
        size="md"
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p className="truncate text-[14px] font-medium leading-tight text-[var(--fg)]">
            {tx.description}
          </p>
          {isMSI && (
            <span className="shrink-0 rounded-full bg-[var(--cir)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ciri)]">
              MSI
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-[12px] text-[var(--mut)]">{subtitleParts.join(', ')}</p>
      </div>

      <div className="shrink-0 text-right">
        <span
          className={cn(
            'text-[14px] font-semibold tabular-nums',
            isInflow ? 'text-[var(--pos)]' : 'text-[var(--fg)]',
          )}
        >
          {isInflow ? `+${formattedAmount}` : formattedAmount}
        </span>
        {!tx.isReconciled && <p className="text-[10px] text-[var(--mut)]">pendiente</p>}
      </div>
    </button>
  )
}

function shiftISO(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function formatDayHeading(iso: string, referenceDate: string): string {
  const dateObj = new Date(iso + 'T00:00:00')
  const weekday = dateObj.toLocaleDateString('es-MX', { weekday: 'long' })
  const dayNum = dateObj.getDate()
  const sameMonth = iso.slice(0, 7) === referenceDate.slice(0, 7)

  if (iso === referenceDate) {
    return `Hoy, ${weekday} ${dayNum}`
  }
  if (iso === shiftISO(referenceDate, -1)) {
    return `Ayer, ${weekday} ${dayNum}`
  }

  const capWeekday = weekday[0].toLocaleUpperCase('es-MX') + weekday.slice(1)
  if (sameMonth) {
    return `${capWeekday} ${dayNum}`
  }
  const monthShort = dateObj.toLocaleDateString('es-MX', { month: 'short' })
  const sameYear = iso.slice(0, 4) === referenceDate.slice(0, 4)
  return sameYear
    ? `${capWeekday} ${dayNum} ${monthShort}`
    : `${capWeekday} ${dayNum} ${monthShort} ${dateObj.getFullYear()}`
}

/** Section header for a single day group of transactions. */
export function DayGroupHeader({
  date,
  totalSpent,
  totalIncome,
  referenceDate,
}: {
  date: string
  totalSpent: number
  totalIncome: number
  referenceDate?: string
}) {
  const ref = referenceDate ?? today()
  const onlyIncome = totalSpent === 0 && totalIncome > 0
  const showTotal = totalSpent > 0 || onlyIncome

  return (
    <div className="flex items-baseline justify-between px-1 pb-2">
      <h2 className="text-[14px] font-semibold text-[var(--fg)]">{formatDayHeading(date, ref)}</h2>
      {showTotal && (
        <span
          className={cn(
            'text-[13px] tabular-nums',
            onlyIncome ? 'font-medium text-[var(--pos)]' : 'text-[var(--mut)]',
          )}
        >
          {onlyIncome ? `+${formatMoney(totalIncome)}` : formatMoney(totalSpent)}
        </span>
      )}
    </div>
  )
}
