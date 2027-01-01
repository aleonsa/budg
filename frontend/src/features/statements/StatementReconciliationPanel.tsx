import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, TriangleAlert } from 'lucide-react'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Badge, Button, Label } from '@/components/ui'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/date'
import { formatMoney } from '@/lib/format'
import { parseCaptureText } from '@/lib/local-parser'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import type { Account, Category, StatementMovement, StatementReconciliation } from '@/types'

const WARNING_MESSAGES: Record<string, string> = {
  charges_total_mismatch:
    'La suma de cargos leídos no cuadra con el total del PDF. Revisa la lista antes de registrar.',
  credits_total_mismatch:
    'La suma de abonos leídos no cuadra con el total del PDF. Revisa la lista antes de registrar.',
  missing_totals: 'El PDF no trae totales de cargos y abonos para validar la lectura.',
}

const INCOME_MODE = 'income'
const selectClass =
  'h-11 w-full rounded-xl border border-input bg-[var(--surf)] px-3 text-[13px] text-[var(--fg)] disabled:opacity-50'

interface Selection {
  include: boolean
  categoryId: string
  /** For credits: a debit account id (payment transfer) or INCOME_MODE (refund). */
  creditMode: string
}

interface StatementReconciliationPanelProps {
  open: boolean
  onClose: () => void
  account: Account
  debitAccounts: Account[]
  categories: Category[]
}

function looksLikePayment(description: string): boolean {
  return /ABONO|PAGO|GRACIAS/i.test(description)
}

function suggestCategoryId(description: string, categories: Category[]): string {
  if (categories.length === 0) return ''
  const parsed = parseCaptureText(description, {
    accounts: [],
    categories,
    kind: 'expense',
  })
  return parsed.categoryId ?? ''
}

/**
 * Builds selections for the missing movements, keeping any choice the user
 * already made for a line that is still missing after a re-run. Payments are
 * unchecked by default: the user must pick the real source account, because a
 * payment recorded on the debit side as an expense would otherwise double up.
 */
function mergeSelections(
  result: StatementReconciliation,
  debitAccounts: Account[],
  categories: Category[],
  previous: Record<number, Selection>,
): Record<number, Selection> {
  const selections: Record<number, Selection> = {}
  for (const movement of result.movements) {
    if (movement.status !== 'missing') continue
    if (previous[movement.line]) {
      selections[movement.line] = previous[movement.line]
      continue
    }
    const isPayment = movement.direction === 'credit' && looksLikePayment(movement.description)
    const suggestedCategory =
      movement.direction === 'charge' ? suggestCategoryId(movement.description, categories) : ''
    selections[movement.line] = {
      include: !isPayment,
      categoryId: suggestedCategory,
      creditMode: isPayment && debitAccounts[0] ? debitAccounts[0].id : INCOME_MODE,
    }
  }
  return selections
}

/**
 * Idempotency key for one statement line. The session nonce scopes retries to
 * a single upload: retrying within it never duplicates, while a later upload
 * (where the matcher already hides movements that exist) gets fresh keys.
 */
function idempotencyKeyFor(
  session: string,
  periodEnd: string,
  movement: StatementMovement,
): string {
  return `stmt-${session}-${periodEnd}-${movement.line}-${movement.amount}`
}

function formatDayMonth(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('es-MX', {
    day: 'numeric',
    month: 'short',
  })
}

function cardMismatchWarningText(account: Account, pdfLast4: string): string {
  const savedLast4 = account.last4.trim()
  if (!savedLast4) {
    return pdfLast4
      ? `Esta cuenta no tiene últimos 4 dígitos guardados (el PDF termina en ${pdfLast4}). Confirma que corresponde a esta tarjeta.`
      : 'Esta cuenta no tiene últimos 4 dígitos guardados. Confirma que el PDF corresponde a esta tarjeta.'
  }
  return pdfLast4
    ? `La terminación de la tarjeta del PDF (••${pdfLast4}) no coincide con esta cuenta (••${savedLast4}).`
    : `La terminación de la tarjeta del PDF no coincide con esta cuenta (••${savedLast4}).`
}

function cardMismatchConfirmLabel(account: Account, pdfLast4: string): string {
  const savedLast4 = account.last4.trim()
  if (!savedLast4) {
    return pdfLast4
      ? `Confirmo que este estado de cuenta (••${pdfLast4}) es de ${account.name}.`
      : `Confirmo que este estado de cuenta es de ${account.name}.`
  }
  return `Confirmo que este estado de cuenta es de ${account.name} (••${savedLast4}).`
}

export function StatementReconciliationPanel({
  open,
  onClose,
  account,
  debitAccounts,
  categories,
}: StatementReconciliationPanelProps) {
  const queryClient = useQueryClient()
  const [file, setFile] = useState<File | null>(null)
  const [session, setSession] = useState('')
  const [result, setResult] = useState<StatementReconciliation | null>(null)
  const [selections, setSelections] = useState<Record<number, Selection>>({})
  const [cardConfirmed, setCardConfirmed] = useState(false)
  const [notice, setNotice] = useState('')
  const [failedLines, setFailedLines] = useState<number[]>([])

  const analyze = useMutation({
    mutationFn: (pdf: File) => api.reconcileStatement(account.id, pdf),
    onSuccess: (next) => {
      setResult(next)
      setSelections((previous) => mergeSelections(next, debitAccounts, categories, previous))
    },
  })

  const cardMismatch = result?.statement.warnings.includes('card_last4_mismatch') ?? false
  const blockedByCard = cardMismatch && !cardConfirmed

  const missing = (result?.movements ?? []).filter((movement) => movement.status === 'missing')
  const selected = missing.filter((movement) => selections[movement.line]?.include)

  const apply = useMutation({
    mutationFn: async () => {
      if (!result) return { created: 0, failed: [] as number[] }
      let created = 0
      const failed: number[] = []
      for (const movement of selected) {
        const selection = selections[movement.line]
        const key = idempotencyKeyFor(session, result.statement.periodEnd, movement)
        const base = {
          amount: movement.amount,
          date: movement.operationDate,
          description: movement.description,
        }
        try {
          if (movement.direction === 'charge') {
            await api.createTransaction(
              {
                ...base,
                accountId: account.id,
                type: 'expense',
                categoryId: selection.categoryId || null,
              },
              { idempotencyKey: key },
            )
          } else if (selection.creditMode === INCOME_MODE) {
            await api.createTransaction(
              {
                ...base,
                accountId: account.id,
                type: 'income',
                categoryId: selection.categoryId || null,
              },
              { idempotencyKey: key },
            )
          } else {
            await api.createTransaction(
              {
                ...base,
                accountId: selection.creditMode,
                transferToAccountId: account.id,
                type: 'transfer',
                categoryId: null,
              },
              { idempotencyKey: key },
            )
          }
          created++
        } catch {
          failed.push(movement.line)
        }
      }
      return { created, failed }
    },
    onSuccess: ({ created, failed }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
      setFailedLines(failed)
      setNotice(
        failed.length > 0
          ? `${created} registrado(s), ${failed.length} con error. Reintentar no duplica los ya creados.`
          : `${created} movimiento(s) registrados.`,
      )
      if (file) analyze.mutate(file)
    },
  })

  const saveStatement = useMutation({
    mutationFn: () => {
      if (!result) throw new Error('missing statement')
      const { statement } = result
      return api.confirmCreditCardStatement(account.id, {
        cycleStartDate: statement.periodStart,
        cycleEndDate: statement.periodEnd,
        paymentDueDate: statement.paymentDueDate,
        statementBalance: statement.paymentToAvoidInterest,
        minimumPayment: statement.minimumPayment ?? undefined,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.creditCardStatements(account.id) })
      setNotice('Corte guardado en budg.')
    },
  })

  const reset = () => {
    analyze.reset()
    apply.reset()
    saveStatement.reset()
    setFile(null)
    setSession('')
    setResult(null)
    setSelections({})
    setCardConfirmed(false)
    setFailedLines([])
    setNotice('')
  }

  const close = () => {
    reset()
    onClose()
  }

  const updateSelection = (line: number, patch: Partial<Selection>) =>
    setSelections((current) => ({ ...current, [line]: { ...current[line], ...patch } }))

  const expenseCategories = categories.filter((category) => category.kind === 'expense')
  const incomeCategories = categories.filter((category) => category.kind === 'income')
  const categoryNameById = new Map(categories.map((category) => [category.id, category.name]))
  const money = (amount: number) => formatMoney(amount, account.currency)

  const installments = (result?.movements ?? []).filter(
    (movement) => movement.status === 'installment_unmatched',
  )

  const totalWarnings = (result?.statement.warnings ?? []).filter(
    (w) =>
      w === 'charges_total_mismatch' || w === 'credits_total_mismatch' || w === 'missing_totals',
  )
  const onlyInBudgInPeriod = result
    ? result.onlyInBudg.filter((tx) => tx.date <= result.statement.periodEnd)
    : []
  const hasUnresolvedOutsideMissing =
    installments.length > 0 || onlyInBudgInPeriod.length > 0 || totalWarnings.length > 0

  const unselectedMissingNetCents = missing
    .filter((movement) => !selections[movement.line]?.include)
    .reduce(
      (sum, movement) =>
        sum + (movement.direction === 'charge' ? movement.amount : -movement.amount),
      0,
    )
  const unmatchedInstallmentsCents = installments.reduce(
    (sum, movement) => sum + movement.amount,
    0,
  )
  const onlyInBudgInPeriodCents = onlyInBudgInPeriod.reduce(
    (sum, tx) => sum + (tx.type === 'expense' ? tx.amount : tx.type === 'income' ? -tx.amount : 0),
    0,
  )
  const onlyInBudgTransfersCents = onlyInBudgInPeriod
    .filter((tx) => tx.type === 'transfer')
    .reduce((sum, tx) => sum + tx.amount, 0)
  const netDiscrepancyCents =
    unselectedMissingNetCents + unmatchedInstallmentsCents - onlyInBudgInPeriodCents
  const diffDisplayCents =
    Math.abs(netDiscrepancyCents) > 0 ? Math.abs(netDiscrepancyCents) : onlyInBudgTransfersCents

  const trulyBalanced =
    missing.length === 0 && !hasUnresolvedOutsideMissing && diffDisplayCents === 0
  const willBalanceOnRegister =
    missing.length > 0 &&
    selected.length === missing.length &&
    !hasUnresolvedOutsideMissing &&
    diffDisplayCents === 0

  const diffMessage = trulyBalanced
    ? 'Todo cuadra'
    : willBalanceOnRegister
      ? 'Cuadrará al registrar'
      : hasUnresolvedOutsideMissing
        ? 'Revisa mensualidades, sobrantes del periodo o totales del PDF'
        : 'Marca lo que falta para llegar a cero'

  const totalMovementsCount = result
    ? result.summary.matched +
      result.summary.installmentsMatched +
      result.summary.missing +
      result.summary.installmentsUnmatched
    : 0
  const matchedWithSelected = result
    ? result.summary.matched + result.summary.installmentsMatched + selected.length
    : 0
  const matchPercent =
    totalMovementsCount > 0
      ? Math.min(100, Math.round((matchedWithSelected / totalMovementsCount) * 100))
      : 100

  return (
    <MockActionPanel
      open={open}
      title="Comparar con el banco"
      description={
        result
          ? `Estado de cuenta del ${formatDate(result.statement.periodEnd)}. El PDF se lee en budg y no se guarda.`
          : 'Sube el PDF de tu tarjeta. El PDF se lee en budg y no se guarda.'
      }
      submitLabel={`Registrar ${selected.length} movimiento(s)`}
      submitting={apply.isPending || analyze.isPending}
      onClose={close}
      onSubmit={result && selected.length > 0 && !blockedByCard ? () => apply.mutate() : undefined}
    >
      {!result ? (
        <div className="space-y-2 rounded-[20px] bg-[var(--bg)] p-4">
          <Label htmlFor="statement-pdf">Estado de cuenta (PDF)</Label>
          <input
            id="statement-pdf"
            type="file"
            accept="application/pdf"
            disabled={analyze.isPending}
            onChange={(event) => {
              const picked = event.target.files?.[0]
              event.target.value = ''
              if (!picked) return
              setFile(picked)
              setSession(crypto.randomUUID())
              setNotice('')
              analyze.mutate(picked)
            }}
            className="block min-h-[44px] w-full text-xs text-[var(--fg)] file:mr-3 file:min-h-[44px] file:rounded-full file:border-0 file:bg-[var(--fg)] file:px-4 file:text-xs file:font-semibold file:text-[var(--inv)]"
          />
          <p className="text-[12px] text-[var(--mut)]">
            Soportado: tarjetas de crédito Banamex (Joy, Oro, Platinum).
          </p>
          {analyze.isPending && <p className="text-xs text-[var(--mut)]">Leyendo PDF…</p>}
          {analyze.error && (
            <p role="alert" className="text-xs text-[var(--neg)]">
              {analyze.error.message}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Difference hero card */}
          <div className="rounded-[20px] bg-[var(--bg)] p-4 text-center">
            <p className="text-[13px] text-[var(--mut)]">Diferencia con el banco</p>
            <p
              className={cn(
                'mt-0.5 text-[38px] font-semibold leading-[1.12] tracking-[-0.04em] tabular-nums transition-colors',
                trulyBalanced ? 'text-[var(--pos)]' : 'text-[var(--fg)]',
              )}
            >
              {money(diffDisplayCents)}
            </p>
            <p className="mt-0.5 text-[13px] font-medium text-[var(--fg)]">{diffMessage}</p>
            <div className="mt-3.5 h-2.5 overflow-hidden rounded-full bg-[var(--track)]">
              <div
                className="h-full rounded-full bg-[var(--salv)] transition-[width] duration-300 motion-reduce:transition-none"
                style={{ width: `${matchPercent}%` }}
              />
            </div>
            <p className="mt-2 text-[12px] text-[var(--mut)]">
              {matchedWithSelected} de {totalMovementsCount} movimientos cuadran
            </p>
          </div>

          {/* Statement metadata summary */}
          <div className="rounded-2xl bg-[var(--bg)] px-3.5 py-2.5 text-[12px] text-[var(--mut)]">
            <p className="font-semibold text-[var(--fg)]">
              {result.statement.product || 'Tarjeta'} · corte{' '}
              {formatDate(result.statement.periodEnd)}
            </p>
            <p>
              Periodo {formatDate(result.statement.periodStart)} –{' '}
              {formatDate(result.statement.periodEnd)} · vence{' '}
              {formatDate(result.statement.paymentDueDate)}
            </p>
            <p>
              Sin intereses {money(result.statement.paymentToAvoidInterest)}
              {result.statement.minimumPayment !== null &&
                ` · mínimo ${money(result.statement.minimumPayment)}`}
            </p>
          </div>

          {/* Warnings + card_last4_mismatch explicit confirmation */}
          {result.statement.warnings.map((warning) => (
            <div
              key={warning}
              role="alert"
              className="flex items-start gap-2 rounded-2xl bg-[var(--ocr)] px-3.5 py-2.5 text-[12px] text-[var(--ocri)]"
            >
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {warning === 'card_last4_mismatch'
                  ? cardMismatchWarningText(account, result.statement.cardLast4)
                  : (WARNING_MESSAGES[warning] ?? warning)}
              </span>
            </div>
          ))}

          {cardMismatch && (
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-2xl bg-[var(--bg)] px-3.5 py-2 text-[13px] text-[var(--fg)]">
              <input
                type="checkbox"
                checked={cardConfirmed}
                onChange={(event) => setCardConfirmed(event.target.checked)}
                className="h-5 w-5 shrink-0 accent-[var(--fg)]"
              />
              <span>{cardMismatchConfirmLabel(account, result.statement.cardLast4)}</span>
            </label>
          )}

          {/* Status chips */}
          <div className="flex flex-wrap gap-1.5" aria-label="Resumen de conciliación">
            <Badge accent="green">{result.summary.matched} ya registrados</Badge>
            <Badge accent={result.summary.missing > 0 ? 'red' : 'green'}>
              {result.summary.missing} faltantes
            </Badge>
            <Badge accent="purple">{result.summary.installmentsMatched} mensualidades</Badge>
            {result.summary.onlyInBudg > 0 && (
              <Badge accent="yellow">{result.summary.onlyInBudg} solo en budg</Badge>
            )}
          </div>

          {/* Missing in budg */}
          {missing.length > 0 ? (
            <div className="space-y-2">
              <p className="text-[14px] font-semibold text-[var(--fg)]">Faltan en budg</p>
              <div className="space-y-2">
                {missing.map((movement) => {
                  const selection = selections[movement.line]
                  if (!selection) return null
                  const isCredit = movement.direction === 'credit'
                  const options =
                    isCredit && selection.creditMode === INCOME_MODE
                      ? incomeCategories
                      : expenseCategories
                  const suggestedCatName = selection.categoryId
                    ? categoryNameById.get(selection.categoryId)
                    : null
                  const subtitle =
                    isCredit && selection.creditMode !== INCOME_MODE
                      ? `${formatDayMonth(movement.operationDate)}, abono / pago`
                      : `${formatDayMonth(movement.operationDate)}, ${suggestedCatName ? `irá en ${suggestedCatName}` : 'sin categoría'}`

                  return (
                    <div key={movement.line} className="rounded-[18px] bg-[var(--bg)] p-3">
                      <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-[13px]">
                        <input
                          type="checkbox"
                          checked={selection.include}
                          onChange={(event) =>
                            updateSelection(movement.line, { include: event.target.checked })
                          }
                          aria-label={`Registrar ${movement.description}`}
                          className="h-5 w-5 shrink-0 accent-[var(--fg)]"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold text-[var(--fg)]">
                            {movement.description}
                          </span>
                          <span className="block text-[12px] text-[var(--mut)]">
                            {subtitle}
                            {failedLines.includes(movement.line) && (
                              <span className="ml-1 text-[var(--neg)]">· no se pudo registrar</span>
                            )}
                          </span>
                        </span>
                        <span
                          className={cn(
                            'shrink-0 font-semibold tabular-nums',
                            isCredit ? 'text-[var(--pos)]' : 'text-[var(--fg)]',
                          )}
                        >
                          {isCredit ? `+${money(movement.amount)}` : money(movement.amount)}
                        </span>
                      </label>

                      <div className="mt-2 grid gap-2">
                        {isCredit && (
                          <select
                            aria-label={`Tipo de abono ${movement.description}`}
                            value={selection.creditMode}
                            disabled={!selection.include}
                            onChange={(event) =>
                              updateSelection(movement.line, {
                                creditMode: event.target.value,
                                categoryId: '',
                              })
                            }
                            className={selectClass}
                          >
                            {debitAccounts.map((debit) => (
                              <option key={debit.id} value={debit.id}>
                                Pago desde {debit.name}
                              </option>
                            ))}
                            <option value={INCOME_MODE}>Reembolso (ingreso)</option>
                          </select>
                        )}
                        {isCredit && selection.creditMode !== INCOME_MODE && (
                          <p className="text-[11px] text-[var(--mut)]">
                            Revisa que este pago no esté ya capturado como gasto en la cuenta
                            origen.
                          </p>
                        )}
                        {(!isCredit || selection.creditMode === INCOME_MODE) && (
                          <select
                            aria-label={`Categoría ${movement.description}`}
                            value={selection.categoryId}
                            disabled={!selection.include}
                            onChange={(event) =>
                              updateSelection(movement.line, { categoryId: event.target.value })
                            }
                            className={selectClass}
                          >
                            <option value="">Sin categoría</option>
                            {options.map((category) => (
                              <option key={category.id} value={category.id}>
                                {category.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <p className="text-xs font-medium text-[var(--pos)]">
              Todos los movimientos del PDF ya están en budg.
            </p>
          )}

          {/* Unmatched MSI installments */}
          {installments.length > 0 && (
            <div className="space-y-1.5 rounded-[18px] bg-[var(--bg)] p-3.5">
              <p className="text-[13px] font-semibold text-[var(--fg)]">
                Mensualidades sin MSI en budg
              </p>
              <p className="text-[12px] text-[var(--mut)]">
                No se registran como gasto: créalas como compra a meses si faltan.
              </p>
              {installments.map((movement) => (
                <p key={movement.line} className="text-[12px] tabular-nums text-[var(--fg)]">
                  {movement.description} {movement.installment?.number}/
                  {movement.installment?.total} · {money(movement.amount)}
                </p>
              ))}
            </div>
          )}

          {/* Only in budg */}
          {result.onlyInBudg.length > 0 && (
            <div className="space-y-2">
              <p className="text-[14px] font-semibold text-[var(--fg)]">Solo está en budg</p>
              <div className="space-y-1.5">
                {result.onlyInBudg.map((tx) => {
                  const isAfterCut = tx.date > result.statement.periodEnd
                  return (
                    <div
                      key={tx.id}
                      className="flex items-center gap-3 rounded-[18px] bg-[var(--bg)] px-3.5 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-[var(--fg)]">
                          {tx.description} {money(tx.amount)}
                        </p>
                        <p className="text-[12px] text-[var(--mut)]">
                          {isAfterCut
                            ? `Es del ${formatDayMonth(tx.date)}, entra en el siguiente corte`
                            : `${formatDate(tx.date)} · puede ser de otro corte o duplicado`}
                        </p>
                      </div>
                      {isAfterCut && (
                        <Check className="h-5 w-5 shrink-0 text-[var(--pos)]" aria-hidden="true" />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Save statement cut & upload another PDF */}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              className="min-h-[44px] rounded-full px-4"
              disabled={saveStatement.isPending || blockedByCard}
              onClick={() => saveStatement.mutate()}
            >
              Guardar corte en budg
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-[44px] rounded-full px-4"
              onClick={reset}
            >
              Subir otro PDF
            </Button>
          </div>

          {notice && <p className="text-xs font-medium text-[var(--pos)]">{notice}</p>}
          {saveStatement.error && (
            <p role="alert" className="text-xs text-[var(--neg)]">
              No se pudo guardar el corte.
            </p>
          )}
        </div>
      )}
    </MockActionPanel>
  )
}
