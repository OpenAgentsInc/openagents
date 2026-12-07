import { describe, expect, it } from "vitest"
import { ReplaceStep } from "prosemirror-transform"
import { Slice, Fragment } from "prosemirror-model"
import { applyTeamDocSteps, parseTeamDocJson, teamDocImageIds, teamDocSchema } from "./team-doc-schema.ts"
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
})
