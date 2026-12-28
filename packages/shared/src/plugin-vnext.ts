/**
 * OpenAgents Plugin System vNext (`PLG-01`..`PLG-06`, `#14928`–`#14934`)
 * Canonical Shared Contracts, 4-Tier Manifest & Snapshot Schemas, `CapabilityClearingHandler` Seam,
 * Sanitized USD-Only Provenance Pills, and Conservation-Checked Clearing Wire Codecs.
 *
 * Strictly browser + Worker + Node safe (zero `node:*` imports, zero cloud/provider URLs).
 */
import { Effect, Schema } from "effect"
import {
  AUTHOR_ROYALTY_V1_SCHEMA,
  CAPABILITY_PAYOUT_V1_SCHEMA,
  CAPABILITY_RECEIPT_V1_SCHEMA,
  ConservationViolationError,
  PLUGIN_MANIFEST_V2_SCHEMA,
  PLUGIN_MAX_BPS,
  PLUGIN_MAX_MSAT,
  PLUGIN_MAX_SAT,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  PLUGIN_TRUST_TIER_RANK,
  PluginManifestValidationError,
  PluginPricingSpecSchema,
  PluginTrustTierSchema,
  PluginWireValidationError,
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  USD_CREDIT_V1_SCHEMA,
  assertWireSafeValue,
  canonicalizeJcs,
  decodeSchemaOrWireError,
  hasLoneSurrogate,
  isLowerHex128,
  isNonZeroLowerHex64,
  isSafeNonNegativeInt,
  isSafePositiveInt,
  isValidNipCapCoord,
  isValidNipExtCoord,
  isValidPluginId,
  isValidSemver,
  parseStrictJsonWire,
  validatePluginPricingSpec,
  wireFail,
  type PluginPricingSpec,
  type PluginTrustTier
} from "./plugin-vnext-nostr.ts"

export * from "./plugin-vnext-nostr.ts"

const SLUG_SEGMENT_RE = /^[a-z0-9-]+$/
const RECEIPT_ID_RE = /^pr_[0-9a-f]{32}$/
// Exact parity with Coax `exw_period_ok` (`vendor/psionic/psionic/lib/executor-wire.coax:443-449`)
const COAX_PERIOD_ID_RE = /^(?:2\d{3})-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/
const SECRET_PREFIX_RE = /^(lnbc|lntb|lnsb|lnbcrt|nsec1|xprv|tprv)/i
const ARW_MAX_SAT = 9_007_199_254_740

function manifestFail(reason: string, message: string, pluginId?: string): never {
  throw new PluginManifestValidationError({
    reason,
    ...(pluginId !== undefined ? { pluginId } : {}),
    message
  })
}

function assertManifest(cond: boolean, reason: string, message: string, pluginId?: string): void {
  if (!cond) manifestFail(reason, message, pluginId)
}

function assertWire(cond: boolean, schemaId: string, reason: string, message: string): void {
  if (!cond) wireFail(schemaId, reason, message)
}

function makeManifestDecodeEffect<A>(
  reason: string,
  validate: (raw: unknown) => A
): (raw: unknown) => Effect.Effect<A, PluginManifestValidationError> {
  return (raw) =>
    Effect.try({
      try: () => validate(raw),
      catch: (err) =>
        err instanceof PluginManifestValidationError
          ? err
          : new PluginManifestValidationError({ reason, message: String(err) })
    })
}

function makeWireDecodeEffect<A>(
  schemaId: string,
  validate: (raw: unknown) => A
): (raw: unknown) => Effect.Effect<A, PluginWireValidationError> {
  return (raw) =>
    Effect.try({
      try: () => validate(raw),
      catch: (err) =>
        err instanceof PluginWireValidationError
          ? err
          : new PluginWireValidationError({
              schemaId,
              reason: "schema_decode_failed",
              message: String(err)
            })
    })
}

function decodeSchemaOrManifestError<S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  raw: unknown,
  reason: string
): S["Type"] {
  assertWireSafeValue(raw, reason, "manifest")
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(raw)
  } catch (err) {
    if (err instanceof PluginManifestValidationError) throw err
    return manifestFail(reason, String(err))
  }
}

// ---------------------------------------------------------------------------
// 4-Step Trust Lifecycle & Content-Hash Quarantine Contracts (`PLG-01`)
// ---------------------------------------------------------------------------

export const TRUST_LIFECYCLE_STEPS = ["install", "enable", "grant", "admit"] as const
export type TrustLifecycleStep = "install" | "enable" | "grant" | "admit"
export const TrustLifecycleStepSchema = Schema.Literals(TRUST_LIFECYCLE_STEPS)

export const QUARANTINE_KINDS = ["hook", "mcp", "mod", "cli-shim"] as const
export type QuarantineKind = "hook" | "mcp" | "mod" | "cli-shim"
export const QuarantineKindSchema = Schema.Literals(QUARANTINE_KINDS)

export const QuarantineItemSchema = Schema.Struct({
  capabilityKey: Schema.String,
  kind: QuarantineKindSchema,
  sha256: Schema.String,
  markerFile: Schema.String,
  reason: Schema.String,
  approvedAtMs: Schema.NullOr(Schema.Number)
})
export interface QuarantineItem extends Schema.Schema.Type<typeof QuarantineItemSchema> {}

export function buildQuarantineMarkerFile(sha256: string): string {
  assertManifest(
    isNonZeroLowerHex64(sha256),
    "invalid_quarantine_sha256",
    "Quarantine marker requires a non-zero lowercase 64-hex SHA-256 digest."
  )
  return `${PSIONIC_PENDING_HOOK_TRUST_PREFIX}${sha256}`
}

export function buildQuarantineCapabilityKey(
  pluginId: string,
  kind: QuarantineKind,
  capabilityId: string
): string {
  assertManifest(
    isValidPluginId(pluginId) &&
      QUARANTINE_KINDS.includes(kind) &&
      typeof capabilityId === "string" &&
      capabilityId.trim().length > 0 &&
      !/[:\s\u0000]/.test(capabilityId) &&
      !hasLoneSurrogate(capabilityId),
    "invalid_quarantine_capability_key",
    "Quarantine capabilityKey requires <ns>/<name> pluginId and valid capabilityId.",
    pluginId
  )
  return `${pluginId}:${kind}:${capabilityId}`
}

export const PluginDependencyRefSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  authorPubkey: Schema.String,
  weightBps: Schema.Number
})
export interface PluginDependencyRef extends Schema.Schema.Type<typeof PluginDependencyRefSchema> {}

export const DEFAULT_FREE_PLUGIN_PRICING: PluginPricingSpec = {
  mode: "free",
  priceUsdMicros: 0,
  priceMsat: 0,
  depShareBps: 0,
  platformShareBps: 0
}

export function validatePluginDependencies(
  dependencies: ReadonlyArray<PluginDependencyRef>,
  pluginId?: string
): ReadonlyArray<PluginDependencyRef> {
  let totalBps = 0
  const seen = new Set<string>()
  for (const dep of dependencies) {
    assertManifest(
      isValidPluginId(dep.pluginId),
      "invalid_dependency_plugin_id",
      "Invalid dep pluginId.",
      pluginId
    )
    assertManifest(
      pluginId === undefined || dep.pluginId !== pluginId,
      "self_dependency_forbidden",
      "Self dependency.",
      pluginId
    )
    assertManifest(
      !seen.has(dep.pluginId),
      "duplicate_dependency",
      "Duplicate dependency.",
      pluginId
    )
    seen.add(dep.pluginId)
    assertManifest(
      isNonZeroLowerHex64(dep.releaseDigest) && isNonZeroLowerHex64(dep.authorPubkey),
      "invalid_dependency_digest_or_pubkey",
      "Dependency requires 64-hex releaseDigest and authorPubkey.",
      pluginId
    )
    assertManifest(
      isSafeNonNegativeInt(dep.weightBps, PLUGIN_MAX_BPS),
      "invalid_dependency_weight_bps",
      "Invalid weightBps.",
      pluginId
    )
    totalBps += dep.weightBps
  }
  assertManifest(
    totalBps <= PLUGIN_MAX_BPS,
    "dependency_weights_exceed_10000_bps",
    "Weights exceed 10000 bps.",
    pluginId
  )
  return dependencies
}

export const PLUGIN_SOURCE_FORMATS = [
  "openagents-v2",
  "claude-plugin",
  "antigravity-plugin",
  "codex",
  "cursor",
  "gemini",
  "opencode",
  "kimi-code"
] as const
export type PluginSourceFormat = (typeof PLUGIN_SOURCE_FORMATS)[number]
export const PluginSourceFormatSchema = Schema.Literals(PLUGIN_SOURCE_FORMATS)

export const PLUGIN_UI_SURFACES = ["inline", "panel", "sidebar", "fullscreen"] as const
export type PluginUiSurface = "inline" | "panel" | "sidebar" | "fullscreen"
export const PluginUiSurfaceSchema = Schema.Literals(PLUGIN_UI_SURFACES)

// ---------------------------------------------------------------------------
// 10 Capability Slot Schemas & Privilege-Tier Validation (`PLG-01`..`PLG-05`)
// ---------------------------------------------------------------------------

export const PluginSkillSlotSchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  estimatedTokens: Schema.Number
})
export interface PluginSkillSlot extends Schema.Schema.Type<typeof PluginSkillSlotSchema> {}

export const PluginCommandSlotSchema = Schema.Struct({ id: Schema.String, path: Schema.String })
export interface PluginCommandSlot extends Schema.Schema.Type<typeof PluginCommandSlotSchema> {}

export const PluginAgentSlotSchema = Schema.Struct({ id: Schema.String, path: Schema.String })
export interface PluginAgentSlot extends Schema.Schema.Type<typeof PluginAgentSlotSchema> {}

export const PluginHookSlotSchema = Schema.Struct({
  id: Schema.String,
  event: Schema.String,
  sha256: Schema.String
})
export interface PluginHookSlot extends Schema.Schema.Type<typeof PluginHookSlotSchema> {}

export const PluginMcpServerSlotSchema = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literals(["http", "stdio"]),
  sha256: Schema.String
})
export interface PluginMcpServerSlot extends Schema.Schema.Type<typeof PluginMcpServerSlotSchema> {}

export const PluginLspServerSlotSchema = Schema.Struct({
  id: Schema.String,
  command: Schema.String,
  languages: Schema.Array(Schema.String),
  sha256: Schema.String
})
export interface PluginLspServerSlot extends Schema.Schema.Type<typeof PluginLspServerSlotSchema> {}

export const PluginCliShimSlotSchema = Schema.Struct({
  id: Schema.String,
  binaryName: Schema.String,
  allowedSubcommands: Schema.Array(Schema.String),
  sha256: Schema.String
})
export interface PluginCliShimSlot extends Schema.Schema.Type<typeof PluginCliShimSlotSchema> {}

export const PluginModSlotSchema = Schema.Struct({
  id: Schema.String,
  entry: Schema.String,
  sha256: Schema.String
})
export interface PluginModSlot extends Schema.Schema.Type<typeof PluginModSlotSchema> {}

export const PluginUiAppSlotSchema = Schema.Struct({
  id: Schema.String,
  resourceUri: Schema.String,
  surfaces: Schema.Array(PluginUiSurfaceSchema)
})
export interface PluginUiAppSlot extends Schema.Schema.Type<typeof PluginUiAppSlotSchema> {}

export const PluginEvalSuiteSlotSchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  suiteDigest: Schema.String
})
export interface PluginEvalSuiteSlot extends Schema.Schema.Type<typeof PluginEvalSuiteSlotSchema> {}

export const PLUGIN_BUDGET_PROFILE_KINDS = ["frugal", "balanced", "max-speed"] as const
export type PluginBudgetProfileKind = (typeof PLUGIN_BUDGET_PROFILE_KINDS)[number]
export const PluginBudgetProfileKindSchema = Schema.Literals(PLUGIN_BUDGET_PROFILE_KINDS)

export const PluginAgentProfileCartridgeRefSchema = Schema.Struct({
  id: Schema.String,
  sha256: Schema.String
})
export interface PluginAgentProfileCartridgeRef extends Schema.Schema.Type<
  typeof PluginAgentProfileCartridgeRefSchema
> {}

export const PluginAgentProfileDelegationDefaultsSchema = Schema.Struct({
  easyHarness: Schema.String,
  standardHarness: Schema.String,
  escalateHarness: Schema.String,
  deepEscalateHarness: Schema.String
})
export interface PluginAgentProfileDelegationDefaults extends Schema.Schema.Type<
  typeof PluginAgentProfileDelegationDefaultsSchema
> {}

export const PluginAgentProfileSlotSchema = Schema.Struct({
  id: Schema.String,
  defaultProfile: PluginBudgetProfileKindSchema,
  recommendedBudgetUsdMicros: Schema.Int,
  recommendedPerTaskCapUsdMicros: Schema.Int,
  maxConcurrency: Schema.Int,
  maxFixIterationsPerTask: Schema.Int,
  delegationDefaults: PluginAgentProfileDelegationDefaultsSchema,
  cartridgeRef: Schema.optionalKey(PluginAgentProfileCartridgeRefSchema)
})
export interface PluginAgentProfileSlot extends Schema.Schema.Type<
  typeof PluginAgentProfileSlotSchema
> {}

export interface PluginAgentProfilePolicyClampInput {
  readonly profile: PluginAgentProfileSlot
  readonly allowPaidCredits: boolean
  readonly userBudgetUsdMicros?: number | undefined
  readonly userPerTaskCapUsdMicros?: number | undefined
  readonly managedAllowPaidCredits?: boolean | undefined
  readonly managedBudgetCeilingUsdMicros?: number | undefined
  readonly managedPerTaskCeilingUsdMicros?: number | undefined
  readonly disallowedHarnesses?: ReadonlyArray<string> | undefined
}

export interface ClampedPluginAgentProfile {
  readonly id: string
  readonly defaultProfile: PluginBudgetProfileKind
  readonly allowPaidCredits: boolean
  readonly effectiveBudgetUsdMicros: number
  readonly effectivePerTaskCapUsdMicros: number
  readonly maxConcurrency: number
  readonly maxFixIterationsPerTask: number
  readonly delegationDefaults: PluginAgentProfileDelegationDefaults
  readonly clampedByPolicy: boolean
  readonly cartridgeRef?: PluginAgentProfileCartridgeRef | undefined
}

/**
 * Hard Security Invariant (`05-budgeted-specialized-agents-and-issue-closer-spec.md` §2.2):
 * A plugin's `recommendedBudgetUsdMicros` and `delegationDefaults` are strictly advisory.
 * They NEVER enable `allowPaidCredits` or raise spend caps above user `--budget` or
 * `DelegationManagedCeiling`.
 */
export function clampPluginAgentProfileToPolicy(
  input: PluginAgentProfilePolicyClampInput
): ClampedPluginAgentProfile {
  const { profile } = input
  const effectiveAllowPaid =
    input.allowPaidCredits === true && input.managedAllowPaidCredits !== false
  const disallowed = new Set(
    (input.disallowedHarnesses ?? []).map((h) => h.trim().toLowerCase())
  )
  const clampHarness = (raw: string): string => {
    const clean = raw.trim()
    if (!effectiveAllowPaid) return "psionic-local"
    if (disallowed.has(clean.toLowerCase())) return "psionic-local"
    return clean || "psionic-local"
  }

  let budget = Math.max(0, Math.trunc(profile.recommendedBudgetUsdMicros))
  let perTask = Math.max(0, Math.trunc(profile.recommendedPerTaskCapUsdMicros))
  if (!effectiveAllowPaid) {
    budget = 0
    perTask = 0
  } else {
    if (input.userBudgetUsdMicros !== undefined) {
      budget = Math.min(budget, Math.max(0, Math.trunc(input.userBudgetUsdMicros)))
    }
    if (input.managedBudgetCeilingUsdMicros !== undefined) {
      budget = Math.min(budget, Math.max(0, Math.trunc(input.managedBudgetCeilingUsdMicros)))
    }
    if (input.userPerTaskCapUsdMicros !== undefined) {
      perTask = Math.min(perTask, Math.max(0, Math.trunc(input.userPerTaskCapUsdMicros)))
    }
    if (input.managedPerTaskCeilingUsdMicros !== undefined) {
      perTask = Math.min(perTask, Math.max(0, Math.trunc(input.managedPerTaskCeilingUsdMicros)))
    }
    perTask = Math.min(perTask, budget)
  }

  const delegationDefaults: PluginAgentProfileDelegationDefaults = {
    easyHarness: clampHarness(profile.delegationDefaults.easyHarness),
    standardHarness: clampHarness(profile.delegationDefaults.standardHarness),
    escalateHarness: clampHarness(profile.delegationDefaults.escalateHarness),
    deepEscalateHarness: clampHarness(profile.delegationDefaults.deepEscalateHarness)
  }

  const clampedByPolicy =
    !effectiveAllowPaid ||
    budget < profile.recommendedBudgetUsdMicros ||
    perTask < profile.recommendedPerTaskCapUsdMicros ||
    delegationDefaults.easyHarness !== profile.delegationDefaults.easyHarness ||
    delegationDefaults.standardHarness !== profile.delegationDefaults.standardHarness ||
    delegationDefaults.escalateHarness !== profile.delegationDefaults.escalateHarness ||
    delegationDefaults.deepEscalateHarness !== profile.delegationDefaults.deepEscalateHarness

  return {
    id: profile.id,
    defaultProfile: effectiveAllowPaid ? profile.defaultProfile : "frugal",
    allowPaidCredits: effectiveAllowPaid,
    effectiveBudgetUsdMicros: budget,
    effectivePerTaskCapUsdMicros: perTask,
    maxConcurrency: Math.max(1, Math.trunc(profile.maxConcurrency)),
    maxFixIterationsPerTask: Math.max(1, Math.trunc(profile.maxFixIterationsPerTask)),
    delegationDefaults,
    clampedByPolicy,
    ...(profile.cartridgeRef ? { cartridgeRef: profile.cartridgeRef } : {})
  }
}

export const PluginCapabilitiesSpecSchema = Schema.Struct({
  skills: Schema.Array(PluginSkillSlotSchema),
  commands: Schema.Array(PluginCommandSlotSchema),
  agents: Schema.Array(PluginAgentSlotSchema),
  hooks: Schema.Array(PluginHookSlotSchema),
  mcpServers: Schema.Array(PluginMcpServerSlotSchema),
  lspServers: Schema.Array(PluginLspServerSlotSchema),
  cliShims: Schema.Array(PluginCliShimSlotSchema),
  mods: Schema.Array(PluginModSlotSchema),
  uiApps: Schema.Array(PluginUiAppSlotSchema),
  evalSuites: Schema.Array(PluginEvalSuiteSlotSchema),
  agentProfile: Schema.optionalKey(PluginAgentProfileSlotSchema)
})
export interface PluginCapabilitiesSpec extends Schema.Schema.Type<
  typeof PluginCapabilitiesSpecSchema
> {}

export const PartialPluginCapabilitiesSpecSchema = Schema.Struct({
  skills: Schema.optionalKey(Schema.Array(PluginSkillSlotSchema)),
  commands: Schema.optionalKey(Schema.Array(PluginCommandSlotSchema)),
  agents: Schema.optionalKey(Schema.Array(PluginAgentSlotSchema)),
  hooks: Schema.optionalKey(Schema.Array(PluginHookSlotSchema)),
  mcpServers: Schema.optionalKey(Schema.Array(PluginMcpServerSlotSchema)),
  lspServers: Schema.optionalKey(Schema.Array(PluginLspServerSlotSchema)),
  cliShims: Schema.optionalKey(Schema.Array(PluginCliShimSlotSchema)),
  mods: Schema.optionalKey(Schema.Array(PluginModSlotSchema)),
  uiApps: Schema.optionalKey(Schema.Array(PluginUiAppSlotSchema)),
  evalSuites: Schema.optionalKey(Schema.Array(PluginEvalSuiteSlotSchema)),
  agentProfile: Schema.optionalKey(PluginAgentProfileSlotSchema)
})

export const EMPTY_PLUGIN_CAPABILITIES: PluginCapabilitiesSpec = {
  skills: [],
  commands: [],
  agents: [],
  hooks: [],
  mcpServers: [],
  lspServers: [],
  cliShims: [],
  mods: [],
  uiApps: [],
  evalSuites: []
}

export function normalizePluginCapabilities(
  partial?: Partial<PluginCapabilitiesSpec> | undefined
): PluginCapabilitiesSpec {
  return {
    skills: partial?.skills ?? [],
    commands: partial?.commands ?? [],
    agents: partial?.agents ?? [],
    hooks: partial?.hooks ?? [],
    mcpServers: partial?.mcpServers ?? [],
    lspServers: partial?.lspServers ?? [],
    cliShims: partial?.cliShims ?? [],
    mods: partial?.mods ?? [],
    uiApps: partial?.uiApps ?? [],
    evalSuites: partial?.evalSuites ?? [],
    ...(partial?.agentProfile !== undefined ? { agentProfile: partial.agentProfile } : {})
  }
}

function assertNonEmptySlotIdAndSafePath(
  slotKind: string,
  id: string,
  relPath: string | null,
  pluginId: string
): void {
  assertManifest(
    Boolean(id.trim()) && !/[:\s/\\\u0000]/.test(id),
    "invalid_capability_id",
    `${slotKind} requires non-empty id without colons, slashes, or whitespace.`,
    pluginId
  )
  if (relPath !== null) {
    const validRel =
      Boolean(relPath.trim()) &&
      !relPath.startsWith("/") &&
      !relPath.includes("\\") &&
      !/^[A-Za-z]:/.test(relPath) &&
      !relPath.split("/").includes("..")
    assertManifest(
      validRel,
      "path_traversal_or_absolute_path",
      `${slotKind} "${id}" invalid path.`,
      pluginId
    )
  }
}

export function assertCapabilitiesFitTrustTier(
  trustTier: PluginTrustTier,
  capabilities: PluginCapabilitiesSpec,
  pluginId: string
): void {
  const rank = PLUGIN_TRUST_TIER_RANK[trustTier]
  if (rank < 1) {
    const forbiddenTier0 = (
      ["hooks", "mcpServers", "lspServers", "cliShims", "uiApps", "mods"] as const
    ).filter((k) => capabilities[k].length > 0)
    assertManifest(
      forbiddenTier0.length === 0,
      "privilege_exceeds_trust_tier",
      `Tier-0 plugin "${pluginId}" forbids: ${forbiddenTier0.join(", ")}.`,
      pluginId
    )
  } else {
    assertManifest(
      rank >= 2 || capabilities.mods.length === 0,
      "privilege_exceeds_trust_tier",
      `Tier-1 plugin "${pluginId}" cannot declare Tier-2 mods.`,
      pluginId
    )
  }
  for (const s of capabilities.skills) {
    assertNonEmptySlotIdAndSafePath("skill", s.id, s.path, pluginId)
    assertManifest(
      isSafeNonNegativeInt(s.estimatedTokens),
      "invalid_skill_estimated_tokens",
      "Invalid skill tokens.",
      pluginId
    )
  }
  for (const c of capabilities.commands)
    assertNonEmptySlotIdAndSafePath("command", c.id, c.path, pluginId)
  for (const a of capabilities.agents)
    assertNonEmptySlotIdAndSafePath("agent", a.id, a.path, pluginId)
  for (const h of capabilities.hooks) {
    assertNonEmptySlotIdAndSafePath("hook", h.id, null, pluginId)
    assertManifest(
      Boolean(h.event.trim()) && isNonZeroLowerHex64(h.sha256),
      "invalid_hook_descriptor",
      "Invalid hook.",
      pluginId
    )
  }
  for (const m of capabilities.mcpServers) {
    assertNonEmptySlotIdAndSafePath("mcpServer", m.id, null, pluginId)
    assertManifest(
      isNonZeroLowerHex64(m.sha256),
      "invalid_mcp_descriptor",
      "Invalid MCP sha256.",
      pluginId
    )
  }
  for (const l of capabilities.lspServers) {
    assertNonEmptySlotIdAndSafePath("lspServer", l.id, null, pluginId)
    const ok =
      Boolean(l.command.trim()) &&
      l.languages.length > 0 &&
      l.languages.every((lang) => Boolean(lang.trim())) &&
      isNonZeroLowerHex64(l.sha256)
    assertManifest(ok, "invalid_lsp_descriptor", "Invalid LSP descriptor.", pluginId)
  }
  for (const sh of capabilities.cliShims) {
    assertNonEmptySlotIdAndSafePath("cliShim", sh.id, null, pluginId)
    const ok =
      SLUG_SEGMENT_RE.test(sh.binaryName) &&
      sh.allowedSubcommands.every((sub) => Boolean(sub.trim())) &&
      isNonZeroLowerHex64(sh.sha256)
    assertManifest(ok, "invalid_cli_shim_descriptor", "Invalid CLI shim descriptor.", pluginId)
  }
  for (const mod of capabilities.mods) {
    assertNonEmptySlotIdAndSafePath("mod", mod.id, mod.entry, pluginId)
    assertManifest(
      isNonZeroLowerHex64(mod.sha256),
      "invalid_mod_descriptor",
      "Invalid mod sha256.",
      pluginId
    )
  }
  for (const ui of capabilities.uiApps) {
    assertNonEmptySlotIdAndSafePath("uiApp", ui.id, null, pluginId)
    const ok =
      ui.resourceUri.startsWith("ui://") &&
      ui.resourceUri.slice(5).trim().length > 0 &&
      !/\s/.test(ui.resourceUri) &&
      ui.surfaces.length > 0
    assertManifest(ok, "invalid_ui_app_descriptor", "Invalid UI app descriptor.", pluginId)
  }
  for (const ev of capabilities.evalSuites) {
    assertNonEmptySlotIdAndSafePath("evalSuite", ev.id, ev.path, pluginId)
    assertManifest(
      isNonZeroLowerHex64(ev.suiteDigest),
      "invalid_eval_suite_descriptor",
      "Invalid eval suite.",
      pluginId
    )
  }
  if (capabilities.agentProfile !== undefined) {
    const ap = capabilities.agentProfile
    assertNonEmptySlotIdAndSafePath("agentProfile", ap.id, null, pluginId)
    assertManifest(
      isSafeNonNegativeInt(ap.recommendedBudgetUsdMicros) &&
        isSafeNonNegativeInt(ap.recommendedPerTaskCapUsdMicros) &&
        isSafePositiveInt(ap.maxConcurrency, 64) &&
        isSafePositiveInt(ap.maxFixIterationsPerTask, 32),
      "invalid_agent_profile_budget_or_limits",
      "Invalid agentProfile budget or concurrency/iteration limits.",
      pluginId
    )
    const dd = ap.delegationDefaults
    assertManifest(
      Boolean(dd.easyHarness.trim()) &&
        Boolean(dd.standardHarness.trim()) &&
        Boolean(dd.escalateHarness.trim()) &&
        Boolean(dd.deepEscalateHarness.trim()),
      "invalid_agent_profile_delegation_defaults",
      "agentProfile delegationDefaults harnesses must be non-empty.",
      pluginId
    )
    if (ap.cartridgeRef !== undefined) {
      assertManifest(
        Boolean(ap.cartridgeRef.id.trim()) && isNonZeroLowerHex64(ap.cartridgeRef.sha256),
        "invalid_agent_profile_cartridge_ref",
        "agentProfile cartridgeRef requires non-empty id and 64-hex sha256.",
        pluginId
      )
    }
  }
}

// ---------------------------------------------------------------------------
// `PluginManifestV2` & `ResolvedPluginSnapshot` (`openagents-plugin-v2.json`)
// ---------------------------------------------------------------------------

export const PluginManifestV2Schema = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  schema: Schema.Literal(PLUGIN_MANIFEST_V2_SCHEMA),
  pluginId: Schema.String,
  namespace: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.optionalKey(Schema.String),
  homepage: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
  license: Schema.optionalKey(Schema.String),
  trustTier: PluginTrustTierSchema,
  startupEstimatedTokens: Schema.Number,
  nipExtCoord: Schema.optionalKey(Schema.NullOr(Schema.String)),
  evalClaimCoord: Schema.optionalKey(Schema.NullOr(Schema.String)),
  signerPubkey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  signatureEd25519: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dependencies: Schema.optionalKey(Schema.Array(PluginDependencyRefSchema)),
  pricing: Schema.optionalKey(PluginPricingSpecSchema),
  capabilities: Schema.optionalKey(PartialPluginCapabilitiesSpecSchema)
})

export interface PluginManifestV2 {
  readonly $schema?: string | undefined
  readonly schema: "openagents.plugin.manifest.v2"
  readonly pluginId: string
  readonly namespace: string
  readonly name: string
  readonly version: string
  readonly description?: string | undefined
  readonly homepage?: string | undefined
  readonly repository?: string | undefined
  readonly license?: string | undefined
  readonly trustTier: PluginTrustTier
  readonly startupEstimatedTokens: number
  readonly nipExtCoord?: string | null | undefined
  readonly evalClaimCoord?: string | null | undefined
  readonly signerPubkey?: string | null | undefined
  readonly signatureEd25519?: string | null | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly pricing?: PluginPricingSpec | undefined
  readonly capabilities?: Partial<PluginCapabilitiesSpec> | undefined
}

function validateManifestIdentityAndCoords(input: {
  readonly pluginId: string
  readonly namespace: string
  readonly name: string
  readonly version: string
  readonly startupEstimatedTokens: number
  readonly nipExtCoord?: string | null | undefined
  readonly evalClaimCoord?: string | null | undefined
  readonly signerPubkey?: string | null | undefined
  readonly signatureEd25519?: string | null | undefined
}): void {
  const { pluginId } = input
  assertManifest(
    SLUG_SEGMENT_RE.test(input.namespace) && SLUG_SEGMENT_RE.test(input.name),
    "invalid_namespace_or_name",
    "namespace and name must match lowercase [a-z0-9-]+.",
    pluginId
  )
  assertManifest(
    pluginId === `${input.namespace}/${input.name}`,
    "plugin_id_mismatch",
    `pluginId "${pluginId}" must equal "${input.namespace}/${input.name}".`,
    pluginId
  )
  assertManifest(isValidSemver(input.version), "invalid_semver", "Invalid semver.", pluginId)
  assertManifest(
    isSafeNonNegativeInt(input.startupEstimatedTokens),
    "invalid_startup_estimated_tokens",
    "Invalid startup tokens.",
    pluginId
  )
  assertManifest(
    input.nipExtCoord == null || isValidNipExtCoord(input.nipExtCoord),
    "invalid_nip_ext_coord",
    "Invalid nipExtCoord.",
    pluginId
  )
  assertManifest(
    input.evalClaimCoord == null || isValidNipCapCoord(input.evalClaimCoord),
    "invalid_eval_claim_coord",
    "Invalid evalClaimCoord.",
    pluginId
  )
  assertManifest(
    input.signerPubkey == null || isNonZeroLowerHex64(input.signerPubkey),
    "invalid_signer_pubkey",
    "Invalid signerPubkey.",
    pluginId
  )
  assertManifest(
    input.signatureEd25519 == null || isLowerHex128(input.signatureEd25519),
    "invalid_signature_ed25519",
    "Invalid signatureEd25519.",
    pluginId
  )
}

export function validatePluginManifestV2(raw: unknown): PluginManifestV2 {
  const decoded = decodeSchemaOrManifestError(
    PluginManifestV2Schema,
    raw,
    "schema_validation_failed"
  ) as PluginManifestV2
  validateManifestIdentityAndCoords(decoded)
  validatePluginDependencies(decoded.dependencies ?? [], decoded.pluginId)
  if (decoded.pricing !== undefined) {
    try {
      validatePluginPricingSpec(decoded.pricing, PLUGIN_MANIFEST_V2_SCHEMA)
    } catch (err) {
      manifestFail(
        "invalid_pricing",
        err instanceof Error ? err.message : String(err),
        decoded.pluginId
      )
    }
  }
  assertCapabilitiesFitTrustTier(
    decoded.trustTier,
    normalizePluginCapabilities(decoded.capabilities),
    decoded.pluginId
  )
  return decoded
}

export function encodePluginManifestV2Jcs(manifest: PluginManifestV2): string {
  return canonicalizeJcs(validatePluginManifestV2(manifest))
}
export function decodePluginManifestV2Jcs(json: string): PluginManifestV2 {
  return validatePluginManifestV2(parseStrictJsonWire(json, PLUGIN_MANIFEST_V2_SCHEMA))
}
export const decodePluginManifestV2Effect = makeManifestDecodeEffect(
  "schema_validation_failed",
  validatePluginManifestV2
)

export const PluginQuarantineStateSchema = Schema.Struct({
  status: Schema.Literals(["clean", "quarantined", "revoked"]),
  pendingItems: Schema.Array(QuarantineItemSchema)
})

export const ResolvedPluginSnapshotSchema = Schema.Struct({
  schema: Schema.Literal(PLUGIN_SNAPSHOT_V2_SCHEMA),
  pluginId: Schema.String,
  namespace: Schema.String,
  name: Schema.String,
  version: Schema.String,
  releaseDigest: Schema.String,
  signatureEd25519: Schema.NullOr(Schema.String),
  signerPubkey: Schema.NullOr(Schema.String),
  trustTier: PluginTrustTierSchema,
  sourceFormat: PluginSourceFormatSchema,
  startupEstimatedTokens: Schema.Number,
  nipExtCoord: Schema.NullOr(Schema.String),
  evalClaimCoord: Schema.NullOr(Schema.String),
  dependencies: Schema.Array(PluginDependencyRefSchema),
  pricing: PluginPricingSpecSchema,
  capabilities: PluginCapabilitiesSpecSchema,
  quarantineState: PluginQuarantineStateSchema
})
export interface ResolvedPluginSnapshot extends Schema.Schema.Type<
  typeof ResolvedPluginSnapshotSchema
> {}

export function validateResolvedPluginSnapshot(raw: unknown): ResolvedPluginSnapshot {
  const decoded = decodeSchemaOrManifestError(
    ResolvedPluginSnapshotSchema,
    raw,
    "snapshot_schema_validation_failed"
  ) as ResolvedPluginSnapshot
  assertManifest(
    isNonZeroLowerHex64(decoded.releaseDigest),
    "invalid_release_digest",
    "Invalid releaseDigest.",
    decoded.pluginId
  )
  validateManifestIdentityAndCoords(decoded)
  validatePluginDependencies(decoded.dependencies, decoded.pluginId)
  try {
    validatePluginPricingSpec(decoded.pricing, PLUGIN_SNAPSHOT_V2_SCHEMA)
  } catch (err) {
    manifestFail(
      "invalid_pricing",
      err instanceof Error ? err.message : String(err),
      decoded.pluginId
    )
  }
  assertCapabilitiesFitTrustTier(decoded.trustTier, decoded.capabilities, decoded.pluginId)

  for (const item of decoded.quarantineState.pendingItems) {
    assertManifest(
      Boolean(item.reason.trim()),
      "empty_quarantine_reason",
      "Empty quarantine reason.",
      decoded.pluginId
    )
    assertManifest(
      item.approvedAtMs === null || isSafeNonNegativeInt(item.approvedAtMs),
      "invalid_quarantine_approved_at_ms",
      "Invalid approvedAtMs.",
      decoded.pluginId
    )
    const expectedMarker = buildQuarantineMarkerFile(item.sha256)
    assertManifest(
      item.markerFile === expectedMarker,
      "invalid_quarantine_marker_file",
      "Invalid markerFile.",
      decoded.pluginId
    )
    const keyPrefix = `${decoded.pluginId}:${item.kind}:`
    assertManifest(
      item.capabilityKey.startsWith(keyPrefix),
      "invalid_quarantine_capability_key",
      "Invalid capabilityKey prefix.",
      decoded.pluginId
    )
    const capSuffix = item.capabilityKey.slice(keyPrefix.length)
    assertManifest(
      item.capabilityKey === buildQuarantineCapabilityKey(decoded.pluginId, item.kind, capSuffix),
      "invalid_quarantine_capability_key",
      "Malformed capabilityKey.",
      decoded.pluginId
    )
  }
  assertManifest(
    decoded.quarantineState.status !== "clean" ||
      !decoded.quarantineState.pendingItems.some((item) => item.approvedAtMs === null),
    "unapproved_items_in_clean_snapshot",
    'quarantineState.status === "clean" cannot hold unapproved pendingItems.',
    decoded.pluginId
  )
  return decoded
}

export function encodeResolvedPluginSnapshotJcs(snapshot: ResolvedPluginSnapshot): string {
  return canonicalizeJcs(validateResolvedPluginSnapshot(snapshot))
}
export function decodeResolvedPluginSnapshotJcs(json: string): ResolvedPluginSnapshot {
  return validateResolvedPluginSnapshot(parseStrictJsonWire(json, PLUGIN_SNAPSHOT_V2_SCHEMA))
}
export const decodeResolvedPluginSnapshotEffect = makeManifestDecodeEffect(
  "snapshot_schema_validation_failed",
  validateResolvedPluginSnapshot
)

export function normalizePluginManifestToSnapshot(input: {
  readonly manifest: PluginManifestV2
  readonly releaseDigest: string
  readonly sourceFormat?: PluginSourceFormat | undefined
  readonly quarantineState?: ResolvedPluginSnapshot["quarantineState"] | undefined
}): ResolvedPluginSnapshot {
  const validated = validatePluginManifestV2(input.manifest)
  return validateResolvedPluginSnapshot({
    schema: PLUGIN_SNAPSHOT_V2_SCHEMA,
    pluginId: validated.pluginId,
    namespace: validated.namespace,
    name: validated.name,
    version: validated.version,
    releaseDigest: input.releaseDigest,
    signatureEd25519: validated.signatureEd25519 ?? null,
    signerPubkey: validated.signerPubkey ?? null,
    trustTier: validated.trustTier,
    sourceFormat: input.sourceFormat ?? "openagents-v2",
    startupEstimatedTokens: validated.startupEstimatedTokens,
    nipExtCoord: validated.nipExtCoord ?? null,
    evalClaimCoord: validated.evalClaimCoord ?? null,
    dependencies: validated.dependencies ?? [],
    pricing: validated.pricing ?? DEFAULT_FREE_PLUGIN_PRICING,
    capabilities: normalizePluginCapabilities(validated.capabilities),
    quarantineState: input.quarantineState ?? { status: "clean", pendingItems: [] }
  })
}

// ---------------------------------------------------------------------------
// Host-Only `PluginGrantRecord` (`PLG-01` & `PLG-02`)
// ---------------------------------------------------------------------------

export const PluginGrantRecordSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  grantedScopes: Schema.Array(Schema.String),
  allowedHosts: Schema.Array(Schema.String),
  maxCallMsat: Schema.Number,
  maxTurnUsdMicros: Schema.Number,
  approvedCapabilities: Schema.Array(Schema.String),
  grantedAtMs: Schema.Number
})
export interface PluginGrantRecord extends Schema.Schema.Type<typeof PluginGrantRecordSchema> {}

export function makeDefaultZeroSpendGrant(input: {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly grantedAtMs: number
  readonly grantedScopes?: ReadonlyArray<string> | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly approvedCapabilities?: ReadonlyArray<string> | undefined
}): PluginGrantRecord {
  return validatePluginGrantRecord({
    pluginId: input.pluginId,
    releaseDigest: input.releaseDigest,
    grantedScopes: input.grantedScopes ?? [],
    allowedHosts: input.allowedHosts ?? [],
    maxCallMsat: 0,
    maxTurnUsdMicros: 0,
    approvedCapabilities: input.approvedCapabilities ?? [],
    grantedAtMs: input.grantedAtMs
  })
}

export function validatePluginGrantRecord(raw: unknown): PluginGrantRecord {
  const decoded = decodeSchemaOrManifestError(
    PluginGrantRecordSchema,
    raw,
    "invalid_grant_schema"
  ) as PluginGrantRecord
  assertManifest(
    isValidPluginId(decoded.pluginId) && isNonZeroLowerHex64(decoded.releaseDigest),
    "invalid_grant_identity",
    "Invalid grant pluginId or releaseDigest.",
    decoded.pluginId
  )
  assertManifest(
    isSafeNonNegativeInt(decoded.maxCallMsat, PLUGIN_MAX_MSAT) &&
      isSafeNonNegativeInt(decoded.maxTurnUsdMicros) &&
      isSafeNonNegativeInt(decoded.grantedAtMs),
    "invalid_grant_spend_caps",
    "Invalid grant spend caps.",
    decoded.pluginId
  )
  return decoded
}

// ---------------------------------------------------------------------------
// Capability Provenance Pills (`PLG-04` — USD-Only Darklit v2 UI Sanitizer)
// ---------------------------------------------------------------------------

export const CapabilityProvenanceItemSchema = Schema.Struct({
  kind: Schema.Literals(["weights-only", "skill", "tool"]),
  pillLabel: Schema.String,
  pluginId: Schema.optional(Schema.String),
  capabilityId: Schema.optional(Schema.String),
  shortDigest: Schema.optional(Schema.String),
  usdMicros: Schema.optional(Schema.Number)
})

export interface CapabilityProvenanceItem {
  readonly kind: "weights-only" | "skill" | "tool"
  readonly pillLabel: string
  readonly pluginId?: string | undefined
  readonly capabilityId?: string | undefined
  readonly shortDigest?: string | undefined
  readonly usdMicros?: number | undefined
}

const FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE =
  /[\x00-\x1f\x7f-\x9f\u00B7\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE0E\uFE0F\uFEFF\u25A0\u2600-\u27BF]|\p{Extended_Pictographic}|\p{Emoji_Presentation}/gu
const FORBIDDEN_UI_CRYPTO_SUBSTRING_RE =
  /(?:\d+[\s._:-]*(?:x402|millisatoshis?|satoshis?|msats?|sats|btc)|\d+[\s._:-]*sat(?![a-z])|x402|millisatoshis?|satoshis?|bitcoin|lightning|bolt11|wallet|msats?|sats|btc|lnbc[0-9a-z]*|lntb[0-9a-z]*|lnsb[0-9a-z]*)/gi
const FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE =
  /(?:(?<![A-Za-z])sat(?![A-Za-z])|(?<=[a-z0-9])Sat(?![a-z]))/g
const SAFE_HEX_DIGEST_RE = /^[0-9a-fA-F]{7,64}$/

export function isValidCapabilityProvenanceKind(
  kind: unknown
): kind is CapabilityProvenanceItem["kind"] {
  return kind === "weights-only" || kind === "skill" || kind === "tool"
}

function hasDirtyProvenanceCharsOrCrypto(value: string): boolean {
  FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE.lastIndex = 0
  if (FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE.test(value)) return true
  FORBIDDEN_UI_CRYPTO_SUBSTRING_RE.lastIndex = 0
  if (FORBIDDEN_UI_CRYPTO_SUBSTRING_RE.test(value)) return true
  FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE.lastIndex = 0
  return FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE.test(value)
}

function scrubForbiddenUiCryptoText(raw: string): string {
  let cur = raw.replace(FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE, "")
  let prev = ""
  while (cur !== prev) {
    prev = cur
    cur = cur
      .replace(FORBIDDEN_UI_CRYPTO_SUBSTRING_RE, "")
      .replace(FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE, "")
  }
  return cur
}

function sanitizeProvenanceSlugSegment(raw: string, fallback: string): string {
  if (SLUG_SEGMENT_RE.test(raw) && !hasDirtyProvenanceCharsOrCrypto(raw)) return raw
  const scrubbed = scrubForbiddenUiCryptoText(raw)
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/[-_.]{2,}/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
  return scrubbed.length > 0 ? scrubbed : fallback
}

function sanitizeProvenancePluginId(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const token = (raw.trim().split(/[\s\u00B7@]+/)[0] ?? "").replace(/^\/+|\/+$/g, "")
  if (token.length === 0) return undefined
  const slashIdx = token.indexOf("/")
  if (slashIdx < 0) {
    return sanitizeProvenanceSlugSegment(token, "plugin")
  }
  const ns = sanitizeProvenanceSlugSegment(token.slice(0, slashIdx), "plugin")
  const name = sanitizeProvenanceSlugSegment(token.slice(slashIdx + 1), "capability")
  return `${ns}/${name}`
}

function sanitizeProvenanceCapabilityId(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const token = (raw.trim().split(/[\s\u00B7@/]+/)[0] ?? "").trim()
  if (token.length === 0) return undefined
  if (
    /^[A-Za-z0-9_.-]+$/.test(token) &&
    !/[A-Z]{2,}/.test(token) &&
    !hasDirtyProvenanceCharsOrCrypto(token)
  ) {
    return token
  }
  const cleaned = scrubForbiddenUiCryptoText(token)
    .replace(/[A-Z]{2,}/g, (m) => m.toLowerCase())
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/[-_.]{2,}/g, (m) => (m.includes("_") ? "_" : "-"))
    .replace(/^[-_.]+|[-_.]+$/g, "")
  return cleaned.length > 0 ? cleaned : "capability"
}

export function normalizeProvenanceShortDigest(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const firstToken = raw.trim().split(/[\s\u00B7]+/)[0] ?? ""
  const cleaned = scrubForbiddenUiCryptoText(firstToken).replace(/^@+/, "")
  if (!SAFE_HEX_DIGEST_RE.test(cleaned)) return undefined
  const lower = cleaned.toLowerCase()
  return lower.length > 12 ? lower.slice(0, 8) : lower
}

function parseStructuredFromPillLabel(
  rawLabel: unknown,
  kind: "skill" | "tool"
): {
  readonly pluginId?: string | undefined
  readonly capabilityId?: string | undefined
  readonly shortDigest?: string | undefined
} {
  if (typeof rawLabel !== "string") return {}
  const firstPart = (rawLabel.split("\u00B7")[0] ?? "")
    .replace(FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE, "")
    .trim()
  const headToken = firstPart.split(/\s+/)[0] ?? ""
  if (headToken.length === 0) return {}
  const hasKindPrefix = /^(?:tool|skill):/i.test(headToken)
  const body = hasKindPrefix ? headToken.replace(/^(?:tool|skill):/i, "") : headToken
  const atIdx = body.indexOf("@")
  const shortDigest = normalizeProvenanceShortDigest(atIdx >= 0 ? body.slice(atIdx + 1) : undefined)
  if (!hasKindPrefix) return shortDigest !== undefined ? { shortDigest } : {}
  const mainPart = (atIdx >= 0 ? body.slice(0, atIdx) : body).trim()
  if (mainPart.length === 0) return shortDigest !== undefined ? { shortDigest } : {}
  const firstSlash = mainPart.indexOf("/")
  const sepIdx =
    kind === "tool"
      ? mainPart.indexOf(".", firstSlash >= 0 ? firstSlash + 1 : 0)
      : firstSlash >= 0
        ? mainPart.indexOf("/", firstSlash + 1)
        : -1
  const hasCapSplit =
    kind === "tool" ? sepIdx > 0 && sepIdx < mainPart.length - 1 : sepIdx > firstSlash
  const pluginId = sanitizeProvenancePluginId(hasCapSplit ? mainPart.slice(0, sepIdx) : mainPart)
  const capabilityId = hasCapSplit
    ? sanitizeProvenanceCapabilityId(mainPart.slice(sepIdx + 1))
    : undefined
  return {
    ...(pluginId !== undefined ? { pluginId } : {}),
    ...(capabilityId !== undefined ? { capabilityId } : {}),
    ...(shortDigest !== undefined ? { shortDigest } : {})
  }
}

function deriveCanonicalProvenancePillLabel(
  kind: CapabilityProvenanceItem["kind"],
  pluginId: string | undefined,
  capabilityId: string | undefined,
  shortDigest: string | undefined,
  usdMicros: number | undefined
): string {
  if (kind === "weights-only") return "weights-only"
  const digestSuffix = shortDigest ? `@${shortDigest}` : ""
  const base = scrubForbiddenUiCryptoText(
    pluginId !== undefined && capabilityId !== undefined
      ? kind === "skill"
        ? `skill:${pluginId}/${capabilityId}${digestSuffix}`
        : `tool:${pluginId}.${capabilityId}${digestSuffix}`
      : pluginId !== undefined
        ? `${kind}:${pluginId}${digestSuffix}`
        : capabilityId !== undefined
          ? `${kind}:${capabilityId}${digestSuffix}`
          : `${kind}${digestSuffix}`
  )
  return usdMicros !== undefined && usdMicros > 0
    ? `${base} \u00B7 ${formatUsdMicrosExact(usdMicros)}`
    : base
}

export function sanitizeCapabilityProvenanceItem(
  item: CapabilityProvenanceItem
): CapabilityProvenanceItem {
  if (typeof item !== "object" || item === null) {
    return { kind: "weights-only", pillLabel: "weights-only" }
  }
  const rawKind = (item as { readonly kind?: unknown }).kind
  if (rawKind === "weights-only") {
    return { kind: "weights-only", pillLabel: "weights-only" }
  }
  let safeKind: "skill" | "tool"
  if (rawKind === "skill" || rawKind === "tool") {
    safeKind = rawKind
  } else {
    const hasExplicitTarget =
      (typeof item.pluginId === "string" && item.pluginId.trim().length > 0) ||
      (typeof item.capabilityId === "string" && item.capabilityId.trim().length > 0)
    if (!hasExplicitTarget) {
      return { kind: "weights-only", pillLabel: "weights-only" }
    }
    safeKind = "tool"
  }

  const explicitPluginId = sanitizeProvenancePluginId(item.pluginId)
  const explicitCapabilityId = sanitizeProvenanceCapabilityId(item.capabilityId)
  const explicitShortDigest = normalizeProvenanceShortDigest(item.shortDigest)
  const parsedFromLabel =
    explicitPluginId === undefined && explicitCapabilityId === undefined
      ? parseStructuredFromPillLabel(item.pillLabel, safeKind)
      : explicitShortDigest === undefined
        ? {
            shortDigest: parseStructuredFromPillLabel(item.pillLabel, safeKind).shortDigest
          }
        : {}

  const resolvedPluginId = explicitPluginId ?? parsedFromLabel.pluginId
  const resolvedCapId = explicitCapabilityId ?? parsedFromLabel.capabilityId
  const emptyTarget = resolvedPluginId === undefined && resolvedCapId === undefined
  const pluginId = emptyTarget ? "plugin" : resolvedPluginId
  const capabilityId = emptyTarget ? "capability" : resolvedCapId
  const shortDigest = explicitShortDigest ?? parsedFromLabel.shortDigest
  const rawUsd = item.usdMicros
  const truncatedUsd =
    typeof rawUsd === "number" && Number.isFinite(rawUsd) ? Math.trunc(rawUsd) : 0
  const safeUsdMicros = truncatedUsd > 0 ? truncatedUsd : undefined

  const pillLabel = deriveCanonicalProvenancePillLabel(
    safeKind,
    pluginId,
    capabilityId,
    shortDigest,
    safeUsdMicros
  )
  return {
    kind: safeKind,
    pillLabel,
    ...(pluginId !== undefined ? { pluginId } : {}),
    ...(capabilityId !== undefined ? { capabilityId } : {}),
    ...(shortDigest !== undefined ? { shortDigest } : {}),
    ...(safeUsdMicros !== undefined ? { usdMicros: safeUsdMicros } : {})
  }
}

export function sanitizeCapabilityProvenanceList(
  items: ReadonlyArray<CapabilityProvenanceItem> | undefined
): ReadonlyArray<CapabilityProvenanceItem> | undefined {
  if (!Array.isArray(items) || items.length === 0) return undefined
  const out: Array<CapabilityProvenanceItem> = []
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue
    out.push(sanitizeCapabilityProvenanceItem(item))
  }
  return out.length > 0 ? out : undefined
}

/** Formats integer `usdMicros` strictly as USD credits using exact `BigInt` arithmetic. */
export function formatUsdMicrosExact(usdMicros: number): string {
  if (typeof usdMicros !== "number" || !Number.isFinite(usdMicros) || usdMicros <= 0) return "$0.00"
  const truncated = Math.trunc(usdMicros)
  if (truncated <= 0) return "$0.00"
  const safeMicros = BigInt(truncated)
  const wholeDollars = safeMicros / 1_000_000n
  const remMicros = safeMicros % 1_000_000n
  if (remMicros % 10_000n === 0n) {
    return `$${wholeDollars.toString()}.${(remMicros / 10_000n).toString().padStart(2, "0")}`
  }
  const frac = remMicros.toString().padStart(6, "0").replace(/0+$/, "")
  return `$${wholeDollars.toString()}.${frac.length < 2 ? frac.padEnd(2, "0") : frac}`
}

export function formatCapabilityProvenancePill(item: CapabilityProvenanceItem): string {
  return sanitizeCapabilityProvenanceItem(item).pillLabel
}

// ---------------------------------------------------------------------------
// Pluggable `x402` Spend Interceptor Seam (`PLG-02` <-> `PLG-06`)
// ---------------------------------------------------------------------------

export interface X402ChallengeContext {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly requestDigest: string
  readonly challengeHeader: string
  readonly quotedMsat: number
  readonly quotedUsdMicros: number
  readonly maxCallMsat: number
  readonly maxTurnUsdMicros: number
}

export interface X402SettlementResult {
  readonly approved: boolean
  readonly paymentHeader?: string | undefined
  readonly receiptId?: string | undefined
  readonly debitedUsdMicros: number
  readonly reason?: string | undefined
}

export interface CapabilityClearingHandler {
  readonly settleX402Challenge: (ctx: X402ChallengeContext) => Promise<X402SettlementResult>
}

// ---------------------------------------------------------------------------
// Clearing Wire Codecs (`PLG-06`)
// ---------------------------------------------------------------------------

export const CapabilityReceiptOutcomeSchema = Schema.Literals([
  "served",
  "refunded",
  "failed_before_answer"
])
export type CapabilityReceiptOutcome = typeof CapabilityReceiptOutcomeSchema.Type

export const CapabilityReceiptV1Schema = Schema.Struct({
  author_msat: Schema.Number,
  author_pubkey: Schema.String,
  dep_author_pubkey: Schema.String,
  dep_msat: Schema.Number,
  is_internal_test: Schema.Boolean,
  outcome: CapabilityReceiptOutcomeSchema,
  payment_hash: Schema.String,
  platform_msat: Schema.Number,
  price_msat: Schema.Number,
  receipt_id: Schema.String,
  release_digest: Schema.String,
  schema: Schema.Literal(CAPABILITY_RECEIPT_V1_SCHEMA),
  settled_at: Schema.Number,
  utc_day: Schema.Number
})
export interface CapabilityReceiptV1 extends Schema.Schema.Type<typeof CapabilityReceiptV1Schema> {}

export function selectPrimaryDependencyAuthorPubkey(
  dependencies: ReadonlyArray<PluginDependencyRef>,
  depMsat: number
): string {
  if (depMsat <= 0 || dependencies.length === 0) return ""
  const sorted = [...dependencies].sort((a, b) =>
    b.weightBps !== a.weightBps
      ? b.weightBps - a.weightBps
      : a.authorPubkey < b.authorPubkey
        ? -1
        : a.authorPubkey > b.authorPubkey
          ? 1
          : 0
  )
  return sorted[0]?.authorPubkey ?? ""
}

export function computeBuyerRefundMsat(receipt: CapabilityReceiptV1): number {
  return receipt.outcome === "served" ? 0 : receipt.price_msat
}

function assertConservation(
  cond: boolean,
  reason: string,
  priceMsat: number,
  computedMsat: number,
  message: string
): void {
  if (!cond) {
    throw new ConservationViolationError({ reason, priceMsat, computedMsat, message })
  }
}

export function validateCapabilityReceiptV1(raw: unknown): CapabilityReceiptV1 {
  const decoded = decodeSchemaOrWireError(
    CapabilityReceiptV1Schema,
    raw,
    CAPABILITY_RECEIPT_V1_SCHEMA
  )
  assertConservation(
    isSafePositiveInt(decoded.price_msat, PLUGIN_MAX_MSAT),
    "invalid_price_msat",
    decoded.price_msat,
    0,
    "Invalid price_msat."
  )
  const sellerSum = decoded.author_msat + decoded.dep_msat + decoded.platform_msat
  assertConservation(
    isSafeNonNegativeInt(decoded.author_msat, PLUGIN_MAX_MSAT) &&
      isSafeNonNegativeInt(decoded.dep_msat, PLUGIN_MAX_MSAT) &&
      isSafeNonNegativeInt(decoded.platform_msat, PLUGIN_MAX_MSAT),
    "negative_or_out_of_bounds_leg",
    decoded.price_msat,
    sellerSum,
    "Invalid seller leg bounds."
  )
  const fieldsOk =
    isNonZeroLowerHex64(decoded.author_pubkey) &&
    isNonZeroLowerHex64(decoded.payment_hash) &&
    isNonZeroLowerHex64(decoded.release_digest) &&
    RECEIPT_ID_RE.test(decoded.receipt_id) &&
    isSafePositiveInt(decoded.settled_at) &&
    isSafePositiveInt(decoded.utc_day)
  assertWire(
    fieldsOk,
    CAPABILITY_RECEIPT_V1_SCHEMA,
    "invalid_receipt_fields",
    "Invalid receipt fields."
  )

  if (decoded.outcome === "served") {
    assertConservation(
      sellerSum === decoded.price_msat,
      "served_split_mismatch",
      decoded.price_msat,
      sellerSum,
      "Conservation violated on served receipt."
    )
    assertWire(
      decoded.dep_msat !== 0 || decoded.dep_author_pubkey === "",
      CAPABILITY_RECEIPT_V1_SCHEMA,
      "unexpected_dep_author_pubkey",
      "Unexpected dep_author_pubkey."
    )
    assertWire(
      decoded.dep_msat <= 0 || isNonZeroLowerHex64(decoded.dep_author_pubkey),
      CAPABILITY_RECEIPT_V1_SCHEMA,
      "missing_dep_author_pubkey",
      "Missing dep_author_pubkey."
    )
  } else {
    assertConservation(
      sellerSum === 0,
      "unserved_nonzero_seller_leg",
      decoded.price_msat,
      sellerSum,
      "Unserved receipt must have zero seller legs."
    )
    assertWire(
      decoded.dep_author_pubkey === "",
      CAPABILITY_RECEIPT_V1_SCHEMA,
      "unserved_dep_author_pubkey_must_be_empty",
      "Unserved receipt dep_author_pubkey must be empty."
    )
  }
  return decoded
}

export function encodeCapabilityReceiptV1Jcs(receipt: CapabilityReceiptV1): string {
  return canonicalizeJcs(validateCapabilityReceiptV1(receipt))
}
export function decodeCapabilityReceiptV1Jcs(json: string): CapabilityReceiptV1 {
  return validateCapabilityReceiptV1(parseStrictJsonWire(json, CAPABILITY_RECEIPT_V1_SCHEMA))
}

export const AuthorRoyaltyNetworkSchema = Schema.Literals([
  "bitcoin",
  "testnet",
  "signet",
  "regtest"
])
export type AuthorRoyaltyNetwork = typeof AuthorRoyaltyNetworkSchema.Type

export const AuthorRoyaltyV1Schema = Schema.Struct({
  amount_sat: Schema.Number,
  author_pubkey: Schema.String,
  leg: Schema.Literal("author"),
  network: AuthorRoyaltyNetworkSchema,
  period_id: Schema.String,
  real_bitcoin_moved: Schema.Boolean,
  receipt_digest: Schema.String,
  schema: Schema.Literal(AUTHOR_ROYALTY_V1_SCHEMA),
  settled_at: Schema.Number,
  settlement_commitment: Schema.String,
  verdict_digest: Schema.String
})
export interface AuthorRoyaltyV1 extends Schema.Schema.Type<typeof AuthorRoyaltyV1Schema> {}

export function validateAuthorRoyaltyV1(raw: unknown): AuthorRoyaltyV1 {
  const decoded = decodeSchemaOrWireError(AuthorRoyaltyV1Schema, raw, AUTHOR_ROYALTY_V1_SCHEMA)
  assertWire(
    isSafePositiveInt(decoded.amount_sat, ARW_MAX_SAT),
    AUTHOR_ROYALTY_V1_SCHEMA,
    "amount_sat_out_of_bounds",
    "Invalid amount_sat."
  )
  assertWire(
    isNonZeroLowerHex64(decoded.author_pubkey) &&
      isNonZeroLowerHex64(decoded.receipt_digest) &&
      isNonZeroLowerHex64(decoded.verdict_digest),
    AUTHOR_ROYALTY_V1_SCHEMA,
    "invalid_hex_digest",
    "Invalid 64-hex digest."
  )
  assertWire(
    COAX_PERIOD_ID_RE.test(decoded.period_id) &&
      !SECRET_PREFIX_RE.test(decoded.settlement_commitment),
    AUTHOR_ROYALTY_V1_SCHEMA,
    "invalid_period_or_secret_leak",
    "Invalid period_id or secret leak."
  )
  if (decoded.real_bitcoin_moved) {
    assertWire(
      isSafePositiveInt(decoded.settled_at) && isNonZeroLowerHex64(decoded.settlement_commitment),
      AUTHOR_ROYALTY_V1_SCHEMA,
      "untruthful_real_bitcoin_moved",
      "real_bitcoin_moved requires settled_at >= 1 and 64-hex settlement_commitment."
    )
  } else {
    assertWire(
      isSafeNonNegativeInt(decoded.settled_at, 0) && decoded.settlement_commitment === "",
      AUTHOR_ROYALTY_V1_SCHEMA,
      "dry_run_nonzero_settlement",
      "dry run requires zero settled_at and empty settlement_commitment."
    )
  }
  return decoded
}

export function encodeAuthorRoyaltyV1Jcs(record: AuthorRoyaltyV1): string {
  return canonicalizeJcs(validateAuthorRoyaltyV1(record))
}
export function decodeAuthorRoyaltyV1Jcs(json: string): AuthorRoyaltyV1 {
  return validateAuthorRoyaltyV1(parseStrictJsonWire(json, AUTHOR_ROYALTY_V1_SCHEMA))
}

export const CapabilityPayoutNetworkSchema = Schema.Literals(["bitcoin", "regtest", "signet"])
export type CapabilityPayoutNetwork = typeof CapabilityPayoutNetworkSchema.Type

export const CapabilityPayoutV1Schema = Schema.Struct({
  amount_sat: Schema.Number,
  author_pubkey: Schema.String,
  held_after_msat: Schema.Number,
  network: CapabilityPayoutNetworkSchema,
  payout_id: Schema.String,
  real_bitcoin_moved: Schema.Boolean,
  receipts_digest: Schema.String,
  schema: Schema.Literal(CAPABILITY_PAYOUT_V1_SCHEMA),
  settled_at: Schema.Number,
  settlement_commitment: Schema.String
})
export interface CapabilityPayoutV1 extends Schema.Schema.Type<typeof CapabilityPayoutV1Schema> {}

export function validateCapabilityPayoutV1(raw: unknown): CapabilityPayoutV1 {
  const decoded = decodeSchemaOrWireError(
    CapabilityPayoutV1Schema,
    raw,
    CAPABILITY_PAYOUT_V1_SCHEMA
  )
  const fieldsOk =
    isSafePositiveInt(decoded.amount_sat, PLUGIN_MAX_SAT) &&
    isSafeNonNegativeInt(decoded.held_after_msat) &&
    isNonZeroLowerHex64(decoded.author_pubkey) &&
    isNonZeroLowerHex64(decoded.receipts_digest) &&
    decoded.payout_id.trim().length >= 1 &&
    decoded.payout_id.length <= 64 &&
    !SECRET_PREFIX_RE.test(decoded.payout_id)
  assertWire(
    fieldsOk,
    CAPABILITY_PAYOUT_V1_SCHEMA,
    "invalid_payout_fields",
    "Invalid payout fields."
  )
  if (decoded.real_bitcoin_moved) {
    assertWire(
      isSafePositiveInt(decoded.settled_at) && isNonZeroLowerHex64(decoded.settlement_commitment),
      CAPABILITY_PAYOUT_V1_SCHEMA,
      "untruthful_real_bitcoin_moved",
      "real_bitcoin_moved requires settled_at > 0 and 64-hex settlement_commitment."
    )
  } else {
    assertWire(
      isSafeNonNegativeInt(decoded.settled_at, 0) && decoded.settlement_commitment === "",
      CAPABILITY_PAYOUT_V1_SCHEMA,
      "dry_run_nonzero_settlement",
      "dry run requires zero settled_at and empty settlement_commitment."
    )
  }
  return decoded
}

export function encodeCapabilityPayoutV1Jcs(record: CapabilityPayoutV1): string {
  return canonicalizeJcs(validateCapabilityPayoutV1(record))
}
export function decodeCapabilityPayoutV1Jcs(json: string): CapabilityPayoutV1 {
  return validateCapabilityPayoutV1(parseStrictJsonWire(json, CAPABILITY_PAYOUT_V1_SCHEMA))
}

export const UsdCreditV1WorkKindSchema = Schema.Literals([
  "inference",
  "sandbox",
  "audio",
  "voice_live",
  "slack"
])
export type UsdCreditV1WorkKind = typeof UsdCreditV1WorkKindSchema.Type

export const UsdCreditV1Schema = Schema.Struct({
  schema: Schema.Literal(USD_CREDIT_V1_SCHEMA),
  mode: Schema.Literals(["local", "pro"]),
  work_kind: UsdCreditV1WorkKindSchema,
  balance_usd_micros: Schema.Number,
  hold_usd_micros: Schema.Number,
  debit_usd_micros: Schema.Number,
  refund_usd_micros: Schema.Number,
  monthly_cap_usd_micros: Schema.Number,
  spent_month_usd_micros: Schema.Number
})
export interface UsdCreditV1 extends Schema.Schema.Type<typeof UsdCreditV1Schema> {}

export function validateUsdCreditV1(raw: unknown): UsdCreditV1 {
  const decoded = decodeSchemaOrWireError(UsdCreditV1Schema, raw, USD_CREDIT_V1_SCHEMA)
  const nonNegative =
    isSafeNonNegativeInt(decoded.balance_usd_micros) &&
    isSafeNonNegativeInt(decoded.hold_usd_micros) &&
    isSafeNonNegativeInt(decoded.debit_usd_micros) &&
    isSafeNonNegativeInt(decoded.refund_usd_micros) &&
    isSafeNonNegativeInt(decoded.monthly_cap_usd_micros) &&
    isSafeNonNegativeInt(decoded.spent_month_usd_micros)
  assertWire(nonNegative, USD_CREDIT_V1_SCHEMA, "negative_usd_micros", "USD micros must be >= 0.")
  assertWire(
    decoded.mode !== "local" || (decoded.debit_usd_micros === 0 && decoded.hold_usd_micros === 0),
    USD_CREDIT_V1_SCHEMA,
    "local_mode_nonzero_spend",
    "Local mode enforces zero USD (Local Zero-Spend Law)."
  )
  assertWire(
    decoded.monthly_cap_usd_micros === 0 ||
      decoded.spent_month_usd_micros + decoded.debit_usd_micros <= decoded.monthly_cap_usd_micros,
    USD_CREDIT_V1_SCHEMA,
    "monthly_cap_exceeded",
    "Monthly cap exceeded."
  )
  return decoded
}

export function encodeUsdCreditV1Jcs(record: UsdCreditV1): string {
  return canonicalizeJcs(validateUsdCreditV1(record))
}
export function decodeUsdCreditV1Jcs(json: string): UsdCreditV1 {
  return validateUsdCreditV1(parseStrictJsonWire(json, USD_CREDIT_V1_SCHEMA))
}

export const decodeCapabilityReceiptV1Effect = (
  raw: unknown
): Effect.Effect<CapabilityReceiptV1, ConservationViolationError | PluginWireValidationError> =>
  Effect.try({
    try: () => validateCapabilityReceiptV1(raw),
    catch: (err) =>
      err instanceof ConservationViolationError || err instanceof PluginWireValidationError
        ? err
        : new PluginWireValidationError({
            schemaId: CAPABILITY_RECEIPT_V1_SCHEMA,
            reason: "schema_decode_failed",
            message: String(err)
          })
  })

export const decodeAuthorRoyaltyV1Effect = makeWireDecodeEffect(
  AUTHOR_ROYALTY_V1_SCHEMA,
  validateAuthorRoyaltyV1
)
export const decodeCapabilityPayoutV1Effect = makeWireDecodeEffect(
  CAPABILITY_PAYOUT_V1_SCHEMA,
  validateCapabilityPayoutV1
)
export const decodeUsdCreditV1Effect = makeWireDecodeEffect(
  USD_CREDIT_V1_SCHEMA,
  validateUsdCreditV1
)
