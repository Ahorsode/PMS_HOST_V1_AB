import { z } from 'zod'
import { DesktopApiError, desktopRoute, json, limit, readBody } from '@/lib/desktop/http'
import { accessibleFarms, describeAccount, rotateRefreshToken } from '@/lib/desktop/session'
import { getRateLimitIp } from '@/lib/performance/rate-limit'

const Body = z.object({ refreshToken: z.string().min(20).max(200) })

export const POST = desktopRoute(async (req) => {
  await limit('desktop.refresh', { ip: getRateLimitIp(req) })
  const { refreshToken } = await readBody(req, Body)
  const { user, device, tokens } = await rotateRefreshToken(refreshToken)
  const farms = await accessibleFarms(user.id)
  if (farms.length === 0) {
    throw new DesktopApiError(403, 'NO_FARM', 'You no longer have access to any farm')
  }
  return json({ ...tokens, ...(await describeAccount(user.id, device, farms)) })
})
