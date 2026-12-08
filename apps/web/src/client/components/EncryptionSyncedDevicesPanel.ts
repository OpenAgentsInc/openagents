import type { Html } from "effect/ui/html"
import { Button, Dialog, Input, Textarea } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsSection } from "@openagentsinc/ui/workbench"
import type {
  E2eeSecuritySnapshot,
  SyncedDeviceViewItem
} from "../services/E2eeSecurityClient.ts"

export interface EncryptionSyncedDevicesViewState {
  readonly snapshot: E2eeSecuritySnapshot | null
  readonly busyAction: string | null
  readonly approveModalOpen: boolean
  readonly approveTargetDeviceId: string
  readonly approveTargetName: string
  readonly approveExpectedSas: string
  readonly approveSasInput: string
  readonly approveQrInput: string
}

export interface EncryptionSyncedDevicesCallbacks<Msg> {
  readonly onRefreshDevices: Msg
  readonly onOpenApproveModal: (item: {
    readonly deviceId: string
    readonly name: string
    readonly sasCode: string
  }) => Msg
  readonly onOpenQrScannerModal: Msg
  readonly onCloseApproveModal: Msg
  readonly onChangeApproveSasInput: (value: string) => Msg
  readonly onChangeApproveQrInput: (value: string) => Msg
  readonly onConfirmApproveDevice: Msg
  readonly onRemoveDevice: (deviceId: string) => Msg
}

const renderDeviceStatusBadge = <Msg>(h: Html.H<Msg>, item: SyncedDeviceViewItem) => {
  const label =
    item.status === "active"
      ? item.activeEpoch !== null
        ? `Active · Epoch ${item.activeEpoch}`
        : "Active"
      : item.status === "pending"
        ? "Pending SAS"
        : "Revoked"
  return h.span
    .attrs({ "data-testid": `e2ee-device-status-${item.deviceId}` })
    .class("oa-inline-pair-muted tabular-nums")
    .children(label)
}

export const renderSyncedDevicesSection = <Msg>(
  h: Html.H<Msg>,
  state: EncryptionSyncedDevicesViewState,
  cb: EncryptionSyncedDevicesCallbacks<Msg>
) => {
  const snap = state.snapshot
  if (!snap || (!snap.e2eeEnabled && snap.devices.length === 0)) {
    return null
  }
  const busy = state.busyAction !== null

  return h.div.class("flex flex-col gap-3").children(
    SettingsSection(h, {
      key: "e2ee-synced-devices-section",
      title: "Devices",
      testId: "e2ee-synced-devices-section",
      rows: [],
      after: [
        h.div
          .class("flex flex-wrap items-center justify-between gap-2 pb-1 text-xs text-secondary")
          .children(
            h.span
              .attrs({ "data-testid": "e2ee-current-device-sas" })
              .class("text-xs text-tertiary")
              .children(
                `${snap.currentDeviceName} · SAS ${snap.currentDeviceSasCode}`
              ),
            h.div.class("flex items-center gap-2").children(
              snap.isUnlocked
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: busy,
                    attrs: { "data-testid": "e2ee-open-approve-qr-btn" },
                    onClick: cb.onOpenQrScannerModal,
                    children: "QR"
                  })
                : null,
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: busy,
                loading: state.busyAction === "refresh_devices",
                attrs: { "data-testid": "e2ee-refresh-devices-btn" },
                onClick: cb.onRefreshDevices,
                children: state.busyAction === "refresh_devices" ? "…" : "Sync"
              })
            )
          ),
        snap.devices.length === 0
          ? SettingsNote(h, {
              text: "No synced devices.",
              testId: "e2ee-devices-empty-note"
            })
          : h.div
              .attrs({ "data-testid": "e2ee-device-list" })
              .class("flex flex-col divide-y divide-subtle rounded-xl border border-subtle bg-surface-secondary")
              .children(
                ...snap.devices.map((item) =>
                  h.div
                    .key(`dev-${item.deviceId}`)
                    .attrs({
                      "data-testid": `e2ee-device-row-${item.deviceId}`,
                      "data-device-status": item.status
                    })
                    .class("flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs")
                    .children(
                      h.div.class("flex flex-col gap-0.5").children(
                        h.div.class("flex flex-wrap items-center gap-2").children(
                          h.span
                            .attrs({ "data-testid": `e2ee-device-name-${item.deviceId}` })
                            .class("font-medium text-primary")
                            .children(item.name),
                          item.isCurrentDevice
                            ? h.span
                                .attrs({ "data-testid": "e2ee-device-current-badge" })
                                .class("text-xs text-tertiary")
                                .children("Current")
                            : null,
                          renderDeviceStatusBadge(h, item)
                        ),
                        h.span
                          .class("text-xs text-tertiary tabular-nums")
                          .children(`${item.platform} · SAS ${item.sasCode}`)
                      ),
                      h.div.class("flex items-center gap-2").children(
                        item.status === "pending" && snap.isUnlocked && !item.isCurrentDevice
                          ? // ui-allow-no-spinner: opens the device approval confirmation modal
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: busy,
                              attrs: {
                                "data-testid": `e2ee-device-approve-btn-${item.deviceId}`
                              },
                              onClick: cb.onOpenApproveModal({
                                deviceId: item.deviceId,
                                name: item.name,
                                sasCode: item.sasCode
                              }),
                              children: "Approve"
                            })
                          : null,
                        item.status === "active" && snap.isUnlocked && !item.isCurrentDevice
                          ? Button(h, {
                              color: "danger",
                              variant: "outline",
                              size: "xs",
                              disabled: busy,
                              loading: state.busyAction === `remove_${item.deviceId}`,
                              attrs: {
                                "data-testid": `e2ee-device-remove-btn-${item.deviceId}`
                              },
                              onClick: cb.onRemoveDevice(item.deviceId),
                              children: state.busyAction === `remove_${item.deviceId}` ? "…" : "Remove"
                            })
                          : null
                      )
                    )
                )
              )
      ]
    }),
    Dialog(h, {
      key: "e2ee-approve-pending-device-dialog",
      open: state.approveModalOpen,
      onClose: cb.onCloseApproveModal,
      title: "Approve",
      description: "6-digit SAS.",
      size: "md",
      testId: "e2ee-approve-device-modal",
      children: h.div.class("flex flex-col gap-3 text-xs text-secondary").children(
        state.approveExpectedSas.length > 0
          ? h.div
              .class(
                "flex items-center justify-between rounded-lg border border-subtle bg-surface-secondary px-3 py-2"
              )
              .children(
                h.span.children("SAS"),
                h.span
                  .attrs({ "data-testid": "e2ee-approve-expected-sas" })
                  .class("text-sm font-semibold text-primary tabular-nums")
                  .children(state.approveExpectedSas)
              )
          : null,
        h.div.class("flex flex-col gap-1").children(
          h.span.class("font-medium text-primary").children("Code"),
          Input(h, {
            value: state.approveSasInput,
            placeholder: "123-456",
            size: "sm",
            ariaLabel: "6-digit SAS verification code",
            testId: "e2ee-approve-sas-input",
            onInput: cb.onChangeApproveSasInput
          })
        ),
        h.div.class("flex flex-col gap-1").children(
          h.span
            .class("font-medium text-primary")
            .children("QR"),
          Textarea(h, {
            value: state.approveQrInput,
            placeholder: "oa-pair-v1:...",
            rows: 3,
            size: "sm",
            attrs: {
              "data-testid": "e2ee-approve-qr-input",
              "aria-label": "Signed QR pairing payload"
            },
            onInput: cb.onChangeApproveQrInput
          })
        ),
        h.div.class("flex items-center justify-end gap-2 border-t border-subtle pt-3").children(
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            disabled: busy,
            attrs: { "data-testid": "e2ee-approve-cancel-btn" },
            onClick: cb.onCloseApproveModal,
            children: "Cancel"
          }),
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            disabled: busy || state.approveSasInput.trim().length === 0,
            loading: state.busyAction === "approve_device",
            attrs: { "data-testid": "e2ee-approve-confirm-btn" },
            onClick: cb.onConfirmApproveDevice,
            children: state.busyAction === "approve_device" ? "…" : "Confirm"
          })
        )
      )
    })
  )
}
