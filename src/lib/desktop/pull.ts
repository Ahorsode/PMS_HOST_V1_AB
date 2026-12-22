import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import prisma, { type DbTransactionClient } from '@/lib/db'
import { DesktopApiError } from './http'
import type { FarmContext } from './session'
import { canSeeTeam, hiddenColumns, readableTables, SYNC_TABLES } from './sync-tables'

export const DEFAULT_PULL_LIMIT = 1000
export const MAX_PULL_LIMIT = 2000

type Row = Record<string, unknown> & { id: string }
export type SyncChangeOut = { table: string; op: 'upsert'; row: Row } | { table: string; op: 'delete'; id: string }
export type PullResult = {
  changes: SyncChangeOut[]
  /** Send back as `cursor` next time. */
  nextCursor: string
  hasMore: boolean
  /** Throw away this farm's synced rows before applying: what the person may see has changed. */
  reset: boolean
}

type Position = { xid: bigint; version: bigint }
/** Confirmations of pushed changes travel in the change log too. */
const OUTCOMES = 'sync_mutations'
const START: Position = { xid: BigInt(0), version: BigInt(0) }

/**
 * Stands for "what this person may see". It is part of the cursor: someone
 * given access to finance needs the older finance records too, which a plain
 * position would skip.
 */
export function scopeOf(who: FarmContext, epoch: number) {
  const tables = readableTables(who).map((name) => {
    const hidden = new Set(hiddenColumns(who, name))
    return `${name}:${SYNC_TABLES[name].columns.filter((c) => !hidden.has(c)).join(',')}`
  })
  return createHash('sha256').update(`${epoch}|${who.userId}|${canSeeTeam(who)}|${tables.join('|')}`).digest('hex').slice(0, 16)
}

const encode = (p: Position, scope: string) => `1.${p.xid}.${p.version}.${scope}`

function decode(cursor: string): Position & { scope: string } {
  const match = /^1\.(\d{1,19})\.(\d{1,19})\.([0-9a-f]{16})$/.exec(cursor)
  if (!match) throw new DesktopApiError(400, 'INVALID_REQUEST', 'cursor: not one of ours')
  return { xid: BigInt(match[1]), version: BigInt(match[2]), scope: match[3] }
}

const quote = (name: string) => Prisma.raw(`"${name}"`)

/** Rows by id, only the listed columns. Table and column names come from SYNC_TABLES, never from the request. */
async function loadRows(tx: DbTransactionClient, who: FarmContext, name: string, ids: string[]): Promise<Map<string, Row>> {
  const table = SYNC_TABLES[name]
  const farmColumn = name === 'farms' ? 'id' : table.columns.find((c) => c === 'farmId' || c === 'farm_id')
  const rows = await tx.$queryRaw<Row[]>`
    SELECT ${Prisma.join(table.columns.map(quote))} FROM ${quote(name)}
    WHERE "id" IN (${Prisma.join(ids)}) ${farmColumn ? Prisma.sql`AND ${quote(farmColumn)} = ${who.farmId}` : Prisma.empty}`
  for (const hidden of hiddenColumns(who, name)) for (const row of rows) row[hidden] = null
  return new Map(rows.map((row) => [row.id, row]))
}

const PERSON = { id: true, firstname: true, middleName: true, surname: true, name: true, role: true, email: true, phoneNumber: true, createdAt: true, updatedAt: true }

/** The people behind the memberships and farms in this page, so names can be shown. */
async function loadPeople(tx: DbTransactionClient, who: FarmContext, ids: string[]): Promise<SyncChangeOut[]> {
  if (ids.length === 0) return []
  const people = await tx.user.findMany({ where: { id: { in: ids } }, select: PERSON })
  return people.map((p) => {
    const contact = p.id === who.userId || canSeeTeam(who)
    return {
      table: 'users',
      op: 'upsert',
      row: {
        id: p.id,
        firstname: p.firstname,
        middle_name: p.middleName,
        surname: p.surname,
        name: p.name,
        role: p.role,
        email: contact ? p.email : null,
        phone_number: contact ? p.phoneNumber : null,
        created_at: p.createdAt,
        updated_at: p.updatedAt,
      },
    }
  })
}

/** What became of the changes this computer pushed; other computers' are not its business. */
async function loadOutcomes(tx: DbTransactionClient, deviceId: string, ids: string[]): Promise<Map<string, Row>> {
  if (ids.length === 0) return new Map()
  const outcomes = await tx.syncMutation.findMany({
    where: { mutationId: { in: ids }, deviceId },
    select: { mutationId: true, status: true, resultJson: true },
  })
  return new Map(outcomes.map((o) => [o.mutationId, { id: o.mutationId, status: o.status, error: o.resultJson }]))
}

/**
 * The next page of changes on a farm, oldest first. Everything is read from one
 * snapshot, and only from transactions older than any still running, so a
 * change that is saved late is never skipped.
 */
export async function pullChanges(who: FarmContext, deviceId: string, cursor: string | null, limit = DEFAULT_PULL_LIMIT): Promise<PullResult> {
  const pageSize = Math.min(Math.max(1, limit), MAX_PULL_LIMIT)
  await healClock(who.farmId)

  return prisma.$transaction(
    async (tx) => {
      const { epoch } = await tx.syncMeta.findUniqueOrThrow({ where: { id: 1 } })
      const scope = scopeOf(who, epoch)
      const from = cursor ? decode(cursor) : null
      const reset = !!from && from.scope !== scope
      const at: Position = from && !reset ? from : START

      const page = await tx.$queryRaw<{ table_name: string; row_id: string; sync_xid: bigint; sync_version: bigint; deleted: boolean }[]>`
        SELECT table_name, row_id, sync_xid, sync_version, deleted_at IS NOT NULL AS deleted
        FROM sync_changes
        WHERE farm_id = ${who.farmId}
          AND (sync_xid, sync_version) > (${at.xid}, ${at.version})
          AND sync_xid < pg_snapshot_xmin(pg_current_snapshot())::text::bigint
          AND table_name IN (${Prisma.join([...readableTables(who), OUTCOMES])})
        ORDER BY sync_xid, sync_version
        LIMIT ${pageSize + 1}`
      const hasMore = page.length > pageSize
      if (hasMore) page.pop()

      const wanted = new Map<string, string[]>()
      for (const { table_name, row_id, deleted } of page) {
        if (!deleted) wanted.set(table_name, [...(wanted.get(table_name) ?? []), row_id])
      }
      const rows = new Map<string, Map<string, Row>>()
      for (const [name, ids] of wanted) {
        rows.set(name, name === OUTCOMES ? await loadOutcomes(tx, deviceId, ids) : await loadRows(tx, who, name, ids))
      }

      const people = [...(rows.get('farms')?.values() ?? []), ...(rows.get('farm_members')?.values() ?? [])].map((r) => r.userId as string)
      const changes = await loadPeople(tx, who, [...new Set(people)])
      for (const { table_name, row_id } of page) {
        const row = rows.get(table_name)?.get(row_id)
        if (!row) {
          if (table_name !== OUTCOMES) changes.push({ table: table_name, op: 'delete', id: row_id })
        }
        else if (table_name !== 'user_permissions' || row.user_id === who.userId || canSeeTeam(who)) {
          changes.push({ table: table_name, op: 'upsert', row })
        }
      }

      const last = page.at(-1)
      return {
        changes,
        nextCursor: encode(last ? { xid: last.sync_xid, version: last.sync_version } : at, scope),
        hasMore,
        reset,
      }
    },
    { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 },
  )
}

/** A database rebuilt from a dump counts transactions from the start again; without this, sync would stall. */
async function healClock(farmId: string) {
  const [{ ahead }] = await prisma.$queryRaw<{ ahead: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM sync_changes
      WHERE farm_id = ${farmId} AND sync_xid >= pg_snapshot_xmax(pg_current_snapshot())::text::bigint
    ) AS ahead`
  if (ahead) {
    console.warn('[desktop-sync] transaction ids went backwards; every desktop will load its farm again')
    await prisma.$executeRaw`SELECT reset_sync_clock()`
  }
}
