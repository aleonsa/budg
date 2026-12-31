import { X } from 'lucide-react'
import { useToastStore } from '@/stores/toast'

/**
 * Top pill status notification. Rendered once in AppShell.
 */
export function Toast() {
  const current = useToastStore((state) => state.current)
  const dismiss = useToastStore((state) => state.dismiss)

  if (!current) return null

  return (
    <div className="pointer-events-none fixed inset-x-4 top-3 z-[60] flex justify-center pt-safe">
      <div
        role="status"
        aria-live="polite"
        className="budg-anim-swap pointer-events-auto flex min-h-[52px] w-full max-w-md items-center justify-between gap-3 rounded-full bg-[var(--fg)] px-5 py-2 text-[14px] font-medium text-[var(--inv)] shadow-[0_8px_24px_var(--sh)]"
      >
        <span className="truncate">{current.message}</span>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Cerrar notificación"
          className="flex h-11 w-11 -mr-3 shrink-0 items-center justify-center rounded-full text-[var(--inv)]/80 hover:text-[var(--inv)]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
