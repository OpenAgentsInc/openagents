import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Redacted, Schema } from "effect"
import {
  ProviderAccountMutationAck,
  ProviderAccountPublic,
  ProviderBackend
} from "@openagentsinc/shared/provider-accounts.ts"
import { Button, Input, Textarea } from "@openagentsinc/ui/primitives"
import { SettingsNote } from "@openagentsinc/ui/workbench"
import { SaveProviderCredentialCommand } from "../commands/ProviderAccountCommands.ts"

export const ProviderCredentialFormProps = Schema.Struct({
  provider: Schema.Literals(["anthropic", "openai", "google"]),
  authKind: Schema.Literals(["api_key", "setup_token", "vertex_adc"]),
  backend: Schema.optional(ProviderBackend),
  defaultLabel: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  /** The account name. The host edits it in its Advanced fold. */
  label: Schema.optional(Schema.String),
  /** An OpenAI organization id. The host edits it in its Advanced fold. */
  organizationId: Schema.optional(Schema.String),
  /** One short muted line beside Connect, such as `API key · Cloud & Local`. */
  note: Schema.optional(Schema.String)
})
export type ProviderCredentialFormProps = typeof ProviderCredentialFormProps.Type

export const ProviderCredentialFormEvents = UiSchema.TaggedEnum({
  Saved: { account: ProviderAccountPublic }
})
export type ProviderCredentialFormEvents = typeof ProviderCredentialFormEvents.Type

/**
 * LEAF component isolating `Schema.Redacted(Schema.String)` secret inputs so
 * credentials NEVER serialize into SSR page state, `history.state`, or parent models.
 *
 * At rest it is one secret field and one Connect button. Bedrock and Vertex
 * add the fields they need. The name and organization live in the host.
 */
const ProviderCredentialFormModel = Schema.Struct({
  secret: Schema.Redacted(Schema.String),
  secondarySecret: Schema.Redacted(Schema.String),
  awsRegion: Schema.String,
  gcpProject: Schema.String,
  gcpLocation: Schema.String,
  submitting: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})

const ProviderCredentialFormMessage = UiSchema.TaggedEnum({
  EditedSecret: { value: Schema.Redacted(Schema.String) },
  EditedSecondarySecret: { value: Schema.Redacted(Schema.String) },
  EditedAwsRegion: { value: Schema.String },
  EditedGcpProject: { value: Schema.String },
  EditedGcpLocation: { value: Schema.String },
  SubmittedForm: {},
  SettledSave: { result: ProviderAccountMutationAck }
})

export const ProviderCredentialForm = Html.component({
  name: "ProviderCredentialForm",
  props: ProviderCredentialFormProps,
  model: ProviderCredentialFormModel,
  message: ProviderCredentialFormMessage,
  events: ProviderCredentialFormEvents,
  restore: false
}).make({
  init: () => ({
    secret: Redacted.make(""),
    secondarySecret: Redacted.make(""),
    awsRegion: "us-east-1",
    gcpProject: "",
    gcpLocation: "us-central1",
    submitting: false,
    error: null
  }),
  update: {
    EditedSecret: ($, { value }) => $.evolve({ secret: value, error: null }),
    EditedSecondarySecret: ($, { value }) => $.evolve({ secondarySecret: value, error: null }),
    EditedAwsRegion: ($, { value }) => $.evolve({ awsRegion: value, error: null }),
    EditedGcpProject: ($, { value }) => $.evolve({ gcpProject: value, error: null }),
    EditedGcpLocation: ($, { value }) => $.evolve({ gcpLocation: value, error: null }),

    SubmittedForm: ($) => {
      if ($.model.submitting) return $.model
      const secretVal = Redacted.value($.model.secret).trim()
      const isBedrock = $.props.backend === "bedrock"
      const isVertex = $.props.authKind === "vertex_adc" || $.props.backend === "vertex"

      if (isBedrock && $.model.awsRegion.trim().length === 0) {
        return $.evolve({ error: "Enter an AWS region, such as us-east-1." })
      }
      if (isVertex && $.model.gcpProject.trim().length === 0) {
        return $.evolve({ error: "Enter your Google Cloud project." })
      }
      if (secretVal.length === 0) {
        return $.evolve({
          error: isVertex
            ? "Paste a service account key or access token."
            : isBedrock
              ? "Enter a Bedrock or AWS access key."
              : $.props.authKind === "setup_token"
                ? "Paste your Claude setup token."
                : "Enter your API key."
        })
      }

      const secondaryVal = Redacted.value($.model.secondarySecret).trim()
      const labelTrimmed = ($.props.label ?? $.props.defaultLabel).trim()
      const orgTrimmed = ($.props.organizationId ?? "").trim()

      return $.evolve({ submitting: true, error: null }).run(
        Command.map(
          SaveProviderCredentialCommand.make({
            provider: $.props.provider,
            authKind: $.props.authKind,
            ...($.props.backend !== undefined ? { backend: $.props.backend } : {}),
            ...(labelTrimmed.length > 0 ? { label: labelTrimmed } : {}),
            ...($.props.teamId !== undefined ? { teamId: $.props.teamId } : {}),
            secret: $.model.secret,
            ...(secondaryVal.length > 0 ? { secondarySecret: $.model.secondarySecret } : {}),
            ...(orgTrimmed.length > 0 ? { organizationId: orgTrimmed } : {}),
            ...(isBedrock ? { awsRegion: $.model.awsRegion.trim() } : {}),
            ...(isVertex
              ? {
                  gcpProject: $.model.gcpProject.trim(),
                  gcpLocation: $.model.gcpLocation.trim() || "us-central1"
                }
              : {})
          }),
          (result) => ProviderCredentialFormMessage.SettledSave({ result })
        )
      )
    },

    SettledSave: ($, { result }) =>
      result._tag === "Saved"
        ? $.evolve({
            submitting: false,
            error: null,
            secret: Redacted.make(""),
            secondarySecret: Redacted.make("")
          }).emit(ProviderCredentialFormEvents.Saved({ account: result.account }))
        : $.evolve({
            submitting: false,
            error: result.message
          })
  },
  view: (h, model) => {
    const props = h.props
    const isBedrock = props.backend === "bedrock"
    const isVertex = props.authKind === "vertex_adc" || props.backend === "vertex"
    const isSetupToken = props.authKind === "setup_token"

    const secretLabel = isVertex
      ? "Service account key"
      : isBedrock
        ? "Bedrock key"
        : isSetupToken
          ? "Claude setup token"
          : "API key"

    const secretPlaceholder = isVertex
      ? "Service account JSON"
      : isBedrock
        ? "ABSK…"
        : isSetupToken
          ? "sk-ant-oat01-…"
          : props.provider === "anthropic"
            ? "sk-ant-…"
            : props.provider === "openai"
              ? "sk-proj-…"
              : "AIza…"

    const onKeyDown = (evt: { readonly key: string; readonly composing: boolean }) =>
      evt.key === "Enter" && !evt.composing
        ? ProviderCredentialFormMessage.SubmittedForm()
        : undefined

    return h.div
      .attrs({ "data-testid": "provider-credential-form" })
      .class("flex flex-col gap-2")
      .children(
        isBedrock
          ? Input(h, {
              value: model.awsRegion,
              size: "md",
              placeholder: "us-east-1",
              disabled: model.submitting,
              testId: "provider-credential-region-input",
              ariaLabel: "AWS region",
              onInput: (value) => ProviderCredentialFormMessage.EditedAwsRegion({ value })
            })
          : null,

        isVertex
          ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
              Input(h, {
                value: model.gcpProject,
                size: "md",
                placeholder: "my-project",
                disabled: model.submitting,
                testId: "provider-credential-project-input",
                ariaLabel: "Google Cloud project",
                onInput: (value) => ProviderCredentialFormMessage.EditedGcpProject({ value })
              }),
              Input(h, {
                value: model.gcpLocation,
                size: "md",
                placeholder: "us-central1",
                disabled: model.submitting,
                testId: "provider-credential-location-input",
                ariaLabel: "Google Cloud location",
                onInput: (value) => ProviderCredentialFormMessage.EditedGcpLocation({ value })
              })
            )
          : null,

        isVertex
          ? Textarea(h, {
              value: Redacted.value(model.secret),
              rows: 3,
              size: "md",
              placeholder: secretPlaceholder,
              disabled: model.submitting,
              attrs: {
                "data-testid": "provider-credential-secret-input",
                "aria-label": secretLabel,
                autocomplete: "off",
                spellcheck: "false"
              },
              onInput: (value) =>
                ProviderCredentialFormMessage.EditedSecret({ value: Redacted.make(value) })
            })
          : Input(h, {
              type: "password",
              value: Redacted.value(model.secret),
              size: "md",
              placeholder: secretPlaceholder,
              disabled: model.submitting,
              testId: "provider-credential-secret-input",
              ariaLabel: secretLabel,
              attrs: { autocomplete: "off", spellcheck: "false" },
              onInput: (value) =>
                ProviderCredentialFormMessage.EditedSecret({ value: Redacted.make(value) }),
              onKeyDown
            }),

        isBedrock
          ? Input(h, {
              type: "password",
              value: Redacted.value(model.secondarySecret),
              size: "md",
              placeholder: "AWS secret key",
              disabled: model.submitting,
              testId: "provider-credential-secondary-secret-input",
              ariaLabel: "AWS secret key",
              attrs: { autocomplete: "off", spellcheck: "false" },
              onInput: (value) =>
                ProviderCredentialFormMessage.EditedSecondarySecret({
                  value: Redacted.make(value)
                })
            })
          : null,

        h.div.class("flex flex-wrap items-center gap-3").children(
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            loading: model.submitting,
            disabled: model.submitting,
            attrs: { "data-testid": "provider-credential-save-btn" },
            onClick: ProviderCredentialFormMessage.SubmittedForm(),
            children: model.submitting ? "Connecting…" : "Connect"
          }),
          props.note !== undefined
            ? h.span.class("text-xs text-tertiary").children(props.note)
            : null
        ),

        model.error !== null
          ? SettingsNote(h, {
              text: model.error,
              tone: "alert",
              testId: "provider-credential-error"
            })
          : null
      )
  }
})
