# Models & Inflector

`Model.define` (`@openagentsinc/coalesce/server`) binds an `Effect.Schema` row contract to typed SQL queries, relationships, JSON column operations, and consistent UTC timestamps without hidden active-record globals or lazy-loading traps.

## Deterministic `Inflector` (`english.tsv`)

Table and foreign-key naming in Coalesce is backed by a deterministic, pinned English inflection lexicon (`runtime/local/coalesce/english.tsv`, `5,690` bytes, SHA-256 prefix `6629a256c362b3f5...`) shared 1:1 across TypeScript and Coax:

```ts
import { plural, singular, tableName } from "@openagentsinc/coalesce/server"

const p1 = plural("person") // "people"
const p2 = plural("analysis") // "analyses"
const s1 = singular("criteria") // "criterion"
const t1 = tableName("CreditInvoice") // "credit_invoices"
const t2 = tableName("ApiAccessToken") // "api_access_tokens"

void [p1, p2, s1, t1, t2]
```

Override convention when binding legacy tables by passing an explicit `table: "custom_table"` to `Model.define`.

## Defining a Model (`Model.define`)

```ts
import { Schema } from "effect"
import { Model } from "@openagentsinc/coalesce/server"

export const InvoiceMetadataSchema = Schema.Struct({
  stripeReceiptId: Schema.optional(Schema.String),
  autoReload: Schema.Boolean
})

export const CreditInvoice = Model.define("CreditInvoice", {
  // Optional: defaults to tableName("CreditInvoice") === "credit_invoices"
  table: "credit_invoices",
  primaryKey: "id",
  timestamps: true,
  softDeletes: false,
  hidden: ["internalAuditHash"],
  schema: Schema.Struct({
    id: Schema.String,
    accountId: Schema.String,
    amountUsdCents: Schema.Number,
    status: Schema.Literals(["draft", "paid", "void"]),
    metadata: Schema.parseJson(InvoiceMetadataSchema),
    internalAuditHash: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
    updatedAt: Schema.String
  })
})

export type CreditInvoiceRow = Model.Row<typeof CreditInvoice>
```

## Consistent ISO-8601 UTC Timestamps

SQLite, PostgreSQL, and MySQL format `TIMESTAMP` columns differently by default. Coalesce normalizes `createdAt`, `updatedAt`, and soft-delete `deletedAt` columns across all three dialects to canonical **ISO-8601 UTC strings** (`"2026-12-25T21:45:12.345Z"`) on both write and decode so cursor pagination, `Effect.Schema` validation, and `CoalescePage` SSR props behave identically in SQLite tests and PostgreSQL production.

## Creating, Updating & JSON Path Mutations

```ts
import { Effect } from "effect"
import { CreditInvoice } from "../models/CreditInvoice.js"

export const createAndPayInvoice = (accountId: string) =>
  Effect.gen(function* () {
    const created = yield* CreditInvoice.create({
      id: "inv_01JFX9",
      accountId,
      amountUsdCents: 1_000, // $10.00 USD
      status: "draft",
      metadata: { autoReload: false },
      internalAuditHash: null
    })

    // Atomic dialect-translated JSON path update (json_set / jsonb_set / JSON_SET)
    yield* CreditInvoice.query()
      .where("id", created.id)
      .updateJsonPath("metadata", "$.stripeReceiptId", "rcpt_9981")

    // Writer-pinned reload bypassing read replicas
    const refreshed = yield* CreditInvoice.fresh(created.id)
    return refreshed
  })
```

## Writer-Pinned `fresh()` and `refresh()`

Calling `Model.fresh(id)` or `Model.refresh(instance)` **always routes to the primary writer connection**, even immediately before any write has occurred in the current fiber, ensuring lock checks and post-webhook state reads never observe stale read-replica data.

## Serialization & `hidden` Columns

`Model.toPublic(row)` strips every column listed in `hidden` (such as password hashes, encrypted MFA seeds, or `internalAuditHash`) before passing records into `CoalescePage` props or JSON API responses.

See [Model Relationships](./model-relationships.md) for associations and eager loading, and [Query Builder](./queries.md) for composable filtering.
