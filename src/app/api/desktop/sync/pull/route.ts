import { desktopRoute, json } from '@/lib/desktop/http'
import { answerPull } from '@/lib/desktop/sync-request'

export const dynamic = 'force-dynamic'

export const GET = desktopRoute(async (req) => json(await answerPull(req)))
