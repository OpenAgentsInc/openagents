import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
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
      expect.arrayContaining(["new-member", "all-clear", "active-queue", "sidebar-collapsed"])
    )
    expect(storyFiles.some((f) => f.id === "screens/workspace-dashboard")).toBe(true)
  })

  it("renders the Day-0 new-member state cleanly on SSR", async () => {
    const html = await renderView((h) =>
      WorkspaceDashboard(h, {
        greetingLead: "Welcome,",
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
        composerDraft: "",
        composerMode: "cloud"
      })
    )
    expect(html).toContain("Connect a GitHub repository")
    expect(html).toContain("No projects yet.")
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
        composerDraft: "",
        composerMode: "local"
      })
    )
    expect(html).toContain("Nothing waiting on you.")
    expect(html).toContain("All clear")
    expect(html).toContain("Start a chat")
  })
})
