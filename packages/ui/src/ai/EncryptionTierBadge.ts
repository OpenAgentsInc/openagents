import type { Html } from "effect/ui/html"
import type { EncryptionTier } from "@openagentsinc/shared/mode.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon, type IconName } from "../Icon.ts"
import type { BadgeColor, BadgeSize } from "../types.ts"

export interface EncryptionTierMeta {
  readonly tier: EncryptionTier
  readonly label: string
  readonly shortLabel: string
  readonly icon: IconName
  readonly color: BadgeColor
  readonly tooltip: string
  readonly details: ReadonlyArray<string>
}

export const ENCRYPTION_TIER_META: Readonly<Record<EncryptionTier, EncryptionTierMeta>> = {
  e2ee_pq: {
    tier: "e2ee_pq",
    label: "End-to-End Post-Quantum Encrypted",
    shortLabel: "E2EE · PQ",
    icon: "lock",
    color: "success",
    tooltip:
      "End-to-End Post-Quantum Encrypted (OA3E X25519+ML-KEM-768): zero server plaintext, encrypted local FTS5 search, and opaque wake push notifications.",
    details: [
      "Zero server plaintext — sealed on your device before sync with OA3E hybrid post-quantum encryption.",
      "Search runs locally against your hardware-encrypted FTS5 index.",
      "Push notifications send opaque wake signals only; previews decrypt on-device."
    ]
  },
  pro_cloud_cmek: {
    tier: "pro_cloud_cmek",
    label: "Cloud-Processed (KMS Encrypted at Rest)",
    shortLabel: "Cloud · KMS",
    icon: "shield",
    color: "secondary",
    tooltip:
      "Cloud-Processed (KMS Encrypted at Rest): server executes managed cloud agents, sandboxes, or integrations with Cloud KMS / Enterprise CMEK envelope encryption.",
    details: [
      "Cloud compute processes prompts and tool output on OpenAgents managed infrastructure.",
      "Stored data is envelope-encrypted at rest with GCP Cloud KMS HSM keys (and optional BYOK CMEK)."
    ]
  },
  pro_tee: {
    tier: "pro_tee",
    label: "Confidential Compute (Hardware-Attested)",
    shortLabel: "Attested TEE",
    icon: "check-circle",
    color: "info",
    tooltip:
      "Confidential Compute (Hardware-Attested): executed inside a verified hardware enclave (Intel TDX / AMD SEV-SNP / NVIDIA CC) with PQ-bound attestation.",
    details: [
      "Runs inside a hardware-attested confidential enclave verified before key release.",
      "Ephemeral session keys are bound to the enclave's post-quantum attestation quote."
    ]
  }
}

export const getEncryptionTierMeta = (
  tier: EncryptionTier,
  options?: { readonly cmekEnabled?: boolean | undefined; readonly cmekKeyId?: string | undefined }
): EncryptionTierMeta => {
  const base = ENCRYPTION_TIER_META[tier]
  if (tier === "pro_cloud_cmek" && (options?.cmekEnabled || (options?.cmekKeyId?.trim().length ?? 0) > 0)) {
    const keyHint = options?.cmekKeyId?.trim()
    return {
      ...base,
      tooltip: keyHint
        ? `${base.tooltip} Enterprise CMEK BYOK active (${keyHint}).`
        : `${base.tooltip} Enterprise CMEK BYOK active.`
    }
  }
  return base
}

export interface EncryptionTierBadgeOptions {
  readonly tier: EncryptionTier
  readonly compact?: boolean | undefined
  readonly size?: BadgeSize | undefined
  readonly cmekEnabled?: boolean | undefined
  readonly cmekKeyId?: string | undefined
  readonly attestationLabel?: string | undefined
  readonly showDetails?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Truthful workspace / thread protection-tier badge (`RFC-001` §2.3).
 * Distinguishes `e2ee_pq`, `pro_cloud_cmek` (with optional CMEK BYOK indicator),
 * and `pro_tee` (hardware-attested enclave) without overstating guarantees.
 */
export const EncryptionTierBadge = <Msg>(
  h: Html.H<Msg>,
  options: EncryptionTierBadgeOptions
) => {
  const meta = getEncryptionTierMeta(options.tier, {
    cmekEnabled: options.cmekEnabled,
    cmekKeyId: options.cmekKeyId
  })
  const hasCmek =
    options.tier === "pro_cloud_cmek" &&
    (options.cmekEnabled === true || (options.cmekKeyId?.trim().length ?? 0) > 0)
  const enclaveLabel =
    options.tier === "pro_tee" ? (options.attestationLabel?.trim() || "Verified Enclave") : null
  const primaryText = options.compact ? meta.shortLabel : meta.label

  const badge = Badge(h, {
    color: meta.color,
    variant: "outline",
    size: options.size ?? "sm",
    pill: true,
    className: options.className,
    attrs: {
      title: meta.tooltip,
      "aria-label": meta.tooltip,
      "data-testid": options.testId ?? `encryption-tier-badge-${options.tier}`,
      "data-encryption-tier": options.tier,
      "data-cmek-byok": hasCmek ? "true" : undefined
    },
    children: [
      Icon(h, { name: meta.icon, size: 14, className: "shrink-0" }),
      h.span.children(primaryText),
      hasCmek
        ? h.span
            .attrs({ "data-testid": "encryption-tier-cmek-indicator" })
            .class("text-tertiary")
            .children("· CMEK BYOK")
        : null,
      enclaveLabel
        ? h.span
            .attrs({ "data-testid": "encryption-tier-enclave-indicator" })
            .class("text-tertiary")
            .children(`· ${enclaveLabel}`)
        : null
    ]
  })

  if (!options.showDetails) {
    return badge
  }

  return h.div
    .attrs({
      "data-testid": `${options.testId ?? `encryption-tier-badge-${options.tier}`}-card`,
      "data-encryption-tier": options.tier
    })
    .class("flex flex-col gap-1.5 rounded-xl border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary")
    .children(
      h.div.class("flex items-center gap-2").children(badge),
      h.ul.class("flex flex-col gap-1 pl-4 text-xs text-secondary").children(
        ...meta.details.map((line, index) => h.li.key(`detail-${index}`).children(line))
      )
    )
}

export interface EncryptionTierConsentModalOptions<Msg> {
  readonly open: boolean
  readonly fromTier: EncryptionTier
  readonly toTier: EncryptionTier
  /** Human-readable target surface triggering promotion (e.g. "Cloud Sandbox", "Slack"). */
  readonly targetSurface: string
  readonly cmekEnabled?: boolean | undefined
  readonly cmekKeyId?: string | undefined
  readonly submitting?: boolean | undefined
  readonly testId?: string | undefined
  readonly onCancel: Msg
  readonly onConfirm: Msg
}

/**
 * Explicit user-consent disclosure card/modal shown before promoting an `e2ee_pq`
 * thread into `pro_cloud_cmek` (e.g., Cloud Sandbox or Slack) or `pro_tee`.
 */
export const EncryptionTierConsentModal = <Msg>(
  h: Html.H<Msg>,
  options: EncryptionTierConsentModalOptions<Msg>
) => {
  if (!options.open) return null

  const fromMeta = getEncryptionTierMeta(options.fromTier)
  const toMeta = getEncryptionTierMeta(options.toTier, {
    cmekEnabled: options.cmekEnabled,
    cmekKeyId: options.cmekKeyId
  })
  const surface = options.targetSurface.trim() || "Cloud Compute"
  const testId = options.testId ?? "encryption-tier-consent-modal"

  return h.section
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": `Confirm encryption tier change for ${surface}`,
      "data-testid": testId,
      "data-from-tier": options.fromTier,
      "data-to-tier": options.toTier
    })
    .class(
      "mx-auto flex w-full max-w-lg flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-4 text-xs text-secondary"
    )
    .children(
      h.div.class("flex items-start justify-between gap-2").children(
        h.div.class("flex items-center gap-2").children(
          Icon(h, { name: "warning", size: 16, className: "shrink-0 text-primary" }),
          h.h3
            .attrs({ "data-testid": `${testId}-title` })
            .class("text-sm font-medium text-primary")
            .children(`Share this encrypted thread with ${surface}?`)
        )
      ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        EncryptionTierBadge(h, {
          tier: options.fromTier,
          compact: true,
          testId: `${testId}-from-badge`
        }),
        Icon(h, { name: "arrow-right", size: 14, className: "text-tertiary" }),
        EncryptionTierBadge(h, {
          tier: options.toTier,
          compact: true,
          cmekEnabled: options.cmekEnabled,
          cmekKeyId: options.cmekKeyId,
          testId: `${testId}-to-badge`
        })
      ),
      h.p.class("text-xs text-secondary").children(
        `Moving from ${fromMeta.label} to ${toMeta.label} allows ${surface} to process the selected context on managed cloud servers.`
      ),
      h.ul.class("flex flex-col gap-1 pl-4 text-xs text-secondary").children(
        h.li.key("c-1").children(
          "Decrypted messages sent to this surface are no longer zero-knowledge end-to-end encrypted."
        ),
        h.li.key("c-2").children(
          options.cmekEnabled || (options.cmekKeyId?.trim().length ?? 0) > 0
            ? "Cloud data remains envelope-encrypted at rest under your Enterprise CMEK key."
            : "Cloud data remains envelope-encrypted at rest with GCP Cloud KMS."
        ),
        h.li.key("c-3").children(
          "Your original local history stays encrypted on-device with your hardware key."
        )
      ),
      h.div.class("flex items-center justify-end gap-2 border-t border-subtle pt-3").children(
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: options.submitting === true,
          attrs: { "data-testid": `${testId}-cancel` },
          onClick: options.onCancel,
          children: "Keep End-to-End Encrypted"
        }),
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: options.submitting === true,
          attrs: { "data-testid": `${testId}-confirm` },
          onClick: options.onConfirm,
          children: options.submitting ? "Updating…" : `Allow ${surface}`
        })
      )
    )
}
