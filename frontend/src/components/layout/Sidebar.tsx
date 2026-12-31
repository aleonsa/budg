import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router'
import {
  LayoutDashboard,
  ArrowLeftRight,
  CreditCard,
  Wallet,
  Target,
  Tags,
  Zap,
  Repeat2,
  BarChart3,
  Settings,
  LogOut,
  Car,
  MessageCircle,
} from 'lucide-react'
import { BudgLogo } from '@/components/common/BudgLogo'
import { apiBaseUrl } from '@/lib/api/backend'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/agent'
import { useAuth } from '@/stores/auth'

interface NavItem {
  to: string
  label: string
  icon: typeof LayoutDashboard
  secondary?: boolean
}

const PRIMARY_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: LayoutDashboard },
  { to: '/transactions', label: 'Movimientos', icon: ArrowLeftRight },
  { to: '/accounts', label: 'Cuentas', icon: CreditCard },
  { to: '/budgets', label: 'Presupuestos', icon: Wallet },
  { to: '/goals', label: 'Metas', icon: Target },
  { to: '/subscriptions', label: 'Suscripciones', icon: Repeat2 },
  { to: '/loans', label: 'Préstamos', icon: Car },
  { to: '/stats', label: 'Estadísticas', icon: BarChart3 },
]

const SECONDARY_ITEMS: NavItem[] = [
  { to: '/categories', label: 'Categorías', icon: Tags, secondary: true },
  { to: '/rules', label: 'Reglas', icon: Zap, secondary: true },
  { to: '/settings', label: 'Ajustes', icon: Settings, secondary: true },
]

/** Desktop sidebar — hidden on mobile, visible sm+. */
export function Sidebar() {
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false)
  const userMenuRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const user = useAuth((s) => s.user)
  const signOut = useAuth((s) => s.signOut)
  const chatOpen = useAgentStore((s) => s.open)
  const toggleChat = useAgentStore((s) => s.toggle)

  const displayName = user?.name ?? 'Invitado'
  const displayEmail = user?.email ?? 'sesión no iniciada'
  const initial = displayName.charAt(0).toUpperCase()

  useEffect(() => {
    if (!isUserMenuOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      if (!userMenuRef.current?.contains(event.target as Node)) {
        setIsUserMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsUserMenuOpen(false)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isUserMenuOpen])

  const handleSignOut = () => {
    void signOut()
    setIsUserMenuOpen(false)
    navigate('/login', { replace: true })
  }

  return (
    <aside
      className="fixed inset-y-0 left-0 z-40 hidden flex-col bg-[var(--nav)] text-[var(--fg)] sm:flex"
      style={{ width: 'var(--sidebar-width)' }}
    >
      {/* Logo / Brand */}
      <div className="flex items-center gap-2.5 px-5 pt-6 pb-4">
        <BudgLogo size={34} decorative />
        <span className="text-[17px] font-semibold tracking-[-0.04em] text-[var(--fg)]">budg</span>
      </div>

      {/* Nav */}
      <nav
        aria-label="Menú lateral"
        className="flex flex-1 flex-col gap-1 overflow-y-auto px-3.5 py-1"
      >
        {PRIMARY_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              cn(
                'flex min-h-[44px] items-center gap-3 rounded-[14px] px-3.5 text-[14px] font-medium transition-colors',
                isActive
                  ? 'bg-[var(--ctrl)] text-[var(--fg)]'
                  : 'text-[var(--mut)] hover:bg-[var(--ctrl)]/60 hover:text-[var(--fg)]',
              )
            }
          >
            <item.icon className="h-[19px] w-[19px] shrink-0" strokeWidth={1.9} />
            <span className="truncate">{item.label}</span>
          </NavLink>
        ))}

        <div className="mt-auto space-y-1 pt-3">
          <button
            type="button"
            onClick={(event) => toggleChat(event.currentTarget)}
            aria-controls="budg-agent-dialog"
            aria-expanded={chatOpen}
            className={cn(
              'flex min-h-[44px] w-full items-center gap-3 rounded-[14px] px-3.5 text-left text-[14px] font-medium transition-colors',
              chatOpen
                ? 'bg-[var(--fg)] text-[var(--inv)]'
                : 'text-[var(--mut)] hover:bg-[var(--ctrl)]/60 hover:text-[var(--fg)]',
            )}
          >
            <MessageCircle className="h-[19px] w-[19px] shrink-0" strokeWidth={1.9} />
            <span className="truncate">Habla con budg</span>
          </button>

          {SECONDARY_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  'flex min-h-[44px] items-center gap-3 rounded-[14px] px-3.5 text-[14px] font-medium transition-colors',
                  isActive
                    ? 'bg-[var(--ctrl)] text-[var(--fg)]'
                    : 'text-[var(--mut)] hover:bg-[var(--ctrl)]/60 hover:text-[var(--fg)]',
                )
              }
            >
              <item.icon className="h-[19px] w-[19px] shrink-0" strokeWidth={1.9} />
              <span className="truncate">{item.label}</span>
            </NavLink>
          ))}
        </div>
      </nav>

      {/* User menu */}
      <div ref={userMenuRef} className="relative border-t border-[var(--line)]/60 p-2.5">
        {isUserMenuOpen && (
          <div className="absolute bottom-[4.25rem] left-2.5 right-2.5 rounded-2xl border border-[var(--line)] bg-[var(--surf)] p-3 text-[var(--fg)] shadow-[0_8px_24px_var(--sh)]">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--fg)] text-sm font-semibold text-[var(--inv)]">
                {initial}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{displayName}</p>
                <p className="truncate text-xs text-[var(--mut)]">{displayEmail}</p>
              </div>
            </div>

            <div className="mt-3 rounded-lg bg-[var(--ctrl)] px-2.5 py-1.5 text-xs text-[var(--mut)]">
              Producción · {apiBaseUrl || 'mismo origen'}
            </div>

            <div className="mt-2 space-y-1">
              <Link
                to="/settings"
                onClick={() => setIsUserMenuOpen(false)}
                className="flex min-h-[40px] items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium text-[var(--mut)] hover:bg-[var(--ctrl)] hover:text-[var(--fg)]"
              >
                <Settings className="h-3.5 w-3.5" />
                Ajustes
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                className="flex min-h-[40px] w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--mut)] hover:bg-[var(--ctrl)] hover:text-[var(--fg)]"
              >
                <LogOut className="h-3.5 w-3.5" />
                Cerrar sesión
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setIsUserMenuOpen((open) => !open)}
          className="flex min-h-[44px] w-full items-center gap-2.5 rounded-[14px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--ctrl)]"
          aria-expanded={isUserMenuOpen}
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--fg)] text-xs font-semibold text-[var(--inv)]">
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-[var(--fg)]">{displayName}</p>
            <p className="truncate text-[11px] text-[var(--mut)]">{displayEmail}</p>
          </div>
        </button>
      </div>
    </aside>
  )
}
