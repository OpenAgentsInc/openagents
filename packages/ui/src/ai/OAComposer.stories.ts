import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { OAComposer } from "./OAComposer.ts"

const models = [
  { id: "opus", label: "Opus", provider: "Anthropic", providerIcon: "sparkles" as const },
  { id: "sol", label: "Sol", provider: "OpenAI", providerIcon: "sparkles" as const }
]

const sampleTools = [
  { id: "github_list_repos", label: "list repos", source: "GitHub" },
  { id: "github_view_file", label: "view file", source: "GitHub" },
  { id: "github_search_code", label: "search code", source: "GitHub" }
]

const queued = [{ id: "q1", text: "Then open a pull request", createdAtMs: 0, updatedAtMs: 0 }]

/**
 * The composer: one 48px row with strictly 4 controls (`+` attach, text input,
 * waveform voice toggle, and `↑` send / `■` stop).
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
    queue: control.boolean(false),
    allowFolderAttach: control.boolean(false),
    showModeSwitcher: control.boolean(false),
    showToolsPicker: control.boolean(false),
    openagentsMode: control.select(["local", "cloud"], "local"),
    engine: control.select(["prosemirror", "textarea"], "prosemirror")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      OAComposer(h, {
        key: `${ctx.key}/${args.engine}/${args.draft}/${args.allowFolderAttach}`,
        props: {
          editorEngine: args.engine,
          models,
          model: "opus",
          running: args.running,
          initialPrompt: args.draft,
          allowFolderAttach: args.allowFolderAttach,
          showModeSwitcher: args.showModeSwitcher,
          showToolsPicker: args.showToolsPicker,
          ...(args.showToolsPicker
            ? { tools: sampleTools, connectorsHref: "/settings/connectors" }
            : {}),
          openagentsMode: args.openagentsMode,
          ...(args.queue ? { queuedTurns: queued } : {}),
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
          ChangedOpenAgentsMode: ({ mode }) => ctx.action("Mode", mode),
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
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          yield* play.expect(Locator.testId("oa-composer-voice")).toExist()
          yield* play.expect(Locator.testId("oa-send-btn")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("oa-composer-more-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()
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
      args: { running: true, draft: "Also update the docs" },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("oa-stop-btn")).toHaveAttribute("data-quiet", "true")
          yield* play.expect(Locator.testId("composer-send-running")).toHaveAttribute(
            "aria-label",
            "Queue"
          )
        })
    },
    DesktopAttachMenu: {
      args: { allowFolderAttach: true },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.click(Locator.testId("oa-attach-image-btn"))
          yield* play.expect(Locator.testId("oa-attach-menu")).toExist()
          yield* play.expect(Locator.testId("oa-attach-folder-btn")).toExist()
        })
    },
    Tools: {
      args: { showToolsPicker: true },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play
            .expect(Locator.testId("oa-composer-tools-trigger"))
            .toHaveAttribute("aria-label", "Tools (3)")
          yield* play.click(Locator.testId("oa-composer-tools-trigger"))
          yield* play.expect(Locator.testId("oa-composer-tools-menu")).toExist()
          yield* play.click(Locator.testId("oa-composer-tool-option-github_view_file"))
          yield* play
            .expect(Locator.testId("oa-composer-tools-trigger"))
            .toHaveAttribute("aria-label", "Tools (2)")
        })
    },
    Queued: { args: { running: true, queue: true } },
    Plain: { args: { engine: "textarea" } }
  }
})
