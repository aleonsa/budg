import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Button } from './button'

describe('Button', () => {
  it('handles an enabled click', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()

    render(<Button onClick={onClick}>Guardar</Button>)
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(onClick).toHaveBeenCalledOnce()
  })

  it('does not handle clicks while disabled', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()

    render(
      <Button disabled onClick={onClick}>
        Guardar
      </Button>,
    )
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(onClick).not.toHaveBeenCalled()
  })

  it('enforces a >=44px touch target across every button size variant', () => {
    render(
      <div>
        <Button>Default</Button>
        <Button size="sm">Small</Button>
        <Button size="lg">Large</Button>
        <Button size="icon" aria-label="Icono">
          +
        </Button>
      </div>,
    )

    expect(screen.getByRole('button', { name: 'Default' })).toHaveClass('min-h-[44px]')
    expect(screen.getByRole('button', { name: 'Small' })).toHaveClass('min-h-[44px]')
    expect(screen.getByRole('button', { name: 'Large' })).toHaveClass('min-h-[44px]')
    expect(screen.getByRole('button', { name: 'Icono' })).toHaveClass(
      'min-h-[44px]',
      'min-w-[44px]',
    )
  })

  it('uses inverse foreground token on destructive variant for AA contrast in light and dark themes', () => {
    render(<Button variant="destructive">Eliminar</Button>)
    const btn = screen.getByRole('button', { name: 'Eliminar' })
    expect(btn).toHaveClass('bg-[var(--neg)]', 'text-[var(--inv)]')
    expect(btn).not.toHaveClass('text-white')
  })
})
