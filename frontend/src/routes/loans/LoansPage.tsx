import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Plus } from 'lucide-react'
import { EmptyState } from '@/components/common/EmptyState'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label } from '@/components/ui'
import { useAccounts, useCategories } from '@/hooks/useQueries'
import { loanApi, type Loan, type LoanInput, type LoanPayment } from '@/lib/api/loans'
import { centsToInput, formatMoney, formatMoneyWhole, toCents } from '@/lib/format'
import { formatDate, today } from '@/lib/date'
import { queryKeys } from '@/lib/query-keys'
import type { Cents } from '@/types'

type Action = 'create' | 'edit' | 'pay' | 'extra' | 'reconcile' | 'undo' | 'delete'
type Fields = {
  account: string
  description: string
  lender: string
  principal: string
  rate: string
  months: string
  monthly: string
  date: string
  day: string
  total: string
  interest: string
  category: string
}

const emptyFields = (): Fields => ({
  account: '',
  description: '',
  lender: '',
  principal: '',
  rate: '',
  months: '60',
  monthly: '',
  date: today(),
  day: '13',
  total: '',
  interest: '',
  category: '',
})

const titles: Record<Action, string> = {
  create: 'Nuevo préstamo',
  edit: 'Editar préstamo',
  pay: 'Registrar mensualidad',
  extra: 'Aportación a capital',
  reconcile: 'Conciliar saldo',
  undo: 'Deshacer registro',
  delete: 'Eliminar préstamo',
}

const shortDayMonthFmt = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' })
const longDayMonthFmt = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long' })
const shortMonthYearFmt = new Intl.DateTimeFormat('es-MX', { month: 'short', year: 'numeric' })
const longMonthOnlyFmt = new Intl.DateTimeFormat('es-MX', { month: 'long' })

function parseLocalDate(isoDate: string): Date {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function formatLoanAmount(cents: Cents): string {
  return Math.abs(cents) % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function formatShortDayMonth(isoDate: string): string {
  return shortDayMonthFmt.format(parseLocalDate(isoDate)).replace(/\.$/, '')
}

function formatLongDayMonth(isoDate: string): string {
  return longDayMonthFmt.format(parseLocalDate(isoDate))
}

function formatShortMonthYear(isoDate: string): string {
  return shortMonthYearFmt.format(parseLocalDate(isoDate)).replace('.', '')
}

function formatLongMonthOnly(isoDate: string): string {
  return longMonthOnlyFmt.format(parseLocalDate(isoDate))
}

function addMonthsIso(isoDate: string, monthsToAdd: number): string {
  const [year, month, day] = isoDate.split('-').map(Number)
  const d = new Date(year, month - 1 + monthsToAdd, Math.min(day, 28))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

interface CurvePreview {
  baseBalances: Cents[]
  fastBalances: Cents[]
  interestSavedCents: Cents
  monthsSaved: number
  basePayoffIso: string
  fastPayoffIso: string
}

function simulateBalanceCurve(
  loan: Loan,
  pending: LoanPayment[],
  extraCents: Cents,
  extraDate?: string,
): CurvePreview {
  const monthlyRate = loan.annualRateBps / 10_000 / 12
  const quota = loan.monthlyPaymentCents
  const maxSteps = Math.max(pending.length, loan.termMonths, 1)
  const delayMonths =
    extraDate && extraDate > today() ? pending.filter((p) => p.dueDate < extraDate).length : 0

  const run = (startBalance: Cents, applyExtraAfterMonths?: number) => {
    const balances: Cents[] = [startBalance]
    let balance = startBalance
    let totalInterest = 0
    let applied = applyExtraAfterMonths === undefined
    let step = 0
    while (balance > 0 && balances.length <= maxSteps + 12) {
      if (!applied && step === applyExtraAfterMonths) {
        balance = Math.max(0, balance - Math.max(0, extraCents))
        applied = true
        if (balance === 0) {
          if (step === 0) balances[0] = 0
          else balances[balances.length - 1] = 0
          break
        }
        if (step === 0) balances[0] = balance
      }
      const interest = Math.round(balance * monthlyRate)
      const payment = Math.min(balance + interest, quota > interest ? quota : balance + interest)
      const principalPaid = Math.max(1, payment - interest)
      totalInterest += interest
      balance = Math.max(0, balance - principalPaid)
      step += 1
      if (!applied && step === applyExtraAfterMonths) {
        balance = Math.max(0, balance - Math.max(0, extraCents))
        applied = true
      }
      balances.push(balance)
    }
    return { balances, totalInterest, months: balances.length - 1 }
  }

  const base = run(loan.remainingCents)
  const fast =
    extraCents > 0
      ? run(loan.remainingCents, delayMonths)
      : { balances: base.balances, totalInterest: base.totalInterest, months: base.months }
  const startIso = pending[0]?.dueDate ?? today()
  const basePayoffIso =
    pending[pending.length - 1]?.dueDate ?? addMonthsIso(startIso, Math.max(0, base.months - 1))
  const fastPayoffIso =
    fast.months <= 0
      ? extraDate && extraDate > today()
        ? extraDate
        : today()
      : addMonthsIso(startIso, Math.max(0, fast.months - 1))

  return {
    baseBalances: base.balances,
    fastBalances: fast.balances,
    interestSavedCents: Math.max(0, base.totalInterest - fast.totalInterest),
    monthsSaved: Math.max(0, base.months - fast.months),
    basePayoffIso,
    fastPayoffIso,
  }
}

function buildSvgPath(balances: Cents[], totalMonths: number, maxBalance: Cents): string {
  if (balances.length === 0 || maxBalance <= 0) return 'M4 146 L308 146'
  const denomMonths = Math.max(1, totalMonths)
  return balances
    .map((bal, idx) => {
      const x = 4 + (idx / denomMonths) * 304
      const y = 146 - (Math.max(0, bal) / maxBalance) * 138
      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
}

const FIELD_INPUT_CLASS =
  'h-11 rounded-[14px] border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:ring-[var(--fg)]/20'
const FIELD_SELECT_CLASS =
  'h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:opacity-50'
const FIELD_LABEL_CLASS = 'text-[13px] font-medium text-[var(--mut)]'
const FORM_ALERT_CLASS =
  'rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]'

function Field({
  name,
  label,
  type = 'text',
  value,
  onChange,
  invalid,
  describedBy,
}: {
  name: string
  label: string
  type?: string
  value: string
  onChange: (value: string) => void
  invalid?: boolean
  describedBy?: string
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`loan-${name}`} className={FIELD_LABEL_CLASS}>
        {label}
      </Label>
      <Input
        id={`loan-${name}`}
        type={type}
        className={FIELD_INPUT_CLASS}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? describedBy : undefined}
        onChange={(e) => onChange(e.target.value)}
        step={type === 'number' ? '0.01' : undefined}
      />
    </div>
  )
}

function LoansTopBar({
  title,
  backTo,
  mobileOnlyBack,
  onCreate,
}: {
  title: string
  backTo: string
  mobileOnlyBack: boolean
  onCreate?: () => void
}) {
  return (
    <header className="flex min-h-[44px] items-center gap-1 pt-2">
      <Link
        to={backTo}
        aria-label="Volver"
        className={`-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none ${
          mobileOnlyBack ? 'sm:hidden' : ''
        }`}
      >
        <ChevronLeft className="h-6 w-6" aria-hidden="true" />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
        {title}
      </h1>
      {onCreate && (
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60 active:scale-[0.98] motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Nuevo préstamo</span>
        </button>
      )}
    </header>
  )
}

export default function LoansPage() {
  const { loanId } = useParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const listQ = useQuery({ queryKey: queryKeys.loans, queryFn: loanApi.list, enabled: !loanId })
  const detailQ = useQuery({
    queryKey: [...queryKeys.loans, loanId],
    queryFn: () => loanApi.get(loanId!),
    enabled: !!loanId,
  })
  const [action, setAction] = useState<Action | null>(null)
  const [fields, setFields] = useState<Fields>(emptyFields)
  const [selectedPayment, setSelectedPayment] = useState<LoanPayment | null>(null)
  const [error, setError] = useState('')
  const operationKey = useRef('')

  const loan = detailQ.data?.loan
  const payments = useMemo(() => detailQ.data?.payments ?? [], [detailQ.data?.payments])
  const pending = useMemo(() => payments.filter((p) => p.status === 'pending'), [payments])
  const accounts = (accountsQ.data ?? []).filter(
    (a) => a.isActive && a.type === 'debit' && a.currency === 'MXN' && a.balanceTrackingEnabled,
  )
  const categories = (categoriesQ.data ?? []).filter((c) => c.kind === 'expense')

  async function invalidate() {
    await Promise.all(
      [queryKeys.loans, queryKeys.accounts, queryKeys.transactions, queryKeys.dashboard].map(
        (queryKey) => client.invalidateQueries({ queryKey }),
      ),
    )
  }

  const mutation = useMutation({
    mutationFn: async ({ mode, input }: { mode: Action; input: Fields }) => {
      const principal = toCents(input.principal)
      switch (mode) {
        case 'create': {
          const terms: LoanInput = {
            accountId: input.account,
            description: input.description,
            lender: input.lender || undefined,
            principalCents: principal,
            annualRateBps: Math.round(Number(input.rate) * 100),
            termMonths: Number(input.months),
            monthlyPaymentCents: toCents(input.monthly),
            startDate: input.date,
            dayOfMonth: Number(input.day),
          }
          return loanApi.create(terms, operationKey.current)
        }
        case 'edit':
          return loanApi.update(loan!.id, {
            accountId: input.account,
            description: input.description,
            lender: input.lender || null,
          })
        case 'pay':
          return loanApi.pay(loan!.id, selectedPayment!.id, {
            date: input.date,
            paidTotalCents: toCents(input.total),
            paidPrincipalCents: principal,
            paidInterestCents: toCents(input.interest),
            categoryId: input.category || null,
          })
        case 'extra':
          return loanApi.extra(
            loan!.id,
            { date: input.date, amountCents: principal, categoryId: input.category || null },
            operationKey.current,
          )
        case 'reconcile':
          return loanApi.reconcile(loan!.id, {
            asOfDate: input.date,
            actualBalanceCents: principal,
          })
        case 'undo':
          return loanApi.undo(loan!.id, selectedPayment!.id)
        case 'delete':
          return loanApi.delete(loan!.id)
      }
    },
    onSuccess: async (_result, { mode }) => {
      setAction(null)
      await invalidate()
      if (mode === 'delete') navigate('/loans')
    },
  })

  function open(
    mode: Action,
    payment?: LoanPayment,
    prefillExtraCents?: Cents,
    prefillDate?: string,
  ) {
    mutation.reset()
    setError('')
    operationKey.current = crypto.randomUUID()
    setSelectedPayment(payment ?? null)
    const values = emptyFields()
    values.account = loan?.accountId ?? accounts[0]?.id ?? ''
    if (loan) {
      values.description = loan.description
      values.lender = loan.lender ?? ''
      values.principal = centsToInput(loan.remainingCents)
    }
    if (mode === 'extra') {
      values.principal =
        prefillExtraCents && prefillExtraCents > 0 ? centsToInput(prefillExtraCents) : ''
      if (prefillDate) values.date = prefillDate
    }
    if (payment) {
      values.principal = centsToInput(payment.principalCents)
      values.total = centsToInput(payment.totalCents)
      values.interest = centsToInput(payment.interestCents)
    }
    setFields(values)
    setAction(mode)
  }

  function change(key: keyof Fields, value: string) {
    setFields((f) => ({ ...f, [key]: value }))
    setError('')
  }

  function submit() {
    if (!action) return
    const money = (v: string, zero = false) =>
      v.trim() !== '' &&
      Number.isFinite(Number(v)) &&
      Number(v) >= (zero ? 0 : 0.01) &&
      Number(v) <= 10_000_000_000
    if (
      (action === 'create' || action === 'edit') &&
      (!fields.account || !fields.description.trim())
    ) {
      setError('Elige cuenta y nombre.')
      return
    }
    if (
      action === 'create' &&
      (!money(fields.principal) ||
        !money(fields.monthly) ||
        !Number.isFinite(Number(fields.rate)) ||
        Number(fields.rate) < 0 ||
        Number(fields.rate) > 1000 ||
        !Number.isInteger(Number(fields.months)) ||
        Number(fields.months) < 1 ||
        Number(fields.months) > 600 ||
        !Number.isInteger(Number(fields.day)) ||
        Number(fields.day) < 1 ||
        Number(fields.day) > 31)
    ) {
      setError('Revisa capital, tasa, plazo y mensualidad.')
      return
    }
    if (
      (action === 'extra' || action === 'reconcile') &&
      !money(fields.principal, action === 'reconcile')
    ) {
      setError('Ingresa un monto válido.')
      return
    }
    if (
      action === 'pay' &&
      (!money(fields.total) ||
        !money(fields.principal, true) ||
        !money(fields.interest, true) ||
        toCents(fields.principal) + toCents(fields.interest) > toCents(fields.total))
    ) {
      setError('El total debe cubrir capital e intereses.')
      return
    }
    mutation.mutate({ mode: action, input: fields })
  }

  const field = (key: keyof Fields, label: string, type = 'text', invalid = false) => (
    <Field
      key={key}
      name={key}
      label={label}
      value={fields[key]}
      type={type}
      invalid={invalid}
      describedBy={invalid ? 'loan-form-error' : undefined}
      onChange={(v) => change(key, v)}
    />
  )

  const selectClass = FIELD_SELECT_CLASS

  const latestHistory = [...payments]
    .filter((p) => p.status !== 'pending')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]

  const recentPaymentsForCard = useMemo(() => {
    const paidRecent = [...payments]
      .filter((p) => p.status !== 'pending')
      .sort((a, b) => (b.paidAt ?? b.dueDate).localeCompare(a.paidAt ?? a.dueDate))
      .slice(0, 3)
    return pending[0] ? [pending[0], ...paidRecent] : paidRecent
  }, [payments, pending])

  const isPrimaryLoading = loanId ? detailQ.isLoading : listQ.isLoading
  const isPrimaryError = loanId ? detailQ.isError : listQ.isError
  const hasError = Boolean(error)

  return (
    <div className="mx-auto max-w-4xl space-y-4 pb-6">
      <LoansTopBar
        title={loan?.description ?? 'Préstamos'}
        backTo={loanId ? '/loans' : '/more'}
        mobileOnlyBack={!loanId}
        onCreate={() => open('create')}
      />

      {isPrimaryLoading && (
        <div role="status" aria-live="polite" className="space-y-2.5">
          <p className="text-xs text-[var(--mut)]">Cargando…</p>
          <div className="h-28 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-44 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
        </div>
      )}

      {!isPrimaryLoading && isPrimaryError && (
        <div className="space-y-3 rounded-[20px] bg-[var(--surf)] px-5 py-8 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar los préstamos o cuentas.
          </p>
          <button
            type="button"
            onClick={() => {
              if (loanId) void detailQ.refetch?.()
              else void listQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ctrl)] px-5 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      )}

      {!isPrimaryLoading && !isPrimaryError && accountsQ.isError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[var(--surf)] px-4 py-3">
          <p role="alert" className="text-xs font-medium text-[var(--neg)]">
            No se pudieron cargar las cuentas de pago.
          </p>
          <button
            type="button"
            onClick={() => {
              void accountsQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      )}

      {loanId && !isPrimaryLoading && !isPrimaryError && !loan && (
        <EmptyState
          className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
          title="Préstamo no encontrado"
          description="El préstamo solicitado no existe o fue eliminado."
          action={
            <Link
              to="/loans"
              className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--fg)] px-6 text-sm font-semibold text-[var(--inv)]"
            >
              Ver préstamos
            </Link>
          }
        />
      )}

      {!loanId && !isPrimaryLoading && !isPrimaryError && (
        <div className="space-y-3">
          {listQ.data?.length === 0 ? (
            <EmptyState
              className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
              title="Sin préstamos registrados"
              description="Agrega tu financiamiento para generar tabla de amortización."
              action={
                <Button
                  size="lg"
                  className="min-h-[44px] rounded-full px-6"
                  onClick={() => open('create')}
                >
                  Nuevo préstamo
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {(listQ.data ?? []).map((item) => {
                const paidPct =
                  item.principalCents > 0
                    ? Math.min(
                        100,
                        Math.max(
                          0,
                          ((item.principalCents - item.remainingCents) / item.principalCents) * 100,
                        ),
                      )
                    : 100
                return (
                  <Link
                    key={item.id}
                    to={`/loans/${item.id}`}
                    className="block rounded-[20px] bg-[var(--surf)] p-4 transition-transform active:scale-[0.99] motion-reduce:transition-none"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[16px] font-semibold text-[var(--fg)]">
                          {item.description}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--mut)]">
                          {item.lender ? `${item.lender} · ` : ''}
                          {(item.annualRateBps / 100).toFixed(2)}% anual
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          item.status === 'paid_off'
                            ? 'bg-[var(--sal)] text-[var(--pos)]'
                            : 'bg-[var(--pet)] text-[var(--peti)]'
                        }`}
                      >
                        {item.status === 'paid_off' ? 'Liquidado' : 'Activo'}
                      </span>
                    </div>
                    <p className="mt-3 text-[28px] font-semibold tracking-[-0.03em] tabular-nums text-[var(--fg)]">
                      {formatLoanAmount(item.remainingCents)}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--mut)] tabular-nums">
                      Capital pendiente · Pago P&amp;I {formatMoney(item.monthlyPaymentCents)}
                    </p>
                    <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--track)]">
                      <div
                        className="h-full rounded-full bg-[var(--petv)]"
                        style={{ width: `${paidPct}%` }}
                      />
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </div>
      )}

      {loanId && !isPrimaryLoading && !isPrimaryError && loan && (
        <div className="space-y-5">
          {/* Hero */}
          <section className="pt-1">
            <p className="text-[15px] text-[var(--mut)]">Te falta pagar</p>
            <p className="mt-0.5 text-[44px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums text-[var(--fg)] sm:text-[52px]">
              {formatLoanAmount(loan.remainingCents)}
            </p>
            <p className="mt-0.5 text-[14px] text-[var(--mut)] tabular-nums">
              {pending.length > 0
                ? `${pending.length} ${pending.length === 1 ? 'pago' : 'pagos'} de ${formatLoanAmount(pending[0].totalCents)}, el siguiente es el ${formatShortDayMonth(pending[0].dueDate)}`
                : 'Préstamo liquidado'}
            </p>
          </section>

          {/* Interactive Prepayment Simulator & Recent Payments */}
          {((pending.length > 0 && loan.remainingCents > 0) ||
            recentPaymentsForCard.length > 0) && (
            <div
              className={`grid gap-5 ${
                pending.length > 0 && loan.remainingCents > 0 && recentPaymentsForCard.length > 0
                  ? 'lg:grid-cols-12 lg:items-start'
                  : ''
              }`}
            >
              {pending.length > 0 && loan.remainingCents > 0 && (
                <div className={recentPaymentsForCard.length > 0 ? 'lg:col-span-7' : ''}>
                  <LoanCalculator
                    key={`${loan.id}-${loan.remainingCents}-${pending.length}`}
                    loan={loan}
                    pending={pending}
                    onApplyExtra={(amountCents, simulatedDate) =>
                      open(
                        'extra',
                        undefined,
                        amountCents,
                        simulatedDate > today() ? today() : simulatedDate,
                      )
                    }
                  />
                </div>
              )}

              {recentPaymentsForCard.length > 0 && (
                <section
                  className={`space-y-2.5 ${
                    pending.length > 0 && loan.remainingCents > 0 ? 'lg:col-span-5' : ''
                  }`}
                >
                  <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
                    Tus pagos
                  </h2>
                  <div className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-[18px] py-1.5">
                    {recentPaymentsForCard.map((p) => {
                      const principalPart = p.paidPrincipalCents ?? p.principalCents
                      const interestPart = p.paidInterestCents ?? p.interestCents
                      const denom = Math.max(1, principalPart + interestPart)
                      const principalPct = Math.min(100, Math.max(0, (principalPart / denom) * 100))
                      const isNext = p.status === 'pending'
                      const statusLabel =
                        p.status === 'pending'
                          ? 'Siguiente'
                          : p.status === 'paid'
                            ? 'Pagado'
                            : 'Ajuste'
                      const statusColor =
                        p.status === 'paid'
                          ? 'text-[var(--pos)]'
                          : p.status === 'adjustment'
                            ? 'text-[var(--warn)]'
                            : 'text-[var(--mut)]'

                      return (
                        <div key={p.id} className="py-3">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-medium text-[var(--fg)]">
                              {p.sequence > 0
                                ? formatLongDayMonth(p.paidAt ?? p.dueDate)
                                : p.status === 'adjustment'
                                  ? `Conciliación · ${formatLongDayMonth(p.paidAt ?? p.dueDate)}`
                                  : `Abono a capital · ${formatLongDayMonth(p.paidAt ?? p.dueDate)}`}
                            </span>
                            <span className={`text-[13px] font-semibold ${statusColor}`}>
                              {statusLabel}
                            </span>
                          </div>
                          <div aria-hidden="true" className="my-2 flex h-2 gap-[2px]">
                            <span
                              className="rounded-[4px] bg-[var(--petv)]"
                              style={{ width: `${principalPct}%` }}
                            />
                            {interestPart > 0 && (
                              <span className="flex-1 rounded-[4px] bg-[var(--terrv)]" />
                            )}
                          </div>
                          <p className="text-[13px] tabular-nums text-[var(--mut)]">
                            {formatLoanAmount(principalPart)} a capital
                            {interestPart > 0
                              ? `, ${formatLoanAmount(interestPart)} de interés`
                              : ''}
                            {isNext && p.totalCents > principalPart + interestPart
                              ? ` · Total ${formatMoney(p.totalCents)}`
                              : ''}
                          </p>
                        </div>
                      )
                    })}
                  </div>

                  {pending[0] && (
                    <button
                      type="button"
                      onClick={() => open('pay', pending[0])}
                      className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
                    >
                      Registrar el pago de {formatLongMonthOnly(pending[0].dueDate)}
                    </button>
                  )}
                </section>
              )}
            </div>
          )}

          {/* Preserved Summary & Management Controls */}
          <section className="space-y-3 rounded-[20px] bg-[var(--surf)] p-4">
            <div className="grid grid-cols-3 gap-2">
              <Metric
                label="Capital amortizado"
                value={formatMoney(loan.principalCents - loan.remainingCents)}
              />
              <Metric
                label="Interés pagado"
                value={formatMoney(
                  payments.reduce((sum, p) => sum + (p.paidInterestCents ?? 0), 0),
                )}
              />
              <Metric label="Capital inicial" value={formatMoney(loan.principalCents)} />
            </div>
            <p className="text-xs text-[var(--mut)]">
              {loan.lender ? `${loan.lender} · ` : ''}
              {(loan.annualRateBps / 100).toFixed(2)}% anual · Cuenta:{' '}
              {accountsQ.data?.find((a) => a.id === loan.accountId)?.name ?? 'Sin cuenta'}
            </p>
            <progress
              className="h-2 w-full overflow-hidden rounded-full accent-[var(--petv)]"
              value={Math.max(0, loan.principalCents - loan.remainingCents)}
              max={loan.principalCents}
              aria-label="Capital amortizado"
            />
            <div className="flex flex-wrap gap-2 pt-1">
              {pending[0] && (
                <button
                  type="button"
                  onClick={() => open('pay', pending[0])}
                  className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
                >
                  Registrar mensualidad
                </button>
              )}
              {loan.remainingCents > 0 && (
                <button
                  type="button"
                  onClick={() => open('extra')}
                  className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
                >
                  Aportar a capital
                </button>
              )}
              <button
                type="button"
                onClick={() => open('reconcile')}
                className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
              >
                Conciliar saldo
              </button>
              <button
                type="button"
                onClick={() => open('edit')}
                className="min-h-[44px] rounded-full px-3.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--ctrl)]"
              >
                Editar cuenta / nombre
              </button>
              {latestHistory && (
                <button
                  type="button"
                  onClick={() => open('undo', latestHistory)}
                  className="min-h-[44px] rounded-full px-3.5 text-xs font-medium text-[var(--neg)] hover:bg-[var(--ros)]"
                >
                  Deshacer último registro
                </button>
              )}
              {payments.every((p) => p.status === 'pending') && (
                <button
                  type="button"
                  onClick={() => open('delete')}
                  className="min-h-[44px] rounded-full px-3.5 text-xs font-medium text-[var(--neg)] hover:bg-[var(--ros)]"
                >
                  Eliminar
                </button>
              )}
            </div>
          </section>

          {/* Full Amortization Schedule */}
          <details className="rounded-[20px] bg-[var(--surf)] p-4">
            <summary className="flex min-h-[44px] cursor-pointer items-center justify-between text-sm font-semibold text-[var(--fg)]">
              <span>Amortización e historial ({payments.length})</span>
            </summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
                <thead>
                  <tr className="text-[var(--mut)]">
                    <th className="p-2 text-left">Pago</th>
                    <th className="p-2">Fecha</th>
                    <th className="p-2">Capital</th>
                    <th className="p-2">Interés</th>
                    <th className="p-2">Total P&amp;I / real</th>
                    <th className="p-2">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-t border-[var(--line)]/50">
                      <td className="p-2 text-left">
                        {p.sequence > 0
                          ? p.sequence
                          : p.status === 'adjustment'
                            ? 'Conciliación'
                            : 'Abono a capital'}
                      </td>
                      <td className="p-2">{formatDate(p.paidAt ?? p.dueDate)}</td>
                      <td className="p-2">
                        {formatMoney(p.paidPrincipalCents ?? p.principalCents)}
                      </td>
                      <td className="p-2">{formatMoney(p.paidInterestCents ?? p.interestCents)}</td>
                      <td className="p-2">{formatMoney(p.paidTotalCents ?? p.totalCents)}</td>
                      <td className="p-2">
                        {p.status === 'pending'
                          ? 'Pendiente'
                          : p.status === 'paid'
                            ? 'Pagado'
                            : 'Ajuste'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <p className="text-xs text-[var(--mut)]">
            Seguimiento de capital e intereses. Proyecciones mensuales estimadas; confirma
            aplicación de abonos y saldo con tu financiera. Seguros anuales se registran aparte.
          </p>
        </div>
      )}

      <MockActionPanel
        open={action !== null}
        title={action ? titles[action] : ''}
        description={
          action === 'reconcile'
            ? 'Usa saldo de capital del vehículo después del último pago registrado. La diferencia quedará en historial; no genera un gasto.'
            : action === 'pay'
              ? 'Se creará un movimiento en la cuenta elegida. Revisa el desglose real; cualquier monto adicional queda como otros cargos.'
              : action === 'undo'
                ? 'Revierte el último registro y su movimiento bancario, si existe. Los pagos futuros se recalculan.'
                : 'Solo capital e intereses del vehículo. Enganche y costos iniciales quedan fuera.'
        }
        onClose={() => {
          if (!mutation.isPending) setAction(null)
        }}
        onSubmit={submit}
        submitting={mutation.isPending}
        submitLabel={action === 'undo' ? 'Deshacer' : action === 'delete' ? 'Eliminar' : 'Guardar'}
        submitVariant={action === 'undo' || action === 'delete' ? 'destructive' : 'default'}
      >
        <div className="space-y-3">
          {action === 'create' && (
            <button
              type="button"
              onClick={() => {
                setError('')
                setFields((f) => ({
                  ...f,
                  description: 'KIA K4 Hatchback 2027',
                  lender: 'Inbursa',
                  principal: '276900',
                  rate: '13.73',
                  months: '60',
                  monthly: '6404.28',
                  date: '2026-12-13',
                  day: '13',
                }))
              }}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
            >
              Usar cotización K4
            </button>
          )}
          {(action === 'create' || action === 'edit') && (
            <>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {field('description', 'Nombre', 'text', hasError && !fields.description.trim())}
                {field('lender', 'Financiera')}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="loan-account" className={FIELD_LABEL_CLASS}>
                  Cuenta de pago (débito MXN)
                </Label>
                <select
                  id="loan-account"
                  className={selectClass}
                  value={fields.account}
                  aria-invalid={hasError && !fields.account ? true : undefined}
                  aria-describedby={hasError && !fields.account ? 'loan-form-error' : undefined}
                  onChange={(e) => change('account', e.target.value)}
                >
                  <option value="">Elegir cuenta</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              {!accounts.length && (
                <p className="rounded-[12px] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--mut)]">
                  Activa seguimiento de saldo en una cuenta débito MXN.
                </p>
              )}
            </>
          )}
          {action === 'create' && (
            <>
              <div className="grid grid-cols-2 items-end gap-2.5">
                {field('principal', 'Capital inicial (MXN)', 'number', hasError)}
                {field('months', 'Plazo (meses)', 'number', hasError)}
              </div>
              {field(
                'rate',
                'Tasa anual nominal para cálculo (%; incluir IVA si aplica)',
                'number',
                hasError,
              )}
              <div className="grid grid-cols-2 items-end gap-2.5">
                {field('monthly', 'Pago mensual de capital + interés (MXN)', 'number', hasError)}
                {field('day', 'Día de vencimiento', 'number', hasError)}
              </div>
              <p className="rounded-[12px] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--mut)]">
                Cotización K4: $6,404.28 P&amp;I; el cobro del primer año incluye además $336.90 de
                seguro de vida. Confirma mensualidad con financiera al pagar seguro auto al contado.
              </p>
            </>
          )}
          {(action === 'create' ||
            action === 'pay' ||
            action === 'extra' ||
            action === 'reconcile') &&
            field('date', action === 'create' ? 'Primer vencimiento' : 'Fecha', 'date')}
          {action === 'pay' && (
            <>
              {field(
                'total',
                'Total real cobrado (incluye seguros / otros cargos)',
                'number',
                hasError,
              )}
              <div className="grid grid-cols-2 items-end gap-2.5">
                {field('principal', 'Capital aplicado', 'number', hasError)}
                {field('interest', 'Interés con IVA aplicado', 'number', hasError)}
              </div>
            </>
          )}
          {(action === 'extra' || action === 'reconcile') &&
            field(
              'principal',
              action === 'extra'
                ? 'Monto aplicado íntegramente a capital'
                : 'Saldo real de capital pendiente',
              'number',
              hasError,
            )}
          {(action === 'pay' || action === 'extra') && (
            <div className="space-y-1.5">
              <Label htmlFor="loan-category" className={FIELD_LABEL_CLASS}>
                Categoría del movimiento
              </Label>
              <select
                id="loan-category"
                className={selectClass}
                value={fields.category}
                onChange={(e) => change('category', e.target.value)}
              >
                <option value="">Sin categoría</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {action === 'reconcile' && loan && (
            <p className="rounded-[12px] bg-[var(--bg)] px-3 py-2 text-sm tabular-nums text-[var(--fg)]">
              Diferencia: {formatMoney(toCents(fields.principal || '0') - loan.remainingCents)}{' '}
              (saldo banco − Budg).
            </p>
          )}
          {(error || mutation.isError) && (
            <p id="loan-form-error" role="alert" className={FORM_ALERT_CLASS}>
              {error || mutation.error?.message}
            </p>
          )}
        </div>
      </MockActionPanel>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-[var(--mut)]">{label}</p>
      <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--fg)] sm:text-base">
        {value}
      </p>
    </div>
  )
}

function LoanCalculator({
  loan,
  pending,
  onApplyExtra,
}: {
  loan: Loan
  pending: LoanPayment[]
  onApplyExtra: (amountCents: Cents, date: string) => void
}) {
  const exactMaxPesos = Math.max(1, Math.ceil(loan.remainingCents / 100))
  const stepPesos =
    exactMaxPesos >= 10_000 ? 1_000 : exactMaxPesos >= 1_000 ? 100 : Math.min(100, exactMaxPesos)
  const maxSliderPesos = Math.ceil(exactMaxPesos / stepPesos) * stepPesos
  const [sliderCents, setSliderCents] = useState<Cents>(0)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today)

  const simulation = useMutation({
    mutationFn: () => loanApi.calculate(loan.id, { amountCents: toCents(amount), date }),
  })

  const typedCents = Number.isFinite(Number(amount)) && Number(amount) > 0 ? toCents(amount) : 0
  const activeExtraCents = typedCents > 0 ? typedCents : sliderCents

  const preview = useMemo(
    () => simulateBalanceCurve(loan, pending, activeExtraCents, date),
    [loan, pending, activeExtraCents, date],
  )

  const backendData = simulation.data
  const effectiveMonthsSaved = backendData ? backendData.monthsSaved : preview.monthsSaved
  const effectiveInterestSaved = backendData
    ? backendData.interestSavedCents
    : preview.interestSavedCents
  const effectivePayoffIso = backendData ? backendData.newPayoffDate : preview.fastPayoffIso

  const isFutureExtraDate = date > today()
  const fastCurveBalances =
    backendData && backendData.schedule.length > 0
      ? [
          isFutureExtraDate
            ? loan.remainingCents
            : Math.max(0, loan.remainingCents - activeExtraCents),
          ...backendData.schedule.map((row) => row.remainingCents),
        ]
      : preview.fastBalances

  const totalBaseMonths = Math.max(1, preview.baseBalances.length - 1)
  const totalCurveMonths = Math.max(totalBaseMonths, fastCurveBalances.length - 1, 1)
  const basePath = buildSvgPath(preview.baseBalances, totalCurveMonths, loan.remainingCents)
  const fastPath = buildSvgPath(fastCurveBalances, totalCurveMonths, loan.remainingCents)
  const fastEndX = Math.min(
    308,
    Math.max(4, 4 + (Math.max(0, fastCurveBalances.length - 1) / totalCurveMonths) * 304),
  )
  const fastEndBalance = fastCurveBalances[fastCurveBalances.length - 1] ?? 0
  const fastEndY =
    loan.remainingCents > 0 ? 146 - (Math.max(0, fastEndBalance) / loan.remainingCents) * 138 : 146
  const areaPath = `${fastPath} L${fastEndX.toFixed(1)} 146 L4 146 Z`

  const valid = Number.isFinite(Number(amount)) && Number(amount) > 0 && !!date

  return (
    <section className="rounded-[20px] bg-[var(--surf)] p-[18px]">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Si abonas a capital
        </h2>
        <span className="text-[20px] font-semibold tabular-nums text-[var(--fg)]">
          {formatLoanAmount(activeExtraCents)}
        </span>
      </div>

      <div className="relative mt-3 h-[156px] w-full sm:h-[180px]">
        <svg
          role="img"
          aria-label="Curva de saldo con y sin abono"
          viewBox="0 0 314 150"
          preserveAspectRatio="none"
          className="block h-full w-full"
        >
          <path d={areaPath} fill="var(--petv)" fillOpacity={0.22} />
          <path
            d={basePath}
            fill="none"
            stroke="var(--mut)"
            strokeWidth={2}
            strokeDasharray="3 5"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={fastPath}
            fill="none"
            stroke="var(--peti)"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--peti)]"
          style={{
            left: `${(fastEndX / 314) * 100}%`,
            top: `${(fastEndY / 150) * 100}%`,
          }}
        />
      </div>

      <div className="mt-1 flex justify-between text-xs text-[var(--mut)]">
        <span>Hoy</span>
        <span>{formatShortMonthYear(preview.basePayoffIso)}</span>
      </div>

      <input
        type="range"
        min={0}
        max={maxSliderPesos}
        step={stepPesos}
        value={
          activeExtraCents >= loan.remainingCents
            ? maxSliderPesos
            : Math.min(maxSliderPesos, Math.round(activeExtraCents / 100))
        }
        aria-label="Abono a capital"
        onChange={(e) => {
          const rawPesos = Number(e.target.value)
          const nextCents =
            rawPesos <= 0
              ? 0
              : rawPesos >= exactMaxPesos
                ? loan.remainingCents
                : Math.min(loan.remainingCents, rawPesos * 100)
          setSliderCents(nextCents)
          setAmount(
            nextCents > 0
              ? nextCents % 100 === 0
                ? String(nextCents / 100)
                : centsToInput(nextCents)
              : '',
          )
          simulation.reset()
        }}
        className="block h-11 w-full cursor-pointer touch-pan-y accent-[var(--fg)]"
      />

      <div className="grid grid-cols-3 gap-1.5">
        <div className="rounded-[14px] bg-[var(--pet)] px-3 py-2.5 text-[var(--peti)]">
          <span className="block text-xs">Terminas</span>
          <span className="block text-[15px] font-semibold tabular-nums">
            {formatShortMonthYear(effectivePayoffIso)}
          </span>
        </div>
        <div className="rounded-[14px] bg-[var(--pet)] px-3 py-2.5 text-[var(--peti)]">
          <span className="block text-xs">Antes</span>
          <span className="block text-[15px] font-semibold tabular-nums">
            {effectiveMonthsSaved} {effectiveMonthsSaved === 1 ? 'mes' : 'meses'}
          </span>
        </div>
        <div className="rounded-[14px] bg-[var(--pet)] px-3 py-2.5 text-[var(--peti)]">
          <span className="block text-xs">Te ahorras</span>
          <span className="block text-[15px] font-semibold tabular-nums">
            {formatLoanAmount(effectiveInterestSaved)}
          </span>
        </div>
      </div>

      <button
        type="button"
        disabled={activeExtraCents <= 0}
        onClick={() => onApplyExtra(activeExtraCents, date)}
        className="mt-3.5 flex h-[52px] w-full items-center justify-center rounded-full bg-[var(--fg)] text-[15px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] disabled:opacity-45 motion-reduce:transition-none"
      >
        {activeExtraCents > 0
          ? `Abonar ${formatLoanAmount(activeExtraCents)}`
          : 'Desliza para simular'}
      </button>

      {/* Exact Backend Calculation */}
      <div className="mt-4 space-y-3 border-t border-[var(--line)]/50 pt-3">
        <p className="text-xs text-[var(--mut)]">
          Mantiene pago P&amp;I y reduce plazo. Aportaciones futuras suponen mensualidades previas
          pagadas; cálculo mensual aproximado, sin interés diario, comisiones ni seguros.
        </p>
        <div className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-2">
          <Field
            name="simulate-amount"
            label="Monto (MXN)"
            type="number"
            value={amount}
            onChange={(v) => {
              setAmount(v)
              const parsed = Number(v)
              setSliderCents(
                Number.isFinite(parsed) && parsed > 0
                  ? Math.min(loan.remainingCents, toCents(v))
                  : 0,
              )
              simulation.reset()
            }}
          />
          <Field
            name="simulate-date"
            label="Fecha de aportación"
            type="date"
            value={date}
            onChange={(v) => {
              setDate(v)
              simulation.reset()
            }}
          />
          <button
            type="button"
            disabled={!valid || simulation.isPending}
            onClick={() => simulation.mutate()}
            className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60 disabled:opacity-45 sm:col-span-2"
          >
            {simulation.isPending ? 'Calculando…' : 'Simular'}
          </button>
        </div>

        {simulation.isError && (
          <p role="alert" className="text-xs text-[var(--neg)]">
            {simulation.error.message}
          </p>
        )}

        {backendData && (
          <div className="space-y-3 pt-1">
            <div className="grid gap-3 sm:grid-cols-3">
              <Metric
                label="Interés estimado ahorrado"
                value={formatMoney(backendData.interestSavedCents)}
              />
              <Metric label="Meses menos" value={String(backendData.monthsSaved)} />
              <Metric label="Liquidación estimada" value={formatDate(backendData.newPayoffDate)} />
            </div>
            <details>
              <summary className="flex min-h-[44px] cursor-pointer items-center text-xs font-medium text-[var(--fg)]">
                Ver tabla simulada
              </summary>
              <div className="mt-2 max-h-72 overflow-auto">
                <table className="w-full text-right text-xs tabular-nums">
                  <thead>
                    <tr className="text-[var(--mut)]">
                      <th className="p-1.5 text-left">Fecha</th>
                      <th className="p-1.5">Capital</th>
                      <th className="p-1.5">Interés</th>
                      <th className="p-1.5">Saldo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backendData.schedule.map((r) => (
                      <tr key={r.sequence} className="border-t border-[var(--line)]/40">
                        <td className="p-1.5 text-left">{formatDate(r.dueDate)}</td>
                        <td className="p-1.5">{formatMoney(r.principalCents)}</td>
                        <td className="p-1.5">{formatMoney(r.interestCents)}</td>
                        <td className="p-1.5">{formatMoney(r.remainingCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        )}
      </div>
    </section>
  )
}
