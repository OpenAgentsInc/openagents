/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`, `concurrency: 2`) for Psionic Code Mobile `PMU1` OTA
 * Supervisor (`#15041`, `apps/psionic-mobile/src/otaSupervisorEngine.ts`).
 *
 * Drives overlapping `concurrency: 2` rounds of:
 *   - `publishHealthyRelease` (delta JS update sharing unchanged font CAS blobs)
 *   - `publishBrokenRelease` (`gen 3` that never calls `boot.markInteractive`)
 *   - `publishAttackManifest` (`tampered_sig`, `wrong_fp`, `downgrade_gen`, `wasm`, `dex`)
 *   - `checkAndStage` (CAS delta fetch + Ed25519 / fingerprint / path verification)
 *   - `applyLiveReload` (idle vs active turn/voice/approval/draft refusal)
 *   - `coldBootCycle` (`markInteractive` promotion on healthy gen vs `expireWatchdog`
 *     2-strike rollback and permanent quarantine on broken gen)
 *
 * Harness-only planted bug (`--plant-bug`): `skip-two-strike-quarantine` (strictly
 * inside this test harness, never in production code) disables the 2-strike ceiling
 * so a broken generation keeps re-staging/booting past strike 2 without quarantining.
 */
import { sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import {
  formatPmu1CanonicalManifestString,
  makeOtaSupervisorEngine,
  PMU1_WIRE_SCHEMA,
  type OtaSupervisorEngine,
  type Pmu1FileDescriptor,
  type Pmu1ManifestWire
} from "../src/otaSupervisorEngine.ts"

const BUG_ID = "skip-two-strike-quarantine"
const HOST_FP = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
const WRONG_FP = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

export type AttackKind = "tampered_sig" | "wrong_fp" | "downgrade_gen" | "wasm_ext" | "dex_ext"

export type OtaModelAction =
  | { readonly op: "publishHealthy"; readonly generation: 2 | 4 }
  | { readonly op: "publishBroken"; readonly generation: 3 }
  | { readonly op: "publishAttack"; readonly kind: AttackKind }
  | { readonly op: "checkAndStage" }
  | { readonly op: "applyLiveReload"; readonly busy: boolean }
  | { readonly op: "coldBootCycle" }

export interface OtaModelReply {
  readonly op: OtaModelAction["op"]
  readonly stageAccepted?: boolean | undefined
  readonly stageRejectedAttack?: boolean | undefined
  readonly downloadedBlobs?: number | undefined
  readonly reusedCachedBlobs?: number | undefined
  readonly applyDeferred?: boolean | undefined
  readonly servingGeneration: number
}

export interface OtaModelSnapshot {
  readonly embeddedGeneration: number
  readonly activeGeneration: number
  readonly stagedGeneration: number
  readonly stagedStrikes: number
  readonly servingGeneration: number
  readonly quarantinedGenerations: ReadonlyArray<number>
  readonly brokenBootFailuresByGen3: number
  readonly admittedAttackCount: number
  readonly busyReloadAppliedCount: number
  readonly maxUnchangedFontDownloads: number
}

interface OtaModelState {
  step: number
}

function fakeCompressZstd(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(raw.byteLength + 4)
  out[0] = 0x28
  out[1] = 0xb5
  out[2] = 0x2f
  out[3] = 0xfd
  out.set(raw, 4)
  return out
}

function fakeDecompressZstd(zst: Uint8Array): Uint8Array | null {
  if (
    zst.byteLength < 4 ||
    zst[0] !== 0x28 ||
    zst[1] !== 0xb5 ||
    zst[2] !== 0x2f ||
    zst[3] !== 0xfd
  ) {
    return null
  }
  return zst.subarray(4)
}

function deterministicMacSig(canonicalUtf8: Uint8Array): string {
  return sha256Hex(
    utf8Encode(`release-key-pin:${ Array.from(canonicalUtf8).join(",") }`)
  )
}

class OtaSupervisorTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private engine!: OtaSupervisorEngine
  private readonly casServer = new Map<string, Uint8Array>()
  private currentRemoteManifest: Pmu1ManifestWire
  private readonly brokenGenerations = new Set<number>([3])
  private brokenBootFailuresByGen3 = 0
  private admittedAttackCount = 0
  private busyReloadAppliedCount = 0
  private maxUnchangedFontDownloads = 0

  private readonly sharedFontSans = utf8Encode("PSIONIC_SANS_WOFF2_IMMUTABLE_FONT_BLOB_".repeat(20))
  private readonly sharedFontMono = utf8Encode("PSIONIC_MONO_WOFF2_IMMUTABLE_FONT_BLOB_".repeat(15))

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_760_000_000_000
      }
    })
    this.currentRemoteManifest = this.buildReleaseManifest(2, false, undefined)
  }

  async init(): Promise<this> {
    const self = this
    const embeddedIndex = utf8Encode("<!doctype html><title>Embedded Gen 1</title>")
    const embeddedJs = utf8Encode("window.__GEN__ = 1;")

    await this.sched.run(
      labelTask(
        "ota:init",
        Effect.gen(function* () {
          self.engine = yield* makeOtaSupervisorEngine({
            embeddedGeneration: 1,
            runtimeFingerprint: HOST_FP,
            embeddedAssets: {
              "index.html": embeddedIndex,
              "assets/index.js": embeddedJs,
              "assets/PsionicSans-Variable.woff2": self.sharedFontSans,
              "assets/PsionicMono-Variable.woff2": self.sharedFontMono
            },
            quarantineStrikeThreshold: self.plantBug ? 999_999 : 2,
            transport: {
              fetchLatestManifest: () =>
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  return self.currentRemoteManifest
                }),
              fetchCasZstdBlob: (sha256) =>
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  const blob = self.casServer.get(sha256)
                  if (!blob) {
                    return yield* Effect.fail(new Error(`Missing remote CAS blob ${sha256}`))
                  }
                  return blob
                }),
              decompressZstd: (zst) =>
                Effect.gen(function* () {
                  const raw = fakeDecompressZstd(zst)
                  if (!raw) {
                    return yield* Effect.fail(new Error("Corrupt zstd frame"))
                  }
                  return raw
                }),
              verifySignature: (canonicalUtf8, sig) =>
                Effect.succeed(deterministicMacSig(canonicalUtf8) === sig)
            }
          })
        })
      )
    )
    return this
  }

  private buildReleaseManifest(
    generation: number,
    broken: boolean,
    attack: AttackKind | undefined
  ): Pmu1ManifestWire {
    const rawAssets: Record<string, Uint8Array> = {
      "index.html": utf8Encode(`<!doctype html><title>Gen ${generation}</title>`),
      "assets/index.js": utf8Encode(
        broken
          ? `window.__GEN__ = ${generation}; /* broken: omits boot.markInteractive */`
          : `window.__GEN__ = ${generation}; boot.markInteractive();`
      ),
      "assets/PsionicSans-Variable.woff2": this.sharedFontSans,
      "assets/PsionicMono-Variable.woff2": this.sharedFontMono
    }

    if (attack === "wasm_ext") {
      rawAssets["assets/evil.wasm"] = utf8Encode("wasm_payload")
    } else if (attack === "dex_ext") {
      rawAssets["assets/classes.dex"] = utf8Encode("dex_payload")
    }

    const files: Record<string, Pmu1FileDescriptor> = {}
    let totalBytes = 0
    for (const [rel, raw] of Object.entries(rawAssets)) {
      const sha256 = sha256Hex(raw)
      const zst = fakeCompressZstd(raw)
      const zstdSha256 = sha256Hex(zst)
      this.casServer.set(sha256, zst)
      files[rel] = {
        sha256,
        bytes: raw.byteLength,
        zstdSha256,
        zstdBytes: zst.byteLength
      }
      totalBytes += raw.byteLength
    }

    const effectiveGen = attack === "downgrade_gen" ? 1 : generation
    const effectiveFp = attack === "wrong_fp" ? WRONG_FP : HOST_FP
    const unsigned: Pmu1ManifestWire = {
      schema: PMU1_WIRE_SCHEMA,
      format: "PMU1",
      generation: effectiveGen,
      runtimeFingerprint: effectiveFp,
      totalBytes,
      ed25519Signature: "",
      files
    }
    const canonical = utf8Encode(formatPmu1CanonicalManifestString(unsigned))
    const validSig = deterministicMacSig(canonical)
    return {
      ...unsigned,
      ed25519Signature: attack === "tampered_sig" ? `${validSig.slice(0, -2)}00` : validSig
    }
  }

  observe(): OtaModelSnapshot {
    const { status, servingGeneration } = this.engine.observeSync()
    return {
      embeddedGeneration: status.embeddedGeneration,
      activeGeneration: status.activeGeneration,
      stagedGeneration: status.stagedGeneration,
      stagedStrikes: status.stagedStrikes,
      servingGeneration,
      quarantinedGenerations: status.quarantinedGenerations,
      brokenBootFailuresByGen3: this.brokenBootFailuresByGen3,
      admittedAttackCount: this.admittedAttackCount,
      busyReloadAppliedCount: this.busyReloadAppliedCount,
      maxUnchangedFontDownloads: this.maxUnchangedFontDownloads
    }
  }

  act(action: OtaModelAction): Promise<OtaModelReply> {
    const self = this
    switch (action.op) {
      case "publishHealthy": {
        return this.sched.run(
          labelTask(
            `ota:publishHealthy:${action.generation}`,
            Effect.sync(() => {
              self.currentRemoteManifest = self.buildReleaseManifest(action.generation, false, undefined)
              return { op: action.op, servingGeneration: self.engine.observeSync().servingGeneration }
            })
          )
        )
      }

      case "publishBroken": {
        return this.sched.run(
          labelTask(
            `ota:publishBroken:${action.generation}`,
            Effect.sync(() => {
              self.currentRemoteManifest = self.buildReleaseManifest(action.generation, true, undefined)
              return { op: action.op, servingGeneration: self.engine.observeSync().servingGeneration }
            })
          )
        )
      }

      case "publishAttack": {
        return this.sched.run(
          labelTask(
            `ota:publishAttack:${action.kind}`,
            Effect.sync(() => {
              self.currentRemoteManifest = self.buildReleaseManifest(5, false, action.kind)
              return { op: action.op, servingGeneration: self.engine.observeSync().servingGeneration }
            })
          )
        )
      }

      case "checkAndStage": {
        return this.sched.run(
          labelTask(
            "ota:checkAndStage",
            Effect.gen(function* () {
              const outcome = yield* Effect.result(self.engine.checkAndStage)
              if (Result.isSuccess(outcome)) {
                const staged = outcome.success
                if (staged.updated && (staged.stagedGeneration === 5 || staged.stagedGeneration <= 1)) {
                  self.admittedAttackCount += 1
                }
                if (staged.downloadedBlobs > 2) {
                  self.maxUnchangedFontDownloads = Math.max(
                    self.maxUnchangedFontDownloads,
                    staged.downloadedBlobs - 2
                  )
                }
                return {
                  op: action.op,
                  stageAccepted: staged.updated,
                  downloadedBlobs: staged.downloadedBlobs,
                  reusedCachedBlobs: staged.reusedCachedBlobs,
                  servingGeneration: self.engine.observeSync().servingGeneration
                }
              }
              return {
                op: action.op,
                stageAccepted: false,
                servingGeneration: self.engine.observeSync().servingGeneration
              }
            })
          )
        )
      }

      case "applyLiveReload": {
        return this.sched.run(
          labelTask(
            `ota:apply:${action.busy ? "busy" : "idle"}`,
            Effect.gen(function* () {
              const applied = yield* self.engine.applyStaged({
                voiceActive: action.busy,
                turnActive: false,
                approvalPending: false,
                hasUnsentDraft: action.busy
              })
              if (applied.applied) {
                if (action.busy) {
                  self.busyReloadAppliedCount += 1
                }
                if (self.brokenGenerations.has(applied.activeGeneration)) {
                  self.brokenBootFailuresByGen3 += 1
                  yield* self.engine.expireWatchdog
                } else {
                  yield* self.engine.markInteractive
                }
              }
              return {
                op: action.op,
                applyDeferred: !applied.applied,
                servingGeneration: self.engine.observeSync().servingGeneration
              }
            })
          )
        )
      }

      case "coldBootCycle": {
        return this.sched.run(
          labelTask(
            "ota:coldBootCycle",
            Effect.gen(function* () {
              const boot = yield* self.engine.bootNextLaunch
              yield* Effect.yieldNow
              if (boot.slot === "staged_ota" && self.brokenGenerations.has(boot.servingGeneration)) {
                self.brokenBootFailuresByGen3 += 1
                yield* self.engine.expireWatchdog
              } else {
                yield* self.engine.markInteractive
              }
              return {
                op: action.op,
                servingGeneration: self.engine.observeSync().servingGeneration
              }
            })
          )
        )
      }
    }
  }
}

const otaHost = host<OtaSupervisorTearHarness, OtaModelAction, OtaModelReply, OtaModelSnapshot>({
  open: (ctx) => new OtaSupervisorTearHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<OtaModelAction, OtaModelState, { ota: typeof otaHost }>({
  id: "psionic-mobile-ota-supervisor",
  description:
    "PMU1 Ed25519 zstd OTA CAS delta staging, attack rejection, busy live-reload refusal, and 2-strike rollback quarantine",
  bug: BUG_ID,
  maxSteps: 16,
  concurrency: 2,
  hosts: { ota: otaHost },

  state: () => ({ step: 0 }),

  choices(): Choice<OtaModelAction>[] {
    return [
      choice({ op: "publishHealthy", generation: 2 }, 3),
      choice({ op: "publishBroken", generation: 3 }, 4),
      choice({ op: "publishHealthy", generation: 4 }, 2),
      choice({ op: "publishAttack", kind: "tampered_sig" }, 2),
      choice({ op: "publishAttack", kind: "wrong_fp" }, 2),
      choice({ op: "publishAttack", kind: "downgrade_gen" }, 2),
      choice({ op: "publishAttack", kind: "wasm_ext" }, 2),
      choice({ op: "publishAttack", kind: "dex_ext" }, 2),
      choice({ op: "checkAndStage" }, 5),
      choice({ op: "applyLiveReload", busy: true }, 2),
      choice({ op: "applyLiveReload", busy: false }, 3),
      choice({ op: "coldBootCycle" }, 5)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.ota.send(action)
  },

  check(w) {
    const snap = w.snapshots.ota
    expect(snap.admittedAttackCount, "zero-attack-manifests-admitted").toEqual(0)
    expect(snap.busyReloadAppliedCount, "zero-live-reloads-while-busy-or-draft-unsent").toEqual(0)
    expect(snap.maxUnchangedFontDownloads, "zero-unchanged-font-blob-redownloads").toEqual(0)
    assert(
      snap.servingGeneration >= snap.embeddedGeneration &&
        snap.servingGeneration >= snap.activeGeneration,
      "never-downgrades-serving-generation",
      `servingGeneration ${snap.servingGeneration} < max(embedded=${snap.embeddedGeneration}, active=${snap.activeGeneration})`
    )
    assert(
      !snap.quarantinedGenerations.includes(snap.servingGeneration),
      "never-serves-quarantined-generation",
      `serving quarantined generation ${snap.servingGeneration}`
    )
    assert(
      snap.brokenBootFailuresByGen3 <= 2,
      "broken-generation-quarantined-at-two-strikes",
      `broken gen 3 failed ${snap.brokenBootFailuresByGen3} boots (> 2 strikes) without quarantine`
    )
    if (snap.brokenBootFailuresByGen3 === 2) {
      assert(
        snap.quarantinedGenerations.includes(3),
        "gen-3-recorded-in-quarantine-set-after-second-strike",
        `expected gen 3 in quarantinedGenerations=${JSON.stringify(snap.quarantinedGenerations)}`
      )
      assert(
        snap.stagedGeneration !== 3,
        "gen-3-cleared-from-staged-slot-after-quarantine",
        `stagedGeneration still ${snap.stagedGeneration}`
      )
    }
  }
})
