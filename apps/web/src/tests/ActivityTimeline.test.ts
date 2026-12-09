// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, PubSub, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import {
  CLOUD_PHASE_STOP_REASON_PREFIX,
  foldCloudEventsToSnapshot,
  workerEventToCloudEventInput,
  type CloudChatEvent
} from "@openagentsinc/shared/cloud-wire.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { parseWorkerLine, type ActivityItem, type SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  activityStepSummary,
  activityStepTitle,
  classifyActivityItem,
  formatActivitySummary,
  formatElapsedSeconds,
  groupActivityItems,
  humanizeToolCommand,
  summarizeThoughtLine
} from "@openagentsinc/ui/ai"
import { formatTurnInfoText } from "@openagentsinc/ui/ai"

const makeCloudEvent = (
  eventId: number,
  sequence: number,
  kind: CloudChatEvent["kind"],
  overrides: Partial<CloudChatEvent> = {}
): CloudChatEvent => ({
  eventId,
  conversation: "conv-interleave",
  turn: "trn_00000000000000000000000000000001",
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
  createdAtMs: 1_700_000_000_000 + sequence * 1000,
  ...overrides
})

const baseSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "interleave-demo",
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: "Interleave Demo",
  cwd: "/workspace",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: 1001,
  ...overrides
})

describe("Desktop Activity Timeline Folding & Formatting", () => {
  it("interleaves thoughts, tools, in-flight ask->command settling, and interim prose in exact chronological order", () => {
    const t0 = 1_700_000_000_000
    const diffOutput = [
      "@@ -10,2 +10,3 @@",
      " const a = 1",
      "-const b = 2",
      "+const b = 3",
      "+const c = 4"
    ].join("\n")

    const events: Array<CloudChatEvent> = [
      makeCloudEvent(1, 1, "user_message", { text: "Fix wire encoding", createdAtMs: t0 }),
      makeCloudEvent(2, 2, "started", { createdAtMs: t0 + 100 }),
      // First thought burst (two streamed deltas -> coalesced into one thought row)
      makeCloudEvent(3, 3, "thinking_delta", { text: "Step 1: ", createdAtMs: t0 + 500 }),
      makeCloudEvent(4, 4, "thinking_delta", { text: "Inspecting wire.ts.", createdAtMs: t0 + 800 }),
      // File read separates first thought from second thought
      makeCloudEvent(5, 5, "tool_result", {
        toolName: "Read",
        toolArgs: "openagents.com/src/shared/wire.ts",
        failed: false,
        createdAtMs: t0 + 1500
      }),
      // Second thought burst -> MUST open a distinct thought row AFTER the read
      makeCloudEvent(6, 6, "thinking_delta", { text: "Step 2: Applying edit.", createdAtMs: t0 + 2500 }),
      // In-flight Edit starts via tool_progress, settles in-place via tool_result
      makeCloudEvent(7, 7, "tool_progress", {
        toolName: "Bash",
        toolArgs: "Edit openagents.com/src/shared/wire.ts",
        createdAtMs: t0 + 3000
      }),
      makeCloudEvent(8, 8, "tool_result", {
        toolName: "Bash",
        toolArgs: "Edit openagents.com/src/shared/wire.ts",
        text: diffOutput,
        stopReason: "0",
        failed: false,
        createdAtMs: t0 + 5500
      }),
      // Interim agent prose before next tool call -> moves into activity as `said`
      makeCloudEvent(9, 9, "text_delta", {
        text: "I updated wire.ts; running typecheck now.",
        createdAtMs: t0 + 6000
      }),
      // Next command starts & finishes
      makeCloudEvent(10, 10, "tool_progress", {
        toolName: "Bash",
        toolArgs: "pnpm check",
        createdAtMs: t0 + 6500
      }),
      makeCloudEvent(11, 11, "tool_result", {
        toolName: "Bash",
        toolArgs: "pnpm check",
        text: "0 errors",
        stopReason: "0",
        failed: false,
        createdAtMs: t0 + 9500
      }),
      // Third thought burst
      makeCloudEvent(12, 12, "thinking_delta", {
        text: "Step 3: Everything passed.",
        createdAtMs: t0 + 10_000
      }),
      // Final answer
      makeCloudEvent(13, 13, "text_delta", {
        text: "Done — wire encoding is fixed and verified.",
        createdAtMs: t0 + 11_000
      }),
      makeCloudEvent(14, 14, "completed", {
        text: "Done — wire encoding is fixed and verified.",
        stopReason: "finished",
        createdAtMs: t0 + 14_100
      })
    ]

    const snap = foldCloudEventsToSnapshot("conv-interleave", null, events)
    assert.strictEqual(snap.status, "ready")
    assert.strictEqual(snap.messages.length, 2)

    const asst = snap.messages[1]!
    assert.strictEqual(asst.role, "assistant")
    assert.strictEqual(asst.streaming, false)
    assert.strictEqual(asst.text, "Done — wire encoding is fixed and verified.")
    assert.strictEqual(asst.durationMs, 14_000)

    const activity = asst.activity ?? []
    assert.strictEqual(activity.length, 7)
    assert.deepStrictEqual(
      activity.map((a) => a.kind),
      ["thought", "view", "thought", "command", "said", "command", "thought"]
    )
    assert.strictEqual(activity[0]!.text, "Step 1: Inspecting wire.ts.")
    assert.strictEqual(activity[1]!.path, "openagents.com/src/shared/wire.ts")
    assert.strictEqual(activity[2]!.text, "Step 2: Applying edit.")
    assert.strictEqual(activity[3]!.command, "Edit openagents.com/src/shared/wire.ts")
    assert.strictEqual(activity[3]!.durationMs, 2500)
    assert.strictEqual(activity[3]!.running, false)
    assert.strictEqual(activity[4]!.text, "I updated wire.ts; running typecheck now.")
    assert.strictEqual(activity[5]!.command, "pnpm check")
    assert.strictEqual(activity[5]!.durationMs, 3000)
    assert.strictEqual(activity[6]!.text, "Step 3: Everything passed.")
    assert.isTrue(activity.every((a) => a.running === false))
  })

  it("classifies tool rows and builds exact Desktop summaries and elapsed strings", () => {
    assert.strictEqual(formatElapsedSeconds(9), "9s")
    assert.strictEqual(formatElapsedSeconds(65), "1m 5s")
    assert.strictEqual(formatElapsedSeconds(7380), "2h 3m")

    const items: ReadonlyArray<ActivityItem> = [
      { id: "1", kind: "thought", text: "First thought", running: false },
      { id: "2", kind: "view", path: "src/shared/wire.ts", found: true, running: false },
      {
        id: "3",
        kind: "command",
        command: "Grep image|upload",
        exit: 0,
        timedOut: false,
        output: "hit 1",
        running: false
      },
      {
        id: "4",
        kind: "command",
        command: "Glob **/*composer*",
        exit: 0,
        timedOut: false,
        output: "Composer.ts",
        running: false
      },
      {
        id: "5",
        kind: "command",
        command: "Edit src/shared/wire.ts",
        exit: 0,
        timedOut: false,
        output: "@@ -1,1 +1,2 @@\n-old\n+new1\n+new2\n",
        running: false
      },
      { id: "6", kind: "said", text: "Checking build next.", running: false },
      { id: "7", kind: "thought", text: "Second thought", running: false },
      {
        id: "8",
        kind: "command",
        command: "pnpm test",
        exit: 1,
        timedOut: false,
        output: "1 failed",
        durationMs: 12_000,
        running: false
      }
    ]

    const editRow = classifyActivityItem(items[4]!)
    assert.strictEqual(editRow.category, "edit")
    assert.strictEqual(editRow.verb, "Edited")
    assert.strictEqual(editRow.target, "wire.ts")
    assert.strictEqual(editRow.path, "src/shared/wire.ts")
    assert.strictEqual(editRow.call, "")
    assert.strictEqual(editRow.diffAdded, 2)
    assert.strictEqual(editRow.diffRemoved, 1)

    const grepRow = classifyActivityItem(items[2]!)
    assert.strictEqual(grepRow.category, "search")
    assert.strictEqual(grepRow.verb, "Searched")
    assert.strictEqual(grepRow.target, "image|upload")

    const globRow = classifyActivityItem(items[3]!)
    assert.strictEqual(globRow.category, "glob")
    assert.strictEqual(globRow.verb, "Found files")

    const cmdRow = classifyActivityItem(items[7]!)
    assert.strictEqual(cmdRow.category, "exec")
    assert.strictEqual(cmdRow.verb, "Ran")
    assert.strictEqual(cmdRow.failed, true)
    assert.strictEqual(cmdRow.timedLabel, "12s")

    // Live summary includes thoughts and skips interim `said` rows
    assert.strictEqual(
      formatActivitySummary(items, { live: true }),
      "Thought 2 times · ran 1 command · edited 1 file · read 1 file · searched 2 times · 1 failed"
    )
    // Settled summary with duration uses "Worked for Ns" and drops redundant thoughts count
    assert.strictEqual(
      formatActivitySummary(items, { live: false, workedSeconds: 42 }),
      "Worked for 42s · ran 1 command · edited 1 file · read 1 file · searched 2 times · 1 failed"
    )
    // Thought-only settled summary with duration
    assert.strictEqual(
      formatActivitySummary([items[0]!], { live: false, workedSeconds: 7 }),
      "Worked for 7s"
    )
  })

  it.effect("renders interleaved thoughts and tools in DOM order, folds long thoughts/outputs, expands diffs, and auto-collapses when done", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
      const longThought = Array.from({ length: 9 }, (_, i) => `Thought line ${i + 1}`).join("\n")
      const longOutput = Array.from({ length: 12 }, (_, i) => `out-line-${i + 1}`).join("\n")
      const editDiff = "@@ -1,1 +1,2 @@\n-oldLine\n+newLineA\n+newLineB\n"

      const liveItems: ReadonlyArray<ActivityItem> = [
        { id: "th-1", kind: "thought", text: longThought, running: false },
        { id: "rd-1", kind: "view", path: "src/server/SessionHub.ts", found: true, running: false },
        { id: "sd-1", kind: "said", text: "Updating wire schema now.", running: false },
        {
          id: "ed-1",
          kind: "command",
          command: "Edit src/shared/wire.ts",
          exit: 0,
          timedOut: false,
          output: editDiff,
          running: false
        },
        { id: "th-2", kind: "thought", text: "Verifying test output now.", running: false },
        {
          id: "cmd-1",
          kind: "command",
          command: "seq 12",
          exit: 0,
          timedOut: false,
          output: longOutput,
          durationMs: 2000,
          running: false
        },
        {
          id: "cmd-2",
          kind: "command",
          command: "pnpm verify",
          exit: null,
          timedOut: false,
          output: "",
          running: true
        }
      ]

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.concat(
            Stream.succeed(
              baseSnapshot({
                seq: 1,
                status: "running",
                messages: [
                  {
                    id: "m1",
                    role: "user",
                    turn: 1,
                    thinking: "",
                    text: "Interleave tools and thinking",
                    tools: [],
                    ending: null,
                    streaming: false
                  },
                  {
                    id: "m2",
                    role: "assistant",
                    turn: 1,
                    thinking: `${longThought}\nVerifying test output now.`,
                    text: "",
                    tools: [],
                    activity: [...liveItems],
                    startedAtMs: 1_700_000_000_000,
                    ending: null,
                    streaming: true
                  }
                ]
              })
            ),
            Stream.fromPubSub(pubsub)
          )
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // 1. The rail names its steps for assistive technology. Its running step is the status.
        yield* play
          .expect(Locator.testId("act-rail"))
          .toHaveAttribute(
            "aria-label",
            "Thought 2 times · ran 2 commands · edited 1 file · read 1 file"
          )
        yield* play.expect(Locator.testId("working-row")).toBeAbsent()

        // 2. Verify strict chronological interleaving order of the rail steps
        const treeEl = play.root.get(Locator.testId("act-rail"))
        const orderedIds: Array<string> = []
        const walkRows = (node: TestHost.TestNode) => {
          if (node._tag !== "Element") return
          const id = node.attrs["data-testid"] ?? ""
          if (id.startsWith("act-rail-step-")) orderedIds.push(id)
          for (const child of node.children) walkRows(child)
        }
        walkRows(treeEl)
        assert.deepStrictEqual(orderedIds, [
          "act-rail-step-th-1",
          "act-rail-step-rd-1",
          "act-rail-step-sd-1",
          "act-rail-step-ed-1",
          "act-rail-step-th-2",
          "act-rail-step-cmd-1",
          "act-rail-step-cmd-2"
        ])
        // Each step is a ring and a 2-word title. Details stay closed until asked for.
        yield* play.expect(Locator.testId("act-rail-title-ed-1")).toHaveText("Edited file")
        yield* play.expect(Locator.testId("act-rail-summary-ed-1")).toHaveText("wire.ts (+2 −1)")
        yield* play.expect(Locator.testId("act-thought-th-1")).toBeAbsent()
        yield* play.expect(Locator.testId("act-tool-ed-1")).toBeAbsent()

        // 3. Long settled thought folds with "Show all 9 lines" and toggles cleanly
        yield* play.click(Locator.testId("act-rail-head-th-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("act-thought-fold-th-1")).toHaveText("Show all 9 lines")
        yield* play.click(Locator.testId("act-thought-fold-th-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("act-thought-fold-th-1")).toHaveText("Show fewer lines")

        // 4. The edit step opens to "Edited" + basename + diff counts and the inline DiffView
        yield* play.click(Locator.testId("act-rail-head-ed-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("act-tool-ed-1")).toExist()
        yield* play.expect(Locator.text("wire.ts")).toExist()
        yield* play.expect(Locator.text("+2")).toExist()
        yield* play.expect(Locator.text("−1")).toExist()
        yield* play.expect(Locator.testId("act-tool-diff-ed-1")).toExist()
        yield* play.expect(Locator.text("+newLineB")).toExist()

        // 5. Command with >10 lines of output folds at 10 lines with "Show all 12 lines"
        yield* play.click(Locator.testId("act-rail-head-cmd-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.text("out-line-10")).toExist()
        yield* play.expect(Locator.text("out-line-12")).toBeAbsent()
        yield* play.expect(Locator.testId("act-output-fold-cmd-1")).toHaveText("Show all 12 lines")
        yield* play.click(Locator.testId("act-output-fold-cmd-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.text("out-line-12")).toExist()
        yield* play.expect(Locator.testId("act-output-fold-cmd-1")).toHaveText("Show fewer lines")

        // 6. Turn finishes -> activity group auto-collapses to "Worked for 14s · ..."
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            seq: 2,
            status: "ready",
            messages: [
              {
                id: "m1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Interleave tools and thinking",
                tools: [],
                ending: null,
                streaming: false
              },
              {
                id: "m2",
                role: "assistant",
                turn: 1,
                thinking: `${longThought}\nVerifying test output now.`,
                text: "All done and verified.",
                tools: [],
                activity: liveItems.map((it) => ({ ...it, running: false })),
                durationMs: 14_000,
                ending: "finished",
                streaming: false
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")

        yield* play
          .expect(Locator.testId("act-rail"))
          .toHaveAttribute(
            "aria-label",
            "Worked for 14s · ran 2 commands · edited 1 file · read 1 file"
          )
        yield* play.expect(Locator.text("All done and verified.")).toExist()

        // 7. A step the person opened stays open after the turn, and closes on a press
        yield* play.expect(Locator.testId("act-tool-ed-1")).toExist()
        yield* play.click(Locator.testId("act-rail-head-ed-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("act-tool-ed-1")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("renders interleaved ActivityGroup on SSR and hydrates with zero mismatch", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.succeed(
            baseSnapshot({
              seq: 5,
              status: "running",
              messages: [
                {
                  id: "m1",
                  role: "user",
                  turn: 1,
                  thinking: "",
                  text: "Inspect and edit",
                  tools: [],
                  ending: null,
                  streaming: false
                },
                {
                  id: "m2",
                  role: "assistant",
                  turn: 1,
                  thinking: "First thought. Second thought.",
                  text: "",
                  tools: [],
                  activity: [
                    { id: "s-t1", kind: "thought", text: "First thought.", running: false },
                    { id: "s-v1", kind: "view", path: "src/shared/wire.ts", found: true, running: false },
                    { id: "s-t2", kind: "thought", text: "Second thought.", running: true }
                  ],
                  ending: null,
                  streaming: true
                }
              ]
            })
          )
        )
      )
      const res = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(ssrLayer))
      const idxT1 = res.html.indexOf("act-rail-step-s-t1")
      const idxV1 = res.html.indexOf("act-rail-step-s-v1")
      const idxT2 = res.html.indexOf("act-rail-step-s-t2")
      assert.isTrue(idxT1 > 0 && idxV1 > idxT1 && idxT2 > idxV1)
      assert.include(res.adopted, "/App")
    }))

  it("formats under-message tok/s and TTFT identically to Desktop and preserves per-turn stats on fold", () => {
    assert.strictEqual(
      formatTurnInfoText({
        modelLabel: "Inkling 2 Mini",
        stats: { ttftMs: 340, decodeMs: 2000, outputTokens: 84 }
      }),
      "Inkling 2 Mini · 42.0 tok/s · 340ms TTFT"
    )
    assert.strictEqual(
      formatTurnInfoText({
        modelLabel: "Inkling 2 Mini",
        stats: { ttftMs: 1240, decodeMs: 1000, outputTokens: 16 }
      }),
      "Inkling 2 Mini · 16.0 tok/s · 1.2s TTFT"
    )
    assert.strictEqual(
      formatTurnInfoText({
        modelLabel: "gemini-4-neon",
        stats: { ttftMs: 2533, decodeMs: 1000, outputTokens: 186 }
      }),
      "gemini-4-neon · 186.0 tok/s · 2.5s TTFT"
    )

    const turn1 = "trn_00000000000000000000000000000001"
    const turn2 = "trn_00000000000000000000000000000002"
    const snap = foldCloudEventsToSnapshot("conv-stats", null, [
      makeCloudEvent(1, 1, "user_message", { turn: turn1, text: "First" }),
      makeCloudEvent(2, 2, "text_delta", { turn: turn1, text: "Reply 1", model: "google/gemini-4-neon" }),
      makeCloudEvent(3, 3, "usage", {
        turn: turn1,
        usage: { input: 10, output: 84, cacheRead: 0, cacheWrite: 0, reasoning: 0, ttftMs: 340, decodeMs: 2000 }
      }),
      makeCloudEvent(4, 4, "completed", { turn: turn1, text: "Reply 1", stopReason: "finished" }),
      makeCloudEvent(5, 5, "user_message", { turn: turn2, text: "Second" }),
      makeCloudEvent(6, 6, "text_delta", { turn: turn2, text: "Reply 2", model: "google/gemini-4-carbon" }),
      makeCloudEvent(7, 7, "usage", {
        turn: turn2,
        usage: { input: 20, output: 16, cacheRead: 0, cacheWrite: 0, reasoning: 0, ttftMs: 1240, decodeMs: 1000 }
      }),
      makeCloudEvent(8, 8, "completed", { turn: turn2, text: "Reply 2", stopReason: "finished" })
    ])

    const assistants = snap.messages.filter((m) => m.role === "assistant")
    assert.strictEqual(assistants.length, 2)
    assert.strictEqual(assistants[0]!.model, "google/gemini-4-neon")
    assert.deepStrictEqual(assistants[0]!.stats, { ttftMs: 340, decodeMs: 2000, outputTokens: 84 })
    assert.strictEqual(assistants[1]!.model, "google/gemini-4-carbon")
    assert.deepStrictEqual(assistants[1]!.stats, { ttftMs: 1240, decodeMs: 1000, outputTokens: 16 })
  })

  it("decodes, folds, and renders truthful warmup phase labels instead of falsely showing Thinking…", () => {
    const parsed = parseWorkerLine(
      JSON.stringify({
        kind: "phase",
        phase: "syncing_repos",
        label: "Syncing latest commits from GitHub…",
        detail: "openagents, openagents.com"
      })
    )
    assert.deepStrictEqual(parsed, {
      kind: "phase",
      phase: "syncing_repos",
      label: "Syncing latest commits from GitHub…",
      detail: "openagents, openagents.com"
    })

    const cloudInput = workerEventToCloudEventInput(parsed!, 1_700_000_005_000)
    assert.deepStrictEqual(cloudInput, {
      kind: "started",
      text: "Syncing latest commits from GitHub…",
      toolArgs: "openagents, openagents.com",
      stopReason: `${CLOUD_PHASE_STOP_REASON_PREFIX}syncing_repos`,
      createdAtMs: 1_700_000_005_000
    })

    const t0 = 1_700_000_000_000
    const afterUser = foldCloudEventsToSnapshot("conv-warmup", null, [
      makeCloudEvent(1, 1, "user_message", { text: "Check warmup", createdAtMs: t0 })
    ])
    assert.strictEqual(afterUser.status, "running")
    assert.strictEqual(afterUser.phase, "Starting sandbox…")
    assert.strictEqual(afterUser.phaseDetail, null)

    const afterClone = foldCloudEventsToSnapshot("conv-warmup", null, [
      makeCloudEvent(1, 1, "user_message", { text: "Check warmup", createdAtMs: t0 }),
      makeCloudEvent(2, 2, "started", { createdAtMs: t0 + 100 }),
      makeCloudEvent(3, 3, "started", {
        text: "Cloning repositories…",
        toolArgs: "openagents, openagents.com",
        stopReason: "phase:cloning_repos",
        createdAtMs: t0 + 150
      })
    ])
    assert.strictEqual(afterClone.phase, "Cloning repositories…")
    assert.strictEqual(afterClone.phaseDetail, "openagents, openagents.com")
    assert.strictEqual(afterClone.messages.length, 2)
    assert.strictEqual(afterClone.messages[1]!.streaming, true)

    const afterSync = foldCloudEventsToSnapshot("conv-warmup", null, [
      makeCloudEvent(1, 1, "user_message", { text: "Check warmup", createdAtMs: t0 }),
      makeCloudEvent(2, 2, "started", { createdAtMs: t0 + 100 }),
      makeCloudEvent(3, 3, "started", {
        text: "Cloning repositories…",
        toolArgs: "openagents, openagents.com",
        stopReason: "phase:cloning_repos",
        createdAtMs: t0 + 150
      }),
      makeCloudEvent(4, 4, "started", {
        text: "Syncing latest commits from GitHub…",
        toolArgs: "openagents, openagents.com",
        stopReason: "phase:syncing_repos",
        createdAtMs: t0 + 2500
      })
    ])
    assert.strictEqual(afterSync.phase, "Syncing latest commits from GitHub…")
    assert.strictEqual(afterSync.phaseDetail, "openagents, openagents.com")

    const afterWorkerEcho = foldCloudEventsToSnapshot("conv-warmup", null, [
      makeCloudEvent(1, 1, "user_message", { text: "Check warmup", createdAtMs: t0 }),
      makeCloudEvent(2, 2, "started", { createdAtMs: t0 + 100 }),
      makeCloudEvent(3, 3, "started", {
        text: "Waiting for model…",
        toolArgs: "gemini-4-neon",
        stopReason: "phase:waiting_for_model",
        createdAtMs: t0 + 6000
      }),
      // oa-worker emits its own `{ kind: "turn" }` (folded to `started` with empty stopReason)
      // right after receiving MWW_TASK; must NOT regress "Waiting for model…" back to "Preparing sandbox…".
      makeCloudEvent(4, 4, "started", { text: "", stopReason: "", createdAtMs: t0 + 6005 })
    ])
    assert.strictEqual(afterWorkerEcho.phase, "Waiting for model…")
    assert.strictEqual(afterWorkerEcho.phaseDetail, "gemini-4-neon")

    const afterThought = foldCloudEventsToSnapshot("conv-warmup", null, [
      makeCloudEvent(1, 1, "user_message", { text: "Check warmup", createdAtMs: t0 }),
      makeCloudEvent(2, 2, "started", { createdAtMs: t0 + 100 }),
      makeCloudEvent(3, 3, "started", {
        text: "Waiting for model…",
        toolArgs: "gemini-4-neon",
        stopReason: "phase:waiting_for_model",
        createdAtMs: t0 + 6000
      }),
      makeCloudEvent(4, 4, "started", { text: "", stopReason: "", createdAtMs: t0 + 6005 }),
      makeCloudEvent(5, 5, "thinking_delta", { text: "Now genuinely reasoning", createdAtMs: t0 + 8500 })
    ])
    assert.strictEqual(afterThought.phase, null)
    assert.strictEqual(afterThought.phaseDetail, null)
  })

  it.effect("renders real warmup phase + detail in WorkingRow and only switches to Thinking… once reasoning arrives", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/warmup-ui" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.concat(
            Stream.succeed(
              baseSnapshot({
                sessionId: "warmup-ui",
                seq: 1,
                status: "running",
                phase: "Starting sandbox…",
                phaseDetail: null,
                messages: [
                  {
                    id: "m1",
                    role: "user",
                    turn: 1,
                    thinking: "",
                    text: "Run diagnostics",
                    tools: [],
                    ending: null,
                    streaming: false
                  }
                ]
              })
            ),
            Stream.fromPubSub(pubsub)
          )
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // Immediately after user_message (before started), shows Starting sandbox…, NOT Thinking…
        yield* play.expect(Locator.text("Starting sandbox")).toExist()
        yield* play.expect(Locator.text("Thinking")).toBeAbsent()

        // Sandbox enters repo sync phase -> displays exact phase + repo detail
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            sessionId: "warmup-ui",
            seq: 2,
            status: "running",
            phase: "Syncing latest commits from GitHub…",
            phaseDetail: "openagents, openagents.com",
            messages: [
              {
                id: "m1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Run diagnostics",
                tools: [],
                ending: null,
                streaming: false
              },
              {
                id: "m2",
                role: "assistant",
                turn: 1,
                thinking: "",
                text: "",
                tools: [],
                activity: [],
                ending: null,
                streaming: true
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")
        // The line is one plain word; the phase and its detail are the tooltip.
        yield* play.expect(Locator.text("Syncing")).toExist()
        yield* play
          .expect(Locator.testId("working-row"))
          .toHaveAttribute("title", "Syncing · Syncing latest commits from GitHub · openagents, openagents.com")
        yield* play.expect(Locator.text("Thinking")).toBeAbsent()

        // First real thought delta arrives -> phase clears and UI truthfully switches to Thinking…
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            sessionId: "warmup-ui",
            seq: 3,
            status: "running",
            phase: null,
            phaseDetail: null,
            messages: [
              {
                id: "m1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Run diagnostics",
                tools: [],
                ending: null,
                streaming: false
              },
              {
                id: "m2",
                role: "assistant",
                turn: 1,
                thinking: "Inspecting logs now.",
                text: "",
                tools: [],
                activity: [
                  { id: "t1", kind: "thought", text: "Inspecting logs now.", running: true }
                ],
                ending: null,
                streaming: true
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")
        // The running thought is a step on the rail, so the working row steps back.
        yield* play.expect(Locator.testId("act-rail-title-t1")).toHaveText("Thinking")
        yield* play.expect(Locator.testId("act-rail-summary-t1")).toHaveText("Inspecting logs now.")
        yield* play.expect(Locator.testId("act-rail-step-t1")).toHaveAttribute("data-state", "running")
        yield* play.expect(Locator.testId("working-row")).toBeAbsent()
        yield* play.expect(Locator.text("Syncing")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("compacts consecutive completed tool calls while keeping thoughts, running, and failed rows expanded", () =>
    Effect.gen(function*() {
      const items: ReadonlyArray<ActivityItem> = [
        { id: "th-1", kind: "thought", text: "Checking layout files.", running: false },
        { id: "r-1", kind: "view", path: "src/client/BareApp.ts", found: true, running: false },
        { id: "r-2", kind: "view", path: "src/client/BareApp.ts", found: true, running: false },
        { id: "r-3", kind: "view", path: "src/styles/bare.css", found: true, running: false },
        { id: "e-1", kind: "command", command: "Edit src/client/BareApp.ts", exit: 0, output: "@@ -1,1 +1,2 @@\n-a\n+b\n+c", running: false },
        { id: "e-2", kind: "command", command: "Edit src/client/BareApp.ts", exit: 0, output: "@@ -4,1 +4,1 @@\n-x\n+y", running: false },
        { id: "c-fail", kind: "command", command: "pnpm test", exit: 1, output: "failed", running: false },
        { id: "r-live", kind: "view", path: "src/client/App.ts", running: true }
      ]

      const grouped = groupActivityItems(items)
      assert.strictEqual(grouped.length, 5)
      assert.strictEqual(grouped[0]?.kind, "single")
      assert.strictEqual(grouped[1]?.kind, "batch")
      if (grouped[1]?.kind === "batch") {
        assert.strictEqual(grouped[1].bucket, "read")
        assert.strictEqual(grouped[1].items.length, 3)
      }
      assert.strictEqual(grouped[2]?.kind, "batch")
      if (grouped[2]?.kind === "batch") {
        assert.strictEqual(grouped[2].bucket, "edit")
        assert.strictEqual(grouped[2].items.length, 2)
      }
      assert.strictEqual(grouped[3]?.kind, "single")
      assert.strictEqual(grouped[4]?.kind, "single")

      const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() => Stream.fromPubSub(pubsub))
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            seq: 1,
            status: "running",
            messages: [
              {
                id: "m1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Compact tool runs",
                tools: [],
                ending: null,
                streaming: false
              },
              {
                id: "m2",
                role: "assistant",
                turn: 1,
                thinking: "Checking layout files.",
                text: "",
                tools: [],
                activity: items,
                ending: null,
                streaming: true
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")

        // Thought, failed command and running read keep their own steps; read & edit runs compact
        // with counts + inline 1-line summaries right on the collapsed rail row
        yield* play.expect(Locator.testId("act-rail-title-th-1")).toHaveText("Thought")
        yield* play.expect(Locator.testId("act-rail-summary-th-1")).toHaveText("Checking layout files.")
        yield* play.expect(Locator.testId("act-rail-title-r-1")).toHaveText("Read 3 files")
        yield* play.expect(Locator.testId("act-rail-summary-r-1")).toHaveText("BareApp.ts, bare.css (3×)")
        yield* play.expect(Locator.testId("act-rail-title-e-1")).toHaveText("Edited 2 files")
        yield* play
          .expect(Locator.testId("act-rail-step-c-fail"))
          .toHaveAttribute("data-state", "failed")
        yield* play
          .expect(Locator.testId("act-rail-step-r-live"))
          .toHaveAttribute("data-state", "running")

        // Clicking the compacted read step once expands directly into every read row (no double-nesting)
        yield* play.expect(Locator.testId("act-tool-r-2")).toBeAbsent()
        yield* play.click(Locator.testId("act-rail-head-r-1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("act-batch-children-r-1")).toExist()
        yield* play.expect(Locator.testId("act-tool-r-2")).toExist()

        // Verify 4-command batch title & human-readable summary ("Ran 4 commands" + what it did)
        const fourCmds: ReadonlyArray<ActivityItem> = [
          {
            id: "mc-1",
            kind: "command",
            command: `oa-mcp call openagents.drive.list_files '{"mount_id":"mnt_123"}'`,
            exit: 0,
            running: false
          },
          {
            id: "mc-2",
            kind: "command",
            command: `oa-mcp call openagents.drive.read_file '{"file_id":"f1"}'`,
            exit: 0,
            running: false
          },
          {
            id: "mc-3",
            kind: "command",
            command: `oa-mcp call openagents.projects.list '{}'`,
            exit: 0,
            running: false
          },
          {
            id: "mc-4",
            kind: "command",
            command: `oa-mcp call openagents.library.add '{"title":"Summary"}'`,
            exit: 0,
            running: false
          }
        ]
        const groupedFour = groupActivityItems(fourCmds)
        assert.strictEqual(groupedFour.length, 1)
        assert.strictEqual(activityStepTitle(groupedFour[0]!), "Ran 4 commands")
        assert.strictEqual(
          activityStepSummary(groupedFour[0]!),
          "List Drive files, Read Drive file, +2 more"
        )
        assert.strictEqual(
          humanizeToolCommand(`oa-mcp call openagents.drive.list_files '{"mount_id":"mnt_1"}'`),
          "List Drive files"
        )
        assert.strictEqual(
          summarizeThoughtLine("**Checking Drive mount**\n\nListing files in Tech Requests."),
          "Checking Drive mount"
        )
      }).pipe(Effect.provide(testLayer))
    }))

  it("classifies subagent rows, counts them separately from commands, and never batch-compacts them", () => {
    const items: ReadonlyArray<ActivityItem> = [
      { id: "th-1", kind: "thought", text: "Setting up worktrees", running: false },
      { id: "cmd-1", kind: "command", command: "git worktree add ../wt1", exit: 0, running: false },
      { id: "th-2", kind: "thought", text: "Launching wave 1", running: false },
      {
        id: "sub-1",
        kind: "subagent",
        subagentId: "ses_14194",
        agent: "general",
        description: "Implement #14194 probe-hw",
        directory: "/tmp/worktree/psionic-14194-probe-hw",
        status: "running",
        running: true,
        toolCount: 4,
        currentAction: "Reading inkling-metal.c"
      },
      {
        id: "sub-2",
        kind: "subagent",
        subagentId: "ses_14195",
        agent: "general",
        description: "Implement #14195 node-store",
        status: "completed",
        running: false,
        toolCount: 9,
        durationMs: 12_000
      },
      {
        id: "sub-3",
        kind: "command",
        command: "subagent Implement #14196 legacy row",
        output: "The subagent is working in the background (sessionID: ses_14196).",
        exit: 0,
        running: false
      }
    ]

    const r1 = classifyActivityItem(items[3]!)
    assert.strictEqual(r1.category, "subagent")
    assert.strictEqual(r1.verb, "Running subagent")
    assert.strictEqual(r1.target, "General · Implement #14194 probe-hw")
    assert.strictEqual(r1.subagentWorktree, "psionic-14194-probe-hw")
    assert.strictEqual(r1.subagentToolCount, 4)
    assert.strictEqual(r1.statusTag, "Reading inkling-metal.c")

    const r2 = classifyActivityItem(items[4]!)
    assert.strictEqual(r2.category, "subagent")
    assert.strictEqual(r2.verb, "Ran a subagent")
    assert.strictEqual(r2.timedLabel, "12s")

    const r3 = classifyActivityItem(items[5]!)
    assert.strictEqual(r3.category, "subagent")
    assert.strictEqual(r3.subagentId, "ses_14196")

    assert.strictEqual(
      formatActivitySummary(items, { live: true }),
      "Thought 2 times · ran 1 command · ran 3 subagents"
    )

    // Consecutive subagents must remain individual clickable rows (never compacted into a batch)
    const grouped = groupActivityItems(items)
    assert.strictEqual(grouped.every((g) => g.kind === "single"), true)
  })
})
