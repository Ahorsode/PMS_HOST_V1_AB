import prisma from '@/lib/db'
import { getFarmAccess } from '@/lib/billing/subscription-utils'
import { DesktopApiError, desktopRoute, json, limit, readBody } from '@/lib/desktop/http'
import { PushBody, pushMutations } from '@/lib/desktop/push'
import { requireDesktopUser, requireFarm } from '@/lib/desktop/session'
import { revalidateFarmPerformanceCaches } from '@/lib/performance/cache-tags'
import { getAppSettings } from '@/lib/settings/app-settings'

export const maxDuration = 60

export const POST = desktopRoute(async (req) => {
  const { userId, device } = await requireDesktopUser(req)
  await limit('desktop.sync', { userId })

  // Both refusals leave the changes waiting on the desktop; nothing is lost.
  const { maintenance } = await getAppSettings('system')
  if (maintenance.enabled) throw new DesktopApiError(503, 'MAINTENANCE', maintenance.message)
  const body = await readBody(req, PushBody)
  const who = await requireFarm(userId, body.farmId)
  if ((await getFarmAccess(who.farmId)).state === 'LOCKED') {
    throw new DesktopApiError(402, 'FARM_LOCKED', 'The plan has ended. Renew it on the website to send your changes.')
  }

  const result = await pushMutations(who, device.id, body.mutations)
  if (result.results.some((r) => r.status === 'applied')) revalidateFarmPerformanceCaches(who.farmId)
  await prisma.deviceRegistration.update({ where: { id: device.id }, data: { lastSync: new Date() } })
  return json(result)
})
