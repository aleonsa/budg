import { ChatTriggerButton } from '@/components/agent/ChatTriggerButton'
import { cn } from '@/lib/utils'
import { MobileUserMenu } from './MobileUserMenu'

interface HeaderProps {
  title: string
  subtitle?: string
  /** Right-side action (button, etc.) */
  action?: React.ReactNode
  /** Show "Habla con budg" trigger on mobile (desktop uses Sidebar) */
  showAssistant?: boolean
  /** Show user menu on mobile (hidden sm+ since sidebar has the equivalent) */
  showSettings?: boolean
}

/** Top header bar — shows on all breakpoints, adapts content. */
export function Header({
  title,
  subtitle,
  action,
  showAssistant = false,
  showSettings = true,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 flex min-h-14 items-center gap-2 border-b border-[var(--line)]/60 bg-[var(--bg)]/95 px-2.5 py-2 pt-safe backdrop-blur supports-[backdrop-filter]:bg-[var(--bg)]/90">
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <h1 className="truncate text-[16px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
          {title}
        </h1>
        {subtitle && <p className="truncate text-xs leading-tight text-[var(--mut)]">{subtitle}</p>}
      </div>

      {action}

      {showAssistant && <ChatTriggerButton className="sm:hidden" />}

      {showSettings && <MobileUserMenu />}
    </header>
  )
}

/** Compact page section wrapper for consistent spacing. */
export function PageSection({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return <div className={cn('space-y-2.5', className)}>{children}</div>
}

/** Section heading used inside pages. */
export function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="px-0.5 text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--mut)]">
      {children}
    </h2>
  )
}
