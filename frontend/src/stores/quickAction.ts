import { create } from 'zustand'
import { useAuth } from '@/stores/auth'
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
  priorMatchCount: number | null
  origin?: 'network-error' | 'in-flight-close'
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
  inFlightAttempt: UncertainCaptureAttempt | null
  openQuickAction: (action?: QuickActionType, date?: string) => void
  closeQuickAction: () => void
  getOrCreateIdempotencyKey: (fingerprint: string) => string
  setInFlightAttempt: (attempt: UncertainCaptureAttempt | null) => void
  recordUncertainAttempt: (attempt: UncertainCaptureAttempt) => void
  resolveAttemptSuccess: (fingerprint: string) => void
  resolveInFlightClientError: (idempotencyKey: string) => void
  clearUncertainAttempt: (options?: { dropKeyForFingerprint?: string }) => void
  resetCaptureAttempts: () => void
}

export const useQuickActionStore = create<QuickActionStore>((set, get) => ({
  isOpen: false,
  action: null,
  defaultDate: undefined,
  payloadKeys: {},
  uncertainAttempt: null,
  inFlightAttempt: null,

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

  setInFlightAttempt: (attempt) => set({ inFlightAttempt: attempt }),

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
        inFlightAttempt:
          prev.inFlightAttempt?.fingerprint === fingerprint ? null : prev.inFlightAttempt,
        uncertainAttempt:
          prev.uncertainAttempt?.fingerprint === fingerprint ? null : prev.uncertainAttempt,
      }
    }),

  resolveInFlightClientError: (idempotencyKey) =>
    set((prev) => ({
      inFlightAttempt:
        prev.inFlightAttempt?.idempotencyKey === idempotencyKey ? null : prev.inFlightAttempt,
      uncertainAttempt:
        prev.uncertainAttempt?.idempotencyKey === idempotencyKey &&
        prev.uncertainAttempt.origin === 'in-flight-close'
          ? null
          : prev.uncertainAttempt,
    })),

  clearUncertainAttempt: (options) =>
    set((prev) => {
      if (!options?.dropKeyForFingerprint) {
        return { uncertainAttempt: null }
      }
      const nextKeys = { ...prev.payloadKeys }
      delete nextKeys[options.dropKeyForFingerprint]
      return { uncertainAttempt: null, payloadKeys: nextKeys }
    }),

  resetCaptureAttempts: () =>
    set({ payloadKeys: {}, uncertainAttempt: null, inFlightAttempt: null }),
}))

// M6: Wipe in-memory capture attempts on explicit sign-out or user switch (never on transient 401)
let lastObservedUserId: string | null = useAuth.getState().user?.id ?? null
useAuth.subscribe((state) => {
  const nextUserId = state.user?.id ?? null
  if (lastObservedUserId !== null && nextUserId !== lastObservedUserId) {
    useQuickActionStore.getState().resetCaptureAttempts()
    useQuickActionStore.getState().closeQuickAction()
  }
  lastObservedUserId = nextUserId
})
