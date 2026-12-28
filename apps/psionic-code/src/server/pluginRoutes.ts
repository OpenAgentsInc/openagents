/**
 * Loopback HTTP routes exposing the canonical `~/.openagents/plugins/trust-ledger.json`
 * Zero-Core plugin registry to `apps/psionic-desktop` (macOS & Linux) and web clients.
 *
 * Routes:
 *   GET  /api/plugins
 *   POST /api/plugins/toggle        { pluginId: string, enabled: boolean }
 *   POST /api/plugins/disable-all
 *   POST /api/plugins/reset-defaults
 */
import {
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS,
  DESKTOP_PLUGINS_SCHEMA,
  DESKTOP_UI_PLUGIN_SPECS,
  isDesktopUiPluginId
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  disableAllPlugins,
  loadHostTrustLedger,
  resetDefaultPluginEnablement,
  resolveTrustLedgerPath,
  setHostPluginEnablement,
  type HostTrustLedgerData
} from "../plugins/trustStore.ts"
import type { QuarantineOptions } from "../plugins/quarantine.ts"

export interface DesktopPluginDescriptor {
  readonly pluginId: string
  readonly name: string
  readonly title: string
  readonly category: "desktop-ui" | "core" | "installed"
  readonly description: string
  readonly trustTier: string
  readonly defaultEnabled: boolean
  readonly enabled: boolean
  readonly startupEstimatedTokens: number
}

export interface DesktopPluginSnapshot {
  readonly schema: typeof DESKTOP_PLUGINS_SCHEMA
  readonly ledgerPath: string
  readonly bareModelMode: boolean
  readonly enabledPluginIds: ReadonlyArray<string>
  readonly plugins: ReadonlyArray<DesktopPluginDescriptor>
}

function isEnabledInLedger(
  pluginId: string,
  defaultEnabled: boolean,
  ledger: HostTrustLedgerData
): boolean {
  const scopes = [ledger.scopedRules.admin, ledger.scopedRules.profile, ledger.scopedRules.user]
  for (const s of scopes) {
    if (s.disabled.includes(pluginId)) return false
    if (s.enabled.includes(pluginId)) return true
  }
  if (ledger.disableAllDefaults === true) return false
  return defaultEnabled
}

function formatCoreTitle(name: string): string {
  const stripped = name.replace(/^(core-|oa-|desktop-)/, "")
  return stripped
    .split("-")
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : ""))
    .join(" ")
}

export function buildDesktopPluginSnapshot(
  options: QuarantineOptions = {}
): DesktopPluginSnapshot {
  const ledgerPath = resolveTrustLedgerPath(options)
  const ledger = loadHostTrustLedger(options)
  const plugins: Array<DesktopPluginDescriptor> = []
  const seen = new Set<string>()

  for (const uiSpec of DESKTOP_UI_PLUGIN_SPECS) {
    seen.add(uiSpec.pluginId)
    plugins.push({
      pluginId: uiSpec.pluginId,
      name: uiSpec.name,
      title: uiSpec.title,
      category: "desktop-ui",
      description: uiSpec.description,
      trustTier: "first-party-effect",
      defaultEnabled: uiSpec.defaultEnabled,
      enabled: isEnabledInLedger(uiSpec.pluginId, uiSpec.defaultEnabled, ledger),
      startupEstimatedTokens: uiSpec.startupEstimatedTokens
    })
  }

  for (const coreSpec of BUNDLED_CORE_PLUGIN_MANIFEST_SPECS) {
    if (seen.has(coreSpec.pluginId)) continue
    seen.add(coreSpec.pluginId)
    plugins.push({
      pluginId: coreSpec.pluginId,
      name: coreSpec.name,
      title: formatCoreTitle(coreSpec.name),
      category: "core",
      description: coreSpec.description,
      trustTier: "first-party-effect",
      defaultEnabled: coreSpec.defaultEnabled,
      enabled: isEnabledInLedger(coreSpec.pluginId, coreSpec.defaultEnabled, ledger),
      startupEstimatedTokens: coreSpec.startupEstimatedTokens
    })
  }

  for (const [pluginId, entry] of Object.entries(ledger.installed)) {
    if (seen.has(pluginId) || entry.revoked === true) continue
    seen.add(pluginId)
    plugins.push({
      pluginId,
      name: pluginId.split("/").pop() ?? pluginId,
      title: pluginId,
      category: "installed",
      description: `Installed ${entry.trustTier} plugin (${entry.version}).`,
      trustTier: entry.trustTier,
      defaultEnabled: false,
      enabled: isEnabledInLedger(pluginId, false, ledger),
      startupEstimatedTokens: 0
    })
  }

  const enabledPluginIds = plugins.filter((p) => p.enabled).map((p) => p.pluginId)
  return {
    schema: DESKTOP_PLUGINS_SCHEMA,
    ledgerPath,
    bareModelMode: enabledPluginIds.length === 0,
    enabledPluginIds,
    plugins
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  })
}

export async function handleDaemonPluginRequest(
  req: Request,
  options: QuarantineOptions = {}
): Promise<Response | null> {
  const url = new URL(req.url)
  const p = url.pathname
  if (!p.startsWith("/api/plugins")) return null

  if (req.method === "GET" && (p === "/api/plugins" || p === "/api/plugins/")) {
    return jsonResponse(buildDesktopPluginSnapshot(options))
  }

  if (req.method === "POST" && p === "/api/plugins/toggle") {
    let pluginId = ""
    let enabled = false
    try {
      const body = (await req.json()) as { pluginId?: unknown; enabled?: unknown }
      if (typeof body.pluginId === "string") pluginId = body.pluginId.trim().toLowerCase()
      if (typeof body.enabled === "boolean") enabled = body.enabled
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400)
    }
    if (!pluginId) {
      return jsonResponse({ error: "Missing pluginId" }, 400)
    }
    try {
      setHostPluginEnablement({ pluginId, scope: "user", enabled }, options)
      // Keep psionic/oa-containers in lockstep when toggling psionic/oa-tbench if installed
      if (pluginId === "psionic/oa-tbench") {
        const cur = loadHostTrustLedger(options)
        if (cur.installed["psionic/oa-containers"] || !enabled) {
          try {
            setHostPluginEnablement(
              { pluginId: "psionic/oa-containers", scope: "user", enabled },
              options
            )
          } catch {
            // ignore if oa-containers is not installed
          }
        }
      }
      return jsonResponse(buildDesktopPluginSnapshot(options))
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : String(err), isDesktopUi: isDesktopUiPluginId(pluginId) },
        400
      )
    }
  }

  if (req.method === "POST" && p === "/api/plugins/disable-all") {
    disableAllPlugins(options)
    return jsonResponse(buildDesktopPluginSnapshot(options))
  }

  if (req.method === "POST" && p === "/api/plugins/reset-defaults") {
    resetDefaultPluginEnablement(options)
    return jsonResponse(buildDesktopPluginSnapshot(options))
  }

  return jsonResponse({ error: "Not found" }, 404)
}
