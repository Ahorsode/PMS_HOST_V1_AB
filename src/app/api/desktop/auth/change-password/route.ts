import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { passwordPolicyError } from '@/lib/auth/password-policy'
import prisma from '@/lib/db'
import { DesktopApiError, desktopRoute, json, limit, readBody } from '@/lib/desktop/http'
import { issueTokens, requireDesktopUser } from '@/lib/desktop/session'

const Body = z.object({ newPassword: z.string().max(200) })

/** First sign-in with an invite code: the person picks their own password, as on the web. */
export const POST = desktopRoute(async (req) => {
  const { claims, userId, device } = await requireDesktopUser(req, { allowPasswordChange: true })
  await limit('auth.signin', { userId }, 'desktop-change-password')
  if (!claims.mcp) {
    throw new DesktopApiError(403, 'INVALID_REQUEST', 'Change your password on the website')
  }
  const { newPassword } = await readBody(req, Body)
  const problem = passwordPolicyError(newPassword)
  if (problem) throw new DesktopApiError(400, 'PASSWORD_REJECTED', problem)

  // Only while a password is still owed, so a second use of the token cannot replace it.
  const changed = await prisma.user.updateMany({
    where: { id: userId, mustChangePassword: true },
    data: { password: await bcrypt.hash(newPassword, 10), mustChangePassword: false },
  })
  if (changed.count === 0) throw new DesktopApiError(401, 'SIGNED_OUT', 'You have been signed out. Sign in again.')

  await prisma.deviceRefreshToken.updateMany({ where: { familyId: claims.fam, revokedAt: null }, data: { revokedAt: new Date() } })
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } })
  return json(await issueTokens(user, device.id))
})
