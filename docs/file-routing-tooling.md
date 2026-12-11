# Generate route files

Run `pnpm exec sprindle-routes-build` at the app package root. Use `pnpm exec sprindle-routes-dev` to update the output when route files change. Both commands accept the project root and route directory as optional arguments. The defaults are `.` and `src/routes`.

The generator writes `.sprindle/routes.ts` with the runtime `manifest` and the `RouteContract` type. It writes a `$types.d.ts` file under `.sprindle/types/src/routes` for each directory with a route or scope. The generator removes obsolete declarations.

Add these settings to the app's TypeScript configuration.

```json
{
  "compilerOptions": {
    "rootDirs": [".", "./.sprindle/types"]
  },
  "include": ["src/**/*", ".sprindle/routes.ts"]
}
```

In `+scope.ts`, use `import type { ParentScope } from './$types'`. In `+server.ts`, use `import type { Scope } from './$types'`. Pass the type to `forScope`.

Compile the manifest with the app source. Export the manifest file as a package subpath when other packages need the contract. Consumers import `RouteContract` as a type. In each consumer configuration, include the producer root and its `.sprindle/types` directory in `rootDirs` so TypeScript can resolve the same `./$types` imports.

For scripts, import `generateRoutes` and `watchRoutes` from `@southneuhof/sprindle/tooling`. Call `await generateRoutes({ root, routesDir })` to generate once. Call `await watchRoutes({ root, routesDir, onBuild })` to generate and watch. Call `await watcher.close()` on the returned watcher during shutdown.

Use `writeOpenApiFile(filePath, document)` from `@southneuhof/sprindle/tooling` to write a compiled OpenAPI document. It creates the parent directory and replaces the file atomically when the contents change.
