import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { WalletRailBadge } from "./WalletRailBadge.ts"

export default defineStories({
  group: "Primitives",
  title: "WalletRailBadge",
  covers: ["WalletRailBadge"],
  status: "stable",
  budget: { words: 15 },
  args: {
    balanceSats: control.number(42_500, { min: 0, step: 1_000 }),
    initialized: control.boolean(true),
    syncing: control.boolean(false)
  },
  render: (h, args, ctx) =>
    WalletRailBadge(h, {
      key: `${ctx.key}-wallet-rail-badge`,
      props: {
        balanceSats: args.balanceSats,
        initialized: args.initialized,
        syncing: args.syncing
      },
      onEmit: {
        RequestedOpen: () => ctx.action("Open")
      }
    }),
  stories: {
    Funded: {
      args: {
        balanceSats: 42_500,
        initialized: true,
        syncing: false
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("wallet-rail-badge")).toExist()
          yield* play.click(Locator.testId("wallet-rail-badge"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Open")
        })
    },
    Syncing: {
      args: {
        balanceSats: 125_000,
        initialized: true,
        syncing: true
      }
    },
    Uninitialized: {
      args: {
        balanceSats: 0,
        initialized: false,
        syncing: false
      }
    }
  }
})
