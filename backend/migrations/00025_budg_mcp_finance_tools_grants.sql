-- +goose Up
-- Ensure budg_mcp exists even if this migration is applied in an environment
-- where 00024 or bootstrap-runtime-role.sql has not created it yet.
-- +goose StatementBegin
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'budg_mcp') THEN
        CREATE ROLE budg_mcp NOLOGIN NOBYPASSRLS;
    END IF;
END
$$;
-- +goose StatementEnd

-- Ensure user-scoped RLS policies include budg_mcp on every table touched by
-- the finance tools added in PR 4 (idempotent with 00024_budg_mcp_role.sql).
ALTER POLICY credit_card_statements_user_scoped ON public.credit_card_statements TO budg_api, budg_mcp;
ALTER POLICY loans_user_scoped ON public.loans TO budg_api, budg_mcp;
ALTER POLICY loan_payments_user_scoped ON public.loan_payments TO budg_api, budg_mcp;
ALTER POLICY accounts_user_scoped ON public.accounts TO budg_api, budg_mcp;
ALTER POLICY categories_user_scoped ON public.categories TO budg_api, budg_mcp;
ALTER POLICY rules_user_scoped ON public.rules TO budg_api, budg_mcp;

-- Minimal incremental grants for PR 4 finance tools (cards, loans, accounts,
-- categories) and their undo_change paths:
--   * public.credit_card_statements (SELECT): list_credit_card_statements,
--     pay_credit_card statement validation (FOR KEY SHARE), and undo_change
--     linked-record check on accounts. No INSERT/UPDATE/DELETE.
--   * public.loans (SELECT, UPDATE): list_loans, get_loan (FOR UPDATE),
--     pay_loan_installment, add_loan_extra_payment, status refresh on schedule
--     regeneration, and undo_change. No INSERT/DELETE.
--   * public.loan_payments (SELECT, INSERT, UPDATE, DELETE): pay_loan_installment,
--     add_loan_extra_payment, pending schedule regeneration, and undo_change.
--   * public.accounts (INSERT, DELETE in addition to 00024's SELECT, UPDATE):
--     create_account and undo_change deletion of unused accounts.
--   * public.categories (INSERT, UPDATE, DELETE in addition to 00024's SELECT):
--     create_category, update_category, and undo_change deletion of unused
--     categories.
--   * public.rules (SELECT): read-only guard when undoing create_category so a
--     category referenced by user rules is never silently cascade-deleted.
GRANT SELECT ON TABLE public.credit_card_statements TO budg_mcp;
GRANT SELECT, UPDATE ON TABLE public.loans TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.loan_payments TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.accounts TO budg_mcp;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.categories TO budg_mcp;
GRANT SELECT ON TABLE public.rules TO budg_mcp;

-- +goose Down
-- Revoke only the incremental privileges added on top of 00024_budg_mcp_role.sql
-- so rolling back to 00024 preserves PR 2's baseline grants and RLS policies.
REVOKE SELECT ON TABLE public.rules FROM budg_mcp;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.categories FROM budg_mcp;
REVOKE INSERT, DELETE ON TABLE public.accounts FROM budg_mcp;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.loan_payments FROM budg_mcp;
REVOKE SELECT, UPDATE ON TABLE public.loans FROM budg_mcp;
REVOKE SELECT ON TABLE public.credit_card_statements FROM budg_mcp;
