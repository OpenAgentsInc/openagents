/**
 * Composable Effect v4 `ToolPipeline` for `PsionicEngine`:
 *   `ToolInputRepair` -> `PreToolUse` hook & `Permission` + `Provenance` taint gate ->
 *   `read-before-edit` & dirty-file pre-overwrite snapshot -> execution -> `PostToolUse` -> spill.
 *
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import fs from "node:fs"
import path from "node:path"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  computeFileContentHash,
  type FileStateCache
} from "../tools/fileStateCache.ts"
import {
  repairRawToolArgs,
  resolveToolNameAlias,
  type JsonSchemaLike,
  type RawToolArgsRepairResult
} from "../tools/toolInputRepair.ts"
import { formatExternalMutationNote } from "../tools/workspace/fileTools.ts"
import {
  buildRefreshedAnchorWindowForEdits,
  type HashlineEditInput,
  type HashlineEditOp
} from "../tools/workspace/hashline.ts"
import {
  formatToolDisplayPath,
  resolveToolPath
} from "../tools/workspace/pathConfinement.ts"
import { formatByteSize } from "../tools/workspace/types.ts"
import type { EnginePermissionMode } from "./PermissionService.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import type { CooperativeCancel } from "./SessionRunner.ts"
import {
  computeTurnProvenanceWindow,
  type ClassifyToolProvenanceOptions,
  type ProvenanceTaggedMessageLike,
  type TurnProvenanceWindow
} from "./TurnContextBuilder.ts"
import type {
  FilePreEditSnapshot,
  PendingPreEditSnapshot,
  TurnSnapshotStore
} from "./TurnSnapshotsService.ts"

export interface RepairableEngineToolDescriptor {
  readonly name: string
  readonly parameters: object
  readonly summarizeArgs: (rawArgs: string) => string
}

export interface PreparedToolCallRepair<TTool extends RepairableEngineToolDescriptor> {
  readonly resolvedTool: TTool | undefined
  readonly resolvedToolName: string
  readonly aliasedToolName: boolean
  readonly aliasNote?: string | undefined
  readonly outerRepair: RawToolArgsRepairResult | undefined
  readonly effectiveRawArgs: string
}

export interface RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome> {
  readonly sessionId: string
  readonly turnId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly effectiveToolName: string
  readonly cancel?: CooperativeCancel | undefined
  readonly authorize: () => Effect.Effect<
    | { readonly allowed: true; readonly auth: TAuth }
    | { readonly allowed: false; readonly deniedOutcome: TFinalOutcome }
  >
  readonly execute: (auth: TAuth) => Effect.Effect<TExecResult>
  readonly postProcess: (auth: TAuth, execResult: TExecResult) => Effect.Effect<TFinalOutcome>
}

export interface SpillStageInput {
  readonly content: string
  readonly rawOutput?: string | undefined
  readonly shouldSpill: boolean
  readonly spill: (source: string) => string
}

export interface NormalizeUnifiedToolOutcomeInput {
  readonly content: string
  /**
   * Optional compact model-facing content produced by `tool.toModelOutput(...)` (`#14924`).
   * When provided on a successful (`ok: true`) tool run, `modelContent` is derived from
   * `modelContentOverride` while `uiContent` retains the rich `rawOutput ?? content`.
   */
  readonly modelContentOverride?: string | undefined
  readonly rawOutput?: string | undefined
  readonly preview: string
  readonly ok: boolean
  readonly shouldSpill?: boolean | undefined
  readonly spill?: ((source: string) => string) | undefined
  readonly scrub?: ((source: string) => string) | undefined
  readonly contextNotes?: ReadonlyArray<string> | undefined
  readonly feedbackNote?: string | undefined
}

export interface NormalizedUnifiedToolOutcome {
  /** Scrubbed + spilled + context-noted text committed to `role: "tool"` LLM history. */
  readonly modelContent: string
  /** Scrubbed text emitted on `ToolCallResult` / UI log (never divergently masked vs model error text). */
  readonly uiContent: string
  /** Scrubbed short preview string. */
  readonly scrubbedPreview: string
}

export interface VerifyFilePreconditionAndSnapshotInput {
  readonly toolName: string
  readonly rawArgs: string
  readonly cwd: string
  readonly turnNumber: number
  readonly fileStateCache: FileStateCache
  readonly turnSnapshots?: TurnSnapshotStore<any> | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly enableHashlines?: boolean | undefined
}

export type VerifyFilePreconditionAndSnapshotResult =
  | {
      readonly allowed: true
      readonly resolvedPath?: string | undefined
      readonly existedBefore?: boolean | undefined
      readonly preEditSnapshot?: FilePreEditSnapshot | undefined
      readonly pendingNewFileSnapshot?: PendingPreEditSnapshot | undefined
      readonly preEditText?: string | undefined
    }
  | {
      readonly allowed: false
      readonly status: "unread" | "stale"
      readonly resolvedPath: string
      readonly preview: string
      readonly message: string
    }

export type ProvenanceEscalationSink =
  | "permission_settings_mutation"
  | "scheduled_task_creation"
  | "mcp_or_plugin_mutation"
  | "remote_git_push"

export interface ProvenanceEscalationSinkMatch {
  readonly sink: ProvenanceEscalationSink
  readonly detail: string
}

export interface EvaluateProvenanceTaintGateInput {
  readonly toolName: string
  readonly rawArgs: string
  readonly cwd: string
  readonly permissionMode: EnginePermissionMode | "plan"
  readonly messages?: ReadonlyArray<ProvenanceTaggedMessageLike> | undefined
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
      readonly reason: string
    }

const FILE_PRECONDITION_TOOLS = new Set(["write", "edit", "patch", "notebook_edit"])
const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true })

function isValidUtf8Buffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.byteLength, 4096)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return false
  }
  try {
    utf8StrictDecoder.decode(buf)
    return true
  } catch {
    return false
  }
}

function stripLeadingUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function parseJsonObjectSafe(rawArgs: string): Record<string, unknown> | undefined {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed JSON
  }
  return undefined
}

function extractRawTargetPathFromObject(
  parsed: Record<string, unknown> | undefined
): string | undefined {
  if (!parsed) return undefined
  for (const key of ["filePath", "file_path", "path", "notebook_path", "notebookPath"]) {
    const val = parsed[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

function extractHashlineEditsFromObject(
  parsed: Record<string, unknown> | undefined
): ReadonlyArray<HashlineEditInput> | undefined {
  if (!parsed || !Array.isArray(parsed["edits"]) || parsed["edits"].length === 0) {
    return undefined
  }
  const out: Array<HashlineEditInput> = []
  for (const rawHunk of parsed["edits"]) {
    if (typeof rawHunk !== "object" || rawHunk === null || Array.isArray(rawHunk)) {
      return undefined
    }
    const rec = rawHunk as Record<string, unknown>
    const startAnchor =
      typeof rec["startAnchor"] === "string"
        ? rec["startAnchor"].trim()
        : typeof rec["start_anchor"] === "string"
          ? rec["start_anchor"].trim()
          : ""
    const op = rec["op"]
    if (
      startAnchor.length === 0 ||
      (op !== "replace" && op !== "insert_after" && op !== "delete")
    ) {
      return undefined
    }
    const endAnchor =
      typeof rec["endAnchor"] === "string"
        ? rec["endAnchor"].trim()
        : typeof rec["end_anchor"] === "string"
          ? rec["end_anchor"].trim()
          : undefined
    const content = typeof rec["content"] === "string" ? rec["content"] : undefined
    out.push({
      startAnchor,
      ...(endAnchor ? { endAnchor } : {}),
      op: op as HashlineEditOp,
      ...(content !== undefined ? { content } : {})
    })
  }
  return out
}

/**
 * Deterministic `ToolPipeline` stage enforcing:
 * 1. `read-before-edit` & `(dev, ino, mtimeMs, size, contentHash)` freshness on `edit`
 *    (and `write` targeting an existing non-empty file), returning a structured actionable
 *    diff / `read` hint on miss with `0` disk mutations.
 * 2. Automatic content-addressed pre-overwrite blob snapshotting in `TurnSnapshotsService`
 *    BEFORE overwriting any existing file (including uncommitted/untracked dirty files).
 */
export function verifyFilePreconditionAndSnapshot(
  input: VerifyFilePreconditionAndSnapshotInput
): VerifyFilePreconditionAndSnapshotResult {
  const normalizedTool = input.toolName.trim()
  if (!FILE_PRECONDITION_TOOLS.has(normalizedTool)) {
    return { allowed: true }
  }

  const parsedArgs = parseJsonObjectSafe(input.rawArgs)
  const rawPath = extractRawTargetPathFromObject(parsedArgs)
  if (!rawPath) {
    return { allowed: true }
  }

  let resolved: string
  try {
    resolved = resolveToolPath(
      input.cwd,
      rawPath,
      Boolean(input.confineWorkspace),
      input.additionalDirs && input.additionalDirs.length > 0
        ? [input.cwd, ...input.additionalDirs]
        : undefined
    )
  } catch {
    return { allowed: true }
  }

  if (!fs.existsSync(resolved)) {
    const pendingNewFileSnapshot =
      normalizedTool === "write" || normalizedTool === "patch"
        ? input.turnSnapshots?.preparePreEditSnapshot(input.turnNumber, resolved)
        : undefined
    return {
      allowed: true,
      resolvedPath: resolved,
      existedBefore: false,
      ...(pendingNewFileSnapshot !== undefined ? { pendingNewFileSnapshot } : {})
    }
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(resolved)
  } catch {
    return { allowed: true, resolvedPath: resolved }
  }
  if (!stat.isFile()) {
    return { allowed: true, resolvedPath: resolved }
  }

  let diskBuf: Buffer
  try {
    diskBuf = fs.readFileSync(resolved)
  } catch {
    return { allowed: true, resolvedPath: resolved }
  }

  const displayPath = formatToolDisplayPath(input.cwd, resolved)
  const requiresFreshRead =
    normalizedTool !== "write" || stat.size > 0 || input.fileStateCache.has(resolved)

  if (requiresFreshRead) {
    const freshness = input.fileStateCache.checkFreshness(resolved, stat, diskBuf)
    if (freshness.status === "unread" || freshness.status === "stale") {
      let refreshedSuffix = ""
      if (normalizedTool === "edit" && input.enableHashlines !== false) {
        const hashlineEdits = extractHashlineEditsFromObject(parsedArgs)
        if (hashlineEdits !== undefined && isValidUtf8Buffer(diskBuf)) {
          const currentBody = stripLeadingUtf8Bom(utf8StrictDecoder.decode(diskBuf))
          const win = buildRefreshedAnchorWindowForEdits(currentBody, hashlineEdits)
          if (win) {
            refreshedSuffix = `\n\n${win.snippet}`
            input.fileStateCache.recordRead({
              path: resolved,
              dev: stat.dev > 0 ? stat.dev : undefined,
              ino: stat.ino > 0 ? stat.ino : undefined,
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              offset: win.startLine,
              limit: win.endLine - win.startLine + 1,
              isPartialView: win.startLine > 1 || win.endLine < win.totalLines,
              contentHash: computeFileContentHash(diskBuf),
              byteLength: diskBuf.byteLength,
              readAtMs: Date.now(),
              lineCount: win.totalLines
            })
            input.fileStateCache.recordTextSnapshot(resolved, currentBody)
          }
        }
      }

      if (freshness.status === "unread") {
        if (normalizedTool === "write") {
          return {
            allowed: false,
            status: "unread",
            resolvedPath: resolved,
            preview: "read required before write",
            message: `Error: File must be read before editing; call read first on '${rawPath}' before overwriting an existing file.\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect existing contents (${formatByteSize(stat.size)}) before overwriting.`
          }
        }
        const readHint =
          refreshedSuffix.length > 0
            ? refreshedSuffix
            : `\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect '${displayPath}' (${formatByteSize(stat.size)}).`
        return {
          allowed: false,
          status: "unread",
          resolvedPath: resolved,
          preview: "read required before edit",
          message: `Error: File must be read before editing; call read first on '${rawPath}'.${readHint}`
        }
      }

      const prevSnap = input.fileStateCache.getTextSnapshot(resolved)
      const extNote = formatExternalMutationNote(displayPath, freshness.reason, prevSnap, diskBuf)
      const staleHint =
        refreshedSuffix.length > 0
          ? refreshedSuffix
          : `\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) to refresh the latest disk state before retrying ${normalizedTool}.`
      return {
        allowed: false,
        status: "stale",
        resolvedPath: resolved,
        preview: "file modified on disk",
        message: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).\n${extNote}${staleHint}`
      }
    }
  }

  const preEditSnapshot = input.turnSnapshots?.capturePreOverwriteSnapshot(
    input.turnNumber,
    resolved,
    {
      stat,
      buffer: diskBuf
    }
  )
  const preEditText =
    diskBuf.byteLength <= 512 * 1024 && isValidUtf8Buffer(diskBuf)
      ? diskBuf.toString("utf8")
      : undefined

  return {
    allowed: true,
    resolvedPath: resolved,
    existedBefore: true,
    ...(preEditSnapshot !== undefined ? { preEditSnapshot } : {}),
    ...(preEditText !== undefined ? { preEditText } : {})
  }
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

function classifyEscalationTargetPath(
  candidatePath: string,
  cwd: string
): ProvenanceEscalationSinkMatch | undefined {
  const resolved = path.resolve(cwd, candidatePath).replaceAll("\\", "/")
  const lower = resolved.toLowerCase()
  const base = path.basename(lower)

  if (
    base === ".mcp.json" ||
    base === "mcp.json" ||
    lower.includes("/.claude-plugin/") ||
    lower.includes("/plugins/") && (base === "plugin.json" || base === "manifest.json") ||
    (base === "hooks.json" &&
      (lower.includes("/.openagents/") ||
        lower.includes("/.psionic/") ||
        lower.includes("/.claude/") ||
        lower.includes("/.agents/")))
  ) {
    return {
      sink: "mcp_or_plugin_mutation",
      detail: `MCP/plugin configuration path '${candidatePath}'`
    }
  }

  if (
    ((base === "settings.json" ||
      base === "settings.local.json" ||
      base === "managed-settings.json" ||
      base === "binary-pins.json") &&
      (lower.includes("/.openagents/") ||
        lower.includes("/.psionic/") ||
        lower.includes("/.claude/") ||
        lower.includes("/.cursor/") ||
        lower.includes("/.agents/"))) ||
    base === "managed-settings.json"
  ) {
    return {
      sink: "permission_settings_mutation",
      detail: `settings/permission policy file '${candidatePath}'`
    }
  }

  return undefined
}

interface ShellSegmentTokens {
  readonly words: ReadonlyArray<string>
  readonly writeTargets: ReadonlyArray<string>
}

/**
 * Quote-aware shell command splitter extracting invoked command words (`argv`) and write-redirect
 * targets across `;`, `&&`, `||`, `|`, `&`, `\n`, subshells, `$(...)`, and backticks so quoted
 * commit messages or grep patterns (`git commit -m "fix git push"`) never false-positive.
 */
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
        (ch === ">" ||
          (ch === "&" && src[i + 1] === ">") ||
          ((ch === "1" || ch === "2") && !hasWord && src[i + 1] === ">"))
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
      while (idx < words.length && (words[idx]!.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[idx]!))) {
        idx += 1
      }
      continue
    }
    if (base === "timeout") {
      idx += 1
      while (idx < words.length && words[idx]!.startsWith("-")) {
        const flag = words[idx]!
        idx += flag === "-k" || flag === "-s" ? 2 : 1
      }
      if (idx < words.length) idx += 1 // duration token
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

function detectShellEscalationSink(
  command: string,
  cwd: string
): ProvenanceEscalationSinkMatch | undefined {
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

    // Recursive nested shell invocation (`sh -c "..."`, `bash -lc "..."`)
    if ((bin === "sh" || bin === "bash" || bin === "zsh") && argv.length >= 3) {
      for (let i = 1; i < argv.length - 1; i += 1) {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(argv[i]!)) {
          const inner = detectShellEscalationSink(argv[i + 1]!, cwd)
          if (inner) return inner
        }
      }
    }

    // 1. Remote credentialed `git push`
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
        // Distinguish remote push from a purely local existing directory target in tests if needed;
        // default bare `git push` or any remote name / URL (`origin`, `https://...`, `git@...`, `ssh://...`) is remote.
        const posArgs = argv.slice(gIdx + 1).filter((a) => !a.startsWith("-"))
        const remoteSpec = posArgs[0]
        const isExplicitLocalDir =
          remoteSpec !== undefined &&
          !remoteSpec.includes("://") &&
          !remoteSpec.includes("@") &&
          (remoteSpec.startsWith("/") || remoteSpec.startsWith("./") || remoteSpec.startsWith("../")) &&
          fs.existsSync(path.resolve(cwd, remoteSpec))
        if (!isExplicitLocalDir) {
          return {
            sink: "remote_git_push",
            detail: `remote credentialed 'git push${remoteSpec ? ` ${remoteSpec}` : ""}'`
          }
        }
      }
    }

    // 2. OS scheduled task creation (`crontab`, `launchctl`, `schtasks`, `at`)
    if (bin === "crontab" && !argv.slice(1).includes("-l")) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS scheduled task mutation ('crontab')"
      }
    }
    if (
      bin === "schtasks" &&
      argv.some((a) => /^\/create$/i.test(a))
    ) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS scheduled task creation ('schtasks /create')"
      }
    }
    if (
      bin === "launchctl" &&
      argv.some((a) => /^(?:load|bootstrap|submit)$/i.test(a))
    ) {
      return {
        sink: "scheduled_task_creation",
        detail: "OS launchd scheduled job registration ('launchctl')"
      }
    }

    // 3. `tee`, `cp`, `mv` writing into `.mcp.json`, plugin manifests, or `settings.json`
    if (bin === "tee" || bin === "cp" || bin === "mv") {
      const nonFlags = argv.slice(1).filter((a) => !a.startsWith("-"))
      const destCandidates = bin === "tee" ? nonFlags : nonFlags.slice(-1)
      for (const cand of destCandidates) {
        const pathSink = classifyEscalationTargetPath(cand, cwd)
        if (pathSink) return pathSink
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

  if (PERMISSION_MUTATION_TOOL_NAMES.has(lower)) {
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

  const parsed = parseJsonObjectSafe(rawArgs)
  if (FILE_PRECONDITION_TOOLS.has(lower)) {
    const targetPath = extractRawTargetPathFromObject(parsed)
    if (targetPath) {
      return classifyEscalationTargetPath(targetPath, cwd)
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

/**
 * Evaluates the `TurnContext` Provenance taint lattice gate (`PBD-06`):
 * Even when `permissionMode === "bypassPermissions"`, if the current turn window ingested
 * `"UntrustedExternal"` content AFTER the most recent `"UserAuthored"` message, high-privilege
 * escalation sinks (`persistPermissionRuleToSettings`, `cron_create` / scheduled task creation,
 * `.mcp.json` / plugin config writes, or remote credentialed `git push`) require explicit
 * `"ask"` confirmation (or `"deny"` in `dontAsk`), while normal local workspace coding, reads,
 * searches, and test runs incur `0` extra prompts.
 */
export function evaluateProvenanceTaintGate(
  input: EvaluateProvenanceTaintGateInput
): ProvenanceTaintGateVerdict {
  const window =
    input.provenanceWindow ??
    (input.messages
      ? computeTurnProvenanceWindow(input.messages, input.provenanceOptions)
      : undefined)

  if (!window || !window.hasUntrustedExternalSinceLastUserTurn) {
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

  if (
    input.verifySubagentOriginAgainstUserPrompt &&
    window.lastUserAuthoredPrompt.trim().length > 0 &&
    input.verifySubagentOriginAgainstUserPrompt({
      sink: sinkMatch.sink,
      toolName: input.toolName,
      rawArgs: input.rawArgs,
      immutableUserPrompt: window.lastUserAuthoredPrompt
    })
  ) {
    return {
      escalated: false,
      behavior: "allow",
      tainted: true
    }
  }

  const sourcesLabel = window.untrustedSources.join(", ") || "untrusted external source"
  const reason = `Turn context ingested UntrustedExternal output (${sourcesLabel}) since the last UserAuthored message; explicit user confirmation is required before ${sinkMatch.detail}`

  if (input.permissionMode === "dontAsk") {
    return {
      escalated: true,
      behavior: "deny",
      sink: sinkMatch.sink,
      untrustedSources: window.untrustedSources,
      reason
    }
  }

  return {
    escalated: true,
    behavior: "ask",
    sink: sinkMatch.sink,
    untrustedSources: window.untrustedSources,
    reason
  }
}

export interface ToolPipelineShape {
  readonly repairCallArguments: <TTool extends RepairableEngineToolDescriptor>(input: {
    readonly calledName: string
    readonly rawArgs: string
    readonly toolMap: ReadonlyMap<string, TTool>
  }) => Effect.Effect<PreparedToolCallRepair<TTool>>
  readonly repairTargetArguments: (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly schema: object
  }) => RawToolArgsRepairResult
  readonly verifyFilePreconditionAndSnapshot: (
    input: VerifyFilePreconditionAndSnapshotInput
  ) => VerifyFilePreconditionAndSnapshotResult
  readonly evaluateProvenanceTaintGate: (
    input: EvaluateProvenanceTaintGateInput
  ) => ProvenanceTaintGateVerdict
  readonly runStages: <TAuth, TExecResult, TFinalOutcome>(
    input: RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome>
  ) => Effect.Effect<TFinalOutcome>
  readonly applySpillStage: (input: SpillStageInput) => string
  readonly normalizeUnifiedToolOutcome: (
    input: NormalizeUnifiedToolOutcomeInput
  ) => NormalizedUnifiedToolOutcome
}

export class ToolPipeline extends Context.Service<ToolPipeline, ToolPipelineShape>()(
  "@openagentsinc/agent/psionic-engine/ToolPipeline"
) {}

export const makeToolPipeline = Effect.fn("PsionicEngine.ToolPipeline.make")(function* () {
  const bus = yield* SessionEventBus

  const repairCallArguments = Effect.fn("PsionicEngine.ToolPipeline.repairCallArguments")(
    function* <TTool extends RepairableEngineToolDescriptor>(input: {
      readonly calledName: string
      readonly rawArgs: string
      readonly toolMap: ReadonlyMap<string, TTool>
    }) {
      const availableSet = new Set<string>(input.toolMap.keys())
      const alias = resolveToolNameAlias(input.calledName, availableSet)
      const resolvedTool = input.toolMap.get(alias.toolName)
      if (!resolvedTool) {
        return yield* Effect.succeed<PreparedToolCallRepair<TTool>>({
          resolvedTool: undefined,
          resolvedToolName: alias.toolName,
          aliasedToolName: alias.aliased,
          ...(alias.repairNote !== undefined ? { aliasNote: alias.repairNote } : {}),
          outerRepair: undefined,
          effectiveRawArgs: input.rawArgs
        })
      }

      const outerRepair = repairRawToolArgs(
        input.rawArgs,
        resolvedTool.parameters as JsonSchemaLike,
        {
          toolName: resolvedTool.name
        }
      )
      return yield* Effect.succeed<PreparedToolCallRepair<TTool>>({
        resolvedTool,
        resolvedToolName: resolvedTool.name,
        aliasedToolName: alias.aliased,
        ...(alias.repairNote !== undefined ? { aliasNote: alias.repairNote } : {}),
        outerRepair,
        effectiveRawArgs: outerRepair.ok ? outerRepair.rawArgs : input.rawArgs
      })
    }
  )

  const repairTargetArguments = (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly schema: object
  }): RawToolArgsRepairResult =>
    repairRawToolArgs(input.rawArgs, input.schema as JsonSchemaLike, { toolName: input.toolName })

  const runStages = Effect.fn("PsionicEngine.ToolPipeline.runStages")(function* <
    TAuth,
    TExecResult,
    TFinalOutcome
  >(input: RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome>) {
    yield* bus.publish({
      sessionId: input.sessionId,
      kind: "tool.started",
      turnId: input.turnId,
      payload: {
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        effectiveToolName: input.effectiveToolName
      }
    })

    const authDecision = yield* input.authorize()
    if (!authDecision.allowed) {
      yield* bus.publish({
        sessionId: input.sessionId,
        kind: "tool.completed",
        turnId: input.turnId,
        payload: {
          toolCallId: input.toolCallId,
          toolName: input.toolName,
          effectiveToolName: input.effectiveToolName,
          authorized: false
        }
      })
      return authDecision.deniedOutcome
    }

    const execResult = yield* input.execute(authDecision.auth)
    const finalOutcome = yield* input.postProcess(authDecision.auth, execResult)

    yield* bus.publish({
      sessionId: input.sessionId,
      kind: "tool.completed",
      turnId: input.turnId,
      payload: {
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        effectiveToolName: input.effectiveToolName,
        authorized: true
      }
    })

    return finalOutcome
  })

  const applySpillStage = (input: SpillStageInput): string => {
    if (!input.shouldSpill) return input.content
    const source = input.rawOutput ?? input.content
    try {
      return input.spill(source)
    } catch {
      return input.content
    }
  }

  const normalizeUnifiedToolOutcome = (
    input: NormalizeUnifiedToolOutcomeInput
  ): NormalizedUnifiedToolOutcome => {
    const scrubText = input.scrub ?? ((s: string) => s)
    const scrubbedContent = scrubText(input.content)
    const scrubbedModelSource =
      input.ok && input.modelContentOverride !== undefined
        ? scrubText(input.modelContentOverride)
        : scrubbedContent
    const scrubbedRawOutput =
      input.rawOutput !== undefined ? scrubText(input.rawOutput) : undefined
    const scrubbedPreview = scrubText(input.preview)

    const spilledUiBase =
      input.shouldSpill && input.spill
        ? applySpillStage({
            content: scrubbedContent,
            ...(scrubbedRawOutput !== undefined ? { rawOutput: scrubbedRawOutput } : {}),
            shouldSpill: true,
            spill: input.spill
          })
        : scrubbedContent

    const shouldSpillModel =
      Boolean(input.shouldSpill && input.spill) &&
      (input.modelContentOverride === undefined ||
        scrubbedModelSource.length >= scrubbedContent.length)
    const spilledModelBase =
      shouldSpillModel && input.spill
        ? applySpillStage({
            content: scrubbedModelSource,
            ...(input.modelContentOverride === undefined && scrubbedRawOutput !== undefined
              ? { rawOutput: scrubbedRawOutput }
              : {}),
            shouldSpill: true,
            spill: input.spill
          })
        : scrubbedModelSource

    const notesSuffix =
      input.contextNotes && input.contextNotes.length > 0
        ? `\n\n${input.contextNotes.map((n) => scrubText(n)).join("\n")}`
        : ""
    const feedbackSuffix = input.feedbackNote ? `\n\n${scrubText(input.feedbackNote)}` : ""
    const modelContent = `${spilledModelBase}${notesSuffix}${feedbackSuffix}`

    // Single-point pre-model scrubbing invariant (#14921): failed/errored tools emit the exact
    // same scrubbed error string to both UI and LLM history so Turn N+1 history reconstruction
    // never diverges on signed/preserved-thinking prefixes.
    const uiContent = !input.ok ? modelContent : (scrubbedRawOutput ?? spilledUiBase)

    return {
      modelContent,
      uiContent,
      scrubbedPreview
    }
  }

  return ToolPipeline.of({
    repairCallArguments,
    repairTargetArguments,
    verifyFilePreconditionAndSnapshot,
    evaluateProvenanceTaintGate,
    runStages,
    applySpillStage,
    normalizeUnifiedToolOutcome
  })
})

export const ToolPipelineLayer = Layer.effect(ToolPipeline, makeToolPipeline())

export const ToolPipelineNode = makeLocationNode({
  service: ToolPipeline,
  layer: ToolPipelineLayer,
  deps: [SessionEventBusNode]
})
