import { z } from 'zod'
import { DesktopApiError, limit } from './http'
import { DEFAULT_PULL_LIMIT, MAX_PULL_LIMIT, pullChanges } from './pull'
import { requireDesktopUser, requireFarm } from './session'

const Query = z.object({
  farmId: z.string().min(1).max(64),
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PULL_LIMIT).default(DEFAULT_PULL_LIMIT),
})

/** One page of changes for `?farmId&cursor&limit`; without a cursor, the farm from the beginning. */
export async function answerPull(req: Request) {
  const { userId, device } = await requireDesktopUser(req)
  await limit('desktop.sync', { userId })
  const parsed = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new DesktopApiError(400, 'INVALID_REQUEST', `${issue.path.join('.')}: ${issue.message}`)
  }
  const who = await requireFarm(userId, parsed.data.farmId)
  return pullChanges(who, device.id, parsed.data.cursor ?? null, parsed.data.limit)
}
