import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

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
import {
  COALESCE_CONTROL_RPC_METHODS,
  CSHM_DTYPE_F16,
  CSHM_DTYPE_F32,
  CSHM_DTYPE_I16,
  CSHM_DTYPE_I32,
  CSHM_DTYPE_U32,
  CSHM_DTYPE_U8,
  CSHM_FLAG_GPU_SHARED,
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_FLAG_READONLY_MMAP,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION,
  CoalesceBinaryPort,
  type CoalesceShmDtypeCode,
  canApplySafeBoundaryOta,
  createCoalesceTearSimulator,
  decodeCoalesceShmFrame,
  decodePsb1Snapshot,
  dtypeByteStride,
  encodeCoalesceShmFrame,
  encodePsb1Snapshot,
  formatCoalesceShmUrl,
  isValidCoalesceShmSlotId,
  makeDesktopPreloadCoalesceBinaryPortLayer,
  makeFetchCoalesceBinaryPortLayer,
  verifyCapabilityGrantChain,
  viewSlotAsFloat32Array
} from "../src/index.ts"

const DTYPES: ReadonlyArray<CoalesceShmDtypeCode> = [
  CSHM_DTYPE_U8,
  CSHM_DTYPE_I16,
  CSHM_DTYPE_F16,
  CSHM_DTYPE_F32,
  CSHM_DTYPE_I32,
  CSHM_DTYPE_U32
]

describe("@openagentsinc/coalesce CSHM binary slot & PSB1 property suite", () => {
  it("locks 49 control RPCs and 32-byte CSHM wire constants", () => {
    expect(COALESCE_CONTROL_RPC_METHODS).toHaveLength(49)
    expect(CSHM_MAGIC).toBe("CSHM")
    expect(CSHM_VERSION).toBe(1)
    expect(CSHM_HEADER_BYTES).toBe(32)
    expect(CSHM_MAX_SLOT_BYTES).toBe(67_108_864)
  })

  propTest(
    "encodeCoalesceShmFrame -> decodeCoalesceShmFrame preserves 32-byte header & exact payload with 0% base64 expansion",
    property(
      gen.constantFrom(...DTYPES),
      gen.int({ min: 0, max: 7 }),
      gen.int({ min: 1, max: 1_000_000 }),
      gen.int({ min: 0, max: 64 }),
      gen.int({ min: 0, max: 255 }),
      (dtype, flags, genLow, elemCount, seedByte, cx) => {
        const stride = dtypeByteStride(dtype)
        const byteLen = elemCount * stride
        cx.collect(byteLen === 0 ? "empty" : (flags & CSHM_FLAG_PAYLOAD_CRC) !== 0 ? "crc-payload" : "crc-header")

        const payload = new Uint8Array(byteLen)
        for (let i = 0; i < byteLen; i++) {
          payload[i] = (seedByte + i * 31) & 0xff
        }

        const generation = BigInt(genLow)
        const framed = encodeCoalesceShmFrame({
          dtype,
          flags,
          generation,
          payload,
          dim0: elemCount,
          dim1: 1
        })

        expect(framed.byteLength).toBe(CSHM_HEADER_BYTES + byteLen)
        const decoded = decodeCoalesceShmFrame(framed)
        expect(decoded).not.toBeNull()
        expect(decoded!.header.magic).toBe("CSHM")
        expect(decoded!.header.version).toBe(1)
        expect(decoded!.header.dtype).toBe(dtype)
        expect(decoded!.header.flags).toBe(flags)
        expect(decoded!.header.generation).toBe(generation)
        expect(decoded!.header.byteLength).toBe(byteLen)
        expect(decoded!.header.dim0).toBe(elemCount)
        expect(decoded!.header.dim1).toBe(1)
        expect(Array.from(decoded!.payload)).toEqual(Array.from(payload))
      }
    )
  )

  propTest(
    "any single-byte header or CRC-protected payload mutation is rejected fail-closed",
    property(
      gen.int({ min: 1, max: 16 }),
      gen.int({ min: 0, max: 31 }),
      gen.int({ min: 1, max: 255 }),
      (floatCount, corruptIndex, xorMask) => {
        const floats = new Float32Array(floatCount)
        for (let i = 0; i < floatCount; i++) floats[i] = (i + 1) * 0.25
        const payload = new Uint8Array(floats.buffer)
        const framed = encodeCoalesceShmFrame({
          dtype: CSHM_DTYPE_F32,
          flags: CSHM_FLAG_READONLY_MMAP | CSHM_FLAG_GPU_SHARED | CSHM_FLAG_PAYLOAD_CRC,
          generation: 42n,
          payload,
          dim0: floatCount,
          dim1: 1
        })

        // Corrupt either header [0..24) or payload bytes (note [24..32) are dim0/dim1 after header[0..20) checksum)
        const targetIdx = corruptIndex < 24 ? corruptIndex : CSHM_HEADER_BYTES + (corruptIndex % payload.byteLength)
        const mutated = new Uint8Array(framed)
        mutated[targetIdx]! ^= xorMask
        expect(decodeCoalesceShmFrame(mutated)).toBeNull()
      }
    )
  )

  propTest(
    "Float32Array round-trips through CoalesceTearSimulator with 409 stale-generation fencing",
    property(
      gen.array(gen.int({ min: -10_000, max: 10_000 }), { minLength: 1, maxLength: 32 }),
      (ints) => {
        const sim = createCoalesceTearSimulator()
        const f32In = Float32Array.from(ints.map((v) => v * 0.125))
        const program = Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          const w1 = yield* port.writeSlot({
            slotId: "psionic.embed.0",
            dtype: CSHM_DTYPE_F32,
            payload: f32In
          })
          expect(w1.generation).toBe(1n)

          const r1 = yield* port.readSlot("psionic.embed.0", 1n)
          const f32Out = viewSlotAsFloat32Array(r1)
          expect(Array.from(f32Out)).toEqual(Array.from(f32In))

          // Bump generation -> reading gen=1 must fail with 409 stale_generation
          const w2 = yield* port.writeSlot({
            slotId: "psionic.embed.0",
            dtype: CSHM_DTYPE_F32,
            payload: f32In
          })
          expect(w2.generation).toBe(2n)

          const stale = yield* Effect.result(port.readSlot("psionic.embed.0", 1n))
          expect(stale._tag).toBe("Failure")
          if (stale._tag === "Failure") {
            expect(stale.failure.status).toBe(409)
            expect(stale.failure.code).toBe("stale_generation")
            expect(stale.failure.activeGen).toBe(2n)
          }

          const retried = yield* sim.readSlotWithRetry("psionic.embed.0", 1n)
          expect(retried.generation).toBe(2n)
        }).pipe(Effect.provide(sim.layer))

        Effect.runSync(program)
      }
    )
  )

  it("enforces slotId path safety, URL formatting, PSB1 snapshots, and root Grant { via } chains", () => {
    expect(isValidCoalesceShmSlotId("voice-vad_0.ring")).toBe(true)
    expect(isValidCoalesceShmSlotId("../escape")).toBe(false)
    expect(isValidCoalesceShmSlotId("a..b")).toBe(false)
    expect(isValidCoalesceShmSlotId(".")).toBe(false)

    expect(formatCoalesceShmUrl("ios", "orb.u0", 9n)).toBe("psionic://shm/orb.u0?gen=9")
    expect(formatCoalesceShmUrl("android", "orb.u0", 9n)).toBe(
      "https://appassets.psionic.openagents.com/__shm/orb.u0?gen=9"
    )

    const fp = "a".repeat(64)
    const encoded = encodePsb1Snapshot({
      schemaVersion: 1,
      runtimeFingerprint: fp,
      activeSessionId: "sess_1",
      composerDraft: "fix shader uniform alignment",
      scrollOffsetPt: 240,
      isFollowingTail: false
    })
    const decoded = Effect.runSync(decodePsb1Snapshot(encoded, fp))
    expect(decoded.composerDraft).toBe("fix shader uniform alignment")
    expect(canApplySafeBoundaryOta({
      voiceActive: false,
      turnActive: false,
      approvalPending: false,
      hasUnsentDraft: true,
      psb1SnapshotPersisted: true
    })).toBe(true)

    const grants = [{ via: ["app", "pair-hud"], capabilities: ["camera", "gpu.nativeUnderlay"] }]
    expect(verifyCapabilityGrantChain(grants, ["app", "pair-hud"], "camera")).toBe(true)
    expect(verifyCapabilityGrantChain(grants, ["app", "plugin-x"], "camera")).toBe(false)
    expect(verifyCapabilityGrantChain(grants, ["app", "pair-hud"], "biometrics")).toBe(false)
  })

  it("round-trips Float32Array + 409 stale-gen across iOS/Android fetch layers and Electron Desktop preload layer", async () => {
    const rawFloats = new Float32Array([0.5, -1.25, 3.75, 8.0])
    const requestedUrls: string[] = []
    let currentGen = 1n

    const fakeSchemeFetch: typeof globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      const parsed = new URL(url)
      const expectedGen = BigInt(parsed.searchParams.get("gen") ?? "0")
      if (expectedGen > 0n && expectedGen !== currentGen) {
        return new Response(new Uint8Array(0), {
          status: 409,
          headers: { "X-Coalesce-Shm-Gen": currentGen.toString(10) }
        })
      }
      return new Response(new Uint8Array(rawFloats.buffer.slice(0)), {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Coalesce-Shm-Gen": currentGen.toString(10),
          "X-Coalesce-Shm-Dtype": String(CSHM_DTYPE_F32),
          "X-Coalesce-Shm-Flags": "0",
          "X-Coalesce-Shm-Dim0": "4",
          "X-Coalesce-Shm-Dim1": "1"
        }
      })
    }

    for (const os of ["ios", "android"] as const) {
      currentGen = 1n
      const layer = makeFetchCoalesceBinaryPortLayer({ os, fetchImpl: fakeSchemeFetch })
      const okSnap = await Effect.runPromise(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* port.readSlot("voice.vad", 1n)
        }).pipe(Effect.provide(layer))
      )
      expect(Array.from(viewSlotAsFloat32Array(okSnap))).toEqual(Array.from(rawFloats))
      currentGen = 2n
      const staleRes = await Effect.runPromise(
        Effect.gen(function* () {
          const port = yield* CoalesceBinaryPort
          return yield* Effect.result(port.readSlot("voice.vad", 1n))
        }).pipe(Effect.provide(layer))
      )
      expect(staleRes._tag).toBe("Failure")
      if (staleRes._tag === "Failure") {
        expect(staleRes.failure.status).toBe(409)
        expect(staleRes.failure.activeGen).toBe(2n)
      }
    }
    expect(requestedUrls[0]).toBe("psionic://shm/voice.vad?gen=1")
    expect(requestedUrls[2]).toBe("https://appassets.psionic.openagents.com/__shm/voice.vad?gen=1")

    // Electron Desktop preload layer round-trip + 409 stale-generation check
    let desktopStored: { gen: bigint; bytes: Uint8Array; dtype: number; dim0: number; dim1: number } | undefined
    const desktopLayer = makeDesktopPreloadCoalesceBinaryPortLayer({
      coalesce: {
        writeBinarySlot: async (req) => {
          const nextGen = (desktopStored?.gen ?? 0n) + 1n
          const copy = new Uint8Array(req.payload.byteLength)
          copy.set(req.payload)
          desktopStored = {
            gen: nextGen,
            bytes: copy,
            dtype: req.dtype,
            dim0: req.dim0 ?? 0,
            dim1: req.dim1 ?? 0
          }
          return { ok: true, status: 200, slotId: req.slotId, generation: nextGen.toString(10) }
        },
        readBinarySlot: async (_slotId, expectedGen = 0n) => {
          if (!desktopStored) return { ok: false, status: 404, error: "slot_not_found" }
          const reqGen = BigInt(expectedGen)
          if (reqGen > 0n && reqGen !== desktopStored.gen) {
            return {
              ok: false,
              status: 409,
              generation: desktopStored.gen.toString(10),
              error: "stale_generation"
            }
          }
          return {
            ok: true,
            status: 200,
            generation: desktopStored.gen.toString(10),
            dtype: desktopStored.dtype,
            dim0: desktopStored.dim0,
            dim1: desktopStored.dim1,
            buffer: desktopStored.bytes.buffer.slice(0) as ArrayBuffer
          }
        }
      }
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort
        const w1 = yield* port.writeSlot({
          slotId: "desktop.embed",
          dtype: CSHM_DTYPE_F32,
          dim0: 4,
          dim1: 1,
          payload: rawFloats
        })
        expect(w1.generation).toBe(1n)
        const r1 = yield* port.readSlot("desktop.embed", 1n)
        expect(Array.from(viewSlotAsFloat32Array(r1))).toEqual(Array.from(rawFloats))
        yield* port.writeSlot({
          slotId: "desktop.embed",
          dtype: CSHM_DTYPE_F32,
          dim0: 4,
          dim1: 1,
          payload: rawFloats
        })
        const stale = yield* Effect.result(port.readSlot("desktop.embed", 1n))
        expect(stale._tag).toBe("Failure")
        if (stale._tag === "Failure") {
          expect(stale.failure.status).toBe(409)
          expect(stale.failure.activeGen).toBe(2n)
        }
      }).pipe(Effect.provide(desktopLayer))
    )

    // Real Electron main IPC (registerDesktopCoalesceBinaryIpcHandlers) -> preload decodePreloadCoalesceShmBuffer chain
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
    const ipcMod = (await import(
      pathToFileURL(path.join(repoRoot, "apps/desktop/src/main/ipc/coalesceBinaryIpc.ts")).href
    )) as {
      readonly DesktopCoalesceBinarySlotStore: new (opts?: { maxSlots?: number }) => unknown
      readonly registerDesktopCoalesceBinaryIpcHandlers: (
        ipcMainLike: {
          handle: (ch: string, fn: (event: unknown, raw?: unknown) => unknown) => void
          removeHandler: (ch: string) => void
        },
        opts?: { store?: unknown }
      ) => () => void
    }
    const preloadMod = (await import(
      pathToFileURL(path.join(repoRoot, "apps/desktop/src/preload/index.ts")).href
    )) as {
      readonly decodePreloadCoalesceShmBuffer: (framed: Uint8Array) => {
        readonly generation: bigint
        readonly dtype: number
        readonly flags: number
        readonly dim0: number
        readonly dim1: number
        readonly buffer: ArrayBuffer
      }
    }

    const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>()
    const store = new ipcMod.DesktopCoalesceBinarySlotStore({ maxSlots: 4 })
    const dispose = ipcMod.registerDesktopCoalesceBinaryIpcHandlers(
      {
        handle: (ch, fn) => {
          handlers.set(ch, fn)
        },
        removeHandler: (ch) => {
          handlers.delete(ch)
        }
      },
      { store }
    )
    const mainFrame = { url: "openagents://app/index.html" }
    const trustedEvt = {
      senderFrame: mainFrame,
      sender: { mainFrame, getURL: () => "openagents://app/index.html" }
    }
    const untrustedFrame = { url: "https://evil.example.org/" }
    const untrustedEvt = {
      senderFrame: untrustedFrame,
      sender: { mainFrame: untrustedFrame, getURL: () => "https://evil.example.org/" }
    }

    const writeHandler = handlers.get("oa:desktop:coalesce-shm-write")!
    const readHandler = handlers.get("oa:desktop:coalesce-shm-read")!
    expect(writeHandler(untrustedEvt, { slotId: "ipc.slot", dtype: CSHM_DTYPE_F32, payload: new Uint8Array(16) })).toMatchObject({
      ok: false,
      status: 403
    })

    const f32Vec = new Float32Array([0.5, -1.25, 4.0, 9.75])
    const wReply = writeHandler(trustedEvt, {
      slotId: "ipc.slot",
      dtype: CSHM_DTYPE_F32,
      dim0: 4,
      dim1: 1,
      payload: new Uint8Array(f32Vec.buffer)
    }) as { ok: boolean; status: number; generation: string }
    expect(wReply).toMatchObject({ ok: true, status: 200, generation: "1" })

    const rReply = readHandler(trustedEvt, { slotId: "ipc.slot", expectedGen: "1" }) as {
      ok: boolean
      status: number
      framedBytes: Uint8Array
    }
    expect(rReply.ok).toBe(true)
    const decodedPreload = preloadMod.decodePreloadCoalesceShmBuffer(rReply.framedBytes)
    expect(Array.from(new Float32Array(decodedPreload.buffer))).toEqual(Array.from(f32Vec))

    const tampered = new Uint8Array(rReply.framedBytes)
    tampered[CSHM_HEADER_BYTES] = (tampered[CSHM_HEADER_BYTES]! ^ 0xff) & 0xff
    expect(() => preloadMod.decodePreloadCoalesceShmBuffer(tampered)).toThrow()
    dispose()
  })
})
