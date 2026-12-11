import type { z } from 'zod'

const ENTITY_MARK = Symbol.for('southneuhof.sprindle.entity')

export interface EntitySchemas {
  select: z.ZodType
  create?: z.ZodType
  update?: z.ZodType
}

export interface Entity<TTable = unknown, TSchemas extends EntitySchemas = EntitySchemas> {
  readonly [ENTITY_MARK]: true
  readonly name: string
  readonly table: TTable
  readonly schemas: Readonly<TSchemas>
}

export function defineEntity<TTable, const TSchemas extends EntitySchemas>(
  name: string,
  config: { table: TTable; schemas: TSchemas },
): Entity<TTable, TSchemas> {
  return Object.freeze({
    [ENTITY_MARK]: true,
    name,
    table: config.table,
    schemas: Object.freeze({ ...config.schemas }),
  })
}

export function isEntity(value: unknown): value is Entity {
  return typeof value === 'object' && value !== null && ENTITY_MARK in value && value[ENTITY_MARK] === true
}

export type EntitySelect<T> = T extends Entity ? z.output<T['schemas']['select']> : Record<string, unknown>
type WriteSchema<T, TOperation extends 'create' | 'update'> =
  T extends Entity ? Extract<T['schemas'][TOperation], z.ZodType> : z.ZodType

export type EntityCreateInput<T> = z.input<WriteSchema<T, 'create'>>
export type EntityCreateOutput<T> = z.output<WriteSchema<T, 'create'>>
export type EntityUpdateInput<T> = z.input<WriteSchema<T, 'update'>>
export type EntityUpdateOutput<T> = z.output<WriteSchema<T, 'update'>>
