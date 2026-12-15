import type { z } from 'zod'

export interface EntitySchemas {
  select: z.ZodType
  create?: z.ZodType
  update?: z.ZodType
}

export interface Entity<TTable = unknown, TSchemas extends EntitySchemas = EntitySchemas> {
  readonly name: string
  readonly table: TTable
  readonly schemas: Readonly<TSchemas>
}

export function defineEntity<TTable, const TSchemas extends EntitySchemas>(
  name: string,
  config: { table: TTable; schemas: TSchemas },
): Entity<TTable, TSchemas> {
  return { name, table: config.table, schemas: config.schemas }
}

export type EntitySelect<T> = T extends Entity ? z.output<T['schemas']['select']> : Record<string, unknown>
type WriteSchema<T, TOperation extends 'create' | 'update'> =
  T extends Entity ? Extract<T['schemas'][TOperation], z.ZodType> : z.ZodType
export type EntityCreateOutput<T> = z.output<WriteSchema<T, 'create'>>
export type EntityUpdateOutput<T> = z.output<WriteSchema<T, 'update'>>
