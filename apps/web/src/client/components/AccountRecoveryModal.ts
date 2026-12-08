import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { RingGlyph } from "@openagentsinc/ui"
import { Alert, Button, Dialog, Input } from "@openagentsinc/ui/primitives"
import {
  generateAndUploadRecoveryKit,
  loadE2eeSecuritySnapshot,
  unlockThisDeviceWithRecoveryKit
} from "../services/E2eeSecurityClient.ts"
import { copyTextToClipboard } from "../services/WebIdeBridge.ts"

export const AccountRecoveryModalProps = Schema.Struct({
  open: Schema.Boolean,
  accountId: Schema.NullOr(Schema.String),
  signedIn: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean)
})
export type AccountRecoveryModalProps = typeof AccountRecoveryModalProps.Type

export const AccountRecoveryModalEvents = UiSchema.TaggedEnum({
  RequestedClose: {}
})
export type AccountRecoveryModalEvents = typeof AccountRecoveryModalEvents.Type

const AccountRecoveryModalModel = Schema.Struct({
  loadedForAccount: Schema.NullOr(Schema.String),
  e2eeEnabled: Schema.Boolean,
  isUnlocked: Schema.Boolean,
  deviceCount: Schema.Number,
  generatedKey: Schema.NullOr(Schema.String),
  revealed: Schema.Boolean,
  copied: Schema.Boolean,
  unlockDraft: Schema.String,
  busy: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const AccountRecoveryModalMessage = UiSchema.TaggedEnum({
  Closed: {},
  ClickedRefreshStatus: {},
  SettledStatus: {
    accountId: Schema.String,
    ok: Schema.Boolean,
    e2eeEnabled: Schema.Boolean,
    isUnlocked: Schema.Boolean,
    deviceCount: Schema.Number,
    error: Schema.NullOr(Schema.String)
  },
  ClickedGenerateKey: {},
  SettledGenerateKey: {
    ok: Schema.Boolean,
    key: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  ToggledReveal: {},
  ClickedCopyKey: {},
  SettledCopyKey: { copied: Schema.Boolean },
  UpdatedUnlockDraft: { value: Schema.String },
  SubmittedUnlock: {},
  SettledUnlock: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) }
})

const LoadRecoveryStatusCmd = Command.make(
  "openagents/LoadAccountRecoveryStatus",
  { args: { accountId: Schema.String, signedIn: Schema.Boolean, isDesktop: Schema.Boolean }, mode: "switch" },
  ({ accountId, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      try {
        const snap = await loadE2eeSecuritySnapshot({ accountId, signedIn, isDesktop })
        return AccountRecoveryModalMessage.SettledStatus({
          accountId,
          ok: true,
          e2eeEnabled: snap.e2eeEnabled,
          isUnlocked: snap.isUnlocked,
          deviceCount: snap.devices.filter((d) => d.status === "active").length,
          error: null
        })
      } catch (err) {
        return AccountRecoveryModalMessage.SettledStatus({
          accountId,
          ok: false,
          e2eeEnabled: false,
          isUnlocked: false,
          deviceCount: 0,
          error: err instanceof Error ? err.message : "Unable to load encryption status."
        })
      }
    })
)

const GenerateRecoveryKeyCmd = Command.make(
  "openagents/GenerateAccountRecoveryKey",
  { args: { accountId: Schema.String, signedIn: Schema.Boolean, isDesktop: Schema.Boolean }, mode: "switch" },
  ({ accountId, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      try {
        const res = await generateAndUploadRecoveryKit({ accountId, signedIn, isDesktop })
        return res.ok
          ? AccountRecoveryModalMessage.SettledGenerateKey({
              ok: true,
              key: res.recoveryKeyFormatted,
              error: null
            })
          : AccountRecoveryModalMessage.SettledGenerateKey({
              ok: false,
              key: null,
              error: res.message
            })
      } catch (err) {
        return AccountRecoveryModalMessage.SettledGenerateKey({
          ok: false,
          key: null,
          error: err instanceof Error ? err.message : "Unable to generate recovery key."
        })
      }
    })
)

const UnlockWithRecoveryKeyCmd = Command.make(
  "openagents/UnlockAccountRecoveryKey",
  {
    args: {
      accountId: Schema.String,
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean,
      key: Schema.String
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop, key }) =>
    Effect.promise(async () => {
      try {
        const res = await unlockThisDeviceWithRecoveryKit({
          accountId,
          signedIn,
          isDesktop,
          recoveryKeyInput: key
        })
        return res.ok
          ? AccountRecoveryModalMessage.SettledUnlock({ ok: true, error: null })
          : AccountRecoveryModalMessage.SettledUnlock({ ok: false, error: res.message })
      } catch (err) {
        return AccountRecoveryModalMessage.SettledUnlock({
          ok: false,
          error: err instanceof Error ? err.message : "Recovery key was not accepted."
        })
      }
    })
)

const CopyRecoveryKeyCmd = Command.make(
  "openagents/CopyAccountRecoveryKey",
  { args: { text: Schema.String }, mode: "switch" },
  ({ text }) =>
    Effect.promise(async () => {
      const copied = await copyTextToClipboard(text)
      return AccountRecoveryModalMessage.SettledCopyKey({ copied })
    })
)

const maskRecoveryKey = (key: string): string => {
  const trimmed = key.trim()
  if (trimmed.length <= 8) return "••••••••-••••••••-••••••••"
  return `••••-••••-••••-••••-${trimmed.slice(-4)}`
}

export const AccountRecoveryModal = Html.component({
  name: "AccountRecoveryModal",
  props: AccountRecoveryModalProps,
  model: AccountRecoveryModalModel,
  message: AccountRecoveryModalMessage,
  events: AccountRecoveryModalEvents,
  restore: false
}).make({
  init: () => ({
    loadedForAccount: null,
    e2eeEnabled: false,
    isUnlocked: false,
    deviceCount: 0,
    generatedKey: null,
    revealed: false,
    copied: false,
    unlockDraft: "",
    busy: false,
    notice: null,
    error: null
  }),
  update: {
    Closed: ($) =>
      $.evolve({
        generatedKey: null,
        revealed: false,
        copied: false,
        unlockDraft: "",
        notice: null,
        error: null
      }).emit(AccountRecoveryModalEvents.RequestedClose()),
    ClickedRefreshStatus: ($) => {
      const accountId = $.props.accountId?.trim() ?? ""
      if (!accountId) return $.evolve({ error: "Sign in to manage your recovery key." })
      return $.evolve({ busy: true, error: null, notice: null }).run(
        LoadRecoveryStatusCmd.make({
          accountId,
          signedIn: $.props.signedIn ?? true,
          isDesktop: $.props.isDesktop ?? false
        })
      )
    },
    SettledStatus: ($, msg) =>
      $.evolve({
        loadedForAccount: msg.accountId,
        busy: false,
        e2eeEnabled: msg.e2eeEnabled,
        isUnlocked: msg.isUnlocked,
        deviceCount: msg.deviceCount,
        error: msg.ok ? null : msg.error
      }),
    ClickedGenerateKey: ($) => {
      const accountId = $.props.accountId?.trim() ?? ""
      if (!accountId) return $.evolve({ error: "Sign in to generate a recovery key." })
      return $.evolve({ busy: true, error: null, notice: null, copied: false }).run(
        GenerateRecoveryKeyCmd.make({
          accountId,
          signedIn: $.props.signedIn ?? true,
          isDesktop: $.props.isDesktop ?? false
        })
      )
    },
    SettledGenerateKey: ($, { ok, key, error }) =>
      $.evolve({
        busy: false,
        generatedKey: ok ? key : $.model.generatedKey,
        revealed: false,
        notice: ok
          ? "Recovery key created. Store it offline — it is never written to chat."
          : null,
        error: ok ? null : error
      }),
    ToggledReveal: ($) => $.evolve({ revealed: !$.model.revealed }),
    ClickedCopyKey: ($) =>
      $.model.generatedKey
        ? $.run(CopyRecoveryKeyCmd.make({ text: $.model.generatedKey }))
        : $.model,
    SettledCopyKey: ($, { copied }) =>
      $.evolve({
        copied,
        notice: copied ? "Recovery key copied to clipboard." : "Clipboard unavailable."
      }),
    UpdatedUnlockDraft: ($, { value }) => $.evolve({ unlockDraft: value, error: null }),
    SubmittedUnlock: ($) => {
      const accountId = $.props.accountId?.trim() ?? ""
      const key = $.model.unlockDraft.trim()
      if (!accountId || !key) return $.model
      return $.evolve({ busy: true, error: null, notice: null }).run(
        UnlockWithRecoveryKeyCmd.make({
          accountId,
          signedIn: $.props.signedIn ?? true,
          isDesktop: $.props.isDesktop ?? false,
          key
        })
      )
    },
    SettledUnlock: ($, { ok, error }) =>
      $.evolve({
        busy: false,
        isUnlocked: ok ? true : $.model.isUnlocked,
        unlockDraft: ok ? "" : $.model.unlockDraft,
        notice: ok ? "Device unlocked with recovery key." : null,
        error: ok ? null : error
      })
  },
  view: (h, model) => {
    const accountId = h.props.accountId?.trim() ?? ""
    const statusLabel = !accountId
      ? "Sign in to manage end-to-end encryption."
      : model.loadedForAccount === accountId
        ? model.isUnlocked
          ? `End-to-end sync unlocked · ${model.deviceCount} active ${model.deviceCount === 1 ? "device" : "devices"}`
          : model.e2eeEnabled
            ? "End-to-end sync locked on this device"
            : "Recovery key ready to initialize"
        : "Private recovery key stays outside chat transcripts"
    const keyDisplay =
      model.generatedKey !== null
        ? model.revealed
          ? model.generatedKey
          : maskRecoveryKey(model.generatedKey)
        : "••••-••••-••••-••••-••••-••••"

    return Dialog(h, {
      open: h.props.open,
      onClose: AccountRecoveryModalMessage.Closed(),
      title: "Recovery Key & Privacy",
      size: "md",
      testId: "account-recovery-modal",
      children: h.div.class("flex flex-col gap-3").children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.div.class("flex items-center gap-2 min-w-0").children(
            RingGlyph(h, {
              state: model.isUnlocked ? "semantic" : "idle",
              ...(model.isUnlocked ? { tone: "ok" as const } : {}),
              size: 10
            }),
            h.span
              .class("oa-text-13 truncate text-secondary")
              .attrs({ "data-testid": "account-recovery-status" })
              .children(statusLabel)
          ),
          accountId
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: model.busy,
                loading: model.busy,
                attrs: { "data-testid": "account-recovery-refresh-btn" },
                onClick: AccountRecoveryModalMessage.ClickedRefreshStatus(),
                children: "Check status"
              })
            : null
        ),
        model.error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "account-recovery-error" }
            })
          : null,
        model.notice
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "account-recovery-notice" }
            })
          : null,
        h.div
          .class("rounded-lg border border-default bg-surface-secondary p-3 flex flex-col gap-2")
          .children(
            h.div.class("oa-text-12 text-secondary").children(
              "Recovery key (masked by default, never sent to models or chat history)"
            ),
            h.code
              .class("font-mono oa-text-12 text-primary break-all select-all")
              .attrs({ "data-testid": "account-recovery-key-value" })
              .children(keyDisplay),
            h.div.class("flex flex-wrap items-center gap-2 pt-1").children(
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                disabled: model.busy || !accountId,
                loading: model.busy,
                attrs: { "data-testid": "account-recovery-generate-btn" },
                onClick: AccountRecoveryModalMessage.ClickedGenerateKey(),
                children: model.generatedKey ? "Rotate key" : "Generate recovery key"
              }),
              model.generatedKey
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    attrs: { "data-testid": "account-recovery-reveal-btn" },
                    onClick: AccountRecoveryModalMessage.ToggledReveal(),
                    children: model.revealed ? "Hide" : "Reveal"
                  })
                : null,
              model.generatedKey
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    attrs: { "data-testid": "account-recovery-copy-btn" },
                    onClick: AccountRecoveryModalMessage.ClickedCopyKey(),
                    children: model.copied ? "Copied" : "Copy"
                  })
                : null
            )
          ),
        accountId
          ? h.div.class("flex items-center gap-2 pt-1").children(
              h.div.class("min-w-0 flex-1").children(
                Input(h, {
                  type: "password",
                  value: model.unlockDraft,
                  placeholder: "Paste recovery key to unlock this device",
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Recovery key",
                  testId: "account-recovery-unlock-input",
                  onInput: (value) => AccountRecoveryModalMessage.UpdatedUnlockDraft({ value })
                })
              ),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                disabled: model.busy || model.unlockDraft.trim().length === 0,
                loading: model.busy,
                attrs: { "data-testid": "account-recovery-unlock-btn" },
                onClick: AccountRecoveryModalMessage.SubmittedUnlock(),
                children: "Unlock"
              })
            )
          : null
      )
    })
  }
})
