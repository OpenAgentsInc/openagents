import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Docs", href: "/docs", native: true },
  { label: "Pricing", href: "/pricing", native: true },
  { label: "Download", href: "/download" }
] as const

const BENTO = {
  preset: "three-row-asymmetric" as const,
  eyebrow: "Platform",
  heading: "One workspace for agents, projects, and teams",
  cards: [
    {
      key: "projects",
      eyebrow: "Projects",
      title: "Shared agent workspaces",
      summary: "Group repos, scoped memory, work graphs, and live canvases in one project.",
      media: {
        kind: "feed" as const,
        items: [
          { label: "Work graph", detail: "Specs, milestones, and linked PRs", meta: "active", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Scoped memory", detail: "Hybrid RAG across repos and docs", meta: "indexed", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Live canvases", detail: "Interactive MCP Apps and approvals", meta: "rev 14", ring: { state: "semantic" as const, tone: "info" as const } }
        ]
      }
    },
    {
      key: "teams",
      eyebrow: "Teams",
      title: "Multiplayer with Slack",
      summary: "Mention @OpenAgents in Slack with shared credits, vaults, and role approvals.",
      media: {
        kind: "cluster" as const,
        centerIcon: "users" as const,
        nodes: [
          { label: "Slack", icon: "message-square" as const },
          { label: "Vaults", icon: "lock" as const },
          { label: "Approvals", icon: "check-circle" as const },
          { label: "Roles", ring: { state: "semantic" as const, tone: "ok" as const } }
        ]
      }
    },
    {
      key: "clients",
      eyebrow: "Clients",
      title: "Desktop, web, mobile",
      summary: "Start a thread on desktop and approve diffs or questions on phone.",
      media: {
        kind: "device" as const,
        header: "prj_core · review",
        ring: { state: "working" as const },
        rows: [
          { label: "Tests passing", value: "42/42", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Action review", value: "approve", ring: { state: "semantic" as const, tone: "info" as const } },
          { label: "Live sync", value: "desktop", ring: { state: "semantic" as const, tone: "ok" as const } }
        ],
        footerLabel: "Approve pull request..."
      }
    },
    {
      key: "workspace",
      eyebrow: "Agent workspace",
      title: "Code, verify, ship",
      summary: "Run Agent Q locally or spawn parallel cloud sandboxes with live diffs and checks.",
      media: {
        kind: "code" as const,
        tabs: [
          { name: "workspace.ts", active: true },
          { name: "sandbox.diff" },
          { name: "checks" }
        ],
        lines: [
          "const project = await openagents.projects.get(\"prj_core\")",
          "const session = await project.sessions.spawn({",
          "  env: \"cloud-sandbox\",",
          "  vault: \"vlt_team_deploy\",",
          "  review: \"action_approval\"",
          "})"
        ]
      }
    },
    {
      key: "models",
      eyebrow: "Models",
      title: "Open frontier weights",
      summary: "Run Psionic Qwen 4 with 1M context in confidential cloud or locally.",
      media: {
        kind: "feed" as const,
        items: [
          { label: "Psionic Qwen 4", detail: "1M context, open weights", meta: "live", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Qwen 4 Abliterated", detail: "14-layer surgical removal", meta: "ready", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Local runtime", detail: "Apple Silicon and CUDA", meta: "offline", ring: { state: "semantic" as const, tone: "info" as const } }
        ]
      }
    },
    {
      key: "security",
      eyebrow: "Security",
      title: "Private by default",
      summary: "Zero-secret vaults, confidential cloud GPUs, and local hardware with zero retention.",
      media: {
        kind: "cluster" as const,
        centerIcon: "shield" as const,
        nodes: [
          { label: "Local", icon: "laptop" as const },
          { label: "Cloud", icon: "cloud" as const },
          { label: "Keys", icon: "key" as const },
          { label: "Scoped", ring: { state: "semantic" as const, tone: "ok" as const } }
        ]
      }
    }
  ]
} as const

const FOOTER_COLUMNS = [
  {
    heading: "Platform",
    links: [
      { label: "Models", href: "/models" },
      { label: "Swarm", href: "/swarm" },
      { label: "Playground", href: "/playground", requiresAuth: true }
    ]
  },
  {
    heading: "Documentation",
    links: [
      { label: "Quickstart", href: "/docs/quickstart", native: true },
      { label: "Sandboxes", href: "/docs/sandboxes", native: true },
      { label: "Agents", href: "/docs/agents", native: true }
    ]
  },
  {
    heading: "Resources",
    links: [
      { label: "Blog", href: "/blog" },
      { label: "Changelog", href: "/changelog" },
      { label: "Projects", href: "/p" }
    ]
  },
  {
    heading: "Company",
    links: [
      { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true },
      { label: "Terms", href: "/terms", native: true },
      { label: "Privacy", href: "/privacy", native: true }
    ]
  }
] as const

const FOOTER_LINKS = [
  { label: "Terms", href: "/terms", native: true },
  { label: "Privacy", href: "/privacy", native: true },
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true }
] as const

export default defineStories({
  group: "Screens",
  title: "LandingPage",
  covers: ["LandingPage", "LandingHeader", "LandingFooter"],
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted"],
  layout: "fill",
  args: {
    headline: control.text("Open frontier intelligence"),
    subhead: control.text("An agent workspace for shared projects, teams, and open models."),
    showAnnouncement: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      LandingPage(h, {
        brandName: "OpenAgents",
        headline: args.headline,
        subhead: args.subhead,
        navLinks: NAV_LINKS,
        loginLabel: "Log in",
        loginHref: "/login",
        primaryCtaLabel: "Get started",
        primaryCtaHref: "/chat",
        secondaryCtaLabel: "API",
        secondaryCtaHref: "/docs/api",
        secondaryCtaNative: true,
        announcement: args.showAnnouncement
          ? {
              lead: "Introducing Psionic Qwen 4",
              text: "Surgical 14-layer refusal removal, 1M context, and Confidential Cloud.",
              ctaLabel: "See announcement",
              href: "/blog/introducing-psionic-qwen-4-abliterated"
            }
          : undefined,
        releasePill: {
          tag: "Blog",
          label: "Introducing Psionic Qwen 4 Abliterated",
          href: "/blog/introducing-psionic-qwen-4-abliterated"
        },
        bento: BENTO,
        footerCopy: "© 2026 OpenAgents, Inc.",
        footerMission: "Shared agent workspaces, multiplayer team projects, and open frontier models.",
        footerBottomNote: "Made in Austin, Texas",
        footerColumns: FOOTER_COLUMNS,
        footerLinks: FOOTER_LINKS,
        navAriaLabel: "Primary",
        footerAriaLabel: "Footer",
        onAction: (name) => ctx.action(name)
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("landing-headline")).toExist()
    },
    WithAnnouncement: {
      args: {
        showAnnouncement: true
      }
    }
  },
  budget: { words: 0 }
})
