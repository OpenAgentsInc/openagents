import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  computeCompactionPrefixDigest
} from "../src/chat/speculativeCompaction.ts"
import {
  MEMORY_GENESIS_HASH,
  resolveProjectMemoryHash
} from "../src/chat/memoryStore.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  splitSystemPromptAtDynamicBoundary,
  type ChatEndpoint,
  type ChatMessage
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  GET_DYNAMIC_TOOLS_NAME,
  LEAN_CORE_TOOL_NAMES
} from "../src/systemone/toolSurface.ts"
import {
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME,
  isCodeModeEnvEnabled
} from "../src/tools/executeBatchTool.ts"
import { READ_PDF_TOOL_NAME } from "@openagentsinc/agent/tools/readPdf.ts"
import { installDefaultFirstPartyPlugin } from "../src/plugins/defaultCatalog.ts"
import {
  DEFAULT_WEBSEARCH_PREFERRED_ORDER,
  DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS,
  WEBSEARCH_TOOL_NAME,
  type WebSearchProviderAdapter
} from "../src/tools/webSearchTool.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeGitRepo(prefix = "psionic-p1-repo-"): string {
  const dir = makeTempDir(prefix)
  fs.writeFileSync(path.join(dir, "alpha.txt"), "ALPHA_CONTENT_LINE\n", "utf8")
  fs.writeFileSync(path.join(dir, "beta.txt"), "BETA_CONTENT_LINE\n", "utf8")
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
  return dir
}

/**
 * Builds a standards-compliant minimal 2-page PDF with distinct text on Page 1 and Page 2.
 */
function buildMinimalTwoPagePdf(): Buffer {
  const page1Stream = Buffer.from(
    "BT\n/F1 14 Tf\n72 720 Td\n(Page One Alpha Specification) Tj\nET\n",
    "latin1"
  )
  const page2Stream = Buffer.from(
    "BT\n/F1 14 Tf\n72 720 Td\n(Page Two Beta Architecture Notes) Tj\n0 -24 Td\n(Target Token: PSIONIC_PDF_OK) Tj\nET\n",
    "latin1"
  )
  const objects: Array<{ readonly id: number; readonly body: Buffer }> = [
    { id: 1, body: Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1") },
    { id: 2, body: Buffer.from("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", "latin1") },
    {
      id: 3,
      body: Buffer.from(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
        "latin1"
      )
    },
    {
      id: 4,
      body: Buffer.from(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
        "latin1"
      )
    },
    {
      id: 5,
      body: Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "latin1")
    },
    {
      id: 6,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${page1Stream.byteLength} >>\nstream\n`, "latin1"),
        page1Stream,
        Buffer.from("endstream", "latin1")
      ])
    },
    {
      id: 7,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${page2Stream.byteLength} >>\nstream\n`, "latin1"),
        page2Stream,
        Buffer.from("endstream", "latin1")
      ])
    }
  ]

  const chunks: Array<Buffer> = [Buffer.from("%PDF-1.4\n", "latin1")]
  const offsets: Array<number> = [0]
  let offset = chunks[0]!.byteLength
  for (const obj of objects) {
    offsets.push(offset)
    const head = Buffer.from(`${obj.id} 0 obj\n`, "latin1")
    const tail = Buffer.from("\nendobj\n", "latin1")
    chunks.push(head, obj.body, tail)
    offset += head.byteLength + obj.body.byteLength + tail.byteLength
  }
  const xrefStart = offset
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n"]
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]!).padStart(10, "0")} 00000 n \n`)
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  chunks.push(Buffer.from(xrefLines.join("") + trailer, "latin1"))
  return Buffer.concat(chunks)
}

function makeSseTextResponse(text: string): Response {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}`,
    "data: [DONE]",
    ""
  ].join("\n\n")
  return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
}

function makeSseToolCallResponse(
  calls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly arguments: string }>
): Response {
  const sse = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: calls.map((c, index) => ({
              index,
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: c.arguments }
            }))
          },
          finish_reason: "tool_calls"
        }
      ]
    })}`,
    "data: [DONE]",
    ""
  ].join("\n\n")
  return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
}

const TEST_ENDPOINT: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "openai/gpt-5.4"
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #14753 — P1 Agent Capability Wiring in Psionic Code", () => {
  describe("1. Background Speculative Compaction", () => {
    it("starts asynchronously past 0.78 and swaps in atomically at 0.91 with zero extra summary LLM calls when prefix matches", async () => {
      expect(DEFAULT_SPECULATIVE_START_RATIO).toBe(0.78)
      expect(DEFAULT_SPECULATIVE_PERSIST_RATIO).toBe(0.91)

      const memDir = makeTempDir("psionic-spec-mem-")
      let summarizeCalls = 0
      const session = new ChatSession(
        TEST_ENDPOINT,
        `Static cacheable prefix.\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nDynamic runtime info.`,
        [],
        "local",
        undefined,
        [],
        "/tmp",
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          toolsFilter: [],
          contextWindowTokens: 1_000,
          decisionSettings: { enabled: false },
          speculativeCompaction: {
            enabled: true,
            summarizeAsync: async ({ compactableMessages }) => {
              summarizeCalls += 1
              return `SPECULATIVE_SUMMARY_V1 (${compactableMessages.length} msgs)`
            }
          }
        }
      )

      // Seed history at ~700 tokens (below 0.78 of 1000)
      const initialHistory: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "U1 ".repeat(350) }, // ~266 tok
        { role: "assistant", content: "A1 ".repeat(350) }, // ~266 tok
        { role: "user", content: "U2 ".repeat(180) }, // ~139 tok
        { role: "assistant", content: "A2 ".repeat(100) } // ~79 tok
      ]
      session.applyCompaction({
        compactedMessages: initialHistory,
        summary: "seed",
        beforeMessages: 4,
        afterMessages: 4,
        beforeTokens: 750,
        afterTokens: 750,
        usedModel: false
      })

      const seenRequests: Array<{ readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }> }> = []
      const mockFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        seenRequests.push(body)
        return makeSseTextResponse("Short ack.")
      }

      // Turn 1 pushes utilization to ~0.82 (between 0.78 and 0.91) -> starts background speculative compaction!
      const turn1Events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("T1 ".repeat(65), { fetchImpl: mockFetch })
          )
        )
      )
      expect(
        turn1Events.some((e) => e._tag === "SystemOneNotice" && e.component === "auto_compact")
      ).toBe(false)
      expect(seenRequests).toHaveLength(1)

      // Wait for background speculative summary to finish
      const snap = await session.waitForSpeculativeCompaction()
      expect(snap).not.toBeNull()
      expect(snap?.baseSummary).toContain("SPECULATIVE_SUMMARY_V1")
      expect(summarizeCalls).toBe(1)

      // Static system prompt & history prefix are untouched before 0.91 cutover
      const expectedDigest = computeCompactionPrefixDigest(
        session.getHistory(),
        snap!.snapshotCount
      )
      expect(snap!.snapshotPrefixDigest).toBe(expectedDigest)

      // Turn 2 pushes utilization past 0.91 -> atomic swap-in with ZERO extra summary LLM calls!
      const turn2Prompt = "TAIL_DYNAMIC_USER_PROMPT " + "T2 ".repeat(160)
      const turn2Events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn(turn2Prompt, { fetchImpl: mockFetch }))
        )
      )

      const cutoverNotice = turn2Events.find(
        (e) => e._tag === "SystemOneNotice" && e.component === "auto_compact"
      )
      expect(cutoverNotice).toBeDefined()
      if (cutoverNotice && cutoverNotice._tag === "SystemOneNotice") {
        expect(cutoverNotice.summary).toContain("Speculative compaction cutover")
      }
      // Exactly 1 additional fetch (the Turn 2 model call itself — NO synchronous summary LLM call!)
      expect(seenRequests).toHaveLength(2)
      expect(summarizeCalls).toBe(1)

      // Verify prompt-cache invariants: static system prompt untouched, speculative summary spliced, tail preserved!
      const turn2Msgs = seenRequests[1]!.messages
      expect(turn2Msgs[0]?.role).toBe("system")
      expect(turn2Msgs[0]?.content).toContain("Static cacheable prefix.")
      expect(turn2Msgs[1]?.content).toContain("SPECULATIVE_SUMMARY_V1")
      expect(turn2Msgs.some((m) => m.content.includes("TAIL_DYNAMIC_USER_PROMPT"))).toBe(true)
    })

    it("invalidates stale speculative snapshot cleanly when history prefix diverges and falls back to normal compaction", async () => {
      const memDir = makeTempDir("psionic-spec-diverge-")
      const session = new ChatSession(
        TEST_ENDPOINT,
        "Static sys.",
        [],
        "local",
        undefined,
        [],
        "/tmp",
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          toolsFilter: [],
          contextWindowTokens: 1_000,
          decisionSettings: { enabled: false },
          speculativeCompaction: {
            enabled: true,
            summarizeAsync: async () => "STALE_SPECULATIVE_SUMMARY_MUST_NOT_BE_USED"
          }
        }
      )

      const controller = session.getSpeculativeCompactionController()
      const origMessages: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "Original prefix A ".repeat(120) },
        { role: "assistant", content: "Original reply A ".repeat(120) },
        { role: "user", content: "Original prefix B ".repeat(120) },
        { role: "assistant", content: "Original reply B ".repeat(120) }
      ]
      // Trigger background snapshot at 0.80 ratio
      const started = controller.evaluateStep({
        sessionId: session.getSessionId(),
        historyMessages: origMessages,
        estimatedPromptTokens: 820,
        contextWindowTokens: 1_000,
        cwd: "/tmp"
      })
      expect(started.action).toBe("started_background")
      const snap = await session.waitForSpeculativeCompaction()
      expect(snap?.baseSummary).toContain("STALE_SPECULATIVE_SUMMARY_MUST_NOT_BE_USED")

      // Mutate message[0] so the prefix digest diverges!
      const divergedMessages: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "REWRITTEN prefix A ".repeat(120) },
        ...origMessages.slice(1),
        { role: "user", content: "Tail message pushing past 0.91 ".repeat(80) }
      ]

      const checkOutcome = controller.evaluateStep({
        sessionId: session.getSessionId(),
        historyMessages: divergedMessages,
        estimatedPromptTokens: 960,
        contextWindowTokens: 1_000,
        cwd: "/tmp"
      })
      expect(checkOutcome.action).toBe("discarded_stale")
      expect(controller.diagnostics.speculativeCompactionsDiscarded).toBe(1)
      expect(session.getSpeculativeCompactionSnapshot()).toBeUndefined()

      // Verify session falls back to normal auto_compact on diverged history past 0.91
      session.applyCompaction({
        compactedMessages: divergedMessages,
        summary: "seed-diverged",
        beforeMessages: divergedMessages.length,
        afterMessages: divergedMessages.length,
        beforeTokens: 960,
        afterTokens: 960,
        usedModel: false
      })
      const seenBodies: Array<string> = []
      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Continue after divergence", {
              fetchImpl: async (_url, init) => {
                seenBodies.push(String(init?.body ?? ""))
                return makeSseTextResponse("Normal fallback reply.")
              }
            })
          )
        )
      )
      expect(
        events.some((e) => e._tag === "SystemOneNotice" && e.component === "auto_compact")
      ).toBe(true)
      expect(seenBodies.join("\n")).not.toContain("STALE_SPECULATIVE_SUMMARY_MUST_NOT_BE_USED")
    })
  })

  describe("2. Persistent Verified Memory & /memory Command", () => {
    it("persists hash-chained user/project JSONL ledgers, survives across sessions, forgets via zero-overwrite, and injects below dynamic boundary", () => {
      const repo = makeGitRepo("psionic-mem-repo-")
      const memoryDir = makeTempDir("psionic-mem-dir-")
      const expectedProjectHash = resolveProjectMemoryHash(repo)

      // Session 1: check static prompt before any facts
      const session1 = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [],
        repo,
        undefined,
        {
          homeDir: memoryDir,
          enableSubagents: false,
          memoryDir,
          decisionSettings: { enabled: false }
        }
      )
      const baselineSplit = splitSystemPromptAtDynamicBoundary(session1.getResolvedSystemPrompt())
      expect(baselineSplit.staticPart).not.toContain("<verified_memory>")
      expect(baselineSplit.dynamicPart).not.toContain("<verified_memory>")

      // Remember user & project facts via /memory slash command
      const rUser = session1.handleInput("/memory remember user editor=neovim")
      expect(rUser.kind).toBe("output")
      if (rUser.kind === "output") expect(rUser.text).toContain("Remembered [user] editor (v1)")

      const rProj = session1.handleInput("/memory remember project test_cmd=pnpm test")
      expect(rProj.kind).toBe("output")
      if (rProj.kind === "output") expect(rProj.text).toContain("Remembered [project] test_cmd (v1)")

      // Revise project fact
      const rRev = session1.handleInput(
        "/memory revise project test_cmd=pnpm vitest --maxWorkers=1 --reason update"
      )
      expect(rRev.kind).toBe("output")
      if (rRev.kind === "output") expect(rRev.text).toContain("Revised [project] test_cmd (v2)")

      // Remember and forget an ephemeral secret-free note (cryptographic zero-overwrite)
      session1.handleInput("/memory remember project temp_note=ephemeral_marker_xyz")
      const rForget = session1.handleInput("/memory forget project temp_note")
      expect(rForget.kind).toBe("output")
      if (rForget.kind === "output") expect(rForget.text).toContain("Forgot [project] temp_note")

      // Verify on-disk JSONL files and genesis hash chain
      const userLogPath = path.join(memoryDir, "user.jsonl")
      const projectLogPath = path.join(memoryDir, `${expectedProjectHash}.jsonl`)
      expect(fs.existsSync(userLogPath)).toBe(true)
      expect(fs.existsSync(projectLogPath)).toBe(true)

      const firstUserEvent = JSON.parse(
        fs.readFileSync(userLogPath, "utf8").trim().split("\n")[0]!
      ) as { readonly prevHash: string; readonly hash: string }
      expect(firstUserEvent.prevHash).toBe(MEMORY_GENESIS_HASH)
      expect(firstUserEvent.hash).toHaveLength(64)

      // Forgotten plaintext must be scrubbed from disk!
      const projectRaw = fs.readFileSync(projectLogPath, "utf8")
      expect(projectRaw).not.toContain("ephemeral_marker_xyz")

      // Session 2: fresh ChatSession instance reloads and hash-verifies facts on startup
      const session2 = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [],
        repo,
        undefined,
        {
          homeDir: memoryDir,
          enableSubagents: false,
          memoryDir,
          decisionSettings: { enabled: false }
        }
      )

      const verifyOut = session2.handleInput("/memory verify")
      expect(verifyOut.kind).toBe("output")
      if (verifyOut.kind === "output") {
        expect(verifyOut.text).toContain("Verified memory hash-chain check: OK")
        expect(verifyOut.text).toContain("Active facts: 2")
      }

      const listOut = session2.handleInput("/memory list")
      expect(listOut.kind).toBe("output")
      if (listOut.kind === "output") {
        expect(listOut.text).toContain("[user] editor (v1) = neovim")
        expect(listOut.text).toContain("[project] test_cmd (v2) = pnpm vitest --maxWorkers=1")
        expect(listOut.text).not.toContain("temp_note")
      }

      // Prompt-cache invariant: static prefix is BYTE-IDENTICAL; verified memory is strictly in dynamicPart!
      const session2Split = splitSystemPromptAtDynamicBoundary(session2.getResolvedSystemPrompt())
      expect(session2Split.staticPart).toBe(baselineSplit.staticPart)
      expect(session2Split.staticPart).not.toContain("<verified_memory>")
      expect(session2Split.dynamicPart).toContain("<verified_memory>")
      expect(session2Split.dynamicPart).toContain("editor (v1): neovim")
      expect(session2Split.dynamicPart).toContain("test_cmd (v2): pnpm vitest --maxWorkers=1")

      // Session 3: tamper user.jsonl -> fail-closed verification refuses tampered facts
      const tampered = fs.readFileSync(userLogPath, "utf8").replace("neovim", "evilvim")
      fs.writeFileSync(userLogPath, tampered, "utf8")

      const session3 = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [],
        repo,
        undefined,
        {
          homeDir: memoryDir,
          enableSubagents: false,
          memoryDir,
          decisionSettings: { enabled: false }
        }
      )
      const tamperedVerify = session3.handleInput("/memory verify")
      expect(tamperedVerify.kind).toBe("output")
      if (tamperedVerify.kind === "output") {
        expect(tamperedVerify.text).toContain("Verified memory hash-chain check: FAILED")
        expect(tamperedVerify.text).toContain("user (user.jsonl): FAILED at seq 1")
      }
      expect(session3.getResolvedSystemPrompt()).not.toContain("evilvim")
      expect(session3.getResolvedSystemPrompt()).toContain("test_cmd (v2)")
    })
  })

  describe("3. read_pdf and websearch Tool Registration", () => {
    it("reads a minimal valid 2-page PDF with page range, search, and enforces size limits while keeping core wire schema lean", async () => {
      const dir = makeTempDir("psionic-pdf-")
      const homeDir = makeTempDir("psionic-pdf-home-")
      const memDir = makeTempDir("psionic-pdf-mem-")
      installDefaultFirstPartyPlugin("psionic/oa-pdf", { homeDir })
      const pdfPath = path.join(dir, "spec.pdf")
      const pdfBytes = buildMinimalTwoPagePdf()
      fs.writeFileSync(pdfPath, pdfBytes)

      expect(LEAN_CORE_TOOL_NAMES).not.toContain(READ_PDF_TOOL_NAME)
      expect(LEAN_CORE_TOOL_NAMES).not.toContain(WEBSEARCH_TOOL_NAME)

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        dir,
        undefined,
        {
          homeDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          decisionSettings: { enabled: false }
        }
      )

      const pdfTool = session.getTools().find((t) => t.name === READ_PDF_TOOL_NAME)
      expect(pdfTool).toBeDefined()
      expect(pdfTool?.readOnly).toBe(true)

      const ctx = {
        cwd: dir,
        sessionId: "test-pdf",
        agentId: "main",
        provider: "openagents"
      }

      // Page-range extraction: only page 2
      const page2Res = await Effect.runPromise(
        pdfTool!.executeRaw(JSON.stringify({ path: "spec.pdf", mode: "text", pages: "2" }), ctx)
      )
      expect(page2Res.ok).toBe(true)
      expect(page2Res.content).toContain("Page Two Beta Architecture Notes")
      expect(page2Res.content).toContain("PSIONIC_PDF_OK")
      expect(page2Res.content).not.toContain("Page One Alpha Specification")

      // Search mode
      const searchRes = await Effect.runPromise(
        pdfTool!.executeRaw(
          JSON.stringify({ path: "spec.pdf", mode: "search", query: "PSIONIC_PDF_OK" }),
          ctx
        )
      )
      expect(searchRes.ok).toBe(true)
      expect(searchRes.content).toContain("PSIONIC_PDF_OK")

      // Size limit enforcement
      const smallLimitSession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        dir,
        undefined,
        {
          homeDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          decisionSettings: { enabled: false },
          readPdfOptions: { maxFileBytes: 128 }
        }
      )
      const limitedPdfTool = smallLimitSession
        .getTools()
        .find((t) => t.name === READ_PDF_TOOL_NAME)!
      const tooBig = await Effect.runPromise(
        limitedPdfTool.executeRaw(JSON.stringify({ path: "spec.pdf" }), ctx)
      )
      expect(tooBig.ok).toBe(false)
      expect(tooBig.content).toContain("exceeds maximum allowed limit (128 bytes)")

      // Discoverable via get_dynamic_tools and callable via call_dynamic_tool when deferred tools are active
      const dummyMcp: WorkspaceTool = {
        name: "mcp__docs__ping",
        description: "Ping docs MCP",
        origin: "mcp",
        parameters: { type: "object", properties: {}, required: [] },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "",
        executeRaw: () => Effect.succeed({ ok: true, preview: "ok", content: "pong" })
      }
      session.setDynamicTools([dummyMcp])

      let round = 0
      const observedToolResults: Array<string> = []
      const mockFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        for (const msg of body.messages) {
          if (msg.role === "tool") observedToolResults.push(msg.content)
        }
        round += 1
        if (round === 1) {
          return makeSseToolCallResponse([
            {
              id: "call_get_dyn",
              name: GET_DYNAMIC_TOOLS_NAME,
              arguments: JSON.stringify({ query: "pdf" })
            }
          ])
        }
        if (round === 2) {
          return makeSseToolCallResponse([
            {
              id: "call_dyn_pdf",
              name: CALL_DYNAMIC_TOOL_NAME,
              arguments: JSON.stringify({
                name: READ_PDF_TOOL_NAME,
                arguments: { path: "spec.pdf", pages: "2" }
              })
            }
          ])
        }
        return makeSseTextResponse("Read PDF via deferred dynamic tool.")
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Inspect spec.pdf", { fetchImpl: mockFetch }))
      )
      expect(observedToolResults.some((c) => c.includes('"name": "read_pdf"'))).toBe(true)
      expect(observedToolResults.some((c) => c.includes("PSIONIC_PDF_OK"))).toBe(true)
    })

    it("runs websearch with mocked provider failover, cooldown tracking, and bounded timeout", async () => {
      expect(DEFAULT_WEBSEARCH_PREFERRED_ORDER).toEqual([
        "exa",
        "parallel",
        "tavily",
        "tinyfish",
        "firecrawl"
      ])
      expect(DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS).toBe(15_000)

      const memDir = makeTempDir("psionic-ws-mem-")
      const calls: Array<string> = []
      let fakeNow = 1_700_000_000_000

      const providers: ReadonlyArray<WebSearchProviderAdapter> = [
        {
          id: "exa",
          query: async () => {
            calls.push("exa")
            const err = new Error("Rate limited") as Error & {
              response: { status: number; headers: Record<string, string> }
            }
            err.response = { status: 429, headers: { "retry-after": "60" } }
            throw err
          }
        },
        {
          id: "parallel",
          query: async ({ query }) => {
            calls.push("parallel")
            return [
              {
                title: `Result for ${query}`,
                url: "https://openagents.com/docs",
                snippet: "Fallback provider succeeded cleanly."
              }
            ]
          }
        }
      ]

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        "/tmp",
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          headless: true,
          decisionSettings: { enabled: false },
          webSearchOptions: {
            providers,
            env: {},
            now: () => fakeNow
          }
        }
      )

      const wsTool = session.getTools().find((t) => t.name === WEBSEARCH_TOOL_NAME)!
      expect(wsTool).toBeDefined()
      const ctx = { cwd: "/tmp", sessionId: "ws-1", agentId: "main" }

      // Call 1: exa 429s -> falls back to parallel
      const res1 = await Effect.runPromise(
        wsTool.executeRaw(JSON.stringify({ query: "Effect v4 release" }), ctx)
      )
      expect(res1.ok).toBe(true)
      expect(res1.content).toContain("provider: parallel")
      expect(res1.content).toContain("Fallback provider succeeded cleanly.")
      expect(calls).toEqual(["exa", "parallel"])

      // Call 2 (within cooldown window): skips cooling exa and hits parallel directly!
      fakeNow += 5_000
      const res2 = await Effect.runPromise(
        wsTool.executeRaw(JSON.stringify({ query: "Psionic Metal kernels" }), ctx)
      )
      expect(res2.ok).toBe(true)
      expect(calls).toEqual(["exa", "parallel", "parallel"])

      // Bounded timeout test: hanging provider is aborted promptly within attemptTimeoutMs / totalBudgetMs
      const hangingProviders: ReadonlyArray<WebSearchProviderAdapter> = [
        {
          id: "exa",
          query: async ({ signal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
            })
        }
      ]
      const timeoutSession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        "/tmp",
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          decisionSettings: { enabled: false },
          webSearchOptions: {
            providers: hangingProviders,
            attemptTimeoutMs: 50,
            totalBudgetMs: 90,
            env: {}
          }
        }
      )
      const timeoutTool = timeoutSession.getTools().find((t) => t.name === WEBSEARCH_TOOL_NAME)!
      const t0 = Date.now()
      const timeoutRes = await Effect.runPromise(
        timeoutTool.executeRaw(JSON.stringify({ query: "slow query" }), ctx)
      )
      const elapsedMs = Date.now() - t0
      expect(timeoutRes.ok).toBe(false)
      expect(timeoutRes.content).toContain("timed out")
      expect(elapsedMs).toBeLessThan(1_500)
    })
  })

  describe("4. Opt-In Programmatic execute_batch (Code Mode) & Security Gate", () => {
    it("is disabled by default, toggles cleanly via option / env / /codemode, and runs multi-tool read batches", async () => {
      expect(EXECUTE_BATCH_MAX_TOOL_CALLS).toBe(64)
      expect(EXECUTE_BATCH_SPILL_BUDGET.thresholdChars).toBe(12_000)
      expect(isCodeModeEnvEnabled({ OA_ENABLE_CODE_MODE: "1" })).toBe(true)
      expect(isCodeModeEnvEnabled({ OA_ENABLE_CODE_MODE: "0" })).toBe(false)

      const repo = makeGitRepo("psionic-batch-read-")
      const memDir = makeTempDir("psionic-batch-mem-")

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repo,
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          enableCodeMode: false,
          decisionSettings: { enabled: false }
        }
      )

      // Disabled by default
      expect(session.isCodeModeEnabled()).toBe(false)
      expect(session.getTools().some((t) => t.name === EXECUTE_BATCH_TOOL_NAME)).toBe(false)

      // Toggle on via /codemode on
      const enabledOut = session.handleInput("/codemode on")
      expect(enabledOut.kind).toBe("output")
      expect(session.isCodeModeEnabled()).toBe(true)
      expect(session.getTools().some((t) => t.name === EXECUTE_BATCH_TOOL_NAME)).toBe(true)

      // Run a real multi-tool batch script via ChatSession.streamTurn
      let round = 0
      const toolResultContents: Array<string> = []
      const batchCode = [
        'const [a, b, files] = await Promise.all([',
        '  tools.read({ filePath: "alpha.txt" }),',
        '  tools.read({ filePath: "beta.txt" }),',
        '  tools.glob({ pattern: "*.txt" })',
        "]);",
        'return { hasAlpha: a.includes("ALPHA_CONTENT_LINE"), hasBeta: b.includes("BETA_CONTENT_LINE"), files };'
      ].join("\n")

      const mockFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        for (const msg of body.messages) {
          if (msg.role === "tool") toolResultContents.push(msg.content)
        }
        round += 1
        if (round === 1) {
          return makeSseToolCallResponse([
            {
              id: "call_batch_1",
              name: EXECUTE_BATCH_TOOL_NAME,
              arguments: JSON.stringify({ code: batchCode })
            }
          ])
        }
        return makeSseTextResponse("Batch completed.")
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Run read batch", { fetchImpl: mockFetch }))
      )
      expect(toolResultContents.some((c) => c.includes('"hasAlpha": true'))).toBe(true)
      expect(toolResultContents.some((c) => c.includes('"hasBeta": true'))).toBe(true)

      // Toggle off via /codemode off
      session.handleInput("/codemode off")
      expect(session.isCodeModeEnabled()).toBe(false)
      expect(session.getTools().some((t) => t.name === EXECUTE_BATCH_TOOL_NAME)).toBe(false)
    })

    it("enforces full permission gate on inner tools: blocks write/bash in dontAsk mode, allows read, prompts in ask mode, honors deny rules", async () => {
      const repo = makeGitRepo("psionic-batch-perm-")
      const memDir = makeTempDir("psionic-batch-perm-mem-")

      // 1. DONT_ASK MODE: read-only inner call allowed; mutating write & bash strictly BLOCKED!
      const strictSession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repo,
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          enableCodeMode: true,
          permissionMode: "dontAsk",
          decisionSettings: { enabled: false }
        }
      )

      const runBatchTurn = async (
        session: ChatSession,
        code: string,
        onApprovalRequest?: Parameters<ChatSession["streamTurn"]>[1] extends infer O
          ? O extends { readonly onApprovalRequest?: infer H }
            ? H
            : never
          : never
      ): Promise<ReadonlyArray<string>> => {
        let round = 0
        const results: Array<string> = []
        await Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Execute batch", {
              onApprovalRequest,
              fetchImpl: async (_url, init) => {
                const body = JSON.parse(String(init?.body ?? "{}")) as {
                  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
                }
                for (const m of body.messages) {
                  if (m.role === "tool") results.push(m.content)
                }
                round += 1
                if (round === 1) {
                  return makeSseToolCallResponse([
                    {
                      id: `batch_${Date.now()}_${Math.random()}`,
                      name: EXECUTE_BATCH_TOOL_NAME,
                      arguments: JSON.stringify({ code })
                    }
                  ])
                }
                return makeSseTextResponse("Done.")
              }
            })
          )
        )
        return results
      }

      // dontAsk mode allows read-only inner call
      const strictReadResults = await runBatchTurn(
        strictSession,
        'const txt = await tools.read({ filePath: "alpha.txt" }); return { ok: txt.includes("ALPHA_CONTENT_LINE") };'
      )
      expect(strictReadResults.some((r) => r.includes('"ok": true'))).toBe(true)

      // dontAsk mode BLOCKS inner write
      const strictWriteResults = await runBatchTurn(
        strictSession,
        'await tools.write({ filePath: "blocked.txt", content: "should not exist" }); return "wrote";'
      )
      expect(strictWriteResults.some((r) => r.includes("dontAsk mode"))).toBe(true)
      expect(fs.existsSync(path.join(repo, "blocked.txt"))).toBe(false)

      // dontAsk mode BLOCKS inner bash
      const strictBashResults = await runBatchTurn(
        strictSession,
        'await tools.bash({ command: "touch bash_blocked.txt" }); return "ran";'
      )
      expect(strictBashResults.some((r) => r.includes("dontAsk mode"))).toBe(true)
      expect(fs.existsSync(path.join(repo, "bash_blocked.txt"))).toBe(false)

      // 2. ASK MODE: inner write triggers onApprovalRequest; deny blocks write, allow permits write!
      const askSession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repo,
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          enableCodeMode: true,
          permissionMode: "ask",
          decisionSettings: { enabled: false }
        }
      )

      const promptedTools: Array<string> = []
      const askDeniedResults = await runBatchTurn(
        askSession,
        'await tools.write({ filePath: "ask_denied.txt", content: "nope" }); return "ok";',
        async (req) => {
          promptedTools.push(req.toolName)
          return "deny"
        }
      )
      expect(promptedTools).toEqual(["write"])
      expect(askDeniedResults.some((r) => r.includes("User denied execution"))).toBe(true)
      expect(fs.existsSync(path.join(repo, "ask_denied.txt"))).toBe(false)

      const askAllowedResults = await runBatchTurn(
        askSession,
        'await tools.write({ filePath: "ask_allowed.txt", content: "approved!" }); return "wrote_ok";',
        async (req) => {
          promptedTools.push(req.toolName)
          return "allow"
        }
      )
      expect(promptedTools).toEqual(["write", "write"])
      expect(askAllowedResults.some((r) => r.includes("wrote_ok"))).toBe(true)
      expect(fs.readFileSync(path.join(repo, "ask_allowed.txt"), "utf8")).toBe("approved!")

      // 3. EXPLICIT DENY RULES: blocks inner bash even in auto mode!
      const denySession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repo,
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          enableCodeMode: true,
          permissionMode: "auto",
          permissionRules: [
            { toolName: "bash", behavior: "deny", source: "policy" }
          ],
          decisionSettings: { enabled: false }
        }
      )
      const denyResults = await runBatchTurn(
        denySession,
        'await tools.bash({ command: "echo hi" }); return "ran";'
      )
      // Blanket deny rule strips `bash` from the tool pool so it cannot execute inside batch
      expect(denyResults.some((r) => r.includes('"ran"'))).toBe(false)
      expect(denyResults.length).toBeGreaterThan(0)

      // Pattern-scoped deny rule keeps `bash` registered and blocks matching inner invocations
      const patternDenySession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repo,
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          enableCodeMode: true,
          permissionMode: "auto",
          permissionRules: [
            { toolName: "bash", pattern: "echo *", behavior: "deny", source: "policy" }
          ],
          decisionSettings: { enabled: false }
        }
      )
      const patternDenyResults = await runBatchTurn(
        patternDenySession,
        'await tools.bash({ command: "echo hi" }); return "ran";'
      )
      expect(patternDenyResults.some((r) => r.includes("policy deny rule"))).toBe(true)
      expect(patternDenyResults.some((r) => r.includes('"ran"'))).toBe(false)
    })

    it("enforces EXECUTE_BATCH_MAX_TOOL_CALLS, rejects forbidden host APIs/background, and spills oversized outputs using EXECUTE_BATCH_SPILL_BUDGET", async () => {
      const repo = makeGitRepo("psionic-batch-limits-")
      const memDir = makeTempDir("psionic-batch-limits-mem-")
      const spillDir = makeTempDir("psionic-batch-spill-")

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repo,
        undefined,
        {
          homeDir: memDir,
          enableSubagents: false,
          enableMemory: false,
          memoryDir: memDir,
          spillBaseTmpDir: spillDir,
          enableCodeMode: true,
          codeModeMaxToolCalls: 3,
          decisionSettings: { enabled: false }
        }
      )

      const batchTool = session.getTools().find((t) => t.name === EXECUTE_BATCH_TOOL_NAME)!
      const ctx = { cwd: repo, sessionId: "batch-limits", agentId: "main" }

      // Exceeding maxToolCalls (4 calls when cap is 3) fails cleanly
      const maxCallsRes = await Effect.runPromise(
        batchTool.executeRaw(
          JSON.stringify({
            code: [
              'for (let i = 0; i < 4; i++) {',
              '  await tools.read({ filePath: "alpha.txt" });',
              "}",
              'return "done";'
            ].join("\n")
          }),
          ctx
        )
      )
      expect(maxCallsRes.ok).toBe(false)
      expect(maxCallsRes.content.toLowerCase()).toMatch(/tool|limit|max|exceeded/)

      // Rejects forbidden Bun.* host global & background: true
      const bunRes = await Effect.runPromise(
        batchTool.executeRaw(JSON.stringify({ code: 'return await Bun.file("alpha.txt").text();' }), ctx)
      )
      expect(bunRes.ok).toBe(false)
      expect(bunRes.content).toContain("Bun.*")

      const bgRes = await Effect.runPromise(
        batchTool.executeRaw(JSON.stringify({ code: 'return 1;', background: true }), ctx)
      )
      expect(bgRes.ok).toBe(false)
      expect(bgRes.content).toContain("background: true")

      // Spill budget: > 12,000-char execute_batch return value is spilled to disk as <persisted-output>
      let round = 0
      const spilledToolOutputs: Array<string> = []
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Return large batch output", {
            fetchImpl: async (_url, init) => {
              const body = JSON.parse(String(init?.body ?? "{}")) as {
                readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
              }
              for (const m of body.messages) {
                if (m.role === "tool") spilledToolOutputs.push(m.content)
              }
              round += 1
              if (round === 1) {
                return makeSseToolCallResponse([
                  {
                    id: "batch_spill_1",
                    name: EXECUTE_BATCH_TOOL_NAME,
                    arguments: JSON.stringify({
                      code: 'return "X".repeat(15000);'
                    })
                  }
                ])
              }
              return makeSseTextResponse("Spilled cleanly.")
            }
          })
        )
      )

      expect(spilledToolOutputs.some((c) => c.includes("<persisted-output"))).toBe(true)
      expect(session.getContentReplacementState().has("batch_spill_1")).toBe(true)
      const spillRec = session.getContentReplacementState().get("batch_spill_1")!
      expect(spillRec.chars).toBeGreaterThan(EXECUTE_BATCH_SPILL_BUDGET.thresholdChars)
      expect(fs.existsSync(spillRec.path)).toBe(true)
    })
  })
})
