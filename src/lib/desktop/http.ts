import { NextResponse } from 'next/server'
import type { z } from 'zod'
import { checkRateLimit, rateLimitHeaders, type RateLimitPolicyName } from '@/lib/performance/rate-limit'

/** Raised when what the desktop and server say to each other changes incompatibly. */
export const DESKTOP_API_VERSION = 1

export type DesktopErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_CONFIGURED'
  | 'RATE_LIMITED'
  | 'MAINTENANCE'
  | 'SERVER_ERROR'
  // sign-in
  | 'INVALID_CREDENTIALS'
  | 'INVITE_CODE_EXPIRED'
  | 'NO_FARM'
  | 'DEVICE_ON_ANOTHER_FARM'
  | 'DEVICE_DEACTIVATED'
  | 'TOKEN_EXPIRED'
  | 'SIGNED_OUT'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_CHANGE_REQUIRED'
  | 'PASSWORD_REJECTED'
  // farm
  | 'NO_FARM_ACCESS'
  | 'FARM_LOCKED'

/** An answer the desktop acts on by `code`; `message` is shown to people as is. */
export class DesktopApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: DesktopErrorCode,
    message: string,
    readonly headers?: Record<string, string>,
  ) {
    super(message)
    this.name = 'DesktopApiError'
  }
}

export function json(body: unknown, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}

/** Wraps a route so that every failure leaves as `{ error: { code, message } }`. */
export function desktopRoute(handler: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    try {
      return await handler(req)
    } catch (error) {
      if (error instanceof DesktopApiError) {
        return json({ error: { code: error.code, message: error.message } }, error.status, error.headers)
      }
      console.error('[desktop-api]', new URL(req.url).pathname, error)
      return json({ error: { code: 'SERVER_ERROR', message: 'Something went wrong on the server. Try again shortly.' } }, 500)
    }
  }
}

export async function readBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new DesktopApiError(400, 'INVALID_REQUEST', 'The request was not valid JSON')
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new DesktopApiError(400, 'INVALID_REQUEST', `${issue.path.join('.') || 'body'}: ${issue.message}`)
  }
  return parsed.data
}

export async function limit(policy: RateLimitPolicyName, who: { userId?: string; ip?: string }, scope?: string) {
  const result = await checkRateLimit({ policy, scope, ...who })
  if (!result.ok) {
    throw new DesktopApiError(429, 'RATE_LIMITED', 'Too many requests. Please wait and try again.', rateLimitHeaders(result))
  }
}
