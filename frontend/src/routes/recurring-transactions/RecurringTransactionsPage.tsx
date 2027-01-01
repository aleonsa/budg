import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Plus } from 'lucide-react'
import { EmptyState } from '@/components/common/EmptyState'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label } from '@/components/ui'
import {
  useAccounts,
  useCategories,
  useRecurringTransactions,
  useTransactions,
} from '@/hooks/useQueries'
import { api } from '@/lib/api'
import { loanApi, type Loan } from '@/lib/api/loans'
import { categoryPalette } from '@/lib/colors'
import { today } from '@/lib/date'
import { centsToInput, formatMoney, formatMoneyWhole, toCents } from '@/lib/format'
import { queryKeys } from '@/lib/query-keys'
import { useToastStore } from '@/stores/toast'
import type {
  Category,
  Cents,
  RecurringTransaction,
  RecurringTransactionFrequency,
  Transaction,
} from '@/types'

const DISMISSED_STORAGE_KEY = 'budg.dismissed_recurring_suggestions'
const DAY_MS = 24 * 60 * 60 * 1000
const FIELD_INPUT_CLASS =
  'h-11 rounded-[14px] border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:ring-[var(--fg)]/20'
const FIELD_SELECT_CLASS =
  'h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:opacity-50'
const FIELD_LABEL_CLASS = 'text-[13px] font-medium text-[var(--mut)]'
const FORM_ALERT_CLASS =
  'rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]'

const AVATAR_FALLBACK_TONES = [
  { bg: 'var(--terr)', fg: 'var(--terri)' },
  { bg: 'var(--sal)', fg: 'var(--sali)' },
  { bg: 'var(--ros)', fg: 'var(--rosi)' },
  { bg: 'var(--piz)', fg: 'var(--pizi)' },
  { bg: 'var(--cir)', fg: 'var(--ciri)' },
  { bg: 'var(--pet)', fg: 'var(--peti)' },
  { bg: 'var(--ocr)', fg: 'var(--ocri)' },
] as const

const shortDayMonthFormatter = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
})

const longMonthFormatter = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
})

function formatSubAmount(cents: Cents): string {
  return Math.abs(cents) % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function parseIsoUtc(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

function normalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
}

function readDismissedKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function writeDismissedKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(keys))
  } catch {
    // Ignore storage failures in restricted contexts
  }
}

function formatChargeSubtitle(item: RecurringTransaction): string {
  if (!item.isActive) return 'En pausa'
  const [year, month, day] = item.nextDate.split('-').map(Number)
  const localDate = new Date(year, month - 1, day)
  if (item.frequency === 'yearly') {
    return `Anual, en ${longMonthFormatter.format(localDate)}`
  }
  const shortLabel = shortDayMonthFormatter.format(localDate).replace(/\.$/, '')
  return `Cobra el ${shortLabel}`
}

function getAvatarTone(category?: Category, index = 0): { bg: string; fg: string } {
  if (category) {
    const tone = categoryPalette(category.color)
    return { bg: tone.soft, fg: tone.ink }
  }
  return AVATAR_FALLBACK_TONES[index % AVATAR_FALLBACK_TONES.length]
}

function getInitial(item: RecurringTransaction): string {
  const source = (item.description || item.merchant || '?').trim()
  return source ? source[0].toUpperCase() : '?'
}

interface TimelinePin {
  id: string
  initial: string
  day: number
  xPct: number
  bg: string
  fg: string
  isActive: boolean
  label: string
}

function computeTimelinePins(
  items: RecurringTransaction[],
  categoryMap: Map<string, Category>,
  todayStr: string,
): TimelinePin[] {
  const todayMs = parseIsoUtc(todayStr).getTime()
  const rawPins: TimelinePin[] = []

  items.forEach((item, index) => {
    const nextMs = parseIsoUtc(item.nextDate).getTime()
    const daysAhead = Math.round((nextMs - todayMs) / DAY_MS)
    if (daysAhead < 0 || daysAhead > 30) return
    const day = Number(item.nextDate.slice(8, 10))
    const category = item.categoryId ? categoryMap.get(item.categoryId) : undefined
    const tone = getAvatarTone(category, index)
    rawPins.push({
      id: item.id,
      initial: getInitial(item),
      day,
      xPct: 8 + (daysAhead / 30) * 84,
      bg: tone.bg,
      fg: tone.fg,
      isActive: item.isActive,
      label: item.description,
    })
  })

  rawPins.sort((a, b) => a.xPct - b.xPct)

  // Gently separate overlapping pins so same-day charges stay legible
  const MIN_GAP = 11
  for (let i = 1; i < rawPins.length; i++) {
    if (rawPins[i].xPct - rawPins[i - 1].xPct < MIN_GAP) {
      rawPins[i].xPct = Math.min(94, rawPins[i - 1].xPct + MIN_GAP)
    }
  }
  for (let i = rawPins.length - 2; i >= 0; i--) {
    if (rawPins[i + 1].xPct - rawPins[i].xPct < MIN_GAP) {
      rawPins[i].xPct = Math.max(6, rawPins[i + 1].xPct - MIN_GAP)
    }
  }

  return rawPins
}

interface DetectedSuggestion {
  key: string
  label: string
  merchant?: string
  amount: Cents
  dayOfMonth: number
  count: number
  accountId: string
  categoryId: string | null
  startDate: string
}

function circularDayDistance(dayA: number, dayB: number): number {
  const diff = Math.abs(dayA - dayB)
  return Math.min(diff, 31 - diff)
}

function addMonthsFromAnchor(
  baseYear: number,
  baseMonth: number,
  anchorDay: number,
  monthsToAdd: number,
): { iso: string; day: number } {
  const zeroIdx = baseMonth - 1 + monthsToAdd
  const targetYear = baseYear + Math.floor(zeroIdx / 12)
  const targetMonth = (((zeroIdx % 12) + 12) % 12) + 1
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate()
  const day = Math.min(anchorDay, lastDay)
  const iso = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { iso, day }
}

function computeNextMonthlySchedule(
  latestDateStr: string,
  todayStr: string,
): { initialStartDate: string; anchorStartDate?: string } {
  const [year, month, anchorDay] = latestDateStr.split('-').map(Number)
  let k = 1
  let next = addMonthsFromAnchor(year, month, anchorDay, k)
  while (next.iso <= todayStr) {
    k += 1
    next = addMonthsFromAnchor(year, month, anchorDay, k)
  }
  if (next.day === anchorDay) return { initialStartDate: next.iso }
  if (latestDateStr < todayStr) return { initialStartDate: latestDateStr }
  // Charged today on a month-end anchor (e.g. Jan 31 -> Feb 28):
  // Create with next.iso (Feb 28) so today is not charged again and February is not skipped,
  // then realign startDate to latestDateStr via PUT (includeToday=false keeps nextDate=Feb 28 and anchor=31).
  return { initialStartDate: next.iso, anchorStartDate: latestDateStr }
}

function isInstallmentOrLoanTransaction(tx: Transaction, loanKeys: Set<string>): boolean {
  if (tx.msiPurchaseId) return true
  const normDesc = normalizeText(tx.description)
  if (/\bmensualidad\s+\d+\b/.test(normDesc) || /\babono a capital\b/.test(normDesc)) {
    return true
  }
  if (loanKeys.has(normDesc)) return true
  if (tx.merchant && loanKeys.has(normalizeText(tx.merchant))) return true
  return false
}

function detectRecurringSuggestion(
  transactions: Transaction[],
  existing: RecurringTransaction[],
  loans: Loan[],
  excludedKeys: Set<string>,
  todayStr: string,
): DetectedSuggestion | null {
  const todayMs = parseIsoUtc(todayStr).getTime()
  const cutoffMs = todayMs - 125 * DAY_MS

  const existingKeys = new Set<string>()
  for (const rec of existing) {
    if (rec.description) existingKeys.add(normalizeText(rec.description))
    if (rec.merchant) existingKeys.add(normalizeText(rec.merchant))
  }

  const loanKeys = new Set<string>()
  for (const loan of loans) {
    if (loan.description) loanKeys.add(normalizeText(loan.description))
    if (loan.lender) loanKeys.add(normalizeText(loan.lender))
  }

  const groups = new Map<string, Transaction[]>()
  for (const tx of transactions) {
    if (tx.type !== 'expense' || tx.amount <= 0) continue
    if (isInstallmentOrLoanTransaction(tx, loanKeys)) continue
    const txMs = parseIsoUtc(tx.date).getTime()
    if (txMs > todayMs || txMs < cutoffMs) continue
    const rawLabel = tx.merchant?.trim() || tx.description.trim()
    if (!rawLabel) continue
    const key = normalizeText(rawLabel)
    if (!key || existingKeys.has(key) || excludedKeys.has(key)) continue
    const list = groups.get(key) ?? []
    list.push(tx)
    groups.set(key, list)
  }

  let best: DetectedSuggestion | null = null

  for (const [key, list] of groups.entries()) {
    const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date))
    const byMonth = new Map<string, Transaction>()
    for (const tx of sorted) {
      const month = tx.date.slice(0, 7)
      if (!byMonth.has(month)) byMonth.set(month, tx)
    }
    if (byMonth.size < 3) continue
    const samples = [...byMonth.values()].slice(0, 4)
    const latest = samples[0]
    const latestDay = Number(latest.date.slice(8, 10))
    const consistent = samples.every((sample) => {
      const ratio = Math.abs(sample.amount - latest.amount) / latest.amount
      const sampleDay = Number(sample.date.slice(8, 10))
      return ratio <= 0.05 && circularDayDistance(sampleDay, latestDay) <= 4
    })
    if (!consistent) continue

    const candidate: DetectedSuggestion = {
      key,
      label: latest.merchant?.trim() || latest.description.trim(),
      merchant: latest.merchant?.trim() || undefined,
      amount: latest.amount,
      dayOfMonth: latestDay,
      count: byMonth.size,
      accountId: latest.accountId,
      categoryId: latest.categoryId,
      startDate: latest.date,
    }

    if (
      !best ||
      candidate.count > best.count ||
      (candidate.count === best.count && candidate.amount > best.amount)
    ) {
      best = candidate
    }
  }

  return best
}

function formatChargeCount(count: number): string {
  const words: Record<number, string> = { 3: 'Tres', 4: 'Cuatro', 5: 'Cinco', 6: 'Seis' }
  return words[count] ?? String(count)
}

function SubscriptionsTopBar({ onCreate }: { onCreate?: () => void }) {
  return (
    <header className="flex min-h-[44px] items-center gap-1 pt-2">
      <Link
        to="/more"
        aria-label="Volver"
        className="-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none sm:hidden"
      >
        <ChevronLeft className="h-6 w-6" aria-hidden="true" />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
        Suscripciones
      </h1>
      {onCreate && (
        <button
          type="button"
          onClick={onCreate}
          aria-label="Agregar suscripción"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60 active:scale-[0.98] motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Agregar</span>
        </button>
      )}
    </header>
  )
}

export default function RecurringTransactionsPage() {
  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const recurringQ = useRecurringTransactions()
  const transactionsQ = useTransactions()
  const loansQ = useQuery({ queryKey: queryKeys.loans, queryFn: loanApi.list })
  const showToast = useToastStore((s) => s.show)
  const queryClient = useQueryClient()

  const [isPanelOpen, setIsPanelOpen] = useState(false)
  const [editingTransaction, setEditingTransaction] = useState<RecurringTransaction | null>(null)
  const [deletingTransaction, setDeletingTransaction] = useState<RecurringTransaction | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const [suggestionError, setSuggestionError] = useState<string | null>(null)
  const [dismissedKeys, setDismissedKeys] = useState<string[]>(readDismissedKeys)
  const [acceptedKeys, setAcceptedKeys] = useState<string[]>([])

  const [accountId, setAccountId] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [description, setDescription] = useState('')
  const [merchant, setMerchant] = useState('')
  const [amount, setAmount] = useState('')
  const [frequency, setFrequency] = useState<RecurringTransactionFrequency>('monthly')
  const [startDate, setStartDate] = useState(today)
  const [isActive, setIsActive] = useState(true)
  const [showFormError, setShowFormError] = useState(false)

  const acceptSuggestionMut = useMutation({
    mutationFn: async (candidate: DetectedSuggestion) => {
      const { initialStartDate, anchorStartDate } = computeNextMonthlySchedule(
        candidate.startDate,
        currentDate,
      )
      const baseInput = {
        accountId: candidate.accountId,
        categoryId: candidate.categoryId,
        description: candidate.label,
        merchant: candidate.merchant,
        amount: candidate.amount,
        frequency: 'monthly' as const,
      }
      const created = await api.createRecurringTransaction({
        ...baseInput,
        startDate: initialStartDate,
      })
      let anchorRealignFailed = false
      if (anchorStartDate) {
        try {
          await api.updateRecurringTransaction(created.id, {
            ...baseInput,
            startDate: anchorStartDate,
            isActive: true,
          })
        } catch {
          // Template is already created for next month without skipping it, but anchor stayed clamped
          anchorRealignFailed = true
        }
      }
      return { created, anchorRealignFailed }
    },
    onSuccess: async () => {
      await invalidateRecurringTransactions()
    },
  })

  const createMut = useMutation({
    mutationFn: api.createRecurringTransaction,
    onSuccess: invalidateRecurringTransactions,
  })
  const updateMut = useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string
      input: Parameters<typeof api.updateRecurringTransaction>[1]
    }) => api.updateRecurringTransaction(id, input),
    onSuccess: invalidateAfterUpdate,
  })
  const toggleMut = useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string
      input: Parameters<typeof api.updateRecurringTransaction>[1]
    }) => api.updateRecurringTransaction(id, input),
    onSuccess: async () => {
      setToggleError(null)
      await invalidateAfterUpdate()
    },
    onError: () => {
      setToggleError('No se pudo actualizar el estado de la suscripción.')
    },
    onSettled: () => {
      setTogglingId(null)
    },
  })
  const deleteMut = useMutation({
    mutationFn: (id: string) => api.deleteRecurringTransaction(id),
    onSuccess: invalidateRecurringTransactions,
  })

  function invalidateRecurringTransactions() {
    return queryClient.invalidateQueries({ queryKey: queryKeys.recurringTransactions })
  }

  function invalidateAfterUpdate() {
    return Promise.all([
      invalidateRecurringTransactions(),
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
    ])
  }

  const isLoading = recurringQ.isLoading
  const isError = recurringQ.isError
  const hasSecondaryError = accountsQ.isError || categoriesQ.isError
  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data])
  const expenseCategories = useMemo(
    () => (categoriesQ.data ?? []).filter((category) => category.kind === 'expense'),
    [categoriesQ.data],
  )
  const recurringItems = useMemo(() => recurringQ.data ?? [], [recurringQ.data])
  const allTransactions = useMemo(() => transactionsQ.data ?? [], [transactionsQ.data])
  const loans = useMemo(() => loansQ.data ?? [], [loansQ.data])

  const accountMap = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.name])),
    [accounts],
  )
  const categoryMap = useMemo(
    () => new Map(expenseCategories.map((category) => [category.id, category])),
    [expenseCategories],
  )

  const currentDate = today()

  const suggestion = useMemo(
    () =>
      detectRecurringSuggestion(
        allTransactions,
        recurringItems,
        loans,
        new Set([...dismissedKeys, ...acceptedKeys]),
        currentDate,
      ),
    [allTransactions, recurringItems, loans, dismissedKeys, acceptedKeys, currentDate],
  )

  const openCreatePanel = () => {
    createMut.reset()
    setEditingTransaction(null)
    setAccountId(accounts.find((account) => account.isActive)?.id ?? accounts[0]?.id ?? '')
    setCategoryId('')
    setDescription('')
    setMerchant('')
    setAmount('')
    setFrequency('monthly')
    setStartDate(today())
    setIsActive(true)
    setShowFormError(false)
    setIsPanelOpen(true)
  }

  const openEditPanel = (transaction: RecurringTransaction) => {
    updateMut.reset()
    setEditingTransaction(transaction)
    setAccountId(transaction.accountId)
    setCategoryId(transaction.categoryId ?? '')
    setDescription(transaction.description)
    setMerchant(transaction.merchant ?? '')
    setAmount(centsToInput(transaction.amount))
    setFrequency(transaction.frequency)
    setStartDate(transaction.startDate)
    setIsActive(transaction.isActive)
    setShowFormError(false)
    setIsPanelOpen(true)
  }

  const closePanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingTransaction(null)
    setShowFormError(false)
    setIsPanelOpen(false)
  }

  const openDeletePanel = (transaction: RecurringTransaction) => {
    deleteMut.reset()
    setDeletingTransaction(transaction)
  }

  const closeDeletePanel = () => {
    deleteMut.reset()
    setDeletingTransaction(null)
  }

  const handleToggleActive = (transaction: RecurringTransaction) => {
    if (togglingId) return
    setToggleError(null)
    setTogglingId(transaction.id)
    toggleMut.mutate({
      id: transaction.id,
      input: {
        accountId: transaction.accountId,
        categoryId: transaction.categoryId,
        description: transaction.description,
        merchant: transaction.merchant,
        amount: transaction.amount,
        frequency: transaction.frequency,
        startDate: transaction.startDate,
        isActive: !transaction.isActive,
      },
    })
  }

  const handleDismissSuggestion = (key: string) => {
    setSuggestionError(null)
    const previous = dismissedKeys
    const next = [...new Set([...previous, key])]
    setDismissedKeys(next)
    writeDismissedKeys(next)
    showToast('No volveremos a sugerirla', {
      onUndo: () => {
        setDismissedKeys(previous)
        writeDismissedKeys(previous)
      },
    })
  }

  const handleAcceptSuggestion = (candidate: DetectedSuggestion) => {
    if (acceptSuggestionMut.isPending) return
    setSuggestionError(null)
    acceptSuggestionMut.reset()
    acceptSuggestionMut.mutate(candidate, {
      onSuccess: ({ anchorRealignFailed }) => {
        setAcceptedKeys((prev) => (prev.includes(candidate.key) ? prev : [...prev, candidate.key]))
        showToast(
          anchorRealignFailed
            ? `Agregaste ${candidate.label}, pero revisa la fecha para conservar el día ${candidate.dayOfMonth}`
            : `Agregaste ${candidate.label}`,
          anchorRealignFailed ? 5000 : undefined,
        )
      },
      onError: () => {
        setSuggestionError('No se pudo agregar la suscripción. Intenta de nuevo.')
      },
    })
  }

  const handleSubmit = () => {
    const cents = toCents(amount)
    if (!accountId || !description.trim() || cents <= 0 || !startDate) {
      setShowFormError(true)
      return
    }
    const input = {
      accountId,
      categoryId: categoryId || null,
      description: description.trim(),
      merchant: merchant.trim() || undefined,
      amount: cents,
      frequency,
      startDate,
    }
    if (editingTransaction) {
      updateMut.reset()
      updateMut.mutate(
        { id: editingTransaction.id, input: { ...input, isActive } },
        { onSuccess: closePanel },
      )
      return
    }
    createMut.reset()
    createMut.mutate(input, { onSuccess: closePanel })
  }

  const activeMutation = editingTransaction ? updateMut : createMut
  const accountInvalid = showFormError && !accountId
  const descriptionInvalid = showFormError && !description.trim()
  const amountInvalid = showFormError && toCents(amount) <= 0
  const startDateInvalid = showFormError && !startDate

  const panel = (
    <MockActionPanel
      open={isPanelOpen}
      title={editingTransaction ? 'Editar suscripción' : 'Agregar suscripción'}
      description={
        editingTransaction
          ? 'Actualiza la programación; los movimientos anteriores no cambiarán.'
          : 'Programa un gasto mensual o anual que se registrará automáticamente.'
      }
      submitLabel={editingTransaction ? 'Guardar cambios' : 'Agregar'}
      submitting={activeMutation.isPending}
      onClose={closePanel}
      onSubmit={handleSubmit}
    >
      <div className="space-y-1.5">
        <Label htmlFor="recurring-account" className={FIELD_LABEL_CLASS}>
          Cuenta
        </Label>
        <select
          id="recurring-account"
          className={FIELD_SELECT_CLASS}
          value={accountId}
          aria-invalid={accountInvalid || undefined}
          aria-describedby={accountInvalid ? 'recurring-form-error' : undefined}
          onChange={(event) => {
            setAccountId(event.target.value)
            if (showFormError) setShowFormError(false)
          }}
        >
          <option value="">Selecciona una cuenta</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recurring-description" className={FIELD_LABEL_CLASS}>
          Descripción
        </Label>
        <Input
          id="recurring-description"
          placeholder="Ej. Membresía del gym"
          className={FIELD_INPUT_CLASS}
          value={description}
          onChange={(event) => {
            setDescription(event.target.value)
            if (showFormError) setShowFormError(false)
          }}
          aria-invalid={descriptionInvalid || undefined}
          aria-describedby={descriptionInvalid ? 'recurring-form-error' : undefined}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recurring-merchant" className={FIELD_LABEL_CLASS}>
          Comercio
        </Label>
        <Input
          id="recurring-merchant"
          placeholder="Ej. Spotify"
          className={FIELD_INPUT_CLASS}
          value={merchant}
          onChange={(event) => setMerchant(event.target.value)}
        />
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="recurring-amount" className={FIELD_LABEL_CLASS}>
            Monto
          </Label>
          <Input
            id="recurring-amount"
            placeholder="$0.00"
            inputMode="decimal"
            className={FIELD_INPUT_CLASS}
            value={amount}
            aria-invalid={amountInvalid || undefined}
            aria-describedby={amountInvalid ? 'recurring-form-error' : undefined}
            onChange={(event) => {
              setAmount(event.target.value)
              if (showFormError) setShowFormError(false)
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="recurring-frequency" className={FIELD_LABEL_CLASS}>
            Frecuencia
          </Label>
          <select
            id="recurring-frequency"
            className={FIELD_SELECT_CLASS}
            value={frequency}
            onChange={(event) => setFrequency(event.target.value as RecurringTransactionFrequency)}
          >
            <option value="monthly">Mensual</option>
            <option value="yearly">Anual</option>
          </select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="recurring-category" className={FIELD_LABEL_CLASS}>
            Categoría
          </Label>
          <select
            id="recurring-category"
            className={FIELD_SELECT_CLASS}
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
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
          <Label htmlFor="recurring-start-date" className={FIELD_LABEL_CLASS}>
            Inicio
          </Label>
          <Input
            id="recurring-start-date"
            type="date"
            className={FIELD_INPUT_CLASS}
            value={startDate}
            aria-invalid={startDateInvalid || undefined}
            aria-describedby={startDateInvalid ? 'recurring-form-error' : undefined}
            onChange={(event) => {
              setStartDate(event.target.value)
              if (showFormError) setShowFormError(false)
            }}
          />
        </div>
      </div>
      {editingTransaction && (
        <div className="space-y-1.5">
          <Label htmlFor="recurring-status" className={FIELD_LABEL_CLASS}>
            Estado
          </Label>
          <select
            id="recurring-status"
            className={FIELD_SELECT_CLASS}
            value={isActive ? 'active' : 'inactive'}
            onChange={(event) => setIsActive(event.target.value === 'active')}
          >
            <option value="active">Activa</option>
            <option value="inactive">Pausada</option>
          </select>
        </div>
      )}
      {(showFormError || activeMutation.error) && (
        <p id="recurring-form-error" role="alert" className={FORM_ALERT_CLASS}>
          {activeMutation.error
            ? editingTransaction
              ? 'No se pudo actualizar la suscripción. Intenta de nuevo.'
              : 'No se pudo crear la suscripción. Intenta de nuevo.'
            : 'Completa cuenta, descripción, monto e inicio.'}
        </p>
      )}
    </MockActionPanel>
  )

  const deletePanel = (
    <MockActionPanel
      open={deletingTransaction !== null}
      title="Eliminar suscripción"
      description={`¿Eliminar “${deletingTransaction?.description ?? ''}”? Los movimientos ya registrados se conservarán.`}
      submitLabel="Eliminar suscripción"
      submitVariant="destructive"
      submitting={deleteMut.isPending}
      onClose={closeDeletePanel}
      onSubmit={() => {
        if (!deletingTransaction) return
        deleteMut.reset()
        deleteMut.mutate(deletingTransaction.id, { onSuccess: closeDeletePanel })
      }}
    >
      {deleteMut.error && (
        <p role="alert" className={FORM_ALERT_CLASS}>
          No se pudo eliminar la suscripción. Intenta de nuevo.
        </p>
      )}
    </MockActionPanel>
  )

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <SubscriptionsTopBar />
        <div role="status" aria-live="polite" className="space-y-2.5">
          <p className="text-xs text-[var(--mut)]">Cargando…</p>
          <div className="h-28 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-24 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-32 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
        </div>
      </div>
    )
  }

  if (isError) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 pb-6">
        <SubscriptionsTopBar />
        <div className="space-y-3 rounded-[20px] bg-[var(--surf)] px-5 py-8 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar las suscripciones. Intenta de nuevo.
          </p>
          <button
            type="button"
            onClick={() => {
              void recurringQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ctrl)] px-5 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  const activeItems = recurringItems.filter((item) => item.isActive)
  const annualCents = activeItems.reduce(
    (sum, item) => sum + (item.frequency === 'monthly' ? item.amount * 12 : item.amount),
    0,
  )
  const monthlyAvgCents = Math.round(annualCents / 12)
  const timelinePins = computeTimelinePins(recurringItems, categoryMap, currentDate)

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-6">
      <SubscriptionsTopBar onCreate={openCreatePanel} />

      {hasSecondaryError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[var(--surf)] px-4 py-3">
          <p role="alert" className="text-xs font-medium text-[var(--neg)]">
            No se pudieron cargar cuentas o categorías. Tus suscripciones siguen disponibles.
          </p>
          <button
            type="button"
            onClick={() => {
              if (accountsQ.isError) void accountsQ.refetch?.()
              if (categoriesQ.isError) void categoriesQ.refetch?.()
            }}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      )}

      {recurringItems.length === 0 ? (
        <div className="space-y-3">
          <EmptyState
            className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
            title="Sin suscripciones registradas"
            description="Agrega gastos mensuales o anuales para registrarlos automáticamente."
            action={
              <Button
                size="lg"
                className="min-h-[44px] rounded-full px-6"
                onClick={openCreatePanel}
              >
                Agregar suscripción
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {/* Hero */}
          <section className="pt-1">
            <p className="text-[15px] text-[var(--mut)]">Pagas al año</p>
            <p className="mt-0.5 text-[44px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums text-[var(--fg)] sm:text-[52px]">
              {formatSubAmount(annualCents)}
            </p>
            <p className="mt-0.5 text-[14px] text-[var(--mut)] tabular-nums">
              {formatSubAmount(monthlyAvgCents)} al mes en {activeItems.length}{' '}
              {activeItems.length === 1 ? 'suscripción' : 'suscripciones'}
            </p>
          </section>

          {/* Próximos 30 días */}
          <section className="space-y-2.5">
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
              Próximos 30 días
            </h2>
            <div className="rounded-[20px] bg-[var(--surf)] px-4 pb-3 pt-4">
              {timelinePins.length === 0 ? (
                <p className="py-3 text-center text-xs text-[var(--mut)]">
                  Sin cobros programados en los próximos 30 días
                </p>
              ) : (
                <div className="relative h-[62px]">
                  <div
                    aria-hidden="true"
                    className="absolute inset-x-0 top-[17px] h-[2px] bg-[var(--line)]"
                  />
                  {timelinePins.map((pin) => (
                    <span
                      key={pin.id}
                      title={`${pin.label} · día ${pin.day}`}
                      className="absolute top-0 -ml-[22px] w-[44px] text-center transition-opacity duration-300 motion-reduce:transition-none"
                      style={{ left: `${pin.xPct}%`, opacity: pin.isActive ? 1 : 0.2 }}
                    >
                      <span
                        className="mx-auto grid h-9 w-9 place-items-center rounded-full text-sm font-semibold"
                        style={{
                          backgroundColor: pin.bg,
                          color: pin.fg,
                          boxShadow: '0 0 0 4px var(--surf)',
                        }}
                      >
                        {pin.initial}
                      </span>
                      <span className="mt-1.5 block whitespace-nowrap text-xs tabular-nums text-[var(--mut)]">
                        {pin.day}
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          {toggleError && (
            <p role="alert" className="text-xs text-[var(--neg)]">
              {toggleError}
            </p>
          )}

          {/* Subscription list */}
          <section
            aria-label="Lista de suscripciones"
            className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-4 py-1"
          >
            {recurringItems.map((item, index) => {
              const category = item.categoryId ? categoryMap.get(item.categoryId) : undefined
              const accountName = accountMap.get(item.accountId)
              const avatarTone = getAvatarTone(category, index)
              const isExpanded = expandedId === item.id
              const isToggling = togglingId === item.id
              const effectiveActive = isToggling ? !item.isActive : item.isActive
              const subtitle = formatChargeSubtitle({ ...item, isActive: effectiveActive })
              const metaParts = [item.merchant, accountName, category?.name].filter(Boolean)

              return (
                <div key={item.id}>
                  <div className="flex min-h-[68px] items-center gap-3 py-2.5">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedId((current) => (current === item.id ? null : item.id))
                      }
                      className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span
                        aria-hidden="true"
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold"
                        style={
                          effectiveActive
                            ? { backgroundColor: avatarTone.bg, color: avatarTone.fg }
                            : { backgroundColor: 'var(--ctrl)', color: 'var(--mut)' }
                        }
                      >
                        {getInitial(item)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate font-semibold ${
                            effectiveActive ? 'text-[var(--fg)]' : 'text-[var(--mut)]'
                          }`}
                        >
                          {item.description}
                        </span>
                        <span className="block truncate text-xs text-[var(--mut)]">{subtitle}</span>
                        {metaParts.length > 0 && (
                          <span className="block truncate text-[11px] text-[var(--mut)]">
                            {metaParts.join(' · ')}
                          </span>
                        )}
                      </span>
                      <span
                        className={`shrink-0 font-semibold tabular-nums ${
                          effectiveActive ? 'text-[var(--fg)]' : 'text-[var(--mut)]'
                        }`}
                      >
                        {formatSubAmount(item.amount)}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={effectiveActive}
                      aria-label={item.description}
                      disabled={isToggling}
                      onClick={() => handleToggleActive(item)}
                      className="grid h-11 w-[50px] shrink-0 place-items-center disabled:opacity-60"
                    >
                      <span
                        className={`relative block h-[28px] w-[46px] rounded-full border transition-colors duration-200 motion-reduce:transition-none ${
                          effectiveActive
                            ? 'border-transparent bg-[var(--fg)]'
                            : 'border-[var(--line)] bg-[var(--ctrl)]'
                        }`}
                      >
                        <span
                          className={`absolute left-[2px] top-[2px] block h-[22px] w-[22px] rounded-full transition-transform duration-200 motion-reduce:transition-none ${
                            effectiveActive ? 'bg-[var(--inv)]' : 'bg-[var(--mut)]'
                          }`}
                          style={{
                            transform: `translateX(${effectiveActive ? 18 : 0}px)`,
                          }}
                        />
                      </span>
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="budg-anim-rise flex items-center justify-end gap-2 pb-3 pt-0.5">
                      <button
                        type="button"
                        aria-label={`Editar ${item.description}`}
                        onClick={() => openEditPanel(item)}
                        className="min-h-[44px] rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        aria-label={`Eliminar ${item.description}`}
                        onClick={() => openDeletePanel(item)}
                        className="min-h-[44px] rounded-full px-4 text-xs font-semibold text-[var(--neg)] hover:bg-[var(--ros)]"
                      >
                        Eliminar
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </section>
        </>
      )}

      {/* Smart detected recurring suggestion */}
      {suggestion && (
        <section
          aria-label="Suscripción sugerida"
          className="rounded-[20px] bg-[var(--cir)] p-4 text-[var(--ciri)]"
        >
          <p className="font-semibold">{suggestion.label} se repite cada mes</p>
          <p className="mt-0.5 text-[13px]">
            {formatChargeCount(suggestion.count)} cargos de {formatSubAmount(suggestion.amount)}{' '}
            alrededor del día {suggestion.dayOfMonth}.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleDismissSuggestion(suggestion.key)}
              className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--well)] text-[14px] font-semibold text-[var(--ciri)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
            >
              Ignorar
            </button>
            <button
              type="button"
              disabled={acceptSuggestionMut.isPending}
              onClick={() => handleAcceptSuggestion(suggestion)}
              className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--fg)] text-[14px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
            >
              Agregarla
            </button>
          </div>
          {suggestionError && (
            <p
              role="alert"
              className="mt-2.5 rounded-[12px] bg-[var(--surf)] px-3 py-2 text-xs font-medium text-[var(--neg)]"
            >
              {suggestionError}
            </p>
          )}
        </section>
      )}

      {panel}
      {deletePanel}
    </div>
  )
}
