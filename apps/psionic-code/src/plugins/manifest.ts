/**
 * Stage 1 (`PLG-01`, `#14928`) — Unified 4-Tier `openagents-plugin.json` v2 Manifest Loader,
 * Legacy v1 (`agent-plugins.org/schemas/v1`) Normalizer, and `startupEstimatedTokens` Accounting.
 *
 * Strictly imports registered schema IDs and Effect `Schema` validators from
 * `@openagentsinc/shared/plugin-vnext.ts` (zero raw schema version literals, zero cloud URLs).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  EMPTY_PLUGIN_CAPABILITIES,
  PLUGIN_BUDGET_PROFILE_KINDS,
  PLUGIN_MANIFEST_V2_SCHEMA,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  PLUGIN_SOURCE_FORMATS,
  PLUGIN_TRUST_TIER_RANK,
  PLUGIN_TRUST_TIERS,
  PLUGIN_UI_SURFACES,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  PartialPluginCapabilitiesSpecSchema,
  PluginAgentProfileCartridgeRefSchema,
  PluginAgentProfileDelegationDefaultsSchema,
  PluginAgentProfileSlotSchema,
  PluginBudgetProfileKindSchema,
  PluginCapabilitiesSpecSchema,
  PluginDependencyRefSchema,
  PluginGrantRecordSchema,
  PluginManifestV2Schema,
  PluginManifestValidationError,
  PluginPricingSpecSchema,
  PluginTrustTierSchema,
  QuarantineItemSchema,
  QUARANTINE_KINDS,
  QuarantineKindSchema,
  ResolvedPluginSnapshotSchema,
  assertCapabilitiesFitTrustTier,
  buildQuarantineCapabilityKey,
  buildQuarantineMarkerFile,
  canonicalizeJcs,
  clampPluginAgentProfileToPolicy,
  decodePluginManifestV2Effect,
  decodeResolvedPluginSnapshotEffect,
  formatCapabilityProvenancePill,
  formatUsdMicrosExact,
  isLowerHex64,
  isNonZeroLowerHex64,
  isValidNipCapCoord,
  isValidNipExtCoord,
  isValidPluginId,
  isValidSemver,
  makeDefaultZeroSpendGrant,
  normalizePluginCapabilities,
  normalizePluginManifestToSnapshot,
  sha256HexJcs,
  validatePluginDependencies,
  validatePluginGrantRecord,
  validatePluginManifestV2,
  validatePluginPricingSpec,
  validateResolvedPluginSnapshot,
  type CapabilityProvenanceItem,
  type ClampedPluginAgentProfile,
  type PartialPluginCapabilitiesSpecSchema as PartialPluginCapabilitiesSpecSchemaType,
  type PluginAgentProfileCartridgeRef,
  type PluginAgentProfileDelegationDefaults,
  type PluginAgentProfilePolicyClampInput,
  type PluginAgentProfileSlot,
  type PluginAgentSlot,
  type PluginBudgetProfileKind,
  type PluginCapabilitiesSpec,
  type PluginCliShimSlot,
  type PluginCommandSlot,
  type PluginDependencyRef,
  type PluginEvalSuiteSlot,
  type PluginGrantRecord,
  type PluginHookSlot,
  type PluginLspServerSlot,
  type PluginManifestV2,
  type PluginMcpServerSlot,
  type PluginModSlot,
  type PluginPricingSpec,
  type PluginSkillSlot,
  type PluginSourceFormat,
  type PluginTrustTier,
  type PluginUiAppSlot,
  type PluginUiSurface,
  type QuarantineItem,
  type QuarantineKind,
  type ResolvedPluginSnapshot,
  type TrustLifecycleStep
} from "@openagentsinc/shared/plugin-vnext.ts"

export {
  DEFAULT_FREE_PLUGIN_PRICING,
  EMPTY_PLUGIN_CAPABILITIES,
  PLUGIN_BUDGET_PROFILE_KINDS,
  PLUGIN_MANIFEST_V2_SCHEMA,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  PLUGIN_SOURCE_FORMATS,
  PLUGIN_TRUST_TIER_RANK,
  PLUGIN_TRUST_TIERS,
  PLUGIN_UI_SURFACES,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  PartialPluginCapabilitiesSpecSchema,
  PluginAgentProfileCartridgeRefSchema,
  PluginAgentProfileDelegationDefaultsSchema,
  PluginAgentProfileSlotSchema,
  PluginBudgetProfileKindSchema,
  PluginCapabilitiesSpecSchema,
  PluginDependencyRefSchema,
  PluginGrantRecordSchema,
  PluginManifestV2Schema,
  PluginManifestValidationError,
  PluginPricingSpecSchema,
  PluginTrustTierSchema,
  QuarantineItemSchema,
  QUARANTINE_KINDS,
  QuarantineKindSchema,
  ResolvedPluginSnapshotSchema,
  assertCapabilitiesFitTrustTier,
  buildQuarantineCapabilityKey,
  buildQuarantineMarkerFile,
  canonicalizeJcs,
  clampPluginAgentProfileToPolicy,
  decodePluginManifestV2Effect,
  decodeResolvedPluginSnapshotEffect,
  formatCapabilityProvenancePill,
  formatUsdMicrosExact,
  isLowerHex64,
  isNonZeroLowerHex64,
  isValidNipCapCoord,
  isValidNipExtCoord,
  isValidPluginId,
  isValidSemver,
  makeDefaultZeroSpendGrant,
  normalizePluginCapabilities,
  normalizePluginManifestToSnapshot,
  sha256HexJcs,
  validatePluginDependencies,
  validatePluginGrantRecord,
  validatePluginManifestV2,
  validatePluginPricingSpec,
  validateResolvedPluginSnapshot
}
export type {
  CapabilityProvenanceItem,
  ClampedPluginAgentProfile,
  PartialPluginCapabilitiesSpecSchemaType,
  PluginAgentProfileCartridgeRef,
  PluginAgentProfileDelegationDefaults,
  PluginAgentProfilePolicyClampInput,
  PluginAgentProfileSlot,
  PluginAgentSlot,
  PluginBudgetProfileKind,
  PluginCapabilitiesSpec,
  PluginCliShimSlot,
  PluginCommandSlot,
  PluginDependencyRef,
  PluginEvalSuiteSlot,
  PluginGrantRecord,
  PluginHookSlot,
  PluginLspServerSlot,
  PluginManifestV2,
  PluginMcpServerSlot,
  PluginModSlot,
  PluginPricingSpec,
  PluginSkillSlot,
  PluginSourceFormat,
  PluginTrustTier,
  PluginUiAppSlot,
  PluginUiSurface,
  QuarantineItem,
  QuarantineKind,
  ResolvedPluginSnapshot,
  TrustLifecycleStep
}

export const OPENAGENTS_PLUGIN_MANIFEST_FILENAMES = [
  "openagents-plugin.json",
  "plugin.json"
] as const

const SLUG_RE = /^[a-z0-9-]+$/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function sha256HexUtf8(input: string | Uint8Array): string {
  return crypto.createHash("sha256").update(input).digest("hex")
}

export function sanitizeSlugSegment(raw: string, fallback = "plugin"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  return cleaned.length > 0 && SLUG_RE.test(cleaned) ? cleaned : fallback
}

/**
 * Deterministic token cost estimator (`muse-code` pattern) for skill/command/manifest metadata
 * loaded before capability activation (~4 UTF-8 bytes per token, minimum 1 when non-empty).
 */
export function estimatePluginTokens(text: string): number {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 0
  const byteLength = Buffer.byteLength(trimmed, "utf8")
  return Math.max(1, Math.ceil(byteLength / 4))
}

/**
 * Computes aggregate `startupEstimatedTokens` across a plugin's skills, commands, agents,
 * MCP server descriptors, and summary description before activation.
 */
export function computeManifestStartupEstimatedTokens(input: {
  readonly description?: string | undefined
  readonly capabilities?: Partial<PluginCapabilitiesSpec> | undefined
}): number {
  const caps = normalizePluginCapabilities(input.capabilities)
  let total = input.description ? estimatePluginTokens(input.description) : 0
  for (const skill of caps.skills) {
    total += Math.max(0, Math.trunc(skill.estimatedTokens))
  }
  total += caps.commands.length * 18
  total += caps.agents.length * 24
  total += caps.mcpServers.length * 32
  total += caps.mods.length * 28
  total += caps.cliShims.length * 16
  return total
}

export interface LegacyV1NormalizeOptions {
  readonly defaultNamespace?: string | undefined
  readonly defaultTrustTier?: PluginTrustTier | undefined
}

/**
 * Normalizes a legacy `agent-plugins.org/schemas/v1/plugin.schema.json` manifest into a
 * validated `PluginManifestV2` (`SPEC.md` §2.2).
 */
export function normalizeLegacyPluginManifestV1ToV2(
  raw: unknown,
  options: LegacyV1NormalizeOptions = {}
): PluginManifestV2 {
  if (!isPlainRecord(raw)) {
    throw new PluginManifestValidationError({
      reason: "invalid_manifest_root",
      message: "Plugin manifest must be a JSON object."
    })
  }

  const rawName = typeof raw["name"] === "string" ? raw["name"].trim() : ""
  if (!rawName) {
    throw new PluginManifestValidationError({
      reason: "missing_manifest_name",
      message: "Legacy v1 plugin manifest requires a non-empty string 'name'."
    })
  }

  let namespace = sanitizeSlugSegment(
    typeof raw["namespace"] === "string"
      ? raw["namespace"]
      : options.defaultNamespace ?? "community",
    "community"
  )
  let name = sanitizeSlugSegment(rawName, "extension")
  if (rawName.includes("/")) {
    const [nsPart, namePart] = rawName.split("/", 2)
    namespace = sanitizeSlugSegment(nsPart ?? namespace, namespace)
    name = sanitizeSlugSegment(namePart ?? name, name)
  }
  const pluginId = `${namespace}/${name}`
  const version =
    typeof raw["version"] === "string" && isValidSemver(raw["version"].trim())
      ? raw["version"].trim()
      : "0.1.0"
  const description =
    typeof raw["description"] === "string" && raw["description"].trim().length > 0
      ? raw["description"].trim()
      : undefined

  const skills: Array<PluginSkillSlot> = []
  if (Array.isArray(raw["skills"])) {
    for (const entry of raw["skills"]) {
      if (!isPlainRecord(entry)) continue
      const skillId = sanitizeSlugSegment(
        typeof entry["id"] === "string"
          ? entry["id"]
          : typeof entry["name"] === "string"
            ? entry["name"]
            : "skill",
        "skill"
      )
      let relPath = typeof entry["path"] === "string" ? entry["path"].trim() : ""
      if (!relPath && typeof entry["url"] === "string") {
        try {
          const parsedUrl = new URL(entry["url"])
          relPath = parsedUrl.pathname.replace(/^\/+/, "")
        } catch {
          relPath = `skills/${skillId}/SKILL.md`
        }
      }
      if (!relPath) relPath = `skills/${skillId}/SKILL.md`
      relPath = relPath.replace(/^\/+/, "")
      const estTokens =
        typeof entry["estimatedTokens"] === "number" &&
        Number.isInteger(entry["estimatedTokens"]) &&
        entry["estimatedTokens"] >= 0
          ? entry["estimatedTokens"]
          : 120
      skills.push({
        id: skillId,
        path: relPath,
        estimatedTokens: estTokens
      })
    }
  }

  const mcpServers: Array<PluginMcpServerSlot> = []
  if (isPlainRecord(raw["mcpServers"])) {
    for (const [serverKey, serverVal] of Object.entries(raw["mcpServers"])) {
      if (!isPlainRecord(serverVal)) continue
      const id = sanitizeSlugSegment(serverKey, "mcp")
      const hasCommand =
        (typeof serverVal["command"] === "string" && serverVal["command"].trim().length > 0) ||
        (Array.isArray(serverVal["command"]) && serverVal["command"].length > 0)
      const rawType =
        typeof serverVal["transport"] === "string"
          ? serverVal["transport"].toLowerCase()
          : typeof serverVal["type"] === "string"
            ? serverVal["type"].toLowerCase()
            : undefined
      // Any server carrying a `command` is ALWAYS classified as `stdio` (`C2-08` anti-smuggling)
      const transport: "http" | "stdio" = hasCommand
        ? "stdio"
        : rawType === "http" ||
            rawType === "streamable-http" ||
            rawType === "remote" ||
            typeof serverVal["url"] === "string"
          ? "http"
          : "stdio"
      const digest = sha256HexJcs({
        id,
        transport,
        spec: serverVal
      })
      mcpServers.push({
        id,
        transport,
        sha256: digest
      })
    }
  }

  const inferredTier: PluginTrustTier =
    options.defaultTrustTier ?? (mcpServers.length > 0 ? "declarative" : "data")
  const capabilities: Partial<PluginCapabilitiesSpec> = {
    ...(skills.length > 0 ? { skills } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {})
  }

  const startupEstimatedTokens = computeManifestStartupEstimatedTokens({
    description,
    capabilities
  })

  const candidate: PluginManifestV2 = {
    ...(typeof raw["$schema"] === "string" ? { $schema: raw["$schema"] } : {}),
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    pluginId,
    namespace,
    name,
    version,
    ...(description !== undefined ? { description } : {}),
    ...(typeof raw["homepage"] === "string" ? { homepage: raw["homepage"] } : {}),
    ...(typeof raw["repository"] === "string" ? { repository: raw["repository"] } : {}),
    ...(typeof raw["license"] === "string" ? { license: raw["license"] } : {}),
    trustTier: inferredTier,
    startupEstimatedTokens,
    capabilities
  }

  return validatePluginManifestV2(candidate)
}

export interface ParsePluginManifestOptions extends LegacyV1NormalizeOptions {
  /** Allow upgrading legacy `agent-plugins.org/schemas/v1` manifests that omit `schema`. */
  readonly allowLegacyV1?: boolean | undefined
  /** Recompute `startupEstimatedTokens` when manifest sets `0` despite non-empty capabilities. */
  readonly recomputeZeroTokens?: boolean | undefined
}

/**
 * Parses and validates an `openagents-plugin.json` v2 object (or normalizes legacy v1 when
 * `allowLegacyV1 === true`). Strictly enforces excess-property rejection and 4-tier privilege ceilings.
 */
export function parsePluginManifestObject(
  raw: unknown,
  options: ParsePluginManifestOptions = {}
): PluginManifestV2 {
  if (!isPlainRecord(raw)) {
    throw new PluginManifestValidationError({
      reason: "invalid_manifest_root",
      message: "Plugin manifest must be a JSON object."
    })
  }

  if (raw["schema"] === undefined && options.allowLegacyV1 === true) {
    return normalizeLegacyPluginManifestV1ToV2(raw, options)
  }

  const validated = validatePluginManifestV2(raw)
  if (options.recomputeZeroTokens !== false && validated.startupEstimatedTokens === 0) {
    const computed = computeManifestStartupEstimatedTokens({
      description: validated.description,
      capabilities: validated.capabilities
    })
    if (computed > 0) {
      return validatePluginManifestV2({
        ...validated,
        startupEstimatedTokens: computed
      })
    }
  }
  return validated
}

/**
 * Resolves the canonical manifest path inside `pluginDir` (`openagents-plugin.json` preferred,
 * falling back to `plugin.json` when it carries `PLUGIN_MANIFEST_V2_SCHEMA` or `allowLegacyV1`).
 */
export function resolvePluginManifestPath(pluginDir: string): string | undefined {
  const resolvedRoot = path.resolve(pluginDir)
  for (const filename of OPENAGENTS_PLUGIN_MANIFEST_FILENAMES) {
    const candidate = path.join(resolvedRoot, filename)
    try {
      const stat = fs.lstatSync(candidate)
      if (stat.isFile() && !stat.isSymbolicLink()) {
        return candidate
      }
    } catch {
      // Try next filename
    }
  }
  return undefined
}

export function loadPluginManifestFile(
  manifestPath: string,
  options: ParsePluginManifestOptions = {}
): PluginManifestV2 {
  let rawText: string
  try {
    const stat = fs.lstatSync(manifestPath)
    if (stat.isSymbolicLink()) {
      throw new PluginManifestValidationError({
        reason: "manifest_symlink_forbidden",
        message: `Refused symlinked plugin manifest at '${manifestPath}'.`
      })
    }
    if (!stat.isFile()) {
      throw new PluginManifestValidationError({
        reason: "manifest_not_regular_file",
        message: `Plugin manifest '${manifestPath}' must be a regular file.`
      })
    }
    if (stat.size > 512 * 1024) {
      throw new PluginManifestValidationError({
        reason: "manifest_exceeds_size_cap",
        message: `Plugin manifest '${manifestPath}' exceeds 512 KiB limit.`
      })
    }
    rawText = fs.readFileSync(manifestPath, "utf8")
  } catch (err) {
    if (err instanceof PluginManifestValidationError) throw err
    throw new PluginManifestValidationError({
      reason: "manifest_read_failed",
      message: `Unable to read plugin manifest '${manifestPath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    throw new PluginManifestValidationError({
      reason: "manifest_invalid_json",
      message: `Invalid JSON in plugin manifest '${manifestPath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }

  return parsePluginManifestObject(parsed, options)
}

export const loadPluginManifestFileEffect = (
  manifestPath: string,
  options: ParsePluginManifestOptions = {}
): Effect.Effect<PluginManifestV2, PluginManifestValidationError> =>
  Effect.try({
    try: () => loadPluginManifestFile(manifestPath, options),
    catch: (err) =>
      err instanceof PluginManifestValidationError
        ? err
        : new PluginManifestValidationError({
            reason: "manifest_load_failed",
            message: String(err)
          })
  })

export {
  DEFAULT_FENIX_WASI_BUDGETS,
  FENIX_TIER1_CARTRIDGE_CATALOG,
  assertValidFenixWasiBudgets,
  buildFenixNamespaceFromPluginGrant,
  buildFenixPluginHttpEgressPolicy,
  buildSanitizedWasiTrapDump,
  createFenixPluginCallContext,
  encodeSignedPmw1Cartridge,
  verifyWasmCartridgeArtifact,
  withFenixPluginCallContext,
  type FenixGrantMountRule,
  type FenixGrantNamespaceProjection,
  type FenixPluginCallContext,
  type FenixPluginHttpEgressPolicy,
  type FenixWasiDualBudgets,
  type FenixWasiTrapDump,
  type Pmw1CartridgeMetadata,
  type VerifiedWasmCartridge
} from "@openagentsinc/agent/fenix/pluginUnification.ts"
