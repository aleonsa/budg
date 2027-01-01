import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Input, Label } from '@/components/ui'
import { useAccounts, useCategories, useTransactions } from '@/hooks/useQueries'
import { today } from '@/lib/date'
import { useAuth } from '@/stores/auth'
import { resolveDefaultAccountId, usePreferences } from '@/stores/preferences'
import { useTheme, type ThemeChoice } from '@/stores/theme'
import { useToastStore } from '@/stores/toast'
import { buildTransactionsCsv, type ExportRange } from './csv-export'

const FIELD_INPUT_CLASS =
  'h-11 rounded-[14px] border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:ring-[var(--fg)]/20'
const FIELD_SELECT_CLASS =
  'h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:opacity-50'
const FIELD_LABEL_CLASS = 'text-[13px] font-medium text-[var(--mut)]'
const FORM_ALERT_CLASS =
  'rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]'

const THEME_OPTIONS: Array<{
  value: ThemeChoice
  label: string
  previewBg: string
}> = [
  {
    value: 'system',
    label: 'Automático',
    previewBg: 'linear-gradient(105deg, #f4f4f4 50%, #171717 50%)',
  },
  { value: 'light', label: 'Claro', previewBg: '#f4f4f4' },
  { value: 'dark', label: 'Oscuro', previewBg: '#171717' },
]

function downloadCsvFile(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export default function SettingsPage() {
  const [panel, setPanel] = useState<'profile' | 'export' | null>(null)
  const [profileName, setProfileName] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [exportRange, setExportRange] = useState<ExportRange>('all')
  const navigate = useNavigate()

  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const transactionsQ = useTransactions()

  const user = useAuth((s) => s.user)
  const signOut = useAuth((s) => s.signOut)
  const updateProfile = useAuth((s) => s.updateProfile)
  const clearAuthError = useAuth((s) => s.clearError)

  const theme = useTheme((s) => s.theme)
  const setTheme = useTheme((s) => s.setTheme)

  const defaultAccountId = usePreferences((s) => s.defaultAccountId)
  const setDefaultAccountId = usePreferences((s) => s.setDefaultAccountId)
  const showToast = useToastStore((s) => s.show)

  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data])
  const activeAccounts = useMemo(() => accounts.filter((account) => account.isActive), [accounts])
  const resolvedDefaultAccountId = resolveDefaultAccountId(accounts, defaultAccountId)

  const exportLoading = transactionsQ.isLoading || accountsQ.isLoading || categoriesQ.isLoading
  const exportError = transactionsQ.isError || accountsQ.isError || categoriesQ.isError

  const displayName = user?.name?.trim() || 'Tu cuenta'
  const displayEmail = user?.email ?? ''
  const initial = displayName.charAt(0).toUpperCase()

  const openProfilePanel = () => {
    setProfileName(user?.name ?? '')
    setProfileError(null)
    clearAuthError?.()
    setPanel('profile')
  }

  const closeProfilePanel = () => {
    if (savingProfile) return
    setProfileError(null)
    clearAuthError?.()
    setPanel(null)
  }

  const handleProfileSave = async () => {
    const trimmed = profileName.trim()
    if (!trimmed) {
      setProfileError('Ingresa tu nombre.')
      return
    }
    setProfileError(null)
    clearAuthError?.()
    setSavingProfile(true)
    try {
      await updateProfile({ name: trimmed })
      const storeErr = typeof useAuth.getState === 'function' ? useAuth.getState().error : null
      if (storeErr) {
        setProfileError(storeErr)
        clearAuthError?.()
        return
      }
      setPanel(null)
    } catch {
      setProfileError('No se pudo actualizar tu nombre. Intenta de nuevo.')
    } finally {
      setSavingProfile(false)
    }
  }

  const handleSignOut = () => {
    void signOut()
    navigate('/login', { replace: true })
  }

  const handleExportCsv = () => {
    if (exportLoading || exportError) return
    const currentDate = today()
    const { csv, count } = buildTransactionsCsv(
      transactionsQ.data ?? [],
      accounts,
      categoriesQ.data ?? [],
      exportRange,
      currentDate,
    )
    downloadCsvFile(csv, `budg-movimientos-${currentDate}.csv`)
    setPanel(null)
    showToast(
      count === 0
        ? 'Archivo CSV descargado (sin movimientos en el rango)'
        : `Exportaste ${count} ${count === 1 ? 'movimiento' : 'movimientos'}`,
    )
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 pb-8">
      {/* Header */}
      <header className="flex min-h-[44px] items-center gap-1 pt-2">
        <Link
          to="/more"
          aria-label="Volver"
          className="-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none sm:hidden"
        >
          <ChevronLeft className="h-6 w-6" aria-hidden="true" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
          Ajustes
        </h1>
      </header>

      {/* Profile Card (tappable to edit display name) */}
      <button
        type="button"
        aria-label="Editar perfil"
        onClick={openProfilePanel}
        className="flex w-full items-center gap-3 rounded-[20px] bg-[var(--surf)] p-[18px] text-left transition-transform active:scale-[0.99] motion-reduce:transition-none"
      >
        <span
          aria-hidden="true"
          className="grid h-[52px] w-[52px] shrink-0 place-items-center rounded-full bg-[var(--cir)] text-[20px] font-semibold text-[var(--ciri)]"
        >
          {initial}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px] font-semibold text-[var(--fg)]">
            {displayName}
          </span>
          {displayEmail && (
            <span className="block truncate text-[13px] text-[var(--mut)]">{displayEmail}</span>
          )}
        </span>
        <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[var(--mut)]" aria-hidden="true" />
      </button>

      {/* Apariencia */}
      <section className="space-y-2.5">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Apariencia
        </h2>
        <div className="grid grid-cols-3 gap-2">
          {THEME_OPTIONS.map((opt) => {
            const selected = theme === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={selected}
                onClick={() => setTheme(opt.value)}
                className="rounded-[20px] bg-[var(--surf)] px-2 pb-3 pt-2 text-center text-[13px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
                style={{
                  boxShadow: selected ? 'inset 0 0 0 2px var(--fg)' : 'inset 0 0 0 2px transparent',
                }}
              >
                <span
                  aria-hidden="true"
                  className="mb-2 flex h-[84px] items-end justify-center gap-1 rounded-[13px] p-3.5"
                  style={{ background: opt.previewBg }}
                >
                  <span className="h-[40%] w-2 rounded-[3px] bg-[var(--pizv)]" />
                  <span className="h-[90%] w-2 rounded-[3px] bg-[var(--salv)]" />
                  <span className="h-[60%] w-2 rounded-[3px] bg-[var(--ocrv)]" />
                  <span className="h-[75%] w-2 rounded-[3px] bg-[var(--terrv)]" />
                </span>
                {opt.label}
              </button>
            )
          })}
        </div>
      </section>

      {/* Al registrar */}
      <section className="space-y-2.5">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">
          Al registrar
        </h2>
        <div className="rounded-[20px] bg-[var(--surf)] px-[18px] pb-4 pt-3">
          <p className="mb-2.5 text-[13px] text-[var(--mut)]">Cuenta que ya viene elegida</p>
          {accountsQ.isLoading ? (
            <p role="status" className="text-xs text-[var(--mut)]">
              Cargando cuentas…
            </p>
          ) : accountsQ.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="alert" className="text-xs font-medium text-[var(--neg)]">
                No se pudieron cargar las cuentas.
              </p>
              <button
                type="button"
                onClick={() => {
                  void accountsQ.refetch?.()
                }}
                className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
              >
                Reintentar
              </button>
            </div>
          ) : activeAccounts.length === 0 ? (
            <p className="text-xs text-[var(--mut)]">Aún no tienes cuentas activas.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Cuenta predeterminada">
              {activeAccounts.map((account) => {
                const selected = resolvedDefaultAccountId === account.id
                return (
                  <button
                    key={account.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setDefaultAccountId(account.id)}
                    className={`min-h-[44px] max-w-full truncate rounded-full px-4 text-[13px] font-semibold transition-colors ${
                      selected
                        ? 'bg-[var(--fg)] text-[var(--inv)]'
                        : 'bg-[var(--ctrl)] text-[var(--fg)] hover:bg-[var(--line)]/60'
                    }`}
                  >
                    {account.name}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* General */}
      <section className="space-y-2.5">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">General</h2>
        <div className="divide-y divide-[var(--line)]/40 rounded-[20px] bg-[var(--surf)] px-[18px] py-1">
          <div className="flex min-h-[54px] items-center justify-between gap-3">
            <span className="font-medium text-[var(--fg)]">Moneda</span>
            <span className="text-[var(--mut)]">Peso mexicano</span>
          </div>
          <div className="flex min-h-[54px] items-center justify-between gap-3">
            <span className="font-medium text-[var(--fg)]">Idioma</span>
            <span className="text-[var(--mut)]">Español</span>
          </div>
          <div className="flex min-h-[54px] items-center justify-between gap-3">
            <span className="font-medium text-[var(--fg)]">Formato de fecha</span>
            <span className="text-[var(--mut)]">DD/MM/AAAA</span>
          </div>
        </div>
      </section>

      {/* Tus datos */}
      <section className="space-y-2.5">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--fg)]">Tus datos</h2>
        <button
          type="button"
          onClick={() => setPanel('export')}
          className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform hover:bg-[var(--line)]/60 active:scale-[0.98] motion-reduce:transition-none"
        >
          Exportar CSV
        </button>
      </section>

      {/* Cerrar sesión */}
      <div className="pt-2">
        <button
          type="button"
          onClick={handleSignOut}
          className="flex h-12 w-full items-center justify-center rounded-full text-[15px] font-semibold text-[var(--neg)] transition-colors hover:bg-[var(--ros)]/50 active:scale-[0.98] motion-reduce:transition-none"
        >
          Cerrar sesión
        </button>
      </div>

      {/* Edit Profile Modal */}
      <MockActionPanel
        open={panel === 'profile'}
        title="Editar perfil"
        description="Actualiza tu nombre visible."
        submitLabel="Guardar"
        submitting={savingProfile}
        onClose={closeProfilePanel}
        onSubmit={() => {
          void handleProfileSave()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="settings-profile-name" className={FIELD_LABEL_CLASS}>
            Nombre
          </Label>
          <Input
            id="settings-profile-name"
            placeholder="Tu nombre"
            className={FIELD_INPUT_CLASS}
            value={profileName}
            aria-invalid={Boolean(profileError) || undefined}
            aria-describedby={profileError ? 'settings-profile-error' : undefined}
            onChange={(e) => {
              setProfileName(e.target.value)
              if (profileError) setProfileError(null)
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="settings-profile-email" className={FIELD_LABEL_CLASS}>
            Correo
          </Label>
          <Input
            id="settings-profile-email"
            defaultValue={displayEmail}
            type="email"
            className={FIELD_INPUT_CLASS}
            disabled
          />
        </div>
        {profileError && (
          <p id="settings-profile-error" role="alert" className={FORM_ALERT_CLASS}>
            {profileError}
          </p>
        )}
      </MockActionPanel>

      {/* Export CSV Modal */}
      <MockActionPanel
        open={panel === 'export'}
        title="Exportar CSV"
        description="Descarga tus movimientos en formato CSV UTF-8 compatible con hojas de cálculo."
        submitLabel="Descargar CSV"
        onClose={() => setPanel(null)}
        onSubmit={exportLoading || exportError ? undefined : handleExportCsv}
      >
        <div className="space-y-1.5">
          <Label htmlFor="export-range" className={FIELD_LABEL_CLASS}>
            Rango
          </Label>
          <select
            id="export-range"
            value={exportRange}
            disabled={exportLoading || exportError}
            onChange={(e) => setExportRange(e.target.value as ExportRange)}
            className={FIELD_SELECT_CLASS}
          >
            <option value="month">Mes actual</option>
            <option value="3m">Últimos 3 meses</option>
            <option value="all">Todo el historial</option>
          </select>
        </div>
        {exportLoading && (
          <p role="status" className="text-xs text-[var(--mut)]">
            Cargando movimientos, cuentas y categorías…
          </p>
        )}
        {exportError && (
          <div className="space-y-2">
            <p role="alert" className={FORM_ALERT_CLASS}>
              No se pudieron cargar tus datos para exportar. Intenta de nuevo.
            </p>
            <button
              type="button"
              onClick={() => {
                if (transactionsQ.isError) void transactionsQ.refetch?.()
                if (accountsQ.isError) void accountsQ.refetch?.()
                if (categoriesQ.isError) void categoriesQ.refetch?.()
              }}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--ctrl)] px-4 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--line)]/60"
            >
              Reintentar
            </button>
          </div>
        )}
      </MockActionPanel>
    </div>
  )
}
