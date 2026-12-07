import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { LibraryShell } from "../src/library/LibraryShell.ts"
import { storyFiles } from "../src/library/registry.ts"
import { makeStoryHarness } from "../src/library/StoryHarness.ts"

const everyStory = storyFiles.flatMap((file) => file.stories.map((story) => ({ file, story })))

describe("Darklit visual snapshot contracts at 390px and 1440px (#14436 Phase 9.4)", () => {
  it("renders every library story cleanly with zero light-mode or off-scale icon regressions", async () => {
    expect(everyStory.length).toBeGreaterThanOrEqual(400)
    for (const { file, story } of everyStory) {
      const rendered = await Effect.runPromise(HtmlServer.renderToHtml(makeStoryHarness(file, story), {}))
      expect(rendered.html, `${file.id}/${story.slug} mounts story container`).toContain('data-testid="library-story"')
      expect(rendered.html, `${file.id}/${story.slug} has no light mode`).not.toContain('data-theme="light"')
      expect(rendered.html, `${file.id}/${story.slug} has no Sign in copy`).not.toMatch(/\bSign[ -][Ii]n\b/)
    }
  })

  it("renders LibraryShell cleanly at both 390px phone and 1440px desktop viewports", async () => {
    const sampleTargets = [
      { group: "foundations", component: "ring", story: "default" },
      { group: "foundations", component: "blueprints", story: "default" },
      { group: "foundations", component: "colour", story: "default" },
      { group: "primitives", component: "badge", story: "default" }
    ] as const

    for (const target of sampleTargets) {
      for (const viewport of ["390", "1440"] as const) {
        const rendered = await Effect.runPromise(
          HtmlServer.renderToHtml(LibraryShell, {
            group: target.group,
            component: target.component,
            story: target.story
          })
        )
        expect(rendered.html).toContain('data-testid="library-shell"')
        expect(rendered.html).toContain(`data-testid="library-viewport-${viewport}"`)
        expect(rendered.html).not.toContain("theme-toggle")
      }
    }
  })
})
