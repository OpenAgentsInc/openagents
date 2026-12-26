# Services & Layers

Effuse is built on **Effect `4.2.0`** dependency injection (`Context.Service` + `Layer`). Application services never rely on mutable process singletons, global static facades, or implicit thread-local state.

## Defining Domain Services (`Context.Service` & `Layer`)

Declare service contracts with `Context.Service` and build live or test implementations with `Layer.sync`, `Layer.effect`, or `Layer.scoped`. Every required capability appears explicitly in the `R` channel of `Effect.Effect<A, E, R>` so missing bindings fail at TypeScript compile time rather than in production traffic.

```ts
import { Context, Effect, Layer, Schema } from "effect"

export class CreditLedgerError extends Schema.TaggedError<CreditLedgerError>()(
  "CreditLedgerError",
  {
    code: Schema.Literals(["insufficient_credits", "invalid_amount"]),
    message: Schema.String
  }
) {}

export interface CreditLedgerShape {
  readonly getBalanceUsdCents: (accountId: string) => Effect.Effect<number, CreditLedgerError>
  readonly debitUsdCents: (
    accountId: string,
    cents: number
  ) => Effect.Effect<{ readonly remainingUsdCents: number }, CreditLedgerError>
}

export class CreditLedger extends Context.Service<CreditLedger, CreditLedgerShape>()(
  "app/services/CreditLedger"
) {}

export const CreditLedgerMemoryLive: Layer.Layer<CreditLedger> = Layer.sync(
  CreditLedger,
  () => {
    const balances = new Map<string, number>([["acct_1", 1_000]]) // $10.00 USD
    return CreditLedger.of({
      getBalanceUsdCents: (accountId) =>
        Effect.succeed(balances.get(accountId) ?? 0),
      debitUsdCents: Effect.fn("CreditLedger.debitUsdCents")(function* (accountId, cents) {
        if (cents <= 0) {
          return yield* new CreditLedgerError({
            code: "invalid_amount",
            message: "Debit amount must be positive."
          })
        }
        const current = balances.get(accountId) ?? 0
        if (current < cents) {
          return yield* new CreditLedgerError({
            code: "insufficient_credits",
            message: "Account has insufficient USD credits."
          })
        }
        const remainingUsdCents = current - cents
        balances.set(accountId, remainingUsdCents)
        return { remainingUsdCents }
      })
    })
  }
)
```

## Composing Services Acyclically (`Layer.provide` & `Layer.provideMerge`)

Build higher-level action services from lower-level Effuse infrastructure (`Db`, `Queue`, `Mail`, `Cache`, `Telemetry`) using `Layer.effect` and wire them into `EffuseApp.define({ layer })` or `app.withLayer(...)`:

```ts
import { Context, Effect, Layer } from "effect"
import { EffuseApp, EffuseResponse, Telemetry } from "@openagentsinc/effuse/server"
import { CreditLedger, CreditLedgerMemoryLive } from "./CreditLedger.js"

export interface PurchaseActionShape {
  readonly chargeSeat: (accountId: string) => Effect.Effect<{ readonly remainingUsdCents: number }, unknown>
}

export class PurchaseAction extends Context.Service<PurchaseAction, PurchaseActionShape>()(
  "app/actions/PurchaseAction"
) {}

export const PurchaseActionLive = Layer.effect(
  PurchaseAction,
  Effect.gen(function* () {
    const ledger = yield* CreditLedger
    const telemetry = yield* Telemetry

    return PurchaseAction.of({
      chargeSeat: Effect.fn("PurchaseAction.chargeSeat")(function* (accountId) {
        const result = yield* ledger.debitUsdCents(accountId, 500) // $5.00 USD
        yield* telemetry.emit({
          event: "billing.seat_charged",
          action: "PurchaseAction.chargeSeat",
          id: accountId
        })
        return result
      })
    })
  })
)

const AppDomainLayer = PurchaseActionLive.pipe(
  Layer.provideMerge(CreditLedgerMemoryLive)
)

export const app = EffuseApp.define({
  name: "billing-service",
  routes: (router) => {
    router.post("/accounts/{account}/seats", (ctx) =>
      Effect.gen(function* () {
        const action = yield* PurchaseAction
        const receipt = yield* action.chargeSeat(ctx.params["account"] ?? "")
        return EffuseResponse.json(receipt)
      })
    )
  }
}).withLayer(AppDomainLayer)
```

## Scoped Resource Lifecycle (`Layer.scoped`)

When a custom service manages sockets, worker pools, or file descriptors, construct it with `Layer.scoped` and `Effect.acquireRelease`. Effuse guarantees finalizers run in reverse topological acquisition order during `SERVER_SHUTDOWN_TIMEOUT` drain or at the end of a `vitest` test scope.

See [Testing with Subsystem Layers & `VirtualClock`](./testing.md) for swapping live layers with deterministic fakes in tests.
