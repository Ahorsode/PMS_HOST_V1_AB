// @vitest-environment node
import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@prisma/client')
const real = vi.hoisted(() => ({ customer: { create: vi.fn() }, $transaction: vi.fn() }))
vi.mock('@/lib/db', () => ({ default: real }))

import prisma from '@/lib/db-scoped'
import { ServiceError } from '@/lib/services/context'
import { actionTime, desktopScope, newRecordId, runAction } from '../action-scope'
import type { FarmContext } from '../session'

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = prisma as any
const who = { userId: 'u1', activeFarmId: 'f1', farmId: 'f1', role: 'OWNER' } as unknown as FarmContext
const tx = {
  customer: { create: vi.fn(async (args: any) => args.data), update: vi.fn() },
  order: { create: vi.fn(async (args: any) => args.data) },
  farmSettings: { upsert: vi.fn(async (args: any) => args.create) },
}
const dbError = (code: string) => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: '6' })

beforeEach(() => vi.clearAllMocks())

describe('runAction', () => {
  it('sends every way of writing to the shared transaction, only while it runs', async () => {
    await runAction(who, tx, async () => {
      expect(desktopScope()?.who).toBe(who)
      await db.customer.create({ data: { name: 'direct' } })
      await db.$transaction(async (inner: any) => inner.customer.create({ data: { name: 'in a transaction' } }))
      await db.$transaction([db.customer.create({ data: { name: 'in a list' } })])
      await db.$withFarmContext('u', 'f', async (inner: any) => inner.customer.create({ data: { name: 'on a farm' } }))
    })
    expect(tx.customer.create.mock.calls.map(([a]: any) => a.data.name)).toEqual(['direct', 'in a transaction', 'in a list', 'on a farm'])
    expect(real.customer.create).not.toHaveBeenCalled()
    expect(real.$transaction).not.toHaveBeenCalled()

    expect(desktopScope()).toBeUndefined()
    await db.customer.create({ data: { name: 'the web' } })
    expect(real.customer.create).toHaveBeenCalledOnce()
  })

  it('gives new records the ids and dates of the desktop, also inside others', async () => {
    const done = new Date('2026-12-21T09:00:00Z')
    const made: any[] = []
    await runAction(
      who,
      tx,
      async () => {
        made.push(await db.order.create({ data: { items: { create: [{ n: 1 }, { n: 2 }, { n: 3 }] } } }))
        made.push(await db.customer.create({ data: { name: 'b' } }), await db.customer.create({ data: { id: 'own', name: 'a' } }))
        made.push(await db.farmSettings.upsert({ create: { x: 1 }, update: {} }), newRecordId('expense'), actionTime())
      },
      {
        ids: { order: ['o1'], orderItem: ['i1', 'i2'], customer: (c) => (c.name === 'b' ? 'c-b' : undefined), farmSettings: ['s1'], expense: ['e1'] },
        set: { order: { orderDate: done } },
        now: done,
      },
    )
    expect(made).toEqual([
      { id: 'o1', orderDate: done, items: { create: [{ n: 1, id: 'i1' }, { n: 2, id: 'i2' }, { n: 3 }] } },
      { id: 'c-b', name: 'b' },
      { id: 'own', name: 'a' },
      { id: 's1', x: 1 },
      'e1',
      done,
    ])
    expect(newRecordId('expense')).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('keeps two people apart who sync at the same moment', async () => {
    const seen = await Promise.all(
      ['a', 'b', 'c'].map(async (userId) => {
        let found = ''
        await runAction({ ...who, userId }, tx, async () => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 10))
          found = desktopScope()!.who.userId
        })
        return found
      }),
    )
    expect(seen).toEqual(['a', 'b', 'c'])
  })

  it('turns a refusal into one, whether returned or thrown', async () => {
    const refusal = (action: () => Promise<unknown>) => runAction(who, tx, action).catch((e) => e)
    expect(await refusal(async () => ({ success: false, error: 'Item not found' }))).toMatchObject({ message: 'Item not found', code: 'INVALID' })
    expect(await refusal(async () => ({ success: false, error: 'Unauthorized: no' }))).toMatchObject({ code: 'FORBIDDEN' })
    const thrown = await refusal(async () => Promise.reject(new Error('A name is required')))
    expect(thrown).toBeInstanceOf(ServiceError)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await refusal(async () => (null as any).x)).message).toBe('The website could not process this change')
  })

  it('brings up what the database said, even when the action hides it or carries on', async () => {
    // A lost connection must be tried again, not reported as refused.
    const lost = dbError('P1001')
    tx.customer.update.mockRejectedValue(lost)
    const hidden = runAction(who, tx, async () => {
      try {
        await db.customer.update({})
      } catch {
        return { success: false, error: 'Failed to update' }
      }
    })
    await expect(hidden).rejects.toBe(lost)
    const ignored = runAction(who, tx, async () => {
      await db.customer.update({}).catch(() => null)
      return { success: true }
    })
    await expect(ignored).rejects.toBe(lost)
  })
})
