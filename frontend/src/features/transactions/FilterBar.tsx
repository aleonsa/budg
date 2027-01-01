import {
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { Button, Separator, Sheet } from '@/components/ui'
import type { SearchFilterChip } from '@/lib/local-parser'
import { useAgentStore } from '@/stores/agent'
import { useTransactionFilters } from '@/stores/transactionFilters'
import type { TransactionFilterType } from '@/stores/transactionFilters'
import type { Account, Category } from '@/types'
import { cn } from '@/lib/utils'
import { capitalizeFirst } from '@/lib/date'

const TYPE_TABS: { label: string; value: TransactionFilterType }[] = [
  { label: 'Todos', value: 'all' },
  { label: 'Gastos', value: 'expense' },
  { label: 'Ingresos', value: 'income' },
  { label: 'Transferencias', value: 'transfer' },
]

const QUICK_SUGGESTIONS = ['uber', 'más de 500', 'con crédito ayer', 'doctor', 'ingresos']

interface FilterBarProps {
  categories: Category[]
  accounts: Account[]
  activeChips?: SearchFilterChip[]
  onDismissChip?: (key: string) => void
  onResetDismissedChips?: () => void
  needsAgent?: boolean
  filteredCount?: number
}

export function FilterBar({
  categories,
  accounts,
  activeChips = [],
  onDismissChip,
  onResetDismissedChips,
  needsAgent = false,
  filteredCount,
}: FilterBarProps) {
  const filters = useTransactionFilters()
  const openWithDraft = useAgentStore((s) => s.openWithDraft)
  const [sheetOpen, setSheetOpen] = useState(false)

  const hasSearch = Boolean(filters.search.trim())
  const manualFilterCount =
    (filters.accountId ? 1 : 0) + (filters.categoryId ? 1 : 0) + (filters.type !== 'all' ? 1 : 0)

  const applySearch = (value: string) => {
    onResetDismissedChips?.()
    filters.setSearch(value)
  }

  const visibleSuggestions = hasSearch ? QUICK_SUGGESTIONS.slice(0, 2) : QUICK_SUGGESTIONS
  const showAgentFallback = hasSearch && (needsAgent || filteredCount === 0)

  return (
    <div className="space-y-2.5">
      {/* Search pill + advanced filters trigger */}
      <div className="flex items-center gap-2">
        <div className="flex h-[52px] flex-1 items-center gap-2.5 rounded-full bg-[var(--surf)] pl-4 pr-1.5 focus-within:ring-2 focus-within:ring-[var(--fg)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--bg)]">
          <Search className="h-5 w-5 shrink-0 text-[var(--mut)]" aria-hidden="true" />
          <input
            type="text"
            aria-label="Buscar o preguntar"
            placeholder="Busca o pregunta algo"
            value={filters.search}
            onChange={(e) => applySearch(e.target.value)}
            className="h-11 min-w-0 flex-1 bg-transparent text-[16px] text-[var(--fg)] placeholder:text-[var(--mut)] focus:outline-none"
          />
          {hasSearch && (
            <button
              type="button"
              aria-label="Limpiar búsqueda"
              onClick={() => applySearch('')}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--mut)] transition-colors hover:bg-[var(--ctrl)] hover:text-[var(--fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
            >
              <X className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          )}
        </div>

        <button
          type="button"
          aria-label="Abrir filtros"
          onClick={() => setSheetOpen(true)}
          className={cn(
            'relative flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]',
            manualFilterCount > 0
              ? 'bg-[var(--fg)] text-[var(--inv)]'
              : 'bg-[var(--surf)] text-[var(--fg)] hover:bg-[var(--ctrl)]',
          )}
        >
          <SlidersHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
          {manualFilterCount > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-2.5 top-2.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--pos)] text-[10px] font-bold text-[var(--inv)]"
            >
              {manualFilterCount}
            </span>
          )}
        </button>
      </div>

      {/* Horizontal chips strip: active parsed chips + active manual filters + suggestions */}
      <div className="scrollbar-hide -mx-3 flex items-center gap-2 overflow-x-auto px-3 py-0.5 sm:mx-0 sm:px-0">
        {activeChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            aria-label={`Quitar filtro ${chip.label}`}
            onClick={() => onDismissChip?.(chip.key)}
            className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--fg)] px-4 text-[13px] font-semibold text-[var(--inv)] transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            <span>{chip.label}</span>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ))}

        {filters.type !== 'all' && (
          <ManualFilterChip
            label={TYPE_TABS.find((t) => t.value === filters.type)?.label ?? filters.type}
            onClear={() => filters.setType('all')}
          />
        )}

        {filters.accountId && (
          <ManualFilterChip
            label={accounts.find((a) => a.id === filters.accountId)?.name ?? 'Cuenta'}
            onClear={() => filters.setAccount(null)}
          />
        )}

        {filters.categoryId && (
          <ManualFilterChip
            label={categories.find((c) => c.id === filters.categoryId)?.name ?? 'Categoría'}
            onClear={() => filters.setCategory(null)}
          />
        )}

        {showAgentFallback && (
          <button
            type="button"
            onClick={(event) => openWithDraft(filters.search.trim(), event.currentTarget)}
            className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--piz)] px-4 text-[13px] font-semibold text-[var(--pizi)] transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
            <span>Preguntar a budg</span>
          </button>
        )}

        {visibleSuggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => applySearch(suggestion)}
            className="inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            {suggestion}
          </button>
        ))}
      </div>

      {/* Month selector — active whenever no search chips override the month filter */}
      {!(hasSearch && activeChips.length > 0) && (
        <MonthSelector value={filters.month} onChange={filters.setMonth} />
      )}

      {/* Advanced filters sheet: preserves account, category & type (incl. transfers) */}
      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Filtros"
        description="Filtra por tipo, cuenta o categoría"
      >
        <div className="space-y-5">
          {/* Type */}
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-[var(--mut)]">
              Tipo
            </p>
            <div className="flex flex-wrap gap-2">
              {TYPE_TABS.map((tab) => (
                <FilterPill
                  key={tab.value}
                  active={filters.type === tab.value}
                  onClick={() => filters.setType(tab.value)}
                  label={tab.label}
                />
              ))}
            </div>
          </div>

          <Separator />

          {/* Account */}
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-[var(--mut)]">
              Cuenta
            </p>
            <div className="flex flex-wrap gap-2">
              <FilterPill
                active={!filters.accountId}
                onClick={() => filters.setAccount(null)}
                label="Todas"
                ariaLabel="Todas las cuentas"
              />
              {accounts.map((acc) => (
                <FilterPill
                  key={acc.id}
                  active={filters.accountId === acc.id}
                  onClick={() => filters.setAccount(acc.id)}
                  label={acc.last4 ? `${acc.name} · ${acc.last4}` : acc.name}
                />
              ))}
            </div>
          </div>

          <Separator />

          {/* Category */}
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-[var(--mut)]">
              Categoría
            </p>
            <div className="flex flex-wrap gap-2">
              <FilterPill
                active={!filters.categoryId}
                onClick={() => filters.setCategory(null)}
                label="Todas"
                ariaLabel="Todas las categorías"
              />
              {categories
                .filter((c) => c.kind === 'expense')
                .map((cat) => (
                  <FilterPill
                    key={cat.id}
                    active={filters.categoryId === cat.id}
                    onClick={() => filters.setCategory(cat.id)}
                    label={cat.name}
                  />
                ))}
            </div>
          </div>

          {manualFilterCount > 0 && (
            <Button
              variant="outline"
              className="min-h-[44px] w-full rounded-full"
              onClick={() => {
                filters.setType('all')
                filters.setAccount(null)
                filters.setCategory(null)
              }}
            >
              Limpiar filtros
            </Button>
          )}
        </div>
      </Sheet>
    </div>
  )
}

function ManualFilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Quitar filtro ${label}`}
      onClick={onClear}
      className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--fg)] px-4 text-[13px] font-semibold text-[var(--inv)] transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
    >
      <span>{label}</span>
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  )
}

function FilterPill({
  active,
  onClick,
  label,
  ariaLabel,
}: {
  active: boolean
  onClick: () => void
  label: string
  ariaLabel?: string
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'min-h-[44px] rounded-full px-4 py-2 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]',
        active
          ? 'bg-[var(--fg)] text-[var(--inv)]'
          : 'bg-[var(--ctrl)] text-[var(--fg)] hover:opacity-90',
      )}
    >
      {label}
    </button>
  )
}

/** Month navigator — prev / current label / next. */
function MonthSelector({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  const [year, month] = value.split('-').map(Number)
  const date = new Date(year, month - 1, 1)
  const label = date.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' })

  const shift = (delta: number) => {
    const next = new Date(year, month - 1 + delta, 1)
    const nextYear = next.getFullYear()
    const nextMonth = String(next.getMonth() + 1).padStart(2, '0')
    onChange(`${nextYear}-${nextMonth}`)
  }

  return (
    <div className="flex items-center justify-between pt-0.5">
      <button
        type="button"
        aria-label="Mes anterior"
        onClick={() => shift(-1)}
        className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--mut)] transition-colors hover:bg-[var(--ctrl)] hover:text-[var(--fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="text-[13px] font-semibold text-[var(--fg)]">{capitalizeFirst(label)}</span>
      <button
        type="button"
        aria-label="Mes siguiente"
        onClick={() => shift(1)}
        className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--mut)] transition-colors hover:bg-[var(--ctrl)] hover:text-[var(--fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
      >
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  )
}
