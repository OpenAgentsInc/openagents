import { Command, Subscription, UiSchema } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  EncryptionTierSchema,
  ModeStateSchema,
  normalizeEncryptionTier,
  type EncryptionTier,
  type ModeState
} from "@openagentsinc/shared/mode.ts"
import {
  approvePendingSyncedDevice,
  completeSasApprovalForThisDevice,
  enableEndToEndPqSync,
  evictTeamCmekCacheHttp,
  generateAndUploadRecoveryKit,
  loadE2eeSecuritySnapshot,
  registerTeamCmekHttp,
  removeSyncedDeviceAndRotateEpoch,
  requestSasApprovalForThisDevice,
  unlockThisDeviceWithPasskeyPrf,
  unlockThisDeviceWithRecoveryKit,
  type E2eeSecuritySnapshot
} from "../services/E2eeSecurityClient.ts"

export const EncryptionStatusWireSchema = Schema.Struct({
  kmsProvider: Schema.optional(Schema.String),
  cloudKmsConfigured: Schema.optional(Schema.Boolean),
  activeKeyEpoch: Schema.optional(Schema.NullOr(Schema.Number)),
  teamCmkActive: Schema.optional(Schema.Boolean),
  teamCmkKeyId: Schema.optional(Schema.NullOr(Schema.String)),
  teamCmkStatus: Schema.optional(Schema.NullOr(Schema.String)),
  encryptionTier: Schema.optional(EncryptionTierSchema),
  teeAttested: Schema.optional(Schema.Boolean),
  attestationLabel: Schema.optional(Schema.NullOr(Schema.String))
})
export type EncryptionStatusWire = typeof EncryptionStatusWireSchema.Type

export const SyncedDeviceViewItemSchema = Schema.Struct({
  deviceId: Schema.String,
  name: Schema.String,
  platform: Schema.String,
  status: Schema.Literals(["active", "pending", "revoked"]),
  isCurrentDevice: Schema.Boolean,
  sasCode: Schema.String,
  activeEpoch: Schema.NullOr(Schema.Number),
  approvedByDeviceId: Schema.NullOr(Schema.String),
  revokedAtMs: Schema.NullOr(Schema.Number),
  kemPublicKeyB64: Schema.String,
  sigPublicKeyB64: Schema.String
})

export const E2eeSecuritySnapshotSchema = Schema.Struct({
  accountId: Schema.String,
  currentDeviceId: Schema.String,
  currentDeviceName: Schema.String,
  currentPlatform: Schema.String,
  currentDeviceSasCode: Schema.String,
  hasPasskeySupport: Schema.Boolean,
  passkeyCredentialId: Schema.NullOr(Schema.String),
  remoteEpochCount: Schema.Number,
  latestRemoteEpoch: Schema.Number,
  unlockedEpoch: Schema.Number,
  isUnlocked: Schema.Boolean,
  isRevoked: Schema.Boolean,
  e2eeEnabled: Schema.Boolean,
  pendingSasCode: Schema.NullOr(Schema.String),
  pendingQrString: Schema.NullOr(Schema.String),
  devices: Schema.Array(SyncedDeviceViewItemSchema),
  transportMode: Schema.Literals(["convex_live", "local_device"])
})

export const EncryptionSecuritySectionProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  userEmail: Schema.optional(Schema.NullOr(Schema.String)),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  modeState: Schema.optional(Schema.NullOr(ModeStateSchema)),
  overrideTier: Schema.optional(Schema.NullOr(EncryptionTierSchema)),
  initialStatus: Schema.optional(Schema.NullOr(EncryptionStatusWireSchema)),
  initialE2eeSnapshot: Schema.optional(Schema.NullOr(E2eeSecuritySnapshotSchema)),
  disableAutoFetch: Schema.optional(Schema.Boolean)
})
export type EncryptionSecuritySectionProps = typeof EncryptionSecuritySectionProps.Type

export const EncryptionSecuritySectionModel = Schema.Struct({
  fetched: Schema.Boolean,
  fetchedKey: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  liveStatus: Schema.NullOr(EncryptionStatusWireSchema),
  fetchFailed: Schema.Boolean,
  e2eeSnapshot: Schema.NullOr(E2eeSecuritySnapshotSchema),
  localOverrideTier: Schema.NullOr(EncryptionTierSchema),
  busyAction: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  unlockTab: Schema.Literals(["passkey", "recovery", "sas"]),
  recoveryUnlockDraft: Schema.String,
  recoveryModalOpen: Schema.Boolean,
  recoveryModalKey: Schema.NullOr(Schema.String),
  recoveryModalAcknowledged: Schema.Boolean,
  recoveryCopied: Schema.Boolean,
  qrCopied: Schema.Boolean,
  approveModalOpen: Schema.Boolean,
  approveTargetDeviceId: Schema.String,
  approveTargetName: Schema.String,
  approveExpectedSas: Schema.String,
  approveSasInput: Schema.String,
  approveQrInput: Schema.String,
  kmsProviderDraft: Schema.Literals(["gcp_kms", "aws_kms"]),
  kmsUriDraft: Schema.String,
  serviceAccountDraft: Schema.String,
  promoteConsentOpen: Schema.Boolean
})

export const EncryptionSecuritySectionMessage = UiSchema.TaggedEnum({
  AutoFetchTriggered: {},
  ClickedRefresh: {},
  SettledStatusAndDevices: {
    status: Schema.NullOr(EncryptionStatusWireSchema),
    failed: Schema.Boolean,
    snapshot: Schema.NullOr(E2eeSecuritySnapshotSchema)
  },
  ClickedEnablePqSync: {},
  SettledEnablePqSync: {
    ok: Schema.Boolean,
    prfBound: Schema.Boolean,
    recoveryKeyFormatted: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(E2eeSecuritySnapshotSchema),
    message: Schema.NullOr(Schema.String)
  },
  ClickedOpenRecoveryModal: {},
  SettledExportRecoveryKit: {
    ok: Schema.Boolean,
    recoveryKeyFormatted: Schema.NullOr(Schema.String),
    message: Schema.NullOr(Schema.String)
  },
  ClosedRecoveryModal: {},
  ToggledRecoveryAck: { checked: Schema.Boolean },
  ClickedCopyRecoveryKey: {},
  ClickedDownloadRecoveryKey: {},
  SelectedUnlockTab: { tab: Schema.Literals(["passkey", "recovery", "sas"]) },
  ChangedRecoveryUnlockDraft: { value: Schema.String },
  ClickedUnlockWithPasskey: {},
  ClickedUnlockWithRecovery: {},
  SettledDeviceUnlock: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(E2eeSecuritySnapshotSchema),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  ClickedRequestSasApproval: {},
  SettledRequestSasApproval: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(E2eeSecuritySnapshotSchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedCopyPendingQr: {},
  ClickedCompleteSasApproval: {},
  ClickedRefreshDevices: {},
  OpenedApproveDeviceModal: {
    deviceId: Schema.String,
    name: Schema.String,
    sasCode: Schema.String
  },
  OpenedQrScannerModal: {},
  ClosedApproveDeviceModal: {},
  ChangedApproveSasInput: { value: Schema.String },
  ChangedApproveQrInput: { value: Schema.String },
  ClickedConfirmApproveDevice: {},
  SettledApproveDevice: {
    ok: Schema.Boolean,
    approvedDeviceId: Schema.NullOr(Schema.String),
    verifiedSasCode: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(E2eeSecuritySnapshotSchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedRemoveDevice: { deviceId: Schema.String },
  SettledRemoveDevice: {
    ok: Schema.Boolean,
    newEpoch: Schema.NullOr(Schema.Number),
    snapshot: Schema.NullOr(E2eeSecuritySnapshotSchema),
    error: Schema.NullOr(Schema.String)
  },
  PickedKmsProvider: { provider: Schema.Literals(["gcp_kms", "aws_kms"]) },
  ChangedKmsUri: { value: Schema.String },
  ChangedServiceAccount: { value: Schema.String },
  ClickedActivateCmek: {},
  SettledActivateCmek: {
    ok: Schema.Boolean,
    cmkKeyId: Schema.NullOr(Schema.String),
    keyEpoch: Schema.NullOr(Schema.Number),
    status: Schema.NullOr(EncryptionStatusWireSchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedEvictCmek: {},
  SettledEvictCmek: {
    ok: Schema.Boolean,
    evictedCount: Schema.Number,
    status: Schema.NullOr(EncryptionStatusWireSchema),
    error: Schema.NullOr(Schema.String)
  },
  OpenedPromoteConsent: {},
  ClosedPromoteConsent: {},
  ConfirmedPromoteToCloud: {}
})
export type EncryptionSecuritySectionMessage = typeof EncryptionSecuritySectionMessage.Type

export interface ResolvedEncryptionDisplay {
  readonly tier: EncryptionTier
  readonly cmekEnabled: boolean
  readonly cmekKeyId?: string | undefined
  readonly attestationLabel?: string | undefined
  readonly activeKeyEpoch: number | null
  readonly custodySummary: string
}

export const resolveEncryptionTierFromMode = (
  modeState?: ModeState | null | undefined,
  options?: { readonly signedIn?: boolean | undefined; readonly isDesktop?: boolean | undefined }
): EncryptionTier => {
  if (modeState) {
    if (
      modeState.track === "local" ||
      modeState.egressPolicy === "strict_local" ||
      modeState.offlineForced
    ) {
      return "e2ee_pq"
    }
    return "pro_cloud_cmek"
  }
  if (options?.signedIn === false) {
    return "e2ee_pq"
  }
  return "pro_cloud_cmek"
}

const formatKmsProviderLabel = (provider: string | undefined, cloudConfigured: boolean): string => {
  switch (provider) {
    case "gcp_kms":
      return cloudConfigured ? "GCP Cloud KMS (HSM)" : "GCP Cloud KMS"
    case "aws_kms":
      return "AWS KMS"
    case "local_dev":
      return "Local Dev KMS"
    default:
      return cloudConfigured ? "Cloud KMS" : "Managed Cloud KMS"
  }
}

export const resolveActiveEncryptionDisplay = (input: {
  readonly status?: EncryptionStatusWire | null | undefined
  readonly modeState?: ModeState | null | undefined
  readonly overrideTier?: EncryptionTier | null | undefined
  readonly e2eeEpoch?: number | null | undefined
  readonly signedIn?: boolean | undefined
  readonly isDesktop?: boolean | undefined
}): ResolvedEncryptionDisplay => {
  const status = input.status ?? null
  let tier: EncryptionTier
  if (input.overrideTier) {
    tier = normalizeEncryptionTier(input.overrideTier)
  } else if (status?.encryptionTier) {
    tier = normalizeEncryptionTier(status.encryptionTier)
  } else if (status?.teeAttested === true) {
    tier = "pro_tee"
  } else if (input.modeState) {
    tier = resolveEncryptionTierFromMode(input.modeState, {
      signedIn: input.signedIn,
      isDesktop: input.isDesktop
    })
  } else if (status && (status.cloudKmsConfigured || status.teamCmkActive || status.kmsProvider)) {
    tier = "pro_cloud_cmek"
  } else {
    tier = resolveEncryptionTierFromMode(null, {
      signedIn: input.signedIn,
      isDesktop: input.isDesktop
    })
  }

  const cmekKeyId =
    typeof status?.teamCmkKeyId === "string" && status.teamCmkKeyId.trim().length > 0
      ? status.teamCmkKeyId.trim()
      : undefined
  const cmekEnabled =
    tier === "pro_cloud_cmek" && (status?.teamCmkActive === true || cmekKeyId !== undefined)
  const attestationLabel =
    tier === "pro_tee" &&
    typeof status?.attestationLabel === "string" &&
    status.attestationLabel.trim().length > 0
      ? status.attestationLabel.trim()
      : undefined
  const activeKeyEpoch =
    tier === "e2ee_pq" && typeof input.e2eeEpoch === "number" && input.e2eeEpoch >= 1
      ? input.e2eeEpoch
      : typeof status?.activeKeyEpoch === "number" && Number.isFinite(status.activeKeyEpoch)
        ? status.activeKeyEpoch
        : null

  let custodySummary: string
  if (tier === "e2ee_pq") {
    custodySummary =
      activeKeyEpoch !== null
        ? `On-device hardware key · OA3E (Epoch ${activeKeyEpoch})`
        : "On-device hardware key · OA3E hybrid post-quantum"
  } else if (tier === "pro_tee") {
    const enclave = attestationLabel ?? "Verified Enclave"
    custodySummary =
      activeKeyEpoch !== null
        ? `${enclave} · PQ-attested session (Epoch ${activeKeyEpoch})`
        : `${enclave} · PQ-attested confidential enclave`
  } else {
    const kmsLabel = formatKmsProviderLabel(
      status?.kmsProvider,
      status?.cloudKmsConfigured === true
    )
    const parts: Array<string> = [kmsLabel]
    if (cmekEnabled) {
      parts.push(cmekKeyId ? `CMEK BYOK (${cmekKeyId})` : "CMEK BYOK")
    }
    if (activeKeyEpoch !== null) {
      parts.push(`Epoch ${activeKeyEpoch}`)
    }
    custodySummary = parts.join(" · ")
  }

  return {
    tier,
    cmekEnabled,
    cmekKeyId,
    attestationLabel,
    activeKeyEpoch,
    custodySummary
  }
}

const isUnmockedHappyDomFetch = (): boolean => {
  if (typeof navigator === "undefined" || !navigator.userAgent.includes("HappyDOM")) {
    return false
  }
  if (typeof fetch !== "function") return true
  const src = Function.prototype.toString.call(fetch)
  return src.includes("[native code]") || src.includes("happy-dom") || src.includes("Fetch")
}

export const fetchEncryptionStatusHttp = async (
  teamId?: string | null | undefined
): Promise<{ readonly status: EncryptionStatusWire | null; readonly failed: boolean }> => {
  if (typeof fetch !== "function" || isUnmockedHappyDomFetch()) {
    return { status: null, failed: false }
  }
  const cleanTeam = typeof teamId === "string" ? teamId.trim() : ""
  const url =
    cleanTeam.length > 0
      ? `/api/encryption/status?teamId=${encodeURIComponent(cleanTeam)}`
      : "/api/encryption/status"
  const controller = typeof AbortController === "function" ? new AbortController() : null
  const timer =
    controller !== null
      ? setTimeout(() => {
          controller.abort()
        }, 5000)
      : null
  try {
    const res = await fetch(url, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {})
    })
    if (!res.ok) {
      return { status: null, failed: true }
    }
    const raw: unknown = await res.json()
    const decoded = Schema.decodeUnknownSync(EncryptionStatusWireSchema)(raw)
    return { status: decoded, failed: false }
  } catch {
    return { status: null, failed: true }
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}

export const copyTextToClipboardSafe = (text: string): void => {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined)
    }
  } catch {
    // ignore clipboard permission blocks in headless environments
  }
}

export const downloadTextFileSafe = (filename: string, contents: string): void => {
  try {
    if (typeof document === "undefined" || typeof Blob === "undefined") return
    const blob = new Blob([contents], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  } catch {
    // ignore download errors in headless test environments
  }
}

export const FetchStatusAndDevicesCommand = Command.make(
  "openagents/FetchEncryptionStatusAndDevices",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean,
      includeStatus: Schema.Boolean
    },
    mode: "switch"
  },
  ({ teamId, accountId, signedIn, isDesktop, includeStatus }) =>
    Effect.promise(async () => {
      const [statusOut, snapshot] = await Promise.all([
        includeStatus
          ? fetchEncryptionStatusHttp(teamId)
          : Promise.resolve({ status: null, failed: false }),
        loadE2eeSecuritySnapshot({ accountId, signedIn, isDesktop }).catch(
          () => null as E2eeSecuritySnapshot | null
        )
      ])
      return EncryptionSecuritySectionMessage.SettledStatusAndDevices({
        status: statusOut.status,
        failed: statusOut.failed,
        snapshot
      })
    })
)

export const EnablePqSyncCommand = Command.make(
  "openagents/EnableEndToEndPqSync",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      userEmail: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean
    },
    mode: "switch"
  },
  ({ accountId, userEmail, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      const res = await enableEndToEndPqSync({ accountId, userEmail, signedIn, isDesktop })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledEnablePqSync({
          ok: true,
          prfBound: res.prfBound,
          recoveryKeyFormatted: res.recoveryKeyFormatted,
          snapshot: res.snapshot,
          message: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledEnablePqSync({
        ok: false,
        prfBound: false,
        recoveryKeyFormatted: null,
        snapshot: null,
        message: res.message
      })
    })
)

export const ExportRecoveryKitCommand = Command.make(
  "openagents/ExportE2eeRecoveryKit",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      const res = await generateAndUploadRecoveryKit({ accountId, signedIn, isDesktop })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledExportRecoveryKit({
          ok: true,
          recoveryKeyFormatted: res.recoveryKeyFormatted,
          message: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledExportRecoveryKit({
        ok: false,
        recoveryKeyFormatted: null,
        message: res.message
      })
    })
)

export const UnlockWithPasskeyCommand = Command.make(
  "openagents/UnlockDeviceWithPasskeyPrf",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      const res = await unlockThisDeviceWithPasskeyPrf({ accountId, signedIn, isDesktop })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledDeviceUnlock({
          ok: true,
          snapshot: res.snapshot,
          notice: `Unlocked via Passkey PRF (Epoch ${res.epoch}).`,
          error: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledDeviceUnlock({
        ok: false,
        snapshot: null,
        notice: null,
        error: res.message
      })
    })
)

export const UnlockWithRecoveryCommand = Command.make(
  "openagents/UnlockDeviceWithRecoveryKit",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean,
      recoveryKeyInput: Schema.String
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop, recoveryKeyInput }) =>
    Effect.promise(async () => {
      const res = await unlockThisDeviceWithRecoveryKit({
        accountId,
        signedIn,
        isDesktop,
        recoveryKeyInput
      })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledDeviceUnlock({
          ok: true,
          snapshot: res.snapshot,
          notice: `Unlocked with Recovery Kit (Epoch ${res.epoch}).`,
          error: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledDeviceUnlock({
        ok: false,
        snapshot: null,
        notice: null,
        error: res.message
      })
    })
)

export const RequestSasApprovalCommand = Command.make(
  "openagents/RequestSasDeviceApproval",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      const res = await requestSasApprovalForThisDevice({ accountId, signedIn, isDesktop })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledRequestSasApproval({
          ok: true,
          snapshot: res.snapshot,
          error: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledRequestSasApproval({
        ok: false,
        snapshot: null,
        error: res.message
      })
    })
)

export const CompleteSasApprovalCommand = Command.make(
  "openagents/CompleteSasDeviceApproval",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop }) =>
    Effect.promise(async () => {
      const res = await completeSasApprovalForThisDevice({ accountId, signedIn, isDesktop })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledDeviceUnlock({
          ok: true,
          snapshot: res.snapshot,
          notice: `Verified SAS and unlocked Epoch ${res.epoch}.`,
          error: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledDeviceUnlock({
        ok: false,
        snapshot: null,
        notice: null,
        error: res.message
      })
    })
)

export const ApproveDeviceCommand = Command.make(
  "openagents/ApprovePendingSyncedDevice",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean,
      targetDeviceId: Schema.String,
      expectedSasCode: Schema.String,
      qrString: Schema.String
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop, targetDeviceId, expectedSasCode, qrString }) =>
    Effect.promise(async () => {
      const res = await approvePendingSyncedDevice({
        accountId,
        signedIn,
        isDesktop,
        targetDeviceId,
        expectedSasCode,
        qrString
      })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledApproveDevice({
          ok: true,
          approvedDeviceId: res.approvedDeviceId,
          verifiedSasCode: res.verifiedSasCode,
          snapshot: res.snapshot,
          error: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledApproveDevice({
        ok: false,
        approvedDeviceId: null,
        verifiedSasCode: null,
        snapshot: null,
        error: res.message
      })
    })
)

export const RemoveDeviceCommand = Command.make(
  "openagents/RemoveSyncedDeviceAndRotateEpoch",
  {
    args: {
      accountId: Schema.NullOr(Schema.String),
      signedIn: Schema.Boolean,
      isDesktop: Schema.Boolean,
      targetDeviceId: Schema.String
    },
    mode: "switch"
  },
  ({ accountId, signedIn, isDesktop, targetDeviceId }) =>
    Effect.promise(async () => {
      const res = await removeSyncedDeviceAndRotateEpoch({
        accountId,
        signedIn,
        isDesktop,
        targetDeviceId
      })
      if (res.ok) {
        return EncryptionSecuritySectionMessage.SettledRemoveDevice({
          ok: true,
          newEpoch: res.newEpoch,
          snapshot: res.snapshot,
          error: null
        })
      }
      return EncryptionSecuritySectionMessage.SettledRemoveDevice({
        ok: false,
        newEpoch: null,
        snapshot: null,
        error: res.message
      })
    })
)

export const ActivateTeamCmekCommand = Command.make(
  "openagents/ActivateTeamCmek",
  {
    args: {
      teamId: Schema.String,
      kmsProvider: Schema.Literals(["gcp_kms", "aws_kms"]),
      kmsKeyResource: Schema.String,
      serviceAccountEmail: Schema.String
    },
    mode: "switch"
  },
  ({ teamId, kmsProvider, kmsKeyResource, serviceAccountEmail }) =>
    Effect.promise(async () => {
      const res = await registerTeamCmekHttp({
        teamId,
        kmsProvider,
        kmsKeyResource,
        serviceAccountEmail
      })
      if (!res.ok) {
        return EncryptionSecuritySectionMessage.SettledActivateCmek({
          ok: false,
          cmkKeyId: null,
          keyEpoch: null,
          status: null,
          error: res.message
        })
      }
      const statusOut = await fetchEncryptionStatusHttp(teamId)
      return EncryptionSecuritySectionMessage.SettledActivateCmek({
        ok: true,
        cmkKeyId: res.result.cmkKeyId,
        keyEpoch: res.result.keyEpoch,
        status: statusOut.status ?? {
          kmsProvider: res.result.kmsProvider,
          cloudKmsConfigured: true,
          activeKeyEpoch: res.result.keyEpoch,
          teamCmkActive: true,
          teamCmkKeyId: res.result.cmkKeyId,
          teamCmkStatus: res.result.status
        },
        error: null
      })
    })
)

export const EvictTeamCmekCommand = Command.make(
  "openagents/EvictTeamCmekCache",
  {
    args: {
      teamId: Schema.String
    },
    mode: "switch"
  },
  ({ teamId }) =>
    Effect.promise(async () => {
      const res = await evictTeamCmekCacheHttp(teamId)
      if (!res.ok) {
        return EncryptionSecuritySectionMessage.SettledEvictCmek({
          ok: false,
          evictedCount: 0,
          status: null,
          error: res.message
        })
      }
      const statusOut = await fetchEncryptionStatusHttp(teamId)
      return EncryptionSecuritySectionMessage.SettledEvictCmek({
        ok: true,
        evictedCount: res.result.evictedCount,
        status: statusOut.status,
        error: null
      })
    })
)

export const computeEncryptionFetchKey = (props: EncryptionSecuritySectionProps): string =>
  `${props.signedIn === true ? "1" : "0"}:${(props.teamId ?? "").trim()}:${(props.accountId ?? "").trim()}`

export const autoFetchEncryptionStatusSubscription = (targetKey: string) =>
  Subscription.make(
    `openagents/EncryptionStatusAutoFetch:${targetKey}`,
    Stream.callback<EncryptionSecuritySectionMessage>((queue) =>
      Effect.sync(() => {
        Queue.offerUnsafe(queue, EncryptionSecuritySectionMessage.AutoFetchTriggered())
      })
    )
  )
