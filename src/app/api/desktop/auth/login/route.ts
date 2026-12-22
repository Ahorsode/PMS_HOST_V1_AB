import { z } from 'zod'
import { recordUserSession } from '@/lib/auth/auth-utils'
import { loginWithPassword } from '@/lib/auth/password-login'
import { DesktopApiError, desktopRoute, json, readBody } from '@/lib/desktop/http'
import { accessibleFarms, bindDevice, describeAccount, issueTokens } from '@/lib/desktop/session'
import { getRateLimitIp } from '@/lib/performance/rate-limit'

const Body = z.object({
  identifier: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(200),
  hardwareId: z.string().trim().min(6).max(200),
  deviceName: z.string().trim().max(100).optional(),
})

export const POST = desktopRoute(async (req) => {
  const body = await readBody(req, Body)
  const login = await loginWithPassword({ ...body, ip: getRateLimitIp(req) })
  if (!login.ok) {
    if (login.reason === 'rate_limited') {
      throw new DesktopApiError(429, 'RATE_LIMITED', 'Too many tries. Wait a few minutes and try again.')
    }
    if (login.reason === 'invite_code_expired') {
      throw new DesktopApiError(401, 'INVITE_CODE_EXPIRED', 'This invite code has expired. Ask the farm owner for a new one.')
    }
    throw new DesktopApiError(401, 'INVALID_CREDENTIALS', 'The email, phone number or password is not right')
  }

  const farms = await accessibleFarms(login.user.id)
  if (farms.length === 0) {
    throw new DesktopApiError(403, 'NO_FARM', 'There is no farm you can open. Set one up on the website, or ask the owner about your access.')
  }
  const device = await bindDevice({ ...body, userId: login.user.id, farmIds: farms.map((f) => f.farmId) })
  const account = await describeAccount(login.user.id, device, farms)
  const tokens = await issueTokens(login.user, device.id)
  await recordUserSession(login.user.id, 'Desktop')
  return json({ ...tokens, ...account })
})
