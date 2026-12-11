# Sprindle and API framework catalog

Generated from source by `node scripts/generate-framework-catalog.mjs`. Do not edit by hand.

## Route and scope constructors (`@southneuhof/sprindle`)

See [routes.ts](src/routes.ts) for the constructor types.

| Constructor | Options |
|---|---|
| `defineScope` | `before`, `authorize`, `validate`, `after`, `error`, `context`, `identity`, `entity`, `read`, `source`, `enrich` |
| `defineRoute` | `before`, `authorize`, `validate`, `after`, `error`, `response`, `errors`, `meta`, `input`, `query`, `params`, `form`, `middleware`, `state`, `action` |
| `list` | `before`, `authorize`, `validate`, `after`, `error`, `response`, `errors`, `meta`, `run`, `enrich`, `query` |
| `detail` | `before`, `authorize`, `validate`, `after`, `error`, `response`, `errors`, `meta`, `run`, `enrich`, `param` |
| `create` | `before`, `authorize`, `validate`, `after`, `error`, `response`, `errors`, `meta`, `run`, `enrich` |
| `update` | `before`, `authorize`, `validate`, `after`, `error`, `response`, `errors`, `meta`, `run`, `enrich`, `param` |
| `deleteRoute` | `before`, `authorize`, `validate`, `after`, `error`, `response`, `errors`, `meta`, `param`, `run` |

- Use `forScope<Scope>()` with the generated `./$types`. Use `authenticated()` in an authorization hook.
- Use `listQuery(extra?)` to declare list filters. The list query policy accepts `defaultSort`, `defaultOrder`, `enumFilters`.
- The `read` option on a scope accepts `searchColumns`, `defaultSort`, `keyWhere`, `listWhere`, `orderBy`, `tieBreak`, `query`.

## Entities, PostgreSQL, Hono, OpenAPI, errors, and route generation

| Import | API | Source |
|---|---|---|
| `@southneuhof/sprindle/entity` | `defineEntity<TTable, TSchemas>(name: string, config: { table: TTable; schemas: TSchemas })`, `isEntity(value: unknown)` | [entity.ts](src/entity.ts) |
| `@southneuhof/sprindle/pg` | `pgAdapter(db: PgDb \| (() => PgDb))`, `pgResource(db: PgDb \| (() => PgDb), entity: Entity, read?: ScopeReadConfig)` | [pg.ts](src/pg.ts) |
| `@southneuhof/sprindle/hono` | `installSprindle<TApp>(app: TApp, manifest: FileRouteManifest, options?: SprindleInstallOptions)`, `requestContext()`, `sprindleOnError(error: Error, c: Context)`, `sprindleNotFound(c: Context)` | [hono.ts](src/hono.ts) |
| `@southneuhof/sprindle` | `compileOpenApi(manifest: FileRouteManifest, info: OpenApiInfo)` | [openapi.ts](src/openapi.ts) |
| `@southneuhof/sprindle` | `new HttpError(status: number, code: string, { message, issues, details }?: HttpErrorOptions)`, `validationError(messageOrIssues: string \| ErrorIssue[])`, `unauthorized(message?: string)`, `forbidden(message?: string)`, `notFound(message?: string)` | [errors.ts](src/errors.ts) |
| `@southneuhof/sprindle/tooling` | `generateRoutes({ root, routesDir, outDir = '.sprindle' }: GenerateOptions)`, `watchRoutes(options: WatchOptions)` | [tooling.ts](src/tooling.ts) |

## App API shared helpers (`apps/api/src/`)

| Module | Exports |
|---|---|
| `apps/api/src/identity.ts` | `orgIdentity(args)`, `requireOrgIdentity(args)`, `requirePathParam(args, name)`, `requirePermission(code)` |
| `apps/api/src/schema.ts` | `optionalText`, `uploadKeyPattern`, `uploadKey`, `storedAssetSchema`, `storedAssetInput`, `selectionValues`, `selectionQuery` |
| `apps/api/src/storage/assets.ts` | `assetRequestContext()`, `runWithAssetRequestUrl(url, callback)`, `storedAsset(key, metadata?)`, `projectImage(record)` |
| `apps/api/src/storage/uploads.ts` | `readMultipart(c, options)`, `withUploadedObjects(files, options)`, `streamStoredObject(key, options)` |
| `apps/api/src/soft-delete.ts` | `softDeleteValues(columns, userId, reason?)`, `softDeleteRoute(options)` |
| `apps/api/src/unique-violation.ts` | `isUniqueViolation(error)`, `onError(error, c)` |
| `apps/api/src/audit.ts` | `auditStamp()` |
