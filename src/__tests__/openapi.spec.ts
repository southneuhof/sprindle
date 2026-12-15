import { expect, test } from 'vitest'
import { z } from 'zod'
import { defineEntity } from '../entity.js'
import { compileOpenApi } from '../openapi.js'
import { create, defineRoute, defineScope, deleteRoute, detail, list, listQuery, update } from '../routes.js'

const json = (schema: unknown) => ({ content: { 'application/json': { schema } } })
const query = (name: string, schema: unknown, required = false) => ({ name, schema, in: 'query', required })

test('compiles OpenAPI 3.1 contracts for CRUD resources, custom routes, and non-JSON responses', () => {
  const select = z.object({ id: z.string() })
  const entity = defineEntity('billing-plan', {
    table: {}, schemas: { create: z.object({ title: z.string() }), update: z.object({ title: z.string().optional() }), select },
  })
  const alternate = defineEntity('billing_plan', { table: {}, schemas: { ...entity.schemas, select } })
  const scope = defineScope({
    entity, read: { query: listQuery({ level: z.coerce.number().int().min(1) }) },
    enrich: { schema: select.extend({ label: z.string() }), run: (row) => ({ ...row, label: row.id }) },
  })
  const doc = compileOpenApi([
    { httpPath: '/plans', sourcePath: 'plans', scopes: [scope], handlers: {
      GET: list({ query: { enumFilters: { tier: ['free', 'paid'] }, defaultSort: 'title', defaultOrder: 'desc' } }),
      POST: create({ meta: { permission: 'create-plans', operationId: 'createPlan', summary: 'Create a plan' } }),
    } },
    { httpPath: '/plans/:id', sourcePath: 'plan', scopes: [scope], handlers: { GET: detail(), PATCH: update(), DELETE: deleteRoute() } },
    { httpPath: '/other/:id', sourcePath: 'other', scopes: [defineScope({ entity: alternate })], handlers: { GET: detail() } },
    { httpPath: '/report/:reportId', sourcePath: 'report', scopes: [scope], handlers: {
      GET: list({ query: listQuery({ region: z.literal('eu') }) }),
      POST: defineRoute({
        input: z.object({ year: z.number().int() }),
        query: z.object({ csv: z.literal('yes') }),
        params: z.object({ reportId: z.string().regex(/^r-/) }),
        response: { status: 202, contentType: 'text/csv', schema: z.string() },
        action: ({ c }) => c.text('ok', 202),
      }),
    } },
  ], { title: 'Billing', version: '2.0.0' })

  const plans = doc.paths['/plans'] as Record<string, any>
  const plan = doc.paths['/plans/{id}'] as Record<string, any>
  const report = doc.paths['/report/{reportId}'] as Record<string, any>
  const schemaOf = (ref: { $ref: string }) => doc.components.schemas[ref.$ref.split('/').at(-1)!]

  expect(doc).toMatchObject({ openapi: '3.1.0', info: { title: 'Billing', version: '2.0.0' } })
  expect(plans.get).toMatchObject({ parameters: expect.arrayContaining([
    query('page', expect.objectContaining({ default: 1 })), query('pageSize', expect.objectContaining({ default: 10 })),
    query('level', expect.objectContaining({ type: 'integer', minimum: 1 }), true),
    query('tier', expect.objectContaining({ enum: ['free', 'paid'] })),
    query('sort', expect.objectContaining({ default: 'title' })),
    query('order', expect.objectContaining({ default: 'desc' })),
  ]) })
  expect(plan.get).toMatchObject({ parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] })
  expect(report.get).toMatchObject({ parameters: expect.arrayContaining([
    query('region', expect.objectContaining({ const: 'eu' }), true),
    query('level', expect.objectContaining({ type: 'integer', minimum: 1 }), true),
  ]) })
  expect(report.post).toMatchObject({
    parameters: [{ name: 'reportId', in: 'path', required: true, schema: { type: 'string', pattern: '^r-' } }, query('csv', expect.objectContaining({ const: 'yes' }), true)],
    responses: {
      202: { content: { 'text/csv': { schema: { $ref: '#/components/schemas/PostReportReportId202' } } } },
      400: json({ $ref: '#/components/schemas/HttpError' }),
    },
  })
  expect(doc.components.schemas.PostReportReportId202).toEqual({ type: 'string' })
  expect(schemaOf(plans.post.requestBody.content['application/json'].schema)).toMatchObject({ properties: { title: { type: 'string' } }, required: ['title'] })
  expect(schemaOf(plan.patch.requestBody.content['application/json'].schema)).not.toHaveProperty('required')
  expect(schemaOf(report.post.requestBody.content['application/json'].schema)).toMatchObject({ properties: { year: { type: 'integer' } }, required: ['year'] })

  const enriched = plan.get.responses['200'].content['application/json'].schema.properties.data
  const plain = (doc.paths['/other/{id}'] as any).get.responses['200'].content['application/json'].schema.properties.data
  expect(enriched).not.toEqual(plain)
  expect(schemaOf(enriched)).toMatchObject({ required: ['id', 'label'] })
  expect(schemaOf(plain)).toMatchObject({ required: ['id'] })
  expect(plans.get).toMatchObject({ responses: { 200: json({ properties: { data: { type: 'array', items: enriched }, meta: { required: ['page', 'pageSize', 'total'] } }, required: ['data', 'meta'] }) } })
  expect(plan.delete).toMatchObject({ responses: { 200: json({ properties: { ok: { const: true } } }) } })
  expect(plans.post).toMatchObject({ 'x-permission': 'create-plans', operationId: 'createPlan', summary: 'Create a plan', responses: { 201: json({ properties: { data: enriched } }) } })
})
