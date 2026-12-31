import { X } from 'lucide-react'
import { useToastStore } from '@/stores/toast'

/**
 * Top pill status notification with optional async Undo action.
 * Rendered once in AppShell.
 */
export function Toast() {
  const current = useToastStore((state) => state.current)
  const runUndo = useToastStore((state) => state.runUndo)
  const dismiss = useToastStore((state) => state.dismiss)

  if (!current) return null

  return (
    <div className="pointer-events-none fixed inset-x-4 top-3 z-[60] flex justify-center pt-safe">
      <div
        role="status"
        aria-live="polite"
        className="budg-anim-swap pointer-events-auto flex min-h-[52px] w-full max-w-md items-center justify-between gap-2 rounded-full bg-[var(--fg)] py-1.5 pl-5 pr-2 text-[14px] font-medium text-[var(--inv)] shadow-[0_8px_24px_var(--sh)]"
      >
        <div className="min-w-0 flex-1">
          <p className="truncate">{current.message}</p>
          {current.undoError && (
            <p role="alert" className="text-xs text-[var(--neg)]">
              {current.undoError}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {current.onUndo && (
            <button
              type="button"
              disabled={current.undoPending}
              onClick={() => void runUndo()}
              className="flex min-h-[44px] items-center rounded-full px-3 text-[13px] font-semibold text-[var(--undo)] transition-opacity hover:opacity-85 disabled:opacity-50"
            >
              {current.undoPending ? 'Deshaciendo…' : 'Deshacer'}
            </button>
          )}
          <button
            type="button"
            disabled={current.undoPending}
            onClick={dismiss}
            aria-label="Cerrar notificación"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--inv)]/80 hover:text-[var(--inv)] disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  )
}
