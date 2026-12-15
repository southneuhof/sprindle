import { watch } from 'node:fs'
import { mkdir, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { OpenApiDocument } from './openapi.js'
import { compareRoutePaths, isPathParameter, isStaticSegment, pathParameters } from './manifest.js'

interface RouteDirectory {
  relativeDir: string
  httpPath: string
  parameters: string[]
  scopes: readonly string[]
  hasScope: boolean
  serverPath?: string
}

const hasCode = (error: unknown, code: string) => error instanceof Error && 'code' in error && error.code === code
const optional = async <T>(read: () => Promise<T>) => {
  try { return await read() } catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
}
const ignoredDirectory = (name: string) => name.startsWith('.') || name === 'node_modules' || name === '__tests__'

function routeSegment(name: string, directory: string) {
  if (/^\([^()[\]/]+\)$/.test(name)) return ''
  if (name.startsWith('[') && name.endsWith(']') && isPathParameter(name.slice(1, -1))) return `:${name.slice(1, -1)}`
  if (/[()[\]]/.test(name) || !isStaticSegment(name)) throw new Error(`${directory}: invalid route segment "${name}".`)
  return name
}

async function discoverRoutes(routesDir: string): Promise<RouteDirectory[]> {
  const discovered: RouteDirectory[] = []
  async function walk(dir: string, segments: readonly string[], parentScopes: readonly string[]) {
    const entries = (await optional(() => readdir(dir, { withFileTypes: true })) ?? []).sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name))
    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name))
    const scopePath = files.has('+scope.ts') ? join(dir, '+scope.ts') : undefined
    const serverPath = files.has('+server.ts') ? join(dir, '+server.ts') : undefined
    const scopes = scopePath ? [...parentScopes, scopePath] : parentScopes
    if (scopePath || serverPath) {
      discovered.push({
        relativeDir: relative(routesDir, dir),
        httpPath: `/${segments.join('/')}`,
        parameters: pathParameters(segments, dir),
        scopes,
        hasScope: Boolean(scopePath),
        serverPath,
      })
    }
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

interface GenerateOptions { root: string; routesDir: string; outDir?: string }

function projectRelativeRoutes(root: string, routesDir: string) {
  const path = relative(root, resolve(root, routesDir))
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error(`"${routesDir}" is outside the project root.`)
  return path
}

function importPath(from: string, to: string) {
  const path = relative(dirname(from), to).split(sep).join('/').replace(/\.ts$/, '.js')
  return JSON.stringify(path.startsWith('../') ? path : `./${path}`)
}

async function writeChanged(path: string, content: string) {
  if (await optional(() => readFile(path, 'utf8')) === content) return
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

export const writeOpenApiFile = (filePath: string, document: OpenApiDocument) =>
  writeChanged(filePath, `${JSON.stringify(document, null, 2)}\n`)

async function removeStaleTypes(dir: string, expected: ReadonlySet<string>): Promise<boolean> {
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
  try { await optional(() => rmdir(dir)) } catch (error) { if (hasCode(error, 'ENOTEMPTY')) return false; throw error }
  return true
}

function declaration(path: string, { scopes, hasScope, parameters }: RouteDirectory) {
  const names = scopes.map((_, index) => `scope${index}`)
  const parent = (hasScope ? names.slice(0, -1) : names).reduce((acc, scope) => `MergeScopes<${acc}, typeof ${scope}>`, 'ScopeView')
  return [
    "import type { MergeScopes, RouteArgs as SprindleRouteArgs, ScopeView, WithParams } from '@southneuhof/sprindle'",
    ...scopes.map((scope, index) => `import type ${names[index]} from ${importPath(path, scope)}`),
    '',
    `type Params = { ${parameters.map((name) => `${name}: string`).join(', ')} }`,
    `type Parent = ${parent}`,
    'export type ParentScope = WithParams<Parent, Params>',
    `export type Scope = WithParams<${hasScope ? `MergeScopes<Parent, typeof ${names.at(-1)}>` : 'Parent'}, Params>`,
    'export type RouteArgs = SprindleRouteArgs<Scope>',
    '',
  ].join('\n')
}

export async function generateRoutes({ root, routesDir, outDir = '.sprindle' }: GenerateOptions) {
  const project = resolve(root)
  const routePath = projectRelativeRoutes(project, routesDir)
  const directories = await discoverRoutes(join(project, routePath))
  const output = resolve(project, outDir)
  const types = join(output, 'types')
  const manifest = join(output, 'routes.ts')
  const imports = new Map<string, string>()
  const binding = (path: string, type: 'scope' | 'server') => {
    let name = imports.get(path)
    if (!name) { name = `${type}${imports.size}`; imports.set(path, name) }
    return name
  }

  const entries: string[] = []
  const expected = new Set<string>()
  for (const directory of directories) {
    const path = join(types, routePath, directory.relativeDir, '$types.d.ts')
    expected.add(path)
    await writeChanged(path, declaration(path, directory))
    if (!directory.serverPath) continue
    entries.push([
      '  {',
      `    httpPath: ${JSON.stringify(directory.httpPath)},`,
      `    sourcePath: ${JSON.stringify(relative(project, directory.serverPath).split(sep).join('/'))},`,
      `    scopes: [${directory.scopes.map((scope) => binding(scope, 'scope')).join(', ')}],`,
      `    handlers: ${binding(directory.serverPath, 'server')},`,
      '  },',
    ].join('\n'))
  }

  await writeChanged(manifest, [
    ...[...imports].map(([path, name]) => `import ${name.startsWith('server') ? '* as ' : ''}${name} from ${importPath(manifest, path)}`),
    '',
    'export const manifest = [',
    ...entries,
    '] as const',
    '',
  ].join('\n'))
  await removeStaleTypes(types, expected)
}

export async function watchRoutes(options: GenerateOptions & { onBuild?: () => void; onError?: (error: unknown) => void }) {
  const routesDir = resolve(options.root, projectRelativeRoutes(options.root, options.routesDir))
  const { onBuild, onError = console.error } = options
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  let pending = false
  let closed = false

  const build = () => {
    if (closed || running || !pending) return
    pending = false
    running = generateRoutes(options).then(onBuild).catch(onError).finally(() => { running = undefined; build() })
  }

  await generateRoutes(options).then(onBuild, onError)
  const watcher = watch(routesDir, { recursive: true }, (_event, filename) => {
    if (filename && filename.split(sep).some(ignoredDirectory)) return
    clearTimeout(timer)
    timer = setTimeout(() => { pending = true; build() }, 50)
  })
  watcher.on('error', onError)
  return {
    async close() {
      closed = true
      clearTimeout(timer)
      watcher.close()
      await running
    },
  }
}
