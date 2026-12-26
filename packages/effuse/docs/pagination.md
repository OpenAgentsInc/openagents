# Pagination

Effuse provides both classic offset pagination (`paginate`, `simplePaginate`) and high-throughput **composite row-value `cursorPaginate`** (`pagination.ts` in `@openagentsinc/effuse/server`) whose serialized envelopes plug directly into `EffusePage` props and JSON APIs.

## Why `cursorPaginate` Beats Large `OFFSET` Scans

An `OFFSET 50000 LIMIT 25` query forces PostgreSQL, MySQL, and SQLite to scan and discard `50,000` index entries on every page request, and inserts/deletes mid-feed cause duplicate or skipped rows.

Effuse's `cursorPaginate` compiles deterministic **composite row-value comparisons** backed by a single composite B-tree index (for example `CREATE INDEX idx_invoices_created_id ON credit_invoices (created_at DESC, id DESC)`):

- Descending sort (`createdAt DESC, id DESC`): compiles `(created_at, id) < ($1, $2)`.
- Ascending sort (`createdAt ASC, id ASC`): compiles `(created_at, id) > ($1, $2)`.

Because the tie-breaker primary key (`id`) is always included in the sort tuple, rows sharing an identical millisecond `createdAt` timestamp never skip or loop infinitely.

## Using `cursorPaginate`

Cursors are opaque, base64url-encoded payloads authenticated with an HMAC tag derived from `APP_KEY` and bound to the query's sort signature—tampered or mismatched cursors fail cleanly with `ValidationError` (`422 Unprocessable Content`) instead of producing corrupt SQL.

```ts
import { Effect, Option } from "effect"
import { type CursorPage } from "@openagentsinc/effuse/server"
import { CreditInvoice, type CreditInvoiceRow } from "../models/CreditInvoice.js"

export const listAccountInvoicesCursor = (
  accountId: string,
  cursor: Option.Option<string>
): Effect.Effect<CursorPage<CreditInvoiceRow>, unknown, never> =>
  CreditInvoice.query()
    .where("accountId", accountId)
    .cursorPaginate({
      limit: 25,
      cursor: Option.getOrUndefined(cursor),
      sort: [
        { column: "createdAt", direction: "desc" },
        { column: "id", direction: "desc" }
      ]
    }) as Effect.Effect<CursorPage<CreditInvoiceRow>, unknown, never>
```

### `CursorPage<T>` Envelope Shape

```ts
export interface CursorPageMeta {
  readonly perPage: number
  readonly nextCursor: string | null
  readonly prevCursor: string | null
  readonly hasMore: boolean
}

export interface CursorPage<T> {
  readonly data: ReadonlyArray<T>
  readonly meta: CursorPageMeta
}
```

## Offset Pagination (`paginate` & `simplePaginate`)

Use `paginate` when admin tables require explicit page-number jumps and total counts (`SELECT COUNT(*)`), or `simplePaginate` (`LIMIT perPage + 1`) when you want numbered Next/Previous links without paying for a `COUNT(*)` scan:

```ts
import { CreditInvoice } from "../models/CreditInvoice.js"

export const listAdminInvoicePage = (page: number) =>
  CreditInvoice.query()
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .paginate({
      page,
      perPage: 20
    })

export const listSimpleFeed = (page: number) =>
  CreditInvoice.query()
    .orderBy("createdAt", "desc")
    .simplePaginate({
      page,
      perPage: 20
    })
```

## Partial Reloads in `EffusePage`

Pair `CursorPage<T>` with `EffusePage` partial reloads (`X-Effuse-Partial-Data: chirps,nextCursor`) for instant zero-flicker infinite feeds.

See [Models & Inflector](./models.md) for UTC timestamp normalization and [Resource Handlers & `EffusePage`](./handlers.md) for partial reload headers.
