// The house and flock actions share their code with desktop sync. These tests
// pin what the actions do, and passed unchanged before that code was moved.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tx = {
    house: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    livestock: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
    deleteLog: { create: vi.fn() },
  }
  return { tx, user: vi.fn(), session: vi.fn(), membership: vi.fn(), farm: vi.fn(), limit: vi.fn() }
})

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), cache: <T,>(fn: T) => fn }))
vi.mock('@/auth', () => ({ auth: mocks.session }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: <T,>(fn: T) => fn }))
vi.mock('@/lib/performance/cache-tags', () => ({ revalidateFarmPerformanceCaches: vi.fn() }))
vi.mock('@/lib/performance/rate-limit', () => ({
  checkRateLimit: mocks.limit,
  rateLimitActionError: () => ({ success: false, error: 'Too many requests. Please wait and try again.' }),
}))
vi.mock('@/lib/billing/subscription-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isStaffMemberLocked: vi.fn(async () => false),
}))
vi.mock('@/lib/db', () => ({
  default: {
    user: { findUnique: mocks.user },
    farmMember: { findUnique: mocks.membership },
    farm: { findUnique: mocks.farm },
    $withFarmContext: (_user: string, _farm: string, run: (tx: unknown) => Promise<unknown>) => (async () => run(mocks.tx))(),
  },
}))

import { createBatch, deleteBatch, restoreBatch, updateBatch } from '@/lib/actions/batch-actions'
import { createHouse } from '@/lib/actions/dashboard-actions'
import { deleteHouse, updateHouse } from '@/lib/actions/house-actions'
import { checkWorkerPermissions } from '@/lib/actions/staff-actions'

const { tx } = mocks

function as(role: 'OWNER' | 'MANAGER' | 'WORKER', permissions: Record<string, boolean> = {}) {
  const owns = role === 'OWNER'
  mocks.session.mockResolvedValue({ user: { id: 'u1', activeFarmId: 'f1', sessionVersion: 1, role } })
  mocks.user.mockResolvedValue({
    role,
    sessionVersion: 1,
    securityNotice: null,
    farms: owns ? [{ id: 'f1' }] : [],
    memberships: [{ farmId: 'f1', role }],
    userPermissions: [{ farmId: 'f1', ...permissions }],
  })
  mocks.membership.mockResolvedValue({ role })
  mocks.farm.mockResolvedValue({ id: 'f1', userId: owns ? 'u1' : 'someone' })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.limit.mockResolvedValue({ ok: true })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const model of Object.values(tx)) for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'row' })
})

describe('houses', () => {
  it.each(['OWNER', 'MANAGER'] as const)('%s can add, change and delete', async (role) => {
    as(role)
    tx.house.update.mockResolvedValue({ id: 'h1', currentTemperature: '21.50', currentHumidity: null })
    expect(await createHouse({ houseNumber: 'House 1', capacity: 500 })).toEqual({ success: true, house: { id: 'row' } })
    expect(tx.house.create).toHaveBeenCalledWith({ data: { name: 'House 1', capacity: 500, farmId: 'f1', userId: 'u1' } })
    expect(await updateHouse('h1', { name: 'A', capacity: 2 })).toEqual({
      success: true,
      house: { id: 'h1', currentTemperature: 21.5, currentHumidity: null },
    })
    expect(tx.house.update).toHaveBeenCalledWith({ where: { id: 'h1', farmId: 'f1' }, data: { name: 'A', capacity: 2 } })
    expect(await deleteHouse('h1')).toEqual({ success: true })
    expect(tx.house.delete).toHaveBeenCalledWith({ where: { id: 'h1', farmId: 'f1' } })
  })

  it('a worker cannot, even with the houses permission', async () => {
    as('WORKER', { canEditHouses: true })
    await expect(createHouse({ houseNumber: 'x', capacity: 1 })).rejects.toThrow('Unauthorized')
    expect(await updateHouse('h1', { name: 'A' })).toEqual({ success: false, error: 'Unauthorized' })
    expect(await deleteHouse('h1')).toEqual({ success: false, error: 'Unauthorized' })
    expect(tx.house.update).not.toHaveBeenCalled()
  })

  it('says so when the database refuses', async () => {
    as('OWNER')
    for (const fn of Object.values(tx.house)) fn.mockRejectedValue(new Error('no'))
    expect(await createHouse({ houseNumber: 'x', capacity: 1 })).toEqual({ success: false, error: 'Failed to create house' })
    expect(await updateHouse('h1', {})).toEqual({ success: false, error: 'Failed to update house' })
    expect(await deleteHouse('h1')).toEqual({ success: false, error: 'Failed to delete house' })
  })
})

describe('flocks', () => {
  const flock = { houseId: 'h1', breedType: 'isa_brown', initialCount: 300, arrivalDate: '2026-12-01', batchName: 'Layers' }

  it('adds one, broilers unless told otherwise', async () => {
    as('WORKER', { canEditBatches: true })
    expect(await createBatch(flock)).toEqual({ success: true, id: 'row', batch: { id: 'row' } })
    // An id sent from the browser is ignored.
    await createBatch({ ...flock, type: 'POULTRY_LAYER', id: 'chosen' } as typeof flock)
    const saved = {
      houseId: 'h1',
      farmId: 'f1',
      breedType: 'isa_brown',
      type: 'POULTRY_BROILER',
      batchName: 'Layers',
      initialCount: 300,
      currentCount: 300,
      arrivalDate: new Date('2026-12-01'),
      status: 'active',
      userId: 'u1',
    }
    expect(tx.livestock.create.mock.calls).toEqual([[{ data: saved }], [{ data: { ...saved, type: 'POULTRY_LAYER' } }]])
  })

  it('moves the current count with the starting count', async () => {
    as('OWNER')
    tx.livestock.findUnique.mockResolvedValue({ initialCount: 300, currentCount: 280 })
    await updateBatch('b1', { initialCount: 310, arrivalDate: '2026-12-02' })
    expect(tx.livestock.update).toHaveBeenLastCalledWith({
      where: { id: 'b1', farmId: 'f1' },
      data: { initialCount: 310, currentCount: 290, arrivalDate: new Date('2026-12-02') },
    })
    await updateBatch('b1', { initialCount: 300, currentCount: 5 })
    expect(tx.livestock.update).toHaveBeenLastCalledWith({
      where: { id: 'b1', farmId: 'f1' },
      data: { initialCount: 300, currentCount: 5, arrivalDate: undefined },
    })
    tx.livestock.findUnique.mockResolvedValue(null)
    expect(await updateBatch('b1', {})).toEqual({ success: false, error: 'Batch not found' })
  })

  it('deletes with a reason and a copy, and restores', async () => {
    as('MANAGER')
    expect(await deleteBatch('b1', ' no ')).toEqual({ success: false, error: 'A valid reason is required for deletion' })
    expect(await deleteBatch('b1', ' Sold them all ')).toEqual({ success: true })
    expect(tx.deleteLog.create).toHaveBeenCalledWith({
      data: { userId: 'u1', farmId: 'f1', tableName: 'livestock', deletedDataCsv: '{"id":"row"}', reason: 'Sold them all' },
    })
    expect(tx.livestock.update).toHaveBeenLastCalledWith({ where: { id: 'b1', farmId: 'f1' }, data: { isDeleted: true, deletedAt: expect.any(Date) } })
    expect(await restoreBatch('b1')).toEqual({ success: true })
    expect(tx.livestock.update).toHaveBeenLastCalledWith({ where: { id: 'b1', farmId: 'f1' }, data: { isDeleted: false, deletedAt: null } })
  })

  it('needs the permission and respects the limit', async () => {
    as('WORKER', { canViewBatches: true })
    const refused = { success: false, error: 'Unauthorized: Missing Edit Batches Permission' }
    expect(await createBatch(flock)).toEqual(refused)
    expect(await updateBatch('b1', {})).toEqual(refused)
    expect(await deleteBatch('b1', 'Sold them all')).toEqual(refused)
    expect(await restoreBatch('b1')).toEqual(refused)
    as('OWNER')
    mocks.limit.mockResolvedValue({ ok: false })
    expect((await createBatch(flock)).success).toBe(false)
    expect(tx.livestock.create).not.toHaveBeenCalled()
  })
})

describe('checkWorkerPermissions', () => {
  it('lets owners and managers do everything, and staff what they were given', async () => {
    for (const role of ['OWNER', 'MANAGER'] as const) {
      as(role)
      expect(await checkWorkerPermissions('finance', 'edit')).toBe(true)
    }
    as('WORKER', { canViewEggs: true, canEditFeeding: true })
    expect(await checkWorkerPermissions('eggs', 'view')).toBe(true)
    expect(await checkWorkerPermissions('eggs', 'edit')).toBe(false)
    expect(await checkWorkerPermissions('feeding', 'view')).toBe(true)
    expect(await checkWorkerPermissions('feeding', 'edit')).toBe(true)
    expect(await checkWorkerPermissions('finance', 'view')).toBe(false)
  })
})
