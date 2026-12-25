# Native Host Bridge & OTA

`@openagentsinc/coalesce` bridges Effect v4 UI surfaces to iOS (`Swift 6`), Android (`Kotlin 2` + NDK C11), and Electron Desktop hosts over a **Dual-Plane Architecture** verified by `#authority` Coax (`runtime/local/coalesce/`).

## Plane 1: Schema-Typed Control Plane (`CoalesceHostPort`)

`CoalesceHostPort` admits **exact 49 schema-typed RPC methods** (`COALESCE_CONTROL_RPC_METHODS`):

| Namespace | Admitted RPC Methods |
| --- | --- |
| `boot` / `core` | `boot.getInitSnapshot`, `boot.markInteractive`, `core.ping` |
| `hosts` / `pair` | `hosts.list`, `hosts.previewPair`, `hosts.redeemPair`, `hosts.remove`, `hosts.race`, `hosts.diagnose`, `hosts.discoverLan`, `pair.scanQr`, `pair.openNative` |
| `transport` | `transport.request`, `transport.openSse`, `transport.closeSse` |
| `auth` | `auth.startOAuthPkce`, `auth.passkeyPrf`, `auth.cloudVault` |
| `ota` | `ota.getStatus`, `ota.checkAndStage`, `ota.applyStaged` |
| `zealot` | `zealot.getStatus`, `zealot.download`, `zealot.load`, `zealot.unload`, `zealot.deleteModel`, `zealot.probe`, `zealot.runBench` |
| `voice` | `voice.startDuplex`, `voice.stopDuplex`, `voice.getStatus`, `voice.prepareModel`, `voice.deleteModel`, `voice.dictationStart`, `voice.dictationFinish`, `voice.dictationCancel`, `voice.setVocabulary` |
| `media` / `share` / `preview` | `media.pickAttachments`, `media.listRecentPhotos`, `media.pickRecentPhoto`, `share.drainPending`, `preview.open`, `preview.close` |
| `device` / `gpu` / `search` / `liveActivity` | `device.haptic`, `device.openExternalUrl`, `device.shareFile`, `gpu.surface.set`, `search.fuzzyRank`, `liveActivity.update` |

Any unlisted RPC fails before bridge serialization with `CoalesceHostPortError({ code: "unadmitted_rpc" })`. Sensitive RPCs additionally require a matching root `CoalesceCapabilityGrant` (`via` hop chain -> `"capability_ungranted"` / `E0618` on mismatch).

## Plane 2: Zero-Copy Binary Slots (`CoalesceBinaryPort` & `CSHM`)

Bulk tensors, `16 kHz` PCM audio rings, and packed `<GpuCanvas>` instance buffers never cross JSON/Base64 `postMessage`. Native Coax/Psionic writes a **32-byte little-endian `CoalesceShmHeader` (`"CSHM"`, `oa.coalesce.shm.v1`, max `64 MiB`)** into a generation-fenced shared slot:

- **iOS `WKURLSchemeHandler`:** `psionic://shm/<slotId>?gen=<u64>`
- **Android `WebViewAssetLoader`:** `https://appassets.psionic.openagents.com/__shm/<slotId>?gen=<u64>`
- **Electron Desktop IPC:** `window.OpenAgentsDesktop.coalesce.readBinarySlot(slotId, expectedGen)`

| Byte Offset | Field | Type | Description |
| --- | --- | --- | --- |
| `0..3` | `magic` | `[4]u8` | `"CSHM"` (`0x43, 0x53, 0x48, 0x4D`) |
| `4..5` | `version` | `u16` | `1` (`CSHM_VERSION`) |
| `6` | `dtype` | `u8` | `0=U8`, `1=I16`, `2=F16`, `3=F32`, `4=I32`, `5=U32` |
| `7` | `flags` | `u8` | Bitmask: `1=READONLY_MMAP`, `2=GPU_SHARED`, `4=PAYLOAD_CRC` |
| `8..15` | `generation` | `u64` | Monotonic fence rejecting torn/evicted reads (`stale_generation`) |
| `16..19` | `byteLength` | `u32` | Payload byte count (`<= 67,108,864` B, aligned to `dtype` stride) |
| `20..23` | `fnv1a32` | `u32` | FNV-1a-32 payload integrity checksum when `CSHM_FLAG_PAYLOAD_CRC` set |
| `24..31` | `dim0`, `dim1` | `2 x u32` | Optional 2D tensor/matrix shape metadata |

```ts
import { Effect } from "effect"
import {
  CSHM_DTYPE_F32,
  CSHM_FLAG_PAYLOAD_CRC,
  CoalesceBinaryPort,
  CoalesceHostPort
} from "@openagentsinc/coalesce"

export const pingHostAndReadWaveformSlot = Effect.gen(function* () {
  const host = yield* CoalesceHostPort
  const pong = yield* host.invoke("core.ping", {})

  const binary = yield* CoalesceBinaryPort
  const snapshot = yield* binary.readSlot("voice.vad.bars", 1n)
  const bars = new Float32Array(snapshot.buffer)

  void CSHM_DTYPE_F32
  void CSHM_FLAG_PAYLOAD_CRC
  return { pong, generation: snapshot.generation, barCount: bars.length }
})
```

## `OA3E` v3 Post-Quantum Transport Admission

Remote workstation links (`hosts.race` / `transport.request`) are guarded by `runtime/local/coalesce/oa3e-transport.coax`:
- Hybrid **`X25519 + ML-KEM-768`** key agreement with AEAD framing (`OA3E` wire version `3`).
- Rejects Unicode Bidi override/isolate host-label spoofing (`U+061C`, `U+200E..200F`, `U+202A..202E`, `U+2066..2069`) and credentials-in-URL (`@` / `\`) tricks.
- Enforces a **64-packet sliding anti-replay sequence window** (`coalesce_admit_replay_seq`).

## `PSB1` Continuation Snapshots & `PMU1` 2-Strike OTA

Over-the-air JS/CSS/WGSL updates (`runtime/local/coalesce/ota-pmu1.coax`) obey strict App Store / Play Store rules (rejecting Mach-O, ELF, DEX, and `.wasm` native binaries at staging time and verifying pinned Ed25519 release signatures):

1. **Safe-Boundary Handoff (`PSB1`):** Updates never interrupt active voice calls, streaming turns, or unsaved diffs. At a quiet boundary, Coalesce packs `CoalesceContinuationState` (`composerDraft`, `scrollOffsetPt`, `isFollowingTail`, `activeSessionId`, `runtimeFingerprint`, `schemaWatermark`) into a **16-byte `"PSB1"` FNV-1a-64 header** (`encodePsb1Snapshot` / `decodePsb1Snapshot`) so the reloaded bundle restores composer text and scroll position seamlessly.
2. **2-Strike Automatic Rollback (`OTA_HEALTH_WINDOW_MS = 30_000`):** After booting `STAGED_OTA`, the bundle must call `boot.markInteractive` with `0` WGSL shader compilation errors within `30,000` ms. Two consecutive boot or shader failures (`OTA_MAX_QUARANTINE_STRIKES = 2`) permanently quarantine that generation and roll back to the previous healthy slot (`ACTIVE_OTA` or `EMBEDDED`).

Run `coalesce bridge:check` in CI to verify `1:1` RPC parity across TypeScript, Coax C11, Swift, and Kotlin.
