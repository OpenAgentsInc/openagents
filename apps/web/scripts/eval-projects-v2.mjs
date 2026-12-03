#!/usr/bin/env node
/**
 * Projects v2 End-to-End Behavioral & Parity Eval Suite (`pnpm eval:projects`).
 *
 * Exercises the FULL Projects v2 control plane end-to-end against real HTTP `ApiRoutes`
 * + `McpGatewayRoutes` + `ProjectCoordinator` + `ProjectLifecycle` + `GitHubPrService`
 * + `GitHubWebhookService` + live `gemini-decision-1` (or deterministic `--offline` mode):
 *
 *   1. Video 1 Untangling & Plan-Before-Start: rapid-fire 5-item brain dump -> coalesced
 *      `proposedPlan` (checkout + Stripe merged, changelog deferred) -> `/coordinator/launch-plan`
 *      -> `maxConcurrentThreads` concurrency cap queues overflow.
 *   2. Triage, Quick-Answer & Live Semantic Routing: `permit` -> `waiting_on_user` + deduplicated
 *      Coordinator rollup -> `extractQuickAnswerOptions` -> `/threads/:id/answer` unblocks ->
 *      ambiguous natural follow-up routed semantically by live `gemini-decision-1`.
 *   3. Real GitHub PR Lifecycle + HMAC-SHA256 Webhooks: `createOnGitHub` -> `/prs/sync` ->
 *      signed `check_run` failure triggers `autoFixCi` + `ci_failed` rollup -> duplicate delivery
 *      ignored -> bot review comment ignored -> human review comment dispatches file/line fix ->
 *      `pull_request_review` approved triggers `autoMerge` + `pr_merged` rollup.
 *   4. Shared Project Library, `.library/` Materialization & Interactive Artifacts: text + binary
 *      PNG uploads (`/library/upload` + `/blob`), `.library/` + `INDEX.md` temp sandbox writes +
 *      traversal rejection, auto-indexed markdown deliverable artifact + Coordinator rollup, and
 *      `detectArtifactInteractiveHtml` classification (`html`, `mcp-app`, `svg`, embedded fence).
 *   5. Auto-Memory Distillation, Queue Auto-Drain & Circuit Breaker: live `gemini-decision-1`
 *      distills durable fact into `MEMORY.md`, rejects ephemeral chatter, FIFO-drains queued
 *      thread, and arms `autoContinueOnLimitReset` with parsed retry-after delay on `no_capacity`.
 *   6. Scheduled Routines & Internal Cron Tick: natural-language `"Every 15 minutes..."` routine
 *      creation via Coordinator -> `computeNextCronRunMs` (UTC + America/Chicago DST) ->
 *      `/api/internal/projects/routines/tick` (401 on bad secret, 200 + thread spawn on valid secret).
 *   7. MCP 2026-07-28 Connectors CRUD & Runtime Truthfulness (#9): HTTPS validation, credential-
 *      redacted CRUD via `/api/projects/:id/mcp/connectors`, and zero inert connector leakage in
 *      `buildCoordinatorContextPreamble` and `formatPinnedProjectContext`.
 *
 * Usage:
 *   node --experimental-strip-types scripts/eval-projects-v2.mjs [--offline]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { detectArtifactInteractiveHtml } from "../src/client/components/ProjectArtifactViewer.ts"
import { extractQuickAnswerOptions } from "../src/client/components/ProjectTriageCard.ts"
import { McpGatewayRoutes, McpGatewayServicesLive } from "../src/mcp/GatewayRoutes.ts"
import { ApiRoutes } from "../src/server/apiRoutes.ts"
import { Auth } from "../src/server/Auth.ts"
import { DesktopHostHub } from "../src/server/DesktopHostHub.ts"
import { EnvironmentStore } from "../src/server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../src/server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../src/server/GitHubPrService.ts"
import {
  computeGitHubWebhookSignature,
  resetDefaultWebhookDeliveryDeduplicator
} from "../src/server/GitHubWebhookService.ts"
import {
  buildCoordinatorContextPreamble,
  ProjectCoordinator
} from "../src/server/ProjectCoordinator.ts"
import {
  AUTO_CONTINUE_TRIAGE_SUMMARY,
  handleProjectWorkerEvent
} from "../src/server/ProjectLifecycle.ts"
import { ProjectWorkspaceStore } from "../src/server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../src/server/SandboxBridge.ts"
import { SessionEventStore } from "../src/server/SessionEventStore.ts"
import { SessionHub } from "../src/server/SessionHub.ts"
import { SyncTokenService } from "../src/server/SyncTokenService.ts"
import { TeamProjectStore } from "../src/server/TeamProjectStore.ts"
import { WorkOSService } from "../src/server/WorkOSService.ts"
import { WorkspaceService } from "../src/server/WorkspaceService.ts"
import { computeNextCronRunMs } from "@openagentsinc/shared/cron-schedule.ts"
import {
  buildSandboxLibraryFiles,
  isSafeLibraryRelativePath,
  materializeSandboxLibraryFiles
} from "@openagentsinc/shared/project-library-files.ts"
import { formatPinnedProjectContext } from "@openagentsinc/shared/wire-encode.ts"

const OFFLINE = process.argv.includes("--offline")

const resolveDecisionsApiKey = () => {
  if (OFFLINE) return ""
  const fromEnv = (process.env.OA_GEMINI_DECISIONS_KEY || process.env.GEMINI_API_KEY || "").trim()
  if (fromEnv) return fromEnv
  const gcpProject = (process.env.OA_GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "").trim()
  try {
    const args = ["secrets", "versions", "access", "latest", "--secret=oa-gemini-decisions-key"]
    if (gcpProject) args.push(`--project=${gcpProject}`)
    return execFileSync("gcloud", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
  } catch {
    try {
      return execFileSync(
        "gcloud",
        ["secrets", "versions", "access", "latest", "--secret=oa-gemini-decisions-key"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
      ).trim()
    } catch {
      return ""
    }
  }
}

const jsonReq = async (handler, method, urlPath, body, extraHeaders = {}) => {
  const res = await handler(
    new Request(`http://localhost${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extraHeaders
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
  )
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data, headers: res.headers }
}

const makeHarness = async () => {
  resetDefaultWebhookDeliveryDeduplicator()
  const ghCalls = []
  let prMerged = false

  const mockGitHubFetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? "GET").toUpperCase()
    ghCalls.push({ method, url })

    if (method === "POST" && url.endsWith("/repos/OpenAgentsInc/SPLICEBOTS/pulls")) {
      return new Response(
        JSON.stringify({
          number: 101,
          title: "Tighten pricing CTA card",
          html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/101",
          state: "open",
          draft: false,
          merged: false,
          mergeable: true,
          mergeable_state: "clean",
          additions: 64,
          deletions: 12,
          head: { ref: "oa/pricing-cta", sha: "sha101a" },
          base: { ref: "main" }
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      )
    }
    if (method === "GET" && url.endsWith("/repos/OpenAgentsInc/SPLICEBOTS/pulls/101")) {
      return new Response(
        JSON.stringify({
          number: 101,
          title: "Tighten pricing CTA card",
          html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/101",
          state: prMerged ? "closed" : "open",
          draft: false,
          merged: prMerged,
          mergeable: true,
          mergeable_state: "clean",
          additions: 88,
          deletions: 14,
          head: { ref: "oa/pricing-cta", sha: "sha101b" },
          base: { ref: "main" }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    if (method === "GET" && url.includes("/pulls/101/reviews")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }
    if (method === "GET" && url.includes("/check-runs")) {
      return new Response(
        JSON.stringify({
          check_runs: [
            { name: "typecheck", status: "completed", conclusion: "success", html_url: "https://github.com/checks/101" }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    if (method === "PUT" && url.endsWith("/repos/OpenAgentsInc/SPLICEBOTS/pulls/101/merge")) {
      prMerged = true
      return new Response(
        JSON.stringify({ merged: true, sha: "merged101sha", message: "Pull Request successfully merged" }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    return new Response(JSON.stringify({ message: `Unhandled mock GitHub ${method} ${url}` }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })
  }

  const ghStore = GitHubConnectionStore.makeMemory()
  await Effect.runPromise(
    ghStore.save("acct_local_dev", {
      token: "gho_eval_projects_v2_token",
      login: "alice",
      name: "Alice",
      email: "alice@openagents.com",
      scopes: ["repo", "read:user"]
    })
  )

  let eventStore = null
  let workspaceStore = null

  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(),
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    Layer.succeed(GitHubConnectionStore, ghStore),
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
    McpGatewayServicesLive
  )
  const captureStores = Layer.effectDiscard(
    Effect.gen(function* () {
      eventStore = yield* SessionEventStore
      workspaceStore = yield* ProjectWorkspaceStore
    })
  ).pipe(Layer.provideMerge(baseStores))
  const withGhPr = GitHubPrService.layerWith({ fetchImpl: mockGitHubFetch }).pipe(
    Layer.provideMerge(captureStores)
  )
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGhPr))
  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const combinedRoutes = Layer.mergeAll(ApiRoutes, McpGatewayRoutes)
  const web = HttpRouter.toWebHandler(combinedRoutes.pipe(Layer.provide(serverLayer)))

  // Warm the handler once so Effect builds all layers & populates captured stores
  await web.handler(new Request("http://localhost/api/auth/me"))

  return {
    handler: web.handler,
    dispose: web.dispose,
    eventStore,
    workspaceStore,
    ghCalls
  }
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg)
}

async function main() {
  const apiKey = resolveDecisionsApiKey()
  const modeLabel = apiKey ? "live gemini-decision-1" : "offline fallback"
  console.log(`Running 7 Projects v2 end-to-end behavioral eval scenarios (${modeLabel})...\n`)

  const prevDecisionsKey = process.env.OA_GEMINI_DECISIONS_KEY
  const prevCronSecret = process.env.OA_CONVEX_INTERNAL_SECRET
  const prevWebhookSecret = process.env.OA_GITHUB_WEBHOOK_SECRET

  if (apiKey) process.env.OA_GEMINI_DECISIONS_KEY = apiKey
  else delete process.env.OA_GEMINI_DECISIONS_KEY
  process.env.OA_CONVEX_INTERNAL_SECRET = "eval-projects-cron-secret"
  process.env.OA_GITHUB_WEBHOOK_SECRET = "eval-projects-webhook-secret"

  const harness = await makeHarness()
  const results = []

  const runScenario = async (id, fn) => {
    const t0 = Date.now()
    try {
      const detail = await fn()
      const ms = Date.now() - t0
      results.push({ id, pass: true, ms, detail })
      console.log(`[PASS] ${id.padEnd(42)} ${ms}ms — ${detail}`)
    } catch (err) {
      const ms = Date.now() - t0
      const msg = err instanceof Error ? err.message : String(err)
      results.push({ id, pass: false, ms, detail: msg })
      console.log(`[FAIL] ${id.padEnd(42)} ${ms}ms — ${msg}`)
    }
  }

  let projectId = ""
  let coordinatorConversationId = ""
  let threadIds = []
  let ctaThreadId = ""
  let billingThreadId = ""

  try {
    // ---- Scenario 1: Video 1 Untangling, Coalescing, Plan-Before-Start & Concurrency Cap ----
    await runScenario("01-video1-coalescing-plan-concurrency", async () => {
      const created = await jsonReq(harness.handler, "POST", "/api/projects", {
        name: "SPLICEBOTS Launch",
        goal: "Ship checkout reliability, pricing polish, and dashboard performance.",
        planBeforeStart: true,
        maxConcurrentThreads: 2,
        autoContinueOnLimitReset: true,
        repos: [{ slug: "OpenAgentsInc/SPLICEBOTS", ref: "main" }]
      })
      assert(created.status === 200, `create project expected 200, got ${created.status}`)
      projectId = created.data.project.id
      coordinatorConversationId = created.data.project.coordinatorConversationId || `coord_${projectId}`

      const dump = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        {
          text:
            "1. Fix checkout retry loop on 429\n" +
            "2. Replay Stripe checkout webhook in test mode\n" +
            "3. Tighten pricing CTA button spacing\n" +
            "4. Improve dashboard LCP performance\n" +
            "5. Draft release changelog once all PRs are merged"
        }
      )
      assert(dump.status === 200, `coordinator message expected 200, got ${dump.status}`)
      assert(dump.data.action === "replied_coordinator", `expected replied_coordinator, got ${dump.data.action}`)
      assert(dump.data.proposedPlan, "expected proposedPlan when planBeforeStart=true")
      const plan = dump.data.proposedPlan
      assert(plan.rawIntentCount === 5, `expected rawIntentCount=5, got ${plan.rawIntentCount}`)

      const coalescedCheckout = plan.tasks.find(
        (t) => !t.deferred && (t.coalescedFromCount ?? 1) >= 2 && /checkout|stripe/i.test(t.title)
      )
      assert(coalescedCheckout, "expected checkout + Stripe webhook intents to coalesce into one task")

      const deferredChangelog = plan.tasks.find(
        (t) => t.deferred === true && /changelog/i.test(t.title)
      )
      assert(deferredChangelog && deferredChangelog.selected === false, "expected changelog to be deferred & unselected")

      const approvedTasks = plan.tasks.filter((t) => !t.deferred)
      assert(approvedTasks.length === 3, `expected 3 active coalesced tasks, got ${approvedTasks.length}`)

      const launched = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/coordinator/launch-plan`,
        { tasks: approvedTasks }
      )
      assert(launched.status === 200, `launch-plan expected 200, got ${launched.status}`)
      assert(launched.data.action === "spawned_threads", `expected spawned_threads, got ${launched.data.action}`)
      threadIds = launched.data.spawnedThreadIds
      assert(threadIds.length === 3, `expected 3 spawned threads, got ${threadIds.length}`)

      const wsRes = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const threads = wsRes.data.workspace.threads
      const workingCount = threads.filter((t) => t.triageState === "working").length
      const queuedCount = threads.filter((t) => t.triageState === "idle").length
      assert(workingCount === 2 && queuedCount === 1, `expected 2 working + 1 queued (cap=2), got working=${workingCount} idle=${queuedCount}`)

      billingThreadId = threads.find((t) => /checkout|stripe/i.test(t.title))?.conversationId ?? threadIds[0]
      ctaThreadId = threads.find((t) => /pricing|cta/i.test(t.title))?.conversationId ?? threadIds[1]
      return `5 intents -> 3 active + 1 deferred; launched 2 working + 1 queued`
    })

    // ---- Scenario 2: Permit Rollup, Quick-Answer Unblock & Live Semantic Follow-Up Routing ----
    await runScenario("02-triage-quick-answer-semantic-routing", async () => {
      const permitEv = {
        kind: "permit",
        ticket: 77,
        title: "Choose retry backoff strategy",
        command: "Pick a variant: Exponential backoff, Fixed 30s, Manual replay",
        question: true,
        options: []
      }
      const lifecycleDeps = {
        workspaceStore: harness.workspaceStore,
        eventStore: harness.eventStore,
        ...(apiKey ? { apiKey } : {})
      }
      const p1 = await Effect.runPromise(
        handleProjectWorkerEvent(lifecycleDeps, {
          accountId: "acct_local_dev",
          projectId,
          conversationId: billingThreadId,
          event: permitEv,
          threadTitle: "Fix checkout retry loop on 429 & replay Stripe checkout webhook"
        })
      )
      assert(p1.triageState === "waiting_on_user", `expected waiting_on_user, got ${p1.triageState}`)
      assert(p1.postedRollups?.length === 1, `expected 1 permit rollup, got ${p1.postedRollups?.length}`)

      // Duplicate permit with same ticket must deduplicate cleanly
      const p2 = await Effect.runPromise(
        handleProjectWorkerEvent(lifecycleDeps, {
          accountId: "acct_local_dev",
          projectId,
          conversationId: billingThreadId,
          event: permitEv
        })
      )
      assert((p2.postedRollups?.length ?? 0) === 0, "duplicate permit ticket should not re-post rollup")

      const opts = extractQuickAnswerOptions("Pick a variant: Exponential backoff, Fixed 30s, Manual replay")
      assert(opts.length === 3 && opts[0] === "Exponential backoff", `unexpected quick options: ${JSON.stringify(opts)}`)

      const ans = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/threads/${billingThreadId}/answer`,
        { answer: "Exponential backoff" }
      )
      assert(ans.status === 200, `thread answer expected 200, got ${ans.status}`)
      assert(ans.data.thread.triageState === "working", `expected working after answer, got ${ans.data.thread.triageState}`)
      assert(ans.data.thread.blockedQuestion === null, "expected blockedQuestion cleared after answer")

      // Natural follow-up via Coordinator should route specifically to the pricing CTA thread
      const follow = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        { text: "Less might be more on the pricing CTA card — simplify the copy and reduce padding." }
      )
      assert(follow.status === 200, `followup expected 200, got ${follow.status}`)
      assert(follow.data.action === "routed_followup", `expected routed_followup, got ${follow.data.action}`)
      assert(
        follow.data.routedThreadId === ctaThreadId,
        `expected routedThreadId=${ctaThreadId}, got ${follow.data.routedThreadId}`
      )
      return `permit rollup deduped; quick-answer unblocked; semantic followup -> CTA thread`
    })

    // ---- Scenario 3: GitHub PR Lifecycle + Signed Webhooks + Auto-Fix CI + Bot Guard + Auto-Merge ----
    await runScenario("03-github-pr-webhooks-autofix-automerge", async () => {
      const createdPr = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: ctaThreadId,
        repoSlug: "OpenAgentsInc/SPLICEBOTS",
        title: "Tighten pricing CTA card",
        branchName: "oa/pricing-cta",
        createOnGitHub: true,
        autoFixCi: true,
        autoMerge: true
      })
      assert(createdPr.status === 201 && createdPr.data.githubCreated === true, "expected PR #101 created on GitHub")
      const prId = createdPr.data.pr.id

      const syncRes = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/prs/sync`, {})
      assert(syncRes.status === 200 && syncRes.data.syncedCount === 1, `expected syncedCount=1, got ${syncRes.data.syncedCount}`)

      const sendWebhook = async (eventName, deliveryId, payload, overrideSig) => {
        const raw = JSON.stringify(payload)
        const sig = overrideSig ?? computeGitHubWebhookSignature(raw, "eval-projects-webhook-secret")
        const res = await harness.handler(
          new Request("http://localhost/api/webhooks/github", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-github-event": eventName,
              "x-github-delivery": deliveryId,
              "x-hub-signature-256": sig
            },
            body: raw
          })
        )
        return { status: res.status, data: await res.json().catch(() => ({})) }
      }

      // 1. Bad signature rejected with 401
      const badSig = await sendWebhook(
        "check_run",
        "dlv_eval_bad_sig",
        { action: "completed", repository: { full_name: "OpenAgentsInc/SPLICEBOTS" } },
        "sha256=" + "0".repeat(64)
      )
      assert(badSig.status === 401, `bad signature expected 401, got ${badSig.status}`)

      // 2. Failing check_run triggers autoFixCi turn + ci_failed rollup
      const failPayload = {
        action: "completed",
        repository: { full_name: "OpenAgentsInc/SPLICEBOTS" },
        check_run: {
          name: "vitest",
          status: "completed",
          conclusion: "failure",
          html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/runs/1011",
          head_sha: "sha101b",
          check_suite: { head_branch: "oa/pricing-cta" },
          pull_requests: [{ number: 101 }],
          output: { summary: "PricingCard snapshot mismatch on mobile breakpoint" }
        }
      }
      const failWh = await sendWebhook("check_run", "dlv_eval_ci_fail", failPayload)
      assert(failWh.status === 200, `ci_fail webhook expected 200, got ${failWh.status}`)
      assert(failWh.data.actions.some((a) => a.kind === "turn_dispatched"), "expected autoFixCi turn dispatched")
      assert(
        failWh.data.actions.some((a) => a.kind === "coordinator_rollup" && a.rollupKind === "ci_failed"),
        "expected ci_failed coordinator rollup"
      )

      // 3. Duplicate delivery ID ignored
      const dupWh = await sendWebhook("check_run", "dlv_eval_ci_fail", failPayload)
      assert(dupWh.status === 200 && dupWh.data.duplicate === true, "expected duplicate delivery skipped")

      // 4. Bot review comment ignored (no infinite bot loop)
      const botComment = await sendWebhook("pull_request_review_comment", "dlv_eval_bot_cmt", {
        action: "created",
        repository: { full_name: "OpenAgentsInc/SPLICEBOTS" },
        pull_request: { number: 101, head: { ref: "oa/pricing-cta" }, html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/101" },
        comment: {
          user: { login: "coderabbitai[bot]", type: "Bot" },
          body: "Automated lint hint",
          path: "src/pricing.ts",
          line: 12
        }
      })
      assert(
        botComment.status === 200 && !botComment.data.actions.some((a) => a.kind === "turn_dispatched"),
        "bot review comment must never dispatch a turn"
      )

      // 5. Human review comment dispatches file/line fix turn
      const humanComment = await sendWebhook("pull_request_review_comment", "dlv_eval_human_cmt", {
        action: "created",
        repository: { full_name: "OpenAgentsInc/SPLICEBOTS" },
        pull_request: { number: 101, head: { ref: "oa/pricing-cta" }, html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/101" },
        comment: {
          user: { login: "kiki", type: "User" },
          body: "Please keep the CTA button height aligned with the input.",
          path: "src/client/PricingCard.ts",
          line: 42,
          diff_hunk: "@@ -40,3 +40,3 @@"
        }
      })
      assert(
        humanComment.status === 200 && humanComment.data.actions.some((a) => a.kind === "turn_dispatched"),
        "human review comment should dispatch fix turn"
      )

      // 6. CI green + approved review triggers autoMerge on GitHub + pr_merged rollup
      await sendWebhook("check_run", "dlv_eval_ci_pass", {
        action: "completed",
        repository: { full_name: "OpenAgentsInc/SPLICEBOTS" },
        check_run: {
          name: "vitest",
          status: "completed",
          conclusion: "success",
          head_sha: "sha101c",
          check_suite: { head_branch: "oa/pricing-cta" },
          pull_requests: [{ number: 101 }]
        }
      })
      const approvedWh = await sendWebhook("pull_request_review", "dlv_eval_approved", {
        action: "submitted",
        repository: { full_name: "OpenAgentsInc/SPLICEBOTS" },
        pull_request: { number: 101, head: { ref: "oa/pricing-cta" }, html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/101" },
        review: { state: "approved", user: { login: "alice", type: "User" }, body: "LGTM!" }
      })
      assert(
        approvedWh.status === 200 &&
          approvedWh.data.actions.some((a) => a.kind === "auto_merge_attempted" && a.merged === true),
        "expected approved PR with autoMerge=true and green CI to auto-merge"
      )

      const wsAfter = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const prAfter = wsAfter.data.workspace.pullRequests.find((p) => p.id === prId)
      assert(prAfter?.status === "merged", `expected PR status=merged, got ${prAfter?.status}`)
      const resolvedCoordId = wsAfter.data.workspace.coordinatorConversationId || coordinatorConversationId
      const coordEvRes = await jsonReq(
        harness.handler,
        "GET",
        `/api/v1/conversations/${resolvedCoordId}/events`
      )
      assert(coordEvRes.status === 200, `coordinator events expected 200, got ${coordEvRes.status}`)
      const hasMergedRollup = (coordEvRes.data.events ?? []).some(
        (e) => e.kind === "completed" && e.stopReason === "rollup" && e.text.includes("PR merged")
      )
      assert(hasMergedRollup, "expected PR merged rollup persisted in Coordinator timeline")
      return `PR #101 created -> CI fail autoFix -> dup/bot ignored -> human review -> approved autoMerge + rollup`
    })

    // ---- Scenario 4: Shared Library Uploads, `.library/` Materialization & Interactive Artifacts ----
    await runScenario("04-library-upload-sandbox-and-artifacts", async () => {
      const mdContent = "# Release Playbook\n\nCanary Rollout Window: 15 minutes before full traffic shift.\n"
      const mdUp = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/library/upload`, {
        fileName: "release-playbook.md",
        mimeType: "text/markdown",
        dataBase64: Buffer.from(mdContent, "utf8").toString("base64"),
        pinned: true
      })
      assert(mdUp.status === 201 && mdUp.data.item.storageId, "expected markdown upload stored with storageId")

      // 1x1 transparent PNG binary upload
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64"
      )
      const pngUp = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/library/upload`, {
        fileName: "hero-wireframe.png",
        mimeType: "image/png",
        dataBase64: pngBytes.toString("base64")
      })
      assert(pngUp.status === 201 && pngUp.data.item.byteLength === pngBytes.byteLength, "expected PNG upload")

      const blobRes = await harness.handler(
        new Request(`http://localhost/api/projects/${projectId}/library/${pngUp.data.item.id}/blob`)
      )
      assert(blobRes.status === 200, `expected 200 on blob download, got ${blobRes.status}`)
      const downloaded = new Uint8Array(await blobRes.arrayBuffer())
      assert(downloaded.byteLength === pngBytes.byteLength, "downloaded PNG bytes mismatch")

      // Materialize `.library/` in temp sandbox workspace
      const ws = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const sandboxFiles = buildSandboxLibraryFiles(ws.data.workspace.libraryItems)
      assert(sandboxFiles.length === 1 && sandboxFiles[0].relativePath === "Uploads/release-playbook.md", "expected only text file materialized to sandbox")
      assert(!isSafeLibraryRelativePath("../escape.txt") && !isSafeLibraryRelativePath("INDEX.md"), "traversal / INDEX.md must be rejected")

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-eval-lib-"))
      try {
        const mat = materializeSandboxLibraryFiles(tmpDir, sandboxFiles, {
          sep: path.sep,
          resolve: path.resolve,
          dirname: path.dirname,
          mkdirSync: fs.mkdirSync,
          writeFileSync: fs.writeFileSync
        })
        assert(mat.writtenPaths.includes("Uploads/release-playbook.md") && mat.writtenPaths.includes("INDEX.md"), "expected .library/ file and INDEX.md written")
        const indexText = fs.readFileSync(path.join(tmpDir, ".library", "INDEX.md"), "utf8")
        assert(indexText.includes("[Pinned] release-playbook.md"), "INDEX.md should include pinned marker")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }

      // Auto-index substantial deliverable markdown artifact (>= 900 chars) + Coordinator rollup
      const longDeliverable = [
        "# Pricing Architecture Spec",
        "",
        "This specification defines the interactive pricing tier layout, telemetry invariants, billing handoff states, and responsive breakpoint contracts for the SPLICEBOTS launch across web, desktop, and mobile surfaces.",
        "",
        "## Core Layout & Typography",
        "All cards render strictly with design-system components from src/ui/ and semantic surface tokens so dark and light themes preserve WCAG AA contrast ratios across desktop and compact viewports. Card heights stay aligned along a shared baseline grid with zero layout shift when annual and monthly billing toggles are switched.",
        "",
        "## Interactive Tier Mockup",
        "```html artifact",
        "<section><h2>Pro Tier — $29/mo</h2><button>Upgrade</button></section>",
        "```",
        "",
        "## Rollout Verification Checklist",
        "Before shifting production traffic, verify snapshot diffs on desktop and mobile breakpoints, confirm Stripe test-mode webhook retries succeed with idempotency keys persisted in Convex, verify zero console warnings under strict CSP headers, and audit Lighthouse LCP metrics under 1.2 seconds across staging deploys."
      ].join("\n")

      const artOutcome = await Effect.runPromise(
        handleProjectWorkerEvent(
          { workspaceStore: harness.workspaceStore, eventStore: harness.eventStore, ...(apiKey ? { apiKey } : {}) },
          {
            accountId: "acct_local_dev",
            projectId,
            conversationId: ctaThreadId,
            event: { kind: "ended", ending: "finished", text: longDeliverable },
            assistantReply: longDeliverable,
            userPrompt: "Write the Pricing Architecture Spec deliverable."
          }
        )
      )
      assert(artOutcome.upsertedArtifactId, "expected deliverable artifact auto-indexed into Library")
      assert(
        artOutcome.postedRollups?.some((k) => k.startsWith("artifact:")),
        "expected artifact_created rollup posted"
      )

      const wsArt = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const savedArt = wsArt.data.workspace.libraryItems.find((i) => i.id === artOutcome.upsertedArtifactId)
      const detectedHtml = detectArtifactInteractiveHtml(savedArt)
      assert(detectedHtml?.kind === "html" && detectedHtml.html.includes("Pro Tier"), "expected embedded html artifact detected for McpAppFrame")
      return `text+PNG upload/blob ok; .library/+INDEX.md materialized; deliverable auto-indexed + McpAppFrame HTML detected`
    })

    // ---- Scenario 5: Live Auto-Memory Distillation, Queue Auto-Drain & Circuit Breaker ----
    await runScenario("05-memory-distillation-drain-circuit-breaker", async () => {
      const drainedIds = []
      const autoContinueEvents = []
      const lifecycleDeps = {
        workspaceStore: harness.workspaceStore,
        eventStore: harness.eventStore,
        onDrainThread: (thr) => {
          drainedIds.push(thr.conversationId)
        },
        onScheduleAutoContinue: (ev) => {
          autoContinueEvents.push(ev)
        },
        ...(apiKey ? { apiKey } : {})
      }

      // 1. Durable decision turn -> saved to MEMORY.md AND drains queued 3rd thread!
      const durableOut = await Effect.runPromise(
        handleProjectWorkerEvent(lifecycleDeps, {
          accountId: "acct_local_dev",
          projectId,
          conversationId: billingThreadId,
          threadTitle: "Configure Stripe checkout retries",
          userPrompt: "Document our billing webhook retry policy after finishing the fix.",
          assistantReply:
            "Architecture decision: All Stripe checkout webhook retries must use exponential backoff capped at 5 minutes with idempotency keys persisted in Convex.",
          event: {
            kind: "ended",
            ending: "finished",
            text: "Architecture decision: All Stripe checkout webhook retries must use exponential backoff capped at 5 minutes with idempotency keys persisted in Convex."
          }
        })
      )
      assert(durableOut.distilledMemoryBullets.length >= 1, `expected durable fact distilled into MEMORY.md, got ${durableOut.distilledMemoryBullets.length}`)
      assert(drainedIds.length >= 1, `expected FIFO queued thread drained when slot freed, got ${drainedIds.length}`)

      const wsMem1 = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const memDoc1 = wsMem1.data.workspace.project.memoryDoc
      assert(memDoc1.includes("exponential backoff"), "MEMORY.md should contain distilled exponential backoff decision")

      // 2. Ephemeral status turn -> rejected (MEMORY.md unchanged)
      const ephOut = await Effect.runPromise(
        handleProjectWorkerEvent(lifecycleDeps, {
          accountId: "acct_local_dev",
          projectId,
          conversationId: billingThreadId,
          threadTitle: "Quick status check",
          userPrompt: "Hey, did the build finish?",
          assistantReply: "Yes, build succeeded and tests passed!",
          event: { kind: "ended", ending: "finished", text: "Yes, build succeeded and tests passed!" }
        })
      )
      assert(ephOut.distilledMemoryBullets.length === 0, `ephemeral chatter should not pollute MEMORY.md, got ${JSON.stringify(ephOut.distilledMemoryBullets)}`)

      // 3. Rate-limit / capacity failure -> arms autoContinueOnLimitReset + suppresses drain
      const drainedBeforeLimit = drainedIds.length
      const limitOut = await Effect.runPromise(
        handleProjectWorkerEvent(lifecycleDeps, {
          accountId: "acct_local_dev",
          projectId,
          conversationId: threadIds[2],
          threadTitle: "Improve dashboard LCP performance",
          event: {
            kind: "ended",
            ending: "no_capacity",
            text: "HTTP 429 rate limit exceeded — retry-after: 120s"
          }
        })
      )
      assert(limitOut.autoContinueScheduled === true, "expected autoContinueScheduled=true on no_capacity")
      assert(limitOut.triageState === "idle" && limitOut.triageSummary === AUTO_CONTINUE_TRIAGE_SUMMARY, "expected thread parked in idle auto-continue state")
      assert(autoContinueEvents.length === 1 && autoContinueEvents[0].delayMs === 120_000, `expected delayMs=120000, got ${autoContinueEvents[0]?.delayMs}`)
      assert(drainedIds.length === drainedBeforeLimit, "circuit breaker must suppress draining new queued threads during limit reset")
      return `MEMORY.md distilled (1 durable, 0 ephemeral); drained ${drainedIds.length} queued thread; circuit breaker armed (120s)`
    })

    // ---- Scenario 6: Scheduled Routines ("Every 15 minutes"), Cron DST & Authenticated Tick ----
    await runScenario("06-routines-cron-dst-and-internal-tick", async () => {
      // 1. Conversational routine creation via Coordinator ("Every 15 minutes...")
      const rtnMsg = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        { text: "Every 15 minutes check staging health and summarize any 5xx spikes" }
      )
      assert(rtnMsg.status === 200, `routine message expected 200, got ${rtnMsg.status}`)
      assert(rtnMsg.data.action === "created_routine", `expected created_routine, got ${rtnMsg.data.action}`)
      const wsRtn = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const routine = wsRtn.data.workspace.routines[0]
      assert(routine, "expected routine created in project workspace")
      assert(
        routine.cronExpression === "*/15 * * * *",
        `expected cronExpression="*/15 * * * *", got "${routine.cronExpression}"`
      )

      // 2. Cron next-run computation in UTC and America/Chicago across spring-forward DST
      const nextUtc = computeNextCronRunMs("*/15 * * * *", "UTC", Date.UTC(2026, 2, 8, 7, 10, 0))
      assert(nextUtc === Date.UTC(2026, 2, 8, 7, 15, 0), `unexpected UTC next run: ${nextUtc}`)
      const nextDst = computeNextCronRunMs("0 9 * * *", "America/Chicago", Date.UTC(2026, 2, 8, 12, 0, 0))
      // March 8, 2026 is US spring-forward (CDT = UTC-5), so 9:00 AM America/Chicago == 14:00 UTC
      assert(nextDst === Date.UTC(2026, 2, 8, 14, 0, 0), `unexpected DST next run: ${new Date(nextDst ?? 0).toISOString()}`)

      // 3. Authenticated /api/internal/projects/routines/tick
      const badTick = await jsonReq(
        harness.handler,
        "POST",
        "/api/internal/projects/routines/tick",
        { routines: [] },
        { "x-oa-convex-secret": "bad-secret" }
      )
      assert(badTick.status === 401, `bad cron secret expected 401, got ${badTick.status}`)

      const okTick = await jsonReq(
        harness.handler,
        "POST",
        "/api/internal/projects/routines/tick",
        {
          routines: [
            {
              routineId: routine.id,
              projectId,
              accountId: "acct_local_dev"
            }
          ]
        },
        { "x-oa-convex-secret": "eval-projects-cron-secret" }
      )
      assert(okTick.status === 200 && okTick.data.dispatched === 1, `expected dispatched=1, got ${JSON.stringify(okTick.data)}`)
      return `conversational "Every 15 minutes" -> */15 * * * *; DST 9am CDT=14:00Z; internal tick auth+dispatch ok`
    })

    // ---- Scenario 7: MCP 2026-07-28 Connectors CRUD & Runtime Truthfulness (#9) ----
    await runScenario("07-mcp-2026-connectors-and-truthfulness", async () => {
      // 1. Non-HTTPS non-loopback endpoint must be rejected
      const badUrl = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/mcp/connectors`,
        {
          name: "Insecure MCP",
          url: "http://evil.example.com/mcp",
          authMode: "bearer",
          bearerToken: "tok_should_fail"
        }
      )
      assert(badUrl.status === 400, `insecure HTTP MCP endpoint expected 400, got ${badUrl.status}`)

      // 2. Valid HTTPS MCP connector CRUD redacts bearer token
      const createdConn = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/mcp/connectors`,
        {
          name: "Sentry Live MCP",
          url: "https://mcp.sentry.dev/mcp",
          authMode: "bearer",
          bearerToken: "sntrys_super_secret_token_123",
          protocolPreference: "2026-07-28"
        }
      )
      assert(createdConn.status === 200 || createdConn.status === 201, `create MCP connector failed: ${createdConn.status} ${JSON.stringify(createdConn.data)}`)
      const conn = createdConn.data.connector
      assert(conn && conn.id && conn.hasBearerToken === true, `expected redacted connector summary, got ${JSON.stringify(createdConn.data)}`)
      assert(!JSON.stringify(createdConn.data).includes("sntrys_super_secret_token_123"), "bearer secret must NEVER leak in HTTP response")

      const listConn = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/mcp/connectors`)
      assert(listConn.status === 200 && listConn.data.connectors.some((c) => c.id === conn.id), "connector should appear in list")

      // 3. Truthfulness (#9): inert catalog metadata connector must NOT appear in Coordinator preamble or MWW_PINNED
      await jsonReq(harness.handler, "PUT", `/api/projects/${projectId}/connectors/linear`, {
        enabled: true
      })
      const wsFinal = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const preamble = buildCoordinatorContextPreamble(wsFinal.data.workspace)
      assert(!preamble.includes("Linear"), `inert metadata connector leaked into Coordinator preamble: ${preamble}`)
      assert(preamble.includes("none (no external connector tools mounted)"), "expected honest zero-live-connector notice")

      const pinnedWithLive = formatPinnedProjectContext({
        projectName: "SPLICEBOTS Launch",
        goal: "Ship cleanly",
        liveConnectors: [
          {
            id: conn.id,
            name: "Sentry Live MCP",
            category: "mcp",
            tools: [{ qualifiedName: "sentry__search_issues" }]
          }
        ],
        mcpProxyAvailable: true
      })
      assert(pinnedWithLive.includes("sentry__search_issues") && pinnedWithLive.includes("OA_SANDBOX_MCP_URL"), "live mounted MCP tool should be advertised in MWW_PINNED")

      const delConn = await jsonReq(harness.handler, "DELETE", `/api/projects/${projectId}/mcp/connectors/${conn.id}`)
      assert(delConn.status === 200, `delete MCP connector expected 200, got ${delConn.status}`)
      return `HTTPS enforced; secret redacted; CRUD ok; #9 inert connector excluded, live MCP advertised`
    })
  } finally {
    await harness.dispose()
    if (prevDecisionsKey === undefined) delete process.env.OA_GEMINI_DECISIONS_KEY
    else process.env.OA_GEMINI_DECISIONS_KEY = prevDecisionsKey
    if (prevCronSecret === undefined) delete process.env.OA_CONVEX_INTERNAL_SECRET
    else process.env.OA_CONVEX_INTERNAL_SECRET = prevCronSecret
    if (prevWebhookSecret === undefined) delete process.env.OA_GITHUB_WEBHOOK_SECRET
    else process.env.OA_GITHUB_WEBHOOK_SECRET = prevWebhookSecret
  }

  const passed = results.filter((r) => r.pass).length
  const totalMs = results.reduce((sum, r) => sum + r.ms, 0)
  console.log(
    `\nSummary: ${passed}/${results.length} passed (${Math.round((passed / results.length) * 100)}%) | mode=${modeLabel} | total ${totalMs}ms`
  )
  if (passed !== results.length) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error("[eval-projects-v2] fatal:", err)
  process.exit(1)
})
