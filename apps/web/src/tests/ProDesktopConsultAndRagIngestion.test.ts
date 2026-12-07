// Firm reason: 1 (End-to-end live loopback Desktop-host consult_read, DisclosurePolicy signoff, and ConnectorMount RAG ingestion suite, #14386).
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { encodeDesktopConsultReadCommand } from "@openagentsinc/shared/desktop-host.ts"
import { parseArgs, runHttpLongPollRelay } from "../standalone/desktop-host-bridge.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { AttentionRoutingService } from "../server/AttentionRoutingService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import type { EmbeddingProviderConfig } from "../server/proContextIngestion.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProGovernanceService } from "../server/ProGovernanceService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProWorkAndSurfaceService } from "../server/ProWorkAndSurfaceService.ts"
import { DesktopHostRoutes } from "../server/routes/desktopHostRoutes.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { ProContextRoutes } from "../server/routes/proContextRoutes.ts"
import { ProGovernanceRoutes } from "../server/routes/proGovernanceRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { ProWorkAndSurfaceRoutes } from "../server/routes/proWorkAndSurfaceRoutes.ts"
import { TeamsRoutes } from "../server/routes/teamsRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SESSION_SECRET = "pro-desktop-consult-test-secret-0123456789abcdef"
const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const makeMultiPrincipalHarness = (opts?: {
  readonly embeddingConfig?: EmbeddingProviderConfig | undefined
}) => {
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: TEST_SESSION_SECRET,
      defaultDevAccount: "acct_dev",
      apiTokens: new Map()
    })
  )
  const desktopHubLayer = DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer))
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
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
  )
  const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const interactionLayer = InteractionService.layerMemory({
    replyTokenSecret: "consult-rag-test-secret-0123456789!",
    publicOrigin: "http://127.0.0.1"
  }).pipe(Layer.provideMerge(coreHub))

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    AttentionRoutingService.layer.pipe(Layer.provideMerge(interactionLayer)),
    ProContextService.layerMemory({ embeddingConfig: opts?.embeddingConfig }).pipe(
      Layer.provideMerge(coreHub)
    ),
    ProGovernanceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    ProWorkAndSurfaceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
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
    ProWorkAndSurfaceRoutes
  )

  const webApp = HttpRouter.toWebHandler(routes.pipe(Layer.provide(serverLayer)))
  const tokenFor = (accountId: string) =>
    signSessionToken(
      { accountId, kind: "person", label: accountId, email: `${accountId}@example.com` },
      TEST_SESSION_SECRET
    )

  const jsonReq = async <T = any>(
    accountId: string,
    method: string,
    urlPath: string,
    body?: unknown
  ) => {
    const res = await webApp.handler(
      new Request(`http://127.0.0.1${urlPath}`, {
        method,
        headers: {
          authorization: `Bearer ${tokenFor(accountId)}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
    )
    const json = (await res.json()) as T
    return { status: res.status, json }
  }

  return { webApp, tokenFor, jsonReq, dispose: () => webApp.dispose() }
}

const startLoopbackNodeServer = async (
  handler: (req: Request) => Promise<Response>,
  onRequestPath?: (method: string, reqPath: string) => void
) => {
  const srv = http.createServer(async (req, res) => {
    try {
      onRequestPath?.(req.method ?? "GET", req.url ?? "/")
      const chunks: Array<Buffer> = []
      for await (const ch of req) {
        chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
      }
      const bodyBuf = Buffer.concat(chunks)
      const port = (srv.address() as { port: number }).port
      const url = `http://127.0.0.1:${port}${req.url ?? "/"}`
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v)
        else if (Array.isArray(v)) headers.set(k, v.join(", "))
      }
      const webReq = new Request(url, {
        method: req.method ?? "GET",
        headers,
        ...(bodyBuf.length > 0 && req.method !== "GET" && req.method !== "HEAD"
          ? { body: bodyBuf }
          : {})
      })
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((val, key) => res.setHeader(key, val))
      const outBuf = Buffer.from(await webRes.arrayBuffer())
      res.end(outBuf)
    } catch (err) {
      res.statusCode = 500
      res.end(JSON.stringify({ error: String(err) }))
    }
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as { port: number }).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        srv.close(() => resolve())
      })
  }
}

describe("Enrolled Desktop consult_read ACP Bridge & ConnectorMount RAG Ingestion (#14386)", () => {
  it("queries an online enrolled Desktop host via consult_read, enforces DisclosurePolicy (requireSignoffScopes, redactedFields, maxRows, allowedScopes), and refuses terminal-only grants", async () => {
    const h = makeMultiPrincipalHarness()
    let resolvePeerPollEntered: (() => void) | null = null
    const peerPollEntered = new Promise<void>((resolve) => {
      resolvePeerPollEntered = resolve
    })
    const loopback = await startLoopbackNodeServer(
      (req) => h.webApp.handler(req),
      (method, reqPath) => {
        if (method === "GET" && reqPath.startsWith("/api/desktop/hosts/host_peer_macbook_1/poll")) {
          resolvePeerPollEntered?.()
        }
      }
    )

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-loopback-desktop-"))
    cleanupDirs.push(tmpRoot)
    const workspaceDir = path.join(tmpRoot, "workspace")
    const oaSessionsDir = path.join(tmpRoot, "oa-sessions")
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(oaSessionsDir, { recursive: true })

    // Seed two local OpenAgents session journals on @acct_peer's workstation
    fs.writeFileSync(
      path.join(oaSessionsDir, "worker-idempotency-1.ajr"),
      [
        JSON.stringify({
          role: "user",
          text: "Document webhook idempotency design for checkout."
        }),
        JSON.stringify({
          role: "assistant",
          text: "Webhook idempotency uses SHA-256 deduplication keys with 24h TTL. internalMargin=42% and token sk-proj-1234567890abcdefghij."
        })
      ].join("\n") + "\n"
    )
    fs.writeFileSync(
      path.join(oaSessionsDir, "worker-idempotency-2.ajr"),
      [
        JSON.stringify({
          role: "user",
          text: "Second note on replay window."
        }),
        JSON.stringify({
          role: "assistant",
          text: "Webhook idempotency replay window is capped at 300 seconds with HMAC verification. internalMargin=39%."
        })
      ].join("\n") + "\n"
    )
    fs.writeFileSync(
      path.join(oaSessionsDir, "worker-idempotency-3.ajr"),
      [
        JSON.stringify({
          role: "user",
          text: "Third note on dead-letter queue."
        }),
        JSON.stringify({
          role: "assistant",
          text: "Dead-letter queue retries webhook idempotency failures up to 5 times. internalMargin=42% and token sk-proj-1234567890abcdefghij."
        })
      ].join("\n") + "\n"
    )

    try {
      // 1. Create shared team + project between acct_lead and acct_peer
      const teamRes = await h.jsonReq("acct_lead", "POST", "/api/teams", {
        name: "Platform Architecture",
        slug: "platform-arch"
      })
      expect(teamRes.status).toBe(201)
      const teamId = teamRes.json.team.id as string

      const inviteRes = await h.jsonReq("acct_lead", "POST", `/api/teams/${teamId}/members`, {
        email: "acct_peer@example.com",
        role: "member"
      })
      expect(inviteRes.status).toBe(201)
      if (inviteRes.json.invitation?.id) {
        await h.jsonReq(
          "acct_peer",
          "POST",
          `/api/teams/invitations/${inviteRes.json.invitation.id}/accept`,
          {}
        )
      }

      const projRes = await h.jsonReq("acct_lead", "POST", "/api/projects", {
        name: "Checkout Service",
        slug: "checkout-service",
        teamId,
        githubRepo: "org/checkout",
        description: "Checkout",
        instructions: ""
      })
      expect(projRes.status).toBe(200)
      const projectId = projRes.json.project.id as string

      // 2. Verify NIP-HOST least-privilege: a terminal-only host WITHOUT consult_read right is refused (403 missing_right)
      await h.jsonReq("acct_terminal_only", "POST", "/api/desktop/hosts/register", {
        hostId: "host_term_only_1",
        label: "Terminal Only Mac",
        hostname: "term-mac",
        platform: "darwin",
        arch: "arm64",
        generation: 1,
        workspaceRoots: [workspaceDir],
        capabilities: ["terminal"]
      })
      await h.jsonReq(
        "acct_terminal_only",
        "POST",
        "/api/desktop/hosts/host_term_only_1/grants",
        {
          rights: ["terminal"],
          workspaceRoots: [workspaceDir],
          ttlSeconds: 300
        }
      )
      const refusedTermOnly = await h.jsonReq(
        "acct_terminal_only",
        "POST",
        "/api/internal/desktop/exec",
        {
          hostId: "host_term_only_1",
          command: encodeDesktopConsultReadCommand({ action: "search", query: "webhook" }),
          timeoutMs: 2_000
        }
      )
      expect(refusedTermOnly.status).toBe(403)

      // 3. Configure @acct_peer's DisclosurePolicy: requireSignoffScopes: ["desktop"], redactedFields: ["internalMargin"], maxRows: 2
      const putPol = await h.jsonReq(
        "acct_peer",
        "PUT",
        "/api/scopes/account/acct_peer/disclosure-policy",
        {
          allowedScopes: ["desktop", "user", "project"],
          redactedFields: ["internalMargin"],
          maxRows: 2,
          requireSignoffScopes: ["desktop"],
          observerGrants: [
            {
              observerPrincipalId: "acct_lead",
              allowAutoConsult: true
            }
          ],
          requireSignoffForExternal: false
        }
      )
      expect(putPol.status).toBe(200)

      // 4. First /consult suspends on disclosure_signoff Interaction because "desktop" is in requireSignoffScopes!
      const pendingConsult = await h.jsonReq(
        "acct_lead",
        "POST",
        `/api/projects/${projectId}/acp`,
        {
          targetAccountId: "@acct_peer",
          question: "webhook idempotency"
        }
      )
      expect(pendingConsult.status).toBe(202)
      expect(pendingConsult.json.status).toBe("pending_signoff")
      const signoffId = pendingConsult.json.signoffInteractionId as string
      expect(signoffId).toBeTruthy()

      // 5. @acct_peer approves the disclosure_signoff Interaction
      const resolvedIxn = await h.jsonReq(
        "acct_peer",
        "POST",
        `/api/projects/${projectId}/interactions/${signoffId}/resolve`,
        {
          choiceId: "opt_approve"
        }
      )
      expect(resolvedIxn.status).toBe(200)

      // 6. Start the REAL standalone desktop-host-bridge HTTP long-poll relay (--once) for @acct_peer in parallel with approved /consult!
      const peerToken = h.tokenFor("acct_peer")
      const bridgeOpts = parseArgs([
        "--origin",
        loopback.baseUrl,
        "--token",
        peerToken,
        "--host-id",
        "host_peer_macbook_1",
        "--label",
        "Peer MacBook Pro",
        "--workspace",
        workspaceDir,
        "--poll-ms",
        "4000",
        "--http-only",
        "--allow-consult-read",
        "--once"
      ])

      const relayPromise = runHttpLongPollRelay({
        opts: bridgeOpts,
        hostId: "host_peer_macbook_1",
        realRoots: [fs.realpathSync(workspaceDir)],
        generation: 1,
        chatHistoryOpts: {
          openagentsDir: oaSessionsDir,
          antigravityDir: path.join(tmpRoot, "empty-ag")
        }
      })

      await peerPollEntered

      const [answeredConsult, relayOutcome] = await Promise.all([
        h.jsonReq("acct_lead", "POST", `/api/projects/${projectId}/acp`, {
          targetAccountId: "@acct_peer",
          question: "webhook idempotency",
          approvedInteractionId: signoffId
        }),
        relayPromise
      ])

      expect(relayOutcome.hostId).toBe("host_peer_macbook_1")
      expect(answeredConsult.status).toBe(200)
      expect(answeredConsult.json.status).toBe("answered")
      expect(answeredConsult.json.desktopHostId).toBe("host_peer_macbook_1")
      // maxRows: 2 enforced even though 3 sessions matched!
      expect(answeredConsult.json.citations.length).toBe(2)
      expect(answeredConsult.json.citations[0].sourceKind).toBe("desktop_consult")
      expect(answeredConsult.json.redactedFieldCount).toBeGreaterThanOrEqual(1)
      const combinedSnippets = answeredConsult.json.citations
        .map((c: any) => c.snippet)
        .join("\n")
      expect(combinedSnippets).toContain("internalMargin=[REDACTED]")
      expect(combinedSnippets).not.toContain("42%")
      expect(combinedSnippets).not.toContain("sk-proj-1234567890abcdefghij")

      // 7. Restrict allowedScopes to ["project"] (excluding "desktop") and verify desktop_consult is withheld
      await h.jsonReq("acct_peer", "PUT", "/api/scopes/account/acct_peer/disclosure-policy", {
        allowedScopes: ["project"],
        redactedFields: ["internalMargin"],
        maxRows: 5,
        observerGrants: [{ observerPrincipalId: "acct_lead", allowAutoConsult: true }],
        requireSignoffForExternal: false
      })
      const restrictedConsult = await h.jsonReq(
        "acct_lead",
        "POST",
        `/api/projects/${projectId}/acp`,
        {
          targetAccountId: "@acct_peer",
          question: "webhook idempotency"
        }
      )
      expect(restrictedConsult.status).toBe(200)
      expect(
        restrictedConsult.json.citations.some((c: any) => c.sourceKind === "desktop_consult")
      ).toBe(false)
    } finally {
      await loopback.close()
      await h.dispose()
    }
  })

  it("ingests ConnectorMount documents via POST /api/projects/:id/context/ingest with live HTTP embeddings, EvidenceGraph supersedes provenance, offline fallback, and secret rejection", async () => {
    let embeddingServerOnline = true
    const embedServer = await startLoopbackNodeServer(async (req) => {
      if (!embeddingServerOnline) {
        return new Response(JSON.stringify({ error: "upstream_offline" }), { status: 503 })
      }
      const body = (await req.json()) as { readonly input: ReadonlyArray<string> }
      const data = body.input.map((text, index) => {
        const lower = text.toLowerCase()
        // Semantic cluster: "settlement" / "clearing" / "payout" map to [1, 0, 0, 0] even without shared words!
        const isSettlementCluster =
          lower.includes("settlement") ||
          lower.includes("clearing") ||
          lower.includes("disbursement")
        const isUiCluster = lower.includes("typography") || lower.includes("monochrome")
        const embedding = isSettlementCluster
          ? [0.98, 0.12, 0.05, 0.0]
          : isUiCluster
            ? [0.02, 0.98, 0.1, 0.0]
            : [0.25, 0.25, 0.85, 0.1]
        return { index, embedding }
      })
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    })

    const h = makeMultiPrincipalHarness({
      embeddingConfig: {
        endpointUrl: `${embedServer.baseUrl}/v1/embeddings`,
        apiKey: "test-local-embed-key",
        model: "text-embedding-3-small"
      }
    })

    try {
      const projRes = await h.jsonReq("acct_rag", "POST", "/api/projects", {
        name: "Ledger Ingestion",
        slug: "ledger-ingestion",
        githubRepo: "org/ledger",
        description: "RAG test",
        instructions: ""
      })
      expect(projRes.status).toBe(200)
      const projectId = projRes.json.project.id as string

      // 1. Ingest ConnectorMount v1 spec + UI doc via live HTTP embedding endpoint
      const ingestV1 = await h.jsonReq(
        "acct_rag",
        "POST",
        `/api/projects/${projectId}/context/ingest`,
        {
          mountId: "mnt_notion_fin",
          connectorKind: "notion",
          sourceKind: "connector_file",
          authorityTier: "approved_spec",
          maxTokensPerChunk: 55,
          overlapTokens: 8,
          documents: [
            {
              sourceId: "doc_clearing_spec",
              sourceRevision: "v1",
              title: "Clearing Cadence v1",
              pathOrUrl: "notion://specs/clearing-v1",
              content:
                "# Daily Clearing\nMerchant clearing batches execute at 02:00 UTC with T+2 bank settlement.\n\n# Reconciliation\nEvery clearing batch emits an immutable ledger digest before ACH transmission."
            },
            {
              sourceId: "doc_ui_tokens",
              sourceRevision: "v1",
              title: "Monochrome Tokens",
              pathOrUrl: "notion://specs/ui-tokens",
              content: "Use neutral semantic typography tokens across workbench surfaces."
            }
          ]
        }
      )
      expect(ingestV1.status).toBe(201)
      expect(ingestV1.json.embeddingProvider).toBe("live_http")
      expect(ingestV1.json.mountId).toBe("mnt_notion_fin")
      expect(ingestV1.json.chunkCount).toBeGreaterThanOrEqual(3)

      // 2. Ingest v2 revision superseding doc_clearing_spec v1!
      const ingestV2 = await h.jsonReq(
        "acct_rag",
        "POST",
        `/api/projects/${projectId}/context/ingest`,
        {
          mountId: "mnt_notion_fin",
          sourceKind: "connector_file",
          authorityTier: "approved_spec",
          documents: [
            {
              sourceId: "doc_clearing_spec_v2",
              supersedesSourceId: "doc_clearing_spec",
              sourceRevision: "v2",
              title: "Clearing Cadence v2",
              pathOrUrl: "notion://specs/clearing-v2",
              content:
                "Merchant disbursement batches now execute hourly on same-day FedNow settlement rails."
            }
          ]
        }
      )
      expect(ingestV2.status).toBe(201)
      expect(ingestV2.json.embeddingProvider).toBe("live_http")

      // 3. Query with semantic term ("disbursement settlement") and verify v2 is selected + EvidenceGraph records supersedes provenance!
      const selected = await h.jsonReq(
        "acct_rag",
        "POST",
        `/api/projects/${projectId}/context/select`,
        {
          query: "disbursement settlement",
          maxChunks: 5
        }
      )
      expect(selected.status).toBe(200)
      expect(selected.json.selected.length).toBeGreaterThanOrEqual(1)
      expect(selected.json.selected[0].chunk.sourceId).toBe("doc_clearing_spec_v2")
      expect(selected.json.selected[0].chunk.mountId).toBe("mnt_notion_fin")
      // v1 chunks were superseded by v2 and excluded from active selected chunks
      expect(
        selected.json.selected.some((s: any) => s.chunk.sourceId === "doc_clearing_spec")
      ).toBe(false)
      expect(selected.json.evidenceGraph.supersededChunkIds.length).toBeGreaterThanOrEqual(1)
      expect(
        selected.json.evidenceGraph.edges.some((e: any) => e.relation === "supersedes")
      ).toBe(true)

      // 4. Take embedding server offline and verify deterministic local fallback works seamlessly
      embeddingServerOnline = false
      const ingestOffline = await h.jsonReq(
        "acct_rag",
        "POST",
        `/api/projects/${projectId}/context/ingest`,
        {
          mountId: "mnt_github_docs",
          sourceKind: "repo_doc",
          documents: [
            {
              sourceId: "doc_runbook_offline",
              title: "Failover Runbook",
              pathOrUrl: "docs/failover.md",
              content: "Promote warm standby replica within 30 seconds on primary heartbeat loss."
            }
          ]
        }
      )
      expect(ingestOffline.status).toBe(201)
      expect(ingestOffline.json.embeddingProvider).toBe("deterministic_local")

      // 5. Verify fail-closed secret scanner rejects raw API keys in ConnectorMount ingestion
      const secretAttempt = await h.jsonReq(
        "acct_rag",
        "POST",
        `/api/projects/${projectId}/context/ingest`,
        {
          mountId: "mnt_leaky",
          documents: [
            {
              sourceId: "leaky_env",
              title: "Prod Env",
              pathOrUrl: ".env",
              content: "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456"
            }
          ]
        }
      )
      expect(secretAttempt.status).toBe(400)
    } finally {
      await embedServer.close()
      await h.dispose()
    }
  })
})
