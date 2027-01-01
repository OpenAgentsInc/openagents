/**
 * Zeratul v0 Shared Turn Controller (`controller.ts`).
 *
 * Stateful per-session / per-turn orchestrator inside `PsionicEngine` consumed by both
 * direct `TurnLoopService` turns (`buildInnerTurnStream`) and `ChatSession`'s
 * `sessionTurnDriver` so every OpenAgents surface (TUI, `-p`, `acp`, daemon, Desktop)
 * executes the identical Zeratul System One + PQ4A architecture.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import { ZEALOT_GATE_96M_Q8_V1_MODEL_ID } from "../../providers/systemOneDecision.ts"
import {
  ensureZeratulStackReady,
  getCachedZeratulZealotBaseUrl,
  inspectZeratulZealotStackOnDisk
} from "../../sidecars/zeratulZealotStack.ts"
import {
  getDefaultFenixWasiCartridgeRouter,
  runSpeculativeFenixBranches,
  type FenixCartridgeRouteRequest,
  type FenixExecReceiptV1,
  type FenixWasiRunResult,
  type RunSpeculativeFenixBranchesInput,
  type RunSpeculativeFenixBranchesResult
} from "../../fenix/index.ts"
import type { FileStateCache } from "../../tools/fileStateCache.ts"
import type { ToolWireDefinition as WireToolDefinition } from "../../tools/workspaceTools.ts"
import type { ChatMessage, WireToolChoice } from "../providers/index.ts"
import {
  runConformalActionGateForRoundEffect,
  type ConformalActionGateDecision,
  type ZeratulActionZone
} from "./actionGate.ts"
import {
  compileZeratulRoundContext,
  DAYTODAY_FIRST_PARTY_TOOL_NAMES,
  isDayToDayPluginToolName,
  LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS,
  ON_DEMAND_PLUGIN_TOOL_NAME,
  type CompiledZeratulRoundContext
} from "./contextCompiler.ts"
import {
  collapseWhitespace,
  extractBashWrittenTargetsForFlagSec as extractBashWrittenTargetsForFlagSecImpl,
  extractFilePathsFromText,
  extractXmlTagInner,
  isAsciiDigit,
  isExploratoryZeroMatchBashCommand,
  splitLines,
  stripBacktickSpans,
  stripLeadingAppPrefix,
  stripLeadingDotSlash,
  stripXmlTagBlocks
} from "./textAndShellSyntax.ts"

function stripDesktopSandboxEnvelope(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.toLowerCase().startsWith("[active fenix repo sandbox:")) return trimmed
  const close = trimmed.indexOf("]")
  if (close < 0) return trimmed
  let inner = trimmed.slice(close + 1).trimStart()
  if (inner.toLowerCase().startsWith("user request:")) {
    inner = inner.slice("user request:".length).trimStart()
  }
  return inner.length > 0 ? inner : trimmed
}

function derivePriorTurnSummaryFromAppendMessages(
  messages?: ReadonlyArray<ChatMessage> | undefined
): string | undefined {
  if (!messages || messages.length === 0) return undefined
  const nonSystem = messages.filter(
    (m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim().length > 0
  )
  // Exclude the trailing active user prompt of the current turn
  const prior =
    nonSystem.length > 0 && nonSystem[nonSystem.length - 1]?.role === "user"
      ? nonSystem.slice(0, -1)
      : nonSystem
  if (prior.length === 0) return undefined
  const recent = prior.slice(-4)
  // Find the latest prior user message so follow-ups like "go" / "do it" retain full prior instructions
  let latestUserIdx = -1
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (recent[i]?.role === "user") {
      latestUserIdx = i
      break
    }
  }
  const parts = recent.map((m, idx) => {
    const rawContent = m.role === "user" ? stripDesktopSandboxEnvelope(m.content) : m.content
    const clean = collapseWhitespace(rawContent)
    const perMsgLimit = idx === latestUserIdx ? 1_400 : 320
    const clipped =
      clean.length > perMsgLimit ? `${clean.slice(0, perMsgLimit - 3)}...` : clean
    return `${m.role === "user" ? "User" : "Zeratul"}: ${clipped}`
  })
  const joined = parts.join(" | ")
  return joined.length > 2_400 ? `${joined.slice(0, 2_397)}...` : joined
}
import {
  NO_TOOL_INTENT_MAX_NUDGES_PER_TURN,
  NO_TOOL_INTENT_NUDGE_DIRECTIVE,
  detectIncompleteActionAnnouncement,
  hasUnnegatedImperativeEditVerb
} from "./controllerGates.ts"
import { ZeratulPromptGate } from "./promptGate.ts"
import {
  S1_PREFETCH_MAX_BYTES, S1_PREFETCH_MAX_FILES, S1_PREFETCH_MAX_LINES, S1_PREFETCH_SCORE_THRESHOLD,
  discoverTrackedWorkspaceCandidates, isNoisyBuildOrErrorLogCommand, prefetchHighConfidenceWorkspaceFiles,
  pruneToolOutputWithRlmEffect, rankWorkspaceFilesWithRlmEffect
} from "./rlmRuntime.ts"
export { S1_PREFETCH_MAX_BYTES, S1_PREFETCH_MAX_FILES, S1_PREFETCH_MAX_LINES, S1_PREFETCH_SCORE_THRESHOLD }
import { buildZeratulStackPin, type ZeratulStackPin } from "./stackPin.ts"
import {
  auditDiffSecurityEffect,
  formatVerifyPrunedStdoutSnippet,
  isVerificationShellCommand,
  isWorkspaceMutationGoal,
  scrubEscalationBriefingEffect,
  triageDayToDayAgyRouteEffect,
  triageRoundRouteEffect,
  verifyTurnCompletionEffect,
  type ZeratulRouteDecision,
  type ZeratulVerifyVerdict
} from "./systemOneClient.ts"
import {
  evaluateDayToDayProfileGate,
  type DayToDayProfileName
} from "./daytodayProfile.ts"
import type { RunBudgetBand } from "../../harness/runBudgetLedger.ts"
import {
  buildScrubbedZeratulTelemetryFrame,
  formatZeratulStatusSummary,
  type ZeratulLatencyBreakdown,
  type ZeratulTelemetryFrame,
  type ZeratulTelemetryOutcome
} from "./telemetry.ts"
import {
  ZeratulWorkingMemory,
  detectMaskedVerificationCommand,
  extractProseChecklistForBrief,
  isBlindGrepBashCommand,
  isEnvironmentOrScratchPrepBash,
  isHomogeneousBinaryOrDataAssetPath,
  isReadOnlyBashCommand,
  type ZeratulFlagSecFinding
} from "./workingMemory.ts"

export function extractBashWrittenTargetsForFlagSec(command: string): ReadonlyArray<string> {
  return extractBashWrittenTargetsForFlagSecImpl(command)
}

export const ZERATUL_CANONICAL_MODEL_ID = "psionic/zeratul" as const
export const ZERATUL_MODEL_ALIASES = [
  "psionic/zeratul",
  "zeratul",
  "agent/zeratul",
  "local/zeratul"
] as const

export function isZeratulModelIdentifier(modelId: string | undefined | null): boolean {
  if (!modelId) return false
  const lower = modelId.trim().toLowerCase()
  return (
    lower === "psionic/zeratul" ||
    lower === "zeratul" ||
    lower === "agent/zeratul" ||
    lower === "local/zeratul"
  )
}

const sessionWorkingMemories = new Map<string, ZeratulWorkingMemory>()
const sessionLatestTelemetry = new Map<string, ZeratulTelemetryFrame>()
const sessionLatestStatusSummary = new Map<string, string>()

export function getOrCreateSessionZeratulMemory(sessionId: string): ZeratulWorkingMemory {
  let mem = sessionWorkingMemories.get(sessionId)
  if (!mem) {
    mem = new ZeratulWorkingMemory()
    sessionWorkingMemories.set(sessionId, mem)
    if (sessionWorkingMemories.size > 128) {
      const oldestKey = sessionWorkingMemories.keys().next().value
      if (oldestKey !== undefined && oldestKey !== sessionId) {
        sessionWorkingMemories.delete(oldestKey)
      }
    }
  }
  return mem
}

export function clearSessionZeratulMemory(sessionId: string): void {
  sessionWorkingMemories.delete(sessionId)
  sessionLatestTelemetry.delete(sessionId)
  sessionLatestStatusSummary.delete(sessionId)
}

export function recordSessionZeratulTelemetry(
  sessionId: string,
  frame: ZeratulTelemetryFrame
): void {
  sessionLatestTelemetry.set(sessionId, frame)
}

export function getLatestSessionZeratulTelemetry(
  sessionId: string
): ZeratulTelemetryFrame | undefined {
  return sessionLatestTelemetry.get(sessionId)
}

export function recordSessionZeratulStatusSummary(
  sessionId: string,
  summary: string
): void {
  sessionLatestStatusSummary.set(sessionId, summary)
}

export function getLatestSessionZeratulStatusSummary(
  sessionId: string
): string | undefined {
  return sessionLatestStatusSummary.get(sessionId)
}

const TOOL_ARGS_JSON_SCHEMA = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

function parseToolArgsRecord(rawArgs: string | undefined): Record<string, unknown> {
  if (!rawArgs) return {}
  const opt = Schema.decodeUnknownOption(TOOL_ARGS_JSON_SCHEMA)(rawArgs)
  return Option.isSome(opt) ? opt.value : {}
}

function readStringField(
  obj: Record<string, unknown>,
  keys: ReadonlyArray<string>
): string | undefined {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

function readNumberField(
  obj: Record<string, unknown>,
  keys: ReadonlyArray<string>
): number | undefined {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "number" && Number.isFinite(v)) return v
  }
  return undefined
}

function parseSignedIntAfterPrefix(text: string, prefix: string): number | undefined {
  const lower = text.toLowerCase()
  const idx = lower.indexOf(prefix)
  if (idx < 0) return undefined
  let pos = idx + prefix.length
  while (pos < text.length && (text[pos] === " " || text[pos] === ":" || text[pos] === "=")) pos += 1
  const start = pos
  if (text[pos] === "-") pos += 1
  while (pos < text.length && isAsciiDigit(text.charCodeAt(pos))) pos += 1
  if (pos === start || (pos === start + 1 && text[start] === "-")) return undefined
  const code = Number.parseInt(text.slice(start, pos), 10)
  return Number.isFinite(code) ? code : undefined
}

function parseExitCodeFromBashOutput(output: string, ok: boolean): number {
  const trimmed = output.trimStart()
  if (trimmed.toLowerCase().startsWith("[container ")) {
    const close = trimmed.indexOf("]")
    if (close > 0) {
      const parsed = parseSignedIntAfterPrefix(trimmed.slice(close + 1), "exit ")
      if (parsed !== undefined) return parsed
    }
  }
  for (const marker of ["exit code", "exited with", "exit status"]) {
    const parsed = parseSignedIntAfterPrefix(output, marker)
    if (parsed !== undefined) return parsed
  }
  return ok ? 0 : 1
}

function resolveWorkspaceOrContainerRelativePath(
  targetPath: string,
  cwd: string | undefined
): { readonly relPath: string; readonly absCandidate: string | undefined } {
  const trimmed = targetPath.trim()
  if (!cwd) {
    return { relPath: stripLeadingAppPrefix(trimmed), absCandidate: undefined }
  }
  const resolvedRoot = path.resolve(cwd)
  if (path.isAbsolute(trimmed)) {
    if (trimmed.startsWith(`${resolvedRoot}${path.sep}`) || trimmed === resolvedRoot) {
      const rel = path.relative(resolvedRoot, trimmed) || "."
      return { relPath: rel, absCandidate: trimmed }
    }
    if (trimmed.startsWith("/app/")) {
      const rel = trimmed.slice("/app/".length)
      const abs = path.resolve(resolvedRoot, rel)
      return {
        relPath: rel,
        absCandidate: abs.startsWith(resolvedRoot) ? abs : undefined
      }
    }
    return { relPath: trimmed, absCandidate: undefined }
  }
  const abs = path.resolve(resolvedRoot, trimmed)
  return {
    relPath: stripLeadingDotSlash(trimmed),
    absCandidate: abs.startsWith(resolvedRoot) ? abs : undefined
  }
}

export interface Q4c1DroppedRouteMassObservation {
  readonly prefillMean: number
  readonly prefillP95: number
  readonly earlyThinkMean: number
  readonly maxLayer: number
  readonly active?: boolean | undefined
}

export interface Q4c1RoundRoutingObservation {
  readonly activeCartridgeId?: string | undefined
  readonly droppedRouteMass?: Q4c1DroppedRouteMassObservation | undefined
  readonly stopReason?: string | undefined
  readonly abortedLocalTokens?: number | undefined
}

export interface ZeratulProactiveEscalationDecision {
  readonly trigger:
    | "proactive_daytoday_neon"
    | "proactive_daytoday_carbon"
    | "deep_frontier_route"
    | "zero_edit_stagnation"
    | "post_edit_stagnation"
    | "verification_or_readonly_stall"
    | "repeated_verify_rejects"
    | "horizon_thrash"
    | "q4c1_empty_shelf"
    | "q4c1_repeat_loop_abort"
  readonly reason: string
  readonly scrubbedBrief: string
  readonly latencyMs: number
  readonly recommendedTier?: "neon" | "carbon" | undefined
  readonly recommendedEffort?: "low" | "medium" | "high" | undefined
}

export type DayToDayEscalationClass = "local_fast" | "neon_standard" | "carbon_deep"

const WORKSPACE_ROOT_PREFIXES: ReadonlyArray<string> = [
  "apps/",
  "packages/",
  "docs/",
  "evals/",
  "runtime/",
  "protocols/",
  "vendor/"
]


function countStructuredListLines(text: string): number {
  let count = 0
  for (const rawLine of splitLines(text)) {
    const line = rawLine.trimStart()
    if (line.startsWith("- ") || line.startsWith("* ")) {
      count += 1
      continue
    }
    let j = 0
    while (j < line.length && isAsciiDigit(line.charCodeAt(j))) j += 1
    if (j > 0 && (line[j] === "." || line[j] === ")") && line[j + 1] === " ") {
      count += 1
    }
  }
  return count
}

/**
 * Offline structural fallback when `oa.zealot.route-agy.v2` (`:8094`) is unavailable (`#15161`).
 * Zero regexes and zero benchmark phrasing heuristics — live Day-to-Day routing runs through
 * `triageDayToDayAgyRouteEffect` + `DecisionSettingsArtifactV1`.
 */
export function classifyDayToDayEscalationTarget(objective: string): DayToDayEscalationClass {
  const trimmed = objective.trim()
  if (trimmed.length === 0) return "local_fast"
  const lower = trimmed.toLowerCase()
  const proseLower = stripBacktickSpans(trimmed).toLowerCase()

  const isTeamworkOrAuthority =
    lower.startsWith("/teamwork") ||
    proseLower.includes("#authority") ||
    proseLower.includes("coax mutate")

  if (
    DAYTODAY_FIRST_PARTY_TOOL_NAMES.some((name) => lower.includes(name)) &&
    !isTeamworkOrAuthority
  ) {
    return "local_fast"
  }
  if (isTeamworkOrAuthority) {
    return "carbon_deep"
  }

  const mentionedFiles = extractFilePathsFromText(trimmed)
  const workspacePaths = mentionedFiles.filter((p) =>
    WORKSPACE_ROOT_PREFIXES.some((prefix) => p.startsWith(prefix))
  )
  const listCount = countStructuredListLines(trimmed)
  if (
    workspacePaths.length >= 2 ||
    (workspacePaths.length >= 1 && mentionedFiles.length >= 2) ||
    (listCount >= 3 && trimmed.length >= 260)
  ) {
    return "neon_standard"
  }
  return "local_fast"
}

export interface ZeratulRoundPreparation {
  readonly compiled: CompiledZeratulRoundContext
  readonly selectedTools: ReadonlyArray<WireToolDefinition>
  readonly toolChoice?: WireToolChoice | undefined
  readonly actionGate?: ConformalActionGateDecision | undefined
  readonly routeDecision: ZeratulRouteDecision
  readonly statusSummary: string
  readonly s1LatencyMs: number
  readonly s1PrefetchMs?: number | undefined
  readonly prefetchedFiles?: ReadonlyArray<string> | undefined
  readonly fallback: boolean
}

export interface ZeratulControllerInit {
  readonly sessionId: string
  readonly turnId: string
  readonly turnNumber: number
  readonly prompt: string
  readonly memory: ZeratulWorkingMemory
  readonly fileStateCache?: FileStateCache | undefined
  readonly cwd?: string | undefined
  readonly displayCwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly explicitZealotEndpoint?: DecisionEndpoint | undefined
  readonly autoBootZealot?: boolean | undefined
  readonly maxCraftedTokens?: number | undefined
  readonly executorInfo?: {
    readonly modelId?: string | undefined
    readonly variantId?: string | undefined
    readonly loraSha256?: string | undefined
    readonly dflashReady?: boolean | undefined
    readonly backend?: string | undefined
  } | undefined
}

export class ZeratulTurnController {
  readonly memory: ZeratulWorkingMemory
  readonly promptGate: ZeratulPromptGate
  private readonly init: ZeratulControllerInit
  private readonly startedAtMs: number = performance.now()
  private readonly turnDateIso: string = new Date().toISOString().slice(0, 10)
  private resolvedEndpoint: DecisionEndpoint | undefined
  private stackPin: ZeratulStackPin
  private downloadInFlight = false
  private candidateSweepDone = false
  private lastRoundHadTools = true
  private turnHadWorkspaceTools = false
  private postS2VerifyChecks = 0
  private postS2VerifyRejects = 0

  private routeMs = 0
  private actionMs = 0
  private evidenceMs = 0
  private s1PrefetchMs = 0
  private prefetchedFiles: ReadonlyArray<string> = []
  private metaAttnMs = 0
  private flagSecMs = 0
  private verifyMs = 0
  private zealotCalls = 0
  private lastActionZone: ZeratulActionZone | undefined
  private lastLockedTool: string | undefined
  private lastCraftedTokens = 0
  private maxRoundCraftedTokens = 0
  private totalSavedTokensVsAppend = 0
  private verifyRejects = 0
  private selftestRejects = 0
  private noToolIntentNudges = 0
  private duplicateProbesBlockedThisTurn = 0
  private system2Escalations = 0
  private localTokensUsed = 0
  private cloudUsdUsed = 0
  private q4c1AbortedLocalGenerations = 0
  private q4c1AbortedLocalTokens = 0
  private latestQ4c1Observation: Q4c1RoundRoutingObservation | undefined
  private directReadOnlySpecialistAnswer: string | undefined
  private readonly fenixExecReceipts: Array<FenixExecReceiptV1> = []
  private turnStartEditEpoch: number
  private turnStartSolutionEditEpoch: number

  constructor(init: ZeratulControllerInit) {
    this.init = init
    this.memory = init.memory
    this.memory.updateGoalFromTurnPrompt(init.prompt)
    this.promptGate = new ZeratulPromptGate(this.memory.getGoalSpec().objective || init.prompt)
    this.turnStartEditEpoch = this.memory.getEditEpoch()
    this.turnStartSolutionEditEpoch = this.memory.getSolutionEditEpoch()
    this.resolvedEndpoint = init.explicitZealotEndpoint
    const disk = inspectZeratulZealotStackOnDisk({
      homeDir: init.homeDir,
      env: init.env
    })
    this.stackPin = buildZeratulStackPin({
      disk,
      serverLive: Boolean(init.explicitZealotEndpoint),
      executor: init.executorInfo
    })
  }

  private resolveZealotEndpointEffect(): Effect.Effect<DecisionEndpoint | undefined> {
    const self = this
    return Effect.gen(function* () {
      if (self.resolvedEndpoint) return self.resolvedEndpoint

      const cachedUrl = getCachedZeratulZealotBaseUrl()
      if (cachedUrl) {
        self.resolvedEndpoint = {
          baseUrl: cachedUrl,
          model: ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
          backend: "metal",
          source: "local"
        }
        const disk = inspectZeratulZealotStackOnDisk({
          homeDir: self.init.homeDir,
          env: self.init.env
        })
        self.stackPin = buildZeratulStackPin({
          disk,
          serverLive: true,
          downloadInFlight: self.downloadInFlight,
          executor: self.init.executorInfo
        })
        return self.resolvedEndpoint
      }

      if (self.init.autoBootZealot === false) {
        return undefined
      }

      const execModelLower = (self.init.executorInfo?.modelId ?? "").trim().toLowerCase()
      const execBackendLower = (self.init.executorInfo?.backend ?? "").trim().toLowerCase()
      const isCloudExecutor =
        execBackendLower === "openagents" ||
        execBackendLower === "cloud" ||
        execModelLower.startsWith("openagents/") ||
        execModelLower.startsWith("confidential/")
      const metalHeavyLockHeld = fs.existsSync("/tmp/psionic-metal-heavy.lock")
      const shouldBlockForLocalZealot =
        self.init.fetchImpl === undefined && !isCloudExecutor && !metalHeavyLockHeld

      if (self.init.fetchImpl === undefined && isCloudExecutor && !metalHeavyLockHeld) {
        void ensureZeratulStackReady({
          homeDir: self.init.homeDir,
          env: self.init.env,
          autoDownload: true,
          autoSpawnServer: true
        }).catch(() => undefined)
      }

      const ready = yield* Effect.promise(() =>
        ensureZeratulStackReady({
          homeDir: self.init.homeDir,
          env: self.init.env,
          fetchImpl: self.init.fetchImpl,
          autoDownload: shouldBlockForLocalZealot,
          autoSpawnServer: shouldBlockForLocalZealot,
          startupTimeoutMs: shouldBlockForLocalZealot ? undefined : 120
        })
      )
      self.downloadInFlight = ready.downloadInFlight
      self.stackPin = buildZeratulStackPin({
        disk: ready.disk,
        serverLive: Boolean(ready.baseUrl),
        downloadInFlight: ready.downloadInFlight,
        executor: self.init.executorInfo
      })
      if (ready.baseUrl) {
        self.resolvedEndpoint = {
          baseUrl: ready.baseUrl,
          model: ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
          backend: "metal",
          source: "local"
        }
      }
      return self.resolvedEndpoint
    })
  }

  prepareRoundEffect(input: {
    readonly roundIndex: number
    readonly baseSystemInstruction?: string | undefined
    readonly availableTools: ReadonlyArray<WireToolDefinition>
    readonly appendEquivalentMessages?: ReadonlyArray<ChatMessage> | undefined
    readonly priorTurnTailSummary?: string | undefined
  }): Effect.Effect<ZeratulRoundPreparation> {
    const self = this
    return Effect.gen(function* () {
      const endpoint = yield* self.resolveZealotEndpointEffect()
      const goalSpec = self.memory.getGoalSpec()
      const latestVer = self.memory.getLatestVerification()
      const workingMemorySummary = self.memory.formatRouteStateSummary({
        roundIndex: input.roundIndex,
        system2Escalations: self.system2Escalations
      })
      const consecutiveReadOnlyRounds = self.memory.getConsecutiveReadOnlyRounds()

      // Round 0: run bounded workspace Evidence ranking concurrently with S1 route triage
      // (skip completely in Bare/weights-only mode when 0 workspace tools are enabled)
      const hasWorkspaceTools = input.availableTools.some(
        (t) => t.name !== ON_DEMAND_PLUGIN_TOOL_NAME
      )
      if (hasWorkspaceTools) self.turnHadWorkspaceTools = true
      const evidenceEffect = Effect.gen(function* () {
        let evidenceLatencyMs = 0
        if (!self.candidateSweepDone && self.init.cwd && hasWorkspaceTools) {
          self.candidateSweepDone = true
          const prefetchT0 = performance.now()
          const candidates = discoverTrackedWorkspaceCandidates(
            self.init.cwd,
            goalSpec.objective,
            goalSpec.targetFiles,
            16
          )
          if (candidates.length > 0) {
            const ranked = yield* rankWorkspaceFilesWithRlmEffect({
              goal: goalSpec.objective,
              candidates,
              endpoint,
              fetchImpl: self.init.fetchImpl
            })
            self.memory.recordEvidenceScores(ranked.entries)
            self.memory.setRound0WorkspaceIndex(ranked.entries.slice(0, 8).map((e) => e.path))
            evidenceLatencyMs = ranked.latencyMs
            self.evidenceMs += ranked.latencyMs
            if (endpoint) self.zealotCalls += 1

            self.prefetchedFiles = prefetchHighConfidenceWorkspaceFiles({
              cwd: self.init.cwd,
              targetFiles: goalSpec.targetFiles,
              rankedEntries: ranked.entries,
              memory: self.memory,
              fileStateCache: self.init.fileStateCache
            })
            self.s1PrefetchMs = Number((performance.now() - prefetchT0).toFixed(2))
          }
        }
        return evidenceLatencyMs
      })

      const routeEffect = triageRoundRouteEffect({
        prompt: goalSpec.objective,
        workingMemorySummary,
        consecutiveReadOnlyRounds,
        hasFailedVerification: Boolean(latestVer && !latestVer.passed),
        roundsExecuted: input.roundIndex,
        endpoint,
        fetchImpl: self.init.fetchImpl
      })

      const [roundEvidenceMs, routeDecision] = yield* Effect.all(
        [evidenceEffect, routeEffect],
        { concurrency: "unbounded" }
      )
      self.routeMs += routeDecision.latencyMs
      if (routeDecision.source !== "layer1") {
        self.zealotCalls += 1
      }

      const execBackendLower = (self.init.executorInfo?.backend ?? "").trim().toLowerCase()
      const execModelLower = (self.init.executorInfo?.modelId ?? "").trim().toLowerCase()
      const isCloudExec = execBackendLower === "openagents" || execBackendLower === "cloud" || execModelLower.startsWith("openagents/") || execModelLower.startsWith("confidential/")
      const actionGate = yield* runConformalActionGateForRoundEffect({
        endpoint, memory: self.memory, availableTools: input.availableTools, route: routeDecision.route,
        roundIndex: input.roundIndex, workingMemorySummary, consecutiveReadOnlyRounds,
        hasFailedVerification: Boolean(latestVer && !latestVer.passed),
        allowPathEnumGrounding: !isCloudExec, fetchImpl: self.init.fetchImpl
      })
      const isMutationGoalForGate =
        self.memory.getEditEpoch() > 0 ||
        self.promptGate.hasActiveContract() ||
        isWorkspaceMutationGoal({ goalPrompt: goalSpec.objective, targetFiles: goalSpec.targetFiles })
      const readOnlySynthesisFallback =
        !isCloudExec &&
        actionGate.zone === "fallback_phase" &&
        !isMutationGoalForGate &&
        consecutiveReadOnlyRounds >= 2 &&
        self.memory.listCachedFiles().length >= 4 &&
        self.memory.getPendingVerifyDirective() === undefined
      const effectiveActionGate = readOnlySynthesisFallback
        ? { ...actionGate, zone: "zone1_answer" as const, tools: [], toolChoice: "none" as const }
        : actionGate
      self.actionMs += effectiveActionGate.latencyMs
      self.lastActionZone = effectiveActionGate.zone
      if (effectiveActionGate.lockedToolName) self.lastLockedTool = effectiveActionGate.lockedToolName
      if (effectiveActionGate.source === "cartridge") self.zealotCalls += 1
      const selectedTools = effectiveActionGate.tools
      self.lastRoundHadTools = selectedTools.some((t) => t.name !== ON_DEMAND_PLUGIN_TOOL_NAME)

      const effectivePriorTurnSummary =
        input.priorTurnTailSummary ??
        derivePriorTurnSummaryFromAppendMessages(input.appendEquivalentMessages)

      const activePluginToolNames = selectedTools
        .map((t) => t.name)
        .filter((name) => isDayToDayPluginToolName(name))

      const compiled = compileZeratulRoundContext({
        memory: self.memory,
        promptGate: self.promptGate,
        cwd: self.init.displayCwd ?? self.init.cwd,
        nowDateIso: self.turnDateIso,
        baseSystemInstruction: input.baseSystemInstruction,
        route: routeDecision.route,
        roundIndex: input.roundIndex,
        maxCraftedTokens:
          self.init.maxCraftedTokens ??
          (!isCloudExec ? LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS : undefined),
        appendEquivalentMessages: input.appendEquivalentMessages,
        priorTurnTailSummary: effectivePriorTurnSummary,
        activePluginToolNames,
        selectedToolNames: selectedTools.map((t) => t.name),
        availableToolCount: input.availableTools.length
      })

      self.lastCraftedTokens = compiled.craftedContextTokens
      self.maxRoundCraftedTokens = Math.max(
        self.maxRoundCraftedTokens,
        compiled.craftedContextTokens
      )
      self.totalSavedTokensVsAppend += compiled.savedTokensVsAppend

      const s1RoundMs = Number((routeDecision.latencyMs + roundEvidenceMs + effectiveActionGate.latencyMs).toFixed(2))
      const fallback = routeDecision.source === "layer1" && effectiveActionGate.source !== "cartridge" && endpoint === undefined
      const statusSummary = formatZeratulStatusSummary({ s1LatencyMs: s1RoundMs, craftedContextTokens: compiled.craftedContextTokens, fallback, downloading: self.downloadInFlight && endpoint === undefined })
      return { compiled, selectedTools, toolChoice: effectiveActionGate.toolChoice, actionGate: effectiveActionGate, routeDecision, statusSummary, s1LatencyMs: s1RoundMs, ...(self.s1PrefetchMs > 0 ? { s1PrefetchMs: self.s1PrefetchMs } : {}), ...(self.prefetchedFiles.length > 0 ? { prefetchedFiles: self.prefetchedFiles } : {}), fallback }
    })
  }

  /**
   * Hard duplicate-probe short-circuit checked before executing read-only probes.
   * Tracks canonical `(toolName, normalizedArgs)` signatures across the session at the
   * active `editEpoch` and records telemetry when a duplicate probe is blocked.
   */
  checkDuplicateProbe(
    toolName: string,
    rawArgs: string | undefined
  ): ReturnType<ZeratulWorkingMemory["checkDuplicateProbe"]> {
    const res = this.memory.checkDuplicateProbe(toolName, rawArgs)
    if (res.blocked) {
      this.duplicateProbesBlockedThisTurn += 1
    }
    return res
  }

  getDuplicateProbesBlockedThisTurn(): number {
    return this.duplicateProbesBlockedThisTurn
  }

  getPrefetchReceipt(): { readonly s1PrefetchMs: number; readonly prefetchedFiles: ReadonlyArray<string> } {
    return { s1PrefetchMs: this.s1PrefetchMs, prefetchedFiles: this.prefetchedFiles }
  }

  getNoToolIntentNudges(): number {
    return this.noToolIntentNudges
  }

  isVerifiedGreen(): boolean {
    return this.memory.isVerifiedGreen()
  }

  ingestToolRoundEffect(
    executions: ReadonlyArray<{
      readonly toolName: string
      readonly rawArgs?: string | undefined
      readonly ok: boolean
      readonly output: string
      readonly preview: string
      readonly addedLines?: number | undefined
      readonly removedLines?: number | undefined
      readonly diffText?: string | undefined
    }>
  ): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (executions.length > 0) {
        self.memory.setPendingVerifyDirective(undefined)
      }
      const endpoint = yield* self.resolveZealotEndpointEffect()
      const stepSummaries: Array<{
        readonly name: string
        readonly ok: boolean
        readonly summary: string
        readonly readOnly?: boolean | undefined
      }> = []

      const currentRoundNumber = self.memory.getRoundsExecuted() + 1
      for (const exec of executions) {
        const lower = exec.toolName.trim().toLowerCase()
        const args = parseToolArgsRecord(exec.rawArgs)
        const wasAlreadyBlocked =
          exec.output.includes("[DUPLICATE_PROBE_BLOCKED]") ||
          exec.preview.toLowerCase().includes("duplicate")
        if (!wasAlreadyBlocked && exec.ok) {
          self.memory.recordExecutedProbe(exec.toolName, exec.rawArgs, currentRoundNumber, exec.output)
        }

        if (lower === "agent") {
          self.system2Escalations += 1
          self.postS2VerifyChecks = 0
          self.postS2VerifyRejects = 0
          if (exec.ok) {
            self.memory.clearCachedFiles()
            self.memory.recordShellMutation({
              command: "agent(subagent)",
              outputExcerpt: exec.output.slice(0, 600)
            })
            self.promptGate.observeExternalSpecialistMutation(exec.output)
          }
        }

        if (lower === "read" || lower === "read_file" || lower === "read_image") {
          const targetPath = readStringField(args, ["filePath", "file_path", "path", "TargetFile"])
          const batchPaths = Array.isArray(args["paths"])
            ? (args["paths"] as Array<unknown>).filter(
                (p): p is string => typeof p === "string" && p.trim().length > 0
              )
            : []
          const inspectedPaths = targetPath ? [targetPath, ...batchPaths] : batchPaths
          if (inspectedPaths.length > 0) {
            for (const p of inspectedPaths) {
              self.memory.noteInspectionToolCall(
                lower === "read_image" || isHomogeneousBinaryOrDataAssetPath(p)
                  ? "asset_read"
                  : "source_read"
              )
            }
          }
          if (lower === "read_image") {
            stepSummaries.push({
              name: exec.toolName,
              ok: exec.ok,
              summary: targetPath ?? exec.preview,
              readOnly: true
            })
            continue
          }
          const startLine =
            readNumberField(args, ["offset", "startLine", "start_line", "StartLine"]) ?? 1
          const limit = readNumberField(args, ["limit", "maxLines"]) ?? 160
          const endLine =
            readNumberField(args, ["endLine", "end_line", "EndLine"]) ?? startLine + limit - 1

          if (!exec.ok) {
            if (targetPath && `${exec.preview} ${exec.output}`.toLowerCase().includes("duplicate")) {
              const { relPath } = resolveWorkspaceOrContainerRelativePath(targetPath, self.init.cwd)
              self.memory.touchCachedFileRange(relPath, startLine, endLine)
              stepSummaries.push({
                name: exec.toolName,
                ok: true,
                summary: `${relPath}:${startLine}-${Math.max(startLine, endLine)} (already in RecalledFileSlices)`,
                readOnly: true
              })
              continue
            }
          } else if (targetPath || batchPaths.length > 0) {
            if (targetPath && batchPaths.length === 0) {
              const { relPath, absCandidate } = resolveWorkspaceOrContainerRelativePath(
                targetPath,
                self.init.cwd
              )
              let diskContent: string | undefined
              if (absCandidate) {
                try {
                  const st = fs.statSync(absCandidate)
                  if (st.isFile() && st.size <= 512 * 1024) {
                    diskContent = fs.readFileSync(absCandidate, "utf8")
                  }
                } catch {
                  // fall back to formatted read output parser below
                }
              }
              if (diskContent !== undefined) {
                const recalled = self.memory.recall(relPath, startLine, endLine, diskContent)
                stepSummaries.push({
                  name: exec.toolName,
                  ok: exec.ok,
                  summary: `${recalled.path}:${recalled.startLine}-${recalled.endLine}${recalled.alreadyInWorkingMemory ? " (cached)" : ""}`,
                  readOnly: true
                })
                continue
              }
              const parsedSlices = self.memory.recallFormattedReadOutput({
                fallbackPath: relPath,
                rawOutput: exec.output,
                requestedStart: startLine,
                requestedEnd: endLine
              })
              const primary = parsedSlices[0]
              stepSummaries.push({
                name: exec.toolName,
                ok: exec.ok,
                summary: primary
                  ? `${primary.path}:${primary.startLine}-${primary.endLine}${primary.alreadyInWorkingMemory ? " (cached)" : ""}`
                  : `${relPath}:${startLine}-${Math.max(startLine, endLine)}`,
                readOnly: true
              })
              continue
            }

            // Multi-file batch `read({ paths: [...] })`
            const batchRecalled = self.memory.recallFormattedReadOutput({
              fallbackPath: batchPaths[0],
              rawOutput: exec.output,
              requestedStart: startLine,
              requestedEnd: endLine
            })
            stepSummaries.push({
              name: exec.toolName,
              ok: exec.ok,
              summary:
                batchRecalled.length > 0
                  ? batchRecalled.map((r) => `${r.path}:${r.startLine}-${r.endLine}`).join(", ")
                  : exec.preview,
              readOnly: true
            })
            continue
          }
        }

        if ((lower === "edit" || lower === "edit_file" || lower === "write" || lower === "write_file") && exec.ok) {
          const targetPath =
            readStringField(args, ["filePath", "file_path", "path", "Path"]) ?? "unknown"
          const { relPath, absCandidate } = resolveWorkspaceOrContainerRelativePath(
            targetPath,
            self.init.cwd
          )
          const newStr =
            readStringField(args, ["newString", "new_string", "content", "Content", "Replacement"]) ??
            ""
          const oldStr = readStringField(args, ["oldString", "old_string", "Target"]) ?? ""
          const addedLinesList = splitLines(newStr)
            .map((content, idx) => ({ lineNumber: idx + 1, content }))
          const diffText = exec.diffText ?? `+ ${newStr.slice(0, 1_500)}`

          const audit = yield* auditDiffSecurityEffect({
            filePath: relPath,
            diffText,
            addedLines: addedLinesList,
            endpoint,
            fetchImpl: self.init.fetchImpl
          })
          self.flagSecMs += audit.latencyMs
          if (audit.latencyMs > 0) self.zealotCalls += 1

          let updatedDiskContent: string | undefined
          if (absCandidate) {
            try {
              const st = fs.statSync(absCandidate)
              if (st.isFile() && st.size <= 512 * 1024) {
                updatedDiskContent = fs.readFileSync(absCandidate, "utf8")
              }
            } catch {
              // ignore
            }
          }

          const addedCount =
            exec.addedLines ?? (newStr.length > 0 ? splitLines(newStr).length : 0)
          const removedCount =
            exec.removedLines ?? (oldStr.length > 0 ? splitLines(oldStr).length : 0)

          self.memory.recordEdit({
            path: relPath,
            toolName: lower.startsWith("write") ? "write" : "edit",
            addedLines: addedCount,
            removedLines: removedCount,
            diffSummary: exec.preview,
            diffExcerpt: diffText,
            securityFindings: audit.findings,
            updatedContent: updatedDiskContent
          })
          self.promptGate.observeFileMutation({
            path: targetPath,
            content: updatedDiskContent ?? newStr
          })

          stepSummaries.push({
            name: exec.toolName,
            ok: exec.ok,
            summary: `${relPath} (+${addedCount}/-${removedCount})${audit.findings.length > 0 ? ` [${audit.findings.length} Flag-Sec]` : ""}`,
            readOnly: false
          })
          continue
        }

        if (lower === "exec_vm" || lower === "tassadar") {
          const receiptMarker = "[fenix_exec_receipt.v1] "
          const receiptIdx = exec.output.indexOf(receiptMarker)
          if (receiptIdx >= 0) {
            const rest = exec.output.slice(receiptIdx + receiptMarker.length)
            const nlIdx = rest.indexOf("\n")
            const jsonLine = (nlIdx >= 0 ? rest.slice(0, nlIdx) : rest).trim()
            try {
              const parsed = JSON.parse(jsonLine) as FenixExecReceiptV1
              if (parsed && parsed.schema === "fenix_exec_receipt.v1" && parsed.loss_mask === 0) {
                self.fenixExecReceipts.push(parsed)
              }
            } catch {
              // ignore malformed receipt text
            }
          }
          const taskHint =
            readStringField(args, ["task", "wasm_core", "bind_path", "asm"]) ?? "exec_vm"
          const execLineCount = splitLines(exec.output).length
          self.memory.recordToolOutput({
            round: self.memory.getRoundsExecuted() + 1,
            toolName: exec.toolName,
            commandOrTarget: taskHint,
            ok: exec.ok,
            exitCode: exec.ok ? 0 : 1,
            prunedOutput: exec.output.slice(0, 1_800),
            rawLineCount: execLineCount,
            keptLineCount: execLineCount
          })
          if (exec.ok) {
            self.memory.recordVerification({
              command: `exec_vm ${taskHint.slice(0, 80)}`,
              exitCode: 0,
              prunedOutput: exec.output.slice(0, 1_200),
              rawLineCount: 3,
              keptLineCount: 3
            })
          }
          stepSummaries.push({
            name: exec.toolName,
            ok: exec.ok,
            summary: exec.preview.slice(0, 160),
            readOnly: true
          })
          continue
        }

        if (lower === "bash" || lower === "shell") {
          const command = readStringField(args, ["command", "cmd", "CommandLine"]) ?? ""
          self.memory.noteInspectionToolCall(
            isBlindGrepBashCommand(command) ? "blind_grep" : "batch_or_other"
          )
          const exitCode = parseExitCodeFromBashOutput(exec.output, exec.ok)
          const pruned = yield* pruneToolOutputWithRlmEffect({
            rawOutput: exec.output,
            toolName: exec.toolName,
            goal: self.memory.getGoalSpec().objective,
            command,
            ok: exec.ok,
            exitCode,
            maxOutputChars: 1_800,
            endpoint,
            fetchImpl: self.init.fetchImpl
          })
          self.metaAttnMs += pruned.latencyMs
          if (pruned.latencyMs > 0 && isNoisyBuildOrErrorLogCommand(command)) self.zealotCalls += 1

          const readOnlyBash = isReadOnlyBashCommand(command)
          const explicitVerify = isVerificationShellCommand(command)
          const maskedAfterEdit =
            self.memory.getEditEpoch() > 0 && detectMaskedVerificationCommand(command)

          self.promptGate.observeBashExecution({
            command: command || "bash",
            exitCode,
            ok: exec.ok,
            output: exec.output
          })

          self.memory.recordToolOutput({
            round: self.memory.getRoundsExecuted() + 1,
            toolName: exec.toolName,
            commandOrTarget: command || "bash",
            ok: exec.ok,
            exitCode,
            prunedOutput: pruned.prunedText,
            rawLineCount: pruned.rawLineCount,
            keptLineCount: pruned.keptLineCount
          })

          const isExploratoryZeroMatchProbe = isExploratoryZeroMatchBashCommand(command)
          const postEditNonZeroTargetCheck =
            readOnlyBash &&
            !exec.ok &&
            self.memory.getEditEpoch() > 0 &&
            self.system2Escalations > 0 &&
            !isExploratoryZeroMatchProbe

          const isPreEditEnvPrepFailure =
            !exec.ok &&
            self.memory.getSolutionEditEpoch() === 0 &&
            isEnvironmentOrScratchPrepBash(command)

          if (!readOnlyBash && !maskedAfterEdit && exec.ok) {
            const bashSecurityFindings: Array<ZeratulFlagSecFinding> = []
            const bashTargets = extractBashWrittenTargetsForFlagSec(command)
            for (const rawTarget of bashTargets.slice(0, 3)) {
              const { relPath, absCandidate } = resolveWorkspaceOrContainerRelativePath(
                rawTarget,
                self.init.cwd
              )
              if (!absCandidate) continue
              try {
                const st = fs.statSync(absCandidate)
                if (!st.isFile() || st.size === 0 || st.size > 512 * 1024) continue
                const content = fs.readFileSync(absCandidate, "utf8")
                const lines = splitLines(content).slice(0, 400)
                const audit = yield* auditDiffSecurityEffect({
                  filePath: relPath,
                  diffText: `+ ${content.slice(0, 1_500)}`,
                  addedLines: lines.map((line, idx) => ({ lineNumber: idx + 1, content: line })),
                  endpoint,
                  fetchImpl: self.init.fetchImpl
                })
                self.flagSecMs += audit.latencyMs
                if (audit.latencyMs > 0) self.zealotCalls += 1
                bashSecurityFindings.push(...audit.findings)
              } catch {
                // Ignore unreadable or ephemeral targets
              }
            }
            self.memory.recordShellMutation({
              command: command || "bash",
              outputExcerpt: pruned.prunedText,
              ...(bashSecurityFindings.length > 0 ? { securityFindings: bashSecurityFindings } : {})
            })
            if (explicitVerify) {
              self.memory.recordVerification({
                command: command || "bash",
                exitCode,
                prunedOutput: pruned.prunedText,
                rawLineCount: pruned.rawLineCount,
                keptLineCount: pruned.keptLineCount
              })
            }
          } else if (
            !isPreEditEnvPrepFailure &&
            (explicitVerify ||
              maskedAfterEdit ||
              (readOnlyBash && exec.ok && self.memory.getEditEpoch() > 0) ||
              postEditNonZeroTargetCheck)
          ) {
            self.memory.recordVerification({
              command: command || "bash",
              exitCode: !exec.ok && exitCode === 0 ? 1 : exitCode,
              prunedOutput: pruned.prunedText,
              rawLineCount: pruned.rawLineCount,
              keptLineCount: pruned.keptLineCount
            })
          }

          stepSummaries.push({
            name: exec.toolName,
            ok: exec.ok,
            summary: `${command.slice(0, 80) || "bash"} -> ${exec.preview.slice(0, 100)}`,
            readOnly: readOnlyBash
          })
          continue
        }

        // Other tools (grep, glob, list, agent, manage_plugins, etc.): prune and retain structured output
        const isPluginMgr = lower === ON_DEMAND_PLUGIN_TOOL_NAME
        const pluginAction = isPluginMgr
          ? (readStringField(args, ["action"])?.trim().toLowerCase() ?? "list")
          : undefined
        if (!isPluginMgr || pluginAction === "list") {
          self.memory.noteInspectionToolCall(
            lower === "grep" || lower === "rg" ? "blind_grep" : "batch_or_other"
          )
        }
        const pluginIdsSuffix =
          isPluginMgr && Array.isArray(args["pluginIds"])
            ? ` [${(args["pluginIds"] as ReadonlyArray<unknown>)
                .filter((x): x is string => typeof x === "string")
                .join(", ")}]`
            : ""
        const targetHint = isPluginMgr
          ? `${ON_DEMAND_PLUGIN_TOOL_NAME}:${pluginAction}${pluginIdsSuffix}`
          : (readStringField(args, ["action", "pattern", "query", "path", "description", "prompt"]) ??
            exec.toolName)
        const pruned = yield* pruneToolOutputWithRlmEffect({
          rawOutput: exec.output,
          toolName: exec.toolName,
          goal: self.memory.getGoalSpec().objective,
          ok: exec.ok,
          maxOutputChars: isPluginMgr ? 3_200 : 1_200,
          endpoint,
          fetchImpl: self.init.fetchImpl
        })
        self.metaAttnMs += pruned.latencyMs
        if (pruned.latencyMs > 0) self.zealotCalls += 1
        self.memory.recordToolOutput({
          round: self.memory.getRoundsExecuted() + 1,
          toolName: exec.toolName,
          commandOrTarget: targetHint,
          ok: exec.ok,
          prunedOutput: pruned.prunedText,
          rawLineCount: pruned.rawLineCount,
          keptLineCount: pruned.keptLineCount
        })
        stepSummaries.push({
          name: exec.toolName,
          ok: exec.ok,
          summary: collapseWhitespace(pruned.wasPruned ? pruned.prunedText : exec.preview).slice(0, 180),
          ...(isPluginMgr ? { readOnly: pluginAction === "list" } : {})
        })
      }

      self.memory.noteRoundCompleted(stepSummaries)
      const postEditStagnationNudge = self.memory.getPostEditStagnationNudge()
      if (postEditStagnationNudge && !self.memory.getPendingVerifyDirective()) {
        self.memory.setPendingVerifyDirective(postEditStagnationNudge)
      }
    })
  }

  recordRoundUsage(inputTokens: number, outputTokens: number, cloudUsd = 0): void {
    this.localTokensUsed += Math.max(0, Math.floor(inputTokens + outputTokens))
    this.cloudUsdUsed += Math.max(0, cloudUsd)
  }

  getSystem2Escalations(): number {
    return this.system2Escalations
  }

  recordQ4c1RoundRoutingObservation(obs: Q4c1RoundRoutingObservation): void {
    this.latestQ4c1Observation = obs
    const isCartridgeActive =
      Boolean(obs.activeCartridgeId && obs.activeCartridgeId.trim().length > 0) ||
      obs.droppedRouteMass?.active === true
    if (!isCartridgeActive) {
      return
    }
    const dm = obs.droppedRouteMass
    const exceeded =
      obs.stopReason === "repeat_loop" ||
      obs.stopReason === "empty_shelf" ||
      (dm !== undefined &&
        (dm.prefillMean >= 0.28 ||
          dm.prefillP95 >= 0.55 ||
          dm.earlyThinkMean >= 0.30 ||
          dm.maxLayer >= 0.85))
    if (exceeded) {
      this.q4c1AbortedLocalGenerations += 1
      const abortedTok = Math.max(0, Math.floor(obs.abortedLocalTokens ?? 0))
      this.q4c1AbortedLocalTokens += abortedTok
    }
  }

  getLatestQ4c1RoutingObservation(): Q4c1RoundRoutingObservation | undefined {
    return this.latestQ4c1Observation
  }

  getQ4c1AbortedLocalGenerations(): number {
    return this.q4c1AbortedLocalGenerations
  }

  getQ4c1AbortedLocalTokens(): number {
    return this.q4c1AbortedLocalTokens
  }

  consumeDirectReadOnlySpecialistAnswer(): string | undefined {
    const out = this.directReadOnlySpecialistAnswer
    this.directReadOnlySpecialistAnswer = undefined
    return out
  }

  shouldForcePostEscalationSynthesis(): boolean {
    if (this.system2Escalations <= 0 || !this.memory.isSystem2SpecialistVerifiedComplete() || !this.promptGate.isSatisfied()) return false
    const roundsSince = this.memory.getRoundsSinceSystem2Escalation()
    if (roundsSince === undefined) return false
    const goal = this.memory.getGoalSpec()
    const isMutationTask = isWorkspaceMutationGoal({ goalPrompt: goal.objective, targetFiles: goal.targetFiles })
    if (!isMutationTask && roundsSince >= 0 && !this.memory.hasUnverifiedEdits()) return true
    if (roundsSince < 1) return false
    const latestVer = this.memory.getLatestVerification()
    const hasDeterministicGreen = !this.memory.hasUnverifiedEdits() && Boolean(latestVer?.passed) && latestVer?.command !== "agent(tier=escalate)"
    if (hasDeterministicGreen) return true
    return this.postS2VerifyChecks > 0 && !this.memory.hasUnverifiedEdits() && Boolean(latestVer?.passed)
  }

  evaluateProactiveSystem2EscalationEffect(input: {
    readonly roundIndex: number
    readonly routeDecision: ZeratulRouteDecision
    readonly actionGateZone?: ZeratulActionZone | undefined
    readonly elapsedFraction?: number | undefined
    readonly maxEscalationsPerTurn?: number | undefined
    readonly dayToDayHybridMode?: boolean | undefined
    readonly dayToDayProfile?: DayToDayProfileName | undefined
    readonly dayToDayBudgetBand?: RunBudgetBand | undefined
    readonly dayToDayProfilesDir?: string | undefined
    readonly availableToolNames?: ReadonlyArray<string> | undefined
  }): Effect.Effect<ZeratulProactiveEscalationDecision | undefined> {
    const self = this
    return Effect.gen(function* () {
      const cap = Math.max(1, input.maxEscalationsPerTurn ?? 1)
      if (self.system2Escalations >= cap) {
        return undefined
      }
      // After a specialist already completed cleanly, never re-escalate on the immediately following
      // round; only allow a second phase if the specialist was incomplete or failed and >= 2 local
      // follow-up rounds have elapsed.
      if (self.system2Escalations > 0) {
        if (self.memory.isSystem2SpecialistVerifiedComplete()) {
          return undefined
        }
        const roundsSinceS2 = self.memory.getRoundsSinceSystem2Escalation()
        if (roundsSinceS2 === undefined || roundsSinceS2 < 2) {
          return undefined
        }
      }

      const solutionEditsThisTurn = Math.max(
        0,
        self.memory.getSolutionEditEpoch() - self.turnStartSolutionEditEpoch
      )
      const latestVer = self.memory.getLatestVerification()
      const failedVerifies = self.memory
        .getVerificationHistory()
        .filter((v) => !v.passed).length
      const roundsSinceLastMutation = self.memory.getRoundsSinceLastMutation()
      const lastVerifyScore = self.memory.getLastVerifyScore()
      const hasLowVerifyScore = lastVerifyScore !== undefined && lastVerifyScore < 0.95
      const hasCleanPostEditVerify =
        solutionEditsThisTurn > 0 &&
        !self.memory.hasUnverifiedEdits() &&
        Boolean(latestVer?.passed) &&
        !hasLowVerifyScore &&
        self.promptGate.isSatisfied()

      const activelyVerifyingLocalEdits =
        solutionEditsThisTurn > 0 &&
        failedVerifies === 0 &&
        !hasLowVerifyScore &&
        self.memory.getConsecutiveReadOnlyRounds() < 4 &&
        roundsSinceLastMutation < 4 &&
        self.verifyRejects === 0
      const deepFrontierMinRound = activelyVerifyingLocalEdits
        ? 7
        : input.routeDecision.confidence >= 0.82
          ? 2
          : 4
      const deepFrontierMinConf = activelyVerifyingLocalEdits ? 0.72 : 0.68
      const horizonRoundFloor = activelyVerifyingLocalEdits ? 15 : 11
      const horizonElapsedFloor = activelyVerifyingLocalEdits ? 0.55 : 0.38

      let trigger: ZeratulProactiveEscalationDecision["trigger"] | undefined
      let reason = ""

      const q4c1Obs = self.latestQ4c1Observation
      const q4c1Active =
        q4c1Obs !== undefined &&
        (Boolean(q4c1Obs.activeCartridgeId && q4c1Obs.activeCartridgeId.trim().length > 0) ||
          q4c1Obs.droppedRouteMass?.active === true)

      if (q4c1Active && q4c1Obs) {
        const dm = q4c1Obs.droppedRouteMass
        if (q4c1Obs.stopReason === "repeat_loop") {
          trigger = "q4c1_repeat_loop_abort"
          reason = `Q4C1 specialist early-aborted on repeat_ngram_loop (cartridge=${q4c1Obs.activeCartridgeId ?? "active"})`
        } else if (
          q4c1Obs.stopReason === "empty_shelf" ||
          (dm !== undefined &&
            (dm.prefillMean >= 0.28 ||
              dm.prefillP95 >= 0.55 ||
              dm.earlyThinkMean >= 0.30 ||
              dm.maxLayer >= 0.85))
        ) {
          trigger = "q4c1_empty_shelf"
          reason = `Q4C1 empty-shelf dropped_route_mass triggered escalation (cartridge=${q4c1Obs.activeCartridgeId ?? "active"}, prefill_mean=${(dm?.prefillMean ?? 0).toFixed(3)}, p95=${(dm?.prefillP95 ?? 0).toFixed(3)}, early_think=${(dm?.earlyThinkMean ?? 0).toFixed(3)}, max_layer=${(dm?.maxLayer ?? 0).toFixed(3)})`
        }
      }

      const goal = self.memory.getGoalSpec()
      if (
        input.roundIndex === 0 &&
        self.memory.getRecentToolDigest().length === 0 &&
        input.availableToolNames &&
        input.availableToolNames.some(
          (name) =>
            isDayToDayPluginToolName(name) &&
            goal.objective.toLowerCase().includes(name.toLowerCase())
        )
      ) {
        return undefined
      }
      const goalIsMutation = isWorkspaceMutationGoal({
        goalPrompt: goal.objective,
        targetFiles: goal.targetFiles
      })
      const goalHasImperativeEditVerb = hasUnnegatedImperativeEditVerb(goal.objective)
      const rawDayToDayClass: DayToDayEscalationClass = input.dayToDayHybridMode
        ? classifyDayToDayEscalationTarget(goal.objective)
        : "local_fast"
      // Reserve Carbon (high) strictly for workspace-mutating coupled/multi-layer code epics;
      // read-only DAG plans, audits, and architecture specs finish 2-3x faster & cheaper on Neon (high).
      const fallbackDayToDayClass: DayToDayEscalationClass =
        rawDayToDayClass === "carbon_deep" && !goalIsMutation && !goalHasImperativeEditVerb
          ? "neon_standard"
          : rawDayToDayClass
      const configuredProfile: DayToDayProfileName = input.dayToDayProfile ?? "balanced"
      const budgetBand: RunBudgetBand = input.dayToDayBudgetBand ?? "OK"

      let neuralAgyProbs: Readonly<Record<string, number>> | undefined
      if (input.dayToDayHybridMode && self.system2Escalations === 0 && budgetBand !== "HARD_100_STOP") {
        const probeEndpoint = yield* self.resolveZealotEndpointEffect()
        const agyProbe = yield* triageDayToDayAgyRouteEffect({
          prompt: goal.objective,
          workingMemorySummary: self.memory.formatRouteStateSummary({
            roundIndex: input.roundIndex,
            system2Escalations: self.system2Escalations
          }),
          endpoint: probeEndpoint,
          fetchImpl: self.init.fetchImpl
        })
        if (agyProbe) {
          neuralAgyProbs = agyProbe.probabilities
          self.routeMs += agyProbe.latencyMs
          self.zealotCalls += 1
        }
      }

      const dayToDayGate = input.dayToDayHybridMode
        ? evaluateDayToDayProfileGate({
            configuredProfile,
            budgetBand,
            neuralProbabilities: neuralAgyProbs,
            fallbackClass: fallbackDayToDayClass,
            profilesDir: input.dayToDayProfilesDir
          })
        : {
            effectiveProfile: configuredProfile,
            autoConserved: false,
            escalationClass: "local_fast" as const,
            label4Way: "S1_LOCAL_FAST" as const,
            pS2: 0,
            shouldEscalateS2: false,
            source: "deterministic_fallback" as const
          }

      const dayToDayClass: DayToDayEscalationClass =
        dayToDayGate.escalationClass === "carbon_deep" && !goalIsMutation && !goalHasImperativeEditVerb
          ? "neon_standard"
          : dayToDayGate.escalationClass
      let recommendedTier: "neon" | "carbon" = dayToDayClass === "carbon_deep" ? "carbon" : "neon"
      let recommendedEffort: "low" | "medium" | "high" = "high"
      if (budgetBand === "HARD_100_STOP") return undefined
      // Calibrated S1 Zone-1 ANSWER short-circuit (0.00% held-out false-ANSWER): synthesize locally for $0.
      if (
        self.system2Escalations === 0 && input.actionGateZone === "zone1_answer" &&
        input.roundIndex >= 1 && self.memory.getRecentToolDigest().length >= 1 &&
        failedVerifies === 0 && !self.memory.hasUnverifiedEdits() &&
        self.memory.getPendingVerifyDirective() === undefined
      ) {
        return undefined
      }
      if (!trigger && input.dayToDayHybridMode && dayToDayGate.shouldEscalateS2 && self.system2Escalations === 0 && !hasCleanPostEditVerify) {
        const localStepsDone = self.memory.getRecentToolDigest().length
        const isMaxSpeed = dayToDayGate.effectiveProfile === "max-speed"
        const profileTag = `profile=${dayToDayGate.effectiveProfile}${dayToDayGate.autoConserved ? "(auto-conserved@85%)" : ""}`
        if (dayToDayClass === "carbon_deep") {
          if (isMaxSpeed || dayToDayGate.effectiveProfile === "balanced" || (input.roundIndex === 0 && input.routeDecision.route === "DEEP_FRONTIER" && input.routeDecision.confidence >= 0.85) || input.roundIndex >= 1) {
            trigger = "proactive_daytoday_carbon"
            recommendedTier = "carbon"
            recommendedEffort = "high"
            reason = `Day-to-day deep epic/coupled task routed to Carbon (${profileTag}, src=${dayToDayGate.source}, pS2=${dayToDayGate.pS2}) after ${localStepsDone} S1 pre-survey step(s)`
          }
        } else if (dayToDayClass === "neon_standard") {
          // Dual-cartridge S1-First law: on `balanced`, when `oa.zealot.route.v3.4c` scores
          // `FAST_LOCAL` (>= 0.55), let local S1 (`PQ4A` + `Apply` + `Tassadar`) solve for $0
          // across 3 rounds before proactive Neon rescue.
          const balancedFastLocal =
            dayToDayGate.effectiveProfile === "balanced" &&
            dayToDayGate.source === "zealot_neural" &&
            input.routeDecision.source === "cartridge" &&
            input.routeDecision.route === "FAST_LOCAL" &&
            input.routeDecision.confidence >= 0.55
          const shouldTriggerNeon = balancedFastLocal
            ? input.roundIndex >= 5 || failedVerifies >= 2 || self.verifyRejects >= 1
            : isMaxSpeed || (input.roundIndex >= 1 && localStepsDone >= 1) || input.roundIndex >= 2
          if (shouldTriggerNeon) {
            trigger = "proactive_daytoday_neon"
            recommendedTier = "neon"
            recommendedEffort = "high"
            reason = `Day-to-day multi-file task routed to Neon (${profileTag}, src=${dayToDayGate.source}, pS2=${dayToDayGate.pS2}) after ${localStepsDone} S1 pre-survey step(s)`
          }
        }
      }

      if (!trigger) {
        if (
          input.routeDecision.route === "DEEP_FRONTIER" &&
          input.routeDecision.confidence >= deepFrontierMinConf &&
          input.roundIndex >= deepFrontierMinRound &&
          !hasCleanPostEditVerify
        ) {
          trigger = "deep_frontier_route"
          reason = `Zealot-Route scored DEEP_FRONTIER (${input.routeDecision.confidence.toFixed(2)}) at round ${input.roundIndex + 1}`
        } else if (input.roundIndex >= 6 && solutionEditsThisTurn === 0) {
          trigger = "zero_edit_stagnation"
          reason = `${input.roundIndex} local rounds elapsed with 0 workspace mutations`
        } else if (roundsSinceLastMutation >= 14 && !hasCleanPostEditVerify) {
          trigger = "post_edit_stagnation"
          reason = `${roundsSinceLastMutation} rounds elapsed since last target mutation without verified green completion (editEpoch=${self.memory.getEditEpoch()})`
        } else if (
          input.roundIndex >= 5 &&
          (failedVerifies >= 3 ||
            (self.memory.getConsecutiveReadOnlyRounds() >= 5 && !hasCleanPostEditVerify))
        ) {
          trigger = "verification_or_readonly_stall"
          reason =
            failedVerifies >= 3
              ? `${failedVerifies} failed verification runs at round ${input.roundIndex + 1}`
              : `${self.memory.getConsecutiveReadOnlyRounds()} consecutive read-only rounds without verified completion`
        } else if (self.verifyRejects >= 2) {
          trigger = "repeated_verify_rejects"
          reason = `${self.verifyRejects} premature/failed stop rejections in current turn`
        } else if (
          ((input.roundIndex >= 19 || self.memory.getRoundsExecuted() >= 20) &&
            !hasCleanPostEditVerify) ||
          (input.roundIndex >= horizonRoundFloor && !hasCleanPostEditVerify) ||
          input.roundIndex >= 15 ||
          (input.elapsedFraction !== undefined &&
            input.elapsedFraction >= horizonElapsedFloor &&
            input.roundIndex >= 8 &&
            !hasCleanPostEditVerify)
        ) {
          trigger = "horizon_thrash"
          reason = `Horizon thrash at round ${input.roundIndex + 1}${input.elapsedFraction !== undefined ? ` (${Math.round(input.elapsedFraction * 100)}% budget)` : ""}`
        }
      }

      if (!trigger) {
        return undefined
      }

      if (trigger === "q4c1_empty_shelf" || trigger === "q4c1_repeat_loop_abort") {
        self.latestQ4c1Observation = undefined
      }

      const t0 = performance.now()
      const endpoint = yield* self.resolveZealotEndpointEffect()
      const workspaceDir = self.init.displayCwd ?? self.init.cwd ?? "."
      const envSnap = self.memory.getEnvironmentSnapshot()
      const edits = self.memory
        .getEditHistory()
        .slice(-5)
        .map((e) => `- [e${e.epoch}] ${e.path} (${e.toolName}): ${e.diffSummary}`)
      const promptGateSummary = self.promptGate.hasActiveContract()
        ? self.promptGate.formatForContext(1_250)
        : ""
      const checklistBullets = extractProseChecklistForBrief(goal.objective, 14)
      const isMutationTask = isWorkspaceMutationGoal({
        goalPrompt: goal.objective,
        targetFiles: goal.targetFiles,
        checklistItemCount: checklistBullets.length
      })
      const recentSteps = self.memory
        .getRecentToolDigest()
        .slice(-6)
        .map((t) => `- [r${t.round}] ${t.toolName} (${t.ok ? "ok" : "err"}): ${t.summary}`)
      const recentOutLimit = isMutationTask ? 2 : 4
      const recentOutCharCap = isMutationTask ? 800 : 1_200
      const recentOut = self.memory
        .getRecentToolOutputs()
        .filter((o) => !latestVer || o.prunedOutput !== latestVer.prunedOutput)
        .slice(-recentOutLimit)
        .map(
          (o) =>
            `--- ${o.toolName} (${o.commandOrTarget}) ---\n${o.prunedOutput.slice(0, recentOutCharCap)}`
        )
      const inspectedFiles = self.memory.getInspectedFileSummary(8)
      const executionContractLines = isMutationTask
        ? [
            `1. Complete and verify the Objective inside ${workspaceDir} using native workspace tools (\`read\`, \`grep\`, \`glob\`, \`edit\`, \`write\`, \`bash\`).`,
            "2. PARALLEL TOOL BATCHING: Batch independent `read`, `grep`, `glob`, and `bash` calls in parallel per turn; chain dependent shell steps with `&&` (and independent checks with `;`).",
            "3. Verify all modified files, services, and quantitative acceptance checks cleanly (removing temporary scratch files before finishing) and return a concise factual summary of changed files and observed verification outputs."
          ]
        : [
            `1. Read-only analysis, audit, forensics, or planning task inside ${workspaceDir} — leave tracked workspace files unmodified unless [Objective] explicitly asks to create or edit one.`,
            "2. PARALLEL TOOL BATCHING: Batch independent `read`, `grep`, `glob`, and `bash` calls in parallel per turn; chain dependent shell checks with `&&` (and independent checks with `;`).",
            "3. Verify every numbered question, quoted search term, and delegated helper/method call in [Objective] directly against source and test files — following cross-file method definitions or sibling modules only when a queried threshold or invariant is defined outside the listed files, and emitting the final answer promptly once every item in [Objective] is verified.",
            "4. Return a complete, ready-to-deliver final answer citing exact file paths, line numbers, symbol names, and every verbatim numeric count/threshold — writing zero counts immediately before the queried noun or symbol (`0 <queried noun or symbol>` directly, keeping the numeral and noun adjacent) and stating negative findings in full subject-negation form (`<subject> is not ...`)."
          ]
      const rawBrief = [
        `[System-Two Surgical Escalation (${trigger})]`,
        `Workspace: ${workspaceDir}`,
        "",
        "[Objective]",
        goal.objective.slice(0, 4_800),
        ...(checklistBullets.length > 0
          ? ["", "[Extracted Requirement & Invariant Checklist]", ...checklistBullets]
          : []),
        ...(promptGateSummary ? ["", "[PromptGate Acceptance Contract]", promptGateSummary] : []),
        ...(envSnap ? ["", "[Environment Snapshot]", envSnap.slice(0, 750)] : []),
        ...(edits.length > 0 ? ["", "[Local Edits So Far]", ...edits] : []),
        ...(inspectedFiles.length > 0 ? ["", "[Inspected Files So Far]", ...inspectedFiles] : []),
        ...(recentSteps.length > 0 ? ["", "[Recent Local Steps]", ...recentSteps] : []),
        ...(latestVer
          ? [
              "",
              `[Latest Verification: exit=${latestVer.exitCode} passed=${latestVer.passed}]`,
              latestVer.prunedOutput.slice(0, 650)
            ]
          : []),
        ...(recentOut.length > 0 ? ["", "[Recent Command Outputs]", ...recentOut] : []),
        "",
        "[Execution Contract]",
        ...executionContractLines
      ].join("\n")

      const scrubbedBrief = yield* scrubEscalationBriefingEffect({
        text: rawBrief,
        endpoint,
        fetchImpl: self.init.fetchImpl
      })

      return {
        trigger,
        reason,
        scrubbedBrief,
        latencyMs: Number((performance.now() - t0).toFixed(2)),
        recommendedTier,
        recommendedEffort
      }
    })
  }

  recordAbortedSystem2SpendUsd(cloudUsd: number): void {
    if (Number.isFinite(cloudUsd) && cloudUsd > 0) {
      this.system2Escalations += 1
      this.cloudUsdUsed += cloudUsd
    }
  }

  recordSystem2EscalationOutcomeEffect(input: {
    readonly ok: boolean
    readonly rawOutput: string
    readonly summary: string
    readonly cloudUsd?: number | undefined
  }): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      self.system2Escalations += 1
      self.postS2VerifyChecks = 0
      self.postS2VerifyRejects = 0
      if (input.cloudUsd !== undefined && Number.isFinite(input.cloudUsd) && input.cloudUsd > 0) {
        self.cloudUsdUsed += input.cloudUsd
      }
      const endpoint = yield* self.resolveZealotEndpointEffect()
      const unwrapSubagentResultReport = (raw: string): string => {
        const inner = extractXmlTagInner(raw, "subagent_result")
        if (inner === undefined) return raw.trim()
        return stripXmlTagBlocks(inner, [
          "worktree_cleanup",
          "worktree_setup_gate",
          "delegation_fallback"
        ]).trim()
      }
      const unwrappedReport = unwrapSubagentResultReport(input.rawOutput)
      const pruned = yield* pruneToolOutputWithRlmEffect({
        rawOutput: unwrappedReport || input.rawOutput,
        toolName: "agent",
        ok: input.ok,
        maxOutputChars: 8_000,
        endpoint,
        fetchImpl: self.init.fetchImpl
      })
      self.metaAttnMs += pruned.latencyMs
      self.memory.recordToolOutput({
        round: self.memory.getRoundsExecuted() + 1,
        toolName: "agent",
        commandOrTarget: "tier=escalate",
        ok: input.ok,
        prunedOutput: pruned.prunedText,
        rawLineCount: pruned.rawLineCount,
        keptLineCount: pruned.keptLineCount
      })
      self.memory.clearCachedFiles()
      self.init.fileStateCache?.clear()
      const goal = self.memory.getGoalSpec()
      const isMutationTask = isWorkspaceMutationGoal({
        goalPrompt: goal.objective,
        targetFiles: goal.targetFiles
      })
      const rawOutLower = input.rawOutput.toLowerCase()
      const incompleteSpecialist =
        !input.ok ||
        rawOutLower.includes("escalation interrupted") ||
        rawOutLower.includes("stopped after reaching") ||
        rawOutLower.includes("max_turns reached") ||
        rawOutLower.includes("max turns reached") ||
        (isMutationTask &&
          (rawOutLower.includes("progress so far") ||
            rawOutLower.includes("not yet complete") ||
            rawOutLower.includes("still need to") ||
            rawOutLower.includes("remaining step")))
      if (isMutationTask && (input.ok || input.rawOutput.trim().length > 0)) {
        self.memory.recordShellMutation({
          command: "agent(tier=escalate)",
          outputExcerpt: pruned.prunedText
        })
      }
      if (input.ok) {
        self.promptGate.observeExternalSpecialistMutation(input.rawOutput || pruned.prunedText)
        const unmetQuantAfterS2 = self.promptGate.hasUnmetQuantitativeThresholds()
        const effectiveIncomplete = incompleteSpecialist || unmetQuantAfterS2
        const promptGateActive = self.promptGate.hasActiveContract()
        const gateEvalAfterS2 = promptGateActive ? self.promptGate.evaluateStopGate() : undefined
        if ((!promptGateActive || Boolean(gateEvalAfterS2?.allowStop)) && !effectiveIncomplete) {
          self.memory.recordVerification({
            command: "agent(tier=escalate)",
            exitCode: 0,
            prunedOutput: pruned.prunedText,
            rawLineCount: pruned.rawLineCount,
            keptLineCount: pruned.keptLineCount
          })
        }
        self.memory.noteRoundCompleted([
          {
            name: "agent",
            ok: true,
            summary: input.summary.slice(0, 180),
            readOnly: false
          }
        ])
        self.memory.noteSystem2SpecialistCompleted(
          unwrappedReport || pruned.prunedText,
          !effectiveIncomplete
        )
        if (
          !isMutationTask &&
          !effectiveIncomplete &&
          (!promptGateActive || Boolean(gateEvalAfterS2?.allowStop)) &&
          unwrappedReport.length >= 40
        ) {
          self.directReadOnlySpecialistAnswer = unwrappedReport
        }
        const onlyPostCleanupLivenessRemains =
          Boolean(gateEvalAfterS2) &&
          gateEvalAfterS2!.unmetCheckIds.length === 1 &&
          gateEvalAfterS2!.unmetCheckIds[0] === "post_cleanup_liveness"
        self.memory.setPendingVerifyDirective(
          unmetQuantAfterS2
            ? "System-Two specialist has not yet met the required quantitative threshold (see [PromptGate]). Optimize the implementation and verify the measured metric via `bash` before stopping."
            : onlyPostCleanupLivenessRemains
              ? "System-Two specialist verified the primary interface checks. Run one read-only liveness & integrity check via `bash` with zero subsequent mutations, then stop."
              : promptGateActive && !gateEvalAfterS2?.allowStop
                ? "System-Two specialist finished initial edits, but [PromptGate] still has unverified checks. Verify every remaining requirement cleanly via `bash` before stopping."
                : effectiveIncomplete
                  ? "System-Two specialist made partial progress before reaching its step limit (see SpecialistVerifiedSummary). Inspect existing files without deleting working progress, complete the remaining work, and verify cleanly before stopping."
                  : !isMutationTask
                    ? "System-Two specialist completed the read-only analysis (see SpecialistVerifiedSummary). Emit the complete final answer immediately with no further tool calls."
                    : "System-Two specialist completed and verified the workspace changes (see SpecialistVerifiedSummary). Run at most one quick read-only check if needed, or emit your concise final summary."
        )
      } else {
        self.memory.noteRoundCompleted([
          {
            name: "agent",
            ok: false,
            summary: input.summary.slice(0, 180),
            readOnly: false
          }
        ])
        self.memory.noteSystem2SpecialistCompleted(pruned.prunedText, false)
        self.memory.setPendingVerifyDirective(
          "System-Two specialist timed out after partial workspace edits. Inspect existing files in the workspace WITHOUT `rm -rf` deleting working code, finish compiling/running the remaining steps, and verify all target outputs before stopping."
        )
      }
    })
  }

  checkStopCompletionEffect(input: {
    readonly assistantText: string
    readonly roundIndex: number
    readonly maxRounds: number
  }): Effect.Effect<ZeratulVerifyVerdict> {
    const self = this
    return Effect.gen(function* () {
      const endpoint = yield* self.resolveZealotEndpointEffect()
      const editsThisTurn = Math.max(0, self.memory.getEditEpoch() - self.turnStartEditEpoch)
      const solutionEditsThisTurn = Math.max(
        0,
        self.memory.getSolutionEditEpoch() - self.turnStartSolutionEditEpoch
      )
      const latestVer = self.memory.getLatestVerification()

      // Cap repair rejections at 5 per turn (and post-S2 verification nudges at 2) so turns never hang
      const goalSpec = self.memory.getGoalSpec()
      const isPostS2MutationStop = self.system2Escalations > 0 && isWorkspaceMutationGoal({ goalPrompt: goalSpec.objective, targetFiles: goalSpec.targetFiles })
      if (self.verifyRejects >= 5 || (isPostS2MutationStop && self.postS2VerifyRejects >= 2) || input.roundIndex + 1 >= input.maxRounds) {
        return { allowStop: true, label: "ACCEPT", latencyMs: 0, source: "layer1" }
      }
      const checklistItemCount = goalSpec.acceptanceCriteria.length + goalSpec.constraints.length
      const effectiveEditCount = self.system2Escalations > 0 || goalSpec.objective.includes("/tmp/") ? editsThisTurn : solutionEditsThisTurn
      const editSummary = self.memory.getEditHistory().slice(-3).map((e) => `${e.path} (${e.toolName}): ${e.diffSummary}`).join("; ")

      // Gate 1: Trailing-colon / no-tool intent auto-nudge (capped strictly at 2 nudges/turn).
      // Prevents premature exit when the model announces an action ("Reading ...:", "Let me check ...")
      // without emitting a tool call while the task is not yet verified green.
      if (
        !self.memory.isVerifiedGreen() &&
        self.noToolIntentNudges < NO_TOOL_INTENT_MAX_NUDGES_PER_TURN &&
        detectIncompleteActionAnnouncement(input.assistantText)
      ) {
        self.noToolIntentNudges += 1
        self.verifyRejects += 1
        self.memory.setPendingVerifyDirective(NO_TOOL_INTENT_NUDGE_DIRECTIVE)
        return {
          allowStop: false,
          label: "REJECT_NO_TOOL_INTENT",
          directive: NO_TOOL_INTENT_NUDGE_DIRECTIVE,
          latencyMs: 0,
          source: "layer1"
        }
      }

      // Bare / weights-only mode (0 tools on wire): skip tool-retry rejections, except post-S2 unverified mutation stops.
      const allowPostS2Verify = self.turnHadWorkspaceTools && isPostS2MutationStop && !self.memory.isVerifiedGreen() && self.postS2VerifyChecks === 0
      if (!self.lastRoundHadTools && !allowPostS2Verify) {
        return { allowStop: true, label: "ACCEPT", latencyMs: 0, source: "layer1" }
      }

      // Deterministic Step-0 Prompt-Derived Acceptance Gate (exact interface, anti-protocol-downgrade,
      // literal file-directive placement, no-mutation-after-verify, and post-cleanup daemon/path liveness).
      // Bounded at 3 rejections per turn so regex edge cases can never trigger an unbounded timeout spin.
      const promptGateEval = self.promptGate.evaluateStopGate()
      if (!promptGateEval.allowStop && promptGateEval.directive && self.verifyRejects < 3) {
        self.verifyRejects += 1
        self.memory.setPendingVerifyDirective(promptGateEval.directive)
        return {
          allowStop: false,
          label: "REJECT_PROMPT_GATE",
          directive: promptGateEval.directive,
          latencyMs: 0,
          source: "layer1"
        }
      }

      const verdict = yield* verifyTurnCompletionEffect({
        goalPrompt: goalSpec.objective,
        assistantText: input.assistantText,
        editCount: effectiveEditCount,
        ...(editSummary ? { editSummary } : {}),
        hasUnverifiedEdits: editsThisTurn > 0 && self.memory.hasUnverifiedEdits(),
        checklistItemCount,
        targetFiles: goalSpec.targetFiles,
        hasComprehensiveSelftest: self.memory.hasComprehensiveSelftestRun(),
        selftestRejects: self.selftestRejects,
        verifyRejects: self.verifyRejects,
        system2Escalations: self.system2Escalations,
        latestVerification: latestVer
          ? {
              command: latestVer.command,
              exitCode: latestVer.exitCode,
              passed: latestVer.passed,
              maskedFailure: latestVer.maskedFailure,
              prunedOutput: formatVerifyPrunedStdoutSnippet(latestVer.prunedOutput)
            }
          : undefined,
        endpoint,
        fetchImpl: self.init.fetchImpl
      })

      self.verifyMs += verdict.latencyMs
      if (verdict.latencyMs > 0) self.zealotCalls += 1
      if (isPostS2MutationStop) self.postS2VerifyChecks += 1

      if (!verdict.allowStop && verdict.directive) {
        self.verifyRejects += 1
        if (isPostS2MutationStop) self.postS2VerifyRejects += 1
        if (verdict.directive.includes("/tmp/selftest_verify")) self.selftestRejects += 1
        self.memory.setPendingVerifyDirective(verdict.directive)
      }

      return verdict
    })
  }

  getFenixExecReceipts(): ReadonlyArray<FenixExecReceiptV1> {
    return this.fenixExecReceipts
  }

  /**
   * Executes one of the 5 pinned Tier-1 `PMW1` WASI cartridges (`jq.wasm`, `rg.wasm`,
   * `sqlite3.wasm`, `tree-sitter.wasm`, `psionic-rc.wasm`) over a `FenixCowfsWorkspace`
   * with strict `FenixNamespace` `ro:`/`rw:` enforcement (`#15112`).
   */
  executeFenixWasiCartridgeEffect(
    request: FenixCartridgeRouteRequest
  ): Effect.Effect<FenixWasiRunResult> {
    return Effect.promise(() => getDefaultFenixWasiCartridgeRouter().run(request))
  }

  /**
   * Rehearses `K` candidate multi-file edits inside isolated in-memory Fenix `cowfs` branches
   * (zero disk copy), verifies each branch via `/dev/tassadar` or `FenixWasiRuntime`, scores with
   * `Zealot-PRM`, commits ONLY the winning branch, and discards all losers cleanly.
   */
  rehearseSpeculativeEditsEffect(
    input: RunSpeculativeFenixBranchesInput
  ): Effect.Effect<RunSpeculativeFenixBranchesResult> {
    return Effect.promise(async () => {
      const result = await runSpeculativeFenixBranches(input)
      for (const br of result.evaluations) {
        if (br.verification.receipt && br.verification.receipt.schema === "fenix_exec_receipt.v1") {
          this.fenixExecReceipts.push(br.verification.receipt)
        }
      }
      return result
    })
  }

  finalizeTurn(input: {
    readonly roundsExecuted: number
    readonly aborted?: boolean | undefined
    readonly failed?: boolean | undefined
  }): ZeratulTelemetryFrame {
    const wallMs = performance.now() - this.startedAtMs
    const totalS1Ms = this.routeMs + this.actionMs + this.evidenceMs + this.metaAttnMs + this.flagSecMs + this.verifyMs
    const latencies: ZeratulLatencyBreakdown = {
      routeMs: this.routeMs, ...(this.actionMs > 0 ? { actionMs: this.actionMs } : {}),
      evidenceMs: this.evidenceMs, metaAttnMs: this.metaAttnMs, flagSecMs: this.flagSecMs, verifyMs: this.verifyMs, totalMs: totalS1Ms, calls: this.zealotCalls
    }

    const latestVer = this.memory.getLatestVerification()
    const outcome: ZeratulTelemetryOutcome = input.aborted
      ? "aborted"
      : input.failed
        ? "failed"
        : latestVer && !latestVer.passed
          ? "rework_required"
          : "passed"

    return buildScrubbedZeratulTelemetryFrame({
      sessionId: this.init.sessionId,
      turnId: this.init.turnId,
      turnNumber: this.init.turnNumber,
      stackPin: this.stackPin,
      roundsExecuted: input.roundsExecuted,
      zealotLatenciesMs: latencies,
      craftedContextTokens: this.lastCraftedTokens,
      maxRoundCraftedTokens: this.maxRoundCraftedTokens,
      savedTokensVsAppend: this.totalSavedTokensVsAppend,
      evidenceHitRate: this.memory.getEvidenceHitRate(),
      flagSecFindings: this.memory.getTotalFlagSecFindingsCount(),
      verifyRejects: this.verifyRejects,
      system2Escalations: this.system2Escalations,
      outcome,
      wallMs,
      localTokens: this.localTokensUsed,
      cloudUsd: this.cloudUsdUsed,
      duplicateProbesBlocked: this.duplicateProbesBlockedThisTurn,
      noToolIntentNudges: this.noToolIntentNudges,
      ...(this.lastActionZone !== undefined ? { actionZone: this.lastActionZone } : {}),
      ...(this.lastLockedTool !== undefined ? { lockedTool: this.lastLockedTool } : {}),
      ...(this.lastActionZone !== undefined || this.actionMs > 0 ? { actionLatencyMs: this.actionMs } : {}),
      ...(this.fenixExecReceipts.length > 0
        ? {
            fenixExecReceipts: this.fenixExecReceipts.map(
              (r) => ({ ...r }) as Record<string, unknown>
            )
          }
        : {})
    })
  }
}
