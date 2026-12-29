/**
 * Canonical Loopback HTTP Slash-Command Catalog & Server-Side Dispatch Routes (`TD-1 #15150`).
 *
 * Single source of truth across macOS, Linux, Windows, Mobile, TUI, and Web clients:
 *   GET  /api/commands                 (?q=<query> optional filter)
 *   POST /api/commands/dispatch        { command: string, args?: string }
 *
 * Strictly filtered through `buildDesktopPluginSnapshot()` (`04-zero-core-all-plugins-audit.md`):
 * only `/plugins` and `/exit` are irreducible kernel commands; every other command appears
 * strictly when its owning `psionic/*` plugin is enabled in `trust-ledger.json`.
 */
import {
  CORE_PLUGIN_IDS,
  DESKTOP_UI_PLUGIN_IDS
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  loadDayToDayProfileSettings,
  normalizeDayToDayProfileName,
  savePersistedDayToDayState
} from "@openagentsinc/agent/psionic-engine/zeratul/daytodayProfile.ts"
import type { EventFeedShape } from "@openagentsinc/agent/server/eventFeed.ts"
import type { QuarantineOptions } from "../plugins/quarantine.ts"
import { buildDesktopPluginSnapshot } from "./pluginRoutes.ts"

export interface DaemonCommandRouteOptions extends QuarantineOptions {
  readonly eventFeed?: EventFeedShape | undefined
}

export const DESKTOP_COMMANDS_SCHEMA = "openagents.desktop.commands.v1" as const

export interface DaemonSlashCommandSpec {
  readonly id: string
  readonly label: string
  readonly usage: string
  readonly description: string
  readonly icon: string
  readonly insertsWithSpace: boolean
  /** `null` = irreducible kernel command (always available even in Bare Model Mode). */
  readonly ownerPluginId: string | null
  readonly action: string
}

export interface DaemonSlashCommandSnapshot {
  readonly schema: typeof DESKTOP_COMMANDS_SCHEMA
  readonly bareModelMode: boolean
  readonly enabledPluginCount: number
  readonly commands: ReadonlyArray<DaemonSlashCommandSpec>
}

export const CANONICAL_SLASH_COMMAND_SPECS: ReadonlyArray<DaemonSlashCommandSpec> = Object.freeze([
  // Irreducible Host Kernel Commands
  {
    id: "plugins",
    label: "/plugins",
    usage: "",
    description: "Open Plugins Control Center to enable or disable features",
    icon: "sparkle",
    insertsWithSpace: false,
    ownerPluginId: null,
    action: "open_plugins"
  },
  {
    id: "exit",
    label: "/exit",
    usage: "",
    description: "Quit Psionic Code",
    icon: "closeX",
    insertsWithSpace: false,
    ownerPluginId: null,
    action: "quit_app"
  },
  // Plugin-Owned Commands
  {
    id: "daytoday",
    label: "/daytoday",
    usage: "[profile | budget | status | off]",
    description: "Switch Zeratul ReAnchor profile (Frugal/Balanced/Max-Speed) or published GA cap",
    icon: "sparkle",
    insertsWithSpace: true,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.daytodayDev,
    action: "daytoday_command"
  },
  {
    id: "issue-closer",
    label: "/issue-closer",
    usage: "--budget <usd> --profile <name>",
    description: "Plan disjoint worktree waves and close verified GitHub epics under budget",
    icon: "checklist",
    insertsWithSpace: true,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.issueCloser,
    action: "submit_prompt"
  },
  {
    id: "forensics",
    label: "/forensics",
    usage: "<session-or-chat-id>",
    description: "Audit transcript round latency, loop scores, and published GA S2 spend",
    icon: "search",
    insertsWithSpace: true,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.chatForensics,
    action: "submit_prompt"
  },
  {
    id: "handoff",
    label: "/handoff",
    usage: "",
    description: "Generate a clean milestone handoff summary for a fresh session",
    icon: "document",
    insertsWithSpace: false,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.chatForensics,
    action: "submit_prompt"
  },
  {
    id: "fleet",
    label: "/fleet",
    usage: "[status | tpu | mira]",
    description: "Inspect Ironwood TPU, GCS artifacts, or Mira GPU leases safely (#14680)",
    icon: "terminal",
    insertsWithSpace: true,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.fleetOps,
    action: "submit_prompt"
  },
  {
    id: "tbench",
    label: "/tbench",
    usage: "[task | verify | stop]",
    description: "Load a Terminal-Bench container task with live status & verifier",
    icon: "terminal",
    insertsWithSpace: false,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.tbench,
    action: "open_tbench"
  },
  {
    id: "plan",
    label: "/plan",
    usage: "[task]",
    description: "Switch to Plan mode for read-only exploration and step-by-step planning",
    icon: "checklist",
    insertsWithSpace: true,
    ownerPluginId: CORE_PLUGIN_IDS.codingHarness,
    action: "submit_prompt"
  },
  {
    id: "compact",
    label: "/compact",
    usage: "[focus]",
    description: "Summarize and compact conversation context",
    icon: "wrapText",
    insertsWithSpace: true,
    ownerPluginId: CORE_PLUGIN_IDS.codingHarness,
    action: "submit_prompt"
  },
  {
    id: "model",
    label: "/model",
    usage: "[name]",
    description: "Switch the active model (Local Metal PQ4A or Cloud TEE)",
    icon: "sparkle",
    insertsWithSpace: false,
    ownerPluginId: CORE_PLUGIN_IDS.sessionCommands,
    action: "open_model_picker"
  },
  {
    id: "diff",
    label: "/diff",
    usage: "",
    description: "Open unified or split workspace diff viewer",
    icon: "document",
    insertsWithSpace: false,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.files,
    action: "toggle_diff"
  },
  {
    id: "split",
    label: "/split",
    usage: "",
    description: "Toggle binary split chat panes",
    icon: "panelLeft",
    insertsWithSpace: false,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.split,
    action: "toggle_split"
  },
  {
    id: "files",
    label: "/files",
    usage: "",
    description: "Toggle workspace file tree in sidebar",
    icon: "folder",
    insertsWithSpace: false,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.files,
    action: "toggle_files"
  },
  {
    id: "settings",
    label: "/settings",
    usage: "",
    description: "Open desktop settings and sidebar preferences",
    icon: "infoCircle",
    insertsWithSpace: false,
    ownerPluginId: CORE_PLUGIN_IDS.sessionCommands,
    action: "open_settings"
  },
  {
    id: "fenix",
    label: "/fenix",
    usage: "[status | diff | reset]",
    description: "Inspect or reset the Fenix CoW sandbox overlay",
    icon: "gitBranch",
    insertsWithSpace: true,
    ownerPluginId: DESKTOP_UI_PLUGIN_IDS.fenixSandbox,
    action: "fenix_command"
  },
  {
    id: "rsi",
    label: "/rsi",
    usage: "[goal | status]",
    description: "Recursively self-improve a repo, agent, or workflow",
    icon: "terminal",
    insertsWithSpace: true,
    ownerPluginId: CORE_PLUGIN_IDS.goalsRsi,
    action: "submit_prompt"
  },
  {
    id: "clear",
    label: "/clear",
    usage: "",
    description: "Clear draft and start a fresh conversation",
    icon: "closeX",
    insertsWithSpace: false,
    ownerPluginId: CORE_PLUGIN_IDS.sessionCommands,
    action: "new_session"
  },
  {
    id: "remember",
    label: "/remember",
    usage: "<instruction>",
    description: "Save a standing instruction across sessions or project memory",
    icon: "pen",
    insertsWithSpace: true,
    ownerPluginId: CORE_PLUGIN_IDS.memory,
    action: "submit_prompt"
  },
  {
    id: "help",
    label: "/help",
    usage: "",
    description: "Open command palette and keyboard shortcuts",
    icon: "search",
    insertsWithSpace: false,
    ownerPluginId: CORE_PLUGIN_IDS.sessionCommands,
    action: "open_command_palette"
  }
])

export function buildDaemonSlashCommandSnapshot(
  options: QuarantineOptions = {},
  query = ""
): DaemonSlashCommandSnapshot {
  const pluginSnap = buildDesktopPluginSnapshot(options)
  const enabledSet = new Set(pluginSnap.enabledPluginIds)
  const normQ = query.trim().replace(/^\/+/, "").toLowerCase()

  const allowed = CANONICAL_SLASH_COMMAND_SPECS.filter(
    (cmd) => cmd.ownerPluginId === null || enabledSet.has(cmd.ownerPluginId)
  )

  const commands =
    normQ.length === 0
      ? allowed
      : allowed.filter(
          (cmd) =>
            cmd.id.toLowerCase().includes(normQ) ||
            cmd.label.toLowerCase().includes(normQ) ||
            cmd.description.toLowerCase().includes(normQ)
        )

  return {
    schema: DESKTOP_COMMANDS_SCHEMA,
    bareModelMode: pluginSnap.bareModelMode,
    enabledPluginCount: pluginSnap.enabledPluginIds.length,
    commands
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

export async function handleDaemonCommandRequest(
  req: Request,
  options: DaemonCommandRouteOptions = {}
): Promise<Response | null> {
  const url = new URL(req.url)
  const p = url.pathname
  if (!p.startsWith("/api/commands")) return null

  if (req.method === "GET" && (p === "/api/commands" || p === "/api/commands/")) {
    const q = url.searchParams.get("q") ?? ""
    return jsonResponse(buildDaemonSlashCommandSnapshot(options, q))
  }

  if (req.method === "POST" && p === "/api/commands/dispatch") {
    let rawCmd = ""
    let rawArgs = ""
    try {
      const body = (await req.json()) as { command?: unknown; args?: unknown }
      if (typeof body.command === "string") rawCmd = body.command.trim()
      if (typeof body.args === "string") rawArgs = body.args.trim()
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400)
    }

    const cleaned = rawCmd.replace(/^\/+/, "")
    const spaceIdx = cleaned.indexOf(" ")
    const cmdId = (spaceIdx >= 0 ? cleaned.slice(0, spaceIdx) : cleaned).toLowerCase()
    const parsedArgs = rawArgs.length > 0 ? rawArgs : spaceIdx >= 0 ? cleaned.slice(spaceIdx + 1).trim() : ""

    if (!cmdId) {
      return jsonResponse({ ok: false, error: "Missing command" }, 400)
    }

    const spec = CANONICAL_SLASH_COMMAND_SPECS.find((c) => c.id === cmdId)
    if (!spec) {
      return jsonResponse({ ok: false, error: `Unknown command: /${cmdId}` }, 404)
    }

    const pluginSnap = buildDesktopPluginSnapshot(options)
    const enabledSet = new Set(pluginSnap.enabledPluginIds)
    if (spec.ownerPluginId !== null && !enabledSet.has(spec.ownerPluginId)) {
      return jsonResponse(
        {
          ok: false,
          error: `Command /${spec.id} requires plugin ${spec.ownerPluginId}`,
          ownerPluginId: spec.ownerPluginId
        },
        403
      )
    }

    if (spec.id === "daytoday" && parsedArgs.length > 0) {
      const parts = parsedArgs.split(/\s+/).filter(Boolean)
      const sub = (parts[0] ?? "").toLowerCase()
      if (sub === "profile" && parts[1]) {
        const next = savePersistedDayToDayState(
          { profile: normalizeDayToDayProfileName(parts[1]) },
          options
        )
        const snap = buildDesktopPluginSnapshot(options)
        const settings = loadDayToDayProfileSettings(next.profile)
        options.eventFeed?.publishSync({
          type: "daytoday.updated",
          data: {
            enabled: snap.enabledPluginIds.includes("psionic/oa-daytoday-dev"),
            companionsEnabled: {
              issueCloser: snap.enabledPluginIds.includes("psionic/oa-issue-closer"),
              chatForensics: snap.enabledPluginIds.includes("psionic/oa-chat-forensics"),
              fleetOps: snap.enabledPluginIds.includes("psionic/oa-fleet-ops")
            },
            profile: next.profile,
            budgetUsd: next.budgetUsd,
            updatedAtMs: next.updatedAtMs,
            escalateS2Threshold: settings.escalateS2Threshold,
            artifactDigest: settings.artifactDigest ?? null
          }
        })
        return jsonResponse({
          ok: true,
          schema: DESKTOP_COMMANDS_SCHEMA,
          id: spec.id,
          label: spec.label,
          action: spec.action,
          args: parsedArgs,
          profile: next.profile,
          budgetUsd: next.budgetUsd,
          escalateS2Threshold: settings.escalateS2Threshold,
          artifactDigest: settings.artifactDigest ?? null,
          insertText: "",
          message: `Day-to-Day profile set to ${next.profile}`
        })
      }
      if (sub === "budget" && parts[1]) {
        const num = Number(parts[1].replace(/^\$/, ""))
        if (Number.isFinite(num) && num >= 0) {
          const next = savePersistedDayToDayState({ budgetUsd: num }, options)
          const snap = buildDesktopPluginSnapshot(options)
          const settings = loadDayToDayProfileSettings(next.profile)
          options.eventFeed?.publishSync({
            type: "daytoday.updated",
            data: {
              enabled: snap.enabledPluginIds.includes("psionic/oa-daytoday-dev"),
              companionsEnabled: {
                issueCloser: snap.enabledPluginIds.includes("psionic/oa-issue-closer"),
                chatForensics: snap.enabledPluginIds.includes("psionic/oa-chat-forensics"),
                fleetOps: snap.enabledPluginIds.includes("psionic/oa-fleet-ops")
              },
              profile: next.profile,
              budgetUsd: next.budgetUsd,
              updatedAtMs: next.updatedAtMs,
              escalateS2Threshold: settings.escalateS2Threshold,
              artifactDigest: settings.artifactDigest ?? null
            }
          })
          return jsonResponse({
            ok: true,
            schema: DESKTOP_COMMANDS_SCHEMA,
            id: spec.id,
            label: spec.label,
            action: spec.action,
            args: parsedArgs,
            profile: next.profile,
            budgetUsd: next.budgetUsd,
            escalateS2Threshold: settings.escalateS2Threshold,
            artifactDigest: settings.artifactDigest ?? null,
            insertText: "",
            message: `Day-to-Day budget set to $${next.budgetUsd.toFixed(2)} GA`
          })
        }
      }
    }

    return jsonResponse({
      ok: true,
      schema: DESKTOP_COMMANDS_SCHEMA,
      id: spec.id,
      label: spec.label,
      action: spec.action,
      args: parsedArgs,
      insertText: spec.insertsWithSpace ? `${spec.label} ` : spec.label,
      message: `Dispatched ${spec.label}${parsedArgs ? ` ${parsedArgs}` : ""}`
    })
  }

  return jsonResponse({ error: "Not found" }, 404)
}
