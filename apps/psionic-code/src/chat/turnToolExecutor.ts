/**
 * Single-tool-call execution, streaming bash output tailing, passive LSP diagnostics, inline diff
 * capture, and aborted-turn transcript persistence.
 */
import fs from "node:fs"
import path from "node:path"
import {
  classifyToolOutputProvenance,
  isAuthoritativeVerificationCheckCommand,
  isVerifyReadOnlyBashCheckCommand,
  type ProvenanceTaggedMessageLike,
  type ToolPipelineShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import { extractShellDeletionTargets } from "@openagentsinc/agent/tools/workspace/gitRecovery.ts"
import * as Effect from "effect/Effect"
import { tbenchCapabilities } from "#capabilities/tbench"
import { makeToolCallId, type TurnId } from "../contracts/ids.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import { isSkillTool, type DiscoveredSkillEntry } from "../skills/discovery.ts"
import { CALL_DYNAMIC_TOOL_NAME } from "../systemone/toolSurface.ts"
import { EXECUTE_BATCH_TOOL_NAME, isExecuteBatchTool } from "../tools/executeBatchTool.ts"
import { extractMutatedFilePath, LSP_TOOL_NAME, type SessionLspBridge } from "../tools/lspTools.ts"
import { READ_PDF_TOOL_NAME } from "@openagentsinc/agent/tools/readPdf.ts"
import { NOTEBOOK_EDIT_TOOL_NAME, NOTEBOOK_READ_TOOL_NAME } from "../plugins/defaultCatalog.ts"
import { isSendMessageTool, SEND_MESSAGE_TOOL_NAME } from "../tools/teamTools.ts"
import { isWorkflowTool } from "../tools/workflowTool.ts"
import {
  parseHashlineAnchor,
  resolveToolPath,
  validateToolParameters,
  type FileStateCache,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { TurnAttachmentTracker } from "./attachments.ts"
import { evaluateEscalationDecision } from "./decisionGate.ts"
import {
  attemptPostEditAutoRepair,
  type EditAutoRepairCaller
} from "./editAutoRepair.ts"
import type { StallWatchdog } from "./stallWatchdog.ts"
import type { NestedInstructionTracker } from "./instructions.ts"
import {
  isMutatingToolName,
  type PermissionDecision,
  type StructuredToolApprovalHandler
} from "./permissions.ts"
import {
  ChatTurnEvent,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicNemochonkEndpoint,
  isLocalPsionicQwen4Endpoint,
  isSingleSlotLocalEndpoint,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ReasoningEffortProfile
} from "./provider.ts"
import {
  authorizeToolTarget,
  type AuthorizeToolTargetDeps,
  type SessionHooksBridge
} from "./sessionHooksBridge.ts"
import { hasProbedExternalCorpusCapability } from "./workspaceCorpusManager.ts"
import {
  attachRichToolResultMetadata,
  canonicalizeToolArgs,
  extractBashCommandFromRawArgs,
  hashToolResultForLoopDetection,
  isNonMutatingInspectionBashCommand,
  parseBashToolResultMetadata,
  parseGrepMeta,
  toLegacyToolApprovalHandler,
  type RichToolCallResultMetadata,
  type TurnLoopHost
} from "./sessionTypes.ts"
import type {
  StreamingToolExecutionInput,
  StreamingToolExecutionOutcome,
  StreamingToolMetadata
} from "./streamingToolExecutor.ts"
import { AGENT_TOOL_NAME, isSubagentTool, type PsionicParentForkSnapshot } from "./subagent.ts"
import {
  DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS,
  spillToolOutputIfNeeded
} from "./toolOutputSpill.ts"
import { stripAnsiAndControlNoise } from "./toolOutputShaper.ts"
import {
  extractToolFilePath,
  parseJsonArgsStrict,
  resolvePermissionTarget
} from "./toolSurfaceAssembler.ts"
import {
  extractPersistedToolDiffMetadata,
  type PersistedToolDiffMetadata
} from "./transcript.ts"
import type { PendingPreEditSnapshot, TurnSnapshotStore } from "./turnSnapshots.ts"
import type { GoalStore } from "./goalMode.ts"
import {
  resolveSessionCredentialVaultManager,
  type SessionCredentialVaultManager
} from "../plugins/sessionCredentialVault.ts"
import { checkWorktreeToolConfinement } from "./worktreeIsolation.ts"

export const REPEATED_TOOL_BLOCK_THRESHOLD = 2
// Container sessions (Terminal-Bench #14740) run dedicated selftest_thrash + Nemotron
// verify_judge audits on the 3rd identical self-test pass; keep the container hard-block
// threshold at 4 so the 3rd run triggers verify_judge repair/wrap-up while runaway loops
// past the audit are still hard-blocked.
export const REPEATED_TOOL_BLOCK_THRESHOLD_CONTAINER = 4

export interface ExecutedToolCallRecord {
  readonly call: ChatToolCall
  readonly effectiveName: string
  readonly effectiveRawArgs: string
  readonly summary: string
  readonly deduped: boolean
  readonly mutated: boolean
  readonly ok: boolean
  readonly preview: string
  readonly durationMs: number
  readonly content: string
  readonly rawOutput?: string | undefined
  readonly grepZeroMatchQuery?: string | undefined
  readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
  readonly diff?: PersistedToolDiffMetadata | undefined
  readonly taintedUntrustedExternal?: boolean | undefined
}

export interface RepeatedToolCallEntry {
  readonly count: number
  readonly lastOutputHash: string
  readonly lastOutputPreview: string
}

export function classifyToolCallForExecutor(
  call: ChatToolCall,
  idx: number,
  deps: {
    readonly turnNumber: number
    readonly round: number
    readonly turnId: TurnId
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>
    readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
    readonly activeTurnEndpoint: ChatEndpoint
    readonly worktreeRoot: string | undefined
    readonly evaluateToolPermission: (
      toolName: string,
      opts: {
        readonly isReadOnly: boolean
        readonly rawArgs?: string | undefined
        readonly parsedInput?: unknown
      }
    ) => PermissionDecision
    readonly isTaintedEscalationSink?:
      | ((toolName: string, rawArgs: string) => boolean)
      | undefined
  }
): StreamingToolMetadata {
  const callId = makeToolCallId(
    call.id.trim().length > 0 ? call.id : `call_${deps.turnNumber}_${deps.round + 1}_${idx}`
  )
  const tool = deps.toolMap.get(call.name)
  let summary = tool ? tool.summarizeArgs(call.arguments) : ""
  if (call.name === "bash") {
    try {
      const parsedBash = JSON.parse(call.arguments) as Record<string, unknown>
      if (
        typeof parsedBash["description"] === "string" &&
        parsedBash["description"].trim().length > 0
      ) {
        summary = `Running ${parsedBash["description"].trim().replace(/[.…]+$/, "")}…`
      }
    } catch {
      // Keep default command summary
    }
  }
  if (!tool) {
    return {
      concurrencySafe: false,
      deferUntilStreamComplete: true,
      summary,
      callId,
      turnId: deps.turnId
    }
  }
  const permTarget = resolvePermissionTarget(call, tool, deps.deferredCandidatePool, deps.toolMap)
  const parsedArgs = parseJsonArgsStrict(permTarget.effectiveRawArgs)
  const parsedInput = parsedArgs.ok ? parsedArgs.value : undefined
  const toolConcurrencySafe = permTarget.effectiveTool.isConcurrencySafe(parsedInput)
  const inputReadOnly = permTarget.effectiveTool.isReadOnly(parsedInput)
  const modeCheckReadOnly =
    inputReadOnly ||
    permTarget.effectiveName === AGENT_TOOL_NAME ||
    permTarget.effectiveName === SEND_MESSAGE_TOOL_NAME ||
    permTarget.effectiveName === EXECUTE_BATCH_TOOL_NAME
  const permDecision = deps.evaluateToolPermission(permTarget.effectiveName, {
    isReadOnly: modeCheckReadOnly,
    rawArgs: permTarget.effectiveRawArgs,
    parsedInput
  })
  const isMutating = isMutatingToolName(permTarget.effectiveName, inputReadOnly)
  const worktreeUnsafe =
    isMutating &&
    deps.worktreeRoot !== undefined &&
    !checkWorktreeToolConfinement({
      toolName: permTarget.effectiveName,
      rawArgs: permTarget.effectiveRawArgs,
      worktreeRoot: deps.worktreeRoot,
      readOnlyMode: false
    }).safe
  const taintedEscalation = Boolean(
    deps.isTaintedEscalationSink?.(permTarget.effectiveName, permTarget.effectiveRawArgs)
  )
  const requiresApproval = permDecision.behavior === "ask" || worktreeUnsafe || taintedEscalation
  const concurrencySafe = toolConcurrencySafe && !requiresApproval
  const isForkSubagent =
    permTarget.effectiveName === AGENT_TOOL_NAME &&
    parsedInput !== undefined &&
    typeof parsedInput === "object" &&
    parsedInput !== null &&
    (parsedInput as { readonly subagent_type?: unknown }).subagent_type === "fork"
  // On single-slot local Psionic endpoints (`--max-slots 1`), never fire a child
  // `agent` LLM request mid-stream while the parent's own slot is still open (#14784).
  const isSingleSlotLocalSubagent =
    permTarget.effectiveName === AGENT_TOOL_NAME &&
    isSingleSlotLocalEndpoint(deps.activeTurnEndpoint)
  const canRunSpeculatively =
    concurrencySafe &&
    parsedArgs.ok &&
    !isMutating &&
    !isForkSubagent &&
    !isSingleSlotLocalSubagent &&
    permTarget.effectiveName !== EXECUTE_BATCH_TOOL_NAME &&
    permDecision.behavior === "allow"
  return {
    concurrencySafe,
    deferUntilStreamComplete: !canRunSpeculatively,
    summary,
    callId,
    turnId: deps.turnId
  }
}

export interface ExecuteSingleToolCallDeps {
  readonly toolPipeline: ToolPipelineShape
  readonly turnNumber: number
  readonly round: number
  readonly turnId: TurnId
  readonly depth: number
  readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
  readonly toolContext: ToolExecutionContext & WorkspaceToolContext
  readonly activeTurnEndpoint: ChatEndpoint
  readonly mode?: import("./provider.ts").ExecutionMode | undefined
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly enableEditAutoRepair?: boolean | undefined
  readonly editAutoRepairCaller?: EditAutoRepairCaller | undefined
  readonly stallWatchdog?: StallWatchdog | undefined
  readonly containerBinding: SessionContainerBinding | null
  readonly getCwd: () => string
  readonly getAdditionalDirs: () => ReadonlyArray<string>
  readonly fileStateCache: FileStateCache
  readonly turnSnapshots: TurnSnapshotStore
  readonly goalStore?: GoalStore | undefined
  readonly lspBridge: SessionLspBridge
  readonly nestedInstructionTracker: NestedInstructionTracker
  readonly turnAttachmentTracker: TurnAttachmentTracker
  readonly hooks: SessionHooksBridge
  readonly signal: AbortSignal | undefined
  readonly fetchImpl: typeof fetch | undefined
  readonly onApprovalRequest: StructuredToolApprovalHandler | undefined
  readonly getRoundForkSnapshot: () => PsionicParentForkSnapshot | undefined
  readonly getAuthorizeDeps: () => AuthorizeToolTargetDeps
  readonly executedCalls: Set<string>
  readonly roundExecutedCalls: Set<string>
  readonly repeatedToolCalls: Map<string, RepeatedToolCallEntry>
  readonly zeroMatchQueries: Map<string, number>
  readonly exhaustiveUnfilteredGreps: Map<string, string>
  readonly roundExhaustiveUnfilteredGreps: Map<string, string>
  readonly markTodoUpdated: () => void
  readonly recordCachedFileContent: (filePath: string, content: string) => void
  readonly activateMatchingPathSkills: (
    targetFilePath: string,
    toolCwd: string
  ) => ReadonlyArray<{ readonly skill: DiscoveredSkillEntry; readonly block: string }>
  readonly recordImplicitSkillToolAccess: (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly parsedInput: Readonly<Record<string, unknown>>
    readonly toolCwd: string
  }) => void
  readonly recordToolCallResultMeta: (toolCallId: string, meta: RichToolCallResultMetadata) => void
  readonly credentialVault?: SessionCredentialVaultManager | undefined
}

function makeFailureOutcome(input: {
  readonly call: ChatToolCall
  readonly callId: ReturnType<typeof makeToolCallId>
  readonly turnId: TurnId
  readonly summary: string
  readonly preview: string
  readonly content: string
  readonly started: number
  readonly effectiveName?: string | undefined
  readonly effectiveRawArgs?: string | undefined
  readonly deduped?: boolean | undefined
}): StreamingToolExecutionOutcome<ExecutedToolCallRecord> {
  const durationMs = Date.now() - input.started
  const event = ChatTurnEvent.cases.ToolCallResult.make({
    id: input.callId,
    turnId: input.turnId,
    name: input.call.name,
    summary: input.summary,
    preview: input.preview,
    ok: false,
    durationMs
  })
  return {
    events: [event],
    result: {
      call: input.call,
      effectiveName: input.effectiveName ?? input.call.name,
      effectiveRawArgs: input.effectiveRawArgs ?? input.call.arguments,
      summary: input.summary,
      deduped: input.deduped ?? false,
      mutated: false,
      ok: false,
      preview: input.preview,
      durationMs,
      content: input.content
    }
  }
}

export function executeSingleToolCall(
  input: StreamingToolExecutionInput,
  deps: ExecuteSingleToolCallDeps
): Effect.Effect<StreamingToolExecutionOutcome<ExecutedToolCallRecord>> {
  const { call, index, metadata, signal: toolSignal, emitProgress } = input
  const started = Date.now()
  const callId =
    metadata.callId ??
    makeToolCallId(
      call.id.trim().length > 0 ? call.id : `call_${deps.turnNumber}_${deps.round + 1}_${index}`
    )
  const tool = deps.toolMap.get(call.name)
  const summary = metadata.summary ?? (tool ? tool.summarizeArgs(call.arguments) : "")
  const dedupeKey = `${call.name}:${canonicalizeToolArgs(call.name, call.arguments)}`
  const grepMeta = call.name === "grep" ? parseGrepMeta(call.arguments) : undefined
  const activeVaultMgr =
    deps.credentialVault ??
    resolveSessionCredentialVaultManager(
      deps.toolContext.sandbox?.secretVault ?? deps.toolContext.sandbox?.lastHopProxy?.vault
    )
  const callToolContext: ToolExecutionContext & WorkspaceToolContext = {
    ...deps.toolContext,
    cwd: deps.getCwd(),
    signal: toolSignal,
    ...(activeVaultMgr
      ? { sandbox: activeVaultMgr.enrichSandboxOptions(deps.toolContext.sandbox) }
      : {})
  }

  // Synchronous intra-turn dedupe check BEFORE yielding to Effect fibers so two
  // identical parallel calls in the same round deterministically dedupe the second.
  const isDedupeEligible =
    Boolean(tool?.isReadOnly()) && call.name !== tbenchCapabilities.visualCaptureToolName
  const alreadySeen = deps.executedCalls.has(dedupeKey) || deps.roundExecutedCalls.has(dedupeKey)
  let bypassIntraTurnDedupe = false
  if (
    isDedupeEligible &&
    alreadySeen &&
    call.name === "read" &&
    deps.containerBinding === null
  ) {
    const readTarget = extractMutatedFilePath(call.arguments)
    if (readTarget) {
      try {
        const resolvedRead = resolveToolPath(
          callToolContext.cwd,
          readTarget,
          process.env["OA_AGENT_CONFINE_CWD"] === "1"
        )
        if (deps.fileStateCache.isStaleOnDisk(resolvedRead)) {
          bypassIntraTurnDedupe = true
        }
      } catch {
        // Fall through to standard dedupe
      }
    }
  }
  const isDuplicateCall = isDedupeEligible && alreadySeen && !bypassIntraTurnDedupe
  if (isDedupeEligible && !isDuplicateCall) {
    deps.roundExecutedCalls.add(dedupeKey)
  }
  const priorRepeat = deps.repeatedToolCalls.get(dedupeKey)
  const effectiveRepeatBlockThreshold =
    deps.containerBinding !== null
      ? REPEATED_TOOL_BLOCK_THRESHOLD_CONTAINER
      : REPEATED_TOOL_BLOCK_THRESHOLD
  const isRepeatedLoopBlocked =
    !isDuplicateCall &&
    call.name !== tbenchCapabilities.visualCaptureToolName &&
    priorRepeat !== undefined &&
    priorRepeat.count >= effectiveRepeatBlockThreshold

  return Effect.gen(function* () {
    if (toolSignal.aborted || deps.signal?.aborted) {
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "aborted",
        content: `Aborted ${call.name}.`,
        started
      })
    }

    if (isDuplicateCall) {
      const priorSnippet = priorRepeat?.lastOutputPreview.trim() ?? ""
      const snippetSuffix =
        priorSnippet.length > 0
          ? `\n\nPrior observed output from this exact call:\n${priorSnippet}`
          : ""
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "duplicate skipped",
        deduped: true,
        content:
          `Duplicate tool call skipped: ${call.name}(${summary}) already ran earlier in this turn with unchanged workspace state. ` +
          `Do not repeat identical calls — use the previous result or give your final answer now.${snippetSuffix}`,
        started
      })
    }

    if (isRepeatedLoopBlocked && priorRepeat) {
      const priorSnippet = priorRepeat.lastOutputPreview.trim()
      const snippetSuffix =
        priorSnippet.length > 0
          ? `\n\nPrior observed output from this exact call:\n${priorSnippet}`
          : ""
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "duplicate loop blocked",
        deduped: true,
        content:
          `Duplicate tool call blocked: ${call.name}(${summary}) already ran ${priorRepeat.count}× with identical output. ` +
          `Do not repeat identical calls — use the previous result, change strategy, or give your final answer now.${snippetSuffix}`,
        started
      })
    }

    if (grepMeta && !grepMeta.isUnfiltered) {
      const priorSummary =
        deps.roundExhaustiveUnfilteredGreps.get(grepMeta.query) ??
        deps.exhaustiveUnfilteredGreps.get(grepMeta.query)
      if (priorSummary !== undefined) {
        return makeFailureOutcome({
          call,
          callId,
          turnId: deps.turnId,
          summary,
          preview: "already searched all files",
          deduped: true,
          content:
            `Skipped redundant filtered search: an unfiltered grep("${grepMeta.query}") already searched ALL files in ${callToolContext.cwd} (${priorSummary}). ` +
            "Do not sweep individual file extensions — synthesize your answer from the unfiltered results (or report that it is absent from this checkout).",
          started
        })
      }
    }

    if (deps.stallWatchdog) {
      const preQuarantine = deps.stallWatchdog.checkQuarantinedCall(call.name, call.arguments)
      if (preQuarantine.blocked) {
        return makeFailureOutcome({
          call,
          callId,
          turnId: deps.turnId,
          summary,
          preview: "watchdog blocked retry",
          deduped: true,
          content: preQuarantine.message,
          started
        })
      }
    }

    const aliasResolved = yield* deps.toolPipeline.repairCallArguments({
      calledName: call.name,
      rawArgs: call.arguments,
      toolMap: deps.toolMap
    })
    const resolvedTool = aliasResolved.resolvedTool
    if (!resolvedTool) {
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "unknown tool",
        content: `Unknown tool '${call.name}'.`,
        started
      })
    }

    const effectiveCall: ChatToolCall =
      aliasResolved.resolvedToolName === call.name &&
      aliasResolved.effectiveRawArgs === call.arguments
        ? call
        : {
            ...call,
            name: aliasResolved.resolvedToolName,
            arguments: aliasResolved.effectiveRawArgs
          }

    // Step 1: Pre-permission strict argument validation (after ToolInputRepair stage)
    const outerParsed = parseJsonArgsStrict(effectiveCall.arguments)
    if (!outerParsed.ok) {
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "invalid arguments",
        content: `Invalid arguments for '${effectiveCall.name}': ${outerParsed.error}`,
        started
      })
    }

    const permTarget = resolvePermissionTarget(
      effectiveCall,
      resolvedTool,
      deps.deferredCandidatePool,
      deps.toolMap
    )
    if (
      resolvedTool.name === CALL_DYNAMIC_TOOL_NAME &&
      permTarget.effectiveTool === resolvedTool &&
      resolvedTool.validateInput
    ) {
      const outerValidation = resolvedTool.validateInput(outerParsed.value, callToolContext)
      if (!outerValidation.ok) {
        return makeFailureOutcome({
          call,
          callId,
          turnId: deps.turnId,
          summary,
          preview: "invalid arguments",
          content: outerValidation.error,
          started
        })
      }
    }
    const targetRepair =
      permTarget.effectiveTool === resolvedTool
        ? undefined
        : deps.toolPipeline.repairTargetArguments({
            toolName: permTarget.effectiveName,
            rawArgs: permTarget.effectiveRawArgs,
            schema: permTarget.effectiveTool.parameters
          })
    const repairedTargetRawArgs =
      targetRepair && targetRepair.ok ? targetRepair.rawArgs : permTarget.effectiveRawArgs
    const combinedRepairNote = [
      aliasResolved.aliasNote,
      permTarget.effectiveTool === resolvedTool
        ? aliasResolved.outerRepair?.repairNote
        : targetRepair?.repairNote
    ]
      .filter((n): n is string => Boolean(n && n.length > 0))
      .join("\n")
    const effectiveParsed =
      permTarget.effectiveTool === resolvedTool
        ? outerParsed
        : parseJsonArgsStrict(repairedTargetRawArgs)
    if (!effectiveParsed.ok) {
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "invalid arguments",
        effectiveName: permTarget.effectiveName,
        effectiveRawArgs: repairedTargetRawArgs,
        content: `Invalid arguments for '${permTarget.effectiveName}': ${effectiveParsed.error}`,
        started
      })
    }

    const parsedInput = effectiveParsed.value
    const validationResult = permTarget.effectiveTool.validateInput
      ? permTarget.effectiveTool.validateInput(parsedInput, callToolContext)
      : validateToolParameters(permTarget.effectiveTool.parameters, parsedInput)
    if (!validationResult.ok) {
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: "invalid arguments",
        effectiveName: permTarget.effectiveName,
        effectiveRawArgs: repairedTargetRawArgs,
        content: validationResult.error,
        started
      })
    }

    // Step 2: Unified authorization gate
    const authDeps = deps.getAuthorizeDeps()
    const authResult = yield* authorizeToolTarget(
      {
        ...permTarget,
        effectiveRawArgs: repairedTargetRawArgs,
        effectiveSummary:
          repairedTargetRawArgs === permTarget.effectiveRawArgs
            ? permTarget.effectiveSummary
            : permTarget.effectiveTool.summarizeArgs(repairedTargetRawArgs),
        toolCallId: callId,
        parsedInput
      },
      callToolContext,
      authDeps
    )
    if (!authResult.allowed) {
      const durationMs = Date.now() - started
      if (authResult.validationFailed) {
        yield* deps.hooks.emitPostToolUseFailure(
          {
            turnId: deps.turnId,
            toolName: permTarget.effectiveName,
            toolCallId: callId,
            rawArgs: authResult.effectiveRawArgs,
            toolInput: authResult.parsedInput,
            error: authResult.content,
            preview: authResult.preview,
            durationMs
          },
          {
            endpoint: deps.activeTurnEndpoint,
            fetchImpl: deps.fetchImpl,
            signal: deps.signal
          }
        )
      }
      return makeFailureOutcome({
        call,
        callId,
        turnId: deps.turnId,
        summary,
        preview: authResult.preview,
        effectiveName: permTarget.effectiveName,
        effectiveRawArgs: authResult.effectiveRawArgs,
        content: authResult.content,
        started
      })
    }

    let executedEffectiveRawArgs = authResult.effectiveRawArgs
    let executedEffectiveInput = authResult.parsedInput
    if (activeVaultMgr && activeVaultMgr.hasActiveSecrets()) {
      if (activeVaultMgr.hasPendingProxyWork()) {
        yield* Effect.promise(() => activeVaultMgr.ensureLastHopProxy())
      }
      const preparedOutbound = activeVaultMgr.prepareOutboundToolArgs(
        permTarget.effectiveName,
        executedEffectiveRawArgs
      )
      if (!preparedOutbound.ok) {
        const scrubbedErr = activeVaultMgr.scrubTextForLlm(preparedOutbound.error)
        return makeFailureOutcome({
          call,
          callId,
          turnId: deps.turnId,
          summary,
          preview: "secret boundary denied",
          effectiveName: permTarget.effectiveName,
          effectiveRawArgs: executedEffectiveRawArgs,
          content: scrubbedErr,
          started
        })
      }
      if (preparedOutbound.rawArgs !== executedEffectiveRawArgs) {
        executedEffectiveRawArgs = preparedOutbound.rawArgs
        const reparsed = parseJsonArgsStrict(executedEffectiveRawArgs)
        if (reparsed.ok) {
          executedEffectiveInput = reparsed.value
        }
      }
    }
    const executedSummary =
      permTarget.effectiveTool === resolvedTool ? authResult.effectiveSummary : summary
    const executedCallArgs =
      permTarget.effectiveTool === resolvedTool
        ? executedEffectiveRawArgs
        : executedEffectiveRawArgs === repairedTargetRawArgs
          ? effectiveCall.arguments
          : JSON.stringify({
              name: permTarget.effectiveName,
              arguments: executedEffectiveInput
            })

    const effectiveSnapshotTurn =
      deps.depth === 0
        ? deps.turnNumber
        : deps.turnSnapshots.getLatestTurnNumber() || deps.turnNumber
    let pendingTurnSnapshot: PendingPreEditSnapshot | undefined
    let pendingTurnSnapshots: ReadonlyArray<PendingPreEditSnapshot> | undefined
    const pendingBashSnapshots: Array<PendingPreEditSnapshot> = []
    let preEditTextContent: string | undefined
    let preEditExisted = false
    let resolvedMutatedTargetPath: string | undefined
    let resolvedMutatedTargetPaths: ReadonlyArray<string> | undefined
    let filePreconditionBlockedOutput: WorkspaceToolOutput | undefined
    let batchTaintedUntrustedExternal = false
    if (
      deps.containerBinding === null &&
      permTarget.effectiveName === "bash"
    ) {
      const bashCmd =
        typeof executedEffectiveInput["command"] === "string"
          ? executedEffectiveInput["command"]
          : extractBashCommandFromRawArgs(executedEffectiveRawArgs)
      if (bashCmd) {
        const deletionAnalysis = extractShellDeletionTargets(bashCmd, callToolContext.cwd)
        for (const targetFile of deletionAnalysis.snapshotTargets) {
          const snap = deps.turnSnapshots.preparePreEditSnapshot(effectiveSnapshotTurn, targetFile)
          if (snap) pendingBashSnapshots.push(snap)
        }
      }
    }
    if (
      deps.containerBinding === null &&
      (permTarget.effectiveName === "write" ||
        permTarget.effectiveName === "edit" ||
        permTarget.effectiveName === "patch" ||
        permTarget.effectiveName === NOTEBOOK_EDIT_TOOL_NAME)
    ) {
      const precond = deps.toolPipeline.verifyFilePreconditionAndSnapshot({
        toolName: permTarget.effectiveName,
        rawArgs: executedEffectiveRawArgs,
        cwd: callToolContext.cwd,
        turnNumber: effectiveSnapshotTurn,
        fileStateCache: deps.fileStateCache,
        turnSnapshots: deps.turnSnapshots,
        additionalDirs: deps.getAdditionalDirs(),
        confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1",
        enableHashlines: callToolContext.enableHashlines
      })
      if (!precond.allowed) {
        resolvedMutatedTargetPath = precond.resolvedPath
        filePreconditionBlockedOutput = {
          ok: false,
          preview: precond.preview,
          content: precond.message
        }
      } else {
        resolvedMutatedTargetPath = precond.resolvedPath
        resolvedMutatedTargetPaths = precond.resolvedPaths
        preEditExisted = precond.existedBefore === true
        pendingTurnSnapshot = precond.pendingNewFileSnapshot
        pendingTurnSnapshots = precond.pendingNewFileSnapshots
        preEditTextContent = precond.preEditText
      }
    }

    let editStartLine: number | undefined
    if (permTarget.effectiveName === "edit" && preEditTextContent !== undefined) {
      const oldStr =
        typeof executedEffectiveInput["oldString"] === "string"
          ? executedEffectiveInput["oldString"]
          : typeof executedEffectiveInput["old_string"] === "string"
            ? executedEffectiveInput["old_string"]
            : undefined
      if (oldStr && oldStr.length > 0) {
        const normalizedPre = preEditTextContent.replace(/\r\n/g, "\n")
        const normalizedOld = oldStr.replace(/\r\n/g, "\n")
        const matchIdx = normalizedPre.indexOf(normalizedOld)
        if (matchIdx >= 0) {
          let lineNum = 1
          for (let idx = 0; idx < matchIdx; idx += 1) {
            if (normalizedPre.charCodeAt(idx) === 10) lineNum += 1
          }
          editStartLine = lineNum
        }
      } else if (Array.isArray(executedEffectiveInput["edits"]) && executedEffectiveInput["edits"].length > 0) {
        const firstHunk = executedEffectiveInput["edits"][0] as Record<string, unknown> | undefined
        const rawStart =
          typeof firstHunk?.["startAnchor"] === "string"
            ? firstHunk["startAnchor"]
            : typeof firstHunk?.["start_anchor"] === "string"
              ? firstHunk["start_anchor"]
              : undefined
        if (rawStart) {
          const parsedAnchor = parseHashlineAnchor(rawStart)
          if (parsedAnchor && parsedAnchor.line >= 1) {
            editStartLine = parsedAnchor.line
          }
        }
      }
    }

    const structuredApprovalHandler = deps.onApprovalRequest
    const forwardedToolApprovalHandler = toLegacyToolApprovalHandler(structuredApprovalHandler)

    // Live streaming Bash output chunks + 1Hz silent-command heartbeat (`ToolCallProgress`)
    let bashProgressChunksEmitted = 0
    let bashTailTimer: ReturnType<typeof setInterval> | undefined
    let bashHeartbeatTimer: ReturnType<typeof setInterval> | undefined
    let bashTailFilePath: string | undefined
    let bashTailOffset = 0
    let bashTotalLines = 0
    const bashStartedMs = Date.now()
    const bashTimeoutMs =
      permTarget.effectiveName === "bash" &&
      typeof executedEffectiveInput["timeoutMs"] === "number" &&
      Number.isFinite(executedEffectiveInput["timeoutMs"]) &&
      executedEffectiveInput["timeoutMs"] > 0
        ? Math.min(600_000, Math.max(1_000, Math.floor(executedEffectiveInput["timeoutMs"])))
        : 30_000
    const flushBashOutputTail = (): void => {
      if (!bashTailFilePath) return
      try {
        const stat = fs.statSync(bashTailFilePath)
        if (stat.size <= bashTailOffset) return
        const toRead = Math.min(8_192, stat.size - bashTailOffset)
        const fd = fs.openSync(bashTailFilePath, "r")
        try {
          const buf = Buffer.allocUnsafe(toRead)
          const bytesRead = fs.readSync(fd, buf, 0, toRead, bashTailOffset)
          if (bytesRead > 0) {
            bashTailOffset += bytesRead
            const chunkText = buf.subarray(0, bytesRead).toString("utf8")
            if (chunkText.length > 0) {
              for (let ci = 0; ci < chunkText.length; ci += 1) {
                if (chunkText.charCodeAt(ci) === 10) bashTotalLines += 1
              }
              bashProgressChunksEmitted += 1
              const elapsedMs = Math.max(0, Date.now() - bashStartedMs)
              emitProgress({
                detail: chunkText,
                chunk: chunkText,
                stream: "stdout",
                elapsedMs,
                timeoutMs: bashTimeoutMs,
                totalBytes: bashTailOffset,
                totalLines: bashTotalLines
              })
            }
          }
        } finally {
          fs.closeSync(fd)
        }
      } catch {
        // File may not exist yet or was cleaned up after command exit
      }
    }

    let executionToolContext: ToolExecutionContext = activeVaultMgr
      ? {
          ...callToolContext,
          sandbox: activeVaultMgr.enrichSandboxOptions(callToolContext.sandbox)
        }
      : callToolContext
    if (permTarget.effectiveName === "bash") {
      bashHeartbeatTimer = setInterval(() => {
        flushBashOutputTail()
        const elapsedMs = Math.max(0, Date.now() - bashStartedMs)
        emitProgress({
          detail: `${(elapsedMs / 1000).toFixed(0)}s elapsed`,
          elapsedMs,
          timeoutMs: bashTimeoutMs,
          totalBytes: bashTailOffset,
          totalLines: bashTotalLines
        })
      }, 1_000)
      bashHeartbeatTimer.unref?.()
    }
    if (permTarget.effectiveName === "bash" && callToolContext.sandbox?.watchdog) {
      const realWatchdog = callToolContext.sandbox.watchdog
      const streamingWatchdog = new Proxy(realWatchdog, {
        get(target, prop) {
          if (prop === "registerOutputFile") {
            return (
              filePath: string,
              pid: number | null,
              onCap?: Parameters<typeof realWatchdog.registerOutputFile>[2]
            ) => {
              bashTailFilePath = filePath
              bashTailOffset = 0
              if (!bashTailTimer) {
                bashTailTimer = setInterval(flushBashOutputTail, 75)
                bashTailTimer.unref?.()
              }
              return target.registerOutputFile(filePath, pid, onCap)
            }
          }
          const val = target[prop as keyof typeof target]
          return typeof val === "function" ? val.bind(target) : val
        }
      })
      executionToolContext = {
        ...callToolContext,
        sandbox: {
          ...callToolContext.sandbox,
          watchdog: streamingWatchdog
        }
      }
    }

    const roundForkSnapshot = deps.getRoundForkSnapshot()
    let output: WorkspaceToolOutput
    try {
      output = filePreconditionBlockedOutput
        ? filePreconditionBlockedOutput
        : isSubagentTool(permTarget.effectiveTool)
        ? yield* permTarget.effectiveTool.executeWithHooks(
            executedEffectiveRawArgs,
            executionToolContext,
            {
              signal: toolSignal,
              fetchImpl: deps.fetchImpl,
              onApprovalRequest: structuredApprovalHandler,
              parentForkSnapshot: roundForkSnapshot,
              onProgress: (detail) => {
                emitProgress(detail)
              }
            }
          )
        : isSkillTool(permTarget.effectiveTool)
          ? yield* permTarget.effectiveTool.executeWithHooks(
              executedEffectiveRawArgs,
              executionToolContext,
              {
                signal: toolSignal,
                fetchImpl: deps.fetchImpl,
                onApprovalRequest: forwardedToolApprovalHandler,
                onProgress: (detail) => {
                  emitProgress(detail)
                }
              }
            )
          : isSendMessageTool(permTarget.effectiveTool)
            ? yield* permTarget.effectiveTool.executeWithHooks(
                executedEffectiveRawArgs,
                executionToolContext,
                {
                  signal: toolSignal,
                  fetchImpl: deps.fetchImpl,
                  onApprovalRequest: forwardedToolApprovalHandler,
                  onProgress: (detail) => {
                    emitProgress(detail)
                  }
                }
              )
            : isWorkflowTool(permTarget.effectiveTool)
              ? yield* permTarget.effectiveTool.executeWithHooks(
                  executedEffectiveRawArgs,
                  executionToolContext,
                  {
                    signal: toolSignal,
                    fetchImpl: deps.fetchImpl,
                    onApprovalRequest: forwardedToolApprovalHandler,
                    parentForkSnapshot: roundForkSnapshot,
                    onProgress: (detail) => {
                      emitProgress(detail)
                    }
                  }
                )
              : isExecuteBatchTool(permTarget.effectiveTool)
                ? yield* (() => {
                    const batchTool = permTarget.effectiveTool
                    const baseAuthDeps = deps.getAuthorizeDeps()
                    const liveBatchProvenance: Array<ProvenanceTaggedMessageLike> = [
                      ...(baseAuthDeps.provenanceMessages ?? [])
                    ]
                    return batchTool.executeWithGate(
                      executedEffectiveRawArgs,
                      executionToolContext,
                      ({ tool: innerTool, rawArgs: innerRawArgs, context: innerCtx }) =>
                        Effect.gen(function* () {
                          const innerSummary = innerTool.summarizeArgs(innerRawArgs)
                          const innerAuthDeps: AuthorizeToolTargetDeps = {
                            ...deps.getAuthorizeDeps(),
                            provenanceMessages: liveBatchProvenance
                          }
                          const innerAuth = yield* authorizeToolTarget(
                            {
                              effectiveTool: innerTool,
                              effectiveName: innerTool.name,
                              effectiveSummary: innerSummary,
                              effectiveRawArgs: innerRawArgs
                            },
                            innerCtx,
                            innerAuthDeps
                          )
                          if (!innerAuth.allowed) {
                            return {
                              ok: false,
                              preview: innerAuth.preview,
                              content: innerAuth.content
                            }
                          }
                          const markInnerProvenanceAndGoal = (
                            innerOut: WorkspaceToolOutput,
                            resolvedPaths?: ReadonlyArray<string>
                          ): void => {
                            if (
                              classifyToolOutputProvenance(
                                innerTool.name,
                                innerAuth.effectiveRawArgs
                              ) === "UntrustedExternal"
                            ) {
                              batchTaintedUntrustedExternal = true
                              liveBatchProvenance.push({
                                role: "tool",
                                toolCallId: "batch_inner_untrusted",
                                toolName: innerTool.name,
                                content: innerOut.content,
                                provenance: "UntrustedExternal"
                              })
                            }
                            if (deps.goalStore) {
                              if (
                                innerOut.ok &&
                                innerOut.mutated &&
                                resolvedPaths &&
                                resolvedPaths.length > 0
                              ) {
                                for (const mp of resolvedPaths) {
                                  const rel = path.relative(innerCtx.cwd, mp)
                                  deps.goalStore.recordFileMutation(
                                    rel.startsWith("..") ? mp : rel
                                  )
                                }
                              } else if (
                                innerTool.name === "bash" &&
                                !/^backgrounded \(/i.test(innerOut.preview)
                              ) {
                                const parsedInnerBash = parseJsonArgsStrict(
                                  innerAuth.effectiveRawArgs
                                )
                                const innerRunInBg =
                                  parsedInnerBash.ok &&
                                  (parsedInnerBash.value["run_in_background"] === true ||
                                    parsedInnerBash.value["runInBackground"] === true ||
                                    parsedInnerBash.value["background"] === true)
                                const cmd = extractBashCommandFromRawArgs(
                                  innerAuth.effectiveRawArgs
                                )?.trim()
                                if (cmd && !innerRunInBg) {
                                  const verifyClass = isVerifyReadOnlyBashCheckCommand(cmd)
                                  const matchesDeclared = Boolean(
                                    deps.goalStore
                                      .getGoal()
                                      ?.verificationCommands?.some((c) => c.trim() === cmd)
                                  )
                                  if (
                                    deps.depth === 0 &&
                                    verifyClass.allowed &&
                                    (isAuthoritativeVerificationCheckCommand(cmd) ||
                                      matchesDeclared)
                                  ) {
                                    deps.goalStore.recordCheckReceipt({
                                      command: cmd,
                                      cwd: innerCtx.cwd,
                                      output: {
                                        ok: innerOut.ok,
                                        exitCode: innerOut.ok ? 0 : 1,
                                        stdout: innerOut.ok ? innerOut.content : "",
                                        stderr: innerOut.ok ? "" : innerOut.content
                                      }
                                    })
                                  } else if (innerOut.ok && !verifyClass.allowed) {
                                    deps.goalStore.recordFileMutation("<bash-mutation>")
                                  }
                                }
                              }
                            }
                          }
                          if (deps.containerBinding === null) {
                            const innerPrecond =
                              deps.toolPipeline.verifyFilePreconditionAndSnapshot({
                                toolName: innerTool.name,
                                rawArgs: innerAuth.effectiveRawArgs,
                                cwd: innerCtx.cwd,
                                turnNumber: effectiveSnapshotTurn,
                                fileStateCache: innerCtx.fileStateCache ?? deps.fileStateCache,
                                turnSnapshots: deps.turnSnapshots,
                                additionalDirs: deps.getAdditionalDirs(),
                                confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1",
                                enableHashlines: innerCtx.enableHashlines
                              })
                            if (!innerPrecond.allowed) {
                              return {
                                ok: false,
                                preview: innerPrecond.preview,
                                content: innerPrecond.message
                              }
                            }
                            const innerOut = yield* innerTool.executeRaw(
                              innerAuth.effectiveRawArgs,
                              innerCtx
                            )
                            const innerPendingSnaps =
                              innerPrecond.pendingNewFileSnapshots ??
                              (innerPrecond.pendingNewFileSnapshot
                                ? [innerPrecond.pendingNewFileSnapshot]
                                : [])
                            if (innerPendingSnaps.length > 0 && innerOut.ok && innerOut.mutated) {
                              for (const s of innerPendingSnaps) {
                                deps.turnSnapshots.commitPreEditSnapshot(effectiveSnapshotTurn, s)
                              }
                            }
                            markInnerProvenanceAndGoal(
                              innerOut,
                              innerPrecond.resolvedPaths ??
                                (innerPrecond.resolvedPath ? [innerPrecond.resolvedPath] : undefined)
                            )
                            return innerOut
                          }
                          const innerOut = yield* innerTool.executeRaw(
                            innerAuth.effectiveRawArgs,
                            innerCtx
                          )
                          markInnerProvenanceAndGoal(innerOut)
                          return innerOut
                        })
                    )
                  })()
                : permTarget.effectiveTool !== resolvedTool
                  ? yield* permTarget.effectiveTool.executeRaw(
                      executedEffectiveRawArgs,
                      executionToolContext
                    )
                  : yield* resolvedTool.executeRaw(executedCallArgs, executionToolContext)
    } finally {
      if (bashHeartbeatTimer) {
        clearInterval(bashHeartbeatTimer)
        bashHeartbeatTimer = undefined
      }
      if (bashTailTimer) {
        clearInterval(bashTailTimer)
        bashTailTimer = undefined
      }
      flushBashOutputTail()
    }

    if (activeVaultMgr && activeVaultMgr.hasActiveSecrets()) {
      output = activeVaultMgr.scrubToolOutput(output)
    }

    if (permTarget.effectiveName === "bash" && bashProgressChunksEmitted === 0) {
      const bashPreviewMeta = parseBashToolResultMetadata(
        output.rawDisplayOutput ?? output.content,
        output.preview,
        output.ok,
        output.rawDisplayOutput ?? output.rawOutput
      )
      if (bashPreviewMeta.fullOutput && bashPreviewMeta.fullOutput.trim().length > 0) {
        emitProgress(bashPreviewMeta.fullOutput.slice(-4_096))
      }
    }

    if (permTarget.effectiveName === "todowrite" && output.ok) {
      deps.markTodoUpdated()
      deps.turnAttachmentTracker.recordTodoUpdated()
    }

    if (output.ok) {
      deps.recordImplicitSkillToolAccess({
        toolName: permTarget.effectiveName,
        rawArgs: executedEffectiveRawArgs,
        parsedInput: executedEffectiveInput,
        toolCwd: callToolContext.cwd
      })
    }

    const allPendingTurnSnapshots =
      pendingTurnSnapshots ?? (pendingTurnSnapshot ? [pendingTurnSnapshot] : [])
    if (allPendingTurnSnapshots.length > 0 && output.ok && output.mutated) {
      for (const snap of allPendingTurnSnapshots) {
        deps.turnSnapshots.commitPreEditSnapshot(effectiveSnapshotTurn, snap)
      }
    }
    if (pendingBashSnapshots.length > 0) {
      for (const snap of pendingBashSnapshots) {
        deps.turnSnapshots.commitPreEditSnapshot(effectiveSnapshotTurn, snap)
      }
    }
    if (deps.goalStore) {
      const mutatedTargets =
        resolvedMutatedTargetPaths ??
        (resolvedMutatedTargetPath ? [resolvedMutatedTargetPath] : [])
      if (output.ok && output.mutated && mutatedTargets.length > 0) {
        for (const mp of mutatedTargets) {
          const rel = path.relative(callToolContext.cwd, mp)
          deps.goalStore.recordFileMutation(rel.startsWith("..") ? mp : rel)
        }
      } else if (
        permTarget.effectiveName === "bash" &&
        !/^backgrounded \(/i.test(output.preview) &&
        executedEffectiveInput["run_in_background"] !== true &&
        executedEffectiveInput["runInBackground"] !== true &&
        executedEffectiveInput["background"] !== true
      ) {
        const rawBashCmdForGoal =
          typeof executedEffectiveInput["command"] === "string"
            ? executedEffectiveInput["command"]
            : extractBashCommandFromRawArgs(executedEffectiveRawArgs)
        const bashCmdForGoal = rawBashCmdForGoal?.trim()
        if (bashCmdForGoal) {
          const verifyClass = isVerifyReadOnlyBashCheckCommand(bashCmdForGoal)
          const matchesDeclared = Boolean(
            deps.goalStore
              .getGoal()
              ?.verificationCommands?.some((c) => c.trim() === bashCmdForGoal)
          )
          if (
            deps.depth === 0 &&
            verifyClass.allowed &&
            (isAuthoritativeVerificationCheckCommand(bashCmdForGoal) || matchesDeclared)
          ) {
            deps.goalStore.recordCheckReceipt({
              command: bashCmdForGoal,
              cwd: callToolContext.cwd,
              output: {
                ok: output.ok,
                exitCode: output.ok ? 0 : 1,
                stdout: output.ok ? output.content : "",
                stderr: output.ok ? "" : output.content
              }
            })
          } else if (output.ok && !verifyClass.allowed) {
            deps.goalStore.recordFileMutation("<bash-mutation>")
          }
        }
      }
    }

    if (
      output.ok &&
      output.mutated &&
      resolvedMutatedTargetPath &&
      (permTarget.effectiveName === "write" ||
        permTarget.effectiveName === "edit" ||
        permTarget.effectiveName === NOTEBOOK_EDIT_TOOL_NAME)
    ) {
      deps.hooks.scheduleFileChanged(
        {
          filePath: resolvedMutatedTargetPath,
          changeKind:
            permTarget.effectiveName === "write" && !preEditExisted ? "created" : "modified",
          source: permTarget.effectiveName
        },
        deps.turnId
      )
    }

    const durationMs = Date.now() - started
    let content = output.content
    let effectivePreview = output.preview
    let effectiveRawOutput = output.rawOutput
    let postEditDiskTextForDiff: string | undefined

    // Post-edit parse-failure auto-repair (`OMP-03` / `#14886`): when an applied `edit` turns a
    // previously valid file into a syntax error (`[Edit Integrity WARNING: ...]`), run a single
    // bounded localized repair and accept ONLY if it parses cleanly and is not a revert.
    if (
      permTarget.effectiveName === "edit" &&
      output.ok &&
      output.mutated &&
      resolvedMutatedTargetPath &&
      preEditTextContent !== undefined &&
      content.includes("[Edit Integrity WARNING:") &&
      deps.containerBinding === null
    ) {
      const repairOutcome = yield* Effect.tryPromise({
        try: () =>
          attemptPostEditAutoRepair({
            cwd: callToolContext.cwd,
            resolvedFilePath: resolvedMutatedTargetPath,
            displayPath: executedSummary || resolvedMutatedTargetPath,
            preEditContent: preEditTextContent,
            toolOutputContent: content,
            fileStateCache: deps.fileStateCache,
            mode: deps.mode ?? "local",
            activeEndpoint: deps.activeTurnEndpoint,
            cloudAuth: deps.cloudAuth,
            enableEditAutoRepair: deps.enableEditAutoRepair,
            caller: deps.editAutoRepairCaller,
            fetchImpl: deps.fetchImpl,
            signal: toolSignal
          }),
        catch: () => ({ repaired: false as const, content })
      }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
      if (repairOutcome.repaired) {
        content = repairOutcome.content
        effectivePreview = effectivePreview.replace(/ · syntax warning$/, " · auto-repaired")
        effectiveRawOutput = undefined
      }
    }

    if (
      permTarget.effectiveName === "edit" &&
      output.ok &&
      output.mutated &&
      resolvedMutatedTargetPath &&
      Array.isArray(executedEffectiveInput["edits"])
    ) {
      try {
        const postBuf = fs.readFileSync(resolvedMutatedTargetPath)
        if (postBuf.byteLength <= 256 * 1024 && !postBuf.subarray(0, Math.min(postBuf.byteLength, 8_192)).includes(0)) {
          postEditDiskTextForDiff = postBuf.toString("utf8")
        }
      } catch {
        // Non-fatal
      }
    }

    // Reset read/search deduplication caches after any workspace mutation
    if (output.mutated) {
      deps.executedCalls.clear()
      deps.roundExecutedCalls.clear()
      deps.zeroMatchQueries.clear()
      deps.exhaustiveUnfilteredGreps.clear()
      deps.roundExhaustiveUnfilteredGreps.clear()
      const isTrueWorkspaceMutation =
        output.ok &&
        (permTarget.effectiveName !== "bash" ||
          !isNonMutatingInspectionBashCommand(
            extractBashCommandFromRawArgs(executedEffectiveRawArgs)
          ))
      if (isTrueWorkspaceMutation) {
        for (const existingKey of deps.repeatedToolCalls.keys()) {
          if (existingKey !== dedupeKey) {
            deps.repeatedToolCalls.delete(existingKey)
          }
        }
      }
    }

    // Conditional `paths:` skill auto-activation & lazy nested instruction / `gotchas.md` injection
    if (
      output.ok &&
      (permTarget.effectiveName === "read" ||
        permTarget.effectiveName === "edit" ||
        permTarget.effectiveName === "write" ||
        permTarget.effectiveName === NOTEBOOK_READ_TOOL_NAME ||
        permTarget.effectiveName === NOTEBOOK_EDIT_TOOL_NAME)
    ) {
      const touchedFilePath = extractToolFilePath(executedEffectiveRawArgs)
      if (touchedFilePath) {
        try {
          const resolvedTouched = resolveToolPath(
            callToolContext.cwd,
            touchedFilePath,
            process.env["OA_AGENT_CONFINE_CWD"] === "1",
            deps.getAdditionalDirs()
          )
          const rawDisk = fs.readFileSync(resolvedTouched)
          if (
            rawDisk.byteLength > 0 &&
            rawDisk.byteLength <= 256 * 1024 &&
            !rawDisk.subarray(0, Math.min(rawDisk.byteLength, 8_192)).includes(0)
          ) {
            deps.recordCachedFileContent(resolvedTouched, rawDisk.toString("utf8"))
          }
        } catch {
          // Non-fatal
        }
        const newlyActivated = deps.activateMatchingPathSkills(touchedFilePath, callToolContext.cwd)
        if (newlyActivated.length > 0) {
          const skillBlocks = newlyActivated.map((a) => a.block).join("\n\n")
          content = `${content}\n\n${skillBlocks}`
          effectiveRawOutput = undefined
        }
        const nestedContext = deps.nestedInstructionTracker.recordTouchedPath(
          touchedFilePath,
          callToolContext.cwd
        )
        if (nestedContext.instructions.length > 0) {
          deps.hooks.scheduleInstructionsLoaded(nestedContext.instructions, deps.turnId)
        }
        if (nestedContext.formattedBlock.length > 0) {
          content = `${content}\n\n${nestedContext.formattedBlock}`
          effectiveRawOutput = undefined
        }
      }
    }

    // Passive post-edit `<lsp_diagnostics>` (host workspace only, lazy & deduplicated)
    if (
      output.ok &&
      (permTarget.effectiveName === "write" || permTarget.effectiveName === "edit") &&
      deps.containerBinding === null
    ) {
      const mutatedPath = extractToolFilePath(executedEffectiveRawArgs)
      if (mutatedPath && deps.lspBridge.supportsPassiveDiagnostics(mutatedPath)) {
        const passive = yield* deps.lspBridge.collectPassivePostEditDiagnostics(
          mutatedPath,
          callToolContext.cwd
        )
        if (passive.formattedBlock) {
          content = `${content}\n\n${passive.formattedBlock}`
          effectiveRawOutput = undefined
        }
      }
    }

    let grepZeroMatchQuery: string | undefined
    if (grepMeta) {
      if (grepMeta.isUnfiltered && output.ok) {
        const matchCount = Number.parseInt(output.preview, 10)
        if (Number.isFinite(matchCount) && matchCount < 20) {
          deps.roundExhaustiveUnfilteredGreps.set(grepMeta.query, output.preview)
        }
      }
      if (output.preview === "0 matches") {
        grepZeroMatchQuery = grepMeta.query
      }
    }

    const hookOverrides = {
      endpoint: deps.activeTurnEndpoint,
      fetchImpl: deps.fetchImpl,
      signal: deps.signal
    }
    if (output.ok) {
      const postHookRes = yield* deps.hooks.emitPostToolUse(
        {
          turnId: deps.turnId,
          toolName: permTarget.effectiveName,
          toolCallId: callId,
          rawArgs: executedEffectiveRawArgs,
          toolInput: executedEffectiveInput,
          output: content,
          preview: effectivePreview,
          mutated: output.mutated,
          durationMs
        },
        hookOverrides
      )
      if (postHookRes.composed.updatedToolOutput !== undefined) {
        content = postHookRes.composed.updatedToolOutput
        effectiveRawOutput = undefined
      }
      if (authResult.additionalContext) {
        content = `${content}\n\n${authResult.additionalContext}`
        effectiveRawOutput = undefined
      }
      if (postHookRes.composed.additionalContext) {
        content = `${content}\n\n${postHookRes.composed.additionalContext}`
        effectiveRawOutput = undefined
      }
    } else {
      const postFailRes = yield* deps.hooks.emitPostToolUseFailure(
        {
          turnId: deps.turnId,
          toolName: permTarget.effectiveName,
          toolCallId: callId,
          rawArgs: executedEffectiveRawArgs,
          toolInput: executedEffectiveInput,
          error: content,
          preview: output.preview,
          durationMs
        },
        hookOverrides
      )
      if (authResult.approvalFeedback) {
        content = `${content}\n\n${authResult.approvalFeedback}`
        effectiveRawOutput = undefined
      }
      if (postFailRes.composed.additionalContext) {
        content = `${content}\n\n${postFailRes.composed.additionalContext}`
        effectiveRawOutput = undefined
      }
    }
    if (combinedRepairNote.length > 0) {
      content = `${content}\n\n${combinedRepairNote}`
      effectiveRawOutput = undefined
    }
    if (output.ok && authResult.approvalFeedback) {
      content = `${content}\n\n${authResult.approvalFeedback}`
      effectiveRawOutput = undefined
    }

    const persistedDiff =
      output.ok && (permTarget.effectiveName === "edit" || permTarget.effectiveName === "write")
        ? extractPersistedToolDiffMetadata(permTarget.effectiveName, executedEffectiveRawArgs, {
            ...(editStartLine !== undefined ? { startLine: editStartLine } : {}),
            ...(postEditDiskTextForDiff !== undefined && preEditTextContent !== undefined
              ? {
                  startLine: 1,
                  oldContent: preEditTextContent,
                  newContent: postEditDiskTextForDiff
                }
              : {}),
            ...(permTarget.effectiveName === "write" &&
            preEditExisted &&
            preEditTextContent !== undefined
              ? { oldContent: preEditTextContent }
              : {})
          })
        : undefined
    if (activeVaultMgr && activeVaultMgr.hasActiveSecrets()) {
      content = activeVaultMgr.scrubTextForLlm(content)
      effectivePreview = activeVaultMgr.scrubTextForLlm(effectivePreview)
      if (effectiveRawOutput !== undefined) {
        effectiveRawOutput = activeVaultMgr.scrubTextForLlm(effectiveRawOutput)
      }
    }

    const richMeta: RichToolCallResultMetadata =
      permTarget.effectiveName === "bash"
        ? {
            ...parseBashToolResultMetadata(
              output.rawDisplayOutput ?? output.content,
              effectivePreview,
              output.ok,
              output.rawDisplayOutput ?? output.rawOutput
            )
          }
        : {
            ...((output.rawDisplayOutput ?? output.rawOutput ?? content).length > 0
              ? { fullOutput: output.rawDisplayOutput ?? output.rawOutput ?? content }
              : {}),
            ...(persistedDiff !== undefined ? { diff: persistedDiff } : {})
          }
    deps.recordToolCallResultMeta(callId, richMeta)

    const event = attachRichToolResultMetadata(
      ChatTurnEvent.cases.ToolCallResult.make({
        id: callId,
        turnId: deps.turnId,
        name: call.name,
        summary: executedSummary,
        preview: effectivePreview,
        ok: output.ok,
        durationMs,
        mutated: output.mutated === true
      }),
      richMeta
    )

    return {
      events: [event],
      result: {
        call,
        effectiveName: permTarget.effectiveName,
        effectiveRawArgs: executedEffectiveRawArgs,
        summary: executedSummary,
        deduped: false,
        mutated: output.mutated === true,
        ok: output.ok,
        preview: effectivePreview,
        durationMs,
        content,
        ...(effectiveRawOutput !== undefined ? { rawOutput: effectiveRawOutput } : {}),
        ...(grepZeroMatchQuery !== undefined ? { grepZeroMatchQuery } : {}),
        ...(output.images && output.images.length > 0 ? { images: output.images } : {}),
        ...(persistedDiff !== undefined ? { diff: persistedDiff } : {}),
        ...(batchTaintedUntrustedExternal ? { taintedUntrustedExternal: true } : {})
      }
    }
  })
}

const ZERO_MATCH_WARN_THRESHOLD = 3
const TWO_CONSECUTIVE_TOOL_ERRORS_NOTE =
  "\nNote: Two consecutive tool calls failed. Stop retrying the same failing approach — diagnose the underlying error from the output above and try a different step."

export interface ProcessToolBatchOutput {
  readonly workspaceDirty: boolean
  readonly roundHadReadOrSearch: boolean
  readonly roundMutated: boolean
  readonly roundBashFailed: boolean
  readonly consecutiveToolErrors: number
  readonly hadMutationThisTurn: boolean
  readonly hadToolErrorThisTurn: boolean
  readonly lastToolErrorSummary: string
  readonly loopBreakEffortOverride: ReasoningEffortProfile | undefined
}

export function processToolBatchResults(
  host: TurnLoopHost,
  input: {
    readonly toolPipeline: ToolPipelineShape
    readonly results: ReadonlyArray<ExecutedToolCallRecord>
    readonly turnNumber: number
    readonly turnId: TurnId
    readonly round: number
    readonly toolCwd: string
    readonly spillSessionId: string
    readonly activeEndpoint: ChatEndpoint
    readonly activeTurnEndpoint: ChatEndpoint
    readonly activeDecisionEndpoint: DecisionEndpoint | undefined
    readonly currentEffortForGate: ReasoningEffortProfile
    readonly userPrompt: string
    readonly doneText: string
    readonly doneReasoning: string
    readonly doneThoughtSignature?: string | undefined
    readonly doneThoughtSignatureModelId?: string | undefined
    readonly zeroMatchQueries: Map<string, number>
    readonly repeatedToolCalls: Map<string, RepeatedToolCallEntry>
    readonly transcriptRecordedToolCallIds: Set<string>
    readonly turnMessages: Array<ChatMessage>
    readonly newHistoryEntries: Array<ChatMessage>
    readonly consecutiveToolErrors: number
    readonly hadMutationThisTurn: boolean
    readonly hadToolErrorThisTurn: boolean
    readonly lastToolErrorSummary: string
  }
): Effect.Effect<ProcessToolBatchOutput> {
  return Effect.gen(function* () {
    const decisionSettings = host.getDecisionSettings()
    const currentContainerBinding = host.getContainerBinding()
    const activeTranscript = host.getTranscript()
    let workspaceDirty = false
    let roundHadReadOrSearch = false
    let roundMutated = false
    let roundBashFailed = false
    let consecutiveToolErrors = input.consecutiveToolErrors
    let hadMutationThisTurn = input.hadMutationThisTurn
    let hadToolErrorThisTurn = input.hadToolErrorThisTurn
    let lastToolErrorSummary = input.lastToolErrorSummary
    let loopBreakEffortOverride: ReasoningEffortProfile | undefined
    let roundRemainingChars = DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS

    for (let resultIdx = 0; resultIdx < input.results.length; resultIdx += 1) {
      const r = input.results[resultIdx]!
      let resultContent = r.content
      if (r.grepZeroMatchQuery !== undefined) {
        const count = (input.zeroMatchQueries.get(r.grepZeroMatchQuery) ?? 0) + 1
        input.zeroMatchQueries.set(r.grepZeroMatchQuery, count)
        if (count >= ZERO_MATCH_WARN_THRESHOLD) {
          resultContent +=
            `\nNote: '${r.grepZeroMatchQuery}' returned 0 matches across ${count} searches in ${input.toolCwd}. ` +
            "Stop repeating this search and report what you found (or that it is absent from this checkout)."
        }
      }
      const isContainerHandledOutput =
        currentContainerBinding !== null &&
        (r.effectiveName === "bash" ||
          r.effectiveName === "read" ||
          r.effectiveName === tbenchCapabilities.readImageToolName ||
          r.effectiveName === tbenchCapabilities.visualCaptureToolName ||
          r.effectiveName === tbenchCapabilities.visualActionToolName ||
          r.effectiveName === "grep" ||
          r.effectiveName === "glob" ||
          r.effectiveName === "list" ||
          r.effectiveName === "write" ||
          r.effectiveName === "edit")
      const isReadLikeSpillExempt =
        r.effectiveName === "read" ||
        r.effectiveName === NOTEBOOK_READ_TOOL_NAME ||
        r.effectiveName === READ_PDF_TOOL_NAME
      const shouldSpill = !r.deduped && !isContainerHandledOutput && !isReadLikeSpillExempt
      if (shouldSpill) {
        const bashCommand =
          r.effectiveName === "bash" ? extractBashCommandFromRawArgs(r.effectiveRawArgs) : undefined
        resultContent = input.toolPipeline.applySpillStage({
          content: resultContent,
          ...(r.rawOutput !== undefined && resultContent === r.content
            ? { rawOutput: r.rawOutput }
            : {}),
          shouldSpill: true,
          spill: (src) => {
            try {
              return spillToolOutputIfNeeded({
                toolCallId: r.call.id,
                toolName: r.effectiveName,
                content: src,
                sessionId: input.spillSessionId,
                command: bashCommand,
                cwd: input.toolCwd,
                state: host.contentReplacementState,
                allowReplay: false,
                roundRemainingChars,
                baseTmpDir: host.spillBaseTmpDir
              }).content
            } catch {
              return stripAnsiAndControlNoise(r.content, { exitNonZero: !r.ok })
            }
          }
        })
        roundRemainingChars = Math.max(0, roundRemainingChars - resultContent.length)
      } else if (r.effectiveName === "bash" && !r.deduped) {
        resultContent = stripAnsiAndControlNoise(resultContent, { exitNonZero: !r.ok })
      }
      if (!r.deduped && r.call.name !== tbenchCapabilities.visualCaptureToolName) {
        const repeatKey = `${r.call.name}:${canonicalizeToolArgs(r.call.name, r.call.arguments)}`
        const outputHash = hashToolResultForLoopDetection(r.content)
        const prior = input.repeatedToolCalls.get(repeatKey)
        if (prior && prior.lastOutputHash === outputHash) {
          const nextCount = prior.count + 1
          input.repeatedToolCalls.set(repeatKey, {
            count: nextCount,
            lastOutputHash: outputHash,
            lastOutputPreview: r.content.slice(0, 420)
          })
          resultContent +=
            `\nNote: Repeated identical tool call detected (${nextCount}× with unchanged output). ` +
            "Do not run this exact call again — use the output above to take the next concrete action or answer the user."
          if (isLocalPsionicQwen4Endpoint(input.activeTurnEndpoint)) {
            loopBreakEffortOverride = "high"
          }
        } else {
          input.repeatedToolCalls.set(repeatKey, {
            count: 1,
            lastOutputHash: outputHash,
            lastOutputPreview: r.content.slice(0, 420)
          })
        }
      }
      if (
        r.effectiveName === "read" ||
        r.effectiveName === NOTEBOOK_READ_TOOL_NAME ||
        r.effectiveName === READ_PDF_TOOL_NAME ||
        r.effectiveName === tbenchCapabilities.readImageToolName ||
        r.effectiveName === tbenchCapabilities.visualCaptureToolName ||
        r.effectiveName === "grep" ||
        r.effectiveName === "glob" ||
        r.effectiveName === "list" ||
        r.effectiveName === LSP_TOOL_NAME
      ) {
        roundHadReadOrSearch = true
      }
      if (r.mutated && r.ok) {
        roundMutated = true
        hadMutationThisTurn = true
      }
      if (r.effectiveName === "bash" && !r.ok) roundBashFailed = true
      if (r.ok) {
        consecutiveToolErrors = 0
        const isLocalQwen4 = isLocalPsionicQwen4Endpoint(input.activeEndpoint)
        const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(input.activeEndpoint)
        const externalCorpusSupported = hasProbedExternalCorpusCapability(
          input.activeEndpoint.baseUrl
        )
        if (
          (isLocalQwen4 || isLocalGlimmer || externalCorpusSupported) &&
          (r.effectiveName === "read" ||
            r.effectiveName === "grep" ||
            r.effectiveName === "edit" ||
            r.effectiveName === "write" ||
            r.mutated)
        ) {
          const parsedForWorkspace = parseJsonArgsStrict(r.effectiveRawArgs)
          const parsedInput: unknown = parsedForWorkspace.ok
            ? parsedForWorkspace.value
            : undefined
          if (
            isLocalQwen4 &&
            (r.effectiveName === "read" ||
              r.effectiveName === "edit" ||
              r.effectiveName === "write") &&
            host.workspaceContext.recordToolCompletion(host.workspaceSessionId, {
              tool: r.effectiveName,
              input: parsedInput,
              result: r.content
            })
          ) {
            workspaceDirty = true
          }
          if (
            host.workspaceCorpus.recordToolExecution({
              toolName: r.effectiveName,
              rawArgs: r.effectiveRawArgs,
              parsedInput,
              output: r.content,
              mutated: r.mutated
            })
          ) {
            workspaceDirty = true
          }
        }
      } else {
        consecutiveToolErrors += 1
        hadToolErrorThisTurn = true
        lastToolErrorSummary = `${r.call.name}(${r.summary}): ${r.preview}`.slice(0, 140)
        if (consecutiveToolErrors >= 2) {
          resultContent += TWO_CONSECUTIVE_TOOL_ERRORS_NOTE
          if (decisionSettings.enabled && input.activeDecisionEndpoint) {
            const escDecision = yield* evaluateEscalationDecision(
              input.activeDecisionEndpoint,
              {
                consecutiveErrors: consecutiveToolErrors,
                currentEffort: input.currentEffortForGate,
                recentToolName: r.call.name,
                recentToolError: resultContent,
                userPrompt: input.userPrompt
              },
              decisionSettings,
              host.decisionStore
            )
            if (escDecision.action === "escalate_effort_inplace") {
              if (
                !isLocalPsionicNemochonkEndpoint(input.activeTurnEndpoint) &&
                !isLocalPsionicGlimmerEndpoint(input.activeTurnEndpoint)
              ) {
                const cur = host.getReasoningEffort()
                if (cur !== "high" && cur !== "xhigh") {
                  host.setReasoningEffortRaw("high")
                }
                resultContent +=
                  "\nNote (Nemotron Decision): Escalated reasoning effort to 'high' in-place while preserving resident prefix cache."
              }
            } else if (escDecision.action === "compact_and_handoff") {
              resultContent +=
                "\nNote (Nemotron Decision): Repeated failures detected — summarize a concise diagnostic brief or escalate to a specialist model / user."
            }
          }
        }
      }
      activeTranscript?.recordToolCall({
        turn: input.turnNumber,
        turnId: input.turnId,
        round: input.round + 1,
        id: r.call.id,
        name: r.call.name,
        arguments: r.call.arguments,
        summary: r.summary,
        deduped: r.deduped,
        ok: r.ok,
        preview: r.preview,
        durationMs: r.durationMs,
        content: resultContent,
        ...(resultIdx === 0 && input.doneText.length > 0
          ? { assistantContent: input.doneText }
          : {}),
        ...(resultIdx === 0 && input.doneReasoning.length > 0
          ? { assistantReasoning: input.doneReasoning }
          : {}),
        ...(resultIdx === 0 && input.doneThoughtSignature
          ? { assistantThoughtSignature: input.doneThoughtSignature }
          : {}),
        ...(resultIdx === 0 && input.doneThoughtSignatureModelId
          ? { assistantThoughtSignatureModelId: input.doneThoughtSignatureModelId }
          : {}),
        ...(r.call.thoughtSignature ? { callThoughtSignature: r.call.thoughtSignature } : {}),
        ...(r.call.thoughtSignatureModelId
          ? { callThoughtSignatureModelId: r.call.thoughtSignatureModelId }
          : {}),
        ...(r.diff !== undefined ? { diff: r.diff } : {})
      })
      input.transcriptRecordedToolCallIds.add(r.call.id)
      const toolMsgImages =
        r.images && r.images.length > 0
          ? r.images.map((img) => ({
              mediaType: img.mediaType,
              dataBase64: img.dataBase64,
              ...(img.label !== undefined ? { label: img.label } : {})
            }))
          : undefined
      const toolMsg: ChatMessage = {
        role: "tool",
        content: resultContent,
        toolCallId: r.call.id,
        toolName: r.call.name,
        ...(r.taintedUntrustedExternal ? { provenance: "UntrustedExternal" } : {}),
        ...(toolMsgImages ? { images: toolMsgImages } : {})
      }
      input.turnMessages.push(toolMsg)
      input.newHistoryEntries.push(toolMsg)
    }

    return {
      workspaceDirty,
      roundHadReadOrSearch,
      roundMutated,
      roundBashFailed,
      consecutiveToolErrors,
      hadMutationThisTurn,
      hadToolErrorThisTurn,
      lastToolErrorSummary,
      loopBreakEffortOverride
    }
  })
}
