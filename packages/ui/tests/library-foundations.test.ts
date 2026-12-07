import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { contrastRatio, formatRatio, parseColor } from "../src/library/pages/contrast.ts"
import { screenBudgets, slotBudgets } from "../src/library/pages/copyBudgets.ts"
import { resolveStory, storyTree } from "../src/library/registry.ts"
import { countWordsInText } from "../src/library/story.ts"
import { makeStoryHarness } from "../src/library/StoryHarness.ts"
import { libraryTokenNames, motionTokens, radiusTokens, typeTokens } from "../src/library/tokens.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const referenceCss = fs.readFileSync(path.resolve(here, "../../../docs/design/tokens.limit.css"), "utf8")

const referenceValue = (name: string): string | undefined =>
  new RegExp(`${name}:\\s*([^;]+);`).exec(referenceCss)?.[1]?.trim()

describe("component library: foundations (#14429)", () => {
  it("has the eight foundations pages, first in the tree", () => {
    expect(storyTree[0]?.group).toBe("Foundations")
    expect(storyTree[0]?.files.map((file) => file.title)).toEqual([
      "Blueprints",
      "Colour",
      "Copy",
      "Icons",
      "Motion",
      "Ring",
      "Space and radius",
      "Type"
    ])
    expect(resolveStory("foundations", "space-and-radius")?.file.title).toBe("Space and radius")
  })

  it("names only tokens that the reference stylesheet defines", () => {
    expect(libraryTokenNames.length).toBeGreaterThan(20)
    const unknown = libraryTokenNames.filter((name) => referenceValue(name) === undefined)
    expect(unknown).toEqual([])
  })

  it("keeps its fallback sizes, radii and durations equal to the reference stylesheet", () => {
    for (const step of typeTokens) {
      expect(Number.parseFloat(referenceValue(step.name) ?? "") * 16, step.name).toBe(step.size)
    }
    for (const radius of radiusTokens.filter((entry) => entry.name.startsWith("--"))) {
      expect(referenceValue(radius.name), radius.name).toBe(`${radius.px}px`)
    }
    for (const step of motionTokens) {
      expect(referenceValue(step.name), step.name).toBe(`${step.ms}ms`)
    }
  })

  it("renders token values and contrast from the live tokens, and renders without them", async () => {
    const resolved = resolveStory("foundations", "colour")
    expect(resolved).toBeDefined()
    if (resolved === undefined) return
    const bare = await Effect.runPromise(
      HtmlServer.renderToHtml(makeStoryHarness(resolved.file, resolved.story), {})
    )
    expect(bare.html).toContain("--oa-ink-primary")
    expect(bare.html).not.toContain(":1</span>")

    const tokens = Object.fromEntries(libraryTokenNames.map((name) => [name, referenceValue(name) ?? ""]))
    const live = await Effect.runPromise(
      HtmlServer.renderToHtml(makeStoryHarness(resolved.file, resolved.story, { tokens }), {})
    )
    expect(live.html).toContain(tokens["--oa-surface-1"])
    expect(live.html).toContain(formatRatio(contrastRatio(tokens["--oa-ink-primary"] ?? "", tokens["--oa-void"] ?? "")))
  })

  it("computes WCAG contrast from computed colours", () => {
    expect(parseColor("rgb(255, 255, 255)")).toEqual([255, 255, 255])
    expect(parseColor("rgba(0 0 0 / 0.5)")).toEqual([0, 0, 0])
    expect(parseColor("#fff")).toEqual([255, 255, 255])
    expect(parseColor("var(--x)")).toBeUndefined()
    expect(formatRatio(contrastRatio("rgb(255,255,255)", "rgb(0,0,0)"))).toBe("21.0:1")
    expect(formatRatio(contrastRatio("nope", "rgb(0,0,0)"))).toBe("")
    // Body ink on the void must pass 4.5:1 (DESIGN-BIBLE.md Part 7).
    const body = contrastRatio(referenceValue("--oa-ink-body") ?? "", referenceValue("--oa-void") ?? "")
    expect(body).toBeGreaterThan(4.5)
  })

  it("every good copy example fits its slot budget and every bad one breaks it", () => {
    for (const entry of slotBudgets) {
      expect(countWordsInText(entry.good), `${entry.slot} good`).toBeLessThanOrEqual(entry.words)
      expect(countWordsInText(entry.bad), `${entry.slot} bad`).toBeGreaterThan(entry.words)
    }
    expect(screenBudgets.find((entry) => entry.screen === "Inspector")?.words).toBe(35)
  })
})
