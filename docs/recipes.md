# PostgreSQL resources

1. Define and export a Drizzle table and call
   `defineEntity(name, { table, schemas: { create, update, select } })` from
   `@southneuhof/sprindle/entity`. Give each operation the Zod schema it needs.
2. In `+scope.ts`, export
   `forScope<ParentScope>().defineScope({ entity, read: { searchColumns } })`.
   Import `forScope` from `@southneuhof/sprindle`.
3. In collection `+server.ts`, get `list` and `create` from
   `forScope<Scope>()` and export `GET = list()` and `POST = create()`.
   In `[id]/+server.ts`, export `GET = detail()`, `PATCH = update()`, and
   `DELETE = deleteRoute()` from the same scoped factory. Import generated
   `ParentScope` and `Scope` from the local `./$types`.
4. Call `installSprindle(app, manifest, { adapter: pgAdapter(db) })`.
   Import `pgAdapter` and `pgResource` from `@southneuhof/sprindle/pg`.
   Use `pgResource(db, entity)` for local entity operations.

Scope `read.filters` (with `pgFilter` helpers) and `read.sort` declare
OpenAPI-documented filters and allowlisted sort columns, including joined
columns. Use `compilePgList` and `paginatePg` from `@southneuhof/sprindle/pg`
with `readQuery(read)` to share filtering, sorting, and repeatable-read
pagination across joined list and export routes. Scope `read.orderBy` maps
query to order. The adapter appends the primary key to break ties. Use
`read.keyWhere` for composite keys. Use a connection with transactions for one
repeatable-read page and total. On writes, `state.values` from `dataWrite` or
`before` override client fields.
