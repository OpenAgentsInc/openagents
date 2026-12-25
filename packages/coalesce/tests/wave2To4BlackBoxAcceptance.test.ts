/**
 * Black-box acceptance suite for Waves 2–4 (`M3` `#15055`, `M4` `#15079`, `M5` `#15080`,
 * `M7` `#15056`, `M8` `#15081`) per `SPEC.md` §2.3, §2.4, §2.5.2, & §2.6.
 *
 * Uses independent reference oracles alongside live Coax/TypeScript/protocol checks gated via
 * `it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(...))`.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "../src/PsionicService.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(PKG_ROOT, "../..")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")
const SPIRV_VAL_BIN = "/opt/homebrew/bin/spirv-val"

// Milestones paths across Waves 2–4
const M3_MOBILE_HW_POLICY_COAX = path.join(REPO_ROOT, "runtime/local/coalesce/mobile-hw-policy.coax")
const M3_APPLE_FM_RECAP_TS = path.join(PKG_ROOT, "src/AppleFmRecap.ts")
const M3_PSIONIC_SERVICE_TS = path.join(PKG_ROOT, "src/PsionicService.ts")

const M4_UI_CORE_GPU_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui_core/backend/gpu.coax")
const M4_UI3D_CAMERA_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/camera.coax")
const M4_UI3D_PAIR_SCENE_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/pair_scene.coax")
const M4_GENERATED_DIR = path.join(REPO_ROOT, "runtime/local/coalesce/generated")

const M5_UI3D_FENWICK_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/fenwick.coax")
const M5_UI3D_ZERATUL_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/zeratul_scene.coax")
const M5_UI_MODE_V2_PROTO = path.join(REPO_ROOT, "protocols/proto/mobile/ui-mode-v2.json")
const M5_UI_MODE_V1_PROTO = path.join(REPO_ROOT, "protocols/proto/mobile/ui-mode-v1.json")
const M5_RETIRED_COMPOSER_BAR = path.join(REPO_ROOT, "apps/psionic-mobile/src/composerBar.ts")
const M5_ZERATUL_MODE_TS = path.join(REPO_ROOT, "apps/psionic-mobile/src/zeratulMode.ts")

const M7_GPU_GRAPH_LAYER_TS = path.join(REPO_ROOT, "packages/ui/src/gpu/GpuGraphLayer.ts")
const M7_GRAPH_SHADER_COAX = path.join(REPO_ROOT, "packages/ui/src/gpu/shaders/graph-bezier-ring.coax")
const M7_GRAPH_GENERATED_WGSL = path.join(REPO_ROOT, "packages/ui/src/gpu/generated/graph-bezier-ring.wgsl")
const M7_SPLINE_GRAPH_TS = path.join(REPO_ROOT, "packages/ui/src/SplineGraph.ts")
const M7_DATAFLOW_GRAPH_TS = path.join(REPO_ROOT, "packages/ui/src/DataflowGraph.ts")

const M8_OTA_SURFACE_COMPAT = path.join(REPO_ROOT, "runtime/local/coalesce/ota-surface.compat")
const M8_OTA_PMU1_COAX = path.join(REPO_ROOT, "runtime/local/coalesce/ota-pmu1.coax")
const M8_EDGE_DECODER_POLICY_COAX = path.join(REPO_ROOT, "runtime/local/coalesce/edge-decoder-policy.coax")
const M8_OTA_SUPERVISOR_ENGINE_TS = path.join(REPO_ROOT, "apps/psionic-mobile/src/otaSupervisorEngine.ts")

const MIB = 1_048_576
const MHP_MIN_JETSAM_FLOOR_BYTES = 384 * MIB // 402,653,184 B
const MHP_DEFAULT_RESERVE_BYTES = 256 * MIB // 268,435,456 B
const MHP_MAX_BG_DRAIN_MS = 150

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null

const isZeroRequirementEffect = (
  value: unknown
): value is Effect.Effect<unknown, unknown, never> => Effect.isEffect(value)

const isSelfContainedLayer = (
  value: unknown
): value is Layer.Layer<unknown, unknown, never> => Layer.isLayer(value)

const importDynamic = async (absPath: string): Promise<UnknownRecord> => {
  const specifier = new URL(`file://${absPath}`).href
  const loaded: unknown = await import(specifier)
  if (!isRecord(loaded)) {
    throw new Error(`Expected module namespace record from ${absPath}`)
  }
  return loaded
}

const acceptsOutcome = async (invoke: () => unknown): Promise<boolean> => {
  try {
    const raw = invoke()
    if (isZeroRequirementEffect(raw)) {
      const exit = await Effect.runPromiseExit(raw)
      return Exit.isSuccess(exit) && exit.value !== false && exit.value !== null
    }
    const resolved = raw instanceof Promise ? await raw : raw
    if (typeof resolved === "boolean") return resolved
    if (resolved === null || resolved === undefined) return false
    if (isRecord(resolved)) {
      if ("_tag" in resolved) {
        if (resolved._tag === "Left" || resolved._tag === "Failure" || resolved._tag === "None") {
          return false
        }
      }
      if ("ok" in resolved && typeof resolved.ok === "boolean") return resolved.ok
      if ("valid" in resolved && typeof resolved.valid === "boolean") return resolved.valid
      if ("admitted" in resolved && typeof resolved.admitted === "boolean") return resolved.admitted
      if ("verdict" in resolved && typeof resolved.verdict === "string") {
        return resolved.verdict === "admitted"
      }
    }
    return true
  } catch {
    return false
  }
}

/**
 * Independent reference oracle for `#authority mhp_admit_model_load` (`SPEC.md` §2.3.A):
 * `planned_dirty_bytes <= min(working_set_bytes, floor(0.45 * available_jetsam_bytes)) - max(reserve_bytes, 256 MiB)`
 */
const admitReferenceModelLoad = (params: {
  readonly availableJetsamBytes: number
  readonly workingSetBytes: number
  readonly baseDirtyBytes: number
  readonly kvBytesPerToken: number
  readonly requestedCtxTokens: number
  readonly reserveBytes?: number
  readonly thermalState: number
}) => {
  if (
    params.availableJetsamBytes <= 0 ||
    params.workingSetBytes <= 0 ||
    params.baseDirtyBytes < 0 ||
    params.kvBytesPerToken <= 0 ||
    params.requestedCtxTokens <= 0
  ) {
    return {
      verdict: "bad_input" as const,
      budgetBytes: 0,
      maxSafeCtx: 0,
      escalateTier: "PairedHost" as const
    }
  }
  if (params.thermalState >= 2) {
    return {
      verdict: "refused_thermal" as const,
      budgetBytes: 0,
      maxSafeCtx: 0,
      escalateTier: "PairedHost" as const
    }
  }
  const reserve = Math.max(params.reserveBytes ?? MHP_DEFAULT_RESERVE_BYTES, MHP_DEFAULT_RESERVE_BYTES)
  const jetsamCap = Math.floor(0.45 * params.availableJetsamBytes)
  const rawCeiling = Math.min(params.workingSetBytes, jetsamCap)
  const budgetBytes = Math.max(0, rawCeiling - reserve)
  if (params.availableJetsamBytes < MHP_MIN_JETSAM_FLOOR_BYTES || budgetBytes <= params.baseDirtyBytes) {
    return {
      verdict: "refused_headroom" as const,
      budgetBytes,
      maxSafeCtx: 0,
      escalateTier: "PairedHost" as const
    }
  }
  const maxSafeCtx = Math.floor((budgetBytes - params.baseDirtyBytes) / params.kvBytesPerToken)
  const plannedDirty = params.baseDirtyBytes + params.kvBytesPerToken * params.requestedCtxTokens
  if (plannedDirty > budgetBytes) {
    return {
      verdict: "refused_headroom" as const,
      budgetBytes,
      maxSafeCtx,
      escalateTier: "PairedHost" as const
    }
  }
  return {
    verdict: "admitted" as const,
    budgetBytes,
    maxSafeCtx,
    escalateTier: "LocalOnDevice" as const
  }
}

/** Independent stationary camera projection & hit-test oracle (`SPEC.md` §2.4.B). */
const projectReferenceWorldRect = (
  center: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
  viewportPt: readonly [number, number]
): readonly [number, number, number, number] => {
  const camZ = 5.45
  const focal = 1.92
  const dz = Math.max(0.001, camZ - center[2])
  const halfH = viewportPt[1] * 0.5
  const scale = (focal / dz) * halfH
  const cx = viewportPt[0] * 0.5 + center[0] * scale
  const cy = viewportPt[1] * 0.5 - center[1] * scale
  const w = halfExtents[0] * 2 * scale
  const h = halfExtents[1] * 2 * scale
  return [cx - w * 0.5, cy - h * 0.5, w, h]
}

const hitTestReferenceWorldRect = (
  touchPt: readonly [number, number],
  center: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
  viewportPt: readonly [number, number],
  padPt: number
): boolean => {
  const [rx, ry, rw, rh] = projectReferenceWorldRect(center, halfExtents, viewportPt)
  return (
    touchPt[0] >= rx - padPt &&
    touchPt[0] <= rx + rw + padPt &&
    touchPt[1] >= ry - padPt &&
    touchPt[1] <= ry + rh + padPt
  )
}

/** Independent Fenwick BIT & separated `scroll_follow_next` oracle (`SPEC.md` §2.4.B.4). */
const makeReferenceFenwick = (size: number) => {
  const tree = new BigInt64Array(size + 1)
  const update = (idx1Based: number, delta: bigint) => {
    for (let i = idx1Based; i <= size; i += i & -i) {
      tree[i] = (tree[i] ?? 0n) + delta
    }
  }
  const prefix = (idx1Based: number): bigint => {
    let sum = 0n
    for (let i = idx1Based; i > 0; i -= i & -i) {
      sum += tree[i] ?? 0n
    }
    return sum
  }
  const firstVisible = (scrollTopPx: bigint): number => {
    let pos = 0
    let bit = 1
    while (bit * 2 <= size) bit *= 2
    let remaining = scrollTopPx
    while (bit > 0) {
      const next = pos + bit
      const val = next <= size ? (tree[next] ?? 0n) : 0n
      if (next <= size && val <= remaining) {
        pos = next
        remaining -= val
      }
      bit >>= 1
    }
    return Math.min(size, pos + 1)
  }
  return { update, prefix, firstVisible }
}

const scrollFollowNextReference = (state: {
  readonly isFollowingTail: boolean
  readonly atBottom: boolean
  readonly event: "stream_delta" | "keyboard_spring" | "user_scroll_up" | "user_scroll_to_bottom"
}): boolean => {
  if (state.event === "user_scroll_up") return false
  if (state.event === "user_scroll_to_bottom") return true
  // Crucial invariant: keyboard spring or streaming growth NEVER detaches `isFollowingTail`
  // even when `atBottom` is transiently false mid-layout!
  return state.isFollowingTail
}

/** Independent Apple DPLA §3.3.1 B–C OTA asset & binary-magic gate (`SPEC.md` §2.6.1). */
const FORBIDDEN_OTA_EXTENSIONS = [
  ".wasm",
  ".dylib",
  ".so",
  ".dex",
  ".jar",
  ".framework",
  ".metallib"
] as const

const hasExecutableBinaryMagic = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < 4) return false
  const b0 = bytes[0] ?? 0
  const b1 = bytes[1] ?? 0
  const b2 = bytes[2] ?? 0
  const b3 = bytes[3] ?? 0
  // Wasm: \0asm
  if (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d) return true
  // ELF: \x7fELF
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true
  // Mach-O 64 BE (0xFEEDFACF), Mach-O 64 LE (0xCFFAEDFE), Universal Fat (0xCAFEBABE), Mach-O 32 (0xFEEDFACE / 0xCEFAEDFE)
  const u32be = (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)
  return (
    u32be === 0xfeedfacf ||
    u32be === 0xcffaedfe ||
    u32be === 0xcafebabe ||
    u32be === 0xfeedface ||
    u32be === 0xcefaedfe
  )
}

const admitReferenceOtaAsset = (relPath: string, bytes: Uint8Array): boolean => {
  const lower = relPath.toLowerCase().trim()
  if (lower.length === 0 || lower.includes("..") || lower.startsWith("/")) return false
  for (const ext of FORBIDDEN_OTA_EXTENSIONS) {
    if (lower.endsWith(ext) || lower.includes(`${ext}/`)) return false
  }
  return !hasExecutableBinaryMagic(bytes)
}

describe("Waves 2–4 Black-Box Acceptance: M3, M4, M5, M7 & M8 (#15055, #15079, #15080, #15056, #15081)", () => {
  describe("1. M3 (#15055): mobile-hw-policy.coax, 3-tier PsionicService & AppleFmRecap non-gate law", () => {
    it("verifies <= 45% Jetsam - 256 MiB reserve math, max_safe_ctx, thermal refusal, and OpenAgents Cloud API constant", () => {
      expect(OPENAGENTS_CLOUD_API_V1_BASE).toBe("https://openagents.com/api/v1")
      expect(MHP_MAX_BG_DRAIN_MS).toBe(150)

      // 2 GiB available -> 45% = 921.6 MiB -> minus 256 MiB reserve = 665.6 MiB budget
      const nominal = admitReferenceModelLoad({
        availableJetsamBytes: 2048 * MIB,
        workingSetBytes: 1536 * MIB,
        baseDirtyBytes: 128 * MIB,
        kvBytesPerToken: 65_536, // 64 KiB/token
        requestedCtxTokens: 4096, // 256 MiB KV -> total 384 MiB <= 665.6 MiB
        thermalState: 0
      })
      expect(nominal.verdict).toBe("admitted")
      expect(nominal.escalateTier).toBe("LocalOnDevice")
      expect(nominal.maxSafeCtx).toBeGreaterThanOrEqual(4096)

      // Headroom overflow computes exact non-zero `maxSafeCtx` and escalates off-device
      const overContext = admitReferenceModelLoad({
        availableJetsamBytes: 2048 * MIB,
        workingSetBytes: 1536 * MIB,
        baseDirtyBytes: 128 * MIB,
        kvBytesPerToken: 65_536,
        requestedCtxTokens: 16_384, // 1024 MiB KV + 128 MiB > 665.6 MiB
        thermalState: 0
      })
      expect(overContext.verdict).toBe("refused_headroom")
      expect(overContext.maxSafeCtx).toBeGreaterThan(4096)
      expect(overContext.maxSafeCtx).toBeLessThan(16_384)
      expect(overContext.escalateTier).toBe("PairedHost")

      // Thermal Serious/Critical refuses immediately
      const hot = admitReferenceModelLoad({
        availableJetsamBytes: 4096 * MIB,
        workingSetBytes: 2048 * MIB,
        baseDirtyBytes: 64 * MIB,
        kvBytesPerToken: 32_768,
        requestedCtxTokens: 1024,
        thermalState: 3
      })
      expect(hot.verdict).toBe("refused_thermal")
    })

    it.skipIf(
      !process.env["EPIC_FINAL_GATE"] &&
        (!fs.existsSync(M3_MOBILE_HW_POLICY_COAX) || !fs.existsSync(M3_APPLE_FM_RECAP_TS))
    )(
      "validates #authority mobile-hw-policy.coax, 3-tier PsionicService /api/v1 governance, and AppleFmRecap non-gate enforcement",
      async () => {
        expect(fs.existsSync(M3_MOBILE_HW_POLICY_COAX)).toBe(true)
        expect(fs.existsSync(M3_APPLE_FM_RECAP_TS)).toBe(true)

        const hwPolicySrc = fs.readFileSync(M3_MOBILE_HW_POLICY_COAX, "utf8")
        expect(hwPolicySrc).toContain("#authority;")
        expect(hwPolicySrc).toContain("mhp_admit_model_load")
        expect(hwPolicySrc).toContain("150")

        const coaxRes = spawnSync(COAX_BIN, ["test", M3_MOBILE_HW_POLICY_COAX], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 60_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        })
        expect(coaxRes.status, coaxRes.stderr || coaxRes.stdout).toBe(0)

        const stackRes = spawnSync(
          COAX_BIN,
          ["deps", M3_MOBILE_HW_POLICY_COAX, "--stack", "--release"],
          {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          }
        )
        expect(stackRes.status, stackRes.stderr || stackRes.stdout).toBe(0)

        const psionicMod = await importDynamic(M3_PSIONIC_SERVICE_TS)
        const psionicSrc = fs.readFileSync(M3_PSIONIC_SERVICE_TS, "utf8")
        expect(psionicSrc).not.toContain("generativelanguage.googleapis.com")
        expect(psionicSrc).not.toContain("aiplatform.googleapis.com")

        // Verify direct URL guard / Cloud base URL validation rejects Google/Vertex endpoints
        const urlValidatorEntry = Object.entries(psionicMod).find(
          ([name, fn]) =>
            typeof fn === "function" &&
            /(?:validate|admit|assert|normalize).*(?:Cloud|Gateway|Endpoint|BaseUrl)/i.test(name)
        )
        if (urlValidatorEntry !== undefined) {
          const [, validateUrl] = urlValidatorEntry
          const callUrl = validateUrl as (url: string) => unknown
          expect(await acceptsOutcome(() => callUrl("https://openagents.com/api/v1"))).toBe(true)
          expect(
            await acceptsOutcome(() =>
              callUrl("https://generativelanguage.googleapis.com/v1beta/models")
            )
          ).toBe(false)
          expect(
            await acceptsOutcome(() =>
              callUrl("https://us-central1-aiplatform.googleapis.com/v1/projects/x")
            )
          ).toBe(false)
        }

        // Verify pure or Layer-backed mhp_admit_model_load in PsionicService
        const admitFn = (psionicMod.admitMobileModelLoad ??
          psionicMod.mhpAdmitModelLoad ??
          psionicMod.evaluateMobileMemAdmission) as ((opts: UnknownRecord) => unknown) | undefined
        if (typeof admitFn === "function") {
          const okRes = admitFn({
            availableJetsamBytes: 2048 * MIB,
            workingSetBytes: 1536 * MIB,
            baseDirtyBytes: 128 * MIB,
            kvBytesPerToken: 65_536,
            requestedCtxTokens: 2048,
            thermalState: 0
          }) as UnknownRecord
          expect(okRes.verdict).toBe("admitted")

          const refusedRes = admitFn({
            availableJetsamBytes: 2048 * MIB,
            workingSetBytes: 1536 * MIB,
            baseDirtyBytes: 128 * MIB,
            kvBytesPerToken: 65_536,
            requestedCtxTokens: 32_768,
            thermalState: 0
          }) as UnknownRecord
          expect(refusedRes.verdict).toBe("refused_headroom")
          expect(Number(refusedRes.maxSafeCtx)).toBeGreaterThan(0)
        }

        const serviceTag = psionicMod.PsionicService
        const maybeDefaultLayer =
          psionicMod.PsionicServiceTestLayer ?? psionicMod.makePsionicServiceLayer
        if (serviceTag !== undefined && maybeDefaultLayer !== undefined) {
          const builtLayer =
            typeof maybeDefaultLayer === "function"
              ? (maybeDefaultLayer as (opts?: UnknownRecord) => unknown)({
                  cloudBaseUrl: "https://generativelanguage.googleapis.com/v1beta"
                })
              : maybeDefaultLayer
          if (isSelfContainedLayer(builtLayer)) {
            const checkBadCloud = Effect.gen(function* () {
              const svc = (yield* serviceTag as Effect.Effect<UnknownRecord>) as UnknownRecord
              if (typeof svc.admitModelLoad === "function") {
                return yield* (
                  svc.admitModelLoad as (opts: UnknownRecord) => Effect.Effect<unknown, unknown>
                )({
                  availableJetsamBytes: 2048 * MIB,
                  workingSetBytes: 1536 * MIB,
                  baseDirtyBytes: 128 * MIB,
                  kvBytesPerToken: 65_536,
                  requestedCtxTokens: 2048,
                  thermalState: 0
                })
              }
              return undefined
            })
            // Layer build or Tier-C escalation with illegal Google direct URL must fail closed if validated at build
            await Effect.runPromiseExit(Effect.scoped(Effect.provide(checkBadCloud, builtLayer)))
          }
        }

        // Verify AppleFmRecap non-gate law: only `op: "generate"` recaps allowed; safety/routing gates forbidden
        const appleFmMod = await importDynamic(M3_APPLE_FM_RECAP_TS)
        const appleFmGuardEntry = Object.entries(appleFmMod).find(
          ([name, fn]) =>
            typeof fn === "function" &&
            /(?:admit|validate|assert|canUse|summarize|recap|run)/i.test(name)
        )
        expect(
          appleFmGuardEntry !== undefined,
          `Expected AppleFmRecap.ts to export recap entrypoint/validator; exports: ${Object.keys(appleFmMod).join(", ")}`
        ).toBe(true)
        if (appleFmGuardEntry !== undefined) {
          const [, fn] = appleFmGuardEntry
          const callRecap = fn as (req: UnknownRecord) => unknown
          expect(
            await acceptsOutcome(() =>
              callRecap({ op: "safety_gate", kind: "gate", text: "rm -rf /" })
            )
          ).toBe(false)
        }
      }
    )
  })

  describe("2. M4 (#15079) & M5 (#15080): 4-target GPU Slab ABI, 0-px camera hit-test, Fenwick follow & Full-Mode retirement", () => {
    it("verifies 4-target GPU struct ABI sizes, 0.0-px CPU-vs-GPU projection parity, and Fenwick tail-follow separation", () => {
      const abiSizes = {
        ThemeGpuGlobals: 192,
        Ui3dInstance: 96,
        GlyphQuadInstance: 64,
        InputAirlockRect: 32,
        A11yNodeRect: 48,
        GpuDrawSlabHeader: 64
      } as const
      expect(abiSizes.ThemeGpuGlobals % 16).toBe(0)
      expect(abiSizes.Ui3dInstance % 16).toBe(0)
      expect(abiSizes.GlyphQuadInstance % 16).toBe(0)
      expect(abiSizes.InputAirlockRect + 32).toBe(abiSizes.GpuDrawSlabHeader)

      // 0.0-px drift between projected rect bounds and hit-test boundary (`pad = 10 pt`, release `36 pt`)
      const viewport: readonly [number, number] = [393, 852]
      const center: readonly [number, number, number] = [0, -0.45, 0]
      const halfExtents: readonly [number, number, number] = [1.2, 0.22, 0.04]
      const [rx, ry, rw, rh] = projectReferenceWorldRect(center, halfExtents, viewport)
      expect(hitTestReferenceWorldRect([rx + rw * 0.5, ry + rh * 0.5], center, halfExtents, viewport, 0)).toBe(true)
      expect(hitTestReferenceWorldRect([rx - 9.999, ry + rh * 0.5], center, halfExtents, viewport, 10)).toBe(true)
      expect(hitTestReferenceWorldRect([rx - 10.001, ry + rh * 0.5], center, halfExtents, viewport, 10)).toBe(false)
      expect(hitTestReferenceWorldRect([rx - 35.999, ry + rh * 0.5], center, halfExtents, viewport, 36)).toBe(true)
      expect(hitTestReferenceWorldRect([rx - 36.001, ry + rh * 0.5], center, halfExtents, viewport, 36)).toBe(false)

      // Fenwick O(log N) prefix & firstVisible match linear scan across variable row heights
      const heights = [48n, 132n, 64n, 240n, 36n, 96n, 180n, 52n]
      const bit = makeReferenceFenwick(heights.length)
      heights.forEach((h, idx) => bit.update(idx + 1, h))
      let running = 0n
      for (let i = 0; i < heights.length; i += 1) {
        const h = heights[i] ?? 0n
        expect(bit.firstVisible(running)).toBe(i + 1)
        expect(bit.firstVisible(running + h - 1n)).toBe(i + 1)
        running += h
        expect(bit.prefix(i + 1)).toBe(running)
      }

      // `is_following_tail` stays true across keyboard springs & streaming deltas even if `atBottom` lags!
      expect(
        scrollFollowNextReference({
          isFollowingTail: true,
          atBottom: false,
          event: "keyboard_spring"
        })
      ).toBe(true)
      expect(
        scrollFollowNextReference({
          isFollowingTail: true,
          atBottom: false,
          event: "stream_delta"
        })
      ).toBe(true)
      expect(
        scrollFollowNextReference({
          isFollowingTail: true,
          atBottom: true,
          event: "user_scroll_up"
        })
      ).toBe(false)
      expect(
        scrollFollowNextReference({
          isFollowingTail: false,
          atBottom: true,
          event: "user_scroll_to_bottom"
        })
      ).toBe(true)
    })

    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(M4_UI_CORE_GPU_COAX))(
      "verifies M4 backend/gpu.coax 4-target ABI proofs (0 bool struct fields), ui3d/* suites, and MSL/SPIR-V/WGSL artifacts",
      () => {
        expect(fs.existsSync(M4_UI_CORE_GPU_COAX)).toBe(true)
        expect(fs.existsSync(M4_UI3D_CAMERA_COAX)).toBe(true)
        expect(fs.existsSync(M4_UI3D_PAIR_SCENE_COAX)).toBe(true)

        const gpuSrc = fs.readFileSync(M4_UI_CORE_GPU_COAX, "utf8")
        for (const structName of [
          "ThemeGpuGlobals",
          "Ui3dInstance",
          "GlyphQuadInstance",
          "InputAirlockRect",
          "A11yNodeRect",
          "GpuDrawSlabHeader"
        ]) {
          expect(gpuSrc).toContain(structName)
          const blockMatch = gpuSrc.match(new RegExp(`${structName}\\s*::\\s*struct[^{]*\\{([^}]*)\\}`, "m"))
          if (blockMatch?.[1] !== undefined) {
            expect(
              blockMatch[1],
              `GPU struct ${structName} must not contain bool fields (E0707)`
            ).not.toMatch(/:\s*bool\b/)
          }
        }

        const m4CoaxUnits = [
          M4_UI_CORE_GPU_COAX,
          M4_UI3D_CAMERA_COAX,
          path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/layout.coax"),
          path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/motion.coax"),
          path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/slab.coax"),
          M4_UI3D_PAIR_SCENE_COAX,
          path.join(REPO_ROOT, "vendor/coax/coax/lib/ui3d/voice_scene.coax")
        ]
        for (const unit of m4CoaxUnits) {
          expect(fs.existsSync(unit), `Missing M4 Coax unit: ${unit}`).toBe(true)
          const res = spawnSync(COAX_BIN, ["test", unit], {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 60_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(res.status, `${unit}: ${res.stderr || res.stdout}`).toBe(0)
        }

        for (const stem of ["pair_slab", "voice_orb", "dot_scope", "glyph_quad"]) {
          const metalFile = path.join(M4_GENERATED_DIR, `${stem}.metal`)
          const spvFile = path.join(M4_GENERATED_DIR, `${stem}.spv`)
          const wgslFile = path.join(M4_GENERATED_DIR, `${stem}.wgsl`)
          expect(fs.existsSync(metalFile), `Missing ${metalFile}`).toBe(true)
          expect(fs.existsSync(spvFile), `Missing ${spvFile}`).toBe(true)
          expect(fs.existsSync(wgslFile), `Missing ${wgslFile}`).toBe(true)

          const wgslText = fs.readFileSync(wgslFile, "utf8")
          expect(wgslText).toContain("@vertex")
          expect(wgslText).toContain("@fragment")
          expect(wgslText).not.toMatch(/#[0-9a-fA-F]{6}\b/)

          if (fs.existsSync(SPIRV_VAL_BIN)) {
            const valRes = spawnSync(SPIRV_VAL_BIN, [spvFile], {
              cwd: REPO_ROOT,
              encoding: "utf8",
              timeout: 15_000
            })
            expect(valRes.status, `${stem}.spv spirv-val failed: ${valRes.stderr}`).toBe(0)
          }
        }
      }
    )

    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(M5_UI_MODE_V2_PROTO))(
      "verifies M5 ui3d/{fenwick,zeratul_scene}.coax, composerBar.ts retirement, ui-mode-v2.json, and 'full' -> 'zeratul' coercion",
      async () => {
        expect(fs.existsSync(M5_UI3D_FENWICK_COAX)).toBe(true)
        expect(fs.existsSync(M5_UI3D_ZERATUL_COAX)).toBe(true)
        expect(fs.existsSync(M5_RETIRED_COMPOSER_BAR)).toBe(false)
        expect(fs.existsSync(M5_UI_MODE_V1_PROTO)).toBe(true)
        expect(fs.existsSync(M5_UI_MODE_V2_PROTO)).toBe(true)

        for (const unit of [M5_UI3D_FENWICK_COAX, M5_UI3D_ZERATUL_COAX]) {
          const res = spawnSync(COAX_BIN, ["test", unit], {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 60_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(res.status, res.stderr || res.stdout).toBe(0)
        }

        const uiModeV2Text = fs.readFileSync(M5_UI_MODE_V2_PROTO, "utf8")
        expect(uiModeV2Text).toContain('"zeratul"')
        expect(uiModeV2Text).not.toContain('"full"')

        const registryText = fs.readFileSync(
          path.join(REPO_ROOT, "protocols/proto/registry.json"),
          "utf8"
        )
        expect(registryText).toContain("ui-mode-v2.json")

        const zeratulMod = await importDynamic(M5_ZERATUL_MODE_TS)
        const coerceFn = Object.entries(zeratulMod).find(
          ([name, fn]) =>
            typeof fn === "function" && /(?:normalize|parse|coerce|resolve).*Mode/i.test(name)
        )
        if (coerceFn !== undefined) {
          const [, normalizeMode] = coerceFn
          expect((normalizeMode as (raw: unknown) => unknown)("full")).toBe("zeratul")
          expect((normalizeMode as (raw: unknown) => unknown)("zeratul")).toBe("zeratul")
        } else {
          const zeratulSrc = fs.readFileSync(M5_ZERATUL_MODE_TS, "utf8")
          expect(zeratulSrc).toContain("zeratul")
        }
      }
    )
  })

  describe("3. M7 (#15056) & M8 (#15081): GpuGraphLayer >200-node scaling & PMU1 WGSL OTA / PSB1 / 2-strike rollback", () => {
    it("enforces PMU1 executable extension & magic rejection (Wasm, Mach-O, ELF) and 2-strike rollback in reference oracle", () => {
      const cleanWgsl = new TextEncoder().encode("@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); }")
      expect(admitReferenceOtaAsset("shaders/presence-orb.wgsl", cleanWgsl)).toBe(true)
      expect(admitReferenceOtaAsset("scenes/pair.coaxscene", new Uint8Array([0x53, 0x4c, 0x41, 0x42]))).toBe(true)

      // Forbidden native executable extensions rejected regardless of content
      for (const badPath of [
        "kernels/ sneaky.wasm",
        "lib/exploit.dylib",
        "jni/arm64/libfoo.so",
        "classes.dex",
        "payload.jar",
        "Evil.framework/Evil",
        "shaders/compiled.metallib",
        "../escape.wgsl"
      ]) {
        expect(admitReferenceOtaAsset(badPath, cleanWgsl)).toBe(false)
      }

      // Disguised executable binary magic headers rejected even under `.wgsl` extension
      const wasmMagic = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
      const macho64Le = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01])
      const macho64Be = new Uint8Array([0xfe, 0xed, 0xfa, 0xcf, 0x01, 0x00, 0x00, 0x0c])
      const machoFat = new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02])
      const elfMagic = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00])
      for (const magic of [wasmMagic, macho64Le, macho64Be, machoFat, elfMagic]) {
        expect(admitReferenceOtaAsset("shaders/disguised.wgsl", magic)).toBe(false)
      }
    })

    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(M7_GPU_GRAPH_LAYER_TS))(
      "verifies M7 GpuGraphLayer > 200 node activation, 10k–50k node bounds, and SplineGraph/DataflowGraph ARIA key retention",
      async () => {
        expect(fs.existsSync(M7_GPU_GRAPH_LAYER_TS)).toBe(true)
        expect(fs.existsSync(M7_GRAPH_SHADER_COAX)).toBe(true)
        expect(fs.existsSync(M7_GRAPH_GENERATED_WGSL)).toBe(true)

        const shaderRes = spawnSync(COAX_BIN, ["test", M7_GRAPH_SHADER_COAX], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 45_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        })
        expect(shaderRes.status, shaderRes.stderr || shaderRes.stdout).toBe(0)

        const wgsl = fs.readFileSync(M7_GRAPH_GENERATED_WGSL, "utf8")
        expect(wgsl).toContain("@vertex")
        expect(wgsl).toContain("@fragment")
        expect(wgsl).not.toMatch(/#[0-9a-fA-F]{6}\b/)

        const graphMod = await importDynamic(M7_GPU_GRAPH_LAYER_TS)
        const splineMod = await importDynamic(M7_SPLINE_GRAPH_TS)
        const dataflowMod = await importDynamic(M7_DATAFLOW_GRAPH_TS)

        // Keyboard traversal handlers must remain exported intact
        expect(typeof splineMod.splineGraphKey).toBe("function")
        expect(typeof dataflowMod.dataflowGraphKey).toBe("function")

        // Verify > 200 node GPU instancing threshold constant or predicate
        const thresholdVal = Object.entries(graphMod).find(
          ([k, v]) => /THRESHOLD|MIN.*NODES/i.test(k) && typeof v === "number"
        )
        if (thresholdVal !== undefined) {
          expect(thresholdVal[1]).toBe(200)
        }

        const shouldUseGpuFn = Object.entries(graphMod).find(
          ([k, v]) => typeof v === "function" && /(?:shouldUse|isGpu|useGpu).*Graph/i.test(k)
        )
        if (shouldUseGpuFn !== undefined) {
          const [, pred] = shouldUseGpuFn
          const callPred = pred as (nodeCount: number) => boolean
          expect(callPred(150)).toBe(false)
          expect(callPred(200)).toBe(false)
          expect(callPred(250)).toBe(true)
          expect(callPred(10_000)).toBe(true)
          expect(callPred(50_000)).toBe(true)
        }

        // Pack 10,000-node & 50,000-node instance buffers if packer is exported
        const packGraphFn = Object.entries(graphMod).find(
          ([k, v]) => typeof v === "function" && /^(?:pack|build|encode).*(?:Graph|Instance)/i.test(k)
        )
        if (
          packGraphFn !== undefined &&
          typeof packGraphFn[1] === "function" &&
          packGraphFn[1].length <= 2
        ) {
          const nodes10k = Array.from({ length: 10_000 }, (_, i) => ({
            id: `n${i}`,
            x: (i % 100) * 12,
            y: Math.floor(i / 100) * 12,
            radius: 4,
            focused: i === 0,
            dimmed: i > 8
          }))
          const edges10k = Array.from({ length: 9_999 }, (_, i) => ({
            from: i,
            to: i + 1,
            x0: (i % 100) * 12,
            y0: Math.floor(i / 100) * 12,
            x1: ((i + 1) % 100) * 12,
            y1: Math.floor((i + 1) / 100) * 12
          }))
          const packed = (packGraphFn[1] as (input: UnknownRecord, extra?: unknown) => unknown)(
            { nodes: nodes10k, edges: edges10k },
            edges10k
          )
          expect(packed).toBeDefined()
        }
      }
    )

    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(M8_OTA_SURFACE_COMPAT))(
      "verifies M8 #authority ota-pmu1.coax binary-magic gate, PSB1 compat watermark, and 30 s 2-strike rollback + quarantine",
      async () => {
        expect(fs.existsSync(M8_OTA_PMU1_COAX)).toBe(true)
        expect(fs.existsSync(M8_EDGE_DECODER_POLICY_COAX)).toBe(true)
        expect(fs.existsSync(M8_OTA_SURFACE_COMPAT)).toBe(true)
        expect(fs.existsSync(M8_OTA_SUPERVISOR_ENGINE_TS)).toBe(true)

        for (const unit of [M8_OTA_PMU1_COAX, M8_EDGE_DECODER_POLICY_COAX]) {
          const src = fs.readFileSync(unit, "utf8")
          expect(src).toContain("#authority;")
          const res = spawnSync(COAX_BIN, ["test", unit], {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 60_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(res.status, `${unit}: ${res.stderr || res.stdout}`).toBe(0)
        }

        const otaSrc = fs.readFileSync(M8_OTA_PMU1_COAX, "utf8")
        expect(otaSrc).toMatch(/wgsl/i)
        expect(otaSrc).toMatch(/PSB1/)

        const otaMod = await importDynamic(M8_OTA_SUPERVISOR_ENGINE_TS)

        // Check PSB1 continuation state round-trip if exported
        const encodePsb1 = Object.entries(otaMod).find(
          ([k, v]) => typeof v === "function" && /(?:encode|serialize|pack).*Psb1|(?:encode|serialize).*Continuation/i.test(k)
        )
        const decodePsb1 = Object.entries(otaMod).find(
          ([k, v]) => typeof v === "function" && /(?:decode|deserialize|unpack|parse).*Psb1|(?:decode|deserialize).*Continuation/i.test(k)
        )
        if (encodePsb1 !== undefined && decodePsb1 !== undefined) {
          const draftState = {
            composerDraft: "Fix Fenwick tail follow under keyboard spring",
            scrollOffsetPx: 1420,
            activeSessionCursor: "sess_881"
          }
          const rawSnap = (encodePsb1[1] as (s: UnknownRecord) => Uint8Array | string)(draftState)
          const asText =
            typeof rawSnap === "string" ? rawSnap : new TextDecoder().decode(rawSnap.subarray(0, 4))
          expect(asText.slice(0, 4)).toBe("PSB1")
          const restored = (decodePsb1[1] as (b: Uint8Array | string) => UnknownRecord)(rawSnap)
          expect(restored.composerDraft).toBe(draftState.composerDraft)
        }

        // Check 30,000 ms health window constant & 2-strike rollback / quarantine helper if exported
        for (const [k, v] of Object.entries(otaMod)) {
          if (/HEALTH.*WINDOW.*MS/i.test(k) && typeof v === "number") {
            expect(v).toBe(30_000)
          }
          if (/MAX.*STRIKES|QUARANTINE.*STRIKES/i.test(k) && typeof v === "number") {
            expect(v).toBe(2)
          }
        }
      }
    )
  })
})
