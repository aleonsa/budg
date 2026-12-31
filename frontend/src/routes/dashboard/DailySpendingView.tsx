import { useRef, type PointerEvent } from 'react'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { MovementRow } from '@/components/common/MovementRow'
import { categoryPalette } from '@/lib/colors'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { Account, Category, Cents, Transaction } from '@/types'

interface CategorySpendSummary {
  categoryId: string
  category: Category
  amount: Cents
}

interface DailySpendingViewProps {
  year: number
  month: number // 0-indexed
  daysInMonth: number
  selectedDay: number
  /** Today's day number if viewing the current month, null for past/future months. */
  todayDayInMonth: number | null
  transactions: readonly Transaction[]
  categories: ReadonlyMap<string, Category>
  accounts: ReadonlyMap<string, Account>
  categoryTotals: readonly CategorySpendSummary[]
  selectedCategoryId: string | null
  onSelectDay: (day: number) => void
  onToggleCategory: (categoryId: string) => void
}

const WEEKDAYS_ES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']

function formatDayHeading(
  year: number,
  month: number,
  day: number,
  todayDayInMonth: number | null,
): string {
  const date = new Date(year, month, day)
  const weekday = WEEKDAYS_ES[date.getDay()] ?? ''
  if (todayDayInMonth !== null && day === todayDayInMonth) {
    return `Hoy, ${weekday.toLowerCase()} ${day}`
  }
  if (todayDayInMonth !== null && day === todayDayInMonth - 1) {
    return `Ayer, ${weekday.toLowerCase()} ${day}`
  }
  return `${weekday} ${day}`
}

export function DailySpendingView({
  year,
  month,
  daysInMonth,
  selectedDay,
  todayDayInMonth,
  transactions,
  categories,
  accounts,
  categoryTotals,
  selectedCategoryId,
  onSelectDay,
  onToggleCategory,
}: DailySpendingViewProps) {
  const draggingRef = useRef(false)

  // Group daily expenses by day -> categoryId -> cents
  const byDay = new Map<number, Map<string, Cents>>()
  for (const tx of transactions) {
    if (tx.type !== 'expense') continue
    const dayNum = Number(tx.date.slice(8, 10))
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > daysInMonth) continue
    const key = tx.categoryId ?? '__uncategorized__'
    let dayMap = byDay.get(dayNum)
    if (!dayMap) {
      dayMap = new Map()
      byDay.set(dayNum, dayMap)
    }
    dayMap.set(key, (dayMap.get(key) ?? 0) + tx.amount)
  }

  let maxDaySpend = 0
  for (const dayMap of byDay.values()) {
    let daySum = 0
    for (const [catId, amount] of dayMap.entries()) {
      if (!selectedCategoryId || selectedCategoryId === catId) {
        daySum += amount
      }
    }
    if (daySum > maxDaySpend) maxDaySpend = daySum
  }

  const orderedCategoryIds = categoryTotals.map((item) => item.categoryId)
  if (!orderedCategoryIds.includes('__uncategorized__')) {
    orderedCategoryIds.push('__uncategorized__')
  }

  const scrubFromPointer = (event: PointerEvent<HTMLInputElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const nextDay = Math.min(daysInMonth, Math.max(1, Math.floor(ratio * daysInMonth) + 1))
    onSelectDay(nextDay)
  }

  const selectedDayPrefix = `${year}-${String(month + 1).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`
  const dayTransactions = transactions
    .filter((tx) => {
      if (tx.date !== selectedDayPrefix) return false
      if (selectedCategoryId) {
        return tx.type === 'expense' && tx.categoryId === selectedCategoryId
      }
      return true
    })
    .slice()
    .reverse()

  const dayExpenseTotal = dayTransactions
    .filter((tx) => tx.type === 'expense')
    .reduce((sum, tx) => sum + tx.amount, 0)

  const activeCategory = selectedCategoryId ? categories.get(selectedCategoryId) : undefined
  const pillPercent = daysInMonth > 1 ? ((selectedDay - 1) / (daysInMonth - 1)) * 100 : 0

  return (
    <div className="space-y-4">
      {/* Interactive Stacked-Bar Daily Scrubber */}
      <div className="relative h-[168px] rounded-2xl focus-within:ring-2 focus-within:ring-[var(--fg)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--bg)]">
        <div aria-hidden="true" className="flex h-[136px] items-end gap-[3px] px-0.5">
          {Array.from({ length: daysInMonth }, (_, index) => {
            const dayNum = index + 1
            const dayMap = byDay.get(dayNum)
            const isFuture = todayDayInMonth !== null && dayNum > todayDayInMonth
            const isAfterSelected = dayNum > selectedDay && !isFuture

            const segments = dayMap
              ? orderedCategoryIds
                  .map((catId) => {
                    const amount = dayMap.get(catId) ?? 0
                    if (amount <= 0) return null
                    if (selectedCategoryId && selectedCategoryId !== catId) return null
                    const height =
                      maxDaySpend > 0 ? Math.max(4, Math.round((amount / maxDaySpend) * 120)) : 0
                    const cat = categories.get(catId)
                    const color = categoryPalette(cat?.color ?? 'gray').vivid
                    return { key: catId, height, color }
                  })
                  .filter((seg): seg is { key: string; height: number; color: string } =>
                    Boolean(seg),
                  )
              : []

            return (
              <div
                key={dayNum}
                className={cn(
                  'flex flex-1 flex-col-reverse items-stretch transition-opacity duration-150 motion-reduce:transition-none',
                  isAfterSelected ? 'opacity-25' : 'opacity-100',
                )}
              >
                <div
                  className="h-[3px] rounded-full"
                  style={{
                    backgroundColor:
                      dayNum === selectedDay
                        ? 'var(--fg)'
                        : isFuture
                          ? 'var(--track)'
                          : 'var(--line)',
                  }}
                />
                {segments.map((seg) => (
                  <div
                    key={seg.key}
                    className="mb-[2px] rounded-[3px] transition-[height] duration-300 motion-reduce:transition-none"
                    style={{ height: `${seg.height}px`, backgroundColor: seg.color }}
                  />
                ))}
              </div>
            )
          })}
        </div>

        {/* Day Scale + Active Day Pill */}
        <div
          aria-hidden="true"
          className="relative mt-1.5 h-6 text-[12px] font-medium tabular-nums text-[var(--mut)]"
        >
          <span className="absolute left-0.5 top-0.5">1</span>
          <span className="absolute right-0.5 top-0.5">{daysInMonth}</span>
          <span
            className="absolute top-0 flex h-6 w-9 -translate-x-1/2 items-center justify-center rounded-full bg-[var(--fg)] text-[12px] font-semibold text-[var(--inv)] transition-[left] duration-150 motion-reduce:transition-none"
            style={{
              left: `clamp(18px, ${pillPercent}%, calc(100% - 18px))`,
            }}
          >
            {selectedDay}
          </span>
        </div>

        <input
          type="range"
          min={1}
          max={daysInMonth}
          value={selectedDay}
          aria-label="Día del mes"
          onChange={(event) => {
            if (!draggingRef.current) onSelectDay(Number(event.target.value))
          }}
          onPointerDown={(event) => {
            draggingRef.current = true
            try {
              event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
              // jsdom / unsupported pointer capture
            }
            scrubFromPointer(event)
          }}
          onPointerMove={(event) => {
            if (draggingRef.current) scrubFromPointer(event)
          }}
          onPointerUp={() => {
            draggingRef.current = false
          }}
          onPointerCancel={() => {
            draggingRef.current = false
          }}
          className="absolute inset-0 m-0 h-full w-full cursor-ew-resize opacity-0"
          style={{ touchAction: 'pan-y' }}
        />
      </div>

      {/* Category Filter Chips */}
      {categoryTotals.length > 0 && (
        <div
          role="group"
          aria-label="Filtrar por categoría"
          className="scrollbar-hide -mx-3 flex gap-2 overflow-x-auto px-3 py-0.5"
        >
          {categoryTotals.map(({ categoryId, category }) => {
            const active = selectedCategoryId === categoryId
            return (
              <button
                key={categoryId}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleCategory(categoryId)}
                className={cn(
                  'inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-[13px] font-semibold transition-colors',
                  active
                    ? 'bg-[var(--fg)] text-[var(--inv)]'
                    : 'bg-[var(--surf)] text-[var(--fg)] hover:bg-[var(--ctrl)]',
                )}
              >
                <CategoryAvatar name={category.icon} color={category.color} size="sm" />
                <span className="whitespace-nowrap">{category.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Printed Receipt Card for Selected Day */}
      <div>
        <div aria-hidden="true" className="h-2 rounded-full bg-[var(--slot)]" />
        <div className="-mt-1 overflow-hidden px-1.5 pb-4">
          <div
            key={`${selectedDayPrefix}-${selectedCategoryId ?? 'all'}`}
            className="budg-anim-swap drop-shadow-[0_6px_12px_var(--sh)]"
          >
            <div className="bg-[var(--surf)] px-4 pb-3 pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
                  {formatDayHeading(year, month, selectedDay, todayDayInMonth)}
                </h2>
                <span className="text-[13px] text-[var(--mut)]">
                  {dayTransactions.length === 1
                    ? '1 movimiento'
                    : `${dayTransactions.length} movimientos`}
                </span>
              </div>

              <div className="my-3 border-t-[1.5px] border-dashed border-[var(--line)]" />

              {dayTransactions.length === 0 ? (
                <p className="py-3 text-sm text-[var(--mut)]">
                  {activeCategory
                    ? `Sin gastos de ${activeCategory.name} este día.`
                    : 'Este día no registraste movimientos.'}
                </p>
              ) : (
                <div className="space-y-0.5">
                  {dayTransactions.map((tx) => {
                    const cat = tx.categoryId ? categories.get(tx.categoryId) : undefined
                    const acc = accounts.get(tx.accountId)
                    const subtitleParts = [
                      cat?.name && cat.name !== tx.description ? cat.name : null,
                      acc?.name ?? null,
                    ].filter(Boolean)

                    return (
                      <MovementRow
                        key={tx.id}
                        description={tx.description}
                        subtitle={subtitleParts.join(' · ') || undefined}
                        amount={tx.amount}
                        type={tx.type}
                        iconName={cat?.icon ?? 'Repeat'}
                        color={cat?.color ?? 'gray'}
                        badge={tx.msiPurchaseId ? 'MSI' : undefined}
                      />
                    )
                  })}
                </div>
              )}

              <div className="my-3 border-t-[1.5px] border-dashed border-[var(--line)]" />

              <div className="flex items-baseline justify-between font-semibold text-[var(--fg)]">
                <span className="text-sm">Gasto del día</span>
                <span className="text-[20px] tracking-[-0.02em] tabular-nums">
                  {formatMoney(dayExpenseTotal)}
                </span>
              </div>
            </div>
            <div aria-hidden="true" className="budg-receipt-edge" />
          </div>
        </div>
      </div>
    </div>
  )
}
