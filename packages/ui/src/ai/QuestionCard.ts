// Firm reason: 6 (Approved packages/ui TypeScript Effect v4 monochrome QuestionCard component for OpenCode question_asked / forms.ask prompts)
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Alert } from "../Alert.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Checkbox } from "../Checkbox.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import { Kbd } from "../Kbd.ts"
import { Card } from "../Surface.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

/**
 * Pure monochrome `@effect/ui` component rendering interactive `question_asked`
 * forms from OpenCode `forms.ask` (`question` tool, MCP elicitations, provider
 * selection prompts) and external agent delegates (e.g. Antigravity).
 *
 * Supports all `@opencode/schema` `Form.Field` variants (`string`, `multiselect`,
 * `boolean`, `number`, `integer`, `external`), option descriptions, custom "Other"
 * text entry, `when` conditional field visibility, validation, and explicit cancel.
 */

export const QuestionOptionProp = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String)
})
export type QuestionOptionProp = typeof QuestionOptionProp.Type

export const QuestionWhenProp = Schema.Struct({
  key: Schema.String,
  op: Schema.Literals(["eq", "neq"]),
  value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean])
})
export type QuestionWhenProp = typeof QuestionWhenProp.Type

export const QuestionFieldProp = Schema.Struct({
  key: Schema.String,
  type: Schema.Literals(["string", "number", "integer", "boolean", "multiselect", "external"]),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
  hidden: Schema.optional(Schema.Boolean),
  when: Schema.optional(Schema.Array(QuestionWhenProp)),
  format: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  minLength: Schema.optional(Schema.Number),
  maxLength: Schema.optional(Schema.Number),
  pattern: Schema.optional(Schema.String),
  minimum: Schema.optional(Schema.Number),
  maximum: Schema.optional(Schema.Number),
  minItems: Schema.optional(Schema.Number),
  maxItems: Schema.optional(Schema.Number),
  custom: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(QuestionOptionProp)),
  url: Schema.optional(Schema.String),
  defaultString: Schema.optional(Schema.String),
  defaultNumber: Schema.optional(Schema.Number),
  defaultBoolean: Schema.optional(Schema.Boolean),
  defaultArray: Schema.optional(Schema.Array(Schema.String))
})
export type QuestionFieldProp = typeof QuestionFieldProp.Type

export const QuestionCardProps = Schema.Struct({
  questionId: Schema.String,
  sessionId: Schema.String,
  title: Schema.String,
  fields: Schema.Array(QuestionFieldProp),
  disabled: Schema.optional(Schema.Boolean),
  submitting: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type QuestionCardProps = typeof QuestionCardProps.Type

export const QuestionCardModel = Schema.Struct({
  textValues: Schema.Record(Schema.String, Schema.String),
  customMode: Schema.Record(Schema.String, Schema.Boolean),
  customText: Schema.Record(Schema.String, Schema.String),
  boolValues: Schema.Record(Schema.String, Schema.Boolean),
  multiValues: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  collapsed: Schema.Boolean,
  validationError: Schema.NullOr(Schema.String)
})
export type QuestionCardModel = typeof QuestionCardModel.Type

export const QuestionCardMessage = UiSchema.TaggedEnum({
  UpdatedTextField: { key: Schema.String, value: Schema.String },
  PickedOption: { key: Schema.String, value: Schema.String },
  SelectedCustomOption: { key: Schema.String },
  UpdatedCustomText: { key: Schema.String, value: Schema.String },
  ToggledBooleanField: { key: Schema.String, checked: Schema.Boolean },
  ToggledMultiOption: { key: Schema.String, value: Schema.String, checked: Schema.Boolean },
  ToggledCollapsed: {},
  ClickedSubmit: {},
  ClickedCancel: {}
})
export type QuestionCardMessage = typeof QuestionCardMessage.Type

export const QuestionCardEvents = UiSchema.TaggedEnum({
  Submitted: {
    questionId: Schema.String,
    sessionId: Schema.String,
    answerJson: Schema.String
  },
  Cancelled: {
    questionId: Schema.String,
    sessionId: Schema.String
  }
})
export type QuestionCardEvents = typeof QuestionCardEvents.Type

export type QuestionDraftValue = string | number | boolean | ReadonlyArray<string>

const isSafeExternalUrl = (raw: string | undefined): string | null => {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === "https:") return parsed.toString()
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
    ) {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

const computeDraftValue = (
  field: QuestionFieldProp,
  model: QuestionCardModel
): QuestionDraftValue | undefined => {
  if (field.type === "boolean" || field.type === "external") {
    return model.boolValues[field.key] === true
  }
  if (field.type === "multiselect") {
    const selected = [...(model.multiValues[field.key] ?? [])]
    if (field.custom === true) {
      const extra = (model.customText[field.key] ?? "").trim()
      if (extra.length > 0 && !selected.includes(extra)) {
        selected.push(extra)
      }
    }
    return selected.length > 0 ? selected : undefined
  }
  if (field.type === "number" || field.type === "integer") {
    const raw = (model.textValues[field.key] ?? "").trim()
    if (raw.length === 0) return undefined
    const n = Number(raw)
    return Number.isFinite(n) ? n : undefined
  }
  if (field.options && field.options.length > 0 && field.custom === true && model.customMode[field.key]) {
    const custom = (model.customText[field.key] ?? "").trim()
    return custom.length > 0 ? custom : undefined
  }
  const val = (model.textValues[field.key] ?? "").trim()
  return val.length > 0 ? val : undefined
}

/**
 * Evaluates `@opencode/schema` `Form.Field.when` visibility conditions (AND semantics).
 * Inactive or hidden fields are excluded from rendering, validation, and submission.
 */
export const evaluateQuestionFieldVisible = (
  field: QuestionFieldProp,
  currentAnswers: Readonly<Record<string, QuestionDraftValue | undefined>>
): boolean => {
  if (field.hidden === true) return false
  if (!field.when || field.when.length === 0) return true
  for (const cond of field.when) {
    const refVal = currentAnswers[cond.key]
    if (refVal === undefined) return false
    if (Array.isArray(refVal)) {
      if (refVal.length === 0) return false
      const includes = refVal.includes(String(cond.value))
      if (cond.op === "eq" ? !includes : includes) return false
      continue
    }
    const eq = refVal === cond.value
    if (cond.op === "eq" ? !eq : eq) return false
  }
  return true
}

const computeVisibleFields = (
  fields: ReadonlyArray<QuestionFieldProp>,
  model: QuestionCardModel
): ReadonlyArray<QuestionFieldProp> => {
  const answersSoFar: Record<string, QuestionDraftValue | undefined> = {}
  const visible: Array<QuestionFieldProp> = []
  for (const field of fields) {
    if (field.hidden === true) {
      if (field.defaultBoolean !== undefined) answersSoFar[field.key] = field.defaultBoolean
      else if (field.defaultNumber !== undefined) answersSoFar[field.key] = field.defaultNumber
      else if (field.defaultString !== undefined) answersSoFar[field.key] = field.defaultString
      else if (field.defaultArray !== undefined) answersSoFar[field.key] = field.defaultArray
      continue
    }
    if (!evaluateQuestionFieldVisible(field, answersSoFar)) {
      continue
    }
    visible.push(field)
    answersSoFar[field.key] = computeDraftValue(field, model)
  }
  return visible
}

const OptionRadioMark = <Msg>(h: Html.H<Msg>, checked: boolean) =>
  h.span
    .attrs({ "aria-hidden": "true" })
    .class(
      checked
        ? "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-strong bg-primary"
        : "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-default bg-surface"
    )
    .children(checked ? h.span.class("size-1.5 rounded-full bg-surface") : null)

export const QuestionCard = Html.component({
  name: "QuestionCard",
  props: QuestionCardProps,
  model: QuestionCardModel,
  message: QuestionCardMessage,
  events: QuestionCardEvents,
  restore: false
}).make({
  init: ({ props }) => {
    const textValues: Record<string, string> = {}
    const customMode: Record<string, boolean> = {}
    const customText: Record<string, string> = {}
    const boolValues: Record<string, boolean> = {}
    const multiValues: Record<string, Array<string>> = {}

    for (const f of props.fields) {
      if (f.type === "boolean") {
        boolValues[f.key] = f.defaultBoolean === true
      } else if (f.type === "external") {
        boolValues[f.key] = false
      } else if (f.type === "multiselect") {
        multiValues[f.key] = f.defaultArray ? [...f.defaultArray] : []
        customText[f.key] = ""
      } else if (f.type === "number" || f.type === "integer") {
        textValues[f.key] =
          f.defaultNumber !== undefined && Number.isFinite(f.defaultNumber)
            ? String(f.defaultNumber)
            : ""
      } else {
        if (f.defaultString !== undefined) {
          const matchesListed =
            !f.options ||
            f.options.length === 0 ||
            f.options.some((opt) => opt.value === f.defaultString)
          if (matchesListed) {
            textValues[f.key] = f.defaultString
          } else if (f.custom === true) {
            customMode[f.key] = true
            customText[f.key] = f.defaultString
          } else {
            textValues[f.key] = f.defaultString
          }
        } else {
          textValues[f.key] = ""
        }
      }
    }

    return {
      textValues,
      customMode,
      customText,
      boolValues,
      multiValues,
      collapsed: false,
      validationError: null
    }
  },

  update: {
    UpdatedTextField: ($, { key, value }) =>
      $.evolve({
        textValues: { ...$.model.textValues, [key]: value },
        validationError: null
      }),

    PickedOption: ($, { key, value }) =>
      $.evolve({
        textValues: { ...$.model.textValues, [key]: value },
        customMode: { ...$.model.customMode, [key]: false },
        validationError: null
      }),

    SelectedCustomOption: ($, { key }) =>
      $.evolve({
        customMode: { ...$.model.customMode, [key]: true },
        validationError: null
      }),

    UpdatedCustomText: ($, { key, value }) =>
      $.evolve({
        customMode: { ...$.model.customMode, [key]: true },
        customText: { ...$.model.customText, [key]: value },
        validationError: null
      }),

    ToggledBooleanField: ($, { key, checked }) =>
      $.evolve({
        boolValues: { ...$.model.boolValues, [key]: checked },
        validationError: null
      }),

    ToggledMultiOption: ($, { key, value, checked }) => {
      const current = $.model.multiValues[key] ?? []
      const next = checked
        ? current.includes(value)
          ? [...current]
          : [...current, value]
        : current.filter((item) => item !== value)
      return $.evolve({
        multiValues: { ...$.model.multiValues, [key]: next },
        validationError: null
      })
    },

    ToggledCollapsed: ($) => $.evolve({ collapsed: !$.model.collapsed }),

    ClickedCancel: ($) => {
      if ($.props.disabled || $.props.submitting) {
        return $.model
      }
      return $.evolve({ validationError: null }).emit(
        QuestionCardEvents.Cancelled({
          questionId: $.props.questionId,
          sessionId: $.props.sessionId
        })
      )
    },

    ClickedSubmit: ($) => {
      if ($.props.disabled || $.props.submitting) {
        return $.model
      }

      const visibleFields = computeVisibleFields($.props.fields, $.model)
      const answer: Record<string, QuestionDraftValue> = {}

      for (const field of visibleFields) {
        const label = field.title ?? field.description ?? field.key

        if (field.type === "boolean") {
          answer[field.key] = $.model.boolValues[field.key] === true
          continue
        }

        if (field.type === "external") {
          const confirmed = $.model.boolValues[field.key] === true
          if (!confirmed) {
            return $.evolve({
              validationError: `Confirm completion for "${label}" before continuing.`
            })
          }
          answer[field.key] = true
          continue
        }

        if (field.type === "multiselect") {
          const selected = [...($.model.multiValues[field.key] ?? [])]
          if (field.custom === true) {
            const extra = ($.model.customText[field.key] ?? "").trim()
            if (extra.length > 0 && !selected.includes(extra)) {
              selected.push(extra)
            }
          }
          if (selected.length === 0) {
            if (field.required) {
              return $.evolve({
                validationError: `Select at least one option for "${label}".`
              })
            }
            continue
          }
          if (field.minItems !== undefined && selected.length < field.minItems) {
            return $.evolve({
              validationError: `Select at least ${field.minItems} option${field.minItems === 1 ? "" : "s"} for "${label}".`
            })
          }
          if (field.maxItems !== undefined && selected.length > field.maxItems) {
            return $.evolve({
              validationError: `Select at most ${field.maxItems} option${field.maxItems === 1 ? "" : "s"} for "${label}".`
            })
          }
          answer[field.key] = selected
          continue
        }

        if (field.type === "number" || field.type === "integer") {
          const raw = ($.model.textValues[field.key] ?? "").trim()
          if (raw.length === 0) {
            if (field.required) {
              return $.evolve({
                validationError: `${label} is required.`
              })
            }
            continue
          }
          const parsed = Number(raw)
          if (!Number.isFinite(parsed) || (field.type === "integer" && !Number.isInteger(parsed))) {
            return $.evolve({
              validationError: `${label} must be a valid ${field.type}.`
            })
          }
          if (field.minimum !== undefined && parsed < field.minimum) {
            return $.evolve({
              validationError: `${label} must be at least ${field.minimum}.`
            })
          }
          if (field.maximum !== undefined && parsed > field.maximum) {
            return $.evolve({
              validationError: `${label} must be at most ${field.maximum}.`
            })
          }
          answer[field.key] = parsed
          continue
        }

        // String field (option list or free text)
        const hasOptions = Boolean(field.options && field.options.length > 0)
        const usingCustom = hasOptions && field.custom === true && $.model.customMode[field.key] === true
        const raw = usingCustom
          ? ($.model.customText[field.key] ?? "").trim()
          : ($.model.textValues[field.key] ?? "").trim()

        if (raw.length === 0) {
          if (field.required) {
            return $.evolve({
              validationError: hasOptions
                ? `Choose an option for "${label}".`
                : `${label} is required.`
            })
          }
          continue
        }

        if (hasOptions && field.custom !== true && !field.options!.some((o) => o.value === raw)) {
          return $.evolve({
            validationError: `Select one of the listed options for "${label}".`
          })
        }

        if (field.minLength !== undefined && raw.length < field.minLength) {
          return $.evolve({
            validationError: `${label} must be at least ${field.minLength} characters.`
          })
        }
        if (field.maxLength !== undefined && raw.length > field.maxLength) {
          return $.evolve({
            validationError: `${label} must be at most ${field.maxLength} characters.`
          })
        }
        if (field.pattern !== undefined) {
          try {
            if (!new RegExp(field.pattern).test(raw)) {
              return $.evolve({
                validationError: `${label} does not match the required format.`
              })
            }
          } catch {
            // ignore invalid server-supplied regex
          }
        }
        answer[field.key] = raw
      }

      return $.evolve({ validationError: null }).emit(
        QuestionCardEvents.Submitted({
          questionId: $.props.questionId,
          sessionId: $.props.sessionId,
          answerJson: JSON.stringify(answer)
        })
      )
    }
  },

  view: (h, model) => {
    const props = h.props
    const busy = Boolean(props.disabled || props.submitting)
    const visibleFields = computeVisibleFields(props.fields, model)
    const headerTitle = props.title.trim() || "Question"
    const displayError = model.validationError ?? props.error ?? null

    return Card(h, {
      elevation: "secondary",
      className: "flex flex-col border border-subtle rounded-xl overflow-hidden"
    })
      .attrs({
        role: "region",
        "aria-label": headerTitle,
        "data-testid": props.testId ?? "question-card",
        "data-question-id": props.questionId
      })
      .children(
        h.div
          .class("flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-subtle bg-surface-secondary")
          .children(
            primitiveButton(h)
              .attrs({
                type: "button",
                "aria-expanded": !model.collapsed ? "true" : "false",
                "data-testid": "question-card-toggle"
              })
              .class(
                "flex min-w-0 flex-1 items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer focus-visible:outline-none"
              )
              .on("click", () => QuestionCardMessage.ToggledCollapsed())
              .children(
                h.span.class("text-secondary shrink-0").children(
                  Icon(h, { name: "message-square", size: 14 })
                ),
                h.span.class("text-xs font-medium text-primary truncate").children(headerTitle),
                h.span.class("text-xs text-tertiary shrink-0").children(
                  visibleFields.length === 1 ? "· 1 question" : `· ${visibleFields.length} questions`
                )
              ),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              attrs: {
                "aria-label": model.collapsed ? "Expand question" : "Collapse question"
              },
              onClick: QuestionCardMessage.ToggledCollapsed(),
              children: Icon(h, {
                name: model.collapsed ? "chevron-down" : "chevron-up",
                size: 13
              })
            })
          ),

        model.collapsed
          ? null
          : h.div.class("p-3.5 flex flex-col gap-3").children(
              displayError !== null
                ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    description: displayError
                  })
                : null,

              h.div.class("flex flex-col gap-3").children(
                ...visibleFields.map((field) => {
                  const heading = field.title ?? field.description ?? field.key
                  const showSubDescription =
                    field.description !== undefined &&
                    field.description.trim().length > 0 &&
                    field.title !== undefined &&
                    field.description.trim() !== field.title.trim()

                  if (field.type === "boolean") {
                    return h.div.key(field.key).class("flex flex-col gap-1").children(
                      Checkbox(h, {
                        key: `bool-${field.key}`,
                        checked: model.boolValues[field.key] === true,
                        disabled: busy,
                        label: field.required ? `${heading} *` : heading,
                        testId: `question-field-bool-${field.key}`,
                        onCheckedChange: (checked) =>
                          QuestionCardMessage.ToggledBooleanField({ key: field.key, checked })
                      }),
                      showSubDescription
                        ? h.span.class("text-xs text-tertiary pl-6").children(field.description!)
                        : null
                    )
                  }

                  if (field.type === "external") {
                    const safeUrl = isSafeExternalUrl(field.url)
                    return h.div.key(field.key).class("flex flex-col gap-2").children(
                      h.span.class("text-xs font-medium text-primary").children(heading),
                      showSubDescription
                        ? h.span.class("text-xs text-secondary").children(field.description!)
                        : null,
                      safeUrl !== null
                        ? h.div.class("flex items-center gap-2").children(
                            ButtonLink(h, {
                              href: safeUrl,
                              external: true,
                              color: "secondary",
                              variant: "outline",
                              size: "sm",
                              attrs: { "data-testid": `question-field-external-link-${field.key}` },
                              children: h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: "external-link", size: 13 }),
                                "Open link"
                              )
                            })
                          )
                        : Alert(h, {
                            color: "danger",
                            variant: "soft",
                            description: "Blocked unsafe non-HTTPS external link."
                          }),
                      Checkbox(h, {
                        key: `ext-${field.key}`,
                        checked: model.boolValues[field.key] === true,
                        disabled: busy || safeUrl === null,
                        label: "I completed this step",
                        testId: `question-field-external-confirm-${field.key}`,
                        onCheckedChange: (checked) =>
                          QuestionCardMessage.ToggledBooleanField({ key: field.key, checked })
                      })
                    )
                  }

                  if (field.type === "multiselect") {
                    const selected = model.multiValues[field.key] ?? []
                    const opts = field.options ?? []
                    return h.div.key(field.key).class("flex flex-col gap-1.5").children(
                      h.span.class("text-xs font-medium text-primary").children(
                        field.required ? `${heading} *` : heading
                      ),
                      showSubDescription
                        ? h.span.class("text-xs text-tertiary").children(field.description!)
                        : null,
                      h.div.class("flex flex-col gap-1").children(
                        ...opts.map((opt) => {
                          const isChecked = selected.includes(opt.value)
                          return h.div
                            .key(opt.value)
                            .class("flex flex-col gap-0.5 rounded-lg px-2 py-1 hover:bg-surface transition-colors")
                            .children(
                              Checkbox(h, {
                                key: `multi-${field.key}-${opt.value}`,
                                checked: isChecked,
                                disabled: busy,
                                label: opt.label,
                                testId: `question-field-multi-${field.key}-${opt.value}`,
                                onCheckedChange: (checked) =>
                                  QuestionCardMessage.ToggledMultiOption({
                                    key: field.key,
                                    value: opt.value,
                                    checked
                                  })
                              }),
                              opt.description
                                ? h.span.class("text-xs text-tertiary pl-6").children(opt.description)
                                : null
                            )
                        })
                      ),
                      field.custom === true
                        ? Input(h, {
                            value: model.customText[field.key] ?? "",
                            type: "text",
                            name: `${field.key}-custom`,
                            placeholder: field.placeholder ?? "Other (optional)…",
                            size: "sm",
                            disabled: busy,
                            ariaLabel: `${heading} custom answer`,
                            testId: `question-field-custom-${field.key}`,
                            onInput: (value) =>
                              QuestionCardMessage.UpdatedCustomText({ key: field.key, value })
                          })
                        : null
                    )
                  }

                  if (field.type === "string" && field.options && field.options.length > 0) {
                    const current = model.textValues[field.key] ?? ""
                    const isCustomSelected = field.custom === true && model.customMode[field.key] === true
                    return h.div.key(field.key).class("flex flex-col gap-1.5").children(
                      h.span.class("text-xs font-medium text-primary").children(
                        field.required ? `${heading} *` : heading
                      ),
                      showSubDescription
                        ? h.span.class("text-xs text-tertiary").children(field.description!)
                        : null,
                      h.div
                        .attrs({ role: "radiogroup", "aria-label": heading })
                        .class("flex flex-col gap-1")
                        .children(
                          ...field.options.map((opt, idx) => {
                            const isSelected = !isCustomSelected && current === opt.value
                            return primitiveButton(h)
                              .key(opt.value)
                              .attrs({
                                type: "button",
                                role: "radio",
                                "aria-checked": isSelected ? "true" : "false",
                                "data-testid": `question-field-option-${field.key}-${opt.value}`
                              })
                              .prop("disabled", busy)
                              .class(
                                isSelected
                                  ? "flex w-full items-start gap-2.5 rounded-lg border border-default bg-surface px-2.5 py-1.5 text-left text-xs text-primary transition-colors cursor-pointer"
                                  : "flex w-full items-start gap-2.5 rounded-lg border border-transparent bg-transparent px-2.5 py-1.5 text-left text-xs text-secondary hover:bg-surface transition-colors cursor-pointer"
                              )
                              .on("click", () =>
                                QuestionCardMessage.PickedOption({
                                  key: field.key,
                                  value: opt.value
                                })
                              )
                              .children(
                                h.span.class("pt-0.5").children(OptionRadioMark(h, isSelected)),
                                h.span.class("min-w-0 flex-1 flex flex-col gap-0.5").children(
                                  h.span.class("font-medium text-primary truncate").children(opt.label),
                                  opt.description
                                    ? h.span.class("text-xs text-tertiary leading-snug").children(opt.description)
                                    : null
                                ),
                                idx < 9 ? Kbd(h, String(idx + 1)) : null
                              )
                          }),
                          field.custom === true
                            ? primitiveButton(h)
                                .key("__other__")
                                .attrs({
                                  type: "button",
                                  role: "radio",
                                  "aria-checked": isCustomSelected ? "true" : "false",
                                  "data-testid": `question-field-option-${field.key}-other`
                                })
                                .prop("disabled", busy)
                                .class(
                                  isCustomSelected
                                    ? "flex w-full items-center gap-2.5 rounded-lg border border-default bg-surface px-2.5 py-1.5 text-left text-xs text-primary transition-colors cursor-pointer"
                                    : "flex w-full items-center gap-2.5 rounded-lg border border-transparent bg-transparent px-2.5 py-1.5 text-left text-xs text-secondary hover:bg-surface transition-colors cursor-pointer"
                                )
                                .on("click", () =>
                                  QuestionCardMessage.SelectedCustomOption({ key: field.key })
                                )
                                .children(
                                  OptionRadioMark(h, isCustomSelected),
                                  h.span.class("min-w-0 flex-1 font-medium").children("Other")
                                )
                            : null
                        ),
                      isCustomSelected
                        ? Input(h, {
                            value: model.customText[field.key] ?? "",
                            type: "text",
                            name: `${field.key}-custom`,
                            placeholder: field.placeholder ?? "Type your answer…",
                            size: "sm",
                            disabled: busy,
                            ariaLabel: `${heading} custom answer`,
                            testId: `question-field-custom-${field.key}`,
                            onInput: (value) =>
                              QuestionCardMessage.UpdatedCustomText({ key: field.key, value })
                          })
                        : null
                    )
                  }

                  // Text / number / integer input
                  return h.div.key(field.key).class("flex flex-col gap-1").children(
                    h.label.class("text-xs font-medium text-primary").children(
                      field.required ? `${heading} *` : heading
                    ),
                    Input(h, {
                      value: model.textValues[field.key] ?? "",
                      type:
                        field.type === "number" || field.type === "integer"
                          ? "number"
                          : field.format === "email"
                            ? "email"
                            : field.format === "uri"
                              ? "url"
                              : field.format === "date"
                                ? "date"
                                : "text",
                      name: field.key,
                      placeholder: field.placeholder ?? (showSubDescription ? field.description : `Enter ${heading}`),
                      size: "sm",
                      disabled: busy,
                      ariaLabel: heading,
                      testId: `question-field-input-${field.key}`,
                      onInput: (value) =>
                        QuestionCardMessage.UpdatedTextField({ key: field.key, value })
                    }),
                    showSubDescription
                      ? h.span.class("text-xs text-tertiary").children(field.description!)
                      : null
                  )
                })
              ),

              h.div.class("flex items-center justify-end gap-2 pt-1").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: busy,
                  onClick: QuestionCardMessage.ClickedCancel(),
                  attrs: { "data-testid": "question-card-cancel" },
                  children: "Cancel"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  loading: Boolean(props.submitting),
                  disabled: busy,
                  onClick: QuestionCardMessage.ClickedSubmit(),
                  attrs: { "data-testid": "question-card-submit" },
                  children: props.submitting ? "Submitting…" : "Submit"
                })
              )
            )
      )
  }
})
