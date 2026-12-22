import { LivestockType } from '@prisma/client'
import type { ServiceContext } from './context'

export type NewFlock = {
  id?: string
  houseId: string
  breedType: string
  initialCount: number
  arrivalDate: string
  batchName?: string
  type?: LivestockType
}

export type FlockChanges = {
  houseId?: string
  breedType?: string
  initialCount?: number
  currentCount?: number
  arrivalDate?: string
  status?: string
  batchName?: string
  growthTargetOverride?: string
  type?: LivestockType
}

export const FLOCK_DELETE_REASON_ERROR = 'A valid reason is required for deletion'

export function isFlockDeleteReason(reason: string | null | undefined): reason is string {
  return !!reason && reason.trim().length >= 5
}

export function createFlockRecord({ tx, farmId, userId }: ServiceContext, data: NewFlock) {
  return tx.livestock.create({
    data: {
      ...(data.id ? { id: data.id } : {}),
      houseId: data.houseId,
      farmId,
      breedType: data.breedType,
      type: data.type || LivestockType.POULTRY_BROILER,
      batchName: data.batchName || `Unit ${new Date().getTime()}`,
      initialCount: data.initialCount,
      currentCount: data.initialCount,
      arrivalDate: new Date(data.arrivalDate),
      status: 'active',
      userId,
    },
  })
}

export async function updateFlockRecord({ tx, farmId }: ServiceContext, id: string, data: FlockChanges) {
  // 1. Fetch existing to handle count synchronization
  const existing = await tx.livestock.findUnique({
    where: { id, farmId },
    select: { initialCount: true, currentCount: true },
  })
  if (!existing) throw new Error('Batch not found')

  const updateData: Record<string, unknown> = {
    ...data,
    arrivalDate: data.arrivalDate ? new Date(data.arrivalDate) : undefined,
  }

  // 2. If initialCount is being changed, synchronize currentCount
  if (data.initialCount !== undefined && data.initialCount !== existing.initialCount) {
    const diff = data.initialCount - existing.initialCount
    updateData.currentCount = (existing.currentCount || 0) + diff
  }

  return tx.livestock.update({ where: { id, farmId }, data: updateData })
}

/** Moves a flock to the trash, keeping a copy of it and the reason in the delete log. */
export async function deleteFlockRecord({ tx, farmId, userId }: ServiceContext, id: string, reason: string, deleteLogId?: string) {
  const existing = await tx.livestock.findUnique({ where: { id, farmId } })
  if (existing) {
    await tx.deleteLog.create({
      data: {
        ...(deleteLogId ? { id: deleteLogId } : {}),
        userId,
        farmId,
        tableName: 'livestock',
        deletedDataCsv: JSON.stringify(existing),
        reason: reason.trim(),
      },
    })
  }

  await tx.livestock.update({
    where: { id, farmId },
    data: { isDeleted: true, deletedAt: new Date() },
  })
}

export async function restoreFlockRecord({ tx, farmId }: ServiceContext, id: string) {
  await tx.livestock.update({
    where: { id, farmId },
    data: { isDeleted: false, deletedAt: null },
  })
}
