import { z } from 'zod'
import { errorEnvelopeSchema } from './errors.js'
import { compileManifest, recordSchema, writeContract, type FileRouteManifest, type Resource } from './manifest.js'
import { httpMethods, isBodylessStatus, listMetaSchema, resolveListQuery, resolveResponse, type RuntimeRoute } from './routes.js'

export interface OpenApiInfo { title: string; version: string }
type Schema = Record<string, unknown>
export interface OpenApiDocument {
  openapi: '3.1.0'
  info: OpenApiInfo
  paths: Record<string, Record<string, unknown>>
  components: { schemas: Record<string, Schema> }
}

function jsonSchema(schema: z.ZodType, io: 'input' | 'output') {
  const { $schema: _dialect, ...value } = z.toJSONSchema(schema, { io, unrepresentable: 'any' })
  return value
}

const object = (properties: Record<string, Schema>, optional: Record<string, Schema> = {}) =>
  ({ type: 'object', properties: { ...properties, ...optional }, required: Object.keys(properties) })

function responseSchema(kind: RuntimeRoute['kind'], record: Schema) {
  if (kind === 'route') return {}
  if (kind === 'delete') return object({ ok: { type: 'boolean', const: true } })
  if (kind !== 'list') return object({ data: record })
  return object({ data: { type: 'array', items: record }, meta: jsonSchema(listMetaSchema, 'output') }, { context: { type: 'object', additionalProperties: true } })
}

function rewriteRefs(value: unknown, prefix: string): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteRefs(item, prefix))
  if (!value || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    const next = key === '$ref' && typeof item === 'string' && item.startsWith('#') ? prefix + item.slice(1) : rewriteRefs(item, prefix)
    if (next !== item) changed = true
    out[key] = next
  }
  return changed ? out : value
}

function collectFields(schema: z.core.JSONSchema.JSONSchema, fields = new Map<string, { schema: Schema | boolean; required: boolean }>()) {
  for (const part of schema.allOf ?? []) collectFields(part, fields)
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    const previous = fields.get(name)
    const next = previous && JSON.stringify(previous.schema) !== JSON.stringify(property) ? { allOf: [previous.schema, property] } : property
    fields.set(name, { schema: next, required: (schema.required?.includes(name) ?? false) || (previous?.required ?? false) })
  }
  return fields
}

function queryParameters(route: RuntimeRoute, resource?: Resource) {
  const { schemas, defaults, defaultSortOrder } = route.kind === 'list'
    ? resolveListQuery(route.config.query, resource?.read, resource?.entity)
    : { schemas: route.kind === 'route' && route.config.query ? [route.config.query] : [], defaults: undefined, defaultSortOrder: undefined }
  const fields = collectFields({ allOf: schemas.map((schema) => jsonSchema(schema, 'input')) })
  return [...fields].map(([name, field]) => {
    const fallback = name === 'order' ? (defaults?.order ?? defaultSortOrder) : name === 'sort' ? defaults?.sort : undefined
    return {
      name, in: 'query',
      required: fallback === undefined && field.required,
      schema: fallback === undefined ? field.schema : { ...(typeof field.schema === 'object' ? field.schema : {}), default: fallback },
    }
  })
}

export function compileOpenApi(manifest: FileRouteManifest, info: OpenApiInfo): OpenApiDocument {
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
      document.components.schemas[name] = rewriteRefs(jsonSchema(schema, io), `#/components/schemas/${name}`) as Schema
    }
    return { $ref: `#/components/schemas/${name}` }
  }

  const error = component('HttpError', errorEnvelopeSchema, 'output')
  for (const group of compileManifest(manifest)) {
    const path = group.httpPath.replace(/:([^/]+)/g, '{$1}')
    const operations: Record<string, unknown> = {}
    document.paths[path] = operations
    for (const method of httpMethods) {
      const endpoint = group.methods.get(method)
      if (!endpoint) continue
      const { route, resource } = endpoint
      const operationName = `${method.toLowerCase()} ${path}`
      const record = resource && route.kind !== 'route' && route.kind !== 'delete'
        ? component(resource.entity.name, recordSchema(resource), 'output') : {}
      const input = route.kind === 'route' ? route.config.input : writeContract(route, resource)?.input
      const form = route.kind === 'route' ? route.config.form : undefined
      const params = route.kind === 'route' && route.config.params ? jsonSchema(route.config.params, 'input').properties : undefined
      const parameters = [
        ...group.parameters.map((name) => ({ name, in: 'path', required: true, schema: params?.[name] ?? { type: 'string' } })),
        ...queryParameters(route, resource),
      ]
      const { status, schema, headers, contentType = 'application/json' } = resolveResponse(route)
      const { permission, summary, operationId } = route.config.meta ?? {}
      const responses: Record<number, unknown> = {}
      const errors = route.config.errors ?? {}
      for (const code of new Set([400, 401, 403, 404, 500, ...Object.keys(errors).map(Number), status])) {
        const success = code === status
        const declared = success ? schema : errors[code]
        const response: Schema = { description: success ? (code >= 300 ? 'Redirect' : 'Success') : code === 304 ? 'Not Modified' : 'Error' }
        if (method !== 'HEAD' && !isBodylessStatus(code) && !(declared instanceof z.ZodVoid)) {
          const body = declared ? component(`${operationName} ${code}`, declared, 'output')
            : success ? responseSchema(route.kind, record) : error
          response.content = { [success ? contentType : 'application/json']: { schema: body } }
        }
        if (success && headers) {
          response.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, { schema: jsonSchema(value, 'output') }]))
        }
        responses[code] = response
      }
      const operation: Schema = { responses }
      if (permission !== undefined) operation['x-permission'] = permission
      if (operationId !== undefined) operation.operationId = operationId
      if (summary !== undefined) operation.summary = summary
      if (parameters.length) operation.parameters = parameters
      if (input || form) {
        const content: Schema = {}
        if (input) content['application/json'] = { schema: component(route.kind === 'route' ? `${operationName} Input` : `${resource?.entity.name} ${route.kind}`, input, 'input') }
        if (form) content['application/x-www-form-urlencoded'] = { schema: jsonSchema(form, 'input') }
        operation.requestBody = { required: true, content }
      }
      operations[method.toLowerCase()] = operation
    }
  }
  return document
}
