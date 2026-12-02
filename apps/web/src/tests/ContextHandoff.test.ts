import { describe, expect, it } from "vitest"
import {
  buildPortableHandoff,
  buildPortableHandoffFromMessages,
  clampHandoffTokenBudget,
  composePromptWithHandoff,
  computeEffectiveHandoffBudget,
  decodeHandoffCloudEvent,
  DEFAULT_HANDOFF_TOKEN_CAP,
  encodeHandoffCloudEvent,
  estimateTextTokens,
  MAX_HANDOFF_TOKEN_CAP,
  MIN_HANDOFF_TOKEN_CAP,
  resolveConfiguredHandoffTokenCap,
  type ContextHandoffRecord,
  type HandoffSourceEvent
} from "@openagentsinc/shared/context-handoff.ts"
import { foldCloudEventsToSnapshot, type CloudChatEvent } from "@openagentsinc/shared/cloud-wire.ts"

const makeTurnEvents = (
  turnNum: number,
  opts: {
    readonly userText: string
    readonly assistantText?: string | undefined
    readonly thinkingText?: string | undefined
    readonly command?: string | undefined
    readonly commandOutput?: string | undefined
    readonly commandFailed?: boolean | undefined
    readonly diff?: string | undefined
    readonly viewPath?: string | undefined
    readonly interrupted?: boolean | undefined
  }
): Array<HandoffSourceEvent> => {
  const turn = `turn-${turnNum}`
  const baseTs = 1_750_000_000_000 + turnNum * 10_000
  const events: Array<HandoffSourceEvent> = [
    {
      turn,
      kind: "user_message",
      text: opts.userText,
      createdAtMs: baseTs
    }
  ]
  if (opts.thinkingText) {
    events.push({
      turn,
      kind: "thinking_delta",
      text: opts.thinkingText,
      createdAtMs: baseTs + 100
    })
  }
  if (opts.viewPath) {
    events.push({
      turn,
      kind: "view_result",
      toolName: "view",
      toolArgs: JSON.stringify({ path: opts.viewPath }),
      text: "file contents",
      createdAtMs: baseTs + 200
    })
  }
  if (opts.command) {
    events.push({
      turn,
      kind: "command_result",
      toolName: "shell",
      toolArgs: JSON.stringify({ cmd: opts.command }),
      text: opts.commandOutput ?? "ok",
      ...(opts.diff ? { diff: opts.diff } : {}),
      failed: opts.commandFailed === true,
      createdAtMs: baseTs + 300
    })
  }
  if (opts.interrupted) {
    if (opts.assistantText) {
      events.push({
        turn,
        kind: "text_delta",
        text: opts.assistantText,
        createdAtMs: baseTs + 400
      })
    }
    events.push({
      turn,
      kind: "cancelled",
      stopReason: "interrupted",
      text: "",
      createdAtMs: baseTs + 500
    })
  } else if (opts.assistantText !== undefined) {
    events.push({
      turn,
      kind: "completed",
      text: opts.assistantText,
      stopReason: "finished",
      createdAtMs: baseTs + 500
    })
  }
  return events
}

describe("Portable 16k-Token Context Handoff Engine (#30)", () => {
  it("clamps token budgets to [1024, 64000] and defaults to 16000", () => {
    expect(clampHandoffTokenBudget(undefined)).toBe(DEFAULT_HANDOFF_TOKEN_CAP)
    expect(clampHandoffTokenBudget(Number.NaN)).toBe(DEFAULT_HANDOFF_TOKEN_CAP)
    expect(clampHandoffTokenBudget(128)).toBe(MIN_HANDOFF_TOKEN_CAP)
    expect(clampHandoffTokenBudget(1024)).toBe(1024)
    expect(clampHandoffTokenBudget(24_500.9)).toBe(24_500)
    expect(clampHandoffTokenBudget(250_000)).toBe(MAX_HANDOFF_TOKEN_CAP)

    expect(resolveConfiguredHandoffTokenCap(undefined)).toBe(16_000)
    expect(resolveConfiguredHandoffTokenCap("not-a-number")).toBe(16_000)
    expect(resolveConfiguredHandoffTokenCap("500")).toBe(1024)
    expect(resolveConfiguredHandoffTokenCap("32000")).toBe(32_000)
    expect(resolveConfiguredHandoffTokenCap("999999")).toBe(64_000)
  })

  it("auto-compacts and lowers effective budget for smaller-context models", () => {
    const budget = computeEffectiveHandoffBudget({
      tokenBudget: 16_000,
      modelContextWindow: 12_000
    })
    expect(budget.requestedTokenBudget).toBe(16_000)
    expect(budget.budgetLoweredForModel).toBe(true)
    expect(budget.effectiveTokenBudget).toBeLessThanOrEqual(6_000)
    expect(budget.effectiveTokenBudget).toBeGreaterThan(0)

    const events: Array<HandoffSourceEvent> = []
    for (let i = 1; i <= 14; i += 1) {
      events.push(
        ...makeTurnEvents(i, {
          userText: `Turn ${i} request: ${"implement feature details ".repeat(80)}`,
          assistantText: `Turn ${i} reply: ${"completed implementation notes ".repeat(110)}`
        })
      )
    }

    const res = buildPortableHandoff(events, {
      sessionId: "sess-small-ctx",
      tokenBudget: 16_000,
      modelContextWindow: 12_000,
      fromModel: "anthropic/claude-opus-5-5",
      toModel: "small-local-12k"
    })
    expect(res.budgetLoweredForModel).toBe(true)
    expect(res.wasCompacted).toBe(true)
    expect(res.tokenBudget).toBeLessThan(16_000)
    expect(res.estimatedTokens).toBeLessThanOrEqual(res.tokenBudget)
    expect(res.omittedTurnsCount).toBeGreaterThan(0)
  })

  it("preserves original user request, recent turns, interrupted partial turns, key outcomes, changed files, and oa-chats retrieval pointer while excluding reasoning traces", () => {
    const events: Array<HandoffSourceEvent> = []
    events.push(
      ...makeTurnEvents(1, {
        userText: "ORIGINAL_REQUEST_MARKER: Build portable 16k handoff with zero prompt truncation.",
        thinkingText: "SECRET_INTERNAL_CHAIN_OF_THOUGHT_DO_NOT_LEAK",
        assistantText: "Understood. Starting architecture analysis.",
        viewPath: "src/shared/context-handoff.ts",
        command: "pnpm test src/tests/ContextHandoff.test.ts",
        commandOutput: "PASS 12 tests",
        diff: "diff --git a/src/shared/context-handoff.ts b/src/shared/context-handoff.ts\n+++ b/src/shared/context-handoff.ts\n@@ -1 +1 @@\n+export const ok = true\n"
      })
    )
    // Bulk middle turns to force omission within a 2,500-token budget
    for (let i = 2; i <= 18; i += 1) {
      events.push(
        ...makeTurnEvents(i, {
          userText: `Middle turn ${i}: ${"detailed refactoring context ".repeat(90)}`,
          thinkingText: `MIDDLE_REASONING_${i}_SHOULD_BE_EXCLUDED`,
          assistantText: `Middle assistant ${i}: ${"analysis and code walk-through ".repeat(110)}`
        })
      )
    }
    // Final interrupted partial turn
    events.push(
      ...makeTurnEvents(19, {
        userText: "RECENT_INTERRUPTED_ASK: Wire up the desktop git apply helper next.",
        assistantText: "PARTIAL_ASSISTANT_WORK: I already created src/sandbox/handoff.ts and am halfway through desktop bridge",
        interrupted: true,
        command: "git status --short",
        commandOutput: "M src/sandbox/handoff.ts"
      })
    )

    const res = buildPortableHandoff(events, {
      sessionId: "sess-portable-abc",
      tokenBudget: 2_500,
      fromProvider: "Claude",
      toProvider: "OpenAI / Codex",
      fromModel: "claude-opus-5-5",
      toModel: "gpt-6.1-sol"
    })

    expect(res.tokenBudget).toBe(2_500)
    expect(res.estimatedTokens).toBeLessThanOrEqual(2_500)
    expect(res.wasCompacted).toBe(true)
    expect(res.omittedTurnsCount).toBeGreaterThan(0)
    expect(res.includedTurnIds).toContain("turn-1")
    expect(res.includedTurnIds).toContain("turn-19")

    // Original user request preserved
    expect(res.markdown).toContain("ORIGINAL_REQUEST_MARKER")
    // Recent partial interrupted turn preserved & marked interrupted
    expect(res.markdown).toContain("RECENT_INTERRUPTED_ASK")
    expect(res.markdown).toContain("PARTIAL_ASSISTANT_WORK")
    expect(res.markdown.toLowerCase()).toContain("interrupted")
    // Changed files & key command outcomes preserved
    expect(res.changedFiles).toContain("src/shared/context-handoff.ts")
    expect(res.markdown).toContain("src/shared/context-handoff.ts")
    expect(res.keyOutcomes.some((o) => o.includes("pnpm test"))).toBe(true)
    // Reasoning traces strictly excluded
    expect(res.markdown).not.toContain("SECRET_INTERNAL_CHAIN_OF_THOUGHT_DO_NOT_LEAK")
    expect(res.markdown).not.toContain("MIDDLE_REASONING_")
    // Explicit oa-chats retrieval pointer included
    expect(res.retrievalHint).toContain("oa-chats read sess-portable-abc")
    expect(res.markdown).toContain("oa-chats read sess-portable-abc")
    expect(res.recallPairs.length).toBeGreaterThan(0)
  })

  it("NEVER truncates the user's new prompt even when the new prompt fills almost the entire model window", () => {
    const events: Array<HandoffSourceEvent> = []
    for (let i = 1; i <= 6; i += 1) {
      events.push(
        ...makeTurnEvents(i, {
          userText: `Earlier turn ${i}: ${"prior conversation history ".repeat(40)}`,
          assistantText: `Earlier reply ${i}: ${"detailed prior output ".repeat(50)}`
        })
      )
    }

    const hugeNewPrompt = `NEW_PROMPT_START ${"x".repeat(9_500)} NEW_PROMPT_END`
    const handoff = buildPortableHandoff(events, {
      sessionId: "sess-protect-prompt",
      tokenBudget: 16_000,
      modelContextWindow: 16_000,
      newPromptText: hugeNewPrompt
    })

    expect(handoff.newPromptProtected).toBe(true)
    expect(handoff.budgetLoweredForNewPrompt).toBe(true)
    // With 16k window, 8k work reserve, and >9.5k pessimistic new-prompt bytes, history budget collapses to 0
    expect(handoff.tokenBudget).toBe(0)
    expect(handoff.markdown).toBe("")
    expect(handoff.omittedTurnsCount).toBe(6)

    const composed = composePromptWithHandoff(handoff, hugeNewPrompt)
    expect(composed).toContain("NEW_PROMPT_START")
    expect(composed).toContain("NEW_PROMPT_END")
    expect(composed).toBe(hugeNewPrompt)
    expect(estimateTextTokens(composed)).toBe(estimateTextTokens(hugeNewPrompt))
  })

  it("builds portable handoffs directly from ChatMessage snapshots and round-trips canonical handoff cloud events", () => {
    const res = buildPortableHandoffFromMessages(
      [
        {
          id: "m1",
          role: "user",
          turn: 1,
          text: "Refactor session auth middleware"
        },
        {
          id: "m2",
          role: "assistant",
          turn: 1,
          text: "Updated middleware and verified tests.",
          tools: [
            {
              kind: "command",
              command: "pnpm test src/tests/Auth.test.ts",
              path: "",
              found: false,
              exit: 0,
              timedOut: false,
              output: "All auth tests passed"
            }
          ]
        }
      ],
      {
        sessionId: "sess-msg-fallback",
        gitState: {
          branchName: "oa/auth-refactor",
          headSha: "abcdef1234567890",
          dirtyFiles: ["src/server/Auth.ts"],
          fromTarget: "cloud",
          toTarget: "desktop",
          desktopHostLabel: "Mac Studio",
          patchApplied: true
        }
      }
    )

    expect(res.markdown).toContain("Refactor session auth middleware")
    expect(res.markdown).toContain("oa/auth-refactor")
    expect(res.markdown).toContain("Mac Studio")
    expect(res.markdown).toContain("src/server/Auth.ts")

    const record: ContextHandoffRecord = {
      kind: "target_handoff",
      fromTarget: "cloud",
      toTarget: "desktop",
      toDesktopHostId: "host_mac_1",
      desktopHostLabel: "Mac Studio",
      branchName: "oa/auth-refactor",
      headSha: "abcdef1234567890",
      dirtyPatchApplied: true,
      patchBytes: 512,
      patchStorageId: "up_patch_1",
      untrackedFilesCount: 1,
      estimatedTokens: res.estimatedTokens,
      tokenBudget: res.tokenBudget,
      omittedTurnsCount: res.omittedTurnsCount,
      includedTurnIds: res.includedTurnIds,
      wasCompacted: res.wasCompacted,
      retrievalHint: res.retrievalHint,
      createdAtMs: 1_750_000_050_000
    }
    const encoded = encodeHandoffCloudEvent(record)
    const decoded = decodeHandoffCloudEvent(encoded)
    expect(decoded).toEqual(record)

    const cloudEv: CloudChatEvent = {
      schema: "oa.cloud.event/v1",
      eventId: 3,
      conversation: "sess-msg-fallback",
      turn: "turn-1",
      sequence: 3,
      kind: encoded.kind,
      text: encoded.text,
      toolId: "",
      toolName: encoded.toolName,
      toolArgs: encoded.toolArgs,
      diff: "",
      failed: false,
      approvalStatus: "",
      compute: "local",
      model: "claude-opus-5-5",
      costMsat: 0,
      sourceDevice: "control_plane",
      workspace: "",
      usage: null,
      stopReason: encoded.stopReason,
      createdAtMs: encoded.createdAtMs
    }
    const snap = foldCloudEventsToSnapshot("sess-msg-fallback", null, [cloudEv])
    expect(snap.executionTarget).toBe("desktop")
    expect(snap.desktopHostId).toBe("host_mac_1")
    expect(snap.branchName).toBe("oa/auth-refactor")
    expect(snap.lastHandoff?.kind).toBe("target_handoff")
    expect(snap.lastHandoff?.dirtyPatchApplied).toBe(true)
  })
})
