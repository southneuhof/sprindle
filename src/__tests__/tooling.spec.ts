import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { generateRoutes, watchRoutes } from '../tooling.js'

const packageDir = fileURLToPath(new URL('../..', import.meta.url))
const routesDir = 'src/routes'
const route = '(staff)/widgets/[widgetId]'
const typeFile = (path: string) => join('.sprindle/types', routesDir, path, '$types.d.ts')
let root: string

beforeEach(async () => { root = await mkdtemp(join(packageDir, '.sprindle-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function write(path: string, content: string) {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

const routeFile = (path: string, content: string) => write(join(routesDir, path), content)

test('generates a manifest and route declarations that compile with rootDirs', async () => {
  await write('tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: 'es2022', module: 'nodenext', strict: true, skipLibCheck: true,
      rootDirs: ['.', './.sprindle/types'],
    },
    include: ['src/**/*.ts', '.sprindle/**/*.ts'],
  }))
  await routeFile('(staff)/+scope.ts', `
    import { z } from 'zod'
    import { defineScope } from '@southneuhof/sprindle'
    import { defineEntity } from '@southneuhof/sprindle/entity'
    const name = z.object({ name: z.string() })
    const entity = defineEntity('widgets', { table: {}, schemas: { create: name, update: name, select: name } })
    export default defineScope({ entity, context: () => ({ tenant: 'east' }), identity: () => ({ userId: 42 }) })
  `)
  await routeFile('orphan/+scope.ts', `
    import { defineScope } from '@southneuhof/sprindle'
    export default defineScope({})
  `)
  await routeFile(route + '/+scope.ts', `
    import { forScope } from '@southneuhof/sprindle'
    import type { ParentScope } from './$types.js'
    export default forScope<ParentScope>().defineScope({
      context: ({ context, params }) => ({ key: context.tenant + params.widgetId }),
    })
  `)
  await routeFile(route + '/+server.ts', `
    import { list } from '@southneuhof/sprindle'
    export type ServerMetadata = { enabled: boolean }
    export * from './report.js'
    export const GET = list()
  `)
  await routeFile(route + '/report.ts', `
    import { z } from 'zod'
    import { expectTypeOf } from 'vitest'
    import { forScope } from '@southneuhof/sprindle'
    import type { RouteArgs, Scope } from './$types.js'
    function key({ params, context }: RouteArgs) {
      expectTypeOf(context.tenant).toEqualTypeOf<string>()
      expectTypeOf<Extract<keyof typeof context, 'missing'>>().toBeNever()
      expectTypeOf<Extract<keyof typeof params, 'id'>>().toBeNever()
      return params.widgetId + context.key
    }
    export const POST = forScope<Scope>().defineRoute({
      input: z.object({ value: z.number() }),
      async action(args) {
        expectTypeOf(args.input.value).toEqualTypeOf<number>()
        const { userId } = await args.identity()
        expectTypeOf(userId).toEqualTypeOf<number>()
        return { key: key(args), userId, value: args.input.value }
      },
    })
  `)
  await write('src/contract.ts', `
    import { expectTypeOf } from 'vitest'
    import type { InferRouteContract } from '@southneuhof/sprindle'
    import type { manifest } from '../.sprindle/routes.js'
    import type { ServerMetadata } from './routes/${route}/+server.js'
    type Contract = InferRouteContract<typeof manifest>
    type Get = Extract<Contract, { method: 'get' }>['definition']
    type Post = Extract<Contract, { method: 'post' }>['definition']
    expectTypeOf<Contract['path']>().toEqualTypeOf<'/widgets/:widgetId'>()
    type ListOutput = NonNullable<Get['output']>
    expectTypeOf<ListOutput['data']>().toEqualTypeOf<{ name: string }[]>()
    expectTypeOf<ListOutput['meta']>().toEqualTypeOf<{ page: number; pageSize: number; total: number }>()
    expectTypeOf<NonNullable<Post['input']>>().toEqualTypeOf<{ json: { value: number } }>()
    expectTypeOf<NonNullable<Post['output']>>().toEqualTypeOf<{ key: string; userId: number; value: number }>()
    expectTypeOf<ServerMetadata>().toEqualTypeOf<{ enabled: boolean }>()
  `)

  await generateRoutes({ root, routesDir })
  const manifest = await readFile(join(root, '.sprindle/routes.ts'), 'utf8')
  expect(manifest).not.toContain('orphan/+scope')
  await access(join(root, typeFile(route)))
  await access(join(root, typeFile('(staff)')))
  await promisify(execFile)(join(packageDir, 'node_modules/.bin/tsc'), ['--noEmit', '-p', 'tsconfig.json'], { cwd: root })
    .catch((error: Error & { stdout?: string }) => { throw new Error(error.stdout || error.message, { cause: error }) })
}, 15_000)

test.each([
  ['[bad-name]', /invalid route segment/],
  ['[id]/(group)/[id]', /duplicate path parameter/],
])('rejects invalid route directory %s', async (path, error) => {
  await routeFile(path + '/+server.ts', 'export {}')
  await expect(generateRoutes({ root, routesDir })).rejects.toThrow(error)
})

test('rejects a route directory outside the project root before writing output', async () => {
  await write('routes/+server.ts', 'export {}')
  const project = join(root, 'project')
  await mkdir(project)
  await expect(generateRoutes({ root: project, routesDir: '../routes' })).rejects.toThrow(/outside the project root/)
  await expect(access(join(project, '.sprindle'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('removes a stale route declaration during concurrent generation', async () => {
  await routeFile('removed/+server.ts', 'export {}')
  await routeFile('kept/+server.ts', 'export {}')
  const options = { root, routesDir }
  await generateRoutes(options)
  const stale = join(root, typeFile('removed'))
  await access(stale)
  await rm(join(root, routesDir, 'removed'), { recursive: true })

  await Promise.all([generateRoutes(options), generateRoutes(options)])

  await expect(access(dirname(stale))).rejects.toMatchObject({ code: 'ENOENT' })
  await access(join(root, typeFile('kept')))
})

test('watches added and deleted routes and stops generating on close', async () => {
  await routeFile('kept/+server.ts', 'export {}')
  const onBuild = vi.fn()
  const onError = vi.fn()
  const watcher = await watchRoutes({ root, routesDir, onBuild, onError })
  const added = join(root, typeFile('added'))
  try {
    await routeFile('added/+server.ts', 'export {}')
    await vi.waitFor(() => access(added), { timeout: 5000 })
    await rm(join(root, routesDir, 'added'), { recursive: true })
    await vi.waitFor(async () => {
      await expect(access(added)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(access(dirname(added))).rejects.toMatchObject({ code: 'ENOENT' })
    }, { timeout: 5000 })
    await access(join(root, typeFile('kept')))
  } finally {
    await watcher.close()
  }
  const builds = onBuild.mock.calls.length
  await routeFile('later/+server.ts', 'export {}')
  await new Promise((ready) => setTimeout(ready, 200))
  expect(onBuild).toHaveBeenCalledTimes(builds)
  await expect(access(join(root, typeFile('later')))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(onError).not.toHaveBeenCalled()
}, 15_000)
