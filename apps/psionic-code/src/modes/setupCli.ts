/**
 * Layer 8 — First-run onboarding wizard & `psionic-code setup` / `psionic-code models` CLI.
 *
 * Prompts new users to download and verify PQ4A locally first ($0.00, PirateFace + NostrFace
 * BEP 52 swarm + Hugging Face Range resume) before starting chat, with a single-key escape
 * hatch (`s` / Cloud) to skip local download and log in to OpenAgents Cloud instead.
 */
import os from "node:os"
import path from "node:path"
import readline from "node:readline/promises"
import {
  ensurePsionicReleaseBinaries,
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import { type PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import { probeHardware } from "@openagentsinc/agent/sidecars/hardware.ts"
import {
  LOCAL_MODEL_PACKS,
  PQ4A_MODEL_PACK,
  buildPlannedPack,
  formatGiB,
  getLocalModelPack,
  planFirstRunLocalPack,
  type FirstRunLocalRecommendation,
  type PlannedLocalModelPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { resolveSharedQwen4Paths } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import { loadValidOpenAgentsAuth } from "../auth/openagentsAuth.ts"
import {
  discoverInstalledLocalDecisionServer,
  discoverInstalledLocalPsionicModels,
  downloadLocalModelPack,
  type LocalPackDownloadProgress
} from "../chat/localPsionic.ts"
import {
  readStoredPreferences,
  saveStoredPreferences,
  type PreferenceExecutionMode
} from "../chat/preferences.ts"
import type { ExecutionMode } from "../chat/provider.ts"
import {
  PSIONIC_BLUE_SPECTRUM,
  PsionicTerminalLoader,
  ansiFgHex,
  renderPsionicConduitBar,
  renderPsionicInlineAnsi,
  renderPsionicPylonAnsi,
  supportsAnsiColor
} from "../tui/psionicLoader.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import { runLoginCli } from "./authCli.ts"

export interface FirstRunCheckOptions {
  readonly explicitMode?: boolean | undefined
  readonly executionMode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly isTty?: boolean | undefined
}

function hasByokEnvKey(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env["OPENAGENTS_TOKEN"]?.trim() ||
      env["OPENAGENTS_API_KEY"]?.trim() ||
      env["ANTHROPIC_API_KEY"]?.trim() ||
      env["OPENAI_API_KEY"]?.trim() ||
      env["OPENROUTER_API_KEY"]?.trim() ||
      env["FIREWORKS_API_KEY"]?.trim()
  )
}

/**
 * Pure fast-path predicate deciding whether to present the interactive first-run
 * local-PQ4A-first onboarding screen before launching chat.
 */
export function needsFirstRunOnboarding(options: FirstRunCheckOptions = {}): boolean {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const isTty = options.isTty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)

  if (!isTty) return false
  if (env["OPENAGENTS_SKIP_ONBOARDING"] === "1" || env["CI"] === "true" || env["CI"] === "1") {
    return false
  }
  if (
    options.baseUrl ||
    env["PSIONIC_BASE_URL"]?.trim() ||
    env["OA_PSIONIC_QWEN4_URL"]?.trim() ||
    env["OA_PSIONIC_ERGO_LOCAL_URL"]?.trim() ||
    env["OA_PSIONIC_ERGO_URL"]?.trim()
  ) {
    return false
  }

  // Already have a local Psionic model installed on disk -> skip onboarding immediately.
  if (discoverInstalledLocalPsionicModels(homeDir, env).length > 0) {
    return false
  }

  const prefs = readStoredPreferences(homeDir)
  if (prefs?.onboardingCompleted === true) {
    return false
  }

  if (options.explicitMode && options.executionMode === "cloud" && hasByokEnvKey(env)) {
    return false
  }

  return true
}

export interface OnboardingOutcome {
  readonly action: "local-ready" | "cloud-ready" | "cancelled"
  readonly mode?: PreferenceExecutionMode | undefined
  readonly model?: string | undefined
}

export interface RunFirstRunOnboardingOptions {
  readonly force?: boolean | undefined
  readonly requestedMode?: ExecutionMode | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly probeHardwareFn?: (() => Promise<PsionicHardwareSelectionReport>) | undefined
  readonly askFn?: ((prompt: string) => Promise<string>) | undefined
  readonly writeOut?: ((chunk: string) => void) | undefined
  readonly writeErr?: ((chunk: string) => void) | undefined
  readonly runCloudLoginFn?: ((opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) => Promise<number>) | undefined
  readonly downloadPackFn?: typeof downloadLocalModelPack | undefined
  readonly ensureBinariesFn?: typeof ensurePsionicReleaseBinaries | undefined
}

function formatHardwareLine(hw: PsionicHardwareSelectionReport): string {
  const platformLabel =
    hw.platform === "darwin"
      ? hw.arch === "arm64"
        ? "Apple Silicon (Metal)"
        : "macOS Intel"
      : `${hw.platform}/${hw.arch} (${hw.backend.toUpperCase()})`
  const memPart =
    hw.platform === "darwin"
      ? `${hw.systemRamGB} GB unified memory`
      : hw.gpuVramTotalGB > 0
        ? `${hw.gpuVramTotalGB} GB VRAM · ${hw.systemRamGB} GB RAM`
        : `${hw.systemRamGB} GB RAM`
  const diskPart = hw.freeDiskBytes > 0 ? ` · ${formatGiB(hw.freeDiskBytes)} free disk` : ""
  return `${platformLabel} · ${memPart}${diskPart}`
}

function formatPackSummary(planned: PlannedLocalModelPack): string {
  const compNames = planned.companions
    .filter((c) => !c.fileName.endsWith(".json"))
    .map((c) => `${c.name.replace(/^Qwen4 /, "")} (${formatGiB(c.expectedBytes)})`)
  const compSuffix = compNames.length > 0 ? ` + ${compNames.join(" + ")}` : ""
  return `${planned.baseVariant.quantization} (${formatGiB(planned.baseVariant.expectedBytes)})${compSuffix}`
}

function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec <= 0) return "-- MB/s"
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
  return `${Math.round(bytesPerSec / 1024)} KB/s`
}

function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "ETA --"
  }
  const s = Math.ceil(seconds)
  const mins = Math.floor(s / 60)
  const rem = s % 60
  return mins > 0 ? `ETA ${mins}m ${rem}s` : `ETA ${rem}s`
}

function renderDownloadProgressLine(
  ev: LocalPackDownloadProgress,
  frameIndex: number,
  useColor: boolean
): string {
  if (ev.stage === "reuse-check" || ev.stage === "done") {
    return `  ${ev.itemLabel}\n`
  }
  const p = ev.progress
  if (!p) {
    return `  ${renderPsionicInlineAnsi(frameIndex, `[${ev.itemIndex}/${ev.itemTotal}] ${ev.itemLabel}…`, "", useColor)}\n`
  }
  if (p.phase === "verifying") {
    return `\r  ${renderPsionicInlineAnsi(frameIndex, `[${ev.itemIndex}/${ev.itemTotal}] Verifying SHA-256 ${ev.itemLabel}`, ` ${p.verifyPct}%`, useColor)}   `
  }
  const pct = p.totalBytes > 0 ? (p.downloadedBytes / p.totalBytes) * 100 : 0
  const bar = renderPsionicConduitBar(pct, frameIndex, 26, useColor)
  const srcLabel =
    p.source === "lan"
      ? "LAN"
      : p.source === "swarm"
        ? "PirateFace+NostrFace Swarm"
        : p.source === "swarm+hf"
          ? "Swarm + HF"
          : "Hugging Face"
  const peerInfo =
    (p.connectedPeers ?? 0) > 0 || (p.seeders ?? 0) > 0
      ? ` · ${p.connectedPeers ?? 0} peers (${p.seeders ?? 0} seeders)`
      : ""
  const pctText = useColor
    ? ansiFgHex(PSIONIC_BLUE_SPECTRUM.core, `${pct.toFixed(1)}%`, true)
    : `${pct.toFixed(1)}%`
  return `\r  [${ev.itemIndex}/${ev.itemTotal}] ${bar} ${pctText}  ${formatGiB(p.downloadedBytes)}/${formatGiB(p.totalBytes)}  ${formatSpeed(p.bytesPerSec)}  ${formatEta(p.etaSeconds)}  [${srcLabel}${peerInfo}]   `
}

async function runCloudSetupStep(options: {
  readonly ask: (prompt: string) => Promise<string>
  readonly writeOut: (chunk: string) => void
  readonly homeDir: string
  readonly env: NodeJS.ProcessEnv
  readonly runCloudLoginFn: (opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) => Promise<number>
}): Promise<OnboardingOutcome> {
  const existingAuth = await loadValidOpenAgentsAuth({ homeDir: options.homeDir, env: options.env })
  if (existingAuth || hasByokEnvKey(options.env)) {
    saveStoredPreferences({ mode: "cloud", onboardingCompleted: true }, options.homeDir)
    options.writeOut("\n  ✓ Cloud mode ready.\n\n")
    return { action: "cloud-ready", mode: "cloud" }
  }

  options.writeOut(
    [
      "",
      "  OpenAgents Cloud setup (skip local download):",
      "    [1] Open browser to log in (WorkOS OAuth)",
      "    [2] Log in with 6-digit email code",
      "    [3] Paste OpenAgents API key (oa_live_…)",
      "    [q] Cancel",
      ""
    ].join("\n")
  )
  const choice = (await options.ask("  Select [1-3, default 1]: ")).trim().toLowerCase()
  if (choice === "q" || choice === "quit") {
    return { action: "cancelled" }
  }

  let code = 1
  if (choice === "2") {
    const email = (await options.ask("  Email address: ")).trim()
    if (!email) return { action: "cancelled" }
    code = await options.runCloudLoginFn({ email })
  } else if (choice === "3") {
    const apiKey = (await options.ask("  OpenAgents API key: ")).trim()
    if (!apiKey) return { action: "cancelled" }
    code = await options.runCloudLoginFn({ apiKey })
  } else {
    code = await options.runCloudLoginFn({})
  }

  if (code === 0) {
    saveStoredPreferences({ mode: "cloud", onboardingCompleted: true }, options.homeDir)
    return { action: "cloud-ready", mode: "cloud" }
  }
  return { action: "cancelled" }
}

async function installPlannedPack(
  planned: PlannedLocalModelPack,
  options: {
    readonly homeDir: string
    readonly env: NodeJS.ProcessEnv
    readonly writeOut: (chunk: string) => void
    readonly writeErr: (chunk: string) => void
    readonly downloadPackFn: typeof downloadLocalModelPack
    readonly ensureBinariesFn: typeof ensurePsionicReleaseBinaries
  }
): Promise<boolean> {
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env: options.env })
  const paths = resolveSharedQwen4Paths({
    homeDir: options.homeDir,
    env: options.env,
    bundledBinDirs
  })

  const userBinDir = path.join(options.homeDir, ".openagents", "bin")
  const needsQwen4Binaries =
    planned.pack.engineBinary === "psionic-qwen4-serve" && (!paths.binaryPath || !paths.kernelsPath)
  const needsDecisionBinary =
    planned.pack.engineBinary === "psionic-decision-serve" &&
    resolveExecutableInDirs("psionic-decision-serve", [...bundledBinDirs, userBinDir]) === null

  if (needsQwen4Binaries || needsDecisionBinary) {
    const loader = new PsionicTerminalLoader({
      writeOut: options.writeOut,
      color: supportsAnsiColor(options.env),
      statusLines: ["", "Initializing Psionic sidecar…", "Verifying SHA-256 release archive", "", ""]
    })
    loader.start()
    try {
      const binRes = await options.ensureBinariesFn({
        homeDir: options.homeDir,
        env: options.env,
        onProgress: (msg) => loader.setStatusLines(["", msg, "", "", ""])
      })
      loader.stop()
      if (!binRes.installed) {
        options.writeErr(
          `  Note: Psionic native binary not yet present (${binRes.reason ?? "install platform package"}).\n`
        )
      }
    } catch (err) {
      loader.stop()
      throw err
    }
  }

  const useColor = supportsAnsiColor(options.env)
  const headerBlock = renderPsionicPylonAnsi(3, {
    color: useColor,
    statusLines: [
      "",
      useColor
        ? ansiFgHex(PSIONIC_BLUE_SPECTRUM.core, `Warping in ${planned.pack.displayName}…`, true)
        : `Warping in ${planned.pack.displayName}…`,
      useColor
        ? ansiFgHex(PSIONIC_BLUE_SPECTRUM.plasma, formatPackSummary(planned))
        : formatPackSummary(planned),
      "PirateFace + NostrFace BEP 52 swarm · Hugging Face resume",
      "Ctrl+C anytime to pause (verified .part progress preserved)"
    ]
  })
  options.writeOut(`\n${headerBlock}\n\n`)

  const controller = new AbortController()
  const onSigInt = (): void => {
    controller.abort()
  }
  process.once("SIGINT", onSigInt)

  let progressFrame = 0
  try {
    await options.downloadPackFn(planned, {
      homeDir: options.homeDir,
      env: options.env,
      signal: controller.signal,
      onProgress: (ev) => {
        progressFrame += 1
        options.writeOut(renderDownloadProgressLine(ev, progressFrame, useColor))
      }
    })
    options.writeOut(`\n\n  ✓ ${planned.pack.displayName} verified and ready ($0.00).\n`)
    if (planned.pack.engineBinary === "psionic-decision-serve") {
      options.writeOut(
        "    Psionic Code will auto-start psionic-decision-serve on 127.0.0.1:8094 (/v1/systemone).\n\n"
      )
    } else {
      options.writeOut(
        "    Verified weights contribute to the PirateFace + NostrFace mesh while active.\n\n"
      )
      const modelId = planned.pack.id === "pq4a" ? "local/pq4a" : "local/psionic-inkling-2-mini"
      saveStoredPreferences(
        {
          mode: "auto",
          model: modelId,
          onboardingCompleted: true,
          swarmSeeding: true
        },
        options.homeDir
      )
    }
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    options.writeOut("\n")
    if (controller.signal.aborted || msg.toLowerCase().includes("abort")) {
      options.writeOut("  Paused download. Re-run `psionic-code` or `psionic-code setup` to resume.\n")
      return false
    }
    options.writeErr(`  Download error: ${msg}\n`)
    return false
  } finally {
    process.removeListener("SIGINT", onSigInt)
  }
}

/**
 * Interactive local-PQ4A-first onboarding flow executed before chat starts on a fresh install
 * (or on demand via `psionic-code setup`).
 */
export async function runFirstRunOnboarding(
  options: RunFirstRunOnboardingOptions = {}
): Promise<OnboardingOutcome> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const writeOut = options.writeOut ?? ((chunk: string) => process.stdout.write(chunk))
  const writeErr = options.writeErr ?? ((chunk: string) => process.stderr.write(chunk))
  const runCloudLoginFn = options.runCloudLoginFn ?? runLoginCli
  const downloadPackFn = options.downloadPackFn ?? downloadLocalModelPack
  const ensureBinariesFn = options.ensureBinariesFn ?? ensurePsionicReleaseBinaries

  let rl: readline.Interface | undefined
  const ask =
    options.askFn ??
    (async (prompt: string): Promise<string> => {
      if (!rl) {
        rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      }
      return rl.question(prompt)
    })

  try {
    const useColor = supportsAnsiColor(env)
    const banner = renderPsionicPylonAnsi(4, {
      color: useColor,
      statusLines: [
        "",
        useColor
          ? ansiFgHex(PSIONIC_BLUE_SPECTRUM.core, `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`, true)
          : `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`,
        useColor
          ? ansiFgHex(PSIONIC_BLUE_SPECTRUM.cyan, "Psionic Local + Cloud Coding Agent")
          : "Psionic Local + Cloud Coding Agent",
        "",
        ""
      ]
    })
    writeOut(`\n${banner}\n`)

    if (options.requestedMode === "cloud") {
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }

    const hw: PsionicHardwareSelectionReport = options.probeHardwareFn
      ? await options.probeHardwareFn()
      : await probeHardware({ homeDir, env })

    writeOut(`\n     Detected: ${formatHardwareLine(hw)}\n\n`)
    const rec: FirstRunLocalRecommendation = planFirstRunLocalPack(hw)

    if (rec.tier === "pq4a-ready") {
      writeOut("  Set up your default model:\n\n")
      if (rec.decisionPack) {
        writeOut(`    [1] Download PQ4A + Nemotron 3.5 Decision 8B locally (Recommended · $0.00)\n`)
        writeOut(`        ${formatPackSummary(rec.primary)}\n`)
        writeOut(
          `        + Decision 8B ${rec.decisionPack.baseVariant.quantization} (${formatGiB(rec.decisionPack.totalBytes)}) — local SystemOne tool-safety & audit gate\n`
        )
        writeOut("        PirateFace + NostrFace P2P swarm with Hugging Face resume\n\n")
      } else {
        writeOut(`    [1] Download PQ4A locally (Recommended · $0.00)\n`)
        writeOut(`        ${formatPackSummary(rec.primary)}\n`)
        writeOut("        PirateFace + NostrFace P2P swarm with Hugging Face resume\n\n")
      }
      const hasOption2 = rec.alternatives.length > 0 || rec.decisionPack !== undefined
      if (hasOption2) {
        writeOut("    [2] Choose another local model\n")
        const altParts: Array<string> = []
        if (rec.decisionPack) {
          altParts.push(`PQ4A only (${formatGiB(rec.primary.totalBytes)})`)
        }
        for (const a of rec.alternatives) {
          altParts.push(`${a.pack.shortName} ${a.baseVariant.quantization} (${formatGiB(a.totalBytes)})`)
        }
        writeOut(`        ${altParts.join(" · ")}\n\n`)
      }
      const skipNum = hasOption2 ? "3" : "2"
      writeOut(`    [${skipNum}] Skip local download — use OpenAgents Cloud\n`)
      writeOut("        Hosted PQ4A, Gemini 4 Neon, and Gemini 4 Carbon\n\n")

      const raw = (await ask(`  Select [1-${skipNum}, s=skip to cloud, q=quit, default 1]: `))
        .trim()
        .toLowerCase()

      if (raw === "q" || raw === "quit") return { action: "cancelled" }
      if (raw === "s" || raw === "skip" || raw === "cloud" || raw === skipNum) {
        return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
      }

      let chosen: PlannedLocalModelPack = rec.primary
      let includeDecision = rec.decisionPack !== undefined
      if (raw === "2" && hasOption2) {
        includeDecision = false
        writeOut("\n  Available local models for this machine:\n")
        const allOptions = [rec.primary, ...rec.alternatives]
        for (let i = 0; i < allOptions.length; i += 1) {
          const opt = allOptions[i]!
          writeOut(`    [${i + 1}] ${opt.pack.displayName} — ${formatPackSummary(opt)}\n`)
        }
        const pickRaw = (await ask(`\n  Choose model [1-${allOptions.length}, default 1]: `)).trim()
        const idx = Number.parseInt(pickRaw || "1", 10) - 1
        if (idx >= 0 && idx < allOptions.length) {
          chosen = allOptions[idx]!
        }
      }

      const ok = await installPlannedPack(chosen, {
        homeDir,
        env,
        writeOut,
        writeErr,
        downloadPackFn,
        ensureBinariesFn
      })
      if (!ok) return { action: "cancelled" }

      if (includeDecision && rec.decisionPack) {
        const decisionOk = await installPlannedPack(rec.decisionPack, {
          homeDir,
          env,
          writeOut,
          writeErr,
          downloadPackFn,
          ensureBinariesFn
        })
        if (!decisionOk) {
          writeOut(
            "  Continuing with PQ4A ready — run `psionic-code models install decision-8b` anytime to finish Decision 8B.\n\n"
          )
        }
      }

      return {
        action: "local-ready",
        mode: "auto",
        model: chosen.pack.id === "pq4a" ? "local/pq4a" : "local/psionic-inkling-2-mini"
      }
    }

    if (rec.tier === "compact-only") {
      writeOut(`  Note: ${rec.reasonPq4aSkipped}\n\n`)
      writeOut("  Set up your default model:\n\n")
      writeOut(`    [1] Download ${rec.primary.pack.displayName} locally ($0.00)\n`)
      writeOut(`        ${formatPackSummary(rec.primary)}\n\n`)
      writeOut("    [2] Skip local download — use OpenAgents Cloud (PQ4A, Neon, Carbon)\n\n")
      const raw = (await ask("  Select [1-2, s=skip to cloud, q=quit, default 1]: "))
        .trim()
        .toLowerCase()
      if (raw === "q" || raw === "quit") return { action: "cancelled" }
      if (raw === "2" || raw === "s" || raw === "skip" || raw === "cloud") {
        return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
      }
      const ok = await installPlannedPack(rec.primary, {
        homeDir,
        env,
        writeOut,
        writeErr,
        downloadPackFn,
        ensureBinariesFn
      })
      if (!ok) return { action: "cancelled" }
      return { action: "local-ready", mode: "auto", model: "local/psionic-inkling-2-mini" }
    }

    // Cloud-only hardware/disk tier
    writeOut(`  Local PQ4A unavailable on this host: ${rec.reason}\n`)
    return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
  } finally {
    rl?.close()
  }
}

/**
 * `psionic-code models [list|install <pack>]` standalone CLI handler.
 */
export async function runModelsCli(options: {
  readonly subcommand?: string | undefined
  readonly packId?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly writeOut?: ((chunk: string) => void) | undefined
  readonly writeErr?: ((chunk: string) => void) | undefined
} = {}): Promise<number> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const writeOut = options.writeOut ?? ((chunk: string) => process.stdout.write(chunk))
  const writeErr = options.writeErr ?? ((chunk: string) => process.stderr.write(chunk))
  const action = (options.subcommand ?? "list").trim().toLowerCase()

  if (action === "list") {
    const installed = discoverInstalledLocalPsionicModels(homeDir, env)
    const installedDecision = discoverInstalledLocalDecisionServer(homeDir, env)
    const hw = await probeHardware({ homeDir, env })
    writeOut(`${PSIONIC_CODE_NAME} Local Models (${formatHardwareLine(hw)})\n\n`)
    writeOut("Installed:\n")
    if (installed.length === 0 && !installedDecision) {
      writeOut("  (none) — run `psionic-code setup` or `psionic-code models install pq4a`\n")
    } else {
      for (const m of installed) {
        const extras = [
          m.loraInstalled ? "PQ4A LoRA" : undefined,
          m.dflashDir ? "DFlash2" : m.mtpPath ? "MTP" : undefined,
          m.mmprojPath ? "Vision" : undefined
        ]
          .filter(Boolean)
          .join(", ")
        writeOut(`  • ${m.id} — ${m.label}${extras ? ` [${extras}]` : ""}\n`)
      }
      if (installedDecision) {
        writeOut(
          `  • ${installedDecision.id} — ${installedDecision.label} [SystemOne :${installedDecision.port}]\n`
        )
      }
    }
    writeOut("\nAvailable Packs (PirateFace + NostrFace BEP 52 swarm):\n")
    for (const pack of LOCAL_MODEL_PACKS) {
      const base = pack.selectBaseVariant(hw)
      const planned = base ? buildPlannedPack(pack, base) : null
      const fit = planned ? formatPackSummary(planned) : "requires more RAM/VRAM/disk"
      writeOut(`  • ${pack.id} — ${pack.displayName} (${fit})\n`)
    }
    return 0
  }

  if (action === "install" || action === "download") {
    const targetId = options.packId ?? PQ4A_MODEL_PACK.id
    const pack = getLocalModelPack(targetId)
    if (!pack) {
      writeErr(
        `Unknown local model pack '${targetId}'. Available: ${LOCAL_MODEL_PACKS.map((p) => p.id).join(", ")}.\n`
      )
      return 2
    }
    const hw = await probeHardware({ homeDir, env })
    const base = pack.selectBaseVariant(hw)
    if (!base) {
      writeErr(
        `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${pack.id}'.\n` +
          `Use OpenAgents Cloud instead: psionic-code login\n`
      )
      return 1
    }
    const planned = buildPlannedPack(pack, base)
    const ok = await installPlannedPack(planned, {
      homeDir,
      env,
      writeOut,
      writeErr,
      downloadPackFn: downloadLocalModelPack,
      ensureBinariesFn: ensurePsionicReleaseBinaries
    })
    return ok ? 0 : 1
  }

  writeErr(`Unknown models subcommand '${action}'. Usage: psionic-code models [list|install <pq4a|inkling-2-mini>]\n`)
  return 2
}
