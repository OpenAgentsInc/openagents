import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  EncryptionTierSchema,
  ModeStateSchema,
  normalizeEncryptionTier,
  type EncryptionTier,
  type ModeState
} from "@openagentsinc/shared/mode.ts"
import { EncryptionTierBadge } from "@openagentsinc/ui/ai"
import { Button } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"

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

export const EncryptionSecuritySectionProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  modeState: Schema.optional(Schema.NullOr(ModeStateSchema)),
  overrideTier: Schema.optional(Schema.NullOr(EncryptionTierSchema)),
  initialStatus: Schema.optional(Schema.NullOr(EncryptionStatusWireSchema)),
  disableAutoFetch: Schema.optional(Schema.Boolean)
})
export type EncryptionSecuritySectionProps = typeof EncryptionSecuritySectionProps.Type

const EncryptionSecuritySectionModel = Schema.Struct({
  fetched: Schema.Boolean,
  loading: Schema.Boolean,
  liveStatus: Schema.NullOr(EncryptionStatusWireSchema),
  fetchFailed: Schema.Boolean
})

const EncryptionSecuritySectionMessage = UiSchema.TaggedEnum({
  AutoFetchTriggered: {},
  ClickedRefresh: {},
  SettledStatus: {
    status: Schema.NullOr(EncryptionStatusWireSchema),
    failed: Schema.Boolean
  }
})
type EncryptionSecuritySectionMessage = typeof EncryptionSecuritySectionMessage.Type

export interface ResolvedEncryptionDisplay {
  readonly tier: EncryptionTier
  readonly cmekEnabled: boolean
  readonly cmekKeyId?: string | undefined
  readonly attestationLabel?: string | undefined
  readonly activeKeyEpoch: number | null
  readonly custodySummary: string
}

/**
 * Pure fallback encryption tier resolution from Two-Track `ModeState`:
 * - Local track, strict_local egress, or forced offline -> `e2ee_pq`
 * - Pro Cloud track -> `pro_cloud_cmek`
 */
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

/**
 * Resolves the truthful active encryption tier & custody metadata from live
 * `GET /api/encryption/status` data with safe fallback to `ModeState`.
 */
export const resolveActiveEncryptionDisplay = (input: {
  readonly status?: EncryptionStatusWire | null | undefined
  readonly modeState?: ModeState | null | undefined
  readonly overrideTier?: EncryptionTier | null | undefined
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
    typeof status?.activeKeyEpoch === "number" && Number.isFinite(status.activeKeyEpoch)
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

const fetchEncryptionStatusHttp = async (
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

const FetchEncryptionStatusCommand = Command.make(
  "openagents/FetchEncryptionStatus",
  {
    args: {
      teamId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ teamId }) =>
    Effect.promise(async () => {
      const outcome = await fetchEncryptionStatusHttp(teamId)
      return EncryptionSecuritySectionMessage.SettledStatus(outcome)
    })
)

const autoFetchEncryptionStatusSubscription = Subscription.make(
  "openagents/EncryptionStatusAutoFetch",
  Stream.callback<EncryptionSecuritySectionMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, EncryptionSecuritySectionMessage.AutoFetchTriggered())
    })
  )
)

/**
 * Truthful Workspace Encryption & Security panel (`RFC-001` §2.3).
 * Fetches live KMS/CMEK status from `GET /api/encryption/status` when signed in,
 * with safe fallback to `ModeState` (`e2ee_pq` vs `pro_cloud_cmek`), and renders
 * the canonical `@openagentsinc/ui` `EncryptionTierBadge`.
 */
export const EncryptionSecuritySection = Html.component({
  name: "EncryptionSecuritySection",
  props: EncryptionSecuritySectionProps,
  model: EncryptionSecuritySectionModel,
  message: EncryptionSecuritySectionMessage,
  restore: (model) => ({
    ...model,
    fetched: false,
    loading: false,
    fetchFailed: false
  })
}).make({
  init: () => ({
    fetched: false,
    loading: false,
    liveStatus: null,
    fetchFailed: false
  }),
  subscriptions: ({ model, props }) => {
    const shouldAutoFetch =
      typeof window !== "undefined" &&
      props.signedIn === true &&
      props.disableAutoFetch !== true &&
      props.initialStatus == null &&
      !model.fetched
    return shouldAutoFetch ? [autoFetchEncryptionStatusSubscription] : []
  },
  update: {
    AutoFetchTriggered: ($) => {
      if ($.model.fetched || $.model.loading) return $.model
      return $.evolve({
        fetched: true,
        loading: true,
        fetchFailed: false
      }).run(
        FetchEncryptionStatusCommand.make({
          teamId: $.props.teamId ?? null
        })
      )
    },

    ClickedRefresh: ($) => {
      if ($.model.loading) return $.model
      return $.evolve({
        fetched: true,
        loading: true,
        fetchFailed: false
      }).run(
        FetchEncryptionStatusCommand.make({
          teamId: $.props.teamId ?? null
        })
      )
    },

    SettledStatus: ($, { status, failed }) =>
      $.evolve({
        loading: false,
        liveStatus: status ?? $.model.liveStatus,
        fetchFailed: failed
      })
  },
  view: (h, model) => {
    const props = h.props
    const effectiveStatus = model.liveStatus ?? props.initialStatus ?? null
    const resolved = resolveActiveEncryptionDisplay({
      status: effectiveStatus,
      modeState: props.modeState ?? null,
      overrideTier: props.overrideTier ?? null,
      signedIn: props.signedIn,
      isDesktop: props.isDesktop
    })

    return SettingsSection(h, {
      key: "encryption-security",
      title: "Encryption",
      testId: "encryption-security-section",
      rows: [
        SettingsRow(h, {
          key: "encryption-active-tier",
          testId: "encryption-active-tier-row",
          icon: resolved.tier === "e2ee_pq" ? "lock" : "shield",
          label: "Protection tier",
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
          label: "Key custody",
          hint: {
            id: "encryption-key-custody-hint",
            sentence: "Where active encryption keys are managed and verified."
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
                  attrs: { "data-testid": "encryption-status-refresh-btn" },
                  onClick: EncryptionSecuritySectionMessage.ClickedRefresh(),
                  children: model.loading ? "Checking…" : "Refresh"
                })
              : null
          )
        })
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
        model.fetchFailed && effectiveStatus === null
          ? SettingsNote(h, {
              text: "Showing local workspace encryption tier (live KMS status unavailable).",
              testId: "encryption-status-fallback-note"
            })
          : null
      ]
    })
  }
})
