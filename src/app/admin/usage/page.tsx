import type { Metadata } from 'next'
import { requirePaymentAdminPage } from '@/lib/admin/admin-auth'
import { getUsageStats, USAGE_WINDOWS, type UsageCounts } from '@/lib/admin/usage-stats'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Usage | Poultry Ledger Admin',
  description: 'How many sign-ins and farm records there were in the last day, week and month.',
}

const METRICS: { key: keyof UsageCounts; label: string; hint: string }[] = [
  { key: 'logins', label: 'Sign-ins', hint: 'Every sign-in counts, including repeat ones' },
  { key: 'accounts', label: 'Accounts signed in', hint: 'Different people who signed in at least once' },
  { key: 'records', label: 'Records logged', hint: 'Feeding, eggs, deaths, weights, sales and expenses' },
]

const formatCount = (value: number) => value.toLocaleString('en-GH')

export default async function AdminUsagePage() {
  await requirePaymentAdminPage()
  const stats = await getUsageStats()
  const checkedAt = new Intl.DateTimeFormat('en-GH', { hour: '2-digit', minute: '2-digit' }).format(new Date(stats.generatedAt))

  return (
    <div className="min-h-screen bg-zinc-950 px-4 py-6 text-white sm:px-8">
      <div className="mx-auto max-w-5xl space-y-5">
        <header>
          <h1 className="text-2xl font-bold tracking-normal">Usage</h1>
          <p className="mt-2 text-sm text-zinc-400">
            Totals across all farms and every account: owners, managers and staff. Counted at {checkedAt}; reload to update.
          </p>
        </header>

        <div className="grid gap-4 md:grid-cols-3">
          {USAGE_WINDOWS.map((window) => {
            const counts = stats.windows[window.days]
            return (
              <section key={window.days} className="rounded-lg border border-zinc-800 bg-zinc-900/40" aria-labelledby={`usage-${window.days}`}>
                <h2 id={`usage-${window.days}`} className="border-b border-zinc-800 px-5 py-3 text-sm font-semibold text-white">
                  {window.label}
                </h2>
                <dl className="divide-y divide-zinc-800">
                  {METRICS.map((metric) => (
                    <div key={metric.key} className="px-5 py-4">
                      <dt className="text-sm font-medium text-zinc-400">{metric.label}</dt>
                      <dd className="mt-1 text-3xl font-bold tabular-nums text-white">{formatCount(counts[metric.key])}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )
          })}
        </div>

        <ul className="space-y-1 text-xs text-zinc-500">
          {METRICS.map((metric) => (
            <li key={metric.key}>
              <span className="font-semibold text-zinc-400">{metric.label}:</span> {metric.hint}.
            </li>
          ))}
          <li>Sign-ins from the web app, desktop and mobile all count. Admin console sign-ins do not.</li>
        </ul>
      </div>
    </div>
  )
}
