import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import { WorkspaceSettingsShell } from "../src/WorkspaceSettingsShell.ts"
import { renderView } from "./darklit-helpers.ts"

describe("WorkspaceSettingsShell", () => {
  it("registers WorkspaceSettingsShell in /library with General, Accounts, and Credits stories", () => {
    const resolved = resolveStory("screens", "workspace-settings-shell")
    expect(resolved?.file.title).toBe("WorkspaceSettingsShell")
    expect(resolved?.file.stories.map((s) => s.slug)).toEqual(
      expect.arrayContaining(["general", "accounts", "credits"])
    )
    expect(storyFiles.some((f) => f.id === "screens/workspace-settings-shell")).toBe(true)
  })

  it("renders Back to chat in the footer and Log out in the sidebar nav on SSR", async () => {
    const html = await renderView((h) =>
      WorkspaceSettingsShell(h, {
        activeNav: "general",
        pageTitle: "General",
        sidebarOpen: true,
        creditsLabel: "$0.00",
        children: h.p("Profile details")
      })
    )
    expect(html).toContain("settings-back-btn")
    expect(html).toContain("Back to chat")
    expect(html).toContain("settings-logout-btn")
    expect(html).toContain("settings-nav-general")
    expect(html).toContain("settings-nav-accounts")
    expect(html).toContain("settings-nav-connectors")
    expect(html).toContain("Connectors")
    expect(html).toContain("settings-nav-usage")
    expect(html).toContain("settings-nav-keybindings")
    expect(html).toContain("Profile details")

    const navStart = html.indexOf("oa-settings-nav-groups")
    const footerStart = html.indexOf("oa-dash-sidebar-footer")
    expect(navStart).toBeGreaterThan(-1)
    expect(footerStart).toBeGreaterThan(navStart)

    const navHtml = html.slice(navStart, footerStart)
    const footerHtml = html.slice(footerStart)

    expect(navHtml).toContain("settings-logout-btn")
    expect(navHtml).not.toContain("settings-back-btn")
    expect(footerHtml).toContain("settings-back-btn")
    expect(footerHtml).toContain("Back to chat")
    expect(footerHtml).not.toContain("settings-logout-btn")
  })

  it("renders settings nav items, Back to chat, and credits as real anchor links even when SPA handlers are passed", async () => {
    const html = await renderView((h) =>
      WorkspaceSettingsShell(h, {
        activeNav: "usage",
        pageTitle: "Usage",
        sidebarOpen: true,
        creditsLabel: "$501.45",
        onBack: { _tag: "Back" },
        onSelectNav: (nav) => ({ _tag: "Nav", nav }),
        children: h.p("Usage body")
      })
    )
    expect(html).toMatch(/<a[^>]*href="\/settings"[^>]*data-testid="settings-nav-general"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/api-keys"[^>]*data-testid="settings-nav-api-keys"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/billing"[^>]*data-testid="settings-nav-billing"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/rate-limits"[^>]*data-testid="settings-nav-rate-limits"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/members"[^>]*data-testid="settings-nav-members"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/workspaces"[^>]*data-testid="settings-nav-workspaces"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/privacy"[^>]*data-testid="settings-nav-privacy"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/accounts"[^>]*data-testid="settings-nav-accounts"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/usage"[^>]*data-testid="settings-nav-usage"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/notifications"[^>]*data-testid="settings-nav-notifications"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/connectors"[^>]*data-testid="settings-nav-connectors"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/keybindings"[^>]*data-testid="settings-nav-keybindings"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/diagnostics"[^>]*data-testid="settings-nav-diagnostics"/)
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*data-testid="settings-back-btn"/)
    expect(html).toMatch(/<a[^>]*href="\/settings\/billing"[^>]*data-testid="settings-balance-card"/)
    expect(html).toContain("$501.45")
  })
})
