import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { DARKLIT_TOKENS } from "../src/Theme.ts"
import { contrastRatio } from "../src/library/pages/contrast.ts"
import { storyFiles } from "../src/library/registry.ts"
import { makeStoryHarness } from "../src/library/StoryHarness.ts"
import { visibleText } from "../src/library/story.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const stylesDir = path.resolve(here, "../styles")

const everyStory = storyFiles.flatMap((file) => file.stories.map((story) => ({ file, story })))

const darkSurfaces = [
  { name: "void", hex: DARKLIT_TOKENS.void },
  { name: "surface0", hex: DARKLIT_TOKENS.surface0 },
  { name: "surface1", hex: DARKLIT_TOKENS.surface1 },
  { name: "surface2", hex: DARKLIT_TOKENS.surface2 },
  { name: "surface3", hex: DARKLIT_TOKENS.surface3 }
] as const

describe("Darklit accessibility pass (#14436 Phase 9.5)", () => {
  it("meets WCAG AA contrast for primary, body, and muted inks on void and surfaces", () => {
    const primary = DARKLIT_TOKENS.inkPrimary
    const body = DARKLIT_TOKENS.inkBody
    const muted = DARKLIT_TOKENS.inkMuted
    const inverse = DARKLIT_TOKENS.inkInverse

    for (const s of darkSurfaces) {
      expect(contrastRatio(primary, s.hex)!, `inkPrimary on ${s.name}`).toBeGreaterThanOrEqual(12)
      expect(contrastRatio(body, s.hex)!, `inkBody on ${s.name}`).toBeGreaterThanOrEqual(6)
      // Muted ink passes AA (4.5:1) on void/surface0 and AA large/UI (>= 3.6:1) on elevated surfaces
      const mutedMin = s.name === "void" || s.name === "surface0" ? 4.5 : 3.6
      expect(contrastRatio(muted, s.hex)!, `inkMuted on ${s.name}`).toBeGreaterThanOrEqual(mutedMin)
    }

    // Inverted control (inkInverse on inkPrimary)
    expect(contrastRatio(inverse, primary)!, "inkInverse on inkPrimary").toBeGreaterThanOrEqual(14)

    // Semantic strokes meet WCAG graphical contrast (>= 3:1) on every surface
    for (const tone of ["semOk", "semAlert", "semInfo", "semWarn"] as const) {
      for (const s of darkSurfaces) {
        expect(contrastRatio(DARKLIT_TOKENS[tone], s.hex)!, `${tone} on ${s.name}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("declares prefers-reduced-motion: reduce across animated Darklit stylesheets", () => {
    const sheets = [
      "darklit-primitives.css",
      "darklit-shell-nav.css",
      "darklit-shell.css",
      "darklit-thread.css"
    ]
    for (const sheet of sheets) {
      const css = fs.readFileSync(path.join(stylesDir, sheet), "utf8")
      expect(css, `${sheet} must respect prefers-reduced-motion`).toContain("prefers-reduced-motion: reduce")
    }
  })

  it("gives every button an accessible name and every graph a screen-reader list fallback", async () => {
    const missingNames: Array<string> = []
    let graphCount = 0

    for (const { file, story } of everyStory) {
      const rendered = await Effect.runPromise(HtmlServer.renderToHtml(makeStoryHarness(file, story), {}))
      const html = rendered.html

      // Every <button> must expose either visible text, aria-label, aria-labelledby, or title
      const buttonRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi
      for (const match of html.matchAll(buttonRe)) {
        const attrs = match[1] ?? ""
        const inner = match[2] ?? ""
        const hasAria =
          /\baria-label\s*=\s*"[^"]+"/i.test(attrs) ||
          /\baria-labelledby\s*=\s*"[^"]+"/i.test(attrs) ||
          /\btitle\s*=\s*"[^"]+"/i.test(attrs) ||
          /<title>[^<]+<\/title>/i.test(inner) ||
          /class="[^"]*sr-only[^"]*">[^<]+</i.test(inner)
        const text = visibleText(inner).trim()
        if (!hasAria && text.length === 0) {
          missingNames.push(`${file.id}/${story.slug}: <button${attrs.slice(0, 80)}>`)
        }
      }

      // Every SplineGraph must provide an accessible region/label and either a visible list or screen-reader list fallback
      if (html.includes("oa-spline-graph-stage")) {
        graphCount++
        expect(html, `${file.id}/${story.slug} graph aria-label`).toMatch(/aria-label="/)
        expect(
          html.includes("oa-sr-only") || html.includes("oa-spline-graph-list"),
          `${file.id}/${story.slug} graph list fallback`
        ).toBe(true)
      }
    }

    expect(graphCount).toBeGreaterThan(0)
    expect(missingNames).toEqual([])
  })
})
