# Sprindle reference

## File routes

Export each HTTP method from `+server.ts`. A directory such as `items/[id]` produces `/items/:id`. A directory in parentheses groups routes and adds no URL segment. At the same path position, a static segment takes priority over a parameter.

Use `defineRoute({ input, query, params, action })` for a custom route. Sprindle uses the supplied Zod schemas to parse the JSON body, query string, and path parameters. Return a Hono response or a JSON value from `action`.

| Resource constructor | HTTP method | Success response |
|---|---|---|
| `list()` | GET | 200 with `{ data, meta: { page, pageSize, total } }` |
| `detail()` | GET | 200 with `{ data }` |
| `create()` | POST | 201 with `{ data }` |
| `update()` | PATCH | 200 with `{ data }` |
| `deleteRoute()` | DELETE | 200 with `{ ok: true }` |

Detail, update, and delete use the `:id` path parameter by default. Set `param` to use a different parameter. Set `run` to supply a custom resource operation.

## Scopes and entities

Export `defineScope({ ... })` as the default export from `+scope.ts`. Routes inherit the scopes of their ancestors and of their own directory. A scope can set or replace context fields, set an identity resolver, and supply an entity.

Use `forScope<ParentScope>()` in `+scope.ts` and `forScope<Scope>()` in `+server.ts`. Import both types from the generated `./$types` module.

Import `defineEntity` from `@southneuhof/sprindle/entity`. Call `defineEntity(name, { table, schemas })` with a Zod schema for `select`. Supply a `create` or `update` schema when the entity has that write route. Provide resource operations with an installation adapter, a scope's `source`, or the route's `run` callback. Set `enrich: { schema, run }` on a scope to map each stored record to a public record. Use the route's `enrich` callback for more changes to the record or list. Sprindle parses each final record with the public schema from the scope or with the entity's `select` schema. A record that fails parsing gives HTTP 500.

## Request order

1. Sprindle runs the installation authorization hook. It resolves context for each scope before that scope's authorization hook. It then runs the route's authorization hook. The identity function resolves on first use and caches its result per request. Use `authenticated()` as an authorization hook to require an identity.
2. Sprindle parses input and query values and creates the operation state. For resource create and update, it puts the installation's `dataWrite` result in `state.values`.
3. Sprindle runs `before` hooks and then `validate` hooks. Within each phase, it runs the installation hook, scope hooks from parent to child, then the route hook. For resource operations, each `before` hook can add a `where` predicate or set fields in `values` when the operation has those fields.
4. Sprindle runs the action or resource operation, applies resource enrichment, and runs `after` hooks in reverse order.
5. On error, Sprindle runs the `error` hooks for the layers it entered in reverse order. A hook can return a response. Sprindle converts an `HttpError` to a JSON error response and sends other errors to Hono.

## List queries

The standard query accepts `page`, `pageSize`, `search`, `sort`, and `order`. The default page is 1. The default page size is 10 and the maximum is 200. The default order is ascending. A list operation can also return `context` for the response.

Use `listQuery({ status: z.enum(['open', 'closed']).optional() })` to declare a filter. The list query policy accepts `defaultSort`, `defaultOrder`, and `enumFilters`. The PostgreSQL adapter accepts filters named after table fields. Use the scope's `read.query` and `read.listWhere` for filters that need a custom predicate.

Route filters and list policies extend validation from the scope's `read.query`.

## Errors and OpenAPI

Use `new HttpError(status, code, { message, issues, details })` for HTTP errors. Sprindle sends the code as `error` in the JSON response. The optional `issues` array contains `{ path, message, code? }` objects. A path preserves field names and numeric array indexes.

Use `compileOpenApi(manifest, info)` to compile OpenAPI 3.1. Declare a custom success schema with `response: schema` or `response: { status, schema }`. For a JSON value returned by an action, Sprindle sends the declared status. Use `errors` to map status codes to schemas. Set `meta.permission` to publish `x-permission`, and use `meta.operationId` and `meta.summary` to describe the operation.
