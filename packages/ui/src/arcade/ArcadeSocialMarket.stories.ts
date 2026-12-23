import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  ArcadeChannelItem,
  ArcadeContactItem,
  ArcadeContactPicker,
  ArcadeDirectMessageItem,
  ArcadeLinkPreview,
  ArcadeListingCard,
  ArcadeOfferCard,
  ArcadeReply
} from "./ArcadeSocialMarket.ts"

export default defineStories({
  group: "Patterns",
  title: "ArcadeListingCard",
  covers: [
    "ArcadeListingCard",
    "ArcadeOfferCard",
    "ArcadeChannelItem",
    "ArcadeContactItem",
    "ArcadeContactPicker",
    "ArcadeDirectMessageItem",
    "ArcadeReply",
    "ArcadeLinkPreview"
  ],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-arcade-chip-bg", "--oa-arcade-border", "--oa-arcade-accent-warm", "--oa-arcade-tint"],
  args: {
    selectedContact: control.text("ada")
  },
  render: (h, _args, ctx) =>
    h.div.style({ display: "flex", flexDirection: "column", gap: "12px", width: "360px" }).children(
      ArcadeListingCard(h, {
        item: "GPU slot",
        action: "Reserve",
        priceUsd: 2400,
        minUsd: 600,
        expires: "24h",
        onSelect: ctx.action("selectListing"),
        testId: "story-arcade-listing"
      }),
      ArcadeOfferCard(h, {
        summary: "Compute batch",
        amountUsd: 1250,
        expires: "2h",
        onAccept: ctx.action("acceptOffer"),
        testId: "story-arcade-offer"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("story-arcade-listing")).toExist()
          yield* play.click(Locator.testId("story-arcade-offer-accept"))
        })
    },
    ChannelsAndContacts: {
      render: (h, args, ctx) =>
        h.div.style({ display: "flex", flexDirection: "column", gap: "10px", width: "360px" }).children(
          ArcadeChannelItem(h, {
            name: "Core ops",
            author: "Ada",
            preview: "Build green",
            timestamp: "2m",
            unread: true,
            onClick: ctx.action("openChannel")
          }),
          ArcadeDirectMessageItem(h, {
            name: "Linus",
            content: "Ready",
            timestamp: "5m",
            isSelf: true
          }),
          ArcadeReply(h, {
            author: "Ada",
            content: "Confirmed"
          }),
          ArcadeContactPicker(h, {
            contacts: [
              { id: "ada", name: "Ada", pubkey: "npub1arcade00000000000099x" },
              { id: "hal", name: "Hal", pubkey: "npub1arcade11111111111188z" }
            ],
            selectedIds: args.selectedContact ? [args.selectedContact] : [],
            onToggle: (id) => ctx.set("selectedContact", id)
          }),
          ArcadeContactItem(h, {
            name: "Solo",
            pubkey: "key01"
          }),
          ArcadeLinkPreview(h, {
            url: "https://openagents.com/docs",
            title: "OpenAgents Docs",
            description: "API reference."
          })
        ),
      budget: { words: 32 }
    }
  },
  budget: { words: 18 }
})
