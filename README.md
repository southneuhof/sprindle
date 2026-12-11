# Sprindle

Sprindle registers file routes on a Hono app. Route scopes share context, access checks, and resource configuration.

## Add a route

Create `src/routes/health/+server.ts`.

```ts
import { defineRoute } from '@southneuhof/sprindle'

export const GET = defineRoute({ action: () => ({ ok: true }) })
```

For a workspace checkout, run `pnpm --filter @southneuhof/sprindle build` at the workspace root. Then run `pnpm exec sprindle-routes-build` at the app package root.

Add this code to `src/app.ts`.

```ts
import { Hono } from 'hono'
import { installSprindle, sprindleNotFound, sprindleOnError } from '@southneuhof/sprindle/hono'
import { manifest } from '../.sprindle/routes.js'

const app = new Hono()
app.onError(sprindleOnError)
app.notFound(sprindleNotFound)
installSprindle(app, manifest)

export { app }
```

Call `GET /health` to get `{"ok":true}`. Use `generateOpenApi(manifest, { title: 'Example API', version: '1.0.0' })` from `@southneuhof/sprindle` to get an OpenAPI 3.1 document.

- [Route and scope reference](docs/reference.md)
- [PostgreSQL resource recipe](docs/recipes.md)
- [Route generation and TypeScript configuration](docs/file-routing-tooling.md)
