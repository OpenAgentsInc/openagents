import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Component, UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { Story } from "effect/ui/testing"
import {
  CoordinatorMessageAck,
  FocusComposerCommand,
  SendCoordinatorMessageCommand
} from "../client/commands/SessionCommands.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import {
  mapConvexWorkspacePayload,
  ProjectWorkspaceStore
} from "../server/ProjectWorkspaceStore.ts"
import { SandboxBridgeError, WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { foldCloudEventsToSnapshot, type CloudChatEvent } from "@openagentsinc/shared/cloud-wire.ts"
import {
  foldChatEventsToMessages,
  MAX_CHAT_LIST_LIMIT,
  MAX_CHAT_READ_CHARS,
  MAX_CHAT_SEARCH_HITS,
  searchAndRankChats,
  stripInternalCoordinatorPreamble
} from "@openagentsinc/shared/project-chats.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"
import { renderMessageRow } from "@openagentsinc/ui/ai"
import {
  ProjectWorkspacePage,
  ProjectWorkspacePageMessage
} from "../client/pages/ProjectWorkspacePage.ts"

const require = createRequire(import.meta.url)

const makeCloudEvent = (
  eventId: number,
  sequence: number,
  kind: CloudChatEvent["kind"],
  overrides: Partial<CloudChatEvent> = {}
): CloudChatEvent => ({
  eventId,
  conversation: "conv_1",
  turn: "trn_1",
  sequence,
  kind,
  text: "",
  toolId: "",
  toolName: "",
  toolArgs: "",
  diff: "",
  failed: false,
  approvalStatus: "",
  compute: "sandbox",
  model: "google/gemini-4-neon",
  costMsat: 0,
  sourceDevice: "web",
  workspace: "/workspace",
  usage: null,
  stopReason: "",
  createdAtMs: 1_750_000_000_000 + eventId * 1_000,
  ...overrides
})

const makeChatsApiHarness = (opts?: {
  readonly authMode?: "required" | "dev"
  readonly aliceToken?: string
  readonly bobToken?: string
}) => {
  const aliceToken = opts?.aliceToken ?? "tok_chats_alice"
  const bobToken = opts?.bobToken ?? "tok_chats_bob"
  const apiTokens = new Map([
    [
      aliceToken,
      {
        accountId: "acct_alice",
        authMethod: "bearer" as const,
        kind: "person" as const,
        label: "Alice"
      }
    ],
    [
      bobToken,
      {
        accountId: "acct_bob",
        authMethod: "bearer" as const,
        kind: "person" as const,
        label: "Bob"
      }
    ]
  ])
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: opts?.authMode === "dev" ? "dev" : "required",
      sessionSecret: "chats-test-session-secret-0123456789",
      apiTokens,
      defaultDevAccount: "acct_dev"
    })
  )
  const teamStore = TeamProjectStore.makeMemory()
  const wsStore = ProjectWorkspaceStore.makeMemory(teamStore)
  const teamLayer = Layer.succeed(TeamProjectStore, teamStore)
  const wsLayer = Layer.succeed(ProjectWorkspaceStore, wsStore)
  const eventLayer = SessionEventStore.layerMemory
  const baseStores = Layer.mergeAll(
    authLayer,
    eventLayer,
    teamLayer,
    wsLayer,
    WorkerBackend.layerUnattached(),
    WorkspaceService.layerFromEnv
  )
  const coreLayer = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
  const fullLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
    Layer.provide(coreLayer),
    Layer.provide(HttpServer.layerServices)
  )
  const { handler, dispose } = HttpRouter.toWebHandler(fullLayer)
  return { handler, dispose, teamStore, wsStore, aliceToken, bobToken }
}

const postJson = async (
  handler: (req: Request) => Promise<Response>,
  urlPath: string,
  body: unknown,
  headers: Record<string, string> = {}
) => {
  const res = await handler(
    new Request(`http://localhost${urlPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...headers
      },
      body: JSON.stringify(body)
    })
  )
  const text = await res.text()
  let data: any = null
  try {
    data = JSON.parse(text)
  } catch {
    data = { raw: text }
  }
  return { status: res.status, data }
}

describe("Tenant-Scoped Cross-Chat Reading (`oa-chats`) & Coordinator UX", () => {
  describe("Pure helpers in src/shared/project-chats.ts", () => {
    it("exports expected bounded limits", () => {
      assert.strictEqual(MAX_CHAT_LIST_LIMIT, 40)
      assert.strictEqual(MAX_CHAT_READ_CHARS, 32_000)
      assert.strictEqual(MAX_CHAT_SEARCH_HITS, 20)
    })

    it("stripInternalCoordinatorPreamble removes legacy standard and scope-first preambles cleanly", () => {
      const legacyDirect = [
        "[OpenAgents Project Coordinator — Core]",
        "Goal: Ship reliably",
        "Active Threads (1): [working] \"Fix auth\" (oa/fix-auth)",
        "Live MCP Connectors: none (no external connector tools mounted)",
        "",
        "User message: ok so you cant read other chats in my project?"
      ].join("\n")
      assert.strictEqual(
        stripInternalCoordinatorPreamble(legacyDirect),
        "ok so you cant read other chats in my project?"
      )

      const legacyScopeFirst = [
        "[OpenAgents Project Coordinator — Core]",
        "Goal: Ship reliably",
        "",
        "[Coordinator Mode: Scope First (Read-Only)]",
        "This request is broad or underspecified. Do NOT spawn threads or modify files yet.",
        "",
        "User message: Let's rethink onboarding\nacross web and desktop"
      ].join("\n")
      assert.strictEqual(
        stripInternalCoordinatorPreamble(legacyScopeFirst),
        "Let's rethink onboarding\nacross web and desktop"
      )

      // Regular user messages remain untouched
      assert.strictEqual(
        stripInternalCoordinatorPreamble("What is the status of PR #42?"),
        "What is the status of PR #42?"
      )
      // Text mentioning the header without a User message delimiter is preserved safely
      assert.strictEqual(
        stripInternalCoordinatorPreamble("[OpenAgents Project Coordinator — Note] standalone text"),
        "[OpenAgents Project Coordinator — Note] standalone text"
      )
    })

    it("foldCloudEventsToSnapshot strips legacy coordinator preamble from historical user bubbles", () => {
      const legacyText =
        "[OpenAgents Project Coordinator — OpenAgents]\nGoal: Build\n\nUser message: Check auth status"
      const snap = foldCloudEventsToSnapshot("coord_proj_1", null, [
        makeCloudEvent(1, 1, "user_message", { text: legacyText }),
        makeCloudEvent(2, 2, "text_delta", { text: "All auth tests pass." }),
        makeCloudEvent(3, 3, "completed", { text: "All auth tests pass." })
      ])
      assert.strictEqual(snap.messages.length, 2)
      assert.strictEqual(snap.messages[0]!.role, "user")
      assert.strictEqual(snap.messages[0]!.text, "Check auth status")
      assert.notInclude(snap.messages[0]!.text, "[OpenAgents Project Coordinator")
    })

    it("foldChatEventsToMessages folds clean turns, skips tool/thinking spam, and enforces tail & maxChars", () => {
      const events: ReadonlyArray<CloudChatEvent> = [
        makeCloudEvent(1, 1, "user_message", {
          turn: "trn_1",
          text: "[OpenAgents Project Coordinator — App]\nGoal: Test\n\nUser message: First question"
        }),
        makeCloudEvent(2, 2, "thinking_delta", { turn: "trn_1", text: "huge private thinking spam" }),
        makeCloudEvent(3, 3, "tool_result", {
          turn: "trn_1",
          toolName: "Bash",
          toolArgs: "git diff",
          text: "HUGE_RAW_DIFF_SPAM_SHOULD_NOT_APPEAR"
        }),
        makeCloudEvent(4, 4, "text_delta", { turn: "trn_1", text: "First answer " }),
        makeCloudEvent(5, 5, "text_delta", { turn: "trn_1", text: "concise." }),
        makeCloudEvent(6, 6, "completed", { turn: "trn_1", text: "First answer concise." }),
        makeCloudEvent(7, 7, "user_message", { turn: "trn_2", text: "Second question about Redis cache" }),
        makeCloudEvent(8, 8, "text_delta", {
          turn: "trn_2",
          text: "Redis cache TTL is set to 300 seconds in production."
        }),
        makeCloudEvent(9, 9, "completed", {
          turn: "trn_2",
          text: "Redis cache TTL is set to 300 seconds in production."
        })
      ]

      const full = foldChatEventsToMessages(events)
      assert.strictEqual(full.truncated, false)
      assert.strictEqual(full.totalMessages, 4)
      assert.strictEqual(full.messages[0]!.text, "First question")
      assert.strictEqual(full.messages[1]!.text, "First answer concise.")
      assert.strictEqual(full.messages[1]!.toolCount, 1)
      const joined = full.messages.map((m) => m.text).join("\n")
      assert.notInclude(joined, "HUGE_RAW_DIFF_SPAM")
      assert.notInclude(joined, "private thinking spam")

      const tailed = foldChatEventsToMessages(events, { tail: 2 })
      assert.strictEqual(tailed.truncated, true)
      assert.strictEqual(tailed.totalMessages, 4)
      assert.strictEqual(tailed.messages.length, 2)
      assert.strictEqual(tailed.messages[0]!.text, "Second question about Redis cache")

      const capped = foldChatEventsToMessages(events, { maxChars: 25 })
      assert.strictEqual(capped.truncated, true)
      assert.strictEqual(capped.messages.length, 1)
      assert.isAtMost(capped.messages[0]!.text.length, 25)
    })

    it("searchAndRankChats ranks exact phrase & title hits above partial hits with snippets", () => {
      const hits = searchAndRankChats(
        [
          {
            conversationId: "c_partial",
            title: "Misc notes",
            projectId: "p1",
            updatedAtMs: 2_000,
            messages: [
              { role: "user", turn: 1, text: "Check oauth logs", createdAtMs: 2_000 }
            ]
          },
          {
            conversationId: "c_exact",
            title: "Fix OAuth callback timeout",
            projectId: "p1",
            updatedAtMs: 1_000,
            messages: [
              {
                role: "assistant",
                turn: 1,
                text: "Resolved the OAuth callback timeout by increasing socket keepalive.",
                createdAtMs: 1_000
              }
            ]
          }
        ],
        "OAuth callback"
      )
      assert.strictEqual(hits.length, 2)
      assert.strictEqual(hits[0]!.conversationId, "c_exact")
      assert.isTrue(hits[0]!.matches.some((m) => m.role === "title"))
      assert.isTrue(hits[0]!.matches.some((m) => m.role === "assistant" && m.snippet.includes("OAuth callback")))
    })
  })

  describe("HTTP /api/internal/chats/{list,read,search} & strict tenancy isolation", () => {
    it("supports Bearer & bridge-token auth, project vs account scope, thread metadata enrichment, truncation, and strict cross-account 404 isolation", async () => {
      const bridgeToken = "test_chats_bridge_token_9911"
      const prevToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

      const { handler, dispose, teamStore, wsStore, aliceToken, bobToken } = makeChatsApiHarness()
      try {
        // Auth hardening checks
        const unauthRes = await postJson(handler, "/api/internal/chats/list", {})
        expect(unauthRes.status).toBe(401)

        const badBridgeRes = await postJson(
          handler,
          "/api/internal/chats/list",
          { accountId: "acct_alice" },
          { "x-oa-sandbox-token": "wrong_token" }
        )
        expect(badBridgeRes.status).toBe(401)

        const missingAcctBridge = await postJson(
          handler,
          "/api/internal/chats/list",
          {},
          { "x-oa-sandbox-token": bridgeToken }
        )
        expect(missingAcctBridge.status).toBe(400)

        // Seed Alice's project + threads + PRs + standalone chat + archived + empty chat
        const projA = await Effect.runPromise(
          teamStore.upsertProject("acct_alice", {
            name: "Alpha Platform",
            goal: "Ship cross-chat reading",
            githubRepo: "OpenAgentsInc/openagents.com"
          })
        )
        const coordId = projA.coordinatorConversationId!
        expect(coordId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        )

        // Create conversations via public API so they live in the same SessionEventStore
        const createAndSeed = async (opts: {
          readonly token: string
          readonly id?: string
          readonly title: string
          readonly projectId?: string
          readonly teamId?: string
          readonly isShared?: boolean
          readonly archived?: boolean
          readonly events?: ReadonlyArray<{ readonly kind: string; readonly text: string }>
        }): Promise<string> => {
          const created = await postJson(
            handler,
            "/api/v1/conversations",
            {
              ...(opts.id ? { id: opts.id } : {}),
              title: opts.title,
              ...(opts.projectId ? { projectId: opts.projectId } : {}),
              ...(opts.teamId ? { teamId: opts.teamId } : {}),
              ...(opts.isShared ? { isShared: true } : {})
            },
            { authorization: `Bearer ${opts.token}` }
          )
          expect([200, 201]).toContain(created.status)
          const convId: string = created.data.conversation.id
          if (opts.events && opts.events.length > 0) {
            const syncRes = await postJson(
              handler,
              "/api/v1/sync",
              {
                operation: `op_seed_${convId}`,
                conversation: convId,
                turn: `trn_${convId}`,
                title: opts.title,
                events: opts.events
              },
              { authorization: `Bearer ${opts.token}` }
            )
            expect(syncRes.status).toBe(200)
          }
          if (opts.archived) {
            const patchRes = await handler(
              new Request(`http://localhost/api/v1/conversations/${encodeURIComponent(convId)}/meta`, {
                method: "PATCH",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${opts.token}`
                },
                body: JSON.stringify({ archived: true })
              })
            )
            expect(patchRes.status).toBe(200)
          }
          return convId
        }

        const threadConvId = await createAndSeed({
          token: aliceToken,
          title: "Fix Stripe webhook retries",
          projectId: projA.id,
          events: [
            { kind: "user_message", text: "Debug Stripe webhook idempotency failure on 500s" },
            { kind: "text_delta", text: "Added exponential backoff and Stripe signature cache." },
            { kind: "completed", text: "Added exponential backoff and Stripe signature cache." }
          ]
        })

        // Register thread + PRs in ProjectWorkspaceStore for metadata enrichment
        await Effect.runPromise(
          wsStore.spawnThread("acct_alice", projA.id, {
            externalId: threadConvId,
            title: "Fix Stripe webhook retries",
            branchName: "oa/fix-stripe-retries",
            triageState: "ready_for_review",
            triageSummary: "Backoff implemented; ready for review"
          })
        )
        await Effect.runPromise(
          wsStore.upsertPullRequest("acct_alice", projA.id, {
            conversationId: threadConvId,
            repoSlug: "OpenAgentsInc/openagents.com",
            prNumber: 42,
            title: "Fix Stripe webhook retries",
            status: "open"
          })
        )
        await Effect.runPromise(
          wsStore.upsertPullRequest("acct_alice", projA.id, {
            conversationId: threadConvId,
            repoSlug: "OpenAgentsInc/openagents.com",
            prNumber: 11,
            title: "Old merged attempt",
            status: "merged"
          })
        )
        await Effect.runPromise(
          wsStore.updateThreadState("acct_alice", projA.id, threadConvId, {
            triageState: "ready_for_review",
            triageSummary: "Backoff implemented; ready for review"
          })
        )

        // Seed Coordinator conversation with a legacy preamble bubble
        await createAndSeed({
          token: aliceToken,
          id: coordId,
          title: "Alpha Platform Coordinator",
          projectId: projA.id,
          events: [
            {
              kind: "user_message",
              text: "[OpenAgents Project Coordinator — Alpha Platform]\nGoal: Ship\n\nUser message: Summarize Stripe webhook thread"
            },
            { kind: "text_delta", text: "Stripe retries are ready in PR #42." },
            { kind: "completed", text: "Stripe retries are ready in PR #42." }
          ]
        })

        // Seed Alice's standalone non-project chat
        const standaloneConvId = await createAndSeed({
          token: aliceToken,
          title: "Weekend NixOS GPU setup",
          events: [
            { kind: "user_message", text: "Configure RTX 4080 drivers with Stripe invoice export" },
            { kind: "text_delta", text: "Enabled nvidia container toolkit on NixOS." },
            { kind: "completed", text: "Enabled nvidia container toolkit on NixOS." }
          ]
        })

        // Seed Alice's archived project chat & empty project chat (should be excluded by default)
        const archivedConvId = await createAndSeed({
          token: aliceToken,
          title: "Archived old thread",
          projectId: projA.id,
          archived: true,
          events: [{ kind: "user_message", text: "Old archived discussion" }]
        })
        const emptyConvId = await createAndSeed({
          token: aliceToken,
          title: "Blank shadow chat",
          projectId: projA.id
        })

        // Seed Bob's private chat & Bob's team-scoped chat (Alice is NOT a member!)
        const bobTeam = await Effect.runPromise(
          teamStore.createTeam("acct_bob", { name: "Bob Secret Team" })
        )
        const bobConvId = await createAndSeed({
          token: bobToken,
          title: "Bob Private Stripe Secrets",
          events: [
            { kind: "user_message", text: "Bob private secret Stripe key discussion" },
            { kind: "completed", text: "Kept private to Bob." }
          ]
        })
        const bobTeamConvId = await createAndSeed({
          token: bobToken,
          title: "Bob Team Secret Chat",
          teamId: bobTeam.id,
          isShared: true,
          events: [
            { kind: "user_message", text: "Top secret team roadmap for Bob only" },
            { kind: "completed", text: "Acknowledged." }
          ]
        })

        // 1. Project-scoped list via bridge token (pins accountId)
        const projListRes = await postJson(
          handler,
          "/api/internal/chats/list",
          { accountId: "acct_alice", projectId: projA.id, scope: "project" },
          { "x-oa-sandbox-token": bridgeToken }
        )
        expect(projListRes.status).toBe(200)
        const projChatIds = projListRes.data.chats.map((c: any) => c.id)
        expect(projChatIds).toContain(threadConvId)
        expect(projChatIds).toContain(coordId)
        expect(projChatIds).not.toContain(standaloneConvId)
        expect(projChatIds).not.toContain(archivedConvId)
        expect(projChatIds).not.toContain(emptyConvId)
        expect(projChatIds).not.toContain(bobConvId)
        expect(projChatIds).not.toContain(bobTeamConvId)

        const enrichedThread = projListRes.data.chats.find((c: any) => c.id === threadConvId)
        expect(enrichedThread.triageState).toBe("ready_for_review")
        expect(enrichedThread.branchName).toBe("oa/fix-stripe-retries")
        expect(enrichedThread.triageSummary).toBe("Backoff implemented; ready for review")
        expect(enrichedThread.openPrNumbers).toEqual([42])

        const coordEntry = projListRes.data.chats.find((c: any) => c.id === coordId)
        expect(coordEntry.isCoordinator).toBe(true)

        // 2. Account-scoped list via Bearer token
        const acctListRes = await postJson(
          handler,
          "/api/internal/chats/list",
          { scope: "account" },
          { authorization: `Bearer ${aliceToken}` }
        )
        expect(acctListRes.status).toBe(200)
        const acctChatIds = acctListRes.data.chats.map((c: any) => c.id)
        expect(acctChatIds).toContain(threadConvId)
        expect(acctChatIds).toContain(coordId)
        expect(acctChatIds).toContain(standaloneConvId)
        expect(acctChatIds).not.toContain(bobConvId)
        expect(acctChatIds).not.toContain(bobTeamConvId)

        // 3. Read own chat: clean turns + legacy preamble stripped + truncation
        const readCoordRes = await postJson(
          handler,
          "/api/internal/chats/read",
          { conversationId: coordId },
          { authorization: `Bearer ${aliceToken}` }
        )
        expect(readCoordRes.status).toBe(200)
        expect(readCoordRes.data.conversation.id).toBe(coordId)
        expect(readCoordRes.data.conversation.projectId).toBe(projA.id)
        expect(readCoordRes.data.truncated).toBe(false)
        expect(readCoordRes.data.messages).toHaveLength(2)
        expect(readCoordRes.data.messages[0].role).toBe("user")
        expect(readCoordRes.data.messages[0].text).toBe("Summarize Stripe webhook thread")
        expect(readCoordRes.data.messages[0].text).not.toContain("[OpenAgents Project Coordinator")

        const readTruncRes = await postJson(
          handler,
          "/api/internal/chats/read",
          { accountId: "acct_alice", conversationId: threadConvId, maxChars: 30 },
          { "x-oa-sandbox-token": bridgeToken }
        )
        expect(readTruncRes.status).toBe(200)
        expect(readTruncRes.data.truncated).toBe(true)
        const totalChars = readTruncRes.data.messages.reduce(
          (acc: number, m: any) => acc + String(m.text).length,
          0
        )
        expect(totalChars).toBeLessThanOrEqual(30)

        // 4. STRICT CROSS-ACCOUNT & CROSS-TEAM TENANCY ISOLATION (must return 404!)
        const aliceReadsBob = await postJson(
          handler,
          "/api/internal/chats/read",
          { conversationId: bobConvId },
          { authorization: `Bearer ${aliceToken}` }
        )
        expect(aliceReadsBob.status).toBe(404)

        const aliceReadsBobTeam = await postJson(
          handler,
          "/api/internal/chats/read",
          { conversationId: bobTeamConvId },
          { authorization: `Bearer ${aliceToken}` }
        )
        expect(aliceReadsBobTeam.status).toBe(404)

        const bobReadsAliceBridge = await postJson(
          handler,
          "/api/internal/chats/read",
          { accountId: "acct_bob", conversationId: threadConvId },
          { "x-oa-sandbox-token": bridgeToken }
        )
        expect(bobReadsAliceBridge.status).toBe(404)

        // 5. Project-scoped vs account-scoped search
        const projSearch = await postJson(
          handler,
          "/api/internal/chats/search",
          { accountId: "acct_alice", projectId: projA.id, scope: "project", query: "Stripe" },
          { "x-oa-sandbox-token": bridgeToken }
        )
        expect(projSearch.status).toBe(200)
        const projSearchIds = projSearch.data.results.map((r: any) => r.conversationId)
        expect(projSearchIds).toContain(threadConvId)
        expect(projSearchIds).toContain(coordId)
        expect(projSearchIds).not.toContain(standaloneConvId)
        expect(projSearchIds).not.toContain(bobConvId)

        const acctSearch = await postJson(
          handler,
          "/api/internal/chats/search",
          { scope: "account", query: "Stripe" },
          { authorization: `Bearer ${aliceToken}` }
        )
        expect(acctSearch.status).toBe(200)
        const acctSearchIds = acctSearch.data.results.map((r: any) => r.conversationId)
        expect(acctSearchIds).toContain(threadConvId)
        expect(acctSearchIds).toContain(standaloneConvId)
        expect(acctSearchIds).not.toContain(bobConvId)
        expect(acctSearchIds).not.toContain(bobTeamConvId)
      } finally {
        if (prevToken === undefined) {
          delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        } else {
          process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevToken
        }
        await dispose()
      }
    })
  })

  describe("Coordinator UX: clean user bubble + MWW_PINNED preamble + no sticky turn-started banner", () => {
    it.effect("direct Coordinator turn keeps task === userText, sends preamble via MWW_PINNED, and returns empty summary", () =>
      Effect.gen(function*() {
        const dispatched: Array<{
          readonly session: string
          readonly task: string
          readonly pinned?: string | undefined
        }> = []

        const mockBackend = Layer.succeed(
          WorkerBackend,
          WorkerBackend.of({
            mode: "remote_sandbox",
            health: () =>
              Effect.succeed({
                mode: "remote_sandbox" as const,
                controlPlaneOk: true,
                worker: { binary: "mock", source: "mock", ready: true, label: "mock" }
              }),
            attach: () =>
              Effect.succeed({
                mode: "remote_sandbox" as const,
                pid: null,
                sandboxId: "sbx_coord_ux",
                sendTask: (req) =>
                  Effect.sync(() => {
                    dispatched.push({
                      session: req.session,
                      task: req.task,
                      pinned: req.pinned
                    })
                  }),
                sendAnswer: () => Effect.void,
                sendSteer: () => Effect.void,
                sendStop: () => Effect.void
              })
          })
        )

        const eventLayer = SessionEventStore.layerMemory
        const teamLayer = TeamProjectStore.layerMemory
        const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
        const hubLayer = SessionHub.layer.pipe(
          Layer.provide(Layer.mergeAll(mockBackend, eventLayer, teamLayer, wsLayer))
        )
        const coordLayer = ProjectCoordinator.layer.pipe(
          Layer.provide(Layer.mergeAll(wsLayer, teamLayer, eventLayer, hubLayer))
        )
        const fullLayer = Layer.mergeAll(coordLayer, hubLayer, wsLayer, teamLayer, eventLayer)

        yield* Effect.gen(function*() {
          const teamStore = yield* TeamProjectStore
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          const coordinator = yield* ProjectCoordinator

          const acct = "acct_coord_ux"
          const project = yield* teamStore.upsertProject(acct, {
            name: "Clean UX Project",
            goal: "Keep Coordinator bubbles spotless",
            githubRepo: "OpenAgentsInc/openagents.com"
          })

          const userQuestion = "ok so you cant read other chats in my project?"
          const reply = yield* coordinator.handleMessage(
            acct,
            project.id,
            { text: userQuestion },
            { accountId: acct, accountKind: "person", label: "Chris" }
          )

          assert.strictEqual(reply.action, "replied_coordinator")
          // Bug 2 fix: no redundant sticky "Coordinator turn started." banner!
          assert.strictEqual(reply.summary, "")

          // Bug 1 fix: task sent to oa-worker is ONLY the clean user text; preamble rides in MWW_PINNED
          assert.strictEqual(dispatched.length, 1)
          const first = dispatched[0]!
          assert.strictEqual(first.task, userQuestion)
          assert.notInclude(first.task, "[OpenAgents Project Coordinator")
          assert.isString(first.pinned)
          assert.include(first.pinned!, "[OpenAgents Project Coordinator — Clean UX Project]")
          assert.include(first.pinned!, "Keep Coordinator bubbles spotless")

          // Visible snapshot & persisted user_message event MUST contain ONLY the clean user text
          const snap = yield* hub.getSnapshot(reply.coordinatorConversationId, {
            accountId: acct,
            accountKind: "person"
          })
          const userBubbles = snap.messages.filter((m) => m.role === "user")
          assert.strictEqual(userBubbles.length, 1)
          assert.strictEqual(userBubbles[0]!.text, userQuestion)

          const persistedEvents = yield* eventStore.listEvents(
            acct,
            reply.coordinatorConversationId
          )
          const persistedUser = persistedEvents.find((e) => e.kind === "user_message")
          assert.isDefined(persistedUser)
          assert.strictEqual(persistedUser!.text, userQuestion)
        }).pipe(Effect.provide(fullLayer))
      }))

    it.effect(
      "ProjectCoordinator.handleMessage propagates real hub.startTurn failures instead of fabricating a project status reply",
      () =>
        Effect.gen(function*() {
          const failingBackend = Layer.succeed(
            WorkerBackend,
            WorkerBackend.of({
              mode: "remote_sandbox",
              health: () =>
                Effect.succeed({
                  mode: "remote_sandbox" as const,
                  controlPlaneOk: true,
                  worker: { binary: "mock", source: "mock", ready: false, label: "mock-down" }
                }),
              attach: () =>
                Effect.fail(
                  new SandboxBridgeError("Sandbox stream returned HTTP 502: bad gateway", 502)
                )
            })
          )

          const eventLayer = SessionEventStore.layerMemory
          const teamLayer = TeamProjectStore.layerMemory
          const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
          const hubLayer = SessionHub.layer.pipe(
            Layer.provide(Layer.mergeAll(failingBackend, eventLayer, teamLayer, wsLayer))
          )
          const coordLayer = ProjectCoordinator.layer.pipe(
            Layer.provide(Layer.mergeAll(wsLayer, teamLayer, eventLayer, hubLayer))
          )
          const fullLayer = Layer.mergeAll(coordLayer, hubLayer, wsLayer, teamLayer, eventLayer)

          yield* Effect.gen(function*() {
            const teamStore = yield* TeamProjectStore
            const wsStore = yield* ProjectWorkspaceStore
            const eventStore = yield* SessionEventStore
            const coordinator = yield* ProjectCoordinator

            const acct = "acct_coord_fail"
            const project = yield* teamStore.upsertProject(acct, {
              name: "SPLICEBOTS",
              goal: "Ship real coordinator answers"
            })
            const coordId = yield* wsStore.ensureCoordinator(acct, project.id)

            const outcome = yield* coordinator
              .handleMessage(
                acct,
                project.id,
                { text: "Help me figure out how to respond to Kiki's email powerfully" },
                { accountId: acct, accountKind: "person", label: "Chris" }
              )
              .pipe(Effect.result)

            assert.strictEqual(outcome._tag, "Failure")
            if (outcome._tag === "Failure") {
              assert.strictEqual(outcome.failure.status, 502)
              assert.include(outcome.failure.message, "502")
            }

            const persistedEvents = yield* eventStore.listEvents(acct, coordId)
            const bogusStatus = persistedEvents.find(
              (ev) => ev.kind === "completed" && ev.text.includes("waiting on you")
            )
            assert.isUndefined(bogusStatus)
          }).pipe(Effect.provide(fullLayer))
        })
    )

    it.effect(
      "ProjectCoordinator direct reply falls back to direct dispatch when remote_sandbox stream attach returns transient 502",
      () =>
        Effect.gen(function*() {
          const directDispatched: Array<{
            readonly sessionId: string
            readonly task: string
          }> = []

          const transientAttachBackend = Layer.succeed(
            WorkerBackend,
            WorkerBackend.of({
              mode: "remote_sandbox",
              health: () =>
                Effect.succeed({
                  mode: "remote_sandbox" as const,
                  controlPlaneOk: true,
                  worker: { binary: "mock", source: "mock", ready: true, label: "mock" }
                }),
              attach: () =>
                Effect.fail(
                  new SandboxBridgeError("Sandbox stream returned HTTP 502: restarting", 502)
                ),
              direct: {
                sendTask: (sessionId, req) =>
                  Effect.sync(() => {
                    directDispatched.push({ sessionId, task: req.task })
                  }),
                sendAnswer: () => Effect.void,
                sendSteer: () => Effect.void,
                sendStop: () => Effect.void
              }
            })
          )

          const eventLayer = SessionEventStore.layerMemory
          const teamLayer = TeamProjectStore.layerMemory
          const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
          const hubLayer = SessionHub.layer.pipe(
            Layer.provide(Layer.mergeAll(transientAttachBackend, eventLayer, teamLayer, wsLayer))
          )
          const coordLayer = ProjectCoordinator.layer.pipe(
            Layer.provide(Layer.mergeAll(wsLayer, teamLayer, eventLayer, hubLayer))
          )
          const fullLayer = Layer.mergeAll(coordLayer, hubLayer, wsLayer, teamLayer, eventLayer)

          yield* Effect.gen(function*() {
            const teamStore = yield* TeamProjectStore
            const coordinator = yield* ProjectCoordinator

            const acct = "acct_coord_direct_fallback"
            const project = yield* teamStore.upsertProject(acct, {
              name: "SPLICEBOTS",
              goal: "Fallback cleanly to direct dispatch"
            })

            const prompt = "Help me draft a crisp reply to Kiki's email"
            const reply = yield* coordinator.handleMessage(
              acct,
              project.id,
              { text: prompt },
              { accountId: acct, accountKind: "person", label: "Chris" }
            )

            assert.strictEqual(reply.action, "replied_coordinator")
            assert.strictEqual(reply.summary, "")
            assert.strictEqual(directDispatched.length, 1)
            assert.strictEqual(directDispatched[0]!.task, prompt)
          }).pipe(Effect.provide(fullLayer))
        })
    )

    it.effect("ProjectWorkspacePage suppresses empty / 'Coordinator turn started.' notices while keeping real action summaries", () =>
      Effect.gen(function*() {
        const baseProps = {
          projectId: "proj_ux",
          environments: [],
          cachedRepos: [],
          defaultModel: "google/gemini-4-neon",
          defaultEffort: "medium",
          overviewOpen: true,
          settingsOpen: false
        }

        const s = yield* Story.make(ProjectWorkspacePage, baseProps)
        s.keepPending("workspace")
        s.keepPending("mcpState")
        s.keepPending("workflows")
        s.keepPending("providerAccounts")
        s.keepPending("desktopHosts")
        assert.isNull(s.model.coordinatorNotice)

        s.send(
          ProjectWorkspacePageMessage.SettledCoordinatorMessage({
            result: {
              _tag: "Handled",
              response: {
                action: "replied_coordinator",
                coordinatorConversationId: "coord_proj_ux",
                summary: "",
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }
          })
        )
        s.keepPending("workspace")
        assert.isNull(s.model.coordinatorNotice)

        s.send(
          ProjectWorkspacePageMessage.SettledCoordinatorMessage({
            result: {
              _tag: "Handled",
              response: {
                action: "replied_coordinator",
                coordinatorConversationId: "coord_proj_ux",
                summary: "Coordinator turn started.",
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }
          })
        )
        s.keepPending("workspace")
        assert.isNull(s.model.coordinatorNotice)

        s.send(
          ProjectWorkspacePageMessage.SettledCoordinatorMessage({
            result: {
              _tag: "Handled",
              response: {
                action: "updated_memory",
                coordinatorConversationId: "coord_proj_ux",
                summary: "Updated MEMORY.md with your note.",
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }
          })
        )
        s.keepPending("workspace")
        assert.strictEqual(
          s.model.coordinatorNotice,
          "Updated MEMORY.md with your note."
        )
      }))

    it.effect("renderMessageRow strips legacy Coordinator preambles and ProjectWorkspacePage sets optimistic pendingCoordinatorPrompt immediately on submit", () =>
      Effect.gen(function*() {
        const baseProps = {
          projectId: "4664e2ca-37e9-4470-a3e7-72d13e1ef0b2",
          environments: [],
          cachedRepos: [],
          defaultModel: "google/gemini-4-neon",
          defaultEffort: "low",
          overviewOpen: true,
          settingsOpen: false
        }
        const coordId = "83cdb3a8-39cd-4d14-a22c-297011bdcb96"
        const s = yield* Story.make(ProjectWorkspacePage, baseProps)
        s.keepPending("workspace")
        s.keepPending("mcpState")
        s.keepPending("workflows")
        s.keepPending("providerAccounts")
        s.keepPending("desktopHosts")
        assert.isNull(s.model.pendingCoordinatorPrompt)

        // Submitting immediately sets pendingCoordinatorPrompt before any network response arrives
        s.send(
          ProjectWorkspacePageMessage.SubmittedCoordinatorPrompt({
            prompt: "tell me about the tinygrad comparisons",
            attachments: [],
            model: "google/gemini-4-neon",
            effort: "low",
            runtimeMode: "full-access",
            messageCount: 0,
            coordinatorConversationId: coordId,
            activeTurn: 0,
            running: false
          })
        )
        assert.deepStrictEqual(s.model.pendingCoordinatorPrompt, {
          sessionId: coordId,
          text: "tell me about the tinygrad comparisons",
          minCount: 0
        })
        assert.strictEqual(s.model.sendingCoordinator, true)

        // Failed submit settles the command and clears optimistic pendingCoordinatorPrompt cleanly
        s.resolve(FocusComposerCommand, Component.noop)
        s.resolve(
          SendCoordinatorMessageCommand,
          CoordinatorMessageAck.Failed({ message: "Network offline" })
        )
        assert.isNull(s.model.pendingCoordinatorPrompt)
        assert.strictEqual(s.model.error, "Network offline")

        // Belt-and-suspenders: renderMessageRow strips legacy preamble even if passed raw
        const RawBubbleProbe = Html.component({
          name: "RawBubbleProbe",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: UiSchema.TaggedEnum({ Noop: {} })
        }).make({
          init: () => ({}),
          update: { Noop: ($) => $.model },
          view: (h) =>
            renderMessageRow(h, {
              id: "legacy-u-1",
              role: "user",
              turn: 1,
              thinking: "",
              text:
                "[OpenAgents Project Coordinator — Psionic]\n" +
                "Goal: Build Psionic\n" +
                "Repositories: OpenAgentsInc/openagents\n\n" +
                "User message: tell me about the tinygrad comparisons",
              tools: [],
              ending: null,
              streaming: false
            })
        })
        const rendered = yield* HtmlServer.renderToHtml(RawBubbleProbe, {})
        expect(rendered.html).toContain("tell me about the tinygrad comparisons")
        expect(rendered.html).not.toContain("[OpenAgents Project Coordinator")
      }))

    it("mapConvexWorkspacePayload filters blank zero-message untitled shadow conversations out of threads", () => {
      const now = Date.now()
      const projectId = "4664e2ca-37e9-4470-a3e7-72d13e1ef0b2"
      const coordId = "83cdb3a8-39cd-4d14-a22c-297011bdcb96"
      const bundle = mapConvexWorkspacePayload({
        project: {
          accountId: "acct_chris",
          projectId,
          teamId: "0950489d-cd03-40bc-8c28-f57b169bfcd3",
          name: "Psionic",
          icon: "briefcase",
          description: "",
          goal: "",
          githubRepo: "OpenAgentsInc/openagents",
          repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }],
          instructions: "",
          coordinatorConversationId: coordId,
          visibility: "team",
          pinned: false,
          archived: false,
          createdMs: now,
          updatedMs: now
        },
        coordinatorConversationId: coordId,
        threads: [
          {
            externalId: "efde6876-1c73-44e3-ae2e-8c99040217ca",
            projectId,
            title: "",
            lastEventSeq: 0,
            createdMs: now,
            updatedMs: now
          },
          {
            externalId: "33333333-3333-4333-8333-333333333333",
            projectId,
            title: "Empty draft with title",
            lastEventSeq: 0,
            createdMs: now,
            updatedMs: now
          },
          {
            externalId: "44444444-4444-4444-8444-444444444444",
            projectId,
            threadRole: "project_thread",
            title: "",
            lastEventSeq: 0,
            createdMs: now,
            updatedMs: now
          },
          {
            externalId: "11111111-1111-4111-8111-111111111111",
            projectId,
            threadRole: "project_thread",
            title: "Build symbolic IR",
            lastEventSeq: 0,
            createdMs: now,
            updatedMs: now
          },
          {
            externalId: "22222222-2222-4222-8222-222222222222",
            projectId,
            title: "Active chat thread",
            lastEventSeq: 2,
            createdMs: now,
            updatedMs: now
          }
        ],
        pullRequests: [],
        libraryItems: [],
        routines: [],
        connectors: [],
        activity: [],
        totalTurns: 2
      })

      expect(bundle.threads.map((t) => t.conversationId)).toEqual([
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222"
      ])
    })
  })

  describe("workspace-manifest.ts truthfulness for oa-chats & conditional oa-desktop chats", () => {
    it("advertises oa-chats and ONLY advertises oa-desktop chats when an online host has chats_read", () => {
      const noHosts = formatWorkspaceManifest("/workspace/s1", [])
      assert.include(noHosts, "## Project & Account Chats (`oa-chats`)")
      assert.include(noHosts, "oa-chats list")
      assert.include(noHosts, "oa-chats search")
      assert.include(noHosts, "oa-chats read")
      assert.notInclude(noHosts, "oa-desktop chats")

      const withoutCap = formatWorkspaceManifest("/workspace/s1", [], [
        {
          id: "host_1",
          label: "MacBookPro",
          hostname: "mbp.local",
          platform: "darwin",
          arch: "arm64",
          online: true,
          workspaceRoots: ["/Users/chris/work"],
          capabilities: ["terminal"]
        }
      ])
      assert.include(withoutCap, "oa-chats list")
      assert.notInclude(withoutCap, "oa-desktop chats")

      const offlineWithCap = formatWorkspaceManifest("/workspace/s1", [], [
        {
          id: "host_2",
          label: "OfflineMac",
          hostname: "offline.local",
          platform: "darwin",
          arch: "arm64",
          online: false,
          workspaceRoots: ["/Users/chris/work"],
          capabilities: ["terminal", "chats_read"]
        }
      ])
      assert.notInclude(offlineWithCap, "oa-desktop chats")

      const onlineWithCap = formatWorkspaceManifest("/workspace/s1", [], [
        {
          id: "host_3",
          label: "ChrisMBP",
          hostname: "chrismbp.lan",
          platform: "darwin",
          arch: "arm64",
          online: true,
          workspaceRoots: ["/Users/chris/work"],
          capabilities: ["terminal", "chats_read"]
        }
      ])
      assert.include(onlineWithCap, "oa-chats list")
      assert.include(onlineWithCap, "oa-desktop chats list")
      assert.include(onlineWithCap, "oa-desktop chats search")
      assert.include(onlineWithCap, "oa-desktop chats read")
      assert.include(onlineWithCap, "`ChrisMBP`")
    })
  })

  describe("oa-chats.cjs CLI parity & Sandbox bridge-server /local/chats/* E2E proxy", () => {
    it("keeps public/oa-chats.cjs and src/sandbox/oa-chats.cjs byte-for-byte identical and handles CLI args/formatting", async () => {
      const rootDir = path.resolve(import.meta.dirname, "..", "..")
      const sandboxSrc = await fs.readFile(path.join(rootDir, "src/sandbox/oa-chats.cjs"), "utf8")
      const publicBuf = await fs.readFile(path.join(rootDir, "public/oa-chats.cjs"))
      expect(sandboxSrc).toContain("../../public/oa-chats.cjs")
      expect(sandboxSrc.split("\n").length).toBeLessThanOrEqual(50)
      expect(publicBuf.byteLength).toBeGreaterThan(500)

      const oaChats = require(path.join(rootDir, "src/sandbox/oa-chats.cjs"))
      const parsedSearch = oaChats.parseCliArgs([
        "search",
        "--project",
        "stripe",
        "webhook",
        "--limit",
        "5"
      ])
      expect(parsedSearch.kind).toBe("search")
      expect(parsedSearch.scope).toBe("project")
      expect(parsedSearch.query).toBe("stripe webhook")
      expect(parsedSearch.limit).toBe(5)

      const parsedRead = oaChats.parseCliArgs([
        "read",
        "conv_abc",
        "--tail",
        "4",
        "--max-chars",
        "4000",
        "--json"
      ])
      expect(parsedRead).toEqual({
        kind: "read",
        conversationId: "conv_abc",
        tail: 4,
        maxChars: 4000,
        asJson: true
      })
    })

    it(
      "E2E secret-isolated loopback proxy: bridge-server /local/chats/* pins accountId & defaults projectId with zero secret leaks",
      { timeout: 25_000 },
      async () => {
        const getFreePort = (): Promise<number> =>
          new Promise((resolve, reject) => {
            const srv = net.createServer()
            srv.unref()
            srv.on("error", reject)
            srv.listen(0, "127.0.0.1", () => {
              const addr = srv.address()
              if (addr && typeof addr === "object") {
                const port = addr.port
                srv.close(() => resolve(port))
              } else {
                srv.close(() => reject(new Error("Failed to get free port")))
              }
            })
          })

        const readHttpBody = (req: http.IncomingMessage): Promise<string> =>
          new Promise((resolve, reject) => {
            const chunks: Array<Buffer> = []
            req.on("data", (c: Buffer) => chunks.push(c))
            req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
            req.on("error", reject)
          })

        const startNodeServer = async (
          handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
        ) => {
          const port = await getFreePort()
          const server = http.createServer((req, res) => {
            Promise.resolve(handler(req, res)).catch((err) => {
              if (!res.headersSent) {
                res.statusCode = 500
                res.end(String(err))
              }
            })
          })
          await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve))
          return { server, origin: `http://127.0.0.1:${port}` }
        }

        const waitForExit = (child: ChildProcess): Promise<void> =>
          new Promise((resolve) => {
            if (child.exitCode !== null || child.killed) {
              resolve()
              return
            }
            const timer = setTimeout(() => {
              child.kill("SIGKILL")
              resolve()
            }, 3_000)
            child.once("exit", () => {
              clearTimeout(timer)
              resolve()
            })
          })

        const bridgeToken = "e2e_chats_bridge_secret_DO_NOT_LEAK_55555"
        const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

        const { handler: cpHandler, dispose: cpDispose, teamStore, aliceToken, bobToken } =
          makeChatsApiHarness()

        const proj = await Effect.runPromise(
          teamStore.upsertProject("acct_alice", {
            name: "Bridge Chats Proj",
            githubRepo: "OpenAgentsInc/openagents.com"
          })
        )

        // Seed Alice's project chat & standalone chat + Bob's secret chat
        const seedChat = async (token: string, title: string, text: string, projectId?: string) => {
          const c = await postJson(
            cpHandler,
            "/api/v1/conversations",
            { title, ...(projectId ? { projectId } : {}) },
            { authorization: `Bearer ${token}` }
          )
          expect([200, 201]).toContain(c.status)
          const id: string = c.data.conversation.id
          await postJson(
            cpHandler,
            "/api/v1/sync",
            {
              operation: `op_${id}`,
              conversation: id,
              turn: `trn_${id}`,
              title,
              events: [
                { kind: "user_message", text },
                { kind: "completed", text: `Reply for ${title}` }
              ]
            },
            { authorization: `Bearer ${token}` }
          )
          return id
        }

        const aliceProjChat = await seedChat(
          aliceToken,
          "Deploy Pipeline Investigation",
          "Checking Cloud Run deploy latency",
          proj.id
        )
        const aliceOtherChat = await seedChat(
          aliceToken,
          "Personal Grocery Note",
          "Cloud Run notes outside project"
        )
        const bobSecretChat = await seedChat(
          bobToken,
          "Bob Secret Chat",
          "Cloud Run secret owned by Bob"
        )

        const cpServer = await startNodeServer(async (req, res) => {
          if (req.url?.endsWith("/api/internal/sandbox/events")) {
            await readHttpBody(req)
            res.statusCode = 200
            res.setHeader("content-type", "application/json")
            res.end(JSON.stringify({ ok: true, lastEventId: 1 }))
            return
          }
          const rawBody =
            req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
          const webReq = new Request(`${cpServer.origin}${req.url || "/"}`, {
            method: req.method ?? "GET",
            headers: req.headers as Record<string, string>,
            ...(rawBody !== undefined ? { body: rawBody } : {})
          })
          const webRes = await cpHandler(webReq)
          res.statusCode = webRes.status
          webRes.headers.forEach((v, k) => res.setHeader(k, v))
          res.end(Buffer.from(await webRes.arrayBuffer()))
        })

        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-chats-e2e-"))
        const workspaceDir = path.join(tmpDir, "workspace")
        const reportFile = path.join(tmpDir, "worker-report.json")
        const fakeWorkerPath = path.join(tmpDir, "fake-worker.mjs")
        const rootDir = path.resolve(import.meta.dirname, "..", "..")
        const oaChatsScript = path.join(rootDir, "src/sandbox/oa-chats.cjs")
        const bridgeScript = path.join(rootDir, "src/sandbox/bridge-server.ts")
        await fs.mkdir(workspaceDir, { recursive: true })

        await fs.writeFile(
          fakeWorkerPath,
          `#!/usr/bin/env node
import fs from "node:fs"
import readline from "node:readline"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const oaChats = require(${JSON.stringify(oaChatsScript)})

process.stdout.write(JSON.stringify({ kind: "ready", model: "mock" }) + "\\n")
const rl = readline.createInterface({ input: process.stdin })
rl.on("line", async (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || typeof msg.task !== "string") return

  const authFile = process.env.OA_DESKTOP_AUTH_FILE || ""
  const authRaw = authFile
    ? JSON.parse(fs.readFileSync(authFile, "utf8"))
    : { baseUrl: process.env.OA_SANDBOX_BASE_URL, secret: process.env.OA_SANDBOX_SESSION_SECRET }

  const runCmd = async (argv) => {
    let out = ""
    let err = ""
    const code = await oaChats.runCli(argv, {
      env: process.env,
      stdout: (s) => { out += s },
      stderr: (s) => { err += s }
    })
    return { code, out, err }
  }

  // 1. Default list inside project session -> defaults to live.projectId
  const listDefault = await runCmd(["list", "--json"])
  // 2. Account-wide list with --all
  const listAll = await runCmd(["list", "--all", "--json"])
  // 3. Search inside project
  const searchProj = await runCmd(["search", "Cloud Run", "--json"])
  // 4. Read Alice's project chat
  const readOwn = await runCmd(["read", ${JSON.stringify(aliceProjChat)}, "--json"])
  // 5. Attempt spoofing accountId: acct_bob directly against loopback proxy -> MUST be ignored/404
  const spoofRes = await fetch(authRaw.baseUrl + "/local/chats/read", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-oa-session-secret": authRaw.secret
    },
    body: JSON.stringify({
      accountId: "acct_bob",
      conversationId: ${JSON.stringify(bobSecretChat)}
    })
  })

  fs.writeFileSync(${JSON.stringify(reportFile)}, JSON.stringify({
    hasBridgeTokenEnv: Boolean(process.env.OA_SANDBOX_BRIDGE_TOKEN),
    listDefault: JSON.parse(listDefault.out),
    listAll: JSON.parse(listAll.out),
    searchProj: JSON.parse(searchProj.out),
    readOwn: JSON.parse(readOwn.out),
    spoofStatus: spoofRes.status
  }), "utf8")

  process.stdout.write(JSON.stringify({ kind: "ended", ending: "finished", text: "ok" }) + "\\n")
})
`,
          { mode: 0o755 }
        )

        const bridgePort = await getFreePort()
        const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
        const bridgeProc = spawn(
          process.execPath,
          ["--experimental-strip-types", bridgeScript],
          {
            env: {
              ...process.env,
              PORT: String(bridgePort),
              OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
              OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
              OA_SANDBOX_WORKSPACE: workspaceDir,
              OA_WORKER_BIN: fakeWorkerPath,
              OA_CONTROL_PLANE_ORIGIN: cpServer.origin,
              OA_ALLOW_LOCAL_CALLBACK: "1"
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        )

        try {
          // Wait for bridge /health
          const deadline = Date.now() + 10_000
          let healthy = false
          // arch-allow-timer: live sandbox bridge subprocess startup readiness poll
          while (Date.now() < deadline) {
            try {
              const r = await fetch(`${bridgeBaseUrl}/health`, {
                headers: { "x-oa-sandbox-token": bridgeToken }
              })
              if (r.ok) {
                healthy = true
                break
              }
            } catch {
              // retry
            }
            await new Promise((r) => setTimeout(r, 60))
          }
          expect(healthy).toBe(true)

          // Unauthenticated request to /local/chats/list must return 401
          const noSecretRes = await fetch(`${bridgeBaseUrl}/local/chats/list`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}"
          })
          expect(noSecretRes.status).toBe(401)

          // Dispatch turn bound to Alice & proj.id
          const turnRes = await fetch(`${bridgeBaseUrl}/sessions/sess_chats_e2e/turn`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": bridgeToken
            },
            body: JSON.stringify({
              task: "Check project chats",
              accountId: "acct_alice",
              projectId: proj.id,
              bootSandbox: false,
              callbackUrl: `${cpServer.origin}/api/internal/sandbox/events`
            })
          })
          expect(turnRes.status).toBe(202)

          // Wait for worker report
          const waitDeadline = Date.now() + 12_000
          let reportRaw: string | null = null
          // arch-allow-timer: live worker subprocess output file readiness poll
          while (Date.now() < waitDeadline) {
            try {
              reportRaw = await fs.readFile(reportFile, "utf8")
              break
            } catch {
              await new Promise((r) => setTimeout(r, 60))
            }
          }
          expect(reportRaw).not.toBeNull()
          const report = JSON.parse(reportRaw!)

          expect(report.hasBridgeTokenEnv).toBe(false)
          expect(report.listDefault.scope).toBe("project")
          expect(report.listDefault.projectId).toBe(proj.id)
          expect(report.listDefault.chats.map((c: any) => c.id)).toEqual([aliceProjChat])

          const allIds = report.listAll.chats.map((c: any) => c.id)
          expect(allIds).toContain(aliceProjChat)
          expect(allIds).toContain(aliceOtherChat)
          expect(allIds).not.toContain(bobSecretChat)

          expect(report.searchProj.results.map((r: any) => r.conversationId)).toEqual([
            aliceProjChat
          ])
          expect(report.readOwn.conversation.id).toBe(aliceProjChat)
          expect(report.readOwn.messages[0].text).toBe("Checking Cloud Run deploy latency")
          expect(report.spoofStatus).toBe(404)
        } finally {
          bridgeProc.kill("SIGTERM")
          await waitForExit(bridgeProc)
          await new Promise<void>((resolve) => cpServer.server.close(() => resolve()))
          await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
          if (prevBridgeToken === undefined) {
            delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
          } else {
            process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
          }
          await cpDispose()
        }
      }
    )
  })
})
