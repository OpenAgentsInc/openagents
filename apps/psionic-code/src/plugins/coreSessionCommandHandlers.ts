/**
 * Plugin-Owned Slash Command Handlers — Part A (`ZC-05`, `#14972`).
 *
 * Extracted from `chat/commandRegistry.ts` so every non-kernel slash command is contributed
 * by its owning `psionic/*` plugin rather than hardcoded in the host kernel.
 */
/**
 * Plugin-Owned Slash Command Handlers — Part A (`ZC-05`, `#14972`).
 *
 * Extracted from `chat/commandRegistry.ts` so every non-kernel slash command is contributed
 * by its owning `psionic/*` plugin rather than hardcoded in the host kernel.
 */
import { execFileSync } from "node:child_process"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import { tbenchCapabilities } from "#capabilities/tbench"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import { formatCustomAgentProfilesSection } from "../agents/customProfiles.ts"
import { CloudEndpointBlockedError } from "../runtime/localInferenceGuard.ts"
import { isExperimentalMistral5NanoEnabled, isExperimentalMuseGlimmerEnabled } from "../features.ts"
import {
  formatDoctorReport,
  runDoctorChecks,
  type DoctorReport,
  type RunDoctorChecksOptions
} from "../modes/doctorCli.ts"
import {
  formatHostMemoryStatusLine,
  inspectHostMemoryStatusSnapshot
} from "../runtime/hostMemoryGuard.ts"
import { executeVoiceSlashCommand } from "../modes/voiceCommands.ts"
import { executeNotesSlashCommand } from "../chat/contextNotes.ts"
import { parseExportArgs } from "../chat/atif.ts"
import { formatGoalStatusLabel } from "../chat/goalMode.ts"
import {
  discoverInstalledLocalPsionicModels,
  ensureZeratulStackReady,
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
  type PsionicHealthGenerateResult,
  type PsionicServerInfo
} from "../chat/localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "../chat/preferences.ts"
import { formatPermissionModeLabel, parseAgentPermissionMode } from "../chat/permissions.ts"
import {
  ReasoningEffortProfile,
  buildOpenAgentsCloudEndpoint,
  clearSessionCacheTelemetry,
  getSessionCacheTelemetry,
  isCloudPq4aModelId,
  isOpenAgentsFullCatalogAdmin,
  isPubliclyVisibleModelOption,
  isSupportedLocalMistral5NanoModel,
  isSupportedLocalModel,
  isSupportedLocalMuseGlimmerModel,
  isSupportedLocalZeratulModel,
  matchCatalogModel,
  OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
  optionToEndpoint,
  PSIONIC_ZERATUL_MODEL_ID,
  PSIONIC_ZERATUL_PICKER_LABEL,
  resolveKnownCloudModel,
  type SessionCacheTelemetrySnapshot
} from "../chat/provider.ts"
import { resolveSubagentEndpoint } from "../chat/subagent.ts"
import { getOrCreateTuiJarvisExecutor } from "../tui/uiJarvisTuiExecutor.ts"
import {
  formatDayToDayProfileStatusText,
  readLocalDayToDayState,
  writeLocalDayToDayState
} from "../tui/daemonZeratulClient.ts"
import {
  EXPECTED_ZEALOT_CARTRIDGE_COUNT,
  countVerifiedDiskCartridges
} from "../tui/zeratulDiagnostics.ts"
import {
  formatDayToDayProfileLabel,
  isValidDayToDayProfileInput,
  normalizeDayToDayProfileName
} from "../tui/zeratulHud.ts"
import type {
  CommandHandler,
  CommandSessionAdapter,
  ExtractedCodeBlock,
  ParsedStatusSlashArgs,
  SlashActionResult
} from "../chat/commands/types.ts"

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
    out.push(`Capabilities: ${enabledFlags.length > 0 ? enabledFlags.join(", ") : "none"}`)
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
    `Model:       ${ep.model}${ep.executionStrategy ? ` (${ep.executionStrategy})` : ""}`,
    `Subagents:   ${subModel ? `${subModel}` : `inherit (${ep.model})`}${subEffort ? ` · effort: ${subEffort}` : ""}`,
    `Effort:      ${ctx.getReasoningEffort()}`,
    `Catalog:     ${ctx.getCatalog().length} chat model(s) (/model)`,
    `Messages:    ${ctx.getHistoryLength()}`,
    `Memory:      ${formatHostMemoryStatusLine(inspectHostMemoryStatusSnapshot())}`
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
  if (!probedInfo && ep.provider !== "openagents") {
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
    healthGenerate = ctx.getLastHealthGenerate?.() ?? getCachedPsionicHealthGenerate(ep.baseUrl)
  }

  return {
    text: formatStatusReportText(ctx, { serverInfo: probedInfo, healthGenerate }),
    ...(probedInfo !== undefined ? { serverInfo: probedInfo } : {}),
    ...(healthGenerate !== undefined ? { healthGenerate } : {})
  }
}

export function formatDurationCompact(durationMs: number): string {
  const totalSec = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function collectLocalGitLocDelta(cwd: string):
  | {
      readonly added: number
      readonly removed: number
      readonly files: number
    }
  | undefined {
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

export const VOICE_COMMAND_HANDLER: CommandHandler = (args, _raw, ctx) => {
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
      text: ctx.startRemoteControl?.() ?? "Remote control bridge is not available in this session."
    }
  }
  if (sub === "stop" || sub === "off" || sub === "disable") {
    return {
      kind: "output",
      text: ctx.stopRemoteControl?.() ?? "Remote control bridge is not available in this session."
    }
  }
  return {
    kind: "output",
    text: "Usage: /remote-control [status|start|pair|stop]"
  }
}

export const TRUST_COMMAND_HANDLER: CommandHandler = (args, _raw, ctx) => {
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

export const SESSION_AND_SURFACE_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> = {
  help: (_args, _raw, _ctx, registry) => ({
    kind: "output",
    text: registry.formatHelp(),
    openModal: "help"
  }),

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
        const modalTarget =
          matched.id === PSIONIC_ZERATUL_MODEL_ID ? "local/pq4a" : matched.id
        return {
          kind: "output",
          text: `Model '${matched.id}' is not installed on disk yet. Opening /models to download or resume…`,
          openModal: "models",
          modalArgs: modalTarget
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
      if (isSupportedLocalZeratulModel(nextEndpoint.model)) {
        void ensureZeratulStackReady({ homeDir: ctx.getHomeDir?.() }).catch(() => undefined)
      }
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
      const wantZeratul = isSupportedLocalZeratulModel(args)
      const canonicalTarget = isSupportedLocalMistral5NanoModel(args)
        ? "local/mistral-5-nano"
        : isSupportedLocalMuseGlimmerModel(args)
          ? "local/muse-glimmer-1.5"
          : "local/pq4a"
      const diskInstalled = discoverInstalledLocalPsionicModels(ctx.getHomeDir?.()).find(
        (spec) => spec.id === canonicalTarget
      )
      if (diskInstalled) {
        const providerName = wantZeratul
          ? "psionic-local"
          : localPsionicProviderName(diskInstalled.kind)
        const targetUrl = `http://127.0.0.1:${diskInstalled.port}/v1`
        if (wantZeratul) {
          void ensureZeratulStackReady({ homeDir: ctx.getHomeDir?.() }).catch(() => undefined)
        }
        return {
          kind: "boot-local-psionic",
          option: {
            id: wantZeratul ? PSIONIC_ZERATUL_MODEL_ID : diskInstalled.id,
            label: wantZeratul ? PSIONIC_ZERATUL_PICKER_LABEL : diskInstalled.label,
            provider: providerName,
            protocol: "openai",
            baseUrl: targetUrl,
            ...(wantZeratul ? { executionStrategy: "zeratul-crafted" as const } : {}),
            status: "local-installed",
            localPsionic: diskInstalled
          },
          spec: diskInstalled
        }
      }
      return {
        kind: "output",
        text: `Model '${wantZeratul ? PSIONIC_ZERATUL_MODEL_ID : canonicalTarget}' is not installed on disk yet. Opening /models to download or resume…`,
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

  agent: (args, raw, ctx, registry) => {
    const trimmed = args.trim()
    const lower = trimmed.toLowerCase()
    if (lower === "jarvis" || lower.startsWith("jarvis ")) {
      const subArgs = trimmed.slice("jarvis".length).trim()
      const exec = getOrCreateTuiJarvisExecutor(ctx.cwd, { persistDocsToDisk: true })
      return {
        kind: "output",
        text: exec.handleSlashSubcommandSync(subArgs)
      }
    }
    if (lower.length === 0 || lower === "status") {
      const ep = ctx.getEndpoint()
      const diskInfo = countVerifiedDiskCartridges(ctx.getHomeDir?.())
      const strategy =
        ep.executionStrategy ?? (isSupportedLocalZeratulModel(ep.model) ? "zeratul-crafted" : "kv-append")
      const dayToDay = readLocalDayToDayState({ homeDir: ctx.getHomeDir?.() })
      return {
        kind: "output",
        text: [
          `Active primary target: ${ep.model} (${ep.provider} · strategy=${strategy})`,
          `Zealot System One:     ${diskInfo.count > 0 ? `verified (${diskInfo.count}/${EXPECTED_ZEALOT_CARTRIDGE_COUNT} ZCT1 cartridges on disk)` : `missing [${diskInfo.missingItems.join(", ")}]`}`,
          `Day-to-Day Profile:    ${formatDayToDayProfileLabel(dayToDay.profile)} (cap $${dayToDay.budgetUsd.toFixed(2)} GA)`,
          "Usage: /agent zeratul | /agent pq4a | /agent status  (or press Shift+Tab to cycle)"
        ].join("\n")
      }
    }
    const curEp = ctx.getEndpoint()
    if (lower === "zeratul" || lower === "psionic/zeratul" || lower === "agent/zeratul") {
      if (isCloudPq4aModelId(curEp.model)) {
        void ensureZeratulStackReady({ homeDir: ctx.getHomeDir?.() }).catch(() => undefined)
        const nextEndpoint = { ...curEp, executionStrategy: "zeratul-crafted" as const }
        ctx.setEndpoint(nextEndpoint)
        return {
          kind: "output",
          text: `Activated Zeratul crafted strategy on ${nextEndpoint.model} (${nextEndpoint.provider} · strategy=zeratul-crafted).`,
          switchedEndpoint: nextEndpoint
        }
      }
      if (cloudCapabilities.cloudEnabled && ctx.getMode() === "cloud") {
        const cloudAuth = ctx.getCloudAuth()
        if (cloudAuth) {
          void ensureZeratulStackReady({ homeDir: ctx.getHomeDir?.() }).catch(() => undefined)
          const nextEndpoint = {
            ...buildOpenAgentsCloudEndpoint(cloudAuth, OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID),
            executionStrategy: "zeratul-crafted" as const
          }
          ctx.setEndpoint(nextEndpoint)
          return {
            kind: "output",
            text: `Activated Zeratul on Confidential PQ4A (${nextEndpoint.model} · ${nextEndpoint.provider} · strategy=zeratul-crafted).`,
            switchedEndpoint: nextEndpoint
          }
        }
      }
    }
    if ((lower === "pq4a" || lower === "raw") && isCloudPq4aModelId(curEp.model)) {
      const nextEndpoint = { ...curEp, executionStrategy: "kv-append" as const }
      ctx.setEndpoint(nextEndpoint)
      return {
        kind: "output",
        text: `Switched ${nextEndpoint.model} to raw PQ4A transcript strategy (${nextEndpoint.provider} · strategy=kv-append).`,
        switchedEndpoint: nextEndpoint
      }
    }
    const targetModel =
      lower === "zeratul" || lower === "psionic/zeratul" || lower === "agent/zeratul"
        ? PSIONIC_ZERATUL_MODEL_ID
        : lower === "pq4a" || lower === "local/pq4a" || lower === "raw"
          ? "local/pq4a"
          : trimmed
    return SESSION_AND_SURFACE_COMMAND_HANDLERS.model!(targetModel, raw, ctx, registry)
  },

  profile: (args, _raw, ctx) => {
    const trimmed = args.trim().toLowerCase()
    const homeDir = ctx.getHomeDir?.()
    if (trimmed.length === 0 || trimmed === "status") {
      const cur = readLocalDayToDayState({ homeDir })
      return { kind: "output", text: formatDayToDayProfileStatusText(cur) }
    }
    if (!isValidDayToDayProfileInput(trimmed)) {
      return {
        kind: "output",
        text: "Usage: /profile <frugal|balanced|max-speed|status>"
      }
    }
    const nextProfile = normalizeDayToDayProfileName(trimmed)
    const updated = writeLocalDayToDayState({ profile: nextProfile }, { homeDir })
    return {
      kind: "output",
      text: `Day-to-Day profile switched to ${formatDayToDayProfileLabel(updated.profile)} (cap $${updated.budgetUsd.toFixed(2)} GA).`
    }
  },

  analysis: (args) => {
    const trimmed = args.trim()
    return {
      kind: "output",
      text: "",
      openModal: "analysis",
      ...(trimmed.length > 0 ? { modalArgs: trimmed } : {})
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
      lines.push(
        "    Run `/models` in TUI or `psionic-code models upgrade` to upgrade in background."
      )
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

    let serverInfo = ctx.getServerInfo?.() ?? getCachedPsionicServerInfo(ep.baseUrl)?.info
    let healthGenerate = parsed.check
      ? undefined
      : (ctx.getLastHealthGenerate?.() ?? getCachedPsionicHealthGenerate(ep.baseUrl))

    if (parsed.check) {
      if (!serverInfo && ep.provider !== "openagents") {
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
      ctx
        .getTodoStore()
        .list()
        .map((t) => ({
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
      lines.push(
        `Retractions:     ${telemetry.numRetractions.toLocaleString("en-US")}${lastSuffix}`
      )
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
          ctx.getTraceSellerHost?.()?.executeTraceSellerSlashSync(args) ?? {
            kind: "output" as const,
            text: "Trace Seller is only available in top-level sessions."
          },
        "sell-traces": (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeSellTracesSlashSync(args) ?? {
            kind: "output" as const,
            text: "Trace Seller is only available in top-level sessions."
          },
        dave: (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeDaveSlashSync(args) ?? {
            kind: "output" as const,
            text: "Dave Trace Broker is only available in top-level sessions."
          },
        broker: (args: string, _raw: string, ctx: CommandSessionAdapter) =>
          ctx.getTraceSellerHost?.()?.executeDaveSlashSync(args) ?? {
            kind: "output" as const,
            text: "Dave Trace Broker is only available in top-level sessions."
          }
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
  }
}
