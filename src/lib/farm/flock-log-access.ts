import { checkWorkerPermissions } from '@/lib/actions/staff-actions'
import { getAuthContext } from '@/lib/auth/auth-utils'

/** Who may log feed for a flock: anyone with feeding edit permission. */
export async function canLogFeed() {
  return checkWorkerPermissions('feeding', 'edit')
}

/**
 * Who may log a flock's weight: livestock editors, and workers, who weigh the
 * birds but do not edit livestock by default.
 */
export async function canLogWeight() {
  if (await checkWorkerPermissions('batches', 'edit')) return true
  const { activeFarmId, role } = await getAuthContext()
  return !!activeFarmId && role === 'WORKER'
}
