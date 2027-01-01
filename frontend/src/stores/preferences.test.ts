import { beforeEach, describe, expect, it } from 'vitest'
import { resolveDefaultAccountId, usePreferences } from './preferences'

describe('usePreferences', () => {
  beforeEach(() => {
    window.localStorage.clear()
    usePreferences.setState({ defaultAccountId: null })
  })

  it('persists the selected defaultAccountId to localStorage', () => {
    expect(usePreferences.getState().defaultAccountId).toBeNull()

    usePreferences.getState().setDefaultAccountId('acc-credit')
    expect(usePreferences.getState().defaultAccountId).toBe('acc-credit')

    const stored = JSON.parse(window.localStorage.getItem('budg.preferences') ?? '{}') as {
      state?: { defaultAccountId?: string | null }
    }
    expect(stored.state?.defaultAccountId).toBe('acc-credit')

    usePreferences.getState().setDefaultAccountId(null)
    expect(usePreferences.getState().defaultAccountId).toBeNull()
  })

  it('resolves preferred active account and falls back safely when missing or inactive', () => {
    const accounts = [
      { id: 'acc-1', isActive: true },
      { id: 'acc-2', isActive: false },
      { id: 'acc-3', isActive: true },
    ]

    expect(resolveDefaultAccountId(accounts, 'acc-3')).toBe('acc-3')
    expect(resolveDefaultAccountId(accounts, 'acc-2')).toBe('acc-1')
    expect(resolveDefaultAccountId(accounts, 'deleted-id')).toBe('acc-1')
    expect(resolveDefaultAccountId(accounts, null)).toBe('acc-1')
    expect(resolveDefaultAccountId([{ id: 'acc-2', isActive: false }], 'acc-2')).toBeNull()
    expect(resolveDefaultAccountId([], 'acc-1')).toBeNull()
  })
})
