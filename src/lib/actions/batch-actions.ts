'use server'

import prisma from '@/lib/db-scoped'
import { revalidatePath } from 'next/cache'
import { getAuthContext } from '@/lib/auth/auth-utils'
import { checkWorkerPermissions } from './staff-actions'
import { revalidateFarmPerformanceCaches } from '@/lib/performance/cache-tags'
import {
  createFlockRecord,
  deleteFlockRecord,
  FLOCK_DELETE_REASON_ERROR,
  isFlockDeleteReason,
  restoreFlockRecord,
  updateFlockRecord,
} from '@/lib/services/flocks'
import { checkRateLimit, rateLimitActionError } from '@/lib/performance/rate-limit'
import { LivestockType } from '@prisma/client'

export async function createBatch(data: {
  houseId: string
  breedType: string
  initialCount: number
  arrivalDate: string
  batchName?: string
  type?: LivestockType
}) {
  const { activeFarmId, ...who } = await getAuthContext()
  const { userId } = who
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('batches', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized: Missing Edit Batches Permission' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'createBatchLegacy', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    // Only the desktop app picks ids itself.
    const batch = await createFlockRecord({ ...who, farmId: activeFarmId, tx }, { ...data, id: undefined })
    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true, id: batch.id, batch }
  }).catch((error: any) => {
    console.error('Error creating batch:', error)
    return { success: false, error: 'Failed to create batch' }
  })
}

export async function updateBatch(id: string, data: {
  houseId?: string
  breedType?: string
  initialCount?: number
  currentCount?: number
  arrivalDate?: string
  status?: string
  batchName?: string
  growthTargetOverride?: string
  type?: LivestockType
}) {
  const { activeFarmId, ...who } = await getAuthContext()
  const { userId } = who
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('batches', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized: Missing Edit Batches Permission' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'updateBatch', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    const batch = await updateFlockRecord({ ...who, farmId: activeFarmId, tx }, id, data)
    
    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true, batch }
  }).catch((error: any) => {
    console.error('Error updating batch:', error)
    return { success: false, error: error.message || 'Failed to update batch' }
  })
}

export async function deleteBatch(id: string, reason: string) {
  const { activeFarmId, ...who } = await getAuthContext()
  const { userId } = who
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('batches', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized: Missing Edit Batches Permission' }

  if (!isFlockDeleteReason(reason)) return { success: false, error: FLOCK_DELETE_REASON_ERROR }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'deleteBatch', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    await deleteFlockRecord({ ...who, farmId: activeFarmId, tx }, id, reason)
    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true }
  }).catch((error: any) => {
    console.error('Error deleting batch:', error)
    return { success: false, error: 'Failed to delete batch' }
  })
}

export async function restoreBatch(id: string) {
  const { activeFarmId, ...who } = await getAuthContext()
  const { userId } = who
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('batches', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized: Missing Edit Batches Permission' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'restoreBatch', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    await restoreFlockRecord({ ...who, farmId: activeFarmId, tx }, id)
    revalidatePath('/dashboard/flocks')
    revalidatePath('/dashboard/settings/trash')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true }
  }).catch((error: any) => {
    console.error('Error restoring batch:', error)
    return { success: false, error: 'Failed to restore batch' }
  })
}

export async function logHealthEvent(data: {
  batchId: string
  type: 'SICK' | 'DEAD'
  count: number
  isolationRoomId?: string
  reason?: string
  logDate?: string
  category?: string
  subCategory?: string
}) {
  const { userId, activeFarmId } = await getAuthContext()
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('mortality', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'logHealthEvent', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    // 1. Create Mortality record (serves as health/mortality log)
    const record = await tx.healthMortality.create({
      data: {
        batchId: data.batchId,
        farmId: activeFarmId,
        count: data.count,
        type: data.type,
        isolationRoomId: data.type === 'SICK' ? data.isolationRoomId : null,
        reason: data.reason,
        category: data.category,
        subCategory: data.subCategory,
        logDate: new Date(data.logDate || new Date()),
        userId: userId
      }
    })

    // 2. Update Livestock counts
    const updateData: any = {}
    
    if (data.type === 'DEAD') {
      updateData.currentCount = { decrement: data.count }
    } else if (data.type === 'SICK') {
      updateData.currentCount = { decrement: data.count }
      updateData.isolationCount = { increment: data.count }
    }

    await tx.livestock.update({
      where: { id: data.batchId, farmId: activeFarmId },
      data: updateData
    })

    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true, record }
  }).catch((error: any) => {
    console.error('Error logging health event:', error)
    return { success: false, error: error.message || 'Failed to log health event' }
  })
}

// Backward compatibility wrapper
export async function logMortality(data: any) {
  return logHealthEvent({
    ...data,
    type: 'DEAD'
  })
}

export async function transferToIsolation(id: string, count: number) {
  const { userId, activeFarmId } = await getAuthContext()
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('mortality', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'transferToIsolation', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    const batch = await tx.livestock.findUnique({
      where: { id, farmId: activeFarmId }
    })

    if (!batch) return { success: false, error: 'Batch not found' }
    if ((batch.currentCount || 0) < count + (batch.isolationCount || 0)) {
       return { success: false, error: 'Not enough birds in main house to isolate' }
    }

    await tx.livestock.update({
      where: { id, farmId: activeFarmId },
      data: {
        isolationCount: {
          increment: count
        }
      }
    })

    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true }
  }).catch((error: any) => {
    console.error('Error transferring to isolation:', error)
    return { success: false, error: error.message || 'Failed to transfer to isolation' }
  })
}

export async function returnFromIsolation(id: string, count: number) {
  const { userId, activeFarmId } = await getAuthContext()
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('mortality', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'returnFromIsolation', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    const batch = await tx.livestock.findUnique({
      where: { id, farmId: activeFarmId }
    })

    if (!batch) return { success: false, error: 'Batch not found' }
    if ((batch.isolationCount || 0) < count) {
      return { success: false, error: 'Not enough birds in isolation to return' }
    }

    await tx.livestock.update({
      where: { id, farmId: activeFarmId },
      data: {
        isolationCount: { decrement: count },
        currentCount: { increment: count }
      }
    })

    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true }
  }).catch((error: any) => {
    console.error('Error returning from isolation:', error)
    return { success: false, error: error.message || 'Failed to return from isolation' }
  })
}

export async function logMortalityInIsolation(data: {
  batchId: string,
  count: number,
  reason?: string,
  category?: string,
  subCategory?: string,
  logDate?: string
}) {
  const { userId, activeFarmId } = await getAuthContext()
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }

  const hasEditAccess = await checkWorkerPermissions('mortality', 'edit')
  if (!hasEditAccess) return { success: false, error: 'Unauthorized' }

  const limitResult = await checkRateLimit({ policy: 'production.write', scope: 'logMortalityInIsolation', farmId: activeFarmId, userId })
  if (!limitResult.ok) return rateLimitActionError(limitResult)

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    const batch = await tx.livestock.findUnique({
      where: { id: data.batchId, farmId: activeFarmId }
    })

    if (!batch) throw new Error('Batch not found')
    if ((batch.isolationCount || 0) < data.count) {
      throw new Error('Not enough birds in isolation')
    }

    await tx.healthMortality.create({
      data: {
        batchId: data.batchId,
        farmId: activeFarmId,
        count: data.count,
        type: 'DEAD',
        reason: data.reason || 'Mortality while in isolation',
        category: data.category || 'Health',
        subCategory: data.subCategory || 'Isolation Mortality',
        logDate: new Date(data.logDate || new Date()),
        userId: userId
      }
    })

    await tx.livestock.update({
      where: { id: data.batchId, farmId: activeFarmId },
      data: {
        isolationCount: { decrement: data.count }
      }
    })

    revalidatePath('/dashboard/flocks')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true }
  }).catch((error: any) => {
    console.error('Error logging mortality in isolation:', error)
    return { success: false, error: error.message || 'Failed to log mortality' }
  })
}
