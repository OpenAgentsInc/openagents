import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { SupportedLocale, t } from "@openagentsinc/shared/i18n.ts"
import {
  extractSecretRequestLink,
  isValidOnePasswordReference,
  ONE_PASSWORD_PLACEHOLDER,
  SecretRequestItem,
  secretRequestPrivacyText,
  secretRequestStatusLabel,
  SecretSourceSummary
} from "@openagentsinc/shared/secrets.ts"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import { SegmentedControl } from "../SegmentedControl.ts"

export const SecretRequestCardProps = Schema.Struct({
  item: SecretRequestItem,
  sources: Schema.optional(Schema.Array(SecretSourceSummary)),
  submitting: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  locale: Schema.optional(SupportedLocale),
  testId: Schema.optional(Schema.String)
})
export type SecretRequestCardProps = typeof SecretRequestCardProps.Type

export const SecretRequestCardModel = Schema.Struct({
  /** `"direct"` for masked typing, or a configured `SecretSourceSummary.id` for `op://` references. */
  selectedSourceId: Schema.String,
  values: Schema.Record(Schema.String, Schema.String),
  revealedFields: Schema.Record(Schema.String, Schema.Boolean),
  reference: Schema.String,
  localError: Schema.NullOr(Schema.String)
})
export type SecretRequestCardModel = typeof SecretRequestCardModel.Type

export const SecretRequestCardMessage = UiSchema.TaggedEnum({
  SelectedSource: { sourceId: Schema.String },
  UpdatedField: { key: Schema.String, value: Schema.String },
  ToggledRevealField: { key: Schema.String },
  UpdatedReference: { value: Schema.String },
  ClickedSubmit: {},
  ClickedDecline: {}
})
export type SecretRequestCardMessage = typeof SecretRequestCardMessage.Type

export const SecretRequestCardEvents = UiSchema.TaggedEnum({
  SubmittedDirect: {
    requestId: Schema.String,
    sessionId: Schema.String,
    values: Schema.Record(Schema.String, Schema.String)
  },
  SubmittedReference: {
    requestId: Schema.String,
    sessionId: Schema.String,
    providerId: Schema.String,
    reference: Schema.String
  },
  Declined: {
    requestId: Schema.String,
    sessionId: Schema.String
  }
})
export type SecretRequestCardEvents = typeof SecretRequestCardEvents.Type

interface NormalizedSecretField {
  readonly key: string
  readonly label: string
  readonly placeholder: string
  readonly secret: boolean
}

const normalizeFields = (
  item: SecretRequestItem,
  locale?: SupportedLocale
): ReadonlyArray<NormalizedSecretField> => {
  if (!item.fields || item.fields.length === 0) {
    return [
      {
        key: "default",
        label: item.label,
        placeholder: item.placeholder ?? t("secretRequest.defaultPlaceholder", undefined, locale),
        secret: true
      }
    ]
  }
  return item.fields.map((field) => ({
    key: field.name,
    label: field.label,
    placeholder: field.placeholder ?? "",
    secret: field.secret !== false
  }))
}

const readFieldValue = (values: Readonly<Record<string, string>>, key: string): string =>
  Object.prototype.hasOwnProperty.call(values, key) ? (values[key] ?? "") : ""

const isFieldRevealed = (revealed: Readonly<Record<string, boolean>>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(revealed, key) ? Boolean(revealed[key]) : false

/**
 * Monochrome `@effect/ui` in-thread ephemeral Secret Request Card.
 *
 * Allows resolving an agent secret request either via a configured 1Password
 * `op://vault/item/field` reference or via direct masked input. Values are
 * cleared from component state immediately on submission and delivered strictly
 * to ephemeral session memory / loopback proxy — NEVER persisted to transcripts.
 */
export const SecretRequestCard = Html.component({
  name: "SecretRequestCard",
  props: SecretRequestCardProps,
  model: SecretRequestCardModel,
  message: SecretRequestCardMessage,
  events: SecretRequestCardEvents
}).make({
  init: () => ({
    selectedSourceId: "direct",
    values: {},
    revealedFields: {},
    reference: "",
    localError: null
  }),
  update: {
    SelectedSource: ($, { sourceId }) =>
      $.evolve({
        selectedSourceId: sourceId,
        localError: null
      }),

    UpdatedField: ($, { key, value }) =>
      $.evolve({
        values: { ...$.model.values, [key]: value },
        localError: null
      }),

    ToggledRevealField: ($, { key }) =>
      $.evolve({
        revealedFields: {
          ...$.model.revealedFields,
          [key]: !isFieldRevealed($.model.revealedFields, key)
        }
      }),

    UpdatedReference: ($, { value }) =>
      $.evolve({
        reference: value,
        localError: null
      }),

    ClickedSubmit: ($) => {
      if ($.props.submitting || $.props.item.status !== "pending") return $.model
      const item = $.props.item
      const locale = $.props.locale
      const sources = $.props.sources ?? []
      const hasMultipleFields = Boolean(item.fields && item.fields.length > 0)
      const activeSource =
        !hasMultipleFields && $.model.selectedSourceId !== "direct"
          ? (sources.find((s) => s.id === $.model.selectedSourceId) ?? null)
          : null

      if (activeSource !== null) {
        const ref = $.model.reference.trim()
        if (!isValidOnePasswordReference(ref)) {
          return $.evolve({
            localError:
              activeSource.invalidReferenceMessage ||
              t("secretRequest.invalidReference", undefined, locale)
          })
        }
        return $.evolve({
          reference: "",
          values: {},
          localError: null
        }).emit(
          SecretRequestCardEvents.SubmittedReference({
            requestId: item.id,
            sessionId: item.sessionId,
            providerId: activeSource.id,
            reference: ref
          })
        )
      }

      const fields = normalizeFields(item, locale)
      const collected: Record<string, string> = {}
      for (const f of fields) {
        const val = readFieldValue($.model.values, f.key).trim()
        if (val.length === 0) {
          return $.evolve({
            localError: t("secretRequest.emptyValueError", undefined, locale)
          })
        }
        collected[f.key] = val
      }

      // Immediately clear typed secrets from component state on submit so
      // password managers do not prompt to save logins and secrets never linger.
      return $.evolve({
        values: {},
        revealedFields: {},
        localError: null
      }).emit(
        SecretRequestCardEvents.SubmittedDirect({
          requestId: item.id,
          sessionId: item.sessionId,
          values: collected
        })
      )
    },

    ClickedDecline: ($) => {
      if ($.props.submitting || $.props.item.status !== "pending") return $.model
      return $.evolve({
        values: {},
        reference: "",
        localError: null
      }).emit(
        SecretRequestCardEvents.Declined({
          requestId: $.props.item.id,
          sessionId: $.props.item.sessionId
        })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const { item, locale } = props
    const testId = props.testId ?? `secret-request-card-${item.id}`

    // Resolved / answered summary row — never renders secret values.
    if (item.status !== "pending") {
      const statusIcon =
        item.status === "saved" ? "check" : item.status === "declined" ? "minus" : "lock"
      return h.div
        .attrs({
          "data-testid": testId,
          "data-secret-status": item.status
        })
        .class(
          "flex min-w-0 items-center gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
        )
        .children(
          Icon(h, { name: statusIcon, size: 13, className: "shrink-0 text-tertiary" }),
          h.span.class("truncate font-medium text-primary").children(item.label),
          h.span.class("text-tertiary").children("·"),
          h.span.class("truncate text-secondary").children(secretRequestStatusLabel(item.status, locale))
        )
    }

    const busy = Boolean(props.submitting)
    const fields = normalizeFields(item, locale)
    const isMultiField = Boolean(item.fields && item.fields.length > 0)
    const sources = isMultiField ? [] : (props.sources ?? [])
    const activeSource =
      !isMultiField && model.selectedSourceId !== "direct"
        ? (sources.find((s) => s.id === model.selectedSourceId) ?? null)
        : null
    const link = extractSecretRequestLink(item)
    const errorMessage = model.localError ?? props.error ?? null

    const canSubmit =
      activeSource !== null
        ? model.reference.trim().length > 0
        : fields.every((f) => readFieldValue(model.values, f.key).trim().length > 0)

    const sourceOptions = [
      { value: "direct", label: t("secretRequest.directInput", undefined, locale) },
      ...sources.map((s) => ({ value: s.id, label: s.label }))
    ]

    const renderFieldInput = (field: NormalizedSecretField) => {
      const value = readFieldValue(model.values, field.key)
      const revealed = isFieldRevealed(model.revealedFields, field.key)
      const inputType = field.secret && !revealed ? "password" : "text"

      const inputNode = Input(h, {
        value,
        type: inputType,
        size: "sm",
        placeholder: field.placeholder,
        disabled: busy,
        invalid: errorMessage !== null,
        ariaLabel: field.label,
        testId: `secret-field-${field.key}`,
        attrs: {
          autocomplete: "off",
          autocorrect: "off",
          autocapitalize: "off",
          spellcheck: "false",
          "data-1p-ignore": "true",
          "data-lpignore": "true",
          "data-bwignore": "true"
        },
        onInput: (next) => SecretRequestCardMessage.UpdatedField({ key: field.key, value: next }),
        onKeyDown: (evt) =>
          evt.key === "Enter" && !evt.composing
            ? SecretRequestCardMessage.ClickedSubmit()
            : undefined,
        endAdornment: field.secret
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "3xs",
              uniform: true,
              disabled: busy,
              attrs: {
                "aria-label": revealed
                  ? t("secretRequest.hideValue", { label: field.label }, locale)
                  : t("secretRequest.showValue", { label: field.label }, locale),
                "aria-pressed": revealed ? "true" : "false",
                "data-testid": `secret-toggle-reveal-${field.key}`
              },
              onClick: SecretRequestCardMessage.ToggledRevealField({ key: field.key }),
              children: Icon(h, { name: revealed ? "eye-off" : "eye", size: 13 })
            })
          : undefined
      })

      if (!isMultiField) return h.div.key(`sf-${field.key}`).class("min-w-0 flex-1").children(inputNode)
      return h.div.key(`sf-${field.key}`).class("flex min-w-0 flex-col gap-1").children(
        h.span.class("text-xs font-medium text-secondary").children(field.label),
        inputNode
      )
    }

    return h.section
      .attrs({
        role: "region",
        "aria-label": item.label,
        "data-testid": testId,
        "data-secret-status": "pending"
      })
      .class("flex min-w-0 flex-col gap-3 rounded-xl border border-default bg-surface-elevated p-4")
      .children(
        // Header: title + ephemeral badge + optional reason
        h.div.class("flex min-w-0 flex-col gap-1").children(
          h.div.class("flex min-w-0 items-center justify-between gap-2").children(
            h.div.class("flex min-w-0 items-center gap-2").children(
              Icon(h, { name: "key", size: 14, className: "shrink-0 text-secondary" }),
              h.span.class("truncate text-sm font-medium text-primary").children(item.label)
            ),
            Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              children: item.delivery === "file" ? "0600 file" : "Ephemeral"
            })
          ),
          item.reason.trim().length > 0
            ? h.p.class("text-xs text-secondary break-words").children(item.reason)
            : null
        ),

        // Optional external documentation / token console link (strictly http(s))
        link !== null
          ? h.div.class("flex min-w-0 flex-col items-start gap-1").children(
              ButtonLink(h, {
                href: link.href,
                external: true,
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "secret-external-link" },
                children: [
                  h.span(t("secretRequest.openHost", { host: link.host }, locale)),
                  Icon(h, { name: "external-link", size: 12 })
                ]
              }),
              item.url !== undefined
                ? h.p.class("font-mono text-[11px] text-tertiary break-all").children(item.url)
                : null
            )
          : null,

        // Optional 1Password / secret-provider source switcher for single-field requests
        sources.length > 0
          ? h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
              SegmentedControl(h, {
                key: `secret-source-${item.id}`,
                value: activeSource?.id ?? "direct",
                size: "sm",
                ariaLabel: t("secretRequest.sourceLabel", undefined, locale),
                testId: "secret-source-control",
                options: sourceOptions,
                onChange: (sourceId) => SecretRequestCardMessage.SelectedSource({ sourceId })
              })
            )
          : null,

        // Input area (either 1Password op:// reference or direct masked input fields)
        activeSource !== null
          ? h.div.class("flex min-w-0 items-center gap-2").children(
              h.div.class("min-w-0 flex-1").children(
                Input(h, {
                  value: model.reference,
                  type: "text",
                  size: "sm",
                  placeholder: activeSource.referencePlaceholder || ONE_PASSWORD_PLACEHOLDER,
                  disabled: busy,
                  invalid: errorMessage !== null,
                  ariaLabel: `${item.label} (${activeSource.label})`,
                  testId: "secret-reference-input",
                  className: "font-mono",
                  attrs: {
                    autocomplete: "off",
                    autocorrect: "off",
                    autocapitalize: "off",
                    spellcheck: "false"
                  },
                  onInput: (value) => SecretRequestCardMessage.UpdatedReference({ value }),
                  onKeyDown: (evt) =>
                    evt.key === "Enter" && !evt.composing
                      ? SecretRequestCardMessage.ClickedSubmit()
                      : undefined
                })
              )
            )
          : h.div.class("flex min-w-0 flex-col gap-2.5").children(
              ...fields.map((f) => renderFieldInput(f))
            ),

        // Inline validation or submission error
        errorMessage !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: errorMessage
            })
          : null,

        // Footer: privacy guarantee + Decline & Save securely actions
        h.div.class("flex min-w-0 flex-wrap items-center justify-between gap-2 pt-0.5").children(
          h.p
            .attrs({ "data-testid": "secret-privacy-note" })
            .class("flex min-w-0 grow basis-52 items-center gap-1.5 text-[11px] text-tertiary")
            .children(
              Icon(h, { name: "shield", size: 13, className: "shrink-0" }),
              h.span(secretRequestPrivacyText(item.delivery, locale))
            ),
          h.div.class("ml-auto flex shrink-0 items-center gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "secret-decline-btn" },
              onClick: SecretRequestCardMessage.ClickedDecline(),
              children: t("secretRequest.decline", undefined, locale)
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              disabled: busy || !canSubmit,
              loading: busy,
              attrs: { "data-testid": "secret-save-btn" },
              onClick: SecretRequestCardMessage.ClickedSubmit(),
              children: [
                Icon(h, { name: "lock", size: 12 }),
                h.span(t("secretRequest.saveSecurely", undefined, locale))
              ]
            })
          )
        )
      )
  }
})
