import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import { makePsionicEngineSessionDriver } from "../defaultDriver.ts"
import { ServerFetch } from "../fetch.ts"

function makeOpenAiToolOrTextStreamFetch(
  rounds: Array<
    | { readonly kind: "tool"; readonly id: string; readonly name: string; readonly args: Record<string, unknown> }
    | { readonly kind: "text"; readonly text: string }
  >
): {
  readonly fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  readonly capturedBodies: Array<Record<string, unknown>>
} {
  let idx = 0
  const capturedBodies: Array<Record<string, unknown>> = []
  const fetchImpl = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawBody = typeof init?.body === "string" ? init.body : "{}"
    capturedBodies.push(JSON.parse(rawBody) as Record<string, unknown>)
    const step = rounds[Math.min(idx, rounds.length - 1)]!
    idx += 1

    const chunks: Array<string> = []
    if (step.kind === "tool") {
      chunks.push(
        `data: ${JSON.stringify({
          id: `cmpl_${idx}`,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: step.id,
                    type: "function",
                    function: { name: step.name, arguments: JSON.stringify(step.args) }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        })}\n\n`
      )
    } else {
      chunks.push(
        `data: ${JSON.stringify({
          id: `cmpl_${idx}`,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: step.text },
              finish_reason: "stop"
            }
          ]
        })}\n\n`
      )
    }
    chunks.push("data: [DONE]\n\n")
    return new Response(chunks.join(""), {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    })
  }
  return { fetchImpl, capturedBodies }
}

async function waitForPendingApproval(
  handler: (req: Request) => Promise<Response>,
  token: string,
  sessionID: string,
  timeoutMs = 3_000
): Promise<{
  readonly approvalID: string
  readonly toolName: string
  readonly kind?: string
  readonly rawArgs: string
}> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await handler(
      new Request(`http://127.0.0.1/api/session/${encodeURIComponent(sessionID)}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
    )
    const json = (await res.json()) as {
      pendingApprovals?: Array<{
        approvalID: string
        toolName: string
        kind?: string
        rawArgs: string
      }>
    }
    const first = json.pendingApprovals?.[0]
    if (first) return first
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Timed out waiting for pending approval on ${sessionID}`)
}

async function waitForIdle(
  handler: (req: Request) => Promise<Response>,
  token: string,
  sessionID: string,
  timeoutMs = 3_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await handler(
      new Request(`http://127.0.0.1/api/session/${encodeURIComponent(sessionID)}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
    )
    const json = (await res.json()) as { status?: string }
    if (json.status === "idle" || json.status === "error") return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Timed out waiting for idle status on ${sessionID}`)
}

describe("GET /api/session/:id/diff & question/plan/allow-session approvals (#15037)", () => {
  it("serves uncommitted + turn diffs on GET /api/session/:id/diff and enforces allow-session, question answers & plan feedback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-srv-15037-"))
    const pairStateDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pair-15037-"))
    const scope = Effect.runSync(Scope.make())
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: tmpDir })
      const targetFile = path.join(tmpDir, "config.ts")
      fs.writeFileSync(targetFile, "export const timeoutMs = 1000\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: tmpDir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: tmpDir })

      const mock = makeOpenAiToolOrTextStreamFetch([
        // Turn 1: read -> question -> plan (denied with feedback) -> plan (approved) -> edit (allow-session) -> done
        {
          kind: "tool",
          id: "call_read_1",
          name: "read",
          args: { filePath: "config.ts" }
        },
        {
          kind: "tool",
          id: "call_q1",
          name: "ask_user_question",
          args: {
            questions: [
              {
                header: "Timeout",
                question: "Target timeout?",
                options: [{ label: "5000ms" }, { label: "10000ms" }]
              }
            ]
          }
        },
        {
          kind: "tool",
          id: "call_plan_revise",
          name: "exit_plan_mode",
          args: { plan: "## Plan v1\n- Set timeout to 5000ms" }
        },
        {
          kind: "tool",
          id: "call_plan_ok",
          name: "exit_plan_mode",
          args: { plan: "## Plan v2\n- Set timeout to 5000ms with retry" }
        },
        {
          kind: "tool",
          id: "call_edit_1",
          name: "edit",
          args: {
            filePath: "config.ts",
            oldString: "export const timeoutMs = 1000",
            newString: "export const timeoutMs = 5000"
          }
        },
        { kind: "text", text: "Turn 1 complete." },
        // Turn 2: edit again — must auto-approve without prompting because Turn 1 settled with `allow-session`!
        {
          kind: "tool",
          id: "call_edit_2",
          name: "edit",
          args: {
            filePath: "config.ts",
            oldString: "export const timeoutMs = 5000",
            newString: "export const timeoutMs = 5000\nexport const retries = 3"
          }
        },
        { kind: "text", text: "Turn 2 complete without re-prompting." }
      ])

      const token = "secret_master_15037"
      const driver = makePsionicEngineSessionDriver({
        defaultPermissionMode: "default",
        protocol: "openai",
        fetchImpl: mock.fetchImpl
      })
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token,
          defaultDirectory: tmpDir,
          driver,
          pairingStateDir: pairStateDir
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const handler = built.handler

      const createRes = await handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            sessionID: "ses_15037",
            cwd: tmpDir,
            permissionMode: "plan"
          })
        })
      )
      expect(createRes.status).toBe(200)

      const prompt1Res = await handler(
        new Request("http://127.0.0.1/api/session/ses_15037/prompt", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ prompt: "Update timeout configuration" })
        })
      )
      expect(prompt1Res.status).toBe(200)

      // 1. Structured question approval (`kind === "question"`)
      const qAppr = await waitForPendingApproval(handler, token, "ses_15037")
      expect(qAppr.toolName).toBe("ask_user_question")
      expect(qAppr.kind).toBe("question")
      const settleQ = await handler(
        new Request(
          `http://127.0.0.1/api/session/ses_15037/approval/${encodeURIComponent(qAppr.approvalID)}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              decision: "allow",
              answers: { "Target timeout?": "5000ms" }
            })
          }
        )
      )
      expect(settleQ.status).toBe(200)

      // 2. Plan approval (`kind === "plan"`) -> Revise with feedback (`decision: "deny"`)
      const planAppr1 = await waitForPendingApproval(handler, token, "ses_15037")
      expect(planAppr1.toolName).toBe("exit_plan_mode")
      expect(planAppr1.kind).toBe("plan")
      const settlePlanDeny = await handler(
        new Request(
          `http://127.0.0.1/api/session/ses_15037/approval/${encodeURIComponent(planAppr1.approvalID)}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              decision: "deny",
              feedback: "Include retry count in the plan"
            })
          }
        )
      )
      expect(settlePlanDeny.status).toBe(200)

      // 3. Plan approval v2 -> Approve plan (`decision: "allow"`, exits plan mode -> default!)
      const planAppr2 = await waitForPendingApproval(handler, token, "ses_15037")
      expect(planAppr2.kind).toBe("plan")
      const settlePlanAllow = await handler(
        new Request(
          `http://127.0.0.1/api/session/ses_15037/approval/${encodeURIComponent(planAppr2.approvalID)}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ decision: "allow" })
          }
        )
      )
      expect(settlePlanAllow.status).toBe(200)

      // 4. Edit tool permission approval -> inspect pending preview via GET /api/session/:id/diff BEFORE settling, then settle with `allow-session`!
      const editAppr = await waitForPendingApproval(handler, token, "ses_15037")
      expect(editAppr.toolName).toBe("edit")
      expect(editAppr.kind).toBe("permission")

      const pendingDiffRes = await handler(
        new Request("http://127.0.0.1/api/session/ses_15037/diff?scope=all", {
          headers: { Authorization: `Bearer ${token}` }
        })
      )
      expect(pendingDiffRes.status).toBe(200)
      const pendingDiffJson = (await pendingDiffRes.json()) as {
        sessionID: string
        diffs: Array<{ file: string; after: string }>
      }
      expect(pendingDiffJson.sessionID).toBe("ses_15037")
      expect(pendingDiffJson.diffs[0]?.file).toBe("config.ts")
      expect(pendingDiffJson.diffs[0]?.after).toContain("timeoutMs = 5000")

      const settleEditSession = await handler(
        new Request(
          `http://127.0.0.1/api/session/ses_15037/approval/${encodeURIComponent(editAppr.approvalID)}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ decision: "allow-session" })
          }
        )
      )
      expect(settleEditSession.status).toBe(200)

      // Duplicate race-loser returns 409 ApprovalAlreadySettledError
      const raceLoserRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/ses_15037/approval/${encodeURIComponent(editAppr.approvalID)}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ decision: "deny" })
          }
        )
      )
      expect(raceLoserRes.status).toBe(409)

      await waitForIdle(handler, token, "ses_15037")

      // 5. Turn 2: `edit` runs to completion WITHOUT waiting for approval because `allow-session` is active!
      const prompt2Res = await handler(
        new Request("http://127.0.0.1/api/session/ses_15037/prompt", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ prompt: "Add retries = 3", wait: true })
        })
      )
      expect(prompt2Res.status).toBe(200)
      expect(fs.readFileSync(targetFile, "utf8")).toContain("export const retries = 3")

      // 6. Verify GET /api/session/:id/diff across scopes (`uncommitted` & `turn&turn=2`)
      const uncommittedRes = await handler(
        new Request("http://127.0.0.1/api/session/ses_15037/diff?scope=uncommitted", {
          headers: { Authorization: `Bearer ${token}` }
        })
      )
      expect(uncommittedRes.status).toBe(200)
      const uncommittedJson = (await uncommittedRes.json()) as {
        diffs: Array<{ file: string; additions: number; deletions: number }>
      }
      expect(uncommittedJson.diffs).toHaveLength(1)
      expect(uncommittedJson.diffs[0]?.file).toBe("config.ts")
      expect(uncommittedJson.diffs[0]?.additions).toBe(2)

      const turn2DiffRes = await handler(
        new Request("http://127.0.0.1/api/session/ses_15037/diff?scope=turn&turn=2", {
          headers: { Authorization: `Bearer ${token}` }
        })
      )
      expect(turn2DiffRes.status).toBe(200)
      const turn2DiffJson = (await turn2DiffRes.json()) as {
        diffs: Array<{ file: string; after: string }>
      }
      expect(turn2DiffJson.diffs).toHaveLength(1)
      expect(turn2DiffJson.diffs[0]?.after).toContain("export const retries = 3")

      // Verify question answers and plan revision feedback reached the model messages!
      const serializedBodies = JSON.stringify(mock.capturedBodies)
      expect(serializedBodies).toContain("5000ms")
      expect(serializedBodies).toContain("Include retry count in the plan")
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(pairStateDir, { recursive: true, force: true })
    }
  })
})
