// Firm reason: 1 (Full-loop multi-surface OpenAgents Pro dogfood E2E + ConvexAdminClient write-through/read-through verification, #14387).
// @vitest-environment happy-dom
import { execFile } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { GlobalAttentionInboxHost } from "../client/components/GlobalAttentionInboxHost.ts"
import { ProjectSurfaceCanvasHost } from "../client/components/ProjectSurfaceCanvasHost.ts"
import {
  AttentionRoutingRulesQuery,
  CreateAttentionRoutingRuleCommand,
  DeleteAttentionRoutingRuleCommand,
  RouteAttentionInteractionCommand
} from "../client/queries/AttentionRoutingQueries.ts"
import {
  AttentionInboxQuery,
  InteractionMutationAck,
  ResolveProjectInteractionCommand
} from "../client/queries/InteractionQueries.ts"
import {
  ExecuteProjectSurfaceBridgeCommand,
  ProjectSurfaceRevisionsQuery,
  PublishProjectSurfaceCommand,
  SurfaceMutationAck
} from "../client/queries/ProPrimitivesQueries.ts"
import { parseArgs, runHttpLongPollRelay } from "../standalone/desktop-host-bridge.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { AttentionRoutingService } from "../server/AttentionRoutingService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService, type RecordedAskEmail } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { PlatformV1CoreService } from "../server/PlatformV1CoreService.ts"
import { PlatformV1ManagedService } from "../server/PlatformV1ManagedService.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProGovernanceService } from "../server/ProGovernanceService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProWorkAndSurfaceService } from "../server/ProWorkAndSurfaceService.ts"
import { DesktopHostRoutes } from "../server/routes/desktopHostRoutes.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { PlatformV1CoreRoutes } from "../server/routes/platformV1CoreRoutes.ts"
import { PlatformV1ManagedRoutes } from "../server/routes/platformV1ManagedRoutes.ts"
import { ProContextRoutes } from "../server/routes/proContextRoutes.ts"
import { ProGovernanceRoutes } from "../server/routes/proGovernanceRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { ProWorkAndSurfaceRoutes } from "../server/routes/proWorkAndSurfaceRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { TeamsRoutes } from "../server/routes/teamsRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const execFileAsync = promisify(execFile)
const DOGFOOD_SECRET = "pro-full-loop-dogfood-secret-0123456789abcdef"
const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const makeDogfoodHarness = (opts?: {
  readonly convexClient?: ConvexAdminClientApi | null | undefined
  readonly sharedTeamProjects?: Layer.Layer<TeamProjectStore> | undefined
  readonly sharedWorkspaceStore?: Layer.Layer<ProjectWorkspaceStore, never, TeamProjectStore> | undefined
}) => {
  const sentEmails: Array<RecordedAskEmail> = []
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: DOGFOOD_SECRET,
      defaultDevAccount: "acct_founder",
      apiTokens: new Map()
    })
  )
  const desktopHubLayer = DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer))
  const tpLayer = opts?.sharedTeamProjects ?? TeamProjectStore.layerMemory
  const wsLayer = (opts?.sharedWorkspaceStore ?? ProjectWorkspaceStore.layerMemory).pipe(
    Layer.provideMerge(tpLayer)
  )
  const baseStores = Layer.mergeAll(
    authLayer,
    desktopHubLayer,
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    CreditLedgerService.layerFromEnv,
    MemoryLedgerStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    wsLayer
  )
  const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const interactionLayer = InteractionService.layerMemory({
    replyTokenSecret: "dogfood-hmac-reply-secret-0123456789!",
    publicOrigin: "http://127.0.0.1",
    convexClient: opts?.convexClient ?? null,
    onEmailDispatched: (email) => {
      sentEmails.push(email)
    }
  }).pipe(Layer.provideMerge(coreHub))

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    AttentionRoutingService.layerMemory({ convexClient: opts?.convexClient ?? null }).pipe(
      Layer.provideMerge(interactionLayer)
    ),
    ProContextService.layerMemory({ convexClient: opts?.convexClient ?? null }).pipe(
      Layer.provideMerge(coreHub)
    ),
    ProGovernanceService.layerMemory({ convexClient: opts?.convexClient ?? null }).pipe(
      Layer.provideMerge(interactionLayer)
    ),
    ProWorkAndSurfaceService.layerMemory({ convexClient: opts?.convexClient ?? null }).pipe(
      Layer.provideMerge(interactionLayer)
    ),
    PlatformV1CoreService.layerMemory({ convexClient: opts?.convexClient ?? null }).pipe(
      Layer.provideMerge(coreHub)
    ),
    PlatformV1ManagedService.layerMemory({ convexClient: opts?.convexClient ?? null }).pipe(
      Layer.provideMerge(interactionLayer)
    ),
    desktopHubLayer,
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const routes = Layer.mergeAll(
    ApiRoutes,
    TeamsRoutes,
    ProjectsRoutes,
    DesktopHostRoutes,
    InteractionsRoutes,
    ProContextRoutes,
    ProGovernanceRoutes,
    ProWorkAndSurfaceRoutes,
    PlatformV1CoreRoutes,
    PlatformV1ManagedRoutes,
    SessionControlRoutes
  )

  const webApp = HttpRouter.toWebHandler(routes.pipe(Layer.provide(serverLayer)))
  const tokenFor = (accountId: string) =>
    signSessionToken(
      { accountId, kind: "person", label: accountId, email: `${accountId}@example.com` },
      DOGFOOD_SECRET
    )

  const jsonReq = async <T = any>(
    accountId: string | null,
    method: string,
    urlPath: string,
    body?: unknown
  ) => {
    const res = await webApp.handler(
      new Request(`http://127.0.0.1${urlPath}`, {
        method,
        headers: {
          ...(accountId ? { authorization: `Bearer ${tokenFor(accountId)}` } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
    )
    const json = (await res.json()) as T
    return { status: res.status, json }
  }

  return { webApp, sentEmails, tokenFor, jsonReq, dispose: () => webApp.dispose() }
}

const startLoopbackServer = async (
  handler: (req: Request) => Promise<Response>,
  onRequest?: (method: string, url: string) => void
) => {
  const srv = http.createServer(async (req, res) => {
    try {
      onRequest?.(req.method ?? "GET", req.url ?? "/")
      const chunks: Array<Buffer> = []
      for await (const ch of req) {
        chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
      }
      const bodyBuf = Buffer.concat(chunks)
      const port = (srv.address() as { port: number }).port
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v)
        else if (Array.isArray(v)) headers.set(k, v.join(", "))
      }
      const webRes = await handler(
        new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, {
          method: req.method ?? "GET",
          headers,
          ...(bodyBuf.length > 0 && req.method !== "GET" && req.method !== "HEAD"
            ? { body: bodyBuf }
            : {})
        })
      )
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    } catch (err) {
      res.statusCode = 500
      res.end(JSON.stringify({ error: String(err) }))
    }
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as { port: number }).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve()))
  }
}

describe("OpenAgents Pro Full-Loop Dogfood & Convex Persistence (#14387)", () => {
  it("runs continuous full-loop Pro dogfood: oa-pro SessionStart hydration -> ConnectorMount RAG -> /email [ASK] digest -> Global Attention Inbox routing & resolution -> /surface MCP Apps patch -> /consult Desktop consult_read -> /v1/sessions approval bridge", async () => {
    const h = makeDogfoodHarness()
    let notifyPeerPoll: (() => void) | null = null
    const peerPollReady = new Promise<void>((resolve) => {
      notifyPeerPoll = resolve
    })
    const loopback = await startLoopbackServer((req) => h.webApp.handler(req), (method, url) => {
      if (method === "GET" && url.startsWith("/api/desktop/hosts/host_dogfood_peer/poll")) {
        notifyPeerPoll?.()
      }
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pro-dogfood-"))
    cleanupDirs.push(tmpRoot)
    const repoCwd = path.join(tmpRoot, "acme-platform")
    const oaSessionsDir = path.join(tmpRoot, "peer-sessions")
    fs.mkdirSync(repoCwd, { recursive: true })
    fs.mkdirSync(oaSessionsDir, { recursive: true })
    fs.writeFileSync(
      path.join(oaSessionsDir, "worker-settlement-1.ajr"),
      [
        JSON.stringify({ role: "user", text: "Settlement ledger notes" }),
        JSON.stringify({
          role: "assistant",
          text: "Settlement ledger batches require idempotent batch_key headers. partnerFee=18bps."
        })
      ].join("\n") + "\n"
    )

    try {
      // 1. Create team + 2 projects (Intake + Platform) with @acct_founder and @acct_peer
      const teamRes = await h.jsonReq("acct_founder", "POST", "/api/teams", {
        name: "Core Engineering",
        slug: "core-eng"
      })
      expect(teamRes.status).toBe(201)
      const teamId = teamRes.json.team.id as string

      const invRes = await h.jsonReq("acct_founder", "POST", `/api/teams/${teamId}/members`, {
        email: "acct_peer@example.com",
        role: "member"
      })
      await h.jsonReq(
        "acct_peer",
        "POST",
        `/api/teams/invitations/${invRes.json.invitation.id}/accept`,
        {}
      )

      const pPlatform = await h.jsonReq("acct_founder", "POST", "/api/projects", {
        name: "Acme Platform",
        slug: "acme-platform",
        teamId,
        githubRepo: "acme/acme-platform",
        description: "Primary platform",
        instructions: ""
      })
      const pOps = await h.jsonReq("acct_founder", "POST", "/api/projects", {
        name: "Acme Ops",
        slug: "acme-ops",
        teamId,
        githubRepo: "acme/acme-ops",
        description: "Ops routing target",
        instructions: ""
      })
      const projectId = pPlatform.json.project.id as string
      const opsProjectId = pOps.json.project.id as string

      // 2. Execute real standalone `scripts/oa-pro.mjs` CLI to store standing user memory + hydrate SessionStart!
      const founderToken = h.tokenFor("acct_founder")
      const cliScript = path.resolve(process.cwd(), "scripts/oa-pro.mjs")
      await execFileAsync(
        process.execPath,
        [
          cliScript,
          "remember",
          "--scope",
          "user",
          "--key",
          "arch/currency",
          "Always render USD credits ($10.00) in v1 UI."
        ],
        {
          env: {
            ...process.env,
            OA_CONTROL_PLANE_ORIGIN: loopback.baseUrl,
            OA_DESKTOP_TOKEN: founderToken
          },
          timeout: 15_000
        }
      )

      // Ingest ConnectorMount spec into Acme Platform before SessionStart hydration
      const ingested = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${projectId}/context/ingest`,
        {
          mountId: "mnt_drive_specs",
          sourceKind: "connector_file",
          authorityTier: "approved_spec",
          documents: [
            {
              sourceId: "spec_settlement_v1",
              title: "Settlement Window Spec",
              pathOrUrl: "drive://specs/settlement-window",
              content: "Instant T+0 settlement requires dual ledger reconciliation before release."
            }
          ]
        }
      )
      expect(ingested.status).toBe(201)

      const hydratedCli = await execFileAsync(
        process.execPath,
        [
          cliScript,
          "session-start",
          "--project",
          projectId,
          "--cwd",
          repoCwd,
          "--repo",
          "acme/acme-platform",
          "--query",
          "settlement reconciliation",
          "--json"
        ],
        {
          env: {
            ...process.env,
            OA_CONTROL_PLANE_ORIGIN: loopback.baseUrl,
            OA_DESKTOP_TOKEN: founderToken
          },
          timeout: 15_000
        }
      )
      const hydratedJson = JSON.parse(hydratedCli.stdout)
      expect(hydratedJson.renderedContextMarkdown).toContain("Always render USD credits ($10.00)")
      expect(hydratedJson.contextBundle.selected.length).toBeGreaterThanOrEqual(1)

      // 3. Coordinator `/email` `[ASK]` digest -> inbound reply -> Global Attention Inbox route + resolve -> resume queue!
      const emailSlash = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        {
          text: "/email exec@example.com Confirm launch settlement tier: Instant T+0 or Standard T+1?"
        }
      )
      expect(emailSlash.status).toBe(200)
      expect(h.sentEmails).toHaveLength(1)
      const dispatchedEmail = h.sentEmails[0]!

      const openList = await h.jsonReq(
        "acct_founder",
        "GET",
        `/api/projects/${projectId}/interactions?state=open`
      )
      const askIxnId = openList.json.interactions[0].interactionId as string

      // Route ask to Acme Ops + save persistent rule
      const routedAsk = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projections/attention/${askIxnId}/route`,
        {
          sourceProjectId: projectId,
          targetProjectId: opsProjectId,
          targetConversationId: "conv_ops_launch",
          saveAsRule: true,
          senderPattern: "exec@example.com"
        }
      )
      expect(routedAsk.status).toBe(200)
      expect(routedAsk.json.createdRule?.senderPattern).toBe("exec@example.com")

      // Post inbound email reply ("1 - ship with 50k cap")
      const inboundReply = await h.jsonReq(
        null,
        "POST",
        "/api/webhooks/interactions/reply",
        {
          replyToken: dispatchedEmail.replyToken,
          sender: "exec@example.com",
          text: "1 - ship with $500 daily sandbox cap"
        }
      )
      expect(inboundReply.status).toBe(200)

      const resolvedAsk = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${opsProjectId}/interactions/${askIxnId}/resolve`,
        { injectIntoSession: true }
      )
      expect(resolvedAsk.status).toBe(200)
      expect(resolvedAsk.json.interaction.state).toBe("resolved")

      // 4. `/surface` live MCP Apps canvas publication -> `surface_bridge` patches WorkItem (r1 -> r2)!
      const workCreated = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${projectId}/work`,
        {
          title: "Instant T+0 Settlement Engine",
          disposition: "keep_full",
          timeboxEstimateDays: 15
        }
      )
      const workItemId = workCreated.json.item.workItemId as string

      const surfPublished = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        {
          text: "/surface Settlement Scope Gate :: Keep Full | Reduce Scope | Defer"
        }
      )
      expect(surfPublished.status).toBe(200)
      const surfItemId = surfPublished.json.surface.item.id as string

      const surfBridged = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${projectId}/library/${surfItemId}/bridge`,
        {
          action: "patch_work_items",
          expectedRevision: 1,
          summaryNote: "Reduced Instant T+0 Settlement Engine to staged pilot",
          workPatches: [{ workItemId, disposition: "keep_reduced", timeboxEstimateDays: 8 }]
        }
      )
      expect(surfBridged.status).toBe(200)
      expect(surfBridged.json.revision.revision).toBe(2)

      // 5. `/consult @acct_peer` over live enrolled Desktop host `consult_read` with DisclosurePolicy redaction!
      await h.jsonReq(
        "acct_peer",
        "PUT",
        "/api/scopes/account/acct_peer/disclosure-policy",
        {
          allowedScopes: ["desktop", "user", "project"],
          redactedFields: ["partnerFee"],
          maxRows: 3,
          observerGrants: [{ observerPrincipalId: "acct_founder", allowAutoConsult: true }],
          requireSignoffForExternal: false
        }
      )

      const peerBridgeOpts = parseArgs([
        "--origin",
        loopback.baseUrl,
        "--token",
        h.tokenFor("acct_peer"),
        "--host-id",
        "host_dogfood_peer",
        "--label",
        "Peer Workstation",
        "--workspace",
        repoCwd,
        "--poll-ms",
        "4000",
        "--http-only",
        "--allow-consult-read",
        "--once"
      ])
      const peerFetchImpl: typeof fetch = (input, init) => {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url
        if (rawUrl.includes("/api/desktop/hosts/host_dogfood_peer/poll")) {
          notifyPeerPoll?.()
        }
        return h.webApp.handler(new Request(rawUrl, init))
      }
      const peerRelayPromise = runHttpLongPollRelay({
        opts: peerBridgeOpts,
        hostId: "host_dogfood_peer",
        realRoots: [fs.realpathSync(repoCwd)],
        generation: 1,
        fetchImpl: peerFetchImpl,
        chatHistoryOpts: {
          openagentsDir: oaSessionsDir,
          antigravityDir: path.join(tmpRoot, "empty-ag")
        }
      })
      await peerPollReady

      const [consultRes] = await Promise.all([
        h.jsonReq("acct_founder", "POST", `/api/projects/${projectId}/acp`, {
          targetAccountId: "@acct_peer",
          question: "batch_key"
        }),
        peerRelayPromise
      ])
      expect(consultRes.status).toBe(200)
      expect(consultRes.json.desktopHostId).toBe("host_dogfood_peer")
      expect(consultRes.json.citations[0].sourceKind).toBe("desktop_consult")
      expect(consultRes.json.citations[0].snippet).toContain("partnerFee=[REDACTED]")

      // 6. `/v1/sessions` Managed Session tool-approval bridge -> Project Interaction -> resolve!
      const v1Agent = await h.jsonReq("acct_founder", "POST", "/v1/agents", {
        name: "Settlement Verifier",
        model: "gemini-4-neon",
        project_id: projectId
      })
      const v1Session = await h.jsonReq("acct_founder", "POST", "/v1/sessions", {
        title: "Verify Settlement Ledger",
        agent_id: v1Agent.json.id,
        project_id: projectId
      })
      expect(v1Session.status).toBe(201)
      const managedSessionId = v1Session.json.id as string

      const v1Ev = await h.jsonReq(
        "acct_founder",
        "POST",
        `/v1/sessions/${managedSessionId}/events`,
        {
          events: [
            {
              type: "agent.tool_approval_required",
              data: { prompt: "Approve production ledger reconciliation dry-run?" }
            }
          ]
        }
      )
      expect(v1Ev.status).toBe(201)
      const bridgedIxnId = v1Ev.json.data[0].interaction_id as string
      expect(bridgedIxnId).toMatch(/^ixn_/)

      const resolvedBridgeIxn = await h.jsonReq(
        "acct_founder",
        "POST",
        `/api/projects/${projectId}/interactions/${bridgedIxnId}/resolve`,
        { choiceId: "approve" }
      )
      expect(resolvedBridgeIxn.status).toBe(200)
      expect(resolvedBridgeIxn.json.interaction.state).toBe("resolved")
    } finally {
      await loopback.close()
      await h.dispose()
    }
  })

  it("persists write-through mutations to ConvexAdminClient and hydrates read-through state on cold service restart", async () => {
    const tables = {
      rules: new Map<string, Record<string, unknown>>(),
      workItems: new Map<string, Record<string, unknown>>(),
      revisions: new Map<string, Array<Record<string, unknown>>>(),
      memoryStores: new Map<string, Record<string, unknown>>(),
      policies: new Map<string, Record<string, unknown>>(),
      files: new Map<string, Record<string, unknown>>(),
      agents: new Map<string, Record<string, unknown>>()
    }

    const mockConvexClient: ConvexAdminClientApi = {
      url: "https://convex-staging.openagents.com",
      query: (name, args: any) =>
        Effect.sync(() => {
          if (name === "projectPrimitives:listAttentionRoutingRulesInternal") {
            return [...tables.rules.values()].filter((r) => r["accountId"] === args.accountId) as any
          }
          if (name === "projectPrimitives:listWorkItemsByProjectInternal") {
            return [...tables.workItems.values()].filter((w) => w["projectId"] === args.projectId) as any
          }
          if (name === "projectPrimitives:listLibraryRevisionsInternal") {
            return (tables.revisions.get(args.itemId) ?? []) as any
          }
          if (name === "contextStores:listMemoryStoresByOwnerInternal") {
            return [...tables.memoryStores.values()].filter(
              (s) => s["ownerScope"] === args.ownerScope && s["ownerId"] === args.ownerId
            ) as any
          }
          if (name === "capabilitiesAndVaults:getDisclosurePolicyInternal") {
            return (tables.policies.get(`${args.scope}:${args.scopeId}`) ?? null) as any
          }
          if (name === "platformApi:listWorkspaceFilesInternal") {
            return [...tables.files.values()].filter(
              (f) => f["ownerScope"] === args.ownerScope && f["ownerId"] === args.ownerId
            ) as any
          }
          if (name === "managedAgents:listAgentsByOwnerInternal") {
            return [...tables.agents.values()].filter(
              (a) => a["ownerScope"] === args.ownerScope && a["ownerId"] === args.ownerId
            ) as any
          }
          return [] as any
        }),
      mutation: (name, args: any) =>
        Effect.sync(() => {
          if (name === "projectPrimitives:upsertAttentionRoutingRuleInternal") {
            const doc = { ...args, createdMs: args.nowMs, updatedMs: args.nowMs }
            tables.rules.set(args.ruleId, doc)
            return doc as any
          }
          if (name === "projectPrimitives:upsertWorkItemInternal") {
            const prev = tables.workItems.get(args.workItemId)
            const doc = {
              ...args,
              revision: ((prev?.["revision"] as number | undefined) ?? 0) + 1,
              createdMs: prev?.["createdMs"] ?? args.nowMs,
              updatedMs: args.nowMs
            }
            tables.workItems.set(args.workItemId, doc)
            return doc as any
          }
          if (name === "projectPrimitives:appendLibraryRevisionInternal") {
            const list = tables.revisions.get(args.itemId) ?? []
            const doc = {
              ...args,
              revision: (list[0]?.["revision"] as number | undefined ?? 0) + 1,
              createdByAccountId: args.actorAccountId,
              createdMs: args.nowMs
            }
            tables.revisions.set(args.itemId, [doc, ...list])
            return doc as any
          }
          if (name === "contextStores:upsertMemoryStoreInternal") {
            const doc = {
              ...args,
              status: "active",
              createdMs: args.nowMs,
              updatedMs: args.nowMs
            }
            tables.memoryStores.set(args.memoryStoreId, doc)
            return doc as any
          }
          if (name === "capabilitiesAndVaults:upsertDisclosurePolicyInternal") {
            const doc = { ...args, updatedMs: args.nowMs }
            tables.policies.set(`${args.scope}:${args.scopeId}`, doc)
            return doc as any
          }
          if (name === "platformApi:upsertWorkspaceFileInternal") {
            const doc = { ...args, createdMs: args.nowMs }
            tables.files.set(args.fileId, doc)
            return doc as any
          }
          if (name === "managedAgents:upsertAgentInternal") {
            const doc = {
              ...args,
              version: 1,
              status: "active",
              createdMs: args.nowMs,
              updatedMs: args.nowMs
            }
            tables.agents.set(args.agentId, doc)
            return { agent: doc, version: doc } as any
          }
          return {} as any
        }),
      action: () => Effect.succeed({} as any),
      watchDesktopExec: () => Effect.succeed(null)
    }

    // Share TeamProjectStore + ProjectWorkspaceStore across Instance A and Instance B to simulate persistent project catalog
    const sharedTpInstance = TeamProjectStore.makeMemory()
    const sharedTp = Layer.succeed(TeamProjectStore, sharedTpInstance)
    const instanceA = makeDogfoodHarness({
      convexClient: mockConvexClient,
      sharedTeamProjects: sharedTp
    })

    let projectId = ""
    let surfaceItemId = ""
    try {
      const proj = await instanceA.jsonReq("acct_persist", "POST", "/api/projects", {
        name: "Convex Durable Project",
        slug: "convex-durable",
        githubRepo: "org/durable",
        description: "Durability check",
        instructions: ""
      })
      projectId = proj.json.project.id as string

      await instanceA.jsonReq("acct_persist", "POST", "/api/projections/attention/rules", {
        senderPattern: "vip@example.com",
        targetProjectId: projectId,
        autoInject: true
      })
      await instanceA.jsonReq("acct_persist", "POST", `/api/projects/${projectId}/work`, {
        title: "Durable Workstream",
        disposition: "keep_full",
        timeboxEstimateDays: 7
      })
      const surf = await instanceA.jsonReq(
        "acct_persist",
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        { text: "/surface Durable Canvas :: Option A | Option B" }
      )
      surfaceItemId = surf.json.surface.item.id as string

      await instanceA.jsonReq("acct_persist", "POST", "/v1/memory_stores", {
        name: "Durable Memory Store",
        description: "Persisted in Convex"
      })
      await instanceA.jsonReq(
        "acct_persist",
        "PUT",
        "/api/scopes/account/acct_persist/disclosure-policy",
        {
          allowedScopes: ["project", "desktop"],
          redactedFields: ["ssn"],
          maxRows: 4,
          requireSignoffForExternal: true
        }
      )
      await instanceA.jsonReq("acct_persist", "POST", "/v1/files", {
        filename: "durable-spec.md",
        mime_type: "text/markdown",
        content: "# Durable Spec"
      })
      await instanceA.jsonReq("acct_persist", "POST", "/v1/agents", {
        name: "Durable Agent",
        model: "gemini-4-neon"
      })
    } finally {
      await instanceA.dispose()
    }

    // Boot completely fresh cold-start Instance B sharing only ConvexAdminClient + project catalog!
    const instanceB = makeDogfoodHarness({
      convexClient: mockConvexClient,
      sharedTeamProjects: sharedTp
    })
    try {
      const rules = await instanceB.jsonReq(
        "acct_persist",
        "GET",
        "/api/projections/attention/rules"
      )
      expect(rules.json.rules).toHaveLength(1)
      expect(rules.json.rules[0].senderPattern).toBe("vip@example.com")

      const work = await instanceB.jsonReq("acct_persist", "GET", `/api/projects/${projectId}/work`)
      expect(work.json.items).toHaveLength(1)
      expect(work.json.items[0].title).toBe("Durable Workstream")

      const revs = await instanceB.jsonReq(
        "acct_persist",
        "GET",
        `/api/projects/${projectId}/library/${surfaceItemId}/revisions`
      )
      expect(revs.json.revisions).toHaveLength(1)
      expect(revs.json.revisions[0].title).toBe("Durable Canvas")

      const stores = await instanceB.jsonReq("acct_persist", "GET", "/v1/memory_stores")
      expect(stores.json.data).toHaveLength(1)
      expect(stores.json.data[0].name).toBe("Durable Memory Store")

      const pol = await instanceB.jsonReq(
        "acct_persist",
        "GET",
        "/api/scopes/account/acct_persist/disclosure-policy"
      )
      expect(pol.json.policy.redactedFields).toEqual(["ssn"])
      expect(pol.json.policy.maxRows).toBe(4)

      const files = await instanceB.jsonReq("acct_persist", "GET", "/v1/files")
      expect(files.json.data).toHaveLength(1)
      expect(files.json.data[0].filename).toBe("durable-spec.md")

      const agents = await instanceB.jsonReq("acct_persist", "GET", "/v1/agents")
      expect(agents.json.data).toHaveLength(1)
      expect(agents.json.data[0].name).toBe("Durable Agent")
    } finally {
      await instanceB.dispose()
    }
  })

  it.effect("renders GlobalAttentionInboxHost and ProjectSurfaceCanvasHost side-by-side in HtmlPlay", () =>
    Effect.gen(function*() {
      const layer = Layer.mergeAll(
        TestHost.layer(),
        AttentionInboxQuery.toLayer(() =>
          Effect.succeed({
            openCount: 1,
            replyReadyCount: 1,
            interactions: [
              {
                interactionId: "ixn_dogfood_1",
                projectId: "proj_1",
                accountId: "acct_founder",
                targetKind: "conversation" as const,
                targetId: "conv_1",
                kind: "question" as const,
                state: "viewed" as const,
                title: "Settlement Tier Confirmation",
                prompt: "Instant T+0 or Standard T+1?",
                choices: [{ id: "t0", label: "Instant T+0", recommended: true }],
                allowFreeform: true,
                resumeMode: "confirm" as const,
                externalBindings: [],
                hasPendingExternalReply: true,
                pendingExternalReply: {
                  channel: "email" as const,
                  respondentLabel: "exec@example.com",
                  choiceId: "t0",
                  choiceLabel: "Instant T+0",
                  rawText: "1",
                  receivedAtMs: 5_000
                },
                createdMs: 1_000,
                updatedMs: 5_000
              }
            ]
          })
        ),
        AttentionRoutingRulesQuery.toLayer(() => Effect.succeed({ rules: [] })),
        ResolveProjectInteractionCommand.toLayer(() =>
          Effect.succeed(InteractionMutationAck.Ok({ message: "Resolved." }))
        ),
        RouteAttentionInteractionCommand.toLayer(() =>
          Effect.succeed({ _tag: "Ok" as const, message: "Routed." })
        ),
        CreateAttentionRoutingRuleCommand.toLayer(() =>
          Effect.succeed({ _tag: "Ok" as const, message: "Saved." })
        ),
        DeleteAttentionRoutingRuleCommand.toLayer(() =>
          Effect.succeed({ _tag: "Ok" as const, message: "Deleted." })
        ),
        ProjectSurfaceRevisionsQuery.toLayer(() =>
          Effect.succeed({
            itemId: "surf_dogfood_1",
            revisions: [
              {
                revisionId: "artv_dogfood_2",
                itemId: "surf_dogfood_1",
                projectId: "proj_1",
                revision: 2,
                title: "Settlement Scope Gate",
                mimeType: "text/html;profile=mcp-app",
                content: "<!doctype html><html><body>r2</body></html>",
                summary: "Reduced scope",
                sha256: "c".repeat(64),
                byteLength: 43,
                actorAccountId: "acct_founder",
                createdMs: 6_000
              }
            ]
          })
        ),
        ExecuteProjectSurfaceBridgeCommand.toLayer(() =>
          Effect.succeed(
            SurfaceMutationAck.Ok({ message: "Updated.", revision: null, createdItemId: null })
          )
        ),
        PublishProjectSurfaceCommand.toLayer(() =>
          Effect.succeed(
            SurfaceMutationAck.Ok({ message: "Published.", revision: null, createdItemId: null })
          )
        )
      )

      yield* Effect.gen(function*() {
        const inboxPlay = yield* HtmlPlay.make(GlobalAttentionInboxHost, {
          refresh: 0,
          projects: [{ id: "proj_1", name: "Acme Platform" }],
          sessions: [{ id: "conv_1", title: "Launch Thread", projectId: "proj_1" }],
          currentAccountId: "acct_founder",
          currentUserEmail: "founder@example.com"
        })
        yield* inboxPlay.expect(Locator.testId("global-attention-count-badge")).toExist()

        const canvasPlay = yield* HtmlPlay.make(ProjectSurfaceCanvasHost, {
          projectId: "proj_1",
          libraryItems: [
            {
              id: "surf_dogfood_1",
              projectId: "proj_1",
              kind: "artifact",
              title: "Settlement Scope Gate",
              mimeType: "text/html;profile=mcp-app",
              content: "<!doctype html><html><body>r2</body></html>",
              summary: "Reduced scope",
              folder: "",
              pinned: false,
              createdByAccountId: "acct_founder",
              sourceConversationId: "conv_1",
              byteLength: 43,
              comments: [],
              createdAtMs: 1_000,
              updatedAtMs: 6_000
            }
          ],
          refresh: 0
        })
        yield* canvasPlay.expect(Locator.testId("surface-active-revision-badge")).toHaveText("r2")
      }).pipe(Effect.provide(layer))
    })
  )
})
