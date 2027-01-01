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

export type CaptureAttemptStatus = 'pending' | 'uncertain' | 'saved' | 'rejected'

export interface UncertainCaptureAttempt {
  idempotencyKey: string
  fingerprint: string
  payload: CaptureNormalizedPayload
  toastLabel: string
  priorMatchCount: number | null
  inFlightCount: number
  hadNetworkError: boolean
  status: CaptureAttemptStatus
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

function deriveUncertainAttempt(
  attempts: Record<string, UncertainCaptureAttempt>,
): UncertainCaptureAttempt | null {
  for (const record of Object.values(attempts)) {
    if (record.status === 'uncertain') return record
  }
  return null
}

interface QuickActionStore {
  isOpen: boolean
  action: QuickActionType
  defaultDate?: string
  initialText?: string
  authEpoch: number
  draftKeys: Record<string, string>
  attempts: Record<string, UncertainCaptureAttempt>
  uncertainAttempt: UncertainCaptureAttempt | null
  confirmIdenticalFingerprint: string | null
  openQuickAction: (action?: QuickActionType, date?: string, initialText?: string) => void
  closeQuickAction: () => void
  getOrCreateIdempotencyKey: (fingerprint: string) => string
  beginAttempt: (input: {
    idempotencyKey: string
    fingerprint: string
    payload: CaptureNormalizedPayload
    toastLabel: string
    priorMatchCount: number | null
  }) => number
  markInFlightUncertainOnClose: () => void
  settleAttemptRequest: (
    idempotencyKey: string,
    outcome: 'saved' | 'client_error' | 'network_error',
    epoch: number,
    wasSheetClosed?: boolean,
  ) => boolean
  settleAttemptFromRefresh: (idempotencyKey: string, status: 'saved' | 'rejected') => void
  clearConfirmIdenticalFingerprint: () => void
  recordUncertainAttempt: (
    attempt: Omit<UncertainCaptureAttempt, 'inFlightCount' | 'hadNetworkError' | 'status'>,
  ) => void
  clearUncertainAttempt: () => void
  resetCaptureAttempts: () => void
}

export const useQuickActionStore = create<QuickActionStore>((set, get) => ({
  isOpen: false,
  action: null,
  defaultDate: undefined,
  initialText: undefined,
  authEpoch: 0,
  draftKeys: {},
  attempts: {},
  uncertainAttempt: null,
  confirmIdenticalFingerprint: null,

  openQuickAction: (action = 'movement', date, initialText) =>
    set({
      isOpen: true,
      action: action ?? 'movement',
      defaultDate: date,
      initialText,
    }),

  closeQuickAction: () =>
    set({ isOpen: false, action: null, defaultDate: undefined, initialText: undefined }),

  getOrCreateIdempotencyKey: (fingerprint) => {
    const state = get()
    for (const record of Object.values(state.attempts)) {
      if (
        record.fingerprint === fingerprint &&
        (record.status === 'pending' || record.status === 'uncertain')
      ) {
        return record.idempotencyKey
      }
    }
    const existingDraft = state.draftKeys[fingerprint]
    if (existingDraft) return existingDraft
    const created = generateIdempotencyKey()
    set((prev) => ({
      draftKeys: { ...prev.draftKeys, [fingerprint]: created },
    }))
    return created
  },

  beginAttempt: ({ idempotencyKey, fingerprint, payload, toastLabel, priorMatchCount }) => {
    const epoch = get().authEpoch
    set((prev) => {
      const existing = prev.attempts[idempotencyKey]
      const nextRecord: UncertainCaptureAttempt = existing
        ? {
            ...existing,
            // M1: Never overwrite original priorMatchCount on same-key retries
            priorMatchCount: existing.priorMatchCount,
            // M2: Count all concurrent requests sharing this key
            inFlightCount: existing.inFlightCount + 1,
            status: existing.status === 'uncertain' ? 'uncertain' : 'pending',
          }
        : {
            idempotencyKey,
            fingerprint,
            payload,
            toastLabel,
            priorMatchCount,
            inFlightCount: 1,
            hadNetworkError: false,
            status: 'pending',
          }
      const nextAttempts = { ...prev.attempts, [idempotencyKey]: nextRecord }
      return {
        attempts: nextAttempts,
        uncertainAttempt: deriveUncertainAttempt(nextAttempts),
      }
    })
    return epoch
  },

  markInFlightUncertainOnClose: () =>
    set((prev) => {
      let changed = false
      const nextAttempts = { ...prev.attempts }
      for (const [key, rec] of Object.entries(nextAttempts)) {
        if (rec.inFlightCount > 0 && rec.status === 'pending') {
          nextAttempts[key] = { ...rec, status: 'uncertain' }
          changed = true
        }
      }
      if (!changed) return prev
      return {
        attempts: nextAttempts,
        uncertainAttempt: deriveUncertainAttempt(nextAttempts),
      }
    }),

  settleAttemptRequest: (idempotencyKey, outcome, epoch, wasSheetClosed = false) => {
    // M3: Ignore any late network completion after sign-out or user switch
    if (epoch !== get().authEpoch) return false
    const existing = get().attempts[idempotencyKey]
    if (!existing) return false

    set((prev) => {
      const rec = prev.attempts[idempotencyKey]
      if (!rec) return prev
      const nextInFlight = Math.max(0, rec.inFlightCount - 1)
      const nextDrafts = { ...prev.draftKeys }
      let nextRec: UncertainCaptureAttempt
      let nextConfirmFp = prev.confirmIdenticalFingerprint

      if (outcome === 'saved') {
        delete nextDrafts[rec.fingerprint]
        nextRec = { ...rec, inFlightCount: nextInFlight, status: 'saved' }
        if (wasSheetClosed || rec.status === 'uncertain') {
          nextConfirmFp = rec.fingerprint
        }
      } else if (outcome === 'client_error') {
        // M2: Keep protection alive if an earlier request with this key is still in flight or had a prior network failure
        const nextStatus: CaptureAttemptStatus =
          nextInFlight > 0 || rec.hadNetworkError ? rec.status : 'rejected'
        nextRec = { ...rec, inFlightCount: nextInFlight, status: nextStatus }
      } else {
        nextRec = {
          ...rec,
          inFlightCount: nextInFlight,
          hadNetworkError: true,
          status: 'uncertain',
        }
      }

      const nextAttempts = { ...prev.attempts, [idempotencyKey]: nextRec }
      return {
        draftKeys: nextDrafts,
        attempts: nextAttempts,
        uncertainAttempt: deriveUncertainAttempt(nextAttempts),
        confirmIdenticalFingerprint: nextConfirmFp,
      }
    })
    return true
  },

  settleAttemptFromRefresh: (idempotencyKey, status) =>
    set((prev) => {
      const rec = prev.attempts[idempotencyKey]
      if (!rec) return prev
      const nextDrafts = { ...prev.draftKeys }
      if (status === 'saved') {
        delete nextDrafts[rec.fingerprint]
      }
      const nextAttempts = {
        ...prev.attempts,
        [idempotencyKey]: { ...rec, status },
      }
      return {
        draftKeys: nextDrafts,
        attempts: nextAttempts,
        uncertainAttempt: deriveUncertainAttempt(nextAttempts),
        confirmIdenticalFingerprint:
          status === 'saved' ? rec.fingerprint : prev.confirmIdenticalFingerprint,
      }
    }),

  clearConfirmIdenticalFingerprint: () => set({ confirmIdenticalFingerprint: null }),

  recordUncertainAttempt: (attempt) =>
    set((prev) => {
      const nextRec: UncertainCaptureAttempt = {
        ...attempt,
        inFlightCount: 0,
        hadNetworkError: true,
        status: 'uncertain',
      }
      const nextAttempts = { ...prev.attempts, [attempt.idempotencyKey]: nextRec }
      return {
        draftKeys: { ...prev.draftKeys, [attempt.fingerprint]: attempt.idempotencyKey },
        attempts: nextAttempts,
        uncertainAttempt: deriveUncertainAttempt(nextAttempts),
      }
    }),

  clearUncertainAttempt: () =>
    set((prev) => {
      const nextAttempts = { ...prev.attempts }
      for (const [key, rec] of Object.entries(nextAttempts)) {
        if (rec.status === 'uncertain') {
          nextAttempts[key] = { ...rec, status: 'rejected' }
        }
      }
      return {
        attempts: nextAttempts,
        uncertainAttempt: null,
      }
    }),

  resetCaptureAttempts: () =>
    set((prev) => ({
      authEpoch: prev.authEpoch + 1,
      draftKeys: {},
      attempts: {},
      uncertainAttempt: null,
      confirmIdenticalFingerprint: null,
    })),
}))

// M6 & P3r4 M3: Wipe capture attempts and advance authEpoch on explicit sign-out or user switch
let lastObservedUserId: string | null = useAuth.getState().user?.id ?? null
useAuth.subscribe((state) => {
  const nextUserId = state.user?.id ?? null
  if (lastObservedUserId !== null && nextUserId !== lastObservedUserId) {
    useQuickActionStore.getState().resetCaptureAttempts()
    useQuickActionStore.getState().closeQuickAction()
  }
  lastObservedUserId = nextUserId
})
