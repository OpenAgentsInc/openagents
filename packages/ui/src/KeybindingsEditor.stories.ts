import { Effect } from "effect"
import { KeybindingsEditor } from "./KeybindingsEditor.ts"
import { control, defineStories } from "./library/story.ts"

/** One customised shortcut, so reset one and reset all have something to do. */
const customised = [{ command: "commandPalette.toggle", key: "mod+shift+p" }]

export default defineStories({
  group: "Patterns",
  title: "KeybindingsEditor",
  spec: "COMPONENT-LIBRARY.md#428-settings-section",
  status: "draft",
  tokens: ["--oa-ink-body", "--oa-ink-primary", "--oa-hairline-subtle", "--oa-radius-control"],
  args: {
    customised: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", maxWidth: "640px" }).children(
      KeybindingsEditor(h, {
        key: ctx.key,
        props: {
          overrides: args.customised ? customised : [],
          testId: "story-keybindings"
        },
        onEmit: {
          UpdatedOverride: ({ command, key }) => ctx.action("UpdatedOverride", `${command}=${key}`),
          ResetCommand: ({ command }) => ctx.action("ResetCommand", command),
          ResetAll: () => ctx.action("ResetAll")
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("keybinding-row-sidebar.toggle")).toExist()
          // The command id is data, not text.
          yield* play.expect(Locator.text("sidebar.toggle")).toBeAbsent()
          yield* play.expect(Locator.testId("keybindings-reset-all")).toBeDisabled()
        })
    },
    SearchById: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.type(Locator.testId("keybindings-search-input"), "sidebar.toggle")
          yield* play.expect(Locator.testId("keybinding-row-sidebar.toggle")).toExist()
          yield* play.expect(Locator.testId("keybinding-row-chat.new")).toBeAbsent()
        })
    },
    Recording: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("keybinding-edit-chat.new"))
          yield* play.expect(Locator.testId("keybinding-input-chat.new")).toExist()
          yield* play.type(Locator.testId("keybinding-input-chat.new"), "mod+shift+n")
          yield* play.click(Locator.testId("keybinding-save-chat.new"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "UpdatedOverride chat.new=mod+shift+n")
        })
    },
    Invalid: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("keybinding-edit-chat.new"))
          yield* play.type(Locator.testId("keybinding-input-chat.new"), "a+b")
          yield* play.click(Locator.testId("keybinding-save-chat.new"))
          yield* play.expect(Locator.testId("keybindings-error")).toExist()
        })
    },
    Customised: {
      args: { customised: true },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("keybinding-reset-commandPalette.toggle")).toBeAbsent()
          yield* play.click(Locator.testId("keybinding-edit-commandPalette.toggle"))
          yield* play.click(Locator.testId("keybinding-reset-commandPalette.toggle"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "ResetCommand commandPalette.toggle")
          yield* play.click(Locator.testId("keybindings-reset-all"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "ResetAll")
        })
    }
  },
  // Search, the group, "Reset all", then a name of at most 4 words and a key
  // chip for each of the 55 commands.
  budget: { words: 240 }
})
