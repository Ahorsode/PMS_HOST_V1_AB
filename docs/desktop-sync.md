# Desktop sync

How the offline desktop app (its own repository, `PoultryledgerRust_Desktop`) signs in and exchanges
records with this app. The desktop works from its own database and talks only to `/api/desktop/*`.

## Switching it on

1. Set `DESKTOP_JWT_SECRET` and `DESKTOP_LICENSE_SIGNING_KEY` (see `.env.example`). Without them sign-in answers
   503 `NOT_CONFIGURED`; nothing else in the app is affected.
2. Deploy. The production build applies migration `20261222120000_desktop_sync`: new tables, and a trigger on each
   of the 28 synced tables. No existing table gets a column. Existing records are listed in the change log once,
   which briefly locks each table; do it at a quiet time.
3. Build the matching public key into the desktop app:
   `openssl pkey -inform DER -in key.der -pubout -outform DER | base64 -w0`

To undo: drop the `record_sync_change` triggers and `record_sync_person`, then the five new tables. The records
themselves are never touched.

## Endpoints

| Endpoint | What it does |
|---|---|
| `GET health` | Whether the server can be reached |
| `POST auth/login` | Email or phone, password (or invite code) and hardware id → access token (15 min), refresh token (30 days), farms with role, permissions and a signed licence each |
| `POST auth/refresh` | New tokens for a refresh token; refused after a password change or for a switched-off computer |
| `POST auth/logout` | Ends the sign-in |
| `POST auth/exchange` | Ends a sign-in through the browser: the one-time code and its secret → the same answer as `login` |
| `POST auth/change-password` | First sign-in with an invite code |
| `GET sync/bootstrap`, `GET sync/pull` | `?farmId&cursor&limit` → `{ changes, nextCursor, hasMore, reset }` |
| `POST sync/push` | `{ farmId, mutations: [{ mutationId, name, args, clientCreatedAt }] }` → a result for each |

Failures are `{ error: { code, message } }`. The codes are in `src/lib/desktop/http.ts`.

## Continue with Google

The app opens `/connect-computer` in the person's own browser. They sign in with Google as on the website and choose
Connect; the browser then takes a one-time code to the app, which listens on `127.0.0.1` while it waits. No other
Google client or setting is needed.

- The code works once, for two minutes, and only together with the secret (PKCE) of the app that asked.
- The address it goes to is always the person's own computer; a link cannot choose another.
- Nothing is connected without the click, so a link from someone else does no harm by itself.

## Rules worth knowing

- **Change log.** Triggers write each record's latest change to `sync_changes`. It is a table of its own because a
  `BIGINT` column on the synced tables would come back from every Prisma query and break pages that send rows to
  the browser.
- **Order.** Changes are read by transaction id, then sequence, and only from transactions older than any still
  running. With a sequence alone, a slow save could finish behind a cursor that had already passed it.
- **What is sent.** Only the tables and columns in `src/lib/desktop/sync-tables.ts`, filtered by the person's
  current permissions. When those change, the cursor no longer matches and the answer says `reset: true`: the
  desktop drops its synced rows and takes the farm from the start.
- **Pushes.** `mutationId` makes a push safe to repeat. A refused change is recorded and the rest go on. Each outcome is also in the change log (table
  `sync_mutations`, only for the computer that sent it), written in the transaction that applied the change: a desktop
  that pulls it knows it has the effects too. `stopped`
  means the remaining ones were not tried: `UNSUPPORTED` (the server does not know that change yet) or `RETRY`.
- **Same code as the web.** All 49 kinds of change are in `src/lib/desktop/mutations.ts`. Houses and flocks call
  `src/lib/services`, as the web's actions do. The rest run the web's own server action inside a scope
  (`src/lib/desktop/action-scope.ts`): there `getAuthContext()` is the desktop's person, `@/lib/db-scoped` is one shared
  transaction, and new records get the ids the desktop gave them. So a change to an action applies to both.
- **An action used by the desktop** must import the database from `@/lib/db-scoped`, not `@/lib/db`, and must not write any
  other way (`createExpense` skips its Supabase client in a scope). `actionTime()` is when the change was made.
- **Ownership comes first.** Before an action runs, every record the change names is looked up on the person's farm.
- **A large backlog** is answered in parts: a push stops after 35 seconds and the desktop sends the rest.
- **Rebuilding the database from a dump** restarts transaction ids. The first pull notices, resets the clock and
  every desktop loads its farm again. `SELECT reset_sync_clock()` does the same by hand.

## A new column or table

Add it to `sync-tables.ts` and to the desktop's schema. A new table also needs the trigger and a one-time listing
of its records, as in the migration.

## A new kind of change

Add it to `MUTATIONS` with a schema of exactly the fields the desktop sends, and to `pointingAt` or `plain` in
`sync.db.test.ts`, which fail until every kind is tried against another farm and by staff without rights.

## Tests

`src/lib/desktop/__tests__/sync.db.test.ts` needs a real, **throwaway** Postgres; without one it is skipped.
CI runs it. By hand:

```bash
createdb pl_sync && psql pl_sync -c 'CREATE SEQUENCE order_invoice_number_seq'
export DATABASE_URL=postgresql://localhost/pl_sync DIRECT_URL=postgresql://localhost/pl_sync
npx prisma db push && psql pl_sync -v ON_ERROR_STOP=1 -f prisma/migrations/20261222120000_desktop_sync/migration.sql
SYNC_TEST_DATABASE_URL=$DATABASE_URL npx vitest run src/lib/desktop
```
