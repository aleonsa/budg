import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Landmark,
  TriangleAlert,
} from 'lucide-react'
import { Link, useParams } from 'react-router'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label, Progress } from '@/components/ui'
import { StatementReconciliationPanel } from '@/features/statements/StatementReconciliationPanel'
import { TransactionRow } from '@/features/transactions/TransactionRow'
import {
  useAccounts,
  useCategories,
  useCreditCardStatements,
  useMSIPurchases,
  useTransactions,
} from '@/hooks/useQueries'
import { api } from '@/lib/api'
import { accountCardBackground } from '@/lib/colors'
import { getCreditCardCycles, sumCycleTransactions } from '@/lib/credit-card-cycle'
import { today } from '@/lib/date'
import { formatMoney, formatMoneyWhole, toCents } from '@/lib/format'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { AccountFormModal } from './AccountFormModal'
import type { Account, CreditCardStatement, CreditCardStatementStatus, Transaction } from '@/types'

const statementStatus: Record<CreditCardStatementStatus, { label: string; toneClass: string }> = {
  pending: { label: 'Pendiente', toneClass: 'text-[var(--pizi)]' },
  partial: { label: 'Pago parcial', toneClass: 'text-[var(--warn)]' },
  paid: { label: 'Pagado', toneClass: 'text-[var(--pos)]' },
  overdue: { label: 'Vencido', toneClass: 'text-[var(--neg)]' },
}

type PayOptionId = 'min' | 'no-interest' | 'all'

function formatDate(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

function formatDayMonth(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

function formatMonthLabel(value: string): string {
  const raw = new Date(`${value}T00:00:00`).toLocaleDateString('es-MX', { month: 'long' })
  return raw[0].toLocaleUpperCase('es-MX') + raw.slice(1)
}

function daysBetweenISO(fromISO: string, toISO: string): number {
  const a = Date.parse(`${fromISO}T00:00:00Z`)
  const b = Date.parse(`${toISO}T00:00:00Z`)
  return Math.round((b - a) / 86_400_000)
}

function cycleTransactions(
  transactions: Transaction[],
  accountId: string,
  start: string,
  end: string,
) {
  return transactions.filter(
    (tx) =>
      (tx.accountId === accountId ||
        (tx.type === 'transfer' && tx.transferToAccountId === accountId)) &&
      tx.date >= start &&
      tx.date <= end,
  )
}

function isValidMoney(value: string, allowZero = false): boolean {
  const normalized = value.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return false
  const cents = toCents(normalized)
  return allowZero ? cents >= 0 : cents > 0
}

function CardWatermark() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute -bottom-[80px] -right-[34px]"
      width="250"
      height="250"
      viewBox="0 0 32 32"
    >
      <path
        fill="#fff"
        fillOpacity=".07"
        fillRule="evenodd"
        d="M8 6h4v7.1A7 7 0 1 1 10 18V6H8Zm9 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"
        clipRule="evenodd"
      />
    </svg>
  )
}

export default function CreditCardDetailPage() {
  const { accountId = '' } = useParams()
  const accountsQ = useAccounts()
  const transactionsQ = useTransactions()
  const statementsQ = useCreditCardStatements(accountId)
  const categoriesQ = useCategories()
  const msiQ = useMSIPurchases()
  const queryClient = useQueryClient()

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [paymentOpen, setPaymentOpen] = useState(false)
  const [editCardOpen, setEditCardOpen] = useState(false)
  const [statementBalance, setStatementBalance] = useState('')
  const [minimumPayment, setMinimumPayment] = useState('')
  const [paymentAmount, setPaymentAmount] = useState('')
  const [sourceAccountId, setSourceAccountId] = useState('')
  const [selectedStatementId, setSelectedStatementId] = useState('')
  const [paymentIdempotencyKey, setPaymentIdempotencyKey] = useState('')
  const [reconcileOpen, setReconcileOpen] = useState(false)
  const [reconcileDebt, setReconcileDebt] = useState('')
  const [formError, setFormError] = useState('')
  const [msiOpen, setMsiOpen] = useState(true)
  const [statementPdfOpen, setStatementPdfOpen] = useState(false)
  const [selectedPayOption, setSelectedPayOption] = useState<PayOptionId>('no-interest')

  const account = accountsQ.data?.find((item) => item.id === accountId)
  const transactions = transactionsQ.data ?? []
  const statements = statementsQ.data ?? []
  const categories = categoriesQ.data ?? []
  const msiPurchases = (msiQ.data ?? []).filter(
    (purchase) => purchase.accountId === accountId && purchase.status === 'active',
  )
  const debitAccounts = (accountsQ.data ?? []).filter(
    (item) => item.type === 'debit' && item.currency === account?.currency && item.isActive,
  )

  const refToday = today()
  const cutDay = account?.statementCutDay ?? 1
  const dueDay = account?.paymentDueDay ?? 20
  const cycles = getCreditCardCycles(cutDay, dueDay, refToday)
  const openTransactions = cycleTransactions(
    transactions,
    accountId,
    cycles.open.startDate,
    cycles.open.endDate,
  ).filter((transaction) => transaction.date <= refToday)
  const openCycleTotal = sumCycleTransactions(
    transactions,
    accountId,
    cycles.open.startDate,
    cycles.open.endDate,
    refToday,
  )
  const previousEstimate = Math.max(
    0,
    sumCycleTransactions(
      transactions,
      accountId,
      cycles.previous.startDate,
      cycles.previous.endDate,
      refToday,
    ),
  )
  const previousStatement = statements.find(
    (statement) => statement.cycleEndDate === cycles.previous.endDate,
  )
  const unpaidStatements = statements.filter((statement) => statement.status !== 'paid')
  const overdueStatement = statements.find((statement) => statement.status === 'overdue')
  const unpaidRemainder = unpaidStatements.reduce(
    (sum, statement) => sum + Math.max(0, statement.statementBalance - statement.paidAmount),
    0,
  )
  const nextStatementEstimate = Math.max(0, openCycleTotal + unpaidRemainder)
  const currentDebt = Math.max(0, (account?.creditLimit ?? 0) - (account?.availableCredit ?? 0))
  const availableCredit = account?.availableCredit ?? 0
  const creditLimit = account?.creditLimit ?? 0
  const utilizationPct =
    creditLimit > 0 ? Math.min(100, Math.max(0, Math.round((currentDebt / creditLimit) * 100))) : 0
  const msiMonthly = msiPurchases.reduce((sum, purchase) => sum + purchase.installmentAmount, 0)

  const confirmMutation = useMutation({
    mutationFn: () =>
      api.confirmCreditCardStatement(accountId, {
        cycleStartDate: cycles.previous.startDate,
        cycleEndDate: cycles.previous.endDate,
        paymentDueDate: cycles.previous.paymentDueDate,
        statementBalance: toCents(statementBalance),
        minimumPayment: minimumPayment ? toCents(minimumPayment) : undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.creditCardStatements(accountId) })
      setConfirmOpen(false)
    },
  })

  const paymentMutation = useMutation({
    mutationFn: async () => {
      const source = debitAccounts.find((item) => item.id === sourceAccountId)
      if (!account || !source) throw new Error('missing account')
      const enteredCents = toCents(paymentAmount)
      const targetStatement = selectedStatementId
        ? unpaidStatements.find((st) => st.id === selectedStatementId)
        : undefined
      const statementRemaining = targetStatement
        ? Math.max(0, targetStatement.statementBalance - targetStatement.paidAmount)
        : 0

      // Split payments exceeding the remaining statement balance so the statement portion settles
      // the cut and the excess is posted unlinked to reduce the open cycle estimate cleanly.
      if (targetStatement && statementRemaining > 0 && enteredCents > statementRemaining) {
        await api.createTransaction(
          {
            accountId: source.id,
            transferToAccountId: account.id,
            creditCardStatementId: targetStatement.id,
            type: 'transfer',
            amount: statementRemaining,
            categoryId: null,
            date: today(),
            description: `Pago ${account.name}`,
            affectsBalance: true,
          },
          { idempotencyKey: paymentIdempotencyKey },
        )
        return api.createTransaction(
          {
            accountId: source.id,
            transferToAccountId: account.id,
            creditCardStatementId: undefined,
            type: 'transfer',
            amount: enteredCents - statementRemaining,
            categoryId: null,
            date: today(),
            description: `Abono adelantado ${account.name}`,
            affectsBalance: true,
          },
          { idempotencyKey: `${paymentIdempotencyKey}-excess` },
        )
      }

      return api.createTransaction(
        {
          accountId: source.id,
          transferToAccountId: account.id,
          creditCardStatementId: selectedStatementId || undefined,
          type: 'transfer',
          amount: enteredCents,
          categoryId: null,
          date: today(),
          description: `Pago ${account.name}`,
          affectsBalance: true,
        },
        { idempotencyKey: paymentIdempotencyKey },
      )
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
      queryClient.invalidateQueries({ queryKey: queryKeys.creditCardStatements(accountId) })
      setPaymentOpen(false)
    },
  })

  const activationMutation = useMutation({
    mutationFn: ({ id, currentAmount }: { id: string; currentAmount: number }) =>
      api.enableBalanceTracking(id, currentAmount),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
    },
  })

  const reconcileMutation = useMutation({
    mutationFn: () =>
      api.reconcileBalance(accountId, (account?.creditLimit ?? 0) - toCents(reconcileDebt)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      setReconcileOpen(false)
    },
  })

  const editAccountMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Account> }) =>
      api.updateAccount(id, patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
      setEditCardOpen(false)
    },
  })

  const isLoading =
    accountsQ.isLoading ||
    transactionsQ.isLoading ||
    statementsQ.isLoading ||
    categoriesQ.isLoading ||
    msiQ.isLoading
  const isError =
    accountsQ.isError ||
    transactionsQ.isError ||
    statementsQ.isError ||
    categoriesQ.isError ||
    msiQ.isError

  const openConfirm = () => {
    confirmMutation.reset()
    setStatementBalance(String((previousStatement?.statementBalance ?? previousEstimate) / 100))
    setMinimumPayment(
      previousStatement?.minimumPayment ? String(previousStatement.minimumPayment / 100) : '',
    )
    setFormError('')
    setConfirmOpen(true)
  }

  const openPayment = (statement?: CreditCardStatement | null, presetAmountCents?: number) => {
    paymentMutation.reset()
    const target = statement === null ? undefined : (statement ?? unpaidStatements[0])
    setSelectedStatementId(target?.id ?? '')
    const resolvedCents =
      presetAmountCents !== undefined
        ? presetAmountCents
        : target
          ? Math.max(0, target.statementBalance - target.paidAmount)
          : currentDebt
    setPaymentAmount(resolvedCents > 0 ? String(resolvedCents / 100) : '')
    setSourceAccountId(debitAccounts[0]?.id ?? '')
    setPaymentIdempotencyKey(crypto.randomUUID())
    setFormError('')
    setPaymentOpen(true)
  }

  if (isLoading) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-[var(--mut)]">
        Cargando…
      </div>
    )
  }

  if (isError || !account || account.type !== 'credit') {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pt-4">
        <div className="flex min-h-[44px] items-center gap-1">
          <Link
            to="/accounts"
            aria-label="Volver"
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
          >
            <ChevronLeft className="h-6 w-6" aria-hidden="true" />
          </Link>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
            Tarjeta no disponible
          </h1>
        </div>
        <div className="py-10 text-center">
          <p role="alert" className="text-sm text-[var(--neg)]">
            No se pudo cargar esta tarjeta de crédito.
          </p>
          <Link to="/accounts" className="mt-3 inline-block text-xs font-medium underline">
            Volver a cuentas
          </Link>
        </div>
      </div>
    )
  }

  if (!account.statementCutDay || !account.paymentDueDay) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pb-8 pt-4">
        <div className="flex min-h-[44px] items-center gap-1">
          <Link
            to="/accounts"
            aria-label="Volver"
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--fg)] hover:bg-[var(--ctrl)]"
          >
            <ChevronLeft className="h-6 w-6" aria-hidden="true" />
          </Link>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
            {account.name}
          </h1>
        </div>
        <div className="rounded-[20px] bg-[var(--surf)] p-6 text-center">
          <CalendarDays className="mx-auto h-6 w-6 text-[var(--mut)]" aria-hidden="true" />
          <h2 className="mt-2 text-sm font-semibold text-[var(--fg)]">
            Configura corte y fecha de pago
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--mut)]">
            Budg necesita ambos días para calcular ciclos sin inventar fechas.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Button
              size="sm"
              className="min-h-[44px] rounded-full px-5"
              onClick={() => setEditCardOpen(true)}
            >
              Editar tarjeta
            </Button>
          </div>
        </div>
        <AccountFormModal
          open={editCardOpen}
          editingAccount={account}
          submitting={editAccountMutation.isPending}
          error={editAccountMutation.error}
          onClose={() => setEditCardOpen(false)}
          onCreate={() => undefined}
          onUpdate={(id, patch) => editAccountMutation.mutate({ id, patch })}
        />
      </div>
    )
  }

  const categoryMap = new Map(categories.map((category) => [category.id, category]))

  // Payment card calculations
  const activeStatement = overdueStatement ?? previousStatement
  const activeDueDate = activeStatement?.paymentDueDate ?? cycles.previous.paymentDueDate
  const activeCutDate = activeStatement?.cycleEndDate ?? cycles.previous.endDate
  const totalWindowDays = Math.max(1, daysBetweenISO(activeCutDate, activeDueDate))
  const elapsedWindowDays = Math.max(0, daysBetweenISO(activeCutDate, refToday))
  const daysLeftToPay = daysBetweenISO(refToday, activeDueDate)
  const timelinePct = Math.min(
    100,
    Math.max(0, Math.round((elapsedWindowDays / totalWindowDays) * 100)),
  )

  const unallocatedPaymentsAfterCut = !activeStatement
    ? transactions
        .filter(
          (tx) =>
            tx.type === 'transfer' &&
            tx.transferToAccountId === accountId &&
            !tx.creditCardStatementId &&
            tx.date > cycles.previous.endDate &&
            tx.date <= refToday,
        )
        .reduce((sum, tx) => sum + tx.amount, 0)
    : 0

  const noInterestCents = activeStatement
    ? Math.max(0, activeStatement.statementBalance - activeStatement.paidAmount)
    : Math.max(0, previousEstimate - unallocatedPaymentsAfterCut)
  const minPayCents =
    activeStatement?.minimumPayment !== undefined
      ? Math.max(0, activeStatement.minimumPayment - activeStatement.paidAmount)
      : null
  const payAllCents = currentDebt

  const payOptions: Array<{
    id: PayOptionId
    label: string
    cents: number | null
    why: string
  }> = [
    {
      id: 'min',
      label: 'Mínimo',
      cents: minPayCents,
      why: 'Evitas el recargo, pero el resto genera intereses.',
    },
    {
      id: 'no-interest',
      label: 'Sin intereses',
      cents: noInterestCents,
      why: activeStatement
        ? 'Cubres el corte completo y no pagas intereses.'
        : 'Estimación según tus compras del corte; confirma el estado de tu banco para el monto exacto.',
    },
    {
      id: 'all',
      label: 'Todo',
      cents: payAllCents,
      why: 'Cubres el corte y también lo que llevas de este ciclo.',
    },
  ]

  const activePayOpt =
    payOptions.find((o) => o.id === selectedPayOption && o.cents !== null) ??
    payOptions.find((o) => o.id === 'no-interest')!
  const chosenPayCents = activePayOpt.cents ?? 0
  const isStatementPaid = activeStatement?.status === 'paid'
  const cardMetaSubtitle = [
    account.institution.trim() || null,
    account.last4.trim() ? `••${account.last4.trim()}` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="mx-auto max-w-2xl space-y-3.5 pb-10">
      {/* Subpage header */}
      <header className="flex min-h-[44px] items-center gap-1 pt-4">
        <Link
          to="/accounts"
          aria-label="Volver"
          className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-colors hover:bg-[var(--ctrl)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
        >
          <ChevronLeft className="h-6 w-6" aria-hidden="true" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
            {account.name}
          </h1>
          {cardMetaSubtitle && (
            <p className="truncate text-[12px] text-[var(--mut)]">{cardMetaSubtitle}</p>
          )}
        </div>
      </header>

      {/* Card hero in account color */}
      <div
        className="relative overflow-hidden rounded-[22px] p-5 text-white"
        style={{ background: accountCardBackground(account) }}
      >
        <CardWatermark />
        <p className="relative text-[13px] text-white/85">Debes hoy</p>
        <p className="relative mt-0.5 text-[42px] font-semibold leading-[1.12] tracking-[-0.04em] tabular-nums">
          {formatMoney(currentDebt, account.currency)}
        </p>
        <div
          role="progressbar"
          aria-label="Utilización de crédito"
          aria-valuenow={utilizationPct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="relative my-3.5 h-2 overflow-hidden rounded-full bg-white/22"
        >
          <div
            className="h-full rounded-full bg-white transition-[width] duration-500 motion-reduce:transition-none"
            style={{ width: `${utilizationPct}%` }}
          />
        </div>
        <div className="relative flex justify-between text-[13px] text-white/90 tabular-nums">
          <span>{formatMoneyWhole(availableCredit, account.currency)} disponibles</span>
          <span>de {formatMoneyWhole(creditLimit, account.currency)}</span>
        </div>
      </div>

      {/* Contextual alerts (unconfirmed cut, overdue, balance tracking pending) */}
      {!previousStatement && (
        <div className="rounded-[20px] bg-[var(--ocr)] p-4">
          <div className="flex items-start gap-2.5">
            <TriangleAlert
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ocri)]"
              aria-hidden="true"
            />
            <div className="flex-1">
              <p className="text-[13px] font-semibold text-[var(--ocri)]">
                Corte del {formatDate(cycles.previous.endDate)} sin confirmar
              </p>
              <p className="mt-1 text-[12px] text-[var(--mut)]">
                El corte ya pasó. Confirma el estado real del banco para cuadrar deuda, pagos y el
                saldo al siguiente corte.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2.5 min-h-[44px] rounded-full px-4"
                onClick={openConfirm}
              >
                Confirmar ahora
              </Button>
            </div>
          </div>
        </div>
      )}

      {overdueStatement && (
        <div className="rounded-[20px] bg-[var(--ros)] p-4">
          <div className="flex items-start gap-2.5">
            <TriangleAlert
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--rosi)]"
              aria-hidden="true"
            />
            <div className="flex-1">
              <p className="text-[13px] font-semibold text-[var(--rosi)]">
                Pago vencido · corte {formatDate(overdueStatement.cycleEndDate)}
              </p>
              <p className="mt-1 text-[12px] text-[var(--mut)]">
                Resta{' '}
                {formatMoney(
                  Math.max(0, overdueStatement.statementBalance - overdueStatement.paidAmount),
                  account.currency,
                )}{' '}
                de un estado ya vencido. Págalo pronto para evitar intereses.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2.5 min-h-[44px] rounded-full px-4"
                onClick={() => openPayment(overdueStatement)}
              >
                Pagar ahora
              </Button>
            </div>
          </div>
        </div>
      )}

      {!account.balanceTrackingEnabled && (
        <div className="rounded-[20px] bg-[var(--ocr)] p-4">
          <div className="flex items-start gap-2.5">
            <Landmark className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ocri)]" aria-hidden="true" />
            <div className="flex-1">
              <p className="text-[13px] font-semibold text-[var(--fg)]">
                Saldo automático pendiente
              </p>
              <p className="mt-1 text-[12px] text-[var(--mut)]">
                Actívalo usando la deuda actual para que compras, reembolsos y pagos actualicen tu
                crédito disponible automáticamente.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2.5 min-h-[44px] rounded-full px-4"
                disabled={activationMutation.isPending}
                onClick={() =>
                  activationMutation.mutate({
                    id: account.id,
                    currentAmount: account.availableCredit ?? 0,
                  })
                }
              >
                Activar con saldo actual
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Paga este corte card */}
      <section className="rounded-[20px] bg-[var(--surf)] p-[18px]">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
            {isStatementPaid ? 'Corte pagado' : 'Paga este corte'}
          </h2>
          <span className="text-[13px] text-[var(--mut)]">
            vence el {formatDayMonth(activeDueDate)}
          </span>
        </div>

        {/* Timeline bar */}
        <div
          className="relative mt-3.5 h-[46px]"
          role="img"
          aria-label={`Corte el ${formatDate(activeCutDate)}, pago el ${formatDate(activeDueDate)}`}
        >
          <div className="absolute inset-x-0 top-2 h-1.5 rounded-full bg-[var(--track)]" />
          <div
            className="absolute left-0 top-2 h-1.5 rounded-full bg-[var(--fg)]"
            style={{ width: `${timelinePct}%` }}
          />
          <div
            className="absolute top-0.5 h-[18px] w-[18px] -translate-x-1/2 rounded-full bg-[var(--fg)] ring-4 ring-[var(--surf)]"
            style={{ left: `${timelinePct}%` }}
          />
          <span className="absolute left-0 top-[26px] text-[12px] text-[var(--mut)]">
            Corte {account.statementCutDay}
          </span>
          <span className="absolute left-1/2 top-[26px] -translate-x-1/2 whitespace-nowrap text-[12px] font-semibold text-[var(--fg)]">
            {daysLeftToPay < 0
              ? `Venció hace ${Math.abs(daysLeftToPay)} d`
              : daysLeftToPay === 0
                ? 'Vence hoy'
                : daysLeftToPay === 1
                  ? 'Te queda 1 día'
                  : `Te quedan ${daysLeftToPay} días`}
          </span>
          <span className="absolute right-0 top-[26px] text-[12px] text-[var(--mut)]">
            Pago {account.paymentDueDay}
          </span>
        </div>

        {!isStatementPaid ? (
          <>
            <div className="mt-3.5 grid grid-cols-3 gap-1.5">
              {payOptions.map((opt) => {
                const active = activePayOpt.id === opt.id
                const unavailable = opt.cents === null
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    disabled={unavailable}
                    onClick={() => setSelectedPayOption(opt.id)}
                    className={cn(
                      'flex h-[66px] flex-col items-center justify-center rounded-2xl px-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] disabled:opacity-45',
                      active
                        ? 'bg-[var(--fg)] text-[var(--inv)]'
                        : 'bg-[var(--ctrl)] text-[var(--fg)] hover:opacity-90',
                    )}
                  >
                    <span className="text-[12px]">{opt.label}</span>
                    <span className="text-[15px] font-semibold tabular-nums">
                      {opt.cents !== null ? formatMoneyWhole(opt.cents, account.currency) : '—'}
                    </span>
                  </button>
                )
              })}
            </div>

            <p className="my-2.5 text-[13px] text-[var(--mut)]">{activePayOpt.why}</p>

            <button
              type="button"
              disabled={
                debitAccounts.length === 0 || !account.balanceTrackingEnabled || chosenPayCents <= 0
              }
              onClick={() => openPayment(activeStatement, chosenPayCents)}
              className="flex h-[52px] w-full items-center justify-center rounded-full bg-[var(--fg)] text-[15px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
            >
              Registrar pago de {formatMoney(chosenPayCents, account.currency)}
            </button>
          </>
        ) : (
          currentDebt > 0 && (
            <div className="mt-3.5 space-y-2.5">
              <p className="text-[13px] text-[var(--mut)]">
                Este corte ya está cubierto. Puedes adelantar pagos de tu ciclo abierto.
              </p>
              <button
                type="button"
                disabled={debitAccounts.length === 0 || !account.balanceTrackingEnabled}
                onClick={() => openPayment(null, currentDebt)}
                className="flex h-[52px] w-full items-center justify-center rounded-full bg-[var(--fg)] text-[15px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
              >
                Pagar tarjeta
              </button>
            </div>
          )
        )}

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="text-[var(--mut)]">
            {previousStatement ? 'Corte confirmado' : 'Estimación de budg'} ·{' '}
            {formatMoney(previousStatement?.statementBalance ?? previousEstimate, account.currency)}
          </span>
          <button
            type="button"
            onClick={openConfirm}
            className="min-h-[44px] rounded-full px-3 font-semibold text-[var(--fg)] hover:bg-[var(--ctrl)]"
          >
            {previousStatement ? 'Editar estado' : 'Confirmar estado'}
          </button>
        </div>
      </section>

      {/* Compare with bank PDF card */}
      <button
        type="button"
        onClick={() => setStatementPdfOpen(true)}
        className="flex w-full items-center gap-3 rounded-[20px] bg-[var(--surf)] px-[18px] py-3.5 text-left transition-colors hover:bg-[var(--ctrl)]/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] text-[var(--fg)]">
          <FileText className="h-[18px] w-[18px]" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-[var(--fg)]">
            Comparar con el PDF del banco
          </span>
          <span className="block text-[13px] text-[var(--mut)]">
            Encuentra lo que te faltó registrar
          </span>
        </span>
        <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[var(--mut)]" aria-hidden="true" />
      </button>

      {/* Compras a meses */}
      {msiPurchases.length > 0 && (
        <section className="pt-2">
          <div className="mb-2 flex items-center justify-between px-1">
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
              Compras a meses
            </h2>
            <button
              type="button"
              aria-expanded={msiOpen}
              aria-controls="msi-purchase-list"
              aria-label={`Mostrar MSI de ${account.name}`}
              onClick={() => setMsiOpen((open) => !open)}
              className="flex min-h-[44px] items-center gap-1.5 rounded-full px-2 text-[12px] tabular-nums text-[var(--mut)] hover:text-[var(--fg)]"
            >
              <span className="font-semibold text-[var(--ciri)]">{msiPurchases.length}</span>·{' '}
              {formatMoney(msiMonthly, account.currency)}/mes
              <ChevronDown
                className={cn(
                  'h-4 w-4 transition-transform motion-reduce:transition-none',
                  msiOpen && 'rotate-180',
                )}
              />
            </button>
          </div>

          {msiOpen && (
            <div
              id="msi-purchase-list"
              className="divide-y divide-[var(--line)]/50 rounded-[20px] bg-[var(--surf)] px-[18px] py-1.5"
            >
              {msiPurchases.map((purchase) => {
                const remainingCount = Math.max(
                  0,
                  purchase.installmentCount - purchase.installmentsPaid,
                )
                const remainingCents = purchase.installmentAmount * remainingCount
                const useCells = purchase.installmentCount <= 18
                const pct =
                  purchase.installmentCount > 0
                    ? Math.round((purchase.installmentsPaid / purchase.installmentCount) * 100)
                    : 0
                return (
                  <div key={purchase.id} className="py-3.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[14px] font-semibold text-[var(--fg)]">
                        {purchase.description}
                      </span>
                      <span className="shrink-0 text-[14px] font-semibold tabular-nums text-[var(--fg)]">
                        {formatMoney(purchase.installmentAmount, account.currency)}{' '}
                        <span className="font-normal text-[var(--mut)]">al mes</span>
                      </span>
                    </div>

                    {useCells ? (
                      <div
                        className="my-2.5 flex gap-[3px]"
                        role="progressbar"
                        aria-label={`Progreso de ${purchase.description}`}
                        aria-valuenow={purchase.installmentsPaid}
                        aria-valuemin={0}
                        aria-valuemax={purchase.installmentCount}
                      >
                        {Array.from({ length: purchase.installmentCount }, (_, idx) => (
                          <span
                            key={idx}
                            className="h-2.5 flex-1 rounded-[3px]"
                            style={{
                              background:
                                idx < purchase.installmentsPaid ? 'var(--cirv)' : 'var(--track)',
                            }}
                          />
                        ))}
                      </div>
                    ) : (
                      <Progress
                        value={pct / 100}
                        accent="purple"
                        className="my-2.5 h-2.5"
                        aria-label={`Progreso de ${purchase.description}`}
                      />
                    )}

                    <p className="text-[13px] text-[var(--mut)]">
                      Pago {purchase.installmentsPaid} de {purchase.installmentCount}, faltan{' '}
                      {formatMoneyWhole(remainingCents, account.currency)}
                    </p>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* Ciclo abierto */}
      <section className="pt-2">
        <h2 className="mb-2 px-1 text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Ciclo abierto
        </h2>
        <div className="rounded-[20px] bg-[var(--surf)] p-[18px]">
          <p className="text-[12px] text-[var(--mut)]">
            {formatDate(cycles.open.startDate)} – {formatDate(cycles.open.endDate)}
          </p>
          <p className="mt-1 text-[22px] font-semibold tabular-nums text-[var(--fg)]">
            {formatMoney(nextStatementEstimate, account.currency)}
          </p>
          <p className="mt-0.5 text-[12px] text-[var(--mut)]">Saldo estimado al corte</p>
          <p className="mt-0.5 text-[12px] text-[var(--mut)]">
            {unpaidRemainder > 0
              ? `Compras del ciclo ${formatMoney(openCycleTotal, account.currency)} + saldo anterior ${formatMoney(unpaidRemainder, account.currency)}`
              : `Compras netas al momento: ${formatMoney(openCycleTotal, account.currency)}`}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
            <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
              <p className="text-[var(--mut)]">Próximo corte</p>
              <p className="mt-0.5 font-semibold text-[var(--fg)]">
                {formatDate(cycles.open.endDate)}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
              <p className="text-[var(--mut)]">Pago estimado</p>
              <p className="mt-0.5 font-semibold text-[var(--fg)]">
                {formatDate(cycles.open.paymentDueDate)}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Movimientos del ciclo */}
      <section className="pt-2">
        <h2 className="mb-2 px-1 text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Movimientos del ciclo
        </h2>
        <div className="overflow-hidden rounded-[20px] bg-[var(--surf)] py-1">
          {openTransactions.length === 0 ? (
            <p className="py-8 text-center text-xs text-[var(--mut)]">
              Sin movimientos en este ciclo.
            </p>
          ) : (
            openTransactions.map((transaction) => (
              <TransactionRow
                key={transaction.id}
                transaction={transaction}
                category={
                  transaction.categoryId ? categoryMap.get(transaction.categoryId) : undefined
                }
                account={account}
                perspectiveAccountId={account.id}
              />
            ))
          )}
        </div>
      </section>

      {/* Cortes anteriores */}
      {statements.length > 0 && (
        <section className="pt-2">
          <h2 className="mb-2 px-1 text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
            Cortes anteriores
          </h2>
          <div className="divide-y divide-[var(--line)]/50 rounded-[20px] bg-[var(--surf)] px-[18px] py-1.5">
            {statements.map((st) => {
              const status = statementStatus[st.status]
              return (
                <div key={st.id} className="flex min-h-[48px] items-center gap-3 py-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-medium text-[var(--fg)]">
                      {formatMonthLabel(st.cycleEndDate)}
                    </p>
                    <p className="text-[11px] text-[var(--mut)]">
                      Corte {formatDayMonth(st.cycleEndDate)} · vence{' '}
                      {formatDayMonth(st.paymentDueDate)}
                    </p>
                  </div>
                  <span className={cn('text-[13px] font-semibold', status.toneClass)}>
                    {status.label}
                  </span>
                  <span className="w-[90px] text-right text-[14px] font-semibold tabular-nums text-[var(--fg)]">
                    {formatMoney(st.statementBalance, account.currency)}
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* Bottom management actions */}
      <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            editAccountMutation.reset()
            setEditCardOpen(true)
          }}
          className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
        >
          Editar tarjeta
        </button>

        {account.balanceTrackingEnabled && (
          <button
            type="button"
            onClick={() => {
              reconcileMutation.reset()
              setReconcileDebt(String(currentDebt / 100))
              setFormError('')
              setReconcileOpen(true)
            }}
            className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            Conciliar deuda
          </button>
        )}
      </div>

      {/* Modals */}
      <MockActionPanel
        open={confirmOpen}
        title="Confirmar estado de cuenta"
        description={`Compara la estimación de Budg con el estado bancario del corte ${formatDate(cycles.previous.endDate)}.`}
        submitLabel="Confirmar saldo"
        submitting={confirmMutation.isPending}
        onClose={() => setConfirmOpen(false)}
        onSubmit={() => {
          if (
            !isValidMoney(statementBalance, true) ||
            (minimumPayment !== '' && !isValidMoney(minimumPayment, true))
          ) {
            setFormError('Ingresa un saldo válido.')
            return
          }
          confirmMutation.mutate()
        }}
      >
        <div className="rounded-xl bg-[var(--bg)] p-3 text-[12px] text-[var(--mut)]">
          Estimación Budg: {formatMoney(previousEstimate, account.currency)} · Vence{' '}
          {formatDate(cycles.previous.paymentDueDate)}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="statement-balance">Saldo para no generar intereses</Label>
          <Input
            id="statement-balance"
            inputMode="decimal"
            value={statementBalance}
            onChange={(event) => setStatementBalance(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="minimum-payment">Pago mínimo (opcional)</Label>
          <Input
            id="minimum-payment"
            inputMode="decimal"
            value={minimumPayment}
            onChange={(event) => setMinimumPayment(event.target.value)}
          />
        </div>
        {(formError || confirmMutation.error) && (
          <p role="alert" className="text-xs text-[var(--neg)]">
            {formError || 'No se pudo confirmar el estado.'}
          </p>
        )}
      </MockActionPanel>

      <MockActionPanel
        open={paymentOpen}
        title="Pagar tarjeta"
        description="Registra una transferencia desde una cuenta de débito y aplícala al estado seleccionado."
        submitLabel="Registrar pago"
        submitting={paymentMutation.isPending}
        onClose={() => setPaymentOpen(false)}
        onSubmit={() => {
          const source = debitAccounts.find((item) => item.id === sourceAccountId)
          if (
            !sourceAccountId ||
            !isValidMoney(paymentAmount) ||
            !account.balanceTrackingEnabled ||
            !source?.balanceTrackingEnabled
          ) {
            setFormError('Selecciona una cuenta e ingresa un monto mayor a cero.')
            return
          }
          paymentMutation.mutate()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="payment-source">Pagar desde</Label>
          <select
            id="payment-source"
            value={sourceAccountId}
            onChange={(event) => setSourceAccountId(event.target.value)}
            className="h-11 w-full rounded-xl border border-input bg-background px-3 text-[13px]"
          >
            {debitAccounts.map((item: Account) => (
              <option key={item.id} value={item.id}>
                {item.name} · {formatMoney(item.balance ?? 0, item.currency)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="payment-statement">Aplicar al estado</Label>
          <select
            id="payment-statement"
            value={selectedStatementId}
            onChange={(event) => setSelectedStatementId(event.target.value)}
            className="h-11 w-full rounded-xl border border-input bg-background px-3 text-[13px]"
          >
            <option value="">Sin estado asociado</option>
            {unpaidStatements.map((st) => (
              <option key={st.id} value={st.id}>
                Corte {formatDate(st.cycleEndDate)} · resta{' '}
                {formatMoney(st.statementBalance - st.paidAmount, account.currency)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="payment-amount">Monto</Label>
          <Input
            id="payment-amount"
            inputMode="decimal"
            value={paymentAmount}
            onChange={(event) => setPaymentAmount(event.target.value)}
          />
        </div>
        {sourceAccountId &&
          !debitAccounts.find((item) => item.id === sourceAccountId)?.balanceTrackingEnabled && (
            <div className="rounded-xl bg-[var(--bg)] p-3">
              <p className="text-[12px] text-[var(--mut)]">
                Activa esta cuenta antes de registrar el pago.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2 min-h-[44px] rounded-full px-4"
                disabled={activationMutation.isPending}
                onClick={() => {
                  const source = debitAccounts.find((item) => item.id === sourceAccountId)
                  if (source) {
                    activationMutation.mutate({
                      id: source.id,
                      currentAmount: source.balance ?? 0,
                    })
                  }
                }}
              >
                Activar {debitAccounts.find((item) => item.id === sourceAccountId)?.name}
              </Button>
            </div>
          )}
        {(formError || paymentMutation.error) && (
          <p role="alert" className="text-xs text-[var(--neg)]">
            {formError || 'No se pudo registrar el pago.'}
          </p>
        )}
      </MockActionPanel>

      <StatementReconciliationPanel
        open={statementPdfOpen}
        onClose={() => setStatementPdfOpen(false)}
        account={account}
        debitAccounts={debitAccounts}
        categories={categories}
      />

      <MockActionPanel
        open={reconcileOpen}
        title="Conciliar deuda"
        description="Ingresa la deuda actual que muestra el banco. Budg ajustará el crédito disponible y guardará el ajuste en el ledger."
        submitLabel="Conciliar"
        submitting={reconcileMutation.isPending}
        onClose={() => setReconcileOpen(false)}
        onSubmit={() => {
          if (!isValidMoney(reconcileDebt, true)) {
            setFormError('Ingresa una deuda válida.')
            return
          }
          reconcileMutation.mutate()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="reconcile-debt">Deuda actual</Label>
          <Input
            id="reconcile-debt"
            inputMode="decimal"
            value={reconcileDebt}
            onChange={(event) => setReconcileDebt(event.target.value)}
          />
        </div>
        {(formError || reconcileMutation.error) && (
          <p role="alert" className="text-xs text-[var(--neg)]">
            {formError || 'No se pudo conciliar la deuda.'}
          </p>
        )}
      </MockActionPanel>

      <AccountFormModal
        open={editCardOpen}
        editingAccount={account}
        submitting={editAccountMutation.isPending}
        error={editAccountMutation.error}
        onClose={() => setEditCardOpen(false)}
        onCreate={() => undefined}
        onUpdate={(id, patch) => editAccountMutation.mutate({ id, patch })}
      />
    </div>
  )
}
