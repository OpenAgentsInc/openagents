import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it, vi } from "vitest"
import {
  ChatSession,
  TRANSCRIPT_SUMMARY_CHUNK_BYTES,
  createSessionTranscript,
  listSavedSessions,
  openExistingSessionTranscript,
  parseSessionFile,
  resolveSessionsDir,
  type ChatEndpoint,
  type ChatMessage,
  type LoadedSession
} from "../src/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "https://openagents.com/api/v1",
  model: "google/gemini-4-neon"
}

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const body = `${lines.join("\n\n")}\n\n`
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function assertValidDagChain(filePath: string): Array<Record<string, unknown>> {
  const records = fs
    .readFileSync(filePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  expect(records.length).toBeGreaterThan(0)
  expect(records[0]?.["type"]).toBe("session_start")
  expect(typeof records[0]?.["uuid"]).toBe("string")
  expect(records[0]?.["parentUuid"]).toBeNull()
  for (let i = 1; i < records.length; i += 1) {
    const prev = records[i - 1]!
    const curr = records[i]!
    expect(typeof curr["uuid"]).toBe("string")
    expect(curr["uuid"]).not.toBe(prev["uuid"])
    expect(curr["parentUuid"]).toBe(prev["uuid"])
  }
  return records
}

describe("Psionic Code P1 JSONL transcript — lossless DAG, lazy/async writer, and fast listing (#14754)", () => {
  it("lazily materializes transcripts only on first real record (zero files on idle startup) with 0700/0600 modes", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-lazy-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-lazy-cwd-"))
    try {
      const sessionsDir = resolveSessionsDir(tmpHome)
      const idleWriter = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      expect(idleWriter).toBeDefined()

      // Startup without any turns creates ZERO directories or .jsonl files on disk.
      expect(fs.existsSync(idleWriter!.filePath)).toBe(false)
      expect(fs.existsSync(sessionsDir)).toBe(false)

      // Calling flushSync or recordError before any real record still creates ZERO files.
      idleWriter!.recordError(1, "pre-turn error ignored")
      idleWriter!.flushSync()
      await idleWriter!.flush()
      expect(fs.existsSync(idleWriter!.filePath)).toBe(false)
      expect(fs.existsSync(sessionsDir)).toBe(false)
      expect(listSavedSessions({ cwd: tmpCwd, homeDir: tmpHome, includeEmpty: true })).toEqual([])

      // First user_prompt materializes via coalesced async flush within ~50ms without calling flushSync().
      idleWriter!.recordUserPrompt(1, "Lazily persisted first prompt")
      await new Promise((resolve) => setTimeout(resolve, 140))
      expect(fs.existsSync(idleWriter!.filePath)).toBe(true)

      const dirMode = fs.statSync(sessionsDir).mode & 0o777
      const fileMode = fs.statSync(idleWriter!.filePath).mode & 0o777
      expect(dirMode).toBe(0o700)
      expect(fileMode).toBe(0o600)

      const records = assertValidDagChain(idleWriter!.filePath)
      expect(records.map((r) => r["type"])).toEqual(["session_start", "user_prompt"])
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("preserves full assistant(toolCalls), role:tool payloads, reasoning, and parentUuid DAG across streamTurn, /resume, and /fork", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-rt-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-rt-cwd-"))
    try {
      const readTool: WorkspaceTool = {
        name: "read",
        description: "Read file",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: { filePath: { type: "string", description: "File path to read" } },
          required: ["filePath"]
        },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: (raw) => raw,
        executeRaw: () =>
          Effect.succeed({
            ok: true,
            preview: "export const SECRET_COUNT = 42",
            content:
              "1: // auth config\n2: export const SECRET_COUNT = 42\n3: export function verify() { return true }"
          })
      }
      const grepTool: WorkspaceTool = {
        name: "grep",
        description: "Search files",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: { pattern: { type: "string", description: "Pattern to search" } },
          required: ["pattern"]
        },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: (raw) => raw,
        executeRaw: () =>
          Effect.succeed({
            ok: true,
            preview: "src/auth.ts:3: verify",
            content: "src/auth.ts:3: export function verify() { return true }"
          })
      }

      const transcript = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      expect(transcript).toBeDefined()
      expect(fs.existsSync(transcript!.filePath)).toBe(false)

      let step = 0
      const mockFetch: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Inspect auth.ts and grep verify in parallel."}}]}',
            'data: {"choices":[{"delta":{"content":"Checking auth files."}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_read_1","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"src/auth.ts\\"}"}},{"index":1,"id":"call_grep_1","type":"function","function":{"name":"grep","arguments":"{\\"pattern\\":\\"verify\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"Both tools confirmed SECRET_COUNT = 42 and verify()."}}]}',
          'data: {"choices":[{"delta":{"content":"SECRET_COUNT is 42 and verify() returns true."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":210,"completion_tokens":45}}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        mockEndpoint,
        "system",
        [],
        "cloud",
        undefined,
        [readTool, grepTool],
        tmpCwd,
        transcript
      )

      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("Inspect src/auth.ts", { fetchImpl: mockFetch }))
      )

      // File is materialized and flushed synchronously on assistant_turn completion.
      const originalRecords = assertValidDagChain(transcript!.filePath)
      expect(originalRecords.map((r) => r["type"])).toEqual([
        "session_start",
        "user_prompt",
        "tool_call",
        "tool_call",
        "assistant_turn"
      ])

      // Round-trip /resume via parseSessionFile preserves full toolCalls, tool results, and reasoning!
      const loaded = parseSessionFile(transcript!.filePath)
      expect(loaded).toBeDefined()
      expect(loaded!.summary.turns).toBe(1)
      expect(loaded!.summary.totalTokens).toBe(255)
      expect(loaded!.lastUuid).toBe(originalRecords[originalRecords.length - 1]?.["uuid"])

      expect(loaded!.history).toEqual([
        { role: "user", content: "Inspect src/auth.ts" },
        {
          role: "assistant",
          content: "Checking auth files.",
          reasoningContent: "Inspect auth.ts and grep verify in parallel.",
          toolCalls: [
            { id: "call_read_1", name: "read", arguments: '{"filePath":"src/auth.ts"}' },
            { id: "call_grep_1", name: "grep", arguments: '{"pattern":"verify"}' }
          ]
        },
        {
          role: "tool",
          toolCallId: "call_read_1",
          toolName: "read",
          content:
            "1: // auth config\n2: export const SECRET_COUNT = 42\n3: export function verify() { return true }"
        },
        {
          role: "tool",
          toolCallId: "call_grep_1",
          toolName: "grep",
          content: "src/auth.ts:3: export function verify() { return true }"
        },
        {
          role: "assistant",
          content: "SECRET_COUNT is 42 and verify() returns true.",
          reasoningContent: "Both tools confirmed SECRET_COUNT = 42 and verify()."
        }
      ])

      // Continuing an existing session via openExistingSessionTranscript preserves the parentUuid chain!
      const resumedWriter = openExistingSessionTranscript(
        loaded!.summary.filePath,
        loaded!.summary.sessionId
      )
      resumedWriter.recordUserPrompt(2, "Follow up question")
      resumedWriter.recordAssistantTurn({
        turn: 2,
        text: "Follow up answer.",
        reasoning: "Quick answer.",
        rounds: 1,
        forcedSynthesis: false,
        usage: { inputTokens: 100, outputTokens: 20 }
      })
      const continuedRecords = assertValidDagChain(transcript!.filePath)
      expect(continuedRecords).toHaveLength(7)

      // /fork via forkToTranscript preserves full assistant(toolCalls), role:tool content, and reasoning!
      const resumedSession = new ChatSession(
        mockEndpoint,
        "system",
        [],
        "cloud",
        undefined,
        [readTool, grepTool],
        tmpCwd
      )
      resumedSession.restoreLoadedSession(loaded!)
      const forkedWriter = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      expect(forkedWriter).toBeDefined()
      resumedSession.forkToTranscript(forkedWriter)

      assertValidDagChain(forkedWriter!.filePath)
      const forkedLoaded = parseSessionFile(forkedWriter!.filePath)
      expect(forkedLoaded).toBeDefined()
      expect(forkedLoaded!.history).toEqual(loaded!.history)
      expect(forkedLoaded!.restoredTurns[0]?.tools).toHaveLength(2)
      expect(forkedLoaded!.restoredTurns[0]?.reply).toBe(
        "SECRET_COUNT is 42 and verify() returns true."
      )
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("maintains 100% backward compatibility with legacy pre-DAG JSONL files lacking uuid, parentUuid, arguments, and content", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-legacy-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-legacy-cwd-"))
    try {
      const sessionsDir = resolveSessionsDir(tmpHome)
      fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
      const legacyPath = path.join(sessionsDir, "2026-11-01_09-00-00-legacy01.jsonl")
      const lines = [
        JSON.stringify({
          type: "session_start",
          ts: "2026-11-01T09:00:00.000Z",
          sessionId: "2026-11-01_09-00-00-legacy01",
          cwd: tmpCwd,
          provider: "openagents",
          model: "local/pq4a",
          baseUrl: "http://127.0.0.1:8093/v1"
        }),
        JSON.stringify({
          type: "user_prompt",
          ts: "2026-11-01T09:00:01.000Z",
          turn: 1,
          prompt: "Check legacy README"
        }),
        // Legacy tool_call without uuid, parentUuid, arguments, or content
        JSON.stringify({
          type: "tool_call",
          ts: "2026-11-01T09:00:02.000Z",
          turn: 1,
          round: 1,
          id: "legacy_call_1",
          name: "read",
          summary: "README.md",
          deduped: false,
          ok: true,
          preview: "30 lines",
          durationMs: 5
        }),
        JSON.stringify({
          type: "assistant_turn",
          ts: "2026-11-01T09:00:03.000Z",
          turn: 1,
          text: "Legacy README looks healthy.",
          reasoning: "Inspected README.",
          rounds: 2,
          forcedSynthesis: false,
          usage: { inputTokens: 80, outputTokens: 25 }
        })
      ]
      fs.writeFileSync(legacyPath, `${lines.join("\n")}\n`, "utf8")

      const listed = listSavedSessions({ cwd: tmpCwd, homeDir: tmpHome })
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({
        sessionId: "2026-11-01_09-00-00-legacy01",
        cwd: tmpCwd,
        model: "local/pq4a",
        turns: 1,
        firstPrompt: "Check legacy README",
        totalTokens: 105
      })

      const loaded = parseSessionFile(legacyPath)
      expect(loaded).toBeDefined()
      expect(loaded!.history).toEqual([
        { role: "user", content: "Check legacy README" },
        {
          role: "assistant",
          content: "Legacy README looks healthy.",
          reasoningContent: "Inspected README."
        }
      ])
      expect(loaded!.restoredTurns[0]?.tools).toHaveLength(1)
      expect(loaded!.restoredTurns[0]?.tools[0]?.id).toBe("legacy_call_1")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("recovers cleanly from a torn final JSONL line and dangling tool_use records without matching tool_result", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-crash-"))
    try {
      const crashFile = path.join(tmpDir, "2026-12-16_01-00-00-crash001.jsonl")
      const lines = [
        JSON.stringify({
          type: "session_start",
          uuid: "u0",
          parentUuid: null,
          ts: "2026-12-16T01:00:00.000Z",
          sessionId: "2026-12-16_01-00-00-crash001",
          cwd: tmpDir,
          provider: "openagents",
          model: "google/gemini-4-neon",
          baseUrl: "https://openagents.com/api/v1"
        }),
        JSON.stringify({
          type: "user_prompt",
          uuid: "u1",
          parentUuid: "u0",
          ts: "2026-12-16T01:00:01.000Z",
          turn: 1,
          prompt: "Run two tools and then crash mid-second-tool"
        }),
        // Assistant requested 2 tool calls; only call_ok finished before crash!
        JSON.stringify({
          type: "assistant_turn",
          uuid: "u2",
          parentUuid: "u1",
          ts: "2026-12-16T01:00:02.000Z",
          turn: 1,
          text: "Running both tools.",
          reasoning: "Need read and bash.",
          rounds: 1,
          forcedSynthesis: false,
          toolCalls: [
            { id: "call_ok", name: "read", arguments: '{"filePath":"a.ts"}' },
            { id: "call_dangling", name: "bash", arguments: '{"command":"sleep 99"}' }
          ]
        }),
        JSON.stringify({
          type: "tool_call",
          uuid: "u3",
          parentUuid: "u2",
          ts: "2026-12-16T01:00:03.000Z",
          turn: 1,
          round: 1,
          id: "call_ok",
          name: "read",
          arguments: '{"filePath":"a.ts"}',
          summary: "a.ts",
          deduped: false,
          ok: true,
          preview: "const a = 1",
          durationMs: 2,
          content: "export const a = 1"
        }),
        // Second turn where assistant had ONLY a dangling tool_use with empty text (must be dropped completely)
        JSON.stringify({
          type: "user_prompt",
          uuid: "u4",
          parentUuid: "u3",
          ts: "2026-12-16T01:00:05.000Z",
          turn: 2,
          prompt: "Now run another tool"
        }),
        JSON.stringify({
          type: "assistant_tool_calls",
          uuid: "u5",
          parentUuid: "u4",
          ts: "2026-12-16T01:00:06.000Z",
          turn: 2,
          round: 1,
          text: "",
          toolCalls: [{ id: "call_lost", name: "bash", arguments: '{"command":"echo hi"}' }]
        }),
        // Torn/truncated final JSONL line due to abrupt SIGKILL
        '{"type":"tool_call","uuid":"u6","parentUuid":"u5","turn":2,"id":"call_lost","content":"part'
      ]
      fs.writeFileSync(crashFile, lines.join("\n"), "utf8")

      const loaded: LoadedSession | undefined = parseSessionFile(crashFile)
      expect(loaded).toBeDefined()
      expect(loaded!.summary.turns).toBe(2)

      // Every assistant tool_use in repaired history has a matching role:tool result, and no dangling toolCall survives!
      const expectedHistory: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "Run two tools and then crash mid-second-tool" },
        {
          role: "assistant",
          content: "Running both tools.",
          reasoningContent: "Need read and bash.",
          toolCalls: [{ id: "call_ok", name: "read", arguments: '{"filePath":"a.ts"}' }]
        },
        {
          role: "tool",
          toolCallId: "call_ok",
          toolName: "read",
          content: "export const a = 1"
        },
        { role: "user", content: "Now run another tool" }
      ]
      expect(loaded!.history).toEqual(expectedHistory)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("lists multi-MB transcripts quickly via mtimeMs sorting and bounded 32 KiB head+tail reads without reading the whole file", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-fast-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-fast-cwd-"))
    const otherCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p1-fast-other-"))
    try {
      const sessionsDir = resolveSessionsDir(tmpHome)
      fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })

      // Build a > 4 MiB synthetic transcript with 12 turns and massive tool_call payloads in the middle.
      const bigFilePath = path.join(sessionsDir, "2026-12-15_10-00-00-big00001.jsonl")
      const bigPayload = "X".repeat(32_000)
      const chunks: Array<string> = [
        JSON.stringify({
          type: "session_start",
          uuid: "big-u0",
          parentUuid: null,
          ts: "2026-12-15T10:00:00.000Z",
          sessionId: "2026-12-15_10-00-00-big00001",
          cwd: tmpCwd,
          provider: "openagents",
          model: "google/gemini-4-neon",
          baseUrl: "https://openagents.com/api/v1"
        }),
        JSON.stringify({
          type: "user_prompt",
          uuid: "big-u1",
          parentUuid: "big-u0",
          ts: "2026-12-15T10:00:01.000Z",
          turn: 1,
          prompt: "Audit multi-megabyte build output"
        })
      ]
      for (let i = 0; i < 140; i += 1) {
        chunks.push(
          JSON.stringify({
            type: "tool_call",
            uuid: `big-tool-${i}`,
            parentUuid: i === 0 ? "big-u1" : `big-tool-${i - 1}`,
            ts: "2026-12-15T10:05:00.000Z",
            turn: Math.min(11, Math.floor(i / 13) + 1),
            round: 1,
            id: `c_${i}`,
            name: "bash",
            arguments: '{"command":"cat build.log"}',
            summary: "cat build.log",
            deduped: false,
            ok: true,
            preview: "log chunk",
            durationMs: 1,
            content: bigPayload
          })
        )
      }
      chunks.push(
        JSON.stringify({
          type: "user_prompt",
          uuid: "big-u-last",
          parentUuid: "big-tool-139",
          ts: "2026-12-15T11:59:00.000Z",
          turn: 12,
          prompt: "Final summary"
        }),
        JSON.stringify({
          type: "assistant_turn",
          uuid: "big-a-last",
          parentUuid: "big-u-last",
          ts: "2026-12-15T12:00:00.000Z",
          turn: 12,
          text: "Build audit complete.",
          reasoning: "Checked all logs.",
          rounds: 1,
          forcedSynthesis: false,
          usage: { inputTokens: 1_200, outputTokens: 300 },
          cumulativeTokens: 48_500
        })
      )
      fs.writeFileSync(bigFilePath, `${chunks.join("\n")}\n`, "utf8")
      const bigStat = fs.statSync(bigFilePath)
      expect(bigStat.size).toBeGreaterThan(4 * 1024 * 1024)

      // Create a second smaller session for another cwd (also > 64 KiB) to verify early cwd rejection.
      const otherFilePath = path.join(sessionsDir, "2026-12-15_13-00-00-other001.jsonl")
      fs.writeFileSync(
        otherFilePath,
        `${[
          JSON.stringify({
            type: "session_start",
            ts: "2026-12-15T13:00:00.000Z",
            sessionId: "2026-12-15_13-00-00-other001",
            cwd: otherCwd,
            provider: "openagents",
            model: "local/pq4a",
            baseUrl: "http://127.0.0.1:8093/v1"
          }),
          JSON.stringify({
            type: "user_prompt",
            ts: "2026-12-15T13:00:01.000Z",
            turn: 1,
            prompt: "Other workspace task"
          }),
          JSON.stringify({
            type: "tool_call",
            ts: "2026-12-15T13:00:02.000Z",
            turn: 1,
            round: 1,
            id: "o1",
            name: "read",
            arguments: "{}",
            summary: "",
            deduped: false,
            ok: true,
            preview: "",
            durationMs: 1,
            content: "Y".repeat(100_000)
          })
        ].join("\n")}\n`,
        "utf8"
      )

      // Create an older-named session with a NEWER mtimeMs to prove mtimeMs sorting wins over filename.
      const touchedOlderNamePath = path.join(sessionsDir, "2026-12-10_08-00-00-resumed1.jsonl")
      fs.writeFileSync(
        touchedOlderNamePath,
        `${[
          JSON.stringify({
            type: "session_start",
            ts: "2026-12-10T08:00:00.000Z",
            sessionId: "2026-12-10_08-00-00-resumed1",
            cwd: tmpCwd,
            provider: "openagents",
            model: "local/pq4a",
            baseUrl: "http://127.0.0.1:8093/v1"
          }),
          JSON.stringify({
            type: "user_prompt",
            ts: "2026-12-10T08:00:01.000Z",
            turn: 1,
            prompt: "Resumed older session"
          }),
          JSON.stringify({
            type: "assistant_turn",
            ts: "2026-12-16T00:00:00.000Z",
            turn: 1,
            text: "Welcome back.",
            reasoning: "",
            rounds: 1,
            forcedSynthesis: false,
            usage: { inputTokens: 50, outputTokens: 10 }
          })
        ].join("\n")}\n`,
        "utf8"
      )
      const nowSec = Date.now() / 1000
      fs.utimesSync(bigFilePath, nowSec - 60, nowSec - 60)
      fs.utimesSync(otherFilePath, nowSec - 30, nowSec - 30)
      fs.utimesSync(touchedOlderNamePath, nowSec, nowSec)

      const readFileSpy = vi.spyOn(fs, "readFileSync")
      let bytesReadViaReadSync = 0
      const origReadSync = fs.readSync.bind(fs)
      const readSyncSpy = vi.spyOn(fs, "readSync").mockImplementation((...args) => {
        const n = (origReadSync as (...a: ReadonlyArray<unknown>) => number)(...args)
        bytesReadViaReadSync += n
        return n
      })

      try {
        const listed = listSavedSessions({ cwd: tmpCwd, homeDir: tmpHome, limit: 10 })
        expect(readFileSpy).not.toHaveBeenCalled()
        // Total bytes read across a >4 MiB file + 100 KiB other-cwd file + tiny file must stay strictly bounded!
        expect(bytesReadViaReadSync).toBeLessThanOrEqual(TRANSCRIPT_SUMMARY_CHUNK_BYTES * 4)

        expect(listed).toHaveLength(2)
        // Newest mtimeMs comes first even though its filename timestamp is older.
        expect(listed[0]?.sessionId).toBe("2026-12-10_08-00-00-resumed1")
        expect(listed[1]).toMatchObject({
          sessionId: "2026-12-15_10-00-00-big00001",
          cwd: tmpCwd,
          model: "google/gemini-4-neon",
          firstPrompt: "Audit multi-megabyte build output",
          turns: 12,
          updatedAt: "2026-12-15T12:00:00.000Z",
          totalTokens: 48_500
        })
      } finally {
        readFileSpy.mockRestore()
        readSyncSpy.mockRestore()
      }
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
      fs.rmSync(otherCwd, { recursive: true, force: true })
    }
  })
})
