import type { ServiceContext } from './context'

/** Houses are managed by the farm's owner or a manager. */
export function canManageHouses(who: Pick<ServiceContext, 'isFarmOwner' | 'membershipRole'>) {
  return who.isFarmOwner || who.membershipRole === 'MANAGER'
}

export function createHouseRecord({ tx, farmId, userId }: ServiceContext, data: { id?: string; name: string; capacity: number }) {
  return tx.house.create({ data: { ...data, farmId, userId } })
}

export function updateHouseRecord({ tx, farmId }: ServiceContext, id: string, data: { name?: string; capacity?: number }) {
  return tx.house.update({ where: { id, farmId }, data })
}

export function deleteHouseRecord({ tx, farmId }: ServiceContext, id: string) {
  return tx.house.delete({ where: { id, farmId } })
}
