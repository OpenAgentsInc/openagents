import { control, defineStories } from "../library/story.ts"
import { InlinePair } from "../InlinePair.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { PlatformConsoleShell } from "./PlatformConsoleShell.ts"

export default defineStories({
  group: "Patterns",
  title: "PlatformConsoleShell",
  covers: ["PlatformConsoleShell"],
  spec: "docs/design/DESIGN-BIBLE.md",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted"
  ],
  args: {
    leftOpen: control.boolean(true),
    rightOpen: control.boolean(false),
    active: control.select(["playground", "forge", "api", "credits", "swarm", "earn"], "playground"),
    earning: control.boolean(true)
  },
  render: (h, args, ctx) =>
    PlatformConsoleShell(h, {
      className: "oa-mc-console-shell",
      orgLabel: "OpenAgents",
      orgHref: "/",
      title:
        args.active === "api"
          ? "API Keys"
          : args.active.charAt(0).toUpperCase() + args.active.slice(1),
      titleNote: args.active === "playground" ? "Chats are not stored." : undefined,
      leftOpen: args.leftOpen,
      onToggleLeft: () => ctx.set("leftOpen", !args.leftOpen),
      rightOpen: args.rightOpen,
      onToggleRight: () => ctx.set("rightOpen", !args.rightOpen),
      navSections: [
        {
          key: "consume",
          label: "Consume",
          items: [
            {
              label: "Playground",
              icon: "terminal",
              active: args.active === "playground",
              onClick: () => ctx.set("active", "playground"),
              testId: "console-nav-playground"
            },
            {
              label: "Forge",
              icon: "sparkles",
              active: args.active === "forge",
              onClick: () => ctx.set("active", "forge"),
              testId: "console-nav-forge"
            },
            {
              label: "API Keys",
              icon: "key",
              active: args.active === "api",
              onClick: () => ctx.set("active", "api"),
              testId: "console-nav-api"
            },
            {
              label: "Credits",
              icon: "credit-card",
              active: args.active === "credits",
              onClick: () => ctx.set("active", "credits"),
              testId: "console-nav-credits"
            }
          ]
        },
        {
          key: "supply",
          label: "Supply",
          items: [
            {
              label: "Swarm",
              icon: "rings",
              active: args.active === "swarm",
              onClick: () => ctx.set("active", "swarm"),
              testId: "console-nav-swarm"
            },
            {
              label: "Earn",
              icon: "activity",
              active: args.active === "earn",
              indicator: args.earning ? "working" : "idle",
              onClick: () => ctx.set("active", "earn"),
              testId: "console-nav-earn"
            }
          ]
        }
      ],
      bottomLinks: [
        { label: "Chat", href: "/chat", icon: "message-square" },
        { label: "Models", href: "/models", icon: "layers" },
        { label: "Docs", href: "/docs", icon: "file-text", native: true }
      ],
      topbarRight: h.div.class("oa-mc-header-stats").children(
        h.div.class("oa-mc-stat-inline").children(
          RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
          InlinePair(h, { primary: "148", muted: "online" })
        ),
        h.span.class("oa-mc-balance").children("$24.50")
      ),
      main: h.main.class("oa-mc-main").children(
        h.div.class("oa-mc-column").children(
          InlinePair(h, {
            primary: "Unified console",
            muted: "Darklit v2",
            separator: "·",
            size: "body"
          })
        )
      ),
      rightPanel: h.div.class("oa-pg-right-section").children(
        InlinePair(h, { primary: "Plane", muted: "Auto", separator: "·" })
      ),
      rightPanelLabel: "Console inspector"
    }),
  stories: {
    Default: {
      budget: { words: 35 },
      play: ({ play, Locator }) => play.expect(Locator.testId("platform-console-shell")).toExist()
    },
    WithInspector: {
      args: { leftOpen: false, rightOpen: true },
      budget: { words: 25 },
      play: ({ play, Locator }) => play.expect(Locator.testId("platform-console-shell")).toExist()
    },
    RailCollapsed: {
      args: { leftOpen: false, rightOpen: false },
      budget: { words: 20 },
      play: ({ play, Locator }) => play.expect(Locator.testId("console-left-rail")).toBeAbsent()
    },
    SupplyActive: {
      args: { active: "earn", rightOpen: false },
      budget: { words: 30 },
      play: ({ play, Locator }) => play.expect(Locator.testId("console-nav-earn")).toExist()
    }
  }
})
