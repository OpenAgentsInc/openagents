import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  EMPTY_SOVEREIGN_IDENTITY_STATUS,
  formatShortNpub
} from "@openagentsinc/shared/sovereign-identity.ts"
import { Button, Switch } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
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
 * Identity and data rights, as flat rows in General on the settings page.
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
            notice: "Saved"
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
            notice: `Exported ${result.atifDigest.slice(0, 12)}`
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

    const linked = data.linkedNpub !== null && data.linkedNpub !== ""

    return SettingsSection(h, {
      key: "sovereign-identity",
      title: "Identity",
      testId: "sovereign-identity-section",
      rows: [
        SettingsRow(h, {
          key: "sovereign-nostr",
          testId: "sovereign-nostr-identity-row",
          ring: linked ? { state: "semantic", tone: "ok", label: "Linked" } : { label: "Not linked" },
          label: "Nostr",
          hint: {
            id: "sovereign-nostr-hint",
            sentence: "A key you own that carries your agents between apps."
          },
          control: h.span
            .attrs({ "data-testid": "sovereign-npub-status" })
            .class("oa-inline-pair-muted")
            .children(npubDisplay)
        }),
        SettingsRow(h, {
          key: "sovereign-owner-encrypted",
          testId: "sovereign-owner-encrypted-row",
          label: "Encrypt exports",
          hint: {
            id: "sovereign-owner-encrypted-hint",
            sentence: "Encrypt your sessions with your key before export."
          },
          control: Switch(h, {
            checked: ownerEncrypted,
            disabled: model.savingRights,
            ariaLabel: "Encrypt exports",
            testId: "sovereign-owner-encrypted-switch",
            onCheckedChange: (enabled) =>
              SovereignIdentitySectionMessage.ToggledOwnerEncrypted({ enabled })
          })
        }),
        SettingsRow(h, {
          key: "sovereign-redacted-eval",
          testId: "sovereign-redacted-eval-row",
          label: "Share redacted evals",
          hint: {
            id: "sovereign-redacted-eval-hint",
            sentence: "Allow export of eval runs with names and secrets removed."
          },
          control: Switch(h, {
            checked: allowRedactedEval,
            disabled: model.savingRights,
            ariaLabel: "Share redacted evals",
            testId: "sovereign-redacted-eval-switch",
            onCheckedChange: (enabled) =>
              SovereignIdentitySectionMessage.ToggledRedactedEvalSharing({ enabled })
          })
        }),
        SettingsRow(h, {
          key: "sovereign-export",
          testId: "sovereign-export-row",
          ...(model.exportingBundle ? { ring: { state: "working", label: "Exporting" } as const } : {}),
          label: "Your data",
          hint: {
            id: "sovereign-export-hint",
            sentence: "Download your sessions and agent definition, secrets removed."
          },
          control: Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            disabled: model.exportingBundle,
            attrs: { "data-testid": "sovereign-export-bundle-btn" },
            onClick: SovereignIdentitySectionMessage.ClickedExportBundle(),
            children: "Export"
          })
        })
      ],
      after: [
        model.error !== null
          ? SettingsNote(h, {
              text: model.error,
              tone: "alert",
              testId: "sovereign-identity-error"
            })
          : null,
        model.notice !== null
          ? SettingsNote(h, { text: model.notice, testId: "sovereign-identity-notice" })
          : null
      ]
    })
  }
})
