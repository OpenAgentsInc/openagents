import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Docs", href: "/docs", native: true },
  { label: "Pricing", href: "/pricing", native: true },
  { label: "Download", href: "/download" }
] as const

const BENTOS = [
  {
    id: "product",
    preset: "two-row-asymmetric" as const,
    eyebrow: "Product",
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
        eyebrow: "Workspace",
        title: "Local or cloud sandboxes",
        summary: "Run locally at $0 compute or burst to parallel cloud sandboxes with live diffs.",
        media: {
          kind: "feed" as const,
          items: [
            { label: "Local sandbox", detail: "macOS Micro-VM and Linux seccomp", meta: "$0 compute", ring: { state: "semantic" as const, tone: "ok" as const } },
            { label: "Cloud sandboxes", detail: "Parallel repos, tests, and live diffs", meta: "streaming", ring: { state: "semantic" as const, tone: "ok" as const } },
            { label: "Action review", detail: "Policy checks before every external write", meta: "enforced", ring: { state: "semantic" as const, tone: "info" as const } }
          ]
        }
      }
    ]
  },
  {
    id: "platform",
    preset: "two-row-asymmetric" as const,
    eyebrow: "Platform",
    heading: "Models, sandboxes, and managed agents API",
    cards: [
      {
        key: "api",
        eyebrow: "API",
        title: "Full /v1 agents API",
        summary: "Drop-in Messages, Managed Agents, Sessions, Vaults, and MCP Apps over one endpoint.",
        media: {
          kind: "code" as const,
          tabs: [
            { name: "session.ts", active: true },
            { name: "v1/sessions" },
            { name: "vaults" }
          ],
          lines: [
            "const session = await openagents.v1.sessions.create({",
            "  agent: \"agent_coder_v1\",",
            "  environment: \"env_cloud_sandbox\",",
            "  vault: \"vlt_team_deploy\",",
            "  approval: \"action_review\"",
            "})"
          ]
        }
      },
      {
        key: "security",
        eyebrow: "Security",
        title: "Zero-secret proxy",
        summary: "Server-side encrypted vaults, confidential cloud GPUs, and zero retention by default.",
        media: {
          kind: "cluster" as const,
          centerIcon: "shield" as const,
          nodes: [
            { label: "Vaults", icon: "key" as const },
            { label: "Proxy", icon: "shield" as const },
            { label: "Cloud", icon: "cloud" as const },
            { label: "ZDR", ring: { state: "semantic" as const, tone: "ok" as const } }
          ]
        }
      },
      {
        key: "extensible",
        eyebrow: "Extensible",
        title: "MCP, SDKs, and webhooks",
        summary: "Connect remote MCP servers, TypeScript and Python SDKs, and signed webhooks.",
        media: {
          kind: "cluster" as const,
          centerIcon: "code" as const,
          nodes: [
            { label: "MCP", icon: "terminal" as const },
            { label: "SDK", icon: "code" as const },
            { label: "Webhooks", icon: "zap" as const },
            { label: "OAuth", icon: "lock" as const }
          ]
        }
      },
      {
        key: "models",
        eyebrow: "Models",
        title: "Open frontier weights",
        summary: "Serve Psionic Qwen 4 Abliterated with 1M context on confidential GPUs or your own hardware.",
        media: {
          kind: "feed" as const,
          items: [
            { label: "Psionic Qwen 4 Abliterated", detail: "1M context, open weights", meta: "live", ring: { state: "semantic" as const, tone: "ok" as const } },
            { label: "Qwen 4 Abliterated", detail: "14-layer surgical removal", meta: "ready", ring: { state: "semantic" as const, tone: "ok" as const } },
            { label: "Local runtime", detail: "Apple Silicon and CUDA", meta: "offline", ring: { state: "semantic" as const, tone: "info" as const } }
          ]
        }
      }
    ]
  }
] as const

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
    subhead: control.text("Open models, agent workspaces, and developer infrastructure."),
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
              lead: "Introducing Psionic Qwen 4 Abliterated",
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
        bentos: BENTOS,
        footerCopy: "© 2026 OpenAgents, Inc.",
        footerMission: "Open models, agent workspaces, and developer infrastructure.",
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
