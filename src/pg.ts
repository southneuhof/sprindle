import { and, asc, count, desc, eq, getTableColumns, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { getTableConfig, type PgColumn, type PgQueryResultHKT, type PgTable, type PgTransactionConfig } from 'drizzle-orm/pg-core'
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core/async'
import { z } from 'zod'
import type { Entity } from './entity.js'
import { HttpError, isZodError, validationError, zodErrorIssues } from './errors.js'
import { baseListQueryShape, type FilterField, type ParsedListQuery, type ResourceAdapter, type ResourceOperations, type ScopeReadConfig } from './routes.js'

export type PgCommands = Pick<PgAsyncDatabase<PgQueryResultHKT>, 'select' | 'insert' | 'update' | 'delete'>
export interface PgDb extends PgCommands {
  transaction?<T>(run: (tx: PgCommands) => Promise<T>, config?: PgTransactionConfig): Promise<T>
}

export interface CompiledPgList {
  where: SQL | undefined
  orderBy: SQL[]
  limit: number
  offset: number
}

export const pgAdapter = (db: PgDb | (() => PgDb)): ResourceAdapter => (entity, read) => pgResource(db, entity, read)

const integerRanges: Record<string, readonly [number, number]> = {
  smallint: [-32_768, 32_767],
  smallserial: [-32_768, 32_767],
  integer: [-2_147_483_648, 2_147_483_647],
  serial: [-2_147_483_648, 2_147_483_647],
}

const escapeLike = (value: string) => value.replace(/[%_\\]/g, '\\$&')

function parseColumnValue(column: PgColumn, field: string, value: unknown): { target: SQLWrapper; parsed: unknown } {
  const type = column.getSQLType()
  const raw = typeof value === 'bigint' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
  const invalid = () => validationError([{ path: [field], message: `Invalid ${type} value.` }])
  if (typeof raw !== 'string') throw invalid()
  if (type === 'boolean') {
    if (raw !== 'true' && raw !== 'false') throw invalid()
    return { target: column, parsed: raw === 'true' }
  }
  const range = integerRanges[type]
  if (range) {
    const number = Number(raw)
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(number) || number < range[0] || number > range[1]) throw invalid()
    return { target: column, parsed: number }
  }
  if (type === 'bigint' || type === 'bigserial') {
    if (!/^-?\d+$/.test(raw) || (typeof value === 'number' && !Number.isSafeInteger(value))) throw invalid()
    const bigint = BigInt(raw)
    if (bigint < -(2n ** 63n) || bigint >= 2n ** 63n) throw invalid()
    return { target: sql`${column}`, parsed: bigint }
  }
  if (/^(numeric|decimal|real|double precision)(?:\(|$)/.test(type)) {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw))) throw invalid()
    return { target: sql`${column}`, parsed: raw }
  }
  return { target: column, parsed: raw }
}

function columnPredicate(column: PgColumn, field: string, value: unknown) {
  const { target, parsed } = parseColumnValue(column, field, value)
  return eq(target, parsed)
}

function schemaForColumn(column: PgColumn): z.ZodType {
  if (column.getSQLType() === 'boolean') return z.enum(['true', 'false'])
  if (column.enumValues?.length) return z.enum(column.enumValues as [string, ...string[]])
  return z.string()
}

function comparisonFilter(
  op: (left: SQLWrapper, right: unknown) => SQL,
  column: PgColumn,
  schema?: z.ZodType,
): FilterField<unknown> {
  return {
    schema: schema ?? schemaForColumn(column),
    where: (value, field) => {
      const { target, parsed } = parseColumnValue(column, field, value)
      return op(target, parsed)
    },
  }
}

function membershipFilter(
  negate: boolean,
  column: PgColumn,
  itemSchema?: z.ZodType,
): FilterField<string | readonly unknown[]> {
  return {
    schema: z.string(),
    where: (value, field) => {
      const rawItems = typeof value === 'string'
        ? (value === '' ? [] : value.split(',').filter((part) => part.length > 0))
        : [...value]
      if (rawItems.length === 0) return negate ? undefined : sql`false`
      let target: SQLWrapper = column
      const parsedItems = rawItems.map((item) => {
        let checked: unknown = item
        if (itemSchema) {
          try { checked = itemSchema.parse(item) } catch (error) {
            if (isZodError(error)) {
              const issues = zodErrorIssues(error)
              throw validationError(issues.map((issue) => ({ ...issue, path: [field, ...issue.path] })))
            }
            throw error
          }
        }
        const result = parseColumnValue(column, field, checked)
        target = result.target
        return result.parsed
      })
      return negate ? notInArray(target, parsedItems) : inArray(target, parsedItems)
    },
  }
}

export const pgFilter = {
  custom: <TValue>(schema: z.ZodType<TValue>, where: (value: TValue, field: string) => SQL | undefined): FilterField<TValue> => ({ schema, where }),
  eq: (column: PgColumn, schema?: z.ZodType) => comparisonFilter(eq, column, schema),
  gt: (column: PgColumn, schema?: z.ZodType) => comparisonFilter(gt, column, schema),
  gte: (column: PgColumn, schema?: z.ZodType) => comparisonFilter(gte, column, schema),
  lt: (column: PgColumn, schema?: z.ZodType) => comparisonFilter(lt, column, schema),
  lte: (column: PgColumn, schema?: z.ZodType) => comparisonFilter(lte, column, schema),
  in: (column: PgColumn, itemSchema?: z.ZodType) => membershipFilter(false, column, itemSchema),
  notIn: (column: PgColumn, itemSchema?: z.ZodType) => membershipFilter(true, column, itemSchema),
  ilike: (column: PgColumn): FilterField<string> => ({
    schema: z.string(),
    where: (value) => ilike(sql`${column}::text`, `%${escapeLike(value)}%`),
  }),
  isNull: (column: PgColumn): FilterField<'true' | 'false'> => ({
    schema: z.enum(['true', 'false']),
    where: (value) => value === 'true' ? isNull(column) : isNotNull(column),
  }),
}

function tableMetadata(table?: PgTable) {
  if (!table) return { columns: {} as Record<string, PgColumn>, fields: [] as PgColumn[], primary: [] as PgColumn[] }
  const columns = getTableColumns(table)
  const fields = Object.values(columns)
  const byName = new Map(fields.map((column) => [column.name, column]))
  const declaredPrimary = getTableConfig(table).primaryKeys[0]?.columns.map(({ name }) => byName.get(name)!)
  const inlinePrimary = fields.filter((column) => column.primary)
  const primary = declaredPrimary ?? (inlinePrimary.length ? inlinePrimary : columns.id ? [columns.id] : [])
  return { columns, fields, primary }
}

export function compilePgList<TTable = unknown, TQuery extends ParsedListQuery = ParsedListQuery>(
  input: { query: TQuery; where?: readonly SQL[] },
  options: ScopeReadConfig<TTable, TQuery> & { table?: PgTable } = {},
): CompiledPgList {
  const { query, where = [] } = input
  const { page, pageSize, search, sort, order } = query
  const { columns, fields, primary } = tableMetadata(options.table)
  const searchable = options.searchColumns ?? fields.filter((column) => column.dataType.startsWith('string'))
  const tieBreak = [...new Set([...(options.tieBreak ?? []), ...primary])]
  const queryKeys = options.query instanceof z.ZodObject ? new Set(Object.keys(options.query.shape)) : undefined
  const findColumn = (name: string) => Object.hasOwn(columns, name) ? columns[name] : undefined

  const listWhere = options.listWhere?.(query)
  const filters: SQL[] = []
  for (const [name, value] of Object.entries(query)) {
    if (Object.hasOwn(baseListQueryShape, name) || value === undefined) continue
    if (options.filters && Object.hasOwn(options.filters, name)) {
      const predicate = options.filters[name]!.where(value, name)
      if (predicate) filters.push(predicate)
      continue
    }
    const column = findColumn(name)
    if (column) { filters.push(columnPredicate(column, name, value)); continue }
    const handled = options.listWhere && (queryKeys ? queryKeys.has(name) : listWhere !== undefined)
    if (!handled) throw validationError([{ path: [name], message: 'Unknown filter.' }])
  }

  if (search !== undefined && searchable.length === 0) throw validationError([{ path: ['search'], message: 'Search is not supported.' }])
  const searchWhere = search === undefined ? undefined : or(...searchable.map((column) => ilike(sql`${column}::text`, `%${escapeLike(search)}%`)))
  const predicate = and(listWhere, ...filters, searchWhere, ...where)

  const custom = options.orderBy?.(query)
  const sortTarget = sort === undefined
    ? options.defaultSort?.column ?? tieBreak[0]
    : options.sort
      ? (Object.hasOwn(options.sort, sort) ? options.sort[sort] : undefined)
      : findColumn(sort)
  if (custom === undefined && sort !== undefined && !sortTarget) throw validationError([{ path: ['sort'], message: 'Unknown sort column.' }])
  const ordered = custom === undefined
    ? sortTarget ? [order === 'desc' ? desc(sortTarget) : asc(sortTarget)] : []
    : [custom].flat().map((part) => sql`${part}`)
  const orderBy = [...ordered, ...tieBreak.filter((part) => part !== sortTarget || custom !== undefined).map(asc)]

  return { where: predicate, orderBy, limit: pageSize, offset: (page - 1) * pageSize }
}

export async function paginatePg<TRecord>(
  db: PgDb | (() => PgDb),
  run: (connection: PgCommands) => Promise<{ data: TRecord[]; total: number }>,
): Promise<{ data: TRecord[]; total: number }> {
  const connection = typeof db === 'function' ? db() : db
  return connection.transaction ? connection.transaction(run, { isolationLevel: 'repeatable read' }) : run(connection)
}

export function pgResource(db: PgDb | (() => PgDb), entity: Entity, read: ScopeReadConfig = {}): ResourceOperations {
  const getDb = typeof db === 'function' ? db : () => db
  const table = entity.table as PgTable
  const { primary } = tableMetadata(table)
  const [key] = primary

  const keyWhere = (id: string, where: readonly SQL[]) => {
    if (!read.keyWhere && (!key || primary.length !== 1)) throw new Error(`"${entity.name}" needs a keyWhere function.`)
    return and(read.keyWhere ? read.keyWhere(id) : columnPredicate(key, 'id', id), ...where)
  }

  return {
    async list({ query, where }: { query: ParsedListQuery; where: readonly SQL[] }) {
      const plan = compilePgList({ query, where }, { ...read, table })
      return paginatePg(getDb, async (connection) => {
        const data = await connection.select().from(table).where(plan.where).orderBy(...plan.orderBy).limit(plan.limit).offset(plan.offset)
        const [total] = await connection.select({ total: count() }).from(table).where(plan.where)
        return { data, total: total.total }
      })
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
