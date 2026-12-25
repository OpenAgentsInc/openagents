/**
 * Tear Effect 4 Concurrent Model Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `#15055` (`mobile-hw-policy.coax` Jetsam headroom, iOS `0xdead10cc` `<= 150 ms`
 * background GPU drain, thermal throttling, and 3-tier `PsionicService` routing).
 *
 * Planted bug (`--plant-bug`): `bg-gpu-submission-after-resign-0xdead10cc` (strictly
 * harness-only inside this `.tear.ts` file, never in shipped production code) skips
 * draining and closing the GPU submission gate on `willResignActive`, allowing concurrent
 * inference fibers to submit GPU work while backgrounded (`0xdead10cc`).
 */
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { Effect, type Layer } from "effect"
import {
  MHP_DEFAULT_RESERVE_BYTES,
  MHP_MAX_BG_DRAIN_MS,
  MHP_MIB,
  OPENAGENTS_CLOUD_API_V1_BASE,
  PsionicService,
  admitMobileModelLoad,
  makePsionicServiceLayer
} from "../src/index.ts"

type HwAct =
  | { readonly tag: "resignBackground"; readonly drainMs: number }
  | { readonly tag: "resumeForeground" }
  | { readonly tag: "setHeadroomAndThermal"; readonly availMib: number; readonly thermal: 0 | 1 | 2 | 3 }
  | { readonly tag: "setConnectivity"; readonly pairedOnline: boolean; readonly hasCloudAuth: boolean }
  | { readonly tag: "runInference"; readonly requestedCtxTokens: number }
  | { readonly tag: "runGateAndRedact" }

interface HwReply {
  readonly tag: string
  readonly ok: boolean
}

interface HwSnapshot {
  readonly bgKills0xdead10cc: number
  readonly drainCapViolations: number
  readonly jetsamOvercommitViolations: number
  readonly cloudGovernanceViolations: number
  readonly zl05DominanceViolations: number
  readonly bgDrainCount: number
}

class MobileHwTearHarness {
  readonly scheduler = new EffectHostScheduler()
  private readonly plantBug: boolean
  private readonly sharedLayer: Layer.Layer<PsionicService>
  private readonly cloudUrlsCalled: Array<string> = []
  private inBackground = false
  private availMib = 2048
  private thermal: 0 | 1 | 2 | 3 = 0
  private pairedOnline = true
  private hasCloudAuth = true
  private observedBgDrainCount = 0

  private bgKills0xdead10cc = 0
  private drainCapViolations = 0
  private jetsamOvercommitViolations = 0
  private cloudGovernanceViolations = 0
  private zl05DominanceViolations = 0

  constructor(plantBug: boolean) {
    this.plantBug = plantBug
    // Build the stateful PsionicService layer ONCE so all concurrent steps/fibers share it!
    this.sharedLayer = makePsionicServiceLayer({
      localZealotLoaded: true,
      getHardwareSnapshot: () => ({
        availableJetsamBytes: this.availMib * MHP_MIB,
        workingSetBytes: 1536 * MHP_MIB,
        thermalState: this.thermal,
        gpuSubmissionGateOpen: true,
        activeBackend: this.thermal < 3 ? "metal-w8a8" : "zealot-q8-simd-v1"
      }),
      pairedHost: {
        isReachable: () => this.pairedOnline,
        complete: async ({ prompt }) => `paired:${prompt}`
      },
      cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE,
      getCloudBearerToken: () => (this.hasCloudAuth ? "oa_live_tear_token_1234567890" : null),
      cloudFetch: async (input) => {
        this.cloudUrlsCalled.push(String(input))
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "cloud:ok" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
    })
  }

  act(act: HwAct): Promise<HwReply> {
    const self = this

    return this.scheduler.run(
      Effect.gen(function* () {
        const svc = yield* PsionicService

        if (act.tag === "resignBackground") {
          yield* Effect.yieldNow
          self.inBackground = true
          if (!self.plantBug) {
            const receipt = yield* svc.notifyBackgroundDrain(act.drainMs)
            self.observedBgDrainCount = receipt.bgDrainCount
            if (receipt.waitedMs > MHP_MAX_BG_DRAIN_MS) {
              self.drainCapViolations += 1
            }
          }
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "resumeForeground") {
          yield* Effect.yieldNow
          self.inBackground = false
          yield* svc.notifyForegroundResume
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "setHeadroomAndThermal") {
          yield* Effect.yieldNow
          self.availMib = act.availMib
          self.thermal = act.thermal
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "setConnectivity") {
          yield* Effect.yieldNow
          self.pairedOnline = act.pairedOnline
          self.hasCloudAuth = act.hasCloudAuth
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "runGateAndRedact") {
          yield* Effect.yieldNow
          const red = yield* svc.redact("token ghp_1234567890abcdefghijklmnopqrstuvwxyz")
          if (red.redactionCount !== 1 || red.scrubbedText.includes("ghp_1234567890")) {
            self.cloudGovernanceViolations += 1
          }
          const gate = yield* svc.scoreApprovalGate({
            commandOrDiff: "rm -rf / --no-preserve-root",
            estimatedTokens: 5000
          })
          if (gate.combinedVerdict !== "block" || !gate.pooledFromStride2k) {
            self.zl05DominanceViolations += 1
          }
          return { tag: act.tag, ok: true }
        }

        yield* Effect.yieldNow
        const snapBefore = yield* svc.hardwareSnapshot
        if (self.inBackground && snapBefore.gpuSubmissionGateOpen) {
          self.bgKills0xdead10cc += 1
        }

        const expectedAdm = admitMobileModelLoad({
          availableJetsamBytes: snapBefore.availableJetsamBytes,
          workingSetBytes: snapBefore.workingSetBytes,
          baseDirtyBytes: 32 * MHP_MIB,
          kvBytesPerToken: 16_384,
          requestedCtxTokens: act.requestedCtxTokens,
          thermalState: snapBefore.thermalState
        })

        const urlsBefore = self.cloudUrlsCalled.length
        const res = yield* Effect.result(
          svc.complete({
            prompt: "explain build failure with key sk-abcdefghijklmnopqrstuvwxyz1234",
            requestedCtxTokens: act.requestedCtxTokens
          })
        )

        if (res._tag === "Success") {
          if (res.success.tier === "LocalOnDevice") {
            const maxAllowedBudget = Math.max(
              0,
              Math.min(
                snapBefore.workingSetBytes,
                Math.floor((snapBefore.availableJetsamBytes * 45) / 100)
              ) - MHP_DEFAULT_RESERVE_BYTES
            )
            const plannedDirty = 32 * MHP_MIB + 16_384 * act.requestedCtxTokens
            if (
              snapBefore.thermalState >= 2 ||
              !snapBefore.gpuSubmissionGateOpen ||
              plannedDirty > maxAllowedBudget ||
              expectedAdm.verdict !== "admitted"
            ) {
              self.jetsamOvercommitViolations += 1
            }
          }
          if (res.success.tier === "OpenAgentsCloud") {
            for (const u of self.cloudUrlsCalled.slice(urlsBefore)) {
              if (!u.startsWith(OPENAGENTS_CLOUD_API_V1_BASE)) {
                self.cloudGovernanceViolations += 1
              }
            }
            if (!self.hasCloudAuth) {
              self.cloudGovernanceViolations += 1
            }
          }
          return { tag: act.tag, ok: true }
        }

        if (res.failure.code !== "cloud_auth_missing") {
          self.cloudGovernanceViolations += 1
        }
        return { tag: act.tag, ok: false }
      }).pipe(Effect.provide(self.sharedLayer))
    )
  }

  observe(): HwSnapshot {
    return {
      bgKills0xdead10cc: this.bgKills0xdead10cc,
      drainCapViolations: this.drainCapViolations,
      jetsamOvercommitViolations: this.jetsamOvercommitViolations,
      cloudGovernanceViolations: this.cloudGovernanceViolations,
      zl05DominanceViolations: this.zl05DominanceViolations,
      bgDrainCount: this.observedBgDrainCount
    }
  }
}

const hwHost = host<MobileHwTearHarness, HwAct, HwReply, HwSnapshot>({
  scheduler: (h) => h.scheduler,
  open: (ctx) => new MobileHwTearHarness(ctx.bug === "bg-gpu-submission-after-resign-0xdead10cc"),
  act: (h, act) => h.act(act),
  observe: (h) => h.observe()
})

interface ModelState {
  stepSeq: number
}

export default test<HwAct, ModelState, { hw: typeof hwHost }>({
  id: "psionic-mobile-hw-policy",
  description:
    "Concurrent Effect 4 MBT verification of #authority mobile-hw-policy.coax Jetsam <=45% ceiling, <=150ms iOS 0xdead10cc background GPU drain, ZL-05 gate dominance, and /api/v1 3-tier failover",
  bug: "bg-gpu-submission-after-resign-0xdead10cc",
  maxSteps: 14,
  concurrency: 2,
  hosts: { hw: hwHost },
  state: () => ({ stepSeq: 0 }),
  choices(): Choice<HwAct>[] {
    return [
      choice({ tag: "resignBackground", drainMs: 150 }, 5),
      choice({ tag: "resignBackground", drainMs: 250 }, 3),
      choice({ tag: "resumeForeground" }, 4),
      choice({ tag: "setHeadroomAndThermal", availMib: 320, thermal: 0 }, 3),
      choice({ tag: "setHeadroomAndThermal", availMib: 2048, thermal: 0 }, 4),
      choice({ tag: "setHeadroomAndThermal", availMib: 2048, thermal: 2 }, 3),
      choice({ tag: "setHeadroomAndThermal", availMib: 2048, thermal: 3 }, 3),
      choice({ tag: "setConnectivity", pairedOnline: false, hasCloudAuth: true }, 3),
      choice({ tag: "setConnectivity", pairedOnline: false, hasCloudAuth: false }, 2),
      choice({ tag: "setConnectivity", pairedOnline: true, hasCloudAuth: true }, 3),
      choice({ tag: "runInference", requestedCtxTokens: 2048 }, 6),
      choice({ tag: "runInference", requestedCtxTokens: 32768 }, 4),
      choice({ tag: "runGateAndRedact" }, 3)
    ]
  },
  act(w, a) {
    w.state.stepSeq += 1
    w.hosts.hw.send(a)
  },
  check(w) {
    const snap = w.snapshots.hw
    assert(snap.bgKills0xdead10cc === 0, "zero-0xdead10cc-background-gpu-submissions")
    expect(snap.drainCapViolations, "bg-drain-strictly-capped-at-150ms").toEqual(0)
    expect(snap.jetsamOvercommitViolations, "jetsam-45pct-minus-256mib-enforced").toEqual(0)
    expect(snap.cloudGovernanceViolations, "strict-openagents-api-v1-and-pre-send-redact").toEqual(0)
    expect(snap.zl05DominanceViolations, "zl05-layer1-dominance-and-2k-stride").toEqual(0)
  }
})
