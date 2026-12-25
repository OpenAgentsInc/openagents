import { control, defineStories } from "./library/story.ts"
import { PresenceOrb, PresenceOrbButton } from "./PresenceOrb.ts"
import { ThemeProvider } from "./Theme.ts"

export default defineStories({
  group: "Patterns",
  title: "PresenceOrb",
  covers: ["PresenceOrb", "PresenceOrbButton"],
  spec: "COMPONENT-LIBRARY.md#424-presenceorb",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-faint",
    "--oa-arcade-tint",
    "--oa-dur-ring",
    "--oa-dim"
  ],
  args: {
    theme: control.select(["darklit", "arcade", "psionic"], "darklit"),
    state: control.select(["idle", "listening", "thinking", "speaking", "muted"], "idle"),
    level: control.number(0.4, { min: 0, max: 1, step: 0.05 }),
    size: control.select([160, 200, 240], 200),
    dimmed: control.boolean(false),
    gpu: control.boolean(true)
  },
  render: (h, args) =>
    ThemeProvider(h, { theme: "dark", colorTheme: args.theme })
      .style({ display: "inline-flex", padding: "12px", background: "var(--oa-void)" })
      .children(
        PresenceOrb(h, {
          state: args.state,
          level: args.level,
          size: args.size,
          dimmed: args.dimmed,
          gpu: args.gpu,
          testId: "orb"
        })
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("role", "status")).toHaveText("Ready")
    },
    Listening: {
      args: { state: "listening", level: 0.6 },
      play: ({ play, Locator }) => play.expect(Locator.attr("role", "status")).toHaveText("Listening")
    },
    Thinking: { args: { state: "thinking" } },
    Speaking: {
      args: { state: "speaking", level: 0.8 },
      play: ({ play, Locator }) => play.expect(Locator.attr("role", "status")).toHaveText("Speaking")
    },
    ArcadeSpeaking: {
      args: { theme: "arcade", state: "speaking", level: 0.85 }
    },
    PsionicListening: {
      args: { theme: "psionic", state: "listening", level: 0.7 }
    },
    Muted: { args: { state: "muted" } },
    Dimmed: { args: { dimmed: true } },
    CssFallback: { args: { gpu: false, state: "speaking", level: 0.75 } },
    Pressable: {
      render: (h, args, ctx) =>
        PresenceOrbButton(h, {
          state: args.state,
          size: args.size,
          gpu: args.gpu,
          press: { onPress: ctx.action("Pressed"), label: "Talk", testId: "orb-button" }
        }),
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("orb-button")).toHaveAttribute("aria-label", "Talk")
    },
    Matrix: { matrix: { state: "*", size: [160, 240] } }
  },
  budget: { words: 0 }
})
