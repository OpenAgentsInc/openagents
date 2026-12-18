/**
 * Layer 2 — 4-Tier Enterprise Managed Policy loader (first-source-wins) and
 * constraint evaluators for Psionic Code.
 *
 * Precedence order (strictly first-source-wins across tiers):
 *   1. Remote Managed Policy API (ETag / If-None-Match disk cache + fail-closed refresh)
 *   2. OS MDM (macOS Managed Preferences plist via `plutil` / Windows HKLM registry)
 *   3. Managed Settings Files (`managed-settings.json` + alphabetical `managed-settings.d/*.json`)
 *   4. Windows HKCU registry seam
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { cloudCapabilities } from "#capabilities/cloud"
import type { DiscoveredLocalMcpServer } from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import { parsePermissionRulesFromSettingsJson, type PermissionRule } from "../chat/permissions.ts"
import { parseHookDefinitionsFromSettingsJson, type HookDefinition } from "../hooks/schema.ts"
import { deepMergeSettings, type SettingsPermissionsBlock } from "../runtime/settingsCascade.ts"

export type EnterprisePolicySourceTier =
  | "remote"
  | "os-mdm"
  | "managed-files"
  | "windows-hkcu"
  | "none"

export interface EnterpriseManagedPolicyTelemetry {
  readonly enabled?: boolean | undefined
  readonly otlpEndpoint?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

export interface EnterpriseManagedPolicyDelegation {
  readonly allowPaidCredits?: boolean | undefined
  readonly allowExternalHarness?: boolean | undefined
  readonly disallowedHarnesses?: ReadonlyArray<string> | undefined
  readonly maxSessionSpendUsdCeiling?: number | undefined
  readonly maxSubagentSpendUsdCeiling?: number | undefined
  readonly requireSensitiveDataBlock?: boolean | undefined
}

export interface EnterpriseManagedPolicy {
  readonly schemaVersion?: number | undefined
  readonly organizationId?: string | undefined
  readonly forceRemoteSettingsRefresh?: boolean | undefined

  // Lockouts
  readonly allowManagedPermissionRulesOnly?: boolean | undefined
  readonly allowManagedHooksOnly?: boolean | undefined
  readonly allowManagedMcpServersOnly?: boolean | undefined

  // Model governance
  readonly enforceAvailableModels?: ReadonlyArray<string> | undefined
  readonly deniedModels?: ReadonlyArray<string> | undefined
  readonly allowedProviders?: ReadonlyArray<string> | undefined

  // Org kill-switch
  readonly disabled?: boolean | undefined
  readonly disabledReason?: string | undefined

  // Version pinning (semver)
  readonly requiredMinimumVersion?: string | undefined
  readonly requiredMaximumVersion?: string | undefined

  // Managed payload data
  readonly permissions?: SettingsPermissionsBlock | undefined
  readonly hooks?: Readonly<Record<string, unknown>> | ReadonlyArray<HookDefinition> | undefined
  readonly mcpServers?:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | ReadonlyArray<Readonly<Record<string, unknown>>>
    | undefined
  readonly managedMcpServers?: ReadonlyArray<string> | undefined
  readonly deniedMcpServers?: ReadonlyArray<string> | undefined
  readonly telemetry?: EnterpriseManagedPolicyTelemetry | undefined
  readonly delegation?: EnterpriseManagedPolicyDelegation | undefined
  readonly raw?: Readonly<Record<string, unknown>> | undefined
}

export interface EnterprisePolicyDiskCache {
  readonly url: string
  readonly etag?: string | undefined
  readonly fetchedAt: string
  readonly policy: Readonly<Record<string, unknown>>
}

export interface LoadEnterpriseManagedPolicyOptions {
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined

  // Tier 1: Remote Managed Policy API
  readonly remotePolicyUrl?: string | undefined
  readonly remoteAuthToken?: string | undefined
  readonly remoteTimeoutMs?: number | undefined
  readonly forceRemoteSettingsRefresh?: boolean | undefined
  readonly cachePath?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined

  // Tier 2: OS MDM (macOS plist / Windows HKLM)
  readonly macOsMdmPlistPath?: string | undefined
  readonly readOsMdmPolicy?:
    | (() => Promise<Readonly<Record<string, unknown>> | undefined> | Readonly<Record<string, unknown>> | undefined)
    | undefined

  // Tier 3: Managed Settings Files
  readonly managedSettingsDir?: string | undefined
  readonly managedSettingsPath?: string | undefined

  // Tier 4: Windows HKCU
  readonly readWindowsHkcuPolicy?:
    | (() => Promise<Readonly<Record<string, unknown>> | undefined> | Readonly<Record<string, unknown>> | undefined)
    | undefined

  // Low-level exec seam for deterministic tests
  readonly execFileSyncImpl?: typeof execFileSync | undefined
  /** Skip real host `/Library/Managed Preferences` / Windows registry / `/etc` probes when testing isolated tiers. */
  readonly disableSystemProbes?: boolean | undefined
}

export interface LoadLocalEnterpriseManagedPolicySyncOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly systemPolicyDir?: string | undefined
  readonly managedSettingsDir?: string | undefined
  readonly managedSettingsPath?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly macOsMdmPlistPath?: string | undefined
  readonly readOsMdmPolicySync?: (() => Readonly<Record<string, unknown>> | undefined) | undefined
  readonly readWindowsHkcuPolicySync?:
    | (() => Readonly<Record<string, unknown>> | undefined)
    | undefined
  readonly execFileSyncImpl?: typeof execFileSync | undefined
  readonly disableSystemProbes?: boolean | undefined
}

export interface LoadEnterpriseManagedPolicyResult {
  readonly ok: boolean
  readonly blocked: boolean
  readonly source: EnterprisePolicySourceTier
  readonly policy?: EnterpriseManagedPolicy | undefined
  readonly etag?: string | undefined
  readonly fromCache?: boolean | undefined
  readonly notModified?: boolean | undefined
  readonly loadedFiles: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
  readonly error?: string | undefined
}

export type EnterprisePolicyViolationCode =
  | "org_disabled"
  | "version_below_minimum"
  | "version_above_maximum"
  | "provider_not_allowed"
  | "model_denied"
  | "model_not_in_allowlist"

export interface EnterprisePolicyViolation {
  readonly code: EnterprisePolicyViolationCode
  readonly message: string
}

export interface ModelGovernanceCheckResult {
  readonly allowed: boolean
  readonly code?: "provider_not_allowed" | "model_denied" | "model_not_in_allowlist" | undefined
  readonly reason?: string | undefined
}

export interface VersionPinCheckResult {
  readonly allowed: boolean
  readonly code?: "version_below_minimum" | "version_above_maximum" | undefined
  readonly reason?: string | undefined
}

export interface EnterprisePolicyLockouts {
  readonly allowManagedPermissionRulesOnly: boolean
  readonly allowManagedHooksOnly: boolean
  readonly allowManagedMcpServersOnly: boolean
}

export interface EnterprisePolicyEvaluation {
  readonly allowed: boolean
  readonly blockedByKillSwitch: boolean
  readonly blockedByVersion: boolean
  readonly blockedByModel: boolean
  readonly violations: ReadonlyArray<EnterprisePolicyViolation>
  readonly lockouts: EnterprisePolicyLockouts
}

export class EnterprisePolicyError extends Error {
  readonly code: EnterprisePolicyViolationCode | "remote_refresh_required"
  constructor(code: EnterprisePolicyViolationCode | "remote_refresh_required", message: string) {
    super(message)
    this.name = "EnterprisePolicyError"
    this.code = code
  }
}

export const DEFAULT_MACOS_MDM_PLIST_PATH =
  "/Library/Managed Preferences/com.openagents.psionic-code.plist"

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asStringArray(value: unknown): ReadonlyArray<string> | undefined {
  if (!Array.isArray(value)) return undefined
  const out: Array<string> = []
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push(item.trim())
    }
  }
  return out
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

export function resolveManagedPolicyCachePath(
  homeDir: string = os.homedir(),
  overridePath?: string
): string {
  if (overridePath && overridePath.trim().length > 0) {
    return path.resolve(overridePath)
  }
  return path.join(homeDir, ".openagents", "psionic-code", "managed-policy-cache.json")
}

export function resolveDefaultManagedSettingsDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  if (platform === "darwin") {
    return "/Library/Application Support/OpenAgents"
  }
  if (platform === "win32") {
    const programData = env["ProgramData"] || "C:\\ProgramData"
    return path.join(programData, "OpenAgents")
  }
  return "/etc/openagents"
}

export function normalizeEnterpriseManagedPolicy(
  raw: Readonly<Record<string, unknown>>
): EnterpriseManagedPolicy {
  const source: Record<string, unknown> = isPlainObject(raw["managedPolicy"])
    ? { ...raw, ...(raw["managedPolicy"] as Record<string, unknown>) }
    : { ...raw }

  const schemaVersion =
    typeof source["schemaVersion"] === "number" && Number.isInteger(source["schemaVersion"])
      ? source["schemaVersion"]
      : undefined

  let telemetry: EnterpriseManagedPolicyTelemetry | undefined
  if (isPlainObject(source["telemetry"])) {
    const t = source["telemetry"] as Record<string, unknown>
    let headers: Record<string, string> | undefined
    if (isPlainObject(t["headers"])) {
      headers = {}
      for (const [k, v] of Object.entries(t["headers"])) {
        if (typeof v === "string") headers[k] = v
      }
    }
    telemetry = {
      ...(asOptionalBoolean(t["enabled"]) !== undefined
        ? { enabled: asOptionalBoolean(t["enabled"]) }
        : {}),
      ...(asOptionalString(t["otlpEndpoint"]) !== undefined
        ? { otlpEndpoint: asOptionalString(t["otlpEndpoint"]) }
        : {}),
      ...(headers !== undefined ? { headers } : {})
    }
  }

  let delegation: EnterpriseManagedPolicyDelegation | undefined
  if (isPlainObject(source["delegation"])) {
    const d = source["delegation"] as Record<string, unknown>
    const maxSess =
      typeof d["maxSessionSpendUsdCeiling"] === "number" &&
      Number.isFinite(d["maxSessionSpendUsdCeiling"]) &&
      d["maxSessionSpendUsdCeiling"] >= 0
        ? d["maxSessionSpendUsdCeiling"]
        : undefined
    const maxSub =
      typeof d["maxSubagentSpendUsdCeiling"] === "number" &&
      Number.isFinite(d["maxSubagentSpendUsdCeiling"]) &&
      d["maxSubagentSpendUsdCeiling"] >= 0
        ? d["maxSubagentSpendUsdCeiling"]
        : undefined
    delegation = {
      ...(asOptionalBoolean(d["allowPaidCredits"]) !== undefined
        ? { allowPaidCredits: asOptionalBoolean(d["allowPaidCredits"]) }
        : {}),
      ...(asOptionalBoolean(d["allowExternalHarness"]) !== undefined
        ? { allowExternalHarness: asOptionalBoolean(d["allowExternalHarness"]) }
        : {}),
      ...(asStringArray(d["disallowedHarnesses"]) !== undefined
        ? { disallowedHarnesses: asStringArray(d["disallowedHarnesses"]) }
        : {}),
      ...(maxSess !== undefined ? { maxSessionSpendUsdCeiling: maxSess } : {}),
      ...(maxSub !== undefined ? { maxSubagentSpendUsdCeiling: maxSub } : {}),
      ...(asOptionalBoolean(d["requireSensitiveDataBlock"]) !== undefined
        ? { requireSensitiveDataBlock: asOptionalBoolean(d["requireSensitiveDataBlock"]) }
        : {})
    }
  }

  const permissions = isPlainObject(source["permissions"])
    ? (source["permissions"] as SettingsPermissionsBlock)
    : undefined

  const hooks =
    isPlainObject(source["hooks"]) || Array.isArray(source["hooks"])
      ? (source["hooks"] as Readonly<Record<string, unknown>> | ReadonlyArray<HookDefinition>)
      : undefined

  const mcpServers =
    isPlainObject(source["mcpServers"]) || Array.isArray(source["mcpServers"])
      ? (source["mcpServers"] as
          | Readonly<Record<string, Readonly<Record<string, unknown>>>>
          | ReadonlyArray<Readonly<Record<string, unknown>>>)
      : undefined

  return {
    ...(schemaVersion !== undefined ? { schemaVersion } : {}),
    ...(asOptionalString(source["organizationId"]) !== undefined
      ? { organizationId: asOptionalString(source["organizationId"]) }
      : {}),
    ...(asOptionalBoolean(source["forceRemoteSettingsRefresh"]) !== undefined
      ? { forceRemoteSettingsRefresh: asOptionalBoolean(source["forceRemoteSettingsRefresh"]) }
      : {}),
    ...(asOptionalBoolean(source["allowManagedPermissionRulesOnly"]) !== undefined
      ? {
          allowManagedPermissionRulesOnly: asOptionalBoolean(
            source["allowManagedPermissionRulesOnly"]
          )
        }
      : {}),
    ...(asOptionalBoolean(source["allowManagedHooksOnly"]) !== undefined
      ? { allowManagedHooksOnly: asOptionalBoolean(source["allowManagedHooksOnly"]) }
      : {}),
    ...(asOptionalBoolean(source["allowManagedMcpServersOnly"]) !== undefined
      ? { allowManagedMcpServersOnly: asOptionalBoolean(source["allowManagedMcpServersOnly"]) }
      : {}),
    ...(asStringArray(source["enforceAvailableModels"]) !== undefined
      ? { enforceAvailableModels: asStringArray(source["enforceAvailableModels"]) }
      : {}),
    ...(asStringArray(source["deniedModels"]) !== undefined
      ? { deniedModels: asStringArray(source["deniedModels"]) }
      : {}),
    ...(asStringArray(source["allowedProviders"]) !== undefined
      ? { allowedProviders: asStringArray(source["allowedProviders"]) }
      : {}),
    ...(asOptionalBoolean(source["disabled"]) !== undefined
      ? { disabled: asOptionalBoolean(source["disabled"]) }
      : {}),
    ...(asOptionalString(source["disabledReason"]) !== undefined
      ? { disabledReason: asOptionalString(source["disabledReason"]) }
      : {}),
    ...(asOptionalString(source["requiredMinimumVersion"]) !== undefined
      ? { requiredMinimumVersion: asOptionalString(source["requiredMinimumVersion"]) }
      : {}),
    ...(asOptionalString(source["requiredMaximumVersion"]) !== undefined
      ? { requiredMaximumVersion: asOptionalString(source["requiredMaximumVersion"]) }
      : {}),
    ...(permissions !== undefined ? { permissions } : {}),
    ...(hooks !== undefined ? { hooks } : {}),
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(asStringArray(source["managedMcpServers"]) !== undefined
      ? { managedMcpServers: asStringArray(source["managedMcpServers"]) }
      : {}),
    ...(asStringArray(source["deniedMcpServers"]) !== undefined
      ? { deniedMcpServers: asStringArray(source["deniedMcpServers"]) }
      : {}),
    ...(telemetry !== undefined ? { telemetry } : {}),
    ...(delegation !== undefined ? { delegation } : {}),
    raw: source
  }
}

function readDiskCache(cachePath: string): EnterprisePolicyDiskCache | undefined {
  try {
    if (!fs.existsSync(cachePath)) return undefined
    const parsed: unknown = JSON.parse(fs.readFileSync(cachePath, "utf8"))
    if (!isPlainObject(parsed)) return undefined
    if (typeof parsed["url"] !== "string" || !isPlainObject(parsed["policy"])) return undefined
    return {
      url: parsed["url"],
      ...(typeof parsed["etag"] === "string" ? { etag: parsed["etag"] } : {}),
      fetchedAt:
        typeof parsed["fetchedAt"] === "string" ? parsed["fetchedAt"] : new Date(0).toISOString(),
      policy: parsed["policy"]
    }
  } catch {
    return undefined
  }
}

function writeDiskCache(cachePath: string, entry: EnterprisePolicyDiskCache): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 })
    const tmp = `${cachePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmp, cachePath)
  } catch {
    // Non-fatal cache write failure (e.g., read-only home)
  }
}

function readMacOsMdmPlist(
  plistPath: string,
  execImpl: typeof execFileSync
): Readonly<Record<string, unknown>> | undefined {
  if (!fs.existsSync(plistPath)) return undefined
  const stdout = execImpl("plutil", ["-convert", "json", "-o", "-", plistPath], {
    encoding: "utf8",
    timeout: 5_000,
    stdio: ["ignore", "pipe", "pipe"]
  })
  const parsed: unknown = JSON.parse(stdout)
  return isPlainObject(parsed) ? parsed : undefined
}

function parseWindowsRegQueryOutput(stdout: string): Readonly<Record<string, unknown>> | undefined {
  const out: Record<string, unknown> = {}
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    const match = /^([^\s]+)\s+REG_(?:SZ|EXPAND_SZ|DWORD|QWORD)\s+(.+)$/.exec(line)
    if (!match) continue
    const key = match[1]!
    const value = match[2]!.trim()
    if (key.toLowerCase() === "policyjson") {
      try {
        const parsed: unknown = JSON.parse(value)
        if (isPlainObject(parsed)) return parsed
      } catch {
        // ignore malformed PolicyJson
      }
    }
    if (value === "0x1" || value.toLowerCase() === "true") {
      out[key] = true
    } else if (value === "0x0" || value.toLowerCase() === "false") {
      out[key] = false
    } else {
      out[key] = value
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function readWindowsRegistryPolicy(
  hiveKey: "HKLM\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode" | "HKCU\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode",
  execImpl: typeof execFileSync
): Readonly<Record<string, unknown>> | undefined {
  try {
    const stdout = execImpl("reg", ["query", hiveKey], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return parseWindowsRegQueryOutput(stdout)
  } catch {
    return undefined
  }
}

function loadManagedFilesTier(
  baseFile: string,
  dropInDir: string,
  warnings: Array<string>
): {
  readonly policy?: EnterpriseManagedPolicy | undefined
  readonly loadedFiles: ReadonlyArray<string>
} {
  let merged: Record<string, unknown> = {}
  const loadedFiles: Array<string> = []

  const readJsonObjectFile = (filePath: string): Record<string, unknown> | undefined => {
    try {
      const raw = fs.readFileSync(filePath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (!isPlainObject(parsed)) {
        warnings.push(`Managed policy file '${filePath}' did not contain a JSON object.`)
        return undefined
      }
      return parsed
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      warnings.push(`Failed to read managed policy file '${filePath}': ${detail}`)
      return undefined
    }
  }

  if (fs.existsSync(baseFile)) {
    const baseObj = readJsonObjectFile(baseFile)
    if (baseObj) {
      merged = deepMergeSettings(merged, baseObj)
      loadedFiles.push(baseFile)
    }
  }

  if (fs.existsSync(dropInDir)) {
    try {
      const entries = fs
        .readdirSync(dropInDir, { withFileTypes: true })
        .filter((d) => (d.isFile() || d.isSymbolicLink()) && d.name.endsWith(".json"))
        .map((d) => d.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

      for (const name of entries) {
        const dropInPath = path.join(dropInDir, name)
        const obj = readJsonObjectFile(dropInPath)
        if (obj) {
          merged = deepMergeSettings(merged, obj)
          loadedFiles.push(dropInPath)
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      warnings.push(`Failed to scan managed settings drop-in directory '${dropInDir}': ${detail}`)
    }
  }

  if (loadedFiles.length === 0) {
    return { loadedFiles: [] }
  }

  return {
    policy: normalizeEnterpriseManagedPolicy(merged),
    loadedFiles
  }
}

/**
 * 4-Tier First-Source-Wins Enterprise Managed Policy Loader:
 *   1. Remote Managed Policy API (ETag / If-None-Match cache + fail-closed `forceRemoteSettingsRefresh`)
 *   2. OS MDM (macOS Managed Preferences plist / Windows HKLM registry)
 *   3. Managed Settings Files (`managed-settings.json` + alphabetical `managed-settings.d/*.json`)
 *   4. Windows HKCU registry seam
 */
export async function loadEnterpriseManagedPolicy(
  options: LoadEnterpriseManagedPolicyOptions = {}
): Promise<LoadEnterpriseManagedPolicyResult> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? os.homedir()
  const execImpl = options.execFileSyncImpl ?? execFileSync
  const warnings: Array<string> = []

  // -------------------------------------------------------------------------
  // Tier 1: Remote Managed Policy API (gated behind #capabilities/cloud in v0.2)
  // -------------------------------------------------------------------------
  const remoteUrl = cloudCapabilities.cloudEnabled
    ? options.remotePolicyUrl?.trim() || env["PSIONIC_MANAGED_POLICY_URL"]?.trim()
    : undefined
  if (remoteUrl && remoteUrl.length > 0) {
    const cachePath = resolveManagedPolicyCachePath(homeDir, options.cachePath)
    const cached = readDiskCache(cachePath)
    const matchingCache = cached && cached.url === remoteUrl ? cached : undefined
    const envForceRefresh =
      env["PSIONIC_FORCE_REMOTE_SETTINGS_REFRESH"] === "1" ||
      env["PSIONIC_FORCE_REMOTE_SETTINGS_REFRESH"]?.toLowerCase() === "true"
    const cacheRequiresRefresh =
      matchingCache?.policy["forceRemoteSettingsRefresh"] === true
    const forceRefresh =
      options.forceRemoteSettingsRefresh === true || envForceRefresh || cacheRequiresRefresh

    const headers: Record<string, string> = {
      accept: "application/json"
    }
    const token = options.remoteAuthToken?.trim() || env["PSIONIC_MANAGED_POLICY_TOKEN"]?.trim()
    if (token) {
      headers["authorization"] = `Bearer ${token}`
    }
    if (matchingCache?.etag) {
      headers["if-none-match"] = matchingCache.etag
    }

    const fetchImpl = options.fetchImpl ?? fetch
    const timeoutMs = Math.max(500, options.remoteTimeoutMs ?? 10_000)

    try {
      const response = await fetchImpl(remoteUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      })

      if (response.status === 304) {
        if (matchingCache) {
          const policy = normalizeEnterpriseManagedPolicy(matchingCache.policy)
          return {
            ok: true,
            blocked: false,
            source: "remote",
            policy,
            etag: response.headers.get("etag") ?? matchingCache.etag,
            fromCache: true,
            notModified: true,
            loadedFiles: [cachePath],
            warnings
          }
        }
        const errMsg = `Remote managed policy returned 304 Not Modified without a local cache for '${remoteUrl}'.`
        if (forceRefresh) {
          return {
            ok: false,
            blocked: true,
            source: "remote",
            loadedFiles: [],
            warnings,
            error: errMsg
          }
        }
        warnings.push(errMsg)
      } else if (response.ok) {
        const parsed: unknown = await response.json()
        if (!isPlainObject(parsed)) {
          const errMsg = `Remote managed policy at '${remoteUrl}' did not return a JSON object.`
          if (forceRefresh) {
            return {
              ok: false,
              blocked: true,
              source: "remote",
              loadedFiles: [],
              warnings,
              error: errMsg
            }
          }
          warnings.push(errMsg)
        } else {
          const etag = response.headers.get("etag") ?? undefined
          writeDiskCache(cachePath, {
            url: remoteUrl,
            ...(etag !== undefined ? { etag } : {}),
            fetchedAt: new Date().toISOString(),
            policy: parsed
          })
          return {
            ok: true,
            blocked: false,
            source: "remote",
            policy: normalizeEnterpriseManagedPolicy(parsed),
            ...(etag !== undefined ? { etag } : {}),
            fromCache: false,
            notModified: false,
            loadedFiles: [cachePath],
            warnings
          }
        }
      } else {
        const errMsg = `Remote managed policy fetch failed with HTTP ${response.status} from '${remoteUrl}'.`
        if (forceRefresh) {
          return {
            ok: false,
            blocked: true,
            source: "remote",
            loadedFiles: [],
            warnings,
            error: `${errMsg} Startup blocked (forceRemoteSettingsRefresh=true).`
          }
        }
        warnings.push(errMsg)
        if (matchingCache) {
          return {
            ok: true,
            blocked: false,
            source: "remote",
            policy: normalizeEnterpriseManagedPolicy(matchingCache.policy),
            ...(matchingCache.etag !== undefined ? { etag: matchingCache.etag } : {}),
            fromCache: true,
            notModified: false,
            loadedFiles: [cachePath],
            warnings
          }
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const errMsg = `Remote managed policy fetch error for '${remoteUrl}': ${detail}`
      if (forceRefresh) {
        return {
          ok: false,
          blocked: true,
          source: "remote",
          loadedFiles: [],
          warnings,
          error: `${errMsg} Startup blocked (forceRemoteSettingsRefresh=true).`
        }
      }
      warnings.push(errMsg)
      if (matchingCache) {
        return {
          ok: true,
          blocked: false,
          source: "remote",
          policy: normalizeEnterpriseManagedPolicy(matchingCache.policy),
          ...(matchingCache.etag !== undefined ? { etag: matchingCache.etag } : {}),
          fromCache: true,
          notModified: false,
          loadedFiles: [cachePath],
          warnings
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tier 2: OS MDM (macOS Managed Preferences plist / Windows HKLM)
  // -------------------------------------------------------------------------
  try {
    let mdmRaw: Readonly<Record<string, unknown>> | undefined
    const mdmFiles: Array<string> = []
    if (options.readOsMdmPolicy) {
      mdmRaw = await options.readOsMdmPolicy()
    } else if (!options.disableSystemProbes) {
      if (platform === "darwin") {
        const plistPath = options.macOsMdmPlistPath ?? DEFAULT_MACOS_MDM_PLIST_PATH
        mdmRaw = readMacOsMdmPlist(plistPath, execImpl)
        if (mdmRaw) mdmFiles.push(plistPath)
      } else if (platform === "win32") {
        mdmRaw = readWindowsRegistryPolicy(
          "HKLM\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode",
          execImpl
        )
      }
    }
    if (mdmRaw && isPlainObject(mdmRaw) && Object.keys(mdmRaw).length > 0) {
      return {
        ok: true,
        blocked: false,
        source: "os-mdm",
        policy: normalizeEnterpriseManagedPolicy(mdmRaw),
        loadedFiles: mdmFiles,
        warnings
      }
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    warnings.push(`Failed to read OS MDM managed policy: ${detail}`)
  }

  // -------------------------------------------------------------------------
  // Tier 3: Managed Settings Files (`managed-settings.json` + `managed-settings.d/*.json`)
  // -------------------------------------------------------------------------
  const hasExplicitManagedFilesTarget =
    options.managedSettingsDir !== undefined || options.managedSettingsPath !== undefined
  if (hasExplicitManagedFilesTarget || !options.disableSystemProbes) {
    const baseDir = options.managedSettingsDir
      ? path.resolve(options.managedSettingsDir)
      : options.managedSettingsPath
        ? path.dirname(path.resolve(options.managedSettingsPath))
        : resolveDefaultManagedSettingsDir(platform, env)
    const baseFile = options.managedSettingsPath
      ? path.resolve(options.managedSettingsPath)
      : path.join(baseDir, "managed-settings.json")
    const dropInDir = path.join(baseDir, "managed-settings.d")

    const filesResult = loadManagedFilesTier(baseFile, dropInDir, warnings)
    if (filesResult.policy) {
      return {
        ok: true,
        blocked: false,
        source: "managed-files",
        policy: filesResult.policy,
        loadedFiles: filesResult.loadedFiles,
        warnings
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tier 4: Windows HKCU
  // -------------------------------------------------------------------------
  try {
    let hkcuRaw: Readonly<Record<string, unknown>> | undefined
    if (options.readWindowsHkcuPolicy) {
      hkcuRaw = await options.readWindowsHkcuPolicy()
    } else if (!options.disableSystemProbes && platform === "win32") {
      hkcuRaw = readWindowsRegistryPolicy(
        "HKCU\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode",
        execImpl
      )
    }
    if (hkcuRaw && isPlainObject(hkcuRaw) && Object.keys(hkcuRaw).length > 0) {
      return {
        ok: true,
        blocked: false,
        source: "windows-hkcu",
        policy: normalizeEnterpriseManagedPolicy(hkcuRaw),
        loadedFiles: [],
        warnings
      }
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    warnings.push(`Failed to read Windows HKCU managed policy: ${detail}`)
  }

  return {
    ok: true,
    blocked: false,
    source: "none",
    loadedFiles: [],
    warnings
  }
}

/**
 * Synchronous local-only Enterprise Managed Policy loader (Tiers 2–4, zero network I/O):
 *   2. OS MDM (macOS `/Library/Managed Preferences/com.openagents.psionic-code.plist` / Windows HKLM)
 *   3. System Managed Settings Files (`managed-settings.json` + alphabetical `managed-settings.d/*.json`)
 *   4. Windows HKCU registry seam
 *
 * Returns `undefined` cleanly when no managed policy files or OS MDM keys exist on disk
 * (<0.5ms fast path on standard developer/user machines).
 */
export function loadLocalEnterpriseManagedPolicySync(
  options: LoadLocalEnterpriseManagedPolicySyncOptions = {}
): EnterpriseManagedPolicy | undefined {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const execImpl = options.execFileSyncImpl ?? execFileSync
  const warnings: Array<string> = []

  const explicitFilesDir = options.systemPolicyDir ?? options.managedSettingsDir
  const hasExplicitFilesOverride =
    explicitFilesDir !== undefined || options.managedSettingsPath !== undefined
  const hasExplicitMdmOverride =
    options.macOsMdmPlistPath !== undefined || options.readOsMdmPolicySync !== undefined
  const hasExplicitHkcuOverride = options.readWindowsHkcuPolicySync !== undefined
  const allowHostProbes =
    options.disableSystemProbes !== true &&
    !hasExplicitFilesOverride &&
    !hasExplicitMdmOverride &&
    !hasExplicitHkcuOverride

  // Tier 2: OS MDM (macOS Managed Preferences plist / Windows HKLM)
  try {
    let mdmRaw: Readonly<Record<string, unknown>> | undefined
    if (options.readOsMdmPolicySync) {
      mdmRaw = options.readOsMdmPolicySync()
    } else if (options.macOsMdmPlistPath !== undefined) {
      mdmRaw = readMacOsMdmPlist(options.macOsMdmPlistPath, execImpl)
    } else if (allowHostProbes) {
      if (platform === "darwin") {
        mdmRaw = readMacOsMdmPlist(DEFAULT_MACOS_MDM_PLIST_PATH, execImpl)
      } else if (platform === "win32") {
        mdmRaw = readWindowsRegistryPolicy(
          "HKLM\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode",
          execImpl
        )
      }
    }
    if (mdmRaw && isPlainObject(mdmRaw) && Object.keys(mdmRaw).length > 0) {
      return normalizeEnterpriseManagedPolicy(mdmRaw)
    }
  } catch {
    // Ignore local MDM probe errors and fall through to Tier 3
  }

  // Tier 3: Managed Settings Files (`managed-settings.json` + alphabetical `managed-settings.d/*.json`)
  if (hasExplicitFilesOverride || allowHostProbes) {
    const baseDir = explicitFilesDir
      ? path.resolve(explicitFilesDir)
      : options.managedSettingsPath
        ? path.dirname(path.resolve(options.managedSettingsPath))
        : resolveDefaultManagedSettingsDir(platform, env)
    const baseFile = options.managedSettingsPath
      ? path.resolve(options.managedSettingsPath)
      : path.join(baseDir, "managed-settings.json")
    const dropInDir = path.join(baseDir, "managed-settings.d")

    const filesResult = loadManagedFilesTier(baseFile, dropInDir, warnings)
    if (filesResult.policy) {
      return filesResult.policy
    }
  }

  // Tier 4: Windows HKCU
  try {
    let hkcuRaw: Readonly<Record<string, unknown>> | undefined
    if (options.readWindowsHkcuPolicySync) {
      hkcuRaw = options.readWindowsHkcuPolicySync()
    } else if (allowHostProbes && platform === "win32") {
      hkcuRaw = readWindowsRegistryPolicy(
        "HKCU\\SOFTWARE\\Policies\\OpenAgents\\PsionicCode",
        execImpl
      )
    }
    if (hkcuRaw && isPlainObject(hkcuRaw) && Object.keys(hkcuRaw).length > 0) {
      return normalizeEnterpriseManagedPolicy(hkcuRaw)
    }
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
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    !Number.isInteger(patch) ||
    major < 0 ||
    minor < 0 ||
    patch < 0 ||
    !/^\d+$/.test(nums[0] ?? "") ||
    (nums[1] !== undefined && !/^\d+$/.test(nums[1])) ||
    (nums[2] !== undefined && !/^\d+$/.test(nums[2]))
  ) {
    return undefined
  }
  const prerelease = prePart.length > 0 ? prePart.split(".") : []
  return { major, minor, patch, prerelease }
}

/**
 * Compare two SemVer 2.0.0 version strings.
 * Returns `-1` if `a < b`, `0` if `a == b`, `1` if `a > b`.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) {
    return a === b ? 0 : a < b ? -1 : 1
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1

  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const maxLen = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < maxLen; i += 1) {
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) {
      const na = Number.parseInt(ai, 10)
      const nb = Number.parseInt(bi, 10)
      if (na !== nb) return na < nb ? -1 : 1
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1
    }
  }
  return 0
}

function matchesWildcardPattern(candidate: string, pattern: string): boolean {
  const c = candidate.trim().toLowerCase()
  const p = pattern.trim().toLowerCase()
  if (p === "*") return true
  if (!p.includes("*")) return c === p
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
  return new RegExp(`^${escaped}$`).test(c)
}

export function checkVersionConstraints(
  currentVersion: string,
  policy: EnterpriseManagedPolicy | undefined
): VersionPinCheckResult {
  if (!policy) return { allowed: true }
  if (policy.requiredMinimumVersion) {
    if (compareSemver(currentVersion, policy.requiredMinimumVersion) < 0) {
      return {
        allowed: false,
        code: "version_below_minimum",
        reason: `Psionic Code version ${currentVersion} is below enterprise requiredMinimumVersion (${policy.requiredMinimumVersion}). Run \`psi update\`.`
      }
    }
  }
  if (policy.requiredMaximumVersion) {
    if (compareSemver(currentVersion, policy.requiredMaximumVersion) > 0) {
      return {
        allowed: false,
        code: "version_above_maximum",
        reason: `Psionic Code version ${currentVersion} exceeds enterprise requiredMaximumVersion (${policy.requiredMaximumVersion}).`
      }
    }
  }
  return { allowed: true }
}

export function checkModelAllowed(
  model: string,
  provider: string | undefined,
  policy: EnterpriseManagedPolicy | undefined
): ModelGovernanceCheckResult {
  if (!policy) return { allowed: true }

  if (policy.allowedProviders && policy.allowedProviders.length > 0 && provider) {
    const providerAllowed = policy.allowedProviders.some((allowed) =>
      matchesWildcardPattern(provider, allowed)
    )
    if (!providerAllowed) {
      return {
        allowed: false,
        code: "provider_not_allowed",
        reason: `Provider '${provider}' is blocked by enterprise managed policy (allowedProviders: ${policy.allowedProviders.join(", ")}).`
      }
    }
  }

  if (policy.deniedModels && policy.deniedModels.length > 0) {
    const matchedDeny = policy.deniedModels.find((pat) => matchesWildcardPattern(model, pat))
    if (matchedDeny) {
      return {
        allowed: false,
        code: "model_denied",
        reason: `Model '${model}' is blocked by enterprise managed policy (deniedModels: '${matchedDeny}').`
      }
    }
  }

  if (policy.enforceAvailableModels && policy.enforceAvailableModels.length > 0) {
    const matchedAllow = policy.enforceAvailableModels.some((pat) =>
      matchesWildcardPattern(model, pat)
    )
    if (!matchedAllow) {
      return {
        allowed: false,
        code: "model_not_in_allowlist",
        reason: `Model '${model}' is not in enterprise enforceAvailableModels (${policy.enforceAvailableModels.join(", ")}).`
      }
    }
  }

  return { allowed: true }
}

export function evaluateEnterprisePolicyConstraints(
  policy: EnterpriseManagedPolicy | undefined,
  context: {
    readonly currentVersion?: string | undefined
    readonly model?: string | undefined
    readonly provider?: string | undefined
  } = {}
): EnterprisePolicyEvaluation {
  const lockouts: EnterprisePolicyLockouts = {
    allowManagedPermissionRulesOnly: policy?.allowManagedPermissionRulesOnly === true,
    allowManagedHooksOnly: policy?.allowManagedHooksOnly === true,
    allowManagedMcpServersOnly: policy?.allowManagedMcpServersOnly === true
  }

  if (!policy) {
    return {
      allowed: true,
      blockedByKillSwitch: false,
      blockedByVersion: false,
      blockedByModel: false,
      violations: [],
      lockouts
    }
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

  return {
    allowed: violations.length === 0,
    blockedByKillSwitch,
    blockedByVersion,
    blockedByModel,
    violations,
    lockouts
  }
}

// ---------------------------------------------------------------------------
// Managed-Only Lockout Filters & Payload Extractors
// ---------------------------------------------------------------------------

export function extractManagedPermissionRules(
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<PermissionRule> {
  if (!policy?.permissions) return []
  return parsePermissionRulesFromSettingsJson(
    JSON.stringify({ permissions: policy.permissions }),
    "policy"
  )
}

export function extractManagedHooks(
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<HookDefinition> {
  if (!policy?.hooks) return []
  if (Array.isArray(policy.hooks)) {
    return policy.hooks.map((h) => ({ ...h, source: "policy" as const }))
  }
  return parseHookDefinitionsFromSettingsJson(JSON.stringify({ hooks: policy.hooks }), "policy")
}

export function extractManagedMcpServerNames(
  policy: EnterpriseManagedPolicy | undefined
): ReadonlySet<string> {
  const names = new Set<string>()
  if (!policy) return names
  if (policy.managedMcpServers) {
    for (const name of policy.managedMcpServers) {
      names.add(name.trim().toLowerCase())
    }
  }
  if (policy.mcpServers) {
    if (Array.isArray(policy.mcpServers)) {
      for (const entry of policy.mcpServers) {
        if (typeof entry["name"] === "string" && entry["name"].trim().length > 0) {
          names.add(entry["name"].trim().toLowerCase())
        }
      }
    } else {
      for (const name of Object.keys(policy.mcpServers)) {
        names.add(name.trim().toLowerCase())
      }
    }
  }
  return names
}

export function filterPermissionRulesForPolicy(
  rules: ReadonlyArray<PermissionRule>,
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<PermissionRule> {
  if (policy?.allowManagedPermissionRulesOnly !== true) {
    return rules
  }
  return rules.filter((r) => r.source === "policy")
}

export function filterHooksForPolicy(
  hooks: ReadonlyArray<HookDefinition>,
  policy: EnterpriseManagedPolicy | undefined
): ReadonlyArray<HookDefinition> {
  if (policy?.allowManagedHooksOnly !== true) {
    return hooks
  }
  return hooks.filter((h) => h.source === "policy")
}

export function extractDeniedMcpServerNames(
  policy: EnterpriseManagedPolicy | undefined
): ReadonlySet<string> {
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
      ? servers.filter(
          (srv) => !deniedPatterns.some((pat) => matchesWildcardPattern(srv.name, pat))
        )
      : servers
  if (policy.allowManagedMcpServersOnly !== true) {
    return afterDeny
  }
  const managedNames = extractManagedMcpServerNames(policy)
  return afterDeny.filter((srv) => {
    const lowerName = srv.name.trim().toLowerCase()
    if (managedNames.has(lowerName)) return true
    return srv.sources.some(
      (src) =>
        src.displayPath.includes("managed-settings") || src.filePath.includes("managed-settings")
    )
  })
}
