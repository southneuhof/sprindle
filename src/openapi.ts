import { z } from 'zod'
import { compileManifest, type FileRouteManifest } from './hono.js'
import { httpMethods, resolveListSchema, type RuntimeRoute } from './routes.js'

export interface OpenApiInfo {
  title: string
  version: string
}

type Schema = Record<string, unknown>

export interface OpenApiDocument {
  openapi: '3.1.0'
  info: OpenApiInfo
  paths: Record<string, Record<string, unknown>>
  components: { schemas: Record<string, Schema> }
}

const errorSchema = {
  type: 'object',
  properties: {
    error: { type: 'string' },
    message: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: { field: { type: 'string' }, message: { type: 'string' } },
        required: ['message'],
      },
    },
  },
  required: ['error'],
}

function jsonSchema(schema: z.ZodType, io: 'input' | 'output') {
  const { $schema: _dialect, ...value } = z.toJSONSchema(schema, { io, unrepresentable: 'any' })
  return value
}

function json(schema: Schema) {
  return { 'application/json': { schema } }
}

function object(properties: Record<string, Schema>) {
  return { type: 'object', properties, required: Object.keys(properties) }
}

function responseSchema(kind: RuntimeRoute['kind'], record: Schema) {
  if (kind === 'route') return {}
  if (kind === 'delete') return object({ ok: { type: 'boolean', const: true } })
  if (kind !== 'list') return object({ data: record })
  return object({
    data: { type: 'array', items: record },
    page: { type: 'integer' },
    limit: { type: 'integer' },
    total: { type: 'integer' },
  })
}

function queryParameters(schema: z.ZodType | undefined) {
  if (!schema) return []
  const { properties, required } = jsonSchema(schema, 'input')
  return Object.entries(properties ?? {}).map(([name, parameter]) => ({
    name,
    in: 'query',
    required: required?.includes(name) ?? false,
    schema: parameter,
  }))
}

export function generateOpenApi(manifest: FileRouteManifest, info: OpenApiInfo): OpenApiDocument {
  const document: OpenApiDocument = { openapi: '3.1.0', info, paths: {}, components: { schemas: {} } }
  const names = new Map<z.ZodType, Map<string, string>>()

  function component(base: string, schema: z.ZodType, io: 'input' | 'output') {
    const key = base.split(/[^a-z0-9]+/i).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('') || 'Resource'
    const identity = `${io}:${base}`
    const known = names.get(schema) ?? new Map<string, string>()
    let name = known.get(identity)
    if (!name) {
      name = key
      for (let suffix = 2; Object.hasOwn(document.components.schemas, name); suffix++) name = `${key}${suffix}`
      known.set(identity, name)
      names.set(schema, known)
      const ref = `#/components/schemas/${name}`
      const serialized = JSON.stringify(jsonSchema(schema, io), (key, value) => {
        return key === '$ref' && typeof value === 'string' && value.startsWith('#') ? ref + value.slice(1) : value
      })
      document.components.schemas[name] = JSON.parse(serialized)
    }
    return { $ref: `#/components/schemas/${name}` }
  }

  for (const group of compileManifest(manifest)) {
    const path = group.httpPath.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}')
    const operations: Record<string, unknown> = {}
    document.paths[path] = operations
    for (const method of httpMethods) {
      const endpoint = group.methods.get(method)
      if (!endpoint) continue
      const { route, resource } = endpoint
      const entity = resource?.entity
      const select = resource?.enrich?.schema ?? entity?.schemas.select
      const record = entity && select && route.kind !== 'route' && route.kind !== 'delete'
        ? component(entity.name, select, 'output')
        : {}
      const input = route.kind === 'route' ? route.config.input
        : route.kind === 'create' || route.kind === 'update' ? entity?.schemas[route.kind] : undefined
      const query = route.kind === 'route' ? route.config.query
        : route.kind === 'list' ? resolveListSchema(route.config.query, resource?.read?.query) : undefined
      const parameters = [
        ...group.parameters.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
        ...queryParameters(query),
      ]
      const success = route.kind === 'create' ? 201 : 200
      const responses = Object.fromEntries([success, 400, 401, 403, 404, 500].map((status) => {
        const description = status === success ? 'Success' : 'Error'
        const schema = status === success ? responseSchema(route.kind, record) : errorSchema
        return [status, { description, ...(method === 'HEAD' ? {} : { content: json(schema) }) }]
      }))
      operations[method.toLowerCase()] = {
        responses,
        ...(parameters.length ? { parameters } : {}),
        ...(input ? {
          requestBody: {
            required: true,
            content: json(component(
              route.kind === 'route' ? `${method} ${path} Input` : `${entity?.name} ${route.kind}`,
              input,
              'input',
            )),
          },
        } : {}),
      }
    }
  }
  return document
}
