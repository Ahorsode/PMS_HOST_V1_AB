import { DESKTOP_API_VERSION, json } from '@/lib/desktop/http'

export const dynamic = 'force-dynamic'

/** Lets the desktop see whether the server can be reached. Touches nothing else. */
export function GET() {
  return json({ ok: true, apiVersion: DESKTOP_API_VERSION, serverTime: new Date().toISOString() })
}
