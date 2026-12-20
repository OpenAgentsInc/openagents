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

export interface QuarantineItem {
  readonly capabilityKey: string // "<pluginId>:<kind>:<capabilityId>"
  readonly kind: "hook" | "mcp" | "mod" | "cli-shim"
  readonly sha256: string
  readonly markerFile: string // ".psionic-pending-hook-trust-<sha256>"
  readonly reason: string
  readonly approvedAtMs: number | null
}

export function buildQuarantineMarkerFile(sha256: string): string {
  if (!isNonZeroLowerHex64(sha256)) {
    manifestFail("invalid_quarantine_sha256", "Quarantine marker requires a non-zero lowercase 64-hex SHA-256 digest.")
  }
  return `${PSIONIC_PENDING_HOOK_TRUST_PREFIX}${sha256}`
}

export function buildQuarantineCapabilityKey(
  pluginId: string,
  kind: QuarantineKind,
  capabilityId: string
): string {
  if (
    !isValidPluginId(pluginId) ||
    !QUARANTINE_KINDS.includes(kind) ||
    typeof capabilityId !== "string" ||
    !capabilityId.trim() ||
    /[:\s\u0000]/.test(capabilityId) ||
    hasLoneSurrogate(capabilityId)
  ) {
    manifestFail(
      "invalid_quarantine_capability_key",
      "Quarantine capabilityKey requires <namespace>/<name> pluginId and non-empty capabilityId without colons or whitespace.",
      pluginId
    )
  }
  return `${pluginId}:${kind}:${capabilityId}`
}

// ---------------------------------------------------------------------------
// Transitive Dependencies, Pricing Defaults & Source Formats
// ---------------------------------------------------------------------------

export const PluginDependencyRefSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  authorPubkey: Schema.String,
  weightBps: Schema.Number
})

export interface PluginDependencyRef {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly weightBps: number
}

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
    if (!isValidPluginId(dep.pluginId)) {
      manifestFail("invalid_dependency_plugin_id", `Invalid dependency pluginId "${dep.pluginId}" (expected <namespace>/<name>).`, pluginId)
    }
    if (pluginId !== undefined && dep.pluginId === pluginId) {
      manifestFail("self_dependency_forbidden", `Plugin "${pluginId}" cannot declare a dependency on itself.`, pluginId)
    }
    if (seen.has(dep.pluginId)) {
      manifestFail("duplicate_dependency", `Duplicate dependency "${dep.pluginId}" in dependencies[].`, pluginId)
    }
    seen.add(dep.pluginId)
    if (!isNonZeroLowerHex64(dep.releaseDigest) || !isNonZeroLowerHex64(dep.authorPubkey)) {
      manifestFail("invalid_dependency_digest_or_pubkey", `Dependency "${dep.pluginId}" requires non-zero 64-hex releaseDigest and authorPubkey.`, pluginId)
    }
    if (!isSafeNonNegativeInt(dep.weightBps, PLUGIN_MAX_BPS)) {
      manifestFail("invalid_dependency_weight_bps", `Dependency "${dep.pluginId}" weightBps must be an integer in 0..10000.`, pluginId)
    }
    totalBps += dep.weightBps
  }
  if (totalBps > PLUGIN_MAX_BPS) {
    manifestFail("dependency_weights_exceed_10000_bps", `Sum of dependencies[].weightBps (${totalBps}) exceeds 10000.`, pluginId)
  }
  return dependencies
}

export const PLUGIN_SOURCE_FORMATS = [
  "openagents-v2", "claude-plugin", "antigravity-plugin", "codex", "cursor", "gemini", "opencode", "kimi-code"
] as const
export type PluginSourceFormat = (typeof PLUGIN_SOURCE_FORMATS)[number]
export const PluginSourceFormatSchema = Schema.Literals(PLUGIN_SOURCE_FORMATS)

export const PLUGIN_UI_SURFACES = ["inline", "panel", "sidebar", "fullscreen"] as const
export type PluginUiSurface = "inline" | "panel" | "sidebar" | "fullscreen"
export const PluginUiSurfaceSchema = Schema.Literals(PLUGIN_UI_SURFACES)

// ---------------------------------------------------------------------------
// 10 Capability Slot Schemas & Privilege-Tier Validation (`PLG-01`..`PLG-05`)
// ---------------------------------------------------------------------------

export const PluginSkillSlotSchema = Schema.Struct({ id: Schema.String, path: Schema.String, estimatedTokens: Schema.Number })
export interface PluginSkillSlot extends Schema.Schema.Type<typeof PluginSkillSlotSchema> {}

export const PluginCommandSlotSchema = Schema.Struct({ id: Schema.String, path: Schema.String })
export interface PluginCommandSlot extends Schema.Schema.Type<typeof PluginCommandSlotSchema> {}

export const PluginAgentSlotSchema = Schema.Struct({ id: Schema.String, path: Schema.String })
export interface PluginAgentSlot extends Schema.Schema.Type<typeof PluginAgentSlotSchema> {}

export const PluginHookSlotSchema = Schema.Struct({ id: Schema.String, event: Schema.String, sha256: Schema.String })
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

export const PluginModSlotSchema = Schema.Struct({ id: Schema.String, entry: Schema.String, sha256: Schema.String })
export interface PluginModSlot extends Schema.Schema.Type<typeof PluginModSlotSchema> {}

export const PluginUiAppSlotSchema = Schema.Struct({
  id: Schema.String,
  resourceUri: Schema.String,
  surfaces: Schema.Array(PluginUiSurfaceSchema)
})
export interface PluginUiAppSlot extends Schema.Schema.Type<typeof PluginUiAppSlotSchema> {}

export const PluginEvalSuiteSlotSchema = Schema.Struct({ id: Schema.String, path: Schema.String, suiteDigest: Schema.String })
export interface PluginEvalSuiteSlot extends Schema.Schema.Type<typeof PluginEvalSuiteSlotSchema> {}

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
  evalSuites: Schema.Array(PluginEvalSuiteSlotSchema)
})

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
  evalSuites: Schema.optionalKey(Schema.Array(PluginEvalSuiteSlotSchema))
})

export interface PluginCapabilitiesSpec {
  readonly skills: ReadonlyArray<PluginSkillSlot>
  readonly commands: ReadonlyArray<PluginCommandSlot>
  readonly agents: ReadonlyArray<PluginAgentSlot>
  readonly hooks: ReadonlyArray<PluginHookSlot>
  readonly mcpServers: ReadonlyArray<PluginMcpServerSlot>
  readonly lspServers: ReadonlyArray<PluginLspServerSlot>
  readonly cliShims: ReadonlyArray<PluginCliShimSlot>
  readonly mods: ReadonlyArray<PluginModSlot>
  readonly uiApps: ReadonlyArray<PluginUiAppSlot>
  readonly evalSuites: ReadonlyArray<PluginEvalSuiteSlot>
}

export const EMPTY_PLUGIN_CAPABILITIES: PluginCapabilitiesSpec = {
  skills: [], commands: [], agents: [], hooks: [], mcpServers: [],
  lspServers: [], cliShims: [], mods: [], uiApps: [], evalSuites: []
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
    evalSuites: partial?.evalSuites ?? []
  }
}

function assertNonEmptySlotIdAndSafePath(
  slotKind: string,
  id: string,
  relPath: string | null,
  pluginId: string
): void {
  if (!id.trim() || /[:\s/\\\u0000]/.test(id)) {
    manifestFail("invalid_capability_id", `${slotKind} capability requires a non-empty id without colons, slashes, or whitespace.`, pluginId)
  }
  if (relPath !== null) {
    if (
      !relPath.trim() ||
      relPath.startsWith("/") ||
      relPath.includes("\\") ||
      /^[A-Za-z]:/.test(relPath) ||
      relPath.split("/").includes("..")
    ) {
      manifestFail("path_traversal_or_absolute_path", `${slotKind} "${id}" path "${relPath}" must be relative POSIX and must not contain ".." or "\\".`, pluginId)
    }
  }
}

export function assertCapabilitiesFitTrustTier(
  trustTier: PluginTrustTier,
  capabilities: PluginCapabilitiesSpec,
  pluginId: string
): void {
  const rank = PLUGIN_TRUST_TIER_RANK[trustTier]
  if (rank < 1) {
    const forbiddenTier0: Array<string> = []
    if (capabilities.hooks.length > 0) forbiddenTier0.push("hooks")
    if (capabilities.mcpServers.length > 0) forbiddenTier0.push("mcpServers")
    if (capabilities.lspServers.length > 0) forbiddenTier0.push("lspServers")
    if (capabilities.cliShims.length > 0) forbiddenTier0.push("cliShims")
    if (capabilities.uiApps.length > 0) forbiddenTier0.push("uiApps")
    if (capabilities.mods.length > 0) forbiddenTier0.push("mods")
    if (forbiddenTier0.length > 0) {
      manifestFail("privilege_exceeds_trust_tier", `Tier-0 ("data") plugin "${pluginId}" cannot declare executable/brokered capabilities: ${forbiddenTier0.join(", ")}.`, pluginId)
    }
  } else if (rank < 2 && capabilities.mods.length > 0) {
    manifestFail("privilege_exceeds_trust_tier", `Tier-1 ("declarative") plugin "${pluginId}" cannot declare Tier-2 "mods".`, pluginId)
  }

  for (const s of capabilities.skills) {
    assertNonEmptySlotIdAndSafePath("skill", s.id, s.path, pluginId)
    if (!isSafeNonNegativeInt(s.estimatedTokens)) {
      manifestFail("invalid_skill_estimated_tokens", `Skill "${s.id}" estimatedTokens must be a non-negative integer.`, pluginId)
    }
  }
  for (const c of capabilities.commands) assertNonEmptySlotIdAndSafePath("command", c.id, c.path, pluginId)
  for (const a of capabilities.agents) assertNonEmptySlotIdAndSafePath("agent", a.id, a.path, pluginId)
  for (const h of capabilities.hooks) {
    assertNonEmptySlotIdAndSafePath("hook", h.id, null, pluginId)
    if (!h.event.trim() || !isNonZeroLowerHex64(h.sha256)) {
      manifestFail("invalid_hook_descriptor", `Hook "${h.id}" requires non-empty event and non-zero 64-hex sha256.`, pluginId)
    }
  }
  for (const m of capabilities.mcpServers) {
    assertNonEmptySlotIdAndSafePath("mcpServer", m.id, null, pluginId)
    if (!isNonZeroLowerHex64(m.sha256)) manifestFail("invalid_mcp_descriptor", `MCP server "${m.id}" requires non-zero 64-hex sha256.`, pluginId)
  }
  for (const l of capabilities.lspServers) {
    assertNonEmptySlotIdAndSafePath("lspServer", l.id, null, pluginId)
    if (!l.command.trim() || l.languages.length === 0 || l.languages.some((lang) => !lang.trim()) || !isNonZeroLowerHex64(l.sha256)) {
      manifestFail("invalid_lsp_descriptor", `LSP server "${l.id}" requires command, >=1 non-empty language, and 64-hex sha256.`, pluginId)
    }
  }
  for (const sh of capabilities.cliShims) {
    assertNonEmptySlotIdAndSafePath("cliShim", sh.id, null, pluginId)
    if (!SLUG_SEGMENT_RE.test(sh.binaryName) || sh.allowedSubcommands.some((sub) => !sub.trim()) || !isNonZeroLowerHex64(sh.sha256)) {
      manifestFail("invalid_cli_shim_descriptor", `CLI shim "${sh.id}" requires slug binaryName, non-empty subcommands, and non-zero 64-hex sha256.`, pluginId)
    }
  }
  for (const mod of capabilities.mods) {
    assertNonEmptySlotIdAndSafePath("mod", mod.id, mod.entry, pluginId)
    if (!isNonZeroLowerHex64(mod.sha256)) manifestFail("invalid_mod_descriptor", `Mod "${mod.id}" requires relative entry and non-zero 64-hex sha256.`, pluginId)
  }
  for (const ui of capabilities.uiApps) {
    assertNonEmptySlotIdAndSafePath("uiApp", ui.id, null, pluginId)
    if (!ui.resourceUri.startsWith("ui://") || ui.resourceUri.slice(5).trim().length === 0 || /\s/.test(ui.resourceUri) || ui.surfaces.length === 0) {
      manifestFail("invalid_ui_app_descriptor", `UI app "${ui.id}" requires a valid "ui://..." resourceUri and >=1 surface.`, pluginId)
    }
  }
  for (const ev of capabilities.evalSuites) {
    assertNonEmptySlotIdAndSafePath("evalSuite", ev.id, ev.path, pluginId)
    if (!isNonZeroLowerHex64(ev.suiteDigest)) manifestFail("invalid_eval_suite_descriptor", `Eval suite "${ev.id}" requires non-zero 64-hex suiteDigest.`, pluginId)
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
  readonly nipExtCoord: string | null | undefined
  readonly evalClaimCoord: string | null | undefined
  readonly signerPubkey: string | null | undefined
  readonly signatureEd25519: string | null | undefined
}): void {
  if (!SLUG_SEGMENT_RE.test(input.namespace) || !SLUG_SEGMENT_RE.test(input.name)) {
    manifestFail("invalid_namespace_or_name", "namespace and name must match lowercase [a-z0-9-]+.", input.pluginId)
  }
  const expectedPluginId = `${input.namespace}/${input.name}`
  if (input.pluginId !== expectedPluginId) {
    manifestFail("plugin_id_mismatch", `pluginId "${input.pluginId}" must equal "${expectedPluginId}".`, input.pluginId)
  }
  if (!isValidSemver(input.version)) {
    manifestFail("invalid_semver", `version "${input.version}" must be valid semver.`, input.pluginId)
  }
  if (!isSafeNonNegativeInt(input.startupEstimatedTokens)) {
    manifestFail("invalid_startup_estimated_tokens", "startupEstimatedTokens must be a non-negative integer.", input.pluginId)
  }
  if (input.nipExtCoord != null && !isValidNipExtCoord(input.nipExtCoord)) {
    manifestFail("invalid_nip_ext_coord", `nipExtCoord "${input.nipExtCoord}" must match "3184:<64-hex-pubkey>:<d-tag>".`, input.pluginId)
  }
  if (input.evalClaimCoord != null && !isValidNipCapCoord(input.evalClaimCoord)) {
    manifestFail("invalid_eval_claim_coord", `evalClaimCoord "${input.evalClaimCoord}" must match "30180:<64-hex-pubkey>:<d-tag>".`, input.pluginId)
  }
  if (input.signerPubkey != null && !isNonZeroLowerHex64(input.signerPubkey)) {
    manifestFail("invalid_signer_pubkey", "signerPubkey must be null or a non-zero 64-hex Ed25519/x-only public key.", input.pluginId)
  }
  if (input.signatureEd25519 != null && !isLowerHex128(input.signatureEd25519)) {
    manifestFail("invalid_signature_ed25519", "signatureEd25519 must be null or a 128-hex (64-byte) Ed25519 signature.", input.pluginId)
  }
}

export function validatePluginManifestV2(raw: unknown): PluginManifestV2 {
  const decoded = decodeSchemaOrManifestError(PluginManifestV2Schema, raw, "schema_validation_failed") as PluginManifestV2
  validateManifestIdentityAndCoords({
    pluginId: decoded.pluginId,
    namespace: decoded.namespace,
    name: decoded.name,
    version: decoded.version,
    startupEstimatedTokens: decoded.startupEstimatedTokens,
    nipExtCoord: decoded.nipExtCoord,
    evalClaimCoord: decoded.evalClaimCoord,
    signerPubkey: decoded.signerPubkey,
    signatureEd25519: decoded.signatureEd25519
  })
  validatePluginDependencies(decoded.dependencies ?? [], decoded.pluginId)
  if (decoded.pricing !== undefined) {
    try {
      validatePluginPricingSpec(decoded.pricing, PLUGIN_MANIFEST_V2_SCHEMA)
    } catch (err) {
      manifestFail("invalid_pricing", err instanceof Error ? err.message : String(err), decoded.pluginId)
    }
  }
  assertCapabilitiesFitTrustTier(decoded.trustTier, normalizePluginCapabilities(decoded.capabilities), decoded.pluginId)
  return decoded
}

export function encodePluginManifestV2Jcs(manifest: PluginManifestV2): string {
  return canonicalizeJcs(validatePluginManifestV2(manifest))
}
export function decodePluginManifestV2Jcs(json: string): PluginManifestV2 {
  return validatePluginManifestV2(parseStrictJsonWire(json, PLUGIN_MANIFEST_V2_SCHEMA))
}
export const decodePluginManifestV2Effect = (raw: unknown): Effect.Effect<PluginManifestV2, PluginManifestValidationError> =>
  Effect.try({
    try: () => validatePluginManifestV2(raw),
    catch: (err) => err instanceof PluginManifestValidationError ? err : new PluginManifestValidationError({ reason: "schema_validation_failed", message: String(err) })
  })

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

export interface ResolvedPluginSnapshot {
  readonly schema: "openagents.plugin.snapshot.v2"
  readonly pluginId: string
  readonly namespace: string
  readonly name: string
  readonly version: string
  readonly releaseDigest: string
  readonly signatureEd25519: string | null
  readonly signerPubkey: string | null
  readonly trustTier: PluginTrustTier
  readonly sourceFormat: PluginSourceFormat
  readonly startupEstimatedTokens: number
  readonly nipExtCoord: string | null
  readonly evalClaimCoord: string | null
  readonly dependencies: ReadonlyArray<PluginDependencyRef>
  readonly pricing: PluginPricingSpec
  readonly capabilities: PluginCapabilitiesSpec
  readonly quarantineState: {
    readonly status: "clean" | "quarantined" | "revoked"
    readonly pendingItems: ReadonlyArray<QuarantineItem>
  }
}

export function validateResolvedPluginSnapshot(raw: unknown): ResolvedPluginSnapshot {
  const decoded = decodeSchemaOrManifestError(ResolvedPluginSnapshotSchema, raw, "snapshot_schema_validation_failed") as ResolvedPluginSnapshot
  if (!isNonZeroLowerHex64(decoded.releaseDigest)) {
    manifestFail("invalid_release_digest", "releaseDigest must be a non-zero lowercase 64-hex SHA-256 digest.", decoded.pluginId)
  }
  validateManifestIdentityAndCoords({
    pluginId: decoded.pluginId,
    namespace: decoded.namespace,
    name: decoded.name,
    version: decoded.version,
    startupEstimatedTokens: decoded.startupEstimatedTokens,
    nipExtCoord: decoded.nipExtCoord,
    evalClaimCoord: decoded.evalClaimCoord,
    signerPubkey: decoded.signerPubkey,
    signatureEd25519: decoded.signatureEd25519
  })
  validatePluginDependencies(decoded.dependencies, decoded.pluginId)
  try {
    validatePluginPricingSpec(decoded.pricing, PLUGIN_SNAPSHOT_V2_SCHEMA)
  } catch (err) {
    manifestFail("invalid_pricing", err instanceof Error ? err.message : String(err), decoded.pluginId)
  }
  assertCapabilitiesFitTrustTier(decoded.trustTier, decoded.capabilities, decoded.pluginId)

  for (const item of decoded.quarantineState.pendingItems) {
    if (!item.reason.trim()) {
      manifestFail("empty_quarantine_reason", "QuarantineItem.reason must be a non-empty string.", decoded.pluginId)
    }
    if (item.approvedAtMs !== null && !isSafeNonNegativeInt(item.approvedAtMs)) {
      manifestFail("invalid_quarantine_approved_at_ms", "QuarantineItem.approvedAtMs must be null or a non-negative safe integer.", decoded.pluginId)
    }
    const expectedMarker = buildQuarantineMarkerFile(item.sha256)
    if (item.markerFile !== expectedMarker) {
      manifestFail("invalid_quarantine_marker_file", `QuarantineItem markerFile "${item.markerFile}" must equal "${expectedMarker}".`, decoded.pluginId)
    }
    const keyPrefix = `${decoded.pluginId}:${item.kind}:`
    if (!item.capabilityKey.startsWith(keyPrefix)) {
      manifestFail("invalid_quarantine_capability_key", `QuarantineItem capabilityKey "${item.capabilityKey}" must start with "${keyPrefix}".`, decoded.pluginId)
    }
    const capSuffix = item.capabilityKey.slice(keyPrefix.length)
    if (item.capabilityKey !== buildQuarantineCapabilityKey(decoded.pluginId, item.kind, capSuffix)) {
      manifestFail("invalid_quarantine_capability_key", `QuarantineItem capabilityKey "${item.capabilityKey}" is malformed.`, decoded.pluginId)
    }
  }
  if (decoded.quarantineState.status === "clean" && decoded.quarantineState.pendingItems.some((item) => item.approvedAtMs === null)) {
    manifestFail("unapproved_items_in_clean_snapshot", 'quarantineState.status === "clean" cannot hold unapproved pendingItems.', decoded.pluginId)
  }
  return decoded
}

export function encodeResolvedPluginSnapshotJcs(snapshot: ResolvedPluginSnapshot): string {
  return canonicalizeJcs(validateResolvedPluginSnapshot(snapshot))
}
export function decodeResolvedPluginSnapshotJcs(json: string): ResolvedPluginSnapshot {
  return validateResolvedPluginSnapshot(parseStrictJsonWire(json, PLUGIN_SNAPSHOT_V2_SCHEMA))
}
export const decodeResolvedPluginSnapshotEffect = (raw: unknown): Effect.Effect<ResolvedPluginSnapshot, PluginManifestValidationError> =>
  Effect.try({
    try: () => validateResolvedPluginSnapshot(raw),
    catch: (err) => err instanceof PluginManifestValidationError ? err : new PluginManifestValidationError({ reason: "snapshot_schema_validation_failed", message: String(err) })
  })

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

export interface PluginGrantRecord {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly grantedScopes: ReadonlyArray<string>
  readonly allowedHosts: ReadonlyArray<string>
  readonly maxCallMsat: number
  readonly maxTurnUsdMicros: number
  readonly approvedCapabilities: ReadonlyArray<string>
  readonly grantedAtMs: number
}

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
  const decoded = decodeSchemaOrManifestError(PluginGrantRecordSchema, raw, "invalid_grant_schema") as PluginGrantRecord
  if (!isValidPluginId(decoded.pluginId) || !isNonZeroLowerHex64(decoded.releaseDigest)) {
    manifestFail("invalid_grant_identity", "PluginGrantRecord requires valid <namespace>/<name> pluginId and 64-hex releaseDigest.", decoded.pluginId)
  }
  if (!isSafeNonNegativeInt(decoded.maxCallMsat, PLUGIN_MAX_MSAT) || !isSafeNonNegativeInt(decoded.maxTurnUsdMicros) || !isSafeNonNegativeInt(decoded.grantedAtMs)) {
    manifestFail("invalid_grant_spend_caps", "maxCallMsat, maxTurnUsdMicros, and grantedAtMs must be non-negative integers.", decoded.pluginId)
  }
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

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g
const FORBIDDEN_UI_CRYPTO_WORD_RE =
  /(^|[^a-z0-9])(msats?|sats?|satoshis?|millisatoshis?|bitcoin|btc|lightning|bolt11|lnbc[0-9a-z]*|lntb[0-9a-z]*|lnsb[0-9a-z]*|wallet|x402)(?=$|[^a-z0-9])/gi
const SAFE_SHORT_DIGEST_RE = /^[0-9a-fA-F]{6,64}$/
const SAFE_USD_TAIL_RE = /^\$\d+\.\d{2,6}$/

function scrubForbiddenUiCryptoWords(input: string, replacement: string): string {
  let current = input.replace(CONTROL_CHARS_RE, " ").trim()
  let prev = ""
  while (current !== prev) {
    prev = current
    current = current.replace(FORBIDDEN_UI_CRYPTO_WORD_RE, (_match, prefix: string) => `${prefix}${replacement}`)
  }
  return current
}

const hasForbiddenUiCryptoWord = (value: string): boolean => {
  FORBIDDEN_UI_CRYPTO_WORD_RE.lastIndex = 0
  return FORBIDDEN_UI_CRYPTO_WORD_RE.test(value)
}

function sanitizeProvenanceSlugSegment(raw: string, fallback: string): string {
  if (SLUG_SEGMENT_RE.test(raw) && !hasForbiddenUiCryptoWord(raw)) return raw
  const scrubbed = scrubForbiddenUiCryptoWords(raw, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
  return scrubbed.length > 0 ? scrubbed : fallback
}

function sanitizeProvenancePluginId(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const head = raw.replace(CONTROL_CHARS_RE, " ").trim().split(/[\s·@]+/)[0] ?? ""
  const slashIdx = head.indexOf("/")
  if (slashIdx <= 0 || slashIdx >= head.length - 1) return undefined
  return `${sanitizeProvenanceSlugSegment(head.slice(0, slashIdx), "plugin")}/${sanitizeProvenanceSlugSegment(head.slice(slashIdx + 1), "cap")}`
}

function sanitizeProvenanceCapabilityId(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const head = raw.replace(CONTROL_CHARS_RE, " ").trim().split(/[\s·@/]+/)[0] ?? ""
  if (head.length === 0) return undefined
  if (/^[A-Za-z0-9_.-]+$/.test(head) && !hasForbiddenUiCryptoWord(head)) return head
  const cleaned = scrubForbiddenUiCryptoWords(head, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/[-_.]{2,}/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
  return cleaned.length > 0 ? cleaned : "cap"
}

function sanitizeProvenanceShortDigest(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.replace(CONTROL_CHARS_RE, "").trim()
  if (!SAFE_SHORT_DIGEST_RE.test(trimmed) || hasForbiddenUiCryptoWord(trimmed)) return undefined
  return trimmed.toLowerCase()
}

function sanitizeProvenancePillLabel(
  rawLabel: string,
  kind: CapabilityProvenanceItem["kind"],
  hasExplicitUsdMicros: boolean
): string {
  if (kind === "weights-only") return "weights-only"
  const parts = rawLabel.replace(CONTROL_CHARS_RE, " ").split("·").map((p) => p.trim()).filter((p) => p.length > 0)
  const rawHead = parts[0] ?? ""
  const headToken =
    scrubForbiddenUiCryptoWords(rawHead, "")
      .match(/[A-Za-z0-9_:./@-]+/)?.[0]
      ?.replace(/[:./@-]{2,}/g, (m) => m[0]!)
      ?.replace(/^[:./@_-]+|[:./@_-]+$/g, "") ?? ""
  const safeHead = headToken.length > 0 ? headToken : kind
  const usdTail = !hasExplicitUsdMicros ? parts.slice(1).find((p) => SAFE_USD_TAIL_RE.test(p)) : undefined
  return usdTail ? `${safeHead} · ${usdTail}` : safeHead
}

export function sanitizeCapabilityProvenanceItem(item: CapabilityProvenanceItem): CapabilityProvenanceItem {
  if (item.kind === "weights-only") return { kind: "weights-only", pillLabel: "weights-only" }
  const safeUsdMicros =
    typeof item.usdMicros === "number" && Number.isFinite(item.usdMicros) && item.usdMicros >= 0
      ? Math.round(item.usdMicros)
      : undefined
  const pluginId = sanitizeProvenancePluginId(item.pluginId)
  const capabilityId = sanitizeProvenanceCapabilityId(item.capabilityId)
  const shortDigest = sanitizeProvenanceShortDigest(item.shortDigest)
  const pillLabel = sanitizeProvenancePillLabel(item.pillLabel, item.kind, safeUsdMicros !== undefined)
  return {
    kind: item.kind,
    pillLabel,
    ...(pluginId !== undefined ? { pluginId } : {}),
    ...(capabilityId !== undefined ? { capabilityId } : {}),
    ...(shortDigest !== undefined ? { shortDigest } : {}),
    ...(safeUsdMicros !== undefined ? { usdMicros: safeUsdMicros } : {})
  }
}

/**
 * Formats integer `usdMicros` strictly as USD credits (`$0.00` or up to 6 decimals when sub-cent)
 * using exact `BigInt` quotient/remainder arithmetic (zero IEEE-754 float precision drift).
 */
export function formatUsdMicrosExact(usdMicros: number): string {
  if (typeof usdMicros !== "number" || !Number.isFinite(usdMicros) || usdMicros <= 0) return "$0.00"
  const safeMicros = BigInt(Math.round(usdMicros))
  if (safeMicros <= 0n) return "$0.00"
  const wholeDollars = safeMicros / 1_000_000n
  const remMicros = safeMicros % 1_000_000n
  if (remMicros % 10_000n === 0n) {
    return `$${wholeDollars.toString()}.${(remMicros / 10_000n).toString().padStart(2, "0")}`
  }
  const frac = remMicros.toString().padStart(6, "0").replace(/0+$/, "")
  return `$${wholeDollars.toString()}.${frac.length < 2 ? frac.padEnd(2, "0") : frac}`
}

export function formatCapabilityProvenancePill(item: CapabilityProvenanceItem): string {
  const safe = sanitizeCapabilityProvenanceItem(item)
  if (safe.kind === "weights-only") return "weights-only"
  const base =
    safe.pluginId && safe.capabilityId
      ? safe.kind === "skill"
        ? `skill:${safe.pluginId}/${safe.capabilityId}${safe.shortDigest ? `@${safe.shortDigest}` : ""}`
        : `tool:${safe.pluginId}.${safe.capabilityId}${safe.shortDigest ? `@${safe.shortDigest}` : ""}`
      : safe.pillLabel
  const rendered =
    safe.usdMicros !== undefined && safe.usdMicros > 0
      ? `${base} · ${formatUsdMicrosExact(safe.usdMicros)}`
      : base
  return scrubForbiddenUiCryptoWords(rendered, "cap")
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

export const CapabilityReceiptOutcomeSchema = Schema.Literals(["served", "refunded", "failed_before_answer"])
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
    b.weightBps !== a.weightBps ? b.weightBps - a.weightBps : a.authorPubkey < b.authorPubkey ? -1 : a.authorPubkey > b.authorPubkey ? 1 : 0
  )
  return sorted[0]?.authorPubkey ?? ""
}

export function computeBuyerRefundMsat(receipt: CapabilityReceiptV1): number {
  return receipt.outcome === "served" ? 0 : receipt.price_msat
}

export function validateCapabilityReceiptV1(raw: unknown): CapabilityReceiptV1 {
  const decoded = decodeSchemaOrWireError(CapabilityReceiptV1Schema, raw, CAPABILITY_RECEIPT_V1_SCHEMA)
  if (!isSafePositiveInt(decoded.price_msat, PLUGIN_MAX_MSAT)) {
    throw new ConservationViolationError({
      reason: "invalid_price_msat",
      priceMsat: decoded.price_msat,
      computedMsat: 0,
      message: "price_msat must be an integer in 1..210_000_000_000_000."
    })
  }
  if (
    !isSafeNonNegativeInt(decoded.author_msat, PLUGIN_MAX_MSAT) ||
    !isSafeNonNegativeInt(decoded.dep_msat, PLUGIN_MAX_MSAT) ||
    !isSafeNonNegativeInt(decoded.platform_msat, PLUGIN_MAX_MSAT)
  ) {
    throw new ConservationViolationError({
      reason: "negative_or_out_of_bounds_leg",
      priceMsat: decoded.price_msat,
      computedMsat: decoded.author_msat + decoded.dep_msat + decoded.platform_msat,
      message: "author_msat, dep_msat, and platform_msat must be non-negative integers."
    })
  }
  if (
    !isNonZeroLowerHex64(decoded.author_pubkey) ||
    !isNonZeroLowerHex64(decoded.payment_hash) ||
    !isNonZeroLowerHex64(decoded.release_digest) ||
    !RECEIPT_ID_RE.test(decoded.receipt_id) ||
    !isSafePositiveInt(decoded.settled_at) ||
    !isSafePositiveInt(decoded.utc_day)
  ) {
    wireFail(CAPABILITY_RECEIPT_V1_SCHEMA, "invalid_receipt_fields", "Invalid author_pubkey, payment_hash, release_digest, receipt_id, settled_at, or utc_day.")
  }

  const sellerSum = decoded.author_msat + decoded.dep_msat + decoded.platform_msat
  if (decoded.outcome === "served") {
    if (sellerSum !== decoded.price_msat) {
      throw new ConservationViolationError({
        reason: "served_split_mismatch",
        priceMsat: decoded.price_msat,
        computedMsat: sellerSum,
        message: `Conservation violated on served receipt: price_msat (${decoded.price_msat}) !== author_msat + dep_msat + platform_msat (${sellerSum}).`
      })
    }
    if (decoded.dep_msat === 0 && decoded.dep_author_pubkey !== "") {
      wireFail(CAPABILITY_RECEIPT_V1_SCHEMA, "unexpected_dep_author_pubkey", 'dep_author_pubkey must be "" when dep_msat === 0.')
    }
    if (decoded.dep_msat > 0 && !isNonZeroLowerHex64(decoded.dep_author_pubkey)) {
      wireFail(CAPABILITY_RECEIPT_V1_SCHEMA, "missing_dep_author_pubkey", "dep_author_pubkey must be a non-zero 64-hex pubkey when dep_msat > 0.")
    }
  } else {
    if (sellerSum !== 0) {
      throw new ConservationViolationError({
        reason: "unserved_nonzero_seller_leg",
        priceMsat: decoded.price_msat,
        computedMsat: sellerSum,
        message: `Unserved receipt (${decoded.outcome}) must have zero seller legs (got ${sellerSum}).`
      })
    }
    if (decoded.dep_author_pubkey !== "") {
      wireFail(CAPABILITY_RECEIPT_V1_SCHEMA, "unserved_dep_author_pubkey_must_be_empty", 'Unserved receipt must set dep_author_pubkey to "".')
    }
  }
  return decoded
}

export function encodeCapabilityReceiptV1Jcs(receipt: CapabilityReceiptV1): string {
  return canonicalizeJcs(validateCapabilityReceiptV1(receipt))
}
export function decodeCapabilityReceiptV1Jcs(json: string): CapabilityReceiptV1 {
  return validateCapabilityReceiptV1(parseStrictJsonWire(json, CAPABILITY_RECEIPT_V1_SCHEMA))
}

export const AuthorRoyaltyNetworkSchema = Schema.Literals(["bitcoin", "testnet", "signet", "regtest"])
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
  if (!isSafePositiveInt(decoded.amount_sat, ARW_MAX_SAT)) {
    wireFail(AUTHOR_ROYALTY_V1_SCHEMA, "amount_sat_out_of_bounds", "amount_sat must be an integer >= 1 within ARW_MAX_SAT.")
  }
  if (!isNonZeroLowerHex64(decoded.author_pubkey) || !isNonZeroLowerHex64(decoded.receipt_digest) || !isNonZeroLowerHex64(decoded.verdict_digest)) {
    wireFail(AUTHOR_ROYALTY_V1_SCHEMA, "invalid_hex_digest", "author_pubkey, receipt_digest, and verdict_digest must be non-zero 64-hex.")
  }
  if (!COAX_PERIOD_ID_RE.test(decoded.period_id) || SECRET_PREFIX_RE.test(decoded.settlement_commitment)) {
    wireFail(AUTHOR_ROYALTY_V1_SCHEMA, "invalid_period_or_secret_leak", "period_id must match Coax exw_period_ok (2000..2999-01..12-01..31) and settlement_commitment must never carry invoices/secrets.")
  }
  if (decoded.real_bitcoin_moved) {
    if (!isSafePositiveInt(decoded.settled_at) || !isNonZeroLowerHex64(decoded.settlement_commitment)) {
      wireFail(AUTHOR_ROYALTY_V1_SCHEMA, "untruthful_real_bitcoin_moved", "real_bitcoin_moved === true requires settled_at >= 1 and a non-zero 64-hex settlement_commitment.")
    }
  } else if (!isSafeNonNegativeInt(decoded.settled_at, 0) || decoded.settlement_commitment !== "") {
    wireFail(AUTHOR_ROYALTY_V1_SCHEMA, "dry_run_nonzero_settlement", 'real_bitcoin_moved === false requires settled_at === 0 and settlement_commitment === "".')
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
  const decoded = decodeSchemaOrWireError(CapabilityPayoutV1Schema, raw, CAPABILITY_PAYOUT_V1_SCHEMA)
  if (
    !isSafePositiveInt(decoded.amount_sat, PLUGIN_MAX_SAT) ||
    !isSafeNonNegativeInt(decoded.held_after_msat) ||
    !isNonZeroLowerHex64(decoded.author_pubkey) ||
    !isNonZeroLowerHex64(decoded.receipts_digest) ||
    decoded.payout_id.trim().length < 1 ||
    decoded.payout_id.length > 64 ||
    SECRET_PREFIX_RE.test(decoded.payout_id)
  ) {
    wireFail(CAPABILITY_PAYOUT_V1_SCHEMA, "invalid_payout_fields", "Invalid amount_sat, held_after_msat, author_pubkey, receipts_digest, or payout_id.")
  }
  if (decoded.real_bitcoin_moved) {
    if (!isSafePositiveInt(decoded.settled_at) || !isNonZeroLowerHex64(decoded.settlement_commitment)) {
      wireFail(CAPABILITY_PAYOUT_V1_SCHEMA, "untruthful_real_bitcoin_moved", "real_bitcoin_moved === true requires settled_at > 0 and non-zero 64-hex settlement_commitment.")
    }
  } else if (!isSafeNonNegativeInt(decoded.settled_at, 0) || decoded.settlement_commitment !== "") {
    wireFail(CAPABILITY_PAYOUT_V1_SCHEMA, "dry_run_nonzero_settlement", 'real_bitcoin_moved === false requires settled_at === 0 and settlement_commitment === "".')
  }
  return decoded
}

export function encodeCapabilityPayoutV1Jcs(record: CapabilityPayoutV1): string {
  return canonicalizeJcs(validateCapabilityPayoutV1(record))
}
export function decodeCapabilityPayoutV1Jcs(json: string): CapabilityPayoutV1 {
  return validateCapabilityPayoutV1(parseStrictJsonWire(json, CAPABILITY_PAYOUT_V1_SCHEMA))
}

export const UsdCreditV1WorkKindSchema = Schema.Literals(["inference", "sandbox", "audio", "voice_live", "slack"])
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
  if (
    !isSafeNonNegativeInt(decoded.balance_usd_micros) ||
    !isSafeNonNegativeInt(decoded.hold_usd_micros) ||
    !isSafeNonNegativeInt(decoded.debit_usd_micros) ||
    !isSafeNonNegativeInt(decoded.refund_usd_micros) ||
    !isSafeNonNegativeInt(decoded.monthly_cap_usd_micros) ||
    !isSafeNonNegativeInt(decoded.spent_month_usd_micros)
  ) {
    wireFail(USD_CREDIT_V1_SCHEMA, "negative_usd_micros", "All USD-micros fields in openagents.pay.usd-credit.v1 must be integers >= 0.")
  }
  if (decoded.mode === "local" && (decoded.debit_usd_micros !== 0 || decoded.hold_usd_micros !== 0)) {
    wireFail(USD_CREDIT_V1_SCHEMA, "local_mode_nonzero_spend", 'mode === "local" enforces zero USD holds/debits (Local Zero-Spend Law).')
  }
  if (decoded.monthly_cap_usd_micros > 0 && decoded.spent_month_usd_micros + decoded.debit_usd_micros > decoded.monthly_cap_usd_micros) {
    wireFail(USD_CREDIT_V1_SCHEMA, "monthly_cap_exceeded", "Cumulative monthly spend exceeds monthly_cap_usd_micros.")
  }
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
        : new PluginWireValidationError({ schemaId: CAPABILITY_RECEIPT_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

export const decodeAuthorRoyaltyV1Effect = (raw: unknown): Effect.Effect<AuthorRoyaltyV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateAuthorRoyaltyV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: AUTHOR_ROYALTY_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

export const decodeCapabilityPayoutV1Effect = (raw: unknown): Effect.Effect<CapabilityPayoutV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateCapabilityPayoutV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: CAPABILITY_PAYOUT_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

export const decodeUsdCreditV1Effect = (raw: unknown): Effect.Effect<UsdCreditV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateUsdCreditV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: USD_CREDIT_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })
