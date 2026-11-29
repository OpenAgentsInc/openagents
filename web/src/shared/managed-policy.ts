import { Schema } from "effect"

/**
 * Runtime execution mode ceiling ordered from most restrictive (`plan`) to
 * least restrictive (`auto` / full bypass).
 */
export const ManagedRuntimeMode = Schema.Literals(["plan", "ask", "auto"])
export type ManagedRuntimeMode = typeof ManagedRuntimeMode.Type

export const RUNTIME_MODE_RANK: Readonly<Record<ManagedRuntimeMode, number>> = {
  plan: 0,
  ask: 1,
  auto: 2
}

export const ManagedPolicyDocument = Schema.Struct({
  organization: Schema.String,
  supportUrl: Schema.optional(Schema.String),
  maxRuntimeMode: Schema.optional(ManagedRuntimeMode),
  allowedProviders: Schema.optional(Schema.Array(Schema.String)),
  allowedRuntimes: Schema.optional(Schema.Array(Schema.String)),
  allowCustomLocalAcp: Schema.optional(Schema.Boolean),
  allowExternalBrowserSessions: Schema.optional(Schema.Boolean),
  allowedBrowserOrigins: Schema.optional(Schema.Array(Schema.String)),
  disableWebhooks: Schema.optional(Schema.Boolean),
  disablePreviewTunnel: Schema.optional(Schema.Boolean),
  lockedSettings: Schema.optional(Schema.Array(Schema.String))
})
export type ManagedPolicyDocument = typeof ManagedPolicyDocument.Type
export const ManagedPolicyConfig = ManagedPolicyDocument
export type ManagedPolicyConfig = ManagedPolicyDocument

export const ManagedPolicySummary = Schema.Struct({
  managed: Schema.Boolean,
  source: Schema.String,
  organization: Schema.NullOr(Schema.String),
  fingerprint: Schema.NullOr(Schema.String),
  supportUrl: Schema.optional(Schema.String),
  maxRuntimeMode: Schema.NullOr(ManagedRuntimeMode),
  allowedProviders: Schema.NullOr(Schema.Array(Schema.String)),
  allowedRuntimes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  allowCustomLocalAcp: Schema.optional(Schema.Boolean),
  allowExternalBrowserSessions: Schema.optional(Schema.Boolean),
  allowedBrowserOrigins: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  disableWebhooks: Schema.Boolean,
  disablePreviewTunnel: Schema.Boolean,
  lockedSettings: Schema.Array(Schema.String)
})
export type ManagedPolicySummary = typeof ManagedPolicySummary.Type

export const UNMANAGED_POLICY_SUMMARY: ManagedPolicySummary = {
  managed: false,
  source: "unmanaged",
  organization: null,
  fingerprint: null,
  maxRuntimeMode: null,
  allowedProviders: null,
  allowedRuntimes: null,
  allowCustomLocalAcp: true,
  allowExternalBrowserSessions: true,
  allowedBrowserOrigins: null,
  disableWebhooks: false,
  disablePreviewTunnel: false,
  lockedSettings: []
}

/**
 * Clamps a requested runtime execution mode to the enterprise policy ceiling.
 * If no `maxRuntimeMode` is configured, returns `requested` unchanged.
 */
export const clampRuntimeModeToPolicy = (
  requested: ManagedRuntimeMode,
  maxRuntimeMode: ManagedRuntimeMode | null | undefined
): ManagedRuntimeMode => {
  if (!maxRuntimeMode) return requested
  return RUNTIME_MODE_RANK[requested] <= RUNTIME_MODE_RANK[maxRuntimeMode]
    ? requested
    : maxRuntimeMode
}

export const isRuntimeModeAllowedByPolicy = (
  requested: ManagedRuntimeMode,
  maxRuntimeMode: ManagedRuntimeMode | null | undefined
): boolean => {
  if (!maxRuntimeMode) return true
  return RUNTIME_MODE_RANK[requested] <= RUNTIME_MODE_RANK[maxRuntimeMode]
}

export const isProviderAllowedByPolicy = (
  provider: string,
  allowedProviders: ReadonlyArray<string> | null | undefined
): boolean => {
  if (!allowedProviders) return true
  const normalized = provider.trim().toLowerCase()
  return allowedProviders.some((p) => p.trim().toLowerCase() === normalized)
}

export const isSettingLockedByPolicy = (
  settingPath: string,
  lockedSettings: ReadonlyArray<string> | null | undefined
): boolean => {
  if (!lockedSettings || lockedSettings.length === 0) return false
  const target = settingPath.trim()
  return lockedSettings.some(
    (entry) => entry === target || target.startsWith(`${entry}.`)
  )
}

export interface ManagedRuntimePolicyConfigLike {
  readonly organization?: string | null | undefined
  readonly allowedRuntimes?: ReadonlyArray<string> | null | undefined
  readonly allowCustomLocalAcp?: boolean | undefined
}

export interface ManagedRuntimePolicySpec {
  readonly runtimeId?: string | undefined
  readonly registryAgentId?: string | undefined
  readonly kind: string
  readonly provider?: string | undefined
}

export type RuntimePolicyCheckResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false
      readonly code: "custom_local_acp_blocked" | "runtime_not_allowed"
      readonly reason: string
    }

const matchesRuntimePolicyEntry = (
  rawEntry: string,
  spec: ManagedRuntimePolicySpec
): boolean => {
  const entry = rawEntry.trim().toLowerCase()
  if (entry.length === 0) return false
  if (entry === "*") return true

  const kind = spec.kind.trim().toLowerCase()
  const runtimeId = spec.runtimeId?.trim().toLowerCase() ?? ""
  const registryAgentId = spec.registryAgentId?.trim().toLowerCase() ?? ""
  const provider = spec.provider?.trim().toLowerCase() ?? ""

  if (entry === kind) return true
  if (runtimeId.length > 0 && entry === runtimeId) return true
  if (registryAgentId.length > 0 && entry === registryAgentId) return true
  if (provider.length > 0 && entry === provider) return true

  // Support scoped patterns like `acp_registry:*`, `acp_registry:devin`, `native:*`, `native:openagents`
  if (entry.endsWith(":*")) {
    const prefix = entry.slice(0, -2)
    return prefix === kind || (runtimeId.length > 0 && runtimeId.startsWith(`${prefix}:`))
  }
  const colon = entry.indexOf(":")
  if (colon > 0) {
    const entryKind = entry.slice(0, colon)
    const entryTarget = entry.slice(colon + 1)
    if (entryKind === kind) {
      return (
        (registryAgentId.length > 0 && entryTarget === registryAgentId) ||
        (runtimeId.length > 0 && entryTarget === runtimeId) ||
        (provider.length > 0 && entryTarget === provider)
      )
    }
  }
  return false
}

export const evaluateRuntimePolicy = (
  policy: ManagedRuntimePolicyConfigLike | null | undefined,
  runtimeSpec: ManagedRuntimePolicySpec
): RuntimePolicyCheckResult => {
  if (!policy) return { allowed: true }
  const orgLabel = policy.organization?.trim() || "organization"

  if (
    runtimeSpec.kind.trim().toLowerCase() === "acp_local" &&
    policy.allowCustomLocalAcp === false
  ) {
    return {
      allowed: false,
      code: "custom_local_acp_blocked",
      reason: `Custom local ACP runtimes are disabled by ${orgLabel} policy.`
    }
  }

  const allowlist = policy.allowedRuntimes
  if (allowlist && allowlist.length > 0) {
    const matched = allowlist.some((entry) => matchesRuntimePolicyEntry(entry, runtimeSpec))
    if (!matched) {
      const label =
        runtimeSpec.registryAgentId || runtimeSpec.runtimeId || runtimeSpec.kind
      return {
        allowed: false,
        code: "runtime_not_allowed",
        reason: `Runtime '${label}' (${runtimeSpec.kind}) is not allowed by ${orgLabel} policy.`
      }
    }
  }

  return { allowed: true }
}

export const isRuntimeAllowedByPolicy = (
  policy: ManagedRuntimePolicyConfigLike | null | undefined,
  runtimeSpec: ManagedRuntimePolicySpec
): boolean => evaluateRuntimePolicy(policy, runtimeSpec).allowed

export const assertRuntimeAllowedByPolicy = (
  policy: ManagedRuntimePolicyConfigLike | null | undefined,
  runtimeSpec: ManagedRuntimePolicySpec
): void => {
  const verdict = evaluateRuntimePolicy(policy, runtimeSpec)
  if (!verdict.allowed) {
    throw new Error(verdict.reason)
  }
}
