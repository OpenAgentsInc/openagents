// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14980)
/**
 * Universal Foreign-Agent -> Canonical ATIF-v2.0 Converter Tests & `@anomaly/tear/pbt` Suite (#14980).
 *
 * Verifies lossless conversion + format detection + multi-conversation archive splitting for:
 *   ChatGPT, Claude.ai / Claude Desktop, Hermes, Grok Build, Gemini CLI, Cursor, and Cline/Roo.
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  convertAnyConversationToAtifJsonl,
  convertConversationImport,
  detectConversationImportFormat,
  splitMultiConversationExport
} from "../src/atif-conversation-import.ts"
import { parseAndValidateAtif } from "../src/atif-traces.ts"
import { extractAtifValuationFeatures } from "../src/trace-broker.ts"

const FIXED_NOW = 1_797_850_000_000

describe("Universal Foreign-Agent -> ATIF-v2.0 Converters (#14980)", () => {
  it("converts ChatGPT DAG conversations.json (single + multi-conversation archive) with tool calls & thoughts", () => {
    const chatgptExport = [
      {
        conversation_id: "conv-chatgpt-01",
        title: "Debug Rust borrow checker",
        create_time: 1_797_800_000,
        update_time: 1_797_800_060,
        default_model_slug: "gpt-5-codex",
        current_node: "n5",
        mapping: {
          root: { id: "root", parent: null, children: ["n1"], message: null },
          n1: {
            id: "n1",
            parent: "root",
            children: ["n2"],
            message: {
              author: { role: "user" },
              create_time: 1_797_800_001,
              content: { content_type: "text", parts: ["Fix the borrow error in main.rs"] }
            }
          },
          n2: {
            id: "n2",
            parent: "n1",
            children: ["n3"],
            message: {
              author: { role: "assistant" },
              recipient: "python",
              create_time: 1_797_800_005,
              content: {
                content_type: "code",
                thoughts: [{ content: "Inspect lifetime bounds" }],
                text: "print('checking borrow graph')"
              }
            }
          },
          n3: {
            id: "n3",
            parent: "n2",
            children: ["n4"],
            message: {
              author: { role: "tool", name: "python" },
              create_time: 1_797_800_008,
              content: { content_type: "execution_output", text: "checking borrow graph\nOK" }
            }
          },
          n4: {
            id: "n4",
            parent: "n3",
            children: ["n5"],
            message: {
              author: { role: "assistant" },
              recipient: "browser",
              create_time: 1_797_800_012,
              content: { content_type: "text", parts: ['{"query":"rust NLL"}'] }
            }
          },
          n5: {
            id: "n5",
            parent: "n4",
            children: [],
            message: {
              author: { role: "assistant" },
              recipient: "all",
              create_time: 1_797_800_020,
              content: { content_type: "text", parts: ["Split the mutable borrow into an inner block."] }
            }
          }
        }
      },
      {
        conversation_id: "conv-chatgpt-02",
        title: "Second thread",
        current_node: "m2",
        mapping: {
          m1: {
            id: "m1",
            parent: null,
            children: ["m2"],
            message: { author: { role: "user" }, content: { content_type: "text", parts: ["Hello"] } }
          },
          m2: {
            id: "m2",
            parent: "m1",
            children: [],
            message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["Hi there!"] } }
          }
        }
      }
    ]

    const raw = JSON.stringify(chatgptExport)
    expect(detectConversationImportFormat(raw)).toBe("chatgpt_json")

    const split = splitMultiConversationExport(raw)
    expect(split).toHaveLength(2)
    expect(split[0]!.id).toBe("conv-chatgpt-01")
    expect(split[1]!.id).toBe("conv-chatgpt-02")

    const res = convertAnyConversationToAtifJsonl(split[0]!.rawText, FIXED_NOW)
    expect(res).not.toBeNull()
    expect(res!.detectedFormat).toBe("chatgpt_json")
    const val = parseAndValidateAtif(res!.canonicalAtifJsonl, { skipSecretScan: true })
    expect(val.ok).toBe(true)
    const feat = extractAtifValuationFeatures(res!.canonicalAtifJsonl)
    expect(feat.features.stepCount).toBe(4)
    expect(feat.features.toolCallCount).toBe(2)

    const plan = convertConversationImport(split[0]!.rawText, { nowMs: FIXED_NOW })
    expect(plan.ok).toBe(true)
  })

  it("converts Claude.ai conversations.json and Claude Desktop local-agent-mode-sessions JSON", () => {
    const claudeExport = [
      {
        uuid: "claude-uuid-1",
        name: "Refactor Effect Layer",
        created_at: "2026-12-20T10:00:00Z",
        updated_at: "2026-12-20T10:05:00Z",
        chat_messages: [
          { sender: "human", text: "Check tests/layer.test.ts", created_at: "2026-12-20T10:00:01Z" },
          {
            sender: "assistant",
            content: [
              { type: "thinking", thinking: "Read the test first" },
              { type: "tool_use", id: "tu_1", name: "read", input: { path: "tests/layer.test.ts" } }
            ]
          },
          {
            sender: "human",
            content: [{ type: "tool_result", tool_use_id: "tu_1", content: "describe('layer', ...)" }]
          },
          {
            sender: "assistant",
            content: [
              { type: "tool_use", id: "tu_2", name: "bash", input: { command: "pnpm test" } }
            ]
          },
          {
            sender: "human",
            content: [{ type: "tool_result", tool_use_id: "tu_2", content: "2 tests passed" }]
          },
          { sender: "assistant", text: "All tests pass now." }
        ]
      }
    ]
    const raw = JSON.stringify(claudeExport)
    expect(detectConversationImportFormat(raw)).toBe("claude_export_json")
    const split = splitMultiConversationExport(raw)
    expect(split).toHaveLength(1)

    const res = convertAnyConversationToAtifJsonl(split[0]!.rawText, FIXED_NOW)
    expect(res).not.toBeNull()
    expect(res!.source).toBe("claude")
    const feat = extractAtifValuationFeatures(res!.canonicalAtifJsonl)
    expect(feat.features.stepCount).toBe(4)
    expect(feat.features.toolCallCount).toBe(2)
  })

  it("converts Hermes Agent JSONL with OpenAI tool_calls and role:tool results", () => {
    const hermesJsonl = [
      JSON.stringify({ session_id: "hermes-42", role: "user", content: "Run cargo test and fix warnings" }),
      JSON.stringify({
        role: "assistant",
        model: "hermes-4",
        reasoning_content: "Let's execute cargo test",
        content: "",
        tool_calls: [{ id: "tc_1", function: { name: "bash", arguments: '{"command":"cargo test"}' } }]
      }),
      JSON.stringify({ role: "tool", tool_call_id: "tc_1", content: "warning: unused var x\ntest result: ok" }),
      JSON.stringify({
        role: "assistant",
        content: "",
        tool_calls: [{ id: "tc_2", function: { name: "edit", arguments: '{"path":"src/lib.rs"}' } }]
      }),
      JSON.stringify({ role: "tool", tool_call_id: "tc_2", content: "updated src/lib.rs" }),
      JSON.stringify({ role: "assistant", content: "Cleaned up the unused variable warning." })
    ].join("\n")

    expect(detectConversationImportFormat(hermesJsonl)).toBe("hermes_jsonl")
    const res = convertAnyConversationToAtifJsonl(hermesJsonl, FIXED_NOW)
    expect(res).not.toBeNull()
    const feat = extractAtifValuationFeatures(res!.canonicalAtifJsonl)
    expect(feat.features.stepCount).toBe(4)
    expect(feat.features.toolCallCount).toBe(2)
  })

  it("converts Grok Build updates.jsonl stream", () => {
    const grokJsonl = [
      JSON.stringify({ session_id: "grok-99", update: { sessionUpdate: "user_message", text: "Audit auth.ts" } }),
      JSON.stringify({ update: { sessionUpdate: "agent_thought", text: "Inspecting auth.ts" } }),
      JSON.stringify({ update: { sessionUpdate: "tool_call", toolCallId: "g1", name: "read", rawInput: { path: "src/auth.ts" } } }),
      JSON.stringify({ update: { sessionUpdate: "tool_call_update", toolCallId: "g1", status: "completed", rawOutput: "export function verify() {}" } }),
      JSON.stringify({ update: { sessionUpdate: "tool_call", toolCallId: "g2", name: "bash", rawInput: { command: "pnpm test" } } }),
      JSON.stringify({ update: { sessionUpdate: "tool_call_update", toolCallId: "g2", status: "completed", rawOutput: "PASS" } }),
      JSON.stringify({ update: { sessionUpdate: "agent_message", text: "Auth check verified." } })
    ].join("\n")

    expect(detectConversationImportFormat(grokJsonl)).toBe("grok_jsonl")
    const res = convertAnyConversationToAtifJsonl(grokJsonl, FIXED_NOW)
    expect(res).not.toBeNull()
    const feat = extractAtifValuationFeatures(res!.canonicalAtifJsonl)
    expect(feat.features.toolCallCount).toBe(2)
  })

  it("converts Gemini CLI session-*.json, Cursor agent-transcripts, and Cline api_conversation_history.json", () => {
    const geminiCli = JSON.stringify({
      sessionId: "gem-1",
      startTime: "2026-12-20T12:00:00Z",
      messages: [
        { type: "user", content: "Check disk usage" },
        {
          type: "gemini",
          model: "gemini-3.8-flash",
          thoughts: [{ description: "Use df -h" }],
          content: "Checking now.",
          toolCalls: [
            { id: "c1", name: "run_shell_command", args: { command: "df -h" }, result: "180G free", status: "success" },
            { id: "c2", name: "read_file", args: { path: "README.md" }, result: "# OpenAgents", status: "success" }
          ]
        }
      ]
    })
    expect(detectConversationImportFormat(geminiCli)).toBe("gemini_cli_json")
    const gRes = convertAnyConversationToAtifJsonl(geminiCli, FIXED_NOW)
    expect(gRes).not.toBeNull()
    expect(extractAtifValuationFeatures(gRes!.canonicalAtifJsonl).features.toolCallCount).toBe(2)

    const cursorJsonl = [
      JSON.stringify({ bubbleId: "b1", role: "user", content: "Fix CSS" }),
      JSON.stringify({
        bubbleId: "b2",
        role: "assistant",
        content: [{ type: "tool_use", id: "cu1", name: "read", input: { path: "app.css" } }]
      }),
      JSON.stringify({
        bubbleId: "b3",
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "cu1", content: "body { background: #000 }" }]
      })
    ].join("\n")
    expect(detectConversationImportFormat(cursorJsonl)).toBe("cursor_jsonl")
    const cuRes = convertAnyConversationToAtifJsonl(cursorJsonl, FIXED_NOW)
    expect(cuRes).not.toBeNull()
    expect(extractAtifValuationFeatures(cuRes!.canonicalAtifJsonl).features.toolCallCount).toBe(1)

    const clineJson = JSON.stringify([
      { role: "user", content: [{ type: "text", text: "Add unit test" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "cl1", name: "write", input: { path: "a.test.ts" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "cl1", content: "written" }] },
      { role: "assistant", content: [{ type: "text", text: "Done." }] }
    ])
    expect(detectConversationImportFormat(clineJson)).toBe("cline_json")
    const clRes = convertAnyConversationToAtifJsonl(clineJson, FIXED_NOW)
    expect(clRes).not.toBeNull()
    expect(extractAtifValuationFeatures(clRes!.canonicalAtifJsonl).features.stepCount).toBe(3)
  })

  propTest(
    "never throws on arbitrary malformed strings and produces deterministic canonical ATIF-v2.0 for valid Hermes traces",
    property(
      gen.string({ minLength: 0, maxLength: 120 }),
      gen.string({ minLength: 1, maxLength: 60 }),
      gen.string({ minLength: 1, maxLength: 60 }),
      (garbage, userPrompt, assistantReply) => {
        // Must never throw on arbitrary garbage
        expect(() => convertAnyConversationToAtifJsonl(garbage, FIXED_NOW)).not.toThrow()

        const validHermes = [
          JSON.stringify({ role: "user", content: userPrompt }),
          JSON.stringify({
            role: "assistant",
            content: "",
            tool_calls: [{ id: "tc1", function: { name: "read", arguments: '{"path":"a.ts"}' } }]
          }),
          JSON.stringify({ role: "tool", tool_call_id: "tc1", content: "ok" }),
          JSON.stringify({ role: "assistant", content: assistantReply })
        ].join("\n")

        const a = convertAnyConversationToAtifJsonl(validHermes, FIXED_NOW)
        const b = convertAnyConversationToAtifJsonl(validHermes, FIXED_NOW)
        expect(a).not.toBeNull()
        expect(a!.canonicalAtifJsonl).toBe(b!.canonicalAtifJsonl)
        const val = parseAndValidateAtif(a!.canonicalAtifJsonl, { skipSecretScan: true })
        expect(val.ok).toBe(true)
      }
    )
  )

  it("derives deterministic content-based trajectoryId and fallback timestamps across rescans when input omits session_id and timestamps (#15032)", () => {
    const hermesNoTs = [
      JSON.stringify({ role: "user", content: "Inspect server.ts and run tests" }),
      JSON.stringify({
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", function: { name: "read", arguments: '{"path":"src/server.ts"}' } }]
      }),
      JSON.stringify({ role: "tool", tool_call_id: "c1", content: "export const start = () => {}" }),
      JSON.stringify({
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c2", function: { name: "bash", arguments: '{"command":"pnpm test"}' } }]
      }),
      JSON.stringify({ role: "tool", tool_call_id: "c2", content: "PASS 4/4" }),
      JSON.stringify({ role: "assistant", content: "All 4 tests passed." })
    ].join("\n")

    const first = convertAnyConversationToAtifJsonl(hermesNoTs)
    const second = convertAnyConversationToAtifJsonl(hermesNoTs)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first!.canonicalAtifJsonl).toBe(second!.canonicalAtifJsonl)

    const feat1 = extractAtifValuationFeatures(first!.canonicalAtifJsonl)
    const feat2 = extractAtifValuationFeatures(second!.canonicalAtifJsonl)
    expect(feat1.trajectoryId).toMatch(/^hermes_[0-9a-f]{20}$/)
    expect(feat1.trajectoryId).toBe(feat2.trajectoryId)
    expect(feat1.stepsDigest).toBe(feat2.stepsDigest)

    // Even when explicit different nowMs values are passed, trajectoryId remains content-based & deterministic
    const explicitA = convertAnyConversationToAtifJsonl(hermesNoTs, 1_700_000_000_000)
    const explicitB = convertAnyConversationToAtifJsonl(hermesNoTs, 1_800_000_000_000)
    expect(extractAtifValuationFeatures(explicitA!.canonicalAtifJsonl).trajectoryId).toBe(feat1.trajectoryId)
    expect(extractAtifValuationFeatures(explicitB!.canonicalAtifJsonl).trajectoryId).toBe(feat1.trajectoryId)

    // Cline & Cursor without session_id or timestamps also produce deterministic content-based IDs & digests
    const clineNoTs = JSON.stringify([
      { role: "user", content: [{ type: "text", text: "Fix parser" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "cl1", name: "read", input: { path: "p.ts" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "cl1", content: "ok" }] },
      { role: "assistant", content: [{ type: "text", text: "Fixed." }] }
    ])
    const clA = convertAnyConversationToAtifJsonl(clineNoTs)
    const clB = convertAnyConversationToAtifJsonl(clineNoTs)
    expect(clA!.canonicalAtifJsonl).toBe(clB!.canonicalAtifJsonl)
    expect(extractAtifValuationFeatures(clA!.canonicalAtifJsonl).trajectoryId).toMatch(/^cline_[0-9a-f]{20}$/)
  })
})
