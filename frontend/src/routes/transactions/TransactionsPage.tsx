import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChatTriggerButton } from '@/components/agent/ChatTriggerButton'
import { CategoryAvatar } from '@/components/common/CategoryIcon'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button } from '@/components/ui'
import { FilterBar } from '@/features/transactions/FilterBar'
import { DayGroupHeader, TransactionRow } from '@/features/transactions/TransactionRow'
import { TransactionForm, type TransactionFormValue } from '@/features/transactions/TransactionForm'
import { useFilteredTransactions } from '@/features/transactions/useFilteredTransactions'
import { api } from '@/lib/api'
import { formatDate, groupByDate, today } from '@/lib/date'
import { formatMoney, formatMoneyWhole } from '@/lib/format'
import { queryKeys } from '@/lib/query-keys'
import { useAccounts, useCategories, useTransactions } from '@/hooks/useQueries'
import {
  useCreateTransaction,
  useDeleteTransaction,
  useUpdateTransaction,
} from '@/hooks/useTransactionMutations'
import { useCreateMSIPurchase } from '@/hooks/useMSIPurchaseMutations'
import { useToastStore } from '@/stores/toast'
import type { Account, Category, Transaction } from '@/types'

function TransactionModal({
  open,
  title,
  description,
  accounts,
  categories,
  initial,
  lockedType,
  onClose,
}: {
  open: boolean
  title: string
  description: string
  accounts: Account[]
  categories: Category[]
  initial?: Transaction | null
  lockedType?: Transaction['type']
  onClose: () => void
}) {
  const createMut = useCreateTransaction()
  const updateMut = useUpdateTransaction()
  const createMSIMut = useCreateMSIPurchase()
  const msiIdempotencyKey = useRef(crypto.randomUUID())
  const isEditing = !!initial
  const activeReset = isEditing ? updateMut.reset : createMut.reset

  useEffect(() => {
    if (open) activeReset()
  }, [activeReset, open])

  if (!open) return null

  const submitting = createMut.isPending || updateMut.isPending || createMSIMut.isPending
  const mutationError = isEditing ? updateMut.error : (createMut.error ?? createMSIMut.error)

  const handleClose = () => {
    if (submitting) return
    activeReset()
    createMSIMut.reset()
    msiIdempotencyKey.current = crypto.randomUUID()
    onClose()
  }

  const handleSubmit = (value: TransactionFormValue) => {
    activeReset()
    createMSIMut.reset()
    if (isEditing && initial) {
      updateMut.mutate(
        {
          id: initial.id,
          patch: {
            type: value.type,
            amount: value.amount,
            date: value.date,
            description: value.description,
            accountId: value.accountId,
            categoryId: value.categoryId,
            merchant: value.merchant,
            transferToAccountId: value.transferToAccountId || undefined,
          },
        },
        { onSuccess: handleClose },
      )
    } else if (value.msiInstallmentCount) {
      createMSIMut.mutate(
        {
          accountId: value.accountId,
          categoryId: value.categoryId,
          description: value.description,
          merchant: value.merchant,
          totalAmount: value.amount,
          installmentCount: value.msiInstallmentCount,
          startDate: value.date,
          idempotencyKey: msiIdempotencyKey.current,
        },
        { onSuccess: handleClose },
      )
    } else {
      createMut.mutate(
        {
          type: value.type,
          amount: value.amount,
          date: value.date,
          description: value.description,
          accountId: value.accountId,
          categoryId: value.categoryId,
          merchant: value.merchant,
          transferToAccountId: value.transferToAccountId || undefined,
        },
        { onSuccess: handleClose },
      )
    }
  }

  return (
    <MockActionPanel
      open={open}
      title={title}
      description={description}
      onClose={handleClose}
      submitting={submitting}
    >
      <TransactionForm
        accounts={accounts}
        categories={categories}
        initial={initial}
        lockedType={lockedType}
        allowMSI={!isEditing}
        onSubmit={handleSubmit}
        onCancel={handleClose}
        submitting={submitting}
        submitLabel={isEditing ? 'Guardar cambios' : 'Agregar'}
      />
      {mutationError && (
        <p role="alert" className="text-xs text-[var(--neg)]">
          {mutationError instanceof Error
            ? mutationError.message
            : 'No se pudo guardar el movimiento.'}
        </p>
      )}
    </MockActionPanel>
  )
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function DeleteConfirmation({
  transaction,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  transaction: Transaction | null
  pending: boolean
  error: unknown
  onCancel: () => void
  onConfirm: () => void
}) {
  const titleId = useId()
  const descriptionId = useId()
  const cancelButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!transaction) return

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelButtonRef.current?.focus()

    return () => {
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [transaction])

  if (!transaction) return null

  const handleClose = () => {
    if (!pending) onCancel()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      handleClose()
      return
    }
    if (event.key !== 'Tab') return

    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    )
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first || !last) return

    const active = document.activeElement
    if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) {
      event.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={handleClose}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={handleKeyDown}
        onClick={(event: React.MouseEvent) => event.stopPropagation()}
        className="w-full max-w-sm rounded-[24px] bg-[var(--surf)] p-5 shadow-[0_16px_48px_rgba(0,0,0,0.2)]"
      >
        <p id={titleId} className="text-[16px] font-semibold text-[var(--fg)]">
          Eliminar movimiento
        </p>
        <p id={descriptionId} className="mt-1.5 text-[13px] text-[var(--mut)]">
          ¿Eliminar “{transaction.description}”? Esta acción no se puede deshacer.
        </p>
        {error != null && (
          <p role="alert" className="mt-2.5 text-xs text-[var(--neg)]">
            {error instanceof Error ? error.message : 'No se pudo eliminar el movimiento.'}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button
            ref={cancelButtonRef}
            variant="outline"
            size="sm"
            className="min-h-[44px] rounded-full px-4"
            onClick={handleClose}
            disabled={pending}
          >
            Cancelar
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="min-h-[44px] rounded-full px-4"
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? 'Eliminando…' : 'Eliminar movimiento'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function PageHeaderBar({ onAdd }: { onAdd?: () => void }) {
  return (
    <header className="flex min-h-[44px] items-center justify-between gap-3 pt-4">
      <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]">
        Movimientos
      </h1>
      <div className="flex items-center gap-2">
        {onAdd && (
          <Button
            size="sm"
            onClick={onAdd}
            className="hidden min-h-[44px] rounded-full bg-[var(--fg)] px-4 text-[13px] font-semibold text-[var(--inv)] hover:opacity-90 sm:inline-flex"
          >
            Agregar
          </Button>
        )}
        <ChatTriggerButton className="sm:hidden" />
      </div>
    </header>
  )
}

export default function TransactionsPage() {
  const txQ = useTransactions()
  const catQ = useCategories()
  const accQ = useAccounts()
  const [action, setAction] = useState<'add' | 'expense' | 'income' | 'transfer' | 'edit' | null>(
    null,
  )
  const [editingTx, setEditingTx] = useState<Transaction | null>(null)
  const [deletingTx, setDeletingTx] = useState<Transaction | null>(null)
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null)
  const [rulePrompt, setRulePrompt] = useState<{ txId: string; categoryId: string } | null>(null)
  const [recategorizeError, setRecategorizeError] = useState<string | null>(null)
  const [disabledChipKeys, setDisabledChipKeys] = useState<ReadonlySet<string>>(() => new Set())

  const isLoading = txQ.isLoading || catQ.isLoading || accQ.isLoading
  const hasQueryError = txQ.isError || catQ.isError || accQ.isError
  const deleteMut = useDeleteTransaction()
  const updateMut = useUpdateTransaction()
  const showToast = useToastStore((s) => s.show)
  const queryClient = useQueryClient()

  const createRuleMut = useMutation({
    mutationFn: api.createRule,
    onSuccess: (_rule, vars) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.rules })
      setRulePrompt(null)
      showToast(`Regla creada para ${vars.value}`)
    },
    onError: (err) => {
      setRecategorizeError(err instanceof Error ? err.message : 'No se pudo crear la regla.')
    },
  })

  const openAdd = (type?: 'expense' | 'income' | 'transfer') => {
    setEditingTx(null)
    setAction(type ?? 'add')
  }

  const openEdit = (tx: Transaction) => {
    setEditingTx(tx)
    setAction('edit')
  }

  const handleDelete = (tx: Transaction) => {
    deleteMut.reset()
    setDeletingTx(tx)
  }

  const closeDelete = () => {
    deleteMut.reset()
    setDeletingTx(null)
  }

  const confirmDelete = () => {
    if (!deletingTx) return
    const deletedDescription = deletingTx.description
    deleteMut.reset()
    deleteMut.mutate(deletingTx.id, {
      onSuccess: () => {
        closeDelete()
        setExpandedTxId((curr) => (curr === deletingTx.id ? null : curr))
        showToast(`Eliminaste ${deletedDescription}`)
      },
    })
  }

  const handleQuickRecategorize = (tx: Transaction, nextCategoryId: string) => {
    if (tx.categoryId === nextCategoryId || updateMut.isPending) return
    setRecategorizeError(null)
    updateMut.mutate(
      { id: tx.id, patch: { categoryId: nextCategoryId } },
      {
        onSuccess: () => {
          setRulePrompt({ txId: tx.id, categoryId: nextCategoryId })
        },
        onError: (err) => {
          setRecategorizeError(
            err instanceof Error ? err.message : 'No se pudo cambiar la categoría.',
          )
        },
      },
    )
  }

  const handleCreateRule = (tx: Transaction, categoryId: string) => {
    const useMerchant = Boolean(tx.merchant?.trim())
    const value = (useMerchant ? tx.merchant! : tx.description).trim()
    if (!value) return
    setRecategorizeError(null)
    createRuleMut.mutate({
      field: useMerchant ? 'merchant' : 'description',
      operator: 'contains',
      value,
      categoryId,
      isActive: true,
    })
  }

  const dismissChip = (key: string) => {
    setDisabledChipKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }

  const resetDismissedChips = () => {
    setDisabledChipKeys((prev) => (prev.size === 0 ? prev : new Set()))
  }

  if (hasQueryError) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pb-6 lg:max-w-3xl">
        <PageHeaderBar />
        <div
          role="alert"
          className="rounded-[20px] bg-[var(--surf)] px-4 py-8 text-center text-sm text-[var(--neg)]"
        >
          No se pudieron cargar los movimientos. Intenta de nuevo más tarde.
        </div>
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pb-6 lg:max-w-3xl">
        <PageHeaderBar onAdd={() => openAdd()} />
        <div role="status" className="flex h-64 items-center justify-center">
          <span className="text-xs text-[var(--mut)]">Cargando…</span>
        </div>
      </div>
    )
  }

  const transactions = txQ.data!
  const categories = catQ.data!
  const accounts = accQ.data!

  const categoryMap = new Map(categories.map((c) => [c.id, c]))
  const accountMap = new Map(accounts.map((a) => [a.id, a]))
  const expenseCategories = categories.filter((c) => c.kind === 'expense')

  const panelTitle =
    action === 'edit'
      ? 'Editar movimiento'
      : action === 'expense'
        ? 'Agregar gasto'
        : action === 'income'
          ? 'Agregar ingreso'
          : action === 'transfer'
            ? 'Nueva transferencia'
            : 'Agregar movimiento'

  const lockedType =
    action === 'expense'
      ? 'expense'
      : action === 'income'
        ? 'income'
        : action === 'transfer'
          ? 'transfer'
          : undefined

  return (
    <div className="mx-auto max-w-2xl space-y-3 pb-8 lg:max-w-3xl">
      <PageHeaderBar onAdd={() => openAdd()} />

      <TransactionsContent
        transactions={transactions}
        accounts={accounts}
        categories={categories}
        expenseCategories={expenseCategories}
        categoryMap={categoryMap}
        accountMap={accountMap}
        disabledChipKeys={disabledChipKeys}
        onDismissChip={dismissChip}
        onResetDismissedChips={resetDismissedChips}
        expandedTxId={expandedTxId}
        onToggleExpand={(txId) => {
          setRecategorizeError(null)
          setRulePrompt(null)
          setExpandedTxId((curr) => (curr === txId ? null : txId))
        }}
        rulePrompt={rulePrompt}
        recategorizeError={recategorizeError}
        recategorizing={updateMut.isPending}
        creatingRule={createRuleMut.isPending}
        onPickCategory={handleQuickRecategorize}
        onCreateRule={handleCreateRule}
        onEdit={openEdit}
        onDelete={handleDelete}
        onAdd={() => openAdd()}
      />

      <TransactionModal
        open={action !== null}
        title={panelTitle}
        description={
          editingTx ? 'Modifica los campos y guarda los cambios.' : 'Captura rápida de movimiento.'
        }
        accounts={accounts}
        categories={categories}
        initial={editingTx}
        lockedType={lockedType}
        onClose={() => {
          setAction(null)
          setEditingTx(null)
        }}
      />

      <DeleteConfirmation
        transaction={deletingTx}
        pending={deleteMut.isPending}
        error={deleteMut.error}
        onCancel={closeDelete}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

// ── Search + Hero + Grouped List with Inline Expansion ──────

function TransactionsContent({
  transactions,
  accounts,
  categories,
  expenseCategories,
  categoryMap,
  accountMap,
  disabledChipKeys,
  onDismissChip,
  onResetDismissedChips,
  expandedTxId,
  onToggleExpand,
  rulePrompt,
  recategorizeError,
  recategorizing,
  creatingRule,
  onPickCategory,
  onCreateRule,
  onEdit,
  onDelete,
  onAdd,
}: {
  transactions: Transaction[]
  accounts: Account[]
  categories: Category[]
  expenseCategories: Category[]
  categoryMap: Map<string, Category>
  accountMap: Map<string, Account>
  disabledChipKeys: ReadonlySet<string>
  onDismissChip: (key: string) => void
  onResetDismissedChips: () => void
  expandedTxId: string | null
  onToggleExpand: (txId: string) => void
  rulePrompt: { txId: string; categoryId: string } | null
  recategorizeError: string | null
  recategorizing: boolean
  creatingRule: boolean
  onPickCategory: (tx: Transaction, categoryId: string) => void
  onCreateRule: (tx: Transaction, categoryId: string) => void
  onEdit: (tx: Transaction) => void
  onDelete: (tx: Transaction) => void
  onAdd: () => void
}) {
  const { filtered, filters, parsedQuery, activeChips } = useFilteredTransactions(
    transactions,
    accounts,
    categories,
    { disabledChipKeys },
  )

  const hasActiveSearch = Boolean(filters.search.trim()) && activeChips.length > 0
  const hasAnyFilter =
    hasActiveSearch ||
    filters.type !== 'all' ||
    Boolean(filters.accountId) ||
    Boolean(filters.categoryId)

  const refToday = today()
  const expenses = filtered.filter((t) => t.type === 'expense')
  const realizedExpenses = expenses.filter((t) => t.date <= refToday)
  const scheduledExpenses = expenses.filter((t) => t.date > refToday)
  const incomes = filtered.filter((t) => t.type === 'income')
  const transfers = filtered.filter((t) => t.type === 'transfer')
  const totalRealizedSpent = realizedExpenses.reduce((sum, t) => sum + t.amount, 0)
  const totalScheduledSpent = scheduledExpenses.reduce((sum, t) => sum + t.amount, 0)
  const totalIncome = incomes.reduce((sum, t) => sum + t.amount, 0)
  const totalTransfer = transfers.reduce((sum, t) => sum + t.amount, 0)

  const onlyIncome =
    realizedExpenses.length === 0 && scheduledExpenses.length === 0 && incomes.length > 0
  const onlyTransfers =
    realizedExpenses.length === 0 &&
    scheduledExpenses.length === 0 &&
    incomes.length === 0 &&
    transfers.length > 0
  const onlyScheduled =
    realizedExpenses.length === 0 &&
    scheduledExpenses.length > 0 &&
    incomes.length === 0 &&
    transfers.length === 0

  const heroLabel = onlyIncome
    ? 'Recibiste'
    : onlyTransfers
      ? 'Moviste'
      : onlyScheduled
        ? 'Programado'
        : 'Gastaste'
  const heroAmount = onlyIncome
    ? totalIncome
    : onlyTransfers
      ? totalTransfer
      : onlyScheduled
        ? totalScheduledSpent
        : totalRealizedSpent
  const heroCount = onlyIncome
    ? incomes.length
    : onlyTransfers
      ? transfers.length
      : onlyScheduled
        ? scheduledExpenses.length
        : realizedExpenses.length
  const heroUnit = onlyIncome
    ? heroCount === 1
      ? 'ingreso'
      : 'ingresos'
    : onlyTransfers
      ? heroCount === 1
        ? 'transferencia'
        : 'transferencias'
      : onlyScheduled
        ? heroCount === 1
          ? 'cargo futuro'
          : 'cargos futuros'
        : heroCount === 1
          ? 'gasto'
          : 'gastos'
  const avgExpense =
    !onlyIncome && !onlyTransfers && !onlyScheduled && realizedExpenses.length > 1
      ? Math.round(totalRealizedSpent / realizedExpenses.length)
      : null

  const groups = groupByDate(filtered, (t) => t.date)

  return (
    <>
      <FilterBar
        categories={categories}
        accounts={accounts}
        activeChips={activeChips}
        onDismissChip={onDismissChip}
        onResetDismissedChips={onResetDismissedChips}
        needsAgent={parsedQuery.needsAgent}
        filteredCount={filtered.length}
      />

      {hasAnyFilter && (
        <section aria-label="Resumen de búsqueda" className="pt-2">
          <p className="text-[14px] text-[var(--mut)]">{heroLabel}</p>
          <p className="mt-0.5 text-[42px] font-semibold leading-[1.12] tracking-[-0.04em] tabular-nums text-[var(--fg)]">
            {formatMoney(heroAmount)}
          </p>
          <p className="mt-0.5 text-[14px] text-[var(--mut)]">
            en {heroCount} {heroUnit}
            {avgExpense !== null ? `, ${formatMoneyWhole(avgExpense)} en promedio` : ''}
            {!onlyScheduled && totalScheduledSpent > 0
              ? ` · ${formatMoney(totalScheduledSpent)} programados`
              : ''}
            {!onlyIncome && totalIncome > 0 ? ` · +${formatMoney(totalIncome)} ingresos` : ''}
            {!onlyTransfers && transfers.length > 0
              ? ` · ${transfers.length} ${transfers.length === 1 ? 'transferencia' : 'transferencias'}`
              : ''}
          </p>
        </section>
      )}

      {!hasAnyFilter && filtered.length > 0 && (
        <section
          aria-label="Resumen del mes"
          className="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5 text-[12px] text-[var(--mut)]"
        >
          <span>
            {filtered.length} {filtered.length === 1 ? 'movimiento' : 'movimientos'}
          </span>
          <span className="flex items-center gap-2.5 tabular-nums">
            <span className="font-semibold text-[var(--fg)]">
              {formatMoney(totalRealizedSpent)}
            </span>
            {totalScheduledSpent > 0 && <span>{formatMoney(totalScheduledSpent)} programados</span>}
            {totalIncome > 0 && (
              <span className="font-semibold text-[var(--pos)]">+{formatMoney(totalIncome)}</span>
            )}
          </span>
        </section>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-[20px] bg-[var(--surf)] px-6 py-10 text-center">
          <p className="text-[15px] font-semibold text-[var(--fg)]">Sin movimientos</p>
          <p className="mt-1 text-[13px] text-[var(--mut)]">
            {hasAnyFilter
              ? 'Nada coincide. Quita un filtro o prueba con otra palabra.'
              : 'No hay movimientos registrados en este mes.'}
          </p>
          <div className="mt-4 flex justify-center">
            <Button
              size="sm"
              onClick={onAdd}
              className="min-h-[44px] rounded-full bg-[var(--fg)] px-5 text-[13px] font-semibold text-[var(--inv)]"
            >
              Agregar movimiento
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-5 pt-1">
          {groups.map(({ date, items }) => {
            const spent = items
              .filter((t) => t.type === 'expense')
              .reduce((s, t) => s + t.amount, 0)
            const income = items
              .filter((t) => t.type === 'income')
              .reduce((s, t) => s + t.amount, 0)

            return (
              <section key={date}>
                <DayGroupHeader date={date} totalSpent={spent} totalIncome={income} />
                <div className="overflow-hidden rounded-[20px] bg-[var(--surf)] py-1">
                  {items.map((tx) => {
                    const isOpen = expandedTxId === tx.id
                    const category = tx.categoryId ? categoryMap.get(tx.categoryId) : undefined
                    const account = accountMap.get(tx.accountId)
                    const transferAccount = tx.transferToAccountId
                      ? accountMap.get(tx.transferToAccountId)
                      : undefined
                    const showRulePrompt = rulePrompt?.txId === tx.id
                    const promptCat = showRulePrompt
                      ? categoryMap.get(rulePrompt.categoryId)
                      : undefined
                    const ruleLabel = (tx.merchant?.trim() || tx.description).trim()

                    return (
                      <div key={tx.id}>
                        <TransactionRow
                          transaction={tx}
                          category={category}
                          account={account}
                          transferAccount={transferAccount}
                          perspectiveAccountId={filters.accountId ?? undefined}
                          showAccount
                          expanded={isOpen}
                          onClick={() => onToggleExpand(tx.id)}
                        />

                        {isOpen && (
                          <div className="border-t border-[var(--line)]/50 px-4 pb-4 pt-3">
                            {tx.type === 'expense' && !tx.msiPurchaseId && (
                              <div>
                                <p className="text-[13px] text-[var(--mut)]">Cambia la categoría</p>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {expenseCategories.map((cat) => {
                                    const active = tx.categoryId === cat.id
                                    return (
                                      <button
                                        key={cat.id}
                                        type="button"
                                        aria-label={cat.name}
                                        aria-pressed={active}
                                        disabled={recategorizing}
                                        onClick={() => onPickCategory(tx, cat.id)}
                                        className="flex h-11 w-11 items-center justify-center rounded-full transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] disabled:opacity-50 motion-reduce:transition-none"
                                      >
                                        <CategoryAvatar
                                          name={cat.icon}
                                          color={cat.color}
                                          size="md"
                                          highlighted={active}
                                        />
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}

                            {showRulePrompt && promptCat && (
                              <div className="mt-3 flex items-center gap-3 rounded-[24px] bg-[var(--ctrl)] py-1.5 pl-4 pr-1.5">
                                <span className="flex-1 text-[13px] text-[var(--fg)]">
                                  ¿{ruleLabel} siempre en {promptCat.name}?
                                </span>
                                <button
                                  type="button"
                                  disabled={creatingRule}
                                  onClick={() => onCreateRule(tx, promptCat.id)}
                                  className="min-h-[44px] shrink-0 rounded-full bg-[var(--fg)] px-4 text-[13px] font-semibold text-[var(--inv)] transition-transform active:scale-95 disabled:opacity-50 motion-reduce:transition-none"
                                >
                                  Sí, siempre
                                </button>
                              </div>
                            )}

                            {recategorizeError && (
                              <p role="alert" className="mt-2 text-xs text-[var(--neg)]">
                                {recategorizeError}
                              </p>
                            )}

                            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--mut)]">
                              <span>Fecha: {formatDate(tx.date)}</span>
                              {tx.merchant && <span>Comercio: {tx.merchant}</span>}
                              {!tx.isReconciled && <span>Estado: Pendiente</span>}
                              <span>Creado el {formatDate(tx.createdAt)}</span>
                            </div>

                            {tx.msiPurchaseId ? (
                              <p className="mt-3 text-[12px] text-[var(--mut)]">
                                Edita o elimina la compra completa desde Cuentas.
                              </p>
                            ) : (
                              <div className="mt-3 grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  onClick={() => onEdit(tx)}
                                  className="flex h-12 items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
                                >
                                  Editar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDelete(tx)}
                                  className="flex h-12 items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--neg)] transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] motion-reduce:transition-none"
                                >
                                  Eliminar
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </>
  )
}
