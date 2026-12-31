import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { BudgLogo } from '@/components/common/BudgLogo'
import { useAuth } from '@/stores/auth'

interface BarSegment {
  h: number
  c: string
}

const LOGIN_BAR_COLUMNS: BarSegment[][] = [
  [
    { h: 128, c: 'var(--ocrv)' },
    { h: 6, c: 'var(--pizv)' },
  ],
  [
    { h: 38, c: 'var(--terrv)' },
    { h: 20, c: 'var(--pizv)' },
  ],
  [{ h: 256, c: 'var(--salv)' }],
  [{ h: 14, c: 'var(--terrv)' }],
  [
    { h: 114, c: 'var(--ocrv)' },
    { h: 48, c: 'var(--petv)' },
    { h: 60, c: 'var(--terrv)' },
  ],
  [{ h: 86, c: 'var(--salv)' }],
  [{ h: 29, c: 'var(--cirv)' }],
  [
    { h: 135, c: 'var(--pizv)' },
    { h: 14, c: 'var(--terrv)' },
  ],
  [{ h: 80, c: 'var(--rosv)' }],
  [
    { h: 204, c: 'var(--salv)' },
    { h: 25, c: 'var(--terrv)' },
  ],
  [
    { h: 52, c: 'var(--cirv)' },
    { h: 24, c: 'var(--pizv)' },
  ],
  [
    { h: 99, c: 'var(--terrv)' },
    { h: 75, c: 'var(--petv)' },
    { h: 28, c: 'var(--pizv)' },
  ],
  [
    { h: 68, c: 'var(--ocrv)' },
    { h: 76, c: 'var(--salv)' },
  ],
  [{ h: 14, c: 'var(--terrv)' }],
  [{ h: 166, c: 'var(--rosv)' }],
  [
    { h: 25, c: 'var(--terrv)' },
    { h: 10, c: 'var(--cirv)' },
  ],
  [
    { h: 183, c: 'var(--salv)' },
    { h: 30, c: 'var(--terrv)' },
  ],
]

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function getSafeRedirectPath(candidate: unknown): string {
  if (typeof candidate !== 'string') return '/'
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\')) {
    return '/'
  }
  if (hasControlChars(candidate)) return '/'
  try {
    const parsed = new URL(candidate, 'https://budg.local')
    if (parsed.origin !== 'https://budg.local' || parsed.pathname === '/login') return '/'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/'
  }
}

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const signIn = useAuth((s) => s.signIn)
  const storeError = useAuth((s) => s.error)
  const clearError = useAuth((s) => s.clearError)

  const redirectTo = getSafeRedirectPath((location.state as { from?: unknown } | null)?.from)

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const activeError = error ?? storeError

  const submit = async (emailValue: string, passwordValue: string) => {
    setError(null)
    clearError()
    if (!emailValue.trim() || !passwordValue.trim()) {
      setError('Ingresa email y contraseña.')
      return
    }
    setSubmitting(true)
    const result = await signIn(emailValue, passwordValue)
    setSubmitting(false)
    if (!result.ok) {
      setError(result.error ?? 'No se pudo iniciar sesión.')
      return
    }
    navigate(redirectTo, { replace: true })
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    void submit(email, password)
  }

  const emailInvalid = activeError !== null && !email.trim()
  const passwordInvalid = activeError !== null && !password.trim()
  const showCredentialsError = activeError !== null && !emailInvalid && !passwordInvalid

  return (
    <div className="flex min-h-screen flex-col items-center bg-[var(--bg)] text-[var(--fg)]">
      <div className="flex min-h-screen w-full max-w-[420px] flex-col px-5 pb-7 pt-5">
        {/* Stacked category bars illustration */}
        <div
          aria-hidden="true"
          className="-mx-1 flex max-h-[280px] min-h-[120px] flex-1 items-end gap-[6px] overflow-hidden"
        >
          {LOGIN_BAR_COLUMNS.map((segments, colIndex) => (
            <span key={colIndex} className="flex h-full flex-1 flex-col justify-end gap-[3px]">
              {segments.map((seg, segIndex) => (
                <span
                  key={segIndex}
                  className="budg-anim-rise rounded-[4px]"
                  style={{
                    height: `${Math.min(100, Math.round((seg.h / 280) * 100))}%`,
                    minHeight: '6px',
                    backgroundColor: seg.c,
                    animationDelay: `${colIndex * 35}ms`,
                  }}
                />
              ))}
            </span>
          ))}
        </div>

        <h1 className="mt-8 text-[36px] font-semibold leading-[1.08] tracking-[-0.04em] text-[var(--fg)] sm:text-[38px]">
          Sabe en qué se va tu dinero
        </h1>

        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-2.5">
          <input
            id="email"
            type="email"
            aria-label="Correo"
            autoComplete="email"
            aria-invalid={emailInvalid ? true : undefined}
            aria-describedby={emailInvalid ? 'login-error' : undefined}
            placeholder="Correo"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-[54px] w-full rounded-[18px] border-0 bg-[var(--surf)] px-[18px] text-[16px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
          />
          <input
            id="password"
            type="password"
            aria-label="Contraseña"
            autoComplete="current-password"
            aria-invalid={passwordInvalid ? true : undefined}
            aria-describedby={passwordInvalid ? 'login-error' : undefined}
            placeholder="Contraseña"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="h-[54px] w-full rounded-[18px] border-0 bg-[var(--surf)] px-[18px] text-[16px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
          />

          {activeError && (
            <p id="login-error" role="alert" className="px-1 text-xs text-[var(--neg)]">
              {showCredentialsError ? activeError : 'Ingresa email y contraseña.'}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-1.5 flex h-[54px] w-full items-center justify-center rounded-full bg-[var(--fg)] text-[15px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
          >
            {submitting ? 'Entrando…' : 'Entrar'}
          </button>
        </form>

        <div className="mt-auto flex justify-center pt-6">
          <BudgLogo size={36} />
        </div>
      </div>
    </div>
  )
}
