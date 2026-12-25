/**
 * Black-box acceptance suite for Wave 1 `@openagentsinc/coalesce` (`#15054`) and
 * Effect-in-Coax root-only `Grant { via: [...] }` chains (`#15078`) per `SPEC.md` §2.1.C & §2.2.
 *
 * Keeps the evaluation yardstick independent of implementation internals while exercising
 * real wire bytes, path-confinement boundaries, stale-generation `409 Conflict` ABA fencing,
 * `42/42` RPC lockstep, and transitive capability grant chains.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PSIONIC_MOBILE_RPC_METHODS } from "@openagentsinc/shared/mobile-bridge.ts"
import { Cause, Effect, Exit } from "effect"
import { describe, expect, it } from "vitest"
import {
  COALESCE_CONTROL_RPC_METHODS,
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION,
  CoalesceBinaryPort,
  CoalesceBinaryPortError,
  CoalesceHostPort,
  CoalesceTearTestLayer,
  type CoalesceShmDtypeCode,
  createCoalesceTearSimulator,
  decodeCoalesceShmFrame,
  encodeCoalesceShmFrame,
  formatCoalesceShmUrl,
  isAdmittedCoalesceRpcMethod,
  isValidCoalesceShmSlotId,
  requireCapabilityGrant,
  verifyCapabilityGrantChain,
  viewSlotAsFloat32Array
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(PKG_ROOT, "../..")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")

const STRICT_WAVE1_GATE = process.env.WAVE1_GATE === "1"

const COALESCE_SHM_PROTO_FILE = path.join(REPO_ROOT, "protocols/proto/coalesce/coalesce-shm-v1.json")
const COALESCE_CORE_COAX_FILE = path.join(REPO_ROOT, "runtime/local/coalesce/coalesce-core.coax")
const CHECK_COALESCE_BRIDGE_SCRIPT = path.join(REPO_ROOT, "scripts/check-coalesce-bridge.mjs")
const EFFECT_BUDGET_SLICE_FILE = path.join(REPO_ROOT, "runtime/local/coalesce/effect-budget-slice.coax")

const SPEC_CSHM_MAGIC_BYTES = new Uint8Array([0x43, 0x53, 0x48, 0x4d]) // "CSHM"
const SPEC_CSHM_HEADER_BYTES = 32
const SPEC_CSHM_VERSION = 1
const SPEC_CSHM_MAX_PAYLOAD_BYTES = 67_108_864 // 64 MiB

/** Independent RFC/spec FNV-1a 32-bit oracle (`offset_basis = 0x811c9dc5`, `prime = 0x01000193`). */
const referenceFnv1a32 = (bytes: Uint8Array, seed = 0x811c9dc5): number => {
  let hash = seed >>> 0
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0
    hash ^= b
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

interface ReferenceShmFrameInput {
  readonly magic?: Uint8Array
  readonly version?: number
  readonly dtype: number
  readonly flags?: number
  readonly generation: bigint
  readonly byteLengthOverride?: number
  readonly dim0?: number
  readonly dim1?: number
  readonly payload?: Uint8Array
}

/** Builds a raw framed `CoalesceShmHeader + payload` byte array from independent spec rules. */
const packReferenceShmFrame = (input: ReferenceShmFrameInput): Uint8Array => {
  const payload = input.payload ?? new Uint8Array(0)
  const out = new Uint8Array(SPEC_CSHM_HEADER_BYTES + payload.byteLength)
  const magic = input.magic ?? SPEC_CSHM_MAGIC_BYTES
  out.set(magic.subarray(0, 4), 0)
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  const flags = (input.flags ?? 0) & 0xff
  const declaredByteLength = input.byteLengthOverride ?? payload.byteLength
  dv.setUint16(4, input.version ?? SPEC_CSHM_VERSION, true)
  dv.setUint8(6, input.dtype & 0xff)
  dv.setUint8(7, flags)
  dv.setBigUint64(8, BigInt.asUintN(64, input.generation), true)
  dv.setUint32(16, declaredByteLength >>> 0, true)
  dv.setUint32(24, (input.dim0 ?? 0) >>> 0, true)
  dv.setUint32(28, (input.dim1 ?? 0) >>> 0, true)

  let checksum = referenceFnv1a32(out.subarray(0, 20))
  if ((flags & CSHM_FLAG_PAYLOAD_CRC) !== 0) {
    checksum = referenceFnv1a32(payload, checksum)
  }
  dv.setUint32(20, checksum >>> 0, true)
  out.set(payload, SPEC_CSHM_HEADER_BYTES)
  return out
}

describe("Wave 1 Black-Box Acceptance: @openagentsinc/coalesce & Effect-in-Coax Grants (#15054, #15078)", () => {
  describe("1. 32-byte little-endian CoalesceShmHeader contract (SPEC.md §2.2.B)", () => {
    it("enforces exact 32-byte LE layout, dtype codes 0..5, 64 MiB ceiling, generation >= 1, and fnv1a32 integrity", () => {
      expect(CSHM_MAGIC).toBe("CSHM")
      expect(CSHM_VERSION).toBe(SPEC_CSHM_VERSION)
      expect(CSHM_HEADER_BYTES).toBe(SPEC_CSHM_HEADER_BYTES)
      expect(CSHM_MAX_SLOT_BYTES).toBe(SPEC_CSHM_MAX_PAYLOAD_BYTES)

      const validDtypes: ReadonlyArray<CoalesceShmDtypeCode> = [0, 1, 2, 3, 4, 5]
      for (const dtype of validDtypes) {
        const payload = new Uint8Array(16).fill(dtype + 1)
        const generation = 10n + BigInt(dtype)
        const encoded = encodeCoalesceShmFrame({
          dtype,
          flags: 0x03 | CSHM_FLAG_PAYLOAD_CRC,
          generation,
          payload,
          dim0: 4,
          dim1: 1
        })
        expect(encoded.byteLength).toBe(32 + payload.byteLength)
        expect(String.fromCharCode(encoded[0] ?? 0, encoded[1] ?? 0, encoded[2] ?? 0, encoded[3] ?? 0)).toBe("CSHM")

        const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength)
        expect(dv.getUint16(4, true)).toBe(1)
        expect(dv.getUint8(6)).toBe(dtype)
        expect(dv.getUint8(7)).toBe(0x03 | CSHM_FLAG_PAYLOAD_CRC)
        expect(dv.getBigUint64(8, true)).toBe(generation)
        expect(dv.getUint32(16, true)).toBe(16)
        const expectedCrc = referenceFnv1a32(payload, referenceFnv1a32(encoded.subarray(0, 20)))
        expect(dv.getUint32(20, true)).toBe(expectedCrc)
        expect(dv.getUint32(24, true)).toBe(4)
        expect(dv.getUint32(28, true)).toBe(1)

        // Independent oracle frame decodes identically via decodeCoalesceShmFrame
        const oracleFrame = packReferenceShmFrame({
          dtype,
          flags: 0x03 | CSHM_FLAG_PAYLOAD_CRC,
          generation,
          payload,
          dim0: 4,
          dim1: 1
        })
        expect(Array.from(encoded)).toEqual(Array.from(oracleFrame))

        const decoded = decodeCoalesceShmFrame(oracleFrame)
        expect(decoded).not.toBeNull()
        expect(decoded?.header.dtype).toBe(dtype)
        expect(decoded?.header.generation).toBe(generation)
        expect(decoded?.header.byteLength).toBe(16)
        expect(Array.from(decoded?.payload ?? [])).toEqual(Array.from(payload))
      }

      // Encoder hard-rejects generation == 0 and > 64 MiB ceiling
      expect(() =>
        encodeCoalesceShmFrame({
          dtype: 0,
          generation: 0n,
          payload: new Uint8Array(4)
        })
      ).toThrow(/generation/i)

      // Decoder hard-rejects bad magic, bad version, dtype >= 6, generation == 0, > 64 MiB, header tamper & payload tamper
      const samplePayload = new Uint8Array(8).fill(0x2a)
      expect(
        decodeCoalesceShmFrame(
          packReferenceShmFrame({
            magic: new Uint8Array([0x42, 0x41, 0x44, 0x21]),
            dtype: 0,
            generation: 1n,
            payload: samplePayload
          })
        )
      ).toBeNull()

      expect(
        decodeCoalesceShmFrame(
          packReferenceShmFrame({
            version: 2,
            dtype: 0,
            generation: 1n,
            payload: samplePayload
          })
        )
      ).toBeNull()

      expect(
        decodeCoalesceShmFrame(
          packReferenceShmFrame({
            dtype: 6,
            generation: 1n,
            payload: samplePayload
          })
        )
      ).toBeNull()

      expect(
        decodeCoalesceShmFrame(
          packReferenceShmFrame({
            dtype: 0,
            generation: 0n,
            payload: samplePayload
          })
        )
      ).toBeNull()

      expect(
        decodeCoalesceShmFrame(
          packReferenceShmFrame({
            dtype: 0,
            generation: 1n,
            byteLengthOverride: SPEC_CSHM_MAX_PAYLOAD_BYTES + 4,
            payload: samplePayload
          })
        )
      ).toBeNull()

      const headerTampered = encodeCoalesceShmFrame({
        dtype: 3,
        generation: 5n,
        payload: new Uint8Array(16)
      })
      headerTampered[20] = (headerTampered[20] ?? 0) ^ 0x01
      expect(decodeCoalesceShmFrame(headerTampered)).toBeNull()

      const payloadTampered = encodeCoalesceShmFrame({
        dtype: 3,
        flags: CSHM_FLAG_PAYLOAD_CRC,
        generation: 5n,
        payload: new Uint8Array(16).fill(7)
      })
      payloadTampered[35] = (payloadTampered[35] ?? 0) ^ 0x80
      expect(decodeCoalesceShmFrame(payloadTampered)).toBeNull()
    })

    it("validates coalesce-shm-v1.json proto registry entry and #authority runtime/local/coalesce/coalesce-core.coax", () => {
      expect(fs.existsSync(COALESCE_SHM_PROTO_FILE)).toBe(true)
      expect(fs.existsSync(COALESCE_CORE_COAX_FILE)).toBe(true)

      const protoText = fs.readFileSync(COALESCE_SHM_PROTO_FILE, "utf8")
      expect(protoText).toContain("CSHM")
      expect(protoText).toContain("67108864")

      const registryText = fs.readFileSync(
        path.join(REPO_ROOT, "protocols/proto/registry.json"),
        "utf8"
      )
      expect(registryText).toContain("coalesce-shm-v1.json")

      const coaxRes = spawnSync(COAX_BIN, ["test", COALESCE_CORE_COAX_FILE], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, SSH_CONNECTION: "1" }
      })
      expect(coaxRes.status, coaxRes.stderr || coaxRes.stdout).toBe(0)
    })
  })

  describe("2. psionic://shm & appassets/__shm path-confinement and 409 ABA protection (SPEC.md §2.2.B)", () => {
    it("enforces strict [a-zA-Z0-9._-]{1,64} slot confinement on both iOS and Android URL schemes", () => {
      for (const good of ["a", "pcm_ring-01.slot", "vision.patch_0", "A".repeat(64)]) {
        expect(isValidCoalesceShmSlotId(good)).toBe(true)
      }
      expect(formatCoalesceShmUrl("ios", "vision_patch_0", 42n)).toBe(
        "psionic://shm/vision_patch_0?gen=42"
      )
      expect(formatCoalesceShmUrl("android", "vision_patch_0", 42n)).toBe(
        "https://appassets.psionic.openagents.com/__shm/vision_patch_0?gen=42"
      )

      for (const bad of [
        "",
        ".",
        "..",
        "A".repeat(65),
        "../secret",
        "slot/../escape",
        "a..b",
        "nested/slot",
        "back\\slash",
        "space slot",
        "slot?gen=2",
        "slot#frag",
        "null\x00byte"
      ]) {
        expect(isValidCoalesceShmSlotId(bad)).toBe(false)
        expect(() => formatCoalesceShmUrl("ios", bad, 1n)).toThrow()
        expect(() => formatCoalesceShmUrl("android", bad, 1n)).toThrow()
      }
    })

    it("enforces zero-base64 Float32Array round-trips, 409 Conflict stale-gen ABA fencing, and retry recovery via CoalesceTearTestLayer", async () => {
      const sim = createCoalesceTearSimulator({ maxSlots: 8 })

      const program = Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort

        // 1. Write Float32Array to slot -> generation 1n -> exact zero-base64 IEEE-754 read
        const f32Gen1 = new Float32Array([0.25, -1.5, 3.125, 42.0])
        const snap1 = yield* port.writeSlot({
          slotId: "vision_patch_0",
          dtype: 3,
          payload: f32Gen1,
          dim0: 4,
          dim1: 1
        })
        expect(snap1.generation).toBe(1n)
        expect(snap1.buffer.byteLength).toBe(16)

        const read1 = yield* port.readSlot("vision_patch_0", 1n)
        expect(read1.generation).toBe(1n)
        expect(read1.buffer.byteLength).toBe(16)
        expect(Array.from(viewSlotAsFloat32Array(read1))).toEqual([0.25, -1.5, 3.125, 42.0])

        // 2. Overwrite slot -> advances monotonically to generation 2n
        const f32Gen2 = new Float32Array([9.0, 8.0, 7.0, 6.0])
        const snap2 = yield* port.writeSlot({
          slotId: "vision_patch_0",
          dtype: 3,
          payload: f32Gen2,
          dim0: 4,
          dim1: 1
        })
        expect(snap2.generation).toBe(2n)

        // 3. Reading with stale expectedGen = 1n MUST fail closed with HTTP 409 Conflict (`stale_generation`)
        const staleExit = yield* Effect.exit(port.readSlot("vision_patch_0", 1n))
        expect(Exit.isFailure(staleExit)).toBe(true)
        if (Exit.isFailure(staleExit)) {
          const err = Cause.squash(staleExit.cause)
          expect(err).toBeInstanceOf(CoalesceBinaryPortError)
          if (err instanceof CoalesceBinaryPortError) {
            expect(err.code).toBe("stale_generation")
            expect(err.status).toBe(409)
            expect(err.expectedGen).toBe(1n)
            expect(err.activeGen).toBe(2n)
          }
        }

        // 4. `readSlotWithRetry` recovers from stale generation 1n -> returns generation 2n cleanly
        const recovered = yield* sim.readSlotWithRetry("vision_patch_0", 1n, 2)
        expect(recovered.generation).toBe(2n)
        expect(Array.from(viewSlotAsFloat32Array(recovered))).toEqual([9.0, 8.0, 7.0, 6.0])

        // 5. Path traversal via service fails closed (`invalid_slot_id`, status 400)
        const traversalExit = yield* Effect.exit(port.readSlot("../etc/passwd", 0n))
        expect(Exit.isFailure(traversalExit)).toBe(true)
      })

      await Effect.runPromise(Effect.provide(program, sim.layer))
    })
  })

  describe("3. Root-only transitive Grant { via: [...] } chains & 49/49 RPC parity (SPEC.md §2.1.C & §2.2.A)", () => {
    it("locks exact 49/49 control RPC parity across shared, CoalesceHostPort, proto, and check-coalesce-bridge.mjs", () => {
      expect(PSIONIC_MOBILE_RPC_METHODS.length).toBe(49)
      expect(new Set(PSIONIC_MOBILE_RPC_METHODS).size).toBe(49)
      expect(COALESCE_CONTROL_RPC_METHODS).toEqual(PSIONIC_MOBILE_RPC_METHODS)
      expect(COALESCE_CONTROL_RPC_METHODS[0]).toBe("boot.getInitSnapshot")
      expect(COALESCE_CONTROL_RPC_METHODS).toContain("gpu.surface.set")
      expect(COALESCE_CONTROL_RPC_METHODS).toContain("pair.openNative")
      expect(COALESCE_CONTROL_RPC_METHODS).toContain("voice.dictationStart")

      const rpcProtoPath = path.join(REPO_ROOT, "protocols/proto/mobile/mobile-bridge-rpc-v1.json")
      const rpcProto = JSON.parse(fs.readFileSync(rpcProtoPath, "utf8")) as {
        readonly contracts?: ReadonlyArray<{ readonly methods?: ReadonlyArray<string> }>
      }
      expect(rpcProto.contracts?.[0]?.methods ?? []).toEqual([...PSIONIC_MOBILE_RPC_METHODS])

      for (const method of PSIONIC_MOBILE_RPC_METHODS) {
        expect(isAdmittedCoalesceRpcMethod(method)).toBe(true)
      }
      for (const rogue of ["", "wallet.sendSats", "eval.exec", "hosts.list "]) {
        expect(isAdmittedCoalesceRpcMethod(rogue)).toBe(false)
      }

      const bridgeRes = spawnSync(process.execPath, [CHECK_COALESCE_BRIDGE_SCRIPT], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, SSH_CONNECTION: "1" }
      })
      expect(bridgeRes.status, bridgeRes.stderr || bridgeRes.stdout).toBe(0)
    })

    it("enforces root-only transitive Grant { via: [...] } hop chains in CoalesceHostPort & CoalesceTearTestLayer", async () => {
      const rootGrants = [
        {
          via: ["plugin_alpha", "sub_surface"],
          capabilities: ["gpu.nativeUnderlay", "camera"]
        }
      ] as const

      expect(
        verifyCapabilityGrantChain(rootGrants, ["plugin_alpha", "sub_surface"], "gpu.nativeUnderlay")
      ).toBe(true)
      // Unauthorized transitive hop, reordered chain, empty via, or missing capability must fail closed
      expect(
        verifyCapabilityGrantChain(rootGrants, ["plugin_alpha", "rogue_hop"], "gpu.nativeUnderlay")
      ).toBe(false)
      expect(
        verifyCapabilityGrantChain(rootGrants, ["sub_surface", "plugin_alpha"], "gpu.nativeUnderlay")
      ).toBe(false)
      expect(verifyCapabilityGrantChain(rootGrants, ["plugin_alpha"], "gpu.nativeUnderlay")).toBe(
        false
      )
      expect(verifyCapabilityGrantChain(rootGrants, [], "gpu.nativeUnderlay")).toBe(false)
      expect(
        verifyCapabilityGrantChain(rootGrants, ["plugin_alpha", "sub_surface"], "biometrics")
      ).toBe(false)

      const checkEffect = Effect.gen(function* () {
        const host = yield* CoalesceHostPort
        yield* host.checkGrant(["plugin_alpha", "sub_surface"], "camera")
        const denied = yield* Effect.exit(
          host.checkGrant(["plugin_alpha", "untrusted_leaf"], "camera")
        )
        expect(Exit.isFailure(denied)).toBe(true)
        expect(JSON.stringify(denied)).toContain("E0618")

        const directDenied = yield* Effect.exit(
          requireCapabilityGrant(rootGrants, ["plugin_alpha", "sub_surface"], "psionic.weights.download")
        )
        expect(Exit.isFailure(directDenied)).toBe(true)
      })

      await Effect.runPromise(
        Effect.provide(checkEffect, CoalesceTearTestLayer({ grants: rootGrants }))
      )
    })

    it.skipIf(!STRICT_WAVE1_GATE && !fs.existsSync(EFFECT_BUDGET_SLICE_FILE))(
      "enforces compiler root-only coax.toml grants = [{ via = [...] }] capability chains (E0618)",
      () => {
        expect(fs.existsSync(EFFECT_BUDGET_SLICE_FILE)).toBe(true)

        const sliceRes = spawnSync(COAX_BIN, ["test", EFFECT_BUDGET_SLICE_FILE], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 60_000,
          env: { ...process.env, SSH_CONNECTION: "1", COAX_COMPTIME_DIFF: "1" }
        })
        expect(sliceRes.status, sliceRes.stderr || sliceRes.stdout).toBe(0)

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-coalesce-grants-bb-"))
        try {
          fs.mkdirSync(path.join(tmpDir, "pkg_a"), { recursive: true })
          fs.mkdirSync(path.join(tmpDir, "pkg_b"), { recursive: true })

          fs.writeFileSync(
            path.join(tmpDir, "pkg_b/leaf.coax"),
            [
              "GpuSurface :: #service {",
              "  ping :: () -> s32 #effects(GpuSurface);",
              "};",
              "leaf_draw :: () -> s32 #effects(GpuSurface) {",
              "  return GpuSurface.ping();",
              "}",
              ""
            ].join("\n")
          )

          fs.writeFileSync(
            path.join(tmpDir, "pkg_a/mid.coax"),
            [
              '#load "@pkg_b/leaf.coax";',
              "mid_draw :: () -> s32 #effects(GpuSurface) {",
              "  return leaf_draw();",
              "}",
              ""
            ].join("\n")
          )

          fs.writeFileSync(
            path.join(tmpDir, "main.coax"),
            [
              '#load "@pkg_a/mid.coax";',
              "GpuSimLayer :: #layer GpuSurface {",
              "  ping :: () -> s32 #pure { return 7; }",
              "};",
              '#test "authorized via chain succeeds" {',
              "  #provide(GpuSimLayer) {",
              "    #assert mid_draw() == 7;",
              "  }",
              "}",
              ""
            ].join("\n")
          )

          // 1. Authorized transitive `via = ["pkg_a", "pkg_b"]` succeeds
          fs.writeFileSync(
            path.join(tmpDir, "coax.toml"),
            [
              "[packages.pkg_a]",
              'root = "pkg_a"',
              "[packages.pkg_b]",
              'root = "pkg_b"',
              "",
              "[[grants]]",
              'via = ["pkg_a", "pkg_b"]',
              'services = ["GpuSurface"]',
              ""
            ].join("\n")
          )
          const okRes = spawnSync(COAX_BIN, ["test", path.join(tmpDir, "main.coax")], {
            cwd: tmpDir,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(okRes.status, okRes.stderr || okRes.stdout).toBe(0)

          // 2. Unauthorized transitive hop (`via = ["pkg_a"]` missing `"pkg_b"`) fails closed with E0618
          fs.writeFileSync(
            path.join(tmpDir, "coax.toml"),
            [
              "[packages.pkg_a]",
              'root = "pkg_a"',
              "[packages.pkg_b]",
              'root = "pkg_b"',
              "",
              "[[grants]]",
              'via = ["pkg_a"]',
              'services = ["GpuSurface"]',
              ""
            ].join("\n")
          )
          const badHopRes = spawnSync(COAX_BIN, ["check", path.join(tmpDir, "main.coax")], {
            cwd: tmpDir,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(badHopRes.status).not.toBe(0)
          expect(`${badHopRes.stdout}\n${badHopRes.stderr}`).toContain("E0618")

          // 3. Ungranted service capability (`services = ["AudioInput"]`) fails closed with E0618
          fs.writeFileSync(
            path.join(tmpDir, "coax.toml"),
            [
              "[packages.pkg_a]",
              'root = "pkg_a"',
              "[packages.pkg_b]",
              'root = "pkg_b"',
              "",
              "[[grants]]",
              'via = ["pkg_a", "pkg_b"]',
              'services = ["AudioInput"]',
              ""
            ].join("\n")
          )
          const badCapRes = spawnSync(COAX_BIN, ["check", path.join(tmpDir, "main.coax")], {
            cwd: tmpDir,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(badCapRes.status).not.toBe(0)
          expect(`${badCapRes.stdout}\n${badCapRes.stderr}`).toContain("E0618")
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      }
    )
  })
})
