import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineEntity } from '../entity.js'
import { conflict, HttpError } from '../errors.js'
import { compileManifest, installSprindle, requestContext, sprindleNotFound, sprindleOnError } from '../hono.js'
import type { FileRouteManifest, SprindleInstallOptions } from '../hono.js'
import { authenticated, create, defineRoute, defineScope, deleteRoute, detail, forScope, list, listMetaSchema, listQuery, update } from '../routes.js'
import type { RequestArgs, ResourceOperations, ScopeView } from '../routes.js'

const name = z.object({ name: z.string() })
const row = name.extend({ id: z.string() })
const entity = defineEntity('widgets', { table: {}, schemas: { create: name, update: name.partial(), select: row } })
const widget = { id: 'w1', name: 'Widget' }
const storedWidget = { ...widget, privateColumn: 'secret' }
const source: ResourceOperations = {
  async list() { return { data: [storedWidget], total: 12 } },
  async detail({ id }) { return id === widget.id ? storedWidget : null },
  async create({ input, values }) { return { id: 'w2', privateColumn: 'secret', ...input, ...values } },
  async update({ id, input, values }) { return id === widget.id ? { ...storedWidget, ...input, ...values } : null },
  async delete({ id }) { return id === widget.id },
}
const resource = defineScope({ entity, source })
const endpoint = (httpPath: string, handlers: Record<string, unknown>, scopes: readonly unknown[] = []) => ({
  httpPath, handlers, scopes, sourcePath: `${httpPath}/+server.ts`,
})

function install(manifest: FileRouteManifest, options?: SprindleInstallOptions) {
  const app = new Hono().use('*', requestContext()).onError(sprindleOnError).notFound(sprindleNotFound)
  return installSprindle(app, manifest, options)
}

function json(method: string, body = '{"name":"New"}') {
  return { method, body, headers: { 'content-type': 'application/json' } }
}

async function response(result: Response | Promise<Response>, status: number, body: unknown) {
  const res = await result
  expect(res.status).toBe(status)
  expect(await res.json()).toEqual(body)
}

test('authorizes before child context and JSON parsing, and shares identity within one request', async () => {
  const identity = vi.fn(() => 'reader')
  const childContext = vi.fn(() => ({ locale: 'fr' }))
  const parent = defineScope({
    context: () => ({ locale: 'en', tenant: 'north' }),
    identity: ({ c }) => c.req.header('authorization') ? identity() : undefined,
    authorize: authenticated(),
  })
  const child = defineScope({ context: childContext })
  const app = install([endpoint('/widgets', {
    POST: defineRoute({ input: name, async action({ context, identity }) {
      return { context, identities: [await identity(), await identity()] }
    } }),
  }, [parent, child])])

  await response(app.request('/widgets', json('POST', '{')), 401, { error: 'unauthorized' })
  expect(childContext).not.toHaveBeenCalled()
  const request = json('POST')
  for (let index = 0; index < 2; index++) {
    await response(app.request('/widgets', { ...request, headers: { ...request.headers, authorization: 'reader' } }), 200,
      { context: { locale: 'fr', tenant: 'north' }, identities: ['reader', 'reader'] })
  }
  expect(identity).toHaveBeenCalledTimes(2)
  expect(childContext).toHaveBeenCalledTimes(2)
})

test.each(['throw', 'reject'])('memoizes a failed identity resolution (%s)', async (failure) => {
  const cause = new Error('identity unavailable')
  const resolve = vi.fn(() => {
    if (failure === 'throw') throw cause
    return Promise.reject(cause)
  })
  const app = install([endpoint('/', { GET: defineRoute({
    async action({ identity }) {
      const first = await identity().catch((error: unknown) => error)
      const second = await identity().catch((error: unknown) => error)
      return { firstFailed: first === cause, secondFailed: second === cause }
    },
  }) }, [defineScope({ identity: resolve })])])
  await response(app.request('/'), 200, { firstFailed: true, secondFailed: true })
  expect(resolve).toHaveBeenCalledTimes(1)
})

test('parses and composes write state before action, then runs after hooks from route to parent', async () => {
  const events: string[] = []
  const dialect = new PgDialect()
  const tracked = defineEntity('tracked', {
    table: {},
    schemas: {
      ...entity.schemas,
      update: name.transform(({ name }) => {
        events.push('parse')
        return { name: name.toUpperCase() }
      }),
      select: z.object({ id: z.string(), input: name, values: z.record(z.string(), z.unknown()), where: z.array(z.string()) }),
    },
  })
  const parent = defineScope({
    entity: tracked,
    authorize() { events.push('authorize') },
    before() { events.push('parent before'); return { where: sql`tenant = 'north'`, values: { owner: 'north' } } },
    after() { events.push('parent after') },
  })
  const child = defineScope({
    before() { events.push('child before'); return { where: [sql`active = true`] as const, values: { published: true } } },
    after() { events.push('child after') },
  })
  const app = install([endpoint('/widgets/:id', {
    PATCH: update({
      validate() { events.push('validate') },
      run({ state }) {
        events.push('action')
        return { ...state, where: state.where.map((condition) => dialect.sqlToQuery(condition).sql) }
      },
      after() { events.push('route after') },
    }),
  }, [parent, child])], {
    dataWrite() { events.push('dataWrite'); return { origin: 'server', owner: 'default' } },
  })
  await response(app.request('/widgets/w1', json('PATCH')), 200, {
    data: { id: 'w1', input: { name: 'NEW' }, values: { origin: 'server', owner: 'north', published: true }, where: ["tenant = 'north'", 'active = true'] },
  })
  expect(events).toEqual(['authorize', 'parse', 'dataWrite', 'parent before', 'child before', 'validate', 'action',
    'route after', 'child after', 'parent after'])
})

test('uses route input schemas for canonical writes and keeps the write pipeline', async () => {
  const { create, update } = forScope<ScopeView<{}, typeof entity>>()
  const input = z.object({ title: z.string().trim().min(1) })
  const result = z.object({ id: z.string(), title: z.string(), actor: z.string(), region: z.string() })
  const scope = defineScope({
    entity,
    before: () => ({ values: { region: 'north' } }),
    enrich: { schema: row, run: record => ({ ...record, id: record.id.toUpperCase() }) },
  })
  const app = install([
    endpoint('/widgets', { POST: create({
      input,
      around: (_args, next) => next(),
      response: { status: 201, schema: z.object({ data: result }) },
      run: ({ state }) => ({ id: 'w2', title: state.input.title, ...state.values }),
    }) }, [scope]),
    endpoint('/widgets/:id', { PATCH: update({
      input,
      around: (_args, next) => next(),
      response: z.object({ data: result }),
      run: ({ state }) => ({ id: state.id, title: state.input.title, ...state.values }),
    }) }, [scope]),
  ], {
    dataWrite: ({ operation }) => ({ actor: operation }),
  })

  for (const [path, method, status, id, actor] of [
    ['/widgets', 'POST', 201, 'W2', 'create'],
    ['/widgets/w1', 'PATCH', 200, 'W1', 'update'],
  ] as const) {
    const rejected = await app.request(path, json(method))
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toMatchObject({ error: 'validation_error', issues: [{ path: ['title'] }] })
    await response(app.request(path, json(method, '{"title":"  Updated  "}')), status, {
      data: { id, title: 'Updated', actor, region: 'north' },
    })
  }
})

test('infers canonical write input with spread authorization and around hooks', async () => {
  const guard = {
    meta: { permission: 'write-widgets' },
    async authorize({ identity }: Pick<RequestArgs, 'identity'>) { await identity() },
  }
  const transactional = () => ({
    around: async (_args: unknown, next: () => Promise<Response>) => {
      const res = await next()
      res.headers.set('x-transaction', 'complete')
      return res
    },
  })
  const app = install([
    endpoint('/widgets', { POST: create({
      ...guard,
      ...transactional(),
      input: z.object({ specFile: z.string().trim().optional() }),
      run: async ({ state }) => {
        const file: string | undefined = state.input.specFile
        return { id: 'w2', name: file ?? 'New' }
      },
    }) }, [resource]),
    endpoint('/widgets/:id', { PATCH: update({
      ...guard,
      ...transactional(),
      input: z.object({ specFile: z.string().trim().optional() }),
      run: async ({ state }) => {
        const file: string | undefined = state.input.specFile
        return { id: state.id, name: file ?? 'Updated' }
      },
    }) }, [resource]),
  ])

  const created = await app.request('/widgets', json('POST', '{"specFile":"  spec.json  "}'))
  expect(created.headers.get('x-transaction')).toBe('complete')
  await response(created, 201, { data: { id: 'w2', name: 'spec.json' } })
  const updated = await app.request('/widgets/w1', json('PATCH', '{}'))
  expect(updated.headers.get('x-transaction')).toBe('complete')
  await response(updated, 200, { data: { id: 'w1', name: 'Updated' } })
})

test('unwinds entered layers, forwards hook failures, and logs redacted errors with the request ID', async () => {
  const origin = new Error('private action failure')
  const replacement = new Error('private error hook failure')
  const early = new Error('private authorization failure')
  const errors: [string, unknown][] = []
  const parent = defineScope({ error({ error }) { errors.push(['parent', error]) } })
  const child = defineScope({
    authorize({ c }) { if (c.req.header('deny')) throw early },
    error({ error }) { errors.push(['child', error]); throw replacement },
  })
  const log = vi.fn()
  const app = install([endpoint('/widgets', { GET: defineRoute({
    action() { throw origin },
    error({ error }) { errors.push(['route', error]) },
  }) }, [parent, child])], { logger: { info: vi.fn(), warn: vi.fn(), error: log } })

  const unhandled = await app.request('/widgets', { headers: { 'x-request-id': 'request-42' } })
  expect(unhandled.headers.get('x-request-id')).toBe('request-42')
  await response(unhandled, 500, { error: 'internal_error' })
  expect(log).toHaveBeenCalledWith({ requestId: 'request-42', method: 'GET', path: '/widgets', error: replacement }, 'Sprindle request failed.')
  expect(errors.splice(0)).toEqual([['route', origin], ['child', origin], ['parent', replacement]])
  await response(app.request('/widgets', { headers: { deny: 'yes' } }), 500, { error: 'internal_error' })
  expect(errors).toEqual([['child', early], ['parent', replacement]])
})

test('returns canonical CRUD envelopes and supports custom lookup and run', async () => {
  const app = install([
    endpoint('/widgets', { GET: list(), POST: create() }, [resource]),
    endpoint('/widgets/:widgetId', {
      GET: detail({ param: 'widgetId' }), PATCH: update({ param: 'widgetId' }), DELETE: deleteRoute({ param: 'widgetId' }),
    }, [resource]),
    endpoint('/custom', {
      GET: list({ run: () => ({ data: [{ id: 'w3', name: 'Custom' }], total: 1, context: { group: 'east' } }) }),
    }, [defineScope({ entity: defineEntity('readonly', { table: {}, schemas: { select: row } }) })]),
  ])
  await response(app.request('/widgets?page=2&pageSize=1'), 200, { data: [widget], meta: { page: 2, pageSize: 1, total: 12 } })
  await response(app.request('/widgets/w1'), 200, { data: widget })
  await response(app.request('/widgets', json('POST')), 201, { data: { id: 'w2', name: 'New' } })
  await response(app.request('/widgets/w1', json('PATCH')), 200, { data: { id: 'w1', name: 'New' } })
  await response(app.request('/widgets/w1', { method: 'DELETE' }), 200, { ok: true })
  for (const init of [{ method: 'GET' }, json('PATCH'), { method: 'DELETE' }]) {
    await response(app.request('/widgets/missing', init), 404, { error: 'not_found' })
  }
  await response(app.request('/custom'), 200, { data: [{ id: 'w3', name: 'Custom' }], meta: { page: 1, pageSize: 10, total: 1 }, context: { group: 'east' } })
})

test('enriches with the declaring scope before applying route enrichment', async () => {
  const select = row.extend({ label: z.string().transform((label) => ({ text: label })) })
  const parent = defineScope({
    entity, source, context: () => ({ region: 'north' }), identity: () => 'parent',
    enrich: { schema: select, async run(record, { context, identity }) {
      return { ...record, label: `${context.region}/${await identity()}` }
    } },
  })
  const child = defineScope({
    context: () => ({ region: 'south' }), identity: () => 'child',
    source: { ...source, async detail({ id }) { return { id, name: 'Child' } } },
  })
  type Scope = ScopeView<{ region: string }, typeof entity, typeof enriched, string>
  const enriched = defineEntity('public-widget', { table: {}, schemas: { ...entity.schemas, select } })
  const GET = forScope<Scope>().detail({
    async enrich(record, { context, identity }) {
      return { ...record, label: `${record.label}/${context.region}/${await identity()}` }
    },
  })
  const app = install([
    endpoint('/parent/:id', { GET: detail() }, [parent]),
    endpoint('/widgets/:id', { GET }, [parent, child]),
  ])
  await response(app.request('/parent/w1'), 200, { data: { ...widget, label: { text: 'north/parent' } } })
  await response(app.request('/widgets/w1'), 200, { data: { id: 'w1', name: 'Child', label: { text: 'north/parent/south/child' } } })
})

test('classifies invalid request data as 400 and rejected enrichment output as 500', async () => {
  const app = install([
    endpoint('/widgets', { POST: create() }, [resource]),
    endpoint('/widgets/:id', { PATCH: update() }, [resource]),
    endpoint('/custom', { POST: defineRoute({
      input: name, query: z.object({ mode: z.literal('on') }), action: ({ input, query }) => ({ ...input, ...query }),
    }) }),
    endpoint('/nested', { POST: defineRoute({
      input: z.object({ items: z.array(name) }),
      action: ({ input }) => input,
    }) }),
    endpoint('/invalid-plain/:id', { GET: detail({ run: () => ({ name: 'Missing ID' }) }) }, [defineScope({ entity })]),
    endpoint('/invalid/:id', { GET: detail() }, [defineScope({
      entity, source, enrich: { schema: row.extend({ name: z.string().min(20) }), run: (record) => record },
    })]),
  ])
  for (const [path, method] of [['/widgets', 'POST'], ['/widgets/w1', 'PATCH'], ['/custom?mode=on', 'POST']]) {
    await response(app.request(path, json(method, '{')), 400, { error: 'validation_error', message: 'Invalid JSON body.' })
  }
  for (const [path, body, field] of [['/custom?mode=on', '{}', 'name'], ['/custom?mode=off', '{"name":"New"}', 'mode']]) {
    const result = await app.request(path, json('POST', body))
    expect(result.status).toBe(400)
    expect(await result.json()).toMatchObject({ error: 'validation_error', issues: [{ path: [field], message: expect.any(String) }] })
  }
  await response(app.request('/custom?mode=on', json('POST')), 200, { name: 'New', mode: 'on' })
  const nested = await app.request('/nested', json('POST', '{"items":[{"name":1}]}'))
  expect(nested.status).toBe(400)
  expect(await nested.json()).toMatchObject({ error: 'validation_error', issues: [
    { path: ['items', 0, 'name'], message: expect.any(String), code: 'invalid_type' },
  ] })
  await response(app.request('/invalid/w1'), 500, { error: 'internal_error' })
  await response(app.request('/invalid-plain/w1'), 500, { error: 'internal_error' })
})

test('validates inherited filters with both list policy and route schema options', async () => {
  const query = listQuery({ minimum: z.coerce.number().min(2) }).refine(({ minimum }) => minimum !== 3, { path: ['minimum'] })
  const scope = defineScope({ entity, read: { query } })
  const app = install([
    endpoint('/policy', {
      GET: list({
        query: { defaultSort: 'name', defaultOrder: 'desc', enumFilters: { region: ['eu'] } },
        run: ({ state }) => ({ data: [widget], total: 1, context: state.query }),
      }),
    }, [scope]),
    endpoint('/schema', {
      GET: list({
        query: listQuery({ region: z.literal('eu') }).strict(),
        run: ({ state }) => ({ data: [widget], total: 1, context: state.query }),
      }),
    }, [scope]),
  ])

  for (const [path, order] of [['policy', 'desc'], ['schema', 'asc']]) {
    const valid = await app.request(`/${path}?minimum=2&region=eu`)
    expect(valid.status).toBe(200)
    expect(await valid.json()).toMatchObject({ context: { minimum: 2, region: 'eu', order } })
    const invalid = await app.request(`/${path}?minimum=3&region=eu`)
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ issues: [{ path: ['minimum'] }] })
    expect((await app.request(`/${path}?minimum=2&region=unknown`)).status).toBe(400)
  }
})

test('uses the declared status and validates custom path input', async () => {
  const app = install([endpoint('/report/:id', {
    POST: defineRoute({
      params: z.object({ id: z.string().regex(/^r-/) }),
      response: { status: 201, schema: z.object({ data: z.string() }) },
      action: ({ params }) => ({ data: params.id }),
    }),
  })])
  await response(app.request('/report/r-1', { method: 'POST' }), 201, { data: 'r-1' })
  const invalid = await app.request('/report/1', { method: 'POST' })
  expect(invalid.status).toBe(400)
  expect(await invalid.json()).toMatchObject({ issues: [{ path: ['id'] }] })
})

test('dispatches by static segment precedence and handles explicit HEAD, OPTIONS, 405 and 404', async () => {
  const app = install([
    endpoint('/:a/b/c', { GET: defineRoute({ action: () => 'fallback' }) }),
    endpoint('/a/:b/:c', { GET: defineRoute({ action: () => 'specific' }) }),
    endpoint('/widgets/special', { GET: defineRoute({ action: () => 'special' }) }),
    endpoint('/widgets/:id', { POST: defineRoute({ action: ({ params }) => ({ id: params.id }) }) }),
    endpoint('/widgets', { GET: defineRoute({ action: () => 'get' }) }),
    endpoint('/widgets', { HEAD: defineRoute({
      middleware: [async (c, next) => { await next(); c.header('x-head-middleware', 'ran') }],
      action: ({ c }) => {
        if (c.req.header('fail')) throw new Error('private head failure')
        return c.body(null, 202)
      },
    }) }),
    endpoint('/head-only', { HEAD: defineRoute({ action: ({ c }) => c.body(null, 204) }) }),
  ], { logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } })
  await response(app.request('/a/b/c'), 200, 'specific')
  await response(app.request('/widgets/special'), 200, 'special')
  await response(app.request('/widgets/special', { method: 'POST' }), 200, { id: 'special' })
  const get = await app.request('/widgets')
  await response(get, 200, 'get')
  expect(get.headers.has('x-head-middleware')).toBe(false)
  for (const [headers, status] of [[{}, 202], [{ fail: 'yes' }, 500]] as const) {
    const head = await app.request('/widgets', { method: 'HEAD', headers })
    expect(head.status).toBe(status)
    expect(head.headers.get('x-head-middleware')).toBe('ran')
    expect(await head.text()).toBe('')
  }
  expect((await app.request('/head-only', { method: 'HEAD' })).status).toBe(204)
  const getOnHead = await app.request('/head-only')
  await response(getOnHead, 405, { error: 'method_not_allowed' })
  expect(getOnHead.headers.get('allow')).toBe('HEAD, OPTIONS')
  const options = await app.request('/widgets', { method: 'OPTIONS' })
  expect(options.status).toBe(204)
  expect(options.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
  const post = await app.request('/widgets', { method: 'POST' })
  await response(post, 405, { error: 'method_not_allowed' })
  expect(post.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
  await response(app.request('/missing'), 404, { error: 'not_found' })
})

const valid = endpoint('/mounted', { GET: defineRoute({ action: () => 'existing' }) })
const invalidManifests = [
  [[valid, valid], /duplicate GET/],
  [[endpoint('/widgets/:id', valid.handlers), endpoint('/widgets/:name', valid.handlers)], /parameter names.*conflict/],
  [[endpoint('/widgets', { GET: create() }, [resource])], /create cannot be exported as GET/],
  [[endpoint('/widgets', { GET: list() })], /needs an entity scope/],
  [[endpoint('/widgets', { GET: detail() }, [resource])], /needs parameter "id"/],
] as const

test.each(invalidManifests)('rejects invalid manifest %#: %j', (entries, error) => {
  expect(() => compileManifest(entries)).toThrow(error)
})

test.each([
  [valid, /duplicate GET/],
  [endpoint('/widgets', { GET: list() }, [defineScope({ entity })]), /needs a resource source or adapter/],
] as const)('rejects invalid installations before mounting any route (%#)', async (entry, error) => {
  const app = new Hono()
  expect(() => installSprindle(app, [valid, entry])).toThrow(error)
  expect((await app.request(valid.httpPath)).status).toBe(404)
})

test('validates list and detail resource routes against their declared response schema', async () => {
  const { list, detail } = forScope<ScopeView<{}, typeof entity>>()
  const enrichedItem = row.omit({ name: true }).extend({ totalUnits: z.number().int() })
  const listResponse = z.object({
    data: z.array(enrichedItem),
    meta: listMetaSchema,
    context: z.object({ grandTotal: z.number().int() }),
  })
  const detailResponse = z.object({ data: enrichedItem })
  const app = install([
    endpoint('/widgets/list', {
      GET: list({
        response: listResponse,
        async run() {
          return {
            data: [{ id: 'w1', totalUnits: 7 }],
            total: 1,
            context: { grandTotal: 7 },
          }
        },
      }),
    }, [resource]),
    endpoint('/widgets/detail/:id', {
      GET: detail({
        response: detailResponse,
        async run({ state }) {
          return state.id === 'w1' ? { id: 'w1', totalUnits: 7 } : { id: state.id }
        },
      }),
    }, [resource]),
  ])

  await response(app.request('/widgets/list'), 200, {
    data: [{ id: 'w1', totalUnits: 7 }],
    meta: { page: 1, pageSize: 10, total: 1 },
    context: { grandTotal: 7 },
  })
  await response(app.request('/widgets/detail/w1'), 200, {
    data: { id: 'w1', totalUnits: 7 },
  })
  await response(app.request('/widgets/detail/missing-field'), 500, { error: 'internal_error' })
})

test('exposes route metadata and nests around hooks around execution before post-commit after hooks', async () => {
  const events: string[] = []
  const seen: unknown[] = []
  const scope = defineScope({
    entity,
    source,
    authorize({ route }) { seen.push(['authorize', route.kind, route.meta.permission, route.entity?.name]) },
    around: async ({ route }, next) => {
      events.push(`scope-around-in:${route.kind}`)
      try {
        const res = await next()
        events.push(`scope-around-commit:${res.status}`)
        return res
      } catch (error) {
        events.push('scope-around-rollback')
        throw error
      }
    },
    before({ route }) { events.push(`before:${route.kind}`) },
    after({ route }) { events.push(`after:${route.kind}`) },
  })
  const app = install([
    endpoint('/widgets', {
      POST: forScope<ScopeView<{}, typeof entity>>().create({
        meta: { permission: 'create-widgets' },
        around: async (_args, next) => {
          events.push('route-around-in')
          const res = await next()
          events.push('route-around-out')
          return res
        },
        run({ state }) {
          events.push('run')
          if (state.input.name === 'boom') throw conflict('Already exists.')
          return { id: 'w9', ...state.input }
        },
      }),
    }, [scope]),
  ], {
    pipeline: {
      around: async (_args, next) => {
        events.push('install-around-in')
        const res = await next()
        events.push('install-around-out')
        return res
      },
    },
  })

  await response(app.request('/widgets', json('POST', '{"name":"Ok"}')), 201, { data: { id: 'w9', name: 'Ok' } })
  expect(seen).toEqual([['authorize', 'create', 'create-widgets', 'widgets']])
  expect(events).toEqual([
    'install-around-in', 'scope-around-in:create', 'route-around-in',
    'before:create', 'run',
    'route-around-out', 'scope-around-commit:201', 'install-around-out',
    'after:create',
  ])

  events.length = 0
  await response(app.request('/widgets', json('POST', '{"name":"boom"}')), 409, { error: 'conflict', message: 'Already exists.' })
  expect(events).toEqual([
    'install-around-in', 'scope-around-in:create', 'route-around-in',
    'before:create', 'run', 'scope-around-rollback',
  ])
})

test('runs batch scope enrichment once per list page, skips empty lists, and preserves HttpError cause privately', async () => {
  const select = row.extend({ tag: z.string() })
  const batch = vi.fn((records: { id: string; name: string }[]) => records.map((record) => ({ ...record, tag: `b:${record.id}` })))
  let items = [storedWidget, { id: 'w2', name: 'Second', privateColumn: 'secret' }]
  const batchScope = defineScope({
    entity,
    source: { ...source, async list() { return { data: items, total: items.length } } },
    enrich: { schema: select, batch },
  })
  const cause = new Error('pg-detail-secret')
  const app = install([
    endpoint('/batch', { GET: list() }, [batchScope]),
    endpoint('/batch/:id', { GET: detail() }, [batchScope]),
    endpoint('/conflict', { GET: defineRoute({ action() { throw new HttpError(409, 'in_use', { message: 'In use.', cause }) } }) }),
  ])

  await response(app.request('/batch'), 200, {
    data: [{ id: 'w1', name: 'Widget', tag: 'b:w1' }, { id: 'w2', name: 'Second', tag: 'b:w2' }],
    meta: { page: 1, pageSize: 10, total: 2 },
  })
  expect(batch).toHaveBeenCalledTimes(1)

  items = []
  await response(app.request('/batch'), 200, { data: [], meta: { page: 1, pageSize: 10, total: 0 } })
  expect(batch).toHaveBeenCalledTimes(1)

  await response(app.request('/batch/w1'), 200, { data: { id: 'w1', name: 'Widget', tag: 'b:w1' } })
  expect(batch).toHaveBeenCalledTimes(2)

  let caught: unknown
  const captured = install([endpoint('/conflict', {
    GET: defineRoute({
      action() { throw new HttpError(409, 'in_use', { message: 'In use.', cause }) },
      error({ error }) { caught = error },
    }),
  })])
  await response(captured.request('/conflict'), 409, { error: 'in_use', message: 'In use.' })
  expect((caught as Error).cause).toBe(cause)
})
