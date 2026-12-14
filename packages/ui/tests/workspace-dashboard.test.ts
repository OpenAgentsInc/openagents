import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import { formatComposerModelLabel } from "../src/ModelPicker.ts"
import { SidebarTeamSwitcher } from "../src/Sidebar.ts"
import { WorkspaceDashboard } from "../src/WorkspaceDashboard.ts"
import { renderView } from "./darklit-helpers.ts"

describe("WorkspaceDashboard & DashboardActionCard", () => {
  it("registers WorkspaceDashboard in the /library story registry with all variants", () => {
    const resolved = resolveStory("screens", "workspace-dashboard")
    expect(resolved?.file.title).toBe("WorkspaceDashboard")
    expect(resolved?.file.covers).toEqual(
      expect.arrayContaining(["WorkspaceDashboard", "DashboardActionCard"])
    )
    expect(resolved?.file.stories.map((s) => s.slug)).toEqual(
      expect.arrayContaining(["welcome", "new-member", "all-clear", "active-queue", "sidebar-collapsed"])
    )
    expect(storyFiles.some((f) => f.id === "screens/workspace-dashboard")).toBe(true)
  })

  it("renders the Day-0 new-member state cleanly on SSR", async () => {
    const html = await renderView((h) =>
      WorkspaceDashboard(h, {
        greetingLead: "Welcome",
        greetingName: "Chris",
        summaryLead: "Your workspace is empty and ready.",
        summaryCountLine: "Three quick steps to get your first agent running.",
        sidebarOpen: true,
        activeNav: "home",
        selectedItemId: "connect-github",
        queueItems: [
          {
            id: "connect-github",
            title: "Connect a GitHub repository",
            project: "Setup",
            reason: "first project",
            age: "now",
            icon: "git-branch",
            cardKind: "setup",
            promptLabel: "GitHub",
            promptBody: "Link a repository so agents can open draft PRs.",
            actions: [{ label: "Connect GitHub", href: "/api/auth/github/connect", primary: true }]
          }
        ],
        projects: [],
        creditsLabel: "$0.00",
        composerDraft: ""
      })
    )
    expect(html).toContain("Connect a GitHub repository")
    expect(html).not.toContain("Pulse")
    expect(html).not.toContain("No projects yet.")
    expect(html).toContain("No projects connected yet")
    expect(html).toContain("$0.00")
  })

  it("renders the All Clear empty state card when queue is empty", async () => {
    const html = await renderView((h) =>
      WorkspaceDashboard(h, {
        greetingLead: "Good afternoon,",
        greetingName: "Chris",
        summaryLead: "Checked across your projects and machines.",
        summaryCountLine: "Nothing needs your attention right now.",
        sidebarOpen: true,
        activeNav: "home",
        queueItems: [],
        projects: [{ id: "core", name: "openagents", group: "personal", icon: "git-branch", age: "12m" }],
        emptyCard: {
          title: "All clear",
          body: "No approvals waiting.",
          primaryLabel: "Start a chat",
          primaryHref: "/chat"
        },
        composerDraft: ""
      })
    )
    expect(html).toContain("Nothing waiting on you.")
    expect(html).toContain("All clear")
    expect(html).toContain("Start a chat")
  })

  it("renders the Welcome layout with quick-action buttons above the bottom composer", async () => {
    const html = await renderView((h) =>
      WorkspaceDashboard(h, {
        layout: "welcome",
        greetingLead: "Welcome",
        greetingName: "Chris",
        summaryLead: "Let's get started.",
        summaryCountLine: "",
        sidebarOpen: true,
        activeNav: "home",
        queueItems: [],
        projects: [],
        creditsLabel: "$0.00",
        quickActions: [
          { id: "github", label: "Connect GitHub repo", icon: "git-branch", href: "/api/auth/github/connect" },
          { id: "local", label: "Run locally", icon: "laptop", href: "/download" }
        ],
        teamSwitcher: SidebarTeamSwitcher(h, {
          key: "test-team",
          teams: [{ id: "team_oa", label: "OpenAgents" }],
          activeTeamId: null,
          onPickTeam: () => undefined as never,
          onAction: () => undefined as never,
          testId: "dashboard-team-switcher"
        }),
        composerDraft: "",
        composerPlaceholder: "What are you trying to accomplish?"
      })
    )
    expect(html).toContain("dashboard-welcome-stage")
    expect(html).toContain("dashboard-quick-actions")
    expect(html).toContain("dashboard-team-switcher")
    expect(html).toContain("dashboard-search-trigger")
    expect(html).toContain("Personal")
    expect(html).toContain("Connect GitHub repo")
    expect(html).toContain("What are you trying to accomplish?")
    expect(html).not.toContain("Welcome,")
    expect(html).not.toContain("Pulse")
    expect(html).not.toContain("Skills")
    expect(html).not.toContain("oa-dash-agent-pill")
    expect(html).not.toContain("No projects yet.")
  })

  it("renders the thread stage and new-chat button when an active thread is provided", async () => {
    const html = await renderView((h) =>
      WorkspaceDashboard(h, {
        layout: "welcome",
        greetingLead: "Welcome",
        greetingName: "Chris",
        summaryLead: "Let's get started.",
        summaryCountLine: "",
        sidebarOpen: true,
        activeNav: "home",
        queueItems: [],
        projects: [],
        creditsLabel: "$0.00",
        onNewChat: undefined as never,
        thread: h.div
          .class("oa-dash-thread-list")
          .children(
            h.div.class("oa-dash-msg-assistant").children("Streamed reply from Psionic Qwen 4 Abliterated")
          )
      })
    )
    expect(html).toContain("dashboard-thread-stage")
    expect(html).toContain("Streamed reply from Psionic Qwen 4 Abliterated")
    expect(html).not.toContain("dashboard-welcome-stage")
  })

  it("renders sidebar nav, new chat, settings, and credits as real anchor links even with SPA handlers", async () => {
    const html = await renderView((h) =>
      WorkspaceDashboard(h, {
        layout: "welcome",
        greetingLead: "Welcome",
        greetingName: "Chris",
        summaryLead: "Let's get started.",
        summaryCountLine: "",
        sidebarOpen: true,
        activeNav: "home",
        queueItems: [],
        projects: [],
        creditsLabel: "$501.45",
        onNewChat: { _tag: "NewChat" },
        onSelectNav: (nav) => ({ _tag: "Nav", nav })
      })
    )
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>.*Home/)
    expect(html).toMatch(/<a[^>]*href="\/projects"[^>]*>.*Projects/)
    expect(html).toMatch(/<a[^>]*href="\/playground"[^>]*>.*Playground/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/api-keys"[^>]*>.*API keys/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/usage"[^>]*>.*Usage/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/billing"[^>]*>.*Billing/)
    expect(html).toMatch(/<a[^>]*href="\/settings"[^>]*>.*Settings/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/billing"[^>]*data-testid="dashboard-balance-card"/)
    expect(html).toContain("$501.45")
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*data-testid="dashboard-new-chat"/)
  })

  it("formats selected model chips using user-facing shortLabel abbreviations when provided", () => {
    expect(
      formatComposerModelLabel(
        {
          id: "psionic-qwen4",
          name: "Psionic Qwen 4 Abliterated",
          shortLabel: "PQ4A"
        },
        "psionic-qwen4"
      )
    ).toEqual({ model: "PQ4A" })
  })
})
