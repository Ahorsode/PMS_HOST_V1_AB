'use client'

import { useState } from 'react'
import { signIn } from 'next-auth/react'
import { MonitorCheck } from 'lucide-react'
import GoogleButton from '@/components/auth/GoogleButton'
import { Button, FormError } from '@/components/ui/form'
import type { ConnectRequest } from '@/lib/desktop/browser-sign-in'
import { connectComputer } from './actions'

/**
 * Asks before a computer gets into the account. Nothing happens on its own: a
 * link from someone else must not connect anything without a click here.
 */
export function ConnectComputer({ request, person }: { request: ConnectRequest; person: { name: string; email: string } | null }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const google = () => {
    setBusy(true)
    // Google asks which account to use, and sends the browser back to this page.
    void signIn('google', { callbackUrl: window.location.href }, { prompt: 'select_account' })
  }

  if (!person) {
    return <GoogleButton onClick={google} label="Continue with Google" disabled={busy} />
  }

  const connect = async () => {
    setBusy(true)
    setError('')
    const answer = await connectComputer(request).catch(() => ({ error: 'Something went wrong. Please try again.' }))
    if ('url' in answer) {
      window.location.assign(answer.url)
      return
    }
    setError(answer.error)
    setBusy(false)
  }

  return (
    <div className="space-y-5">
      <FormError>{error}</FormError>
      <div className="flex items-start gap-3 text-[15px] leading-6 text-fg-2">
        <MonitorCheck className="mt-0.5 h-5 w-5 shrink-0 text-accent" strokeWidth={1.75} aria-hidden="true" />
        <p>
          {request.name ? <strong className="font-medium text-fg">{request.name}</strong> : 'This computer'} will be signed in as{' '}
          <strong className="font-medium text-fg">{person.email || person.name}</strong>. Only go on if you just chose Continue with Google in the
          app on this computer.
        </p>
      </div>
      <Button type="button" variant="accent" onClick={connect} isLoading={busy} loadingText="Connecting" className="min-h-11 w-full">
        Connect
      </Button>
      <Button type="button" variant="outline" onClick={google} disabled={busy} className="min-h-11 w-full">
        Use another Google account
      </Button>
    </div>
  )
}
