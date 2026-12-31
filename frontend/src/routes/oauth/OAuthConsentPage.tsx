import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { OAuthAuthorizationDetails, SupabaseClient } from '@supabase/supabase-js'
import { BudgLogo } from '@/components/common/BudgLogo'
import { getSupabase } from '@/lib/supabase/client'
import { useAuth } from '@/stores/auth'

type ConsentState =
  | { kind: 'loading' }
  | { kind: 'redirecting' }
  | { kind: 'ready'; details: OAuthAuthorizationDetails }
  | { kind: 'error'; message: string }

function isSafeOAuthRedirectUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function ConsentShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] p-4 text-[var(--fg)]">
      <div className="w-full max-w-[380px] space-y-4">
        <div className="flex flex-col items-center gap-2 text-center">
          <BudgLogo size={36} />
          <p className="text-xs font-medium text-[var(--mut)]">Autorización de acceso</p>
        </div>
        <div className="rounded-[22px] bg-[var(--surf)] p-5 shadow-[0_8px_28px_var(--sh)]">
          {children}
        </div>
      </div>
    </div>
  )
}

function ConsentError({ message }: { message: string }) {
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-base font-semibold text-[var(--fg)]">No se pudo continuar</h1>
        <p role="alert" className="text-xs leading-relaxed text-[var(--neg)]">
          {message}
        </p>
      </div>
      <Link
        to="/"
        className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-sm font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
      >
        Volver al inicio
      </Link>
    </div>
  )
}

function ConsentFlow({
  authorizationId,
  supabase,
}: {
  authorizationId: string
  supabase: SupabaseClient
}) {
  const authEmail = useAuth((s) => s.user?.email)
  const [state, setState] = useState<ConsentState>({ kind: 'loading' })
  const [submitting, setSubmitting] = useState<'approve' | 'deny' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      try {
        const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)
        if (cancelled) return

        if (error || !data) {
          setState({
            kind: 'error',
            message: 'La solicitud de autorización es inválida o expiró.',
          })
          return
        }

        if (!('authorization_id' in data)) {
          if (!isSafeOAuthRedirectUrl(data.redirect_url)) {
            setState({
              kind: 'error',
              message: 'No se recibió una URL de redirección válida.',
            })
            return
          }
          setState({ kind: 'redirecting' })
          window.location.assign(data.redirect_url)
          return
        }

        setState({ kind: 'ready', details: data })
      } catch {
        if (!cancelled) {
          setState({
            kind: 'error',
            message: 'La solicitud de autorización es inválida o expiró.',
          })
        }
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [authorizationId, supabase])

  const handleDecision = async (decision: 'approve' | 'deny') => {
    if (submitting !== null) return
    setActionError(null)
    setSubmitting(decision)

    const fallbackError =
      decision === 'approve'
        ? 'No se pudo completar la autorización. Intenta de nuevo.'
        : 'No se pudo rechazar la solicitud. Intenta de nuevo.'

    try {
      const response =
        decision === 'approve'
          ? await supabase.auth.oauth.approveAuthorization(authorizationId, {
              skipBrowserRedirect: true,
            })
          : await supabase.auth.oauth.denyAuthorization(authorizationId, {
              skipBrowserRedirect: true,
            })

      if (response.error || !response.data || !isSafeOAuthRedirectUrl(response.data.redirect_url)) {
        setSubmitting(null)
        setActionError(fallbackError)
        return
      }

      setState({ kind: 'redirecting' })
      window.location.assign(response.data.redirect_url)
    } catch {
      setSubmitting(null)
      setActionError(fallbackError)
    }
  }

  if (state.kind === 'loading') {
    return (
      <p role="status" className="py-4 text-center text-xs text-[var(--mut)]">
        Cargando solicitud de autorización…
      </p>
    )
  }

  if (state.kind === 'redirecting') {
    return (
      <p role="status" className="py-4 text-center text-xs text-[var(--mut)]">
        Redirigiendo…
      </p>
    )
  }

  if (state.kind === 'error') {
    return <ConsentError message={state.message} />
  }

  const { details } = state
  const clientName = details.client.name.trim() || 'Aplicación externa'
  const userEmail = details.user.email || authEmail || ''
  const scopes = details.scope.split(/\s+/).filter(Boolean)

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-base font-semibold text-[var(--fg)]">Autorizar a {clientName}</h1>
        {details.client.uri && (
          <p className="truncate text-xs text-[var(--mut)]">{details.client.uri}</p>
        )}
      </div>

      {userEmail && (
        <div className="rounded-[14px] bg-[var(--bg)] px-3 py-2.5 text-xs">
          <span className="text-[var(--mut)]">Cuenta: </span>
          <span className="font-semibold text-[var(--fg)]">{userEmail}</span>
        </div>
      )}

      <div className="border-t border-[var(--line)]/60 pt-3.5">
        <p className="text-xs leading-relaxed text-[var(--fg)]">
          Podrá leer tus finanzas y, con tu confirmación, modificarlas.
        </p>

        {scopes.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <p className="text-[11px] font-medium text-[var(--mut)]">Permisos solicitados</p>
            <div className="flex flex-wrap gap-1.5">
              {scopes.map((scope) => (
                <span
                  key={scope}
                  className="rounded-full bg-[var(--ctrl)] px-2.5 py-1 text-[11px] font-medium text-[var(--fg)]"
                >
                  {scope}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {actionError && (
        <p role="alert" className="text-xs text-[var(--neg)]">
          {actionError}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          disabled={submitting !== null}
          onClick={() => void handleDecision('deny')}
          className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-sm font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
        >
          {submitting === 'deny' ? 'Rechazando…' : 'Rechazar'}
        </button>
        <button
          type="button"
          disabled={submitting !== null}
          onClick={() => void handleDecision('approve')}
          className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--fg)] text-sm font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
        >
          {submitting === 'approve' ? 'Autorizando…' : 'Autorizar'}
        </button>
      </div>
    </div>
  )
}

export default function OAuthConsentPage() {
  const [searchParams] = useSearchParams()
  const authorizationId = searchParams.get('authorization_id')?.trim() ?? ''
  const supabase = getSupabase()

  if (!authorizationId) {
    return (
      <ConsentShell>
        <ConsentError message="Falta el parámetro authorization_id en la solicitud de autorización." />
      </ConsentShell>
    )
  }

  if (!supabase) {
    return (
      <ConsentShell>
        <ConsentError message="Supabase no está configurado. Define VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY." />
      </ConsentShell>
    )
  }

  return (
    <ConsentShell>
      <ConsentFlow key={authorizationId} authorizationId={authorizationId} supabase={supabase} />
    </ConsentShell>
  )
}
