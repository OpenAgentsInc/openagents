/**
 * Pure aborted-turn transcript persistence and container diagnostic prompt / hybrid
 * read-only specialist session helpers for `PsionicEngine` (`TC-03` / `#14956`).
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import type { SessionContainerBinding } from "../../sandbox/containerToolRouter.ts"
import type { WorkspaceTool } from "../../tools/workspaceTools.ts"
import type { TurnId } from "../contracts.ts"
import type {
  AbortedTurnCommitResult,
  ChatEndpoint,
  ChatMessage,
  ChatProviderError,
  ChatTurnEvent
} from "../providers/index.ts"
import type { SessionTranscriptWriter } from "../transcript/index.ts"

export function buildContainerDiagPrompt(
  heading: string,
  taskSummaryForTactics: string,
  failedReqs: ReadonlyArray<{ readonly requirement: { readonly text: string } }>,
  diffExcerpt: string
): string {
  return [
    heading,
    taskSummaryForTactics,
    "",
    "Failing / unverified requirements:",
    ...failedReqs.map((f, i) => `${i + 1}. ${f.requirement.text}`),
    "",
    "Current diff / code excerpt:",
    diffExcerpt.slice(0, 3_000),
    "",
    "Read any relevant files under `/app` and return exact, concise line-level fixes (keep total response under 3,000 characters: one crisp bullet per bug with file, function, and exact change)."
  ].join("\n")
}

export function persistAbortedTurnTranscript(input: {
  readonly transcript: SessionTranscriptWriter
  readonly turnNumber: number
  readonly turnId: TurnId
  readonly abortedCommit: AbortedTurnCommitResult
  readonly transcriptRecordedToolCallIds: Set<string>
}): void {
  let committedRound = 0
  let idx = 0
  const committedMsgs = input.abortedCommit.committedMessages
  while (idx < committedMsgs.length) {
    const msg = committedMsgs[idx]!
    if (msg.role !== "assistant") {
      idx += 1
      continue
    }
    committedRound += 1
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const toolMsgById = new Map<string, ChatMessage>()
      let scan = idx + 1
      while (scan < committedMsgs.length && committedMsgs[scan]!.role === "tool") {
        const tMsg = committedMsgs[scan]!
        if (tMsg.toolCallId) toolMsgById.set(tMsg.toolCallId, tMsg)
        scan += 1
      }
      let wroteAssistantHeader = msg.toolCalls.some((c) =>
        input.transcriptRecordedToolCallIds.has(c.id)
      )
      for (const call of msg.toolCalls) {
        if (input.transcriptRecordedToolCallIds.has(call.id)) continue
        const toolMsg = toolMsgById.get(call.id)
        input.transcript.recordToolCall({
          turn: input.turnNumber,
          turnId: input.turnId,
          round: committedRound,
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          summary: "",
          deduped: false,
          ok: false,
          preview: "interrupted",
          durationMs: 0,
          content: toolMsg?.content ?? "[Request interrupted by user for tool use]",
          ...(!wroteAssistantHeader && msg.content.length > 0
            ? { assistantContent: msg.content }
            : {}),
          ...(!wroteAssistantHeader && msg.reasoningContent
            ? { assistantReasoning: msg.reasoningContent }
            : {}),
          ...(!wroteAssistantHeader && msg.thoughtSignature
            ? { assistantThoughtSignature: msg.thoughtSignature }
            : {}),
          ...(!wroteAssistantHeader && msg.thoughtSignatureModelId
            ? { assistantThoughtSignatureModelId: msg.thoughtSignatureModelId }
            : {}),
          ...(call.thoughtSignature ? { callThoughtSignature: call.thoughtSignature } : {}),
          ...(call.thoughtSignatureModelId
            ? { callThoughtSignatureModelId: call.thoughtSignatureModelId }
            : {})
        })
        wroteAssistantHeader = true
        input.transcriptRecordedToolCallIds.add(call.id)
      }
      idx = scan
      continue
    }
    if (
      msg.content.trim().length > 0 ||
      (msg.reasoningContent && msg.reasoningContent.trim().length > 0)
    ) {
      input.transcript.recordAssistantTurn({
        turn: input.turnNumber,
        turnId: input.turnId,
        text: msg.content,
        reasoning: msg.reasoningContent ?? "",
        rounds: committedRound,
        forcedSynthesis: false
      })
    }
    idx += 1
  }
  input.transcript.flushSync()
}

export function runSessionContainerHybridDiagnosis<
  TAuth extends { readonly origin: string; readonly accessToken?: string | undefined }
>(
  deps: {
    readonly cloudAuth: TAuth | undefined
    readonly baseTools: ReadonlyArray<WorkspaceTool>
    readonly cwd: string
    readonly createDiagSession: (input: {
      readonly diagEndpoint: ChatEndpoint
      readonly systemPrompt: string
      readonly cloudAuth: TAuth
      readonly readOnlyContainerTools: ReadonlyArray<WorkspaceTool>
      readonly cwd: string
    }) => {
      bindContainer(binding: SessionContainerBinding): void
      streamTurn(
        prompt: string,
        opts: { readonly signal?: AbortSignal | undefined }
      ): Stream.Stream<ChatTurnEvent, ChatProviderError>
    }
  },
  input: {
    readonly binding: SessionContainerBinding
    readonly diagPrompt: string
    readonly signal?: AbortSignal | undefined
  }
): Effect.Effect<string> {
  return Effect.gen(function* () {
    if (!deps.cloudAuth?.accessToken) return ""
    const diagEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: `${deps.cloudAuth.origin.replace(/\/+$/, "")}/api/v1`,
      model: "google/gemini-4-neon",
      apiKey: deps.cloudAuth.accessToken
    }
    const diagSession = deps.createDiagSession({
      diagEndpoint,
      systemPrompt:
        "You are a concise read-only senior debugging specialist. Inspect the container files and failing requirements, and output a crisp, exact, line-level root-cause checklist of the remaining bugs and exact fixes needed. Do not modify files.",
      cloudAuth: deps.cloudAuth,
      readOnlyContainerTools: deps.baseTools.filter((t) => t.readOnly),
      cwd: deps.cwd
    })
    diagSession.bindContainer(input.binding)
    let diagText = ""
    yield* diagSession.streamTurn(input.diagPrompt, { signal: input.signal }).pipe(
      Stream.runForEach((ev) =>
        Effect.sync(() => {
          if (ev._tag === "Delta") diagText += ev.text
        })
      ),
      Effect.catch(() => Effect.void)
    )
    return diagText
  })
}
