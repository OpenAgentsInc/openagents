import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitBrowserBatchStep,
  admitBrowserProfileLease,
  isValidBrowserElementRef,
  verifyBrowserReplayDrift
} from "@openagentsinc/shared/workspace-browser.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkspaceBrowserService } from "../server/WorkspaceBrowserService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Batched Cloud Browser Execution, Single-Writer Profile Leases & Recorded Replay (#14533)", () => {
  it("mirrors #authority workspace-browser-policy.coax lease admission, eN ref syntax, 1..50 batch + password/approval gate, and DOM drift rules", () => {
    expect(
      admitBrowserProfileLease({
        hasActiveLease: false,
        leaseExpiresAtMs: 0,
        nowMs: 1_000,
        sameHolder: false,
        requestedTtlMs: 4_000
      })
    ).toBe("reject_bad_ttl")
    expect(
      admitBrowserProfileLease({
        hasActiveLease: true,
        leaseExpiresAtMs: 20_000,
        nowMs: 10_000,
        sameHolder: false,
        requestedTtlMs: 60_000
      })
    ).toBe("reject_profile_in_use")
    expect(
      admitBrowserProfileLease({
        hasActiveLease: true,
        leaseExpiresAtMs: 20_000,
        nowMs: 10_000,
        sameHolder: true,
        requestedTtlMs: 60_000
      })
    ).toBe("renew_holder")

    expect(isValidBrowserElementRef("e1")).toBe(true)
    expect(isValidBrowserElementRef("e42")).toBe(true)
    expect(isValidBrowserElementRef("e0")).toBe(false)
    expect(isValidBrowserElementRef("div.btn")).toBe(false)

    expect(
      admitBrowserBatchStep({
        batchLen: 3,
        stepNeedsTarget: true,
        hasValidElemRef: true,
        selectorLen: 0,
        isPasswordField: true,
        isWriteRisk: false,
        hasStepApproval: false
      })
    ).toBe("reject_password")
    expect(
      admitBrowserBatchStep({
        batchLen: 3,
        stepNeedsTarget: true,
        hasValidElemRef: true,
        selectorLen: 0,
        isPasswordField: false,
        isWriteRisk: true,
        hasStepApproval: false
      })
    ).toBe("pause_approval")

    expect(
      verifyBrowserReplayDrift({
        originMatches: false,
        requiredLandmarks: 1,
        matchedLandmarks: 1,
        minExtractedRows: 1,
        actualExtractedRows: 1
      })
    ).toBe("origin_redirect_blocked")
    expect(
      verifyBrowserReplayDrift({
        originMatches: true,
        requiredLandmarks: 2,
        matchedLandmarks: 1,
        minExtractedRows: 1,
        actualExtractedRows: 1
      })
    ).toBe("dom_drift_detected")
    expect(
      verifyBrowserReplayDrift({
        originMatches: true,
        requiredLandmarks: 2,
        matchedLandmarks: 2,
        minExtractedRows: 1,
        actualExtractedRows: 2
      })
    ).toBe("replay_ok")
  })

  it("enforces 409 profile_in_use single-writer leases, pauses multi-step eN batches at exact write index, and replays stored recipes at $0.00 across cold SQLite WAL restarts with DOM drift events", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-browser-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const secret = "wave4-browser-secret-0123456789abcdef!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    // Keep an in-memory vault instance shared or re-created per boot so we can completeSignIn cleanly
    const bootInstance = async () => {
      const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
      const storeCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(SessionEventStore.layerMemory))
      )
      const storeInstance = Context.get(storeCtx, SessionEventStore)
      const auth = Auth.make({
        mode: "required",
        sessionSecret: secret,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })

      const actionInvoke = ActionInvokeService.makeMemory({ persistence })
      const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke })
      const vault = BrowserSessionVault.makeMemory({ approvalSecret: secret })
      const browserSvc = WorkspaceBrowserService.makeMemory({
        actionInvoke,
        browserVault: vault,
        persistence
      })

      const baseStores = Layer.mergeAll(
        Layer.succeed(Auth, auth),
        Layer.succeed(SessionEventStore, storeInstance),
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(AutonomousSubstrateService, substrate),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
      const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
      const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
      const serverLayer = Layer.mergeAll(ActionInvokeRoutes, HttpServer.layerServices).pipe(
        Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
        Layer.provide(HttpServer.layerServices)
      )

      const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
      const server = http.createServer(async (req, res) => {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.from(c))
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
        const addr = server.address() as { port: number }
        const init: RequestInit = {
          method: req.method ?? "GET",
          headers: req.headers as Record<string, string>,
          ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
            ? { body: new Uint8Array(body) }
            : {})
        }
        const webRes = await handler(
          new Request(`http://127.0.0.1:${addr.port}${req.url ?? "/"}`, init)
        )
        res.statusCode = webRes.status
        webRes.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(Buffer.from(await webRes.arrayBuffer()))
      })
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

      const close = async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await dispose()
        persistence.close()
      }

      return { origin, vault, browserSvc, close }
    }

    let inst = await bootInstance()
    try {
      const invoke = async (action: string, input: Record<string, unknown> = {}) => {
        const res = await fetch(`${inst.origin}/api/v1/invoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            action,
            scope: "account",
            scope_id: "self",
            input,
            options: { version: 1 }
          })
        })
        return { status: res.status, body: (await res.json()) as Record<string, any> }
      }

      // 1. Open sign-in card via Action Bus and complete human sign-in in BrowserSessionVault
      const signIn = await invoke("openagents.browser.open_signin", {
        url: "https://dashboard.stripe.com/payouts",
        label: "Stripe Payouts"
      })
      expect(signIn.status).toBe(200)
      const sessionId = signIn.body.result.session.sessionId as string
      expect(signIn.body.result.session.status).toBe("awaiting_signin")

      await Effect.runPromise(
        inst.vault.completeSignIn("acct_alice", sessionId, {
          cookies: [
            {
              name: "__Host-session",
              value: "super_secret_cookie_never_exposed",
              domain: "dashboard.stripe.com",
              path: "/",
              secure: true,
              httpOnly: true
            }
          ],
          grantedOrigins: ["https://dashboard.stripe.com"]
        })
      )

      const listRes = await invoke("openagents.browser.sessions_list")
      expect(listRes.status).toBe(200)
      expect(listRes.body.result.count).toBe(1)
      expect(JSON.stringify(listRes.body.result)).not.toContain(
        "super_secret_cookie_never_exposed"
      )

      inst.browserSvc.seedSessionDomSnapshotForTest({
        sessionId,
        currentOrigin: "https://dashboard.stripe.com",
        elements: [
          { ref: "e1", role: "heading", label: "Payouts Summary", text: "Payouts Summary" },
          { ref: "e2", role: "row", label: "Settled USD", text: "$1,240.00 USD" },
          { ref: "e3", role: "button", label: "Trigger Instant Payout", text: "Payout Now" }
        ]
      })

      // 2. Single-writer profile lease fencing (`409 profile_in_use`)
      const leaseA = await invoke("openagents.browser.acquire_lease", {
        session_id: sessionId,
        holder_id: "workflow-a",
        ttl_ms: 60_000
      })
      expect(leaseA.status).toBe(200)
      const leaseId = leaseA.body.result.lease_id as string

      const conflictLease = await invoke("openagents.browser.acquire_lease", {
        session_id: sessionId,
        holder_id: "workflow-b",
        ttl_ms: 60_000
      })
      expect(conflictLease.status).toBe(409)
      expect(conflictLease.body.error.code).toBe("profile_in_use")

      const conflictBatch = await invoke("openagents.browser.batch", {
        session_id: sessionId,
        holder_id: "workflow-b",
        steps: [{ op: "snapshot" }]
      })
      expect(conflictBatch.status).toBe(409)
      expect(conflictBatch.body.error.code).toBe("profile_in_use")

      const released = await invoke("openagents.browser.release_lease", {
        session_id: sessionId,
        lease_id: leaseId
      })
      expect(released.status).toBe(200)

      // 3. Multi-step eN read batch succeeds; password step (422) & ungranted origin (403) fail closed
      const readBatch = await invoke("openagents.browser.batch", {
        session_id: sessionId,
        steps: [
          { op: "navigate", url: "https://dashboard.stripe.com/payouts" },
          { op: "snapshot" },
          { op: "extract_text", ref: "e1" },
          { op: "extract_text", ref: "e2" }
        ]
      })
      expect(readBatch.status).toBe(200)
      expect(readBatch.body.result.status).toBe("completed")
      expect(readBatch.body.result.extracted_rows).toHaveLength(2)
      expect(readBatch.body.result.extracted_rows[1].text).toBe("$1,240.00 USD")

      const pwdBatch = await invoke("openagents.browser.batch", {
        session_id: sessionId,
        steps: [{ op: "fill", ref: "e1", field_type: "password", value: "hunter2" }]
      })
      expect(pwdBatch.status).toBe(422)
      expect(pwdBatch.body.error.code).toBe("password_field_rejected")

      const crossOrigin = await invoke("openagents.browser.batch", {
        session_id: sessionId,
        steps: [{ op: "navigate", url: "https://evil.example.com/steal" }]
      })
      expect(crossOrigin.status).toBe(403)
      expect(crossOrigin.body.error.code).toBe("origin_not_granted")

      // 4. Write action inside a batch pauses at exact `paused_at_index` before executing, then succeeds with single-use approval_token
      const writePaused = await invoke("openagents.browser.batch", {
        session_id: sessionId,
        steps: [
          { op: "navigate", url: "https://dashboard.stripe.com/payouts" },
          { op: "snapshot" },
          { op: "click", ref: "e3", label: "Trigger Instant Payout" }
        ]
      })
      expect(writePaused.status).toBe(200)
      expect(writePaused.body.result.status).toBe("approval_required")
      expect(writePaused.body.result.paused_at_index).toBe(2)
      expect(writePaused.body.result.completed_steps).toHaveLength(2)

      const issuedApproval = await Effect.runPromise(
        inst.vault.approvePendingAction(
          "acct_alice",
          sessionId,
          writePaused.body.result.approval_id as string
        )
      )
      const writeApproved = await invoke("openagents.browser.batch", {
        session_id: sessionId,
        steps: [
          {
            op: "click",
            ref: "e3",
            label: "Trigger Instant Payout",
            approval_token: issuedApproval.approvalToken
          }
        ]
      })
      expect(writeApproved.status).toBe(200)
      expect(writeApproved.body.result.status).toBe("completed")

      // 5. Record zero-LLM recipe, cold-restart SQLite WAL, replay cleanly ($0.00), then trigger 422 dom_drift_detected + browser.dom_drift event!
      const recRes = await invoke("openagents.browser.record_recipe", {
        recipe_slug: "stripe-payouts-daily",
        origin: "https://dashboard.stripe.com",
        steps: [
          { op: "navigate", url: "https://dashboard.stripe.com/payouts" },
          { op: "snapshot" },
          { op: "extract_text", ref: "e2" }
        ],
        expected_landmarks: [{ role: "heading", label: "Payouts Summary", ref: "e1" }],
        min_extracted_rows: 1,
        emit_drift_event: true
      })
      expect(recRes.status).toBe(200)

      // Cold restart!
      await inst.close()
      inst = await bootInstance()

      // Provision a fresh authenticated session on the restarted vault and replay stored SQLite recipe!
      const signIn2 = await invoke("openagents.browser.open_signin", {
        url: "https://dashboard.stripe.com/payouts"
      })
      const sessionId2 = signIn2.body.result.session.sessionId as string
      await Effect.runPromise(
        inst.vault.completeSignIn("acct_alice", sessionId2, {
          cookies: [{ name: "sid", value: "tok2", domain: "dashboard.stripe.com", path: "/" }],
          grantedOrigins: ["https://dashboard.stripe.com"]
        })
      )
      inst.browserSvc.seedSessionDomSnapshotForTest({
        sessionId: sessionId2,
        currentOrigin: "https://dashboard.stripe.com",
        elements: [
          { ref: "e1", role: "heading", label: "Payouts Summary", text: "Payouts Summary" },
          { ref: "e2", role: "row", label: "Settled USD", text: "$2,500.00 USD" }
        ]
      })

      // Subscribe a parked workflow to `browser.dom_drift` so we prove `browser.dom_drift` fires on drift!
      const wfCreated = await invoke("openagents.workflow.create", {
        name: "on-dom-drift-wf"
      })
      const wfId = wfCreated.body.result.workflow.workflow_id as string
      await invoke("openagents.workflow.publish", {
        workflow_id: wfId,
        activate: true,
        steps: [
          {
            id: "wait_drift",
            kind: "wait",
            event_type: "browser.dom_drift"
          }
        ]
      })
      const parkedRun = await invoke("openagents.workflow.invoke", {
        workflow_id: wfId,
        input: {}
      })
      expect(parkedRun.body.result.run.status).toBe("waiting")
      const wfRunId = parkedRun.body.result.run.run_id as string

      // Zero-LLM replay succeeds when landmarks hold
      const replayOk = await invoke("openagents.browser.replay_recipe", {
        recipe_slug: "stripe-payouts-daily",
        session_id: sessionId2
      })
      expect(replayOk.status).toBe(200)
      expect(replayOk.body.result).toMatchObject({
        status: "replay_ok",
        llm_calls: 0,
        llm_usd_micros: 0
      })
      expect(replayOk.body.result.extracted_rows[0].text).toBe("$2,500.00 USD")

      // Simulate upstream site redesign (missing 'Payouts Summary' landmark) -> 422 dom_drift_detected AND wakes parked workflow!
      const replayDrift = await invoke("openagents.browser.replay_recipe", {
        recipe_slug: "stripe-payouts-daily",
        session_id: sessionId2,
        observed_snapshot: {
          origin: "https://dashboard.stripe.com",
          elements: [{ ref: "e1", role: "heading", label: "Redesigned Billing Portal" }]
        }
      })
      expect(replayDrift.status).toBe(422)
      expect(replayDrift.body.error.code).toBe("dom_drift_detected")

      const resumedWf = await invoke("openagents.workflow.get_run", { run_id: wfRunId })
      expect(resumedWf.body.result.run.status).toBe("succeeded")
    } finally {
      await inst.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
