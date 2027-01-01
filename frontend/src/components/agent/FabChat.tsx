import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { ArrowUp, ChevronLeft, Paperclip, Square, SquarePen, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { ToolActivity } from '@/components/agent/ToolActivity'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { useViewContext } from '@/hooks/useViewContext'
import {
  fileToAttachedImage,
  ImageValidationError,
  MAX_IMAGES_PER_MESSAGE,
  toAgentImage,
  type AttachedImage,
} from '@/lib/agent/images'
import type { AgentProposal } from '@/lib/agent/types'
import { today } from '@/lib/date'
import { formatMoney } from '@/lib/format'
import { normalizeText } from '@/lib/local-parser'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { useAgentStore, type ChatTurn, type TurnProposalState } from '@/stores/agent'
import type { AccentColor, Category, Cents } from '@/types'

const SUGGESTIONS = [
  '¿En qué gasté más este mes?',
  'cuánto en comida',
  'más de 500',
  '95 uber con débito',
]

const AgentMarkdown = lazy(() =>
  import('@/components/agent/AgentMarkdown').then((module) => ({ default: module.AgentMarkdown })),
)

export function FabChat() {
  const open = useAgentStore((state) => state.open)
  const setOpen = useAgentStore((state) => state.setOpen)
  const mutationExecutionCount = useAgentStore((state) => state.mutationExecutionCount)
  const refreshCount = useAgentStore((state) => state.refreshCount)
  const queryClient = useQueryClient()

  useEffect(() => {
    if (mutationExecutionCount > 0 || refreshCount > 0) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      void queryClient.invalidateQueries({ queryKey: queryKeys.categories })
      void queryClient.invalidateQueries({ queryKey: queryKeys.rules })
      void queryClient.invalidateQueries({ queryKey: queryKeys.loans })
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgets })
      void queryClient.invalidateQueries({ queryKey: queryKeys.savingsGoals })
      void queryClient.invalidateQueries({ queryKey: queryKeys.savingsOverview })
      void queryClient.invalidateQueries({ queryKey: queryKeys.recurringTransactions })
      void queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases })
      void queryClient.invalidateQueries({ queryKey: queryKeys.yieldReconciliations })
    }
  }, [mutationExecutionCount, refreshCount, queryClient])

  if (!open) return null

  return <ChatPanel onClose={() => setOpen(false)} />
}

function ChatPanel({ onClose }: { onClose: () => void }) {
  const turns = useAgentStore((state) => state.turns)
  const loading = useAgentStore((state) => state.loading)
  const confirmationInFlight = useAgentStore((state) => state.confirmationInFlight)
  const pendingConfirmation = useAgentStore((state) => state.pendingConfirmation)
  const error = useAgentStore((state) => state.error)
  const draft = useAgentStore((state) => state.draft)
  const clearDraft = useAgentStore((state) => state.clearDraft)
  const send = useAgentStore((state) => state.send)
  const stop = useAgentStore((state) => state.stop)
  const reset = useAgentStore((state) => state.reset)
  const viewContext = useViewContext()
  const queryClient = useQueryClient()
  const categories = queryClient.getQueryData<Category[]>(queryKeys.categories) ?? []

  const [input, setInput] = useState(() => draft)
  const [attachments, setAttachments] = useState<AttachedImage[]>([])
  const [attachError, setAttachError] = useState<string | null>(null)
  const [mobileModal, setMobileModal] = useState(() => window.innerWidth < 640)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const panelRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const attachmentsRef = useRef<AttachedImage[]>([])
  const attachmentGenerationRef = useRef(0)

  const expiresAtMs = pendingConfirmation?.expiresAt?.getTime() ?? null
  useEffect(() => {
    if (expiresAtMs === null) return
    const current = Date.now()
    setNowMs(current)
    const remainingMs = expiresAtMs - current
    if (remainingMs <= 0) return
    const timer = window.setTimeout(() => setNowMs(Date.now()), remainingMs + 50)
    return () => window.clearTimeout(timer)
  }, [expiresAtMs])

  const confirmationExpired = expiresAtMs !== null && expiresAtMs <= nowMs

  attachmentsRef.current = attachments

  const lastTurn = turns.at(-1)
  const lastContentSize = lastTurn?.content.length ?? 0
  const lastToolCount = lastTurn?.toolActivity?.length ?? 0

  useEffect(() => {
    if (!draft) return
    setInput((current) => {
      if (!current.trim()) return draft
      if (current.trim() === draft.trim()) return current
      return `${current.trimEnd()}\n${draft}`
    })
    clearDraft()
  }, [draft, clearDraft])

  useEffect(() => {
    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    bottomRef.current?.scrollIntoView?.({ behavior: prefersReducedMotion ? 'auto' : 'smooth' })
  }, [turns.length, lastContentSize, lastToolCount, loading])

  useEffect(() => {
    const savedTrigger = useAgentStore.getState().triggerEl
    const previousFocus =
      savedTrigger ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    panelRef.current?.focus()
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])

  useEffect(() => {
    const updateMode = () => setMobileModal(window.innerWidth < 640)
    window.addEventListener('resize', updateMode)
    return () => window.removeEventListener('resize', updateMode)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !confirmationInFlight) {
        onClose()
        return
      }
      if (event.key !== 'Tab' || !mobileModal || !panelRef.current) return

      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], textarea:not(:disabled), input:not([type="file"]):not(:disabled)',
        ),
      )
      if (focusable.length === 0) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === panelRef.current)
      ) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [confirmationInFlight, mobileModal, onClose])

  useEffect(
    () => () => {
      attachmentGenerationRef.current++
      attachmentsRef.current.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl))
    },
    [],
  )

  const addFiles = async (files: FileList | File[]) => {
    setAttachError(null)
    const incoming = Array.from(files)
    if (incoming.length === 0) return

    const room = MAX_IMAGES_PER_MESSAGE - attachments.length
    if (room <= 0) {
      setAttachError(`Máximo ${MAX_IMAGES_PER_MESSAGE} imágenes por mensaje.`)
      return
    }

    const accepted: AttachedImage[] = []
    const generation = attachmentGenerationRef.current
    for (const file of incoming.slice(0, room)) {
      try {
        accepted.push(await fileToAttachedImage(file))
      } catch (err) {
        if (generation !== attachmentGenerationRef.current) {
          accepted.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl))
          return
        }
        setAttachError(
          err instanceof ImageValidationError ? err.message : 'No se pudo adjuntar la imagen.',
        )
      }
    }
    if (generation !== attachmentGenerationRef.current) {
      accepted.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl))
      return
    }
    if (accepted.length > 0) {
      setAttachments((current) => {
        const available = MAX_IMAGES_PER_MESSAGE - current.length
        const added = accepted.slice(0, available)
        accepted
          .slice(available)
          .forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl))
        return [...current, ...added]
      })
    }
  }

  const removeAttachment = (id: string) => {
    setAttachments((current) => {
      const target = current.find((attachment) => attachment.id === id)
      if (target) URL.revokeObjectURL(target.previewUrl)
      return current.filter((attachment) => attachment.id !== id)
    })
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const imageFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)
    if (imageFiles.length === 0) return
    event.preventDefault()
    void addFiles(imageFiles)
  }

  const sendMessage = (text: string, confirmationToken?: string) => {
    attachmentGenerationRef.current++
    const images = attachments.map(toAgentImage)
    void send(text, viewContext, confirmationToken, images.length > 0 ? images : undefined)
    attachments.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl))
    setInput('')
    setAttachments([])
    setAttachError(null)
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if ((!input.trim() && attachments.length === 0) || loading) return
    sendMessage(input)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if ((input.trim() || attachments.length > 0) && !loading) sendMessage(input)
    }
  }

  const handleReset = () => {
    attachmentGenerationRef.current++
    attachments.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl))
    setAttachments([])
    setAttachError(null)
    setInput('')
    reset()
  }

  const handleConfirmToken = (token: string) => {
    if (!pendingConfirmation || pendingConfirmation.token !== token || loading) return
    if (
      pendingConfirmation.expiresAt !== null &&
      pendingConfirmation.expiresAt.getTime() <= Date.now()
    ) {
      setNowMs(Date.now())
      return
    }
    void send('Sí, confirmo.', viewContext, token)
  }

  const handleCancelPending = () => {
    if (!pendingConfirmation || loading) return
    void send('No, cancela esa acción.', viewContext)
  }

  const hasMatchingTurnProposal =
    pendingConfirmation !== null &&
    turns.some(
      (turn) =>
        turn.proposal?.token === pendingConfirmation.token &&
        (turn.proposal.resolution === 'pending' || turn.proposal.resolution === 'uncertain'),
    )
  const canSend = (input.trim().length > 0 || attachments.length > 0) && !loading

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/35 backdrop-blur-[2px] sm:hidden"
        onClick={confirmationInFlight ? undefined : onClose}
        aria-hidden="true"
      />
      <div
        id="budg-agent-dialog"
        ref={panelRef}
        role="dialog"
        aria-modal={mobileModal || undefined}
        aria-labelledby="budg-agent-title"
        tabIndex={-1}
        className={cn(
          'budg-anim-sheet fixed z-50 flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--fg)] shadow-2xl outline-none',
          'inset-0 sm:inset-auto sm:bottom-6 sm:right-6 sm:h-[42.5rem] sm:max-h-[calc(100dvh-4rem)] sm:w-[30rem] sm:rounded-[28px] sm:border sm:border-[var(--line)]',
        )}
      >
        {/* Header: < Habla con budg + Nueva conversación */}
        <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 px-3 pt-safe sm:px-4 sm:pt-3">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={onClose}
              disabled={confirmationInFlight}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-colors hover:bg-[var(--ctrl)] disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
              aria-label="Cerrar asistente budg"
            >
              <ChevronLeft className="h-6 w-6" aria-hidden="true" />
            </button>
            <h2
              id="budg-agent-title"
              className="truncate text-[20px] font-semibold tracking-[-0.02em] text-[var(--fg)]"
            >
              Habla con budg
            </h2>
          </div>

          <button
            type="button"
            onClick={handleReset}
            disabled={turns.length === 0 || confirmationInFlight}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--mut)] transition-colors hover:bg-[var(--ctrl)] hover:text-[var(--fg)] disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
            aria-label="Nueva conversación"
            title="Nueva conversación"
          >
            <SquarePen className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        </header>

        {/* Conversation feed */}
        <div
          className="flex-1 overflow-y-auto px-4 py-4"
          role="log"
          aria-live="polite"
          aria-busy={loading}
        >
          {turns.length === 0 ? (
            <EmptyState />
          ) : (
            <div className="flex flex-col gap-3.5">
              {turns.map((turn) => (
                <Message
                  key={turn.id}
                  turn={turn}
                  categories={categories}
                  activeConfirmationToken={!loading ? (pendingConfirmation?.token ?? null) : null}
                  confirmationExpired={confirmationExpired}
                  onConfirm={handleConfirmToken}
                  onCancel={handleCancelPending}
                />
              ))}
              <div ref={bottomRef} />
            </div>
          )}
          {error && turns.length === 0 && (
            <div
              role="alert"
              className="mt-3 rounded-[20px] bg-[var(--ros)] p-3.5 text-xs text-[var(--rosi)]"
            >
              {error}
            </div>
          )}
        </div>

        {/* Fallback confirmation card if pendingConfirmation exists without a matching turn proposal */}
        {pendingConfirmation && !loading && !hasMatchingTurnProposal && (
          <div className="mx-4 mb-2 rounded-[20px] bg-[var(--surf)] p-4">
            <ProposalCard
              proposal={{
                toolName: pendingConfirmation.toolName,
                token: pendingConfirmation.token,
                data: pendingConfirmation.proposal ?? null,
                resolution: 'pending',
              }}
              categories={categories}
              canAct
              expired={confirmationExpired}
              onConfirm={() => handleConfirmToken(pendingConfirmation.token)}
              onCancel={handleCancelPending}
            />
          </div>
        )}

        {/* Bottom suggestions + rounded composer */}
        <div className="shrink-0 bg-[var(--bg)] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2 sm:pb-4">
          <div className="scrollbar-hide -mx-4 mb-2.5 flex gap-2 overflow-x-auto px-4 py-0.5">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                disabled={loading}
                onClick={() => void send(suggestion, viewContext)}
                className="inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-transform active:scale-95 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
              >
                {suggestion}
              </button>
            ))}
          </div>

          <form
            onSubmit={handleSubmit}
            className="rounded-[28px] bg-[var(--surf)] px-2 py-1.5 shadow-[0_2px_10px_var(--sh)]"
          >
            {(attachments.length > 0 || attachError) && (
              <AttachmentPreview
                attachments={attachments}
                error={attachError}
                onRemove={removeAttachment}
              />
            )}
            <div className="flex items-end gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic"
                multiple
                className="hidden"
                onChange={(event) => {
                  if (event.target.files) void addFiles(event.target.files)
                  event.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={loading || attachments.length >= MAX_IMAGES_PER_MESSAGE}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--mut)] transition-colors hover:bg-[var(--ctrl)] hover:text-[var(--fg)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
                aria-label="Adjuntar imagen"
              >
                <Paperclip className="h-[18px] w-[18px]" aria-hidden="true" />
              </button>
              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                disabled={loading}
                placeholder="Pregunta o registra algo"
                aria-label="Mensaje"
                rows={1}
                className="field-sizing-content max-h-40 min-h-11 flex-1 resize-none bg-transparent px-1 py-2.5 text-[15px] leading-5 text-[var(--fg)] outline-none placeholder:text-[var(--mut)] disabled:opacity-50"
              />
              {loading && !confirmationInFlight ? (
                <button
                  type="button"
                  onClick={stop}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] text-[var(--fg)]"
                  aria-label="Detener respuesta"
                >
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                </button>
              ) : loading ? (
                <span
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--ctrl)] text-[var(--mut)]"
                  aria-label="Confirmando acción"
                >
                  <span className="h-2 w-2 animate-pulse rounded-full bg-current motion-reduce:animate-none" />
                </span>
              ) : (
                <button
                  type="submit"
                  disabled={!canSend}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--fg)] text-[var(--inv)] transition-transform active:scale-95 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
                  aria-label="Enviar mensaje"
                >
                  <ArrowUp className="h-5 w-5" aria-hidden="true" />
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </>
  )
}

// ── Proposal Card helpers (runtime boundary parsing, no `any`) ──

function readString(obj: AgentProposal, key: string): string | null {
  const val = obj[key]
  return typeof val === 'string' && val.trim() ? val.trim() : null
}

function readSafeCents(obj: AgentProposal, keys: readonly string[]): Cents | null {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'number' && Number.isSafeInteger(val)) {
      return val
    }
  }
  return null
}

function readPositiveInt(obj: AgentProposal, key: string): number | null {
  const val = obj[key]
  return typeof val === 'number' && Number.isInteger(val) && val > 0 ? val : null
}

function formatProposalDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso
  const ref = today()
  if (iso === ref) return 'hoy'
  const [y, m, d] = ref.split('-').map(Number)
  const shift = (delta: number) => {
    const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta))
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
  }
  if (iso === shift(-1)) return 'ayer'
  if (iso === shift(-2)) return 'antier'
  return new Date(`${iso}T00:00:00`).toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

function proposalHeading(toolName: string): string {
  if (toolName.startsWith('delete_')) return 'Voy a eliminar esto'
  if (toolName.startsWith('update_') || toolName.startsWith('reconcile_')) {
    return 'Voy a actualizar esto'
  }
  if (toolName === 'undo_change') return 'Voy a deshacer este cambio'
  if (
    toolName.startsWith('create_') ||
    toolName.startsWith('pay_') ||
    toolName.startsWith('record_')
  ) {
    return 'Voy a registrar esto'
  }
  return 'Confirma esta acción'
}

function proposalActionLabel(toolName: string): string {
  if (toolName.startsWith('delete_')) return 'Eliminar'
  if (toolName.startsWith('update_')) return 'Guardar'
  if (
    toolName.startsWith('create_') ||
    toolName.startsWith('pay_') ||
    toolName.startsWith('record_')
  ) {
    return 'Registrar'
  }
  return 'Confirmar'
}

function proposalResolvedLabel(toolName: string): string {
  if (toolName.startsWith('delete_')) return 'Eliminado'
  if (toolName.startsWith('update_')) return 'Actualizado'
  if (
    toolName.startsWith('create_') ||
    toolName.startsWith('pay_') ||
    toolName.startsWith('record_')
  ) {
    return 'Registrado'
  }
  return 'Confirmado'
}

function resolveProposalAvatar(
  data: AgentProposal | null,
  categories: Category[],
): { icon: string; color: AccentColor } {
  const catName = data ? readString(data, 'categoryName') : null
  if (catName) {
    const norm = normalizeText(catName)
    const found = categories.find((c) => normalizeText(c.name) === norm)
    if (found) return { icon: found.icon, color: found.color }
  }
  const txType = data ? readString(data, 'type') : null
  if (txType === 'income') return { icon: 'Briefcase', color: 'green' }
  if (txType === 'transfer') return { icon: 'Repeat', color: 'gray' }
  return { icon: 'Tag', color: 'orange' }
}

function ProposalCard({
  proposal,
  categories,
  fallbackMarkdown,
  canAct,
  expired = false,
  onConfirm,
  onCancel,
}: {
  proposal: TurnProposalState
  categories: Category[]
  fallbackMarkdown?: string
  canAct: boolean
  expired?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const data = proposal.data
  const txType = data ? readString(data, 'type') : null
  const title = data
    ? (readString(data, 'description') ??
      readString(data, 'name') ??
      readString(data, 'merchant') ??
      readString(data, 'accountName'))
    : null
  const amountCents = data
    ? readSafeCents(data, [
        'amountCents',
        'totalAmountCents',
        'targetAmountCents',
        'paymentAmountCents',
        'monthlyPaymentCents',
        'balanceCents',
        'creditLimitCents',
      ])
    : null
  const categoryName = data ? readString(data, 'categoryName') : null
  const accountName = data ? readString(data, 'accountName') : null
  const transferTo = data ? readString(data, 'transferToAccountName') : null
  const merchant = data ? readString(data, 'merchant') : null
  const dateIso = data ? (readString(data, 'date') ?? readString(data, 'startDate')) : null
  const msiCount = data ? readPositiveInt(data, 'installmentCount') : null

  const accountLabel = accountName && transferTo ? `${accountName} → ${transferTo}` : accountName
  const subtitleParts = [
    categoryName,
    accountLabel && accountLabel !== title ? accountLabel : null,
    merchant && merchant.toLowerCase() !== (title ?? '').toLowerCase() ? merchant : null,
    dateIso ? formatProposalDate(dateIso) : null,
    msiCount ? `${msiCount} MSI` : null,
  ].filter(Boolean)

  const hasStructuredCard = Boolean(title || amountCents !== null)
  // Keep assistant's full markdown explanation visible for every tool except create_transaction,
  // where the structured card already surfaces all confirmed fields.
  const showDetailsMarkdown =
    Boolean(fallbackMarkdown?.trim()) &&
    (!hasStructuredCard || proposal.toolName !== 'create_transaction')
  const avatar = resolveProposalAvatar(data, categories)
  const isIncome = txType === 'income'

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-[var(--mut)]">{proposalHeading(proposal.toolName)}</p>

      {hasStructuredCard && (
        <div className="flex items-center gap-3">
          <CategoryAvatar name={avatar.icon} color={avatar.color} size="md" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-semibold text-[var(--fg)]">
              {title ?? 'Movimiento'}
            </p>
            {subtitleParts.length > 0 && (
              <p className="truncate text-[13px] text-[var(--mut)]">{subtitleParts.join(', ')}</p>
            )}
          </div>
          {amountCents !== null && (
            <span
              className={cn(
                'shrink-0 text-[20px] font-semibold tabular-nums',
                isIncome ? 'text-[var(--pos)]' : 'text-[var(--fg)]',
              )}
            >
              {isIncome
                ? `+${formatMoney(Math.abs(amountCents))}`
                : formatMoney(Math.abs(amountCents))}
            </span>
          )}
        </div>
      )}

      {showDetailsMarkdown && fallbackMarkdown && (
        <div className="text-sm text-[var(--fg)]">
          <Suspense fallback={<p className="text-sm leading-6">{fallbackMarkdown}</p>}>
            <AgentMarkdown>{fallbackMarkdown}</AgentMarkdown>
          </Suspense>
        </div>
      )}

      {!hasStructuredCard && !showDetailsMarkdown && (
        <p className="text-sm text-[var(--fg)]">Revisa la propuesta antes de confirmar.</p>
      )}

      {proposal.resolution === 'uncertain' && !(canAct && expired) && (
        <p role="alert" className="text-[13px] font-medium text-[var(--ocri)]">
          {proposal.toolName.startsWith('create_') ||
          proposal.toolName.startsWith('pay_') ||
          proposal.toolName.startsWith('record_')
            ? canAct
              ? 'No sabemos si se registró. Revisa tus movimientos antes de repetir o reintenta.'
              : 'Revisa tus movimientos: no sabemos si se registró.'
            : canAct
              ? 'No sabemos si se aplicó. Revisa tus datos antes de repetir o reintenta.'
              : 'Revisa tus datos: no sabemos si se aplicó.'}
        </p>
      )}

      {(proposal.resolution === 'pending' || proposal.resolution === 'uncertain') &&
        canAct &&
        expired && (
          <p role="alert" className="text-[13px] font-medium text-[var(--neg)]">
            {proposal.resolution === 'uncertain'
              ? proposal.toolName.startsWith('create_') ||
                proposal.toolName.startsWith('pay_') ||
                proposal.toolName.startsWith('record_')
                ? 'Esta propuesta expiró y no sabemos si se registró. Revisa tus movimientos antes de repetir.'
                : 'Esta propuesta expiró y no sabemos si se aplicó. Revisa tus datos antes de repetir.'
              : 'Esta propuesta expiró. Pídelo de nuevo.'}
          </p>
        )}

      {(proposal.resolution === 'pending' || proposal.resolution === 'uncertain') && canAct && (
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <button
            type="button"
            onClick={onCancel}
            className="flex h-12 items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={expired}
            onClick={onConfirm}
            className="flex h-12 items-center justify-center rounded-full bg-[var(--fg)] text-[14px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] disabled:opacity-40 motion-reduce:transition-none"
          >
            {proposal.resolution === 'uncertain'
              ? 'Reintentar'
              : proposalActionLabel(proposal.toolName)}
          </button>
        </div>
      )}

      {proposal.resolution === 'confirmed' && (
        <p className="text-[14px] font-semibold text-[var(--pos)]">
          {proposalResolvedLabel(proposal.toolName)}
        </p>
      )}

      {proposal.resolution === 'cancelled' && (
        <p className="text-[14px] font-semibold text-[var(--mut)]">Cancelado</p>
      )}

      {proposal.resolution === 'failed' && (
        <p className="text-[14px] font-semibold text-[var(--neg)]">No se confirmó</p>
      )}
    </div>
  )
}

function Message({
  turn,
  categories,
  activeConfirmationToken,
  confirmationExpired,
  onConfirm,
  onCancel,
}: {
  turn: ChatTurn
  categories: Category[]
  activeConfirmationToken: string | null
  confirmationExpired: boolean
  onConfirm: (token: string) => void
  onCancel: () => void
}) {
  if (turn.role === 'user') {
    return (
      <div className="flex w-full justify-end">
        <div className="flex max-w-[80%] flex-col items-end gap-2">
          {turn.images && turn.images.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {turn.images.map((image, index) => (
                <img
                  key={`${turn.id}-image-${index}`}
                  src={image.data}
                  alt={`Adjunto ${index + 1}`}
                  className="max-h-56 max-w-full rounded-2xl object-cover shadow-sm ring-1 ring-[var(--line)]"
                />
              ))}
            </div>
          )}
          {turn.content ? (
            <div className="rounded-[20px] rounded-br-[6px] bg-[var(--fg)] px-4 py-3 text-[15px] leading-snug break-words whitespace-pre-wrap text-[var(--inv)]">
              {turn.content}
            </div>
          ) : (
            <span className="text-xs text-[var(--mut)]">Imagen adjunta</span>
          )}
        </div>
      </div>
    )
  }

  const streaming = turn.status === 'sending'
  const hasTools = Boolean(turn.toolActivity?.length)

  return (
    <div className="w-full min-w-0 rounded-[20px] bg-[var(--surf)] p-[18px]">
      {streaming && !turn.content && !hasTools ? (
        <TypingDots />
      ) : turn.proposal ? (
        <>
          {hasTools && <ToolActivity steps={turn.toolActivity ?? []} streaming={streaming} />}
          <ProposalCard
            proposal={turn.proposal}
            categories={categories}
            fallbackMarkdown={turn.content}
            canAct={
              activeConfirmationToken !== null && turn.proposal.token === activeConfirmationToken
            }
            expired={
              activeConfirmationToken !== null &&
              turn.proposal.token === activeConfirmationToken &&
              confirmationExpired
            }
            onConfirm={() => onConfirm(turn.proposal!.token)}
            onCancel={onCancel}
          />
        </>
      ) : (
        <>
          {hasTools && <ToolActivity steps={turn.toolActivity ?? []} streaming={streaming} />}
          {turn.content && turn.status !== 'error' && (
            <Suspense fallback={<p className="text-sm leading-6">{turn.content}</p>}>
              <AgentMarkdown>{turn.content}</AgentMarkdown>
            </Suspense>
          )}
          {streaming && <StreamingCursor />}
        </>
      )}
      {turn.status === 'error' && (
        <p role="alert" className="mt-1 text-xs text-[var(--neg)]">
          {turn.content || 'No se pudo completar la respuesta.'}
        </p>
      )}
      {turn.status === 'aborted' && !turn.content && !hasTools && (
        <p className="text-xs text-[var(--mut)]">Respuesta detenida.</p>
      )}
    </div>
  )
}

function TypingDots() {
  return (
    <span className="flex items-center gap-1 py-1" aria-label="El asistente está escribiendo">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="h-2 w-2 animate-bounce rounded-full bg-[var(--mut)] motion-reduce:animate-none"
          style={{ animationDelay: `${delay}ms` }}
          aria-hidden="true"
        />
      ))}
    </span>
  )
}

function StreamingCursor() {
  return (
    <span
      className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-[var(--mut)] align-baseline motion-reduce:animate-none"
      aria-hidden="true"
    />
  )
}

function EmptyState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
      <h3 className="text-[18px] font-semibold tracking-tight text-[var(--fg)]">
        ¿En qué te ayudo?
      </h3>
      <p className="max-w-xs text-[13px] text-[var(--mut)]">
        Pregunta sobre tus gastos, sube la foto de un ticket o pide registrar un movimiento. Nada se
        guarda sin tu confirmación.
      </p>
    </div>
  )
}

function AttachmentPreview({
  attachments,
  error,
  onRemove,
}: {
  attachments: AttachedImage[]
  error: string | null
  onRemove: (id: string) => void
}) {
  return (
    <div className="px-2 pb-2 pt-1">
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((image) => (
            <div key={image.id} className="group relative">
              <img
                src={image.previewUrl}
                alt={image.name}
                className="h-14 w-14 rounded-xl object-cover ring-1 ring-[var(--line)]"
              />
              <button
                type="button"
                onClick={() => onRemove(image.id)}
                aria-label={`Quitar ${image.name}`}
                className="absolute -right-3 -top-3 flex h-11 w-11 items-center justify-center rounded-full opacity-100 transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--fg)] text-[var(--inv)] shadow">
                  <X className="h-3 w-3" aria-hidden="true" />
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-[var(--neg)]">
          {error}
        </p>
      )}
    </div>
  )
}
