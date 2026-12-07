import { describe, expect, it } from "vitest"
import { ReplaceStep } from "prosemirror-transform"
import { Slice, Fragment } from "prosemirror-model"
import {
  applyTeamDocSteps,
  diffTeamDocToSteps,
  markdownToTeamDocJson,
  parseTeamDocJson,
  teamDocImageIds,
  teamDocJsonToMarkdown,
  teamDocSchema
} from "./team-doc-schema.ts"
import { EMPTY_TEAM_DOC_JSON } from "./team-docs.ts"

describe("team doc schema", () => {
  it("parses the empty document", () => {
    expect(parseTeamDocJson(EMPTY_TEAM_DOC_JSON).childCount).toBe(1)
  })

  it("applies a step and refuses one that does not fit", () => {
    const insert = new ReplaceStep(1, 1, new Slice(Fragment.from(teamDocSchema.text("Hello")), 0, 0))
    const applied = applyTeamDocSteps(EMPTY_TEAM_DOC_JSON, [JSON.stringify(insert.toJSON())])
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(parseTeamDocJson(applied.docJson).textContent).toBe("Hello")
    const bad = new ReplaceStep(40, 41, Slice.empty)
    expect(applyTeamDocSteps(EMPTY_TEAM_DOC_JSON, [JSON.stringify(bad.toJSON())]).ok).toBe(false)
  })

  it("lists the images a document uses", () => {
    const doc = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph" }, { type: "image", attrs: { imageId: "img_1", alt: "", caption: "" } }]
    })
    expect(teamDocImageIds(doc)).toEqual(["img_1"])
  })

  it("converts Markdown to canonical ProseMirror JSON and back cleanly", () => {
    const md = [
      "# Launch Plan",
      "",
      "Ship **bold**, *italic*, `code`, and [OpenAgents](https://openagents.com).",
      "",
      "- First item",
      "- Second item",
      "",
      "> Key decision",
      "",
      "```",
      "const ok = true",
      "```",
      "",
      "---",
      "",
      '![Architecture](image:img_arch "Overview")'
    ].join("\n")
    const docJson = markdownToTeamDocJson(md)
    const doc = parseTeamDocJson(docJson)
    expect(doc.childCount).toBe(7)
    expect(teamDocImageIds(docJson)).toEqual(["img_arch"])
    const serialized = teamDocJsonToMarkdown(docJson)
    expect(serialized).toContain("# Launch Plan")
    expect(serialized).toContain("**bold**")
    expect(serialized).toContain("[OpenAgents](https://openagents.com)")
    expect(serialized).toContain('![Architecture](image:img_arch "Overview")')
  })

  it("computes minimal non-reset ProseMirror steps with diffTeamDocToSteps", () => {
    const before = markdownToTeamDocJson("# Spec\n\nFirst paragraph.\n\nSecond paragraph.")
    const after = markdownToTeamDocJson("# Spec\n\nFirst paragraph.\n\nSecond paragraph updated.")
    const steps = diffTeamDocToSteps(before, after)
    expect(steps.length).toBeGreaterThan(0)
    expect(steps.every((s) => s !== "reset")).toBe(true)
    const applied = applyTeamDocSteps(before, steps)
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(parseTeamDocJson(applied.docJson).eq(parseTeamDocJson(after))).toBe(true)
    }
    expect(diffTeamDocToSteps(after, after)).toEqual([])
  })
})
