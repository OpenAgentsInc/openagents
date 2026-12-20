import { Icon, type IconName } from "./Icon.ts"
import { control, defineStories } from "./library/story.ts"

const coreIcons: ReadonlyArray<IconName> = [
  "openagents",
  "terminal",
  "sparkles",
  "code",
  "folder",
  "git-branch",
  "search",
  "settings",
  "shield",
  "layers",
  "cpu",
  "plug"
]

export default defineStories({
  group: "Primitives",
  title: "Icon",
  spec: "DESIGN-SYSTEM.md#31-stroke-icons",
  tokens: ["--oa-text-primary", "--oa-text-secondary"],
  args: {
    name: control.select(coreIcons, "openagents"),
    size: control.select([14, 16, 20], 16)
  },
  render: (h, args) => Icon(h, { name: args.name, size: args.size, label: args.name }),
  stories: {
    Default: {},
    Sizes: { matrix: { size: "*" } },
    CoreGrid: {
      render: (h, args) =>
        h.div
          .attrs({
            style: "display: grid; grid-template-columns: repeat(4, minmax(96px, 1fr)); gap: 12px; width: 100%; max-width: 480px"
          })
          .children(
            ...coreIcons.map((iconName) =>
              h.div
                .class("flex items-center gap-2 rounded-lg border border-subtle px-2.5 py-2 text-xs text-secondary")
                .children(
                  Icon(h, { name: iconName, size: args.size }),
                  h.span.class("truncate").children(iconName)
                )
            )
          ),
      budget: { words: 24 }
    }
  },
  budget: { words: 4 }
})
