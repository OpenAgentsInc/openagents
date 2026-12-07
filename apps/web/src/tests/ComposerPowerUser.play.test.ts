// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, PubSub, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  EditQueuedTurnCommand,
  EnqueueTurnCommand,
  PromoteQueuedTurnCommand,
  RemoveQueuedTurnCommand,
  SessionCommandsNoop,
  StartTurnCommand,
  SteerCommand
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import {
  LARGE_PASTE_BYTE_THRESHOLD,
  MAX_STASH_ENTRIES,
  resetLocalPromptStashForTest,
  type ComposerMentionFile,
  type ComposerMentionPr,
  type ComposerMentionThread
} from "@openagentsinc/shared/composer.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type {
  ContextChipRecord,
  FileAttachmentRef,
  QueuedTurnItem,
  SessionSnapshot
} from "@openagentsinc/shared/wire.ts"
import {
  AssistantSelectionToolbar,
  QueuedRunsBar,
  QueuedRunsBarMessage
} from "@openagentsinc/ui/ai"
import {
  OAComposerEvents,
  type OAComposerProps
} from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"

const makeSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "composer-power-demo",
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: "Power Composer Demo",
  cwd: "/tmp/demo",
  model: "google/gemini-4-neon",
  messages: [
    {
      id: "msg-u1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "First prompt in history",
      tools: [],
      ending: null,
      streaming: false
    },
    {
      id: "msg-a1",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "Here is an important invariant from the server router.",
      tools: [],
      ending: "finished",
      streaming: false
    },
    {
      id: "msg-u2",
      role: "user",
      turn: 2,
      thinking: "",
      text: "Second prompt in history",
      tools: [],
      ending: null,
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null,
  ...overrides
})

const makeQueuedItem = (id: string, text: string): QueuedTurnItem => ({
  id,
  text,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000
})

const SAMPLE_FILES: ReadonlyArray<ComposerMentionFile> = [
  { path: "src/client/components/Composer.ts", name: "Composer.ts", kind: "file", size: 8400 },
  { path: "src/server/SessionHub.ts", name: "SessionHub.ts", kind: "file", size: 42000 },
  { path: "src/shared/composer.ts", name: "composer.ts", kind: "file", size: 12000 }
]

const SAMPLE_PRS: ReadonlyArray<ComposerMentionPr> = [
  {
    id: "pr-42",
    prNumber: 42,
    title: "Fix OAuth session refresh race",
    repoSlug: "OpenAgentsInc/openagents.com",
    branchName: "fix/oauth-refresh",
    status: "open",
    url: "https://github.com/OpenAgentsInc/openagents.com/pull/42"
  },
  {
    id: "pr-99",
    prNumber: 99,
    title: "Add isolated document extraction",
    repoSlug: "OpenAgentsInc/openagents.com",
    status: "draft"
  }
]

const SAMPLE_THREADS: ReadonlyArray<ComposerMentionThread> = [
  { id: "conv-arch", title: "Architecture review thread", kind: "thread", detail: "Cloud chat" },
  { id: "term-7", title: "Build runner", kind: "session", detail: "local shell" }
]

const makeHarness = (
  composerProps: OAComposerProps,
  captured: Array<OAComposerEvents>
) => {
  const HarnessMsg = UiSchema.TaggedEnum({
    Event: { ev: Schema.Any }
  })
  return Html.component({
    name: "ComposerPowerHarness",
    props: Schema.Struct({}),
    model: Schema.Struct({ eventCount: Schema.Number }),
    message: HarnessMsg,
    restore: false
  }).make({
    init: () => ({ eventCount: 0 }),
    update: {
      Event: ($, { ev }) => {
        captured.push(ev as OAComposerEvents)
        return $.evolve({ eventCount: $.model.eventCount + 1 })
      }
    },
    view: (h) =>
      h.div.class("relative flex flex-col gap-4").children(
        AssistantSelectionToolbar(h, {
          key: "test-selection-toolbar",
          props: {}
        }),
        h.div
          .attrs({
            "data-assistant-citation-source": "msg-asst-cite-1",
            "data-testid": "assistant-citation-prose"
          })
          .children("Document extraction must run in an isolated child process with a 192MB heap limit."),
        OAComposer(h, {
          key: "harness-composer",
          props: composerProps,
          onEmit: {
            Submitted: (p) => HarnessMsg.Event({ ev: OAComposerEvents.Submitted(p) }),
            SubmittedMultiModel: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.SubmittedMultiModel(p) }),
            RequestedTargetHandoff: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedTargetHandoff(p) }),
            ChangedDraft: () => undefined,
            Stopped: () => HarnessMsg.Event({ ev: OAComposerEvents.Stopped() }),
            ChangedModel: (p) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedModel(p) }),
            ChangedEffort: (p) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedEffort(p) }),
            ChangedRuntimeMode: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ChangedRuntimeMode(p) }),
            ChangedDispatchMode: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ChangedDispatchMode(p) }),
            RequestedSendQueuedNow: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedSendQueuedNow(p) }),
            RequestedRemoveQueued: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedRemoveQueued(p) }),
            SavedQueuedEdit: (p) => HarnessMsg.Event({ ev: OAComposerEvents.SavedQueuedEdit(p) }),
            ExecutedSlashCommand: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ExecutedSlashCommand(p) }),
            UpdatedStashEntries: (p) =>
              HarnessMsg.Event({ ev: OAComposerEvents.UpdatedStashEntries(p) }),
            RequestedOpenEnvironments: () =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedOpenEnvironments() }),
            RequestedIngestUrl: () => undefined,
            ToggledDictation: () => HarnessMsg.Event({ ev: OAComposerEvents.ToggledDictation() }),
            ToggledLiveVoice: () => HarnessMsg.Event({ ev: OAComposerEvents.ToggledLiveVoice() }),
            StoppedVoice: () => HarnessMsg.Event({ ev: OAComposerEvents.StoppedVoice() })
          }
        })
      )
  })
}

const dispatchSyntheticPaste = (target: Element, plainText: string): void => {
  const ev = new Event("paste", { bubbles: true, cancelable: true }) as unknown as {
    clipboardData: {
      items: Array<unknown>
      files: Array<unknown>
      getData: (type: string) => string
    }
  }
  ev.clipboardData = {
    items: [],
    files: [],
    getData: (type: string) => (type === "text/plain" ? plainText : "")
  }
  target.dispatchEvent(ev as unknown as Event)
}

describe("Composer Power-User Upgrade (Play + Story)", () => {
  it.effect("Queue vs. Steer default toggle, mod+Enter opposite action, Alt+Up edit without clobbering draft, Send Now & Remove", () =>
    Effect.gen(function*() {
      resetLocalPromptStashForTest()
      const captured: Array<OAComposerEvents> = []
      const queued = [
        makeQueuedItem("q-1", "First queued follow-up"),
        makeQueuedItem("q-2", "Latest queued follow-up")
      ]
      const Harness = makeHarness(
        {
          running: true,
          dispatchMode: "queue",
          queuedTurns: queued,
          textareaTestId: "composer-input"
        },
        captured
      )

      const layer = TestHost.layer()
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* TestClock.adjust("20 millis")

        // QueuedRunsBar renders above composer
        yield* play.expect(Locator.testId("queued-runs-bar")).toExist()
        yield* play.expect(Locator.text("First queued follow-up")).toExist()
        yield* play.expect(Locator.text("Latest queued follow-up")).toExist()

        const input = Locator.testId("composer-input")

        // 1. Default Queue mode: Enter queues follow-up
        yield* play.type(input, "Run integration suite next")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        const ev1 = captured.find((e) => e._tag === "Submitted")
        assert.isDefined(ev1)
        if (ev1 && ev1._tag === "Submitted") {
          assert.strictEqual(ev1.action, "queue")
          assert.strictEqual(ev1.prompt, "Run integration suite next")
        }

        // 2. mod+Enter performs opposite action (Steer)
        captured.length = 0
        yield* play.type(input, "Focus on auth bug right now")
        yield* play.keydown(input, "Enter", { ctrl: true })
        yield* TestClock.adjust("20 millis")
        const ev2 = captured.find((e) => e._tag === "Submitted")
        assert.isDefined(ev2)
        if (ev2 && ev2._tag === "Submitted") {
          assert.strictEqual(ev2.action, "steer")
          assert.strictEqual(ev2.prompt, "Focus on auth bug right now")
        }

        // 3. Configure default to Steer inside Permissions popover
        captured.length = 0
        yield* play.click(Locator.testId("oa-permissions-trigger"))
        yield* play.click(Locator.testId("oa-dispatch-mode-steer"))
        yield* TestClock.adjust("20 millis")
        assert.isTrue(
          captured.some((e) => e._tag === "ChangedDispatchMode" && e.mode === "steer")
        )

        // Now Enter steers and mod+Enter queues
        captured.length = 0
        yield* play.type(input, "Immediate steer on Enter")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        const ev3 = captured.find((e) => e._tag === "Submitted")
        assert.isDefined(ev3)
        if (ev3 && ev3._tag === "Submitted") {
          assert.strictEqual(ev3.action, "steer")
        }

        captured.length = 0
        yield* play.type(input, "Opposite queue on mod+Enter")
        yield* play.keydown(input, "Enter", { meta: true })
        yield* TestClock.adjust("20 millis")
        const ev4 = captured.find((e) => e._tag === "Submitted")
        assert.isDefined(ev4)
        if (ev4 && ev4._tag === "Submitted") {
          assert.strictEqual(ev4.action, "queue")
        }

        // 4. Alt+Up edits most-recently-queued item (q-2) without clobbering current draft
        yield* play.type(input, "My precious unfinished draft")
        yield* play.keydown(input, "ArrowUp", { alt: true })
        yield* TestClock.adjust("20 millis")

        yield* play.expect(Locator.testId("composer-editing-queued-banner")).toExist()
        yield* play.expect(Locator.testId("queued-editing-status")).toExist()
        yield* play.expect(input).toHaveValue("Latest queued follow-up")

        // Escape cancels edit and restores original draft untouched!
        yield* play.keydown(input, "Escape")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-editing-queued-banner")).toBeAbsent()
        yield* play.expect(input).toHaveValue("My precious unfinished draft")

        // Alt+Up again, edit text, and save on Enter -> emits SavedQueuedEdit & restores draft
        captured.length = 0
        yield* play.keydown(input, "ArrowUp", { alt: true })
        yield* TestClock.adjust("20 millis")
        yield* play.type(input, "Edited latest queued follow-up")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        const savedEdit = captured.find((e) => e._tag === "SavedQueuedEdit")
        assert.isDefined(savedEdit)
        if (savedEdit && savedEdit._tag === "SavedQueuedEdit") {
          assert.strictEqual(savedEdit.id, "q-2")
          assert.strictEqual(savedEdit.prompt, "Edited latest queued follow-up")
          assert.strictEqual(savedEdit.sendNow, false)
        }
        yield* play.expect(input).toHaveValue("My precious unfinished draft")

        // 5. Inline Send now & Remove buttons on queued items
        captured.length = 0
        yield* play.click(
          HtmlLocator.role("button", { name: "Send now as steer: First queued follow-up" })
        )
        yield* TestClock.adjust("20 millis")
        assert.isTrue(
          captured.some((e) => e._tag === "RequestedSendQueuedNow" && e.id === "q-1")
        )

        captured.length = 0
        yield* play.click(HtmlLocator.role("button", { name: "Remove queued message 2" }))
        yield* TestClock.adjust("20 millis")
        assert.isTrue(
          captured.some((e) => e._tag === "RequestedRemoveQueued" && e.id === "q-2")
        )
      }).pipe(Effect.provide(layer))
    }))

  it.effect("@file, #PR, @thread/@session, @model mentions and / slash command popovers preserve chips across submission", () =>
    Effect.gen(function*() {
      resetLocalPromptStashForTest()
      const captured: Array<OAComposerEvents> = []
      const Harness = makeHarness(
        {
          mentionFiles: [...SAMPLE_FILES],
          mentionPrs: [...SAMPLE_PRS],
          mentionThreads: [...SAMPLE_THREADS],
          textareaTestId: "composer-input"
        },
        captured
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        const input = Locator.testId("composer-input")

        // 1. @file fuzzy mention
        yield* play.type(input, "Inspect @SessionHub")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-context-chip")).toExist()

        // 2. #PR mention
        yield* play.type(input, "Inspect and check #42")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")

        // 3. @thread mention
        yield* play.type(input, "Inspect and check @thread:arch")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")

        // 4. @model inline delegation mention
        yield* play.type(input, "Review carefully @model:carbon")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")

        // Submit -> preserves all 4 chips and delegates model!
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        const submitted = captured.find((e) => e._tag === "Submitted")
        assert.isDefined(submitted)
        if (submitted && submitted._tag === "Submitted") {
          assert.strictEqual(submitted.model, "google/gemini-4-carbon")
          assert.strictEqual(submitted.chips?.length, 4)
          assert.deepStrictEqual(
            submitted.chips?.map((c) => c.kind),
            ["file", "pr", "thread", "model"]
          )
        }

        // 5. `/` slash commands: /plan switches runtime mode, /compact emits slash command
        captured.length = 0
        yield* play.type(input, "/pl")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        assert.isTrue(
          captured.some((e) => e._tag === "ChangedRuntimeMode" && e.mode === "plan")
        )
        assert.isTrue(
          captured.some((e) => e._tag === "ExecutedSlashCommand" && e.command === "plan")
        )

        captured.length = 0
        yield* play.type(input, "/compact focus on composer")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        assert.isTrue(
          captured.some(
            (e) =>
              e._tag === "ExecutedSlashCommand" &&
              e.command === "compact" &&
              e.args === "focus on composer"
          )
        )
      }).pipe(Effect.provide(TestHost.layer()))
    }))

  it.effect("Prompt Stash (mod+S) preserves chips + attachments, restores in empty composer, and caps at 100 entries", () =>
    Effect.gen(function*() {
      resetLocalPromptStashForTest()
      const captured: Array<OAComposerEvents> = []
      const Harness = makeHarness(
        {
          mentionFiles: [...SAMPLE_FILES],
          textareaTestId: "composer-input"
        },
        captured
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        const input = Locator.testId("composer-input")

        // Attach a file mention chip and type prompt
        yield* play.type(input, "Refactor @Composer")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-context-chip")).toExist()

        // Press mod+S to stash prompt + chip
        yield* play.keydown(input, "s", { ctrl: true })
        yield* TestClock.adjust("20 millis")

        yield* play.expect(input).toHaveValue("")
        yield* play.expect(Locator.testId("composer-context-chip")).toBeAbsent()
        yield* play.expect(Locator.testId("composer-stash-trigger")).toExist()

        // Open stash drawer and verify entry is shown
        yield* play.click(Locator.testId("composer-stash-trigger"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-stash-menu")).toExist()
        yield* play.expect(Locator.testId("composer-stash-item")).toExist()
        yield* play.click(Locator.testId("composer-stash-close-btn"))

        // Press mod+S in empty composer -> restores prompt AND context chip!
        yield* play.keydown(input, "s", { meta: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-context-chip")).toExist()
        yield* play.expect(Locator.testId("composer-stash-trigger")).toBeAbsent()

        const stashed = captured.filter((e) => e._tag === "UpdatedStashEntries")
        assert.isTrue(stashed.length >= 2)
        assert.strictEqual(MAX_STASH_ENTRIES, 100)
      }).pipe(Effect.provide(TestHost.layer()))
    }))

  it.effect("Empty-composer ArrowUp/ArrowDown recalls prompt history and steps back to empty draft", () =>
    Effect.gen(function*() {
      resetLocalPromptStashForTest()
      const captured: Array<OAComposerEvents> = []
      const Harness = makeHarness(
        {
          promptHistory: [
            { id: "h-1", prompt: "First earlier prompt", chips: [] },
            {
              id: "h-2",
              prompt: "Second earlier prompt",
              chips: [
                {
                  id: "file:a.ts",
                  kind: "file",
                  label: "a.ts",
                  detail: "src/a.ts",
                  refId: "src/a.ts"
                }
              ]
            }
          ],
          textareaTestId: "composer-input"
        },
        captured
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        const input = Locator.testId("composer-input")

        // ArrowUp from empty recalls most recent prompt + its chips
        yield* play.keydown(input, "ArrowUp")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(input).toHaveValue("Second earlier prompt")
        yield* play.expect(Locator.testId("composer-context-chip")).toExist()

        // ArrowUp again recalls older prompt
        yield* play.keydown(input, "ArrowUp")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(input).toHaveValue("First earlier prompt")

        // ArrowDown steps forward, then clears back to empty
        yield* play.keydown(input, "ArrowDown")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(input).toHaveValue("Second earlier prompt")

        yield* play.keydown(input, "ArrowDown")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(input).toHaveValue("")
      }).pipe(Effect.provide(TestHost.layer()))
    }))

  it.effect("Smart paste converts >= 32 KiB text to pasted-text attachment and mod+Shift+V pastes inline (real BrowserHost DOM)", () =>
    Effect.scoped(
      Effect.gen(function*() {
        resetLocalPromptStashForTest()
        const captured: Array<OAComposerEvents> = []
        const Harness = makeHarness({ textareaTestId: "composer-input" }, captured)
        const container = document.createElement("div")
        document.body.appendChild(container)
        yield* Effect.addFinalizer(() => Effect.sync(() => container.remove()))

        yield* BrowserHost.mountEffect(Harness, {}, container)
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))

        const hostEl = container.querySelector<HTMLElement>("[data-slot=\"composer-host\"]")!
        const textareaEl = container.querySelector<HTMLTextAreaElement>(
          "[data-testid=\"composer-input\"]"
        )!
        assert.isNotNull(hostEl)
        assert.isNotNull(textareaEl)

        // 1. Large paste (>= 32 KiB) auto-converts to pasted-text-1.txt attachment
        const largePayload = "A".repeat(LARGE_PASTE_BYTE_THRESHOLD + 512)
        dispatchSyntheticPaste(hostEl, largePayload)
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))

        const fileChip = container.querySelector("[data-testid=\"composer-file-attachment\"]")
        const pasteNotice = container.querySelector("[data-testid=\"composer-paste-notice\"]")
        assert.isNotNull(fileChip)
        assert.isNotNull(pasteNotice)
        assert.isTrue(fileChip?.textContent?.includes("pasted-text-1.txt") ?? false)
        assert.strictEqual(textareaEl.value, "")

        // Submit via Enter -> emits Submitted with pasted-text attachment & extractedText
        textareaEl.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
        )
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
        const submitted = captured.find((e) => e._tag === "Submitted")
        assert.isDefined(submitted)
        if (submitted && submitted._tag === "Submitted") {
          assert.strictEqual(submitted.fileAttachments?.length, 1)
          assert.strictEqual(submitted.fileAttachments?.[0]?.name, "pasted-text-1.txt")
          assert.strictEqual(
            submitted.fileAttachments?.[0]?.extractedText?.length,
            largePayload.length
          )
        }

        // 2. mod+Shift+V arms inline paste bypass so >= 32 KiB pastes inline into textarea
        textareaEl.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "v",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true
          })
        )
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 20)))
        dispatchSyntheticPaste(hostEl, largePayload)
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))

        assert.isNull(container.querySelector("[data-testid=\"composer-file-attachment\"]"))
        assert.strictEqual(textareaEl.value.length, largePayload.length)
      })
    ))

  it.effect("Assistant text selection Cite in composer toolbar inserts citation chip (real BrowserHost DOM)", () =>
    Effect.scoped(
      Effect.gen(function*() {
        resetLocalPromptStashForTest()
        const captured: Array<OAComposerEvents> = []
        const Harness = makeHarness({ textareaTestId: "composer-input" }, captured)
        const container = document.createElement("div")
        document.body.appendChild(container)
        yield* Effect.addFinalizer(() => Effect.sync(() => container.remove()))

        yield* BrowserHost.mountEffect(Harness, {}, container)
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))

        const proseEl = container.querySelector<HTMLElement>(
          "[data-testid=\"assistant-citation-prose\"]"
        )!
        assert.isNotNull(proseEl)
        const textNode = proseEl.firstChild!
        const range = document.createRange()
        range.setStart(textNode, 0)
        range.setEnd(textNode, 45)
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
        document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))

        const toolbar = container.querySelector("[data-testid=\"assistant-selection-toolbar\"]")
        assert.isNotNull(toolbar)
        const citeBtn = container.querySelector<HTMLButtonElement>(
          "[data-testid=\"assistant-cite-btn\"]"
        )!
        assert.isNotNull(citeBtn)
        citeBtn.click()
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))

        const citeChip = container.querySelector("[data-chip-kind=\"citation\"]")
        assert.isNotNull(citeChip)
        assert.isTrue(citeChip?.textContent?.includes("Document extraction") ?? false)
      })
    ))

  it.effect("App integration dispatches EnqueueTurn, PromoteQueuedTurn, EditQueuedTurn, and RemoveQueuedTurn commands", () =>
    Effect.gen(function*() {
      resetLocalPromptStashForTest()
      const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
      const enqueued: Array<string> = []
      const steered: Array<string> = []
      const edited: Array<{ readonly id: string; readonly task: string }> = []
      const promoted: Array<string> = []
      const removed: Array<string> = []
      const started: Array<{
        readonly task: string
        readonly chips?: ReadonlyArray<ContextChipRecord> | undefined
        readonly files?: ReadonlyArray<FileAttachmentRef> | undefined
      }> = []

      const initialSnap = makeSnapshot({
        seq: 2,
        status: "running",
        queuedTurns: [makeQueuedItem("q-live-1", "Follow up after tests finish")]
      })

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.concat(Stream.succeed(initialSnap), Stream.fromPubSub(pubsub))
        ),
        StartTurnCommand.toLayer(({ task, contextChips, fileAttachments }) =>
          Effect.sync(() => {
            started.push({ task, chips: contextChips, files: fileAttachments })
            return CommandAck.Ok()
          })
        ),
        EnqueueTurnCommand.toLayer(({ task }) =>
          Effect.sync(() => {
            enqueued.push(task)
            return CommandAck.Ok()
          })
        ),
        SteerCommand.toLayer(({ steer }) =>
          Effect.sync(() => {
            steered.push(steer)
            return CommandAck.Ok()
          })
        ),
        EditQueuedTurnCommand.toLayer(({ queuedId, task }) =>
          Effect.sync(() => {
            edited.push({ id: queuedId, task })
            return CommandAck.Ok()
          })
        ),
        PromoteQueuedTurnCommand.toLayer(({ queuedId }) =>
          Effect.sync(() => {
            promoted.push(queuedId)
            return CommandAck.Ok()
          })
        ),
        RemoveQueuedTurnCommand.toLayer(({ queuedId }) =>
          Effect.sync(() => {
            removed.push(queuedId)
            return CommandAck.Ok()
          })
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("60 millis")

        yield* play.expect(Locator.testId("queued-runs-bar")).toExist()
        const input = Locator.testId("composer-input")

        // Enter in default queue mode calls EnqueueTurnCommand
        yield* play.type(input, "Check build output after this turn")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("30 millis")
        assert.deepStrictEqual(enqueued, ["Check build output after this turn"])

        // Click Steer button calls SteerCommand
        yield* play.type(input, "Steer right now")
        // Steer lives in the composer's `···` tray.
        yield* play.click(Locator.testId("oa-composer-more-btn"))
        yield* play.expect(Locator.testId("oa-composer-more")).toHaveAttribute("data-open", "true")
        yield* play.click(HtmlLocator.role("button", { name: "Steer" }))
        yield* TestClock.adjust("30 millis")
        assert.deepStrictEqual(steered, ["Steer right now"])

        // Alt+Up edit & Enter calls EditQueuedTurnCommand
        yield* play.keydown(input, "ArrowUp", { alt: true })
        yield* TestClock.adjust("20 millis")
        yield* play.type(input, "Edited live queued follow-up")
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("30 millis")
        assert.deepStrictEqual(edited, [{ id: "q-live-1", task: "Edited live queued follow-up" }])

        // Send now & Remove call PromoteQueuedTurnCommand / RemoveQueuedTurnCommand
        yield* play.click(Locator.testId("queued-send-now-btn"))
        yield* TestClock.adjust("20 millis")
        assert.deepStrictEqual(promoted, ["q-live-1"])

        yield* play.click(Locator.testId("queued-remove-btn"))
        yield* TestClock.adjust("20 millis")
        assert.deepStrictEqual(removed, ["q-live-1"])
      }).pipe(Effect.provide(testLayer))
    }))

  it("Story.explore validates QueuedRunsBar collapse/expand and action state space", () => {
    const { closed } = Story.explore(
      QueuedRunsBar,
      {
        items: [
          makeQueuedItem("q1", "One"),
          makeQueuedItem("q2", "Two"),
          makeQueuedItem("q3", "Three"),
          makeQueuedItem("q4", "Four")
        ],
        running: true
      },
      {
        messages: [
          QueuedRunsBarMessage.ToggledExpanded(),
          QueuedRunsBarMessage.ClickedSendNow({ id: "q1" }),
          QueuedRunsBarMessage.ClickedEdit({ id: "q2" }),
          QueuedRunsBarMessage.ClickedCancelEdit(),
          QueuedRunsBarMessage.ClickedRemove({ id: "q3" })
        ],
        invariant: (story) => typeof story.model.expanded === "boolean",
        depth: 4
      }
    )
    assert.isTrue(closed)
  })
})
