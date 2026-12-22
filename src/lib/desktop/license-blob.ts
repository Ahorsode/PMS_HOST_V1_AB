import { createPrivateKey, sign, type KeyObject } from 'crypto'
import type { FarmAccess } from '@/lib/billing/access'
import { DesktopApiError } from './http'

/**
 * What the desktop may do while it cannot ask the server. Signed with Ed25519:
 * the app carries only the public key, so it can check a licence but not make one.
 */
export type LicensePayload = {
  v: 1
  farmId: string
  hardwareId: string
  /** The farm's plan: TRIAL, PAID, GRACE or LOCKED (`resolveFarmAccess`). */
  status: FarmAccess['state']
  tier: string
  /** End of the trial or paid period; null for a plan without an end date. */
  expiresAt: string | null
  graceEndsAt: string | null
  /** This computer's own desktop licence, sold apart from the plan. */
  deviceStatus: string
  deviceExpiresAt: string | null
  issuedAt: string
}

let cached: { source: string; key: KeyObject } | undefined

function signingKey() {
  // Base64 of the PKCS#8 DER private key.
  const source = process.env.DESKTOP_LICENSE_SIGNING_KEY
  if (!source) throw new DesktopApiError(503, 'NOT_CONFIGURED', 'Desktop sign-in is not switched on yet')
  if (cached?.source !== source) {
    const key = createPrivateKey({ key: Buffer.from(source, 'base64'), format: 'der', type: 'pkcs8' })
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('DESKTOP_LICENSE_SIGNING_KEY must be an Ed25519 key')
    cached = { source, key }
  }
  return cached.key
}

/** `<payload>.<signature>`, both base64url; the signature covers the payload text as sent. */
export function signLicense(payload: LicensePayload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${sign(null, Buffer.from(body), signingKey()).toString('base64url')}`
}
