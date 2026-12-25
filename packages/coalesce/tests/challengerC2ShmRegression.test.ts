/**
 * Permanent Gate-2 Challenger C2 Regression Suite for `#15054` (`SPEC.md` §2.2):
 *   1. `u64` wraparound (`2^64 - 1` -> `2^64`), invalid `flags` (`> 7`), unknown `dtype` (`6..255`),
 *      `generation == 0`, `> 64 MiB` payloads, unaligned `Float32Array` payloads (`byteLength % 4 != 0`),
 *      and corrupted `fnv1a32` checksums across `@openagentsinc/coalesce` and Desktop preload/main IPC.
 *   2. URL/slot-ID injection (`%00` null-byte truncation, `..`), query smuggling (`?gen=1&gen=2`,
 *      empty `?gen=`, `?gen=+1`), and negative / `NaN` / `Infinity` `expectedGen` fence bypasses.
 *   3. Electron Desktop `registerDesktopCoalesceBinaryIpcHandlers` main-process wiring,
 *      `A -> Evict -> A` ABA generation collision fencing across native 32-slot rings
 *      (`pmc-bridge.c` & `pmc-jni.c`), and Android `u64 >= 2^63` signed-`jlong` `409` fence preservation.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Cause, Effect, Exit } from "effect"
import { describe, expect, it, vi } from "vitest"
import {
  CSHM_DTYPE_F32,
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_MAX_SLOT_BYTES,
  CoalesceBinaryPort,
  createCoalesceTearSimulator,
  encodeCoalesceShmFrame,
  makeDesktopPreloadCoalesceBinaryPortLayer,
  makeFetchCoalesceBinaryPortLayer
} from "../src/index.ts"

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    invoke: async () => ({}),
    on: () => {},
    removeListener: () => {},
    send: () => {}
  },
  webUtils: { getPathForFile: () => "" }
}))

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(PKG_ROOT, "../..")

const COALESCE_CRYPTO_PREFIX_SYMBOLS = [
  "cb_load_be32", "cb_load_be64", "cb_load_le32", "cb_load_le64",
  "cb_store_be32", "cb_store_be64", "cb_store_le32", "cb_store_le64",
  "cb_ct_equal", "cb_ct_select32", "cb_ct_select64", "cb_mask", "cb_span",
  "cb_copy", "cb_ct_select_bytes",
  "ed25519_public_key_ok", "ed25519_public_key", "ed25519_sign", "ed25519_verify",
  "ed25519ctx_sign", "ed25519ctx_verify", "ed25519ph_sign", "ed25519ph_verify",
  "sha512_state_size", "sha512_update_limit", "sha512_init", "sha512_info",
  "sha512_two", "sha512", "sha384", "sha512_224", "sha512_256",
  "hmac_sha512", "pbkdf2_hmac_sha512", "sha512_update", "sha512_final", "sha512_hash",
  "S512_hash", "S_hash", "S_hex",
  "sha256_update", "sha256_final", "sha256_hash", "sha256_tagged", "sha256_bip340", "sha256",
  "sha224", "sha256_info", "sha256_init", "sha256_state_size", "sha256_update_limit"
] as const

interface DesktopSlotStoreLike {
  writeSlot(params: {
    readonly slotId: string
    readonly dtype: number
    readonly payload: Uint8Array
    readonly flags?: number | undefined
    readonly dim0?: number | undefined
    readonly dim1?: number | undefined
    readonly generation?: bigint | undefined
  }): {
    readonly ok: boolean
    readonly status: number
    readonly slotId: string
    readonly generation?: string | undefined
    readonly error?: string | undefined
  }
  readSlot(
    slotId: string,
    expectedGen?: bigint
  ): {
    readonly ok: boolean
    readonly status: number
    readonly slotId: string
    readonly generation?: string | undefined
    readonly activeGen?: string | undefined
  }
}

interface DesktopBinaryIpcModule {
  readonly DesktopCoalesceBinarySlotStore: new (options?: {
    readonly maxSlots?: number | undefined
  }) => DesktopSlotStoreLike
}

interface DesktopPreloadModule {
  readonly decodePreloadCoalesceShmBuffer: (framed: Uint8Array) => {
    readonly generation: bigint
    readonly dtype: number
    readonly flags: number
    readonly dim0: number
    readonly dim1: number
    readonly buffer: ArrayBuffer
  }
}

describe("Challenger C2 Adversarial CSHM Wire, Path-Traversal & ABA Regression Suite (#15054)", () => {
  it("1. rejects u64 wraparound (> 2^64 - 1) and invalid flags (> 7) without unhandled RangeError defects or slot state poisoning", async () => {
    const sim = createCoalesceTearSimulator()
    const u64Max = 0xffff_ffff_ffff_ffffn
    const u64Overflow = 0x1_0000_0000_0000_0000n
    const payload = new Float32Array([1.25, -2.5, 3.75, 8.0])

    // Writing at exact u64 max (2^64 - 1) succeeds
    const wMax = Effect.runSync(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        return yield* port.writeSlot({
          slotId: "wrap.slot",
          dtype: CSHM_DTYPE_F32,
          generation: u64Max,
          payload
        })
      }).pipe(Effect.provide(sim.layer))
    )
    expect(wMax.generation).toBe(u64Max)

    // Next auto-increment write (2^64 - 1 + 1) must fail with typed CoalesceBinaryPortError, NEVER Die(RangeError)
    const wrapExit = Effect.runSyncExit(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        return yield* port.writeSlot({
          slotId: "wrap.slot",
          dtype: CSHM_DTYPE_F32,
          payload
        })
      }).pipe(Effect.provide(sim.layer))
    )
    expect(Exit.isFailure(wrapExit)).toBe(true)
    if (Exit.isFailure(wrapExit)) {
      expect(Cause.hasDies(wrapExit.cause)).toBe(false)
    }

    // Explicit > u64 generation must fail cleanly without poisoning the slot's generation counter
    const overExit = Effect.runSyncExit(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        return yield* port.writeSlot({
          slotId: "fresh.slot",
          dtype: CSHM_DTYPE_F32,
          generation: u64Overflow,
          payload
        })
      }).pipe(Effect.provide(sim.layer))
    )
    expect(Exit.isFailure(overExit)).toBe(true)
    if (Exit.isFailure(overExit)) {
      expect(Cause.hasDies(overExit.cause)).toBe(false)
    }
    const afterRejectedWrite = Effect.runSync(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        return yield* port.writeSlot({
          slotId: "fresh.slot",
          dtype: CSHM_DTYPE_F32,
          payload
        })
      }).pipe(Effect.provide(sim.layer))
    )
    expect(afterRejectedWrite.generation).toBe(1n)

    // Invalid flags (> 7) must fail with typed CoalesceBinaryPortError, NEVER Die(RangeError)
    const flagsExit = Effect.runSyncExit(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        return yield* port.writeSlot({
          slotId: "flags.slot",
          dtype: CSHM_DTYPE_F32,
          flags: 8,
          payload
        })
      }).pipe(Effect.provide(sim.layer))
    )
    expect(Exit.isFailure(flagsExit)).toBe(true)
    if (Exit.isFailure(flagsExit)) {
      expect(Cause.hasDies(flagsExit.cause)).toBe(false)
    }

    // DesktopCoalesceBinarySlotStore must also return { ok: false } instead of throwing uncaught RangeError
    const desktopIpcUrl = pathToFileURL(
      path.join(REPO_ROOT, "apps/desktop/src/main/ipc/coalesceBinaryIpc.ts")
    ).href
    const desktopIpc = (await import(desktopIpcUrl)) as DesktopBinaryIpcModule
    const store = new desktopIpc.DesktopCoalesceBinarySlotStore({ maxSlots: 4 })
    const deskMax = store.writeSlot({
      slotId: "desk.wrap",
      dtype: CSHM_DTYPE_F32,
      generation: u64Max,
      payload: new Uint8Array(16)
    })
    expect(deskMax.ok).toBe(true)
    const deskAfterMax = store.writeSlot({
      slotId: "desk.wrap",
      dtype: CSHM_DTYPE_F32,
      payload: new Uint8Array(16)
    })
    expect(deskAfterMax.ok).toBe(false)
  })

  it("2. enforces dtype (0..5), flags (0..7), generation (1..2^64-1), <= 64 MiB, and f32 stride alignment in Fetch & Desktop CoalesceBinaryPort layers", async () => {
    const fetchCases: ReadonlyArray<{
      readonly label: string
      readonly bodyLen: number
      readonly headers: Record<string, string>
    }> = [
      {
        label: "unknown dtype 6",
        bodyLen: 16,
        headers: { "X-Coalesce-Shm-Gen": "1", "X-Coalesce-Shm-Dtype": "6" }
      },
      {
        label: "unknown dtype 200",
        bodyLen: 16,
        headers: { "X-Coalesce-Shm-Gen": "1", "X-Coalesce-Shm-Dtype": "200" }
      },
      {
        label: "generation == 0",
        bodyLen: 16,
        headers: { "X-Coalesce-Shm-Gen": "0", "X-Coalesce-Shm-Dtype": "3" }
      },
      {
        label: "generation == 2^64 overflow",
        bodyLen: 16,
        headers: {
          "X-Coalesce-Shm-Gen": "18446744073709551616",
          "X-Coalesce-Shm-Dtype": "3"
        }
      },
      {
        label: "non-numeric generation header",
        bodyLen: 16,
        headers: { "X-Coalesce-Shm-Gen": "invalid", "X-Coalesce-Shm-Dtype": "3" }
      },
      {
        label: "invalid flags > 7",
        bodyLen: 16,
        headers: {
          "X-Coalesce-Shm-Gen": "1",
          "X-Coalesce-Shm-Dtype": "3",
          "X-Coalesce-Shm-Flags": "8"
        }
      },
      {
        label: "unaligned f32 payload (7 % 4 != 0)",
        bodyLen: 7,
        headers: { "X-Coalesce-Shm-Gen": "1", "X-Coalesce-Shm-Dtype": "3" }
      }
    ]

    for (const tc of fetchCases) {
      const layer = makeFetchCoalesceBinaryPortLayer({
        os: "ios",
        fetchImpl: async () =>
          new Response(new Uint8Array(tc.bodyLen), {
            status: 200,
            headers: tc.headers
          })
      })
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* port.readSlot("wire.check", 0n)
        }).pipe(Effect.provide(layer))
      )
      expect(Exit.isFailure(exit), `Fetch layer must reject ${tc.label}`).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(Cause.hasDies(exit.cause), `Fetch layer must not Die on ${tc.label}`).toBe(false)
      }
    }

    const desktopCases: ReadonlyArray<{
      readonly label: string
      readonly reply: {
        readonly ok: boolean
        readonly status: number
        readonly generation: bigint | string
        readonly dtype: number
        readonly flags: number
        readonly buffer: ArrayBuffer
      }
    }> = [
      {
        label: "unknown dtype 99",
        reply: { ok: true, status: 200, generation: 1n, dtype: 99, flags: 0, buffer: new ArrayBuffer(16) }
      },
      {
        label: "generation == 0n",
        reply: { ok: true, status: 200, generation: 0n, dtype: 3, flags: 0, buffer: new ArrayBuffer(16) }
      },
      {
        label: "generation == 2^64",
        reply: {
          ok: true,
          status: 200,
          generation: "18446744073709551616",
          dtype: 3,
          flags: 0,
          buffer: new ArrayBuffer(16)
        }
      },
      {
        label: "non-numeric generation string",
        reply: { ok: true, status: 200, generation: "corrupt", dtype: 3, flags: 0, buffer: new ArrayBuffer(16) }
      },
      {
        label: "invalid flags 255",
        reply: { ok: true, status: 200, generation: 1n, dtype: 3, flags: 255, buffer: new ArrayBuffer(16) }
      },
      {
        label: "unaligned f32 buffer (5 B)",
        reply: { ok: true, status: 200, generation: 1n, dtype: 3, flags: 0, buffer: new ArrayBuffer(5) }
      },
      {
        label: "> 64 MiB oversized buffer",
        reply: {
          ok: true,
          status: 200,
          generation: 1n,
          dtype: 0,
          flags: 0,
          buffer: { byteLength: CSHM_MAX_SLOT_BYTES + 4 } as unknown as ArrayBuffer
        }
      }
    ]

    for (const tc of desktopCases) {
      const layer = makeDesktopPreloadCoalesceBinaryPortLayer({
        coalesce: {
          readBinarySlot: async () => tc.reply
        }
      })
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* port.readSlot("desk.wire", 0n)
        }).pipe(Effect.provide(layer))
      )
      expect(Exit.isFailure(exit), `Desktop layer must reject ${tc.label}`).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(Cause.hasDies(exit.cause), `Desktop layer must not Die on ${tc.label}`).toBe(false)
      }
    }
  })

  it("3. wires registerDesktopCoalesceBinaryIpcHandlers in Electron main and enforces fnv1a32, dtype, flags, and stride in decodePreloadCoalesceShmBuffer", async () => {
    const mainCandidates = [
      path.join(REPO_ROOT, "apps/desktop/src/main/desktop.ts"),
      path.join(REPO_ROOT, "apps/desktop/src/main/index.ts"),
      path.join(REPO_ROOT, "apps/desktop/src/main/windows/early.ts")
    ]
    const wiredInMain = mainCandidates.some(
      (file) =>
        fs.existsSync(file) &&
        fs.readFileSync(file, "utf8").includes("registerDesktopCoalesceBinaryIpcHandlers(")
    )
    expect(
      wiredInMain,
      "registerDesktopCoalesceBinaryIpcHandlers(ipcMain, ...) must be registered in Electron main"
    ).toBe(true)

    const preloadUrl = pathToFileURL(path.join(REPO_ROOT, "apps/desktop/src/preload/index.ts")).href
    const preload = (await import(preloadUrl)) as DesktopPreloadModule

    const valid = encodeCoalesceShmFrame({
      dtype: CSHM_DTYPE_F32,
      flags: CSHM_FLAG_PAYLOAD_CRC,
      generation: 9n,
      payload: new Uint8Array(16).fill(0x3c),
      dim0: 4,
      dim1: 1
    })
    expect(preload.decodePreloadCoalesceShmBuffer(valid).generation).toBe(9n)

    // Corrupted header fnv1a32 checksum
    const badHeaderCrc = new Uint8Array(valid)
    badHeaderCrc[20] = (badHeaderCrc[20] ?? 0) ^ 0xff
    expect(() => preload.decodePreloadCoalesceShmBuffer(badHeaderCrc)).toThrow()

    // Corrupted payload under CSHM_FLAG_PAYLOAD_CRC
    const badPayloadCrc = new Uint8Array(valid)
    badPayloadCrc[35] = (badPayloadCrc[35] ?? 0) ^ 0x80
    expect(() => preload.decodePreloadCoalesceShmBuffer(badPayloadCrc)).toThrow()

    // Unknown dtype (6..255)
    const badDtype = new Uint8Array(valid)
    badDtype[6] = 200
    expect(() => preload.decodePreloadCoalesceShmBuffer(badDtype)).toThrow()

    // Invalid flags (> 7)
    const badFlags = new Uint8Array(valid)
    badFlags[7] = 255
    expect(() => preload.decodePreloadCoalesceShmBuffer(badFlags)).toThrow()

    // Unaligned f32 payload length (5 % 4 != 0)
    const unaligned = new Uint8Array(32 + 5)
    unaligned.set([0x43, 0x53, 0x48, 0x4d], 0)
    const dv = new DataView(unaligned.buffer)
    dv.setUint16(4, 1, true)
    dv.setUint8(6, CSHM_DTYPE_F32)
    dv.setUint8(7, 0)
    dv.setBigUint64(8, 1n, true)
    dv.setUint32(16, 5, true)
    expect(() => preload.decodePreloadCoalesceShmBuffer(unaligned)).toThrow()
  })

  it("4. rejects negative, NaN, Infinity, fractional, and > u64 expectedGen instead of silently coercing to wildcard gen=0", async () => {
    const sim = createCoalesceTearSimulator()
    Effect.runSync(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        yield* port.writeSlot("fenced.slot", new Float32Array([1, 2, 3, 4]))
        yield* port.writeSlot("fenced.slot", new Float32Array([5, 6, 7, 8]))
      }).pipe(Effect.provide(sim.layer))
    )

    const invalidGens: ReadonlyArray<number | bigint> = [
      -1,
      -5n,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      0x1_0000_0000_0000_0000n
    ]

    const fetchLayer = makeFetchCoalesceBinaryPortLayer({
      os: "ios",
      fetchImpl: async () =>
        new Response(new Uint8Array(16), {
          status: 200,
          headers: { "X-Coalesce-Shm-Gen": "2", "X-Coalesce-Shm-Dtype": "3" }
        })
    })

    const desktopLayer = makeDesktopPreloadCoalesceBinaryPortLayer({
      coalesce: {
        readBinarySlot: async () => ({
          ok: true,
          status: 200,
          generation: 2n,
          dtype: 3,
          buffer: new ArrayBuffer(16)
        })
      }
    })

    for (const badGen of invalidGens) {
      const tearExit = Effect.runSyncExit(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* port.readSlot("fenced.slot", badGen)
        }).pipe(Effect.provide(sim.layer))
      )
      expect(Exit.isFailure(tearExit), `Tear layer must reject expectedGen=${String(badGen)}`).toBe(
        true
      )
      if (Exit.isFailure(tearExit)) {
        expect(Cause.hasDies(tearExit.cause)).toBe(false)
      }

      const fetchExit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* port.readSlot("fenced.slot", badGen)
        }).pipe(Effect.provide(fetchLayer))
      )
      expect(
        Exit.isFailure(fetchExit),
        `Fetch layer must reject expectedGen=${String(badGen)}`
      ).toBe(true)

      const deskExit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* port.readSlot("fenced.slot", badGen)
        }).pipe(Effect.provide(desktopLayer))
      )
      expect(
        Exit.isFailure(deskExit),
        `Desktop layer must reject expectedGen=${String(badGen)}`
      ).toBe(true)
    }

    const desktopIpcUrl = pathToFileURL(
      path.join(REPO_ROOT, "apps/desktop/src/main/ipc/coalesceBinaryIpc.ts")
    ).href
    const desktopIpc = (await import(desktopIpcUrl)) as DesktopBinaryIpcModule
    const store = new desktopIpc.DesktopCoalesceBinarySlotStore()
    store.writeSlot({ slotId: "fenced.slot", dtype: 3, payload: new Uint8Array(16) })
    const negRead = store.readSlot("fenced.slot", -5n)
    expect(negRead.ok).toBe(false)
    expect(negRead.status).toBe(400)
  })

  it("5. enforces monotonic A -> Evict -> A ABA generation fencing, %00 NUL rejection, and strict ?gen= parsing in iOS MobileWebSchemeHandler & pmc-bridge.c", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-c2-ios-"))
    try {
      const ccDefs = COALESCE_CRYPTO_PREFIX_SYMBOLS.map((s) => `-D${s}=cc_${s}`)
      const coalesceObj = path.join(tmpDir, "coalesce_core.o")
      const pmcCoreObj = path.join(tmpDir, "psionic_mobile_core.o")
      const pmcBridgeObj = path.join(tmpDir, "pmc_bridge.o")
      const iosDir = path.join(REPO_ROOT, "apps/psionic-mobile/ios")
      const iosGenDir = path.join(iosDir, "Generated")

      const cCommon = [
        "-std=c11",
        "-O2",
        "-Wno-unused-function",
        "-Wno-unused-variable",
        "-Wno-unknown-attributes"
      ]
      expect(
        spawnSync(
          "clang",
          [...cCommon, ...ccDefs, "-c", path.join(iosGenDir, "coalesce_core.c"), "-o", coalesceObj],
          { encoding: "utf8", timeout: 30_000 }
        ).status
      ).toBe(0)
      expect(
        spawnSync(
          "clang",
          [...cCommon, `-I${iosGenDir}`, "-c", path.join(iosGenDir, "psionic_mobile_core.c"), "-o", pmcCoreObj],
          { encoding: "utf8", timeout: 30_000 }
        ).status
      ).toBe(0)
      expect(
        spawnSync(
          "clang",
          [...cCommon, `-I${iosDir}`, `-I${iosGenDir}`, "-c", path.join(iosDir, "pmc-bridge.c"), "-o", pmcBridgeObj],
          { encoding: "utf8", timeout: 30_000 }
        ).status
      ).toBe(0)

      const swiftProbe = path.join(tmpDir, "probe.swift")
      const swiftBin = path.join(tmpDir, "probe_ios")
      fs.writeFileSync(
        swiftProbe,
        `import Foundation
import WebKit

final class ProbeSchemeTask: NSObject, WKURLSchemeTask {
    let request: URLRequest
    var status: Int = -1
    init(url: URL) { self.request = URLRequest(url: url) }
    func didReceive(_ response: URLResponse) {
        if let http = response as? HTTPURLResponse { self.status = http.statusCode }
    }
    func didReceive(_ data: Data) {}
    func didFinish() {}
    func didFailWithError(_ error: any Error) { self.status = 0 }
}

@main
struct ProbeRunner {
    static func main() {
        pmc_shm_clear_slots()
        let payloadA: [Float] = [1.0, 2.0, 3.0, 4.0]
        let payloadB: [Float] = [999.0, -999.0, 77.0, 88.0]
        var gen1: UInt64 = 0
        _ = payloadA.withUnsafeBytes { buf in
            pmc_shm_put_slot("aba.slot", 3, 2, 0, buf.bindMemory(to: UInt8.self).baseAddress, buf.count, 4, 1, &gen1)
        }
        for i in 0..<32 {
            var eg: UInt64 = 0
            _ = payloadA.withUnsafeBytes { buf in
                pmc_shm_put_slot("evict.\\(i)", 3, 2, 0, buf.bindMemory(to: UInt8.self).baseAddress, buf.count, 4, 1, &eg)
            }
        }
        var gen2: UInt64 = 0
        _ = payloadB.withUnsafeBytes { buf in
            pmc_shm_put_slot("aba.slot", 3, 2, 0, buf.bindMemory(to: UInt8.self).baseAddress, buf.count, 4, 1, &gen2)
        }
        var outPtr: UnsafeMutablePointer<UInt8>? = nil
        var outLen: Int = 0
        var activeGen: UInt64 = 0
        let staleAfterEvictStatus = pmc_shm_read_slot("aba.slot", gen1, false, &outPtr, &outLen, &activeGen, nil, nil, nil, nil)
        if let outPtr { pmc_shm_free_bytes(outPtr) }

        let handler = MobileWebSchemeHandler(rootURL: URL(fileURLWithPath: "/tmp"))
        let dummyWv = unsafeBitCast(handler, to: WKWebView.self)
        func runUrl(_ s: String) -> Int {
            let t = ProbeSchemeTask(url: URL(string: s)!)
            handler.webView(dummyWv, start: t)
            return t.status
        }
        let nulStatus = runUrl("psionic://shm/aba.slot%00/../secret?gen=\\(gen2)")
        let dupGenStatus = runUrl("psionic://shm/aba.slot?gen=1&gen=\\(gen2)")
        let emptyGenStatus = runUrl("psionic://shm/aba.slot?gen=")
        let plusGenStatus = runUrl("psionic://shm/aba.slot?gen=+\\(gen2)")
        let validStatus = runUrl("psionic://shm/aba.slot?gen=\\(gen2)")
        print("gen1=\\(gen1) gen2=\\(gen2) staleAfterEvict=\\(staleAfterEvictStatus) nul=\\(nulStatus) dup=\\(dupGenStatus) empty=\\(emptyGenStatus) plus=\\(plusGenStatus) valid=\\(validStatus)")
    }
}
`
      )

      const swiftCompile = spawnSync(
        "swiftc",
        [
          "-import-objc-header",
          path.join(iosDir, "pmc-bridge.h"),
          path.join(iosDir, "Sources/MobileWebSchemeHandler.swift"),
          swiftProbe,
          pmcBridgeObj,
          pmcCoreObj,
          coalesceObj,
          "-lpthread",
          "-o",
          swiftBin
        ],
        { encoding: "utf8", timeout: 45_000 }
      )
      expect(swiftCompile.status, swiftCompile.stderr).toBe(0)

      const run = spawnSync(swiftBin, [], { encoding: "utf8", timeout: 15_000 })
      expect(run.status, run.stderr).toBe(0)
      const out = run.stdout.trim()

      // 1. After 32 evictions, re-creating "aba.slot" MUST NOT reuse gen1 == 1, and reading gen1 MUST return 409!
      expect(out).not.toContain("gen1=1 gen2=1")
      expect(out).toContain("staleAfterEvict=409")
      // 2. %00 null-byte injection, duplicate ?gen=1&gen=N, empty ?gen=, and ?gen=+N MUST return 400!
      expect(out).toContain("nul=400")
      expect(out).toContain("dup=400")
      expect(out).toContain("empty=400")
      expect(out).toContain("plus=400")
      expect(out).toContain("valid=200")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it("6. preserves unsigned u64 >= 2^63 409 fencing and monotonic A -> Evict -> A ABA generations in Android JNI (pmc-jni.c) & MainActivity/PmcNativeBridge", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-c2-android-"))
    try {
      const javaHome =
        process.env["JAVA_HOME"] ??
        "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
      const jniInc = path.join(javaHome, "include")
      const jniDarwinInc = path.join(jniInc, "darwin")
      const cppDir = path.join(REPO_ROOT, "apps/psionic-mobile/android/app/src/main/cpp")
      const cppGenDir = path.join(cppDir, "Generated")

      const ccDefs = COALESCE_CRYPTO_PREFIX_SYMBOLS.map((s) => `-D${s}=cc_${s}`)
      const coalesceObj = path.join(tmpDir, "coalesce_core.o")
      const jniDylib = path.join(tmpDir, "libpmc_jni_probe.dylib")
      const driverC = path.join(tmpDir, "jni_driver.c")
      const driverBin = path.join(tmpDir, "jni_driver")

      const cCommon = [
        "-std=c11",
        "-O2",
        "-fPIC",
        "-Wno-unused-function",
        "-Wno-unused-variable",
        "-Wno-unknown-attributes"
      ]
      expect(
        spawnSync(
          "clang",
          [...cCommon, ...ccDefs, "-c", path.join(cppGenDir, "coalesce_core.c"), "-o", coalesceObj],
          { encoding: "utf8", timeout: 30_000 }
        ).status
      ).toBe(0)

      const dylibRes = spawnSync(
        "clang",
        [
          "-dynamiclib",
          "-Wl,-undefined,dynamic_lookup",
          ...cCommon,
          `-I${jniInc}`,
          `-I${jniDarwinInc}`,
          `-I${cppGenDir}`,
          `-I${path.join(REPO_ROOT, "apps/psionic-mobile/native-zstd")}`,
          `-I${path.join(REPO_ROOT, "apps/psionic-mobile/native-zealot")}`,
          `-I${path.join(REPO_ROOT, "apps/psionic-mobile/native-voice")}`,
          path.join(cppDir, "pmc-jni.c"),
          coalesceObj,
          "-lpthread",
          "-o",
          jniDylib
        ],
        { encoding: "utf8", timeout: 30_000 }
      )
      expect(dylibRes.status, dylibRes.stderr).toBe(0)

      fs.writeFileSync(
        driverC,
        `#include <dlfcn.h>
#include <jni.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { jsize len; void *data; } fake_arr_t;

static jsize JNICALL fk_GetArrayLength(JNIEnv *e, jarray a) { (void)e; return a ? ((fake_arr_t *)a)->len : 0; }
static jbyte *JNICALL fk_GetByteArrayElements(JNIEnv *e, jbyteArray a, jboolean *ic) {
  (void)e; if (ic) *ic = JNI_FALSE; return a ? (jbyte *)((fake_arr_t *)a)->data : NULL;
}
static void JNICALL fk_ReleaseByteArrayElements(JNIEnv *e, jbyteArray a, jbyte *el, jint m) {
  (void)e; (void)a; (void)el; (void)m;
}
static void JNICALL fk_SetLongArrayRegion(JNIEnv *e, jlongArray a, jsize start, jsize len, const jlong *buf) {
  (void)e; if (a && buf) memcpy((jlong *)((fake_arr_t *)a)->data + start, buf, (size_t)len * sizeof(jlong));
}
static void *JNICALL fk_GetDirectBufferAddress(JNIEnv *e, jobject b) { (void)e; return b ? ((fake_arr_t *)b)->data : NULL; }
static jlong JNICALL fk_GetDirectBufferCapacity(JNIEnv *e, jobject b) { (void)e; return b ? (jlong)((fake_arr_t *)b)->len : 0; }

typedef jlong (*put_fn)(JNIEnv *, jobject, jbyteArray, jint, jint, jlong, jobject, jbyteArray, jint, jint, jint);
typedef jint (*read_fn)(JNIEnv *, jobject, jbyteArray, jlong, jboolean, jobject, jlongArray);
typedef void (*clear_fn)(JNIEnv *, jobject);

int main(int argc, char **argv) {
  void *lib = dlopen(argv[1], RTLD_LAZY);
  if (!lib) { fprintf(stderr, "dlopen: %s\\n", dlerror()); return 2; }
  put_fn putSlot = (put_fn)dlsym(lib, "Java_com_openagents_psioniccode_PmcNativeBridge_nativePutShmSlot");
  read_fn readSlot = (read_fn)dlsym(lib, "Java_com_openagents_psioniccode_PmcNativeBridge_nativeReadShmSlotIntoDirect");
  clear_fn clearSlots = (clear_fn)dlsym(lib, "Java_com_openagents_psioniccode_PmcNativeBridge_nativeClearShmSlots");

  struct JNINativeInterface_ tbl;
  memset(&tbl, 0, sizeof(tbl));
  tbl.GetArrayLength = fk_GetArrayLength;
  tbl.GetByteArrayElements = fk_GetByteArrayElements;
  tbl.ReleaseByteArrayElements = fk_ReleaseByteArrayElements;
  tbl.SetLongArrayRegion = fk_SetLongArrayRegion;
  tbl.GetDirectBufferAddress = fk_GetDirectBufferAddress;
  tbl.GetDirectBufferCapacity = fk_GetDirectBufferCapacity;
  JNIEnv env = &tbl;

  clearSlots(&env, NULL);
  float pay[4] = {1.0f, 2.0f, 3.0f, 4.0f};
  fake_arr_t payBuf = {16, pay};

  // 1. Put "jni.s" at activeGen = 1, then probe with expectedGen = UINT64_MAX (-1L in signed jlong!)
  char id1[] = "jni.s";
  fake_arr_t id1Arr = {(jsize)strlen(id1), id1};
  jlong g1 = putSlot(&env, NULL, (jbyteArray)&id1Arr, 3, 2, 0, (jobject)&payBuf, NULL, 16, 4, 1);
  jlong meta6[6] = {0};
  fake_arr_t metaArr = {6, meta6};
  jint stHighBit = readSlot(&env, NULL, (jbyteArray)&id1Arr, (jlong)UINT64_MAX, JNI_FALSE, NULL, (jlongArray)&metaArr);

  // Also test putting a slot at explicit u64 >= 2^63 (UINT64_MAX)
  char idMax[] = "jni.max";
  fake_arr_t idMaxArr = {(jsize)strlen(idMax), idMax};
  uint64_t committedMax = (uint64_t)putSlot(&env, NULL, (jbyteArray)&idMaxArr, 3, 2, (jlong)UINT64_MAX, (jobject)&payBuf, NULL, 16, 4, 1);

  // 2. A -> Evict -> A across 32 slots in pmc-jni.c
  clearSlots(&env, NULL);
  char idAba[] = "jni.aba";
  fake_arr_t idAbaArr = {(jsize)strlen(idAba), idAba};
  jlong abaGen1 = putSlot(&env, NULL, (jbyteArray)&idAbaArr, 3, 2, 0, (jobject)&payBuf, NULL, 16, 4, 1);
  for (int i = 0; i < 32; i++) {
    char ev[32];
    snprintf(ev, sizeof(ev), "ev.%d", i);
    fake_arr_t evArr = {(jsize)strlen(ev), ev};
    putSlot(&env, NULL, (jbyteArray)&evArr, 3, 2, 0, (jobject)&payBuf, NULL, 16, 4, 1);
  }
  jlong abaGen2 = putSlot(&env, NULL, (jbyteArray)&idAbaArr, 3, 2, 0, (jobject)&payBuf, NULL, 16, 4, 1);
  jint stAbaStale = readSlot(&env, NULL, (jbyteArray)&idAbaArr, abaGen1, JNI_FALSE, NULL, (jlongArray)&metaArr);

  printf("g1=%lld stHighBit=%d committedMax=%llu abaGen1=%lld abaGen2=%lld stAbaStale=%d\\n",
         (long long)g1, (int)stHighBit, (unsigned long long)committedMax,
         (long long)abaGen1, (long long)abaGen2, (int)stAbaStale);
  return 0;
}
`
      )

      const drvCompile = spawnSync(
        "clang",
        ["-std=c11", "-O2", `-I${jniInc}`, `-I${jniDarwinInc}`, driverC, "-o", driverBin],
        { encoding: "utf8", timeout: 20_000 }
      )
      expect(drvCompile.status, drvCompile.stderr).toBe(0)

      const run = spawnSync(driverBin, [jniDylib], { encoding: "utf8", timeout: 15_000 })
      expect(run.status, run.stderr).toBe(0)
      const out = run.stdout.trim()

      // 1. expectedGen = UINT64_MAX (-1L jlong) against activeGen = 1 MUST return 409, NEVER 200!
      expect(out).toContain("stHighBit=409")
      expect(out).toContain("committedMax=18446744073709551615")
      // 2. Re-creating "jni.aba" after 32 evictions MUST assign abaGen2 > abaGen1 and return 409 on abaGen1!
      expect(out).not.toContain("abaGen1=1 abaGen2=1")
      expect(out).toContain("stAbaStale=409")

      // 3. Verify Kotlin MainActivity.kt & PmcNativeBridge.kt query smuggling & expectedGen=0L / u64>=2^63 guards
      const mainKt = fs.readFileSync(
        path.join(
          REPO_ROOT,
          "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MainActivity.kt"
        ),
        "utf8"
      )
      const bridgeKt = fs.readFileSync(
        path.join(
          REPO_ROOT,
          "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/PmcNativeBridge.kt"
        ),
        "utf8"
      )
      // MainActivity must inspect all `gen` query parameters (`getQueryParameters("gen")`) so `?gen=2&gen=1` / `?gen=` fail 400
      expect(mainKt).toContain('getQueryParameters("gen")')
      // PmcNativeBridge.readShmSlot must NOT treat u64 >= 2^63 (negative signed Long) as 0 via `expectedGen > 0L`,
      // nor force `targetGen = probeMeta[1]` when `expectedGen == 0L` (which causes spurious 409 on concurrent writes).
      const readShmSlice = bridgeKt.slice(bridgeKt.indexOf("fun readShmSlot("))
      expect(readShmSlice).not.toContain("if (expectedGen > 0L) expectedGen else probeMeta[1]")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)
})
