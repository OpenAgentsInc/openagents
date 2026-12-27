/**
 * Layer 2 — Enterprise Managed Policy loader (4-source first-wins), 5-Tier Permission
 * Precedence Engine (`Tier 5 Admin > Tier 4 User > Tier 3 Workspace > Tier 2 Plugin > Tier 1 Default`),
 * Hard Tier-2 Plugin Rule Clamping (`#14929` `PLG-02`), Subagent Meet Lattice
 * (`Principal ⊓ Workspace ⊓ Session`), and `shadow()` Dry-Run Telemetry Mode.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { cloudCapabilities } from "#capabilities/cloud"
import type { DiscoveredLocalMcpServer } from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import {
  DESCENDING_POLICY_TIERS, PLUGIN_POLICY_CLAMPED_EVENT, POLICY_TIER_PRECEDENCE_RANK, PolicyTier,
  SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT, clampTier2PluginRule, computeSubagentMeetMode,
  inheritMcpConfig, isEnginePathWithinRoots, isHardProtectedHookWritePath as baseIsHardProtectedHookWritePath,
  isProtectedEngineWritePath as baseIsProtectedEngineWritePath, parseEnginePermissionMode,
  resolveRulePolicyTier, wrapPermissionServiceWithShadowPolicy,
  type AuthorizeSubagentSpawnInput, type AuthorizeSubagentSpawnResult,
  type EnginePermissionBehavior, type EnginePermissionMode, type EnginePermissionRule,
  type EnginePermissionRuleSource, type EnginePermissionVerdict, type EngineShadowPolicyEvent,
  type InheritMcpConfigResult, type ParentMcpInheritanceSnapshot, type PinnedMcpServerGrant,
  type PluginPolicyClampResult, type PluginRuleClampOutcome, type PolicyShadowDiff,
  type RequestedSubagentSpawnConfig, type ShadowPermissionPolicyOptions
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import {
  globLikePermissionMatch, matchesToolNameOrNamespacePattern
} from "@openagentsinc/agent/sandbox/hostShellSandboxPolicy.ts"
import * as Schema from "effect/Schema"
import { parsePermissionRulesFromSettingsJson, type PermissionRule } from "../chat/permissions.ts"
import { parseHookDefinitionsFromSettingsJson, type HookDefinition } from "../hooks/schema.ts"
import { deepMergeSettings, type SettingsPermissionsBlock } from "../runtime/settingsCascade.ts"

export {
  DESCENDING_POLICY_TIERS, PLUGIN_POLICY_CLAMPED_EVENT, POLICY_TIER_PRECEDENCE_RANK, PolicyTier,
  SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT, clampTier2PluginRule, computeSubagentMeetMode,
  inheritMcpConfig, wrapPermissionServiceWithShadowPolicy,
  type AuthorizeSubagentSpawnInput, type AuthorizeSubagentSpawnResult,
  type EnginePermissionBehavior, type EnginePermissionMode, type EnginePermissionRule,
  type EnginePermissionRuleSource, type EnginePermissionVerdict, type EngineShadowPolicyEvent,
  type InheritMcpConfigResult, type ParentMcpInheritanceSnapshot, type PinnedMcpServerGrant,
  type PluginPolicyClampResult, type PluginRuleClampOutcome, type PolicyShadowDiff,
  type RequestedSubagentSpawnConfig, type ShadowPermissionPolicyOptions
}

export type EnterprisePolicySourceTier = "remote" | "os-mdm" | "managed-files" | "windows-hkcu" | "none"

export interface EnterpriseManagedPolicyTelemetry {
  readonly enabled?: boolean | undefined; readonly otlpEndpoint?: string | undefined; readonly headers?: Readonly<Record<string, string>> | undefined
}
export interface EnterpriseManagedPolicyDelegation {
  readonly allowPaidCredits?: boolean | undefined; readonly allowExternalHarness?: boolean | undefined
  readonly disallowedHarnesses?: ReadonlyArray<string> | undefined; readonly maxSessionSpendUsdCeiling?: number | undefined
  readonly maxSubagentSpendUsdCeiling?: number | undefined; readonly requireSensitiveDataBlock?: boolean | undefined
}
export interface EnterpriseManagedPolicy {
  readonly schemaVersion?: number | undefined; readonly organizationId?: string | undefined
  readonly forceRemoteSettingsRefresh?: boolean | undefined; readonly allowManagedPermissionRulesOnly?: boolean | undefined
  readonly allowManagedHooksOnly?: boolean | undefined; readonly allowManagedMcpServersOnly?: boolean | undefined
  readonly enforceAvailableModels?: ReadonlyArray<string> | undefined; readonly deniedModels?: ReadonlyArray<string> | undefined
  readonly allowedProviders?: ReadonlyArray<string> | undefined; readonly disabled?: boolean | undefined
  readonly disabledReason?: string | undefined; readonly requiredMinimumVersion?: string | undefined
  readonly requiredMaximumVersion?: string | undefined; readonly permissions?: SettingsPermissionsBlock | undefined
  readonly hooks?: Readonly<Record<string, unknown>> | ReadonlyArray<HookDefinition> | undefined
  readonly mcpServers?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly managedMcpServers?: ReadonlyArray<string> | undefined; readonly deniedMcpServers?: ReadonlyArray<string> | undefined
  readonly telemetry?: EnterpriseManagedPolicyTelemetry | undefined; readonly delegation?: EnterpriseManagedPolicyDelegation | undefined
  readonly raw?: Readonly<Record<string, unknown>> | undefined
}
export interface EnterprisePolicyDiskCache {
  readonly url: string; readonly etag?: string | undefined; readonly fetchedAt: string; readonly policy: Readonly<Record<string, unknown>>
}
export interface LoadEnterpriseManagedPolicyOptions {
  readonly homeDir?: string | undefined; readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly remotePolicyUrl?: string | undefined
  readonly remoteAuthToken?: string | undefined; readonly remoteTimeoutMs?: number | undefined
  readonly forceRemoteSettingsRefresh?: boolean | undefined; readonly cachePath?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined; readonly macOsMdmPlistPath?: string | undefined
  readonly readOsMdmPolicy?: (() => Promise<Readonly<Record<string, unknown>> | undefined> | Readonly<Record<string, unknown>> | undefined) | undefined
  readonly managedSettingsDir?: string | undefined; readonly managedSettingsPath?: string | undefined
  readonly readWindowsHkcuPolicy?: (() => Promise<Readonly<Record<string, unknown>> | undefined> | Readonly<Record<string, unknown>> | undefined) | undefined
  readonly execFileSyncImpl?: typeof execFileSync | undefined; readonly disableSystemProbes?: boolean | undefined
}
export interface LoadLocalEnterpriseManagedPolicySyncOptions {
  readonly cwd?: string | undefined; readonly homeDir?: string | undefined; readonly systemPolicyDir?: string | undefined
  readonly managedSettingsDir?: string | undefined; readonly managedSettingsPath?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly platform?: NodeJS.Platform | undefined
  readonly macOsMdmPlistPath?: string | undefined
  readonly readOsMdmPolicySync?: (() => Readonly<Record<string, unknown>> | undefined) | undefined
  readonly readWindowsHkcuPolicySync?: (() => Readonly<Record<string, unknown>> | undefined) | undefined
  readonly execFileSyncImpl?: typeof execFileSync | undefined; readonly disableSystemProbes?: boolean | undefined
}
export interface LoadEnterpriseManagedPolicyResult {
  readonly ok: boolean; readonly blocked: boolean; readonly source: EnterprisePolicySourceTier
  readonly policy?: EnterpriseManagedPolicy | undefined; readonly etag?: string | undefined
  readonly fromCache?: boolean | undefined; readonly notModified?: boolean | undefined
  readonly loadedFiles: ReadonlyArray<string>; readonly warnings: ReadonlyArray<string>; readonly error?: string | undefined
}
export type EnterprisePolicyViolationCode =
  | "org_disabled" | "version_below_minimum" | "version_above_maximum"
  | "provider_not_allowed" | "model_denied" | "model_not_in_allowlist"
export type EnterprisePolicyErrorCode = EnterprisePolicyViolationCode | "remote_refresh_required"
export interface EnterprisePolicyViolation { readonly code: EnterprisePolicyViolationCode; readonly message: string }
export interface ModelGovernanceCheckResult {
  readonly allowed: boolean; readonly code?: "provider_not_allowed" | "model_denied" | "model_not_in_allowlist" | undefined; readonly reason?: string | undefined
}
export interface VersionPinCheckResult {
  readonly allowed: boolean; readonly code?: "version_below_minimum" | "version_above_maximum" | undefined; readonly reason?: string | undefined
}
export interface EnterprisePolicyLockouts {
  readonly allowManagedPermissionRulesOnly: boolean; readonly allowManagedHooksOnly: boolean; readonly allowManagedMcpServersOnly: boolean
}
export interface EnterprisePolicyEvaluation {
  readonly allowed: boolean; readonly blockedByKillSwitch: boolean; readonly blockedByVersion: boolean; readonly blockedByModel: boolean
  readonly violations: ReadonlyArray<EnterprisePolicyViolation>; readonly lockouts: EnterprisePolicyLockouts
}

const EnterprisePolicyErrorCodeSchema = Schema.Literals([
  "org_disabled", "version_below_minimum", "version_above_maximum",
  "provider_not_allowed", "model_denied", "model_not_in_allowlist", "remote_refresh_required"
])

export interface EnterprisePolicyErrorProps {
  readonly code: EnterprisePolicyErrorCode
  readonly message: string
}

class EnterprisePolicyErrorBase extends Schema.TaggedError<EnterprisePolicyErrorBase>()(
  "EnterprisePolicyError",
  { code: EnterprisePolicyErrorCodeSchema, message: Schema.String }
) {}
export type EnterprisePolicyError = EnterprisePolicyErrorBase
export interface EnterprisePolicyErrorConstructor {
  new (code: EnterprisePolicyErrorCode, message: string): EnterprisePolicyErrorBase
  new (props: EnterprisePolicyErrorProps): EnterprisePolicyErrorBase
}
export const EnterprisePolicyError = new Proxy(EnterprisePolicyErrorBase, {
  construct(Target, args, newTarget) {
    if (typeof args[0] === "string") {
      return Reflect.construct(Target, [{ code: args[0] as EnterprisePolicyErrorCode, message: String(args[1] ?? "") }], newTarget)
    }
    return Reflect.construct(Target, args, newTarget)
  }
}) as typeof EnterprisePolicyErrorBase & EnterprisePolicyErrorConstructor

export const DEFAULT_MACOS_MDM_PLIST_PATH =
  "/Library/Managed Preferences/com.openagents.psionic-code.plist"

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asStringArray(value: unknown): ReadonlyArray<string> | undefined {
  if (!Array.isArray(value)) return undefined
  const out: Array<string> = []
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) out.push(item.trim())
  }
  return out
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function asNonNegFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function resolveManagedPolicyCachePath(homeDir: string = os.homedir(), overridePath?: string): string {
  if (overridePath && overridePath.trim().length > 0) return path.resolve(overridePath)
  return path.join(homeDir, ".openagents", "psionic-code", "managed-policy-cache.json")
}

export function resolveDefaultManagedSettingsDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  if (platform === "darwin") return "/Library/Application Support/OpenAgents"
  if (platform === "win32") return path.join(env["ProgramData"] || "C:\\ProgramData", "OpenAgents")
  return "/etc/openagents"
}

export function normalizeEnterpriseManagedPolicy(raw: Readonly<Record<string, unknown>>): EnterpriseManagedPolicy {
  const source: Record<string, unknown> = isPlainObject(raw["managedPolicy"])
    ? { ...raw, ...(raw["managedPolicy"] as Record<string, unknown>) } : { ...raw }
  const schemaVersion = typeof source["schemaVersion"] === "number" && Number.isInteger(source["schemaVersion"]) ? source["schemaVersion"] : undefined

  let telemetry: EnterpriseManagedPolicyTelemetry | undefined
  if (isPlainObject(source["telemetry"])) {
    const t = source["telemetry"]
    let headers: Record<string, string> | undefined
    if (isPlainObject(t["headers"])) {
      headers = {}; for (const [k, v] of Object.entries(t["headers"])) if (typeof v === "string") headers[k] = v
    }
    const tEnabled = asOptionalBoolean(t["enabled"]), tOtlp = asOptionalString(t["otlpEndpoint"])
    telemetry = { ...(tEnabled !== undefined ? { enabled: tEnabled } : {}), ...(tOtlp !== undefined ? { otlpEndpoint: tOtlp } : {}), ...(headers !== undefined ? { headers } : {}) }
  }

  let delegation: EnterpriseManagedPolicyDelegation | undefined
  if (isPlainObject(source["delegation"])) {
    const d = source["delegation"]
    const allowPaid = asOptionalBoolean(d["allowPaidCredits"]), allowExt = asOptionalBoolean(d["allowExternalHarness"])
    const disallowed = asStringArray(d["disallowedHarnesses"]), maxSess = asNonNegFiniteNumber(d["maxSessionSpendUsdCeiling"])
    const maxSub = asNonNegFiniteNumber(d["maxSubagentSpendUsdCeiling"]), reqSens = asOptionalBoolean(d["requireSensitiveDataBlock"])
    delegation = {
      ...(allowPaid !== undefined ? { allowPaidCredits: allowPaid } : {}), ...(allowExt !== undefined ? { allowExternalHarness: allowExt } : {}),
      ...(disallowed !== undefined ? { disallowedHarnesses: disallowed } : {}), ...(maxSess !== undefined ? { maxSessionSpendUsdCeiling: maxSess } : {}),
      ...(maxSub !== undefined ? { maxSubagentSpendUsdCeiling: maxSub } : {}), ...(reqSens !== undefined ? { requireSensitiveDataBlock: reqSens } : {})
    }
  }

  const permissions = isPlainObject(source["permissions"]) ? (source["permissions"] as SettingsPermissionsBlock) : undefined
  const hooks = isPlainObject(source["hooks"]) || Array.isArray(source["hooks"]) ? (source["hooks"] as Readonly<Record<string, unknown>> | ReadonlyArray<HookDefinition>) : undefined
  const mcpServers = isPlainObject(source["mcpServers"]) || Array.isArray(source["mcpServers"])
    ? (source["mcpServers"] as Readonly<Record<string, Readonly<Record<string, unknown>>>> | ReadonlyArray<Readonly<Record<string, unknown>>>) : undefined

  const orgId = asOptionalString(source["organizationId"]), forceRefresh = asOptionalBoolean(source["forceRemoteSettingsRefresh"])
  const allowRulesOnly = asOptionalBoolean(source["allowManagedPermissionRulesOnly"]), allowHooksOnly = asOptionalBoolean(source["allowManagedHooksOnly"])
  const allowMcpOnly = asOptionalBoolean(source["allowManagedMcpServersOnly"]), enforceModels = asStringArray(source["enforceAvailableModels"])
  const deniedModels = asStringArray(source["deniedModels"]), allowedProviders = asStringArray(source["allowedProviders"])
  const disabled = asOptionalBoolean(source["disabled"]), disabledReason = asOptionalString(source["disabledReason"])
  const minVer = asOptionalString(source["requiredMinimumVersion"]), maxVer = asOptionalString(source["requiredMaximumVersion"])
  const managedMcp = asStringArray(source["managedMcpServers"]), deniedMcp = asStringArray(source["deniedMcpServers"])

  return {
    ...(schemaVersion !== undefined ? { schemaVersion } : {}), ...(orgId !== undefined ? { organizationId: orgId } : {}),
    ...(forceRefresh !== undefined ? { forceRemoteSettingsRefresh: forceRefresh } : {}), ...(allowRulesOnly !== undefined ? { allowManagedPermissionRulesOnly: allowRulesOnly } : {}),
    ...(allowHooksOnly !== undefined ? { allowManagedHooksOnly: allowHooksOnly } : {}), ...(allowMcpOnly !== undefined ? { allowManagedMcpServersOnly: allowMcpOnly } : {}),
    ...(enforceModels !== undefined ? { enforceAvailableModels: enforceModels } : {}), ...(deniedModels !== undefined ? { deniedModels } : {}),
    ...(allowedProviders !== undefined ? { allowedProviders } : {}), ...(disabled !== undefined ? { disabled } : {}),
    ...(disabledReason !== undefined ? { disabledReason } : {}), ...(minVer !== undefined ? { requiredMinimumVersion: minVer } : {}),
    ...(maxVer !== undefined ? { requiredMaximumVersion: maxVer } : {}), ...(permissions !== undefined ? { permissions } : {}),
    ...(hooks !== undefined ? { hooks } : {}), ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(managedMcp !== undefined ? { managedMcpServers: managedMcp } : {}), ...(deniedMcp !== undefined ? { deniedMcpServers: deniedMcp } : {}),
    ...(telemetry !== undefined ? { telemetry } : {}), ...(delegation !== undefined ? { delegation } : {}), raw: source
  }
}

function readDiskCache(cachePath: string): EnterprisePolicyDiskCache | undefined {
  try {
    if (!fs.existsSync(cachePath)) return undefined
    const parsed: unknown = JSON.parse(fs.readFileSync(cachePath, "utf8"))
    if (!isPlainObject(parsed) || typeof parsed["url"] !== "string" || !isPlainObject(parsed["policy"])) return undefined
    return {
      url: parsed["url"], ...(typeof parsed["etag"] === "string" ? { etag: parsed["etag"] } : {}),
      fetchedAt: typeof parsed["fetchedAt"] === "string" ? parsed["fetchedAt"] : new Date(0).toISOString(), policy: parsed["policy"]
    }
  } catch { return undefined }
}

function writeDiskCache(cachePath: string, entry: EnterprisePolicyDiskCache): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 })
    const tmp = `${cachePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmp, cachePath)
  } catch { /* Non-fatal cache write failure */ }
}

function readMacOsMdmPlist(plistPath: string, execImpl: typeof execFileSync): Readonly<Record<string, unknown>> | undefined {
  if (!fs.existsSync(plistPath)) return undefined
  const stdout = execImpl("plutil", ["-convert", "json", "-o", "-", plistPath], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] })
  const parsed: unknown = JSON.parse(stdout)
  return isPlainObject(parsed) ? parsed : undefined
}

function parseWindowsRegQueryOutput(stdout: string): Readonly<Record<string, unknown>> | undefined {
  const out: Record<string, unknown> = {}
  for (const rawLine of stdout.split(/\r?\n/)) {
    const match = /^([^\s]+)\s+REG_(?:SZ|EXPAND_SZ|DWORD|QWORD)\s+(.+)$/.exec(rawLine.trim())
    if (!match) continue
    const key = match[1]!, value = match[2]!.trim()
    if (key.toLowerCase() === "policyjson") {
      try { const parsed: unknown = JSON.parse(value); if (isPlainObject(parsed)) return parsed } catch { /* ignore */ }
    }
    if (value === "0x1" || value.toLowerCase() === "true") out[key] = true
    else if (value === "0x0" || value.toLowerCase() === "false") out[key] = false
    else out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function readWindowsRegistryPolicy(
  hiveKey: "HKLM\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode" | "HKCU\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode",
  execImpl: typeof execFileSync
): Readonly<Record<string, unknown>> | undefined {
  try {
    return parseWindowsRegQueryOutput(execImpl("reg", ["query", hiveKey], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] }))
  } catch { return undefined }
}

function loadManagedFilesTier(baseFile: string, dropInDir: string, warnings: Array<string>): { readonly policy?: EnterpriseManagedPolicy | undefined; readonly loadedFiles: ReadonlyArray<string> } {
  let merged: Record<string, unknown> = {}
  const loadedFiles: Array<string> = []
  const readJsonObjectFile = (filePath: string): Record<string, unknown> | undefined => {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
      if (!isPlainObject(parsed)) { warnings.push(`Managed policy file '${filePath}' did not contain a JSON object.`); return undefined }
      return parsed
    } catch (err) {
      warnings.push(`Failed to read managed policy file '${filePath}': ${err instanceof Error ? err.message : String(err)}`)
      return undefined
    }
  }
  if (fs.existsSync(baseFile)) {
    const baseObj = readJsonObjectFile(baseFile)
    if (baseObj) { merged = deepMergeSettings(merged, baseObj); loadedFiles.push(baseFile) }
  }
  if (fs.existsSync(dropInDir)) {
    try {
      const entries = fs.readdirSync(dropInDir, { withFileTypes: true }).filter((d) => (d.isFile() || d.isSymbolicLink()) && d.name.endsWith(".json")).map((d) => d.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      for (const name of entries) {
        const dropInPath = path.join(dropInDir, name), obj = readJsonObjectFile(dropInPath)
        if (obj) { merged = deepMergeSettings(merged, obj); loadedFiles.push(dropInPath) }
      }
    } catch (err) { warnings.push(`Failed to scan managed settings drop-in directory '${dropInDir}': ${err instanceof Error ? err.message : String(err)}`) }
  }
  return loadedFiles.length === 0 ? { loadedFiles: [] } : { policy: normalizeEnterpriseManagedPolicy(merged), loadedFiles }
}

export async function loadEnterpriseManagedPolicy(options: LoadEnterpriseManagedPolicyOptions = {}): Promise<LoadEnterpriseManagedPolicyResult> {
  const env = options.env ?? process.env, platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? os.homedir(), execImpl = options.execFileSyncImpl ?? execFileSync
  const warnings: Array<string> = []

  const remoteUrl = cloudCapabilities.cloudEnabled ? options.remotePolicyUrl?.trim() || env["PSIONIC_MANAGED_POLICY_URL"]?.trim() : undefined
  if (remoteUrl && remoteUrl.length > 0) {
    const cachePath = resolveManagedPolicyCachePath(homeDir, options.cachePath)
    const cached = readDiskCache(cachePath)
    const matchingCache = cached && cached.url === remoteUrl ? cached : undefined
    const envForceRefresh = env["PSIONIC_FORCE_REMOTE_SETTINGS_REFRESH"] === "1" || env["PSIONIC_FORCE_REMOTE_SETTINGS_REFRESH"]?.toLowerCase() === "true"
    const forceRefresh = options.forceRemoteSettingsRefresh === true || envForceRefresh || matchingCache?.policy["forceRemoteSettingsRefresh"] === true
    const headers: Record<string, string> = { accept: "application/json" }
    const token = options.remoteAuthToken?.trim() || env["PSIONIC_MANAGED_POLICY_TOKEN"]?.trim()
    if (token) headers["authorization"] = `Bearer ${token}`
    if (matchingCache?.etag) headers["if-none-match"] = matchingCache.etag
    const fetchImpl = options.fetchImpl ?? fetch, timeoutMs = Math.max(500, options.remoteTimeoutMs ?? 10_000)

    const cachedFallback = (notModified: boolean, etagOverride?: string): LoadEnterpriseManagedPolicyResult => {
      const resolvedEtag = etagOverride ?? matchingCache!.etag
      return {
        ok: true, blocked: false, source: "remote", policy: normalizeEnterpriseManagedPolicy(matchingCache!.policy),
        ...(resolvedEtag !== undefined ? { etag: resolvedEtag } : {}), fromCache: true, notModified, loadedFiles: [cachePath], warnings
      }
    }
    const blockedResult = (error: string): LoadEnterpriseManagedPolicyResult => ({
      ok: false, blocked: true, source: "remote", loadedFiles: [], warnings, error
    })

    try {
      const response = await fetchImpl(remoteUrl, { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) })
      if (response.status === 304) {
        if (matchingCache) return cachedFallback(true, response.headers.get("etag") ?? undefined)
        const errMsg = `Remote managed policy returned 304 Not Modified without a local cache for '${remoteUrl}'.`
        if (forceRefresh) return blockedResult(errMsg); warnings.push(errMsg)
      } else if (response.ok) {
        const parsed: unknown = await response.json()
        if (!isPlainObject(parsed)) {
          const errMsg = `Remote managed policy at '${remoteUrl}' did not return a JSON object.`
          if (forceRefresh) return blockedResult(errMsg); warnings.push(errMsg)
        } else {
          const etag = response.headers.get("etag") ?? undefined
          writeDiskCache(cachePath, { url: remoteUrl, ...(etag !== undefined ? { etag } : {}), fetchedAt: new Date().toISOString(), policy: parsed })
          return {
            ok: true, blocked: false, source: "remote", policy: normalizeEnterpriseManagedPolicy(parsed),
            ...(etag !== undefined ? { etag } : {}), fromCache: false, notModified: false, loadedFiles: [cachePath], warnings
          }
        }
      } else {
        const errMsg = `Remote managed policy fetch failed with HTTP ${response.status} from '${remoteUrl}'.`
        if (forceRefresh) return blockedResult(`${errMsg} Startup blocked (forceRemoteSettingsRefresh=true).`)
        warnings.push(errMsg); if (matchingCache) return cachedFallback(false)
      }
    } catch (err) {
      const errMsg = `Remote managed policy fetch error for '${remoteUrl}': ${err instanceof Error ? err.message : String(err)}`
      if (forceRefresh) return blockedResult(`${errMsg} Startup blocked (forceRemoteSettingsRefresh=true).`)
      warnings.push(errMsg); if (matchingCache) return cachedFallback(false)
    }
  }

  try {
    let mdmRaw: Readonly<Record<string, unknown>> | undefined
    const mdmFiles: Array<string> = []
    if (options.readOsMdmPolicy) mdmRaw = await options.readOsMdmPolicy()
    else if (!options.disableSystemProbes) {
      if (platform === "darwin") {
        const plistPath = options.macOsMdmPlistPath ?? DEFAULT_MACOS_MDM_PLIST_PATH
        mdmRaw = readMacOsMdmPlist(plistPath, execImpl); if (mdmRaw) mdmFiles.push(plistPath)
      } else if (platform === "win32") mdmRaw = readWindowsRegistryPolicy("HKLM\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode", execImpl)
    }
    if (mdmRaw && isPlainObject(mdmRaw) && Object.keys(mdmRaw).length > 0) {
      return { ok: true, blocked: false, source: "os-mdm", policy: normalizeEnterpriseManagedPolicy(mdmRaw), loadedFiles: mdmFiles, warnings }
    }
  } catch (err) { warnings.push(`Failed to read OS MDM managed policy: ${err instanceof Error ? err.message : String(err)}`) }

  if (options.managedSettingsDir !== undefined || options.managedSettingsPath !== undefined || !options.disableSystemProbes) {
    const baseDir = options.managedSettingsDir ? path.resolve(options.managedSettingsDir)
      : options.managedSettingsPath ? path.dirname(path.resolve(options.managedSettingsPath)) : resolveDefaultManagedSettingsDir(platform, env)
    const baseFile = options.managedSettingsPath ? path.resolve(options.managedSettingsPath) : path.join(baseDir, "managed-settings.json")
    const filesResult = loadManagedFilesTier(baseFile, path.join(baseDir, "managed-settings.d"), warnings)
    if (filesResult.policy) return { ok: true, blocked: false, source: "managed-files", policy: filesResult.policy, loadedFiles: filesResult.loadedFiles, warnings }
  }

  try {
    let hkcuRaw: Readonly<Record<string, unknown>> | undefined
    if (options.readWindowsHkcuPolicy) hkcuRaw = await options.readWindowsHkcuPolicy()
    else if (!options.disableSystemProbes && platform === "win32") hkcuRaw = readWindowsRegistryPolicy("HKCU\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode", execImpl)
    if (hkcuRaw && isPlainObject(hkcuRaw) && Object.keys(hkcuRaw).length > 0) {
      return { ok: true, blocked: false, source: "windows-hkcu", policy: normalizeEnterpriseManagedPolicy(hkcuRaw), loadedFiles: [], warnings }
    }
  } catch (err) { warnings.push(`Failed to read Windows HKCU managed policy: ${err instanceof Error ? err.message : String(err)}`) }

  return { ok: true, blocked: false, source: "none", loadedFiles: [], warnings }
}

export function loadLocalEnterpriseManagedPolicySync(options: LoadLocalEnterpriseManagedPolicySyncOptions = {}): EnterpriseManagedPolicy | undefined {
  const env = options.env ?? process.env, platform = options.platform ?? process.platform
  const execImpl = options.execFileSyncImpl ?? execFileSync, warnings: Array<string> = []
  const explicitFilesDir = options.systemPolicyDir ?? options.managedSettingsDir
  const hasExplicitFilesOverride = explicitFilesDir !== undefined || options.managedSettingsPath !== undefined
  const hasExplicitMdmOverride = options.macOsMdmPlistPath !== undefined || options.readOsMdmPolicySync !== undefined
  const hasExplicitHkcuOverride = options.readWindowsHkcuPolicySync !== undefined
  const allowHostProbes = options.disableSystemProbes !== true && !hasExplicitFilesOverride && !hasExplicitMdmOverride && !hasExplicitHkcuOverride

  try {
    let mdmRaw: Readonly<Record<string, unknown>> | undefined
    if (options.readOsMdmPolicySync) mdmRaw = options.readOsMdmPolicySync()
    else if (options.macOsMdmPlistPath !== undefined) mdmRaw = readMacOsMdmPlist(options.macOsMdmPlistPath, execImpl)
    else if (allowHostProbes) {
      if (platform === "darwin") mdmRaw = readMacOsMdmPlist(DEFAULT_MACOS_MDM_PLIST_PATH, execImpl)
      else if (platform === "win32") mdmRaw = readWindowsRegistryPolicy("HKLM\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode", execImpl)
    }
    if (mdmRaw && isPlainObject(mdmRaw) && Object.keys(mdmRaw).length > 0) return normalizeEnterpriseManagedPolicy(mdmRaw)
  } catch { /* Fall through */ }

  if (hasExplicitFilesOverride || allowHostProbes) {
    const baseDir = explicitFilesDir ? path.resolve(explicitFilesDir)
      : options.managedSettingsPath ? path.dirname(path.resolve(options.managedSettingsPath)) : resolveDefaultManagedSettingsDir(platform, env)
    const baseFile = options.managedSettingsPath ? path.resolve(options.managedSettingsPath) : path.join(baseDir, "managed-settings.json")
    const filesResult = loadManagedFilesTier(baseFile, path.join(baseDir, "managed-settings.d"), warnings)
    if (filesResult.policy) return filesResult.policy
  }

  try {
    let hkcuRaw: Readonly<Record<string, unknown>> | undefined
    if (options.readWindowsHkcuPolicySync) hkcuRaw = options.readWindowsHkcuPolicySync()
    else if (allowHostProbes && platform === "win32") hkcuRaw = readWindowsRegistryPolicy("HKCU\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode", execImpl)
    if (hkcuRaw && isPlainObject(hkcuRaw) && Object.keys(hkcuRaw).length > 0) return normalizeEnterpriseManagedPolicy(hkcuRaw)
  } catch {
    // Ignore local HKCU probe errors
  }

  return undefined
}

// ---------------------------------------------------------------------------
// Semver Comparison & Constraint Evaluators
// ---------------------------------------------------------------------------

interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: ReadonlyArray<string>
}

function parseSemver(raw: string): ParsedSemver | undefined {
  const cleaned = raw.trim().replace(/^v/i, "")
  const [mainAndPre] = cleaned.split("+")
  if (!mainAndPre) return undefined
  const dashIdx = mainAndPre.indexOf("-")
  const corePart = dashIdx === -1 ? mainAndPre : mainAndPre.slice(0, dashIdx)
  const prePart = dashIdx === -1 ? "" : mainAndPre.slice(dashIdx + 1)
  const nums = corePart.split(".")
  if (nums.length < 1 || nums.length > 3) return undefined
  const major = Number.parseInt(nums[0] ?? "", 10)
  const minor = nums[1] !== undefined ? Number.parseInt(nums[1], 10) : 0
  const patch = nums[2] !== undefined ? Number.parseInt(nums[2], 10) : 0
  if (
    !Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch) ||
    major < 0 || minor < 0 || patch < 0 ||
    !/^\d+$/.test(nums[0] ?? "") ||
    (nums[1] !== undefined && !/^\d+$/.test(nums[1])) ||
    (nums[2] !== undefined && !/^\d+$/.test(nums[2]))
  ) {
    return undefined
  }
  return { major, minor, patch, prerelease: prePart.length > 0 ? prePart.split(".") : [] }
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a), pb = parseSemver(b)
  if (!pa || !pb) return a === b ? 0 : a < b ? -1 : 1
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  const aPre = pa.prerelease, bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1
  for (let i = 0; i < Math.max(aPre.length, bPre.length); i += 1) {
    const ai = aPre[i], bi = bPre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    const aNum = /^\d+$/.test(ai), bNum = /^\d+$/.test(bi)
    if (aNum && bNum) {
      const na = Number.parseInt(ai, 10), nb = Number.parseInt(bi, 10)
      if (na !== nb) return na < nb ? -1 : 1
    } else if (aNum !== bNum) return aNum ? -1 : 1
    else if (ai !== bi) return ai < bi ? -1 : 1
  }
  return 0
}

function matchesWildcardPattern(candidate: string, pattern: string): boolean {
  const c = candidate.trim().toLowerCase(), p = pattern.trim().toLowerCase()
  if (p === "*") return true
  if (!p.includes("*")) return c === p
  return new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(c)
}

export function checkVersionConstraints(currentVersion: string, policy: EnterpriseManagedPolicy | undefined): VersionPinCheckResult {
  if (!policy) return { allowed: true }
  if (policy.requiredMinimumVersion && compareSemver(currentVersion, policy.requiredMinimumVersion) < 0) {
    return { allowed: false, code: "version_below_minimum", reason: `Psionic Code version ${currentVersion} is below enterprise requiredMinimumVersion (${policy.requiredMinimumVersion}). Run \`psi update\`.` }
  }
  if (policy.requiredMaximumVersion && compareSemver(currentVersion, policy.requiredMaximumVersion) > 0) {
    return { allowed: false, code: "version_above_maximum", reason: `Psionic Code version ${currentVersion} exceeds enterprise requiredMaximumVersion (${policy.requiredMaximumVersion}).` }
  }
  return { allowed: true }
}

export function checkModelAllowed(model: string, provider: string | undefined, policy: EnterpriseManagedPolicy | undefined): ModelGovernanceCheckResult {
  if (!policy) return { allowed: true }
  if (policy.allowedProviders && policy.allowedProviders.length > 0 && provider && !policy.allowedProviders.some((a) => matchesWildcardPattern(provider, a))) {
    return { allowed: false, code: "provider_not_allowed", reason: `Provider '${provider}' is blocked by enterprise managed policy (allowedProviders: ${policy.allowedProviders.join(", ")}).` }
  }
  if (policy.deniedModels && policy.deniedModels.length > 0) {
    const matchedDeny = policy.deniedModels.find((pat) => matchesWildcardPattern(model, pat))
    if (matchedDeny) return { allowed: false, code: "model_denied", reason: `Model '${model}' is blocked by enterprise managed policy (deniedModels: '${matchedDeny}').` }
  }
  if (policy.enforceAvailableModels && policy.enforceAvailableModels.length > 0 && !policy.enforceAvailableModels.some((p) => matchesWildcardPattern(model, p))) {
    return { allowed: false, code: "model_not_in_allowlist", reason: `Model '${model}' is not in enterprise enforceAvailableModels (${policy.enforceAvailableModels.join(", ")}).` }
  }
  return { allowed: true }
}

export function evaluateEnterprisePolicyConstraints(
  policy: EnterpriseManagedPolicy | undefined,
  context: { readonly currentVersion?: string | undefined; readonly model?: string | undefined; readonly provider?: string | undefined } = {}
): EnterprisePolicyEvaluation {
  const lockouts: EnterprisePolicyLockouts = {
    allowManagedPermissionRulesOnly: policy?.allowManagedPermissionRulesOnly === true,
    allowManagedHooksOnly: policy?.allowManagedHooksOnly === true,
    allowManagedMcpServersOnly: policy?.allowManagedMcpServersOnly === true
  }
  if (!policy) {
    return { allowed: true, blockedByKillSwitch: false, blockedByVersion: false, blockedByModel: false, violations: [], lockouts }
  }

  const violations: Array<EnterprisePolicyViolation> = []
  let blockedByKillSwitch = false
  let blockedByVersion = false
  let blockedByModel = false

  if (policy.disabled === true) {
    blockedByKillSwitch = true
    violations.push({
      code: "org_disabled",
      message: policy.disabledReason
        ? `Psionic Code is disabled by enterprise managed policy: ${policy.disabledReason}`
        : "Psionic Code is disabled by enterprise managed policy."
    })
  }
  if (context.currentVersion) {
    const verCheck = checkVersionConstraints(context.currentVersion, policy)
    if (!verCheck.allowed && verCheck.code && verCheck.reason) {
      blockedByVersion = true
      violations.push({ code: verCheck.code, message: verCheck.reason })
    }
  }
  if (context.model) {
    const modelCheck = checkModelAllowed(context.model, context.provider, policy)
    if (!modelCheck.allowed && modelCheck.code && modelCheck.reason) {
      blockedByModel = true
      violations.push({ code: modelCheck.code, message: modelCheck.reason })
    }
  }

  return { allowed: violations.length === 0, blockedByKillSwitch, blockedByVersion, blockedByModel, violations, lockouts }
}

export function extractManagedPermissionRules(policy: EnterpriseManagedPolicy | undefined): ReadonlyArray<PermissionRule> {
  if (!policy?.permissions) return []
  return parsePermissionRulesFromSettingsJson(JSON.stringify({ permissions: policy.permissions }), "policy")
}

export function extractManagedHooks(policy: EnterpriseManagedPolicy | undefined): ReadonlyArray<HookDefinition> {
  if (!policy?.hooks) return []
  if (Array.isArray(policy.hooks)) return policy.hooks.map((h) => ({ ...h, source: "policy" as const }))
  return parseHookDefinitionsFromSettingsJson(JSON.stringify({ hooks: policy.hooks }), "policy")
}

export function extractManagedMcpServerNames(policy: EnterpriseManagedPolicy | undefined): ReadonlySet<string> {
  const names = new Set<string>()
  if (!policy) return names
  if (policy.managedMcpServers) for (const name of policy.managedMcpServers) names.add(name.trim().toLowerCase())
  if (policy.mcpServers) {
    if (Array.isArray(policy.mcpServers)) {
      for (const entry of policy.mcpServers) {
        if (typeof entry["name"] === "string" && entry["name"].trim().length > 0) names.add(entry["name"].trim().toLowerCase())
      }
    } else {
      for (const name of Object.keys(policy.mcpServers)) names.add(name.trim().toLowerCase())
    }
  }
  return names
}

export function filterPermissionRulesForPolicy(
  rules: ReadonlyArray<PermissionRule>,
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<PermissionRule> {
  return policy?.allowManagedPermissionRulesOnly === true ? rules.filter((r) => r.source === "policy") : rules
}

export function filterHooksForPolicy(
  hooks: ReadonlyArray<HookDefinition>,
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<HookDefinition> {
  return policy?.allowManagedHooksOnly === true ? hooks.filter((h) => h.source === "policy") : hooks
}

export function extractDeniedMcpServerNames(policy: EnterpriseManagedPolicy | undefined): ReadonlySet<string> {
  const names = new Set<string>()
  if (!policy?.deniedMcpServers) return names
  for (const name of policy.deniedMcpServers) {
    const trimmed = name.trim().toLowerCase()
    if (trimmed.length > 0) names.add(trimmed)
  }
  return names
}

export function filterMcpServersForPolicy(
  servers: ReadonlyArray<DiscoveredLocalMcpServer>,
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<DiscoveredLocalMcpServer> {
  if (!policy) return servers
  const deniedPatterns = policy.deniedMcpServers ?? []
  const afterDeny =
    deniedPatterns.length > 0
      ? servers.filter((srv) => !deniedPatterns.some((pat) => matchesWildcardPattern(srv.name, pat)))
      : servers
  if (policy.allowManagedMcpServersOnly !== true) return afterDeny
  const managedNames = extractManagedMcpServerNames(policy)
  return afterDeny.filter((srv) => {
    if (managedNames.has(srv.name.trim().toLowerCase())) return true
    return srv.sources.some((src) => src.displayPath.includes("managed-settings") || src.filePath.includes("managed-settings"))
  })
}

// ---------------------------------------------------------------------------
// Stage 2 (`PLG-02`, `#14929`) — 5-Tier Precedence, Tier-2 Clamp & `shadow()`
// ---------------------------------------------------------------------------

export const MANAGED_POLICY_TIER_ORDER = DESCENDING_POLICY_TIERS

export interface ManagedPolicyRuleInput {
  readonly toolName: string
  readonly behavior: EnginePermissionBehavior
  readonly source?: EnginePermissionRuleSource | undefined
  readonly pattern?: string | undefined
  readonly tier?: PolicyTier | undefined
  readonly ruleId?: string | undefined
  readonly pluginNamespace?: string | undefined
  readonly pluginId?: string | undefined
}

export interface PluginPolicyClampAuditRecord {
  readonly event: typeof PLUGIN_POLICY_CLAMPED_EVENT | typeof SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT
  readonly pluginId: string
  readonly rejectedToolName: string
  readonly attemptedBehavior?: EnginePermissionBehavior | undefined
  readonly ruleId?: string | undefined
  readonly code: string
  readonly reason: string
  readonly recordedAtMs: number
}

export interface ClampTier2PluginPolicyRulesResult extends PluginPolicyClampResult {
  readonly auditEvents: ReadonlyArray<PluginPolicyClampAuditRecord>
}

export function toEnginePermissionRule(
  rule: PermissionRule | ManagedPolicyRuleInput,
  defaultSource: EnginePermissionRuleSource = "default"
): EnginePermissionRule {
  const base: EnginePermissionRule = {
    toolName: rule.toolName,
    behavior: rule.behavior,
    source: rule.source ?? defaultSource,
    ...(rule.pattern !== undefined ? { pattern: rule.pattern } : {}),
    ...("tier" in rule && rule.tier !== undefined ? { tier: rule.tier } : {}),
    ...("ruleId" in rule && rule.ruleId !== undefined ? { ruleId: rule.ruleId } : {}),
    ...("pluginNamespace" in rule && rule.pluginNamespace !== undefined ? { pluginNamespace: rule.pluginNamespace } : {}),
    ...("pluginId" in rule && rule.pluginId !== undefined ? { pluginId: rule.pluginId } : {})
  }
  return { ...base, tier: resolveRulePolicyTier(base) }
}

export function resolveManagedPolicyRuleTier(rule: PermissionRule | ManagedPolicyRuleInput): PolicyTier {
  return resolveRulePolicyTier(toEnginePermissionRule(rule))
}

export function clampTier2PluginPolicyRules(
  pluginIdOrNamespace: string,
  candidateRules: ReadonlyArray<ManagedPolicyRuleInput>,
  options?: {
    readonly nowMs?: number | undefined
    readonly onClampViolation?: ((record: PluginPolicyClampAuditRecord) => void) | undefined
  }
): ClampTier2PluginPolicyRulesResult {
  const nowMs = options?.nowMs ?? Date.now()
  const acceptedRules: Array<EnginePermissionRule> = []
  const rejectedRules: Array<{ readonly rule: EnginePermissionRule; readonly code: string; readonly reason: string }> = []
  const auditEvents: Array<PluginPolicyClampAuditRecord> = []

  for (const raw of candidateRules) {
    const candidate = toEnginePermissionRule({ ...raw, source: "plugin", tier: "plugin" }, "plugin")
    const outcome = clampTier2PluginRule(candidate, pluginIdOrNamespace)
    if (outcome.ok) {
      acceptedRules.push(outcome.rule)
    } else {
      rejectedRules.push({ rule: candidate, code: outcome.code, reason: outcome.reason })
      const audit: PluginPolicyClampAuditRecord = {
        event: PLUGIN_POLICY_CLAMPED_EVENT,
        pluginId: pluginIdOrNamespace,
        rejectedToolName: candidate.toolName,
        attemptedBehavior: candidate.behavior,
        ...(candidate.ruleId !== undefined ? { ruleId: candidate.ruleId } : {}),
        code: outcome.code,
        reason: outcome.reason,
        recordedAtMs: nowMs
      }
      auditEvents.push(audit)
      options?.onClampViolation?.(audit)
    }
  }
  return { acceptedRules, rejectedRules, auditEvents }
}

export interface EvaluateFiveTierPolicyInput {
  readonly toolName: string
  readonly rawArgs?: string | undefined
  readonly parsedInput?: unknown
  readonly isReadOnly?: boolean | undefined
  readonly isFileEdit?: boolean | undefined
  readonly cwd?: string | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
  readonly allowExternalNonCoreRmToPrompt?: boolean | undefined
}

export interface FiveTierManagedPolicyOptions {
  readonly enterprisePolicy?: EnterpriseManagedPolicy | undefined
  readonly adminRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly userRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly workspaceRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly pluginRulesByPlugin?: Readonly<Record<string, ReadonlyArray<ManagedPolicyRuleInput>>> | undefined
  readonly rules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly defaultMode?: EnginePermissionMode | string | undefined
  readonly workspaceTrusted?: boolean | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
  readonly parentMcpSnapshot?: ParentMcpInheritanceSnapshot | undefined
  readonly onClampViolation?: ((record: PluginPolicyClampAuditRecord) => void) | undefined
}

export interface ShadowManagedPolicyOptions {
  readonly shadowEnterprisePolicy?: EnterpriseManagedPolicy | undefined
  readonly shadowAdminRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly shadowUserRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly shadowWorkspaceRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly shadowPluginRulesByPlugin?: Readonly<Record<string, ReadonlyArray<ManagedPolicyRuleInput>>> | undefined
  readonly shadowRules?: ReadonlyArray<PermissionRule | ManagedPolicyRuleInput> | undefined
  readonly shadowMode?: EnginePermissionMode | string | undefined
  readonly shadowWorkspaceTrusted?: boolean | undefined
  readonly shadowParentSnapshot?: ParentMcpInheritanceSnapshot | undefined
  readonly perToolBehavior?: Readonly<Record<string, EnginePermissionBehavior>> | undefined
  readonly enforce?: boolean | undefined
  readonly onShadowDiff?: ((diff: PolicyShadowDiff) => void) | undefined
}

const TARGET_PATH_ARG_KEYS = [
  "filePath", "file_path", "path", "notebook_path", "notebookPath",
  "targetPath", "target_path", "destination", "toPath", "to_path",
  "newPath", "new_path", "dest", "to", "fromPath", "from_path", "oldPath", "old_path"
] as const

const PROTECTED_HOOK_SEGMENTS = [
  ".psionic", ".openagents", ".claude", ".agents", ".cursor", ".git/hooks", ".git/config"
] as const

const CORE_HOST_OR_GIT_SEGMENTS = [".psionic", ".openagents", ".git/hooks", ".git/config"] as const
const GIT_WORKTREE_PROTECTED_RE = /(?:^|\/)\.git\/worktrees\/[^/]+\/(?:hooks(?:\/|$)|config(?:\.lock)?$)/i
const SHELL_EXEC_WRAPPERS = new Set(["env", "command", "builtin", "nohup", "nice", "time", "exec"])
const GIT_GLOBAL_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"])

function expandHomeCandidate(raw: string): string {
  const t = raw.trim()
  if (t === "~") return os.homedir()
  if (t.startsWith("~/") || t.startsWith("~\\")) return path.join(os.homedir(), t.slice(2))
  return t
}

export function resolveAllAncestorRealAndLexicalPaths(candidatePath: string, cwd: string): ReadonlyArray<string> {
  const expanded = expandHomeCandidate(candidatePath)
  if (expanded.length === 0) return []
  const baseCwd = expandHomeCandidate(cwd)
  const lexical = path.resolve(baseCwd, expanded)
  const variants = new Set<string>([lexical.replaceAll("\\", "/")])

  let cur = lexical
  const missingSuffix: Array<string> = []
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = fs.realpathSync(cur)
      const joined = missingSuffix.length > 0 ? path.join(real, ...missingSuffix) : real
      variants.add(joined.replaceAll("\\", "/"))
      break
    } catch {
      const parent = path.dirname(cur)
      if (parent === cur) break
      missingSuffix.unshift(path.basename(cur))
      cur = parent
    }
  }

  let stepCur = path.isAbsolute(expanded) ? path.parse(lexical).root : path.resolve(baseCwd)
  try { stepCur = fs.realpathSync(stepCur) } catch { /* keep lexical base */ }
  const relSegments = (path.isAbsolute(expanded) ? lexical.slice(path.parse(lexical).root.length) : expanded)
    .replaceAll("\\", "/")
    .split("/")
    .filter((s) => s.length > 0 && s !== ".")
  for (let i = 0; i < relSegments.length; i += 1) {
    const seg = relSegments[i]!
    const next = path.resolve(stepCur, seg)
    try {
      const lstat = fs.lstatSync(next)
      if (lstat.isSymbolicLink()) {
        const rawLink = fs.readlinkSync(next)
        const resolvedLink = path.resolve(path.dirname(next), rawLink)
        let realTarget = resolvedLink
        try { realTarget = fs.realpathSync(resolvedLink) } catch { /* dangling symlink target */ }
        variants.add(path.join(realTarget, ...relSegments.slice(i + 1)).replaceAll("\\", "/"))
        stepCur = realTarget
        continue
      }
    } catch { /* missing segment */ }
    stepCur = next
  }
  return [...variants]
}

function matchesProtectedSegmentsOnVariant(normalizedPosix: string, segments: ReadonlyArray<string>): boolean {
  const lower = normalizedPosix.replace(/\/+$/, "").toLowerCase()
  for (const seg of segments) {
    if (lower.endsWith(`/${seg}`) || lower.includes(`/${seg}/`)) return true
  }
  if (lower.endsWith("/.git/config.lock") || GIT_WORKTREE_PROTECTED_RE.test(lower)) return true
  return false
}

export function isHardProtectedHookWritePath(candidatePath: string, cwd?: string): boolean {
  const baseCwd = cwd ?? process.cwd()
  if (baseIsHardProtectedHookWritePath(candidatePath, baseCwd)) return true
  for (const variant of resolveAllAncestorRealAndLexicalPaths(candidatePath, baseCwd)) {
    if (matchesProtectedSegmentsOnVariant(variant, PROTECTED_HOOK_SEGMENTS)) return true
  }
  return false
}

export function isCoreHostOrGitProtectedPath(candidatePath: string, cwd?: string): boolean {
  const baseCwd = cwd ?? process.cwd()
  for (const variant of resolveAllAncestorRealAndLexicalPaths(candidatePath, baseCwd)) {
    if (matchesProtectedSegmentsOnVariant(variant, CORE_HOST_OR_GIT_SEGMENTS)) return true
  }
  return false
}

function isPathInsideCwd(candidatePath: string, cwd: string): boolean {
  let realCwd = path.resolve(expandHomeCandidate(cwd))
  try { realCwd = fs.realpathSync(realCwd) } catch { /* keep lexical */ }
  const normCwd = realCwd.replaceAll("\\", "/").replace(/\/+$/, "")
  for (const v of resolveAllAncestorRealAndLexicalPaths(candidatePath, cwd)) {
    const clean = v.replace(/\/+$/, "")
    if (clean === normCwd || clean.startsWith(`${normCwd}/`)) return true
  }
  return false
}

function isProtectedAgentsMdOrHardPath(candidatePath: string, cwd: string): boolean {
  if (isHardProtectedHookWritePath(candidatePath, cwd)) return true
  if (baseIsProtectedEngineWritePath(candidatePath, cwd)) return true
  for (const variant of resolveAllAncestorRealAndLexicalPaths(candidatePath, cwd)) {
    if (path.posix.basename(variant).toLowerCase() === "agents.md") return true
  }
  return false
}

export function detectProtectedShellWriteTarget(
  command: string,
  cwd: string,
  options?: { readonly allowExternalNonCoreRmToPrompt?: boolean | undefined }
): string | undefined {
  const trimmed = command.trim()
  if (trimmed.length === 0) return undefined
  const checkTarget = (cand: string, isRmOp = false): boolean => {
    if (!isHardProtectedHookWritePath(cand, cwd)) return false
    if (isRmOp && options?.allowExternalNonCoreRmToPrompt && !isPathInsideCwd(cand, cwd) && !isCoreHostOrGitProtectedPath(cand, cwd)) {
      return false
    }
    return true
  }

  // Catch both spaced and unspaced output redirections ONLY outside single/double-quoted literals
  // (so `git log --format='<%ae>%nDate:'` or `python -c "a > b"` never false-positive as file redirects)
  const extractUnquotedRedirectTargets = (src: string): Array<string> => {
    const out: Array<string> = []
    let i = 0
    let quote: "'" | '"' | null = null
    while (i < src.length) {
      const ch = src[i]!
      if (quote === "'") {
        if (ch === "'") quote = null
        i += 1
        continue
      }
      if (quote === '"') {
        if (ch === "\\" && i + 1 < src.length) { i += 2; continue }
        if (ch === '"') quote = null
        i += 1
        continue
      }
      if (ch === "\\" && i + 1 < src.length) { i += 2; continue }
      if (ch === "'" || ch === '"') { quote = ch; i += 1; continue }
      if (ch === ">") {
        const prev = i > 0 ? src[i - 1]! : ""
        if (prev === "-") { i += 1; continue }
        let j = i + 1
        if (src[j] === ">" || src[j] === "|") j += 1
        while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1
        let target = ""
        if (src[j] === '"' || src[j] === "'") {
          const q = src[j]!
          j += 1
          const start = j
          while (j < src.length && src[j] !== q) {
            if (q === '"' && src[j] === "\\" && j + 1 < src.length) j += 2
            else j += 1
          }
          target = src.slice(start, j).trim()
          if (j < src.length) j += 1
        } else {
          const start = j
          while (j < src.length && !/[\s;|&()<>]/.test(src[j]!)) j += 1
          target = src.slice(start, j).trim()
        }
        if (target.length > 0 && !target.startsWith("&") && target !== "/dev/null") {
          out.push(target)
        }
        i = j
        continue
      }
      i += 1
    }
    return out
  }
  for (const target of extractUnquotedRedirectTargets(trimmed)) {
    if (checkTarget(target, false)) return target
  }

  for (const rawSeg of trimmed.split(/(?:\r?\n|&&|\|\||[;|])/)) {
    const tokens: Array<string> = []
    const tokRe = /"([^"]*)"|'([^']*)'|([^\s<>]+)|[<>]/g
    let tm = tokRe.exec(rawSeg)
    while (tm !== null) {
      if (tm[1] !== undefined || tm[2] !== undefined || tm[3] !== undefined) {
        tokens.push(tm[1] ?? tm[2] ?? tm[3] ?? "")
      }
      tm = tokRe.exec(rawSeg)
    }
    let idx = 0
    while (idx < tokens.length) {
      const tok = tokens[idx]!
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) { idx += 1; continue }
      const base = path.basename(tok).toLowerCase()
      if (!SHELL_EXEC_WRAPPERS.has(base)) break
      idx += 1
      while (idx < tokens.length) {
        const wArg = tokens[idx]!
        if (wArg === "--") { idx += 1; break }
        if (wArg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(wArg)) { idx += 1; continue }
        break
      }
    }
    if (idx >= tokens.length) continue
    const bin = path.basename(tokens[idx]!).toLowerCase()
    const rest = tokens.slice(idx + 1)

    if ((bin === "sh" || bin === "bash" || bin === "zsh" || bin === "dash") && rest.length >= 2) {
      for (let i = 0; i < rest.length - 1; i += 1) {
        if (rest[i] === "--command" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(rest[i]!)) {
          const nested = detectProtectedShellWriteTarget(rest[i + 1]!, cwd, options)
          if (nested) return nested
        }
      }
    }
    if (bin === "dd") {
      for (const arg of rest) {
        if (arg.startsWith("of=")) {
          const ofTarget = arg.slice(3).trim()
          if (ofTarget.length > 0 && checkTarget(ofTarget, false)) return ofTarget
        }
      }
      continue
    }
    const isRmBin = bin === "rm" || bin === "rmdir" || bin === "unlink"
    if (
      isRmBin || bin === "tee" || bin === "mkdir" || bin === "touch" || bin === "chmod" ||
      bin === "cp" || bin === "mv" || bin === "ln" || bin === "install" ||
      (bin === "sed" && rest.some((a) => a === "-i" || a.startsWith("-i")))
    ) {
      for (const arg of rest) {
        if (!arg.startsWith("-") && checkTarget(arg, isRmBin)) return arg
      }
    } else if (bin === "git") {
      let gitDirOverride: string | undefined
      const subArgs: Array<string> = []
      for (let i = 0; i < rest.length; i += 1) {
        const a = rest[i]!
        if (GIT_GLOBAL_VALUE_FLAGS.has(a)) {
          const val = rest[i + 1]
          if ((a === "-C" || a === "--git-dir") && val) gitDirOverride = val
          i += 1
          continue
        }
        if (a.startsWith("--git-dir=")) { gitDirOverride = a.slice("--git-dir=".length); continue }
        if (a.startsWith("--work-tree=") || a.startsWith("--namespace=")) continue
        if (subArgs.length === 0 && a.startsWith("-")) continue
        subArgs.push(a)
      }
      if (subArgs[0]?.toLowerCase() === "config") {
        const readOnly = subArgs.some((a) => a === "--get" || a === "--get-all" || a === "--get-regexp" || a === "--list" || a === "-l")
        if (!readOnly) return gitDirOverride ? path.join(gitDirOverride, ".git/config") : ".git/config"
      }
    }
  }
  return undefined
}

function parseRawArgsObject(rawArgs: string | undefined, parsedInput?: unknown): Record<string, unknown> | undefined {
  if (isPlainObject(parsedInput)) return parsedInput
  if (!rawArgs || rawArgs.trim().length === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    return isPlainObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function extractPrimaryPolicyArg(rawArgs: string, parsedInput?: unknown): string {
  const rec = parseRawArgsObject(rawArgs, parsedInput)
  if (rec) {
    for (const key of ["command", "filePath", "file_path", "path", "destination", "toPath", "newPath", "url", "pattern", "query"]) {
      const val = rec[key]
      if (typeof val === "string" && val.trim().length > 0) return val.trim()
    }
  }
  return rawArgs.trim()
}

export function extractAllTargetPolicyFilePaths(rawArgs?: string | undefined, parsedInput?: unknown): ReadonlyArray<string> {
  const out: Array<string> = []
  const addFromRec = (rec: Record<string, unknown> | undefined): void => {
    if (!rec) return
    for (const key of TARGET_PATH_ARG_KEYS) {
      const val = rec[key]
      if (typeof val === "string" && val.trim().length > 0 && !out.includes(val.trim())) {
        out.push(val.trim())
      }
    }
  }
  if (isPlainObject(parsedInput)) addFromRec(parsedInput)
  addFromRec(parseRawArgsObject(rawArgs))
  return out
}

function extractShellPolicyCommand(rawArgs: string, parsedInput?: unknown): string | undefined {
  const rec = parseRawArgsObject(rawArgs, parsedInput)
  const cmd = rec?.["command"] ?? rec?.["cmd"]
  return typeof cmd === "string" && cmd.trim().length > 0 ? cmd.trim() : undefined
}

function matchesEnginePolicyRule(rule: EnginePermissionRule, toolName: string, primaryArg: string, rawArgs: string): boolean {
  if (!matchesToolNameOrNamespacePattern(rule.toolName, toolName)) return false
  if (!rule.pattern || rule.pattern.trim().length === 0) return true
  return globLikePermissionMatch(rule.pattern, primaryArg) || globLikePermissionMatch(rule.pattern, rawArgs)
}

function formatRuleDenialReason(toolName: string, rule: EnginePermissionRule, tier: PolicyTier): string {
  const patLabel = rule.pattern ? ` matching '${rule.pattern}'` : ""
  const sourceLabel = tier === "admin" || rule.source === "policy" ? "policy" : rule.source
  return `Blocked '${toolName}' by ${sourceLabel} deny rule (${rule.toolName}${patLabel}).`
}

function collectNormalizedFiveTierRulesWithProvenance(
  options: FiveTierManagedPolicyOptions,
  recordClamp?: (record: PluginPolicyClampAuditRecord) => void
): { readonly allRules: Array<EnginePermissionRule>; readonly dedicatedRules: Array<EnginePermissionRule> } {
  const allRules: Array<EnginePermissionRule> = []
  const dedicatedRules: Array<EnginePermissionRule> = []
  const allowManagedOnly = options.enterprisePolicy?.allowManagedPermissionRulesOnly === true
  const workspaceTrusted = options.workspaceTrusted !== false

  for (const r of extractManagedPermissionRules(options.enterprisePolicy)) {
    const rule: EnginePermissionRule = { ...toEnginePermissionRule(r, "policy"), tier: "admin", source: "policy" }
    allRules.push(rule); dedicatedRules.push(rule)
  }
  for (const r of options.adminRules ?? []) {
    const rule: EnginePermissionRule = { ...toEnginePermissionRule(r, "policy"), tier: "admin", source: "policy" }
    allRules.push(rule); dedicatedRules.push(rule)
  }
  if (!allowManagedOnly) {
    for (const r of options.userRules ?? []) {
      const rule: EnginePermissionRule = { ...toEnginePermissionRule(r, "userSettings"), tier: "user" }
      allRules.push(rule); dedicatedRules.push(rule)
    }
    if (workspaceTrusted) {
      for (const r of options.workspaceRules ?? []) {
        const rule: EnginePermissionRule = { ...toEnginePermissionRule(r, "projectSettings"), tier: "workspace" }
        allRules.push(rule); dedicatedRules.push(rule)
      }
    }
  }
  // Always run Tier-2 clamp even when `allowManagedOnly === true` so violations are audited (`R6` #2)
  if (options.pluginRulesByPlugin) {
    for (const [pluginId, pluginCandidates] of Object.entries(options.pluginRulesByPlugin)) {
      const clamped = clampTier2PluginPolicyRules(pluginId, pluginCandidates, { onClampViolation: recordClamp })
      if (!allowManagedOnly) {
        allRules.push(...clamped.acceptedRules); dedicatedRules.push(...clamped.acceptedRules)
      }
    }
  }
  for (const raw of options.rules ?? []) {
    const converted = toEnginePermissionRule(raw)
    const tier = resolveRulePolicyTier(converted)
    if (tier === "plugin") {
      const pluginKey = converted.pluginId ?? converted.pluginNamespace ?? ""
      const clamped = clampTier2PluginPolicyRules(pluginKey, [converted], { onClampViolation: recordClamp })
      if (!allowManagedOnly) {
        allRules.push(...clamped.acceptedRules); dedicatedRules.push(...clamped.acceptedRules)
      }
      continue
    }
    if (allowManagedOnly && tier !== "admin") continue
    if (!workspaceTrusted && tier === "workspace") continue
    allRules.push(converted)
  }
  return { allRules, dedicatedRules }
}

export function evaluateFiveTierManagedPolicy(
  input: EvaluateFiveTierPolicyInput,
  options: FiveTierManagedPolicyOptions = {}
): EnginePermissionVerdict {
  const { allRules: rules } = collectNormalizedFiveTierRulesWithProvenance(options, options.onClampViolation)
  const mode: EnginePermissionMode =
    (typeof options.defaultMode === "string" ? parseEnginePermissionMode(options.defaultMode) : options.defaultMode) ?? "bypassPermissions"
  const rawArgs = input.rawArgs ?? (isPlainObject(input.parsedInput) ? JSON.stringify(input.parsedInput) : "{}")
  const cwd = input.cwd ?? process.cwd()
  const isReadOnly = input.isReadOnly === true
  const isEdit =
    input.isFileEdit ??
    (input.toolName === "write" || input.toolName === "edit" || input.toolName === "patch" || input.toolName === "notebook_edit")
  const allowMaintenance = input.allowHostProtectedMaintenance === true || options.allowHostProtectedMaintenance === true
  const primaryArg = extractPrimaryPolicyArg(rawArgs, input.parsedInput)
  const targetPaths = extractAllTargetPolicyFilePaths(rawArgs, input.parsedInput)

  if (!isReadOnly && !allowMaintenance) {
    for (const targetPath of targetPaths) {
      if (isHardProtectedHookWritePath(targetPath, cwd)) {
        return {
          behavior: "deny", code: "hook_write_deny", matchedTier: "admin",
          reason: `[hook_write_deny] Protected path '${targetPath}' cannot be modified mid-session`
        }
      }
    }
    if (input.toolName === "bash" || input.toolName === "sh" || input.toolName === "shell") {
      const shellCmd = extractShellPolicyCommand(rawArgs, input.parsedInput)
      const protectedShellTarget = shellCmd
        ? detectProtectedShellWriteTarget(shellCmd, cwd, { allowExternalNonCoreRmToPrompt: input.allowExternalNonCoreRmToPrompt })
        : undefined
      if (protectedShellTarget) {
        return {
          behavior: "deny", code: "hook_write_deny", matchedTier: "admin",
          reason: `[hook_write_deny] Shell command attempting to modify protected path '${protectedShellTarget}' is denied`
        }
      }
    }
  }

  if (input.confineWorkspace) {
    for (const targetPath of targetPaths) {
      if (!isEnginePathWithinRoots(targetPath, cwd, input.additionalDirs)) {
        return {
          behavior: "deny", code: "workspace_escape", matchedTier: "admin",
          reason: `Path '${targetPath}' escapes confined workspace '${cwd}'`
        }
      }
    }
  }

  // Evaluate 5-tier rules (`admin > user > workspace > plugin`) BEFORE `AGENTS.md` prompt so explicit `deny` rules win (`R6` #2)
  let winningRuleVerdict: EnginePermissionVerdict | undefined
  for (const tier of DESCENDING_POLICY_TIERS) {
    let tierDeny: EnginePermissionRule | undefined
    let tierAsk: EnginePermissionRule | undefined
    let tierAllow: EnginePermissionRule | undefined
    for (const rule of rules) {
      if (resolveRulePolicyTier(rule) !== tier) continue
      if (tier === "plugin" && !clampTier2PluginRule(rule).ok) continue
      if (!matchesEnginePolicyRule(rule, input.toolName, primaryArg, rawArgs)) continue
      if (rule.behavior === "deny" && !tierDeny) tierDeny = rule
      else if (rule.behavior === "ask" && !tierAsk) tierAsk = rule
      else if (rule.behavior === "allow" && tier !== "plugin" && !tierAllow) tierAllow = rule
    }
    if (tierDeny) {
      return {
        behavior: "deny", code: "rule", matchedTier: tier, matchedRule: tierDeny,
        reason: formatRuleDenialReason(input.toolName, tierDeny, tier)
      }
    }
    if (tierAsk) {
      winningRuleVerdict = mode === "dontAsk"
        ? { behavior: "deny", code: "mode", matchedTier: tier, matchedRule: tierAsk, reason: `Tool '${input.toolName}' requires approval (${tier}) and dontAsk mode is active` }
        : { behavior: "ask", code: "rule", matchedTier: tier, matchedRule: tierAsk, reason: `Rule (${tier}) requires approval for '${input.toolName}'` }
      break
    }
    if (tierAllow) {
      winningRuleVerdict = { behavior: "allow", code: "rule", matchedTier: tier, matchedRule: tierAllow, reason: `Allowed by ${tierAllow.source} (${tier}) rule` }
      break
    }
  }

  if (!isReadOnly && !allowMaintenance) {
    const protectedDoc = targetPaths.find((p) => isProtectedAgentsMdOrHardPath(p, cwd))
    if (protectedDoc) {
      return mode === "dontAsk"
        ? { behavior: "deny", code: "mode", matchedTier: "workspace", reason: `Protected path '${protectedDoc}' cannot be modified in dontAsk mode` }
        : { behavior: "ask", code: "protected_path", matchedTier: "workspace", reason: `Modifying protected configuration/hook path '${protectedDoc}' requires explicit approval` }
    }
  }

  if (winningRuleVerdict) return winningRuleVerdict
  if (isReadOnly) return { behavior: "allow", code: "mode", matchedTier: "default", reason: "Read-only tool allowed" }
  if (mode === "bypassPermissions" || mode === "auto") {
    return { behavior: "allow", code: "mode", matchedTier: "default", reason: `Allowed by ${mode} permission mode` }
  }
  if (mode === "acceptEdits" && isEdit) {
    return { behavior: "allow", code: "mode", matchedTier: "default", reason: "File edit allowed in acceptEdits mode" }
  }
  if (mode === "dontAsk") {
    return { behavior: "deny", code: "mode", matchedTier: "default", reason: `Blocked '${input.toolName}' because Psionic Code is in non-interactive dontAsk mode and no explicit allow rule matched.` }
  }
  return { behavior: "ask", code: "mode", matchedTier: "default", reason: `Mutating tool '${input.toolName}' requires approval in ${mode} mode` }
}

export function evaluateSubagentPolicyLattice(input: {
  readonly principalMode?: EnginePermissionMode | undefined
  readonly workspaceMode?: EnginePermissionMode | undefined
  readonly sessionMode: EnginePermissionMode
  readonly parentSnapshot: ParentMcpInheritanceSnapshot
  readonly requested: RequestedSubagentSpawnConfig
}): AuthorizeSubagentSpawnResult {
  const effectiveMode = computeSubagentMeetMode({
    principalMode: input.principalMode ?? input.sessionMode,
    workspaceMode: input.workspaceMode ?? input.sessionMode,
    sessionMode: input.sessionMode,
    requestedMode: input.requested.requestedMode
  })
  const mcpCheck = inheritMcpConfig(input.parentSnapshot, input.requested, {
    parentAllowsBypass: effectiveMode === "bypassPermissions"
  })
  if (!mcpCheck.allowed) {
    return {
      allowed: false, code: mcpCheck.code, reason: mcpCheck.reason,
      rejectedMcpServers: mcpCheck.rejectedMcpServers, rejectedPlugins: mcpCheck.rejectedPlugins
    }
  }
  return {
    allowed: true, effectiveMode,
    inheritedMcpServers: mcpCheck.inheritedMcpServers, inheritedPlugins: mcpCheck.inheritedPlugins
  }
}

function safeEmitShadowDiff(cb: ((diff: PolicyShadowDiff) => void) | undefined, diff: PolicyShadowDiff): void {
  if (!cb) return
  try { cb(diff) } catch { /* Shadow observer errors never block live turn execution */ }
}

export class FiveTierManagedPolicyEngine {
  private readonly options: FiveTierManagedPolicyOptions
  private readonly rules: Array<EnginePermissionRule>
  private readonly dedicatedRules: Array<EnginePermissionRule>
  private readonly clampAuditEvents: Array<PluginPolicyClampAuditRecord> = []
  private readonly shadowDiffs: Array<PolicyShadowDiff> = []
  private currentMode: EnginePermissionMode

  constructor(options: FiveTierManagedPolicyOptions = {}) {
    this.options = options
    this.currentMode =
      (typeof options.defaultMode === "string" ? parseEnginePermissionMode(options.defaultMode) : options.defaultMode) ?? "bypassPermissions"
    const collected = collectNormalizedFiveTierRulesWithProvenance(options, (audit) => this.recordClampAuditEvent(audit))
    this.rules = collected.allRules
    this.dedicatedRules = collected.dedicatedRules
  }

  getMode(): EnginePermissionMode { return this.currentMode }
  setMode(mode: EnginePermissionMode): void { this.currentMode = mode }
  getRules(): ReadonlyArray<EnginePermissionRule> { return [...this.rules] }
  getDedicatedRules(): ReadonlyArray<EnginePermissionRule> { return [...this.dedicatedRules] }
  isManagedRulesOnly(): boolean { return this.options.enterprisePolicy?.allowManagedPermissionRulesOnly === true }
  isWorkspaceTrusted(): boolean { return this.options.workspaceTrusted !== false }
  getClampAuditEvents(): ReadonlyArray<PluginPolicyClampAuditRecord> { return [...this.clampAuditEvents] }
  getShadowDiffs(): ReadonlyArray<PolicyShadowDiff> { return [...this.shadowDiffs] }
  recordShadowDiff(diff: PolicyShadowDiff): void { this.shadowDiffs.push(diff) }

  recordClampAuditEvent(audit: PluginPolicyClampAuditRecord): void {
    this.clampAuditEvents.push(audit)
    this.options.onClampViolation?.(audit)
  }

  addRule(rule: PermissionRule | ManagedPolicyRuleInput): PluginRuleClampOutcome {
    const converted = toEnginePermissionRule(rule)
    const tier = resolveRulePolicyTier(converted)
    if (tier === "plugin") {
      const pluginKey = converted.pluginId ?? converted.pluginNamespace ?? ""
      const res = this.addPluginRules(pluginKey, [converted])
      if (res.rejectedRules.length > 0) {
        const rej = res.rejectedRules[0]!
        return {
          ok: false,
          code: rej.code as "plugin_allow_forbidden" | "plugin_scope_escape" | "invalid_plugin_namespace",
          reason: rej.reason,
          rejectedRule: rej.rule
        }
      }
      return { ok: true, rule: res.acceptedRules[0]! }
    }
    if (this.options.enterprisePolicy?.allowManagedPermissionRulesOnly === true && tier !== "admin") {
      return { ok: true, rule: converted }
    }
    this.rules.push(converted)
    this.dedicatedRules.push(converted)
    return { ok: true, rule: converted }
  }

  addPluginRules(pluginIdOrNamespace: string, candidateRules: ReadonlyArray<ManagedPolicyRuleInput>): ClampTier2PluginPolicyRulesResult {
    const clamped = clampTier2PluginPolicyRules(pluginIdOrNamespace, candidateRules, {
      onClampViolation: (audit) => this.recordClampAuditEvent(audit)
    })
    if (this.options.enterprisePolicy?.allowManagedPermissionRulesOnly !== true) {
      this.rules.push(...clamped.acceptedRules)
      this.dedicatedRules.push(...clamped.acceptedRules)
    }
    return clamped
  }

  evaluate(input: EvaluateFiveTierPolicyInput): EnginePermissionVerdict {
    return evaluateFiveTierManagedPolicy(input, {
      enterprisePolicy: undefined,
      rules: this.rules,
      defaultMode: this.currentMode,
      workspaceTrusted: this.options.workspaceTrusted,
      allowHostProtectedMaintenance: this.options.allowHostProtectedMaintenance
    })
  }

  authorizeSubagentSpawn(input: {
    readonly principalMode?: EnginePermissionMode | undefined
    readonly workspaceMode?: EnginePermissionMode | undefined
    readonly parentSnapshot?: ParentMcpInheritanceSnapshot | undefined
    readonly requested: RequestedSubagentSpawnConfig
  }): AuthorizeSubagentSpawnResult {
    const parentSnapshot: ParentMcpInheritanceSnapshot =
      input.parentSnapshot ?? this.options.parentMcpSnapshot ?? { mcpServers: [], admittedPlugins: [] }
    const res = evaluateSubagentPolicyLattice({
      principalMode: input.principalMode,
      workspaceMode: input.workspaceMode,
      sessionMode: this.currentMode,
      parentSnapshot,
      requested: input.requested
    })
    if (!res.allowed) {
      this.recordClampAuditEvent({
        event: SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT,
        pluginId: input.requested.subagentId ?? "subagent",
        rejectedToolName: res.rejectedMcpServers[0] ?? res.rejectedPlugins[0] ?? "subagent",
        code: res.code,
        reason: res.reason,
        recordedAtMs: Date.now()
      })
    }
    return res
  }

  shadow(shadowOpts: ShadowManagedPolicyOptions): FiveTierShadowPolicyView {
    return new FiveTierShadowPolicyView(this, shadowOpts)
  }
}

export class FiveTierShadowPolicyView {
  private readonly live: FiveTierManagedPolicyEngine
  private readonly shadowEngine: FiveTierManagedPolicyEngine
  private readonly shadowOpts: ShadowManagedPolicyOptions
  private readonly localDiffs: Array<PolicyShadowDiff> = []
  private readonly clampReasonsByTool = new Map<string, string>()

  constructor(live: FiveTierManagedPolicyEngine, shadowOpts: ShadowManagedPolicyOptions) {
    this.live = live
    this.shadowOpts = shadowOpts
    this.shadowEngine = new FiveTierManagedPolicyEngine({
      enterprisePolicy: shadowOpts.shadowEnterprisePolicy,
      adminRules: shadowOpts.shadowAdminRules,
      userRules: shadowOpts.shadowUserRules,
      workspaceRules: shadowOpts.shadowWorkspaceRules,
      pluginRulesByPlugin: shadowOpts.shadowPluginRulesByPlugin,
      rules: shadowOpts.shadowRules,
      defaultMode: shadowOpts.shadowMode ?? "dontAsk",
      workspaceTrusted: shadowOpts.shadowWorkspaceTrusted,
      parentMcpSnapshot: shadowOpts.shadowParentSnapshot,
      onClampViolation: (audit) => {
        this.live.recordClampAuditEvent(audit)
        this.clampReasonsByTool.set(audit.rejectedToolName, audit.reason)
        this.emitDiff({
          toolName: audit.rejectedToolName,
          liveDecision: "deny",
          shadowDecision: "deny",
          matchedTier: "plugin",
          ruleId: audit.ruleId ?? audit.code,
          wouldHaveBlocked: true,
          violationReason: audit.reason,
          recordedAtMs: audit.recordedAtMs
        })
      }
    })
  }

  getShadowDiffs(): ReadonlyArray<PolicyShadowDiff> { return [...this.localDiffs] }

  private emitDiff(diff: PolicyShadowDiff): void {
    this.localDiffs.push(diff)
    this.live.recordShadowDiff(diff)
    safeEmitShadowDiff(this.shadowOpts.onShadowDiff, diff)
  }

  evaluate(input: EvaluateFiveTierPolicyInput): EnginePermissionVerdict {
    const liveVerdict = this.live.evaluate(input)
    const shadowVerdict: EnginePermissionVerdict =
      this.shadowOpts.perToolBehavior && Object.hasOwn(this.shadowOpts.perToolBehavior, input.toolName)
        ? {
            behavior: this.shadowOpts.perToolBehavior[input.toolName]!,
            matchedTier: "admin",
            reason: `Shadow perToolBehavior mapped '${input.toolName}' -> '${this.shadowOpts.perToolBehavior[input.toolName]!}'`
          }
        : this.shadowEngine.evaluate(input)

    const clampReason =
      shadowVerdict.matchedRule === undefined
        ? (this.clampReasonsByTool.get(input.toolName) ?? this.clampReasonsByTool.get("*"))
        : undefined
    const violationReason =
      clampReason ?? (liveVerdict.behavior !== shadowVerdict.behavior ? shadowVerdict.reason : undefined)
    const wouldHaveBlocked =
      liveVerdict.behavior === "allow" && (shadowVerdict.behavior === "deny" || shadowVerdict.behavior === "ask")
    this.emitDiff({
      toolName: input.toolName,
      liveDecision: liveVerdict.behavior,
      shadowDecision: shadowVerdict.behavior,
      matchedTier: clampReason && shadowVerdict.matchedTier === "default" ? "plugin" : (shadowVerdict.matchedTier ?? "default"),
      ruleId: shadowVerdict.matchedRule?.ruleId ?? null,
      wouldHaveBlocked,
      ...(violationReason !== undefined ? { violationReason } : {}),
      recordedAtMs: Date.now()
    })
    return this.shadowOpts.enforce === true && shadowVerdict.behavior === "deny" ? shadowVerdict : liveVerdict
  }

  addPluginRules(pluginIdOrNamespace: string, candidateRules: ReadonlyArray<ManagedPolicyRuleInput>): ClampTier2PluginPolicyRulesResult {
    const clamped = this.shadowEngine.addPluginRules(pluginIdOrNamespace, candidateRules)
    return this.shadowOpts.enforce === true ? this.live.addPluginRules(pluginIdOrNamespace, candidateRules) : clamped
  }

  authorizeSubagentSpawn(input: {
    readonly principalMode?: EnginePermissionMode | undefined
    readonly workspaceMode?: EnginePermissionMode | undefined
    readonly parentSnapshot?: ParentMcpInheritanceSnapshot | undefined
    readonly requested: RequestedSubagentSpawnConfig
  }): AuthorizeSubagentSpawnResult {
    const shadowRes = this.shadowEngine.authorizeSubagentSpawn({
      ...input,
      parentSnapshot: this.shadowOpts.shadowParentSnapshot ?? input.parentSnapshot
    })
    const liveRes = this.live.authorizeSubagentSpawn(input)
    const liveDecision: EnginePermissionBehavior = liveRes.allowed ? "allow" : "deny"
    const shadowDecision: EnginePermissionBehavior = shadowRes.allowed ? "allow" : "deny"
    if (!shadowRes.allowed || liveDecision !== shadowDecision) {
      this.emitDiff({
        toolName: "subagent_spawn",
        liveDecision,
        shadowDecision,
        matchedTier: "plugin",
        ruleId: !shadowRes.allowed ? shadowRes.code : (!liveRes.allowed ? liveRes.code : null),
        wouldHaveBlocked: liveRes.allowed && !shadowRes.allowed,
        violationReason: !shadowRes.allowed ? shadowRes.reason : (!liveRes.allowed ? liveRes.reason : undefined),
        recordedAtMs: Date.now()
      })
    }
    return this.shadowOpts.enforce === true && !shadowRes.allowed ? shadowRes : liveRes
  }
}

export function createFiveTierManagedPolicyEngine(options: FiveTierManagedPolicyOptions = {}): FiveTierManagedPolicyEngine {
  return new FiveTierManagedPolicyEngine(options)
}
