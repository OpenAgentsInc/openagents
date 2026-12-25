# Services, Layers & Effect-in-Coax

Coalesce is built on a **Dual-Effect** dependency-injection model: **Effect 4.2.0** (`Context.Service` + `Layer`) in TypeScript and **Effect-in-Coax** (`#service`, `#layer`, `#provide`) in compiled C11/WASM/GPU code. Neither layer ever uses mutable process singletons, global facades, or implicit thread-local state.

## TypeScript Services with Effect 4.2.0 (`Context.Service` & `Layer`)

Declare application services with `Context.Service` and construct implementations with `Layer.effect` or `Layer.scoped`. Dependencies appear explicitly in the `R` type parameter of `Effect.Effect<A, E, R>` so missing bindings fail at `tsc` / `effect-tsgo` compile time rather than at runtime.

```ts
import { Context, Effect, Layer, Schema } from "effect"

export class CreditLedgerError extends Schema.TaggedError<CreditLedgerError>()(
  "CreditLedgerError",
  {
    code: Schema.Literals(["insufficient_credits", "invalid_amount"]),
    message: Schema.String
  }
) {}

export interface CreditLedgerApi {
  readonly getBalanceUsdCents: (accountId: string) => Effect.Effect<number, CreditLedgerError>
  readonly debitUsdCents: (
    accountId: string,
    cents: number
  ) => Effect.Effect<{ readonly remainingUsdCents: number }, CreditLedgerError>
}

export class CreditLedger extends Context.Service<CreditLedger, CreditLedgerApi>()(
  "@app/CreditLedger"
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

Provide custom `Layer`s to `CoalesceApp.define` or swap them one-for-one in tests with `Effect.provide(CreditLedgerMemoryLive)`—with zero monkey-patching or container resets.

## Native Services with `Effect-in-Coax` (`#service`, `#layer`, `#provide`)

For cryptographic admission, zero-allocation audio/GPU pipelines, and `24 MB` mobile extensions (`runtime/local/coalesce/`), **Effect-in-Coax** (`vendor/coax` `0.54.2+`) compiles the same capability-row architecture directly to zero-GC C11 and WASM:

- **`#service`:** Declares signature-checked domain capability interfaces tracked alongside built-in `#effects(reads, writes, traps, foreign, clock)`. Missing capabilities produce shortest-call-path compiler diagnostics (`E0958`, `E0963`).
- **`#layer` & `#provide(...)`:** Monomorphizes service implementations at compile time with topological `init` ordering and reverse LIFO `deinit` teardown—zero vtables and zero heap closures.
- **`#fails(E)` + `#transaction`:** Combines unboxed typed error sums (`?` / `try`) with automatic in-memory state rollback when an error exits a `#transaction` block.
- **`#must_consume` & `#budget`:** Enforces linear resource consumption (such as GPU tickets or key-zeroization leases) and compile-time `#budget(heap_allocs = 0, copies = 0, stack_bytes = 262144)` proofs.

```coax
#authority;

ErrQuota :: struct { requested: s64; limit: s64; }

FrameLease :: struct #must_consume {
  slot_id: u32;
  epoch: u32;
}

Clock :: #service {
  now_ms :: () -> s64 #effects(Clock);
};

GpuLedger :: #service {
  acquire :: (slot_id: u32) -> FrameLease #must_consume #effects(Clock, GpuLedger);
  retire :: (consume lease: FrameLease) -> u32 #effects(GpuLedger);
};

SimClock :: #layer Clock {
  now_ms :: () -> s64 #pure {
    return 1735041600000;
  }
};

SimGpuLedger :: #layer GpuLedger {
  next_epoch: u32;
  acquire :: (slot_id: u32) -> FrameLease #must_consume #effects(reads, writes, traps, Clock) {
    _ = Clock.now_ms();
    next_epoch += 1;
    return FrameLease.{ slot_id = slot_id, epoch = next_epoch };
  }
  retire :: (consume lease: FrameLease) -> u32 #pure {
    return lease.epoch;
  }
};

reserve_budget :: (bal: [] s64, cost: s64, limit: s64) -> s64
  #fails(ErrQuota)
  #effects(reads, writes, traps)
  #budget(heap_allocs = 0, copies = 0, stack_bytes = 262144)
{
  #transaction {
    bal[0] += cost;
    if bal[0] > limit {
      return err(ErrQuota.{ requested = bal[0], limit = limit });
    }
  }
  return ok(limit - bal[0]);
}

#test "topological #provide and transactional rollback" #budget(heap_allocs = 0, copies = 0, stack_bytes = 262144) {
  #provide(SimGpuLedger, SimClock) {
    lease := GpuLedger.acquire(1);
    ep := GpuLedger.retire(lease);
    #assert ep == 1;
  }
  state := [1]s64.[10];
  committed := reserve_budget(state[..], 5, 20);
  #assert !is_err(committed) && state[0] == 15;
  refused := reserve_budget(state[..], 25, 20);
  #assert is_err(refused) && state[0] == 15;
}
```

## Root-Only Transitive Capability Grants (`Grant { via }`)

Sub-packages and UI surfaces default to zero native host capabilities. Sensitive operations (`camera`, `auth.passkeyPrf`, `zealot.download`, `gpu.surface.set`) must be granted explicitly at the application root with an exact call-chain `via` path (`E0618` on mismatch):

```ts
import {
  requireCapabilityGrant,
  verifyCapabilityGrantChain,
  type CoalesceCapabilityGrant
} from "@openagentsinc/coalesce"

const rootGrants: ReadonlyArray<CoalesceCapabilityGrant> = [
  {
    via: ["app", "voiceHud"],
    capabilities: ["voice.startDuplex", "voice.stopDuplex", "gpu.surface.set"]
  }
]

const allowed = verifyCapabilityGrantChain(rootGrants, ["app", "voiceHud"], "voice.startDuplex") // true
const checkEffect = requireCapabilityGrant(rootGrants, ["app", "voiceHud"], "gpu.surface.set")
void allowed
void checkEffect
```

See [Native Host Bridge](./native-bridge.md) for the full 49-RPC capability registry and [Testing](./testing.md) for deterministic `*TestLayer` fakes.
