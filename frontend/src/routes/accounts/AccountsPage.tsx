import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import { Header } from '@/components/layout/Header'
import { Card, Badge, Progress, Separator, Button, Input, Label } from '@/components/ui'
import { EmptyState } from '@/components/common/EmptyState'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { formatMoney, formatMoneyCompact, toCents } from '@/lib/format'
import { api } from '@/lib/api'
import { cycleElapsed, getCreditCardCycles, sumCycleTransactions } from '@/lib/credit-card-cycle'
import { today } from '@/lib/date'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { describeYieldTiers, estimateAccountYield } from '@/lib/yield'
import { YieldReconciliationPanel } from '@/features/yields/YieldReconciliationPanel'
import {
  useAccounts,
  useCategories,
  useCreditCardStatements,
  useMSIPurchases,
  useTransactions,
  deriveAccountSummary,
  deriveTotalBalance,
  deriveTotalDebt,
} from '@/hooks/useQueries'
import type {
  Account,
  AccountWithSummary,
  MSIPurchase,
  AccentColor,
  Cents,
  AccountType,
} from '@/types'

// ── Local helpers ────────────────────────────────────────────

/** Sum of available credit across all credit accounts. */
function totalAvailableCredit(accounts: AccountWithSummary[]): Cents {
  return accounts
    .filter((a) => a.type === 'credit')
    .reduce((sum, a) => sum + (a.availableCredit ?? 0), 0)
}

/** Sum of credit limits across all credit accounts. */
function totalCreditLimit(accounts: AccountWithSummary[]): Cents {
  return accounts
    .filter((a) => a.type === 'credit')
    .reduce((sum, a) => sum + (a.creditLimit ?? 0), 0)
}

/** Total monthly burden from active MSI installments. */
function msiMonthlyBurden(msiPurchases: MSIPurchase[]): Cents {
  return msiPurchases
    .filter((m) => m.status === 'active')
    .reduce((sum, m) => sum + m.installmentAmount, 0)
}

/** Format ISO date as "15 ago". */
function formatDate(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

/** Credit health bucket based on utilization rate (0–1 used). */
function creditHealth(usedRate: number): { label: string; accent: AccentColor } {
  if (usedRate < 0.3) return { label: 'Saludable', accent: 'green' }
  if (usedRate < 0.7) return { label: 'Moderado', accent: 'yellow' }
  return { label: 'Alto', accent: 'red' }
}

function centsToInput(cents: number | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2)
}

function todayISO(): string {
  const now = new Date()
  const offset = now.getTimezoneOffset() * 60_000
  return new Date(now.getTime() - offset).toISOString().slice(0, 10)
}

// ── Hero ─────────────────────────────────────────────────────

type YieldFormConfig =
  | 'none'
  | 'invalid'
  | { flatBps: number | null; tiers: null }
  | { flatBps: null; tiers: Array<{ upToCents: number | null; annualYieldBps: number }> }

function parseYieldTiers(rows: Array<{ rate: string; cap: string }>): YieldFormConfig {
  const norm = (value: string) => value.trim().replace(',', '.')
  const rates = rows.map((row) => norm(row.rate))
  if (rates.every((rate) => rate === '')) return 'none'
  const parsedRates = rates.map((rate) => Number(rate))
  if (
    parsedRates.some(
      (rate, i) => rates[i] !== '' && (!Number.isFinite(rate) || rate < 0 || rate > 100),
    )
  ) {
    return 'invalid'
  }
  if (rows.length === 1) {
    return { flatBps: Math.round(parsedRates[0] * 100), tiers: null }
  }
  if (parsedRates.some((rate, i) => rates[i] === '' || !Number.isFinite(rate))) return 'invalid'
  const caps = rows.slice(0, -1).map((row) => norm(row.cap))
  if (caps.some((cap) => cap === '')) return 'invalid'
  const parsedCaps = caps.map((cap) => Number(cap))
  if (
    parsedCaps.some(
      (cap, i) => !Number.isFinite(cap) || cap <= 0 || (i > 0 && cap <= parsedCaps[i - 1]),
    )
  ) {
    return 'invalid'
  }
  if (norm(rows[rows.length - 1].cap) !== '') return 'invalid'
  return {
    flatBps: null,
    tiers: rows.map((_, i) => ({
      upToCents: i === rows.length - 1 ? null : Math.round(parsedCaps[i] * 100),
      annualYieldBps: Math.round(parsedRates[i] * 100),
    })),
  }
}

function NetWorthHero({
  netWorth,
  operatingFunds,
  totalDebt,
  availableCredit,
}: {
  netWorth: Cents
  operatingFunds: Cents
  totalDebt: Cents
  availableCredit: Cents
}) {
  const isPositive = netWorth >= 0

  return (
    <Card className="p-3.5">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">Patrimonio estimado</p>
        <Badge accent={isPositive ? 'green' : 'red'}>{isPositive ? 'Positivo' : 'Negativo'}</Badge>
      </div>
      <p
        className={cn(
          'mt-1 text-2xl font-semibold tabular-nums tracking-tight',
          isPositive ? 'text-[hsl(var(--color-green))]' : 'text-[hsl(var(--color-red))]',
        )}
      >
        {formatMoney(netWorth)}
      </p>

      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-md bg-[hsl(var(--color-green-soft))] px-2.5 py-1.5">
          <p className="text-[10px] leading-tight text-[hsl(var(--color-green))]">
            Fondos operativos
          </p>
          <p className="mt-0.5 text-xs font-semibold tabular-nums text-[hsl(var(--color-green))]">
            {formatMoneyCompact(operatingFunds)}
          </p>
        </div>
        <div className="rounded-md bg-[hsl(var(--color-red-soft))] px-2.5 py-1.5">
          <p className="text-[10px] leading-tight text-[hsl(var(--color-red))]">Deuda total</p>
          <p className="mt-0.5 text-xs font-semibold tabular-nums text-[hsl(var(--color-red))]">
            {formatMoneyCompact(totalDebt)}
          </p>
        </div>
        <div className="rounded-md bg-[hsl(var(--color-blue-soft))] px-2.5 py-1.5">
          <p className="text-[10px] leading-tight text-[hsl(var(--color-blue))]">
            Crédito disponible
          </p>
          <p className="mt-0.5 text-xs font-semibold tabular-nums text-[hsl(var(--color-blue))]">
            {formatMoneyCompact(availableCredit)}
          </p>
        </div>
      </div>
    </Card>
  )
}

// ── Debit card ───────────────────────────────────────────────

function AccountActions({
  accountName,
  onEdit,
  onDelete,
}: {
  accountName: string
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <div className="mt-3 flex justify-end gap-1">
      <Button variant="ghost" size="sm" aria-label={`Editar ${accountName}`} onClick={onEdit}>
        Editar
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        aria-label={`Eliminar ${accountName}`}
        onClick={onDelete}
      >
        Eliminar
      </Button>
    </div>
  )
}

function DebitCardItem({
  account,
  sharePct,
  onEdit,
  onDelete,
  onReconcileYield,
}: {
  account: AccountWithSummary
  sharePct: number
  onEdit: () => void
  onDelete: () => void
  onReconcileYield: () => void
}) {
  const hasYield =
    (account.annualYieldBps != null && account.annualYieldBps > 0) ||
    (account.annualYieldTiers?.some((tier) => tier.annualYieldBps > 0) ?? false)
  const yieldEstimate = hasYield ? estimateAccountYield(account, today()) : null
  return (
    <Card className="p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium">{account.name}</span>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {account.institution} ·•{account.last4}
          </p>
        </div>
        <Badge accent="green" className="shrink-0">
          {account.currency}
        </Badge>
      </div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <div>
          <p className="text-base font-semibold tabular-nums text-[hsl(var(--color-green))]">
            {formatMoney(account.balanceOrDebt, account.currency)}
          </p>
        </div>
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
          {sharePct}% del total
        </span>
      </div>
      {yieldEstimate && (
        <div className="mt-2.5 rounded-lg bg-[hsl(var(--color-green-soft))] p-2.5 text-[11px]">
          <p className="font-medium text-[hsl(var(--color-green))]">
            Rinde{' '}
            {describeYieldTiers(account.annualYieldBps, account.annualYieldTiers, account.currency)}{' '}
            · ≈ {formatMoney(yieldEstimate.monthly, account.currency)}/mes
          </p>
          <p className="mt-0.5 text-muted-foreground">
            {yieldEstimate.since
              ? `≈ +${formatMoney(yieldEstimate.accrued, account.currency)} generados desde ${formatDate(yieldEstimate.since)}`
              : 'Activa el seguimiento de saldo para estimar lo generado'}
          </p>
          <Button variant="outline" size="sm" className="mt-2" onClick={onReconcileYield}>
            Conciliar rendimientos
          </Button>
        </div>
      )}
      <AccountActions accountName={account.name} onEdit={onEdit} onDelete={onDelete} />
    </Card>
  )
}

// ── Credit card ──────────────────────────────────────────────

function CreditCardItem({
  account,
  msiPurchases,
  onEdit,
  onDelete,
  onEditMSI,
  onDeleteMSI,
}: {
  account: AccountWithSummary
  msiPurchases: MSIPurchase[]
  onEdit: () => void
  onDelete: () => void
  onEditMSI: (purchase: MSIPurchase) => void
  onDeleteMSI: (purchase: MSIPurchase) => void
}) {
  const [msiOpen, setMsiOpen] = useState(false)
  const transactionsQ = useTransactions()
  const statementsQ = useCreditCardStatements(account.id)

  const limit = account.creditLimit ?? 0
  const available = account.availableCredit ?? 0
  const usedRate = limit > 0 ? 1 - available / limit : 0
  const health = creditHealth(usedRate)
  const msiCount = account.activeMSICount ?? 0
  const msiMonthly = msiPurchases.reduce((sum, msi) => sum + msi.installmentAmount, 0)

  const cutDay = account.statementCutDay
  const hasCycle = typeof cutDay === 'number'
  const cycles = hasCycle ? getCreditCardCycles(cutDay, account.paymentDueDay ?? 28, today()) : null
  const statements = statementsQ.data ?? []
  const cycleLoading = transactionsQ.isLoading || statementsQ.isLoading
  const openCycleTotal = cycles
    ? sumCycleTransactions(
        transactionsQ.data ?? [],
        account.id,
        cycles.open.startDate,
        cycles.open.endDate,
        today(),
      )
    : 0
  const unpaidRemainder = statements
    .filter((statement) => statement.status !== 'paid')
    .reduce(
      (sum, statement) => sum + Math.max(0, statement.statementBalance - statement.paidAmount),
      0,
    )
  const nextStatementEstimate = Math.max(0, openCycleTotal + unpaidRemainder)
  const previousConfirmed = cycles
    ? statements.some((statement) => statement.cycleEndDate === cycles.previous.endDate)
    : true
  const overdueStatement = statements.find((statement) => statement.status === 'overdue')
  const elapsed = cycles ? cycleElapsed(cycles.open, today()) : null

  return (
    <Card className="overflow-hidden">
      <div className="p-3">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium">{account.name}</span>
              <Badge accent={health.accent}>{health.label}</Badge>
              {msiCount > 0 && <Badge accent="purple">{msiCount} MSI</Badge>}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {account.institution} ·•{account.last4} · {account.currency}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm font-semibold tabular-nums text-[hsl(var(--color-red))]">
              {formatMoney(account.balanceOrDebt, account.currency)}
            </p>
            <p className="text-[11px] text-muted-foreground">Deuda</p>
          </div>
        </div>

        {/* Utilization bar */}
        <div className="mt-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="truncate text-muted-foreground">
              Disp. {formatMoney(available, account.currency)}
              <span className="text-muted-foreground"> / {formatMoneyCompact(limit)}</span>
            </span>
            <span
              className={cn(
                'shrink-0 font-medium tabular-nums',
                usedRate >= 0.7
                  ? 'text-[hsl(var(--color-red))]'
                  : usedRate >= 0.3
                    ? 'text-[hsl(var(--color-yellow))]'
                    : 'text-muted-foreground',
              )}
            >
              {Math.round(usedRate * 100)}% usado
            </span>
          </div>
          <Progress
            value={usedRate}
            variant={usedRate >= 0.7 ? 'warning' : 'default'}
            aria-label={`Uso de crédito de ${account.name}`}
            className="mt-1.5"
          />
        </div>

        {/* Next statement estimate */}
        {cycles && (
          <div className="mt-2.5 rounded-lg bg-muted/55 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">Saldo al siguiente corte</span>
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                {elapsed && elapsed.daysLeft === 0
                  ? 'corte hoy'
                  : elapsed && elapsed.daysLeft === 1
                    ? 'falta 1 día'
                    : `faltan ${elapsed?.daysLeft ?? 0} días`}
              </span>
            </div>
            <p className="mt-0.5 text-sm font-semibold tabular-nums">
              {cycleLoading ? '…' : formatMoney(nextStatementEstimate, account.currency)}
            </p>
            <Progress
              value={elapsed?.ratio ?? 0}
              accent="blue"
              className="mt-1.5 h-1"
              aria-label={`Días transcurridos del ciclo de ${account.name}`}
            />
            <p className="mt-1 text-[10px] text-muted-foreground">
              Corte {formatDate(cycles.open.endDate)} ·{' '}
              {cycleLoading
                ? '…'
                : `compras del ciclo ${formatMoney(openCycleTotal, account.currency)}`}
            </p>
          </div>
        )}

        {/* Cut & payment days */}
        {(account.statementCutDay !== undefined || account.paymentDueDay !== undefined) && (
          <div className="mt-2.5 flex items-center gap-3 text-[11px] text-muted-foreground">
            {account.statementCutDay !== undefined && (
              <span>
                Corte <span className="font-medium text-foreground">{account.statementCutDay}</span>
              </span>
            )}
            {account.paymentDueDay !== undefined && (
              <span>
                Pago <span className="font-medium text-foreground">{account.paymentDueDay}</span>
              </span>
            )}
          </div>
        )}

        {/* Cut passed without confirmation, or overdue payment */}
        {!cycleLoading && overdueStatement && (
          <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-[hsl(var(--color-red-soft))] px-2.5 py-1.5 text-[11px] font-medium text-[hsl(var(--color-red))]">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span>
              Pago vencido · corte {formatDate(overdueStatement.cycleEndDate)} ·{' '}
              {formatMoney(
                Math.max(0, overdueStatement.statementBalance - overdueStatement.paidAmount),
                account.currency,
              )}{' '}
              restantes
            </span>
          </div>
        )}
        {!cycleLoading && !overdueStatement && cycles && !previousConfirmed && (
          <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-[hsl(var(--color-yellow-soft))] px-2.5 py-1.5 text-[11px] font-medium text-[hsl(var(--color-yellow))]">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span>Corte del {formatDate(cycles.previous.endDate)} sin confirmar</span>
          </div>
        )}

        <Link
          to={`/accounts/${account.id}`}
          className="mt-3 inline-flex text-xs font-medium text-[hsl(var(--color-blue))] hover:underline"
        >
          Ver detalle y pagar
        </Link>
        <AccountActions accountName={account.name} onEdit={onEdit} onDelete={onDelete} />
      </div>

      {/* Active MSI (collapsible) */}
      {msiPurchases.length > 0 && (
        <>
          <Separator />
          <div className="bg-muted/30">
            <button
              type="button"
              aria-expanded={msiOpen}
              aria-controls={`msi-list-${account.id}`}
              onClick={() => setMsiOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-2 p-3 text-left"
            >
              <span className="text-xs font-medium">
                {msiPurchases.length} MSI activo{msiPurchases.length === 1 ? '' : 's'}
              </span>
              <span className="text-[11px] font-semibold tabular-nums text-[hsl(var(--color-purple))]">
                {formatMoney(msiMonthly, account.currency)}/mes
              </span>
              <ChevronDown
                className={cn(
                  'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
                  msiOpen && 'rotate-180',
                )}
              />
            </button>
            {msiOpen && (
              <div id={`msi-list-${account.id}`} className="space-y-2.5 border-t border-border p-3">
                {msiPurchases.map((msi) => (
                  <MSIRow
                    key={msi.id}
                    msi={msi}
                    onEdit={() => onEditMSI(msi)}
                    onDelete={() => onDeleteMSI(msi)}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </Card>
  )
}

function MSIRow({
  msi,
  onEdit,
  onDelete,
}: {
  msi: MSIPurchase
  onEdit: () => void
  onDelete: () => void
}) {
  const pct = msi.installmentsPaid / msi.installmentCount
  const remaining = msi.installmentCount - msi.installmentsPaid

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-medium">{msi.description}</span>
          {msi.merchant && (
            <span className="hidden shrink-0 truncate text-[11px] text-muted-foreground sm:inline">
              · {msi.merchant}
            </span>
          )}
        </div>
        <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
          {formatMoney(msi.installmentAmount)}/mes
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <Progress
          value={pct}
          accent="purple"
          aria-label={`Cuotas pagadas de ${msi.description}`}
          className="h-1 flex-1"
        />
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
          {msi.installmentsPaid}/{msi.installmentCount}
        </span>
        {msi.nextInstallmentDate && (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            · {formatDate(msi.nextInstallmentDate)}
          </span>
        )}
        {remaining > 0 && (
          <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
            · {remaining} restan
          </span>
        )}
      </div>
      <div className="mt-1.5 flex justify-end gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-[11px]"
          aria-label={`Editar MSI ${msi.description}`}
          onClick={onEdit}
        >
          Editar
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
          aria-label={`Eliminar MSI ${msi.description}`}
          onClick={onDelete}
        >
          Eliminar
        </Button>
      </div>
    </div>
  )
}

// ── Section header with right-side metric ────────────────────

function SectionHeader({
  title,
  count,
  right,
}: {
  title: string
  count?: number
  right?: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-1">
      <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {title}
        {count !== undefined && ` · ${count}`}
      </h2>
      {right}
    </div>
  )
}

// ── Page ─────────────────────────────────────────────────────

export default function AccountsPage() {
  const [isAccountPanelOpen, setIsAccountPanelOpen] = useState(false)
  const [isMSIPanelOpen, setIsMSIPanelOpen] = useState(false)
  const [editingAccount, setEditingAccount] = useState<Account | null>(null)
  const [deletingAccount, setDeletingAccount] = useState<Account | null>(null)
  const [editingMSI, setEditingMSI] = useState<MSIPurchase | null>(null)
  const [deletingMSI, setDeletingMSI] = useState<MSIPurchase | null>(null)
  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const msiQ = useMSIPurchases()
  const queryClient = useQueryClient()

  // Form state
  const [fName, setFName] = useState('')
  const [fType, setFType] = useState<AccountType>('debit')
  const [fInstitution, setFInstitution] = useState('')
  const [fBalance, setFBalance] = useState('')
  const [fDebt, setFDebt] = useState('')
  const [fLast4, setFLast4] = useState('')
  const [fCutDay, setFCutDay] = useState('')
  const [fDueDay, setFDueDay] = useState('')
  const [fYieldTiers, setFYieldTiers] = useState<Array<{ rate: string; cap: string }>>([
    { rate: '', cap: '' },
  ])
  const [yieldAccount, setYieldAccount] = useState<Account | null>(null)
  const [showNameError, setShowNameError] = useState(false)
  const [yieldError, setYieldError] = useState(false)
  const [fMSIAccount, setFMSIAccount] = useState('')
  const [fMSICategory, setFMSICategory] = useState('')
  const [fMSIDescription, setFMSIDescription] = useState('')
  const [fMSIMerchant, setFMSIMerchant] = useState('')
  const [fMSITotal, setFMSITotal] = useState('')
  const [fMSIMonths, setFMSIMonths] = useState('12')
  const [fMSIStartDate, setFMSIStartDate] = useState(todayISO)
  const [showMSIFormError, setShowMSIFormError] = useState(false)

  const createMut = useMutation({
    mutationFn: api.createAccount,
    onSuccess: invalidateAccountQueries,
  })

  const updateMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Account> }) =>
      api.updateAccount(id, patch),
    onSuccess: invalidateAccountQueries,
  })

  const deleteMut = useMutation({
    mutationFn: api.deleteAccount,
    onSuccess: invalidateAccountQueries,
  })

  const updateMSIMut = useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string
      input: Parameters<typeof api.updateMSIPurchase>[1]
    }) => api.updateMSIPurchase(id, input),
    onSuccess: invalidateMSIQueries,
  })

  const deleteMSIMut = useMutation({
    mutationFn: api.deleteMSIPurchase,
    onSuccess: invalidateMSIQueries,
  })

  function invalidateAccountQueries() {
    queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
  }

  function invalidateMSIQueries() {
    queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases })
    queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
    queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
  }

  const openMSIPanel = (purchase: MSIPurchase) => {
    updateMSIMut.reset()
    setEditingMSI(purchase)
    setFMSIAccount(purchase.accountId)
    setFMSICategory(purchase.categoryId ?? '')
    setFMSIDescription(purchase.description)
    setFMSIMerchant(purchase.merchant ?? '')
    setFMSITotal(centsToInput(purchase.totalAmount))
    setFMSIMonths(String(purchase.installmentCount))
    setFMSIStartDate(purchase.startDate)
    setShowMSIFormError(false)
    setIsMSIPanelOpen(true)
  }

  const closeMSIPanel = () => {
    updateMSIMut.reset()
    setEditingMSI(null)
    setShowMSIFormError(false)
    setIsMSIPanelOpen(false)
  }

  const openCreatePanel = () => {
    createMut.reset()
    setEditingAccount(null)
    setFName('')
    setFType('debit')
    setFInstitution('')
    setFBalance('')
    setFDebt('')
    setFLast4('')
    setFCutDay('')
    setFDueDay('')
    setFYieldTiers([{ rate: '', cap: '' }])
    setYieldError(false)
    setShowNameError(false)
    setIsAccountPanelOpen(true)
  }

  const openEditPanel = (account: Account) => {
    updateMut.reset()
    setEditingAccount(account)
    setFName(account.name)
    setFType(account.type)
    setFInstitution(account.institution)
    setFBalance(centsToInput(account.type === 'credit' ? account.creditLimit : account.balance))
    setFDebt(
      account.type === 'credit'
        ? centsToInput((account.creditLimit ?? 0) - (account.availableCredit ?? 0))
        : '',
    )
    setFLast4(account.last4)
    setFCutDay(account.statementCutDay ? String(account.statementCutDay) : '')
    setFDueDay(account.paymentDueDay ? String(account.paymentDueDay) : '')
    setFYieldTiers(
      account.annualYieldTiers && account.annualYieldTiers.length > 0
        ? account.annualYieldTiers.map((tier) => ({
            rate: String(tier.annualYieldBps / 100),
            cap: tier.upToCents === null ? '' : String(tier.upToCents / 100),
          }))
        : [
            {
              rate: account.annualYieldBps != null ? String(account.annualYieldBps / 100) : '',
              cap: '',
            },
          ],
    )
    setYieldError(false)
    setShowNameError(false)
    setIsAccountPanelOpen(true)
  }

  const closePanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingAccount(null)
    setShowNameError(false)
    setIsAccountPanelOpen(false)
  }

  const openDeletePanel = (account: Account) => {
    deleteMut.reset()
    setDeletingAccount(account)
  }

  const closeDeletePanel = () => {
    deleteMut.reset()
    setDeletingAccount(null)
  }

  const handleSubmit = () => {
    if (!fName.trim()) {
      setShowNameError(true)
      return
    }
    const isCredit = fType === 'credit'
    const balance = toCents(fBalance)
    // For credit accounts, the user enters how much they currently owe
    // ("Deuda actual"), which we store as the derived availableCredit
    // (limit - debt) — the field the rest of the app already reads.
    const debt = isCredit ? toCents(fDebt || '0') : 0
    const availableCredit = balance - debt
    const cutDay = Number(fCutDay)
    const dueDay = Number(fDueDay)
    let yieldConfig: YieldFormConfig = parseYieldTiers(fYieldTiers)
    if (yieldConfig === 'invalid') {
      setYieldError(true)
      return
    }
    setYieldError(false)
    if (isCredit) yieldConfig = 'none'
    const annualYieldBps = yieldConfig === 'none' ? null : yieldConfig.flatBps
    const annualYieldTiers = yieldConfig === 'none' ? null : yieldConfig.tiers
    const creditSchedule = {
      ...(Number.isInteger(cutDay) && cutDay >= 1 && cutDay <= 28
        ? { statementCutDay: cutDay }
        : {}),
      ...(Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 28 ? { paymentDueDay: dueDay } : {}),
    }
    if (editingAccount) {
      updateMut.reset()
      updateMut.mutate(
        {
          id: editingAccount.id,
          patch: {
            name: fName.trim(),
            institution: fInstitution.trim() || 'Banco',
            last4: fLast4.trim().slice(-4) || '0000',
            ...(!editingAccount.balanceTrackingEnabled
              ? isCredit
                ? { creditLimit: balance, availableCredit }
                : { balance }
              : isCredit
                ? { creditLimit: balance }
                : {}),
            ...(isCredit && cutDay !== editingAccount.statementCutDay
              ? { statementCutDay: creditSchedule.statementCutDay }
              : {}),
            ...(isCredit && dueDay !== editingAccount.paymentDueDay
              ? { paymentDueDay: creditSchedule.paymentDueDay }
              : {}),
            ...(!isCredit ? { annualYieldBps, annualYieldTiers } : {}),
          },
        },
        { onSuccess: closePanel },
      )
      return
    }
    createMut.reset()
    createMut.mutate(
      {
        name: fName.trim(),
        type: fType,
        institution: fInstitution.trim() || 'Banco',
        last4: fLast4.trim().slice(-4) || '0000',
        currency: 'MXN',
        ...(isCredit
          ? { creditLimit: balance, availableCredit, ...creditSchedule }
          : {
              balance,
              ...(annualYieldBps !== null ? { annualYieldBps } : {}),
              ...(annualYieldTiers !== null ? { annualYieldTiers } : {}),
            }),
      },
      { onSuccess: closePanel },
    )
  }

  const handleMSISubmit = () => {
    const totalAmount = toCents(fMSITotal)
    const installmentCount = Number(fMSIMonths)
    if (
      !editingMSI ||
      !fMSIAccount ||
      !fMSIDescription.trim() ||
      totalAmount <= 0 ||
      !Number.isInteger(installmentCount) ||
      installmentCount < 2 ||
      installmentCount > 60 ||
      !fMSIStartDate
    ) {
      setShowMSIFormError(true)
      return
    }
    updateMSIMut.reset()
    updateMSIMut.mutate(
      {
        id: editingMSI.id,
        input: {
          accountId: fMSIAccount,
          categoryId: fMSICategory || null,
          description: fMSIDescription.trim(),
          merchant: fMSIMerchant.trim() || undefined,
          totalAmount,
          installmentCount,
          startDate: fMSIStartDate,
        },
      },
      { onSuccess: closeMSIPanel },
    )
  }

  const isLoading = accountsQ.isLoading || categoriesQ.isLoading || msiQ.isLoading

  if (isLoading) {
    return (
      <>
        <Header
          title="Cuentas"
          subtitle="Centro de control financiero"
          showAssistant
          action={
            <Button size="sm" onClick={openCreatePanel}>
              Agregar cuenta
            </Button>
          }
        />
        <div className="flex h-64 items-center justify-center">
          <span className="text-xs text-muted-foreground">Cargando…</span>
        </div>
      </>
    )
  }

  if (accountsQ.isError || categoriesQ.isError || msiQ.isError) {
    return (
      <>
        <Header title="Cuentas" subtitle="Centro de control financiero" showAssistant />
        <div role="alert" className="py-10 text-center text-sm text-destructive">
          No se pudieron cargar las cuentas.
        </div>
      </>
    )
  }

  const accounts = accountsQ.data ?? []
  const categories = (categoriesQ.data ?? []).filter((category) => category.kind === 'expense')
  const creditAccountCandidates = accounts.filter((account) => account.type === 'credit')
  const creditAccountOptions = creditAccountCandidates.filter(
    (account) => account.balanceTrackingEnabled || account.id === editingMSI?.accountId,
  )
  const msiPurchases = msiQ.data ?? []
  const activeMutation = editingAccount ? updateMut : createMut
  const accountPanel = (
    <MockActionPanel
      open={isAccountPanelOpen}
      title={editingAccount ? 'Editar cuenta' : 'Agregar cuenta'}
      description={
        editingAccount
          ? 'Actualiza los datos de esta cuenta. El tipo no se puede cambiar.'
          : 'Registra una nueva cuenta de débito o crédito.'
      }
      submitLabel={editingAccount ? 'Guardar cambios' : 'Agregar'}
      submitting={activeMutation.isPending}
      onClose={closePanel}
      onSubmit={handleSubmit}
    >
      <div className="space-y-1.5">
        <Label htmlFor="account-name">Nombre</Label>
        <Input
          id="account-name"
          placeholder="Ej. Nómina BBVA"
          value={fName}
          onChange={(e) => setFName(e.target.value)}
          aria-invalid={showNameError || Boolean(activeMutation.error) || undefined}
          aria-describedby={
            showNameError
              ? 'account-name-error'
              : activeMutation.error
                ? 'account-create-error'
                : undefined
          }
        />
        {showNameError && (
          <p id="account-name-error" role="alert" className="text-xs text-destructive">
            El nombre es obligatorio.
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="account-type">Tipo</Label>
          <select
            id="account-type"
            className="h-8 w-full rounded-[7px] border border-input bg-background px-2.5 text-[13px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
            value={fType}
            onChange={(e) => setFType(e.target.value as AccountType)}
            disabled={Boolean(editingAccount)}
          >
            <option value="debit">Débito</option>
            <option value="credit">Crédito</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="account-institution">Institución</Label>
          <Input
            id="account-institution"
            placeholder="Banco"
            value={fInstitution}
            onChange={(e) => setFInstitution(e.target.value)}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="account-balance">
            {fType === 'credit' ? 'Límite de crédito' : 'Saldo inicial'}
          </Label>
          <Input
            id="account-balance"
            placeholder="$0.00"
            inputMode="decimal"
            value={fBalance}
            onChange={(e) => setFBalance(e.target.value)}
            disabled={Boolean(editingAccount?.balanceTrackingEnabled && fType === 'debit')}
          />
        </div>
        {fType === 'credit' ? (
          <div className="space-y-1.5">
            <Label htmlFor="account-debt">Deuda actual</Label>
            <Input
              id="account-debt"
              placeholder="$0.00"
              inputMode="decimal"
              value={fDebt}
              onChange={(e) => setFDebt(e.target.value)}
              disabled={Boolean(editingAccount?.balanceTrackingEnabled)}
            />
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="account-last4">Últimos 4</Label>
            <Input
              id="account-last4"
              placeholder="1234"
              inputMode="numeric"
              maxLength={4}
              value={fLast4}
              onChange={(e) => setFLast4(e.target.value)}
            />
          </div>
        )}
      </div>
      {fType === 'debit' && (
        <div className="space-y-1.5">
          <Label>Rendimiento anual % (opcional)</Label>
          {fYieldTiers.map((row, index) => {
            const isLast = index === fYieldTiers.length - 1
            const single = fYieldTiers.length === 1
            return (
              <div key={index} className="flex items-center gap-1.5">
                <Input
                  aria-label={`Tasa anual tramo ${index + 1} (%)`}
                  placeholder={single ? 'Ej. 12.5' : 'Ej. 15'}
                  inputMode="decimal"
                  value={row.rate}
                  onChange={(event) =>
                    setFYieldTiers((rows) =>
                      rows.map((r, i) => (i === index ? { ...r, rate: event.target.value } : r)),
                    )
                  }
                />
                <Input
                  aria-label={`Límite tramo ${index + 1} (pesos)`}
                  placeholder={single ? 'Sin límite' : isLast ? 'Sin límite' : 'Hasta $…'}
                  inputMode="decimal"
                  disabled={single || isLast}
                  value={row.cap}
                  onChange={(event) =>
                    setFYieldTiers((rows) =>
                      rows.map((r, i) => (i === index ? { ...r, cap: event.target.value } : r)),
                    )
                  }
                />
                {fYieldTiers.length > 1 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 px-2"
                    aria-label={`Quitar tramo ${index + 1}`}
                    onClick={() =>
                      setFYieldTiers((rows) => {
                        const next = rows.filter((_, i) => i !== index)
                        return next.map((tier, i) =>
                          i === next.length - 1 ? { ...tier, cap: '' } : tier,
                        )
                      })
                    }
                  >
                    ×
                  </Button>
                )}
              </div>
            )
          })}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[11px]"
            disabled={fYieldTiers.length >= 8}
            onClick={() => setFYieldTiers((rows) => [...rows, { rate: '', cap: '' }])}
          >
            + Agregar tramo (tasa con límite)
          </Button>
          <p className="text-[11px] text-muted-foreground">
            Usa la tasa neta si tu banco retiene ISR. Cada tramo aplica a la parte del saldo entre
            el límite anterior y el suyo (ej. 15% hasta $25,000 y 7% después); el último tramo no
            lleva límite.
          </p>
          {yieldError && (
            <p role="alert" className="text-xs text-destructive">
              Revisa los tramos: tasas entre 0 y 100, límites en pesos crecientes y el último tramo
              sin límite.
            </p>
          )}
        </div>
      )}
      {fType === 'credit' && (
        <div className="space-y-3">
          {editingAccount?.balanceTrackingEnabled && (
            <p className="rounded-[7px] bg-muted px-2.5 py-2 text-[11px] text-muted-foreground">
              La deuda se corrige desde el detalle de la tarjeta. Cambiar el límite conserva la
              deuda actual.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="account-cut-day">Día de corte</Label>
              <Input
                id="account-cut-day"
                type="number"
                min="1"
                max="28"
                value={fCutDay}
                onChange={(event) => setFCutDay(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="account-due-day">Día límite de pago</Label>
              <Input
                id="account-due-day"
                type="number"
                min="1"
                max="28"
                value={fDueDay}
                onChange={(event) => setFDueDay(event.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="account-last4-credit">Últimos 4</Label>
            <Input
              id="account-last4-credit"
              placeholder="1234"
              inputMode="numeric"
              maxLength={4}
              value={fLast4}
              onChange={(e) => setFLast4(e.target.value)}
            />
          </div>
        </div>
      )}
      {activeMutation.error && (
        <p id="account-create-error" role="alert" className="text-xs text-destructive">
          {editingAccount
            ? 'No se pudo actualizar la cuenta. Intenta de nuevo.'
            : 'No se pudo crear la cuenta. Intenta de nuevo.'}
        </p>
      )}
    </MockActionPanel>
  )

  const msiPanel = (
    <MockActionPanel
      open={isMSIPanelOpen}
      title="Editar compra a MSI"
      description="Actualiza la compra y regenera su calendario de mensualidades."
      submitLabel="Guardar cambios"
      submitting={updateMSIMut.isPending}
      onClose={closeMSIPanel}
      onSubmit={handleMSISubmit}
    >
      <div className="space-y-1.5">
        <Label htmlFor="msi-account">Tarjeta de crédito</Label>
        <select
          id="msi-account"
          className="h-8 w-full rounded-[7px] border border-input bg-background px-2.5 text-[13px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
          value={fMSIAccount}
          onChange={(event) => setFMSIAccount(event.target.value)}
        >
          {creditAccountOptions.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </select>
        {creditAccountCandidates.some(
          (account) => !account.balanceTrackingEnabled && account.id !== editingMSI?.accountId,
        ) && (
          <p className="text-[11px] text-muted-foreground">
            Sólo aparecen como destino tarjetas con saldo automático activo.
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="msi-description">Descripción</Label>
        <Input
          id="msi-description"
          placeholder="Ej. MacBook Air"
          value={fMSIDescription}
          onChange={(event) => setFMSIDescription(event.target.value)}
          aria-invalid={showMSIFormError || Boolean(updateMSIMut.error) || undefined}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="msi-merchant">Comercio</Label>
        <Input
          id="msi-merchant"
          placeholder="Ej. Apple Store"
          value={fMSIMerchant}
          onChange={(event) => setFMSIMerchant(event.target.value)}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="msi-total">Monto total</Label>
          <Input
            id="msi-total"
            placeholder="$0.00"
            inputMode="decimal"
            value={fMSITotal}
            onChange={(event) => setFMSITotal(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="msi-months">Meses</Label>
          <Input
            id="msi-months"
            type="number"
            min="2"
            max="60"
            inputMode="numeric"
            value={fMSIMonths}
            onChange={(event) => setFMSIMonths(event.target.value)}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="msi-category">Categoría</Label>
          <select
            id="msi-category"
            className="h-8 w-full rounded-[7px] border border-input bg-background px-2.5 text-[13px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
            value={fMSICategory}
            onChange={(event) => setFMSICategory(event.target.value)}
          >
            <option value="">Sin categoría</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="msi-start-date">Primera mensualidad</Label>
          <Input
            id="msi-start-date"
            type="date"
            value={fMSIStartDate}
            onChange={(event) => setFMSIStartDate(event.target.value)}
          />
        </div>
      </div>
      <p className="rounded-[7px] bg-muted px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
        Se crearán {fMSIMonths || '0'} gastos futuros. La última mensualidad absorbe cualquier
        centavo restante para que el total cuadre exactamente.
      </p>
      {(showMSIFormError || updateMSIMut.error) && (
        <p role="alert" className="text-xs text-destructive">
          {updateMSIMut.error
            ? 'No se pudo actualizar la compra a MSI. Intenta de nuevo.'
            : 'Completa descripción, monto, meses (2–60) y primera mensualidad.'}
        </p>
      )}
    </MockActionPanel>
  )

  const headerAction = (
    <Button size="sm" onClick={openCreatePanel}>
      Agregar cuenta
    </Button>
  )

  const deletePanel = (
    <MockActionPanel
      open={deletingAccount !== null}
      title="Eliminar cuenta"
      description={`¿Eliminar “${deletingAccount?.name ?? ''}”? Esta acción no se puede deshacer.`}
      submitLabel="Eliminar cuenta"
      submitVariant="destructive"
      submitting={deleteMut.isPending}
      onClose={closeDeletePanel}
      onSubmit={() => {
        if (!deletingAccount) return
        deleteMut.reset()
        deleteMut.mutate(deletingAccount.id, { onSuccess: closeDeletePanel })
      }}
    >
      {deleteMut.error && (
        <p role="alert" className="text-xs text-destructive">
          {deleteMut.error instanceof Error
            ? deleteMut.error.message
            : 'No se pudo eliminar la cuenta.'}
        </p>
      )}
    </MockActionPanel>
  )

  const deleteMSIPanel = (
    <MockActionPanel
      open={deletingMSI !== null}
      title="Eliminar compra a MSI"
      description={`¿Eliminar “${deletingMSI?.description ?? ''}” y todas sus mensualidades? El crédito reservado se restaurará.`}
      submitLabel="Eliminar compra"
      submitVariant="destructive"
      submitting={deleteMSIMut.isPending}
      onClose={() => {
        deleteMSIMut.reset()
        setDeletingMSI(null)
      }}
      onSubmit={() => {
        if (!deletingMSI) return
        deleteMSIMut.reset()
        deleteMSIMut.mutate(deletingMSI.id, { onSuccess: () => setDeletingMSI(null) })
      }}
    >
      {deleteMSIMut.error && (
        <p role="alert" className="text-xs text-destructive">
          No se pudo eliminar la compra a MSI.
        </p>
      )}
    </MockActionPanel>
  )

  if (accounts.length === 0) {
    return (
      <>
        <Header
          title="Cuentas"
          subtitle="Centro de control financiero"
          showAssistant
          action={
            <Button size="sm" onClick={openCreatePanel}>
              Agregar cuenta
            </Button>
          }
        />
        <div className="py-4">
          <EmptyState
            title="Sin cuentas registradas"
            description="Agrega tarjetas de débito o crédito para empezar."
          />
        </div>
        {accountPanel}
        {msiPanel}
      </>
    )
  }

  const accountSummary = deriveAccountSummary(accounts, msiPurchases)
  const debitAccounts = accountSummary.filter((a) => a.type === 'debit')
  const creditAccounts = accountSummary.filter((a) => a.type === 'credit')

  const totalDebit = deriveTotalBalance(accountSummary)
  const totalDebt = deriveTotalDebt(accountSummary)
  const totalAvail = totalAvailableCredit(accountSummary)
  const totalLimit = totalCreditLimit(accountSummary)
  const netWorth = totalDebit - totalDebt
  const monthlyMSI = msiMonthlyBurden(msiPurchases)
  const overallUtilization = totalLimit > 0 ? 1 - totalAvail / totalLimit : 0
  const activeMSICount = msiPurchases.filter((m) => m.status === 'active').length

  return (
    <>
      <Header
        title="Cuentas"
        subtitle="Centro de control financiero"
        action={headerAction}
        showAssistant
      />
      <div className="space-y-3.5 py-3">
        {/* Hero summary */}
        <NetWorthHero
          netWorth={netWorth}
          operatingFunds={totalDebit}
          totalDebt={totalDebt}
          availableCredit={totalAvail}
        />

        {/* Operating accounts (debit) */}
        {debitAccounts.length > 0 && (
          <div className="space-y-2">
            <SectionHeader title="Cuentas operativas" count={debitAccounts.length} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {debitAccounts.map((acc) => {
                const sharePct =
                  totalDebit > 0 ? Math.round((acc.balanceOrDebt / totalDebit) * 100) : 0
                return (
                  <DebitCardItem
                    key={acc.id}
                    account={acc}
                    sharePct={sharePct}
                    onEdit={() => openEditPanel(acc)}
                    onDelete={() => openDeletePanel(acc)}
                    onReconcileYield={() => setYieldAccount(acc)}
                  />
                )
              })}
            </div>
          </div>
        )}

        {/* Credit cards */}
        {creditAccounts.length > 0 && (
          <div className="space-y-2">
            <SectionHeader
              title="Tarjetas de crédito"
              count={creditAccounts.length}
              right={
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  {monthlyMSI > 0 && (
                    <span>
                      MSI{' '}
                      <span className="font-medium tabular-nums text-foreground">
                        {formatMoneyCompact(monthlyMSI)}
                      </span>
                      /mes
                    </span>
                  )}
                  <span>
                    Uso global{' '}
                    <span
                      className={cn(
                        'font-medium tabular-nums',
                        overallUtilization >= 0.7
                          ? 'text-[hsl(var(--color-red))]'
                          : 'text-foreground',
                      )}
                    >
                      {Math.round(overallUtilization * 100)}%
                    </span>
                  </span>
                </div>
              }
            />
            <div className="space-y-2">
              {creditAccounts.map((acc) => (
                <CreditCardItem
                  key={acc.id}
                  account={acc}
                  msiPurchases={msiPurchases.filter(
                    (m) => m.accountId === acc.id && m.status === 'active',
                  )}
                  onEdit={() => openEditPanel(acc)}
                  onDelete={() => openDeletePanel(acc)}
                  onEditMSI={openMSIPanel}
                  onDeleteMSI={(purchase) => {
                    deleteMSIMut.reset()
                    setDeletingMSI(purchase)
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {/* Consolidated MSI summary */}
        {activeMSICount > 0 && (
          <div className="space-y-2">
            <SectionHeader title="MSI activos" count={activeMSICount} />
            <Card className="p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] text-muted-foreground">Carga mensual total</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums text-[hsl(var(--color-purple))]">
                    {formatMoney(monthlyMSI)}/mes
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-muted-foreground">Compras a MSI</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums">{activeMSICount}</p>
                </div>
              </div>
            </Card>
          </div>
        )}
      </div>

      {accountPanel}
      {msiPanel}
      {deletePanel}
      {deleteMSIPanel}
      {yieldAccount && (
        <YieldReconciliationPanel
          open
          onClose={() => setYieldAccount(null)}
          account={accounts.find((account) => account.id === yieldAccount.id) ?? yieldAccount}
          categories={categoriesQ.data ?? []}
        />
      )}
    </>
  )
}
