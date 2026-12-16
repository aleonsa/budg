import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequireAuth } from '@/app/RequireAuth'
import { __setSupabaseForTests } from '@/lib/supabase/client'
import LoginPage from '@/routes/login/LoginPage'
import { __resetAuthSubscriptionBindingForTests, useAuth } from '@/stores/auth'
import OAuthConsentPage from './OAuthConsentPage'

const sampleDetails = {
  authorization_id: 'auth-123',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  client: {
    id: 'client-1',
    name: 'Claude',
    uri: 'https://claude.ai',
    logo_uri: '',
  },
  user: {
    id: 'user-1',
    email: 'ana@example.com',
  },
  scope: 'openid email profile',
}

function fakeSupabase(
  overrides: {
    getAuthorizationDetails?: ReturnType<typeof vi.fn>
    approveAuthorization?: ReturnType<typeof vi.fn>
    denyAuthorization?: ReturnType<typeof vi.fn>
    getSession?: ReturnType<typeof vi.fn>
    signInWithPassword?: ReturnType<typeof vi.fn>
  } = {},
) {
  return {
    auth: {
      getSession:
        overrides.getSession ??
        vi.fn().mockResolvedValue({
          data: {
            session: {
              user: {
                id: 'user-1',
                email: 'ana@example.com',
                user_metadata: { name: 'Ana' },
              },
            },
          },
          error: null,
        }),
      signInWithPassword:
        overrides.signInWithPassword ?? vi.fn().mockResolvedValue({ data: {}, error: null }),
      onAuthStateChange: vi.fn(() => ({ unsubscribe: vi.fn() })),
      oauth: {
        getAuthorizationDetails:
          overrides.getAuthorizationDetails ??
          vi.fn().mockResolvedValue({ data: sampleDetails, error: null }),
        approveAuthorization:
          overrides.approveAuthorization ??
          vi.fn().mockResolvedValue({
            data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc&state=s1' },
            error: null,
          }),
        denyAuthorization:
          overrides.denyAuthorization ??
          vi.fn().mockResolvedValue({
            data: {
              redirect_url: 'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s1',
            },
            error: null,
          }),
      },
    },
  }
}

function renderConsent(initialEntry = '/oauth/consent?authorization_id=auth-123') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/oauth/consent"
          element={
            <RequireAuth>
              <OAuthConsentPage />
            </RequireAuth>
          }
        />
        <Route path="/" element={<p>Dashboard destination</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('OAuthConsentPage', () => {
  const assignSpy = vi.fn()

  beforeEach(() => {
    assignSpy.mockReset()
    vi.stubGlobal('location', { ...window.location, assign: assignSpy })
    __resetAuthSubscriptionBindingForTests()
    useAuth.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'ana@example.com', name: 'Ana' },
      error: null,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    __setSupabaseForTests(null)
    __resetAuthSubscriptionBindingForTests()
    vi.restoreAllMocks()
    useAuth.setState({ status: 'loading', user: null, error: null })
  })

  it('shows an error without calling Supabase when authorization_id is missing', () => {
    const supa = fakeSupabase()
    __setSupabaseForTests(supa as never)

    renderConsent('/oauth/consent')

    expect(screen.getByRole('alert')).toHaveTextContent(/authorization_id/i)
    expect(supa.auth.oauth.getAuthorizationDetails).not.toHaveBeenCalled()
  })

  it('loads authorization details and displays client, user, description, and scopes', async () => {
    const supa = fakeSupabase()
    __setSupabaseForTests(supa as never)

    renderConsent()

    expect(screen.getByRole('status')).toHaveTextContent('Cargando solicitud de autorización…')

    expect(await screen.findByRole('heading', { name: /Claude/ })).toBeInTheDocument()
    expect(supa.auth.oauth.getAuthorizationDetails).toHaveBeenCalledWith('auth-123')
    expect(screen.getByText('ana@example.com')).toBeInTheDocument()
    expect(
      screen.getByText('Podrá leer tus finanzas y, con tu confirmación, modificarlas.'),
    ).toBeInTheDocument()
    expect(screen.getByText('openid')).toBeInTheDocument()
    expect(screen.getByText('email')).toBeInTheDocument()
    expect(screen.getByText('profile')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Autorizar' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
  })

  it('omits the scopes section when scope is empty', async () => {
    const supa = fakeSupabase({
      getAuthorizationDetails: vi.fn().mockResolvedValue({
        data: { ...sampleDetails, scope: '   ' },
        error: null,
      }),
    })
    __setSupabaseForTests(supa as never)

    renderConsent()

    expect(await screen.findByRole('heading', { name: /Claude/ })).toBeInTheDocument()
    expect(screen.queryByText('Permisos solicitados')).not.toBeInTheDocument()
  })

  it('redirects immediately when authorization was already approved', async () => {
    const redirectUrl = 'https://claude.ai/api/mcp/auth_callback?code=already&state=s1'
    const supa = fakeSupabase({
      getAuthorizationDetails: vi.fn().mockResolvedValue({
        data: { redirect_url: redirectUrl },
        error: null,
      }),
    })
    __setSupabaseForTests(supa as never)

    renderConsent()

    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith(redirectUrl)
    })
  })

  it.each(['http://claude.ai/callback', 'javascript:alert(1)', 'not a url'])(
    'refuses to redirect to a non-https redirect_url (%s)',
    async (redirectUrl) => {
      const supa = fakeSupabase({
        getAuthorizationDetails: vi.fn().mockResolvedValue({
          data: { redirect_url: redirectUrl },
          error: null,
        }),
      })
      __setSupabaseForTests(supa as never)

      renderConsent()

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'No se recibió una URL de redirección válida.',
      )
      expect(assignSpy).not.toHaveBeenCalled()
    },
  )

  it('approves authorization and redirects to redirect_url', async () => {
    const supa = fakeSupabase()
    __setSupabaseForTests(supa as never)
    const user = userEvent.setup()

    renderConsent()

    await user.click(await screen.findByRole('button', { name: 'Autorizar' }))

    expect(supa.auth.oauth.approveAuthorization).toHaveBeenCalledWith('auth-123', {
      skipBrowserRedirect: true,
    })
    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith(
        'https://claude.ai/api/mcp/auth_callback?code=abc&state=s1',
      )
    })
  })

  it('denies authorization and redirects to redirect_url', async () => {
    const supa = fakeSupabase()
    __setSupabaseForTests(supa as never)
    const user = userEvent.setup()

    renderConsent()

    await user.click(await screen.findByRole('button', { name: 'Rechazar' }))

    expect(supa.auth.oauth.denyAuthorization).toHaveBeenCalledWith('auth-123', {
      skipBrowserRedirect: true,
    })
    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith(
        'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s1',
      )
    })
  })

  it('shows an error when loading authorization details fails', async () => {
    const supa = fakeSupabase({
      getAuthorizationDetails: vi.fn().mockResolvedValue({
        data: null,
        error: { message: 'Authorization expired' },
      }),
    })
    __setSupabaseForTests(supa as never)

    renderConsent()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La solicitud de autorización es inválida o expiró.',
    )
    expect(assignSpy).not.toHaveBeenCalled()
  })

  it('shows an error and keeps actions usable when approval fails', async () => {
    const supa = fakeSupabase({
      approveAuthorization: vi.fn().mockResolvedValue({
        data: null,
        error: { message: 'Server error' },
      }),
    })
    __setSupabaseForTests(supa as never)
    const user = userEvent.setup()

    renderConsent()

    await user.click(await screen.findByRole('button', { name: 'Autorizar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo completar la autorización. Intenta de nuevo.',
    )
    expect(screen.getByRole('button', { name: 'Autorizar' })).toBeEnabled()
    expect(assignSpy).not.toHaveBeenCalled()
  })

  it('shows an error when denying authorization throws', async () => {
    const supa = fakeSupabase({
      denyAuthorization: vi.fn().mockRejectedValue(new Error('network down')),
    })
    __setSupabaseForTests(supa as never)
    const user = userEvent.setup()

    renderConsent()

    await user.click(await screen.findByRole('button', { name: 'Rechazar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo rechazar la solicitud. Intenta de nuevo.',
    )
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(assignSpy).not.toHaveBeenCalled()
  })

  it('refuses unsafe javascript: redirect_url returned from getAuthorizationDetails', async () => {
    const supa = fakeSupabase({
      getAuthorizationDetails: vi.fn().mockResolvedValue({
        data: { redirect_url: 'javascript:alert(1)' },
        error: null,
      }),
    })
    __setSupabaseForTests(supa as never)

    renderConsent()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se recibió una URL de redirección válida.',
    )
    expect(assignSpy).not.toHaveBeenCalled()
  })

  it('shows an error when Supabase is not configured', () => {
    vi.stubEnv('VITE_SUPABASE_URL', '')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '')
    __setSupabaseForTests(null)

    renderConsent()

    expect(screen.getByRole('alert')).toHaveTextContent('Supabase no está configurado.')
  })

  it('redirects unauthenticated users to login and returns to consent after sign-in', async () => {
    useAuth.setState({ status: 'unauthenticated', user: null, error: null })
    const supa = fakeSupabase()
    __setSupabaseForTests(supa as never)
    const user = userEvent.setup()

    renderConsent('/oauth/consent?authorization_id=auth-123')

    expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeInTheDocument()
    expect(supa.auth.oauth.getAuthorizationDetails).not.toHaveBeenCalled()

    await user.type(screen.getByRole('textbox', { name: 'Email' }), 'ana@example.com')
    await user.type(screen.getByLabelText('Contraseña'), 'secret')
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }))

    expect(await screen.findByRole('heading', { name: /Claude/ })).toBeInTheDocument()
    expect(supa.auth.oauth.getAuthorizationDetails).toHaveBeenCalledWith('auth-123')
  })
})
