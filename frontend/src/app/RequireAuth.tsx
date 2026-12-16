import { Navigate, useLocation } from 'react-router'
import type { ReactNode } from 'react'
import { useAuth } from '@/stores/auth'

/**
 * Guard that redirects unauthenticated users to /login. While the session is
 * being restored on first load (`status === 'loading'`), it renders nothing so
 * we don't bounce to /login before Supabase answers.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status)
  const location = useLocation()

  if (status === 'loading') return null
  if (status !== 'authenticated') {
    const from = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to="/login" replace state={{ from }} />
  }
  return <>{children}</>
}
