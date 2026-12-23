import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { LibraryShell } from "../src/library/LibraryShell.ts"
import { libraryPath, resolveStory, storyFiles, storyTree } from "../src/library/registry.ts"
import { countWords } from "../src/library/story.ts"

const badge = { group: "primitives", component: "badge", story: null }

const run = <A>(effect: Effect.Effect<A, unknown, TestHost.TestHost | import("effect").Scope.Scope>) =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(TestHost.layer())))

describe("component library: shell (#14429)", () => {
  it("resolves deep links and falls back to the first story", () => {
    expect(resolveStory("primitives", "badge", "matrix")?.story.name).toBe("Matrix")
    expect(resolveStory("primitives", "badge")?.story.name).toBe("Default")
    expect(resolveStory("primitives", "badge", "nope")?.story.name).toBe("Default")
    expect(resolveStory()?.file).toBe(storyFiles[0])
    expect(resolveStory("nope", "nope")?.file).toBe(storyFiles[0])
    const file = resolveStory("primitives", "badge")!.file
    expect(libraryPath(file)).toBe("/library/primitives/badge")
    expect(libraryPath(file, file.stories.find((story) => story.slug === "matrix"))).toBe(
      "/library/primitives/badge/matrix"
    )
    expect(storyTree.map((entry) => entry.group)).toContain("Primitives")
  })

  it("renders the tree, the canvas and the inspector on the server, with the component name as its only heading", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(LibraryShell, badge))
    expect(html).toContain("data-testid=\"library-shell\"")
    expect(html).toContain("data-story=\"primitives/badge/default\"")
    expect(html).toContain("data-library-frame=\"primitives/badge/default\"")
    expect(html).toContain("href=\"/library/primitives/badge/matrix\"")
    expect(html).toContain("role=\"tree\"")
    expect(html.match(/<h1/g)).toHaveLength(1)
    expect(html).toMatch(/<h1[^>]*>Badge<\/h1>/)
    // Darklit only: no theme switch. No page scroll: the shell is a fixed viewport.
    expect(html).not.toMatch(/theme-toggle|ThemeToggle/)
    expect(html).toContain("oa-lib-shell")
  })

  it("keeps its own chrome to the breadcrumb trail, tree labels and values", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(LibraryShell, badge))
    const bar = html.slice(html.indexOf("<header"), html.indexOf("</header>"))
    // Breadcrumb (Library > Primitives > Badge), Darklit/Arcade/Psionic theme switcher, three viewports, three grounds.
    // The reduced-motion control and breadcrumb chevrons are glyphs.
    expect(bar).toContain('data-testid="library-breadcrumb"')
    expect(bar).toContain('href="/library"')
    expect(bar).toContain('href="/library/primitives"')
    expect(countWords(bar)).toBe(12)

    const matrix = await Effect.runPromise(
      HtmlServer.renderToHtml(LibraryShell, { ...badge, story: "matrix" })
    )
    const matrixBar = matrix.html.slice(matrix.html.indexOf("<header"), matrix.html.indexOf("</header>"))
    expect(matrixBar).toContain('href="/library/primitives/badge"')
    expect(matrixBar).toContain('data-testid="library-crumb-story"')
    expect(matrixBar).toContain(">Matrix<")
  })

  it("renders a matrix story as a grid", async () => {
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(LibraryShell, { ...badge, story: "matrix" })
    )
    expect(html).toContain("data-testid=\"library-matrix\"")
    expect(html.match(/data-words="cell"/g)).toHaveLength(9)
  })

  it("edits args from the controls, resets them, and switches viewport, ground and motion", async () => {
    await run(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(LibraryShell, badge)
        const canvas = Locator.testId("library-canvas")
        yield* play.expect(canvas).toHaveAttribute("data-viewport", "1440")
        yield* play.expect(Locator.testId("library-reset")).toBeAbsent()

        yield* play.click(Locator.testId("library-control-size-lg"))
        yield* play.expect(Locator.testId("library-control-size-lg")).toHaveAttribute("aria-pressed", "true")
        yield* play.expect(Locator.className("oa-badge")).toHaveAttribute("data-size", "lg")

        yield* play.click(Locator.testId("library-control-pill"))
        yield* play.expect(Locator.className("oa-badge")).toHaveAttribute("data-pill", "")

        yield* play.click(Locator.testId("library-reset"))
        yield* play.expect(Locator.className("oa-badge")).toHaveAttribute("data-size", "sm")
        yield* play.expect(Locator.testId("library-reset")).toBeAbsent()

        yield* play.click(Locator.testId("library-viewport-390"))
        yield* play.expect(canvas).toHaveAttribute("data-viewport", "390")
        yield* play.click(Locator.testId("library-ground-surface-1"))
        yield* play.expect(Locator.className("oa-lib-stage")).toHaveAttribute(
          "data-ground",
          "surface-1"
        )
        yield* play.click(Locator.testId("library-reduced-motion"))
        yield* play.expect(Locator.className("oa-lib-stage")).toHaveAttribute(
          "data-reduced-motion",
          "true"
        )
        yield* play.expect(Locator.testId("library-reduced-motion")).toHaveAttribute("aria-pressed", "true")

        yield* play.click(Locator.testId("library-color-theme-arcade"))
        yield* play.expect(Locator.testId("library-shell")).toHaveAttribute(
          "data-color-theme",
          "arcade"
        )
        yield* play.click(Locator.testId("library-color-theme-darklit"))
        yield* play.expect(Locator.testId("library-shell")).toHaveAttribute(
          "data-color-theme",
          "darklit"
        )

        yield* play.click(Locator.testId("library-nav-toggle"))
        yield* play.expect(Locator.testId("library-nav-toggle")).toHaveAttribute("aria-expanded", "false")
      })
    )
  })

  it("collapses and expands left sidebar group headings independently", async () => {
    await run(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(LibraryShell, badge)
        const primitivesToggle = Locator.testId("library-group-primitives")
        const patternsToggle = Locator.testId("library-group-patterns")

        // Active group starts expanded; sibling groups start collapsed.
        yield* play.expect(primitivesToggle).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(Locator.testId("library-nav-badge")).toExist()
        yield* play.expect(patternsToggle).toHaveAttribute("aria-expanded", "false")

        // Clicking an expanded heading collapses it and hides its items.
        yield* play.click(primitivesToggle)
        yield* play.expect(primitivesToggle).toHaveAttribute("aria-expanded", "false")
        yield* play.expect(Locator.testId("library-nav-badge")).toBeAbsent()

        // Clicking another heading expands it independently.
        yield* play.click(patternsToggle)
        yield* play.expect(patternsToggle).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(primitivesToggle).toHaveAttribute("aria-expanded", "false")

        // Re-expanding the first heading keeps both open at once.
        yield* play.click(primitivesToggle)
        yield* play.expect(primitivesToggle).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(patternsToggle).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(Locator.testId("library-nav-badge")).toExist()
      })
    )
  })
})
