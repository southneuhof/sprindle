import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { z } from 'zod'
import { defineEntity, isEntity } from '../entity.js'

test('brands and freezes an entity and takes a separate copy of its schema map', () => {
  const select = z.object({ id: z.number() })
  const schemas = { create: select, update: select, select: z.object({ id: z.number().positive() }) }
  const entity = defineEntity('widget', { table: {}, schemas })
  schemas.select = select

  expect(isEntity(entity)).toBe(true)
  expect(isEntity({ name: 'widget', table: {}, schemas })).toBe(false)
  expect(isEntity(null)).toBe(false)
  expect(Object.isFrozen(entity)).toBe(true)
  expect(Object.isFrozen(entity.schemas)).toBe(true)
  expect(entity.schemas.select.safeParse({ id: -1 }).success).toBe(false)
})

test('ships the browser entity entry without runtime imports', async () => {
  const built = await readFile(new URL('../../dist/entity.js', import.meta.url), 'utf8')
  expect(built).not.toMatch(/\b(?:import\s*(?:['"(*{]|[\w$])|export\s+(?:\*|\{[^}]*\})\s+from\b|require\s*\()/)
  const browserEntry = await import(`data:text/javascript;base64,${Buffer.from(built).toString('base64')}`)
  const schemas = { create: z.string(), update: z.string(), select: z.string() }
  expect(browserEntry.isEntity(browserEntry.defineEntity('widget', { table: {}, schemas }))).toBe(true)
})
