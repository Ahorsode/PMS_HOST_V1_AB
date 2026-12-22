'use server'

import prisma from '@/lib/db'
import { revalidateFarmPerformanceCaches } from '@/lib/performance/cache-tags'
import { revalidatePath } from 'next/cache'
import { getAuthContext } from '@/lib/auth/auth-utils'
import { canManageHouses, deleteHouseRecord, updateHouseRecord } from '@/lib/services/houses'

export async function updateHouse(id: string, data: {
  name?: string
  capacity?: number
}) {
  const { activeFarmId, ...who } = await getAuthContext()
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }
  const { userId } = who

  if (!canManageHouses(who)) {
    return { success: false, error: 'Unauthorized' }
  }

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    const house = await updateHouseRecord({ ...who, farmId: activeFarmId, tx }, id, data)
    revalidatePath('/dashboard/settings')
    revalidatePath('/dashboard/houses')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { 
      success: true, 
      house: { 
        ...house, 
        currentTemperature: house.currentTemperature ? Number(house.currentTemperature) : null,
        currentHumidity: house.currentHumidity ? Number(house.currentHumidity) : null
      } 
    }
  }).catch((error: any) => {
    console.error('Error updating house:', error)
    return { success: false, error: 'Failed to update house' }
  })
}

export async function deleteHouse(id: string) {
  const { activeFarmId, ...who } = await getAuthContext()
  if (!activeFarmId) return { success: false, error: 'No active farm selected' }
  const { userId } = who

  if (!canManageHouses(who)) {
    return { success: false, error: 'Unauthorized' }
  }

  return await (prisma as any).$withFarmContext(userId, activeFarmId, async (tx: any) => {
    await deleteHouseRecord({ ...who, farmId: activeFarmId, tx }, id)
    revalidatePath('/dashboard/settings')
    revalidatePath('/dashboard/houses')
    revalidateFarmPerformanceCaches(activeFarmId)
    return { success: true }
  }).catch((error: any) => {
    console.error('Error deleting house:', error)
    return { success: false, error: 'Failed to delete house' }
  })
}
