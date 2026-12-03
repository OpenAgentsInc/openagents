import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Redacted, Schema } from "effect"
import {
  ProviderAccountMutationAck,
  ProviderAccountPublic,
  ProviderOAuthKind
} from "@openagentsinc/shared/provider-accounts.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  Input
} from "@openagentsinc/ui/primitives"
import { CompleteProviderOAuthCommand } from "../commands/ProviderAccountCommands.ts"

export const ProviderOAuthCallbackFormProps = Schema.Struct({
  provider: ProviderOAuthKind,
  flowId: Schema.String,
  label: Schema.String,
  redirectUri: Schema.String
})
export type ProviderOAuthCallbackFormProps = typeof ProviderOAuthCallbackFormProps.Type

export const ProviderOAuthCallbackFormEvents = UiSchema.TaggedEnum({
  Completed: { account: ProviderAccountPublic },
  Cancelled: {}
})
export type ProviderOAuthCallbackFormEvents = typeof ProviderOAuthCallbackFormEvents.Type

/**
 * LEAF component isolating `Schema.Redacted(Schema.String)` pasted OAuth callback URLs /
 * authorization codes so OAuth codes NEVER serialize into SSR state, `history.state`,
 * or parent models.
 */
const ProviderOAuthCallbackFormModel = Schema.Struct({
  callbackInput: Schema.Redacted(Schema.String),
  submitting: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})

const ProviderOAuthCallbackFormMessage = UiSchema.TaggedEnum({
  EditedCallbackInput: { value: Schema.Redacted(Schema.String) },
  SubmittedCallback: {},
  SettledComplete: { result: ProviderAccountMutationAck },
  ClickedCancel: {}
})

export const ProviderOAuthCallbackForm = Html.component({
  name: "ProviderOAuthCallbackForm",
  props: ProviderOAuthCallbackFormProps,
  model: ProviderOAuthCallbackFormModel,
  message: ProviderOAuthCallbackFormMessage,
  events: ProviderOAuthCallbackFormEvents,
  restore: false
}).make({
  init: () => ({
    callbackInput: Redacted.make(""),
    submitting: false,
    error: null
  }),
  update: {
    EditedCallbackInput: ($, { value }) =>
      $.evolve({ callbackInput: value, error: null }),

    ClickedCancel: ($) =>
      $.evolve({ callbackInput: Redacted.make(""), error: null }).emit(
        ProviderOAuthCallbackFormEvents.Cancelled()
      ),

    SubmittedCallback: ($) => {
      if ($.model.submitting) return $.model
      const raw = Redacted.value($.model.callbackInput).trim()
      if (raw.length === 0) {
        return $.evolve({
          error: "Paste the final redirect URL from your browser address bar."
        })
      }
      return $.evolve({ submitting: true, error: null }).run(
        Command.map(
          CompleteProviderOAuthCommand.make({
            provider: $.props.provider,
            flowId: $.props.flowId,
            callbackInput: $.model.callbackInput
          }),
          (result) => ProviderOAuthCallbackFormMessage.SettledComplete({ result })
        )
      )
    },

    SettledComplete: ($, { result }) =>
      result._tag === "Saved"
        ? $.evolve({
            callbackInput: Redacted.make(""),
            submitting: false,
            error: null
          }).emit(ProviderOAuthCallbackFormEvents.Completed({ account: result.account }))
        : $.evolve({
            submitting: false,
            error: result.message
          })
  },
  view: (h, model) => {
    const props = h.props
    const promptCopy =
      props.provider === "openai"
        ? "If sign-in doesn't return automatically, paste the full redirect URL from the final browser page."
        : "If sign-in doesn't return automatically, paste the redirect URL or Google authorization code."

    return h.div
      .attrs({ "data-testid": "provider-oauth-callback-form" })
      .class("flex flex-col gap-2.5 rounded-lg border border-subtle bg-surface p-3")
      .children(
        h.p.class("text-xs text-secondary").children(promptCopy),

        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "provider-oauth-callback-error" }
            })
          : null,

        Input(h, {
          type: "password",
          value: Redacted.value(model.callbackInput),
          size: "sm",
          placeholder: `${props.redirectUri}?code=…&state=…`,
          disabled: model.submitting,
          testId: "provider-oauth-callback-input",
          ariaLabel: "OAuth redirect URL or code",
          attrs: { autocomplete: "off", spellcheck: "false" },
          onInput: (value) =>
            ProviderOAuthCallbackFormMessage.EditedCallbackInput({
              value: Redacted.make(value)
            }),
          onKeyDown: (evt) =>
            evt.key === "Enter" && !evt.composing
              ? ProviderOAuthCallbackFormMessage.SubmittedCallback()
              : undefined
        }),

        h.div.class("flex flex-wrap items-center justify-end gap-2").children(
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            disabled: model.submitting,
            attrs: { "data-testid": "provider-oauth-callback-cancel-btn" },
            onClick: ProviderOAuthCallbackFormMessage.ClickedCancel(),
            children: "Cancel"
          }),
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            loading: model.submitting,
            disabled: model.submitting,
            attrs: { "data-testid": "provider-oauth-callback-submit-btn" },
            onClick: ProviderOAuthCallbackFormMessage.SubmittedCallback(),
            children: [
              Icon(h, { name: "check", size: 12 }),
              h.span(model.submitting ? "Verifying…" : "Complete sign-in")
            ]
          })
        )
      )
  }
})
