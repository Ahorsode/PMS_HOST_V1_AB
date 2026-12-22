import { createHash, randomBytes } from 'crypto'
import { z } from 'zod'
import prisma from '@/lib/db'
import { DesktopApiError } from './http'

const CODE_LIFE_MS = 2 * 60_000

const sha256 = (value: string, form: 'hex' | 'base64url') => createHash('sha256').update(value).digest(form)

/** What the desktop puts in the address of /connect-computer. */
export const ConnectRequest = z.object({
  /** base64url SHA-256 of a secret only that desktop knows. */
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  /** Comes back unchanged, so the desktop knows the answer is to its own question. */
  state: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  /** Where the desktop listens on its own computer. */
  port: z.coerce.number().int().min(1024).max(65535),
  name: z.string().trim().max(100).catch(''),
})
export type ConnectRequest = z.infer<typeof ConnectRequest>

/**
 * A one-time code for the signed-in person, and the address that hands it to
 * the desktop. Always the person's own computer: the address cannot be chosen.
 */
export async function createSignInCode(userId: string, request: ConnectRequest) {
  const code = randomBytes(32).toString('base64url')
  await prisma.desktopSignInCode.deleteMany({ where: { expiresAt: { lt: new Date() } } })
  await prisma.desktopSignInCode.create({
    data: {
      codeHash: sha256(code, 'hex'),
      userId,
      challenge: request.challenge,
      expiresAt: new Date(Date.now() + CODE_LIFE_MS),
    },
  })
  return `http://127.0.0.1:${request.port}/?${new URLSearchParams({ code, state: request.state })}`
}

/** The person behind a code, once, and only for whoever knows the secret behind its challenge. */
export async function redeemSignInCode(code: string, verifier: string) {
  const invalid = new DesktopApiError(401, 'INVALID_CREDENTIALS', 'This sign-in has run out. Start again from the app.')
  const codeHash = sha256(code, 'hex')
  const claimed = await prisma.desktopSignInCode.updateMany({
    where: { codeHash, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  })
  if (claimed.count === 0) throw invalid
  const { challenge, user } = await prisma.desktopSignInCode.findUniqueOrThrow({ where: { codeHash }, include: { user: true } })
  if (sha256(verifier, 'base64url') !== challenge) throw invalid
  return user
}
