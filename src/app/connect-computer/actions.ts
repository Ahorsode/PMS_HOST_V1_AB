'use server'

import { getSession } from '@/lib/auth/auth-utils'
import { ConnectRequest, createSignInCode } from '@/lib/desktop/browser-sign-in'
import { checkRateLimit } from '@/lib/performance/rate-limit'

/** After "Connect": where to send the browser so that the desktop gets its code. */
export async function connectComputer(request: unknown): Promise<{ url: string } | { error: string }> {
  const user = (await getSession())?.user as { id?: string; mustChangePassword?: boolean; securityInvalidated?: boolean } | undefined
  if (!user?.id || user.mustChangePassword || user.securityInvalidated) return { error: 'Sign in again' }

  const parsed = ConnectRequest.safeParse(request)
  if (!parsed.success) return { error: 'This link is not complete. Start again from the app.' }

  const limit = await checkRateLimit({ policy: 'auth.signin', scope: 'connect-computer', userId: user.id })
  if (!limit.ok) return { error: 'Too many tries. Wait a few minutes and try again.' }
  return { url: await createSignInCode(user.id, parsed.data) }
}
