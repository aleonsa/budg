import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '@/stores/agent'
import { useTransactionFilters } from '@/stores/transactionFilters'
import type { Account, Category } from '@/types'
import { FilterBar } from './FilterBar'

const accounts: Account[] = [
  {
    id: 'checking',
    name: 'Cuenta Nómina',
    type: 'debit',
    institution: 'Banco Uno',
    last4: '1234',
    currency: 'MXN',
    isActive: true,
  },
  {
    id: 'credit',
    name: 'Tarjeta Viajes',
    type: 'credit',
    institution: 'Banco Dos',
    last4: '5678',
    currency: 'MXN',
    isActive: true,
  },
]

const categories: Category[] = [
  {
    id: 'food',
    name: 'Alimentos',
    kind: 'expense',
    color: 'orange',
    icon: 'ShoppingCart',
    parentId: null,
    isSystem: true,
    order: 1,
  },
  {
    id: 'salary',
    name: 'Nómina',
    kind: 'income',
    color: 'green',
    icon: 'Briefcase',
    parentId: null,
    isSystem: true,
    order: 2,
  },
]

function resetFilters() {
  useTransactionFilters.setState({
    search: '',
    type: 'all',
    accountId: null,
    categoryId: null,
    month: '2026-07',
  })
  useAgentStore.getState().reset()
  useAgentStore.getState().setOpen(false)
}

afterEach(resetFilters)

describe('FilterBar', () => {
  it('updates and clears natural search, applies suggestion chips, and toggles active chips', async () => {
    resetFilters()
    const onDismissChip = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(
      <FilterBar categories={categories} accounts={accounts} onDismissChip={onDismissChip} />,
    )

    const search = screen.getByRole('textbox', { name: 'Buscar o preguntar' })
    await user.type(search, 'mercado')
    expect(useTransactionFilters.getState().search).toBe('mercado')

    await user.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))
    expect(search).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'más de 500' }))
    expect(useTransactionFilters.getState().search).toBe('más de 500')

    rerender(
      <FilterBar
        categories={categories}
        accounts={accounts}
        activeChips={[
          { key: 'min', kind: 'minAmount', label: 'Más de $500', predicate: () => true },
        ]}
        onDismissChip={onDismissChip}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Quitar filtro Más de $500' }))
    expect(onDismissChip).toHaveBeenCalledWith('min')
  })

  it('offers agent fallback pill when query exceeds local filters and opens assistant with draft', async () => {
    useTransactionFilters.setState({ search: '¿en qué gasté más?' })
    const user = userEvent.setup()
    render(<FilterBar categories={categories} accounts={accounts} needsAgent filteredCount={0} />)

    await user.click(screen.getByRole('button', { name: 'Preguntar a budg' }))
    expect(useAgentStore.getState().open).toBe(true)
    expect(useAgentStore.getState().draft).toBe('¿en qué gasté más?')
  })

  it('navigates months across year boundaries when search is empty', async () => {
    useTransactionFilters.setState({ month: '2026-01', search: '' })
    const user = userEvent.setup()
    render(<FilterBar categories={categories} accounts={accounts} />)

    expect(screen.getByText(/enero de 2026/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mes anterior' }))
    expect(useTransactionFilters.getState().month).toBe('2025-12')

    await user.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    expect(useTransactionFilters.getState().month).toBe('2026-01')
  })

  it('77-carbon M4: keeps MonthSelector visible when search produces no active chips', () => {
    useTransactionFilters.setState({ month: '2026-01', search: 'de' })
    render(<FilterBar categories={categories} accounts={accounts} activeChips={[]} />)

    expect(screen.getByText('Enero de 2026')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mes anterior' })).toBeInTheDocument()
  })

  it('selects type, account, and expense-category filters from sheet, then clears their chips', async () => {
    resetFilters()
    const user = userEvent.setup()
    render(<FilterBar categories={categories} accounts={accounts} />)

    await user.click(screen.getByRole('button', { name: 'Abrir filtros' }))

    expect(screen.getByText('Filtros')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Todas las cuentas' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Todas las categorías' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Nómina' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Transferencias' }))
    expect(screen.getByRole('button', { name: 'Transferencias' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await user.click(screen.getByRole('button', { name: 'Cuenta Nómina · 1234' }))
    await user.click(screen.getByRole('button', { name: 'Alimentos' }))
    expect(useTransactionFilters.getState()).toMatchObject({
      type: 'transfer',
      accountId: 'checking',
      categoryId: 'food',
    })

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(screen.getByRole('button', { name: 'Quitar filtro Transferencias' }))
    expect(useTransactionFilters.getState().type).toBe('all')

    await user.click(screen.getByRole('button', { name: 'Quitar filtro Cuenta Nómina' }))
    expect(useTransactionFilters.getState().accountId).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Quitar filtro Alimentos' }))
    expect(useTransactionFilters.getState().categoryId).toBeNull()
  })

  it('clears all advanced filters together', async () => {
    useTransactionFilters.setState({ type: 'income', accountId: 'credit', categoryId: 'food' })
    const user = userEvent.setup()
    render(<FilterBar categories={categories} accounts={accounts} />)

    await user.click(screen.getByRole('button', { name: 'Abrir filtros' }))
    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }))

    expect(useTransactionFilters.getState()).toMatchObject({
      type: 'all',
      accountId: null,
      categoryId: null,
    })
    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).not.toBeInTheDocument()
  })
})
