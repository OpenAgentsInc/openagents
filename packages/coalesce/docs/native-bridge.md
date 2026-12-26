# Native Host Bridge (`CoalesceHostPort` & `CSHM`)

`@openagentsinc/coalesce` bridges Effect `4.2.0` UI surfaces to iOS (`Swift 6`), Android (`Kotlin 2` + NDK C11), and Electron Desktop hosts over a **Dual-Plane Architecture** verified by `#authority` Coax (`runtime/local/coalesce/`).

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

- **iOS `WKURLSchemeHandler`:** `psionic://shm/<slotId>?gen=<u64>` (`X-Coalesce-Shm-Gen` + `409` stale-generation fence)
- **Android `WebViewAssetLoader`:** `https://appassets.psionic.openagents.com/__shm/<slotId>?gen=<u64>` (`readShmSlot` JNI + `409` fence)
- **Electron Desktop IPC:** `window.OpenAgentsDesktop.coalesce.readBinarySlot(slotId, expectedGen)`

| Byte Offset | Field | Type | Description |
| --- | --- | --- | --- |
| `0..3` | `magic` | `[4]u8` | `"CSHM"` (`0x43, 0x53, 0x48, 0x4D`) |
| `4..5` | `version` | `u16` | `1` (`CSHM_VERSION`) |
| `6` | `dtype` | `u8` | `0=U8`, `1=I16`, `2=F16`, `3=F32`, `4=I32`, `5=U32` |
| `7` | `flags` | `u8` | Bitmask: `1=READONLY_MMAP`, `2=GPU_SHARED`, `4=PAYLOAD_CRC` |
| `8..15` | `generation` | `u64` | Monotonic fence rejecting torn/evicted ABA reads (`stale_generation`) |
| `16..19` | `byteLength` | `u32` | Payload byte count (`<= 67,108,864` B, aligned to `dtype` stride) |
| `20..23` | `fnv1a32` | `u32` | FNV-1a-32 payload integrity checksum when `CSHM_FLAG_PAYLOAD_CRC` set |
| `24..31` | `dim0`, `dim1` | `2 x u32` | Optional 2D tensor/matrix shape metadata |

```ts
import {
  CSHM_DTYPE_F32,
  CSHM_FLAG_PAYLOAD_CRC,
  CoalesceBinaryPort,
  CoalesceHostPort,
  viewSlotAsFloat32Array
} from "@openagentsinc/coalesce"
import { Effect } from "effect"

export const pingHostAndReadWaveformSlot = Effect.gen(function* () {
  const host = yield* CoalesceHostPort
  const pong = yield* host.invoke("core.ping", {})

  const binary = yield* CoalesceBinaryPort
  const written = yield* binary.writeSlot({
    slotId: "voice.vad.bars",
    dtype: CSHM_DTYPE_F32,
    flags: CSHM_FLAG_PAYLOAD_CRC,
    dim0: 64,
    dim1: 1,
    payload: new Float32Array(64)
  })
  const snapshot = yield* binary.readSlot("voice.vad.bars", written.generation)
  const bars = viewSlotAsFloat32Array(snapshot)

  return { pong, generation: snapshot.generation, barCount: bars.length }
})
```

Run `coalesce bridge:check` in CI to verify `1:1` RPC and `CSHM` lockstep across proto specs, TypeScript, `#authority` Coax, Swift, Kotlin, and Electron Desktop. See [`PMU1` Signed OTA](./ota-pmu1.md) for bundle updates across native hosts.
