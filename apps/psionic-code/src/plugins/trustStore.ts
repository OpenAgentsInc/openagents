/**
 * Stage 1 (`PLG-01`, `#14928`) — Host-Only 4-Step Trust Ledger (`Install != Enable != Grant != Admit`)
 * and 2-Way `.git` Worktree Pointer Verification (`CPL-08`).
 *
 * Enforces (`SPEC.md` §2.2):
 *   1. `Install`: Unpacked & verified in `blobStore`; zero capabilities active.
 *   2. `Enable`: Scoped catalog opt-in; workspace `enabledPlugins` NEVER auto-installs or
 *      auto-enables uninstalled plugins (`claude-code` `2.1.349` fix).
 *   3. `Grant`: Host-only `0o600` `~/.openagents/plugins/trust-ledger.json` binding exact
 *      `(pluginId, releaseDigest, grantedScopes, allowedHosts, maxCallMsat, maxTurnUsdMicros)`;
 *      workspace files can NEVER synthesize or widen a `Grant`.
 *   4. `Admit`: Deep-frozen per-session `ResolvedPluginSnapshot[]` + `NIP-RUN` (`kind:3187`)
 *      `session_admit` pin so mid-session disk mutations never swap code mid-session.
 *   5. `CPL-08`: Bidirectional `.git` `gitdir:` forward/back-pointer `realpath` verification
 *      before trusting any workspace-relative plugin, skill, or agent root.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Schema from "effect/Schema"
import {
  NIP_RUN_JOURNAL_KIND,
  NIP_RUN_V1_SCHEMA,
  encodeNipRunRecordV1Jcs,
  validateNipRunRecordV1,
  type NipRunRecordV1
} from "@openagentsinc/shared/plugin-vnext.ts"
import { isDesktopUiPluginId } from "@openagentsinc/shared/core-plugin-catalog.ts"
import { isVirtualBundledPluginId, listVirtualBundledCorePlugins } from "./bundledCoreCatalog.ts"

export { isVirtualBundledPluginId }
import {
  isNonZeroLowerHex64,
  isValidPluginId,
  makeDefaultZeroSpendGrant,
  sha256HexJcs,
  validatePluginGrantRecord,
  validateResolvedPluginSnapshot,
  type PluginGrantRecord,
  type PluginSourceFormat,
  type PluginTrustTier,
  type QuarantineKind,
  type ResolvedPluginSnapshot
} from "./manifest.ts"
import {
  PLUGIN_CONFIG_SCOPES,
  type PluginConfigScope,
  type ScopedPluginRuleSet
} from "./namespaceResolver.ts"
import {
  resolvePluginsRootDir,
  type QuarantineApprovalEntry,
  type QuarantineOptions
} from "./quarantine.ts"

export class PluginTrustStoreError extends Schema.TaggedError<PluginTrustStoreError>()(
  "PluginTrustStoreError",
  {
    reason: Schema.Literals([
      "plugin_not_installed",
      "workspace_uninstalled_blocked",
      "workspace_grant_forgery_blocked",
      "invalid_git_worktree_pointer",
      "invalid_ledger_format",
      "release_digest_mismatch",
      "io_error"
    ]),
    pluginId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface InstalledPluginLedgerEntry {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly version: string
  readonly trustTier: PluginTrustTier
  readonly sourceFormat: PluginSourceFormat
  readonly blobDir: string
  readonly installedAtMs: number
  readonly nipExtCoord?: string | null | undefined
  readonly nipCapCoord?: string | null | undefined
  readonly signerPubkey?: string | null | undefined
  readonly pinnedSwarmSigner?: boolean | undefined
  readonly revoked?: boolean | undefined
  readonly revocationReason?: string | undefined
}

export interface HostTrustLedgerData {
  readonly formatVersion: 1
  readonly updatedAtMs: number
  readonly installed: Readonly<Record<string, InstalledPluginLedgerEntry>>
  readonly scopedRules: Readonly<
    Record<
      Exclude<PluginConfigScope, "workspace">,
      {
        readonly enabled: ReadonlyArray<string>
        readonly disabled: ReadonlyArray<string>
      }
    >
  >
  /** Keyed by `<pluginId>@<releaseDigest>` so digest upgrades never silently inherit stale grants. */
  readonly grants: Readonly<Record<string, PluginGrantRecord>>
  /** Keyed by `<pluginId>:<kind>:<capabilityId>` bound to exact content `sha256`. */
  readonly capabilityApprovals: Readonly<Record<string, QuarantineApprovalEntry>>
  /** When `true`, bundled `psionic-defaults` plugins default to disabled unless explicitly re-enabled (`ZC-02`). */
  readonly disableAllDefaults?: boolean | undefined
}

export interface AdmittedSessionPin {
  readonly sessionId: string
  readonly admittedAtSec: number
  readonly snapshots: ReadonlyArray<ResolvedPluginSnapshot>
  readonly nipRunRecord: NipRunRecordV1
  readonly nipRunJcs: string
}

export interface GitWorktreeIntegrityResult {
  readonly ok: boolean
  readonly kind: "no-git" | "standard-repo" | "linked-worktree" | "git-submodule" | "forged"
  readonly repoRoot?: string | undefined
  readonly adminGitDir?: string | undefined
  readonly commonGitDir?: string | undefined
  readonly reason?: string | undefined
  readonly message?: string | undefined
}

const DEFAULT_DUMMY_PUBKEY = "1".repeat(64)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function emptyHostTrustLedger(nowMs = 0): HostTrustLedgerData {
  return {
    formatVersion: 1,
    updatedAtMs: nowMs,
    installed: {},
    scopedRules: {
      admin: { enabled: [], disabled: [] },
      profile: { enabled: [], disabled: [] },
      user: { enabled: [], disabled: [] }
    },
    grants: {},
    capabilityApprovals: {}
  }
}

export function buildGrantKey(pluginId: string, releaseDigest: string): string {
  return `${pluginId}@${releaseDigest}`
}

export function resolveTrustLedgerPath(options: QuarantineOptions = {}): string {
  return path.join(resolvePluginsRootDir(options), "trust-ledger.json")
}

/**
 * Loads `~/.openagents/plugins/trust-ledger.json` (repairing permissions to `0o600` if needed).
 */
export function loadHostTrustLedger(options: QuarantineOptions = {}): HostTrustLedgerData {
  const ledgerPath = resolveTrustLedgerPath(options)
  if (!fs.existsSync(ledgerPath)) {
    return emptyHostTrustLedger(0)
  }

  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(ledgerPath)
  } catch (err) {
    throw new PluginTrustStoreError({
      reason: "io_error",
      message: `Unable to stat trust ledger '${ledgerPath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new PluginTrustStoreError({
      reason: "invalid_ledger_format",
      message: `Refused symlink or non-regular trust ledger at '${ledgerPath}'.`
    })
  }
  if (process.platform !== "win32" && (lstat.mode & 0o077) !== 0) {
    try {
      fs.chmodSync(ledgerPath, 0o600)
    } catch {
      // Best-effort tighten
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(ledgerPath, "utf8"))
  } catch (err) {
    throw new PluginTrustStoreError({
      reason: "invalid_ledger_format",
      message: `Corrupted JSON in trust ledger '${ledgerPath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }

  if (!isPlainRecord(parsed) || parsed["formatVersion"] !== 1) {
    throw new PluginTrustStoreError({
      reason: "invalid_ledger_format",
      message: `Unsupported trust ledger format in '${ledgerPath}'.`
    })
  }

  const rawRules = isPlainRecord(parsed["scopedRules"]) ? parsed["scopedRules"] : {}
  const readRuleScope = (scope: "admin" | "profile" | "user") => {
    const entry = isPlainRecord(rawRules[scope]) ? rawRules[scope] : {}
    const enabled = Array.isArray(entry["enabled"])
      ? entry["enabled"].filter((x): x is string => typeof x === "string")
      : []
    const disabled = Array.isArray(entry["disabled"])
      ? entry["disabled"].filter((x): x is string => typeof x === "string")
      : []
    return { enabled, disabled }
  }

  const installed: Record<string, InstalledPluginLedgerEntry> = {}
  if (isPlainRecord(parsed["installed"])) {
    for (const [pluginId, rawEntry] of Object.entries(parsed["installed"])) {
      if (!isValidPluginId(pluginId) || !isPlainRecord(rawEntry)) continue
      if (
        typeof rawEntry["releaseDigest"] === "string" &&
        isNonZeroLowerHex64(rawEntry["releaseDigest"]) &&
        typeof rawEntry["version"] === "string" &&
        typeof rawEntry["trustTier"] === "string" &&
        typeof rawEntry["sourceFormat"] === "string" &&
        typeof rawEntry["blobDir"] === "string" &&
        typeof rawEntry["installedAtMs"] === "number"
      ) {
        installed[pluginId] = {
          pluginId,
          releaseDigest: rawEntry["releaseDigest"],
          version: rawEntry["version"],
          trustTier: rawEntry["trustTier"] as PluginTrustTier,
          sourceFormat: rawEntry["sourceFormat"] as PluginSourceFormat,
          blobDir: rawEntry["blobDir"],
          installedAtMs: rawEntry["installedAtMs"],
          ...(typeof rawEntry["nipExtCoord"] === "string" || rawEntry["nipExtCoord"] === null
            ? { nipExtCoord: rawEntry["nipExtCoord"] }
            : {}),
          ...(typeof rawEntry["nipCapCoord"] === "string" || rawEntry["nipCapCoord"] === null
            ? { nipCapCoord: rawEntry["nipCapCoord"] }
            : {}),
          ...(typeof rawEntry["signerPubkey"] === "string" || rawEntry["signerPubkey"] === null
            ? { signerPubkey: rawEntry["signerPubkey"] }
            : {}),
          ...(typeof rawEntry["pinnedSwarmSigner"] === "boolean"
            ? { pinnedSwarmSigner: rawEntry["pinnedSwarmSigner"] }
            : {}),
          ...(typeof rawEntry["revoked"] === "boolean" ? { revoked: rawEntry["revoked"] } : {}),
          ...(typeof rawEntry["revocationReason"] === "string"
            ? { revocationReason: rawEntry["revocationReason"] }
            : {})
        }
      }
    }
  }

  const grants: Record<string, PluginGrantRecord> = {}
  if (isPlainRecord(parsed["grants"])) {
    for (const [grantKey, rawGrant] of Object.entries(parsed["grants"])) {
      try {
        const validated = validatePluginGrantRecord(rawGrant)
        grants[grantKey] = validated
      } catch {
        // Drop malformed grant record
      }
    }
  }

  const capabilityApprovals: Record<string, QuarantineApprovalEntry> = {}
  if (isPlainRecord(parsed["capabilityApprovals"])) {
    for (const [capKey, rawCap] of Object.entries(parsed["capabilityApprovals"])) {
      if (
        isPlainRecord(rawCap) &&
        typeof rawCap["capabilityKey"] === "string" &&
        typeof rawCap["pluginId"] === "string" &&
        typeof rawCap["kind"] === "string" &&
        typeof rawCap["capabilityId"] === "string" &&
        typeof rawCap["sha256"] === "string" &&
        isNonZeroLowerHex64(rawCap["sha256"]) &&
        typeof rawCap["approvedAtMs"] === "number"
      ) {
        capabilityApprovals[capKey] = {
          capabilityKey: rawCap["capabilityKey"],
          pluginId: rawCap["pluginId"],
          kind: rawCap["kind"] as QuarantineKind,
          capabilityId: rawCap["capabilityId"],
          sha256: rawCap["sha256"],
          approvedAtMs: rawCap["approvedAtMs"]
        }
      }
    }
  }

  return {
    formatVersion: 1,
    updatedAtMs: typeof parsed["updatedAtMs"] === "number" ? parsed["updatedAtMs"] : 0,
    installed,
    scopedRules: {
      admin: readRuleScope("admin"),
      profile: readRuleScope("profile"),
      user: readRuleScope("user")
    },
    grants,
    capabilityApprovals,
    ...(parsed["disableAllDefaults"] === true ? { disableAllDefaults: true } : {})
  }
}

/**
 * Atomically writes `~/.openagents/plugins/trust-ledger.json` with strict `0o600` permissions.
 */
export function saveHostTrustLedger(
  ledger: HostTrustLedgerData,
  options: QuarantineOptions = {}
): string {
  const ledgerPath = resolveTrustLedgerPath(options)
  const dir = path.dirname(ledgerPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`
  const payload = `${JSON.stringify(ledger, null, 2)}\n`
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 })
  if (process.platform !== "win32") {
    fs.chmodSync(tmpPath, 0o600)
  }
  fs.renameSync(tmpPath, ledgerPath)
  return ledgerPath
}

/**
 * Step 1 (`Install`): Records an installed blob in the host ledger with ZERO active capabilities
 * (`enabled` is NOT set, `Grant` is NOT created).
 */
export function recordPluginInstallInLedger(
  entry: InstalledPluginLedgerEntry,
  options: QuarantineOptions & { readonly nowMs?: number | undefined } = {}
): HostTrustLedgerData {
  const current = loadHostTrustLedger(options)
  const nowMs = options.nowMs ?? Date.now()
  const next: HostTrustLedgerData = {
    ...current,
    updatedAtMs: nowMs,
    installed: {
      ...current.installed,
      [entry.pluginId]: entry
    }
  }
  saveHostTrustLedger(next, options)
  return next
}

/**
 * Step 2 (`Enable` / `Disable` on host scopes `admin | profile | user`):
 * Refuses to enable any plugin that has not completed Step 1 (`Install`).
 */
export function setHostPluginEnablement(
  input: {
    readonly pluginId: string
    readonly scope: Exclude<PluginConfigScope, "workspace">
    readonly enabled: boolean
    readonly nowMs?: number | undefined
  },
  options: QuarantineOptions = {}
): HostTrustLedgerData {
  const current = loadHostTrustLedger(options)
  if (
    input.enabled &&
    !current.installed[input.pluginId] &&
    !isVirtualBundledPluginId(input.pluginId) &&
    !isDesktopUiPluginId(input.pluginId)
  ) {
    throw new PluginTrustStoreError({
      reason: "plugin_not_installed",
      pluginId: input.pluginId,
      message: `Cannot enable uninstalled plugin '${input.pluginId}' (Install != Enable).`
    })
  }

  const prevScope = current.scopedRules[input.scope]
  const nextEnabled = new Set(prevScope.enabled)
  const nextDisabled = new Set(prevScope.disabled)
  if (input.enabled) {
    nextEnabled.add(input.pluginId)
    nextDisabled.delete(input.pluginId)
  } else {
    nextDisabled.add(input.pluginId)
    nextEnabled.delete(input.pluginId)
  }

  const next: HostTrustLedgerData = {
    ...current,
    updatedAtMs: input.nowMs ?? Date.now(),
    scopedRules: {
      ...current.scopedRules,
      [input.scope]: {
        enabled: [...nextEnabled].sort(),
        disabled: [...nextDisabled].sort()
      }
    }
  }
  saveHostTrustLedger(next, options)
  return next
}

/**
 * Bulk-disables 100% of bundled default and user-installed plugins (`Bare Model Mode`, `ZC-02`).
 * Sets `disableAllDefaults: true` while clearing `user.enabled` so re-enabling a single plugin
 * subsequently activates ONLY that plugin while all other defaults remain off.
 */
export function disableAllPlugins(
  options: QuarantineOptions & {
    readonly extraPluginIds?: ReadonlyArray<string> | undefined
    readonly nowMs?: number | undefined
  } = {}
): HostTrustLedgerData {
  const current = loadHostTrustLedger(options)
  const nextDisabled = new Set<string>(Object.keys(current.installed))
  for (const id of options.extraPluginIds ?? []) {
    const clean = id.trim().toLowerCase()
    if (isValidPluginId(clean) && !isVirtualBundledPluginId(clean)) {
      nextDisabled.add(clean)
    }
  }
  const next: HostTrustLedgerData = {
    ...current,
    updatedAtMs: options.nowMs ?? Date.now(),
    disableAllDefaults: true,
    scopedRules: {
      admin: {
        enabled: [...current.scopedRules.admin.enabled],
        disabled: [
          ...new Set([...current.scopedRules.admin.disabled, ...current.scopedRules.admin.enabled])
        ].sort()
      },
      profile: {
        enabled: [...current.scopedRules.profile.enabled],
        disabled: [
          ...new Set([
            ...current.scopedRules.profile.disabled,
            ...current.scopedRules.profile.enabled
          ])
        ].sort()
      },
      user: {
        enabled: [],
        disabled: [...nextDisabled].sort()
      }
    }
  }
  saveHostTrustLedger(next, options)
  return next
}

/**
 * Restores out-of-the-box `psionic-defaults` enablement (`disableAllDefaults: false`),
 * clearing `psionic/*` user overrides while preserving user-installed third-party rules.
 */
export function resetDefaultPluginEnablement(
  options: QuarantineOptions & { readonly nowMs?: number | undefined } = {}
): HostTrustLedgerData {
  const current = loadHostTrustLedger(options)
  const virtualIds = new Set(listVirtualBundledCorePlugins().map((p) => p.pluginId as string))
  const isDefaultEntry = (id: string): boolean =>
    virtualIds.has(id) ||
    isDesktopUiPluginId(id) ||
    id.startsWith("psionic/core-") ||
    id.startsWith("psionic/oa-") ||
    id.startsWith("psionic/desktop-")
  const nextEnabled = current.scopedRules.user.enabled.filter((id) => !isDefaultEntry(id))
  const nextDisabled = current.scopedRules.user.disabled.filter((id) => !isDefaultEntry(id))
  const { disableAllDefaults: _omitted, ...rest } = current
  const next: HostTrustLedgerData = {
    ...rest,
    updatedAtMs: options.nowMs ?? Date.now(),
    scopedRules: {
      ...current.scopedRules,
      user: {
        enabled: [...nextEnabled].sort(),
        disabled: [...nextDisabled].sort()
      }
    }
  }
  saveHostTrustLedger(next, options)
  return next
}

/**
 * Enables all default-enabled bundled plugins plus all non-revoked installed user plugins (`ZC-02`).
 */
export function enableAllPlugins(
  options: QuarantineOptions & { readonly nowMs?: number | undefined } = {}
): HostTrustLedgerData {
  const current = loadHostTrustLedger(options)
  const enabledInstalled = Object.values(current.installed)
    .filter((entry) => !entry.revoked)
    .map((entry) => entry.pluginId)
  const enabledInstalledSet = new Set(enabledInstalled)
  const { disableAllDefaults: _omitted, ...rest } = current
  const next: HostTrustLedgerData = {
    ...rest,
    updatedAtMs: options.nowMs ?? Date.now(),
    scopedRules: {
      admin: {
        enabled: [...current.scopedRules.admin.enabled],
        disabled: current.scopedRules.admin.disabled.filter((id) => !enabledInstalledSet.has(id))
      },
      profile: {
        enabled: [...current.scopedRules.profile.enabled],
        disabled: current.scopedRules.profile.disabled.filter((id) => !enabledInstalledSet.has(id))
      },
      user: {
        enabled: [...enabledInstalledSet].sort(),
        disabled: []
      }
    }
  }
  saveHostTrustLedger(next, options)
  return next
}

export interface WorkspacePluginSettingsParseResult {
  readonly enabled: ReadonlyArray<string>
  readonly disabled: ReadonlyArray<string>
  readonly strippedForgedGrantFields: ReadonlyArray<string>
}

/**
 * Extracts workspace `enabledPlugins` / `disabledPlugins` while hard-stripping any forged
 * `grants`, `approvedCapabilities`, `maxCallMsat`, or `maxTurnUsdMicros` fields (`SPEC.md` §2.2).
 */
export function parseUntrustedWorkspacePluginSettings(
  rawSettings: unknown
): WorkspacePluginSettingsParseResult {
  if (!isPlainRecord(rawSettings)) {
    return { enabled: [], disabled: [], strippedForgedGrantFields: [] }
  }

  const stripped: Array<string> = []
  for (const forbiddenKey of [
    "pluginGrants",
    "grants",
    "approvedCapabilities",
    "maxCallMsat",
    "maxTurnUsdMicros"
  ]) {
    if (forbiddenKey in rawSettings) {
      stripped.push(forbiddenKey)
    }
  }

  const enabled = new Set<string>()
  const disabled = new Set<string>()

  const rawEnabled = rawSettings["enabledPlugins"]
  if (Array.isArray(rawEnabled)) {
    for (const item of rawEnabled) {
      if (typeof item === "string" && item.trim().length > 0) {
        enabled.add(item.trim().toLowerCase())
      }
    }
  } else if (isPlainRecord(rawEnabled)) {
    for (const [key, val] of Object.entries(rawEnabled)) {
      const clean = key.trim().toLowerCase()
      if (!clean) continue
      if (val === true) enabled.add(clean)
      else if (val === false) disabled.add(clean)
    }
  }

  const rawDisabled = rawSettings["disabledPlugins"]
  if (Array.isArray(rawDisabled)) {
    for (const item of rawDisabled) {
      if (typeof item === "string" && item.trim().length > 0) {
        const clean = item.trim().toLowerCase()
        disabled.add(clean)
        enabled.delete(clean)
      }
    }
  }

  return {
    enabled: [...enabled].sort(),
    disabled: [...disabled].sort(),
    strippedForgedGrantFields: stripped
  }
}

export interface FilteredWorkspaceEnablement {
  readonly workspaceRuleSet: ScopedPluginRuleSet
  readonly blockedUninstalledPluginIds: ReadonlyArray<string>
}

/**
 * Enforces the `claude-code` `2.1.349` anti-auto-install invariant:
 * Workspace `enabledPlugins` entries referencing uninstalled plugins are blocked and logged,
 * never auto-installed or auto-enabled!
 */
export function filterWorkspaceEnablementAgainstInstalled(
  ledger: HostTrustLedgerData,
  workspaceSettings: {
    readonly enabled: ReadonlyArray<string>
    readonly disabled: ReadonlyArray<string>
  }
): FilteredWorkspaceEnablement {
  const allowedEnabled: Array<string> = []
  const blockedUninstalled: Array<string> = []

  for (const pluginId of workspaceSettings.enabled) {
    if (ledger.installed[pluginId] !== undefined || isVirtualBundledPluginId(pluginId)) {
      allowedEnabled.push(pluginId)
    } else {
      blockedUninstalled.push(pluginId)
    }
  }

  return {
    workspaceRuleSet: {
      scope: "workspace",
      enabled: allowedEnabled,
      disabled: workspaceSettings.disabled
    },
    blockedUninstalledPluginIds: blockedUninstalled
  }
}

/**
 * Step 3 (`Grant`): Persists a host-only `PluginGrantRecord` bound to exact `(pluginId, releaseDigest)`.
 */
export function recordHostPluginGrant(
  grantInput: {
    readonly pluginId: string
    readonly releaseDigest: string
    readonly grantedScopes?: ReadonlyArray<string> | undefined
    readonly allowedHosts?: ReadonlyArray<string> | undefined
    readonly maxCallMsat?: number | undefined
    readonly maxTurnUsdMicros?: number | undefined
    readonly approvedCapabilities?: ReadonlyArray<string> | undefined
    readonly grantedAtMs?: number | undefined
  },
  options: QuarantineOptions = {}
): PluginGrantRecord {
  const current = loadHostTrustLedger(options)
  const installed = current.installed[grantInput.pluginId]
  if (!installed) {
    throw new PluginTrustStoreError({
      reason: "plugin_not_installed",
      pluginId: grantInput.pluginId,
      message: `Cannot grant capabilities to uninstalled plugin '${grantInput.pluginId}'.`
    })
  }
  if (installed.releaseDigest !== grantInput.releaseDigest) {
    throw new PluginTrustStoreError({
      reason: "release_digest_mismatch",
      pluginId: grantInput.pluginId,
      message: `Grant releaseDigest '${grantInput.releaseDigest}' does not match installed '${installed.releaseDigest}'.`
    })
  }

  const nowMs = grantInput.grantedAtMs ?? Date.now()
  const baseGrant = makeDefaultZeroSpendGrant({
    pluginId: grantInput.pluginId,
    releaseDigest: grantInput.releaseDigest,
    grantedAtMs: nowMs,
    grantedScopes: grantInput.grantedScopes,
    allowedHosts: grantInput.allowedHosts,
    approvedCapabilities: grantInput.approvedCapabilities
  })
  const grant = validatePluginGrantRecord({
    ...baseGrant,
    ...(grantInput.maxCallMsat !== undefined ? { maxCallMsat: grantInput.maxCallMsat } : {}),
    ...(grantInput.maxTurnUsdMicros !== undefined
      ? { maxTurnUsdMicros: grantInput.maxTurnUsdMicros }
      : {})
  })

  const key = buildGrantKey(grant.pluginId, grant.releaseDigest)
  const next: HostTrustLedgerData = {
    ...current,
    updatedAtMs: nowMs,
    grants: {
      ...current.grants,
      [key]: grant
    }
  }
  saveHostTrustLedger(next, options)
  return grant
}

export function getHostPluginGrant(
  ledger: HostTrustLedgerData,
  pluginId: string,
  releaseDigest: string
): PluginGrantRecord | null {
  return ledger.grants[buildGrantKey(pluginId, releaseDigest)] ?? null
}

/**
 * Records explicit user approval for `<pluginId>:<kind>:<capabilityId>` bound to exact `<sha256>`.
 */
export function recordHostCapabilityApproval(
  approval: QuarantineApprovalEntry,
  options: QuarantineOptions = {}
): HostTrustLedgerData {
  const current = loadHostTrustLedger(options)
  const next: HostTrustLedgerData = {
    ...current,
    updatedAtMs: approval.approvedAtMs,
    capabilityApprovals: {
      ...current.capabilityApprovals,
      [approval.capabilityKey]: approval
    }
  }
  saveHostTrustLedger(next, options)
  return next
}

export function removePluginFromHostLedger(
  pluginId: string,
  options: QuarantineOptions & { readonly nowMs?: number | undefined } = {}
): {
  readonly removedEntry: InstalledPluginLedgerEntry | undefined
  readonly ledger: HostTrustLedgerData
} {
  const current = loadHostTrustLedger(options)
  const removedEntry = current.installed[pluginId]
  const nextInstalled = { ...current.installed }
  delete nextInstalled[pluginId]

  const nextGrants: Record<string, PluginGrantRecord> = {}
  for (const [k, v] of Object.entries(current.grants)) {
    if (v.pluginId !== pluginId) nextGrants[k] = v
  }

  const nextApprovals: Record<string, QuarantineApprovalEntry> = {}
  for (const [k, v] of Object.entries(current.capabilityApprovals)) {
    if (v.pluginId !== pluginId) nextApprovals[k] = v
  }

  const stripId = (list: ReadonlyArray<string>) => list.filter((id) => id !== pluginId)
  const next: HostTrustLedgerData = {
    formatVersion: 1,
    updatedAtMs: options.nowMs ?? Date.now(),
    ...(current.disableAllDefaults === true ? { disableAllDefaults: true } : {}),
    installed: nextInstalled,
    scopedRules: {
      admin: {
        enabled: stripId(current.scopedRules.admin.enabled),
        disabled: stripId(current.scopedRules.admin.disabled)
      },
      profile: {
        enabled: stripId(current.scopedRules.profile.enabled),
        disabled: stripId(current.scopedRules.profile.disabled)
      },
      user: {
        enabled: stripId(current.scopedRules.user.enabled),
        disabled: stripId(current.scopedRules.user.disabled)
      }
    },
    grants: nextGrants,
    capabilityApprovals: nextApprovals
  }
  saveHostTrustLedger(next, options)
  return { removedEntry, ledger: next }
}

function deepFreezeValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeValue(item)
    }
    return Object.freeze(value)
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreezeValue((value as Record<string, unknown>)[key])
  }
  return Object.freeze(value)
}

/**
 * Step 4 (`Admit`): Freezes an immutable session snapshot array (`structuredClone` + recursive
 * `Object.freeze`) and serializes a canonical `NIP-RUN` (`kind:3187`) `session_admit` record
 * so background disk updates can never swap code mid-session.
 */
export function admitSessionPlugins(input: {
  readonly sessionId: string
  readonly snapshots: ReadonlyArray<ResolvedPluginSnapshot>
  readonly pubkey?: string | undefined
  readonly prevDigest?: string | null | undefined
  readonly nowSec?: number | undefined
}): AdmittedSessionPin {
  const clonedSnapshots = input.snapshots.map((snap) =>
    deepFreezeValue(validateResolvedPluginSnapshot(structuredClone(snap)))
  )
  const frozenList = Object.freeze(clonedSnapshots)
  const admittedAtSec = Math.max(1, Math.trunc(input.nowSec ?? Math.floor(Date.now() / 1000)))
  const pubkey =
    input.pubkey && isNonZeroLowerHex64(input.pubkey) ? input.pubkey : DEFAULT_DUMMY_PUBKEY

  const admittedPins = frozenList.map((s) => ({
    pluginId: s.pluginId,
    releaseDigest: s.releaseDigest,
    trustTier: s.trustTier
  }))

  const eventId = sha256HexJcs({
    kind: NIP_RUN_JOURNAL_KIND,
    pubkey,
    created_at: admittedAtSec,
    sessionId: input.sessionId,
    prevDigest: input.prevDigest ?? null,
    admittedPlugins: admittedPins
  })

  const nipRunRecord = validateNipRunRecordV1({
    schema: NIP_RUN_V1_SCHEMA,
    kind: NIP_RUN_JOURNAL_KIND,
    recordType: "session_admit",
    eventId,
    pubkey,
    created_at: admittedAtSec,
    sessionId: input.sessionId,
    prevDigest: input.prevDigest ?? null,
    admittedPlugins: admittedPins,
    evalCheck: null
  })

  return Object.freeze({
    sessionId: input.sessionId,
    admittedAtSec,
    snapshots: frozenList,
    nipRunRecord: deepFreezeValue(nipRunRecord),
    nipRunJcs: encodeNipRunRecordV1Jcs(nipRunRecord)
  })
}

// ---------------------------------------------------------------------------
// 2-Way `.git` Worktree Pointer Verification (`CPL-08`, `SPEC.md` §2.2)
// ---------------------------------------------------------------------------

function safeRealpath(targetPath: string): string | undefined {
  try {
    return fs.realpathSync(targetPath)
  } catch {
    return undefined
  }
}

function collectDotGitContainersUpward(
  startDir: string,
  homeDir?: string | undefined
): ReadonlyArray<string> {
  const rawHome = path.resolve(homeDir ?? os.homedir())
  const realHome = safeRealpath(rawHome)
  const found: Array<string> = []
  const seen = new Set<string>()

  const walkChain = (initialDir: string | undefined): void => {
    if (!initialDir) return
    let current = initialDir
    while (true) {
      const parent = path.dirname(current)
      if (parent === current) break
      if (current === rawHome || (realHome !== undefined && current === realHome)) break
      const currentReal = safeRealpath(current)
      if (realHome !== undefined && currentReal === realHome) break

      try {
        fs.lstatSync(path.join(current, ".git"))
        const key = currentReal ?? current
        if (!seen.has(key)) {
          seen.add(key)
          found.push(current)
        }
      } catch {
        // Continue walking upward
      }
      current = parent
    }
  }

  const resolvedLexical = path.resolve(startDir)
  // Walk BOTH lexical ancestors (catching symlinked subdirs inside a forged repo, `C2-03`)
  // AND canonical `realpath` ancestors!
  walkChain(resolvedLexical)
  walkChain(safeRealpath(resolvedLexical))
  return found
}

function parseGitSubmoduleCoreWorktree(rawConfig: string): string | undefined {
  const lines = rawConfig.split(/\r?\n/)
  let inCore = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#") || line.startsWith(";")) continue
    if (line.startsWith("[") && line.endsWith("]")) {
      const section = line.slice(1, -1).trim().toLowerCase()
      inCore = section === "core"
      continue
    }
    if (!inCore) continue
    const eqIdx = line.indexOf("=")
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim().toLowerCase()
    if (key !== "worktree") continue
    let val = line.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1)
    }
    return val.length > 0 ? val : undefined
  }
  return undefined
}

function verifySingleDotGitContainer(repoRoot: string): GitWorktreeIntegrityResult {
  const canonicalRepoRoot = safeRealpath(repoRoot)
  if (!canonicalRepoRoot) {
    return {
      ok: false,
      kind: "forged",
      reason: "repo_root_unresolvable",
      message: `Unable to canonicalize workspace root '${repoRoot}'.`
    }
  }

  const dotGitPath = path.join(canonicalRepoRoot, ".git")
  let dotGitLstat: fs.Stats
  try {
    dotGitLstat = fs.lstatSync(dotGitPath)
  } catch {
    return { ok: true, kind: "no-git" }
  }

  if (dotGitLstat.isSymbolicLink()) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "dot_git_symlink",
      message: `Refused symlinked '.git' entry in '${canonicalRepoRoot}'.`
    }
  }

  if (dotGitLstat.isDirectory()) {
    return {
      ok: true,
      kind: "standard-repo",
      repoRoot: canonicalRepoRoot,
      adminGitDir: dotGitPath,
      commonGitDir: dotGitPath
    }
  }

  if (!dotGitLstat.isFile()) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "dot_git_invalid_type",
      message: `Refused non-regular '.git' entry in '${canonicalRepoRoot}'.`
    }
  }

  if (dotGitLstat.size > 4096) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "dot_git_oversized",
      message: `Refused oversized '.git' pointer file (${dotGitLstat.size} bytes) in '${canonicalRepoRoot}'.`
    }
  }

  let rawPointer: string
  try {
    rawPointer = fs.readFileSync(dotGitPath, "utf8")
  } catch (err) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "dot_git_unreadable",
      message: `Unable to read '.git' pointer in '${canonicalRepoRoot}': ${err instanceof Error ? err.message : String(err)}`
    }
  }

  const match = /^gitdir:\s*([^\r\n]+)\r?\n?$/.exec(rawPointer)
  if (!match?.[1]) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "invalid_gitdir_syntax",
      message: `Invalid '.git' pointer syntax in '${dotGitPath}' (expected 'gitdir: <path>').`
    }
  }

  const adminCandidate = path.resolve(canonicalRepoRoot, match[1].trim())
  let adminLstat: fs.Stats
  try {
    adminLstat = fs.lstatSync(adminCandidate)
  } catch {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "missing_admin_gitdir",
      message: `Worktree gitdir target '${adminCandidate}' does not exist.`
    }
  }
  if (adminLstat.isSymbolicLink() || !adminLstat.isDirectory()) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "admin_gitdir_not_real_directory",
      message: `Refused worktree '${canonicalRepoRoot}': gitdir target '${adminCandidate}' is not a real directory.`
    }
  }

  const canonicalAdminDir = safeRealpath(adminCandidate)
  if (!canonicalAdminDir) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "admin_gitdir_unresolvable",
      message: `Unable to resolve realpath of '${adminCandidate}'.`
    }
  }

  // Case A: Genuine Git Submodule (`<super-gitdir>/modules/<name>`) verified via 2-way `[core] worktree` back-pointer
  const adminSegments = canonicalAdminDir.split(path.sep)
  const modulesIdx = adminSegments.lastIndexOf("modules")
  const parentDir = path.dirname(canonicalAdminDir)
  if (path.basename(parentDir) !== "worktrees" && modulesIdx > 0) {
    const superGitRoot = adminSegments.slice(0, modulesIdx).join(path.sep) || path.sep
    const isUnderDotGit =
      path.basename(superGitRoot) === ".git" || adminSegments.slice(0, modulesIdx).includes(".git")
    const configFile = path.join(canonicalAdminDir, "config")
    const headFile = path.join(canonicalAdminDir, "HEAD")
    let configStat: fs.Stats | undefined
    let headStat: fs.Stats | undefined
    try {
      configStat = fs.lstatSync(configFile)
      headStat = fs.lstatSync(headFile)
    } catch {
      return {
        ok: false,
        kind: "forged",
        repoRoot: canonicalRepoRoot,
        reason: "submodule_missing_config_or_head",
        message: `Git submodule admin dir '${canonicalAdminDir}' is missing regular 'config' or 'HEAD'.`
      }
    }
    if (
      !isUnderDotGit ||
      configStat.isSymbolicLink() ||
      !configStat.isFile() ||
      configStat.size > 65_536 ||
      headStat.isSymbolicLink() ||
      !headStat.isFile()
    ) {
      return {
        ok: false,
        kind: "forged",
        repoRoot: canonicalRepoRoot,
        reason: "forged_submodule_admin_dir",
        message: `Refused forged submodule gitdir '${canonicalAdminDir}'.`
      }
    }
    const rawConfig = fs.readFileSync(configFile, "utf8")
    const coreWorktree = parseGitSubmoduleCoreWorktree(rawConfig)
    if (!coreWorktree) {
      return {
        ok: false,
        kind: "forged",
        repoRoot: canonicalRepoRoot,
        reason: "submodule_missing_core_worktree",
        message: `Submodule '${canonicalAdminDir}/config' is missing '[core] worktree' back-pointer.`
      }
    }
    const resolvedWorktreeReal = safeRealpath(path.resolve(canonicalAdminDir, coreWorktree))
    if (!resolvedWorktreeReal || resolvedWorktreeReal !== canonicalRepoRoot) {
      return {
        ok: false,
        kind: "forged",
        repoRoot: canonicalRepoRoot,
        reason: "submodule_back_pointer_mismatch",
        message: `Submodule '[core] worktree' ('${resolvedWorktreeReal ?? coreWorktree}') disagrees with '${canonicalRepoRoot}'.`
      }
    }
    return {
      ok: true,
      kind: "git-submodule",
      repoRoot: canonicalRepoRoot,
      adminGitDir: canonicalAdminDir,
      commonGitDir: superGitRoot
    }
  }

  // Case B: Linked Git Worktree (`<common>/worktrees/<id>`)
  if (path.basename(parentDir) !== "worktrees") {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "admin_gitdir_outside_worktrees",
      message: `Refused forged worktree gitdir '${canonicalAdminDir}' outside '<common>/worktrees/<id>'.`
    }
  }

  const expectedCommonDir = safeRealpath(path.dirname(parentDir))
  if (!expectedCommonDir) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "commondir_unresolvable",
      message: `Unable to resolve common git directory for '${canonicalAdminDir}'.`
    }
  }

  // Require `commondir` via `lstatSync` (rejecting missing or dangling-symlink `commondir`, `C2-03`)
  const commonDirFile = path.join(canonicalAdminDir, "commondir")
  let commonStat: fs.Stats
  try {
    commonStat = fs.lstatSync(commonDirFile)
  } catch {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "missing_commondir_file",
      message: `Linked worktree '${canonicalAdminDir}' is missing required 'commondir' file.`
    }
  }
  if (commonStat.isSymbolicLink() || !commonStat.isFile() || commonStat.size > 4096) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "forged_commondir_file",
      message: `Refused symlink or non-regular commondir at '${commonDirFile}'.`
    }
  }
  const rawCommon = fs.readFileSync(commonDirFile, "utf8").trim()
  const resolvedCommon = safeRealpath(path.resolve(canonicalAdminDir, rawCommon))
  if (!resolvedCommon || resolvedCommon !== expectedCommonDir) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "commondir_mismatch",
      message: `Worktree commondir '${resolvedCommon ?? rawCommon}' disagrees with '${expectedCommonDir}'.`
    }
  }

  // Common gitdir must either be named `.git` or contain a regular non-symlink `HEAD` file
  let hasValidCommonHead = path.basename(expectedCommonDir) === ".git"
  if (!hasValidCommonHead) {
    try {
      const headStat = fs.lstatSync(path.join(expectedCommonDir, "HEAD"))
      hasValidCommonHead = !headStat.isSymbolicLink() && headStat.isFile()
    } catch {
      hasValidCommonHead = false
    }
  }
  if (!hasValidCommonHead) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "forged_common_gitdir",
      message: `Refused non-git common directory '${expectedCommonDir}' lacking '.git' identity and 'HEAD'.`
    }
  }

  // Verify 2-way back-pointer `<common>/worktrees/<id>/gitdir` -> `<canonicalRepoRoot>/.git`
  const backPointerPath = path.join(canonicalAdminDir, "gitdir")
  let backStat: fs.Stats
  try {
    backStat = fs.lstatSync(backPointerPath)
  } catch {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "missing_back_pointer",
      message: `Worktree admin dir '${canonicalAdminDir}' is missing back-pointer 'gitdir'.`
    }
  }
  if (backStat.isSymbolicLink() || !backStat.isFile()) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "forged_back_pointer_symlink",
      message: `Refused symlinked back-pointer '${backPointerPath}'.`
    }
  }

  const rawBackTarget = fs.readFileSync(backPointerPath, "utf8").trim()
  if (rawBackTarget.length === 0) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "empty_back_pointer",
      message: `Worktree back-pointer '${backPointerPath}' is empty.`
    }
  }

  const resolvedBackFile = path.resolve(canonicalAdminDir, rawBackTarget)
  const resolvedBackParentReal = safeRealpath(path.dirname(resolvedBackFile))
  if (
    path.basename(resolvedBackFile) !== ".git" ||
    !resolvedBackParentReal ||
    resolvedBackParentReal !== canonicalRepoRoot
  ) {
    return {
      ok: false,
      kind: "forged",
      repoRoot: canonicalRepoRoot,
      reason: "back_pointer_mismatch",
      message: `Worktree 2-way '.git' back-pointer '${resolvedBackFile}' disagrees with '${dotGitPath}'.`
    }
  }

  return {
    ok: true,
    kind: "linked-worktree",
    repoRoot: canonicalRepoRoot,
    adminGitDir: canonicalAdminDir,
    commonGitDir: expectedCommonDir
  }
}

/**
 * Verifies bidirectional `.git` pointers across BOTH lexical and canonical `realpath` ancestor
 * chains (`CPL-08`, `C2-03`), supporting standard repos, linked git worktrees, and git submodules.
 */
export function verifyWorkspaceGitPointerIntegrity(
  workspaceDir: string,
  options: { readonly homeDir?: string | undefined } = {}
): GitWorktreeIntegrityResult {
  if (!workspaceDir || workspaceDir.trim().length === 0) {
    return { ok: true, kind: "no-git" }
  }

  const containers = collectDotGitContainersUpward(workspaceDir, options.homeDir)
  if (containers.length === 0) {
    return { ok: true, kind: "no-git" }
  }

  let primaryResult: GitWorktreeIntegrityResult | undefined
  for (const container of containers) {
    const res = verifySingleDotGitContainer(container)
    if (!res.ok) {
      return res
    }
    if (!primaryResult) {
      primaryResult = res
    }
  }

  return primaryResult ?? { ok: true, kind: "no-git" }
}

export function listHostScopedRules(
  ledger: HostTrustLedgerData
): ReadonlyArray<ScopedPluginRuleSet> {
  const out: Array<ScopedPluginRuleSet> = []
  for (const scope of PLUGIN_CONFIG_SCOPES) {
    if (scope === "workspace") continue
    out.push({
      scope,
      enabled: ledger.scopedRules[scope].enabled,
      disabled: ledger.scopedRules[scope].disabled
    })
  }
  return out
}
