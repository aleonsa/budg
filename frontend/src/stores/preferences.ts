import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Account } from '@/types'

export interface PreferencesState {
  defaultAccountId: string | null
  setDefaultAccountId: (accountId: string | null) => void
}

export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      defaultAccountId: null,
      setDefaultAccountId: (defaultAccountId) => set({ defaultAccountId }),
    }),
    {
      name: 'budg.preferences',
    },
  ),
)

/**
 * Resolve the user's preferred default account against current active accounts.
 * Falls back to the first active account when the saved ID is missing or inactive.
 */
export function resolveDefaultAccountId(
  accounts: Pick<Account, 'id' | 'isActive'>[],
  preferredAccountId: string | null,
): string | null {
  const active = accounts.filter((account) => account.isActive)
  if (active.length === 0) return null
  if (preferredAccountId && active.some((account) => account.id === preferredAccountId)) {
    return preferredAccountId
  }
  return active[0].id
}
