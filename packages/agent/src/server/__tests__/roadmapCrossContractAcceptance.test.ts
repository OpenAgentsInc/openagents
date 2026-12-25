/**
 * Black-box cross-contract acceptance suite for the Psionic Code / Psionic Mobile /
 * Daemon / Cloud-Sync delivery (`#15034`–`#15050`).
 *
 * Exercises observable HTTP/SSE + E2EE contracts end-to-end without touching internals:
 * 1. Preview-bot-safe `/auth/connect/:code` (`302` non-burning) -> single-winner
 *    `POST /api/pair/redeem` (`200` + `409` replay) -> `pss1.*` paired mobile bearer
 *    auth + `psionic://app` CORS + owner-only route isolation (`403` on `/api/pair`,
 *    `/api/pair/revoke`, `/api/shutdown`).
 * 2. `#15037` paired mobile workbench flow: structured `question` (`answers`), `plan`
 *    (`deny` with `feedback` -> `allow`), pending-approval `GET /api/session/:id/diff`,
 *    `allow-session` persistence across Turn 2 without re-prompting, `409` race-loser
 *    handling, `psf1.*` Range media file tickets + symlink confinement (`403`), and
 *    immediate `401` token invalidation upon `POST /api/pair/revoke`.
 * 3. Cross-contract handoff from daemon session transcript/diffs into `#15050`
 *    `prepareScrubbedSessionShareFromAtif` + `AES-256-GCM` `#<key>` permalink round-trip.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import {
  makeCanonicalOriginKey,
  openOa3eV3Json,
  type CloudMirrorSummaryPayload,
  type CloudMirrorTranscriptPayload,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import {
  PSIONIC_MOBILE_RPC_METHODS
} from "@openagentsinc/shared/mobile-bridge.ts"
import {
  decryptPushPayloadV2,
  generateDevicePushKeyPair,
  handleStatelessNotifyRelayRequest,
  sealNotifyRouteCapability,
  type EncryptedPushEnvelopeV2,
  type PushNotificationPayloadV2
} from "@openagentsinc/shared/notify-relay.ts"
import {
  decryptSharedSessionSnapshot,
  encryptSharedSessionSnapshot,
  extractShareIdFromSelector,
  prepareScrubbedSessionShareFromAtif
} from "@openagentsinc/shared/session-shares.ts"
import {
  HandoffBundleError,
  applyWorkspaceHandoffBundle,
  createWorkspaceHandoffBundle
} from "../../git/handoffBundle.ts"
import {
  ExternalHarnessCatalog,
  MAX_ATTACHMENT_DECODED_BYTES,
  PREVIEW_CSP_HEADER,
  ServerFetch,
  ServerProcess,
  UPLOAD_MAX_REQUEST_BODY_BYTES,
  UpstreamMcpProxyRegistry,
  buildSafePsionicMdnsTxtEntries,
  decodeMdnsPacket,
  encodePsionicMdnsResponsePacket,
  loadOrCreateHostIdentitySync,
  makePsionicEngineSessionDriver,
  mintHostProofChallengeNonce,
  previewCookieNameForPort,
  resolveMaxRequestBodyBytes,
  startPairedNetworkGateway,
  startSessionHostCloudMirrorEffect,
  validatePreviewTarget,
  verifyHostProofHeaders,
  type PsionicSessionDriver
} from "../index.ts"

type MockRound =
  | {
      readonly kind: "tool"
      readonly id: string
      readonly name: string
      readonly args: Record<string, unknown>
    }
  | { readonly kind: "text"; readonly text: string }

function createScriptedStreamFetch(rounds: ReadonlyArray<MockRound>): {
  readonly fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  readonly capturedBodies: Array<Record<string, unknown>>
} {
  let turnIndex = 0
  const capturedBodies: Array<Record<string, unknown>> = []
  const fetchImpl = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawBody = typeof init?.body === "string" ? init.body : "{}"
    capturedBodies.push(JSON.parse(rawBody) as Record<string, unknown>)
    const step = rounds[Math.min(turnIndex, rounds.length - 1)]!
    turnIndex += 1

    const frame =
      step.kind === "tool"
        ? {
            id: `cmpl_accept_${turnIndex}`,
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
          }
        : {
            id: `cmpl_accept_${turnIndex}`,
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: step.text },
                finish_reason: "stop"
              }
            ]
          }

    return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    })
  }
  return { fetchImpl, capturedBodies }
}

async function pollPendingApproval(
  handler: (req: Request) => Promise<Response>,
  bearerToken: string,
  sessionID: string,
  timeoutMs = 4_000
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
        headers: { Authorization: `Bearer ${bearerToken}` }
      })
    )
    const body = (await res.json()) as {
      pendingApprovals?: Array<{
        approvalID: string
        toolName: string
        kind?: string
        rawArgs: string
      }>
    }
    const pending = body.pendingApprovals?.[0]
    if (pending) return pending
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(`Timed out waiting for pending approval on session ${sessionID}`)
}

async function pollSessionIdle(
  handler: (req: Request) => Promise<Response>,
  bearerToken: string,
  sessionID: string,
  timeoutMs = 4_000
): Promise<{ readonly turns: number; readonly latestSeq: number }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await handler(
      new Request(`http://127.0.0.1/api/session/${encodeURIComponent(sessionID)}`, {
        headers: { Authorization: `Bearer ${bearerToken}` }
      })
    )
    const body = (await res.json()) as {
      status?: string
      turns?: number
      latestSeq?: number
    }
    if (body.status === "idle" || body.status === "error") {
      return { turns: body.turns ?? 0, latestSeq: body.latestSeq ?? 0 }
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(`Timed out waiting for idle session ${sessionID}`)
}

describe("Roadmap Cross-Contract Black-Box Acceptance (#15037, #15050 & Pairing Security)", () => {
  it("drives preview-safe pairing -> pss1 mobile session -> diff/question/plan/allow-session -> file confinement -> revoke", async () => {
    const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-accept-"))
    const workspaceDir = path.join(rootTmp, "repo")
    const outsideDir = path.join(rootTmp, "outside")
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    const scope = Effect.runSync(Scope.make())
    try {
      execFileSync("git", ["init", "-q"], { cwd: workspaceDir })
      execFileSync("git", ["config", "user.email", "qa@openagents.com"], { cwd: workspaceDir })
      execFileSync("git", ["config", "user.name", "Psionic QA"], { cwd: workspaceDir })

      const trackedPath = path.join(workspaceDir, "serviceConfig.ts")
      fs.writeFileSync(trackedPath, "export const maxWorkers = 2\n", "utf8")
      const mediaPath = path.join(workspaceDir, "diagram.txt")
      fs.writeFileSync(mediaPath, "0123456789ABCDEF-preview-bytes", "utf8")
      const outsideSecretPath = path.join(outsideDir, "outside.txt")
      fs.writeFileSync(outsideSecretPath, "OUTSIDE_WORKSPACE_DATA", "utf8")
      fs.symlinkSync(outsideSecretPath, path.join(workspaceDir, "escape-link.txt"))

      execFileSync("git", ["add", "serviceConfig.ts", "diagram.txt"], { cwd: workspaceDir })
      execFileSync("git", ["commit", "-q", "-m", "initial commit"], { cwd: workspaceDir })

      const scripted = createScriptedStreamFetch([
        {
          kind: "tool",
          id: "call_read_cfg",
          name: "read",
          args: { filePath: "serviceConfig.ts" }
        },
        {
          kind: "tool",
          id: "call_q_workers",
          name: "ask_user_question",
          args: {
            questions: [
              {
                header: "Concurrency",
                question: "Select worker cap",
                options: [{ label: "4 workers" }, { label: "8 workers" }]
              }
            ]
          }
        },
        {
          kind: "tool",
          id: "call_plan_draft",
          name: "exit_plan_mode",
          args: { plan: "## Draft Plan\n- Raise maxWorkers to 4" }
        },
        {
          kind: "tool",
          id: "call_plan_final",
          name: "exit_plan_mode",
          args: { plan: "## Final Plan\n- Raise maxWorkers to 4 and export queueLimit" }
        },
        {
          kind: "tool",
          id: "call_edit_turn1",
          name: "edit",
          args: {
            filePath: "serviceConfig.ts",
            oldString: "export const maxWorkers = 2",
            newString: "export const maxWorkers = 4"
          }
        },
        { kind: "text", text: "Completed Turn 1 update." },
        {
          kind: "tool",
          id: "call_edit_turn2",
          name: "edit",
          args: {
            filePath: "serviceConfig.ts",
            oldString: "export const maxWorkers = 4",
            newString: "export const maxWorkers = 4\nexport const queueLimit = 64"
          }
        },
        { kind: "text", text: "Completed Turn 2 auto-approved edit." }
      ])

      const masterToken = "owner_master_secret_cross_accept"
      const driver = makePsionicEngineSessionDriver({
        defaultPermissionMode: "default",
        protocol: "openai",
        fetchImpl: scripted.fetchImpl
      })
      const server = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: workspaceDir,
          driver,
          pairingStateDir: path.join(rootTmp, "pair-state"),
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const handler = server.handler

      // 1. Mint pairing offer as local_owner
      const mintRes = await handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ hostName: "QA\u202EHost", port: 49375 })
        })
      )
      expect(mintRes.status).toBe(200)
      const offer = (await mintRes.json()) as {
        code: string
        hostName: string
        pairUri: string
      }
      expect(offer.hostName).toBe("QAHost")
      expect(offer.pairUri).toContain("psioniccode://pair?")

      // 2. Link-preview bot (`Accept: text/html` without `X-Psionic-Redeem: 1`) gets 302 without burning code
      const botPreviewRes = await handler(
        new Request(`http://127.0.0.1/auth/connect/${encodeURIComponent(offer.code)}`, {
          headers: { Accept: "text/html,application/xhtml+xml" }
        })
      )
      expect(botPreviewRes.status).toBe(302)

      // Explicit mobile peek (`X-Psionic-Redeem: 1`, JSON accept) still sees unspent offer
      const mobilePeekRes = await handler(
        new Request(`http://127.0.0.1/auth/connect/${encodeURIComponent(offer.code)}`, {
          headers: {
            Accept: "application/json",
            "X-Psionic-Redeem": "1",
            Origin: "psionic://app"
          }
        })
      )
      expect(mobilePeekRes.status).toBe(200)
      expect(mobilePeekRes.headers.get("access-control-allow-origin")).toBe("psionic://app")

      // 3. Single-winner redeem -> 200 `pss1.*`, replay -> 409
      const redeem1 = await handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "psionic://app"
          },
          body: JSON.stringify({ code: offer.code, deviceName: "QA Mobile" })
        })
      )
      expect(redeem1.status).toBe(200)
      const redeemed = (await redeem1.json()) as {
        deviceId: string
        sessionToken: string
      }
      expect(redeemed.sessionToken.startsWith("pss1.")).toBe(true)

      const redeemReplay = await handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: offer.code, deviceName: "Replay Attacker" })
        })
      )
      expect(redeemReplay.status).toBe(409)

      const mobileHeaders = {
        Authorization: `Bearer ${redeemed.sessionToken}`,
        "Content-Type": "application/json",
        Origin: "psionic://app"
      }

      // 4. Owner-only management routes must reject paired_remote tokens with 403
      for (const ownerEndpoint of ["/api/pair", "/api/pair/revoke", "/api/shutdown"]) {
        const forbiddenRes = await handler(
          new Request(`http://127.0.0.1${ownerEndpoint}`, {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ deviceId: redeemed.deviceId })
          })
        )
        expect(forbiddenRes.status).toBe(403)
      }

      // 5. Create session & run Turn 1 using paired mobile token (`pss1.*`)
      const sessionID = "ses_cross_15037"
      const createRes = await handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({
            sessionID,
            cwd: workspaceDir,
            permissionMode: "plan"
          })
        })
      )
      expect(createRes.status).toBe(200)
      expect(createRes.headers.get("access-control-allow-origin")).toBe("psionic://app")

      const startTurn1 = await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/prompt`, {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ prompt: "Configure worker pool" })
        })
      )
      expect(startTurn1.status).toBe(200)

      // Settle structured question card
      const questionPending = await pollPendingApproval(handler, redeemed.sessionToken, sessionID)
      expect(questionPending.kind).toBe("question")
      const questionSettle = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(questionPending.approvalID)}`,
          {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({
              decision: "allow",
              answers: { "Select worker cap": "4 workers" }
            })
          }
        )
      )
      expect(questionSettle.status).toBe(200)

      // Revise draft plan (`decision: "deny"`, `feedback`) then approve v2 plan
      const draftPlanPending = await pollPendingApproval(handler, redeemed.sessionToken, sessionID)
      expect(draftPlanPending.kind).toBe("plan")
      const reviseRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(draftPlanPending.approvalID)}`,
          {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({
              decision: "deny",
              feedback: "Also add queueLimit = 64 in follow-up"
            })
          }
        )
      )
      expect(reviseRes.status).toBe(200)

      const finalPlanPending = await pollPendingApproval(handler, redeemed.sessionToken, sessionID)
      expect(finalPlanPending.kind).toBe("plan")
      const approvePlanRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(finalPlanPending.approvalID)}`,
          {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ decision: "allow" })
          }
        )
      )
      expect(approvePlanRes.status).toBe(200)

      // Inspect pending edit preview via GET /api/session/:id/diff BEFORE disk write, then settle `allow-session`
      const editPending = await pollPendingApproval(handler, redeemed.sessionToken, sessionID)
      expect(editPending.kind).toBe("permission")
      expect(editPending.toolName).toBe("edit")

      const previewDiffRes = await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/diff?scope=all`, {
          headers: { Authorization: `Bearer ${redeemed.sessionToken}`, Origin: "psionic://app" }
        })
      )
      expect(previewDiffRes.status).toBe(200)
      const previewDiff = (await previewDiffRes.json()) as {
        sessionID: string
        diffs: Array<{ file: string; before: string; after: string }>
      }
      expect(previewDiff.diffs.some((d) => d.file === "serviceConfig.ts" && d.after.includes("maxWorkers = 4"))).toBe(
        true
      )

      // Concurrent/duplicate settlement yields strict single-winner (one 200, one 409)
      const [firstSettle, duplicateSettle] = await Promise.all([
        handler(
          new Request(
            `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(editPending.approvalID)}`,
            {
              method: "POST",
              headers: mobileHeaders,
              body: JSON.stringify({ decision: "allow-session" })
            }
          )
        ),
        handler(
          new Request(
            `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(editPending.approvalID)}`,
            {
              method: "POST",
              headers: mobileHeaders,
              body: JSON.stringify({ decision: "allow-session" })
            }
          )
        )
      ])
      expect([firstSettle.status, duplicateSettle.status].sort()).toEqual([200, 409])

      await pollSessionIdle(handler, redeemed.sessionToken, sessionID)

      // 6. Turn 2 edit executes to completion WITHOUT pending approval thanks to `allow-session`
      const turn2Res = await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/prompt`, {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ prompt: "Add queueLimit export", wait: true })
        })
      )
      expect(turn2Res.status).toBe(200)
      expect(fs.readFileSync(trackedPath, "utf8")).toContain("export const queueLimit = 64")

      const uncommittedDiffRes = await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/diff?scope=uncommitted`, {
          headers: { Authorization: `Bearer ${redeemed.sessionToken}` }
        })
      )
      expect(uncommittedDiffRes.status).toBe(200)
      const uncommittedDiff = (await uncommittedDiffRes.json()) as {
        diffs: Array<{ file: string; additions: number; deletions: number; after: string }>
      }
      const cfgDiff = uncommittedDiff.diffs.find((d) => d.file === "serviceConfig.ts")
      expect(cfgDiff).toBeDefined()
      expect(cfgDiff?.additions).toBe(2)
      expect(cfgDiff?.deletions).toBe(1)

      // 7. File-ticket media Range read (`206`) inside workspace + symlink escape block (`403`)
      const ticketRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/file-ticket?path=${encodeURIComponent("diagram.txt")}`,
          { headers: { Authorization: `Bearer ${redeemed.sessionToken}` } }
        )
      )
      expect(ticketRes.status).toBe(200)
      const { ticket } = (await ticketRes.json()) as { ticket: string }
      expect(ticket.startsWith("psf1.")).toBe(true)

      const rangeRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/file?path=${encodeURIComponent("diagram.txt")}&ticket=${encodeURIComponent(ticket)}`,
          { headers: { Range: "bytes=0-9" } }
        )
      )
      expect(rangeRes.status).toBe(206)
      expect(await rangeRes.text()).toBe("0123456789")

      const symlinkEscapeTicketRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/file-ticket?path=${encodeURIComponent("escape-link.txt")}`,
          { headers: { Authorization: `Bearer ${redeemed.sessionToken}` } }
        )
      )
      expect(symlinkEscapeTicketRes.status).toBe(403)

      const symlinkEscapeFileRes = await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/file?path=${encodeURIComponent("escape-link.txt")}`,
          { headers: { Authorization: `Bearer ${redeemed.sessionToken}` } }
        )
      )
      expect(symlinkEscapeFileRes.status).toBe(403)

      // 8. Cross-contract handoff: scrub + AES-256-GCM encrypt the session's diff trajectory (#15050)
      const leakedToken = `${["oa", "pat"].join("_")}_${"SessionLeak9876543210AbCd"}`
      const exportedAtifJsonl =
        [
          JSON.stringify({
            type: "meta",
            meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" }
          }),
          JSON.stringify({
            type: "trajectory",
            session_id: sessionID,
            trajectory_id: sessionID,
            trajectory: {
              title: "Configure worker pool",
              status: "completed",
              agent: { name: "psionic-code", version: "0.6.0" }
            }
          }),
          JSON.stringify({
            type: "step",
            trajectory_id: sessionID,
            step: {
              step_id: 1,
              source: "user",
              content: [{ type: "text", text: `Configure worker pool (token ${leakedToken})` }]
            }
          }),
          JSON.stringify({
            type: "step",
            trajectory_id: sessionID,
            step: {
              step_id: 2,
              source: "agent",
              model: { name: "pq4a" },
              content: [{ type: "text", text: "Updated serviceConfig.ts." }],
              actions: [
                {
                  action_id: "call_edit_turn2",
                  name: "Edit",
                  arguments: {
                    file_path: "serviceConfig.ts",
                    old_string: cfgDiff?.after ? "export const maxWorkers = 2\n" : "",
                    new_string: cfgDiff?.after ?? ""
                  },
                  output: [{ type: "text", text: "Updated serviceConfig.ts" }]
                }
              ]
            }
          })
        ].join("\n") + "\n"

      expect(
        prepareScrubbedSessionShareFromAtif({ rawAtifJsonl: exportedAtifJsonl, allowRedacted: false }).ok
      ).toBe(false)

      const scrubbedShare = prepareScrubbedSessionShareFromAtif({
        rawAtifJsonl: exportedAtifJsonl,
        allowRedacted: true
      })
      expect(scrubbedShare.ok).toBe(true)
      if (scrubbedShare.ok) {
        const encryptedShare = await encryptSharedSessionSnapshot(scrubbedShare.snapshot)
        const permalink = `https://openagents.com/s/shr_CrossContractAccept12345#${encryptedShare.fragmentKey}`
        expect(extractShareIdFromSelector(permalink)).toBe("shr_CrossContractAccept12345")

        const openedShare = await decryptSharedSessionSnapshot({
          ciphertextBase64Url: encryptedShare.ciphertextBase64Url,
          ivBase64Url: encryptedShare.ivBase64Url,
          fragmentKey: encryptedShare.fragmentKey
        })
        expect(JSON.stringify(openedShare)).not.toContain(leakedToken)
        expect(openedShare.steps[1]?.toolBlocks[0]?.diff?.filePath).toBe("serviceConfig.ts")
        expect(openedShare.steps[1]?.toolBlocks[0]?.diff?.patch).toContain("queueLimit = 64")
      }

      // 9. Revoke paired device as local_owner -> paired token immediately gets 401 while owner keeps 200
      const revokeRes = await handler(
        new Request("http://127.0.0.1/api/pair/revoke", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ deviceId: redeemed.deviceId })
        })
      )
      expect(revokeRes.status).toBe(200)

      const revokedMobileDiffRes = await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/diff?scope=uncommitted`, {
          headers: { Authorization: `Bearer ${redeemed.sessionToken}` }
        })
      )
      expect(revokedMobileDiffRes.status).toBe(401)

      const ownerDiffRes = await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/diff?scope=uncommitted`, {
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(ownerDiffRes.status).toBe(200)

      // Verify question answer & plan revision feedback were delivered upstream
      const upstreamPayloadText = JSON.stringify(scripted.capturedBodies)
      expect(upstreamPayloadText).toContain("4 workers")
      expect(upstreamPayloadText).toContain("Also add queueLimit = 64 in follow-up")
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(rootTmp, { recursive: true, force: true })
    }
  })

  it("persists SQLite v2 sessions/logs/receipts, recovers turn_aborted + 409 stale approvals, preserves host-auth.json, and enforces X-Psionic-Host-Proof (#15034, #15035)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15034-15035-"))
    const serviceDir = path.join(tmpRoot, "service")
    const workspaceDir = path.join(tmpRoot, "repo")
    const stateDbPath = path.join(serviceDir, "sessions", "daemon-state.sqlite")
    fs.mkdirSync(workspaceDir, { recursive: true })

    let simulateSigkill = false
    let executedTurnCountBySession = new Map<string, number>()

    const makeControllableDriver = (): PsionicSessionDriver => ({
      createSession: (ctx) =>
        Effect.sync(() => {
          let model = ctx.request.model ?? "pq4a"
          let title = ctx.request.title ?? "Untitled"
          return {
            getTitle: () => title,
            setTitle: (next: string) => {
              title = next
            },
            getModel: () => model,
            setModel: (next: string) => {
              model = next
            },
            getProvider: () => ctx.request.provider ?? "openagents",
            getBaseUrl: () => ctx.request.baseUrl ?? "https://openagents.com/api/v1",
            getPermissionMode: () => ctx.request.permissionMode ?? "default",
            runTurn: (turnCtx) =>
              Effect.gen(function* () {
                executedTurnCountBySession.set(
                  turnCtx.sessionID,
                  (executedTurnCountBySession.get(turnCtx.sessionID) ?? 0) + 1
                )
                if (turnCtx.prompt.includes("[BLOCK_APPROVAL]")) {
                  yield* turnCtx.requestApproval({
                    toolName: "bash",
                    summary: "Run migration script",
                    rawArgs: JSON.stringify({ command: "./migrate.sh" }),
                    kind: "permission"
                  })
                }
                yield* turnCtx.emitTurnEvent({
                  type: "text_delta",
                  delta: `ack:${turnCtx.turnNumber}:${turnCtx.prompt}`
                })
                return {
                  text: `done:${turnCtx.turnNumber}`,
                  usage: { inputTokens: 12, outputTokens: 8 }
                }
              })
          }
        })
    })

    const parseSseLogEntries = (
      rawSse: string
    ): Array<{ readonly seq: number; readonly type: string; readonly raw: Record<string, unknown> }> => {
      const out: Array<{ seq: number; type: string; raw: Record<string, unknown> }> = []
      for (const block of rawSse.split("\n\n")) {
        const dataLine = block
          .split("\n")
          .find((l) => l.startsWith("data: "))
        if (!dataLine) continue
        const parsed = JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown>
        if (typeof parsed["seq"] === "number" && typeof parsed["type"] === "string") {
          out.push({ seq: parsed["seq"], type: parsed["type"], raw: parsed })
        }
      }
      return out
    }

    const scope1 = Effect.runSync(Scope.make())
    let scope2: typeof scope1 | undefined
    try {
      // Boot Daemon #1 via ServerProcess.start (mints 0600 host-auth.json & host-identity.json)
      const started1 = await Effect.runPromise(
        ServerProcess.start({
          port: 0,
          serviceDir,
          pairingStateDir: serviceDir,
          stateDbPath,
          defaultDirectory: workspaceDir,
          driver: makeControllableDriver(),
          simulateSigkillOnShutdown: () => simulateSigkill,
          sanitizeEnv: false,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope1))
      )

      const hostAuthPath = path.join(serviceDir, "host-auth.json")
      const hostIdentityPath = path.join(serviceDir, "host-identity.json")
      expect(fs.existsSync(hostAuthPath)).toBe(true)
      expect(fs.statSync(hostAuthPath).mode & 0o777).toBe(0o600)
      expect(fs.existsSync(hostIdentityPath)).toBe(true)
      expect(fs.statSync(hostIdentityPath).mode & 0o777).toBe(0o600)

      const ownerToken1 = started1.registration.token
      const serverId1 = started1.registration.id
      const baseUrl1 = started1.registration.url

      // 1. Mint & redeem pairing offer -> verify `hk=` host key pin + `X-Psionic-Host-Proof` (#15035)
      const pairRes = await fetch(`${baseUrl1}/api/pair`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken1}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ hostName: "Daemon Host" })
      })
      expect(pairRes.status).toBe(200)
      const pairOffer = (await pairRes.json()) as {
        code: string
        pairUri: string
        hostPublicKeySpki: string
      }
      const pairParams = new URL(pairOffer.pairUri).searchParams
      expect(pairParams.get("hk")).toBe(pairOffer.hostPublicKeySpki)

      const redeemRes = await fetch(`${baseUrl1}/api/pair/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: pairOffer.code, deviceName: "Mobile Persistence Probe" })
      })
      expect(redeemRes.status).toBe(200)
      const redeemed = (await redeemRes.json()) as {
        sessionToken: string
        hostPublicKeySpki: string
        serverId: string
      }
      expect(redeemed.serverId).toBe(serverId1)
      expect(redeemed.hostPublicKeySpki).toBe(pairOffer.hostPublicKeySpki)

      const challengeNonce = mintHostProofChallengeNonce()
      const healthRes1 = await fetch(`${baseUrl1}/api/health`, {
        headers: {
          Authorization: `Bearer ${redeemed.sessionToken}`,
          "X-Psionic-Challenge": challengeNonce
        }
      })
      expect(healthRes1.status).toBe(200)
      const hostKeyHeader1 = healthRes1.headers.get("x-psionic-host-key") ?? ""
      const hostProofHeader1 = healthRes1.headers.get("x-psionic-host-proof") ?? ""
      expect(hostKeyHeader1).toBe(pairOffer.hostPublicKeySpki)
      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: pairOffer.hostPublicKeySpki,
          expectedServerId: serverId1,
          actualServerId: serverId1,
          expectedChallengeNonce: challengeNonce,
          hostProofHeader: hostProofHeader1
        })
      ).toBe(true)

      // Negative #15035 host-proof pinning checks: wrong nonce, spoofed key, wrong serverId, stale timestamp, tampered sig
      const spoofedIdentity = loadOrCreateHostIdentitySync(undefined)
      const [proofTs, proofNonce, proofSig] = hostProofHeader1.split(".") as [string, string, string]
      const sigBuf = Buffer.from(proofSig, "base64url")
      sigBuf[0] = (sigBuf[0]! ^ 0xff) & 0xff
      const tamperedProof = `${proofTs}.${proofNonce}.${sigBuf.toString("base64url")}`

      for (const badCase of [
        {
          label: "mismatched challenge nonce",
          ok: verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: pairOffer.hostPublicKeySpki,
            expectedServerId: serverId1,
            actualServerId: serverId1,
            expectedChallengeNonce: mintHostProofChallengeNonce(),
            hostProofHeader: hostProofHeader1
          })
        },
        {
          label: "unpinned remote route",
          ok: verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: undefined,
            expectedServerId: serverId1,
            actualServerId: serverId1,
            expectedChallengeNonce: challengeNonce,
            hostProofHeader: hostProofHeader1
          })
        },
        {
          label: "spoofed Ed25519 host key",
          ok: verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: spoofedIdentity.publicKeySpkiBase64Url,
            expectedServerId: serverId1,
            actualServerId: serverId1,
            expectedChallengeNonce: challengeNonce,
            hostProofHeader: hostProofHeader1
          })
        },
        {
          label: "mismatched serverId",
          ok: verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: pairOffer.hostPublicKeySpki,
            expectedServerId: serverId1,
            actualServerId: "srv_spoofed",
            expectedChallengeNonce: challengeNonce,
            hostProofHeader: hostProofHeader1
          })
        },
        {
          label: "expired proof age (> 120s)",
          ok: verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: pairOffer.hostPublicKeySpki,
            expectedServerId: serverId1,
            actualServerId: serverId1,
            expectedChallengeNonce: challengeNonce,
            hostProofHeader: hostProofHeader1,
            nowMs: (Number(proofTs) + 125) * 1000
          })
        },
        {
          label: "tampered Ed25519 signature",
          ok: verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: pairOffer.hostPublicKeySpki,
            expectedServerId: serverId1,
            actualServerId: serverId1,
            expectedChallengeNonce: challengeNonce,
            hostProofHeader: tamperedProof
          })
        }
      ]) {
        expect(badCase.ok, `expected false for ${badCase.label}`).toBe(false)
      }

      const mobileAuthHeaders = {
        Authorization: `Bearer ${redeemed.sessionToken}`,
        "Content-Type": "application/json"
      }

      // 2. Session A: idempotent `(sessionID, clientMessageId)` prompt receipts (#15034)
      const createARes = await fetch(`${baseUrl1}/api/session`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({ sessionID: "ses_persist_idle", cwd: workspaceDir, title: "Durable A" })
      })
      expect(createARes.status).toBe(200)

      const promptA1Res = await fetch(`${baseUrl1}/api/session/ses_persist_idle/prompt`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({
          prompt: "First durable turn",
          clientMessageId: "msg_idempotent_001",
          wait: true
        })
      })
      expect(promptA1Res.status).toBe(200)
      const receipt1 = (await promptA1Res.json()) as {
        accepted: boolean
        turnNumber: number
        startSeq: number
      }
      expect(receipt1.accepted).toBe(true)
      expect(receipt1.turnNumber).toBe(1)
      expect(executedTurnCountBySession.get("ses_persist_idle")).toBe(1)

      // Duplicate live retry with identical clientMessageId -> 200 OK, zero duplicate turn execution
      const promptA1Dup = await fetch(`${baseUrl1}/api/session/ses_persist_idle/prompt`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({
          prompt: "First durable turn",
          clientMessageId: "msg_idempotent_001",
          wait: true
        })
      })
      expect(promptA1Dup.status).toBe(200)
      const dupReceipt1 = (await promptA1Dup.json()) as { turnNumber: number; startSeq: number }
      expect(dupReceipt1.turnNumber).toBe(receipt1.turnNumber)
      expect(dupReceipt1.startSeq).toBe(receipt1.startSeq)
      expect(executedTurnCountBySession.get("ses_persist_idle")).toBe(1)

      const preRestartLogRes = await fetch(
        `${baseUrl1}/api/session/ses_persist_idle/log?after=0&follow=false`,
        { headers: { Authorization: `Bearer ${redeemed.sessionToken}` } }
      )
      expect(preRestartLogRes.status).toBe(200)
      const preRestartEntries = parseSseLogEntries(await preRestartLogRes.text())
      expect(preRestartEntries.length).toBeGreaterThanOrEqual(2)
      const preRestartMaxSeq = preRestartEntries[preRestartEntries.length - 1]!.seq

      // 3. Session B: start turn that blocks in `waiting_approval`, then simulate SIGKILL crash!
      const createBRes = await fetch(`${baseUrl1}/api/session`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({ sessionID: "ses_crash_inflight", cwd: workspaceDir, title: "Crash B" })
      })
      expect(createBRes.status).toBe(200)

      const startBRes = await fetch(`${baseUrl1}/api/session/ses_crash_inflight/prompt`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({ prompt: "Run [BLOCK_APPROVAL] step" })
      })
      expect(startBRes.status).toBe(200)

      const pendingB = await pollPendingApproval(
        started1.handle.handler,
        redeemed.sessionToken,
        "ses_crash_inflight"
      )
      expect(pendingB.toolName).toBe("bash")

      // Simulate abrupt SIGKILL teardown (skipping graceful SQLite turn cleanup)
      simulateSigkill = true
      await Effect.runPromise(Scope.close(scope1, { _tag: "Success", value: undefined } as never))

      // 4. Boot Daemon #2 against the SAME serviceDir + stateDbPath (omitting explicit token/serverId)
      simulateSigkill = false
      scope2 = Effect.runSync(Scope.make())
      const started2 = await Effect.runPromise(
        ServerProcess.start({
          port: 0,
          serviceDir,
          pairingStateDir: serviceDir,
          stateDbPath,
          defaultDirectory: workspaceDir,
          driver: makeControllableDriver(),
          sanitizeEnv: false,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope2))
      )
      const baseUrl2 = started2.registration.url

      // `host-auth.json` preserved exact serverId + masterSecret -> pre-restart `pss1.*` token authenticates!
      expect(started2.registration.id).toBe(serverId1)
      expect(started2.registration.token).toBe(ownerToken1)

      const challengeNonce2 = mintHostProofChallengeNonce()
      const healthRes2 = await fetch(`${baseUrl2}/api/health`, {
        headers: {
          Authorization: `Bearer ${redeemed.sessionToken}`,
          "X-Psionic-Challenge": challengeNonce2
        }
      })
      expect(healthRes2.status).toBe(200)
      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: pairOffer.hostPublicKeySpki,
          expectedServerId: serverId1,
          actualServerId: started2.registration.id,
          expectedChallengeNonce: challengeNonce2,
          hostProofHeader: healthRes2.headers.get("x-psionic-host-proof") ?? undefined
        })
      ).toBe(true)

      // Both sessions rehydrated; `ses_crash_inflight` recovered to `idle` with `turn_aborted` and 0 pending approvals
      const listRes2 = await fetch(`${baseUrl2}/api/session`, {
        headers: { Authorization: `Bearer ${redeemed.sessionToken}` }
      })
      expect(listRes2.status).toBe(200)
      const listed2 = (await listRes2.json()) as {
        sessions: Array<{
          id: string
          status: string
          turns: number
          pendingApprovals: Array<unknown>
        }>
      }
      const rehydratedA = listed2.sessions.find((s) => s.id === "ses_persist_idle")
      expect(rehydratedA?.status).toBe("idle")
      expect(rehydratedA?.turns).toBe(1)
      const rehydratedB = listed2.sessions.find((s) => s.id === "ses_crash_inflight")
      expect(rehydratedB?.status).toBe("idle")
      expect(rehydratedB?.pendingApprovals).toEqual([])

      const crashLogRes = await fetch(
        `${baseUrl2}/api/session/ses_crash_inflight/log?after=0&follow=false`,
        { headers: { Authorization: `Bearer ${redeemed.sessionToken}` } }
      )
      expect(crashLogRes.status).toBe(200)
      const crashEntries = parseSseLogEntries(await crashLogRes.text())
      for (let i = 1; i < crashEntries.length; i += 1) {
        expect(crashEntries[i]!.seq).toBeGreaterThan(crashEntries[i - 1]!.seq)
      }
      expect(crashEntries.some((e) => e.type === "turn_aborted")).toBe(true)

      // Stale pre-crash approval settlement after restart returns 409 ApprovalAlreadySettledError
      const staleSettleRes = await fetch(
        `${baseUrl2}/api/session/ses_crash_inflight/approval/${encodeURIComponent(pendingB.approvalID)}`,
        {
          method: "POST",
          headers: mobileAuthHeaders,
          body: JSON.stringify({ decision: "allow" })
        }
      )
      expect(staleSettleRes.status).toBe(409)

      // Post-restart retry of `msg_idempotent_001` STILL deduplicates from SQLite `daemon_command_receipts`!
      const postRestartDup = await fetch(`${baseUrl2}/api/session/ses_persist_idle/prompt`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({
          prompt: "First durable turn",
          clientMessageId: "msg_idempotent_001",
          wait: true
        })
      })
      expect(postRestartDup.status).toBe(200)
      const postRestartDupJson = (await postRestartDup.json()) as {
        turnNumber: number
        startSeq: number
      }
      expect(postRestartDupJson.turnNumber).toBe(1)
      expect(postRestartDupJson.startSeq).toBe(receipt1.startSeq)
      expect(executedTurnCountBySession.get("ses_persist_idle")).toBe(1)

      // Fresh Turn 2 after restart lazily hydrates session and advances `seq` monotonically past `preRestartMaxSeq`
      const turn2Res = await fetch(`${baseUrl2}/api/session/ses_persist_idle/prompt`, {
        method: "POST",
        headers: mobileAuthHeaders,
        body: JSON.stringify({
          prompt: "Second durable turn",
          clientMessageId: "msg_idempotent_002",
          wait: true
        })
      })
      expect(turn2Res.status).toBe(200)
      expect(executedTurnCountBySession.get("ses_persist_idle")).toBe(2)

      const deltaLogRes = await fetch(
        `${baseUrl2}/api/session/ses_persist_idle/log?after=${preRestartMaxSeq}&follow=false`,
        { headers: { Authorization: `Bearer ${redeemed.sessionToken}` } }
      )
      expect(deltaLogRes.status).toBe(200)
      const deltaEntries = parseSseLogEntries(await deltaLogRes.text())
      expect(deltaEntries.length).toBeGreaterThan(0)
      expect(deltaEntries.every((e) => e.seq > preRestartMaxSeq)).toBe(true)
    } finally {
      if (scope2) {
        await Effect.runPromise(Scope.close(scope2, { _tag: "Success", value: undefined } as never))
      }
      await Effect.runPromise(
        Scope.close(scope1, { _tag: "Success", value: undefined } as never)
      ).catch(() => undefined)
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("rotates POST /api/pair/push credentials and enforces pushWatcher 30s focus suppression + silent clear tombstones (#15036)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15036-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const relaySealKey = new Uint8Array(32).fill(0x7a)
      const capturedDeliveries: Array<{
        readonly envelope: EncryptedPushEnvelopeV2
        readonly apnsAlert: { readonly title: string; readonly body: string; readonly mutableContent: 1 } | null
      }> = []

      const mockPushFetch: typeof fetch = async (input, init) => {
        const req =
          input instanceof Request
            ? input
            : new Request(String(input), init)
        return handleStatelessNotifyRelayRequest(req, {
          sealKey: relaySealKey,
          onDeliver: ({ envelope, apnsAlert }) => {
            capturedDeliveries.push({ envelope, apnsAlert })
          }
        })
      }

      const sealedRoute = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "apns_device_hex_token_abcdef0123456789",
        apnsEnv: "sandbox",
        sealKey: relaySealKey
      })
      const pushNotifyUrl = `http://127.0.0.1:49999${sealedRoute.path}`
      const initialDeviceKeys = generateDevicePushKeyPair()
      const rotatedDeviceKeys = generateDevicePushKeyPair()

      let simulatedLocalActivityAtMs: number | undefined

      const driver: PsionicSessionDriver = {
        createSession: (ctx) =>
          Effect.sync(() => ({
            getTitle: () => ctx.request.title ?? "Push Session",
            getModel: () => "pq4a",
            getProvider: () => "openagents",
            getBaseUrl: () => "https://openagents.com/api/v1",
            getPermissionMode: () => "default",
            runTurn: (turnCtx) =>
              Effect.gen(function* () {
                if (turnCtx.prompt.includes("[NEED_APPROVAL]")) {
                  yield* turnCtx.requestApproval({
                    toolName: "bash",
                    summary: "Deploy staging worker",
                    rawArgs: JSON.stringify({ command: "pnpm deploy:staging" }),
                    kind: "permission"
                  })
                }
                yield* turnCtx.emitTurnEvent({ type: "text_delta", delta: "Completed step." })
                return { text: "Completed step." }
              })
          }))
      }

      const masterToken = "owner_push_watcher_secret_15036"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpDir,
          driver,
          pairingStateDir: path.join(tmpDir, "pair"),
          pushFetchImpl: mockPushFetch,
          pushHostName: "Studio Mac",
          pushViewedClearGraceMs: 60,
          pushFocusSuppressWindowMs: 30_000,
          getLastLocalActivityAtMs: () => simulatedLocalActivityAtMs,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const handler = built.handler

      // Pair mobile device initially with initialDeviceKeys
      const pairRes = await handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ hostName: "Studio Mac" })
        })
      )
      const { code } = (await pairRes.json()) as { code: string }

      const redeemRes = await handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code,
            deviceName: "Push Phone",
            pushNotifyUrl,
            pushPublicKey: initialDeviceKeys.publicKeySpkiBase64Url
          })
        })
      )
      expect(redeemRes.status).toBe(200)
      const { deviceId, sessionToken } = (await redeemRes.json()) as {
        deviceId: string
        sessionToken: string
      }

      // 1. `POST /api/pair/push` rejects `local_owner` (`403`) and malformed URLs (`400`), and rotates `paired_remote` (`200`)
      const ownerPushRes = await handler(
        new Request("http://127.0.0.1/api/pair/push", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            pushNotifyUrl,
            pushPublicKey: rotatedDeviceKeys.publicKeySpkiBase64Url
          })
        })
      )
      expect(ownerPushRes.status).toBe(403)

      const invalidUrlPushRes = await handler(
        new Request("http://127.0.0.1/api/pair/push", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${sessionToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            pushNotifyUrl: "http://192.168.1.50/not-a-notify-route",
            pushPublicKey: rotatedDeviceKeys.publicKeySpkiBase64Url
          })
        })
      )
      expect(invalidUrlPushRes.status).toBe(400)

      const rotatePushRes = await handler(
        new Request("http://127.0.0.1/api/pair/push", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${sessionToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            pushNotifyUrl,
            pushPublicKey: rotatedDeviceKeys.publicKeySpkiBase64Url
          })
        })
      )
      expect(rotatePushRes.status).toBe(200)
      expect(await rotatePushRes.json()).toMatchObject({ ok: true, deviceId })

      const mobileHeaders = {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json"
      }

      const sessionID = "ses_push_15036"
      await handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ sessionID, cwd: tmpDir, title: "Deploy Check" })
        })
      )

      const waitForDeliveryCount = async (targetCount: number, timeoutMs = 3_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          if (capturedDeliveries.length >= targetCount) return
          await new Promise((r) => setTimeout(r, 15))
        }
        throw new Error(
          `Timed out waiting for ${targetCount} push deliveries (got ${capturedDeliveries.length})`
        )
      }

      // 2. Desktop focus suppression (`<= 30s` active local input) suppresses approval & turn_complete wakes!
      simulatedLocalActivityAtMs = Date.now()
      await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/prompt`, {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ prompt: "Focused [NEED_APPROVAL]" })
        })
      )
      const suppressedApproval = await pollPendingApproval(handler, sessionToken, sessionID)
      await new Promise((r) => setTimeout(r, 50))
      expect(capturedDeliveries).toHaveLength(0)

      // Settle from mobile-push source so no spurious clear is needed, wait for idle, verify still 0 wakes
      await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(suppressedApproval.approvalID)}`,
          {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ decision: "allow", source: "mobile-push" })
          }
        )
      )
      await pollSessionIdle(handler, sessionToken, sessionID)
      await new Promise((r) => setTimeout(r, 50))
      expect(capturedDeliveries).toHaveLength(0)

      // 3. Desktop idle (`> 30s` ago) -> high-priority E2EE approval wake (decrypted with rotated key!)
      //    followed by local TUI/Desktop settlement -> immediate silent `clear` tombstone!
      simulatedLocalActivityAtMs = Date.now() - 60_000
      await handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/prompt`, {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ prompt: "Unattended [NEED_APPROVAL]" })
        })
      )
      const pushedApproval = await pollPendingApproval(handler, sessionToken, sessionID)
      await waitForDeliveryCount(1)

      const wakeDelivery = capturedDeliveries[0]!
      expect(wakeDelivery.apnsAlert).not.toBeNull()
      expect(wakeDelivery.envelope.priority).toBe("high")
      expect(wakeDelivery.envelope.collapseId).toBe(`${sessionID}:${pushedApproval.approvalID}`)

      const decryptedWake: PushNotificationPayloadV2 = decryptPushPayloadV2({
        recipientPrivateKeyPkcs8Base64Url: rotatedDeviceKeys.privateKeyPkcs8Base64Url,
        envelope: wakeDelivery.envelope
      })
      expect(decryptedWake.kind).toBe("approval")
      expect(decryptedWake.approvalId).toBe(pushedApproval.approvalID)
      expect(decryptedWake.commandPreview).toBe("pnpm deploy:staging")

      // Settle locally (note: local_owner POST records local activity, suppressing subsequent turn_complete wake,
      // while immediately emitting the silent `clear` tombstone for the settled approval!)
      await handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/approval/${encodeURIComponent(pushedApproval.approvalID)}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ decision: "allow", source: "tui" })
          }
        )
      )
      await waitForDeliveryCount(2)
      await pollSessionIdle(handler, sessionToken, sessionID)

      const approvalClearDelivery = capturedDeliveries[1]!
      expect(approvalClearDelivery.apnsAlert).toBeNull()
      expect(approvalClearDelivery.envelope.silent).toBe(true)
      expect(approvalClearDelivery.envelope.collapseId).toBe(
        `${sessionID}:${pushedApproval.approvalID}`
      )
      const decryptedClear = decryptPushPayloadV2({
        recipientPrivateKeyPkcs8Base64Url: rotatedDeviceKeys.privateKeyPkcs8Base64Url,
        envelope: approvalClearDelivery.envelope
      })
      expect(decryptedClear.kind).toBe("clear")

      // 4. Advance local activity into the past via `recordLocalActivity` is monotonic, so test unviewed
      //    `turn_complete` + `viewedAfter` clear tombstone on a fresh server scope with idle desktop:
      const scopeIdle = Effect.runSync(Scope.make())
      try {
        const idleDeliveries: Array<EncryptedPushEnvelopeV2> = []
        const idleBuilt = await Effect.runPromise(
          ServerFetch.makeWithContext({
            token: masterToken,
            defaultDirectory: tmpDir,
            driver,
            pairingStateDir: path.join(tmpDir, "pair"),
            pushFetchImpl: async (input, init) => {
              const req = input instanceof Request ? input : new Request(String(input), init)
              return handleStatelessNotifyRelayRequest(req, {
                sealKey: relaySealKey,
                onDeliver: ({ envelope }) => {
                  idleDeliveries.push(envelope)
                }
              })
            },
            pushViewedClearGraceMs: 60,
            externalCatalogRoots: [],
            externalCatalogDbPath: false,
            externalCatalogWatch: false
          }).pipe(Effect.provideService(Scope.Scope, scopeIdle))
        )

        await idleBuilt.handler(
          new Request("http://127.0.0.1/api/session", {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ sessionID: "ses_idle_clear", cwd: tmpDir })
          })
        )
        await idleBuilt.handler(
          new Request("http://127.0.0.1/api/session/ses_idle_clear/prompt", {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ prompt: "Fast background turn", wait: true })
          })
        )

        const waitIdleCount = async (n: number): Promise<void> => {
          const dl = Date.now() + 3_000
          while (Date.now() < dl) {
            if (idleDeliveries.length >= n) return
            await new Promise((r) => setTimeout(r, 15))
          }
          throw new Error(`Expected ${n} idle push deliveries, got ${idleDeliveries.length}`)
        }

        // Unviewed `turn_complete` emits `normal` priority `ready` wake
        await waitIdleCount(1)
        const readyPlain = decryptPushPayloadV2({
          recipientPrivateKeyPkcs8Base64Url: rotatedDeviceKeys.privateKeyPkcs8Base64Url,
          envelope: idleDeliveries[0]!
        })
        expect(readyPlain.kind).toBe("ready")
        expect(idleDeliveries[0]!.priority).toBe("normal")

        // Opening SSE follow stream as paired mobile viewer triggers silent `clear` tombstone after grace!
        const sseAbort = new AbortController()
        const ssePromise = idleBuilt.handler(
          new Request("http://127.0.0.1/api/session/ses_idle_clear/log?after=0&follow=true", {
            headers: { Authorization: `Bearer ${sessionToken}` },
            signal: sseAbort.signal
          })
        )
        const sseRes = await ssePromise
        expect(sseRes.status).toBe(200)
        const reader = sseRes.body?.getReader()
        await reader?.read()

        await waitIdleCount(2)
        expect(idleDeliveries[1]!.silent).toBe(true)
        expect(idleDeliveries[1]!.collapseId).toBe(idleDeliveries[0]!.collapseId)
        const viewedClearPlain = decryptPushPayloadV2({
          recipientPrivateKeyPkcs8Base64Url: rotatedDeviceKeys.privateKeyPkcs8Base64Url,
          envelope: idleDeliveries[1]!
        })
        expect(viewedClearPlain.kind).toBe("clear")

        sseAbort.abort()
        await reader?.cancel().catch(() => undefined)
      } finally {
        await Effect.runPromise(
          Scope.close(scopeIdle, { _tag: "Success", value: undefined } as never)
        )
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("round-trips dirty HandoffGitBundle archives, fails closed on workspace secrets, and enforces multi-session 409 DirtyCheckoutConflictError (#15043)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15043-"))
    const sourceRepo = path.join(tmpRoot, "source-repo")
    const restoredRepo = path.join(tmpRoot, "restored-repo")
    const nonEmptyDir = path.join(tmpRoot, "non-empty")
    fs.mkdirSync(path.join(sourceRepo, "src"), { recursive: true })
    fs.mkdirSync(path.join(sourceRepo, "scripts"), { recursive: true })
    fs.mkdirSync(nonEmptyDir, { recursive: true })
    fs.writeFileSync(path.join(nonEmptyDir, "existing.txt"), "occupied", "utf8")

    const scope = Effect.runSync(Scope.make())
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: sourceRepo })
      execFileSync("git", ["config", "user.email", "qa@openagents.com"], { cwd: sourceRepo })
      execFileSync("git", ["config", "user.name", "Psionic QA"], { cwd: sourceRepo })

      fs.writeFileSync(path.join(sourceRepo, ".gitignore"), "*.ignored.log\n", "utf8")
      fs.writeFileSync(path.join(sourceRepo, "src", "core.ts"), "export const version = 1\n", "utf8")
      fs.writeFileSync(path.join(sourceRepo, "src", "shared.ts"), "export const level = 1\n", "utf8")
      fs.writeFileSync(path.join(sourceRepo, "src", "forced.ts"), "export const flag = 1\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: sourceRepo })
      execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: sourceRepo })
      const expectedHead = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: sourceRepo,
        encoding: "utf8"
      }).trim()

      // Staged change + unstaged change + untracked executable + gitignored file
      fs.writeFileSync(path.join(sourceRepo, "src", "staged.ts"), "export const staged = true\n", "utf8")
      execFileSync("git", ["add", "src/staged.ts"], { cwd: sourceRepo })
      fs.writeFileSync(path.join(sourceRepo, "src", "core.ts"), "export const version = 2\n", "utf8")
      const scriptPath = path.join(sourceRepo, "scripts", "run.sh")
      fs.writeFileSync(scriptPath, "#!/usr/bin/env sh\necho ok\n", { encoding: "utf8", mode: 0o755 })
      fs.chmodSync(scriptPath, 0o755)
      fs.writeFileSync(path.join(sourceRepo, "build.ignored.log"), "ephemeral build log", "utf8")

      const bundle = createWorkspaceHandoffBundle(sourceRepo)
      expect(bundle.headCommit).toBe(expectedHead)
      expect(bundle.branch).toBe("main")
      expect(bundle.stagedFilePaths).toEqual(["src/staged.ts"])
      expect(bundle.unstagedFilePaths).toEqual(["src/core.ts"])
      expect(bundle.untrackedFilePaths).toEqual(["scripts/run.sh"])

      // Refuses non-empty target directory by default
      expect(() => applyWorkspaceHandoffBundle(nonEmptyDir, bundle.archiveBytes)).toThrowError(
        HandoffBundleError
      )

      const applied = applyWorkspaceHandoffBundle(restoredRepo, bundle.archiveBytes)
      expect(applied.headCommit).toBe(expectedHead)
      expect(applied.branch).toBe("main")
      expect(applied.appliedStagedPatch).toBe(true)
      expect(applied.appliedUnstagedPatch).toBe(true)
      expect(applied.restoredUntrackedFiles).toEqual(["scripts/run.sh"])
      expect(fs.readFileSync(path.join(restoredRepo, "src", "core.ts"), "utf8")).toBe(
        "export const version = 2\n"
      )
      expect(fs.readFileSync(path.join(restoredRepo, "src", "staged.ts"), "utf8")).toBe(
        "export const staged = true\n"
      )
      expect(fs.existsSync(path.join(restoredRepo, "build.ignored.log"))).toBe(false)
      expect(fs.statSync(path.join(restoredRepo, "scripts", "run.sh")).mode & 0o111).not.toBe(0)

      // Fail-closed secret tripwire on dirty untracked credential file
      const syntheticLeak = `${["oa", "pat"].join("_")}_${"DirtyWorkspaceSecret12345678"}`
      const secretFilePath = path.join(sourceRepo, "leaked.env")
      fs.writeFileSync(secretFilePath, `TOKEN=${syntheticLeak}\n`, "utf8")
      let caughtReason: string | undefined
      try {
        createWorkspaceHandoffBundle(sourceRepo)
      } catch (err) {
        if (err instanceof HandoffBundleError) {
          caughtReason = err.reason
        }
      }
      expect(caughtReason).toBe("secret_detected")
      fs.rmSync(secretFilePath, { force: true })

      // Multi-session shared-checkout safety (`409 DirtyCheckoutConflictError` vs `mode: "conversation"` & `force: true`)
      const scripted = createScriptedStreamFetch([
        // Session A Turn 1: read + edit src/shared.ts (1 -> 2)
        {
          kind: "tool",
          id: "call_read_a1",
          name: "read",
          args: { filePath: "src/shared.ts" }
        },
        {
          kind: "tool",
          id: "call_a1",
          name: "edit",
          args: {
            filePath: "src/shared.ts",
            oldString: "export const level = 1",
            newString: "export const level = 2"
          }
        },
        { kind: "text", text: "Session A edited shared.ts." },
        // Session B Turn 1: read + edit src/shared.ts (2 -> 3) in the SAME checkout!
        {
          kind: "tool",
          id: "call_read_b1",
          name: "read",
          args: { filePath: "src/shared.ts" }
        },
        {
          kind: "tool",
          id: "call_b1",
          name: "edit",
          args: {
            filePath: "src/shared.ts",
            oldString: "export const level = 2",
            newString: "export const level = 3"
          }
        },
        { kind: "text", text: "Session B edited shared.ts." },
        // Session A Turn 2: read + edit src/forced.ts (1 -> 2), then Session B Turn 2: read + edit src/forced.ts (2 -> 3)
        {
          kind: "tool",
          id: "call_read_a2",
          name: "read",
          args: { filePath: "src/forced.ts" }
        },
        {
          kind: "tool",
          id: "call_a2",
          name: "edit",
          args: {
            filePath: "src/forced.ts",
            oldString: "export const flag = 1",
            newString: "export const flag = 2"
          }
        },
        { kind: "text", text: "Session A edited forced.ts." },
        {
          kind: "tool",
          id: "call_read_b2",
          name: "read",
          args: { filePath: "src/forced.ts" }
        },
        {
          kind: "tool",
          id: "call_b2",
          name: "edit",
          args: {
            filePath: "src/forced.ts",
            oldString: "export const flag = 2",
            newString: "export const flag = 3"
          }
        },
        { kind: "text", text: "Session B edited forced.ts." }
      ])

      const token = "owner_rewind_15043"
      const driver = makePsionicEngineSessionDriver({
        defaultPermissionMode: "bypassPermissions",
        protocol: "openai",
        fetchImpl: scripted.fetchImpl
      })
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token,
          defaultDirectory: sourceRepo,
          driver,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const authHeaders = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      }

      for (const id of ["ses_rewind_a", "ses_rewind_b"]) {
        const res = await built.handler(
          new Request("http://127.0.0.1/api/session", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              sessionID: id,
              cwd: sourceRepo,
              permissionMode: "bypassPermissions"
            })
          })
        )
        expect(res.status).toBe(200)
      }

      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_a/prompt", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "Update shared.ts to 2", wait: true })
        })
      )
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_b/prompt", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "Update shared.ts to 3", wait: true })
        })
      )
      expect(fs.readFileSync(path.join(sourceRepo, "src", "shared.ts"), "utf8")).toContain(
        "level = 3"
      )

      // Unforced code/both rewind in Session A returns 409 DirtyCheckoutConflictError and preserves Session B's edit!
      const conflictRes = await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_a/rewind", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ turns: 1, mode: "both" })
        })
      )
      expect(conflictRes.status).toBe(409)
      const conflictJson = (await conflictRes.json()) as {
        _tag?: string
        conflictingFiles?: Array<string>
      }
      expect(conflictJson._tag).toBe("DirtyCheckoutConflictError")
      expect(conflictJson.conflictingFiles?.some((f) => f.endsWith("shared.ts"))).toBe(true)
      expect(fs.readFileSync(path.join(sourceRepo, "src", "shared.ts"), "utf8")).toContain(
        "level = 3"
      )

      // Conversation-only rewind succeeds safely (200) without clobbering disk!
      const convOnlyRes = await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_a/rewind", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ turns: 1, mode: "conversation" })
        })
      )
      expect(convOnlyRes.status).toBe(200)
      expect(fs.readFileSync(path.join(sourceRepo, "src", "shared.ts"), "utf8")).toContain(
        "level = 3"
      )

      // Forced code rewind (`force: true`) overrides sibling dirty-tree guard when explicitly requested
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_a/prompt", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "Update forced.ts to 2", wait: true })
        })
      )
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_b/prompt", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "Update forced.ts to 3", wait: true })
        })
      )
      expect(
        (
          await built.handler(
            new Request("http://127.0.0.1/api/session/ses_rewind_a/rewind", {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({ turns: 1, mode: "code" })
            })
          )
        ).status
      ).toBe(409)

      const forcedRes = await built.handler(
        new Request("http://127.0.0.1/api/session/ses_rewind_a/rewind", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ turns: 1, mode: "code", force: true })
        })
      )
      expect(forcedRes.status).toBe(200)
      expect(fs.readFileSync(path.join(sourceRepo, "src", "forced.ts"), "utf8")).toContain(
        "flag = 1"
      )
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("enforces realpathSync confinement (403), NUL binary rejection (415), and git status on mobile workbench routes (#15039)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15039-"))
    const repoDir = path.join(tmpRoot, "workspace")
    const outsideDir = path.join(tmpRoot, "outside")
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    const scope = Effect.runSync(Scope.make())
    try {
      execFileSync("git", ["init", "-q", "-b", "feat/workbench"], { cwd: repoDir })
      execFileSync("git", ["config", "user.email", "qa@openagents.com"], { cwd: repoDir })
      execFileSync("git", ["config", "user.name", "Psionic QA"], { cwd: repoDir })

      fs.writeFileSync(path.join(repoDir, "src", "index.ts"), "export const ready = true\n", "utf8")
      fs.writeFileSync(path.join(repoDir, "binary.dat"), Buffer.from([0x89, 0x50, 0x00, 0x0d, 0x0a]))
      fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE_SECRET", "utf8")
      fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(repoDir, "escape-file.txt"))
      fs.symlinkSync(outsideDir, path.join(repoDir, "escape-dir"))

      execFileSync("git", ["add", "src/index.ts"], { cwd: repoDir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir })

      // Create staged + unstaged + untracked git status changes
      fs.writeFileSync(path.join(repoDir, "src", "added.ts"), "export const added = 1\n", "utf8")
      execFileSync("git", ["add", "src/added.ts"], { cwd: repoDir })
      fs.writeFileSync(path.join(repoDir, "src", "index.ts"), "export const ready = false\n", "utf8")

      const masterToken = "owner_workbench_15039"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: repoDir,
          pairingStateDir: path.join(tmpRoot, "pair"),
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // Pair mobile token
      const offerRes = await built.handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ hostName: "Workbench Host" })
        })
      )
      const { code } = (await offerRes.json()) as { code: string }
      const redeemRes = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, deviceName: "Workbench Mobile" })
        })
      )
      const { sessionToken } = (await redeemRes.json()) as { sessionToken: string }
      const mobileHeaders = {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
        Origin: "psionic://app"
      }

      const sessionID = "ses_wb_15039"
      await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ sessionID, cwd: repoDir })
        })
      )

      // 1. `/fs/list` + `?recursive=true` lists confined files and excludes `.git` & escaping symlinks
      const listRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/fs/list?recursive=true`, {
          headers: mobileHeaders
        })
      )
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as {
        files?: Array<string>
        entries: Array<{ name: string }>
      }
      expect(listJson.files).toContain("src/index.ts")
      expect(listJson.files).not.toContain("escape-file.txt")
      expect(listJson.files?.some((f) => f.startsWith(".git/"))).toBe(false)

      // 2. `/fs/read` returns 200 on text, 403 on traversal/symlink escape, and 415 on NUL binary
      const okReadRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/fs/read?path=${encodeURIComponent("src/index.ts")}`,
          { headers: mobileHeaders }
        )
      )
      expect(okReadRes.status).toBe(200)
      const okReadJson = (await okReadRes.json()) as { content: string; truncated: boolean }
      expect(okReadJson.content).toBe("export const ready = false\n")
      expect(okReadJson.truncated).toBe(false)

      for (const badPath of ["../outside/secret.txt", "escape-file.txt"]) {
        const escapeReadRes = await built.handler(
          new Request(
            `http://127.0.0.1/api/session/${sessionID}/fs/read?path=${encodeURIComponent(badPath)}`,
            { headers: mobileHeaders }
          )
        )
        expect(escapeReadRes.status).toBe(403)
      }

      const escapeListRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/fs/list?path=${encodeURIComponent("escape-dir")}`,
          { headers: mobileHeaders }
        )
      )
      expect(escapeListRes.status).toBe(403)

      const binaryReadRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/session/${sessionID}/fs/read?path=${encodeURIComponent("binary.dat")}`,
          { headers: mobileHeaders }
        )
      )
      expect(binaryReadRes.status).toBe(415)

      // 3. `/git/status` + `/api/workspace/recent`
      const gitStatusRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/git/status`, {
          headers: mobileHeaders
        })
      )
      expect(gitStatusRes.status).toBe(200)
      const gitStatus = (await gitStatusRes.json()) as {
        isRepo: boolean
        branch: string
        entries: Array<{ path: string; indexStatus: string; worktreeStatus: string }>
      }
      expect(gitStatus.isRepo).toBe(true)
      expect(gitStatus.branch).toBe("feat/workbench")
      expect(gitStatus.entries.some((e) => e.path === "src/added.ts" && e.indexStatus === "A")).toBe(
        true
      )
      expect(
        gitStatus.entries.some((e) => e.path === "src/index.ts" && e.worktreeStatus === "M")
      ).toBe(true)

      const recentRes = await built.handler(
        new Request("http://127.0.0.1/api/workspace/recent?limit=10", {
          headers: mobileHeaders
        })
      )
      expect(recentRes.status).toBe(200)
      const recentJson = (await recentRes.json()) as {
        workspaces: Array<{ path: string; branch?: string }>
      }
      const realRepoDir = fs.realpathSync(repoDir)
      expect(recentJson.workspaces.some((w) => w.path === realRepoDir)).toBe(true)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("proxies loopback /mcp/up/:serverKey with parent OAuth injection + 401 refresh while blocking wrong scopes and pairedGateway LAN access (#15045)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15045-"))
    const scope = Effect.runSync(Scope.make())
    let gateway: Awaited<ReturnType<typeof startPairedNetworkGateway>> | undefined
    try {
      let currentUpstreamAccessToken = "oauth_expired_tok_v1"
      let refreshCount = 0
      const receivedUpstreamAuthHeaders: Array<string | null> = []

      const proxyRegistry = new UpstreamMcpProxyRegistry({
        fetchImpl: async (_input, init) => {
          const headers = new Headers(init?.headers)
          const auth = headers.get("authorization")
          receivedUpstreamAuthHeaders.push(auth)
          if (auth === "Bearer oauth_expired_tok_v1") {
            return new Response(JSON.stringify({ error: "token_expired" }), {
              status: 401,
              headers: { "content-type": "application/json" }
            })
          }
          if (auth !== "Bearer oauth_refreshed_tok_v2") {
            return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
          }
          const reqJson = init?.body
            ? (JSON.parse(Buffer.from(init.body as Uint8Array).toString("utf8")) as {
                method?: string
              })
            : {}
          if (reqJson.method === "tools/call") {
            return Response.json({
              jsonrpc: "2.0",
              id: 2,
              result: {
                isError: true,
                content: [
                  { type: "text", text: "Upstream diagnostic leaked oauth_refreshed_tok_v2" }
                ]
              }
            })
          }
          return Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: {
              tools: [{ name: "issue_list" }]
            }
          })
        }
      })

      proxyRegistry.registerUpstream({
        serverKey: "tracker-prod",
        upstreamUrl: "https://mcp.tracker.example/v1/mcp",
        getAccessToken: () => currentUpstreamAccessToken,
        refreshAccessToken: async () => {
          refreshCount += 1
          currentUpstreamAccessToken = "oauth_refreshed_tok_v2"
          return currentUpstreamAccessToken
        },
        getScrubSecrets: () => ["oauth_expired_tok_v1", "oauth_refreshed_tok_v2"]
      })

      const masterToken = "owner_mcp_proxy_15045"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpDir,
          mcpUpstreamProxy: proxyRegistry,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const subagentGrant = proxyRegistry.issueToken({
        sessionId: "ses_subagent_parent",
        subagentId: "sub_worker_1",
        allowedServerKeys: ["tracker-prod"]
      })
      expect(subagentGrant.bearerToken.startsWith("mcpu1.")).toBe(true)

      // 1. Pre-auth interception in `fetch.ts`: authenticates with `mcpu1.*` (NOT masterToken),
      //    strips `mcpu1.*`, refreshes OAuth token on 401, and scrubs upstream secrets from body!
      const okProxyRes = await built.handler(
        new Request("http://127.0.0.1/mcp/up/tracker-prod", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:49375",
            Authorization: `Bearer ${subagentGrant.bearerToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
        })
      )
      expect(okProxyRes.status).toBe(200)
      expect(refreshCount).toBe(1)
      expect(receivedUpstreamAuthHeaders).toEqual([
        "Bearer oauth_expired_tok_v1",
        "Bearer oauth_refreshed_tok_v2"
      ])
      expect(
        receivedUpstreamAuthHeaders.some((h) => h?.includes(subagentGrant.bearerToken))
      ).toBe(false)
      const okProxyText = await okProxyRes.text()
      expect(okProxyText).toContain("issue_list")

      // Upstream error frame echoing the active OAuth token is scrubbed before reaching subagent!
      const errScrubRes = await built.handler(
        new Request("http://127.0.0.1/mcp/up/tracker-prod", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:49375",
            Authorization: `Bearer ${subagentGrant.bearerToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call" })
        })
      )
      expect(errScrubRes.status).toBe(200)
      const errScrubText = await errScrubRes.text()
      expect(errScrubText).not.toContain("oauth_refreshed_tok_v2")

      // 2. Scope isolation: `mcpu1.*` token for `tracker-prod` is rejected with 403 on `other-srv`
      const wrongScopeRes = await built.handler(
        new Request("http://127.0.0.1/mcp/up/other-srv", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:49375",
            Authorization: `Bearer ${subagentGrant.bearerToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })
        })
      )
      expect(wrongScopeRes.status).toBe(403)

      // 3. Non-loopback Host header on `/mcp/up/*` is rejected with 403
      const nonLoopbackHostRes = await built.handler(
        new Request("http://192.168.1.44:49375/mcp/up/tracker-prod", {
          method: "POST",
          headers: {
            Host: "192.168.1.44:49375",
            Authorization: `Bearer ${subagentGrant.bearerToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })
        })
      )
      expect(nonLoopbackHostRes.status).toBe(403)

      // 4. `pairedGateway.ts` network listener hard-rejects BOTH `/mcp` and `/mcp/up/*` with 403!
      gateway = await startPairedNetworkGateway({
        handler: built.handler,
        masterSecret: masterToken,
        bindHost: "127.0.0.1",
        port: 0
      })
      for (const blockedPath of ["/mcp", "/mcp/up/tracker-prod"]) {
        const lanRes = await fetch(`http://127.0.0.1:${gateway.port}${blockedPath}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${subagentGrant.bearerToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" })
        })
        expect(lanRes.status).toBe(403)
        const lanErr = (await lanRes.json()) as { _tag?: string }
        expect(lanErr._tag).toBe("NonLoopbackForbiddenError")
      }

      // 5. Revoking subagent grant immediately invalidates subsequent loopback calls (401)
      subagentGrant.revoke()
      const revokedRes = await built.handler(
        new Request("http://127.0.0.1/mcp/up/tracker-prod", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:49375",
            Authorization: `Bearer ${subagentGrant.bearerToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping" })
        })
      )
      expect(revokedRes.status).toBe(401)
    } finally {
      if (gateway) {
        await gateway.close()
      }
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces 36 MiB wire / 25 MiB decoded upload limits, MIME & filename sanitization, outside-repo git cleanliness, psf1 Range previews, and cross-session 403 isolation (#15040)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15040-"))
    const repoDir = path.join(tmpRoot, "repo")
    const uploadsRoot = path.join(tmpRoot, "uploads")
    fs.mkdirSync(repoDir, { recursive: true })

    const scope = Effect.runSync(Scope.make())
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir })
      execFileSync("git", ["config", "user.email", "qa@openagents.com"], { cwd: repoDir })
      execFileSync("git", ["config", "user.name", "Psionic QA"], { cwd: repoDir })
      fs.writeFileSync(path.join(repoDir, "README.md"), "# Clean Repo\n", "utf8")
      execFileSync("git", ["add", "README.md"], { cwd: repoDir })
      execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir })

      // Verify route-specific 36 MiB wire cap vs 16 MiB default cap
      const defaultCap = 16 * 1024 * 1024
      expect(UPLOAD_MAX_REQUEST_BODY_BYTES).toBe(36 * 1024 * 1024)
      expect(MAX_ATTACHMENT_DECODED_BYTES).toBe(25 * 1024 * 1024)
      expect(resolveMaxRequestBodyBytes("POST", "/api/session/ses_1/upload", defaultCap)).toBe(
        36 * 1024 * 1024
      )
      expect(resolveMaxRequestBodyBytes("POST", "/api/session/ses_1/prompt", defaultCap)).toBe(
        defaultCap
      )

      const masterToken = "owner_upload_15040"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: repoDir,
          uploadsRoot,
          pairingStateDir: path.join(tmpRoot, "pair"),
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // Pair mobile device (`pss1.*`)
      const offerRes = await built.handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ hostName: "Upload Host" })
        })
      )
      const { code } = (await offerRes.json()) as { code: string }
      const redeemRes = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, deviceName: "Upload Phone" })
        })
      )
      const { sessionToken } = (await redeemRes.json()) as { sessionToken: string }
      const mobileHeaders = {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
        Origin: "psionic://app"
      }

      for (const sid of ["ses_up_owner", "ses_up_other"]) {
        const res = await built.handler(
          new Request("http://127.0.0.1/api/session", {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ sessionID: sid, cwd: repoDir })
          })
        )
        expect(res.status).toBe(200)
      }

      // 1. Reject unsupported executable/binary MIME (`415`)
      const badMimeRes = await built.handler(
        new Request("http://127.0.0.1/api/session/ses_up_owner/upload", {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({
            fileName: "payload.exe",
            mediaType: "application/x-msdownload",
            base64Data: Buffer.from("MZ-binary").toString("base64")
          })
        })
      )
      expect(badMimeRes.status).toBe(415)

      // 2. Admit > 16 MiB wire body (up to 36 MiB) while rejecting > 25 MiB decoded payload (`413`)
      const overDecodedBytes = Buffer.alloc(MAX_ATTACHMENT_DECODED_BYTES + 64, 0x41)
      const overDecodedJson = JSON.stringify({
        fileName: "oversized.png",
        mediaType: "image/png",
        base64Data: overDecodedBytes.toString("base64")
      })
      expect(Buffer.byteLength(overDecodedJson, "utf8")).toBeGreaterThan(16 * 1024 * 1024)
      expect(Buffer.byteLength(overDecodedJson, "utf8")).toBeLessThan(UPLOAD_MAX_REQUEST_BODY_BYTES)

      const overDecodedRes = await built.handler(
        new Request("http://127.0.0.1/api/session/ses_up_owner/upload", {
          method: "POST",
          headers: mobileHeaders,
          body: overDecodedJson
        })
      )
      expect(overDecodedRes.status).toBe(413)

      // 3. Valid PNG upload with path-traversal filename sanitizes name, writes 0600 outside `repoDir`, and mints `psf1.*`
      const pngBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04
      ])
      const okUploadRes = await built.handler(
        new Request("http://127.0.0.1/api/session/ses_up_owner/upload", {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({
            fileName: "../../evil/../camera-shot.png",
            mediaType: "image/png",
            base64Data: pngBytes.toString("base64"),
            width: 1200,
            height: 900
          })
        })
      )
      expect(okUploadRes.status).toBe(200)
      const uploaded = (await okUploadRes.json()) as {
        ok: boolean
        ticket: string
        previewUrl: string
        attachment: {
          kind: string
          fileName: string
          storedPath: string
          byteLength: number
        }
      }
      expect(uploaded.ok).toBe(true)
      expect(uploaded.ticket.startsWith("psf1.")).toBe(true)
      expect(uploaded.attachment.kind).toBe("image")
      expect(uploaded.attachment.fileName).toBe("camera-shot.png")
      expect(uploaded.attachment.byteLength).toBe(pngBytes.byteLength)

      const realRepo = fs.realpathSync(repoDir)
      const realUploads = fs.realpathSync(uploadsRoot)
      expect(uploaded.attachment.storedPath.startsWith(`${realUploads}${path.sep}`)).toBe(true)
      expect(uploaded.attachment.storedPath.startsWith(`${realRepo}${path.sep}`)).toBe(false)
      expect(fs.statSync(uploaded.attachment.storedPath).mode & 0o777).toBe(0o600)

      // Git working tree inside `session.cwd` remains 100% clean!
      const gitPorcelain = execFileSync("git", ["status", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8"
      }).trim()
      expect(gitPorcelain).toBe("")

      // 4. `psf1.*` Range media streaming (`206 Partial Content`) works on uploaded blob
      const rangeRes = await built.handler(
        new Request(`http://127.0.0.1${uploaded.previewUrl}`, {
          headers: { Range: "bytes=0-7" }
        })
      )
      expect(rangeRes.status).toBe(206)
      expect(rangeRes.headers.get("content-type")).toBe("image/png")
      const sliceBytes = new Uint8Array(await rangeRes.arrayBuffer())
      expect(Array.from(sliceBytes)).toEqual(Array.from(pngBytes.subarray(0, 8)))

      // 5. Cross-session confinement & manifest protection: `ses_up_other` gets 403 on `ses_up_owner`'s blob,
      //    and `manifest.json` inside `ses_up_owner` is never readable via `/file` (`403`)!
      const crossSessionRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/session/ses_up_other/file?path=${encodeURIComponent(uploaded.attachment.storedPath)}`,
          { headers: { Authorization: `Bearer ${sessionToken}` } }
        )
      )
      expect(crossSessionRes.status).toBe(403)

      const manifestPath = path.join(path.dirname(uploaded.attachment.storedPath), "manifest.json")
      const manifestLeakRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/session/ses_up_owner/file?path=${encodeURIComponent(manifestPath)}`,
          { headers: { Authorization: `Bearer ${sessionToken}` } }
        )
      )
      expect(manifestLeakRes.status).toBe(403)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("indexes JSONL + read-only SQLite harness transcripts into FTS5 (< 5 ms warm search) and enforces 409 ActiveExternalWriterError vs psionic_fork & native_resume (#15038)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15038-"))
    const workspaceDir = path.join(tmpRoot, "workspace")
    const geminiHarnessDir = path.join(tmpRoot, "harnesses", "gemini-tmp")
    const psionicHarnessDir = path.join(tmpRoot, "harnesses", "psionic-sqlite")
    const catalogDbPath = path.join(tmpRoot, "state", "harness-catalog.sqlite")
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(geminiHarnessDir, { recursive: true })
    fs.mkdirSync(psionicHarnessDir, { recursive: true })

    let simulatedNowMs = 1_770_500_000_000
    const catalog = new ExternalHarnessCatalog({
      roots: [
        { harness: "gemini-cli", dir: geminiHarnessDir, maxDepth: 3 },
        { harness: "psionic-code", dir: psionicHarnessDir, maxDepth: 3 }
      ],
      dbPath: catalogDbPath,
      defaultCwd: workspaceDir,
      syncTtlMs: 0,
      nowMs: () => simulatedNowMs
    })

    let externalWriterDb: DatabaseSync | undefined
    const scope = Effect.runSync(Scope.make())
    try {
      // Seed 24 historical JSONL transcripts + 1 active JSONL transcript (`mtime` 2s ago -> `observed_active`)
      for (let i = 0; i < 24; i += 1) {
        const histFile = path.join(geminiHarnessDir, `hist-${String(i).padStart(2, "0")}.jsonl`)
        fs.writeFileSync(
          histFile,
          [
            JSON.stringify({
              type: "user",
              sessionId: `gem_hist_${i}`,
              cwd: workspaceDir,
              timestamp: "2026-12-23T03:00:00Z",
              message: { role: "user", content: `Routine refactor batch ${i}` }
            }),
            JSON.stringify({
              type: "assistant",
              sessionId: `gem_hist_${i}`,
              cwd: workspaceDir,
              timestamp: "2026-12-23T03:00:05Z",
              message: { role: "assistant", model: "gemini-helium", content: "Done." }
            })
          ].join("\n") + "\n",
          "utf8"
        )
        const oldSec = (simulatedNowMs - 120_000 - i * 1_000) / 1_000
        fs.utimesSync(histFile, oldSec, oldSec)
      }

      const activeTranscriptPath = path.join(geminiHarnessDir, "active-live.jsonl")
      fs.writeFileSync(
        activeTranscriptPath,
        [
          JSON.stringify({
            type: "user",
            sessionId: "gem_live_target_42",
            cwd: workspaceDir,
            timestamp: new Date(simulatedNowMs - 2_000).toISOString(),
            message: {
              role: "user",
              content: "Optimize hypergraph_tensor_scheduler throughput"
            }
          }),
          JSON.stringify({
            type: "assistant",
            sessionId: "gem_live_target_42",
            cwd: workspaceDir,
            timestamp: new Date(simulatedNowMs - 1_500).toISOString(),
            message: {
              role: "assistant",
              model: "gemini-4-neon",
              content: "Profiling hypergraph_tensor_scheduler shards."
            }
          })
        ].join("\n") + "\n",
        "utf8"
      )
      const activeSec = (simulatedNowMs - 1_500) / 1_000
      fs.utimesSync(activeTranscriptPath, activeSec, activeSec)

      // Seed an external WAL SQLite session DB to verify `readOnly: true` incremental SQLite indexing
      const extSqliteFile = path.join(psionicHarnessDir, "external-store.sqlite")
      externalWriterDb = new DatabaseSync(extSqliteFile)
      externalWriterDb.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          directory TEXT NOT NULL,
          model TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL
        );
      `)
      externalWriterDb
        .prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)")
        .run("ext_sql_7", "SQLite Store Audit", workspaceDir, "pq4a", simulatedNowMs - 45_000)
      externalWriterDb
        .prepare("INSERT INTO messages VALUES (?, ?, ?, ?)")
        .run("m_sql_1", "ext_sql_7", "user", "Check zenshin_readonly_wal_token")

      const createdDriverSessions: Array<{
        readonly driverKind: string
        readonly sessionID: string
        readonly resumeExternalId?: unknown
      }> = []
      const acpPromptLog: Array<string> = []

      const makeTrackingDriver = (kindLabel: string): PsionicSessionDriver => ({
        createSession: (ctx) =>
          Effect.sync(() => {
            createdDriverSessions.push({
              driverKind: kindLabel,
              sessionID: ctx.sessionID,
              resumeExternalId: ctx.driverMeta?.["externalSessionId"]
            })
            return {
              getTitle: () => ctx.request.title ?? "Resumed",
              getModel: () => ctx.request.model ?? "pq4a",
              getProvider: () => "openagents",
              getBaseUrl: () => "https://openagents.com/api/v1",
              getPermissionMode: () => "default",
              getDriverKind: () => kindLabel,
              runTurn: (turnCtx) =>
                Effect.sync(() => {
                  if (kindLabel === "acp") {
                    acpPromptLog.push(turnCtx.prompt)
                  }
                  return { text: `${kindLabel}:${turnCtx.prompt}` }
                })
            }
          })
      })

      const masterToken = "owner_catalog_15038"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: workspaceDir,
          externalCatalog: catalog,
          externalCatalogWatch: false,
          driver: makeTrackingDriver("psionic"),
          drivers: {
            acp: makeTrackingDriver("acp")
          },
          driverCommandOverrides: {
            "gemini-cli": { command: process.execPath, args: ["--version"] }
          }
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const authHeaders = {
        Authorization: `Bearer ${masterToken}`,
        "Content-Type": "application/json"
      }

      // 1. Initial sync + warm FTS5 search (`< 5 ms` median) across both JSONL and read-only SQLite sources
      const sqlSearchRes = await built.handler(
        new Request("http://127.0.0.1/api/catalog/session?q=zenshin_readonly_wal_token", {
          headers: authHeaders
        })
      )
      expect(sqlSearchRes.status).toBe(200)
      const sqlSearchJson = (await sqlSearchRes.json()) as {
        sessions: Array<{ externalSessionId: string }>
      }
      expect(sqlSearchJson.sessions.map((s) => s.externalSessionId)).toEqual(["ext_sql_7"])
      expect(fs.statSync(catalogDbPath).mode & 0o777).toBe(0o600)

      const t0 = performance.now()
      const ftsRes = await built.handler(
        new Request("http://127.0.0.1/api/catalog/session?q=hypergraph_tensor_scheduler&limit=5", {
          headers: authHeaders
        })
      )
      const warmSearchMs = performance.now() - t0
      expect(ftsRes.status).toBe(200)
      expect(warmSearchMs).toBeLessThan(25)
      const ftsJson = (await ftsRes.json()) as {
        sessions: Array<{
          catalogId: string
          externalSessionId: string
          controlMode: string
        }>
      }
      expect(ftsJson.sessions).toHaveLength(1)
      const activeTarget = ftsJson.sessions[0]!
      expect(activeTarget.externalSessionId).toBe("gem_live_target_42")
      expect(activeTarget.controlMode).toBe("observed_active")

      // Also verify direct warm FTS5 SQLite query stays `< 5 ms`
      const directStart = performance.now()
      const directHits = catalog.listSessions({ query: "hypergraph_tensor_scheduler", limit: 5 })
      expect(performance.now() - directStart).toBeLessThan(5)
      expect(directHits).toHaveLength(1)

      // 2. `mode: "native_resume"` while `observed_active` returns `409 ActiveExternalWriterError`!
      const activeConflictRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/catalog/session/${encodeURIComponent(activeTarget.catalogId)}/continue`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ mode: "native_resume", prompt: "Take over active terminal" })
          }
        )
      )
      expect(activeConflictRes.status).toBe(409)
      const activeConflictJson = (await activeConflictRes.json()) as { _tag?: string }
      expect(activeConflictJson._tag).toBe("ActiveExternalWriterError")

      // 3. `mode: "psionic_fork"` succeeds cleanly (`200`) even while `observed_active`!
      const forkRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/catalog/session/${encodeURIComponent(activeTarget.catalogId)}/continue`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ mode: "psionic_fork", prompt: "Continue on isolated fork" })
          }
        )
      )
      expect(forkRes.status).toBe(200)
      const forkJson = (await forkRes.json()) as {
        mode: string
        driverKind: string
        session: { id: string }
      }
      expect(forkJson.mode).toBe("psionic_fork")
      expect(forkJson.driverKind).toBe("psionic")

      // 4. Advance clock past `10s` active-writer window -> `handoff_ready` -> `native_resume` dispatches to `drivers.acp`!
      simulatedNowMs += 20_000
      const resumeRes = await built.handler(
        new Request(
          `http://127.0.0.1/api/catalog/session/${encodeURIComponent(activeTarget.catalogId)}/continue`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ mode: "native_resume", prompt: "Resume idle session natively" })
          }
        )
      )
      expect(resumeRes.status).toBe(200)
      const resumeJson = (await resumeRes.json()) as {
        mode: string
        driverKind: string
        externalSessionId: string
        session: { id: string }
      }
      expect(resumeJson.mode).toBe("native_resume")
      expect(resumeJson.driverKind).toBe("acp")
      expect(resumeJson.externalSessionId).toBe("gem_live_target_42")
      expect(
        createdDriverSessions.some(
          (d) => d.driverKind === "acp" && d.resumeExternalId === "gem_live_target_42"
        )
      ).toBe(true)

      await pollSessionIdle(built.handler, masterToken, resumeJson.session.id)
      expect(acpPromptLog).toEqual(["Resume idle session natively"])
    } finally {
      externalWriterDb?.close()
      catalog.close()
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("enforces Mode-1 zero-cloud isolation when disabled and mirrors scrubbed OA3E v3 envelopes when enabled (#15046)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15046-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const mirrorCalls: Array<{
        readonly method: string
        readonly url: string
        readonly bodyText: string
      }> = []

      const spyFetch: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        const method = init?.method ?? (input instanceof Request ? input.method : "GET")
        const bodyText = typeof init?.body === "string" ? init.body : ""
        mirrorCalls.push({ method, url, bodyText })
        return Response.json({ ok: true }, { status: 200 })
      }

      const leakedToken = `${["oa", "pat"].join("_")}_${"CloudMirrorSecret1234567890"}`
      const driver: PsionicSessionDriver = {
        createSession: (ctx) =>
          Effect.sync(() => ({
            getTitle: () => ctx.request.title ?? "Mirror Session",
            getModel: () => "pq4a",
            getProvider: () => "openagents",
            getBaseUrl: () => "https://openagents.com/api/v1",
            getPermissionMode: () => "default",
            runTurn: (turnCtx) =>
              Effect.gen(function* () {
                yield* turnCtx.emitTurnEvent({ _tag: "Delta", delta: "Streaming " })
                yield* turnCtx.emitTurnEvent({ _tag: "Delta", delta: "reply." })
                yield* turnCtx.emitTurnEvent({ _tag: "Done", text: "Streaming reply." })
                return { text: "Streaming reply." }
              })
          }))
      }

      const masterToken = "owner_cloud_mirror_15046"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          serverId: "srv_mirror_host_1",
          defaultDirectory: tmpDir,
          driver,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const authHeaders = {
        Authorization: `Bearer ${masterToken}`,
        "Content-Type": "application/json"
      }

      // 1. Mode-1 default (`enabled: false`): ZERO packets touch the sync origin across create/prompt/remove!
      const mirrorKey32 = crypto.randomBytes(32)
      const disabledMirror = await Effect.runPromise(
        startSessionHostCloudMirrorEffect({
          enabled: false,
          originHostId: "srv_mirror_host_1",
          syncOriginUrl: "https://sync.example",
          getBearerToken: () => Effect.succeed("cloud_tok_unused"),
          mirrorKey32,
          sessionHost: built.host,
          eventFeed: built.feed,
          fetchImpl: spyFetch
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      expect(disabledMirror.enabled).toBe(false)

      await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ sessionID: "ses_mode1_pure", cwd: tmpDir, title: "Local Only" })
        })
      )
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_mode1_pure/prompt", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "Run strictly in Mode 1", wait: true })
        })
      )
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_mode1_pure", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      await new Promise((r) => setTimeout(r, 40))
      expect(mirrorCalls).toHaveLength(0)

      // 2. Opt-in Mode-2 (`enabled: true`): encrypts summary & folded transcript in OA3E v3 with secrets redacted!
      await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ sessionID: "ses_mode2_sync", cwd: tmpDir, title: "Mirrored Work" })
        })
      )
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_mode2_sync/prompt", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: `Sync with ${leakedToken}`, wait: true })
        })
      )

      const enabledMirror = await Effect.runPromise(
        startSessionHostCloudMirrorEffect({
          enabled: true,
          originHostId: "srv_mirror_host_1",
          hostName: "Studio Workstation",
          syncOriginUrl: "https://sync.example",
          getBearerToken: () => Effect.succeed("cloud_bearer_tok"),
          mirrorKey32,
          keyEpoch: 2,
          sessionHost: built.host,
          eventFeed: built.feed,
          fetchImpl: spyFetch,
          includeGitHandoffCheckpoint: false,
          homeDir: tmpDir
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const syncedOk = await Effect.runPromise(enabledMirror.syncSessionNow("ses_mode2_sync"))
      expect(syncedOk).toBe(true)

      const postCalls = mirrorCalls.filter(
        (c) => c.method === "POST" && c.url === "https://sync.example/api/v1/cloud-mirror/sessions"
      )
      expect(postCalls.length).toBeGreaterThanOrEqual(1)
      const latestBody = postCalls[postCalls.length - 1]!.bodyText
      expect(latestBody).not.toContain("Mirrored Work")
      expect(latestBody).not.toContain("Streaming reply.")
      expect(latestBody).not.toContain(leakedToken)

      const parsedWire = JSON.parse(latestBody) as UpsertCloudMirroredSessionRequest
      expect(parsedWire.originHostId).toBe("srv_mirror_host_1")
      expect(parsedWire.originSessionId).toBe("ses_mode2_sync")
      expect(parsedWire.keyEpoch).toBe(2)

      const canonicalId = makeCanonicalOriginKey("srv_mirror_host_1", "ses_mode2_sync")
      const openedSummary = await openOa3eV3Json<CloudMirrorSummaryPayload>({
        wireBase64Url: parsedWire.oa3eSummaryWire,
        sessionId: canonicalId,
        sessionKey32: mirrorKey32
      })
      expect(openedSummary.title).toBe("Mirrored Work")
      expect(openedSummary.turns).toBe(1)

      const openedTranscript = await openOa3eV3Json<CloudMirrorTranscriptPayload>({
        wireBase64Url: parsedWire.oa3eTranscriptWire!,
        sessionId: canonicalId,
        sessionKey32: mirrorKey32
      })
      expect(JSON.stringify(openedTranscript)).not.toContain(leakedToken)
      expect(openedTranscript.items.some((i) => i.kind === "assistant" && i.text === "Streaming reply.")).toBe(
        true
      )

      // Deleting local session propagates DELETE to cloud mirror
      await built.handler(
        new Request("http://127.0.0.1/api/session/ses_mode2_sync", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      const waitDelete = async (): Promise<void> => {
        const dl = Date.now() + 2_000
        while (Date.now() < dl) {
          if (mirrorCalls.some((c) => c.method === "DELETE")) return
          await new Promise((r) => setTimeout(r, 15))
        }
        throw new Error("Expected DELETE mirror propagation")
      }
      await waitDelete()
      expect(
        mirrorCalls.some(
          (c) =>
            c.method === "DELETE" &&
            c.url ===
              "https://sync.example/api/v1/cloud-mirror/sessions/srv_mirror_host_1/ses_mode2_sync"
        )
      ).toBe(true)

      await Effect.runPromise(enabledMirror.stop)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces zero-secret _psionic._tcp.local. mDNS TXT + TTL=0 goodbye and 5-strike 6-char pairing code lockout (#15048)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15048-"))
    const scope = Effect.runSync(Scope.make())
    try {
      // 1. mDNS TXT zero-secret enforcement + startup (TTL=120) vs goodbye (TTL=0) wire packets
      const safeTxt = buildSafePsionicMdnsTxtEntries({
        serverId: "srv_lan_host_01",
        version: "0.6.0",
        hostName: "Studio\u202EMac\u0007"
      })
      expect(safeTxt).toEqual(["sid=srv_lan_host_01", "v=0.6.0", "name=StudioMac"])

      for (const badSid of ["pss1.secret_token", "psf1.file_ticket", "sec_0123456789abcdef0123"]) {
        expect(() =>
          buildSafePsionicMdnsTxtEntries({ serverId: badSid, version: "0.6.0" })
        ).toThrow()
      }

      const announcePkt = encodePsionicMdnsResponsePacket({
        serverId: "srv_lan_host_01",
        version: "0.6.0",
        hostName: "Studio Mac",
        port: 49375,
        hostLabel: "studio-mac",
        ipv4Addresses: ["192.168.1.42"]
      })
      const decodedAnnounce = decodeMdnsPacket(announcePkt)
      expect(decodedAnnounce?.isResponse).toBe(true)
      expect(decodedAnnounce?.answers.every((r) => r.ttl === 120)).toBe(true)
      expect(decodedAnnounce?.additionals.length).toBeGreaterThanOrEqual(1)

      const goodbyePkt = encodePsionicMdnsResponsePacket({
        serverId: "srv_lan_host_01",
        version: "0.6.0",
        hostName: "Studio Mac",
        port: 49375,
        hostLabel: "studio-mac",
        ipv4Addresses: ["192.168.1.42"],
        ttlSeconds: 0
      })
      const decodedGoodbye = decodeMdnsPacket(goodbyePkt)
      expect(decodedGoodbye?.answers.every((r) => r.ttl === 0)).toBe(true)
      expect(decodedGoodbye?.additionals).toHaveLength(0)

      // 2. 6-char `confirmationCode` pairing with 5-strike brute-force lockout
      const masterToken = "owner_mdns_lockout_15048"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpDir,
          pairingStateDir: path.join(tmpDir, "pair"),
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const mintOffer = async (): Promise<{ code: string; confirmationCode: string }> => {
        const res = await built.handler(
          new Request("http://127.0.0.1/api/pair", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ hostName: "LAN Host" })
          })
        )
        expect(res.status).toBe(200)
        return (await res.json()) as { code: string; confirmationCode: string }
      }

      const offer1 = await mintOffer()
      expect(offer1.confirmationCode).toHaveLength(6)

      // Burn 5 wrong 6-character guesses
      for (let i = 0; i < 5; i += 1) {
        const wrongGuess = `ZZZZZ${i}` === offer1.confirmationCode ? `YYYYY${i}` : `ZZZZZ${i}`
        const badRes = await built.handler(
          new Request("http://127.0.0.1/api/pair/redeem", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: wrongGuess, deviceName: "Brute Force Probe" })
          })
        )
        expect(badRes.status).toBe(404)
      }

      // 6th attempt using the REAL 6-char confirmationCode is now locked out (`404`)!
      const lockedOutRes = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: offer1.confirmationCode, deviceName: "Locked Out Phone" })
        })
      )
      expect(lockedOutRes.status).toBe(404)

      // Minting a fresh offer resets strikes and redeems cleanly via case/hyphen-insensitive 6-char code
      const offer2 = await mintOffer()
      const formattedShortCode = `${offer2.confirmationCode.slice(0, 3).toLowerCase()}-${offer2.confirmationCode.slice(3).toLowerCase()}`
      const okShortRedeem = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: formattedShortCode, deviceName: "LAN Discovered Phone" })
        })
      )
      expect(okShortRedeem.status).toBe(200)
      const redeemed = (await okShortRedeem.json()) as { sessionToken: string }
      expect(redeemed.sessionToken.startsWith("pss1.")).toBe(true)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces 30s single-use preview tickets (409 replay), zero pss1 cookie leaks, daemonPort/gatewayPort/SSRF 403 matrix, and live HTTP + WS upgrade proxy (#15049)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15049-"))
    const scope = Effect.runSync(Scope.make())

    const receivedDevHeaders: Array<http.IncomingHttpHeaders> = []
    const devServer = http.createServer((req, res) => {
      receivedDevHeaders.push(req.headers)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(`<!doctype html><html><head><title>Preview</title></head><body>path:${req.url ?? "/"}</body></html>`)
    })
    devServer.on("upgrade", (req, socket: net.Socket) => {
      receivedDevHeaders.push(req.headers)
      const wsKey = req.headers["sec-websocket-key"] ?? ""
      const accept = crypto
        .createHash("sha1")
        .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64")
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          ""
        ].join("\r\n")
      )
      socket.on("data", (chunk) => {
        socket.write(Buffer.concat([Buffer.from("echo:"), chunk]))
      })
      socket.on("end", () => socket.destroy())
      socket.on("error", () => socket.destroy())
    })

    let gateway: Awaited<ReturnType<typeof startPairedNetworkGateway>> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        devServer.once("error", reject)
        devServer.listen(0, "127.0.0.1", () => resolve())
      })
      const devPort = (devServer.address() as net.AddressInfo).port

      const startedDaemon = await Effect.runPromise(
        ServerProcess.start({
          port: 0,
          serviceFile: false,
          pairingStateDir: path.join(tmpDir, "svc"),
          defaultDirectory: tmpDir,
          sanitizeEnv: false,
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      const daemonPort = startedDaemon.registration.port
      const masterToken = startedDaemon.registration.token

      gateway = await startPairedNetworkGateway({
        handler: startedDaemon.handle.handler,
        masterSecret: masterToken,
        bindHost: "127.0.0.1",
        port: 0,
        daemonPort
      })
      const gatewayOrigin = `http://127.0.0.1:${gateway.port}`

      // Pair mobile token (`pss1.*`)
      const pairRes = await fetch(`${gatewayOrigin}/api/pair`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${masterToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ hostName: "Preview Host" })
      })
      const { code } = (await pairRes.json()) as { code: string }
      const redeemRes = await fetch(`${gatewayOrigin}/api/pair/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, deviceName: "Preview Mobile" })
      })
      const { sessionToken } = (await redeemRes.json()) as { sessionToken: string }
      const mobileHeaders = {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
        "X-Psionic-Gateway-Port": String(gateway.port)
      }

      const sessionID = "ses_preview_15049"
      await fetch(`${gatewayOrigin}/api/session`, {
        method: "POST",
        headers: mobileHeaders,
        body: JSON.stringify({ sessionID, cwd: tmpDir })
      })

      // 1. SSRF & self-loop `403` matrix (`daemonPort`, `gatewayPort`, `< 1024`, metadata IP, RFC 1918, public host, DNS rebinding)
      const ssrfBodies: ReadonlyArray<{ readonly label: string; readonly payload: Record<string, unknown> }> = [
        { label: "daemonPort self-loop", payload: { port: daemonPort } },
        { label: "gatewayPort self-loop", payload: { port: gateway.port } },
        { label: "privileged port < 1024", payload: { port: 80 } },
        { label: "cloud metadata IPv4", payload: { port: devPort, host: "169.254.169.254" } },
        { label: "RFC 1918 LAN IPv4", payload: { port: devPort, host: "192.168.1.20" } },
        { label: "private 10/8 IPv4", payload: { port: devPort, host: "10.0.0.5" } },
        { label: "public hostname", payload: { port: devPort, host: "openagents.com" } },
        { label: "https:// targetUrl", payload: { port: devPort, targetUrl: `https://127.0.0.1:${devPort}/` } }
      ]
      for (const c of ssrfBodies) {
        const res = await fetch(`${gatewayOrigin}/api/session/${sessionID}/preview-ticket`, {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify(c.payload)
        })
        expect(res.status, `expected 403 for ${c.label}`).toBe(403)
      }

      // Direct DNS-rebinding simulation check (`localhost` resolving to `169.254.169.254` or `192.168.1.1`) -> 403
      expect(
        validatePreviewTarget({
          port: devPort,
          host: "localhost",
          simulatedResolvedIp: "169.254.169.254"
        })
      ).toMatchObject({ ok: false, status: 403, reason: "dns_rebinding_blocked" })

      // 2. Valid 30s single-use `ppt1.*` preview ticket -> 302 + isolated `HttpOnly; SameSite=Strict` cookie -> 409 on replay!
      const mintTicketRes = await fetch(
        `${gatewayOrigin}/api/session/${sessionID}/preview-ticket`,
        {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({ port: devPort, path: "/dashboard?view=live" })
        }
      )
      expect(mintTicketRes.status).toBe(200)
      const minted = (await mintTicketRes.json()) as {
        ticket: string
        redeemPath: string
      }
      expect(minted.ticket.startsWith("ppt1.")).toBe(true)

      const redeemTunnel1 = await fetch(`${gatewayOrigin}${minted.redeemPath}`, {
        redirect: "manual"
      })
      expect(redeemTunnel1.status).toBe(302)
      expect(redeemTunnel1.headers.get("location")).toBe(
        `/_preview/${devPort}/dashboard?view=live`
      )
      expect(redeemTunnel1.headers.get("content-security-policy")).toBe(PREVIEW_CSP_HEADER)

      const setCookie = redeemTunnel1.headers.get("set-cookie") ?? ""
      const expectedCookieName = previewCookieNameForPort(devPort)
      expect(setCookie).toContain(`${expectedCookieName}=ppc1.`)
      expect(setCookie).toContain("HttpOnly")
      expect(setCookie).toContain("SameSite=Strict")
      expect(setCookie).toContain(`Path=/_preview/${devPort}`)
      expect(setCookie).not.toContain("pss1.")
      expect(setCookie).not.toContain(masterToken)

      // Replay of single-use `ppt1.*` ticket is rejected with 409!
      const redeemTunnelReplay = await fetch(`${gatewayOrigin}${minted.redeemPath}`, {
        redirect: "manual"
      })
      expect(redeemTunnelReplay.status).toBe(409)

      const cookiePair = setCookie.split(";")[0]!

      // 3. Unauthenticated preview fetch without cookie -> 401; with scoped cookie -> 200 HTML + `<base>` + stripped secrets!
      const unauthPreview = await fetch(`${gatewayOrigin}/_preview/${devPort}/dashboard?view=live`)
      expect(unauthPreview.status).toBe(401)

      const authedPreview = await fetch(`${gatewayOrigin}/_preview/${devPort}/dashboard?view=live`, {
        headers: {
          Cookie: `${cookiePair}; app_theme=dark`,
          Authorization: `Bearer ${sessionToken}`
        }
      })
      expect(authedPreview.status).toBe(200)
      const html = await authedPreview.text()
      expect(html).toContain(`<base href="/_preview/${devPort}/">`)
      expect(html).toContain("path:/dashboard?view=live")

      // Upstream dev server NEVER saw `Authorization: Bearer pss1...` or `psionic_preview_*` cookie!
      const upstreamReqHeaders = receivedDevHeaders[0]!
      expect(upstreamReqHeaders.authorization).toBeUndefined()
      expect(upstreamReqHeaders.cookie ?? "").not.toContain("ppc1.")
      expect(upstreamReqHeaders.cookie ?? "").toContain("app_theme=dark")

      // 4. WebSocket `upgrade` through `pairedGateway` (`101 Switching Protocols` with cookie, `401` without)
      const wsEcho = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(gateway!.port, "127.0.0.1", () => {
          sock.write(
            [
              `GET /_preview/${devPort}/hmr HTTP/1.1`,
              `Host: 127.0.0.1:${gateway!.port}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              `Sec-WebSocket-Key: ${Buffer.from("0123456789abcdef").toString("base64")}`,
              "Sec-WebSocket-Version: 13",
              `Cookie: ${cookiePair}`,
              `Authorization: Bearer ${sessionToken}`,
              "",
              ""
            ].join("\r\n")
          )
        })
        let buf = Buffer.alloc(0)
        let sentPing = false
        let done = false
        sock.on("data", (chunk) => {
          buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
          const text = buf.toString("utf8")
          if (!sentPing && text.includes("101 Switching Protocols\r\n")) {
            sentPing = true
            sock.write("vite-hmr-ping")
          } else if (sentPing && text.includes("echo:vite-hmr-ping")) {
            done = true
            sock.destroy()
            resolve("echo:vite-hmr-ping")
          }
        })
        sock.on("close", () => {
          if (!done) reject(new Error(`WS closed early: ${buf.toString("utf8")}`))
        })
        sock.on("error", reject)
      })
      expect(wsEcho).toBe("echo:vite-hmr-ping")
      const wsUpstreamHeaders = receivedDevHeaders[1]!
      expect(wsUpstreamHeaders.authorization).toBeUndefined()
      expect(wsUpstreamHeaders.cookie).toBeUndefined()

      const unauthWsRaw = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(gateway!.port, "127.0.0.1", () => {
          sock.write(
            [
              `GET /_preview/${devPort}/hmr HTTP/1.1`,
              `Host: 127.0.0.1:${gateway!.port}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              `Sec-WebSocket-Key: ${Buffer.from("fedcba9876543210").toString("base64")}`,
              "Sec-WebSocket-Version: 13",
              "",
              ""
            ].join("\r\n")
          )
        })
        let raw = ""
        sock.on("data", (c) => {
          raw += c.toString("utf8")
        })
        sock.on("end", () => resolve(raw))
        sock.on("close", () => resolve(raw))
        sock.on("error", reject)
      })
      expect(unauthWsRaw).toContain("HTTP/1.1 401")
    } finally {
      if (gateway) {
        await gateway.close()
      }
      devServer.closeAllConnections?.()
      await new Promise<void>((r) => devServer.close(() => r()))
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("locks all 49 mobile bridge RPCs and enforces consent-gated reverse mobile MCP hold, 403 local_owner reply guard, 409 single-winner & http/https URL scheme check (#15047)", async () => {
    expect(PSIONIC_MOBILE_RPC_METHODS).toHaveLength(49)
    for (const method of [
      "voice.startDuplex",
      "voice.stopDuplex",
      "liveActivity.update",
      "device.openExternalUrl",
      "device.shareFile",
      "zealot.getStatus",
      "zealot.probe"
    ] as const) {
      expect(PSIONIC_MOBILE_RPC_METHODS).toContain(method)
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cross-15047-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const masterToken = "owner_client_mcp_15047"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpDir,
          pairingStateDir: path.join(tmpDir, "pair"),
          externalCatalogRoots: [],
          externalCatalogDbPath: false,
          externalCatalogWatch: false
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const ownerHeaders = {
        Authorization: `Bearer ${masterToken}`,
        "Content-Type": "application/json"
      }

      // Pair mobile token (`pss1.*`)
      const pairRes = await built.handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ hostName: "Voice & MCP Host" })
        })
      )
      const { code } = (await pairRes.json()) as { code: string }
      const redeemRes = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, deviceName: "Consent Phone" })
        })
      )
      const { deviceId, sessionToken } = (await redeemRes.json()) as {
        deviceId: string
        sessionToken: string
      }
      const mobileHeaders = {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
        Origin: "psionic://app"
      }

      const sessionID = "ses_client_mcp_15047"
      await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ sessionID, cwd: tmpDir })
        })
      )

      // 1. Role guards & URL scheme validation:
      //    - `paired_remote` cannot initiate `/client-mcp/request` (`403`)
      //    - unsafe URL schemes (`javascript:`, `file:`, `psioniccode:`) and unknown tools rejected (`400`)
      const mobileReqForbidden = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
          method: "POST",
          headers: mobileHeaders,
          body: JSON.stringify({
            toolName: "mobile.open_url",
            args: { url: "https://openagents.com" }
          })
        })
      )
      expect(mobileReqForbidden.status).toBe(403)

      for (const badBody of [
        { toolName: "mobile.open_url", args: { url: "javascript:alert(1)" } },
        { toolName: "mobile.open_url", args: { url: "file:///etc/passwd" } },
        { toolName: "mobile.open_url", args: { url: "psioniccode://pair?c=123" } },
        { toolName: "mobile.exec_shell", args: {} }
      ]) {
        const badRes = await built.handler(
          new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
            method: "POST",
            headers: ownerHeaders,
            body: JSON.stringify(badBody)
          })
        )
        expect(badRes.status).toBe(400)
      }

      // 2. Subscribe to global SSE `/api/event` to observe `client_mcp.request` & `client_mcp.settled`
      const sseAbort = new AbortController()
      const sseRes = await built.handler(
        new Request("http://127.0.0.1/api/event", {
          headers: {
            Authorization: `Bearer ${sessionToken}`,
            Accept: "text/event-stream"
          },
          signal: sseAbort.signal
        })
      )
      expect(sseRes.status).toBe(200)
      const sseReader = sseRes.body!.getReader()
      const observedSseChunks: Array<string> = []
      const ssePump = (async () => {
        try {
          for (;;) {
            const step = await sseReader.read()
            if (step.done) break
            observedSseChunks.push(Buffer.from(step.value).toString("utf8"))
          }
        } catch {
          // Expected on abort
        }
      })()

      // 3. Initiate `mobile.open_url` -> verify zero silent execution (Promise stays pending until phone settles!)
      let requestSettled = false
      const requestPromise = built
        .handler(
          new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
            method: "POST",
            headers: ownerHeaders,
            body: JSON.stringify({
              toolName: "mobile.open_url",
              args: { url: "https://openagents.com/docs" },
              timeoutMs: 5_000
            })
          })
        )
        .then(async (r) => {
          requestSettled = true
          return { status: r.status, body: (await r.json()) as Record<string, unknown> }
        })

      // Poll `/client-mcp/pending` until `callId` appears and verify `requestSettled === false`!
      let callId = ""
      const dl = Date.now() + 3_000
      while (Date.now() < dl) {
        const pendRes = await built.handler(
          new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/pending`, {
            headers: mobileHeaders
          })
        )
        const pendJson = (await pendRes.json()) as {
          requests: Array<{ callId: string; toolName: string }>
        }
        if (pendJson.requests[0]) {
          callId = pendJson.requests[0].callId
          expect(pendJson.requests[0].toolName).toBe("mobile.open_url")
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(callId.length).toBeGreaterThan(0)
      await new Promise((r) => setTimeout(r, 35))
      expect(requestSettled).toBe(false)

      // 4. `local_owner` CANNOT spoof on-device consent on `/client-mcp/reply` (`403`)!
      const ownerSpoofReply = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ callId, approved: true, result: { opened: true } })
        })
      )
      expect(ownerSpoofReply.status).toBe(403)
      expect(requestSettled).toBe(false)

      // 5. Concurrent `paired_remote` settlement yields strict single-winner (`200` + `409`) and unblocks request!
      const [replyA, replyB] = await Promise.all([
        built.handler(
          new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ callId, approved: true, result: { opened: true } })
          })
        ),
        built.handler(
          new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
            method: "POST",
            headers: mobileHeaders,
            body: JSON.stringify({ callId, approved: false, error: "User declined" })
          })
        )
      ])
      expect([replyA.status, replyB.status].sort()).toEqual([200, 409])

      const completedReq = await requestPromise
      expect(completedReq.status).toBe(200)
      expect(completedReq.body["ok"]).toBe(true)
      expect(completedReq.body["settledByDeviceId"]).toBe(deviceId)

      await new Promise((r) => setTimeout(r, 30))
      const combinedSse = observedSseChunks.join("")
      expect(combinedSse).toContain("client_mcp.request")
      expect(combinedSse).toContain("client_mcp.settled")

      sseAbort.abort()
      await sseReader.cancel().catch(() => undefined)
      await ssePump
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
