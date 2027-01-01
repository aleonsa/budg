import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { describe, expect, it } from 'vitest'
import { BottomNav } from './BottomNav'

function LocationProbe() {
  return <output aria-label="Current path">{useLocation().pathname}</output>
}

function renderNavigation(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BottomNav />
      <LocationProbe />
    </MemoryRouter>,
  )
}

describe('BottomNav', () => {
  it('marks and navigates primary destinations', async () => {
    const user = userEvent.setup()
    renderNavigation()

    expect(screen.getByRole('link', { name: 'Inicio' })).toHaveAttribute('aria-current', 'page')
    await user.click(screen.getByRole('link', { name: 'Mov.' }))
    expect(screen.getByLabelText('Current path')).toHaveTextContent('/transactions')

    await user.click(screen.getByRole('link', { name: 'Cuentas' }))
    expect(screen.getByLabelText('Current path')).toHaveTextContent('/accounts')
  })

  it('navigates directly to /more from the Más tab', async () => {
    const user = userEvent.setup()
    renderNavigation('/')

    const moreLink = screen.getByRole('link', { name: 'Más' })
    expect(moreLink).toHaveAttribute('href', '/more')

    await user.click(moreLink)
    expect(screen.getByLabelText('Current path')).toHaveTextContent('/more')
    expect(moreLink).toHaveAttribute('aria-current', 'page')
  })

  it('keeps the Más tab visually highlighted on secondary routes', () => {
    renderNavigation('/loans')

    const moreLink = screen.getByRole('link', { name: 'Más' })
    expect(moreLink.querySelector('span')).toHaveClass('font-semibold')
  })
})
