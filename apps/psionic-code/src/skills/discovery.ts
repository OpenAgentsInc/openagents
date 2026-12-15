/**
 * Layer 3 — Unified Skills (`SKILL.md`) and custom Markdown slash commands loader.
 *
 * Reuses `@openagentsinc/agent/mcp/harnessCollisionAndSkills.ts` (`discoverUnifiedWorkspaceSkills`)
 * for `.agents/skills`, `.claude/skills`, and `.opencode/skills`, plus custom `.md` commands in
 * `.agents/commands`, `.claude/commands`, and `.opencode/commands`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { discoverUnifiedWorkspaceSkills } from "@openagentsinc/agent/mcp/harnessCollisionAndSkills.ts"
import type { DiscoveredSkillEntry } from "@openagentsinc/agent/mcp/mcpTypes.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"

export type { DiscoveredSkillEntry }

const COMMAND_SUBDIRS = [
  path.join(".agents", "commands"),
  path.join(".claude", "commands"),
  path.join(".opencode", "commands")
] as const

const MAX_SKILL_BODY_CHARS = 12_000

export interface DiscoveredCustomCommand {
  readonly name: string
  readonly description: string
  readonly filePath: string
  readonly scope: "workspace" | "global"
}

const SkillToolArgsJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.NonEmptyString
  })
)

export function discoverCustomSlashCommands(
  cwd: string,
  options: { readonly homeDir?: string | undefined } = {}
): ReadonlyArray<DiscoveredCustomCommand> {
  const results: Array<DiscoveredCustomCommand> = []
  const seen = new Set<string>()

  const scan = (baseDir: string, scope: "workspace" | "global"): void => {
    for (const relSub of COMMAND_SUBDIRS) {
      const root = path.join(baseDir, relSub)
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue
        const cmdName = entry.name.slice(0, -3).trim().toLowerCase()
        if (cmdName.length === 0 || seen.has(cmdName)) continue
        const fullPath = path.join(root, entry.name)
        try {
          const content = fs.readFileSync(fullPath, "utf8").trim()
          const firstLine =
            content
              .split("\n")
              .map((l) => l.replace(/^#+\s*/, "").trim())
              .find((l) => l.length > 0 && !l.startsWith("---")) ?? `Run custom command /${cmdName}`
          seen.add(cmdName)
          results.push({
            name: cmdName,
            description: firstLine.slice(0, 72),
            filePath: fullPath,
            scope
          })
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  if (cwd.trim().length > 0) scan(path.resolve(cwd), "workspace")
  const home = options.homeDir ?? os.homedir()
  if (home && path.resolve(home) !== path.resolve(cwd)) {
    scan(path.resolve(home), "global")
  }
  return results
}

export function discoverAllSkills(
  cwd: string,
  options: { readonly homeDir?: string | undefined } = {}
): ReadonlyArray<DiscoveredSkillEntry> {
  return discoverUnifiedWorkspaceSkills(cwd, { homeDir: options.homeDir ?? os.homedir() })
}

export function expandCustomCommandPrompt(
  command: DiscoveredCustomCommand,
  rawArgs: string
): string | undefined {
  try {
    const raw = fs.readFileSync(command.filePath, "utf8").trim()
    if (raw.length === 0) return undefined
    if (raw.includes("$ARGUMENTS")) {
      return raw.replaceAll("$ARGUMENTS", rawArgs.trim())
    }
    return rawArgs.trim().length > 0 ? `${raw}\n\nUser arguments: ${rawArgs.trim()}` : raw
  } catch {
    return undefined
  }
}

export function expandSkillPrompt(
  skill: DiscoveredSkillEntry,
  rawArgs: string
): string | undefined {
  try {
    const body = fs.readFileSync(skill.skillPath, "utf8").trim()
    if (body.length === 0) return undefined
    const clipped =
      body.length > MAX_SKILL_BODY_CHARS
        ? `${body.slice(0, MAX_SKILL_BODY_CHARS)}\n…[truncated skill instructions]`
        : body
    const taskPart =
      rawArgs.trim().length > 0
        ? `User request: ${rawArgs.trim()}`
        : `Follow the '${skill.name}' skill instructions for the current workspace.`
    return `<skill name="${skill.name}" path="${skill.skillPath}">\n${clipped}\n</skill>\n\n${taskPart}`
  } catch {
    return undefined
  }
}

export function createSkillTool(skills: ReadonlyArray<DiscoveredSkillEntry>): WorkspaceTool {
  const byName = new Map(skills.map((s) => [s.name.toLowerCase(), s]))
  const listSummary =
    skills.length > 0
      ? skills
          .slice(0, 16)
          .map((s) => s.name)
          .join(", ")
      : "none"

  return {
    name: "skill",
    description: `Load full SKILL.md instructions for a discovered workspace or global skill. Discovered skills: ${listSummary}.`,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Exact name of the skill to load (see /skills)."
        }
      },
      required: ["name"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => skills.length > 0,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(SkillToolArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.name : ""
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(SkillToolArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid skill name",
            content: "Invalid `skill` arguments. Expected `{ name: string }`."
          }
        }
        const hit = byName.get(decoded.value.name.trim().toLowerCase())
        if (!hit) {
          return {
            ok: false,
            preview: "skill not found",
            content: `Skill '${decoded.value.name}' not found. Available: ${listSummary}.`
          }
        }
        try {
          const body = fs.readFileSync(hit.skillPath, "utf8").trim()
          const clipped =
            body.length > MAX_SKILL_BODY_CHARS
              ? `${body.slice(0, MAX_SKILL_BODY_CHARS)}\n…[truncated]`
              : body
          return {
            ok: true,
            preview: `${clipped.split("\n").length} lines`,
            content: `<skill name="${hit.name}" path="${hit.skillPath}">\n${clipped}\n</skill>`
          }
        } catch (err) {
          return {
            ok: false,
            preview: "read failed",
            content: `Failed to read ${hit.skillPath}: ${err instanceof Error ? err.message : String(err)}`
          }
        }
      })
  }
}

export function buildDynamicSlashDescriptors(
  skills: ReadonlyArray<DiscoveredSkillEntry>,
  commands: ReadonlyArray<DiscoveredCustomCommand>
): ReadonlyArray<SlashCommandDescriptor> {
  const out: Array<SlashCommandDescriptor> = []
  const seen = new Set<string>()
  for (const cmd of commands) {
    seen.add(cmd.name)
    out.push({
      name: cmd.name,
      argsHint: "[args]",
      description: `[cmd] ${cmd.description}`
    })
  }
  for (const skill of skills) {
    const key = skill.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      name: key,
      argsHint: "[prompt]",
      description: `[skill] ${skill.description || skill.name}`
    })
  }
  return out
}

export function formatSkillsAndCommandsList(
  skills: ReadonlyArray<DiscoveredSkillEntry>,
  commands: ReadonlyArray<DiscoveredCustomCommand>
): string {
  const lines: Array<string> = []
  if (skills.length === 0 && commands.length === 0) {
    return "No skills or custom commands discovered in .agents/{skills,commands}, .claude/{skills,commands}, or .opencode/{skills,commands}."
  }
  if (skills.length > 0) {
    lines.push(`Skills (${skills.length}):`)
    for (const s of skills) {
      const desc = s.description ? ` — ${s.description.slice(0, 72)}` : ""
      lines.push(`  /${s.name} [${s.scope} · ${s.sourceDir}]${desc}`)
    }
  }
  if (commands.length > 0) {
    if (lines.length > 0) lines.push("")
    lines.push(`Custom commands (${commands.length}):`)
    for (const c of commands) {
      lines.push(`  /${c.name} [${c.scope}] — ${c.description}`)
    }
  }
  lines.push("")
  lines.push("Invoke any skill or command directly with `/<name> [args]`.")
  return lines.join("\n")
}
