# Models & Inflector

`Model.define` (`@openagentsinc/effuse/server`) binds an `Effect.Schema` row contract to typed SQL queries, relationships, JSON column operations, and consistent UTC timestamps without hidden active-record globals or implicit lazy-loading traps.

## Deterministic `Inflector` (`english.tsv`)

Table and foreign-key naming in Effuse is backed by a deterministic, bundled English inflection lexicon (`@openagentsinc/effuse/data/english.tsv`, `5,690` bytes, SHA-256 prefix `6629a256c362b3f5...`):

```ts
import { plural, singular, tableName } from "@openagentsinc/effuse/server"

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
import { type DefinedModel, Model } from "@openagentsinc/effuse/server"

export const InvoiceMetadataSchema = Schema.Struct({
  stripeReceiptId: Schema.optional(Schema.String),
  autoReload: Schema.Boolean
})

export const CreditInvoiceSchema = Schema.Struct({
  id: Schema.String,
  accountId: Schema.String,
  amountUsdCents: Schema.Number,
  status: Schema.Literals(["draft", "paid", "void"]),
  metadata: Schema.fromJsonString(InvoiceMetadataSchema),
  internalAuditHash: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

export type CreditInvoiceRow = Schema.Schema.Type<typeof CreditInvoiceSchema>

export const CreditInvoice: DefinedModel<CreditInvoiceRow> = Model.define("CreditInvoice", {
  table: "credit_invoices",
  primaryKey: "id",
  timestamps: true,
  softDeletes: false,
  hidden: ["internalAuditHash"],
  schema: CreditInvoiceSchema
})
```

## Consistent ISO-8601 UTC Timestamps

SQLite, PostgreSQL, and MySQL format `TIMESTAMP` columns differently by default. Effuse normalizes `createdAt`, `updatedAt`, and soft-delete `deletedAt` columns across all three dialects to canonical **ISO-8601 UTC strings** (`"2026-12-25T21:45:12.345Z"`) on both write and decode so cursor pagination, `Effect.Schema` validation, and `EffusePage` SSR props behave identically in SQLite tests and PostgreSQL production.

## Creating, Updating & JSON Path Mutations

```ts
import { Effect } from "effect"
import { CreditInvoice } from "../models/CreditInvoice.js"

export const createAndPayInvoice = (accountId: string) =>
  Effect.gen(function* () {
    const now = new Date().toISOString()
    const created = yield* CreditInvoice.create({
      id: "inv_01JFX9",
      accountId,
      amountUsdCents: 1_000, // $10.00 USD
      status: "draft",
      metadata: { autoReload: false },
      internalAuditHash: null,
      createdAt: now,
      updatedAt: now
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

`Model.toPublic(row)` strips every column listed in `hidden` (such as password hashes, encrypted MFA seeds, or `internalAuditHash`) before passing records into `EffusePage` props or JSON API responses.

See [Model Relationships](./model-relationships.md) for associations and eager loading, and [Query Builder](./queries.md) for composable filtering.
