import { Prisma } from '@prisma/client'
import { z } from 'zod'
import prisma from '@/lib/db'
import { ServiceError } from '@/lib/services/context'
import { MUTATIONS } from './mutations'
import type { FarmContext } from './session'

export const MAX_PUSH = 200
/** A backlog is answered in parts, well before the request itself would be cut off. */
const TIME_BUDGET_MS = 35_000

export const PushBody = z.object({
  farmId: z.string().min(1).max(64),
  mutations: z
    .array(
      z.object({
        mutationId: z.uuid(),
        name: z.string().min(1).max(80),
        args: z.unknown(),
        clientCreatedAt: z.iso.datetime().optional(),
      }),
    )
    .max(MAX_PUSH),
})
export type PushedMutation = z.infer<typeof PushBody>['mutations'][number]

type Rejection = { code: 'FORBIDDEN' | 'INVALID' | 'NOT_FOUND' | 'CONFLICT'; message: string }
export type MutationResult = { mutationId: string } & ({ status: 'applied' } | { status: 'rejected'; error: Rejection })
export type PushResult = {
  results: MutationResult[]
  /** Set when the rest was not tried: send those again later, in the same order. */
  stopped?: { mutationId: string; code: 'UNSUPPORTED' | 'RETRY'; message: string }
}

/** Thrown to roll back when this mutation id was already dealt with. */
class AlreadyHandled extends Error {}

const IN_USE: Rejection = { code: 'CONFLICT', message: 'The record is used by, or depends on, another one' }

/** Turns what the services and the database refuse into something to tell the person; null means try again. */
function rejectionFor(error: unknown): Rejection | null {
  if (error instanceof ServiceError) return { code: error.code, message: error.message }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    switch (error.code) {
      case 'P2025':
        return { code: 'NOT_FOUND', message: 'The record was deleted on another device' }
      case 'P2002':
        return { code: 'CONFLICT', message: 'This record already exists' }
      case 'P2003':
        return IN_USE
      case 'P2000':
      case 'P2020':
        return { code: 'INVALID', message: 'A value is too long or too large' }
    }
    // Everything else about the data itself. Busy, timed out or conflicting (P1xxx and these) is worth another try.
    if (/^P2/.test(error.code) && !['P2024', 'P2028', 'P2034', 'P2037'].includes(error.code)) {
      return { code: 'INVALID', message: 'The database refused a value' }
    }
  }
  if (error instanceof Prisma.PrismaClientValidationError) {
    console.error('[desktop-sync] a change did not fit the database', error)
    return { code: 'INVALID', message: 'The website could not read this change' }
  }
  // Postgres refusals Prisma has no code for, e.g. 23001 for a record in use (Postgres 18 on).
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    const state = /code: "(\w{5})"/.exec(error.message)?.[1]
    if (state === '23001') return IN_USE
    if (state?.startsWith('22') || state?.startsWith('23')) return { code: 'INVALID', message: 'The database refused a value' }
  }
  return null
}

/**
 * Applies one mutation and notes its outcome in the same transaction, so a
 * push that is repeated after a lost answer changes nothing the second time.
 */
async function applyOne(who: FarmContext, deviceId: string, m: PushedMutation): Promise<MutationResult> {
  const record = {
    mutationId: m.mutationId,
    deviceId,
    userId: who.userId,
    farmId: who.farmId,
    name: m.name,
    clientCreatedAt: m.clientCreatedAt ? new Date(m.clientCreatedAt) : null,
  }
  try {
    await prisma.$withFarmContext(who.userId, who.farmId, async (tx) => {
      // First, so that the same push arriving twice at once waits here for the other.
      const { count } = await tx.syncMutation.createMany({
        data: [{ ...record, status: 'applied', appliedAt: new Date() }],
        skipDuplicates: true,
      })
      if (count === 0) throw new AlreadyHandled()
      await MUTATIONS[m.name].run({ ...who, tx }, m.args)
    })
    return { mutationId: m.mutationId, status: 'applied' }
  } catch (error) {
    if (error instanceof AlreadyHandled) return storedResult(who, m.mutationId)
    const rejection = rejectionFor(error)
    if (!rejection) throw error
    await prisma.syncMutation.createMany({
      data: [{ ...record, status: 'rejected', resultJson: rejection }],
      skipDuplicates: true,
    })
    return storedResult(who, m.mutationId)
  }
}

async function storedResult(who: FarmContext, mutationId: string): Promise<MutationResult> {
  const stored = await prisma.syncMutation.findUniqueOrThrow({ where: { mutationId } })
  if (stored.farmId !== who.farmId || stored.userId !== who.userId) {
    return { mutationId, status: 'rejected', error: { code: 'CONFLICT', message: 'This change was already sent by someone else' } }
  }
  if (stored.status === 'applied') return { mutationId, status: 'applied' }
  return { mutationId, status: 'rejected', error: stored.resultJson as unknown as Rejection }
}

/** Applies a desktop's waiting changes in order. A refused one does not stop the rest; a failing server does. */
export async function pushMutations(who: FarmContext, deviceId: string, mutations: PushedMutation[]): Promise<PushResult> {
  const results: MutationResult[] = []
  const started = Date.now()
  for (const m of mutations) {
    // The desktop sends the rest next.
    if (results.length > 0 && Date.now() - started > TIME_BUDGET_MS) break
    if (!Object.hasOwn(MUTATIONS, m.name)) {
      return { results, stopped: { mutationId: m.mutationId, code: 'UNSUPPORTED', message: `The server cannot take "${m.name}" yet` } }
    }
    try {
      results.push(await applyOne(who, deviceId, m))
    } catch (error) {
      console.error('[desktop-sync] push stopped', { mutation: m.name, farmId: who.farmId, error })
      return { results, stopped: { mutationId: m.mutationId, code: 'RETRY', message: 'The server could not save this just now' } }
    }
  }
  return { results }
}
