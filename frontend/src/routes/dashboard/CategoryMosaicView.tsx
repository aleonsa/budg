import { useEffect, useRef, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { categoryPalette } from '@/lib/colors'
import { formatMoney, formatMoneyWhole } from '@/lib/format'
import type { BudgetPeriod, BudgetWithProgress, Category, Cents, Transaction } from '@/types'

export interface MosaicCategoryItem {
  id: string
  category: Category | null
  name: string
  amount: Cents
  transactions: Transaction[]
  budget?: BudgetWithProgress
}

interface CategoryMosaicViewProps {
  monthLabel: string
  items: readonly MosaicCategoryItem[]
  totalExpenseCents: Cents
}

function buildRows<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return []
  if (items.length <= 2) return [items.slice()]
  if (items.length <= 4) return [items.slice(0, 2), items.slice(2)]

  const rows: T[][] = [items.slice(0, 2), items.slice(2, 4)]
  for (let i = 4; i < items.length; i += 3) {
    rows.push(items.slice(i, i + 3))
  }
  return rows
}

function formatShortDay(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

function periodQualifier(period: BudgetPeriod): string {
  if (period === 'weekly') return ' esta semana'
  if (period === 'yearly') return ' este año'
  return ''
}

export function CategoryMosaicView({
  monthLabel,
  items,
  totalExpenseCents,
}: CategoryMosaicViewProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const tileRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map())
  const lastExpandedIdRef = useRef<string | null>(null)

  const expandedItem = expandedId ? items.find((item) => item.id === expandedId) : undefined

  // m3: preserve focus when opening or closing a mosaic tile
  useEffect(() => {
    if (expandedItem) {
      lastExpandedIdRef.current = expandedItem.id
      closeButtonRef.current?.focus()
    } else if (lastExpandedIdRef.current) {
      const target = tileRefs.current.get(lastExpandedIdRef.current)
      lastExpandedIdRef.current = null
      if (target?.isConnected) target.focus()
    }
  }, [expandedItem])

  if (items.length === 0) {
    return (
      <div className="rounded-[22px] bg-[var(--surf)] p-6 text-center">
        <p className="text-sm font-semibold text-[var(--fg)]">Sin gastos en {monthLabel}</p>
        <p className="mt-1 text-xs text-[var(--mut)]">
          Registra un movimiento con el botón + para ver tu gasto por categoría.
        </p>
      </div>
    )
  }

  if (expandedItem) {
    const tone = categoryPalette(expandedItem.category?.color ?? 'gray')
    const sharePct =
      totalExpenseCents > 0 ? Math.round((expandedItem.amount / totalExpenseCents) * 100) : 0
    const topTransactions = expandedItem.transactions
      .slice()
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 3)

    const budget = expandedItem.budget
    const budgetRemaining = budget ? budget.remaining : 0
    const budgetPct =
      budget && budget.amount > 0 ? Math.min(100, (budget.spent / budget.amount) * 100) : 0
    const periodText = budget ? periodQualifier(budget.period) : ''

    return (
      <div className="space-y-3">
        {/* m4: valid HTML — region container with a focused collapse button, no nested blocks inside button */}
        <div
          role="region"
          aria-label={expandedItem.name}
          className="budg-anim-rise flex w-full flex-col rounded-[22px] p-5 text-left"
          style={{ backgroundColor: tone.soft, color: tone.ink }}
        >
          <div className="flex items-center justify-between gap-2">
            <button
              ref={closeButtonRef}
              type="button"
              aria-expanded="true"
              aria-label={`Volver a categorías desde ${expandedItem.name}`}
              onClick={() => setExpandedId(null)}
              className="-ml-2 inline-flex min-h-[44px] items-center gap-2 rounded-full px-2 text-xs font-semibold transition-opacity hover:opacity-80"
            >
              <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
              <CategoryAvatar
                name={expandedItem.category?.icon ?? 'Tag'}
                color={expandedItem.category?.color ?? 'gray'}
                size="sm"
              />
              <span>Volver</span>
            </button>
            <span className="text-xs font-semibold tabular-nums">{sharePct}% del mes</span>
          </div>

          <h2 className="mt-3 text-[14px] font-semibold">{expandedItem.name}</h2>
          <p className="mt-0.5 text-[36px] font-semibold leading-tight tracking-[-0.03em] tabular-nums">
            {formatMoney(expandedItem.amount)}
          </p>

          {budget && (
            <div className="mt-4">
              <div
                className="h-2.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--well)' }}
              >
                <div
                  className="h-full rounded-full"
                  style={{ width: `${budgetPct}%`, backgroundColor: tone.vivid }}
                />
              </div>
              <p className="mt-2 text-[13px] font-medium">
                {budgetRemaining >= 0
                  ? `Te quedan ${formatMoneyWhole(budgetRemaining)} de ${formatMoneyWhole(budget.amount)}${periodText}`
                  : `Te pasaste por ${formatMoneyWhole(-budgetRemaining)} de ${formatMoneyWhole(budget.amount)}${periodText}`}
              </p>
            </div>
          )}

          {topTransactions.length > 0 && (
            <div
              className="mt-4 rounded-2xl px-3.5 py-1.5 text-[var(--fg)]"
              style={{ backgroundColor: 'var(--well)' }}
            >
              {topTransactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex min-h-[40px] items-center justify-between gap-3 text-[13px]"
                >
                  <span className="min-w-0 truncate font-medium">
                    {tx.description}{' '}
                    <span className="font-normal text-[var(--mut)]">{formatShortDay(tx.date)}</span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {formatMoney(tx.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="text-center text-xs text-[var(--mut)]">Toca Volver para ver todas</p>
      </div>
    )
  }

  const rows = buildRows(items)

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        {rows.map((row, rowIndex) => {
          const rowTotal = row.reduce((sum, item) => sum + item.amount, 0)
          const rowMinHeight =
            rows.length === 1 ? 'min-h-[168px]' : rowIndex === 0 ? 'min-h-[144px]' : 'min-h-[116px]'

          return (
            <div key={row.map((r) => r.id).join('-')} className="flex gap-1.5">
              {row.map((item) => {
                const tone = categoryPalette(item.category?.color ?? 'gray')
                const weight =
                  rowTotal > 0 ? Math.max(20, Math.round((item.amount / rowTotal) * 100)) : 50

                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      tileRefs.current.set(item.id, el)
                    }}
                    type="button"
                    aria-expanded="false"
                    onClick={() => setExpandedId(item.id)}
                    className={`flex ${rowMinHeight} min-w-0 flex-col justify-between overflow-hidden rounded-[18px] p-3.5 text-left transition-transform active:scale-[0.98] motion-reduce:transition-none`}
                    style={{
                      flex: `${weight} 1 0%`,
                      backgroundColor: tone.soft,
                      color: tone.ink,
                    }}
                  >
                    <CategoryAvatar
                      name={item.category?.icon ?? 'Tag'}
                      color={item.category?.color ?? 'gray'}
                      size="sm"
                    />
                    <span className="mt-auto block min-w-0 pt-3">
                      <span className="block truncate text-[13px] font-medium">{item.name}</span>
                      <span
                        className={`block truncate font-semibold leading-tight tracking-[-0.03em] tabular-nums ${
                          rowIndex === 0 && row.length <= 2 ? 'text-[26px]' : 'text-[20px]'
                        }`}
                      >
                        {formatMoneyWhole(item.amount)}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          )
        })}
      </div>

      <p className="text-center text-xs text-[var(--mut)]">Toca una categoría para abrirla</p>
    </div>
  )
}
