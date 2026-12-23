/**
 * Layer 2 — Official Google Antigravity Harness (`antigravity-acp`) & Reusable ACP-to-ChatTurnEvent Bridge
 * (Psionic Code v0.3+ ONLY — strictly behind `#capabilities/delegates`, 0 bytes in v0.2).
 *
 * Drives `agy acp` (or any ACP v1/v2 stdio agent via Phase 4 `genericAcpHarness.ts`)
 * over `@openagentsinc/effect-acp`, translating live ACP `session/update` notifications
 * into Psionic Code's canonical `ChatTurnEvent` stream (`SubagentSessionLike`), with:
 *   - Parent permission-floor mapping (`mapPermissionModeToAntigravityMode`)
 *   - Approval & elicitation bridging (`session/request_permission`, `elicitation/create`)
 *   - Workspace/worktree path confinement (`isWithinAllowedWorkspaceRoots`, `isSafeWorktreeConfinedApproval`)
 *   - Diff synthesis & tool-output noise stripping (`antigravity-acp-helpers.ts`)
 *   - Session resumption (`session/load` / `session/resume`)
 *   - Quota/usage-limit classification (`classifyProviderUsageLimit`) for fallback to `psionic-cloud`
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import {
  AcpProtocolError,
  type AcpClientRequestHandlers,
  type AcpMcpServer,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { isSafeWorktreeConfinedApproval } from "@openagentsinc/agent/delegates/worktreeConfinement.ts"
import {
  encodeAcpChoiceValue,
  extractAntigravitySecurityWarning,
  isDefaultAcpModelSentinel,
  mapPermissionModeToAntigravityMode,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  stripAntigravityToolOutputNoise,
  synthesizeUnifiedDiffFromSnapshots
} from "@openagentsinc/shared/antigravity-acp-helpers.ts"
import {
  sanitizeSubagentMcpEnv,
  type McpManager,
  type SubagentMcpProxySession
} from "../mcp/client.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import {
  AcpTurnSteerController,
  SUPERSEDED_BY_STEER_REASON,
  disambiguateAcpQuestionOptions,
  executePreparedAcpAskQuestion,
  prepareElicitationAskQuestionPrompt,
  preparePermissionAskQuestionPrompt,
  resolveElicitationAskQuestionResponse,
  resolvePermissionAskQuestionResponse,
  type DisambiguatedAcpQuestionOption,
  type PreparedAcpAskQuestionPrompt,
  type PreparedAcpQuestionField,
  type RawAcpQuestionOption,
  type ResolveAcpAskQuestionInput,
  type StructuredFieldAnswerInput
} from "./acpAskQuestionBridge.ts"
import {
  classifyProviderUsageLimit,
  type ProviderUsageLimit,
  type ProviderUsageLimitProvider
} from "@openagentsinc/shared/provider-adapter-core.ts"
import type { PriorConversationHandoffTurn } from "../capabilities/delegates.types.ts"
import { makeToolCallId } from "../contracts/ids.ts"
import {
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ChatTurnEvent } from "../chat/provider.ts"
import type { PsionicParentForkSnapshot, SubagentSessionLike } from "../chat/subagent.ts"
import {
  SubagentHarnessError,
  type SubagentBillingSource,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput
} from "../chat/subagentHarnesses.ts"
import { AcpWarmProcessPool, type AcpPoolLaunchSpec } from "./antigravityPool.ts"
import {
  ANTIGRAVITY_QUOTA_CACHE_TTL_MS,
  buildSanitizedAntigravityEnv,
  formatAntigravitySetupReport,
  probeAntigravityRuntime,
  type AntigravityProbeResult,
  type AntigravityRuntimeOptions
} from "./antigravityRuntime.ts"
import {
  ANTIGRAVITY_MODELS,
  asNum,
  asObj,
  asStr,
  classifySoftEndTurnUsageLimit,
  DEFAULT_AGY_PROMPT_TIMEOUT_MS,
  DEFAULT_MAX_ACP_HANDOFF_CHARS,
  escapeConversationHandoffTags,
  extractPathsFromToolArgs,
  extractTextFromUpdate,
  isSensitiveAcpProtectedPath,
  isWithinAllowedWorkspaceRoots,
  makeSubagentTurnStreamFailure,
  MAX_ACP_SYMLINK_DEPTH,
  MAX_ACP_TERMINAL_PREVIEW_CHARS,
  MAX_AGY_FS_READ_BYTES,
  MAX_SOFT_QUOTA_BANNER_CHARS,
  projectChatMessagesToHandoffTurns,
  resolveCanonicalPathSafe,
  stripAcpModeUpdateNoise,
  synthesizePriorConversationHandoff,
  type SubagentTurnStreamFailure,
  type SubagentTurnStreamFailureKind,
  type SynthesizeConversationHandoffInput,
  type SynthesizedConversationHandoff,
  type WorkspaceRootConfinementOptions
} from "./antigravityHarnessHelpers.ts"

export {
  AcpTurnSteerController,
  SUPERSEDED_BY_STEER_REASON,
  classifySoftEndTurnUsageLimit,
  DEFAULT_AGY_PROMPT_TIMEOUT_MS,
  DEFAULT_MAX_ACP_HANDOFF_CHARS,
  disambiguateAcpQuestionOptions,
  escapeConversationHandoffTags,
  isSensitiveAcpProtectedPath,
  isWithinAllowedWorkspaceRoots,
  makeSubagentTurnStreamFailure,
  MAX_ACP_SYMLINK_DEPTH,
  MAX_ACP_TERMINAL_PREVIEW_CHARS,
  MAX_AGY_FS_READ_BYTES,
  MAX_SOFT_QUOTA_BANNER_CHARS,
  prepareElicitationAskQuestionPrompt,
  preparePermissionAskQuestionPrompt,
  projectChatMessagesToHandoffTurns,
  resolveCanonicalPathSafe,
  resolveElicitationAskQuestionResponse,
  resolvePermissionAskQuestionResponse,
  stripAcpModeUpdateNoise,
  synthesizePriorConversationHandoff,
  type DisambiguatedAcpQuestionOption,
  type PreparedAcpAskQuestionPrompt,
  type PreparedAcpQuestionField,
  type RawAcpQuestionOption,
  type ResolveAcpAskQuestionInput,
  type StructuredFieldAnswerInput,
  type SubagentTurnStreamFailure,
  type SubagentTurnStreamFailureKind,
  type SynthesizeConversationHandoffInput,
  type SynthesizedConversationHandoff,
  type WorkspaceRootConfinementOptions
}
export interface CaptureRequestGuardOptions {
  readonly signal?: AbortSignal | undefined
  readonly isTurnActive?: (() => boolean) | undefined
  readonly getTurnGeneration?: (() => number) | undefined
  readonly getActiveSessionId?: (() => string | undefined) | undefined
  readonly requestSessionId?: string | undefined
}
/**
 * Captures the turn generation and liveness state at the start of an ACP client callback
 * (`fs/read_text_file`, `fs/write_text_file`, `session/request_permission`, `elicitation/create`)
 * and throws fail-closed if re-checked after an `await` once the turn has aborted, ended,
 * or advanced to a new generation.
 */
export function captureRequestGuard(options: CaptureRequestGuardOptions): () => void {
  const capturedGeneration = options.getTurnGeneration?.()
  return () => {
    if (options.signal?.aborted) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: "ACP turn aborted; late callback rejected."
      })
    }
    if (options.isTurnActive && !options.isTurnActive()) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: "ACP turn is no longer active; late callback rejected."
      })
    }
    if (
      capturedGeneration !== undefined &&
      options.getTurnGeneration &&
      options.getTurnGeneration() !== capturedGeneration
    ) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: "ACP turn generation changed; stale callback rejected."
      })
    }
    const activeSid = options.getActiveSessionId?.()
    if (
      activeSid &&
      options.requestSessionId &&
      options.requestSessionId.length > 0 &&
      options.requestSessionId !== activeSid
    ) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: `ACP callback sessionId '${options.requestSessionId}' does not match active session '${activeSid}'.`
      })
    }
  }
}
export interface ConfinedAcpClientHandlersOptions {
  readonly allowedRoots: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly worktreeRoot?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly readOnly: boolean
  readonly signal?: AbortSignal | undefined
  readonly isTurnActive?: (() => boolean) | undefined
  readonly getTurnGeneration?: (() => number) | undefined
  readonly getActiveSessionId?: (() => string | undefined) | undefined
  readonly onFileWritten?: ((canonicalPath: string) => void) | undefined
  readonly getApprovalHandler: () => StructuredToolApprovalHandler | undefined
  readonly getAskUserQuestionHandler?: (() => AskUserQuestionHandler | undefined) | undefined
  readonly steerController?: AcpTurnSteerController | undefined
  readonly onQuestionSupersededBySteer?:
    | ((info: { readonly message: string; readonly steerPrompt: string }) => void)
    | undefined
}
/**
 * Build workspace-confined ACP client callback handlers (`fs/read_text_file`,
 * `fs/write_text_file`, `session/request_permission`, `elicitation/create`).
 * Reused by both `antigravity-acp` (Phase 3) and `genericAcpHarness` (Phase 4).
 */
export function buildConfinedAcpClientHandlers(
  options: ConfinedAcpClientHandlersOptions
): AcpClientRequestHandlers {
  const fileSnapshots = new Map<string, string>()
  const baseCwd = options.worktreeRoot ?? options.cwd ?? options.allowedRoots[0]
  const makeGuard = (params: unknown): (() => void) => {
    const obj = asObj(params)
    const reqSid = asStr(obj["sessionId"])
    return captureRequestGuard({
      signal: options.signal,
      isTurnActive: options.isTurnActive,
      getTurnGeneration: options.getTurnGeneration,
      getActiveSessionId: options.getActiveSessionId,
      requestSessionId: reqSid || undefined
    })
  }
  return {
    fsReadTextFile: (params) =>
      Effect.tryPromise({
        try: async () => {
          const assertTurnCurrent = makeGuard(params)
          assertTurnCurrent()
          const obj = asObj(params)
          const rawPath = asStr(obj["path"] ?? obj["filePath"])
          if (!rawPath) {
            throw new AcpProtocolError({
              code: -32602,
              errorMessage: "fs/read_text_file requires a non-empty path."
            })
          }
          const resolvedInput = baseCwd ? path.resolve(baseCwd, rawPath) : path.resolve(rawPath)
          if (
            !isWithinAllowedWorkspaceRoots(resolvedInput, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots or targets a protected directory.`
            })
          }
          const canonTarget = resolveCanonicalPathSafe(resolvedInput)
          if (!canonTarget) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' could not be safely canonicalized.`
            })
          }
          const stat = await fsp.stat(canonTarget)
          assertTurnCurrent()
          if (
            !isWithinAllowedWorkspaceRoots(canonTarget, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' escaped allowed workspace roots during read.`
            })
          }
          if (stat.size > MAX_AGY_FS_READ_BYTES) {
            const fd = await fsp.open(
              canonTarget,
              fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
            )
            try {
              const buf = Buffer.alloc(MAX_AGY_FS_READ_BYTES)
              const { bytesRead } = await fd.read(buf, 0, MAX_AGY_FS_READ_BYTES, 0)
              assertTurnCurrent()
              return { content: buf.subarray(0, bytesRead).toString("utf8"), truncated: true }
            } finally {
              await fd.close()
            }
          }
          const fd = await fsp.open(
            canonTarget,
            fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
          )
          let content: string
          try {
            content = await fd.readFile({ encoding: "utf8" })
          } finally {
            await fd.close()
          }
          assertTurnCurrent()
          fileSnapshots.set(canonTarget, content)
          return { content }
        },
        catch: (err) =>
          err instanceof AcpProtocolError
            ? err
            : new AcpProtocolError({
                code: -32002,
                errorMessage: err instanceof Error ? err.message : String(err)
              })
      }),
    fsWriteTextFile: (params) =>
      Effect.tryPromise({
        try: async () => {
          const assertTurnCurrent = makeGuard(params)
          assertTurnCurrent()
          const obj = asObj(params)
          const rawPath = asStr(obj["path"] ?? obj["filePath"])
          const content = asStr(obj["content"])
          if (options.readOnly) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage:
                "Subagent is running in read-only mode; fs/write_text_file is forbidden."
            })
          }
          if (!rawPath) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots.`
            })
          }
          const resolvedInput = baseCwd ? path.resolve(baseCwd, rawPath) : path.resolve(rawPath)
          if (
            !isWithinAllowedWorkspaceRoots(resolvedInput, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots or targets a protected directory.`
            })
          }
          const canonTarget = resolveCanonicalPathSafe(resolvedInput)
          if (!canonTarget) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' could not be safely canonicalized.`
            })
          }
          await fsp.mkdir(path.dirname(canonTarget), { recursive: true })
          assertTurnCurrent()
          if (
            !isWithinAllowedWorkspaceRoots(canonTarget, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' escaped allowed workspace roots after directory creation.`
            })
          }
          try {
            const leafStat = await fsp.lstat(canonTarget)
            if (leafStat.isSymbolicLink()) {
              throw new AcpProtocolError({
                code: -32001,
                errorMessage: `Refusing to write through symbolic link leaf '${rawPath}'.`
              })
            }
          } catch (lstatErr) {
            if (lstatErr instanceof AcpProtocolError) throw lstatErr
            const code = (lstatErr as NodeJS.ErrnoException | undefined)?.code
            if (code !== "ENOENT") {
              throw lstatErr
            }
          }
          assertTurnCurrent()
          const before = fileSnapshots.get(canonTarget) ?? ""
          const writeFlags =
            fs.constants.O_WRONLY |
            fs.constants.O_CREAT |
            fs.constants.O_TRUNC |
            (fs.constants.O_NOFOLLOW ?? 0)
          const fh = await fsp.open(canonTarget, writeFlags, 0o666)
          try {
            assertTurnCurrent()
            await fh.writeFile(content, "utf8")
          } finally {
            await fh.close()
          }
          fileSnapshots.set(canonTarget, content)
          options.onFileWritten?.(canonTarget)
          const diff = synthesizeUnifiedDiffFromSnapshots(rawPath, before, content)
          return { ok: true, ...(diff ? { diff } : {}) }
        },
        catch: (err) =>
          err instanceof AcpProtocolError
            ? err
            : new AcpProtocolError({
                code: -32002,
                errorMessage: err instanceof Error ? err.message : String(err)
              })
      }),
    requestPermission: (params) =>
      Effect.promise(async () => {
        const assertTurnCurrent = makeGuard(params)
        try {
          assertTurnCurrent()
        } catch {
          return { outcome: { outcome: "cancelled" } }
        }
        const obj = asObj(params)
        const permissionQuestion = preparePermissionAskQuestionPrompt(obj)
        if (permissionQuestion) {
          const answerInput = await executePreparedAcpAskQuestion({
            prompt: permissionQuestion,
            getAskUserQuestionHandler: options.getAskUserQuestionHandler,
            getApprovalHandler: options.getApprovalHandler,
            steerController: options.steerController,
            turnSignal: options.signal,
            onSupersededBySteer: options.onQuestionSupersededBySteer
          })
          if (answerInput.cancelReason !== SUPERSEDED_BY_STEER_REASON) {
            try {
              assertTurnCurrent()
            } catch {
              return { outcome: { outcome: "cancelled" } }
            }
          }
          return resolvePermissionAskQuestionResponse(permissionQuestion, answerInput) as {
            readonly outcome:
              | { readonly outcome: "cancelled" }
              | { readonly outcome: "selected"; readonly optionId: string }
          }
        }
        const toolCall = asObj(obj["toolCall"])
        const title = asStr(toolCall["title"] ?? obj["title"] ?? "Antigravity tool permission")
        const rawInput = asObj(toolCall["rawInput"])
        const command = asStr(rawInput["command"] ?? rawInput["CommandLine"] ?? obj["command"])
        const locations = Array.isArray(toolCall["locations"]) ? toolCall["locations"] : []
        const filePaths = locations
          .map((loc) => asStr(asObj(loc)["path"]))
          .filter((p) => p.length > 0)
        const optionsList = Array.isArray(obj["options"])
          ? obj["options"].map((o) => {
              const oo = asObj(o)
              return {
                optionId: asStr(oo["optionId"]),
                name: asStr(oo["name"]),
                kind: asStr(oo["kind"])
              }
            })
          : []
        const allowOption =
          optionsList.find((o) => o.kind.includes("allow_once")) ??
          optionsList.find((o) => o.kind.includes("allow")) ??
          optionsList[0]
        const rejectOption =
          optionsList.find((o) => o.kind.includes("reject")) ??
          optionsList.find((o) => o.kind.includes("deny")) ??
          optionsList[optionsList.length - 1]
        const secWarning = extractAntigravitySecurityWarning(obj)
        if (options.readOnly || options.permissionMode === "dontAsk") {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }
        if (options.permissionMode === "bypassPermissions" && !secWarning && allowOption) {
          return { outcome: { outcome: "selected", optionId: allowOption.optionId } }
        }
        if (
          options.permissionMode === "acceptEdits" &&
          options.worktreeRoot &&
          allowOption &&
          isSafeWorktreeConfinedApproval({
            toolOrTitle: title,
            commandText: command,
            filePaths,
            worktreeRoot: options.worktreeRoot,
            hasSecurityWarning: Boolean(secWarning),
            readOnlyMode: options.readOnly
          })
        ) {
          return { outcome: { outcome: "selected", optionId: allowOption.optionId } }
        }
        const handler = options.getApprovalHandler()
        if (!handler) {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }
        const rawDecision = await handler({
          toolName: "antigravity_tool",
          summary: title,
          rawArgs: JSON.stringify({
            command,
            filePaths,
            ...(secWarning ? { securityWarning: secWarning } : {})
          }),
          reason: secWarning ? `Security warning: ${secWarning}` : undefined
        })
        try {
          assertTurnCurrent()
        } catch {
          return { outcome: { outcome: "cancelled" } }
        }
        const normalized = normalizeToolApprovalDecision(rawDecision)
        if (normalized.kind === "deny") {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }
        return {
          outcome: allowOption
            ? { outcome: "selected", optionId: allowOption.optionId }
            : { outcome: "cancelled" }
        }
      }),
    elicitationCreate: (params) =>
      Effect.promise(async () => {
        const assertTurnCurrent = makeGuard(params)
        try {
          assertTurnCurrent()
        } catch {
          return { action: "decline" }
        }
        const prepared = prepareElicitationAskQuestionPrompt(asObj(params))
        const answerInput = await executePreparedAcpAskQuestion({
          prompt: prepared,
          getAskUserQuestionHandler: options.getAskUserQuestionHandler,
          getApprovalHandler: options.getApprovalHandler,
          steerController: options.steerController,
          turnSignal: options.signal,
          onSupersededBySteer: options.onQuestionSupersededBySteer
        })
        if (answerInput.cancelReason !== SUPERSEDED_BY_STEER_REASON) {
          try {
            assertTurnCurrent()
          } catch {
            return { action: "decline" }
          }
        }
        return resolveElicitationAskQuestionResponse(prepared, answerInput)
      })
  }
}
export interface AcpHandoffFallbackInfo {
  readonly resumedViaHandoffFallback: true
  readonly failedSessionId: string
  readonly newSessionId: string
  readonly loadError: string
  readonly truncated: boolean
  readonly omittedChars: number
  readonly omittedTurns: number
  readonly warning: string
}
export interface AcpPromptTurnStreamOptions {
  readonly pool: AcpWarmProcessPool
  readonly launchSpec: Omit<AcpPoolLaunchSpec, "clientHandlers">
  readonly harnessId: string
  readonly providerHint?: ProviderUsageLimitProvider | undefined
  readonly model?: string | undefined
  readonly effort?: ReasoningEffortProfile | undefined
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly worktreeRoot?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly readOnly: boolean
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly mcpManager?: McpManager | undefined
  readonly allowedMcpServerNames?: ReadonlyArray<string> | undefined
  readonly onAskUserQuestion?: AskUserQuestionHandler | undefined
  readonly steerCancelGraceMs?: number | undefined
  readonly resumeSessionId?: string | undefined
  readonly fallbackHandoffContext?: string | undefined
  readonly priorTurns?: ReadonlyArray<PriorConversationHandoffTurn> | undefined
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly forkTurns?: number | undefined
  readonly evidenceBriefing?: string | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly maxHandoffChars?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onSessionId?: ((sessionId: string) => void) | undefined
  readonly onQuotaError?:
    | ((resetsAtMs: number | null, usageLimit: ProviderUsageLimit) => void)
    | undefined
  readonly onHandoffFallback?: ((info: AcpHandoffFallbackInfo) => void) | undefined
  readonly onQuestionSupersededBySteer?:
    | ((info: { readonly message: string; readonly steerPrompt: string }) => void)
    | undefined
  readonly onTurnCompleted?:
    | ((summary: {
        readonly sessionId: string
        readonly userPrompt: string
        readonly assistantText: string
        readonly modifiedFiles: ReadonlyArray<string>
        readonly resumedViaHandoffFallback: boolean
      }) => void)
    | undefined
}

/**
 * Reusable Effect `SubagentSessionLike` backed by any ACP v1/v2 stdio subprocess.
 * Shared by Official Google Antigravity (`antigravity-acp`) and Phase 4 Generic ACP Harnesses.
 */
export function createAcpSubagentSession(options: AcpPromptTurnStreamOptions): SubagentSessionLike {
  let turnGenerationSeq = 0
  let activeTurnSteerController: AcpTurnSteerController | undefined
  const bufferedPreTurnSteers: Array<string> = []

  return {
    steer: (prompt: string) => {
      if (activeTurnSteerController) {
        activeTurnSteerController.enqueueSteer(prompt)
      } else if (prompt.trim().length > 0) {
        bufferedPreTurnSteers.push(prompt.trim())
      }
    },
    streamTurn: (userPrompt, turnOptions) =>
      Stream.callback<ChatTurnEvent, { readonly message: string }>((queue) =>
        Effect.gen(function* () {
          const allowedRoots = options.worktreeRoot ? [options.worktreeRoot] : [options.cwd]
          turnGenerationSeq += 1
          const currentTurnGen = turnGenerationSeq
          let turnActive = true
          let activeSessionId: string | undefined
          let fsWriteCount = 0
          let questionSupersededInRound = false
          const writtenFiles = new Set<string>()
          const steerController = new AcpTurnSteerController()
          activeTurnSteerController = steerController
          for (const s of bufferedPreTurnSteers.splice(0, bufferedPreTurnSteers.length)) {
            steerController.enqueueSteer(s)
          }
          const clientHandlers = buildConfinedAcpClientHandlers({
            allowedRoots,
            cwd: options.cwd,
            homeDir: options.homeDir,
            worktreeRoot: options.worktreeRoot,
            permissionMode: options.permissionMode,
            readOnly: options.readOnly,
            signal: turnOptions?.signal,
            isTurnActive: () => turnActive,
            getTurnGeneration: () => (turnActive ? currentTurnGen : currentTurnGen + 1),
            getActiveSessionId: () => activeSessionId,
            onFileWritten: (canonPath) => {
              fsWriteCount += 1
              writtenFiles.add(canonPath)
            },
            getApprovalHandler: () => turnOptions?.onApprovalRequest,
            getAskUserQuestionHandler: () => options.onAskUserQuestion,
            steerController,
            onQuestionSupersededBySteer: (info) => {
              questionSupersededInRound = true
              options.onQuestionSupersededBySteer?.(info)
              Queue.offerUnsafe(queue, {
                _tag: "SystemOneNotice",
                component: "steer",
                summary: `Pending question declined (${SUPERSEDED_BY_STEER_REASON}); delivering steering prompt.`,
                latencyMs: 0,
                fallback: false
              })
            }
          })
          const runFiber = Effect.gen(function* () {
            let proxySession: SubagentMcpProxySession | undefined
            if (
              options.mcpManager &&
              (typeof options.mcpManager.hasProxyableHttpServers !== "function" ||
                options.mcpManager.hasProxyableHttpServers(options.allowedMcpServerNames))
            ) {
              proxySession = yield* Effect.promise(() =>
                options.mcpManager!.mintSubagentMcpProxySession({
                  allowedServerNames: options.allowedMcpServerNames
                })
              )
            }
            const sanitizedEnv = proxySession
              ? proxySession.sanitizeChildEnv(options.launchSpec.env)
              : sanitizeSubagentMcpEnv(options.launchSpec.env, { homeDir: options.homeDir })
            const effectiveMcpServers: ReadonlyArray<AcpMcpServer> | undefined =
              options.mcpServers ??
              (proxySession && proxySession.acpMcpServers.length > 0
                ? proxySession.acpMcpServers
                : undefined)

            const leaseResult = yield* Effect.result(
              options.pool.acquire({
                ...options.launchSpec,
                env: sanitizedEnv,
                clientHandlers
              })
            )
            if (leaseResult._tag === "Failure") {
              proxySession?.revoke()
              turnActive = false
              if (activeTurnSteerController === steerController) {
                activeTurnSteerController = undefined
              }
              yield* Queue.fail(
                queue,
                makeSubagentTurnStreamFailure({
                  kind: "SpawnFailed",
                  harness: options.harnessId,
                  code: "launch_failed",
                  message: `Failed to start ${options.harnessId} ACP process: ${leaseResult.failure.message}`,
                  retryable: true,
                  toolCallsCount: 0
                })
              )
              return
            }
            const lease = leaseResult.success
            let hadError = false
            let hadQuotaError = false
            let quotaResetAtMs: number | null = null
            let finalText = ""
            let finalReasoning = ""
            let inputTokens = 0
            let outputTokens = 0
            let toolCallsCount = 0
            const seenToolIds = new Set<string>()
            const toolStartedAt = new Map<string, number>()
            const abortSignalGate = yield* Deferred.make<void>()
            const cancelWatcherFiber = yield* Deferred.await(abortSignalGate).pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  activeSessionId
                    ? lease.client.session
                        .cancel({ sessionId: activeSessionId })
                        .pipe(Effect.ignore)
                    : Effect.void
                )
              ),
              Effect.forkChild
            )
            const onAbort = () => {
              turnActive = false
              Deferred.doneUnsafe(abortSignalGate, Exit.void)
            }
            if (turnOptions?.signal) {
              if (turnOptions.signal.aborted) {
                turnActive = false
                yield* Fiber.interrupt(cancelWatcherFiber)
                yield* lease.invalidate()
                yield* Queue.fail(
                  queue,
                  makeSubagentTurnStreamFailure({
                    kind: "Cancelled",
                    harness: options.harnessId,
                    code: "protocol_error",
                    message: "Aborted before start.",
                    retryable: false,
                    toolCallsCount: 0
                  })
                )
                return
              }
              turnOptions.signal.addEventListener("abort", onAbort, { once: true })
            }
            const unregisterUpdate = lease.client.onSessionUpdate(
              (envelope: AcpSessionUpdateEnvelope) => {
                if (
                  activeSessionId &&
                  envelope.sessionId &&
                  envelope.sessionId !== activeSessionId
                ) {
                  return
                }
                const update = asObj(envelope.update)
                const updateMeta = asObj(update["_meta"] ?? envelope._meta)
                const isReset = updateMeta["reset"] === true
                const isRetry = updateMeta["retry"] === true
                const kind = asStr(envelope.update.sessionUpdate)
                if (kind === "agent_thought_chunk") {
                  if (isReset || (isRetry && finalText.length > 0)) {
                    finalReasoning = ""
                    finalText = ""
                    Queue.offerUnsafe(queue, {
                      _tag: "SystemOneNotice",
                      component: "round_discard",
                      summary: "ACP stream retry reset",
                      latencyMs: 0,
                      fallback: true
                    })
                  }
                  const text = extractTextFromUpdate(update)
                  if (text.length > 0) {
                    finalReasoning += text
                    Queue.offerUnsafe(queue, { _tag: "ReasoningDelta", text })
                  }
                  return
                }
                if (kind === "agent_message_chunk") {
                  if (isReset) {
                    finalText = ""
                    Queue.offerUnsafe(queue, {
                      _tag: "SystemOneNotice",
                      component: "round_discard",
                      summary: "ACP stream retry reset",
                      latencyMs: 0,
                      fallback: true
                    })
                  }
                  const rawChunk = extractTextFromUpdate(update)
                  const text = stripAcpModeUpdateNoise(rawChunk)
                  if (text.length > 0) {
                    finalText += text
                    Queue.offerUnsafe(queue, { _tag: "Delta", text })
                  }
                  return
                }
                if (kind === "tool_call") {
                  const normalized = normalizeAntigravityToolInvocation({
                    rawTitle: asStr(update["title"]),
                    rawKind: asStr(update["kind"]),
                    rawInput: asObj(update["rawInput"])
                  })
                  const id = makeToolCallId(asStr(update["toolCallId"]) || `acp-${Date.now()}`)
                  if (!seenToolIds.has(id)) {
                    seenToolIds.add(id)
                    toolCallsCount += 1
                  }
                  toolStartedAt.set(id, Date.now())
                  for (const p of extractPathsFromToolArgs(normalized.input)) {
                    writtenFiles.add(p)
                  }
                  Queue.offerUnsafe(queue, {
                    _tag: "ToolCallStart",
                    id,
                    name: normalized.toolName,
                    summary: normalized.title || normalized.toolName
                  })
                  return
                }
                if (kind === "tool_call_update") {
                  const rawId = asStr(update["toolCallId"]) || "acp-tool"
                  const id = makeToolCallId(rawId)
                  if (!seenToolIds.has(id)) {
                    seenToolIds.add(id)
                    toolCallsCount += 1
                  }
                  const status = asStr(update["status"]).toLowerCase()
                  const title = asStr(update["title"]) || "tool"
                  const rawOutput = stripAntigravityToolOutputNoise(extractTextFromUpdate(update))
                  const preview = rawOutput.slice(0, MAX_ACP_TERMINAL_PREVIEW_CHARS)
                  if (status === "completed" || status === "failed" || status === "cancelled") {
                    const started = toolStartedAt.get(id) ?? Date.now()
                    toolStartedAt.delete(id)
                    Queue.offerUnsafe(queue, {
                      _tag: "ToolCallResult",
                      id,
                      name: title,
                      summary: title,
                      preview: preview || status,
                      ok: status === "completed",
                      durationMs: Math.max(0, Date.now() - started)
                    })
                  } else if (preview.length > 0) {
                    Queue.offerUnsafe(queue, {
                      _tag: "ToolCallProgress",
                      id,
                      name: title,
                      detail: preview.slice(0, 160)
                    })
                  }
                  return
                }
                if (kind === "plan") {
                  const plan = normalizeAntigravityPlanUpdate(update)
                  if (plan && plan.entries.length > 0) {
                    const active =
                      plan.entries.find((s) => s.status === "in_progress") ?? plan.entries[0]!
                    Queue.offerUnsafe(queue, {
                      _tag: "SystemOneNotice",
                      component: options.harnessId,
                      summary: active.content,
                      latencyMs: 0,
                      fallback: false
                    })
                  }
                  return
                }
                if (kind === "usage_update") {
                  const inp = asNum(update["inputTokens"] ?? update["promptTokens"])
                  const outp = asNum(update["outputTokens"] ?? update["completionTokens"])
                  if (inp !== undefined) inputTokens = Math.max(inputTokens, inp)
                  if (outp !== undefined) outputTokens = Math.max(outputTokens, outp)
                }
              }
            )
            try {
              const sessionCwd = options.worktreeRoot ?? options.cwd
              let resumedViaHandoffFallback = false
              let loadFailureReason: string | undefined
              if (options.resumeSessionId) {
                const rawInit = asObj(lease.initResult.raw)
                const rawCaps = asObj(rawInit["agentCapabilities"] ?? rawInit["capabilities"])
                const explicitlyUnsupported =
                  rawCaps["loadSession"] === false &&
                  !lease.initResult.agentCapabilities.session.resume
                if (explicitlyUnsupported) {
                  loadFailureReason = "session/load unsupported by agent capabilities"
                } else {
                  const loadRes = yield* Effect.result(
                    lease.client.session.load({
                      sessionId: options.resumeSessionId,
                      cwd: sessionCwd,
                      ...(effectiveMcpServers ? { mcpServers: effectiveMcpServers } : {})
                    })
                  )
                  if (loadRes._tag === "Success") {
                    activeSessionId = options.resumeSessionId
                  } else {
                    loadFailureReason = loadRes.failure.message
                  }
                }
              }
              if (!activeSessionId) {
                const createdRes = yield* Effect.result(
                  lease.client.session.new({
                    cwd: sessionCwd,
                    ...(effectiveMcpServers ? { mcpServers: effectiveMcpServers } : {})
                  })
                )
                if (createdRes._tag === "Failure") {
                  hadError = true
                  const newErrMsg = createdRes.failure.message
                  const newQuota = classifyProviderUsageLimit({
                    text: newErrMsg,
                    provider: options.providerHint,
                    nowMs: options.nowMs?.()
                  })
                  if (newQuota) {
                    hadQuotaError = true
                    quotaResetAtMs = newQuota.resetAtMs ?? null
                    options.onQuotaError?.(quotaResetAtMs, newQuota)
                  }
                  yield* Queue.fail(
                    queue,
                    makeSubagentTurnStreamFailure({
                      kind: newQuota ? "UsageLimitFailure" : "SpawnFailed",
                      harness: options.harnessId,
                      code: newQuota ? "quota_exhausted" : "launch_failed",
                      message: `${options.harnessId} session/new failed: ${newErrMsg}`,
                      retryable: true,
                      resetsAtMs: quotaResetAtMs,
                      toolCallsCount: 0,
                      usageLimit: newQuota ?? undefined
                    })
                  )
                  return
                }
                activeSessionId = createdRes.success.sessionId
                if (options.resumeSessionId) {
                  resumedViaHandoffFallback = true
                }
              }
              const sid = activeSessionId
              options.onSessionId?.(sid)
              let promptBlocks: ReadonlyArray<Readonly<Record<string, unknown>>> = [
                { type: "text", text: userPrompt }
              ]
              if (resumedViaHandoffFallback && options.resumeSessionId) {
                const synthesized = synthesizePriorConversationHandoff({
                  resumeSessionId: options.resumeSessionId,
                  loadFailureReason,
                  fallbackHandoffContext: options.fallbackHandoffContext,
                  priorTurns: options.priorTurns,
                  parentForkSnapshot: options.parentForkSnapshot,
                  forkTurns: options.forkTurns,
                  evidenceBriefing: options.evidenceBriefing,
                  modifiedFiles: options.modifiedFiles,
                  maxChars: options.maxHandoffChars
                })
                const warning =
                  `ACP session/load failed for '${options.resumeSessionId}'` +
                  `${loadFailureReason ? ` (${loadFailureReason})` : ""}; ` +
                  `resumed on fresh session '${sid}' with <prior_conversation_handoff> (resumedViaHandoffFallback=true, truncated=${String(synthesized.truncated)}).`
                options.onHandoffFallback?.({
                  resumedViaHandoffFallback: true,
                  failedSessionId: options.resumeSessionId,
                  newSessionId: sid,
                  loadError: loadFailureReason ?? "session/load unsupported",
                  truncated: synthesized.truncated,
                  omittedChars: synthesized.omittedChars,
                  omittedTurns: synthesized.omittedTurns,
                  warning
                })
                Queue.offerUnsafe(queue, {
                  _tag: "SystemOneNotice",
                  component: options.harnessId,
                  summary: warning,
                  latencyMs: 0,
                  fallback: true
                })
                if (/^\/[a-zA-Z]/.test(userPrompt.trimStart())) {
                  promptBlocks = [
                    { type: "text", text: synthesized.envelope },
                    { type: "text", text: userPrompt }
                  ]
                } else {
                  promptBlocks = [
                    { type: "text", text: `${synthesized.envelope}\n\n${userPrompt}` }
                  ]
                }
              }
              const mappedMode = options.readOnly
                ? "plan"
                : mapPermissionModeToAntigravityMode(
                    options.permissionMode === "auto" ? "default" : options.permissionMode
                  )
              yield* Effect.result(
                lease.client.session.setMode({ sessionId: sid, modeId: mappedMode })
              )
              if (options.model && !isDefaultAcpModelSentinel(options.model)) {
                yield* Effect.result(
                  lease.client.session.setConfigOption({
                    sessionId: sid,
                    configId: "model",
                    value: encodeAcpChoiceValue(options.model)
                  })
                )
              }
              if (options.effort && options.effort !== "auto" && options.effort !== "off") {
                yield* Effect.result(
                  lease.client.session.setConfigOption({
                    sessionId: sid,
                    configId: "thought_level",
                    value: encodeAcpChoiceValue(options.effort)
                  })
                )
              }
              const steerGraceMs = Math.max(20, options.steerCancelGraceMs ?? 150)
              const runPromptWithSteerLoop = Effect.gen(function* () {
                let currentBlocks = promptBlocks
                for (;;) {
                  questionSupersededInRound = false
                  const steerFiredGate = yield* Deferred.make<void>()
                  const unsubSteer = steerController.onSteer(() => {
                    Deferred.doneUnsafe(steerFiredGate, Exit.void)
                  })
                  const graceCancelFiber = yield* Deferred.await(steerFiredGate).pipe(
                    Effect.andThen(Effect.sleep(Duration.millis(steerGraceMs))),
                    Effect.andThen(
                      lease.client.session.cancel({ sessionId: sid }).pipe(Effect.ignore)
                    ),
                    Effect.forkChild
                  )
                  const res = yield* Effect.result(
                    lease.client.session.prompt(
                      { sessionId: sid, prompt: currentBlocks },
                      { timeoutMs: DEFAULT_AGY_PROMPT_TIMEOUT_MS }
                    )
                  ).pipe(
                    Effect.ensuring(
                      Effect.sync(() => {
                        unsubSteer()
                      }).pipe(Effect.andThen(Fiber.interrupt(graceCancelFiber)))
                    )
                  )

                  const steered = steerController.drainPendingSteerPrompts()
                  if (steered.length > 0 && turnActive && !turnOptions?.signal?.aborted) {
                    if (questionSupersededInRound) {
                      finalText = ""
                    }
                    currentBlocks = [{ type: "text", text: steered.join("\n\n") }]
                    continue
                  }
                  return res
                }
              })
              const promptRes = yield* runPromptWithSteerLoop
              const effectiveToolCount = toolCallsCount + fsWriteCount
              if (promptRes._tag === "Failure") {
                hadError = true
                const errMsg = promptRes.failure.message
                const quotaLimit = classifyProviderUsageLimit({
                  text: errMsg,
                  provider: options.providerHint,
                  nowMs: options.nowMs?.()
                })
                if (quotaLimit) {
                  hadQuotaError = true
                  quotaResetAtMs = quotaLimit.resetAtMs ?? null
                  options.onQuotaError?.(quotaResetAtMs, quotaLimit)
                  yield* Queue.fail(
                    queue,
                    makeSubagentTurnStreamFailure({
                      kind: "UsageLimitFailure",
                      harness: options.harnessId,
                      code: "quota_exhausted",
                      message: `${options.harnessId} quota limit reached: ${quotaLimit.message}`,
                      retryable: true,
                      resetsAtMs: quotaResetAtMs,
                      toolCallsCount: effectiveToolCount,
                      usageLimit: quotaLimit
                    })
                  )
                  return
                }
                yield* Queue.fail(
                  queue,
                  makeSubagentTurnStreamFailure({
                    kind: "ProviderFailure",
                    harness: options.harnessId,
                    code: "protocol_error",
                    message: `${options.harnessId} prompt failed: ${errMsg}`,
                    retryable: effectiveToolCount === 0,
                    toolCallsCount: effectiveToolCount
                  })
                )
                return
              }
              const stopReason = promptRes.success.stopReason ?? "stop"
              if (
                effectiveToolCount === 0 &&
                (stopReason === "end_turn" || stopReason === "stop" || stopReason === "")
              ) {
                const softQuota = classifySoftEndTurnUsageLimit(finalText, {
                  provider: options.providerHint,
                  nowMs: options.nowMs?.(),
                  toolCallsCount: effectiveToolCount
                })
                if (softQuota) {
                  hadError = true
                  hadQuotaError = true
                  quotaResetAtMs = softQuota.resetAtMs ?? null
                  options.onQuotaError?.(quotaResetAtMs, softQuota)
                  yield* Queue.fail(
                    queue,
                    makeSubagentTurnStreamFailure({
                      kind: "UsageLimitFailure",
                      harness: options.harnessId,
                      code: "quota_exhausted",
                      message: `${options.harnessId} quota limit reached: ${softQuota.message}`,
                      retryable: true,
                      resetsAtMs: quotaResetAtMs,
                      toolCallsCount: 0,
                      usageLimit: softQuota
                    })
                  )
                  return
                }
              }
              options.onTurnCompleted?.({
                sessionId: sid,
                userPrompt,
                assistantText: finalText,
                modifiedFiles: [...writtenFiles],
                resumedViaHandoffFallback
              })
              const usageObj = asObj(promptRes.success.usage)
              const finalIn =
                asNum(usageObj["inputTokens"] ?? usageObj["promptTokens"]) ?? inputTokens
              const finalOut =
                asNum(usageObj["outputTokens"] ?? usageObj["completionTokens"]) ?? outputTokens
              Queue.offerUnsafe(queue, {
                _tag: "Done",
                text: finalText,
                reasoning: finalReasoning,
                ...(finalIn > 0 || finalOut > 0
                  ? { usage: { inputTokens: finalIn, outputTokens: finalOut } }
                  : {}),
                finishReason: stopReason
              })
              Queue.endUnsafe(queue)
            } finally {
              turnActive = false
              if (activeTurnSteerController === steerController) {
                activeTurnSteerController = undefined
              }
              proxySession?.revoke()
              unregisterUpdate()
              if (turnOptions?.signal) {
                turnOptions.signal.removeEventListener("abort", onAbort)
              }
              yield* Fiber.interrupt(cancelWatcherFiber)
              if (hadQuotaError) {
                yield* lease.markCooldown(quotaResetAtMs)
              } else if (hadError || turnOptions?.signal?.aborted) {
                yield* lease.invalidate()
              } else {
                yield* lease.release()
              }
            }
          }).pipe(
            Effect.catchDefect((err: unknown) =>
              Queue.fail(queue, { message: err instanceof Error ? err.message : String(err) }).pipe(
                Effect.asVoid
              )
            )
          )
          yield* Effect.forkDetach(runFiber)
        })
      )
  }
}
export interface AcpExtendedDispatchInput extends SubagentHarnessDispatchInput {
  readonly fallbackHandoffContext?: string | undefined
  readonly priorTurns?: ReadonlyArray<PriorConversationHandoffTurn> | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly maxHandoffChars?: number | undefined
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly mcpManager?: McpManager | undefined
  readonly allowedMcpServerNames?: ReadonlyArray<string> | undefined
  readonly onAskUserQuestion?: AskUserQuestionHandler | undefined
}
export interface AcpExtendedSessionHandle {
  readonly getResumedViaHandoffFallback?: (() => boolean) | undefined
  readonly getHandoffFallbackWarning?: (() => string | undefined) | undefined
  readonly getLastHandoffInfo?: (() => AcpHandoffFallbackInfo | undefined) | undefined
}
const MAX_REMEMBERED_ACP_SESSIONS = 64
export function rememberAcpSessionTurn(
  ledger: Map<string, Array<PriorConversationHandoffTurn>>,
  sessionId: string,
  summary: {
    readonly userPrompt: string
    readonly assistantText: string
    readonly modifiedFiles: ReadonlyArray<string>
  }
): void {
  if (!sessionId) return
  let existing = ledger.get(sessionId)
  if (!existing) {
    if (ledger.size >= MAX_REMEMBERED_ACP_SESSIONS) {
      const oldestKey = ledger.keys().next().value
      if (oldestKey !== undefined) {
        ledger.delete(oldestKey)
      }
    }
    existing = []
    ledger.set(sessionId, existing)
  }
  existing.push({ role: "user", content: summary.userPrompt })
  existing.push({
    role: "assistant",
    content: summary.assistantText,
    ...(summary.modifiedFiles.length > 0 ? { modifiedFiles: summary.modifiedFiles } : {})
  })
  if (existing.length > 24) {
    existing.splice(0, existing.length - 24)
  }
}
export interface AntigravityHarnessAdapterOptions {
  readonly runtime?: AntigravityRuntimeOptions | undefined
  readonly pool?: AcpWarmProcessPool | undefined
  readonly acpArgs?: ReadonlyArray<string> | undefined
  readonly accountSlots?: ReadonlyArray<string> | undefined
  readonly nowMs?: (() => number) | undefined
}
export interface AntigravityHarnessController {
  readonly adapter: SubagentHarnessAdapter
  readonly pool: AcpWarmProcessPool
  readonly setupReport: () => Effect.Effect<string>
  readonly dispose: () => Effect.Effect<void>
}
export function normalizeAntigravityModelArg(requested: string | undefined): string {
  const trimmed = requested?.trim()
  if (!trimmed || trimmed.length === 0 || trimmed.toLowerCase() === "inherit") {
    return "gemini-4-neon"
  }
  const lower = trimmed.toLowerCase()
  if (lower === "helium" || lower === "google/gemini-helium" || lower === "openagents/helium") {
    return "gemini-helium"
  }
  if (lower === "neon" || lower === "google/gemini-4-neon" || lower === "openagents/neon") {
    return "gemini-4-neon"
  }
  if (lower === "carbon" || lower === "google/gemini-4-carbon" || lower === "openagents/carbon") {
    return "gemini-4-carbon"
  }
  return trimmed
}
export function createAntigravityHarnessController(
  options: AntigravityHarnessAdapterOptions = {}
): AntigravityHarnessController {
  const nowMs = options.nowMs ?? (() => Date.now())
  const pool = options.pool ?? new AcpWarmProcessPool({ nowMs })
  const configuredSlots = (options.accountSlots ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const sessionTurnHistory = new Map<string, Array<PriorConversationHandoffTurn>>()
  let cachedProbe: { readonly probe: AntigravityProbeResult; readonly atMs: number } | undefined
  let quotaCooldownUntilMs: number | null = null
  const getEffectiveCooldownUntilMs = (): number | null => {
    const now = nowMs()
    if (configuredSlots.length > 0) {
      let earliestReset: number | null = null
      for (const slot of configuredSlots) {
        if (!pool.isSlotInCooldown(slot, now)) {
          return null
        }
        const slotUntil = pool.getSlotCooldownUntilMs(slot, now)
        if (slotUntil !== null && (earliestReset === null || slotUntil < earliestReset)) {
          earliestReset = slotUntil
        }
      }
      return earliestReset
    }
    if (quotaCooldownUntilMs !== null && now < quotaCooldownUntilMs) {
      return quotaCooldownUntilMs
    }
    return null
  }
  const getProbe = (force = false): Effect.Effect<AntigravityProbeResult> =>
    Effect.gen(function* () {
      const now = nowMs()
      if (!force && cachedProbe && now - cachedProbe.atMs < ANTIGRAVITY_QUOTA_CACHE_TTL_MS) {
        return cachedProbe.probe
      }
      const probe = yield* probeAntigravityRuntime(options.runtime)
      cachedProbe = { probe, atMs: now }
      return probe
    })
  const adapter: SubagentHarnessAdapter = {
    id: "antigravity-acp",
    displayName: "Google Antigravity (ACP)",
    billingSource: "antigravity-quota" satisfies SubagentBillingSource,
    probeAvailability: () =>
      Effect.gen(function* () {
        const probe = yield* getProbe(false)
        if (!probe.ready) {
          return {
            harness: "antigravity-acp",
            displayName: "Google Antigravity (ACP)",
            ready: false,
            billingSource: "antigravity-quota",
            models: ANTIGRAVITY_MODELS,
            statusSummary: probe.authSummary,
            unavailableReason: probe.unavailableReason
          } satisfies SubagentHarnessAvailability
        }
        const activeCooldownUntil = getEffectiveCooldownUntilMs()
        if (activeCooldownUntil !== null) {
          return {
            harness: "antigravity-acp",
            displayName: "Google Antigravity (ACP)",
            ready: false,
            billingSource: "antigravity-quota",
            models: ANTIGRAVITY_MODELS,
            statusSummary: "Quota exhausted",
            quotaRemainingFraction: 0,
            quotaResetsAtMs: activeCooldownUntil,
            unavailableReason: `Antigravity quota exhausted until ${new Date(activeCooldownUntil).toISOString()}.`
          } satisfies SubagentHarnessAvailability
        }
        return {
          harness: "antigravity-acp",
          displayName: "Google Antigravity (ACP)",
          ready: true,
          billingSource: "antigravity-quota",
          models: ANTIGRAVITY_MODELS,
          statusSummary: `Antigravity v${probe.detectedVersion} · ${probe.authSummary}`
        } satisfies SubagentHarnessAvailability
      }),
    createSession: (input: SubagentHarnessDispatchInput) =>
      Effect.gen(function* () {
        const probe = yield* getProbe(false)
        if (!probe.ready || !probe.binaryPath) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "antigravity-acp",
              code: probe.installed && !probe.authenticated ? "auth_required" : "unavailable",
              message:
                probe.unavailableReason ??
                "Google Antigravity CLI (`agy`) is not ready. Run `/delegation setup antigravity`."
            })
          )
        }
        const activeCooldownUntil = getEffectiveCooldownUntilMs()
        if (activeCooldownUntil !== null) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "antigravity-acp",
              code: "quota_exhausted",
              message: "Google Antigravity usage quota exhausted.",
              resetsAtMs: activeCooldownUntil
            })
          )
        }
        const extInput = input as AcpExtendedDispatchInput
        const resolvedModel = normalizeAntigravityModelArg(input.target.model)
        const resolvedEffort: ReasoningEffortProfile = input.target.effort ?? "high"
        const readOnly =
          input.subagentType === "explore" ||
          input.subagentType === "plan" ||
          input.subagentType === "past_chat"
        let latestSessionId: string | undefined
        let handoffInfo: AcpHandoffFallbackInfo | undefined
        const env = buildSanitizedAntigravityEnv(options.runtime)
        const rememberedTurns = input.resumeExternalSessionId
          ? sessionTurnHistory.get(input.resumeExternalSessionId)
          : undefined
        const session = createAcpSubagentSession({
          pool,
          launchSpec: {
            command: probe.binaryPath,
            args: options.acpArgs ?? ["acp"],
            cwd: input.worktreePath ?? input.cwd,
            env,
            authMode: options.runtime?.authMode ?? "oauth_personal",
            profileMode: options.runtime?.profileMode ?? "shared",
            ...(configuredSlots.length > 0 ? { accountSlots: configuredSlots } : {})
          },
          harnessId: "antigravity-acp",
          providerHint: "google",
          model: resolvedModel,
          effort: resolvedEffort,
          cwd: input.cwd,
          homeDir: options.runtime?.homeDir,
          worktreeRoot: input.worktreePath,
          permissionMode: input.permissionMode,
          readOnly,
          mcpServers: extInput.mcpServers,
          mcpManager: extInput.mcpManager,
          allowedMcpServerNames: extInput.allowedMcpServerNames,
          onAskUserQuestion: extInput.onAskUserQuestion,
          resumeSessionId: input.resumeExternalSessionId,
          fallbackHandoffContext: extInput.fallbackHandoffContext,
          priorTurns: extInput.priorTurns ?? rememberedTurns,
          parentForkSnapshot: input.parentForkSnapshot,
          forkTurns: input.forkTurns,
          evidenceBriefing: input.evidenceBriefing,
          modifiedFiles: extInput.modifiedFiles,
          maxHandoffChars: extInput.maxHandoffChars,
          nowMs,
          onSessionId: (sid) => {
            latestSessionId = sid
          },
          onQuotaError: (resetsAtMs) => {
            if (configuredSlots.length === 0) {
              quotaCooldownUntilMs = resetsAtMs ?? nowMs() + 15 * 60 * 1000
            }
          },
          onHandoffFallback: (info) => {
            handoffInfo = info
          },
          onTurnCompleted: (summary) => {
            rememberAcpSessionTurn(sessionTurnHistory, summary.sessionId, summary)
          }
        })
        const handle = {
          session,
          resolvedHarness: "antigravity-acp",
          resolvedModel,
          resolvedEffort,
          billingSource: "antigravity-quota" as const,
          getExternalSessionId: () => latestSessionId,
          getEstimatedUsd: () => 0,
          getResumedViaHandoffFallback: () => Boolean(handoffInfo?.resumedViaHandoffFallback),
          getHandoffFallbackWarning: () => handoffInfo?.warning,
          getLastHandoffInfo: () => handoffInfo
        } satisfies ReturnType<SubagentHarnessAdapter["createSession"]> extends Effect.Effect<
          infer H,
          infer _E
        >
          ? H & AcpExtendedSessionHandle
          : never
        return handle
      })
  }
  return {
    adapter,
    pool,
    setupReport: () => getProbe(true).pipe(Effect.map(formatAntigravitySetupReport)),
    dispose: () => pool.disposeAll()
  }
}
