import prisma from '@/lib/db'
import { acceptPendingInvitationForUser, findUserByLoginIdentifier, normalizePhoneNumber } from '@/lib/auth/auth-utils'
import { checkLoginSecret } from '@/lib/auth/login-credentials'
import { checkRateLimit } from '@/lib/performance/rate-limit'

type LoginUser = NonNullable<Awaited<ReturnType<typeof findUserByLoginIdentifier>>>

export type PasswordLogin =
  | { ok: true; user: LoginUser; activeFarmId: string | undefined }
  | { ok: false; reason: 'rate_limited' | 'not_found' | 'no_password' | 'invite_code_expired' | 'wrong_password' }

/**
 * Signs someone in with their email or phone and password (or one-time invite
 * code). Used by the web's credentials provider and the desktop app, so both
 * follow the same limits and invite rules.
 */
export async function loginWithPassword(input: { identifier: string; password: string; ip: string }): Promise<PasswordLogin> {
  const { ip, password } = input
  let { identifier } = input

  // ── Rate-limit check (brute-force protection) ─────────────────────
  const rl = await checkRateLimit({ policy: 'auth.signin', ip })
  if (!rl.ok) {
    console.warn('[auth] credentials signin rate-limited', { ip })
    return { ok: false, reason: 'rate_limited' }
  }

  // If it's not an email, normalize it as a phone number
  if (!identifier.includes('@')) {
    identifier = normalizePhoneNumber(identifier) || identifier
  }

  // Per-account limit as well as per-IP (SEC-11), so guessing one
  // account's password from many IPs is also slowed down.
  const accountLimit = await checkRateLimit({
    policy: 'auth.signin',
    scope: 'account',
    userId: identifier.trim().toLowerCase(),
  })
  if (!accountLimit.ok) {
    console.warn('[auth] credentials signin rate-limited for account')
    return { ok: false, reason: 'rate_limited' }
  }

  const user = await findUserByLoginIdentifier(identifier)

  if (!user || !user.password) {
    console.warn('[auth] credentials signin failed: user not found or no password', {
      identifier: identifier.includes('@') ? identifier : '[phone]',
    })
    return { ok: false, reason: user ? 'no_password' : 'not_found' }
  }

  const check = await checkLoginSecret(user, password)
  if (!check.ok) {
    console.warn('[auth] credentials signin failed', {
      reason: check.reason,
      identifier: identifier.includes('@') ? identifier : '[phone]',
    })
    return { ok: false, reason: check.reason }
  }

  // Invite codes work once: the user must now choose their own password.
  if (check.usedInviteCode) {
    await prisma.user.update({
      where: { id: user.id },
      data: { inviteCodeExpiresAt: new Date() },
    })
  }

  const acceptedFarmId = await acceptPendingInvitationForUser(user.id)
  const membership = await prisma.farmMember.findFirst({
    where: { userId: user.id },
  })

  return { ok: true, user, activeFarmId: membership?.farmId ?? acceptedFarmId ?? undefined }
}
