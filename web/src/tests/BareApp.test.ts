// @vitest-environment happy-dom
import { HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  BareApp,
  BareMsg,
  dispatchBareWorkerEvent,
  InterruptBareTurn,
  PickBareCwd,
  postNativeMessage,
  resetBareNativeBridgeForTests,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  SetBareCwd,
  SubmitBarePrompt
} from "../client/BareApp.ts"
import {
  advanceAssistantTextScan,
  ASSISTANT_DELIVERY_THROTTLE_MS,
  ASSISTANT_IDLE_FLUSH_MS,
  EMPTY_ASSISTANT_TEXT_SCAN,
  readyAssistantBoundary,
  splitBufferedAssistantText,
  splitMarkdownBlocks,
  STREAM_FADE_SETTLE_MS
} from "../ui/streamingMarkdown.ts"
import { formatWorkingDirLabel, formatWorkingDirPath } from "../ui/WorkingDirPicker.ts"

const makeBareTestLayer = (
  submitted: Array<string>,
  opts?: {
    readonly onPickCwd?: () => void
    readonly onSetCwd?: (path: string) => void
  }
) =>
  Layer.mergeAll(
    TestHost.layer(),
    SubmitBarePrompt.toLayer(({ text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        return BareMsg.SubmitAck({ accepted: text.trim().length > 0 })
      })
    ),
    InterruptBareTurn.toLayer(() => Effect.void),
    PickBareCwd.toLayer(() =>
      Effect.sync(() => {
        opts?.onPickCwd?.()
      })
    ),
    SetBareCwd.toLayer(({ path }) =>
      Effect.sync(() => {
        opts?.onSetCwd?.(path)
      })
    ),
    ScheduleBareStreamFlush.layer,
    ScheduleBareFadeSettle.layer
  )

describe("streamingMarkdown (paragraph-buffered delivery & block splitting)", () => {
  it("keeps code fences, nested list fences, and inline triple-backticks intact", () => {
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n```ts\nx()\n\n"), {
      ready: "Intro\n\n",
      rest: "```ts\nx()\n\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("```ts\nx()\n```\nrest"), {
      ready: "```ts\nx()\n```\n",
      rest: "rest"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("```a``` is inline.\n\n```\ncode\n\nmore\n"), {
      ready: "```a``` is inline.\n\n",
      rest: "```\ncode\n\nmore\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  y()"), {
      ready: "Intro\n\n",
      rest: "- ```ts\n  x()\n\n  y()"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  ```\nrest"), {
      ready: "Intro\n\n- ```ts\n  x()\n\n  ```\n",
      rest: "rest"
    })
  })

  it("holds section headings until body content reaches a boundary and splits tight lists", () => {
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n## Results\n\n"), {
      ready: "Intro\n\n",
      rest: "## Results\n\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("**Results**\n\nBody\n\nNext"), {
      ready: "**Results**\n\nBody\n\n",
      rest: "Next"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Steps:\n\n- one\n- tw"), {
      ready: "Steps:\n\n- one\n",
      rest: "- tw"
    })
  })

  it("scans incrementally across appended chunks", () => {
    const s1 = advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, "First\n\n```ts\nconst a = 1;\n")
    assert.strictEqual(readyAssistantBoundary(s1), "First\n\n".length)
    const s2 = advanceAssistantTextScan(s1, "First\n\n```ts\nconst a = 1;\n```\nNext")
    assert.strictEqual(readyAssistantBoundary(s2), "First\n\n```ts\nconst a = 1;\n```\n".length)
  })

  it("splits closed markdown blocks while falling back to whole document for spanning syntax", () => {
    assert.deepStrictEqual(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf"), [
      "a\n\n",
      "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
      "f"
    ])
    assert.deepStrictEqual(splitMarkdownBlocks("## Step 1: Install\n\nNext paragraph."), [
      "## Step 1: Install\n\n",
      "Next paragraph."
    ])
    assert.strictEqual(splitMarkdownBlocks("[ref]\n\n[ref]: /later"), null)
    assert.strictEqual(splitMarkdownBlocks("a[^x]\n\n[^x]: note"), null)
    assert.strictEqual(splitMarkdownBlocks("$$\na\n\nb\n$$"), null)
    assert.strictEqual(splitMarkdownBlocks("# Setup\n\n# Setup\n"), null)
  })
})

describe("BareApp (bare Coax + @effect/ui Neon chat & tool calls)", () => {
  it.effect("streams Neon thoughts, tool calls with expandable output, file reads, and replies", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const testLayer = makeBareTestLayer(submitted)

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BareApp, {})
        yield* play.expect(Locator.testId("bare-input")).toExist()
        yield* play.expect(Locator.testId("bare-input")).toHaveAttribute(
          "placeholder",
          "Message OpenAgents"
        )
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")

        // Type prompt and submit
        yield* play.type(Locator.testId("bare-input"), "Check git status")
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", false)
        yield* play.click(Locator.testId("bare-submit"))

        assert.deepStrictEqual(submitted, ["Check git status"])
        yield* play.expect(Locator.testId("bare-input")).toHaveValue("")
        yield* play.expect(Locator.text("Check git status")).toExist()
        yield* play.expect(Locator.testId("bare-stop")).toExist()

        // Stream thought, running tool call, completed tool output, file view, and final reply
        dispatchBareWorkerEvent({ kind: "thought", text: "Checking repository status." }, 1000)
        yield* play.expect(Locator.testId("ai-activity-group")).toExist()
        yield* play.expect(Locator.text("Checking repository status.")).toExist()
        yield* play.expect(Locator.testId("working-row")).toExist()

        dispatchBareWorkerEvent({ kind: "ask", command: "git status --short", ticket: 1 }, 1010)
        yield* play.expect(Locator.text("Running")).toExist()
        yield* play.expect(Locator.text("git status --short")).toExist()

        dispatchBareWorkerEvent(
          {
            kind: "command",
            command: "git status --short",
            exit: 0,
            timed_out: false,
            output: "M apps/desktop/main.swift"
          },
          2200
        )
        yield* play.expect(Locator.text("Ran")).toExist()

        // Click the Desktop activity tool row trigger to expand its output
        yield* play.click(Locator.text("git status --short"))
        yield* play.expect(Locator.text("M apps/desktop/main.swift")).toExist()

        dispatchBareWorkerEvent({ kind: "view", path: "apps/desktop/core.coax", found: true }, 2300)
        yield* play.expect(Locator.text("core.coax")).toExist()

        dispatchBareWorkerEvent({ kind: "reply", text: "One modified file: `main.swift`." }, 2400)
        dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 4000)

        yield* play.expect(Locator.text("One modified file:")).toExist()
        yield* play.expect(Locator.testId("bare-submit")).toExist()
        yield* play.expect(Locator.testId("working-row")).toBeAbsent()
        // Activity group auto-collapses to the Desktop summary with elapsed time once finished
        yield* play.expect(Locator.testId("ai-activity-summary")).toHaveText(
          "Worked for 3s · ran 1 command · read 1 file"
        )

        // Final flushed reply keeps data-streaming during the settle window so the fade finishes,
        // then clears data-streaming once settled.
        const streamingReply = Locator.inside(
          Locator.testId("bare-reply"),
          Locator.attr("data-streaming", "")
        )
        yield* play.expect(streamingReply).toExist()

        yield* TestClock.adjust(`${STREAM_FADE_SETTLE_MS} millis`)
        yield* TestHost.settle
        yield* play.expect(streamingReply).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    })
  )

  it.effect(
    "buffers partial paragraphs, paces at 400ms, preserves existing block nodes, and idle-flushes at 800ms",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          yield* play.type(Locator.testId("bare-input"), "Explain streaming")
          yield* play.click(Locator.testId("bare-submit"))

          const streamingReply = Locator.inside(
            Locator.testId("bare-reply"),
            Locator.attr("data-streaming", "")
          )
          const replyParagraphs = Locator.inside(Locator.testId("bare-reply"), Locator.tag("p"))

          // Partial first paragraph stays buffered until a block boundary or idle flush.
          dispatchBareWorkerEvent({ kind: "reply", text: "First paragraph" }, 0)
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-reply")).toBeAbsent()

          // Blank line releases paragraph 1 immediately while keeping paragraph 2 buffered.
          dispatchBareWorkerEvent({ kind: "reply", text: " done.\n\nSecond paragraph" }, 50)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toExist()
          const paragraphsAfterFirst = play.root.all(replyParagraphs)
          assert.strictEqual(paragraphsAfterFirst.length, 1)
          const firstParagraphNode = paragraphsAfterFirst[0]!
          assert.strictEqual(Locator.textOf(firstParagraphNode), "First paragraph done.")

          // Within the 400ms delivery throttle, a completed second paragraph stays buffered.
          dispatchBareWorkerEvent(
            { kind: "reply", text: " finished.\n\nThird partial" },
            50 + ASSISTANT_DELIVERY_THROTTLE_MS - 100
          )
          yield* TestHost.settle
          assert.strictEqual(play.root.all(replyParagraphs).length, 1)

          // Once 400ms has elapsed since the previous delivery, paragraph 2 lands while paragraph 1
          // reuses the exact same DOM node (so @starting-style only fades the newly inserted block).
          dispatchBareWorkerEvent(
            { kind: "reply", text: " still typing" },
            50 + ASSISTANT_DELIVERY_THROTTLE_MS
          )
          yield* TestHost.settle
          const paragraphsAfterSecond = play.root.all(replyParagraphs)
          assert.strictEqual(paragraphsAfterSecond.length, 2)
          assert.strictEqual(paragraphsAfterSecond[0], firstParagraphNode)
          assert.strictEqual(
            Locator.textOf(paragraphsAfterSecond[1]!),
            "Second paragraph finished."
          )

          // After 800ms of inactivity past the last chunk at t=450 (due at t=1250), the held
          // partial third paragraph flushes whole while earlier paragraph nodes stay intact.
          yield* TestClock.adjust(`${ASSISTANT_IDLE_FLUSH_MS} millis`)
          yield* TestHost.settle
          assert.strictEqual(play.root.all(replyParagraphs).length, 2)
          yield* TestClock.adjust(`${50 + ASSISTANT_DELIVERY_THROTTLE_MS} millis`)
          yield* TestHost.settle
          const paragraphsAfterIdle = play.root.all(replyParagraphs)
          assert.strictEqual(paragraphsAfterIdle.length, 3)
          assert.strictEqual(paragraphsAfterIdle[0], firstParagraphNode)
          assert.strictEqual(Locator.textOf(paragraphsAfterIdle[2]!), "Third partial still typing")

          // Turn completion keeps data-streaming during the settle window, then clears it cleanly.
          dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 2000)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toExist()
          yield* TestClock.adjust(`${STREAM_FADE_SETTLE_MS} millis`)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it("formats POSIX and Windows working directory labels and paths cleanly", () => {
    assert.strictEqual(formatWorkingDirLabel(""), "Choose folder")
    assert.strictEqual(formatWorkingDirLabel("/"), "/")
    assert.strictEqual(formatWorkingDirLabel("/Users/alice"), "~")
    assert.strictEqual(formatWorkingDirLabel("/home/alice"), "~")
    assert.strictEqual(formatWorkingDirLabel("/Users/alice/work/openagents"), "openagents")
    assert.strictEqual(formatWorkingDirLabel("/Users/alice/work/openagents/"), "openagents")
    assert.strictEqual(formatWorkingDirPath("/Users/alice"), "~")
    assert.strictEqual(formatWorkingDirPath("/home/alice/openagents"), "~/openagents")
    assert.strictEqual(formatWorkingDirPath("/Users/alice/work/openagents"), "~/work/openagents")
    assert.strictEqual(formatWorkingDirPath("/tmp/sandbox"), "/tmp/sandbox")
    assert.strictEqual(formatWorkingDirLabel("C:\\Users\\alice"), "~")
    assert.strictEqual(formatWorkingDirLabel("C:\\Users\\alice\\work\\openagents\\"), "openagents")
    assert.strictEqual(formatWorkingDirLabel("c:\\"), "C:\\")
    assert.strictEqual(formatWorkingDirPath("C:\\Users\\alice"), "~")
    assert.strictEqual(formatWorkingDirPath("C:\\Users\\alice\\work\\openagents"), "~/work/openagents")
    assert.strictEqual(formatWorkingDirPath("D:\\repos\\app"), "D:\\repos\\app")
  })

  it("bridges native messages across WebKit (macOS/Linux) and WebView2 (Windows)", () => {
    const win = window as unknown as Record<string, unknown>
    const prevWebkit = win["webkit"]
    const prevChrome = win["chrome"]
    const prevOverride = win["__oaDesktopPostMessage"]
    try {
      delete win["webkit"]
      delete win["chrome"]
      delete win["__oaDesktopPostMessage"]
      assert.strictEqual(postNativeMessage({ method: "getCwd" }), false)

      const wv2Sent: Array<unknown> = []
      win["chrome"] = { webview: { postMessage: (p: unknown) => wv2Sent.push(p) } }
      assert.strictEqual(postNativeMessage({ method: "getCwd" }), true)
      assert.deepStrictEqual(wv2Sent, [{ method: "getCwd" }])

      const wkSent: Array<unknown> = []
      win["webkit"] = { messageHandlers: { oaDesktop: { postMessage: (p: unknown) => wkSent.push(p) } } }
      assert.strictEqual(postNativeMessage({ method: "pickCwd" }), true)
      assert.deepStrictEqual(wkSent, [{ method: "pickCwd" }])
    } finally {
      if (prevWebkit === undefined) delete win["webkit"]
      else win["webkit"] = prevWebkit
      if (prevChrome === undefined) delete win["chrome"]
      else win["chrome"] = prevChrome
      if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
      else win["__oaDesktopPostMessage"] = prevOverride
    }
  })

  it.effect(
    "renders selectable working directory below the composer, switches recent dirs, and opens native folder picker",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const pickedCwdCalls: Array<string> = []
        let browseCount = 0
        const testLayer = makeBareTestLayer(submitted, {
          onPickCwd: () => {
            browseCount += 1
          },
          onSetCwd: (path) => {
            pickedCwdCalls.push(path)
          }
        })

        yield* Effect.gen(function* () {
          resetBareNativeBridgeForTests()
          const play = yield* HtmlPlay.make(BareApp, {})
          yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("Choose folder")

          dispatchBareWorkerEvent({
            kind: "cwd",
            cwd: "/Users/alice/work/openagents",
            recentCwds: ["/Users/alice/work/openagents", "/Users/alice/work/other-app"]
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("openagents")

          // Open upward menu, switch to a recent directory
          yield* play.click(Locator.testId("bare-cwd-trigger"))
          yield* play.expect(Locator.testId("working-dir-popup")).toExist()
          yield* play.click(Locator.text("other-app", { exact: true }))
          assert.deepStrictEqual(pickedCwdCalls, ["/Users/alice/work/other-app"])
          yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("other-app")

          // Open upward menu again and invoke native folder picker
          yield* play.click(Locator.testId("bare-cwd-trigger"))
          yield* play.click(Locator.testId("working-dir-browse"))
          assert.strictEqual(browseCount, 1)
          resetBareNativeBridgeForTests()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "hydrates saved working directory synchronously from document-start bootstrap without flashing empty state",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)
        try {
          resetBareNativeBridgeForTests()
          win["__oaBareInitialCwd"] = {
            kind: "cwd",
            cwd: "/home/alice/repos/openagents",
            recentCwds: ["/home/alice/repos/openagents", "/home/alice/repos/sidecar"]
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            // First render already shows the persisted directory before any async native message arrives.
            yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("openagents")
            yield* play.click(Locator.testId("bare-cwd-trigger"))
            yield* play.expect(Locator.text("sidecar", { exact: true })).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "replays pre-mount native cwd events and receives synchronous getCwd replies after subscribing",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)
        try {
          resetBareNativeBridgeForTests()
          // Case 1: Native pushed cwd before BareApp mounted / subscribed.
          dispatchBareWorkerEvent({
            kind: "cwd",
            cwd: "/Users/alice/work/persisted-early",
            recentCwds: ["/Users/alice/work/persisted-early"]
          })
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("persisted-early")
          }).pipe(Effect.provide(testLayer))

          // Case 2: Native replies synchronously to getCwd when the subscription attaches.
          resetBareNativeBridgeForTests()
          const posted: Array<unknown> = []
          win["__oaDesktopPostMessage"] = (payload: unknown) => {
            posted.push(payload)
            if (typeof payload === "object" && payload !== null && (payload as Record<string, unknown>)["method"] === "getCwd") {
              dispatchBareWorkerEvent({
                kind: "cwd",
                cwd: "C:\\Users\\alice\\work\\win-project",
                recentCwds: ["C:\\Users\\alice\\work\\win-project"]
              })
            }
          }
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle
            assert.ok(posted.some((p) => typeof p === "object" && p !== null && (p as Record<string, unknown>)["method"] === "getCwd"))
            yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("win-project")
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )
})
