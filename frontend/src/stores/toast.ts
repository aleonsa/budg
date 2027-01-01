import { create } from 'zustand'

export interface ToastItem {
  id: number
  message: string
  durationMs: number
  onUndo?: () => Promise<void> | void
  undoPending?: boolean
  undoError?: string | null
}

interface ShowToastOptions {
  durationMs?: number
  onUndo?: () => Promise<void> | void
}

interface ToastState {
  current: ToastItem | null
  show: (message: string, optionsOrDuration?: number | ShowToastOptions) => void
  runUndo: () => Promise<void>
  dismiss: () => void
}

let nextToastId = 1
let dismissTimer: ReturnType<typeof setTimeout> | null = null

function clearTimer() {
  if (dismissTimer) {
    clearTimeout(dismissTimer)
    dismissTimer = null
  }
}

export const useToastStore = create<ToastState>((set, get) => ({
  current: null,

  show: (message, optionsOrDuration) => {
    clearTimer()
    const options: ShowToastOptions =
      typeof optionsOrDuration === 'number'
        ? { durationMs: optionsOrDuration }
        : (optionsOrDuration ?? {})
    const durationMs = options.durationMs ?? (options.onUndo ? 6000 : 2600)
    const id = nextToastId++
    set({
      current: {
        id,
        message,
        durationMs,
        onUndo: options.onUndo,
        undoPending: false,
        undoError: null,
      },
    })
    if (durationMs > 0) {
      dismissTimer = setTimeout(() => {
        dismissTimer = null
        set((state) => (state.current?.id === id ? { current: null } : state))
      }, durationMs)
    }
  },

  runUndo: async () => {
    const item = get().current
    if (!item?.onUndo || item.undoPending) return
    clearTimer()
    const id = item.id
    set((state) =>
      state.current?.id === id
        ? { current: { ...state.current, undoPending: true, undoError: null } }
        : state,
    )
    try {
      await item.onUndo()
      set((state) => (state.current?.id === id ? { current: null } : state))
    } catch {
      clearTimer()
      set((state) =>
        state.current?.id === id
          ? {
              current: {
                ...state.current,
                undoPending: false,
                undoError: 'No se pudo deshacer el movimiento.',
              },
            }
          : {
              current: {
                ...item,
                id: nextToastId++,
                undoPending: false,
                undoError: 'No se pudo deshacer el movimiento.',
              },
            },
      )
    }
  },

  dismiss: () => {
    clearTimer()
    set({ current: null })
  },
}))
