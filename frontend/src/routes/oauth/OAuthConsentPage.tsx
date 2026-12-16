import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { OAuthAuthorizationDetails, SupabaseClient } from '@supabase/supabase-js'
import { Badge, Button, Card, Separator } from '@/components/ui'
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
    <div className="flex min-h-screen items-center justify-center bg-[hsl(var(--sidebar-bg))] p-4">
      <div className="w-full max-w-[380px] space-y-3.5">
        <div className="text-center">
          <p className="text-xl font-semibold tracking-[-0.045em] text-foreground">budg</p>
          <p className="mt-1 text-xs text-muted-foreground">Autorización de acceso</p>
        </div>
        <Card className="p-4 shadow-[0_8px_28px_rgba(0,0,0,0.05)]">{children}</Card>
      </div>
    </div>
  )
}

function ConsentError({ message }: { message: string }) {
  return (
    <div className="space-y-3.5">
      <div className="space-y-1">
        <h1 className="text-sm font-semibold text-foreground">No se pudo continuar</h1>
        <p role="alert" className="text-xs leading-relaxed text-destructive">
          {message}
        </p>
      </div>
      <Link to="/" className="block">
        <Button variant="outline" className="w-full" asChild>
          Volver al inicio
        </Button>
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
      <p role="status" className="py-4 text-center text-xs text-muted-foreground">
        Cargando solicitud de autorización…
      </p>
    )
  }

  if (state.kind === 'redirecting') {
    return (
      <p role="status" className="py-4 text-center text-xs text-muted-foreground">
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
    <div className="space-y-3.5">
      <div className="space-y-1">
        <h1 className="text-sm font-semibold text-foreground">Autorizar a {clientName}</h1>
        {details.client.uri && (
          <p className="truncate text-[11px] text-muted-foreground">{details.client.uri}</p>
        )}
      </div>

      {userEmail && (
        <div className="rounded-md bg-muted/50 px-2.5 py-2 text-xs">
          <span className="text-muted-foreground">Cuenta: </span>
          <span className="font-medium text-foreground">{userEmail}</span>
        </div>
      )}

      <Separator />

      <div className="space-y-2">
        <p className="text-xs leading-relaxed text-foreground">
          Podrá leer tus finanzas y, con tu confirmación, modificarlas.
        </p>

        {scopes.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <p className="text-[11px] font-medium text-muted-foreground">Permisos solicitados</p>
            <div className="flex flex-wrap gap-1.5">
              {scopes.map((scope) => (
                <Badge key={scope} variant="secondary">
                  {scope}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </div>

      {actionError && (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      )}

      <div className="flex gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          disabled={submitting !== null}
          onClick={() => void handleDecision('deny')}
        >
          {submitting === 'deny' ? 'Rechazando…' : 'Rechazar'}
        </Button>
        <Button
          type="button"
          className="flex-1"
          disabled={submitting !== null}
          onClick={() => void handleDecision('approve')}
        >
          {submitting === 'approve' ? 'Autorizando…' : 'Autorizar'}
        </Button>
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
