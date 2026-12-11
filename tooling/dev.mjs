#!/usr/bin/env node
import { watchRoutes } from '../dist/tooling.js'

const [root = '.', routesDir = 'src/routes'] = process.argv.slice(2)
const watcher = watchRoutes({ root, routesDir })

async function close() {
  await (await watcher).close()
}

process.once('SIGINT', close)
process.once('SIGTERM', close)
await watcher
