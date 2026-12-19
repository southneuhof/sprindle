import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    experimental: {
      fsModuleCache: true,
      fsModuleCachePath: fileURLToPath(new URL('./node_modules/.cache/vitest', import.meta.url)),
    },
    fileParallelism: false,
    isolate: false,
    pool: 'threads',
  },
})
