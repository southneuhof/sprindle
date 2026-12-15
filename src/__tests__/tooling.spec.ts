import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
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
    compilerOptions: { target: 'es2022', module: 'nodenext', strict: true, skipLibCheck: true, rootDirs: ['.', './.sprindle/types'] },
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

  await generateRoutes({ root, routesDir })
  const manifest = await readFile(join(root, '.sprindle/routes.ts'), 'utf8')
  expect(manifest).not.toContain('orphan/+scope')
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

test('rejects a route directory outside the project root and removes stale declarations', async () => {
  await write('routes/+server.ts', 'export {}')
  const project = join(root, 'project')
  await mkdir(project)
  await expect(generateRoutes({ root: project, routesDir: '../routes' })).rejects.toThrow(/outside the project root/)
  await expect(access(join(project, '.sprindle'))).rejects.toMatchObject({ code: 'ENOENT' })

  await routeFile('removed/+server.ts', 'export {}')
  await routeFile('kept/+server.ts', 'export {}')
  await generateRoutes({ root, routesDir })
  const stale = join(root, typeFile('removed'))
  await rm(join(root, routesDir, 'removed'), { recursive: true })
  await generateRoutes({ root, routesDir })
  await expect(access(dirname(stale))).rejects.toMatchObject({ code: 'ENOENT' })
  await access(join(root, typeFile('kept')))
})

test('watchRoutes regenerates when a nested route is added and stops after close', async () => {
  await routeFile('initial/+server.ts', 'export {}')
  let builds = 0
  let resolveNext: (() => void) | undefined
  const nextBuild = () => new Promise<void>((resolve) => { resolveNext = resolve })
  const watcher = await watchRoutes({ root, routesDir, onBuild: () => { builds += 1; resolveNext?.(); resolveNext = undefined } })
  try {
    expect(builds).toBe(1)
    const built = nextBuild()
    await routeFile('nested/added/+server.ts', 'export {}')
    await built
    const manifest = await readFile(join(root, '.sprindle/routes.ts'), 'utf8')
    expect(manifest).toContain('nested/added/+server')
  } finally {
    await watcher.close()
  }
  const countAfterClose = builds
  await routeFile('after-close/+server.ts', 'export {}')
  await new Promise((resolve) => setTimeout(resolve, 120))
  expect(builds).toBe(countAfterClose)
})
