import { z } from 'zod'
import { loginWithPassword } from '@/lib/auth/password-login'
import { DesktopApiError, desktopRoute, json, readBody } from '@/lib/desktop/http'
import { openDesktopSession } from '@/lib/desktop/session'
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

  return json(await openDesktopSession(login.user, body))
})
