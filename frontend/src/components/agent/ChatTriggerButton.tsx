import { MessageCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/agent'

interface ChatTriggerButtonProps {
  className?: string
}

/**
 * Circular "Habla con budg" button shown top-right on primary mobile screens.
 * Opens the existing agent chat panel without leaving the current route.
 */
export function ChatTriggerButton({ className }: ChatTriggerButtonProps) {
  const open = useAgentStore((state) => state.open)
  const toggle = useAgentStore((state) => state.toggle)

  return (
    <button
      type="button"
      onClick={(event) => toggle(event.currentTarget)}
      aria-label="Habla con budg"
      title="Habla con budg"
      aria-controls="budg-agent-dialog"
      aria-expanded={open}
      className={cn(
        'flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--seg)] text-[var(--fg)] transition-transform duration-150 hover:bg-[var(--ctrl)] active:scale-95 motion-reduce:transition-none',
        className,
      )}
    >
      <MessageCircle className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
    </button>
  )
}
