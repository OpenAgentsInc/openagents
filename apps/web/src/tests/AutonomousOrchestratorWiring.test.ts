import http from "node:http"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Ref } from "@confect/core"
import workpoolTest from "@convex-dev/workpool/test"
import { describe, expect, it } from "@effect/vitest"
import { convexTest } from "convex-test"
import type { UserIdentity } from "convex/server"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { vi } from "vitest"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import crons from "../../confect/crons"
import { OPENAGENTS_STATUS_APP_URI } from "../mcp/ext/Apps.ts"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { McpGatewayRoutes } from "../mcp/GatewayRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { AutonomousOrchestrator } from "../server/AutonomousOrchestrator.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import {
  computeGitHubWebhookSignature,
  GitHubWebhookStateStore
} from "../server/GitHubWebhookService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  })
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()))
  const addr = server.address() as { port: number }
  return { server, origin: `http://127.0.0.1:${addr.port}` }
}

const closeServer = (server: http.Server): Promise<void> =>
  new Promise((resolveClose) => server.close(() => resolveClose()))

interface RecordedGitHubCall {
  readonly method: string
  readonly path: string
  readonly body: Record<string, unknown>
}

const makeLiveAutonomousHttpHarness = (opts?: {
  readonly mergeConflictPrNumbers?: ReadonlyArray<number>
  readonly rebaseConflictPrNumbers?: ReadonlyArray<number>
}) => {
  const githubCalls: Array<RecordedGitHubCall> = []
  const ghConnStore = GitHubConnectionStore.makeMemory()
  const teamStore = TeamProjectStore.makeMemory()
  const wsStore = ProjectWorkspaceStore.makeMemory(teamStore)

  const fakeGitHubFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const parsed = new URL(urlStr)
    const method = (init?.method ?? "GET").toUpperCase()
    const rawBody = typeof init?.body === "string" ? init.body : ""
    let body: Record<string, unknown> = {}
    if (rawBody.length > 0) {
      try {
        body = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        // ignore non-json
      }
    }
    githubCalls.push({ method, path: parsed.pathname, body })

    // Commit statuses
    if (method === "POST" && /\/statuses\/[^/]+$/.test(parsed.pathname)) {
      return new Response(
        JSON.stringify({
          id: 9001,
          state: body["state"] ?? "pending",
          context: body["context"] ?? "openagents/independent-verifier",
          description: body["description"] ?? ""
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      )
    }

    // PR details (for syncPullRequest during rebasePullRequest)
    const prDetailMatch = parsed.pathname.match(/\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/)
    if (method === "GET" && prDetailMatch) {
      const repoSlug = decodeURIComponent(prDetailMatch[1]!)
      const prNum = Number(prDetailMatch[2])
      return new Response(
        JSON.stringify({
          number: prNum,
          title: `PR #${prNum}`,
          html_url: `https://github.com/${repoSlug}/pull/${prNum}`,
          state: "open",
          draft: false,
          merged: false,
          mergeable: true,
          mergeable_state: prNum === 101 ? "behind" : "clean",
          additions: 12,
          deletions: 3,
          head: { ref: `oa/pr-${prNum}`, sha: `sha_head_${prNum}` },
          base: { ref: "main" }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // PR reviews
    if (method === "GET" && /\/pulls\/\d+\/reviews$/.test(parsed.pathname)) {
      return new Response(
        JSON.stringify([{ id: 1, user: { login: "reviewer" }, state: "APPROVED" }]),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // Commit check-runs
    if (method === "GET" && /\/commits\/[^/]+\/check-runs$/.test(parsed.pathname)) {
      return new Response(
        JSON.stringify({
          check_runs: [
            { id: 1, name: "verify", status: "completed", conclusion: "success" }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // PR merge
    const mergeMatch = parsed.pathname.match(/\/pulls\/(\d+)\/merge$/)
    if (method === "PUT" && mergeMatch) {
      const prNum = Number(mergeMatch[1])
      if (opts?.mergeConflictPrNumbers?.includes(prNum)) {
        return new Response(
          JSON.stringify({ message: "Pull Request is not mergeable" }),
          { status: 405, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          merged: true,
          sha: `merge_sha_${prNum}`,
          message: `Merged PR #${prNum}`
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // PR update-branch (rebase)
    const rebaseMatch = parsed.pathname.match(/\/pulls\/(\d+)\/update-branch$/)
    if (method === "PUT" && rebaseMatch) {
      const prNum = Number(rebaseMatch[1])
      if (opts?.rebaseConflictPrNumbers?.includes(prNum)) {
        return new Response(
          JSON.stringify({ message: "merge conflict between base and head" }),
          { status: 422, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({ message: "Updating pull request branch." }),
        { status: 202, headers: { "content-type": "application/json" } }
      )
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })
  }

  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev("local"),
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    Layer.succeed(GitHubConnectionStore, ghConnStore),
    GitHubWebhookStateStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    Layer.succeed(TeamProjectStore, teamStore),
    Layer.succeed(ProjectWorkspaceStore, wsStore)
  )
  const withGitHub = GitHubPrService.layerWith({
    fetchImpl: fakeGitHubFetch,
    githubConnectionStore: ghConnStore
  }).pipe(Layer.provideMerge(baseStores))

  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const autonomousLayer = AutonomousOrchestrator.layerLive.pipe(Layer.provideMerge(coreHub))
  const coordLayer = ProjectCoordinator.layer.pipe(Layer.provideMerge(autonomousLayer))
  const mcpBaseDeps = Layer.mergeAll(
    McpCredentialVault.layerMemory(),
    McpCacheStore.layerMemory(),
    FetchHttpClient.layer
  )
  const mcpOAuthLayer = McpOAuthClient.layer.pipe(Layer.provideMerge(mcpBaseDeps))
  const mcpGatewayServices = McpGateway.layer.pipe(
    Layer.provideMerge(mcpOAuthLayer),
    Layer.provideMerge(baseStores)
  )

  const serverLayer = Layer.mergeAll(
    coordLayer,
    mcpGatewayServices,
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const routes = Layer.mergeAll(ApiRoutes, McpGatewayRoutes).pipe(Layer.provide(serverLayer))
  const web = HttpRouter.toWebHandler(routes)

  return {
    handler: web.handler,
    dispose: web.dispose,
    githubCalls,
    ghConnStore,
    teamStore,
    wsStore,
    coordLayer
  }
}

const jsonReq = async (
  handler: (req: Request) => Promise<Response>,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>
) => {
  const res = await handler(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(headers ?? {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
  )
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  return { status: res.status, data }
}

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

describe("WP-0.4 AutonomousOrchestrator Live Wiring, Cron Tick & Convex Config Audit", () => {
  it("webhook pull_request ready_for_review spawns independent verifier thread and publishes pending GitHub commit status", async () => {
    const prevWebhookSecret = process.env["OA_GITHUB_WEBHOOK_SECRET"]
    const secret = "whsec_autonomous_wiring_test_01"
    process.env["OA_GITHUB_WEBHOOK_SECRET"] = secret

    const harness = makeLiveAutonomousHttpHarness()
    try {
      await Effect.runPromise(
        harness.ghConnStore.save("local", {
          token: "gho_test_token_verify",
          login: "alice",
          name: "Alice",
          email: "alice@openagents.com",
          scopes: ["repo"]
        })
      )

      const created = await jsonReq(harness.handler, "POST", "/api/projects", {
        name: "Autonomous Core",
        githubRepo: "OpenAgentsInc/openagents.com"
      })
      expect(created.status).toBe(200)
      const projectId = created.data["project"]["id"] as string

      const spawned = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/threads`,
        {
          title: "Implement verifier handoff",
          prompt: "Wire verifier handoff cleanly",
          autoStart: false
        }
      )
      expect(spawned.status).toBe(201)
      const authorThreadId = spawned.data["thread"]["conversationId"] as string
      const branchName = spawned.data["thread"]["branchName"] as string

      const prCreated = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/prs`,
        {
          conversationId: authorThreadId,
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 701,
          title: "Wire independent verifier",
          branchName,
          status: "draft"
        }
      )
      expect(prCreated.status).toBe(201)

      const webhookBody = JSON.stringify({
        action: "ready_for_review",
        repository: { full_name: "OpenAgentsInc/openagents.com" },
        pull_request: {
          number: 701,
          title: "Wire independent verifier",
          state: "open",
          draft: false,
          merged: false,
          head: { ref: branchName, sha: "abc123def4567890" }
        }
      })
      const sig = computeGitHubWebhookSignature(webhookBody, secret)
      const whRes = await harness.handler(
        new Request("http://localhost/api/webhooks/github", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-github-event": "pull_request",
            "x-github-delivery": "deliv-ready-701",
            "x-hub-signature-256": sig
          },
          body: webhookBody
        })
      )
      expect(whRes.status).toBe(200)
      const whData = (await whRes.json()) as Record<string, any>
      const verifierAction = (whData["actions"] as Array<Record<string, any>>).find(
        (a) => a["kind"] === "verifier_spawned"
      )
      expect(verifierAction).toBeDefined()
      expect(verifierAction?.["status"]).toBe("spawned")
      expect(verifierAction?.["verifierConversationId"]).toBeTruthy()
      expect(verifierAction?.["verifierConversationId"]).not.toBe(authorThreadId)

      // Verifier thread persisted in project workspace
      const ws = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const threads = ws.data["workspace"]["threads"] as Array<Record<string, any>>
      const verifierThread = threads.find(
        (t) => t["conversationId"] === verifierAction?.["verifierConversationId"]
      )
      expect(verifierThread).toBeDefined()
      expect(String(verifierThread?.["title"])).toContain("Verify PR #701")

      // Pending commit status published to GitHub API
      const statusCall = harness.githubCalls.find((c) =>
        c.path.endsWith("/statuses/abc123def4567890")
      )
      expect(statusCall).toBeDefined()
      expect(statusCall?.body["state"]).toBe("pending")
      expect(statusCall?.body["context"]).toBe("openagents/independent-verifier")
    } finally {
      await harness.dispose()
      if (prevWebhookSecret === undefined) delete process.env["OA_GITHUB_WEBHOOK_SECRET"]
      else process.env["OA_GITHUB_WEBHOOK_SECRET"] = prevWebhookSecret
    }
  })

  it.effect(
    "ProjectCoordinator.verifyAndFinalizeThread automatically hands off completed thread with open PR to spawnIndependentVerifier",
    () =>
      Effect.gen(function* () {
        const harness = makeLiveAutonomousHttpHarness()
        try {
          const coord = yield* ProjectCoordinator.pipe(Effect.provide(harness.coordLayer))
          const proj = yield* harness.teamStore.upsertProject("local", {
            name: "Verifier Handoff Project",
            githubRepo: "OpenAgentsInc/openagents.com"
          })
          const thread = yield* harness.wsStore.spawnThread("local", proj.id, {
            title: "Build merge queue",
            branchName: "oa/build-merge-queue"
          })
          yield* harness.wsStore.upsertPullRequest("local", proj.id, {
            conversationId: thread.conversationId,
            repoSlug: "OpenAgentsInc/openagents.com",
            prNumber: 808,
            title: "Build merge queue",
            branchName: thread.branchName,
            status: "open"
          })

          const finalized = yield* coord.verifyAndFinalizeThread(
            "local",
            proj.id,
            thread.conversationId,
            {
              assistantReply: "All checks passed and PR #808 is ready.",
              goalSpec: {
                objective: "Build merge queue"
              }
            }
          )
          expect(finalized.report.status).toBe("complete")
          expect(finalized.verifierRun).toBeDefined()
          expect(finalized.verifierRun?.status).toBe("spawned")
          expect(finalized.verifierRun?.run?.verifierConversationId).toBeTruthy()
          expect(finalized.verifierRun?.run?.verifierConversationId).not.toBe(
            thread.conversationId
          )
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it("webhook check_suite green routes through serialized processMergeQueue + sibling rebase + post-deploy smoke gate", async () => {
    const prevWebhookSecret = process.env["OA_GITHUB_WEBHOOK_SECRET"]
    const prevHealthUrl = process.env["OA_POST_DEPLOY_HEALTH_URL"]
    const secret = "whsec_autonomous_merge_queue_02"
    process.env["OA_GITHUB_WEBHOOK_SECRET"] = secret

    const healthSrv = await startNodeServer((req, res) => {
      if (req.url === "/api/health") {
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.statusCode = 200
      res.setHeader("content-type", "text/html")
      res.end("<html><body>OpenAgents</body></html>")
    })
    process.env["OA_POST_DEPLOY_HEALTH_URL"] = healthSrv.origin

    const harness = makeLiveAutonomousHttpHarness()
    try {
      await Effect.runPromise(
        harness.ghConnStore.save("local", {
          token: "gho_test_token_merge",
          login: "alice",
          name: "Alice",
          email: "alice@openagents.com",
          scopes: ["repo"]
        })
      )

      const created = await jsonReq(harness.handler, "POST", "/api/projects", {
        name: "Merge Queue Project",
        githubRepo: "OpenAgentsInc/openagents.com"
      })
      const projectId = created.data["project"]["id"] as string

      const t1 = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/threads`, {
        title: "Queue PR 101",
        prompt: "Task 101",
        autoStart: false
      })
      const t2 = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/threads`, {
        title: "Queue PR 102",
        prompt: "Task 102",
        autoStart: false
      })
      const conv1 = t1.data["thread"]["conversationId"] as string
      const branch1 = t1.data["thread"]["branchName"] as string
      const conv2 = t2.data["thread"]["conversationId"] as string
      const branch2 = t2.data["thread"]["branchName"] as string

      await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: conv1,
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 101,
        title: "First PR",
        branchName: branch1,
        status: "approved",
        ciPassed: 2,
        ciFailed: 0,
        ciInProgress: 0,
        autoMerge: true
      })
      await new Promise((r) => setTimeout(r, 5))
      await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: conv2,
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 102,
        title: "Sibling PR",
        branchName: branch2,
        status: "approved",
        ciPassed: 1,
        ciFailed: 0,
        ciInProgress: 1,
        autoMerge: true
      })

      // Sibling PR #102 finishes CI after #101 is already green -> FIFO merge queue merges oldest (#101) first and notifies #102 to rebase.
      const checkSuiteBody = JSON.stringify({
        action: "completed",
        repository: { full_name: "OpenAgentsInc/openagents.com" },
        check_suite: {
          status: "completed",
          conclusion: "success",
          head_branch: branch2,
          head_sha: "sha_green_102",
          pull_requests: [{ number: 102 }]
        }
      })
      const sig = computeGitHubWebhookSignature(checkSuiteBody, secret)
      const whRes = await harness.handler(
        new Request("http://localhost/api/webhooks/github", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-github-event": "check_suite",
            "x-github-delivery": "deliv-merge-queue-101",
            "x-hub-signature-256": sig
          },
          body: checkSuiteBody
        })
      )
      expect(whRes.status).toBe(200)
      const whData = (await whRes.json()) as Record<string, any>
      const actions = whData["actions"] as Array<Record<string, any>>

      const mqAction = actions.find((a) => a["kind"] === "merge_queue_processed")
      expect(mqAction).toBeDefined()
      expect(mqAction?.["status"]).toBe("merged")
      expect(mqAction?.["prNumber"]).toBe(101)
      expect(mqAction?.["notifiedSiblingCount"]).toBe(1)

      const healthAction = actions.find((a) => a["kind"] === "post_deploy_health_checked")
      expect(healthAction).toBeDefined()
      expect(healthAction?.["healthy"]).toBe(true)

      // Only PR #101 merged (after update-branch because it was behind); sibling PR #102 notified to rebase
      const mergeCalls = harness.githubCalls.filter((c) => c.path.endsWith("/merge"))
      expect(mergeCalls).toHaveLength(1)
      expect(mergeCalls[0]!.path).toContain("/pulls/101/merge")

      const rebaseCalls = harness.githubCalls.filter((c) => c.path.endsWith("/update-branch"))
      expect(rebaseCalls).toHaveLength(1)
      expect(rebaseCalls[0]!.path).toContain("/pulls/101/update-branch")

      const wsAfter = await jsonReq(harness.handler, "GET", `/api/projects/${projectId}/workspace`)
      const siblingThread = (
        wsAfter.data["workspace"]["threads"] as Array<Record<string, any>>
      ).find((t) => t["conversationId"] === conv2)
      expect(siblingThread?.["triageState"]).toBe("working")
      expect(String(siblingThread?.["triageSummary"])).toContain("PR #101")
    } finally {
      await closeServer(healthSrv.server)
      await harness.dispose()
      if (prevWebhookSecret === undefined) delete process.env["OA_GITHUB_WEBHOOK_SECRET"]
      else process.env["OA_GITHUB_WEBHOOK_SECRET"] = prevWebhookSecret
      if (prevHealthUrl === undefined) delete process.env["OA_POST_DEPLOY_HEALTH_URL"]
      else process.env["OA_POST_DEPLOY_HEALTH_URL"] = prevHealthUrl
    }
  })

  it("internal cron tick /api/internal/projects/merge-queue/tick enforces secret, runs merge queue + unhealthy post-deploy smoke gate escalation & pauses project on consecutive failures", async () => {
    const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"]
    const prevHealthUrl = process.env["OA_POST_DEPLOY_HEALTH_URL"]
    const internalSecret = "oa_internal_merge_tick_secret_99"
    process.env["OA_CONVEX_INTERNAL_SECRET"] = internalSecret

    const brokenSrv = await startNodeServer((req, res) => {
      if (req.url === "/api/health") {
        res.statusCode = 503
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ ok: false, error: "db_down" }))
        return
      }
      res.statusCode = 200
      res.end("ok")
    })
    process.env["OA_POST_DEPLOY_HEALTH_URL"] = brokenSrv.origin

    const harness = makeLiveAutonomousHttpHarness()
    try {
      await Effect.runPromise(
        harness.ghConnStore.save("local", {
          token: "gho_test_token_tick",
          login: "alice",
          name: "Alice",
          email: "alice@openagents.com",
          scopes: ["repo"]
        })
      )

      const created = await jsonReq(harness.handler, "POST", "/api/projects", {
        name: "Smoke Gate Project",
        githubRepo: "OpenAgentsInc/openagents.com"
      })
      const projectId = created.data["project"]["id"] as string

      const t1 = await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/threads`, {
        title: "Deploy risky change",
        prompt: "Deploy risky change",
        autoStart: false
      })
      const conv1 = t1.data["thread"]["conversationId"] as string
      const branch1 = t1.data["thread"]["branchName"] as string

      await jsonReq(harness.handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: conv1,
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 201,
        title: "Risky PR",
        branchName: branch1,
        status: "approved",
        ciPassed: 1,
        ciFailed: 0,
        ciInProgress: 0,
        autoMerge: true
      })

      // 1. Unauthorized tick rejected with 401
      const unauth = await jsonReq(
        harness.handler,
        "POST",
        "/api/internal/projects/merge-queue/tick",
        { projects: [{ projectId, accountId: "local" }] },
        { "x-oa-convex-secret": "wrong_secret" }
      )
      expect(unauth.status).toBe(401)

      // 2. Authorized tick merges PR #201, runs smoke gate, fails -> escalates thread to waiting_on_user with rollback guidance
      const tickRes = await jsonReq(
        harness.handler,
        "POST",
        "/api/internal/projects/merge-queue/tick",
        { projects: [{ projectId, accountId: "local" }] },
        { "x-oa-convex-secret": internalSecret }
      )
      expect(tickRes.status).toBe(200)
      expect(tickRes.data["mergedCount"]).toBe(1)
      expect(tickRes.data["results"][0]["mergedPrNumber"]).toBe(201)
      expect(tickRes.data["results"][0]["postDeployHealthy"]).toBe(false)

      const wsAfterFirst = await jsonReq(
        harness.handler,
        "GET",
        `/api/projects/${projectId}/workspace`
      )
      const threadAfter = (wsAfterFirst.data["workspace"]["threads"] as Array<Record<string, any>>).find(
        (t) => t["conversationId"] === conv1
      )
      expect(threadAfter?.["triageState"]).toBe("waiting_on_user")
      expect(String(threadAfter?.["blockedQuestion"])).toContain("git revert")
      expect(wsAfterFirst.data["workspace"]["project"]["paused"]).toBe(false)

      // 3. Second consecutive failing health check reaches threshold (2) -> pauses project automatically
      const secondHealth = await jsonReq(
        harness.handler,
        "POST",
        `/api/projects/${projectId}/health/verify`,
        {
          baseUrl: brokenSrv.origin,
          conversationId: conv1,
          prNumber: 201,
          repoSlug: "OpenAgentsInc/openagents.com",
          mergeSha: "merge_sha_201"
        }
      )
      expect(secondHealth.status).toBe(200)
      expect(secondHealth.data["report"]["healthy"]).toBe(false)
      expect(secondHealth.data["report"]["consecutiveFailures"]).toBe(2)
      expect(secondHealth.data["projectPaused"]).toBe(true)

      const wsAfterSecond = await jsonReq(
        harness.handler,
        "GET",
        `/api/projects/${projectId}/workspace`
      )
      expect(wsAfterSecond.data["workspace"]["project"]["paused"]).toBe(true)
    } finally {
      await closeServer(brokenSrv.server)
      await harness.dispose()
      if (prevSecret === undefined) delete process.env["OA_CONVEX_INTERNAL_SECRET"]
      else process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret
      if (prevHealthUrl === undefined) delete process.env["OA_POST_DEPLOY_HEALTH_URL"]
      else process.env["OA_POST_DEPLOY_HEALTH_URL"] = prevHealthUrl
    }
  })

  it("mounts only active workpool component in convex.config.ts and registers autonomous merge-queue cron in confect/crons.ts", async () => {
    const repoRoot = resolve(import.meta.dirname, "../..")
    const convexConfigSrc = readFileSync(resolve(repoRoot, "convex/convex.config.ts"), "utf8")
    const generatedComponentsSrc = readFileSync(
      resolve(repoRoot, "confect/_generated/components.ts"),
      "utf8"
    )

    expect(convexConfigSrc).toContain("@convex-dev/workpool")
    expect(convexConfigSrc).not.toContain("@convex-dev/presence")
    expect(convexConfigSrc).not.toContain("@convex-dev/migrations")

    expect(generatedComponentsSrc).toContain("workpool")
    expect(generatedComponentsSrc).not.toContain("presence")
    expect(generatedComponentsSrc).not.toContain("migrations")

    // Verify merge-queue cron registration in confect/crons.ts
    expect(crons.cronJobs["process autonomous merge queue"]).toBeDefined()
    expect(crons.convexCronJobs.crons["process autonomous merge queue"]).toEqual(
      expect.objectContaining({
        name: "projectWorkspace:dispatchMergeQueueTickInternal"
      })
    )

    // Verify listMergeQueueCandidateProjectsInternal & dispatchMergeQueueTickInternal execute cleanly in convex-test
    const t = convexTest(convexSchema, confectModules)
    workpoolTest.register(t, "workpool")
    const aliceIdentity: Partial<UserIdentity> = {
      subject: "acct_mq_cron",
      issuer: "https://openagents.com",
      email: "mq@openagents.com",
      sid: "sid_mq",
      tokenIdentifier: "https://openagents.com|acct_mq_cron"
    }
    const alice = t.withIdentity(aliceIdentity)

    const runAction = <A extends Ref.AnyAction>(ref: A, args: Ref.Args<A>) =>
      Effect.runPromise(
        Ref.runWithCodec(ref, args, (fnRef, encoded) =>
          (t.action as (fn: unknown, a: unknown) => Promise<unknown>)(fnRef, encoded)
        )
      )
    const runQuery = <Q extends Ref.AnyQuery>(ref: Q, args: Ref.Args<Q>) =>
      Effect.runPromise(
        Ref.runWithCodec(ref, args, (fnRef, encoded) =>
          (t.query as (fn: unknown, a: unknown) => Promise<unknown>)(fnRef, encoded)
        )
      )
    const runAliceMutation = <M extends Ref.AnyMutation>(ref: M, args: Ref.Args<M>) =>
      Effect.runPromise(
        Ref.runWithCodec(ref, args, (fnRef, encoded) =>
          (alice.mutation as (fn: unknown, a: unknown) => Promise<unknown>)(fnRef, encoded)
        )
      )

    const proj = await runAliceMutation(refs.public.projects.upsert, {
      name: "Cron Merge Project",
      githubRepo: "OpenAgentsInc/openagents.com"
    })
    await runAliceMutation(refs.public.projectWorkspace.upsertPullRequest, {
      projectId: proj.projectId,
      conversationId: "conv_cron_333",
      repoSlug: "OpenAgentsInc/openagents.com",
      prNumber: 333,
      title: "Auto-merge PR",
      branchName: "oa/auto-merge-333",
      status: "approved",
      ciPassed: 2,
      ciFailed: 0,
      ciInProgress: 0,
      autoMerge: true
    })

    const candidates = await runQuery(
      refs.internal.projectWorkspace.listMergeQueueCandidateProjectsInternal,
      {}
    )
    expect(candidates).toContainEqual({
      projectId: proj.projectId,
      accountId: "acct_mq_cron",
      readyPrCount: 1
    })

    const origFetch = globalThis.fetch
    const prevBase = process.env["OA_APP_BASE_URL"]
    const prevSec = process.env["OA_CONVEX_INTERNAL_SECRET"]
    const tickCalls: Array<{ readonly url: string; readonly body: string }> = []
    process.env["OA_APP_BASE_URL"] = "https://openagents.test"
    process.env["OA_CONVEX_INTERNAL_SECRET"] = "cron_tick_secret_test"
    globalThis.fetch = vi.fn(async (input, init) => {
      tickCalls.push({
        url: String(input),
        body: String(init?.body ?? "")
      })
      return new Response(JSON.stringify({ ok: true, mergedCount: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }) as unknown as typeof fetch

    try {
      const dispatchRes = await runAction(
        refs.internal.projectWorkspace.dispatchMergeQueueTickInternal,
        {}
      )
      expect(dispatchRes.dispatchedProjects).toBe(1)
      expect(dispatchRes.outcome).toBe("dispatched")
      expect(tickCalls).toHaveLength(1)
      expect(tickCalls[0]!.url).toBe("https://openagents.test/api/internal/projects/merge-queue/tick")
      expect(JSON.parse(tickCalls[0]!.body)).toEqual({
        projects: [{ projectId: proj.projectId, accountId: "acct_mq_cron" }]
      })
    } finally {
      globalThis.fetch = origFetch
      if (prevBase === undefined) delete process.env["OA_APP_BASE_URL"]
      else process.env["OA_APP_BASE_URL"] = prevBase
      if (prevSec === undefined) delete process.env["OA_CONVEX_INTERNAL_SECRET"]
      else process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSec
    }
  })

  it("MCP gateway resource endpoint serves built-in ui:// app HTML and validates OAuth complete-url requests", async () => {
    const harness = makeLiveAutonomousHttpHarness()
    try {
      const builtInRes = await jsonReq(
        harness.handler,
        "GET",
        `/api/projects/prj_any/mcp/resource?uri=${encodeURIComponent(OPENAGENTS_STATUS_APP_URI)}`
      )
      expect(builtInRes.status).toBe(200)
      expect(builtInRes.data["uri"]).toBe(OPENAGENTS_STATUS_APP_URI)
      expect(String(builtInRes.data["html"])).toContain("OpenAgents Control Plane")

      const badScheme = await jsonReq(
        harness.handler,
        "GET",
        `/api/projects/prj_any/mcp/resource?uri=${encodeURIComponent("https://evil.example/app.html")}`
      )
      expect(badScheme.status).toBe(400)

      const badCallback = await jsonReq(
        harness.handler,
        "POST",
        "/api/mcp/oauth/complete-url",
        { callbackUrl: "not-a-valid-url" }
      )
      expect(badCallback.status).toBe(400)
    } finally {
      await harness.dispose()
    }
  })
})
