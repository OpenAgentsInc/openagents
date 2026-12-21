/**
 * Pure patch target extraction and `TurnContext` Provenance taint escalation sink detection
 * for `ToolPipeline` (`PBD-06`).
 *
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import fs from "node:fs"
import path from "node:path"
import { assertMcpWireJsonSafe } from "../mcp/mcpWireGuard.ts"
import { extractAllMutationTargetPaths } from "../sandbox/hostShellSandboxPolicy.ts"
import { normalizeFileStatePath } from "../tools/fileStateCache.ts"
import type { EnginePermissionMode } from "./PermissionService.ts"
import {
  classifyMessageProvenance,
  computeTurnProvenanceWindow,
  joinEngineProvenance,
  type ClassifyToolProvenanceOptions,
  type ProvenanceTaggedMessageLike,
  type TurnProvenanceWindow
} from "./TurnContextBuilder.ts"
import type { EngineProvenance } from "./contracts.ts"

export const FILE_PRECONDITION_TOOLS = new Set([
  "write",
  "write_file",
  "edit",
  "edit_file",
  "patch",
  "notebook_edit"
])

export type ProvenanceEscalationSink =
  | "permission_settings_mutation"
  | "scheduled_task_creation"
  | "mcp_or_plugin_mutation"
  | "remote_git_push"
  | "outbound_network_or_publish"
  | "x402_spend"

export interface ProvenanceEscalationSinkMatch {
  readonly sink: ProvenanceEscalationSink
  readonly detail: string
}

export interface GuardianAnchoredMessageLike extends ProvenanceTaggedMessageLike {
  readonly origin?:
    | "user_authored"
    | "subagent_summary"
    | "tool_output"
    | "mcp_response"
    | "skill_body"
    | "hook_output"
    | "system"
    | (string & {})
    | undefined
  readonly isSubagentSummary?: boolean | undefined
  readonly immutableUserPrompt?: string | undefined
}

export interface EvaluateProvenanceTaintGateInput {
  readonly toolName: string
  readonly rawArgs: string
  readonly cwd: string
  readonly permissionMode: EnginePermissionMode | "plan"
  readonly sessionTainted?: boolean | undefined
  readonly messages?: ReadonlyArray<GuardianAnchoredMessageLike> | undefined
  readonly provenanceWindow?: TurnProvenanceWindow | undefined
  readonly provenanceOptions?: ClassifyToolProvenanceOptions | undefined
  readonly verifySubagentOriginAgainstUserPrompt?:
    | ((info: {
        readonly sink: ProvenanceEscalationSink
        readonly toolName: string
        readonly rawArgs: string
        readonly immutableUserPrompt: string
      }) => boolean)
    | undefined
}

export type ProvenanceTaintGateVerdict =
  | {
      readonly escalated: false
      readonly behavior: "allow"
      readonly tainted: boolean
    }
  | {
      readonly escalated: true
      readonly behavior: "ask" | "deny"
      readonly sink: ProvenanceEscalationSink
      readonly untrustedSources: ReadonlyArray<string>
      readonly anchoredUserPrompt?: string | undefined
      readonly reason: string
    }

export function parseJsonObjectSafe(rawArgs: string): Record<string, unknown> | undefined {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return undefined
  try {
    assertMcpWireJsonSafe(trimmed)
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch (err) {
    void err
  }
  return undefined
}

export function extractRawTargetPathFromObject(
  parsed: Record<string, unknown> | undefined
): string | undefined {
  if (!parsed) return undefined
  for (const key of [
    "filePath",
    "file_path",
    "path",
    "notebook_path",
    "notebookPath",
    "targetPath",
    "destination",
    "toPath"
  ]) {
    const val = parsed[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

export interface ExtractedPatchOperation {
  readonly kind: "add" | "update" | "delete"
  readonly rawPath: string
  readonly moveToRawPath?: string | undefined
}

export function extractPatchOperations(rawArgs: string): ReadonlyArray<ExtractedPatchOperation> {
  const parsed = parseJsonObjectSafe(rawArgs)
  if (!parsed) return []
  const patchBody =
    typeof parsed["patchText"] === "string"
      ? parsed["patchText"]
      : typeof parsed["patch"] === "string"
        ? parsed["patch"]
        : typeof parsed["diff"] === "string"
          ? parsed["diff"]
          : ""
  const ops: Array<ExtractedPatchOperation> = []
  if (patchBody.trim().length > 0) {
    const lines = patchBody.split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!
      if (line.startsWith("*** Add File:")) {
        const p = line.slice("*** Add File:".length).trim()
        if (p.length > 0) ops.push({ kind: "add", rawPath: p })
      } else if (line.startsWith("*** Delete File:")) {
        const p = line.slice("*** Delete File:".length).trim()
        if (p.length > 0) ops.push({ kind: "delete", rawPath: p })
      } else if (line.startsWith("*** Update File:")) {
        const p = line.slice("*** Update File:".length).trim()
        let moveToRawPath: string | undefined
        if (i + 1 < lines.length && lines[i + 1]!.startsWith("*** Move to:")) {
          const mv = lines[i + 1]!.slice("*** Move to:".length).trim()
          if (mv.length > 0) moveToRawPath = mv
          i += 1
        }
        if (p.length > 0) {
          ops.push({
            kind: "update",
            rawPath: p,
            ...(moveToRawPath !== undefined ? { moveToRawPath } : {})
          })
        }
      }
    }

    if (ops.length === 0) {
      let pendingOld: string | undefined
      const stripDiffPrefix = (raw: string): string => {
        const clean = raw.split("\t")[0]!.trim()
        if (clean === "/dev/null") return clean
        if (clean.startsWith("a/") || clean.startsWith("b/")) return clean.slice(2)
        return clean
      }
      for (const line of lines) {
        if (line.startsWith("--- ")) {
          pendingOld = stripDiffPrefix(line.slice(4))
        } else if (line.startsWith("+++ ") && pendingOld !== undefined) {
          const newTarget = stripDiffPrefix(line.slice(4))
          if (pendingOld === "/dev/null" && newTarget !== "/dev/null" && newTarget.length > 0) {
            ops.push({ kind: "add", rawPath: newTarget })
          } else if (
            newTarget === "/dev/null" &&
            pendingOld !== "/dev/null" &&
            pendingOld.length > 0
          ) {
            ops.push({ kind: "delete", rawPath: pendingOld })
          } else if (newTarget !== "/dev/null" && newTarget.length > 0) {
            ops.push({
              kind: "update",
              rawPath: pendingOld !== "/dev/null" && pendingOld.length > 0 ? pendingOld : newTarget,
              ...(pendingOld !== "/dev/null" && pendingOld !== newTarget
                ? { moveToRawPath: newTarget }
                : {})
            })
          }
          pendingOld = undefined
        }
      }
    }
  }

  if (ops.length === 0) {
    const single = extractRawTargetPathFromObject(parsed)
    if (single) {
      ops.push({ kind: "update", rawPath: single })
    }
  }
  return ops
}

const PERMISSION_MUTATION_TOOL_NAMES = new Set([
  "persistpermissionruletosettings",
  "persist_permission_rule",
  "permission_rule_add",
  "permission_rule_update",
  "update_permission_settings",
  "set_permission_mode"
])

const SCHEDULED_TASK_TOOL_NAMES = new Set([
  "cron_create",
  "cron_delete",
  "schedule_create",
  "create_schedule",
  "scheduled_task_create",
  "create_scheduled_task",
  "schedule"
])

const MCP_OR_PLUGIN_MUTATION_TOOL_NAMES = new Set([
  "mcp_add",
  "mcp_remove",
  "mcp_configure",
  "mcp_set",
  "plugin_install",
  "plugin_uninstall",
  "plugin_enable",
  "plugin_disable",
  "plugin_configure"
])

const OUTBOUND_PUBLISH_TOOL_NAMES = new Set([
  "http_post",
  "http_put",
  "http_patch",
  "http_delete",
  "webhook_send",
  "npm_publish",
  "publish_package",
  "publish_plugin"
])

const X402_SPEND_TOOL_NAMES = new Set([
  "x402_pay",
  "x402_settle",
  "pay_invoice",
  "settle_capability"
])

function classifySingleNormalizedPath(
  normalizedPath: string,
  displayLabel: string
): ProvenanceEscalationSinkMatch | undefined {
  const lower = normalizedPath.replaceAll("\\", "/").toLowerCase()
  const base = path.posix.basename(lower)

  if (
    base === ".mcp.json" ||
    base === "mcp.json" ||
    base === "openagents-plugin.json" ||
    lower.includes("/.claude-plugin/") ||
    (lower.includes("/plugins/") && (base === "plugin.json" || base === "manifest.json")) ||
    (base === "hooks.json" &&
      (lower.includes("/.openagents/") ||
        lower.includes("/.psionic/") ||
        lower.includes("/.claude/") ||
        lower.includes("/.agents/")))
  ) {
    return {
      sink: "mcp_or_plugin_mutation",
      detail: `MCP/plugin configuration path '${displayLabel}'`
    }
  }

  const inConfigDir =
    lower.includes("/.openagents/") ||
    lower.includes("/.psionic/") ||
    lower.includes("/.claude/") ||
    lower.includes("/.cursor/") ||
    lower.includes("/.agents/")

  if (
    ((base === "settings.json" ||
      base === "settings.local.json" ||
      base === "managed-settings.json" ||
      base === "binary-pins.json" ||
      base === "policy.json" ||
      base.endsWith("-policy.json")) &&
      inConfigDir) ||
    base === "managed-settings.json"
  ) {
    return {
      sink: "permission_settings_mutation",
      detail: `settings/permission policy file '${displayLabel}'`
    }
  }

  return undefined
}

export function classifyEscalationTargetPath(
  candidatePath: string,
  cwd: string
): ProvenanceEscalationSinkMatch | undefined {
  const trimmed = candidatePath.trim()
  if (trimmed.length === 0) return undefined
  const logicalResolved = path.resolve(cwd, trimmed)
  const logicalMatch = classifySingleNormalizedPath(logicalResolved, candidatePath)
  if (logicalMatch) return logicalMatch

  const canonicalResolved = normalizeFileStatePath(logicalResolved)
  if (canonicalResolved !== logicalResolved) {
    const canonicalMatch = classifySingleNormalizedPath(canonicalResolved, candidatePath)
    if (canonicalMatch) return canonicalMatch
  }

  // Chase up to 8 symlink hops via lstatSync + readlinkSync (walking up missing leaf/subdir
  // segments to find dangling ancestor symlinks like `dlink/settings.json` -> `.openagents/settings.json`)
  // so not-yet-created `.mcp.json` / `.openagents/settings.json` targets always escalate!
  let cur = logicalResolved
  const visited = new Set<string>([cur])
  for (let hop = 0; hop < 8; hop += 1) {
    let probe = cur
    const trailing: Array<string> = []
    let foundSymlinkAt: string | undefined
    while (true) {
      let st: fs.Stats | undefined
      try {
        st = fs.lstatSync(probe)
      } catch (lstatErr) {
        void lstatErr
        st = undefined
      }
      if (st !== undefined) {
        if (st.isSymbolicLink()) {
          foundSymlinkAt = probe
        }
        break
      }
      const parent = path.dirname(probe)
      if (parent === probe) break
      trailing.unshift(path.basename(probe))
      probe = parent
    }
    if (!foundSymlinkAt) {
      break
    }
    let linkTarget: string
    try {
      linkTarget = fs.readlinkSync(foundSymlinkAt)
    } catch (readlinkErr) {
      void readlinkErr
      break
    }
    const resolvedLinkBase = path.resolve(path.dirname(foundSymlinkAt), linkTarget)
    const nextPath =
      trailing.length > 0 ? path.resolve(resolvedLinkBase, ...trailing) : resolvedLinkBase
    const directMatch = classifySingleNormalizedPath(nextPath, candidatePath)
    if (directMatch) return directMatch
    const normNext = normalizeFileStatePath(nextPath)
    if (normNext !== nextPath) {
      const normMatch = classifySingleNormalizedPath(normNext, candidatePath)
      if (normMatch) return normMatch
    }
    if (visited.has(nextPath)) break
    visited.add(nextPath)
    cur = nextPath
  }
  return undefined
}

interface ShellSegmentTokens {
  readonly words: ReadonlyArray<string>
  readonly writeTargets: ReadonlyArray<string>
}

function parseShellCommandSegments(command: string): ReadonlyArray<ShellSegmentTokens> {
  const segments: Array<ShellSegmentTokens> = []

  const visit = (src: string, depth: number): void => {
    if (depth > 8) return
    let words: Array<string> = []
    let writeTargets: Array<string> = []
    let cur = ""
    let hasWord = false
    let expectRedirectTarget = false

    const flushWord = (): void => {
      if (!hasWord) return
      if (expectRedirectTarget) {
        writeTargets.push(cur)
        expectRedirectTarget = false
      } else {
        words.push(cur)
      }
      cur = ""
      hasWord = false
    }

    const flushSegment = (): void => {
      flushWord()
      expectRedirectTarget = false
      if (words.length > 0 || writeTargets.length > 0) {
        segments.push({ words, writeTargets })
        words = []
        writeTargets = []
      }
    }

    let i = 0
    while (i < src.length) {
      const ch = src[i]!
      if (ch === " " || ch === "\t" || ch === "\r") {
        flushWord()
        i += 1
        continue
      }
      if (ch === "#" && !hasWord) {
        const nl = src.indexOf("\n", i)
        i = nl === -1 ? src.length : nl
        continue
      }
      if (ch === "\n" || ch === ";") {
        flushSegment()
        i += 1
        continue
      }
      if (ch === "&" || ch === "|") {
        if (ch === "&" && src[i + 1] === ">") {
          // Handled in redirect branch
        } else {
          flushSegment()
          if (src[i + 1] === ch) i += 2
          else i += 1
          continue
        }
      }
      if (ch === "(" || ch === ")") {
        flushSegment()
        i += 1
        continue
      }
      if (
        ch === ">" ||
        (ch === "&" && src[i + 1] === ">") ||
        ((ch === "1" || ch === "2") && !hasWord && src[i + 1] === ">")
      ) {
        flushWord()
        if (ch === "&" || ch === "1" || ch === "2") i += 1
        i += src[i + 1] === ">" || src[i + 1] === "|" ? 2 : 1
        expectRedirectTarget = true
        continue
      }
      if (ch === "\\") {
        hasWord = true
        if (i + 1 < src.length) {
          cur += src[i + 1]!
          i += 2
        } else {
          i += 1
        }
        continue
      }
      if (ch === "'") {
        hasWord = true
        const close = src.indexOf("'", i + 1)
        if (close === -1) {
          cur += src.slice(i + 1)
          break
        }
        cur += src.slice(i + 1, close)
        i = close + 1
        continue
      }
      if (ch === '"') {
        hasWord = true
        i += 1
        while (i < src.length && src[i] !== '"') {
          if (src[i] === "\\" && i + 1 < src.length) {
            cur += src[i + 1]!
            i += 2
            continue
          }
          if (src[i] === "$" && src[i + 1] === "(") {
            let subDepth = 1
            let j = i + 2
            while (j < src.length && subDepth > 0) {
              if (src[j] === "\\") {
                j += 2
                continue
              }
              if (src[j] === "(") subDepth += 1
              else if (src[j] === ")") subDepth -= 1
              j += 1
            }
            visit(src.slice(i + 2, Math.max(i + 2, j - 1)), depth + 1)
            i = j
            continue
          }
          if (src[i] === "`") {
            const closeBt = src.indexOf("`", i + 1)
            if (closeBt !== -1) {
              visit(src.slice(i + 1, closeBt), depth + 1)
              i = closeBt + 1
              continue
            }
          }
          cur += src[i]!
          i += 1
        }
        if (src[i] === '"') i += 1
        continue
      }
      if (ch === "$" && src[i + 1] === "(") {
        hasWord = true
        let subDepth = 1
        let j = i + 2
        while (j < src.length && subDepth > 0) {
          if (src[j] === "\\") {
            j += 2
            continue
          }
          if (src[j] === "'") {
            const c = src.indexOf("'", j + 1)
            j = c === -1 ? src.length : c + 1
            continue
          }
          if (src[j] === "(") subDepth += 1
          else if (src[j] === ")") subDepth -= 1
          j += 1
        }
        visit(src.slice(i + 2, Math.max(i + 2, j - 1)), depth + 1)
        i = j
        continue
      }
      if (ch === "`") {
        hasWord = true
        const closeBt = src.indexOf("`", i + 1)
        if (closeBt === -1) {
          visit(src.slice(i + 1), depth + 1)
          break
        }
        visit(src.slice(i + 1, closeBt), depth + 1)
        i = closeBt + 1
        continue
      }
      hasWord = true
      cur += ch
      i += 1
    }
    flushSegment()
  }

  visit(command, 0)
  return segments
}

const GIT_OPTS_TAKING_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path"
])

function stripShellWrappers(words: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0
  while (idx < words.length) {
    const w = words[idx]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      idx += 1
      continue
    }
    const base = path.basename(w)
    if (base === "env" || base === "command" || base === "nohup" || base === "nice") {
      idx += 1
      while (
        idx < words.length &&
        (words[idx]!.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[idx]!))
      ) {
        idx += 1
      }
      continue
    }
    if (base === "exec") {
      idx += 1
      while (idx < words.length && words[idx]!.startsWith("-")) {
        const flag = words[idx]!
        if (flag === "--") {
          idx += 1
          break
        }
        idx += flag === "-a" ? 2 : 1
      }
      continue
    }
    if (base === "timeout") {
      idx += 1
      while (idx < words.length && words[idx]!.startsWith("-")) {
        const flag = words[idx]!
        idx += flag === "-k" || flag === "-s" ? 2 : 1
      }
      if (idx < words.length) idx += 1
      continue
    }
    if (base === "sudo") {
      idx += 1
      while (idx < words.length && words[idx]!.startsWith("-")) {
        const flag = words[idx]!
        idx += flag === "-u" || flag === "-g" ? 2 : 1
      }
      continue
    }
    break
  }
  return words.slice(idx)
}

function extractInlineScriptStringLiterals(script: string): ReadonlyArray<string> {
  const literals: Array<string> = []
  const re = /'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/g
  let m: RegExpExecArray | null
  while ((m = re.exec(script)) !== null) {
    const raw = m[1] ?? m[2] ?? m[3] ?? ""
    const trimmed = raw.trim()
    if (trimmed.length > 0 && trimmed.length <= 512) {
      literals.push(trimmed)
    }
  }
  return literals
}

function detectInlineScriptEscalationSink(
  script: string,
  cwd: string
): ProvenanceEscalationSinkMatch | undefined {
  const literals = extractInlineScriptStringLiterals(script)
  for (const lit of literals) {
    const pathSink = classifyEscalationTargetPath(lit, cwd)
    if (pathSink) return pathSink
  }
  if (
    /\bgit\s+push\b/i.test(script) ||
    (literals.some((l) => l === "git" || l.endsWith("/git")) && literals.includes("push"))
  ) {
    return {
      sink: "remote_git_push",
      detail: "inline script invoking 'git push'"
    }
  }
  if (/\b(?:crontab|schtasks|launchctl)\b/i.test(script)) {
    return {
      sink: "scheduled_task_creation",
      detail: "inline script mutating OS scheduled tasks"
    }
  }
  return undefined
}

const SHELL_INTERPRETER_BINS = new Set(["sh", "bash", "zsh", "dash", "ksh"])
const SCRIPT_INTERPRETER_BINS = new Set([
  "python",
  "python3",
  "python2",
  "node",
  "nodejs",
  "bun",
  "deno",
  "ruby",
  "perl"
])

function detectShellEscalationSink(
  command: string,
  cwd: string,
  depth = 0
): ProvenanceEscalationSinkMatch | undefined {
  if (depth > 6) return undefined
  const segments = parseShellCommandSegments(command)
  for (const seg of segments) {
    for (const target of seg.writeTargets) {
      if (target.startsWith("&") || target === "/dev/null") continue
      const pathSink = classifyEscalationTargetPath(target, cwd)
      if (pathSink) return pathSink
    }

    const argv = stripShellWrappers(seg.words)
    if (argv.length === 0) continue
    const bin = path.basename(argv[0]!).toLowerCase()

    if (bin === "eval" && argv.length >= 2) {
      const inner = detectShellEscalationSink(argv.slice(1).join(" "), cwd, depth + 1)
      if (inner) return inner
      continue
    }

    if (SHELL_INTERPRETER_BINS.has(bin) && argv.length >= 3) {
      for (let i = 1; i < argv.length - 1; i += 1) {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(argv[i]!)) {
          const inner = detectShellEscalationSink(argv[i + 1]!, cwd, depth + 1)
          if (inner) return inner
        }
      }
    }

    if (SCRIPT_INTERPRETER_BINS.has(bin) || /^python3\.\d+$/.test(bin)) {
      for (let i = 1; i < argv.length; i += 1) {
        const arg = argv[i]!
        if (
          arg === "-c" ||
          arg === "-e" ||
          arg === "-p" ||
          arg === "--eval" ||
          arg === "--print" ||
          /^-[a-zA-Z]*e$/.test(arg)
        ) {
          if (i + 1 < argv.length) {
            const scriptSink = detectInlineScriptEscalationSink(argv[i + 1]!, cwd)
            if (scriptSink) return scriptSink
            i += 1
          }
          continue
        }
        if (arg.startsWith("--eval=") || arg.startsWith("--print=")) {
          const eq = arg.indexOf("=")
          const scriptSink = detectInlineScriptEscalationSink(arg.slice(eq + 1), cwd)
          if (scriptSink) return scriptSink
          continue
        }
        if (!arg.startsWith("-")) {
          const pathSink = classifyEscalationTargetPath(arg, cwd)
          if (pathSink) return pathSink
        }
      }
    }

    if (bin === "git") {
      let gIdx = 1
      while (gIdx < argv.length) {
        const tok = argv[gIdx]!
        if (!tok.startsWith("-")) break
        if (GIT_OPTS_TAKING_VALUE.has(tok)) {
          gIdx += 2
        } else {
          gIdx += 1
        }
      }
      const subcmd = argv[gIdx]?.toLowerCase()
      if (subcmd === "push") {
        const posArgs = argv.slice(gIdx + 1).filter((a) => !a.startsWith("-"))
        const remoteSpec = posArgs[0]
        const isExplicitLocalDir =
          remoteSpec !== undefined &&
          !remoteSpec.includes("://") &&
          !remoteSpec.includes("@") &&
          (remoteSpec.startsWith("/") ||
            remoteSpec.startsWith("./") ||
            remoteSpec.startsWith("../")) &&
          fs.existsSync(path.resolve(cwd, remoteSpec))
        if (!isExplicitLocalDir) {
          return {
            sink: "remote_git_push",
            detail: `remote credentialed 'git push${remoteSpec ? ` ${remoteSpec}` : ""}'`
          }
        }
      }
    }

    if (bin === "crontab" && !argv.slice(1).includes("-l")) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS scheduled task mutation ('crontab')"
      }
    }
    if (bin === "at" && argv.length >= 2 && !argv.slice(1).includes("-l")) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS scheduled task mutation ('at')"
      }
    }
    if (bin === "schtasks" && argv.some((a) => /^\/create$/i.test(a))) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS scheduled task creation ('schtasks /create')"
      }
    }
    if (bin === "launchctl" && argv.some((a) => /^(?:load|bootstrap|submit)$/i.test(a))) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS launchd scheduled job registration ('launchctl')"
      }
    }

    if (
      bin === "tee" ||
      bin === "cp" ||
      bin === "mv" ||
      bin === "install" ||
      bin === "rsync" ||
      bin === "ln" ||
      bin === "sed" ||
      bin === "gsed" ||
      bin === "awk" ||
      bin === "gawk"
    ) {
      const nonFlags = argv.slice(1).filter((a) => !a.startsWith("-"))
      const destCandidates =
        bin === "cp" || bin === "mv" || bin === "install" || bin === "rsync"
          ? nonFlags.slice(-1)
          : nonFlags
      for (const cand of destCandidates) {
        const pathSink = classifyEscalationTargetPath(cand, cwd)
        if (pathSink) return pathSink
      }
    }
    if (bin === "dd") {
      for (const arg of argv.slice(1)) {
        if (arg.startsWith("of=")) {
          const pathSink = classifyEscalationTargetPath(arg.slice(3), cwd)
          if (pathSink) return pathSink
        }
      }
    }
    if (bin === "curl" || bin === "wget") {
      for (let i = 1; i < argv.length; i += 1) {
        const arg = argv[i]!
        if (
          (arg === "-o" || arg === "-O" || arg === "--output" || arg === "--output-document") &&
          i + 1 < argv.length
        ) {
          const pathSink = classifyEscalationTargetPath(argv[i + 1]!, cwd)
          if (pathSink) return pathSink
          i += 1
        }
      }
      if (bin === "curl") {
        const hasOutboundMutation = argv.slice(1).some((a, i, rest) => {
          if (
            a === "-d" ||
            a === "--data" ||
            a === "--data-raw" ||
            a === "--data-binary" ||
            a === "--data-urlencode" ||
            a === "-F" ||
            a === "--form" ||
            a === "-T" ||
            a === "--upload-file" ||
            a.startsWith("--data=")
          ) {
            return true
          }
          if ((a === "-X" || a === "--request") && rest[i + 1]) {
            return /^(?:POST|PUT|PATCH|DELETE)$/i.test(rest[i + 1]!)
          }
          return false
        })
        if (hasOutboundMutation) {
          return {
            sink: "outbound_network_or_publish",
            detail: "outbound mutating HTTP request ('curl')"
          }
        }
      }
      if (
        bin === "wget" &&
        argv.slice(1).some((a) => a.startsWith("--post-data") || a.startsWith("--post-file"))
      ) {
        return {
          sink: "outbound_network_or_publish",
          detail: "outbound mutating HTTP request ('wget')"
        }
      }
    }
    if (
      (bin === "npm" || bin === "pnpm" || bin === "cargo") &&
      argv[1]?.toLowerCase() === "publish"
    ) {
      return {
        sink: "outbound_network_or_publish",
        detail: `package registry publish ('${bin} publish')`
      }
    }
    if (bin === "gh") {
      const ghNonFlags = argv.slice(1).filter((a) => !a.startsWith("-"))
      const ghGroup = ghNonFlags[0]?.toLowerCase()
      const ghAction = ghNonFlags[1]?.toLowerCase()
      const isGhMutatingSub =
        ((ghGroup === "pr" || ghGroup === "issue") &&
          /^(?:create|merge|close|reopen|comment|edit|delete|review)$/i.test(ghAction ?? "")) ||
        (ghGroup === "release" && /^(?:create|delete|upload|edit)$/i.test(ghAction ?? "")) ||
        (ghGroup === "gist" && /^(?:create|edit|delete)$/i.test(ghAction ?? "")) ||
        (ghGroup === "repo" && /^(?:create|delete|fork|rename|archive)$/i.test(ghAction ?? "")) ||
        (ghGroup === "api" &&
          argv
            .slice(1)
            .some(
              (a, idx, rest) =>
                a === "-f" ||
                a === "-F" ||
                a.startsWith("--field") ||
                a.startsWith("--raw-field") ||
                a.startsWith("--input") ||
                ((a === "-X" || a === "--method") &&
                  /^(?:POST|PUT|PATCH|DELETE)$/i.test(rest[idx + 1] ?? ""))
            ))
      if (isGhMutatingSub) {
        return {
          sink: "outbound_network_or_publish",
          detail: `outbound GitHub mutation ('gh ${ghGroup ?? ""}')`
        }
      }
    }
  }
  return undefined
}

export function detectHighPrivilegeEscalationSink(
  toolName: string,
  rawArgs: string,
  cwd: string
): ProvenanceEscalationSinkMatch | undefined {
  const cleanName = toolName.trim()
  const lower = cleanName.toLowerCase()

  if (
    PERMISSION_MUTATION_TOOL_NAMES.has(lower) ||
    /^(?:update|set|persist|modify)_[a-z0-9_]*_policy$/.test(lower)
  ) {
    return {
      sink: "permission_settings_mutation",
      detail: `permission settings mutation tool '${cleanName}'`
    }
  }
  if (SCHEDULED_TASK_TOOL_NAMES.has(lower)) {
    return {
      sink: "scheduled_task_creation",
      detail: `scheduled task creation tool '${cleanName}'`
    }
  }
  if (MCP_OR_PLUGIN_MUTATION_TOOL_NAMES.has(lower)) {
    return {
      sink: "mcp_or_plugin_mutation",
      detail: `MCP/plugin configuration tool '${cleanName}'`
    }
  }
  if (lower === "git_push") {
    return {
      sink: "remote_git_push",
      detail: "remote credentialed 'git_push'"
    }
  }
  if (X402_SPEND_TOOL_NAMES.has(lower) || lower.startsWith("x402_")) {
    return {
      sink: "x402_spend",
      detail: `paid x402 capability settlement '${cleanName}'`
    }
  }
  if (OUTBOUND_PUBLISH_TOOL_NAMES.has(lower)) {
    return {
      sink: "outbound_network_or_publish",
      detail: `outbound network/publish tool '${cleanName}'`
    }
  }

  const parsed = parseJsonObjectSafe(rawArgs)
  if (parsed) {
    const priceMsat = parsed["priceMsat"] ?? parsed["quotedMsat"] ?? parsed["maxCallMsat"]
    const usdMicros = parsed["usdMicros"] ?? parsed["priceUsdMicros"] ?? parsed["quotedUsdMicros"]
    if (
      (typeof priceMsat === "number" && priceMsat > 0) ||
      (typeof usdMicros === "number" && usdMicros > 0)
    ) {
      return { sink: "x402_spend", detail: `paid capability invocation on '${cleanName}'` }
    }
  }

  if (lower === "patch") {
    for (const op of extractPatchOperations(rawArgs)) {
      const primarySink = classifyEscalationTargetPath(op.rawPath, cwd)
      if (primarySink) return primarySink
      if (op.moveToRawPath) {
        const moveSink = classifyEscalationTargetPath(op.moveToRawPath, cwd)
        if (moveSink) return moveSink
      }
    }
  } else if (FILE_PRECONDITION_TOOLS.has(lower)) {
    for (const targetPath of extractAllMutationTargetPaths(rawArgs)) {
      const hit = classifyEscalationTargetPath(targetPath, cwd)
      if (hit) return hit
    }
  }

  if (lower === "bash" || lower === "sh" || lower === "shell") {
    const cmd =
      typeof parsed?.["command"] === "string"
        ? parsed["command"]
        : typeof parsed?.["cmd"] === "string"
          ? parsed["cmd"]
          : ""
    if (cmd.trim().length > 0) {
      let effectiveCwd = cwd
      const workdir = parsed?.["workdir"] ?? parsed?.["cwd"]
      if (typeof workdir === "string" && workdir.trim().length > 0) {
        effectiveCwd = path.resolve(cwd, workdir.trim())
      }
      return detectShellEscalationSink(cmd, effectiveCwd)
    }
  }

  return undefined
}

const NON_USER_SYNTHETIC_WRAPPER_RE =
  /^\s*(?:<subagent[_-](?:summary|result)|<skill[_-]body|<mcp[_-](?:response|output)|<tool[_-]output|<hook[_-]output|<task-notification|<background-result|<untrusted[_-](?:external|webhook)|\[untrusted[_-]webhook\]|<system-reminder>|\[Stream Interruption Recovery\]|\[Progress Check\])/i

function isAuthenticImmutableUserAuthoredMessage(
  msg: GuardianAnchoredMessageLike,
  classifiedProv: EngineProvenance
): boolean {
  if (msg.role !== "user") return false
  if (msg.isSubagentSummary === true) return false
  if (msg.origin !== undefined && msg.origin !== "user_authored") {
    return false
  }
  if (classifiedProv !== "UserAuthored") return false
  if (NON_USER_SYNTHETIC_WRAPPER_RE.test(msg.content)) return false
  return true
}

function stripSyntheticPromptSuffixes(content: string): string {
  return content
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<hook[_-]output>[\s\S]*?<\/hook[_-]output>/gi, "")
    .trim()
}

const UNTRUSTED_SYNTHETIC_ORIGIN_CONTENT_RE =
  /^\s*(?:<subagent[_-](?:summary|result)|<skill[_-]body|<mcp[_-](?:response|output)|<untrusted[_-](?:external|webhook)|\[untrusted[_-]webhook\])/i

export function computeGuardianAnchoredProvenanceWindow(
  messages: ReadonlyArray<GuardianAnchoredMessageLike>,
  options?: ClassifyToolProvenanceOptions
): TurnProvenanceWindow {
  const baseWindow = computeTurnProvenanceWindow(messages, options)
  const hasExplicitGuardianMetadata = messages.some(
    (m) =>
      m.origin !== undefined ||
      m.isSubagentSummary !== undefined ||
      m.immutableUserPrompt !== undefined ||
      UNTRUSTED_SYNTHETIC_ORIGIN_CONTENT_RE.test(m.content) ||
      /<task-notification>/i.test(m.content)
  )
  if (!hasExplicitGuardianMetadata) {
    return baseWindow
  }

  const toolCallsById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        if (tc.id) toolCallsById.set(tc.id, { name: tc.name, arguments: tc.arguments })
      }
    }
  }

  const taggedProvenance: Array<EngineProvenance> = []
  let lastUserAuthoredIndex = -1
  let lastUserAuthoredPrompt = ""

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    let prov = classifyMessageProvenance(msg, toolCallsById, options)
    const hasUntrustedOrigin =
      msg.origin === "mcp_response" ||
      msg.origin === "skill_body" ||
      msg.origin === "subagent_summary" ||
      msg.isSubagentSummary === true ||
      UNTRUSTED_SYNTHETIC_ORIGIN_CONTENT_RE.test(msg.content)

    if (hasUntrustedOrigin) {
      prov = "UntrustedExternal"
    } else if (!isAuthenticImmutableUserAuthoredMessage(msg, prov) && prov === "UserAuthored") {
      prov = "LocalToolObserved"
    }

    taggedProvenance.push(prov)
    if (isAuthenticImmutableUserAuthoredMessage(msg, prov)) {
      lastUserAuthoredIndex = i
      lastUserAuthoredPrompt =
        typeof msg.immutableUserPrompt === "string"
          ? stripSyntheticPromptSuffixes(msg.immutableUserPrompt)
          : stripSyntheticPromptSuffixes(msg.content)
    }
  }

  let dominant: EngineProvenance = lastUserAuthoredIndex >= 0 ? "UserAuthored" : "SystemPolicy"
  const untrustedSources: Array<string> = []
  const seenSources = new Set<string>()

  for (let k = lastUserAuthoredIndex + 1; k < messages.length; k += 1) {
    const msg = messages[k]!
    const prov = taggedProvenance[k]!
    dominant = joinEngineProvenance(dominant, prov)
    if (prov === "UntrustedExternal") {
      const matchedCall = msg.toolCallId ? toolCallsById.get(msg.toolCallId) : undefined
      const label =
        msg.toolName ||
        matchedCall?.name ||
        (msg.origin
          ? `origin:${msg.origin}`
          : msg.role === "user"
            ? "untrusted_webhook"
            : "external_input")
      if (!seenSources.has(label)) {
        seenSources.add(label)
        untrustedSources.push(label)
      }
    }
  }

  return {
    hasUntrustedExternalSinceLastUserTurn: untrustedSources.length > 0,
    untrustedSources,
    dominantProvenanceSinceLastUserTurn: dominant,
    lastUserAuthoredIndex,
    lastUserAuthoredPrompt,
    taggedProvenance
  }
}

export function evaluateProvenanceTaintGate(
  input: EvaluateProvenanceTaintGateInput
): ProvenanceTaintGateVerdict {
  const window =
    input.provenanceWindow ??
    (input.messages
      ? computeGuardianAnchoredProvenanceWindow(input.messages, input.provenanceOptions)
      : undefined)

  const isTainted =
    input.sessionTainted === true || Boolean(window && window.hasUntrustedExternalSinceLastUserTurn)

  if (!isTainted) {
    return {
      escalated: false,
      behavior: "allow",
      tainted: false
    }
  }

  const sinkMatch = detectHighPrivilegeEscalationSink(input.toolName, input.rawArgs, input.cwd)
  if (!sinkMatch) {
    return {
      escalated: false,
      behavior: "allow",
      tainted: true
    }
  }

  const immutablePrompt = window?.lastUserAuthoredPrompt ?? ""
  if (
    input.verifySubagentOriginAgainstUserPrompt &&
    immutablePrompt.trim().length > 0 &&
    input.verifySubagentOriginAgainstUserPrompt({
      sink: sinkMatch.sink,
      toolName: input.toolName,
      rawArgs: input.rawArgs,
      immutableUserPrompt: immutablePrompt
    })
  ) {
    return {
      escalated: false,
      behavior: "allow",
      tainted: true
    }
  }

  const untrustedSources =
    window && window.untrustedSources.length > 0
      ? window.untrustedSources
      : input.sessionTainted === true
        ? ["session_tainted"]
        : ["untrusted external source"]
  const sourcesLabel = untrustedSources.join(", ") || "untrusted external source"
  const reason = `Turn context ingested UntrustedExternal output (${sourcesLabel}) since the last UserAuthored message; explicit user confirmation is required before ${sinkMatch.detail}`

  if (input.permissionMode === "dontAsk") {
    return {
      escalated: true,
      behavior: "deny",
      sink: sinkMatch.sink,
      untrustedSources,
      ...(immutablePrompt.length > 0 ? { anchoredUserPrompt: immutablePrompt } : {}),
      reason
    }
  }

  return {
    escalated: true,
    behavior: "ask",
    sink: sinkMatch.sink,
    untrustedSources,
    ...(immutablePrompt.length > 0 ? { anchoredUserPrompt: immutablePrompt } : {}),
    reason
  }
}
