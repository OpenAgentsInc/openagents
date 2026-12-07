import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { OAComposer } from "./OAComposer.ts"

const models = [
  { id: "opus", label: "Opus", provider: "Anthropic", providerIcon: "sparkles" as const },
  { id: "sol", label: "Sol", provider: "OpenAI", providerIcon: "sparkles" as const }
]

const queued = [{ id: "q1", text: "Then open a pull request", createdAtMs: 0, updatedAtMs: 0 }]

const stash = [
  {
    id: "s1",
    createdAtMs: 0,
    prompt: "Compare the two migrations",
    chips: [],
    attachments: [],
    fileAttachments: []
  }
]

/**
 * The composer: one 48px row. Voice at the left, the text, `···`, then send,
 * which is stop while a turn runs. Model, folder, permissions, stash and attach
 * sit in the `···` tray.
 */
export default defineStories({
  group: "Patterns",
  title: "OAComposer",
  spec: "COMPONENT-LIBRARY.md#423-composer",
  status: "stable",
  tokens: [
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-radius-composer",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-ink-inverse",
    "--text-ui"
  ],
  args: {
    running: control.boolean(false),
    draft: control.text(""),
    more: control.boolean(false),
    context: control.boolean(false),
    queue: control.boolean(false),
    stash: control.boolean(false),
    engine: control.select(["prosemirror", "textarea"], "prosemirror")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      OAComposer(h, {
        key: `${ctx.key}/${args.engine}/${args.more}/${args.draft}/${args.stash}`,
        props: {
          editorEngine: args.engine,
          models,
          model: "opus",
          running: args.running,
          initialPrompt: args.draft,
          initialMoreOpen: args.more,
          showContextStrip: args.context,
          environmentLabel: "openagents",
          branchLabel: "main",
          runtimeMode: "approval-required",
          allowMultiModel: false,
          ...(args.queue ? { queuedTurns: queued } : {}),
          ...(args.stash ? { initialStashEntries: stash } : {}),
          testId: "composer"
        },
        onEmit: {
          Submitted: ({ action, prompt }) => ctx.action(action ?? "Sent", prompt),
          SubmittedMultiModel: () => undefined,
          RequestedTargetHandoff: () => undefined,
          ChangedDraft: () => undefined,
          Stopped: () => ctx.action("Stopped", ""),
          ChangedModel: ({ model }) => ctx.action("Model", model),
          ChangedEffort: () => undefined,
          ChangedRuntimeMode: ({ mode }) => ctx.action("Permissions", mode),
          ChangedDispatchMode: () => undefined,
          RequestedSendQueuedNow: () => undefined,
          RequestedRemoveQueued: () => undefined,
          SavedQueuedEdit: () => undefined,
          ExecutedSlashCommand: () => undefined,
          UpdatedStashEntries: () => undefined,
          RequestedOpenEnvironments: () => ctx.action("Folder", ""),
          RequestedIngestUrl: () => undefined,
          ToggledDictation: () => ctx.action("Voice", ""),
          ToggledLiveVoice: () => undefined,
          StoppedVoice: () => undefined
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("oa-composer-textarea")).toHaveAttribute(
            "placeholder",
            "Ask anything"
          )
          yield* play.expect(Locator.testId("oa-composer-voice")).toExist()
          yield* play.expect(Locator.testId("oa-send-btn")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("oa-composer-more")).toHaveAttribute("data-open", "false")
        })
    },
    Draft: {
      args: { draft: "Fix the failing auth test" },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.click(Locator.testId("oa-send-btn"))
          yield* play.expect(Locator.testId("composer")).toExist()
        })
    },
    Running: {
      args: { running: true },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("oa-stop-btn")).toExist()
          yield* play.expect(Locator.testId("oa-send-btn")).toBeAbsent()
        })
    },
    RunningWithDraft: {
      args: { running: true, draft: "Also update the docs", more: true },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("oa-stop-btn")).toHaveAttribute("data-quiet", "true")
          yield* play.expect(Locator.testId("composer-send-running")).toHaveAttribute(
            "aria-label",
            "Queue"
          )
          yield* play.expect(Locator.testId("composer-queue")).toExist()
          yield* play.expect(Locator.testId("composer-steer")).toExist()
        })
    },
    More: {
      args: { context: true, stash: true },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.click(Locator.testId("oa-composer-more-btn"))
          yield* play.expect(Locator.testId("oa-composer-more")).toHaveAttribute("data-open", "true")
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toHaveText("Opus")
          yield* play.expect(Locator.testId("oa-permissions-trigger")).toHaveText("Ask first")
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toExist()
        })
    },
    MoreOpen: { args: { more: true, context: true, stash: true } },
    Queued: { args: { running: true, queue: true } },
    Plain: { args: { engine: "textarea" } }
  }
  // No budget: the draft and the names in the tray are the person's own.
})
