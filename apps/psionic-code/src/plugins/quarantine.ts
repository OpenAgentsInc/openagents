/**
 * Stage 1 (`PLG-01`, `#14928`) — Content-Hash `.psionic-pending-hook-trust-<sha256>` Quarantine.
 *
 * Enforces the `codex` + `muse-code` content-addressed upgrade quarantine invariant (`SPEC.md` §2.2):
 * - Any newly installed or byte-changed executable hook, `stdio` MCP server, CLI shim, or Tier-2 mod
 *   writes `.psionic-pending-hook-trust-<sha256>` in the host quarantine directory and sets
 *   `quarantineState.status = "quarantined"`.
 * - Tier-0 data capabilities (`SKILL.md`, Markdown commands, stripped subagent profiles) remain
 *   usable while quarantined executable capabilities stay completely inert until explicit user
 *   approval via `psi plugin approve <pluginId>:<kind>:<capabilityId>` bound to exact `<sha256>`.
 * - Mutating even 1 byte of an approved capability changes its `<sha256>`, invalidates the prior
 *   approval, writes a fresh `.psionic-pending-hook-trust-<newSha256>` marker, and re-quarantines
 *   immediately.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Schema from "effect/Schema"
import {
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  QUARANTINE_KINDS,
  buildQuarantineCapabilityKey,
  buildQuarantineMarkerFile,
  isNonZeroLowerHex64,
  isValidPluginId,
  normalizePluginCapabilities,
  type PluginCapabilitiesSpec,
  type QuarantineItem,
  type QuarantineKind,
  type ResolvedPluginSnapshot
} from "./manifest.ts"

export class PluginQuarantineError extends Schema.TaggedError<PluginQuarantineError>()(
  "PluginQuarantineError",
  {
    reason: Schema.String,
    capabilityKey: Schema.optionalKey(Schema.String),
    pluginId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface QuarantineApprovalEntry {
  readonly capabilityKey: string
  readonly pluginId: string
  readonly kind: QuarantineKind
  readonly capabilityId: string
  readonly sha256: string
  readonly approvedAtMs: number
}

export interface ParsedCapabilityApprovalKey {
  readonly capabilityKey: string
  readonly pluginId: string
  readonly kind: QuarantineKind
  readonly capabilityId: string
}

export interface QuarantineOptions {
  readonly pluginsRootDir?: string | undefined
  readonly homeDir?: string | undefined
}

const VALID_KINDS_SET = new Set<string>(QUARANTINE_KINDS)

export function resolvePluginsRootDir(options: QuarantineOptions = {}): string {
  if (options.pluginsRootDir && options.pluginsRootDir.trim().length > 0) {
    return path.resolve(options.pluginsRootDir)
  }
  if (options.homeDir && options.homeDir.trim().length > 0) {
    return path.join(path.resolve(options.homeDir), ".openagents", "plugins")
  }
  const currentHome = os.homedir()
  const testIsolatedRoot = process.env["PSIONIC_DEFAULT_PLUGINS_ROOT_DIR"]?.trim()
  const realUserHome = process.env["PSIONIC_REAL_USER_HOME"]?.trim()
  if (testIsolatedRoot && (!realUserHome || path.resolve(currentHome) === path.resolve(realUserHome))) {
    return path.resolve(testIsolatedRoot)
  }
  return path.join(path.resolve(currentHome), ".openagents", "plugins")
}

export function resolvePluginQuarantineDir(
  pluginId: string,
  options: QuarantineOptions = {}
): string {
  if (!isValidPluginId(pluginId)) {
    throw new PluginQuarantineError({
      reason: "invalid_plugin_id",
      pluginId,
      message: `Invalid pluginId '${pluginId}' (expected <namespace>/<name>).`
    })
  }
  const safeSubdir = pluginId.replace("/", "__")
  return path.join(resolvePluginsRootDir(options), "quarantine", safeSubdir)
}

/**
 * Parses `<pluginId>:<kind>:<capabilityId>` (`muse-code` approval target syntax).
 */
export function parseCapabilityApprovalKey(rawKey: string): ParsedCapabilityApprovalKey {
  const trimmed = rawKey.trim()
  const parts = trimmed.split(":")
  if (parts.length !== 3) {
    throw new PluginQuarantineError({
      reason: "invalid_capability_key_format",
      capabilityKey: rawKey,
      message: `Expected '<namespace>/<name>:<kind>:<capabilityId>', got '${rawKey}'.`
    })
  }
  const [pluginId, rawKind, capabilityId] = parts as [string, string, string]
  if (!isValidPluginId(pluginId)) {
    throw new PluginQuarantineError({
      reason: "invalid_plugin_id",
      capabilityKey: rawKey,
      pluginId,
      message: `Invalid pluginId '${pluginId}' in capability key '${rawKey}'.`
    })
  }
  if (!VALID_KINDS_SET.has(rawKind)) {
    throw new PluginQuarantineError({
      reason: "invalid_quarantine_kind",
      capabilityKey: rawKey,
      pluginId,
      message: `Invalid capability kind '${rawKind}' (expected one of: ${QUARANTINE_KINDS.join(", ")}).`
    })
  }
  const kind = rawKind as QuarantineKind
  const canonicalKey = buildQuarantineCapabilityKey(pluginId, kind, capabilityId)
  return {
    capabilityKey: canonicalKey,
    pluginId,
    kind,
    capabilityId
  }
}

export interface QuarantineCandidateDescriptor {
  readonly kind: QuarantineKind
  readonly id: string
  readonly sha256: string
  readonly reason: string
}

/**
 * Extracts all executable/brokered capabilities from a manifest's `capabilities` map that
 * require explicit content-hash trust approval (`hooks`, `stdio` `mcpServers`, `cliShims`, `mods`).
 */
export function collectQuarantinableCapabilities(
  capabilities: Partial<PluginCapabilitiesSpec> | undefined
): ReadonlyArray<QuarantineCandidateDescriptor> {
  const normalized = normalizePluginCapabilities(capabilities)
  const items: Array<QuarantineCandidateDescriptor> = []

  for (const hook of normalized.hooks) {
    items.push({
      kind: "hook",
      id: hook.id,
      sha256: hook.sha256,
      reason: `Executable hook '${hook.id}' (${hook.event}) requires content-hash approval.`
    })
  }
  for (const mcp of normalized.mcpServers) {
    if (mcp.transport === "stdio") {
      items.push({
        kind: "mcp",
        id: mcp.id,
        sha256: mcp.sha256,
        reason: `Subprocess stdio MCP server '${mcp.id}' requires content-hash approval.`
      })
    }
  }
  for (const shim of normalized.cliShims) {
    items.push({
      kind: "cli-shim",
      id: shim.id,
      sha256: shim.sha256,
      reason: `CLI shim '${shim.id}' (${shim.binaryName}) requires content-hash approval.`
    })
  }
  for (const mod of normalized.mods) {
    items.push({
      kind: "mod",
      id: mod.id,
      sha256: mod.sha256,
      reason: `Sandboxed mod '${mod.id}' (${mod.entry}) requires content-hash approval.`
    })
  }

  return items
}

function syncQuarantineMarkerFilesOnDisk(
  pluginId: string,
  unapprovedItems: ReadonlyArray<QuarantineItem>,
  options: QuarantineOptions
): void {
  const dir = resolvePluginQuarantineDir(pluginId, options)
  const desiredMarkers = new Set(unapprovedItems.map((item) => item.markerFile))

  if (desiredMarkers.size === 0) {
    if (!fs.existsSync(dir)) return
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (entry.startsWith(PSIONIC_PENDING_HOOK_TRUST_PREFIX)) {
          fs.rmSync(path.join(dir, entry), { force: true })
        }
      }
    } catch {
      // Directory removed concurrently
    }
    return
  }

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

  // Remove stale markers from superseded digests
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith(PSIONIC_PENDING_HOOK_TRUST_PREFIX) && !desiredMarkers.has(entry)) {
        fs.rmSync(path.join(dir, entry), { force: true })
      }
    }
  } catch {
    // Ignore read race
  }

  // Write `.psionic-pending-hook-trust-<sha256>` marker files for every unapproved capability
  for (const item of unapprovedItems) {
    const markerPath = path.join(dir, item.markerFile)
    const payload = JSON.stringify(
      {
        formatVersion: 1,
        pluginId,
        capabilityKey: item.capabilityKey,
        kind: item.kind,
        sha256: item.sha256,
        reason: item.reason
      },
      null,
      2
    )
    const tmpPath = `${markerPath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, `${payload}\n`, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmpPath, markerPath)
  }
}

export interface EvaluatePluginQuarantineInput extends QuarantineOptions {
  readonly pluginId: string
  readonly capabilities: Partial<PluginCapabilitiesSpec> | undefined
  /** Map or list of host-stored capability approvals bound to exact `(capabilityKey, sha256)`. */
  readonly approvals?: ReadonlyArray<QuarantineApprovalEntry> | undefined
  /** Whether the plugin release has been revoked (e.g. `NIP-EXT` `kind:3185` or tamper fault). */
  readonly revoked?: boolean | undefined
  readonly revocationReason?: string | undefined
  /** Persist `.psionic-pending-hook-trust-<sha256>` marker files on disk (default `true`). */
  readonly writeMarkers?: boolean | undefined
}

export interface EvaluatedPluginQuarantine {
  readonly quarantineState: ResolvedPluginSnapshot["quarantineState"]
  readonly approvedKeys: ReadonlySet<string>
  readonly quarantinedKeys: ReadonlySet<string>
}

/**
 * Evaluates all executable capabilities of `pluginId` against host-stored digest-bound approvals
 * and synchronizes `.psionic-pending-hook-trust-<sha256>` markers on disk.
 */
export function evaluatePluginQuarantine(
  input: EvaluatePluginQuarantineInput
): EvaluatedPluginQuarantine {
  const approvalByKey = new Map<string, QuarantineApprovalEntry>()
  for (const entry of input.approvals ?? []) {
    if (entry.pluginId === input.pluginId && isNonZeroLowerHex64(entry.sha256)) {
      approvalByKey.set(entry.capabilityKey, entry)
    }
  }

  const candidates = collectQuarantinableCapabilities(input.capabilities)
  const pendingItems: Array<QuarantineItem> = []
  const approvedKeys = new Set<string>()
  const quarantinedKeys = new Set<string>()

  for (const cand of candidates) {
    const capabilityKey = buildQuarantineCapabilityKey(input.pluginId, cand.kind, cand.id)
    const markerFile = buildQuarantineMarkerFile(cand.sha256)
    const existingApproval = approvalByKey.get(capabilityKey)

    if (!input.revoked && existingApproval && existingApproval.sha256 === cand.sha256) {
      approvedKeys.add(capabilityKey)
    } else {
      const digestChanged =
        existingApproval !== undefined && existingApproval.sha256 !== cand.sha256
      const reason = input.revoked
        ? input.revocationReason ?? `Plugin '${input.pluginId}' is revoked.`
        : digestChanged
          ? `Content digest changed (${existingApproval.sha256.slice(0, 12)} -> ${cand.sha256.slice(0, 12)}); re-approval required.`
          : cand.reason
      quarantinedKeys.add(capabilityKey)
      pendingItems.push({
        capabilityKey,
        kind: cand.kind,
        sha256: cand.sha256,
        markerFile,
        reason,
        approvedAtMs: null
      })
    }
  }

  if (input.writeMarkers !== false) {
    syncQuarantineMarkerFilesOnDisk(input.pluginId, pendingItems, input)
  }

  const status: ResolvedPluginSnapshot["quarantineState"]["status"] = input.revoked
    ? "revoked"
    : pendingItems.length > 0
      ? "quarantined"
      : "clean"

  return {
    quarantineState: {
      status,
      pendingItems
    },
    approvedKeys,
    quarantinedKeys
  }
}

export function listPendingQuarantineMarkerFiles(
  pluginId: string,
  options: QuarantineOptions = {}
): ReadonlyArray<string> {
  const dir = resolvePluginQuarantineDir(pluginId, options)
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(PSIONIC_PENDING_HOOK_TRUST_PREFIX))
      .sort()
  } catch {
    return []
  }
}

export function isCapabilityQuarantined(
  snapshot: ResolvedPluginSnapshot,
  kind: QuarantineKind,
  capabilityId: string
): boolean {
  if (snapshot.quarantineState.status === "revoked") return true
  const key = buildQuarantineCapabilityKey(snapshot.pluginId, kind, capabilityId)
  return snapshot.quarantineState.pendingItems.some(
    (item) => item.capabilityKey === key && item.approvedAtMs === null
  )
}

/**
 * Returns a filtered `PluginCapabilitiesSpec` retaining ALL Tier-0 data capabilities (`skills`,
 * `commands`, `agents`, `evalSuites`) and non-stdio `http` MCP / `uiApps`, while stripping
 * every unapproved quarantined `hook`, `stdio` `mcpServer`, `cliShim`, or `mod` (and stripping
 * ALL executable capabilities if `status === "revoked"`).
 *
 * Consumed by Stage 2 (`HookOnlyCopies`, `McpManager`) and Stage 3 (`modWorker`).
 */
export function filterExecutableCapabilitiesByQuarantine(
  snapshot: ResolvedPluginSnapshot
): PluginCapabilitiesSpec {
  if (snapshot.quarantineState.status === "revoked") {
    return {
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
  }

  const blocked = new Set(
    snapshot.quarantineState.pendingItems
      .filter((item) => item.approvedAtMs === null)
      .map((item) => item.capabilityKey)
  )

  return {
    skills: snapshot.capabilities.skills,
    commands: snapshot.capabilities.commands,
    agents: snapshot.capabilities.agents,
    evalSuites: snapshot.capabilities.evalSuites,
    ...(snapshot.capabilities.agentProfile !== undefined
      ? { agentProfile: snapshot.capabilities.agentProfile }
      : {}),
    uiApps: snapshot.capabilities.uiApps,
    lspServers: snapshot.capabilities.lspServers,
    hooks: snapshot.capabilities.hooks.filter(
      (h) => !blocked.has(buildQuarantineCapabilityKey(snapshot.pluginId, "hook", h.id))
    ),
    mcpServers: snapshot.capabilities.mcpServers.filter((m) =>
      m.transport === "stdio"
        ? !blocked.has(buildQuarantineCapabilityKey(snapshot.pluginId, "mcp", m.id))
        : true
    ),
    cliShims: snapshot.capabilities.cliShims.filter(
      (s) => !blocked.has(buildQuarantineCapabilityKey(snapshot.pluginId, "cli-shim", s.id))
    ),
    mods: snapshot.capabilities.mods.filter(
      (m) => !blocked.has(buildQuarantineCapabilityKey(snapshot.pluginId, "mod", m.id))
    )
  }
}
