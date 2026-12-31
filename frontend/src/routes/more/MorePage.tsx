import { useRef } from 'react'
import { Link } from 'react-router'
import {
  BarChart3,
  Car,
  ListFilter,
  MessageCircle,
  Repeat2,
  Settings,
  Tags,
  Target,
  Wallet,
} from 'lucide-react'
import { Header } from '@/components/layout/Header'
import { useAgentStore } from '@/stores/agent'

const MORE_ITEMS = [
  { to: '/budgets', label: 'Presupuestos', icon: Wallet },
  { to: '/goals', label: 'Metas', icon: Target },
  { to: '/loans', label: 'Préstamos', icon: Car },
  { to: '/subscriptions', label: 'Suscripciones', icon: Repeat2 },
  { to: '/stats', label: 'Estadísticas', icon: BarChart3 },
  { to: '/categories', label: 'Categorías', icon: Tags },
  { to: '/rules', label: 'Reglas', icon: ListFilter },
  { to: '/settings', label: 'Configuración', icon: Settings },
]

/**
 * Placeholder route for `/more` preserving all secondary destinations and
 * assistant access until the redesigned bento grid replaces it.
 */
export default function MorePage() {
  const openAssistant = useAgentStore((s) => s.setOpen)
  const assistantButtonRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="space-y-4 pb-6">
      <Header title="Más" showAssistant showSettings={false} />

      <div className="space-y-3">
        <button
          ref={assistantButtonRef}
          type="button"
          onClick={() => openAssistant(true, assistantButtonRef.current)}
          className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-[var(--fg)] px-4 py-3 text-left text-sm font-semibold text-[var(--inv)] transition-transform active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
        >
          <MessageCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Habla con budg</span>
        </button>

        <nav aria-label="Módulos secundarios" className="grid grid-cols-2 gap-2.5">
          {MORE_ITEMS.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-[20px] bg-[var(--surf)] px-3 py-3 text-center text-[var(--fg)] transition-colors hover:bg-[var(--ctrl)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
            >
              <item.icon className="h-5 w-5 text-[var(--mut)]" aria-hidden="true" />
              <span className="text-xs font-medium">{item.label}</span>
            </Link>
          ))}
        </nav>
      </div>
    </div>
  )
}
