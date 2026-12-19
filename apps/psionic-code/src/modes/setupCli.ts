/**
 * Layer 8 — First-run onboarding wizard & `psionic-code setup` / `psionic-code models` CLI.
 *
 * Interactive OpenTUI arrow-key onboarding wizard (Theme live preview -> Terminal
 * compatibility check -> Local Psionic model selection) with a concise non-TTY /
 * readline fallback path. Downloads and verifies PQ4A & companion packs locally
 * ($0.00, PirateFace + NostrFace BEP 52 swarm + Hugging Face Range resume + GitHub
 * Releases sidecars). Zero Cloud login / BYOK steps in local-psionic v0.2 builds.
 */
import os from "node:os"
import path from "node:path"
import readline from "node:readline/promises"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  createCliRenderer,
  fg,
  t,
  type CliRenderer,
  type KeyEvent
} from "@opentui/core"
import {
  ensurePsionicReleaseBinaries,
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import { type PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import { probeHardware } from "@openagentsinc/agent/sidecars/hardware.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  MUSE_GLIMMER_1_5_MODEL_PACK,
  PQ4A_MODEL_PACK,
  buildPlannedPack,
  formatGiB,
  type FirstRunLocalRecommendation,
  type PlannedLocalModelPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { resolveSharedQwen4Paths } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  isExperimentalMistral5NanoEnabled,
  isExperimentalMuseGlimmerEnabled
} from "../features.ts"
import {
  applyTerminalFullBleedBackground,
  restoreTerminalDefaultBackgroundSync
} from "../runtime/shutdown.ts"
import {
  discoverInstalledLocalPsionicModels,
  downloadLocalModelPack,
  type LocalPackDownloadProgress
} from "../chat/localPsionic.ts"
import {
  deleteManagedLocalModel,
  inspectLocalModelsCatalog,
  startBackgroundPq4aLoraUpgrade,
  unloadManagedLocalModel,
  type ManagedModelId
} from "../chat/modelManager.ts"
import {
  readStoredPreferences,
  saveStoredPreferences,
  type PreferenceExecutionMode,
  type PreferenceThemeName
} from "../chat/preferences.ts"
import type { ExecutionMode } from "../chat/provider.ts"
import { PSIONIC_GLYPHS } from "../tui/layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../tui/modalPrimitives.ts"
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
import {
  maybeGetTmuxMouseHint,
  probeTerminalCapabilities,
  resolveKeyboardProtocolConfig,
  resolveTuiScreenMode,
  shouldEnableMouseCapture,
  type KeyboardProtocolConfig,
  type ProbeTerminalCapabilitiesOptions,
  type ResolvedTuiScreenMode,
  type TerminalCapabilityProbeResult
} from "../tui/terminalProtocol.ts"
import {
  detectTerminalColorDepth,
  resolveThemePreset,
  type ResolvedThemePreset,
  type TerminalColorDepth,
  type ThemePreferenceName
} from "../tui/theme.ts"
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
  readonly theme?: PreferenceThemeName | undefined
}

export type OnboardingWizardStep = "theme" | "terminal" | "model"

export interface OnboardingThemePresetOption {
  readonly id: ThemePreferenceName
  readonly label: string
  readonly description: string
}

export const ONBOARDING_THEME_OPTIONS: ReadonlyArray<OnboardingThemePresetOption> = [
  { id: "dark", label: "Psionic Dark", description: "Pure #000000 ground with Psionic Blue accents" },
  { id: "light", label: "Light", description: "Paper #fafafa ground for bright environments" },
  {
    id: "dark-daltonized",
    label: "Dark Daltonized",
    description: "Colorblind-safe Okabe-Ito dark palette"
  },
  {
    id: "light-daltonized",
    label: "Light Daltonized",
    description: "Colorblind-safe Okabe-Ito light palette"
  },
  { id: "dark-ansi", label: "Dark ANSI-16", description: "Standard 16-color dark palette" },
  { id: "light-ansi", label: "Light ANSI-16", description: "Standard 16-color light palette" },
  { id: "auto", label: "Auto (Follow Terminal)", description: "Detects terminal dark/light mode automatically" },
  { id: "none", label: "Monochrome", description: "Minimal neutral grays with zero color accents" }
]

export interface TerminalCompatibilityCheckItem {
  readonly id: string
  readonly label: string
  readonly status: "pass" | "warn" | "info"
  readonly value: string
  readonly hint?: string | undefined
}

export interface TerminalCompatibilityReport {
  readonly terminalLabel: string
  readonly columns: number
  readonly colorDepth: TerminalColorDepth
  readonly inTmux: boolean
  readonly screenMode: ResolvedTuiScreenMode
  readonly keyboardProtocol: KeyboardProtocolConfig
  readonly probe: TerminalCapabilityProbeResult
  readonly tmuxMouseHint?: string | undefined
  readonly checks: ReadonlyArray<TerminalCompatibilityCheckItem>
  readonly hasWarnings: boolean
}

export interface CollectTerminalCompatibilityOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly columns?: number | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly probeTerminalCapabilitiesFn?:
    | ((opts?: ProbeTerminalCapabilitiesOptions) => Promise<TerminalCapabilityProbeResult>)
    | undefined
  readonly probeTmuxControlMode?: boolean | (() => boolean) | undefined
  readonly probeTmuxMouseFn?: (() => boolean | undefined) | undefined
}

export type OnboardingWizardModelChoice =
  | {
      readonly kind: "local"
      readonly id: string
      readonly modelId: "local/pq4a" | "local/mistral-5-nano" | "local/muse-glimmer-1.5"
      readonly label: string
      readonly detail: string
      readonly tagline?: string | undefined
      readonly sourcesLabel: string
      readonly planned: PlannedLocalModelPack
      readonly includeDecision: boolean
      readonly decisionPack?: PlannedLocalModelPack | undefined
    }
  | {
      readonly kind: "cloud"
      readonly id: "cloud"
      readonly label: string
      readonly detail: string
      readonly sourcesLabel: string
    }

export interface OnboardingWizardState {
  readonly step: OnboardingWizardStep
  readonly steps: ReadonlyArray<OnboardingWizardStep>
  readonly hardware: PsionicHardwareSelectionReport
  readonly hardwareLine: string
  readonly recommendation: FirstRunLocalRecommendation
  readonly terminalReport: TerminalCompatibilityReport
  readonly themeOptions: ReadonlyArray<OnboardingThemePresetOption>
  readonly selectedThemeIndex: number
  readonly selectedTheme: ThemePreferenceName
  readonly activeTheme: ResolvedThemePreset
  readonly modelChoices: ReadonlyArray<OnboardingWizardModelChoice>
  readonly selectedModelIndex: number
  readonly checkedModelIds: ReadonlyArray<string>
  readonly hasToggledMultiSelect: boolean
  readonly cloudEnabled: boolean
  readonly downloadSourcesSummary: string
}

export type OnboardingWizardResult =
  | {
      readonly action: "install-local"
      readonly theme: ThemePreferenceName
      readonly planned: PlannedLocalModelPack
      readonly plannedPacks?: ReadonlyArray<PlannedLocalModelPack> | undefined
      readonly primaryModelId?:
        | "local/pq4a"
        | "local/mistral-5-nano"
        | "local/muse-glimmer-1.5"
        | undefined
      readonly includeDecision: boolean
      readonly decisionPack?: PlannedLocalModelPack | undefined
    }
  | {
      readonly action: "cloud"
      readonly theme: ThemePreferenceName
    }
  | {
      readonly action: "cancelled"
    }

export interface CreateOnboardingWizardOptions {
  readonly hardware: PsionicHardwareSelectionReport
  readonly recommendation: FirstRunLocalRecommendation
  readonly terminalReport: TerminalCompatibilityReport
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly initialTheme?: ThemePreferenceName | undefined
  readonly cloudEnabled?: boolean | undefined
  readonly onThemePreview?: ((resolved: ResolvedThemePreset, preference: ThemePreferenceName) => void) | undefined
  readonly onResolve?: ((result: OnboardingWizardResult) => void) | undefined
}

export interface RunFirstRunOnboardingOptions {
  readonly force?: boolean | undefined
  readonly requestedMode?: ExecutionMode | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly useTuiWizard?: boolean | undefined
  readonly probeHardwareFn?: (() => Promise<PsionicHardwareSelectionReport>) | undefined
  readonly probeTerminalCapabilitiesFn?:
    | ((opts?: ProbeTerminalCapabilitiesOptions) => Promise<TerminalCapabilityProbeResult>)
    | undefined
  readonly runTuiWizardFn?:
    | ((opts: CreateOnboardingWizardOptions) => Promise<OnboardingWizardResult>)
    | undefined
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
      const modelId =
        planned.pack.id === "pq4a"
          ? "local/pq4a"
          : planned.pack.id === "mistral-5-nano"
            ? "local/mistral-5-nano"
            : planned.pack.id === "muse-glimmer-1.5"
              ? "local/muse-glimmer-1.5"
              : "local/pq4a"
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

const LOCAL_DOWNLOAD_SOURCES_SUMMARY =
  "Hugging Face · PirateFace · NostrFace · Swarm (openagents-swarm) · GitHub Releases"

const ONBOARDING_WIZARD_STEPS: ReadonlyArray<OnboardingWizardStep> = [
  "theme",
  "terminal",
  "model"
]

export const ONBOARDING_WIZARD_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select" },
  { key: "←/→", label: "step" },
  { key: "Enter", label: "continue", emphasized: true },
  { key: "Esc", label: "cancel" }
]

/**
 * Probe terminal capabilities (`XTVERSION` + `DA1`, Kitty keyboard, truecolor/256/16,
 * tmux control-mode & mouse option, OSC 8 hyperlinks, OSC 9;4 tab progress) for the
 * onboarding Terminal Compatibility Check step.
 */
export async function collectTerminalCompatibilityReport(
  options: CollectTerminalCompatibilityOptions = {}
): Promise<TerminalCompatibilityReport> {
  const env = options.env ?? process.env
  const columns = options.columns ?? resolveTerminalColumns(env as NodeJS.ProcessEnv)
  const probeFn = options.probeTerminalCapabilitiesFn ?? probeTerminalCapabilities
  const probe = await probeFn({
    env,
    timeoutMs: options.probeTimeoutMs ?? 120
  })

  const colorDepth = detectTerminalColorDepth(env)
  const inTmux = Boolean((env["TMUX"] ?? "").trim().length > 0)
  const screenMode = resolveTuiScreenMode({
    env,
    columns,
    probeTmuxControlMode: options.probeTmuxControlMode
  })
  const keyboardProtocol = resolveKeyboardProtocolConfig(env, probe.rawXtVersion)
  const tmuxMouseHint = maybeGetTmuxMouseHint({
    env,
    probeMouse: options.probeTmuxMouseFn
  })

  const termProgram = (env["TERM_PROGRAM"] ?? "").trim()
  const termName = (env["TERM"] ?? "").trim()
  const terminalLabel =
    probe.rawXtVersion ??
    (termProgram.length > 0 ? termProgram : termName.length > 0 ? termName : "unknown")

  const checks: Array<TerminalCompatibilityCheckItem> = []

  // 1. Color depth
  checks.push({
    id: "color-depth",
    label: "Color depth",
    status: colorDepth === "truecolor" ? "pass" : colorDepth === "ansi256" ? "info" : "warn",
    value:
      colorDepth === "truecolor"
        ? "24-bit truecolor"
        : colorDepth === "ansi256"
          ? inTmux
            ? "256-color (tmux clamped)"
            : "256-color"
          : colorDepth === "ansi16"
            ? "ANSI-16"
            : "Monochrome (NO_COLOR / dumb)",
    ...(colorDepth === "ansi256" && inTmux
      ? { hint: "Set PSIONIC_TMUX_TRUECOLOR=1 for 24-bit colors inside tmux" }
      : colorDepth === "ansi16"
        ? { hint: "Select Dark ANSI-16 or Light ANSI-16 theme for best readability" }
        : {})
  })

  // 2. Keyboard protocol (Kitty CSI-u vs modifyOtherKeys)
  checks.push({
    id: "keyboard-protocol",
    label: "Keyboard protocol",
    status: keyboardProtocol.useKittyKeyboard
      ? "pass"
      : keyboardProtocol.useModifyOtherKeys
        ? "info"
        : "warn",
    value: keyboardProtocol.useKittyKeyboard
      ? "Kitty CSI-u (Shift+Enter, full chords)"
      : keyboardProtocol.useModifyOtherKeys
        ? "modifyOtherKeys (>4;2m fallback)"
        : "Basic terminal input",
    ...(!keyboardProtocol.useKittyKeyboard && !keyboardProtocol.useModifyOtherKeys
      ? { hint: "TERM=dumb disables enhanced keybindings" }
      : {})
  })

  // 3. Screen mode & tmux compatibility
  checks.push({
    id: "screen-mode",
    label: "TUI screen mode",
    status: screenMode.source === "auto-fallback" ? "warn" : "pass",
    value:
      screenMode.screenMode === "alternate-screen"
        ? `Fullscreen (${columns} cols)`
        : `Split-footer classic (${columns} cols)`,
    ...(screenMode.fallbackReason ? { hint: screenMode.fallbackReason } : {})
  })

  // 4. Multiplexer / tmux check
  if (inTmux) {
    checks.push({
      id: "tmux",
      label: "tmux multiplexer",
      status: tmuxMouseHint ? "warn" : "pass",
      value: tmuxMouseHint ? "Detected (mouse off)" : "Detected (passthrough ready)",
      ...(tmuxMouseHint ? { hint: tmuxMouseHint } : {})
    })
  } else {
    checks.push({
      id: "tmux",
      label: "Multiplexer",
      status: "info",
      value: "Direct terminal session"
    })
  }

  // 5. Hyperlinks & Tab progress
  checks.push({
    id: "osc-features",
    label: "Hyperlinks & progress",
    status: probe.supportsOsc8 ? "pass" : "info",
    value: `OSC 8 links: ${probe.supportsOsc8 ? "yes" : "off"} · OSC 9;4 tab progress: ${probe.supportsOsc94 ? "yes" : "off"}`
  })

  return {
    terminalLabel,
    columns,
    colorDepth,
    inTmux,
    screenMode,
    keyboardProtocol,
    probe,
    ...(tmuxMouseHint ? { tmuxMouseHint } : {}),
    checks,
    hasWarnings: checks.some((c) => c.status === "warn")
  }
}

function planFirstRunPq4aPack(hw: PsionicHardwareSelectionReport): FirstRunLocalRecommendation {
  const base = PQ4A_MODEL_PACK.selectBaseVariant(hw)
  const nanoBase = MISTRAL_5_NANO_MODEL_PACK.selectBaseVariant(hw)
  const nanoPlanned = nanoBase ? buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, nanoBase) : undefined
  const glimmerBase = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant(hw)
  const glimmerPlanned = glimmerBase
    ? buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, glimmerBase)
    : undefined
  if (!base) {
    return {
      tier: "cloud-only",
      reason: `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/VRAM requirements for local base models.`,
      summary: "Requires >= 24 GB RAM (Apple Silicon) or >= 16 GB VRAM (NVIDIA CUDA)."
    }
  }
  const planned = buildPlannedPack(PQ4A_MODEL_PACK, base)
  if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < planned.requiredDiskBytes) {
    return {
      tier: "cloud-only",
      reason: `PQ4A requires ${formatGiB(planned.requiredDiskBytes)} free disk space (${formatGiB(hw.freeDiskBytes)} available).`,
      summary: `Insufficient disk space for PQ4A (${formatGiB(planned.requiredDiskBytes)} needed).`
    }
  }
  return {
    tier: "pq4a-ready",
    primary: planned,
    alternatives: [
      ...(nanoPlanned ? [nanoPlanned] : []),
      ...(glimmerPlanned ? [glimmerPlanned] : [])
    ],
    summary: `PQ4A 1217 (${base.quantization} + DFlash2 · ${formatGiB(planned.totalBytes)})`
  }
}

export function buildOnboardingModelChoices(
  rec: FirstRunLocalRecommendation,
  cloudEnabled: boolean = cloudCapabilities.cloudEnabled,
  hardware?: PsionicHardwareSelectionReport | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<OnboardingWizardModelChoice> {
  const choices: Array<OnboardingWizardModelChoice> = []
  const downloadTag = "HF · PirateFace · NostrFace · Swarm"

  if (rec.tier === "pq4a-ready") {
    choices.push({
      kind: "local",
      id: rec.primary.pack.id,
      modelId: "local/pq4a",
      label: "PQ4A 1217 + DFlash2",
      detail: `${rec.primary.baseVariant.quantization} · ${formatGiB(rec.primary.totalBytes)} · Default · $0`,
      tagline:
        "Qwen4-35B-A3B + v35_L11_24 surgical LoRA (#1 across all 7 Qwen4 benchmarks) + 3-4x DFlash2 drafter",
      sourcesLabel: downloadTag,
      planned: rec.primary,
      includeDecision: false
    })

    const altNano =
      rec.alternatives.find((a) => a.pack.id === MISTRAL_5_NANO_MODEL_PACK.id) ??
      (hardware
        ? (() => {
            const nb = MISTRAL_5_NANO_MODEL_PACK.selectBaseVariant(hardware)
            return nb ? buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, nb) : undefined
          })()
        : undefined)
    if (altNano && isExperimentalMistral5NanoEnabled(env)) {
      const nanoAccelLabel =
        hardware?.platform === "linux" ? "NVIDIA CUDA + DDR5" : "Apple Metal 4"
      choices.push({
        kind: "local",
        id: altNano.pack.id,
        modelId: "local/mistral-5-nano",
        label: "Mistral 5 Nano (NemoChonk 95B-A7B)",
        detail: `${altNano.baseVariant.quantization} · ${formatGiB(altNano.totalBytes)} · ${nanoAccelLabel} · $0`,
        tagline:
          "95B total / 7B active Shortcut MoE · 32 Gated DeltaProduct + 8 Sparse MQA · 262K Tekken v15",
        sourcesLabel: "Hugging Face CDN (4 safetensors shards)",
        planned: altNano,
        includeDecision: false
      })
    }

    const altGlimmer =
      rec.alternatives.find((a) => a.pack.id === MUSE_GLIMMER_1_5_MODEL_PACK.id) ??
      (hardware
        ? (() => {
            const gb = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant(hardware)
            return gb ? buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, gb) : undefined
          })()
        : undefined)
    if (altGlimmer && isExperimentalMuseGlimmerEnabled(env)) {
      const glimmerAccelLabel =
        hardware?.platform === "linux" ? "NVIDIA CUDA" : "Apple Metal 4"
      choices.push({
        kind: "local",
        id: altGlimmer.pack.id,
        modelId: "local/muse-glimmer-1.5",
        label: "Muse Glimmer 1.5 (Meta 30B + DFlash2)",
        detail: `${altGlimmer.baseVariant.quantization} · ${formatGiB(altGlimmer.totalBytes)} · ${glimmerAccelLabel} · $0`,
        tagline:
          "30B Dense [SWA-2048×3, Global]×13 · DFlash-2 B=16 speculative drafter · 201K ATEM",
        sourcesLabel: "Hugging Face CDN (GGUF + DFlash-2 + MMPROJ)",
        planned: altGlimmer,
        includeDecision: false
      })
    }
  }

  // Strictly omit Cloud option in local-psionic v0.2 builds (!cloudEnabled).
  if (cloudEnabled) {
    choices.push({
      kind: "cloud",
      id: "cloud",
      label: "OpenAgents Cloud",
      detail: "Gemini Helium · free after login",
      sourcesLabel: "OpenAgents Cloud"
    })
  }

  return choices
}

export function createOnboardingWizardState(
  options: CreateOnboardingWizardOptions & { readonly initialStep?: OnboardingWizardStep | undefined }
): OnboardingWizardState {
  const env = options.env ?? process.env
  const cloudEnabled = options.cloudEnabled ?? cloudCapabilities.cloudEnabled
  const initialTheme: ThemePreferenceName = options.initialTheme ?? "dark"
  const foundIdx = ONBOARDING_THEME_OPTIONS.findIndex((o) => o.id === initialTheme)
  const selectedThemeIndex = foundIdx >= 0 ? foundIdx : 0
  const selectedTheme = ONBOARDING_THEME_OPTIONS[selectedThemeIndex]!.id
  const activeTheme = resolveThemePreset(selectedTheme, env)
  const modelChoices = buildOnboardingModelChoices(
    options.recommendation,
    cloudEnabled,
    options.hardware,
    env
  )
  const firstLocal = modelChoices.find((c) => c.kind === "local")

  return {
    step: options.initialStep ?? "theme",
    steps: ONBOARDING_WIZARD_STEPS,
    hardware: options.hardware,
    hardwareLine: formatHardwareLine(options.hardware),
    recommendation: options.recommendation,
    terminalReport: options.terminalReport,
    themeOptions: ONBOARDING_THEME_OPTIONS,
    selectedThemeIndex,
    selectedTheme,
    activeTheme,
    modelChoices,
    selectedModelIndex: 0,
    checkedModelIds: firstLocal ? [firstLocal.id] : [],
    hasToggledMultiSelect: false,
    cloudEnabled,
    downloadSourcesSummary: LOCAL_DOWNLOAD_SOURCES_SUMMARY
  }
}

/**
 * Deterministic OpenTUI arrow-key onboarding wizard controller:
 *   Step 1: Theme live preview (`↑↓` cycles Dark/Light/Daltonized/ANSI presets live)
 *   Step 2: Terminal compatibility check (`probeTerminalCapabilities`, Kitty, truecolor, tmux)
 *   Step 3: Local Psionic model selection (HF / PirateFace / NostrFace / Swarm; zero Cloud step in v0.2)
 */
export class OnboardingWizardController {
  private state: OnboardingWizardState
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly onThemePreview?:
    | ((resolved: ResolvedThemePreset, preference: ThemePreferenceName) => void)
    | undefined
  private readonly onResolve?: ((result: OnboardingWizardResult) => void) | undefined

  constructor(options: CreateOnboardingWizardOptions) {
    this.env = options.env ?? process.env
    this.onThemePreview = options.onThemePreview
    this.onResolve = options.onResolve
    this.state = createOnboardingWizardState(options)
  }

  getState(): OnboardingWizardState {
    return this.state
  }

  getActiveTheme(): ResolvedThemePreset {
    return this.state.activeTheme
  }

  private selectThemeAt(index: number): void {
    const count = this.state.themeOptions.length
    if (count === 0) return
    const nextIdx = ((index % count) + count) % count
    const preset = this.state.themeOptions[nextIdx]!.id
    const resolved = resolveThemePreset(preset, this.env)
    this.state = {
      ...this.state,
      selectedThemeIndex: nextIdx,
      selectedTheme: preset,
      activeTheme: resolved
    }
    this.onThemePreview?.(resolved, preset)
  }

  private setStep(step: OnboardingWizardStep): void {
    this.state = { ...this.state, step }
  }

  private finalizeCurrentModelChoice(): OnboardingWizardResult {
    const cursorChoice = this.state.modelChoices[this.state.selectedModelIndex]
    if (!cursorChoice) {
      return { action: "cancelled" }
    }
    if (cursorChoice.kind === "cloud" && !this.state.hasToggledMultiSelect) {
      if (!this.state.cloudEnabled) {
        return { action: "cancelled" }
      }
      return { action: "cloud", theme: this.state.selectedTheme }
    }

    const localChoices = this.state.modelChoices.filter(
      (c): c is Extract<OnboardingWizardModelChoice, { readonly kind: "local" }> =>
        c.kind === "local"
    )
    const checkedLocal = localChoices.filter((c) => this.state.checkedModelIds.includes(c.id))
    const chosenList =
      checkedLocal.length > 0
        ? checkedLocal
        : cursorChoice.kind === "local"
          ? [cursorChoice]
          : localChoices.slice(0, 1)

    if (chosenList.length === 0) {
      return { action: "cancelled" }
    }

    const primaryChoice =
      cursorChoice.kind === "local" && chosenList.some((c) => c.id === cursorChoice.id)
        ? cursorChoice
        : chosenList[0]!

    return {
      action: "install-local",
      theme: this.state.selectedTheme,
      planned: primaryChoice.planned,
      plannedPacks: chosenList.map((c) => c.planned),
      primaryModelId: primaryChoice.modelId,
      includeDecision: primaryChoice.includeDecision,
      ...(primaryChoice.decisionPack ? { decisionPack: primaryChoice.decisionPack } : {})
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<OnboardingWizardResult> {
    if (key.ctrl && key.name === "c") {
      const result: OnboardingWizardResult = { action: "cancelled" }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (name === "escape" || (!key.ctrl && !key.meta && seq.toLowerCase() === "q")) {
      const result: OnboardingWizardResult = { action: "cancelled" }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    const stepIdx = this.state.steps.indexOf(this.state.step)

    if (name === "left" || name === "backspace" || (name === "tab" && key.shift)) {
      if (stepIdx > 0) {
        this.setStep(this.state.steps[stepIdx - 1]!)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "right" || (name === "tab" && !key.shift)) {
      if (stepIdx < this.state.steps.length - 1) {
        this.setStep(this.state.steps[stepIdx + 1]!)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (this.state.step === "theme") {
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        this.selectThemeAt(this.state.selectedThemeIndex - 1)
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        this.selectThemeAt(this.state.selectedThemeIndex + 1)
        return { handled: true, redraw: true }
      }
      const digit = !key.ctrl && !key.meta ? seq || name : ""
      if (/^[1-9]$/.test(digit)) {
        const idx = Number.parseInt(digit, 10) - 1
        if (idx >= 0 && idx < this.state.themeOptions.length) {
          this.selectThemeAt(idx)
          return { handled: true, redraw: true }
        }
      }
      if (name === "return" || name === "kpenter") {
        this.setStep("terminal")
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (this.state.step === "terminal") {
      if (name === "return" || name === "kpenter") {
        this.setStep("model")
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Step 3: "model" (supports single-select AND Space/a multi-download selection)
    const count = this.state.modelChoices.length
    if ((name === "up" || (!key.ctrl && !key.meta && seq === "k")) && count > 0) {
      const nextIdx = (this.state.selectedModelIndex - 1 + count) % count
      const nextChoice = this.state.modelChoices[nextIdx]
      this.state = {
        ...this.state,
        selectedModelIndex: nextIdx,
        checkedModelIds:
          !this.state.hasToggledMultiSelect && nextChoice?.kind === "local"
            ? [nextChoice.id]
            : this.state.checkedModelIds
      }
      return { handled: true, redraw: true }
    }
    if ((name === "down" || (!key.ctrl && !key.meta && seq === "j")) && count > 0) {
      const nextIdx = (this.state.selectedModelIndex + 1) % count
      const nextChoice = this.state.modelChoices[nextIdx]
      this.state = {
        ...this.state,
        selectedModelIndex: nextIdx,
        checkedModelIds:
          !this.state.hasToggledMultiSelect && nextChoice?.kind === "local"
            ? [nextChoice.id]
            : this.state.checkedModelIds
      }
      return { handled: true, redraw: true }
    }

    if ((name === "space" || seq === " ") && count > 0) {
      const cur = this.state.modelChoices[this.state.selectedModelIndex]
      if (cur && cur.kind === "local") {
        const exists = this.state.checkedModelIds.includes(cur.id)
        const nextChecked = exists
          ? this.state.checkedModelIds.filter((id) => id !== cur.id)
          : [...this.state.checkedModelIds, cur.id]
        this.state = {
          ...this.state,
          hasToggledMultiSelect: true,
          checkedModelIds: nextChecked.length > 0 ? nextChecked : [cur.id]
        }
        return { handled: true, redraw: true }
      }
    }

    if (!key.ctrl && !key.meta && seq.toLowerCase() === "a" && count > 0) {
      const allLocalIds = this.state.modelChoices
        .filter((c) => c.kind === "local")
        .map((c) => c.id)
      if (allLocalIds.length > 0) {
        const allSelected = allLocalIds.every((id) => this.state.checkedModelIds.includes(id))
        this.state = {
          ...this.state,
          hasToggledMultiSelect: true,
          checkedModelIds: allSelected ? [allLocalIds[0]!] : allLocalIds
        }
        return { handled: true, redraw: true }
      }
    }

    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (/^[1-9]$/.test(digit) && count > 0) {
      const idx = Number.parseInt(digit, 10) - 1
      if (idx >= 0 && idx < count) {
        const picked = this.state.modelChoices[idx]
        this.state = {
          ...this.state,
          selectedModelIndex: idx,
          checkedModelIds: picked?.kind === "local" ? [picked.id] : []
        }
        const result = this.finalizeCurrentModelChoice()
        this.onResolve?.(result)
        return { handled: true, close: true, result }
      }
    }

    if (name === "return" || name === "kpenter") {
      const result = this.finalizeCurrentModelChoice()
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "first-run-onboarding-wizard"
  ): ModalOverlayDescriptor<OnboardingWizardState, OnboardingWizardResult> {
    return {
      id,
      kind: "onboarding-wizard",
      title: `${PSIONIC_CODE_NAME} Setup`,
      priority: "blocking",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) {
          this.onResolve?.(result)
        }
      }
    }
  }
}

/**
 * Render the interactive OpenTUI first-run onboarding wizard inside `container`,
 * dynamically repainting every surface, accent, syntax swatch, and status badge
 * with `state.activeTheme.tokens`.
 */
export function renderOnboardingWizard(
  renderer: CliRenderer,
  container: BoxRenderable,
  state: OnboardingWizardState
): void {
  const theme = state.activeTheme.tokens

  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.backgroundColor = theme.surface.ground
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.text.accent
  container.paddingLeft = 2
  container.paddingRight = 2
  container.paddingTop = 1
  container.paddingBottom = 1
  container.flexDirection = "column"

  // Header
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(`${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`))}  ${fg(theme.text.secondary)(state.hardwareLine)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Step indicator
  const stepLabels: ReadonlyArray<readonly [OnboardingWizardStep, string]> = [
    ["theme", "1. Theme"],
    ["terminal", "2. Terminal"],
    ["model", "3. Base Models"]
  ]
  const stepText = stepLabels
    .map(([id, label]) => (id === state.step ? `[${label}]` : ` ${label} `))
    .join("  ·  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(stepText))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: "",
      width: "100%",
      height: 1
    })
  )

  if (state.step === "theme") {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)("Choose your terminal theme (live preview)"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    for (let i = 0; i < state.themeOptions.length; i += 1) {
      const opt = state.themeOptions[i]!
      const selected = i === state.selectedThemeIndex
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      container.add(
        new TextRenderable(renderer, {
          content: selected
            ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(`[${i + 1}] ${opt.label}`))}  ${fg(theme.text.secondary)(opt.description)}`
            : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(`[${i + 1}] ${opt.label}`)}  ${fg(theme.text.muted)(opt.description)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    // Live syntax & diff preview box
    const previewBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      backgroundColor: theme.surface.code,
      paddingLeft: 1,
      paddingRight: 1,
      marginTop: 1
    })
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)(`Preview: ${state.activeTheme.name} (${state.activeTheme.colorDepth ?? "truecolor"})`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.syntax.keyword)("export function")} ${fg(theme.syntax.fn)("greet")}${fg(theme.syntax.punctuation)("(")}${fg(theme.syntax.property)("name")}${fg(theme.syntax.punctuation)(": ")}${fg(theme.syntax.type)("string")}${fg(theme.syntax.punctuation)(") { ")}${fg(theme.syntax.keyword)("return")} ${fg(theme.syntax.string)("`Hello ${name}`")}${fg(theme.syntax.punctuation)(" }")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.feedback.error)("- const endpoint = remoteUrl")}   ${fg(theme.feedback.success)("+ const endpoint = 'http://127.0.0.1:8093/v1'")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(previewBox)
  } else if (state.step === "terminal") {
    const report = state.terminalReport
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)(`Terminal compatibility check · ${report.terminalLabel}`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    const checksBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1,
      marginTop: 1
    })

    for (const chk of report.checks) {
      const icon = chk.status === "pass" ? "✓" : chk.status === "warn" ? "⚠" : "ℹ"
      const iconColor =
        chk.status === "pass"
          ? theme.feedback.success
          : chk.status === "warn"
            ? theme.feedback.warning
            : theme.feedback.info
      checksBox.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(iconColor)(icon))} ${bold(fg(theme.text.primary)(`${chk.label}:`))} ${fg(theme.text.secondary)(chk.value)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      if (chk.hint) {
        checksBox.add(
          new TextRenderable(renderer, {
            content: `    ${chk.hint}`,
            fg: theme.text.muted,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    }
    container.add(checksBox)

    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Local Psionic inference only · full workspace tools · zero cloud telemetry.")}`,
        width: "100%",
        height: 1,
        truncate: true,
        marginTop: 1
      })
    )
  } else {
    const isCloudOnlyWithCloudOption =
      state.recommendation.tier === "cloud-only" && state.modelChoices.length > 0
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(
          fg(theme.text.primary)(
            isCloudOnlyWithCloudOption
              ? "Connect OpenAgents Cloud (Gemini Helium is free after login)"
              : "Select base model(s) to download ($0 · runs locally on your hardware)"
          )
        )}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(
      new TextRenderable(renderer, {
        content: isCloudOnlyWithCloudOption
          ? state.recommendation.reason
          : "Download one or multiple base models (Space to toggle, 'a' for all). Manage & switch anytime in /models.",
        fg: theme.text.secondary,
        width: "100%",
        ...(isCloudOnlyWithCloudOption ? { wrapMode: "word" as const } : { height: 1, truncate: true })
      })
    )

    if (state.modelChoices.length === 0) {
      const reason =
        state.recommendation.tier === "cloud-only"
          ? state.recommendation.reason
          : "No compatible local model pack found for current hardware."
      container.add(
        new TextRenderable(renderer, {
          content: reason,
          fg: theme.feedback.warning,
          width: "100%",
          wrapMode: "word",
          marginTop: 1
        })
      )
      container.add(
        new TextRenderable(renderer, {
          content:
            "Free disk space or start a local Psionic server on http://127.0.0.1:8093/v1, then re-run `psionic-code setup`.",
          fg: theme.text.secondary,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      for (let i = 0; i < state.modelChoices.length; i += 1) {
        const choice = state.modelChoices[i]!
        const selected = i === state.selectedModelIndex
        const checked = choice.kind === "local" && state.checkedModelIds.includes(choice.id)
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const boxGlyph =
          choice.kind === "local" ? (checked ? "[✓] " : "[ ] ") : "    "
        const boxColor = checked ? theme.feedback.success : theme.text.muted

        container.add(
          new TextRenderable(renderer, {
            content: selected
              ? t`${fg(theme.text.accent)(pointer)}${fg(boxColor)(boxGlyph)}${bold(fg(theme.text.primary)(`[${i + 1}] ${choice.label}`))}  ${fg(theme.text.secondary)(`(${choice.detail})`)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(boxColor)(boxGlyph)}${fg(theme.text.secondary)(`[${i + 1}] ${choice.label}`)}  ${fg(theme.text.muted)(`(${choice.detail})`)}`,
            width: "100%",
            height: 1,
            truncate: true,
            marginTop: i === 0 ? 1 : 0
          })
        )
        if (choice.kind === "local" && choice.tagline) {
          container.add(
            new TextRenderable(renderer, {
              content: `          ${choice.tagline}`,
              fg: theme.text.muted,
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        }
      }

      const checkedLocalChoices = state.modelChoices.filter(
        (c): c is Extract<OnboardingWizardModelChoice, { readonly kind: "local" }> =>
          c.kind === "local" && state.checkedModelIds.includes(c.id)
      )
      const combinedBytes = checkedLocalChoices.reduce((sum, c) => sum + c.planned.totalBytes, 0)
      const cursorChoice = state.modelChoices[state.selectedModelIndex]
      const primaryChoice =
        cursorChoice?.kind === "local" && state.checkedModelIds.includes(cursorChoice.id)
          ? cursorChoice
          : checkedLocalChoices[0]

      if (checkedLocalChoices.length > 0 && primaryChoice) {
        container.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.accent)("Selected: ")}${bold(fg(theme.text.primary)(`${checkedLocalChoices.length} model${checkedLocalChoices.length > 1 ? "s" : ""} (${formatGiB(combinedBytes)})`))}${fg(theme.text.muted)(` · Active on launch: ${primaryChoice.label} · Switch/unload/delete anytime via /models`)}`,
            width: "100%",
            height: 1,
            truncate: true,
            marginTop: 1
          })
        )
      }

      if (state.modelChoices.some((c) => c.kind === "local")) {
        container.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.muted)(`Downloads: ${state.downloadSourcesSummary}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  }

  // Footer action hints
  const footerHints: ReadonlyArray<ModalActionHint> =
    state.step === "model" && state.modelChoices.filter((c) => c.kind === "local").length > 1
      ? [
          { key: "↑↓", label: "move" },
          { key: "Space", label: "toggle multi-download" },
          { key: "a", label: "all" },
          { key: "Enter", label: "download & start", emphasized: true },
          { key: "Esc", label: "cancel" }
        ]
      : ONBOARDING_WIZARD_HINTS
  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(footerHints),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true,
      marginTop: 1
    })
  )
}

/**
 * Launch the interactive OpenTUI arrow-key onboarding wizard in the active terminal,
 * repainting live as the user previews themes and resolving cleanly once a local pack
 * is chosen (or cancelled).
 */
export async function runOpenTuiOnboardingWizard(
  options: CreateOnboardingWizardOptions
): Promise<OnboardingWizardResult> {
  const env = options.env ?? process.env
  const controller = new OnboardingWizardController(options)
  const initialTheme = controller.getActiveTheme().tokens
  const keyboardProtocol = resolveKeyboardProtocolConfig(env, options.terminalReport.probe.rawXtVersion)

  const renderer = await createCliRenderer({
    screenMode: "alternate-screen",
    consoleMode: "disabled",
    backgroundColor: initialTheme.surface.ground,
    exitOnCtrlC: false,
    useKittyKeyboard: keyboardProtocol.useKittyKeyboard
      ? { disambiguate: true, alternateKeys: true }
      : null,
    useMouse: shouldEnableMouseCapture(env)
  })

  const rootBox = new BoxRenderable(renderer, {
    width: "100%",
    height: "100%",
    flexDirection: "column"
  })
  renderer.root.add(rootBox)

  const repaint = (): void => {
    const state = controller.getState()
    renderer.setBackgroundColor(state.activeTheme.tokens.surface.ground)
    applyTerminalFullBleedBackground(state.activeTheme.tokens.surface.ground)
    renderOnboardingWizard(renderer, rootBox, state)
  }

  repaint()

  return await new Promise<OnboardingWizardResult>((resolve) => {
    let settled = false
    const finish = (result: OnboardingWizardResult): void => {
      if (settled) return
      settled = true
      renderer.keyInput.off("keypress", onKeypress)
      try {
        renderer.destroy()
      } catch {
        // Best-effort cleanup
      }
      restoreTerminalDefaultBackgroundSync()
      resolve(result)
    }

    const onKeypress = (key: KeyEvent): void => {
      const outcome = controller.handleKey({
        name: key.name,
        sequence: key.sequence,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift,
        raw: key.raw
      })
      if (outcome.handled && outcome.close) {
        finish(outcome.result ?? { action: "cancelled" })
        return
      }
      if (outcome.handled && outcome.redraw) {
        repaint()
      }
    }

    renderer.keyInput.on("keypress", onKeypress)
  })
}

/**
 * Interactive local-PQ4A-first onboarding flow executed before chat starts on a fresh install
 * (or on demand via `psionic-code setup`).
 *
 * Uses the OpenTUI arrow-key wizard (Theme live preview -> Terminal compatibility check ->
 * Local model selection) on interactive TTYs, with a concise non-TTY / readline fallback path.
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

    if (options.requestedMode === "cloud") {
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
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }

    const rec: FirstRunLocalRecommendation = planFirstRunPq4aPack(hw)
    const shouldLaunchTuiWizard =
      options.useTuiWizard === true ||
      (options.useTuiWizard !== false &&
        interactive &&
        options.askFn === undefined &&
        env["PSIONIC_PLAIN_SETUP"] !== "1")

    if (shouldLaunchTuiWizard) {
      const savedPrefs = readStoredPreferences(homeDir)
      const terminalReport = await collectTerminalCompatibilityReport({
        env,
        columns: termCols,
        probeTerminalCapabilitiesFn: options.probeTerminalCapabilitiesFn
      })
      const wizardRunner = options.runTuiWizardFn ?? runOpenTuiOnboardingWizard
      let wizardResult: OnboardingWizardResult | undefined
      try {
        wizardResult = await wizardRunner({
          hardware: hw,
          recommendation: rec,
          terminalReport,
          env,
          initialTheme: savedPrefs?.theme ?? "dark",
          cloudEnabled: cloudCapabilities.cloudEnabled
        })
      } catch {
        // Fall through cleanly to the concise readline prompt path if OpenTUI init fails
        wizardResult = undefined
      }

      if (wizardResult) {
        if (wizardResult.action === "cancelled") {
          return { action: "cancelled" }
        }
        saveStoredPreferences({ theme: wizardResult.theme }, homeDir)

        if (wizardResult.action === "cloud") {
          return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
        }

        writeOut("\n")
        const packsToInstall =
          wizardResult.plannedPacks && wizardResult.plannedPacks.length > 0
            ? wizardResult.plannedPacks
            : [wizardResult.planned]
        for (const pack of packsToInstall) {
          const ok = await installPlannedPack(pack, {
            homeDir,
            env,
            writeOut,
            writeErr,
            interactive,
            downloadPackFn,
            ensureBinariesFn
          })
          if (!ok) return { action: "cancelled" }
        }
        const chosenModelId =
          wizardResult.primaryModelId ??
          (wizardResult.planned.pack.id === "mistral-5-nano"
            ? "local/mistral-5-nano"
            : wizardResult.planned.pack.id === "muse-glimmer-1.5"
              ? "local/muse-glimmer-1.5"
              : "local/pq4a")
        saveStoredPreferences(
          {
            mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
            model: chosenModelId,
            onboardingCompleted: true,
            swarmSeeding: true
          },
          homeDir
        )
        writeOut("\n")

        return {
          action: "local-ready",
          mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
          model: chosenModelId,
          theme: wizardResult.theme
        }
      }
    }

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

    if (rec.tier === "pq4a-ready") {
      const altNano = rec.alternatives.find((a) => a.pack.id === MISTRAL_5_NANO_MODEL_PACK.id)
      writeOut(
        `  [1] PQ4A + DFlash2  ${styleText(`(${formatGiB(rec.primary.totalBytes)} · $0)`, MUTED_HEX, useColor)}\n`
      )
      if (altNano && !cloudCapabilities.cloudEnabled) {
        writeOut(
          `  [2] Mistral 5 Nano  ${styleText(`(${formatGiB(altNano.totalBytes)} · $0)`, MUTED_HEX, useColor)}\n`
        )
        writeOut(
          `  [3] Both models  ${styleText(`(${formatGiB(rec.primary.totalBytes + altNano.totalBytes)} · $0)`, MUTED_HEX, useColor)}\n`
        )
      }
      let raw: string
      if (cloudCapabilities.cloudEnabled) {
        writeOut("  [2] OpenAgents Cloud  (Gemini Helium · free after login)\n\n")
        raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
        if (raw === "s" || raw === "skip" || raw === "cloud" || raw === "2") {
          return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
        }
      } else {
        writeOut("\n")
        raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
      }

      const packs: Array<PlannedLocalModelPack> =
        altNano && !cloudCapabilities.cloudEnabled && raw === "2"
          ? [altNano]
          : altNano && !cloudCapabilities.cloudEnabled && (raw === "3" || raw === "both" || raw === "all")
            ? [rec.primary, altNano]
            : [rec.primary]
      const chosenModel =
        altNano && !cloudCapabilities.cloudEnabled && raw === "2"
          ? "local/mistral-5-nano"
          : "local/pq4a"

      writeOut("\n")
      for (const pack of packs) {
        const ok = await installPlannedPack(pack, {
          homeDir,
          env,
          writeOut,
          writeErr,
          interactive,
          downloadPackFn,
          ensureBinariesFn
        })
        if (!ok) return { action: "cancelled" }
      }
      saveStoredPreferences(
        {
          mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
          model: chosenModel,
          onboardingCompleted: true,
          swarmSeeding: true
        },
        homeDir
      )
      writeOut("\n")

      return {
        action: "local-ready",
        mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
        model: chosenModel
      }
    }

    // Hardware/disk insufficient for PQ4A (PQ4A is required in v0.2)
    writeOut(`  ${rec.tier === "cloud-only" ? rec.reason : rec.summary}\n`)
    if (cloudCapabilities.cloudEnabled) {
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }
    writeOut(
      "  PQ4A is required in Psionic Code v0.2. Free disk space or connect psionic-qwen4-serve on http://127.0.0.1:8093/v1, then re-run `psionic-code setup`.\n"
    )
    return { action: "cancelled" }
  } finally {
    rl?.close()
  }
}

/**
 * `psionic-code models [list|install pq4a]` standalone CLI handler.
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

  if (action === "list" || action === "status" || action === "check") {
    const snap = await inspectLocalModelsCatalog({ homeDir, env })
    writeOut(`${PSIONIC_CODE_NAME} Local Models (${snap.hardwareSummary})\n\n`)
    for (const m of snap.models) {
      const ckptNote = m.checkpoint
        ? m.checkpoint.upgradeAvailable
          ? ` [Checkpoint: ${m.checkpoint.installedLabel} → ${m.checkpoint.latestLabel} (${m.checkpoint.latestTag}) upgrade available]`
          : ` [Checkpoint: ${m.checkpoint.installedLabel} (${m.checkpoint.installedTag})]`
        : ""
      writeOut(
        `  • ${m.id} — ${m.displayName} [${m.state}${m.state === "loaded" ? ` :${m.port}` : ""}] · ${m.disk.shardSummary}${ckptNote}\n`
      )
    }
    writeOut(
      "\nManage interactively inside Psionic Code with `/models`, or via CLI:\n" +
        "  psionic-code models [list|check|upgrade|install <pq4a|mistral-5-nano|muse-glimmer-1.5|all>|unload [id]|delete <id>]\n"
    )
    return 0
  }

  if (action === "upgrade") {
    const snap = await inspectLocalModelsCatalog({ homeDir, env })
    const pq4a = snap.models.find((m) => m.id === "local/pq4a")
    if (pq4a?.checkpoint && !pq4a.checkpoint.upgradeAvailable) {
      writeOut(
        `PQ4A is already on the latest checkpoint: ${pq4a.checkpoint.installedLabel} (${pq4a.checkpoint.installedTag}).\n`
      )
      return 0
    }
    writeOut("Downloading & SHA-256 verifying PQ4A 1217 (v35_L11_24 · 86.3 MB)…\n")
    const { promise } = startBackgroundPq4aLoraUpgrade({ homeDir })
    await promise
    const after = await inspectLocalModelsCatalog({ homeDir, env })
    const updated = after.models.find((m) => m.id === "local/pq4a")
    if (updated?.checkpoint && !updated.checkpoint.upgradeAvailable) {
      writeOut(`✓ Upgraded to ${updated.checkpoint.installedLabel} (${updated.checkpoint.installedTag}).\n`)
      return 0
    }
    writeErr("Failed to verify PQ4A 1217 upgrade.\n")
    return 1
  }

  if (action === "unload") {
    const target = (options.packId ?? "all").trim().toLowerCase()
    if (target === "all" || target === "pq4a" || target === "local/pq4a") {
      await unloadManagedLocalModel("local/pq4a", { homeDir })
      writeOut("Unloaded local/pq4a (:8093).\n")
    }
    if (
      target === "all" ||
      target === "mistral-5-nano" ||
      target === "local/mistral-5-nano" ||
      target === "nemochonk"
    ) {
      await unloadManagedLocalModel("local/mistral-5-nano", { homeDir })
      writeOut("Unloaded local/mistral-5-nano (:8095).\n")
    }
    if (
      target === "all" ||
      target === "muse-glimmer-1.5" ||
      target === "local/muse-glimmer-1.5" ||
      target === "muse-glimmer" ||
      target === "glimmer-1.5" ||
      target === "glimmer"
    ) {
      await unloadManagedLocalModel("local/muse-glimmer-1.5", { homeDir })
      writeOut("Unloaded local/muse-glimmer-1.5 (:8096).\n")
    }
    return 0
  }

  if (action === "delete" || action === "rm" || action === "remove") {
    const target = (options.packId ?? "").trim().toLowerCase()
    const modelId: ManagedModelId | undefined =
      target === "pq4a" || target === "local/pq4a"
        ? "local/pq4a"
        : target === "mistral-5-nano" || target === "local/mistral-5-nano" || target === "nemochonk"
          ? "local/mistral-5-nano"
          : target === "muse-glimmer-1.5" ||
              target === "local/muse-glimmer-1.5" ||
              target === "muse-glimmer" ||
              target === "glimmer-1.5" ||
              target === "glimmer"
            ? "local/muse-glimmer-1.5"
            : undefined
    if (!modelId) {
      writeErr(
        "Specify model to delete: `psionic-code models delete <pq4a|mistral-5-nano|muse-glimmer-1.5>`.\n"
      )
      return 2
    }
    const res = await deleteManagedLocalModel(modelId, { homeDir })
    writeOut(`Deleted ${modelId} (${res.deletedDir}).\n`)
    return 0
  }

  if (action === "install" || action === "download") {
    const targetId = (options.packId ?? PQ4A_MODEL_PACK.id).trim().toLowerCase()
    const wantsPq4a =
      targetId === "pq4a" || targetId === "local/pq4a" || targetId === "pq4a-dflash" || targetId === "all"
    const wantsNano =
      targetId === "mistral-5-nano" ||
      targetId === "local/mistral-5-nano" ||
      targetId === "nemochonk" ||
      targetId === "all"
    const wantsGlimmer =
      targetId === "muse-glimmer-1.5" ||
      targetId === "local/muse-glimmer-1.5" ||
      targetId === "muse-glimmer" ||
      targetId === "glimmer-1.5" ||
      targetId === "glimmer" ||
      targetId === "all"
    if (!wantsPq4a && !wantsNano && !wantsGlimmer) {
      writeErr(
        `Model pack '${options.packId}' is not supported in Psionic Code v0.2. Supported packs: 'pq4a', 'mistral-5-nano', 'muse-glimmer-1.5', 'all'.\n`
      )
      return 2
    }
    const hw = await probeHardware({ homeDir, env })
    const plannedList: Array<PlannedLocalModelPack> = []
    if (wantsPq4a) {
      const base = PQ4A_MODEL_PACK.selectBaseVariant(hw)
      if (!base) {
        writeErr(
          `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${PQ4A_MODEL_PACK.id}'.\n`
        )
        return 1
      }
      plannedList.push(buildPlannedPack(PQ4A_MODEL_PACK, base))
    }
    if (wantsNano) {
      const nanoBase = MISTRAL_5_NANO_MODEL_PACK.selectBaseVariant(hw)
      if (!nanoBase) {
        writeErr(
          `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${MISTRAL_5_NANO_MODEL_PACK.id}' (requires >= 64 GB Apple Silicon Mac or >= 16 GB NVIDIA CUDA + >= 64 GB RAM, plus sufficient free disk).\n`
        )
        return 1
      }
      plannedList.push(buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, nanoBase))
    }
    if (wantsGlimmer) {
      const glimmerBase = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant(hw)
      if (!glimmerBase) {
        writeErr(
          `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${MUSE_GLIMMER_1_5_MODEL_PACK.id}' (requires >= 24 GB Apple Silicon Mac or >= 20 GB NVIDIA CUDA + >= 24 GB RAM, plus sufficient free disk).\n`
        )
        return 1
      }
      plannedList.push(buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, glimmerBase))
    }
    for (const planned of plannedList) {
      const ok = await installPlannedPack(planned, {
        homeDir,
        env,
        writeOut,
        writeErr,
        interactive: options.writeOut === undefined && Boolean(process.stdout.isTTY),
        downloadPackFn: downloadLocalModelPack,
        ensureBinariesFn: ensurePsionicReleaseBinaries
      })
      if (!ok) return 1
    }
    return 0
  }

  writeErr(
    `Unknown models subcommand '${action}'. Usage: psionic-code models [list|check|upgrade|install <pq4a|mistral-5-nano|muse-glimmer-1.5|all>|unload|delete]\n`
  )
  return 2
}
