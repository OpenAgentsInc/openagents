import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { Alert } from "../Alert.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Checkbox } from "../Checkbox.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import { Kbd } from "../Kbd.ts"
import { Card } from "../Surface.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

/**
 * Pure monochrome `@effect/ui` component rendering:
 *  - MCP `2026-07-28` Multi-Round-Trip Elicitations (`elicitation/create`) in
 *    Form Mode (collapsible header + keyboard-indexed radio option rows + typed
 *    fields) and URL Consent Mode.
 *  - Inline MCP OAuth sign-in prompts (`auth_required`) with external consent
 *    link, copy-link feedback, and optional redirect/callback URL paste input.
 *
 * Built exclusively with `src/ui/` design system primitives and OpenAgents
 * monochrome semantic tokens.
 */

export const McpElicitationFieldProp = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals(["string", "number", "integer", "boolean"]),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
  defaultValue: Schema.optional(Schema.String),
  enumValues: Schema.optional(Schema.Array(Schema.String)),
  enumLabels: Schema.optional(Schema.Array(Schema.String)),
  format: Schema.optional(Schema.String)
})

export type McpElicitationFieldProp = typeof McpElicitationFieldProp.Type

export const McpElicitationResolvedState = Schema.Literals([
  "accepted",
  "declined",
  "cancelled",
  "signed_in"
])
export type McpElicitationResolvedState = typeof McpElicitationResolvedState.Type

export const McpElicitationCardProps = Schema.Struct({
  requestKey: Schema.String,
  mode: Schema.Literals(["form", "url", "oauth"]),
  title: Schema.optional(Schema.String),
  serverName: Schema.optional(Schema.String),
  message: Schema.String,
  fields: Schema.optional(Schema.Array(McpElicitationFieldProp)),
  url: Schema.optional(Schema.String),
  elicitationId: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  disabled: Schema.optional(Schema.Boolean),
  submitting: Schema.optional(Schema.Boolean),
  resolvedState: Schema.optional(McpElicitationResolvedState),
  error: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})

export type McpElicitationCardProps = typeof McpElicitationCardProps.Type

export const McpElicitationCardModel = Schema.Struct({
  values: Schema.Record(Schema.String, Schema.String),
  boolValues: Schema.Record(Schema.String, Schema.Boolean),
  callbackUrl: Schema.String,
  collapsed: Schema.Boolean,
  copiedUrl: Schema.Boolean,
  validationError: Schema.NullOr(Schema.String)
})
export type McpElicitationCardModel = typeof McpElicitationCardModel.Type

export const McpElicitationCardMessage = UiSchema.TaggedEnum({
  UpdatedTextField: { name: Schema.String, value: Schema.String },
  PickedEnumOption: { name: Schema.String, value: Schema.String },
  ToggledBooleanField: { name: Schema.String, checked: Schema.Boolean },
  UpdatedCallbackUrl: { value: Schema.String },
  ToggledCollapsed: {},
  ClickedCopyUrl: { url: Schema.String },
  CompletedCopyUrl: { copied: Schema.Boolean },
  ClickedAccept: {},
  ClickedDecline: {},
  ClickedCancel: {}
})
export type McpElicitationCardMessage = typeof McpElicitationCardMessage.Type

export const McpElicitationCardEvents = UiSchema.TaggedEnum({
  Accepted: {
    requestKey: Schema.String,
    contentJson: Schema.String
  },
  Declined: { requestKey: Schema.String },
  Cancelled: { requestKey: Schema.String }
})

export type McpElicitationCardEvents = typeof McpElicitationCardEvents.Type

const CopyUrlToClipboardCommand = Command.make(
  "openagents/CopyElicitationUrl",
  { args: { url: Schema.String }, mode: "switch" },
  ({ url }) =>
    Effect.promise(async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(url)
          return McpElicitationCardMessage.CompletedCopyUrl({ copied: true })
        }
      } catch {
        // fallback ignored
      }
      return McpElicitationCardMessage.CompletedCopyUrl({ copied: false })
    })
)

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

const resolvedLabel = (state: McpElicitationResolvedState): string => {
  switch (state) {
    case "signed_in":
      return "Signed in"
    case "accepted":
      return "Submitted"
    case "declined":
      return "Declined"
    case "cancelled":
      return "Cancelled"
  }
}

const OptionRadioMark = <Msg>(h: Html.H<Msg>, checked: boolean) =>
  h.span
    .attrs({ "aria-hidden": "true" })
    .class(
      checked
        ? "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-strong bg-primary"
        : "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-default bg-surface"
    )
    .children(
      checked
        ? h.span.class("size-1.5 rounded-full bg-surface")
        : null
    )

export const McpElicitationCard = Html.component({
  name: "McpElicitationCard",
  props: McpElicitationCardProps,
  model: McpElicitationCardModel,
  message: McpElicitationCardMessage,
  events: McpElicitationCardEvents,
  restore: false
}).make({
  init: ({ props }) => {
    const values: Record<string, string> = {}
    const boolValues: Record<string, boolean> = {}
    for (const f of props.fields ?? []) {
      if (f.type === "boolean") {
        boolValues[f.name] = f.defaultValue === "true"
      } else if (f.defaultValue !== undefined) {
        values[f.name] = f.defaultValue
      } else if (f.enumValues && f.enumValues.length > 0) {
        values[f.name] = f.enumValues[0]!
      } else {
        values[f.name] = ""
      }
    }
    return {
      values,
      boolValues,
      callbackUrl: "",
      collapsed: false,
      copiedUrl: false,
      validationError: null
    }
  },

  update: {
    UpdatedTextField: ($, { name, value }) =>
      $.evolve({
        values: { ...$.model.values, [name]: value },
        validationError: null
      }),

    PickedEnumOption: ($, { name, value }) =>
      $.evolve({
        values: { ...$.model.values, [name]: value },
        validationError: null
      }),

    ToggledBooleanField: ($, { name, checked }) =>
      $.evolve({
        boolValues: { ...$.model.boolValues, [name]: checked },
        validationError: null
      }),

    UpdatedCallbackUrl: ($, { value }) =>
      $.evolve({
        callbackUrl: value,
        validationError: null
      }),

    ToggledCollapsed: ($) => $.evolve({ collapsed: !$.model.collapsed }),

    ClickedCopyUrl: ($, { url }) =>
      $.evolve({ copiedUrl: true }).run(CopyUrlToClipboardCommand.make({ url })),

    CompletedCopyUrl: ($, { copied }) => $.evolve({ copiedUrl: copied }),

    ClickedAccept: ($) => {
      if ($.props.disabled || $.props.submitting || $.props.resolvedState !== undefined) {
        return $.model
      }
      if ($.props.mode === "url") {
        return $.evolve({ validationError: null }).emit(
          McpElicitationCardEvents.Accepted({
            requestKey: $.props.requestKey,
            contentJson: "{}"
          })
        )
      }

      if ($.props.mode === "oauth") {
        const pasted = $.model.callbackUrl.trim()
        const payload = pasted.length > 0 ? { callbackUrl: pasted } : {}
        return $.evolve({ validationError: null }).emit(
          McpElicitationCardEvents.Accepted({
            requestKey: $.props.requestKey,
            contentJson: JSON.stringify(payload)
          })
        )
      }

      const content: Record<string, string | number | boolean> = {}
      for (const field of $.props.fields ?? []) {
        if (field.type === "boolean") {
          content[field.name] = $.model.boolValues[field.name] === true
          continue
        }
        const raw = ($.model.values[field.name] ?? "").trim()
        if (raw.length === 0) {
          if (field.required) {
            return $.evolve({
              validationError: `${field.title ?? field.name} is required.`
            })
          }
          continue
        }
        if (field.type === "number" || field.type === "integer") {
          const parsed = Number(raw)
          if (!Number.isFinite(parsed) || (field.type === "integer" && !Number.isInteger(parsed))) {
            return $.evolve({
              validationError: `${field.title ?? field.name} must be a valid ${field.type}.`
            })
          }
          content[field.name] = parsed
          continue
        }
        if (field.enumValues && field.enumValues.length > 0 && !field.enumValues.includes(raw)) {
          return $.evolve({
            validationError: `${field.title ?? field.name} must be one of the listed options.`
          })
        }
        content[field.name] = raw
      }

      return $.evolve({ validationError: null }).emit(
        McpElicitationCardEvents.Accepted({
          requestKey: $.props.requestKey,
          contentJson: JSON.stringify(content)
        })
      )
    },

    ClickedDecline: ($) => {
      if ($.props.disabled || $.props.submitting || $.props.resolvedState !== undefined) {
        return $.model
      }
      return $.evolve({ validationError: null }).emit(
        McpElicitationCardEvents.Declined({ requestKey: $.props.requestKey })
      )
    },

    ClickedCancel: ($) => {
      if ($.props.disabled || $.props.submitting || $.props.resolvedState !== undefined) {
        return $.model
      }
      return $.evolve({ validationError: null }).emit(
        McpElicitationCardEvents.Cancelled({ requestKey: $.props.requestKey })
      )
    }
  },

  view: (h, model) => {
    const props = h.props
    const isUrlBased = props.mode === "url" || props.mode === "oauth"
    const safeUrl = isUrlBased ? isSafeExternalUrl(props.url) : null
    const busy = Boolean(props.disabled || props.submitting)
    const isResolved = props.resolvedState !== undefined
    const headerTitle =
      props.title ??
      (props.mode === "oauth"
        ? `Sign in to ${props.serverName ?? "MCP server"}`
        : props.mode === "url"
          ? "External Authorization Required"
          : "Additional Input Required")
    const displayError = model.validationError ?? props.error ?? null

    if (isResolved && props.resolvedState !== undefined) {
      return Card(h, {
        elevation: "secondary",
        className: "px-3.5 py-2.5 flex items-center justify-between gap-2 border border-subtle rounded-xl"
      })
        .attrs({
          "data-testid": props.testId ?? "mcp-elicitation-card",
          "data-resolved": props.resolvedState
        })
        .children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            Icon(h, {
              name:
                props.resolvedState === "signed_in" || props.resolvedState === "accepted"
                  ? "check-circle"
                  : "x",
              size: 14,
              className: "shrink-0 text-secondary"
            }),
            h.span.class("truncate text-xs font-medium text-primary").children(headerTitle)
          ),
          h.span
            .attrs({ "data-testid": "mcp-elicit-resolved" })
            .class("shrink-0 text-xs text-secondary")
            .children(resolvedLabel(props.resolvedState))
        )
    }

    return Card(h, {
      elevation: "secondary",
      className: "flex flex-col border border-subtle rounded-xl overflow-hidden"
    })
      .attrs({
        "data-testid": props.testId ?? "mcp-elicitation-card",
        "data-mode": props.mode
      })
      .children(
        // Collapsible top banner row
        h.div.class("flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-subtle bg-surface-secondary").children(
          primitiveButton(h)
            .attrs({
              type: "button",
              "aria-expanded": !model.collapsed ? "true" : "false",
              "data-testid": "mcp-elicit-toggle"
            })
            .class(
              "flex min-w-0 flex-1 items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer focus-visible:outline-none"
            )
            .on("click", () => McpElicitationCardMessage.ToggledCollapsed())
            .children(
              h.span.class("text-secondary shrink-0").children(
                Icon(h, {
                  name: props.mode === "oauth" ? "lock" : props.mode === "url" ? "external-link" : "filter",
                  size: 14
                })
              ),
              h.span.class("text-xs font-medium text-primary truncate").children(headerTitle),
              props.serverName && !headerTitle.includes(props.serverName)
                ? h.span.class("text-xs text-tertiary truncate").children(`· ${props.serverName}`)
                : null,
              model.collapsed
                ? h.span.class("min-w-0 flex-1 truncate text-xs text-tertiary").children(`— ${props.message}`)
                : null
            ),
          h.div.class("flex shrink-0 items-center gap-1").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              attrs: {
                "aria-label": model.collapsed ? "Expand prompt" : "Collapse prompt"
              },
              onClick: McpElicitationCardMessage.ToggledCollapsed(),
              children: Icon(h, {
                name: model.collapsed ? "chevron-down" : "chevron-up",
                size: 13
              })
            })
          )
        ),

        model.collapsed
          ? null
          : h.div.class("p-3.5 flex flex-col gap-3").children(
              h.p.class("text-xs text-secondary leading-relaxed").children(props.message),

              displayError !== null
                ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    description: displayError
                  })
                : null,

              props.mode === "oauth"
                ? h.div.class("flex flex-col gap-3").children(
                    h.p.class("text-xs text-tertiary leading-relaxed").children(
                      "Approve access in your browser. If it redirects to a page that cannot load here, copy that page's address and paste it below."
                    ),
                    props.url !== undefined
                      ? safeUrl !== null
                        ? h.div.class("flex flex-wrap items-center gap-2").children(
                            ButtonLink(h, {
                              href: safeUrl,
                              external: true,
                              color: "secondary",
                              variant: "outline",
                              size: "sm",
                              attrs: { "data-testid": "mcp-oauth-open-link" },
                              children: h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: "external-link", size: 13 }),
                                "Open sign-in page"
                              )
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              disabled: busy,
                              attrs: { "data-testid": "mcp-oauth-copy-link" },
                              onClick: McpElicitationCardMessage.ClickedCopyUrl({ url: safeUrl }),
                              children: h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: model.copiedUrl ? "check" : "copy", size: 13 }),
                                model.copiedUrl ? "Copied link" : "Copy link"
                              )
                            })
                          )
                        : Alert(h, {
                            color: "danger",
                            variant: "soft",
                            description: "Blocked unsafe non-HTTPS OAuth authorization URL."
                          })
                      : null,
                    props.scopes && props.scopes.length > 0
                      ? h.div.class("text-[11px] font-mono text-tertiary").children(
                          `Scopes: ${props.scopes.join(" ")}`
                        )
                      : null,
                    h.div.class("flex flex-col gap-1").children(
                      h.label.class("text-xs font-medium text-primary").children(
                        "Address of the page your browser opened"
                      ),
                      Input(h, {
                        value: model.callbackUrl,
                        type: "url",
                        name: "callbackUrl",
                        placeholder: "Paste callback URL (optional if already completed in browser)",
                        size: "sm",
                        disabled: busy,
                        ariaLabel: "Address of the page your browser opened",
                        testId: "mcp-oauth-callback-input",
                        onInput: (value) =>
                          McpElicitationCardMessage.UpdatedCallbackUrl({ value })
                      })
                    )
                  )
                : props.mode === "url"
                  ? h.div.class("flex flex-col gap-2").children(
                      safeUrl !== null
                        ? h.div.class("flex flex-wrap items-center gap-2").children(
                            ButtonLink(h, {
                              href: safeUrl,
                              external: true,
                              color: "primary",
                              variant: "soft",
                              size: "sm",
                              children: h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: "external-link", size: 13 }),
                                "Open consent page"
                              )
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              disabled: busy,
                              onClick: McpElicitationCardMessage.ClickedCopyUrl({ url: safeUrl }),
                              children: h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: model.copiedUrl ? "check" : "copy", size: 13 }),
                                model.copiedUrl ? "Copied link" : "Copy link"
                              )
                            })
                          )
                        : Alert(h, {
                            color: "danger",
                            variant: "soft",
                            description: "Blocked unsafe non-HTTPS elicitation URL."
                          })
                    )
                  : h.div.class("flex flex-col gap-3").children(
                      ...(props.fields ?? []).map((field) => {
                        const label = field.title ?? field.name
                        if (field.type === "boolean") {
                          return h.div.key(field.name).class("flex flex-col gap-1").children(
                            Checkbox(h, {
                              key: `chk_${field.name}`,
                              checked: model.boolValues[field.name] === true,
                              disabled: busy,
                              label,
                              testId: `mcp-elicit-bool-${field.name}`,
                              onCheckedChange: (checked) =>
                                McpElicitationCardMessage.ToggledBooleanField({ name: field.name, checked })
                            }),
                            field.description
                              ? h.span.class("text-xs text-tertiary").children(field.description)
                              : null
                          )
                        }

                        if (field.enumValues && field.enumValues.length > 0) {
                          const selected = model.values[field.name] ?? field.enumValues[0]!
                          return h.div.key(field.name).class("flex flex-col gap-1.5").children(
                            h.label.class("text-xs font-medium text-primary").children(
                              field.required ? `${label} *` : label
                            ),
                            h.div.class("flex flex-col gap-1").children(
                              ...field.enumValues.map((opt, idx) => {
                                const isSelected = selected === opt
                                const optLabel = field.enumLabels?.[idx] ?? opt
                                return primitiveButton(h)
                                  .key(`${field.name}_${opt}`)
                                  .attrs({
                                    type: "button",
                                    "aria-pressed": isSelected ? "true" : "false",
                                    "data-testid": `mcp-elicit-option-${field.name}-${opt}`
                                  })
                                  .prop("disabled", busy)
                                  .class(
                                    isSelected
                                      ? "flex w-full items-center gap-2.5 rounded-lg border border-default bg-surface px-2.5 py-1.5 text-left text-xs text-primary transition-colors cursor-pointer"
                                      : "flex w-full items-center gap-2.5 rounded-lg border border-transparent bg-transparent px-2.5 py-1.5 text-left text-xs text-secondary hover:bg-surface transition-colors cursor-pointer"
                                  )
                                  .on("click", () =>
                                    McpElicitationCardMessage.PickedEnumOption({
                                      name: field.name,
                                      value: opt
                                    })
                                  )
                                  .children(
                                    OptionRadioMark(h, isSelected),
                                    h.span.class("min-w-0 flex-1 truncate font-medium").children(optLabel),
                                    idx < 9
                                      ? Kbd(h, String(idx + 1))
                                      : null
                                  )
                              })
                            ),
                            field.description
                              ? h.span.class("text-xs text-tertiary").children(field.description)
                              : null
                          )
                        }

                        return h.div.key(field.name).class("flex flex-col gap-1").children(
                          h.label.class("text-xs font-medium text-primary").children(
                            field.required ? `${label} *` : label
                          ),
                          Input(h, {
                            value: model.values[field.name] ?? "",
                            type:
                              field.type === "number" || field.type === "integer"
                                ? "number"
                                : field.format === "email"
                                  ? "email"
                                  : "text",
                            name: field.name,
                            placeholder: field.description ?? `Enter ${label}`,
                            size: "sm",
                            disabled: busy,
                            ariaLabel: label,
                            testId: `mcp-elicit-input-${field.name}`,
                            onInput: (value) =>
                              McpElicitationCardMessage.UpdatedTextField({ name: field.name, value })
                          }),
                          field.description
                            ? h.span.class("text-xs text-tertiary").children(field.description)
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
                  onClick: McpElicitationCardMessage.ClickedCancel(),
                  attrs: { "data-testid": "mcp-elicit-cancel" },
                  children: "Cancel"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  disabled: busy,
                  onClick: McpElicitationCardMessage.ClickedDecline(),
                  attrs: { "data-testid": "mcp-elicit-decline" },
                  children: "Decline"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  loading: Boolean(props.submitting),
                  disabled: busy || (props.mode === "url" && safeUrl === null) || (props.mode === "oauth" && props.url !== undefined && safeUrl === null),
                  onClick: McpElicitationCardMessage.ClickedAccept(),
                  attrs: { "data-testid": "mcp-elicit-accept" },
                  children:
                    props.mode === "oauth"
                      ? model.callbackUrl.trim().length > 0
                        ? "Finish sign-in"
                        : "Continue"
                      : props.mode === "url"
                        ? "Continue"
                        : "Submit"
                })
              )
            )
      )
  }
})
