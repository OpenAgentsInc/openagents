import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import crons from "../../confect/crons"
import { Auth } from "../server/Auth.ts"
import { processGitHubWebhookEvent } from "../server/GitHubWebhookService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import {
  REGISTERED_ROUTE_MODULES,
  validateDeclaredRouteSpecs
} from "../server/routes/routeAuth.ts"
import {
  THREAD_HYGIENE_ROUTE_SPECS,
  ThreadHygieneRoutes
} from "../server/routes/threadHygieneRoutes.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TerminalService } from "../server/TerminalService.ts"
import {
  DEFAULT_KEYBINDING_DESCRIPTORS,
  evaluateWhenExpression,
  KEYBINDING_COMMANDS,
  matchKeybindingCommand,
  nextWorkspaceLandmark,
  parseShortcut,
  resolveKeybindings
} from "@openagentsinc/shared/keybindings.ts"
import {
  closeRightPanelTab,
  createEmptyThreadRightPanelState,
  makeFileTab,
  makePullRequestTab,
  makeSideChatTab,
  makeSingletonTab,
  openOrFocusTab,
  reorderRightPanelTabs,
  reopenLastClosedRightPanelTab,
  resizeRightPanel,
  toggleRightPanelMaximized
} from "@openagentsinc/shared/right-panel.ts"
import {
  DAY_MS,
  filterActivityItemsForMode,
  findMatchesInMessages,
  parseSearchQuery,
  parseSnoozeUntilMs,
  shouldAutoWakeThread
} from "@openagentsinc/shared/thread-hygiene.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeRouteHarness = () => {
  const closedTerminals: Array<{ readonly sessionId: string; readonly terminalId: string }> = []
  const terminalsBySession = new Map<
    string,
    Array<{ readonly terminalId: string; readonly status: "running" | "exited" }>
  >()

  const terminalStub = TerminalService.of({
    attached: true,
    root: "/workspace",
    listTerminals: (sessionId) =>
      Effect.succeed({
        sessionId,
        plane: "local" as const,
        terminals: (terminalsBySession.get(sessionId) ?? []).map((t) => ({
          terminalId: t.terminalId,
          sessionId,
          label: t.terminalId,
          title: t.terminalId,
          cwd: "/workspace",
          shell: "/bin/sh",
          pid: 1234,
          cols: 80,
          rows: 24,
          status: t.status,
          exitCode: t.status === "exited" ? 0 : null,
          signal: null,
          createdAtMs: 1000,
          lastActivityMs: 1000,
          lastOutputAtMs: 1000,
          seq: 1,
          plane: "local" as const
        }))
      }),
    createTerminal: () => Effect.die("unused"),
    getSnapshot: () => Effect.die("unused"),
    writeInput: () => Effect.die("unused"),
    resizeTerminal: () => Effect.die("unused"),
    clearTerminal: () => Effect.die("unused"),
    closeTerminal: (sessionId, terminalId) =>
      Effect.sync(() => {
        closedTerminals.push({ sessionId, terminalId })
        const list = terminalsBySession.get(sessionId) ?? []
        terminalsBySession.set(
          sessionId,
          list.filter((t) => t.terminalId !== terminalId)
        )
        return { closed: true }
      }),
    pollEvents: () => Effect.die("unused"),
    subscribe: () => Effect.die("unused"),
    disposeAll: () => Effect.void
  })

  const storeLayer = SessionEventStore.layerMemory
  const teamLayer = TeamProjectStore.layerMemory
  const workspaceLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(teamLayer))
  const servicesLayer = Layer.mergeAll(
    Auth.layerDev("dev-local"),
    SyncTokenService.layer(),
    storeLayer,
    workspaceLayer,
    Layer.succeed(TerminalService, terminalStub),
    HttpServer.layerServices
  )

  return { servicesLayer, closedTerminals, terminalsBySession }
}

describe("Issue #34: Thread Hygiene, Multi-Tab Right Panel, Side Chats, Search & Keybindings", () => {
  it("registers threadHygieneRoutes in routeAuth policy and validates all declared route specs", () => {
    expect(REGISTERED_ROUTE_MODULES).toContain("threadHygieneRoutes")
    expect(THREAD_HYGIENE_ROUTE_SPECS.length).toBeGreaterThanOrEqual(9)
    expect(validateDeclaredRouteSpecs(THREAD_HYGIENE_ROUTE_SPECS)).toEqual([])
    for (const spec of THREAD_HYGIENE_ROUTE_SPECS) {
      expect(spec.authScope).toBe("authenticated")
    }
    expect(crons.cronJobs["auto-settle inactive conversations"]).toBeDefined()
  })

  it.effect("supports fork, settle (closing idle PTYs), snooze presets + auto-wake, archive, unread, side-chat promote & full-text search over HTTP", () =>
    Effect.gen(function*() {
      const { servicesLayer, closedTerminals, terminalsBySession } = makeRouteHarness()

      const program = Effect.gen(function*() {
        const auth = yield* Auth
        const syncTokens = yield* SyncTokenService
        const store = yield* SessionEventStore
        const teams = yield* TeamProjectStore
        const wsStore = yield* ProjectWorkspaceStore
        const terminalService = yield* TerminalService

        const sharedLayer = Layer.mergeAll(
          Layer.succeed(Auth, auth),
          Layer.succeed(SyncTokenService, syncTokens),
          Layer.succeed(SessionEventStore, store),
          Layer.succeed(TeamProjectStore, teams),
          Layer.succeed(ProjectWorkspaceStore, wsStore),
          Layer.succeed(TerminalService, terminalService)
        )
        const { handler, dispose } = HttpRouter.toWebHandler(
          Layer.mergeAll(ThreadHygieneRoutes, HttpServer.layerServices).pipe(
            Layer.provide(sharedLayer)
          )
        )

        return yield* Effect.gen(function*() {

        // Seed a project, PR, and conversations with multi-turn messages
        const project = yield* teams.upsertProject("dev-local", {
          name: "Neon Control Plane",
          description: "Zero-latency cloud control plane for coding agents",
          repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }]
        })
        const mainConv = yield* store.createConversation("dev-local", {
          id: "cnv_main_hygiene",
          title: "Refactor auth middleware",
          workspace: "/workspace/openagents",
          projectId: project.id,
          branchName: "feat/auth-refactor"
        })
        yield* wsStore.upsertPullRequest("dev-local", project.id, {
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 421,
          title: "Refactor auth middleware for edge tokens",
          url: "https://github.com/OpenAgentsInc/openagents.com/pull/421",
          branchName: "feat/auth-refactor",
          conversationId: mainConv.id,
          status: "open"
        })

        // Turn 1 + Turn 2 events on mainConv
        yield* store.appendEvent("dev-local", {
          conversation: mainConv.id,
          turn: "trn_1",
          event: { kind: "user_message", text: "Please audit JWT edge verification" }
        })
        yield* store.appendEvent("dev-local", {
          conversation: mainConv.id,
          turn: "trn_1",
          event: {
            kind: "completed",
            text: "Found a subtle clock skew edge case in edge token verifier."
          }
        })
        yield* store.appendEvent("dev-local", {
          conversation: mainConv.id,
          turn: "trn_2",
          event: { kind: "user_message", text: "Fix the clock skew window to 60s" }
        })
        yield* store.appendEvent("dev-local", {
          conversation: mainConv.id,
          turn: "trn_2",
          event: { kind: "completed", text: "Updated tolerance window to 60 seconds and added tests." }
        })

        // Unread should be true after assistant completion
        const afterAssist = yield* store.getConversation("dev-local", mainConv.id)
        expect(afterAssist?.unread).toBe(true)

        // 1. Mark read via POST /api/sessions/:id/read
        const readRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/sessions/${mainConv.id}/read`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ unread: false })
            })
          )
        )
        expect(readRes.status).toBe(200)
        const afterRead = yield* store.getConversation("dev-local", mainConv.id)
        expect(afterRead?.unread).toBe(false)
        expect(typeof afterRead?.lastReadAtMs).toBe("number")

        // 2. Fork from Turn 1 via assistant messageId ("msg-2")
        const forkRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/sessions/${mainConv.id}/fork`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ messageId: "msg-2" })
            })
          )
        )
        expect(forkRes.status).toBe(201)
        const forkBody = (yield* Effect.promise(() => forkRes.json())) as {
          readonly conversation: {
            readonly id: string
            readonly forkedFromConversationId?: string
            readonly forkedAtTurnId?: string
          }
          readonly copiedEvents: number
        }
        expect(forkBody.conversation.forkedFromConversationId).toBe(mainConv.id)
        expect(forkBody.conversation.forkedAtTurnId).toBe("trn_1")
        // Only Turn 1 events copied (2 events), NOT Turn 2 events!
        expect(forkBody.copiedEvents).toBe(2)

        // 3. Snooze preset + Auto-Wake on pending approval
        const snoozeRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/sessions/${mainConv.id}/snooze`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ preset: "tomorrow-9am" })
            })
          )
        )
        expect(snoozeRes.status).toBe(200)
        const snoozedConv = yield* store.getConversation("dev-local", mainConv.id)
        expect((snoozedConv?.snoozedUntilMs ?? 0) > Date.now()).toBe(true)

        // Appending a pending approval auto-wakes the snoozed thread
        yield* store.appendEvent("dev-local", {
          conversation: mainConv.id,
          turn: "trn_3",
          event: {
            kind: "approval",
            approvalStatus: "requested",
            ticket: 7,
            text: "Run database migration?"
          }
        })
        const wokenConv = yield* store.getConversation("dev-local", mainConv.id)
        expect(wokenConv?.snoozedUntilMs).toBeUndefined()
        expect(wokenConv?.unread).toBe(true)

        // 4. Settle thread closes attached PTY terminals
        terminalsBySession.set(mainConv.id, [
          { terminalId: "pty_idle_1", status: "running" },
          { terminalId: "pty_exited_2", status: "exited" }
        ])
        const settleRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/sessions/${mainConv.id}/settle`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ settled: true })
            })
          )
        )
        expect(settleRes.status).toBe(200)
        const settleBody = (yield* Effect.promise(() => settleRes.json())) as {
          readonly settled: boolean
          readonly closedTerminalIds: ReadonlyArray<string>
        }
        expect(settleBody.settled).toBe(true)
        expect(settleBody.closedTerminalIds).toEqual(["pty_idle_1", "pty_exited_2"])
        expect(closedTerminals.length).toBe(2)

        // 5. Auto-settle inactive threads respects autoSettleOptOut
        const oldConv = yield* store.createConversation("dev-local", {
          id: "cnv_old_inactive",
          title: "Stale thread"
        })
        const optOutConv = yield* store.createConversation("dev-local", {
          id: "cnv_old_optout",
          title: "Pinned forever"
        })
        yield* store.updateConversationMeta("dev-local", optOutConv.id, {
          autoSettleOptOut: true
        })
        const futureNow = Date.now() + 10 * DAY_MS
        const autoRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/sessions/auto-settle", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ inactiveDays: 7, nowMs: futureNow })
            })
          )
        )
        expect(autoRes.status).toBe(200)
        const autoBody = (yield* Effect.promise(() => autoRes.json())) as {
          readonly settledConversationIds: ReadonlyArray<string>
          readonly skippedOptOutCount: number
        }
        expect(autoBody.settledConversationIds).toContain(oldConv.id)
        expect(autoBody.settledConversationIds).not.toContain(optOutConv.id)
        expect(autoBody.skippedOptOutCount).toBeGreaterThanOrEqual(1)

        // 6. Auto-settle on PR merge via GitHubWebhookService callback
        const prConv = yield* store.createConversation("dev-local", {
          id: "cnv_pr_merge_target",
          title: "Feature PR branch",
          projectId: project.id,
          branchName: "feat/merge-me"
        })
        let webhookAutoSettled = false
        yield* processGitHubWebhookEvent(
          {
            findTrackedPullRequests: () =>
              Effect.succeed([
                {
                  ownerAccountId: "dev-local",
                  pr: {
                    id: "pr_99",
                    projectId: project.id,
                    repoSlug: "OpenAgentsInc/openagents.com",
                    prNumber: 99,
                    title: "Ship feature",
                    url: "https://github.com/OpenAgentsInc/openagents.com/pull/99",
                    branchName: "feat/merge-me",
                    conversationId: prConv.id,
                    status: "open",
                    additions: 12,
                    deletions: 3,
                    ciPassed: 1,
                    ciFailed: 0,
                    ciInProgress: 0,
                    autoMerge: false,
                    autoFixCi: false,
                    createdAtMs: 1000,
                    updatedAtMs: 2000
                  }
                }
              ]),
            updatePullRequest: (_a, _p, _id, patch) =>
              Effect.succeed({
                id: "pr_99",
                projectId: project.id,
                repoSlug: "OpenAgentsInc/openagents.com",
                prNumber: 99,
                title: "Ship feature",
                url: "https://github.com/OpenAgentsInc/openagents.com/pull/99",
                branchName: "feat/merge-me",
                conversationId: prConv.id,
                status: patch.status ?? "merged",
                additions: 12,
                deletions: 3,
                ciPassed: 1,
                ciFailed: 0,
                ciInProgress: 0,
                autoMerge: false,
                autoFixCi: false,
                createdAtMs: 1000,
                updatedAtMs: 3000
              }),
            dispatchThreadTurn: () => Effect.void,
            tryAutoMergePr: () => Effect.succeed({ merged: false }),
            onPrMergedAutoSettle: ({ accountId, conversationId, branchName, projectId }) =>
              store
                .autoSettleByPrMerge(accountId, {
                  ...(conversationId ? { conversationId } : {}),
                  ...(branchName ? { branchName } : {}),
                  projectId
                })
                .pipe(
                  Effect.tap((r) =>
                    Effect.sync(() => {
                      webhookAutoSettled = r.settledConversationIds.includes(prConv.id)
                    })
                  ),
                  Effect.asVoid,
                  Effect.orElseSucceed(() => undefined)
                )
          },
          {
            kind: "pull_request_lifecycle",
            repoSlug: "OpenAgentsInc/openagents.com",
            prNumber: 99,
            action: "closed",
            merged: true,
            draft: false,
            status: "merged",
            branchName: "feat/merge-me",
            headSha: "abc1234",
            title: "Ship feature",
            url: "https://github.com/OpenAgentsInc/openagents.com/pull/99",
            additions: 12,
            deletions: 3
          }
        )
        expect(webhookAutoSettled).toBe(true)
        const settledAfterMerge = yield* store.getConversation("dev-local", prConv.id)
        expect(typeof settledAfterMerge?.settledAtMs).toBe("number")

        // 7. Side Chat (/side) create + promote to standalone full thread
        const sideRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/sessions/${mainConv.id}/side-chat`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                prompt: "Does JWT leeway affect refresh tokens?",
                persistPrompt: true
              })
            })
          )
        )
        expect(sideRes.status).toBe(201)
        const sideBody = (yield* Effect.promise(() => sideRes.json())) as {
          readonly conversation: {
            readonly id: string
            readonly isSideChat?: boolean
            readonly parentSessionId?: string
          }
          readonly contextSummary: string
        }
        expect(sideBody.conversation.isSideChat).toBe(true)
        expect(sideBody.conversation.parentSessionId).toBe(mainConv.id)
        expect(sideBody.contextSummary).toContain("clock skew")

        const promoteRes = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost/api/sessions/${mainConv.id}/side-chat/${sideBody.conversation.id}/promote`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ title: "JWT Refresh Token Investigation" })
              }
            )
          )
        )
        expect(promoteRes.status).toBe(200)
        const promotedBody = (yield* Effect.promise(() => promoteRes.json())) as {
          readonly conversation: { readonly isSideChat?: boolean; readonly title: string }
        }
        expect(promotedBody.conversation.isSideChat).toBe(false)
        expect(promotedBody.conversation.title).toBe("JWT Refresh Token Investigation")

        // 8. Global Full-Text Search with `"exact phrase"` matching across conversations, projects, PRs & settings
        const exactSearchRes = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost/api/search?q=${encodeURIComponent('"clock skew edge case"')}`
            )
          )
        )
        expect(exactSearchRes.status).toBe(200)
        const exactSearch = (yield* Effect.promise(() => exactSearchRes.json())) as {
          readonly phrases: ReadonlyArray<string>
          readonly hits: ReadonlyArray<{
            readonly kind: string
            readonly conversationId?: string
            readonly snippet?: string
          }>
          readonly counts: { readonly conversations: number }
        }
        expect(exactSearch.phrases).toEqual(["clock skew edge case"])
        expect(exactSearch.counts.conversations).toBeGreaterThanOrEqual(1)
        expect(exactSearch.hits.some((h) => h.conversationId === mainConv.id)).toBe(true)

        const multiSearchRes = yield* Effect.promise(() =>
          handler(new Request("http://localhost/api/search?q=edge"))
        )
        const multiSearch = (yield* Effect.promise(() => multiSearchRes.json())) as {
          readonly counts: {
            readonly conversations: number
            readonly pullRequests: number
          }
        }
        expect(multiSearch.counts.conversations).toBeGreaterThanOrEqual(1)
        expect(multiSearch.counts.pullRequests).toBeGreaterThanOrEqual(1)

        const settingsSearchRes = yield* Effect.promise(() =>
          handler(new Request("http://localhost/api/search?q=keybindings"))
        )
        const settingsSearch = (yield* Effect.promise(() => settingsSearchRes.json())) as {
          readonly counts: { readonly settings: number }
          readonly hits: ReadonlyArray<{
            readonly kind: string
            readonly settingSection?: string
          }>
        }
        expect(settingsSearch.counts.settings).toBeGreaterThanOrEqual(1)
        expect(settingsSearch.hits.some((h) => h.settingSection === "keybindings")).toBe(true)

        // 9. Archive & Restore
        const archRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/sessions/${mainConv.id}/archive`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ archived: true })
            })
          )
        )
        expect(archRes.status).toBe(200)
        expect((yield* store.getConversation("dev-local", mainConv.id))?.archived).toBe(true)
        }).pipe(Effect.ensuring(Effect.promise(() => dispose())))
      }).pipe(Effect.provide(servicesLayer))

      yield* program
    })
  )

  it.effect("persists and executes Confect thread hygiene functions (fork, settle, snooze, auto-wake, promote, auto-settle)", () =>
    Effect.gen(function*() {
      const testConfect = yield* TestConfect
      const authed = testConfect.withIdentity({ subject: "acct_hygiene_test" })

      const created = yield* authed.mutation(refs.public.conversations.ensure, {
        externalId: "cnv_cf_1",
        title: "Confect Thread",
        workspace: "/workspace/cf"
      })
      expect(created.externalId).toBe("cnv_cf_1")

      // Append Turn 1 & Turn 2 events via internal mutation
      yield* testConfect.mutation(refs.internal.snapshots.appendEventInternal, {
        accountId: "acct_hygiene_test",
        conversationId: "cnv_cf_1",
        turnId: "trn_cf_1",
        kind: "user_message",
        text: "First turn",
        compute: "cloud",
        costMsat: 0
      })
      yield* testConfect.mutation(refs.internal.snapshots.appendEventInternal, {
        accountId: "acct_hygiene_test",
        conversationId: "cnv_cf_1",
        turnId: "trn_cf_1",
        kind: "completed",
        text: "First reply",
        compute: "cloud",
        costMsat: 0
      })
      yield* testConfect.mutation(refs.internal.snapshots.appendEventInternal, {
        accountId: "acct_hygiene_test",
        conversationId: "cnv_cf_1",
        turnId: "trn_cf_2",
        kind: "user_message",
        text: "Second turn",
        compute: "cloud",
        costMsat: 0
      })

      // Fork at trn_cf_1
      const forked = yield* authed.mutation(refs.public.conversations.forkConversation, {
        sourceExternalId: "cnv_cf_1",
        forkAtTurnId: "trn_cf_1"
      })
      expect(forked.conversation.forkedFromConversationId).toBe("cnv_cf_1")
      expect(forked.conversation.forkedAtTurnId).toBe("trn_cf_1")
      expect(forked.copiedEvents).toBe(2)

      // Snooze then auto-wake via failed event
      const snoozed = yield* authed.mutation(refs.public.conversations.snoozeConversation, {
        externalId: "cnv_cf_1",
        snoozedUntilMs: Date.now() + 3_600_000
      })
      expect(typeof snoozed.snoozedUntilMs).toBe("number")

      yield* testConfect.mutation(refs.internal.snapshots.appendEventInternal, {
        accountId: "acct_hygiene_test",
        conversationId: "cnv_cf_1",
        turnId: "trn_cf_2",
        kind: "failed",
        text: "Tool exited 1",
        failed: true,
        compute: "cloud",
        costMsat: 0
      })
      const woken = yield* authed.query(refs.public.conversations.get, {
        externalId: "cnv_cf_1"
      })
      expect(woken?.snoozedUntilMs).toBeUndefined()
      expect(woken?.unread).toBe(true)

      // Mark read clears unread
      const readDoc = yield* authed.mutation(refs.public.conversations.markReadState, {
        externalId: "cnv_cf_1",
        unread: false
      })
      expect(readDoc.unread).toBe(false)

      // Auto-settle on merged PR
      const mergedRes = yield* testConfect.mutation(
        refs.internal.conversations.autoSettleForMergedPrInternal,
        {
          accountId: "acct_hygiene_test",
          conversationId: "cnv_cf_1",
          nowMs: Date.now()
        }
      )
      expect(mergedRes.settledConversationIds).toContain("cnv_cf_1")
    }).pipe(Effect.provide(TestConfect_.layer(confectSchema, convexSchema, modules)))
  )

  it("verifies pure RightPanel multi-tab reducer, Keybindings 40+ commands & when evaluator, and Activity/Find/Search logic", () => {
    let state = createEmptyThreadRightPanelState("diff")
    state = openOrFocusTab(state, makeFileTab("src/a.ts"))
    state = openOrFocusTab(state, makeFileTab("src/b.ts"))
    state = openOrFocusTab(state, makePullRequestTab({ repoSlug: "org/repo", prNumber: 12 }))
    state = openOrFocusTab(
      state,
      makeSideChatTab({ sideChatId: "sc_1", parentSessionId: "s_1", title: "Auth?" })
    )
    expect(state.tabs.filter((t) => t.kind === "file").length).toBe(2)
    expect(state.activeTabId).toBe("side-chat:sc_1")

    state = reorderRightPanelTabs(state, "file:src/b.ts", "diff")
    expect(state.tabs[0]?.id).toBe("file:src/b.ts")

    state = closeRightPanelTab(state, "side-chat:sc_1")
    expect(state.tabs.some((t) => t.id === "side-chat:sc_1")).toBe(false)
    expect(state.closedTabs[0]?.id).toBe("side-chat:sc_1")

    state = reopenLastClosedRightPanelTab(state)
    expect(state.activeTabId).toBe("side-chat:sc_1")
    expect(state.tabs.some((t) => t.id === "side-chat:sc_1")).toBe(true)

    state = toggleRightPanelMaximized(state)
    expect(state.maximized).toBe(true)
    state = resizeRightPanel(state, 5000)
    expect(state.widthPx).toBe(920)
    state = resizeRightPanel(state, 100)
    expect(state.widthPx).toBe(300)
    assert.isTrue(makeSingletonTab("preview").kind === "preview")

    expect(KEYBINDING_COMMANDS.length).toBeGreaterThanOrEqual(40)
    expect(DEFAULT_KEYBINDING_DESCRIPTORS.length).toBe(KEYBINDING_COMMANDS.length)
    expect(
      evaluateWhenExpression("threadOpen && !editableFocus || undoAvailable", {
        threadOpen: true,
        editableFocus: false
      })
    ).toBe(true)
    expect(
      evaluateWhenExpression("threadOpen && !editableFocus", {
        threadOpen: true,
        editableFocus: true
      })
    ).toBe(false)

    const customRules = resolveKeybindings({ "commandPalette.toggle": "mod+shift+p" })
    expect(
      matchKeybindingCommand(
        { key: "p", metaKey: true, shiftKey: true },
        customRules,
        { threadOpen: true }
      )
    ).toBe("commandPalette.toggle")
    expect(parseShortcut("mod+shift+t")?.shiftKey).toBe(true)

    const landmarks = ["sidebar", "timeline", "composer", "right-panel"] as const
    expect(nextWorkspaceLandmark("sidebar", "next", landmarks)).toBe("timeline")
    expect(nextWorkspaceLandmark("right-panel", "next", landmarks)).toBe("sidebar")
    expect(nextWorkspaceLandmark("sidebar", "previous", landmarks)).toBe("right-panel")

    const parsedSnooze = parseSnoozeUntilMs({ preset: "1h" }, 1_000_000)
    expect(parsedSnooze.ok && parsedSnooze.untilMs === 4_600_000).toBe(true)
    expect(shouldAutoWakeThread({ kind: "approval", approvalStatus: "requested" })).toBe(true)
    expect(shouldAutoWakeThread({ kind: "text_delta" })).toBe(false)

    const sampleActivity = [
      { kind: "command" as const, exit: 0, running: false },
      { kind: "command" as const, exit: 1, running: false },
      { kind: "thought" as const, running: false },
      { kind: "said" as const, running: false }
    ]
    expect(filterActivityItemsForMode(sampleActivity, "show_all").length).toBe(4)
    expect(filterActivityItemsForMode(sampleActivity, "hide_successful").length).toBe(2)
    expect(filterActivityItemsForMode(sampleActivity, "hide_all").length).toBe(2)
    expect(filterActivityItemsForMode(sampleActivity, "zen").length).toBe(1)
    expect(filterActivityItemsForMode(sampleActivity, "zen", { revealForFind: true }).length).toBe(4)

    const parsedQ = parseSearchQuery('"exact phrase" token1 token2')
    expect(parsedQ.phrases).toEqual(["exact phrase"])
    expect(parsedQ.tokens).toEqual(["token1", "token2"])

    const matchesInsens = findMatchesInMessages(
      [
        { id: "m1", text: "Alpha beta Alpha" },
        { id: "m2", text: "alpha gamma" }
      ],
      "Alpha",
      { caseSensitive: false }
    )
    expect(matchesInsens.length).toBe(3)
    const matchesSens = findMatchesInMessages(
      [
        { id: "m1", text: "Alpha beta Alpha" },
        { id: "m2", text: "alpha gamma" }
      ],
      "Alpha",
      { caseSensitive: true }
    )
    expect(matchesSens.length).toBe(2)
  })
})
