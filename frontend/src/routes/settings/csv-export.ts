import type { Account, Category, Transaction, TransactionType } from '@/types'

export type ExportRange = 'month' | '3m' | 'all'

const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  transfer: 'Transferencia',
}

function sanitizeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

function getRangeStartDate(range: ExportRange, todayStr: string): string | null {
  if (range === 'all') return null
  const [year, month, day] = todayStr.split('-').map(Number)
  if (range === 'month') {
    return `${year}-${String(month).padStart(2, '0')}-01`
  }
  const d = new Date(year, month - 1 - 3, day)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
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
  const startDate = getRangeStartDate(range, todayStr)

  const filtered = [...transactions]
    .filter((tx) => (startDate ? tx.date >= startDate : true))
    .sort((a, b) => b.date.localeCompare(a.date))

  const header = 'Fecha,Tipo,Descripción,Comercio,Categoría,Cuenta,Monto,Moneda'
  const rows = filtered.map((tx) => {
    const account = accountMap.get(tx.accountId)
    const categoryName = tx.categoryId ? (categoryMap.get(tx.categoryId) ?? '') : ''
    const amountPesos = (tx.amount / 100).toFixed(2)
    return [
      tx.date,
      TRANSACTION_TYPE_LABELS[tx.type],
      sanitizeCsvCell(tx.description),
      sanitizeCsvCell(tx.merchant ?? ''),
      sanitizeCsvCell(categoryName),
      sanitizeCsvCell(account?.name ?? ''),
      amountPesos,
      account?.currency ?? 'MXN',
    ].join(',')
  })

  return {
    csv: `\uFEFF${[header, ...rows].join('\r\n')}\r\n`,
    count: filtered.length,
  }
}
