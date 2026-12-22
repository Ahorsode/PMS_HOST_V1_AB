import { z } from 'zod'
import { redeemSignInCode } from '@/lib/desktop/browser-sign-in'
import { desktopRoute, json, limit, readBody } from '@/lib/desktop/http'
import { openDesktopSession } from '@/lib/desktop/session'
import { getRateLimitIp } from '@/lib/performance/rate-limit'

const Body = z.object({
  code: z.string().min(20).max(100),
  verifier: z.string().min(43).max(128),
  hardwareId: z.string().trim().min(6).max(200),
  deviceName: z.string().trim().max(100).optional(),
})

/** Ends a sign-in through the browser: the code from /connect-computer for a session. */
export const POST = desktopRoute(async (req) => {
  await limit('auth.signin', { ip: getRateLimitIp(req) }, 'desktop-exchange')
  const body = await readBody(req, Body)
  return json(await openDesktopSession(await redeemSignInCode(body.code, body.verifier), body))
})
