-- +goose Up
CREATE TABLE public.agent_change_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    source text NOT NULL CHECK (source IN ('mcp', 'app_agent')),
    tool text NOT NULL CHECK (btrim(tool) <> ''),
    entity_type text NOT NULL CHECK (btrim(entity_type) <> ''),
    entity_id uuid NOT NULL,
    before jsonb,
    after jsonb,
    idempotency_key text,
    undone_at timestamptz,
    undo_of uuid,

    CHECK (before IS NOT NULL OR after IS NOT NULL),
    UNIQUE (user_id, id),
    FOREIGN KEY (user_id, undo_of)
        REFERENCES public.agent_change_log (user_id, id) ON DELETE SET NULL (undo_of)
);

CREATE INDEX agent_change_log_user_created_idx
    ON public.agent_change_log (user_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX agent_change_log_idempotency_idx
    ON public.agent_change_log (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX agent_change_log_undo_of_idx
    ON public.agent_change_log (user_id, undo_of)
    WHERE undo_of IS NOT NULL;

ALTER TABLE public.agent_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_change_log FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.agent_change_log FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.agent_change_log TO budg_api;

CREATE POLICY agent_change_log_user_scoped ON public.agent_change_log
    FOR ALL
    TO budg_api
    USING (user_id::text = current_setting('app.user_id', true))
    WITH CHECK (user_id::text = current_setting('app.user_id', true));

-- +goose Down
DROP TABLE public.agent_change_log;
