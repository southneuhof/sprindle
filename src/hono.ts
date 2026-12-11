import type { Context, Hono, MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { isEntity, type Entity } from './entity.js'
import { HttpError, isHttpError, isZodError, notFound, toErrorEnvelope, validationError, zodErrorIssues } from './errors.js'
import {
  compareRoutePaths, httpMethods, isPathParameter, isRouteDefinition, isScopeDefinition, isStaticSegment,
  resolveListQuery, resolveResponse, runAfter, runAuthorize, runBefore, runError, runValidate,
} from './routes.js'
import type {
  CreateState, DataWriteHook, DetailState, HttpMethod, ListState, RequestArgs, ResourceAdapter, ResourceOperations,
  RuntimeArgs, RuntimePipeline, RuntimeRoute, RuntimeScope, RuntimeScopeConfig, ScopeReadConfig, UpdateState,
} from './routes.js'

export interface FileRouteManifestEntry {
  httpPath: string
  sourcePath: string
  scopes: readonly unknown[]
  handlers: Record<string, unknown>
}

export type FileRouteManifest = readonly FileRouteManifestEntry[]

interface Resource {
  entity: Entity
  source?: ResourceOperations
  read?: ScopeReadConfig
  enrich?: RuntimeScopeConfig['enrich']
  adapterScope: object
}

interface Endpoint {
  sourcePath: string
  scopes: RuntimeScopeConfig[]
  resource?: Resource
  route: RuntimeRoute
  param?: string
}

interface PathGroup {
  httpPath: string
  parameters: string[]
  methods: Map<HttpMethod, Endpoint>
  sourcePath: string
}

const resourceMethods = {
  list: 'GET',
  detail: 'GET',
  create: 'POST',
  update: 'PATCH',
  delete: 'DELETE',
} satisfies Record<Exclude<RuntimeRoute['kind'], 'route'>, HttpMethod>

export function compileManifest(manifest: FileRouteManifest) {
  const groups = new Map<string, PathGroup>()
  for (const entry of manifest) {
    const { sourcePath } = entry
    const httpPath = entry.httpPath.replace(/\/+$/, '') || '/'
    if (!entry.httpPath.startsWith('/')) throw new Error(`${sourcePath}: invalid route path "${entry.httpPath}".`)
    const segments = httpPath === '/' ? [] : httpPath.slice(1).split('/')
    const parameters: string[] = []
    for (const segment of segments) {
      if (segment.startsWith(':') && isPathParameter(segment.slice(1))) {
        parameters.push(segment.slice(1))
      } else if (!isStaticSegment(segment)) {
        throw new Error(`${sourcePath}: invalid path segment "${segment}".`)
      }
    }
    if (new Set(parameters).size !== parameters.length) throw new Error(`${sourcePath}: duplicate path parameter.`)

    const scopes: RuntimeScopeConfig[] = []
    let resource: Resource | undefined
    for (const scope of entry.scopes) {
      if (!isScopeDefinition(scope)) throw new Error(`${sourcePath}: invalid scope definition.`)
      const config = scope.config
      scopes.push(config)
      if (config.entity !== undefined) {
        if (!isEntity(config.entity)) throw new Error(`${sourcePath}: use defineEntity in the entity scope.`)
        resource = { entity: config.entity, source: config.source, read: config.read, enrich: config.enrich, adapterScope: scope }
      } else if (config.read || config.source || config.enrich) {
        if (!resource) throw new Error(`${sourcePath}: read, source, and enrich require an entity scope.`)
        resource = {
          entity: resource.entity,
          source: config.source ?? resource.source,
          read: config.read ?? resource.read,
          enrich: config.enrich ?? resource.enrich,
          adapterScope: config.read || config.source ? scope : resource.adapterScope,
        }
      }
    }

    const key = segments.map((segment) => segment.startsWith(':') ? ':' : segment).join('/')
    const group = groups.get(key) ?? { httpPath, parameters, methods: new Map<HttpMethod, Endpoint>(), sourcePath }
    if (group.httpPath !== httpPath) {
      throw new Error(`${sourcePath}: parameter names for ${httpPath} conflict with ${group.sourcePath}.`)
    }
    for (const method of httpMethods) {
      if (!Object.hasOwn(entry.handlers, method)) continue
      const route = entry.handlers[method]
      if (!isRouteDefinition(route)) throw new Error(`${sourcePath}: ${method} must use a Sprindle route helper.`)
      const previous = group.methods.get(method)
      if (previous) throw new Error(`${sourcePath}: duplicate ${method} ${httpPath}; also ${previous.sourcePath}.`)
      if (route.kind !== 'route') {
        if (resourceMethods[route.kind] !== method) throw new Error(`${sourcePath}: ${route.kind} cannot be exported as ${method}.`)
        if (!resource) throw new Error(`${sourcePath}: ${route.kind} needs an entity scope.`)
        if ((route.kind === 'create' || route.kind === 'update') && !resource.entity.schemas[route.kind]) {
          throw new Error(`${sourcePath}: ${route.kind} needs a write schema for "${resource.entity.name}".`)
        }
      }
      let param: string | undefined
      if (route.kind === 'detail' || route.kind === 'update' || route.kind === 'delete') {
        param = route.config.param ?? 'id'
        if (!parameters.includes(param)) throw new Error(`${sourcePath}: ${route.kind} needs parameter "${param}".`)
      }
      group.methods.set(method, { sourcePath, scopes, resource, route, param })
    }
    groups.set(key, group)
  }
  return [...groups.values()].filter(({ methods }) => methods.size).sort((a, b) => compareRoutePaths(a.httpPath, b.httpPath))
}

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
  for (const group of groups) {
    const { httpPath, methods, parameters } = group
    const head = methods.get('HEAD')
    if (head) {
      const middleware = [...endpointMiddleware(head), requestHandler(head, parameters, options, operations)]
      app.on(['GET'], [httpPath], ...middleware.map((handler): MiddlewareHandler =>
        (c, next) => c.req.method === 'HEAD' ? handler(c, next) : next(),
      ))
    }
    for (const [method, endpoint] of methods) {
      if (method === 'HEAD') continue
      app.on([method], [httpPath], ...endpointMiddleware(endpoint), requestHandler(endpoint, parameters, options, operations))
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

function endpointMiddleware({ route }: Endpoint) {
  return route.kind === 'route' ? route.config.middleware ?? [] : []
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

function requestHandler(
  endpoint: Endpoint,
  parameters: string[],
  options: SprindleInstallOptions,
  operations: Map<object, ResourceOperations>,
) {
  const { route, resource } = endpoint
  const source = resource && operations.get(resource.adapterScope)
  const listQuery = route.kind === 'list' ? resolveListQuery(route.config.query, resource?.read?.query) : undefined
  const listFields = new Set(listQuery?.schemas.flatMap((schema) => schema instanceof z.ZodObject ? Object.keys(schema.shape) : []))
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

      if (route.kind === 'route') {
        const { config } = route
        if (config.params) Object.assign(params, await parseInput(config.params, params))
        if (config.input) parsed.input = await parseInput(config.input, await jsonBody(c))
        if (config.query) parsed.query = await parseInput(config.query, c.req.query())
        state = await config.state?.({ ...args, ...parsed }) ?? {}
      } else if (listQuery) {
        const requested = c.req.query()
        const defaultOrder = requested.sort === undefined && listQuery.defaults?.sort === undefined
          ? resource?.read?.defaultSort?.order
          : undefined
        const raw: Record<string, string> = {
          ...(defaultOrder === undefined ? {} : { order: defaultOrder }),
          ...listQuery.defaults,
          ...requested,
        }
        const [first, ...rest] = listQuery.schemas
        const inputFor = (schema: z.ZodType) => schema instanceof z.ZodObject && schema.def.catchall instanceof z.ZodNever
          ? Object.fromEntries(Object.entries(raw).filter(([key]) => !listFields.has(key) || Object.hasOwn(schema.shape, key)))
          : raw
        let query = await parseInput(first, inputFor(first))
        for (const schema of rest) {
          const additions = await parseInput(schema, inputFor(schema))
          const fields = Object.entries(additions).filter(([key, value]) =>
            !Object.hasOwn(query, key) || value !== raw[key] || (schema instanceof z.ZodObject && Object.hasOwn(schema.shape, key)),
          )
          query = { ...query, ...Object.fromEntries(fields) }
        }
        state = { query, where: [] } satisfies ListState
      } else if (route.kind === 'create' || route.kind === 'update') {
        const entity = resource!.entity
        const operation = route.kind
        const input = await parseInput(entity.schemas[operation]!, await jsonBody(c))
        const values = await options.dataWrite?.({ c, entity, context: args.context, identity: args.identity, operation }) ?? {}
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
        await runValidate(layer.pipeline, layerArgs(layer.args))
      }

      const complete = layerArgs(args)
      let response = route.kind === 'route'
        ? toResponse(c, await route.config.action(complete), status)
        : await runResource(route, complete, source, resource!, enrichment ?? args, status)
      for (const layer of [...entered].reverse()) {
        response = await runAfter(layer.pipeline, layerArgs(layer.args), response)
      }
      return response
    } catch (cause) {
      let error = cause
      for (let index = entered.length - 1; index >= 0; index--) {
        const layer = entered[index]
        try {
          const response = await runError(layer.pipeline, { ...layer.args, ...parsed, state, error })
          if (response) return response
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
  if (status === 204 || status === 205 || status === 304) return c.body(null, status)
  return c.json(value as object, status as ContentfulStatusCode)
}

async function runResource(
  route: Exclude<RuntimeRoute, { kind: 'route' }>,
  args: RuntimeArgs,
  source: ResourceOperations | undefined,
  { entity, enrich }: Resource,
  enrichment: BaseArgs,
  status: number,
) {
  const { c, state } = args

  const select = enrich?.schema ?? entity.schemas.select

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
    return toResponse(c, { data, meta: { page, pageSize, total: result.total }, ...(result.context ? { context: result.context } : {}) }, status)
  }
  if (route.kind === 'delete') {
    const { run } = route.config
    if ((run ? await run(args) : await source!.delete(state as DetailState)) === false) throw notFound()
    return toResponse(c, { ok: true }, status)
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
  return toResponse(c, { data }, status)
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
