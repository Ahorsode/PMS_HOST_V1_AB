import { z } from 'zod'
import { desktopRoute, json, limit, readBody } from '@/lib/desktop/http'
import { revokeByRefreshToken } from '@/lib/desktop/session'
import { getRateLimitIp } from '@/lib/performance/rate-limit'

const Body = z.object({ refreshToken: z.string().min(20).max(200) })

/** Always succeeds, so it never tells whether a token existed. */
export const POST = desktopRoute(async (req) => {
  await limit('desktop.refresh', { ip: getRateLimitIp(req) }, 'logout')
  await revokeByRefreshToken((await readBody(req, Body)).refreshToken)
  return json({ ok: true })
})
