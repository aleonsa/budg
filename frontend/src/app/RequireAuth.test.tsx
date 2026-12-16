import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { useAuth } from '@/stores/auth'
import { RequireAuth } from './RequireAuth'

function LoginDestination() {
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from
  return <p>Login requested from {from}</p>
}

function renderProtectedRoute(initialEntry = '/accounts') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="/accounts"
          element={
            <RequireAuth>
              <p>Private accounts</p>
            </RequireAuth>
          }
        />
        <Route
          path="/oauth/consent"
          element={
            <RequireAuth>
              <p>OAuth consent</p>
            </RequireAuth>
          }
        />
        <Route path="/login" element={<LoginDestination />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('RequireAuth', () => {
  afterEach(() => useAuth.setState({ status: 'loading', user: null, error: null }))

  it('renders nothing while session status is still loading', () => {
    useAuth.setState({ status: 'loading', user: null })

    renderProtectedRoute()

    expect(screen.queryByText('Private accounts')).not.toBeInTheDocument()
    expect(screen.queryByText(/Login requested/)).not.toBeInTheDocument()
  })

  it('redirects unauthenticated users to login and preserves their destination', () => {
    useAuth.setState({ status: 'unauthenticated', user: null })

    renderProtectedRoute()

    expect(screen.getByText('Login requested from /accounts')).toBeInTheDocument()
    expect(screen.queryByText('Private accounts')).not.toBeInTheDocument()
  })

  it('preserves query parameters when redirecting unauthenticated users to login', () => {
    useAuth.setState({ status: 'unauthenticated', user: null })

    renderProtectedRoute('/oauth/consent?authorization_id=auth-123')

    expect(
      screen.getByText('Login requested from /oauth/consent?authorization_id=auth-123'),
    ).toBeInTheDocument()
  })

  it('shows protected content to authenticated users', () => {
    useAuth.setState({
      status: 'authenticated',
      user: { id: 'u1', email: 'ana@example.com', name: 'Ana' },
    })

    renderProtectedRoute()

    expect(screen.getByText('Private accounts')).toBeInTheDocument()
  })
})
