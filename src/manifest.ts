import type { Entity } from './entity.js'
import { httpMethods, isRouteDefinition, isScopeDefinition } from './routes.js'
import type { HttpMethod, ResourceOperations, RuntimeRoute, RuntimeScopeConfig, ScopeReadConfig } from './routes.js'

export interface FileRouteManifestEntry {
  httpPath: string
  sourcePath: string
  scopes: readonly unknown[]
  handlers: Record<string, unknown>
}

export type FileRouteManifest = readonly FileRouteManifestEntry[]

export interface Resource {
  entity: Entity
  source?: ResourceOperations
  read?: ScopeReadConfig
  enrich?: RuntimeScopeConfig['enrich']
  adapterScope: object
}

export interface Endpoint {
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

const resourceDescriptors: Record<Exclude<RuntimeRoute['kind'], 'route'>, { method: HttpMethod; hasParam?: true; write?: 'create' | 'update' }> = {
  list: { method: 'GET' },
  detail: { method: 'GET', hasParam: true },
  create: { method: 'POST', write: 'create' },
  update: { method: 'PATCH', hasParam: true, write: 'update' },
  delete: { method: 'DELETE', hasParam: true },
}

export function writeContract({ kind }: RuntimeRoute, resource?: Resource) {
  if (kind === 'route') return undefined
  const operation = resourceDescriptors[kind].write
  return operation ? { operation, input: resource?.entity.schemas[operation] } : undefined
}

export function recordSchema(resource: Resource) {
  return resource.enrich?.schema ?? resource.entity.schemas.select
}

export function pathParameters(segments: readonly string[], sourcePath: string) {
  const parameters: string[] = []
  for (const segment of segments) {
    if (segment.startsWith(':') && isPathParameter(segment.slice(1))) parameters.push(segment.slice(1))
    else if (!isStaticSegment(segment)) throw new Error(`${sourcePath}: invalid path segment "${segment}".`)
  }
  if (new Set(parameters).size !== parameters.length) throw new Error(`${sourcePath}: duplicate path parameter.`)
  return parameters
}

function resolveScopes({ scopes: definitions, sourcePath }: FileRouteManifestEntry) {
  const scopes: RuntimeScopeConfig[] = []
  let resource: Resource | undefined
  for (const scope of definitions) {
    if (!isScopeDefinition(scope)) throw new Error(`${sourcePath}: invalid scope definition.`)
    const { config } = scope
    scopes.push(config)
    if (config.entity !== undefined) {
      resource = { entity: config.entity, source: config.source, read: config.read, enrich: config.enrich, adapterScope: scope }
    } else if (config.read || config.source || config.enrich) {
      if (!resource) throw new Error(`${sourcePath}: read, source, and enrich require an entity scope.`)
      if (config.source || config.read) resource.adapterScope = scope
      if (config.source) resource.source = config.source
      if (config.read) resource.read = config.read
      if (config.enrich) resource.enrich = config.enrich
    }
  }
  return { scopes, resource }
}

export function compileManifest(manifest: FileRouteManifest) {
  const groups = new Map<string, PathGroup>()
  for (const entry of manifest) {
    const { sourcePath } = entry
    const httpPath = entry.httpPath.replace(/\/+$/, '') || '/'
    if (!entry.httpPath.startsWith('/')) throw new Error(`${sourcePath}: invalid route path "${entry.httpPath}".`)
    const segments = httpPath === '/' ? [] : httpPath.slice(1).split('/')
    const parameters = pathParameters(segments, sourcePath)
    const { scopes, resource } = resolveScopes(entry)
    const key = segments.map((segment) => segment.startsWith(':') ? ':' : segment).join('/')
    const group = groups.get(key) ?? { httpPath, parameters, methods: new Map<HttpMethod, Endpoint>(), sourcePath }
    if (group.httpPath !== httpPath) throw new Error(`${sourcePath}: parameter names for ${httpPath} conflict with ${group.sourcePath}.`)
    for (const method of httpMethods) {
      if (!Object.hasOwn(entry.handlers, method)) continue
      const route = entry.handlers[method]
      if (!isRouteDefinition(route)) throw new Error(`${sourcePath}: ${method} must use a Sprindle route helper.`)
      const previous = group.methods.get(method)
      if (previous) throw new Error(`${sourcePath}: duplicate ${method} ${httpPath}; also ${previous.sourcePath}.`)
      let param: string | undefined
      if (route.kind !== 'route') {
        const descriptor = resourceDescriptors[route.kind]
        if (descriptor.method !== method) throw new Error(`${sourcePath}: ${route.kind} cannot be exported as ${method}.`)
        if (!resource) throw new Error(`${sourcePath}: ${route.kind} needs an entity scope.`)
        if (descriptor.write && !resource.entity.schemas[descriptor.write]) {
          throw new Error(`${sourcePath}: ${route.kind} needs a write schema for "${resource.entity.name}".`)
        }
        if (descriptor.hasParam) {
          param = (route.config as { param?: string }).param ?? 'id'
          if (!parameters.includes(param)) throw new Error(`${sourcePath}: ${route.kind} needs parameter "${param}".`)
        }
      }
      group.methods.set(method, { sourcePath, scopes, resource, route, param })
    }
    groups.set(key, group)
  }
  return [...groups.values()].filter(({ methods }) => methods.size).sort((a, b) => compareRoutePaths(a.httpPath, b.httpPath))
}

export const isPathParameter = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
export const isStaticSegment = (segment: string) => /^[^/:*{}[\]?#\\]+$/.test(segment) && segment !== '.' && segment !== '..'

export function compareRoutePaths(left: string, right: string) {
  const a = left.split('/')
  const b = right.split('/')
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = Number(a[index].startsWith(':')) - Number(b[index].startsWith(':'))
    if (difference) return difference
  }
  return b.length - a.length || (left < right ? -1 : Number(left > right))
}
