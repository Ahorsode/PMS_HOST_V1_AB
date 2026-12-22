import { LivestockType } from '@prisma/client'
import { z } from 'zod'
import { hasModulePermission } from '@/lib/auth/module-permissions'
import { ServiceError, type ServiceContext } from '@/lib/services/context'
import {
  createFlockRecord,
  deleteFlockRecord,
  FLOCK_DELETE_REASON_ERROR,
  isFlockDeleteReason,
  restoreFlockRecord,
  updateFlockRecord,
} from '@/lib/services/flocks'
import { canManageHouses, createHouseRecord, deleteHouseRecord, updateHouseRecord } from '@/lib/services/houses'

/**
 * What a desktop may ask the server to do, by the names in its outbox. Each
 * runs the same service code as the web's own action. A name that is not here
 * yet is kept by the desktop and sent again after an update.
 */
type Mutation = { run: (ctx: ServiceContext, args: unknown) => Promise<void> }

function mutation<T extends z.ZodType>(schema: T, run: (ctx: ServiceContext, args: z.infer<T>) => Promise<unknown>): Mutation {
  return {
    run: async (ctx, raw) => {
      const parsed = schema.safeParse(raw)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        throw new ServiceError(`${issue.path.join('.')}: ${issue.message}`)
      }
      await run(ctx, parsed.data)
    },
  }
}

const id = z.string().min(1).max(64)
// "2026-12-22" from a date field, or a full timestamp.
const date = z.string().refine((value) => /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value)), 'is not a date')
const headCount = z.number().int().max(2_147_483_647)

const manageHouses = (ctx: ServiceContext) => {
  if (!canManageHouses(ctx)) throw new ServiceError('Unauthorized', 'FORBIDDEN')
}
const editBatches = (ctx: ServiceContext) => {
  if (!hasModulePermission(ctx, 'batches', 'edit')) {
    throw new ServiceError('Unauthorized: Missing Edit Batches Permission', 'FORBIDDEN')
  }
}
/** The desktop names the house itself, so it must be one of this farm's. */
const houseOnFarm = async ({ tx, farmId }: ServiceContext, houseId: string) => {
  if (!(await tx.house.findFirst({ where: { id: houseId, farmId }, select: { id: true } }))) {
    throw new ServiceError('The house was deleted on another device', 'NOT_FOUND')
  }
}

const House = z.object({ id, name: z.string().min(1).max(200), capacity: z.number().int().min(0).max(2_147_483_647) })
const Flock = z.object({
  id,
  houseId: id,
  batchName: z.string().max(200),
  type: z.enum(LivestockType),
  breedType: z.string().min(1).max(200),
  arrivalDate: date,
})

export const MUTATIONS: Record<string, Mutation> = {
  'house.create': mutation(House, (ctx, args) => {
    manageHouses(ctx)
    return createHouseRecord(ctx, { id: args.id, name: args.name, capacity: args.capacity })
  }),
  'house.update': mutation(House, (ctx, args) => {
    manageHouses(ctx)
    return updateHouseRecord(ctx, args.id, { name: args.name, capacity: args.capacity })
  }),
  'house.delete': mutation(z.object({ id }), (ctx, args) => {
    manageHouses(ctx)
    return deleteHouseRecord(ctx, args.id)
  }),

  'flock.create': mutation(Flock.extend({ initialCount: headCount.min(1) }), async (ctx, args) => {
    editBatches(ctx)
    await houseOnFarm(ctx, args.houseId)
    return createFlockRecord(ctx, args)
  }),
  'flock.update': mutation(
    Flock.extend({ initialCount: headCount, growthTargetOverride: z.string().max(200), status: z.string().min(1).max(40) }),
    async (ctx, { id: flockId, ...changes }) => {
      editBatches(ctx)
      await houseOnFarm(ctx, changes.houseId)
      const flock = await ctx.tx.livestock.findFirst({ where: { id: flockId, farmId: ctx.farmId }, select: { isDeleted: true } })
      if (!flock || flock.isDeleted) throw new ServiceError('The flock was deleted on another device', 'NOT_FOUND')
      return updateFlockRecord(ctx, flockId, changes)
    },
  ),
  'flock.delete': mutation(z.object({ id, reason: z.string().max(2000), deleteLogId: id }), (ctx, args) => {
    editBatches(ctx)
    if (!isFlockDeleteReason(args.reason)) throw new ServiceError(FLOCK_DELETE_REASON_ERROR)
    return deleteFlockRecord(ctx, args.id, args.reason, args.deleteLogId)
  }),
  'flock.restore': mutation(z.object({ id }), (ctx, args) => {
    editBatches(ctx)
    return restoreFlockRecord(ctx, args.id)
  }),
}
