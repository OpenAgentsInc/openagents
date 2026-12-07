import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import * as richComposer from "../src/composer/prosemirror/index.ts"
import * as teamDocs from "../src/docs/index.ts"
import * as ui from "../src/index.ts"
import { coveredExports, storyFiles } from "../src/library/registry.ts"

/**
 * Registry coverage (docs/design/COMPONENT-LIBRARY.md §2.5): every component
 * exported from src/index.ts has stories.
 *
 * `library-coverage.allow.json` lists the components that don't have stories
 * yet. It can only shrink. A new component can't be added to it: write its
 * stories instead. When you add stories for a listed component, delete its
 * name from the list (or run with LIBRARY_COVERAGE_WRITE=1 to rewrite it) and
 * lower `allowCeiling` to the new length.
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const allowPath = path.join(here, "library-coverage.allow.json")
/** The size of the list when the gate landed. Lower it as stories land. Never raise it. */
const allowCeiling = 115

/** A component is a PascalCase export that is a view function `(h, options)` or an `Html.component`. */
const isComponent = (name: string, value: unknown): boolean => {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || typeof value !== "function") return false
  if ("definition" in value) return true
  return Object.keys(value).length === 0 && value.length >= 2 && value.length <= 3
}

const components = Object.entries(ui)
  .filter(([name, value]) => isComponent(name, value))
  .map(([name]) => name)
  .sort()

const uncovered = components.filter((name) => !coveredExports.has(name))

describe("component library: registry coverage (#14429)", () => {
  if (process.env.LIBRARY_COVERAGE_WRITE === "1") {
    fs.writeFileSync(allowPath, `${JSON.stringify(uncovered, null, 2)}\n`)
  }
  const allowed: ReadonlyArray<string> = JSON.parse(fs.readFileSync(allowPath, "utf8"))

  it("finds the kit's components", () => {
    expect(components).toContain("Badge")
    expect(components).toContain("Select")
    expect(components).not.toContain("SelectProps")
    expect(components.length).toBeGreaterThan(150)
  })

  it("every exported component has stories, or is on the shrinking allow-list", () => {
    const missing = uncovered.filter((name) => !allowed.includes(name))
    expect(
      missing,
      `These components are exported from src/index.ts without stories. Add a *.stories.ts (see src/library/README.md): ${
        missing.join(", ")
      }`
    ).toEqual([])
  })

  it("the count of components without stories never grows", () => {
    // Names that gained stories are reported, not failed, so that landing a
    // stories file never turns the build red. Trim them when you see this.
    const stale = allowed.filter((name) => !uncovered.includes(name))
    if (stale.length > 0) {
      console.info(`[library] Now covered. Delete from library-coverage.allow.json: ${stale.join(", ")}`)
    }
    expect(uncovered.length).toBeLessThanOrEqual(allowCeiling)
    expect(allowed.length).toBeLessThanOrEqual(allowCeiling)
  })

  it("stories only claim exports that exist", () => {
    // The rich composer and team docs ship from their own subpaths, not from src/index.ts.
    const exported = new Set([...Object.keys(ui), ...Object.keys(richComposer), ...Object.keys(teamDocs)])
    const unknown = storyFiles
      .filter((file) => file.group !== "Foundations" && file.group !== "Screens")
      .flatMap((file) => file.covers.filter((name) => !exported.has(name)).map((name) => `${file.id}: ${name}`))
    expect(unknown).toEqual([])
  })

  it("reports coverage", () => {
    const covered = components.length - uncovered.length
    console.info(`[library] ${covered} of ${components.length} exported components have stories.`)
    expect(covered).toBeGreaterThan(0)
  })
})
