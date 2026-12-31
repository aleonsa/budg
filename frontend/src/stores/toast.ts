import { create } from 'zustand'

export interface ToastItem {
  id: number
  message: string
  durationMs: number
}

interface ToastState {
  current: ToastItem | null
  show: (message: string, durationMs?: number) => void
  dismiss: () => void
}

let nextToastId = 1
let dismissTimer: ReturnType<typeof setTimeout> | null = null

export const useToastStore = create<ToastState>((set) => ({
  current: null,

  show: (message, durationMs = 2600) => {
    if (dismissTimer) {
      clearTimeout(dismissTimer)
      dismissTimer = null
    }
    const id = nextToastId++
    set({ current: { id, message, durationMs } })
    if (durationMs > 0) {
      dismissTimer = setTimeout(() => {
        dismissTimer = null
        set((state) => (state.current?.id === id ? { current: null } : state))
      }, durationMs)
    }
  },

  dismiss: () => {
    if (dismissTimer) {
      clearTimeout(dismissTimer)
      dismissTimer = null
    }
    set({ current: null })
  },
}))
