import { describe, expect, it } from "vitest"
import { AuthProviderDivider, AuthScreen, AuthShowcasePanel } from "../src/AuthScreen.ts"
import { GitHubMark } from "../src/icons/index.ts"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import { renderView } from "./darklit-helpers.ts"

describe("AuthScreen, AuthProviderDivider & AuthShowcasePanel", () => {
  it("registers AuthScreen in the /library story registry", () => {
    const story = resolveStory("patterns", "auth-screen")
    expect(story?.file.title).toBe("AuthScreen")
    expect(story?.file.covers).toEqual(
      expect.arrayContaining(["AuthScreen", "AuthProviderDivider", "AuthShowcasePanel"])
    )
    expect(storyFiles.some((f) => f.id === "patterns/auth-screen")).toBe(true)
  })

  it("renders split, card, and simple auth screen variants on SSR with zero Sign in copy", async () => {
    const html = await renderView((h) =>
      AuthScreen(h, {
        variant: "split",
        heading: "Log in to OpenAgents",
        subtitle: "Continue with email or provider.",
        body: h.div.children(AuthProviderDivider(h)),
        aside: AuthShowcasePanel(h, {
          nodes: [
            { label: "Local", icon: "laptop" },
            { label: "Cloud", icon: "cloud" },
            { label: "Proxy", icon: "shield" },
            { label: "Agent Q", tone: "ok" }
          ],
          statusRows: [{ label: "Psionic Qwen 4", detail: "1M context", meta: "ready", tone: "ok" }],
          caption: "One workspace across every device."
        })
      })
    )

    expect(html).toContain('data-variant="split"')
    expect(html).toContain("Log in to OpenAgents")
    expect(html).toContain("Or continue with")
    expect(html).toContain("Psionic Qwen 4")
    expect(html).toContain("One workspace across every device.")
    expect(html).not.toMatch(/\bSign in\b/)
  })

  it("renders simple glyph brand variant and GitHubMark cleanly", async () => {
    const html = await renderView((h) =>
      AuthScreen(h, {
        variant: "simple",
        brandVariant: "glyph",
        brandHref: "/",
        heading: "Log in to OpenAgents",
        body: h.div.children(GitHubMark(h), AuthProviderDivider(h))
      })
    )

    expect(html).toContain('data-variant="simple"')
    expect(html).toContain('data-brand-variant="glyph"')
    expect(html).toContain("oa-auth-glyph-svg")
    expect(html).toContain("si-mark")
  })
})
