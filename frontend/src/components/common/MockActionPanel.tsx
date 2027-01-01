import { useEffect, useId, useRef, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button, Card } from '@/components/ui'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

interface MockActionPanelProps {
  open: boolean
  title: string
  description: string
  submitLabel?: string
  onClose: () => void
  onSubmit?: () => void
  submitting?: boolean
  submitVariant?: 'default' | 'destructive'
  children: React.ReactNode
}

export function MockActionPanel({
  open,
  title,
  description,
  submitLabel = 'Guardar',
  onClose,
  onSubmit,
  submitting = false,
  submitVariant = 'default',
  children,
}: MockActionPanelProps) {
  const titleId = useId()
  const descriptionId = useId()
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  // Lock body scroll while open
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  useEffect(() => {
    if (!open) return

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()

    return () => {
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [open])

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return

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
  }

  if (!open) return null

  const handleSubmit = () => {
    if (submitting || !onSubmit) return
    onSubmit()
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <Card
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={handleKeyDown}
        className="budg-anim-sheet max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-t-[28px] border-[var(--line)] bg-[var(--surf)] p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-[var(--fg)] shadow-[0_16px_48px_var(--sh)] sm:rounded-[24px] sm:p-5"
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="pt-1">
            <h2 id={titleId} className="text-[15px] font-semibold text-[var(--fg)]">
              {title}
            </h2>
            <p id={descriptionId} className="mt-1 text-xs text-[var(--mut)]">
              {description}
            </p>
          </div>
          <Button
            ref={closeButtonRef}
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            className="min-h-11 rounded-full px-4"
          >
            Cerrar
          </Button>
        </div>

        <div className="mt-4 space-y-3">{children}</div>

        {onSubmit && (
          <div className="mt-5 flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={submitting}
              className="min-h-11 rounded-full px-4"
            >
              Cancelar
            </Button>
            <Button
              variant={submitVariant}
              size="sm"
              onClick={handleSubmit}
              disabled={submitting}
              className="min-h-11 rounded-full px-5"
            >
              {submitting ? 'Guardando…' : submitLabel}
            </Button>
          </div>
        )}
      </Card>
    </div>,
    document.body,
  )
}
