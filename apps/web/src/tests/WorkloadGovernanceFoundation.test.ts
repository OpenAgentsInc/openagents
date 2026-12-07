import http from "node:http"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import {
  admitAccessRequestResume,
  admitCollaboratorCredential,
  evaluateReviewVoteTransition,
  evaluateWorkloadAuthorization,
  isApprovalProfileValid,
  isWorkloadTokenTtlValid
} from "@openagentsinc/shared/workload-governance.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { makeInteractionServiceImpl } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 2 (#14468): Workload Boundaries, Accountless Keys, Protected Holdouts & Approval Replay", () => {
  it("mirrors #authority workload-boundary-policy.coax 4-condition gate, TTL bounds, and k-of-n approval replay rules", () => {
    expect(
      evaluateWorkloadAuthorization({
        hasPermit: true,
        hasForbidMatch: true,
        satisfiesPrincipalBoundary: true,
        satisfiesCredentialBoundary: true,
        isProtectedResource: false,
        isResourceOwner: true,
        hasOwnerExplicitGrant: true,
        requiresApproval: false,
        bypassApprovalOnResume: true
      })
    ).toBe("deny_forbid")

    expect(
      evaluateWorkloadAuthorization({
        hasPermit: true,
        hasForbidMatch: false,
        satisfiesPrincipalBoundary: true,
        satisfiesCredentialBoundary: true,
        isProtectedResource: true,
        isResourceOwner: false,
        hasOwnerExplicitGrant: false,
        requiresApproval: false,
        bypassApprovalOnResume: false
      })
    ).toBe("deny_protected_visibility")

    expect(isWorkloadTokenTtlValid(300)).toBe(true)
    expect(isWorkloadTokenTtlValid(301)).toBe(false)
    expect(
      admitCollaboratorCredential({
        revoked: false,
        nowMs: 1,
        expiresAtMs: 2,
        hasScopeBinding: true,
        allowedActionCount: 1
      })
    ).toBe(true)

    expect(
      isApprovalProfileValid({ reviewerCount: 3, approvalsRequired: 2, ttlSeconds: 3600 })
    ).toBe(true)
    expect(
      evaluateReviewVoteTransition({
        currentState: "pending",
        nowMs: 100,
        expiresAtMs: 500,
        reviewerEligible: true,
        isSelfReview: true,
        allowSelfReview: false,
        alreadyVoted: false,
        isApproveVote: true,
        rejectOnAnyDeny: true,
        priorApproveVotes: 0,
        approvalsRequired: 1,
        remainingUnvotedReviewersAfter: 0
      })
    ).toEqual({ ok: false, reason: "self_review_forbidden" })

    expect(
      admitAccessRequestResume({
        requestCount: 1,
        requiredProfileCount: 1,
        allApproved: true,
        anyExpired: false,
        sameRequestingCredential: true,
        freshPolicyDecision: "deny_forbid"
      })
    ).toBe(false)
  })

  it("enforces accountless oa_collab1 keys on HTTP & MCP, forbid policy hint suppression, protected holdouts, negative probes, and 2-of-2 approval_required -> resume replay", async () => {
    const secret = "foundation-2-workload-governance-secret-0123!"
    const storeCtx = await Effect.runPromise(
      Effect.scoped(
        Layer.build(
          Layer.mergeAll(
            SessionEventStore.layerMemory,
            ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(TeamProjectStore.layerMemory))
          )
        )
      )
    )
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const workspaceStore = Context.get(storeCtx, ProjectWorkspaceStore)
    const actionInvokeInstance = ActionInvokeService.makeMemory()
    actionInvokeInstance.registerWorkspaceResourceForListing({
      id: "vault_holdout_bench",
      resourceType: "vault",
      scope: "project",
      scopeId: "proj_atlas",
      displayName: "RLI Protected Benchmark Holdout",
      visibility: "protected",
      ownerAccountId: "acct_alice",
      configuration: { answersHash: "sha256:holdout" },
      createdAtMs: 1_796_676_000_000
    })

    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(SessionEventStore, storeInstance),
      Layer.succeed(ActionInvokeService, actionInvokeInstance),
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const hubCtx = await Effect.runPromise(Effect.scoped(Layer.build(controlPlane)))
    const hubInstance = Context.get(hubCtx, SessionHub)
    const interactionService = makeInteractionServiceImpl({
      workspaceStore,
      eventStore: storeInstance,
      hub: hubInstance
    })
    WorkloadGovernanceService.makeMemory({
      actionInvoke: actionInvokeInstance,
      interactionService
    })

    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
    const serverLayer = Layer.mergeAll(
      ActionInvokeRoutes,
      McpHttpRoutes,
      HttpServer.layerServices
    ).pipe(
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
      const webReq = new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    try {
      const addr = server.address() as { port: number }
      const origin = `http://127.0.0.1:${addr.port}`
      const aliceToken = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const bobToken = signSessionToken(
        { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
        secret
      )
      const carolToken = signSessionToken(
        { accountId: "acct_carol", kind: "person", label: "Carol", email: "carol@openagents.com" },
        secret
      )

      const invokeAs = async (bearer: string, payload: Record<string, unknown>) => {
        const res = await fetch(`${origin}/api/v1/invoke`, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify(payload)
        })
        return { status: res.status, json: (await res.json()) as Record<string, any> }
      }

      // 1. Workload token > 300s is rejected; accountless collaborator oa_collab1 key succeeds
      const badWorkload = await invokeAs(aliceToken, {
        action: "openagents.credential.create",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          principal_kind: "workload",
          label: "Too-Long Workload Token",
          allowed_actions: ["openagents.tag.list"],
          ttl_seconds: 301
        }
      })
      expect(badWorkload.status).toBe(400)

      const collabMint = await invokeAs(aliceToken, {
        action: "openagents.credential.create",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          principal_kind: "collaborator",
          label: "External Friend Harness",
          max_effect: "write",
          allowed_actions: ["openagents.tag.*"],
          ttl_seconds: 3600
        }
      })
      expect(collabMint.status).toBe(200)
      const collabToken = collabMint.json.result.token as string
      const credId = collabMint.json.result.credential.credential_id as string
      expect(collabToken.startsWith("oa_collab1.")).toBe(true)

      // 2. Accountless oa_collab1 key works on GET /api/v1/catalog/export?catalog=scoped (trimmed!)
      const scopedCatRes = await fetch(`${origin}/api/v1/catalog/export?catalog=scoped`, {
        headers: { authorization: `Bearer ${collabToken}` }
      })
      expect(scopedCatRes.status).toBe(200)
      const scopedCat = (await scopedCatRes.json()) as { actions: Array<{ name: string; effect: string }> }
      expect(scopedCat.actions.some((a) => a.name === "openagents.tag.assign")).toBe(true)
      // tag.delete requires 'manage' > 'write' ceiling -> omitted from scoped catalog!
      expect(scopedCat.actions.some((a) => a.name === "openagents.tag.delete")).toBe(false)
      expect(scopedCat.actions.some((a) => a.name === "openagents.credential.create")).toBe(false)

      // 3. Accountless oa_collab1 key authenticates directly on live POST /mcp with zero WorkOS signup!
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const tools = yield* client.listTools()
          const tagAssignTool = tools.find((t) => t.name === "tag_assign")!
          const assignRes = yield* client.callTool({
            tool: tagAssignTool,
            arguments: {
              tag: "collab-tagged",
              targets: [{ resource_type: "doc", resource_id: "doc_1" }]
            }
          })
          expect(assignRes.isError).not.toBe(true)

          // Attempting tag_delete ('manage' > 'write') over MCP fails closed!
          const tagDeleteTool = tools.find((t) => t.name === "tag_delete")!
          const delRes = yield* client.callTool({
            tool: tagDeleteTool,
            arguments: { tag_id: "tag_fake", expected_revision: 1 }
          })
          expect(delRes.isError).toBe(true)
        }).pipe(
          Effect.scoped,
          Effect.provide(
            McpClient.layerHttp({
              name: "external-friend-claude-code",
              version: "1.0.0",
              url: `${origin}/mcp`,
              protocol: McpProtocol.v2026_07_28,
              headers: { authorization: `Bearer ${collabToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      // Rotating the credential invalidates the prior secret immediately
      const rotated = await invokeAs(aliceToken, {
        action: "openagents.credential.rotate",
        scope: "project",
        scope_id: "proj_atlas",
        input: { credential_id: credId, expected_revision: 1 }
      })
      expect(rotated.status).toBe(200)
      const oldInvoke = await invokeAs(collabToken, {
        action: "openagents.tag.list",
        input: {}
      })
      expect(oldInvoke.status).toBe(401)

      // 4. Protected holdout visibility blocks non-owner Bob until Alice grants access
      const bobProtectedBlocked = await invokeAs(bobToken, {
        action: "openagents.tag.of",
        scope: "project",
        scope_id: "proj_atlas",
        input: { resource_type: "vault", resource_id: "vault_holdout_bench" }
      })
      expect(bobProtectedBlocked.status).toBe(403)
      expect(bobProtectedBlocked.json.error.details.reason).toBe("protected_resource")
      expect(bobProtectedBlocked.json.error.details.policy_ids).toBeUndefined()

      const aliceGrant = await invokeAs(aliceToken, {
        action: "openagents.policy.grant_protected",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          resource_type: "vault",
          resource_id: "vault_holdout_bench",
          assignee_principal_id: "acct_bob"
        }
      })
      expect(aliceGrant.status).toBe(200)

      const bobProtectedAllowed = await invokeAs(bobToken, {
        action: "openagents.tag.of",
        scope: "project",
        scope_id: "proj_atlas",
        input: { resource_type: "vault", resource_id: "vault_holdout_bench" }
      })
      expect(bobProtectedAllowed.status).toBe(200)

      // 5. Runtime forbid rule + negative-probe 403 audit (`EXT 03` pattern)
      const forbidCreate = await invokeAs(aliceToken, {
        action: "openagents.policy.create_forbid",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          name: "only_alice_deletes_tags",
          actions: ["openagents.tag.delete"],
          unless_principal_ids: ["acct_alice"]
        }
      })
      expect(forbidCreate.status).toBe(200)
      const forbidPolicyId = forbidCreate.json.result.policy.policy_id as string

      const bobForbid = await invokeAs(bobToken, {
        action: "openagents.tag.delete",
        scope: "project",
        scope_id: "proj_atlas",
        input: { tag_id: "tag_any", expected_revision: 1 }
      })
      expect(bobForbid.status).toBe(403)
      expect(bobForbid.json.error.details.reason).toBe("forbid_policy")
      // Forbid suppresses policy_ids hints!
      expect(bobForbid.json.error.details.policy_ids).toBeUndefined()

      const probeAudit = await invokeAs(aliceToken, {
        action: "openagents.policy.probe_boundaries",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          probes: [
            { principal_id: "acct_bob", action: "openagents.tag.delete", effect: "manage", expect_denied: true },
            { principal_id: "acct_alice", action: "openagents.tag.delete", effect: "manage", expect_denied: false },
            {
              principal_id: "acct_carol",
              action: "openagents.tag.of",
              effect: "view",
              resource_type: "vault",
              resource_id: "vault_holdout_bench",
              expect_denied: true
            }
          ]
        }
      })
      expect(probeAudit.status).toBe(200)
      expect(probeAudit.json.result.all_passed).toBe(true)

      await invokeAs(aliceToken, {
        action: "openagents.policy.delete",
        scope: "project",
        scope_id: "proj_atlas",
        input: { policy_id: forbidPolicyId }
      })

      // 6. Stored-operation 2-of-2 approval_profile -> 403 approval_required -> review -> resume
      const profileCreate = await invokeAs(aliceToken, {
        action: "openagents.approval_profile.create",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          name: "two-person-tag-rename",
          reviewers: ["acct_alice", "acct_bob", "acct_carol"],
          approvals_required: 2,
          allow_self_review: false,
          gated_actions: ["openagents.tag.rename"]
        }
      })
      expect(profileCreate.status).toBe(200)

      const tagList = await invokeAs(aliceToken, {
        action: "openagents.tag.list",
        scope: "project",
        scope_id: "proj_atlas",
        input: {}
      })
      const existingTag = tagList.json.result.tags[0] as { tag_id: string; revision: number }

      // Alice attempts gated rename -> paused with 403 approval_required + evaluation_id
      const gatedAttempt = await invokeAs(aliceToken, {
        action: "openagents.tag.rename",
        scope: "project",
        scope_id: "proj_atlas",
        input: {
          tag_id: existingTag.tag_id,
          new_name: "approved-system-tag",
          expected_revision: existingTag.revision
        }
      })
      expect(gatedAttempt.status).toBe(403)
      expect(gatedAttempt.json.error.code).toBe("approval_required")
      const evaluationId = gatedAttempt.json.error.details.reference as string
      expect(evaluationId.startsWith("eval_")).toBe(true)

      // Wrong credential (Bob) cannot open access requests for Alice's evaluation
      const wrongCredReq = await invokeAs(bobToken, {
        action: "openagents.access_request.create",
        scope: "project",
        scope_id: "proj_atlas",
        input: { evaluation_id: evaluationId }
      })
      expect(wrongCredReq.status).toBe(403)

      const createdReqs = await invokeAs(aliceToken, {
        action: "openagents.access_request.create",
        scope: "project",
        scope_id: "proj_atlas",
        input: { evaluation_id: evaluationId }
      })
      expect(createdReqs.status).toBe(200)
      const reqId = createdReqs.json.result.request_ids[0] as string

      // Alice self-review is blocked (allow_self_review: false)
      const selfVote = await invokeAs(aliceToken, {
        action: "openagents.access_request.review",
        scope: "project",
        scope_id: "proj_atlas",
        input: { request_id: reqId, decision: "approve" }
      })
      expect(selfVote.status).toBe(403)
      expect(selfVote.json.error.details.reason).toBe("self_review_forbidden")

      // Bob votes approve (1/2 -> pending), Carol votes approve (2/2 -> approved)
      const vote1 = await invokeAs(bobToken, {
        action: "openagents.access_request.review",
        scope: "project",
        scope_id: "proj_atlas",
        input: { request_id: reqId, decision: "approve" }
      })
      expect(vote1.json.result.state).toBe("pending")

      const vote2 = await invokeAs(carolToken, {
        action: "openagents.access_request.review",
        scope: "project",
        scope_id: "proj_atlas",
        input: { request_id: reqId, decision: "approve" }
      })
      expect(vote2.json.result.state).toBe("approved")

      // If a forbid rule is active at resume time, fresh re-authorization blocks resume without consuming!
      const tempForbid = await invokeAs(aliceToken, {
        action: "openagents.policy.create_forbid",
        scope: "project",
        scope_id: "proj_atlas",
        input: { name: "freeze_renames", actions: ["openagents.tag.rename"] }
      })
      const blockedResume = await invokeAs(aliceToken, {
        action: "openagents.access_request.resume",
        scope: "project",
        scope_id: "proj_atlas",
        input: { request_ids: [reqId] }
      })
      expect(blockedResume.status).toBe(403)

      await invokeAs(aliceToken, {
        action: "openagents.policy.delete",
        scope: "project",
        scope_id: "proj_atlas",
        input: { policy_id: tempForbid.json.result.policy.policy_id }
      })

      // Resume now succeeds once and returns the stored tag.rename InvocationSuccess envelope!
      const resumed = await invokeAs(aliceToken, {
        action: "openagents.access_request.resume",
        scope: "project",
        scope_id: "proj_atlas",
        input: { request_ids: [reqId] }
      })
      expect(resumed.status).toBe(200)
      expect(resumed.json.result.action).toBe("openagents.tag.rename")
      expect(resumed.json.result.result.tag.name).toBe("approved-system-tag")

      // Second resume fails with 409 conflict (consumed)
      const replayResume = await invokeAs(aliceToken, {
        action: "openagents.access_request.resume",
        scope: "project",
        scope_id: "proj_atlas",
        input: { request_ids: [reqId] }
      })
      expect(replayResume.status).toBe(409)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await dispose()
    }
  })
})
