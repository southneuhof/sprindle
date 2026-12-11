import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { watch } from 'chokidar'
import type { OpenApiDocument } from './openapi.js'
import { compareRoutePaths, isPathParameter, isStaticSegment } from './routes.js'

interface RouteDirectory {
  relativeDir: string
  httpPath: string
  parameters: string[]
  parentScopes: readonly string[]
  scopePath?: string
  serverPath?: string
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

async function optional<T>(read: () => Promise<T>) {
  try {
    return await read()
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
}

function ignoredDirectory(name: string) {
  return name.startsWith('.') || name === 'node_modules' || name === '__tests__'
}

function routeSegment(name: string, directory: string) {
  if (/^\([^()[\]/]+\)$/.test(name)) return ''
  if (name.startsWith('[') && name.endsWith(']') && isPathParameter(name.slice(1, -1))) {
    return `:${name.slice(1, -1)}`
  }
  if (/[()[\]]/.test(name) || !isStaticSegment(name)) throw new Error(`${directory}: invalid route segment "${name}".`)
  return name
}

async function discoverRoutes(routesDir: string): Promise<RouteDirectory[]> {
  const discovered: RouteDirectory[] = []

  async function walk(dir: string, segments: readonly string[], parentScopes: readonly string[]) {
    const entries = await optional(() => readdir(dir, { withFileTypes: true })) ?? []
    entries.sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name))
    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name))
    const scopePath = files.has('+scope.ts') ? join(dir, '+scope.ts') : undefined
    const serverPath = files.has('+server.ts') ? join(dir, '+server.ts') : undefined
    if (scopePath || serverPath) {
      const parameters = segments.filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1))
      if (new Set(parameters).size !== parameters.length) throw new Error(`${dir}: duplicate path parameter.`)
      discovered.push({
        relativeDir: relative(routesDir, dir),
        httpPath: `/${segments.join('/')}`,
        parameters,
        parentScopes,
        scopePath,
        serverPath,
      })
    }
    const scopes = scopePath ? [...parentScopes, scopePath] : parentScopes
    for (const entry of entries) {
      if (!entry.isDirectory() || ignoredDirectory(entry.name)) continue
      const child = join(dir, entry.name)
      const segment = routeSegment(entry.name, child)
      await walk(child, segment ? [...segments, segment] : segments, scopes)
    }
  }

  await walk(routesDir, [], [])
  return discovered.sort((a, b) => compareRoutePaths(a.httpPath, b.httpPath))
}

interface GenerateOptions {
  root: string
  routesDir: string
  outDir?: string
}

function projectRelativeRoutes(root: string, routesDir: string) {
  const path = relative(root, resolve(root, routesDir))
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error(`"${routesDir}" is outside the project root.`)
  }
  return path
}

function importPath(from: string, to: string) {
  const path = relative(dirname(from), to).split(sep).join('/').replace(/\.ts$/, '.js')
  return JSON.stringify(path.startsWith('../') ? path : `./${path}`)
}

async function writeChanged(path: string, content: string) {
  if (await optional(() => readFile(path, 'utf8')) === content) return
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, content)
    await rename(temp, path)
  } catch (error) {
    await optional(() => unlink(temp))
    throw error
  }
}

export function writeOpenApiFile(filePath: string, document: OpenApiDocument) {
  return writeChanged(filePath, `${JSON.stringify(document, null, 2)}\n`)
}

async function removeStaleTypes(dir: string, expected: ReadonlySet<string>) {
  const entries = await optional(() => readdir(dir, { withFileTypes: true }))
  if (!entries) return true
  let empty = true
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!await removeStaleTypes(path, expected)) empty = false
    } else if (entry.name === '$types.d.ts' && !expected.has(path)) {
      await optional(() => unlink(path))
    } else {
      empty = false
    }
  }
  if (!empty) return false
  try {
    await optional(() => rmdir(dir))
  } catch (error) {
    if (hasCode(error, 'ENOTEMPTY')) return false
    throw error
  }
  return true
}

function scopeChain(scopes: readonly string[]) {
  return scopes.reduce((parent, scope) => `MergeScopes<${parent}, typeof ${scope}>`, 'ScopeView')
}

function declaration(path: string, directory: RouteDirectory) {
  const { parentScopes, scopePath, parameters } = directory
  const scopes = scopePath ? [...parentScopes, scopePath] : parentScopes
  const names = scopes.map((_, index) => `scope${index}`)
  const parent = scopeChain(names.slice(0, parentScopes.length))
  return [
    "import type { MergeScopes, RouteArgs as SprindleRouteArgs, ScopeView, WithParams } from '@southneuhof/sprindle'",
    ...scopes.map((scope, index) => `import type ${names[index]} from ${importPath(path, scope)}`),
    '',
    `type Params = { ${parameters.map((name) => `${name}: string`).join(', ')} }`,
    `type Parent = ${parent}`,
    'export type ParentScope = WithParams<Parent, Params>',
    `export type Scope = WithParams<${scopePath ? `MergeScopes<Parent, typeof ${names.at(-1)}>` : 'Parent'}, Params>`,
    'export type RouteArgs = SprindleRouteArgs<Scope>',
    '',
  ].join('\n')
}

export async function generateRoutes({ root, routesDir, outDir = '.sprindle' }: GenerateOptions) {
  const project = resolve(root)
  const routePath = projectRelativeRoutes(project, routesDir)
  const routes = join(project, routePath)
  const directories = await discoverRoutes(routes)
  const output = resolve(project, outDir)
  const types = join(output, 'types')
  const manifest = join(output, 'routes.ts')
  const imports = new Map<string, string>()

  function binding(path: string, type: 'scope' | 'server') {
    const previous = imports.get(path)
    if (previous) return previous
    const name = `${type}${imports.size}`
    imports.set(path, name)
    return name
  }

  const entries: string[] = []
  const expected = new Set<string>()
  for (const directory of directories) {
    const { relativeDir, parentScopes, scopePath, serverPath, httpPath } = directory
    const path = join(types, routePath, relativeDir, '$types.d.ts')
    expected.add(path)
    await writeChanged(path, declaration(path, directory))
    if (!serverPath) continue
    const scopes = scopePath ? [...parentScopes, scopePath] : parentScopes
    entries.push([
      '  {',
      `    httpPath: ${JSON.stringify(httpPath)},`,
      `    sourcePath: ${JSON.stringify(relative(project, serverPath).split(sep).join('/'))},`,
      `    scopes: [${scopes.map((scope) => binding(scope, 'scope')).join(', ')}],`,
      `    handlers: ${binding(serverPath, 'server')},`,
      '  },',
    ].join('\n'))
  }

  await writeChanged(manifest, [
    "import type { InferRouteContract } from '@southneuhof/sprindle'",
    ...[...imports].map(([path, name]) => {
      const namespace = name.startsWith('server') ? '* as ' : ''
      return `import ${namespace}${name} from ${importPath(manifest, path)}`
    }),
    '',
    'export const manifest = [',
    ...entries,
    '] as const',
    '',
    'export type RouteContract = InferRouteContract<typeof manifest>',
    '',
  ].join('\n'))
  await removeStaleTypes(types, expected)
}

interface WatchOptions extends GenerateOptions {
  onBuild?: () => void
  onError?: (error: unknown) => void
}

export async function watchRoutes(options: WatchOptions) {
  const routesDir = resolve(options.root, projectRelativeRoutes(options.root, options.routesDir))
  const { onBuild, onError = console.error } = options
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  let pending = false
  let closed = false

  function build() {
    if (closed || running || !pending) return
    pending = false
    running = generateRoutes(options).then(onBuild).catch(onError).finally(() => {
      running = undefined
      build()
    })
  }

  const watcher = watch(routesDir, {
    ignoreInitial: true,
    followSymlinks: false,
    ignored: (path: string, stats?: Stats) => {
      const parts = relative(routesDir, path).split(sep).filter(Boolean)
      return parts.some(ignoredDirectory) || Boolean(
        stats?.isFile() && !['+scope.ts', '+server.ts'].includes(parts.at(-1) ?? ''),
      )
    },
  })
  watcher.on('all', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      pending = true
      build()
    }, 50)
  })
  watcher.on('error', onError)
  try {
    await new Promise<void>((ready, reject) => {
      watcher.once('ready', () => {
        watcher.off('error', reject)
        ready()
      })
      watcher.once('error', reject)
    })
    pending = true
    build()
    await running
  } catch (error) {
    closed = true
    clearTimeout(timer)
    await watcher.close()
    throw error
  }

  return {
    async close() {
      closed = true
      clearTimeout(timer)
      await watcher.close()
      await running
    },
  }
}
