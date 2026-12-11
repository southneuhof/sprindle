#!/usr/bin/env node
import { generateRoutes } from '../dist/tooling.js'

const [root = '.', routesDir = 'src/routes'] = process.argv.slice(2)
await generateRoutes({ root, routesDir })
