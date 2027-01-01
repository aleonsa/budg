import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '@/stores/agent'
import { Header, PageSection, SectionTitle } from './Header'

vi.mock('./MobileUserMenu', () => ({
  MobileUserMenu: () => <button>Mobile account</button>,
}))

describe('Header', () => {
  afterEach(() => {
    useAgentStore.getState().setOpen(false)
  })

  it('shows page context, action, and account access by default', () => {
    render(
      <Header title="Movimientos" subtitle="Julio de 2026" action={<button>Agregar</button>} />,
    )

    expect(screen.getByRole('heading', { name: 'Movimientos' })).toBeInTheDocument()
    expect(screen.getByText('Julio de 2026')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Agregar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mobile account' })).toBeInTheDocument()
  })

  it('can omit optional subtitle and account access', () => {
    render(<Header title="Acceso" showSettings={false} />)

    expect(screen.getByRole('heading', { name: 'Acceso' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mobile account' })).not.toBeInTheDocument()
  })

  it('shows the Habla con budg trigger when showAssistant is enabled', async () => {
    const user = userEvent.setup()
    render(<Header title="Inicio financiero" showAssistant />)

    const button = screen.getByRole('button', { name: 'Habla con budg' })
    expect(button).toHaveAttribute('aria-expanded', 'false')

    await user.click(button)
    expect(useAgentStore.getState().open).toBe(true)
    expect(button).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('page section helpers', () => {
  it('groups a titled section and its visible content', () => {
    render(
      <PageSection>
        <SectionTitle>Próximos pagos</SectionTitle>
        <p>Tarjeta: 20 de julio</p>
      </PageSection>,
    )

    expect(screen.getByRole('heading', { name: 'Próximos pagos' })).toBeInTheDocument()
    expect(screen.getByText('Tarjeta: 20 de julio')).toBeInTheDocument()
  })
})
