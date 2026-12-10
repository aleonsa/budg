\set ON_ERROR_STOP on

\if :{?budg_api_password}
\else
\echo 'budg_api_password psql variable is required'
\quit
\endif

-- NOBYPASSRLS is explicit (not just the default) so re-running this script
-- against an existing role created before this change actually clears any
-- previously granted BYPASSRLS attribute. RLS is the second, independent
-- enforcement layer beneath the application's explicit user_id filtering
-- (see internal/store.RunScoped) — budg_api must never bypass it.
SELECT format(
    'CREATE ROLE budg_api LOGIN NOBYPASSRLS PASSWORD %L',
    :'budg_api_password'
)
WHERE NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'budg_api'
) \gexec

SELECT format(
    'ALTER ROLE budg_api WITH LOGIN NOBYPASSRLS PASSWORD %L',
    :'budg_api_password'
) \gexec

ALTER ROLE budg_api SET statement_timeout = '15s';
ALTER ROLE budg_api SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE budg_api SET search_path = public, pg_catalog;

GRANT CONNECT ON DATABASE postgres TO budg_api;
REVOKE CREATE ON SCHEMA public FROM budg_api;
GRANT USAGE ON SCHEMA public TO budg_api;

-- Optional dedicated role for backend/cmd/mcp. Kept optional so existing
-- single-role invocations (e.g. CI without BUDG_MCP_PASSWORD) keep working;
-- migration 00024 creates budg_mcp as NOLOGIN when absent, and re-running this
-- script with budg_mcp_password promotes it to LOGIN with the same guardrails.
\if :{?budg_mcp_password}
SELECT :'budg_mcp_password' <> '' AS budg_mcp_password_nonempty \gset
\else
\set budg_mcp_password_nonempty false
\endif

\if :budg_mcp_password_nonempty
SELECT format(
    'CREATE ROLE budg_mcp LOGIN NOBYPASSRLS PASSWORD %L',
    :'budg_mcp_password'
)
WHERE NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'budg_mcp'
) \gexec

SELECT format(
    'ALTER ROLE budg_mcp WITH LOGIN NOBYPASSRLS PASSWORD %L',
    :'budg_mcp_password'
) \gexec

ALTER ROLE budg_mcp SET statement_timeout = '15s';
ALTER ROLE budg_mcp SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE budg_mcp SET search_path = public, pg_catalog;

GRANT CONNECT ON DATABASE postgres TO budg_mcp;
REVOKE CREATE ON SCHEMA public FROM budg_mcp;
GRANT USAGE ON SCHEMA public TO budg_mcp;
\else
\echo 'budg_mcp_password not set; skipping budg_mcp role bootstrap'
\endif
