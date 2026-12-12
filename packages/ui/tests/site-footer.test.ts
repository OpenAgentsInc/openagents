import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import { SiteFooter } from "../src/SiteFooter.ts"
import { renderView } from "./darklit-helpers.ts"

describe("SiteFooter component", () => {
  it("registers SiteFooter in the /library story registry", () => {
    const story = resolveStory("patterns", "site-footer")
    expect(story?.file.title).toBe("SiteFooter")
    expect(story?.file.covers).toContain("SiteFooter")
    expect(storyFiles.some((f) => f.id === "patterns/site-footer")).toBe(true)
  })

  it("renders a 4-column editorial footer with an auth-gated Playground login cue", async () => {
    const html = await renderView((h) =>
      SiteFooter(h, {
        brandName: "OpenAgents",
        mission: "Open frontier models and coding agents.",
        columns: [
          {
            heading: "Platform",
            links: [
              { label: "Models", href: "/models" },
              { label: "Swarm", href: "/swarm" },
              { label: "Playground", href: "/playground", requiresAuth: true }
            ]
          },
          {
            heading: "Company",
            links: [
              { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true },
              { label: "Terms", href: "/terms", native: true }
            ]
          }
        ],
        copyright: "© 2026 OpenAgents, Inc.",
        bottomNote: "Made in Austin, Texas"
      })
    )

    expect(html).toContain('data-variant="columns"')
    expect(html).toContain("OpenAgents")
    expect(html).toContain("Platform")
    expect(html).toContain('data-testid="site-footer-playground"')
    expect(html).toContain('data-requires-auth="true"')
    expect(html).toContain('aria-label="Playground (Log in required)"')
    expect(html).toContain("oa-footer-auth-icon")
    expect(html).not.toContain("Log in</span>")
    expect(html).toContain("Made in Austin, Texas")
  })

  it("renders centered, compact, and call-to-action variants", async () => {
    const withCta = await renderView((h) =>
      SiteFooter(h, {
        copyright: "© 2026 OpenAgents, Inc.",
        columns: [{ heading: "Platform", links: [{ label: "Models", href: "/models" }] }],
        cta: {
          eyebrow: "Get started",
          headline: "Build with OpenAgents.",
          primaryCta: { label: "Get started", href: "/chat" }
        }
      })
    )
    expect(withCta).toContain("oa-footer-cta-band")
    expect(withCta).toContain("Build with OpenAgents.")

    const centered = await renderView((h) =>
      SiteFooter(h, {
        variant: "centered",
        copyright: "© 2026 OpenAgents, Inc.",
        links: [{ label: "Terms", href: "/terms" }]
      })
    )
    expect(centered).toContain('data-variant="centered"')

    const compact = await renderView((h) =>
      SiteFooter(h, {
        variant: "compact",
        copyright: "© 2026 OpenAgents, Inc.",
        links: [{ label: "Terms", href: "/terms" }]
      })
    )
    expect(compact).toContain('data-variant="compact"')
  })
})
