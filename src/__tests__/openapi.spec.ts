import { expect, test } from 'vitest'
import { z } from 'zod'
import { defineEntity } from '../entity.js'
import { compileOpenApi } from '../openapi.js'
import { create, defineRoute, defineScope, deleteRoute, detail, list, listQuery, update } from '../routes.js'

const json = (schema: unknown) => ({ content: { 'application/json': { schema } } })
const query = (name: string, schema: unknown, required = false) => ({ name, schema, in: 'query', required })
const ref = z.object({ $ref: z.string().startsWith('#/components/schemas/') })
const content = z.object({ content: z.object({ 'application/json': z.object({ schema: ref }) }) })
const inputs = z.object({ requestBody: content.extend({ required: z.literal(true) }) })
const record = z.object({
  responses: z.object({ '200': z.object({
    content: z.object({ 'application/json': z.object({
      schema: z.object({ properties: z.object({ data: ref }) }),
    }) }),
  }) }),
})

test('documents CSV success and JSON errors for a file route', () => {
  const doc = compileOpenApi([
    { httpPath: '/report', sourcePath: 'report', scopes: [], handlers: {
      GET: defineRoute({
        response: { status: 200, contentType: 'text/csv', schema: z.string() },
        action: ({ c }) => c.text('name\nAda\n', 200, { 'Content-Type': 'text/csv' }),
      }),
    } },
  ], { title: 'Reports', version: '1.0.0' })

  const operation = doc.paths['/report'].get
  expect(operation).toHaveProperty(['responses', '200', 'content'], {
    'text/csv': { schema: { $ref: '#/components/schemas/GetReport200' } },
  })
  expect(doc.components.schemas.GetReport200).toEqual({ type: 'string' })
  expect(operation).toHaveProperty(['responses', '400', 'content'], {
    'application/json': { schema: { $ref: '#/components/schemas/HttpError' } },
  })
})

test('documents request and response contracts for file routes and CRUD resources', () => {
  const select = z.object({ id: z.string() })
  const entity = defineEntity('billing-plan', {
    table: {}, schemas: { create: z.object({ title: z.string() }), update: z.object({ title: z.string().optional() }), select },
  })
  const alternate = defineEntity('billing_plan', { table: {}, schemas: { ...entity.schemas, select } })
  const scope = defineScope({
    entity, read: { query: listQuery({ level: z.coerce.number().int().min(1) }) }, enrich: { schema: select.extend({ label: z.string() }), run: (row) => ({ ...row, label: row.id }) },
  })
  const info = { title: 'Billing', version: '2.0.0' }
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
        response: { status: 202, schema: z.object({ queued: z.literal(true) }) },
        action: () => ({ queued: true }),
      }),
    } },
  ], info)

  const plans = doc.paths['/plans']
  const plan = doc.paths['/plans/{id}']
  const report = doc.paths['/report/{reportId}']
  expect(doc).toMatchObject({ openapi: '3.1.0', info })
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
  expect(report.post).toMatchObject({ parameters: [
    { name: 'reportId', in: 'path', required: true, schema: { type: 'string', pattern: '^r-' } },
    query('csv', expect.objectContaining({ const: 'yes' }), true),
  ] })
  expect(report.post).toMatchObject({ responses: { 202: json({ $ref: expect.stringContaining('/PostReportReportId202') }) } })
  expect(doc.components.schemas.PostReportReportId202).toMatchObject({
    properties: { queued: { const: true } }, required: ['queued'],
  })

  const component = ({ $ref }: z.output<typeof ref>) => doc.components.schemas[$ref.split('/').at(-1) ?? '']
  const input = (operation: unknown) => component(inputs.parse(operation).requestBody.content['application/json'].schema)
  expect(input(plans.post)).toMatchObject({ properties: { title: { type: 'string' } }, required: ['title'] })
  expect(input(plan.patch)).toMatchObject({ properties: { title: { type: 'string' } } })
  expect(input(plan.patch)).not.toHaveProperty('required')
  expect(input(report.post)).toMatchObject({ properties: { year: { type: 'integer' } }, required: ['year'] })

  const output = (operation: unknown) => record.parse(operation).responses['200'].content['application/json'].schema.properties.data
  const enriched = output(plan.get)
  const plain = output(doc.paths['/other/{id}'].get)
  expect(enriched).not.toEqual(plain)
  expect(component(enriched)).toMatchObject({ required: ['id', 'label'], properties: { label: { type: 'string' } } })
  expect(component(plain)).toMatchObject({ required: ['id'] })
  expect(plans.get).toMatchObject({ responses: { 200: json({
    properties: { data: { type: 'array', items: enriched }, meta: { required: ['page', 'pageSize', 'total'] } },
    required: ['data', 'meta'],
  }) } })
  expect(plan.delete).toMatchObject({ responses: { 200: json({ properties: { ok: { const: true } } }) } })
  expect(plans.post).toMatchObject({
    'x-permission': 'create-plans', operationId: 'createPlan', summary: 'Create a plan',
    responses: { 201: json({ properties: { data: enriched } }) },
  })
})
