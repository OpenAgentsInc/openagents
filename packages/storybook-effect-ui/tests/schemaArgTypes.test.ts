import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { Popover, PopoverProps } from "@openagentsinc/ui"
import { control } from "@openagentsinc/ui/library"
import { describe, expect, it } from "vitest"
import {
  argTypesFromOaControls,
  argTypesFromSchemaStruct,
  effectSchemaArgTypesEnhancer
} from "../src/index.ts"

describe("effectSchemaArgTypesEnhancer & SchemaAST control derivation", () => {
  it("maps Literal unions, Boolean, Number (with min/max/step filters), String, and optional fields", () => {
    const SampleProps = Schema.Struct({
      state: Schema.Literals(["idle", "working", "active"]),
      palette: Schema.Literals(["a", "b", "c", "d", "e"]),
      enabled: Schema.Boolean,
      opacity: Schema.Number.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(100),
        Schema.isMultipleOf(5)
      ),
      label: Schema.String.annotate({ description: "Visible action label" }),
      optionalSize: Schema.optional(Schema.Literals(["sm", "md"]))
    })

    const derived = argTypesFromSchemaStruct(SampleProps)

    expect(derived["state"]?.control).toEqual({ type: "inline-radio" })
    expect(derived["state"]?.options).toEqual(["idle", "working", "active"])
    expect(derived["state"]?.type).toEqual({
      name: "enum",
      value: ["idle", "working", "active"],
      required: true
    })

    expect(derived["palette"]?.control).toEqual({ type: "select" })
    expect(derived["palette"]?.options).toEqual(["a", "b", "c", "d", "e"])

    expect(derived["enabled"]?.control).toEqual({ type: "boolean" })
    expect(derived["opacity"]?.control).toEqual({
      type: "number",
      min: 0,
      max: 100,
      step: 5
    })

    expect(derived["label"]?.control).toEqual({ type: "text" })
    expect(derived["label"]?.description).toBe("Visible action label")

    expect(derived["optionalSize"]?.control).toEqual({ type: "inline-radio" })
    expect(derived["optionalSize"]?.type).toEqual({
      name: "enum",
      value: ["sm", "md"],
      required: false
    })
  })

  it("extracts runtime argTypes directly from an Html.component definition (Popover)", () => {
    const SmallComponent = Html.component({
      name: "SmallComponent",
      props: PopoverProps,
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => h.span(h.props.title ?? "")
    })

    const enhanced = effectSchemaArgTypesEnhancer({
      component: Popover ?? SmallComponent,
      argTypes: {},
      parameters: {}
    } as never)

    expect(enhanced["side"]?.control).toEqual({ type: "inline-radio" })
    expect(enhanced["side"]?.options).toEqual(["top", "bottom", "left", "right"])
    expect(enhanced["triggerVariant"]?.control).toEqual({ type: "inline-radio" })
    expect(enhanced["title"]?.control).toEqual({ type: "text" })
  })

  it("maps defineStories control descriptors via argTypesFromOaControls", () => {
    const oa = argTypesFromOaControls({
      tone: control.select(["ok", "alert", "info", "warn"], "ok"),
      variant: control.select(["a", "b", "c", "d", "e"], "a"),
      busy: control.boolean(false),
      width: control.number(390, { min: 320, max: 1440, step: 10 }),
      query: control.text("search")
    })

    expect(oa["tone"]?.control).toEqual({ type: "inline-radio" })
    expect(oa["variant"]?.control).toEqual({ type: "select" })
    expect(oa["busy"]?.control).toEqual({ type: "boolean" })
    expect(oa["width"]?.control).toEqual({ type: "number", min: 320, max: 1440, step: 10 })
    expect(oa["query"]?.control).toEqual({ type: "text" })
  })
})
