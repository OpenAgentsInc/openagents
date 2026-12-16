import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseAndValidateAtif, scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import { makeAgentId } from "../src/contracts/ids.ts"
import {
  ATIF_SCHEMA_VERSION,
  ChatSession,
  buildAtifDocument,
  createSessionTranscript,
  exportSession,
  exportSubagentAtif,
  formatExportNotice,
  importAtifFile,
  parseExportArgs,
  resolveAtifFilePath,
  resolveExportsDir,
  type ChatEndpoint,
  type ChatMessage,
  type SubagentRecord
} from "../src/index.ts"
import { runExportCli } from "../src/modes/exportCli.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "https://openagents.com/api/v1",
  model: "google/gemini-4-neon"
}

function makeSampleSubagent(): SubagentRecord {
  const startTime = Date.UTC(2026, 11, 15, 14, 0, 0)
  return {
    id: makeAgentId("sub-explore-01"),
    subagentType: "explore",
    description: "Inspect auth token refresh",
    prompt: "Find where refreshToken is defined",
    model: "google/gemini-4-carbon",
    reasoningEffort: "high",
    startTime,
    endTime: startTime + 2_400,
    status: "completed",
    progressSummary: "Done",
    toolCount: 1,
    tokenCount: 412,
    dismissed: false,
    abortController: new AbortController(),
    session: {
      send: async () => {
        throw new Error("not used in export test")
      }
    } as unknown as SubagentRecord["session"],
    entries: [
      { kind: "prompt", text: "Find where refreshToken is defined" },
      { kind: "thinking", text: "Search for refreshToken in src/auth.", startedAt: startTime, finalized: true },
      {
        kind: "tool",
        id: "sub-call-1",
        name: "grep",
        summary: "refreshToken",
        status: "ok",
        preview: "src/auth.ts:18: export function refreshToken()",
        durationMs: 14
      },
      { kind: "reply", text: "refreshToken is defined at src/auth.ts:18.", streaming: false }
    ]
  }
}

function makeSampleHistory(): ReadonlyArray<ChatMessage> {
  return [
    { role: "user", content: "Inspect auth.ts and delegate a quick search." },
    {
      role: "assistant",
      content: "Checking auth.ts and spawning an explore subagent.",
      reasoningContent: "Read auth.ts directly and delegate grep to explore.",
      toolCalls: [
        { id: "call-read-1", name: "read", arguments: '{"filePath":"src/auth.ts"}' },
        {
          id: "call-agent-1",
          name: "agent",
          arguments: JSON.stringify({
            subagent_type: "explore",
            description: "Inspect auth token refresh",
            prompt: "Find where refreshToken is defined"
          })
        }
      ]
    },
    { role: "tool", toolCallId: "call-read-1", toolName: "read", content: "18: export function refreshToken() {}" },
    {
      role: "tool",
      toolCallId: "call-agent-1",
      toolName: "agent",
      content: "Subagent sub-explore-01 completed: refreshToken is defined at src/auth.ts:18."
    },
    {
      role: "assistant",
      content: "Found `refreshToken()` at `src/auth.ts:18`.",
      reasoningContent: "Both read and explore subagent confirmed line 18."
    }
  ]
}

describe("Psionic Code /export & ATIF-v1.8 support", () => {
  it("parses /export slash command arguments and flags accurately", () => {
    expect(parseExportArgs("")).toEqual({
      format: undefined,
      outputPath: undefined,
      redact: true,
      allSubagents: false,
      force: false
    })
    expect(parseExportArgs("trace.atif.jsonl --no-redact --all --force")).toEqual({
      format: undefined,
      outputPath: "trace.atif.jsonl",
      redact: false,
      allSubagents: true,
      force: true
    })
    expect(parseExportArgs("--md -o notes/chat.md")).toEqual({
      format: "markdown",
      outputPath: "notes/chat.md",
      redact: true,
      allSubagents: false,
      force: false
    })
    expect(parseExportArgs("--bogus").error).toContain("Unknown /export flag")

    const session = new ChatSession(mockEndpoint)
    const action = session.handleInput("/export --jsonl --no-redact out.atif.jsonl")
    expect(action).toEqual({
      kind: "export",
      outputPath: "out.atif.jsonl",
      format: "jsonl",
      redact: false,
      allSubagents: false,
      force: false
    })
  })

  it("exports valid ATIF-v1.8 JSON with paired tool calls, reasoning, and subagent_trajectories", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-cwd-"))
    try {
      const subagent = makeSampleSubagent()
      const fixedDate = new Date("2026-12-15T14:30:00.000Z")
      const exported = exportSession({
        sessionId: "2026-12-15_14-00-00-abcd1234",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: makeSampleHistory(),
        executionMode: "cloud",
        reasoningEffort: "high",
        totalInputTokens: 1_200,
        totalOutputTokens: 340,
        startedAt: "2026-12-15T14:00:00.000Z",
        exportedAt: fixedDate,
        subagents: [subagent],
        persistentMode: true,
        homeDir: tmpHome
      })

      expect(exported.format).toBe("atif")
      expect(exported.schemaVersion).toBe(ATIF_SCHEMA_VERSION)
      expect(exported.filePath.startsWith(resolveExportsDir(tmpHome))).toBe(true)
      expect(exported.filePath.endsWith(".atif.json")).toBe(true)
      expect(exported.stepCount).toBe(3)
      expect(exported.subagentCount).toBe(1)
      expect(exported.artifactSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(exported.stepsDigest).toMatch(/^[0-9a-f]{64}$/)

      const raw = fs.readFileSync(exported.filePath, "utf8")
      const validated = parseAndValidateAtif(raw, { source: "openagents" })
      expect(validated.ok).toBe(true)
      if (!validated.ok) return
      expect(validated.parsed.schemaVersion).toBe("ATIF-v1.8")
      expect(validated.parsed.sourceHarness).toBe("openagents")
      expect(validated.parsed.toolCallCount).toBe(2)
      expect(validated.parsed.promptTokens).toBe(1_200)
      expect(validated.parsed.completionTokens).toBe(340)

      const doc = JSON.parse(raw) as Record<string, unknown>
      const steps = doc["steps"] as Array<Record<string, unknown>>
      const obsResults = (steps[1]!["observation"] as { results: Array<Record<string, unknown>> }).results
      expect(obsResults).toHaveLength(2)
      const agentRef = obsResults[1]!["subagent_trajectory_ref"] as Array<Record<string, unknown>>
      expect(agentRef[0]!["trajectory_id"]).toBe("sub-explore-01")

      const subTrajs = doc["subagent_trajectories"] as Array<Record<string, unknown>>
      expect(subTrajs).toHaveLength(1)
      expect(subTrajs[0]!["trajectory_id"]).toBe("sub-explore-01")
      expect(subTrajs[0]!["schema_version"]).toBe("ATIF-v1.8")

      // Second auto-named export at the exact same timestamp never clobbers the first file.
      const second = exportSession({
        sessionId: "2026-12-15_14-00-00-abcd1234",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: makeSampleHistory(),
        exportedAt: fixedDate,
        homeDir: tmpHome
      })
      expect(second.filePath).not.toBe(exported.filePath)
      expect(second.filePath).toContain("-2.atif.json")
      expect(formatExportNotice(exported, { copied: true })).toContain("ATIF-v1.8")
      expect(formatExportNotice(exported, { copied: true })).toContain("path copied to clipboard")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("redacts secrets by default so exported ATIF passes fail-closed secret scan, and honors --no-redact", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-sec-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-sec-cwd-"))
    try {
      const secretHistory: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "My token is oa_pat_secretvalue1234567890 and key sk-ant-abcdefghijklmnopqrstuvwx" },
        { role: "assistant", content: "Using API_KEY=supersecretvalue999 safely." }
      ]

      const redacted = exportSession({
        sessionId: "sec-test-1",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: secretHistory,
        homeDir: tmpHome
      })
      const redactedText = fs.readFileSync(redacted.filePath, "utf8")
      expect(redactedText).not.toContain("oa_pat_secretvalue1234567890")
      expect(redactedText).not.toContain("sk-ant-abcdefghijklmnopqrstuvwx")
      expect(redactedText).not.toContain("supersecretvalue999")
      expect(scanAtifForSecrets(redactedText).ok).toBe(true)

      const rawPath = path.join(tmpCwd, "unredacted.atif.json")
      const unredacted = exportSession({
        sessionId: "sec-test-1",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: secretHistory,
        outputPath: rawPath,
        redact: false,
        homeDir: tmpHome
      })
      expect(unredacted.redacted).toBe(false)
      expect(fs.readFileSync(unredacted.filePath, "utf8")).toContain("oa_pat_secretvalue1234567890")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("exports canonical .atif.jsonl logs, standalone subagent ATIF, Markdown, and imports ATIF back cleanly", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-rt-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-rt-cwd-"))
    try {
      const jsonlOut = path.join(tmpCwd, "trace.atif.jsonl")
      const jsonlExported = exportSession({
        sessionId: "rt-session-1",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: makeSampleHistory(),
        outputPath: jsonlOut,
        homeDir: tmpHome
      })
      expect(jsonlExported.format).toBe("jsonl")
      const lines = fs
        .readFileSync(jsonlOut, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { record: string })
      expect(lines[0]?.record).toBe("session")
      expect(lines[lines.length - 1]?.record).toBe("end")
      expect(lines.filter((l) => l.record === "step")).toHaveLength(3)

      // Preserve existing explicit file unless --force is set.
      expect(() =>
        exportSession({
          sessionId: "rt-session-1",
          cwd: tmpCwd,
          model: mockEndpoint.model,
          provider: mockEndpoint.provider,
          history: makeSampleHistory(),
          outputPath: jsonlOut,
          homeDir: tmpHome
        })
      ).toThrow(/already exists/i)

      // Refuses empty session export cleanly.
      expect(() =>
        exportSession({
          sessionId: "empty-1",
          cwd: tmpCwd,
          model: mockEndpoint.model,
          provider: mockEndpoint.provider,
          history: [],
          homeDir: tmpHome
        })
      ).toThrow(/no messages to export/i)

      // Standalone subagent ATIF export.
      const subExport = exportSubagentAtif({
        record: makeSampleSubagent(),
        cwd: tmpCwd,
        provider: mockEndpoint.provider,
        homeDir: tmpHome
      })
      expect(subExport.format).toBe("atif")
      expect(subExport.stepCount).toBe(3)
      expect(parseAndValidateAtif(fs.readFileSync(subExport.filePath, "utf8")).ok).toBe(true)

      // Markdown export remains supported when .md or --md is specified.
      const mdOut = path.join(tmpCwd, "chat.md")
      const mdExport = exportSession({
        sessionId: "rt-session-1",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: makeSampleHistory(),
        outputPath: mdOut,
        homeDir: tmpHome
      })
      expect(mdExport.format).toBe("markdown")
      expect(fs.readFileSync(mdOut, "utf8")).toContain("# Psionic Code Session")

      // Round-trip import of exported .atif.jsonl back into LoadedSession.
      expect(resolveAtifFilePath(jsonlOut, tmpCwd, tmpHome)).toBe(jsonlOut)
      const imported = importAtifFile(jsonlOut)
      expect(imported.summary.sessionId).toBe("rt-session-1")
      expect(imported.summary.turns).toBe(1)
      expect(imported.history.some((m) => m.role === "user" && m.content.includes("Inspect auth.ts"))).toBe(true)
      expect(imported.history.some((m) => m.role === "tool" && m.toolCallId === "call-read-1")).toBe(true)
      expect(imported.restoredTurns[0]?.reply).toContain("refreshToken()")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("supports `psionic-code export` CLI parsing and end-to-end saved session export", async () => {
    const parsed = parseCliArgs(["export", "latest", "--jsonl", "-o", "out.atif.jsonl", "--no-redact", "--force"])
    expect(parsed.mode).toBe("export")
    expect(parsed.exportSelector).toBe("latest")
    expect(parsed.exportFormat).toBe("jsonl")
    expect(parsed.exportOutput).toBe("out.atif.jsonl")
    expect(parsed.exportRedact).toBe(false)
    expect(parsed.exportForce).toBe(true)

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-cli-exp-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-cli-exp-cwd-"))
    try {
      const writer = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      writer!.recordUserPrompt(1, "Summarize the ATIF schema version.")
      writer!.recordAssistantTurn({
        turn: 1,
        text: "Canonical ATIF is ATIF-v1.8.",
        reasoning: "Direct fact.",
        rounds: 1,
        forcedSynthesis: false,
        usage: { inputTokens: 42, outputTokens: 18 }
      })

      const outPath = path.join(tmpCwd, "cli-exported.atif.json")
      const code = await runExportCli({
        selector: "latest",
        outputPath: outPath,
        cwd: tmpCwd,
        homeDir: tmpHome,
        json: true
      })
      expect(code).toBe(0)
      expect(fs.existsSync(outPath)).toBe(true)
      const validated = parseAndValidateAtif(fs.readFileSync(outPath, "utf8"))
      expect(validated.ok).toBe(true)
      if (validated.ok) {
        expect(validated.parsed.stepCount).toBe(2)
        expect(validated.parsed.promptTokens).toBe(42)
        expect(validated.parsed.completionTokens).toBe(18)
      }
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("produces canonical ATIF document with goal & error metrics", () => {
    const doc = buildAtifDocument({
      sessionId: "goal-sess-1",
      cwd: "/tmp/workspace",
      model: mockEndpoint.model,
      provider: mockEndpoint.provider,
      history: [
        { role: "user", content: "Run tests" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "bash-1", name: "bash", arguments: '{"command":"pnpm test"}' }]
        },
        { role: "tool", toolCallId: "bash-1", toolName: "bash", content: "Error: exit code 1" },
        { role: "assistant", content: "Tests failed with exit code 1." }
      ],
      goal: {
        goalId: "goal-123",
        sessionId: "goal-sess-1",
        objective: "Make tests pass",
        status: "active",
        tokenBudget: 200_000,
        tokensUsed: 4_500,
        timeUsedSeconds: 12,
        continuationTurns: 1,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_012_000
      }
    })
    expect(doc.final_metrics.extra["tool_calls_failed"]).toBe(1)
    expect((doc.extra["goal"] as Record<string, unknown>)["id"]).toBe("goal-123")
  })
})
