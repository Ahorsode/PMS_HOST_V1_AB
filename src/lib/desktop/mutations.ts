import { FeedType, LivestockType } from '@prisma/client'
import { z } from 'zod'
import { logHealthEvent, logMortalityInIsolation, returnFromIsolation } from '@/lib/actions/batch-actions'
import { createCustomer } from '@/lib/actions/customer-actions'
import { createIsolationRoom, logWeight, setFarmCountry, updateBatchFinancials, updateFarmInfo, updateProfile } from '@/lib/actions/dashboard-actions'
import { createEggProduction, deleteEggProduction, restoreEggProduction, updateEggProduction } from '@/lib/actions/egg-actions'
import { createExpense, restoreExpense } from '@/lib/actions/expense-actions'
import { createFeedFormulation, createFeedingLog, deleteFeedingLog, restoreFeedingLog, updateFeedingLog } from '@/lib/actions/feed-actions'
import { createFinancialTransaction, deleteFinancialTransaction, settleTransaction } from '@/lib/actions/financial-transaction-actions'
import {
  createHealthSchedulesBulk,
  deleteHealthSchedule,
  registerHealthInventoryItem,
  repairMissingHealthStockExpenses,
  setHealthItemCost,
  updateHealthScheduleStatus,
} from '@/lib/actions/health-actions'
import { createInventoryItem, deleteInventoryItem, restoreInventory, updateInventoryItem } from '@/lib/actions/inventory-actions'
import { createOrder, restoreOrder, updateOrderStatus } from '@/lib/actions/order-actions'
import { recordPayment } from '@/lib/actions/payment-actions'
import { updateFarmSettings, updateReorderLevel, updateSalesSettings } from '@/lib/actions/preference-actions'
import { createSupplier } from '@/lib/actions/supplier-actions'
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
import { runAction } from './action-scope'
import type { FarmContext } from './session'

/**
 * What a desktop may ask the server to do, by the names in its outbox. Each
 * runs the web's own code: services, or the server action itself inside a
 * scope (`action-scope.ts`). A name that is not here yet is kept by the desktop
 * and sent again after an update.
 */
type Context = ServiceContext & FarmContext
type Mutation = { run: (ctx: Context, args: unknown) => Promise<void> }

function mutation<T extends z.ZodType>(schema: T, run: (ctx: Context, args: z.infer<T>) => Promise<unknown>): Mutation {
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

// ---------------------------------------------------------------- fields

const id = z.string().min(1).max(64)
const text = z.string().max(2000)
const int = z.number().int().min(-2_147_483_648).max(2_147_483_647)
const headCount = z.number().int().max(2_147_483_647)
// "2026-12-22" from a date field, or a full timestamp.
const date = z.string().refine((value) => /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value)), 'is not a date')
/** Amounts travel as text, so that nothing is lost on the way. */
const amount = z.string().regex(/^-?\d{1,15}(\.\d+)?$/, 'is not a number').transform(Number)
/** The desktop leaves a field out or sends null; the actions expect undefined. */
const maybe = <T extends z.ZodType>(schema: T) => schema.nullish().transform((value) => value ?? undefined)

/**
 * When something was done, for records the action would otherwise date "now":
 * work from Monday stays Monday's, also when it is sent on Wednesday. A clock
 * that runs ahead does not put records in the future.
 */
function doneAt(at: string) {
  const time = Date.parse(at)
  return Number.isNaN(time) || time > Date.now() ? new Date() : new Date(time)
}
const at = z.string().max(40)

// ---------------------------------------------------------------- checks

type Checked = 'livestock' | 'inventory' | 'eggProduction' | 'feedingLog' | 'feedFormulation' | 'isolationRoom' | 'expense' | 'order'
  | 'financialTransaction' | 'customer' | 'supplier' | 'vaccinationSchedule' | 'medicationSchedule'
const TRASHABLE = new Set<Checked>(['livestock', 'inventory', 'eggProduction', 'feedingLog', 'expense', 'order', 'financialTransaction'])

const NAMES: Record<Checked, string> = {
  livestock: 'flock',
  inventory: 'stock item',
  eggProduction: 'egg collection',
  feedingLog: 'feeding',
  feedFormulation: 'feed recipe',
  isolationRoom: 'isolation room',
  expense: 'expense',
  order: 'order',
  financialTransaction: 'entry',
  customer: 'customer',
  supplier: 'supplier',
  vaccinationSchedule: 'schedule',
  medicationSchedule: 'schedule',
}

/** A record's state on this farm. Ids come from outside, so this comes first, always. */
async function find({ tx, farmId }: Context, model: Checked, recordId: string): Promise<{ isDeleted: boolean } | null> {
  const found = await tx[model].findFirst({
    where: { id: recordId, farmId },
    select: { id: true, ...(TRASHABLE.has(model) ? { isDeleted: true } : {}) },
  })
  return found && { isDeleted: found.isDeleted === true }
}

/** Every record a change names must be this farm's, and not in the trash. */
async function present(ctx: Context, ...records: [Checked, string | undefined][]) {
  for (const [model, recordId] of records) {
    if (recordId === undefined) continue
    const found = await find(ctx, model, recordId)
    if (!found || found.isDeleted) throw new ServiceError(`The ${NAMES[model]} was deleted on another device`, 'NOT_FOUND')
  }
}

/** Deleting something that another device deleted first is done already. */
async function deleteOnce(ctx: Context, model: Checked, recordId: string, remove: () => Promise<unknown>) {
  const found = await find(ctx, model, recordId)
  if (!found) throw new ServiceError(`The ${NAMES[model]} was deleted on another device`, 'NOT_FOUND')
  if (!found.isDeleted) await remove()
}

async function restoreOnFarm(ctx: Context, model: Checked, recordId: string, restore: (id: string) => Promise<unknown>) {
  if (!(await find(ctx, model, recordId))) throw new ServiceError(`The ${NAMES[model]} was not found`, 'NOT_FOUND')
  await runAction(ctx, ctx.tx, () => restore(recordId))
}

/** As on the Settings page. */
const leadersOnly = (ctx: Context) => {
  if (!ctx.isFarmOwner && ctx.role !== 'OWNER' && ctx.role !== 'MANAGER') {
    throw new ServiceError('Unauthorized: Only the owner and managers can change settings', 'FORBIDDEN')
  }
}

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

// ---------------------------------------------------------------- shapes

const House = z.object({ id, name: z.string().min(1).max(200), capacity: z.number().int().min(0).max(2_147_483_647) })
const Flock = z.object({
  id,
  houseId: id,
  batchName: z.string().max(200),
  type: z.enum(LivestockType),
  breedType: z.string().min(1).max(200),
  arrivalDate: date,
})

const Eggs = z.object({
  id,
  eggsCollected: int,
  unusableCount: int,
  qualityGrade: maybe(text),
  isSorted: z.boolean(),
  smallCount: int,
  mediumCount: int,
  largeCount: int,
  logDate: date,
})
const Deletion = z.object({ id, reason: text, deleteLogId: id })
const ById = z.object({ id })
const scheduleType = z.enum(['VACCINATION', 'MEDICATION'])
const scheduleModel = (type: z.infer<typeof scheduleType>) => (type === 'VACCINATION' ? 'vaccinationSchedule' as const : 'medicationSchedule' as const)
const Split = {
  allocationMode: maybe(z.enum(['PERCENTAGE', 'AMOUNT'])),
  allocations: z.array(z.object({ batchId: id, percentage: maybe(amount), amount: maybe(amount) })).max(500).default([]),
}
const Partner = z.object({ id, name: z.string().min(1).max(200), phone: text, email: text, address: text, balanceOwed: amount })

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

  // ---- deaths, quarantine, weights
  'health_event.log': mutation(
    z.object({
      id,
      batchId: id,
      type: z.enum(['SICK', 'DEAD']),
      count: int,
      isolationRoomId: maybe(id),
      category: text,
      subCategory: text,
      reason: text,
      logDate: maybe(date),
      at,
    }),
    async (ctx, { id: recordId, at: when, ...event }) => {
      await present(ctx, ['livestock', event.batchId], ['isolationRoom', event.isolationRoomId])
      await runAction(ctx, ctx.tx, () => logHealthEvent({ ...event, logDate: event.logDate ?? doneAt(when).toISOString() }), {
        ids: { healthMortality: [recordId] },
      })
    },
  ),
  'isolation.return': mutation(z.object({ batchId: id, count: int.min(1) }), async (ctx, args) => {
    await present(ctx, ['livestock', args.batchId])
    await runAction(ctx, ctx.tx, () => returnFromIsolation(args.batchId, args.count))
  }),
  'isolation.death': mutation(
    z.object({
      id,
      batchId: id,
      count: int.min(1),
      category: maybe(text),
      subCategory: maybe(text),
      reason: maybe(text),
      logDate: maybe(date),
      at,
    }),
    async (ctx, { id: recordId, at: when, ...death }) => {
      await present(ctx, ['livestock', death.batchId])
      await runAction(
        ctx,
        ctx.tx,
        () =>
          logMortalityInIsolation({
            ...death,
            // What the web's quarantine list sends when only a number was typed.
            category: death.category || 'Unknown',
            subCategory: death.subCategory || 'Unknown cause yet',
            logDate: death.logDate ?? doneAt(when).toISOString(),
          }),
        { ids: { healthMortality: [recordId] } },
      )
    },
  ),
  'isolation_room.create': mutation(z.object({ id, name: z.string().min(1).max(200), capacity: int.min(0) }), (ctx, args) =>
    runAction(ctx, ctx.tx, () => createIsolationRoom({ name: args.name, capacity: args.capacity }), { ids: { isolationRoom: [args.id] } }),
  ),
  'weight.log': mutation(z.object({ id, batchId: id, averageWeight: amount, logDate: date }), async (ctx, { id: recordId, ...weight }) => {
    await present(ctx, ['livestock', weight.batchId])
    await runAction(ctx, ctx.tx, () => logWeight(weight), { ids: { weightRecord: [recordId] } })
  }),

  // ---- eggs
  'egg_production.create': mutation(
    Eggs.extend({ batchId: id, newCategoryId: id, newInventoryId: id }),
    async (ctx, { id: recordId, newCategoryId, newInventoryId, ...eggs }) => {
      await present(ctx, ['livestock', eggs.batchId])
      await runAction(ctx, ctx.tx, () => createEggProduction(eggs), {
        ids: { eggProduction: [recordId], eggCategory: [newCategoryId], inventory: [newInventoryId] },
      })
    },
  ),
  'egg_production.update': mutation(Eggs, async (ctx, { id: recordId, ...eggs }) => {
    await present(ctx, ['eggProduction', recordId])
    await runAction(ctx, ctx.tx, () => updateEggProduction(recordId, eggs))
  }),
  'egg_production.delete': mutation(Deletion, (ctx, args) =>
    deleteOnce(ctx, 'eggProduction', args.id, () =>
      runAction(ctx, ctx.tx, () => deleteEggProduction(args.id, args.reason), { ids: { deleteLog: [args.deleteLogId] } }),
    ),
  ),
  'egg_production.restore': mutation(ById, (ctx, args) => restoreOnFarm(ctx, 'eggProduction', args.id, restoreEggProduction)),

  // ---- feed
  'feed_formulation.create': mutation(
    z.object({
      id,
      name: text,
      type: z.enum(FeedType),
      targetLivestock: maybe(z.enum(LivestockType)),
      ingredients: z.array(z.object({ id, inventoryId: id, quantity: amount })).max(100),
    }),
    async (ctx, { id: recordId, ingredients, ...recipe }) => {
      await present(ctx, ...ingredients.map((i): [Checked, string] => ['inventory', i.inventoryId]))
      await runAction(
        ctx,
        ctx.tx,
        () => createFeedFormulation({ ...recipe, ingredients: ingredients.map(({ inventoryId, quantity }) => ({ inventoryId, quantity })) }),
        { ids: { feedFormulation: [recordId], feedFormulationIngredient: ingredients.map((i) => i.id) } },
      )
    },
  ),
  'feeding.create': mutation(
    z.object({ id, batchId: id, feedTypeId: maybe(id), formulationId: maybe(id), amountConsumed: amount, logDate: date }),
    async (ctx, { id: recordId, ...feeding }) => {
      await present(ctx, ['livestock', feeding.batchId], ['inventory', feeding.feedTypeId], ['feedFormulation', feeding.formulationId])
      await runAction(ctx, ctx.tx, () => createFeedingLog(feeding), { ids: { feedingLog: [recordId] } })
    },
  ),
  'feeding.update': mutation(z.object({ id, feedTypeId: maybe(id), amountConsumed: amount }), async (ctx, { id: recordId, ...feeding }) => {
    await present(ctx, ['feedingLog', recordId], ['inventory', feeding.feedTypeId])
    await runAction(ctx, ctx.tx, () => updateFeedingLog(recordId, feeding))
  }),
  'feeding.delete': mutation(Deletion, (ctx, args) =>
    deleteOnce(ctx, 'feedingLog', args.id, () =>
      runAction(ctx, ctx.tx, () => deleteFeedingLog(args.id, args.reason), { ids: { deleteLog: [args.deleteLogId] } }),
    ),
  ),
  'feeding.restore': mutation(ById, (ctx, args) => restoreOnFarm(ctx, 'feedingLog', args.id, restoreFeedingLog)),

  // ---- stock
  'inventory.create': mutation(
    z.object({
      id,
      itemName: z.string().min(1).max(200),
      stockLevel: amount,
      unit: z.string().max(60),
      category: maybe(z.string().max(60)),
      costPerUnit: maybe(amount),
      supplierId: maybe(id),
      usageType: maybe(z.string().max(40)),
      paymentPlan: maybe(z.string().max(40)),
      amountPaid: maybe(amount),
      expenseId: maybe(id),
      at,
    }),
    async (ctx, { id: recordId, expenseId, at: when, ...item }) => {
      await present(ctx, ['supplier', item.supplierId])
      await runAction(ctx, ctx.tx, () => createInventoryItem(item), {
        ids: { inventory: [recordId], expense: expenseId ? [expenseId] : [] },
        set: { expense: { expenseDate: doneAt(when) } },
      })
    },
  ),
  'inventory.update': mutation(
    z.object({
      id,
      itemName: z.string().min(1).max(200),
      stockLevel: amount,
      unit: z.string().max(60),
      category: maybe(z.string().max(60)),
      costPerUnit: maybe(amount),
      supplierId: maybe(id),
      usageType: maybe(z.string().max(40)),
      expenseId: id,
      at,
    }),
    async (ctx, { id: recordId, expenseId, at: when, ...item }) => {
      await present(ctx, ['inventory', recordId], ['supplier', item.supplierId])
      await runAction(ctx, ctx.tx, () => updateInventoryItem(recordId, item), {
        ids: { expense: [expenseId] },
        set: { expense: { expenseDate: doneAt(when) } },
      })
    },
  ),
  'inventory.delete': mutation(Deletion, (ctx, args) =>
    deleteOnce(ctx, 'inventory', args.id, () =>
      runAction(ctx, ctx.tx, () => deleteInventoryItem(args.id, args.reason), { ids: { deleteLog: [args.deleteLogId] } }),
    ),
  ),
  'inventory.restore': mutation(ById, (ctx, args) => restoreOnFarm(ctx, 'inventory', args.id, restoreInventory)),
  'inventory.reorder_level': mutation(z.object({ id, reorderLevel: amount }), async (ctx, args) => {
    leadersOnly(ctx)
    await present(ctx, ['inventory', args.id])
    await runAction(ctx, ctx.tx, () => updateReorderLevel(args.id, args.reorderLevel))
  }),

  // ---- vaccines and medicines
  'health_schedule.create': mutation(
    z.object({
      entries: z
        .array(
          z.object({
            id,
            type: scheduleType,
            batchId: id,
            name: z.string().max(200),
            isNewItem: z.boolean(),
            newInventoryId: id,
            scheduledDate: date,
            status: z.string().max(40),
            usageType: z.string().max(40),
            quantity: maybe(amount),
            unit: maybe(z.string().max(60)),
            notes: maybe(text),
          }),
        )
        .max(500),
    }),
    async (ctx, { entries }) => {
      await present(ctx, ...entries.map((e): [Checked, string] => ['livestock', e.batchId]))
      const idsOf = (type: string) => entries.filter((e) => e.type === type).map((e) => e.id)
      const same = (a: unknown, b: string) => String(a).trim().toLowerCase() === b.trim().toLowerCase()
      await runAction(
        ctx,
        ctx.tx,
        () =>
          createHealthSchedulesBulk(
            entries.map((e) => ({
              type: e.type,
              batchId: e.batchId,
              name: e.name,
              isNewItem: e.isNewItem,
              scheduledDate: e.scheduledDate,
              status: e.status,
              usageType: e.usageType as 'ONE_TIME' | 'QUANTITY',
              quantity: e.quantity,
              unit: e.unit,
              notes: e.notes,
            })),
          ),
        {
          ids: {
            vaccinationSchedule: idsOf('VACCINATION'),
            medicationSchedule: idsOf('MEDICATION'),
            // By name: an item that is in stock already is not made again.
            inventory: (item) => entries.find((e) => e.isNewItem && same(item.itemName, e.name))?.newInventoryId,
          },
        },
      )
    },
  ),
  'health_item.register': mutation(
    z.object({
      id,
      type: scheduleType,
      name: z.string().max(200),
      usageType: z.string().max(40),
      quantity: maybe(amount),
      unit: maybe(z.string().max(60)),
    }),
    (ctx, { id: recordId, usageType, ...item }) =>
      runAction(ctx, ctx.tx, () => registerHealthInventoryItem({ ...item, usageType: usageType as 'ONE_TIME' | 'QUANTITY' }), {
        ids: { inventory: [recordId] },
      }),
  ),
  'health_schedule.status': mutation(z.object({ type: scheduleType, id, status: z.string().max(40) }), async (ctx, args) => {
    await present(ctx, [scheduleModel(args.type), args.id])
    await runAction(ctx, ctx.tx, () => updateHealthScheduleStatus(args))
  }),
  'health_schedule.delete': mutation(z.object({ type: scheduleType, id }), async (ctx, args) => {
    // Schedules are removed for good, so one that is gone was deleted before.
    if (await find(ctx, scheduleModel(args.type), args.id)) await runAction(ctx, ctx.tx, () => deleteHealthSchedule(args))
  }),
  'health_item.cost': mutation(
    z.object({ inventoryId: id, costPerUnit: amount, expenseId: id, at }),
    async (ctx, { inventoryId, costPerUnit, expenseId, at: when }) => {
      await present(ctx, ['inventory', inventoryId])
      await runAction(ctx, ctx.tx, () => setHealthItemCost({ inventoryId, costPerUnit }), {
        ids: { expense: [expenseId] },
        set: { expense: { expenseDate: doneAt(when) } },
      })
    },
  ),
  'health_stock_expense.repair': mutation(z.object({ at }), (ctx, args) =>
    runAction(ctx, ctx.tx, () => repairMissingHealthStockExpenses(), { set: { expense: { expenseDate: doneAt(args.at) } } }),
  ),

  // ---- customers, suppliers, finance
  'customer.create': mutation(Partner, (ctx, { id: recordId, ...customer }) =>
    runAction(ctx, ctx.tx, () => createCustomer(customer), { ids: { customer: [recordId] } }),
  ),
  'supplier.create': mutation(Partner, (ctx, { id: recordId, ...supplier }) =>
    runAction(ctx, ctx.tx, () => createSupplier(supplier), { ids: { supplier: [recordId] } }),
  ),
  'expense.create': mutation(
    z.object({
      id,
      amount,
      category: z.string().max(60),
      description: maybe(text),
      reference: maybe(z.string().max(200)),
      expenseDate: maybe(date),
      supplierId: maybe(id),
      ...Split,
      allocationIds: z.array(id).max(500).default([]),
      at,
    }),
    async (ctx, { id: recordId, allocationIds, at: when, ...expense }) => {
      await present(ctx, ['supplier', expense.supplierId], ...expense.allocations.map((a): [Checked, string] => ['livestock', a.batchId]))
      await runAction(ctx, ctx.tx, () => createExpense({ ...expense, expenseDate: expense.expenseDate ?? doneAt(when).toISOString() }), {
        ids: { expense: [recordId], expenseAllocation: allocationIds },
      })
    },
  ),
  'expense.restore': mutation(ById, (ctx, args) => restoreOnFarm(ctx, 'expense', args.id, restoreExpense)),
  'financial_transaction.create': mutation(
    z.object({
      id,
      type: z.enum(['REVENUE', 'EXPENSE']),
      category: z.string().max(200),
      amount,
      paymentStatus: z.enum(['PAID', 'UNPAID', 'PARTIALLY_PAID']),
      paymentMethod: z.string().max(60),
      referenceNum: maybe(z.string().max(200)),
      transactionDate: maybe(date),
      description: maybe(text),
      ...Split,
      auditId: id,
      at,
    }),
    async (ctx, { id: recordId, auditId, at: when, ...entry }) => {
      await present(ctx, ...entry.allocations.map((a): [Checked, string] => ['livestock', a.batchId]))
      await runAction(
        ctx,
        ctx.tx,
        () => createFinancialTransaction({ ...entry, transactionDate: entry.transactionDate ?? doneAt(when).toISOString() }),
        { ids: { financialTransaction: [recordId], auditLog: [auditId] } },
      )
    },
  ),
  'financial_transaction.settle': mutation(
    z.object({ id, referenceNum: maybe(z.string().max(200)), auditId: id, at }),
    async (ctx, args) => {
      await present(ctx, ['financialTransaction', args.id])
      await runAction(ctx, ctx.tx, () => settleTransaction(args.id, args.referenceNum), {
        ids: { auditLog: [args.auditId] },
        now: doneAt(args.at),
      })
    },
  ),
  'financial_transaction.delete': mutation(Deletion.extend({ auditId: id }), (ctx, args) =>
    deleteOnce(ctx, 'financialTransaction', args.id, () =>
      runAction(ctx, ctx.tx, () => deleteFinancialTransaction(args.id, args.reason), {
        ids: { deleteLog: [args.deleteLogId], auditLog: [args.auditId] },
      }),
    ),
  ),
  'batch.financials': mutation(
    z.object({
      id,
      actualCost: amount,
      carriageInward: amount,
      otherExpenses: z.array(z.object({ label: z.string().max(200), amount })).max(100),
      expenseIds: z.array(id).max(200),
    }),
    async (ctx, { id: flockId, expenseIds, ...costs }) => {
      await present(ctx, ['livestock', flockId])
      await runAction(ctx, ctx.tx, () => updateBatchFinancials(flockId, costs), { ids: { expense: expenseIds } })
    },
  ),

  // ---- sales
  'order.create': mutation(
    z.object({
      id,
      auditId: id,
      customerId: maybe(id),
      discountAmount: amount,
      totalCashReceived: maybe(amount),
      orderDate: maybe(date),
      paymentMethod: z.string().max(40),
      paymentReference: maybe(z.string().max(200)),
      paymentAccountName: maybe(z.string().max(200)),
      completeNow: maybe(z.boolean()),
      items: z
        .array(
          z.object({
            id,
            description: text,
            quantity: amount,
            unitPrice: amount,
            inventoryId: maybe(id),
            livestockId: maybe(id),
            eggAllocationMode: maybe(z.string().max(20)),
            eggBatchId: maybe(id),
            eggQuantityUnit: z.enum(['crate', 'egg']),
            lineDiscountAmount: amount,
            lineDiscountType: z.enum(['flat', 'percent', 'item']),
          }),
        )
        .max(200),
      at,
    }),
    async (ctx, { id: orderId, auditId, items, at: when, ...order }) => {
      await present(ctx, ['customer', order.customerId])
      for (const item of items) {
        await present(ctx, ['inventory', item.inventoryId], ['livestock', item.livestockId], ['livestock', item.eggBatchId])
      }
      await runAction(
        ctx,
        ctx.tx,
        () =>
          createOrder({
            ...order,
            orderDate: order.orderDate ?? doneAt(when).toISOString(),
            items: items.map((item) => ({ ...item, id: undefined })),
          }),
        { ids: { order: [orderId], orderItem: items.map((i) => i.id), auditLog: [auditId] } },
      )
    },
  ),
  'order.status': mutation(z.object({ id, status: z.string().min(1).max(40) }), async (ctx, args) => {
    await present(ctx, ['order', args.id])
    await runAction(ctx, ctx.tx, () => updateOrderStatus(args.id, args.status))
  }),
  'order.restore': mutation(ById, (ctx, args) => restoreOnFarm(ctx, 'order', args.id, restoreOrder)),
  'payment.record': mutation(
    z.object({ customerId: id, amount, orderId: maybe(id), paymentDate: maybe(date), at }),
    async (ctx, { at: when, ...payment }) => {
      await present(ctx, ['customer', payment.customerId], ['order', payment.orderId])
      await runAction(ctx, ctx.tx, () => recordPayment({ ...payment, paymentDate: payment.paymentDate ?? doneAt(when).toISOString() }))
    },
  ),

  // ---- farm, settings, profile
  'farm.update': mutation(z.object({ name: z.string().min(1).max(200), location: text, capacity: int.min(0) }), (ctx, args) =>
    runAction(ctx, ctx.tx, () => updateFarmInfo(args)),
  ),
  'farm.country': mutation(z.object({ country: z.string().length(2), settingsId: id }), (ctx, args) =>
    runAction(ctx, ctx.tx, () => setFarmCountry(args.country), { ids: { farmSettings: [args.settingsId] } }),
  ),
  'farm_settings.update': mutation(
    z.object({
      settingsId: id,
      eggRecordReminderTime: maybe(z.string().max(10)),
      feedRecordReminderTime: maybe(z.string().max(10)),
      defaultEggUnit: maybe(z.string().max(20)),
      allowEggUnitChange: maybe(z.boolean()),
      defaultEggSortMode: maybe(z.string().max(20)),
      allowEggSortModeChange: maybe(z.boolean()),
    }),
    async (ctx, { settingsId, ...settings }) => {
      leadersOnly(ctx)
      await runAction(ctx, ctx.tx, () => updateFarmSettings(settings), { ids: { farmSettings: [settingsId] } })
    },
  ),
  'sales_settings.update': mutation(
    z.object({
      settingsId: id,
      allowBatchOverride: z.boolean(),
      allowWorkerDiscounts: z.boolean(),
      defaultDiscountType: z.enum(['flat', 'percent', 'item']),
    }),
    async (ctx, { settingsId, ...settings }) => {
      leadersOnly(ctx)
      await runAction(ctx, ctx.tx, () => updateSalesSettings(settings), { ids: { salesSettings: [settingsId] } })
    },
  ),
  'profile.update': mutation(
    z.object({ firstname: z.string().max(200), middleName: z.string().max(200), surname: z.string().max(200) }),
    // Only the names: the action would also take a new password.
    (ctx, { firstname, middleName, surname }) =>
      runAction(ctx, ctx.tx, () => updateProfile({ firstname, middleName, surname } as Parameters<typeof updateProfile>[0])),
  ),
}
