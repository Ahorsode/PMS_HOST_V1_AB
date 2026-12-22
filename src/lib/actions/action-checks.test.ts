// Who may call the actions behind the feed, health, sales, flock and settings
// buttons, and that they only touch the caller's own farm.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  /** Which farm each known record is on. */
  const farmOf: Record<string, string> = {}
  /** Saves that went through, as "model.method". */
  const saved: string[] = []
  type Args = { where?: { id?: string; farmId?: string }; data?: Record<string, unknown>; create?: Record<string, unknown> }
  const visible = (where: Args['where']) => !!where?.id && where.id in farmOf && (where.farmId === undefined || where.farmId === farmOf[where.id])
  const row = (id: string) => ({
    id, farmId: farmOf[id], status: 'PENDING', stockLevel: 100, itemName: 'Item', totalAmount: 10, items: [], usageType: 'QUANTITY', quantity: null,
    vaccineName: 'x', medicationName: 'x', isolationCount: 5, currentCount: 50, initialCount: 50, balanceOwed: 0,
  })
  /** Rows created along with a record come back as a list, as from the database. */
  const withRows = (data: Args['data'] = {}) =>
    Object.fromEntries(Object.entries(data).map(([key, value]) => {
      const rows = (value as { create?: unknown } | null)?.create
      return [key, Array.isArray(rows) ? rows : value]
    }))
  /** Records made during a test are known from then on, like the rest. */
  const made = (name: string, data: Args['data'], method = 'create') => {
    const id = `new-${name}`
    farmOf[id] = 'mine'
    saved.push(`${name}.${method}`)
    return { id, stockLevel: 1, ...withRows(data) }
  }
  const model = (name: string) => ({
    findFirst: async ({ where }: Args) => (visible(where) ? row(where!.id!) : null),
    findUnique: async ({ where }: Args) => (visible(where) ? row(where!.id!) : null),
    findMany: async () => [],
    count: async () => 0,
    create: async ({ data }: Args) => made(name, data),
    upsert: async ({ create }: Args) => made(name, create, 'upsert'),
    update: async ({ where }: Args) => {
      if (!visible(where)) throw new Error('Record to update not found')
      saved.push(`${name}.update`)
      return row(where!.id!)
    },
    delete: async ({ where }: Args) => {
      if (!visible(where)) throw new Error('Record to delete does not exist')
      saved.push(`${name}.delete`)
      return row(where!.id!)
    },
    updateMany: async ({ where }: Args) => (visible(where) ? (saved.push(`${name}.update`), { count: 1 }) : { count: 0 }),
    deleteMany: async ({ where }: Args) => (visible(where) ? (saved.push(`${name}.delete`), { count: 1 }) : { count: 0 }),
  })
  const models: Record<string, unknown> = {}
  const db: Record<string, unknown> = new Proxy(models, {
    get(target, prop: string) {
      if (prop === 'then') return undefined
      if (prop === '$transaction') return async (work: (tx: unknown) => unknown) => work(db)
      if (prop === '$withFarmContext') return async (_u: string, _f: string, work: (tx: unknown) => unknown) => work(db)
      return (target[prop] ??= model(prop))
    },
  })
  return { db, farmOf, saved, who: vi.fn() }
})

vi.mock('@/lib/db', () => ({ default: mocks.db }))
vi.mock('@/lib/auth/auth-utils', async () => {
  const hasPermission = (role: string, permissions: Record<string, boolean>, action: string) =>
    role === 'OWNER' || role === 'MANAGER' || (action === 'EDIT_SALES' && !!permissions?.canEditSales)
  return { getAuthContext: mocks.who, hasPermission, SECURITY_PERMISSION_UPDATE_MESSAGE: '' }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: <T,>(fn: T) => fn }))
vi.mock('@/lib/performance/rate-limit', () => ({ checkRateLimit: vi.fn(async () => ({ ok: true })), rateLimitActionError: vi.fn() }))
vi.mock('@/lib/farm/farm-currency', () => ({ getFarmCurrency: vi.fn(async () => 'GHS') }))

import { createBatch, updateBatch } from './batch-actions'
import { createCustomer } from './customer-actions'
import { logWeight } from './dashboard-actions'
import { createEggProduction } from './egg-actions'
import { createFeedFormulation, createFeedingLog, deleteFeedFormulation, deleteFeedingLog, restoreFeedingLog, updateFeedingLog } from './feed-actions'
import { deleteHealthSchedule, updateHealthScheduleStatus } from './health-actions'
import { createOrder, updateOrderStatus } from './order-actions'
import { createMedicationSchedule, createVaccinationSchedule, updateFarmSettings, updateReorderLevel, updateSalesSettings } from './preference-actions'

type Role = 'OWNER' | 'MANAGER' | 'WORKER' | 'CASHIER' | 'ACCOUNTANT'
const as = (role: Role, permissions: Record<string, boolean> = {}) =>
  mocks.who.mockResolvedValue({ userId: 'u1', activeFarmId: 'mine', role, permissions, isFarmOwner: role === 'OWNER', membershipRole: role })

/** Whether the action went through; refusals are returned or thrown. */
const allowed = async (action: () => Promise<unknown>) => {
  mocks.saved.length = 0
  const result = await action().catch(() => ({ success: false }))
  const ok = (result as { success?: boolean } | null)?.success !== false
  // A refusal must come before anything is saved.
  if (!ok) expect(mocks.saved).toEqual([])
  return ok
}

/** Every action, aimed at the records of `farm` ("mine" or "theirs"). */
const actions = (farm: string): Record<string, () => Promise<unknown>> => {
  const id = (what: string) => `${farm}-${what}`
  const date = '2026-12-22'
  return {
    createFeedFormulation: () => createFeedFormulation({ name: 'Mix', type: 'GROWER', ingredients: [{ inventoryId: id('feed'), quantity: 1 }] }),
    deleteFeedFormulation: () => deleteFeedFormulation(id('recipe')),
    createFeedingLog: () => createFeedingLog({ batchId: id('flock'), feedTypeId: id('feed'), amountConsumed: 1, logDate: date }),
    updateFeedingLog: () => updateFeedingLog(id('feeding'), { amountConsumed: 2, feedTypeId: 'mine-feed' }),
    deleteFeedingLog: () => deleteFeedingLog(id('feeding'), 'Entered twice'),
    restoreFeedingLog: () => restoreFeedingLog(id('feeding')),
    updateHealthScheduleStatus: () => updateHealthScheduleStatus({ type: 'VACCINATION', id: id('shot'), status: 'CANCELLED' }),
    deleteHealthSchedule: () => deleteHealthSchedule({ type: 'VACCINATION', id: id('shot') }),
    createVaccinationSchedule: () => createVaccinationSchedule({ livestockId: id('flock'), vaccineName: 'x', scheduledDate: new Date(date) }),
    createMedicationSchedule: () => createMedicationSchedule({ livestockId: id('flock'), medicationName: 'x', scheduledDate: new Date(date) }),
    updateOrderStatus: () => updateOrderStatus(id('order'), 'CANCELLED'),
    updateReorderLevel: () => updateReorderLevel(id('feed'), 5),
    logWeight: () => logWeight({ batchId: id('flock'), averageWeight: 1.5, logDate: date }),
    createEggProduction: () => createEggProduction({ batchId: id('flock'), eggsCollected: 5, logDate: date }),
    createBatch: () => createBatch({ houseId: id('house'), breedType: 'x', initialCount: 5, arrivalDate: date }),
    updateBatch: () => updateBatch('mine-flock', { houseId: id('house') }),
    createOrder: () => createOrder({ customerId: id('customer'), paymentMethod: 'CASH', totalCashReceived: 5, items: [{ description: 'Manure', quantity: 1, unitPrice: 5 }] }),
  }
}
/** Actions that name no record. */
const plain: Record<string, () => Promise<unknown>> = {
  createCustomer: () => createCustomer({ name: 'Yaa' }),
  updateFarmSettings: () => updateFarmSettings({ defaultEggUnit: 'crate' }),
  updateSalesSettings: () => updateSalesSettings({ allowWorkerDiscounts: true }),
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const farm of ['mine', 'theirs']) {
    for (const what of ['flock', 'house', 'feed', 'recipe', 'feeding', 'shot', 'order', 'customer']) mocks.farmOf[`${farm}-${what}`] = farm
  }
})

describe('farm', () => {
  it.each(Object.keys(actions('theirs')))("%s refuses another farm's record, even for an owner", async (name) => {
    as('OWNER')
    expect(await allowed(actions('theirs')[name])).toBe(false)
    expect(await allowed(actions('mine')[name])).toBe(true)
  })

  it('does not move a feeding to a stock item of another farm', async () => {
    as('OWNER')
    expect(await allowed(() => updateFeedingLog('mine-feeding', { amountConsumed: 1, feedTypeId: 'theirs-feed' }))).toBe(false)
    expect(await allowed(() => updateFeedingLog('mine-feeding', { amountConsumed: 1, feedTypeId: null }))).toBe(true)
  })
})

describe('permission', () => {
  const all = { ...actions('mine'), ...plain }
  const feeding = ['createFeedFormulation', 'deleteFeedFormulation', 'createFeedingLog', 'updateFeedingLog', 'deleteFeedingLog', 'restoreFeedingLog']
  const health = ['updateHealthScheduleStatus', 'deleteHealthSchedule', 'createVaccinationSchedule', 'createMedicationSchedule']
  const settings = ['updateFarmSettings', 'updateSalesSettings', 'updateReorderLevel']
  const may = async () => {
    const list: string[] = []
    for (const [name, action] of Object.entries(all)) if (await allowed(action)) list.push(name)
    return list.sort()
  }

  it.each(['OWNER', 'MANAGER'] as const)('lets the %s do everything', async (role) => {
    as(role)
    expect(await may()).toEqual(Object.keys(all).sort())
  })

  it('lets a member without edit permissions do nothing', async () => {
    as('ACCOUNTANT', { canViewSales: true, canViewFeeding: true, canViewHealth: true, canViewCustomers: true })
    expect(await may()).toEqual([])
  })

  it('keeps what each permission shows buttons for', async () => {
    as('ACCOUNTANT', { canEditFeeding: true })
    expect(await may()).toEqual([...feeding].sort())
    as('ACCOUNTANT', { canEditHealth: true })
    expect(await may()).toEqual([...health].sort())
    as('ACCOUNTANT', { canEditCustomers: true })
    expect(await may()).toEqual(['createCustomer'])
    as('ACCOUNTANT', { canEditBatches: true })
    expect(await may()).toEqual(['createBatch', 'logWeight', 'updateBatch'])
    // A customer can also be added while recording a sale.
    as('CASHIER', { canViewSales: true, canEditSales: true, canViewFinance: true })
    expect(await may()).toEqual(expect.arrayContaining(['createCustomer', 'updateOrderStatus']))
    as('MANAGER')
    expect(await may()).toEqual(expect.arrayContaining(settings))
  })

  it('lets a worker log weights whatever their permissions', async () => {
    as('WORKER')
    expect(await may()).toEqual(['logWeight'])
  })

  it('takes nothing from a worker with the usual permissions', async () => {
    as('WORKER', {
      canViewEggs: true, canEditEggs: true, canViewFeeding: true, canEditFeeding: true, canViewMortality: true, canEditMortality: true,
      canViewHealth: true, canEditHealth: true, canViewBatches: true,
    })
    expect(await may()).toEqual([...feeding, ...health, 'createEggProduction', 'logWeight'].sort())
  })
})
