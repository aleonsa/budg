import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { SegmentedPill } from './segmented-pill'

const OPTIONS = [
  { value: 'expense' as const, label: 'Gasto' },
  { value: 'income' as const, label: 'Ingreso' },
  { value: 'transfer' as const, label: 'Mover' },
]

function Harness({
  mode = 'tabs',
  tone = 'surface',
}: {
  mode?: 'tabs' | 'group'
  tone?: 'surface' | 'inverted'
}) {
  const [value, setValue] = useState<'expense' | 'income' | 'transfer'>('expense')
  return (
    <SegmentedPill
      options={OPTIONS}
      value={value}
      onChange={setValue}
      ariaLabel="Tipo de movimiento"
      mode={mode}
      tone={tone}
    />
  )
}

describe('SegmentedPill', () => {
  it('supports click and arrow/home/end keyboard navigation in tabs mode', async () => {
    const user = userEvent.setup()
    render(<Harness mode="tabs" />)

    const gasto = screen.getByRole('tab', { name: 'Gasto' })
    const ingreso = screen.getByRole('tab', { name: 'Ingreso' })
    const mover = screen.getByRole('tab', { name: 'Mover' })

    expect(gasto).toHaveAttribute('aria-selected', 'true')
    gasto.focus()

    await user.keyboard('{ArrowRight}')
    expect(ingreso).toHaveAttribute('aria-selected', 'true')
    expect(ingreso).toHaveFocus()

    await user.keyboard('{End}')
    expect(mover).toHaveAttribute('aria-selected', 'true')
    expect(mover).toHaveFocus()

    await user.keyboard('{ArrowRight}')
    expect(gasto).toHaveAttribute('aria-selected', 'true')
    expect(gasto).toHaveFocus()

    await user.keyboard('{ArrowLeft}')
    expect(mover).toHaveAttribute('aria-selected', 'true')
    expect(mover).toHaveFocus()

    await user.keyboard('{Home}')
    expect(gasto).toHaveAttribute('aria-selected', 'true')
    expect(gasto).toHaveFocus()
  })

  it('supports toggle group mode with aria-pressed and inverted tone', async () => {
    const user = userEvent.setup()
    render(<Harness mode="group" tone="inverted" />)

    const gasto = screen.getByRole('button', { name: 'Gasto' })
    const mover = screen.getByRole('button', { name: 'Mover' })
    expect(gasto).toHaveAttribute('aria-pressed', 'true')

    await user.click(mover)
    expect(mover).toHaveAttribute('aria-pressed', 'true')
    expect(gasto).toHaveAttribute('aria-pressed', 'false')
  })
})
