import { useState } from 'react'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label } from '@/components/ui'
import {
  ACCOUNT_CARD_SWATCHES,
  accountCardBackground,
  defaultAccountColor,
  isAccountSavingsLike,
} from '@/lib/colors'
import { formatMoneyWhole, toCents } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { Account, AccountColor, AccountType } from '@/types'

export type AccountFormKind = 'debit' | 'credit' | 'savings'

export type YieldFormConfig =
  | 'none'
  | 'invalid'
  | { flatBps: number | null; tiers: null }
  | { flatBps: null; tiers: Array<{ upToCents: number | null; annualYieldBps: number }> }

function parseYieldTiers(rows: Array<{ rate: string; cap: string }>): YieldFormConfig {
  const norm = (value: string) => value.trim().replace(',', '.')
  const rates = rows.map((row) => norm(row.rate))
  if (rates.every((rate) => rate === '')) return 'none'
  const parsedRates = rates.map((rate) => Number(rate))
  if (
    parsedRates.some(
      (rate, i) => rates[i] !== '' && (!Number.isFinite(rate) || rate < 0 || rate > 100),
    )
  ) {
    return 'invalid'
  }
  if (rows.length === 1) {
    return { flatBps: Math.round(parsedRates[0] * 100), tiers: null }
  }
  if (parsedRates.some((rate, i) => rates[i] === '' || !Number.isFinite(rate))) return 'invalid'
  const caps = rows.slice(0, -1).map((row) => norm(row.cap))
  if (caps.some((cap) => cap === '')) return 'invalid'
  const parsedCaps = caps.map((cap) => Number(cap))
  if (
    parsedCaps.some(
      (cap, i) => !Number.isFinite(cap) || cap <= 0 || (i > 0 && cap <= parsedCaps[i - 1]),
    )
  ) {
    return 'invalid'
  }
  if (norm(rows[rows.length - 1].cap) !== '') return 'invalid'
  return {
    flatBps: null,
    tiers: rows.map((_, i) => ({
      upToCents: i === rows.length - 1 ? null : Math.round(parsedCaps[i] * 100),
      annualYieldBps: Math.round(parsedRates[i] * 100),
    })),
  }
}

function centsToInput(cents: number | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2)
}

function computeDefaultDueDay(cutDay: number): number {
  const raw = ((cutDay + 20 - 1) % 30) + 1
  return Math.min(28, Math.max(1, raw))
}

function CardWatermark() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute -bottom-[70px] -right-[34px]"
      width="250"
      height="250"
      viewBox="0 0 32 32"
    >
      <path
        fill="#fff"
        fillOpacity=".08"
        fillRule="evenodd"
        d="M8 6h4v7.1A7 7 0 1 1 10 18V6H8Zm9 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"
        clipRule="evenodd"
      />
    </svg>
  )
}

export interface AccountFormModalProps {
  open: boolean
  editingAccount: Account | null
  submitting: boolean
  error: unknown
  onClose: () => void
  onCreate: (input: Omit<Account, 'id' | 'isActive'>) => void
  onUpdate: (id: string, patch: Partial<Account>) => void
}

export function AccountFormModal(props: AccountFormModalProps) {
  if (!props.open) return null
  return <AccountFormBody key={props.editingAccount?.id ?? 'new'} {...props} />
}

function AccountFormBody({
  editingAccount,
  submitting,
  error,
  onClose,
  onCreate,
  onUpdate,
}: AccountFormModalProps) {
  const initialKind: AccountFormKind = editingAccount
    ? editingAccount.type === 'credit'
      ? 'credit'
      : isAccountSavingsLike(editingAccount)
        ? 'savings'
        : 'debit'
    : 'debit'

  const initialColor: AccountColor = editingAccount
    ? (editingAccount.color ?? defaultAccountColor(editingAccount))
    : 'black'

  const [kind, setKind] = useState<AccountFormKind>(initialKind)
  const [color, setColor] = useState<AccountColor>(initialColor)
  const [colorTouched, setColorTouched] = useState(Boolean(editingAccount?.color))
  const [name, setName] = useState(editingAccount?.name ?? '')
  const [balance, setBalance] = useState(
    editingAccount
      ? centsToInput(
          editingAccount.type === 'credit' ? editingAccount.creditLimit : editingAccount.balance,
        )
      : '',
  )
  const [debt, setDebt] = useState(
    editingAccount && editingAccount.type === 'credit'
      ? centsToInput((editingAccount.creditLimit ?? 0) - (editingAccount.availableCredit ?? 0))
      : '',
  )
  const [institution, setInstitution] = useState(editingAccount?.institution ?? '')
  const [last4, setLast4] = useState(editingAccount?.last4 ?? '')
  const [cutDay, setCutDay] = useState(
    editingAccount?.statementCutDay ? String(editingAccount.statementCutDay) : '',
  )
  const [dueDay, setDueDay] = useState(
    editingAccount?.paymentDueDay ? String(editingAccount.paymentDueDay) : '',
  )
  const [dueTouched, setDueTouched] = useState(Boolean(editingAccount?.paymentDueDay))
  const [yieldTiers, setYieldTiers] = useState<Array<{ rate: string; cap: string }>>(() => {
    if (editingAccount?.annualYieldTiers && editingAccount.annualYieldTiers.length > 0) {
      return editingAccount.annualYieldTiers.map((tier) => ({
        rate: String(tier.annualYieldBps / 100),
        cap: tier.upToCents === null ? '' : String(tier.upToCents / 100),
      }))
    }
    return [
      {
        rate:
          editingAccount?.annualYieldBps != null ? String(editingAccount.annualYieldBps / 100) : '',
        cap: '',
      },
    ]
  })
  const [showTiers, setShowTiers] = useState(
    Boolean(editingAccount?.annualYieldTiers && editingAccount.annualYieldTiers.length > 1),
  )
  const [showNameError, setShowNameError] = useState(false)
  const [last4Error, setLast4Error] = useState(false)
  const [yieldError, setYieldError] = useState(false)

  const apiType: AccountType = kind === 'credit' ? 'credit' : 'debit'
  const isCredit = kind === 'credit'
  const isSavings = kind === 'savings'

  const handleKindChange = (nextKind: AccountFormKind) => {
    if (editingAccount) {
      // Backend forbids changing debit <-> credit; allow debit <-> savings since both are debit.
      if (editingAccount.type === 'credit' && nextKind !== 'credit') return
      if (editingAccount.type === 'debit' && nextKind === 'credit') return
    }
    setKind(nextKind)
    if (!colorTouched) {
      setColor(nextKind === 'credit' ? 'navy' : nextKind === 'savings' ? 'forest' : 'black')
    }
    if (nextKind === 'credit' && !editingAccount && cutDay.trim() === '') {
      setCutDay('12')
      if (!dueTouched && dueDay.trim() === '') {
        setDueDay(String(computeDefaultDueDay(12)))
      }
    }
    if (nextKind === 'savings' && yieldTiers.length === 1 && yieldTiers[0].rate.trim() === '') {
      setYieldTiers([{ rate: '9', cap: '' }])
    }
    // Preserve yieldTiers in state when toggling away from Ahorro so switching back does not lose them.
  }

  const handleCutSliderChange = (value: number) => {
    setCutDay(String(value))
    if (!dueTouched) {
      setDueDay(String(computeDefaultDueDay(value)))
    }
  }

  const previewCents = toCents(balance || '0')
  const flatRateNumber = Number(yieldTiers[0]?.rate.replace(',', '.') || '0')
  const estimatedMonthlyGain =
    Number.isFinite(flatRateNumber) && flatRateNumber > 0
      ? Math.round((previewCents * flatRateNumber) / 1200)
      : 0

  const parsedCutForDisplay = Number(cutDay)
  const hasDefinedCut =
    cutDay.trim() !== '' &&
    Number.isInteger(parsedCutForDisplay) &&
    parsedCutForDisplay >= 1 &&
    parsedCutForDisplay <= 28
  const cutSliderValue = hasDefinedCut ? parsedCutForDisplay : 12

  const parsedDueForDisplay = Number(dueDay)
  const hasDefinedDue =
    dueDay.trim() !== '' &&
    Number.isInteger(parsedDueForDisplay) &&
    parsedDueForDisplay >= 1 &&
    parsedDueForDisplay <= 28
  const displayDueDay = hasDefinedDue ? parsedDueForDisplay : null

  const handleSubmit = () => {
    if (!name.trim()) {
      setShowNameError(true)
      return
    }
    setShowNameError(false)

    const trimmedLast4 = last4.trim()
    if (trimmedLast4 !== '' && !/^[0-9]{4}$/.test(trimmedLast4)) {
      setLast4Error(true)
      return
    }
    setLast4Error(false)

    const amountCents = toCents(balance)
    const debtCents = isCredit ? toCents(debt || '0') : 0
    const availableCredit = amountCents - debtCents

    const parsedCut = Number(cutDay)
    const parsedDue = Number(dueDay)
    const creditSchedule = {
      ...(Number.isInteger(parsedCut) && parsedCut >= 1 && parsedCut <= 28
        ? { statementCutDay: parsedCut }
        : {}),
      ...(Number.isInteger(parsedDue) && parsedDue >= 1 && parsedDue <= 28
        ? { paymentDueDay: parsedDue }
        : {}),
    }

    let yieldConfig: YieldFormConfig = isSavings ? parseYieldTiers(yieldTiers) : 'none'
    if (yieldConfig === 'invalid') {
      setYieldError(true)
      return
    }
    setYieldError(false)
    if (!isSavings) yieldConfig = 'none'
    const annualYieldBps = yieldConfig === 'none' ? null : yieldConfig.flatBps
    const annualYieldTiers = yieldConfig === 'none' ? null : yieldConfig.tiers

    const trimmedInstitution = institution.trim()

    if (editingAccount) {
      onUpdate(editingAccount.id, {
        name: name.trim(),
        institution: trimmedInstitution,
        last4: trimmedLast4,
        ...(colorTouched ? { color } : {}),
        ...(!editingAccount.balanceTrackingEnabled
          ? isCredit
            ? { creditLimit: amountCents, availableCredit }
            : { balance: amountCents }
          : isCredit
            ? { creditLimit: amountCents }
            : {}),
        ...(isCredit && parsedCut !== editingAccount.statementCutDay
          ? { statementCutDay: creditSchedule.statementCutDay }
          : {}),
        ...(isCredit && parsedDue !== editingAccount.paymentDueDay
          ? { paymentDueDay: creditSchedule.paymentDueDay }
          : {}),
        ...(!isCredit ? { annualYieldBps, annualYieldTiers } : {}),
      })
      return
    }

    onCreate({
      name: name.trim(),
      type: apiType,
      institution: trimmedInstitution,
      last4: trimmedLast4,
      color,
      currency: 'MXN',
      ...(isCredit
        ? { creditLimit: amountCents, availableCredit, ...creditSchedule }
        : {
            balance: amountCents,
            ...(annualYieldBps !== null ? { annualYieldBps } : {}),
            ...(annualYieldTiers !== null ? { annualYieldTiers } : {}),
          }),
    })
  }

  const previewBg = accountCardBackground({
    type: apiType,
    color,
    name: name || 'Tu cuenta',
  })

  const kindOptions: Array<{ id: AccountFormKind; label: string; disabled: boolean }> = [
    { id: 'debit', label: 'Débito', disabled: editingAccount?.type === 'credit' },
    { id: 'credit', label: 'Crédito', disabled: editingAccount?.type === 'debit' },
    { id: 'savings', label: 'Ahorro', disabled: editingAccount?.type === 'credit' },
  ]

  return (
    <MockActionPanel
      open
      title={editingAccount ? 'Editar cuenta' : 'Nueva cuenta'}
      description={
        editingAccount
          ? 'Actualiza los datos de esta cuenta. El tipo entre débito y crédito no se puede cambiar.'
          : 'Configura tu tarjeta o cuenta de débito, crédito o ahorro.'
      }
      submitLabel={editingAccount ? 'Guardar cambios' : 'Agregar cuenta'}
      submitting={submitting}
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {/* Live card preview */}
      <div
        className="relative h-[168px] overflow-hidden rounded-[22px] text-white transition-colors duration-300 motion-reduce:transition-none"
        style={{ background: previewBg }}
      >
        <CardWatermark />
        <span className="absolute left-5 right-5 top-4 truncate text-[17px] font-semibold">
          {name.trim() || 'Tu cuenta'}
        </span>
        {last4.trim() && (
          <span className="absolute bottom-14 left-5 text-[12px] text-white/80 tabular-nums">
            Termina en {last4.trim()}
          </span>
        )}
        <span className="absolute bottom-4 left-5 text-[32px] font-semibold leading-none tracking-[-0.04em] tabular-nums">
          {formatMoneyWhole(previewCents)}
        </span>
      </div>

      {/* 5 color swatches */}
      <div
        className="flex items-center justify-center gap-1.5"
        role="group"
        aria-label="Color de la tarjeta"
      >
        {ACCOUNT_CARD_SWATCHES.map((swatch) => {
          const active = color === swatch.id
          return (
            <button
              key={swatch.id}
              type="button"
              aria-label={swatch.label}
              aria-pressed={active}
              onClick={() => {
                setColor(swatch.id)
                setColorTouched(true)
              }}
              className="flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)]"
            >
              <span
                className="block h-[26px] w-[26px] rounded-full border border-black/15 transition-shadow dark:border-white/25"
                style={{
                  background: swatch.bg,
                  boxShadow: active ? '0 0 0 3px var(--surf), 0 0 0 5px var(--fg)' : 'none',
                }}
              />
            </button>
          )
        })}
      </div>

      {/* 3-way kind selector: Débito | Crédito | Ahorro */}
      <div
        role="group"
        aria-label="Tipo de cuenta"
        className="grid h-12 grid-cols-3 rounded-full bg-[var(--seg)] p-1"
      >
        {kindOptions.map((opt) => {
          const active = kind === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              disabled={opt.disabled}
              onClick={() => handleKindChange(opt.id)}
              className={cn(
                'rounded-full text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] disabled:opacity-40',
                active
                  ? 'bg-[var(--thumb)] text-[var(--fg)] shadow-xs'
                  : 'text-[var(--mut)] hover:text-[var(--fg)]',
              )}
            >
              {opt.label}
            </button>
          )
        })}
      </div>

      {/* Primary fields: Name + Balance/Limit */}
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="account-name">Nombre</Label>
          <Input
            id="account-name"
            placeholder={isCredit ? 'Ej. Tarjeta de viajes' : 'Ej. Nómina BBVA'}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (showNameError) setShowNameError(false)
            }}
            aria-invalid={showNameError || Boolean(error) || undefined}
            aria-describedby={
              showNameError ? 'account-name-error' : error ? 'account-form-error' : undefined
            }
          />
          {showNameError && (
            <p id="account-name-error" role="alert" className="text-xs text-[var(--neg)]">
              El nombre es obligatorio.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="account-balance">
              {isCredit ? 'Límite de crédito' : 'Saldo de hoy'}
            </Label>
            <Input
              id="account-balance"
              placeholder="0.00"
              inputMode="decimal"
              value={balance}
              onChange={(e) => setBalance(e.target.value)}
              disabled={Boolean(editingAccount?.balanceTrackingEnabled && !isCredit)}
            />
          </div>

          {isCredit && (
            <div className="space-y-1">
              <Label htmlFor="account-debt">Deuda actual</Label>
              <Input
                id="account-debt"
                placeholder="0.00"
                inputMode="decimal"
                value={debt}
                onChange={(e) => setDebt(e.target.value)}
                disabled={Boolean(editingAccount?.balanceTrackingEnabled)}
              />
            </div>
          )}
        </div>

        {/* Credit cut-day slider card */}
        {isCredit && (
          <div className="space-y-2 rounded-[20px] bg-[var(--bg)] p-4">
            {editingAccount?.balanceTrackingEnabled && (
              <p className="text-[12px] text-[var(--mut)]">
                La deuda se corrige desde el detalle de la tarjeta. Cambiar el límite conserva la
                deuda actual.
              </p>
            )}
            <div className="flex items-baseline justify-between">
              <span className="text-[14px] font-semibold text-[var(--fg)]">
                {hasDefinedCut ? `Corta el día ${cutSliderValue}` : 'Día de corte sin definir'}
              </span>
              <span className="text-[13px] text-[var(--mut)]">
                {displayDueDay !== null ? `pagas el ${displayDueDay}` : 'sin definir'}
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={28}
              value={cutSliderValue}
              onChange={(e) => handleCutSliderChange(Number(e.target.value))}
              aria-label="Día de corte"
              className="h-11 w-full cursor-pointer accent-[var(--fg)]"
            />
            <p className="text-[12px] text-[var(--mut)]">
              {dueTouched
                ? 'Fecha límite personalizada. Puedes ajustarla cuando quieras.'
                : 'Sugerimos 20 días después del corte (máximo día 28). Puedes ajustarlo abajo si tu banco usa otra fecha.'}
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="space-y-1">
                <Label htmlFor="account-cut-day">Día de corte (1–28)</Label>
                <Input
                  id="account-cut-day"
                  type="number"
                  min="1"
                  max="28"
                  value={cutDay}
                  onChange={(e) => setCutDay(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="account-due-day">Día límite de pago</Label>
                <Input
                  id="account-due-day"
                  type="number"
                  min="1"
                  max="28"
                  value={dueDay}
                  onChange={(e) => {
                    setDueDay(e.target.value)
                    setDueTouched(true)
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Savings yield slider + optional tiers */}
        {isSavings && (
          <div className="space-y-3 rounded-[20px] bg-[var(--bg)] p-4">
            {!showTiers && (
              <>
                <div className="flex items-baseline justify-between">
                  <span className="text-[14px] font-semibold text-[var(--fg)]">
                    Rinde {yieldTiers[0]?.rate || '0'}% al año
                  </span>
                  <span className="text-[13px] font-semibold tabular-nums text-[var(--pos)]">
                    {formatMoneyWhole(estimatedMonthlyGain)} al mes
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={15}
                  step={0.5}
                  value={Math.min(
                    15,
                    Math.max(0, Number.isFinite(flatRateNumber) ? flatRateNumber : 0),
                  )}
                  onChange={(e) => setYieldTiers([{ rate: e.target.value, cap: '' }])}
                  aria-label="Rendimiento anual"
                  className="h-11 w-full cursor-pointer accent-[var(--fg)]"
                />
              </>
            )}

            <div className="space-y-2">
              {yieldTiers.map((row, index) => {
                const isLast = index === yieldTiers.length - 1
                const single = yieldTiers.length === 1
                return (
                  <div key={index} className="flex items-center gap-1.5">
                    <Input
                      aria-label={`Tasa anual tramo ${index + 1} (%)`}
                      placeholder={single ? 'Ej. 12.5' : 'Ej. 15'}
                      inputMode="decimal"
                      value={row.rate}
                      onChange={(event) =>
                        setYieldTiers((rows) =>
                          rows.map((r, i) =>
                            i === index ? { ...r, rate: event.target.value } : r,
                          ),
                        )
                      }
                    />
                    {(!single || showTiers) && (
                      <Input
                        aria-label={`Límite tramo ${index + 1} (pesos)`}
                        placeholder={single ? 'Sin límite' : isLast ? 'Sin límite' : 'Hasta $…'}
                        inputMode="decimal"
                        disabled={single || isLast}
                        value={row.cap}
                        onChange={(event) =>
                          setYieldTiers((rows) =>
                            rows.map((r, i) =>
                              i === index ? { ...r, cap: event.target.value } : r,
                            ),
                          )
                        }
                      />
                    )}
                    {yieldTiers.length > 1 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-11 w-11 shrink-0 px-0"
                        aria-label={`Quitar tramo ${index + 1}`}
                        onClick={() =>
                          setYieldTiers((rows) => {
                            const next = rows.filter((_, i) => i !== index)
                            if (next.length === 1) setShowTiers(false)
                            return next.map((tier, i) =>
                              i === next.length - 1 ? { ...tier, cap: '' } : tier,
                            )
                          })
                        }
                      >
                        ×
                      </Button>
                    )}
                  </div>
                )
              })}

              <Button
                variant="ghost"
                size="sm"
                className="min-h-[44px] px-2 text-xs text-[var(--mut)]"
                disabled={yieldTiers.length >= 8}
                onClick={() => {
                  setShowTiers(true)
                  setYieldTiers((rows) => [...rows, { rate: '', cap: '' }])
                }}
              >
                + Agregar tramo (tasa con límite)
              </Button>
              <p className="text-[11px] text-[var(--mut)]">
                Usa la tasa neta si tu banco retiene ISR. Cada tramo aplica entre el límite anterior
                y el suyo; el último tramo va sin límite.
              </p>
              {yieldError && (
                <p role="alert" className="text-xs text-[var(--neg)]">
                  Revisa los tramos: tasas entre 0 y 100, límites en pesos crecientes y el último
                  tramo sin límite.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Optional bank metadata (institution + last4) */}
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="account-institution">Institución (opcional)</Label>
            <Input
              id="account-institution"
              placeholder="Ej. BBVA, Nu"
              value={institution}
              onChange={(e) => setInstitution(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="account-last4">Últimos 4 (opcional)</Label>
            <Input
              id="account-last4"
              placeholder="1234"
              inputMode="numeric"
              maxLength={4}
              value={last4}
              onChange={(e) => {
                setLast4(e.target.value)
                if (last4Error) setLast4Error(false)
              }}
              aria-invalid={last4Error || undefined}
            />
          </div>
        </div>
        {last4Error && (
          <p role="alert" className="text-xs text-[var(--neg)]">
            Ingresa exactamente 4 dígitos o déjalo vacío.
          </p>
        )}
      </div>

      {error != null && (
        <p id="account-form-error" role="alert" className="text-xs text-[var(--neg)]">
          {editingAccount
            ? 'No se pudo actualizar la cuenta. Intenta de nuevo.'
            : 'No se pudo crear la cuenta. Intenta de nuevo.'}
        </p>
      )}
    </MockActionPanel>
  )
}
