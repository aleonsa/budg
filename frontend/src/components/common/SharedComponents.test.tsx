import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BudgLogo } from './BudgLogo'
import { HeroAmount } from './HeroAmount'
import { MovementRow } from './MovementRow'
import { Toast } from './Toast'
import { useToastStore } from '@/stores/toast'

describe('BudgLogo', () => {
  it('renders an accessible brand image by default and hides when decorative', () => {
    const { rerender } = render(<BudgLogo />)
    expect(screen.getByRole('img', { name: 'budg' })).toBeInTheDocument()

    rerender(<BudgLogo decorative size={36} />)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})

describe('HeroAmount', () => {
  it('splits integer and decimal parts with accessible total label', () => {
    render(<HeroAmount value={1_030_260} size="md" />)
    expect(screen.getByLabelText('$10,302.60')).toBeInTheDocument()
    expect(screen.getByText('$10,302')).toBeInTheDocument()
    expect(screen.getByText('.60')).toBeInTheDocument()
  })
})

describe('MovementRow', () => {
  it('formats expenses without minus sign and inflows with plus sign', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()

    const { rerender } = render(
      <MovementRow
        description="Tacos El Güero"
        subtitle="Comida · Crédito"
        amount={18_500}
        type="expense"
        iconName="Utensils"
        color="orange"
        badge="MSI"
        onClick={onClick}
      />,
    )

    const button = screen.getByRole('button', { name: /Tacos El Güero/ })
    expect(button).toHaveTextContent('$185.00')
    expect(button).not.toHaveTextContent('−$185.00')
    expect(screen.getByText('MSI')).toBeInTheDocument()
    await user.click(button)
    expect(onClick).toHaveBeenCalledOnce()

    rerender(
      <MovementRow
        description="Nómina"
        subtitle="Débito"
        amount={1_650_000}
        type="income"
        iconName="Briefcase"
        color="green"
        highlighted
      />,
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText('+$16,500.00')).toBeInTheDocument()
  })
})

describe('Toast', () => {
  afterEach(() => {
    vi.useRealTimers()
    useToastStore.getState().dismiss()
  })

  it('shows a status pill, auto-dismisses, and can be dismissed manually', async () => {
    vi.useFakeTimers()
    render(<Toast />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    act(() => {
      useToastStore.getState().show('Guardado: $250.00 en Comida', 2000)
    })
    expect(screen.getByRole('status')).toHaveTextContent('Guardado: $250.00 en Comida')

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    vi.useRealTimers()
    const user = userEvent.setup()
    act(() => {
      useToastStore.getState().show('Movimiento guardado', 0)
    })
    await user.click(screen.getByRole('button', { name: 'Cerrar notificación' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
