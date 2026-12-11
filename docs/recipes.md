# PostgreSQL resources

Define the table and its entity in `src/routes/items/item.entity.ts`.

```ts
import { pgTable, text } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { defineEntity } from '@southneuhof/sprindle/entity'

export const items = pgTable('items', {
  id: text().primaryKey(),
  label: text().notNull(),
})

const write = z.object({ label: z.string().min(1) })

export const item = defineEntity('items', {
  table: items,
  schemas: {
    create: write.extend({ id: z.string().min(1) }),
    update: write.partial(),
    select: write.extend({ id: z.string() }),
  },
})
```

Attach the entity to the scope in `src/routes/items/+scope.ts`.

```ts
import { forScope } from '@southneuhof/sprindle'
import type { ParentScope } from './$types'
import { item, items } from './item.entity.js'

export default forScope<ParentScope>().defineScope({
  entity: item,
  read: { searchColumns: [items.label] },
})
```

Export the collection routes in `src/routes/items/+server.ts`.

```ts
import { forScope } from '@southneuhof/sprindle'
import type { Scope } from './$types'

const { list, create } = forScope<Scope>()
export const GET = list()
export const POST = create()
```

Export the record routes in `src/routes/items/[id]/+server.ts`.

```ts
import { forScope } from '@southneuhof/sprindle'
import type { Scope } from './$types'

const { detail, update, deleteRoute } = forScope<Scope>()
export const GET = detail()
export const PATCH = update()
export const DELETE = deleteRoute()
```

Pass the app's Drizzle database to the adapter when you install the manifest.

```ts
import { installSprindle } from '@southneuhof/sprindle/hono'
import { pgAdapter } from '@southneuhof/sprindle/pg'

installSprindle(app, manifest, { adapter: pgAdapter(db) })
```

Use `pgResource(db, item)` to get operations for a single entity. Set `read.orderBy` on the scope to order results from the parsed query. The adapter adds the primary key to the order to break ties. For a composite key, supply `read.keyWhere` to map the route parameter to the key columns.

Use a database connection that can start a transaction to read the page and total from one repeatable-read snapshot. For writes through the adapter, fields in `state.values` take precedence over matching client fields. Set those fields in `dataWrite` or a `before` hook.
