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
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.budgets })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.savingsGoals })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.savingsOverview })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.recurringTransactions })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.msiPurchases })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.yieldReconciliations })
  })
})
