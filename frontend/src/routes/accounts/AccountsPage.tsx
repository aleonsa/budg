import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import { ChatTriggerButton } from '@/components/agent/ChatTriggerButton'
import { EmptyState } from '@/components/common/EmptyState'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { MovementRow } from '@/components/common/MovementRow'
import { Badge, Button, Input, Label, Progress } from '@/components/ui'
import { YieldReconciliationPanel } from '@/features/yields/YieldReconciliationPanel'
import {
  deriveAccountSummary,
  deriveTotalBalance,
  deriveTotalDebt,
  useAccounts,
  useCategories,
  useCreditCardStatements,
  useMSIPurchases,
  useTransactions,
} from '@/hooks/useQueries'
import { api } from '@/lib/api'
import { accountCardBackground } from '@/lib/colors'
import { cycleElapsed, getCreditCardCycles, sumCycleTransactions } from '@/lib/credit-card-cycle'
import { today } from '@/lib/date'
import { formatMoney, formatMoneyWhole, toCents } from '@/lib/format'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { describeYieldTiers, estimateAccountYield } from '@/lib/yield'
import { AccountFormModal } from './AccountFormModal'
import type { AccentColor, Account, AccountWithSummary, Cents, MSIPurchase } from '@/types'

// ── Local helpers ────────────────────────────────────────────

function totalAvailableCredit(accounts: AccountWithSummary[]): Cents {
  return accounts
    .filter((a) => a.type === 'credit')
    .reduce((sum, a) => sum + (a.availableCredit ?? 0), 0)
}

function msiMonthlyBurden(msiPurchases: MSIPurchase[]): Cents {
  return msiPurchases
    .filter((m) => m.status === 'active')
    .reduce((sum, m) => sum + m.installmentAmount, 0)
}

function formatDateShortDay(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

function formatRelativeDay(iso: string, ref: string): string {
  if (iso === ref) return 'Hoy'
  return formatDateShortDay(iso)
}

function creditHealth(usedRate: number): { label: string; accent: AccentColor } {
  if (usedRate < 0.3) return { label: 'Saludable', accent: 'green' }
  if (usedRate < 0.7) return { label: 'Moderado', accent: 'yellow' }
  return { label: 'Alto', accent: 'red' }
}

function centsToInput(cents: number | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2)
}

function hasAccountYield(account: Account): boolean {
  return (
    account.type === 'debit' &&
    ((account.annualYieldBps != null && account.annualYieldBps > 0) ||
      (account.annualYieldTiers?.some((tier) => tier.annualYieldBps > 0) ?? false))
  )
}

// ── Wallet card watermark ────────────────────────────────────

function CardWatermark() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute -bottom-[70px] -right-[34px]"
      width="250"
      height="250"
      viewBox="0 0 32 32"
    >
      <path
        fill="#fff"
        fillOpacity=".09"
        fillRule="evenodd"
        d="M8 6h4v7.1A7 7 0 1 1 10 18V6H8Zm9 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"
        clipRule="evenodd"
      />
    </svg>
  )
}

// ── Alert banner for non-selected credit cards ───────────────

function NonSelectedCardAlert({
  account,
  onSelect,
}: {
  account: AccountWithSummary
  onSelect: () => void
}) {
  const statementsQ = useCreditCardStatements(account.id)
  if (statementsQ.isLoading || typeof account.statementCutDay !== 'number') return null

  const refToday = today()
  const cycles = getCreditCardCycles(account.statementCutDay, account.paymentDueDay ?? 28, refToday)
  const statements = statementsQ.data ?? []
  const overdueStatement = statements.find((statement) => statement.status === 'overdue')
  const previousConfirmed = statements.some(
    (statement) => statement.cycleEndDate === cycles.previous.endDate,
  )

  if (overdueStatement) {
    return (
      <button
        type="button"
        onClick={onSelect}
        className="flex min-h-[44px] w-full items-center gap-2 rounded-2xl bg-[var(--ros)] px-3.5 py-2.5 text-left text-[12px] font-medium text-[var(--rosi)] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
      >
        <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {account.name}: Pago vencido ·{' '}
          {formatMoney(
            Math.max(0, overdueStatement.statementBalance - overdueStatement.paidAmount),
            account.currency,
          )}{' '}
          restantes
        </span>
      </button>
    )
  }

  if (!previousConfirmed) {
    return (
      <button
        type="button"
        onClick={onSelect}
        className="flex min-h-[44px] w-full items-center gap-2 rounded-2xl bg-[var(--ocr)] px-3.5 py-2.5 text-left text-[12px] font-medium text-[var(--ocri)] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
      >
        <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {account.name}: Corte del {formatDateShortDay(cycles.previous.endDate)} sin confirmar
        </span>
      </button>
    )
  }

  return null
}

// ── Selected credit card cycle & MSI details ─────────────────

function CreditCardSelectedDetails({
  account,
  msiPurchases,
  onEditMSI,
  onDeleteMSI,
}: {
  account: AccountWithSummary
  msiPurchases: MSIPurchase[]
  onEditMSI: (purchase: MSIPurchase) => void
  onDeleteMSI: (purchase: MSIPurchase) => void
}) {
  const [msiOpen, setMsiOpen] = useState(false)
  const transactionsQ = useTransactions()
  const statementsQ = useCreditCardStatements(account.id)

  const limit = account.creditLimit ?? 0
  const available = account.availableCredit ?? 0
  const usedRate = limit > 0 ? Math.min(1, Math.max(0, 1 - available / limit)) : 0
  const health = creditHealth(usedRate)
  const msiMonthly = msiPurchases.reduce((sum, msi) => sum + msi.installmentAmount, 0)

  const cutDay = account.statementCutDay
  const hasCycle = typeof cutDay === 'number'
  const refToday = today()
  const cycles = hasCycle
    ? getCreditCardCycles(cutDay, account.paymentDueDay ?? 28, refToday)
    : null
  const statements = statementsQ.data ?? []
  const cycleLoading = transactionsQ.isLoading || statementsQ.isLoading
  const openCycleTotal = cycles
    ? sumCycleTransactions(
        transactionsQ.data ?? [],
        account.id,
        cycles.open.startDate,
        cycles.open.endDate,
        refToday,
        statements,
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
  const elapsed = cycles ? cycleElapsed(cycles.open, refToday) : null

  return (
    <div className="space-y-2.5">
      {!cycleLoading && overdueStatement && (
        <div className="flex items-center gap-2 rounded-2xl bg-[var(--ros)] px-3.5 py-2.5 text-[12px] font-medium text-[var(--rosi)]">
          <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Pago vencido · corte {formatDateShortDay(overdueStatement.cycleEndDate)} ·{' '}
            {formatMoney(
              Math.max(0, overdueStatement.statementBalance - overdueStatement.paidAmount),
              account.currency,
            )}{' '}
            restantes
          </span>
        </div>
      )}

      {!cycleLoading && !overdueStatement && cycles && !previousConfirmed && (
        <div className="flex items-center gap-2 rounded-2xl bg-[var(--ocr)] px-3.5 py-2.5 text-[12px] font-medium text-[var(--ocri)]">
          <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Corte del {formatDateShortDay(cycles.previous.endDate)} sin confirmar</span>
        </div>
      )}

      <div className="rounded-[20px] bg-[var(--surf)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Badge accent={health.accent}>{health.label}</Badge>
            <span className="text-[12px] tabular-nums text-[var(--mut)]">
              {Math.round(usedRate * 100)}% usado · Disp. {formatMoney(available, account.currency)}{' '}
              / {formatMoney(limit, account.currency)}
            </span>
          </div>
          {(account.statementCutDay !== undefined || account.paymentDueDay !== undefined) && (
            <span className="text-[12px] text-[var(--mut)]">
              {account.statementCutDay !== undefined && `Corte ${account.statementCutDay}`}
              {account.statementCutDay !== undefined &&
                account.paymentDueDay !== undefined &&
                ' · '}
              {account.paymentDueDay !== undefined && `Pago ${account.paymentDueDay}`}
            </span>
          )}
        </div>

        {cycles && (
          <div className="mt-3 rounded-2xl bg-[var(--bg)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] text-[var(--mut)]">Saldo al siguiente corte</span>
              <span className="text-[12px] tabular-nums text-[var(--mut)]">
                {elapsed && elapsed.daysLeft === 0
                  ? 'corte hoy'
                  : elapsed && elapsed.daysLeft === 1
                    ? 'falta 1 día'
                    : `faltan ${elapsed?.daysLeft ?? 0} días`}
              </span>
            </div>
            <p className="mt-0.5 text-[16px] font-semibold tabular-nums text-[var(--fg)]">
              {cycleLoading ? '…' : formatMoney(nextStatementEstimate, account.currency)}
            </p>
            <Progress
              value={elapsed?.ratio ?? 0}
              accent="blue"
              className="mt-2 h-1.5"
              aria-label={`Días transcurridos del ciclo de ${account.name}`}
            />
            <p className="mt-1.5 text-[11px] text-[var(--mut)]">
              Corte {formatDateShortDay(cycles.open.endDate)} ·{' '}
              {cycleLoading
                ? '…'
                : `compras del ciclo ${formatMoney(openCycleTotal, account.currency)}`}
            </p>
          </div>
        )}

        {msiPurchases.length > 0 && (
          <div className="mt-3 border-t border-[var(--line)]/60 pt-2">
            <button
              type="button"
              aria-expanded={msiOpen}
              aria-controls={`msi-list-${account.id}`}
              onClick={() => setMsiOpen((open) => !open)}
              className="flex min-h-[44px] w-full items-center justify-between gap-2 text-left"
            >
              <span className="text-[13px] font-semibold text-[var(--fg)]">
                {msiPurchases.length} MSI activo{msiPurchases.length === 1 ? '' : 's'}
              </span>
              <span className="ml-auto text-[12px] font-semibold tabular-nums text-[var(--ciri)]">
                {formatMoney(msiMonthly, account.currency)}/mes
              </span>
              <ChevronDown
                className={cn(
                  'h-4 w-4 shrink-0 text-[var(--mut)] transition-transform motion-reduce:transition-none',
                  msiOpen && 'rotate-180',
                )}
              />
            </button>
            {msiOpen && (
              <div id={`msi-list-${account.id}`} className="mt-2 space-y-3">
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
        )}
      </div>
    </div>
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
    <div className="rounded-2xl bg-[var(--bg)] p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold text-[var(--fg)]">
            {msi.description}
          </span>
          {msi.merchant && (
            <span className="hidden shrink-0 truncate text-[11px] text-[var(--mut)] sm:inline">
              · {msi.merchant}
            </span>
          )}
        </div>
        <span className="shrink-0 text-[12px] font-semibold tabular-nums text-[var(--mut)]">
          {formatMoney(msi.installmentAmount)}/mes
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <Progress
          value={pct}
          accent="purple"
          aria-label={`Cuotas pagadas de ${msi.description}`}
          className="h-1.5 flex-1"
        />
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--mut)]">
          {msi.installmentsPaid}/{msi.installmentCount}
        </span>
        {msi.nextInstallmentDate && (
          <span className="shrink-0 text-[11px] text-[var(--mut)]">
            · {formatDateShortDay(msi.nextInstallmentDate)}
          </span>
        )}
        {remaining > 0 && (
          <span className="hidden shrink-0 text-[11px] text-[var(--mut)] sm:inline">
            · {remaining} restan
          </span>
        )}
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <button
          type="button"
          aria-label={`Editar MSI ${msi.description}`}
          onClick={onEdit}
          className="min-h-[44px] rounded-full px-3 text-[12px] font-semibold text-[var(--fg)] hover:bg-[var(--ctrl)]"
        >
          Editar
        </button>
        <button
          type="button"
          aria-label={`Eliminar MSI ${msi.description}`}
          onClick={onDelete}
          className="min-h-[44px] rounded-full px-3 text-[12px] font-semibold text-[var(--neg)] hover:bg-[var(--ctrl)]"
        >
          Eliminar
        </button>
      </div>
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
  const [yieldAccount, setYieldAccount] = useState<Account | null>(null)
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)

  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const msiQ = useMSIPurchases()
  const transactionsQ = useTransactions()
  const queryClient = useQueryClient()

  // MSI edit form state
  const [fMSIAccount, setFMSIAccount] = useState('')
  const [fMSICategory, setFMSICategory] = useState('')
  const [fMSIDescription, setFMSIDescription] = useState('')
  const [fMSIMerchant, setFMSIMerchant] = useState('')
  const [fMSITotal, setFMSITotal] = useState('')
  const [fMSIMonths, setFMSIMonths] = useState('12')
  const [fMSIStartDate, setFMSIStartDate] = useState(today)
  const [showMSIFormError, setShowMSIFormError] = useState(false)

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

  const openCreatePanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingAccount(null)
    setIsAccountPanelOpen(true)
  }

  const openEditPanel = (account: Account) => {
    createMut.reset()
    updateMut.reset()
    setEditingAccount(account)
    setIsAccountPanelOpen(true)
  }

  const closePanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingAccount(null)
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
      <div className="mx-auto max-w-2xl space-y-4 pb-8">
        <header className="flex min-h-[44px] items-center justify-between pt-4">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]">
            Cuentas
          </h1>
          <ChatTriggerButton className="sm:hidden" />
        </header>
        <div role="status" className="flex h-64 items-center justify-center">
          <span className="text-xs text-[var(--mut)]">Cargando…</span>
        </div>
      </div>
    )
  }

  if (accountsQ.isError || categoriesQ.isError || msiQ.isError) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pb-8">
        <header className="flex min-h-[44px] items-center justify-between pt-4">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]">
            Cuentas
          </h1>
          <ChatTriggerButton className="sm:hidden" />
        </header>
        <div
          role="alert"
          className="rounded-[20px] bg-[var(--surf)] px-4 py-8 text-center text-sm text-[var(--neg)]"
        >
          No se pudieron cargar las cuentas.
        </div>
      </div>
    )
  }

  const accounts = accountsQ.data ?? []
  const allCategories = categoriesQ.data ?? []
  const expenseCategories = allCategories.filter((c) => c.kind === 'expense')
  const categoryMap = new Map(allCategories.map((c) => [c.id, c]))
  const msiPurchases = msiQ.data ?? []
  const transactions = transactionsQ.data ?? []

  const creditAccountCandidates = accounts.filter((account) => account.type === 'credit')
  const creditAccountOptions = creditAccountCandidates.filter(
    (account) => account.balanceTrackingEnabled || account.id === editingMSI?.accountId,
  )

  const accountModal = (
    <AccountFormModal
      open={isAccountPanelOpen}
      editingAccount={editingAccount}
      submitting={editingAccount ? updateMut.isPending : createMut.isPending}
      error={editingAccount ? updateMut.error : createMut.error}
      onClose={closePanel}
      onCreate={(input) => {
        createMut.reset()
        createMut.mutate(input, { onSuccess: closePanel })
      }}
      onUpdate={(id, patch) => {
        updateMut.reset()
        updateMut.mutate({ id, patch }, { onSuccess: closePanel })
      }}
    />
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
          className="h-11 w-full rounded-xl border border-input bg-background px-3 text-[14px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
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
          <p className="text-[11px] text-[var(--mut)]">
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
            className="h-11 w-full rounded-xl border border-input bg-background px-3 text-[14px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
            value={fMSICategory}
            onChange={(event) => setFMSICategory(event.target.value)}
          >
            <option value="">Sin categoría</option>
            {expenseCategories.map((category) => (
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
      <p className="rounded-xl bg-[var(--bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--mut)]">
        Se crearán {fMSIMonths || '0'} gastos futuros. La última mensualidad absorbe cualquier
        centavo restante para que el total cuadre exactamente.
      </p>
      {(showMSIFormError || updateMSIMut.error) && (
        <p role="alert" className="text-xs text-[var(--neg)]">
          {updateMSIMut.error
            ? 'No se pudo actualizar la compra a MSI. Intenta de nuevo.'
            : 'Completa descripción, monto, meses (2–60) y primera mensualidad.'}
        </p>
      )}
    </MockActionPanel>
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
        <p role="alert" className="text-xs text-[var(--neg)]">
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
        <p role="alert" className="text-xs text-[var(--neg)]">
          No se pudo eliminar la compra a MSI.
        </p>
      )}
    </MockActionPanel>
  )

  if (accounts.length === 0) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pb-8">
        <header className="flex min-h-[44px] items-center justify-between pt-4">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]">
            Cuentas
          </h1>
          <ChatTriggerButton className="sm:hidden" />
        </header>
        <EmptyState
          title="Sin cuentas registradas"
          description="Agrega tarjetas de débito, crédito o ahorro para empezar."
          action={
            <Button
              size="sm"
              onClick={openCreatePanel}
              className="min-h-[44px] rounded-full bg-[var(--fg)] px-5 text-[13px] font-semibold text-[var(--inv)]"
            >
              Agregar cuenta
            </Button>
          }
        />
        {accountModal}
        {msiPanel}
      </div>
    )
  }

  const accountSummary = deriveAccountSummary(accounts, msiPurchases)
  const totalDebit = deriveTotalBalance(accountSummary)
  const totalDebt = deriveTotalDebt(accountSummary)
  const totalAvail = totalAvailableCredit(accountSummary)
  const netWorth = totalDebit - totalDebt
  const monthlyMSI = msiMonthlyBurden(msiPurchases)
  const activeMSICount = msiPurchases.filter((m) => m.status === 'active').length

  const defaultSelectedIndex = (() => {
    const firstCredit = accountSummary.findIndex((a) => a.type === 'credit')
    return firstCredit >= 0 ? firstCredit : 0
  })()

  const resolvedIndex = (() => {
    if (!selectedAccountId) return defaultSelectedIndex
    const found = accountSummary.findIndex((a) => a.id === selectedAccountId)
    return found >= 0 ? found : defaultSelectedIndex
  })()

  const selected = accountSummary[resolvedIndex]
  const refToday = today()
  const cardStep = accountSummary.length <= 4 ? 60 : 48
  const cardHeight = 200
  const stackHeight =
    accountSummary.length <= 1 ? cardHeight : (accountSummary.length - 1) * cardStep + cardHeight

  const selectedYield = hasAccountYield(selected) ? estimateAccountYield(selected, refToday) : null
  const selectedMSI = msiPurchases.filter(
    (m) => m.accountId === selected.id && m.status === 'active',
  )

  const recentForSelected = transactions
    .filter(
      (tx) =>
        tx.date <= refToday &&
        (tx.accountId === selected.id ||
          (tx.type === 'transfer' && tx.transferToAccountId === selected.id)),
    )
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
    .slice(0, 4)

  const otherCreditAccounts = accountSummary.filter(
    (acc) => acc.type === 'credit' && acc.id !== selected.id,
  )

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-8">
      {/* Header + Tienes X y debes Y */}
      <header className="pt-4">
        <div className="flex min-h-[44px] items-center justify-between gap-2">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]">
            Cuentas
          </h1>
          <ChatTriggerButton className="sm:hidden" />
        </div>
        <p className="mt-1 text-[14px] text-[var(--mut)]">
          Tienes{' '}
          <span className="font-semibold tabular-nums text-[var(--pos)]">
            {formatMoneyWhole(totalDebit)}
          </span>{' '}
          y debes{' '}
          <span className="font-semibold tabular-nums text-[var(--fg)]">
            {formatMoneyWhole(totalDebt)}
          </span>
        </p>
      </header>

      {/* Alerts for non-selected credit cards so overdue/unconfirmed cuts are never hidden */}
      {otherCreditAccounts.length > 0 && (
        <div className="space-y-2">
          {otherCreditAccounts.map((acc) => (
            <NonSelectedCardAlert
              key={acc.id}
              account={acc}
              onSelect={() => setSelectedAccountId(acc.id)}
            />
          ))}
        </div>
      )}

      {/* Interactive Wallet Stack */}
      <div
        className="relative overflow-hidden rounded-[22px]"
        style={{ height: `${stackHeight}px` }}
        role="region"
        aria-label="Tarjetas y cuentas"
      >
        {accountSummary.map((acc, index) => {
          const isSelected = index === resolvedIndex
          const y = index * cardStep + (index > resolvedIndex ? 144 : 0)
          const isCredit = acc.type === 'credit'
          const limit = acc.creditLimit ?? 0
          const available = acc.availableCredit ?? 0
          const usedPct =
            limit > 0 ? Math.min(100, Math.max(0, Math.round((1 - available / limit) * 100))) : 0
          const sharePct = totalDebit > 0 ? Math.round((acc.balanceOrDebt / totalDebit) * 100) : 0
          const cycles =
            isCredit &&
            typeof acc.statementCutDay === 'number' &&
            typeof acc.paymentDueDay === 'number'
              ? getCreditCardCycles(acc.statementCutDay, acc.paymentDueDay, refToday)
              : null
          const nextDueDate = cycles
            ? cycles.previous.paymentDueDate >= refToday
              ? cycles.previous.paymentDueDate
              : cycles.open.paymentDueDate
            : null
          const accYield = hasAccountYield(acc) ? estimateAccountYield(acc, refToday) : null

          const note = isCredit
            ? `${limit > 0 ? `Disp. ${formatMoneyWhole(available, acc.currency)} / ${formatMoneyWhole(limit, acc.currency)} · ` : ''}Usaste ${usedPct}% de tu límite.${nextDueDate ? ` Pagas el ${formatDateShortDay(nextDueDate)}` : ''}`
            : accYield
              ? `Rinde ${describeYieldTiers(acc.annualYieldBps, acc.annualYieldTiers, acc.currency)} · ≈ ${formatMoneyWhole(accYield.monthly, acc.currency)}/mes`
              : acc.institution
                ? `${acc.institution} · ${sharePct}% de tus fondos`
                : `${sharePct}% de tus fondos`

          return (
            <button
              key={acc.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setSelectedAccountId(acc.id)}
              className="absolute left-0 top-0 h-[200px] w-full overflow-hidden rounded-[22px] text-left text-white shadow-[0_-6px_18px_rgba(23,23,23,0.16)] transition-transform duration-500 ease-out focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-white motion-reduce:transition-none"
              style={{
                background: accountCardBackground(acc),
                transform: `translateY(${y}px)`,
              }}
            >
              <CardWatermark />
              <span className="absolute left-5 right-5 top-[18px] flex items-baseline justify-between gap-2 text-[16px] font-semibold">
                <span className="truncate">{acc.name}</span>
                <span className="shrink-0 tabular-nums">
                  {formatMoney(acc.balanceOrDebt, acc.currency)}
                </span>
              </span>

              <span className="absolute bottom-[18px] left-5 right-5 block">
                {isCredit && (
                  <span
                    aria-hidden="true"
                    className="mb-2.5 block h-2 w-[210px] max-w-full overflow-hidden rounded-full bg-white/25"
                  >
                    <span
                      className="block h-full rounded-full bg-white transition-[width] duration-500 motion-reduce:transition-none"
                      style={{ width: `${usedPct}%` }}
                    />
                  </span>
                )}
                <span className="block truncate text-[13px] text-white/90">{note}</span>
                {acc.last4 && (
                  <span className="mt-0.5 block text-[13px] tabular-nums text-white/80">
                    Termina en {acc.last4}
                  </span>
                )}
              </span>
            </button>
          )
        })}
      </div>

      {/* Primary contextual 2-button bar */}
      <div className="grid grid-cols-2 gap-2">
        {selected.type === 'credit' ? (
          <Link
            to={`/accounts/${selected.id}`}
            className="flex h-12 items-center justify-center rounded-full bg-[var(--fg)] text-[14px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            Pagar la tarjeta
          </Link>
        ) : selectedYield ? (
          <button
            type="button"
            onClick={() => setYieldAccount(selected)}
            className="flex h-12 items-center justify-center rounded-full bg-[var(--fg)] text-[14px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            Conciliar rendimientos
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openEditPanel(selected)}
            className="flex h-12 items-center justify-center rounded-full bg-[var(--fg)] text-[14px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            Editar cuenta
          </button>
        )}

        <button
          type="button"
          onClick={openCreatePanel}
          className="flex h-12 items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
        >
          Agregar cuenta
        </button>
      </div>

      {/* Selected account management & status */}
      <div className="space-y-3">
        {selected.type === 'credit' && (
          <CreditCardSelectedDetails
            account={selected}
            msiPurchases={selectedMSI}
            onEditMSI={openMSIPanel}
            onDeleteMSI={(purchase) => {
              deleteMSIMut.reset()
              setDeletingMSI(purchase)
            }}
          />
        )}

        {selectedYield && (
          <div className="rounded-[20px] bg-[var(--sal)] p-4 text-[13px]">
            <p className="font-semibold text-[var(--sali)]">
              Rinde{' '}
              {describeYieldTiers(
                selected.annualYieldBps,
                selected.annualYieldTiers,
                selected.currency,
              )}{' '}
              · ≈ {formatMoney(selectedYield.monthly, selected.currency)}/mes
            </p>
            <p className="mt-1 text-[12px] text-[var(--mut)]">
              {selectedYield.since
                ? `≈ +${formatMoney(selectedYield.accrued, selected.currency)} generados desde ${formatDateShortDay(selectedYield.since)}`
                : 'Activa el seguimiento de saldo para estimar lo generado'}
            </p>
          </div>
        )}

        {/* Manage selected account (edit / delete / credit detail) */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-[var(--surf)] px-4 py-2">
          <span className="text-[13px] font-medium text-[var(--mut)]">
            {selected.name}
            {selected.institution ? ` · ${selected.institution}` : ''}
          </span>
          <div className="flex items-center gap-1">
            {selected.type === 'credit' && (
              <Link
                to={`/accounts/${selected.id}`}
                className="inline-flex min-h-[44px] items-center rounded-full px-3 text-[13px] font-semibold text-[var(--fg)] hover:bg-[var(--ctrl)]"
              >
                Ver detalle
              </Link>
            )}
            <button
              type="button"
              aria-label={`Editar ${selected.name}`}
              onClick={() => openEditPanel(selected)}
              className="min-h-[44px] rounded-full px-3 text-[13px] font-semibold text-[var(--fg)] hover:bg-[var(--ctrl)]"
            >
              Editar
            </button>
            <button
              type="button"
              aria-label={`Eliminar ${selected.name}`}
              onClick={() => openDeletePanel(selected)}
              className="min-h-[44px] rounded-full px-3 text-[13px] font-semibold text-[var(--neg)] hover:bg-[var(--ctrl)]"
            >
              Eliminar
            </button>
          </div>
        </div>
      </div>

      {/* Lo último en [Cuenta seleccionada] */}
      <section aria-label={`Lo último en ${selected.name}`}>
        <h2 className="mb-2 px-1 text-[16px] font-semibold text-[var(--fg)]">
          Lo último en {selected.name}
        </h2>
        {transactionsQ.isLoading ? (
          <p role="status" className="px-1 text-[13px] text-[var(--mut)]">
            Cargando movimientos…
          </p>
        ) : transactionsQ.isError ? (
          <p role="alert" className="px-1 text-[13px] text-[var(--neg)]">
            No se pudieron cargar los movimientos recientes.
          </p>
        ) : recentForSelected.length === 0 ? (
          <p className="px-1 text-[13px] text-[var(--mut)]">Sin movimientos recientes.</p>
        ) : (
          <div className="overflow-hidden rounded-[20px] bg-[var(--surf)] p-2">
            {recentForSelected.map((tx) => {
              const cat = tx.categoryId ? categoryMap.get(tx.categoryId) : undefined
              const incoming = tx.type === 'transfer' && tx.transferToAccountId === selected.id
              return (
                <MovementRow
                  key={tx.id}
                  description={tx.description}
                  subtitle={formatRelativeDay(tx.date, refToday)}
                  amount={tx.amount}
                  type={tx.type}
                  iconName={cat?.icon ?? 'Repeat'}
                  color={cat?.color ?? 'gray'}
                  incoming={incoming}
                  badge={tx.msiPurchaseId ? 'MSI' : undefined}
                />
              )
            })}
          </div>
        )}
      </section>

      {/* Consolidated exact totals (net worth, operating funds, debt, available credit, MSI) */}
      <section aria-label="Resumen patrimonial" className="rounded-[20px] bg-[var(--surf)] p-4">
        <div className="flex items-baseline justify-between">
          <span className="text-[13px] text-[var(--mut)]">Patrimonio neto</span>
          <span
            className={cn(
              'text-[16px] font-semibold tabular-nums',
              netWorth >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]',
            )}
          >
            {formatMoney(netWorth)}
          </span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <p className="text-[var(--mut)]">Fondos operativos</p>
            <p className="mt-0.5 font-semibold tabular-nums text-[var(--fg)]">
              {formatMoney(totalDebit)}
            </p>
          </div>
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <p className="text-[var(--mut)]">Deuda total</p>
            <p className="mt-0.5 font-semibold tabular-nums text-[var(--fg)]">
              {formatMoney(totalDebt)}
            </p>
          </div>
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <p className="text-[var(--mut)]">Crédito disp.</p>
            <p className="mt-0.5 font-semibold tabular-nums text-[var(--fg)]">
              {formatMoney(totalAvail)}
            </p>
          </div>
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <p className="text-[var(--mut)]">MSI ({activeMSICount})</p>
            <p className="mt-0.5 font-semibold tabular-nums text-[var(--ciri)]">
              {formatMoney(monthlyMSI)}/mes
            </p>
          </div>
        </div>
      </section>

      {accountModal}
      {msiPanel}
      {deletePanel}
      {deleteMSIPanel}
      {yieldAccount && (
        <YieldReconciliationPanel
          open
          onClose={() => setYieldAccount(null)}
          account={accounts.find((account) => account.id === yieldAccount.id) ?? yieldAccount}
          categories={allCategories}
        />
      )}
    </div>
  )
}
