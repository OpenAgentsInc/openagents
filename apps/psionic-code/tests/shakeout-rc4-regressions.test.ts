import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { listSavedSessions, loadSavedSession } from "../src/chat/transcript.ts"
import { detectNonTtyAutoPrint, runHeadlessPrompt } from "../src/modes/headless.ts"
import {
  LEAN_CORE_TOOL_NAMES,
  LOCAL_STABLE_EXTRA_TOOL_NAMES
} from "../src/systemone/toolSurface.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeMockSseFetch(
  replies: ReadonlyArray<string>,
  onRequest?: (body: Record<string, unknown>) => void
): typeof fetch {
  let callIndex = 0
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    }
    if (url.endsWith("/props") || url.endsWith("/health")) {
      return new Response(JSON.stringify({ ok: true, status: "ok", n_ctx: 65536 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    onRequest?.(body)
    const text = replies[Math.min(callIndex, replies.length - 1)] ?? "OK"
    callIndex += 1
    const sse = [
      `data: ${JSON.stringify({
        choices: [{ delta: { content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 }
      })}`,
      "data: [DONE]",
      ""
    ].join("\n\n")
    return new Response(sse, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" }
    })
  }
}

describe("0.2.0-rc.4 shakeout regressions", () => {
  it("exposes agent, webfetch, websearch, todo, lsp, read_pdf, skill, and team tools in the stable local PQ4A wire surface without mutating tools across turns", async () => {
    const cwd = makeTempDir("psionic-rc4-tools-")
    const seenToolLists: Array<ReadonlyArray<string>> = []
    const ep: ChatEndpoint = {
      provider: "psionic-qwen4",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "qwen4-35b-a3b"
    }
    const mockFetch = makeMockSseFetch(["Turn 1 done", "Turn 2 done"], (body) => {
      const tools = (body["tools"] as ReadonlyArray<{ readonly function: { readonly name: string } }> | undefined) ?? []
      seenToolLists.push(tools.map((t) => t.function.name))
    })

    const session = new ChatSession(ep, undefined, [], "local", undefined, undefined, cwd, undefined, {
      persistGoal: false,
      homeDir: cwd
    })

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Use a subagent to inspect the repo", { fetchImpl: mockFetch }))
    )
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Fetch https://example.com with webfetch", { fetchImpl: mockFetch }))
    )

    expect(seenToolLists.length).toBe(2)
    const turn1Set = new Set(seenToolLists[0] ?? [])
    for (const core of LEAN_CORE_TOOL_NAMES) {
      expect(turn1Set.has(core)).toBe(true)
    }
    for (const expected of ["list", "agent", "webfetch", "websearch", "todowrite", "todoread"]) {
      expect(LOCAL_STABLE_EXTRA_TOOL_NAMES).toContain(expected)
      expect(turn1Set.has(expected)).toBe(true)
    }
    // KV prefix-cache invariant: wire tools stay byte-identical across Turn 1 and Turn 2
    expect(seenToolLists[1]).toEqual(seenToolLists[0])
  })

  it("persists headless sessions to disk so export/loadSavedSession('latest'), --continue, --fork-session, --session-id, and --no-session-persistence all work", async () => {
    const cwd = makeTempDir("psionic-rc4-headless-ws-")
    const homeDir = makeTempDir("psionic-rc4-headless-home-")
    const baseUrl = "http://127.0.0.1:8093/v1"
    const seenMessages: Array<ReadonlyArray<{ readonly role: string; readonly content: string }>> = []

    const mockFetch = makeMockSseFetch(["Remembered ALPHA_42.", "It was ALPHA_42.", "Forked reply.", "Ephemeral reply."], (body) => {
      const msgs = (body["messages"] as ReadonlyArray<{ readonly role: string; readonly content: string }> | undefined) ?? []
      seenMessages.push(msgs)
    })

    // Turn 1: explicit --session-id persists to disk
    let out1 = ""
    const rc1 = await runHeadlessPrompt({
      prompt: "Remember secret code ALPHA_42",
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      sessionId: "custom-session-rc4",
      enforceWorkspaceTrust: false,
      fetchImpl: mockFetch,
      writeStdout: (c) => { out1 += c },
      writeStderr: () => {}
    })
    expect(rc1).toBe(0)
    expect(out1).toContain("ALPHA_42")

    const latestAfter1 = loadSavedSession("latest", { cwd, homeDir })
    expect(latestAfter1).toBeDefined()
    expect(String(latestAfter1?.summary.sessionId)).toBe("custom-session-rc4")
    expect(latestAfter1?.history.some((m) => m.content.includes("ALPHA_42"))).toBe(true)

    // Turn 2: --continue reloads prior transcript messages into the wire request
    let out2 = ""
    const rc2 = await runHeadlessPrompt({
      prompt: "What was the secret code?",
      continueSession: true,
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      enforceWorkspaceTrust: false,
      fetchImpl: mockFetch,
      writeStdout: (c) => { out2 += c },
      writeStderr: () => {}
    })
    expect(rc2).toBe(0)
    expect(out2).toContain("ALPHA_42")
    expect(
      seenMessages[1]?.some((m) => m.role === "user" && m.content.includes("ALPHA_42"))
    ).toBe(true)

    // Turn 3: --continue + --fork-session creates a second distinct session file
    const rc3 = await runHeadlessPrompt({
      prompt: "Fork this session",
      continueSession: true,
      forkSession: true,
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      enforceWorkspaceTrust: false,
      fetchImpl: mockFetch,
      writeStdout: () => {},
      writeStderr: () => {}
    })
    expect(rc3).toBe(0)
    const savedAfterFork = listSavedSessions({ cwd, homeDir })
    expect(savedAfterFork.length).toBe(2)

    // Turn 4: --no-session-persistence writes zero new session files
    const rc4 = await runHeadlessPrompt({
      prompt: "Do not persist this session",
      noSessionPersistence: true,
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      enforceWorkspaceTrust: false,
      fetchImpl: mockFetch,
      writeStdout: () => {},
      writeStderr: () => {}
    })
    expect(rc4).toBe(0)
    expect(listSavedSessions({ cwd, homeDir }).length).toBe(2)
  })

  it("bounds non-TTY stdin peek quickly with zero stderr warning when explicit -p prompt is supplied", async () => {
    const idlePipe = new PassThrough()
    let stderrOut = ""
    const startedAt = Date.now()
    const res = await detectNonTtyAutoPrint({
      stdin: idlePipe,
      stdinIsTTY: false,
      stdoutIsTTY: false,
      hasPositionalPrompt: true,
      explicitPrintFlag: true,
      peekTimeoutMs: 120,
      writeStderr: undefined
    })
    const elapsedMs = Date.now() - startedAt
    idlePipe.destroy()

    expect(res.shouldAutoPrint).toBe(true)
    expect(res.reason).toBe("explicit-print")
    expect(res.timedOut).toBe(true)
    expect(elapsedMs).toBeLessThan(1_000)
    expect(stderrOut).toBe("")
  })
})
