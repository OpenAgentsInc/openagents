# Factories, Faker & `RefreshDatabase`

Coalesce ships schema-checked model factories (`Factory.define` in `@openagentsinc/coalesce/server`) and isolated database test layers (`DbTestLayer` / `RefreshDatabase` in `@openagentsinc/coalesce/testing`) driven by a **seeded, 100% deterministic `Faker` PRNG**.

## Deterministic `Faker` & `@anomaly/tear` Reproducibility

Random `Math.random()` data in test factories causes non-reproducible CI flakes and breaks `@anomaly/tear` shrinking (`tpbt1_` replay tokens). Coalesce's `Faker` derives every generated ULID, handle, email, paragraph, and USD cent amount from the active test seed (defaulting to a fixed seed in unit tests and binding automatically to Tear's PRNG seed inside `*.pbt.test.ts` and `*.tear.ts`).

## Defining Model Factories (`Factory.define`)

```ts
import { Factory } from "@openagentsinc/coalesce/server"
import { CreditInvoice } from "../../app/models/CreditInvoice.js"

export const CreditInvoiceFactory = Factory.define(CreditInvoice, ({ faker, seq }) => ({
  id: `inv_test_${seq}`,
  accountId: `acct_${faker.alphaNumeric(8)}`,
  amountUsdCents: faker.intBetween(500, 10_000), // $5.00 – $100.00 USD
  status: "draft" as const,
  metadata: { autoReload: false },
  internalAuditHash: null
})).states({
  paid: ({ faker }) => ({
    status: "paid" as const,
    metadata: {
      autoReload: true,
      stripeReceiptId: `rcpt_${faker.alphaNumeric(10)}`
    }
  }),
  voided: () => ({
    status: "void" as const
  })
})
```

## Persisting vs. Building In-Memory Graphs

- `Factory.make()` / `Factory.makeMany(n)`: Validates through `Model.schema` in memory without touching the database.
- `Factory.create()` / `Factory.createMany(n)`: Inserts into `Db` (including parent `.for(...)` and child `.has(...)` associations in topological foreign-key order) and returns hydrated rows.

```ts
import { Effect } from "effect"
import { CreditInvoiceFactory } from "../factories/CreditInvoiceFactory.js"

export const seedAccountBillingHistory = (accountId: string) =>
  Effect.gen(function* () {
    const paidInvoices = yield* CreditInvoiceFactory.state("paid").createMany(3, {
      accountId,
      amountUsdCents: 1_000 // $10.00 USD each
    })
    const draftInvoice = yield* CreditInvoiceFactory.create({
      accountId,
      amountUsdCents: 2_500 // $25.00 USD
    })
    return { paidInvoices, draftInvoice }
  })
```

## Fast Parallel Test Isolation (`DbTestLayer` & `RefreshDatabase`)

`DbTestLayer` (`RefreshDatabase`) boots your schema once per worker (from `database/schema.sql` + pending forward-only migrations) and wraps each test case inside an isolated transaction / savepoint (`SAVEPOINT coalesce_test_case`) that rolls back automatically when the test `Scope` closes—even when application code under test opens nested `db.transaction(...)` blocks!

```ts
import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { DbTestLayer } from "@openagentsinc/coalesce/testing"
import { CreditInvoice } from "../app/models/CreditInvoice.js"
import { seedAccountBillingHistory } from "./helpers/billingSeed.js"

describe("CreditInvoice persistence", () => {
  it("isolates writes per test with RefreshDatabase", () =>
    Effect.gen(function* () {
      yield* seedAccountBillingHistory("acct_alpha")
      const rows = yield* CreditInvoice.query().where("accountId", "acct_alpha").all()
      expect(rows).toHaveLength(4)
    }).pipe(
      Effect.provide(DbTestLayer({ migrations: [] })),
      Effect.runPromise
    ))
})
```

Run the identical suite against in-memory SQLite locally (`< 20 ms`) and live Docker PostgreSQL (`pgvector:pg18`) + MySQL (`mysql:8.4`) in CI by setting `TEST_DATABASE_URL`.

See [Testing with Tear & SimClock](./testing.md) for combining `DbTestLayer` with `DbGates` storage fault injection and stateful model tests.
