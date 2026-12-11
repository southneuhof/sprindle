# Sprindle

Sprindle installs typed file routes and inherited scopes on Hono.

Export `GET = defineRoute({ action: () => ({ ok: true }) })` from
`src/routes/health/+server.ts`. Import `defineRoute` from
`@southneuhof/sprindle`. Build the workspace package with
`pnpm --filter @southneuhof/sprindle build`. Run `pnpm exec sprindle-routes-build`
from the app root.

Import `manifest` from `../.sprindle/routes.js`. Use `installSprindle(app, manifest)`,
`app.onError(sprindleOnError)`, and `app.notFound(sprindleNotFound)` with
helpers from `@southneuhof/sprindle/hono`. `GET /health` returns `{ ok: true }`.
Use `compileOpenApi(manifest, { title, version })` for OpenAPI 3.1.

[Reference](docs/reference.md) · [PostgreSQL recipe](docs/recipes.md) · [Tooling](docs/file-routing-tooling.md)
