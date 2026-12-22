import type { Metadata } from 'next'
import { FormNote } from '@/components/ui/form'
import { AuthShell } from '@/components/auth/AuthShell'
import { getSession } from '@/lib/auth/auth-utils'
import { ConnectRequest } from '@/lib/desktop/browser-sign-in'
import { ConnectComputer } from './ConnectComputer'

export const metadata: Metadata = { title: 'Connect a computer', robots: { index: false }, referrer: 'no-referrer' }

/** Opened by "Continue with Google" in the desktop app; see docs/desktop-sync.md. */
export default async function ConnectComputerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const request = ConnectRequest.safeParse(await searchParams)
  if (!request.success) {
    return (
      <AuthShell title="Connect a computer">
        <FormNote tone="warning">This link is not complete. Open Poultry Ledger on your computer and choose Continue with Google again.</FormNote>
      </AuthShell>
    )
  }
  const user = (await getSession())?.user as { name?: string | null; email?: string | null; securityInvalidated?: boolean } | undefined
  const signedIn = user && !user.securityInvalidated ? { name: user.name ?? '', email: user.email ?? '' } : null
  return (
    <AuthShell
      title="Connect this computer"
      subtitle={signedIn ? 'Open your farm in the Poultry Ledger app' : 'Sign in to open your farm in the Poultry Ledger app'}
    >
      <ConnectComputer request={request.data} person={signedIn} />
    </AuthShell>
  )
}
