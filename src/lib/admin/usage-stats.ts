// Totals for the admin Usage page: how often people sign in and how many farm
// records they enter. Counts only, across every account (owners, managers and
// staff); no names and no breakdown by record type. Callers check permission first.
import prisma from '@/lib/db'

const DAY_MS = 24 * 60 * 60 * 1000

export const USAGE_WINDOWS = [
  { days: 1, label: 'Last 24 hours' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
] as const

export type UsageWindowDays = (typeof USAGE_WINDOWS)[number]['days']

export type UsageCounts = {
  /** Successful sign-ins, counting every sign-in (one person can sign in many times). */
  logins: number
  /** Different accounts that signed in at least once. */
  accounts: number
  /** Farm records entered: feeding, eggs, deaths, weights, sales and expenses. */
  records: number
}

export type UsageStats = { generatedAt: string; windows: Record<UsageWindowDays, UsageCounts> }

type Row = {
  logins_1: bigint
  logins_7: bigint
  logins_30: bigint
  accounts_1: bigint
  accounts_7: bigint
  accounts_30: bigint
  records_1: bigint
  records_7: bigint
  records_30: bigint
}

export async function getUsageStats(now = new Date()): Promise<UsageStats> {
  const since1 = new Date(now.getTime() - DAY_MS)
  const since7 = new Date(now.getTime() - 7 * DAY_MS)
  const since30 = new Date(now.getTime() - 30 * DAY_MS)

  // One round trip. Feeding logs have no created-at column, so their log date
  // stands in (it defaults to when the entry was made).
  const [row] = await prisma.$queryRaw<Row[]>`
    WITH logins AS (
      SELECT "user_id", "logged_in_at" AS at
      FROM "login_events"
      WHERE "logged_in_at" >= ${since30} AND "logged_in_at" <= ${now}
    ),
    records AS (
      SELECT "log_date" AS at FROM "daily_feeding_logs" WHERE "log_date" >= ${since30} AND "log_date" <= ${now}
      UNION ALL SELECT "createdAt" FROM "egg_production" WHERE "createdAt" >= ${since30} AND "createdAt" <= ${now}
      UNION ALL SELECT "createdAt" FROM "mortality" WHERE "createdAt" >= ${since30} AND "createdAt" <= ${now}
      UNION ALL SELECT "createdAt" FROM "weight_records" WHERE "createdAt" >= ${since30} AND "createdAt" <= ${now}
      UNION ALL SELECT "createdAt" FROM "sales" WHERE "createdAt" >= ${since30} AND "createdAt" <= ${now}
      UNION ALL SELECT "created_at" FROM "expenses" WHERE "created_at" >= ${since30} AND "created_at" <= ${now}
    )
    SELECT
      (SELECT count(*) FROM logins WHERE at >= ${since1}) AS logins_1,
      (SELECT count(*) FROM logins WHERE at >= ${since7}) AS logins_7,
      (SELECT count(*) FROM logins) AS logins_30,
      (SELECT count(DISTINCT "user_id") FROM logins WHERE at >= ${since1}) AS accounts_1,
      (SELECT count(DISTINCT "user_id") FROM logins WHERE at >= ${since7}) AS accounts_7,
      (SELECT count(DISTINCT "user_id") FROM logins) AS accounts_30,
      (SELECT count(*) FROM records WHERE at >= ${since1}) AS records_1,
      (SELECT count(*) FROM records WHERE at >= ${since7}) AS records_7,
      (SELECT count(*) FROM records) AS records_30
  `

  const counts = (days: UsageWindowDays): UsageCounts => ({
    logins: Number(row?.[`logins_${days}`] ?? 0),
    accounts: Number(row?.[`accounts_${days}`] ?? 0),
    records: Number(row?.[`records_${days}`] ?? 0),
  })

  return { generatedAt: now.toISOString(), windows: { 1: counts(1), 7: counts(7), 30: counts(30) } }
}
