/**
 * Speculative round tool classification and post-batch output shaping, spilling, loop detection,
 * workspace corpus recording, escalation gating, and transcript persistence (`TC-03` / `#14956`).
 */
import type { ToolPipelineShape } from "@openagentsinc/agent/psionic-engine/index.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { READ_PDF_TOOL_NAME } from "@openagentsinc/agent/tools/readPdf.ts"
import * as Effect from "effect/Effect"
import { tbenchCapabilities } from "#capabilities/tbench"
import { makeToolCallId, type TurnId } from "../../contracts/ids.ts"
import { NOTEBOOK_READ_TOOL_NAME } from "../../plugins/defaultCatalog.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../../tools/executeBatchTool.ts"
import { LSP_TOOL_NAME } from "../../tools/lspTools.ts"
import { SEND_MESSAGE_TOOL_NAME } from "../../tools/teamTools.ts"
import type { WorkspaceTool, WorkspaceToolImageAttachment } from "../../tools/workspaceTools.ts"
import { evaluateEscalationDecision } from "../decisionGate.ts"
import { isMutatingToolName, type PermissionDecision } from "../permissions.ts"
import {
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicNemochonkEndpoint,
  isLocalPsionicQwen4Endpoint,
  isSingleSlotLocalEndpoint,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ReasoningEffortProfile
} from "../provider.ts"
import {
  canonicalizeToolArgs,
  extractBashCommandFromRawArgs,
  hashToolResultForLoopDetection,
  type TurnLoopHost
} from "../sessionTypes.ts"
import type { StreamingToolMetadata } from "../streamingToolExecutor.ts"
import { AGENT_TOOL_NAME } from "../subagent.ts"
import {
  DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS,
  spillToolOutputIfNeeded
} from "../toolOutputSpill.ts"
import { stripAnsiAndControlNoise } from "../toolOutputShaper.ts"
import { parseJsonArgsStrict, resolvePermissionTarget } from "../toolSurfaceAssembler.ts"
import type { PersistedToolDiffMetadata } from "../transcript.ts"
import { hasProbedExternalCorpusCapability } from "../workspaceCorpusManager.ts"
import { checkWorktreeToolConfinement } from "../worktreeIsolation.ts"
import { isLocalEndpoint, redactSecretsOrPii } from "../../systemone/secretRedaction.ts"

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
    readonly isTaintedEscalationSink?: ((toolName: string, rawArgs: string) => boolean) | undefined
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
    } catch {}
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
        r.effectiveName === "manage_plugins" ||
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
          const parsedInput: unknown = parsedForWorkspace.ok ? parsedForWorkspace.value : undefined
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
          if (
            decisionSettings.enabled &&
            input.activeDecisionEndpoint &&
            (host.getContainerBinding?.() ?? null) === null
          ) {
            const safeRecentToolError =
              input.activeDecisionEndpoint.source === "local"
                ? resultContent
                : redactSecretsOrPii(resultContent).text
            const escDecision = yield* evaluateEscalationDecision(
              input.activeDecisionEndpoint,
              {
                consecutiveErrors: consecutiveToolErrors,
                currentEffort: input.currentEffortForGate,
                recentToolName: r.call.name,
                recentToolError: safeRecentToolError,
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
      const modelToolContent = isLocalEndpoint(input.activeTurnEndpoint)
        ? resultContent
        : redactSecretsOrPii(resultContent).text
      const toolMsg: ChatMessage = {
        role: "tool",
        content: modelToolContent,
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
