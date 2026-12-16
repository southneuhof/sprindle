# Sprindle reference

## File routes

Export HTTP methods from `+server.ts`. `[id]` maps to `:id`. Parenthesized
folders add no segment. Static routes take precedence over parameters.
`defineRoute({ input, query, params, action })` parses JSON, query, and path
with Zod. An action returns a Hono response or JSON.

| Factory | Method | Success |
|---|---|---|
| `list()` | GET | 200 `{ data, meta: { page, pageSize, total } }` |
| `detail()` | GET | 200 `{ data }` |
| `create()` | POST | 201 `{ data }` |
| `update()` | PATCH | 200 `{ data }` |
| `deleteRoute()` | DELETE | 200 `{ ok: true }` |

`param` overrides the default `:id`. `run` supplies a custom operation.

## Scopes and entities

Export `defineScope({ ... })` from `+scope.ts` as default. Routes inherit
ancestor and local scope context, identity, and entity. Use
`forScope<ParentScope>()` there and `forScope<Scope>()` in routes. Import
both types from `./$types`.

`defineEntity(name, { table, schemas })` from `@southneuhof/sprindle/entity`
requires `select` and the schemas for enabled writes. Use the install adapter,
scope `source`, or route `run` for operations. Scope `enrich: { schema, run }`
maps each record. Route `enrich` can change a record or list. Final parsing
uses route `response`, scope `enrich.schema`, or entity select schema and rejects invalid output with 500.

## Request order

1. Authorize install, scopes (after each context resolver), then route. Identity
   resolves once on first use. Use `authenticated()` as an authorization hook.
2. Parse input and query; set `state.values` from install `dataWrite` for writes.
3. Run `before` then `validate`, each from install through parent, child, route.
   Supported resource states let `before` set `where` or `values`.
4. Run action, enrichment, then `after` in reverse. On error run entered layers'
   reverse `error` hooks. A hook may return a response. Other errors go to Hono.

## List queries

Use `page` (1), `pageSize` (10, max 200), `search`, `sort`, and `order`
(`asc` by default). List results can include `context`. `listQuery(fields)`
adds filters. Policy supports `defaultSort`, `defaultOrder`, and `enumFilters`
and extends scope `read.query`. PostgreSQL uses table-field keys. Use
`read.query` and `read.listWhere` for custom predicates.

## Errors and OpenAPI

`new HttpError(status, code, { message, issues, details })` returns JSON with
`error` as the code. Issues use `{ path, message, code? }` with field names
and numeric indexes. Use `compileOpenApi(manifest, info)` and declare
`response: schema` or `response: { status, schema }`. Set `response.contentType` on custom `defineRoute` actions to document a non-JSON
success response such as `text/csv`, and return a Hono response with the matching
`Content-Type`. The default is `application/json`, which canonical resource
factories (`list`, `detail`, `create`, `update`, `deleteRoute`) always serialize. JSON actions use the declared status. Map error statuses with
`errors`. Use `meta.permission` for `x-permission`, and `meta.operationId` and
`meta.summary` for operation metadata.
