import type { Account, Category, Transaction, TransactionType } from '@/types'

export type ExportRange = 'month' | '3m' | 'all'

const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  transfer: 'Transferencia',
}

function sanitizeCsvCell(raw: string): string {
  const safe = /^(?:[=+\-@\t\r\n|]|\s+[=+\-@|])/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

function formatIsoParts(year: number, monthOneBased: number, day: number): string {
  return `${year}-${String(monthOneBased).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function getDateBounds(
  range: ExportRange,
  todayStr: string,
): { start: string | null; end: string | null } {
  if (range === 'all') return { start: null, end: null }
  const [year, month, day] = todayStr.split('-').map(Number)
  if (range === 'month') {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    return {
      start: formatIsoParts(year, month, 1),
      end: formatIsoParts(year, month, lastDay),
    }
  }
  // Subtract 3 calendar months clamping day to last day of target month (e.g. May 31 -> Feb 28)
  const totalMonths = year * 12 + (month - 1) - 3
  const targetYear = Math.floor(totalMonths / 12)
  const targetMonthOneBased = (totalMonths % 12) + 1
  const lastDay = new Date(Date.UTC(targetYear, targetMonthOneBased, 0)).getUTCDate()
  return {
    start: formatIsoParts(targetYear, targetMonthOneBased, Math.min(day, lastDay)),
    end: todayStr,
  }
}

export function buildTransactionsCsv(
  transactions: Transaction[],
  accounts: Account[],
  categories: Category[],
  range: ExportRange,
  todayStr: string,
): { csv: string; count: number } {
  const accountMap = new Map(accounts.map((a) => [a.id, a]))
  const categoryMap = new Map(categories.map((c) => [c.id, c.name]))
  const { start, end } = getDateBounds(range, todayStr)

  const filtered = [...transactions]
    .filter((tx) => (start ? tx.date >= start : true) && (end ? tx.date <= end : true))
    .sort((a, b) => b.date.localeCompare(a.date))

  const header = 'Fecha,Tipo,Descripción,Comercio,Categoría,Cuenta,Cuenta destino,Monto,Moneda'
  const rows = filtered.map((tx) => {
    const account = accountMap.get(tx.accountId)
    const destAccount = tx.transferToAccountId ? accountMap.get(tx.transferToAccountId) : undefined
    const categoryName = tx.categoryId ? (categoryMap.get(tx.categoryId) ?? '') : ''
    const amountPesos = (tx.amount / 100).toFixed(2)
    return [
      tx.date,
      TRANSACTION_TYPE_LABELS[tx.type],
      sanitizeCsvCell(tx.description),
      sanitizeCsvCell(tx.merchant ?? ''),
      sanitizeCsvCell(categoryName),
      sanitizeCsvCell(account?.name ?? ''),
      sanitizeCsvCell(destAccount?.name ?? ''),
      amountPesos,
      account?.currency ?? '',
    ].join(',')
  })

  return {
    csv: `\uFEFF${[header, ...rows].join('\r\n')}\r\n`,
    count: filtered.length,
  }
}
