import { cn } from '@/lib/utils'

interface EmptyStateProps {
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}

/** Placeholder for empty lists / no data states. */
export function EmptyState({ title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-1.5 rounded-[22px] bg-[var(--surf)] px-5 py-10 text-center',
        className,
      )}
    >
      <p className="text-[15px] font-semibold text-[var(--fg)]">{title}</p>
      {description && <p className="max-w-xs text-[13px] text-[var(--mut)]">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
