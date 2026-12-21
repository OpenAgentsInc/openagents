/**
 * Layer 2 — Unified declarative slash CommandRegistry driving `/help`, TUI slash
 * autocomplete, and `ChatSession.handleInput()` dispatch from a single source of truth.
 *
 * Guarantees 1:1 parity between `BUILTIN_COMMANDS` (`src/contracts/command.ts`) and
 * runtime handlers, merges discovered `.md` custom commands and `SKILL.md` skills, and
 * disambiguates POSIX paths (`/tmp`, `/etc`, `/usr/local/bin`) as normal prompts.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import { tbenchCapabilities } from "#capabilities/tbench"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import { walletCapabilities } from "#capabilities/wallet"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import {
  formatCustomAgentProfilesSection,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import {
  formatOutputStylesList,
  type OutputStyleDefinition
} from "../outputStyles/loader.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl
} from "../runtime/localInferenceGuard.ts"
import {
  BUILTIN_COMMANDS,
  TRUST_COMMAND_DESCRIPTOR,
  parseSlashCommand,
  type CommandDescriptor,
  type CommandModalId
} from "../contracts/command.ts"
import {
  isExperimentalMistral5NanoEnabled,
  isExperimentalMuseGlimmerEnabled,
  isWorkspaceTrustFeatureEnabled
} from "../features.ts"
import {
  formatDoctorReport,
  runDoctorChecks,
  type DoctorReport,
  type RunDoctorChecksOptions
} from "../modes/doctorCli.ts"
import {
  VOICE_COMMAND_DESCRIPTOR,
  executeVoiceSlashCommand
} from "../modes/voiceCommands.ts"
import {
  getDefaultKeybindingsTemplate,
  loadUserKeybindings,
  resolveKeybindingsFilePath
} from "../tui/keymap.ts"
import {
  calculateContextBreakdown,
  formatContextBreakdownText,
  type ContextBreakdownReport
} from "./contextBreakdown.ts"
import { resolveModelContextWindowTokens } from "./compaction.ts"
import { executeNotesSlashCommand, type ContextNotesStore } from "./contextNotes.ts"
import type { FileStateCache } from "../tools/workspaceTools.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  expandCustomCommandPrompt,
  expandSkillPrompt,
  formatSkillsAndCommandsList,
  readSkillBody,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import {
  formatPolicyManifestSummary,
  formatPolicyTraceTable
} from "../systemone/manifest.ts"
import {
  isPluginStudioWorkflowTrigger
} from "../plugins/eval/studio.ts"
import { runPluginCli } from "../plugins/cliController.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../tools/configTool.ts"
import type { TaskDagStore } from "../tools/taskDagTools.ts"
import {
  createLocalTeamConfig,
  listLocalTeams
} from "../tools/teamTools.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import { aggregateLocalStats, buildStatsModalSummaryText } from "../tui/statsModal.ts"
import { detectTerminalEnvironment } from "../tui/terminalSetupModal.ts"
import type { LegacyMemoryEntry } from "../memory/extraction.ts"
import type { PreferenceThemeName } from "./preferences.ts"
import type { ToolSurfaceMode } from "../systemone/toolSurface.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../tools/executeBatchTool.ts"
import {
  formatWorkflowRunInspection,
  formatWorkflowRunsList,
  inspectWorkflowRun,
  listWorkflowRuns
} from "../workflows/journal.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import type { TodoStore } from "../tools/extraTools.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import { parseExportArgs, type ExportFormat } from "./atif.ts"
import {
  DECISION_USAGE,
  formatDecisionStatus,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "./decisionGate.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  GOAL_USAGE,
  buildGoalContinuationPrompt,
  buildGoalObjectiveUpdatedPrompt,
  formatGoalStatusLabel,
  formatGoalSummary,
  parseGoalBudget,
  type GoalStore,
  type ThreadGoal
} from "./goalMode.ts"
import { handleMemorySlashCommand, type PsionicMemoryStore } from "./memoryStore.ts"
import {
  discoverInstalledLocalPsionicModels,
  formatPsionicResidencySummary,
  getCachedPsionicHealthGenerate,
  getCachedPsionicServerInfo,
  inspectInstalledPq4aLoraCheckpoint,
  localPsionicProviderName,
  makeUnsupportedPsionicHealthGenerateResult,
  probePsionicHealthGenerate,
  probePsionicHealthGenerateSync,
  probePsionicServerInfo,
  probePsionicServerInfoSync,
  type InstalledLocalPsionicModel,
  type PsionicHealthGenerateResult,
  type PsionicServerInfo
} from "./localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "./preferences.ts"
import type { HookReloadResult } from "../hooks/runner.ts"
import type { ModelGovernanceCheckResult } from "../policy/managedPolicy.ts"
import type { PromptCacheTracker } from "../telemetry/cacheForensics.ts"
import type { CostLedger } from "../telemetry/costLedger.ts"
import {
  formatPermissionModeLabel,
  formatPermissionRulesSummary,
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type PermissionRule
} from "./permissions.ts"
import {
  ReasoningEffortProfile,
  buildOpenAgentsCloudEndpoint,
  clearSessionCacheTelemetry,
  getSessionCacheTelemetry,
  isOpenAgentsFullCatalogAdmin,
  isPubliclyVisibleModelOption,
  isSupportedLocalMistral5NanoModel,
  isSupportedLocalModel,
  isSupportedLocalMuseGlimmerModel,
  matchCatalogModel,
  optionToEndpoint,
  resolveKnownCloudModel,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode,
  type SessionCacheTelemetrySnapshot
} from "./provider.ts"
import {
  RSI_USAGE,
  buildRsiContinuationPrompt,
  buildRsiMinePrompt,
  buildRsiSingleShiftPrompt,
  buildRsiStartPrompt,
  formatRsiScorecard,
  formatRsiSummary,
  parseRsiCommand,
  type RsiCloudVerb,
  type RsiLoopStore,
  type RsiSessionLoop
} from "./rsiMode.ts"
import { resolveSubagentEndpoint } from "./subagent.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"
import {
  REWIND_USAGE,
  parseRewindArgs,
  type RewindMode,
  type RewindSelector,
  type TurnRewindResult,
  type TurnSnapshotStore
} from "./turnSnapshots.ts"

export interface ModalOpenRequest {
  readonly modalId: CommandModalId | string
  readonly commandName: string
  readonly args: string
  readonly rawInput: string
  readonly payload?: unknown | undefined
}

export type CommandModalDispatcher = (
  request: ModalOpenRequest,
  ctx: CommandSessionAdapter
) => SlashActionResult | void

export interface ExtractedCodeBlock {
  readonly index: number
  readonly language: string
  readonly content: string
  readonly lineCount: number
}

export function extractFencedCodeBlocks(markdown: string): ReadonlyArray<ExtractedCodeBlock> {
  const blocks: Array<ExtractedCodeBlock> = []
  const re = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  let idx = 1
  while ((match = re.exec(markdown)) !== null) {
    const language = (match[1] ?? "").trim() || "text"
    const content = (match[2] ?? "").replace(/\r?\n$/, "")
    const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length
    blocks.push({ index: idx, language, content, lineCount })
    idx += 1
  }
  return blocks
}

export async function executeDoctorSlashCommand(
  ctx: CommandSessionAdapter,
  args = "",
  options: RunDoctorChecksOptions = {}
): Promise<{ readonly report: DoctorReport; readonly formatted: string }> {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)
  const json = tokens.includes("--json")
  const verbose = tokens.includes("--verbose") || tokens.includes("-v")
  const report = ctx.runDoctorDiagnostics
    ? (await ctx.runDoctorDiagnostics(options)).report
    : await runDoctorChecks({
        cwd: ctx.cwd,
        homeDir: ctx.getHomeDir?.(),
        trustWorkspace: ctx.isWorkspaceTrusted(),
        ...options
      })
  return {
    report,
    formatted: formatDoctorReport(report, { json, verbose })
  }
}

export interface ParsedStatusSlashArgs {
  readonly check: boolean
  readonly requireStep: boolean
  readonly timeoutMs?: number | undefined
}

export function parseStatusSlashArgs(rawArgs: string): ParsedStatusSlashArgs {
  const tokens = rawArgs
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)
  let check = false
  let requireStep = false
  let timeoutMs: number | undefined
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    const lower = tok.toLowerCase()
    if (lower === "--check" || lower === "check" || lower === "-c") {
      check = true
      continue
    }
    if (lower === "--require-step") {
      requireStep = true
      check = true
      continue
    }
    if ((lower === "--timeout" || lower === "--timeout-ms") && tokens[i + 1]) {
      const parsed = Number.parseInt(tokens[i + 1]!, 10)
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed
      i += 1
      continue
    }
    const eqMatch = /^--timeout(?:-ms)?=(\d+)$/i.exec(tok)
    if (eqMatch && eqMatch[1]) {
      const parsed = Number.parseInt(eqMatch[1], 10)
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed
    }
  }
  return {
    check,
    requireStep,
    ...(timeoutMs !== undefined ? { timeoutMs } : {})
  }
}

function resolveSessionTelemetryId(ctx: CommandSessionAdapter): string {
  return ctx.getTranscript()?.sessionId ?? ctx.getWorkspaceSessionId()
}

function resolveAdapterCacheTelemetry(
  ctx: CommandSessionAdapter
): SessionCacheTelemetrySnapshot | undefined {
  return ctx.getTieredCacheTelemetry?.() ?? getSessionCacheTelemetry(resolveSessionTelemetryId(ctx))
}

function formatServerInfoLines(serverInfo: PsionicServerInfo): ReadonlyArray<string> {
  const out: Array<string> = []
  const backendLabel = serverInfo.active_backend ?? serverInfo.backend
  if (backendLabel || serverInfo.engine_build || serverInfo.kv_dtype) {
    const parts: Array<string> = []
    if (backendLabel) parts.push(backendLabel)
    if (serverInfo.engine_build) parts.push(`(${serverInfo.engine_build})`)
    if (serverInfo.kv_dtype) parts.push(`kv: ${serverInfo.kv_dtype}`)
    out.push(`Backend:      ${parts.join(" · ")}`)
  }
  const caps = serverInfo.capacities
  if (caps || serverInfo.max_ctx !== undefined || serverInfo.max_slots !== undefined) {
    const capParts: Array<string> = []
    const ctxVal = caps?.max_ctx ?? serverInfo.max_ctx
    const slotsVal = caps?.max_slots ?? serverInfo.max_slots
    if (ctxVal !== undefined) capParts.push(`ctx ${ctxVal.toLocaleString("en-US")}`)
    if (slotsVal !== undefined) capParts.push(`slots ${slotsVal}`)
    if (caps?.kv_cache_tokens !== undefined) {
      capParts.push(`kv ${caps.kv_cache_tokens.toLocaleString("en-US")} tok`)
    }
    if (caps?.qsa_slots !== undefined) capParts.push(`qsa ${caps.qsa_slots}`)
    if (caps?.gdn_slots !== undefined) capParts.push(`gdn ${caps.gdn_slots}`)
    if (caps?.swa_slots !== undefined && caps.swa_slots > 0) {
      capParts.push(`swa ${caps.swa_slots}`)
    }
    if (caps?.prefix_slots !== undefined) capParts.push(`prefix ${caps.prefix_slots}`)
    if (capParts.length > 0) {
      out.push(`Capacities:   ${capParts.join(" · ")}`)
    }
  }
  const adv = serverInfo.capabilities
  if (adv) {
    const enabledFlags: Array<string> = []
    const entries: ReadonlyArray<readonly [string, boolean | undefined]> = [
      ["strict_tools", adv.strict_tools],
      ["structural_tag", adv.structural_tag],
      ["external_corpus", adv.external_corpus],
      ["max_new_tokens_zero", adv.max_new_tokens_zero],
      ["responses_api", adv.responses_api],
      ["health_generate", adv.health_generate],
      ["tiered_cache_telemetry", adv.tiered_cache_telemetry],
      ["vision", adv.vision],
      ["speculative_decoding", adv.speculative_decoding]
    ]
    for (const [name, val] of entries) {
      if (val === true) enabledFlags.push(name)
    }
    out.push(
      `Capabilities: ${enabledFlags.length > 0 ? enabledFlags.join(", ") : "none"}`
    )
  }
  const md = serverInfo.model_defaults
  if (md) {
    if (!md.enabled) {
      out.push("Defaults:     disabled (--disable-model-defaults)")
    } else if (!md.matched_id && (!md.applied || md.applied.length === 0)) {
      out.push("Defaults:     enabled (no catalog match)")
    } else {
      const appliedStr =
        md.applied && md.applied.length > 0
          ? md.applied
              .map((a) => (a.value === true ? a.flag : `${a.flag}=${String(a.value)}`))
              .join(", ")
          : "none"
      const idStr = md.matched_id ?? "matched"
      const fileStr = md.file ? ` (${md.file})` : ""
      const reasonStr = md.reason ? ` — ${md.reason}` : ""
      out.push(`Defaults:     ${idStr}${fileStr} · ${appliedStr}${reasonStr}`)
    }
  }
  const residencySummary = formatPsionicResidencySummary(serverInfo)
  if (residencySummary) {
    out.push(`Residency:    ${residencySummary}`)
  }
  const cs = serverInfo.cache_stats
  if (cs) {
    const devTok = (cs.device_tokens ?? 0).toLocaleString("en-US")
    const hostTok = (cs.host_tokens ?? 0).toLocaleString("en-US")
    const l3Tok = (cs.l3_tokens ?? 0).toLocaleString("en-US")
    out.push(
      `Server KV:    device ${devTok} tok (${cs.device_hits ?? 0} hits) · host ${hostTok} tok (${cs.host_hits ?? 0} hits) · l3 ${l3Tok} tok (${cs.l3_hits ?? 0} hits) · evictions ${cs.evictions ?? 0} · retractions ${cs.num_retractions_total ?? 0}`
    )
  }
  return out
}

function formatStatusReportText(
  ctx: CommandSessionAdapter,
  extra: {
    readonly serverInfo?: PsionicServerInfo | undefined
    readonly healthGenerate?: PsionicHealthGenerateResult | undefined
  } = {}
): string {
  const cloudAuth = ctx.getCloudAuth()
  const accountLine = cloudAuth
    ? `${cloudAuth.email || cloudAuth.label} (${cloudAuth.origin})`
    : "not logged in (/login)"
  const activeGoal = ctx.getGoalStore().getGoal()
  const goalLine = activeGoal
    ? `${formatGoalStatusLabel(activeGoal.status)} — ${activeGoal.objective}`
    : "none (/goal <objective>)"
  const ep = ctx.getEndpoint()
  const subModel = ctx.getSubagentModel()
  const subEffort = ctx.getSubagentEffort()
  const lines = [
    `Mode:        ${cloudCapabilities.cloudEnabled ? ctx.getMode() : "local (Psionic)"}`,
    `Permissions: ${formatPermissionModeLabel(ctx.getPermissionMode())}`,
    `Coordinator: ${ctx.isCoordinatorMode() ? "on" : "off"} (/coordinator)`,
    `Persistent:  ${ctx.isPersistentMode() ? "on" : "off"} (/persistent)`,
    `Goal:        ${goalLine}`,
    ...(cloudCapabilities.cloudEnabled ? [`Account:     ${accountLine}`] : []),
    `Provider:    ${ep.provider} (${ep.protocol})`,
    `Endpoint:    ${ep.baseUrl}`,
    `Model:       ${ep.model}`,
    `Subagents:   ${subModel ? `${subModel}` : `inherit (${ep.model})`}${subEffort ? ` · effort: ${subEffort}` : ""}`,
    `Effort:      ${ctx.getReasoningEffort()}`,
    `Catalog:     ${ctx.getCatalog().length} chat model(s) (/model)`,
    `Messages:    ${ctx.getHistoryLength()}`
  ]
  if (extra.serverInfo) {
    lines.push(...formatServerInfoLines(extra.serverInfo))
  }
  const telemetry = resolveAdapterCacheTelemetry(ctx)
  if (telemetry && (telemetry.sawTieredDetails || telemetry.sawRetractions)) {
    const tierPart = telemetry.sawTieredDetails
      ? `device ${telemetry.deviceTokens.toLocaleString("en-US")} · host ${telemetry.hostTokens.toLocaleString("en-US")} · l3 ${telemetry.l3Tokens.toLocaleString("en-US")} tok (${telemetry.cachedInputTokens.toLocaleString("en-US")} cached)`
      : `${telemetry.cachedInputTokens.toLocaleString("en-US")} cached tok`
    const retPart = telemetry.sawRetractions ? ` · retractions: ${telemetry.numRetractions}` : ""
    lines.push(`Cache tiers: ${tierPart}${retPart}`)
  }
  if (extra.healthGenerate) {
    const hg = extra.healthGenerate
    const metaParts: Array<string> = [`${hg.elapsedMs}ms`]
    if (hg.generatedTokens !== undefined) metaParts.push(`${hg.generatedTokens} tok`)
    if (hg.queueState) metaParts.push(`queue ${hg.queueState}`)
    if (hg.activeBackend) metaParts.push(hg.activeBackend)
    if (hg.error) metaParts.push(hg.error)
    lines.push(`Health:      ${hg.state} (${metaParts.join(" · ")}) — ${hg.guidance}`)
  }
  const transcript = ctx.getTranscript()
  if (transcript) {
    lines.push(`Log:         ${transcript.filePath}`)
  }
  return lines.join("\n")
}

export async function executeStatusSlashCommand(
  ctx: CommandSessionAdapter,
  args = "",
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
  } = {}
): Promise<{
  readonly text: string
  readonly serverInfo?: PsionicServerInfo | undefined
  readonly healthGenerate?: PsionicHealthGenerateResult | undefined
}> {
  const parsed = parseStatusSlashArgs(args)
  const ep = ctx.getEndpoint()
  const enforceLocalOnly = !cloudCapabilities.cloudEnabled
  const effectiveTimeoutMs = options.timeoutMs ?? parsed.timeoutMs

  if (ep.protocol === "anthropic") {
    const healthGenerate = parsed.check
      ? makeUnsupportedPsionicHealthGenerateResult(
          "Psionic /health_generate probe is not supported for Anthropic wire endpoints."
        )
      : undefined
    return {
      text: formatStatusReportText(ctx, { healthGenerate }),
      ...(healthGenerate !== undefined ? { healthGenerate } : {})
    }
  }

  let probedInfo = ctx.getServerInfo?.() ?? getCachedPsionicServerInfo(ep.baseUrl)?.info
  if (!probedInfo) {
    try {
      probedInfo = (
        await probePsionicServerInfo(ep.baseUrl, {
          apiKey: ep.apiKey,
          extraHeaders: ep.headers,
          fetchImpl: options.fetchImpl,
          timeoutMs: Math.min(1_500, effectiveTimeoutMs ?? 1_000),
          enforceLocalOnly
        })
      )?.info
    } catch (err) {
      if (err instanceof CloudEndpointBlockedError) throw err
    }
    probedInfo ??= getCachedPsionicServerInfo(ep.baseUrl)?.info
  }

  let healthGenerate: PsionicHealthGenerateResult | undefined
  if (parsed.check) {
    healthGenerate = await probePsionicHealthGenerate(ep.baseUrl, {
      timeoutMs: effectiveTimeoutMs,
      requireStep: parsed.requireStep,
      apiKey: ep.apiKey,
      extraHeaders: ep.headers,
      fetchImpl: options.fetchImpl,
      enforceLocalOnly
    })
  } else {
    healthGenerate =
      ctx.getLastHealthGenerate?.() ?? getCachedPsionicHealthGenerate(ep.baseUrl)
  }

  return {
    text: formatStatusReportText(ctx, { serverInfo: probedInfo, healthGenerate }),
    ...(probedInfo !== undefined ? { serverInfo: probedInfo } : {}),
    ...(healthGenerate !== undefined ? { healthGenerate } : {})
  }
}

function formatDurationCompact(durationMs: number): string {
  const totalSec = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function collectLocalGitLocDelta(cwd: string): {
  readonly added: number
  readonly removed: number
  readonly files: number
} | undefined {
  try {
    const raw = execFileSync("git", ["diff", "--numstat", "HEAD"], {
      cwd,
      encoding: "utf8",
      timeout: 1_500,
      stdio: ["ignore", "pipe", "ignore"]
    })
    let added = 0
    let removed = 0
    let files = 0
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      const parts = trimmed.split("\t")
      if (parts.length < 3) continue
      files += 1
      const a = Number.parseInt(parts[0] ?? "", 10)
      const r = Number.parseInt(parts[1] ?? "", 10)
      if (Number.isFinite(a)) added += a
      if (Number.isFinite(r)) removed += r
    }
    return { added, removed, files }
  } catch {
    return undefined
  }
}

export type SlashActionResult =
  | {
      readonly kind: "output"
      readonly text: string
      readonly switchedEndpoint?: ChatEndpoint | undefined
      readonly switchedSubagentModel?: string | undefined
      readonly switchedSubagentEffort?: string | undefined
      readonly switchedEffort?: ReasoningEffortProfile | undefined
      readonly openPicker?: "model" | "theme" | "config" | "mcp" | "find" | undefined
      readonly openModal?: CommandModalId | string | undefined
      readonly modalArgs?: string | undefined
      readonly modalPayload?: unknown | undefined
      readonly searchQuery?: string | undefined
    }
  | { readonly kind: "clear"; readonly text: string }
  | {
      readonly kind: "boot-local-psionic"
      readonly option: AvailableModelOption
      readonly spec: InstalledLocalPsionicModel
    }
  | {
      readonly kind: "login-browser"
      readonly provider?: string | undefined
      readonly postLoginModel?: string | undefined
      readonly notice?: string | undefined
    }
  | { readonly kind: "login-email-start"; readonly email: string }
  | { readonly kind: "login-email-verify"; readonly email: string; readonly code: string }
  | { readonly kind: "login-api-key"; readonly apiKey: string }
  | { readonly kind: "logout" }
  | { readonly kind: "whoami" }
  | { readonly kind: "credits" }
  | { readonly kind: "claim" }
  | { readonly kind: "provider-updated"; readonly text: string }
  | { readonly kind: "switch-mode"; readonly mode: ExecutionMode }
  | { readonly kind: "resume"; readonly selector?: string | undefined }
  | { readonly kind: "tbench"; readonly rawCommand: string }
  | {
      readonly kind: "compact"
      readonly driver?: "auto" | "shake" | "smolscan" | undefined
      readonly focus?: string | undefined
    }
  | { readonly kind: "diff"; readonly staged: boolean }
  | { readonly kind: "fork" }
  | {
      readonly kind: "export"
      readonly outputPath?: string | undefined
      readonly format?: ExportFormat | undefined
      readonly redact: boolean
      readonly allSubagents: boolean
      readonly force: boolean
      readonly openModal?: "export" | undefined
    }
  | { readonly kind: "theme"; readonly name: PreferenceThemeName }
  | { readonly kind: "tui-mode"; readonly mode?: "fullscreen" | "classic" | undefined }
  | {
      readonly kind: "todos-overlay"
      readonly action: "clear" | "show" | "hide" | "compact"
      readonly text: string
    }
  | {
      readonly kind: "config"
      readonly action: "open" | "set"
      readonly key?: string | undefined
      readonly value?: string | undefined
    }
  | {
      readonly kind: "mcp"
      readonly action: "status" | "connect" | "disconnect" | "refresh"
      readonly target?: string | undefined
      readonly interactive?: boolean | undefined
    }
  | { readonly kind: "checkpoint-save"; readonly label?: string | undefined }
  | { readonly kind: "checkpoint-list" }
  | {
      readonly kind: "checkpoint-undo"
      readonly checkpointId?: string | undefined
      readonly mode?: RewindMode | undefined
    }
  | {
      readonly kind: "rewind"
      readonly mode: RewindMode
      readonly ok: boolean
      readonly text: string
      readonly targetTurn?: number | undefined
      readonly rewoundTurns?: number | undefined
      readonly restoredFiles?: ReadonlyArray<string> | undefined
      readonly removedFiles?: ReadonlyArray<string> | undefined
    }
  | {
      readonly kind: "permission-changed"
      readonly mode: AgentPermissionMode
      readonly text: string
    }
  | {
      readonly kind: "goal-run"
      readonly prompt: string
      readonly goal: ThreadGoal
      readonly notice: string
    }
  | {
      readonly kind: "rsi-run"
      readonly prompt: string
      readonly loop?: RsiSessionLoop | undefined
      readonly notice: string
    }
  | {
      readonly kind: "rsi-cloud-action"
      readonly verb: RsiCloudVerb
      readonly loopRef?: string | undefined
      readonly capUsdMicros?: number | undefined
      readonly capFormatted?: string | undefined
    }
  | {
      readonly kind: "persistent-changed"
      readonly enabled: boolean
      readonly text: string
    }
  | {
      readonly kind: "coordinator-changed"
      readonly enabled: boolean
      readonly text: string
    }
  | {
      readonly kind: "trust-changed"
      readonly trusted: boolean
      readonly canonicalPath: string
      readonly text: string
    }
  | {
      readonly kind: "skill-fork"
      readonly skillName: string
      readonly args: string
      readonly prompt: string
      readonly skill: DiscoveredSkillEntry
    }
  | { readonly kind: "plugin-studio-draft"; readonly rawInput: string }
  | { readonly kind: "exit" }
  | { readonly kind: "prompt"; readonly prompt: string }

export interface CommandSessionAdapter {
  readonly cwd: string
  readonly getEndpoint: () => ChatEndpoint
  readonly setEndpoint: (endpoint: ChatEndpoint) => void
  readonly setModel: (model: string) => void
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getReasoningEffort: () => ReasoningEffortProfile
  readonly setReasoningEffort: (effort: ReasoningEffortProfile) => void
  readonly getSubagentModel: () => string | undefined
  readonly setSubagentModel: (model: string | undefined) => void
  readonly getSubagentEffort: () => ReasoningEffortProfile | undefined
  readonly setSubagentEffort: (effort: ReasoningEffortProfile | undefined) => void
  readonly getDelegationHost?: (() => SessionDelegationHost | undefined) | undefined
  readonly getTraceSellerHost?: (() => SessionTraceSellerHost | undefined) | undefined
  readonly getAvailableCloudSubagentModels: () => ReadonlyArray<string>
  readonly getToolSurfaceMode: () => ToolSurfaceMode
  readonly setToolSurfaceMode: (mode: ToolSurfaceMode) => void
  readonly getTools: () => ReadonlyArray<WorkspaceTool>
  readonly getVisibleTools: () => ReadonlyArray<WorkspaceTool>
  readonly getTranscript: () => SessionTranscriptWriter | undefined
  readonly getContextNotesStore?: (() => ContextNotesStore | undefined) | undefined
  readonly consumeModelSwitchRecalibrationNotice?: (() => string | undefined) | undefined
  readonly getHistoryLength: () => number
  readonly getStats: () => {
    readonly turns: number
    readonly totalInputTokens: number
    readonly totalOutputTokens: number
  }
  readonly getCostLedger?: (() => CostLedger) | undefined
  readonly getPromptCacheTracker?: (() => PromptCacheTracker) | undefined
  readonly checkModelAllowed?:
    | ((model: string, provider?: string) => ModelGovernanceCheckResult)
    | undefined
  readonly getEstimatedContextTokens: () => number
  readonly isPersistentMode: () => boolean
  readonly enablePersistentMode: () => { readonly enabled: boolean; readonly changed: boolean }
  readonly disablePersistentMode: () => {
    readonly enabled: boolean
    readonly restoredEffort?: ReasoningEffortProfile | undefined
  }
  readonly isCoordinatorMode: () => boolean
  readonly setCoordinatorMode: (enabled: boolean) => boolean
  readonly getPermissionMode: () => AgentPermissionMode
  readonly setPermissionMode: (mode: AgentPermissionMode) => void
  readonly getPermissionRules: () => ReadonlyArray<PermissionRule>
  readonly formatHooksStatus: () => string
  readonly reloadHooks: () => HookReloadResult
  readonly getGoalStore: () => GoalStore
  readonly getRsiStore: () => RsiLoopStore
  readonly getTodoStore: () => TodoStore
  readonly getTaskRuntime: () => TaskRuntime
  readonly getCronScheduler?: (() => CronScheduler) | undefined
  readonly getWorkflowsDir: () => string
  readonly getDecisionStore: () => DecisionAuditStore
  readonly getDecisionSettings: () => DecisionGateSettings
  readonly setDecisionSettings: (patch: Partial<DecisionGateSettings>) => DecisionGateSettings
  readonly getLastDecisionEndpoint: () => DecisionEndpoint | undefined
  readonly getSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly getCustomCommands: () => ReadonlyArray<DiscoveredCustomCommand>
  readonly getCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
  readonly getOutputStyles?: (() => ReadonlyArray<OutputStyleDefinition>) | undefined
  readonly getActiveOutputStyle?: (() => string) | undefined
  readonly setOutputStyle?:
    | ((name: string) => {
        readonly ok: boolean
        readonly style?: OutputStyleDefinition | undefined
        readonly message: string
      })
    | undefined
  readonly recordInvokedSkill?:
    | ((
        skill: DiscoveredSkillEntry,
        body: string,
        source: "tool" | "slash" | "paths" | "mention" | "implicit"
      ) => void)
    | undefined
  readonly formatModelList: () => string
  readonly formatSavedSessionsList: () => string
  readonly searchTranscript: (query: string) => string
  readonly getTurnSnapshots: () => TurnSnapshotStore
  readonly rewind: (options?: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
  }) => TurnRewindResult
  readonly getMemoryStore: () => PsionicMemoryStore
  readonly refreshMemoryPromptSection?: (() => void) | undefined
  readonly getWorkspaceSessionId: () => string
  readonly isCodeModeEnabled: () => boolean
  readonly setCodeModeEnabled: (enabled: boolean) => boolean
  readonly isWorkspaceTrusted: () => boolean
  readonly grantWorkspaceTrust: () => {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  }
  readonly revokeWorkspaceTrust: () => {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  }
  readonly formatWorkspaceTrustStatus: () => string
  readonly formatRemoteControlStatus?: (() => string) | undefined
  readonly startRemoteControl?: (() => string) | undefined
  readonly stopRemoteControl?: (() => string) | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getContextBreakdown?: (() => ContextBreakdownReport) | undefined
  readonly getLastDoctorReport?: (() => DoctorReport | undefined) | undefined
  readonly runDoctorDiagnostics?:
    | ((options?: RunDoctorChecksOptions) => Promise<{
        readonly report: DoctorReport
        readonly formatted: string
      }>)
    | undefined
  readonly getCachedInputTokens?: (() => number) | undefined
  readonly getServerInfo?: (() => PsionicServerInfo | undefined) | undefined
  readonly getLastHealthGenerate?: (() => PsionicHealthGenerateResult | undefined) | undefined
  readonly getTieredCacheTelemetry?: (() => SessionCacheTelemetrySnapshot | undefined) | undefined
  readonly getSessionDurationMs?: (() => number) | undefined
  readonly getFileStateCache?: (() => FileStateCache) | undefined
  readonly getSessionName?: (() => string | undefined) | undefined
  readonly setSessionName?: ((name: string | undefined) => string | undefined) | undefined
  readonly autoGenerateSessionName?: (() => string | undefined) | undefined
  readonly isHeadless?: (() => boolean) | undefined
  readonly getAdditionalDirs?: (() => ReadonlyArray<string>) | undefined
  readonly addDirectory?:
    | ((dirPath: string) => {
        readonly ok: boolean
        readonly path?: string | undefined
        readonly alreadyAdded?: boolean | undefined
        readonly error?: string | undefined
      })
    | undefined
  readonly getLastAssistantResponse?: (() => string | undefined) | undefined
  readonly getTaskDagStore?: (() => TaskDagStore) | undefined
  readonly getTeamManager?: (() => ImplicitTeamManager | undefined) | undefined
  readonly getSessionColor?: (() => SessionAccentColor) | undefined
  readonly setSessionColor?: ((color: SessionAccentColor) => SessionAccentColor) | undefined
  readonly getPrefersReducedMotion?: (() => boolean) | undefined
  readonly setPrefersReducedMotion?: ((enabled: boolean) => boolean) | undefined
  readonly getLegacyMemoryEntries?: (() => ReadonlyArray<LegacyMemoryEntry>) | undefined
  readonly executePluginsCommand?:
    | ((args: string) => {
        readonly text: string
        readonly openModal?: "plugins" | undefined
        readonly modalArgs?: string | undefined
      })
    | undefined
  readonly executeSyncStudioCommand?:
    | ((args: string) => { readonly text: string } | undefined)
    | undefined
  readonly clear: () => void
  readonly disposeLsp: () => void
}

export type CommandHandler = (
  args: string,
  rawInput: string,
  ctx: CommandSessionAdapter,
  registry: CommandRegistry
) => SlashActionResult

export interface RegisteredCommand {
  readonly descriptor: CommandDescriptor
  readonly source: "builtin" | "custom" | "skill"
  readonly execute: CommandHandler
}

const VOICE_COMMAND_HANDLER: CommandHandler = (args, _raw, ctx) => {
  const { text } = executeVoiceSlashCommand(args, {
    sessionId: ctx.getWorkspaceSessionId()
  })
  return {
    kind: "output",
    text
  }
}

export function executeRemoteControlSlashCommand(
  args: string,
  ctx: Pick<
    CommandSessionAdapter,
    "formatRemoteControlStatus" | "startRemoteControl" | "stopRemoteControl"
  >
): SlashActionResult {
  const sub = (args.trim().split(/\s+/)[0] ?? "status").toLowerCase()
  if (sub === "" || sub === "status") {
    return {
      kind: "output",
      text:
        ctx.formatRemoteControlStatus?.() ??
        "Remote Control: OFF (start with /remote-control start)"
    }
  }
  if (sub === "start" || sub === "on" || sub === "enable" || sub === "pair" || sub === "qr") {
    return {
      kind: "output",
      text:
        ctx.startRemoteControl?.() ??
        "Remote control bridge is not available in this session."
    }
  }
  if (sub === "stop" || sub === "off" || sub === "disable") {
    return {
      kind: "output",
      text:
        ctx.stopRemoteControl?.() ??
        "Remote control bridge is not available in this session."
    }
  }
  return {
    kind: "output",
    text: "Usage: /remote-control [status|start|pair|stop]"
  }
}

const TRUST_COMMAND_HANDLER: CommandHandler = (args, _raw, ctx) => {
  const sub = (args.trim().split(/\s+/)[0] ?? "status").toLowerCase()
  if (sub === "" || sub === "status") {
    return {
      kind: "output",
      text: ctx.formatWorkspaceTrustStatus()
    }
  }
  if (sub === "grant" || sub === "allow" || sub === "on") {
    const res = ctx.grantWorkspaceTrust()
    return {
      kind: "trust-changed",
      trusted: res.trusted,
      canonicalPath: res.canonicalPath,
      text: res.text
    }
  }
  if (sub === "revoke" || sub === "deny" || sub === "off") {
    const res = ctx.revokeWorkspaceTrust()
    return {
      kind: "trust-changed",
      trusted: res.trusted,
      canonicalPath: res.canonicalPath,
      text: res.text
    }
  }
  return {
    kind: "output",
    text: "Usage: /trust [status|grant|revoke]"
  }
}

export const BUILTIN_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> = {
  help: (_args, _raw, _ctx, registry) => ({
    kind: "output",
    text: registry.formatHelp(),
    openModal: "help"
  }),

  exit: (_args, _raw, ctx) => {
    ctx.disposeLsp()
    return { kind: "exit" }
  },

  clear: (_args, _raw, ctx) => {
    clearSessionCacheTelemetry(resolveSessionTelemetryId(ctx))
    ctx.clear()
    return { kind: "clear", text: "Cleared conversation history." }
  },

  ...(cloudCapabilities.cloudEnabled
    ? {
        login: (args: string): SlashActionResult => {
          if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
            const parts = args.split(/\s+/).filter((p) => p.length > 0)
            const sub = parts[0]?.toLowerCase()
            if (!sub) {
              return { kind: "login-browser" }
            }
            if (sub === "google" || sub === "apple" || sub === "authkit") {
              return { kind: "login-browser", provider: sub }
            }
            if (sub === "email" && parts[1]) {
              return { kind: "login-email-start", email: parts[1] }
            }
            if (sub === "code" && parts[1] && parts[2]) {
              return { kind: "login-email-verify", email: parts[1], code: parts[2] }
            }
            if ((sub === "key" || sub === "token") && parts[1]) {
              return { kind: "login-api-key", apiKey: parts[1] }
            }
            return {
              kind: "output",
              text: [
                "Login usage:",
                "  /login                          Open browser to log in to OpenAgents",
                "  /login google | apple           Open Google or Apple WorkOS login",
                "  /login email <you@domain.com>   Send a 6-digit email login code",
                "  /login code <email> <6-digits>  Verify your 6-digit email login code",
                "  /login key <oa_live_...>        Save an OpenAgents API key"
              ].join("\n")
            }
          }
          return {
            kind: "output",
            text: "/login is not included in Psionic Code v0.2 (local Psionic build)."
          }
        },
        logout: (): SlashActionResult => ({ kind: "logout" }),
        whoami: (): SlashActionResult => ({ kind: "whoami" }),
        credits: (): SlashActionResult => ({ kind: "credits" }),
        claim: (): SlashActionResult => ({ kind: "claim" })
      }
    : {}),

  mode: (args, _raw, ctx) => {
    const target = args.trim()
    const lower = target.toLowerCase()
    if (!cloudCapabilities.cloudEnabled) {
      if (lower.length === 0) {
        return {
          kind: "output",
          text: `Current mode: local (Psionic) · permissions: ${formatPermissionModeLabel(ctx.getPermissionMode())}\nUsage: /mode auto | ask | manual | acceptEdits | dontAsk | bypassPermissions`
        }
      }
      if (lower === "local") {
        return {
          kind: "output",
          text: "Execution mode is locked to local (Psionic) in v0.2."
        }
      }
      if (lower === "cloud") {
        return {
          kind: "output",
          text: "Cloud execution mode is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const permMode = parseAgentPermissionMode(target)
      if (permMode !== undefined) {
        ctx.setPermissionMode(permMode)
        const effective = ctx.getPermissionMode()
        return {
          kind: "permission-changed",
          mode: effective,
          text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
        }
      }
      return {
        kind: "output",
        text: `Invalid mode '${target}'. Use: /mode auto | ask | manual | acceptEdits | dontAsk | bypassPermissions`
      }
    }
    if (lower.length === 0) {
      return {
        kind: "output",
        text: `Current mode: ${ctx.getMode()} (permissions: ${formatPermissionModeLabel(ctx.getPermissionMode())})\nUsage: /mode auto | cloud | local | ask | manual | acceptEdits | dontAsk | bypassPermissions`
      }
    }
    if (lower === "auto" || lower === "cloud" || lower === "local") {
      return { kind: "switch-mode", mode: lower }
    }
    const permMode = parseAgentPermissionMode(target)
    if (permMode !== undefined) {
      ctx.setPermissionMode(permMode)
      const effective = ctx.getPermissionMode()
      return {
        kind: "permission-changed",
        mode: effective,
        text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
      }
    }
    return {
      kind: "output",
      text: `Invalid mode '${target}'. Use: /mode auto | cloud | local | ask | manual | acceptEdits | dontAsk | bypassPermissions`
    }
  },

  effort: (args, _raw, ctx) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0) {
      return {
        kind: "output",
        text: [
          `Reasoning effort: ${ctx.getReasoningEffort()}`,
          "Applies to local Psionic Qwen4 / PQ4A endpoints (preserves KV prefix via IR6).",
          "  off     No <think> tokens (fastest direct coding)",
          "  low     256-token concise thinking (default for fast coding)",
          "  medium  1024-token balanced thinking",
          "  high    4096-token deep reasoning",
          "  xhigh   8192-token maximum reasoning (alias: max)",
          "  auto    Server-routed effort (escalates on tool errors)",
          "Usage: /effort <off|low|medium|high|xhigh|max|auto>"
        ].join("\n")
      }
    }
    const normalized = target === "max" ? "xhigh" : target
    const decoded = Schema.decodeUnknownOption(ReasoningEffortProfile)(normalized)
    if (Option.isSome(decoded)) {
      ctx.setReasoningEffort(decoded.value)
      return {
        kind: "output",
        text: `Switched reasoning effort to ${decoded.value}.`,
        switchedEffort: decoded.value
      }
    }
    return {
      kind: "output",
      text: `Invalid reasoning effort '${target}'. Usage: /effort off | low | medium | high | xhigh | max | auto`
    }
  },

  ...(cloudCapabilities.cloudEnabled
    ? {
        provider: (args: string): SlashActionResult => {
          const parts = args.split(/\s+/).filter((p) => p.length > 0)
          const result = cloudCapabilities.executeCustomProviderSlashCommand(parts)
          if (result.changed) {
            return { kind: "provider-updated", text: result.output }
          }
          return { kind: "output", text: result.output }
        }
      }
    : {}),

  model: (args, _raw, ctx) => {
    if (args.length === 0) {
      return { kind: "output", text: ctx.formatModelList(), openPicker: "model" }
    }
    if (isSupportedLocalMistral5NanoModel(args) && !isExperimentalMistral5NanoEnabled()) {
      return {
        kind: "output",
        text: "Mistral 5 Nano ('local/mistral-5-nano') is disabled by environment configuration."
      }
    }
    if (isSupportedLocalMuseGlimmerModel(args) && !isExperimentalMuseGlimmerEnabled()) {
      return {
        kind: "output",
        text: "Muse Glimmer 1.5 ('local/muse-glimmer-1.5') is disabled by environment configuration."
      }
    }
    if (!cloudCapabilities.cloudEnabled && !isSupportedLocalModel(args)) {
      const supported = [
        "'local/pq4a'",
        ...(isExperimentalMistral5NanoEnabled() ? ["'local/mistral-5-nano'"] : []),
        ...(isExperimentalMuseGlimmerEnabled() ? ["'local/muse-glimmer-1.5'"] : [])
      ]
      return {
        kind: "output",
        text:
          supported.length > 1
            ? `Model '${args}' is not supported in Psionic Code v0.2. Supported local models: ${supported.join(", ")}.`
            : `Model '${args}' is not supported in Psionic Code v0.2. Supported local model: 'local/pq4a'.`
      }
    }
    const matched = matchCatalogModel(ctx.getCatalog(), args)
    if (matched) {
      const policyCheck = ctx.checkModelAllowed?.(matched.id, matched.provider)
      if (policyCheck && !policyCheck.allowed) {
        return {
          kind: "output",
          text: policyCheck.reason ?? `Model '${matched.id}' is blocked by enterprise policy.`
        }
      }
      if (matched.status === "not-installed") {
        return {
          kind: "output",
          text: `Model '${matched.id}' is not installed on disk yet. Opening /models to download or resume…`,
          openModal: "models",
          modalArgs: matched.id
        }
      }
      if (matched.status === "login-required") {
        if (ctx.isHeadless?.()) {
          return {
            kind: "output",
            text: `Model '${matched.id}' (${matched.label}) requires OpenAgents Cloud login. Run /login (or \`psi login\`) to use Gemini Helium via OpenAgents Cloud.`
          }
        }
        return {
          kind: "login-browser",
          postLoginModel: matched.id,
          notice: `${matched.label} (${matched.id}) requires OpenAgents Cloud login — starting login flow…`
        }
      }
      if (matched.localPsionic && matched.status === "local-installed") {
        return {
          kind: "boot-local-psionic",
          option: matched,
          spec: matched.localPsionic
        }
      }
      const nextEndpoint = optionToEndpoint(matched)
      ctx.setEndpoint(nextEndpoint)
      const recalNotice = ctx.consumeModelSwitchRecalibrationNotice?.()
      return {
        kind: "output",
        text: recalNotice
          ? `Switched to ${matched.id} (${matched.provider} · ${matched.baseUrl}).\n${recalNotice}`
          : `Switched to ${matched.id} (${matched.provider} · ${matched.baseUrl}).`,
        switchedEndpoint: nextEndpoint
      }
    }
    const knownCloud = resolveKnownCloudModel(args)
    const cloudAuth = ctx.getCloudAuth()
    if (knownCloud) {
      if (!cloudCapabilities.cloudEnabled) {
        return {
          kind: "output",
          text: `Model '${knownCloud.id}' is a cloud model and is not included in Psionic Code v0.2 (local Psionic build). Run /model to list local Psionic models.`
        }
      }
      const policyCheck = ctx.checkModelAllowed?.(knownCloud.id, "openagents")
      if (policyCheck && !policyCheck.allowed) {
        return {
          kind: "output",
          text: policyCheck.reason ?? `Model '${knownCloud.id}' is blocked by enterprise policy.`
        }
      }
      if (!isOpenAgentsFullCatalogAdmin(cloudAuth) && !isPubliclyVisibleModelOption(knownCloud)) {
        return {
          kind: "output",
          text: `Model '${args}' is not available for this account. Available models: local/pq4a, local/mistral-5-nano, local/muse-glimmer-1.5, google/gemini-helium.`
        }
      }
      if (cloudAuth) {
        const nextEndpoint = buildOpenAgentsCloudEndpoint(cloudAuth, knownCloud.id)
        ctx.setEndpoint(nextEndpoint)
        const recalNotice = ctx.consumeModelSwitchRecalibrationNotice?.()
        return {
          kind: "output",
          text: recalNotice
            ? `Switched to ${knownCloud.id} (${knownCloud.label} · openagents · ${nextEndpoint.baseUrl}).\n${recalNotice}`
            : `Switched to ${knownCloud.id} (${knownCloud.label} · openagents · ${nextEndpoint.baseUrl}).`,
          switchedEndpoint: nextEndpoint
        }
      }
      if (ctx.isHeadless?.()) {
        return {
          kind: "output",
          text: `Model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run /login (or \`psi login\`) to use Gemini Helium via OpenAgents Cloud.`
        }
      }
      return {
        kind: "login-browser",
        postLoginModel: knownCloud.id,
        notice: `${knownCloud.label} (${knownCloud.id}) requires OpenAgents Cloud login — starting login flow…`
      }
    }
    const currentProvider = ctx.getEndpoint().provider
    const policyCheck = ctx.checkModelAllowed?.(args, currentProvider)
    if (policyCheck && !policyCheck.allowed) {
      return {
        kind: "output",
        text: policyCheck.reason ?? `Model '${args}' is blocked by enterprise policy.`
      }
    }
    if (isSupportedLocalModel(args) && ctx.getCatalog().length > 0) {
      const canonicalTarget = isSupportedLocalMistral5NanoModel(args)
        ? "local/mistral-5-nano"
        : isSupportedLocalMuseGlimmerModel(args)
          ? "local/muse-glimmer-1.5"
          : "local/pq4a"
      const diskInstalled = discoverInstalledLocalPsionicModels().find(
        (spec) => spec.id === canonicalTarget
      )
      if (diskInstalled) {
        const providerName = localPsionicProviderName(diskInstalled.kind)
        const targetUrl = `http://127.0.0.1:${diskInstalled.port}/v1`
        return {
          kind: "boot-local-psionic",
          option: {
            id: diskInstalled.id,
            label: diskInstalled.label,
            provider: providerName,
            protocol: "openai",
            baseUrl: targetUrl,
            status: "local-installed",
            localPsionic: diskInstalled
          },
          spec: diskInstalled
        }
      }
      return {
        kind: "output",
        text: `Model '${canonicalTarget}' is not installed on disk yet. Opening /models to download or resume…`,
        openModal: "models",
        modalArgs: canonicalTarget
      }
    }
    ctx.setModel(args)
    const ep = ctx.getEndpoint()
    const recalNotice = ctx.consumeModelSwitchRecalibrationNotice?.()
    return {
      kind: "output",
      text: recalNotice
        ? `Switched active model to ${ep.model} (${ep.provider}).\n${recalNotice}`
        : `Switched active model to ${ep.model} (${ep.provider}).`,
      switchedEndpoint: ep
    }
  },

  models: (args, _raw, ctx) => {
    const trimmed = args.trim().toLowerCase()
    const homeDir = process.env["HOME"] || undefined
    if (trimmed === "ignore") {
      saveStoredPreferences({ ignoredModelUpgradeId: "pq4a-1217-v35" }, homeDir)
      return {
        kind: "output",
        text: "Ignored startup upgrade notifications for PQ4A 1217 (v35_L11_24). Run /models anytime to upgrade."
      }
    }
    if (trimmed === "unignore" || trimmed === "reset") {
      saveStoredPreferences({ ignoredModelUpgradeId: "" }, homeDir)
      return {
        kind: "output",
        text: "Restored startup model upgrade notifications."
      }
    }
    const installed = discoverInstalledLocalPsionicModels(homeDir)
    const pq4a = installed.find((m) => m.id === "local/pq4a")
    const ckpt = pq4a?.loraPath ? inspectInstalledPq4aLoraCheckpoint(pq4a.loraPath) : undefined
    const prefs = readStoredPreferences(homeDir)
    const lines: Array<string> = [
      `Local Models Manager (${ctx.getEndpoint().model} active):`,
      installed.length === 0
        ? "  • Installed: (none) — open /models or run `psionic-code setup` to download PQ4A 1217 or Mistral 5 Nano"
        : installed.map((m) => `  • ${m.id} — ${m.label} (127.0.0.1:${m.port})`).join("\n")
    ]
    if (ckpt && ckpt.status !== "latest") {
      lines.push(
        `  • Upgrade available: ${ckpt.releaseLabel} (${ckpt.checkpointTag}) → PQ4A 1217 (v35_L11_24 · 86.3 MB)${prefs?.ignoredModelUpgradeId === "pq4a-1217-v35" ? " [ignored]" : ""}`
      )
      lines.push("    Run `/models` in TUI or `psionic-code models upgrade` to upgrade in background.")
    } else if (ckpt?.status === "latest") {
      lines.push(`  • PQ4A checkpoint: ${ckpt.releaseLabel} (${ckpt.checkpointTag} · up to date)`)
    }
    return {
      kind: "output",
      text: lines.join("\n"),
      openModal: "models",
      ...(args.trim().length > 0 ? { modalArgs: args.trim() } : {})
    }
  },

  tools: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    if (sub === "lean") {
      ctx.setToolSurfaceMode("lean")
      return {
        kind: "output",
        text: "Tool surface set to lean (core 6: bash, read, edit, write, glob, grep + dynamic MCP/extra selection)."
      }
    }
    if (sub === "all") {
      ctx.setToolSurfaceMode("all")
      return {
        kind: "output",
        text: "Tool surface set to all (attaching full active tool registry on the wire)."
      }
    }
    const all = ctx.getTools()
    if (all.length === 0) {
      return { kind: "output", text: "No tools enabled in this session." }
    }
    const visibleSet = new Set(ctx.getVisibleTools().map((t) => t.name))
    const rows = all.map(
      (t) =>
        `  • ${t.name} [${visibleSet.has(t.name) ? "wire" : "dynamic"}] (${t.isReadOnly() ? "read-only" : "write/shell"}) — ${t.description}`
    )
    return {
      kind: "output",
      text: [
        `Workspace tools (${ctx.cwd}, surface=${ctx.getToolSurfaceMode()}; use /tools lean|all):`,
        ...rows
      ].join("\n")
    }
  },

  log: (_args, _raw, ctx) => {
    const transcript = ctx.getTranscript()
    return {
      kind: "output",
      text: transcript
        ? `Session transcript: ${transcript.filePath}`
        : "Transcript recording is not enabled for this session."
    }
  },

  status: (args, _raw, ctx) => {
    const parsed = parseStatusSlashArgs(args)
    const ep = ctx.getEndpoint()
    const enforceLocalOnly = !cloudCapabilities.cloudEnabled
    const run = (opts?: { readonly fetchImpl?: typeof fetch; readonly timeoutMs?: number }) =>
      executeStatusSlashCommand(ctx, args, opts)

    if (ep.protocol === "anthropic") {
      const healthGenerate = parsed.check
        ? makeUnsupportedPsionicHealthGenerateResult(
            "Psionic /health_generate probe is not supported for Anthropic wire endpoints."
          )
        : undefined
      return {
        kind: "output",
        text: formatStatusReportText(ctx, { healthGenerate }),
        modalPayload: {
          ...(healthGenerate !== undefined ? { healthGenerate } : {}),
          run
        }
      }
    }

    let serverInfo =
      ctx.getServerInfo?.() ?? getCachedPsionicServerInfo(ep.baseUrl)?.info
    let healthGenerate = parsed.check
      ? undefined
      : (ctx.getLastHealthGenerate?.() ?? getCachedPsionicHealthGenerate(ep.baseUrl))

    if (parsed.check) {
      if (!serverInfo) {
        try {
          serverInfo = probePsionicServerInfoSync(ep.baseUrl, {
            apiKey: ep.apiKey,
            extraHeaders: ep.headers,
            timeoutMs: Math.min(1_500, parsed.timeoutMs ?? 1_000),
            enforceLocalOnly
          })?.info
        } catch {
          // Non-fatal: continue to health_generate check
        }
      }
      try {
        healthGenerate = probePsionicHealthGenerateSync(ep.baseUrl, {
          timeoutMs: parsed.timeoutMs,
          requireStep: parsed.requireStep,
          apiKey: ep.apiKey,
          extraHeaders: ep.headers,
          enforceLocalOnly
        })
      } catch (err) {
        healthGenerate = {
          ok: false,
          state: "unhealthy",
          timedOut: false,
          supported: false,
          elapsedMs: 0,
          error: err instanceof Error ? err.message : String(err),
          guidance: err instanceof Error ? err.message : String(err),
          checkedAtMs: Date.now()
        }
      }
    }

    return {
      kind: "output",
      text: formatStatusReportText(ctx, { serverInfo, healthGenerate }),
      modalPayload: {
        ...(serverInfo !== undefined ? { serverInfo } : {}),
        ...(healthGenerate !== undefined ? { healthGenerate } : {}),
        run
      }
    }
  },

  sessions: (_args, _raw, ctx) => ({
    kind: "output",
    text: ctx.formatSavedSessionsList()
  }),

  resume: (args) => {
    const selector = args.trim()
    return { kind: "resume", selector: selector.length > 0 ? selector : undefined }
  },

  ...(tbenchCapabilities.tbenchEnabled
    ? {
        bench: (_args: string, rawInput: string): SlashActionResult => ({
          kind: "tbench",
          rawCommand: rawInput.trim()
        })
      }
    : {}),

  fork: () => ({ kind: "fork" }),

  export: (args, _raw, ctx) => {
    const trimmed = args.trim()
    const exportArgs = parseExportArgs(args)
    if (exportArgs.error) {
      return { kind: "output", text: exportArgs.error }
    }
    const shouldOpenModal = trimmed.length === 0 && ctx.isHeadless?.() !== true
    return {
      kind: "export",
      outputPath: exportArgs.outputPath,
      format: exportArgs.format,
      redact: exportArgs.redact,
      allSubagents: exportArgs.allSubagents,
      force: exportArgs.force,
      ...(shouldOpenModal ? { openModal: "export" as const } : {})
    }
  },

  compact: (args) => {
    const trimmed = args.trim()
    const subMatch = /^(shake|smolscan)(?:\s+([\s\S]*))?$/i.exec(trimmed)
    if (subMatch) {
      const driver = subMatch[1]!.toLowerCase() as "shake" | "smolscan"
      const focus = (subMatch[2] ?? "").trim()
      return {
        kind: "compact",
        driver,
        focus: focus.length > 0 ? focus : undefined
      }
    }
    return { kind: "compact", focus: trimmed.length > 0 ? trimmed : undefined }
  },

  notes: (args, _raw, ctx) => {
    const store = ctx.getContextNotesStore?.()
    if (!store) {
      return {
        kind: "output",
        text: "Context notes store is unavailable for this session."
      }
    }
    store.syncTodos(
      ctx.getTodoStore().list().map((t) => ({
        id: t.id,
        content: t.content,
        status: t.status
      }))
    )
    return {
      kind: "output",
      text: executeNotesSlashCommand(store, args)
    }
  },

  find: (args, _raw, ctx) => ({
    kind: "output",
    text: ctx.searchTranscript(args),
    openPicker: "find",
    searchQuery: args.trim()
  }),

  theme: (args) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0) {
      return {
        kind: "output",
        text: "Usage: /theme dark | light | dark-daltonized | light-daltonized | dark-ansi | light-ansi | none | auto",
        openPicker: "theme",
        openModal: "theme"
      }
    }
    if (
      target === "dark" ||
      target === "light" ||
      target === "none" ||
      target === "auto" ||
      target === "dark-daltonized" ||
      target === "light-daltonized" ||
      target === "dark-ansi" ||
      target === "light-ansi"
    ) {
      return { kind: "theme", name: target }
    }
    return {
      kind: "output",
      text: "Usage: /theme dark | light | dark-daltonized | light-daltonized | dark-ansi | light-ansi | none | auto"
    }
  },

  config: (args) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    if (parts.length === 0) {
      return { kind: "config", action: "open" }
    }
    if (parts.length >= 2) {
      return {
        kind: "config",
        action: "set",
        key: parts[0]!,
        value: parts.slice(1).join(" ")
      }
    }
    return {
      kind: "output",
      text: "Usage: /config [theme <dark|light|none|auto> | screenMode <fullscreen|classic>]",
      openPicker: "config"
    }
  },

  tui: (args) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0 || target === "status") {
      return { kind: "tui-mode" }
    }
    if (
      target === "fullscreen" ||
      target === "full" ||
      target === "alt" ||
      target === "alternate" ||
      target === "alternate-screen"
    ) {
      return { kind: "tui-mode", mode: "fullscreen" }
    }
    if (
      target === "classic" ||
      target === "split-footer" ||
      target === "split" ||
      target === "inline" ||
      target === "scrollback"
    ) {
      return { kind: "tui-mode", mode: "classic" }
    }
    return {
      kind: "output",
      text: "Usage: /tui [fullscreen | classic | split-footer]"
    }
  },

  diff: (args) => {
    const staged = args.trim() === "--staged" || args.trim() === "staged"
    return { kind: "diff", staged }
  },

  usage: (_args, _raw, ctx) => {
    const stats = ctx.getStats()
    const telemetry = resolveAdapterCacheTelemetry(ctx)
    const cachedScalar = ctx.getCachedInputTokens?.()
    const totalCached = cachedScalar ?? telemetry?.cachedInputTokens
    const lines: Array<string> = [
      `Turns:           ${stats.turns}`,
      `Messages:        ${ctx.getHistoryLength()} (~${ctx.getEstimatedContextTokens().toLocaleString("en-US")} est. context tok)`,
      `Input tokens:    ${stats.totalInputTokens.toLocaleString("en-US")}`,
      `Output tokens:   ${stats.totalOutputTokens.toLocaleString("en-US")}`
    ]
    if (telemetry?.sawTieredDetails) {
      const shownTotal = (totalCached ?? 0).toLocaleString("en-US")
      lines.push(
        `Cached input:    ${shownTotal} (device: ${telemetry.deviceTokens.toLocaleString("en-US")} · host: ${telemetry.hostTokens.toLocaleString("en-US")} · l3: ${telemetry.l3Tokens.toLocaleString("en-US")})`
      )
    } else if (totalCached !== undefined && totalCached > 0) {
      lines.push(`Cached input:    ${totalCached.toLocaleString("en-US")}`)
    }
    if (telemetry?.sawRetractions) {
      const lastSuffix =
        telemetry.lastTurnRetractions !== undefined
          ? ` (last turn: ${telemetry.lastTurnRetractions})`
          : ""
      lines.push(`Retractions:     ${telemetry.numRetractions.toLocaleString("en-US")}${lastSuffix}`)
    }
    const ledger = ctx.getCostLedger?.()
    if (ledger) {
      lines.push(ledger.formatSummary())
    }
    const cacheTracker = ctx.getPromptCacheTracker?.()
    if (cacheTracker) {
      lines.push(cacheTracker.formatSummary())
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  ...(delegatesCapabilities.delegatesEnabled
    ? {
        delegation: (args: string, _raw: string, ctx: CommandSessionAdapter) => {
          const host = ctx.getDelegationHost?.()
          if (!host) {
            return {
              kind: "output" as const,
              text: "Delegation policy is only available in top-level sessions."
            }
          }
          const result = host.executeSlashCommandSync(args)
          return {
            kind: "output" as const,
            text: result.output
          }
        }
      }
    : {}),

  ...(typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" &&
  __PSIONIC_FEATURE_TRACE_SELLER__ &&
  traceSellerCapabilities.traceSellerEnabled
    ? {
        "trace-seller": (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeTraceSellerSlashSync(args) ?? { kind: "output" as const, text: "Trace Seller is only available in top-level sessions." },
        "sell-traces": (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeSellTracesSlashSync(args) ?? { kind: "output" as const, text: "Trace Seller is only available in top-level sessions." },
        dave: (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeDaveSlashSync(args) ?? { kind: "output" as const, text: "Dave Trace Broker is only available in top-level sessions." },
        broker: (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeDaveSlashSync(args) ?? { kind: "output" as const, text: "Dave Trace Broker is only available in top-level sessions." }
      }
    : {}),

  agents: (args, _raw, ctx) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    const ep = ctx.getEndpoint()
    if (sub === "model" || sub === "models") {
      const target = parts.slice(1).join(" ").trim()
      if (target.length === 0) {
        return {
          kind: "output",
          text: [
            `Default subagent model: ${ctx.getSubagentModel() ?? `inherit (${ep.model})`}`,
            cloudCapabilities.cloudEnabled
              ? "Usage: /agents model <neon | carbon | model-id | inherit>"
              : "Usage: /agents model inherit (local sessions inherit the active local model)"
          ].join("\n")
        }
      }
      if (target.toLowerCase() === "inherit" || target.toLowerCase() === "default") {
        ctx.setSubagentModel(undefined)
        return {
          kind: "output",
          text: `Subagents now inherit the active main model (${ep.model}).`,
          switchedSubagentModel: ""
        }
      }
      const check = resolveSubagentEndpoint(target, ep, ctx.getCatalog(), {
        cloudAuth: ctx.getCloudAuth(),
        mode: ctx.getMode()
      })
      if (!check.ok) {
        return { kind: "output", text: check.error }
      }
      ctx.setSubagentModel(check.endpoint.model)
      return {
        kind: "output",
        text: `Default subagent model set to ${check.endpoint.model} (${check.endpoint.provider} · ${check.endpoint.baseUrl}).`,
        switchedSubagentModel: check.endpoint.model
      }
    }
    if (sub === "effort" || sub === "reasoning") {
      const target = parts.slice(1).join(" ").trim().toLowerCase()
      if (target.length === 0) {
        return {
          kind: "output",
          text: [
            `Default subagent reasoning effort: ${ctx.getSubagentEffort() ?? `inherit (${ctx.getReasoningEffort()})`}`,
            "Usage: /agents effort <off | low | medium | high | xhigh | max | auto | inherit>"
          ].join("\n")
        }
      }
      if (target === "inherit" || target === "default") {
        ctx.setSubagentEffort(undefined)
        return {
          kind: "output",
          text: `Subagents now inherit the active main reasoning effort (${ctx.getReasoningEffort()}).`,
          switchedSubagentEffort: ""
        }
      }
      const normalized = target === "max" ? "xhigh" : target
      const decoded = Schema.decodeUnknownOption(ReasoningEffortProfile)(normalized)
      if (Option.isSome(decoded)) {
        ctx.setSubagentEffort(decoded.value)
        return {
          kind: "output",
          text: `Default subagent reasoning effort set to ${decoded.value}.`,
          switchedSubagentEffort: decoded.value
        }
      }
      return {
        kind: "output",
        text: `Invalid subagent reasoning effort '${target}'. Usage: /agents effort off | low | medium | high | xhigh | max | auto | inherit`
      }
    }
    const cloudSubModels = cloudCapabilities.cloudEnabled
      ? ctx.getAvailableCloudSubagentModels()
      : []
    const cloudLine =
      cloudSubModels.length > 0
        ? `Cloud models ready for subagents: ${cloudSubModels.join(", ")}`
        : "Cloud subagent models (Neon & Carbon): run /login to unlock via OpenAgents Cloud"
    const customProfiles = ctx.getCustomAgentProfiles?.() ?? []
    const customSection = formatCustomAgentProfilesSection(customProfiles)
    const lines = [
      'Built-in subagent profiles (via the `agent` tool, parallelizable, optional `isolation: "worktree"`):',
      "  explore    Read-only codebase researcher (`read`, `list`, `glob`, `grep`, `env_info`, read-only MCP)",
      "  plan       Read-only architecture & implementation planner",
      "  general    Autonomous worker with full read/write/shell + MCP workspace tools",
      "  fork       Cache-exact context fork inheriting parent prompt & conversation history",
      "  verify     Independent clean-room verifier (`read`, `glob`, `grep`, `bash`, MCP — no edits)",
      "  past_chat  Read-only session transcript archaeologist"
    ]
    if (customSection.length > 0) {
      lines.push("", customSection)
    }
    lines.push(
      "",
      `Default subagent model:  ${ctx.getSubagentModel() ?? `inherit (${ep.model})`}`,
      `Default subagent effort: ${ctx.getSubagentEffort() ?? `inherit (${ctx.getReasoningEffort()})`}`,
      ...(cloudCapabilities.cloudEnabled ? [cloudLine] : []),
      cloudCapabilities.cloudEnabled
        ? "Configure with: /agents model <neon|carbon|id|inherit>  ·  /agents effort <off|low|medium|high|xhigh|auto|inherit>"
        : "Configure with: /agents model inherit  ·  /agents effort <off|low|medium|high|xhigh|auto|inherit>"
    )
    return {
      kind: "output",
      text: lines.join("\n"),
      ...(args.trim().length === 0 ? { openModal: "agents" as const } : {})
    }
  },

  coordinator: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Coordinator Mode is ${ctx.isCoordinatorMode() ? "ON" : "OFF"}. Toggle with /coordinator [on|off|status].`
      }
    }
    if (arg.length > 0 && arg !== "on" && arg !== "enable" && arg !== "off" && arg !== "disable") {
      return {
        kind: "output",
        text: "Usage: /coordinator [on|off|status]"
      }
    }
    const shouldEnable =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isCoordinatorMode()
    const effective = ctx.setCoordinatorMode(shouldEnable)
    return {
      kind: "coordinator-changed",
      enabled: effective,
      text: effective
        ? "Coordinator Mode enabled — 4-phase orchestration active (`edit`, `write`, `bash` stripped from leader; use `agent`, `send_message`, `list_agents`, and read-only tools)."
        : "Coordinator Mode disabled — direct workspace tools restored on leader."
    }
  },

  persistent: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Persistent mode is ${ctx.isPersistentMode() ? "ON" : "OFF"}. Toggle with /persistent.`
      }
    }
    const shouldEnable =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isPersistentMode()
    if (shouldEnable) {
      ctx.enablePersistentMode()
      return {
        kind: "persistent-changed",
        enabled: true,
        text: "Persistent mode enabled — agent will proactively close open loops, verify results, and continue across turns. Run /persistent again to disable."
      }
    }
    const res = ctx.disablePersistentMode()
    const restoredSuffix =
      res.restoredEffort !== undefined ? ` (restored effort: ${res.restoredEffort})` : ""
    return {
      kind: "persistent-changed",
      enabled: false,
      text: `Persistent mode disabled${restoredSuffix}.`
    }
  },

  rsi: (args, _raw, ctx) => {
    const rsiStore = ctx.getRsiStore()
    const cmd = parseRsiCommand(args)
    if (cmd.kind === "help") {
      return { kind: "output", text: RSI_USAGE }
    }
    if (cmd.kind === "invalid") {
      return { kind: "output", text: cmd.message }
    }
    if (cmd.kind === "clear") {
      const existed = rsiStore.getLoop() !== undefined
      rsiStore.clear()
      return {
        kind: "output",
        text: existed ? "Cleared session RSI loop." : "No active RSI loop to clear."
      }
    }
    if (cmd.kind === "status-or-onboard") {
      const existing = rsiStore.getLoop()
      if (existing) {
        return { kind: "output", text: formatRsiSummary(existing) }
      }
      return {
        kind: "rsi-run",
        prompt: cloudCapabilities.cloudEnabled
          ? "Start guided OpenAgents RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible verification command, explain the Cloud USD credit cap ($25.00 default, $5.00 reserve floor), and ask me to confirm the objective or run `/rsi <objective>`."
          : "Start guided local Psionic RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible local verification command, suggest a local `--budget <tokens>` limit, and ask me to confirm the objective or run `/rsi <objective>`.",
        notice: cloudCapabilities.cloudEnabled
          ? "Starting guided OpenAgents RSI onboarding…"
          : "Starting guided local Psionic RSI onboarding…"
      }
    }
    if (cmd.kind === "status") {
      const existing = rsiStore.getLoop()
      const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return { kind: "rsi-cloud-action", verb: "status", loopRef: cloudRef }
      }
      return { kind: "output", text: formatRsiSummary(existing) }
    }
    if (cmd.kind === "scorecard") {
      const existing = rsiStore.getLoop()
      const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return { kind: "rsi-cloud-action", verb: "scorecard", loopRef: cloudRef }
      }
      return { kind: "output", text: formatRsiScorecard(existing) }
    }
    if (cmd.kind === "pause") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        if (existing) rsiStore.setStatus("paused")
        return {
          kind: "rsi-cloud-action",
          verb: "pause",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return { kind: "output", text: "No active RSI loop to pause." }
      }
      rsiStore.setStatus("paused")
      return { kind: "output", text: `Paused RSI loop (${existing.loopId}): ${existing.objective}` }
    }
    if (cmd.kind === "resume") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        if (existing) rsiStore.setStatus("active")
        return {
          kind: "rsi-cloud-action",
          verb: "resume",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return {
          kind: "output",
          text: "No RSI loop to resume. Start one with `/rsi <objective>`."
        }
      }
      ctx.enablePersistentMode()
      const resumed = rsiStore.setStatus("active") ?? existing
      return {
        kind: "rsi-run",
        prompt: buildRsiContinuationPrompt(resumed),
        loop: resumed,
        notice: `Resumed RSI loop (${resumed.loopId}): ${resumed.objective}`
      }
    }
    if (cmd.kind === "run-shift") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return {
          kind: "rsi-cloud-action",
          verb: "run_shift",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return {
          kind: "output",
          text: cloudCapabilities.cloudEnabled
            ? "No active RSI loop. Start one with `/rsi <objective>` or pass a Cloud loop ID (`/rsi run-shift <loop-id>`)."
            : "No active RSI loop. Start a local RSI loop with `/rsi <objective>`."
        }
      }
      return {
        kind: "rsi-run",
        prompt: buildRsiSingleShiftPrompt(existing),
        loop: existing,
        notice: `Running bounded 5-stage RSI shift on ${existing.loopId}…`
      }
    }
    if (cmd.kind === "cap") {
      if (!cloudCapabilities.cloudEnabled) {
        return {
          kind: "output",
          text: "Cloud USD credit caps are not included in Psionic Code v0.2 (local Psionic build). Use `/rsi --budget <tokens> <objective>` for local token budgets."
        }
      }
      const existing = rsiStore.getLoop()
      if (existing) {
        rsiStore.setCapUsdMicros(cmd.capUsdMicros)
      }
      if (cmd.loopRef || existing?.cloudLoopId) {
        return {
          kind: "rsi-cloud-action",
          verb: "set_cap",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId,
          capUsdMicros: cmd.capUsdMicros,
          capFormatted: cmd.capFormatted
        }
      }
      return {
        kind: "output",
        text: existing
          ? `Updated RSI loop (${existing.loopId}) USD credit cap to ${cmd.capFormatted} ($5.00 reserve floor preserved).`
          : `No active RSI loop yet. Pass a Cloud loop ref (\`/rsi cap ${cmd.capFormatted} <loop-id>\`) or start a loop with \`/rsi --cap ${cmd.capFormatted} <objective>\`.`
      }
    }
    if (cmd.kind === "mine") {
      const useCloudMine = cloudCapabilities.cloudEnabled && cmd.cloud
      return {
        kind: "rsi-run",
        prompt: buildRsiMinePrompt(cmd.source, cmd.sourcePath, useCloudMine),
        notice: `Mining 3-split Dev/Confirm/Vault RSI benchmark from ${cmd.source}${useCloudMine ? " (Cloud)" : " (local)"}…`
      }
    }
    if (!cloudCapabilities.cloudEnabled && cmd.cloud) {
      return {
        kind: "output",
        text: "Cloud RSI (`--cloud`) is not included in Psionic Code v0.2 (local Psionic build). Re-run without `--cloud` for local RSI."
      }
    }
    ctx.enablePersistentMode()
    const created = rsiStore.createLoop({
      objective: cmd.objective,
      mode: cloudCapabilities.cloudEnabled && cmd.cloud ? "cloud" : "local",
      benchmarkCmd: cmd.benchmarkCmd,
      direction: cmd.direction,
      capUsdMicros: cmd.capUsdMicros,
      tokenBudget: cmd.tokenBudget,
      activeLever: cmd.lever
    })
    return {
      kind: "rsi-run",
      prompt: buildRsiStartPrompt(created),
      loop: created,
      notice: `Started RSI loop (${created.loopId} · ${created.mode} · lever ${created.activeLever}): ${created.objective}`
    }
  },

  goal: (args, _raw, ctx) => {
    const goalStore = ctx.getGoalStore()
    const rawArgs = args.trim()
    if (rawArgs.length === 0 || rawArgs.toLowerCase() === "status") {
      const existing = goalStore.getGoal()
      return {
        kind: "output",
        text: existing ? formatGoalSummary(existing) : `No active goal.\n${GOAL_USAGE}`
      }
    }
    const lower = rawArgs.toLowerCase()
    if (lower === "clear") {
      const cleared = goalStore.clearGoal()
      return {
        kind: "output",
        text: cleared ? "Cleared thread goal." : "No thread goal to clear."
      }
    }
    if (lower === "pause") {
      const existing = goalStore.getGoal()
      if (!existing) {
        return { kind: "output", text: "No active goal to pause." }
      }
      if (existing.status === "budget_limited") {
        return {
          kind: "output",
          text: "Goal is already budget_limited (takes precedence over paused)."
        }
      }
      goalStore.setStatus("paused")
      return { kind: "output", text: `Paused goal: ${existing.objective}` }
    }
    if (lower === "resume") {
      const existing = goalStore.getGoal()
      if (!existing) {
        return { kind: "output", text: "No goal to resume. Start one with /goal <objective>." }
      }
      ctx.enablePersistentMode()
      const resumed = goalStore.setStatus("active") ?? existing
      return {
        kind: "goal-run",
        prompt: buildGoalContinuationPrompt(resumed),
        goal: resumed,
        notice: `Resumed goal (${resumed.goalId}): ${resumed.objective}`
      }
    }
    if (lower === "edit" || lower.startsWith("edit ")) {
      const nextObjective = rawArgs.slice(4).trim()
      if (nextObjective.length === 0) {
        return { kind: "output", text: "Usage: /goal edit <new objective>" }
      }
      const updated = goalStore.editObjective(nextObjective)
      if (!updated) {
        return {
          kind: "output",
          text: "No goal exists to edit. Start one with /goal <objective>."
        }
      }
      if (updated.status === "active") {
        ctx.enablePersistentMode()
        return {
          kind: "goal-run",
          prompt: buildGoalObjectiveUpdatedPrompt(updated),
          goal: updated,
          notice: `Updated goal objective: ${updated.objective}`
        }
      }
      return { kind: "output", text: `Updated goal objective: ${updated.objective}` }
    }

    let tokenBudget: number | undefined
    let objectiveText = rawArgs
    const budgetMatch = /^--budget\s+(\S+)\s+([\s\S]+)$/.exec(rawArgs)
    if (budgetMatch) {
      const parsedBudget = parseGoalBudget(budgetMatch[1])
      if (parsedBudget === undefined) {
        return {
          kind: "output",
          text: `Invalid goal token budget '${budgetMatch[1]}'. Example: /goal --budget 200k Fix failing tests`
        }
      }
      tokenBudget = parsedBudget
      objectiveText = (budgetMatch[2] ?? "").trim()
    }

    ctx.enablePersistentMode()
    const created = goalStore.createGoal(objectiveText, tokenBudget)
    const budgetSuffix =
      created.tokenBudget !== undefined
        ? ` · budget: ${created.tokenBudget.toLocaleString("en-US")} tok`
        : ""
    return {
      kind: "goal-run",
      prompt: `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`,
      goal: created,
      notice: `Goal started (${created.goalId}${budgetSuffix}): ${created.objective}`
    }
  },

  mcp: (args) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub) {
      return { kind: "mcp", action: "status", interactive: true }
    }
    if (sub === "status" || sub === "list") {
      return { kind: "mcp", action: "status", interactive: false }
    }
    if (sub === "connect" || sub === "reconnect") {
      return { kind: "mcp", action: "connect", target: parts[1] ?? "all" }
    }
    if (sub === "disconnect" || sub === "stop") {
      return { kind: "mcp", action: "disconnect", target: parts[1] ?? "all" }
    }
    if (sub === "refresh" || sub === "reload") {
      return { kind: "mcp", action: "refresh" }
    }
    return {
      kind: "output",
      text: "Usage: /mcp [status | connect <name|all> | disconnect <name|all> | refresh]"
    }
  },

  todos: (args, _raw, ctx) => {
    const store = ctx.getTodoStore()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: store.formatList(),
        ...(args.trim().length === 0 ? { openModal: "todos" as const } : {})
      }
    }
    if (sub === "clear" || sub === "reset") {
      const count = store.list().length
      store.clear()
      return {
        kind: "todos-overlay",
        action: "clear",
        text: count > 0 ? `Cleared ${count} session ${count === 1 ? "todo" : "todos"}.` : "No active todos to clear."
      }
    }
    if (sub === "show" || sub === "auto" || sub === "expand" || sub === "on") {
      return {
        kind: "todos-overlay",
        action: "show",
        text: "Todo overlay mode set to auto."
      }
    }
    if (sub === "compact" || sub === "collapse" || sub === "mini") {
      return {
        kind: "todos-overlay",
        action: "compact",
        text: "Todo overlay mode set to compact."
      }
    }
    if (sub === "hide" || sub === "off") {
      return {
        kind: "todos-overlay",
        action: "hide",
        text: "Todo overlay hidden (run /todos show to re-enable)."
      }
    }
    return {
      kind: "output",
      text: "Usage: /todos [clear | show | hide | compact]"
    }
  },

  tasks: (args, _raw, ctx) => {
    const runtime = ctx.getTaskRuntime()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: runtime.formatTaskList(),
        ...(args.trim().length === 0 ? { openModal: "tasks" as const } : {})
      }
    }
    if (sub === "tail" || sub === "log" || sub === "output") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /tasks tail <taskId>" }
      }
      const delta = runtime.readTaskOutputDelta(targetId)
      if (!delta) {
        return { kind: "output", text: `Unknown background task '${targetId}'.` }
      }
      const body =
        delta.content.trim().length > 0
          ? delta.content.trimEnd()
          : `(no new output since offset ${delta.offset}; status=${delta.status}, size=${delta.totalSize}B)`
      return {
        kind: "output",
        text: [`Task ${delta.taskId} [${delta.status}] (${delta.outputFile}):`, body].join("\n")
      }
    }
    if (sub === "stop" || sub === "kill" || sub === "cancel") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /tasks stop <taskId>" }
      }
      const existing = runtime.getTask(targetId)
      if (!existing) {
        return { kind: "output", text: `Unknown background task '${targetId}'.` }
      }
      Effect.runFork(runtime.stopTask(targetId).pipe(Effect.ignore))
      return {
        kind: "output",
        text: `Stopping background task ${existing.id} (${existing.kind}: ${existing.label}).`
      }
    }
    return {
      kind: "output",
      text: "Usage: /tasks [list | tail <taskId> | stop <taskId>]"
    }
  },

  cron: (args, _raw, ctx) => {
    const scheduler = ctx.getCronScheduler?.()
    if (!scheduler) {
      return { kind: "output", text: "Cron scheduler is not available in this session." }
    }
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return { kind: "output", text: scheduler.formatList() }
    }
    if (sub === "delete" || sub === "del" || sub === "rm" || sub === "remove") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /cron delete <id>" }
      }
      const res = scheduler.deleteTask(targetId)
      if (!res.ok || !res.deleted) {
        return { kind: "output", text: res.error ?? `Scheduled task '${targetId}' not found.` }
      }
      return {
        kind: "output",
        text: `Deleted scheduled ${res.deleted.scope} task ${res.deleted.id} (${res.deleted.expression}).`
      }
    }
    return {
      kind: "output",
      text: "Usage: /cron [list | delete <id>]"
    }
  },

  workflows: (args, _raw, ctx) => {
    const workflowsDir = ctx.getWorkflowsDir()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: formatWorkflowRunsList(listWorkflowRuns({ workflowsDir }))
      }
    }
    if (sub === "inspect" || sub === "show" || sub === "view") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /workflows inspect <runId>" }
      }
      const inspection = inspectWorkflowRun(targetId, { workflowsDir })
      if (!inspection) {
        return { kind: "output", text: `Workflow run '${targetId}' not found.` }
      }
      return { kind: "output", text: formatWorkflowRunInspection(inspection) }
    }
    if (sub.startsWith("wf_")) {
      const inspection = inspectWorkflowRun(parts[0]!.trim(), { workflowsDir })
      if (!inspection) {
        return { kind: "output", text: `Workflow run '${parts[0]}' not found.` }
      }
      return { kind: "output", text: formatWorkflowRunInspection(inspection) }
    }
    return {
      kind: "output",
      text: "Usage: /workflows [list | inspect <runId>]"
    }
  },

  ...(cloudCapabilities.cloudEnabled
    ? {
        decision: (args, _raw, ctx) => {
          const raw = args.trim()
          const parts = raw.length > 0 ? raw.split(/\s+/) : []
          const sub = (parts[0] ?? "status").toLowerCase()
          const decisionStore = ctx.getDecisionStore()
          if (sub === "status") {
            return {
              kind: "output",
              text: formatDecisionStatus(
                ctx.getDecisionSettings(),
                ctx.getLastDecisionEndpoint(),
                decisionStore.getReceipts()
              )
            }
          }
          if (sub === "on" || sub === "enable") {
            ctx.setDecisionSettings({ enabled: true })
            return { kind: "output", text: "Nemotron-3.5-Decision gate enabled." }
          }
          if (sub === "off" || sub === "disable") {
            ctx.setDecisionSettings({ enabled: false })
            return { kind: "output", text: "Nemotron-3.5-Decision gate disabled." }
          }
          if (sub === "layout") {
            const arg = (parts[1] ?? "").toLowerCase()
            if (arg === "accuracy" || arg === "state_sees_own_question") {
              ctx.setDecisionSettings({ layout: "state_sees_own_question" })
              return { kind: "output", text: "Decision layout set to accuracy (state_sees_own_question)." }
            }
            if (arg === "throughput" || arg === "packed" || arg === "state_sees_no_questions") {
              ctx.setDecisionSettings({ layout: "state_sees_no_questions" })
              return {
                kind: "output",
                text: "Decision layout set to throughput (state_sees_no_questions)."
              }
            }
            if (arg === "all" || arg === "state_sees_all_questions") {
              ctx.setDecisionSettings({ layout: "state_sees_all_questions" })
              return { kind: "output", text: "Decision layout set to all (state_sees_all_questions)." }
            }
            return { kind: "output", text: DECISION_USAGE }
          }
          if (sub === "url") {
            const targetUrl = parts[1]?.trim()
            if (!targetUrl) return { kind: "output", text: DECISION_USAGE }
            if (targetUrl.toLowerCase() === "clear" || targetUrl.toLowerCase() === "auto") {
              ctx.setDecisionSettings({ explicitBaseUrl: undefined })
              return { kind: "output", text: "Cleared explicit decision URL (will auto-discover)." }
            }
            try {
              assertLocalPsionicEndpointUrl(targetUrl, { context: "/decision url" })
            } catch (err) {
              return {
                kind: "output",
                text: err instanceof Error ? err.message : String(err)
              }
            }
            ctx.setDecisionSettings({ explicitBaseUrl: targetUrl })
            return { kind: "output", text: `Decision endpoint URL set to ${targetUrl}.` }
          }
          if (sub === "receipts") {
            const receipts = decisionStore.getReceipts()
            if (receipts.length === 0) {
              return { kind: "output", text: "No decision receipts recorded in this session yet." }
            }
            const lines = receipts
              .slice(-12)
              .map(
                (r) =>
                  `${r.id} · ${r.kind} -> ${r.verdict} (${r.fallback ? "fallback" : `${r.model} · ${r.layout} · ${Math.round(r.latencyMs)}ms`})`
              )
            return { kind: "output", text: lines.join("\n") }
          }
          if (sub === "trace") {
            return {
              kind: "output",
              text: formatPolicyTraceTable(decisionStore.getManifest(), decisionStore.getSpans())
            }
          }
          if (sub === "manifest") {
            return {
              kind: "output",
              text: formatPolicyManifestSummary(decisionStore.getManifest())
            }
          }
          return { kind: "output", text: DECISION_USAGE }
        }
      }
    : {}),

  permissions: (args, _raw, ctx) => {
    const target = args.trim()
    if (target.length === 0) {
      return {
        kind: "output",
        text: [
          `Permission mode: ${formatPermissionModeLabel(ctx.getPermissionMode())}`,
          formatPermissionRulesSummary(ctx.getPermissionRules()),
          "Usage: /permissions auto | ask | manual | acceptEdits | dontAsk | bypassPermissions   (alias: /perm, or /bypass to toggle)"
        ].join("\n"),
        openModal: "permissions"
      }
    }
    const parsedMode = parseAgentPermissionMode(target)
    if (parsedMode !== undefined) {
      ctx.setPermissionMode(parsedMode)
      const effective = ctx.getPermissionMode()
      return {
        kind: "permission-changed",
        mode: effective,
        text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
      }
    }
    return {
      kind: "output",
      text: `Invalid permission mode '${target}'. Use: /permissions auto | ask | manual | acceptEdits | dontAsk | bypassPermissions`
    }
  },

  bypass: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    const current = ctx.getPermissionMode()
    if (sub === "status") {
      return {
        kind: "output",
        text: `Bypass permissions is ${current === "bypassPermissions" ? "ON" : "OFF"} (current permission mode: ${formatPermissionModeLabel(current)}). Toggle with /bypass.`
      }
    }
    let desired: AgentPermissionMode
    if (sub.length === 0 || sub === "toggle") {
      desired = current === "bypassPermissions" ? "ask" : "bypassPermissions"
    } else if (sub === "on" || sub === "enable" || sub === "true" || sub === "1") {
      desired = "bypassPermissions"
    } else if (sub === "off" || sub === "disable" || sub === "false" || sub === "0") {
      desired = "ask"
    } else {
      return {
        kind: "output",
        text: `Invalid /bypass argument '${args.trim()}'. Usage: /bypass [on | off | status]`
      }
    }
    ctx.setPermissionMode(desired)
    const effective = ctx.getPermissionMode()
    return {
      kind: "permission-changed",
      mode: effective,
      text:
        effective === "bypassPermissions"
          ? `Bypass permissions ON (${formatPermissionModeLabel(effective)}). Run /bypass again to return to asking permissions.`
          : `Bypass permissions OFF (${formatPermissionModeLabel(effective)}). Run /bypass to re-enable.`
    }
  },

  hooks: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    if (sub.length === 0 || sub === "status" || sub === "list") {
      return {
        kind: "output",
        text: ctx.formatHooksStatus(),
        ...(sub.length === 0 ? { openModal: "hooks" as const } : {})
      }
    }
    if (sub === "reload") {
      const reloaded = ctx.reloadHooks()
      const fileNote =
        reloaded.loadedFiles.length > 0
          ? ` from ${reloaded.loadedFiles.join(", ")}`
          : ""
      return {
        kind: "output",
        text: `Reloaded hooks snapshot v${reloaded.version}: ${reloaded.previousCount} -> ${reloaded.nextCount} active hook${reloaded.nextCount === 1 ? "" : "s"}${fileNote}.`
      }
    }
    return {
      kind: "output",
      text: "Usage: /hooks [status|reload]"
    }
  },

  plugins: (args, _raw, ctx) => {
    const trimmed = args.trim()
    if (ctx.executePluginsCommand) {
      const res = ctx.executePluginsCommand(trimmed)
      return {
        kind: "output",
        text: res.text,
        ...(res.openModal ? { openModal: res.openModal } : {}),
        ...(res.modalArgs ? { modalArgs: res.modalArgs } : {})
      }
    }
    const chunks: Array<string> = []
    runPluginCli(
      trimmed.length === 0 ? ["plugin", "list"] : ["plugin", ...trimmed.split(/\s+/).filter(Boolean)],
      {
        cwd: ctx.cwd,
        ...(ctx.getHomeDir?.() ? { homeDir: ctx.getHomeDir() } : {}),
        writeStdout: (c) => chunks.push(c),
        writeStderr: (c) => chunks.push(c)
      }
    )
    return {
      kind: "output",
      text: chunks.join("").trim() || "No plugins installed.",
      ...(trimmed.length === 0 ? { openModal: "plugins" as const } : {})
    }
  },

  "plugin-studio": (args, rawInput, ctx) => {
    const syncOutcome = ctx.executeSyncStudioCommand?.(args)
    if (syncOutcome) {
      return {
        kind: "output",
        text: syncOutcome.text
      }
    }
    return {
      kind: "plugin-studio-draft",
      rawInput: rawInput.trim() || `/plugin-studio ${args}`.trim()
    }
  },

  checkpoint: (args) => {
    const label = args.trim()
    return { kind: "checkpoint-save", label: label.length > 0 ? label : undefined }
  },

  checkpoints: () => ({ kind: "checkpoint-list" }),

  rewind: (args, _raw, ctx) => {
    const cmd = parseRewindArgs(args)
    if (cmd.kind === "help") {
      return { kind: "output", text: REWIND_USAGE }
    }
    if (cmd.kind === "error") {
      return { kind: "output", text: cmd.message }
    }
    if (cmd.kind === "list") {
      return { kind: "output", text: ctx.getTurnSnapshots().formatTurnList(ctx.cwd) }
    }
    if (cmd.kind === "checkpoint") {
      return {
        kind: "checkpoint-undo",
        checkpointId: cmd.checkpointId,
        mode: cmd.mode
      }
    }
    if (
      ctx.getTurnSnapshots().count() === 0 &&
      !cmd.explicitTarget &&
      cmd.mode !== "conversation-only"
    ) {
      return { kind: "checkpoint-undo", checkpointId: undefined, mode: cmd.mode }
    }
    const res = ctx.rewind({ selector: cmd.selector, mode: cmd.mode })
    return {
      kind: "rewind",
      mode: res.mode,
      ok: res.ok,
      text: res.message,
      targetTurn: res.targetTurn,
      rewoundTurns: res.rewoundTurns,
      restoredFiles: res.restoredFiles,
      removedFiles: res.removedFiles
    }
  },

  skills: (_args, _raw, ctx) => ({
    kind: "output",
    text: formatSkillsAndCommandsList(ctx.getSkills(), ctx.getCustomCommands()),
    openModal: "skills"
  }),

  "output-style": (args, _raw, ctx) => {
    const styles = ctx.getOutputStyles?.() ?? []
    const active = ctx.getActiveOutputStyle?.() ?? "default"
    const target = args.trim()
    const lower = target.toLowerCase()
    if (lower.length === 0 || lower === "list" || lower === "status") {
      return {
        kind: "output",
        text: formatOutputStylesList(styles, active),
        ...(lower.length === 0
          ? {
              openModal: "output-style" as const,
              modalPayload: { styles, activeStyle: active }
            }
          : {})
      }
    }
    if (!ctx.setOutputStyle) {
      return { kind: "output", text: "Output style switching is not available in this session." }
    }
    const normalized = lower === "reset" || lower === "off" ? "default" : target
    const res = ctx.setOutputStyle(normalized)
    return { kind: "output", text: res.message }
  },

  memory: (args, _raw, ctx) => {
    const text = handleMemorySlashCommand(ctx.getMemoryStore(), args, ctx.getWorkspaceSessionId())
    const verb = args.trim().split(/\s+/)[0]?.toLowerCase() ?? ""
    if (verb === "remember" || verb === "revise" || verb === "forget") {
      ctx.refreshMemoryPromptSection?.()
    }
    return {
      kind: "output",
      text,
      ...(args.trim().length === 0 ? { openModal: "memory" as const } : {})
    }
  },

  codemode: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Code Mode (\`${EXECUTE_BATCH_TOOL_NAME}\`) is ${ctx.isCodeModeEnabled() ? "ON" : "OFF"}. Toggle with /codemode [on|off].`
      }
    }
    const next =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isCodeModeEnabled()
    ctx.setCodeModeEnabled(next)
    return {
      kind: "output",
      text: next
        ? `Code Mode enabled — programmatic \`${EXECUTE_BATCH_TOOL_NAME}\` is now registered (every inner tool call remains gated by session permissions).`
        : `Code Mode disabled — \`${EXECUTE_BATCH_TOOL_NAME}\` removed from active tools.`
    }
  },

  ...(isWorkspaceTrustFeatureEnabled() ? { trust: TRUST_COMMAND_HANDLER } : {}),

  context: (_args, _raw, ctx) => {
    const endpoint = ctx.getEndpoint()
    const report: ContextBreakdownReport = ctx.getContextBreakdown
      ? ctx.getContextBreakdown()
      : calculateContextBreakdown({
          contextWindowTokens: resolveModelContextWindowTokens(endpoint),
          model: endpoint.model,
          provider: endpoint.provider,
          toolDefinitions: ctx.getVisibleTools().map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
            origin: t.origin
          })),
          skills: ctx
            .getSkills()
            .filter((s) => s.enabled !== false)
            .map((s) => ({
              name: s.name,
              description: s.description
            })),
          messages: ctx.getEstimatedContextTokens()
        })
    return {
      kind: "output",
      text: formatContextBreakdownText(report),
      openModal: "context",
      modalPayload: report
    }
  },

  doctor: (args, _raw, ctx) => {
    const trimmed = args.trim()
    const tokens = trimmed.split(/\s+/).filter((t) => t.length > 0)
    const json = tokens.includes("--json")
    const verbose = tokens.includes("--verbose") || tokens.includes("-v")
    const cached = ctx.getLastDoctorReport?.()
    const run = () => executeDoctorSlashCommand(ctx, trimmed)
    if (cached) {
      return {
        kind: "output",
        text: formatDoctorReport(cached, { json, verbose }),
        openModal: "doctor",
        ...(trimmed.length > 0 ? { modalArgs: trimmed } : {}),
        modalPayload: { report: cached, json, verbose, run }
      }
    }
    return {
      kind: "output",
      text: `Local Psionic diagnostics ready for ${ctx.cwd}. Run async check via modal or 'psionic-code doctor${verbose ? " --verbose" : ""}${json ? " --json" : ""}'.`,
      openModal: "doctor",
      ...(trimmed.length > 0 ? { modalArgs: trimmed } : {}),
      modalPayload: { json, verbose, run }
    }
  },

  init: (args, _raw, ctx) => {
    const existingCandidates = ["AGENTS.md", "PSIONIC.md", "CLAUDE.md"]
    const found = existingCandidates.filter((name) => fs.existsSync(path.join(ctx.cwd, name)))
    const targetFile = found[0] ?? "AGENTS.md"
    const extraGuidance = args.trim()
    const actionClause =
      found.length > 0
        ? `Update the existing '${targetFile}' (found: ${found.join(", ")}) while preserving accurate team rules`
        : `Create a crisp, practical 'AGENTS.md' at the workspace root (${ctx.cwd})`
    const lines = [
      `Analyze this repository (${ctx.cwd}) and ${actionClause}.`,
      "Inspect package manifests, build scripts, test runners, linters, directory layout, and architectural conventions.",
      "Include concise sections for: Project Overview, Build/Test/Check Commands, Key Directory Layout, and Coding Conventions/Invariants.",
      ...(extraGuidance.length > 0 ? [`Additional focus: ${extraGuidance}`] : [])
    ]
    return {
      kind: "prompt",
      prompt: lines.join("\n")
    }
  },

  btw: (args) => {
    const question = args.trim()
    if (question.length === 0) {
      return {
        kind: "output",
        text: "Usage: /btw <question> — ask an ephemeral side question against current context without modifying conversation history.",
        openModal: "btw"
      }
    }
    return {
      kind: "output",
      text: `Ephemeral side question (/btw): ${question}`,
      openModal: "btw",
      modalArgs: question,
      modalPayload: { question }
    }
  },

  cost: (_args, _raw, ctx) => {
    const stats = ctx.getStats()
    const endpoint = ctx.getEndpoint()
    const totalTokens = stats.totalInputTokens + stats.totalOutputTokens
    const cachedTokens = ctx.getCachedInputTokens?.() ?? 0
    const cacheTracker = ctx.getPromptCacheTracker?.()
    const cacheSummary = cacheTracker?.getSummary()
    const cachePct =
      stats.totalInputTokens > 0
        ? `${((cachedTokens / stats.totalInputTokens) * 100).toFixed(1)}%`
        : "0.0%"
    const durationMs = ctx.getSessionDurationMs?.() ?? 0
    const loc = collectLocalGitLocDelta(ctx.cwd)
    const lines: Array<string> = [
      `Local session usage (${endpoint.model} · ${endpoint.provider}):`,
      `  Turns:         ${stats.turns}`,
      `  Input tokens:  ${stats.totalInputTokens.toLocaleString("en-US")}`,
      `  Output tokens: ${stats.totalOutputTokens.toLocaleString("en-US")}`,
      `  Total tokens:  ${totalTokens.toLocaleString("en-US")}`,
      `  Cache hits:    ${cachedTokens.toLocaleString("en-US")} cached input tok (${cachePct})${
        cacheSummary && cacheSummary.totalTurns > 0
          ? ` · ${cacheSummary.cacheHits}/${cacheSummary.totalTurns} prefix hits`
          : ""
      }`,
      `  Duration:      ${formatDurationCompact(durationMs)}`
    ]
    if (loc) {
      lines.push(
        `  Workspace LOC: +${loc.added} / -${loc.removed} across ${loc.files} modified file${loc.files === 1 ? "" : "s"}`
      )
    } else {
      lines.push("  Workspace LOC: unavailable (not a git checkout)")
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  files: (_args, _raw, ctx) => {
    const cache = ctx.getFileStateCache?.()
    if (!cache) {
      return {
        kind: "output",
        text: "No files tracked in this session yet."
      }
    }
    const entries = [...cache.values()].sort((a, b) => b.readAtMs - a.readAtMs)
    if (entries.length === 0) {
      return {
        kind: "output",
        text: "No files currently tracked in the session context cache."
      }
    }
    const lines: Array<string> = [
      `Tracked session files (${entries.length}):`
    ]
    for (const entry of entries) {
      const rel = path.isAbsolute(entry.path) ? path.relative(ctx.cwd, entry.path) : entry.path
      const displayPath = rel.length > 0 && !rel.startsWith("..") ? rel : entry.path
      const op = entry.lastOp ?? "read"
      const sizeStr =
        entry.lineCount !== undefined
          ? `${entry.lineCount} lines`
          : `${entry.byteLength.toLocaleString("en-US")} B`
      const stale = cache.isStaleOnDisk(entry.path) ? " [modified on disk]" : ""
      lines.push(`  • ${displayPath}  (${op} · ${sizeStr})${stale}`)
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  rename: (args, _raw, ctx) => {
    const trimmed = args.trim()
    if (trimmed.length === 0) {
      if (ctx.autoGenerateSessionName) {
        const autoTitle = ctx.autoGenerateSessionName()?.trim()
        if (autoTitle) {
          return {
            kind: "output",
            text: `Renamed session to "${autoTitle}".`
          }
        }
      }
      const current = ctx.getSessionName?.()
      return {
        kind: "output",
        text: current
          ? `Session name: ${current}\nUsage: /rename <new-name>  (or '/rename --clear' to unset)`
          : "Session has no custom name.\nUsage: /rename <new-name>  (or '/rename --clear' to unset)"
      }
    }
    if (!ctx.setSessionName) {
      return { kind: "output", text: "Session renaming is not available in this session." }
    }
    const lower = trimmed.toLowerCase()
    if (lower === "clear" || lower === "--clear" || lower === "reset" || lower === "--reset") {
      ctx.setSessionName(undefined)
      const transcriptWriter = ctx.getTranscript() as
        | (SessionTranscriptWriter & {
            readonly recordSessionRename?: ((name: string | undefined) => void) | undefined
          })
        | undefined
      transcriptWriter?.recordSessionRename?.(undefined)
      return { kind: "output", text: "Cleared custom session name." }
    }
    const updated = ctx.setSessionName(trimmed)
    const transcriptWriter = ctx.getTranscript() as
      | (SessionTranscriptWriter & {
          readonly recordSessionRename?: ((name: string | undefined) => void) | undefined
        })
      | undefined
    transcriptWriter?.recordSessionRename?.(updated ?? trimmed)
    return {
      kind: "output",
      text: `Renamed session to "${updated ?? trimmed}".`
    }
  },

  "add-dir": (args, _raw, ctx) => {
    const target = args.trim()
    if (target.length === 0) {
      const dirs = ctx.getAdditionalDirs?.() ?? []
      if (dirs.length === 0) {
        return {
          kind: "output",
          text: `Primary workspace: ${ctx.cwd}\nAdditional directories: (none)\nUsage: /add-dir <directory-path>`
        }
      }
      return {
        kind: "output",
        text: [
          `Primary workspace: ${ctx.cwd}`,
          `Additional directories (${dirs.length}):`,
          ...dirs.map((d) => `  • ${d}`),
          "Usage: /add-dir <directory-path>"
        ].join("\n")
      }
    }
    if (!ctx.addDirectory) {
      return { kind: "output", text: "Adding secondary workspace directories is not available in this session." }
    }
    const res = ctx.addDirectory(target)
    if (!res.ok) {
      return { kind: "output", text: res.error ?? `Failed to add directory '${target}'.` }
    }
    if (res.alreadyAdded) {
      return { kind: "output", text: `Directory already authorized: ${res.path}` }
    }
    return { kind: "output", text: `Authorized additional workspace directory: ${res.path}` }
  },

  copy: (args, _raw, ctx) => {
    const response = ctx.getLastAssistantResponse?.()
    if (!response || response.trim().length === 0) {
      return {
        kind: "output",
        text: "No assistant response available to copy yet.",
        openModal: "copy"
      }
    }
    const blocks = extractFencedCodeBlocks(response)
    const trimmed = args.trim()
    const lower = trimmed.toLowerCase()
    if (lower === "code" && blocks.length > 0) {
      const first = blocks[0]!
      return {
        kind: "output",
        text: `Ready to copy code block #1 (${first.language}, ${first.lineCount} lines, ${first.content.length} chars).`,
        openModal: "copy",
        modalArgs: trimmed,
        modalPayload: { response, codeBlocks: blocks, selectedBlockIndex: 0 }
      }
    }
    const numericIdx = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : Number.NaN
    if (Number.isInteger(numericIdx) && numericIdx >= 1 && numericIdx <= blocks.length) {
      const picked = blocks[numericIdx - 1]!
      return {
        kind: "output",
        text: `Ready to copy code block #${picked.index} (${picked.language}, ${picked.lineCount} lines, ${picked.content.length} chars).`,
        openModal: "copy",
        modalArgs: trimmed,
        modalPayload: { response, codeBlocks: blocks, selectedBlockIndex: numericIdx - 1 }
      }
    }
    return {
      kind: "output",
      text: `Ready to copy last assistant response (${response.length} chars${
        blocks.length > 0 ? `, ${blocks.length} fenced code block${blocks.length === 1 ? "" : "s"}` : ""
      }).`,
      openModal: "copy",
      ...(trimmed.length > 0 ? { modalArgs: trimmed } : {}),
      modalPayload: { response, codeBlocks: blocks }
    }
  },

  keybindings: (args, _raw, ctx) => {
    const homeDir = ctx.getHomeDir?.() ?? os.homedir()
    const filePath = resolveKeybindingsFilePath(homeDir)
    const sub = args.trim().toLowerCase()
    if (sub === "path") {
      return {
        kind: "output",
        text: filePath
      }
    }
    if (sub === "init" || sub === "scaffold") {
      if (fs.existsSync(filePath)) {
        return {
          kind: "output",
          text: `Keybindings file already exists at ${filePath}.`,
          openModal: "keybindings",
          modalPayload: { filePath, existed: true }
        }
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(filePath, getDefaultKeybindingsTemplate(), { encoding: "utf8", mode: 0o600 })
      return {
        kind: "output",
        text: `Created keybindings template at ${filePath}.`,
        openModal: "keybindings",
        modalPayload: { filePath, created: true }
      }
    }
    const loaded = loadUserKeybindings(homeDir)
    const exists = loaded.exists
    const lines: Array<string> = [
      `Keybindings file: ${filePath} (${exists ? "present" : "not created yet — run '/keybindings init' to scaffold"})`,
      `Custom bindings:  ${loaded.overrides.length}`,
      ...(loaded.warnings.length > 0
        ? [
            `Warnings (${loaded.warnings.length}):`,
            ...loaded.warnings.slice(0, 6).map((w) => `  ! ${w.message}`)
          ]
        : ["Status:           OK (no keybinding conflicts)"])
    ]
    return {
      kind: "output",
      text: lines.join("\n"),
      openModal: "keybindings",
      modalPayload: {
        filePath,
        exists,
        bindingCount: loaded.overrides.length,
        warnings: loaded.warnings
      }
    }
  },

  team: (args, _raw, ctx) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase() ?? ""
    const homeDir = ctx.getHomeDir?.()
    const teamsRootDir = ctx.getTeamManager?.()?.mailbox.teamsDir
    const teamPathOptions = {
      homeDir,
      ...(teamsRootDir ? { teamsRootDir } : {})
    }
    if (sub === "create" && parts[1]) {
      try {
        const created = createLocalTeamConfig(
          {
            name: parts[1],
            description: parts.slice(2).join(" ") || undefined
          },
          teamPathOptions
        )
        return {
          kind: "output",
          text: `Created team '${created.config.name}' (${created.configPath}).`
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        return {
          kind: "output",
          text: `Failed to create team: ${detail}`
        }
      }
    }
    const teams = listLocalTeams(teamPathOptions)
    const dagTasks = ctx.getTaskDagStore?.().list() ?? []
    const lines: Array<string> = [
      `Teams (${teams.length} local team${teams.length === 1 ? "" : "s"}, ${dagTasks.length} DAG task${dagTasks.length === 1 ? "" : "s"}):`
    ]
    if (teams.length === 0) {
      lines.push("  (no local teams — create one with /team create <name> or the team_create tool)")
    } else {
      for (const team of teams) {
        lines.push(
          `  • ${team.name} (${team.members.length} member${team.members.length === 1 ? "" : "s"})${team.description ? ` — ${team.description}` : ""}`
        )
      }
    }
    return {
      kind: "output",
      text: lines.join("\n"),
      ...(sub.length === 0 ? { openModal: "team" as const } : {})
    }
  },

  stats: (_args, _raw, ctx) => {
    const report = aggregateLocalStats({
      homeDir: ctx.getHomeDir?.()
    })
    return {
      kind: "output",
      text: buildStatsModalSummaryText(report),
      openModal: "stats",
      modalPayload: report
    }
  },

  "terminal-setup": () => {
    const envInfo = detectTerminalEnvironment()
    const lines = [
      `Terminal detected: ${envInfo.displayName} (${envInfo.id})`,
      `Kitty keyboard:    ${envInfo.supportsKittyKeyboard ? "supported" : "fallback"}`,
      `Truecolor / OSC 8: ${envInfo.supportsTruecolor ? "truecolor" : "256/16"} · OSC 8 ${envInfo.supportsOsc8 ? "supported" : "limited"}`,
      `Platform:          ${process.platform}`,
      "Open in TUI to run the interactive /terminal-setup configuration wizard."
    ]
    return {
      kind: "output",
      text: lines.join("\n"),
      openModal: "terminal-setup",
      modalPayload: envInfo
    }
  },

  version: (_args, _raw, ctx) => {
    const ep = ctx.getEndpoint()
    const bunGlobal = (globalThis as unknown as { readonly Bun?: { readonly version?: string } }).Bun
    const runtime =
      typeof bunGlobal?.version === "string"
        ? `Bun ${bunGlobal.version}`
        : `Node ${process.versions.node}`
    const profile =
      typeof __PSIONIC_BUILD_PROFILE__ !== "undefined" && __PSIONIC_BUILD_PROFILE__
        ? __PSIONIC_BUILD_PROFILE__
        : "local-psionic"
    return {
      kind: "output",
      text: [
        `${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `Profile:  ${profile}`,
        `Runtime:  ${runtime} (${process.platform}/${process.arch})`,
        `Model:    ${ep.model} (${ep.provider})`
      ].join("\n")
    }
  },

  "release-notes": () => {
    const lines = [
      `Psionic Code v${PSIONIC_CODE_VERSION} — What's New`,
      "────────────────────────────────────────",
      "Highlights:",
      "  • v0.2 RC Closure Pack (RC-01..RC-12) — hardened shell AST security, deferred built-in tool discovery with 0 MCP servers, settingsCascade + 7 lifecycle hooks + speculative/mid-turn compaction, headless --json-schema, 8-preset --theme, live /config /permissions /agents /hooks /tasks /tui classic, /undo ghost-turn rewind, Ctrl+Z suspend, and Ctrl+X Ctrl+F global search.",
      "  • PQ4A + DFlash2 Only (Required) — 100% Local Psionic PQ4A inference on 127.0.0.1:8093 with DFlash2 speculative decoding; Inkling, Decision-8B, and all other non-PQ4A models removed from v0.2.",
      "  • Full Coding-Agent Tool Surface & Session Continuity — restored agent (subagents), webfetch, websearch, and todowrite/todoread on the KV-cache-stable 12-tool PQ4A wire surface, persisted headless -p transcripts for export latest / --continue / --fork-session / --session-id, and removed the 3s non-TTY stdin wait on -p prompts.",
      "  • Reliable TUI & CLI Runtime — fixed TUI exit hangs on /exit & Ctrl+C x2, added Ctrl+D empty-composer exit, fixed live footer ctx % meter (system prompt + tools + observed tokens + effective window), and fixed ACP stdio EOF request draining.",
      "  • Cross-Platform Terminal Polish — replaced 24 Linux missing-font tofu glyphs, fixed WelcomeCard live model updates, and added automatic post-tool malformed XML tool-call recovery.",
      "  • Interactive Modals — 3-tab /config, /model effort slider, 5-tab /permissions, /tasks, /diff, /copy, /resume, /context 10x10 grid, /doctor, ? shortcut overlay, /btw, /mcp, /hooks, /agents, /skills, /memory, /team, /export, /stats, /terminal-setup.",
      "  • Local Productivity — Task DAG board, Jupyter notebook tools, bundled skills, and shell completions."
    ]
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  feedback: (args, _raw, ctx) => {
    const summary = args.trim()
    const ep = ctx.getEndpoint()
    const stats = ctx.getStats()
    const title = encodeURIComponent(
      summary.length > 0 ? `[psionic-code] ${summary}` : "[psionic-code] Feedback / Bug Report"
    )
    const body = encodeURIComponent(
      [
        "### Summary",
        summary.length > 0 ? summary : "(describe the issue or feedback here)",
        "",
        "### Local Environment (Redacted — Zero Telemetry Sent)",
        `- Version: ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `- Platform: ${process.platform} (${process.arch})`,
        `- Model: ${ep.model} (${ep.provider})`,
        `- Turns in session: ${stats.turns}`,
        `- Permission mode: ${ctx.getPermissionMode()}`
      ].join("\n")
    )
    const issueUrl = `https://github.com/OpenAgentsInc/openagents/issues/new?title=${title}&body=${body}`
    return {
      kind: "output",
      text: [
        "Local Feedback & Bug Report (zero automatic telemetry sent):",
        `  Version:    ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `  Platform:   ${process.platform}/${process.arch}`,
        `  Model:      ${ep.model} (${ep.provider})`,
        ...(summary.length > 0 ? [`  Summary:    ${summary}`] : []),
        "",
        `Open GitHub issue: ${issueUrl}`
      ].join("\n")
    }
  },

  color: (args, _raw, ctx) => {
    const target = args.trim().toLowerCase()
    const current = ctx.getSessionColor?.() ?? "default"
    if (target.length === 0 || target === "list" || target === "status") {
      return {
        kind: "output",
        text: [
          `Session accent color: ${current}`,
          `Available: ${ALLOWED_SESSION_COLORS.join(", ")}`,
          "Usage: /color <default|cyan|violet|emerald|amber|rose|blue>"
        ].join("\n"),
        ...(target.length === 0 ? { openModal: "color" as const } : {}),
        modalPayload: { current, options: ALLOWED_SESSION_COLORS }
      }
    }
    if ((ALLOWED_SESSION_COLORS as ReadonlyArray<string>).includes(target)) {
      const next = (ctx.setSessionColor?.(target as SessionAccentColor) ?? target) as SessionAccentColor
      return {
        kind: "output",
        text: `Session accent color set to '${next}'.`,
        modalPayload: { current: next, options: ALLOWED_SESSION_COLORS }
      }
    }
    return {
      kind: "output",
      text: `Invalid color '${target}'. Allowed: ${ALLOWED_SESSION_COLORS.join(", ")}.`
    }
  },

  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
  __PSIONIC_FEATURE_WALLET__ &&
  walletCapabilities.walletEnabled
    ? {
        wallet: (args: string) =>
          walletCapabilities.handleSlashCommand(args) ?? {
            kind: "output" as const,
            text: ""
          }
      }
    : {}),

  continue: (args) => {
    const trimmed = args.trim()
    return {
      kind: "prompt",
      prompt:
        trimmed.length > 0
          ? `Continue from the previous checkpoint with a fresh watchdog budget: ${trimmed}`
          : "Continue from the previous checkpoint with a fresh watchdog budget: pivot past the repeating failure and take the next concrete edit or targeted check."
    }
  },

  ...(cloudCapabilities.remoteEnabled
    ? {
        "remote-control": (args: string, _raw: string, ctx: CommandSessionAdapter): SlashActionResult =>
          executeRemoteControlSlashCommand(args, ctx)
      }
    : {})
}

export function commandDescriptorToAutocomplete(
  descriptor: CommandDescriptor
): SlashCommandDescriptor {
  return {
    name: descriptor.name,
    ...(descriptor.argumentHint ? { argsHint: descriptor.argumentHint } : {}),
    description: descriptor.description,
    ...(descriptor.aliases && descriptor.aliases.length > 0 ? { aliases: descriptor.aliases } : {}),
    ...(descriptor.submitImmediately === true ? { submitImmediately: true } : {})
  }
}

export class CommandRegistry {
  private readonly entries: Array<RegisteredCommand> = []
  private readonly byKey = new Map<string, RegisteredCommand>()
  private readonly knownNames = new Set<string>()
  private readonly disabledSkillNames = new Map<string, string>()
  private readonly modalHandlers = new Map<string, CommandModalDispatcher>()

  constructor(options: {
    readonly builtins?: ReadonlyArray<CommandDescriptor> | undefined
    readonly excludedBuiltins?: ReadonlySet<string> | undefined
    readonly customCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
    readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
    readonly modalHandlers?: ReadonlyMap<string, CommandModalDispatcher> | undefined
  } = {}) {
    if (options.modalHandlers) {
      for (const [id, handler] of options.modalHandlers) {
        this.modalHandlers.set(id, handler)
      }
    }
    const builtins = options.builtins ?? BUILTIN_COMMANDS
    for (const descriptor of builtins) {
      if (options.excludedBuiltins?.has(descriptor.name)) continue
      const handler =
        BUILTIN_COMMAND_HANDLERS[descriptor.name] ??
        (descriptor.name === "trust" ? TRUST_COMMAND_HANDLER : undefined) ??
        (descriptor.name === "voice" ? VOICE_COMMAND_HANDLER : undefined)
      if (!handler) {
        throw new Error(`Missing built-in command handler for '/${descriptor.name}'`)
      }
      this.register({
        descriptor,
        source: "builtin",
        execute: handler
      })
    }
    if (!options.builtins && isWorkspaceTrustFeatureEnabled() && !this.byKey.has("trust")) {
      this.register({
        descriptor: TRUST_COMMAND_DESCRIPTOR,
        source: "builtin",
        execute: TRUST_COMMAND_HANDLER
      })
    }
    if (!options.builtins && !this.byKey.has("voice")) {
      this.register({
        descriptor: VOICE_COMMAND_DESCRIPTOR,
        source: "builtin",
        execute: VOICE_COMMAND_HANDLER
      })
    }

    for (const cmd of options.customCommands ?? []) {
      const key = cmd.name.toLowerCase()
      if (this.byKey.has(key)) continue
      const scopeTag = `custom:${cmd.scope}`
      this.register({
        descriptor: {
          name: cmd.name,
          kind: "prompt",
          description: `${cmd.description} [${scopeTag}]`,
          argumentHint: cmd.argumentHint ?? "[args]"
        },
        source: "custom",
        execute: (args) => {
          const expanded = expandCustomCommandPrompt(cmd, args)
          return expanded
            ? { kind: "prompt", prompt: expanded }
            : { kind: "output", text: `Custom command '/${cmd.name}' could not be loaded.` }
        }
      })
    }

    this.registerSkills(options.skills ?? [])
  }

  private registerSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void {
    for (const skill of skills) {
      if (skill.userInvocable === false) continue
      const key = skill.name.toLowerCase()
      if (this.byKey.has(key)) continue
      if (skill.enabled === false) {
        if (!this.disabledSkillNames.has(key)) {
          this.disabledSkillNames.set(key, skill.name)
        }
        continue
      }
      this.disabledSkillNames.delete(key)
      const scopeTag = `skill:${skill.scope}`
      const forkSuffix = skill.context === "fork" ? " · fork" : ""
      const summary = skill.description || skill.sidecar?.interface?.shortDescription || skill.name
      this.register({
        descriptor: {
          name: skill.name,
          kind: "prompt",
          description: `${summary.slice(0, 64)} [${scopeTag}${forkSuffix}]`,
          argumentHint: skill.argumentHint ?? "[prompt]"
        },
        source: "skill",
        execute: (args, _raw, ctx) => {
          const liveDisabled =
            skill.enabled === false ||
            ctx.getSkills?.().find((s) => s.name.toLowerCase() === key)?.enabled === false
          if (liveDisabled) {
            return {
              kind: "output",
              text: `Skill '/${skill.name}' is disabled in settings. Run /skills to enable it.`
            }
          }
          const body = readSkillBody(skill)
          // Never execute `!` inline shell commands synchronously inside `commandRegistry` without
          // `PreSkillShellCommand` + Layer 4 shell safety; defer `!` expansion to Effect preflight / `runForkedSkill`.
          const expanded = expandSkillPrompt(skill, args, {
            trustedWorkspace: false,
            cwd: ctx.cwd
          })
          if (!expanded || !body) {
            return { kind: "output", text: `Skill '/${skill.name}' could not be loaded.` }
          }
          ctx.recordInvokedSkill?.(skill, body, "slash")
          if (skill.context === "fork") {
            return {
              kind: "skill-fork",
              skillName: skill.name,
              args,
              prompt: expanded,
              skill
            }
          }
          return { kind: "prompt", prompt: expanded }
        }
      })
    }
  }

  /**
   * Atomically refresh registered slash skills in-place (excluding `enabled === false`
   * skills from slash registration & autocomplete while tracking disabled names for
   * clear user feedback) without restarting the session.
   */
  setSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void {
    const retained = this.entries.filter((entry) => entry.source !== "skill")
    this.entries.length = 0
    this.byKey.clear()
    this.knownNames.clear()
    this.disabledSkillNames.clear()
    for (const entry of retained) {
      this.register(entry)
    }
    this.registerSkills(skills)
  }

  isSkillDisabled(name: string): boolean {
    return this.disabledSkillNames.has(name.trim().toLowerCase())
  }

  private register(entry: RegisteredCommand): void {
    this.entries.push(entry)
    const canonicalKey = entry.descriptor.name.toLowerCase()
    this.byKey.set(canonicalKey, entry)
    this.knownNames.add(canonicalKey)
    if (entry.descriptor.aliases) {
      for (const alias of entry.descriptor.aliases) {
        const aliasKey = alias.toLowerCase()
        if (!this.byKey.has(aliasKey)) {
          this.byKey.set(aliasKey, entry)
        }
        this.knownNames.add(aliasKey)
      }
    }
  }

  listEntries(): ReadonlyArray<RegisteredCommand> {
    return this.entries
  }

  listDescriptors(): ReadonlyArray<CommandDescriptor> {
    return this.entries.map((e) => e.descriptor)
  }

  listBuiltinDescriptors(): ReadonlyArray<CommandDescriptor> {
    return this.entries.filter((e) => e.source === "builtin").map((e) => e.descriptor)
  }

  toAutocompleteDescriptors(): ReadonlyArray<SlashCommandDescriptor> {
    return this.entries.map((e) => commandDescriptorToAutocomplete(e.descriptor))
  }

  getKnownCommandNames(): ReadonlySet<string> {
    return this.knownNames
  }

  resolve(name: string): RegisteredCommand | undefined {
    return this.byKey.get(name.trim().toLowerCase())
  }

  formatHelp(): string {
    const lines: Array<string> = ["Available commands:"]
    const builtins = this.entries.filter((e) => e.source === "builtin")
    for (const entry of builtins) {
      const d = entry.descriptor
      const hint = d.argumentHint ? ` ${d.argumentHint}` : ""
      const label = `/${d.name}${hint}`.padEnd(24, " ")
      const aliasSuffix =
        d.aliases && d.aliases.length > 0
          ? ` (alias: ${d.aliases.map((a) => `/${a}`).join(", ")})`
          : ""
      lines.push(`  ${label} ${d.description}${aliasSuffix}`)
    }
    const dynamic = this.entries.filter((e) => e.source !== "builtin")
    if (dynamic.length > 0) {
      lines.push("")
      lines.push("Custom commands & skills:")
      for (const entry of dynamic) {
        const d = entry.descriptor
        const label = `/${d.name}`.padEnd(24, " ")
        lines.push(`  ${label} ${d.description}`)
      }
    }
    return lines.join("\n")
  }

  registerModalHandler(
    modalId: CommandModalId | string,
    handler: CommandModalDispatcher
  ): () => void {
    const key = modalId.trim().toLowerCase()
    this.modalHandlers.set(key, handler)
    return () => {
      if (this.modalHandlers.get(key) === handler) {
        this.modalHandlers.delete(key)
      }
    }
  }

  unregisterModalHandler(modalId: CommandModalId | string): boolean {
    return this.modalHandlers.delete(modalId.trim().toLowerCase())
  }

  hasModalHandler(modalId: CommandModalId | string): boolean {
    const key = modalId.trim().toLowerCase()
    return this.modalHandlers.has(key) || this.modalHandlers.has("*")
  }

  listRegisteredModals(): ReadonlyArray<string> {
    return [...this.modalHandlers.keys()]
  }

  getModalHandlersSnapshot(): ReadonlyMap<string, CommandModalDispatcher> {
    return new Map(this.modalHandlers)
  }

  dispatch(rawInput: string, ctx: CommandSessionAdapter): SlashActionResult {
    const parsed = parseSlashCommand(rawInput, {
      knownCommandNames: this.knownNames
    })
    if (!parsed) {
      if (isPluginStudioWorkflowTrigger(rawInput)) {
        return { kind: "plugin-studio-draft", rawInput: rawInput.trim() }
      }
      return { kind: "prompt", prompt: rawInput.trim() }
    }
    const entry = this.resolve(parsed.name)
    if (!entry) {
      const disabledSkillName =
        this.disabledSkillNames.get(parsed.name) ??
        ctx
          .getSkills?.()
          .find((s) => s.name.toLowerCase() === parsed.name && s.enabled === false)?.name
      if (disabledSkillName) {
        return {
          kind: "output",
          text: `Skill '/${disabledSkillName}' is disabled in settings. Run /skills to enable it.`
        }
      }
      return {
        kind: "output",
        text: `Unknown command '/${parsed.name}'. Type /help for available commands.`
      }
    }
    const result = entry.execute(parsed.args, rawInput, ctx, this)
    const modalId =
      "openModal" in result && result.openModal
        ? result.openModal
        : parsed.args.length === 0 && entry.descriptor.modal
          ? entry.descriptor.modal
          : undefined
    if (modalId) {
      const normalizedId = modalId.toLowerCase()
      const dispatcher = this.modalHandlers.get(normalizedId) ?? this.modalHandlers.get("*")
      if (dispatcher) {
        const intercepted = dispatcher(
          {
            modalId: normalizedId,
            commandName: entry.descriptor.name,
            args: parsed.args,
            rawInput,
            payload: result.kind === "output" ? result.modalPayload : undefined
          },
          ctx
        )
        if (intercepted) {
          return intercepted
        }
      }
    }
    return result
  }
}
