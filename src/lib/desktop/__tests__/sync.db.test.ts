// @vitest-environment node
//
// Desktop sign-in and sync against a real Postgres, because the parts that can
// lose data live in triggers and transactions. Skipped unless
// SYNC_TEST_DATABASE_URL names a THROWAWAY database (see docs/desktop-sync.md).
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, verify } from 'crypto'
import bcrypt from 'bcryptjs'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const url = process.env.SYNC_TEST_DATABASE_URL
const keys = vi.hoisted(() => {
  if (process.env.SYNC_TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.SYNC_TEST_DATABASE_URL
    process.env.DIRECT_URL = process.env.SYNC_TEST_DATABASE_URL
  }
  return {} as { publicKey?: import('crypto').KeyObject }
})
// The shared setup swaps the database for a stand-in; these tests are about the real one.
vi.unmock('@/lib/db')
vi.unmock('@prisma/client')
const session = vi.hoisted(() => vi.fn())
vi.mock('@/auth', () => ({ auth: session }))
vi.mock('react', async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }))
vi.mock('@/lib/performance/cache-tags', () => ({ revalidateFarmPerformanceCaches: vi.fn() }))
vi.mock('@/lib/performance/rate-limit', async (original) => ({
  ...(await original<object>()),
  checkRateLimit: vi.fn(async () => ({ ok: true })),
}))

import prisma from '@/lib/db'
import { connectComputer } from '@/app/connect-computer/actions'
import { POST as exchange } from '@/app/api/desktop/auth/exchange/route'
import { POST as login } from '@/app/api/desktop/auth/login/route'
import { POST as refresh } from '@/app/api/desktop/auth/refresh/route'
import { POST as logout } from '@/app/api/desktop/auth/logout/route'
import { POST as changePassword } from '@/app/api/desktop/auth/change-password/route'
import { GET as pull } from '@/app/api/desktop/sync/pull/route'
import { POST as push } from '@/app/api/desktop/sync/push/route'
import { SYNC_TABLES } from '../sync-tables'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const PASSWORD = 'Hens-and-eggs-42'

const post = async (route: (r: Request) => Promise<Response>, body: unknown, token?: string) => {
  const res = await route(
    new Request('http://localhost/api/desktop', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )
  return { status: res.status, body: (await res.json()) as Json }
}
const get = async (token: string, query: Record<string, string>) => {
  const res = await pull(
    new Request(`http://localhost/api/desktop/sync/pull?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  return { status: res.status, body: (await res.json()) as Json }
}

/** Follows the pages the way the desktop does. */
async function pullAll(token: string, farmId: string, cursor?: string, limit = '500') {
  const changes: Json[] = []
  let reset = false
  for (;;) {
    const { status, body } = await get(token, { farmId, limit, ...(cursor ? { cursor } : {}) })
    expect(status).toBe(200)
    changes.push(...body.changes)
    reset ||= body.reset
    cursor = body.nextCursor as string
    if (!body.hasMore) return { changes, cursor, reset }
  }
}
const tablesIn = (changes: Json[]) => [...new Set(changes.map((c) => c.table as string))].sort()

let seq = 0
async function makeFarm(name = 'Farm') {
  const n = `${Date.now()}${seq++}`
  const owner = await prisma.user.create({
    data: { email: `owner${n}@example.com`, firstname: 'Ama', surname: 'Owusu', phoneNumber: `+23324${n.slice(-7)}`, password: await bcrypt.hash(PASSWORD, 4) },
  })
  const farm = await prisma.farm.create({ data: { name, capacity: 1000, userId: owner.id } })
  await prisma.farmMember.create({ data: { farmId: farm.id, userId: owner.id, role: 'OWNER' } })
  return { owner, farm }
}
async function addWorker(farmId: string, permissions: Record<string, boolean>, user: Record<string, unknown> = {}) {
  const worker = await prisma.user.create({
    data: { email: `worker${Date.now()}${seq++}@example.com`, firstname: 'Kofi', surname: 'Mensah', role: 'WORKER', password: await bcrypt.hash(PASSWORD, 4), ...user },
  })
  await prisma.farmMember.create({ data: { farmId, userId: worker.id, role: 'WORKER' } })
  await prisma.userPermission.create({ data: { farmId, userId: worker.id, ...permissions } })
  return worker
}
async function signIn(email: string | null, hardwareId = `PC-${randomUUID()}`, password = PASSWORD) {
  const { status, body } = await post(login, { identifier: email, password, hardwareId, deviceName: 'Office PC' })
  expect(body.error).toBeUndefined()
  expect(status).toBe(200)
  return { token: body.accessToken as string, refreshToken: body.refreshToken as string, body, hardwareId }
}
const change = (name: string, args: unknown, mutationId: string = randomUUID()) => ({ mutationId, name, args, clientCreatedAt: '2026-12-22T09:00:00.000Z' })
const house = (id: string, name = 'House 1') => change('house.create', { id, name, capacity: 500, at: '2026-12-22T09:00:00.000Z' })
const flock = (id: string, houseId: string) =>
  change('flock.create', { id, houseId, batchName: 'Layers', type: 'POULTRY_LAYER', breedType: 'isa_brown', initialCount: 300, arrivalDate: '2026-12-01', at: 'x' })

describe.skipIf(!url)('desktop sync on Postgres', () => {
  beforeAll(async () => {
    process.env.DESKTOP_JWT_SECRET = 'test-secret-test-secret-test-secret'
    const pair = generateKeyPairSync('ed25519')
    process.env.DESKTOP_LICENSE_SIGNING_KEY = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    keys.publicKey = createPublicKey(pair.privateKey)
  })
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  describe('signing in', () => {
    it('gives tokens, rights and a licence the app can check with the public key', async () => {
      const { owner, farm } = await makeFarm()
      const { body } = await signIn(owner.phoneNumber, 'pc 12 34 ab')
      expect(body.farms).toHaveLength(1)
      expect(body.farms[0]).toMatchObject({ id: farm.id, role: 'OWNER', isOwner: true })
      const [payload, signature] = body.farms[0].license.split('.')
      expect(verify(null, Buffer.from(payload), keys.publicKey!, Buffer.from(signature, 'base64url'))).toBe(true)
      expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({ farmId: farm.id, hardwareId: 'PC1234AB', status: 'TRIAL' })
      expect(JSON.stringify(body)).not.toMatch(/password"|\$2[aby]\$/)
      await prisma.deviceRegistration.deleteMany({ where: { hardwareId: 'PC1234AB' } })
    })

    it('says the same for a wrong password and an unknown person', async () => {
      const { owner } = await makeFarm()
      const wrong = await post(login, { identifier: owner.email, password: 'nope', hardwareId: 'PC-WRONG1' })
      const unknown = await post(login, { identifier: 'nobody@example.com', password: 'nope', hardwareId: 'PC-WRONG1' })
      expect(wrong.status).toBe(401)
      expect(wrong.body).toEqual(unknown.body)
    })

    it('refuses a computer that is registered to a farm the person cannot open', async () => {
      const a = await makeFarm()
      const b = await makeFarm()
      const { hardwareId } = await signIn(a.owner.email)
      const other = await post(login, { identifier: b.owner.email, password: PASSWORD, hardwareId })
      expect([other.status, other.body.error.code]).toEqual([409, 'DEVICE_ON_ANOTHER_FARM'])
    })

    it('makes someone with an invite code choose a password before anything else', async () => {
      const { farm } = await makeFarm()
      const worker = await addWorker(farm.id, { canViewEggs: true }, {
        password: await bcrypt.hash('ABCD2345', 4),
        mustChangePassword: true,
        inviteCodeExpiresAt: new Date(Date.now() + 3_600_000),
      })
      const { token, body } = await signIn(worker.email, undefined, 'ABCD2345')
      expect(body.user.mustChangePassword).toBe(true)
      expect((await get(token, { farmId: farm.id })).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED')
      expect((await post(changePassword, { newPassword: 'x' }, token)).body.error.code).toBe('PASSWORD_REJECTED')
      const changed = await post(changePassword, { newPassword: PASSWORD }, token)
      expect(changed.status).toBe(200)
      expect((await get(changed.body.accessToken, { farmId: farm.id })).status).toBe(200)
      expect((await post(changePassword, { newPassword: 'Another-one-77' }, token)).status).toBe(401)
      await signIn(worker.email)
    })
  })

  describe('signing in through the browser', () => {
    const verifier = 'v'.repeat(43)
    const request = { challenge: createHash('sha256').update(verifier).digest('base64url'), state: 'state-state-state', port: 50123, name: 'Office PC' }
    const connect = async (over: object = {}) => {
      const answer = await connectComputer({ ...request, ...over })
      return 'url' in answer ? new URL(answer.url) : answer
    }

    it('gives the desktop a code that works once, for the secret it was made for', async () => {
      const { owner, farm } = await makeFarm()
      // Google accounts have no password of their own.
      await prisma.user.update({ where: { id: owner.id }, data: { password: null } })
      session.mockResolvedValue({ user: { id: owner.id } })
      const url = (await connect()) as URL
      expect(url.origin).toBe('http://127.0.0.1:50123')
      expect(url.searchParams.get('state')).toBe('state-state-state')
      const code = url.searchParams.get('code')!
      const body = { code, verifier, hardwareId: `PC-${randomUUID()}` }
      const { status, body: account } = await post(exchange, body)
      expect(status).toBe(200)
      expect(account.farms[0].id).toBe(farm.id)
      expect((await get(account.accessToken, { farmId: farm.id })).status).toBe(200)
      expect((await post(refresh, { refreshToken: account.refreshToken })).status).toBe(200)
      expect((await post(exchange, body)).status).toBe(401)

      // Someone who saw the code but not the secret gets nothing, and uses it up.
      const seen = ((await connect()) as URL).searchParams.get('code')
      expect((await post(exchange, { ...body, code: seen, verifier: 'x'.repeat(43) })).status).toBe(401)
      expect((await post(exchange, { ...body, code: seen })).status).toBe(401)

      const late = ((await connect()) as URL).searchParams.get('code')
      await prisma.desktopSignInCode.updateMany({ where: { userId: owner.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
      expect((await post(exchange, { ...body, code: late })).status).toBe(401)
    })

    it('needs someone signed in, and a complete request', async () => {
      const { owner } = await makeFarm()
      session.mockResolvedValue(null)
      expect(await connect()).toEqual({ error: 'Sign in again' })
      session.mockResolvedValue({ user: { id: owner.id, mustChangePassword: true } })
      expect(await connect()).toEqual({ error: 'Sign in again' })
      session.mockResolvedValue({ user: { id: owner.id } })
      for (const bad of [{ port: 80 }, { port: '50123@evil.example' }, { challenge: 'short' }, { state: 'a&code=x' }]) {
        expect(await connect(bad)).toEqual({ error: 'This link is not complete. Start again from the app.' })
      }
    })
  })

  describe('staying signed in', () => {
    it('renews, forgives a lost answer, and ends the sign-in when an old token turns up', async () => {
      const { owner } = await makeFarm()
      const first = await signIn(owner.email)
      const second = await post(refresh, { refreshToken: first.refreshToken })
      expect(second.status).toBe(200)
      // The answer never arrived: the same token is sent again.
      const third = await post(refresh, { refreshToken: first.refreshToken })
      expect(third.status).toBe(200)
      expect((await post(refresh, { refreshToken: second.body.refreshToken })).status).toBe(401)
      const fourth = await post(refresh, { refreshToken: third.body.refreshToken })
      expect(fourth.status).toBe(200)
      // Two behind: a copy. Everything from this sign-in stops.
      expect((await post(refresh, { refreshToken: first.refreshToken })).body.error.code).toBe('SIGNED_OUT')
      expect((await post(refresh, { refreshToken: fourth.body.refreshToken })).status).toBe(401)
    })

    it('stops after a password change, a switched-off computer and signing out', async () => {
      const { owner } = await makeFarm()
      const a = await signIn(owner.email)
      await prisma.user.update({ where: { id: owner.id }, data: { password: await bcrypt.hash('Something-new-9', 4) } })
      expect((await post(refresh, { refreshToken: a.refreshToken })).body.error.code).toBe('PASSWORD_CHANGED')

      const b = await signIn(owner.email, a.hardwareId, 'Something-new-9')
      await post(logout, { refreshToken: b.refreshToken })
      expect((await post(refresh, { refreshToken: b.refreshToken })).body.error.code).toBe('SIGNED_OUT')

      const c = await signIn(owner.email, a.hardwareId, 'Something-new-9')
      await prisma.deviceRegistration.updateMany({ where: { hardwareId: a.hardwareId.toUpperCase() }, data: { isActive: false } })
      expect((await post(refresh, { refreshToken: c.refreshToken })).body.error.code).toBe('DEVICE_DEACTIVATED')
      expect((await get(c.token, { farmId: 'x' })).body.error.code).toBe('DEVICE_DEACTIVATED')
    })

    it('does not accept a token that was changed or made without a signature', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const [header, payload, signature] = token.split('.')
      const claims = { ...JSON.parse(Buffer.from(payload, 'base64url').toString()), sub: 'someone-else' }
      const forged = Buffer.from(JSON.stringify(claims)).toString('base64url')
      const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')
      for (const bad of [`${header}.${forged}.${signature}`, `${none}.${forged}.`, `${none}.${payload}.${signature}`, 'x']) {
        expect((await get(bad, { farmId: farm.id })).status).toBe(401)
      }
    })
  })

  describe('pull', () => {
    it('reads every listed column, and sends decimals and dates as text', async () => {
      const { owner, farm } = await makeFarm()
      for (const [name, table] of Object.entries(SYNC_TABLES)) {
        const list = table.columns.map((c) => `"${c}"`).join(', ')
        await prisma.$queryRawUnsafe(`SELECT ${list} FROM "${name}" LIMIT 1`)
      }
      await prisma.supplier.create({ data: { farmId: farm.id, name: 'Agro', balanceOwed: '1234.50' } })
      const { token } = await signIn(owner.email)
      const { changes } = await pullAll(token, farm.id)
      const supplier = changes.find((c) => c.table === 'suppliers')!.row
      expect(supplier.balanceOwed).toMatch(/^1234\.50?$/)
      expect(supplier.createdAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/)
      expect(changes.find((c) => c.table === 'users')!.row).toMatchObject({ id: owner.id, firstname: 'Ama', email: owner.email })
      expect(JSON.stringify(changes)).not.toMatch(/password|\$2[aby]\$/)
    })

    it('pages through everything once, then sends only what is new', async () => {
      const { owner, farm } = await makeFarm()
      await prisma.customer.createMany({ data: Array.from({ length: 23 }, (_, i) => ({ farmId: farm.id, name: `Customer ${i}` })) })
      const { token } = await signIn(owner.email)
      const all = await pullAll(token, farm.id, undefined, '5')
      const customers = all.changes.filter((c) => c.table === 'customers').map((c) => c.row.id)
      expect(new Set(customers).size).toBe(23)
      expect(customers).toHaveLength(23)

      expect((await pullAll(token, farm.id, all.cursor)).changes).toEqual([])
      await prisma.customer.update({ where: { id: customers[0] }, data: { name: 'Renamed' } })
      const next = await pullAll(token, farm.id, all.cursor)
      expect(next.changes.map((c) => c.row.name)).toEqual(['Renamed'])
    })

    it('does not skip a change that is saved after a later one', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      let { cursor } = await pullAll(token, farm.id)

      let finish = () => {}
      const held = new Promise<void>((resolve) => (finish = resolve))
      let started = () => {}
      const written = new Promise<void>((resolve) => (started = resolve))
      const slow = prisma.$transaction(async (tx) => {
        await tx.customer.create({ data: { farmId: farm.id, name: 'Slow' } })
        started()
        await held
      }, { timeout: 15_000 })
      await written
      await prisma.customer.create({ data: { farmId: farm.id, name: 'Quick' } })

      const during = await pullAll(token, farm.id, cursor)
      cursor = during.cursor
      finish()
      await slow
      const after = await pullAll(token, farm.id, cursor)
      const names = [...during.changes, ...after.changes].map((c) => c.row.name).sort()
      expect(names).toEqual(['Quick', 'Slow'])
    })

    it('sends deletions, also of the parts of a deleted record', async () => {
      const { owner, farm } = await makeFarm()
      const recipe = await prisma.feedFormulation.create({ data: { farmId: farm.id, name: 'Mash', type: 'PRE_STARTER' } as never })
      const item = await prisma.inventory.create({ data: { farmId: farm.id, userId: owner.id, itemName: 'Maize', unit: 'kg', stockLevel: 5 } })
      const part = await prisma.feedFormulationIngredient.create({ data: { formulationId: recipe.id, inventoryId: item.id, quantity: 2, unit: 'kg' } as never })
      const { token } = await signIn(owner.email)
      const { cursor, changes } = await pullAll(token, farm.id)
      expect(changes.some((c) => c.table === 'feed_formulation_ingredients')).toBe(true)

      await prisma.$executeRaw`DELETE FROM feed_formulation_ingredients WHERE id = ${part.id}`
      await prisma.$executeRaw`DELETE FROM feed_formulations WHERE id = ${recipe.id}`
      expect((await pullAll(token, farm.id, cursor)).changes).toEqual([
        { table: 'feed_formulation_ingredients', op: 'delete', id: part.id },
        { table: 'feed_formulations', op: 'delete', id: recipe.id },
      ])
    })

    it('notes changes the phone app makes with its own database role', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const { cursor } = await pullAll(token, farm.id)
      await prisma.$executeRawUnsafe(
        `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF; END $$`,
      )
      await prisma.$executeRawUnsafe('GRANT INSERT ON customers TO authenticated')
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL ROLE authenticated')
        await tx.$executeRaw`INSERT INTO customers (id, "farmId", name, "updatedAt") VALUES (${randomUUID()}, ${farm.id}, 'From the phone', now())`
      })
      expect((await pullAll(token, farm.id, cursor)).changes.map((c) => c.row.name)).toEqual(['From the phone'])
    })

    it('never shows another farm', async () => {
      const a = await makeFarm('A')
      const b = await makeFarm('B')
      await prisma.customer.create({ data: { farmId: b.farm.id, name: 'Secret' } })
      const { token } = await signIn(a.owner.email)
      expect((await get(token, { farmId: b.farm.id })).body.error.code).toBe('NO_FARM_ACCESS')
      expect(JSON.stringify((await pullAll(token, a.farm.id)).changes)).not.toContain('Secret')
    })

    it('leaves out finance for staff without it, and loads it all once they get it', async () => {
      const { owner, farm } = await makeFarm()
      const home = await prisma.house.create({ data: { farmId: farm.id, name: 'H', capacity: 10, userId: owner.id } })
      const flockRow = await prisma.livestock.create({
        data: { farmId: farm.id, houseId: home.id, userId: owner.id, breedType: 'x', arrivalDate: new Date(), currentCount: 5, initialCount: 5, initialCostActual: '900' },
      })
      await prisma.expense.create({ data: { farmId: farm.id, userId: owner.id, amount: '70', category: 'FEED', expenseDate: new Date() } as never })
      const worker = await addWorker(farm.id, { canViewEggs: true })
      const { token } = await signIn(worker.email)
      const first = await pullAll(token, farm.id)
      expect(tablesIn(first.changes)).toEqual(['batches', 'farm_members', 'farms', 'houses', 'user_permissions', 'users'])
      expect(first.changes.find((c) => c.table === 'batches')!.row).toMatchObject({ id: flockRow.id, initialCostActual: null })
      const ownerRow = first.changes.find((c) => c.table === 'users' && c.row.id === owner.id)!.row
      expect(ownerRow).toMatchObject({ firstname: 'Ama', email: null, phone_number: null })

      await prisma.userPermission.updateMany({ where: { userId: worker.id }, data: { canViewFinance: true } })
      const second = await pullAll(token, farm.id, first.cursor)
      expect(second.reset).toBe(true)
      expect(tablesIn(second.changes)).toContain('expenses')
      expect(second.changes.find((c) => c.table === 'batches')!.row.initialCostActual).toMatch(/^900/)
      expect((await pullAll(token, farm.id, second.cursor)).reset).toBe(false)
    })

    it('closes the farm to a paused member', async () => {
      const { farm } = await makeFarm()
      const worker = await addWorker(farm.id, { canViewEggs: true })
      const { token } = await signIn(worker.email)
      await prisma.farmMember.updateMany({ where: { userId: worker.id }, data: { accessPausedAt: new Date() } })
      expect((await get(token, { farmId: farm.id })).body.error.code).toBe('NO_FARM_ACCESS')
    })

    it('starts over after the database is rebuilt from a dump', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const { cursor } = await pullAll(token, farm.id)
      await prisma.$executeRaw`UPDATE sync_changes SET sync_xid = 900000000000 WHERE farm_id = ${farm.id}`
      const again = await pullAll(token, farm.id, cursor)
      expect(again.reset).toBe(true)
      expect(tablesIn(again.changes)).toContain('farms')
    })
  })

  describe('push', () => {
    it('applies changes in order, and a repeated push changes nothing', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const [h, f] = [randomUUID(), randomUUID()]
      const batch = {
        farmId: farm.id,
        mutations: [
          house(h),
          flock(f, h),
          change('flock.update', { id: f, houseId: h, batchName: 'Layers A', type: 'POULTRY_LAYER', breedType: 'isa_brown', initialCount: 310, arrivalDate: '2026-12-01', status: 'active', growthTargetOverride: '' }),
        ],
      }
      const first = await post(push, batch, token)
      expect(first.body.results.map((r: Json) => r.status)).toEqual(['applied', 'applied', 'applied'])
      expect((await post(push, batch, token)).body).toEqual(first.body)
      expect(await prisma.livestock.findUnique({ where: { id: f } })).toMatchObject({ batchName: 'Layers A', initialCount: 310, currentCount: 310, farmId: farm.id, userId: owner.id })
      expect(await prisma.house.count({ where: { farmId: farm.id } })).toBe(1)
      const { changes } = await pullAll(token, farm.id)
      expect(changes.filter((c) => c.table === 'batches')).toHaveLength(1)
    })

    it('confirms a change to the computer that sent it, together with its effects', async () => {
      const { owner, farm } = await makeFarm()
      const here = await signIn(owner.email)
      const elsewhere = await signIn(owner.email)
      const { cursor } = await pullAll(here.token, farm.id)
      const id = randomUUID()
      const good = house(id)
      const bad = change('house.delete', { id: 'gone' })
      await post(push, { farmId: farm.id, mutations: [good, bad] }, here.token)
      const { changes } = await pullAll(here.token, farm.id, cursor)
      const outcomes = changes.filter((c) => c.table === 'sync_mutations').map((c) => c.row)
      expect(outcomes).toEqual([
        { id: good.mutationId, status: 'applied', error: null },
        { id: bad.mutationId, status: 'rejected', error: { code: 'NOT_FOUND', message: 'The record was deleted on another device' } },
      ])
      expect(changes.some((c) => c.table === 'houses' && c.row.id === id)).toBe(true)
      expect(tablesIn((await pullAll(elsewhere.token, farm.id, cursor)).changes)).toEqual(['houses'])
    })

    it('applies once when the same push arrives several times at the same moment', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const [h, f] = [randomUUID(), randomUUID()]
      await post(push, { farmId: farm.id, mutations: [house(h), flock(f, h)] }, token)
      const grow = change('flock.delete', { id: f, reason: 'Sold them all', deleteLogId: randomUUID() })
      const answers = await Promise.all(Array.from({ length: 5 }, () => post(push, { farmId: farm.id, mutations: [grow] }, token)))
      for (const a of answers) expect(a.body.results).toEqual([{ mutationId: grow.mutationId, status: 'applied' }])
      expect(await prisma.deleteLog.count({ where: { farmId: farm.id } })).toBe(1)
    })

    it('refuses one change with a reason and carries on with the rest', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const [h, f] = [randomUUID(), randomUUID()]
      const gone = change('house.update', { id: 'gone', name: 'X', capacity: 1 })
      const { body } = await post(push, {
        farmId: farm.id,
        mutations: [house(h), flock(f, h), gone, change('house.delete', { id: h }), change('flock.delete', { id: f, reason: 'no', deleteLogId: 'd' }), house(randomUUID(), 'House 2')],
      }, token)
      expect(body.results.map((r: Json) => r.error?.message ?? r.status)).toEqual([
        'applied',
        'applied',
        'The record was deleted on another device',
        'The record is used by, or depends on, another one',
        'A valid reason is required for deletion',
        'applied',
      ])
      expect(await prisma.livestock.findUnique({ where: { id: f } })).toMatchObject({ isDeleted: false })
      // The answer to a refused change is remembered too.
      const again = await post(push, { farmId: farm.id, mutations: [gone] }, token)
      expect(again.body.results[0].error.code).toBe('NOT_FOUND')
    })

    it('stops at a change it does not know, so nothing after it runs out of order', async () => {
      const { owner, farm } = await makeFarm()
      const { token } = await signIn(owner.email)
      const unknown = change('rocket.launch', {})
      const { body } = await post(push, { farmId: farm.id, mutations: [house(randomUUID()), unknown, house(randomUUID())] }, token)
      expect(body.results).toHaveLength(1)
      expect(body.stopped).toMatchObject({ mutationId: unknown.mutationId, code: 'UNSUPPORTED' })
      expect(await prisma.house.count({ where: { farmId: farm.id } })).toBe(1)
      const inherited = await post(push, { farmId: farm.id, mutations: [change('constructor', {})] }, token)
      expect(inherited.body.stopped.code).toBe('UNSUPPORTED')
    })

    it('checks rights, and cannot reach into another farm', async () => {
      const a = await makeFarm()
      const b = await makeFarm()
      const theirs = await prisma.house.create({ data: { farmId: b.farm.id, name: 'Theirs', capacity: 10, userId: b.owner.id } })
      const worker = await addWorker(a.farm.id, { canEditEggs: true })
      const staff = await signIn(worker.email)
      const refused = await post(push, { farmId: a.farm.id, mutations: [house(randomUUID()), flock(randomUUID(), theirs.id)] }, staff.token)
      expect(refused.body.results.map((r: Json) => r.error.code)).toEqual(['FORBIDDEN', 'FORBIDDEN'])

      const boss = await signIn(a.owner.email)
      const mine = randomUUID()
      const { body } = await post(push, {
        farmId: a.farm.id,
        mutations: [
          change('house.update', { id: theirs.id, name: 'Mine now', capacity: 1 }),
          change('house.delete', { id: theirs.id }),
          flock(mine, theirs.id),
          house(theirs.id, 'Same id'),
        ],
      }, boss.token)
      expect(body.results.map((r: Json) => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected'])
      expect(await prisma.house.findUnique({ where: { id: theirs.id } })).toMatchObject({ name: 'Theirs', farmId: b.farm.id })
      expect(await prisma.livestock.findUnique({ where: { id: mine } })).toBeNull()
      expect((await post(push, { farmId: b.farm.id, mutations: [] }, boss.token)).status).toBe(403)
    })

    it('keeps changes waiting when the plan has ended, but still lets the farm be read', async () => {
      const { owner, farm } = await makeFarm()
      await prisma.farm.update({ where: { id: farm.id }, data: { trialExpiresAt: new Date('2026-01-01') } })
      const { token, body } = await signIn(owner.email)
      expect(JSON.parse(Buffer.from(body.farms[0].license.split('.')[0], 'base64url').toString()).status).toBe('LOCKED')
      const sent = await post(push, { farmId: farm.id, mutations: [house(randomUUID())] }, token)
      expect([sent.status, sent.body.error.code]).toEqual([402, 'FARM_LOCKED'])
      expect((await get(token, { farmId: farm.id })).status).toBe(200)
    })
  })
})
