import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, MessageCircle, RefreshCw, X } from 'lucide-react'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { Input, Label, SegmentedPill } from '@/components/ui'
import { isAccountSavingsLike } from '@/lib/colors'
import { today } from '@/lib/date'
import { formatMoney, toCents } from '@/lib/format'
import { MAX_CAPTURE_AMOUNT_CENTS, normalizeText, parseCaptureText } from '@/lib/local-parser'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/agent'
import { resolveDefaultAccountId, usePreferences } from '@/stores/preferences'
import {
  buildPayloadFingerprint,
  useQuickActionStore,
  type CaptureNormalizedPayload,
  type UncertainCaptureAttempt,
} from '@/stores/quickAction'
import type { Account, Category, Cents, Rule, Transaction, TransactionType } from '@/types'

export type SubmitErrorKind = 'client' | 'uncertain' | null

export interface RefreshTransactionsResult {
  matchStatus:
    'matched' | 'not_found' | 'unknown' | 'still_in_flight' | 'resolved_rejected' | 'no_attempt'
  summaryLabel?: string
  targetFingerprint?: string
}

export interface CaptureSubmitPayload {
  type: TransactionType
  amount: Cents
  date: string
  description: string
  accountId: string
  categoryId: string | null
  merchant?: string
  transferToAccountId?: string | null
  msiInstallmentCount?: number
  idempotencyKey: string
  toastLabel: string
}

interface CaptureSheetProps {
  open: boolean
  initialType: TransactionType
  defaultDate?: string
  initialText?: string
  accounts: Account[]
  categories: Category[]
  rules: Rule[]
  transactions: Transaction[]
  submitting: boolean
  submitError: string | null
  submitErrorKind?: SubmitErrorKind
  onRefreshTransactions?: (
    targetKeyHint?: string,
  ) => Promise<RefreshTransactionsResult | void> | void
  onClose: () => void
  onSubmit: (payload: CaptureSubmitPayload) => boolean | void
}

interface FrequentExpense {
  key: string
  description: string
  merchant?: string
  amount: Cents
  categoryId: string | null
  accountId: string
  count: number
  latestDate: string
}

interface ManualOverrides {
  rawAmount?: string
  date?: string
  accountId?: string
  transferToAccountId?: string
  categoryId?: string | null
  description?: string
  merchant?: string
  msiEnabled?: boolean
  msiInput?: string
}

interface PrefillValues {
  rawAmount: string
  accountId: string
  categoryId: string | null
  description: string
  merchant: string
}

interface ValidationErrors {
  amount?: string
  date?: string
  description?: string
  accountId?: string
  transferToAccountId?: string
  installmentCount?: string
  categoryId?: string
}

const KIND_OPTIONS = [
  { value: 'expense' as const, label: 'Gasto' },
  { value: 'income' as const, label: 'Ingreso' },
  { value: 'transfer' as const, label: 'Mover' },
]

const MSI_PRESETS = [3, 6, 9, 12, 18, 24] as const

const KEYPAD_KEYS = [
  { key: '1', label: '1', aria: '1' },
  { key: '2', label: '2', aria: '2' },
  { key: '3', label: '3', aria: '3' },
  { key: '4', label: '4', aria: '4' },
  { key: '5', label: '5', aria: '5' },
  { key: '6', label: '6', aria: '6' },
  { key: '7', label: '7', aria: '7' },
  { key: '8', label: '8', aria: '8' },
  { key: '9', label: '9', aria: '9' },
  { key: '.', label: '.', aria: 'Punto decimal' },
  { key: '0', label: '0', aria: '0' },
  { key: 'del', label: '⌫', aria: 'Borrar' },
] as const

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function shiftDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate(),
  ).padStart(2, '0')}`
}

function centsToRawKeypad(cents: Cents): string {
  if (cents <= 0) return ''
  const whole = Math.floor(cents / 100)
  const rem = cents % 100
  if (rem === 0) return String(whole)
  return `${whole}.${String(rem).padStart(2, '0').replace(/0$/, '')}`
}

function formatKeypadDisplay(raw: string): string {
  if (!raw) return '$0'
  const [intPart = '0', decPart] = raw.split('.')
  const formattedInt = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(
    Number(intPart || '0'),
  )
  return decPart !== undefined ? `$${formattedInt}.${decPart}` : `$${formattedInt}`
}

function formatShortDatePill(iso: string, todayIso: string): string {
  if (iso === todayIso) return 'Hoy'
  if (iso === shiftDays(todayIso, -1)) return 'Ayer'
  if (iso === shiftDays(todayIso, -2)) return 'Antier'
  return new Date(iso + 'T00:00:00').toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

function deriveFrequentExpenses(
  transactions: readonly Transaction[],
  activeAccountIds: ReadonlySet<string>,
): FrequentExpense[] {
  const grouped = new Map<string, FrequentExpense>()
  for (const tx of transactions) {
    if (tx.type !== 'expense' || tx.msiPurchaseId || !activeAccountIds.has(tx.accountId)) continue
    const desc = tx.description.trim()
    if (!desc) continue
    const key = `${normalizeText(desc)}::${tx.categoryId ?? ''}::${tx.accountId}`
    const existing = grouped.get(key)
    if (!existing) {
      grouped.set(key, {
        key,
        description: desc,
        merchant: tx.merchant,
        amount: tx.amount,
        categoryId: tx.categoryId,
        accountId: tx.accountId,
        count: 1,
        latestDate: tx.date,
      })
    } else {
      existing.count += 1
      if (tx.date >= existing.latestDate) {
        existing.latestDate = tx.date
        existing.amount = tx.amount
        existing.merchant = tx.merchant
      }
    }
  }

  return Array.from(grouped.values())
    .sort((a, b) => b.count - a.count || b.latestDate.localeCompare(a.latestDate))
    .slice(0, 3)
}

interface TransferPrefillResult {
  amountCents: Cents | null
  date: string | null
  fromAccountId: string | null
  toAccountId: string | null
  ambiguous: {
    amount: boolean
    date: boolean
    fromAccount: boolean
    toAccount: boolean
  }
}

const TRANSFER_LEADING_VERB_RE =
  /^(?:transferi|transfiere|traspase|traspasa|movi|mueve|pase|pasa|transferencia|traspaso)\b\s*/

const TRANSFER_DATE_PATTERNS: readonly RegExp[] = [
  /\bantes\s+de\s+ayer\b/g,
  /\b(?:antier|anteayer|ayer|hoy|anoche)\b/g,
  /\bhace\s+\d+\s*(?:dias?|semanas?|mes(?:es)?|anos?)\b/g,
  /\bel\s+(?:[12]\d|3[01]|0?[1-9])\b(?:\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre))?/g,
  /\b(?:el\s+)?(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/g,
  /(?<![\p{L}\d])\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?(?![\p{L}\d])/gu,
]

const TRANSFER_AMOUNT_RE =
  /(?:^|\s)(?:de\s+)?\$?\d[\d,]*(?:\.\d+)?(?:\s*(?:mil|k))?(?:\s*(?:pesos?|mxn|usd))?(?=\s|$)/g

const TRANSFER_PREP_WRAPPER_RE =
  /\b(a|hacia|para|de|desde)\s+(?:(?:la|el|mi|mis|tu|su)\s+)?(?:(?:cuenta|tarjeta)\s+de(?:\s+(?:la|el|mi|mis|tu|su))?|(?:cuenta|tarjeta)(?:\s+(?:la|el|mi|mis|tu|su))?|(?:la|el|mi|mis|tu|su))\b/g

function matchUniqueTransferAccount(
  rawFragment: string,
  accounts: readonly Account[],
): Account | null {
  const cleaned = normalizeText(rawFragment)
    .replace(/^(?:(?:la|el|mi|mis|tu|su|cuenta|tarjeta|de)\s+)+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || /^(?:cuenta|tarjeta)$/.test(cleaned)) return null

  const exactName = accounts.filter((a) => normalizeText(a.name) === cleaned)
  if (exactName.length === 1) return exactName[0]
  if (exactName.length > 1) return null

  const escaped = cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wordRe = new RegExp(`\\b${escaped}\\b`)
  const byToken = accounts.filter(
    (a) =>
      wordRe.test(normalizeText(a.name)) ||
      (a.institution.trim() && wordRe.test(normalizeText(a.institution))) ||
      (cleaned.length === 4 && a.last4.trim() === cleaned),
  )
  if (byToken.length === 1) return byToken[0]
  if (byToken.length > 1) return null

  if (/^ahorro?s?$/.test(cleaned)) {
    const savings = accounts.filter((a) => isAccountSavingsLike(a))
    return savings.length === 1 ? savings[0] : null
  }
  if (/^credito$/.test(cleaned)) {
    const credits = accounts.filter((a) => a.type === 'credit')
    return credits.length === 1 ? credits[0] : null
  }
  if (/^debito$/.test(cleaned)) {
    const nonSavingsDebit = accounts.filter((a) => a.type === 'debit' && !isAccountSavingsLike(a))
    if (nonSavingsDebit.length === 1) return nonSavingsDebit[0]
    const allDebit = accounts.filter((a) => a.type === 'debit')
    return allDebit.length === 1 ? allDebit[0] : null
  }

  return null
}

function parseTransferInitialText(
  text: string,
  accounts: readonly Account[],
  referenceDate: string,
): TransferPrefillResult | null {
  if (!text.trim()) return null

  const base = parseCaptureText(text, {
    accounts: [],
    categories: [],
    referenceDate,
  })
  const amountCents =
    !base.ambiguous.amount && base.amountCents && base.amountCents > 0 ? base.amountCents : null
  const date = !base.ambiguous.date && base.dateMatched && base.date ? base.date : null

  const knownLast4 = new Set(
    accounts.map((a) => a.last4.trim()).filter((digits) => digits.length === 4),
  )

  let cleaned = normalizeText(text).replace(TRANSFER_LEADING_VERB_RE, '')
  for (const dateRe of TRANSFER_DATE_PATTERNS) {
    cleaned = cleaned.replace(dateRe, ' ')
  }

  let amountStripped = false
  cleaned = cleaned.replace(TRANSFER_AMOUNT_RE, (match) => {
    const trimmed = match.trim()
    const digitsOnly = trimmed.replace(/^de\s+/, '')
    if (amountStripped && knownLast4.has(digitsOnly)) {
      return match
    }
    amountStripped = true
    return ' '
  })

  // Strip determiners and "(cuenta|tarjeta) de" wrappers after directional prepositions
  // before splitting clauses so "a mi cuenta de ahorro" becomes "a ahorro", not "a [cuenta] de [ahorro]".
  cleaned = cleaned
    .replace(/\bdel\b/g, 'de el')
    .replace(/\bal\b/g, 'a el')
    .replace(TRANSFER_PREP_WRAPPER_RE, '$1')
    .replace(/\s+/g, ' ')
    .trim()

  let fromRaw: string | null = null
  let toRaw: string | null = null
  let unparsedRemainder = false

  const fromPrepCount = (cleaned.match(/\b(?:de|desde)\b/g) ?? []).length
  const toPrepCount = (cleaned.match(/\b(?:a|hacia|para)\b/g) ?? []).length

  if (cleaned !== '') {
    if (fromPrepCount > 1 || toPrepCount > 1) {
      // Ambiguous clause boundaries (extra "de"/"a" inside text) — never guess or invert.
      unparsedRemainder = true
    } else {
      const fromThenTo = cleaned.match(/^(?:de|desde)\s+(.+?)\s+(?:a|hacia|para)\s+(.+)$/)
      const toThenFrom = cleaned.match(/^(?:a|hacia|para)\s+(.+?)\s+(?:de|desde)\s+(.+)$/)
      const fromOnly = cleaned.match(/^(?:de|desde)\s+(.+)$/)
      const toOnly = cleaned.match(/^(?:a|hacia|para)\s+(.+)$/)

      if (fromThenTo) {
        fromRaw = fromThenTo[1]
        toRaw = fromThenTo[2]
      } else if (toThenFrom) {
        toRaw = toThenFrom[1]
        fromRaw = toThenFrom[2]
      } else if (fromOnly) {
        fromRaw = fromOnly[1]
      } else if (toOnly) {
        toRaw = toOnly[1]
      } else {
        unparsedRemainder = true
      }
    }
  }

  let fromAccountId = fromRaw ? (matchUniqueTransferAccount(fromRaw, accounts)?.id ?? null) : null
  let toAccountId = toRaw ? (matchUniqueTransferAccount(toRaw, accounts)?.id ?? null) : null
  let ambiguousFrom = unparsedRemainder || Boolean(fromRaw && !fromAccountId)
  let ambiguousTo = unparsedRemainder || Boolean(toRaw && !toAccountId)

  if (fromAccountId && toAccountId && fromAccountId === toAccountId) {
    fromAccountId = null
    toAccountId = null
    ambiguousFrom = true
    ambiguousTo = true
  }

  return {
    amountCents,
    date,
    fromAccountId,
    toAccountId,
    ambiguous: {
      amount: base.ambiguous.amount,
      date: base.ambiguous.date,
      fromAccount: ambiguousFrom,
      toAccount: ambiguousTo,
    },
  }
}

const SLOW_SUBMIT_ESCAPE_MS = 4_000

export function CaptureSheet({
  open,
  initialType,
  defaultDate,
  initialText,
  accounts,
  categories,
  rules,
  transactions,
  submitting,
  submitError,
  submitErrorKind = null,
  onRefreshTransactions,
  onClose,
  onSubmit,
}: CaptureSheetProps) {
  const id = useId()
  const titleId = `${id}-title`
  const dialogRef = useRef<HTMLDivElement>(null)
  const lastSubmittedAttemptRef = useRef<Omit<
    UncertainCaptureAttempt,
    'inFlightCount' | 'hadNetworkError' | 'status'
  > | null>(null)
  const trackedUncertainKeyRef = useRef<string | null>(null)
  const submitLockRef = useRef(false)
  const prevSubmittingRef = useRef(submitting)
  const prevSubmitErrorRef = useRef(submitError)
  const todayIso = useMemo(() => today(), [])

  const uncertainAttempt = useQuickActionStore((s) => s.uncertainAttempt)
  const storeConfirmIdenticalFp = useQuickActionStore((s) => s.confirmIdenticalFingerprint)
  const preferredDefaultAccountId = usePreferences((s) => s.defaultAccountId)

  const activeAccounts = useMemo(() => accounts.filter((a) => a.isActive), [accounts])
  const selectableAccounts = activeAccounts.length > 0 ? activeAccounts : accounts
  const defaultAccountId = useMemo(
    () =>
      resolveDefaultAccountId(accounts, preferredDefaultAccountId) ??
      selectableAccounts[0]?.id ??
      '',
    [accounts, preferredDefaultAccountId, selectableAccounts],
  )
  const creditAccounts = useMemo(
    () => selectableAccounts.filter((a) => a.type === 'credit'),
    [selectableAccounts],
  )
  const trackedCreditAccounts = useMemo(
    () => creditAccounts.filter((a) => a.balanceTrackingEnabled),
    [creditAccounts],
  )

  const [type, setType] = useState<TransactionType>(initialType)
  const [freeText, setFreeText] = useState(initialText ?? '')
  const [manual, setManual] = useState<ManualOverrides>({})
  const [prefill, setPrefill] = useState<PrefillValues | null>(null)
  const [showDatePicker, setShowDatePicker] = useState(
    () =>
      Boolean(defaultDate) ||
      Boolean(
        initialType === 'transfer' &&
        initialText?.trim() &&
        parseCaptureText(initialText, { accounts: [], categories: [], referenceDate: todayIso })
          .ambiguous.date,
      ),
  )
  const [showDetails, setShowDetails] = useState(false)
  const [showMsiPanel, setShowMsiPanel] = useState(false)
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [uncertainEditWarning, setUncertainEditWarning] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null)
  const [confirmIdenticalFingerprint, setConfirmIdenticalFingerprint] = useState<string | null>(
    null,
  )
  const [showIdenticalConfirmPrompt, setShowIdenticalConfirmPrompt] = useState(false)
  const [slowSubmitEscapable, setSlowSubmitEscapable] = useState(false)

  const kindCategories = useMemo(
    () =>
      categories
        .filter((c) => c.kind === (type === 'income' ? 'income' : 'expense'))
        .sort((a, b) => a.order - b.order),
    [categories, type],
  )
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories])
  const activeAccountIdSet = useMemo(
    () => new Set(selectableAccounts.map((a) => a.id)),
    [selectableAccounts],
  )
  const frequentExpenses = useMemo(
    () => deriveFrequentExpenses(transactions, activeAccountIdSet),
    [transactions, activeAccountIdSet],
  )

  const parsed = useMemo(
    () =>
      type === 'transfer' || !freeText.trim()
        ? null
        : parseCaptureText(freeText, {
            accounts: selectableAccounts,
            categories,
            rules,
            transactions,
            kind: type === 'income' ? 'income' : 'expense',
            referenceDate: todayIso,
          }),
    [type, freeText, selectableAccounts, categories, rules, transactions, todayIso],
  )

  const parsedTransfer = useMemo(
    () =>
      type === 'transfer' && initialType === 'transfer' && initialText?.trim()
        ? parseTransferInitialText(initialText, selectableAccounts, todayIso)
        : null,
    [type, initialType, initialText, selectableAccounts, todayIso],
  )

  // Layered resolution: Effective = manual > parser > prefill > default
  const effectiveRawAmount =
    manual.rawAmount !== undefined
      ? manual.rawAmount
      : parsed?.amountCents !== null && parsed?.amountCents !== undefined
        ? centsToRawKeypad(parsed.amountCents)
        : parsedTransfer?.amountCents !== null && parsedTransfer?.amountCents !== undefined
          ? centsToRawKeypad(parsedTransfer.amountCents)
          : (prefill?.rawAmount ?? '')

  const effectiveDate =
    manual.date !== undefined
      ? manual.date
      : parsed?.dateMatched && parsed.date
        ? parsed.date
        : parsedTransfer?.date
          ? parsedTransfer.date
          : (defaultDate ?? todayIso)

  // Never drop parsed MSI silently when creditAccounts is empty; require explicit "Sin MSI" opt-out
  const effectiveMsiEnabled =
    type !== 'expense'
      ? false
      : manual.msiEnabled !== undefined
        ? manual.msiEnabled
        : parsed?.msiMonths !== null && parsed?.msiMonths !== undefined

  const effectiveMsiInput =
    manual.msiInput !== undefined
      ? manual.msiInput
      : parsed?.msiMonths !== null && parsed?.msiMonths !== undefined
        ? String(parsed.msiMonths)
        : '12'

  // Ambiguous fields that have NOT been manually resolved yet
  const activeAmbiguous = {
    amount: Boolean(
      (parsed?.ambiguous.amount || parsedTransfer?.ambiguous.amount) &&
      manual.rawAmount === undefined,
    ),
    account: Boolean(
      (parsed?.ambiguous.account || parsedTransfer?.ambiguous.fromAccount) &&
      manual.accountId === undefined,
    ),
    transferTo: Boolean(
      parsedTransfer?.ambiguous.toAccount && manual.transferToAccountId === undefined,
    ),
    date: Boolean(
      (parsed?.ambiguous.date || parsedTransfer?.ambiguous.date) && manual.date === undefined,
    ),
    msi: Boolean(
      parsed?.ambiguous.msi && manual.msiEnabled === undefined && manual.msiInput === undefined,
    ),
    category: Boolean(parsed?.ambiguous.category && manual.categoryId === undefined),
  }

  // V1: With MSI enabled, only credit cards with automatic balance tracking are eligible;
  // never preselect or offer a debit account when MSI is active.
  const eligibleAccounts =
    type !== 'transfer' && effectiveMsiEnabled ? trackedCreditAccounts : selectableAccounts

  // P3r5 B1: With MSI, never swap a user-chosen ineligible account to another card, and only
  // auto-select when there is a single eligible card AND the user did not pick another account.
  // For text-prefilled transfers, NEVER guess origin or destination from defaults: only prefill
  // accounts unambiguously named with 'de X' / 'a Y', otherwise leave empty for explicit choice.
  const nonMsiCandidateAccountId =
    manual.accountId !== undefined
      ? manual.accountId
      : (parsed?.accountId ?? prefill?.accountId ?? defaultAccountId)

  const effectiveAccountId =
    type === 'transfer'
      ? manual.accountId !== undefined
        ? manual.accountId
        : parsedTransfer !== null
          ? parsedTransfer.fromAccountId &&
            selectableAccounts.some((a) => a.id === parsedTransfer.fromAccountId)
            ? parsedTransfer.fromAccountId
            : ''
          : defaultAccountId
      : !effectiveMsiEnabled
        ? selectableAccounts.some((a) => a.id === nonMsiCandidateAccountId)
          ? nonMsiCandidateAccountId
          : defaultAccountId
        : manual.accountId !== undefined
          ? eligibleAccounts.some((a) => a.id === manual.accountId)
            ? manual.accountId
            : ''
          : !activeAmbiguous.account &&
              parsed?.accountId &&
              eligibleAccounts.some((a) => a.id === parsed.accountId)
            ? parsed.accountId
            : !activeAmbiguous.account && eligibleAccounts.length === 1
              ? eligibleAccounts[0].id
              : ''

  // B5: Never silently substitute transfer destination if user chose the same account as origin
  const defaultTransferToId = selectableAccounts.find((a) => a.id !== effectiveAccountId)?.id ?? ''
  const effectiveTransferToId =
    manual.transferToAccountId !== undefined
      ? manual.transferToAccountId
      : parsedTransfer !== null
        ? parsedTransfer.toAccountId &&
          selectableAccounts.some((a) => a.id === parsedTransfer.toAccountId)
          ? parsedTransfer.toAccountId
          : ''
        : defaultTransferToId

  const rawCategoryId =
    manual.categoryId !== undefined
      ? manual.categoryId
      : (parsed?.categoryId ?? prefill?.categoryId ?? null)
  const effectiveCategoryId =
    type === 'transfer'
      ? null
      : rawCategoryId && kindCategories.some((c) => c.id === rawCategoryId)
        ? rawCategoryId
        : null

  const effectiveDescription =
    manual.description !== undefined
      ? manual.description
      : parsed?.description
        ? parsed.description
        : (prefill?.description ?? '')

  const effectiveMerchant =
    manual.merchant !== undefined ? manual.merchant : (prefill?.merchant ?? '')

  const selectedAccount = selectableAccounts.find((a) => a.id === effectiveAccountId)
  const transferTargetAccount = selectableAccounts.find((a) => a.id === effectiveTransferToId)
  const amountCents = toCents(effectiveRawAmount)

  const ambiguousFieldNames = [
    activeAmbiguous.amount ? 'monto' : null,
    activeAmbiguous.date ? 'fecha' : null,
    activeAmbiguous.account ? (type === 'transfer' ? 'cuenta origen' : 'cuenta') : null,
    activeAmbiguous.transferTo ? 'cuenta destino' : null,
    activeAmbiguous.msi ? 'MSI' : null,
    activeAmbiguous.category ? 'categoría' : null,
  ].filter((name): name is string => name !== null)

  const parserNeedsAttention = Boolean(
    (parsed &&
      freeText.trim().length > 0 &&
      (ambiguousFieldNames.length > 0 || (parsed.amountCents === null && amountCents === 0))) ||
    (parsedTransfer &&
      (ambiguousFieldNames.length > 0 ||
        (parsedTransfer.amountCents === null && amountCents === 0))),
  )

  // Sync prop-driven uncertain failure (for isolated CaptureSheet tests without QuickActionModal)
  useEffect(() => {
    if (
      submitErrorKind === 'uncertain' &&
      lastSubmittedAttemptRef.current &&
      !useQuickActionStore.getState().uncertainAttempt
    ) {
      useQuickActionStore.getState().recordUncertainAttempt(lastSubmittedAttemptRef.current)
    }
  }, [submitErrorKind])

  // B1: When a slow background request settles while the sheet is open, clear stale warning immediately
  useEffect(() => {
    if (uncertainAttempt) {
      trackedUncertainKeyRef.current = uncertainAttempt.idempotencyKey
      return
    }
    const prevKey = trackedUncertainKeyRef.current
    if (!prevKey) return
    trackedUncertainKeyRef.current = null
    setUncertainEditWarning(false)
    const settled = useQuickActionStore.getState().attempts[prevKey]
    if (settled?.status === 'saved') {
      setConfirmIdenticalFingerprint(settled.fingerprint)
      setShowIdenticalConfirmPrompt(false)
      setRefreshNotice(
        `El movimiento anterior (${formatMoney(settled.payload.amount)} en ${settled.toastLabel}) ya se guardó. Ya puedes continuar.`,
      )
    } else if (settled?.status === 'rejected') {
      setConfirmIdenticalFingerprint(null)
      setShowIdenticalConfirmPrompt(false)
      setRefreshNotice(
        `El movimiento anterior (${formatMoney(settled.payload.amount)} en ${settled.toastLabel}) fue rechazado y no se guardó. Ya puedes continuar.`,
      )
    }
  }, [uncertainAttempt])

  const hasUncertainFailure = uncertainAttempt !== null

  // Body scroll lock
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  // B6: Focus the dialog container on open (NOT "Cerrar", NOT free-text input)
  useEffect(() => {
    if (!open) return
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [open])

  // Release submit lock only when mutation finishes or an immediate error arrives while idle
  useEffect(() => {
    if (prevSubmittingRef.current && !submitting) {
      submitLockRef.current = false
    }
    if (submitError !== prevSubmitErrorRef.current && submitError !== null && !submitting) {
      submitLockRef.current = false
    }
    prevSubmittingRef.current = submitting
    prevSubmitErrorRef.current = submitError
  }, [submitting, submitError])

  // B5: Allow closing if a network request hangs beyond SLOW_SUBMIT_ESCAPE_MS
  useEffect(() => {
    if (!submitting) {
      setSlowSubmitEscapable(false)
      return
    }
    const timer = setTimeout(() => {
      setSlowSubmitEscapable(true)
    }, SLOW_SUBMIT_ESCAPE_MS)
    return () => clearTimeout(timer)
  }, [submitting])

  const releaseSubmitLockIfIdle = () => {
    if (!submitting) {
      submitLockRef.current = false
    }
  }

  const canClose = !submitting || slowSubmitEscapable

  const safeClose = () => {
    if (!canClose) return
    onClose()
  }

  const handleKeypadPress = (key: string) => {
    if (submitting) return
    releaseSubmitLockIfIdle()
    setUncertainEditWarning(false)
    setRefreshNotice(null)
    setErrors((prev) => ({ ...prev, amount: undefined }))
    setManual((prev) => {
      const current = prev.rawAmount ?? effectiveRawAmount
      let next = current
      if (key === 'del') {
        next = current.slice(0, -1)
        if (next === '' && (parsed?.amountCents === null || parsed?.amountCents === undefined)) {
          return { ...prev, rawAmount: undefined }
        }
      } else if (key === '.') {
        if (!current.includes('.')) next = (current || '0') + '.'
      } else if (current.includes('.')) {
        const [, decimals = ''] = current.split('.')
        if (decimals.length < 2) next = current + key
      } else if (current.length < 8) {
        next = current === '0' ? key : current + key
      }
      return { ...prev, rawAmount: next }
    })
  }

  const handleTypeChange = (nextType: TransactionType) => {
    if (submitting) return
    releaseSubmitLockIfIdle()
    setType(nextType)
    setErrors({})
    setUncertainEditWarning(false)
    setRefreshNotice(null)
    if (nextType === 'transfer') {
      // B1: Switching to Mover clears free-text and prefill so nothing leaks from previous text
      setFreeText('')
      setPrefill(null)
      setShowMsiPanel(false)
      setManual((prev) => ({
        date: prev.date,
        accountId: prev.accountId,
        transferToAccountId: prev.transferToAccountId,
        rawAmount: prev.rawAmount,
        description: prev.description,
        merchant: prev.merchant,
      }))
    } else {
      setManual((prev) => {
        const nextManual: ManualOverrides = { ...prev }
        if (nextType !== 'expense') {
          nextManual.msiEnabled = undefined
          nextManual.msiInput = undefined
        }
        if (nextManual.categoryId) {
          const currentCat = categoryMap.get(nextManual.categoryId)
          if (currentCat && currentCat.kind !== nextType) {
            nextManual.categoryId = undefined
          }
        }
        return nextManual
      })
      if (nextType !== 'expense') setShowMsiPanel(false)
    }
  }

  const handleFreeTextChange = (nextText: string) => {
    if (submitting) return
    releaseSubmitLockIfIdle()
    const hadText = freeText.trim().length > 0
    const clearedAllText = hadText && nextText.trim().length === 0
    setFreeText(nextText)
    // B3: Typing free text clears frequent prefill so hidden description/merchant never leak
    setPrefill(null)
    if (clearedAllText) {
      // M5: Emptying free text drops amount/category/MSI edits tied to the previous phrase
      setManual((prev) => ({
        date: prev.date,
        accountId: prev.accountId,
        transferToAccountId: prev.transferToAccountId,
      }))
    } else if (manual.rawAmount === '') {
      // M6: Never let an empty deleted keypad string block newly typed text amounts
      setManual((prev) => ({ ...prev, rawAmount: undefined }))
    }
    setErrors({})
    setUncertainEditWarning(false)
    setRefreshNotice(null)
  }

  const handleOpenInAssistant = () => {
    if (submitting) return
    const draftText = freeText.trim()
    onClose()
    useAgentStore.getState().openWithDraft(draftText)
  }

  const handleRefreshAfterUncertain = async () => {
    if (refreshing) return
    const currentUncertain = useQuickActionStore.getState().uncertainAttempt
    const targetKeyHint =
      currentUncertain?.idempotencyKey ?? trackedUncertainKeyRef.current ?? undefined
    const targetFp = currentUncertain?.fingerprint ?? null
    setRefreshing(true)
    setRefreshError(null)
    setRefreshNotice(null)
    try {
      const outcome = await onRefreshTransactions?.(targetKeyHint)
      releaseSubmitLockIfIdle()
      if (outcome && typeof outcome === 'object' && 'matchStatus' in outcome) {
        if (outcome.matchStatus === 'still_in_flight') {
          setRefreshNotice(
            'El intento anterior sigue en curso y no aparece todavía. Espera un momento y vuelve a actualizar.',
          )
          return
        }
        trackedUncertainKeyRef.current = null
        lastSubmittedAttemptRef.current = null
        setUncertainEditWarning(false)
        const resolvedFp = outcome.targetFingerprint ?? targetFp
        if (outcome.matchStatus === 'matched') {
          setConfirmIdenticalFingerprint(resolvedFp)
          setShowIdenticalConfirmPrompt(false)
          setRefreshNotice(
            `El movimiento anterior${outcome.summaryLabel ? ` (${outcome.summaryLabel})` : ''} ya se había guardado. Revisa antes de guardar otro.`,
          )
        } else if (outcome.matchStatus === 'unknown') {
          setConfirmIdenticalFingerprint(resolvedFp)
          setShowIdenticalConfirmPrompt(false)
          setRefreshNotice(
            'Movimientos actualizados: hay un movimiento igual, pero no pudimos confirmar si era previo. Revisa antes de guardar otro.',
          )
        } else if (outcome.matchStatus === 'resolved_rejected') {
          setConfirmIdenticalFingerprint(null)
          setShowIdenticalConfirmPrompt(false)
          setRefreshNotice('El intento anterior fue rechazado y no se guardó. Ya puedes continuar.')
        } else if (outcome.matchStatus === 'no_attempt') {
          setConfirmIdenticalFingerprint(null)
          setShowIdenticalConfirmPrompt(false)
          setRefreshNotice('Movimientos actualizados.')
        } else {
          setConfirmIdenticalFingerprint(null)
          setShowIdenticalConfirmPrompt(false)
          setRefreshNotice(
            'Movimientos actualizados: el intento anterior no se guardó. Ya puedes continuar.',
          )
        }
      } else {
        useQuickActionStore.getState().clearUncertainAttempt()
        trackedUncertainKeyRef.current = null
        lastSubmittedAttemptRef.current = null
        setUncertainEditWarning(false)
      }
    } catch {
      setRefreshError(
        'No se pudieron actualizar los movimientos. Revisa tu conexión e intenta de nuevo.',
      )
    } finally {
      setRefreshing(false)
    }
  }

  const handleSave = (override?: {
    type?: TransactionType
    amountCents?: Cents
    date?: string
    accountId?: string
    categoryId?: string | null
    description?: string
    merchant?: string
    skipMsi?: boolean
    forceDuplicateConfirmed?: boolean
  }) => {
    if (submitting || submitLockRef.current || refreshing) return
    const targetType = override?.type ?? type
    const isTransfer = targetType === 'transfer'
    const isMsi = !override?.skipMsi && targetType === 'expense' && effectiveMsiEnabled
    const installmentCount = isMsi ? Number(effectiveMsiInput) : undefined
    const targetAmount = override?.amountCents ?? amountCents
    const targetDate = override?.date ?? effectiveDate
    const targetAccountId = override?.accountId ?? effectiveAccountId
    const hasCategoryOverride = Boolean(override && 'categoryId' in override)
    const targetCategoryId = hasCategoryOverride
      ? (override?.categoryId ?? null)
      : effectiveCategoryId
    const targetDescription = override?.description ?? effectiveDescription
    const targetMerchant = override?.merchant ?? effectiveMerchant
    const targetAccount = selectableAccounts.find((a) => a.id === targetAccountId)
    const selectedCategory = targetCategoryId ? categoryMap.get(targetCategoryId) : undefined

    const resolvedDescription =
      targetDescription.trim() ||
      (isTransfer && targetAccount && transferTargetAccount
        ? `${targetAccount.name} a ${transferTargetAccount.name}`
        : (selectedCategory?.name ?? ''))

    const nextErrors: ValidationErrors = {}
    if (override?.amountCents === undefined && activeAmbiguous.amount) {
      nextErrors.amount = 'El monto del texto es ambiguo. Captúralo en el teclado numérico.'
    } else if (targetAmount <= 0 || targetAmount > MAX_CAPTURE_AMOUNT_CENTS) {
      nextErrors.amount = 'Ingresa un monto mayor a cero.'
    }

    if (override?.date === undefined && activeAmbiguous.date) {
      nextErrors.date = 'No se entendió la fecha del texto. Elige la fecha exacta antes de guardar.'
      setShowDatePicker(true)
    } else if (!targetDate) {
      nextErrors.date = 'Selecciona una fecha.'
      setShowDatePicker(true)
    }

    if (override?.accountId === undefined && activeAmbiguous.account) {
      nextErrors.accountId = isTransfer
        ? 'Confirma la cuenta de origen antes de guardar.'
        : 'Confirma la cuenta antes de guardar.'
    } else if (!targetAccountId && !isMsi) {
      nextErrors.accountId = isTransfer
        ? 'Selecciona una cuenta de origen.'
        : 'Selecciona una cuenta.'
    }

    if (!override?.skipMsi && activeAmbiguous.msi) {
      nextErrors.installmentCount =
        'El plazo de MSI del texto es ambiguo. Elige un plazo o "Sin MSI".'
      setShowMsiPanel(true)
    }

    if (!hasCategoryOverride && activeAmbiguous.category) {
      nextErrors.categoryId = 'Hay varias categorías posibles en el texto. Elige una.'
    }

    if (!isTransfer && !resolvedDescription && !nextErrors.categoryId) {
      nextErrors.description = 'Ingresa una descripción o elige una categoría.'
      setShowDetails(true)
    }

    if (isMsi && !nextErrors.installmentCount) {
      if (
        !targetAccount ||
        targetAccount.type !== 'credit' ||
        !targetAccount.balanceTrackingEnabled
      ) {
        nextErrors.accountId =
          'Selecciona una tarjeta de crédito con saldo automático activo para registrar MSI, o elige "Sin MSI".'
        setShowMsiPanel(true)
      }
      if (
        !Number.isInteger(installmentCount) ||
        installmentCount === undefined ||
        installmentCount < 2 ||
        installmentCount > 60
      ) {
        nextErrors.installmentCount = 'Elige entre 2 y 60 meses.'
        setShowMsiPanel(true)
      }
    }

    if (isTransfer) {
      if (activeAmbiguous.transferTo) {
        nextErrors.transferToAccountId = 'Confirma la cuenta de destino antes de guardar.'
      } else if (!effectiveTransferToId) {
        nextErrors.transferToAccountId = 'Selecciona una cuenta de destino.'
      } else if (effectiveTransferToId === targetAccountId) {
        nextErrors.transferToAccountId = 'La cuenta de destino debe ser distinta.'
      }
    }

    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return

    const normalizedPayload: CaptureNormalizedPayload = {
      type: targetType,
      amount: targetAmount,
      date: targetDate,
      description: resolvedDescription,
      accountId: targetAccountId,
      categoryId: isTransfer ? null : targetCategoryId,
      merchant: targetMerchant.trim() || undefined,
      transferToAccountId: isTransfer ? effectiveTransferToId : null,
      ...(isMsi ? { msiInstallmentCount: installmentCount } : {}),
    }

    const fingerprint = buildPayloadFingerprint(normalizedPayload)
    const pendingUncertain = useQuickActionStore.getState().uncertainAttempt

    // B1/B4: If a prior submit is still uncertain (persisted outside the sheet) and payload changed,
    // warn and require a confirmed transaction refresh before creating a distinct record.
    if (pendingUncertain && fingerprint !== pendingUncertain.fingerprint) {
      setUncertainEditWarning(true)
      return
    }

    // M4: After confirming a matching record already exists, require explicit confirmation before creating a second identical one
    const activeConfirmFp = confirmIdenticalFingerprint ?? storeConfirmIdenticalFp
    if (
      !override?.forceDuplicateConfirmed &&
      activeConfirmFp !== null &&
      fingerprint === activeConfirmFp
    ) {
      setShowIdenticalConfirmPrompt(true)
      return
    }

    setConfirmIdenticalFingerprint(null)
    useQuickActionStore.getState().clearConfirmIdenticalFingerprint()
    setShowIdenticalConfirmPrompt(false)

    const idempotencyKey = useQuickActionStore.getState().getOrCreateIdempotencyKey(fingerprint)

    const toastLabel = isTransfer
      ? (transferTargetAccount?.name ?? 'tu cuenta')
      : (selectedCategory?.name ?? resolvedDescription)

    lastSubmittedAttemptRef.current = {
      fingerprint,
      idempotencyKey,
      payload: normalizedPayload,
      toastLabel,
      priorMatchCount: 0,
    }
    setUncertainEditWarning(false)
    setRefreshError(null)
    setRefreshNotice(null)

    // M10 & P3r3 B1: Lock stays held until mutation settles, unless onSubmit returns false (did not start)
    submitLockRef.current = true

    const started = onSubmit({
      ...normalizedPayload,
      idempotencyKey,
      toastLabel,
    })
    if (started === false) {
      submitLockRef.current = false
    }
  }

  const handleFrequentTap = (item: FrequentExpense) => {
    if (submitting || submitLockRef.current || refreshing) return
    // B2: Respect manually chosen date and account (manual > prefill)
    const targetAccountId = manual.accountId ?? item.accountId
    const targetDate = manual.date ?? effectiveDate
    setType('expense')
    setFreeText('')
    setManual((prev) => ({
      date: prev.date,
      accountId: prev.accountId,
    }))
    setPrefill({
      rawAmount: centsToRawKeypad(item.amount),
      accountId: item.accountId,
      categoryId: item.categoryId,
      description: item.description,
      merchant: item.merchant ?? '',
    })
    setShowMsiPanel(false)
    setUncertainEditWarning(false)
    setRefreshNotice(null)
    handleSave({
      type: 'expense',
      amountCents: item.amount,
      date: targetDate,
      accountId: targetAccountId,
      categoryId: item.categoryId,
      description: item.description,
      merchant: item.merchant ?? '',
      skipMsi: true,
    })
  }

  const handleCategoryTap = (cat: Category) => {
    if (submitting || submitLockRef.current || refreshing) return
    // M4: Tapping a category immediately resolves category ambiguity
    const remainingAmbiguities = ambiguousFieldNames.filter((name) => name !== 'categoría')

    if (effectiveMsiEnabled || remainingAmbiguities.length > 0 || amountCents <= 0) {
      releaseSubmitLockIfIdle()
      const nextCategoryId =
        remainingAmbiguities.length > 0 ? cat.id : effectiveCategoryId === cat.id ? null : cat.id
      setManual((prev) => ({
        ...prev,
        categoryId: nextCategoryId,
      }))
      setErrors((prev) => ({
        ...prev,
        description: undefined,
        categoryId: undefined,
      }))
      setUncertainEditWarning(false)
      setRefreshNotice(null)
      if (remainingAmbiguities.length > 0) {
        // Show exact validation feedback ONLY for remaining unresolved ambiguous fields
        handleSave({ categoryId: cat.id })
      }
      return
    }

    // One-tap save on category for non-MSI expense/income with valid amount and no remaining ambiguity
    setManual((prev) => ({ ...prev, categoryId: cat.id }))
    setErrors((prev) => ({ ...prev, description: undefined, categoryId: undefined }))
    setUncertainEditWarning(false)
    setRefreshNotice(null)
    handleSave({ categoryId: cat.id })
  }

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      safeClose()
      return
    }

    if (event.key === 'Tab') {
      const focusable = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      )
      const first = focusable[0]
      const last = focusable.at(-1)
      if (!first || !last) return
      const active = document.activeElement
      if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) {
        event.preventDefault()
        first.focus()
      }
      return
    }

    const target = event.target as HTMLElement | null
    const isButton = target instanceof HTMLButtonElement
    const isEditable =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement

    // B6: Enter saves unless user explicitly focused a button (let button activate normally)
    if (event.key === 'Enter' && !isButton) {
      event.preventDefault()
      handleSave()
      return
    }

    if (isEditable || event.ctrlKey || event.metaKey || event.altKey) return

    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault()
      handleKeypadPress(event.key)
    } else if (event.key === '.' || event.key === ',') {
      event.preventDefault()
      handleKeypadPress('.')
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      handleKeypadPress('del')
    }
  }

  if (!open) return null

  const titleByType: Record<TransactionType, string> = {
    expense: 'Agregar movimiento',
    income: 'Agregar ingreso',
    transfer: 'Nueva transferencia',
  }

  // B7: Show frequent expenses OR category grid, never both stacked together
  const showFrequentList =
    type === 'expense' &&
    amountCents === 0 &&
    !freeText.trim() &&
    frequentExpenses.length > 0 &&
    !effectiveCategoryId

  // B3 & M2: Show MSI pill & escape panel whenever credit accounts exist OR text contains MSI / MSI ambiguity
  const canShowMsiControls =
    type === 'expense' &&
    (creditAccounts.length > 0 ||
      effectiveMsiEnabled ||
      activeAmbiguous.msi ||
      Boolean(errors.installmentCount))

  const isMsiPanelOpen =
    canShowMsiControls &&
    (showMsiPanel ||
      activeAmbiguous.msi ||
      Boolean(errors.installmentCount) ||
      (effectiveMsiEnabled && trackedCreditAccounts.length === 0))

  const amountErrorId = errors.amount ? `${id}-amount-error` : undefined
  const dateErrorId = errors.date ? `${id}-date-error` : undefined
  const accountErrorId = errors.accountId ? `${id}-account-error` : undefined
  const transferErrorId = errors.transferToAccountId ? `${id}-transfer-error` : undefined
  const descriptionErrorId = errors.description ? `${id}-description-error` : undefined
  const msiErrorId = errors.installmentCount ? `${id}-msi-error` : undefined
  const categoryErrorId = errors.categoryId ? `${id}-category-error` : undefined

  const datePillText =
    activeAmbiguous.date && type === 'transfer'
      ? 'Elige fecha'
      : effectiveMsiEnabled
        ? `1a: ${formatShortDatePill(effectiveDate, todayIso)}`
        : formatShortDatePill(effectiveDate, todayIso)

  const needsMsiAccountPick = type === 'expense' && effectiveMsiEnabled && effectiveAccountId === ''

  const showAccountConfirmation =
    (activeAmbiguous.account || needsMsiAccountPick || Boolean(errors.accountId)) &&
    type !== 'transfer' &&
    (eligibleAccounts.length > 0 || Boolean(errors.accountId))

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div
        className="absolute inset-0 bg-black/50 transition-opacity duration-200 motion-reduce:transition-none"
        onClick={safeClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        className="budg-anim-sheet relative z-10 flex max-h-[98dvh] w-full flex-col overflow-hidden rounded-t-[28px] bg-[var(--surf)] px-3 pt-2 pb-[calc(0.375rem+env(safe-area-inset-bottom))] text-[var(--fg)] shadow-[0_16px_48px_var(--sh)] outline-none sm:max-h-[90dvh] sm:max-w-[440px] sm:rounded-[28px] sm:p-5"
      >
        <h2 id={titleId} className="sr-only">
          {titleByType[type]}
        </h2>

        {/* Fixed Top Section: Mode Switcher + Close + Free Text + Hero + Non-clipping Context Pills */}
        <div className="shrink-0">
          <div className="flex items-center justify-between gap-2">
            <SegmentedPill
              options={KIND_OPTIONS}
              value={type}
              onChange={handleTypeChange}
              ariaLabel="Tipo de movimiento"
              mode="group"
              tone="inverted"
              className="max-w-[280px] flex-1"
            />
            <button
              type="button"
              onClick={safeClose}
              disabled={!canClose}
              aria-label="Cerrar"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] text-[var(--fg)] transition-transform active:scale-95 disabled:opacity-40 motion-reduce:transition-none"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {type !== 'transfer' && (
            <div className="mt-1">
              <div className="flex min-h-[44px] items-center rounded-full bg-[var(--bg)] pl-3.5 pr-1 focus-within:ring-2 focus-within:ring-[var(--fg)]">
                <input
                  type="text"
                  value={freeText}
                  disabled={submitting}
                  onChange={(e) => handleFreeTextChange(e.target.value)}
                  aria-label="Escribe tu movimiento"
                  placeholder={
                    type === 'income'
                      ? 'Escríbelo: 16.5 mil nómina hoy'
                      : 'Escríbelo: 250 tacos ayer'
                  }
                  className="min-h-[44px] min-w-0 flex-1 bg-transparent text-[15px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:outline-none disabled:opacity-50"
                />
                {freeText && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleFreeTextChange('')}
                    aria-label="Borrar texto"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--mut)] hover:text-[var(--fg)] disabled:opacity-40"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Hero Amount Display */}
          <div
            aria-live="polite"
            className="flex min-h-[40px] flex-col items-center justify-center py-0 text-center sm:min-h-[48px] sm:py-0.5"
          >
            {effectiveMsiEnabled && (
              <span className="text-[10px] leading-tight font-semibold uppercase tracking-wider text-[var(--ciri)] sm:text-[11px]">
                Monto total ({effectiveMsiInput} MSI)
              </span>
            )}
            <span
              className={cn(
                'font-semibold leading-none tracking-[-0.045em] tabular-nums',
                formatKeypadDisplay(effectiveRawAmount).length > 8
                  ? 'text-[28px] sm:text-[38px]'
                  : 'text-[34px] sm:text-[46px]',
                !effectiveRawAmount
                  ? 'text-[var(--mut)]'
                  : type === 'income'
                    ? 'text-[var(--pos)]'
                    : 'text-[var(--fg)]',
              )}
            >
              {formatKeypadDisplay(effectiveRawAmount)}
            </span>
            {errors.amount && (
              <p
                id={amountErrorId}
                role="alert"
                className="mt-0.5 text-xs font-medium text-[var(--neg)]"
              >
                {errors.amount}
              </p>
            )}
          </div>

          {/* V2: Flex-wrap centered context pills so no pill ever overflows off the left edge */}
          <div className="mt-0.5 flex flex-wrap items-center justify-center gap-1">
            {type !== 'transfer' && (
              <div
                className={cn(
                  'relative inline-flex min-h-[44px] shrink-0 items-center rounded-full focus-within:ring-2 focus-within:ring-[var(--fg)]',
                  activeAmbiguous.account || errors.accountId
                    ? 'bg-[var(--ros)] text-[var(--rosi)]'
                    : 'bg-[var(--ctrl)] text-[var(--fg)]',
                )}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 h-3 w-3.5 rounded-[3px] ring-1 ring-[var(--line)]"
                  style={{
                    backgroundColor:
                      selectedAccount?.type === 'credit' || effectiveMsiEnabled
                        ? 'var(--navy)'
                        : 'var(--ink0)',
                  }}
                />
                <select
                  aria-label="Cuenta"
                  aria-invalid={Boolean(errors.accountId)}
                  aria-describedby={accountErrorId}
                  disabled={submitting}
                  value={effectiveAccountId}
                  onChange={(e) => {
                    if (!e.target.value) return
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, accountId: e.target.value }))
                    setErrors((prev) => ({ ...prev, accountId: undefined }))
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  className="min-h-[44px] max-w-[118px] cursor-pointer appearance-none rounded-full bg-transparent pl-7 pr-6 text-[12px] font-semibold text-current focus-visible:outline-none disabled:opacity-50 sm:max-w-[170px] sm:text-[13px]"
                >
                  {effectiveAccountId === '' && (
                    <option value="">
                      {eligibleAccounts.length > 0 ? 'Elige tarjeta' : 'Sin tarjeta'}
                    </option>
                  )}
                  {eligibleAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-2 h-3.5 w-3.5 opacity-75"
                  aria-hidden="true"
                />
              </div>
            )}

            <button
              type="button"
              disabled={submitting}
              onClick={() => setShowDatePicker((prev) => !prev)}
              aria-expanded={showDatePicker}
              className={cn(
                'inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold disabled:opacity-50 sm:px-3 sm:text-[13px]',
                activeAmbiguous.date || errors.date
                  ? 'bg-[var(--ros)] text-[var(--rosi)]'
                  : 'bg-[var(--ctrl)] text-[var(--fg)]',
              )}
            >
              <span>{datePillText}</span>
            </button>

            {canShowMsiControls && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowMsiPanel((prev) => !prev)}
                aria-expanded={isMsiPanelOpen}
                className={cn(
                  'inline-flex min-h-[44px] shrink-0 items-center rounded-full px-2.5 text-[12px] font-semibold transition-colors disabled:opacity-50 sm:px-3 sm:text-[13px]',
                  activeAmbiguous.msi || errors.installmentCount
                    ? 'bg-[var(--ros)] text-[var(--rosi)]'
                    : effectiveMsiEnabled
                      ? 'bg-[var(--cir)] text-[var(--ciri)]'
                      : 'bg-[var(--ctrl)] text-[var(--fg)]',
                )}
              >
                {activeAmbiguous.msi
                  ? '? MSI'
                  : effectiveMsiEnabled
                    ? `${effectiveMsiInput || '?'} MSI`
                    : 'Sin MSI'}
              </button>
            )}

            <button
              type="button"
              disabled={submitting}
              onClick={() => setShowDetails((prev) => !prev)}
              aria-expanded={showDetails}
              className={cn(
                'inline-flex min-h-[44px] shrink-0 items-center rounded-full px-2.5 text-[12px] font-semibold transition-colors disabled:opacity-50 sm:px-3 sm:text-[13px]',
                showDetails || effectiveDescription.trim() || effectiveMerchant.trim()
                  ? 'bg-[var(--fg)] text-[var(--inv)]'
                  : 'bg-[var(--ctrl)] text-[var(--fg)]',
              )}
            >
              Detalles
            </button>
          </div>
        </div>

        {/* Scrollable Middle Content */}
        <div className="mt-1 min-h-0 flex-1 overflow-y-auto pr-0.5">
          {/* V3: Unified compact ambiguity & account confirmation block so 375x667 fits options + categories */}
          {(parserNeedsAttention || showAccountConfirmation) && (
            <div className="mb-1.5 space-y-1 rounded-2xl bg-[var(--bg)] px-2.5 py-1.5">
              {parserNeedsAttention && (
                <div className="flex items-center justify-between gap-1.5 text-[11px] leading-tight text-[var(--mut)]">
                  <span>
                    {ambiguousFieldNames.length > 0
                      ? `Revisa: ${ambiguousFieldNames.join(', ')}.`
                      : 'No pude entender el monto.'}
                  </span>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleOpenInAssistant}
                    className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full bg-[var(--fg)] px-2.5 text-[11px] font-semibold text-[var(--inv)] disabled:opacity-40"
                  >
                    <MessageCircle className="h-3 w-3" aria-hidden="true" />
                    Habla con budg
                  </button>
                </div>
              )}

              {errors.accountId && type !== 'transfer' && (
                <p
                  id={accountErrorId}
                  role="alert"
                  className="text-xs font-medium text-[var(--neg)]"
                >
                  {errors.accountId}
                </p>
              )}

              {showAccountConfirmation && eligibleAccounts.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {eligibleAccounts.map((acc) => (
                    <button
                      key={acc.id}
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        releaseSubmitLockIfIdle()
                        setManual((prev) => ({ ...prev, accountId: acc.id }))
                        setErrors((prev) => ({ ...prev, accountId: undefined }))
                        setUncertainEditWarning(false)
                        setRefreshNotice(null)
                      }}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--surf)] px-3 text-xs font-semibold text-[var(--fg)] ring-1 ring-[var(--line)] hover:bg-[var(--ctrl)] disabled:opacity-50"
                    >
                      Usar {acc.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Date Picker Panel */}
          {showDatePicker && (
            <div className="mb-2 space-y-1.5 rounded-2xl bg-[var(--bg)] p-2.5">
              {errors.date && (
                <p id={dateErrorId} role="alert" className="text-xs font-medium text-[var(--neg)]">
                  {errors.date}
                </p>
              )}
              <div className="flex gap-1.5">
                {[
                  { label: 'Hoy', value: todayIso },
                  { label: 'Ayer', value: shiftDays(todayIso, -1) },
                  { label: 'Antier', value: shiftDays(todayIso, -2) },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      releaseSubmitLockIfIdle()
                      setManual((prev) => ({ ...prev, date: preset.value }))
                      setErrors((prev) => ({ ...prev, date: undefined }))
                      setUncertainEditWarning(false)
                      setRefreshNotice(null)
                    }}
                    aria-pressed={effectiveDate === preset.value}
                    className={cn(
                      'min-h-[44px] flex-1 rounded-full text-xs font-semibold transition-colors disabled:opacity-50',
                      effectiveDate === preset.value
                        ? 'bg-[var(--fg)] text-[var(--inv)]'
                        : 'bg-[var(--surf)] text-[var(--fg)]',
                    )}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor={`${id}-date`} className="shrink-0 text-xs">
                  {effectiveMsiEnabled ? 'Primera mensualidad' : 'Fecha exacta'}
                </Label>
                <Input
                  id={`${id}-date`}
                  type="date"
                  disabled={submitting}
                  value={effectiveDate}
                  aria-label="Fecha"
                  aria-invalid={Boolean(errors.date)}
                  aria-describedby={dateErrorId}
                  onChange={(e) => {
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, date: e.target.value }))
                    setErrors((prev) => ({ ...prev, date: undefined }))
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  className="min-h-[44px] flex-1 rounded-xl bg-[var(--surf)]"
                />
              </div>
            </div>
          )}

          {/* MSI Panel (also visible when text asks for MSI without a credit card so user has "Sin MSI" escape) */}
          {isMsiPanelOpen && (
            <div className="mb-2 space-y-2 rounded-2xl bg-[var(--bg)] p-2.5">
              {errors.installmentCount && (
                <p id={msiErrorId} role="alert" className="text-xs font-medium text-[var(--neg)]">
                  {errors.installmentCount}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, msiEnabled: false }))
                    setErrors((prev) => ({
                      ...prev,
                      installmentCount: undefined,
                      accountId: activeAmbiguous.account ? prev.accountId : undefined,
                    }))
                    setShowMsiPanel(false)
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  aria-pressed={!effectiveMsiEnabled && !activeAmbiguous.msi}
                  className={cn(
                    'min-h-[44px] rounded-full px-3.5 text-xs font-semibold disabled:opacity-40',
                    !effectiveMsiEnabled && !activeAmbiguous.msi
                      ? 'bg-[var(--fg)] text-[var(--inv)]'
                      : 'bg-[var(--surf)] text-[var(--fg)] ring-1 ring-[var(--line)]',
                  )}
                >
                  Sin MSI
                </button>
                {trackedCreditAccounts.length > 0 &&
                  MSI_PRESETS.map((months) => (
                    <button
                      key={months}
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        releaseSubmitLockIfIdle()
                        setManual((prev) => ({
                          ...prev,
                          msiEnabled: true,
                          msiInput: String(months),
                        }))
                        setErrors((prev) => ({
                          ...prev,
                          installmentCount: undefined,
                          accountId: undefined,
                        }))
                        setUncertainEditWarning(false)
                        setRefreshNotice(null)
                      }}
                      aria-pressed={effectiveMsiEnabled && Number(effectiveMsiInput) === months}
                      className={cn(
                        'min-h-[44px] rounded-full px-3.5 text-xs font-semibold disabled:opacity-40',
                        effectiveMsiEnabled && Number(effectiveMsiInput) === months
                          ? 'bg-[var(--cir)] text-[var(--ciri)]'
                          : 'bg-[var(--surf)] text-[var(--fg)]',
                      )}
                    >
                      {months} MSI
                    </button>
                  ))}
              </div>

              {trackedCreditAccounts.length === 0 ? (
                <p className="text-xs text-[var(--mut)]">
                  No tienes una tarjeta de crédito con saldo automático activo para registrar MSI.
                  Toca &ldquo;Sin MSI&rdquo; para guardarlo como gasto normal.
                </p>
              ) : (
                <div className="flex items-center gap-2">
                  <Label htmlFor={`${id}-msi-months`} className="shrink-0 text-xs">
                    Meses (2 a 60)
                  </Label>
                  <Input
                    id={`${id}-msi-months`}
                    type="number"
                    min={2}
                    max={60}
                    inputMode="numeric"
                    disabled={submitting}
                    aria-label="Meses sin intereses"
                    aria-invalid={Boolean(errors.installmentCount)}
                    aria-describedby={msiErrorId}
                    value={effectiveMsiInput}
                    onChange={(e) => {
                      releaseSubmitLockIfIdle()
                      setManual((prev) => ({
                        ...prev,
                        msiEnabled: true,
                        msiInput: e.target.value,
                      }))
                      setErrors((prev) => ({ ...prev, installmentCount: undefined }))
                      setUncertainEditWarning(false)
                      setRefreshNotice(null)
                    }}
                    className="min-h-[44px] w-24 rounded-xl bg-[var(--surf)]"
                  />
                </div>
              )}
            </div>
          )}

          {/* Optional Description & Merchant */}
          {(showDetails || Boolean(errors.description)) && (
            <div className="mb-2 grid grid-cols-1 gap-2 rounded-2xl bg-[var(--bg)] p-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${id}-description`}>Descripción (opcional)</Label>
                <Input
                  id={`${id}-description`}
                  disabled={submitting}
                  value={effectiveDescription}
                  placeholder={type === 'transfer' ? 'Entre cuentas' : 'Ej. Tacos, nómina'}
                  aria-invalid={Boolean(errors.description)}
                  aria-describedby={descriptionErrorId}
                  onChange={(e) => {
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, description: e.target.value }))
                    setErrors((prev) => ({ ...prev, description: undefined }))
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  className="min-h-[44px] rounded-xl bg-[var(--surf)]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-merchant`}>Comercio (opcional)</Label>
                <Input
                  id={`${id}-merchant`}
                  disabled={submitting}
                  value={effectiveMerchant}
                  placeholder="Ej. Uber, OXXO"
                  onChange={(e) => {
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, merchant: e.target.value }))
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  className="min-h-[44px] rounded-xl bg-[var(--surf)]"
                />
              </div>
            </div>
          )}

          {errors.date && !showDatePicker && (
            <p
              id={dateErrorId}
              role="alert"
              className="mb-1.5 text-center text-xs font-medium text-[var(--neg)]"
            >
              {errors.date}
            </p>
          )}
          {errors.description && (
            <p
              id={descriptionErrorId}
              role="alert"
              className="mb-1.5 text-center text-xs font-medium text-[var(--neg)]"
            >
              {errors.description}
            </p>
          )}
          {errors.categoryId && (
            <p
              id={categoryErrorId}
              role="alert"
              className="mb-1.5 text-center text-xs font-medium text-[var(--neg)]"
            >
              {errors.categoryId}
            </p>
          )}

          {/* Transfer Pickers OR Frequent Expenses OR Category Grid */}
          {type === 'transfer' ? (
            <div className="space-y-2 pb-1">
              <p className="text-center text-xs text-[var(--mut)]">
                Entre tus cuentas, sin contar como gasto
              </p>
              {errors.accountId && (
                <p
                  id={accountErrorId}
                  role="alert"
                  className="text-center text-xs font-medium text-[var(--neg)]"
                >
                  {errors.accountId}
                </p>
              )}
              <div
                className={cn(
                  'relative flex min-h-[50px] items-center rounded-2xl focus-within:ring-2 focus-within:ring-[var(--fg)]',
                  activeAmbiguous.account || errors.accountId
                    ? 'bg-[var(--ros)]/45 ring-1 ring-[var(--neg)]'
                    : 'bg-[var(--bg)]',
                )}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-4 h-5 w-7 rounded-[5px] ring-1 ring-[var(--line)]"
                  style={{
                    backgroundColor: !selectedAccount
                      ? 'var(--ctrl)'
                      : selectedAccount.type === 'credit'
                        ? 'var(--navy)'
                        : 'var(--ink0)',
                  }}
                />
                <span className="pointer-events-none pl-14 text-xs font-medium text-[var(--mut)]">
                  Sale de
                </span>
                <select
                  aria-label="Cuenta origen"
                  aria-invalid={Boolean(errors.accountId || activeAmbiguous.account)}
                  aria-describedby={accountErrorId}
                  disabled={submitting}
                  value={effectiveAccountId}
                  onChange={(e) => {
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, accountId: e.target.value }))
                    setErrors((prev) => ({
                      ...prev,
                      accountId: undefined,
                      transferToAccountId: undefined,
                    }))
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  className={cn(
                    'min-h-[50px] flex-1 cursor-pointer appearance-none bg-transparent pr-4 text-right text-sm font-semibold focus-visible:outline-none disabled:opacity-50',
                    effectiveAccountId ? 'text-[var(--fg)]' : 'text-[var(--mut)]',
                  )}
                >
                  {effectiveAccountId === '' && <option value="">Elige cuenta origen</option>}
                  {selectableAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                    </option>
                  ))}
                </select>
              </div>

              <div
                className={cn(
                  'relative flex min-h-[50px] items-center rounded-2xl focus-within:ring-2 focus-within:ring-[var(--fg)]',
                  activeAmbiguous.transferTo || errors.transferToAccountId
                    ? 'bg-[var(--ros)]/45 ring-1 ring-[var(--neg)]'
                    : 'bg-[var(--bg)]',
                )}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-4 h-5 w-7 rounded-[5px] ring-1 ring-[var(--line)]"
                  style={{
                    backgroundColor: !transferTargetAccount
                      ? 'var(--ctrl)'
                      : transferTargetAccount.type === 'credit'
                        ? 'var(--navy)'
                        : 'var(--forest)',
                  }}
                />
                <span className="pointer-events-none pl-14 text-xs font-medium text-[var(--mut)]">
                  Llega a
                </span>
                <select
                  aria-label="Cuenta destino"
                  aria-invalid={Boolean(errors.transferToAccountId || activeAmbiguous.transferTo)}
                  aria-describedby={transferErrorId}
                  disabled={submitting}
                  value={effectiveTransferToId}
                  onChange={(e) => {
                    releaseSubmitLockIfIdle()
                    setManual((prev) => ({ ...prev, transferToAccountId: e.target.value }))
                    setErrors((prev) => ({ ...prev, transferToAccountId: undefined }))
                    setUncertainEditWarning(false)
                    setRefreshNotice(null)
                  }}
                  className={cn(
                    'min-h-[50px] flex-1 cursor-pointer appearance-none bg-transparent pr-4 text-right text-sm font-semibold focus-visible:outline-none disabled:opacity-50',
                    effectiveTransferToId ? 'text-[var(--fg)]' : 'text-[var(--mut)]',
                  )}
                >
                  {(selectableAccounts.length < 2 || effectiveTransferToId === '') && (
                    <option value="">
                      {selectableAccounts.length < 2 ? 'Sin destino' : 'Elige cuenta destino'}
                    </option>
                  )}
                  {selectableAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                    </option>
                  ))}
                </select>
              </div>

              {errors.transferToAccountId && (
                <p
                  id={transferErrorId}
                  role="alert"
                  className="text-center text-xs font-medium text-[var(--neg)]"
                >
                  {errors.transferToAccountId}
                </p>
              )}
            </div>
          ) : showFrequentList ? (
            <div className="space-y-1.5 pb-1">
              <p className="text-center text-xs text-[var(--mut)]">
                Escribe el monto o repite uno frecuente
              </p>
              <div className="space-y-1.5">
                {frequentExpenses.map((item) => {
                  const cat = item.categoryId ? categoryMap.get(item.categoryId) : undefined
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={submitting}
                      onClick={() => handleFrequentTap(item)}
                      className="flex min-h-[46px] w-full items-center gap-3 rounded-full bg-[var(--bg)] pl-2 pr-4 text-left transition-colors hover:bg-[var(--ctrl)] disabled:opacity-50"
                    >
                      <CategoryAvatar
                        name={cat?.icon ?? 'Tag'}
                        color={cat?.color ?? 'gray'}
                        size="md"
                      />
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--fg)]">
                        {item.description}
                      </span>
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--fg)]">
                        {formatMoney(item.amount)}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            kindCategories.length > 0 && (
              <div className="space-y-1 pb-1">
                <p className="text-center text-xs text-[var(--mut)]">
                  {effectiveMsiEnabled
                    ? effectiveCategoryId
                      ? `Categoría: ${categoryMap.get(effectiveCategoryId)?.name ?? ''}`
                      : 'Elige una categoría y pulsa Guardar'
                    : amountCents > 0 && ambiguousFieldNames.length === 0
                      ? 'Toca la categoría para guardar'
                      : effectiveCategoryId
                        ? `Categoría: ${categoryMap.get(effectiveCategoryId)?.name ?? ''}`
                        : 'Elige una categoría'}
                </p>
                <div
                  className="grid grid-cols-4 gap-x-1 gap-y-1.5"
                  aria-describedby={categoryErrorId}
                >
                  {kindCategories.map((cat) => {
                    const selected = effectiveCategoryId === cat.id
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        disabled={submitting}
                        aria-pressed={selected}
                        onClick={() => handleCategoryTap(cat)}
                        className="flex min-h-[60px] flex-col items-center justify-start gap-1 rounded-2xl p-1 text-center transition-transform active:scale-95 disabled:opacity-50 motion-reduce:transition-none"
                      >
                        <CategoryAvatar
                          name={cat.icon}
                          color={cat.color}
                          size="md"
                          highlighted={selected}
                        />
                        <span
                          className={cn(
                            'w-full truncate text-[11px] leading-tight sm:text-[12px]',
                            selected
                              ? 'font-semibold text-[var(--fg)]'
                              : 'font-medium text-[var(--mut)]',
                          )}
                        >
                          {cat.name}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          )}
        </div>

        {/* Fixed Bottom Footer: Error/Warning + Explicit Guardar + Numeric Keypad */}
        <div className="mt-1.5 shrink-0 border-t border-[var(--line)]/50 pt-2">
          {uncertainEditWarning && (
            <div
              role="alert"
              className="mb-1.5 flex flex-col gap-1.5 rounded-2xl bg-[var(--ros)] px-3 py-2 text-xs text-[var(--rosi)]"
            >
              <span>
                El intento anterior pudo haberse guardado. Actualiza movimientos antes de crear uno
                con datos distintos.
              </span>
              {refreshNotice && <span className="font-medium">{refreshNotice}</span>}
              {refreshError && (
                <span className="font-semibold text-[var(--neg)]">{refreshError}</span>
              )}
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshAfterUncertain()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 self-start rounded-full bg-[var(--fg)] px-4 text-xs font-semibold text-[var(--inv)] disabled:opacity-50"
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')}
                  aria-hidden="true"
                />
                {refreshing ? 'Actualizando…' : 'Actualizar movimientos y continuar'}
              </button>
            </div>
          )}

          {showIdenticalConfirmPrompt && !uncertainEditWarning && (
            <div
              role="alert"
              className="mb-1.5 flex flex-col gap-1.5 rounded-2xl bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)]"
            >
              <span>Ya existe un movimiento idéntico. ¿Quieres registrar otro igual?</span>
              <button
                type="button"
                onClick={() => handleSave({ forceDuplicateConfirmed: true })}
                className="inline-flex min-h-[44px] items-center justify-center self-start rounded-full bg-[var(--fg)] px-4 text-xs font-semibold text-[var(--inv)]"
              >
                Guardar otro igual de todos modos
              </button>
            </div>
          )}

          {refreshNotice && !uncertainEditWarning && (
            <p role="status" className="mb-1.5 text-center text-xs font-medium text-[var(--fg)]">
              {refreshNotice}
            </p>
          )}

          {submitting && slowSubmitEscapable && (
            <p role="status" className="mb-1.5 text-center text-xs text-[var(--mut)]">
              Tarda más de lo esperado. Puedes cerrar; conservaremos la protección contra
              duplicados.
            </p>
          )}

          {submitError && !uncertainEditWarning && (
            <div
              role="alert"
              className="mb-1.5 flex flex-col items-center gap-1 text-center text-xs font-medium text-[var(--neg)]"
            >
              <span>{submitError}</span>
              {refreshError && <span>{refreshError}</span>}
              {hasUncertainFailure && onRefreshTransactions && (
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void handleRefreshAfterUncertain()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-3.5 text-xs font-semibold text-[var(--fg)] disabled:opacity-50"
                >
                  <RefreshCw
                    className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')}
                    aria-hidden="true"
                  />
                  {refreshing ? 'Actualizando…' : 'Actualizar movimientos'}
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => handleSave()}
            disabled={submitting || refreshing}
            className="flex min-h-[44px] w-full items-center justify-center rounded-full bg-[var(--fg)] px-5 text-[15px] font-semibold text-[var(--inv)] transition-opacity hover:opacity-90 disabled:opacity-45 sm:min-h-[48px]"
          >
            {submitting
              ? 'Guardando…'
              : type === 'transfer'
                ? amountCents > 0
                  ? `Guardar movimiento (${formatMoney(amountCents)})`
                  : 'Guardar'
                : 'Guardar'}
          </button>

          <div className="mt-1.5 grid grid-cols-3 gap-1" role="group" aria-label="Teclado numérico">
            {KEYPAD_KEYS.map((item) => (
              <button
                key={item.key}
                type="button"
                disabled={submitting}
                aria-label={item.aria}
                onClick={() => handleKeypadPress(item.key)}
                className="flex min-h-[44px] items-center justify-center rounded-[14px] bg-[var(--bg)] text-[20px] font-medium tabular-nums text-[var(--fg)] transition-transform hover:bg-[var(--ctrl)] active:scale-95 disabled:opacity-45 motion-reduce:transition-none sm:text-[21px]"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
