import { desktopRoute, json } from '@/lib/desktop/http'
import { answerPull } from '@/lib/desktop/sync-request'

export const dynamic = 'force-dynamic'

/**
 * A farm's records from the beginning, page by page. The same answer as pull;
 * after the last page the desktop goes on with pull from the cursor it has, so
 * a first load that is cut off continues where it stopped.
 */
export const GET = desktopRoute(async (req) => json(await answerPull(req)))
