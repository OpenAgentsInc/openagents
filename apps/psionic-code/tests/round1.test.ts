import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import {
  ChatSession,
  PromptHistoryController,
  buildInlineDiffFromToolArgs,
  classifyDiffLine,
  compactConversationHistory,
  createSessionTranscript,
  estimateHistoryTokens,
  exportConversationMarkdown,
  listSavedSessions,
  loadPromptHistory,
  loadSavedSession,
  openExistingSessionTranscript,
  resolveMarkdownExportsDir,
  type ChatEndpoint
} from "../src/index.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "mock",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "local/pq4a"
}

describe("Round 1 parity — sessions, resume, history, compaction, /find, and diffs", () => {
  it("lists, resumes, forks, searches, and exports saved JSONL sessions", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r1-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r1-cwd-"))
    try {
      const writer = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      expect(writer).toBeDefined()
      writer!.recordUserPrompt(1, "Inspect the auth token refresh logic")
      writer!.recordToolCall({
        turn: 1,
        round: 1,
        id: "t1",
        name: "read",
        arguments: '{"filePath":"auth.ts"}',
        summary: "auth.ts",
        deduped: false,
        ok: true,
        preview: "42 lines",
        durationMs: 4
      })
      writer!.recordAssistantTurn({
        turn: 1,
        text: "Found refreshToken() on line 18 of auth.ts.",
        reasoning: "Need to inspect auth.ts.",
        rounds: 2,
        forcedSynthesis: false,
        usage: { inputTokens: 120, outputTokens: 35 }
      })

      const listed = listSavedSessions({ cwd: tmpCwd, homeDir: tmpHome })
      expect(listed).toHaveLength(1)
      expect(listed[0]?.turns).toBe(1)
      expect(listed[0]?.totalTokens).toBe(155)
      expect(listed[0]?.firstPrompt).toContain("Inspect the auth token")

      const loaded = loadSavedSession("latest", { cwd: tmpCwd, homeDir: tmpHome })
      expect(loaded).toBeDefined()
      expect(loaded!.history).toHaveLength(2)
      expect(loaded!.restoredTurns[0]?.tools).toHaveLength(1)
      expect(loaded!.restoredTurns[0]?.reply).toContain("refreshToken()")

      // Restore into a fresh ChatSession and verify /find + /fork + /export
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        undefined,
        tmpCwd
      )
      session.restoreLoadedSession(
        loaded!,
        openExistingSessionTranscript(loaded!.summary.filePath, loaded!.summary.sessionId)
      )
      expect(session.getHistory()).toHaveLength(2)
      expect(session.getStats().turns).toBe(1)

      const findOut = session.searchTranscript("refreshToken")
      expect(findOut).toContain("Found 1 match")
      expect(findOut).toContain("#1 [assistant]")

      const forkedWriter = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      session.forkToTranscript(forkedWriter)
      const afterFork = listSavedSessions({ cwd: tmpCwd, homeDir: tmpHome })
      expect(afterFork).toHaveLength(2)

      const exported = exportConversationMarkdown({
        sessionId: session.getSessionId(),
        cwd: tmpCwd,
        homeDir: tmpHome,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: session.getHistory()
      })
      expect(fs.existsSync(exported.filePath)).toBe(true)
      expect(exported.filePath.startsWith(resolveMarkdownExportsDir(tmpHome))).toBe(true)
      expect(exported.filePath.startsWith(tmpCwd)).toBe(false)
      const md = fs.readFileSync(exported.filePath, "utf8")
      expect(md).toContain("Inspect the auth token refresh logic")
      expect(md).toContain("refreshToken()")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("persists prompt history and preserves live draft across ↑/↓ navigation", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r1-hist-"))
    try {
      const ctrl = new PromptHistoryController({ homeDir: tmpHome, persist: true })
      ctrl.push("first prompt")
      ctrl.push("first prompt") // consecutive dedupe
      ctrl.push("second prompt")

      expect(loadPromptHistory(tmpHome)).toEqual(["first prompt", "second prompt"])
      expect(ctrl.previous("work in progress")).toBe("second prompt")
      expect(ctrl.isBrowsing()).toBe(true)
      expect(ctrl.previous("second prompt")).toBe("first prompt")
      expect(ctrl.next()).toBe("second prompt")
      expect(ctrl.next()).toBe("work in progress")
      expect(ctrl.isBrowsing()).toBe(false)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("compacts multi-turn conversation history with extractive fallback and reduces token footprint", async () => {
    const longHistory = [
      {
        role: "user" as const,
        content: "Explain the architecture of apps/psionic-code ".repeat(20)
      },
      {
        role: "assistant" as const,
        content: "Here is a detailed breakdown of every layer ".repeat(40)
      },
      { role: "user" as const, content: "Now add session resume and compaction ".repeat(20) },
      {
        role: "assistant" as const,
        content: "Implemented transcript resume and compaction ".repeat(40)
      }
    ]
    const before = estimateHistoryTokens(longHistory)
    const failingFetch: typeof fetch = async () => {
      throw new Error("offline")
    }
    const result = await Effect.runPromise(
      compactConversationHistory(mockEndpoint, longHistory, {
        focus: "resume",
        fetchImpl: failingFetch
      })
    )
    expect(result.beforeMessages).toBe(4)
    expect(result.afterMessages).toBe(2)
    expect(result.beforeTokens).toBe(before)
    expect(result.afterTokens).toBeLessThan(result.beforeTokens)
    expect(result.summary).toContain("Focus: resume")
  })

  it("parses `resume` CLI subcommand and builds colored inline diffs for edit/write tools", () => {
    expect(parseCliArgs(["resume"]).resume).toBe("latest")
    expect(parseCliArgs(["resume", "abcd1234"]).resume).toBe("abcd1234")
    expect(parseCliArgs(["--resume", "2"]).resume).toBe("2")

    expect(classifyDiffLine("diff --git a/x b/x").kind).toBe("file")
    expect(classifyDiffLine("@@ -1,2 +1,3 @@").kind).toBe("hunk")
    expect(classifyDiffLine("+added").kind).toBe("add")
    expect(classifyDiffLine("-removed").kind).toBe("del")

    const editLines = buildInlineDiffFromToolArgs(
      "edit",
      JSON.stringify({
        filePath: "a.ts",
        oldString: "const x = 1",
        newString: "const x = 2\nconst y = 3"
      })
    )
    expect(editLines.map((l) => l.kind)).toEqual(["del", "add", "add"])
    expect(editLines[0]?.text).toBe("- const x = 1")
    expect(editLines[1]?.text).toBe("+ const x = 2")
  })
})
