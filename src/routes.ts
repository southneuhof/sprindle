import { getTableColumns, isTable, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Entity, EntityCreateOutput, EntitySchemas, EntityUpdateOutput } from './entity.js'
import { unauthorized, type ErrorIssue } from './errors.js'

const SCOPE = Symbol.for('southneuhof.sprindle.scope')
const ROUTE = Symbol.for('southneuhof.sprindle.route')
declare const scopeView: unique symbol

export type RouteParameters = Record<string, string>
export type RouteKind = 'route' | 'list' | 'detail' | 'create' | 'update' | 'delete'

export interface RouteMeta extends Record<string, unknown> {
  permission?: string
  operationId?: string
  summary?: string
}

export interface RouteInfo {
  readonly kind: RouteKind
  readonly meta: Readonly<RouteMeta>
  readonly entity?: Entity
}

export interface FilterField<TValue = unknown> {
  readonly schema: z.ZodType<TValue>
  readonly where: (value: TValue, field: string) => SQL | undefined
}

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
  route: RouteInfo
}

export type RouteArgs<TScope extends ScopeView = ScopeView, TState extends object = {}> =
  RequestArgs<TScope> & { state: TState }

export type ValidationIssue = string | ErrorIssue
export type BeforePatch<TState> = (
  Required<TState> extends { where: readonly SQL[] }
    ? Omit<Partial<TState>, 'where'> & { where?: SQL | readonly SQL[] | undefined }
    : Partial<TState>
) | void

type Awaitable<T> = T | Promise<T>
type Hooks<T> = T | readonly T[]
type Issues = ValidationIssue | readonly ValidationIssue[]

export type AroundHook<
  TScope extends ScopeView = ScopeView,
  TState extends object = {},
  TParsed extends object = {},
> = (args: RouteArgs<TScope, TState> & TParsed, next: () => Promise<Response>) => Awaitable<Response>

export interface Pipeline<
  TScope extends ScopeView = ScopeView,
  TState extends object = {},
  TParsed extends object = {},
> {
  around?: Hooks<AroundHook<TScope, TState, TParsed>>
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

export type ListState<TQuery = ParsedListQuery> = { query: TQuery; where: SQL[] }
export type DetailState = { id: string; where: SQL[] }
export type CreateState<TInput> = { input: TInput; values: Record<string, unknown> }
export type UpdateState<TInput> = DetailState & CreateState<TInput>
export type DeleteState = DetailState

export interface ScopeReadConfig<_TTable = unknown, TQuery = ParsedListQuery> {
  searchColumns?: readonly SQLWrapper[]
  filters?: Readonly<Record<string, FilterField<any>>>
  sort?: Readonly<Record<string, SQLWrapper>>
  defaultSort?: { column: SQLWrapper; order?: 'asc' | 'desc' }
  keyWhere?: (id: string) => SQL
  listWhere?: (query: TQuery) => SQL | undefined
  orderBy?: (query: TQuery) => SQLWrapper | readonly SQLWrapper[] | undefined
  tieBreak?: readonly SQLWrapper[]
  query?: z.ZodType<TQuery>
}

type ListResult<TRecord = unknown> = { data: TRecord[]; total: number; context?: Record<string, unknown> }
type ResourceTarget = { id: string; where: readonly SQL[] }
type ResourceWrite = CreateState<Record<string, unknown>>

export interface ResourceOperations {
  list(args: { query: Record<string, unknown>; where: readonly SQL[] }): Promise<ListResult>
  detail(args: ResourceTarget): Promise<unknown | null>
  create(args: ResourceWrite): Promise<unknown>
  update(args: ResourceTarget & ResourceWrite): Promise<unknown | null>
  delete(args: ResourceTarget): Promise<boolean>
}

export type ResourceAdapter = (entity: Entity, read?: ScopeReadConfig) => ResourceOperations
type SelectInput<T> = T extends Entity ? z.input<T['schemas']['select']> : Record<string, unknown>
export type EntityRecord<TScope extends ScopeView> = SelectInput<TScope['entity']>
type PublicRecordInput<TScope extends ScopeView> = SelectInput<TScope['publicEntity']>

export type ScopeEnrich<TScope extends ScopeView, TSchema extends z.ZodType> =
  | {
    schema: TSchema
    run: (record: EntityRecord<TScope>, args: RequestArgs<TScope>) => Awaitable<z.input<TSchema>>
    batch?: never
  }
  | {
    schema: TSchema
    batch: (records: EntityRecord<TScope>[], args: RequestArgs<TScope>) => Awaitable<z.input<TSchema>[]>
    run?: never
  }

type ScopeState = Partial<UpdateState<unknown> & ListState>
type ScopeLayer<TParent extends ScopeView, TContext extends object, TEntity, TIdentity> = ScopeView<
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

export interface FileRouteDefinition<TKind extends RouteKind = 'route'> {
  readonly [ROUTE]: true
  readonly kind: TKind
}

type Schema = z.ZodType | undefined
type Parsed<TInput extends Schema, TQuery extends Schema> =
  (TInput extends z.ZodType ? { input: z.output<TInput> } : {}) &
  (TQuery extends z.ZodType ? { query: z.output<TQuery> } : {})

interface ResponseDefinition {
  status?: number
  contentType?: string
  schema: z.ZodType
  headers?: Record<string, z.ZodType>
}

interface RouteMetadata {
  response?: z.ZodType | ResponseDefinition
  errors?: Record<number, z.ZodType>
  meta?: RouteMeta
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

export interface ListPolicy {
  defaultSort?: string
  defaultOrder?: 'asc' | 'desc'
  enumFilters?: Record<string, readonly string[]>
}

type ListSchema = z.ZodType<ParsedListQuery>
type ListQuery<TSchema> = TSchema extends ListSchema ? z.output<TSchema> : ParsedListQuery
export const listMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(200),
  total: z.number().int().nonnegative(),
})

type OperationRun<TScope extends ScopeView, TState extends object, TRun> =
  (args: RouteArgs<TScope, TState>) => Awaitable<TRun>
type OperationConfig<TScope extends ScopeView, TState extends object, TRun> =
  Pipeline<TScope, TState> & RouteMetadata & { run?: OperationRun<TScope, TState, TRun> }
type ResourceConfig<TScope extends ScopeView, TState extends object, TRun, TPublic, TCustom = unknown> =
  Pipeline<TScope, TState> & RouteMetadata & {
    enrich?: (record: TPublic, args: RouteArgs<TScope, TState>) => Awaitable<TPublic | void>
  } & (
    | { run?: OperationRun<TScope, TState, TRun> }
    | { run?: OperationRun<TScope, TState, TCustom>; response: NonNullable<RouteMetadata['response']> }
  )
type HasParam<TScope extends ScopeView> = { param?: keyof TScope['params'] & string }
type ListConfig<TScope extends ScopeView, TSchema extends ListSchema | undefined> =
  ResourceConfig<TScope, ListState<ListQuery<NoInfer<TSchema>>>, ListResult<EntityRecord<TScope>>, PublicRecordInput<TScope>[], ListResult> &
  { query?: TSchema | ListPolicy }
type DetailConfig<TScope extends ScopeView> =
  ResourceConfig<TScope, DetailState, EntityRecord<TScope> | null | undefined, PublicRecordInput<TScope>> & HasParam<TScope>
type WriteInput<TInput, TFallback> = TInput extends z.ZodType ? z.output<TInput> : TFallback
type CreateConfig<TScope extends ScopeView, TInput extends Schema> =
  ResourceConfig<TScope, CreateState<WriteInput<NoInfer<TInput>, EntityCreateOutput<TScope['entity']>>>, EntityRecord<TScope>, PublicRecordInput<TScope>> &
  { input?: TInput }
type UpdateConfig<TScope extends ScopeView, TInput extends Schema> =
  ResourceConfig<TScope, UpdateState<WriteInput<NoInfer<TInput>, EntityUpdateOutput<TScope['entity']>>>, EntityRecord<TScope> | null | undefined, PublicRecordInput<TScope>> &
  HasParam<TScope> & { input?: TInput }
type DeleteConfig<TScope extends ScopeView> = OperationConfig<TScope, DeleteState, boolean | void> & HasParam<TScope>

const makeRoute = <TKind extends RouteKind>(kind: TKind, config: object): FileRouteDefinition<TKind> => ({ [ROUTE]: true as const, kind, config }) as FileRouteDefinition<TKind>

export function defineRoute<
  TScope extends ScopeView = ScopeView,
  TState extends object = {},
  TOutput = unknown,
  TInput extends Schema = undefined,
  TQuery extends Schema = undefined,
>(config: CustomConfig<TScope, TState, TOutput, TInput, TQuery>): FileRouteDefinition<'route'> {
  return makeRoute('route', config)
}

export function list<TScope extends ScopeView = ScopeView, TSchema extends ListSchema | undefined = undefined>(config: ListConfig<TScope, TSchema> = {}): FileRouteDefinition<'list'> {
  return makeRoute('list', config)
}
export function detail<TScope extends ScopeView = ScopeView>(config: DetailConfig<TScope> = {}): FileRouteDefinition<'detail'> {
  return makeRoute('detail', config)
}
export function create<TScope extends ScopeView = ScopeView, TInput extends Schema = undefined>(config: CreateConfig<TScope, TInput> = {}): FileRouteDefinition<'create'> {
  return makeRoute('create', config)
}
export function update<TScope extends ScopeView = ScopeView, TInput extends Schema = undefined>(config: UpdateConfig<TScope, TInput> = {}): FileRouteDefinition<'update'> {
  return makeRoute('update', config)
}
export function deleteRoute<TScope extends ScopeView = ScopeView>(config: DeleteConfig<TScope> = {}): FileRouteDefinition<'delete'> {
  return makeRoute('delete', config)
}

interface ScopedConstructors<TScope extends ScopeView> {
  defineRoute: <TState extends object = {}, TOutput = unknown, TInput extends Schema = undefined, TQuery extends Schema = undefined>(
    config: CustomConfig<TScope, TState, TOutput, TInput, TQuery>,
  ) => FileRouteDefinition<'route'>
  defineScope: <
    TContext extends object = {},
    TEntity extends Entity = never,
    TSchema extends z.ZodType = never,
    TIdentity = never,
    TQuery extends ParsedListQuery = ParsedListQuery,
  >(
    config: ScopeConfig<TScope, TContext, TEntity, TSchema, TIdentity, TQuery>,
  ) => ReturnType<typeof defineScope<TScope, TContext, TEntity, TSchema, TIdentity, TQuery>>
  list: <TSchema extends ListSchema | undefined = undefined>(config?: ListConfig<TScope, TSchema>) => FileRouteDefinition<'list'>
  detail: typeof detail<TScope>
  create: <TInput extends Schema = undefined>(config?: CreateConfig<TScope, TInput>) => FileRouteDefinition<'create'>
  update: <TInput extends Schema = undefined>(config?: UpdateConfig<TScope, TInput>) => FileRouteDefinition<'update'>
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

export type RuntimeScope = ScopeView<Record<string, unknown>>
type RuntimeParsed = { input?: unknown; query?: unknown }
export type RuntimePipeline = Pipeline<RuntimeScope, object, RuntimeParsed>
export type RuntimeArgs = RouteArgs<RuntimeScope, object> & RuntimeParsed
export type RuntimeScopeConfig = RuntimePipeline &
  Omit<ScopeConfig<RuntimeScope, object, Entity, z.ZodType, unknown>, keyof RuntimePipeline>

export type RuntimeRoute =
  | { kind: 'route'; config: CustomConfig<RuntimeScope, object, unknown, Schema, Schema> }
  | { kind: 'list'; config: ResourceConfig<RuntimeScope, object, ListResult, unknown[], ListResult> & { query?: ListSchema | ListPolicy } }
  | { kind: 'create'; config: ResourceConfig<RuntimeScope, object, unknown, unknown> & { input?: Schema } }
  | { kind: 'update'; config: ResourceConfig<RuntimeScope, object, unknown, unknown> & HasParam<RuntimeScope> & { input?: Schema } }
  | { kind: 'detail'; config: ResourceConfig<RuntimeScope, object, unknown, unknown> & HasParam<RuntimeScope> }
  | { kind: 'delete'; config: OperationConfig<RuntimeScope, object, boolean | void> & HasParam<RuntimeScope> }

export function isScopeDefinition(value: unknown): value is { config: RuntimeScopeConfig } {
  return typeof value === 'object' && value !== null && SCOPE in value && value[SCOPE] === true
}

export function isRouteDefinition(value: unknown): value is RuntimeRoute {
  return typeof value === 'object' && value !== null && ROUTE in value && value[ROUTE] === true
}

function unwrapFieldSchema(schema: z.ZodType): z.ZodType {
  let current: z.ZodType = schema
  while (
    current instanceof z.ZodOptional
    || current instanceof z.ZodNullable
    || current instanceof z.ZodDefault
  ) {
    current = current.unwrap() as z.ZodType
  }
  return current
}

function querySchemaForSelectField(schema: z.ZodType): z.ZodType | undefined {
  const inner = unwrapFieldSchema(schema)
  if (inner instanceof z.ZodEnum) return inner
  if (inner instanceof z.ZodBoolean) return z.enum(['true', 'false'])
  if (inner instanceof z.ZodString || inner instanceof z.ZodNumber || inner instanceof z.ZodBigInt) return z.string()
  return undefined
}

function entityFilterShape(entity?: Entity, read?: Pick<ScopeReadConfig, 'filters' | 'sort' | 'orderBy'>) {
  const shape: Record<string, z.ZodType> = {}
  if (!entity || !isTable(entity.table)) return shape
  const tableColumns = getTableColumns(entity.table)
  const selectShape = entity.schemas.select instanceof z.ZodObject
    ? entity.schemas.select.shape as Record<string, z.ZodType>
    : undefined
  const selectKeys = selectShape ? Object.keys(selectShape) : []
  const publicKeys = Object.keys(tableColumns).filter((key) => selectKeys.length === 0 || Object.hasOwn(selectShape!, key))
  for (const key of publicKeys) {
    if (Object.hasOwn(baseListQueryShape, key)) continue
    if (read?.filters && Object.hasOwn(read.filters, key)) continue
    const field = selectShape?.[key] ? querySchemaForSelectField(selectShape[key]!) : z.string()
    if (field) shape[key] = field.optional()
  }
  if (!read?.sort && !read?.orderBy && publicKeys.length) {
    shape.sort = z.enum(publicKeys as [string, ...string[]]).optional()
  }
  return shape
}

function readFilterShape(read?: Pick<ScopeReadConfig, 'filters' | 'sort'>) {
  const shape: Record<string, z.ZodType> = {}
  for (const [key, field] of Object.entries(read?.filters ?? {})) {
    if (!Object.hasOwn(baseListQueryShape, key)) shape[key] = field.schema.optional()
  }
  const sortKeys = Object.keys(read?.sort ?? {})
  if (sortKeys.length) shape.sort = z.enum(sortKeys as [string, ...string[]]).optional()
  return shape
}

export function readQuery(read: Pick<ScopeReadConfig, 'filters' | 'sort'> = {}) {
  return z.object({ ...baseListQueryShape, ...readFilterShape(read) }).catchall(z.string())
}

export function resolveListQuery(query?: ListPolicy | ListSchema, read?: ScopeReadConfig, entity?: Entity): {
  schemas: readonly [ListSchema, ...z.ZodType<Record<string, unknown>>[]]
  defaults?: { sort?: string; order?: 'asc' | 'desc' }
  defaultSortOrder?: 'asc' | 'desc'
} {
  const inherited = read?.query
  const defaultSortOrder = read?.defaultSort?.order
  const extraReadShape = { ...entityFilterShape(entity, read), ...readFilterShape(read) }
  const hasExtraRead = Object.keys(extraReadShape).length > 0
  const baseSchemas: [ListSchema, ...z.ZodType<Record<string, unknown>>[]] = inherited
    ? hasExtraRead ? [inherited, z.object(extraReadShape)] : [inherited]
    : [hasExtraRead ? z.object({ ...baseListQueryShape, ...extraReadShape }).catchall(z.string()) : listQuerySchema]
  if (query instanceof z.ZodType) {
    const schemas: [ListSchema, ...z.ZodType<Record<string, unknown>>[]] = inherited || hasExtraRead ? [...baseSchemas, query] : [query]
    return { schemas, defaultSortOrder }
  }
  if (!query) return { schemas: baseSchemas, defaultSortOrder }
  const defaults = {
    ...(query.defaultSort === undefined ? {} : { sort: query.defaultSort }),
    ...(query.defaultOrder === undefined ? {} : { order: query.defaultOrder }),
  }
  const filters = Object.entries(query.enumFilters ?? {})
    .filter(([key]) => !Object.hasOwn(baseListQueryShape, key))
    .map(([key, values]) => [key, z.enum(values).optional()])
  const schemas: [ListSchema, ...z.ZodType<Record<string, unknown>>[]] = filters.length
    ? [...baseSchemas, z.object(Object.fromEntries(filters))]
    : baseSchemas
  return { schemas, defaults, defaultSortOrder }
}

export function resolveResponse(route: RuntimeRoute) {
  const response = route.config.response
  const declared = response instanceof z.ZodType ? { schema: response } : response
  return { ...declared, status: declared?.status ?? (route.kind === 'create' ? 201 : 200) }
}

export function isBodylessStatus(status: number): status is 204 | 205 | 304 {
  return status === 204 || status === 205 || status === 304
}
