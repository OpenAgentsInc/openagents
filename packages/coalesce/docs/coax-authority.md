# `#authority` Coax & `Effect-in-Coax`

Coalesce pairs TypeScript Effect `4.2.0` orchestration with **`#authority` Coax** (`runtime/local/coalesce/*.coax`) compiled to standalone **C11** across iOS, Android JNI, macOS, and Linux. Every admission gate—RPC allowlists, `CSHM` binary bounds, mobile Jetsam headroom, `OA3E` post-quantum framing, and `PMU1` OTA slot selection—lives in mutation-verified Coax.

## `#authority` & `0` Surviving Mutants

Files marked `#authority;` enforce strict compile-time and mutation-testing discipline:

1. **Checked Arithmetic & Bounded Control Flow:** Unchecked integer casts, unbounded recursion, and ambient mutable globals are rejected by `./vendor/coax/coax/bin/coax check`.
2. **`0` Surviving Mutants:** Every touched `#authority` procedure must pass `./vendor/coax/coax/bin/coax mutate FILE --changed origin/main --jobs 4` with `0` surviving mutants, backed by `#test` and `#forall` property suites.
3. **`<= 256 KiB` Thread Stack Safety:** Background C11 worker threads on iOS (`pthread` secondary stack `512 KiB`) and Android JNI keep stack frames `<= 256 KiB` (`MHP_MAX_BG_DRAIN_MS = 150` ms), allocating bulk tensor/slab scratch buffers in arena-managed `Slab` memory instead of stack arrays.

```coax
#authority;

MHP_MIN_JETSAM_FLOOR_BYTES :: 402653184;
MHP_DEFAULT_RESERVE_BYTES  :: 268435456;

admit_jetsam_budget :: (avail_bytes: i64, thermal_state: i64) -> i64 #pure {
  if thermal_state < 0 || thermal_state >= 2 {
    return 0;
  }
  if avail_bytes < MHP_MIN_JETSAM_FLOOR_BYTES {
    return 0;
  }
  cap := (avail_bytes * 45) / 100;
  if cap <= MHP_DEFAULT_RESERVE_BYTES {
    return 0;
  }
  return cap - MHP_DEFAULT_RESERVE_BYTES;
}

#test "admit_jetsam_budget rejects serious thermal state and low headroom" {
  #assert admit_jetsam_budget(2147483648, 2) == 0;
  #assert admit_jetsam_budget(268435456, 0) == 0;
  #assert admit_jetsam_budget(2147483648, 0) > 0;
}
```

## `Effect-in-Coax` (`#service`, `#layer`, `#provide`) & Root `Grant { via }`

Native Coax subsystems mirror Effect `4.2.0` `Context.Service` and `Layer` composition at compile time via `#service`, `#layer`, and `#provide`—eliminating virtual-dispatch overhead in C11 while keeping fakeable seams for deterministic simulation.

On the TypeScript boundary, `CoalesceApp.define` and `CoalesceHostPort` enforce root-only transitive capability grants (`CoalesceCapabilityGrant`):

```ts
import {
  type CoalesceCapabilityGrant,
  requireCapabilityGrant
} from "@openagentsinc/coalesce"

export const ROOT_GRANTS: ReadonlyArray<CoalesceCapabilityGrant> = [
  {
    via: ["bootstrap/app.ts", "VoiceCallController"],
    capabilities: ["voice.startDuplex", "voice.stopDuplex", "gpu.surface.set"]
  }
]

// Succeeds for exact granted call chain; fails with E0618 ("capability_ungranted") otherwise:
export const checkStartDuplex = requireCapabilityGrant(
  ROOT_GRANTS,
  ["bootstrap/app.ts", "VoiceCallController"],
  "voice.startDuplex"
)
```

## Verifying `#persisted` Schema Compatibility (`verifyCoaxPersistedCompat`)

Alongside Effuse's forward-only SQL migrations ([Forward-Only Migrations](../../effuse/docs/migrations.md)), Coalesce provides `verifyCoaxPersistedCompat` (`@openagentsinc/coalesce/server`) to verify `.coax` `#persisted` struct compatibility against a committed `.surface` baseline before deploying:

```ts
import { verifyCoaxPersistedCompat } from "@openagentsinc/coalesce/server"

export const checkPersistedCoaxEvolution = verifyCoaxPersistedCompat({
  baselineSurfacePath: "protocols/coalesce-persisted.surface",
  candidateCoaxPath: "runtime/local/coalesce/coalesce-core.coax"
})
```

## `OA3E` v3 Post-Quantum E2EE Transport

Paired workstation links (`Mode 1` `PairedHost` via `hosts.race` and `transport.request`) are guarded by `runtime/local/coalesce/oa3e-transport.coax`:
- Hybrid **`X25519 + ML-KEM-768`** post-quantum key agreement with authenticated AEAD framing (`oa3eVersion: 3`).
- Rejects Unicode Bidi override/isolate host-label spoofing (`U+061C`, `U+200E..200F`, `U+202A..202E`, `U+2066..2069`) and URL credential (`@` / `\`) tricks.
- Enforces a **64-packet sliding anti-replay sequence window** (`coalesce_admit_replay_seq`).

See [Native Host Bridge](./native-bridge.md) and [`PMU1` Signed OTA](./ota-pmu1.md) for host bridge and bundle admission contracts.
