import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import {
  Button,
  RingGlyph,
  SegmentedControl,
  Switch,
  Textarea
} from "../primitives/index.ts"
import {
  SAMPLE_RECOVERY_WORDS_12,
  truncateWalletMiddle,
  validateImportPhrasePreview
} from "./contracts.ts"

export const WalletOnboardingMode = Schema.Literals(["create", "import"])
export type WalletOnboardingMode = typeof WalletOnboardingMode.Type

export const WalletOnboardingCardProps = Schema.Struct({
  initialMode: Schema.optional(WalletOnboardingMode),
  initialRevealed: Schema.optional(Schema.Boolean),
  initialImportDraft: Schema.optional(Schema.String),
  generatedWords: Schema.optional(Schema.Array(Schema.String)),
  hasExistingWallet: Schema.optional(Schema.Boolean),
  busy: Schema.optional(Schema.Boolean),
  errorMessage: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type WalletOnboardingCardProps = typeof WalletOnboardingCardProps.Type

export const WalletOnboardingCardModel = Schema.Struct({
  mode: WalletOnboardingMode,
  revealed: Schema.Boolean,
  backupConfirmed: Schema.Boolean,
  importDraft: Schema.String,
  forceOverwrite: Schema.Boolean
})
export type WalletOnboardingCardModel = typeof WalletOnboardingCardModel.Type

export const WalletOnboardingCardMessage = UiSchema.TaggedEnum({
  PickedMode: { mode: WalletOnboardingMode },
  ToggledReveal: {},
  ChangedBackupConfirmed: { checked: Schema.Boolean },
  UpdatedImportDraft: { value: Schema.String },
  ChangedForceOverwrite: { checked: Schema.Boolean },
  ClickedCreate: {},
  ClickedImport: {}
})
export type WalletOnboardingCardMessage = typeof WalletOnboardingCardMessage.Type

export const WalletOnboardingCardEvents = UiSchema.TaggedEnum({
  RequestedCreate: {
    words: Schema.Array(Schema.String),
    force: Schema.Boolean
  },
  RequestedImport: {
    phrase: Schema.String,
    force: Schema.Boolean
  }
})
export type WalletOnboardingCardEvents = typeof WalletOnboardingCardEvents.Type

const resolveWords = (
  generatedWords: ReadonlyArray<string> | undefined
): ReadonlyArray<string> =>
  generatedWords !== undefined && generatedWords.length > 0
    ? generatedWords
    : SAMPLE_RECOVERY_WORDS_12

export const WalletOnboardingCard = Html.component({
  name: "WalletOnboardingCard",
  props: WalletOnboardingCardProps,
  model: WalletOnboardingCardModel,
  message: WalletOnboardingCardMessage,
  events: WalletOnboardingCardEvents,
  restore: false
}).make({
  init: ($) => ({
    mode: $.props.initialMode ?? ("create" as const),
    revealed: $.props.initialRevealed === true,
    backupConfirmed: false,
    importDraft: $.props.initialImportDraft ?? "",
    forceOverwrite: false
  }),
  update: {
    PickedMode: ($, { mode }) => $.evolve({ mode }),
    ToggledReveal: ($) => $.evolve({ revealed: !$.model.revealed }),
    ChangedBackupConfirmed: ($, { checked }) => $.evolve({ backupConfirmed: checked }),
    UpdatedImportDraft: ($, { value }) => $.evolve({ importDraft: value }),
    ChangedForceOverwrite: ($, { checked }) => $.evolve({ forceOverwrite: checked }),
    ClickedCreate: ($) => {
      const hasExisting = $.props.hasExistingWallet === true
      const canCreate =
        $.props.busy !== true &&
        $.model.backupConfirmed &&
        (!hasExisting || $.model.forceOverwrite)
      if (!canCreate) return $.model
      return $.emit(
        WalletOnboardingCardEvents.RequestedCreate({
          words: [...resolveWords($.props.generatedWords)],
          force: hasExisting && $.model.forceOverwrite
        })
      )
    },
    ClickedImport: ($) => {
      const hasExisting = $.props.hasExistingWallet === true
      const preview = validateImportPhrasePreview($.model.importDraft)
      const canImport =
        $.props.busy !== true &&
        preview.validCount &&
        preview.invalidWords.length === 0 &&
        (!hasExisting || $.model.forceOverwrite)
      if (!canImport) return $.model
      return $.emit(
        WalletOnboardingCardEvents.RequestedImport({
          phrase: preview.words.join(" "),
          force: hasExisting && $.model.forceOverwrite
        })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const resolvedTestId = props.testId ?? "wallet-onboarding-card"
    const hasExisting = props.hasExistingWallet === true
    const isBusy = props.busy === true
    const words = resolveWords(props.generatedWords)
    const preview = validateImportPhrasePreview(model.importDraft)
    const targetWordCount = preview.count > 12 ? 24 : 12
    const wordCountLabel = preview.validCount
      ? `${preview.count} words`
      : `${preview.count} / ${targetWordCount}`
    const canCreate = model.backupConfirmed && (!hasExisting || model.forceOverwrite)
    const canImport =
      preview.validCount &&
      preview.invalidWords.length === 0 &&
      (!hasExisting || model.forceOverwrite)

    return h.section
      .class("oa-wallet-card")
      .attrs({ "data-testid": resolvedTestId })
      .children(
        h.header.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            RingGlyph(h, {
              state: isBusy ? "working" : "idle",
              size: 12,
              label: isBusy ? "Working" : "Wallet setup"
            }),
            h.h2.class("oa-wallet-heading").children("Wallet setup")
          ),
          SegmentedControl(h, {
            ariaLabel: "Setup mode",
            value: model.mode,
            size: "sm",
            disabled: isBusy,
            testId: `${resolvedTestId}-mode`,
            options: [
              { value: "create", label: "Create wallet" },
              { value: "import", label: "Import phrase" }
            ],
            onChange: (value) =>
              WalletOnboardingCardMessage.PickedMode({
                mode: value === "import" ? "import" : "create"
              })
          })
        ),
        props.errorMessage !== undefined && props.errorMessage.length > 0
          ? h.div
              .class("oa-wallet-alert")
              .attrs({ role: "alert", "data-testid": `${resolvedTestId}-error` })
              .children(
                RingGlyph(h, { state: "semantic", tone: "alert", size: 10, label: "Error" }),
                h.span(props.errorMessage)
              )
          : null,
        model.mode === "create"
          ? h.div.class("oa-wallet-fields").children(
              h.div
                .class("oa-wallet-phrase-grid")
                .attrs({
                  "data-words": "skip",
                  "data-testid": `${resolvedTestId}-phrase-grid`,
                  "data-revealed": model.revealed ? "true" : "false"
                })
                .children(
                  ...words.map((word, index) =>
                    h.div
                      .key(`word-${index}`)
                      .class("oa-wallet-phrase-cell")
                      .children(
                        h.span.class("oa-wallet-phrase-index").children(String(index + 1)),
                        h.span
                          .class("oa-wallet-mono")
                          .children(model.revealed ? word : "••••••")
                      )
                  )
                ),
              h.div.class("oa-wallet-actions").children(
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "sm",
                  disabled: isBusy,
                  onClick: WalletOnboardingCardMessage.ToggledReveal(),
                  attrs: { "data-testid": `${resolvedTestId}-reveal` },
                  children: [
                    Icon(h, { name: model.revealed ? "eye-off" : "eye", size: 14 }),
                    h.span(model.revealed ? "Hide phrase" : "Reveal phrase")
                  ]
                })
              ),
              Switch(h, {
                checked: model.backupConfirmed,
                disabled: isBusy,
                label: "Phrase backed up",
                testId: `${resolvedTestId}-backup-switch`,
                onCheckedChange: (checked) =>
                  WalletOnboardingCardMessage.ChangedBackupConfirmed({ checked })
              }),
              hasExisting
                ? Switch(h, {
                    checked: model.forceOverwrite,
                    disabled: isBusy,
                    label: "Replace existing wallet",
                    testId: `${resolvedTestId}-overwrite-switch`,
                    onCheckedChange: (checked) =>
                      WalletOnboardingCardMessage.ChangedForceOverwrite({ checked })
                  })
                : null,
              h.div.class("oa-wallet-actions").children(
                Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "md",
                  loading: isBusy,
                  disabled: !canCreate,
                  onClick: WalletOnboardingCardMessage.ClickedCreate(),
                  attrs: { "data-testid": `${resolvedTestId}-create-submit` },
                  children: "Create wallet"
                })
              )
            )
          : h.div.class("oa-wallet-fields").children(
              h.div.class("oa-wallet-field").children(
                h.div.class("oa-wallet-head").children(
                  h.label
                    .class("oa-wallet-field-label")
                    .attrs({ for: `${resolvedTestId}-import-input` })
                    .children("Recovery phrase"),
                  h.span
                    .class("oa-wallet-field-label")
                    .attrs({ "data-testid": `${resolvedTestId}-word-count` })
                    .children(wordCountLabel)
                ),
                Textarea(h, {
                  id: `${resolvedTestId}-import-input`,
                  value: model.importDraft,
                  placeholder: "Enter 12 or 24 words",
                  rows: 3,
                  invalid: preview.invalidWords.length > 0,
                  disabled: isBusy,
                  attrs: {
                    "data-testid": `${resolvedTestId}-import-textarea`,
                    autocomplete: "off",
                    spellcheck: "false"
                  },
                  onInput: (value) =>
                    WalletOnboardingCardMessage.UpdatedImportDraft({ value })
                })
              ),
              preview.invalidWords.length > 0
                ? h.div
                    .class("oa-wallet-alert")
                    .attrs({
                      role: "alert",
                      "data-testid": `${resolvedTestId}-invalid-words`
                    })
                    .children(
                      RingGlyph(h, {
                        state: "semantic",
                        tone: "alert",
                        size: 10,
                        label: "Invalid words"
                      }),
                      h.span(
                        preview.invalidWords.length === 1
                          ? "1 invalid word"
                          : `${preview.invalidWords.length} invalid words`
                      ),
                      h.span
                        .class("oa-wallet-mono")
                        .attrs({ "data-words": "skip" })
                        .children(preview.invalidWords.slice(0, 3).join(", "))
                    )
                : null,
              preview.derivedNpubPreview !== null
                ? h.div
                    .class("oa-wallet-meta-row")
                    .attrs({ "data-testid": `${resolvedTestId}-derived-npub` })
                    .children(
                      h.span.class("oa-wallet-chip").children(
                        h.span("Npub"),
                        h.span
                          .class("oa-wallet-mono")
                          .attrs({ "data-words": "skip" })
                          .children(truncateWalletMiddle(preview.derivedNpubPreview, 10, 6))
                      )
                    )
                : null,
              hasExisting
                ? Switch(h, {
                    checked: model.forceOverwrite,
                    disabled: isBusy,
                    label: "Replace existing wallet",
                    testId: `${resolvedTestId}-overwrite-switch`,
                    onCheckedChange: (checked) =>
                      WalletOnboardingCardMessage.ChangedForceOverwrite({ checked })
                  })
                : null,
              h.div.class("oa-wallet-actions").children(
                Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "md",
                  loading: isBusy,
                  disabled: !canImport,
                  onClick: WalletOnboardingCardMessage.ClickedImport(),
                  attrs: { "data-testid": `${resolvedTestId}-import-submit` },
                  children: "Import wallet"
                })
              )
            )
      )
  }
})
