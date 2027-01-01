import { useEffect, useRef, useState } from 'react'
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
  if (onlineManager && typeof onlineManager.isOnline === 'function' && !onlineManager.isOnline()) {
    return true
  }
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
  const initialText = useQuickActionStore((s) => s.initialText)
  const closeQuickAction = useQuickActionStore((s) => s.closeQuickAction)
  const showToast = useToastStore((s) => s.show)

  const accountsQ = useAccounts()
  const categoriesQ = useCategories()
  const rulesQ = useRules()
  const transactionsQ = useTransactions()

  const createTx = useCreateTransaction()
  const createMSI = useCreateMSIPurchase()
  const queryClient = useQueryClient()
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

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
    if (!fromSuccess) {
      useQuickActionStore.getState().markInFlightUncertainOnClose()
      if (useQuickActionStore.getState().uncertainAttempt) {
        invalidateCaptureQueries()
      }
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

  const handleCaptureSubmit = (payload: CaptureSubmitPayload): boolean => {
    createTx.reset()
    createMSI.reset()

    if (isBrowserOffline()) {
      setOfflineError('Sin conexión. Conéctate a internet e intenta de nuevo.')
      return false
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
    const cachedMsiPurchases = queryClient.getQueryData?.<MSIPurchase[]>(queryKeys.msiPurchases)
    const priorMatchCount = payload.msiInstallmentCount
      ? cachedMsiPurchases !== undefined
        ? countMatchingMsiPurchases(cachedMsiPurchases, normalizedPayload)
        : null
      : transactionsQ.data !== undefined
        ? countMatchingTransactions(transactionsQ.data, normalizedPayload)
        : null

    const epoch = useQuickActionStore.getState().beginAttempt({
      idempotencyKey: payload.idempotencyKey,
      fingerprint,
      payload: normalizedPayload,
      toastLabel: payload.toastLabel,
      priorMatchCount,
    })

    const toastMessage = `${formatMoney(payload.amount)} en ${payload.toastLabel}`

    if (payload.msiInstallmentCount) {
      const msiVars = {
        accountId: payload.accountId,
        categoryId: payload.categoryId,
        description: payload.description,
        merchant: payload.merchant,
        totalAmount: payload.amount,
        installmentCount: payload.msiInstallmentCount,
        startDate: payload.date,
        idempotencyKey: payload.idempotencyKey,
      }
      const msiPromise = createMSI.mutateAsync
        ? createMSI.mutateAsync(msiVars)
        : new Promise<MSIPurchase>((resolve, reject) =>
            createMSI.mutate(msiVars, { onSuccess: resolve, onError: reject }),
          )

      void msiPromise
        .then((created) => {
          const accepted = useQuickActionStore
            .getState()
            .settleAttemptRequest(payload.idempotencyKey, 'saved', epoch, !isMountedRef.current)
          if (!accepted) return
          invalidateCaptureQueries()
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
          if (isMountedRef.current && useQuickActionStore.getState().isOpen) {
            closePanel(true)
          }
        })
        .catch((err: unknown) => {
          const outcome = classifySubmitError(err) === 'client' ? 'client_error' : 'network_error'
          const wasSlowClosed =
            useQuickActionStore.getState().attempts[payload.idempotencyKey]?.status === 'uncertain'
          const accepted = useQuickActionStore
            .getState()
            .settleAttemptRequest(payload.idempotencyKey, outcome, epoch)
          const settledStatus =
            useQuickActionStore.getState().attempts[payload.idempotencyKey]?.status
          if (
            accepted &&
            outcome === 'client_error' &&
            settledStatus === 'rejected' &&
            wasSlowClosed &&
            !useQuickActionStore.getState().isOpen
          ) {
            showToast(`No se pudo guardar ${toastMessage} (${payload.msiInstallmentCount} MSI).`)
          }
        })
      return true
    }

    const txVars = {
      type: payload.type,
      amount: payload.amount,
      date: payload.date,
      description: payload.description,
      accountId: payload.accountId,
      categoryId: payload.categoryId,
      merchant: payload.merchant,
      transferToAccountId: payload.transferToAccountId || undefined,
      idempotencyKey: payload.idempotencyKey,
    }
    const txPromise = createTx.mutateAsync
      ? createTx.mutateAsync(txVars)
      : new Promise<Transaction>((resolve, reject) =>
          createTx.mutate(txVars, { onSuccess: resolve, onError: reject }),
        )

    void txPromise
      .then((created) => {
        const accepted = useQuickActionStore
          .getState()
          .settleAttemptRequest(payload.idempotencyKey, 'saved', epoch, !isMountedRef.current)
        if (!accepted) return
        invalidateCaptureQueries()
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
        if (isMountedRef.current && useQuickActionStore.getState().isOpen) {
          closePanel(true)
        }
      })
      .catch((err: unknown) => {
        const outcome = classifySubmitError(err) === 'client' ? 'client_error' : 'network_error'
        const wasSlowClosed =
          useQuickActionStore.getState().attempts[payload.idempotencyKey]?.status === 'uncertain'
        const accepted = useQuickActionStore
          .getState()
          .settleAttemptRequest(payload.idempotencyKey, outcome, epoch)
        const settledStatus =
          useQuickActionStore.getState().attempts[payload.idempotencyKey]?.status
        if (
          accepted &&
          outcome === 'client_error' &&
          settledStatus === 'rejected' &&
          wasSlowClosed &&
          !useQuickActionStore.getState().isOpen
        ) {
          showToast(`No se pudo guardar ${toastMessage}.`)
        }
      })
    return true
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
        institution: '',
        last4: '',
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
              className="h-11 min-h-[44px] w-full rounded-[14px] border border-[var(--line)] bg-[var(--surf)] px-3 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20"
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
          <p id="quick-account-error" role="alert" className="text-xs text-[var(--neg)]">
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

  const handleRefreshTransactions = async (
    targetKeyHint?: string,
  ): Promise<RefreshTransactionsResult> => {
    const initialStore = useQuickActionStore.getState()
    const targetKey = initialStore.uncertainAttempt?.idempotencyKey ?? targetKeyHint
    const initialAttempt = targetKey ? initialStore.attempts[targetKey] : undefined

    let totalMatches = 0
    if (initialAttempt?.payload.msiInstallmentCount) {
      const freshMsi = await api.getMSIPurchases()
      queryClient.setQueryData?.(queryKeys.msiPurchases, freshMsi)
      totalMatches = countMatchingMsiPurchases(freshMsi, initialAttempt.payload)
    } else {
      const freshTxs = await api.getTransactions()
      queryClient.setQueryData?.(queryKeys.transactions, freshTxs)
      if (initialAttempt) {
        totalMatches = countMatchingTransactions(freshTxs, initialAttempt.payload)
      }
    }

    createTx.reset()
    createMSI.reset()
    setOfflineError(null)
    invalidateCaptureQueries()

    // B1: Never say "not_found" when there was no attempt or the attempt settled before/during GET
    const current = targetKey ? useQuickActionStore.getState().attempts[targetKey] : undefined
    if (!current) {
      return { matchStatus: 'no_attempt' }
    }

    const summaryLabel = `${formatMoney(current.payload.amount)} en ${current.toastLabel}`

    if (current.status === 'saved') {
      return { matchStatus: 'matched', summaryLabel, targetFingerprint: current.fingerprint }
    }
    if (current.status === 'rejected') {
      return { matchStatus: 'resolved_rejected', summaryLabel }
    }

    if (current.priorMatchCount !== null && totalMatches > current.priorMatchCount) {
      useQuickActionStore.getState().settleAttemptFromRefresh(current.idempotencyKey, 'saved')
      return { matchStatus: 'matched', summaryLabel, targetFingerprint: current.fingerprint }
    }

    // M3 & P3r4 M4: Keep guard & key alive whenever any request for this key is still in flight
    if (current.inFlightCount > 0) {
      return { matchStatus: 'still_in_flight', summaryLabel }
    }

    if (current.priorMatchCount === null && totalMatches > 0) {
      useQuickActionStore.getState().settleAttemptFromRefresh(current.idempotencyKey, 'saved')
      return { matchStatus: 'unknown', summaryLabel, targetFingerprint: current.fingerprint }
    }

    useQuickActionStore.getState().settleAttemptFromRefresh(current.idempotencyKey, 'rejected')
    return { matchStatus: 'not_found', summaryLabel }
  }

  return (
    <CaptureSheet
      open
      initialType={initialType}
      defaultDate={defaultDate}
      initialText={initialText}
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
