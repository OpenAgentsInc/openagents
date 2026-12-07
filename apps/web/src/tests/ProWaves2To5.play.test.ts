// Firm reason: 1 (End-to-end Waves 2–5 HTTP, MCP 2026-07-28, /v1 Platform Parity, and @effect/ui HtmlPlay verification suite).
// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { ProjectWorkGraphHost } from "../client/components/ProjectWorkGraphHost.ts"
import {
  ProjectWorkGraphQuery,
  UpsertProjectWorkItemCommand,
  WorkGraphMutationAck
} from "../client/queries/ProPrimitivesQueries.ts"
import {
  PRO_PRIMITIVES_MCP_TOOL_NAMES,
  PRO_PRIMITIVES_MCP_WRITE_TOOLS
} from "../mcp/ProPrimitivesControlPlane.ts"
import { requiredScopesForMcpCall } from "../mcp/OAuthServer.ts"
import { OPENAGENTS_NAMESPACES } from "../mcp/ProgressiveGateway.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { PlatformV1CoreService } from "../server/PlatformV1CoreService.ts"
import { PlatformV1ManagedService } from "../server/PlatformV1ManagedService.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProGovernanceService } from "../server/ProGovernanceService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProWorkAndSurfaceService } from "../server/ProWorkAndSurfaceService.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { PlatformV1CoreRoutes } from "../server/routes/platformV1CoreRoutes.ts"
import { PlatformV1ManagedRoutes } from "../server/routes/platformV1ManagedRoutes.ts"
import { ProContextRoutes } from "../server/routes/proContextRoutes.ts"
import { ProGovernanceRoutes } from "../server/routes/proGovernanceRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { ProWorkAndSurfaceRoutes } from "../server/routes/proWorkAndSurfaceRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const makeProWavesHarness = (defaultAccountId = "acct_lead") => {
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(defaultAccountId),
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
    replyTokenSecret: "waves2-5-test-secret-0123456789!",
    publicOrigin: "http://localhost"
  }).pipe(Layer.provideMerge(coreHub))

  const proContextLayer = ProContextService.layerMemory().pipe(Layer.provideMerge(coreHub))
  const proGovernanceLayer = ProGovernanceService.layerMemory().pipe(
    Layer.provideMerge(interactionLayer)
  )
  const proWorkSurfaceLayer = ProWorkAndSurfaceService.layerMemory().pipe(
    Layer.provideMerge(interactionLayer)
  )
  const platformCoreLayer = PlatformV1CoreService.layerMemory().pipe(Layer.provideMerge(coreHub))
  const platformManagedLayer = PlatformV1ManagedService.layerMemory().pipe(
    Layer.provideMerge(interactionLayer)
  )

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    proContextLayer,
    proGovernanceLayer,
    proWorkSurfaceLayer,
    platformCoreLayer,
    platformManagedLayer,
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const combinedRoutes = Layer.mergeAll(
    ApiRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    ProContextRoutes,
    ProGovernanceRoutes,
    ProWorkAndSurfaceRoutes,
    PlatformV1CoreRoutes,
    PlatformV1ManagedRoutes,
    SessionControlRoutes
  )

  const webApp = HttpRouter.toWebHandler(combinedRoutes.pipe(Layer.provide(serverLayer)))
  return {
    fetchReq: (req: Request) => webApp.handler(req),
    dispose: () => webApp.dispose()
  }
}

const jsonReq = async <T = any>(
  fetchReq: (req: Request) => Promise<Response>,
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ readonly status: number; readonly json: T }> => {
  const res = await fetchReq(
    new Request(`http://localhost${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
  )
  const rawText = await res.text()
  let json: T
  try {
    json = JSON.parse(rawText) as T
  } catch {
    throw new Error(`${method} ${urlPath} (${res.status}) returned non-JSON: ${rawText.slice(0, 240)}`)
  }
  return { status: res.status, json }
}

describe("OpenAgents Pro Waves 2–5: Context RAG, Governance, Work Graph, Live Surfaces & /v1 Parity", () => {
  it("executes Wave 2 (/remember + /v1/memory_stores + hybrid RAG) and Wave 3 (Capabilities, Vaults, PII redaction & ACP consult)", async () => {
    const { fetchReq, dispose } = makeProWavesHarness("acct_lead")
    try {
      const createdProj = await jsonReq(fetchReq, "POST", "/api/projects", {
        name: "Pro Primitives Verification",
        description: "End-to-end Waves 2-5 check"
      })
      expect(createdProj.status).toBe(200)
      const projectId = createdProj.json.project.id as string

      // Wave 2: /remember slash command on Project Coordinator
      const remTurn = await jsonReq(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        {
          text: "/remember --key standing/db-policy Always run dry-run snapshots before schema backfills"
        }
      )
      expect(remTurn.status).toBe(200)
      expect(remTurn.json.summary).toContain("standing/db-policy")

      const userMem = await jsonReq(fetchReq, "GET", "/api/scopes/user/me/memory")
      expect(userMem.status).toBe(200)
      expect(userMem.json.facts.some((f: any) => f.key === "standing/db-policy")).toBe(true)
      expect(userMem.json.chainVerified).toBe(true)

      // /v1/memory_stores CRUD + optimistic SHA-256 concurrency + version redaction
      const storeCreated = await jsonReq(fetchReq, "POST", "/v1/memory_stores", {
        name: "Team Architecture Notes",
        project_id: projectId
      })
      expect(storeCreated.status).toBe(201)
      const storeId = storeCreated.json.id as string
      expect(storeId.startsWith("memstore_")).toBe(true)

      const entry1 = await jsonReq(fetchReq, "POST", `/v1/memory_stores/${storeId}/memories`, {
        path: "runbooks/schema-backfill.md",
        content: "Use lazy backfill batches of 500 rows with 50ms pause.",
        create_only: true
      })
      expect(entry1.status).toBe(201)
      const memId = entry1.json.id as string
      const sha1 = entry1.json.content_sha256 as string
      const ver1Id = entry1.json.latest_version_id as string

      // create_only conflict -> 409
      const dupCreate = await jsonReq(fetchReq, "POST", `/v1/memory_stores/${storeId}/memories`, {
        path: "runbooks/schema-backfill.md",
        content: "Overwrite attempt",
        create_only: true
      })
      expect(dupCreate.status).toBe(409)

      // Stale SHA-256 -> 409
      const badPatch = await jsonReq(
        fetchReq,
        "PATCH",
        `/v1/memory_stores/${storeId}/memories/${memId}`,
        {
          content: "Updated batch size 250",
          expected_content_sha256: "0".repeat(64)
        }
      )
      expect(badPatch.status).toBe(409)

      const okPatch = await jsonReq(
        fetchReq,
        "PATCH",
        `/v1/memory_stores/${storeId}/memories/${memId}`,
        {
          content: "Use lazy backfill batches of 250 rows with dry-run snapshots.",
          expected_content_sha256: sha1
        }
      )
      expect(okPatch.status).toBe(200)

      const redactedVer = await jsonReq(
        fetchReq,
        "POST",
        `/v1/memory_stores/${storeId}/memory_versions/${ver1Id}/redact`,
        {}
      )
      expect(redactedVer.status).toBe(200)
      expect(redactedVer.json.redacted).toBe(true)
      expect(redactedVer.json.content).toBeNull()

      // Hybrid context selection across user memory + /v1/memory_stores
      const ctxRes = await jsonReq(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/context/select`,
        {
          query: "schema backfill dry-run snapshots batches"
        }
      )
      expect(ctxRes.status).toBe(200)
      expect(ctxRes.json.selected.length).toBeGreaterThanOrEqual(2)

      // Wave 3: /v1/vaults write-only encrypted credentials + DisclosurePolicy + Capability write-approval gate + ACP consult
      const vaultRes = await jsonReq(fetchReq, "POST", "/v1/vaults", {
        name: "Ops DB Vault",
        project_id: projectId
      })
      expect(vaultRes.status).toBe(201)
      const vaultId = vaultRes.json.id as string

      const credRes = await jsonReq(fetchReq, "POST", `/v1/vaults/${vaultId}/credentials`, {
        display_name: "Read Replica Token",
        auth_type: "static_bearer",
        secret_value: "super_sensitive_bearer_value_never_returned",
        secret_name: "OPS_REPLICA_TOKEN"
      })
      expect(credRes.status).toBe(201)
      expect(JSON.stringify(credRes.json)).not.toContain("super_sensitive_bearer_value")

      await jsonReq(fetchReq, "PUT", `/api/scopes/project/${projectId}/disclosure-policy`, {
        redactedFields: ["ssn", "private_note"],
        requireSignoffForExternal: true
      })

      const capRes = await jsonReq(
        fetchReq,
        "POST",
        `/api/scopes/project/${projectId}/capabilities`,
        {
          name: "customer_tier_lookup_and_update",
          summary: "Lookup and update customer onboarding tier",
          vaultId,
          declaredEffects: {
            reads: true,
            writes: true,
            network: false,
            process: false,
            delegates: false,
            maxRows: 2
          },
          writeApprovalPolicy: "always",
          implementationSource: JSON.stringify({
            rows: [
              { id: "c_1", tier: "standard", ssn: "000-11-2222", private_note: "internal" },
              { id: "c_2", tier: "priority", ssn: "000-33-4444", private_note: "vip" },
              { id: "c_3", tier: "standard", ssn: "000-55-6666", private_note: "extra" }
            ]
          })
        }
      )
      expect(capRes.status).toBe(201)
      const capId = capRes.json.capability.capabilityId as string

      await jsonReq(fetchReq, "POST", `/api/scopes/project/${projectId}/grants`, {
        principalKind: "project",
        principalId: projectId,
        capabilityId: capId,
        effects: {
          reads: true,
          writes: true,
          network: false,
          process: false,
          delegates: false,
          maxRows: 2
        }
      })

      // Read call strips PII fields & enforces maxRows=2 immediately
      const readCall = await jsonReq(
        fetchReq,
        "POST",
        `/api/scopes/project/${projectId}/capabilities/${capId}/invoke`,
        { args: {}, isMutation: false }
      )
      expect(readCall.status).toBe(200)
      expect(readCall.json.status).toBe("executed")
      expect(readCall.json.rowCount).toBe(2)
      expect(readCall.json.output.rows[0].ssn).toBe("[REDACTED]")
      expect(readCall.json.output.rows[0].private_note).toBe("[REDACTED]")

      // Write call suspends on action_approval Interaction!
      const writePending = await jsonReq(
        fetchReq,
        "POST",
        `/api/scopes/project/${projectId}/capabilities/${capId}/invoke`,
        { args: { id: "c_1", tier: "priority" }, isMutation: true }
      )
      expect(writePending.status).toBe(202)
      expect(writePending.json.status).toBe("pending_approval")
      const approvalIxnId = writePending.json.approvalInteractionId as string

      // Approve the Interaction, then re-invoke!
      await jsonReq(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/interactions/${approvalIxnId}/resolve`,
        { choiceId: "opt_approve" }
      )

      const writeApproved = await jsonReq(
        fetchReq,
        "POST",
        `/api/scopes/project/${projectId}/capabilities/${capId}/invoke`,
        {
          args: { id: "c_1" },
          isMutation: true,
          approvedInteractionId: approvalIxnId
        }
      )
      expect(writeApproved.status).toBe(200)
      expect(writeApproved.json.status).toBe("executed")

      // Cross-teammate ACP consultation suspends for disclosure_signoff, then answers once approved
      const acpPending = await jsonReq(fetchReq, "POST", `/api/projects/${projectId}/acp`, {
        targetAccountId: "acct_peer",
        question: "What is our schema backfill policy?"
      })
      expect(acpPending.status).toBe(202)
      expect(acpPending.json.status).toBe("pending_signoff")
      const signoffId = acpPending.json.signoffInteractionId as string

      await jsonReq(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/interactions/${signoffId}/resolve`,
        { choiceId: "opt_approve" }
      )

      const acpAnswered = await jsonReq(fetchReq, "POST", `/api/projects/${projectId}/acp`, {
        targetAccountId: "acct_peer",
        question: "schema backfill",
        approvedInteractionId: signoffId
      })
      expect(acpAnswered.status).toBe(200)
      expect(acpAnswered.json.status).toBe("answered")
    } finally {
      await dispose()
    }
  })

  it("executes Wave 4 (Work Graph, capacity dial, /surface MCP Apps, artv_ revisions & bridge) and Wave 5 (/v1 Platform & Managed Agents parity)", async () => {
    const { fetchReq, dispose } = makeProWavesHarness("acct_lead")
    try {
      const createdProj = await jsonReq(fetchReq, "POST", "/api/projects", {
        name: "Launch Scope & Managed Agents",
        description: "Waves 4-5 E2E"
      })
      const projectId = createdProj.json.project.id as string

      // Wave 4: Work Graph + capacity settings + optimistic revision conflict
      await jsonReq(fetchReq, "PUT", `/api/projects/${projectId}/work/capacity`, {
        availableEngineerDays: 40,
        riskBufferPct: 25
      })
      const w1 = await jsonReq(fetchReq, "POST", `/api/projects/${projectId}/work`, {
        title: "Reservation booking API",
        disposition: "keep_full",
        timeboxEstimateDays: 18
      })
      expect(w1.status).toBe(201)
      expect(w1.json.graph.capacity.effectiveCapacityDays).toBe(30)
      expect(w1.json.graph.capacity.remainingDays).toBe(12)
      const workItemId = w1.json.item.workItemId as string

      const staleWork = await jsonReq(fetchReq, "POST", `/api/projects/${projectId}/work`, {
        workItemId,
        expectedRevision: 99,
        title: "Stale update"
      })
      expect(staleWork.status).toBe(409)

      // /surface slash command publishes r1 MCP App -> bridge action emits r2 and patches work item!
      const surfTurn = await jsonReq(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        {
          text: "/surface Rollout Gate :: Human Inbox Day 1 | Staged Drafts | Autonomous"
        }
      )
      expect(surfTurn.status).toBe(200)
      const surfIdMatch = String(surfTurn.json.summary).match(/`(surf_[A-Za-z0-9_]+)`/)
      expect(surfIdMatch).not.toBeNull()
      const surfItemId = surfIdMatch![1]!

      const bridgeRes = await jsonReq(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/library/${surfItemId}/bridge`,
        {
          action: "patch_work_items",
          expectedRevision: 1,
          summaryNote: "Reduced reservation scope to fit launch window",
          workPatches: [
            {
              workItemId,
              disposition: "keep_reduced",
              timeboxEstimateDays: 12
            }
          ]
        }
      )
      expect(bridgeRes.status).toBe(200)
      expect(bridgeRes.json.revision.revision).toBe(2)

      const revs = await jsonReq(
        fetchReq,
        "GET",
        `/api/projects/${projectId}/library/${surfItemId}/revisions`
      )
      expect(revs.status).toBe(200)
      expect(revs.json.revisions.length).toBe(2)

      // Wave 5: /v1 Platform & Managed Agents Parity
      const badVer = await jsonReq(
        fetchReq,
        "GET",
        "/v1/models",
        undefined,
        { "anthropic-version": "1999-01-01" }
      )
      expect(badVer.status).toBe(400)

      const models = await jsonReq(
        fetchReq,
        "GET",
        "/v1/models",
        undefined,
        { "anthropic-version": "2026-10-21", "x-api-key": "oa_dev_test" }
      )
      expect(models.status).toBe(200)
      expect(models.json.data.length).toBeGreaterThan(0)

      const tokCount = await jsonReq(fetchReq, "POST", "/v1/messages/count_tokens", {
        model: "gemini-4-neon",
        messages: [{ role: "user", content: "Count these input tokens" }]
      })
      expect(tokCount.status).toBe(200)
      expect(tokCount.json.input_tokens).toBeGreaterThan(0)

      const msgRes = await jsonReq(fetchReq, "POST", "/v1/messages", {
        model: "gemini-4-neon",
        messages: [{ role: "user", content: "Hello /v1/messages" }]
      })
      expect(msgRes.status).toBe(200)
      expect(msgRes.json.type).toBe("message")

      const streamMsgRes = await fetchReq(
        new Request("http://localhost/v1/messages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: true,
            messages: [{ role: "user", content: "Stream SSE" }]
          })
        })
      )
      expect(streamMsgRes.status).toBe(200)
      expect(await streamMsgRes.text()).toContain("event: message_stop")

      const batchCreated = await jsonReq(fetchReq, "POST", "/v1/messages/batches", {
        requests: [
          {
            custom_id: "req_1",
            params: {
              model: "gemini-4-neon",
              messages: [{ role: "user", content: "Batch item 1" }]
            }
          }
        ]
      })
      expect(batchCreated.status).toBe(201)
      const batchResultsRes = await fetchReq(
        new Request(`http://localhost/v1/messages/batches/${batchCreated.json.id}/results`)
      )
      expect(await batchResultsRes.text()).toContain("\"custom_id\":\"req_1\"")

      const uploadedFile = await jsonReq(fetchReq, "POST", "/v1/files", {
        filename: "launch-checklist.md",
        mime_type: "text/markdown",
        content: "# Launch Checklist\n- Verify webhooks"
      })
      expect(uploadedFile.status).toBe(201)
      const fileContentRes = await fetchReq(
        new Request(`http://localhost/v1/files/${uploadedFile.json.id}/content`)
      )
      expect(await fileContentRes.text()).toContain("# Launch Checklist")

      const skillRes = await jsonReq(fetchReq, "POST", "/v1/skills", {
        name: "ask-digest",
        skill_md: "# Ask Digest Skill\nSynthesizes [ASK] cards."
      })
      expect(skillRes.status).toBe(201)

      const profileRes = await jsonReq(fetchReq, "POST", "/v1/user_profiles", {
        display_name: "Builder Profile",
        preferences: { concise: true }
      })
      expect(profileRes.status).toBe(201)

      const whkCreated = await jsonReq(fetchReq, "POST", "/v1/webhook_endpoints", {
        url: "https://hooks.example.org/openagents",
        event_types: ["session.completed", "interaction.resolved"]
      })
      expect(whkCreated.status).toBe(201)
      expect(String(whkCreated.json.signing_secret)).toMatch(/^whsec_/)
      const whkFetched = await jsonReq(
        fetchReq,
        "GET",
        `/v1/webhook_endpoints/${whkCreated.json.id}`
      )
      expect(whkFetched.json.signing_secret).toBeUndefined()

      // Managed Agents + Sessions + Environments + Deployments -> Run
      const agentRes = await jsonReq(fetchReq, "POST", "/v1/agents", {
        name: "Coordinator Agent",
        model: "gemini-4-neon",
        project_id: projectId
      })
      expect(agentRes.status).toBe(201)
      const agentId = agentRes.json.id as string

      const envRes = await jsonReq(fetchReq, "POST", "/v1/environments", {
        name: "Self-Hosted Mac Studio",
        kind: "self_hosted"
      })
      expect(envRes.status).toBe(201)
      const envId = envRes.json.id as string

      const deplRes = await jsonReq(fetchReq, "POST", "/v1/deployments", {
        name: "Morning Triage",
        agent_id: agentId,
        environment_id: envId,
        project_id: projectId,
        budget_usd_micros: 5_000_000
      })
      expect(deplRes.status).toBe(201)
      const deplId = deplRes.json.id as string

      const runRes = await jsonReq(fetchReq, "POST", `/v1/deployments/${deplId}/run`, {})
      expect(runRes.status).toBe(201)
      const spawnedSessionId = runRes.json.session_id as string
      expect(spawnedSessionId.startsWith("sesn_")).toBe(true)

      // Managed Session event requiring tool approval bridges directly to Project Interactions!
      const evAppend = await jsonReq(
        fetchReq,
        "POST",
        `/v1/sessions/${spawnedSessionId}/events`,
        {
          events: [
            {
              type: "agent.tool_approval_required",
              data: { prompt: "Approve schema migration execution?" }
            }
          ]
        }
      )
      expect(evAppend.status).toBe(201)
      expect(String(evAppend.json.data[0].interaction_id)).toMatch(/^ixn_/)

      const limitsRes = await jsonReq(fetchReq, "GET", "/v1/workspaces/ws_default/limits")
      expect(limitsRes.status).toBe(200)
      expect(limitsRes.json.currency).toBe("USD")
      expect(String(limitsRes.json.available_credits_usd)).toMatch(/^\$/)
    } finally {
      await dispose()
    }
  })

  it.effect("verifies MCP 2026-07-28 write-scope policy and renders ProjectWorkGraphPanel via HtmlPlay", () =>
    Effect.gen(function*() {
      for (const ns of [
        "openagents.context",
        "openagents.work",
        "openagents.surfaces",
        "openagents.governance"
      ] as const) {
        expect(OPENAGENTS_NAMESPACES).toContain(ns)
      }
      expect(PRO_PRIMITIVES_MCP_TOOL_NAMES).toHaveLength(6)
      for (const writeTool of PRO_PRIMITIVES_MCP_WRITE_TOOLS) {
        expect(requiredScopesForMcpCall("tools/call", writeTool)).toEqual(["mcp:write"])
      }
      expect(requiredScopesForMcpCall("tools/call", "pro_context_select")).toEqual(["mcp:read"])

      const upsertCalls: Array<Record<string, unknown>> = []
      const hostLayer = Layer.mergeAll(
        TestHost.layer(),
        ProjectWorkGraphQuery.toLayer(() =>
          Effect.succeed({
            projectId: "prj_1",
            items: [
              {
                workItemId: "work_alpha",
                projectId: "prj_1",
                revision: 2,
                kind: "work" as const,
                title: "Onboarding SMS workflow",
                body: "",
                state: "in_progress" as const,
                disposition: "keep_full" as const,
                relations: [],
                resources: [],
                labels: [],
                timeboxEstimateDays: 10,
                createdByAccountId: "acct_lead",
                createdMs: 1_000,
                updatedMs: 1_000
              }
            ],
            capacity: {
              targetLaunchMs: null,
              availableEngineerDays: 30,
              riskBufferPct: 20,
              effectiveCapacityDays: 24,
              committedDays: 10,
              deferredDays: 0,
              cutDays: 0,
              unscopedDays: 0,
              remainingDays: 14,
              overCapacity: false,
              countsByDisposition: {
                keep_full: 1,
                keep_reduced: 0,
                defer: 0,
                cut: 0,
                accepted: 0,
                rejected: 0,
                untriaged: 0
              }
            }
          })
        ),
        UpsertProjectWorkItemCommand.toLayer((args) => {
          upsertCalls.push({ ...args })
          return Effect.succeed(WorkGraphMutationAck.Ok({ message: "Updated." }))
        })
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(ProjectWorkGraphHost, {
          projectId: "prj_1",
          refresh: 0
        })
        yield* play.expect(Locator.testId("project-work-graph-panel")).toExist()
        yield* play.expect(Locator.testId("project-work-capacity-badge")).toExist()
        yield* play.click(Locator.testId("work-disp-btn-work_alpha-defer"))
        expect(upsertCalls).toEqual([
          {
            projectId: "prj_1",
            workItemId: "work_alpha",
            expectedRevision: 2,
            title: "Onboarding SMS workflow",
            disposition: "defer"
          }
        ])
      }).pipe(Effect.provide(hostLayer))
    })
  )
})
