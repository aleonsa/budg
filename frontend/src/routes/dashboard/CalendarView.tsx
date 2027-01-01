import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon, TrendingUp, Plus } from 'lucide-react'
import { Card, Button } from '@/components/ui'
import { Amount } from '@/components/common/Amount'
import { CategoryIcon } from '@/components/common/CategoryIcon'
import { formatMoney, formatMoneyCompact } from '@/lib/format'
import { capitalizeFirst } from '@/lib/date'
import { cn } from '@/lib/utils'
import type { Category, Cents, Transaction, TransactionType } from '@/types'

const WEEKDAYS = ['DOM', 'LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB']

const monthFormatter = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
  year: 'numeric',
})

const dateFormatterFull = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

function formatMonthLabel(date: Date): string {
  const formatted = monthFormatter.format(date)
  return formatted.charAt(0).toUpperCase() + formatted.slice(1)
}

function formatDayFullLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const formatted = dateFormatterFull.format(date)
  return formatted.charAt(0).toUpperCase() + formatted.slice(1)
}

function toLocalDateStr(year: number, monthIndex: number, day: number): string {
  const y = String(year)
  const m = String(monthIndex + 1).padStart(2, '0')
  const d = String(day).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export interface CalendarViewProps {
  transactions: Transaction[]
  categories: Map<string, Category>
  initialDate?: Date
  /** Optional controlled month synced with parent (e.g. Inicio month selector). */
  monthDate?: Date
  onMonthChange?: (date: Date) => void
  onAddTransactionForDate?: (dateStr: string, type?: TransactionType) => void
}

export function CalendarView({
  transactions,
  categories,
  initialDate,
  monthDate,
  onMonthChange,
  onAddTransactionForDate,
}: CalendarViewProps) {
  const [uncontrolledDate, setUncontrolledDate] = useState(
    () => monthDate ?? initialDate ?? new Date(),
  )
  const currentDate = monthDate ?? uncontrolledDate
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const init = monthDate ?? initialDate ?? new Date()
    return toLocalDateStr(init.getFullYear(), init.getMonth(), init.getDate())
  })

  const year = currentDate.getFullYear()
  const month = currentDate.getMonth()

  const monthLabel = formatMonthLabel(currentDate)

  // Navigate months
  const updateMonth = (next: Date) => {
    if (onMonthChange) onMonthChange(next)
    else setUncontrolledDate(next)
  }

  const handlePrevMonth = () => {
    updateMonth(new Date(year, month - 1, 1))
  }

  const handleNextMonth = () => {
    updateMonth(new Date(year, month + 1, 1))
  }

  // Days calculations for calendar grid
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const firstDayOfWeek = new Date(year, month, 1).getDay() // 0 = Sunday

  // Group transactions for current month
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`

  const monthTransactions = useMemo(() => {
    return transactions.filter((tx) => tx.date.startsWith(monthPrefix))
  }, [transactions, monthPrefix])

  // Aggregate metrics
  const totals = useMemo(() => {
    let income: Cents = 0
    let expense: Cents = 0
    let savings: Cents = 0

    for (const tx of monthTransactions) {
      if (tx.type === 'income') {
        income += tx.amount
      } else if (tx.type === 'expense') {
        expense += tx.amount
      } else if (tx.type === 'transfer') {
        savings += tx.amount
      }
    }

    const netBalance = income - expense

    // Prom. diario = total expense / days elapsed in month
    const now = new Date()
    let daysElapsed = daysInMonth
    if (now.getFullYear() === year && now.getMonth() === month) {
      daysElapsed = Math.max(1, Math.min(now.getDate(), daysInMonth))
    }

    const dailyAvgExpense = daysElapsed > 0 ? Math.round(expense / daysElapsed) : 0

    return {
      income,
      expense,
      savings,
      netBalance,
      dailyAvgExpense,
    }
  }, [monthTransactions, year, month, daysInMonth])

  // Day map: 'YYYY-MM-DD' -> { expenses: Cents, income: Cents, savings: Cents, txs: Transaction[] }
  const dayMap = useMemo(() => {
    const map = new Map<
      string,
      { expense: Cents; income: Cents; savings: Cents; txs: Transaction[] }
    >()

    for (const tx of monthTransactions) {
      const entry = map.get(tx.date) ?? { expense: 0, income: 0, savings: 0, txs: [] }
      if (tx.type === 'expense') entry.expense += tx.amount
      else if (tx.type === 'income') entry.income += tx.amount
      else if (tx.type === 'transfer') entry.savings += tx.amount
      entry.txs.push(tx)
      map.set(tx.date, entry)
    }

    return map
  }, [monthTransactions])

  // Identify "Mayor gasto" date
  const highestExpenseDate = useMemo(() => {
    let maxDate: string | null = null
    let maxAmount: Cents = 0

    for (const [dateStr, data] of dayMap.entries()) {
      if (data.expense > maxAmount) {
        maxAmount = data.expense
        maxDate = dateStr
      }
    }

    return maxDate
  }, [dayMap])

  // Transactions for selected day
  const selectedDayData = dayMap.get(selectedDate)
  const selectedDayTxs = selectedDayData?.txs ?? []

  return (
    <div className="space-y-2.5">
      {/* 1. Compact Month Navigator + Metrics Summary in a single surface card */}
      <Card className="rounded-[20px] border-0 bg-[var(--surf)] p-2.5 sm:p-3">
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 rounded-full bg-[var(--ctrl)] text-[var(--fg)] hover:bg-[var(--seg)]"
            onClick={handlePrevMonth}
            aria-label="Mes anterior"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>

          <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--fg)]">
            <CalendarIcon className="h-4 w-4 text-[var(--pos)]" aria-hidden="true" />
            <span>{capitalizeFirst(monthLabel)}</span>
          </div>

          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 rounded-full bg-[var(--ctrl)] text-[var(--fg)] hover:bg-[var(--seg)]"
            onClick={handleNextMonth}
            aria-label="Mes siguiente"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        {/* Top metrics row: Gastos, Ingresos, Ahorro */}
        <div className="mt-2 grid grid-cols-3 gap-1 border-t border-[var(--line)]/60 pt-2 text-center divide-x divide-[var(--line)]/60">
          <div className="min-w-0 px-1">
            <p className="text-[10px] font-medium uppercase tracking-wide text-[var(--mut)]">
              Gastos
            </p>
            <p className="mt-0.5 truncate text-xs font-semibold tabular-nums text-[var(--neg)] sm:text-sm">
              {formatMoney(-totals.expense)}
            </p>
          </div>

          <div className="min-w-0 px-1">
            <p className="text-[10px] font-medium uppercase tracking-wide text-[var(--mut)]">
              Ingresos
            </p>
            <p className="mt-0.5 truncate text-xs font-semibold tabular-nums text-[var(--pos)] sm:text-sm">
              +{formatMoney(totals.income)}
            </p>
          </div>

          <div className="min-w-0 px-1">
            <p className="text-[10px] font-medium uppercase tracking-wide text-[var(--mut)]">
              Ahorro
            </p>
            <p className="mt-0.5 truncate text-xs font-semibold tabular-nums text-[var(--ciri)] sm:text-sm">
              {formatMoney(totals.savings)}
            </p>
          </div>
        </div>

        {/* Bottom compact inline row: Balance, Prom. diario */}
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <div className="flex items-center justify-between gap-1.5 rounded-xl bg-[var(--bg)] px-2.5 py-1.5">
            <span className="text-[11px] font-medium text-[var(--mut)]">Balance</span>
            <span className="flex min-w-0 items-center gap-1">
              <TrendingUp className="h-3 w-3 shrink-0 text-[var(--pos)]" aria-hidden="true" />
              <span
                className={cn(
                  'truncate text-xs font-semibold tabular-nums',
                  totals.netBalance >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]',
                )}
              >
                {totals.netBalance >= 0 ? '+' : ''}
                {formatMoney(totals.netBalance)}
              </span>
            </span>
          </div>

          <div className="flex items-center justify-between gap-1.5 rounded-xl bg-[var(--bg)] px-2.5 py-1.5">
            <span className="text-[11px] font-medium text-[var(--mut)]">Prom. diario</span>
            <span className="truncate text-xs font-semibold tabular-nums text-[var(--neg)]">
              {formatMoney(-totals.dailyAvgExpense)}
            </span>
          </div>
        </div>
      </Card>

      {/* 2. Compact Calendar Grid Card */}
      <Card className="rounded-[20px] border-0 bg-[var(--surf)] p-2.5 sm:p-3.5">
        {/* Days of week header */}
        <div className="mb-1 grid grid-cols-7 gap-0.5 text-center text-[10px] font-semibold uppercase tracking-wider text-[var(--mut)]">
          {WEEKDAYS.map((day) => (
            <div key={day} className="py-0.5">
              {day}
            </div>
          ))}
        </div>

        {/* Calendar days grid — >=44px cells with tight internal vertical density */}
        <div className="grid grid-cols-7 gap-0.5 text-center sm:gap-1">
          {/* Empty padding slots before 1st day of month */}
          {Array.from({ length: firstDayOfWeek }).map((_, idx) => (
            <div key={`empty-${idx}`} className="h-11 sm:h-12" />
          ))}

          {/* Month day slots */}
          {Array.from({ length: daysInMonth }).map((_, idx) => {
            const dayNum = idx + 1
            const dateStr = toLocalDateStr(year, month, dayNum)
            const dayInfo = dayMap.get(dateStr)

            const isSelected = selectedDate === dateStr
            const isHighestExpense = highestExpenseDate === dateStr && (dayInfo?.expense ?? 0) > 0

            const hasExpense = (dayInfo?.expense ?? 0) > 0
            const hasIncome = (dayInfo?.income ?? 0) > 0
            const hasSavings = (dayInfo?.savings ?? 0) > 0

            // Amount sub-label to display under day number
            const displayAmount = dayInfo
              ? dayInfo.expense > 0
                ? dayInfo.expense
                : dayInfo.income > 0
                  ? dayInfo.income
                  : dayInfo.savings
              : 0

            return (
              <button
                key={dateStr}
                type="button"
                onClick={() => setSelectedDate(dateStr)}
                className={cn(
                  'relative flex h-11 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-0.5 transition-colors sm:h-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]',
                  isSelected
                    ? 'bg-[var(--ctrl)] ring-1 ring-[var(--line)]'
                    : 'hover:bg-[var(--bg)] active:bg-[var(--ctrl)]',
                )}
              >
                {/* Day Number Circle */}
                <span
                  className={cn(
                    'flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-medium leading-none transition-all',
                    isSelected
                      ? 'bg-[var(--pos)] font-semibold text-[var(--inv)] shadow-xs'
                      : isHighestExpense
                        ? 'border-2 border-[var(--neg)] font-semibold text-[var(--neg)]'
                        : 'text-[var(--fg)]',
                  )}
                >
                  {dayNum}
                </span>

                {/* Sub-label Amount */}
                {displayAmount > 0 && (
                  <span
                    className={cn(
                      'max-w-full truncate text-[9px] font-semibold leading-none tabular-nums sm:text-[10px]',
                      isHighestExpense
                        ? 'text-[var(--neg)]'
                        : dayInfo?.expense
                          ? 'text-[var(--mut)]'
                          : dayInfo?.income
                            ? 'text-[var(--pos)]'
                            : 'text-[var(--ciri)]',
                    )}
                  >
                    {formatMoneyCompact(displayAmount)}
                  </span>
                )}

                {/* Category/Type colored dot indicators */}
                {(hasExpense || hasIncome || hasSavings) && (
                  <div className="flex h-1 items-center justify-center gap-0.5">
                    {hasExpense && <span className="h-1 w-1 rounded-full bg-[var(--neg)]" />}
                    {hasIncome && <span className="h-1 w-1 rounded-full bg-[var(--pos)]" />}
                    {hasSavings && <span className="h-1 w-1 rounded-full bg-[var(--cirv)]" />}
                  </div>
                )}
              </button>
            )
          })}
        </div>

        {/* Legend at bottom of calendar card */}
        <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-[var(--line)]/60 pt-2 text-[11px] text-[var(--mut)]">
          <div className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[var(--neg)]" />
            <span>Gastos</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[var(--pos)]" />
            <span>Ingresos</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[var(--cirv)]" />
            <span>Ahorro</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-[var(--neg)]" />
            <span>Mayor gasto</span>
          </div>
        </div>
      </Card>

      {/* 3. Selected Day Movements Detail Card */}
      <Card className="space-y-2.5 rounded-[20px] border-0 bg-[var(--surf)] p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-[var(--fg)]">
              {capitalizeFirst(formatDayFullLabel(selectedDate))}
            </p>
            <p className="text-xs text-[var(--mut)]">
              {selectedDayTxs.length} {selectedDayTxs.length === 1 ? 'movimiento' : 'movimientos'}
            </p>
          </div>

          {onAddTransactionForDate && (
            <Button
              size="sm"
              variant="outline"
              className="min-h-[44px] gap-1.5 rounded-full px-3.5 text-xs"
              onClick={() => onAddTransactionForDate(selectedDate)}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Agregar</span>
            </Button>
          )}
        </div>

        {selectedDayTxs.length === 0 ? (
          <p className="rounded-[14px] bg-[var(--ctrl)]/60 p-3 text-center text-xs text-[var(--mut)]">
            Sin movimientos registrados este día.
          </p>
        ) : (
          <div className="space-y-2 divide-y divide-[var(--line)]/50">
            {selectedDayTxs.map((tx) => {
              const category = tx.categoryId ? categories.get(tx.categoryId) : undefined
              const isIncome = tx.type === 'income'
              const isExpense = tx.type === 'expense'

              return (
                <div
                  key={tx.id}
                  className="pt-2 first:pt-0 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CategoryIcon
                      name={category?.icon ?? 'Repeat'}
                      color={category?.color ?? 'gray'}
                      className="h-8 w-8 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">
                        {tx.description}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {tx.merchant ??
                          (isIncome ? 'Ingreso' : isExpense ? 'Gasto' : 'Transferencia')}
                      </p>
                    </div>
                  </div>

                  <Amount
                    value={isIncome ? tx.amount : -tx.amount}
                    signed
                    size="sm"
                    className={cn(
                      'shrink-0 font-medium',
                      isIncome
                        ? 'text-[hsl(var(--color-green))]'
                        : isExpense
                          ? 'text-[hsl(var(--color-red))]'
                          : 'text-foreground',
                    )}
                  />
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )
}
