// Firm reason: 1 (End-to-end Wave 1 integration, MCP 2026-07-28, and @effect/ui HtmlPlay test suite for Project-scoped Interactions, [ASK] digests, HMAC reply correlation, and closed-loop session resume).
// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import type {
  CreateInteractionResponse,
  InboundInteractionWebhookResponse,
  InteractionRecord,
  ProjectInteractionsListResponse,
  ResolveInteractionResponse
} from "@openagentsinc/shared/interactions.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { makeControlPlaneRegistrations } from "../mcp/ControlPlaneServer.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import {
  INTERACTIONS_MCP_TOOL_NAMES,
  INTERACTIONS_MCP_WRITE_TOOLS
} from "../mcp/InteractionsControlPlane.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { ALL_MCP_SCOPES, requiredScopesForMcpCall } from "../mcp/OAuthServer.ts"
import { OPENAGENTS_NAMESPACES } from "../mcp/ProgressiveGateway.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import {
  InteractionService,
  type RecordedAskEmail,
  type RecordedAskSlack
} from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_REPLY_SECRET = "wave1-interaction-hmac-secret-0123456789!"

const makeWave1HttpHarness = (defaultAccountId = "acct_builder") => {
  const sentEmails: Array<RecordedAskEmail> = []
  const sentSlacks: Array<RecordedAskSlack> = []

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
    replyTokenSecret: TEST_REPLY_SECRET,
    publicOrigin: "http://localhost",
    onEmailDispatched: (email) => sentEmails.push(email),
    onSlackDispatched: (msg) => sentSlacks.push(msg)
  }).pipe(Layer.provideMerge(coreHub))

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const combinedRoutes = Layer.mergeAll(
    ApiRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    SessionControlRoutes
  )

  const webApp = HttpRouter.toWebHandler(combinedRoutes.pipe(Layer.provide(serverLayer)))
  return {
    fetchReq: (req: Request) => webApp.handler(req),
    dispose: () => webApp.dispose(),
    sentEmails,
    sentSlacks
  }
}

const jsonReq = async <T = unknown>(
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
  const json = (await res.json()) as T
  return { status: res.status, json }
}

describe("Wave 1 Closed-Loop Interactions, [ASK] Digests, HMAC Webhooks & Attention UI", () => {
  it("dispatches /email and /slack [ASK] digests, stages confirm replies, auto-resumes sessions, and enforces taint/ACL", async () => {
    const { fetchReq, dispose, sentEmails, sentSlacks } = makeWave1HttpHarness("acct_builder")

    try {
      // 1. Create a project and spawn a worker thread
      const createdProj = await jsonReq<{ project: { id: string } }>(
        fetchReq,
        "POST",
        "/api/projects",
        {
          name: "Platform Core",
          description: "Multi-service backend"
        }
      )
      expect(createdProj.status).toBe(200)
      const projectId = createdProj.json.project.id

      const spawned = await jsonReq<{ thread: { conversationId: string } }>(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/threads`,
        {
          title: "Token store migration",
          prompt: "Prepare migration plan",
          autoStart: false
        }
      )
      expect(spawned.status).toBe(201)
      const threadId = spawned.json.thread.conversationId

      // 2. Submit `/email` slash command in the worker thread turn intake (`resumeMode` defaults to "confirm")
      const slashTurnRes = await jsonReq<SessionSnapshot>(
        fetchReq,
        "POST",
        `/api/sessions/${threadId}/turn`,
        {
          task: "/email reviewer@example.org Should we use dual-write or lazy backfill?",
          model: "google/gemini-4-neon",
          projectId
        }
      )
      expect(slashTurnRes.status).toBe(202)
      expect(sentEmails).toHaveLength(1)
      const emailDigest = sentEmails[0]!
      expect(emailDigest.to).toBe("reviewer@example.org")
      expect(emailDigest.subject).toContain("[ASK] Platform Core:")
      expect(emailDigest.html).toContain('<meta name="color-scheme" content="dark">')
      expect(emailDigest.replyToken.startsWith("oair1.")).toBe(true)

      // 3. Verify Project Interactions list & Attention Inbox projection
      const listed = await jsonReq<ProjectInteractionsListResponse>(
        fetchReq,
        "GET",
        `/api/projects/${projectId}/interactions`
      )
      expect(listed.status).toBe(200)
      expect(listed.json.openCount).toBe(1)
      expect(listed.json.replyReadyCount).toBe(0)
      const emailIxn = listed.json.interactions[0]!
      expect(emailIxn.state).toBe("open")
      expect(emailIxn.resumeMode).toBe("confirm")
      expect(emailIxn.choices.map((c) => c.label)).toEqual(["dual-write", "lazy backfill"])

      const attention = await jsonReq<{ openCount: number; interactions: Array<InteractionRecord> }>(
        fetchReq,
        "GET",
        "/api/projections/attention"
      )
      expect(attention.status).toBe(200)
      expect(attention.json.openCount).toBe(1)

      // 4. Reject tampered HMAC reply token fail-closed (401)
      const badReply = await jsonReq<{ error: string }>(
        fetchReq,
        "POST",
        "/api/webhooks/interactions/reply",
        {
          replyToken: `${emailDigest.replyToken}tampered`,
          text: "2"
        }
      )
      expect(badReply.status).toBe(401)

      // 5. Deliver quoted email reply on `confirm` mode -> stages "Reply Ready" without premature turn start
      const validReply = await jsonReq<InboundInteractionWebhookResponse>(
        fetchReq,
        "POST",
        "/api/webhooks/interactions/reply",
        {
          replyToken: emailDigest.replyToken,
          sender: "reviewer@example.org",
          text: [
            "2 - keep batch size under 250 rows",
            "",
            "On Mon, Dec 6, 2026 at 4:00 PM OpenAgents <no-reply@openagents.com> wrote:",
            "> [ASK] Platform Core: Should we use dual-write or lazy backfill?"
          ].join("\n")
        }
      )
      expect(validReply.status).toBe(200)
      expect(validReply.json.status).toBe("queued_for_confirmation")
      expect(validReply.json.resumedSession).toBe(false)
      expect(validReply.json.interaction.state).toBe("viewed")
      expect(validReply.json.interaction.hasPendingExternalReply).toBe(true)
      expect(validReply.json.interaction.pendingExternalReply?.choiceLabel).toBe("lazy backfill")
      expect(validReply.json.interaction.pendingExternalReply?.freeformText).toBe(
        "keep batch size under 250 rows"
      )

      // 6. Click "Feed into Session" (resolve with `injectIntoSession: true`) -> wakes thread & injects constraint!
      const resolved = await jsonReq<ResolveInteractionResponse>(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/interactions/${emailIxn.interactionId}/resolve`,
        { injectIntoSession: true }
      )
      expect(resolved.status).toBe(200)
      expect(resolved.json.resumedSession).toBe(true)
      expect(resolved.json.resumedConversationId).toBe(threadId)
      expect(resolved.json.interaction.state).toBe("resolved")
      expect(resolved.json.appliedConstraintRule).toContain("lazy backfill")

      const snapAfterFeed = await jsonReq<SessionSnapshot>(
        fetchReq,
        "GET",
        `/api/sessions/${threadId}/snapshot`
      )
      expect(snapAfterFeed.status).toBe(200)
      const userMsgs = snapAfterFeed.json.messages
        .filter((m) => m.role === "user")
        .map((m) => m.text)
      expect(
        userMsgs.some(
          (t) =>
            t.includes(`[Resolved Ask ${emailIxn.interactionId}`) &&
            t.includes("Selected Option: lazy backfill") &&
            t.includes("keep batch size under 250 rows")
        )
      ).toBe(true)

      // 7. Submit `/slack #eng --auto` via Project Coordinator + 1-click GET webhook -> auto-resumes immediately!
      const coordSlash = await jsonReq<{ action: string; coordinatorConversationId: string }>(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        {
          text: "/slack #eng --auto Confirm canary traffic split: 5% or 20%?"
        }
      )
      expect(coordSlash.status).toBe(200)
      expect(coordSlash.json.action).toBe("replied_coordinator")
      expect(sentSlacks).toHaveLength(1)
      const slackMsg = sentSlacks[0]!
      const listedAfterSlack = await jsonReq<ProjectInteractionsListResponse>(
        fetchReq,
        "GET",
        `/api/projects/${projectId}/interactions?state=open`
      )
      const slackIxn = listedAfterSlack.json.interactions[0]!
      const firstChoiceId = slackIxn.choices[0]!.id

      const oneClickRes = await fetchReq(
        new Request(
          `http://localhost/api/webhooks/interactions/one-click?token=${encodeURIComponent(
            slackMsg.replyToken
          )}&choice=${encodeURIComponent(firstChoiceId)}`
        )
      )
      expect(oneClickRes.status).toBe(200)
      const oneClickHtml = await oneClickRes.text()
      expect(oneClickHtml).toContain("We sent your answer to the agent.")
      expect(oneClickHtml).toContain("overscroll-behavior:none")
      expect(oneClickHtml).not.toContain("text-transform")
      expect(oneClickHtml).not.toContain("Ref:")

      // 8. Verify `#authority` sessionTainted holds external send in `state: "draft"`
      const taintedRes = await jsonReq<CreateInteractionResponse>(
        fetchReq,
        "POST",
        `/api/projects/${projectId}/interactions`,
        {
          channel: "email",
          recipientRef: "sec@example.org",
          prompt: "Approve outbound webhook?",
          sessionTainted: true,
          taintSources: ["webfetch"]
        }
      )
      expect(taintedRes.status).toBe(201)
      expect(taintedRes.json.delivery.mode).toBe("held_tainted")
      expect(taintedRes.json.interaction.state).toBe("draft")
      expect(sentEmails).toHaveLength(1)
    } finally {
      await dispose()
    }
  })

  it.effect("exposes MCP 2026-07-28 interaction tools and enforces mcp:write scope", () =>
    Effect.gen(function*() {
      expect(OPENAGENTS_NAMESPACES).toContain("openagents.interactions")
      for (const name of INTERACTIONS_MCP_TOOL_NAMES) {
        const scopes = requiredScopesForMcpCall("tools/call", name)
        if (INTERACTIONS_MCP_WRITE_TOOLS.has(name)) {
          expect(scopes).toEqual(["mcp:write"])
        } else {
          expect(scopes).toEqual(["mcp:read"])
        }
      }

      const baseStores = Layer.mergeAll(
        Auth.layerDev("acct_mcp_user"),
        GoalVerifier.layerFromEnv,
        SessionEventStore.layerMemory,
        DesktopHostHub.layerMemory,
        MemoryLedgerStore.layerMemory,
        GitHubConnectionStore.layerFromEnv,
        WorkerBackend.layerUnattached(),
        ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
        McpGateway.layer.pipe(
          Layer.provideMerge(McpOAuthClient.layer),
          Layer.provideMerge(
            Layer.mergeAll(
              McpCredentialVault.layerMemory("mcp-ixn-vault-secret-0123456789!"),
              McpCacheStore.layerMemory(),
              FetchHttpClient.layer
            )
          )
        )
      )
      const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
      const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
      const fullLayer = Layer.mergeAll(
        ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub)),
        InteractionService.layerMemory({ replyTokenSecret: TEST_REPLY_SECRET }).pipe(
          Layer.provideMerge(withHub)
        )
      )

      const registrations = makeControlPlaneRegistrations({
        fallbackAccount: {
          accountId: "acct_mcp_user",
          kind: "person",
          label: "Builder",
          email: "builder@example.org",
          sessionId: "sess_mcp_ixn",
          scopes: ALL_MCP_SCOPES,
          origin: "https://openagents.com"
        },
        fallbackOrigin: "https://openagents.com"
      }).pipe(Layer.provide(fullLayer))

      const client = yield* McpTest.makeClient(registrations, {
        protocols: [McpProtocol.v2026_07_28],
        name: "openagents-mcp",
        version: "2.0.0"
      })
      const projOut = yield* client.callTool({
        name: "create_project",
        arguments: { name: "MCP Interactions Project" }
      })
      const projectId =
        (projOut.structuredContent as { project?: { id: string } } | undefined)?.project?.id ?? ""
      expect(projectId.length).toBeGreaterThan(0)

      const createdOut = yield* client.callTool({
        name: "create_project_interaction",
        arguments: {
          project_id: projectId,
          channel: "email",
          recipient_ref: "approver@example.org",
          prompt: "Should we prefer strict schema validation or permissive fallback?"
        }
      })
      const created = createdOut.structuredContent as CreateInteractionResponse | undefined
      const ixnId = created?.interaction.interactionId ?? ""
      expect(ixnId.startsWith("ixn_")).toBe(true)
      const firstChoiceId = created?.interaction.choices[0]?.id ?? "opt_1"

      const inboxOut = yield* client.callTool({
        name: "list_attention_inbox",
        arguments: {}
      })
      expect((inboxOut.structuredContent as { openCount?: number } | undefined)?.openCount).toBe(1)

      const resolvedOut = yield* client.callTool({
        name: "resolve_project_interaction",
        arguments: {
          project_id: projectId,
          interaction_id: ixnId,
          choice_id: firstChoiceId,
          inject_into_session: true
        }
      })
      const resolved = resolvedOut.structuredContent as ResolveInteractionResponse | undefined
      expect(resolved?.interaction.state).toBe("resolved")
    })
  )
})
