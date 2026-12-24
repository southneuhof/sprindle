# Sprindle catalog

Generated from the public package exports. Run `pnpm run catalog:generate` to update.

## `@southneuhof/sprindle`

[Source exports](src/index.ts)

### Functions and values

- `authenticated` `()` ([src/routes.ts#L355](src/routes.ts#L355))
- `compileManifest` `(manifest: FileRouteManifest)` ([src/manifest.ts#L86](src/manifest.ts#L86))
- `compileOpenApi` `(manifest: FileRouteManifest, info: OpenApiInfo)` ([src/openapi.ts#L69](src/openapi.ts#L69))
- `conflict` `(message?: string)` ([src/errors.ts#L55](src/errors.ts#L55))
- `create` `(config: CreateConfig<TScope, TInput> =…)` ([src/routes.ts#L321](src/routes.ts#L321))
- `defineRoute` `(config: CustomConfig<TScope, TState, TO…)` ([src/routes.ts#L305](src/routes.ts#L305))
- `defineScope` `(config: ScopeConfig<TParent, TContext,…)` ([src/routes.ts#L199](src/routes.ts#L199))
- `deleteRoute` `(config: DeleteConfig<TScope> = {})` ([src/routes.ts#L327](src/routes.ts#L327))
- `detail` `(config: DetailConfig<TScope> = {})` ([src/routes.ts#L318](src/routes.ts#L318))
- `errorEnvelopeSchema` ([src/errors.ts#L3](src/errors.ts#L3))
- `forbidden` `(message?: string)` ([src/errors.ts#L47](src/errors.ts#L47))
- `forScope` `()` ([src/routes.ts#L351](src/routes.ts#L351))
- `HttpError` ([src/errors.ts#L17](src/errors.ts#L17))
- `isHttpError` `(value: unknown)` ([src/errors.ts#L33](src/errors.ts#L33))
- `isZodError` `(error: unknown)` ([src/errors.ts#L59](src/errors.ts#L59))
- `list` `(config: ListConfig<TScope, TSchema> = {})` ([src/routes.ts#L315](src/routes.ts#L315))
- `listMetaSchema` ([src/routes.ts#L271](src/routes.ts#L271))
- `listQuery` `(extra?: TExtra)` ([src/routes.ts#L115](src/routes.ts#L115))
- `notFound` `(message?: string)` ([src/errors.ts#L51](src/errors.ts#L51))
- `readQuery` `(read: Pick<ScopeReadConfig, 'filters' |…)` ([src/routes.ts#L435](src/routes.ts#L435))
- `unauthorized` `(message?: string)` ([src/errors.ts#L43](src/errors.ts#L43))
- `update` `(config: UpdateConfig<TScope, TInput> =…)` ([src/routes.ts#L324](src/routes.ts#L324))
- `validationError` `(messageOrIssues: string | ErrorIssue[])` ([src/errors.ts#L37](src/errors.ts#L37))
- `zodErrorIssues` `(error: z.core.$ZodError)` ([src/errors.ts#L63](src/errors.ts#L63))

### Types

`AroundHook`, `BeforePatch`, `CreateState`, `DataWriteHook`, `DeleteState`, `DetailState`,
`EntityRecord`, `ErrorIssue`, `FileRouteDefinition`, `FileRouteManifest`, `FileRouteManifestEntry`, `FilterField`,
`HttpMethod`, `ListPolicy`, `ListState`, `MergeScopes`, `OpenApiDocument`, `OpenApiInfo`,
`ParsedListQuery`, `Pipeline`, `RequestArgs`, `ResourceAdapter`, `ResourceOperations`, `RouteArgs`,
`RouteInfo`, `RouteKind`, `RouteMeta`, `RouteParameters`, `ScopeConfig`, `ScopeEnrich`,
`ScopeReadConfig`, `ScopeView`, `UpdateState`, `ValidationIssue`, `WithParams`

## `@southneuhof/sprindle/entity`

[Source exports](src/entity.ts)

### Functions and values

- `defineEntity` `(name: string, config: { table: TTable; schemas: TSche…)` ([src/entity.ts#L15](src/entity.ts#L15))

### Types

`Entity`, `EntityCreateOutput`, `EntitySchemas`, `EntitySelect`, `EntityUpdateOutput`

## `@southneuhof/sprindle/pg`

[Source exports](src/pg.ts)

### Functions and values

- `compilePgList` `(input: { query: TQuery; where?: readonl…, options: ScopeReadConfig<TTable, TQuery…)` ([src/pg.ts#L148](src/pg.ts#L148))
- `paginatePg` `(db: PgDb | (() => PgDb), run: (connection: PgCommands) => Promis…)` ([src/pg.ts#L194](src/pg.ts#L194))
- `pgAdapter` `(db: PgDb | (() => PgDb))` ([src/pg.ts#L21](src/pg.ts#L21))
- `pgFilter` ([src/pg.ts#L118](src/pg.ts#L118))
- `pgResource` `(db: PgDb | (() => PgDb), entity: Entity, read: ScopeReadConfig = {})` ([src/pg.ts#L202](src/pg.ts#L202))

### Types

`CompiledPgList`, `PgCommands`, `PgDb`

## `@southneuhof/sprindle/hono`

[Source exports](src/hono.ts)

### Functions and values

- `compileManifest` `(manifest: FileRouteManifest)` ([src/manifest.ts#L86](src/manifest.ts#L86))
- `consoleLogger` ([src/hono.ts#L20](src/hono.ts#L20))
- `installSprindle` `(app: TApp, manifest: FileRouteManifest, options: SprindleInstallOptions = {})` ([src/hono.ts#L35](src/hono.ts#L35))
- `requestContext` `()` ([src/hono.ts#L352](src/hono.ts#L352))
- `sprindleNotFound` `(c: Context)` ([src/hono.ts#L368](src/hono.ts#L368))
- `sprindleOnError` `(error: Error, c: Context)` ([src/hono.ts#L361](src/hono.ts#L361))

### Types

`FileRouteManifest`, `FileRouteManifestEntry`, `Logger`, `SprindleInstallOptions`

## `@southneuhof/sprindle/tooling`

[Source exports](src/tooling.ts)

### Functions and values

- `generateRoutes` `({ root, routesDir, outDir = '.sprindle'…)` ([src/tooling.ts#L115](src/tooling.ts#L115))
- `watchRoutes` `(options: GenerateOptions & { onBuild?:…)` ([src/tooling.ts#L157](src/tooling.ts#L157))
- `writeOpenApiFile` `(filePath: string, document: OpenApiDocument)` ([src/tooling.ts#L77](src/tooling.ts#L77))
