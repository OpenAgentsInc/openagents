/**
 * Zero-Copy Virtual Bundled Core Plugin Catalog (`ZC-02` `#14969`, `ZC-03` `#14970`).
 *
 * Synthesizes deterministic in-memory `PluginManifestV2` and `ResolvedPluginSnapshot` entries
 * for bundled `first-party-effect` `psionic/*` plugins with:
 *   - `0` startup blob copies or filesystem writes on fresh `homeDir`
 *   - `< 1ms` cold-start overhead (`check-thin-core.mjs` `< 150ms` CLI budget)
 *   - Standalone single-file bundle compatibility (`dist/psionic-code.mjs`)
 *
 * Strictly imports ONLY `@openagentsinc/shared/core-plugin-catalog.ts` and `./manifest.ts`
 * so `manifest -> bundledCoreCatalog -> trustStore -> reconciler` stays 100% acyclic.
 */
import {
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  PLUGIN_MANIFEST_V2_SCHEMA,
  normalizePluginManifestToSnapshot,
  sha256HexJcs,
  validatePluginManifestV2,
  type PluginManifestV2,
  type ResolvedPluginSnapshot
} from "./manifest.ts"

export interface BundledCorePluginSpec {
  readonly pluginId: `psionic/${string}`
  readonly name: string
  readonly version: string
  readonly description: string
  readonly defaultEnabled: boolean
  readonly startupEstimatedTokens: number
  readonly dirName?: string | undefined
  readonly toolNames?: ReadonlyArray<string> | undefined
  readonly commandNames?: ReadonlyArray<string> | undefined
}

export interface VirtualBundledPluginEntry {
  readonly spec: BundledCorePluginSpec
  readonly pluginId: `psionic/${string}`
  readonly defaultEnabled: boolean
  readonly manifest: PluginManifestV2
  readonly releaseDigest: string
  readonly snapshot: ResolvedPluginSnapshot
  readonly sourceDir: string | null
}

export const BUNDLED_CORE_PLUGIN_SPECS: ReadonlyArray<BundledCorePluginSpec> =
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS.map((spec) => ({
    pluginId: spec.pluginId,
    name: spec.name,
    dirName: spec.dirName,
    version: spec.version,
    description: spec.description,
    defaultEnabled: spec.defaultEnabled,
    startupEstimatedTokens: spec.startupEstimatedTokens,
    toolNames: spec.toolNames
  }))

let testSpecsOverride: ReadonlyArray<BundledCorePluginSpec> | undefined
let cachedDefaultEntries: ReadonlyArray<VirtualBundledPluginEntry> | undefined
let cachedOverrideRef: ReadonlyArray<BundledCorePluginSpec> | undefined
let cachedOverrideEntries: ReadonlyArray<VirtualBundledPluginEntry> | undefined

/** Test-only hook for exercising virtual catalog behavior with custom specs. */
export function setTestBundledCoreSpecsOverride(
  specs: ReadonlyArray<BundledCorePluginSpec> | undefined
): void {
  testSpecsOverride = specs
  cachedOverrideRef = undefined
  cachedOverrideEntries = undefined
}

export function hasTestBundledCoreSpecsOverride(): boolean {
  return testSpecsOverride !== undefined
}

export function getActiveBundledCorePluginSpecs(): ReadonlyArray<BundledCorePluginSpec> {
  return testSpecsOverride ?? BUNDLED_CORE_PLUGIN_SPECS
}

function compileSpecToVirtualEntry(spec: BundledCorePluginSpec): VirtualBundledPluginEntry {
  const manifestInput = {
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    pluginId: spec.pluginId,
    namespace: "psionic",
    name: spec.name,
    version: spec.version,
    description: spec.description,
    trustTier: "first-party-effect" as const,
    startupEstimatedTokens: spec.startupEstimatedTokens,
    capabilities: {}
  }
  const manifest = validatePluginManifestV2(manifestInput)
  const releaseDigest = sha256HexJcs(manifest)
  const snapshot = normalizePluginManifestToSnapshot({
    manifest,
    releaseDigest,
    sourceFormat: "openagents-v2",
    quarantineState: { status: "clean", pendingItems: [] }
  })
  return {
    spec,
    pluginId: spec.pluginId,
    defaultEnabled: spec.defaultEnabled,
    manifest,
    releaseDigest,
    snapshot,
    sourceDir: null
  }
}

export function listVirtualBundledCorePlugins(): ReadonlyArray<VirtualBundledPluginEntry> {
  if (testSpecsOverride !== undefined) {
    if (cachedOverrideRef === testSpecsOverride && cachedOverrideEntries !== undefined) {
      return cachedOverrideEntries
    }
    cachedOverrideRef = testSpecsOverride
    cachedOverrideEntries = testSpecsOverride.map(compileSpecToVirtualEntry)
    return cachedOverrideEntries
  }
  if (cachedDefaultEntries !== undefined) {
    return cachedDefaultEntries
  }
  cachedDefaultEntries = BUNDLED_CORE_PLUGIN_SPECS.map(compileSpecToVirtualEntry)
  return cachedDefaultEntries
}

export function findVirtualBundledCorePlugin(
  pluginId: string
): VirtualBundledPluginEntry | undefined {
  const clean = pluginId.trim().toLowerCase()
  return listVirtualBundledCorePlugins().find((entry) => entry.pluginId === clean)
}

export function isVirtualBundledPluginId(pluginId: string): boolean {
  return findVirtualBundledCorePlugin(pluginId) !== undefined
}
