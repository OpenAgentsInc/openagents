// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 production Antigravity ACP runner #14344).
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  makeAcpClient,
  type AcpClient,
  type AcpInitializeResult,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { makeAcpStdioTransport } from "@openagentsinc/effect-acp/transports"
import {
  AntigravityConfigOptionsCache,
  buildElicitationResponseFromAnswer,
  clampAntigravityThoughtLevel,
  classifyProviderUsageLimit,
  computeAcpLaunchFingerprint,
  isAntigravityUpdateStepsTool,
  mapPermissionModeToAntigravityMode,
  normalizeAcpModelSelection,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  parseAntigravityConfigOptions,
  type ParsedAntigravitySessionConfig
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import {
  asAcpNum as asNum,
  asAcpObj as asObj,
  asAcpStr as asStr,
  buildAcpPromptBlocks,
  canonicalizePathSafe,
  capTerminalOutputHeadTail,
  createAcpRunnerClientHandlers,
  DEFAULT_AGY_CONTINUATION_QUIET_MS,
  DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS,
  DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS,
  detectToolFailureAndExitCode,
  discoverEffortsWhenDefaultHasNone,
  extractAntigravityTranscriptExecutedModel,
  extractUpdateContent,
  isTransientAntigravity404SessionError,
  isWithinAllowedWorkspaceRoots,
  MAX_AGY_FS_READ_BYTES,
  resolveSubagentExecutedModelFromDisk,
  type AcpAgentRunnerOptions,
  type AcpRunnerAttachment,
  type AcpRunnerPermissionPrompt,
  type AcpRunnerQuestionPrompt,
  type AcpRunnerStreamEvent,
  type AcpRunnerToolEvent,
  type AcpRunnerTurnInput,
  type AcpRunnerTurnResult,
  type AcpRunnerUsageSnapshot,
  type KnownAcpToolState,
  type PendingElicitationState,
  type PendingPermissionState
} from "./antigravityAcpQuirks.ts"
import {
  extractValidatedAntigravityTier,
  openAntigravitySessionWithLazyAuth
} from "./antigravityAuth.ts"
import {
  MAX_ACP_TOOL_TERMINAL_BYTES,
  type AntigravityTierMetadata
} from "./antigravityDelegateTypes.ts"
import {
  acquireAntigravityRuntimeLease,
  normalizeAntigravityRuntimeError,
  readManagedActiveRecord,
  releaseAntigravityRuntimeLease
} from "./antigravityInstaller.ts"

export {
  capTerminalOutputHeadTail,
  DEFAULT_AGY_CONTINUATION_QUIET_MS,
  DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS,
  DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS,
  extractAntigravityTranscriptExecutedModel,
  isWithinAllowedWorkspaceRoots,
  MAX_ACP_TOOL_TERMINAL_BYTES,
  MAX_AGY_FS_READ_BYTES,
  type AcpAgentRunnerOptions,
  type AcpRunnerAttachment,
  type AcpRunnerPermissionPrompt,
  type AcpRunnerQuestionPrompt,
  type AcpRunnerStreamEvent,
  type AcpRunnerToolEvent,
  type AcpRunnerTurnInput,
  type AcpRunnerTurnResult,
  type AcpRunnerUsageSnapshot
}

/**
 * Production `AcpAgentRunner` over `@openagentsinc/effect-acp` for Google Antigravity (`agy acp`).
 * Powers both primary local/cloud Antigravity sessions and `AntigravityDelegateManager` runs.
 */
export class AcpAgentRunner {
  private readonly opts: AcpAgentRunnerOptions
  private readonly configCache: AntigravityConfigOptionsCache
  private activeScope: Scope.Closeable | null = null
  private activeClient: AcpClient | null = null
  private activeInit: AcpInitializeResult | null = null
  private runtimeLeasePath: string | null = null
  private activeSessionId: string | null = null
  private activeFingerprint = ""
  private supportsSystemAppend = false
  private httpMcpSupported = false
  private currentConfig: ParsedAntigravitySessionConfig | null = null
  private currentTier: AntigravityTierMetadata | null = null
  private lastPlanSignature = ""
  private nextRequestCounter = 1
  private promptsInFlight = 0
  private closed = false

  private turnReplyBuffer = ""
  private turnThoughtBuffer = ""
  private continuationReplyBuffer = ""
  private continuationActive = false
  private continuationTimer: ReturnType<typeof setTimeout> | null = null
  private activityBumpListeners = new Set<() => void>()

  private usage: AcpRunnerUsageSnapshot = {
    inputTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
    contextUsedTokens: 0,
    contextWindowSize: 0
  }

  private readonly readSnapshots = new Map<string, string | null>()
  private readonly synthesizedDiffByPath = new Map<string, string>()
  private readonly toolOutputByCallId = new Map<string, string>()
  private readonly knownTools = new Map<string, KnownAcpToolState>()
  private readonly openBackgroundToolIds = new Set<string>()
  private readonly settledSubagentIds = new Set<string>()
  private readonly activeSubagentToolByConvId = new Map<string, string>()
  private readonly pendingMcpInitConnections = new Set<string>()
  private readonly pendingPermissions = new Map<string, PendingPermissionState>()
  private readonly pendingElicitations = new Map<string, PendingElicitationState>()
  private pendingSteerSegmentBreak = false
  private insertBreakBeforeNextMessageChunk = false
  private primaryPromptDone: Promise<unknown> | null = null
  private wasCancelled = false
  private turnSeq = 0

  constructor(opts: AcpAgentRunnerOptions) {
    this.opts = opts
    this.configCache = opts.configCache ?? new AntigravityConfigOptionsCache(60_000)
  }

  getSessionId(): string | null {
    return this.activeSessionId
  }

  getPromptsInFlight(): number {
    return this.promptsInFlight
  }

  getDiscoveredConfig(): ParsedAntigravitySessionConfig | null {
    return this.currentConfig
  }

  getTier(): AntigravityTierMetadata | null {
    return this.currentTier
  }

  private pendingUserInteractionCount(): number {
    return this.pendingPermissions.size + this.pendingElicitations.size
  }

  private bumpActivity(): void {
    for (const fn of this.activityBumpListeners) {
      fn()
    }
  }

  private resolveArgs(): ReadonlyArray<string> {
    if (this.opts.args && this.opts.args.length > 0) {
      return [...this.opts.args]
    }
    const args = ["acp", "--stdio", "--process-per-session"]
    if (this.opts.disableTelemetry !== false) {
      args.push("--disable-telemetry")
    }
    if (this.opts.enableSandbox === true) {
      args.push("--sandbox")
    }
    return args
  }

  private clearContinuationTimer(): void {
    if (this.continuationTimer !== null) {
      clearTimeout(this.continuationTimer)
      this.continuationTimer = null
    }
  }

  private scheduleContinuationSettle(): void {
    if (!this.continuationActive) return
    if (this.openBackgroundToolIds.size > 0) return
    this.clearContinuationTimer()
    const quietMs = this.opts.continuationQuietMs ?? DEFAULT_AGY_CONTINUATION_QUIET_MS
    this.continuationTimer = setTimeout(() => {
      this.continuationTimer = null
      if (!this.continuationActive || this.promptsInFlight > 0 || this.openBackgroundToolIds.size > 0) {
        return
      }
      const reply = this.continuationReplyBuffer.trim()
      this.continuationReplyBuffer = ""
      this.continuationActive = false
      this.opts.onEvent?.({ kind: "continuation_settled", reply })
    }, quietMs)
    if (typeof this.continuationTimer.unref === "function") {
      this.continuationTimer.unref()
    }
  }

  private ensureContinuationStarted(): void {
    if (this.opts.continuesAfterTurn === false) return
    if (!this.continuationActive) {
      this.continuationActive = true
      this.continuationReplyBuffer = ""
      this.opts.onEvent?.({ kind: "continuation_started" })
    }
  }

  private flushReplyBoundaryWaiters(): void {
    if (this.pendingSteerSegmentBreak) {
      this.pendingSteerSegmentBreak = false
      this.insertBreakBeforeNextMessageChunk = true
    }
  }

  private settleOpenToolsAndHolds(
    terminalStatus: "cancelled" | "failed",
    reason?: string
  ): void {
    this.clearContinuationTimer()
    this.continuationActive = false
    this.continuationReplyBuffer = ""
    this.flushReplyBoundaryWaiters()

    const isPostTurn = this.promptsInFlight === 0
    for (const [toolCallId, known] of [...this.knownTools.entries()]) {
      this.knownTools.delete(toolCallId)
      const prevOut = this.toolOutputByCallId.get(toolCallId) ?? ""
      this.toolOutputByCallId.delete(toolCallId)
      if (!known.isUpdateSteps) {
        const finalOut = capTerminalOutputHeadTail(prevOut || reason || "")
        this.opts.onEvent?.({
          kind: "tool",
          continuation: isPostTurn,
          tool: {
            toolCallId,
            toolName: known.toolName,
            title: known.title,
            argsText: known.argsText,
            status: terminalStatus,
            outputText: finalOut,
            diffText: "",
            isSubagentTask: known.isSubagentTask,
            ...(known.mcpServer ? { mcpServer: known.mcpServer } : {}),
            ...(known.childSessionId ? { childSessionId: known.childSessionId } : {}),
            ...(known.executedModel ? { executedModel: known.executedModel } : {}),
            ...(known.revived ? { revived: true } : {})
          }
        })
      }
    }
    this.openBackgroundToolIds.clear()
    this.activeSubagentToolByConvId.clear()

    for (const [id, p] of [...this.pendingPermissions.entries()]) {
      this.pendingPermissions.delete(id)
      Deferred.doneUnsafe(p.deferred, Exit.succeed({ outcome: { outcome: "cancelled" } }))
    }
    for (const [id, e] of [...this.pendingElicitations.entries()]) {
      this.pendingElicitations.delete(id)
      Deferred.doneUnsafe(e.deferred, Exit.succeed({ action: "cancel" }))
    }

    if (this.pendingMcpInitConnections.size > 0 && this.activeClient) {
      const client = this.activeClient
      for (const connectionId of [...this.pendingMcpInitConnections]) {
        this.pendingMcpInitConnections.delete(connectionId)
        void Effect.runPromise(
          client.notify("mcp/disconnect", { connectionId }).pipe(Effect.ignore)
        )
      }
    } else {
      this.pendingMcpInitConnections.clear()
    }
  }

  private handleTransportClosed(error?: unknown): void {
    const errMsg = error ? normalizeAntigravityRuntimeError(error, "Antigravity ACP") : undefined
    this.settleOpenToolsAndHolds("failed", errMsg)
    this.activeClient = null
    this.activeInit = null
    this.activeFingerprint = ""
  }

  private handleSessionUpdate(envelope: AcpSessionUpdateEnvelope): void {
    this.bumpActivity()
    const update = envelope.update
    const su = update.sessionUpdate
    const isPostTurn = this.promptsInFlight === 0

    if (su === "agent_thought_chunk" || su === "agent_thought") {
      const { text } = extractUpdateContent(update["content"] ?? update["text"], undefined, {
        preserveWhitespace: true
      })
      if (!text) return
      if (isPostTurn) {
        this.ensureContinuationStarted()
      } else {
        this.turnThoughtBuffer += text
      }
      this.opts.onEvent?.({ kind: "thought_delta", text, continuation: isPostTurn })
      return
    }

    if (su === "agent_message_chunk" || su === "agent_message") {
      const { text } = extractUpdateContent(update["content"] ?? update["text"], undefined, {
        preserveWhitespace: true
      })
      if (!text) return
      if (isPostTurn) {
        this.ensureContinuationStarted()
        this.continuationReplyBuffer += text
      } else {
        if (
          this.insertBreakBeforeNextMessageChunk &&
          this.turnReplyBuffer.length > 0 &&
          !/\s$/.test(this.turnReplyBuffer) &&
          !/^\s/.test(text)
        ) {
          this.insertBreakBeforeNextMessageChunk = false
          this.turnReplyBuffer += "\n\n"
          this.opts.onEvent?.({ kind: "text_delta", text: "\n\n", continuation: false })
        } else {
          this.insertBreakBeforeNextMessageChunk = false
        }
        this.turnReplyBuffer += text
      }
      this.opts.onEvent?.({ kind: "text_delta", text, continuation: isPostTurn })
      return
    }

    if (su === "tool_call") {
      this.flushReplyBoundaryWaiters()
      const rawInput = update["rawInput"] ?? update["input"]
      const rawName = asStr(update["name"])
      const rawTitle = asStr(update["title"])
      const rawKind = asStr(update["kind"])
      const toolCallId = asStr(update["toolCallId"]).trim() || `agy_tc_${this.nextRequestCounter++}`

      if (isAntigravityUpdateStepsTool({ rawName, rawTitle, rawInput })) {
        this.knownTools.set(toolCallId, {
          toolName: "update_steps",
          title: "Update steps",
          argsText: "",
          rawKind,
          isSubagentTask: false,
          isUpdateSteps: true,
          ownerTurn: this.turnSeq
        })
        const stepPlan = normalizeAntigravityPlanUpdate(update)
        if (stepPlan && stepPlan.signature !== this.lastPlanSignature) {
          this.lastPlanSignature = stepPlan.signature
          this.opts.onEvent?.({ kind: "plan", plan: stepPlan })
        }
        return
      }

      if (isPostTurn) {
        this.ensureContinuationStarted()
      }

      const norm = normalizeAntigravityToolInvocation({
        rawName,
        rawTitle,
        rawKind,
        rawInput,
        rawMeta: update["_meta"]
      })
      const inputObj = norm.input

      const recipientId = asStr(inputObj["Recipient"] ?? inputObj["recipient"]).trim()
      const isSendMessageRevival =
        !norm.isSubagentTask &&
        (norm.toolName === "send_message" || rawName === "send_message") &&
        recipientId.length > 0 &&
        (this.settledSubagentIds.has(recipientId) || !this.activeSubagentToolByConvId.has(recipientId))

      const effectiveIsSubagent = norm.isSubagentTask || isSendMessageRevival
      const effectiveToolName = isSendMessageRevival ? "Task" : norm.toolName
      const effectiveTitle = isSendMessageRevival
        ? `Revived subagent (${recipientId.slice(0, 12)})`
        : norm.title

      const targetPath = asStr(
        inputObj["Path"] ?? inputObj["path"] ?? inputObj["file_path"] ?? inputObj["TargetFile"]
      ).trim()
      const argsText = isSendMessageRevival
        ? `revive: ${recipientId}`
        : effectiveIsSubagent
          ? `${asStr(inputObj["subagent_type"])}: ${asStr(inputObj["description"])}`
          : asStr(inputObj["CommandLine"] ?? inputObj["command"] ?? targetPath) ||
            (Object.keys(inputObj).length > 0 ? JSON.stringify(inputObj) : "")

      const initialModel = normalizeAcpModelSelection(
        asStr(inputObj["model"] ?? inputObj["Model"])
      )
      const childConvId = isSendMessageRevival ? recipientId : undefined
      if (childConvId) {
        this.settledSubagentIds.delete(childConvId)
        this.activeSubagentToolByConvId.set(childConvId, toolCallId)
      }

      this.knownTools.set(toolCallId, {
        toolName: effectiveToolName,
        title: effectiveTitle,
        argsText,
        rawKind,
        isSubagentTask: effectiveIsSubagent,
        isUpdateSteps: false,
        ...(norm.mcpServer ? { mcpServer: norm.mcpServer } : {}),
        ...(targetPath ? { targetPath } : {}),
        ...(childConvId ? { childSessionId: childConvId } : {}),
        ...(initialModel ? { executedModel: initialModel } : {}),
        ...(isSendMessageRevival ? { revived: true } : {}),
        ownerTurn: this.turnSeq
      })
      if (isPostTurn || effectiveIsSubagent) {
        this.openBackgroundToolIds.add(toolCallId)
      }
      this.opts.onEvent?.({
        kind: "tool",
        continuation: isPostTurn,
        tool: {
          toolCallId,
          toolName: effectiveToolName,
          title: effectiveTitle,
          argsText,
          status: "started",
          outputText: "",
          diffText: "",
          isSubagentTask: effectiveIsSubagent,
          ...(norm.mcpServer ? { mcpServer: norm.mcpServer } : {}),
          ...(childConvId ? { childSessionId: childConvId } : {}),
          ...(initialModel ? { executedModel: initialModel } : {}),
          ...(isSendMessageRevival ? { revived: true } : {})
        }
      })
      return
    }

    if (su === "tool_call_update" || su === "tool_call_content_chunk" || su === "terminal_output_chunk") {
      const toolCallId = asStr(update["toolCallId"]).trim() || "agy_tc"
      const known = this.knownTools.get(toolCallId)

      if (
        known?.isUpdateSteps ||
        isAntigravityUpdateStepsTool({
          rawName: asStr(update["name"]),
          rawTitle: asStr(update["title"]),
          rawInput: update["rawInput"]
        })
      ) {
        const stepPlan = normalizeAntigravityPlanUpdate(update)
        if (stepPlan && stepPlan.signature !== this.lastPlanSignature) {
          this.lastPlanSignature = stepPlan.signature
          this.opts.onEvent?.({ kind: "plan", plan: stepPlan })
        }
        const rawSt = asStr(update["status"]).trim().toLowerCase()
        if (rawSt === "completed" || rawSt === "failed" || rawSt === "cancelled") {
          this.knownTools.delete(toolCallId)
        }
        return
      }

      if (isPostTurn) {
        this.ensureContinuationStarted()
      }
      const rawStatus = asStr(update["status"]).trim().toLowerCase()
      const rawOutput = update["rawOutput"] ?? update["data"]
      const rawUnstripped = extractUpdateContent(update["content"] ?? update["chunk"], rawOutput, {
        preserveWhitespace: true
      })
      const extracted = extractUpdateContent(update["content"] ?? update["chunk"], rawOutput)

      const failureCheck = detectToolFailureAndExitCode({
        rawStatus,
        toolName: known?.toolName ?? asStr(update["name"] ?? update["title"]),
        rawKind: known?.rawKind ?? asStr(update["kind"]),
        rawOutput,
        rawMeta: update["_meta"],
        rawText: rawUnstripped.text
      })

      const status: AcpRunnerToolEvent["status"] = failureCheck.failed
        ? "failed"
        : rawStatus === "completed"
          ? "completed"
          : rawStatus === "cancelled"
            ? "cancelled"
            : "progress"

      const chunkText =
        failureCheck.errorMessage && !extracted.text ? failureCheck.errorMessage : extracted.text
      const prevAcc = this.toolOutputByCallId.get(toolCallId) ?? ""
      const combinedRawOut =
        su === "terminal_output_chunk" || su === "tool_call_content_chunk"
          ? `${prevAcc}${chunkText}`
          : chunkText || prevAcc
      const cappedOutput = capTerminalOutputHeadTail(combinedRawOut)
      if (cappedOutput) {
        this.toolOutputByCallId.set(toolCallId, cappedOutput)
      }

      let diffText = status === "failed" ? "" : extracted.diff
      const pathHint = extracted.filePath || known?.targetPath || ""
      if (!diffText && pathHint && status !== "failed") {
        const canon = canonicalizePathSafe(
          path.isAbsolute(pathHint) ? pathHint : path.join(this.opts.cwd, pathHint)
        )
        const cachedDiff = this.synthesizedDiffByPath.get(canon)
        if (cachedDiff && (status === "completed" || status === "progress")) {
          diffText = cachedDiff
          if (status === "completed") {
            this.synthesizedDiffByPath.delete(canon)
          }
        }
      } else if (status === "failed" && pathHint) {
        const canon = canonicalizePathSafe(
          path.isAbsolute(pathHint) ? pathHint : path.join(this.opts.cwd, pathHint)
        )
        this.synthesizedDiffByPath.delete(canon)
      }

      const rawOutObj = asObj(rawOutput)
      const childSessionId =
        asStr(
          rawOutObj?.["conversation_id"] ??
            rawOutObj?.["conversationId"] ??
            rawOutObj?.["subagentId"]
        ).trim() || known?.childSessionId
      const executedModel =
        (known?.isSubagentTask
          ? resolveSubagentExecutedModelFromDisk(
              this.opts.env["GEMINI_HOME"],
              childSessionId,
              asStr(rawOutObj?.["model"] ?? rawOutObj?.["executedModel"]) || known.executedModel
            )
          : undefined) ?? known?.executedModel

      if (childSessionId && known?.isSubagentTask) {
        if (status === "completed" || status === "failed" || status === "cancelled") {
          this.activeSubagentToolByConvId.delete(childSessionId)
          this.settledSubagentIds.add(childSessionId)
        } else {
          this.activeSubagentToolByConvId.set(childSessionId, toolCallId)
        }
      }

      if (status === "completed" || status === "failed" || status === "cancelled") {
        this.openBackgroundToolIds.delete(toolCallId)
        this.knownTools.delete(toolCallId)
        this.toolOutputByCallId.delete(toolCallId)
      } else if (isPostTurn) {
        this.openBackgroundToolIds.add(toolCallId)
      }

      this.opts.onEvent?.({
        kind: "tool",
        continuation: isPostTurn,
        tool: {
          toolCallId,
          toolName: known?.toolName ?? "Tool",
          title: known?.title ?? (asStr(update["title"]).trim() || "Tool"),
          argsText: known?.argsText ?? "",
          status,
          outputText: cappedOutput,
          diffText,
          isSubagentTask: known?.isSubagentTask ?? false,
          ...(known?.mcpServer ? { mcpServer: known.mcpServer } : {}),
          ...(failureCheck.exitCode !== undefined ? { exitCode: failureCheck.exitCode } : {}),
          ...(childSessionId ? { childSessionId } : {}),
          ...(executedModel ? { executedModel } : {}),
          ...(known?.revived ? { revived: true } : {})
        }
      })
      if (isPostTurn && this.openBackgroundToolIds.size === 0) {
        this.scheduleContinuationSettle()
      }
      return
    }

    if (su === "subagent_completed" || su === "subagent_update") {
      const subId = asStr(
        update["conversationId"] ?? update["conversation_id"] ?? update["subagentId"]
      ).trim()
      const subStatus = asStr(update["status"]).trim().toLowerCase()
      if (
        subId &&
        (su === "subagent_completed" ||
          subStatus === "completed" ||
          subStatus === "done" ||
          subStatus === "failed" ||
          subStatus === "cancelled")
      ) {
        this.settledSubagentIds.add(subId)
        const linkedToolId = this.activeSubagentToolByConvId.get(subId)
        if (linkedToolId) {
          this.activeSubagentToolByConvId.delete(subId)
          this.openBackgroundToolIds.delete(linkedToolId)
          const known = this.knownTools.get(linkedToolId)
          this.knownTools.delete(linkedToolId)
          const prevOut = this.toolOutputByCallId.get(linkedToolId) ?? ""
          this.toolOutputByCallId.delete(linkedToolId)
          const executedModel = resolveSubagentExecutedModelFromDisk(
            this.opts.env["GEMINI_HOME"],
            subId,
            known?.executedModel
          )
          if (known) {
            this.opts.onEvent?.({
              kind: "tool",
              continuation: isPostTurn,
              tool: {
                toolCallId: linkedToolId,
                toolName: known.toolName,
                title: known.title,
                argsText: known.argsText,
                status:
                  subStatus === "failed"
                    ? "failed"
                    : subStatus === "cancelled"
                      ? "cancelled"
                      : "completed",
                outputText: capTerminalOutputHeadTail(
                  asStr(update["reply"] ?? update["output"]) || prevOut
                ),
                diffText: "",
                isSubagentTask: true,
                childSessionId: subId,
                ...(executedModel ? { executedModel } : {}),
                ...(known.revived ? { revived: true } : {})
              }
            })
          }
          if (isPostTurn && this.openBackgroundToolIds.size === 0) {
            this.scheduleContinuationSettle()
          }
        }
      }
      return
    }

    if (su === "plan" || su === "plan_update") {
      const plan = normalizeAntigravityPlanUpdate(update)
      if (plan && plan.signature !== this.lastPlanSignature) {
        this.lastPlanSignature = plan.signature
        this.opts.onEvent?.({ kind: "plan", plan })
      }
      return
    }

    if (su === "config_option_update") {
      const cfg = parseAntigravityConfigOptions(
        Array.isArray(update["configOptions"]) ? update["configOptions"] : [],
        undefined
      )
      this.currentConfig = cfg
      if (cfg.currentModel) {
        this.configCache.set(cfg.currentModel, cfg)
      }
      this.opts.onEvent?.({ kind: "config_synced", config: cfg })
      return
    }

    if (su === "available_commands_update") {
      const cmds = Array.isArray(update["availableCommands"])
        ? (update["availableCommands"].filter((c) => asObj(c) !== null) as Array<Readonly<Record<string, unknown>>>)
        : []
      this.opts.onEvent?.({ kind: "available_commands", commands: cmds })
      return
    }

    if (su === "session_info_update") {
      const title = asStr(update["title"]).trim()
      if (title) {
        this.opts.onEvent?.({ kind: "session_title", title })
      }
      return
    }

    if (su === "usage" || su === "usage_update") {
      this.flushReplyBoundaryWaiters()
      const u = asObj(update["usage"]) ?? update
      this.usage = {
        inputTokens: asNum(u["inputTokens"] ?? u["input_tokens"]) || this.usage.inputTokens,
        outputTokens: asNum(u["outputTokens"] ?? u["output_tokens"]) || this.usage.outputTokens,
        thoughtTokens: asNum(u["thoughtTokens"] ?? u["reasoning_tokens"]) || this.usage.thoughtTokens,
        cachedReadTokens: asNum(u["cachedReadTokens"] ?? u["cache_read_tokens"]) || this.usage.cachedReadTokens,
        cachedWriteTokens: asNum(u["cachedWriteTokens"] ?? u["cache_write_tokens"]) || this.usage.cachedWriteTokens,
        contextUsedTokens: asNum(u["used"] ?? u["totalTokens"]) || this.usage.contextUsedTokens,
        contextWindowSize: asNum(u["size"] ?? u["contextWindow"]) || this.usage.contextWindowSize
      }
      this.opts.onEvent?.({ kind: "usage", usage: this.usage, continuation: isPostTurn })
      if (isPostTurn && this.continuationActive) {
        this.scheduleContinuationSettle()
      }
      return
    }
  }

  private async ensureSessionReady(turnInput: AcpRunnerTurnInput): Promise<AcpClient> {
    if (this.closed) {
      throw new Error("AcpAgentRunner is closed.")
    }
    const controlTimeoutMs = this.opts.controlTimeoutMs ?? DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS
    const args = this.resolveArgs()
    const mergedEnv: Record<string, string | undefined> = {
      ...this.opts.env,
      ...(turnInput.env ?? {})
    }
    const additionalDirs = [
      ...new Set(
        [...(this.opts.additionalDirectories ?? []), ...(turnInput.additionalDirectories ?? [])]
          .map((d) => d.trim())
          .filter(Boolean)
      )
    ]
    const requestedMcp = turnInput.mcpServers ?? this.opts.mcpServers ?? []
    const nextFingerprint = computeAcpLaunchFingerprint({
      command: this.opts.binaryPath,
      args,
      cwd: this.opts.cwd,
      additionalDirectories: additionalDirs,
      env: mergedEnv,
      unsetEnvKeys: this.opts.unsetEnvKeys,
      mcpServers: requestedMcp.map((s) => ({
        name: s.name,
        ...(s.type === "http" || s.type === "sse"
          ? { url: s.url }
          : "command" in s
            ? { command: s.command }
            : {})
      }))
    })

    const previousSessionId = turnInput.resumeSessionId ?? this.activeSessionId ?? undefined

    if (this.activeClient && this.activeSessionId && this.activeFingerprint === nextFingerprint) {
      return this.activeClient
    }

    if (this.activeClient && this.promptsInFlight === 0) {
      await this.disposeProcessOnly()
    }

    const roots = [this.opts.cwd, ...additionalDirs]
    const scope = await Effect.runPromise(Scope.make())
    const self = this
    try {
      const { transport, client } = await Effect.runPromise(
        Effect.gen(function* () {
          const stdio = yield* makeAcpStdioTransport({
            command: self.opts.binaryPath,
            args,
            cwd: self.opts.cwd,
            env: mergedEnv,
            exactEnv: true,
            ignoreNonJsonLines: true,
            onNonJsonStdout: self.opts.onNonJsonStdout,
            onStderr: self.opts.onStderr,
            gracefulShutdownMs: 300
          })

          const acp = yield* makeAcpClient(stdio, {
            defaultTimeoutMs: controlTimeoutMs,
            onSessionUpdate: (ev) => self.handleSessionUpdate(ev),
            onTransportClosed: (err) =>
              Effect.sync(() => {
                self.handleTransportClosed(err)
              }),
            clientHandlers: createAcpRunnerClientHandlers({
              cwd: self.opts.cwd,
              roots,
              readSnapshots: self.readSnapshots,
              synthesizedDiffByPath: self.synthesizedDiffByPath,
              pendingMcpInitConnections: self.pendingMcpInitConnections,
              pendingPermissions: self.pendingPermissions,
              pendingElicitations: self.pendingElicitations,
              nextId: () => self.nextRequestCounter++,
              onEvent: self.opts.onEvent
            })
          })

          return { transport: stdio, client: acp }
        }).pipe(Scope.provide(scope))
      )

      const activeRec = readManagedActiveRecord(this.opts.runtimeRootDir)
      if (transport.pid && activeRec?.version) {
        this.runtimeLeasePath = acquireAntigravityRuntimeLease({
          pid: transport.pid,
          version: activeRec.version,
          runtimesDir: this.opts.runtimeRootDir
        })
      }

      const initRes = await Effect.runPromise(
        client.initialize(
          {
            clientInfo: { name: "openagents", version: "1.0.0" },
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              elicitation: { form: {}, url: {} },
              promptSuggestions: { image: true, embeddedContext: true }
            }
          },
          { mode: "negotiate", timeoutMs: controlTimeoutMs }
        )
      )

      const rawCaps = asObj(initRes.raw["agentCapabilities"]) ?? initRes.agentCapabilities.raw
      const meta = asObj(rawCaps["_meta"])
      const ag = asObj(meta?.["antigravity"])
      const sp = asObj(ag?.["systemPrompt"])
      this.supportsSystemAppend = sp?.["append"] === true

      const isAntigravityAgent =
        /antigravity|agy/i.test(initRes.agentInfo?.name ?? "") ||
        /antigravity|agy/i.test(path.basename(this.opts.binaryPath))
      const processPerSessionActive = args.includes("--process-per-session")
      const httpMcpOverride =
        this.opts.capabilityOverrides?.httpMcp !== undefined
          ? this.opts.capabilityOverrides.httpMcp
          : isAntigravityAgent
      this.httpMcpSupported =
        initRes.agentCapabilities.mcp.http ||
        httpMcpOverride === true ||
        processPerSessionActive

      const filteredMcp = requestedMcp.filter((srv) => {
        if (srv.type === "http" || srv.type === "sse") return this.httpMcpSupported
        return true
      })

      const systemAppend = (turnInput.systemPromptAppend ?? this.opts.systemPromptAppend ?? "").trim()
      const sessionMeta =
        this.supportsSystemAppend && systemAppend.length > 0
          ? { antigravity: { systemPrompt: { append: systemAppend } } }
          : undefined

      const openWaterfall = async () => {
        const extraDirs =
          additionalDirs.length > 0 && initRes.agentCapabilities.session.additionalDirectories
            ? { additionalDirectories: additionalDirs }
            : {}
        const metaSpread = sessionMeta ? { _meta: sessionMeta } : {}
        if (previousSessionId) {
          if (initRes.agentCapabilities.session.resume) {
            try {
              const r = await Effect.runPromise(
                client.session.resume(
                  { sessionId: previousSessionId, cwd: this.opts.cwd, mcpServers: filteredMcp, ...extraDirs, ...metaSpread },
                  { timeoutMs: controlTimeoutMs }
                )
              )
              return { sessionId: previousSessionId, mode: "resumed" as const, configOptions: r.configOptions, modes: r.modes, availableCommands: r.availableCommands, raw: r.raw }
            } catch {
              // Fall through to session/load -> session/new
            }
          }
          if (initRes.agentCapabilities.loadSession) {
            try {
              const l = await Effect.runPromise(
                client.session.load(
                  { sessionId: previousSessionId, cwd: this.opts.cwd, mcpServers: filteredMcp, ...extraDirs, ...metaSpread },
                  { timeoutMs: controlTimeoutMs }
                )
              )
              return { sessionId: previousSessionId, mode: "loaded" as const, configOptions: l.configOptions, modes: l.modes, availableCommands: l.availableCommands, raw: l.raw }
            } catch {
              // Fall through to session/new
            }
          }
        }
        const created = await Effect.runPromise(
          client.session.new(
            { cwd: this.opts.cwd, mcpServers: filteredMcp, ...extraDirs, ...metaSpread },
            { timeoutMs: controlTimeoutMs }
          )
        )
        return { sessionId: created.sessionId, mode: "created" as const, configOptions: created.configOptions, modes: created.modes, availableCommands: created.availableCommands, raw: created.raw }
      }

      const opened = await openAntigravitySessionWithLazyAuth({
        authMode: this.opts.authMode ?? "oauth_personal",
        env: mergedEnv,
        openSession: openWaterfall,
        authenticate: (methodId) =>
          Effect.runPromise(client.authenticate({ methodId }, { timeoutMs: controlTimeoutMs }))
      })

      this.activeScope = scope
      this.activeClient = client
      this.activeInit = initRes
      this.activeSessionId = opened.sessionId
      this.activeFingerprint = nextFingerprint

      const tier =
        extractValidatedAntigravityTier(opened.raw["_meta"] ?? opened.raw) ??
        extractValidatedAntigravityTier(initRes.raw["_meta"] ?? initRes.raw)
      if (tier) {
        this.currentTier = tier
        this.opts.onEvent?.({ kind: "tier", tier })
      }

      const parsedCfg = await discoverEffortsWhenDefaultHasNone({
        client,
        sessionId: opened.sessionId,
        parsedCfg: parseAntigravityConfigOptions(opened.configOptions, opened.modes),
        modesRaw: opened.modes,
        configCache: this.configCache,
        controlTimeoutMs
      })
      this.currentConfig = parsedCfg
      if (parsedCfg.currentModel) {
        this.configCache.set(parsedCfg.currentModel, parsedCfg)
      }
      this.opts.onEvent?.({ kind: "session_opened", sessionId: opened.sessionId, mode: opened.mode })
      this.opts.onEvent?.({ kind: "config_synced", config: parsedCfg })
      if (opened.availableCommands && opened.availableCommands.length > 0) {
        this.opts.onEvent?.({ kind: "available_commands", commands: opened.availableCommands })
      }

      return client
    } catch (err) {
      await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
      releaseAntigravityRuntimeLease(this.runtimeLeasePath)
      this.runtimeLeasePath = null
      const normalizedMsg = normalizeAntigravityRuntimeError(err, "Antigravity ACP")
      if (normalizedMsg !== (err instanceof Error ? err.message : String(err))) {
        throw new Error(normalizedMsg, { cause: err })
      }
      throw err
    }
  }

  private async syncModelEffortAndMode(
    client: AcpClient,
    sessionId: string,
    turnInput: AcpRunnerTurnInput
  ): Promise<void> {
    const controlTimeoutMs = this.opts.controlTimeoutMs ?? DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS
    const desiredModel = normalizeAcpModelSelection(turnInput.model)
    if (desiredModel && desiredModel !== this.currentConfig?.currentModel) {
      const cached = this.configCache.get(desiredModel)
      const setRes = await Effect.runPromise(
        client.session.setConfigOption(
          { sessionId, configId: "model", value: desiredModel },
          { timeoutMs: controlTimeoutMs }
        )
      )
      const nextCfg =
        setRes.configOptions.length > 0
          ? parseAntigravityConfigOptions(
              setRes.configOptions,
              this.currentConfig
                ? {
                    availableModes: this.currentConfig.modes.map((id) => ({ id })),
                    currentModeId: this.currentConfig.currentMode
                  }
                : undefined
            )
          : (cached ?? this.currentConfig)
      if (nextCfg) {
        this.currentConfig = nextCfg
        this.configCache.set(desiredModel, nextCfg)
        this.opts.onEvent?.({ kind: "config_synced", config: nextCfg })
      }
    }

    if (turnInput.effort) {
      const activeModelId = desiredModel || this.currentConfig?.currentModel || ""
      const modelMeta = this.currentConfig?.models.find((m) => m.id === activeModelId)
      const allowedEfforts =
        modelMeta !== undefined
          ? modelMeta.supportedEfforts
          : (this.currentConfig?.supportedEfforts ?? [])
      const clamped = clampAntigravityThoughtLevel(turnInput.effort, allowedEfforts)
      if (clamped && clamped !== this.currentConfig?.currentEffort) {
        const effRes = await Effect.runPromise(
          client.session.setConfigOption(
            { sessionId, configId: "thought_level", value: clamped },
            { timeoutMs: controlTimeoutMs }
          )
        )
        if (effRes.configOptions.length > 0) {
          const nextCfg = parseAntigravityConfigOptions(effRes.configOptions)
          this.currentConfig = nextCfg
          if (nextCfg.currentModel) this.configCache.set(nextCfg.currentModel, nextCfg)
        }
      }
    }

    if (turnInput.executionMode) {
      const targetMode = mapPermissionModeToAntigravityMode(turnInput.executionMode)
      if (targetMode !== this.currentConfig?.currentMode) {
        await Effect.runPromise(
          client.session
            .setMode({ sessionId, modeId: targetMode }, { timeoutMs: controlTimeoutMs })
            .pipe(
              Effect.catch(() =>
                client.session.setConfigOption(
                  { sessionId, configId: "mode", value: targetMode },
                  { timeoutMs: controlTimeoutMs }
                )
              )
            )
        )
      }
    }
  }

  private runWithActivityIdleWatchdog<T>(
    work: () => Promise<T>,
    onTimeout: () => Promise<void>
  ): Promise<T> {
    const idleTimeoutMs = this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let lastActivityAt = Date.now()
      const onBump = () => {
        lastActivityAt = Date.now()
      }
      this.activityBumpListeners.add(onBump)

      const intervalMs = Math.min(1_000, Math.max(50, Math.floor(idleTimeoutMs / 4)))
      const timer = setInterval(() => {
        if (settled) return
        if (this.pendingUserInteractionCount() > 0) {
          lastActivityAt = Date.now()
          return
        }
        if (Date.now() - lastActivityAt >= idleTimeoutMs) {
          settled = true
          clearInterval(timer)
          this.activityBumpListeners.delete(onBump)
          void onTimeout().finally(() => {
            reject(new Error(`Antigravity ACP prompt timed out after ${idleTimeoutMs}ms of inactivity.`))
          })
        }
      }, intervalMs)
      if (typeof timer.unref === "function") timer.unref()

      work().then(
        (val) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          this.activityBumpListeners.delete(onBump)
          resolve(val)
        },
        (err) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          this.activityBumpListeners.delete(onBump)
          reject(err)
        }
      )
    })
  }

  private async recoverSessionFromTransient404(
    turnInput: AcpRunnerTurnInput
  ): Promise<{ readonly client: AcpClient; readonly sessionId: string; readonly createdFresh: boolean }> {
    const previousSessionId = this.activeSessionId ?? turnInput.resumeSessionId
    await this.disposeProcessOnly()
    this.activeFingerprint = ""
    if (previousSessionId) {
      this.activeSessionId = previousSessionId
    }
    const client = await this.ensureSessionReady({
      ...turnInput,
      resumeSessionId: previousSessionId
    })
    const recoveredId = this.activeSessionId!
    const createdFresh = Boolean(previousSessionId && recoveredId !== previousSessionId)
    await this.syncModelEffortAndMode(client, recoveredId, turnInput)
    return { client, sessionId: recoveredId, createdFresh }
  }

  async runTurn(turnInput: AcpRunnerTurnInput): Promise<AcpRunnerTurnResult> {
    this.clearContinuationTimer()
    this.continuationActive = false
    this.wasCancelled = false
    let client = await this.ensureSessionReady(turnInput)
    let sessionId = this.activeSessionId!
    await this.syncModelEffortAndMode(client, sessionId, turnInput)

    const isPrimaryOuterTurn = this.promptsInFlight === 0
    const myTurnSeq = isPrimaryOuterTurn ? (this.turnSeq += 1) : this.turnSeq
    if (isPrimaryOuterTurn) {
      this.turnReplyBuffer = ""
      this.turnThoughtBuffer = ""
      this.pendingSteerSegmentBreak = false
      this.insertBreakBeforeNextMessageChunk = false
    }
    this.promptsInFlight += 1

    const executePromptOnce = async (activeClient: AcpClient, activeSid: string, promptText: string) => {
      const promptBlocks = await buildAcpPromptBlocks(promptText, turnInput.attachments, this.activeInit)
      return await this.runWithActivityIdleWatchdog(
        () =>
          Effect.runPromise(
            activeClient.session.prompt(
              { sessionId: activeSid, prompt: promptBlocks },
              { timeoutMs: (this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS) * 4 }
            )
          ),
        async () => {
          await Effect.runPromise(activeClient.session.cancel({ sessionId: activeSid }).pipe(Effect.ignore))
        }
      )
    }

    try {
      let res: Awaited<ReturnType<typeof executePromptOnce>>
      try {
        const p = executePromptOnce(client, sessionId, turnInput.prompt)
        if (isPrimaryOuterTurn) {
          this.primaryPromptDone = p.then(
            () => undefined,
            () => undefined
          )
        }
        res = await p
      } catch (err) {
        if (!this.wasCancelled && !this.closed && isTransientAntigravity404SessionError(err)) {
          const priorReply = this.turnReplyBuffer.trim()
          const recovered = await this.recoverSessionFromTransient404(turnInput)
          client = recovered.client
          sessionId = recovered.sessionId
          const recoveryPrompt =
            recovered.createdFresh && priorReply.length > 0
              ? `<prior_turn_context>\n${priorReply.slice(-4000)}\n</prior_turn_context>\n\nContinue from where you left off. Original request: ${turnInput.prompt}`
              : priorReply.length > 0
                ? "Continue from where you left off."
                : turnInput.prompt
          res = await executePromptOnce(client, sessionId, recoveryPrompt)
        } else {
          throw err
        }
      }

      this.flushReplyBoundaryWaiters()
      while (this.promptsInFlight > 1 && !this.wasCancelled && !this.closed) {
        await new Promise<void>((r) => setTimeout(r, 15))
      }

      const rawUsage = asObj(res.usage)
      if (rawUsage) {
        this.usage = {
          inputTokens: asNum(rawUsage["inputTokens"] ?? rawUsage["input_tokens"]) || this.usage.inputTokens,
          outputTokens: asNum(rawUsage["outputTokens"] ?? rawUsage["output_tokens"]) || this.usage.outputTokens,
          thoughtTokens: asNum(rawUsage["thoughtTokens"] ?? rawUsage["reasoning_tokens"]) || this.usage.thoughtTokens,
          cachedReadTokens: asNum(rawUsage["cachedReadTokens"] ?? rawUsage["cache_read_tokens"]) || this.usage.cachedReadTokens,
          cachedWriteTokens: asNum(rawUsage["cachedWriteTokens"] ?? rawUsage["cache_write_tokens"]) || this.usage.cachedWriteTokens,
          contextUsedTokens: asNum(rawUsage["used"] ?? rawUsage["totalTokens"]) || this.usage.contextUsedTokens,
          contextWindowSize: asNum(rawUsage["size"] ?? rawUsage["contextWindow"]) || this.usage.contextWindowSize
        }
      }

      const stopReason = res.stopReason ?? "end_turn"
      const reply = this.turnReplyBuffer.trim()
      const usageLimit = classifyProviderUsageLimit({
        provider: "google",
        ending: stopReason,
        body: res.error ?? res.raw,
        text: reply
      })

      if (isPrimaryOuterTurn) {
        const endStatus: "cancelled" | "failed" =
          stopReason === "cancelled" || this.wasCancelled ? "cancelled" : "failed"
        for (const [toolCallId, known] of [...this.knownTools.entries()]) {
          if (known.ownerTurn === myTurnSeq && !this.openBackgroundToolIds.has(toolCallId)) {
            this.knownTools.delete(toolCallId)
            const prevOut = this.toolOutputByCallId.get(toolCallId) ?? ""
            this.toolOutputByCallId.delete(toolCallId)
            if (!known.isUpdateSteps) {
              this.opts.onEvent?.({
                kind: "tool",
                continuation: false,
                tool: {
                  toolCallId,
                  toolName: known.toolName,
                  title: known.title,
                  argsText: known.argsText,
                  status: endStatus,
                  outputText: capTerminalOutputHeadTail(prevOut),
                  diffText: "",
                  isSubagentTask: known.isSubagentTask,
                  ...(known.mcpServer ? { mcpServer: known.mcpServer } : {}),
                  ...(known.childSessionId ? { childSessionId: known.childSessionId } : {}),
                  ...(known.executedModel ? { executedModel: known.executedModel } : {})
                }
              })
            }
          }
        }
        if (this.wasCancelled) {
          this.settleOpenToolsAndHolds("cancelled")
        }
      }

      return {
        sessionId,
        stopReason,
        reply,
        thought: this.turnThoughtBuffer.trim(),
        usage: this.usage,
        usageLimit,
        tier: this.currentTier,
        config: this.currentConfig
      }
    } catch (err) {
      this.flushReplyBoundaryWaiters()
      this.settleOpenToolsAndHolds(
        this.wasCancelled ? "cancelled" : "failed",
        normalizeAntigravityRuntimeError(err, "Antigravity ACP")
      )
      const normalizedMsg = normalizeAntigravityRuntimeError(err, "Antigravity ACP")
      if (normalizedMsg !== (err instanceof Error ? err.message : String(err))) {
        throw new Error(normalizedMsg, { cause: err })
      }
      throw err
    } finally {
      if (isPrimaryOuterTurn) {
        this.primaryPromptDone = null
      }
      this.promptsInFlight = Math.max(0, this.promptsInFlight - 1)
    }
  }

  async steer(steerText: string): Promise<void> {
    if (!this.activeClient || !this.activeSessionId || this.promptsInFlight <= 0) {
      throw new Error("Cannot steer when no Antigravity ACP prompt is in flight.")
    }
    this.promptsInFlight += 1
    if (this.turnReplyBuffer.length > 0) {
      this.pendingSteerSegmentBreak = true
    }
    try {
      const client = this.activeClient
      const sessionId = this.activeSessionId
      if (!client || !sessionId || this.wasCancelled || this.closed) return

      try {
        await Effect.runPromise(
          client.session.prompt(
            { sessionId, prompt: [{ type: "text", text: steerText }] },
            { timeoutMs: this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS }
          )
        )
      } catch (err) {
        if (!this.wasCancelled && !this.closed && isTransientAntigravity404SessionError(err)) {
          // Wait for any in-flight primary prompt on the previous client to settle before disposing (#46283)
          if (this.primaryPromptDone) {
            await this.primaryPromptDone
          }
          if (this.wasCancelled || this.closed) return
          const priorReply = this.turnReplyBuffer.trim()
          this.insertBreakBeforeNextMessageChunk = priorReply.length > 0
          const recovered = await this.recoverSessionFromTransient404({
            prompt: steerText,
            resumeSessionId: sessionId
          })
          const recoveryText =
            recovered.createdFresh && priorReply.length > 0
              ? `<prior_turn_context>\n${priorReply.slice(-4000)}\n</prior_turn_context>\n\n${steerText}`
              : steerText
          await Effect.runPromise(
            recovered.client.session.prompt(
              { sessionId: recovered.sessionId, prompt: [{ type: "text", text: recoveryText }] },
              { timeoutMs: this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS }
            )
          )
        } else {
          throw err
        }
      }
    } finally {
      this.promptsInFlight = Math.max(0, this.promptsInFlight - 1)
    }
  }

  replyPermission(
    requestId: string,
    decision: {
      readonly approved: boolean
      readonly optionId?: string | undefined
      readonly always?: boolean | undefined
    }
  ): boolean {
    const pending = this.pendingPermissions.get(requestId)
    if (!pending) return false
    this.pendingPermissions.delete(requestId)
    this.bumpActivity()

    if (!decision.approved) {
      const rejectOpt = pending.options.find(
        (o) =>
          (decision.optionId && o.optionId === decision.optionId) ||
          o.kind === "reject_once" ||
          o.kind === "reject_always"
      )
      Deferred.doneUnsafe(
        pending.deferred,
        Exit.succeed(
          rejectOpt
            ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
            : { outcome: { outcome: "cancelled" } }
        )
      )
      return true
    }

    const chosen =
      (decision.optionId && pending.options.find((o) => o.optionId === decision.optionId)) ||
      (decision.always ? pending.options.find((o) => o.kind === "allow_always") : undefined) ||
      pending.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ||
      pending.options[0]

    Deferred.doneUnsafe(
      pending.deferred,
      Exit.succeed(
        chosen
          ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
          : { outcome: { outcome: "cancelled" } }
      )
    )
    return true
  }

  replyQuestion(
    requestId: string,
    answer: {
      readonly approved: boolean
      readonly selectedOption?: string | undefined
      readonly freeText?: string | undefined
      readonly answersByField?: Readonly<Record<string, unknown>> | undefined
    }
  ): boolean {
    const pendingElicitation = this.pendingElicitations.get(requestId)
    if (pendingElicitation) {
      this.pendingElicitations.delete(requestId)
      this.bumpActivity()
      const payload = buildElicitationResponseFromAnswer(pendingElicitation.parsed, answer)
      Deferred.doneUnsafe(pendingElicitation.deferred, Exit.succeed(payload))
      return true
    }

    if (this.pendingPermissions.has(requestId)) {
      return this.replyPermission(requestId, {
        approved: answer.approved,
        optionId: answer.selectedOption ?? answer.freeText
      })
    }

    return false
  }

  async cancel(): Promise<void> {
    this.wasCancelled = true
    this.settleOpenToolsAndHolds("cancelled")
    if (this.activeClient && this.activeSessionId) {
      await Effect.runPromise(
        this.activeClient.session.cancel({ sessionId: this.activeSessionId }).pipe(Effect.ignore)
      )
    }
  }

  private async disposeProcessOnly(): Promise<void> {
    this.settleOpenToolsAndHolds(this.wasCancelled ? "cancelled" : "failed")
    const scope = this.activeScope
    this.activeScope = null
    this.activeClient = null
    this.activeInit = null
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
    releaseAntigravityRuntimeLease(this.runtimeLeasePath)
    this.runtimeLeasePath = null
  }

  async close(): Promise<void> {
    this.closed = true
    this.activeSessionId = null
    this.activeFingerprint = ""
    await this.disposeProcessOnly()
    this.opts.onNonJsonStdout && void redactProviderSecrets
  }
}
