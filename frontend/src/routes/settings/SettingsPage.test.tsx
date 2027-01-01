import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAccounts, useCategories, useTransactions } from '@/hooks/useQueries'
import { usePreferences } from '@/stores/preferences'
import type { Account, Category, Transaction } from '@/types'
import SettingsPage from './SettingsPage'
import { buildTransactionsCsv } from './csv-export'

const authState = vi.hoisted(() => ({
  user: { name: 'Ada Lovelace', email: 'ada@budg.test' } as { name: string; email: string } | null,
  error: null as string | null,
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  clearError: vi.fn(),
}))

const themeState = vi.hoisted(() => ({
  theme: 'system' as 'system' | 'light' | 'dark',
  setTheme: vi.fn(),
}))

vi.mock('@/hooks/useQueries', () => ({
  useAccounts: vi.fn(),
  useCategories: vi.fn(),
  useTransactions: vi.fn(),
}))

vi.mock('@/stores/auth', () => ({
  useAuth: (selector: (state: typeof authState) => unknown) => selector(authState),
}))

vi.mock('@/stores/theme', () => ({
  useTheme: (selector: (state: typeof themeState) => unknown) => selector(themeState),
}))

const categories: Category[] = [
  {
    id: 'cat-food',
    name: 'Comida',
    kind: 'expense',
    color: 'orange',
    icon: 'Utensils',
    parentId: null,
    isSystem: true,
    order: 0,
  },
]

const accounts: Account[] = [
  {
    id: 'acc-debit',
    name: 'Débito',
    type: 'debit',
    institution: 'BBVA',
    last4: '1111',
    currency: 'MXN',
    balance: 100_000,
    isActive: true,
  },
  {
    id: 'acc-credit',
    name: 'Crédito',
    type: 'credit',
    institution: 'Banamex',
    last4: '2222',
    currency: 'MXN',
    balance: 50_000,
    isActive: true,
  },
]

const sampleTransactions: Transaction[] = [
  {
    id: 'tx-1',
    accountId: 'acc-credit',
    type: 'expense',
    amount: 18_550,
    categoryId: 'cat-food',
    date: '2026-12-10',
    description: '=SUM(A1), "Tacos"',
    merchant: 'El Güero',
    isReconciled: false,
    createdAt: '2026-12-10',
  },
]

function setQueries() {
  vi.mocked(useCategories).mockReturnValue({ data: categories, isLoading: false } as ReturnType<
    typeof useCategories
  >)
  vi.mocked(useAccounts).mockReturnValue({ data: accounts, isLoading: false } as ReturnType<
    typeof useAccounts
  >)
  vi.mocked(useTransactions).mockReturnValue({
    data: sampleTransactions,
    isLoading: false,
  } as ReturnType<typeof useTransactions>)
}

function Location() {
  return <output aria-label="current path">{useLocation().pathname}</output>
}

function renderPage() {
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <Location />
              <SettingsPage />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
}

describe('SettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    usePreferences.setState({ defaultAccountId: null })
    authState.user = { name: 'Ada Lovelace', email: 'ada@budg.test' }
    themeState.theme = 'system'
    setQueries()
  })

  it('shows clean profile identity without legacy demo badges and hides Importar', () => {
    renderPage()

    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument()
    expect(screen.getByText('ada@budg.test')).toBeInTheDocument()
    expect(screen.queryByText('Demo')).not.toBeInTheDocument()
    expect(screen.queryByText('Mock API')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Importar' })).not.toBeInTheDocument()
  })

  it('lets the user choose and persist the default capture account', async () => {
    const user = userEvent.setup()
    renderPage()

    const debitBtn = screen.getByRole('button', { name: 'Débito' })
    const creditBtn = screen.getByRole('button', { name: 'Crédito' })
    expect(debitBtn).toHaveAttribute('aria-pressed', 'true')
    expect(creditBtn).toHaveAttribute('aria-pressed', 'false')

    await user.click(creditBtn)
    expect(usePreferences.getState().defaultAccountId).toBe('acc-credit')
    expect(creditBtn).toHaveAttribute('aria-pressed', 'true')
  })

  it('handles accounts error gracefully with retry without breaking theme or profile actions', async () => {
    const user = userEvent.setup()
    const refetch = vi.fn()
    vi.mocked(useAccounts).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as unknown as ReturnType<typeof useAccounts>)
    renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar las cuentas.')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(refetch).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Oscuro' }))
    expect(themeState.setTheme).toHaveBeenCalledWith('dark')
  })

  it('edits and trims the profile name while keeping email read-only', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar perfil' }))
    const nameInput = screen.getByRole('textbox', { name: 'Nombre' })
    expect(nameInput).toHaveValue('Ada Lovelace')
    expect(screen.getByDisplayValue('ada@budg.test')).toBeDisabled()

    await user.clear(nameInput)
    await user.type(nameInput, '  Grace Hopper  ')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(authState.updateProfile).toHaveBeenCalledWith({ name: 'Grace Hopper' })
  })

  it('ignores blank profile edits and discards cancelled edits', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar perfil' }))
    const nameInput = screen.getByRole('textbox', { name: 'Nombre' })
    await user.clear(nameInput)
    await user.type(nameInput, '   ')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(authState.updateProfile).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Editar perfil' }))
    await user.clear(screen.getByRole('textbox', { name: 'Nombre' }))
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Descartado')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(authState.updateProfile).not.toHaveBeenCalled()
  })

  it('sends each theme choice to the theme store', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Claro' }))
    await user.click(screen.getByRole('button', { name: 'Oscuro' }))
    await user.click(screen.getByRole('button', { name: 'Automático' }))

    expect(themeState.setTheme).toHaveBeenNthCalledWith(1, 'light')
    expect(themeState.setTheme).toHaveBeenNthCalledWith(2, 'dark')
    expect(themeState.setTheme).toHaveBeenNthCalledWith(3, 'system')
  })

  it('exports a real UTF-8 CSV from integer cents with formula-injection protection', async () => {
    const user = userEvent.setup()
    const createObjectURL = vi.fn(() => 'blob:mock-csv')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const { csv, count } = buildTransactionsCsv(
      sampleTransactions,
      accounts,
      categories,
      'all',
      '2026-12-18',
    )
    expect(count).toBe(1)
    expect(csv.startsWith('\uFEFFFecha,Tipo,Descripción')).toBe(true)
    expect(csv).toContain(
      `2026-12-10,Gasto,"'=SUM(A1), ""Tacos""",El Güero,Comida,Crédito,,185.50,MXN`,
    )

    renderPage()
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rango' }), 'month')
    await user.click(screen.getByRole('button', { name: 'Descargar CSV' }))

    expect(createObjectURL).toHaveBeenCalledOnce()
    expect(clickSpy).toHaveBeenCalledOnce()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-csv')

    clickSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('signs out before replacing the current route with login', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Cerrar sesión' }))

    expect(authState.signOut).toHaveBeenCalledOnce()
    expect(screen.getByRole('status', { name: 'current path' })).toHaveTextContent('/login')
  })

  it('blocks CSV export while any required query is loading or errored (B3-1)', async () => {
    const user = userEvent.setup()
    const createObjectURL = vi.fn(() => 'blob:mock')
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() })

    const refetch = vi.fn()
    vi.mocked(useAccounts).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as unknown as ReturnType<typeof useAccounts>)

    renderPage()
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
    expect(screen.getByText(/No se pudieron cargar tus datos para exportar/)).toBeInTheDocument()
    const dialog = screen.getByRole('dialog', { name: 'Exportar CSV' })
    expect(within(dialog).queryByRole('button', { name: 'Descargar CSV' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Guardando…' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Reintentar' }))
    expect(refetch).toHaveBeenCalledOnce()
    expect(createObjectURL).not.toHaveBeenCalled()

    vi.unstubAllGlobals()
  })

  it('validates non-empty profile name instead of closing silently (M2)', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar perfil' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar perfil' })
    const nameInput = within(dialog).getByRole('textbox', { name: 'Nombre' })
    await user.clear(nameInput)
    await user.type(nameInput, '   ')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    expect(authState.updateProfile).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Ingresa tu nombre.')
    expect(nameInput).toHaveAttribute('aria-invalid', 'true')
  })

  it('sanitizes leading whitespace/newlines/pipes, clamps 3m on day 31, bounds month, and includes transfer destination (B3-4, B3-5)', () => {
    const transferTx: Transaction = {
      id: 'tx-transfer',
      accountId: 'acc-debit',
      transferToAccountId: 'acc-credit',
      type: 'transfer',
      amount: 50_000,
      categoryId: null,
      date: '2026-05-10',
      description: ' =1+1',
      merchant: '|cmd',
      isReconciled: false,
      createdAt: '2026-05-10',
    }
    const feb28Tx: Transaction = {
      id: 'tx-feb28',
      accountId: 'acc-debit',
      type: 'expense',
      amount: 10_000,
      categoryId: 'cat-food',
      date: '2026-02-28',
      description: '\n=HYPERLINK("x")',
      isReconciled: false,
      createdAt: '2026-02-28',
    }
    const futureMonthTx: Transaction = {
      id: 'tx-june',
      accountId: 'acc-debit',
      type: 'expense',
      amount: 20_000,
      categoryId: 'cat-food',
      date: '2026-06-05',
      description: 'Futuro MSI',
      isReconciled: false,
      createdAt: '2026-06-05',
    }

    // 3m from 2026-05-31 must clamp to 2026-02-28 (not overflow to 2026-03-03)
    const threeMonth = buildTransactionsCsv(
      [transferTx, feb28Tx, futureMonthTx],
      accounts,
      categories,
      '3m',
      '2026-05-31',
    )
    expect(threeMonth.count).toBe(2)
    expect(threeMonth.csv).toContain('Cuenta destino')
    expect(threeMonth.csv).toContain(`' =1+1,'|cmd,,Débito,Crédito,500.00,MXN`)
    expect(threeMonth.csv).toContain(`"'\n=HYPERLINK(""x"")"`)
    expect(threeMonth.csv).not.toContain('Futuro MSI')

    // month range on 2026-05-15 must exclude 2026-06-05 future rows
    const currentMonth = buildTransactionsCsv(
      [transferTx, futureMonthTx],
      accounts,
      categories,
      'month',
      '2026-05-15',
    )
    expect(currentMonth.count).toBe(1)
    expect(currentMonth.csv).not.toContain('Futuro MSI')
  })

  it('awaits updateProfile and keeps dialog open with alert when update fails (B3-8)', async () => {
    const user = userEvent.setup()
    authState.updateProfile.mockRejectedValueOnce(new Error('save failed'))
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Editar perfil' }))
    const input = screen.getByRole('textbox', { name: 'Nombre' })
    await user.clear(input)
    await user.type(input, 'Grace Hopper')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo actualizar tu nombre')
    expect(screen.getByRole('dialog', { name: 'Editar perfil' })).toBeInTheDocument()
  })
})
