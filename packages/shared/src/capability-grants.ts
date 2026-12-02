import { Schema } from "effect"

/**
 * NIP-CAP Separated Authority Grants (`openagents.grant.v1`), Test-Time Capabilities
 * (`draft -> eval under evaluation grant -> explicit operational admission -> execute`),
 * and signed `NIP-EXT` manifest contracts (`openagents.nip-ext.manifest.v1`).
 *
 * Intentionally excludes all payment / spend / micropayment fields. Every operational
 * authority flag (`reads`, `writes`, `network`, `process`, `delegates`) is modeled and
 * enforced independently per NIP-CAP.
 */

export const CAPABILITY_EFFECT_KINDS = [
  "reads",
  "writes",
  "network",
  "process",
  "delegates"
] as const

export const CapabilityEffectKind = Schema.Literals([
  "reads",
  "writes",
  "network",
  "process",
  "delegates"
])
export type CapabilityEffectKind = typeof CapabilityEffectKind.Type

export const CapabilityEffectScope = Schema.Struct({
  allowedPaths: Schema.optional(Schema.Array(Schema.String)),
  allowedHosts: Schema.optional(Schema.Array(Schema.String)),
  maxCallsPerRun: Schema.optional(Schema.Number)
})
export type CapabilityEffectScope = typeof CapabilityEffectScope.Type

export const CapabilityEffects = Schema.Struct({
  reads: Schema.Boolean,
  writes: Schema.Boolean,
  network: Schema.Boolean,
  process: Schema.Boolean,
  delegates: Schema.Boolean,
  allowedPaths: Schema.optional(Schema.Array(Schema.String)),
  allowedHosts: Schema.optional(Schema.Array(Schema.String)),
  maxCallsPerRun: Schema.optional(Schema.Number)
})
export type CapabilityEffects = typeof CapabilityEffects.Type

export const CapabilityEffectsPatch = Schema.Struct({
  reads: Schema.optional(Schema.Boolean),
  writes: Schema.optional(Schema.Boolean),
  network: Schema.optional(Schema.Boolean),
  process: Schema.optional(Schema.Boolean),
  delegates: Schema.optional(Schema.Boolean),
  allowedPaths: Schema.optional(Schema.Array(Schema.String)),
  allowedHosts: Schema.optional(Schema.Array(Schema.String)),
  maxCallsPerRun: Schema.optional(Schema.Number)
})
export type CapabilityEffectsPatch = typeof CapabilityEffectsPatch.Type

export const CapabilityGrantPurpose = Schema.Literals(["evaluation", "operational"])
export type CapabilityGrantPurpose = typeof CapabilityGrantPurpose.Type

export const CapabilityStatus = Schema.Literals(["draft", "evaluated", "admitted", "revoked"])
export type CapabilityStatus = typeof CapabilityStatus.Type

export const CapabilityImplementationKind = Schema.Literals([
  "declarative_pipeline",
  "sandbox_script"
])
export type CapabilityImplementationKind = typeof CapabilityImplementationKind.Type

export const CapabilityEvalCase = Schema.Struct({
  caseId: Schema.String,
  description: Schema.String,
  kind: Schema.optional(Schema.Literals(["should_fire", "should_not_fire"])),
  input: Schema.Unknown,
  expectedOutput: Schema.optional(Schema.Unknown),
  expectedContains: Schema.optional(Schema.Array(Schema.String)),
  mustNotContain: Schema.optional(Schema.Array(Schema.String)),
  expectedMinItems: Schema.optional(Schema.Number),
  requiredEffects: Schema.optional(Schema.Array(CapabilityEffectKind))
})
export type CapabilityEvalCase = typeof CapabilityEvalCase.Type

export const CapabilityDefinition = Schema.Struct({
  capabilityId: Schema.String,
  version: Schema.String,
  revision: Schema.Number,
  name: Schema.String,
  description: Schema.String,
  inputSchemaJson: Schema.String,
  declaredEffects: CapabilityEffects,
  implementationKind: CapabilityImplementationKind,
  implementationSource: Schema.String,
  evalCases: Schema.Array(CapabilityEvalCase),
  status: CapabilityStatus,
  activeGrantId: Schema.optional(Schema.NullOr(Schema.String)),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type CapabilityDefinition = typeof CapabilityDefinition.Type

export const CapabilityGrantV1 = Schema.Struct({
  schema: Schema.Literal("openagents.grant.v1"),
  grantId: Schema.String,
  issuerAccountId: Schema.String,
  principalId: Schema.String,
  capabilityId: Schema.String,
  capabilityRevision: Schema.optional(Schema.Number),
  purpose: CapabilityGrantPurpose,
  effects: CapabilityEffects,
  scope: CapabilityEffectScope,
  basisEvalRunId: Schema.NullOr(Schema.String),
  expiresAtMs: Schema.Number,
  revokedAtMs: Schema.NullOr(Schema.Number),
  createdAtMs: Schema.Number
})
export type CapabilityGrantV1 = typeof CapabilityGrantV1.Type

export const CapabilityEvalCaseResult = Schema.Struct({
  caseId: Schema.String,
  description: Schema.String,
  passed: Schema.Boolean,
  actualOutput: Schema.Unknown,
  expectedOutput: Schema.optional(Schema.Unknown),
  diff: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  durationMs: Schema.Number
})
export type CapabilityEvalCaseResult = typeof CapabilityEvalCaseResult.Type

export const CapabilityEvalRunRecord = Schema.Struct({
  evalRunId: Schema.String,
  capabilityId: Schema.String,
  capabilityRevision: Schema.Number,
  passed: Schema.Boolean,
  passedCount: Schema.Number,
  totalCount: Schema.Number,
  caseResults: Schema.Array(CapabilityEvalCaseResult),
  grantId: Schema.String,
  ranAtMs: Schema.Number,
  durationMs: Schema.Number
})
export type CapabilityEvalRunRecord = typeof CapabilityEvalRunRecord.Type

export const CapabilityAdmissionRequest = Schema.Struct({
  requestId: Schema.String,
  capabilityId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  version: Schema.String,
  revision: Schema.Number,
  evalRunId: Schema.String,
  evalPassedCount: Schema.Number,
  evalTotalCount: Schema.Number,
  evalRanAtMs: Schema.Number,
  declaredEffects: CapabilityEffects,
  requestedEffects: CapabilityEffects,
  scope: CapabilityEffectScope,
  status: Schema.Literals(["pending", "approved", "rejected"]),
  createdAtMs: Schema.Number
})
export type CapabilityAdmissionRequest = typeof CapabilityAdmissionRequest.Type

export const CapabilityExecutionReceipt = Schema.Struct({
  receiptId: Schema.String,
  capabilityId: Schema.String,
  capabilityVersion: Schema.String,
  capabilityRevision: Schema.Number,
  grantId: Schema.String,
  accountId: Schema.String,
  principalId: Schema.String,
  checkedEffects: Schema.Array(CapabilityEffectKind),
  ok: Schema.Boolean,
  output: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  executedAtMs: Schema.Number,
  durationMs: Schema.Number
})
export type CapabilityExecutionReceipt = typeof CapabilityExecutionReceipt.Type

export const ManifestEvalSummary = Schema.Struct({
  evalRunId: Schema.String,
  passed: Schema.Boolean,
  passedCount: Schema.Number,
  totalCount: Schema.Number,
  ranAtMs: Schema.Number
})
export type ManifestEvalSummary = typeof ManifestEvalSummary.Type

export const SignedCapabilityManifest = Schema.Struct({
  schema: Schema.Literal("openagents.nip-ext.manifest.v1"),
  manifestId: Schema.String,
  capabilityId: Schema.String,
  version: Schema.String,
  name: Schema.String,
  description: Schema.String,
  inputSchemaJson: Schema.String,
  declaredEffects: CapabilityEffects,
  implementationKind: CapabilityImplementationKind,
  implementationSource: Schema.String,
  evalSummary: ManifestEvalSummary,
  contentDigest: Schema.String,
  signatureAlgorithm: Schema.Literals(["hmac-sha256", "ed25519"]),
  signerKeyId: Schema.String,
  publicKeyPem: Schema.optional(Schema.String),
  signature: Schema.String,
  exportedAtMs: Schema.Number,
  scrubbedFields: Schema.Array(Schema.String)
})
export type SignedCapabilityManifest = typeof SignedCapabilityManifest.Type

export const CapabilitySummaryItem = Schema.Struct({
  capability: CapabilityDefinition,
  latestEval: Schema.NullOr(CapabilityEvalRunRecord),
  activeGrant: Schema.NullOr(CapabilityGrantV1),
  pendingAdmission: Schema.NullOr(CapabilityAdmissionRequest),
  receiptCount: Schema.Number
})
export type CapabilitySummaryItem = typeof CapabilitySummaryItem.Type

// ---- Request Payload Schemas (shared by HTTP routes & MCP) ----

export const DraftCapabilityRequest = Schema.Struct({
  capabilityId: Schema.optional(Schema.String),
  name: Schema.String,
  description: Schema.String,
  version: Schema.optional(Schema.String),
  inputSchemaJson: Schema.optional(Schema.String),
  declaredEffects: CapabilityEffectsPatch,
  implementationKind: CapabilityImplementationKind,
  implementationSource: Schema.String,
  evalCases: Schema.Array(CapabilityEvalCase)
})
export type DraftCapabilityRequest = typeof DraftCapabilityRequest.Type

export const RunCapabilityEvalRequest = Schema.Struct({
  timeoutMs: Schema.optional(Schema.Number)
})
export type RunCapabilityEvalRequest = typeof RunCapabilityEvalRequest.Type

export const AdmitCapabilityHttpRequest = Schema.Struct({
  action: Schema.optional(Schema.Literals(["request", "approve", "reject"])),
  requestedEffects: Schema.optional(CapabilityEffectsPatch),
  approvedEffects: Schema.optional(CapabilityEffectsPatch),
  scope: Schema.optional(CapabilityEffectScope),
  ttlMs: Schema.optional(Schema.Number),
  principalId: Schema.optional(Schema.String),
  requestId: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String)
})
export type AdmitCapabilityHttpRequest = typeof AdmitCapabilityHttpRequest.Type

export const ExecuteCapabilityHttpRequest = Schema.Struct({
  input: Schema.Unknown,
  requiredEffects: Schema.optional(Schema.Array(CapabilityEffectKind)),
  targetPath: Schema.optional(Schema.String),
  targetHost: Schema.optional(Schema.String),
  principalId: Schema.optional(Schema.String),
  grantId: Schema.optional(Schema.String)
})
export type ExecuteCapabilityHttpRequest = typeof ExecuteCapabilityHttpRequest.Type

// ---- Pure Effect & Scope Helpers ----

export const CAPABILITY_EFFECT_LABELS: Readonly<
  Record<CapabilityEffectKind, { readonly label: string; readonly summary: string }>
> = {
  reads: {
    label: "reads",
    summary: "Read inputs, workspace documents, or scoped records"
  },
  writes: {
    label: "writes",
    summary: "Create, update, or mutate files or external records"
  },
  network: {
    label: "network",
    summary: "Perform outbound HTTP or API requests to allowed hosts"
  },
  process: {
    label: "process",
    summary: "Invoke local or sandboxed subprocesses"
  },
  delegates: {
    label: "delegates",
    summary: "Delegate work to another agent, capability, or runtime"
  }
}

export const makeEmptyCapabilityEffects = (): CapabilityEffects => ({
  reads: false,
  writes: false,
  network: false,
  process: false,
  delegates: false
})

const dedupeStrings = (values: ReadonlyArray<string> | undefined): Array<string> | undefined => {
  if (values === undefined) return undefined
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const raw of values) {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export const normalizeCapabilityEffects = (
  patch?: CapabilityEffectsPatch | CapabilityEffects | undefined
): CapabilityEffects => {
  const allowedPaths = dedupeStrings(patch?.allowedPaths)
  const allowedHosts = dedupeStrings(patch?.allowedHosts)
  const maxCallsPerRun =
    patch?.maxCallsPerRun !== undefined &&
    Number.isFinite(patch.maxCallsPerRun) &&
    patch.maxCallsPerRun > 0
      ? Math.floor(patch.maxCallsPerRun)
      : undefined
  return {
    reads: patch?.reads === true,
    writes: patch?.writes === true,
    network: patch?.network === true,
    process: patch?.process === true,
    delegates: patch?.delegates === true,
    ...(allowedPaths !== undefined ? { allowedPaths } : {}),
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    ...(maxCallsPerRun !== undefined ? { maxCallsPerRun } : {})
  }
}

export const extractScopeFromEffects = (effects: CapabilityEffects): CapabilityEffectScope => ({
  ...(effects.allowedPaths !== undefined ? { allowedPaths: [...effects.allowedPaths] } : {}),
  ...(effects.allowedHosts !== undefined ? { allowedHosts: [...effects.allowedHosts] } : {}),
  ...(effects.maxCallsPerRun !== undefined ? { maxCallsPerRun: effects.maxCallsPerRun } : {})
})

export const normalizeNormalizedPath = (rawPath: string): string => {
  const unix = rawPath.trim().replaceAll("\\", "/")
  if (unix.length === 0) return ""
  return unix.replace(/\/+/g, "/")
}

const isPathWithinAllowedPrefix = (targetPath: string, allowedPrefix: string): boolean => {
  const normTarget = normalizeNormalizedPath(targetPath)
  const normPrefix = normalizeNormalizedPath(allowedPrefix)
  if (normTarget.length === 0 || normPrefix.length === 0) return false
  if (normTarget.split("/").includes("..")) return false
  const cleanPrefix = normPrefix.endsWith("/") && normPrefix.length > 1
    ? normPrefix.slice(0, -1)
    : normPrefix
  return normTarget === cleanPrefix || normTarget.startsWith(`${cleanPrefix}/`)
}

const isHostAllowed = (targetHost: string, allowedHost: string): boolean => {
  const cleanTarget = targetHost.trim().toLowerCase().replace(/:\d+$/, "")
  const cleanAllowed = allowedHost.trim().toLowerCase().replace(/:\d+$/, "")
  if (cleanTarget.length === 0 || cleanAllowed.length === 0) return false
  if (cleanAllowed.startsWith("*.")) {
    const suffix = cleanAllowed.slice(1)
    return cleanTarget.endsWith(suffix) && cleanTarget.length > suffix.length
  }
  return cleanTarget === cleanAllowed
}

const intersectStringLists = (
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
  matcher: (candidate: string, rule: string) => boolean
): ReadonlyArray<string> | undefined => {
  if (a === undefined && b === undefined) return undefined
  if (a === undefined) return [...b!]
  if (b === undefined) return [...a]
  return a.filter((item) => b.some((rule) => matcher(item, rule)))
}

export const intersectScopes = (
  a?: CapabilityEffectScope | undefined,
  b?: CapabilityEffectScope | undefined
): CapabilityEffectScope => {
  const allowedPaths = intersectStringLists(
    a?.allowedPaths,
    b?.allowedPaths,
    (p, rule) => isPathWithinAllowedPrefix(p, rule) || isPathWithinAllowedPrefix(rule, p)
  )
  const allowedHosts = intersectStringLists(
    a?.allowedHosts,
    b?.allowedHosts,
    (h, rule) => isHostAllowed(h, rule)
  )
  const maxCallsPerRun =
    a?.maxCallsPerRun !== undefined && b?.maxCallsPerRun !== undefined
      ? Math.min(a.maxCallsPerRun, b.maxCallsPerRun)
      : (a?.maxCallsPerRun ?? b?.maxCallsPerRun)
  return {
    ...(allowedPaths !== undefined ? { allowedPaths: [...allowedPaths] } : {}),
    ...(allowedHosts !== undefined ? { allowedHosts: [...allowedHosts] } : {}),
    ...(maxCallsPerRun !== undefined ? { maxCallsPerRun } : {})
  }
}

export const intersectCapabilityEffects = (
  declared: CapabilityEffects,
  granted: CapabilityEffects
): CapabilityEffects => {
  const scope = intersectScopes(
    extractScopeFromEffects(declared),
    extractScopeFromEffects(granted)
  )
  return {
    reads: declared.reads && granted.reads,
    writes: declared.writes && granted.writes,
    network: declared.network && granted.network,
    process: declared.process && granted.process,
    delegates: declared.delegates && granted.delegates,
    ...(scope.allowedPaths !== undefined ? { allowedPaths: [...scope.allowedPaths] } : {}),
    ...(scope.allowedHosts !== undefined ? { allowedHosts: [...scope.allowedHosts] } : {}),
    ...(scope.maxCallsPerRun !== undefined ? { maxCallsPerRun: scope.maxCallsPerRun } : {})
  }
}

export const listEnabledEffects = (effects: CapabilityEffects): ReadonlyArray<CapabilityEffectKind> =>
  CAPABILITY_EFFECT_KINDS.filter((kind) => effects[kind] === true)

export const isEffectEnabled = (
  effects: CapabilityEffects,
  effect: CapabilityEffectKind
): boolean => effects[effect] === true

// ---- Pure NIP-CAP Authority Enforcement Helper ----

export type CapabilityAuthDenialCode =
  | "invalid_grant_schema"
  | "grant_revoked"
  | "grant_expired"
  | "capability_mismatch"
  | "principal_mismatch"
  | "evaluation_grant_forbidden_effect"
  | "effect_not_granted"
  | "effect_not_declared"
  | "scope_path_denied"
  | "scope_host_denied"
  | "scope_call_limit_exceeded"

export interface CapabilityEffectCheckContext {
  readonly declaredEffects?: CapabilityEffects | undefined
  readonly nowMs?: number | undefined
  readonly targetPath?: string | undefined
  readonly targetHost?: string | undefined
  readonly callCount?: number | undefined
  readonly capabilityId?: string | undefined
  readonly principalId?: string | undefined
  /**
   * For `network` checks under an `evaluation` grant, defaults to `true` (fail-closed)
   * so evaluation grants cannot perform operational network mutations.
   */
  readonly isMutation?: boolean | undefined
}

export type CapabilityEffectCheckResult =
  | {
      readonly allowed: true
      readonly effectiveScope: CapabilityEffectScope
    }
  | {
      readonly allowed: false
      readonly code: CapabilityAuthDenialCode
      readonly reason: string
    }

/**
 * Pure NIP-CAP separated authority checker.
 *
 * Enforces:
 *  1. Schema validity (`openagents.grant.v1`), revocation, and expiration.
 *  2. Exact capability and principal binding when provided.
 *  3. Evaluation-grant hard fence: an `"evaluation"` grant NEVER authorizes
 *     `writes`, `process`, `delegates`, or operational `network` mutations.
 *  4. Independent per-effect enforcement (`reads`, `writes`, `network`, `process`,
 *     `delegates`) intersected with the capability definition's declared effects.
 *  5. Scope constraints (`allowedPaths`, `allowedHosts`, `maxCallsPerRun`).
 */
export const checkGrantAuthorizesEffect = (
  grant: CapabilityGrantV1,
  effect: CapabilityEffectKind,
  context?: CapabilityEffectCheckContext | undefined
): CapabilityEffectCheckResult => {
  if (grant.schema !== "openagents.grant.v1") {
    return {
      allowed: false,
      code: "invalid_grant_schema",
      reason: `Unsupported grant schema "${String(grant.schema)}"; expected "openagents.grant.v1".`
    }
  }

  if (grant.revokedAtMs !== null) {
    return {
      allowed: false,
      code: "grant_revoked",
      reason: `Grant "${grant.grantId}" was revoked at ${grant.revokedAtMs}.`
    }
  }

  const nowMs = context?.nowMs ?? Date.now()
  if (nowMs >= grant.expiresAtMs) {
    return {
      allowed: false,
      code: "grant_expired",
      reason: `Grant "${grant.grantId}" expired at ${grant.expiresAtMs} (now=${nowMs}).`
    }
  }

  if (context?.capabilityId !== undefined && context.capabilityId !== grant.capabilityId) {
    return {
      allowed: false,
      code: "capability_mismatch",
      reason: `Grant "${grant.grantId}" is bound to "${grant.capabilityId}", not "${context.capabilityId}".`
    }
  }

  if (context?.principalId !== undefined && context.principalId !== grant.principalId) {
    return {
      allowed: false,
      code: "principal_mismatch",
      reason: `Grant "${grant.grantId}" belongs to principal "${grant.principalId}", not "${context.principalId}".`
    }
  }

  // NIP-CAP evaluation-grant fence: evaluation grants measure candidates in isolation
  // and MUST NOT authorize operational writes, network mutations, process execution, or delegation.
  if (grant.purpose === "evaluation") {
    if (effect === "writes" || effect === "process" || effect === "delegates") {
      return {
        allowed: false,
        code: "evaluation_grant_forbidden_effect",
        reason: `Evaluation grant "${grant.grantId}" strictly refuses "${effect}" authority.`
      }
    }
    if (effect === "network" && context?.isMutation !== false) {
      return {
        allowed: false,
        code: "evaluation_grant_forbidden_effect",
        reason: `Evaluation grant "${grant.grantId}" strictly refuses operational network mutations.`
      }
    }
  }

  if (grant.effects[effect] !== true) {
    return {
      allowed: false,
      code: "effect_not_granted",
      reason: `Grant "${grant.grantId}" (${grant.purpose}) does not authorize effect "${effect}".`
    }
  }

  if (context?.declaredEffects !== undefined && context.declaredEffects[effect] !== true) {
    return {
      allowed: false,
      code: "effect_not_declared",
      reason: `Capability "${grant.capabilityId}" did not declare effect "${effect}"; intersection denies access.`
    }
  }

  const grantCombinedScope = intersectScopes(grant.scope, extractScopeFromEffects(grant.effects))
  const effectiveScope =
    context?.declaredEffects !== undefined
      ? intersectScopes(grantCombinedScope, extractScopeFromEffects(context.declaredEffects))
      : grantCombinedScope

  const callCount = context?.callCount ?? 1
  if (
    effectiveScope.maxCallsPerRun !== undefined &&
    callCount > effectiveScope.maxCallsPerRun
  ) {
    return {
      allowed: false,
      code: "scope_call_limit_exceeded",
      reason: `Call count ${callCount} exceeds maxCallsPerRun (${effectiveScope.maxCallsPerRun}).`
    }
  }

  if (
    (effect === "reads" || effect === "writes") &&
    context?.targetPath !== undefined &&
    effectiveScope.allowedPaths !== undefined
  ) {
    const allowed = effectiveScope.allowedPaths.some((prefix) =>
      isPathWithinAllowedPrefix(context.targetPath!, prefix)
    )
    if (!allowed) {
      return {
        allowed: false,
        code: "scope_path_denied",
        reason: `Path "${context.targetPath}" is outside allowedPaths for grant "${grant.grantId}".`
      }
    }
  }

  if (
    effect === "network" &&
    context?.targetHost !== undefined &&
    effectiveScope.allowedHosts !== undefined
  ) {
    const allowed = effectiveScope.allowedHosts.some((host) =>
      isHostAllowed(context.targetHost!, host)
    )
    if (!allowed) {
      return {
        allowed: false,
        code: "scope_host_denied",
        reason: `Host "${context.targetHost}" is outside allowedHosts for grant "${grant.grantId}".`
      }
    }
  }

  return { allowed: true, effectiveScope }
}

// ---- Canonical JSON Digest & Secret/Local-Path Scrubbing (Isomorphic) ----

/**
 * Deterministic recursive key-sorted canonical JSON serialization
 * (aligned with NIP-EVAL / ATIF canonical digest rules).
 */
export const canonicalizeJson = (value: unknown): string => {
  if (value === null) return "null"
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(rec[k])}`).join(",")}}`
  }
  return "null"
}

export const extractManifestDigestPayload = (
  manifest: Omit<SignedCapabilityManifest, "contentDigest" | "signature" | "signatureAlgorithm" | "signerKeyId" | "publicKeyPem">
) => ({
  schema: manifest.schema,
  manifestId: manifest.manifestId,
  capabilityId: manifest.capabilityId,
  version: manifest.version,
  name: manifest.name,
  description: manifest.description,
  inputSchemaJson: manifest.inputSchemaJson,
  declaredEffects: manifest.declaredEffects,
  implementationKind: manifest.implementationKind,
  implementationSource: manifest.implementationSource,
  evalSummary: manifest.evalSummary,
  exportedAtMs: manifest.exportedAtMs,
  scrubbedFields: manifest.scrubbedFields
})

const MANIFEST_SECRET_PATTERNS: ReadonlyArray<{
  readonly tag: string
  readonly regex: RegExp
  readonly replacement: string
}> = [
  {
    tag: "private_key_pem",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]"
  },
  {
    tag: "api_key_token",
    regex: /\b(?:sk-(?:proj|ant|live|test|svcacct|or)-[A-Za-z0-9._~+/=-]{6,}|sk-[A-Za-z0-9_-]{16,}|lin_api_[A-Za-z0-9_-]{10,}|xai-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{12,}|AKIA[0-9A-Z]{16})\b/g,
    replacement: "[REDACTED_SECRET]"
  },
  {
    tag: "bearer_token",
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
    replacement: "Bearer [REDACTED_SECRET]"
  },
  {
    tag: "jwt_token",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: "[REDACTED_JWT]"
  },
  {
    tag: "onepassword_ref",
    regex: /\bop:\/\/[^\s"'`<>]+/gi,
    replacement: "[REDACTED_SECRET_REF]"
  },
  {
    tag: "inline_credential_assignment",
    regex: /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|private[_-]?key)\b\s*[:=]\s*["']?)([A-Za-z0-9._~+/=-]{8,})(["']?)/gi,
    replacement: "$1[REDACTED_SECRET]$3"
  },
  {
    tag: "local_posix_path",
    regex: /(?:file:\/\/)?(?:\/Users\/[^\s"'`,;)\]}]+|\/home\/[^\s"'`,;)\]}]+|\/private\/(?:var|tmp)\/[^\s"'`,;)\]}]+|\/var\/folders\/[^\s"'`,;)\]}]+|\/tmp\/[^\s"'`,;)\]}]+)/g,
    replacement: "[REDACTED_LOCAL_PATH]"
  },
  {
    tag: "local_windows_path",
    regex: /[A-Za-z]:\\(?:Users|Documents and Settings|Windows)\\[^\s"'`,;)\]}]+/g,
    replacement: "[REDACTED_LOCAL_PATH]"
  }
]

/**
 * Scrubs local credentials, API tokens, private keys, 1Password refs, and
 * machine-specific local filesystem paths before exporting a portable NIP-EXT manifest.
 */
export const scrubManifestText = (
  raw: string,
  fieldLabel: string
): { readonly text: string; readonly scrubbedTags: ReadonlyArray<string> } => {
  let text = raw
  const tags: Array<string> = []
  for (const rule of MANIFEST_SECRET_PATTERNS) {
    rule.regex.lastIndex = 0
    if (rule.regex.test(text)) {
      rule.regex.lastIndex = 0
      text = text.replace(rule.regex, rule.replacement)
      tags.push(`${fieldLabel}:${rule.tag}`)
    }
  }
  return { text, scrubbedTags: tags }
}

/**
 * Checks whether any string still contains unredacted secrets or local machine paths.
 */
export const detectManifestSensitiveLeaks = (text: string): ReadonlyArray<string> => {
  const hits: Array<string> = []
  for (const rule of MANIFEST_SECRET_PATTERNS) {
    rule.regex.lastIndex = 0
    if (rule.regex.test(text)) {
      hits.push(rule.tag)
    }
  }
  return hits
}
