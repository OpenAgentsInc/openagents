import { describe, expect, it } from "vitest"
import {
  convertConversationImport,
  detectConversationImportFormat,
  previewConversationImport
} from "../src/atif-conversation-import.ts"
import {
  buildRecallHistory,
  foldCloudEventsToSnapshot,
  type CloudChatEvent
} from "../src/cloud-wire.ts"

const SAMPLE_ATIF_JSONL = [
  JSON.stringify({
    schema_version: "ATIF-v1.8",
    session_id: "sess_atif_1",
    agent: { name: "claude-code", version: "1.0", model_name: "claude-sonnet-4-6" },
    extra: { source_harness: "claude", title: "Debug Convex Hydration", cwd: "/repo/openagents" }
  }),
  JSON.stringify({
    step_id: 1,
    timestamp: "2026-12-03T10:00:00Z",
    source: "user",
    message: "Why is the Convex snapshot missing tool outputs after reload?"
  }),
  JSON.stringify({
    step_id: 2,
    timestamp: "2026-12-03T10:00:05Z",
    source: "agent",
    model_name: "claude-sonnet-4-6",
    reasoning_content: "Let me inspect SessionEventStore and cloud-wire folding.",
    message: "I found the root cause in foldCloudEventsToSnapshot — tool_result events were missing toolId.",
    tool_calls: [
      {
        tool_call_id: "tc_1",
        function_name: "read",
        arguments: { path: "packages/shared/src/cloud-wire.ts" }
      }
    ],
    observation: {
      results: [
        {
          source_call_id: "tc_1",
          content: "export const foldCloudEventsToSnapshot = ..."
        }
      ]
    },
    metrics: {
      prompt_tokens: 1200,
      completion_tokens: 240,
      cached_tokens: 600,
      cost_usd: 0.012
    }
  }),
  JSON.stringify({
    step_id: 3,
    timestamp: "2026-12-03T10:01:00Z",
    source: "user",
    message: "Great, can you also add a regression test?"
  }),
  JSON.stringify({
    step_id: 4,
    timestamp: "2026-12-03T10:01:08Z",
    source: "agent",
    model_name: "claude-sonnet-4-6",
    message: "Added the regression test and verified all assertions pass."
  })
].join("\n")

describe("ATIF & Multi-Harness Conversation Importer (#14334)", () => {
  it("converts ATIF-v1.8 JSONL with full unclipped messages, thinking, tools, and recall history", () => {
    const longBody = "A".repeat(1200)
    const longAtif = SAMPLE_ATIF_JSONL.replace(
      "Added the regression test and verified all assertions pass.",
      `Added regression test: ${longBody}`
    )
    expect(detectConversationImportFormat(longAtif)).toBe("atif_jsonl")

    const res = convertConversationImport(longAtif)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.plan.detectedFormat).toBe("atif_jsonl")
    expect(res.plan.source).toBe("claude")
    expect(res.plan.title).toBe("Debug Convex Hydration")
    expect(res.plan.model).toBe("claude-sonnet-4-6")
    expect(res.plan.workspace).toBe("/repo/openagents")
    expect(res.plan.importedTurns).toBe(2)
    expect(res.plan.importedMessages).toBe(4)

    const cloudEvents: Array<CloudChatEvent> = res.plan.events.map((ev, idx) => ({
      eventId: idx + 1,
      conversation: "conv_imported_1",
      turn: ev.turn,
      sequence: ev.sequence,
      kind: ev.kind,
      text: ev.text,
      toolId: ev.toolId,
      toolName: ev.toolName,
      toolArgs: ev.toolArgs,
      diff: ev.diff,
      failed: ev.failed,
      approvalStatus: ev.approvalStatus,
      compute: ev.compute,
      model: ev.model,
      costMsat: ev.costMsat,
      sourceDevice: ev.sourceDevice,
      workspace: ev.workspace,
      usage: ev.usage,
      stopReason: ev.stopReason,
      createdAtMs: ev.createdAtMs
    }))

    const snap = foldCloudEventsToSnapshot("conv_imported_1", null, cloudEvents)
    expect(snap.status).toBe("ready")
    expect(snap.messages.length).toBe(4)
    expect(snap.messages[0]!.role).toBe("user")
    expect(snap.messages[0]!.text).toContain("Convex snapshot")
    expect(snap.messages[1]!.role).toBe("assistant")
    expect(snap.messages[1]!.streaming).toBe(false)
    expect(snap.messages[1]!.thinking).toContain("SessionEventStore")
    expect(snap.messages[1]!.tools.length).toBe(1)
    expect(snap.messages[1]!.tools[0]!.path).toBe("packages/shared/src/cloud-wire.ts")
    // Full unclipped text > 500 chars is preserved (not clipped by AtifTraceStepSummary!)
    expect(snap.messages[3]!.text).toContain(longBody)

    const recall = buildRecallHistory(snap.messages)
    expect(recall.length).toBe(2)
    expect(recall[0]!.task).toContain("Convex snapshot")
    expect(recall[0]!.reply).toContain("foldCloudEventsToSnapshot")
    expect(recall[1]!.task).toContain("regression test")
    expect(recall[1]!.reply).toContain(longBody)
  })

  it("auto-detects and converts Claude Code, Codex, Antigravity, and generic messages JSON", () => {
    const claudeJsonl = [
      JSON.stringify({
        type: "user",
        sessionId: "cc_1",
        cwd: "/work/app",
        timestamp: "2026-12-03T11:00:00Z",
        message: { role: "user", content: "Run tests please" }
      }),
      JSON.stringify({
        type: "assistant",
        sessionId: "cc_1",
        timestamp: "2026-12-03T11:00:02Z",
        message: {
          role: "assistant",
          model: "claude-opus-4-6",
          content: [
            { type: "thinking", thinking: "Running vitest." },
            { type: "tool_use", id: "tu_1", name: "bash", input: { command: "pnpm test" } }
          ]
        }
      }),
      JSON.stringify({
        type: "user",
        sessionId: "cc_1",
        timestamp: "2026-12-03T11:00:04Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_1", content: "15 passed" }]
        }
      }),
      JSON.stringify({
        type: "assistant",
        sessionId: "cc_1",
        timestamp: "2026-12-03T11:00:05Z",
        message: { role: "assistant", model: "claude-opus-4-6", content: "All 15 tests passed." }
      })
    ].join("\n")

    const ccRes = convertConversationImport(claudeJsonl)
    expect(ccRes.ok).toBe(true)
    if (ccRes.ok) {
      expect(ccRes.plan.detectedFormat).toBe("claude_jsonl")
      expect(ccRes.plan.source).toBe("claude")
      expect(ccRes.plan.importedTurns).toBe(1)
    }

    const codexJsonl = [
      JSON.stringify({ type: "session_meta", payload: { id: "cx_1", cwd: "/work/cx", model: "gpt-5.3-codex" } }),
      JSON.stringify({
        type: "response_item",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix lint" }] }
      }),
      JSON.stringify({
        type: "response_item",
        payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Lint fixed." }] }
      })
    ].join("\n")

    const cxRes = convertConversationImport(codexJsonl)
    expect(cxRes.ok).toBe(true)
    if (cxRes.ok) {
      expect(cxRes.plan.detectedFormat).toBe("codex_jsonl")
      expect(cxRes.plan.source).toBe("codex")
      expect(cxRes.plan.importedTurns).toBe(1)
    }

    const agJsonl = [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-03T22:26:28Z",
        content: "<USER_REQUEST>\nAudit our importer\n</USER_REQUEST>"
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-03T22:26:30Z",
        model: "gemini-4-neon-medium",
        input_tokens: 500,
        output_tokens: 80,
        thinking: "Checking files",
        tool_calls: [{ name: "read_file", args: { path: "README.md" } }],
        content: "Looks solid."
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        created_at: "2026-12-03T22:26:31Z",
        content: "# OpenAgents"
      })
    ].join("\n")

    const agRes = convertConversationImport(agJsonl)
    expect(agRes.ok).toBe(true)
    if (agRes.ok) {
      expect(agRes.plan.detectedFormat).toBe("antigravity_jsonl")
      expect(agRes.plan.source).toBe("antigravity")
      expect(agRes.plan.importedTurns).toBe(1)
    }

    const genericJson = JSON.stringify({
      title: "Quick Chat",
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there!" }
      ]
    })
    const genPreview = previewConversationImport(genericJson)
    expect(genPreview.ok).toBe(true)
    if (genPreview.ok) {
      expect(genPreview.detectedFormat).toBe("messages_json")
      expect(genPreview.title).toBe("Quick Chat")
      expect(genPreview.turnCount).toBe(1)
    }
  })

  it("strips Antigravity XML harness wrappers, local file:// links, UI-chrome tools, and double-encoded tool args", () => {
    const noisyAg = [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-09T07:23:19Z",
        content: [
          "<USER_REQUEST>",
          "Tell me what you know about this book.",
          "</USER_REQUEST>",
          "<ADDITIONAL_METADATA>",
          "The current local time is: 2026-12-09T01:23:19-06:00.",
          "The user has uploaded 1 image(s):",
          "- /Users/alice/.gemini/antigravity/brain/abc/.user_uploaded/media_1.jpg",
          "You can embed this image in an artifact if you need the USER to review it.",
          "</ADDITIONAL_METADATA>",
          "<USER_SETTINGS_CHANGE>",
          "The user changed setting `Model Selection` from None to Gemini 4 Neon (High).",
          "</USER_SETTINGS_CHANGE>",
          "",
          '[file "/Users/alice/.gemini/antigravity/brain/abc/.user_uploaded/IMG_5174.HEIC" (uploaded as "IMG_5174.HEIC") was omitted because its type "application/octet-stream" is unsupported by the model; read it from that path if needed]'
        ].join("\n")
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-09T07:23:25Z",
        model: "gemini-4-neon-high",
        thinking: "Checking sources",
        tool_calls: [
          { name: "update_focus", args: { focus: '"Checking book details"' } },
          { name: "update_steps", args: { steps: '[{"status":"in_progress","title":"Inspect"}]' } },
          { name: "run_command", args: { CommandLine: '"git status --short"', WaitMsBeforeAsync: 5000 } },
          { name: "read_file", args: { Path: '"/Users/alice/work/openagents/README.md"' } },
          { name: "search_web", args: { query: '"Designing an Internet David Clark"' } }
        ]
      }),
      JSON.stringify({ step_index: 2, source: "MODEL", type: "GENERIC", created_at: "2026-12-09T07:23:26Z", content: "OK" }),
      JSON.stringify({ step_index: 3, source: "MODEL", type: "GENERIC", created_at: "2026-12-09T07:23:26Z", content: "OK" }),
      JSON.stringify({ step_index: 4, source: "MODEL", type: "GENERIC", created_at: "2026-12-09T07:23:27Z", content: "M README.md" }),
      JSON.stringify({ step_index: 5, source: "MODEL", type: "GENERIC", created_at: "2026-12-09T07:23:27Z", content: "# OpenAgents" }),
      JSON.stringify({ step_index: 6, source: "MODEL", type: "GENERIC", created_at: "2026-12-09T07:23:28Z", content: "MIT Press 2018" }),
      JSON.stringify({
        step_index: 7,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-09T07:23:30Z",
        model: "gemini-4-neon-high",
        content:
          "See [lightning-onion.coax](file:///Users/alice/work/openagents/protocols/bitcoin/examples/lightning-onion.coax) and [MIT Press](https://mitpress.mit.edu/)."
      })
    ].join("\n")

    const res = convertConversationImport(noisyAg)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.plan.title).toBe("Tell me what you know about this book.")
    const userEvents = res.plan.events.filter((e) => e.kind === "user_message")
    expect(userEvents).toHaveLength(1)
    expect(userEvents[0]!.text).toBe("Tell me what you know about this book.")
    expect(userEvents[0]!.text).not.toContain("USER_REQUEST")
    expect(userEvents[0]!.text).not.toContain("ADDITIONAL_METADATA")
    expect(userEvents[0]!.text).not.toContain("USER_SETTINGS_CHANGE")
    expect(userEvents[0]!.text).not.toContain("IMG_5174.HEIC")

    const toolCalls = res.plan.events.filter((e) => e.kind === "tool_call")
    expect(toolCalls.map((t) => t.toolName)).toEqual(["run_command", "read_file", "search_web"])
    expect(toolCalls.map((t) => t.toolArgs)).toEqual([
      "git status --short",
      "Read /Users/alice/work/openagents/README.md",
      "WebSearch Designing an Internet David Clark"
    ])

    const toolResults = res.plan.events.filter((e) => e.kind === "tool_result")
    expect(toolResults.map((t) => t.text)).toEqual(["M README.md", "# OpenAgents", "MIT Press 2018"])

    const assistantText = res.plan.events
      .filter((e) => e.kind === "text_delta")
      .map((e) => e.text)
      .join("")
    expect(assistantText).toContain("`lightning-onion.coax`")
    expect(assistantText).toContain("[MIT Press](https://mitpress.mit.edu/)")
    expect(assistantText).not.toContain("file:///Users/alice")
  })

  it("redacts secrets by default and fails closed with 422 when redact=false", () => {
    const leakyAtif = SAMPLE_ATIF_JSONL.replace(
      "Why is the Convex snapshot missing tool outputs after reload?",
      "My key is sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd please help"
    )

    const blocked = convertConversationImport(leakyAtif, { redact: false })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.status).toBe(422)
      expect(blocked.code).toBe("secret_detected")
    }

    const redacted = convertConversationImport(leakyAtif, { redact: true })
    expect(redacted.ok).toBe(true)
    if (redacted.ok) {
      expect(redacted.plan.redacted).toBe(true)
      expect(redacted.plan.canonicalAtifJsonl).not.toContain("sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    }
  })
})
