/**
 * Tear Effect 4 Concurrent Model Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `#15081` (`PMU1` Signed JS/CSS/WGSL/Scene OTA Rollout, HTTP `Range` resume,
 * `runtimeFingerprint` pinning, `"PSB1"` draft continuation, binary-magic quarantine,
 * and 2-condition `boot.markInteractive && wgsl_compile_ok` 2-strike rollback).
 *
 * Planted bug (`--plant-bug`): `pmu1-bad-wgsl-no-quarantine-rollback` (strictly
 * harness-only inside this `.tear.ts` file, never in shipped production code) skips
 * reporting `GPUCompilationInfo` fatal WGSL errors to the 2-strike supervisor,
 * leaving a broken shader active instead of rolling back and quarantining on strike 2.
 */
import crypto from "node:crypto"
import zlib from "node:zlib"
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { Effect } from "effect"
import {
  OtaSupervisorError,
  PMU1_WIRE_SCHEMA,
  decodePsb1Continuation,
  encodePsb1Continuation,
  formatPmu1CanonicalManifestString,
  hasExecutableBinaryMagic,
  makeOtaSupervisorEngine,
  type OtaSupervisorEngine,
  type Pmu1FileDescriptor,
  type Pmu1ManifestWire
} from "../src/index.ts"

const HOST_FP = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
const OTHER_FP = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

const TEST_KEYS = (() => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  return { publicKey, privateKey }
})()

interface PublishedGen {
  readonly manifest: Pmu1ManifestWire
  readonly casBlobs: ReadonlyMap<string, Uint8Array>
  readonly wgslValid: boolean
  readonly wgslSha256: string
}

function buildSignedManifest(options: {
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly rawFiles: Readonly<Record<string, Uint8Array>>
  readonly tamperSig?: boolean | undefined
}): PublishedGen {
  const casBlobs = new Map<string, Uint8Array>()
  const files: Record<string, Pmu1FileDescriptor> = {}
  let totalBytes = 0

  for (const rel of Object.keys(options.rawFiles).sort()) {
    const raw = options.rawFiles[rel]!
    const sha256 = crypto.createHash("sha256").update(raw).digest("hex")
    const zst = new Uint8Array(zlib.zstdCompressSync(raw))
    const zstdSha256 = crypto.createHash("sha256").update(zst).digest("hex")
    casBlobs.set(sha256, zst)
    files[rel] = {
      sha256,
      bytes: raw.byteLength,
      zstdSha256,
      zstdBytes: zst.byteLength
    }
    totalBytes += raw.byteLength
  }

  const unsigned: Pmu1ManifestWire = {
    schema: PMU1_WIRE_SCHEMA,
    format: "PMU1",
    generation: options.generation,
    runtimeFingerprint: options.runtimeFingerprint,
    totalBytes,
    ed25519Signature: "",
    files
  }
  const canonical = formatPmu1CanonicalManifestString(unsigned)
  const sig = crypto.sign(null, Buffer.from(canonical, "utf8"), TEST_KEYS.privateKey)
  if (options.tamperSig) {
    sig[0] = (sig[0]! ^ 0xff) & 0xff
  }
  const wgslBytes = options.rawFiles["shaders/orb.wgsl"] ?? new Uint8Array(0)
  const wgslText = new TextDecoder().decode(wgslBytes)
  const wgslValid =
    !hasExecutableBinaryMagic(wgslBytes) && !wgslText.includes("INVALID_WGSL")
  const wgslSha256 = crypto.createHash("sha256").update(wgslBytes).digest("hex")

  return {
    manifest: {
      ...unsigned,
      ed25519Signature: sig.toString("base64url")
    },
    casBlobs,
    wgslValid,
    wgslSha256
  }
}

type OtaAct =
  | { readonly tag: "savePsb1Draft"; readonly draftText: string; readonly scrollPx: number }
  | { readonly tag: "publishHealthyWgslGen"; readonly dropFirstRangeHalf: boolean }
  | { readonly tag: "publishBrokenWgslGen" }
  | { readonly tag: "publishMismatchedFingerprint" }
  | { readonly tag: "publishDisguisedWasmMagic" }
  | { readonly tag: "checkAndStage" }
  | { readonly tag: "applyAndVerifyShader"; readonly interactiveFirst: boolean }

interface OtaReply {
  readonly tag: string
  readonly ok: boolean
}

interface OtaSnapshot {
  readonly badWgslServingViolations: number
  readonly psb1DraftLossViolations: number
  readonly fingerprintBypassViolations: number
  readonly binaryMagicBypassViolations: number
  readonly strikeQuarantineViolations: number
}

class OtaPmu1TearHarness {
  readonly scheduler = new EffectHostScheduler()
  private readonly plantBug: boolean
  private engine: OtaSupervisorEngine | undefined
  private nextGen = 2
  private currentFeed: PublishedGen
  private dropNextRangeOnce = false
  private expectedDraft: { text: string; scrollPx: number } | undefined
  private genMeta = new Map<number, { wgslValid: boolean; wgslSha256: string }>()

  private badWgslServingViolations = 0
  private psb1DraftLossViolations = 0
  private fingerprintBypassViolations = 0
  private binaryMagicBypassViolations = 0
  private strikeQuarantineViolations = 0

  constructor(plantBug: boolean) {
    this.plantBug = plantBug
    const enc = new TextEncoder()
    this.currentFeed = buildSignedManifest({
      generation: 2,
      runtimeFingerprint: HOST_FP,
      rawFiles: {
        "index.html": enc.encode("<!doctype html><title>Gen 2</title>"),
        "shaders/orb.wgsl": enc.encode(
          "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.1, 0.8, 0.4, 1.0); }"
        )
      }
    })
    this.genMeta.set(1, { wgslValid: true, wgslSha256: "embedded" })
    this.genMeta.set(2, {
      wgslValid: true,
      wgslSha256: this.currentFeed.wgslSha256
    })
  }

  private ensureEngine(): Effect.Effect<OtaSupervisorEngine> {
    const self = this
    if (self.engine !== undefined) {
      return Effect.succeed(self.engine)
    }
    const enc = new TextEncoder()
    return Effect.map(
      makeOtaSupervisorEngine({
        embeddedGeneration: 1,
        runtimeFingerprint: HOST_FP,
        embeddedAssets: {
          "index.html": enc.encode("<!doctype html><title>Embedded Gen 1</title>"),
          "shaders/orb.wgsl": enc.encode(
            "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }"
          )
        },
        transport: {
          fetchLatestManifest: () => Effect.sync(() => self.currentFeed.manifest),
          fetchCasZstdBlob: (sha) => {
            const b = self.currentFeed.casBlobs.get(sha)
            if (!b) {
              return Effect.fail(
                new OtaSupervisorError({
                  code: "transport_failed",
                  message: `Missing CAS blob ${sha}`
                })
              )
            }
            return Effect.succeed(b)
          },
          fetchCasZstdBlobRange: (sha, offset) => {
            const b = self.currentFeed.casBlobs.get(sha)
            if (!b) {
              return Effect.fail(
                new OtaSupervisorError({
                  code: "transport_failed",
                  message: `Missing CAS blob ${sha}`
                })
              )
            }
            return Effect.sync(() => {
              if (self.dropNextRangeOnce && offset === 0 && b.byteLength > 6) {
                self.dropNextRangeOnce = false
                const cut = Math.floor(b.byteLength / 2)
                return {
                  status: 200 as const,
                  chunk: b.subarray(0, cut),
                  complete: false
                }
              }
              if (offset > 0) {
                return {
                  status: 206 as const,
                  chunk: b.subarray(offset),
                  complete: true
                }
              }
              return { status: 200 as const, chunk: b, complete: true }
            })
          },
          decompressZstd: (zst) =>
            Effect.try({
              try: () => new Uint8Array(zlib.zstdDecompressSync(zst)),
              catch: (cause) =>
                new OtaSupervisorError({
                  code: "transport_failed",
                  message: "zstd decompression failed",
                  cause
                })
            }),
          verifySignature: (canonicalUtf8, sigB64Url) =>
            Effect.sync(() => {
              const sig = Buffer.from(sigB64Url, "base64url")
              if (sig.length !== 64) return false
              return crypto.verify(null, canonicalUtf8, TEST_KEYS.publicKey, sig)
            })
        }
      }),
      (eng) => {
        self.engine = eng
        return eng
      }
    )
  }

  act(act: OtaAct): Promise<OtaReply> {
    const self = this
    const enc = new TextEncoder()

    return this.scheduler.run(
      Effect.gen(function* () {
        const eng = yield* self.ensureEngine()
        yield* Effect.yieldNow

        if (act.tag === "savePsb1Draft") {
          const state = {
            composerDraft: act.draftText,
            scrollOffsetPx: act.scrollPx,
            activeSessionCursor: "sess_tear"
          }
          const wire = yield* eng.saveContinuationDraft(state)
          const rt = decodePsb1Continuation(encodePsb1Continuation(state))
          if (wire[0] !== 0x50 || rt.composerDraft !== act.draftText) {
            self.psb1DraftLossViolations += 1
          }
          self.expectedDraft = { text: act.draftText, scrollPx: act.scrollPx }
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "publishHealthyWgslGen") {
          self.nextGen += 1
          const g = self.nextGen
          self.currentFeed = buildSignedManifest({
            generation: g,
            runtimeFingerprint: HOST_FP,
            rawFiles: {
              "index.html": enc.encode(`<!doctype html><title>Healthy ${g}</title>`),
              "shaders/orb.wgsl": enc.encode(
                `@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.${g % 9}, 0.7, 0.3, 1.0); }`
              )
            }
          })
          self.genMeta.set(g, {
            wgslValid: true,
            wgslSha256: self.currentFeed.wgslSha256
          })
          self.dropNextRangeOnce = act.dropFirstRangeHalf
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "publishBrokenWgslGen") {
          self.nextGen += 1
          const g = self.nextGen
          self.currentFeed = buildSignedManifest({
            generation: g,
            runtimeFingerprint: HOST_FP,
            rawFiles: {
              "index.html": enc.encode(`<!doctype html><title>Broken ${g}</title>`),
              "shaders/orb.wgsl": enc.encode(`INVALID_WGSL_GEN_${g} {{{`)
            }
          })
          self.genMeta.set(g, {
            wgslValid: false,
            wgslSha256: self.currentFeed.wgslSha256
          })
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "publishMismatchedFingerprint") {
          const g = self.nextGen + 1
          self.currentFeed = buildSignedManifest({
            generation: g,
            runtimeFingerprint: OTHER_FP,
            rawFiles: {
              "index.html": enc.encode(`<!doctype html><title>BadFP ${g}</title>`),
              "shaders/orb.wgsl": enc.encode(
                "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }"
              )
            }
          })
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "publishDisguisedWasmMagic") {
          const g = self.nextGen + 1
          self.currentFeed = buildSignedManifest({
            generation: g,
            runtimeFingerprint: HOST_FP,
            rawFiles: {
              "index.html": enc.encode(`<!doctype html><title>WasmMagic ${g}</title>`),
              "shaders/orb.wgsl": Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
            }
          })
          return { tag: act.tag, ok: true }
        }

        if (act.tag === "checkAndStage") {
          const targetFp = self.currentFeed.manifest.runtimeFingerprint
          const targetWgsl = self.currentFeed.manifest.files["shaders/orb.wgsl"]
          const rawZst = targetWgsl ? self.currentFeed.casBlobs.get(targetWgsl.sha256) : undefined
          const hasMagic =
            rawZst !== undefined &&
            hasExecutableBinaryMagic(new Uint8Array(zlib.zstdDecompressSync(rawZst)))

          const res = yield* Effect.exit(eng.checkAndStage)
          if (res._tag === "Success") {
            if (targetFp !== HOST_FP) {
              self.fingerprintBypassViolations += 1
            }
            if (hasMagic) {
              self.binaryMagicBypassViolations += 1
            }
            return { tag: act.tag, ok: true }
          }
          return { tag: act.tag, ok: false }
        }

        // applyAndVerifyShader: boots/applies staged slot, verifies both orderings of markInteractive & WGSL compilation
        const preSnap = yield* eng.getStatus
        if (preSnap.stagedGeneration > 0) {
          if (self.expectedDraft !== undefined) {
            yield* eng.applyStaged({
              voiceActive: false,
              turnActive: false,
              approvalPending: false,
              hasUnsentDraft: true
            })
          } else {
            yield* eng.bootNextLaunch
          }

          const servingGen = yield* eng.getServingGeneration
          const meta = self.genMeta.get(servingGen) ?? {
            wgslValid: true,
            wgslSha256: ""
          }

          if (meta.wgslValid) {
            if (act.interactiveFirst) {
              yield* eng.markInteractive
              yield* eng.reportWgslCompilation({ ok: true, elapsedMs: 50 })
            } else {
              yield* eng.reportWgslCompilation({ ok: true, elapsedMs: 50 })
              yield* eng.markInteractive
            }
          } else if (!self.plantBug) {
            if (act.interactiveFirst) {
              yield* eng.markInteractive
            }
            const r1 = yield* eng.reportWgslCompilation({
              ok: false,
              shaderSha256: meta.wgslSha256,
              errorMessage: "GPUCompilationInfo fatal error",
              elapsedMs: 50
            })
            if (r1.status.stagedGeneration === servingGen) {
              yield* eng.bootNextLaunch
              if (act.interactiveFirst) {
                yield* eng.markInteractive
              }
              const r2 = yield* eng.reportWgslCompilation({
                ok: false,
                shaderSha256: meta.wgslSha256,
                errorMessage: "GPUCompilationInfo fatal error",
                elapsedMs: 50
              })
              if (!r2.status.quarantinedGenerations.includes(servingGen)) {
                self.strikeQuarantineViolations += 1
              }
            }
          }
        }

        const finalGen = yield* eng.getServingGeneration
        const finalMeta = self.genMeta.get(finalGen)
        if (finalMeta && !finalMeta.wgslValid) {
          self.badWgslServingViolations += 1
        }

        if (self.expectedDraft !== undefined) {
          const restored = yield* eng.restoreContinuationDraft
          if (
            !restored ||
            restored.composerDraft !== self.expectedDraft.text ||
            restored.scrollOffsetPx !== self.expectedDraft.scrollPx
          ) {
            self.psb1DraftLossViolations += 1
          }
        }

        return { tag: act.tag, ok: true }
      })
    )
  }

  observe(): OtaSnapshot {
    return {
      badWgslServingViolations: this.badWgslServingViolations,
      psb1DraftLossViolations: this.psb1DraftLossViolations,
      fingerprintBypassViolations: this.fingerprintBypassViolations,
      binaryMagicBypassViolations: this.binaryMagicBypassViolations,
      strikeQuarantineViolations: this.strikeQuarantineViolations
    }
  }
}

const otaHost = host<OtaPmu1TearHarness, OtaAct, OtaReply, OtaSnapshot>({
  scheduler: (h) => h.scheduler,
  open: (ctx) => new OtaPmu1TearHarness(ctx.bug === "pmu1-bad-wgsl-no-quarantine-rollback"),
  act: (h, act) => h.act(act),
  observe: (h) => h.observe()
})

interface ModelState {
  steps: number
}

export default test<OtaAct, ModelState, { ota: typeof otaHost }>({
  id: "ota-pmu1-wgsl-rollback",
  description:
    "Concurrent Effect 4 MBT verification of PMU1 HTTP Range resume, runtimeFingerprint pin, binary-magic quarantine, PSB1 draft preservation, and 2-strike bad-WGSL rollback",
  bug: "pmu1-bad-wgsl-no-quarantine-rollback",
  maxSteps: 14,
  concurrency: 2,
  hosts: { ota: otaHost },
  state: () => ({ steps: 0 }),
  choices(): Choice<OtaAct>[] {
    return [
      choice({ tag: "savePsb1Draft", draftText: "Unsent composer patch notes", scrollPx: 640 }, 4),
      choice({ tag: "publishHealthyWgslGen", dropFirstRangeHalf: true }, 4),
      choice({ tag: "publishHealthyWgslGen", dropFirstRangeHalf: false }, 4),
      choice({ tag: "publishBrokenWgslGen" }, 5),
      choice({ tag: "publishMismatchedFingerprint" }, 2),
      choice({ tag: "publishDisguisedWasmMagic" }, 2),
      choice({ tag: "checkAndStage" }, 6),
      choice({ tag: "applyAndVerifyShader", interactiveFirst: true }, 3),
      choice({ tag: "applyAndVerifyShader", interactiveFirst: false }, 3)
    ]
  },
  act(w, a) {
    w.state.steps += 1
    w.hosts.ota.send(a)
  },
  check(w) {
    const snap = w.snapshots.ota
    assert(
      snap.badWgslServingViolations === 0,
      "broken-wgsl-never-remains-active-after-health-check"
    )
    expect(snap.psb1DraftLossViolations, "psb1-draft-preserved-across-swaps-and-rollbacks").toEqual(0)
    expect(snap.fingerprintBypassViolations, "mismatched-runtime-fingerprint-rejected").toEqual(0)
    expect(snap.binaryMagicBypassViolations, "disguised-wasm-elf-macho-rejected").toEqual(0)
    expect(snap.strikeQuarantineViolations, "two-strikes-quarantine-faulty-generation").toEqual(0)
  }
})
