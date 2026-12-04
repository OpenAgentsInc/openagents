// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 MCP harness collision deduplicator & unified skill scanner #14345).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { DiscoveredSkillEntry, ManagedMcpServerRecord } from "./mcpTypes.ts"

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

/**
 * Reads native MCP server names configured directly inside an external harness's
 * own config files so `SessionMcpHost` skips colliding server names and never
 * double-registers tools inside Antigravity (`~/.gemini/config/mcp_config.json`)
 * or Claude (`~/.claude.json`).
 */
export function readNativeHarnessMcpNames(
  harness: "antigravity" | "claude",
  opts?: {
    readonly homeDir?: string | undefined
    readonly geminiHome?: string | undefined
  }
): ReadonlySet<string> {
  const home = opts?.homeDir ?? os.homedir()
  const geminiHome = opts?.geminiHome ?? path.join(home, ".gemini")
  const found = new Set<string>()

  const collectFromJsonFile = (filePath: string) => {
    try {
      if (!fs.existsSync(filePath)) return
      const parsed = asObj(JSON.parse(fs.readFileSync(filePath, "utf8")))
      if (!parsed) return
      const mcpServers = asObj(parsed["mcpServers"])
      if (mcpServers) {
        for (const key of Object.keys(mcpServers)) {
          const clean = key.trim().toLowerCase()
          if (clean) found.add(clean)
        }
      }
    } catch {
      // Ignore missing or malformed user config files
    }
  }

  if (harness === "antigravity") {
    collectFromJsonFile(path.join(geminiHome, "config", "mcp_config.json"))
    collectFromJsonFile(path.join(geminiHome, "antigravity-cli", "settings.json"))
    collectFromJsonFile(path.join(geminiHome, "settings.json"))
  } else {
    collectFromJsonFile(path.join(home, ".claude.json"))
    collectFromJsonFile(path.join(home, ".claude", "settings.json"))
  }

  return found
}

/**
 * Filters managed MCP servers to those enabled globally, not excluded for `repoRoot`,
 * and not colliding with the target harness's native MCP server names.
 */
export function filterEffectiveMcpServersForHarness(opts: {
  readonly servers: ReadonlyArray<ManagedMcpServerRecord>
  readonly repoRoot?: string | undefined
  readonly excludedServerIdsForRepo?: ReadonlySet<string> | undefined
  readonly nativeHarnessMcpNames?: ReadonlySet<string> | undefined
}): ReadonlyArray<ManagedMcpServerRecord> {
  const excluded = opts.excludedServerIdsForRepo ?? new Set<string>()
  const nativeNames = opts.nativeHarnessMcpNames ?? new Set<string>()

  return opts.servers.filter((srv) => {
    if (!srv.enabled) return false
    if (excluded.has(srv.id)) return false
    if (nativeNames.has(srv.name.trim().toLowerCase())) return false
    return true
  })
}

const SKILL_SUBDIRS = [
  ".agents/skills",
  ".claude/skills",
  ".opencode/skills"
] as const

const parseSkillFrontmatter = (rawMarkdown: string, fallbackName: string): {
  readonly name: string
  readonly description: string
} => {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rawMarkdown)
  if (!fmMatch) {
    return { name: fallbackName, description: "" }
  }
  const fm = fmMatch[1]!
  const nameMatch = /^name:\s*(.+)$/m.exec(fm)
  const descMatch = /^description:\s*(.+)$/m.exec(fm)
  const cleanVal = (s: string | undefined): string =>
    (s ?? "").trim().replace(/^["']|["']$/g, "").trim()
  return {
    name: cleanVal(nameMatch?.[1]) || fallbackName,
    description: cleanVal(descMatch?.[1])
  }
}

/**
 * Uniformly discovers `SKILL.md` skills across `.agents/skills`, `.claude/skills`,
 * and `.opencode/skills` in both the active workspace (`cwd`) and global home (`~`),
 * deduplicating workspace-first by skill name.
 */
export function discoverUnifiedWorkspaceSkills(
  cwd: string,
  opts?: { readonly homeDir?: string | undefined }
): ReadonlyArray<DiscoveredSkillEntry> {
  const home = opts?.homeDir
  const results: Array<DiscoveredSkillEntry> = []
  const seenNames = new Set<string>()

  const scanBase = (baseDir: string, scope: "workspace" | "global") => {
    for (const relSub of SKILL_SUBDIRS) {
      const fullSkillsRoot = path.join(baseDir, relSub)
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(fullSkillsRoot, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
        const skillMdPath = path.join(fullSkillsRoot, entry.name, "SKILL.md")
        try {
          if (!fs.existsSync(skillMdPath)) continue
          const content = fs.readFileSync(skillMdPath, "utf8")
          const parsed = parseSkillFrontmatter(content, entry.name)
          const key = parsed.name.toLowerCase()
          if (seenNames.has(key)) continue
          seenNames.add(key)
          results.push({
            name: parsed.name,
            description: parsed.description,
            skillPath: skillMdPath,
            scope,
            sourceDir: relSub
          })
        } catch {
          // Skip unreadable skill files
        }
      }
    }
  }

  if (cwd && cwd.trim().length > 0) {
    scanBase(path.resolve(cwd), "workspace")
  }
  if (home && home.trim().length > 0 && path.resolve(home) !== path.resolve(cwd || "")) {
    scanBase(path.resolve(home), "global")
  }

  return results
}
