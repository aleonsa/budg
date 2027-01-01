import { useRef, type PointerEvent } from 'react'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { MovementRow } from '@/components/common/MovementRow'
import { categoryPalette } from '@/lib/colors'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { AccentColor, Account, Category, Cents, Transaction } from '@/types'

export const UNCATEGORIZED_KEY = '__uncategorized__'

export interface DailyCategoryChip {
  categoryId: string
  name: string
  icon: string
  color: AccentColor
  amount: Cents
}

interface DailySpendingViewProps {
  year: number
  month: number // 0-indexed
  daysInMonth: number
  maxSelectableDay: number
  selectedDay: number
  /** Today's day number if viewing the current month, null for past/future months. */
  todayDayInMonth: number | null
  transactions: readonly Transaction[]
  categories: ReadonlyMap<string, Category>
  accounts: ReadonlyMap<string, Account>
  categoryChips: readonly DailyCategoryChip[]
  selectedCategoryId: string | null
  onSelectDay: (day: number) => void
  onToggleCategory: (categoryId: string) => void
}

const WEEKDAYS_ES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const MAX_BAR_STACK_PX = 124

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

function resolveCategoryKey(
  categoryId: string | null,
  categories: ReadonlyMap<string, Category>,
): string {
  return categoryId && categories.has(categoryId) ? categoryId : UNCATEGORIZED_KEY
}

function computeCappedSegments(
  rawSegments: Array<{ key: string; amount: Cents; color: string }>,
  maxDaySpend: Cents,
): { gapPx: number; segments: Array<{ key: string; height: number; color: string }> } {
  if (rawSegments.length === 0 || maxDaySpend <= 0) {
    return { gapPx: 2, segments: [] }
  }

  const gapPx = rawSegments.length > 10 ? 0 : rawSegments.length > 6 ? 1 : 2
  const totalGap = gapPx * rawSegments.length
  const availablePx = Math.max(rawSegments.length, MAX_BAR_STACK_PX - totalGap)
  const floorPx = rawSegments.length > 8 ? 2 : 4

  const heights = rawSegments.map((seg) =>
    Math.max(floorPx, Math.round((seg.amount / maxDaySpend) * availablePx)),
  )
  const sumHeights = heights.reduce((sum, h) => sum + h, 0)

  const scaledHeights =
    sumHeights > availablePx
      ? heights.map((h) => Math.max(1, Math.floor((h / sumHeights) * availablePx)))
      : heights

  return {
    gapPx,
    segments: rawSegments.map((seg, i) => ({
      key: seg.key,
      height: scaledHeights[i],
      color: seg.color,
    })),
  }
}

export function DailySpendingView({
  year,
  month,
  daysInMonth,
  maxSelectableDay,
  selectedDay,
  todayDayInMonth,
  transactions,
  categories,
  accounts,
  categoryChips,
  selectedCategoryId,
  onSelectDay,
  onToggleCategory,
}: DailySpendingViewProps) {
  const draggingRef = useRef(false)
  const clampedMaxDay = Math.max(1, Math.min(daysInMonth, maxSelectableDay))
  const clampedSelectedDay = Math.min(clampedMaxDay, Math.max(1, selectedDay))

  // Group daily expenses by day -> normalized category key -> cents
  const byDay = new Map<number, Map<string, Cents>>()
  for (const tx of transactions) {
    if (tx.type !== 'expense') continue
    const dayNum = Number(tx.date.slice(8, 10))
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > clampedMaxDay) continue
    const key = resolveCategoryKey(tx.categoryId, categories)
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

  const orderedCategoryIds = categoryChips.map((item) => item.categoryId)
  if (!orderedCategoryIds.includes(UNCATEGORIZED_KEY)) {
    orderedCategoryIds.push(UNCATEGORIZED_KEY)
  }

  const scrubFromPointer = (event: PointerEvent<HTMLInputElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const nextDay = Math.min(clampedMaxDay, Math.max(1, Math.floor(ratio * clampedMaxDay) + 1))
    onSelectDay(nextDay)
  }

  const selectedDayPrefix = `${year}-${String(month + 1).padStart(2, '0')}-${String(clampedSelectedDay).padStart(2, '0')}`
  const dayTransactions = transactions
    .filter((tx) => {
      if (tx.date !== selectedDayPrefix) return false
      if (selectedCategoryId) {
        return (
          tx.type === 'expense' &&
          resolveCategoryKey(tx.categoryId, categories) === selectedCategoryId
        )
      }
      return true
    })
    .slice()
    .reverse()

  const dayExpenseTotal = dayTransactions
    .filter((tx) => tx.type === 'expense')
    .reduce((sum, tx) => sum + tx.amount, 0)

  const activeChip = selectedCategoryId
    ? categoryChips.find((chip) => chip.categoryId === selectedCategoryId)
    : undefined
  const dayHeading = formatDayHeading(year, month, clampedSelectedDay, todayDayInMonth)
  const pillPercent = daysInMonth > 1 ? ((clampedSelectedDay - 1) / (daysInMonth - 1)) * 100 : 0

  return (
    <div className="space-y-3">
      {/* Interactive Stacked-Bar Daily Scrubber */}
      <div className="relative h-[168px] rounded-2xl focus-within:ring-2 focus-within:ring-[var(--fg)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--bg)]">
        <div
          aria-hidden="true"
          data-testid="daily-bars"
          className="flex h-[136px] items-end gap-[3px] overflow-hidden px-0.5"
        >
          {Array.from({ length: daysInMonth }, (_, index) => {
            const dayNum = index + 1
            const dayMap = byDay.get(dayNum)
            const isFuture = todayDayInMonth !== null && dayNum > todayDayInMonth
            const isAfterSelected = dayNum > clampedSelectedDay && !isFuture

            const rawSegments = dayMap
              ? orderedCategoryIds
                  .map((catId) => {
                    const amount = dayMap.get(catId) ?? 0
                    if (amount <= 0) return null
                    if (selectedCategoryId && selectedCategoryId !== catId) return null
                    const cat = categories.get(catId)
                    const color = categoryPalette(cat?.color ?? 'gray').vivid
                    return { key: catId, amount, color }
                  })
                  .filter((seg): seg is { key: string; amount: Cents; color: string } =>
                    Boolean(seg),
                  )
              : []

            const { gapPx, segments } = computeCappedSegments(rawSegments, maxDaySpend)

            return (
              <div
                key={dayNum}
                data-day={dayNum}
                className={cn(
                  'flex flex-1 flex-col-reverse items-stretch transition-opacity duration-150 motion-reduce:transition-none',
                  isAfterSelected ? 'opacity-25' : 'opacity-100',
                )}
              >
                <div
                  className="h-[3px] shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      dayNum === clampedSelectedDay
                        ? 'var(--fg)'
                        : isFuture
                          ? 'var(--track)'
                          : 'var(--line)',
                  }}
                />
                {segments.map((seg) => (
                  <div
                    key={seg.key}
                    data-bar-seg="true"
                    className="shrink-0 rounded-[3px] transition-[height] duration-300 motion-reduce:transition-none"
                    style={{
                      height: `${seg.height}px`,
                      marginBottom: `${gapPx}px`,
                      backgroundColor: seg.color,
                    }}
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
            {clampedSelectedDay}
          </span>
        </div>

        <input
          type="range"
          min={1}
          max={clampedMaxDay}
          value={clampedSelectedDay}
          aria-label="Día del mes"
          aria-valuetext={`${dayHeading}, gasto del día ${formatMoney(dayExpenseTotal)}`}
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
          className="absolute inset-y-0 left-0 m-0 h-full cursor-ew-resize opacity-0"
          style={{
            width: `${(clampedMaxDay / daysInMonth) * 100}%`,
            touchAction: 'pan-y',
          }}
        />
      </div>

      {/* Category Filter Chips (includes "Sin categoría" when present) */}
      {categoryChips.length > 0 && (
        <div
          role="group"
          aria-label="Filtrar por categoría"
          className="scrollbar-hide -mx-3 flex gap-2 overflow-x-auto px-3 py-0.5"
        >
          {categoryChips.map((chip) => {
            const active = selectedCategoryId === chip.categoryId
            return (
              <button
                key={chip.categoryId}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleCategory(chip.categoryId)}
                className={cn(
                  'inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-[13px] font-semibold transition-colors',
                  active
                    ? 'bg-[var(--fg)] text-[var(--inv)]'
                    : 'bg-[var(--surf)] text-[var(--fg)] hover:bg-[var(--ctrl)]',
                )}
              >
                <CategoryAvatar name={chip.icon} color={chip.color} size="sm" />
                <span className="whitespace-nowrap">{chip.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Printed Receipt Card for Selected Day */}
      <div>
        <div aria-hidden="true" className="h-2 rounded-full bg-[var(--slot)]" />
        <div className="-mt-1 overflow-hidden px-1.5 pb-1.5">
          <div
            key={`${selectedDayPrefix}-${selectedCategoryId ?? 'all'}`}
            className="budg-anim-swap drop-shadow-[0_6px_12px_var(--sh)]"
          >
            <div className="bg-[var(--surf)] px-4 pb-3 pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
                  {dayHeading}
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
                  {activeChip
                    ? `Sin gastos de ${activeChip.name} este día.`
                    : 'Este día no registraste movimientos.'}
                </p>
              ) : (
                <div className="space-y-0.5">
                  {dayTransactions.map((tx) => {
                    const cat = tx.categoryId ? categories.get(tx.categoryId) : undefined
                    const acc = accounts.get(tx.accountId)
                    const targetAcc = tx.transferToAccountId
                      ? accounts.get(tx.transferToAccountId)
                      : undefined
                    const isTransfer = tx.type === 'transfer'
                    const merchantText =
                      tx.merchant?.trim() &&
                      tx.merchant.trim().toLowerCase() !== tx.description.trim().toLowerCase()
                        ? tx.merchant.trim()
                        : null

                    const subtitleParts = isTransfer
                      ? [
                          acc && targetAcc
                            ? `${acc.name} → ${targetAcc.name}`
                            : (acc?.name ?? null),
                          merchantText,
                          'No cuenta como gasto',
                        ].filter(Boolean)
                      : [
                          cat?.name && cat.name !== tx.description ? cat.name : null,
                          merchantText,
                          acc?.name ?? null,
                        ].filter(Boolean)

                    return (
                      <MovementRow
                        key={tx.id}
                        description={tx.description}
                        subtitle={subtitleParts.join(' · ') || undefined}
                        amount={tx.amount}
                        type={tx.type}
                        iconName={isTransfer ? 'Repeat' : (cat?.icon ?? 'Tag')}
                        color={isTransfer ? 'gray' : (cat?.color ?? 'gray')}
                        badge={tx.msiPurchaseId ? 'MSI' : isTransfer ? 'Entre cuentas' : undefined}
                        className={isTransfer ? 'opacity-80' : undefined}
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
