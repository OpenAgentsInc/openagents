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
import { cloudCapabilities } from "#capabilities/cloud"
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
  supportsAnsiColor,
  truncateAnsi
} from "../tui/psionicLoader.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"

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

  if (
    cloudCapabilities.cloudEnabled &&
    options.explicitMode &&
    options.executionMode === "cloud" &&
    hasByokEnvKey(env)
  ) {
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

const MUTED_HEX = "#8a94a6"
const DIM_HEX = "#5b6578"
const OK_HEX = "#38bdf8"

function styleText(text: string, hex: string, useColor: boolean, bold = false): string {
  return useColor ? ansiFgHex(hex, text, bold) : text
}

function formatHardwareLine(hw: PsionicHardwareSelectionReport): string {
  const platformLabel =
    hw.platform === "darwin"
      ? hw.arch === "arm64"
        ? "Apple Silicon"
        : "macOS Intel"
      : `${hw.platform}/${hw.arch} ${hw.backend.toUpperCase()}`
  const memPart =
    hw.platform === "darwin"
      ? `${hw.systemRamGB} GB`
      : hw.gpuVramTotalGB > 0
        ? `${hw.gpuVramTotalGB} GB VRAM`
        : `${hw.systemRamGB} GB RAM`
  const freeGb = hw.freeDiskBytes > 0 ? `${Math.round(hw.freeDiskBytes / 1024 ** 3)} GB free` : ""
  return [platformLabel, memPart, freeGb].filter(Boolean).join(" · ")
}

function formatPackSummary(planned: PlannedLocalModelPack): string {
  return `${planned.baseVariant.quantization} · ${formatGiB(planned.totalBytes)}`
}

function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec <= 0) return "-- MB/s"
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
  return `${Math.round(bytesPerSec / 1024)} KB/s`
}

function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "--"
  }
  const s = Math.ceil(seconds)
  const mins = Math.floor(s / 60)
  const rem = s % 60
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`
}

function formatSourceShort(
  source: string | undefined,
  connectedPeers: number | undefined
): string {
  const base =
    source === "lan"
      ? "LAN"
      : source === "swarm"
        ? "Swarm"
        : source === "swarm+hf"
          ? "Swarm+HF"
          : "HF"
  return (connectedPeers ?? 0) > 0 ? `${base} (${connectedPeers})` : base
}

function shortenItemLabel(label: string, maxLen = 28): string {
  const clean = label.replace(/^✓\s*/, "").trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

function resolveTerminalColumns(env: NodeJS.ProcessEnv): number {
  const envCols = Number.parseInt(env["COLUMNS"] ?? "", 10)
  return process.stdout.columns || (Number.isFinite(envCols) && envCols > 0 ? envCols : 80)
}

export function renderDownloadProgressLine(
  ev: LocalPackDownloadProgress,
  frameIndex: number,
  useColor: boolean,
  maxCols = 78
): string {
  const clearPrefix = useColor ? "\r\x1b[K" : "\r"
  if (ev.stage === "reuse-check" || ev.stage === "done") {
    const line = truncateAnsi(`  ${ev.itemLabel}`, maxCols)
    return `${clearPrefix}${line}\n`
  }
  const p = ev.progress
  if (!p) {
    const line = truncateAnsi(
      `  ${renderPsionicInlineAnsi(frameIndex, `${ev.itemIndex}/${ev.itemTotal} ${shortenItemLabel(ev.itemLabel)}`, "", useColor)}`,
      maxCols
    )
    return `${clearPrefix}${line}`
  }
  if (p.phase === "verifying") {
    const line = truncateAnsi(
      `  ${renderPsionicInlineAnsi(frameIndex, `${ev.itemIndex}/${ev.itemTotal} Verifying`, ` ${p.verifyPct}%`, useColor)}`,
      maxCols
    )
    return `${clearPrefix}${line}`
  }
  const pct = p.totalBytes > 0 ? (p.downloadedBytes / p.totalBytes) * 100 : 0
  const barWidth = maxCols >= 90 ? 24 : maxCols >= 74 ? 18 : 12
  const bar = renderPsionicConduitBar(pct, frameIndex, barWidth, useColor)
  const pctText = styleText(`${pct.toFixed(1)}%`, PSIONIC_BLUE_SPECTRUM.core, useColor, true)
  const srcShort = formatSourceShort(p.source, p.connectedPeers)
  const stats = `${formatGiB(p.downloadedBytes)}/${formatGiB(p.totalBytes)} · ${formatSpeed(p.bytesPerSec)} · ${formatEta(p.etaSeconds)} · ${srcShort}`
  const styledStats = styleText(stats, MUTED_HEX, useColor)
  const line = truncateAnsi(`  ${ev.itemIndex}/${ev.itemTotal} ${bar} ${pctText}  ${styledStats}`, maxCols)
  return `${clearPrefix}${line}`
}

async function runCloudSetupStep(options: {
  readonly ask: (prompt: string) => Promise<string>
  readonly writeOut: (chunk: string) => void
  readonly homeDir: string
  readonly env: NodeJS.ProcessEnv
  readonly runCloudLoginFn?:
    | ((opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) => Promise<number>)
    | undefined
}): Promise<OnboardingOutcome> {
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    const { loadValidOpenAgentsAuth } = await import("../auth/openagentsAuth.ts")
    const existingAuth = await loadValidOpenAgentsAuth({ homeDir: options.homeDir, env: options.env })
    if (existingAuth || hasByokEnvKey(options.env)) {
      saveStoredPreferences({ mode: "cloud", onboardingCompleted: true }, options.homeDir)
      options.writeOut("\n  ✓ Cloud ready\n\n")
      return { action: "cloud-ready", mode: "cloud" }
    }

    const loginFn =
      options.runCloudLoginFn ?? (await import("./authCli.ts")).runLoginCli

    options.writeOut(
      [
        "",
        "  [1] Browser login",
        "  [2] Email code",
        "  [3] API key",
        ""
      ].join("\n")
    )
    const choice = (await options.ask("  Choice [1]: ")).trim().toLowerCase()
    if (choice === "q" || choice === "quit") {
      return { action: "cancelled" }
    }

    let code = 1
    if (choice === "2") {
      const email = (await options.ask("  Email: ")).trim()
      if (!email) return { action: "cancelled" }
      code = await loginFn({ email })
    } else if (choice === "3") {
      const apiKey = (await options.ask("  API key: ")).trim()
      if (!apiKey) return { action: "cancelled" }
      code = await loginFn({ apiKey })
    } else {
      code = await loginFn({})
    }

    if (code === 0) {
      saveStoredPreferences({ mode: "cloud", onboardingCompleted: true }, options.homeDir)
      return { action: "cloud-ready", mode: "cloud" }
    }
    return { action: "cancelled" }
  }
  options.writeOut(
    "\n  Cloud login is not included in Psionic Code v0.2 (local Psionic build).\n\n"
  )
  return { action: "cancelled" }
}

async function installPlannedPack(
  planned: PlannedLocalModelPack,
  options: {
    readonly homeDir: string
    readonly env: NodeJS.ProcessEnv
    readonly writeOut: (chunk: string) => void
    readonly writeErr: (chunk: string) => void
    readonly interactive: boolean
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

  const useColor = supportsAnsiColor(options.env, options.interactive)
  const termCols = resolveTerminalColumns(options.env)

  let phase: "sidecar" | "download" = needsQwen4Binaries || needsDecisionBinary ? "sidecar" : "download"
  let sidecarStatus = "Initializing…"
  let latestEvent: LocalPackDownloadProgress | undefined

  const renderLiveStatusLines = (frameIndex: number, maxStatusCols: number): readonly string[] => {
    if (phase === "sidecar") {
      return [
        "",
        styleText("Psionic sidecar", PSIONIC_BLUE_SPECTRUM.core, useColor, true),
        styleText(sidecarStatus, MUTED_HEX, useColor),
        "",
        ""
      ]
    }
    const ev = latestEvent
    if (!ev || !ev.progress) {
      const sub = ev ? `${ev.itemIndex}/${ev.itemTotal} · ${shortenItemLabel(ev.itemLabel, 26)}` : "Connecting…"
      return [
        "",
        styleText(planned.pack.shortName, PSIONIC_BLUE_SPECTRUM.core, useColor, true),
        styleText(sub, MUTED_HEX, useColor),
        "",
        ""
      ]
    }
    const p = ev.progress
    const header = `${styleText(planned.pack.shortName, PSIONIC_BLUE_SPECTRUM.core, useColor, true)}  ${styleText(`${ev.itemIndex}/${ev.itemTotal} · ${shortenItemLabel(ev.itemLabel, Math.max(14, maxStatusCols - planned.pack.shortName.length - 10))}`, MUTED_HEX, useColor)}`
    if (p.phase === "verifying") {
      return [
        "",
        header,
        renderPsionicInlineAnsi(frameIndex, "Verifying SHA-256", ` ${p.verifyPct}%`, useColor),
        styleText(`${formatGiB(p.totalBytes)} · checksum`, MUTED_HEX, useColor),
        styleText("Ctrl+C pause", DIM_HEX, useColor)
      ]
    }
    const pct = p.totalBytes > 0 ? (p.downloadedBytes / p.totalBytes) * 100 : 0
    const barWidth = Math.max(12, Math.min(24, maxStatusCols - 10))
    const bar = renderPsionicConduitBar(pct, frameIndex, barWidth, useColor)
    const pctText = styleText(`${pct.toFixed(1)}%`, PSIONIC_BLUE_SPECTRUM.core, useColor, true)
    const srcShort = formatSourceShort(p.source, p.connectedPeers)
    const stats = `${formatGiB(p.downloadedBytes)}/${formatGiB(p.totalBytes)} · ${formatSpeed(p.bytesPerSec)} · ${formatEta(p.etaSeconds)} · ${srcShort}`
    return [
      "",
      header,
      `${bar}  ${pctText}`,
      styleText(stats, MUTED_HEX, useColor),
      styleText("Ctrl+C pause", DIM_HEX, useColor)
    ]
  }

  const loader = options.interactive
    ? new PsionicTerminalLoader({
        writeOut: options.writeOut,
        color: useColor,
        interactive: true,
        env: options.env,
        columns: termCols,
        statusRenderer: renderLiveStatusLines
      })
    : undefined

  const controller = new AbortController()
  const onSigInt = (): void => {
    controller.abort()
  }
  process.once("SIGINT", onSigInt)

  let progressFrame = 0
  let binaryWarn: string | undefined
  try {
    if (loader) {
      loader.start()
    } else {
      options.writeOut(`  ${planned.pack.shortName} (${formatPackSummary(planned)})\n`)
    }

    if (needsQwen4Binaries || needsDecisionBinary) {
      const binRes = await options.ensureBinariesFn({
        homeDir: options.homeDir,
        env: options.env,
        onProgress: (msg) => {
          sidecarStatus = msg.replace(/^Downloading Psionic\s+/i, "Downloading ")
          loader?.refresh()
        }
      })
      if (!binRes.installed) {
        binaryWarn = `  Note: sidecar missing (${binRes.reason ?? "install platform package"}).\n`
      }
    }

    phase = "download"
    loader?.refresh()

    await options.downloadPackFn(planned, {
      homeDir: options.homeDir,
      env: options.env,
      signal: controller.signal,
      onProgress: (ev) => {
        latestEvent = ev
        progressFrame += 1
        if (loader) {
          loader.refresh()
        } else {
          options.writeOut(renderDownloadProgressLine(ev, progressFrame, false, Math.max(60, termCols - 1)))
        }
      }
    })

    const readyMeta =
      planned.pack.engineBinary === "psionic-decision-serve"
        ? `${formatGiB(planned.totalBytes)} · :8094`
        : `${formatGiB(planned.totalBytes)} · $0`
    const readyLine = `  ${styleText("✓", OK_HEX, useColor, true)} ${styleText(planned.pack.shortName, PSIONIC_BLUE_SPECTRUM.core, useColor, true)} ${styleText(`ready (${readyMeta})`, MUTED_HEX, useColor)}`

    if (loader) {
      loader.stop(readyLine, { clear: true })
    } else {
      options.writeOut(`${readyLine}\n`)
    }
    if (binaryWarn) {
      options.writeErr(binaryWarn)
    }

    if (planned.pack.engineBinary !== "psionic-decision-serve") {
      const modelId = planned.pack.id === "pq4a" ? "local/pq4a" : "local/psionic-inkling-2-mini"
      saveStoredPreferences(
        {
          mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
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
    if (loader) {
      loader.stop(undefined, { clear: true })
    } else {
      options.writeOut("\n")
    }
    if (controller.signal.aborted || msg.toLowerCase().includes("abort")) {
      options.writeOut("  Paused — run `psionic-code` to resume.\n")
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
  const runCloudLoginFn = options.runCloudLoginFn
  const downloadPackFn = options.downloadPackFn ?? downloadLocalModelPack
  const ensureBinariesFn = options.ensureBinariesFn ?? ensurePsionicReleaseBinaries
  const interactive = options.writeOut === undefined && Boolean(process.stdout.isTTY)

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
    const useColor = supportsAnsiColor(env, interactive)
    const termCols = resolveTerminalColumns(env)

    const hw: PsionicHardwareSelectionReport = options.probeHardwareFn
      ? await options.probeHardwareFn()
      : await probeHardware({ homeDir, env })

    const banner = renderPsionicPylonAnsi(4, {
      color: useColor,
      maxColumns: Math.max(40, termCols - 1),
      statusLines: [
        "",
        styleText(`${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`, PSIONIC_BLUE_SPECTRUM.core, useColor, true),
        styleText(formatHardwareLine(hw), PSIONIC_BLUE_SPECTRUM.cyan, useColor),
        "",
        ""
      ]
    })
    writeOut(`\n${banner}\n\n`)

    if (options.requestedMode === "cloud") {
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }

    const rec: FirstRunLocalRecommendation = planFirstRunLocalPack(hw)

    if (rec.tier === "pq4a-ready") {
      const totalBytes = rec.primary.totalBytes + (rec.decisionPack?.totalBytes ?? 0)
      const label1 = rec.decisionPack ? "PQ4A + Decision 8B" : "PQ4A"
      writeOut(
        `  [1] ${label1}  ${styleText(`(${formatGiB(totalBytes)} · local · $0)`, MUTED_HEX, useColor)}\n`
      )
      const hasOption2 = rec.alternatives.length > 0 || rec.decisionPack !== undefined
      if (hasOption2) {
        writeOut("  [2] Other local models\n")
      }
      let raw: string
      if (cloudCapabilities.cloudEnabled) {
        const skipNum = hasOption2 ? "3" : "2"
        writeOut(`  [${skipNum}] OpenAgents Cloud\n\n`)

        raw = (await ask("  Choice [1]: ")).trim().toLowerCase()

        if (raw === "q" || raw === "quit") return { action: "cancelled" }
        if (raw === "s" || raw === "skip" || raw === "cloud" || raw === skipNum) {
          return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
        }
      } else {
        writeOut("\n")
        raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
      }

      let chosen: PlannedLocalModelPack = rec.primary
      let includeDecision = rec.decisionPack !== undefined
      if (raw === "2" && hasOption2) {
        includeDecision = false
        writeOut("\n")
        const allOptions = [rec.primary, ...rec.alternatives]
        for (let i = 0; i < allOptions.length; i += 1) {
          const opt = allOptions[i]!
          writeOut(
            `  [${i + 1}] ${opt.pack.shortName} ${opt.baseVariant.quantization}  ${styleText(`(${formatGiB(opt.totalBytes)})`, MUTED_HEX, useColor)}\n`
          )
        }
        const pickRaw = (await ask("\n  Model [1]: ")).trim()
        const idx = Number.parseInt(pickRaw || "1", 10) - 1
        if (idx >= 0 && idx < allOptions.length) {
          chosen = allOptions[idx]!
        }
      }

      writeOut("\n")
      const ok = await installPlannedPack(chosen, {
        homeDir,
        env,
        writeOut,
        writeErr,
        interactive,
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
          interactive,
          downloadPackFn,
          ensureBinariesFn
        })
        if (!decisionOk) {
          writeOut("  PQ4A ready. Run `psionic-code models install decision-8b` later.\n")
        }
      }
      writeOut("\n")

      return {
        action: "local-ready",
        mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
        model: chosen.pack.id === "pq4a" ? "local/pq4a" : "local/psionic-inkling-2-mini"
      }
    }

    if (rec.tier === "compact-only") {
      writeOut(
        `  [1] ${rec.primary.pack.shortName}  ${styleText(`(${formatGiB(rec.primary.totalBytes)} · local · $0)`, MUTED_HEX, useColor)}\n`
      )
      if (cloudCapabilities.cloudEnabled) {
        writeOut("  [2] OpenAgents Cloud\n\n")
        const raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
        if (raw === "2" || raw === "s" || raw === "skip" || raw === "cloud") {
          return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
        }
      } else {
        writeOut("\n")
        const raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
      }
      writeOut("\n")
      const ok = await installPlannedPack(rec.primary, {
        homeDir,
        env,
        writeOut,
        writeErr,
        interactive,
        downloadPackFn,
        ensureBinariesFn
      })
      if (!ok) return { action: "cancelled" }
      writeOut("\n")
      return {
        action: "local-ready",
        mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
        model: "local/psionic-inkling-2-mini"
      }
    }

    // Hardware/disk insufficient tier
    writeOut(`  ${rec.reason}\n`)
    if (cloudCapabilities.cloudEnabled) {
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }
    writeOut(
      "  Free disk space or start a local Psionic server on http://127.0.0.1:8093/v1, then re-run `psionic-code setup`.\n"
    )
    return { action: "cancelled" }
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
          (cloudCapabilities.cloudEnabled
            ? `Use OpenAgents Cloud instead: psionic-code login\n`
            : `Free memory/disk or connect a local Psionic server via --base-url http://127.0.0.1:8093/v1.\n`)
      )
      return 1
    }
    const planned = buildPlannedPack(pack, base)
    const ok = await installPlannedPack(planned, {
      homeDir,
      env,
      writeOut,
      writeErr,
      interactive: options.writeOut === undefined && Boolean(process.stdout.isTTY),
      downloadPackFn: downloadLocalModelPack,
      ensureBinariesFn: ensurePsionicReleaseBinaries
    })
    return ok ? 0 : 1
  }

  writeErr(`Unknown models subcommand '${action}'. Usage: psionic-code models [list|install <pq4a|inkling-2-mini>]\n`)
  return 2
}
