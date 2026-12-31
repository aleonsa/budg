-- +goose Up
-- Add optional card color (5 semantic palette tokens from NuevaCuenta) and
-- allow omitting institution and last4 while keeping both columns NOT NULL
-- DEFAULT '' so existing API binaries and frontend clients that scan or read
-- strings stay compatible across rollout.
-- RLS policies and grants for budg_api/budg_mcp are table-scoped on
-- public.accounts (migrations 00003 and 00025), so this column inherits them.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.accounts
    ADD COLUMN color text,
    ALTER COLUMN institution SET DEFAULT '',
    ALTER COLUMN last4 SET DEFAULT '',
    DROP CONSTRAINT accounts_institution_check,
    DROP CONSTRAINT accounts_last4_check;

ALTER TABLE public.accounts
    ADD CONSTRAINT accounts_color_check
        CHECK (color IS NULL OR color IN ('black', 'navy', 'forest', 'plum', 'wine')) NOT VALID,
    ADD CONSTRAINT accounts_institution_check
        CHECK (institution = '' OR btrim(institution) <> '') NOT VALID,
    ADD CONSTRAINT accounts_last4_check
        CHECK (last4 = '' OR last4 ~ '^[0-9]{4}$') NOT VALID;

ALTER TABLE public.accounts VALIDATE CONSTRAINT accounts_color_check;
ALTER TABLE public.accounts VALIDATE CONSTRAINT accounts_institution_check;
ALTER TABLE public.accounts VALIDATE CONSTRAINT accounts_last4_check;

-- +goose Down
-- Lossy / irreversible for data written after Up:
--   1. Dropping public.accounts.color permanently discards stored card colors.
--   2. Re-tightening institution and last4 requires non-empty values; rows
--      created without them are backfilled with placeholders ('Sin institución'
--      and '0000') so the original CHECK constraints can be restored cleanly.
SET LOCAL lock_timeout = '5s';

UPDATE public.accounts
SET institution = 'Sin institución',
    updated_at = now()
WHERE btrim(institution) = '';

UPDATE public.accounts
SET last4 = '0000',
    updated_at = now()
WHERE last4 !~ '^[0-9]{4}$';

ALTER TABLE public.accounts
    DROP CONSTRAINT accounts_color_check,
    DROP CONSTRAINT accounts_institution_check,
    DROP CONSTRAINT accounts_last4_check,
    ALTER COLUMN institution DROP DEFAULT,
    ALTER COLUMN last4 DROP DEFAULT,
    DROP COLUMN color;

ALTER TABLE public.accounts
    ADD CONSTRAINT accounts_institution_check
        CHECK (btrim(institution) <> ''),
    ADD CONSTRAINT accounts_last4_check
        CHECK (last4 ~ '^[0-9]{4}$');
