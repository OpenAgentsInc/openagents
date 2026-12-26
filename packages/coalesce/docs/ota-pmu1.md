# `PMU1` Signed OTA & `PSB1` State Handoff

Coalesce ships instant over-the-air updates for pure interpreted web and GPU assets (`.js`, `.mjs`, `.css`, `.html`, `.json`, `.wgsl`, `.coaxscene`, `.woff2`) via **`PMU1` (`oa.psionic.mobile.pmu1.v1`)** while strictly enforcing Apple App Store and Google Play Store native code rules.

## Binary-Magic & Extension Admission Gate

Both `coalesce ota:sign` and the on-device `OtaSupervisorEngine` (`runtime/local/coalesce/ota-pmu1.coax`) reject native or executable code before staging:

- **Forbidden Extensions:** `.wasm`, `.dylib`, `.so`, `.dex`, `.jar`, `.framework`, `.xcframework`, `.appex`, `.apk`, `.metallib` (`isAdmittedOtaAssetPath`).
- **Forbidden Binary Magic:** WebAssembly (`\0asm`), ELF (`\x7fELF`), 32/64/Fat Mach-O (`0xfeedfacf` / `0xcafebabe`), and Android DEX (`dex\n`) (`hasExecutableBinaryMagic`).
- **Pinned Ed25519 + Content-Addressed `zstd`:** Every file is compressed into `cas/<sha256>.zst`, listed deterministically in `pmu1-manifest-v1`, bound to the 64-hex `runtimeFingerprint`, and signed with Ed25519 (`coalesce ota:sign`).

## Safe-Boundary Handoff via `PSB1` Continuation Snapshots

`canApplySafeBoundaryOta` never interrupts active voice duplex calls, streaming turns, pending tool approvals, or unsaved composer drafts. At a quiet boundary, Coalesce encodes `CoalesceContinuationState` into a **16-byte `"PSB1"` FNV-1a-64 binary envelope** (`encodePsb1Snapshot` / `decodePsb1Snapshot`) so the new bundle restores draft text, scroll position, and active session cursor seamlessly:

```ts
import {
  canApplySafeBoundaryOta,
  decodePsb1Snapshot,
  encodePsb1Snapshot
} from "@openagentsinc/coalesce"
import { Effect } from "effect"

export const stageSafeReloadHandoff = (runtimeFingerprint: string) =>
  Effect.gen(function* () {
    const snapshotBytes = encodePsb1Snapshot({
      schemaVersion: 1,
      runtimeFingerprint,
      activeSessionId: "sess_42",
      composerDraft: "Preserve draft across PMU1 reload",
      scrollOffsetPt: 360,
      isFollowingTail: true
    })

    const safeToApply = canApplySafeBoundaryOta({
      voiceActive: false,
      turnActive: false,
      approvalPending: false,
      hasUnsentDraft: true,
      psb1SnapshotPersisted: snapshotBytes.byteLength > 16
    })

    const restored = yield* decodePsb1Snapshot(snapshotBytes, runtimeFingerprint)
    return { safeToApply, restoredDraft: restored.composerDraft }
  })
```

## 2-Strike `30 s` Watchdog & WGSL Compilation Rollback

`makeOtaSupervisorEngine` manages three slots (`embedded`, `active_ota`, `staged_ota`):

1. When `staged_ota` boots on launch (`selectPmu1BootSlot`), a `30,000 ms` health window (`OTA_HEALTH_WINDOW_MS`) starts.
2. To promote `staged_ota` -> `active_ota`, the bundle must call `markInteractive` **and** report clean WGSL shader compilation (`reportWgslCompilation({ ok: true })`) whenever `.wgsl` or `.coaxscene` assets are present.
3. Any boot timeout (`expireWatchdog`) or WGSL shader compile failure increments `stagedStrikes` and rolls back immediately to `active_ota` (or `embedded`). On strike `2` (`OTA_MAX_QUARANTINE_STRIKES = 2`), the broken generation and shader digest are permanently quarantined until a newer generation is published.

See [Testing Coalesce Apps](./testing-coalesce.md) for `@anomaly/tear` model tests over `makeOtaSupervisorEngine`.
