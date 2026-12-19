// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 MCP harness collision deduplicator & unified skill scanner #14345).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  discoverAllSkills,
  type DiscoverSkillsOptions,
  type DiscoveredSkillEntry
} from "../skills/index.ts"
import type { ManagedMcpServerRecord } from "./mcpTypes.ts"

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

/**
 * Uniformly discovers `SKILL.md` skills (and `agents/openai.yaml` sidecars)
 * across cross-harness workspace ancestors, admin roots, and global home (`~`),
 * delegating directly to the shared `@openagentsinc/agent/skills` core.
 */
export function discoverUnifiedWorkspaceSkills(
  cwd: string,
  opts?: DiscoverSkillsOptions
): ReadonlyArray<DiscoveredSkillEntry> {
  return discoverAllSkills(cwd, opts)
}
