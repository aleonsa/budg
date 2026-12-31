import { useRef, useState } from 'react'
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import {
  CaptureSheet,
  type CaptureSubmitPayload,
  type RefreshTransactionsResult,
  type SubmitErrorKind,
} from '@/features/capture/CaptureSheet'
import { Input, Label } from '@/components/ui'
import { useAccounts, useCategories, useRules, useTransactions } from '@/hooks/useQueries'
import { useCreateTransaction } from '@/hooks/useTransactionMutations'
import { useCreateMSIPurchase } from '@/hooks/useMSIPurchaseMutations'
import {
  buildPayloadFingerprint,
  useQuickActionStore,
  type CaptureNormalizedPayload,
  type QuickActionType,
  type UncertainCaptureAttempt,
} from '@/stores/quickAction'
import { useToastStore } from '@/stores/toast'
import { api } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import { formatMoney, toCents } from '@/lib/format'
import type { MSIPurchase, Transaction, TransactionType } from '@/types'

function classifySubmitError(error: unknown): Exclude<SubmitErrorKind, null> {
  if (error instanceof Error && /Request failed:\s*4\d\d\b/.test(error.message)) {
    return 'client'
  }
  return 'uncertain'
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && /Request failed:\s*404\b/.test(error.message)
}

function isBrowserOffline(): boolean {
  if (!onlineManager.isOnline()) return true
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  return false
}

function countMatchingTransactions(
  list: readonly Transaction[],
  payload: CaptureNormalizedPayload,
): number {
  return list.filter(
    (tx) =>
      tx.type === payload.type &&
      tx.amount === payload.amount &&
      tx.date === payload.date &&
      tx.accountId === payload.accountId &&
      tx.description === payload.description,
  ).length
}

function countMatchingMsiPurchases(
  list: readonly MSIPurchase[],
  payload: CaptureNormalizedPayload,
): number {
  return list.filter(
    (m) =>
      m.accountId === payload.accountId &&
      m.totalAmount === payload.amount &&
      m.installmentCount === payload.msiInstallmentCount &&
      m.startDate === payload.date &&
      m.description === payload.description,
  ).length
}

export function QuickActionModal() {
  const isOpen = useQuickActionStore((s) => s.isOpen)
  const action = useQuickActionStore((s) => s.action)

  if (!isOpen || !action) return null

  return <QuickActionModalContent action={action} />
}

function QuickActionModalContent({ action }: { action: NonNullable<QuickActionType> }) {
  const defaultDate = useQuickActionStore((s) => s.defaultDate)
  const closeQuickAction = useQuickActionStore((s) => s.closeQuickAction)
  const showToast = useToastStore((s) => s.show)

  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const rulesQ = useRules()
  const transactionsQ = useTransactions()

  const createTx = useCreateTransaction()
  const createMSI = useCreateMSIPurchase()
  const queryClient = useQueryClient()
  const inFlightAttemptRef = useRef<UncertainCaptureAttempt | null>(null)

  const createAcc = useMutation({
    mutationFn: api.createAccount,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
    },
  })

  const [accName, setAccName] = useState('')
  const [accType, setAccType] = useState<'debit' | 'credit'>('debit')
  const [accBalance, setAccBalance] = useState('')
  const [nameValidationError, setNameValidationError] = useState(false)
  const [offlineError, setOfflineError] = useState<string | null>(null)

  const accounts = accountsQ.data ?? []
  const categories = categoriesQ.data ?? []
  const rules = rulesQ.data ?? []
  const transactions = transactionsQ.data ?? []

  const invalidateCaptureQueries = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
    void queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases })
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
  }

  const closePanel = (fromSuccess = false) => {
    if (!fromSuccess && inFlightAttemptRef.current) {
      // User closed sheet after a slow/hung request became escapable: preserve key & uncertain guard
      useQuickActionStore.getState().recordUncertainAttempt(inFlightAttemptRef.current)
      inFlightAttemptRef.current = null
    }
    if (!fromSuccess && useQuickActionStore.getState().uncertainAttempt) {
      // Refresh stale cache in background when closing after an uncertain failure
      invalidateCaptureQueries()
    }
    createTx.reset()
    createMSI.reset()
    createAcc.reset()
    setOfflineError(null)
    setAccName('')
    setAccType('debit')
    setAccBalance('')
    setNameValidationError(false)
    closeQuickAction()
  }

  const handleCaptureSubmit = (payload: CaptureSubmitPayload) => {
    createTx.reset()
    createMSI.reset()

    if (isBrowserOffline()) {
      setOfflineError('Sin conexión. Conéctate a internet e intenta de nuevo.')
      return
    }
    setOfflineError(null)

    const normalizedPayload: CaptureNormalizedPayload = {
      type: payload.type,
      amount: payload.amount,
      date: payload.date,
      description: payload.description,
      accountId: payload.accountId,
      categoryId: payload.categoryId,
      merchant: payload.merchant,
      transferToAccountId: payload.transferToAccountId,
      ...(payload.msiInstallmentCount ? { msiInstallmentCount: payload.msiInstallmentCount } : {}),
    }
    const fingerprint = buildPayloadFingerprint(normalizedPayload)
    const cachedMsiPurchases =
      queryClient.getQueryData?.<MSIPurchase[]>(queryKeys.msiPurchases) ?? []
    const priorMatchCount = payload.msiInstallmentCount
      ? countMatchingMsiPurchases(cachedMsiPurchases, normalizedPayload)
      : countMatchingTransactions(transactions, normalizedPayload)

    const attemptRecord: UncertainCaptureAttempt = {
      fingerprint,
      idempotencyKey: payload.idempotencyKey,
      payload: normalizedPayload,
      toastLabel: payload.toastLabel,
      priorMatchCount,
    }
    inFlightAttemptRef.current = attemptRecord

    const toastMessage = `${formatMoney(payload.amount)} en ${payload.toastLabel}`

    if (payload.msiInstallmentCount) {
      createMSI.mutate(
        {
          accountId: payload.accountId,
          categoryId: payload.categoryId,
          description: payload.description,
          merchant: payload.merchant,
          totalAmount: payload.amount,
          installmentCount: payload.msiInstallmentCount,
          startDate: payload.date,
          idempotencyKey: payload.idempotencyKey,
        },
        {
          onSuccess: (created) => {
            inFlightAttemptRef.current = null
            useQuickActionStore.getState().resolveAttemptSuccess(fingerprint)
            showToast(`${toastMessage} (${payload.msiInstallmentCount} MSI)`, {
              onUndo: created?.id
                ? async () => {
                    try {
                      await api.deleteMSIPurchase(created.id)
                    } catch (err) {
                      if (!isNotFoundError(err)) {
                        invalidateCaptureQueries()
                        throw err
                      }
                    }
                    await Promise.all([
                      queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases }),
                      queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
                      queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
                      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
                    ])
                  }
                : undefined,
            })
            if (useQuickActionStore.getState().isOpen) {
              closePanel(true)
            }
          },
          onError: (err) => {
            inFlightAttemptRef.current = null
            if (classifySubmitError(err) === 'uncertain') {
              const existing = useQuickActionStore.getState().uncertainAttempt
              if (!existing) {
                useQuickActionStore.getState().recordUncertainAttempt(attemptRecord)
              }
            }
          },
        },
      )
      return
    }

    createTx.mutate(
      {
        type: payload.type,
        amount: payload.amount,
        date: payload.date,
        description: payload.description,
        accountId: payload.accountId,
        categoryId: payload.categoryId,
        merchant: payload.merchant,
        transferToAccountId: payload.transferToAccountId || undefined,
        idempotencyKey: payload.idempotencyKey,
      },
      {
        onSuccess: (created) => {
          inFlightAttemptRef.current = null
          useQuickActionStore.getState().resolveAttemptSuccess(fingerprint)
          showToast(toastMessage, {
            onUndo: created?.id
              ? async () => {
                  try {
                    await api.deleteTransaction(created.id)
                  } catch (err) {
                    if (!isNotFoundError(err)) {
                      invalidateCaptureQueries()
                      throw err
                    }
                  }
                  await Promise.all([
                    queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
                    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
                    queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
                  ])
                }
              : undefined,
          })
          if (useQuickActionStore.getState().isOpen) {
            closePanel(true)
          }
        },
        onError: (err) => {
          inFlightAttemptRef.current = null
          if (classifySubmitError(err) === 'uncertain') {
            const existing = useQuickActionStore.getState().uncertainAttempt
            if (!existing) {
              useQuickActionStore.getState().recordUncertainAttempt(attemptRecord)
            }
          }
        },
      },
    )
  }

  const handleAccount = () => {
    if (!accName.trim()) {
      setNameValidationError(true)
      return
    }
    setNameValidationError(false)
    const balance = toCents(accBalance)
    createAcc.reset()
    createAcc.mutate(
      {
        name: accName.trim(),
        type: accType,
        institution: 'Banco',
        last4: '0000',
        currency: 'MXN',
        ...(accType === 'credit'
          ? { creditLimit: balance, availableCredit: balance }
          : { balance }),
      },
      {
        onSuccess: () => {
          showToast(`Cuenta ${accName.trim()} creada`)
          closePanel(true)
        },
      },
    )
  }

  if (action === 'account') {
    const accountError = createAcc.error
      ? 'No se pudo crear la cuenta. Intenta de nuevo.'
      : nameValidationError
        ? 'Ingresa un nombre de cuenta.'
        : null

    return (
      <MockActionPanel
        open
        title="Nueva cuenta"
        description="Registra una nueva cuenta de débito o crédito."
        submitLabel="Guardar"
        onClose={() => closePanel(false)}
        onSubmit={handleAccount}
        submitting={createAcc.isPending}
      >
        <div className="space-y-1.5">
          <Label htmlFor="quick-account-name">Nombre de cuenta</Label>
          <Input
            id="quick-account-name"
            placeholder="Ej. Nómina BBVA"
            value={accName}
            aria-invalid={Boolean(accountError)}
            aria-describedby={accountError ? 'quick-account-error' : undefined}
            onChange={(e) => {
              setAccName(e.target.value)
              setNameValidationError(false)
            }}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="quick-account-type">Tipo</Label>
            <select
              id="quick-account-type"
              className="h-11 w-full rounded-xl border border-input bg-background px-2.5 text-[13px] focus-visible:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
              value={accType}
              onChange={(e) => setAccType(e.target.value as 'debit' | 'credit')}
            >
              <option value="debit">Débito</option>
              <option value="credit">Crédito</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="quick-account-balance">Saldo inicial</Label>
            <Input
              id="quick-account-balance"
              placeholder="$0.00"
              inputMode="decimal"
              value={accBalance}
              onChange={(e) => setAccBalance(e.target.value)}
            />
          </div>
        </div>
        {accountError && (
          <p id="quick-account-error" role="alert" className="text-xs text-destructive">
            {accountError}
          </p>
        )}
      </MockActionPanel>
    )
  }

  const initialType: TransactionType =
    action === 'transfer' ? 'transfer' : action === 'income' ? 'income' : 'expense'

  const isPaused = createTx.isPaused || createMSI.isPaused
  const rawSubmitError = createTx.error ?? createMSI.error
  const submitErrorKind: SubmitErrorKind =
    offlineError || isPaused
      ? 'client'
      : rawSubmitError
        ? classifySubmitError(rawSubmitError)
        : null
  const submitError =
    offlineError ??
    (isPaused
      ? 'Sin conexión. Conéctate a internet e intenta de nuevo.'
      : submitErrorKind === 'client'
        ? 'No se pudo guardar el movimiento. Revisa los datos e intenta de nuevo.'
        : submitErrorKind === 'uncertain'
          ? 'No se pudo confirmar si el movimiento se guardó por un error de conexión. Reintenta o actualiza tus movimientos.'
          : null)

  const handleRefreshTransactions = async (): Promise<RefreshTransactionsResult> => {
    const attempt = useQuickActionStore.getState().uncertainAttempt
    let matchedExisting = false
    const summaryLabel = attempt
      ? `${formatMoney(attempt.payload.amount)} en ${attempt.toastLabel}`
      : undefined

    if (attempt?.payload.msiInstallmentCount) {
      const freshMsi = await api.getMSIPurchases()
      queryClient.setQueryData?.(queryKeys.msiPurchases, freshMsi)
      matchedExisting =
        countMatchingMsiPurchases(freshMsi, attempt.payload) > attempt.priorMatchCount
    } else {
      const freshTxs = await api.getTransactions()
      queryClient.setQueryData?.(queryKeys.transactions, freshTxs)
      if (attempt) {
        matchedExisting =
          countMatchingTransactions(freshTxs, attempt.payload) > attempt.priorMatchCount
      }
    }

    createTx.reset()
    createMSI.reset()
    setOfflineError(null)
    useQuickActionStore.getState().clearUncertainAttempt()
    invalidateCaptureQueries()

    return { matchedExisting, summaryLabel }
  }

  return (
    <CaptureSheet
      open
      initialType={initialType}
      defaultDate={defaultDate}
      accounts={accounts}
      categories={categories}
      rules={rules}
      transactions={transactions}
      submitting={(createTx.isPending || createMSI.isPending) && !isPaused}
      submitError={submitError}
      submitErrorKind={submitErrorKind}
      onRefreshTransactions={handleRefreshTransactions}
      onClose={() => closePanel(false)}
      onSubmit={handleCaptureSubmit}
    />
  )
}
