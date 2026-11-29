import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Icon } from "./Icon.ts"

export const TagInputProps = Schema.Struct({
  tags: Schema.Array(Schema.String),
  placeholder: Schema.optional(Schema.String),
  maxTags: Schema.optional(Schema.Number),
  disabled: Schema.optional(Schema.Boolean),
  ariaLabel: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type TagInputProps = typeof TagInputProps.Type

export const TagInputEvents = UiSchema.TaggedEnum({
  Changed: { tags: Schema.Array(Schema.String) }
})
export type TagInputEvents = typeof TagInputEvents.Type

const TagInputModel = Schema.Struct({
  draft: Schema.String
})

const TagInputMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  CommittedDraft: {},
  RemovedTag: { tag: Schema.String },
  PressedBackspace: {}
})

export const TagInput = Html.component({
  name: "TagInput",
  props: TagInputProps,
  model: TagInputModel,
  message: TagInputMessage,
  events: TagInputEvents
}).make({
  init: () => ({ draft: "" }),
  update: {
    UpdatedDraft: ($, { value }) => {
      if (value.endsWith(",")) {
        const candidate = value.slice(0, -1).trim()
        if (
          candidate.length > 0 &&
          !$.props.tags.includes(candidate) &&
          ($.props.maxTags === undefined || $.props.tags.length < $.props.maxTags)
        ) {
          return $.evolve({ draft: "" }).emit(
            TagInputEvents.Changed({ tags: [...$.props.tags, candidate] })
          )
        }
        return $.evolve({ draft: "" })
      }
      return $.evolve({ draft: value })
    },

    CommittedDraft: ($) => {
      const candidate = $.model.draft.trim()
      if (
        candidate.length === 0 ||
        $.props.tags.includes(candidate) ||
        ($.props.maxTags !== undefined && $.props.tags.length >= $.props.maxTags)
      ) {
        return $.evolve({ draft: "" })
      }
      return $.evolve({ draft: "" }).emit(
        TagInputEvents.Changed({ tags: [...$.props.tags, candidate] })
      )
    },

    RemovedTag: ($, { tag }) =>
      $.emit(
        TagInputEvents.Changed({
          tags: $.props.tags.filter((t) => t !== tag)
        })
      ),

    PressedBackspace: ($) => {
      if ($.model.draft.length > 0 || $.props.tags.length === 0) return $.model
      return $.emit(
        TagInputEvents.Changed({
          tags: $.props.tags.slice(0, -1)
        })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const disabled = Boolean(props.disabled)
    return h.div
      .class("oa-tag-input")
      .attrs({
        "data-disabled": disabled ? "" : undefined,
        "data-testid": props.testId
      })
      .children(
        ...props.tags.map((tag) =>
          h.span.key(tag).class("oa-tag-chip").children(
            h.span(tag),
            h.button
              .class("oa-tag-remove")
              .attrs({
                type: "button",
                "aria-label": `Remove ${tag}`
              })
              .prop("disabled", disabled)
              .on("click", TagInputMessage.RemovedTag({ tag }))
              .children(Icon(h, { name: "x", size: 12 }))
          )
        ),
        h.input
          .class("oa-tag-field")
          .attrs({
            type: "text",
            "aria-label": props.ariaLabel ?? "Add tag",
            placeholder: props.tags.length === 0 ? (props.placeholder ?? "Add tag…") : ""
          })
          .prop("disabled", disabled)
          .value(model.draft)
          .on("input", ({ value }) => TagInputMessage.UpdatedDraft({ value }))
          .on(
            "keydown",
            ({ key, composing }) => {
              if (composing) return undefined
              if (key === "Enter") return TagInputMessage.CommittedDraft()
              if (key === "Backspace" && model.draft.length === 0) {
                return TagInputMessage.PressedBackspace()
              }
              return undefined
            },
            { preventDefault: true }
          )
      )
  }
})
