import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { useAgentStore } from '@/stores/agent'
import MorePage from './MorePage'

describe('MorePage', () => {
  afterEach(() => {
    useAgentStore.getState().setOpen(false)
  })

  it('lists all secondary destinations and opens the assistant', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/more']}>
        <MorePage />
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { name: 'Más' })).toBeInTheDocument()

    const expectedLinks = [
      ['Presupuestos', '/budgets'],
      ['Metas', '/goals'],
      ['Préstamos', '/loans'],
      ['Suscripciones', '/subscriptions'],
      ['Estadísticas', '/stats'],
      ['Categorías', '/categories'],
      ['Reglas', '/rules'],
      ['Configuración', '/settings'],
    ] as const

    for (const [label, href] of expectedLinks) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href)
    }

    const assistantButtons = screen.getAllByRole('button', { name: 'Habla con budg' })
    await user.click(assistantButtons[assistantButtons.length - 1])
    expect(useAgentStore.getState().open).toBe(true)
  })
})
