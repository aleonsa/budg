import { beforeEach, describe, expect, it, vi } from 'vitest'
import { streamAgentChat } from '@/lib/agent/client'
import { parseAgentProposal, useAgentStore } from './agent'

vi.mock('@/lib/agent/client', () => ({
  streamAgentChat: vi.fn(),
}))

describe('agent store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAgentStore.getState().reset()
  })

  it('tracks streamed text, tool completion, and confirmation metadata', async () => {
    vi.mocked(streamAgentChat).mockImplementation(async (_params, callbacks) => {
      callbacks.onStarted?.()
      callbacks.onDelta?.({ delta: 'Respuesta parcial' })
      callbacks.onToolStarted?.({ tool: 'create_transaction', callId: 'call-1' })
      callbacks.onToolCompleted?.({
        tool: 'create_transaction',
        callId: 'call-1',
        status: 'success',
      })
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas el movimiento?',
        summary: 'Propuesta',
        artifacts: [],
        confirmationToken: 'token-1',
        confirmationTool: 'create_transaction',
      })
    })

    await useAgentStore.getState().send('Registra $100', { route: '/transactions' })

    const state = useAgentStore.getState()
    const assistant = state.turns.at(-1)
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: '¿Confirmas el movimiento?',
      status: 'done',
    })
    expect(assistant?.toolActivity).toEqual([
      {
        id: 'call-1',
        callId: 'call-1',
        tool: 'create_transaction',
        status: 'done',
      },
    ])
    expect(state.pendingConfirmation).toMatchObject({
      token: 'token-1',
      toolName: 'create_transaction',
    })
    expect(state.loading).toBe(false)
  })

  it('aborts the active request without turning a partial response into an error', async () => {
    vi.mocked(streamAgentChat).mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'))
            return
          }
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          )
        }),
    )

    const request = useAgentStore.getState().send('Resume mis gastos', { route: '/' })
    useAgentStore.getState().stop()
    await request

    const state = useAgentStore.getState()
    expect(state.loading).toBe(false)
    expect(state.error).toBeNull()
    expect(state.turns.at(-1)).toMatchObject({ role: 'assistant', status: 'aborted' })

    vi.mocked(streamAgentChat).mockImplementation(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'Todo bien',
        summary: 'ok',
        artifacts: [],
      })
    })
    await useAgentStore.getState().send('Intenta otra vez', { route: '/' })

    const secondRequest = vi.mocked(streamAgentChat).mock.calls[1][0]
    expect(secondRequest.messages.map(({ content }) => content)).toEqual([
      'Resume mis gastos',
      'Intenta otra vez',
    ])
    expect(secondRequest.messages.every(({ content }) => content.length > 0)).toBe(true)
  })

  it('does not abort a confirmed mutation with an unknown server outcome', async () => {
    let finish: (() => void) | undefined
    vi.mocked(streamAgentChat).mockImplementation(
      (_params, callbacks) =>
        new Promise<void>((resolve) => {
          finish = () => {
            callbacks.onCompleted?.({
              status: 'completed',
              message: 'Movimiento registrado',
              summary: 'ok',
              artifacts: [],
            })
            resolve()
          }
        }),
    )

    const request = useAgentStore
      .getState()
      .send('Sí, confirmo.', { route: '/' }, 'signed-confirmation')
    await vi.waitFor(() => expect(streamAgentChat).toHaveBeenCalledOnce())
    useAgentStore.getState().stop()

    expect(useAgentStore.getState().confirmationInFlight).toBe(true)
    expect(vi.mocked(streamAgentChat).mock.calls[0][0].signal?.aborted).toBe(false)
    finish?.()
    await request
    expect(useAgentStore.getState().confirmationInFlight).toBe(false)
  })

  it('does not mark a semantic tool error as successful', async () => {
    vi.mocked(streamAgentChat).mockImplementation(async (_params, callbacks) => {
      callbacks.onToolStarted?.({ tool: 'search_transactions', callId: 'call-error' })
      callbacks.onToolCompleted?.({
        tool: 'search_transactions',
        callId: 'call-error',
        status: 'error',
      })
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'No pude consultar esos movimientos.',
        summary: 'error de herramienta',
        artifacts: [],
      })
    })

    await useAgentStore.getState().send('Busca movimientos', { route: '/' })

    expect(useAgentStore.getState().turns.at(-1)?.toolActivity?.[0].status).toBe('failed')
  })

  it('ignores settlement from a request reset before a newer send', async () => {
    let rejectFirst: ((reason: Error) => void) | undefined
    let finishSecond: (() => void) | undefined
    vi.mocked(streamAgentChat)
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject
          }),
      )
      .mockImplementationOnce(
        (_params, callbacks) =>
          new Promise<void>((resolve) => {
            finishSecond = () => {
              callbacks.onCompleted?.({
                status: 'completed',
                message: 'Respuesta nueva',
                summary: 'ok',
                artifacts: [],
              })
              resolve()
            }
          }),
      )

    const firstRequest = useAgentStore.getState().send('Primera solicitud', { route: '/' })
    await vi.waitFor(() => expect(streamAgentChat).toHaveBeenCalledOnce())
    useAgentStore.getState().reset()

    const secondRequest = useAgentStore.getState().send('Segunda solicitud', { route: '/' })
    await vi.waitFor(() => expect(streamAgentChat).toHaveBeenCalledTimes(2))
    rejectFirst?.(new DOMException('Aborted', 'AbortError'))
    await firstRequest

    expect(useAgentStore.getState().loading).toBe(true)
    expect(useAgentStore.getState().turns.at(-1)).toMatchObject({
      role: 'assistant',
      status: 'sending',
    })

    finishSecond?.()
    await secondRequest
    expect(useAgentStore.getState().turns.at(-1)).toMatchObject({
      role: 'assistant',
      status: 'done',
      content: 'Respuesta nueva',
    })
  })

  it('increments mutationExecutionCount only when confirmed mutation completes', async () => {
    vi.mocked(streamAgentChat).mockImplementation(async (_params, callbacks) => {
      callbacks.onStarted?.()
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'Movimiento registrado con éxito.',
        summary: 'Éxito',
        artifacts: [],
      })
    })

    expect(useAgentStore.getState().mutationExecutionCount).toBe(0)

    // Ordinary message without confirmationToken -> count remains 0
    await useAgentStore.getState().send('Hola', null)
    expect(useAgentStore.getState().mutationExecutionCount).toBe(0)

    // Confirmed request with confirmationToken -> count increments
    await useAgentStore.getState().send('Sí, confirmo', null, 'valid-token')
    expect(useAgentStore.getState().mutationExecutionCount).toBe(1)
  })

  it('stores validated proposal from response.completed and resolves it on confirm or cancel', async () => {
    expect(parseAgentProposal(null)).toBeNull()
    expect(parseAgentProposal(['bad'])).toBeNull()
    expect(parseAgentProposal('bad')).toBeNull()
    expect(parseAgentProposal({ amountCents: 18_000 })).toEqual({ amountCents: 18_000 })

    const proposal = {
      type: 'expense',
      amountCents: 18_000,
      accountName: 'Crédito',
      categoryName: 'Comida',
      date: '2026-12-17',
      description: 'Pizza',
    }
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas?',
        summary: 'Propuesta',
        artifacts: [],
        confirmationToken: 'tok-pizza',
        confirmationTool: 'create_transaction',
        proposal,
      })
    })

    await useAgentStore.getState().send('180 pizza ayer con crédito', { route: '/' })
    expect(useAgentStore.getState().pendingConfirmation).toMatchObject({
      token: 'tok-pizza',
      toolName: 'create_transaction',
      proposal,
    })
    expect(useAgentStore.getState().turns.at(-1)?.proposal).toEqual({
      toolName: 'create_transaction',
      token: 'tok-pizza',
      data: proposal,
      resolution: 'pending',
    })
    expect(useAgentStore.getState().mutationExecutionCount).toBe(0)

    // Confirm with token -> resolves to confirmed & increments count
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'Listo, registrado.',
        summary: 'OK',
        artifacts: [],
      })
    })
    await useAgentStore.getState().send('Sí, confirmo.', { route: '/' }, 'tok-pizza')
    expect(useAgentStore.getState().turns[1]?.proposal?.resolution).toBe('confirmed')
    expect(useAgentStore.getState().mutationExecutionCount).toBe(1)

    // Second proposal cancelled -> resolves to cancelled without incrementing count
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas?',
        summary: 'Propuesta',
        artifacts: [],
        confirmationToken: 'tok-cancel',
        confirmationTool: 'create_transaction',
        proposal,
      })
    })
    await useAgentStore.getState().send('otra pizza', { route: '/' })
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'Cancelado.',
        summary: 'Cancelado',
        artifacts: [],
      })
    })
    await useAgentStore.getState().send('No, cancela esa acción.', { route: '/' })
    expect(useAgentStore.getState().turns[5]?.proposal?.resolution).toBe('cancelled')
    expect(useAgentStore.getState().mutationExecutionCount).toBe(1)
  })

  it('A4-2 & R5-1: binds each proposal to its own token, marks A uncertain + refreshes cache if confirming A yields B', async () => {
    const proposalA = { type: 'expense', amountCents: 18_000, description: 'Pizza' }
    const proposalB = { type: 'expense', amountCents: 9_500, description: 'Uber' }

    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas Pizza?',
        summary: 'Propuesta A',
        artifacts: [],
        confirmationToken: 'tok-A',
        confirmationTool: 'create_transaction',
        proposal: proposalA,
      })
    })
    await useAgentStore.getState().send('180 pizza', { route: '/' })

    // Confirming A produces a new proposal B (tok-B)
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas Uber?',
        summary: 'Propuesta B',
        artifacts: [],
        confirmationToken: 'tok-B',
        confirmationTool: 'create_transaction',
        proposal: proposalB,
      })
    })
    await useAgentStore.getState().send('Sí, confirmo.', { route: '/' }, 'tok-A')

    const state = useAgentStore.getState()
    const turnA = state.turns[1]
    const turnB = state.turns[3]
    expect(turnA.proposal?.token).toBe('tok-A')
    expect(turnA.proposal?.resolution).toBe('uncertain')
    expect(state.refreshCount).toBe(1)
    expect(turnB.proposal?.token).toBe('tok-B')
    expect(turnB.proposal?.resolution).toBe('pending')

    // Confirming B marks ONLY B as confirmed; A remains uncertain (never Cancelled or Confirmed)
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'Uber registrado.',
        summary: 'OK',
        artifacts: [],
      })
    })
    await useAgentStore.getState().send('Sí, confirmo.', { route: '/' }, 'tok-B')

    const afterB = useAgentStore.getState()
    expect(afterB.turns[1].proposal?.resolution).toBe('uncertain')
    expect(afterB.turns[3].proposal?.resolution).toBe('confirmed')
  })

  it('A4-3: marks confirmation network error as uncertain (never Cancelled on follow-up) and triggers cache refresh', async () => {
    const proposal = { type: 'expense', amountCents: 18_000, description: 'Pizza' }
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas Pizza?',
        summary: 'Propuesta',
        artifacts: [],
        confirmationToken: 'tok-net',
        confirmationTool: 'create_transaction',
        proposal,
      })
    })
    await useAgentStore.getState().send('180 pizza', { route: '/' })

    // Network drops during confirmation
    vi.mocked(streamAgentChat).mockRejectedValueOnce(new Error('Network lost'))
    await useAgentStore.getState().send('Sí, confirmo.', { route: '/' }, 'tok-net')

    const afterFail = useAgentStore.getState()
    expect(afterFail.turns[1].proposal?.resolution).toBe('uncertain')
    expect(afterFail.pendingConfirmation?.token).toBe('tok-net')
    expect(afterFail.refreshCount).toBe(1)

    // User asks "¿quedó?" without token -> proposal MUST stay uncertain (NOT cancelled!)
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'completed',
        message: 'Déjame revisar.',
        summary: 'OK',
        artifacts: [],
      })
    })
    await useAgentStore.getState().send('¿quedó?', { route: '/' })
    expect(useAgentStore.getState().turns[1].proposal?.resolution).toBe('uncertain')
  })

  it('A4-4: marks proposal as failed when confirmation finishes without status=completed (e.g. expired token)', async () => {
    const proposal = { type: 'expense', amountCents: 18_000, description: 'Pizza' }
    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'confirmation_required',
        message: '¿Confirmas Pizza?',
        summary: 'Propuesta',
        artifacts: [],
        confirmationToken: 'tok-exp',
        confirmationTool: 'create_transaction',
        proposal,
      })
    })
    await useAgentStore.getState().send('180 pizza', { route: '/' })

    vi.mocked(streamAgentChat).mockImplementationOnce(async (_params, callbacks) => {
      callbacks.onCompleted?.({
        status: 'refused',
        message: 'La confirmación venció. Vuelve a pedirlo.',
        summary: 'Vencida',
        artifacts: [],
      })
    })
    await useAgentStore.getState().send('Sí, confirmo.', { route: '/' }, 'tok-exp')

    expect(useAgentStore.getState().turns[1].proposal?.resolution).toBe('failed')
    expect(useAgentStore.getState().pendingConfirmation).toBeNull()
  })
})
