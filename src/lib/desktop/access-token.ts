import { createHmac, timingSafeEqual } from 'crypto'
import { DesktopApiError } from './http'

export const ACCESS_TOKEN_SECONDS = 15 * 60

export type AccessClaims = {
  /** User id. */
  sub: string
  /** DeviceRegistration id. */
  did: string
  /** Refresh token family, so signing out ends exactly this sign-in. */
  fam: string
  /** The user must choose a password first; nothing else is allowed. */
  mcp?: true
  iat: number
  exp: number
}

const AUDIENCE = 'poultry-ledger-desktop'
const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')

function secret() {
  const value = process.env.DESKTOP_JWT_SECRET
  if (!value || value.length < 32) {
    throw new DesktopApiError(503, 'NOT_CONFIGURED', 'Desktop sign-in is not switched on yet')
  }
  return value
}

const sign = (input: string) => createHmac('sha256', secret()).update(input).digest()

export function createAccessToken(claims: Pick<AccessClaims, 'sub' | 'did' | 'fam' | 'mcp'>, now = Date.now()) {
  const iat = Math.floor(now / 1000)
  const payload = { ...claims, aud: AUDIENCE, iat, exp: iat + ACCESS_TOKEN_SECONDS }
  const input = `${HEADER}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
  return `${input}.${sign(input).toString('base64url')}`
}

/** The claims of a valid, unexpired token. The header is ours alone: no other algorithm is accepted. */
export function verifyAccessToken(token: string, now = Date.now()): AccessClaims {
  const expired = new DesktopApiError(401, 'TOKEN_EXPIRED', 'Your session has expired')
  const [header, payload, signature, extra] = token.split('.')
  if (header !== HEADER || !payload || !signature || extra !== undefined) throw expired

  const expected = sign(`${header}.${payload}`)
  const given = Buffer.from(signature, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw expired

  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AccessClaims & { aud: string }
  if (claims.aud !== AUDIENCE || claims.exp * 1000 <= now) throw expired
  return claims
}
