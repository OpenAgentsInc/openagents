/**
 * Admitted v2 plugin `.mcp.json` / `mcp.json` loader for `McpManager`.
 *
 * Bridges admitted `ReconciledPluginEntry` blobs (from `reconcilePlugins`) into
 * `PluginMcpServerRegistration[]` so approved plugin MCP servers connect automatically
 * in Psionic Code sessions while unapproved `stdio` servers remain quarantined until
 * explicitly approved via `psi plugin approve <pluginId>:mcp:<id>`.
 *
 * Strictly `local-psionic` pure: zero cloud URLs, zero forbidden brand strings.
 */
import fs from "node:fs"
import path from "node:path"
import {
  parseJsoncText,
  type DiscoveredLocalMcpServer,
  type DiscoveredMcpVariable
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import { normalizeServerKey } from "../mcp/clientHelpers.ts"
import type { PluginMcpServerRegistration } from "../mcp/client.ts"
import { normalizePluginCapabilities } from "./manifest.ts"
import {
  isCapabilityQuarantined,
  listPendingQuarantineMarkerFiles,
  type QuarantineOptions
} from "./quarantine.ts"
import type { ReconciledPluginEntry } from "./reconciler.ts"

const PLUGIN_MCP_FILENAMES = [".mcp.json", "mcp.json"] as const

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function expandPluginRoot(raw: string, pluginRoot: string): string {
  return raw
    .replaceAll("${PLUGIN_ROOT}", pluginRoot)
    .replaceAll("${OPENAGENTS_PLUGIN_ROOT}", pluginRoot)
}

function resolveConfinedPluginFile(blobDir: string, relPath: string): string | undefined {
  const candidate = path.resolve(blobDir, relPath)
  const rootPrefix = blobDir.endsWith(path.sep) ? blobDir : `${blobDir}${path.sep}`
  if (!candidate.startsWith(rootPrefix) || !fs.existsSync(candidate)) return undefined
  try {
    const realRoot = fs.realpathSync(blobDir)
    const realFile = fs.realpathSync(candidate)
    const realPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`
    if (!realFile.startsWith(realPrefix)) return undefined
    if (!fs.statSync(realFile).isFile()) return undefined
    return realFile
  } catch {
    return undefined
  }
}

function parseVariableMap(
  raw: unknown,
  pluginRoot: string,
  sensitiveDefault: boolean
): ReadonlyArray<DiscoveredMcpVariable> | undefined {
  if (!isPlainRecord(raw)) return undefined
  const vars: Array<DiscoveredMcpVariable> = []
  for (const [name, val] of Object.entries(raw)) {
    if (typeof val !== "string") continue
    vars.push({
      name,
      value: expandPluginRoot(val, pluginRoot),
      sensitive: sensitiveDefault
    })
  }
  return vars.length > 0 ? vars : undefined
}

function parsePluginMcpConfigFile(
  filePath: string
): ReadonlyMap<string, Record<string, unknown>> {
  const byKey = new Map<string, Record<string, unknown>>()
  let parsed: unknown
  try {
    parsed = parseJsoncText(fs.readFileSync(filePath, "utf8"))
  } catch {
    return byKey
  }
  if (!isPlainRecord(parsed)) return byKey
  const serverMap = isPlainRecord(parsed["mcpServers"])
    ? parsed["mcpServers"]
    : isPlainRecord(parsed["mcp"])
      ? parsed["mcp"]
      : parsed
  for (const [rawName, rawSpec] of Object.entries(serverMap)) {
    if (!isPlainRecord(rawSpec)) continue
    byKey.set(normalizeServerKey(rawName), rawSpec)
  }
  return byKey
}

/**
 * Extracts `PluginMcpServerRegistration` descriptors from admitted plugin blobs.
 * Only servers explicitly declared in the plugin's validated v2 `capabilities.mcpServers`
 * are returned; undeclared entries in `.mcp.json` are ignored.
 */
export function extractPluginMcpRegistrations(
  entries: ReadonlyArray<ReconciledPluginEntry>
): ReadonlyArray<PluginMcpServerRegistration> {
  const registrations: Array<PluginMcpServerRegistration> = []
  const seenServerKeys = new Set<string>()

  for (const entry of entries) {
    if (!entry.blobDir || !entry.installed || !entry.enabled || !entry.integrityOk) continue
    const snapshot = entry.snapshot
    const caps = normalizePluginCapabilities(snapshot.capabilities)
    if (caps.mcpServers.length === 0) continue

    let resolvedMcpFile: string | undefined
    let parsedServers = new Map<string, Record<string, unknown>>()
    for (const relName of PLUGIN_MCP_FILENAMES) {
      const confined = resolveConfinedPluginFile(entry.blobDir, relName)
      if (!confined) continue
      resolvedMcpFile = confined
      parsedServers = new Map(parsePluginMcpConfigFile(confined))
      if (parsedServers.size > 0) break
    }
    if (!resolvedMcpFile || parsedServers.size === 0) continue

    const realPluginRoot = fs.realpathSync(entry.blobDir)
    for (const slot of caps.mcpServers) {
      const serverKey = normalizeServerKey(slot.id)
      if (seenServerKeys.has(serverKey)) continue
      const rawSpec = parsedServers.get(serverKey)
      if (!rawSpec) continue

      const rawCommand = rawSpec["command"]
      const rawArgs = rawSpec["args"]
      const rawUrl = typeof rawSpec["url"] === "string" ? expandPluginRoot(rawSpec["url"].trim(), realPluginRoot) : undefined
      const disabled = rawSpec["disabled"] === true
      const envVars = parseVariableMap(rawSpec["env"], realPluginRoot, false)
      const headerVars = parseVariableMap(rawSpec["headers"], realPluginRoot, true)

      let command: string | undefined
      let args: Array<string> | undefined
      if (typeof rawCommand === "string" && rawCommand.trim().length > 0) {
        command = expandPluginRoot(rawCommand.trim(), realPluginRoot)
        if (Array.isArray(rawArgs)) {
          args = rawArgs
            .filter((item): item is string => typeof item === "string")
            .map((item) => expandPluginRoot(item, realPluginRoot))
        }
      } else if (Array.isArray(rawCommand) && rawCommand.length > 0 && typeof rawCommand[0] === "string") {
        command = expandPluginRoot(rawCommand[0].trim(), realPluginRoot)
        args = rawCommand
          .slice(1)
          .filter((item): item is string => typeof item === "string")
          .map((item) => expandPluginRoot(item, realPluginRoot))
      }

      const effectiveTransport: "stdio" | "http" =
        command !== undefined ? "stdio" : slot.transport
      if (effectiveTransport === "stdio" && !command) continue
      if (effectiveTransport === "http" && !rawUrl) continue

      const spec: DiscoveredLocalMcpServer = {
        key: serverKey,
        name: slot.id,
        transport: effectiveTransport,
        ...(effectiveTransport === "stdio" && command ? { command } : {}),
        ...(effectiveTransport === "stdio" && args && args.length > 0 ? { args } : {}),
        ...(envVars ? { env: envVars } : {}),
        ...(effectiveTransport === "http" && rawUrl ? { url: rawUrl } : {}),
        ...(headerVars ? { headers: headerVars } : {}),
        valuesToEnter: [],
        dropped: [],
        disabled,
        sources: [
          {
            agent: "workspace",
            filePath: resolvedMcpFile,
            displayPath: `plugin:${snapshot.pluginId}`,
            disabled
          }
        ]
      }

      seenServerKeys.add(serverKey)
      registrations.push({
        pluginId: snapshot.pluginId,
        capabilityId: slot.id,
        snapshot,
        ...(entry.grant ? { grant: entry.grant } : {}),
        spec
      })
    }
  }

  return registrations
}

/**
 * Returns names of admitted plugin MCP servers that are currently eligible to auto-connect
 * (not disabled, not revoked, and not awaiting `psi plugin approve` quarantine approval).
 */
export function listAutoConnectablePluginMcpServerNames(
  entries: ReadonlyArray<ReconciledPluginEntry>,
  quarantineOptions?: QuarantineOptions
): ReadonlyArray<string> {
  const regs = extractPluginMcpRegistrations(entries)
  const names: Array<string> = []
  for (const reg of regs) {
    if (reg.spec.disabled) continue
    const snap = reg.snapshot
    if (!snap || snap.quarantineState.status === "revoked") continue
    if (reg.spec.transport === "stdio") {
      if (isCapabilityQuarantined(snap, "mcp", reg.capabilityId)) continue
      const pendingMarkers = listPendingQuarantineMarkerFiles(
        reg.pluginId,
        quarantineOptions
      )
      const slot = snap.capabilities.mcpServers.find((m) => m.id === reg.capabilityId)
      if (slot && pendingMarkers.some((m) => m.endsWith(slot.sha256))) continue
    }
    names.push(reg.spec.name)
  }
  return names
}
