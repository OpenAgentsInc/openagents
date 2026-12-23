import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { PsionicMobileApp, type MobileModel } from "../src/App.ts"
import {
  filterInboxRowsByHarness,
  filterLocalHarnessesByHarness,
  type InboxRowTelemetry,
  type LocalHarnessRowView
} from "../src/inboxShelves.ts"
import { findMobileScreenPreset } from "../src/screenAtlas.ts"
import {
  formatLiveElapsedFromStart,
  groupTurnWorkLog,
  tickLiveElapsedElements,
  type ToolBatchItem
} from "../src/toolBatching.ts"

const NOW = 1_766_500_000_000

const makeRow = (overrides: Partial<InboxRowTelemetry>): InboxRowTelemetry => ({
  hostId: "host_studio",
  hostName: "Studio Mac",
  sessionId: "ses_1",
  title: "Sample thread",
  status: "idle",
  model: "google/gemini-4-neon",
  cwd: "/Users/dev/openagents",
  updatedAt: new Date(NOW - 3_600_000).toISOString(),
  updatedAtMs: NOW - 3_600_000,
  turns: 3,
  latestSeq: 12,
  pendingApprovals: [],
  ...overrides
})

describe("Wave 4 mobile polish (P2)", () => {
  it("filters Inbox rows and catalog harnesses across All / Active / Antigravity / Psionic", () => {
    const rows: ReadonlyArray<InboxRowTelemetry> = [
      makeRow({ sessionId: "psi_run", title: "Live Psionic", status: "running", harness: "psionic-code", updatedAtMs: NOW - 5_000 }),
      makeRow({ sessionId: "psi_old", title: "Settled Psionic", status: "idle", harness: undefined, updatedAtMs: NOW - 7_200_000 }),
      makeRow({ sessionId: "agy_run", title: "Active Antigravity", status: "running", harness: "antigravity", updatedAtMs: NOW - 10_000 }),
      makeRow({ sessionId: "agy_old", title: "Settled Antigravity", status: "idle", harness: "antigravity", updatedAtMs: NOW - 7_200_000 }),
      makeRow({ sessionId: "claude_old", title: "Claude Code", status: "idle", harness: "claude-code", updatedAtMs: NOW - 7_200_000 })
    ]
    const catalog: ReadonlyArray<LocalHarnessRowView> = [
      {
        hostId: "host_studio",
        hostName: "Studio Mac",
        catalogId: "cat_agy",
        harness: "antigravity",
        title: "Antigravity catalog",
        cwd: "/Users/dev/re",
        model: "google/gemini-4-neon",
        updatedAt: new Date(NOW - 3_600_000).toISOString(),
        updatedAtMs: NOW - 3_600_000,
        turnCount: 4,
        messageCount: 12
      },
      {
        hostId: "host_studio",
        hostName: "Studio Mac",
        catalogId: "cat_psi",
        harness: "psionic-code",
        title: "Psionic catalog",
        cwd: "/Users/dev/openagents",
        model: "local/muse-glimmer-1.5",
        updatedAt: new Date(NOW - 3_600_000).toISOString(),
        updatedAtMs: NOW - 3_600_000,
        turnCount: 2,
        messageCount: 6
      }
    ]

    expect(filterInboxRowsByHarness(rows, "all", NOW).map((r) => r.sessionId)).toEqual([
      "psi_run",
      "psi_old",
      "agy_run",
      "agy_old",
      "claude_old"
    ])
    expect(filterInboxRowsByHarness(rows, "active", NOW).map((r) => r.sessionId)).toEqual([
      "psi_run",
      "agy_run"
    ])
    expect(filterInboxRowsByHarness(rows, "antigravity", NOW).map((r) => r.sessionId)).toEqual([
      "agy_run",
      "agy_old"
    ])
    expect(filterInboxRowsByHarness(rows, "psionic", NOW).map((r) => r.sessionId)).toEqual([
      "psi_run",
      "psi_old"
    ])

    expect(filterLocalHarnessesByHarness(catalog, "all")).toHaveLength(2)
    expect(filterLocalHarnessesByHarness(catalog, "active")).toHaveLength(0)
    expect(filterLocalHarnessesByHarness(catalog, "antigravity").map((c) => c.catalogId)).toEqual([
      "cat_agy"
    ])
    expect(filterLocalHarnessesByHarness(catalog, "psionic").map((c) => c.catalogId)).toEqual([
      "cat_psi"
    ])
  })

  it("renders interactive Inbox harness filter chips and switches filtered views", async () => {
    const populated = findMobileScreenPreset("inbox-populated")
    expect(populated).toBeDefined()
    const model: MobileModel = {
      ...populated!.model,
      catalogSessions: [
        {
          hostId: "host_studio",
          hostName: "Studio Mac",
          catalogId: "cat_agy_live",
          harness: "antigravity",
          title: "ZEALOT TRAINING",
          cwd: "/Users/dev/openagents",
          model: "google/gemini-4-neon",
          updatedAt: new Date(Date.now() - 3_000).toISOString(),
          updatedAtMs: Date.now() - 3_000,
          turnCount: 6,
          messageCount: 18,
          controlMode: "observed_active"
        }
      ]
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: model })
        yield* play.expect(Locator.testId("inbox-harness-filter-strip")).toExist()
        yield* play.expect(Locator.testId("inbox-filter-chip-all")).toExist()
        yield* play.expect(Locator.testId("inbox-filter-chip-active")).toExist()
        yield* play.expect(Locator.testId("inbox-filter-chip-antigravity")).toExist()
        yield* play.expect(Locator.testId("inbox-filter-chip-psionic")).toExist()

        yield* play.click(Locator.testId("inbox-filter-chip-antigravity"))
        yield* play.expect(Locator.testId("open-catalog-cat_agy_live")).toExist()
        yield* play.expect(Locator.testId("open-live-ses_live_2")).toBeAbsent()

        yield* play.click(Locator.testId("inbox-filter-chip-psionic"))
        yield* play.expect(Locator.testId("open-catalog-cat_agy_live")).toBeAbsent()
        yield* play.expect(Locator.testId("open-live-ses_live_2")).toExist()

        yield* play.click(Locator.testId("inbox-filter-chip-all"))
        yield* play.expect(Locator.testId("open-catalog-cat_agy_live")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders quiet expandable system compaction dividers and live ticking running tool timers", async () => {
    const toolBatch = findMobileScreenPreset("thread-tool-batch")
    expect(toolBatch).toBeDefined()

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: toolBatch!.model })
        yield* play.expect(Locator.testId("turn-compaction")).toExist()
        yield* play.expect(Locator.testId("compaction-detail-sys_cmp_1")).toBeAbsent()
        yield* play.click(Locator.testId("compaction-toggle-sys_cmp_1"))
        yield* play.expect(Locator.testId("compaction-detail-sys_cmp_1")).toExist()
        yield* play.expect(Locator.testId("tool-live-timer-tc4")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("computes live elapsed durations for running work-log batches and ticks DOM timers cleanly", () => {
    const startedAt = NOW - 14_000
    const items: ReadonlyArray<ToolBatchItem> = [
      { id: "t1", toolName: "Read", status: "ok", durationMs: 1_200 },
      { id: "t2", toolName: "Run", status: "running", startedAtMs: startedAt }
    ]
    const grouped = groupTurnWorkLog(items, NOW)
    expect(grouped).toHaveLength(1)
    const batch = grouped[0]!
    expect(batch.kind).toBe("batch")
    if (batch.kind === "batch") {
      expect(batch.status).toBe("running")
      expect(batch.runningStartedAtMs).toBe(startedAt)
      expect(batch.summaryMuted).toBe("Working 15s")
    }
    expect(formatLiveElapsedFromStart(startedAt, NOW)).toBe("14s")
    expect(formatLiveElapsedFromStart(startedAt, NOW + 6_000)).toBe("20s")

    const mockEl = {
      textContent: "14s",
      getAttribute: (name: string) =>
        name === "data-live-since"
          ? String(startedAt)
          : name === "data-live-prefix"
            ? "Working "
            : null
    }
    const fakeRoot = {
      querySelectorAll: () => [mockEl]
    } as unknown as ParentNode
    const count = tickLiveElapsedElements(fakeRoot, NOW + 5_000)
    expect(count).toBe(1)
    expect(mockEl.textContent).toBe("Working 19s")
  })
})
