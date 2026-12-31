import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, MessageCircle, X } from 'lucide-react'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { Input, Label, SegmentedPill } from '@/components/ui'
import { today } from '@/lib/date'
import { formatMoney, toCents } from '@/lib/format'
import { normalizeText, parseCaptureText } from '@/lib/local-parser'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/agent'
import type { Account, Category, Cents, Rule, Transaction, TransactionType } from '@/types'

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
  accounts: Account[]
  categories: Category[]
  rules: Rule[]
  transactions: Transaction[]
  submitting: boolean
  submitError: string | null
  onClose: () => void
  onSubmit: (payload: CaptureSubmitPayload) => void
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

interface ValidationErrors {
  amount?: string
  date?: string
  description?: string
  accountId?: string
  transferToAccountId?: string
  installmentCount?: string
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

function nextIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `cap-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function CaptureSheet({
  open,
  initialType,
  defaultDate,
  accounts,
  categories,
  rules,
  transactions,
  submitting,
  submitError,
  onClose,
  onSubmit,
}: CaptureSheetProps) {
  const id = useId()
  const titleId = `${id}-title`
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const idempotencyKeyRef = useRef<string>(nextIdempotencyKey())
  const todayIso = useMemo(() => today(), [])

  const activeAccounts = useMemo(() => accounts.filter((a) => a.isActive), [accounts])
  const selectableAccounts = activeAccounts.length > 0 ? activeAccounts : accounts
  const creditAccounts = useMemo(
    () => selectableAccounts.filter((a) => a.type === 'credit'),
    [selectableAccounts],
  )
  const trackedCreditAccounts = useMemo(
    () => creditAccounts.filter((a) => a.balanceTrackingEnabled),
    [creditAccounts],
  )

  const [type, setType] = useState<TransactionType>(initialType)
  const [rawAmount, setRawAmount] = useState('')
  const [freeText, setFreeText] = useState('')
  const [date, setDate] = useState<string>(defaultDate ?? todayIso)
  const [accountId, setAccountId] = useState<string>(selectableAccounts[0]?.id ?? '')
  const [transferToAccountId, setTransferToAccountId] = useState<string>(
    selectableAccounts[1]?.id ?? '',
  )
  const [categoryId, setCategoryId] = useState<string | null>(null)
  const [description, setDescription] = useState('')
  const [merchant, setMerchant] = useState('')
  const [descriptionTouched, setDescriptionTouched] = useState(false)
  const [msiEnabled, setMsiEnabled] = useState(false)
  const [msiInput, setMsiInput] = useState('12')
  const [showDatePicker, setShowDatePicker] = useState(Boolean(defaultDate))
  const [showDetails, setShowDetails] = useState(false)
  const [showMsiPanel, setShowMsiPanel] = useState(false)
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [unresolvedAmbiguous, setUnresolvedAmbiguous] = useState({
    amount: false,
    account: false,
    date: false,
    msi: false,
    category: false,
  })

  const effectiveAccountId =
    accountId && selectableAccounts.some((a) => a.id === accountId)
      ? accountId
      : (selectableAccounts[0]?.id ?? '')

  const effectiveTransferToId =
    transferToAccountId &&
    selectableAccounts.some((a) => a.id === transferToAccountId) &&
    transferToAccountId !== effectiveAccountId
      ? transferToAccountId
      : (selectableAccounts.find((a) => a.id !== effectiveAccountId)?.id ?? '')

  const selectedAccount = selectableAccounts.find((a) => a.id === effectiveAccountId)
  const transferTargetAccount = selectableAccounts.find((a) => a.id === effectiveTransferToId)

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

  const parserNeedsAssistant = Boolean(
    parsed &&
    freeText.trim().length > 0 &&
    (parsed.amountCents === null ||
      unresolvedAmbiguous.amount ||
      unresolvedAmbiguous.account ||
      unresolvedAmbiguous.category ||
      unresolvedAmbiguous.date ||
      unresolvedAmbiguous.msi),
  )

  const amountCents = toCents(rawAmount)

  const invalidateAttemptKey = () => {
    idempotencyKeyRef.current = nextIdempotencyKey()
  }

  // Body scroll lock
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  // Focus close button on open (never auto-focus the text input so mobile keyboard stays closed)
  useEffect(() => {
    if (!open) return
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [open])

  const handleKeypadPress = (key: string) => {
    invalidateAttemptKey()
    setUnresolvedAmbiguous((prev) => ({ ...prev, amount: false }))
    setErrors((prev) => ({ ...prev, amount: undefined }))
    setRawAmount((current) => {
      if (key === 'del') return current.slice(0, -1)
      if (key === '.') {
        if (current.includes('.')) return current
        return (current || '0') + '.'
      }
      if (current.includes('.')) {
        const [, decimals = ''] = current.split('.')
        if (decimals.length >= 2) return current
        return current + key
      }
      if (current.length >= 8) return current
      return current === '0' ? key : current + key
    })
  }

  const handleTypeChange = (nextType: TransactionType) => {
    invalidateAttemptKey()
    setType(nextType)
    setErrors({})
    if (nextType !== 'expense') {
      setMsiEnabled(false)
      setShowMsiPanel(false)
    }
    if (nextType === 'transfer') {
      setCategoryId(null)
      setFreeText('')
    } else if (categoryId) {
      const currentCat = categoryMap.get(categoryId)
      if (currentCat && currentCat.kind !== nextType) {
        setCategoryId(null)
      }
    }
  }

  const handleFreeTextChange = (nextText: string) => {
    invalidateAttemptKey()
    setFreeText(nextText)
    setErrors({})

    const result = parseCaptureText(nextText, {
      accounts: selectableAccounts,
      categories,
      rules,
      transactions,
      kind: type === 'income' ? 'income' : 'expense',
      referenceDate: todayIso,
    })

    setUnresolvedAmbiguous({
      amount: result.ambiguous.amount,
      account: result.ambiguous.account,
      date: result.ambiguous.date,
      msi: result.ambiguous.msi,
      category: result.ambiguous.category,
    })

    if (result.amountCents !== null) {
      setRawAmount(centsToRawKeypad(result.amountCents))
    } else if (result.ambiguous.amount || !nextText.trim()) {
      setRawAmount('')
    }
    if (result.dateMatched && result.date) {
      setDate(result.date)
    } else if (result.ambiguous.date) {
      setShowDatePicker(true)
    }
    if (result.accountId) {
      setAccountId(result.accountId)
    }
    if (result.categoryId) {
      setCategoryId(result.categoryId)
    }
    if (type === 'expense') {
      if (result.msiMonths !== null) {
        setMsiEnabled(true)
        setMsiInput(String(result.msiMonths))
        setShowMsiPanel(true)
      } else if (result.ambiguous.msi) {
        setMsiEnabled(false)
        setShowMsiPanel(true)
      } else if (!nextText.trim()) {
        setMsiEnabled(false)
        setShowMsiPanel(false)
      }
    }
    if (!descriptionTouched) {
      setDescription(result.description)
    }
  }

  const handlePrefillFrequent = (item: FrequentExpense) => {
    invalidateAttemptKey()
    setType('expense')
    setRawAmount(centsToRawKeypad(item.amount))
    setCategoryId(item.categoryId)
    setAccountId(item.accountId)
    setDescription(item.description)
    setMerchant(item.merchant ?? '')
    setDescriptionTouched(true)
    setMsiEnabled(false)
    setShowMsiPanel(false)
    setErrors({})
  }

  const handleOpenInAssistant = () => {
    const draftText = freeText.trim()
    onClose()
    useAgentStore.getState().openWithDraft(draftText)
  }

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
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

    // Physical keyboard numeric input when focus is NOT in a text/select/date control
    const target = event.target as HTMLElement | null
    const isEditable =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement

    if (isEditable || event.ctrlKey || event.metaKey || event.altKey) return

    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault()
      handleKeypadPress(event.key)
    } else if (event.key === '.') {
      event.preventDefault()
      handleKeypadPress('.')
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      handleKeypadPress('del')
    }
  }

  const handleSave = () => {
    if (submitting) return
    const isTransfer = type === 'transfer'
    const isMsi = type === 'expense' && msiEnabled
    const installmentCount = isMsi ? Number(msiInput) : undefined
    const selectedCategory = categoryId ? categoryMap.get(categoryId) : undefined

    const resolvedDescription =
      description.trim() ||
      (isTransfer && selectedAccount && transferTargetAccount
        ? `${selectedAccount.name} a ${transferTargetAccount.name}`
        : (selectedCategory?.name ?? ''))

    const nextErrors: ValidationErrors = {}
    if (unresolvedAmbiguous.amount) {
      nextErrors.amount = 'El monto del texto es ambiguo. Captúralo en el teclado numérico.'
    } else if (amountCents <= 0) {
      nextErrors.amount = 'Ingresa un monto mayor a cero.'
    }
    if (unresolvedAmbiguous.date) {
      nextErrors.date = 'No se entendió la fecha del texto. Elige la fecha exacta antes de guardar.'
      setShowDatePicker(true)
    } else if (!date) {
      nextErrors.date = 'Selecciona una fecha.'
    }
    if (unresolvedAmbiguous.account) {
      nextErrors.accountId = 'Confirma la cuenta antes de guardar.'
    } else if (!effectiveAccountId) {
      nextErrors.accountId = 'Selecciona una cuenta.'
    }
    if (unresolvedAmbiguous.msi) {
      nextErrors.installmentCount = 'El plazo de MSI del texto es ambiguo. Confírmalo abajo.'
      setShowMsiPanel(true)
    }
    if (!resolvedDescription) {
      nextErrors.description = 'Ingresa una descripción o elige una categoría.'
    }
    if (isMsi) {
      if (
        !selectedAccount ||
        selectedAccount.type !== 'credit' ||
        !selectedAccount.balanceTrackingEnabled
      ) {
        nextErrors.accountId =
          'Selecciona una tarjeta de crédito con saldo automático activo para registrar MSI.'
      }
      if (
        !Number.isInteger(installmentCount) ||
        installmentCount === undefined ||
        installmentCount < 2 ||
        installmentCount > 60
      ) {
        nextErrors.installmentCount = 'Elige entre 2 y 60 meses.'
      }
    }
    if (isTransfer) {
      if (!effectiveTransferToId) {
        nextErrors.transferToAccountId = 'Selecciona una cuenta de destino.'
      } else if (effectiveTransferToId === effectiveAccountId) {
        nextErrors.transferToAccountId = 'La cuenta de destino debe ser distinta.'
      }
    }

    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return

    const toastLabel = isTransfer
      ? (transferTargetAccount?.name ?? 'tu cuenta')
      : (selectedCategory?.name ?? resolvedDescription)

    onSubmit({
      type,
      amount: amountCents,
      date,
      description: resolvedDescription,
      accountId: effectiveAccountId,
      categoryId: isTransfer ? null : categoryId,
      merchant: merchant.trim() || undefined,
      transferToAccountId: isTransfer ? effectiveTransferToId : null,
      ...(isMsi ? { msiInstallmentCount: installmentCount } : {}),
      idempotencyKey: idempotencyKeyRef.current,
      toastLabel,
    })
  }

  if (!open) return null

  const titleByType: Record<TransactionType, string> = {
    expense: 'Agregar movimiento',
    income: 'Agregar ingreso',
    transfer: 'Nueva transferencia',
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div
        className="absolute inset-0 bg-black/50 transition-opacity duration-200 motion-reduce:transition-none"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleDialogKeyDown}
        className="budg-anim-sheet relative z-10 flex max-h-[94dvh] w-full flex-col overflow-y-auto rounded-t-[28px] bg-[var(--surf)] px-4 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-[var(--fg)] shadow-[0_16px_48px_var(--sh)] sm:max-w-[440px] sm:rounded-[28px] sm:p-5"
      >
        <h2 id={titleId} className="sr-only">
          {titleByType[type]}
        </h2>

        {/* Top bar: Segmented mode switcher + Close */}
        <div className="flex items-center justify-between gap-2">
          <SegmentedPill
            options={KIND_OPTIONS}
            value={type}
            onChange={handleTypeChange}
            ariaLabel="Tipo de movimiento"
            mode="group"
            tone="inverted"
            className="flex-1 max-w-[280px]"
          />
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Free-text capture input (Gasto & Ingreso, no camera, never auto-focused) */}
        {type !== 'transfer' && (
          <div className="mt-3">
            <div className="flex min-h-[48px] items-center rounded-full bg-[var(--bg)] pl-4 pr-1">
              <input
                type="text"
                value={freeText}
                onChange={(e) => handleFreeTextChange(e.target.value)}
                aria-label="Escribe tu movimiento"
                placeholder={
                  type === 'income' ? 'Escríbelo: 16.5 mil nómina hoy' : 'Escríbelo: 250 tacos ayer'
                }
                className="min-h-[44px] min-w-0 flex-1 bg-transparent text-[15px] text-[var(--fg)] outline-none placeholder:text-[var(--mut)]"
              />
              {freeText && (
                <button
                  type="button"
                  onClick={() => handleFreeTextChange('')}
                  aria-label="Borrar texto"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--mut)] hover:text-[var(--fg)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>

            {parserNeedsAssistant && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg)] px-3.5 py-2 text-xs text-[var(--mut)]">
                <span>
                  {unresolvedAmbiguous.amount
                    ? 'El monto no quedó claro; revisa o pregunta a budg.'
                    : unresolvedAmbiguous.date ||
                        unresolvedAmbiguous.account ||
                        unresolvedAmbiguous.msi
                      ? 'Hay datos ambiguos en el texto; confírmalos antes de guardar.'
                      : 'No pude entender todo el texto automáticamente.'}
                </span>
                <button
                  type="button"
                  onClick={handleOpenInAssistant}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-[var(--fg)] px-3.5 text-xs font-semibold text-[var(--inv)]"
                >
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Habla con budg
                </button>
              </div>
            )}
          </div>
        )}

        {/* Hero Amount Display */}
        <div
          aria-live="polite"
          className="flex min-h-[76px] flex-col items-center justify-center py-2 text-center"
        >
          <span
            className={cn(
              'font-semibold leading-none tracking-[-0.045em] tabular-nums',
              formatKeypadDisplay(rawAmount).length > 8 ? 'text-[44px]' : 'text-[54px]',
              !rawAmount
                ? 'text-[var(--mut)]/55'
                : type === 'income'
                  ? 'text-[var(--pos)]'
                  : 'text-[var(--fg)]',
            )}
          >
            {formatKeypadDisplay(rawAmount)}
          </span>
          {errors.amount && (
            <p role="alert" className="mt-1 text-xs font-medium text-[var(--neg)]">
              {errors.amount}
            </p>
          )}
        </div>

        {/* Context Pills: Account, Date, MSI, Details */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {type !== 'transfer' && (
            <label className="relative inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[var(--ctrl)] pl-3.5 pr-8 text-[13px] font-semibold text-[var(--fg)]">
              <span
                aria-hidden="true"
                className="h-3.5 w-5 shrink-0 rounded-[4px]"
                style={{
                  backgroundColor:
                    selectedAccount?.type === 'credit' ? 'var(--navy)' : 'var(--ink0)',
                }}
              />
              <select
                aria-label="Cuenta"
                value={effectiveAccountId}
                onChange={(e) => {
                  invalidateAttemptKey()
                  setAccountId(e.target.value)
                  setUnresolvedAmbiguous((prev) => ({ ...prev, account: false }))
                  setErrors((prev) => ({ ...prev, accountId: undefined }))
                }}
                className="max-w-[140px] appearance-none bg-transparent pr-1 font-semibold text-[var(--fg)] outline-none"
              >
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--mut)]"
                aria-hidden="true"
              />
            </label>
          )}

          <button
            type="button"
            onClick={() => setShowDatePicker((prev) => !prev)}
            aria-expanded={showDatePicker}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-3.5 text-[13px] font-semibold text-[var(--fg)]"
          >
            <span>{formatShortDatePill(date, todayIso)}</span>
          </button>

          {type === 'expense' && creditAccounts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowMsiPanel((prev) => !prev)}
              aria-expanded={showMsiPanel}
              className={cn(
                'inline-flex min-h-[44px] items-center rounded-full px-3.5 text-[13px] font-semibold transition-colors',
                msiEnabled
                  ? 'bg-[var(--cir)] text-[var(--ciri)]'
                  : 'bg-[var(--ctrl)] text-[var(--fg)]',
              )}
            >
              {msiEnabled ? `${msiInput || '?'} MSI` : 'Sin MSI'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowDetails((prev) => !prev)}
            aria-expanded={showDetails}
            className={cn(
              'inline-flex min-h-[44px] items-center rounded-full px-3.5 text-[13px] font-semibold transition-colors',
              showDetails || description.trim() || merchant.trim()
                ? 'bg-[var(--fg)] text-[var(--inv)]'
                : 'bg-[var(--ctrl)] text-[var(--fg)]',
            )}
          >
            Detalles
          </button>
        </div>

        {/* Date Picker Panel (quick presets + arbitrary date input) */}
        {showDatePicker && (
          <div className="mt-2.5 rounded-2xl bg-[var(--bg)] p-3 space-y-2">
            <div className="flex gap-1.5">
              {[
                { label: 'Hoy', value: todayIso },
                { label: 'Ayer', value: shiftDays(todayIso, -1) },
                { label: 'Antier', value: shiftDays(todayIso, -2) },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    invalidateAttemptKey()
                    setDate(preset.value)
                    setUnresolvedAmbiguous((prev) => ({ ...prev, date: false }))
                    setErrors((prev) => ({ ...prev, date: undefined }))
                  }}
                  aria-pressed={date === preset.value}
                  className={cn(
                    'min-h-[40px] flex-1 rounded-full text-xs font-semibold transition-colors',
                    date === preset.value
                      ? 'bg-[var(--fg)] text-[var(--inv)]'
                      : 'bg-[var(--surf)] text-[var(--fg)]',
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-date`}>
                {msiEnabled ? 'Primera mensualidad' : 'Fecha exacta'}
              </Label>
              <Input
                id={`${id}-date`}
                type="date"
                value={date}
                onChange={(e) => {
                  invalidateAttemptKey()
                  setDate(e.target.value)
                  setUnresolvedAmbiguous((prev) => ({ ...prev, date: false }))
                  setErrors((prev) => ({ ...prev, date: undefined }))
                }}
                aria-label="Fecha"
                className="min-h-[44px] rounded-xl bg-[var(--surf)]"
              />
              {errors.date && (
                <p role="alert" className="text-xs text-[var(--neg)]">
                  {errors.date}
                </p>
              )}
            </div>
          </div>
        )}

        {/* MSI Panel (2..60 months, sends totalAmount without dividing) */}
        {showMsiPanel && type === 'expense' && creditAccounts.length > 0 && (
          <div className="mt-2.5 rounded-2xl bg-[var(--bg)] p-3 space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  invalidateAttemptKey()
                  setMsiEnabled(false)
                  setUnresolvedAmbiguous((prev) => ({ ...prev, msi: false }))
                  setErrors((prev) => ({ ...prev, installmentCount: undefined }))
                }}
                aria-pressed={!msiEnabled}
                className={cn(
                  'min-h-[40px] rounded-full px-3 text-xs font-semibold',
                  !msiEnabled
                    ? 'bg-[var(--fg)] text-[var(--inv)]'
                    : 'bg-[var(--surf)] text-[var(--fg)]',
                )}
              >
                Sin MSI
              </button>
              {MSI_PRESETS.map((months) => (
                <button
                  key={months}
                  type="button"
                  disabled={trackedCreditAccounts.length === 0}
                  onClick={() => {
                    invalidateAttemptKey()
                    setMsiEnabled(true)
                    setMsiInput(String(months))
                    setUnresolvedAmbiguous((prev) => ({ ...prev, msi: false }))
                    if (
                      selectedAccount?.type !== 'credit' ||
                      !selectedAccount.balanceTrackingEnabled
                    ) {
                      if (trackedCreditAccounts[0]) {
                        setAccountId(trackedCreditAccounts[0].id)
                        setUnresolvedAmbiguous((prev) => ({ ...prev, account: false }))
                      }
                    }
                    setErrors((prev) => ({
                      ...prev,
                      installmentCount: undefined,
                      accountId: undefined,
                    }))
                  }}
                  aria-pressed={msiEnabled && Number(msiInput) === months}
                  className={cn(
                    'min-h-[40px] rounded-full px-3 text-xs font-semibold disabled:opacity-40',
                    msiEnabled && Number(msiInput) === months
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
                Activa el saldo automático de una tarjeta para registrar MSI.
              </p>
            ) : (
              <div className="flex items-center gap-2">
                <Label htmlFor={`${id}-msi-months`} className="shrink-0">
                  Meses (2 a 60)
                </Label>
                <Input
                  id={`${id}-msi-months`}
                  type="number"
                  min={2}
                  max={60}
                  inputMode="numeric"
                  aria-label="Meses sin intereses"
                  value={msiInput}
                  onChange={(e) => {
                    invalidateAttemptKey()
                    setMsiEnabled(true)
                    setMsiInput(e.target.value)
                    setUnresolvedAmbiguous((prev) => ({ ...prev, msi: false }))
                    setErrors((prev) => ({ ...prev, installmentCount: undefined }))
                  }}
                  className="min-h-[44px] w-24 rounded-xl bg-[var(--surf)]"
                />
              </div>
            )}
            {errors.installmentCount && (
              <p role="alert" className="text-xs text-[var(--neg)]">
                {errors.installmentCount}
              </p>
            )}
          </div>
        )}

        {/* Optional Description & Merchant (available in all three modes) */}
        {(showDetails || Boolean(errors.description)) && (
          <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-2xl bg-[var(--bg)] p-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`${id}-description`}>Descripción (opcional)</Label>
              <Input
                id={`${id}-description`}
                value={description}
                placeholder={type === 'transfer' ? 'Entre cuentas' : 'Ej. Tacos, nómina'}
                onChange={(e) => {
                  invalidateAttemptKey()
                  setDescription(e.target.value)
                  setDescriptionTouched(true)
                  setErrors((prev) => ({ ...prev, description: undefined }))
                }}
                aria-invalid={Boolean(errors.description)}
                className="min-h-[44px] rounded-xl bg-[var(--surf)]"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-merchant`}>Comercio (opcional)</Label>
              <Input
                id={`${id}-merchant`}
                value={merchant}
                placeholder="Ej. Uber, OXXO"
                onChange={(e) => {
                  invalidateAttemptKey()
                  setMerchant(e.target.value)
                }}
                className="min-h-[44px] rounded-xl bg-[var(--surf)]"
              />
            </div>
          </div>
        )}

        {errors.accountId && (
          <p role="alert" className="mt-2 text-center text-xs font-medium text-[var(--neg)]">
            {errors.accountId}
          </p>
        )}
        {errors.description && (
          <p role="alert" className="mt-2 text-center text-xs font-medium text-[var(--neg)]">
            {errors.description}
          </p>
        )}

        {/* Transfer Account Pickers OR Frequent Expenses + Category Grid */}
        {type === 'transfer' ? (
          <div className="mt-3 space-y-2">
            <p className="text-center text-xs text-[var(--mut)]">
              Entre tus cuentas, sin contar como gasto
            </p>
            <label className="flex min-h-[54px] items-center gap-3 rounded-2xl bg-[var(--bg)] px-4">
              <span
                aria-hidden="true"
                className="h-5 w-7 shrink-0 rounded-[5px]"
                style={{
                  backgroundColor:
                    selectedAccount?.type === 'credit' ? 'var(--navy)' : 'var(--ink0)',
                }}
              />
              <span className="text-xs font-medium text-[var(--mut)]">Sale de</span>
              <select
                aria-label="Cuenta origen"
                value={effectiveAccountId}
                onChange={(e) => {
                  invalidateAttemptKey()
                  setAccountId(e.target.value)
                  setErrors((prev) => ({ ...prev, accountId: undefined }))
                }}
                className="ml-auto bg-transparent text-right text-sm font-semibold text-[var(--fg)] outline-none"
              >
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex min-h-[54px] items-center gap-3 rounded-2xl bg-[var(--bg)] px-4">
              <span
                aria-hidden="true"
                className="h-5 w-7 shrink-0 rounded-[5px]"
                style={{
                  backgroundColor:
                    transferTargetAccount?.type === 'credit' ? 'var(--navy)' : 'var(--forest)',
                }}
              />
              <span className="text-xs font-medium text-[var(--mut)]">Llega a</span>
              <select
                aria-label="Cuenta destino"
                value={effectiveTransferToId}
                onChange={(e) => {
                  invalidateAttemptKey()
                  setTransferToAccountId(e.target.value)
                  setErrors((prev) => ({ ...prev, transferToAccountId: undefined }))
                }}
                className="ml-auto bg-transparent text-right text-sm font-semibold text-[var(--fg)] outline-none"
              >
                {selectableAccounts.length < 2 && <option value="">Sin destino</option>}
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </label>

            {errors.transferToAccountId && (
              <p role="alert" className="text-center text-xs font-medium text-[var(--neg)]">
                {errors.transferToAccountId}
              </p>
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {/* Frequent expenses (only prefill, never save on tap) */}
            {type === 'expense' &&
              amountCents === 0 &&
              !freeText.trim() &&
              frequentExpenses.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-center text-xs text-[var(--mut)]">
                    Gastos frecuentes (tocando prellena)
                  </p>
                  <div className="space-y-1.5">
                    {frequentExpenses.map((item) => {
                      const cat = item.categoryId ? categoryMap.get(item.categoryId) : undefined
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => handlePrefillFrequent(item)}
                          className="flex min-h-[48px] w-full items-center gap-3 rounded-full bg-[var(--bg)] pl-2 pr-4 text-left transition-colors hover:bg-[var(--ctrl)]"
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
              )}

            {/* Category grid (tapping ONLY selects; saving requires explicit Guardar button) */}
            {kindCategories.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-center text-xs text-[var(--mut)]">
                  {categoryId
                    ? `Categoría: ${categoryMap.get(categoryId)?.name ?? ''}`
                    : 'Elige una categoría'}
                </p>
                <div className="grid grid-cols-4 gap-x-1 gap-y-2">
                  {kindCategories.map((cat) => {
                    const selected = categoryId === cat.id
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          invalidateAttemptKey()
                          setCategoryId((prev) => (prev === cat.id ? null : cat.id))
                          setErrors((prev) => ({ ...prev, description: undefined }))
                        }}
                        className="flex min-h-[76px] flex-col items-center justify-start gap-1.5 rounded-2xl p-1 text-center transition-transform active:scale-95 motion-reduce:transition-none"
                      >
                        <CategoryAvatar
                          name={cat.icon}
                          color={cat.color}
                          size="lg"
                          highlighted={selected}
                          className={selected ? 'scale-105' : undefined}
                        />
                        <span
                          className={cn(
                            'w-full truncate text-[12px] leading-tight',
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
            )}
          </div>
        )}

        {/* API Submit Error */}
        {submitError && (
          <p role="alert" className="mt-2.5 text-center text-xs font-medium text-[var(--neg)]">
            {submitError}
          </p>
        )}

        {/* Explicit Save Button */}
        <button
          type="button"
          onClick={handleSave}
          disabled={submitting}
          className="mt-3 flex min-h-[52px] w-full items-center justify-center rounded-full bg-[var(--fg)] px-5 text-[15px] font-semibold text-[var(--inv)] transition-opacity hover:opacity-90 disabled:opacity-45"
        >
          {submitting
            ? 'Guardando…'
            : type === 'transfer'
              ? amountCents > 0
                ? `Guardar movimiento (${formatMoney(amountCents)})`
                : 'Guardar'
              : 'Guardar'}
        </button>

        {/* On-screen Numeric Keypad */}
        <div className="mt-3 grid grid-cols-3 gap-1.5" role="group" aria-label="Teclado numérico">
          {KEYPAD_KEYS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-label={item.aria}
              onClick={() => handleKeypadPress(item.key)}
              className="flex min-h-[48px] items-center justify-center rounded-[16px] bg-[var(--bg)] text-[22px] font-medium tabular-nums text-[var(--fg)] transition-transform hover:bg-[var(--ctrl)] active:scale-95 motion-reduce:transition-none"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}
