/**
 * First-run onboarding types, theme options, download progress bar renderer, and pack installer.
 */
import os from "node:os"
import path from "node:path"
import {
  ensurePsionicCudaKernel,
  ensurePsionicReleaseBinaries,
  kernelKindForEngineBinary,
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs,
  resolveLocalCudaKernelPath
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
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
  discoverInstalledLocalPsionicModels,
  downloadLocalModelPack,
  type LocalPackDownloadProgress
} from "../../chat/localPsionic.ts"
import {
  readStoredPreferences,
  saveStoredPreferences,
  type PreferenceExecutionMode,
  type PreferenceThemeName
} from "../../chat/preferences.ts"
import type { ExecutionMode } from "../../chat/provider.ts"
import type { ModalActionHint } from "../../tui/modalPrimitives.ts"
import {
  PSIONIC_BLUE_SPECTRUM,
  PsionicTerminalLoader,
  ansiFgHex,
  renderPsionicConduitBar,
  renderPsionicInlineAnsi,
  supportsAnsiColor,
  truncateAnsi
} from "../../tui/psionicLoader.ts"
import type {
  KeyboardProtocolConfig,
  ProbeTerminalCapabilitiesOptions,
  ResolvedTuiScreenMode,
  TerminalCapabilityProbeResult
} from "../../tui/terminalProtocol.ts"
import type {
  ResolvedThemePreset,
  TerminalColorDepth,
  ThemePreferenceName
} from "../../tui/theme.ts"

export interface FirstRunCheckOptions {
  readonly explicitMode?: boolean | undefined
  readonly executionMode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly bare?: boolean | undefined
  readonly prompt?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly isTty?: boolean | undefined
}

const PROVIDERLESS_LOCAL_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  "help",
  "?",
  "commands",
  "version",
  "status",
  "doctor",
  "clear",
  "reset",
  "new",
  "plugins",
  "plugin",
  "skills",
  "permissions",
  "cost",
  "usage",
  "context",
  "models",
  "local-models",
  "theme",
  "vim",
  "exit",
  "quit",
  "q"
])

const PROVIDERLESS_BENCH_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "help",
  "-h",
  "--help",
  "list",
  "ls",
  "status",
  "stop",
  "reset",
  "sync",
  "verify",
  "load"
])

/**
 * Pure check for built-in local/diagnostic slash commands that require zero LLM provider.
 */
export function isProviderlessLocalSlashPrompt(rawPrompt?: string | undefined): boolean {
  if (!rawPrompt) return false
  const trimmed = rawPrompt.trim()
  if (!trimmed.startsWith("/")) return false
  const spaceIdx = trimmed.search(/\s/)
  const commandToken = (
    spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)
  )
    .trim()
    .toLowerCase()
  if (!commandToken || commandToken.includes("/")) return false
  const rawArgs = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim()
  if (commandToken === "bench" || commandToken === "tbench") {
    if (rawArgs.length === 0) return true
    const argsTokens = rawArgs.split(/\s+/).filter(Boolean)
    const firstSub = argsTokens[0]?.toLowerCase() ?? ""
    if (PROVIDERLESS_BENCH_SUBCOMMANDS.has(firstSub)) return true
    if (argsTokens.some((tok) => tok.toLowerCase() === "--load-only")) return true
    return false
  }
  return PROVIDERLESS_LOCAL_SLASH_COMMANDS.has(commandToken)
}

export function hasByokEnvKey(env: NodeJS.ProcessEnv): boolean {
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

  if (options.bare === true || env["PSIONIC_BARE"] === "1") return false
  if (isProviderlessLocalSlashPrompt(options.prompt)) return false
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
  if (prefs?.onboardingCompleted === true || prefs?.firstRunSkipped === true) {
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
  {
    id: "dark",
    label: "Psionic Dark",
    description: "Pure #000000 ground with Psionic Blue accents"
  },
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
  {
    id: "auto",
    label: "Auto (Follow Terminal)",
    description: "Detects terminal dark/light mode automatically"
  },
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
  readonly onThemePreview?:
    | ((resolved: ResolvedThemePreset, preference: ThemePreferenceName) => void)
    | undefined
  readonly onResolve?: ((result: OnboardingWizardResult) => void) | undefined
}

export interface RunFirstRunOnboardingOptions {
  readonly force?: boolean | undefined
  readonly bare?: boolean | undefined
  readonly prompt?: string | undefined
  readonly noDaemon?: boolean | undefined
  readonly daemonDir?: string | undefined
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
  readonly runCloudLoginFn?:
    | ((opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) => Promise<number>)
    | undefined
  readonly downloadPackFn?: typeof downloadLocalModelPack | undefined
  readonly ensureBinariesFn?: typeof ensurePsionicReleaseBinaries | undefined
  readonly ensureCudaKernelFn?: typeof ensurePsionicCudaKernel | undefined
}

export const MUTED_HEX = "#8a94a6"
export const DIM_HEX = "#5b6578"
export const OK_HEX = "#38bdf8"

export function styleText(text: string, hex: string, useColor: boolean, bold = false): string {
  return useColor ? ansiFgHex(hex, text, bold) : text
}

export function formatHardwareLine(hw: PsionicHardwareSelectionReport): string {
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

function formatSourceShort(source: string | undefined, connectedPeers: number | undefined): string {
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

export function resolveTerminalColumns(env: NodeJS.ProcessEnv): number {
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
  const line = truncateAnsi(
    `  ${ev.itemIndex}/${ev.itemTotal} ${bar} ${pctText}  ${styledStats}`,
    maxCols
  )
  return `${clearPrefix}${line}`
}

export async function runCloudSetupStep(options: {
  readonly ask: (prompt: string) => Promise<string>
  readonly writeOut: (chunk: string) => void
  readonly homeDir: string
  readonly env: NodeJS.ProcessEnv
  readonly runCloudLoginFn?:
    | ((opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) => Promise<number>)
    | undefined
}): Promise<OnboardingOutcome> {
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    const { loadValidOpenAgentsAuth } = await import("../../auth/openagentsAuth.ts")
    const existingAuth = await loadValidOpenAgentsAuth({
      homeDir: options.homeDir,
      env: options.env
    })
    if (existingAuth || hasByokEnvKey(options.env)) {
      saveStoredPreferences({ mode: "cloud", onboardingCompleted: true }, options.homeDir)
      options.writeOut("\n  ✓ Cloud ready\n\n")
      return { action: "cloud-ready", mode: "cloud" }
    }

    const loginFn = options.runCloudLoginFn
    if (!loginFn) {
      options.writeOut("\n  Run 'psi login' to sign in to OpenAgents Cloud.\n\n")
      return { action: "cancelled" }
    }

    options.writeOut(
      ["", "  [1] Browser login", "  [2] Email code", "  [3] API key", ""].join("\n")
    )
    const askOrCancel = async (prompt: string): Promise<string | undefined> => {
      try {
        return await options.ask(prompt)
      } catch (err) {
        if (err instanceof Error) {
          const code = (err as NodeJS.ErrnoException).code
          if (err.name === "AbortError" || code === "ABORT_ERR" || code === "ERR_USE_AFTER_CLOSE") {
            options.writeOut("\n")
            return undefined
          }
        }
        throw err
      }
    }
    const rawChoice = await askOrCancel("  Choice [1]: ")
    if (rawChoice === undefined) {
      return { action: "cancelled" }
    }
    const choice = rawChoice.trim().toLowerCase()
    if (choice === "q" || choice === "quit") {
      return { action: "cancelled" }
    }

    let code = 1
    if (choice === "2") {
      const rawEmail = await askOrCancel("  Email: ")
      const email = rawEmail?.trim() ?? ""
      if (!email) return { action: "cancelled" }
      code = await loginFn({ email })
    } else if (choice === "3") {
      const rawApiKey = await askOrCancel("  API key: ")
      const apiKey = rawApiKey?.trim() ?? ""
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

export async function installPlannedPack(
  planned: PlannedLocalModelPack,
  options: {
    readonly homeDir: string
    readonly env: NodeJS.ProcessEnv
    readonly writeOut: (chunk: string) => void
    readonly writeErr: (chunk: string) => void
    readonly interactive: boolean
    readonly downloadPackFn: typeof downloadLocalModelPack
    readonly ensureBinariesFn: typeof ensurePsionicReleaseBinaries
    readonly ensureCudaKernelFn?: typeof ensurePsionicCudaKernel | undefined
    readonly platform?: NodeJS.Platform | undefined
    readonly arch?: string | undefined
  }
): Promise<boolean> {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const ensureCudaKernelFn = options.ensureCudaKernelFn ?? ensurePsionicCudaKernel
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env: options.env, platform, arch })
  const paths = resolveSharedQwen4Paths({
    homeDir: options.homeDir,
    env: options.env,
    platform,
    arch,
    bundledBinDirs
  })

  const userBinDir = path.join(options.homeDir, ".openagents", "bin")
  const searchDirs = [...bundledBinDirs, userBinDir]
  const exeSuffix = platform === "win32" ? ".exe" : ""
  const engineBinaryName = `${planned.pack.engineBinary}${exeSuffix}`
  const kernelKind = kernelKindForEngineBinary(planned.pack.engineBinary)

  const resolvedBinaryPath =
    planned.pack.engineBinary === "psionic-qwen4-serve"
      ? paths.binaryPath
      : resolveExecutableInDirs(engineBinaryName, searchDirs)

  const missingBinary = !resolvedBinaryPath
  const missingDarwinQwen4Kernels =
    platform === "darwin" &&
    planned.pack.engineBinary === "psionic-qwen4-serve" &&
    !paths.kernelsPath
  const missingCudaKernel =
    platform !== "darwin" &&
    kernelKind !== undefined &&
    resolveLocalCudaKernelPath(kernelKind, {
      homeDir: options.homeDir,
      env: options.env,
      platform,
      arch,
      binaryPath: resolvedBinaryPath ?? undefined,
      bundledBinDirs
    }) === null

  const needsFullSidecarBundle = missingBinary || missingDarwinQwen4Kernels
  const needsLazyCudaKernelOnly = !needsFullSidecarBundle && missingCudaKernel

  const useColor = supportsAnsiColor(options.env, options.interactive)
  const termCols = resolveTerminalColumns(options.env)

  let phase: "sidecar" | "download" =
    needsFullSidecarBundle || needsLazyCudaKernelOnly ? "sidecar" : "download"
  let sidecarStatus = needsLazyCudaKernelOnly ? "Preparing CUDA kernels…" : "Initializing…"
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
      const sub = ev
        ? `${ev.itemIndex}/${ev.itemTotal} · ${shortenItemLabel(ev.itemLabel, 26)}`
        : "Connecting…"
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

    if (needsFullSidecarBundle) {
      const binRes = await options.ensureBinariesFn({
        homeDir: options.homeDir,
        env: options.env,
        platform,
        arch,
        ...(kernelKind ? { onlyKernelKinds: [kernelKind] } : {}),
        onProgress: (msg) => {
          sidecarStatus = msg.replace(/^Downloading Psionic\s+/i, "Downloading ")
          if (!loader) {
            options.writeOut(`  ${msg}\n`)
          }
          loader?.refresh()
        }
      })
      if (!binRes.installed) {
        binaryWarn = `  Note: sidecar missing (${binRes.reason ?? "install platform package"}).\n`
      }
    } else if (needsLazyCudaKernelOnly && kernelKind) {
      const kernelRes = await ensureCudaKernelFn(kernelKind, {
        homeDir: options.homeDir,
        env: options.env,
        platform,
        arch,
        binaryPath: resolvedBinaryPath ?? undefined,
        bundledBinDirs,
        onProgress: (msg) => {
          sidecarStatus = msg
          if (!loader) {
            options.writeOut(`  ${msg}\n`)
          }
          loader?.refresh()
        }
      })
      if (!kernelRes.installed) {
        binaryWarn = `  Note: CUDA kernels missing (${kernelRes.reason ?? "download failed"}).\n`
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
          options.writeOut(
            renderDownloadProgressLine(ev, progressFrame, false, Math.max(60, termCols - 1))
          )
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
          ? "psionic/zeratul"
          : planned.pack.id === "mistral-5-nano"
            ? "local/mistral-5-nano"
            : planned.pack.id === "muse-glimmer-1.5"
              ? "local/muse-glimmer-1.5"
              : "psionic/zeratul"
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

export const LOCAL_DOWNLOAD_SOURCES_SUMMARY =
  "Hugging Face · PirateFace · NostrFace · Swarm (openagents-swarm) · GitHub Releases"

export const ONBOARDING_WIZARD_STEPS: ReadonlyArray<OnboardingWizardStep> = [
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

export function planFirstRunPq4aPack(
  hw: PsionicHardwareSelectionReport
): FirstRunLocalRecommendation {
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
