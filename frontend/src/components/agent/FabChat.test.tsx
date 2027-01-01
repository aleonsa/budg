import { fireEvent, render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '@/stores/agent'
import { queryKeys } from '@/lib/query-keys'
import { Header } from '@/components/layout/Header'
import MorePage from '@/routes/more/MorePage'
import { FabChat } from './FabChat'

describe('FabChat', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    useAgentStore.getState().reset()
    useAgentStore.getState().setOpen(true)
  })

  function renderWithProviders() {
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <FabChat />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('opens an accessible, enlarged desktop panel with prompt suggestions', () => {
    renderWithProviders()

    const dialog = screen.getByRole('dialog', { name: 'Habla con budg' })
    expect(dialog).toHaveClass('sm:w-[30rem]', 'sm:h-[42.5rem]')
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'false')
    expect(screen.getByRole('button', { name: '¿En qué gasté más este mes?' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Mensaje' })).toBeInTheDocument()
  })

  it('closes from the mobile header control', async () => {
    const user = userEvent.setup()
    renderWithProviders()

    await user.click(screen.getAllByRole('button', { name: 'Cerrar asistente budg' })[0])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('renders nothing while closed (floating bubble replaced by header/sidebar triggers)', () => {
    useAgentStore.getState().setOpen(false)
    renderWithProviders()

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Abrir asistente budg/i })).not.toBeInTheDocument()
  })

  it('pre-fills input when opened with a draft without sending automatically or wiping typed text', async () => {
    const user = userEvent.setup()
    useAgentStore.getState().setOpen(false)
    useAgentStore.getState().openWithDraft('gasté algo raro ayer')
    renderWithProviders()

    const textbox = screen.getByRole('textbox', { name: 'Mensaje' })
    expect(textbox).toHaveValue('gasté algo raro ayer')
    expect(useAgentStore.getState().turns).toHaveLength(0)

    await user.clear(textbox)
    await user.type(textbox, 'mi borrador previo')
    act(() => {
      useAgentStore.getState().openWithDraft('250 tacos y 95 uber')
    })
    expect(textbox).toHaveValue('mi borrador previo\n250 tacos y 95 uber')
  })

  it('restores focus to Header trigger on Escape even when click did not move activeElement (Safari)', async () => {
    const user = userEvent.setup()
    useAgentStore.getState().setOpen(false)
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Header title="Inicio financiero" showAssistant showSettings={false} />
          <FabChat />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const trigger = screen.getByRole('button', { name: 'Habla con budg' })
    // fireEvent.click mimics Safari clicking a button while activeElement stays on document.body
    expect(document.activeElement).toBe(document.body)
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Habla con budg' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('restores focus to MorePage trigger when opening chat from /more and closing with Escape', async () => {
    const user = userEvent.setup()
    useAgentStore.getState().setOpen(false)
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/more']}>
          <MorePage />
          <FabChat />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const assistantButtons = screen.getAllByRole('button', { name: 'Habla con budg' })
    const moreChatBtn = assistantButtons[assistantButtons.length - 1]
    await user.click(moreChatBtn)
    expect(screen.getByRole('dialog', { name: 'Habla con budg' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(moreChatBtn).toHaveFocus()
  })

  it('renders structured proposal card and requires explicit Registrar click to send confirmationToken', async () => {
    const user = userEvent.setup()
    const sendSpy = vi.spyOn(useAgentStore.getState(), 'send').mockResolvedValue()
    useAgentStore.setState({
      open: true,
      loading: false,
      turns: [
        { id: 'u-1', role: 'user', content: '180 pizza ayer con crédito', status: 'done' },
        {
          id: 'a-1',
          role: 'assistant',
          content: '¿Confirmas registrar este gasto?',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'signed-tok-1',
            resolution: 'pending',
            data: {
              type: 'expense',
              amountCents: 18_000,
              accountName: 'Crédito',
              categoryName: 'Comida',
              date: '2026-12-17',
              description: 'Pizza',
            },
          },
        },
      ],
      pendingConfirmation: {
        toolName: 'create_transaction',
        token: 'signed-tok-1',
        expiresAt: null,
        proposal: {
          type: 'expense',
          amountCents: 18_000,
          accountName: 'Crédito',
          categoryName: 'Comida',
          date: '2026-12-17',
          description: 'Pizza',
        },
      },
    })

    renderWithProviders()

    expect(screen.getByText('Voy a registrar esto')).toBeInTheDocument()
    expect(screen.getByText('Pizza')).toBeInTheDocument()
    expect(screen.getByText('$180.00')).toBeInTheDocument()
    expect(screen.getByText(/Comida, Crédito/)).toBeInTheDocument()
    expect(sendSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Registrar' }))
    expect(sendSpy).toHaveBeenCalledWith(
      'Sí, confirmo.',
      expect.objectContaining({ route: '/' }),
      'signed-tok-1',
    )

    sendSpy.mockClear()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(sendSpy).toHaveBeenCalledWith(
      'No, cancela esa acción.',
      expect.objectContaining({ route: '/' }),
    )
    sendSpy.mockRestore()
  })

  it('A4-1: keeps assistant details visible on non-create_transaction proposals and avoids duplicate title/subtitle', async () => {
    useAgentStore.setState({
      open: true,
      loading: false,
      turns: [
        { id: 'u-1', role: 'user', content: 'Ajusta Nómina a 1000', status: 'done' },
        {
          id: 'a-1',
          role: 'assistant',
          content: 'Cambiaré el saldo de **Nómina** de $10,000.00 a $1,000.00.',
          status: 'done',
          proposal: {
            toolName: 'reconcile_account_balance',
            token: 'tok-rec',
            resolution: 'pending',
            data: {
              accountName: 'Nómina',
              previousAmountCents: 1_000_000,
              currentAmountCents: 100_000,
              deltaCents: -900_000,
            },
          },
        },
      ],
      pendingConfirmation: {
        toolName: 'reconcile_account_balance',
        token: 'tok-rec',
        expiresAt: null,
        proposal: { accountName: 'Nómina' },
      },
    })

    renderWithProviders()

    expect(await screen.findByText(/de \$10,000\.00 a \$1,000\.00/)).toBeInTheDocument()
    // Title "Nómina" should not be duplicated as subtitle "Nómina"
    expect(screen.getAllByText('Nómina').length).toBeLessThanOrEqual(2)
    expect(screen.queryByText('Nómina', { selector: 'p.text-\\[13px\\]' })).not.toBeInTheDocument()
  })

  it('A4-2, A4-3 & A4-4: scopes actions to token owner, shows uncertain state with retry + cache refresh, and shows failed state', async () => {
    const user = userEvent.setup()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const sendSpy = vi.spyOn(useAgentStore.getState(), 'send').mockResolvedValue()

    useAgentStore.setState({
      open: true,
      loading: false,
      refreshCount: 1,
      turns: [
        {
          id: 'a-failed',
          role: 'assistant',
          content: 'Token vencido',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'tok-old',
            resolution: 'failed',
            data: { type: 'expense', amountCents: 5_000, description: 'Café' },
          },
        },
        {
          id: 'a-uncertain',
          role: 'assistant',
          content: '¿Confirmas Pizza?',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'tok-retry',
            resolution: 'uncertain',
            data: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
          },
        },
      ],
      pendingConfirmation: {
        toolName: 'create_transaction',
        token: 'tok-retry',
        expiresAt: null,
        proposal: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
      },
    })

    renderWithProviders()

    expect(screen.getByText('No se confirmó')).toBeInTheDocument()
    expect(screen.getByText(/No sabemos si se registró/i)).toBeInTheDocument()
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.transactions })

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(sendSpy).toHaveBeenCalledWith(
      'Sí, confirmo.',
      expect.objectContaining({ route: '/' }),
      'tok-retry',
    )
    sendSpy.mockRestore()
  })

  it('R5-1: renders closed uncertain proposal without buttons and without "o reintenta" when another proposal is active', () => {
    useAgentStore.setState({
      open: true,
      loading: false,
      turns: [
        {
          id: 'a-1',
          role: 'assistant',
          content: '¿Confirmas Tacos?',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'tok-A',
            resolution: 'uncertain',
            data: { type: 'expense', amountCents: 25_000, description: 'Tacos' },
          },
        },
        {
          id: 'a-2',
          role: 'assistant',
          content: '¿Confirmas Uber?',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'tok-B',
            resolution: 'pending',
            data: { type: 'expense', amountCents: 9_500, description: 'Uber' },
          },
        },
      ],
      pendingConfirmation: {
        toolName: 'create_transaction',
        token: 'tok-B',
        expiresAt: null,
        proposal: { type: 'expense', amountCents: 9_500, description: 'Uber' },
      },
    })

    renderWithProviders()

    expect(screen.getByText(/no sabemos si se registró/i)).toBeInTheDocument()
    expect(screen.queryByText(/o reintenta/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    // Only B has Registrar / Cancelar buttons
    expect(screen.getAllByRole('button', { name: 'Registrar' })).toHaveLength(1)
  })

  it('invalidates React Query caches when agent executes a confirmed mutation', () => {
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    renderWithProviders()

    expect(invalidateSpy).not.toHaveBeenCalled()

    act(() => {
      useAgentStore.setState({ mutationExecutionCount: 1 })
    })

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.transactions })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.dashboard })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.accounts })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.categories })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.rules })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.loans })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.budgets })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.savingsGoals })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.savingsOverview })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.recurringTransactions })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.msiPurchases })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.yieldReconciliations })
  })

  it('A4-5: disables confirmation button and alerts when pending confirmation has expired', () => {
    useAgentStore.setState({
      turns: [
        {
          id: 'a-exp',
          role: 'assistant',
          content: '¿Confirmas Pizza?',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'tok-expired',
            resolution: 'pending',
            data: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
          },
        },
      ],
      pendingConfirmation: {
        toolName: 'create_transaction',
        token: 'tok-expired',
        expiresAt: new Date(Date.now() - 60_000),
        proposal: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
      },
    })

    renderWithProviders()

    expect(screen.getByRole('alert')).toHaveTextContent('Esta propuesta expiró. Pídelo de nuevo.')
    expect(screen.getByRole('button', { name: 'Registrar' })).toBeDisabled()
  })

  it('77-carbon M3: renders a single alert for an expired uncertain proposal and blocks late clicks after expiry', async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined)
    const now = Date.now()
    useAgentStore.setState({
      send: sendSpy,
      turns: [
        {
          id: 'a-exp-uncertain',
          role: 'assistant',
          content: '¿Confirmas Pizza?',
          status: 'done',
          proposal: {
            toolName: 'create_transaction',
            token: 'tok-exp-u',
            resolution: 'uncertain',
            data: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
          },
        },
      ],
      pendingConfirmation: {
        toolName: 'create_transaction',
        token: 'tok-exp-u',
        expiresAt: new Date(now - 1_000),
        proposal: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
      },
    })

    const { rerender } = renderWithProviders()

    const alerts = screen.getAllByRole('alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toHaveTextContent(/expiró y no sabemos si se registró/i)
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeDisabled()

    // Simulate click arriving after expiry before setTimeout fired
    const futureExpiry = new Date(Date.now() + 500)
    act(() => {
      useAgentStore.setState({
        pendingConfirmation: {
          toolName: 'create_transaction',
          token: 'tok-exp-u',
          expiresAt: futureExpiry,
          proposal: { type: 'expense', amountCents: 18_000, description: 'Pizza' },
        },
      })
    })
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <FabChat />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(futureExpiry.getTime() + 100)
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(sendSpy).not.toHaveBeenCalled()
    nowSpy.mockRestore()
  })
})
