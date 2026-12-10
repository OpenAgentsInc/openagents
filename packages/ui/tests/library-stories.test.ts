import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { storyFiles } from "../src/library/registry.ts"
import { control, countStoryWords, countWords, defineStories, slugify, visibleText } from "../src/library/story.ts"
import { makeStoryHarness } from "../src/library/StoryHarness.ts"

const everyStory = storyFiles.flatMap((file) => file.stories.map((story) => ({ file, story })))

describe("component library: story format (#14429)", () => {
  it("slugs titles the way deep links spell them", () => {
    expect(slugify("RingGlyph")).toBe("ring-glyph")
    expect(slugify("Space and radius")).toBe("space-and-radius")
    expect(slugify("OAComposer")).toBe("oa-composer")
  })

  it("counts the words a person reads, not markup, glyphs or screen-reader text", () => {
    expect(countWords("<p>No threads</p>")).toBe(2)
    expect(countWords("<button><svg><title>Close</title></svg><span class=\"sr-only\">Close panel</span>+</button>"))
      .toBe(0)
    expect(countWords("<div>○ <b>Name</b> — $48.72</div><style>.a{color:red}</style>")).toBe(2)
    expect(countWords("<div data-words=\"skip\"><p>ignored words here</p></div><p>kept</p>")).toBe(1)
    expect(visibleText("a&amp;b <br> c")).toBe("a&b c")
  })

  it("expands a matrix over select options and booleans", () => {
    const file = defineStories({
      group: "Primitives",
      title: "Probe",
      args: {
        size: control.select([10, 12, 14], 10),
        on: control.boolean(),
        label: control.text("x")
      },
      render: (h, args) => h.span(`${args.label}${args.size}${args.on ? "!" : ""}`),
      stories: { Default: {}, Matrix: { matrix: { size: "*", on: "*" } }, Listed: { matrix: { size: [12] } } }
    })
    expect(file.id).toBe("primitives/probe")
    expect(file.stories.map((story) => story.slug)).toEqual(["default", "matrix", "listed"])
    const matrix = file.stories[1]?.matrix
    expect(matrix?.columns).toEqual(["false", "true"])
    expect(matrix?.rows.map((row) => row.label)).toEqual(["10", "12", "14"])
    expect(matrix?.rows[2]?.cells[1]?.args).toEqual({ size: 14, on: true })
    expect(file.stories[2]?.matrix?.rows).toHaveLength(1)
    expect(() =>
      defineStories({
        group: "Primitives",
        title: "Bad",
        args: { label: control.text("x") },
        render: (h) => h.span("x"),
        stories: { Matrix: { matrix: { label: "*" } } }
      })
    ).toThrow(/needs a select or boolean control/)
  })
})

describe("component library: every story (#14429)", () => {
  it("has unique ids and at least one story per file", () => {
    expect(storyFiles.length).toBeGreaterThan(0)
    expect(new Set(storyFiles.map((file) => file.id)).size).toBe(storyFiles.length)
    for (const file of storyFiles) {
      expect(new Set(file.stories.map((story) => story.slug)).size, file.id).toBe(file.stories.length)
    }
  })

  it("caps story word budgets to Darklit ceilings so stories cannot self-grant bloated budgets", () => {
    // Frozen shrinking allowlist for dense multi-node stress fixtures only.
    const legacyCeilingOverrides: Readonly<Record<string, number>> = {
      "patterns/spline-graph/sixty": 110,
      "patterns/spline-graph/selected": 110,
      "patterns/spline-graph/list": 110,
      "screens/chat-info-sidebar": 60
    }
    for (const { file, story } of everyStory) {
      if (story.budget === undefined) continue
      const key = `${file.id}/${story.slug}`
      const ceiling =
        legacyCeilingOverrides[key] ??
        legacyCeilingOverrides[file.id] ??
        (file.group === "Primitives" ? 35 : 45)
      expect(
        story.budget,
        `${key} declares budget.words=${story.budget}, exceeding Darklit ceiling (${ceiling})`
      ).toBeLessThanOrEqual(ceiling)
    }
  })

  it.each(everyStory.map((entry) => [`${entry.file.id}/${entry.story.slug}`, entry] as const))(
    "%s renders on the server within its word budget",
    async (_id, { file, story }) => {
      const rendered = await Effect.runPromise(HtmlServer.renderToHtml(makeStoryHarness(file, story), {}))
      expect(rendered.html).toContain("data-testid=\"library-story\"")
      if (story.budget !== undefined) {
        const words = countStoryWords(rendered.html)
        expect(
          words,
          `${file.title} / ${story.name} renders ${words} words: "${visibleText(rendered.html)}". Budget ${story.budget}.`
        ).toBeLessThanOrEqual(story.budget)
      }
    }
  )

  const withPlay = everyStory.filter((entry) => entry.story.play !== undefined)
  it.each(withPlay.map((entry) => [`${entry.file.id}/${entry.story.slug}`, entry] as const))(
    "%s passes its play",
    async (_id, { file, story }) => {
      await Effect.runPromise(
        Effect.gen(function*() {
          const play = yield* HtmlPlay.make(makeStoryHarness(file, story), {})
          if (story.play !== undefined) yield* story.play({ play, Locator, HtmlLocator })
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    }
  )
})
