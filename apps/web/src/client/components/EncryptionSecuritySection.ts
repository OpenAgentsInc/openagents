import { Html } from "effect/ui/html"
import { EncryptionTierBadge, EncryptionTierConsentModal } from "@openagentsinc/ui/ai"
import { Alert, Button } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
import {
  ActivateTeamCmekCommand,
  ApproveDeviceCommand,
  autoFetchEncryptionStatusSubscription,
  CompleteSasApprovalCommand,
  computeEncryptionFetchKey,
  copyTextToClipboardSafe,
  downloadTextFileSafe,
  EnablePqSyncCommand,
  EncryptionSecuritySectionMessage,
  EncryptionSecuritySectionModel,
  EncryptionSecuritySectionProps,
  EncryptionStatusWireSchema,
  EvictTeamCmekCommand,
  ExportRecoveryKitCommand,
  FetchStatusAndDevicesCommand,
  RemoveDeviceCommand,
  RequestSasApprovalCommand,
  resolveActiveEncryptionDisplay,
  resolveEncryptionTierFromMode,
  UnlockWithPasskeyCommand,
  UnlockWithRecoveryCommand,
  type EncryptionStatusWire,
  type ResolvedEncryptionDisplay
} from "../commands/EncryptionSecurityCommands.ts"
import {
  renderE2eeOnboardingRows,
  renderE2eeUnlockDeviceCard,
  renderRecoveryKitDialog
} from "./EncryptionE2eeOnboardingPanel.ts"
import { renderSyncedDevicesSection } from "./EncryptionSyncedDevicesPanel.ts"
import { renderTeamCmekSection } from "./EncryptionTeamCmekPanel.ts"

export {
  EncryptionSecuritySectionProps,
  EncryptionStatusWireSchema,
  resolveActiveEncryptionDisplay,
  resolveEncryptionTierFromMode,
  type EncryptionStatusWire,
  type ResolvedEncryptionDisplay
}

/**
 * Interactive Workspace Encryption, Passkey PRF / Recovery Kit E2EE Onboarding,
 * Synced Devices Manager (SAS / QR approval + 1-click revocation & epoch rotation),
 * Enterprise BYOK / CMEK panel, and `EncryptionTierConsentModal` (`RFC-001`).
 */
export const EncryptionSecuritySection = Html.component({
  name: "EncryptionSecuritySection",
  props: EncryptionSecuritySectionProps,
  model: EncryptionSecuritySectionModel,
  message: EncryptionSecuritySectionMessage,
  restore: (model) => ({
    ...model,
    fetched: false,
    fetchedKey: null,
    loading: false,
    fetchFailed: false,
    busyAction: null,
    notice: null,
    error: null,
    recoveryModalOpen: false,
    approveModalOpen: false,
    promoteConsentOpen: false
  })
}).make({
  init: () => ({
    fetched: false,
    fetchedKey: null,
    loading: false,
    liveStatus: null,
    fetchFailed: false,
    e2eeSnapshot: null,
    localOverrideTier: null,
    busyAction: null,
    notice: null,
    error: null,
    unlockTab: "passkey",
    recoveryUnlockDraft: "",
    recoveryModalOpen: false,
    recoveryModalKey: null,
    recoveryModalAcknowledged: false,
    recoveryCopied: false,
    qrCopied: false,
    approveModalOpen: false,
    approveTargetDeviceId: "",
    approveTargetName: "",
    approveExpectedSas: "",
    approveSasInput: "",
    approveQrInput: "",
    kmsProviderDraft: "gcp_kms",
    kmsUriDraft: "",
    serviceAccountDraft: "",
    promoteConsentOpen: false
  }),
  subscriptions: ({ model, props }) => {
    const targetKey = computeEncryptionFetchKey(props)
    const shouldAutoFetch =
      typeof window !== "undefined" &&
      props.disableAutoFetch !== true &&
      model.fetchedKey !== targetKey
    return shouldAutoFetch ? [autoFetchEncryptionStatusSubscription(targetKey)] : []
  },
  update: {
    AutoFetchTriggered: ($) => {
      const targetKey = computeEncryptionFetchKey($.props)
      if ($.model.fetchedKey === targetKey || $.model.loading) return $.model
      const includeStatus = $.props.signedIn === true && $.props.initialStatus == null
      return $.evolve({
        fetched: true,
        fetchedKey: targetKey,
        loading: includeStatus,
        fetchFailed: false
      }).run(
        FetchStatusAndDevicesCommand.make({
          teamId: $.props.teamId ?? null,
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true,
          includeStatus
        })
      )
    },

    ClickedRefresh: ($) => {
      if ($.model.loading) return $.model
      return $.evolve({
        fetched: true,
        loading: true,
        fetchFailed: false,
        error: null
      }).run(
        FetchStatusAndDevicesCommand.make({
          teamId: $.props.teamId ?? null,
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true,
          includeStatus: $.props.signedIn === true
        })
      )
    },

    SettledStatusAndDevices: ($, { status, failed, snapshot }) =>
      $.evolve({
        loading: false,
        busyAction: $.model.busyAction === "refresh_devices" ? null : $.model.busyAction,
        liveStatus: status ?? $.model.liveStatus,
        fetchFailed: failed,
        e2eeSnapshot: snapshot ?? $.model.e2eeSnapshot,
        localOverrideTier:
          snapshot?.isUnlocked === true && $.model.localOverrideTier === null
            ? ("e2ee_pq" as const)
            : $.model.localOverrideTier
      }),

    ClickedEnablePqSync: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "enable_e2ee",
        error: null,
        notice: null
      }).run(
        EnablePqSyncCommand.make({
          accountId: $.props.accountId ?? null,
          userEmail: $.props.userEmail ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true
        })
      )
    },

    SettledEnablePqSync: ($, { ok, prfBound, recoveryKeyFormatted, snapshot, message }) => {
      if (!ok) {
        return $.evolve({
          busyAction: null,
          error: message
        })
      }
      return $.evolve({
        busyAction: null,
        e2eeSnapshot: snapshot ?? $.model.e2eeSnapshot,
        localOverrideTier: "e2ee_pq",
        recoveryModalOpen: recoveryKeyFormatted !== null,
        recoveryModalKey: recoveryKeyFormatted,
        recoveryModalAcknowledged: false,
        recoveryCopied: false,
        error: null,
        notice: prfBound ? "Passkey active." : "Save kit."
      })
    },

    ClickedOpenRecoveryModal: ($) => {
      if ($.model.busyAction !== null) return $.model
      if ($.model.recoveryModalKey) {
        return $.evolve({
          recoveryModalOpen: true,
          recoveryModalAcknowledged: false,
          recoveryCopied: false
        })
      }
      return $.evolve({
        busyAction: "export_recovery",
        error: null
      }).run(
        ExportRecoveryKitCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true
        })
      )
    },

    SettledExportRecoveryKit: ($, { ok, recoveryKeyFormatted, message }) =>
      ok && recoveryKeyFormatted
        ? $.evolve({
            busyAction: null,
            recoveryModalOpen: true,
            recoveryModalKey: recoveryKeyFormatted,
            recoveryModalAcknowledged: false,
            recoveryCopied: false,
            error: null
          })
        : $.evolve({
            busyAction: null,
            error: message
          }),

    ClosedRecoveryModal: ($) =>
      $.evolve({
        recoveryModalOpen: false
      }),

    ToggledRecoveryAck: ($, { checked }) =>
      $.evolve({
        recoveryModalAcknowledged: checked
      }),

    ClickedCopyRecoveryKey: ($) => {
      if ($.model.recoveryModalKey) {
        copyTextToClipboardSafe($.model.recoveryModalKey)
      }
      return $.evolve({ recoveryCopied: true })
    },

    ClickedDownloadRecoveryKey: ($) => {
      if ($.model.recoveryModalKey) {
        const body = `OpenAgents Recovery Kit\n${$.model.recoveryModalKey}\n`
        downloadTextFileSafe("openagents-e2ee-recovery-kit.txt", body)
      }
      return $.model
    },

    SelectedUnlockTab: ($, { tab }) =>
      $.evolve({
        unlockTab: tab,
        error: null
      }),

    ChangedRecoveryUnlockDraft: ($, { value }) =>
      $.evolve({
        recoveryUnlockDraft: value
      }),

    ClickedUnlockWithPasskey: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "unlock_passkey",
        error: null,
        notice: null
      }).run(
        UnlockWithPasskeyCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true
        })
      )
    },

    ClickedUnlockWithRecovery: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "unlock_recovery",
        error: null,
        notice: null
      }).run(
        UnlockWithRecoveryCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true,
          recoveryKeyInput: $.model.recoveryUnlockDraft
        })
      )
    },

    SettledDeviceUnlock: ($, { ok, snapshot, notice, error }) =>
      ok
        ? $.evolve({
            busyAction: null,
            e2eeSnapshot: snapshot ?? $.model.e2eeSnapshot,
            localOverrideTier: "e2ee_pq",
            recoveryUnlockDraft: "",
            notice,
            error: null
          })
        : $.evolve({
            busyAction: null,
            error
          }),

    ClickedRequestSasApproval: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "request_sas",
        error: null,
        notice: null
      }).run(
        RequestSasApprovalCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true
        })
      )
    },

    SettledRequestSasApproval: ($, { ok, snapshot, error }) =>
      ok
        ? $.evolve({
            busyAction: null,
            e2eeSnapshot: snapshot ?? $.model.e2eeSnapshot,
            qrCopied: false,
            notice: "Match SAS.",
            error: null
          })
        : $.evolve({
            busyAction: null,
            error
          }),

    ClickedCopyPendingQr: ($) => {
      const qr = $.model.e2eeSnapshot?.pendingQrString
      if (qr) copyTextToClipboardSafe(qr)
      return $.evolve({ qrCopied: true })
    },

    ClickedCompleteSasApproval: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "complete_sas",
        error: null,
        notice: null
      }).run(
        CompleteSasApprovalCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true
        })
      )
    },

    ClickedRefreshDevices: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "refresh_devices",
        error: null
      }).run(
        FetchStatusAndDevicesCommand.make({
          teamId: $.props.teamId ?? null,
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true,
          includeStatus: false
        })
      )
    },

    OpenedApproveDeviceModal: ($, { deviceId, name, sasCode }) =>
      $.evolve({
        approveModalOpen: true,
        approveTargetDeviceId: deviceId,
        approveTargetName: name,
        approveExpectedSas: sasCode,
        approveSasInput: sasCode,
        approveQrInput: "",
        error: null
      }),

    OpenedQrScannerModal: ($) =>
      $.evolve({
        approveModalOpen: true,
        approveTargetDeviceId: "",
        approveTargetName: "",
        approveExpectedSas: "",
        approveSasInput: "",
        approveQrInput: "",
        error: null
      }),

    ClosedApproveDeviceModal: ($) =>
      $.evolve({
        approveModalOpen: false
      }),

    ChangedApproveSasInput: ($, { value }) =>
      $.evolve({
        approveSasInput: value
      }),

    ChangedApproveQrInput: ($, { value }) =>
      $.evolve({
        approveQrInput: value
      }),

    ClickedConfirmApproveDevice: ($) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: "approve_device",
        error: null
      }).run(
        ApproveDeviceCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true,
          targetDeviceId: $.model.approveTargetDeviceId,
          expectedSasCode: $.model.approveSasInput,
          qrString: $.model.approveQrInput
        })
      )
    },

    SettledApproveDevice: ($, { ok, approvedDeviceId, snapshot, error }) =>
      ok
        ? $.evolve({
            busyAction: null,
            approveModalOpen: false,
            approveSasInput: "",
            approveQrInput: "",
            e2eeSnapshot: snapshot ?? $.model.e2eeSnapshot,
            notice: `Approved ${approvedDeviceId ?? ""}.`,
            error: null
          })
        : $.evolve({
            busyAction: null,
            error
          }),

    ClickedRemoveDevice: ($, { deviceId }) => {
      if ($.model.busyAction !== null) return $.model
      return $.evolve({
        busyAction: `remove_${deviceId}`,
        error: null,
        notice: null
      }).run(
        RemoveDeviceCommand.make({
          accountId: $.props.accountId ?? null,
          signedIn: $.props.signedIn === true,
          isDesktop: $.props.isDesktop === true,
          targetDeviceId: deviceId
        })
      )
    },

    SettledRemoveDevice: ($, { ok, newEpoch, snapshot, error }) =>
      ok
        ? $.evolve({
            busyAction: null,
            e2eeSnapshot: snapshot ?? $.model.e2eeSnapshot,
            notice: `Epoch ${newEpoch ?? ""}.`,
            error: null
          })
        : $.evolve({
            busyAction: null,
            error
          }),

    PickedKmsProvider: ($, { provider }) =>
      $.evolve({
        kmsProviderDraft: provider
      }),

    ChangedKmsUri: ($, { value }) =>
      $.evolve({
        kmsUriDraft: value
      }),

    ChangedServiceAccount: ($, { value }) =>
      $.evolve({
        serviceAccountDraft: value
      }),

    ClickedActivateCmek: ($) => {
      const teamId = ($.props.teamId ?? "").trim()
      if ($.model.busyAction !== null || teamId.length === 0) return $.model
      return $.evolve({
        busyAction: "activate_cmek",
        error: null,
        notice: null
      }).run(
        ActivateTeamCmekCommand.make({
          teamId,
          kmsProvider: $.model.kmsProviderDraft,
          kmsKeyResource: $.model.kmsUriDraft,
          serviceAccountEmail: $.model.serviceAccountDraft
        })
      )
    },

    SettledActivateCmek: ($, { ok, cmkKeyId, status, error }) =>
      ok
        ? $.evolve({
            busyAction: null,
            liveStatus: status ?? $.model.liveStatus,
            notice: `CMEK ${cmkKeyId ?? ""}.`,
            error: null
          })
        : $.evolve({
            busyAction: null,
            error
          }),

    ClickedEvictCmek: ($) => {
      const teamId = ($.props.teamId ?? "").trim()
      if ($.model.busyAction !== null || teamId.length === 0) return $.model
      return $.evolve({
        busyAction: "evict_cmek",
        error: null,
        notice: null
      }).run(
        EvictTeamCmekCommand.make({ teamId })
      )
    },

    SettledEvictCmek: ($, { ok, evictedCount, status, error }) =>
      ok
        ? $.evolve({
            busyAction: null,
            liveStatus: status ?? $.model.liveStatus,
            notice: `Evicted ${evictedCount} DEKs.`,
            error: null
          })
        : $.evolve({
            busyAction: null,
            error
          }),

    OpenedPromoteConsent: ($) =>
      $.evolve({
        promoteConsentOpen: true
      }),

    ClosedPromoteConsent: ($) =>
      $.evolve({
        promoteConsentOpen: false
      }),

    ConfirmedPromoteToCloud: ($) =>
      $.evolve({
        promoteConsentOpen: false,
        localOverrideTier: "pro_cloud_cmek",
        notice: "Cloud active."
      })
  },
  view: (h, model) => {
    const props = h.props
    const effectiveStatus = model.liveStatus ?? props.initialStatus ?? null
    const effectiveSnapshot = model.e2eeSnapshot ?? props.initialE2eeSnapshot ?? null
    const effectiveOverrideTier = model.localOverrideTier ?? props.overrideTier ?? null
    const resolved = resolveActiveEncryptionDisplay({
      status: effectiveStatus,
      modeState: props.modeState ?? null,
      overrideTier: effectiveOverrideTier,
      e2eeEpoch: effectiveSnapshot?.isUnlocked ? effectiveSnapshot.unlockedEpoch : null,
      signedIn: props.signedIn,
      isDesktop: props.isDesktop
    })

    const cleanTeamId = typeof props.teamId === "string" ? props.teamId.trim() : ""

    const onboardingState = {
      snapshot: effectiveSnapshot,
      busyAction: model.busyAction,
      unlockTab: model.unlockTab,
      recoveryUnlockDraft: model.recoveryUnlockDraft,
      recoveryModalOpen: model.recoveryModalOpen,
      recoveryModalKey: model.recoveryModalKey,
      recoveryModalAcknowledged: model.recoveryModalAcknowledged,
      recoveryCopied: model.recoveryCopied,
      qrCopied: model.qrCopied
    }

    const onboardingCb = {
      onEnablePqSync: EncryptionSecuritySectionMessage.ClickedEnablePqSync(),
      onOpenRecoveryModal: EncryptionSecuritySectionMessage.ClickedOpenRecoveryModal(),
      onCloseRecoveryModal: EncryptionSecuritySectionMessage.ClosedRecoveryModal(),
      onCopyRecoveryKey: EncryptionSecuritySectionMessage.ClickedCopyRecoveryKey(),
      onDownloadRecoveryKey: EncryptionSecuritySectionMessage.ClickedDownloadRecoveryKey(),
      onToggleRecoveryAck: (checked: boolean) =>
        EncryptionSecuritySectionMessage.ToggledRecoveryAck({ checked }),
      onSelectUnlockTab: (tab: "passkey" | "recovery" | "sas") =>
        EncryptionSecuritySectionMessage.SelectedUnlockTab({ tab }),
      onChangeRecoveryUnlockDraft: (value: string) =>
        EncryptionSecuritySectionMessage.ChangedRecoveryUnlockDraft({ value }),
      onUnlockWithPasskey: EncryptionSecuritySectionMessage.ClickedUnlockWithPasskey(),
      onUnlockWithRecovery: EncryptionSecuritySectionMessage.ClickedUnlockWithRecovery(),
      onRequestSasApproval: EncryptionSecuritySectionMessage.ClickedRequestSasApproval(),
      onCopyPendingQr: EncryptionSecuritySectionMessage.ClickedCopyPendingQr(),
      onCompleteSasApproval: EncryptionSecuritySectionMessage.ClickedCompleteSasApproval(),
      onOpenPromoteConsent: EncryptionSecuritySectionMessage.OpenedPromoteConsent()
    }

    return h.div.class("flex flex-col gap-6").children(
      SettingsSection(h, {
        key: "encryption-security",
        title: "Encryption",
        testId: "encryption-security-section",
        rows: [
          SettingsRow(h, {
            key: "encryption-active-tier",
            testId: "encryption-active-tier-row",
            icon: resolved.tier === "e2ee_pq" ? "lock" : "shield",
            label: "Tier",
            hint: {
              id: "encryption-active-tier-hint",
              sentence: "Active cryptographic boundary for this workspace."
            },
            control: EncryptionTierBadge(h, {
              tier: resolved.tier,
              compact: true,
              cmekEnabled: resolved.cmekEnabled,
              cmekKeyId: resolved.cmekKeyId,
              attestationLabel: resolved.attestationLabel,
              testId: "settings-encryption-tier-badge"
            })
          }),
          SettingsRow(h, {
            key: "encryption-key-custody",
            testId: "encryption-key-custody-row",
            label: "Custody",
            hint: {
              id: "encryption-key-custody-hint",
              sentence: "Where workspace keys are held and verified."
            },
            control: h.div.class("flex items-center gap-2").children(
              h.span
                .attrs({ "data-testid": "encryption-custody-summary" })
                .class("oa-inline-pair-muted")
                .children(resolved.custodySummary),
              props.signedIn === true
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.loading,
                    loading: model.loading,
                    attrs: { "data-testid": "encryption-status-refresh-btn" },
                    onClick: EncryptionSecuritySectionMessage.ClickedRefresh(),
                    children: model.loading ? "…" : "Sync"
                  })
                : null
            )
          }),
          ...renderE2eeOnboardingRows(h, onboardingState, onboardingCb)
        ],
        after: [
          EncryptionTierBadge(h, {
            tier: resolved.tier,
            compact: false,
            showDetails: true,
            cmekEnabled: resolved.cmekEnabled,
            cmekKeyId: resolved.cmekKeyId,
            attestationLabel: resolved.attestationLabel,
            testId: "settings-encryption-tier-details"
          }),
          renderE2eeUnlockDeviceCard(h, onboardingState, onboardingCb),
          model.notice
            ? Alert(h, {
                color: "success",
                title: model.notice,
                attrs: { "data-testid": "encryption-security-notice" }
              })
            : null,
          model.error
            ? Alert(h, {
                color: "danger",
                title: model.error,
                attrs: { "data-testid": "encryption-security-error" }
              })
            : null,
          model.fetchFailed && effectiveStatus === null
            ? SettingsNote(h, {
                text: "Live KMS status unavailable; showing local tier.",
                testId: "encryption-status-fallback-note"
              })
            : null,
          EncryptionTierConsentModal(h, {
            open: model.promoteConsentOpen,
            fromTier: "e2ee_pq",
            toTier: "pro_cloud_cmek",
            targetSurface: "Cloud Sandbox / Slack",
            cmekEnabled: resolved.cmekEnabled,
            cmekKeyId: resolved.cmekKeyId,
            testId: "settings-encryption-promote-consent-modal",
            onCancel: EncryptionSecuritySectionMessage.ClosedPromoteConsent(),
            onConfirm: EncryptionSecuritySectionMessage.ConfirmedPromoteToCloud()
          })
        ]
      }),
      renderSyncedDevicesSection(
        h,
        {
          snapshot: effectiveSnapshot,
          busyAction: model.busyAction,
          approveModalOpen: model.approveModalOpen,
          approveTargetDeviceId: model.approveTargetDeviceId,
          approveTargetName: model.approveTargetName,
          approveExpectedSas: model.approveExpectedSas,
          approveSasInput: model.approveSasInput,
          approveQrInput: model.approveQrInput
        },
        {
          onRefreshDevices: EncryptionSecuritySectionMessage.ClickedRefreshDevices(),
          onOpenApproveModal: (item) =>
            EncryptionSecuritySectionMessage.OpenedApproveDeviceModal(item),
          onOpenQrScannerModal: EncryptionSecuritySectionMessage.OpenedQrScannerModal(),
          onCloseApproveModal: EncryptionSecuritySectionMessage.ClosedApproveDeviceModal(),
          onChangeApproveSasInput: (value) =>
            EncryptionSecuritySectionMessage.ChangedApproveSasInput({ value }),
          onChangeApproveQrInput: (value) =>
            EncryptionSecuritySectionMessage.ChangedApproveQrInput({ value }),
          onConfirmApproveDevice: EncryptionSecuritySectionMessage.ClickedConfirmApproveDevice(),
          onRemoveDevice: (deviceId) =>
            EncryptionSecuritySectionMessage.ClickedRemoveDevice({ deviceId })
        }
      ),
      props.signedIn === true && cleanTeamId.length > 0
        ? renderTeamCmekSection(
            h,
            {
              teamId: cleanTeamId,
              cmekActive: effectiveStatus?.teamCmkActive === true,
              cmekKeyId: effectiveStatus?.teamCmkKeyId ?? null,
              cmekStatus: effectiveStatus?.teamCmkStatus ?? null,
              activeKeyEpoch: effectiveStatus?.activeKeyEpoch ?? null,
              kmsProviderDraft: model.kmsProviderDraft,
              kmsUriDraft: model.kmsUriDraft,
              serviceAccountDraft: model.serviceAccountDraft,
              busyAction: model.busyAction
            },
            {
              onPickKmsProvider: (provider) =>
                EncryptionSecuritySectionMessage.PickedKmsProvider({ provider }),
              onChangeKmsUri: (value) =>
                EncryptionSecuritySectionMessage.ChangedKmsUri({ value }),
              onChangeServiceAccount: (value) =>
                EncryptionSecuritySectionMessage.ChangedServiceAccount({ value }),
              onVerifyAndActivateCmek: EncryptionSecuritySectionMessage.ClickedActivateCmek(),
              onEvictCachedKeys: EncryptionSecuritySectionMessage.ClickedEvictCmek()
            }
          )
        : null,
      renderRecoveryKitDialog(h, onboardingState, onboardingCb)
    )
  }
})
