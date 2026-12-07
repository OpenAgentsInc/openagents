import { GlyphTile, GlyphTileMark } from "./GlyphTile.ts"
import { control, defineStories } from "./library/story.ts"
import { RingGlyph } from "./RingGlyph.ts"

export default defineStories({
  group: "Primitives",
  title: "GlyphTile",
  covers: ["GlyphTileMark"],
  spec: "COMPONENT-LIBRARY.md#44-glyphtile",
  status: "stable",
  tokens: [
    "--oa-tile",
    "--oa-dock-tile",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-body",
    "--oa-ink-primary",
    "--oa-ink-inverse",
    "--oa-ink-faint",
    "--oa-radius-control"
  ],
  args: {
    icon: control.select(["layers", "folder", "terminal", "sliders"], "layers"),
    active: control.boolean(false),
    disabled: control.boolean(false),
    size: control.select(["tile", "dock"], "tile")
  },
  render: (h, args, ctx) =>
    GlyphTile(h, {
      icon: args.icon,
      label: "Projects",
      active: args.active,
      disabled: args.disabled,
      size: args.size,
      onPress: ctx.set("active", !args.active),
      testId: "tile"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("tile")).toHaveAttribute("aria-label", "Projects")
    },
    Active: {
      args: { active: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("tile")).toHaveAttribute("aria-pressed", "true")
    },
    Disabled: { args: { disabled: true } },
    Dock: { args: { size: "dock" } },
    Ring: {
      render: (h, args) =>
        GlyphTile(h, {
          glyph: RingGlyph(h, { state: "working", decorative: true }),
          label: "Thread",
          active: args.active
        })
    },
    Mark: { render: (h, args) => GlyphTileMark(h, { icon: args.icon, size: args.size }) },
    Matrix: { matrix: { active: "*", disabled: "*", size: "*" } }
  },
  budget: { words: 0 }
})
