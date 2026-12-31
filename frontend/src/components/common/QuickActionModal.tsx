import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import {
  CaptureSheet,
  type CaptureSubmitPayload,
  type SubmitErrorKind,
} from '@/features/capture/CaptureSheet'
import { Input, Label } from '@/components/ui'
import { useAccounts, useCategories, useRules, useTransactions } from '@/hooks/useQueries'
import { useCreateTransaction } from '@/hooks/useTransactionMutations'
import { useCreateMSIPurchase } from '@/hooks/useMSIPurchaseMutations'
import { useQuickActionStore, type QuickActionType } from '@/stores/quickAction'
import { useToastStore } from '@/stores/toast'
import { api } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import { formatMoney, toCents } from '@/lib/format'
import type { TransactionType } from '@/types'

function classifySubmitError(error: unknown): Exclude<SubmitErrorKind, null> {
  if (error instanceof Error && /Request failed:\s*4\d\d\b/.test(error.message)) {
    return 'client'
  }
  return 'uncertain'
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

  const accounts = accountsQ.data ?? []
  const categories = categoriesQ.data ?? []
  const rules = rulesQ.data ?? []
  const transactions = transactionsQ.data ?? []

  const closePanel = () => {
    createTx.reset()
    createMSI.reset()
    createAcc.reset()
    setAccName('')
    setAccType('debit')
    setAccBalance('')
    setNameValidationError(false)
    closeQuickAction()
  }

  const handleCaptureSubmit = (payload: CaptureSubmitPayload) => {
    createTx.reset()
    createMSI.reset()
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
            showToast(`${toastMessage} (${payload.msiInstallmentCount} MSI)`, {
              onUndo: created?.id
                ? async () => {
                    await api.deleteMSIPurchase(created.id)
                    await Promise.all([
                      queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases }),
                      queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
                      queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
                      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
                    ])
                  }
                : undefined,
            })
            closePanel()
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
          showToast(toastMessage, {
            onUndo: created?.id
              ? async () => {
                  await api.deleteTransaction(created.id)
                  await Promise.all([
                    queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
                    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
                    queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
                  ])
                }
              : undefined,
          })
          closePanel()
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
          closePanel()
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
        onClose={closePanel}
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

  const rawSubmitError = createTx.error ?? createMSI.error
  const submitErrorKind = rawSubmitError ? classifySubmitError(rawSubmitError) : null
  const submitError =
    submitErrorKind === 'client'
      ? 'No se pudo guardar el movimiento. Revisa los datos e intenta de nuevo.'
      : submitErrorKind === 'uncertain'
        ? 'No se pudo confirmar si el movimiento se guardó por un error de conexión. Reintenta o actualiza tus movimientos.'
        : null

  const handleRefreshTransactions = () => {
    createTx.reset()
    createMSI.reset()
    void queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
    void queryClient.invalidateQueries({ queryKey: queryKeys.msiPurchases })
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })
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
      submitting={createTx.isPending || createMSI.isPending}
      submitError={submitError}
      submitErrorKind={submitErrorKind}
      onRefreshTransactions={handleRefreshTransactions}
      onClose={closePanel}
      onSubmit={handleCaptureSubmit}
    />
  )
}
