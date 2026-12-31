import type { ReactNode } from 'react'
import { createBrowserRouter } from 'react-router'
import { AppShell } from '@/components/layout/AppShell'
import { RequireAuth } from '@/app/RequireAuth'
import {
  AccountsPage,
  CreditCardDetailPage,
  BudgetsPage,
  CategoriesPage,
  DashboardPage,
  GoalsPage,
  LoansPage,
  LoginPage,
  MorePage,
  OAuthConsentPage,
  RouteSuspense,
  RecurringTransactionsPage,
  RulesPage,
  SettingsPage,
  StatsPage,
  TransactionsPage,
} from './route-components'

function withSuspense(node: ReactNode) {
  return <RouteSuspense>{node}</RouteSuspense>
}

export const router = createBrowserRouter([
  {
    path: '/login',
    element: withSuspense(<LoginPage />),
  },
  {
    path: '/oauth/consent',
    element: <RequireAuth>{withSuspense(<OAuthConsentPage />)}</RequireAuth>,
  },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: withSuspense(<DashboardPage />) },
      { path: 'transactions', element: withSuspense(<TransactionsPage />) },
      { path: 'accounts', element: withSuspense(<AccountsPage />) },
      { path: 'accounts/:accountId', element: withSuspense(<CreditCardDetailPage />) },
      { path: 'budgets', element: withSuspense(<BudgetsPage />) },
      { path: 'goals', element: withSuspense(<GoalsPage />) },
      { path: 'loans', element: withSuspense(<LoansPage />) },
      { path: 'loans/:loanId', element: withSuspense(<LoansPage />) },
      { path: 'settings', element: withSuspense(<SettingsPage />) },
      { path: 'categories', element: withSuspense(<CategoriesPage />) },
      { path: 'rules', element: withSuspense(<RulesPage />) },
      { path: 'stats', element: withSuspense(<StatsPage />) },
      { path: 'subscriptions', element: withSuspense(<RecurringTransactionsPage />) },
      { path: 'more', element: withSuspense(<MorePage />) },
    ],
  },
])
