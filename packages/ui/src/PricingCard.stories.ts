import { Effect } from "effect"
import { PricingTierCard } from "./PricingCard.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "PricingTierCard",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-surface-3",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--oa-radius-composer",
    "--oa-radius-full",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted"
  ],
  args: {
    name: control.text("Pro"),
    badge: control.text("Most popular"),
    summary: control.text("Pay-as-you-go USD credits for cloud sandboxes."),
    price: control.text("USD credits"),
    cadence: control.text("pay as you go"),
    ctaLabel: control.text("Get started"),
    featured: control.boolean(true),
    tone: control.select(["surface-1", "surface-0"], "surface-1")
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", maxWidth: "340px" }).children(
      PricingTierCard(h, {
        name: args.name,
        badge: args.badge === "" ? undefined : args.badge,
        featured: args.featured,
        summary: args.summary,
        price: args.price,
        cadence: args.cadence === "" ? undefined : args.cadence,
        tone: args.tone,
        cta: {
          label: args.ctaLabel,
          onPress: ctx.action("SelectedTier", args.name),
          testId: "pricing-cta"
        },
        secondaryLink: args.featured
          ? {
              prefix: "or",
              label: "contact sales",
              href: "#contact-sales"
            }
          : undefined,
        features: [
          "Zero per-seat tax",
          "Ephemeral cloud sandboxes",
          "Multiplayer Slack agent",
          "Monthly USD spend caps"
        ],
        testId: "pricing-card"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("pricing-card")).toHaveAttribute("data-featured", "true")
    },
    FreeLocal: {
      args: {
        name: "Free / Local",
        badge: "",
        featured: false,
        summary: "Apache-2.0 open source on your hardware.",
        price: "$0",
        cadence: "forever",
        ctaLabel: "Download"
      },
      play: ({ play, Locator }) => play.expect(Locator.text("$0")).toExist()
    },
    Enterprise: {
      args: {
        name: "Enterprise",
        badge: "",
        featured: false,
        summary: "Dedicated fleet, ZDR, SSO, and operators.",
        price: "Custom",
        cadence: "annual",
        ctaLabel: "Contact us"
      },
      play: ({ play, Locator }) => play.expect(Locator.text("Contact us")).toExist()
    },
    ClicksCta: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("pricing-cta")).pipe(
          Effect.andThen(play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "SelectedTier Pro"))
        )
    },
    Matrix: {
      matrix: { featured: "*", tone: "*" }
    }
  },
  budget: { words: 35 }
})
