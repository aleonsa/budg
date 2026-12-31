import { create } from 'zustand'
import type { Cents, TransactionType } from '@/types'

export type QuickActionType = 'movement' | 'expense' | 'income' | 'transfer' | 'account' | null

export interface CaptureNormalizedPayload {
  type: TransactionType
  amount: Cents
  date: string
  description: string
  accountId: string
  categoryId: string | null
  merchant?: string
  transferToAccountId?: string | null
  msiInstallmentCount?: number
}

export interface UncertainCaptureAttempt {
  fingerprint: string
  idempotencyKey: string
  payload: CaptureNormalizedPayload
  toastLabel: string
  priorMatchCount: number
}

export function buildPayloadFingerprint(input: CaptureNormalizedPayload): string {
  return JSON.stringify(input)
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `cap-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

interface QuickActionStore {
  isOpen: boolean
  action: QuickActionType
  defaultDate?: string
  payloadKeys: Record<string, string>
  uncertainAttempt: UncertainCaptureAttempt | null
  openQuickAction: (action?: QuickActionType, date?: string) => void
  closeQuickAction: () => void
  getOrCreateIdempotencyKey: (fingerprint: string) => string
  recordUncertainAttempt: (attempt: UncertainCaptureAttempt) => void
  resolveAttemptSuccess: (fingerprint: string) => void
  clearUncertainAttempt: () => void
  resetCaptureAttempts: () => void
}

export const useQuickActionStore = create<QuickActionStore>((set, get) => ({
  isOpen: false,
  action: null,
  defaultDate: undefined,
  payloadKeys: {},
  uncertainAttempt: null,

  openQuickAction: (action = 'movement', date) =>
    set({ isOpen: true, action: action ?? 'movement', defaultDate: date }),

  closeQuickAction: () => set({ isOpen: false, action: null, defaultDate: undefined }),

  getOrCreateIdempotencyKey: (fingerprint) => {
    const state = get()
    if (state.uncertainAttempt?.fingerprint === fingerprint) {
      return state.uncertainAttempt.idempotencyKey
    }
    const existing = state.payloadKeys[fingerprint]
    if (existing) return existing
    const created = generateIdempotencyKey()
    set((prev) => ({
      payloadKeys: { ...prev.payloadKeys, [fingerprint]: created },
    }))
    return created
  },

  recordUncertainAttempt: (attempt) =>
    set((prev) => ({
      uncertainAttempt: attempt,
      payloadKeys: { ...prev.payloadKeys, [attempt.fingerprint]: attempt.idempotencyKey },
    })),

  resolveAttemptSuccess: (fingerprint) =>
    set((prev) => {
      const nextKeys = { ...prev.payloadKeys }
      delete nextKeys[fingerprint]
      return {
        payloadKeys: nextKeys,
        uncertainAttempt:
          prev.uncertainAttempt?.fingerprint === fingerprint ? null : prev.uncertainAttempt,
      }
    }),

  clearUncertainAttempt: () => set({ uncertainAttempt: null }),

  resetCaptureAttempts: () => set({ payloadKeys: {}, uncertainAttempt: null }),
}))
