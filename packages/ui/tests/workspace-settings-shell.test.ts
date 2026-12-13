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

  it("renders the Back button, grouped settings navigation, and page body on SSR", async () => {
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
    expect(html).toContain("Back")
    expect(html).toContain("settings-nav-general")
    expect(html).toContain("settings-nav-accounts")
    expect(html).toContain("settings-nav-connectors")
    expect(html).toContain("Connectors")
    expect(html).toContain("settings-nav-usage")
    expect(html).toContain("settings-nav-keybindings")
    expect(html).toContain("Profile details")
  })
})
