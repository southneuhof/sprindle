# Sprindle catalog

Generated from the public package exports. Run `pnpm run catalog:generate` to update.

## `@southneuhof/sprindle`

[Source exports](src/index.ts)

### Functions and values

- `authenticated` `()` ([src/routes.ts#L317](src/routes.ts#L317))
- `compileManifest` `(manifest: FileRouteManifest)` ([src/manifest.ts#L85](src/manifest.ts#L85))
- `compileOpenApi` `(manifest: FileRouteManifest, info: OpenApiInfo)` ([src/openapi.ts#L69](src/openapi.ts#L69))
- `create` `(config: CreateConfig<TScope> = {})` ([src/routes.ts#L283](src/routes.ts#L283))
- `defineRoute` `(config: CustomConfig<TScope, TState, TO…)` ([src/routes.ts#L267](src/routes.ts#L267))
- `defineScope` `(config: ScopeConfig<TParent, TContext,…)` ([src/routes.ts#L168](src/routes.ts#L168))
- `deleteRoute` `(config: DeleteConfig<TScope> = {})` ([src/routes.ts#L289](src/routes.ts#L289))
- `detail` `(config: DetailConfig<TScope> = {})` ([src/routes.ts#L280](src/routes.ts#L280))
- `errorEnvelopeSchema` ([src/errors.ts#L3](src/errors.ts#L3))
- `forbidden` `(message?: string)` ([src/errors.ts#L47](src/errors.ts#L47))
- `forScope` `()` ([src/routes.ts#L313](src/routes.ts#L313))
- `HttpError` ([src/errors.ts#L17](src/errors.ts#L17))
- `isHttpError` `(value: unknown)` ([src/errors.ts#L33](src/errors.ts#L33))
- `isZodError` `(error: unknown)` ([src/errors.ts#L55](src/errors.ts#L55))
- `list` `(config: ListConfig<TScope, TSchema> = {})` ([src/routes.ts#L277](src/routes.ts#L277))
- `listMetaSchema` ([src/routes.ts#L241](src/routes.ts#L241))
- `listQuery` `(extra?: TExtra)` ([src/routes.ts#L89](src/routes.ts#L89))
- `notFound` `(message?: string)` ([src/errors.ts#L51](src/errors.ts#L51))
- `unauthorized` `(message?: string)` ([src/errors.ts#L43](src/errors.ts#L43))
- `update` `(config: UpdateConfig<TScope> = {})` ([src/routes.ts#L286](src/routes.ts#L286))
- `validationError` `(messageOrIssues: string | ErrorIssue[])` ([src/errors.ts#L37](src/errors.ts#L37))
- `zodErrorIssues` `(error: z.core.$ZodError)` ([src/errors.ts#L59](src/errors.ts#L59))

### Types

`BeforePatch`, `CreateState`, `DataWriteHook`, `DeleteState`, `DetailState`, `EntityRecord`,
`ErrorIssue`, `FileRouteDefinition`, `FileRouteManifest`, `FileRouteManifestEntry`, `HttpMethod`, `ListPolicy`,
`ListState`, `MergeScopes`, `OpenApiDocument`, `OpenApiInfo`, `ParsedListQuery`, `Pipeline`,
`RequestArgs`, `ResourceAdapter`, `ResourceOperations`, `RouteArgs`, `RouteParameters`, `ScopeConfig`,
`ScopeEnrich`, `ScopeReadConfig`, `ScopeView`, `UpdateState`, `ValidationIssue`, `WithParams`

## `@southneuhof/sprindle/entity`

[Source exports](src/entity.ts)

### Functions and values

- `defineEntity` `(name: string, config: { table: TTable; schemas: TSche…)` ([src/entity.ts#L15](src/entity.ts#L15))

### Types

`Entity`, `EntityCreateOutput`, `EntitySchemas`, `EntitySelect`, `EntityUpdateOutput`

## `@southneuhof/sprindle/pg`

[Source exports](src/pg.ts)

### Functions and values

- `pgAdapter` `(db: PgDb | (() => PgDb))` ([src/pg.ts#L14](src/pg.ts#L14))
- `pgResource` `(db: PgDb | (() => PgDb), entity: Entity, read: ScopeReadConfig = {})` ([src/pg.ts#L51](src/pg.ts#L51))

### Types

`PgDb`

## `@southneuhof/sprindle/hono`

[Source exports](src/hono.ts)

### Functions and values

- `compileManifest` `(manifest: FileRouteManifest)` ([src/manifest.ts#L85](src/manifest.ts#L85))
- `consoleLogger` ([src/hono.ts#L20](src/hono.ts#L20))
- `installSprindle` `(app: TApp, manifest: FileRouteManifest, options: SprindleInstallOptions = {})` ([src/hono.ts#L35](src/hono.ts#L35))
- `requestContext` `()` ([src/hono.ts#L305](src/hono.ts#L305))
- `sprindleNotFound` `(c: Context)` ([src/hono.ts#L321](src/hono.ts#L321))
- `sprindleOnError` `(error: Error, c: Context)` ([src/hono.ts#L314](src/hono.ts#L314))

### Types

`FileRouteManifest`, `FileRouteManifestEntry`, `Logger`, `SprindleInstallOptions`

## `@southneuhof/sprindle/tooling`

[Source exports](src/tooling.ts)

### Functions and values

- `generateRoutes` `({ root, routesDir, outDir = '.sprindle'…)` ([src/tooling.ts#L115](src/tooling.ts#L115))
- `watchRoutes` `(options: GenerateOptions & { onBuild?:…)` ([src/tooling.ts#L157](src/tooling.ts#L157))
- `writeOpenApiFile` `(filePath: string, document: OpenApiDocument)` ([src/tooling.ts#L77](src/tooling.ts#L77))
