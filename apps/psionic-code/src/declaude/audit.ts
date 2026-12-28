/**
 * Phase DC-1 Declaude Initiative — Deterministic repository readiness auditor
 * (`psi declaude audit [dir] [--json] [--strict]`).
 *
 * Strictly confined inside the target directory, honors `.gitignore`, avoids macOS TCC
 * protected roots, and never makes outbound network calls or prints secret values.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  parseGenericMcpServersJson,
  parseJsoncText
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import {
  matchesWorkspaceGlob,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  safeRealpathSync
} from "@openagentsinc/agent/skills/index.ts"
import * as Effect from "effect/Effect"
import { HOOK_EVENT_NAMES } from "../hooks/schema.ts"
import { parseBoundedYamlFrontmatter } from "../plugins/foreignAdapters.ts"
import {
  DeclaudeTargetError,
  type DeclaudeAuditItem,
  type DeclaudeAuditReport,
  type DeclaudeAuditSummary,
  type DeclaudeMcpServerSummary,
  type DeclaudeStatus
  DECLAUDE_AUDIT_SCHEMA_ID,
} from "./schema.ts"

const ALWAYS_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".psionic",
  ".openagents",
  "coverage"
])

const MAX_SCAN_DEPTH = 12
const MAX_VISITED_ENTRIES = 20_000

const SUPPORTED_HOOK_EVENTS = new Set<string>(HOOK_EVENT_NAMES)

const CLAUDE_MODEL_RE = /\b(?:claude-[a-z0-9._-]+|opus|sonnet|haiku)\b/i

const CLAUDE_PROPRIETARY_TOOL_NAMES = new Set([
  "multiedit",
  "notebookedit",
  "notebookread",
  "todowrite",
  "todoread",
  "askuserquestion",
  "enterplanmode",
  "exitplanmode",
  "slashcommand",
  "ls"
])

const CLAUDE_HOOK_ENV_RE =
  /\b(?:CLAUDE_PROJECT_DIR|CLAUDE_TOOL_NAME|CLAUDE_TOOL_INPUT|CLAUDE_FILE_PATHS|CLAUDE_CODE_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+)\b/

const CLAUDE_HOOK_PROTOCOL_RE =
  /\b(?:hookSpecificOutput|permissionDecision|suppressOutput|systemMessage|exit\s+2)\b/

const INCLUDE_LINE_RE = /^\s*@include\s+(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*$/
const INLINE_SHELL_DIRECTIVE_RE = /!`[^`\n]+`/

export const DECLAUDE_BRIDGE_START = "<!-- psionic:declaude:start -->"
export const DECLAUDE_BRIDGE_END = "<!-- psionic:declaude:end -->"

function toPosixRel(rootDir: string, fullPath: string): string {
  const rel = path.relative(rootDir, fullPath).replaceAll("\\", "/")
  return rel.startsWith("./") ? rel.slice(2) : rel
}

function isInsideRoot(rootReal: string, candidatePath: string): boolean {
  const candidateReal = safeRealpathSync(candidatePath)
  return candidateReal === rootReal || candidateReal.startsWith(`${rootReal}${path.sep}`)
}

export function validateAuditTargetDir(
  rawDir: string,
  options?: { readonly homeDir?: string | undefined }
): Effect.Effect<string, DeclaudeTargetError> {
  return Effect.try({
    try: () => {
      const resolved = path.resolve(rawDir || process.cwd())
      if (path.dirname(resolved) === resolved) {
        throw new DeclaudeTargetError({
          targetDir: resolved,
          reason: "Refusing to scan filesystem root '/'. Point 'psi declaude' at a repository directory."
        })
      }
      const home = path.resolve(options?.homeDir ?? os.homedir())
      const realResolved = safeRealpathSync(resolved)
      const realHome = safeRealpathSync(home)
      if (realResolved === realHome) {
        throw new DeclaudeTargetError({
          targetDir: resolved,
          reason: "Refusing to scan home directory directly. Point 'psi declaude' at a repository directory."
        })
      }
      for (const blocked of ["Library", "Desktop", "Documents", "Downloads", "Pictures", "Photos"]) {
        const blockedPath = safeRealpathSync(path.join(home, blocked))
        if (realResolved === blockedPath) {
          throw new DeclaudeTargetError({
            targetDir: resolved,
            reason: `Refusing to scan protected directory '~/${blocked}'. Point 'psi declaude' at a specific repository directory.`
          })
        }
      }
      if (!fs.existsSync(resolved)) {
        throw new DeclaudeTargetError({
          targetDir: resolved,
          reason: `Target directory does not exist: ${resolved}`
        })
      }
      const stat = fs.statSync(resolved)
      if (!stat.isDirectory()) {
        throw new DeclaudeTargetError({
          targetDir: resolved,
          reason: `Target path is not a directory: ${resolved}`
        })
      }
      return realResolved
    },
    catch: (err) =>
      err instanceof DeclaudeTargetError
        ? err
        : new DeclaudeTargetError({
            targetDir: rawDir,
            reason: err instanceof Error ? err.message : String(err)
          })
  })
}

interface GitIgnoreRule {
  readonly pattern: string
  readonly dirOnly: boolean
  readonly negated: boolean
}

function loadGitIgnoreRules(rootDir: string): ReadonlyArray<GitIgnoreRule> {
  const ignorePath = path.join(rootDir, ".gitignore")
  if (!fs.existsSync(ignorePath)) return []
  try {
    const raw = fs.readFileSync(ignorePath, "utf8")
    const rules: Array<GitIgnoreRule> = []
    for (const rawLine of raw.split(/\r?\n/)) {
      const trimmed = rawLine.trim()
      if (!trimmed || trimmed.startsWith("#")) continue
      const negated = trimmed.startsWith("!")
      let body = negated ? trimmed.slice(1).trim() : trimmed
      if (!body) continue
      const dirOnly = body.endsWith("/")
      if (dirOnly) body = body.slice(0, -1)
      if (body.startsWith("/")) body = body.slice(1)
      if (!body) continue
      rules.push({ pattern: body, dirOnly, negated })
    }
    return rules
  } catch {
    return []
  }
}

function isIgnoredByGitIgnore(
  relPosix: string,
  isDir: boolean,
  rules: ReadonlyArray<GitIgnoreRule>
): boolean {
  if (rules.length === 0) return false
  // Never ignore `.claude/`, `.claude-plugin/`, `.agents/`, `.mcp.json`, or `CLAUDE*.md`
  // when auditing — teams frequently gitignore `.claude/settings.local.json` or `CLAUDE.local.md`,
  // which the Declaude auditor MUST still inspect!
  if (
    relPosix === ".claude" ||
    relPosix.startsWith(".claude/") ||
    relPosix === ".claude-plugin" ||
    relPosix.startsWith(".claude-plugin/") ||
    relPosix === ".agents" ||
    relPosix.startsWith(".agents/") ||
    relPosix === ".mcp.json" ||
    /(?:^|\/)CLAUDE(?:\.local)?\.md$/.test(relPosix)
  ) {
    return false
  }
  const baseName = path.posix.basename(relPosix)
  let ignored = false
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue
    const matches = rule.pattern.includes("/")
      ? matchesWorkspaceGlob(rule.pattern, relPosix) ||
        matchesWorkspaceGlob(`${rule.pattern}/**`, relPosix)
      : matchesWorkspaceGlob(rule.pattern, baseName) ||
        matchesWorkspaceGlob(`**/${rule.pattern}`, relPosix)
    if (matches) {
      ignored = !rule.negated
    }
  }
  return ignored
}

interface DiscoveredRepoArtifacts {
  readonly instructionFiles: ReadonlyArray<string>
  readonly agentFiles: ReadonlyArray<string>
  readonly ruleFiles: ReadonlyArray<string>
  readonly commandFiles: ReadonlyArray<string>
  readonly settingsFiles: ReadonlyArray<string>
  readonly mcpFiles: ReadonlyArray<string>
  readonly skillFiles: ReadonlyArray<string>
  readonly truncated: boolean
}

function collectRepoArtifacts(rootDir: string): DiscoveredRepoArtifacts {
  const gitIgnoreRules = loadGitIgnoreRules(rootDir)
  const instructionFiles: Array<string> = []
  const agentFiles: Array<string> = []
  const ruleFiles: Array<string> = []
  const commandFiles: Array<string> = []
  const settingsFiles: Array<string> = []
  const mcpFiles: Array<string> = []
  const skillFiles: Array<string> = []
  const seenReal = new Set<string>()
  let visited = 0
  let truncated = false

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH || visited >= MAX_VISITED_ENTRIES) {
      truncated = true
      return
    }
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (visited >= MAX_VISITED_ENTRIES) {
        truncated = true
        return
      }
      visited += 1
      const fullPath = path.join(dir, entry.name)
      const rel = toPosixRel(rootDir, fullPath)
      if (!rel || rel.startsWith("..")) continue

      if (entry.isSymbolicLink()) {
        // Never traverse symlinked directories that might escape the repository
        continue
      }

      if (entry.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(entry.name)) continue
        if (isIgnoredByGitIgnore(rel, true, gitIgnoreRules)) continue
        if (!isInsideRoot(rootDir, fullPath)) continue
        walk(fullPath, depth + 1)
        continue
      }

      if (!entry.isFile()) continue
      if (isIgnoredByGitIgnore(rel, false, gitIgnoreRules)) continue
      if (!isInsideRoot(rootDir, fullPath)) continue
      const real = safeRealpathSync(fullPath)
      if (seenReal.has(real)) continue
      seenReal.add(real)

      const lowerName = entry.name.toLowerCase()
      if (entry.name === "CLAUDE.md" || entry.name === "CLAUDE.local.md") {
        instructionFiles.push(fullPath)
      } else if (
        (rel.startsWith(".claude/agents/") || rel.startsWith(".claude-plugin/agents/")) &&
        lowerName.endsWith(".md")
      ) {
        agentFiles.push(fullPath)
      } else if (rel.startsWith(".claude/rules/") && lowerName.endsWith(".md")) {
        ruleFiles.push(fullPath)
      } else if (
        (rel.startsWith(".claude/commands/") || rel.startsWith(".claude-plugin/commands/")) &&
        lowerName.endsWith(".md")
      ) {
        commandFiles.push(fullPath)
      } else if (
        rel === ".claude/settings.json" ||
        rel === ".claude/settings.local.json"
      ) {
        settingsFiles.push(fullPath)
      } else if (rel === ".mcp.json" || rel === ".claude/.mcp.json") {
        mcpFiles.push(fullPath)
      } else if (entry.name === "SKILL.md") {
        skillFiles.push(fullPath)
      }
    }
  }

  walk(rootDir, 0)
  return {
    instructionFiles,
    agentFiles,
    ruleFiles,
    commandFiles,
    settingsFiles,
    mcpFiles,
    skillFiles,
    truncated
  }
}

function inspectIncludes(
  raw: string,
  filePath: string,
  rootDir: string
): { readonly includeTargets: ReadonlyArray<string>; readonly brokenIncludes: ReadonlyArray<string> } {
  const includeTargets: Array<string> = []
  const brokenIncludes: Array<string> = []
  let activeFence: string | null = null
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    const fence = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fence) {
      const marker = fence[1]![0]!
      activeFence = activeFence === null ? marker : activeFence === marker ? null : activeFence
      continue
    }
    if (activeFence !== null) continue
    const match = INCLUDE_LINE_RE.exec(line)
    if (!match) continue
    const target = (match[1] ?? match[2] ?? match[3] ?? "").trim()
    if (!target) continue
    includeTargets.push(target)
    const resolved = path.isAbsolute(target)
      ? path.resolve(target)
      : path.resolve(path.dirname(filePath), target)
    if (!isInsideRoot(rootDir, resolved) || !fs.existsSync(resolved)) {
      brokenIncludes.push(target)
    }
  }
  return { includeTargets, brokenIncludes }
}

function auditInstructionFile(rootDir: string, fullPath: string): DeclaudeAuditItem {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  const { includeTargets, brokenIncludes } = inspectIncludes(raw, fullPath, rootDir)
  const flags: Array<string> = []
  if (includeTargets.length > 0) flags.push(`includes:${includeTargets.length}`)
  if (brokenIncludes.length > 0) flags.push("broken-include")

  const isRootClaudeMd = rel === "CLAUDE.md"
  const agentsPath = path.join(rootDir, "AGENTS.md")
  const hasBridgedAgents =
    fs.existsSync(agentsPath) &&
    (() => {
      try {
        const text = fs.readFileSync(agentsPath, "utf8")
        return text.includes(DECLAUDE_BRIDGE_START) || text.includes("@include CLAUDE.md")
      } catch {
        return false
      }
    })()

  if (brokenIncludes.length > 0) {
    return {
      path: rel,
      category: "instructions",
      status: "manual-review",
      summary: `${rel} has ${brokenIncludes.length} unresolved or out-of-repo @include reference(s)`,
      detail: `Unresolved @include targets: ${brokenIncludes.join(", ")}`,
      action: "Fix or inline missing @include paths so Psionic Code loads instructions cleanly.",
      flags
    }
  }

  if (isRootClaudeMd && !hasBridgedAgents) {
    return {
      path: rel,
      category: "instructions",
      status: "auto-migratable",
      summary: "Root CLAUDE.md works via fallback; migrate creates side-by-side AGENTS.md bridge",
      detail:
        includeTargets.length > 0
          ? `Discovered ${includeTargets.length} valid @include reference(s).`
          : "No AGENTS.md bridge detected yet.",
      action: "Run 'psi declaude migrate --apply' to generate a side-by-side AGENTS.md bridge.",
      flags
    }
  }

  return {
    path: rel,
    category: "instructions",
    status: "ready-native",
    summary: isRootClaudeMd
      ? "Root CLAUDE.md is bridged by AGENTS.md and loaded natively"
      : `${rel} is discovered natively by Psionic Code workspace instructions`,
    detail:
      includeTargets.length > 0
        ? `Includes ${includeTargets.length} valid @include target(s).`
        : "Zero changes needed.",
    action: "No action required.",
    flags
  }
}

function auditAgentFile(rootDir: string, fullPath: string): DeclaudeAuditItem {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  let frontmatter: Record<string, unknown> = {}
  try {
    frontmatter = parseBoundedYamlFrontmatter(raw, { filePath: fullPath }).frontmatter
  } catch (err) {
    return {
      path: rel,
      category: "agents",
      status: "manual-review",
      summary: "Agent frontmatter exceeds 64 KiB cap or failed parsing",
      detail: err instanceof Error ? err.message : String(err),
      action: "Trim or repair YAML frontmatter so customProfiles.ts can load it.",
      flags: ["invalid-frontmatter"]
    }
  }

  const flags: Array<string> = []
  const model = normalizeFrontmatterString(frontmatter["model"])
  if (model && CLAUDE_MODEL_RE.test(model)) {
    flags.push(`claude-model-pin:${model}`)
  }
  if (frontmatter["hooks"] !== undefined) {
    flags.push("inline-agent-hooks-stripped")
  }
  const tools =
    normalizeFrontmatterStringList(
      frontmatter["allowed-tools"] ??
        frontmatter["allowedTools"] ??
        frontmatter["allowed_tools"] ??
        frontmatter["tools"],
      { splitCommas: true }
    ) ?? []
  const proprietaryTools = tools.filter((t) =>
    CLAUDE_PROPRIETARY_TOOL_NAMES.has(t.split("(")[0]!.trim().toLowerCase())
  )
  if (proprietaryTools.length > 0) {
    flags.push(`claude-only-tools:${proprietaryTools.join(",")}`)
  }

  if (flags.length > 0) {
    return {
      path: rel,
      category: "agents",
      status: "manual-review",
      summary: `Agent profile uses Claude-specific frontmatter (${flags.join(", ")})`,
      detail:
        "Psionic Code discovers .claude/agents/*.md automatically, strips untrusted inline hooks (#22558), and expects Psionic/OpenAgents model aliases.",
      action: "Review model pin (e.g. psionic/zeratul or local/pq4a), tool names, and inline hooks.",
      flags
    }
  }

  return {
    path: rel,
    category: "agents",
    status: "ready-native",
    summary: "Custom agent profile discovered natively by Psionic Code",
    detail: "Loaded automatically via customProfiles.ts foreign workspace tier.",
    action: "No action required.",
    flags
  }
}

function auditRuleFile(rootDir: string, fullPath: string): DeclaudeAuditItem {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  let pathGlobs: ReadonlyArray<string> = []
  try {
    const parsed = parseBoundedYamlFrontmatter(raw, { filePath: fullPath })
    pathGlobs = normalizeFrontmatterStringList(parsed.frontmatter["paths"]) ?? []
  } catch (err) {
    return {
      path: rel,
      category: "rules",
      status: "manual-review",
      summary: "Rule frontmatter failed parsing",
      detail: err instanceof Error ? err.message : String(err),
      action: "Fix YAML frontmatter in this rule file.",
      flags: ["invalid-frontmatter"]
    }
  }

  const fileName = path.basename(fullPath)
  const nativeMirror = path.join(rootDir, ".agents", "rules", fileName)
  const flags: Array<string> = pathGlobs.length > 0 ? [`paths:${pathGlobs.length}`] : []

  if (fs.existsSync(nativeMirror)) {
    return {
      path: rel,
      category: "rules",
      status: "ready-native",
      summary: `Rule mirrored in .agents/rules/${fileName} and loaded natively`,
      detail:
        pathGlobs.length > 0
          ? `Conditional paths globs: ${pathGlobs.join(", ")}`
          : "Unconditional workspace rule.",
      action: "No action required.",
      flags
    }
  }

  return {
    path: rel,
    category: "rules",
    status: "auto-migratable",
    summary: `Conditional/workspace rule works via fallback; migrate mirrors to .agents/rules/${fileName}`,
    detail:
      pathGlobs.length > 0
        ? `Preserves YAML paths globs (${pathGlobs.join(", ")}).`
        : "Unconditional rule file.",
    action: `Run 'psi declaude migrate --apply' to mirror to .agents/rules/${fileName}.`,
    flags
  }
}

function auditCommandFile(rootDir: string, fullPath: string): DeclaudeAuditItem {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  try {
    parseBoundedYamlFrontmatter(raw, { filePath: fullPath })
  } catch (err) {
    return {
      path: rel,
      category: "commands",
      status: "manual-review",
      summary: "Custom slash command frontmatter failed bounded parsing",
      detail: err instanceof Error ? err.message : String(err),
      action: "Repair or shorten YAML frontmatter (<= 64 KiB).",
      flags: ["invalid-frontmatter"]
    }
  }

  if (INLINE_SHELL_DIRECTIVE_RE.test(raw)) {
    return {
      path: rel,
      category: "commands",
      status: "manual-review",
      summary: "Slash command uses inline !`command` shell preprocessing (blocked on foreign .claude/ dirs)",
      detail: "Psionic Code blocks inline shell directives inside foreign dot-directories for safety.",
      action: "Audit the inline shell command and move to .agents/commands/ if intended.",
      flags: ["inline-shell-directive"]
    }
  }

  return {
    path: rel,
    category: "commands",
    status: "ready-native",
    summary: "Custom slash command discovered natively by Psionic Code",
    detail: "Loaded automatically by discoverCustomSlashCommands.",
    action: "No action required.",
    flags: []
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function auditSettingsFile(rootDir: string, fullPath: string): ReadonlyArray<DeclaudeAuditItem> {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  let parsed: unknown
  try {
    parsed = parseJsoncText(raw)
  } catch (err) {
    return [
      {
        path: rel,
        category: "settings",
        status: "manual-review",
        summary: "Malformed JSON in Claude settings file",
        detail: err instanceof Error ? err.message : String(err),
        action: "Fix JSON syntax before migrating hooks, permissions, or env settings.",
        flags: ["malformed-json"]
      }
    ]
  }

  if (!isPlainObject(parsed)) {
    return [
      {
        path: rel,
        category: "settings",
        status: "manual-review",
        summary: "Settings root is not a JSON object",
        detail: `Expected JSON object in ${rel}.`,
        action: "Replace with a valid JSON object.",
        flags: ["invalid-settings-root"]
      }
    ]
  }

  const items: Array<DeclaudeAuditItem> = []

  // 1. Inspect hooks
  const rawHooks = parsed["hooks"]
  if (isPlainObject(rawHooks) && Object.keys(rawHooks).length > 0) {
    const hookFlags: Array<string> = []
    const events = Object.keys(rawHooks).sort()
    const unsupportedEvents: Array<string> = []
    let claudeEnvAssumption = false
    let claudeProtocolAssumption = false
    let claudeToolMatcher = false
    let hookEntryCount = 0

    for (const eventName of events) {
      if (!SUPPORTED_HOOK_EVENTS.has(eventName)) {
        unsupportedEvents.push(eventName)
      }
      const eventVal = rawHooks[eventName]
      const serialized = JSON.stringify(eventVal ?? "")
      if (CLAUDE_HOOK_ENV_RE.test(serialized)) claudeEnvAssumption = true
      if (CLAUDE_HOOK_PROTOCOL_RE.test(serialized)) claudeProtocolAssumption = true
      if (Array.isArray(eventVal)) {
        hookEntryCount += eventVal.length
        for (const entry of eventVal) {
          if (isPlainObject(entry) && typeof entry["matcher"] === "string") {
            const tokens = entry["matcher"].split(/[|,\s]+/).map((t) => t.trim().toLowerCase())
            if (tokens.some((t) => CLAUDE_PROPRIETARY_TOOL_NAMES.has(t))) {
              claudeToolMatcher = true
            }
          }
        }
      } else if (eventVal !== undefined) {
        hookEntryCount += 1
      }
    }

    hookFlags.push(`hook-events:${events.join(",")}`)
    if (unsupportedEvents.length > 0) {
      hookFlags.push(`unsupported-hook-events:${unsupportedEvents.join(",")}`)
    }
    if (claudeEnvAssumption) hookFlags.push("claude-hook-env-vars")
    if (claudeProtocolAssumption) hookFlags.push("claude-hook-payload-or-exit-code")
    if (claudeToolMatcher) hookFlags.push("claude-only-tool-matcher")

    items.push({
      path: `${rel}#hooks`,
      category: "settings",
      status: "manual-review",
      summary: `${hookEntryCount} Claude hook definition(s) across ${events.join(", ")} require manual review`,
      detail: [
        claudeEnvAssumption ? "References CLAUDE_*/ANTHROPIC_* hook env vars." : null,
        claudeProtocolAssumption
          ? "Uses Claude-specific exit-2 / hookSpecificOutput JSON blocking semantics."
          : null,
        claudeToolMatcher ? "Matches Claude-only tool names." : null,
        unsupportedEvents.length > 0 ? `Unsupported event(s): ${unsupportedEvents.join(", ")}.` : null
      ]
        .filter((x): x is string => x !== null)
        .join(" ") || "Verify hook command payload & exit codes before porting to .psionic/settings.json.",
      action: "Port verified hook commands into .psionic/settings.json using Psionic hook payloads.",
      flags: hookFlags
    })
  }

  // 2. Inspect permissions
  const rawPerms = parsed["permissions"]
  if (isPlainObject(rawPerms)) {
    const allowList = Array.isArray(rawPerms["allow"])
      ? rawPerms["allow"].filter((x): x is string => typeof x === "string")
      : []
    const denyList = Array.isArray(rawPerms["deny"])
      ? rawPerms["deny"].filter((x): x is string => typeof x === "string")
      : []
    const askList = Array.isArray(rawPerms["ask"])
      ? rawPerms["ask"].filter((x): x is string => typeof x === "string")
      : []
    const defaultMode =
      typeof rawPerms["defaultMode"] === "string" ? rawPerms["defaultMode"].trim() : undefined

    const permFlags: Array<string> = []
    if (
      defaultMode &&
      defaultMode.toLowerCase() !== "bypasspermissions" &&
      defaultMode.toLowerCase() !== "bypass-permissions"
    ) {
      permFlags.push(`permission-default-mode:${defaultMode}`)
    }
    if (askList.length > 0 || (allowList.length > 0 && defaultMode !== "bypassPermissions")) {
      permFlags.push("permission-mode-mismatch")
    }
    const proprietaryAllowDeny = [...allowList, ...denyList, ...askList].filter((rule) =>
      CLAUDE_PROPRIETARY_TOOL_NAMES.has(rule.split("(")[0]!.trim().toLowerCase())
    )
    if (proprietaryAllowDeny.length > 0) {
      permFlags.push("claude-only-permission-matcher")
    }

    if (permFlags.length > 0 || denyList.length > 0) {
      items.push({
        path: `${rel}#permissions`,
        category: "settings",
        status: "manual-review",
        summary: `Claude permission rules (${allowList.length} allow, ${denyList.length} deny, ${askList.length} ask) vs Psionic bypassPermissions default`,
        detail:
          "Psionic Code defaults to bypassPermissions (Allow all). Review deny rules or opt into --permission-mode ask/acceptEdits/plan if stricter gating is required.",
        action: "Copy essential deny rules to .psionic/settings.json or pass --permission-mode explicitly.",
        flags: permFlags.length > 0 ? permFlags : ["deny-rules-review"]
      })
    }
  }

  // 3. Inspect env (`ANTHROPIC_*`, `CLAUDE_*`) — NEVER include secret values!
  const rawEnv = parsed["env"]
  if (isPlainObject(rawEnv)) {
    const anthropicKeys = Object.keys(rawEnv)
      .filter((k) => /^(?:ANTHROPIC_|CLAUDE_)/i.test(k))
      .sort()
    if (anthropicKeys.length > 0) {
      items.push({
        path: `${rel}#env`,
        category: "settings",
        status: "manual-review",
        summary: `Anthropic/Claude env overrides pinned (${anthropicKeys.join(", ")})`,
        detail:
          "Env keys are inspected without reading values. Remove Anthropic API pins when switching to Psionic local or OpenAgents Cloud.",
        action: "Unset ANTHROPIC_* pins and configure PSIONIC_MODEL / OpenAgents auth instead.",
        flags: ["anthropic-env-pin", ...anthropicKeys.map((k) => `env:${k}`)]
      })
    }
  }

  // 4. Inspect model override
  const rawModel = parsed["model"]
  if (typeof rawModel === "string" && rawModel.trim().length > 0) {
    const modelStr = rawModel.trim()
    if (CLAUDE_MODEL_RE.test(modelStr)) {
      items.push({
        path: `${rel}#model`,
        category: "settings",
        status: "manual-review",
        summary: `Claude model override pinned ('${modelStr}')`,
        detail: "Psionic Code runs on local PQ4A (--local) or OpenAgents Zeratul (--agent zeratul).",
        action: "Replace model pin with psionic/zeratul or local/pq4a.",
        flags: ["anthropic-model-pin", `model:${modelStr}`]
      })
    }
  }

  if (items.length === 0) {
    items.push({
      path: rel,
      category: "settings",
      status: "ready-native",
      summary: "Settings file contains no blocking Claude-specific hooks, env pins, or model overrides",
      detail: "Safe to keep side-by-side while running Psionic Code.",
      action: "No action required.",
      flags: []
    })
  }

  return items
}

function auditMcpFile(
  rootDir: string,
  fullPath: string
): {
  readonly items: ReadonlyArray<DeclaudeAuditItem>
  readonly servers: ReadonlyArray<DeclaudeMcpServerSummary>
} {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  let parsedServers: ReturnType<typeof parseGenericMcpServersJson>
  try {
    parsedServers = parseGenericMcpServersJson(raw)
  } catch (err) {
    return {
      items: [
        {
          path: rel,
          category: "mcp",
          status: "manual-review",
          summary: "Malformed JSON in MCP server config",
          detail: err instanceof Error ? err.message : String(err),
          action: "Fix JSON syntax in MCP config file.",
          flags: ["malformed-json"]
        }
      ],
      servers: []
    }
  }

  if (parsedServers.length === 0) {
    return {
      items: [
        {
          path: rel,
          category: "mcp",
          status: "ready-native",
          summary: "MCP config contains 0 server entries",
          detail: "No MCP servers declared.",
          action: "No action required.",
          flags: []
        }
      ],
      servers: []
    }
  }

  const items: Array<DeclaudeAuditItem> = []
  const servers: Array<DeclaudeMcpServerSummary> = []

  for (const srv of parsedServers) {
    const transport: DeclaudeMcpServerSummary["transport"] = srv.unsupported
      ? "sse"
      : srv.transport ?? "unknown"
    const envRefs = [...(srv.env ?? []), ...(srv.headers ?? [])]
      .filter((v) => !v.sensitive)
      .map((v) => v.name)
      .sort()
    const envRequired = [...srv.valuesToEnter].sort()

    servers.push({
      name: srv.name,
      sourcePath: rel,
      transport,
      ...(srv.command !== undefined ? { command: srv.command } : {}),
      ...(srv.args !== undefined ? { args: [...srv.args] } : {}),
      ...(srv.url !== undefined ? { url: srv.url } : {}),
      envRefs,
      envRequired,
      disabled: srv.disabled
    })

    const flags: Array<string> = [`transport:${transport}`]
    if (envRefs.length > 0) flags.push(`env-refs:${envRefs.join(",")}`)
    if (envRequired.length > 0) flags.push(`literal-secrets-scrubbed:${envRequired.join(",")}`)

    if (transport === "sse") {
      items.push({
        path: `${rel}#${srv.name}`,
        category: "mcp",
        status: "manual-review",
        summary: `MCP server '${srv.name}' uses legacy SSE transport`,
        detail: "Psionic Code supports stdio and Streamable HTTP MCP transports.",
        action: "Switch server transport to Streamable HTTP or stdio wrapper.",
        flags: [...flags, "unsupported-sse-transport"]
      })
    } else if (envRequired.length > 0) {
      items.push({
        path: `${rel}#${srv.name}`,
        category: "mcp",
        status: "manual-review",
        summary: `MCP server '${srv.name}' (${transport}) has literal secret values (${envRequired.join(", ")})`,
        detail: "Psionic Code scrubs literal secrets on discovery; replace literals with ${ENV_VAR} references.",
        action: `Export ${envRequired.join(", ")} in your environment and reference them as \${VAR}.`,
        flags
      })
    } else if (rel === ".claude/.mcp.json") {
      items.push({
        path: `${rel}#${srv.name}`,
        category: "mcp",
        status: "auto-migratable",
        summary: `MCP server '${srv.name}' (${transport}) discovered via fallback; migrate records it in .psionic/config.json`,
        detail: envRefs.length > 0 ? `Uses env vars: ${envRefs.join(", ")}.` : "Zero extra env vars required.",
        action: "Run 'psi declaude migrate --apply' to register workspace MCP summary.",
        flags
      })
    } else {
      items.push({
        path: `${rel}#${srv.name}`,
        category: "mcp",
        status: "ready-native",
        summary: `MCP server '${srv.name}' (${transport}) ready natively in Psionic Code`,
        detail: envRefs.length > 0 ? `Uses env vars: ${envRefs.join(", ")}.` : "Zero extra env vars required.",
        action: "No action required.",
        flags
      })
    }
  }

  return { items, servers }
}

function auditSkillFile(rootDir: string, fullPath: string): DeclaudeAuditItem {
  const rel = toPosixRel(rootDir, fullPath)
  const raw = fs.readFileSync(fullPath, "utf8")
  try {
    parseBoundedYamlFrontmatter(raw, { filePath: fullPath })
  } catch (err) {
    return {
      path: rel,
      category: "skills",
      status: "manual-review",
      summary: "SKILL.md frontmatter failed bounded parsing",
      detail: err instanceof Error ? err.message : String(err),
      action: "Fix YAML frontmatter (<= 64 KiB).",
      flags: ["invalid-frontmatter"]
    }
  }

  const isClaudeSkill = rel.startsWith(".claude/skills/") || rel.startsWith(".claude-plugin/skills/")
  const hasInlineShell = INLINE_SHELL_DIRECTIVE_RE.test(raw)

  if (isClaudeSkill && hasInlineShell) {
    return {
      path: rel,
      category: "skills",
      status: "manual-review",
      summary: "Claude skill uses inline !`command` shell directive (blocked on foreign .claude/ roots)",
      detail: "Psionic Code disables inline shell preprocessing in foreign .claude/ skills for safety.",
      action: "Review the shell command and promote into .agents/skills/ after inspection.",
      flags: ["inline-shell-directive"]
    }
  }

  if (isClaudeSkill) {
    const subPath = rel.replace(/^\.claude(?:-plugin)?\/skills\//, "")
    const nativeMirror = path.join(rootDir, ".agents", "skills", subPath)
    if (fs.existsSync(nativeMirror)) {
      return {
        path: rel,
        category: "skills",
        status: "ready-native",
        summary: `Skill already mirrored at .agents/skills/${subPath}`,
        detail: "Discovered natively by Psionic Code skill loader.",
        action: "No action required.",
        flags: []
      }
    }
    return {
      path: rel,
      category: "skills",
      status: "auto-migratable",
      summary: `Skill works via fallback; migrate mirrors to .agents/skills/${subPath}`,
      detail: "Side-by-side copy keeps Claude teammates unaffected.",
      action: `Run 'psi declaude migrate --apply' to mirror to .agents/skills/${subPath}.`,
      flags: []
    }
  }

  return {
    path: rel,
    category: "skills",
    status: "ready-native",
    summary: "Skill discovered natively by Psionic Code",
    detail: "Loaded directly from native skill root.",
    action: "No action required.",
    flags: []
  }
}

export function computeDeclaudeReadinessSummary(
  items: ReadonlyArray<DeclaudeAuditItem>
): DeclaudeAuditSummary {
  let readyNative = 0
  let autoMigratable = 0
  let manualReview = 0
  for (const item of items) {
    if (item.status === "ready-native") readyNative += 1
    else if (item.status === "auto-migratable") autoMigratable += 1
    else manualReview += 1
  }
  const totalItems = items.length
  const readinessScore =
    totalItems === 0
      ? 100
      : Math.max(
          0,
          Math.min(
            100,
            Math.round(((readyNative * 1.0 + autoMigratable * 0.8 + manualReview * 0.25) / totalItems) * 100)
          )
        )

  const nextCommand =
    autoMigratable > 0 || manualReview > 0
      ? "psi declaude migrate --dry-run"
      : "psi --agent zeratul"

  return {
    totalItems,
    readyNative,
    autoMigratable,
    manualReview,
    readinessScore,
    nextCommand
  }
}

const STATUS_ORDER: Readonly<Record<DeclaudeStatus, number>> = {
  "manual-review": 0,
  "auto-migratable": 1,
  "ready-native": 2
}

export const auditClaudeRepo = Effect.fn("Declaude.audit")(function* (
  targetDir: string,
  options?: { readonly homeDir?: string | undefined }
) {
  const rootDir = yield* validateAuditTargetDir(targetDir, options)
  const discovered = yield* Effect.sync(() => collectRepoArtifacts(rootDir))

  const items: Array<DeclaudeAuditItem> = []
  const mcpServers: Array<DeclaudeMcpServerSummary> = []
  const warnings: Array<string> = []

  if (discovered.truncated) {
    warnings.push(
      `Repository scan reached bounded limit (${MAX_VISITED_ENTRIES} entries / depth ${MAX_SCAN_DEPTH}); some deep paths may have been skipped.`
    )
  }

  for (const f of discovered.instructionFiles) {
    items.push(auditInstructionFile(rootDir, f))
  }
  for (const f of discovered.agentFiles) {
    items.push(auditAgentFile(rootDir, f))
  }
  for (const f of discovered.ruleFiles) {
    items.push(auditRuleFile(rootDir, f))
  }
  for (const f of discovered.commandFiles) {
    items.push(auditCommandFile(rootDir, f))
  }
  for (const f of discovered.settingsFiles) {
    items.push(...auditSettingsFile(rootDir, f))
  }
  for (const f of discovered.mcpFiles) {
    const res = auditMcpFile(rootDir, f)
    items.push(...res.items)
    mcpServers.push(...res.servers)
  }
  for (const f of discovered.skillFiles) {
    items.push(auditSkillFile(rootDir, f))
  }

  items.sort((a, b) => {
    const diff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
    if (diff !== 0) return diff
    return a.path.localeCompare(b.path)
  })
  mcpServers.sort((a, b) => a.name.localeCompare(b.name) || a.sourcePath.localeCompare(b.sourcePath))

  const summary = computeDeclaudeReadinessSummary(items)

  const report: DeclaudeAuditReport = {
    schema: DECLAUDE_AUDIT_SCHEMA_ID,
    targetDir: rootDir,
    items,
    mcpServers,
    summary,
    warnings
  }
  return report
})
