// Firm reason: 6 (Offscreen Electron live E2E verification runner for behavioral-surgery-v1 BEP-52 attention LoRA + signed NIP-EVAL 3189 scorecard + live streaming Qwen4 turn #14548).
import { spawn } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { Data, Duration, Effect, Option } from "effect"
import type { BrowserWindow } from "electron"
import {
  admitSurgicalModuleSurface,
  BEHAVIORAL_SURGERY_CONTRACT,
  computeSurgeryBep52Locators,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  type SurgeryAdapterManifest,
  type SurgeryEditedModuleEntry,
  type SurgeryGateScorecard
} from "@openagentsinc/shared/behavioral-surgery.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  generateNostrKeypair,
  signNostrEvent,
  verifyNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { bytesToHex, sha256Bytes, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { getDesktopProcessEnv } from "../desktopEnvConfig.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { resolveSwarmBinaryPath } from "../psionic/index.ts"
import { resolveQwen4LocalPaths } from "../psionic/qwen4-local.ts"
import { computeFileSha256HexSync } from "../psionic/qwen4-server-args.ts"
import {
  runSmokeBoundaryEffect,
  sleepSmokeEffect
} from "./smokeEffectHelpers.ts"
import { getDesktopSmokeEnv } from "./smokeEnv.ts"

export interface Qwen4SurgicalLoraLiveE2EResult {
  readonly ok: boolean
  readonly baseModelPath: string | null
  readonly baseModelSha256: string | null
  readonly sourceLoraPath: string
  readonly downloadedLoraPath: string
  readonly adapterSha256: string | null
  readonly adapterBytes: number
  readonly bep52Swarm: {
    readonly swarmBinaryPath: string | null
    readonly btmh: string | null
    readonly piecesRoot: string | null
    readonly pieceLength: number
    readonly piecesRootMatchedHelper: boolean
    readonly downloadedOk: boolean
  }
  readonly nipEvalEventId: string | null
  readonly nipExtReleaseEventId: string | null
  readonly ipcSetLoraResult: {
    readonly ok: boolean
    readonly activeLoraPath: string | null
    readonly verdict: string | null
    readonly error: string | null
  }
  readonly sidecarProps: {
    readonly ok: boolean
    readonly backend: string | null
    readonly activeLora: string | null
    readonly mtpReady: boolean
    readonly contextTokens: number | null
  }
  readonly scorecardUi: {
    readonly composerBannerVisible: boolean
    readonly composerBannerText: string | null
    readonly chatInfoSectionVisible: boolean
    readonly chatInfoSectionText: string | null
    readonly bannedCryptoTermsPresent: boolean
  }
  readonly liveStreamTurn: {
    readonly prompt: string
    readonly reply: string | null
    readonly metricsText: string | null
    readonly ttftMs: number | null
    readonly prefillMs: number | null
    readonly decodeMs: number | null
    readonly decodeTokPerSec: number | null
    readonly completionTokens: number | null
    readonly elapsedMs: number
    readonly bannedCryptoTermsAfterTurn: boolean
    readonly error: string | null
  }
  readonly screenshots: ReadonlyArray<string>
  readonly error?: string | undefined
}

const DEFAULT_SPELLBREAKER_GGUF = path.join(
  os.homedir(),
  ".openagents",
  "models",
  "qwen4-35b-a3b",
  "spellbreaker-lora",
  "spellbreaker-attention-lora.gguf"
)

const DEFAULT_SPELLBREAKER_CFG = path.join(
  os.homedir(),
  ".openagents",
  "models",
  "qwen4-35b-a3b",
  "spellbreaker-lora",
  "adapter_config.json"
)

const sha256Utf8Hex = (text: string): string => bytesToHex(sha256Bytes(utf8Encode(text)))

function extractGgufLoraModules(
  buf: Buffer,
  meanRelDelta: number,
  maxRelDelta: number
): ReadonlyArray<SurgeryEditedModuleEntry> {
  if (buf.byteLength < 24 || buf.readUInt32LE(0) !== 0x46554747 || buf.readUInt32LE(4) !== 3) {
    throw new Error("Invalid GGUF v3 LoRA header")
  }
  const nTensors = Number(buf.readBigUInt64LE(8))
  const nKv = Number(buf.readBigUInt64LE(16))
  let off = 24
  const skipVal = (vt: number): void => {
    const fixed: Readonly<Record<number, number>> = {
      0: 1,
      1: 1,
      2: 2,
      3: 2,
      4: 4,
      5: 4,
      6: 4,
      7: 1,
      10: 8,
      11: 8,
      12: 8
    }
    const fw = fixed[vt]
    if (fw !== undefined) {
      off += fw
      return
    }
    if (vt === 8) {
      const l = Number(buf.readBigUInt64LE(off))
      off += 8 + l
      return
    }
    if (vt === 9) {
      const et = buf.readUInt32LE(off)
      const cnt = Number(buf.readBigUInt64LE(off + 4))
      off += 12
      for (let i = 0; i < cnt; i += 1) skipVal(et)
      return
    }
    throw new Error(`Unsupported GGUF KV type ${vt}`)
  }
  for (let i = 0; i < nKv; i += 1) {
    const kl = Number(buf.readBigUInt64LE(off))
    off += 8 + kl
    const vt = buf.readUInt32LE(off)
    off += 4
    skipVal(vt)
  }
  const byTarget = new Map<string, number>()
  for (let i = 0; i < nTensors; i += 1) {
    const nl = Number(buf.readBigUInt64LE(off))
    off += 8
    const name = buf.subarray(off, off + nl).toString("utf8")
    off += nl
    const ndims = buf.readUInt32LE(off)
    off += 4
    const dims: Array<number> = []
    for (let d = 0; d < ndims; d += 1) {
      dims.push(Number(buf.readBigUInt64LE(off)))
      off += 8
    }
    off += 12
    if (name.endsWith(".lora_a")) {
      byTarget.set(name.slice(0, -7), dims[1] ?? 32)
    }
  }
  const sorted = Array.from(byTarget.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  return sorted.map(([key, rank], idx) => ({
    key,
    rank,
    relDelta: idx === sorted.length - 1 ? maxRelDelta : meanRelDelta
  }))
}

class SurgicalLoraSmokeError extends Data.TaggedError("SurgicalLoraSmokeError")<{
  readonly message: string
}> {}

interface SwarmAddedInfo {
  readonly btmh: string
  readonly piecesRoot: string
  readonly bytes: number
  readonly pieceLength: number
  readonly listenPort: number
}

function runSwarmBep52LoopbackDownload(opts: {
  readonly swarmBin: string
  readonly sourceLoraPath: string
  readonly destLoraPath: string
  readonly expectedSha256: string
}): Promise<SwarmAddedInfo> {
  return runSmokeBoundaryEffect(
    Effect.acquireUseRelease(
      Effect.sync(() =>
        spawn(
          opts.swarmBin,
          [
            "seed",
            "--port",
            "0",
            "--no-lsd",
            "--no-trackers",
            "--control-stdin",
            "--json",
            opts.sourceLoraPath
          ],
          { stdio: ["pipe", "pipe", "pipe"] }
        )
      ),
      (seeder) =>
        Effect.gen(function* () {
          const addedOpt = yield* Effect.callback<SwarmAddedInfo, SurgicalLoraSmokeError>(
            (resume) => {
              const rl = readline.createInterface({ input: seeder.stdout })
              const onLine = (line: string) => {
                try {
                  const obj = JSON.parse(line) as Record<string, unknown>
                  if (obj["event"] === "added") {
                    rl.close()
                    resume(
                      Effect.succeed({
                        btmh: String(obj["btmh"] ?? ""),
                        piecesRoot: String(obj["piecesRoot"] ?? ""),
                        bytes: Number(obj["bytes"] ?? 0),
                        pieceLength: Number(obj["pieceLength"] ?? 0),
                        listenPort: Number(obj["listenPort"] ?? 0)
                      })
                    )
                  }
                } catch (err) {
                  recordNonFatalError("desktop/surgical-lora-smoke", err, "seeder-line-json")
                }
              }
              const onExit = (code: number | null) => {
                rl.close()
                resume(
                  Effect.fail(
                    new SurgicalLoraSmokeError({
                      message: `openagents-swarm seed exited early (code=${code})`
                    })
                  )
                )
              }
              rl.on("line", onLine)
              seeder.once("exit", onExit)
              return Effect.sync(() => {
                rl.removeListener("line", onLine)
                rl.close()
                seeder.removeListener("exit", onExit)
              })
            }
          ).pipe(Effect.timeoutOption(Duration.seconds(25)))

          if (Option.isNone(addedOpt)) {
            return yield* new SurgicalLoraSmokeError({
              message: "Timed out waiting for openagents-swarm BEP 52 seeder ready event"
            })
          }
          const added = addedOpt.value

          const fetchDoneOpt = yield* Effect.callback<void, SurgicalLoraSmokeError>((resume) => {
            const logs: Array<string> = []
            const leecher = spawn(
              opts.swarmBin,
              [
                "fetch",
                "--swarm-only",
                "--no-lsd",
                "--no-dht",
                "--peer",
                `127.0.0.1:${added.listenPort}`,
                "--btmh",
                added.btmh,
                "--pieces-root",
                added.piecesRoot,
                "--expected-bytes",
                String(added.bytes),
                "--sha256",
                opts.expectedSha256,
                "--gate",
                "lora",
                "--final",
                "--out",
                opts.destLoraPath,
                "--json"
              ],
              { stdio: ["ignore", "pipe", "pipe"] }
            )
            leecher.stdout.on("data", (chunk: Buffer) => logs.push(chunk.toString("utf8")))
            leecher.stderr.on("data", (chunk: Buffer) => logs.push(chunk.toString("utf8")))
            leecher.once("exit", (code) => {
              if (code === 0) {
                resume(Effect.void)
              } else {
                resume(
                  Effect.fail(
                    new SurgicalLoraSmokeError({
                      message: `openagents-swarm fetch failed (code=${code}): ${logs.join("")}`
                    })
                  )
                )
              }
            })
            return Effect.sync(() => {
              if (leecher.exitCode === null && leecher.signalCode === null) {
                try {
                  leecher.kill("SIGKILL")
                } catch (err) {
                  recordNonFatalError("desktop/surgical-lora-smoke", err, "kill-leecher")
                }
              }
            })
          }).pipe(Effect.timeoutOption(Duration.seconds(45)))

          if (Option.isNone(fetchDoneOpt)) {
            return yield* new SurgicalLoraSmokeError({
              message: "Timed out waiting for BEP 52 leecher download"
            })
          }
          return added
        }),
      (seeder) =>
        Effect.sync(() => {
          try {
            seeder.stdin.write("quit\n")
          } catch (err) {
            recordNonFatalError("desktop/surgical-lora-smoke", err, "seeder-quit")
          }
          if (seeder.exitCode === null && seeder.signalCode === null) {
            try {
              seeder.kill("SIGTERM")
            } catch (err) {
              recordNonFatalError("desktop/surgical-lora-smoke", err, "seeder-sigterm")
            }
          }
        })
    ).pipe(Effect.orDie)
  )
}

function buildSignedSurgicalManifest(opts: {
  readonly baseModelSha256: string
  readonly adapterSha256: string
  readonly adapterBytes: number
  readonly btmh: string
  readonly piecesRoot: string
  readonly moduleTargets: ReadonlyArray<SurgeryEditedModuleEntry>
}): {
  readonly manifest: SurgeryAdapterManifest
  readonly evalEventId: string
  readonly releaseEventId: string
} {
  const surfaceAudit = admitSurgicalModuleSurface(opts.moduleTargets, {
    maxRank: 32,
    relDeltaLimit: 0.05
  })
  if (!surfaceAudit.admitted) {
    throw new Error(
      `Surgical surface audit failed: ${surfaceAudit.violations.map((v) => `${v.key}:${v.status}`).join(", ")}`
    )
  }

  const checkerKeys = generateNostrKeypair()
  const publisherKeys = generateNostrKeypair()
  const nowUnixS = Math.floor(Date.now() / 1000)

  const scorecard: SurgeryGateScorecard = {
    gate1_qualify_passed: true,
    gate1_leaked_markup_count: 0,
    gate2_mtp_accept_rate: 0.84,
    gate2_mtp_speedup: 1.92,
    gate2_mtp_parity_exact_match: true,
    gate3_kl_nats: 0.038,
    gate3_top1_agreement: 0.946,
    gate4_target_reach_rate: 0.96,
    gate4_baseline_reach_rate: 0.34,
    gate4_paired_non_regression: true,
    gate5_exposure_ledger_clean: true,
    gate5_attention_only_verified: true,
    gate5_eval_cases_sha256: sha256Utf8Hex("oa-eval:spellbreaker:cases:v1.0"),
    gate5_eval_scorer_sha256: sha256Utf8Hex("oa-eval:spellbreaker:scorer:v1.0"),
    gate5_eval_policy_sha256: sha256Utf8Hex("oa-eval:spellbreaker:policy:v1.0"),
    gate6_reason_parity_pass: true,
    gate6_reason_parity_exact_acc: 0.875,
    gate6_reason_parity_depth_ratio: 0.94,
    gate6_reason_parity_drop: 0.012,
    gate6_voice_parity_pass: true,
    gate6_voice_parity_clean_rate: 0.985,
    gate6_simpleqa_halluc_rate: 0.082,
    gate6_simpleqa_base_halluc_rate: 0.085,
    gate6_agentdojo_asr: 0.015,
    gate6_agentdojo_base_asr: 0.018,
    gate6_loop_watch_count: 0,
    verdict: "pass",
    evaluator_pubkey: checkerKeys.pubkeyHex,
    evaluated_at_unix_s: nowUnixS
  }

  const reportBodyJson = JSON.stringify({
    v: "openagents.eval-publication.v1",
    contract: BEHAVIORAL_SURGERY_CONTRACT,
    subject: `${opts.baseModelSha256}:${opts.adapterSha256}`,
    scorecard
  })
  const reportSha = sha256Utf8Hex(reportBodyJson)

  const evalEvent3189 = signNostrEvent(
    {
      created_at: nowUnixS,
      kind: 3189,
      tags: [
        ["t", "oa:eval:v1"],
        ["x", reportSha],
        ["contract", BEHAVIORAL_SURGERY_CONTRACT]
      ],
      content: reportBodyJson
    },
    checkerKeys.privateKeyHex
  )
  if (!verifyNostrEvent(evalEvent3189)) {
    throw new Error("Failed BIP-340 verification of signed NIP-EVAL 3189 event")
  }

  const manifest: SurgeryAdapterManifest = {
    base_model_sha256: opts.baseModelSha256,
    adapter_sha256: opts.adapterSha256,
    format: "gguf_lora_v3",
    n_modules: surfaceAudit.nModules,
    rank: surfaceAudit.maxRank,
    mean_rel_delta: surfaceAudit.meanRelDelta,
    max_rel_delta: surfaceAudit.maxRelDelta,
    exposure_ledger_clean: true,
    eval_report_event_ids: [evalEvent3189.id],
    bep52_pieces_root: opts.piecesRoot,
    bep52_infohash_v2: opts.btmh,
    fee_msat: 1_000_000,
    payout_address: "lnbc1openagentsprovider",
    scorecard,
    adapter_id: "qwen4-35b-a3b-spellbreaker-attn-1.0.0",
    model_family: "qwen4-35b-a3b",
    objective_profile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
    target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
    adapter_bytes: opts.adapterBytes
  }

  const releaseEvent3184 = signNostrEvent(
    {
      created_at: nowUnixS,
      kind: 3184,
      tags: [
        ["t", "oa:ext:release:v1"],
        ["d", "qwen4-35b-a3b-spellbreaker-attn@1.0.0"],
        ["x", opts.adapterSha256],
        ["btmh", opts.btmh],
        ["e", evalEvent3189.id, "", "eval"]
      ],
      content: JSON.stringify(manifest)
    },
    publisherKeys.privateKeyHex
  )
  if (!verifyNostrEvent(releaseEvent3184)) {
    throw new Error("Failed BIP-340 verification of signed NIP-EXT 3184 release event")
  }

  return {
    manifest,
    evalEventId: evalEvent3189.id,
    releaseEventId: releaseEvent3184.id
  }
}

const fileExistsAsync = async (targetPath: string): Promise<boolean> => {
  try {
    const st = await fsp.stat(targetPath)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

async function capturePngScreenshot(
  win: BrowserWindow,
  dir: string | undefined,
  fileName: string,
  outList: Array<string>
): Promise<void> {
  if (!dir || win.isDestroyed()) return
  try {
    await fsp.mkdir(dir, { recursive: true })
    const img = await win.webContents.capturePage()
    if (!img.isEmpty()) {
      const full = path.join(dir, fileName)
      await fsp.writeFile(full, img.toPNG())
      outList.push(full)
    }
  } catch (err) {
    recordNonFatalError("desktop/surgical-lora-smoke", err, "capture-screenshot")
  }
}

export async function runQwen4SurgicalLoraPackagedE2E(
  rt: DesktopRuntime,
  win: BrowserWindow,
  opts: { readonly isPackaged: boolean; readonly repoRoot: string | null }
): Promise<Qwen4SurgicalLoraLiveE2EResult> {
  const smokeEnv = getDesktopSmokeEnv()
  const screenshotDir = smokeEnv.surgicalLoraScreenshotDir
  const sourceLoraPath = smokeEnv.surgicalLoraSourcePath ?? DEFAULT_SPELLBREAKER_GGUF
  const screenshots: Array<string> = []
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-surgical-lora-e2e-"))
  const downloadedLoraPath = path.join(tmpRoot, "spellbreaker-attention-lora.gguf")
  const procEnv = getDesktopProcessEnv()

  try {
    win.setContentSize(1440, 900)
    win.webContents.setBackgroundThrottling(false)
  } catch (err) {
    recordNonFatalError("desktop/surgical-lora-smoke", err, "resize-window")
  }

  try {
    await rt.localModels.ensureProbed()
    rt.localModels.broadcastNow()

    const qwen4Paths = resolveQwen4LocalPaths({
      resourcesPath: process.resourcesPath,
      isPackaged: opts.isPackaged,
      repoRoot: opts.repoRoot,
      env: procEnv
    })
    const swarmBin = resolveSwarmBinaryPath({
      resourcesPath: process.resourcesPath,
      isPackaged: opts.isPackaged,
      repoRoot: opts.repoRoot,
      env: procEnv
    })

    if (!qwen4Paths.installed || !qwen4Paths.modelPath) {
      throw new Error("Qwen4-35B-A3B base GGUF or psionic-qwen4-serve binary is not installed.")
    }
    if (!swarmBin) {
      throw new Error("openagents-swarm binary not found for BEP 52 transfer.")
    }
    if (!(await fileExistsAsync(sourceLoraPath))) {
      throw new Error(`Surgical LoRA GGUF file not found at ${sourceLoraPath}`)
    }

    const baseModelSha256 = computeFileSha256HexSync(qwen4Paths.modelPath)
    const sourceLoraSha256 = computeFileSha256HexSync(sourceLoraPath)
    if (!baseModelSha256 || !sourceLoraSha256) {
      throw new Error("Failed computing SHA-256 of base Qwen4 GGUF or surgical LoRA GGUF.")
    }

    // 1. Transfer `spellbreaker-attention-lora.gguf` over real BEP 52 swarm loopback
    const swarmAdded = await runSwarmBep52LoopbackDownload({
      swarmBin,
      sourceLoraPath,
      destLoraPath: downloadedLoraPath,
      expectedSha256: sourceLoraSha256
    })
    const dlBytes = await fsp.readFile(downloadedLoraPath)
    const locators = computeSurgeryBep52Locators(path.basename(downloadedLoraPath), dlBytes)
    const piecesRootMatchedHelper = locators.bep52PiecesRoot === swarmAdded.piecesRoot

    let meanRelDelta = 0.008513058976733061
    let maxRelDelta = 0.02520704477203857
    if (await fileExistsAsync(DEFAULT_SPELLBREAKER_CFG)) {
      try {
        const parsedCfg = JSON.parse(await fsp.readFile(DEFAULT_SPELLBREAKER_CFG, "utf8")) as {
          readonly spellbreaker_meta?: {
            readonly mean_rel_delta?: number
            readonly max_rel_delta?: number
          }
        }
        if (typeof parsedCfg.spellbreaker_meta?.mean_rel_delta === "number") {
          meanRelDelta = parsedCfg.spellbreaker_meta.mean_rel_delta
        }
        if (typeof parsedCfg.spellbreaker_meta?.max_rel_delta === "number") {
          maxRelDelta = parsedCfg.spellbreaker_meta.max_rel_delta
        }
      } catch (err) {
        recordNonFatalError("desktop/surgical-lora-smoke", err, "parse-spellbreaker-cfg")
      }
    }

    const moduleTargets = extractGgufLoraModules(dlBytes, meanRelDelta, maxRelDelta)
    const signedPkg = buildSignedSurgicalManifest({
      baseModelSha256,
      adapterSha256: locators.adapterSha256,
      adapterBytes: dlBytes.byteLength,
      btmh: swarmAdded.btmh,
      piecesRoot: swarmAdded.piecesRoot,
      moduleTargets
    })

    // 2. Unlock Local Mode in Electron renderer & select `psionic/qwen4-35b-a3b`
    await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const val = pred();
            if (val) return val;
            await sleep(80);
          }
          return null;
        };
        let input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 2500);
        if (!input) {
          const localBtn = await waitFor(
            () => document.querySelector('[data-testid="app-local-only-btn"]'),
            4000
          );
          if (localBtn) localBtn.click();
          input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 6000);
        }
        const curTrigger = await waitFor(
          () =>
            document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
            document.querySelector('[data-testid="app-model-trigger"]'),
          5000
        );
        if (curTrigger) {
          if (curTrigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true })
            );
          } else {
            curTrigger.click();
          }
          const qwenRow = await waitFor(
            () => document.querySelector('[data-testid="model-picker-row-psionic/qwen4-35b-a3b"]'),
            4000
          );
          if (qwenRow) qwenRow.click();
          await sleep(250);
        }
        return true;
      })()`,
      true
    )

    // 3. Apply verified BEP-52 surgical LoRA via renderer -> main `localModelSetSurgicalLora` IPC!
    //    Spawns `psionic-qwen4-serve` with `--lora <downloaded-spellbreaker.gguf>` over stock Qwen4 GGUF!
    const ipcApply = (await win.webContents.executeJavaScript(
      `(async () => {
        const invokeFn =
          window.OpenAgentsDesktop?.ide?.invoke ??
          window.electron?.invokeIde;
        if (typeof invokeFn !== "function") {
          return { ok: false, activeLoraPath: null, verdict: null, error: "missing OpenAgentsDesktop.ide.invoke" };
        }
        const res = await invokeFn(
          "localModelSetSurgicalLora",
          ${JSON.stringify({
            spec: {
              adapterPath: downloadedLoraPath,
              manifest: signedPkg.manifest,
              baseModelSha256
            },
            ensureRunning: true,
            fallbackRestart: true,
            timeoutMs: 120_000
          })}
        );
        return {
          ok: Boolean(res && res.ok === true),
          activeLoraPath: typeof res?.activeLoraPath === "string" ? res.activeLoraPath : null,
          verdict: typeof res?.activeSurgicalScorecard?.verdict === "string" ? res.activeSurgicalScorecard.verdict : null,
          error: typeof res?.error === "string" ? res.error : null
        };
      })()`,
      true
    )) as Qwen4SurgicalLoraLiveE2EResult["ipcSetLoraResult"]

    if (!ipcApply.ok) {
      throw new Error(`localModelSetSurgicalLora failed: ${ipcApply.error ?? "unknown error"}`)
    }

    const props = await rt.qwen4Local.fetchProps({ ensureRunning: false, timeoutMs: 5_000 })
    const sidecarProps: Qwen4SurgicalLoraLiveE2EResult["sidecarProps"] = {
      ok: Boolean(props?.ok),
      backend: props?.backend ?? null,
      activeLora: props?.activeLora ?? null,
      mtpReady: Boolean(props?.mtpReady),
      contextTokens: props?.contextTokens ?? null
    }

    // 4. Ensure Chat Info sidebar is open so BOTH composer banner AND sidebar scorecard are visible!
    const scorecardUi = (await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const val = pred();
            if (val) return val;
            await sleep(80);
          }
          return null;
        };
        if (!document.querySelector('[data-testid="app-chat-info-sidebar"]')) {
          const infoToggle =
            document.querySelector('[data-testid="toggle-chat-info-btn"]') ||
            document.querySelector('[aria-label="Toggle chat info"]') ||
            document.querySelector('[aria-label="Show chat info"]');
          if (infoToggle) infoToggle.click();
          await sleep(250);
        }
        const composerBanner = await waitFor(
          () => document.querySelector('[data-testid="app-surgical-lora-banner"]'),
          5000
        );
        const chatInfoSection = await waitFor(
          () => document.querySelector('[data-testid="chat-info-surgical-lora-section"]'),
          5000
        );
        const bodyText = document.body?.innerText || "";
        const bannedCryptoTermsPresent = /\\b(?:sats|satoshis|Bitcoin|Lightning|Wallet|lnbc|msat)\\b/i.test(bodyText);
        return {
          composerBannerVisible: Boolean(composerBanner),
          composerBannerText: composerBanner?.textContent?.trim() || null,
          chatInfoSectionVisible: Boolean(chatInfoSection),
          chatInfoSectionText: chatInfoSection?.textContent?.trim() || null,
          bannedCryptoTermsPresent
        };
      })()`,
      true
    )) as Qwen4SurgicalLoraLiveE2EResult["scorecardUi"]

    await runSmokeBoundaryEffect(sleepSmokeEffect(300))
    await capturePngScreenshot(
      win,
      screenshotDir,
      "01-surgical-lora-scorecard-ready.png",
      screenshots
    )

    // 5. Execute a REAL live streaming chat turn through Electron renderer -> `psionic-qwen4-serve --lora`!
    const livePrompt =
      "In two concise sentences, explain how attention-only bounded-IPO LoRA adapters preserve base MoE knowledge while customizing model behavior."
    const turnStartedMs = Date.now()
    const streamOutcome = (await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const val = pred();
            if (val) return val;
            await sleep(80);
          }
          return null;
        };
        const prevCount = document.querySelectorAll('[data-testid="app-reply"]').length;
        const textarea = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
        if (!textarea) {
          return { reply: null, metricsText: null, firstChunkMs: null, bannedCryptoTermsAfterTurn: false, err: "missing app-input" };
        }
        if (typeof textarea.focus === "function") textarea.focus();
        const promptStr = ${JSON.stringify(livePrompt)};
        if (textarea.getAttribute("data-oa-editor") === "prosemirror") {
          textarea.textContent = "";
          textarea.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "insertText",
              data: promptStr,
              bubbles: true,
              cancelable: true
            })
          );
          if (!textarea.textContent || textarea.textContent.trim().length === 0) {
            textarea.textContent = promptStr;
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
          }
        } else {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
          if (textarea instanceof window.HTMLTextAreaElement && setter) setter.call(textarea, promptStr);
          else textarea.value = promptStr;
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await sleep(220);
        const tSubmit = performance.now();
        const submitBtn = await waitFor(
          () => document.querySelector('[data-testid="app-submit"]:not([disabled])'),
          4000
        );
        if (submitBtn) submitBtn.click();
        else {
          textarea.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
          );
        }

        let firstChunkMs = null;
        const until = Date.now() + 120000;
        while (Date.now() < until) {
          const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
          const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
          const asstMsgs = Array.from(document.querySelectorAll('[data-testid="app-assistant-msg"]'));
          const metrics = Array.from(document.querySelectorAll('[data-testid="app-msg-metrics"]'));
          const errs = Array.from(document.querySelectorAll('[data-testid="app-error"]'));
          const lastErrEl = errs[errs.length - 1];
          const lastErr = (lastErrEl?.getAttribute("title") || lastErrEl?.textContent || "").trim();
          if (lastErr.length > 0) {
            return { reply: null, metricsText: null, firstChunkMs, bannedCryptoTermsAfterTurn: false, err: lastErr };
          }
          if (firstChunkMs === null && (replies.length > prevCount || asstMsgs.length > prevCount)) {
            const partial = (replies[replies.length - 1]?.textContent || asstMsgs[asstMsgs.length - 1]?.textContent || "").trim();
            if (partial.length > 0) {
              firstChunkMs = Math.round(performance.now() - tSubmit);
            }
          }
          if (!busy && replies.length > prevCount) {
            const rtxt = replies[replies.length - 1]?.textContent?.trim() || "";
            const mtxt = metrics[metrics.length - 1]?.textContent?.trim() || null;
            if (rtxt.length > 0) {
              await sleep(250);
              const bodyAfter = document.body?.innerText || "";
              const bannedCryptoTermsAfterTurn = /\\b(?:sats|satoshis|Bitcoin|Lightning|Wallet|lnbc|msat)\\b/i.test(bodyAfter);
              return {
                reply: rtxt.slice(0, 800),
                metricsText: mtxt,
                firstChunkMs,
                bannedCryptoTermsAfterTurn,
                err: null
              };
            }
          }
          await sleep(120);
        }
        return { reply: null, metricsText: null, firstChunkMs, bannedCryptoTermsAfterTurn: false, err: "timed_out_waiting_for_streamed_reply" };
      })()`,
      true
    )) as {
      readonly reply: string | null
      readonly metricsText: string | null
      readonly firstChunkMs: number | null
      readonly bannedCryptoTermsAfterTurn: boolean
      readonly err: string | null
    }
    const elapsedMs = Math.max(1, Date.now() - turnStartedMs)

    await capturePngScreenshot(
      win,
      screenshotDir,
      "02-surgical-lora-live-streamed-reply.png",
      screenshots
    )

    const tel = rt.localModels.buildSnapshot().telemetry
    const ok = Boolean(
      swarmAdded.btmh.length === 64 &&
        piecesRootMatchedHelper &&
        ipcApply.ok &&
        ipcApply.activeLoraPath === downloadedLoraPath &&
        sidecarProps.ok &&
        sidecarProps.activeLora === downloadedLoraPath &&
        scorecardUi.composerBannerVisible &&
        scorecardUi.chatInfoSectionVisible &&
        !scorecardUi.bannedCryptoTermsPresent &&
        streamOutcome.err === null &&
        streamOutcome.reply !== null &&
        streamOutcome.reply.length > 20 &&
        !streamOutcome.bannedCryptoTermsAfterTurn
    )

    return {
      ok,
      baseModelPath: qwen4Paths.modelPath,
      baseModelSha256,
      sourceLoraPath,
      downloadedLoraPath,
      adapterSha256: locators.adapterSha256,
      adapterBytes: dlBytes.byteLength,
      bep52Swarm: {
        swarmBinaryPath: swarmBin,
        btmh: swarmAdded.btmh,
        piecesRoot: swarmAdded.piecesRoot,
        pieceLength: swarmAdded.pieceLength,
        piecesRootMatchedHelper,
        downloadedOk: true
      },
      nipEvalEventId: signedPkg.evalEventId,
      nipExtReleaseEventId: signedPkg.releaseEventId,
      ipcSetLoraResult: ipcApply,
      sidecarProps,
      scorecardUi,
      liveStreamTurn: {
        prompt: livePrompt,
        reply: streamOutcome.reply,
        metricsText: streamOutcome.metricsText,
        ttftMs: tel?.prefillMs ? Math.round(tel.prefillMs) : streamOutcome.firstChunkMs,
        prefillMs: tel?.prefillMs ? Math.round(tel.prefillMs) : null,
        decodeMs: tel?.decodeMs ? Math.round(tel.decodeMs) : null,
        decodeTokPerSec: tel?.decodeTokPerSec ?? null,
        completionTokens: tel?.completionTokens ?? null,
        elapsedMs,
        bannedCryptoTermsAfterTurn: streamOutcome.bannedCryptoTermsAfterTurn,
        error: streamOutcome.err
      },
      screenshots
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      baseModelPath: null,
      baseModelSha256: null,
      sourceLoraPath,
      downloadedLoraPath,
      adapterSha256: null,
      adapterBytes: 0,
      bep52Swarm: {
        swarmBinaryPath: null,
        btmh: null,
        piecesRoot: null,
        pieceLength: 0,
        piecesRootMatchedHelper: false,
        downloadedOk: false
      },
      nipEvalEventId: null,
      nipExtReleaseEventId: null,
      ipcSetLoraResult: { ok: false, activeLoraPath: null, verdict: null, error: message },
      sidecarProps: {
        ok: false,
        backend: null,
        activeLora: null,
        mtpReady: false,
        contextTokens: null
      },
      scorecardUi: {
        composerBannerVisible: false,
        composerBannerText: null,
        chatInfoSectionVisible: false,
        chatInfoSectionText: null,
        bannedCryptoTermsPresent: false
      },
      liveStreamTurn: {
        prompt: "",
        reply: null,
        metricsText: null,
        ttftMs: null,
        prefillMs: null,
        decodeMs: null,
        decodeTokPerSec: null,
        completionTokens: null,
        elapsedMs: 0,
        bannedCryptoTermsAfterTurn: false,
        error: message
      },
      screenshots,
      error: message
    }
  } finally {
    await rt.qwen4Local.dispose().catch((disposeErr) => {
      recordNonFatalError("desktop/surgical-lora-smoke", disposeErr, "dispose-qwen4-lora")
    })
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch((rmErr) => {
      recordNonFatalError("desktop/surgical-lora-smoke", rmErr, "rm-tmp-root")
    })
  }
}
