import { defineStories, type StoryH, type StoryMessage } from "../library/story.ts"
import type { UiSlot } from "../types.ts"
import { AgentToAgentScreen } from "./screens/agentToAgent.ts"
import { ApiPlatformScreen } from "./screens/apiPlatform.ts"
import { AskComposeScreen } from "./screens/askCompose.ts"
import { AsksScreen } from "./screens/asks.ts"
import { ConnectorScreen, connectorToolIds } from "./screens/connector.ts"
import { DecisionsScreen } from "./screens/decisions.ts"
import type { ScreenHost } from "./screens/frame.ts"
import { MemoryScreen } from "./screens/memory.ts"
import { TrackerScreen } from "./screens/tracker.ts"

type Thumb = readonly [caption: string, slug: string, render: (h: StoryH, host: ScreenHost) => UiSlot<StoryMessage>]

/** Every screen at rest, as its own story shows it. A thumb opens the screen. */
const thumbs: ReadonlyArray<Thumb> = [
  ["Asks", "asks", (h, host) =>
    AsksScreen(h, host, {
      selected: "refund-rules",
      auto: false,
      onSelect: (id) => host.action("Selected", id),
      onAuto: () => host.action("Auto")
    })],
  ["Ask", "ask-compose", (h, host) => AskComposeScreen(h, host, { channel: "email", onChannel: () => undefined })],
  ["Decisions", "decisions", (h, host) =>
    DecisionsScreen(h, host, {
      answers: { refunded: "yes", month: "paid", access: "leads" },
      note: "Paid date: finance closes the month on cash received.",
      onAnswer: () => undefined,
      onNote: () => undefined
    })],
  ["Memory", "memory", (h, host) =>
    MemoryScreen(h, host, {
      scope: "team",
      query: "what happens when someone cancels late",
      selected: "cutoff",
      onScope: () => undefined,
      onQuery: () => undefined,
      onSelect: (id) => host.action("Selected", id)
    })],
  ["Agents", "agent-to-agent", (h, host) =>
    AgentToAgentScreen(h, host, { asked: "mara", onState: () => host.action("Selected") })],
  ["Connector", "connector", (h, host) =>
    ConnectorScreen(h, host, {
      on: new Set(connectorToolIds.slice(0, 4)),
      open: "find-customer",
      onOpen: (id) => host.action("Opened", id),
      onToggle: () => undefined
    })],
  ["Tracker", "tracker", (h, host) => TrackerScreen(h, host, { call: "keep", onCall: () => undefined })],
  ["API", "api-platform", (h, host) =>
    ApiPlatformScreen(h, host, {
      tab: "inference",
      selectedModel: "psionic-qwen4",
      selectedKey: "prod-inference",
      creditAmount: "25",
      autoReload: true,
      creatingKey: false,
      newKeyName: "Worker fleet",
      newKeyScope: "inference",
      newKeyCap: "$100.00",
      mintedKey: false,
      revokedSelected: false,
      onTab: () => undefined,
      onSelectModel: (id) => host.action("Selected", id),
      onSelectKey: (id) => host.action("Selected", id),
      onCreditAmount: () => undefined,
      onAutoReload: () => host.action("AutoReload"),
      onStartCreateKey: () => host.action("CreateKey"),
      onCancelCreateKey: () => host.action("Cancel"),
      onNewKeyName: () => host.action("Name"),
      onNewKeyScope: () => undefined,
      onNewKeyCap: () => host.action("Cap"),
      onMintKey: () => host.action("Minted"),
      onRevokeKey: () => host.action("Revoked")
    })]
]

/** The contact sheet: every showcase screen, scaled down, with one word under it. */
export default defineStories({
  group: "Screens",
  title: "ShowcaseIndex",
  status: "draft",
  layout: "fill",
  render: (h, _args, ctx) =>
    h.div.class("oa-screen-sheet").attrs({ "data-screen": "showcase-index", "data-testid": "showcase-index" }).children(
      ...thumbs.map(([caption, slug, render]) =>
        h.figure.key(slug).class("oa-screen-thumb").children(
          h.a
            .class("oa-screen-thumb-frame")
            .attrs({ href: `/library/screens/${slug}`, "aria-label": caption, "data-testid": `thumb-${slug}` })
            .children(
              h.div.attrs({ inert: "", "aria-hidden": "true", "data-words": "skip" }).children(
                render(h, { key: `${ctx.key}-${slug}`, action: ctx.action })
              )
            ),
          h.figcaption(caption)
        )
      )
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("data-screen", "tracker")).toExist()
    }
  },
  // Eight captions. The frames inside are counted by their own stories.
  budget: { words: 8 }
})
