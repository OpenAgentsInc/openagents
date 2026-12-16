import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { DecisionAuditStore } from "../src/chat/decisionGate.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import {
  extractRequirements,
  judgeRequirementsDecision,
  runVerificationChecks
} from "../src/systemone/verification.ts"

const tempDirs: Array<string> = []
const servers: Array<http.Server> = []

function startOptimisticDecisionServer(): Promise<string> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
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
          readonly questions: Record<string, unknown>
        }
        const answers: Record<string, unknown> = {}
        for (const k of Object.keys(body.questions)) {
          // Even if the model were optimistic (0.95), failed host observations MUST override it!
          answers[k] = {
            type: "noul",
            noul: 0.95,
            confidence: 0.95,
            probabilities: { false: 0.05, true: 0.95 }
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
            answers,
            layout: "state_sees_no_questions",
            latency_ms: 17
          })
        )
      })
    })
    servers.push(srv)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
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

describe("SO-06 Observation-Backed Requirement Verification & Single Bounded Repair Pass", () => {
  it("extracts file artifacts and commands, overrides optimistic prose when host checks fail, and caps repairs at 1", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-verify-"))
    tempDirs.push(dir)
    const decisionUrl = await startOptimisticDecisionServer()
    const decisionEp = {
      baseUrl: decisionUrl,
      model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
      source: "explicit" as const
    }

    const objective = "Create report.txt with summary and make sure `node -e 'process.exit(1)'` passes"
    const reqs = extractRequirements(objective)
    expect(reqs.some((r) => r.kind === "file_artifact" && r.targetPath === "report.txt")).toBe(true)
    expect(reqs.some((r) => r.kind === "command_check")).toBe(true)

    const obs = await Effect.runPromise(
      runVerificationChecks(dir, reqs, { allowCommands: true })
    )
    expect(obs.some((o) => o.kind === "file_artifact" && !o.observedOk)).toBe(true)
    expect(obs.some((o) => o.kind === "command_check" && !o.observedOk)).toBe(true)

    const store = new DecisionAuditStore()
    // First attempt (repairAttemptsUsed = 0) -> MUST trigger repair despite optimistic model/prose!
    const res1 = await Effect.runPromise(
      judgeRequirementsDecision(
        decisionEp,
        {
          objective,
          cwd: dir,
          assistantReply: "Everything is created and all tests pass!",
          allowCommands: true,
          repairAttemptsUsed: 0,
          maxRepairPasses: 1
        },
        undefined,
        store
      )
    )
    expect(res1.verified).toBe(false)
    expect(res1.shouldRepair).toBe(true)
    expect(res1.repairPrompt).toContain("report.txt")
    expect(res1.repairPrompt).toContain("FAILED")
    expect(store.getReceipts().some((r) => r.kind === "verify_judge")).toBe(true)

    // Second attempt (repairAttemptsUsed = 1) -> MUST stop (strict single bounded repair pass!)
    const res2 = await Effect.runPromise(
      judgeRequirementsDecision(
        decisionEp,
        {
          objective,
          cwd: dir,
          assistantReply: "Tried again.",
          allowCommands: true,
          repairAttemptsUsed: 1,
          maxRepairPasses: 1
        },
        undefined,
        store
      )
    )
    expect(res2.verified).toBe(false)
    expect(res2.shouldRepair).toBe(false)
    expect(res2.repairPrompt).toBeUndefined()
  })

  it("runs ONE bounded repair pass in headless --goal mode when an expected artifact is missing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-goal-repair-"))
    tempDirs.push(dir)

    let modelCall = 0
    const errLines: Array<string> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models") || url.endsWith("/health") || url.endsWith("/props")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      }
      modelCall += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      const msgs = body.messages ?? []
      const lastMsg = msgs[msgs.length - 1]

      // Call 1: prematurely marks goal complete WITHOUT writing deliverable.txt
      if (modelCall === 1) {
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_complete_1",
                      function: {
                        name: "update_goal",
                        arguments: JSON.stringify({ status: "complete", summary: "Done!" })
                      }
                    }
                  ]
                }
              }
            ]
          })}`,
          "data: [DONE]",
          ""
        ].join("\n\n")
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
      }
      if (modelCall === 2) {
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "All done!" }, finish_reason: "stop" }] })}`,
          "data: [DONE]",
          ""
        ].join("\n\n")
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
      }
      // Call 3: receives System One repair prompt -> writes deliverable.txt!
      if (modelCall === 3) {
        expect(lastMsg?.content).toContain("Observation-Backed Verification")
        expect(lastMsg?.content).toContain("deliverable.txt")
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_write_fix",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          filePath: "deliverable.txt",
                          content: "verified artifact\n"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })}`,
          "data: [DONE]",
          ""
        ].join("\n\n")
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
      }
      // Call 4: finishes cleanly
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Created deliverable.txt and verified." }, finish_reason: "stop" }] })}`,
        "data: [DONE]",
        ""
      ].join("\n\n")
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    }

    const outLines: Array<string> = []
    const code = await runHeadlessPrompt({
      prompt: "Create deliverable.txt with verified content",
      goal: "Create deliverable.txt with verified content",
      mode: "local",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      cwd: dir,
      json: true,
      decisionSettings: { enabled: false },
      writeStdout: (c) => outLines.push(c),
      writeStderr: (c) => errLines.push(c),
      fetchImpl: mockFetch
    })
    expect(errLines.join("")).toBe("")
    expect(code).toBe(0)
    expect(fs.readFileSync(path.join(dir, "deliverable.txt"), "utf8")).toContain("verified artifact")
    const events = outLines
      .join("")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(events.some((e) => e.type === "verification_repair")).toBe(true)
  })
})
