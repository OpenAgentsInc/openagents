import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { DEFAULT_DECISION_GATE_SETTINGS, DecisionAuditStore } from "../src/chat/decisionGate.ts"
import {
  ChatTurnEvent,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { clearActiveCliSettingsContext } from "../src/runtime/settingsCascade.ts"
import {
  buildTurnBriefing,
  extractPromptIdentifiers,
  runHostProbeBattery
} from "../src/systemone/turnBriefing.ts"

const tempDirs: Array<string> = []
const servers: Array<http.Server> = []

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-turn-briefing-"))
  tempDirs.push(dir)
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.mkdirSync(path.join(dir, ".agents", "skills", "auth-audit"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "src", "authToken.ts"),
    [
      "export function refreshAuthToken(token: string): string {",
      "  if (!token.startsWith('oa_')) throw new Error('invalid token')",
      "  return `${token}_v2`",
      "}"
    ].join("\n"),
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "src", "unrelatedMath.ts"),
    "export const add = (a: number, b: number): number => a + b\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, ".agents", "skills", "auth-audit", "SKILL.md"),
    [
      "---",
      "name: auth-audit",
      "description: Audit token refresh and auth flows safely",
      "---",
      "Always verify token prefix checks and never log raw tokens."
    ].join("\n"),
    "utf8"
  )
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir })
  return dir
}

function startDecisionServer(
  handler: (body: {
    readonly state: unknown
    readonly questions: Record<string, { readonly instructions: string }>
    readonly read_kwargs?: { readonly decision_attention_layout?: string }
  }) => Record<string, unknown>
): Promise<{ readonly baseUrl: string; readonly requests: Array<unknown> }> {
  return new Promise((resolve) => {
    const requests: Array<unknown> = []
    const server = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, status: "ok", backend: "metal" }))
        return
      }
      if (req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, decision: true, model_id: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16" }))
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          readonly state: unknown
          readonly questions: Record<string, { readonly instructions: string }>
          readonly read_kwargs?: { readonly decision_attention_layout?: string }
        }
        requests.push(parsed)
        const answers = handler(parsed)
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
            answers,
            layout: parsed.read_kwargs?.decision_attention_layout ?? "state_sees_no_questions",
            latency_ms: 42
          })
        )
      })
    })
    servers.push(server)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve({ baseUrl: `http://127.0.0.1:${port}`, requests })
    })
  })
}

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-turn-briefing-home-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  clearActiveCliSettingsContext()
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) {
      await new Promise<void>((r) => s.close(() => r()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("SO-02 Turn-1 Zero-LLM Host Probes & Packed Nemotron Briefing", () => {
  it("extracts technical identifiers and ranks matching files via zero-LLM host probes", async () => {
    const repo = makeTempRepo()
    const idents = extractPromptIdentifiers("Fix refreshAuthToken in src/authToken.ts so invalid prefixes fail cleanly")
    expect(idents).toContain("src/authToken.ts")
    expect(idents).toContain("refreshAuthToken")

    const snapshot = await Effect.runPromise(
      runHostProbeBattery(repo, "Fix refreshAuthToken in src/authToken.ts")
    )
    expect(snapshot.gitStatus.length).toBeGreaterThan(0)
    expect(snapshot.gitLog).toContain("initial")
    expect(snapshot.candidateFiles[0]).toBe("src/authToken.ts")
  })

  it("packs probes, files, and skills into ONE state_sees_no_questions read and records receipt", async () => {
    const repo = makeTempRepo()
    const srv = await startDecisionServer((body) => {
      const answers: Record<string, unknown> = {}
      for (const [k, q] of Object.entries(body.questions)) {
        const relevant =
          q.instructions.includes("authToken.ts") ||
          q.instructions.includes("auth-audit") ||
          q.instructions.includes("rg_seed")
        const p = relevant ? 0.93 : 0.08
        answers[k] = { type: "noul", noul: p, confidence: Math.max(p, 1 - p), probabilities: { false: 1 - p, true: p } }
      }
      return answers
    })

    const store = new DecisionAuditStore()
    const res = await Effect.runPromise(
      buildTurnBriefing(
        {
          baseUrl: srv.baseUrl,
          model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
          source: "explicit"
        },
        {
          cwd: repo,
          userPrompt: "Audit refreshAuthToken in src/authToken.ts",
          skills: [
            {
              name: "auth-audit",
              description: "Audit token refresh and auth flows safely",
              skillPath: path.join(repo, ".agents", "skills", "auth-audit", "SKILL.md"),
              scope: "workspace",
              sourceDir: ".agents/skills"
            }
          ]
        },
        { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true },
        store
      )
    )

    expect(srv.requests).toHaveLength(1)
    expect(res.fallback).toBe(false)
    expect(res.selectedFiles).toEqual(["src/authToken.ts"])
    expect(res.selectedSkills).toEqual(["auth-audit"])
    expect(res.briefingBlock).toContain("Preloaded File: src/authToken.ts")
    expect(res.briefingBlock).toContain("refreshAuthToken")
    expect(res.briefingBlock).toContain("Selected Skill: auth-audit")
    expect(res.notice).toContain("Decision-8B briefed")
    expect(res.notice).toContain("authToken.ts")

    const receipts = store.getReceipts()
    expect(receipts).toHaveLength(1)
    expect(receipts[0]?.kind).toBe("turn_briefing")
    expect(receipts[0]?.layout).toBe("state_sees_no_questions")
    expect(receipts[0]?.fallback).toBe(false)
  })

  it("injects briefing strictly after PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY on Turn 1 and respects /decision off", async () => {
    const repo = makeTempRepo()
    const srv = await startDecisionServer((body) => {
      const answers: Record<string, unknown> = {}
      for (const [k, q] of Object.entries(body.questions)) {
        const p = q.instructions.includes("authToken.ts") ? 0.92 : 0.1
        answers[k] = { type: "noul", noul: p, confidence: 0.9, probabilities: { false: 1 - p, true: p } }
      }
      return answers
    })

    const capturedSystemPrompts: Array<string> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const raw = typeof init?.body === "string" ? init.body : "{}"
      const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> }
      const sys = payload.messages?.find((m) => m.role === "system")?.content ?? ""
      capturedSystemPrompts.push(sys)
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Fixed." }, finish_reason: "stop" }] })}`,
        "data: [DONE]",
        ""
      ].join("\n\n")
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    }

    const endpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4"
    }

    // 1. /decision on
    const homeDir = makeTempHome()
    const sessionOn = new ChatSession(endpoint, undefined, [], "local", undefined, [], repo, undefined, {
      homeDir,
      watchSkills: false,
      enableSubagents: false,
      decisionSettings: { enabled: true, explicitBaseUrl: srv.baseUrl }
    })
    const eventsOn = await Effect.runPromise(
      Stream.runCollect(sessionOn.streamTurn("Inspect refreshAuthToken in src/authToken.ts", { fetchImpl: mockFetch }))
    )
    const noticesOn = [...eventsOn].filter((e) => ChatTurnEvent.guards.SystemOneNotice(e))
    expect(noticesOn).toHaveLength(1)
    // Wire payload must NOT leak the literal boundary sentinel
    expect(capturedSystemPrompts[0]).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(capturedSystemPrompts[0]).toContain("Preloaded File: src/authToken.ts")
    expect(sessionOn.getDecisionReceipts().some((r) => r.kind === "turn_briefing")).toBe(true)

    // 2. /decision off
    const sessionOff = new ChatSession(endpoint, undefined, [], "local", undefined, [], repo, undefined, {
      homeDir: makeTempHome(),
      watchSkills: false,
      enableSubagents: false,
      decisionSettings: { enabled: false, explicitBaseUrl: srv.baseUrl }
    })
    const eventsOff = await Effect.runPromise(
      Stream.runCollect(sessionOff.streamTurn("Inspect refreshAuthToken in src/authToken.ts", { fetchImpl: mockFetch }))
    )
    const noticesOff = [...eventsOff].filter((e) => ChatTurnEvent.guards.SystemOneNotice(e))
    expect(noticesOff).toHaveLength(0)
    expect(capturedSystemPrompts[1]).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(capturedSystemPrompts[1]).not.toContain("Preloaded File:")
    // Static prefix before dynamic briefing must be byte-for-byte identical between /decision on and /decision off!
    const staticBase = capturedSystemPrompts[1] ?? ""
    expect(staticBase.length).toBeGreaterThan(50)
    expect((capturedSystemPrompts[0] ?? "").startsWith(staticBase)).toBe(true)
  })

  it("degrades gracefully with heuristic fallback when no decision endpoint is available", async () => {
    const repo = makeTempRepo()
    const res = await Effect.runPromise(
      buildTurnBriefing(
        undefined,
        {
          cwd: repo,
          userPrompt: "Check src/authToken.ts",
          skills: []
        },
        { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true }
      )
    )
    expect(res.fallback).toBe(true)
    expect(res.selectedFiles).toContain("src/authToken.ts")
    expect(res.briefingBlock).toContain("refreshAuthToken")
    expect(res.notice).toContain("heuristic fallback")
  })

  it("suppresses no-op notices when Decision-8B selects no extra files, skills, or probes", async () => {
    const repo = makeTempRepo()
    const srv = await startDecisionServer((body) => {
      const answers: Record<string, unknown> = {}
      for (const k of Object.keys(body.questions)) {
        answers[k] = {
          type: "noul",
          noul: 0.05,
          confidence: 0.95,
          probabilities: { false: 0.95, true: 0.05 }
        }
      }
      return answers
    })
    const store = new DecisionAuditStore()
    const res = await Effect.runPromise(
      buildTurnBriefing(
        {
          baseUrl: srv.baseUrl,
          model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
          source: "explicit"
        },
        {
          cwd: repo,
          userPrompt: "summarize the open issues",
          skills: []
        },
        { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true },
        store
      )
    )
    expect(res.fallback).toBe(false)
    expect(res.selectedFiles).toEqual([])
    expect(res.selectedSkills).toEqual([])
    expect(res.selectedProbes).toEqual([])
    expect(res.notice).toBe("")
    expect(store.getReceipts().some((r) => r.kind === "turn_briefing")).toBe(true)
  })

  it("never blocks Turn 1 token #1 when Decision-8B briefing is slow (>450ms)", async () => {
    const repo = makeTempRepo()
    const slowSrv = http.createServer((req, res) => {
      if (req.url === "/health" || req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({ ok: true, model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16" })
        )
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        setTimeout(() => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            questions: Record<string, unknown>
          }
          const answers: Record<string, unknown> = {}
          for (const k of Object.keys(body.questions)) {
            answers[k] = {
              type: "noul",
              noul: 0.9,
              confidence: 0.9,
              probabilities: { false: 0.1, true: 0.9 }
            }
          }
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              id: "slow",
              model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
              backend: "metal",
              layout: "state_sees_no_questions",
              latency_ms: 1500,
              answers
            })
          )
        }, 1_500)
      })
    })
    await new Promise<void>((resolve) => slowSrv.listen(0, "127.0.0.1", resolve))
    servers.push(slowSrv)
    const addr = slowSrv.address()
    const slowUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`

    const mockFetch: typeof fetch = async () =>
      new Response(
        [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Fast reply." }, finish_reason: "stop" }] })}`,
          "data: [DONE]",
          ""
        ].join("\n\n"),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      )

    const localEndpoint: ChatEndpoint = {
      provider: "psionic-qwen4",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8090/v1",
      model: "psionic/qwen4-35b-a3b-pq4a"
    }
    const session = new ChatSession(
      localEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [],
      repo,
      undefined,
      {
        homeDir: makeTempHome(),
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: true, explicitBaseUrl: slowUrl }
      }
    )

    const started = Date.now()
    const events = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("Inspect src/authToken.ts", { fetchImpl: mockFetch }))
    )
    const elapsedMs = Date.now() - started

    expect(elapsedMs).toBeLessThan(1_100)
    expect([...events].some((e) => ChatTurnEvent.guards.Done(e) && e.text === "Fast reply.")).toBe(
      true
    )
  })
})
