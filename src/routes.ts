import type { SQL, SQLWrapper } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Entity, EntityCreateInput, EntityCreateOutput, EntitySchemas, EntitySelect, EntityUpdateInput, EntityUpdateOutput } from './entity.js'
import { HttpError, unauthorized, validationError, type ErrorIssue } from './errors.js'

const SCOPE = Symbol.for('southneuhof.sprindle.scope')
const ROUTE = Symbol.for('southneuhof.sprindle.route')
declare const scopeView: unique symbol

export type RouteParameters = Record<string, string>

export interface ScopeView<
  TContext extends object = {},
  TEntity = unknown,
  TPublicEntity = TEntity,
  TIdentity = unknown,
  TParams extends RouteParameters = RouteParameters,
> {
  context: TContext
  entity: TEntity
  publicEntity: TPublicEntity
  identity: TIdentity
  params: TParams
}

interface ScopeDefinition<TScope extends ScopeView> {
  readonly [SCOPE]: true
  readonly [scopeView]?: TScope
}

type ScopeType = ScopeView | ScopeDefinition<ScopeView>
type View<T extends ScopeType> = T extends ScopeView ? T : T extends ScopeDefinition<infer TView> ? TView : never
type Override<TParent, TChild> = [TChild] extends [never] ? TParent : TChild
type MergeContext<TParent, TChild> = Omit<TParent, keyof TChild> & TChild

export type WithParams<TScope extends ScopeType, TParams extends RouteParameters> =
  Omit<View<TScope>, 'params'> & { params: TParams }

export type MergeScopes<TParent extends ScopeType, TChild extends ScopeType> = ScopeView<
  MergeContext<View<TParent>['context'], View<TChild>['context']>,
  Override<View<TParent>['entity'], View<TChild>['entity']>,
  Override<View<TParent>['publicEntity'], View<TChild>['publicEntity']>,
  Override<View<TParent>['identity'], View<TChild>['identity']>,
  View<TParent>['params'] & View<TChild>['params']
>

export type RequestArgs<TScope extends ScopeView = ScopeView> = {
  c: Context
  params: TScope['params']
  context: TScope['context']
  identity: () => Promise<TScope['identity']>
}

export type RouteArgs<TScope extends ScopeView = ScopeView, TState extends object = {}> =
  RequestArgs<TScope> & { state: TState }

export type ValidationIssue = string | ErrorIssue

export type BeforePatch<TState> = (
  Required<TState> extends { where: unknown[] }
    ? Omit<Partial<TState>, 'where'> & { where?: unknown }
    : Partial<TState>
) | void

type Awaitable<T> = T | Promise<T>
type Hooks<T> = T | readonly T[]
type Issues = ValidationIssue | readonly ValidationIssue[]

export interface Pipeline<
  TScope extends ScopeView = ScopeView,
  TState extends object = {},
  TParsed extends object = {},
> {
  before?: Hooks<(args: RouteArgs<TScope, TState> & TParsed) => Awaitable<BeforePatch<TState>>>
  authorize?: Hooks<(args: RequestArgs<TScope>) => Awaitable<Response | Issues | void>>
  validate?: Hooks<(args: RouteArgs<TScope, TState> & TParsed) => Awaitable<Issues | void>>
  after?: Hooks<(args: RouteArgs<TScope, TState> & TParsed & { response: Response }) => Awaitable<Response | void>>
  error?: Hooks<(args: RequestArgs<TScope> & Partial<TParsed> & { state?: TState; error: unknown }) => Awaitable<Response | void>>
}

export const baseListQueryShape = {
  page: z.coerce.number<string | number>().int().min(1).default(1),
  pageSize: z.coerce.number<string | number>().int().min(1).max(200).default(10),
  search: z.string().optional(),
  sort: z.string().optional(),
  order: z.enum(['asc', 'desc']).default('asc'),
}

export function listQuery<TExtra extends z.ZodRawShape = {}>(extra?: TExtra) {
  return z.object(extra).extend(baseListQueryShape).catchall(z.string())
}

export const listQuerySchema = listQuery()
export type ParsedListQuery = z.output<z.ZodObject<typeof baseListQueryShape>> & Record<string, unknown>

export type ListState<TQuery = ParsedListQuery> = { query: TQuery; where: unknown[] }
export type DetailState = { id: string; where: unknown[] }
export type CreateState<TInput> = { input: TInput; values: Record<string, unknown> }
export type UpdateState<TInput> = DetailState & CreateState<TInput>
export type DeleteState = DetailState

type ReadColumn<TTable> = TTable extends { _: { columns: infer TColumns } }
  ? TColumns[keyof TColumns] & SQLWrapper
  : SQLWrapper

export interface ScopeReadConfig<TTable = unknown, TQuery = ParsedListQuery> {
  searchColumns?: readonly ReadColumn<TTable>[]
  defaultSort?: { column: ReadColumn<TTable>; order?: 'asc' | 'desc' }
  keyWhere?: (id: string) => SQL
  listWhere?: (query: TQuery) => SQL | undefined
  orderBy?: (query: TQuery) => SQLWrapper | readonly SQLWrapper[] | undefined
  tieBreak?: readonly ReadColumn<TTable>[]
  query?: z.ZodType<TQuery>
}

type ListResult<TRecord = unknown> = { data: TRecord[]; total: number; context?: Record<string, unknown> }
type ResourceTarget = { id: string; where: readonly unknown[] }
type ResourceWrite = CreateState<Record<string, unknown>>

export interface ResourceOperations {
  list(args: { query: Record<string, unknown>; where: readonly unknown[] }): Promise<ListResult>
  detail(args: ResourceTarget): Promise<unknown | null>
  create(args: ResourceWrite): Promise<unknown>
  update(args: ResourceTarget & ResourceWrite): Promise<unknown | null>
  delete(args: ResourceTarget): Promise<boolean>
}

export type ResourceAdapter = (entity: Entity, read?: ScopeReadConfig) => ResourceOperations
type SelectInput<T> = T extends Entity ? z.input<T['schemas']['select']> : Record<string, unknown>
export type EntityRecord<TScope extends ScopeView> = SelectInput<TScope['entity']>
type PublicRecordInput<TScope extends ScopeView> = SelectInput<TScope['publicEntity']>
type PublicRecord<TScope extends ScopeView> = EntitySelect<TScope['publicEntity']>

export interface ScopeEnrich<TScope extends ScopeView, TSchema extends z.ZodType> {
  schema: TSchema
  run: (record: EntityRecord<TScope>, args: RequestArgs<TScope>) => Awaitable<z.input<TSchema>>
}

type ScopeState = Partial<UpdateState<unknown> & ListState>
type ScopeLayer<TParent extends ScopeView, TContext extends object, TEntity, TIdentity> =
  ScopeView<
    MergeContext<TParent['context'], TContext>,
    Override<TParent['entity'], TEntity>,
    TParent['publicEntity'],
    Override<TParent['identity'], TIdentity>,
    TParent['params']
  >

export interface ScopeConfig<
  TParent extends ScopeView = ScopeView,
  TContext extends object = {},
  TEntity extends Entity = never,
  TSchema extends z.ZodType = never,
  TIdentity = never,
  TQuery extends ParsedListQuery = ParsedListQuery,
> extends Pipeline<ScopeLayer<TParent, NoInfer<TContext>, NoInfer<TEntity>, NoInfer<TIdentity>>, ScopeState> {
  context?: (args: RequestArgs<ScopeLayer<TParent, {}, never, NoInfer<TIdentity>>>) => Awaitable<TContext>
  identity?: (args: RequestArgs<TParent>) => Awaitable<TIdentity>
  entity?: TEntity
  read?: ScopeReadConfig<Override<TParent['entity'], NoInfer<TEntity>> extends Entity<infer TTable> ? TTable : unknown, TQuery>
  source?: ResourceOperations
  enrich?: ScopeEnrich<ScopeLayer<TParent, NoInfer<TContext>, NoInfer<TEntity>, NoInfer<TIdentity>>, TSchema>
}

type EnrichedEntity<TEntity, TSchema extends z.ZodType> = Entity<
  TEntity extends Entity<infer TTable> ? TTable : unknown,
  Omit<TEntity extends Entity ? TEntity['schemas'] : EntitySchemas, 'select'> & { select: TSchema }
>

export function defineScope<
  TParent extends ScopeView = ScopeView,
  TContext extends object = {},
  TEntity extends Entity = never,
  TSchema extends z.ZodType = never,
  TIdentity = never,
  TQuery extends ParsedListQuery = ParsedListQuery,
>(
  config: ScopeConfig<TParent, TContext, TEntity, TSchema, TIdentity, TQuery>,
): ScopeDefinition<ScopeView<
  TContext,
  TEntity,
  [TSchema] extends [never] ? TEntity : EnrichedEntity<Override<TParent['entity'], TEntity>, TSchema>,
  TIdentity
>> {
  const scope = { [SCOPE]: true as const, config }
  return scope
}

export type DataWriteHook = (args: {
  c: Context
  entity: Entity
  context: Record<string, unknown>
  identity: () => Promise<unknown>
  operation: 'create' | 'update'
}) => Awaitable<Record<string, unknown> | void>

export const httpMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const
export type HttpMethod = typeof httpMethods[number]
type RouteKind = 'route' | 'list' | 'detail' | 'create' | 'update' | 'delete'

export interface FileRouteDefinition<TInput, TOutput, TKind extends RouteKind = 'route'> {
  readonly [ROUTE]: true
  readonly kind: TKind
  readonly input?: TInput
  readonly output?: TOutput
}

type Schema = z.ZodType | undefined
type Parsed<TInput extends Schema, TQuery extends Schema> =
  (TInput extends z.ZodType ? { input: z.output<TInput> } : {}) &
  (TQuery extends z.ZodType ? { query: z.output<TQuery> } : {})
type CustomInput<TInput extends Schema, TQuery extends Schema> = TInput extends z.ZodType
  ? { json: z.input<TInput> } & (TQuery extends z.ZodType ? { query: z.input<TQuery> } : {})
  : TQuery extends z.ZodType ? { query: z.input<TQuery> } : unknown

interface ResponseDefinition {
  status?: number
  contentType?: string
  schema: z.ZodType
  headers?: Record<string, z.ZodType>
}

interface RouteMetadata {
  response?: z.ZodType | ResponseDefinition
  errors?: Record<number, z.ZodType>
  meta?: { permission?: string; operationId?: string; summary?: string }
}

type CustomConfig<TScope extends ScopeView, TState extends object, TOutput, TInput extends Schema, TQuery extends Schema> =
  Pipeline<TScope, NoInfer<TState>, Parsed<NoInfer<TInput>, NoInfer<TQuery>>> & RouteMetadata & {
    input?: TInput
    query?: TQuery
    params?: z.ZodType<TScope['params']>
    form?: z.ZodType
    middleware?: readonly MiddlewareHandler[]
    state?: (args: RequestArgs<TScope> & Parsed<NoInfer<TInput>, NoInfer<TQuery>>) => Awaitable<TState>
    action: (args: RouteArgs<TScope, NoInfer<TState>> & Parsed<NoInfer<TInput>, NoInfer<TQuery>>) => Awaitable<TOutput>
  }

export function defineRoute<
  TScope extends ScopeView = ScopeView,
  TState extends object = {},
  TOutput = unknown,
  TInput extends Schema = undefined,
  TQuery extends Schema = undefined,
>(
  config: CustomConfig<TScope, TState, TOutput, TInput, TQuery>,
): FileRouteDefinition<CustomInput<TInput, TQuery>, Awaited<TOutput>> {
  return makeRoute('route', config)
}

export interface ListPolicy {
  defaultSort?: string
  defaultOrder?: 'asc' | 'desc'
  enumFilters?: Record<string, readonly string[]>
}

type ListSchema = z.ZodType<ParsedListQuery>
type ListQuery<TSchema> = TSchema extends ListSchema ? z.output<TSchema> : ParsedListQuery
type ListInput<TSchema> = TSchema extends ListSchema ? { query: z.input<TSchema> } : unknown
export const listMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(200),
  total: z.number().int().nonnegative(),
})

type ListResponse<T> = { data: T[]; meta: z.output<typeof listMetaSchema>; context?: Record<string, unknown> }
type DataResponse<T> = { data: T }

type ResourceConfig<TScope extends ScopeView, TState extends object, TRun, TPublic> =
  Pipeline<TScope, TState> & RouteMetadata & {
    run?: (args: RouteArgs<TScope, TState>) => Awaitable<TRun>
    enrich?: (record: TPublic, args: RouteArgs<TScope, TState>) => Awaitable<TPublic | void>
  }

type ListConfig<TScope extends ScopeView, TSchema extends ListSchema | undefined> =
  ResourceConfig<TScope, ListState<ListQuery<NoInfer<TSchema>>>, ListResult<EntityRecord<TScope>>, PublicRecordInput<TScope>[]> &
  { query?: TSchema | ListPolicy }
type HasParam<TScope extends ScopeView> = { param?: keyof TScope['params'] & string }
type DetailConfig<TScope extends ScopeView> =
  ResourceConfig<TScope, DetailState, EntityRecord<TScope> | null | undefined, PublicRecordInput<TScope>> & HasParam<TScope>
type CreateConfig<TScope extends ScopeView> =
  ResourceConfig<TScope, CreateState<EntityCreateOutput<TScope['entity']>>, EntityRecord<TScope>, PublicRecordInput<TScope>>
type UpdateConfig<TScope extends ScopeView> =
  ResourceConfig<TScope, UpdateState<EntityUpdateOutput<TScope['entity']>>, EntityRecord<TScope> | null | undefined, PublicRecordInput<TScope>> & HasParam<TScope>
type DeleteConfig<TScope extends ScopeView> = Pipeline<TScope, DeleteState> & RouteMetadata & HasParam<TScope> &
  { run?: (args: RouteArgs<TScope, DeleteState>) => Awaitable<boolean | void> }

function makeRoute<TKind extends RouteKind>(kind: TKind, config: object): FileRouteDefinition<never, never, TKind> {
  const route = { [ROUTE]: true as const, kind, config }
  return route
}

export function list<TScope extends ScopeView = ScopeView, TSchema extends ListSchema | undefined = undefined>(
  config: ListConfig<TScope, TSchema> = {},
): FileRouteDefinition<ListInput<TSchema>, ListResponse<PublicRecord<TScope>>, 'list'> {
  return makeRoute('list', config)
}

export function detail<TScope extends ScopeView = ScopeView>(
  config: DetailConfig<TScope> = {},
): FileRouteDefinition<unknown, DataResponse<PublicRecord<TScope>>, 'detail'> {
  return makeRoute('detail', config)
}

export function create<TScope extends ScopeView = ScopeView>(
  config: CreateConfig<TScope> = {},
): FileRouteDefinition<EntityCreateInput<TScope['entity']>, DataResponse<PublicRecord<TScope>>, 'create'> {
  return makeRoute('create', config)
}

export function update<TScope extends ScopeView = ScopeView>(
  config: UpdateConfig<TScope> = {},
): FileRouteDefinition<EntityUpdateInput<TScope['entity']>, DataResponse<PublicRecord<TScope>>, 'update'> {
  return makeRoute('update', config)
}

export function deleteRoute<TScope extends ScopeView = ScopeView>(
  config: DeleteConfig<TScope> = {},
): FileRouteDefinition<unknown, { ok: true }, 'delete'> {
  return makeRoute('delete', config)
}

interface ScopedConstructors<TScope extends ScopeView> {
  defineRoute: <TState extends object = {}, TOutput = unknown, TInput extends Schema = undefined, TQuery extends Schema = undefined>(
    config: CustomConfig<TScope, TState, TOutput, TInput, TQuery>,
  ) => FileRouteDefinition<CustomInput<TInput, TQuery>, Awaited<TOutput>>
  defineScope: <
    TContext extends object = {},
    TEntity extends Entity = never,
    TSchema extends z.ZodType = never,
    TIdentity = never,
    TQuery extends ParsedListQuery = ParsedListQuery,
  >(
    config: ScopeConfig<TScope, TContext, TEntity, TSchema, TIdentity, TQuery>,
  ) => ReturnType<typeof defineScope<TScope, TContext, TEntity, TSchema, TIdentity, TQuery>>
  list: <TSchema extends ListSchema | undefined = undefined>(
    config?: ListConfig<TScope, TSchema>,
  ) => FileRouteDefinition<ListInput<TSchema>, ListResponse<PublicRecord<TScope>>, 'list'>
  detail: typeof detail<TScope>
  create: typeof create<TScope>
  update: typeof update<TScope>
  deleteRoute: typeof deleteRoute<TScope>
}

export function forScope<TScope extends ScopeView>(): ScopedConstructors<TScope> {
  return { defineRoute, defineScope, list, detail, create, update, deleteRoute }
}

export function authenticated() {
  return async ({ identity }: Pick<RequestArgs, 'identity'>) => {
    if (!await identity()) throw unauthorized()
  }
}

type FoldScopes<TScopes> = TScopes extends readonly [infer TFirst extends ScopeType, ...infer TRest]
  ? MergeScopes<View<TFirst>, FoldScopes<TRest>>
  : ScopeView<{}, never, never, never>

type ResourceDefinition<TScope extends ScopeView, TInput, TKind extends RouteKind> = FileRouteDefinition<
  TKind extends 'create' ? EntityCreateInput<TScope['entity']> :
  TKind extends 'update' ? EntityUpdateInput<TScope['entity']> : TInput,
  TKind extends 'list' ? ListResponse<PublicRecord<TScope>> :
  TKind extends 'delete' ? { ok: true } : DataResponse<PublicRecord<TScope>>,
  TKind
>

type ContractEntry<TEntry> = TEntry extends { httpPath: infer TPath extends string; scopes: infer TScopes; handlers: infer THandlers }
  ? {
    [TMethod in keyof THandlers & HttpMethod]: THandlers[TMethod] extends FileRouteDefinition<infer TInput, unknown, infer TKind>
      ? {
        path: TPath
        method: Lowercase<TMethod>
        definition: TKind extends 'route' ? THandlers[TMethod] : ResourceDefinition<FoldScopes<TScopes>, TInput, TKind>
      }
      : never
  }[keyof THandlers & HttpMethod]
  : never

export type InferRouteContract<TManifest extends readonly unknown[]> = ContractEntry<TManifest[number]>

export type RuntimeScope = ScopeView<Record<string, unknown>>
type RuntimeParsed = { input?: unknown; query?: unknown }
export type RuntimePipeline = Pipeline<RuntimeScope, object, RuntimeParsed>
export type RuntimeArgs = RouteArgs<RuntimeScope, object> & RuntimeParsed

export type RuntimeScopeConfig = RuntimePipeline & {
  context?: (args: RequestArgs<RuntimeScope>) => Awaitable<object>
  identity?: (args: RequestArgs<RuntimeScope>) => Awaitable<unknown>
  entity?: Entity
  read?: ScopeReadConfig
  source?: ResourceOperations
  enrich?: { schema: z.ZodType; run: (record: unknown, args: RequestArgs<RuntimeScope>) => Awaitable<unknown> }
}

type RuntimeResourceConfig<TRecord, TRun = unknown> = RuntimePipeline & RouteMetadata & {
  run?: (args: RuntimeArgs) => Awaitable<TRun>
  enrich?: (record: TRecord, args: RuntimeArgs) => Awaitable<TRecord | void>
}

export type RuntimeRoute =
  | { kind: 'route'; config: CustomConfig<RuntimeScope, object, unknown, Schema, Schema> }
  | { kind: 'list'; config: RuntimeResourceConfig<unknown[], ListResult> & { query?: ListSchema | ListPolicy } }
  | { kind: 'create'; config: RuntimeResourceConfig<unknown> }
  | { kind: 'detail' | 'update'; config: RuntimeResourceConfig<unknown> & { param?: string } }
  | { kind: 'delete'; config: RuntimePipeline & RouteMetadata & { param?: string; run?: (args: RuntimeArgs) => Awaitable<boolean | void> } }

export function isScopeDefinition(value: unknown): value is { config: RuntimeScopeConfig } {
  return typeof value === 'object' && value !== null && SCOPE in value && value[SCOPE] === true
}

export function isRouteDefinition(value: unknown): value is RuntimeRoute {
  return typeof value === 'object' && value !== null && ROUTE in value && value[ROUTE] === true
}

export function resolveListQuery(query?: ListPolicy | ListSchema, inherited?: ListSchema): {
  schemas: [ListSchema, ...z.ZodType<Record<string, unknown>>[]]
  defaults?: { sort?: string; order?: 'asc' | 'desc' }
} {
  if (query instanceof z.ZodType) return { schemas: inherited ? [inherited, query] : [query] }
  if (!query) return { schemas: [inherited ?? listQuerySchema] }

  const defaults = {
    ...(query.defaultSort === undefined ? {} : { sort: query.defaultSort }),
    ...(query.defaultOrder === undefined ? {} : { order: query.defaultOrder }),
  }
  const filters = z.object(Object.fromEntries(Object.entries(query.enumFilters ?? {})
    .filter(([key]) => !Object.hasOwn(baseListQueryShape, key))
    .map(([key, values]) => [key, z.enum(values).optional()])))
  return { schemas: [inherited ?? listQuerySchema, filters], defaults }
}

export function resolveResponse(route: RuntimeRoute) {
  const response = route.config.response
  const declared = response instanceof z.ZodType ? { schema: response } : response
  return { ...declared, status: declared?.status ?? (route.kind === 'create' ? 201 : 200) }
}

function hooks<T>(value: Hooks<T> | undefined): readonly T[] {
  if (value === undefined) return []
  return isHookArray(value) ? value : [value]
}

function isHookArray<T>(value: Hooks<T>): value is readonly T[] {
  return Array.isArray(value)
}

function normalizeIssues(issues: Issues): ErrorIssue[] {
  return [issues].flat().map((issue) => typeof issue === 'string' ? { path: [], message: issue } : issue)
}

export async function runBefore(pipeline: RuntimePipeline, args: RuntimeArgs, resource: boolean) {
  const { state } = args
  for (const hook of hooks(pipeline.before)) {
    const patch = await hook(args)
    if (!patch) continue
    const next = { ...patch }
    if (resource && 'where' in state && Array.isArray(state.where) && 'where' in next) {
      next.where = next.where == null ? state.where : [...state.where, ...[next.where].flat()]
    }
    if (resource && 'values' in state && 'values' in next) {
      next.values = Object.assign({}, state.values, next.values)
    }
    Object.assign(state, next)
  }
}

export async function runAuthorize(pipeline: RuntimePipeline, args: RequestArgs<RuntimeScope>) {
  for (const hook of hooks(pipeline.authorize)) {
    const result = await hook(args)
    if (result instanceof Response) return result
    if (result) throw new HttpError(403, 'forbidden', { issues: normalizeIssues(result) })
  }
}

export async function runValidate(pipeline: RuntimePipeline, args: RuntimeArgs) {
  for (const hook of hooks(pipeline.validate)) {
    const result = await hook(args)
    if (result) throw validationError(normalizeIssues(result))
  }
}

export async function runAfter(pipeline: RuntimePipeline, args: RuntimeArgs, response: Response) {
  for (const hook of hooks(pipeline.after)) {
    response = await hook({ ...args, response }) ?? response
  }
  return response
}

export async function runError(pipeline: RuntimePipeline, args: RequestArgs<RuntimeScope> & RuntimeParsed & { state?: object; error: unknown }) {
  for (const hook of hooks(pipeline.error)) {
    const response = await hook(args)
    if (response) return response
  }
}

export function isPathParameter(name: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
}

export function isStaticSegment(segment: string) {
  return /^[^/:*{}[\]?#\\]+$/.test(segment) && segment !== '.' && segment !== '..'
}

export function compareRoutePaths(left: string, right: string) {
  const a = left.split('/')
  const b = right.split('/')
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = Number(a[index].startsWith(':')) - Number(b[index].startsWith(':'))
    if (difference) return difference
  }
  return b.length - a.length || (left < right ? -1 : Number(left > right))
}
