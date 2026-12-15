import { z } from 'zod'
import { errorEnvelopeSchema } from './errors.js'
import { compileManifest, recordSchema, writeContract, type FileRouteManifest } from './manifest.js'
import { httpMethods, isBodylessStatus, listMetaSchema, resolveListQuery, resolveResponse, type RuntimeRoute, type ScopeReadConfig } from './routes.js'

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

function jsonSchema(schema: z.ZodType, io: 'input' | 'output') {
  const { $schema: _dialect, ...value } = z.toJSONSchema(schema, { io, unrepresentable: 'any' })
  return value
}

function object(properties: Record<string, Schema>, optional: Record<string, Schema> = {}) {
  return { type: 'object', properties: { ...properties, ...optional }, required: Object.keys(properties) }
}

function responseSchema(kind: RuntimeRoute['kind'], record: Schema) {
  if (kind === 'route') return {}
  if (kind === 'delete') return object({ ok: { type: 'boolean', const: true } })
  if (kind !== 'list') return object({ data: record })
  return object({
    data: { type: 'array', items: record },
    meta: jsonSchema(listMetaSchema, 'output'),
  }, { context: { type: 'object', additionalProperties: true } })
}

function propertiesOf(schema: z.core.JSONSchema.JSONSchema) {
  const { properties, required, allOf } = schema
  const fields = new Map<string, { schema: Schema | boolean; required: boolean }>()
  for (const part of allOf ?? []) {
    for (const [name, field] of propertiesOf(part)) addField(name, field.schema, field.required)
  }
  for (const [name, property] of Object.entries(properties ?? {})) {
    addField(name, property, required?.includes(name) ?? false)
  }
  return fields

  function addField(name: string, property: Schema | boolean, required: boolean) {
    const previous = fields.get(name)
    const schema = previous && JSON.stringify(previous.schema) !== JSON.stringify(property)
      ? { allOf: [previous.schema, property] }
      : property
    fields.set(name, { schema, required: required || (previous?.required ?? false) })
  }
}

function queryParameters(route: RuntimeRoute, inherited: ScopeReadConfig['query']) {
  const { schemas, defaults } = route.kind === 'list' ? resolveListQuery(route.config.query, inherited)
    : { schemas: route.kind === 'route' && route.config.query ? [route.config.query] : [], defaults: undefined }
  const fields = propertiesOf({ allOf: schemas.map((schema) => jsonSchema(schema, 'input')) })
  return [...fields].map(([name, field]) => {
    const fallback = name === 'order' ? defaults?.order : name === 'sort' ? defaults?.sort : undefined
    return {
      name,
      in: 'query',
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
      const ref = `#/components/schemas/${name}`
      const serialized = JSON.stringify(jsonSchema(schema, io), (key, value) => {
        return key === '$ref' && typeof value === 'string' && value.startsWith('#') ? ref + value.slice(1) : value
      })
      document.components.schemas[name] = JSON.parse(serialized)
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
      const select = resource && recordSchema(resource)
      const record = resource && select && route.kind !== 'route' && route.kind !== 'delete'
        ? component(resource.entity.name, select, 'output') : {}
      const input = route.kind === 'route' ? route.config.input : writeContract(route, resource)?.input
      const form = route.kind === 'route' ? route.config.form : undefined
      const params = route.kind === 'route' && route.config.params ? jsonSchema(route.config.params, 'input').properties : undefined
      const parameters = [
        ...group.parameters.map((name) => ({ name, in: 'path', required: true, schema: params?.[name] ?? { type: 'string' } })),
        ...queryParameters(route, resource?.read?.query),
      ]
      const { status, schema, headers, contentType = 'application/json' } = resolveResponse(route)
      const { permission, summary, operationId } = route.config.meta ?? {}
      const responses: Record<number, unknown> = {}
      const errors = route.config.errors ?? {}
      const codes = new Set([400, 401, 403, 404, 500, ...Object.keys(errors).map(Number), status])
      for (const code of codes) {
        const success = code === status
        const declared = success ? schema : errors[code]
        const description = success ? (code >= 300 ? 'Redirect' : 'Success') : code === 304 ? 'Not Modified' : 'Error'
        const response: Schema = { description }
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
        if (input) {
          const name = route.kind === 'route' ? `${operationName} Input` : `${resource?.entity.name} ${route.kind}`
          content['application/json'] = { schema: component(name, input, 'input') }
        }
        if (form) content['application/x-www-form-urlencoded'] = { schema: jsonSchema(form, 'input') }
        operation.requestBody = { required: true, content }
      }
      operations[method.toLowerCase()] = operation
    }
  }
  return document
}
