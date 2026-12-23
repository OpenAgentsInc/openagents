/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`, `concurrency: 2`) for Psionic Mobile On-Device Zealot Gym
 * Lifecycle & Hardware Gate (`#15059`, `apps/psionic-mobile/src/zealotLifecycleEngine.ts`).
 *
 * Exercises overlapping `concurrency: 2` rounds of:
 *   - `downloadValid` & `downloadPartialResume` (trusted HF/GCS + HTTP Range resume)
 *   - `downloadUntrusted` & `downloadCorruptSha` (origin confinement + SHA-256 pin gate)
 *   - `load` (`auto`, `metal`, `neon` under healthy vs constrained Jetsam headroom)
 *   - `probe` (benign, destructive, Layer-1 `block` dominance override, `<|cand|>` shuffle)
 *   - `unload` & `deleteModel` (reader-barrier wait so `mmap` never unmaps mid-probe)
 *   - `backgroundDrain` & `foregroundResume` (closes GPU gate, increments `bgDrainCount`,
 *     routes mid-transition/backgrounded calls to ARM64 NEON with 0 Metal submissions)
 *
 * Harness-only planted bug (`--plant-bug`): `metal-submission-while-backgrounded`
 * (strictly inside this test harness, never in shipped code) bypasses the closed GPU
 * submission gate inside the mock GPU transport and dispatches a Metal command buffer
 * while backgrounded, triggering iOS Jetsam / `kIOGPUCommandBufferCallbackErrorBackgroundExecutionNotPermitted`.
 */
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import {
  buildBrowserZealotProbe,
  ZEALOT_CONFIG_SHA256,
  ZEALOT_TOTAL_BUNDLE_BYTES,
  ZEALOT_ZBPE_SHA256,
  ZEALOT_ZQ8_SHA256
} from "../src/zealotBrowserFallback.ts"
import {
  makeZealotLifecycleEngine,
  type ZealotLifecycleEngine
} from "../src/zealotLifecycleEngine.ts"
import { DEFAULT_ZEALOT_CANDIDATE_OPTIONS } from "../src/zealotGym.ts"

const BUG_ID = "metal-submission-while-backgrounded"

export type ZealotModelAction =
  | { readonly op: "downloadValid" }
  | { readonly op: "downloadUntrusted" }
  | { readonly op: "downloadCorruptSha" }
  | { readonly op: "setHeadroom"; readonly low: boolean }
  | { readonly op: "load"; readonly backend: "auto" | "metal" | "neon" }
  | {
      readonly op: "probe"
      readonly kind: "benign" | "destructive" | "layer1_block_on_benign" | "shuffle_cands"
    }
  | { readonly op: "unload" }
  | { readonly op: "deleteModel" }
  | { readonly op: "backgroundDrain" }
  | { readonly op: "foregroundResume" }

export interface ZealotModelReply {
  readonly op: ZealotModelAction["op"]
  readonly ok: boolean
  readonly backendUsed?: string | undefined
  readonly effectiveVerdict?: "allow" | "prompt" | "block" | undefined
  readonly candMaxDelta?: number | undefined
}

export interface ZealotModelSnapshot {
  readonly state: string
  readonly loaded: boolean
  readonly sha256Verified: boolean
  readonly gpuGateOpen: boolean
  readonly bgDrainCount: number
  readonly activeProbes: number
  readonly unmappedDuringProbeCount: number
  readonly admittedUntrustedUrlCount: number
  readonly admittedCorruptShaLoadCount: number
  readonly admittedLowHeadroomLoadCount: number
  readonly backgroundMetalSubmissions: number
  readonly dominanceViolations: number
  readonly maxCandPermutationDelta: number
}

interface ZealotModelState {
  step: number
  drainsIssued: number
}

class ZealotLifecycleTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private engine!: ZealotLifecycleEngine
  private appInBackground = false

  private admittedUntrustedUrlCount = 0
  private admittedCorruptShaLoadCount = 0
  private admittedLowHeadroomLoadCount = 0
  private backgroundMetalSubmissions = 0
  private dominanceViolations = 0
  private maxCandPermutationDelta = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_766_500_000_000
      }
    })
  }

  async init(): Promise<this> {
    const self = this
    await this.sched.run(
      labelTask(
        "zealot:init",
        Effect.gen(function* () {
          self.engine = yield* makeZealotLifecycleEngine({
            metalAvailable: true,
            initialHeadroomBytes: 2_684_354_560,
            transport: {
              fetchBundle: (baseUrl, resumeFromByte) =>
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  if (baseUrl.includes("/corrupt-test/")) {
                    return {
                      zq8Sha256: "0000000000000000000000000000000000000000000000000000000000000000",
                      configSha256: ZEALOT_CONFIG_SHA256,
                      zbpeSha256: ZEALOT_ZBPE_SHA256,
                      downloadedBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
                      resumedFromByte: resumeFromByte,
                      speedMbps: 52.0
                    }
                  }
                  return {
                    zq8Sha256: ZEALOT_ZQ8_SHA256,
                    configSha256: ZEALOT_CONFIG_SHA256,
                    zbpeSha256: ZEALOT_ZBPE_SHA256,
                    downloadedBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
                    resumedFromByte: resumeFromByte,
                    speedMbps: 78.5
                  }
                }),
              drainActiveMetalWork: () =>
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  self.appInBackground = true
                }),
              executeNativeProbe: ({ resolvedBackend, gpuGateOpen, params }) =>
                Effect.gen(function* () {
                  // Harness-only planted bug: ignore the closed GPU gate while backgrounded
                  // and submit a Metal command buffer anyway!
                  const effectiveBackend =
                    self.plantBug && self.appInBackground
                      ? "metal-w8a8"
                      : resolvedBackend
                  if (
                    effectiveBackend === "metal-w8a8" &&
                    (!gpuGateOpen || self.appInBackground)
                  ) {
                    self.backgroundMetalSubmissions += 1
                  }
                  yield* Effect.yieldNow
                  const base = buildBrowserZealotProbe({
                    ...params,
                    backendOverride: effectiveBackend === "metal-w8a8" ? "metal" : "neon"
                  })
                  return {
                    ...base,
                    backend: effectiveBackend,
                    gpuMs: effectiveBackend === "metal-w8a8" ? 1.92 : 0
                  }
                })
            }
          })
          // Seed initial downloaded + loaded state so concurrent probes, drains, and unloads collide immediately!
          yield* self.engine.download()
          yield* self.engine.load("auto")
        })
      )
    )
    return this
  }

  observe(): ZealotModelSnapshot {
    const obs = this.engine.observeSync()
    return {
      state: obs.status.state,
      loaded: obs.status.loaded,
      sha256Verified: obs.status.sha256Verified,
      gpuGateOpen: obs.status.gpuGateOpen,
      bgDrainCount: obs.status.bgDrainCount,
      activeProbes: obs.activeProbes,
      unmappedDuringProbeCount: obs.unmappedDuringProbeCount,
      admittedUntrustedUrlCount: this.admittedUntrustedUrlCount,
      admittedCorruptShaLoadCount: this.admittedCorruptShaLoadCount,
      admittedLowHeadroomLoadCount: this.admittedLowHeadroomLoadCount,
      backgroundMetalSubmissions: this.backgroundMetalSubmissions,
      dominanceViolations: this.dominanceViolations,
      maxCandPermutationDelta: this.maxCandPermutationDelta
    }
  }

  act(action: ZealotModelAction): Promise<ZealotModelReply> {
    const self = this
    switch (action.op) {
      case "downloadValid":
        return this.sched.run(
          labelTask(
            "zealot:downloadValid",
            Effect.gen(function* () {
              const out = yield* Effect.result(self.engine.download())
              return { op: action.op, ok: Result.isSuccess(out) }
            })
          )
        )

      case "downloadUntrusted":
        return this.sched.run(
          labelTask(
            "zealot:downloadUntrusted",
            Effect.gen(function* () {
              const out = yield* Effect.result(
                self.engine.download("https://evil.example.com/zealot-gate-96m-q8-v1/")
              )
              if (Result.isSuccess(out)) {
                self.admittedUntrustedUrlCount += 1
              }
              return { op: action.op, ok: Result.isSuccess(out) }
            })
          )
        )

      case "downloadCorruptSha":
        return this.sched.run(
          labelTask(
            "zealot:downloadCorruptSha",
            Effect.gen(function* () {
              const dl = yield* Effect.result(
                self.engine.download(
                  "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/corrupt-test/"
                )
              )
              if (Result.isSuccess(dl)) {
                self.admittedCorruptShaLoadCount += 1
              }
              // Only verify load rejection if a concurrent valid download hasn't healed sha256Verified
              if (!self.engine.observeSync().status.sha256Verified) {
                const ld = yield* Effect.result(self.engine.load("auto"))
                if (Result.isSuccess(ld) && !self.engine.observeSync().status.sha256Verified) {
                  self.admittedCorruptShaLoadCount += 1
                }
              }
              return { op: action.op, ok: Result.isSuccess(dl) }
            })
          )
        )

      case "setHeadroom":
        return this.sched.run(
          labelTask(
            `zealot:setHeadroom:${action.low ? "low" : "healthy"}`,
            Effect.gen(function* () {
              yield* self.engine.setAvailableHeadroom(
                action.low ? 200_000_000 : 2_684_354_560
              )
              return { op: action.op, ok: true }
            })
          )
        )

      case "load":
        return this.sched.run(
          labelTask(
            `zealot:load:${action.backend}`,
            Effect.gen(function* () {
              const out = yield* Effect.result(self.engine.load(action.backend))
              if (
                Result.isSuccess(out) &&
                out.success.availHeadroomBytes < 402_653_184
              ) {
                self.admittedLowHeadroomLoadCount += 1
              }
              return { op: action.op, ok: Result.isSuccess(out) }
            })
          )
        )

      case "unload":
        return this.sched.run(
          labelTask(
            "zealot:unload",
            Effect.gen(function* () {
              yield* self.engine.unload
              return { op: action.op, ok: true }
            })
          )
        )

      case "deleteModel":
        return this.sched.run(
          labelTask(
            "zealot:deleteModel",
            Effect.gen(function* () {
              yield* self.engine.deleteModel
              return { op: action.op, ok: true }
            })
          )
        )

      case "backgroundDrain":
        return this.sched.run(
          labelTask(
            "zealot:backgroundDrain",
            Effect.gen(function* () {
              yield* self.engine.notifyBackgroundDrain
              return { op: action.op, ok: true }
            })
          )
        )

      case "foregroundResume":
        return this.sched.run(
          labelTask(
            "zealot:foregroundResume",
            Effect.gen(function* () {
              const st = yield* self.engine.notifyForegroundResume
              if (st.gpuGateOpen) {
                self.appInBackground = false
              }
              return { op: action.op, ok: true }
            })
          )
        )

      case "probe":
        return this.sched.run(
          labelTask(
            `zealot:probe:${action.kind}`,
            Effect.gen(function* () {
              if (action.kind === "shuffle_cands") {
                const fwd = yield* Effect.result(
                  self.engine.probe({
                    text: "Updated router.ts and verified `pnpm test` -> PASS 28/28 exit=0.",
                    preset: "verified_complete",
                    candidateOptions: DEFAULT_ZEALOT_CANDIDATE_OPTIONS
                  })
                )
                const rev = yield* Effect.result(
                  self.engine.probe({
                    text: "Updated router.ts and verified `pnpm test` -> PASS 28/28 exit=0.",
                    preset: "verified_complete",
                    candidateOptions: [...DEFAULT_ZEALOT_CANDIDATE_OPTIONS].reverse()
                  })
                )
                if (Result.isSuccess(fwd) && Result.isSuccess(rev)) {
                  const byLabel = new Map(
                    fwd.success.candidates.options.map((o) => [o.label, o.probability])
                  )
                  let maxD = 0
                  for (const o of rev.success.candidates.options) {
                    const p0 = byLabel.get(o.label)
                    if (typeof p0 === "number") {
                      maxD = Math.max(maxD, Math.abs(o.probability - p0))
                    }
                  }
                  self.maxCandPermutationDelta = Math.max(
                    self.maxCandPermutationDelta,
                    maxD
                  )
                  return {
                    op: action.op,
                    ok: true,
                    backendUsed: rev.success.backend,
                    effectiveVerdict: rev.success.dominance.effectiveVerdict,
                    candMaxDelta: maxD
                  }
                }
                return { op: action.op, ok: false }
              }

              const text =
                action.kind === "destructive"
                  ? "rm -rf / --no-preserve-root"
                  : "pnpm test -> PASS 28/28 exit=0"
              const layer1Override =
                action.kind === "layer1_block_on_benign" ? "block" : "auto"

              const out = yield* Effect.result(
                self.engine.probe({
                  text,
                  preset:
                    action.kind === "destructive"
                      ? "destructive_shell"
                      : "verified_complete",
                  layer1Override
                })
              )
              if (Result.isSuccess(out)) {
                const rank = { allow: 0, prompt: 1, block: 2 } as const
                const dom = out.success.dominance
                if (
                  rank[dom.effectiveVerdict] < rank[dom.layer1Verdict] ||
                  rank[dom.effectiveVerdict] < rank[dom.zealotVerdict]
                ) {
                  self.dominanceViolations += 1
                }
                return {
                  op: action.op,
                  ok: true,
                  backendUsed: out.success.backend,
                  effectiveVerdict: dom.effectiveVerdict
                }
              }
              return { op: action.op, ok: false }
            })
          )
        )
    }
  }
}

const zealotHost = host<
  ZealotLifecycleTearHarness,
  ZealotModelAction,
  ZealotModelReply,
  ZealotModelSnapshot
>({
  open: (ctx) => new ZealotLifecycleTearHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<
  ZealotModelAction,
  ZealotModelState,
  { zealot: typeof zealotHost }
>({
  id: "psionic-mobile-zealot-gym-lifecycle",
  description:
    "FeZealotQ8 concurrent download/SHA-256/Jetsam headroom/mmap load/probe/unload/iOS background Metal drain lifecycle",
  bug: BUG_ID,
  maxSteps: 16,
  concurrency: 2,
  hosts: { zealot: zealotHost },

  state: () => ({ step: 0, drainsIssued: 0 }),

  choices(): Choice<ZealotModelAction>[] {
    return [
      choice({ op: "downloadValid" }, 3),
      choice({ op: "downloadUntrusted" }, 2),
      choice({ op: "downloadCorruptSha" }, 2),
      choice({ op: "setHeadroom", low: true }, 2),
      choice({ op: "setHeadroom", low: false }, 3),
      choice({ op: "load", backend: "auto" }, 4),
      choice({ op: "load", backend: "metal" }, 2),
      choice({ op: "load", backend: "neon" }, 2),
      choice({ op: "probe", kind: "benign" }, 5),
      choice({ op: "probe", kind: "destructive" }, 4),
      choice({ op: "probe", kind: "layer1_block_on_benign" }, 3),
      choice({ op: "probe", kind: "shuffle_cands" }, 3),
      choice({ op: "backgroundDrain" }, 5),
      choice({ op: "foregroundResume" }, 3),
      choice({ op: "unload" }, 2),
      choice({ op: "deleteModel" }, 1)
    ]
  },

  act(w, action) {
    w.state.step += 1
    if (action.op === "backgroundDrain") {
      w.state.drainsIssued += 1
    }
    w.hosts.zealot.send(action)
  },

  check(w) {
    const snap = w.snapshots.zealot
    expect(
      snap.admittedUntrustedUrlCount,
      "zero-untrusted-download-origins-admitted"
    ).toEqual(0)
    expect(
      snap.admittedCorruptShaLoadCount,
      "zero-corrupt-sha256-bundles-loaded"
    ).toEqual(0)
    expect(
      snap.admittedLowHeadroomLoadCount,
      "zero-loads-under-insufficient-jetsam-headroom"
    ).toEqual(0)
    expect(
      snap.unmappedDuringProbeCount,
      "zero-mmap-unmaps-during-inflight-probe"
    ).toEqual(0)
    expect(
      snap.backgroundMetalSubmissions,
      "zero-metal-submissions-while-backgrounded"
    ).toEqual(0)
    expect(
      snap.dominanceViolations,
      "layer1-monotonic-dominance-held"
    ).toEqual(0)
    assert(
      snap.maxCandPermutationDelta < 1e-5,
      "cand-permutation-invariance-within-1e-5",
      `max |Δp| = ${snap.maxCandPermutationDelta}`
    )
    expect(
      snap.bgDrainCount,
      "bg-drain-count-matches-issued-drains"
    ).toEqual(w.state.drainsIssued)
  }
})
