import type { Context, Hono, MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { compileManifest, recordSchema, writeContract, type Endpoint, type FileRouteManifest, type Resource } from './manifest.js'
import { HttpError, isHttpError, isZodError, notFound, toErrorEnvelope, validationError, zodErrorIssues } from './errors.js'
import { isBodylessStatus, resolveListQuery, resolveResponse } from './routes.js'
import type {
  AroundHook, CreateState, DataWriteHook, DetailState, ListState, RequestArgs, ResourceAdapter, ResourceOperations,
  RouteInfo, RuntimeArgs, RuntimePipeline, RuntimeRoute, RuntimeScope, UpdateState, ValidationIssue,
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
      if (route.kind === 'route' || !resource || operations.has(resource.adapterScope)) continue
      const resolved = resource.source ?? options.adapter?.(resource.entity, resource.read)
      if (resolved) operations.set(resource.adapterScope, resolved)
      else if (!route.config.run) throw new Error(`${sourcePath}: "${resource.entity.name}" needs a resource source or adapter.`)
    }
  }

  for (const { httpPath, methods, parameters } of groups) {
    const handlers = (endpoint: Endpoint) => [
      ...(endpoint.route.kind === 'route' ? endpoint.route.config.middleware ?? [] : []),
      requestHandler(endpoint, parameters, options, operations),
    ]
    const head = methods.get('HEAD')
    if (head) {
      app.on(['GET'], [httpPath], ...handlers(head).map((handler): MiddlewareHandler =>
        (c, next) => c.req.method === 'HEAD' ? handler(c, next) : next(),
      ))
    }
    for (const [method, endpoint] of methods) {
      if (method !== 'HEAD') app.on([method], [httpPath], ...handlers(endpoint))
    }
  }
  for (const { httpPath, methods } of groups) {
    const allowed = new Set<string>([...methods.keys(), 'OPTIONS'])
    if (allowed.has('GET')) allowed.add('HEAD')
    const allow = [...allowed].sort().join(', ')
    if (!methods.has('OPTIONS')) app.on('OPTIONS', httpPath, (c) => c.body(null, 204, { Allow: allow }))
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
  try { return await schema.parseAsync(value) } catch (error) {
    if (isZodError(error)) throw validationError(zodErrorIssues(error))
    throw error
  }
}

async function jsonBody(c: Context): Promise<unknown> {
  try { return await c.req.json() } catch (error) {
    if (error instanceof SyntaxError) throw validationError('Invalid JSON body.')
    throw error
  }
}

function listParser(route: Extract<RuntimeRoute, { kind: 'list' }>, resource?: Resource) {
  const { schemas, defaults, defaultSortOrder } = resolveListQuery(route.config.query, resource?.read, resource?.entity)
  const fields = new Set(schemas.flatMap((schema) => schema instanceof z.ZodObject ? Object.keys(schema.shape) : []))
  const parse = <T>(schema: z.ZodType<T>, raw: Record<string, string>) => {
    const input = schema instanceof z.ZodObject && schema.def.catchall instanceof z.ZodNever
      ? Object.fromEntries(Object.entries(raw).filter(([key]) => !fields.has(key) || Object.hasOwn(schema.shape, key)))
      : raw
    return parseInput(schema, input)
  }
  return async (requested: Record<string, string>) => {
    const order = requested.sort === undefined && defaults?.sort === undefined ? defaultSortOrder : undefined
    const raw: Record<string, string> = { ...(order === undefined ? {} : { order }), ...defaults, ...requested }
    const [first, ...rest] = schemas
    let query = await parse(first!, raw)
    for (const extra of rest) {
      const parsedExtra = await parse(extra, raw)
      const additions = Object.entries(parsedExtra).filter(([key, value]) =>
        !Object.hasOwn(query, key) || value !== raw[key] || (extra instanceof z.ZodObject && Object.hasOwn(extra.shape, key)),
      )
      query = { ...query, ...Object.fromEntries(additions) }
    }
    return query
  }
}

const hooks = <T extends (...args: never[]) => unknown>(value: T | readonly T[] = []) => typeof value === 'function' ? [value] : value
const normalizeIssues = (issues: ValidationIssue | readonly ValidationIssue[]) =>
  [issues].flat().map((issue) => typeof issue === 'string' ? { path: [], message: issue } : issue)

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
  const parseList = route.kind === 'list' ? listParser(route, resource) : undefined
  const { status } = resolveResponse(route)
  const routeInfo: RouteInfo = Object.freeze({
    kind: route.kind,
    meta: Object.freeze({ ...route.config.meta }),
    ...(resource ? { entity: resource.entity } : {}),
  })

  return async (c: Context) => {
    const params: BaseArgs['params'] = Object.create(null)
    const entered: EnteredLayer[] = []
    let args: BaseArgs = {
      c,
      params,
      context: { ...options.context },
      identity: memoizeIdentity(() => options.identity?.(c)),
      route: routeInfo,
    }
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
        args = { ...parent, identity: resolve ? memoizeIdentity(() => resolve(parent)) : parent.identity }
        entered.push({ pipeline: scope, args })
        args.context = { ...parent.context, ...await scope.context?.(args) }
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
        const input = await parseInput(write.input!, await jsonBody(c))
        const values = await options.dataWrite?.({ c, entity: resource!.entity, context: args.context, identity: args.identity, operation: write.operation }) ?? {}
        state = write.operation === 'create' ? { input, values } : { id: params[endpoint.param!], input, values, where: [] }
      } else {
        state = { id: params[endpoint.param!], where: [] }
      }

      const ready = state
      const layerArgs = (base: BaseArgs): RuntimeArgs => ({ ...base, ...parsed, state: ready })
      const aroundHooks: { hook: AroundHook<RuntimeScope, object, { input?: unknown; query?: unknown }>; args: RuntimeArgs }[] = []
      for (const layer of entered) {
        const current = layerArgs(layer.args)
        for (const hook of hooks(layer.pipeline.around)) aroundHooks.push({ hook, args: current })
      }
      const execute = async (): Promise<Response> => {
        for (const layer of entered) await runBefore(layer.pipeline, layerArgs(layer.args), route.kind !== 'route')
        for (const layer of entered) {
          const current = layerArgs(layer.args)
          for (const validate of hooks(layer.pipeline.validate)) {
            const issues = await validate(current)
            if (issues) throw validationError(normalizeIssues(issues))
          }
        }
        const complete = layerArgs(args)
        const result = route.kind === 'route'
          ? await route.config.action(complete)
          : await runResource(route, complete, source, resource!, enrichment ?? args)
        return result instanceof Response
          ? result
          : isBodylessStatus(status) ? c.body(null, status) : c.json(result as object, status as ContentfulStatusCode)
      }
      const dispatch = (index: number): Promise<Response> => {
        if (index === aroundHooks.length) return execute()
        let called = false
        const { hook, args: hookArgs } = aroundHooks[index]!
        return Promise.resolve(hook(hookArgs, () => {
          if (called) return Promise.reject(new Error('around next() called multiple times.'))
          called = true
          return dispatch(index + 1)
        }))
      }
      let response = await dispatch(0)
      for (const layer of [...entered].reverse()) {
        const current = layerArgs(layer.args)
        for (const after of hooks(layer.pipeline.after)) response = await after({ ...current, response }) ?? response
      }
      return response
    } catch (cause) {
      let error = cause
      for (const layer of [...entered].reverse()) {
        try {
          const current = { ...layer.args, ...parsed, state, error }
          for (const handle of hooks(layer.pipeline.error)) {
            const response = await handle(current)
            if (response) return response
          }
        } catch (hookError) { error = hookError }
      }
      if (isHttpError(error)) return httpErrorResponse(c, error)
      if (options.logger) c.set('logger', options.logger)
      throw error instanceof Error ? error : new Error('Sprindle request failed.', { cause: error })
    }
  }
}

async function runResource(
  route: Exclude<RuntimeRoute, { kind: 'route' }>,
  args: RuntimeArgs,
  source: ResourceOperations | undefined,
  resource: Resource,
  enrichment: BaseArgs,
) {
  const { state } = args
  const customResponse = resolveResponse(route).schema
  const select = recordSchema(resource)
  const projectMany = async (records: unknown[]) => {
    if (!resource.enrich) return records
    if ('batch' in resource.enrich && resource.enrich.batch) {
      return records.length ? resource.enrich.batch(records, enrichment) : []
    }
    return Promise.all(records.map((record) => resource.enrich!.run!(record, enrichment)))
  }
  const projectOne = async (record: unknown) => {
    if (!resource.enrich) return record
    if ('batch' in resource.enrich && resource.enrich.batch) {
      const [projected] = await resource.enrich.batch([record], enrichment)
      return projected
    }
    return resource.enrich.run!(record, enrichment)
  }
  const parseRecord = async (record: unknown) => {
    const result = await select.safeParseAsync(record)
    if (!result.success) throw new Error(`Invalid output record for "${resource.entity.name}".`, { cause: result.error })
    return result.data
  }
  const parseCustom = async (payload: unknown) => {
    const result = await customResponse!.safeParseAsync(payload)
    if (!result.success) throw new Error(`Invalid response payload for "${resource.entity.name}".`, { cause: result.error })
    return result.data
  }

  if (route.kind === 'list') {
    const listState = state as ListState
    const { page, pageSize } = listState.query
    const result = route.config.run ? await route.config.run(args) : await source!.list(listState)
    const records = await projectMany(result.data)
    const enriched = await route.config.enrich?.(records, args) ?? records
    const meta = { page, pageSize, total: result.total }
    if (customResponse) {
      return parseCustom({ data: enriched, meta, ...(result.context ? { context: result.context } : {}) })
    }
    return {
      data: await Promise.all(enriched.map(parseRecord)),
      meta,
      ...(result.context ? { context: result.context } : {}),
    }
  }
  if (route.kind === 'delete') {
    if ((route.config.run ? await route.config.run(args) : await source!.delete(state as DetailState)) === false) throw notFound()
    return { ok: true }
  }

  const record = route.config.run
    ? await route.config.run(args)
    : route.kind === 'create' ? await source!.create(state as CreateState<Record<string, unknown>>)
    : route.kind === 'update' ? await source!.update(state as UpdateState<Record<string, unknown>>)
    : await source!.detail(state as DetailState)
  if (record == null && route.kind !== 'create') throw notFound()
  const projected = await projectOne(record)
  const finalRecord = await route.config.enrich?.(projected, args) ?? projected
  return customResponse ? parseCustom({ data: finalRecord }) : { data: await parseRecord(finalRecord) }
}

const httpErrorResponse = (c: Context, error: HttpError) => c.json(toErrorEnvelope(error), error.status as ContentfulStatusCode)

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

export const sprindleNotFound = (c: Context) => httpErrorResponse(c, notFound())
