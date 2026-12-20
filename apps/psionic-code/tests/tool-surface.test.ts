import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"
import {
  LEAN_CORE_TOOL_NAMES,
  buildHeadlessSystemPrompt,
  discoverSubdirectoryGotchas
} from "../src/systemone/toolSurface.ts"

const tempDirs: Array<string> = []
const servers: Array<http.Server> = []

function makeGotchaRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gotcha-"))
  tempDirs.push(dir)
  fs.mkdirSync(path.join(dir, "packages", "billing"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "packages", "billing", "invoice.ts"),
    "export function settleInvoiceUsd(cents: number): number { return cents }\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "packages", "billing", "gotchas.md"),
    "NEVER round USD credits with floating-point division; always keep integer cents.\n",
    "utf8"
  )
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
  return dir
}

function startMockDecisionServer(
  onQuestion: (key: string, instructions: string) => number
): Promise<string> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, status: "ok", backend: "metal" }))
        return
      }
      if (req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, decision: true }))
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          readonly questions: Record<string, { readonly instructions: string }>
        }
        const answers: Record<string, unknown> = {}
        for (const [k, q] of Object.entries(body.questions)) {
          const p = onQuestion(k, q.instructions)
          answers[k] = {
            type: "noul",
            noul: p,
            confidence: Math.max(p, 1 - p),
            probabilities: { false: 1 - p, true: p }
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
            answers,
            layout: "state_sees_no_questions",
            latency_ms: 19
          })
        )
      })
    })
    servers.push(server)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await new Promise<void>((r) => s.close(() => r()))
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("SO-04 Lean 6-Tool Surface, Dynamic MCP Selection & Compaction-Immune Gotchas", () => {
  it("defaults to lean 6-tool wire surface, dynamically attaches matching MCP tools via Nemotron, and pins subdirectory gotchas.md", async () => {
    const repo = makeGotchaRepo()
    const decisionUrl = await startMockDecisionServer((_k, instructions) => {
      if (instructions.includes("mcp__stripe__list_invoices")) return 0.94
      if (instructions.includes("invoice.ts")) return 0.92
      if (instructions.includes("gotchas.md")) return 0.96
      return 0.05
    })

    const mcpTool: WorkspaceTool = {
      name: "mcp__stripe__list_invoices",
      description: "List Stripe invoices for a customer account",
      origin: "builtin",
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      parameters: { type: "object", properties: {}, required: [] },
      summarizeArgs: () => "{}",
      executeRaw: () => Effect.succeed({ ok: true, content: "[]", preview: "0 invoices" })
    }

    const seenToolNames: Array<ReadonlyArray<string>> = []
    const seenSystemPrompts: Array<string> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
      }
      seenToolNames.push((body.tools ?? []).map((t) => t.function.name))
      seenSystemPrompts.push(body.messages?.find((m) => m.role === "system")?.content ?? "")
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Checked." }, finish_reason: "stop" }] })}`,
        "data: [DONE]",
        ""
      ].join("\n\n")
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    }

    const ep: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4"
    }
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gotcha-home-"))
    tempDirs.push(homeDir)
    const session = new ChatSession(ep, undefined, [], "local", undefined, undefined, repo, undefined, {
      homeDir,
      persistGoal: false,
      decisionSettings: { enabled: true, explicitBaseUrl: decisionUrl }
    })
    session.setDynamicTools([mcpTool])

    expect(session.getToolSurfaceMode()).toBe("lean")
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Inspect settleInvoiceUsd in packages/billing/invoice.ts and check Stripe invoices", {
          fetchImpl: mockFetch
        })
      )
    )

    // Wire tools include core 6 + dynamically selected mcp__stripe__list_invoices (not all 15+ tools!)
    const wireSet = new Set(seenToolNames[0] ?? [])
    for (const core of LEAN_CORE_TOOL_NAMES) {
      expect(wireSet.has(core)).toBe(true)
    }
    expect(wireSet.has("mcp__stripe__list_invoices")).toBe(true)
    expect(wireSet.has("webfetch")).toBe(false)
    expect(session.getDecisionReceipts().some((r) => r.kind === "tool_select")).toBe(true)

    // Subdirectory gotchas.md discovered & pinned after dynamic boundary, with sentinel stripped on wire
    expect(seenSystemPrompts[0]).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(seenSystemPrompts[0]).toContain("<compaction_immune_gotchas>")
    expect(seenSystemPrompts[0]).toContain("NEVER round USD credits")
    expect(session.getPinnedGotchas().length).toBe(1)

    // Switching /tools all exposes full active tool pool
    const toggleAll = session.handleInput("/tools all")
    expect(toggleAll.kind).toBe("output")
    expect(session.getToolSurfaceMode()).toBe("all")

    // Compaction preserves pinnedGotchas on subsequent turns!
    session.applyCompaction({
      compactedMessages: [{ role: "user", content: "[Compacted session summary]" }],
      summary: "Compacted",
      beforeMessages: 2,
      afterMessages: 1,
      beforeTokens: 200,
      afterTokens: 20,
      usedModel: false
    })
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Continue billing fix", { fetchImpl: mockFetch }))
    )
    expect(seenSystemPrompts[1]).toContain("<compaction_immune_gotchas>")
    expect(seenSystemPrompts[1]).toContain("NEVER round USD credits")
  })

  it("discovers gotchas.md strictly inside repo root and trims headless system prompt", () => {
    const repo = makeGotchaRepo()
    const gotchas = discoverSubdirectoryGotchas(repo, ["packages/billing/invoice.ts"])
    expect(gotchas.map((g) => g.relativePath)).toEqual([path.join("packages", "billing", "gotchas.md")])

    const headlessPrompt = buildHeadlessSystemPrompt(repo, {
      model: "local/pq4a",
      provider: "psionic-pq4a",
      mode: "local"
    })
    expect(headlessPrompt).toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(headlessPrompt).toContain("headless CLI mode")
    expect(headlessPrompt.length).toBeLessThan(1200)
  })
})
