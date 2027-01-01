import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Plus } from 'lucide-react'
import { EmptyState } from '@/components/common/EmptyState'
import { MockActionPanel } from '@/components/common/MockActionPanel'
import { Button, Input, Label } from '@/components/ui'
import {
  deriveGoalProgress,
  useAccounts,
  useSavingsGoals,
  useSavingsOverview,
} from '@/hooks/useQueries'
import { today } from '@/lib/date'
import { centsToInput, formatMoney, formatMoneyWhole, toCents } from '@/lib/format'
import { api } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import { useQuickActionStore } from '@/stores/quickAction'
import type { Cents, SavingsGoal, SavingsGoalWithProgress } from '@/types'

const GOAL_TONES = [
  { soft: 'var(--sal)', ink: 'var(--sali)', vivid: 'var(--salv)' },
  { soft: 'var(--ocr)', ink: 'var(--ocri)', vivid: 'var(--ocrv)' },
  { soft: 'var(--piz)', ink: 'var(--pizi)', vivid: 'var(--pizv)' },
  { soft: 'var(--cir)', ink: 'var(--ciri)', vivid: 'var(--cirv)' },
] as const

const FIELD_INPUT_CLASS =
  'h-11 rounded-[14px] border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:ring-[var(--fg)]/20'
const FIELD_SELECT_CLASS =
  'h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--fg)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:opacity-50'
const FIELD_LABEL_CLASS = 'text-[13px] font-medium text-[var(--mut)]'
const FORM_ALERT_CLASS =
  'rounded-[12px] bg-[var(--ros)] px-3 py-2 text-xs font-medium text-[var(--neg)]'

const dateFormatter = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

const monthYearFormatter = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
  year: 'numeric',
})

function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`
}

function formatGoalAmount(cents: Cents): string {
  return Math.abs(cents) % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents)
}

function isValidAmountInput(value: string, allowBlank = false) {
  if (!value.trim()) return allowBlank
  const normalized = value.replace(/[^0-9.-]/g, '')
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return false
  return Number.isSafeInteger(Math.round(Number(normalized) * 100))
}

function getDaysUntil(date: string) {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  const target = new Date(`${date}T00:00:00`)
  const millisecondsPerDay = 24 * 60 * 60 * 1000
  return Math.ceil((target.getTime() - now.getTime()) / millisecondsPerDay)
}

function getTargetDateLabel(goal: SavingsGoalWithProgress) {
  if (!goal.targetDate) return null

  const daysUntil = getDaysUntil(goal.targetDate)
  const formattedDate = dateFormatter.format(new Date(`${goal.targetDate}T00:00:00`))

  if (goal.isCompleted) return { label: formattedDate, tone: 'muted' as const }
  if (daysUntil < 0) return { label: `Vencida · ${formattedDate}`, tone: 'danger' as const }
  if (daysUntil <= 30) {
    return { label: `${daysUntil} días · ${formattedDate}`, tone: 'warning' as const }
  }
  return { label: formattedDate, tone: 'muted' as const }
}

function getGoalState(goal: SavingsGoalWithProgress) {
  if (goal.isCompleted || goal.progress >= 1) {
    return { label: 'Completada', tone: 'success' as const }
  }
  if (!goal.targetDate) {
    return { label: 'En progreso', tone: 'muted' as const }
  }
  const daysUntil = getDaysUntil(goal.targetDate)
  if (daysUntil < 0) return { label: 'Vencida', tone: 'danger' as const }
  if (daysUntil <= 30) return { label: 'Próxima', tone: 'warning' as const }
  return { label: 'En progreso', tone: 'muted' as const }
}

function getGoalEtaText(goal: SavingsGoalWithProgress, displayedCurrent: Cents): string {
  const remaining = Math.max(0, goal.targetAmount - displayedCurrent)
  if (goal.isCompleted || remaining === 0) {
    return 'Meta cumplida'
  }
  if (goal.targetDate) {
    const daysUntil = getDaysUntil(goal.targetDate)
    if (daysUntil < 0) {
      return `Faltan ${formatMoney(remaining)}`
    }
    const monthsRemaining = Math.max(1, Math.ceil(daysUntil / 30))
    const monthlyNeeded = Math.max(100, Math.ceil(remaining / monthsRemaining / 100) * 100)
    const targetMonthYear = monthYearFormatter.format(new Date(`${goal.targetDate}T00:00:00`))
    return `Con ${formatGoalAmount(monthlyNeeded)} al mes llegas en ${targetMonthYear}`
  }
  return `Faltan ${formatMoney(remaining)}`
}

function GoalsTopBar({ onCreate }: { onCreate?: () => void }) {
  return (
    <header className="flex min-h-[44px] items-center gap-1 pt-2">
      <Link
        to="/more"
        aria-label="Volver"
        className="-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--fg)] transition-transform active:scale-95 motion-reduce:transition-none sm:hidden"
      >
        <ChevronLeft className="h-6 w-6" aria-hidden="true" />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
        Metas
      </h1>
      {onCreate && (
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--ctrl)] px-4 text-[13px] font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60 active:scale-[0.98] motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Nueva meta</span>
        </button>
      )}
    </header>
  )
}

interface SliderDraft {
  goalId: string
  accountId: string
  targetCents: Cents
  operationId: string
}

export default function GoalsPage() {
  const [isGoalPanelOpen, setIsGoalPanelOpen] = useState(false)
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null)
  const [deletingGoal, setDeletingGoal] = useState<SavingsGoal | null>(null)
  const [savingGoal, setSavingGoal] = useState<SavingsGoal | null>(null)
  const [selectedPoolAccountId, setSelectedPoolAccountId] = useState<string>('')
  const [sliderDraft, setSliderDraft] = useState<SliderDraft | null>(null)

  const goalsQuery = useSavingsGoals()
  const accountsQuery = useAccounts()
  const overviewQuery = useSavingsOverview()
  const openQuickAction = useQuickActionStore((s) => s.openQuickAction)
  const queryClient = useQueryClient()

  // New/edit goal form
  const [fName, setFName] = useState('')
  const [fTarget, setFTarget] = useState('')
  const [fAccount, setFAccount] = useState('')
  const [fDate, setFDate] = useState('')
  const [showGoalErrors, setShowGoalErrors] = useState(false)

  // Save and assign form
  const [fSaveAmount, setFSaveAmount] = useState('')
  const [fSaveSource, setFSaveSource] = useState('')
  const [fSaveDestination, setFSaveDestination] = useState('')
  const [fSaveDate, setFSaveDate] = useState(today())
  const [saveOperationId, setSaveOperationId] = useState('')
  const [showSaveErrors, setShowSaveErrors] = useState(false)

  // Manage (assign / release / reallocate) form
  const [managingGoal, setManagingGoal] = useState<SavingsGoal | null>(null)
  const [manageMode, setManageMode] = useState<'assign' | 'release' | 'reallocate'>('assign')
  const [fManageAmount, setFManageAmount] = useState('')
  const [fManageAccount, setFManageAccount] = useState('')
  const [fManageTarget, setFManageTarget] = useState('')
  const [fManageDate, setFManageDate] = useState(today())
  const [manageOperationId, setManageOperationId] = useState('')
  const [showManageErrors, setShowManageErrors] = useState(false)

  const createMut = useMutation({
    mutationFn: api.createSavingsGoal,
    onSuccess: invalidateGoalQueries,
  })
  const updateMut = useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string
      patch: Parameters<typeof api.updateSavingsGoal>[1]
    }) => api.updateSavingsGoal(id, patch),
    onSuccess: invalidateGoalQueries,
  })
  const saveMut = useMutation({
    mutationFn: ({
      id,
      input,
      operationId,
    }: {
      id: string
      input: Parameters<typeof api.saveToGoal>[1]
      operationId: string
    }) => api.saveToGoal(id, input, { idempotencyKey: operationId }),
    onSuccess: () => {
      invalidateGoalQueries()
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions })
    },
  })
  const deleteMut = useMutation({
    mutationFn: api.deleteSavingsGoal,
    onSuccess: invalidateGoalQueries,
  })
  const manageMut = useMutation({
    mutationFn: (input: {
      goalId: string
      mode: 'assign' | 'release' | 'reallocate'
      amount: number
      accountId: string
      targetGoalId: string
      date: string
      operationId: string
    }) =>
      input.mode === 'reallocate'
        ? api.reallocateSavings(
            input.goalId,
            {
              toGoalId: input.targetGoalId,
              accountId: input.accountId,
              amount: input.amount,
              date: input.date,
            },
            { idempotencyKey: input.operationId },
          )
        : api.allocateSavings(
            input.goalId,
            {
              accountId: input.accountId,
              amount: input.mode === 'release' ? -input.amount : input.amount,
              date: input.date,
            },
            { idempotencyKey: input.operationId },
          ),
    onSuccess: invalidateGoalQueries,
  })
  const sliderMut = useMutation({
    mutationFn: (input: {
      goalId: string
      accountId: string
      deltaCents: Cents
      date: string
      operationId: string
    }) =>
      api.allocateSavings(
        input.goalId,
        {
          accountId: input.accountId,
          amount: input.deltaCents,
          date: input.date,
        },
        { idempotencyKey: input.operationId },
      ),
    onSuccess: async () => {
      await invalidateGoalQueries()
      setSliderDraft(null)
    },
    onError: () => invalidateGoalQueries(),
  })

  function invalidateGoalQueries() {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.savingsGoals }),
      queryClient.invalidateQueries({ queryKey: queryKeys.savingsOverview }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
    ])
  }

  const openGoalPanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingGoal(null)
    setFName('')
    setFTarget('')
    setFAccount('')
    setFDate('')
    setShowGoalErrors(false)
    setIsGoalPanelOpen(true)
  }

  const openEditPanel = (goal: SavingsGoal) => {
    createMut.reset()
    updateMut.reset()
    setEditingGoal(goal)
    setFName(goal.name)
    setFTarget(centsToInput(goal.targetAmount))
    setFAccount(goal.accountId ?? '')
    setFDate(goal.targetDate ?? '')
    setShowGoalErrors(false)
    setIsGoalPanelOpen(true)
  }

  const closeGoalPanel = () => {
    createMut.reset()
    updateMut.reset()
    setEditingGoal(null)
    setShowGoalErrors(false)
    setIsGoalPanelOpen(false)
  }

  const openDeletePanel = (goal: SavingsGoal) => {
    deleteMut.reset()
    setDeletingGoal(goal)
  }

  const closeDeletePanel = () => {
    deleteMut.reset()
    setDeletingGoal(null)
  }

  const openSavePanel = (goal: SavingsGoal) => {
    const debitAccounts = (accountsQuery.data ?? []).filter(
      (account) => account.type === 'debit' && account.isActive && account.balanceTrackingEnabled,
    )
    const destination = debitAccounts.some((account) => account.id === goal.accountId)
      ? goal.accountId!
      : (debitAccounts[0]?.id ?? '')
    const source = debitAccounts.find((account) => account.id !== destination)?.id ?? ''
    saveMut.reset()
    setSavingGoal(goal)
    setFSaveAmount('')
    setFSaveSource(source)
    setFSaveDestination(destination)
    setFSaveDate(today())
    setSaveOperationId(crypto.randomUUID())
    setShowSaveErrors(false)
  }

  const closeSavePanel = () => {
    saveMut.reset()
    setShowSaveErrors(false)
    setSavingGoal(null)
  }

  const openManagePanel = (goal: SavingsGoal) => {
    manageMut.reset()
    setManagingGoal(goal)
    setManageMode('assign')
    setFManageAmount('')
    setFManageAccount(goal.accountId ?? overviewQuery.data?.accounts[0]?.accountId ?? '')
    setFManageTarget(
      (goalsQuery.data ?? []).find((candidate) => candidate.id !== goal.id)?.id ?? '',
    )
    setFManageDate(today())
    setManageOperationId(crypto.randomUUID())
    setShowManageErrors(false)
  }

  const closeManagePanel = () => {
    manageMut.reset()
    setManagingGoal(null)
    setShowManageErrors(false)
  }

  const handleGoalSave = () => {
    const target = toCents(fTarget)
    const current = 0
    if (!fName.trim() || !isValidAmountInput(fTarget) || target <= 0) {
      setShowGoalErrors(true)
      return
    }
    if (editingGoal) {
      const patch: Parameters<typeof api.updateSavingsGoal>[1] = {}
      const name = fName.trim()
      const targetDate = fDate || null
      const accountId = fAccount || null
      if (name !== editingGoal.name) patch.name = name
      if (target !== editingGoal.targetAmount) patch.targetAmount = target
      if (targetDate !== (editingGoal.targetDate ?? null)) patch.targetDate = targetDate
      if (accountId !== editingGoal.accountId) patch.accountId = accountId
      if (Object.keys(patch).length === 0) {
        closeGoalPanel()
        return
      }
      updateMut.reset()
      updateMut.mutate({ id: editingGoal.id, patch }, { onSuccess: closeGoalPanel })
      return
    }
    createMut.reset()
    createMut.mutate(
      {
        name: fName.trim(),
        targetAmount: target,
        currentAmount: current,
        targetDate: fDate || undefined,
        accountId: fAccount || null,
        isCompleted: false,
      },
      { onSuccess: closeGoalPanel },
    )
  }

  const handleSave = () => {
    if (!savingGoal) return
    const amount = toCents(fSaveAmount)
    if (
      amount <= 0 ||
      !fSaveSource ||
      !fSaveDestination ||
      fSaveSource === fSaveDestination ||
      !fSaveDate
    ) {
      setShowSaveErrors(true)
      return
    }
    saveMut.reset()
    saveMut.mutate(
      {
        id: savingGoal.id,
        operationId: saveOperationId,
        input: {
          sourceAccountId: fSaveSource,
          destinationAccountId: fSaveDestination,
          amount,
          date: fSaveDate,
          description: `Ahorro para ${savingGoal.name}`,
        },
      },
      { onSuccess: closeSavePanel },
    )
  }

  const handleManage = () => {
    if (!managingGoal) return
    const amount = toCents(fManageAmount)
    if (
      amount <= 0 ||
      !fManageAccount ||
      !fManageDate ||
      (manageMode === 'reallocate' && !fManageTarget)
    ) {
      setShowManageErrors(true)
      return
    }
    manageMut.reset()
    manageMut.mutate(
      {
        goalId: managingGoal.id,
        mode: manageMode,
        amount,
        accountId: fManageAccount,
        targetGoalId: fManageTarget,
        date: fManageDate,
        operationId: manageOperationId,
      },
      { onSuccess: closeManagePanel },
    )
  }

  if (goalsQuery.isError || accountsQuery.isError || overviewQuery.isError) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        <GoalsTopBar />
        <div className="space-y-3 rounded-[20px] bg-[var(--surf)] px-5 py-8 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--neg)]">
            No se pudieron cargar las metas. Intenta de nuevo.
          </p>
          <button
            type="button"
            onClick={() => {
              if (goalsQuery.isError) void goalsQuery.refetch?.()
              if (accountsQuery.isError) void accountsQuery.refetch?.()
              if (overviewQuery.isError) void overviewQuery.refetch?.()
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ctrl)] px-5 text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--line)]/60"
          >
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  const isLoading = goalsQuery.isLoading || accountsQuery.isLoading || overviewQuery.isLoading

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        <GoalsTopBar />
        <div role="status" aria-live="polite" className="space-y-2.5">
          <p className="text-xs text-[var(--mut)]">Cargando…</p>
          <div className="h-32 animate-pulse rounded-[20px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-36 animate-pulse rounded-[22px] bg-[var(--surf)] motion-reduce:animate-none" />
          <div className="h-36 animate-pulse rounded-[22px] bg-[var(--surf)] motion-reduce:animate-none" />
        </div>
      </div>
    )
  }

  const goals = goalsQuery.data ?? []
  const accounts = accountsQuery.data ?? []
  const overview = overviewQuery.data!
  const savingsEligibleAccounts = accounts.filter(
    (account) => account.type === 'debit' && account.isActive && account.balanceTrackingEnabled,
  )
  const goalNameInvalid = showGoalErrors && !fName.trim()
  const goalTargetInvalid =
    showGoalErrors && (!isValidAmountInput(fTarget) || toCents(fTarget) <= 0)
  const activeGoalMutation = editingGoal ? updateMut : createMut

  const goalPanel = (
    <MockActionPanel
      open={isGoalPanelOpen}
      title={editingGoal ? 'Editar meta' : 'Nueva meta'}
      description={
        editingGoal
          ? 'Actualiza montos, fecha o cuenta vinculada.'
          : 'Define una meta de ahorro con cuenta y fecha objetivo.'
      }
      submitLabel={editingGoal ? 'Guardar cambios' : 'Crear'}
      submitting={activeGoalMutation.isPending}
      onClose={closeGoalPanel}
      onSubmit={handleGoalSave}
    >
      <div className="space-y-1.5">
        <Label htmlFor="goal-name" className={FIELD_LABEL_CLASS}>
          Nombre
        </Label>
        <Input
          id="goal-name"
          placeholder="Ej. Fondo de emergencia"
          className={FIELD_INPUT_CLASS}
          value={fName}
          onChange={(e) => setFName(e.target.value)}
          aria-invalid={goalNameInvalid || Boolean(activeGoalMutation.error) || undefined}
          aria-describedby={
            goalNameInvalid
              ? 'goal-name-error'
              : activeGoalMutation.error
                ? 'goal-save-error'
                : undefined
          }
        />
        {goalNameInvalid && (
          <p id="goal-name-error" role="alert" className={FORM_ALERT_CLASS}>
            El nombre es obligatorio.
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="goal-target" className={FIELD_LABEL_CLASS}>
          Objetivo
        </Label>
        <Input
          id="goal-target"
          placeholder="$0.00"
          inputMode="decimal"
          className={FIELD_INPUT_CLASS}
          value={fTarget}
          onChange={(e) => setFTarget(e.target.value)}
          aria-invalid={goalTargetInvalid || undefined}
          aria-describedby={goalTargetInvalid ? 'goal-target-error' : undefined}
        />
        {goalTargetInvalid && (
          <p id="goal-target-error" role="alert" className={FORM_ALERT_CLASS}>
            El objetivo debe ser mayor que cero.
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="goal-account" className={FIELD_LABEL_CLASS}>
            Cuenta vinculada
          </Label>
          <select
            id="goal-account"
            className={FIELD_SELECT_CLASS}
            value={fAccount}
            onChange={(e) => setFAccount(e.target.value)}
          >
            <option value="">Sin cuenta</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="goal-date" className={FIELD_LABEL_CLASS}>
            Fecha objetivo
          </Label>
          <Input
            id="goal-date"
            type="date"
            className={FIELD_INPUT_CLASS}
            value={fDate}
            onChange={(e) => setFDate(e.target.value)}
          />
        </div>
      </div>
      {activeGoalMutation.error && (
        <p id="goal-save-error" role="alert" className={FORM_ALERT_CLASS}>
          No se pudo {editingGoal ? 'actualizar' : 'crear'} la meta. Intenta de nuevo.
        </p>
      )}
    </MockActionPanel>
  )

  if (goals.length === 0) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        <GoalsTopBar onCreate={() => openGoalPanel()} />
        <EmptyState
          className="rounded-[20px] border-[var(--line)] bg-[var(--surf)] px-6 py-10"
          title="Sin metas activas"
          description="Define una meta de ahorro para trackear tu progreso."
          action={
            <Button
              size="lg"
              className="min-h-[44px] rounded-full px-6"
              onClick={() => openGoalPanel()}
            >
              Crear meta
            </Button>
          }
        />
        {goalPanel}
      </div>
    )
  }

  const accountsMap = new Map(accounts.map((account) => [account.id, account]))
  const overviewAccountsMap = new Map(overview.accounts.map((item) => [item.accountId, item]))
  const savingsEligibleMxnAccounts = savingsEligibleAccounts.filter(
    (account) => account.currency === 'MXN',
  )
  const sliderEligibleAccounts = [
    ...overview.accounts,
    ...savingsEligibleMxnAccounts
      .filter((acc) => !overviewAccountsMap.has(acc.id))
      .map((acc) => {
        const balance = acc.balance ?? 0
        return {
          accountId: acc.id,
          accountName: acc.name,
          balance,
          allocatedAmount: 0 as Cents,
          unallocatedAmount: Math.max(0, balance) as Cents,
        }
      }),
  ]
  const sliderAccountsMap = new Map(sliderEligibleAccounts.map((item) => [item.accountId, item]))

  const goalsWithProgress = deriveGoalProgress(goals).sort((a, b) => {
    if (a.isCompleted !== b.isCompleted) return a.isCompleted ? 1 : -1
    return a.order - b.order
  })

  const totalTarget = goalsWithProgress.reduce((sum, goal) => sum + goal.targetAmount, 0)
  const totalSaved = goalsWithProgress.reduce((sum, goal) => sum + goal.currentAmount, 0)
  const totalRemaining = goalsWithProgress.reduce(
    (sum, goal) => sum + Math.max(goal.remaining, 0),
    0,
  )
  const activeCount = goalsWithProgress.filter((goal) => !goal.isCompleted).length
  const completedCount = goalsWithProgress.length - activeCount
  const totalProgress = totalTarget > 0 ? totalSaved / totalTarget : 0
  const activeGoals = goalsWithProgress.filter((goal) => !goal.isCompleted && goal.progress < 1)
  const completedGoals = goalsWithProgress.filter((goal) => goal.isCompleted || goal.progress >= 1)
  const nextGoal = [...activeGoals]
    .filter((goal) => Boolean(goal.targetDate))
    .sort((a, b) => getDaysUntil(a.targetDate ?? '') - getDaysUntil(b.targetDate ?? ''))[0]

  // Keep top totals anchored to backend overview when available; only fall back to
  // linked/eligible MXN debit accounts when overview.accounts is empty (first allocation).
  const linkedGoalAccountIds = new Set(
    goals.map((g) => g.accountId).filter((id): id is string => Boolean(id)),
  )
  const fallbackPoolAccounts = (() => {
    const linked = sliderEligibleAccounts.filter((a) => linkedGoalAccountIds.has(a.accountId))
    return linked.length > 0 ? linked : sliderEligibleAccounts
  })()
  const poolAccounts = overview.accounts.length > 0 ? overview.accounts : fallbackPoolAccounts
  const poolAccountsMap = new Map(poolAccounts.map((item) => [item.accountId, item]))
  const effectiveTotalAccountBalance =
    overview.accounts.length > 0
      ? overview.totalAccountBalance
      : poolAccounts.length > 0
        ? poolAccounts.reduce((sum, item) => sum + item.balance, 0)
        : overview.totalAccountBalance
  const effectiveTotalUnallocated =
    overview.accounts.length > 0
      ? overview.totalUnallocated
      : poolAccounts.length > 0
        ? poolAccounts.reduce((sum, item) => sum + item.unallocatedAmount, 0)
        : overview.totalUnallocated

  const activePoolAccount = selectedPoolAccountId
    ? poolAccountsMap.get(selectedPoolAccountId)
    : poolAccounts.length === 1
      ? poolAccounts[0]
      : undefined

  const draftGoal = sliderDraft
    ? goalsWithProgress.find((item) => item.id === sliderDraft.goalId)
    : undefined
  const activeDraftDelta =
    sliderDraft && draftGoal ? sliderDraft.targetCents - draftGoal.currentAmount : 0
  const basePoolUnallocated = activePoolAccount
    ? activePoolAccount.unallocatedAmount
    : effectiveTotalUnallocated
  const draftAffectsActivePool = activePoolAccount
    ? sliderDraft?.accountId === activePoolAccount.accountId
    : sliderDraft
      ? poolAccountsMap.has(sliderDraft.accountId)
      : false
  const displayedPoolUnallocated = Math.max(
    0,
    basePoolUnallocated - (draftAffectsActivePool ? activeDraftDelta : 0),
  )

  const poolTitle = activePoolAccount
    ? `Sin asignar en ${activePoolAccount.accountName}`
    : 'Sin asignar en Ahorro'

  const defaultSliderAccountId =
    activePoolAccount?.accountId ??
    poolAccounts[0]?.accountId ??
    sliderEligibleAccounts[0]?.accountId ??
    ''

  return (
    <div className="mx-auto max-w-4xl space-y-3.5 pb-6">
      <GoalsTopBar />

      {/* Top Unallocated Savings Card */}
      <section className="rounded-[20px] bg-[var(--surf)] p-[18px]">
        {poolAccounts.length > 1 && (
          <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filtrar cuenta">
            <button
              type="button"
              aria-pressed={selectedPoolAccountId === ''}
              onClick={() => setSelectedPoolAccountId('')}
              className={`min-h-[44px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                selectedPoolAccountId === ''
                  ? 'bg-[var(--fg)] text-[var(--inv)]'
                  : 'bg-[var(--ctrl)] text-[var(--fg)]'
              }`}
            >
              Todas
            </button>
            {poolAccounts.map((acc) => (
              <button
                key={acc.accountId}
                type="button"
                aria-pressed={selectedPoolAccountId === acc.accountId}
                onClick={() => setSelectedPoolAccountId(acc.accountId)}
                className={`min-h-[44px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                  selectedPoolAccountId === acc.accountId
                    ? 'bg-[var(--fg)] text-[var(--inv)]'
                    : 'bg-[var(--ctrl)] text-[var(--fg)]'
                }`}
              >
                {acc.accountName}
              </button>
            ))}
          </div>
        )}

        <p className="text-[14px] text-[var(--mut)]">{poolTitle}</p>
        <p className="mt-0.5 text-[44px] font-semibold leading-[1.12] tracking-[-0.04em] tabular-nums text-[var(--fg)]">
          {formatGoalAmount(displayedPoolUnallocated)}
        </p>
        <p className="mt-0.5 text-[13px] text-[var(--mut)]">
          {defaultSliderAccountId
            ? 'Desliza una meta para repartirlo'
            : 'Vincula una cuenta de débito con seguimiento para repartirlo'}
        </p>

        <div className="mt-4 border-t border-[var(--line)]/60 pt-3">
          <div className="flex items-center gap-2">
            <div
              role="progressbar"
              aria-label="Progreso total de metas"
              aria-valuenow={Math.round(totalProgress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--track)]"
            >
              <div
                className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                style={{
                  width: `${Math.min(100, Math.max(0, totalProgress * 100))}%`,
                  backgroundColor: totalProgress >= 1 ? 'var(--pos)' : 'var(--fg)',
                }}
              />
            </div>
            <span className="shrink-0 text-xs font-semibold tabular-nums text-[var(--mut)]">
              {formatPercent(totalProgress)}
            </span>
          </div>
          <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs tabular-nums">
            <div>
              <p className="text-[var(--mut)]">En cuentas</p>
              <p className="mt-0.5 font-semibold text-[var(--fg)]">
                {formatMoney(effectiveTotalAccountBalance)}
              </p>
            </div>
            <div>
              <p className="text-[var(--mut)]">Asignado</p>
              <p className="mt-0.5 font-semibold text-[var(--fg)]">
                {formatMoney(overview.totalAllocated)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[var(--mut)]">Por ahorrar</p>
              <p className="mt-0.5 font-semibold text-[var(--fg)]">{formatMoney(totalRemaining)}</p>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-[var(--mut)]">
            Objetivo agregado {formatMoney(totalTarget)} · {activeCount} activas · {completedCount}{' '}
            completadas
          </p>
        </div>
      </section>

      {/* Active Goal Tonal Cards */}
      <section
        aria-label="Metas activas"
        className={
          activeGoals.length > 1 ? 'grid gap-3 lg:grid-cols-2 lg:items-start' : 'space-y-2.5'
        }
      >
        {activeGoals.length === 0 ? (
          <div className="rounded-[20px] bg-[var(--surf)] p-4">
            <p className="text-sm font-semibold text-[var(--fg)]">Sin metas pendientes</p>
            <p className="mt-1 text-xs text-[var(--mut)]">
              Todas tus metas registradas están completadas.
            </p>
          </div>
        ) : (
          activeGoals.map((goal, index) => {
            const tone = GOAL_TONES[index % GOAL_TONES.length]
            const account = goal.accountId ? accountsMap.get(goal.accountId) : undefined
            const targetDate = getTargetDateLabel(goal)
            const goalState = getGoalState(goal)
            const isDrafting = sliderDraft?.goalId === goal.id
            const displayedCurrent = isDrafting ? sliderDraft.targetCents : goal.currentAmount
            const displayedProgress =
              goal.targetAmount > 0 ? displayedCurrent / goal.targetAmount : 0
            const sliderAccountId = goal.accountId
              ? sliderAccountsMap.has(goal.accountId)
                ? goal.accountId
                : ''
              : defaultSliderAccountId
            const sliderAccountOverview = sliderAccountId
              ? sliderAccountsMap.get(sliderAccountId)
              : undefined
            const accountFree = sliderAccountOverview ? sliderAccountOverview.unallocatedAmount : 0
            const accountAllocated = sliderAccountOverview
              ? sliderAccountOverview.allocatedAmount
              : 0
            const minAllowedCents = Math.max(0, goal.currentAmount - Math.max(0, accountAllocated))
            const exactGoalMaxCents = Math.max(goal.targetAmount, goal.currentAmount)
            const maxAllowedCents = Math.min(
              exactGoalMaxCents,
              goal.currentAmount + Math.max(0, accountFree),
            )
            const sliderStepPesos = goal.targetAmount < 100_000 ? 100 : 500
            const exactMaxPesos = Math.max(1, Math.ceil(exactGoalMaxCents / 100))
            const sliderMaxPesos = Math.max(
              sliderStepPesos,
              Math.ceil(exactMaxPesos / sliderStepPesos) * sliderStepPesos,
            )
            const deltaCents = displayedCurrent - goal.currentAmount
            const canUseSlider = Boolean(sliderAccountId)
            const sliderAccountName = sliderAccountOverview?.accountName ?? account?.name ?? ''
            const sliderUnavailableReason = !canUseSlider
              ? account
                ? account.currency !== 'MXN'
                  ? `El reparto rápido no está disponible para cuentas en ${account.currency}.`
                  : !account.balanceTrackingEnabled
                    ? `Activa el seguimiento de saldo en ${account.name} para repartir desde aquí.`
                    : `La cuenta vinculada (${account.name}) no admite reparto rápido.`
                : 'Vincula una cuenta de débito MXN con seguimiento para repartir desde aquí.'
              : null

            return (
              <article
                key={goal.id}
                className="relative overflow-hidden rounded-[22px] p-[18px] pb-3.5"
                style={{ backgroundColor: tone.soft, color: tone.ink }}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-250 motion-reduce:transition-none"
                  style={{
                    width: `${Math.min(100, Math.max(0, displayedProgress * 100))}%`,
                    backgroundColor: tone.vivid,
                    opacity: 0.14,
                  }}
                />
                <div className="relative">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <h2 className="truncate text-[17px] font-semibold">{goal.name}</h2>
                      {goalState.tone !== 'muted' && (
                        <span className="shrink-0 rounded-full bg-[var(--well)] px-2 py-0.5 text-[11px] font-semibold">
                          {goalState.label}
                        </span>
                      )}
                    </div>
                    <span
                      role="progressbar"
                      aria-label={`Progreso de la meta ${goal.name}`}
                      aria-valuenow={Math.round(displayedProgress * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="shrink-0 text-[17px] font-semibold tabular-nums"
                    >
                      {formatPercent(displayedProgress)}
                    </span>
                  </div>

                  <p className="mt-3.5 text-[28px] font-semibold tracking-[-0.03em] tabular-nums">
                    {formatGoalAmount(displayedCurrent)}{' '}
                    <span className="text-[14px] font-medium tracking-normal">
                      de {formatGoalAmount(goal.targetAmount)}
                    </span>
                  </p>

                  <p className="mt-0.5 text-[13px]">{getGoalEtaText(goal, displayedCurrent)}</p>

                  {canUseSlider ? (
                    <input
                      type="range"
                      min={0}
                      max={sliderMaxPesos}
                      step={sliderStepPesos}
                      value={
                        displayedCurrent >= exactGoalMaxCents
                          ? sliderMaxPesos
                          : Math.round(displayedCurrent / 100)
                      }
                      disabled={sliderMut.isPending}
                      aria-label={`Repartir ahorro en ${goal.name}`}
                      style={{ accentColor: tone.ink }}
                      onChange={(e) => {
                        const rawPesos = Number(e.target.value)
                        const rawCents =
                          rawPesos >= exactMaxPesos ? maxAllowedCents : rawPesos * 100
                        const clampedCents = Math.max(
                          minAllowedCents,
                          Math.min(rawCents, maxAllowedCents),
                        )
                        sliderMut.reset()
                        if (clampedCents === goal.currentAmount) {
                          setSliderDraft(null)
                          return
                        }
                        setSliderDraft({
                          goalId: goal.id,
                          accountId: sliderAccountId,
                          targetCents: clampedCents,
                          operationId: crypto.randomUUID(),
                        })
                      }}
                      className="mt-1 block h-11 w-full cursor-pointer touch-pan-y disabled:opacity-50"
                    />
                  ) : (
                    sliderUnavailableReason && (
                      <p className="mt-2 rounded-[12px] bg-[var(--well)] px-3 py-2 text-xs">
                        {sliderUnavailableReason}
                      </p>
                    )
                  )}

                  {isDrafting && deltaCents !== 0 && (
                    <div className="mt-1 space-y-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={sliderMut.isPending}
                          onClick={() => {
                            if (!sliderDraft) return
                            sliderMut.reset()
                            sliderMut.mutate({
                              goalId: sliderDraft.goalId,
                              accountId: sliderDraft.accountId,
                              deltaCents,
                              date: today(),
                              operationId: sliderDraft.operationId,
                            })
                          }}
                          className="min-h-[44px] flex-1 rounded-full bg-[var(--fg)] px-4 text-[13px] font-semibold text-[var(--inv)] disabled:opacity-50"
                        >
                          {sliderMut.isPending
                            ? 'Aplicando…'
                            : deltaCents > 0
                              ? `Asignar ${formatGoalAmount(deltaCents)}${sliderAccountName ? ` desde ${sliderAccountName}` : ''}`
                              : `Liberar ${formatGoalAmount(Math.abs(deltaCents))}${sliderAccountName ? ` a ${sliderAccountName}` : ''}`}
                        </button>
                        <button
                          type="button"
                          disabled={sliderMut.isPending}
                          onClick={() => {
                            sliderMut.reset()
                            setSliderDraft(null)
                          }}
                          className="min-h-[44px] rounded-full bg-[var(--well)] px-3.5 text-[13px] font-semibold"
                        >
                          Cancelar
                        </button>
                      </div>
                      {sliderMut.error && (
                        <p
                          role="alert"
                          className="rounded-[12px] bg-[var(--surf)] px-3 py-2 text-xs font-medium text-[var(--neg)]"
                        >
                          No se pudo aplicar el reparto. Revisa el saldo disponible o usa
                          «Gestionar» si esta meta tiene saldo en varias cuentas.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                    {targetDate && (
                      <span className="rounded-full bg-[var(--well)] px-2.5 py-1 text-[11px] font-medium">
                        {targetDate.label}
                      </span>
                    )}
                    {account && (
                      <span className="rounded-full bg-[var(--well)] px-2.5 py-1 text-[11px] font-medium">
                        {account.name} · {account.institution}
                      </span>
                    )}
                    <div className="ml-auto flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openSavePanel(goal)}
                        className="min-h-[44px] rounded-full bg-[var(--well)] px-3 text-xs font-semibold transition-opacity hover:opacity-85"
                      >
                        Ahorrar
                      </button>
                      <button
                        type="button"
                        onClick={() => openManagePanel(goal)}
                        className="min-h-[44px] rounded-full px-2.5 text-xs font-medium hover:bg-[var(--well)]"
                      >
                        Gestionar
                      </button>
                      <button
                        type="button"
                        aria-label={`Editar ${goal.name}`}
                        onClick={() => openEditPanel(goal)}
                        className="min-h-[44px] rounded-full px-2.5 text-xs font-medium hover:bg-[var(--well)]"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        aria-label={`Eliminar ${goal.name}`}
                        onClick={() => openDeletePanel(goal)}
                        className="min-h-[44px] rounded-full bg-[var(--surf)] px-3 text-xs font-semibold text-[var(--neg)] hover:opacity-90"
                      >
                        Eliminar
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            )
          })
        )}
      </section>

      {/* Bottom Primary Actions */}
      <div className="mx-auto grid max-w-lg grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          onClick={() => openQuickAction('transfer')}
          className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--ctrl)] text-[14px] font-semibold text-[var(--fg)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          Pasar dinero
        </button>
        <button
          type="button"
          onClick={() => openGoalPanel()}
          className="flex h-12 w-full items-center justify-center rounded-full bg-[var(--fg)] text-[14px] font-semibold text-[var(--inv)] transition-transform active:scale-[0.98] motion-reduce:transition-none"
        >
          Nueva meta
        </button>
      </div>

      {/* Savings Accounts Breakdown */}
      {overview.accounts.length > 0 && (
        <section className="space-y-2 pt-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--fg)]">Cuentas de ahorro</h2>
            <p className="text-xs text-[var(--mut)]">Saldo real separado por asignación.</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {overview.accounts.map((account) => (
              <div
                key={account.accountId}
                className="flex items-start justify-between gap-3 rounded-[20px] bg-[var(--surf)] p-4"
              >
                <div>
                  <p className="text-sm font-semibold text-[var(--fg)]">{account.accountName}</p>
                  <p className="mt-1 text-xs text-[var(--mut)] tabular-nums">
                    {formatMoney(account.allocatedAmount)} asignado
                  </p>
                </div>
                <div className="text-right tabular-nums">
                  <p className="text-sm font-semibold text-[var(--fg)]">
                    {formatMoney(account.balance)}
                  </p>
                  <p className="mt-1 text-xs text-[var(--mut)]">
                    {formatMoney(account.unallocatedAmount)} libre
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Next Goal Highlight */}
      <section className="rounded-[20px] bg-[var(--surf)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--fg)]">Próximo objetivo</h2>
            <p className="text-xs text-[var(--mut)]">La meta con fecha más cercana.</p>
          </div>
        </div>
        {nextGoal ? (
          <div className="mt-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[var(--fg)]">{nextGoal.name}</p>
              <p className="mt-0.5 text-xs text-[var(--mut)]">
                {getTargetDateLabel(nextGoal)?.label}
              </p>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <p className="text-sm font-semibold text-[var(--fg)]">
                {formatPercent(nextGoal.progress)}
              </p>
              <p className="text-xs text-[var(--mut)]">
                Faltan {formatMoney(Math.max(nextGoal.remaining, 0))}
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-3 text-xs text-[var(--mut)]">No hay metas activas con fecha objetivo.</p>
        )}
      </section>

      {/* Completed Goals */}
      {completedGoals.length > 0 && (
        <section className="space-y-2 pt-1">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--fg)]">Metas completadas</h2>
              <p className="text-xs text-[var(--mut)]">Patrimonio objetivo ya alcanzado.</p>
            </div>
            <span className="rounded-full bg-[var(--sal)] px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[var(--pos)]">
              {completedGoals.length}
            </span>
          </div>
          <div className="divide-y divide-[var(--line)]/60 rounded-[20px] bg-[var(--surf)] px-4">
            {completedGoals.map((goal) => {
              const account = goal.accountId ? accountsMap.get(goal.accountId) : undefined
              return (
                <div key={goal.id} className="flex items-start justify-between gap-3 py-3.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[var(--fg)]">{goal.name}</p>
                    <p className="mt-0.5 text-xs text-[var(--mut)]">
                      {account
                        ? `${account.name} · ${account.institution}`
                        : 'Sin cuenta vinculada'}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold tabular-nums text-[var(--fg)]">
                      {formatMoney(goal.targetAmount)}
                    </p>
                    <p className="mt-0.5 text-[11px] font-medium text-[var(--pos)]">Completada</p>
                    <div className="mt-1 flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => openManagePanel(goal)}
                        className="min-h-[44px] rounded-full px-2.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--ctrl)]"
                      >
                        Gestionar
                      </button>
                      <button
                        type="button"
                        aria-label={`Editar ${goal.name}`}
                        onClick={() => openEditPanel(goal)}
                        className="min-h-[44px] rounded-full px-2.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--ctrl)]"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        aria-label={`Eliminar ${goal.name}`}
                        onClick={() => openDeletePanel(goal)}
                        className="min-h-[44px] rounded-full px-2.5 text-xs font-medium text-[var(--neg)] hover:bg-[var(--ros)]"
                      >
                        Eliminar
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {goalPanel}

      <MockActionPanel
        open={deletingGoal !== null}
        title="Eliminar meta"
        description={`¿Eliminar “${deletingGoal?.name ?? ''}”? Esta acción no se puede deshacer.`}
        submitLabel="Eliminar meta"
        submitVariant="destructive"
        submitting={deleteMut.isPending}
        onClose={closeDeletePanel}
        onSubmit={() => {
          if (!deletingGoal) return
          deleteMut.reset()
          deleteMut.mutate(deletingGoal.id, { onSuccess: closeDeletePanel })
        }}
      >
        {deleteMut.error && (
          <p role="alert" className={FORM_ALERT_CLASS}>
            No se pudo eliminar la meta. Intenta de nuevo.
          </p>
        )}
      </MockActionPanel>

      <MockActionPanel
        open={managingGoal !== null}
        title="Gestionar ahorro"
        description={`Asigna, libera o mueve saldo de “${managingGoal?.name ?? ''}” sin crear movimientos bancarios ficticios.`}
        submitLabel="Aplicar"
        submitting={manageMut.isPending}
        onClose={closeManagePanel}
        onSubmit={handleManage}
      >
        <div className="space-y-1.5">
          <Label htmlFor="goal-manage-mode" className={FIELD_LABEL_CLASS}>
            Operación
          </Label>
          <select
            id="goal-manage-mode"
            value={manageMode}
            onChange={(event) => {
              setManageMode(event.target.value as typeof manageMode)
              setManageOperationId(crypto.randomUUID())
            }}
            className={FIELD_SELECT_CLASS}
          >
            <option value="assign">Asignar saldo existente</option>
            <option value="release">Liberar saldo</option>
            {goals.length > 1 && <option value="reallocate">Mover a otra meta</option>}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1.5">
            <Label htmlFor="goal-manage-amount" className={FIELD_LABEL_CLASS}>
              Monto
            </Label>
            <Input
              id="goal-manage-amount"
              placeholder="$0.00"
              inputMode="decimal"
              className={FIELD_INPUT_CLASS}
              value={fManageAmount}
              aria-invalid={showManageErrors && toCents(fManageAmount) <= 0 ? true : undefined}
              aria-describedby={
                showManageErrors && toCents(fManageAmount) <= 0 ? 'goal-manage-error' : undefined
              }
              onChange={(event) => {
                setFManageAmount(event.target.value)
                if (showManageErrors) setShowManageErrors(false)
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="goal-manage-date" className={FIELD_LABEL_CLASS}>
              Fecha
            </Label>
            <Input
              id="goal-manage-date"
              type="date"
              className={FIELD_INPUT_CLASS}
              value={fManageDate}
              aria-invalid={showManageErrors && !fManageDate ? true : undefined}
              aria-describedby={showManageErrors && !fManageDate ? 'goal-manage-error' : undefined}
              onChange={(event) => {
                setFManageDate(event.target.value)
                if (showManageErrors) setShowManageErrors(false)
              }}
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="goal-manage-account" className={FIELD_LABEL_CLASS}>
            Cuenta de ahorro
          </Label>
          <select
            id="goal-manage-account"
            value={fManageAccount}
            aria-invalid={showManageErrors && !fManageAccount ? true : undefined}
            aria-describedby={showManageErrors && !fManageAccount ? 'goal-manage-error' : undefined}
            onChange={(event) => {
              setFManageAccount(event.target.value)
              if (showManageErrors) setShowManageErrors(false)
            }}
            className={FIELD_SELECT_CLASS}
          >
            <option value="">Selecciona</option>
            {savingsEligibleAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </div>
        {manageMode === 'reallocate' && (
          <div className="space-y-1.5">
            <Label htmlFor="goal-manage-target" className={FIELD_LABEL_CLASS}>
              Meta destino
            </Label>
            <select
              id="goal-manage-target"
              value={fManageTarget}
              aria-invalid={showManageErrors && !fManageTarget ? true : undefined}
              aria-describedby={
                showManageErrors && !fManageTarget ? 'goal-manage-error' : undefined
              }
              onChange={(event) => {
                setFManageTarget(event.target.value)
                if (showManageErrors) setShowManageErrors(false)
              }}
              className={FIELD_SELECT_CLASS}
            >
              {goals
                .filter((goal) => goal.id !== managingGoal?.id)
                .map((goal) => (
                  <option key={goal.id} value={goal.id}>
                    {goal.name}
                  </option>
                ))}
            </select>
          </div>
        )}
        {showManageErrors && (
          <p id="goal-manage-error" role="alert" className={FORM_ALERT_CLASS}>
            Completa cuenta, monto, fecha y meta destino cuando aplique.
          </p>
        )}
        {manageMut.error && (
          <p role="alert" className={FORM_ALERT_CLASS}>
            No se pudo actualizar la asignación. Revisa el saldo disponible.
          </p>
        )}
      </MockActionPanel>

      <MockActionPanel
        open={savingGoal !== null}
        title="Ahorrar y asignar"
        description={`Transfiere dinero real y asígnalo a “${savingGoal?.name ?? ''}” en una sola operación.`}
        submitLabel="Transferir y asignar"
        submitting={saveMut.isPending}
        onClose={closeSavePanel}
        onSubmit={handleSave}
      >
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1.5">
            <Label htmlFor="goal-save-amount" className={FIELD_LABEL_CLASS}>
              Monto
            </Label>
            <Input
              id="goal-save-amount"
              placeholder="$0.00"
              inputMode="decimal"
              className={FIELD_INPUT_CLASS}
              value={fSaveAmount}
              onChange={(event) => {
                setFSaveAmount(event.target.value)
                if (showSaveErrors) setShowSaveErrors(false)
              }}
              aria-invalid={showSaveErrors && toCents(fSaveAmount) <= 0 ? true : undefined}
              aria-describedby={
                showSaveErrors && toCents(fSaveAmount) <= 0 ? 'goal-save-form-error' : undefined
              }
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="goal-save-date" className={FIELD_LABEL_CLASS}>
              Fecha
            </Label>
            <Input
              id="goal-save-date"
              type="date"
              className={FIELD_INPUT_CLASS}
              value={fSaveDate}
              aria-invalid={showSaveErrors && !fSaveDate ? true : undefined}
              aria-describedby={showSaveErrors && !fSaveDate ? 'goal-save-form-error' : undefined}
              onChange={(event) => {
                setFSaveDate(event.target.value)
                if (showSaveErrors) setShowSaveErrors(false)
              }}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1.5">
            <Label htmlFor="goal-save-source" className={FIELD_LABEL_CLASS}>
              Desde
            </Label>
            <select
              id="goal-save-source"
              value={fSaveSource}
              aria-invalid={
                showSaveErrors && (!fSaveSource || fSaveSource === fSaveDestination)
                  ? true
                  : undefined
              }
              aria-describedby={
                showSaveErrors && (!fSaveSource || fSaveSource === fSaveDestination)
                  ? 'goal-save-form-error'
                  : undefined
              }
              onChange={(event) => {
                setFSaveSource(event.target.value)
                if (showSaveErrors) setShowSaveErrors(false)
              }}
              className={FIELD_SELECT_CLASS}
            >
              <option value="">Selecciona</option>
              {savingsEligibleAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="goal-save-destination" className={FIELD_LABEL_CLASS}>
              Hacia
            </Label>
            <select
              id="goal-save-destination"
              value={fSaveDestination}
              aria-invalid={
                showSaveErrors && (!fSaveDestination || fSaveSource === fSaveDestination)
                  ? true
                  : undefined
              }
              aria-describedby={
                showSaveErrors && (!fSaveDestination || fSaveSource === fSaveDestination)
                  ? 'goal-save-form-error'
                  : undefined
              }
              onChange={(event) => {
                setFSaveDestination(event.target.value)
                if (showSaveErrors) setShowSaveErrors(false)
              }}
              className={FIELD_SELECT_CLASS}
            >
              <option value="">Selecciona</option>
              {savingsEligibleAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {showSaveErrors && (
          <p id="goal-save-form-error" role="alert" className={FORM_ALERT_CLASS}>
            Ingresa monto, fecha y dos cuentas distintas con saldo automático.
          </p>
        )}
        {saveMut.error && (
          <p role="alert" className={FORM_ALERT_CLASS}>
            No se pudo transferir y asignar el ahorro. Intenta de nuevo.
          </p>
        )}
      </MockActionPanel>
    </div>
  )
}
