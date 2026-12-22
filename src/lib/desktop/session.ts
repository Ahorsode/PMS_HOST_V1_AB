import { createHash, randomBytes, randomUUID } from 'crypto'
import type { DeviceRegistration } from '@prisma/client'
import prisma from '@/lib/db'
import { loadFarmUser, recordUserSession, resolveFarmRole } from '@/lib/auth/auth-utils'
import { getFarmAccess } from '@/lib/billing/subscription-utils'
import { normalizeHardwareFingerprint } from '@/lib/billing/license-token'
import { ACCESS_TOKEN_SECONDS, createAccessToken, verifyAccessToken } from './access-token'
import { DesktopApiError } from './http'
import { signLicense } from './license-blob'

export const REFRESH_TOKEN_DAYS = 30

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** Changes whenever the password does, without storing anything that helps guess it. */
const passwordFingerprint = (passwordHash: string | null) => sha256(`desktop:${passwordHash ?? ''}`)

const deactivated = () =>
  new DesktopApiError(403, 'DEVICE_DEACTIVATED', 'This computer has been switched off for Poultry Ledger. Contact support.')
const signedOut = () => new DesktopApiError(401, 'SIGNED_OUT', 'You have been signed out. Sign in again.')

/** The farms someone can open on the desktop, with their role on each. */
export async function accessibleFarms(userId: string) {
  const data = await loadFarmUser(userId)
  if (!data) return []
  const ids = [...new Set([...data.farms.map((f) => f.id), ...data.memberships.map((m) => m.farmId)])]
  const roles = await Promise.all(ids.map((id) => resolveFarmRole(userId, data, id)))
  return roles.flatMap((r) => (r.activeFarmId ? [{ ...r, farmId: r.activeFarmId }] : []))
}

/** This computer's registration; a new computer is registered to the person's first farm. */
export async function bindDevice(input: { userId: string; farmIds: string[]; hardwareId: string; deviceName?: string }) {
  const hardwareId = normalizeHardwareFingerprint(input.hardwareId)
  const existing = await prisma.deviceRegistration.findUnique({ where: { hardwareId } })

  if (!existing) {
    return prisma.deviceRegistration.create({
      data: {
        farmId: input.farmIds[0],
        userId: input.userId,
        hardwareId,
        deviceName: input.deviceName,
        deviceType: 'DESKTOP',
      },
    })
  }
  if (!existing.isActive) throw deactivated()
  if (!input.farmIds.includes(existing.farmId)) {
    throw new DesktopApiError(409, 'DEVICE_ON_ANOTHER_FARM', 'This computer is registered to another farm. Contact support to move it.')
  }
  return prisma.deviceRegistration.update({
    where: { id: existing.id },
    data: { lastSync: new Date(), ...(input.deviceName ? { deviceName: input.deviceName } : {}) },
  })
}

type SessionUser = { id: string; password: string | null; sessionVersion: number; mustChangePassword: boolean }

/** The answer to every way of signing in: this computer bound, tokens, and the account. */
export async function openDesktopSession(user: SessionUser, computer: { hardwareId: string; deviceName?: string }) {
  const farms = await accessibleFarms(user.id)
  if (farms.length === 0) {
    throw new DesktopApiError(403, 'NO_FARM', 'There is no farm you can open. Set one up on the website, or ask the owner about your access.')
  }
  const device = await bindDevice({ ...computer, userId: user.id, farmIds: farms.map((f) => f.farmId) })
  const account = await describeAccount(user.id, device, farms)
  const tokens = await issueTokens(user, device.id)
  await recordUserSession(user.id, 'Desktop')
  return { ...tokens, ...account }
}

/** A fresh access token, and a refresh token of which only the hash is kept. */
export async function issueTokens(user: SessionUser, deviceId: string, from?: { id: string; familyId: string }) {
  const refreshToken = randomBytes(32).toString('base64url')
  const familyId = from?.familyId ?? randomUUID()
  await prisma.deviceRefreshToken.create({
    data: {
      tokenHash: sha256(refreshToken),
      familyId,
      deviceId,
      userId: user.id,
      passwordFingerprint: passwordFingerprint(user.password),
      sessionVersion: user.sessionVersion,
      rotatedFrom: from?.id,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_DAYS * 86_400_000),
    },
  })
  return {
    accessToken: createAccessToken({ sub: user.id, did: deviceId, fam: familyId, ...(user.mustChangePassword ? { mcp: true as const } : {}) }),
    expiresIn: ACCESS_TOKEN_SECONDS,
    refreshToken,
  }
}

const revokeFamily = (familyId: string) =>
  prisma.deviceRefreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } })

/**
 * Exchanges a refresh token for new ones. A token works once, except that the
 * latest one before the current may be used again: its answer may have been
 * lost on a bad connection. Using any older one means a copy is about, so the
 * whole sign-in ends.
 */
export async function rotateRefreshToken(refreshToken: string) {
  const token = await prisma.deviceRefreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { device: true, user: true },
  })
  if (!token || token.revokedAt || token.expiresAt <= new Date()) throw signedOut()
  if (!token.device.isActive) {
    await revokeFamily(token.familyId)
    throw deactivated()
  }
  if (token.passwordFingerprint !== passwordFingerprint(token.user.password)) {
    await revokeFamily(token.familyId)
    throw new DesktopApiError(401, 'PASSWORD_CHANGED', 'Your password was changed. Sign in again with the new one.')
  }
  if (token.sessionVersion < token.user.sessionVersion) {
    await revokeFamily(token.familyId)
    throw signedOut()
  }

  const claimed = await prisma.deviceRefreshToken.updateMany({
    where: { id: token.id, rotatedAt: null },
    data: { rotatedAt: new Date() },
  })
  if (claimed.count === 0) {
    const replaced = await prisma.deviceRefreshToken.updateMany({
      where: { rotatedFrom: token.id, rotatedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    if (replaced.count === 0) {
      await revokeFamily(token.familyId)
      throw signedOut()
    }
  }
  return { user: token.user, device: token.device, tokens: await issueTokens(token.user, token.deviceId, token) }
}

export async function revokeByRefreshToken(refreshToken: string) {
  const token = await prisma.deviceRefreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) }, select: { familyId: true } })
  if (token) await revokeFamily(token.familyId)
}

/** Everything the desktop keeps after signing in or refreshing: person, farms, rights and one licence per farm. */
export async function describeAccount(userId: string, device: DeviceRegistration, farms: Awaited<ReturnType<typeof accessibleFarms>>) {
  const [user, details] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, firstname: true, middleName: true, surname: true, name: true, email: true, phoneNumber: true, mustChangePassword: true },
    }),
    prisma.farm.findMany({ where: { id: { in: farms.map((f) => f.farmId) } }, select: { id: true, name: true } }),
  ])
  const issuedAt = new Date().toISOString()
  return {
    user,
    device: { id: device.id, farmId: device.farmId },
    farms: await Promise.all(
      farms.map(async (farm) => {
        const access = await getFarmAccess(farm.farmId)
        return {
          id: farm.farmId,
          name: details.find((d) => d.id === farm.farmId)?.name ?? '',
          role: farm.role,
          isOwner: farm.isFarmOwner,
          permissions: farm.permissions,
          license: signLicense({
            v: 1,
            farmId: farm.farmId,
            hardwareId: device.hardwareId ?? '',
            status: access.state,
            tier: access.tier,
            expiresAt: access.endsAt?.toISOString() ?? null,
            graceEndsAt: access.graceEndsAt?.toISOString() ?? null,
            deviceStatus: device.status,
            deviceExpiresAt: device.licenseExpiresAt?.toISOString() ?? null,
            issuedAt,
          }),
        }
      }),
    ),
  }
}

/** The signed-in person and computer behind a request, checked against the database each time. */
export async function requireDesktopUser(req: Request, options: { allowPasswordChange?: boolean } = {}) {
  const header = req.headers.get('authorization') ?? ''
  if (!header.startsWith('Bearer ')) throw signedOut()
  const claims = verifyAccessToken(header.slice(7))
  if (claims.mcp && !options.allowPasswordChange) {
    throw new DesktopApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose your own password first')
  }
  const device = await prisma.deviceRegistration.findUnique({ where: { id: claims.did } })
  if (!device) throw signedOut()
  if (!device.isActive) throw deactivated()
  return { claims, userId: claims.sub, device }
}

/** The person's current role on exactly the farm asked for; never another one they can open. */
export async function requireFarm(userId: string, farmId: string) {
  const data = await loadFarmUser(userId)
  const belongs = data && (data.farms.some((f) => f.id === farmId) || data.memberships.some((m) => m.farmId === farmId))
  const role = belongs ? await resolveFarmRole(userId, data, farmId) : null
  if (!role?.activeFarmId) {
    throw new DesktopApiError(403, 'NO_FARM_ACCESS', 'You no longer have access to this farm')
  }
  return { ...role, farmId: role.activeFarmId }
}

export type FarmContext = Awaited<ReturnType<typeof requireFarm>>
