import { AsyncLocalStorage } from 'async_hooks'
import { randomUUID } from 'crypto'
import type { DbTransactionClient } from '@/lib/db'
import { ServiceError } from '@/lib/services/context'
import type { FarmContext } from './session'

/**
 * Runs the web's own server actions for a change pushed by a desktop, so both
 * follow exactly the same rules. An action normally finds out by itself who is
 * asking and opens its own transaction; inside a scope it gets the desktop's
 * person and one shared transaction instead:
 *
 * - `getAuthContext()` answers with the pushed change's person and farm;
 * - `@/lib/db-scoped`, which the actions import, is the shared transaction,
 *   whichever way the action writes;
 * - per-minute limits do not apply (a desktop may send a day's work at once;
 *   pushes have their own limit).
 *
 * Outside a scope nothing changes.
 */
type Data = Record<string, unknown>

/** Ids the desktop already gave to new records: in the order they are made, or found from the record. */
type NewIds = Record<string, string[] | ((data: Data) => string | undefined)>

type Scope = {
  who: FarmContext
  db: DbTransactionClient
  ids: NewIds
  /** Values to set on new records, by model: dates the action would take from the server's clock. */
  set: Record<string, Data>
  /** When the person did it, if not now. */
  now?: Date
  /** The first thing the database refused, even if the action hid it behind its own message. */
  failure?: unknown
}

const storage = new AsyncLocalStorage<Scope>()

export const desktopScope = () => storage.getStore()

/** "Now" for an action: for a pushed change, when it was made on the desktop. */
export const actionTime = () => storage.getStore()?.now ?? new Date()

/** For records whose id an action makes itself: the desktop's id, or a new one. */
export function newRecordId(model: string) {
  const scope = storage.getStore()
  return (scope && takeId(scope, model, {})) ?? randomUUID()
}

function takeId({ ids }: Scope, model: string, data: Data) {
  const source = ids[model]
  return typeof source === 'function' ? source(data) : source?.shift()
}

/** Records created inside another one, by the field they are given in. */
const NESTED: Record<string, Record<string, string>> = {
  order: { items: 'orderItem' },
  feedFormulation: { ingredients: 'feedFormulationIngredient' },
}

function prepare(scope: Scope, model: string, data: Data): Data {
  const id = data.id === undefined ? takeId(scope, model, data) : undefined
  const prepared: Data = { ...data, ...scope.set[model], ...(id ? { id } : {}) }
  for (const [field, nested] of Object.entries(NESTED[model] ?? {})) {
    const inner = prepared[field] as { create?: Data[] } | undefined
    if (Array.isArray(inner?.create)) {
      prepared[field] = { ...inner, create: inner.create.map((row) => prepare(scope, nested, row)) }
    }
  }
  return prepared
}

// The client's models are only known by name here.
/* eslint-disable @typescript-eslint/no-explicit-any */
function sharedClient(tx: any, scope: () => Scope): any {
  const watched = async (run: () => Promise<unknown>) => {
    try {
      return await run()
    } catch (error) {
      scope().failure ??= error
      throw error
    }
  }
  const model = (name: string) =>
    new Proxy(tx[name], {
      get(target, method: string) {
        if (typeof target[method] !== 'function') return target[method]
        return (args: any) =>
          watched(() => {
            if (method === 'create') return target.create({ ...args, data: prepare(scope(), name, args.data) })
            if (method === 'upsert') return target.upsert({ ...args, create: prepare(scope(), name, args.create) })
            return target[method](args)
          })
      },
    })

  const client: any = new Proxy(tx, {
    get(target, prop) {
      if (prop === '$transaction') {
        return async (work: any) => (typeof work === 'function' ? work(client) : Promise.all(work))
      }
      if (prop === '$withFarmContext') return async (_user: string, _farm: string, work: any) => work(client)
      // Also keeps a promise from mistaking the client for one of its own.
      if (typeof prop !== 'string' || prop === 'then') return undefined
      if (prop.startsWith('$')) return (...args: any[]) => watched(() => target[prop](...args))
      return target[prop] && model(prop)
    },
  })
  return client
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Runs one action for a pushed change, and turns every way it can say no into an error that undoes it. */
export async function runAction(
  who: FarmContext,
  tx: unknown,
  action: () => Promise<unknown>,
  { ids = {}, set = {}, now }: { ids?: NewIds; set?: Record<string, Data>; now?: Date } = {},
) {
  // Copied, because ids are taken from the lists as they are used.
  const own = Object.fromEntries(Object.entries(ids).map(([model, list]) => [model, Array.isArray(list) ? [...list] : list]))
  const scope: Scope = { who, ids: own, set, now, db: undefined as never }
  scope.db = sharedClient(tx, () => scope)

  let result: unknown
  try {
    result = await storage.run(scope, action)
  } catch (error) {
    if (scope.failure) throw scope.failure
    if (error instanceof ServiceError || !(error instanceof Error)) throw error
    if (error.name !== 'Error') {
      console.error('[desktop-sync] an action failed unexpectedly', error)
      throw new ServiceError('The website could not process this change')
    }
    throw new ServiceError(error.message, /^Unauthorized/.test(error.message) ? 'FORBIDDEN' : 'INVALID')
  }
  // Whatever the action made of it, the transaction cannot be used after a refusal.
  if (scope.failure) throw scope.failure
  const refused = result as { success?: boolean; error?: string } | null | undefined
  if (refused?.success === false) {
    const message = refused.error || 'The website refused this change'
    throw new ServiceError(message, /^Unauthorized/.test(message) ? 'FORBIDDEN' : 'INVALID')
  }
}
