import { useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import {
  LayoutDashboard,
  ArrowLeftRight,
  CreditCard,
  Target,
  Menu,
  Tags,
  ListFilter,
  BarChart3,
  Settings,
  Repeat2,
  Wallet,
  Plus,
  Car,
  MessageCircle,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Sheet } from '@/components/ui/sheet'
import { useAgentStore } from '@/stores/agent'
import { useQuickActionStore } from '@/stores/quickAction'

/** Left 2 items shown in bottom bar */
const LEFT_BOTTOM_ITEMS = [
  { to: '/', label: 'Inicio', icon: LayoutDashboard },
  { to: '/transactions', label: 'Mov.', icon: ArrowLeftRight },
]

/** Right 1 item before "Más" */
const RIGHT_BOTTOM_ITEMS = [{ to: '/accounts', label: 'Cuentas', icon: CreditCard }]

/** Secondary routes reachable from the "Más" sheet. */
const SECONDARY_ITEMS = [
  { to: '/budgets', label: 'Presupuestos', icon: Wallet },
  { to: '/goals', label: 'Metas', icon: Target },
  { to: '/loans', label: 'Préstamos', icon: Car },
  { to: '/subscriptions', label: 'Suscripciones', icon: Repeat2 },
  { to: '/stats', label: 'Estadísticas', icon: BarChart3 },
  { to: '/categories', label: 'Categorías', icon: Tags },
  { to: '/rules', label: 'Reglas', icon: ListFilter },
  { to: '/settings', label: 'Configuración', icon: Settings },
]

/** Mobile bottom navigation — visible only below sm. */
export function BottomNav() {
  const location = useLocation()
  const navigate = useNavigate()
  const [moreOpen, setMoreOpen] = useState(false)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const openQuickAction = useQuickActionStore((s) => s.openQuickAction)
  const openAssistant = useAgentStore((s) => s.setOpen)

  const isActive = (to: string) =>
    to === '/' ? location.pathname === '/' : location.pathname.startsWith(to)

  const isSecondaryActive = SECONDARY_ITEMS.some((i) => isActive(i.to))

  return (
    <>
      <nav
        aria-label="Principal"
        className="fixed inset-x-0 bottom-0 z-40 grid min-h-[76px] grid-cols-5 items-center border-t border-[var(--line)]/60 bg-[var(--nav)] pb-safe sm:hidden"
      >
        {/* Left items */}
        {LEFT_BOTTOM_ITEMS.map((item) => {
          const active = isActive(item.to)
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className="flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 transition-transform active:scale-95 motion-reduce:transition-none"
            >
              <span
                className={cn(
                  'flex flex-col items-center justify-center gap-0.5 transition-colors',
                  active ? 'font-semibold text-[var(--fg)]' : 'text-[var(--mut)]',
                )}
              >
                <item.icon className="h-[22px] w-[22px]" strokeWidth={active ? 2.1 : 1.8} />
                <span
                  className={cn(
                    'text-[11px] leading-tight tracking-tight',
                    active ? 'font-semibold' : 'font-medium',
                  )}
                >
                  {item.label}
                </span>
              </span>
            </NavLink>
          )
        })}

        {/* Center Prominent Black "+" Button */}
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => openQuickAction('movement')}
            aria-label="Agregar movimiento"
            className="flex h-[60px] w-[60px] -mt-[30px] items-center justify-center rounded-full bg-[var(--fg)] text-[var(--inv)] ring-[6px] ring-[var(--bg)] transition-transform active:scale-95 motion-reduce:transition-none"
          >
            <Plus className="h-7 w-7" strokeWidth={2.4} />
          </button>
        </div>

        {/* Right items */}
        {RIGHT_BOTTOM_ITEMS.map((item) => {
          const active = isActive(item.to)
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className="flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 transition-transform active:scale-95 motion-reduce:transition-none"
            >
              <span
                className={cn(
                  'flex flex-col items-center justify-center gap-0.5 transition-colors',
                  active ? 'font-semibold text-[var(--fg)]' : 'text-[var(--mut)]',
                )}
              >
                <item.icon className="h-[22px] w-[22px]" strokeWidth={active ? 2.1 : 1.8} />
                <span
                  className={cn(
                    'text-[11px] leading-tight tracking-tight',
                    active ? 'font-semibold' : 'font-medium',
                  )}
                >
                  {item.label}
                </span>
              </span>
            </NavLink>
          )
        })}

        {/* "Más" button — opens restyled sheet with secondary routes & assistant */}
        <button
          ref={moreButtonRef}
          type="button"
          onClick={() => setMoreOpen(true)}
          className="flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 transition-transform active:scale-95 motion-reduce:transition-none"
          aria-label="Más"
        >
          <span
            className={cn(
              'flex flex-col items-center justify-center gap-0.5 transition-colors',
              isSecondaryActive ? 'font-semibold text-[var(--fg)]' : 'text-[var(--mut)]',
            )}
          >
            <Menu className="h-[22px] w-[22px]" strokeWidth={isSecondaryActive ? 2.1 : 1.8} />
            <span
              className={cn(
                'text-[11px] leading-tight tracking-tight',
                isSecondaryActive ? 'font-semibold' : 'font-medium',
              )}
            >
              Más
            </span>
          </span>
        </button>
      </nav>

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Más">
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false)
              openAssistant(true, moreButtonRef.current)
            }}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-[var(--fg)] px-4 py-3 text-left text-sm font-semibold text-[var(--inv)] transition-transform active:scale-[0.99] motion-reduce:transition-none"
          >
            <MessageCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>Habla con budg</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            {SECONDARY_ITEMS.map((item) => {
              const active = isActive(item.to)
              return (
                <button
                  key={item.to}
                  type="button"
                  onClick={() => {
                    setMoreOpen(false)
                    navigate(item.to)
                  }}
                  className={cn(
                    'flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl px-3 py-3 text-center transition-colors',
                    active
                      ? 'bg-[var(--ctrl)] font-semibold text-[var(--fg)]'
                      : 'bg-[var(--bg)] text-[var(--mut)] hover:bg-[var(--ctrl)] hover:text-[var(--fg)]',
                  )}
                >
                  <item.icon className="h-5 w-5" aria-hidden="true" />
                  <span className="text-xs font-medium">{item.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      </Sheet>
    </>
  )
}
