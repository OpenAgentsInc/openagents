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
import fs from "node:fs"
import path from "node:path"
import {
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS,
  DESKTOP_PLUGINS_SCHEMA,
  DESKTOP_UI_PLUGIN_SPECS,
  isDesktopUiPluginId
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  loadDayToDayProfileSettings,
  loadPersistedDayToDayState,
  normalizeDayToDayProfileName,
  savePersistedDayToDayState
} from "@openagentsinc/agent/psionic-engine/zeratul/daytodayProfile.ts"
import {
  disableAllPlugins,
  loadHostTrustLedger,
  resetDefaultPluginEnablement,
  resolveTrustLedgerPath,
  setHostPluginEnablement,
  type HostTrustLedgerData
} from "../plugins/trustStore.ts"
import type { EventFeedShape } from "@openagentsinc/agent/server/eventFeed.ts"
import type { QuarantineOptions } from "../plugins/quarantine.ts"

export interface DaemonPluginRouteOptions extends QuarantineOptions {
  readonly eventFeed?: EventFeedShape | undefined
}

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
    let installedDescription = `Installed ${entry.trustTier} plugin (${entry.version}).`
    let installedStartupTokens = 0
    if (typeof entry.blobDir === "string" && entry.blobDir.length > 0) {
      try {
        const rawManifest = fs.readFileSync(
          path.join(entry.blobDir, "openagents-plugin.json"),
          "utf8"
        )
        const parsed = JSON.parse(rawManifest) as {
          description?: unknown
          startupEstimatedTokens?: unknown
        }
        if (typeof parsed.description === "string" && parsed.description.trim().length > 0) {
          installedDescription = parsed.description.trim()
        }
        if (
          typeof parsed.startupEstimatedTokens === "number" &&
          Number.isFinite(parsed.startupEstimatedTokens) &&
          parsed.startupEstimatedTokens >= 0
        ) {
          installedStartupTokens = Math.floor(parsed.startupEstimatedTokens)
        }
      } catch {
        // fallback to ledger summary
      }
    }
    plugins.push({
      pluginId,
      name: pluginId.split("/").pop() ?? pluginId,
      title: pluginId,
      category: "installed",
      description: installedDescription,
      trustTier: entry.trustTier,
      defaultEnabled: false,
      enabled: isEnabledInLedger(pluginId, false, ledger),
      startupEstimatedTokens: installedStartupTokens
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
  options: DaemonPluginRouteOptions = {}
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
      const snap = buildDesktopPluginSnapshot(options)
      options.eventFeed?.publishSync({
        type: "plugins.updated",
        data: { ...snap }
      })
      return jsonResponse(snap)
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : String(err), isDesktopUi: isDesktopUiPluginId(pluginId) },
        400
      )
    }
  }

  if (req.method === "GET" && (p === "/api/plugins/daytoday" || p === "/api/plugins/daytoday/")) {
    const state = loadPersistedDayToDayState(options)
    const snap = buildDesktopPluginSnapshot(options)
    const settings = loadDayToDayProfileSettings(state.profile)
    return jsonResponse({
      enabled: snap.enabledPluginIds.includes("psionic/oa-daytoday-dev"),
      companionsEnabled: {
        issueCloser: snap.enabledPluginIds.includes("psionic/oa-issue-closer"),
        chatForensics: snap.enabledPluginIds.includes("psionic/oa-chat-forensics"),
        fleetOps: snap.enabledPluginIds.includes("psionic/oa-fleet-ops")
      },
      profile: state.profile,
      budgetUsd: state.budgetUsd,
      updatedAtMs: state.updatedAtMs,
      escalateS2Threshold: settings.escalateS2Threshold,
      artifactDigest: settings.artifactDigest ?? null
    })
  }

  if (req.method === "POST" && p === "/api/plugins/daytoday") {
    let body: {
      profile?: unknown
      budgetUsd?: unknown
      enabled?: unknown
      enableCompanions?: unknown
    }
    try {
      body = (await req.json()) as typeof body
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400)
    }
    if (typeof body.enabled === "boolean") {
      setHostPluginEnablement(
        { pluginId: "psionic/oa-daytoday-dev", scope: "user", enabled: body.enabled },
        options
      )
      if (body.enableCompanions === true) {
        for (const compId of [
          "psionic/oa-issue-closer",
          "psionic/oa-chat-forensics",
          "psionic/oa-fleet-ops"
        ]) {
          setHostPluginEnablement({ pluginId: compId, scope: "user", enabled: body.enabled }, options)
        }
      }
    }
    const nextState = savePersistedDayToDayState(
      {
        ...(typeof body.profile === "string"
          ? { profile: normalizeDayToDayProfileName(body.profile) }
          : {}),
        ...(typeof body.budgetUsd === "number" && Number.isFinite(body.budgetUsd) && body.budgetUsd >= 0
          ? { budgetUsd: body.budgetUsd }
          : {})
      },
      options
    )
    const snap = buildDesktopPluginSnapshot(options)
    const settings = loadDayToDayProfileSettings(nextState.profile)
    const payload = {
      enabled: snap.enabledPluginIds.includes("psionic/oa-daytoday-dev"),
      companionsEnabled: {
        issueCloser: snap.enabledPluginIds.includes("psionic/oa-issue-closer"),
        chatForensics: snap.enabledPluginIds.includes("psionic/oa-chat-forensics"),
        fleetOps: snap.enabledPluginIds.includes("psionic/oa-fleet-ops")
      },
      profile: nextState.profile,
      budgetUsd: nextState.budgetUsd,
      updatedAtMs: nextState.updatedAtMs,
      escalateS2Threshold: settings.escalateS2Threshold,
      artifactDigest: settings.artifactDigest ?? null
    }
    options.eventFeed?.publishSync({
      type: "daytoday.updated",
      data: payload
    })
    return jsonResponse({
      ...payload,
      snapshot: snap
    })
  }

  if (req.method === "POST" && p === "/api/plugins/disable-all") {
    disableAllPlugins(options)
    const snap = buildDesktopPluginSnapshot(options)
    options.eventFeed?.publishSync({
      type: "plugins.updated",
      data: { ...snap }
    })
    return jsonResponse(snap)
  }

  if (req.method === "POST" && p === "/api/plugins/reset-defaults") {
    resetDefaultPluginEnablement(options)
    const snap = buildDesktopPluginSnapshot(options)
    options.eventFeed?.publishSync({
      type: "plugins.updated",
      data: { ...snap }
    })
    return jsonResponse(snap)
  }

  return jsonResponse({ error: "Not found" }, 404)
}
