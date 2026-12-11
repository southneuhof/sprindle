import type { z } from 'zod'

const ENTITY_MARK = Symbol.for('southneuhof.sprindle.entity')

export interface EntitySchemas {
  create: z.ZodType
  update: z.ZodType
  select: z.ZodType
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
export type EntityCreateInput<T> = T extends Entity ? z.input<T['schemas']['create']> : unknown
export type EntityCreateOutput<T> = T extends Entity ? z.output<T['schemas']['create']> : Record<string, unknown>
export type EntityUpdateInput<T> = T extends Entity ? z.input<T['schemas']['update']> : unknown
export type EntityUpdateOutput<T> = T extends Entity ? z.output<T['schemas']['update']> : Record<string, unknown>
