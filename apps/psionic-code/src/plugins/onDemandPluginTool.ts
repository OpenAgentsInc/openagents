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
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import {
  buildDesktopPluginSnapshot,
  type DesktopPluginSnapshot
} from "../server/pluginRoutes.ts"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  PLUGIN_MANIFEST_V2_SCHEMA,
  computeManifestStartupEstimatedTokens,
  estimatePluginTokens,
  isValidSemver,
  sanitizeSlugSegment,
  validatePluginManifestV2,
  type PluginAgentSlot,
  type PluginCommandSlot,
  type PluginManifestV2,
  type PluginSkillSlot
} from "./manifest.ts"
import { RESERVED_FIRST_PARTY_NAMESPACES } from "./namespaceResolver.ts"
import { installPluginFromDirectory, uninstallPlugin } from "./reconciler.ts"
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

export interface ChatPluginSkillInput {
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly content: string
}

export interface ChatPluginCommandInput {
  readonly name: string
  readonly description?: string | undefined
  readonly prompt: string
}

export interface ChatPluginAgentInput {
  readonly name: string
  readonly description?: string | undefined
  readonly prompt: string
}

export interface DefineChatPluginInput {
  readonly name: string
  readonly description?: string | undefined
  readonly instructions?: string | undefined
  readonly version?: string | undefined
  readonly enable?: boolean | undefined
  readonly skills?: ReadonlyArray<ChatPluginSkillInput> | undefined
  readonly commands?: ReadonlyArray<ChatPluginCommandInput> | undefined
  readonly agents?: ReadonlyArray<ChatPluginAgentInput> | undefined
}

function escapeYamlScalar(text: string): string {
  return JSON.stringify(text.replace(/\s+/g, " ").trim())
}

function parseChatPluginIdentity(rawName: string): {
  readonly namespace: string
  readonly name: string
  readonly pluginId: string
} {
  const cleaned = rawName.trim().replace(/^[\s"'`:/@#]+|[\s"'`:/@#]+$/g, "")
  const parts = cleaned.split("/").filter((s) => s.trim().length > 0)
  if (parts.length >= 2) {
    const rawNs = sanitizeSlugSegment(parts[0]!, "local")
    const ns = RESERVED_FIRST_PARTY_NAMESPACES.has(rawNs) ? "local" : rawNs
    const slug = sanitizeSlugSegment(parts[parts.length - 1]!, "custom-plugin")
    return { namespace: ns, name: slug, pluginId: `${ns}/${slug}` }
  }
  const slug = sanitizeSlugSegment(cleaned, "custom-plugin")
  return { namespace: "local", name: slug, pluginId: `local/${slug}` }
}

/**
 * Scaffolds a canonical Tier-0 (`data`) `openagents-plugin.json` v2 plugin from a chat definition,
 * installs it into `~/.openagents/plugins/blobs/<sha256>/` + `trust-ledger.json` via
 * `installPluginFromDirectory`, and enables it immediately unless `enable === false`.
 */
export function defineAndInstallChatPlugin(
  input: DefineChatPluginInput,
  options: { readonly homeDir?: string | undefined } = {}
): {
  readonly pluginId: string
  readonly version: string
  readonly releaseDigest: string
  readonly enabled: boolean
  readonly skills: ReadonlyArray<string>
  readonly commands: ReadonlyArray<string>
  readonly agents: ReadonlyArray<string>
  readonly snapshot: DesktopPluginSnapshot
} {
  const quarantineOpts = options.homeDir !== undefined ? { homeDir: options.homeDir } : {}
  const { namespace, name, pluginId } = parseChatPluginIdentity(input.name)
  const version =
    typeof input.version === "string" && isValidSemver(input.version.trim())
      ? input.version.trim()
      : "0.1.0"
  const description =
    typeof input.description === "string" && input.description.trim().length > 0
      ? input.description.trim().slice(0, 280)
      : `User-defined plugin ${pluginId}.`

  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-chat-plugin-"))
  try {
    const skillSlots: Array<PluginSkillSlot> = []
    const commandSlots: Array<PluginCommandSlot> = []
    const agentSlots: Array<PluginAgentSlot> = []
    const seenSkills = new Set<string>()
    const seenCommands = new Set<string>()
    const seenAgents = new Set<string>()

    const writeSkill = (rawSkill: ChatPluginSkillInput, fallbackId: string): void => {
      const body = rawSkill.content.trim()
      if (body.length === 0) return
      const id = sanitizeSlugSegment(rawSkill.name ?? fallbackId, fallbackId)
      if (seenSkills.has(id)) return
      seenSkills.add(id)
      const desc =
        typeof rawSkill.description === "string" && rawSkill.description.trim().length > 0
          ? rawSkill.description.trim().slice(0, 240)
          : description
      const relPath = `skills/${id}/SKILL.md`
      const fullPath = path.join(scratchDir, "skills", id, "SKILL.md")
      fs.mkdirSync(path.dirname(fullPath), { recursive: true, mode: 0o700 })
      const md = `---\nname: ${id}\ndescription: ${escapeYamlScalar(desc)}\n---\n\n${body}\n`
      fs.writeFileSync(fullPath, md, { encoding: "utf8", mode: 0o600 })
      skillSlots.push({
        id,
        path: relPath,
        estimatedTokens: Math.max(1, estimatePluginTokens(md))
      })
    }

    if (Array.isArray(input.skills)) {
      for (const s of input.skills) {
        if (s && typeof s.content === "string") {
          writeSkill(s, name)
        }
      }
    }

    if (Array.isArray(input.commands)) {
      for (const c of input.commands) {
        if (!c || typeof c.name !== "string" || typeof c.prompt !== "string") continue
        const prompt = c.prompt.trim()
        if (prompt.length === 0) continue
        const id = sanitizeSlugSegment(c.name.replace(/^\/+/, ""), name)
        if (seenCommands.has(id)) continue
        seenCommands.add(id)
        const desc =
          typeof c.description === "string" && c.description.trim().length > 0
            ? c.description.trim().slice(0, 240)
            : `Run /${id} (${pluginId})`
        const relPath = `commands/${id}.md`
        const fullPath = path.join(scratchDir, "commands", `${id}.md`)
        fs.mkdirSync(path.dirname(fullPath), { recursive: true, mode: 0o700 })
        const md = `---\ndescription: ${escapeYamlScalar(desc)}\n---\n\n${prompt}\n`
        fs.writeFileSync(fullPath, md, { encoding: "utf8", mode: 0o600 })
        commandSlots.push({ id, path: relPath })
      }
    }

    if (Array.isArray(input.agents)) {
      for (const a of input.agents) {
        if (!a || typeof a.name !== "string" || typeof a.prompt !== "string") continue
        const prompt = a.prompt.trim()
        if (prompt.length === 0) continue
        const id = sanitizeSlugSegment(a.name, name)
        if (seenAgents.has(id)) continue
        seenAgents.add(id)
        const desc =
          typeof a.description === "string" && a.description.trim().length > 0
            ? a.description.trim().slice(0, 240)
            : `Custom subagent ${id} (${pluginId})`
        const relPath = `agents/${id}.md`
        const fullPath = path.join(scratchDir, "agents", `${id}.md`)
        fs.mkdirSync(path.dirname(fullPath), { recursive: true, mode: 0o700 })
        const md = `---\nname: ${id}\ndescription: ${escapeYamlScalar(desc)}\n---\n\n${prompt}\n`
        fs.writeFileSync(fullPath, md, { encoding: "utf8", mode: 0o600 })
        agentSlots.push({ id, path: relPath })
      }
    }

    // If the user provided `instructions` (or no explicit capabilities yet), scaffold a default SKILL.md
    if (typeof input.instructions === "string" && input.instructions.trim().length > 0) {
      writeSkill(
        {
          name,
          description,
          content: input.instructions.trim()
        },
        name
      )
    } else if (skillSlots.length === 0 && commandSlots.length === 0 && agentSlots.length === 0) {
      writeSkill(
        {
          name,
          description,
          content: `# ${name}\n\n${description}\n`
        },
        name
      )
    }

    const capabilities: NonNullable<PluginManifestV2["capabilities"]> = {
      ...(skillSlots.length > 0 ? { skills: skillSlots } : {}),
      ...(commandSlots.length > 0 ? { commands: commandSlots } : {}),
      ...(agentSlots.length > 0 ? { agents: agentSlots } : {})
    }
    const startupEstimatedTokens = computeManifestStartupEstimatedTokens({
      description,
      capabilities
    })
    const manifest = validatePluginManifestV2({
      schema: PLUGIN_MANIFEST_V2_SCHEMA,
      pluginId,
      namespace,
      name,
      version,
      description,
      trustTier: "data",
      startupEstimatedTokens,
      pricing: DEFAULT_FREE_PLUGIN_PRICING,
      capabilities
    })
    fs.writeFileSync(
      path.join(scratchDir, "openagents-plugin.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 }
    )

    const installed = installPluginFromDirectory(scratchDir, {
      ...quarantineOpts,
      origin: "local",
      allowUnsignedLocal: true
    })
    const shouldEnable = input.enable !== false
    if (shouldEnable) {
      setHostPluginEnablement(
        { pluginId: installed.snapshot.pluginId, scope: "user", enabled: true },
        quarantineOpts
      )
    }
    const snapshot = buildDesktopPluginSnapshot(quarantineOpts)
    return {
      pluginId: installed.snapshot.pluginId,
      version: installed.snapshot.version,
      releaseDigest: installed.snapshot.releaseDigest,
      enabled: shouldEnable,
      skills: skillSlots.map((s) => s.id),
      commands: commandSlots.map((c) => c.id),
      agents: agentSlots.map((a) => a.id),
      snapshot
    }
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true })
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
  ): Record<string, unknown> => {
    if (typeof rawArgs === "string") {
      try {
        const parsed = JSON.parse(rawArgs) as unknown
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
      } catch {
        return {}
      }
      return {}
    }
    if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
      return rawArgs
    }
    return {}
  }

  const runAction = (
    rawArgs: string | Record<string, unknown> | undefined
  ): WorkspaceToolOutput => {
    const args = parseRawArgs(rawArgs)
    const action = typeof args["action"] === "string" ? args["action"].trim().toLowerCase() : "list"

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

    if (action === "create" || action === "define") {
      const rawName =
        typeof args["name"] === "string" && args["name"].trim().length > 0
          ? args["name"].trim()
          : typeof args["pluginId"] === "string" && args["pluginId"].trim().length > 0
            ? args["pluginId"].trim()
            : ""
      if (!rawName) {
        return {
          ok: false,
          preview: "Missing plugin name for action='create'",
          content: JSON.stringify({
            ok: false,
            action: "create",
            error:
              "Provide 'name' (e.g. 'quick-review' or 'local/quick-review') plus optional 'description', 'instructions', 'skills', 'commands', or 'agents'."
          })
        }
      }
      const parseSkills = (raw: unknown): ReadonlyArray<ChatPluginSkillInput> | undefined => {
        if (!Array.isArray(raw)) return undefined
        const out: Array<ChatPluginSkillInput> = []
        for (const item of raw) {
          if (!item || typeof item !== "object") continue
          const rec = item as Record<string, unknown>
          const content =
            typeof rec["content"] === "string"
              ? rec["content"]
              : typeof rec["prompt"] === "string"
                ? rec["prompt"]
                : typeof rec["instructions"] === "string"
                  ? rec["instructions"]
                  : ""
          if (!content.trim()) continue
          out.push({
            name: typeof rec["name"] === "string" ? rec["name"] : undefined,
            description: typeof rec["description"] === "string" ? rec["description"] : undefined,
            content
          })
        }
        return out.length > 0 ? out : undefined
      }
      const parseCommands = (raw: unknown): ReadonlyArray<ChatPluginCommandInput> | undefined => {
        if (!Array.isArray(raw)) return undefined
        const out: Array<ChatPluginCommandInput> = []
        for (const item of raw) {
          if (!item || typeof item !== "object") continue
          const rec = item as Record<string, unknown>
          const cname = typeof rec["name"] === "string" ? rec["name"] : ""
          const prompt =
            typeof rec["prompt"] === "string"
              ? rec["prompt"]
              : typeof rec["content"] === "string"
                ? rec["content"]
                : ""
          if (!cname.trim() || !prompt.trim()) continue
          out.push({
            name: cname,
            description: typeof rec["description"] === "string" ? rec["description"] : undefined,
            prompt
          })
        }
        return out.length > 0 ? out : undefined
      }
      const parseAgents = (raw: unknown): ReadonlyArray<ChatPluginAgentInput> | undefined => {
        if (!Array.isArray(raw)) return undefined
        const out: Array<ChatPluginAgentInput> = []
        for (const item of raw) {
          if (!item || typeof item !== "object") continue
          const rec = item as Record<string, unknown>
          const aname = typeof rec["name"] === "string" ? rec["name"] : ""
          const prompt =
            typeof rec["prompt"] === "string"
              ? rec["prompt"]
              : typeof rec["content"] === "string"
                ? rec["content"]
                : ""
          if (!aname.trim() || !prompt.trim()) continue
          out.push({
            name: aname,
            description: typeof rec["description"] === "string" ? rec["description"] : undefined,
            prompt
          })
        }
        return out.length > 0 ? out : undefined
      }

      try {
        const created = defineAndInstallChatPlugin(
          {
            name: rawName,
            description:
              typeof args["description"] === "string" ? args["description"] : undefined,
            instructions:
              typeof args["instructions"] === "string" ? args["instructions"] : undefined,
            version: typeof args["version"] === "string" ? args["version"] : undefined,
            enable: typeof args["enable"] === "boolean" ? args["enable"] : true,
            skills: parseSkills(args["skills"]),
            commands: parseCommands(args["commands"]),
            agents: parseAgents(args["agents"])
          },
          quarantineOpts
        )
        options.onPluginsMutated?.(created.snapshot)
        notifyPluginLedgerMutated(options.homeDir, created.snapshot)
        return {
          ok: true,
          mutated: true,
          preview: `Created ${created.pluginId}${created.enabled ? " (enabled)" : ""}`,
          content: JSON.stringify({
            ok: true,
            action: "create",
            pluginId: created.pluginId,
            version: created.version,
            releaseDigest: created.releaseDigest.slice(0, 16),
            enabled: created.enabled,
            skills: created.skills,
            commands: created.commands,
            agents: created.agents,
            note: `Installed ${created.pluginId} (${created.enabled ? "enabled" : "disabled"}) into ~/.openagents/plugins and synced live to Desktop & session.`,
            ...formatCompactSnapshotSummary(created.snapshot, false)
          })
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          preview: `Failed to create plugin '${rawName}'`,
          content: JSON.stringify({
            ok: false,
            action: "create",
            error: message
          })
        }
      }
    }

    if (action === "delete" || action === "remove" || action === "uninstall") {
      const targetRaw =
        typeof args["pluginId"] === "string" && args["pluginId"].trim().length > 0
          ? args["pluginId"].trim()
          : typeof args["name"] === "string" && args["name"].trim().length > 0
            ? args["name"].trim()
            : Array.isArray(args["pluginIds"]) && typeof args["pluginIds"][0] === "string"
              ? args["pluginIds"][0].trim()
              : ""
      if (!targetRaw) {
        return {
          ok: false,
          preview: "Missing pluginId for action='delete'",
          content: JSON.stringify({
            ok: false,
            action: "delete",
            error: "Specify pluginId or name to delete (e.g. 'local/quick-review')."
          })
        }
      }
      const beforeSnap = buildDesktopPluginSnapshot(quarantineOpts)
      const resolved = resolvePluginIdsFromQueries([targetRaw], beforeSnap)
      const pluginId =
        resolved.resolvedIds[0] ??
        (targetRaw.includes("/") ? targetRaw.toLowerCase() : `local/${sanitizeSlugSegment(targetRaw)}`)
      const targetDesc = beforeSnap.plugins.find((p) => p.pluginId === pluginId)
      if (targetDesc && targetDesc.category !== "installed") {
        return {
          ok: false,
          preview: `Cannot delete built-in plugin ${pluginId}`,
          content: JSON.stringify({
            ok: false,
            action: "delete",
            pluginId,
            error: `'${pluginId}' is a built-in ${targetDesc.category} plugin and cannot be deleted; use action='disable' instead.`
          })
        }
      }
      const res = uninstallPlugin(pluginId, quarantineOpts)
      const afterSnap = buildDesktopPluginSnapshot(quarantineOpts)
      if (res.removed) {
        options.onPluginsMutated?.(afterSnap)
        notifyPluginLedgerMutated(options.homeDir, afterSnap)
      }
      return {
        ok: res.removed,
        mutated: res.removed,
        preview: res.removed ? `Deleted ${pluginId}` : `Plugin not found: ${pluginId}`,
        content: JSON.stringify({
          ok: res.removed,
          action: "delete",
          pluginId,
          removed: res.removed,
          note: res.removed
            ? `Uninstalled ${pluginId} and removed it from trust-ledger.json.`
            : `Installed plugin '${pluginId}' was not found.`,
          ...formatCompactSnapshotSummary(afterSnap, false)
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
      pushArgItems(args["pluginIds"])
      pushArgItems(args["pluginId"])
      pushArgItems(args["plugins"])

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
        error: `Unsupported action '${action}'. Use 'list', 'create', 'delete', 'enable', 'disable', 'reset_defaults', or 'disable_all'.`
      })
    }
  }

  return {
    name: ON_DEMAND_PLUGIN_TOOL_NAME,
    origin: "builtin",
    description:
      "Inspect, create/define, delete, enable, disable, or reset Psionic Code plugins in the user's trust ledger. Use action='list' to see plugins; action='create' with name + description + instructions/skills/commands/agents to define, install, and enable a new local plugin directly from chat; action='delete' to uninstall a user-defined plugin; action='enable'/'disable' with pluginIds; action='reset_defaults'; or action='disable_all'.",
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: (input) => {
      const parsed = parseRawArgs(input as string | Record<string, unknown> | undefined)
      return typeof parsed["action"] === "string" && parsed["action"].trim().toLowerCase() === "list"
    },
    isConcurrencySafe: (input) => {
      const parsed = parseRawArgs(input as string | Record<string, unknown> | undefined)
      return typeof parsed["action"] === "string" && parsed["action"].trim().toLowerCase() === "list"
    },
    isDestructive: (input) => {
      const parsed = parseRawArgs(input as string | Record<string, unknown> | undefined)
      const act = typeof parsed["action"] === "string" ? parsed["action"].trim().toLowerCase() : ""
      return act === "delete" || act === "remove" || act === "uninstall"
    },
    summarizeArgs: (rawArgs) => {
      const parsed = parseRawArgs(rawArgs)
      const act = typeof parsed["action"] === "string" ? parsed["action"].trim() : "list"
      if (act === "create" || act === "define" || act === "delete" || act === "remove" || act === "uninstall") {
        const nm =
          typeof parsed["name"] === "string" && parsed["name"].trim().length > 0
            ? parsed["name"].trim()
            : typeof parsed["pluginId"] === "string" && parsed["pluginId"].trim().length > 0
              ? parsed["pluginId"].trim()
              : ""
        return nm ? `plugins: ${act} ${nm}` : `plugins: ${act}`
      }
      const ids = Array.isArray(parsed["pluginIds"])
        ? parsed["pluginIds"].filter((x): x is string => typeof x === "string")
        : Array.isArray(parsed["plugins"])
          ? parsed["plugins"].filter((x): x is string => typeof x === "string")
          : typeof parsed["pluginId"] === "string"
            ? [parsed["pluginId"]]
            : typeof parsed["pluginIds"] === "string"
              ? [parsed["pluginIds"]]
              : []
      return ids.length > 0 ? `plugins: ${act} ${ids.join(", ")}` : `plugins: ${act}`
    },
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "create", "delete", "enable", "disable", "reset_defaults", "disable_all"],
          description:
            "Operation: 'list' (show all plugins), 'create' (define, install, and enable a new local plugin), 'delete' (uninstall a user-defined plugin), 'enable'/'disable' (toggle plugins), 'reset_defaults', or 'disable_all' (Bare mode)."
        },
        pluginIds: {
          type: "array",
          items: { type: "string" },
          description:
            "Plugin IDs or short names to enable/disable (e.g. ['psionic/core-filesystem', 'psionic/core-shell'] or ['filesystem', 'bash'])."
        },
        pluginId: {
          type: "string",
          description: "Single plugin ID (e.g. 'local/quick-review') for create/delete/enable/disable."
        },
        name: {
          type: "string",
          description:
            "For action='create': plugin slug or '<namespace>/<slug>' (defaults to 'local/<slug>', e.g. 'quick-review')."
        },
        description: {
          type: "string",
          description: "For action='create': concise summary of what the plugin does."
        },
        instructions: {
          type: "string",
          description:
            "For action='create': markdown instructions/rules for the plugin's default skill (SKILL.md)."
        },
        skills: {
          type: "array",
          description: "For action='create': optional skills ({ name?, description?, content }) to bundle.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              content: { type: "string" }
            },
            required: ["content"]
          }
        },
        commands: {
          type: "array",
          description:
            "For action='create': optional custom slash commands ({ name, description?, prompt }) invoked as /<name>.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              prompt: { type: "string" }
            },
            required: ["name", "prompt"]
          }
        },
        agents: {
          type: "array",
          description:
            "For action='create': optional custom subagent profiles ({ name, description?, prompt }).",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              prompt: { type: "string" }
            },
            required: ["name", "prompt"]
          }
        },
        enable: {
          type: "boolean",
          description: "For action='create': whether to enable the new plugin immediately (default: true)."
        }
      },
      required: ["action"],
      additionalProperties: false
    },
    executeRaw: (rawArgs) => Effect.sync(() => runAction(rawArgs))
  }
}
