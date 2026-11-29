import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Button } from "./Button.ts"

const REDACTED_TEXT_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

/**
 * Deterministic masked placeholder preserving structural punctuation (`@`, `.`, `-`, `_`, ` `)
 * so account identities stay obscured during screen shares until explicitly clicked.
 */
export const redactedPlaceholder = (value: string): string => {
  let state = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    state ^= value.charCodeAt(i)
    state = Math.imul(state, 0x01000193)
  }

  const nextChar = (): string => {
    state = Math.imul(state ^ (state >>> 13), 0x85ebca6b)
    state = Math.imul(state ^ (state >>> 16), 0xc2b2ae35)
    return REDACTED_TEXT_ALPHABET[Math.abs(state) % REDACTED_TEXT_ALPHABET.length] ?? "x"
  }

  return Array.from(value, (char) => {
    if (char === "@" || char === "." || char === "-" || char === "_" || char === " ") {
      return char
    }
    return nextChar()
  }).join("")
}

export const RedactedTextProps = Schema.Struct({
  value: Schema.String,
  ariaLabel: Schema.optional(Schema.String),
  className: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type RedactedTextProps = typeof RedactedTextProps.Type

const RedactedTextModel = Schema.Struct({
  revealed: Schema.Boolean
})

const RedactedTextMessage = UiSchema.TaggedEnum({
  ToggledVisibility: {}
})

export const RedactedText = Html.component({
  name: "RedactedText",
  props: RedactedTextProps,
  model: RedactedTextModel,
  message: RedactedTextMessage,
  restore: false
}).make({
  init: () => ({ revealed: false }),
  update: {
    ToggledVisibility: ($) => $.evolve({ revealed: !$.model.revealed })
  },
  view: (h, model) => {
    const props = h.props
    const trimmed = props.value.trim()
    if (trimmed.length === 0) {
      return h.span.class("text-xs text-tertiary").children("—")
    }
    const displayText = model.revealed ? trimmed : redactedPlaceholder(trimmed)
    const label =
      props.ariaLabel ??
      (model.revealed ? "Hide account identity" : "Reveal account identity")

    return Button(h, {
      color: "secondary",
      variant: "ghost",
      size: "3xs",
      className: [
        "min-w-0 max-w-full font-mono text-xs !px-1 !py-0.5 text-secondary hover:text-primary",
        model.revealed ? "" : "select-none opacity-80",
        props.className ?? ""
      ]
        .filter((s) => s.length > 0)
        .join(" "),
      attrs: {
        "aria-label": label,
        "aria-pressed": String(model.revealed),
        "data-revealed": String(model.revealed),
        "data-testid": props.testId,
        title: model.revealed ? "Click to mask" : "Click to reveal"
      },
      onClick: RedactedTextMessage.ToggledVisibility(),
      children: h.span
        .class(model.revealed ? "truncate" : "truncate blur-[2.5px]")
        .children(displayText)
    })
  }
})
