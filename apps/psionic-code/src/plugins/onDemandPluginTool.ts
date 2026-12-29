/**
 * On-Demand Self-Service Plugin Management Tool (`manage_plugins`).
 *
 * Strictly gated by user prompt intent (`shouldExposeOnDemandPluginTool`):
 * - In normal conversation (including Bare Mode), `manage_plugins` is NEVER exposed on the wire.
 * - Only when the user asks about plugins, bare mode, or enabling/disabling tools/capabilities
 *   is `manage_plugins` discovered and exposed for that turn — even when 0 plugins are currently enabled.
 * - Mutates the canonical `~/.openagents/plugins/trust-ledger.json` via `trustStore.ts`, triggers
 *   immediate session plugin reload, and notifies daemon SSE listeners (`plugins.updated`) so
 *   connected Desktop UIs update live.
 */
import * as Effect from "effect/Effect"
import {
  buildDesktopPluginSnapshot,
  type DesktopPluginSnapshot
} from "../server/pluginRoutes.ts"
import {
  disableAllPlugins,
  resetDefaultPluginEnablement,
  setHostPluginEnablement
} from "./trustStore.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "../tools/workspaceTools.ts"

export const ON_DEMAND_PLUGIN_TOOL_NAME = "manage_plugins" as const

const PLUGIN_WORD_RE = /\bplugins?\b/i
const BARE_MODE_RE = /\bbare(?:\s+model)?\s+mode\b|\b(?:exit|leave|turn\s+off|disable)\s+bare\b/i
const ENABLE_TOOLS_INTENT_RE =
  /\b(?:enable|activate|add|turn\s+on|unlock|restore|reset|disable|turn\s+off)\s+(?:your\s+|all\s+|my\s+|default\s+|the\s+)?(?:tools?|capabilities|extensions?)\b/i

/**
 * Pure intent gate: returns `true` ONLY when the user's message asks about plugins,
 * bare mode, or enabling/disabling the agent's own tools/capabilities/extensions.
 *
 * Must return `false` for ordinary conversation and normal coding requests so
 * `manage_plugins` is never leaked into the tool surface unprompted.
 */
export function shouldExposeOnDemandPluginTool(userPrompt: string): boolean {
  const trimmed = userPrompt.trim()
  if (trimmed.length === 0) return false
  if (PLUGIN_WORD_RE.test(trimmed)) return true
  if (BARE_MODE_RE.test(trimmed)) return true
  if (ENABLE_TOOLS_INTENT_RE.test(trimmed)) return true
  return false
}

const NATURAL_PLUGIN_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  filesystem: ["psionic/core-filesystem"],
  fs: ["psionic/core-filesystem"],
  file: ["psionic/core-filesystem"],
  files: ["psionic/core-filesystem"],
  editor: ["psionic/core-filesystem"],
  read: ["psionic/core-filesystem"],
  write: ["psionic/core-filesystem"],
  edit: ["psionic/core-filesystem"],
  shell: ["psionic/core-shell"],
  bash: ["psionic/core-shell"],
  terminal: ["psionic/core-shell"],
  exec: ["psionic/core-shell"],
  command: ["psionic/core-shell"],
  commands: ["psionic/core-session-commands"],
  search: ["psionic/core-search"],
  grep: ["psionic/core-search"],
  glob: ["psionic/core-search"],
  lsp: ["psionic/core-lsp"],
  subagent: ["psionic/core-subagents"],
  subagents: ["psionic/core-subagents"],
  agent: ["psionic/core-subagents"],
  agents: ["psionic/core-subagents"],
  web: ["psionic/core-web"],
  fetch: ["psionic/core-web"],
  browser: ["psionic/core-web"],
  skill: ["psionic/core-skills"],
  skills: ["psionic/core-skills"],
  mcp: ["psionic/core-mcp"],
  persona: ["psionic/core-persona"],
  environment: ["psionic/core-environment"],
  env: ["psionic/core-environment"],
  hooks: ["psionic/core-hooks-rules"],
  rules: ["psionic/core-hooks-rules"],
  tasks: ["psionic/core-tasks-workflows"],
  workflows: ["psionic/core-tasks-workflows"],
  memory: ["psionic/core-memory"],
  voice: ["psionic/oa-voice"],
  fenix: ["psionic/oa-fenix-sandbox"],
  sandbox: ["psionic/oa-fenix-sandbox"],
  tbench: ["psionic/oa-tbench"],
  "terminal-bench": ["psionic/oa-tbench"],
  daytoday: ["psionic/oa-daytoday-dev"],
  "day-to-day": ["psionic/oa-daytoday-dev"],
  "file-tree": ["psionic/desktop-files"],
  diff: ["psionic/desktop-files"],
  split: ["psionic/desktop-split"],
  triage: ["psionic/desktop-triage"]
}

export interface ResolvedPluginQueryResult {
  readonly resolvedIds: ReadonlyArray<string>
  readonly unresolved: ReadonlyArray<string>
  readonly requestedAllDefaults: boolean
}

export function resolvePluginIdsFromQueries(
  rawQueries: ReadonlyArray<string>,
  snapshot: DesktopPluginSnapshot
): ResolvedPluginQueryResult {
  const byId = new Map<string, string>()
  const byShortName = new Map<string, string>()
  const byTitle = new Map<string, string>()

  for (const p of snapshot.plugins) {
    const idLower = p.pluginId.toLowerCase()
    byId.set(idLower, p.pluginId)
    byShortName.set(p.name.toLowerCase(), p.pluginId)
    const stripped = p.name.toLowerCase().replace(/^(?:core-|oa-|desktop-)/, "")
    if (stripped.length > 0 && !byShortName.has(stripped)) {
      byShortName.set(stripped, p.pluginId)
    }
    byTitle.set(p.title.toLowerCase(), p.pluginId)
  }

  const resolvedSet = new Set<string>()
  const unresolved: Array<string> = []
  let requestedAllDefaults = false

  for (const rawEntry of rawQueries) {
    const parts = rawEntry
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    for (const part of parts) {
      const cleaned = part.replace(/^[\s"'`:/@#]+|[\s"'`:/@#]+$/g, "")
      if (cleaned.length === 0) continue
      const lower = cleaned.toLowerCase()
      const slashNormalized = lower.replace(/:/g, "/")
      if (lower === "all" || lower === "defaults" || lower === "default") {
        requestedAllDefaults = true
        continue
      }
      const exactId = byId.get(lower) ?? byId.get(slashNormalized)
      if (exactId) {
        resolvedSet.add(exactId)
        continue
      }
      const tailName = slashNormalized.includes("/")
        ? (slashNormalized.split("/").pop() ?? slashNormalized)
        : slashNormalized
      const aliasTargets = NATURAL_PLUGIN_ALIASES[lower] ?? NATURAL_PLUGIN_ALIASES[tailName]
      if (aliasTargets && aliasTargets.length > 0) {
        let matchedAny = false
        for (const target of aliasTargets) {
          const found = byId.get(target.toLowerCase())
          if (found) {
            resolvedSet.add(found)
            matchedAny = true
          }
        }
        if (matchedAny) continue
      }
      const shortMatch =
        byShortName.get(lower) ??
        byShortName.get(tailName) ??
        byTitle.get(lower)
      if (shortMatch) {
        resolvedSet.add(shortMatch)
        continue
      }
      // Substring fallback on pluginId/name/title (only when unique or small unambiguous match)
      const normalized = tailName.replace(/[\s_]+/g, "-")
      const partialMatches = snapshot.plugins.filter(
        (p) =>
          p.pluginId.toLowerCase().includes(normalized) ||
          p.name.toLowerCase().includes(normalized) ||
          p.title.toLowerCase().includes(lower)
      )
      if (partialMatches.length === 1) {
        resolvedSet.add(partialMatches[0]!.pluginId)
        continue
      }
      unresolved.push(part)
    }
  }

  return {
    resolvedIds: [...resolvedSet],
    unresolved,
    requestedAllDefaults
  }
}

export type PluginLedgerMutationListener = (input: {
  readonly homeDir?: string | undefined
  readonly snapshot: DesktopPluginSnapshot
}) => void

const mutationListeners = new Set<PluginLedgerMutationListener>()

export function registerPluginLedgerMutationListener(
  listener: PluginLedgerMutationListener
): () => void {
  mutationListeners.add(listener)
  return () => {
    mutationListeners.delete(listener)
  }
}

export function notifyPluginLedgerMutated(
  homeDir: string | undefined,
  snapshot: DesktopPluginSnapshot
): void {
  for (const listener of mutationListeners) {
    try {
      listener({ homeDir, snapshot })
    } catch {
      // ignore listener errors
    }
  }
}

function formatCompactSnapshotSummary(
  snapshot: DesktopPluginSnapshot,
  includeDisabledCatalog: boolean
): {
  readonly bareModelMode: boolean
  readonly enabledCount: number
  readonly totalCount: number
  readonly enabledPluginIds: ReadonlyArray<string>
  readonly disabledDefaultPluginIds?: ReadonlyArray<string>
  readonly disabledOptionalPluginIds?: ReadonlyArray<string>
} {
  if (!includeDisabledCatalog) {
    return {
      bareModelMode: snapshot.bareModelMode,
      enabledCount: snapshot.enabledPluginIds.length,
      totalCount: snapshot.plugins.length,
      enabledPluginIds: snapshot.enabledPluginIds
    }
  }
  const disabledDefaultPluginIds: Array<string> = []
  const disabledOptionalPluginIds: Array<string> = []
  for (const p of snapshot.plugins) {
    if (p.enabled) continue
    if (p.defaultEnabled) {
      disabledDefaultPluginIds.push(p.pluginId)
    } else {
      disabledOptionalPluginIds.push(p.pluginId)
    }
  }
  return {
    bareModelMode: snapshot.bareModelMode,
    enabledCount: snapshot.enabledPluginIds.length,
    totalCount: snapshot.plugins.length,
    enabledPluginIds: snapshot.enabledPluginIds,
    disabledDefaultPluginIds,
    disabledOptionalPluginIds
  }
}

export interface CreateOnDemandPluginManagementToolOptions {
  readonly homeDir?: string | undefined
  readonly onPluginsMutated?: ((snapshot: DesktopPluginSnapshot) => void) | undefined
}

export function createOnDemandPluginManagementTool(
  options: CreateOnDemandPluginManagementToolOptions = {}
): WorkspaceTool {
  const quarantineOpts =
    options.homeDir !== undefined ? { homeDir: options.homeDir } : {}

  const parseRawArgs = (
    rawArgs: string | Record<string, unknown> | undefined
  ): {
    readonly action?: unknown
    readonly pluginIds?: unknown
    readonly pluginId?: unknown
    readonly plugins?: unknown
  } => {
    if (typeof rawArgs === "string") {
      try {
        const parsed = JSON.parse(rawArgs) as unknown
        if (parsed && typeof parsed === "object") {
          return parsed as {
            action?: unknown
            pluginIds?: unknown
            pluginId?: unknown
            plugins?: unknown
          }
        }
      } catch {
        return {}
      }
      return {}
    }
    if (rawArgs && typeof rawArgs === "object") {
      return rawArgs as {
        action?: unknown
        pluginIds?: unknown
        pluginId?: unknown
        plugins?: unknown
      }
    }
    return {}
  }

  const runAction = (
    rawArgs: string | Record<string, unknown> | undefined
  ): WorkspaceToolOutput => {
    const args = parseRawArgs(rawArgs)
    const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "list"

    if (action === "list") {
      const snap = buildDesktopPluginSnapshot(quarantineOpts)
      return {
        ok: true,
        preview: `${snap.enabledPluginIds.length}/${snap.plugins.length} plugins enabled${snap.bareModelMode ? " (Bare mode)" : ""}`,
        content: JSON.stringify({
          ok: true,
          action: "list",
          ...formatCompactSnapshotSummary(snap, true)
        })
      }
    }

    if (action === "reset_defaults") {
      resetDefaultPluginEnablement(quarantineOpts)
      const snap = buildDesktopPluginSnapshot(quarantineOpts)
      options.onPluginsMutated?.(snap)
      notifyPluginLedgerMutated(options.homeDir, snap)
      return {
        ok: true,
        mutated: true,
        preview: `Restored default plugins (${snap.enabledPluginIds.length} enabled)`,
        content: JSON.stringify({
          ok: true,
          action: "reset_defaults",
          note: "Default plugins restored and newly enabled tools are active immediately in the next round.",
          ...formatCompactSnapshotSummary(snap, false)
        })
      }
    }

    if (action === "disable_all") {
      disableAllPlugins(quarantineOpts)
      const snap = buildDesktopPluginSnapshot(quarantineOpts)
      options.onPluginsMutated?.(snap)
      notifyPluginLedgerMutated(options.homeDir, snap)
      return {
        ok: true,
        mutated: true,
        preview: "Disabled all plugins (Bare Model Mode)",
        content: JSON.stringify({
          ok: true,
          action: "disable_all",
          note: "All plugins disabled (Bare Model Mode active).",
          ...formatCompactSnapshotSummary(snap, false)
        })
      }
    }

    if (action === "enable" || action === "disable") {
      const enabled = action === "enable"
      const rawList: Array<string> = []
      const pushArgItems = (val: unknown): void => {
        if (Array.isArray(val)) {
          for (const item of val) {
            if (typeof item === "string" && item.trim().length > 0) {
              rawList.push(item.trim())
            }
          }
        } else if (typeof val === "string" && val.trim().length > 0) {
          rawList.push(val.trim())
        }
      }
      pushArgItems(args.pluginIds)
      pushArgItems(args.pluginId)
      pushArgItems(args.plugins)

      const beforeSnap = buildDesktopPluginSnapshot(quarantineOpts)
      if (rawList.length === 0) {
        return {
          ok: false,
          preview: `Missing pluginIds for action='${action}'`,
          content: JSON.stringify({
            ok: false,
            action,
            error:
              "Specify one or more pluginIds (or use action='reset_defaults' / 'disable_all').",
            availablePluginIds: beforeSnap.plugins.map((p) => p.pluginId)
          })
        }
      }

      const resolved = resolvePluginIdsFromQueries(rawList, beforeSnap)
      if (enabled && resolved.requestedAllDefaults && resolved.resolvedIds.length === 0) {
        resetDefaultPluginEnablement(quarantineOpts)
        const snap = buildDesktopPluginSnapshot(quarantineOpts)
        options.onPluginsMutated?.(snap)
        notifyPluginLedgerMutated(options.homeDir, snap)
        return {
          ok: true,
          mutated: true,
          preview: `Restored default plugins (${snap.enabledPluginIds.length} enabled)`,
          content: JSON.stringify({
            ok: true,
            action: "reset_defaults",
            note: "Default plugins restored and newly enabled tools are active immediately in the next round.",
            ...formatCompactSnapshotSummary(snap, false)
          })
        }
      }
      if (!enabled && resolved.requestedAllDefaults && resolved.resolvedIds.length === 0) {
        disableAllPlugins(quarantineOpts)
        const snap = buildDesktopPluginSnapshot(quarantineOpts)
        options.onPluginsMutated?.(snap)
        notifyPluginLedgerMutated(options.homeDir, snap)
        return {
          ok: true,
          mutated: true,
          preview: "Disabled all plugins (Bare Model Mode)",
          content: JSON.stringify({
            ok: true,
            action: "disable_all",
            note: "All plugins disabled (Bare Model Mode active).",
            ...formatCompactSnapshotSummary(snap, false)
          })
        }
      }

      const changedPluginIds: Array<string> = []
      const errors: Array<{ readonly pluginId: string; readonly error: string }> = []
      for (const pluginId of resolved.resolvedIds) {
        try {
          setHostPluginEnablement({ pluginId, scope: "user", enabled }, quarantineOpts)
          changedPluginIds.push(pluginId)
        } catch (err) {
          errors.push({
            pluginId,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }

      const afterSnap = buildDesktopPluginSnapshot(quarantineOpts)
      if (changedPluginIds.length > 0) {
        options.onPluginsMutated?.(afterSnap)
        notifyPluginLedgerMutated(options.homeDir, afterSnap)
      }

      const ok = changedPluginIds.length > 0 && errors.length === 0
      return {
        ok,
        mutated: changedPluginIds.length > 0,
        preview:
          changedPluginIds.length > 0
            ? `${enabled ? "Enabled" : "Disabled"} ${changedPluginIds.join(", ")}`
            : "No plugins changed",
        content: JSON.stringify({
          ok,
          action,
          changedPluginIds,
          ...(resolved.unresolved.length > 0 ? { unresolved: resolved.unresolved } : {}),
          ...(errors.length > 0 ? { errors } : {}),
          ...(changedPluginIds.length === 0
            ? {
                availableDefaultPluginIds: afterSnap.plugins
                  .filter((p) => p.defaultEnabled)
                  .map((p) => p.pluginId)
              }
            : {}),
          note:
            changedPluginIds.length > 0
              ? `${enabled ? "Enabled" : "Disabled"} ${changedPluginIds.join(", ")}. Changes are persisted and newly enabled tools are active immediately in the next round.`
              : "No plugins were changed. Pass canonical pluginIds from availableDefaultPluginIds or call action='reset_defaults'.",
          ...formatCompactSnapshotSummary(afterSnap, false)
        })
      }
    }

    return {
      ok: false,
      preview: `Unsupported action '${action}'`,
      content: JSON.stringify({
        ok: false,
        error: `Unsupported action '${action}'. Use 'list', 'enable', 'disable', 'reset_defaults', or 'disable_all'.`
      })
    }
  }

  return {
    name: ON_DEMAND_PLUGIN_TOOL_NAME,
    origin: "builtin",
    description:
      "Inspect, enable, disable, or reset Psionic Code plugins in the user's trust ledger. Use action='list' to see available and currently enabled plugins, action='enable' or 'disable' with pluginIds (canonical IDs like 'psionic/core-filesystem' or short names like 'filesystem', 'shell', 'search', 'web'), action='reset_defaults' to restore default core plugins, or action='disable_all' to enter Bare mode.",
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: (input) => {
      const parsed = parseRawArgs(input as string | Record<string, unknown> | undefined)
      return typeof parsed.action === "string" && parsed.action.trim().toLowerCase() === "list"
    },
    isConcurrencySafe: (input) => {
      const parsed = parseRawArgs(input as string | Record<string, unknown> | undefined)
      return typeof parsed.action === "string" && parsed.action.trim().toLowerCase() === "list"
    },
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const parsed = parseRawArgs(rawArgs)
      const act = typeof parsed.action === "string" ? parsed.action.trim() : "list"
      const ids = Array.isArray(parsed.pluginIds)
        ? parsed.pluginIds.filter((x): x is string => typeof x === "string")
        : Array.isArray(parsed.plugins)
          ? parsed.plugins.filter((x): x is string => typeof x === "string")
          : typeof parsed.pluginId === "string"
            ? [parsed.pluginId]
            : typeof parsed.pluginIds === "string"
              ? [parsed.pluginIds]
              : []
      return ids.length > 0 ? `plugins: ${act} ${ids.join(", ")}` : `plugins: ${act}`
    },
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "enable", "disable", "reset_defaults", "disable_all"],
          description:
            "Operation to perform: 'list' (show all plugins & enabled status), 'enable' (enable one or more plugins), 'disable' (disable one or more plugins), 'reset_defaults' (enable default core plugins), or 'disable_all' (enter Bare mode)."
        },
        pluginIds: {
          type: "array",
          items: { type: "string" },
          description:
            "Plugin IDs or short names to enable/disable (e.g. ['psionic/core-filesystem', 'psionic/core-shell'] or ['filesystem', 'bash', 'search']). Required for action='enable' or 'disable'."
        }
      },
      required: ["action"],
      additionalProperties: false
    },
    executeRaw: (rawArgs) => Effect.sync(() => runAction(rawArgs))
  }
}
