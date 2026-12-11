import { and, asc, count, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { getTableConfig } from 'drizzle-orm/pg-core'
import type { PgColumn, PgQueryResultHKT, PgTable, PgTransactionConfig } from 'drizzle-orm/pg-core'
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core/async'
import { z } from 'zod'
import type { Entity } from './entity.js'
import { HttpError, validationError } from './errors.js'
import { baseListQueryShape } from './routes.js'
import type { ParsedListQuery, ResourceAdapter, ResourceOperations, ScopeReadConfig } from './routes.js'

type PgCommands = Pick<PgAsyncDatabase<PgQueryResultHKT>, 'select' | 'insert' | 'update' | 'delete'>

export interface PgDb extends PgCommands {
  transaction?<T>(run: (tx: PgCommands) => Promise<T>, config?: PgTransactionConfig): Promise<T>
}

export function pgAdapter(db: PgDb | (() => PgDb)): ResourceAdapter {
  return (entity, read) => pgResource(db, entity, read)
}

const integerRanges: Record<string, readonly [number, number]> = {
  smallint: [-32_768, 32_767],
  smallserial: [-32_768, 32_767],
  integer: [-2_147_483_648, 2_147_483_647],
  serial: [-2_147_483_648, 2_147_483_647],
}

function columnPredicate(column: PgColumn, field: string, value: unknown) {
  const type = column.getSQLType()
  const raw = typeof value === 'bigint' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
  const invalid = () => validationError([{ field, message: `Invalid ${type} value.` }])
  if (typeof raw !== 'string') throw invalid()

  if (type === 'boolean') {
    if (raw !== 'true' && raw !== 'false') throw invalid()
    return eq(column, raw === 'true')
  }

  const range = integerRanges[type]
  if (range) {
    const number = Number(raw)
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(number) || number < range[0] || number > range[1]) throw invalid()
    return eq(column, number)
  }

  if (type === 'bigint' || type === 'bigserial') {
    if (!/^-?\d+$/.test(raw) || (typeof value === 'number' && !Number.isSafeInteger(value))) throw invalid()
    const bigint = BigInt(raw)
    if (bigint < -(2n ** 63n) || bigint >= 2n ** 63n) throw invalid()
    return eq(sql`${column}`, bigint)
  }

  if (/^(numeric|decimal|real|double precision)(?:\(|$)/.test(type)) {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw))) throw invalid()
    return eq(sql`${column}`, raw)
  }
  return eq(column, raw)
}

export function pgResource(db: PgDb | (() => PgDb), entity: Entity, read: ScopeReadConfig = {}): ResourceOperations {
  const getDb = typeof db === 'function' ? db : () => db
  const table = entity.table as PgTable
  const columns = getTableColumns(table)
  const entries = Object.entries(columns)
  const byName = new Map(entries.map(([, column]) => [column.name, column]))
  const declaredPrimary = getTableConfig(table).primaryKeys[0]?.columns.map(({ name }) => byName.get(name)!)
  const inlinePrimary = entries.filter(([, column]) => column.primary).map(([, column]) => column)
  const primary = declaredPrimary ?? (inlinePrimary.length ? inlinePrimary : columns.id ? [columns.id] : [])
  const [key] = primary
  const searchable = read.searchColumns ?? entries.filter(([, column]) => column.dataType.startsWith('string')).map(([, column]) => column)
  const tieBreak = [...new Set([...(read.tieBreak ?? []), ...primary])]
  const queryShape = read.query instanceof z.ZodObject ? read.query.shape : undefined
  const findColumn = (name: string) => Object.hasOwn(columns, name) ? columns[name] : undefined

  function keyWhere(id: string, where: readonly unknown[]) {
    if (!read.keyWhere && (!key || primary.length !== 1)) throw new Error(`"${entity.name}" needs a keyWhere function.`)
    const predicate = read.keyWhere ? read.keyWhere(id) : columnPredicate(key, 'id', id)
    return and(predicate, ...where as readonly (SQL | undefined)[])
  }

  return {
    async list({ query, where }: { query: ParsedListQuery; where: readonly unknown[] }) {
      const { page, limit, search, sort, order } = query
      const listWhere = read.listWhere?.(query)
      const filters: SQL[] = []
      for (const [name, value] of Object.entries(query)) {
        if (Object.hasOwn(baseListQueryShape, name) || value === undefined) continue
        const column = findColumn(name)
        if (column) {
          filters.push(columnPredicate(column, name, value))
          continue
        }
        const handled = read.listWhere && (queryShape ? Object.hasOwn(queryShape, name) : listWhere !== undefined)
        if (!handled) throw validationError([{ field: name, message: 'Unknown filter.' }])
      }

      const pattern = search === undefined ? undefined : `%${search.replace(/[%_\\]/g, '\\$&')}%`
      if (pattern !== undefined && searchable.length === 0) {
        throw validationError([{ field: 'search', message: 'Search is not supported.' }])
      }
      const searchWhere = pattern === undefined ? undefined : or(...searchable.map((column) => ilike(sql`${column}::text`, pattern)))
      const predicate = and(listWhere, ...filters, searchWhere, ...where as readonly (SQL | undefined)[])
      const custom = read.orderBy?.(query)
      const column = sort === undefined ? read.defaultSort?.column : findColumn(sort)
      if (custom === undefined && sort !== undefined && !column) {
        throw validationError([{ field: 'sort', message: 'Unknown sort column.' }])
      }
      const direction = sort === undefined ? read.defaultSort?.order : order
      const ordered = custom === undefined
        ? column ? [direction === 'desc' ? desc(column) : asc(column)] : []
        : [custom].flat().map((part) => sql`${part}`)
      const ordering = [...ordered, ...tieBreak.filter((part) => part !== column || custom !== undefined).map(asc)]

      async function readPage(connection: PgCommands) {
        const data = await connection.select().from(table).where(predicate).orderBy(...ordering).limit(limit).offset((page - 1) * limit)
        const [total] = await connection.select({ total: count() }).from(table).where(predicate)
        return { data, total: total.total }
      }

      const connection = getDb()
      return connection.transaction ? connection.transaction(readPage, { isolationLevel: 'repeatable read' }) : readPage(connection)
    },

    async detail({ id, where }) {
      const [record] = await getDb().select().from(table).where(keyWhere(id, where)).limit(1)
      return record ?? null
    },

    async create({ input, values }) {
      const [record] = await getDb().insert(table).values({ ...input, ...values }).returning()
      if (!record) throw new HttpError(500, 'internal_error')
      return record
    },

    async update({ id, where, input, values }) {
      const [record] = await getDb().update(table).set({ ...input, ...values }).where(keyWhere(id, where)).returning()
      return record ?? null
    },

    async delete({ id, where }) {
      const rows = await getDb().delete(table).where(keyWhere(id, where)).returning({ deleted: sql<number>`1` })
      return rows.length > 0
    },
  }
}
