import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { count, desc, eq, gt, gte, sql, type SQL } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { bigint, boolean, integer, pgSchema, primaryKey, text } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { z } from 'zod'
import { defineEntity } from '../entity.js'
import { compileOpenApi } from '../openapi.js'
import { compilePgList, paginatePg, pgAdapter, pgFilter, pgResource } from '../pg.js'
import { defineScope, list, listQuery, readQuery } from '../routes.js'
import type { ResourceOperations } from '../routes.js'

function databaseUrl() {
  const envFile = new URL('../../../../apps/api/.env.test', import.meta.url)
  const url = process.env.DATABASE_URL || (existsSync(envFile) && parseEnv(readFileSync(envFile, 'utf8')).DATABASE_URL)
  if (!url) throw new Error('Set DATABASE_URL to run the Sprindle PostgreSQL tests.')
  return url
}

const schemaName = `sprindle_test_${randomUUID().replaceAll('-', '')}`
const schema = pgSchema(schemaName)
const items = schema.table('items', {
  id: integer().primaryKey(),
  rank: integer().notNull(),
  code: bigint({ mode: 'bigint' }).notNull(),
  active: boolean().notNull(),
  tenant: text().notNull(),
  title: text().notNull(),
  note: text().notNull(),
})
const parts = schema.table('parts', {
  bucket: text().notNull(), serial: integer().notNull(), score: integer().notNull(),
}, (table) => [primaryKey({ columns: [table.bucket, table.serial] })])
const schemas = { create: z.object({}), update: z.object({}), select: z.object({}) }
const entity = defineEntity('items', { table: items, schemas })
const query = listQuery()
const request = (filters: Record<string, string> = {}, where: readonly SQL[] = []) => ({
  query: query.parse(filters), where,
})
const ids = z.array(z.object({ id: z.number() })).transform((records) => records.map(({ id }) => id))

describe.skipIf(process.env.SPRINDLE_SKIP_PG === '1')('PostgreSQL resources', () => {
  let db: ReturnType<typeof drizzle>
  let resource: ResourceOperations
  let schemaCreated = false

  beforeAll(async () => {
    db = drizzle({ connection: { connectionString: databaseUrl(), connectionTimeoutMillis: 3000 } })
    await db.execute(sql`create schema ${sql.identifier(schemaName)}`)
    schemaCreated = true
    await db.execute(sql`create table ${items} (
      id integer primary key, rank integer not null, code bigint not null, active boolean not null,
      tenant text not null, title text not null, note text not null
    )`)
    await db.execute(sql`create table ${parts} (
      bucket text not null, serial integer not null, score integer not null, primary key (bucket, serial)
    )`)
    await db.insert(items).values([
      { id: 3, rank: 2, code: 3n, active: true, tenant: 'west', title: 'alpha\\needle', note: '' },
      { id: 1, rank: 2, code: 9007199254740993n, active: true, tenant: 'east', title: 'alpha%needle', note: '' },
      { id: 2, rank: 10, code: 9007199254740992n, active: false, tenant: 'east', title: 'alpha_needle', note: 'hidden%' },
      { id: 4, rank: 20, code: 4n, active: false, tenant: 'west', title: 'alphaXneedle', note: '' },
    ])
    resource = pgAdapter(db)(entity)
  })

  afterAll(async () => {
    try {
      if (schemaCreated) await db.execute(sql`drop schema ${sql.identifier(schemaName)} cascade`)
    } finally {
      await db?.$client.end()
    }
  })

  test('applies server values on writes and persists changes only within both scope predicates', async () => {
    const where = [eq(items.tenant, 'east'), eq(items.active, true)]
    const target = (id: number) => ({ id: String(id), where })
    const input = { id: 5, rank: 30, code: 5n, active: true, tenant: 'west', title: 'client', note: '' }
    expect(await resource.create({ input, values: { tenant: 'east', title: 'server' } })).toEqual({
      ...input, tenant: 'east', title: 'server',
    })
    expect(ids.parse((await resource.list(request({}, where))).data)).toEqual([1, 5])
    for (const id of [2, 3, 999]) {
      expect(await resource.detail(target(id))).toBeNull()
      expect(await resource.update({ ...target(id), input: { title: 'blocked' }, values: {} })).toBeNull()
      expect(await resource.delete(target(id))).toBe(false)
    }
    expect(await resource.update({ ...target(5), input: { title: 'client edit' }, values: { title: 'server edit' } }))
      .toMatchObject({ id: 5, title: 'server edit' })
    expect(await resource.detail(target(5))).toMatchObject({ id: 5, title: 'server edit' })
    expect(await resource.delete(target(5))).toBe(true)
    expect(await resource.detail({ id: '5', where: [] })).toBeNull()
    expect(await resource.detail({ id: '2', where: [] })).toMatchObject({ title: 'alpha_needle' })
    expect(await resource.detail({ id: '3', where: [] })).toMatchObject({ title: 'alpha\\needle' })
  })

  test('returns exact numeric totals for full, partial and empty pages with stable numeric ordering', async () => {
    for (const [page, expected] of [['1', [1, 3, 2]], ['2', [4]], ['3', []]] as const) {
      const result = await resource.list(request({ page, pageSize: '3', sort: 'rank' }))
      expect(ids.parse(result.data)).toEqual(expected)
      expect(result.total).toBe(4)
    }
  })

  test('matches literal search characters only in selected columns', async () => {
    const search = pgResource(db, entity, { searchColumns: [items.title] })
    for (const [term, id] of [['%', 1], ['_', 2], ['\\', 3]] as const) {
      const result = await search.list(request({ search: term }))
      expect(ids.parse(result.data)).toEqual([id])
      expect(result.total).toBe(1)
    }
    expect(ids.parse((await resource.list(request({ search: '%' }))).data)).toEqual([1, 2])
    const withoutSearch = pgResource(db, entity, { searchColumns: [] })
    await expect(withoutSearch.list(request({ search: '%' }))).rejects.toMatchObject({
      status: 400, code: 'validation_error', issues: [{ path: ['search'], message: 'Search is not supported.' }],
    })
  })

  test.each([
    ['rank', '1.5'], ['rank', '2147483648'], ['active', 'yes'], ['missing', '1'],
  ])('rejects invalid filter %s=%s', async (field, value) => {
    await expect(resource.list(request({ [field]: value }))).rejects.toMatchObject({
      status: 400, code: 'validation_error', issues: [{ path: [field] }],
    })
  })

  test('filters bigint values without rounding and recognizes both boolean values', async () => {
    for (const [code, id] of [['9007199254740993', 1], ['9007199254740992', 2]] as const) {
      expect((await resource.list(request({ code }))).data).toMatchObject([{ id, code: BigInt(code) }])
    }
    expect(ids.parse((await resource.list(request({ active: 'true' }))).data)).toEqual([1, 3])
    expect(ids.parse((await resource.list(request({ active: 'false' }))).data)).toEqual([2, 4])
  })

  test('uses a composite key, custom filter and order, and the configured tie-break', async () => {
    await db.insert(parts).values([
      { bucket: 'alpha', serial: 2, score: 5 }, { bucket: 'beta', serial: 1, score: 5 },
      { bucket: 'beta', serial: 2, score: 9 }, { bucket: 'alpha', serial: 1, score: 2 },
    ])
    const composite = pgResource(db, defineEntity('parts', { table: parts, schemas }), {
      keyWhere: (id) => {
        const [bucket, serial] = id.split('/')
        return sql`${parts.bucket} = ${bucket} and ${parts.serial} = ${Number(serial)}`
      },
      listWhere: (filters) => gte(parts.score, Number(filters.minimum)),
      orderBy: () => desc(parts.score),
      tieBreak: [parts.serial],
    })
    expect(await composite.detail({ id: 'alpha/2', where: [] })).toEqual({ bucket: 'alpha', serial: 2, score: 5 })
    expect(await composite.list(request({ minimum: '5' }))).toEqual({
      total: 3,
      data: [{ bucket: 'beta', serial: 2, score: 9 }, { bucket: 'beta', serial: 1, score: 5 },
        { bucket: 'alpha', serial: 2, score: 5 }],
    })
  })

  test('parses custom filter values for SQL and publishes their query parameter schema', async () => {
    const rankBand = z.enum(['low', 'high']).transform((band) => band === 'high' ? 10 : 2)
    const read = {
      filters: { rankBand: pgFilter.custom(rankBand, (rank) => gt(items.rank, rank)) },
    }
    const parse = readQuery(read)
    expect(parse.safeParse({ rankBand: 'medium' }).success).toBe(false)
    const plan = compilePgList({ query: parse.parse({ rankBand: 'high' }) }, read)
    expect(await db.select({ id: items.id }).from(items).where(plan.where)).toEqual([{ id: 4 }])

    const doc = compileOpenApi([
      { httpPath: '/items', sourcePath: 'items', scopes: [defineScope({ entity, read })], handlers: { GET: list() } },
    ], { title: 'Items', version: '1' })
    expect(doc.paths['/items']?.get).toMatchObject({
      parameters: expect.arrayContaining([
        { name: 'rankBand', in: 'query', required: false, schema: { type: 'string', enum: ['low', 'high'] } },
      ]),
    })
  })

  test('supports pgFilter operators, allowlisted sort, and reusable joined compilePgList/paginatePg', async () => {
    const read = {
      searchColumns: [items.title],
      filters: {
        tenants: pgFilter.in(items.tenant),
        excludedTenants: pgFilter.notIn(items.tenant),
        minRank: pgFilter.gte(items.rank),
        maxRank: pgFilter.lte(items.rank),
        titleContains: pgFilter.ilike(items.title),
      },
      sort: { rank: items.rank, title: items.title },
      defaultSort: { column: items.rank, order: 'asc' as const },
      tieBreak: [items.id],
    }
    const filtered = pgResource(db, entity, read)
    const parse = readQuery(read)

    expect(ids.parse((await filtered.list({ query: parse.parse({ tenants: 'east', minRank: '2', maxRank: '10' }), where: [] })).data)).toEqual([1, 2])
    expect(ids.parse((await filtered.list({ query: parse.parse({ tenants: '' }), where: [] })).data)).toEqual([])
    expect(ids.parse((await filtered.list({ query: parse.parse({ excludedTenants: '' }), where: [] })).data)).toEqual([1, 3, 2, 4])
    expect(ids.parse((await filtered.list({ query: parse.parse({ excludedTenants: 'west' }), where: [] })).data)).toEqual([1, 2])
    expect(ids.parse((await filtered.list({ query: parse.parse({ titleContains: '%' }), where: [] })).data)).toEqual([1])

    await expect(filtered.list({ query: parse.parse({ minRank: 'bad' }), where: [] })).rejects.toMatchObject({
      status: 400, code: 'validation_error', issues: [{ path: ['minRank'] }],
    })
    await expect(filtered.list({ query: { page: 1, pageSize: 10, order: 'asc', sort: 'note' }, where: [] })).rejects.toMatchObject({
      status: 400, code: 'validation_error', issues: [{ path: ['sort'], message: 'Unknown sort column.' }],
    })

    const plan = compilePgList({ query: parse.parse({ tenants: 'east,west', sort: 'rank', order: 'desc', page: '1', pageSize: '2' }), where: [eq(items.active, true)] }, read)
    const joined = await paginatePg(db, async (tx) => {
      const data = await tx.select({ id: items.id, rank: items.rank }).from(items).where(plan.where).orderBy(...plan.orderBy).limit(plan.limit).offset(plan.offset)
      const [{ total }] = await tx.select({ total: count() }).from(items).where(plan.where)
      return { data, total }
    })
    expect(joined).toEqual({ data: [{ id: 1, rank: 2 }, { id: 3, rank: 2 }], total: 2 })
  })
})
