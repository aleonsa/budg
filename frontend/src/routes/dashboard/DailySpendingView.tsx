import { useRef, type CSSProperties, type PointerEvent } from 'react'
import { CategoryAvatar, CategoryIcon } from '@/components/common/CategoryIcon'
import { MovementRow } from '@/components/common/MovementRow'
import { categoryPalette } from '@/lib/colors'
import { formatMoney, formatMoneyWhole } from '@/lib/format'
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
  /** When false, the caller renders DayReceiptCard separately (e.g., desktop aside). */
  renderReceipt?: boolean
}

export interface DayReceiptCardProps {
  year: number
  month: number // 0-indexed
  daysInMonth: number
  maxSelectableDay: number
  selectedDay: number
  todayDayInMonth: number | null
  transactions: readonly Transaction[]
  categories: ReadonlyMap<string, Category>
  accounts: ReadonlyMap<string, Account>
  categoryChips: readonly DailyCategoryChip[]
  selectedCategoryId: string | null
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

export function DayReceiptCard({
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
}: DayReceiptCardProps) {
  const clampedMaxDay = Math.max(1, Math.min(daysInMonth, maxSelectableDay))
  const clampedSelectedDay = Math.min(clampedMaxDay, Math.max(1, selectedDay))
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

  return (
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
                        acc && targetAcc ? `${acc.name} → ${targetAcc.name}` : (acc?.name ?? null),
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
  )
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
  renderReceipt = true,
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
    const nextDay = Math.min(clampedMaxDay, Math.max(1, Math.floor(ratio * daysInMonth) + 1))
    // Keep native range input DOM value synced with the bar-mapped day even when React state is unchanged.
    event.currentTarget.value = String(nextDay)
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

  const dayHeading = formatDayHeading(year, month, clampedSelectedDay, todayDayInMonth)
  const pillPercent = daysInMonth > 1 ? ((clampedSelectedDay - 1) / (daysInMonth - 1)) * 100 : 0

  return (
    <div className="space-y-3 lg:space-y-6">
      {/* Interactive Stacked-Bar Daily Scrubber */}
      <div className="relative h-[168px] rounded-2xl focus-within:ring-2 focus-within:ring-[var(--fg)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--bg)] lg:h-[236px]">
        <div
          aria-hidden="true"
          data-testid="daily-bars"
          className="flex h-[136px] items-end gap-[3px] overflow-hidden px-0.5 lg:h-[204px] lg:gap-[6px]"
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
                    className="shrink-0 rounded-[3px] transition-[height] duration-300 motion-reduce:transition-none lg:!h-[var(--seg-h)] lg:rounded-[4px]"
                    style={
                      {
                        height: `${seg.height}px`,
                        '--seg-h': `${Math.round(seg.height * 1.5)}px`,
                        marginBottom: `${gapPx}px`,
                        backgroundColor: seg.color,
                      } as CSSProperties
                    }
                  />
                ))}
              </div>
            )
          })}
        </div>

        {/* Mobile Day Scale + Active Day Pill */}
        <div
          aria-hidden="true"
          className="relative mt-1.5 h-6 text-[12px] font-medium tabular-nums text-[var(--mut)] lg:hidden"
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

        {/* Desktop Day Numbers Strip (1..daysInMonth) */}
        <div aria-hidden="true" className="mt-2 hidden gap-[6px] px-0.5 lg:flex">
          {Array.from({ length: daysInMonth }, (_, index) => {
            const dayNum = index + 1
            const isSelected = dayNum === clampedSelectedDay
            return (
              <span
                key={dayNum}
                className={cn(
                  'min-w-0 flex-1 rounded-[7px] text-center text-[11px] font-medium leading-[22px] tabular-nums',
                  isSelected
                    ? 'bg-[var(--fg)] font-semibold text-[var(--inv)]'
                    : 'text-[var(--mut)]',
                )}
              >
                {dayNum}
              </span>
            )
          })}
        </div>

        <input
          type="range"
          min={1}
          max={clampedMaxDay}
          value={clampedSelectedDay}
          aria-label="Día del mes"
          aria-valuetext={`${dayHeading}, gasto del día ${formatMoney(dayExpenseTotal)}`}
          onChange={(event) => {
            if (draggingRef.current) {
              event.currentTarget.value = String(clampedSelectedDay)
              return
            }
            onSelectDay(Number(event.target.value))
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
          onPointerUp={(event) => {
            draggingRef.current = false
            event.currentTarget.value = String(clampedSelectedDay)
          }}
          onPointerCancel={(event) => {
            draggingRef.current = false
            event.currentTarget.value = String(clampedSelectedDay)
          }}
          className="absolute inset-0 m-0 h-full w-full cursor-ew-resize opacity-0"
          style={{
            touchAction: 'pan-y',
          }}
        />
      </div>

      {/* Category Filter Chips (mobile) / Tinted Category Tiles (desktop) */}
      {categoryChips.length > 0 && (
        <div
          role="group"
          aria-label="Filtrar por categoría"
          className="scrollbar-hide -mx-3 flex gap-2 overflow-x-auto px-3 py-0.5 lg:mx-0 lg:grid lg:grid-cols-3 lg:gap-2.5 lg:overflow-visible lg:px-0 xl:grid-cols-4"
        >
          {categoryChips.map((chip) => {
            const active = selectedCategoryId === chip.categoryId
            const palette = categoryPalette(chip.color)
            const tileStyle = {
              '--tile-bg': palette.soft,
              '--tile-ink': palette.ink,
            } as CSSProperties
            return (
              <button
                key={chip.categoryId}
                type="button"
                aria-label={chip.name}
                aria-pressed={active}
                onClick={() => onToggleCategory(chip.categoryId)}
                style={tileStyle}
                className={cn(
                  'inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-[13px] font-semibold transition-colors',
                  'lg:h-[116px] lg:w-full lg:flex-col lg:items-start lg:justify-between lg:gap-0 lg:rounded-[20px] lg:p-4 lg:text-left',
                  active
                    ? 'bg-[var(--fg)] text-[var(--inv)] lg:bg-[var(--tile-bg)] lg:text-[var(--tile-ink)] lg:ring-2 lg:ring-[var(--fg)] lg:ring-offset-2 lg:ring-offset-[var(--bg)]'
                    : 'bg-[var(--surf)] text-[var(--fg)] hover:bg-[var(--ctrl)] lg:bg-[var(--tile-bg)] lg:text-[var(--tile-ink)] lg:hover:brightness-[0.97]',
                )}
              >
                <CategoryAvatar
                  name={chip.icon}
                  color={chip.color}
                  size="sm"
                  className="lg:hidden"
                />
                <CategoryIcon name={chip.icon} className="hidden h-5 w-5 shrink-0 lg:block" />
                <span className="lg:mt-auto lg:block lg:w-full lg:min-w-0">
                  <span className="whitespace-nowrap lg:block lg:truncate lg:text-[13px] lg:font-medium">
                    {chip.name}
                  </span>
                  <span className="hidden lg:block lg:text-[20px] lg:font-semibold lg:tracking-[-0.02em] lg:tabular-nums">
                    {formatMoneyWhole(chip.amount)}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {renderReceipt && (
        <DayReceiptCard
          year={year}
          month={month}
          daysInMonth={daysInMonth}
          maxSelectableDay={maxSelectableDay}
          selectedDay={selectedDay}
          todayDayInMonth={todayDayInMonth}
          transactions={transactions}
          categories={categories}
          accounts={accounts}
          categoryChips={categoryChips}
          selectedCategoryId={selectedCategoryId}
        />
      )}
    </div>
  )
}
