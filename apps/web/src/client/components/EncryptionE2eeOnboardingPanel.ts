import type { Html } from "effect/ui/html"
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Input,
  Textarea
} from "@openagentsinc/ui/primitives"
import { SettingsRow } from "@openagentsinc/ui/workbench"
import type { E2eeSecuritySnapshot } from "../services/E2eeSecurityClient.ts"

export interface EncryptionE2eeOnboardingViewState {
  readonly snapshot: E2eeSecuritySnapshot | null
  readonly busyAction: string | null
  readonly unlockTab: "passkey" | "recovery" | "sas"
  readonly recoveryUnlockDraft: string
  readonly recoveryModalOpen: boolean
  readonly recoveryModalKey: string | null
  readonly recoveryModalAcknowledged: boolean
  readonly recoveryCopied: boolean
  readonly qrCopied: boolean
}

export interface EncryptionE2eeOnboardingCallbacks<Msg> {
  readonly onEnablePqSync: Msg
  readonly onOpenRecoveryModal: Msg
  readonly onCloseRecoveryModal: Msg
  readonly onCopyRecoveryKey: Msg
  readonly onDownloadRecoveryKey: Msg
  readonly onToggleRecoveryAck: (checked: boolean) => Msg
  readonly onSelectUnlockTab: (tab: "passkey" | "recovery" | "sas") => Msg
  readonly onChangeRecoveryUnlockDraft: (value: string) => Msg
  readonly onUnlockWithPasskey: Msg
  readonly onUnlockWithRecovery: Msg
  readonly onRequestSasApproval: Msg
  readonly onCopyPendingQr: Msg
  readonly onCompleteSasApproval: Msg
  readonly onOpenPromoteConsent: Msg
}

export const renderE2eeOnboardingRows = <Msg>(
  h: Html.H<Msg>,
  state: EncryptionE2eeOnboardingViewState,
  cb: EncryptionE2eeOnboardingCallbacks<Msg>
) => {
  const snap = state.snapshot
  const busy = state.busyAction !== null

  const rowKey = !snap || !snap.e2eeEnabled
    ? "e2ee-pq-onboarding-row"
    : snap.isUnlocked
      ? "e2ee-pq-active-row"
      : "e2ee-pq-locked-row"
  const rowTestId = !snap || !snap.e2eeEnabled
    ? "e2ee-onboarding-row"
    : snap.isUnlocked
      ? "e2ee-active-status-row"
      : "e2ee-locked-status-row"
  const sentence = !snap || !snap.e2eeEnabled
    ? "Seals chats, files, and indexes on-device."
    : snap.isUnlocked
      ? `Epoch ${snap.unlockedEpoch} · SAS ${snap.currentDeviceSasCode}.`
      : `Locked at Epoch ${snap.latestRemoteEpoch}.`

  return [
    SettingsRow(h, {
      key: rowKey,
      testId: rowTestId,
      icon: "lock",
      label: "PQ sync",
      hint: {
        id: `${rowKey}-hint`,
        sentence
      },
      control: !snap || !snap.e2eeEnabled
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            disabled: busy,
            loading: state.busyAction === "enable_e2ee",
            attrs: { "data-testid": "e2ee-enable-pq-sync-btn" },
            onClick: cb.onEnablePqSync,
            children: state.busyAction === "enable_e2ee" ? "…" : "Enable"
          })
        : snap.isUnlocked
          ? h.div.class("flex flex-wrap items-center gap-2").children(
              h.span
                .attrs({ "data-testid": "e2ee-active-epoch-badge" })
                .class("oa-inline-pair-muted tabular-nums")
                .children(`Active · Epoch ${snap.unlockedEpoch}`),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                disabled: busy,
                loading: state.busyAction === "export_recovery",
                attrs: { "data-testid": "e2ee-open-recovery-kit-btn" },
                onClick: cb.onOpenRecoveryModal,
                children: state.busyAction === "export_recovery" ? "…" : "Kit"
              }),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: busy,
                attrs: { "data-testid": "e2ee-open-promote-consent-btn" },
                onClick: cb.onOpenPromoteConsent,
                children: "Promote…"
              })
            )
          : h.span
              .attrs({ "data-testid": "e2ee-locked-badge" })
              .class("oa-inline-pair-muted tabular-nums")
              .children(`Locked · Epoch ${snap.latestRemoteEpoch}`)
    })
  ]
}

export const renderE2eeUnlockDeviceCard = <Msg>(
  h: Html.H<Msg>,
  state: EncryptionE2eeOnboardingViewState,
  cb: EncryptionE2eeOnboardingCallbacks<Msg>
) => {
  const snap = state.snapshot
  if (!snap || !snap.e2eeEnabled || snap.isUnlocked) return null
  const busy = state.busyAction !== null

  return h.div
    .attrs({ "data-testid": "e2ee-unlock-device-panel" })
    .class(
      "flex flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-4 text-xs text-secondary"
    )
    .children(
      h.div.class("flex flex-wrap items-center justify-between gap-2").children(
        h.span.class("text-sm font-medium text-primary").children("Unlock"),
        h.div.class("flex items-center gap-1.5").children(
          Button(h, {
            color: state.unlockTab === "passkey" ? "primary" : "secondary",
            variant: state.unlockTab === "passkey" ? "solid" : "outline",
            size: "xs",
            attrs: { "data-testid": "e2ee-unlock-tab-passkey" },
            onClick: cb.onSelectUnlockTab("passkey"),
            children: "Passkey"
          }),
          Button(h, {
            color: state.unlockTab === "recovery" ? "primary" : "secondary",
            variant: state.unlockTab === "recovery" ? "solid" : "outline",
            size: "xs",
            attrs: { "data-testid": "e2ee-unlock-tab-recovery" },
            onClick: cb.onSelectUnlockTab("recovery"),
            children: "Recovery"
          }),
          Button(h, {
            color: state.unlockTab === "sas" ? "primary" : "secondary",
            variant: state.unlockTab === "sas" ? "solid" : "outline",
            size: "xs",
            attrs: { "data-testid": "e2ee-unlock-tab-sas" },
            onClick: cb.onSelectUnlockTab("sas"),
            children: "SAS"
          })
        )
      ),
      state.unlockTab === "passkey"
        ? h.div.class("flex items-center justify-between gap-3 pt-1").children(
            h.span
              .class("text-xs text-secondary")
              .children("Biometrics"),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "sm",
              disabled: busy,
              loading: state.busyAction === "unlock_passkey",
              attrs: { "data-testid": "e2ee-unlock-passkey-btn" },
              onClick: cb.onUnlockWithPasskey,
              children: state.busyAction === "unlock_passkey" ? "…" : "Unlock"
            })
          )
        : state.unlockTab === "recovery"
          ? h.div.class("flex flex-col gap-2 pt-1").children(
              Input(h, {
                value: state.recoveryUnlockDraft,
                placeholder: "OA-XXXXX-XXXXX-...",
                size: "sm",
                disabled: busy,
                ariaLabel: "256-bit Crockford Base32 Recovery Key",
                testId: "e2ee-unlock-recovery-input",
                onInput: cb.onChangeRecoveryUnlockDraft
              }),
              h.div.class("flex justify-end").children(
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  disabled: busy || state.recoveryUnlockDraft.trim().length === 0,
                  loading: state.busyAction === "unlock_recovery",
                  attrs: { "data-testid": "e2ee-unlock-recovery-submit-btn" },
                  onClick: cb.onUnlockWithRecovery,
                  children: state.busyAction === "unlock_recovery" ? "…" : "Unlock"
                })
              )
            )
          : h.div.class("flex flex-col gap-2.5 pt-1").children(
              snap.pendingSasCode
                ? h.div.class("flex flex-col gap-2").children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span
                        .class("text-xs text-secondary")
                        .children("SAS"),
                      h.span
                        .attrs({ "data-testid": "e2ee-pending-sas-code" })
                        .class("text-sm font-semibold text-primary tabular-nums")
                        .children(snap.pendingSasCode)
                    ),
                    snap.pendingQrString
                      ? Textarea(h, {
                          value: snap.pendingQrString,
                          readOnly: true,
                          rows: 2,
                          size: "sm",
                          attrs: {
                            "data-testid": "e2ee-pending-qr-payload",
                            "aria-label": "Signed device pairing payload"
                          }
                        })
                      : null,
                    h.div.class("flex items-center justify-end gap-2").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        attrs: { "data-testid": "e2ee-copy-pending-qr-btn" },
                        onClick: cb.onCopyPendingQr,
                        children: state.qrCopied ? "Copied" : "Copy"
                      }),
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "sm",
                        disabled: busy,
                        loading: state.busyAction === "complete_sas",
                        attrs: { "data-testid": "e2ee-complete-sas-btn" },
                        onClick: cb.onCompleteSasApproval,
                        children: state.busyAction === "complete_sas" ? "…" : "Verify"
                      })
                    )
                  )
                : h.div.class("flex items-center justify-between gap-3").children(
                    h.span
                      .class("text-xs text-secondary")
                      .children(`SAS ${snap.currentDeviceSasCode}`),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      disabled: busy,
                      loading: state.busyAction === "request_sas",
                      attrs: { "data-testid": "e2ee-request-sas-btn" },
                      onClick: cb.onRequestSasApproval,
                      children: state.busyAction === "request_sas" ? "…" : "Pair"
                    })
                  )
            )
    )
}

export const renderRecoveryKitDialog = <Msg>(
  h: Html.H<Msg>,
  state: EncryptionE2eeOnboardingViewState,
  cb: EncryptionE2eeOnboardingCallbacks<Msg>
) =>
  Dialog(h, {
    key: "e2ee-recovery-kit-dialog",
    open: state.recoveryModalOpen && state.recoveryModalKey !== null,
    onClose: cb.onCloseRecoveryModal,
    title: "Recovery Kit",
    description: "Offline key.",
    size: "md",
    testId: "e2ee-recovery-kit-modal",
    children: h.div.class("flex flex-col gap-3 text-xs text-secondary").children(
      Alert(h, {
        color: "warning",
        title: "Zero-knowledge",
        description: "Never recoverable.",
        attrs: { "data-testid": "e2ee-recovery-warning-alert" }
      }),
      h.div
        .attrs({ "data-testid": "e2ee-recovery-key-value" })
        .class(
          "select-all rounded-lg border border-subtle bg-surface-secondary p-3 text-xs text-primary tabular-nums break-all"
        )
        .children(state.recoveryModalKey ?? ""),
      h.div.class("flex items-center gap-2").children(
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          attrs: { "data-testid": "e2ee-recovery-copy-btn" },
          onClick: cb.onCopyRecoveryKey,
          children: state.recoveryCopied ? "Copied" : "Copy"
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          attrs: { "data-testid": "e2ee-recovery-download-btn" },
          onClick: cb.onDownloadRecoveryKey,
          children: "Save"
        })
      ),
      Checkbox(h, {
        key: "e2ee-recovery-ack-checkbox",
        checked: state.recoveryModalAcknowledged,
        testId: "e2ee-recovery-ack-checkbox",
        label: "Saved",
        onCheckedChange: cb.onToggleRecoveryAck
      }),
      h.div.class("flex justify-end border-t border-subtle pt-3").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: !state.recoveryModalAcknowledged,
          attrs: { "data-testid": "e2ee-recovery-done-btn" },
          onClick: cb.onCloseRecoveryModal,
          children: "Done"
        })
      )
    )
  })
