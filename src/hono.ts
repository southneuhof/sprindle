import type { Context, Hono, MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { compileManifest, recordSchema, writeContract, type Endpoint, type FileRouteManifest, type Resource } from './manifest.js'
import { HttpError, isHttpError, isZodError, notFound, toErrorEnvelope, validationError, zodErrorIssues } from './errors.js'
import { isBodylessStatus, resolveListQuery, resolveResponse } from './routes.js'
import type {
  CreateState, DataWriteHook, DetailState, ListState, RequestArgs, ResourceAdapter, ResourceOperations,
  RuntimeArgs, RuntimePipeline, RuntimeRoute, RuntimeScope, UpdateState, ValidationIssue,
} from './routes.js'

export { compileManifest, type FileRouteManifest, type FileRouteManifestEntry } from './manifest.js'

export interface Logger {
  info: (object: object, message?: string) => void
  warn: (object: object, message?: string) => void
  error: (object: object, message?: string) => void
}

export const consoleLogger: Logger = {
  info: (object, message) => console.info(message ?? '', object),
  warn: (object, message) => console.warn(message ?? '', object),
  error: (object, message) => console.error(message ?? '', object),
}

export interface SprindleInstallOptions {
  context?: Record<string, unknown>
  identity?: (c: Context) => unknown
  logger?: Logger
  pipeline?: RuntimePipeline
  dataWrite?: DataWriteHook
  adapter?: ResourceAdapter
}

export function installSprindle<TApp extends Hono<any, any>>(
  app: TApp,
  manifest: FileRouteManifest,
  options: SprindleInstallOptions = {},
): TApp {
  const groups = compileManifest(manifest)
  const operations = new Map<object, ResourceOperations>()
  for (const group of groups) {
    for (const { route, resource, sourcePath } of group.methods.values()) {
      if (route.kind === 'route' || !resource) continue
      const { adapterScope, entity, source, read } = resource
      if (operations.has(adapterScope)) continue
      const resolved = source ?? options.adapter?.(entity, read)
      if (resolved) operations.set(adapterScope, resolved)
      else if (!route.config.run) throw new Error(`${sourcePath}: "${entity.name}" needs a resource source or adapter.`)
    }
  }

  const logger = options.logger
  if (logger) {
    app.use('*', async (c, next) => {
      c.set('logger', logger)
      await next()
    })
  }
  for (const { httpPath, methods, parameters } of groups) {
    function handlers(endpoint: Endpoint) {
      const { route } = endpoint
      const middleware = route.kind === 'route' ? route.config.middleware ?? [] : []
      return [...middleware, requestHandler(endpoint, parameters, options, operations)]
    }

    const head = methods.get('HEAD')
    if (head) {
      app.on(['GET'], [httpPath], ...handlers(head).map((handler): MiddlewareHandler =>
        (c, next) => c.req.method === 'HEAD' ? handler(c, next) : next(),
      ))
    }
    for (const [method, endpoint] of methods) {
      if (method === 'HEAD') continue
      app.on([method], [httpPath], ...handlers(endpoint))
    }
  }
  for (const { httpPath, methods } of groups) {
    const allowed = new Set(methods.keys())
    if (allowed.has('GET')) allowed.add('HEAD')
    allowed.add('OPTIONS')
    const allow = [...allowed].sort().join(', ')
    if (!methods.has('OPTIONS')) {
      app.on('OPTIONS', httpPath, (c) => c.body(null, 204, { Allow: allow }))
    }
    app.all(httpPath, (c) => c.json({ error: 'method_not_allowed' }, 405, { Allow: allow }))
  }
  return app
}

type BaseArgs = RequestArgs<RuntimeScope>
type EnteredLayer = { pipeline: RuntimePipeline; args: BaseArgs }

function memoizeIdentity(resolve: () => unknown) {
  let identity: Promise<unknown> | undefined
  return () => (identity ??= Promise.resolve().then(resolve))
}

async function parseInput<T>(schema: z.ZodType<T>, value: unknown): Promise<T> {
  try {
    return await schema.parseAsync(value)
  } catch (error) {
    if (isZodError(error)) throw validationError(zodErrorIssues(error))
    throw error
  }
}

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch (error) {
    if (error instanceof SyntaxError) throw validationError('Invalid JSON body.')
    throw error
  }
}

function listParser(route: Extract<RuntimeRoute, { kind: 'list' }>, read: Resource['read']) {
  const { schemas, defaults } = resolveListQuery(route.config.query, read?.query)
  const [base, extra] = schemas
  const fields = new Set(schemas.flatMap((schema) => schema instanceof z.ZodObject ? Object.keys(schema.shape) : []))

  function parse<T>(schema: z.ZodType<T>, raw: Record<string, string>) {
    const input = schema instanceof z.ZodObject && schema.def.catchall instanceof z.ZodNever
      ? Object.fromEntries(Object.entries(raw).filter(([key]) => !fields.has(key) || Object.hasOwn(schema.shape, key)))
      : raw
    return parseInput(schema, input)
  }

  return async (requested: Record<string, string>) => {
    const order = requested.sort === undefined && defaults?.sort === undefined ? read?.defaultSort?.order : undefined
    const raw: Record<string, string> = { ...(order === undefined ? {} : { order }), ...defaults, ...requested }
    const query = await parse(base, raw)
    if (!extra) return query

    const additions = Object.entries(await parse(extra, raw)).filter(([key, value]) =>
      !Object.hasOwn(query, key) || value !== raw[key] || (extra instanceof z.ZodObject && Object.hasOwn(extra.shape, key)),
    )
    return { ...query, ...Object.fromEntries(additions) }
  }
}

function hooks<T extends (args: never) => unknown>(value: T | readonly T[] = []) {
  return typeof value === 'function' ? [value] : value
}

function normalizeIssues(issues: ValidationIssue | readonly ValidationIssue[]) {
  return [issues].flat().map((issue) => typeof issue === 'string' ? { path: [], message: issue } : issue)
}

async function runBefore(pipeline: RuntimePipeline, args: RuntimeArgs, resource: boolean) {
  const { state } = args
  for (const hook of hooks(pipeline.before)) {
    const patch = await hook(args)
    if (!patch) continue
    const next = { ...patch }
    if (resource && 'where' in state && Array.isArray(state.where) && 'where' in next) {
      next.where = next.where == null ? state.where : [...state.where, ...[next.where].flat()]
    }
    if (resource && 'values' in state && 'values' in next) {
      next.values = Object.assign({}, state.values, next.values)
    }
    Object.assign(state, next)
  }
}

async function runAuthorize(pipeline: RuntimePipeline, args: BaseArgs) {
  for (const hook of hooks(pipeline.authorize)) {
    const result = await hook(args)
    if (result instanceof Response) return result
    if (result) throw new HttpError(403, 'forbidden', { issues: normalizeIssues(result) })
  }
}

function requestHandler(
  endpoint: Endpoint,
  parameters: string[],
  options: SprindleInstallOptions,
  operations: Map<object, ResourceOperations>,
) {
  const { route, resource } = endpoint
  const source = resource && operations.get(resource.adapterScope)
  const parseList = route.kind === 'list' ? listParser(route, resource?.read) : undefined
  const { status } = resolveResponse(route)

  return async (c: Context) => {
    const params: BaseArgs['params'] = Object.create(null)
    const entered: EnteredLayer[] = []
    let args: BaseArgs = { c, params, context: { ...options.context }, identity: memoizeIdentity(() => options.identity?.(c)) }
    let enrichment: BaseArgs | undefined
    let state: object | undefined
    const parsed: Pick<RuntimeArgs, 'input' | 'query'> = {}

    try {
      if (options.pipeline) entered.push({ pipeline: options.pipeline, args })
      for (const parameter of parameters) {
        const value = c.req.param(parameter)
        if (!value) throw validationError([{ path: [parameter], message: 'Required path parameter.' }])
        params[parameter] = value
      }
      if (options.pipeline) {
        const denied = await runAuthorize(options.pipeline, args)
        if (denied) return denied
      }

      for (const scope of endpoint.scopes) {
        const parent = args
        const resolve = scope.identity
        const identity = resolve ? memoizeIdentity(() => resolve(parent)) : parent.identity
        args = { ...parent, identity }
        entered.push({ pipeline: scope, args })
        const patch = await scope.context?.(args)
        args.context = { ...parent.context, ...patch }
        if (scope.enrich && scope.enrich === resource?.enrich) enrichment = args
        const denied = await runAuthorize(scope, args)
        if (denied) return denied
      }
      entered.push({ pipeline: route.config, args })
      const denied = await runAuthorize(route.config, args)
      if (denied) return denied

      const write = writeContract(route, resource)
      if (route.kind === 'route') {
        const { config } = route
        if (config.params) Object.assign(params, await parseInput(config.params, params))
        if (config.input) parsed.input = await parseInput(config.input, await jsonBody(c))
        if (config.query) parsed.query = await parseInput(config.query, c.req.query())
        state = await config.state?.({ ...args, ...parsed }) ?? {}
      } else if (parseList) {
        state = { query: await parseList(c.req.query()), where: [] } satisfies ListState
      } else if (write) {
        const { input: schema, operation } = write
        const input = await parseInput(schema!, await jsonBody(c))
        const values = await options.dataWrite?.({ c, entity: resource!.entity, context: args.context, identity: args.identity, operation }) ?? {}
        state = operation === 'create' ? { input, values } : { id: params[endpoint.param!], input, values, where: [] }
      } else {
        state = { id: params[endpoint.param!], where: [] }
      }

      const ready = state
      const layerArgs = (base: BaseArgs): RuntimeArgs => ({ ...base, ...parsed, state: ready })
      for (const layer of entered) {
        await runBefore(layer.pipeline, layerArgs(layer.args), route.kind !== 'route')
      }
      for (const layer of entered) {
        const args = layerArgs(layer.args)
        for (const validate of hooks(layer.pipeline.validate)) {
          const issues = await validate(args)
          if (issues) throw validationError(normalizeIssues(issues))
        }
      }

      const complete = layerArgs(args)
      const result = route.kind === 'route'
        ? await route.config.action(complete)
        : await runResource(route, complete, source, resource!, enrichment ?? args)
      let response = toResponse(c, result, status)
      for (const layer of [...entered].reverse()) {
        const args = layerArgs(layer.args)
        for (const after of hooks(layer.pipeline.after)) {
          response = await after({ ...args, response }) ?? response
        }
      }
      return response
    } catch (cause) {
      let error = cause
      for (const layer of [...entered].reverse()) {
        try {
          const args = { ...layer.args, ...parsed, state, error }
          for (const handle of hooks(layer.pipeline.error)) {
            const response = await handle(args)
            if (response) return response
          }
        } catch (hookError) {
          error = hookError
        }
      }
      if (isHttpError(error)) return httpErrorResponse(c, error)
      throw error instanceof Error ? error : new Error('Sprindle request failed.', { cause: error })
    }
  }
}

function toResponse(c: Context, value: unknown, status: number) {
  if (value instanceof Response) return value
  if (isBodylessStatus(status)) return c.body(null, status)
  return c.json(value as object, status as ContentfulStatusCode)
}

async function runResource(
  route: Exclude<RuntimeRoute, { kind: 'route' }>,
  args: RuntimeArgs,
  source: ResourceOperations | undefined,
  resource: Resource,
  enrichment: BaseArgs,
) {
  const { state } = args
  const { enrich } = resource
  const select = recordSchema(resource)

  async function project(record: unknown) {
    if (!enrich) return record
    try {
      return await enrich.run(record, enrichment)
    } catch (error) {
      if (isZodError(error)) throw new HttpError(500, 'internal_error')
      throw error
    }
  }

  async function parseRecord(record: unknown) {
    const result = await select.safeParseAsync(record)
    if (!result.success) throw new HttpError(500, 'internal_error')
    return result.data
  }

  if (route.kind === 'list') {
    const listState = state as ListState
    const { page, pageSize } = listState.query
    const { run, enrich: enrichList } = route.config
    const result = run ? await run(args) : await source!.list(listState)
    const records = await Promise.all(result.data.map(project))
    const enriched = await enrichList?.(records, args) ?? records
    const data = await Promise.all(enriched.map(parseRecord))
    return { data, meta: { page, pageSize, total: result.total }, ...(result.context ? { context: result.context } : {}) }
  }
  if (route.kind === 'delete') {
    const { run } = route.config
    if ((run ? await run(args) : await source!.delete(state as DetailState)) === false) throw notFound()
    return { ok: true }
  }

  const { run, enrich: enrichRecord } = route.config
  let record: unknown
  if (run) record = await run(args)
  else if (route.kind === 'create') record = await source!.create(state as CreateState<Record<string, unknown>>)
  else if (route.kind === 'update') record = await source!.update(state as UpdateState<Record<string, unknown>>)
  else record = await source!.detail(state as DetailState)
  if (record == null && route.kind !== 'create') throw notFound()
  const projected = await project(record)
  const data = await parseRecord(await enrichRecord?.(projected, args) ?? projected)
  return { data }
}

function httpErrorResponse(c: Context, error: HttpError) {
  return c.json(toErrorEnvelope(error), error.status as ContentfulStatusCode)
}

export function requestContext(): MiddlewareHandler {
  return async (c, next) => {
    const requestId = c.req.header('x-request-id') || crypto.randomUUID()
    c.set('requestId', requestId)
    c.header('x-request-id', requestId)
    await next()
  }
}

export function sprindleOnError(error: Error, c: Context) {
  if (isHttpError(error)) return httpErrorResponse(c, error)
  const logger: Logger = c.get('logger') ?? consoleLogger
  logger.error({ requestId: c.get('requestId'), method: c.req.method, path: c.req.path, error }, 'Sprindle request failed.')
  return c.json({ error: 'internal_error' }, 500)
}

export function sprindleNotFound(c: Context) {
  return httpErrorResponse(c, notFound())
}
