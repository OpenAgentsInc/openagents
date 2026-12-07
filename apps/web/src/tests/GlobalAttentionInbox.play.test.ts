// Firm reason: 1 (End-to-end HTTP + @effect/ui HtmlPlay verification of cross-project Global Attention Inbox, session picker, and persistent routing rules, #14384).
// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { GlobalAttentionInboxHost } from "../client/components/GlobalAttentionInboxHost.ts"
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
import { ApiRoutes } from "../server/apiRoutes.ts"
import { AttentionRoutingService } from "../server/AttentionRoutingService.ts"
import { Auth } from "../server/Auth.ts"
import { isProtectedChatPagePath } from "../server/chatAuthGuard.ts"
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

const makeHarness = (defaultAccountId = "acct_inbox_lead") => {
  const recordedEmails: Array<RecordedAskEmail> = []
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
    replyTokenSecret: "attention-inbox-test-secret-0123456789!",
    publicOrigin: "http://localhost",
    onEmailDispatched: (email) => {
      recordedEmails.push(email)
    }
  }).pipe(Layer.provideMerge(coreHub))

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    AttentionRoutingService.layer.pipe(Layer.provideMerge(interactionLayer)),
    ProContextService.layerMemory().pipe(Layer.provideMerge(coreHub)),
    ProGovernanceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    ProWorkAndSurfaceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    PlatformV1CoreService.layerMemory().pipe(Layer.provideMerge(coreHub)),
    PlatformV1ManagedService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const routes = Layer.mergeAll(
    ApiRoutes,
    TeamsRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    ProContextRoutes,
    ProGovernanceRoutes,
    ProWorkAndSurfaceRoutes,
    PlatformV1CoreRoutes,
    PlatformV1ManagedRoutes,
    SessionControlRoutes
  )

  const webApp = HttpRouter.toWebHandler(routes.pipe(Layer.provide(serverLayer)))
  const jsonReq = async <T = any>(method: string, urlPath: string, body?: unknown) => {
    const res = await webApp.handler(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers: {
          authorization: "Bearer dev-token",
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
    )
    const json = (await res.json()) as T
    return { status: res.status, json }
  }

  return {
    recordedEmails,
    jsonReq,
    dispose: () => webApp.dispose()
  }
}

describe("Global Attention Inbox, Session Picker & Persistent Routing Rules (#14384)", () => {
  it("protects /attention, routes asks to target sessions, saves persistent rules, and auto-routes future matching asks", async () => {
    expect(isProtectedChatPagePath("/attention")).toBe(true)

    const h = makeHarness("acct_inbox_lead")
    try {
      const p1 = await h.jsonReq<{ project: { id: string } }>("POST", "/api/projects", {
        name: "Triage Intake",
        slug: "triage-intake",
        githubRepo: "org/intake",
        description: "Intake",
        instructions: ""
      })
      const p2 = await h.jsonReq<{ project: { id: string } }>("POST", "/api/projects", {
        name: "Platform Core",
        slug: "platform-core",
        githubRepo: "org/platform-core",
        description: "Core",
        instructions: ""
      })
      expect(p1.status).toBe(200)
      expect(p2.status).toBe(200)

      // 1. Create an incoming ask on Project 1 from `ops@example.com`
      const created1 = await h.jsonReq<{ interaction: { interactionId: string; projectId: string } }>(
        "POST",
        `/api/projects/${p1.json.project.id}/interactions`,
        {
          title: "Database read view request",
          prompt: "Can membership ops query active tier counts?",
          channel: "email",
          recipientRef: "ops@example.com",
          resumeMode: "confirm"
        }
      )
      expect(created1.status).toBe(201)

      // 2. Route ask to Project 2 + target conversation `conv_ops_triage` AND save persistent rule
      const routed = await h.jsonReq<{
        routedProjectId: string
        routedConversationId: string
        createdRule?: { ruleId: string; senderPattern: string; hitCount: number }
      }>(
        "POST",
        `/api/projections/attention/${created1.json.interaction.interactionId}/route`,
        {
          sourceProjectId: p1.json.project.id,
          targetProjectId: p2.json.project.id,
          targetConversationId: "conv_ops_triage",
          saveAsRule: true
        }
      )
      expect(routed.status).toBe(200)
      expect(routed.json.routedProjectId).toBe(p2.json.project.id)
      expect(routed.json.routedConversationId).toBe("conv_ops_triage")
      expect(routed.json.createdRule?.senderPattern).toBe("ops@example.com")

      // 3. Create a SECOND ask matching `ops@example.com` — verify persistent rule auto-routes it immediately!
      const created2 = await h.jsonReq<{
        interaction: { interactionId: string; projectId: string; targetId: string }
      }>("POST", `/api/projects/${p1.json.project.id}/interactions`, {
        title: "Follow-up tier export",
        prompt: "Also include renewal month in sanitized view?",
        channel: "email",
        recipientRef: "ops@example.com"
      })
      expect(created2.status).toBe(201)
      expect(created2.json.interaction.projectId).toBe(p2.json.project.id)
      expect(created2.json.interaction.targetId).toBe("conv_ops_triage")

      // 4. Verify rule hitCount incremented to 1, then delete rule
      const rulesList = await h.jsonReq<{
        rules: Array<{ ruleId: string; hitCount: number }>
      }>("GET", "/api/projections/attention/rules")
      expect(rulesList.status).toBe(200)
      expect(rulesList.json.rules).toHaveLength(1)
      expect(rulesList.json.rules[0]?.hitCount).toBe(1)

      const delRes = await h.jsonReq<{ deleted: boolean }>(
        "DELETE",
        `/api/projections/attention/rules/${rulesList.json.rules[0]!.ruleId}`
      )
      expect(delRes.status).toBe(200)
      expect(delRes.json.deleted).toBe(true)
    } finally {
      await h.dispose()
    }
  })

  it.effect(
    "renders GlobalAttentionInboxHost, feeds pending external replies into sessions, and routes asks via the Session Picker",
    () =>
      Effect.gen(function*() {
        const calls: Array<{ kind: string; payload: unknown }> = []

      const mockLayer = Layer.mergeAll(
          TestHost.layer(),
          AttentionInboxQuery.toLayer(() =>
            Effect.succeed({
              openCount: 2,
              replyReadyCount: 1,
              interactions: [
                {
                  interactionId: "ixn_reply_ready_1",
                  projectId: "proj_alpha",
                  accountId: "acct_me",
                  recipientRef: "exec@example.com",
                  targetKind: "conversation" as const,
                  targetId: "conv_alpha_1",
                  kind: "question" as const,
                  state: "viewed" as const,
                  title: "Reservation cutline",
                  prompt: "Ship webhook booking now or full sync?",
                  choices: [
                    { id: "webhook_mvp", label: "Webhook MVP", recommended: true },
                    { id: "full_sync", label: "Full Sync" }
                  ],
                  allowFreeform: true,
                  resumeMode: "confirm" as const,
                  externalBindings: [],
                  hasPendingExternalReply: true,
                  pendingExternalReply: {
                    channel: "email" as const,
                    respondentLabel: "exec@example.com",
                    choiceId: "webhook_mvp",
                    choiceLabel: "Webhook MVP",
                    rawText: "1",
                    receivedAtMs: 10_000
                  },
                  createdMs: 5_000,
                  updatedMs: 10_000
                },
                {
                  interactionId: "ixn_incoming_2",
                  projectId: "proj_alpha",
                  accountId: "acct_teammate",
                  recipientAccountId: "acct_me",
                  recipientRef: "me@example.com",
                  targetKind: "conversation" as const,
                  targetId: "conv_teammate_2",
                  kind: "approval" as const,
                  state: "open" as const,
                  title: "Grant sanitized DB capability",
                  prompt: "Approve read-only member count capability?",
                  choices: [{ id: "approve", label: "Approve", recommended: true }],
                  allowFreeform: true,
                  resumeMode: "auto" as const,
                  externalBindings: [],
                  hasPendingExternalReply: false,
                  createdMs: 6_000,
                  updatedMs: 9_000
                }
              ]
            })
          ),
          AttentionRoutingRulesQuery.toLayer(() =>
            Effect.succeed({
              rules: [
                {
                  ruleId: "arule_existing_1",
                  accountId: "acct_me",
                  senderPattern: "ops@example.com",
                  targetProjectId: "proj_beta",
                  targetConversationId: "conv_beta_ops",
                  autoInject: true,
                  enabled: true,
                  hitCount: 3,
                  createdMs: 1_000,
                  updatedMs: 2_000
                }
              ]
            })
          ),
          ResolveProjectInteractionCommand.toLayer((args) =>
            Effect.sync(() => {
              calls.push({ kind: "resolve", payload: args })
              return InteractionMutationAck.Ok({ message: "Fed answer into session." })
            })
          ),
          RouteAttentionInteractionCommand.toLayer((args) =>
            Effect.sync(() => {
              calls.push({ kind: "route", payload: args })
              return { _tag: "Ok" as const, message: "Routed ask to session." }
            })
          ),
          CreateAttentionRoutingRuleCommand.toLayer((args) =>
            Effect.sync(() => {
              calls.push({ kind: "create_rule", payload: args })
              return { _tag: "Ok" as const, message: "Saved routing rule." }
            })
          ),
          DeleteAttentionRoutingRuleCommand.toLayer((args) =>
            Effect.sync(() => {
              calls.push({ kind: "delete_rule", payload: args })
              return { _tag: "Ok" as const, message: "Removed routing rule." }
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(GlobalAttentionInboxHost, {
            refresh: 0,
            projects: [
              { id: "proj_alpha", name: "Alpha Launch" },
              { id: "proj_beta", name: "Beta Ops" }
            ],
            sessions: [
              { id: "conv_alpha_1", title: "Reservation Spec Thread", projectId: "proj_alpha" },
              { id: "conv_beta_ops", title: "Ops Triage Thread", projectId: "proj_beta" }
            ],
            currentAccountId: "acct_me",
            currentUserEmail: "me@example.com"
          })

          yield* play.expect(Locator.testId("global-attention-count-badge")).toExist()
          yield* play.click(Locator.testId("attention-feed-session-ixn_reply_ready_1"))
          expect(calls[0]).toMatchObject({
            kind: "resolve",
            payload: {
              interactionId: "ixn_reply_ready_1",
              projectId: "proj_alpha",
              injectIntoSession: true
            }
          })

          // Open Session Picker on incoming ask, toggle "Always route", and submit
          yield* play.click(Locator.testId("attention-route-toggle-ixn_incoming_2"))
          yield* play.click(Locator.testId("attention-picker-save-rule-ixn_incoming_2"))
          yield* play.click(Locator.testId("attention-picker-submit-ixn_incoming_2"))
          expect(calls[1]).toMatchObject({
            kind: "route",
            payload: {
              interactionId: "ixn_incoming_2",
              targetProjectId: "proj_alpha",
              saveAsRule: true
            }
          })

          // Switch to Routing Rules tab and verify existing rule card renders
          yield* play.click(Locator.testId("attention-tab-rules"))
          yield* play.expect(Locator.testId("attention-rule-card-arule_existing_1")).toExist()
        }).pipe(Effect.provide(mockLayer))
      })
  )
})
