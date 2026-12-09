// @vitest-environment happy-dom
// Firm reason: 6 (Unit & HtmlPlay interactive tests for /tbench composer slash command trigger, run-name autocomplete, and initial Desktop status).
import { assert, describe, expect, it } from "@effect/vitest"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  buildMentionPopoverItems,
  type ComposerTBenchTaskOption,
  detectComposerTrigger,
  parseTBenchSlashCommand,
  resetLocalPromptStashForTest
} from "@openagentsinc/shared/composer.ts"
import {
  OAComposerEvents,
  type OAComposerProps,
  parseLeadingSlashCommand
} from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { formatInitialTBenchStatus } from "../client/app/delegateCommands.ts"

const SAMPLE_TBENCH_TASKS: ReadonlyArray<ComposerTBenchTaskOption> = [
  {
    slug: "atrx-vep-crispr",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Science",
    difficulty: "tb4.1"
  },
  {
    slug: "db-wal-recovery",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "databases",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "fix-git",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "software-engineering",
    difficulty: "easy",
    hasPrebuiltImage: true
  },
  {
    slug: "git-multibranch",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "software-engineering",
    difficulty: "medium",
    hasPrebuiltImage: true
  }
]

const makeComposerHarness = (
  composerProps: OAComposerProps,
  captured: Array<OAComposerEvents>
) => {
  const HarnessMsg = UiSchema.TaggedEnum({
    Event: { ev: Schema.Any }
  })
  return Html.component({
    name: "TBenchAutocompleteHarness",
    props: Schema.Struct({}),
    model: Schema.Struct({ count: Schema.Number }),
    message: HarnessMsg,
    restore: false
  }).make({
    init: () => ({ count: 0 }),
    update: {
      Event: ($, { ev }) => {
        captured.push(ev as OAComposerEvents)
        return $.evolve({ count: $.model.count + 1 })
      }
    },
    view: (h) =>
      OAComposer(h, {
        key: "tbench-harness-composer",
        props: composerProps,
        onEmit: {
          Submitted: (p) => HarnessMsg.Event({ ev: OAComposerEvents.Submitted(p) }),
          SubmittedMultiModel: (p) =>
            HarnessMsg.Event({ ev: OAComposerEvents.SubmittedMultiModel(p) }),
          RequestedTargetHandoff: (p) =>
            HarnessMsg.Event({ ev: OAComposerEvents.RequestedTargetHandoff(p) }),
          ChangedDraft: (p) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedDraft(p) }),
          Stopped: () => HarnessMsg.Event({ ev: OAComposerEvents.Stopped() }),
          ChangedModel: (p) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedModel(p) }),
          ChangedEffort: (p) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedEffort(p) }),
          ChangedRuntimeMode: (p) =>
            HarnessMsg.Event({ ev: OAComposerEvents.ChangedRuntimeMode(p) }),
          ChangedOpenAgentsMode: (p) =>
            HarnessMsg.Event({ ev: OAComposerEvents.ChangedOpenAgentsMode(p) }),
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
  })
}

describe("Composer /tbench slash command & run-name autocomplete", () => {
  it("surfaces /tbench in prompt-start slash autocomplete and hides it mid-sentence", () => {
    const startTrigger = detectComposerTrigger("/tb")
    expect(startTrigger?.kind).toBe("slash-command")
    expect(startTrigger?.atPromptStart).toBe(true)

    const items = buildMentionPopoverItems({
      trigger: startTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(items.some((item) => item.kind === "slash" && item.command === "tbench")).toBe(true)

    const midTrigger = detectComposerTrigger("please run /tb")
    expect(midTrigger?.kind).toBe("slash-command")
    expect(midTrigger?.atPromptStart).toBe(false)
    const midItems = buildMentionPopoverItems({
      trigger: midTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(midItems.some((item) => item.kind === "slash" && item.command === "tbench")).toBe(false)
  })

  it("detects tbench-arg after /tbench, /tb, /terminal-bench, and /tbench load, ranking runs and filtering suites", () => {
    const emptyArg = detectComposerTrigger("/tbench ")
    expect(emptyArg?.kind).toBe("tbench-arg")
    expect(emptyArg?.query).toBe("")
    expect(emptyArg?.rangeStart).toBe(8)

    const allItems = buildMentionPopoverItems({
      trigger: emptyArg!,
      files: [],
      prs: [],
      threads: [],
      models: [],
      tbenchTasks: SAMPLE_TBENCH_TASKS
    })
    const taskSlugs = allItems
      .filter((i): i is Extract<typeof i, { kind: "tbench-task" }> => i.kind === "tbench-task")
      .map((i) => i.slug)
    expect(taskSlugs).toEqual([
      "atrx-vep-crispr",
      "db-wal-recovery",
      "fix-git",
      "git-multibranch"
    ])
    expect(allItems.some((i) => i.kind === "tbench-subcommand" && i.subcommand === "verify")).toBe(
      true
    )

    // Fuzzy query ranks exact/prefix slug match #1
    const fixTrigger = detectComposerTrigger("/tbench fix-g")!
    expect(fixTrigger.kind).toBe("tbench-arg")
    const fixItems = buildMentionPopoverItems({
      trigger: fixTrigger,
      files: [],
      prs: [],
      threads: [],
      models: [],
      tbenchTasks: SAMPLE_TBENCH_TASKS
    })
    expect(fixItems[0]?.kind).toBe("tbench-task")
    if (fixItems[0]?.kind === "tbench-task") {
      expect(fixItems[0].slug).toBe("fix-git")
      expect(fixItems[0].detail).toContain("TB 2.0")
    }

    // Suite prefix `tb4/` and `--tb4` flag filter to TB 4.1 runs only
    const tb4SlashTrigger = detectComposerTrigger("/tbench tb4/")!
    const tb4Items = buildMentionPopoverItems({
      trigger: tb4SlashTrigger,
      files: [],
      prs: [],
      threads: [],
      models: [],
      tbenchTasks: SAMPLE_TBENCH_TASKS
    })
    expect(tb4Items.map((i) => i.label)).toEqual(["atrx-vep-crispr"])

    const tb2FlagTrigger = detectComposerTrigger("/tb --tb2 wal")!
    const tb2Items = buildMentionPopoverItems({
      trigger: tb2FlagTrigger,
      files: [],
      prs: [],
      threads: [],
      models: [],
      tbenchTasks: SAMPLE_TBENCH_TASKS
    })
    expect(tb2Items[0]?.label).toBe("db-wal-recovery")

    // `/tbench load <partial>` shows only task runs (no subcommands)
    const loadTrigger = detectComposerTrigger("/tbench load ")!
    expect(loadTrigger.tbenchTaskOnly).toBe(true)
    const loadItems = buildMentionPopoverItems({
      trigger: loadTrigger,
      files: [],
      prs: [],
      threads: [],
      models: [],
      tbenchTasks: SAMPLE_TBENCH_TASKS
    })
    expect(loadItems.every((i) => i.kind === "tbench-task")).toBe(true)

    // Trailing space after a completed task slug exits task-name trigger
    expect(detectComposerTrigger("/tbench fix-git ")).toBeNull()
  })

  it.effect("autocompletes /tbench -> available run names via Tab/Enter in OAComposer and submits cleanly", () =>
    Effect.gen(function*() {
      resetLocalPromptStashForTest()
      const captured: Array<OAComposerEvents> = []
      const Harness = makeComposerHarness(
        {
          editorEngine: "textarea",
          tbenchTasks: [...SAMPLE_TBENCH_TASKS],
          textareaTestId: "composer-input"
        },
        captured
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        const input = Locator.testId("composer-input")

        // 1. Type `/tbench` -> slash command popover opens
        yield* play.type(input, "/tbench")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play
          .expect(Locator.testId("composer-mention-popover"))
          .toHaveAttribute("data-trigger-kind", "slash-command")

        // 2. Press Tab on `/tbench` -> inserts `/tbench ` and immediately transitions to `tbench-arg` run list!
        yield* play.keydown(input, "Tab")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play
          .expect(Locator.testId("composer-mention-popover"))
          .toHaveAttribute("data-trigger-kind", "tbench-arg")

        // 3. Narrow to `/tbench fix-g` -> `fix-git` is top option -> Tab autocompletes `/tbench fix-git` and closes popover
        yield* play.type(input, "/tbench fix-g")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
        yield* play.keydown(input, "Tab")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-mention-popover")).toBeAbsent()

        const draftsAfterTab = captured.filter(
          (e): e is Extract<OAComposerEvents, { _tag: "ChangedDraft" }> => e._tag === "ChangedDraft"
        )
        assert.strictEqual(draftsAfterTab[draftsAfterTab.length - 1]?.prompt, "/tbench fix-git")

        // 4. Pressing Enter now submits `/tbench fix-git` immediately without looping in popover!
        yield* play.keydown(input, "Enter")
        yield* TestClock.adjust("20 millis")
        assert.isTrue(
          captured.some(
            (e) =>
              e._tag === "ExecutedSlashCommand" &&
              e.command === "tbench" &&
              e.args === "fix-git"
          )
        )
      }).pipe(Effect.provide(TestHost.layer()))
    })
  )

  it("normalizes /tbench, /tb, and /terminal-bench in OAComposer parseLeadingSlashCommand", () => {
    expect(parseLeadingSlashCommand("/tbench fix-git")).toEqual({
      command: "tbench",
      args: "fix-git"
    })
    expect(parseLeadingSlashCommand("/tb random tb2")).toEqual({
      command: "tbench",
      args: "random tb2"
    })
    expect(parseLeadingSlashCommand("/terminal-bench verify")).toEqual({
      command: "tbench",
      args: "verify"
    })
  })

  it("formats descriptive initial streaming status phases for /tbench subcommands", () => {
    const runParsed = parseTBenchSlashCommand("/tbench fix-git")!
    expect(formatInitialTBenchStatus(runParsed)).toEqual({
      statusPhase: "Loading Terminal-Bench container",
      statusDetail: "fix-git"
    })

    const verifyParsed = parseTBenchSlashCommand("/tbench verify")!
    expect(formatInitialTBenchStatus(verifyParsed)).toEqual({
      statusPhase: "Running official Terminal-Bench verifier",
      statusDetail: "Clean snapshot verification"
    })
  })
})
