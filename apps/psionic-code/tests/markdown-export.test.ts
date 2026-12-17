import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { exportSession } from "../src/chat/atif.ts"
import type { ChatMessage } from "../src/chat/provider.ts"
import {
  exportConversationMarkdown,
  formatConversationMarkdown,
  formatMarkdownToolArguments,
  resolveMarkdownExportsDir,
  type MarkdownSubagentSummary
} from "../src/chat/transcript.ts"
import { defaultExportFilePath, formatExportContent } from "../src/tui/modals/exportModal.ts"

describe("Issue #14786 — Markdown session export formatting, diagnostics, and default path", () => {
  it("formats long JSON tool-call arguments cleanly without mid-string JSON slicing or stray closing parens", () => {
    const longPrompt = [
      "Explore the repo root and docs directory thoroughly.",
      "",
      "Task: Examine README.md, AGENTS.md, INVARIANTS.md, and docs/REPO-MAP.md.",
      "Summarize the workspace layout, runtime architecture, and verification gates in complete detail without omitting any top-level packages."
    ].join("\n")

    const rawArgs = JSON.stringify({
      description: "Summarize repo root and docs",
      subagent_type: "explore",
      prompt: longPrompt,
      extra_flag: true,
      nested: { a: 1, b: 2, c: 3, d: 4 }
    })

    const formatted = formatMarkdownToolArguments(rawArgs)
    expect(formatted).toContain('description="Summarize repo root and docs"')
    expect(formatted).toContain('subagent_type="explore"')
    expect(formatted).not.toContain('{"description"')
    expect(formatted).not.toContain("\n")
    // Balanced double quotes (ignoring escaped quotes)
    const unescapedQuotes = formatted.replace(/\\"/g, "").match(/"/g) ?? []
    expect(unescapedQuotes.length % 2).toBe(0)

    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Summarize this repo." },
      {
        role: "assistant",
        content: "Delegating exploration.",
        toolCalls: [
          {
            id: "call-agent-1",
            name: "agent",
            arguments: rawArgs
          },
          {
            id: "call-bash-1",
            name: "bash",
            arguments: JSON.stringify({ command: "echo `git rev-parse HEAD` && ls -la" })
          },
          {
            id: "call-malformed-1",
            name: "custom",
            arguments: '{"broken": "unterminated string without closing brace'
          },
          {
            id: "call-empty-1",
            name: "env_info",
            arguments: "{}"
          }
        ]
      }
    ]

    const md = formatConversationMarkdown({
      sessionId: "2026-12-16_20-47-05-803c15fb",
      cwd: "/tmp/repo",
      model: "local/pq4a",
      provider: "psionic-local",
      history,
      exportedAt: "2026-12-16T20:50:00.000Z"
    })

    // Must never contain raw sliced JSON followed by a stray ')'
    expect(md).not.toContain('agent({"description"')
    expect(md).not.toMatch(/`agent\(\{[^`]*\)\s*`/)
    expect(md).toContain('agent(description="Summarize repo root and docs"')
    expect(md).toContain("…")
    // Backticks inside bash arguments use safe multi-backtick CommonMark code spans
    expect(md).toContain('``bash(command="echo `git rev-parse HEAD` && ls -la")``')
    // Malformed JSON is cleanly quoted under raw="..." with balanced quotes
    expect(md).toContain('custom(raw="{\\"broken\\": \\"unterminated string without closing brace")')
    expect(md).toContain("`env_info()`")
  })

  it("includes tool statuses, durations, bounded previews, reasoning, token totals, and subagent metadata", () => {
    const hugeFileDump = Array.from({ length: 200 }, (_, i) => `line ${i + 1}: const value = ${i};`).join("\n")
    const subagentXml = [
      '<subagent_result id="agent-exp-1" type="explore" description="Summarize apps directory" model="local/pq4a" reasoning_effort="medium" permission_mode="default" tools="7" tokens="2450" duration_ms="4520">',
      "Found 6 apps under apps/ (desktop, web, ios, android, cli, psionic-code).",
      '<worktree_cleanup removed="true" reason="no_changes"/>',
      "</subagent_result>"
    ].join("\n")

    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Inspect auth and summarize apps." },
      {
        role: "assistant",
        reasoningContent: "First read auth.ts, run tests, and delegate apps/ exploration to a subagent.",
        content: "Running tools and delegating exploration.",
        toolCalls: [
          { id: "tc-read", name: "read", arguments: JSON.stringify({ path: "src/auth.ts" }) },
          { id: "tc-bash", name: "bash", arguments: JSON.stringify({ command: "pnpm test" }) },
          {
            id: "tc-agent",
            name: "agent",
            arguments: JSON.stringify({
              description: "Summarize apps directory",
              subagent_type: "explore",
              prompt: "List all directories under apps/ and summarize each one."
            })
          }
        ]
      },
      { role: "tool", toolCallId: "tc-read", toolName: "read", content: hugeFileDump },
      {
        role: "tool",
        toolCallId: "tc-bash",
        toolName: "bash",
        content: "Error: Command exited with code 1 (2 failing tests)"
      },
      { role: "tool", toolCallId: "tc-agent", toolName: "agent", content: subagentXml },
      { role: "assistant", content: "Done — auth.ts uses refreshToken(), tests failed, and apps/ has 6 entries." }
    ]

    const subagents: ReadonlyArray<MarkdownSubagentSummary> = [
      {
        id: "agent-exp-1",
        subagentType: "explore",
        description: "Summarize apps directory",
        status: "completed",
        model: "local/pq4a",
        toolCount: 7,
        tokenCount: 2450,
        startTime: 1_000,
        endTime: 5_520,
        sidechainTranscriptPath: "/tmp/home/.openagents/psionic-code/sessions/s1/subagents/agent-exp-1.jsonl"
      }
    ]

    const md = formatConversationMarkdown({
      sessionId: "sess-diag-1",
      cwd: "/repo",
      model: "local/pq4a",
      provider: "psionic-local",
      history,
      startedAt: "2026-12-16T20:47:05.000Z",
      exportedAt: "2026-12-16T20:51:00.000Z",
      state: "ended",
      totalInputTokens: 3200,
      totalOutputTokens: 840,
      totalCachedTokens: 1500,
      toolCallMetadata: [
        { id: "tc-read", ok: true, durationMs: 14 },
        { id: "tc-bash", ok: false, durationMs: 1320 }
      ],
      subagents
    })

    // Header diagnostics
    expect(md).toContain("- **Started:** 2026-12-16T20:47:05.000Z")
    expect(md).toContain("- **State:** ended")
    expect(md).toContain("- **Tokens:** 3,200 in / 840 out (4,040 total; 1,500 cached)")
    expect(md).toContain("- **Subagents:** 1 (1 completed)")

    // Reasoning block
    expect(md).toContain("<summary>Reasoning (")
    expect(md).toContain("First read auth.ts, run tests, and delegate apps/ exploration to a subagent.")

    // Tool call statuses, durations, and bounded previews (huge file dump NOT dumped verbatim)
    expect(md).toContain('`read(path="src/auth.ts")` — **ok** · 14ms · `line 1: const value = 0;')
    expect(md).not.toContain("line 199: const value = 198;")
    expect(md).toContain('`bash(command="pnpm test")` — **error** · 1.3s · `Error: Command exited with code 1 (2 failing tests)`')

    // Subagent metadata inline + summary section
    expect(md).toContain("subagent `agent-exp-1` (explore, model=`local/pq4a`, 7 tools, 2,450 tok, sidechain: `/tmp/home/.openagents/psionic-code/sessions/s1/subagents/agent-exp-1.jsonl`)")
    expect(md).toContain("4.5s")
    expect(md).toContain("Found 6 apps under apps/")
    expect(md).not.toContain("<worktree_cleanup")
    expect(md).toContain("## Subagents")
    expect(md).toContain("`agent-exp-1` (explore, completed) — Summarize apps directory")
  })

  it("extracts subagent metadata directly from <subagent_result> tags even when options.subagents is omitted", () => {
    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Check packages." },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tc-sub-1",
            name: "agent",
            arguments: JSON.stringify({ description: "Inspect packages", subagent_type: "plan", prompt: "Inspect all packages." })
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "tc-sub-1",
        toolName: "agent",
        content:
          '<subagent_result id="sub-99" type="plan" description="Inspect packages" model="local/qwen4" tools="3" tokens="980" duration_ms="850">\nSix shared packages exist.\n</subagent_result>'
      }
    ]

    const md = formatConversationMarkdown({
      sessionId: "sess-xml-only",
      cwd: "/repo",
      model: "local/qwen4",
      provider: "psionic-local",
      history
    })

    expect(md).toContain("- **Subagents:** 1 (1 completed)")
    expect(md).toContain("**ok** · 850ms · subagent `sub-99` (plan, model=`local/qwen4`, 3 tools, 980 tok) · `Six shared packages exist.`")
    expect(md).toContain("## Subagents")
    expect(md).toContain("`sub-99` (plan, completed) — Inspect packages")
  })

  it("defaults export path to ~/.openagents/psionic-code/exports/ outside workspace root while honoring explicit outputPath", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-md-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-md-cwd-"))

    try {
      const history: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there!" }
      ]

      // 1. Default export writes into <homeDir>/.openagents/psionic-code/exports/ — NEVER cwd!
      const defaultRes = exportConversationMarkdown({
        sessionId: "2026-12-16_20-47-05-803c15fb",
        cwd: tmpCwd,
        homeDir: tmpHome,
        model: "local/pq4a",
        provider: "psionic-local",
        history
      })
      const expectedDefault = path.join(
        resolveMarkdownExportsDir(tmpHome),
        "psionic-session-2026-12-16_20-47-05-803c15fb.md"
      )
      expect(defaultRes.filePath).toBe(expectedDefault)
      expect(fs.existsSync(expectedDefault)).toBe(true)
      expect(fs.readdirSync(tmpCwd)).toEqual([])

      // 2. Explicit relative outputPath resolves against cwd
      const relRes = exportConversationMarkdown({
        sessionId: "sess-rel",
        cwd: tmpCwd,
        homeDir: tmpHome,
        model: "local/pq4a",
        provider: "psionic-local",
        history,
        outputPath: "reports/custom.md"
      })
      expect(relRes.filePath).toBe(path.join(tmpCwd, "reports", "custom.md"))
      expect(fs.existsSync(relRes.filePath)).toBe(true)

      // 3. Explicit ~/ outputPath expands against homeDir
      const tildeRes = exportConversationMarkdown({
        sessionId: "sess-tilde",
        cwd: tmpCwd,
        homeDir: tmpHome,
        model: "local/pq4a",
        provider: "psionic-local",
        history,
        outputPath: "~/notes/exported.md"
      })
      expect(tildeRes.filePath).toBe(path.join(tmpHome, "notes", "exported.md"))
      expect(fs.existsSync(tildeRes.filePath)).toBe(true)

      // 4. ExportModal defaultExportFilePath also defaults outside workspace root
      const modalDefaultPath = defaultExportFilePath(tmpCwd, "sess-modal-1", "markdown", tmpHome)
      expect(modalDefaultPath).toBe(
        path.join(resolveMarkdownExportsDir(tmpHome), "psionic-session-sess-modal-1.md")
      )
      expect(modalDefaultPath.startsWith(tmpCwd)).toBe(false)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("wires secret redaction and diagnostic metadata through exportSession(--md) and formatExportContent", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-md-sess-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-md-sess-cwd-"))

    try {
      const history: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "Check token sk-ant-api03-verysecretvalue1234567890abcdef" },
        {
          role: "assistant",
          content: "Inspected.",
          toolCalls: [
            {
              id: "tc-1",
              name: "agent",
              arguments: JSON.stringify({
                description: "Audit config",
                prompt: "Check key sk-ant-api03-verysecretvalue1234567890abcdef and summarize ".repeat(10)
              })
            }
          ]
        },
        {
          role: "tool",
          toolCallId: "tc-1",
          toolName: "agent",
          content:
            '<subagent_result id="sub-red" type="explore" description="Audit config" model="local/pq4a" tools="2" tokens="410" duration_ms="620">\nConfig checked cleanly.\n</subagent_result>'
        }
      ]

      const exported = exportSession({
        sessionId: "sess-atif-md",
        cwd: tmpCwd,
        homeDir: tmpHome,
        model: "local/pq4a",
        provider: "psionic-local",
        history,
        totalInputTokens: 900,
        totalOutputTokens: 210,
        state: "ended",
        format: "markdown"
      })

      expect(exported.format).toBe("markdown")
      expect(exported.filePath.startsWith(tmpCwd)).toBe(false)
      const content = fs.readFileSync(exported.filePath, "utf8")
      expect(content).not.toContain("verysecretvalue1234567890abcdef")
      expect(content).not.toContain('agent({"description"')
      expect(content).toContain("- **Tokens:** 900 in / 210 out (1,110 total)")
      expect(content).toContain("subagent `sub-red` (explore, model=`local/pq4a`, 2 tools, 410 tok)")

      const modalMd = formatExportContent({
        sessionId: "sess-modal-md",
        cwd: tmpCwd,
        model: "local/pq4a",
        provider: "psionic-local",
        history,
        format: "markdown",
        redactSecrets: true,
        includeToolCalls: true,
        totalInputTokens: 900,
        totalOutputTokens: 210
      })
      expect(modalMd).not.toContain("verysecretvalue1234567890abcdef")
      expect(modalMd).not.toContain('agent({"description"')
      expect(modalMd).toContain("subagent `sub-red`")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })
})
