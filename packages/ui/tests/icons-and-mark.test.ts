import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
// The generator is the source of truth for the mark (docs/design/MARK.md).
import * as generator from "../../../scripts/generate-mark.mjs"
import {
  DEFAULT_ICON_SIZE,
  Icon,
  ICON_SIZES,
  ICON_STROKE_WIDTH,
  IconName,
  iconPathData,
  isIconSize
} from "../src/Icon.ts"
import {
  OpenAgentsMark,
  PsionicCodeMark,
  type OpenAgentsMarkOptions,
  type PsionicCodeMarkOptions
} from "../src/icons/brand-marks.ts"
import { PSIONIC_MARK, psionicStrokePaths } from "../src/icons/psionic-code-mark.ts"
import {
  DERIVED,
  MARK,
  markIconPaths,
  markSvg,
  outlinePaths,
  strokeForPx,
  strokePaths
} from "../src/icons/openagents-mark.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "../../..")

const NoMessage = UiSchema.TaggedEnum({ Noop: {} })

const render = (view: (h: Html.H<typeof NoMessage.Type>) => unknown): Promise<string> =>
  Effect.runPromise(
    HtmlServer.renderToHtml(
      Html.component({
        name: "IconTestHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: NoMessage,
        restore: false
      }).make({
        init: () => ({}),
        update: { Noop: ($) => $.model },
        view: view as never
      }),
      {}
    )
  ).then((rendered) => rendered.html.replace(/<!--[^>]*-->/g, ""))

const attrValues = (html: string, attr: string): ReadonlyArray<string> =>
  [...html.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, "g"))].map((m) => m[1]!)

const iconNames = IconName.literals as ReadonlyArray<IconName>

describe("OpenAgents mark geometry (@openagentsinc/ui, #14435)", () => {
  it("has the same numbers as scripts/generate-mark.mjs", () => {
    expect({ ...MARK }).toEqual({ ...generator.MARK })
    expect({ ...DERIVED }).toEqual({ ...generator.DERIVED })
  })

  it("builds the same paths and SVG as the generator", () => {
    expect(strokePaths()).toEqual(generator.strokePaths())
    expect(outlinePaths()).toEqual(generator.outlinePaths())
    expect(outlinePaths(strokeForPx(1.5, 16))).toEqual(
      generator.outlinePaths(generator.strokeForPx(1.5, 16))
    )
    for (const size of [14, 16, 20, 24]) {
      expect(strokeForPx(1.5, size)).toBe(generator.strokeForPx(1.5, size))
    }
    const cases = [
      {},
      { variant: "tile", size: 512 },
      { variant: "tile", tileRadius: 0, size: 1024 },
      { outline: true, title: "OpenAgents" },
      { size: 16, stroke: strokeForPx(1.5, 16) },
      { variant: "glyph", color: "#F5F5F7", size: 20 }
    ] as const
    for (const options of cases) {
      expect(markSvg(options)).toBe(generator.markSvg(options))
    }
  })

  it("matches the canonical paths in docs/design/MARK.md", () => {
    expect(strokePaths()).toEqual({ ring: "M22 18a18 18 0 1 0 20 0", bar: "M32 10v22" })
    expect(outlinePaths()).toEqual({
      ring: "M20.611 15.921A20.5 20.5 0 1 0 43.389 15.921A2.5 2.5 0 0 0 40.611 20.079A15.5 15.5 0 1 1 23.389 20.079A2.5 2.5 0 0 0 20.611 15.921Z",
      bar: "M29.5 10A2.5 2.5 0 0 1 34.5 10V32A2.5 2.5 0 0 1 29.5 32Z"
    })
  })

  it("draws the tile with the paths that apps/web/public/favicon.svg contains", () => {
    const favicon = readFileSync(path.join(repoRoot, "apps/web/public/favicon.svg"), "utf8")
    const paths = strokePaths()
    expect(attrValues(favicon, "d")).toEqual([paths.ring, paths.bar])
    expect(favicon).toContain(`viewBox="0 0 ${MARK.box} ${MARK.box}"`)
    expect(favicon).toContain(
      `<rect width="${MARK.box}" height="${MARK.box}" rx="${MARK.tileRadius}" fill="${MARK.tileFill}"/>`
    )
    expect(attrValues(favicon, "stroke-width")).toEqual([String(MARK.stroke), String(MARK.stroke)])
    expect(attrValues(favicon, "stroke").map((v) => v.toUpperCase())).toEqual([MARK.ink, MARK.ink])
    expect(attrValues(favicon, "stroke-linecap")).toEqual(["round", "round"])
  })
})

describe("OpenAgentsMark (@openagentsinc/ui, #14435)", () => {
  const mark = (options?: OpenAgentsMarkOptions) => render((h) => OpenAgentsMark(h, options))

  it("keeps the default tile byte-identical", async () => {
    expect(await mark()).toBe(
      '<svg class="lw-mark" viewBox="0 0 64 64" width="22" height="22" fill="none" aria-hidden="true" data-no-autosize="true">' +
        '<rect width="64" height="64" rx="14" fill="#000000"></rect>' +
        '<path d="M22 18a18 18 0 1 0 20 0" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round"></path>' +
        '<path d="M32 10v22" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round"></path>' +
        "</svg>"
    )
  })

  it("draws the glyph alone in currentColor", async () => {
    const html = await mark({ variant: "glyph", size: 32 })
    expect(html).not.toContain("<rect")
    expect(attrValues(html, "d")).toEqual(["M22 18a18 18 0 1 0 20 0", "M32 10v22"])
    expect(attrValues(html, "stroke")).toEqual(["currentColor", "currentColor"])
    expect(attrValues(html, "stroke-width")).toEqual(["5", "5"])
  })

  it("draws the outlined form as one filled path", async () => {
    const outlined = outlinePaths()
    const glyph = await mark({ variant: "glyph", outline: true })
    expect(attrValues(glyph, "d")).toEqual([`${outlined.ring}${outlined.bar}`])
    expect(glyph).toContain('fill="currentColor"')
    expect(glyph).not.toContain("stroke=")
    const tile = await mark({ outline: true })
    expect(tile).toContain("<rect")
    expect(tile).toContain('fill="#ffffff"')
  })

  it("takes an ink color and the icon-weight stroke", async () => {
    const html = await mark({ variant: "glyph", size: 16, color: "var(--oa-ink-primary)", stroke: strokeForPx(1.5, 16) })
    expect(attrValues(html, "stroke")).toEqual(["var(--oa-ink-primary)", "var(--oa-ink-primary)"])
    expect(attrValues(html, "stroke-width")).toEqual(["6", "6"])
  })
})

describe("PsionicCodeMark (@openagentsinc/ui)", () => {
  const psiMark = (options?: PsionicCodeMarkOptions) => render((h) => PsionicCodeMark(h, options))

  it("derives from OpenAgents MARK geometry with light-blue Psi prongs beside the vertical bar", async () => {
    expect(PSIONIC_MARK.box).toBe(MARK.box)
    expect(PSIONIC_MARK.cx).toBe(MARK.cx)
    expect(PSIONIC_MARK.ringRadius).toBe(MARK.ringRadius)
    expect(PSIONIC_MARK.stroke).toBe(MARK.stroke)

    const paths = psionicStrokePaths()
    const html = await psiMark({ variant: "glyph", size: 48 })
    expect(html).not.toContain("<rect")
    expect(attrValues(html, "d")).toEqual([paths.ring, paths.prongs, paths.bar])
    expect(attrValues(html, "stroke")).toEqual([
      "currentColor",
      "var(--oa-psionic-plasma)",
      "currentColor"
    ])
  })
})

describe("Icon (@openagentsinc/ui, #14429)", () => {
  it("documents 14, 16 and 20 as the sizes and 1.5 as the stroke", () => {
    expect(ICON_SIZES).toEqual({ inline: 14, standard: 16, touch: 20 })
    expect(DEFAULT_ICON_SIZE).toBe(16)
    expect(ICON_STROKE_WIDTH).toBe(1.5)
    expect([12, 14, 16, 18, 20, 24].filter(isIconSize)).toEqual([14, 16, 20])
  })

  it("renders every icon name as an outline at stroke 1.5 with round caps and joins", async () => {
    expect(iconNames.length).toBeGreaterThan(100)
    expect(new Set(iconNames).size).toBe(iconNames.length)
    for (const name of iconNames) {
      const html = await render((h) => Icon(h, { name }))
      expect(html.startsWith("<svg"), name).toBe(true)
      expect(html, name).toContain('viewBox="0 0 24 24"')
      expect(html, name).toContain('width="16" height="16"')
      expect(attrValues(html, "fill"), name).toEqual(["none"])
      expect(attrValues(html, "stroke"), name).toEqual(["currentColor"])
      expect(attrValues(html, "stroke-width"), name).toEqual(["1.5"])
      expect(attrValues(html, "stroke-linecap"), name).toEqual(["round"])
      expect(attrValues(html, "stroke-linejoin"), name).toEqual(["round"])
      expect(html, name).toContain('aria-hidden="true"')
      const paths = attrValues(html, "d")
      expect(paths.length, name).toBeGreaterThan(0)
      expect(paths, name).toEqual([...iconPathData(name)])
      for (const d of paths) {
        expect(d, name).toMatch(/^M[-\d.]/)
        expect(d, name).not.toMatch(/NaN|undefined/)
      }
    }
  })

  it("renders the documented sizes and an accessible name", async () => {
    for (const size of [ICON_SIZES.inline, ICON_SIZES.standard, ICON_SIZES.touch]) {
      const html = await render((h) => Icon(h, { name: "gauge", size }))
      expect(html).toContain(`width="${size}" height="${size}"`)
    }
    const labeled = await render((h) => Icon(h, { name: "audio-lines", label: "Voice" }))
    expect(labeled).toContain('role="img"')
    expect(labeled).toContain('aria-label="Voice"')
    expect(labeled).not.toContain("aria-hidden")
  })

  it("has every glyph of the feature and chrome vocabulary (DESIGN-SYSTEM §3.3, §3.4)", () => {
    const vocabulary = [
      "layers",
      "rings",
      "box",
      "cpu",
      "plug",
      "repeat",
      "rail",
      "grid-dots",
      "diff",
      "folder",
      "terminal",
      "play",
      "audio-lines",
      "gauge",
      "sliders",
      "plus",
      "chevron-left",
      "chevron-right",
      "more-horizontal",
      "arrow-up",
      "square",
      "circle",
      "paperclip"
    ]
    for (const name of vocabulary) {
      expect(iconNames, name).toContain(name)
    }
  })

  it("draws `openagents` as the power symbol from the mark geometry", async () => {
    expect(iconPathData("openagents")).toEqual(markIconPaths())
    expect(markIconPaths()).toEqual(["M8.25 6.75a6.75 6.75 0 1 0 7.5 0", "M12 3.75v8.25"])
    // The same drawing as the 64-unit mark, scaled by 24 / 64.
    const k = 24 / MARK.box
    expect(markIconPaths()).toEqual([
      `M${(MARK.cx - MARK.gapHalfWidth) * k} ${MARK.gapY * k}a${MARK.ringRadius * k} ${MARK.ringRadius * k} 0 1 0 ${2 * MARK.gapHalfWidth * k} 0`,
      `M${MARK.cx * k} ${MARK.barTop * k}v${DERIVED.barLength * k}`
    ])
    const html = await render((h) => Icon(h, { name: "openagents" }))
    // Not the old diamond with a dot.
    expect(html).not.toContain("M12 2.5L21.5 12")
  })
})
