import type { Account, Cents, MSIPurchase, RecurringTransaction, Transaction } from '@/types'
import { estimateYieldCents } from '@/lib/yield'

export interface ExtraScheduledEventInput {
  date: string
  type: 'loan' | 'card'
  description: string
  merchant?: string | null
  amountCents: Cents
  accountId: string
}

export interface ForecastParams {
  accounts: Account[]
  recurringTransactions: RecurringTransaction[]
  msiPurchases: MSIPurchase[]
  extraScheduledEvents?: ExtraScheduledEventInput[]
  currentDate: string // YYYY-MM-DD
  horizonDays: 30 | 45 | 60 | 90
  discretionaryDailyBurnRateCents?: number
  /** Historical daily spending, including payments already represented by scheduled events. */
  averageDailyExpenseCents?: number
  /** Average historical daily income, added to the realistic trajectory. */
  discretionaryDailyIncomeRateCents?: number
  /** Add expected flat or tiered savings yield as daily inflow. */
  includeYield?: boolean
}

export interface ScheduledForecastEvent {
  id: string
  date: string
  type: 'recurring' | 'msi' | 'loan' | 'card'
  description: string
  merchant: string | null
  amountCents: Cents
  accountId: string
  accountName: string
  projectedBalanceAfterCents: Cents
}

export interface ForecastTimelinePoint {
  date: string
  label: string
  scheduledBalanceCents: Cents
  discretionaryBalanceCents: Cents
}

export interface CashFlowForecast {
  currentDate: string
  horizonDays: number
  startingLiquidBalanceCents: Cents
  projectedScheduledBalanceCents: Cents
  projectedRealisticBalanceCents: Cents
  minScheduledBalanceCents: Cents
  minScheduledDate: string
  minRealisticBalanceCents: Cents
  minRealisticDate: string
  isLiquidityRisk: boolean
  totalRecurringOutflowCents: Cents
  totalMSIOutflowCents: Cents
  totalScheduledOutflowCents: Cents
  totalDiscretionaryBurnCents: Cents
  totalDiscretionaryIncomeCents: Cents
  additionalDailyExpenseCents: Cents
  totalExpectedYieldCents: Cents
  events: ScheduledForecastEvent[]
  timeline: ForecastTimelinePoint[]
}

/** Days in month for UTC dates. */
function daysInMonth(year: number, monthZeroIndexed: number): number {
  return new Date(Date.UTC(year, monthZeroIndexed + 1, 0)).getUTCDate()
}

/** Parse an ISO date YYYY-MM-DD to [year, monthZeroIndexed, day]. */
function parseISODateParts(iso: string): [number, number, number] {
  const [y, m, d] = iso.split('-').map(Number)
  return [y, m - 1, d]
}

/** Format year, month (0-indexed), day as YYYY-MM-DD. */
function formatISODateParts(year: number, monthZeroIndexed: number, day: number): string {
  const y = String(year).padStart(4, '0')
  const m = String(monthZeroIndexed + 1).padStart(2, '0')
  const d = String(day).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Add whole days to an ISO date. */
export function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = parseISODateParts(iso)
  const date = new Date(Date.UTC(y, m, d + days))
  return formatISODateParts(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/** Recent cash-flow averages independent of the stats page's selected date range. */
export function historicalDailyCashFlow(
  transactions: Transaction[],
  accounts: Account[],
  currentDate: string,
  yieldTransactionIds: Set<string> = new Set(),
): { dailyIncomeCents: Cents; dailyExpenseCents: Cents } {
  const from = addDaysISO(currentDate, -89)
  const activeDebitIds = new Set(
    accounts.filter((account) => account.isActive && account.type === 'debit').map((a) => a.id),
  )
  let income = 0
  let expense = 0
  for (const transaction of transactions) {
    if (
      transaction.date < from ||
      transaction.date > currentDate ||
      transaction.affectsBalance === false
    ) {
      continue
    }
    if (
      transaction.type === 'income' &&
      activeDebitIds.has(transaction.accountId) &&
      !yieldTransactionIds.has(transaction.id)
    ) {
      income += transaction.amount
    } else if (transaction.type === 'expense') {
      expense += transaction.amount
    }
  }
  return {
    dailyIncomeCents: Math.round(income / 90),
    dailyExpenseCents: Math.round(expense / 90),
  }
}

/** Add whole months clamped to anchor day of month. */
function addMonthsClamped(
  baseYear: number,
  baseMonthZero: number,
  anchorDay: number,
  monthsToAdd: number,
): string {
  const totalMonths = baseMonthZero + monthsToAdd
  const targetYear = baseYear + Math.floor(totalMonths / 12)
  const targetMonth = ((totalMonths % 12) + 12) % 12
  const maxDay = daysInMonth(targetYear, targetMonth)
  const targetDay = Math.min(anchorDay, maxDay)
  return formatISODateParts(targetYear, targetMonth, targetDay)
}

/** Project occurrence dates of a recurring transaction within [fromDate, toDate]. */
export function projectRecurringOccurrences(
  item: RecurringTransaction,
  fromDate: string,
  toDate: string,
): string[] {
  if (!item.isActive || item.amount <= 0) return []

  const [startYear, startMonth, anchorDay] = parseISODateParts(item.startDate)
  const occurrences: string[] = []

  let cursor = item.nextDate || item.startDate
  if (cursor < fromDate) {
    // Fast-forward cursor to first occurrence on or after fromDate
    const intervalMonths = item.frequency === 'yearly' ? 12 : 1
    let k = 0
    while (cursor < fromDate && k < 1200) {
      k++
      cursor = addMonthsClamped(startYear, startMonth, anchorDay, k * intervalMonths)
    }
  }

  const intervalMonths = item.frequency === 'yearly' ? 12 : 1
  let guard = 0
  while (cursor <= toDate && guard < 120) {
    if (cursor >= fromDate) {
      occurrences.push(cursor)
    }
    const [cYear, cMonth] = parseISODateParts(cursor)
    cursor = addMonthsClamped(cYear, cMonth, anchorDay, intervalMonths)
    guard++
  }

  return occurrences
}

/** Project installments of an active MSI purchase within [fromDate, toDate]. */
export function projectMSIOccurrences(
  purchase: MSIPurchase,
  fromDate: string,
  toDate: string,
): Array<{ date: string; installmentNumber: number }> {
  if (purchase.status !== 'active') return []
  const remainingCount = purchase.installmentCount - purchase.installmentsPaid
  if (remainingCount <= 0) return []

  const anchorDay = parseISODateParts(purchase.startDate)[2]
  const baseDate = purchase.nextInstallmentDate || purchase.startDate
  const [baseYear, baseMonth] = parseISODateParts(baseDate)

  const items: Array<{ date: string; installmentNumber: number }> = []
  for (let i = 0; i < remainingCount; i++) {
    const installmentDate = addMonthsClamped(baseYear, baseMonth, anchorDay, i)
    if (installmentDate >= fromDate && installmentDate <= toDate) {
      items.push({
        date: installmentDate,
        installmentNumber: purchase.installmentsPaid + i + 1,
      })
    }
  }
  return items
}

/** Format date as short Spanish label: "05 oct". */
function formatShortDateLabel(iso: string): string {
  const [y, m, d] = parseISODateParts(iso)
  return new Date(Date.UTC(y, m, d)).toLocaleDateString('es-MX', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
  })
}

/** Project upcoming monthly due dates of an active loan within [fromDate, toDate]. */
export function projectLoanOccurrences(
  loan: {
    status: string
    remainingCents: Cents
    monthlyPaymentCents: Cents
    startDate: string
    dayOfMonth: number
  },
  fromDate: string,
  toDate: string,
): string[] {
  if (loan.status !== 'active' || loan.remainingCents <= 0 || loan.monthlyPaymentCents <= 0) {
    return []
  }
  const [startYear, startMonth] = parseISODateParts(loan.startDate)
  const anchorDay = Math.max(1, Math.min(31, loan.dayOfMonth))
  const occurrences: string[] = []
  let k = 0
  let cursor = addMonthsClamped(startYear, startMonth, anchorDay, k)
  while (cursor < fromDate && k < 1200) {
    k++
    cursor = addMonthsClamped(startYear, startMonth, anchorDay, k)
  }
  let guard = 0
  while (cursor <= toDate && guard < 120) {
    if (cursor >= fromDate) {
      occurrences.push(cursor)
    }
    k++
    cursor = addMonthsClamped(startYear, startMonth, anchorDay, k)
    guard++
  }
  return occurrences
}

/**
 * Computes deterministic cash flow forecast over 30, 45, 60, or 90 days.
 */
export function computeCashFlowForecast({
  accounts,
  recurringTransactions,
  msiPurchases,
  extraScheduledEvents = [],
  currentDate,
  horizonDays,
  discretionaryDailyBurnRateCents = 0,
  averageDailyExpenseCents,
  discretionaryDailyIncomeRateCents = 0,
  includeYield = true,
}: ForecastParams): CashFlowForecast {
  const accountMap = new Map(accounts.map((a) => [a.id, a.name]))

  // Starting liquid cash: active debit accounts in MXN
  const startingLiquidBalanceCents = accounts
    .filter((a) => a.isActive && a.type === 'debit')
    .reduce(
      (sum, a) =>
        sum + (a.balance ?? (a as unknown as { balanceCents?: number }).balanceCents ?? 0),
      0,
    )

  const endDate = addDaysISO(currentDate, horizonDays)

  // 1. Gather all raw events
  interface RawEvent {
    date: string
    type: 'recurring' | 'msi' | 'loan' | 'card'
    description: string
    merchant: string | null
    amountCents: Cents
    accountId: string
  }
  const rawEvents: RawEvent[] = []

  let totalRecurringOutflowCents = 0
  for (const rec of recurringTransactions) {
    if (!rec.isActive) continue
    const dates = projectRecurringOccurrences(rec, currentDate, endDate)
    for (const d of dates) {
      rawEvents.push({
        date: d,
        type: 'recurring',
        description: rec.description,
        merchant: rec.merchant ?? null,
        amountCents: rec.amount,
        accountId: rec.accountId,
      })
      totalRecurringOutflowCents += rec.amount
    }
  }

  let totalMSIOutflowCents = 0
  for (const msi of msiPurchases) {
    if (msi.status !== 'active') continue
    const installments = projectMSIOccurrences(msi, currentDate, endDate)
    for (const inst of installments) {
      const desc = `${msi.description} (${inst.installmentNumber}/${msi.installmentCount})`
      rawEvents.push({
        date: inst.date,
        type: 'msi',
        description: desc,
        merchant: msi.merchant ?? null,
        amountCents: msi.installmentAmount,
        accountId: msi.accountId,
      })
      totalMSIOutflowCents += msi.installmentAmount
    }
  }

  let totalExtraOutflowCents = 0
  for (const extra of extraScheduledEvents) {
    if (extra.amountCents <= 0 || extra.date < currentDate || extra.date > endDate) continue
    rawEvents.push({
      date: extra.date,
      type: extra.type,
      description: extra.description,
      merchant: extra.merchant ?? null,
      amountCents: extra.amountCents,
      accountId: extra.accountId,
    })
    totalExtraOutflowCents += extra.amountCents
  }

  // Sort events chronologically
  rawEvents.sort((a, b) => a.date.localeCompare(b.date))

  // 2. Build daily schedule and timeline points
  const dailyOutflow = new Map<string, number>()
  for (const ev of rawEvents) {
    dailyOutflow.set(ev.date, (dailyOutflow.get(ev.date) ?? 0) + ev.amountCents)
  }

  const timeline: ForecastTimelinePoint[] = []
  let scheduledBalance = startingLiquidBalanceCents
  let realisticBalance = startingLiquidBalanceCents

  let minScheduledBalanceCents = startingLiquidBalanceCents
  let minScheduledDate = currentDate
  let minRealisticBalanceCents = startingLiquidBalanceCents
  let minRealisticDate = currentDate

  // Historical spending already includes bills and installments. Only add
  // spending beyond the scheduled amount, never subtract the same bill twice.
  const totalScheduledOutflowCents =
    totalRecurringOutflowCents + totalMSIOutflowCents + totalExtraOutflowCents
  const scheduledDailyAverage = totalScheduledOutflowCents / horizonDays
  const normalizedBurnRate =
    averageDailyExpenseCents === undefined
      ? Math.max(0, discretionaryDailyBurnRateCents)
      : Math.max(0, Math.round(averageDailyExpenseCents - scheduledDailyAverage))
  const normalizedIncomeRate = Math.max(0, discretionaryDailyIncomeRateCents)
  const yieldAccounts = includeYield
    ? accounts.filter(
        (a) =>
          a.isActive &&
          a.type === 'debit' &&
          ((a.annualYieldBps ?? 0) > 0 ||
            (a.annualYieldTiers?.some((tier) => tier.annualYieldBps > 0) ?? false)),
      )
    : []
  // Same daily-compounding estimate as the backend (store.EstimateYieldCents).
  const yieldThrough = (days: number) =>
    yieldAccounts.reduce(
      (sum, a) =>
        sum + estimateYieldCents(a.balance ?? 0, a.annualYieldBps, days, a.annualYieldTiers),
      0,
    )
  let accruedYield = 0

  for (let day = 0; day <= horizonDays; day++) {
    const date = addDaysISO(currentDate, day)
    const outflow = dailyOutflow.get(date) ?? 0

    scheduledBalance -= outflow
    realisticBalance -= outflow
    if (day > 0) {
      realisticBalance -= normalizedBurnRate
      realisticBalance += normalizedIncomeRate
      const total = yieldThrough(day)
      const yieldToday = total - accruedYield
      accruedYield = total
      scheduledBalance += yieldToday
      realisticBalance += yieldToday
    }

    if (scheduledBalance < minScheduledBalanceCents) {
      minScheduledBalanceCents = scheduledBalance
      minScheduledDate = date
    }
    if (realisticBalance < minRealisticBalanceCents) {
      minRealisticBalanceCents = realisticBalance
      minRealisticDate = date
    }

    timeline.push({
      date,
      label: formatShortDateLabel(date),
      scheduledBalanceCents: scheduledBalance,
      discretionaryBalanceCents: realisticBalance,
    })
  }

  // 3. Attach balance after each event
  let runningBalance = startingLiquidBalanceCents
  const events: ScheduledForecastEvent[] = []
  let eventIdx = 0
  for (const ev of rawEvents) {
    runningBalance -= ev.amountCents
    events.push({
      id: `forecast-event-${eventIdx++}`,
      date: ev.date,
      type: ev.type,
      description: ev.description,
      merchant: ev.merchant,
      amountCents: ev.amountCents,
      accountId: ev.accountId,
      accountName: accountMap.get(ev.accountId) ?? 'Cuenta',
      projectedBalanceAfterCents: runningBalance,
    })
  }

  const totalDiscretionaryBurnCents = normalizedBurnRate * horizonDays
  const totalDiscretionaryIncomeCents = normalizedIncomeRate * horizonDays

  return {
    currentDate,
    horizonDays,
    startingLiquidBalanceCents,
    projectedScheduledBalanceCents: scheduledBalance,
    projectedRealisticBalanceCents: realisticBalance,
    minScheduledBalanceCents,
    minScheduledDate,
    minRealisticBalanceCents,
    minRealisticDate,
    isLiquidityRisk: minScheduledBalanceCents < 0 || minRealisticBalanceCents < 0,
    totalRecurringOutflowCents,
    totalMSIOutflowCents,
    totalScheduledOutflowCents,
    totalDiscretionaryBurnCents,
    totalDiscretionaryIncomeCents,
    additionalDailyExpenseCents: normalizedBurnRate,
    totalExpectedYieldCents: accruedYield,
    events,
    timeline,
  }
}

/** Sample timeline points evenly so SVG charts render readable labels without crowding. */
export function sampleForecastTimeline(
  timeline: ForecastTimelinePoint[],
  maxPoints = 11,
): ForecastTimelinePoint[] {
  if (timeline.length <= maxPoints) return timeline
  const result: ForecastTimelinePoint[] = []
  const step = (timeline.length - 1) / (maxPoints - 1)
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.min(Math.round(i * step), timeline.length - 1)
    const point = timeline[idx]
    if (!result.some((p) => p.date === point.date)) {
      result.push(point)
    }
  }
  return result
}
