# Generate route files

At the app root run `pnpm exec sprindle-routes-build` or watch with
`pnpm exec sprindle-routes-dev`. Positional root and routes arguments default
to `.` and `src/routes`. Output is `.sprindle/routes.ts` (`manifest`,
`RouteContract`) and per-directory `.sprindle/types/src/routes/**/$types.d.ts`.
Generation removes obsolete types.

Add `[".", "./.sprindle/types"]` to TypeScript `rootDirs` and include
`src/**/*` and `.sprindle/routes.ts`. Import `ParentScope` for `+scope.ts` and
`Scope` for `+server.ts` from `./$types`; pass to `forScope`. Compile
the manifest with the app. Export its subpath for consumers of the
`RouteContract` type. Add the producer root and its generated types to consumer
`rootDirs`.

From `@southneuhof/sprindle/tooling` call `generateRoutes({ root, routesDir })`
or `watchRoutes({ root, routesDir, onBuild })`. Await `watcher.close()` on
shutdown. `writeOpenApiFile(filePath, document)` creates the parent and
replaces changed content atomically.
