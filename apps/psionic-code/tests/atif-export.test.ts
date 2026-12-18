import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseAndValidateAtif, scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import {
  ATIF_EXT_OPENAGENTS_TRACE,
  ATIF_EXT_PSIONIC_CODE,
  detectAtifFormat,
  parseAtifJsonlRecords
} from "@openagentsinc/shared/atif-v2.ts"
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
  upgradeAtifPathToV2,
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

describe("Psionic Code /export & ATIF-v2.0 support", () => {
  it("parses /export slash command arguments and flags accurately", () => {
    expect(ATIF_SCHEMA_VERSION).toBe("ATIF-v2.0")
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
    expect(parseExportArgs("--events out.atif-e.jsonl")).toEqual({
      format: "events",
      outputPath: "out.atif-e.jsonl",
      redact: true,
      allSubagents: false,
      force: false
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

  it("exports valid ATIF-v2.0 .atif.jsonl by default with canonical actions, reasoning, and flat sibling subagent trajectories", () => {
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
      expect(exported.schemaVersion).toBe("ATIF-v2.0")
      expect(exported.filePath.startsWith(resolveExportsDir(tmpHome))).toBe(true)
      expect(exported.filePath.endsWith(".atif.jsonl")).toBe(true)
      expect(exported.stepCount).toBe(3)
      expect(exported.subagentCount).toBe(1)
      expect(exported.artifactSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(exported.stepsDigest).toMatch(/^[0-9a-f]{64}$/)

      const raw = fs.readFileSync(exported.filePath, "utf8")
      expect(detectAtifFormat(raw)).toBe("v2_trajectories")
      const validated = parseAndValidateAtif(raw, { source: "openagents" })
      expect(validated.ok).toBe(true)
      if (!validated.ok) return
      expect(validated.parsed.schemaVersion).toBe("ATIF-v2.0")
      expect(validated.parsed.sourceHarness).toBe("openagents")
      expect(validated.parsed.toolCallCount).toBe(2)
      expect(validated.parsed.promptTokens).toBe(1_200)
      // ATIF v2.0 Session.final_metrics rolls up root (340) + sibling subagent (412) = 752!
      expect(validated.parsed.completionTokens).toBe(752)

      const parsedJsonl = parseAtifJsonlRecords(raw)
      expect(parsedJsonl.ok).toBe(true)
      if (!parsedJsonl.ok) return
      const trajRecs = parsedJsonl.records.filter((r) => r.type === "trajectory")
      expect(trajRecs).toHaveLength(2)
      const subTraj = trajRecs.find((t) => t.trajectory_id === "sub-explore-01")
      expect(subTraj).toBeDefined()
      expect(subTraj?.trajectory.parent_trajectory_id).toBe("2026-12-15_14-00-00-abcd1234")
      expect(subTraj?.trajectory.parent_reason).toBe("subagent")
      expect(subTraj?.trajectory.parent_step_id).toBe(2)
      expect(subTraj?.trajectory.parent_action_id).toBe("call-agent-1")

      const rootStep2 = parsedJsonl.records.find(
        (r) => r.type === "step" && r.trajectory_id === "2026-12-15_14-00-00-abcd1234" && r.step.step_id === 2
      )
      expect(rootStep2?.type).toBe("step")
      if (rootStep2?.type === "step") {
        expect(rootStep2.step.actions?.[0]?.canonical?.type).toBe("file_read")
        expect(rootStep2.step.actions?.[0]?.canonical?.file_read?.path).toBe("src/auth.ts")
        expect(rootStep2.step.actions?.[1]?.canonical?.type).toBe("subagent")
        expect(rootStep2.step.actions?.[1]?.canonical?.subagent?.trajectory_id).toBe("sub-explore-01")
      }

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
      expect(second.filePath).toContain("-2.atif.jsonl")
      expect(formatExportNotice(exported, { copied: true })).toContain("ATIF-v2.0")
      expect(formatExportNotice(exported, { copied: true })).toContain("path copied to clipboard")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("redacts secrets by default with Trajectory.modified_fields, and honors --no-redact", () => {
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
      expect(redactedText).toContain("modified_fields")
      expect(scanAtifForSecrets(redactedText).ok).toBe(true)

      const rawPath = path.join(tmpCwd, "unredacted.atif.jsonl")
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

  it("exports .atif.jsonl, .atif-e.jsonl event streams, standalone subagents, Markdown, upgrades v1 in place, and imports ATIF back cleanly", () => {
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
        .map((line) => JSON.parse(line) as { type: string })
      expect(lines[0]?.type).toBe("meta")
      expect(lines.filter((l) => l.type === "step")).toHaveLength(3)

      // Export ATIF-v2.0 event stream (.atif-e.jsonl) and import it back via consolidation!
      const eventsOut = path.join(tmpCwd, "trace.atif-e.jsonl")
      const eventsExported = exportSession({
        sessionId: "rt-session-1",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: makeSampleHistory(),
        outputPath: eventsOut,
        homeDir: tmpHome
      })
      expect(eventsExported.format).toBe("events")
      expect(detectAtifFormat(fs.readFileSync(eventsOut, "utf8"))).toBe("v2_events")
      const importedFromEvents = importAtifFile(eventsOut)
      expect(importedFromEvents.summary.sessionId).toBe("rt-session-1")
      expect(importedFromEvents.summary.turns).toBe(1)

      // Legacy v1 export + upgradeAtifPathToV2 in place -> ATIF-v2.0 .atif.jsonl
      const legacyV1File = path.join(tmpCwd, "legacy-v1.atif.json")
      exportSession({
        sessionId: "legacy-v1-sess",
        cwd: tmpCwd,
        model: mockEndpoint.model,
        provider: mockEndpoint.provider,
        history: makeSampleHistory(),
        format: "atif-v1",
        outputPath: legacyV1File,
        homeDir: tmpHome
      })
      expect(detectAtifFormat(fs.readFileSync(legacyV1File, "utf8"))).toBe("v1_json")
      const upgraded = upgradeAtifPathToV2(legacyV1File, { inPlace: true })
      expect(upgraded.upgraded).toBe(1)
      const upgradedV2Path = path.join(tmpCwd, "legacy-v1.atif.jsonl")
      expect(fs.existsSync(legacyV1File)).toBe(false)
      expect(fs.existsSync(upgradedV2Path)).toBe(true)
      expect(detectAtifFormat(fs.readFileSync(upgradedV2Path, "utf8"))).toBe("v2_trajectories")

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

  it("streams live crash-safe .atif-e.jsonl sidecars and supports `psionic-code export` + `--upgrade`", async () => {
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
        text: "Canonical ATIF is ATIF-v2.0.",
        reasoning: "Direct fact.",
        rounds: 1,
        forcedSynthesis: false,
        usage: { inputTokens: 42, outputTokens: 18 }
      })
      writer!.flushSync()

      // Verify live crash-safe .atif-e.jsonl sidecar exists and consolidates cleanly
      expect(writer!.atifEventStreamPath).toBeDefined()
      expect(fs.existsSync(writer!.atifEventStreamPath!)).toBe(true)
      const sidecarRaw = fs.readFileSync(writer!.atifEventStreamPath!, "utf8")
      expect(detectAtifFormat(sidecarRaw)).toBe("v2_events")
      const sidecarValidated = parseAndValidateAtif(sidecarRaw)
      expect(sidecarValidated.ok).toBe(true)
      if (sidecarValidated.ok) {
        expect(sidecarValidated.parsed.schemaVersion).toBe("ATIF-v2.0")
        expect(sidecarValidated.parsed.stepCount).toBe(2)
      }

      const outPath = path.join(tmpCwd, "cli-exported.atif.jsonl")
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
        expect(validated.parsed.schemaVersion).toBe("ATIF-v2.0")
        expect(validated.parsed.stepCount).toBe(2)
        expect(validated.parsed.promptTokens).toBe(42)
        expect(validated.parsed.completionTokens).toBe(18)
      }
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("produces canonical ATIF-v2.0 document with goal & error metrics under extensions", () => {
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
    const fmExt = doc.trajectory.final_metrics?.extensions?.[ATIF_EXT_PSIONIC_CODE]
    expect(fmExt?.["tool_calls_failed"]).toBe(1)
    const psionicExt = doc.trajectory.extensions?.[ATIF_EXT_PSIONIC_CODE]
    expect((psionicExt?.["goal"] as Record<string, unknown>)?.["id"]).toBe("goal-123")
    const oaExt = doc.trajectory.extensions?.[ATIF_EXT_OPENAGENTS_TRACE]
    expect(oaExt?.["source_harness"]).toBe("openagents")
  })
})
