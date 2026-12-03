import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Redacted, Schema } from "effect"
import {
  ProviderAccountMutationAck,
  ProviderAccountPublic,
  ProviderBackend
} from "@openagentsinc/shared/provider-accounts.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  Input,
  Textarea
} from "@openagentsinc/ui/primitives"
import { SaveProviderCredentialCommand } from "../commands/ProviderAccountCommands.ts"

export const ProviderCredentialFormProps = Schema.Struct({
  provider: Schema.Literals(["anthropic", "openai", "google"]),
  authKind: Schema.Literals(["api_key", "setup_token", "vertex_adc"]),
  backend: Schema.optional(ProviderBackend),
  defaultLabel: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String))
})
export type ProviderCredentialFormProps = typeof ProviderCredentialFormProps.Type

export const ProviderCredentialFormEvents = UiSchema.TaggedEnum({
  Saved: { account: ProviderAccountPublic },
  Cancelled: {}
})
export type ProviderCredentialFormEvents = typeof ProviderCredentialFormEvents.Type

/**
 * LEAF component isolating `Schema.Redacted(Schema.String)` secret inputs so
 * credentials NEVER serialize into SSR page state, `history.state`, or parent models.
 */
const ProviderCredentialFormModel = Schema.Struct({
  label: Schema.String,
  secret: Schema.Redacted(Schema.String),
  secondarySecret: Schema.Redacted(Schema.String),
  baseUrl: Schema.String,
  organizationId: Schema.String,
  awsRegion: Schema.String,
  gcpProject: Schema.String,
  gcpLocation: Schema.String,
  submitting: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})

const ProviderCredentialFormMessage = UiSchema.TaggedEnum({
  EditedLabel: { value: Schema.String },
  EditedSecret: { value: Schema.Redacted(Schema.String) },
  EditedSecondarySecret: { value: Schema.Redacted(Schema.String) },
  EditedBaseUrl: { value: Schema.String },
  EditedOrganizationId: { value: Schema.String },
  EditedAwsRegion: { value: Schema.String },
  EditedGcpProject: { value: Schema.String },
  EditedGcpLocation: { value: Schema.String },
  SubmittedForm: {},
  SettledSave: { result: ProviderAccountMutationAck },
  ClickedCancel: {}
})

export const ProviderCredentialForm = Html.component({
  name: "ProviderCredentialForm",
  props: ProviderCredentialFormProps,
  model: ProviderCredentialFormModel,
  message: ProviderCredentialFormMessage,
  events: ProviderCredentialFormEvents,
  restore: false
}).make({
  init: ($) => ({
    label: $.props.defaultLabel,
    secret: Redacted.make(""),
    secondarySecret: Redacted.make(""),
    baseUrl: "",
    organizationId: "",
    awsRegion: "us-east-1",
    gcpProject: "",
    gcpLocation: "us-central1",
    submitting: false,
    error: null
  }),
  update: {
    EditedLabel: ($, { value }) => $.evolve({ label: value, error: null }),
    EditedSecret: ($, { value }) => $.evolve({ secret: value, error: null }),
    EditedSecondarySecret: ($, { value }) => $.evolve({ secondarySecret: value, error: null }),
    EditedBaseUrl: ($, { value }) => $.evolve({ baseUrl: value, error: null }),
    EditedOrganizationId: ($, { value }) => $.evolve({ organizationId: value, error: null }),
    EditedAwsRegion: ($, { value }) => $.evolve({ awsRegion: value, error: null }),
    EditedGcpProject: ($, { value }) => $.evolve({ gcpProject: value, error: null }),
    EditedGcpLocation: ($, { value }) => $.evolve({ gcpLocation: value, error: null }),

    ClickedCancel: ($) =>
      $.evolve({
        secret: Redacted.make(""),
        secondarySecret: Redacted.make(""),
        error: null
      }).emit(ProviderCredentialFormEvents.Cancelled()),

    SubmittedForm: ($) => {
      if ($.model.submitting) return $.model
      const secretVal = Redacted.value($.model.secret).trim()
      const isBedrock = $.props.backend === "bedrock"
      const isVertex = $.props.authKind === "vertex_adc" || $.props.backend === "vertex"

      if (isBedrock && $.model.awsRegion.trim().length === 0) {
        return $.evolve({ error: "AWS region is required (e.g. us-east-1)." })
      }
      if (isVertex && $.model.gcpProject.trim().length === 0) {
        return $.evolve({ error: "GCP project ID is required for Vertex AI." })
      }
      if (secretVal.length === 0) {
        return $.evolve({
          error: isVertex
            ? "Paste a GCP service account JSON or Vertex access token."
            : isBedrock
              ? "Enter a Bedrock API key or AWS Access Key ID."
              : $.props.authKind === "setup_token"
                ? "Paste your Claude setup-token."
                : "Enter your provider API key."
        })
      }

      const secondaryVal = Redacted.value($.model.secondarySecret).trim()
      const labelTrimmed = $.model.label.trim()
      const baseUrlTrimmed = $.model.baseUrl.trim()
      const orgTrimmed = $.model.organizationId.trim()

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
            ...(baseUrlTrimmed.length > 0 ? { baseUrl: baseUrlTrimmed } : {}),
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
      ? "Service account JSON or access token"
      : isBedrock
        ? "Bedrock API key or AWS Access Key ID"
        : isSetupToken
          ? "Claude setup-token"
          : props.provider === "anthropic"
            ? "Anthropic API key"
            : props.provider === "openai"
              ? "OpenAI API key"
              : "Gemini API key"

    const secretPlaceholder = isVertex
      ? '{"type":"service_account","client_email":"...","private_key":"..."}'
      : isBedrock
        ? "ABSK… or AKIA…"
        : isSetupToken
          ? "sk-ant-oat01-…"
          : props.provider === "anthropic"
            ? "sk-ant-api03-…"
            : props.provider === "openai"
              ? "sk-proj-…"
              : "AIza…"

    return h.div
      .attrs({ "data-testid": "provider-credential-form" })
      .class("flex flex-col gap-3 rounded-lg border border-subtle bg-surface p-3.5")
      .children(
        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "provider-credential-error" }
            })
          : null,

        h.div.class("flex flex-col gap-1").children(
          h.label
            .class("text-xs font-medium text-secondary")
            .children("Account label"),
          Input(h, {
            value: model.label,
            size: "sm",
            placeholder: props.defaultLabel,
            disabled: model.submitting,
            testId: "provider-credential-label-input",
            ariaLabel: "Account label",
            onInput: (value) => ProviderCredentialFormMessage.EditedLabel({ value })
          })
        ),

        isBedrock
          ? h.div.class("flex flex-col gap-1").children(
              h.label.class("text-xs font-medium text-secondary").children("AWS region"),
              Input(h, {
                value: model.awsRegion,
                size: "sm",
                placeholder: "us-east-1",
                disabled: model.submitting,
                testId: "provider-credential-region-input",
                ariaLabel: "AWS region",
                onInput: (value) => ProviderCredentialFormMessage.EditedAwsRegion({ value })
              })
            )
          : null,

        isVertex
          ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
              h.div.class("flex flex-col gap-1").children(
                h.label.class("text-xs font-medium text-secondary").children("GCP project ID"),
                Input(h, {
                  value: model.gcpProject,
                  size: "sm",
                  placeholder: "my-gcp-project",
                  disabled: model.submitting,
                  testId: "provider-credential-project-input",
                  ariaLabel: "GCP project ID",
                  onInput: (value) => ProviderCredentialFormMessage.EditedGcpProject({ value })
                })
              ),
              h.div.class("flex flex-col gap-1").children(
                h.label.class("text-xs font-medium text-secondary").children("GCP location"),
                Input(h, {
                  value: model.gcpLocation,
                  size: "sm",
                  placeholder: "us-central1",
                  disabled: model.submitting,
                  testId: "provider-credential-location-input",
                  ariaLabel: "GCP location",
                  onInput: (value) => ProviderCredentialFormMessage.EditedGcpLocation({ value })
                })
              )
            )
          : null,

        h.div.class("flex flex-col gap-1").children(
          h.label.class("text-xs font-medium text-secondary").children(secretLabel),
          isVertex
            ? Textarea(h, {
                value: Redacted.value(model.secret),
                rows: 3,
                size: "sm",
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
                size: "sm",
                placeholder: secretPlaceholder,
                disabled: model.submitting,
                testId: "provider-credential-secret-input",
                ariaLabel: secretLabel,
                attrs: { autocomplete: "off", spellcheck: "false" },
                onInput: (value) =>
                  ProviderCredentialFormMessage.EditedSecret({ value: Redacted.make(value) }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? ProviderCredentialFormMessage.SubmittedForm()
                    : undefined
              })
        ),

        isBedrock
          ? h.div.class("flex flex-col gap-1").children(
              h.label
                .class("text-xs font-medium text-secondary")
                .children("AWS Secret Access Key (optional if using Bedrock API key)"),
              Input(h, {
                type: "password",
                value: Redacted.value(model.secondarySecret),
                size: "sm",
                placeholder: "Leave blank for Bedrock bearer key",
                disabled: model.submitting,
                testId: "provider-credential-secondary-secret-input",
                ariaLabel: "AWS Secret Access Key",
                attrs: { autocomplete: "off", spellcheck: "false" },
                onInput: (value) =>
                  ProviderCredentialFormMessage.EditedSecondarySecret({
                    value: Redacted.make(value)
                  })
              })
            )
          : null,

        props.provider === "openai" && props.authKind === "api_key"
          ? h.div.class("flex flex-col gap-1").children(
              h.label
                .class("text-xs font-medium text-secondary")
                .children("Organization ID (optional)"),
              Input(h, {
                value: model.organizationId,
                size: "sm",
                placeholder: "org-…",
                disabled: model.submitting,
                testId: "provider-credential-org-input",
                ariaLabel: "Organization ID",
                onInput: (value) =>
                  ProviderCredentialFormMessage.EditedOrganizationId({ value })
              })
            )
          : null,

        h.p.class("text-[11px] text-tertiary").children(
          "Encrypted at rest with AES-256-GCM in the server vault and never returned to clients."
        ),

        h.div.class("flex flex-wrap items-center justify-end gap-2 pt-1").children(
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            disabled: model.submitting,
            attrs: { "data-testid": "provider-credential-cancel-btn" },
            onClick: ProviderCredentialFormMessage.ClickedCancel(),
            children: "Cancel"
          }),
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            loading: model.submitting,
            disabled: model.submitting,
            attrs: { "data-testid": "provider-credential-save-btn" },
            onClick: ProviderCredentialFormMessage.SubmittedForm(),
            children: [
              Icon(h, { name: "lock", size: 12 }),
              h.span(model.submitting ? "Saving…" : "Save account")
            ]
          })
        )
      )
  }
})
