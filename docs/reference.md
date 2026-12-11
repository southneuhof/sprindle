# Sprindle reference

## File routes

Export each HTTP method from `+server.ts`. A directory such as `items/[id]` produces `/items/:id`. A directory in parentheses groups routes and adds no URL segment. At the same path position, a static segment takes priority over a parameter.

Use `defineRoute({ input, query, action })` for a custom route. Sprindle parses the JSON body with `input` and the query string with `query` when you supply these Zod schemas. Return a Hono response or a JSON value from `action`.

| Resource constructor | HTTP method | Success response |
|---|---|---|
| `list()` | GET | 200 with `{ data, page, limit, total }` |
| `detail()` | GET | 200 with `{ data }` |
| `create()` | POST | 201 with `{ data }` |
| `update()` | PATCH | 200 with `{ data }` |
| `deleteRoute()` | DELETE | 200 with `{ ok: true }` |

Detail, update, and delete use the `:id` path parameter by default. Set `param` to use a different parameter. Set `run` to supply a custom resource operation.

## Scopes and entities

Export `defineScope({ ... })` as the default export from `+scope.ts`. Routes inherit the scopes of their ancestors and of their own directory. A scope can set or replace context fields, set an identity resolver, and supply an entity.

Use `forScope<ParentScope>()` in `+scope.ts` and `forScope<Scope>()` in `+server.ts`. Import both types from the generated `./$types` module.

Import `defineEntity` from `@southneuhof/sprindle/entity`. Call `defineEntity(name, { table, schemas })` with Zod schemas for `create`, `update`, and `select`. Provide resource operations with an installation adapter, a scope's `source`, or the route's `run` callback. Set `enrich: { schema, run }` on a scope to map each stored record to a public record and validate it with `schema`. Use the route's `enrich` callback for more changes to the public record or list.

## Request order

1. Sprindle runs the installation authorization hook. It resolves context for each scope before that scope's authorization hook. It then runs the route's authorization hook. The identity function resolves on first use and caches its result per request. Use `authenticated()` as an authorization hook to require an identity.
2. Sprindle parses input and query values and creates the operation state. For resource create and update, it puts the installation's `dataWrite` result in `state.values`.
3. Sprindle runs `before` hooks and then `validate` hooks. Within each phase, it runs the installation hook, scope hooks from parent to child, then the route hook. For resource operations, each `before` hook can add a `where` predicate or set fields in `values` when the operation has those fields.
4. Sprindle runs the action or resource operation, applies resource enrichment, and runs `after` hooks in reverse order.
5. On error, Sprindle runs the `error` hooks for the layers it entered in reverse order. A hook can return a response. Sprindle converts an `HttpError` to a JSON error response and sends other errors to Hono.

## List queries

The standard query accepts `page`, `limit`, `search`, `sort`, and `order`. The default page is 1. The default limit is 10 and the maximum is 200. The default order is ascending. Sprindle removes empty query values before it parses the query.

Use `listQuery({ status: z.enum(['open', 'closed']).optional() })` to declare a filter. The list query policy accepts `defaultSort`, `defaultOrder`, and `enumFilters`. The PostgreSQL adapter accepts filters named after table fields. Use the scope's `read.query` and `read.listWhere` for filters that need a custom predicate.
