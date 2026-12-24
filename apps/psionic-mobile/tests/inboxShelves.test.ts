import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { PsionicMobileApp, type MobileModel } from "../src/App.ts"
import {
  DEFAULT_AUTO_SETTLE_IDLE_MS,
  SETTLED_INITIAL_PAGE_SIZE,
  SHIFT_GUARD_COOLDOWN_MS,
  ShiftGuard,
  applySnoozeAutoWake,
  applyTriageAction,
  effectiveTriageState,
  extractRepoLabel,
  filterInboxRowsByQuery,
  formatVisibleBranch,
  getSwipeTriageActions,
  isNeedsInputRow,
  isShelfCollapsed,
  partitionInboxShelves,
  resolveNeedsInputTag,
  rowStableKey,
  undoLastTriage,
  type InboxRowTelemetry
} from "../src/inboxShelves.ts"

const NOW_MS = Date.parse("2026-12-23T15:00:00Z")

function makeRow(overrides: Partial<InboxRowTelemetry> & { sessionId: string }): InboxRowTelemetry {
  return {
    hostId: "h1",
    hostName: "Studio Mac",
    title: `Thread ${overrides.sessionId}`,
    status: "idle",
    model: "google/gemini-4-carbon",
    cwd: "/Users/dev/openagents",
    updatedAt: new Date(NOW_MS - 60 * 60 * 1_000).toISOString(),
    turns: 2,
    latestSeq: 10,
    pendingApprovals: [],
    ...overrides
  }
}

describe("T3 Sidebar V2 Inbox partitioning & pure auto-settle rules", () => {
  it("automatically classifies running, recent unreviewed idle, reviewed idle, old idle, stopped, and cloud mirror rows", () => {
    const running = makeRow({
      sessionId: "run-1",
      status: "running",
      updatedAt: new Date(NOW_MS - 30_000).toISOString()
    })
    const recentUnreviewed = makeRow({
      sessionId: "recent-1",
      status: "idle",
      updatedAt: new Date(NOW_MS - 4 * 60 * 1_000).toISOString()
    })
    const recentReviewed = makeRow({
      sessionId: "reviewed-1",
      status: "idle",
      updatedAt: new Date(NOW_MS - 4 * 60 * 1_000).toISOString(),
      lastVisitedAtMs: NOW_MS - 2 * 60 * 1_000
    })
    const oldIdle = makeRow({
      sessionId: "old-1",
      status: "idle",
      updatedAt: new Date(NOW_MS - DEFAULT_AUTO_SETTLE_IDLE_MS - 60_000).toISOString()
    })
    const stopped = makeRow({
      sessionId: "stop-1",
      status: "stopped",
      updatedAt: new Date(NOW_MS - 60_000).toISOString()
    })
    const mirrored = makeRow({
      sessionId: "mir-1",
      status: "idle",
      sourceKind: "cloud_mirror",
      updatedAt: new Date(NOW_MS - 60_000).toISOString()
    })
    const explicitActivePin = makeRow({
      sessionId: "pinned-1",
      status: "idle",
      updatedAt: new Date(NOW_MS - 4 * 60 * 60 * 1_000).toISOString(),
      triageState: "active"
    })

    expect(effectiveTriageState(running, NOW_MS)).toBe("active")
    expect(effectiveTriageState(recentUnreviewed, NOW_MS)).toBe("active")
    expect(effectiveTriageState(recentReviewed, NOW_MS)).toBe("settled")
    expect(effectiveTriageState(oldIdle, NOW_MS)).toBe("settled")
    expect(effectiveTriageState(stopped, NOW_MS)).toBe("settled")
    expect(effectiveTriageState(mirrored, NOW_MS)).toBe("settled")
    expect(effectiveTriageState(explicitActivePin, NOW_MS)).toBe("active")
  })

  it("partitions into Needs input (Approval/Question/Error), Active, Snoozed (collapsed), Settled (expanded), and Local harnesses (collapsed)", () => {
    const rows: ReadonlyArray<InboxRowTelemetry> = [
      makeRow({
        sessionId: "err-1",
        status: "error",
        updatedAt: new Date(NOW_MS - 2 * 60 * 1_000).toISOString()
      }),
      makeRow({
        sessionId: "appr-1",
        status: "waiting_approval",
        pendingApprovals: [{ approvalId: "a1", toolName: "edit", kind: "permission" }],
        updatedAt: new Date(NOW_MS - 5 * 60 * 1_000).toISOString()
      }),
      makeRow({
        sessionId: "q-1",
        status: "waiting_approval",
        pendingApprovals: [{ approvalId: "q1", toolName: "ask_user_question", kind: "question" }],
        updatedAt: new Date(NOW_MS - 3 * 60 * 1_000).toISOString()
      }),
      makeRow({
        sessionId: "run-1",
        status: "running",
        gitBranch: "feat/mobile-inbox",
        diffAdditions: 42,
        diffDeletions: 8,
        runStartedAtMs: NOW_MS - 12_000,
        updatedAt: new Date(NOW_MS - 12_000).toISOString()
      }),
      makeRow({
        sessionId: "ready-1",
        status: "idle",
        updatedAt: new Date(NOW_MS - 3 * 60 * 1_000).toISOString()
      }),
      makeRow({
        sessionId: "snz-late",
        status: "idle",
        triageState: "snoozed",
        snoozedUntilMs: NOW_MS + 90 * 60 * 1_000
      }),
      makeRow({
        sessionId: "snz-soon",
        status: "idle",
        triageState: "snoozed",
        snoozedUntilMs: NOW_MS + 20 * 60 * 1_000
      }),
      makeRow({
        sessionId: "set-old",
        status: "idle",
        updatedAt: new Date(NOW_MS - 3 * 60 * 60 * 1_000).toISOString()
      }),
      makeRow({
        sessionId: "set-newer",
        status: "idle",
        updatedAt: new Date(NOW_MS - 40 * 60 * 1_000).toISOString()
      }),
      makeRow({
        sessionId: "arch-1",
        status: "idle",
        triageState: "archived"
      })
    ]

    const shelves = partitionInboxShelves(
      rows,
      [
        {
          hostId: "h1",
          hostName: "Studio Mac",
          catalogId: "cat-1",
          harness: "claude-code",
          title: "Legacy transcript",
          cwd: "/Users/dev/openagents",
          model: "google/gemini-4-carbon",
          updatedAt: "2h",
          updatedAtMs: NOW_MS - 2 * 60 * 60 * 1_000,
          turnCount: 4,
          messageCount: 8
        }
      ],
      { nowMs: NOW_MS }
    )

    expect(shelves.map((s) => s.id)).toEqual([
      "needs_input",
      "active",
      "snoozed",
      "settled",
      "local_harnesses"
    ])

    const needsInput = shelves.find((s) => s.id === "needs_input")!
    expect(needsInput.collapsible).toBe(false)
    expect(needsInput.rows.map((r) => r.sessionId)).toEqual(["appr-1", "q-1", "err-1"])
    expect(needsInput.rows.map((r) => resolveNeedsInputTag(r))).toEqual([
      "Approval",
      "Question",
      "Error"
    ])

    const active = shelves.find((s) => s.id === "active")!
    expect(active.collapsible).toBe(false)
    expect(active.rows.map((r) => r.sessionId)).toEqual(["run-1", "ready-1"])

    const snoozed = shelves.find((s) => s.id === "snoozed")!
    expect(snoozed.defaultCollapsed).toBe(true)
    expect(isShelfCollapsed(snoozed)).toBe(true)
    expect(isShelfCollapsed(snoozed, { snoozed: false })).toBe(false)
    // Nearest wake time first
    expect(snoozed.rows.map((r) => r.sessionId)).toEqual(["snz-soon", "snz-late"])

    const settled = shelves.find((s) => s.id === "settled")!
    expect(settled.defaultCollapsed).toBe(false)
    expect(isShelfCollapsed(settled)).toBe(false)
    // Most recently completed first
    expect(settled.rows.map((r) => r.sessionId)).toEqual(["set-newer", "set-old"])

    const localHarnesses = shelves.find((s) => s.id === "local_harnesses")!
    expect(localHarnesses.defaultCollapsed).toBe(true)
    expect(localHarnesses.count).toBe(1)

    // Archived view isolates archived rows
    const archivedShelves = partitionInboxShelves(rows, [], { showArchived: true, nowMs: NOW_MS })
    expect(archivedShelves).toHaveLength(1)
    expect(archivedShelves[0]!.id).toBe("archived")
    expect(archivedShelves[0]!.rows.map((r) => r.sessionId)).toEqual(["arch-1"])
  })

  it("supports swipe settle, snooze, restore, and undo cleanly between Active, Snoozed, and Settled", () => {
    expect(getSwipeTriageActions("active")[0]?.kind).toBe("settle")
    expect(getSwipeTriageActions("settled")[0]?.kind).toBe("restore")
    expect(getSwipeTriageActions("snoozed")[0]?.kind).toBe("restore")
    expect(getSwipeTriageActions("archived")[0]?.kind).toBe("restore")

    const recent = makeRow({
      sessionId: "s-active",
      status: "idle",
      updatedAt: new Date(NOW_MS - 2 * 60 * 1_000).toISOString()
    })
    const key = rowStableKey(recent)

    // 1. Swipe Active -> Settle
    const settledRes = applyTriageAction([recent], key, "settle", NOW_MS)
    expect(settledRes.rows[0]!.triageState).toBe("settled")
    expect(settledRes.undoState?.action).toBe("settle")
    expect(settledRes.undoState?.previousHadOverride).toBe(false)

    // 2. Undo restores automatic classification (triageState back to undefined -> Active)
    const undone = undoLastTriage(settledRes.rows, settledRes.undoState)
    expect(undone[0]!.triageState).toBeUndefined()
    expect(effectiveTriageState(undone[0]!, NOW_MS)).toBe("active")

    // 3. Swipe Active -> Snooze, then auto-wake when timer expires or error arrives
    const snoozedRes = applyTriageAction([recent], key, "snooze", NOW_MS, 30_000)
    expect(snoozedRes.rows[0]!.triageState).toBe("snoozed")
    const beforeWake = applySnoozeAutoWake(snoozedRes.rows, NOW_MS + 10_000)
    expect(beforeWake.wokeKeys).toEqual([])
    const afterWake = applySnoozeAutoWake(snoozedRes.rows, NOW_MS + 30_000)
    expect(afterWake.wokeKeys).toEqual([key])
    expect(afterWake.rows[0]!.triageState).toBe("active")

    // 4. Swipe Settled -> Restore pins thread back into Active even when old
    const oldSettled = makeRow({
      sessionId: "s-old",
      status: "idle",
      updatedAt: new Date(NOW_MS - 4 * 60 * 60 * 1_000).toISOString()
    })
    const restored = applyTriageAction([oldSettled], rowStableKey(oldSettled), "restore", NOW_MS)
    expect(restored.rows[0]!.triageState).toBe("active")
    expect(effectiveTriageState(restored.rows[0]!, NOW_MS)).toBe("active")
  })

  it("maintains ShiftGuard spatial stability for active rows while immediately surfacing Needs input", () => {
    const guard = new ShiftGuard(SHIFT_GUARD_COOLDOWN_MS)
    const r1 = makeRow({ sessionId: "r1", status: "running", updatedAt: new Date(NOW_MS - 5_000).toISOString() })
    const r2 = makeRow({ sessionId: "r2", status: "running", updatedAt: new Date(NOW_MS - 10_000).toISOString() })
    const r3 = makeRow({ sessionId: "r3", status: "running", updatedAt: new Date(NOW_MS - 20_000).toISOString() })

    const initial = guard.orderRows([r1, r2, r3], NOW_MS)
    expect(initial.map((r) => r.sessionId)).toEqual(["r1", "r2", "r3"])

    // User touches/scrolls the Inbox -> incoming reversed SSE order must NOT jump rows
    guard.beginInteraction(NOW_MS)
    const duringTouch = guard.orderRows([r3, r2, r1], NOW_MS + 200)
    expect(duringTouch.map((r) => r.sessionId)).toEqual(["r1", "r2", "r3"])
    expect(guard.hasPendingReorder()).toBe(true)

    // High-signal exception: error / waiting_approval surfaces immediately even while locked
    const r3Err = { ...r3, status: "error" as const }
    expect(isNeedsInputRow(r3Err)).toBe(true)
    const urgent = guard.orderRows([r1, r2, r3Err], NOW_MS + 300)
    expect(urgent.map((r) => r.sessionId)).toEqual(["r3", "r1", "r2"])

    // After release + cooldown expiry, queued reorder flushes
    guard.endInteraction(NOW_MS + 400)
    expect(guard.isLocked(NOW_MS + 1_000)).toBe(true)
    expect(guard.isLocked(NOW_MS + 400 + SHIFT_GUARD_COOLDOWN_MS)).toBe(false)
    const flushed = guard.orderRows([r2, r1], NOW_MS + 400 + SHIFT_GUARD_COOLDOWN_MS)
    expect(flushed.map((r) => r.sessionId)).toEqual(["r2", "r1"])
  })

  it("extracts repo basenames, suppresses auto-worktree UUID branches, and filters rows by query", () => {
    expect(extractRepoLabel("/Users/dev/openagents/")).toBe("openagents")
    expect(extractRepoLabel("~/work/psionic")).toBe("psionic")
    expect(formatVisibleBranch("feat/mobile-inbox")).toBe("feat/mobile-inbox")
    expect(formatVisibleBranch("coder/8f3a12bc-49d0-4a12-9b88-1234567890ab")).toBe("")
    expect(formatVisibleBranch("psi/abcdef0123456789")).toBe("")

    const rows = [
      makeRow({ sessionId: "a", title: "OAuth PKCE", gitBranch: "feat/oauth" }),
      makeRow({ sessionId: "b", title: "Metal bench", cwd: "/Users/dev/psionic" })
    ]
    expect(filterInboxRowsByQuery(rows, "oauth").map((r) => r.sessionId)).toEqual(["a"])
    expect(filterInboxRowsByQuery(rows, "psionic").map((r) => r.sessionId)).toEqual(["b"])
  })

  it("renders Needs input, Active 2-line cards, collapsed Snoozed with Wake, and paginated Settled in PsionicMobileApp", async () => {
    const settledSessions = Array.from({ length: SETTLED_INITIAL_PAGE_SIZE + 2 }, (_, idx) => ({
      hostId: "h1",
      hostName: "Studio Mac",
      sessionId: `ses_settled_${idx + 1}`,
      title: `Completed audit ${idx + 1}`,
      status: "idle" as const,
      model: "google/gemini-4-carbon",
      cwd: "/Users/dev/openagents",
      updatedAt: new Date(Date.now() - (idx + 2) * 60 * 60 * 1_000).toISOString(),
      turns: 3,
      latestSeq: 12,
      pendingApprovals: []
    }))

    const presetModel = {
      uiMode: "full" as const,
      activeTab: "inbox",
      interactiveMarked: true,
      fontsReady: true,
      loadingInbox: false,
      pairingBusy: false,
      sendingPrompt: false,
      continuingCatalog: false,
      hosts: [
        {
          hostId: "h1",
          displayName: "Studio Mac",
          authority: "studio-mac.local:49100",
          platform: "darwin",
          version: "0.7.0",
          deviceId: "dev_1",
          expiresAt: "2028-01-01T00:00:00Z",
          candidateUrls: [{ kind: "lan", url: "http://192.168.1.42:49100" }],
          activeUrl: "http://192.168.1.42:49100",
          activeRouteKind: "lan",
          rttMs: 3,
          reachability: "connected"
        }
      ],
      selectedHostFilter: "all",
      liveSessions: [
        {
          hostId: "h1",
          hostName: "Studio Mac",
          sessionId: "ses_appr",
          title: "Retry config patch",
          status: "waiting_approval",
          model: "google/gemini-4-carbon",
          cwd: "/Users/dev/openagents",
          updatedAt: new Date(Date.now() - 2 * 60 * 1_000).toISOString(),
          turns: 2,
          latestSeq: 8,
          gitBranch: "feat/retry",
          diffAdditions: 14,
          diffDeletions: 3,
          pendingApprovals: [
            {
              approvalID: "ap_1",
              sessionID: "ses_appr",
              toolName: "edit",
              summary: "bridge.ts",
              rawArgs: "{}",
              kind: "permission"
            }
          ]
        },
        {
          hostId: "h1",
          hostName: "Studio Mac",
          sessionId: "ses_run",
          title: "Stream Markdown audit",
          status: "running",
          model: "google/gemini-4-carbon",
          cwd: "/Users/dev/openagents",
          updatedAt: new Date(Date.now() - 18_000).toISOString(),
          runStartedAtMs: Date.now() - 18_000,
          turns: 1,
          latestSeq: 5,
          gitBranch: "feat/inbox-v2",
          diffAdditions: 42,
          diffDeletions: 8,
          pendingApprovals: []
        },
        {
          hostId: "h1",
          hostName: "Studio Mac",
          sessionId: "ses_snz",
          title: "Follow up on perf trace",
          status: "idle",
          model: "google/gemini-4-carbon",
          cwd: "/Users/dev/openagents",
          updatedAt: new Date(Date.now() - 20 * 60 * 1_000).toISOString(),
          turns: 2,
          latestSeq: 9,
          triageState: "snoozed",
          snoozedUntilMs: Date.now() + 45 * 60 * 1_000,
          pendingApprovals: []
        },
        ...settledSessions
      ],
      catalogSessions: [],
      cloudAuthBusy: false,
      cloudAdvancedOpen: false,
      mirroredSessions: [],
      cloudSandboxSessions: [],
      continuingInCloud: false,
      activeSelectionKind: "none",
      activeTitle: "",
      activeSubtitle: "",
      activeStatus: "idle",
      activeLastSeq: 0,
      transcriptItems: [],
      activeApprovals: [],
      followingTail: true,
      outboxTick: 0,
      viewportWidth: 390,
      diffDrawerOpen: false,
      diffDrawerLoading: false,
      diffScope: "all",
      sessionDiffs: [],
      questionSelections: {},
      newThreadDrawerOpen: false,
      newThreadLoading: false,
      newThreadCreating: false,
      newThreadHostId: "h1",
      newThreadWorkspaces: [],
      newThreadWorkspacePath: "",
      newThreadUseWorktree: false,
      newThreadModel: "google/gemini-4-carbon",
      threadControlsOpen: false,
      threadControlsPanel: "config",
      activeModel: "google/gemini-4-carbon",
      availableModels: ["google/gemini-4-carbon"],
      favoriteModels: [],
      recentModels: [],
      modelPickerOpen: false,
      activeReasoningEffort: "medium",
      activePermissionMode: "ask",
      fsPath: "",
      fsLoading: false,
      fsEntries: [],
      workspaceFilesCache: [],
      gitLoading: false,
      ptyRunning: false,
      ptyOutput: "",
      ptyNextOffset: 0,
      autocompleteItems: [],
      autocompleteIndex: 0,
      draftAttachments: [],
      attachSourceDrawerOpen: false,
      lanDiscoveredHosts: [],
      lanScanning: false,
      voiceSheetOpen: false,
      voiceState: {},
      clientMcpBusy: false
    } as unknown as MobileModel

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel })
        yield* play.expect(Locator.testId("inbox-pane")).toExist()

        // Needs input pinned at top with action tag + diff
        yield* play.expect(Locator.testId("open-attn-ses_appr")).toHaveText(/Retry config patch/)
        yield* play.expect(Locator.testId("inbox-row-tag-ses_appr")).toHaveText("Approval")

        // Active card shows spinner + mono diff stats
        yield* play.expect(Locator.testId("open-live-ses_run")).toHaveText(/Stream Markdown audit/)
        yield* play.expect(Locator.testId("inbox-row-diff-ses_run")).toHaveText(/\+42 -8/)

        // Snoozed is collapsed by default with count badge; clicking header expands and Wake restores it to Active
        yield* play.expect(Locator.testId("inbox-shelf-header-snoozed")).toHaveText(/Snoozed.*1/)
        yield* play.expect(Locator.testId("open-live-ses_snz")).toBeAbsent()
        yield* play.click(Locator.testId("inbox-shelf-header-snoozed"))
        yield* play.expect(Locator.testId("open-live-ses_snz")).toExist()
        yield* play.click(Locator.testId("wake-snoozed-ses_snz"))
        yield* play.expect(Locator.testId("inbox-undo-banner")).toHaveText(/Restored.*Follow up on perf trace/)
        yield* play.expect(Locator.testId("shelf-list-active")).toHaveText(/Follow up on perf trace/)

        // Settled is expanded by default and paginated with Show more
        yield* play.expect(Locator.testId("inbox-settled-show-more-btn")).toHaveText(/Show more.*2/)
        yield* play.expect(Locator.testId("open-live-ses_settled_12")).toBeAbsent()
        yield* play.click(Locator.testId("inbox-settled-show-more-btn"))
        yield* play.expect(Locator.testId("open-live-ses_settled_12")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
