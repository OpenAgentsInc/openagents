import { Avatar, AvatarGroup } from "./Avatar.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Avatar",
  covers: ["AvatarGroup"],
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-surface-2", "--oa-ink-primary", "--oa-radius-full"],
  args: {
    name: control.text("Ada Lovelace"),
    size: control.select([24, 32, 40, 64], 40),
    color: control.select(["primary", "secondary", "success", "info", "discovery", "danger"], "secondary"),
    variant: control.select(["soft", "solid"], "soft")
  },
  render: (h, args) =>
    Avatar(h, { name: args.name, size: args.size, color: args.color, variant: args.variant }),
  stories: {
    Default: {},
    Agent: {
      render: (h, args) => Avatar(h, { icon: "bot", size: args.size, color: args.color, variant: args.variant }),
      budget: { words: 0 }
    },
    Matrix: { matrix: { size: "*", variant: "*" } },
    Group: {
      render: (h, args) =>
        AvatarGroup(h, {
          size: args.size,
          children: [
            Avatar(h, { key: "a", name: "Ada Lovelace", size: args.size, variant: args.variant }),
            Avatar(h, { key: "g", name: "Grace Hopper", size: args.size, variant: args.variant }),
            Avatar(h, { key: "n", overflowCount: 3, size: args.size, variant: args.variant })
          ]
        }),
      budget: { words: 3 }
    }
  },
  // Initials only.
  budget: { words: 1 }
})
