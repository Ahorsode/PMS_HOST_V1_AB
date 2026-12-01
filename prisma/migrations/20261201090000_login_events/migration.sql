-- One row per successful sign-in, kept for the admin usage counts (sign-ins in
-- the last 1, 7 and 30 days). Separate from "sessions" because session rows are
-- deleted when a team member's access changes, which would lose the history.
-- Additive: no existing table changes.
CREATE TABLE IF NOT EXISTS "login_events" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "user_id" TEXT,
    "logged_in_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "login_events_logged_in_at_idx" ON "login_events"("logged_in_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'login_events_user_id_fkey') THEN
    -- A deleted account's past sign-ins still count toward the totals.
    ALTER TABLE "login_events" ADD CONSTRAINT "login_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Start with the sign-ins already recorded in "sessions" (last 30 days is all
-- the page shows). Only runs while the table is still empty.
INSERT INTO "login_events" ("user_id", "logged_in_at")
SELECT "user_id", "login_time"
FROM "sessions"
WHERE "login_time" >= CURRENT_TIMESTAMP - INTERVAL '30 days'
  AND NOT EXISTS (SELECT 1 FROM "login_events");

-- Server-side only: no access through the public Supabase API.
ALTER TABLE "login_events" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "login_events" FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "login_events" FROM authenticated;
  END IF;
END $$;
