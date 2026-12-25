# Query Builder

Coalesce's query builder (`Model.query()` and `db.table(name)` in `@openagentsinc/coalesce/server`) compiles immutable, Effect-typed query ASTs to parameterized SQL across SQLite, PostgreSQL, and MySQL—with zero raw value interpolation.

## Composable Optional Predicates (`eqIfSome` & `containsIfSome`)

Search and filter endpoints frequently accept optional query parameters (`Option.Option<T>` or `T | undefined`). Instead of imperative `if` branches mutating a builder variable, chain `eqIfSome` and `containsIfSome` (which automatically escapes `%`, `_`, and `\` LIKE wildcards in user input!):

```ts
import { Effect, Option } from "effect"
import { CreditInvoice } from "../models/CreditInvoice.js"

export interface InvoiceFilter {
  readonly accountId: string
  readonly status: Option.Option<"draft" | "paid" | "void">
  readonly search: Option.Option<string>
  readonly minAmountUsdCents: Option.Option<number>
}

export const filterInvoices = (filter: InvoiceFilter) =>
  Effect.gen(function* () {
    return yield* CreditInvoice.query()
      .where("accountId", filter.accountId)
      .eqIfSome("status", filter.status)
      .containsIfSome("id", filter.search)
      .whenSome(filter.minAmountUsdCents, (q, minCents) =>
        q.whereOp("amountUsdCents", ">=", minCents)
      )
      .orderBy("createdAt", "desc")
      .orderBy("id", "desc")
      .limit(50)
      .all()
  })
```

## Row-Level Writer Locks (`forUpdate` & `lockForShare`)

Inside `db.transaction(...)`, `.forUpdate()` (`SELECT ... FOR UPDATE` or `FOR UPDATE SKIP LOCKED` via `.forUpdate({ skipLocked: true })`) and `.lockForShare()` automatically pin execution to the primary writer connection:

```ts
import { Effect } from "effect"
import { Db } from "@openagentsinc/coalesce/server"
import { CreditInvoice } from "../models/CreditInvoice.js"

export const markInvoicePaidOnce = (invoiceId: string) =>
  Effect.gen(function* () {
    const db = yield* Db
    return yield* db.transaction(
      Effect.gen(function* () {
        const invoice = yield* CreditInvoice.query()
          .where("id", invoiceId)
          .forUpdate()
          .firstOrFail()

        if (invoice.status === "paid") {
          return invoice
        }

        return yield* CreditInvoice.update(invoice.id, { status: "paid" })
      })
    )
  })
```

## Semantic Vector Search (`whereVectorSimilarTo`)

On PostgreSQL (`pgvector` `<=>` cosine distance with `HNSW` / `IVFFlat` index pushdown) and local SQLite/in-memory test stores (exact SIMD/Float32 cosine fallback), `whereVectorSimilarTo` accepts either a precomputed `Float32Array` / `ReadonlyArray<number>` vector or raw query text auto-embedded via `PsionicService`:

```ts
import { Effect, Schema } from "effect"
import { Model } from "@openagentsinc/coalesce/server"

export const KnowledgeChunk = Model.define("KnowledgeChunk", {
  schema: Schema.Struct({
    id: Schema.String,
    documentId: Schema.String,
    content: Schema.String,
    embedding: Schema.Array(Schema.Number)
  })
})

export const searchRelevantChunks = (queryText: string) =>
  Effect.gen(function* () {
    return yield* KnowledgeChunk.query()
      .whereVectorSimilarTo("embedding", {
        text: queryText,
        maxDistance: 0.35
      })
      .limit(8)
      .all()
  })
```

When `PsionicService` embeds `queryText` in cloud mode, the embedding request routes strictly through `https://openagents.com/api/v1` (or runs locally on Tier 1/Tier 2 when configured).

## Bulk `insertMany`, `upsert` & Aggregates

```ts
import { Effect } from "effect"
import { CreditInvoice } from "../models/CreditInvoice.js"

export const upsertDraftInvoice = (accountId: string) =>
  Effect.gen(function* () {
    yield* CreditInvoice.query().upsert(
      [
        {
          id: "inv_monthly_2026_12",
          accountId,
          amountUsdCents: 2_500, // $25.00 USD
          status: "draft",
          metadata: { autoReload: true },
          internalAuditHash: null
        }
      ],
      {
        conflictColumns: ["id"],
        updateColumns: ["amountUsdCents", "updatedAt"]
      }
    )

    const totalPaidUsdCents = yield* CreditInvoice.query()
      .where("accountId", accountId)
      .where("status", "paid")
      .sum("amountUsdCents")

    return { totalPaidUsdCents }
  })
```

See [Pagination](./pagination.md) for offset and composite cursor pagination over query builders.
