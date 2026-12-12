import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { darklitCss } from "./darklit-helpers.ts"

/**
 * The Darklit rules, checked against the primitives stylesheet itself
 * (docs/design/DESIGN-BIBLE.md part 10).
 */
describe("darklit-primitives.css follows the system (#14429)", () => {
  const css = darklitCss()
  const aliasEnd = css.indexOf("--_target: 36px;")
  const rules = css.slice(aliasEnd)

  it("is imported once by each stylesheet entry", () => {
    for (const entry of ["index.css", "app.css", "mobile.css"]) {
      const text = readFileSync(fileURLToPath(new URL(`../styles/${entry}`, import.meta.url)), "utf8")
      expect(text.match(/@import "\.\/darklit-primitives\.css";/g), entry).toHaveLength(1)
    }
  })

  it("has no drop shadow, glow, blur overlay or light-mode branch", () => {
    expect(css).not.toMatch(/box-shadow|text-shadow|drop-shadow|backdrop-filter/)
    expect(css).not.toMatch(/prefers-color-scheme|data-theme/)
  })

  it("keeps literal colors in the alias block and reads tokens everywhere else", () => {
    expect(aliasEnd).toBeGreaterThan(0)
    const outside = rules.replace(/var\(--oa-tree-line, rgba\(255, 255, 255, 0\.3\)\)/, "")
    expect(outside.match(/#[0-9a-fA-F]{3,8}\b/g)?.filter((hex) => hex !== "#000") ?? []).toEqual([])
    expect(outside).not.toMatch(/rgba?\(/)
    expect(css).toContain("--_ink-muted: var(--oa-ink-muted, #78787e)")
  })

  it("never fills with a semantic color", () => {
    const fills = [...rules.matchAll(/background(?:-color)?:\s*var\(--_sem-[a-z]+\)/g)]
    expect(fills).toEqual([])
  })

  it("sets no font size under 12px and no uppercase or mono chrome", () => {
    const sizes = [...css.matchAll(/font-size:\s*([\d.]+)(px|rem)/g)].map(([, value, unit]) =>
      Number(value) * (unit === "rem" ? 16 : 1)
    )
    expect(sizes.every((size) => size >= 12)).toBe(true)
    expect(css).not.toMatch(/text-transform:\s*uppercase|letter-spacing:\s*0\.\d+em/)
    expect(rules).not.toMatch(/font-family:(?! var\(--_font\))/)
    expect([...css.matchAll(/font-weight:\s*(\d+)/g)].every(([, weight]) => Number(weight) <= 500)).toBe(true)
  })

  it("uses only radii on the scale", () => {
    const radii = [...rules.matchAll(/border(?:-[a-z]+)*-radius:\s*([^;]+);/g)].map(([, value]) => value ?? "")
    const allowed = /^(?:0|var\(--_radius-(?:control|card|composer|full)\)|var\(--_tree-elbow\)|[\d% /]+)$/
    expect(radii.filter((value) => !allowed.test(value.trim()))).toEqual([])
  })

  it("uses one curve at the three durations, and gives every animation a still form", () => {
    const transitions = [...rules.matchAll(/transition:\s*([^;]+);/g)].map(([, value]) => value ?? "")
    for (const value of transitions) {
      if (value.trim() === "none") continue
      expect(value, value).toMatch(/var\(--_dur-(?:fast|base)\)|var\(--oa-dur-base, 220ms\)|0s linear/)
    }
    expect(rules).not.toMatch(/cubic-bezier\((?!0\.22, 1, 0\.36, 1\))/)
    const animated = new Set(
      [...rules.matchAll(/animation:\s*(oa-[a-z-]+)/g)].map(([, name]) => name ?? "")
    )
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n  \}/g)]
      .map(([, body]) => body ?? "")
      .join("\n")
    expect(animated.size).toBeGreaterThan(8)
    // Every animated primitive switches its animation off, or hides the moving form.
    for (const selector of [
      ".oa-ring[data-state=\"working\"]",
      ".oa-ring-phase-outer",
      ".oa-rail-details",
      ".oa-tree-group",
      ".oa-inspector-card",
      ".oa-suggestion-card",
      ".oa-orb-form"
    ]) {
      expect(reduced, selector).toContain(selector)
    }
    expect(reduced.match(/animation: none|display: none/g)?.length).toBeGreaterThanOrEqual(7)
  })

  it("gives targets 36px on desktop and 44px on coarse pointers", () => {
    expect(css).toContain("--_target: 36px;")
    expect(css).toMatch(/@media \(pointer: coarse\) \{[^}]*\{\s*--_target: 44px;/s)
  })
})
