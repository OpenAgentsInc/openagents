import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  EMPTY_SOVEREIGN_IDENTITY_STATUS,
  formatShortNpub
} from "@openagentsinc/shared/sovereign-identity.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  LoadingIndicator,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  ExportSovereignBundleAck,
  ExportSovereignBundleCommand,
  SovereignIdentityQuery,
  UpdateDataRightsAck,
  UpdateDataRightsCommand
} from "../queries/SovereignIdentityQueries.ts"

export const SovereignIdentitySectionProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean)
})
export type SovereignIdentitySectionProps = typeof SovereignIdentitySectionProps.Type

const SovereignIdentitySectionModel = Schema.Struct({
  refresh: Schema.Number,
  autoFetched: Schema.Boolean,
  savingRights: Schema.Boolean,
  exportingBundle: Schema.Boolean,
  optimisticOwnerEncrypted: Schema.NullOr(Schema.Boolean),
  optimisticRedactedEval: Schema.NullOr(Schema.Boolean),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const SovereignIdentitySectionMessage = UiSchema.TaggedEnum({
  AutoTriggeredRefresh: {},
  ToggledOwnerEncrypted: { enabled: Schema.Boolean },
  ToggledRedactedEvalSharing: { enabled: Schema.Boolean },
  SettledUpdateDataRights: { result: UpdateDataRightsAck },
  ClickedExportBundle: {},
  SettledExportBundle: { result: ExportSovereignBundleAck }
})
type SovereignIdentitySectionMessage = typeof SovereignIdentitySectionMessage.Type

const autoFetchSovereignSubscription = Subscription.make(
  "openagents/SovereignIdentityAutoFetch",
  Stream.callback<SovereignIdentitySectionMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, SovereignIdentitySectionMessage.AutoTriggeredRefresh())
    })
  )
)

/**
 * Whisper-quiet monochrome Sovereign Identity & Data Rights section rendered directly
 * inside existing `/settings/general` (`SettingsPage.ts`) (#55 / ADE-7).
 *
 * Strictly zero new settings tabs, zero raw HTML controls, zero extra badges.
 */
export const SovereignIdentitySection = Html.component({
  name: "SovereignIdentitySection",
  props: SovereignIdentitySectionProps,
  model: SovereignIdentitySectionModel,
  message: SovereignIdentitySectionMessage,
  queries: {
    identity: {
      query: SovereignIdentityQuery,
      args: ({ model, props }) => ({
        refresh: model.refresh + (props.signedIn ? 1 : 0)
      })
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    savingRights: false,
    exportingBundle: false,
    optimisticOwnerEncrypted: null,
    optimisticRedactedEval: null,
    notice: null,
    error: null
  })
}).make({
  init: () => ({
    refresh: 0,
    autoFetched: false,
    savingRights: false,
    exportingBundle: false,
    optimisticOwnerEncrypted: null,
    optimisticRedactedEval: null,
    notice: null,
    error: null
  }),
  subscriptions: ({ model, queries }) => {
    const res = queries.identity
    const isPlaceholder = AsyncResult.isSuccess(res) && res.value.checkedAtMs <= 0
    return !model.autoFetched && isPlaceholder ? [autoFetchSovereignSubscription] : []
  },
  update: {
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({
            autoFetched: true,
            refresh: $.model.refresh + 1
          }),

    ToggledOwnerEncrypted: ($, { enabled }) => {
      if ($.model.savingRights) return $.model
      return $.evolve({
        savingRights: true,
        optimisticOwnerEncrypted: enabled,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpdateDataRightsCommand.make({ ownerEncryptedDefault: enabled }),
          (result) => SovereignIdentitySectionMessage.SettledUpdateDataRights({ result })
        )
      )
    },

    ToggledRedactedEvalSharing: ($, { enabled }) => {
      if ($.model.savingRights) return $.model
      return $.evolve({
        savingRights: true,
        optimisticRedactedEval: enabled,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpdateDataRightsCommand.make({ allowRedactedEvalSharing: enabled }),
          (result) => SovereignIdentitySectionMessage.SettledUpdateDataRights({ result })
        )
      )
    },

    SettledUpdateDataRights: ($, { result }) =>
      result._tag === "Updated"
        ? $.evolve({
            savingRights: false,
            optimisticOwnerEncrypted: result.ownerEncryptedDefault,
            optimisticRedactedEval: result.allowRedactedEvalSharing,
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Data-rights preferences updated."
          })
        : $.evolve({
            savingRights: false,
            optimisticOwnerEncrypted: null,
            optimisticRedactedEval: null,
            error: result.message,
            notice: null
          }),

    ClickedExportBundle: ($) => {
      if ($.model.exportingBundle) return $.model
      return $.evolve({
        exportingBundle: true,
        error: null,
        notice: null
      }).run(
        Command.map(
          ExportSovereignBundleCommand.make({}),
          (result) => SovereignIdentitySectionMessage.SettledExportBundle({ result })
        )
      )
    },

    SettledExportBundle: ($, { result }) =>
      result._tag === "Exported"
        ? $.evolve({
            exportingBundle: false,
            refresh: $.model.refresh + 1,
            error: null,
            notice: `Exported encrypted NIP-ATIF & NIP-AGENT bundle (${result.atifDigest.slice(0, 12)}).`
          })
        : $.evolve({
            exportingBundle: false,
            error: result.message,
            notice: null
          })
  },
  view: (h, model) => {
    const res = h.queries.identity
    const data = AsyncResult.isSuccess(res) ? res.value : EMPTY_SOVEREIGN_IDENTITY_STATUS
    const ownerEncrypted =
      model.optimisticOwnerEncrypted !== null
        ? model.optimisticOwnerEncrypted
        : data.dataRights.ownerEncryptedDefault
    const allowRedactedEval =
      model.optimisticRedactedEval !== null
        ? model.optimisticRedactedEval
        : data.dataRights.allowRedactedEvalSharing
    const npubDisplay = formatShortNpub(data.linkedNpub)

    return h.section
      .attrs({ "data-testid": "sovereign-identity-section" })
      .class("flex flex-col gap-2 pt-2")
      .children(
        h.span
          .class("oa-text-12 font-medium text-secondary")
          .children("Sovereign Identity & Data Rights"),

        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "sovereign-identity-error" }
            })
          : null,

        model.notice !== null
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "sovereign-identity-notice" }
            })
          : null,

        Item(h, { variant: "outline" })
          .attrs({ "data-testid": "sovereign-nostr-identity-row" })
          .children(
            ItemContent(h, [
              ItemTitle(h, "Nostr identity (NIP-98)"),
              ItemDescription(
                h,
                "Optional cryptographic identity for portable agent definitions and sovereign authentication."
              )
            ]),
            ItemActions(h, [
              h.span
                .attrs({ "data-testid": "sovereign-npub-status" })
                .class("font-mono text-xs text-secondary")
                .children(npubDisplay)
            ])
          ),

        Item(h, { variant: "outline" })
          .attrs({ "data-testid": "sovereign-owner-encrypted-row" })
          .children(
            ItemContent(h, [
              ItemTitle(h, "Owner-encrypted private traces"),
              ItemDescription(
                h,
                "Encrypt NIP-ATIF trajectories with AES-256-GCM by default before portable export."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: ownerEncrypted,
                disabled: model.savingRights,
                ariaLabel: "Owner-encrypted private traces",
                testId: "sovereign-owner-encrypted-switch",
                onCheckedChange: (enabled) =>
                  SovereignIdentitySectionMessage.ToggledOwnerEncrypted({ enabled })
              })
            ])
          ),

        Item(h, { variant: "outline" })
          .attrs({ "data-testid": "sovereign-redacted-eval-row" })
          .children(
            ItemContent(h, [
              ItemTitle(h, "Allow redacted eval sharing"),
              ItemDescription(
                h,
                "Explicit opt-in required before exporting deterministically PII- and secret-redacted evaluation traces."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: allowRedactedEval,
                disabled: model.savingRights,
                ariaLabel: "Allow redacted eval sharing",
                testId: "sovereign-redacted-eval-switch",
                onCheckedChange: (enabled) =>
                  SovereignIdentitySectionMessage.ToggledRedactedEvalSharing({ enabled })
              })
            ])
          ),

        Item(h, { variant: "outline" })
          .attrs({ "data-testid": "sovereign-export-row" })
          .children(
            ItemContent(h, [
              ItemTitle(h, "Portable encrypted export"),
              ItemDescription(
                h,
                "Download your owner-encrypted NIP-ATIF archive and secret-scrubbed NIP-AGENT (kind 30187) definition."
              )
            ]),
            ItemActions(h, [
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                disabled: model.exportingBundle,
                attrs: { "data-testid": "sovereign-export-bundle-btn" },
                onClick: SovereignIdentitySectionMessage.ClickedExportBundle(),
                children: model.exportingBundle
                  ? [LoadingIndicator(h, { size: 11 }), h.span("Exporting…")]
                  : [Icon(h, { name: "download", size: 12 }), h.span("Export Encrypted Bundle")]
              })
            ])
          )
      )
  }
})
