-- Desktop sync: a change log filled by triggers, idempotent pushes and rotating
-- refresh tokens. Additive only: no existing table gets a column or loses data.
--
-- The change log is a separate table, not a column on each synced table: a new
-- BIGINT column would come back from every Prisma query and break pages that
-- pass rows to the browser as JSON.

CREATE SEQUENCE IF NOT EXISTS public.sync_version_seq;

-- One row per synced record: its latest change. deleted_at marks a tombstone.
-- Readers order by (sync_xid, sync_version) and only read transactions older
-- than every one still running. A sequence alone is handed out before commit,
-- so a slow transaction could finish behind a cursor that already passed it.
CREATE TABLE IF NOT EXISTS public.sync_changes (
  "table_name"   TEXT NOT NULL,
  "row_id"       TEXT NOT NULL,
  "farm_id"      TEXT NOT NULL,
  "sync_xid"     BIGINT NOT NULL,
  "sync_version" BIGINT NOT NULL,
  "deleted_at"   TIMESTAMP(3),
  CONSTRAINT "sync_changes_pkey" PRIMARY KEY ("table_name", "row_id")
);
CREATE INDEX IF NOT EXISTS "sync_changes_farm_id_sync_xid_sync_version_idx"
  ON public.sync_changes ("farm_id", "sync_xid", "sync_version");

-- Transaction ids start again when a database is rebuilt from a dump. Raising
-- the epoch tells every desktop to load its farm again.
CREATE TABLE IF NOT EXISTS public.sync_meta (
  "id"    INTEGER NOT NULL DEFAULT 1,
  "epoch" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "sync_meta_pkey" PRIMARY KEY ("id")
);
INSERT INTO public.sync_meta ("id", "epoch") VALUES (1, 1) ON CONFLICT DO NOTHING;

-- What each pushed mutation came to, so sending it twice applies it once.
CREATE TABLE IF NOT EXISTS public.sync_mutations (
  "mutation_id"       TEXT NOT NULL,
  "device_id"         TEXT NOT NULL,
  "user_id"           TEXT NOT NULL,
  "farm_id"           TEXT NOT NULL,
  "name"              TEXT NOT NULL,
  "status"            TEXT NOT NULL,
  "result_json"       JSONB,
  "client_created_at" TIMESTAMP(3),
  "received_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "applied_at"        TIMESTAMP(3),
  CONSTRAINT "sync_mutations_pkey" PRIMARY KEY ("mutation_id")
);
CREATE INDEX IF NOT EXISTS "sync_mutations_farm_id_received_at_idx"
  ON public.sync_mutations ("farm_id", "received_at");

-- Only the SHA-256 of a refresh token is stored.
CREATE TABLE IF NOT EXISTS public.device_refresh_tokens (
  "id"                   TEXT NOT NULL,
  "token_hash"           TEXT NOT NULL,
  "family_id"            TEXT NOT NULL,
  "device_id"            UUID NOT NULL,
  "user_id"              TEXT NOT NULL,
  "password_fingerprint" TEXT NOT NULL,
  "session_version"      INTEGER NOT NULL,
  "rotated_from"         TEXT,
  "rotated_at"           TIMESTAMP(3),
  "revoked_at"           TIMESTAMP(3),
  "expires_at"           TIMESTAMP(3) NOT NULL,
  "created_at"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "device_refresh_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "device_refresh_tokens_token_hash_key" ON public.device_refresh_tokens ("token_hash");
CREATE INDEX IF NOT EXISTS "device_refresh_tokens_family_id_idx" ON public.device_refresh_tokens ("family_id");
CREATE INDEX IF NOT EXISTS "device_refresh_tokens_device_id_idx" ON public.device_refresh_tokens ("device_id");
CREATE INDEX IF NOT EXISTS "device_refresh_tokens_user_id_idx" ON public.device_refresh_tokens ("user_id");
DO $$ BEGIN
  ALTER TABLE public.device_refresh_tokens ADD CONSTRAINT "device_refresh_tokens_device_id_fkey"
    FOREIGN KEY ("device_id") REFERENCES public.device_registrations ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE public.device_refresh_tokens ADD CONSTRAINT "device_refresh_tokens_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES public.users ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Signing in through the browser: the website gives a code that works once, for
-- two minutes, and only for the computer that asked (PKCE).
CREATE TABLE IF NOT EXISTS public.desktop_sign_in_codes (
  "code_hash"  TEXT NOT NULL,
  "user_id"    TEXT NOT NULL,
  "challenge"  TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "used_at"    TIMESTAMP(3),
  CONSTRAINT "desktop_sign_in_codes_pkey" PRIMARY KEY ("code_hash")
);
CREATE INDEX IF NOT EXISTS "desktop_sign_in_codes_user_id_idx" ON public.desktop_sign_in_codes ("user_id");
DO $$ BEGIN
  ALTER TABLE public.desktop_sign_in_codes ADD CONSTRAINT "desktop_sign_in_codes_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES public.users ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Server only. The web connects as the owner, which row security does not limit;
-- the Supabase client roles get nothing.
ALTER TABLE public.sync_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.desktop_sign_in_codes ENABLE ROW LEVEL SECURITY;

-- Notes one change. Arguments: the farm id column; or, for a table without
-- one, its parent's key column, the parent table and the parent's farm column.
-- SECURITY DEFINER because the phone app writes these tables as "authenticated".
CREATE OR REPLACE FUNCTION public.record_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row  JSONB;
  v_farm TEXT;
  v_id   TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := to_jsonb(OLD);
  ELSE
    v_row := to_jsonb(NEW);
    IF TG_OP = 'UPDATE' AND v_row = to_jsonb(OLD) THEN
      RETURN NULL;
    END IF;
  END IF;

  v_id := coalesce(v_row ->> 'id', v_row ->> 'mutation_id');
  IF TG_NARGS = 1 THEN
    v_farm := v_row ->> TG_ARGV[0];
  ELSE
    EXECUTE format('SELECT %I FROM public.%I WHERE id = $1', TG_ARGV[2], TG_ARGV[1])
      INTO v_farm USING v_row ->> TG_ARGV[0];
  END IF;
  -- A parent deleted in the same statement is already gone; the log still knows the farm.
  IF v_farm IS NULL THEN
    SELECT c.farm_id INTO v_farm FROM public.sync_changes c
    WHERE c.table_name = TG_TABLE_NAME AND c.row_id = v_id;
  END IF;
  IF v_farm IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.sync_changes AS c (table_name, row_id, farm_id, sync_xid, sync_version, deleted_at)
  VALUES (
    TG_TABLE_NAME,
    v_id,
    v_farm,
    pg_current_xact_id()::text::bigint,
    nextval('public.sync_version_seq'),
    CASE WHEN TG_OP = 'DELETE' THEN timezone('utc', now()) END
  )
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    farm_id = EXCLUDED.farm_id,
    sync_xid = EXCLUDED.sync_xid,
    sync_version = EXCLUDED.sync_version,
    deleted_at = EXCLUDED.deleted_at;
  RETURN NULL;
END;
$$;

-- People are sent along with their membership and with the farm they own, so a
-- changed name or phone number marks those again.
CREATE OR REPLACE FUNCTION public.record_sync_person()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.sync_changes c SET
    sync_xid = pg_current_xact_id()::text::bigint,
    sync_version = nextval('public.sync_version_seq')
  WHERE (c.table_name = 'farm_members' AND c.row_id IN (SELECT m.id FROM public.farm_members m WHERE m."userId" = NEW.id))
     OR (c.table_name = 'farms' AND c.row_id IN (SELECT f.id FROM public.farms f WHERE f."userId" = NEW.id));
  RETURN NULL;
END;
$$;

-- After a rebuild from a dump, old transaction ids can be ahead of new ones.
CREATE OR REPLACE FUNCTION public.reset_sync_clock()
RETURNS void
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  UPDATE public.sync_changes SET sync_xid = 1;
  UPDATE public.sync_meta SET epoch = epoch + 1 WHERE id = 1;
$$;

DO $$
DECLARE
  t RECORD;
  v_args TEXT;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('farms', 'id', NULL, NULL),
      ('farm_members', 'farmId', NULL, NULL),
      ('user_permissions', 'farm_id', NULL, NULL),
      ('farm_settings', 'farmId', NULL, NULL),
      ('sales_settings', 'farm_id', NULL, NULL),
      ('houses', 'farmId', NULL, NULL),
      ('batches', 'farmId', NULL, NULL),
      ('isolation_rooms', 'farmId', NULL, NULL),
      ('mortality', 'farmId', NULL, NULL),
      ('egg_categories', 'farmId', NULL, NULL),
      ('egg_production', 'farmId', NULL, NULL),
      ('inventory', 'farmId', NULL, NULL),
      ('feed_formulations', 'farmId', NULL, NULL),
      ('feed_formulation_ingredients', 'formulationId', 'feed_formulations', 'farmId'),
      ('daily_feeding_logs', 'farmId', NULL, NULL),
      ('weight_records', 'farmId', NULL, NULL),
      ('vaccination_schedules', 'farmId', NULL, NULL),
      ('medication_schedules', 'farmId', NULL, NULL),
      ('customers', 'farmId', NULL, NULL),
      ('suppliers', 'farmId', NULL, NULL),
      ('orders', 'farmId', NULL, NULL),
      ('order_items', 'orderId', 'orders', 'farmId'),
      ('order_item_batch_allocations', 'farm_id', NULL, NULL),
      ('expenses', 'farmId', NULL, NULL),
      ('expense_allocations', 'farm_id', NULL, NULL),
      ('financial_transactions', 'farm_id', NULL, NULL),
      ('audit_logs', 'farm_id', NULL, NULL),
      ('delete_logs', 'farm_id', NULL, NULL)
    ) AS v (tbl, key_col, parent, parent_farm)
  LOOP
    v_args := quote_literal(t.key_col);
    IF t.parent IS NOT NULL THEN
      v_args := v_args || ', ' || quote_literal(t.parent) || ', ' || quote_literal(t.parent_farm);
    END IF;

    EXECUTE format('DROP TRIGGER IF EXISTS record_sync_change ON public.%I', t.tbl);
    EXECUTE format(
      'CREATE TRIGGER record_sync_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
       FOR EACH ROW EXECUTE FUNCTION public.record_sync_change(%s)', t.tbl, v_args);

    -- Records that already exist. The triggers above are in place first, so
    -- nothing saved while this runs is missed.
    IF t.parent IS NULL THEN
      EXECUTE format(
        'INSERT INTO public.sync_changes (table_name, row_id, farm_id, sync_xid, sync_version)
         SELECT %L, r.id, r.%I, 1, nextval(''public.sync_version_seq'') FROM public.%I r
         WHERE r.%I IS NOT NULL ON CONFLICT DO NOTHING', t.tbl, t.key_col, t.tbl, t.key_col);
    ELSE
      EXECUTE format(
        'INSERT INTO public.sync_changes (table_name, row_id, farm_id, sync_xid, sync_version)
         SELECT %L, r.id, p.%I, 1, nextval(''public.sync_version_seq'')
         FROM public.%I r JOIN public.%I p ON p.id = r.%I ON CONFLICT DO NOTHING',
        t.tbl, t.parent_farm, t.tbl, t.parent, t.key_col);
    END IF;
  END LOOP;
END $$;

-- A pushed change is logged in the transaction that applies it, so a desktop
-- gets the confirmation together with the change's effects, never before them.
DROP TRIGGER IF EXISTS record_sync_change ON public.sync_mutations;
CREATE TRIGGER record_sync_change
AFTER INSERT ON public.sync_mutations
FOR EACH ROW EXECUTE FUNCTION public.record_sync_change('farm_id');

DROP TRIGGER IF EXISTS record_sync_person ON public.users;
CREATE TRIGGER record_sync_person
AFTER UPDATE OF firstname, surname, middle_name, name, email, phone_number, role ON public.users
FOR EACH ROW EXECUTE FUNCTION public.record_sync_person();

REVOKE ALL ON FUNCTION public.record_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_sync_person() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reset_sync_clock() FROM PUBLIC;
DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.sync_changes, public.sync_meta, public.sync_mutations, public.device_refresh_tokens, public.desktop_sign_in_codes FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.sync_version_seq FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.record_sync_change(), public.record_sync_person(), public.reset_sync_clock() FROM %I', r);
    END IF;
  END LOOP;
END $$;
