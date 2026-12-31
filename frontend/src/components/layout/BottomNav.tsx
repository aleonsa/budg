import { NavLink, useLocation } from 'react-router'
import { LayoutDashboard, ArrowLeftRight, CreditCard, Menu, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useQuickActionStore } from '@/stores/quickAction'

/** Left 2 items shown in bottom bar */
const LEFT_BOTTOM_ITEMS = [
  { to: '/', label: 'Inicio', icon: LayoutDashboard },
  { to: '/transactions', label: 'Mov.', icon: ArrowLeftRight },
]

/** Right 1 item before "Más" */
const RIGHT_BOTTOM_ITEMS = [{ to: '/accounts', label: 'Cuentas', icon: CreditCard }]

/** Secondary routes grouped under the "Más" tab. */
const SECONDARY_ROUTE_PREFIXES = [
  '/more',
  '/budgets',
  '/goals',
  '/loans',
  '/subscriptions',
  '/stats',
  '/categories',
  '/rules',
  '/settings',
]

/** Mobile bottom navigation — visible only below sm. */
export function BottomNav() {
  const location = useLocation()
  const openQuickAction = useQuickActionStore((s) => s.openQuickAction)

  const isActive = (to: string) =>
    to === '/' ? location.pathname === '/' : location.pathname.startsWith(to)

  const isMoreActive = SECONDARY_ROUTE_PREFIXES.some((prefix) => isActive(prefix))

  return (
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

      {/* "Más" tab — navigates to `/more` */}
      <NavLink
        to="/more"
        className="flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 transition-transform active:scale-95 motion-reduce:transition-none"
      >
        <span
          className={cn(
            'flex flex-col items-center justify-center gap-0.5 transition-colors',
            isMoreActive ? 'font-semibold text-[var(--fg)]' : 'text-[var(--mut)]',
          )}
        >
          <Menu className="h-[22px] w-[22px]" strokeWidth={isMoreActive ? 2.1 : 1.8} />
          <span
            className={cn(
              'text-[11px] leading-tight tracking-tight',
              isMoreActive ? 'font-semibold' : 'font-medium',
            )}
          >
            Más
          </span>
        </span>
      </NavLink>
    </nav>
  )
}
