// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace module — pure plugin Tier-2 scope, subagent MCP inheritance & shell write-deny helpers #14929)
import path from "node:path"
export {
  buildDarwinSeatbeltProfile,
  buildDarwinSeatbeltProfileEffect,
  buildLinuxBubblewrapArgs,
  buildLinuxBubblewrapArgsEffect,
  buildProtectedWriteDenyTargets,
  buildProtectedWriteDenyTargetsEffect,
  buildRmShimScript,
  buildSensitiveReadDenyPaths,
  buildSensitiveReadDenyPathsEffect,
  PROTECTED_WORKSPACE_WRITE_DIRS,
  resolveCanonicalSandboxPath,
  resolveCanonicalSandboxPathEffect,
  resolveGitLayoutForSandbox,
  resolveGitLayoutForSandboxEffect,
  type BareGitPreSnapshot,
  type BuildHostSandboxProfileInput,
  type BuildRmShimScriptInput,
  type GitSandboxLayout,
  type HostShellSandboxBackend,
  type SandboxNetworkTier
} from "./hostShellSandbox.ts"

// ============================================================================
// Pure Plugin Tier-2 Scope, Subagent MCP Inheritance & Shell Write-Deny Helpers
// ============================================================================

const HOST_TOOL_NAMES_DENYLIST = new Set([
  "*",
  "bash",
  "sh",
  "shell",
  "write",
  "edit",
  "patch",
  "notebook_edit",
  "read",
  "glob",
  "grep",
  "list",
  "delegate",
  "agent",
  "subagent",
  "task",
  "execute_batch",
  "webfetch",
  "websearch",
  "todoread",
  "todowrite",
  "call_dynamic_tool",
  "get_dynamic_tools",
  "select_tools",
  "unload_tools"
])

export function extractPluginNamespace(pluginIdOrNamespace: string): string {
  const trimmed = pluginIdOrNamespace.trim().toLowerCase()
  const slashIdx = trimmed.indexOf("/")
  return slashIdx >= 0 ? trimmed.slice(0, slashIdx) : trimmed
}

export function isToolScopedToPluginNamespace(
  toolNamePattern: string,
  rawPluginNamespace: string
): boolean {
  const ns = extractPluginNamespace(rawPluginNamespace)
  if (!/^[a-z0-9-]+$/.test(ns)) return false
  if (ns === "openagents" || ns === "psionic" || ns === "lsp") return false

  const cleaned = toolNamePattern.trim().toLowerCase()
  if (cleaned.length === 0 || HOST_TOOL_NAMES_DENYLIST.has(cleaned)) return false
  return (
    (cleaned.startsWith(`${ns}/`) && cleaned.length > ns.length + 1) ||
    (cleaned.startsWith(`mcp__${ns}__`) && cleaned.length > ns.length + 7) ||
    (cleaned.startsWith(`${ns}:`) && cleaned.length > ns.length + 1) ||
    (cleaned.startsWith(`${ns}.`) && cleaned.length > ns.length + 1)
  )
}

export interface PinnedMcpServerGrant {
  readonly id: string
  readonly transport?: "http" | "stdio" | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly sha256?: string | undefined
  readonly url?: string | undefined
}

export interface ParentMcpInheritanceSnapshot {
  readonly mcpServers: ReadonlyArray<PinnedMcpServerGrant | string>
  readonly admittedPlugins?: ReadonlyArray<string> | undefined
}

export interface RequestedSubagentSpawnConfig {
  readonly subagentId?: string | undefined
  readonly requestedMode?: string | undefined
  readonly bypassPermissions?: boolean | undefined
  readonly mcpServers?:
    | ReadonlyArray<PinnedMcpServerGrant | string>
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
  readonly plugins?: ReadonlyArray<string> | undefined
}

export type InheritMcpConfigResult =
  | {
      readonly allowed: true
      readonly inheritedMcpServers: ReadonlyArray<PinnedMcpServerGrant>
      readonly inheritedPlugins: ReadonlyArray<string>
    }
  | {
      readonly allowed: false
      readonly code:
        | "uninherited_mcp_servers"
        | "mcp_digest_mismatch"
        | "ungranted_plugin"
        | "bypass_permissions_forbidden"
      readonly rejectedMcpServers: ReadonlyArray<string>
      readonly rejectedPlugins: ReadonlyArray<string>
      readonly reason: string
    }

function normalizeMcpGrantList(
  raw: ParentMcpInheritanceSnapshot["mcpServers"]
): Map<string, PinnedMcpServerGrant> {
  const out = new Map<string, PinnedMcpServerGrant>()
  for (const item of raw) {
    if (typeof item === "string") {
      const id = item.trim()
      if (id.length > 0) out.set(id, { id })
    } else {
      const id = item.id.trim()
      if (id.length > 0) out.set(id, { ...item, id })
    }
  }
  return out
}

export function inheritMcpConfig(
  parentSnapshot: ParentMcpInheritanceSnapshot,
  requested: RequestedSubagentSpawnConfig = {},
  options?: { readonly parentAllowsBypass?: boolean | undefined }
): InheritMcpConfigResult {
  if (requested.bypassPermissions === true && options?.parentAllowsBypass !== true) {
    return {
      allowed: false,
      code: "bypass_permissions_forbidden",
      rejectedMcpServers: [],
      rejectedPlugins: [],
      reason:
        "Subagent requested bypassPermissions=true beyond parent Principal ⊓ Workspace ⊓ Session lattice."
    }
  }

  const parentMcpMap = normalizeMcpGrantList(parentSnapshot.mcpServers)
  const parentPlugins = new Set(
    (parentSnapshot.admittedPlugins ?? []).map((p) => p.trim().toLowerCase()).filter(Boolean)
  )
  const inheritedMcp: Array<PinnedMcpServerGrant> = []
  const rejectedMcp: Array<string> = []

  if (requested.mcpServers === undefined) {
    inheritedMcp.push(...parentMcpMap.values())
  } else if (Array.isArray(requested.mcpServers)) {
    for (const reqItem of requested.mcpServers) {
      const id = typeof reqItem === "string" ? reqItem.trim() : reqItem.id.trim()
      const parentEntry = parentMcpMap.get(id)
      if (!parentEntry) {
        rejectedMcp.push(id || "<unnamed>")
        continue
      }
      if (typeof reqItem !== "string") {
        const rawRec = reqItem as unknown as Readonly<Record<string, unknown>>
        if (
          (reqItem.sha256 !== undefined && reqItem.sha256 !== parentEntry.sha256) ||
          (reqItem.url !== undefined && reqItem.url !== parentEntry.url) ||
          (reqItem.transport !== undefined && reqItem.transport !== parentEntry.transport) ||
          rawRec["command"] !== undefined ||
          rawRec["args"] !== undefined
        ) {
          return {
            allowed: false,
            code: "mcp_digest_mismatch",
            rejectedMcpServers: [id],
            rejectedPlugins: [],
            reason: `Subagent attempted to override pinned transport/digest/url for inherited MCP server '${id}'.`
          }
        }
      }
      inheritedMcp.push(parentEntry)
    }
  } else {
    for (const [id, spec] of Object.entries(requested.mcpServers)) {
      const cleanId = id.trim()
      const parentEntry = parentMcpMap.get(cleanId)
      if (!parentEntry) {
        rejectedMcp.push(cleanId || "<unnamed>")
        continue
      }
      const reqUrl = typeof spec["url"] === "string" ? spec["url"] : undefined
      const reqSha = typeof spec["sha256"] === "string" ? spec["sha256"] : undefined
      const reqTransport = typeof spec["transport"] === "string" ? spec["transport"] : undefined
      const hasCmdOverride = spec["command"] !== undefined || spec["args"] !== undefined
      if (
        hasCmdOverride ||
        (reqUrl !== undefined && reqUrl !== parentEntry.url) ||
        (reqSha !== undefined && reqSha !== parentEntry.sha256) ||
        (reqTransport !== undefined && reqTransport !== parentEntry.transport)
      ) {
        return {
          allowed: false,
          code: "mcp_digest_mismatch",
          rejectedMcpServers: [cleanId],
          rejectedPlugins: [],
          reason: `Subagent attempted to mutate pinned MCP server '${cleanId}' configuration.`
        }
      }
      inheritedMcp.push(parentEntry)
    }
  }

  if (rejectedMcp.length > 0) {
    return {
      allowed: false,
      code: "uninherited_mcp_servers",
      rejectedMcpServers: rejectedMcp,
      rejectedPlugins: [],
      reason: `Subagent requested uninherited mcpServers not present in parent session grant: ${rejectedMcp.join(", ")}.`
    }
  }

  const inheritedPlugins: Array<string> = []
  const rejectedPlugins: Array<string> = []
  if (requested.plugins === undefined) {
    inheritedPlugins.push(...parentPlugins)
  } else {
    for (const rawPluginId of requested.plugins) {
      const clean = rawPluginId.trim().toLowerCase()
      if (!parentPlugins.has(clean)) rejectedPlugins.push(clean || "<unnamed>")
      else inheritedPlugins.push(clean)
    }
  }

  if (rejectedPlugins.length > 0) {
    return {
      allowed: false,
      code: "ungranted_plugin",
      rejectedMcpServers: [],
      rejectedPlugins,
      reason: `Subagent requested ungranted plugins not admitted in parent session: ${rejectedPlugins.join(", ")}.`
    }
  }

  return { allowed: true, inheritedMcpServers: inheritedMcp, inheritedPlugins }
}

const MUTATION_TARGET_KEYS = [
  "filePath",
  "file_path",
  "path",
  "notebook_path",
  "notebookPath",
  "targetPath",
  "target_path",
  "destination",
  "toPath",
  "to_path",
  "to",
  "newPath",
  "new_path",
  "from",
  "fromPath",
  "from_path",
  "source",
  "oldPath",
  "old_path"
] as const

export function extractPatchTargetPaths(patchText: string): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  const push = (raw: string): void => {
    const cleaned = raw.trim().replace(/^["']|["']$/g, "")
    if (cleaned.length === 0 || cleaned === "/dev/null") return
    if (!seen.has(cleaned)) {
      seen.add(cleaned)
      out.push(cleaned)
    }
  }
  for (const line of patchText.split(/\r\n|\r|\n/)) {
    const applyMatch = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s+(.+)$/i.exec(line)
    if (applyMatch?.[1]) {
      push(applyMatch[1])
      continue
    }
    const diffMatch = /^(?:\+\+\+|---)\s+(?:[ab]\/)?([^\t\r\n]+)/.exec(line)
    if (diffMatch?.[1] && !line.startsWith("--- ***") && !line.startsWith("+++ ***")) {
      push(diffMatch[1])
    }
  }
  return out
}

export function extractAllMutationTargetPaths(rawArgs: string): ReadonlyArray<string> {
  let rec: Record<string, unknown> | undefined
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      rec = parsed as Record<string, unknown>
    }
  } catch {
    return []
  }
  if (!rec) return []
  const out: Array<string> = []
  const seen = new Set<string>()
  const add = (val: unknown): void => {
    if (typeof val === "string") {
      const t = val.trim()
      if (t.length > 0 && !seen.has(t)) {
        seen.add(t)
        out.push(t)
      }
    }
  }
  for (const key of MUTATION_TARGET_KEYS) add(rec[key])
  if (Array.isArray(rec["paths"])) {
    for (const entry of rec["paths"]) add(entry)
  }
  for (const patchKey of ["patchText", "patch_text", "patch", "diff"]) {
    const rawPatch = rec[patchKey]
    if (typeof rawPatch === "string" && rawPatch.trim().length > 0) {
      for (const p of extractPatchTargetPaths(rawPatch)) add(p)
    }
  }
  return out
}

const SHELL_WRAPPER_BINS = new Set([
  "env", "command", "nohup", "nice", "sudo", "time", "builtin", "exec", "stdbuf"
])

function unwrapShellCommandTokens(tokens: ReadonlyArray<string>): {
  readonly bin: string
  readonly rest: ReadonlyArray<string>
} | undefined {
  let idx = 0
  while (idx < tokens.length) {
    const tok = tokens[idx]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1
      continue
    }
    const base = path.basename(tok).toLowerCase()
    if (!SHELL_WRAPPER_BINS.has(base)) {
      return { bin: base, rest: tokens.slice(idx + 1) }
    }
    idx += 1
    while (idx < tokens.length) {
      const f = tokens[idx]!
      if (f === "--") {
        idx += 1
        break
      }
      if (base === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(f)) {
        idx += 1
        continue
      }
      if ((base === "nice" && f === "-n") || (base === "sudo" && (f === "-u" || f === "-g"))) {
        idx += 2
        continue
      }
      if (base === "stdbuf" && /^-[ioe]$/.test(f)) {
        idx += 2
        continue
      }
      if (f.startsWith("-")) {
        idx += 1
        continue
      }
      break
    }
  }
  return undefined
}

export function detectProtectedShellWriteTargetWithPredicate(
  command: string,
  isProtectedTarget: (candidate: string) => boolean,
  depth = 0
): string | undefined {
  if (depth > 6) return undefined
  const trimmed = command.trim()
  if (trimmed.length === 0) return undefined

  // 1. Catch spaced AND unspaced redirects ONLY outside single/double-quoted literals
  //    (so `git log --format='<%ae>%nDate:'` or `python -c "a > b"` never false-positive as redirects)
  let ri = 0
  let rQuote: "'" | '"' | null = null
  while (ri < trimmed.length) {
    const ch = trimmed[ri]!
    if (rQuote === "'") {
      if (ch === "'") rQuote = null
      ri += 1
      continue
    }
    if (rQuote === '"') {
      if (ch === "\\" && ri + 1 < trimmed.length) { ri += 2; continue }
      if (ch === '"') rQuote = null
      ri += 1
      continue
    }
    if (ch === "\\" && ri + 1 < trimmed.length) { ri += 2; continue }
    if (ch === "'" || ch === '"') { rQuote = ch; ri += 1; continue }
    if (ch === ">") {
      const prev = ri > 0 ? trimmed[ri - 1]! : ""
      if (prev === "-") { ri += 1; continue }
      let rj = ri + 1
      if (trimmed[rj] === ">" || trimmed[rj] === "|") rj += 1
      while (rj < trimmed.length && (trimmed[rj] === " " || trimmed[rj] === "\t")) rj += 1
      let target = ""
      if (trimmed[rj] === '"' || trimmed[rj] === "'") {
        const q = trimmed[rj]!
        rj += 1
        const start = rj
        while (rj < trimmed.length && trimmed[rj] !== q) {
          if (q === '"' && trimmed[rj] === "\\" && rj + 1 < trimmed.length) rj += 2
          else rj += 1
        }
        target = trimmed.slice(start, rj).trim()
        if (rj < trimmed.length) rj += 1
      } else {
        const start = rj
        while (rj < trimmed.length && !/[\s;|&()<>]/.test(trimmed[rj]!)) rj += 1
        target = trimmed.slice(start, rj).trim()
      }
      if (target.length > 0 && !target.startsWith("&") && target !== "/dev/null" && isProtectedTarget(target)) {
        return target
      }
      ri = rj
      continue
    }
    ri += 1
  }

  // 2. Recursively inspect `$(...)` and backtick command substitutions
  const cmdSubRe = /\$\(([^()]+)\)|`([^`]+)`/g
  let sm = cmdSubRe.exec(trimmed)
  while (sm !== null) {
    const inner = sm[1] ?? sm[2] ?? ""
    const nested = detectProtectedShellWriteTargetWithPredicate(inner, isProtectedTarget, depth + 1)
    if (nested) return nested
    sm = cmdSubRe.exec(trimmed)
  }

  for (const rawSeg of trimmed.split(/(?:\r?\n|&&|\|\||[;|()])/)) {
    const cleanSeg = rawSeg.replace(/^\s*\{+|\}+\s*$/g, "").trim()
    if (cleanSeg.length === 0) continue
    const tokens: Array<string> = []
    const tokRe = /"([^"]*)"|'([^']*)'|([^\s<>]+)/g
    let tm = tokRe.exec(cleanSeg)
    while (tm !== null) {
      tokens.push(tm[1] ?? tm[2] ?? tm[3] ?? "")
      tm = tokRe.exec(cleanSeg)
    }
    const unwrapped = unwrapShellCommandTokens(tokens)
    if (!unwrapped) continue
    const { bin, rest } = unwrapped

    if ((bin === "sh" || bin === "bash" || bin === "zsh" || bin === "dash") && rest.length >= 2) {
      for (let i = 0; i < rest.length - 1; i += 1) {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(rest[i]!)) {
          const nested = detectProtectedShellWriteTargetWithPredicate(rest[i + 1]!, isProtectedTarget, depth + 1)
          if (nested) return nested
        }
      }
    }

    if (bin === "dd") {
      for (const arg of rest) {
        if (arg.toLowerCase().startsWith("of=")) {
          const ofTarget = arg.slice(3).trim()
          if (ofTarget.length > 0 && isProtectedTarget(ofTarget)) return ofTarget
        }
      }
    } else if (
      bin === "tee" ||
      bin === "rm" ||
      bin === "mkdir" ||
      bin === "touch" ||
      bin === "chmod" ||
      bin === "unlink" ||
      bin === "rmdir" ||
      bin === "cp" ||
      bin === "mv" ||
      bin === "ln" ||
      bin === "install" ||
      (bin === "sed" && rest.some((a) => a === "-i" || a.startsWith("-i")))
    ) {
      for (const arg of rest) {
        if (!arg.startsWith("-") && isProtectedTarget(arg)) return arg
      }
    } else if (bin === "git") {
      let gIdx = 0
      let gitDirOverride: string | undefined
      let targetDirOverride: string | undefined
      while (gIdx < rest.length) {
        const gArg = rest[gIdx]!
        if (gArg === "--") {
          gIdx += 1
          break
        }
        if (gArg === "-C" && gIdx + 1 < rest.length) {
          targetDirOverride = rest[gIdx + 1]
          gIdx += 2
          continue
        }
        if (gArg.startsWith("-C") && gArg.length > 2) {
          targetDirOverride = gArg.slice(2)
          gIdx += 1
          continue
        }
        if (gArg === "--git-dir" && gIdx + 1 < rest.length) {
          gitDirOverride = rest[gIdx + 1]
          gIdx += 2
          continue
        }
        if (gArg.startsWith("--git-dir=")) {
          gitDirOverride = gArg.slice("--git-dir=".length)
          gIdx += 1
          continue
        }
        if (
          (gArg === "-c" || gArg === "--work-tree" || gArg === "--namespace" || gArg === "--config-env" || gArg === "--super-prefix") &&
          gIdx + 1 < rest.length
        ) {
          gIdx += 2
          continue
        }
        if (gArg.startsWith("-")) {
          gIdx += 1
          continue
        }
        break
      }
      const subcmd = rest[gIdx]?.toLowerCase()
      const subRest = rest.slice(gIdx + 1)
      if (subcmd === "config") {
        const readOnly = subRest.some(
          (a) => a === "--get" || a === "--get-all" || a === "--get-regexp" || a === "--list" || a === "-l"
        )
        if (!readOnly) {
          const cfgCandidate = gitDirOverride
            ? path.join(gitDirOverride, "config")
            : targetDirOverride
              ? path.join(targetDirOverride, ".git", "config")
              : ".git/config"
          if (isProtectedTarget(cfgCandidate) || isProtectedTarget(".git/config")) {
            return cfgCandidate
          }
        }
      }
    }
  }
  return undefined
}

export function globLikePermissionMatch(pattern: string, text: string): boolean {
  const trimmed = pattern.trim()
  if (trimmed === "*" || trimmed.length === 0) return true
  const colonWildcard = /^([^:*?]+):\*$/.exec(trimmed)
  if (colonWildcard) {
    const prefix = colonWildcard[1]!.trim()
    const lowerPrefix = prefix.toLowerCase()
    if (
      prefix.length > 0 &&
      lowerPrefix !== "http" &&
      lowerPrefix !== "https" &&
      lowerPrefix !== "file" &&
      lowerPrefix !== "ssh" &&
      lowerPrefix !== "git"
    ) {
      const lowerText = text.trim().toLowerCase()
      if (
        lowerText === lowerPrefix ||
        lowerText.startsWith(`${lowerPrefix} `) ||
        lowerText.startsWith(`${lowerPrefix}\t`)
      ) {
        return true
      }
    }
  }
  const escaped = trimmed
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`, "i").test(text)
}

export function matchesToolNameOrNamespacePattern(ruleToolPattern: string, toolName: string): boolean {
  if (ruleToolPattern === "*" || globLikePermissionMatch(ruleToolPattern, toolName)) return true
  const slashStar = /^([a-z0-9-]+)\/\*$/i.exec(ruleToolPattern.trim())
  if (slashStar) {
    const ns = slashStar[1]!.toLowerCase()
    const lowerTool = toolName.trim().toLowerCase()
    return (
      lowerTool.startsWith(`mcp__${ns}__`) ||
      lowerTool.startsWith(`${ns}:`) ||
      lowerTool.startsWith(`${ns}.`)
    )
  }
  const exactSlash = /^([a-z0-9-]+)\/([a-z0-9_.-]+)$/i.exec(ruleToolPattern.trim())
  if (exactSlash) {
    const ns = exactSlash[1]!.toLowerCase()
    const fn = exactSlash[2]!.toLowerCase()
    const lowerTool = toolName.trim().toLowerCase()
    return (
      lowerTool === `mcp__${ns}__${fn}` ||
      lowerTool === `${ns}:${fn}` ||
      lowerTool === `${ns}.${fn}`
    )
  }
  return false
}
