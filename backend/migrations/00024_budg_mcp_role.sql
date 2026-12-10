-- +goose Up
-- Ensure budg_mcp exists even when migrations run before bootstrap-runtime-role.sql
-- (CI or automatic production migrations on merge). Creating it NOLOGIN keeps it
-- inert until an operator runs bootstrap-runtime-role.sql with a password;
-- NOBYPASSRLS guarantees RLS is always enforced.
-- +goose StatementBegin
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'budg_mcp') THEN
        CREATE ROLE budg_mcp NOLOGIN NOBYPASSRLS;
    END IF;
END
$$;
-- +goose StatementEnd

-- Add budg_mcp to every existing user-scoped RLS policy so FORCE RLS applies
-- uniformly to both runtime roles. Table grants below still restrict which
-- tables budg_mcp can access.
ALTER POLICY categories_user_scoped ON public.categories TO budg_api, budg_mcp;
ALTER POLICY accounts_user_scoped ON public.accounts TO budg_api, budg_mcp;
ALTER POLICY transactions_user_scoped ON public.transactions TO budg_api, budg_mcp;
ALTER POLICY budgets_user_scoped ON public.budgets TO budg_api, budg_mcp;
ALTER POLICY savings_goals_user_scoped ON public.savings_goals TO budg_api, budg_mcp;
ALTER POLICY rules_user_scoped ON public.rules TO budg_api, budg_mcp;
ALTER POLICY msi_purchases_user_scoped ON public.msi_purchases TO budg_api, budg_mcp;
ALTER POLICY recurring_transactions_user_scoped ON public.recurring_transactions TO budg_api, budg_mcp;
ALTER POLICY account_balance_entries_user_scoped ON public.account_balance_entries TO budg_api, budg_mcp;
ALTER POLICY credit_card_statements_user_scoped ON public.credit_card_statements TO budg_api, budg_mcp;
ALTER POLICY savings_goal_allocations_user_scoped ON public.savings_goal_allocations TO budg_api, budg_mcp;
ALTER POLICY create_idempotency_receipts_user_scoped ON public.create_idempotency_receipts TO budg_api, budg_mcp;
ALTER POLICY account_yield_reconciliations_user_scoped ON public.account_yield_reconciliations TO budg_api, budg_mcp;
ALTER POLICY loans_user_scoped ON public.loans TO budg_api, budg_mcp;
ALTER POLICY loan_payments_user_scoped ON public.loan_payments TO budg_api, budg_mcp;
ALTER POLICY agent_change_log_user_scoped ON public.agent_change_log TO budg_api, budg_mcp;

-- Minimal privileges derived from internal/agent + internal/store.AgentStore:
--   * public.accounts (SELECT, UPDATE): read by list_accounts; locked (FOR UPDATE)
--     and updated for balance/credit/yield_reconciled_on by transaction, MSI,
--     yield, and undo paths. No INSERT/DELETE.
--   * public.categories (SELECT): read by list_categories and yield reconciliation.
--   * public.transactions (SELECT, INSERT, UPDATE, DELETE): transaction tools,
--     MSI installments, yield income transaction, and undo_change.
--   * public.budgets (SELECT, INSERT, UPDATE, DELETE): budget tools + undo_change.
--   * public.savings_goals (SELECT, INSERT, UPDATE, DELETE): savings goal tools,
--     yield allocation delta updates, and undo_change.
--   * public.msi_purchases (SELECT, INSERT, UPDATE, DELETE): MSI tools + undo_change.
--   * public.recurring_transactions (SELECT, INSERT, UPDATE, DELETE): recurring
--     tools + undo_change.
--   * public.account_balance_entries (SELECT, INSERT, UPDATE, DELETE): balance
--     ledger written/reversed by transaction, MSI, yield, and undo_change paths
--     (UPDATE is required by Postgres for SELECT ... FOR UPDATE).
--   * public.savings_goal_allocations (SELECT, INSERT, DELETE): read by
--     transaction mutation guard and inserted/deleted by yield reconcile/undo.
--   * public.account_yield_reconciliations (SELECT, INSERT, UPDATE, DELETE):
--     list_account_yields, reconcile_account_yield, transaction guard, and undo
--     (UPDATE is required by Postgres for SELECT ... FOR UPDATE).
--   * public.create_idempotency_receipts (SELECT, INSERT, UPDATE): idempotent
--     create receipts claimed/completed by create_* and reconcile_account_yield.
--   * public.agent_change_log (SELECT, INSERT, UPDATE): audit log written
--     atomically on mutations and read/updated by list_recent_changes & undo_change.
--   * public.loan_payments (SELECT): read-only guard in TransactionRepository
--     (transactionHasLoanPayment) on update_transaction, delete_transaction, and
--     undo_change.
--   * public.credit_card_statements (SELECT, UPDATE (updated_at)): read + row
--     lock (SELECT ... FOR KEY SHARE in validateTransactionStatement) when
--     update_transaction or undo_change touches a transfer linked to a
--     statement. Restricting UPDATE to updated_at satisfies Postgres's
--     FOR KEY SHARE privilege rule without allowing edits to balances or dates.
--   * public.valid_annual_yield_tiers(jsonb) (EXECUTE): evaluated by CHECK
--     constraints on public.accounts and public.account_yield_reconciliations.
--
-- Excluded tables (no grants): public.rules, public.loans,
-- public.goose_db_version.
GRANT SELECT, UPDATE ON TABLE public.accounts TO budg_mcp;
GRANT SELECT ON TABLE public.categories TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transactions TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.budgets TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.savings_goals TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.msi_purchases TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recurring_transactions TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_balance_entries TO budg_mcp;
GRANT SELECT, INSERT, DELETE ON TABLE public.savings_goal_allocations TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_yield_reconciliations TO budg_mcp;
GRANT SELECT, INSERT, UPDATE ON TABLE public.create_idempotency_receipts TO budg_mcp;
GRANT SELECT, INSERT, UPDATE ON TABLE public.agent_change_log TO budg_mcp;
GRANT SELECT ON TABLE public.loan_payments TO budg_mcp;
GRANT SELECT ON TABLE public.credit_card_statements TO budg_mcp;
GRANT UPDATE (updated_at) ON TABLE public.credit_card_statements TO budg_mcp;
GRANT EXECUTE ON FUNCTION public.valid_annual_yield_tiers(jsonb) TO budg_mcp;

-- +goose Down
REVOKE EXECUTE ON FUNCTION public.valid_annual_yield_tiers(jsonb) FROM budg_mcp;
REVOKE ALL ON TABLE
    public.accounts,
    public.categories,
    public.transactions,
    public.budgets,
    public.savings_goals,
    public.msi_purchases,
    public.recurring_transactions,
    public.account_balance_entries,
    public.savings_goal_allocations,
    public.account_yield_reconciliations,
    public.create_idempotency_receipts,
    public.agent_change_log,
    public.loan_payments,
    public.credit_card_statements
FROM budg_mcp;

ALTER POLICY agent_change_log_user_scoped ON public.agent_change_log TO budg_api;
ALTER POLICY loan_payments_user_scoped ON public.loan_payments TO budg_api;
ALTER POLICY loans_user_scoped ON public.loans TO budg_api;
ALTER POLICY account_yield_reconciliations_user_scoped ON public.account_yield_reconciliations TO budg_api;
ALTER POLICY create_idempotency_receipts_user_scoped ON public.create_idempotency_receipts TO budg_api;
ALTER POLICY savings_goal_allocations_user_scoped ON public.savings_goal_allocations TO budg_api;
ALTER POLICY credit_card_statements_user_scoped ON public.credit_card_statements TO budg_api;
ALTER POLICY account_balance_entries_user_scoped ON public.account_balance_entries TO budg_api;
ALTER POLICY recurring_transactions_user_scoped ON public.recurring_transactions TO budg_api;
ALTER POLICY msi_purchases_user_scoped ON public.msi_purchases TO budg_api;
ALTER POLICY rules_user_scoped ON public.rules TO budg_api;
ALTER POLICY savings_goals_user_scoped ON public.savings_goals TO budg_api;
ALTER POLICY budgets_user_scoped ON public.budgets TO budg_api;
ALTER POLICY transactions_user_scoped ON public.transactions TO budg_api;
ALTER POLICY accounts_user_scoped ON public.accounts TO budg_api;
ALTER POLICY categories_user_scoped ON public.categories TO budg_api;

-- budg_mcp itself is not dropped on Down: when bootstrap-runtime-role.sql ran
-- beforehand, the role holds database/schema grants and credentials managed
-- outside migrations.
