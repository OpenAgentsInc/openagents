/**
 * Sealed plan capability envelopes (`SealedPlanPermissionCeiling`), build-config mutation
 * classifier, permission mode/approval helpers, and persisted `settings.json` permission
 * rule loader/writer for `PsionicEngine` (`TC-03` / `#14956`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { confineToAllowedRoots } from "../../tools/workspace/pathConfinement.ts"

const PersistedRuleBehaviorSchema = Schema.Literals(["allow", "deny", "ask"])
export type PersistedRuleBehavior = typeof PersistedRuleBehaviorSchema.Type
export type PersistedRuleSource =
  | "policy"
  | "cli"
  | "localSettings"
  | "projectSettings"
  | "userSettings"
  | "session"

export interface PersistedPermissionRuleShape {
  readonly toolName: string
  readonly behavior: PersistedRuleBehavior
  readonly source: PersistedRuleSource
  readonly pattern?: string
}

export const AgentPermissionMode = Schema.Literals([
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "plan",
  "bypassPermissions"
])
export type AgentPermissionMode = typeof AgentPermissionMode.Type
export type ExtendedAgentPermissionMode = AgentPermissionMode
export type ToolApprovalDecisionKind = "allow" | "allow-session" | "deny"
export type ToolApprovalDecision = ToolApprovalDecisionKind

export const PermissionUpdateScope = Schema.Literals([
  "session",
  "localSettings",
  "projectSettings",
  "userSettings"
])
export type PermissionUpdateScope = typeof PermissionUpdateScope.Type

export interface PermissionUpdate<TRule = PersistedPermissionRuleShape> {
  readonly action: "addRule" | "removeRule" | "setMode"
  readonly rule?: TRule | undefined
  readonly scope?: PermissionUpdateScope | undefined
  readonly mode?: AgentPermissionMode | undefined
}

export interface StructuredToolApprovalDecision<TRule = PersistedPermissionRuleShape> {
  readonly kind: ToolApprovalDecisionKind
  readonly feedback?: string | undefined
  readonly permissionUpdates?: ReadonlyArray<PermissionUpdate<TRule>> | undefined
  readonly updatedInput?: Readonly<Record<string, unknown>> | undefined
  readonly switchToMode?: AgentPermissionMode | undefined
}

export type ToolApprovalResult<TRule = PersistedPermissionRuleShape> =
  | ToolApprovalDecision
  | StructuredToolApprovalDecision<TRule>

export function normalizeToolApprovalDecision<TRule = PersistedPermissionRuleShape>(
  result: ToolApprovalResult<TRule>
): StructuredToolApprovalDecision<TRule> {
  if (typeof result === "string") return { kind: result }
  const trimmedFeedback = result.feedback?.trim()
  return {
    kind: result.kind,
    ...(trimmedFeedback && trimmedFeedback.length > 0 ? { feedback: trimmedFeedback } : {}),
    ...(result.permissionUpdates && result.permissionUpdates.length > 0
      ? { permissionUpdates: result.permissionUpdates }
      : {}),
    ...(result.updatedInput !== undefined ? { updatedInput: result.updatedInput } : {}),
    ...(result.switchToMode !== undefined ? { switchToMode: result.switchToMode } : {})
  }
}

export function toLegacyToolApprovalDecision<TRule = PersistedPermissionRuleShape>(
  result: ToolApprovalResult<TRule>
): ToolApprovalDecision {
  return typeof result === "string" ? result : result.kind
}

export function formatApprovalFeedbackForModel<TRule = PersistedPermissionRuleShape>(
  result: ToolApprovalResult<TRule>,
  toolName: string
): string | undefined {
  const normalized = normalizeToolApprovalDecision(result)
  if (!normalized.feedback) return undefined
  return normalized.kind === "deny"
    ? `User denied ${toolName} with feedback: ${normalized.feedback}`
    : `User approved ${toolName} with guidance: ${normalized.feedback}`
}

export function parseAgentPermissionMode(raw: string): AgentPermissionMode | undefined {
  switch (raw.trim().toLowerCase()) {
    case "auto":
      return "auto"
    case "ask":
      return "ask"
    case "manual":
      return "manual"
    case "acceptedits":
    case "accept-edits":
    case "accept_edits":
      return "acceptEdits"
    case "dontask":
    case "dont-ask":
    case "dont_ask":
      return "dontAsk"
    case "plan":
      return "plan"
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions":
      return "bypassPermissions"
    default:
      return undefined
  }
}

export function toContractPermissionMode(
  mode: AgentPermissionMode
): Exclude<AgentPermissionMode, "ask" | "plan"> {
  if (mode === "ask") return "manual"
  if (mode === "plan") return "dontAsk"
  return mode
}

export function nextPermissionMode(current: AgentPermissionMode): AgentPermissionMode {
  return Match.value(current).pipe(
    Match.when("bypassPermissions", () => "ask" as const),
    Match.when("auto", () => "ask" as const),
    Match.when("ask", () => "bypassPermissions" as const),
    Match.when("manual", () => "bypassPermissions" as const),
    Match.when("acceptEdits", () => "ask" as const),
    Match.when("dontAsk", () => "bypassPermissions" as const),
    Match.when("plan", () => "ask" as const),
    Match.exhaustive
  )
}

export function formatPermissionModeLabel(mode: AgentPermissionMode): string {
  return Match.value(mode).pipe(
    Match.when("auto", () => "auto"),
    Match.when("ask", () => "ask before edits"),
    Match.when("manual", () => "manual (ask before edits)"),
    Match.when("acceptEdits", () => "acceptEdits (auto file edits)"),
    Match.when("dontAsk", () => "dontAsk (deny unapproved)"),
    Match.when("plan", () => "plan (read-only)"),
    Match.when("bypassPermissions", () => "bypassPermissions (rules only)"),
    Match.exhaustive
  )
}

export function permissionModeRank(mode: AgentPermissionMode): number {
  return Match.value(mode).pipe(
    Match.when("bypassPermissions", () => -1),
    Match.when("auto", () => 0),
    Match.when("acceptEdits", () => 1),
    Match.when("ask", () => 2),
    Match.when("manual", () => 2),
    Match.when("dontAsk", () => 3),
    Match.when("plan", () => 4),
    Match.exhaustive
  )
}

export function enforcePermissionFloor(
  floor: AgentPermissionMode,
  requested?: AgentPermissionMode
): AgentPermissionMode {
  if (requested === undefined) return floor
  return permissionModeRank(requested) >= permissionModeRank(floor) ? requested : floor
}

export function isFileEditToolName(name: string): boolean {
  return name === "write" || name === "edit" || name === "patch" || name === "notebook_edit"
}

export function isMutatingToolName(name: string, readOnly: boolean): boolean {
  if (readOnly) return false
  return isFileEditToolName(name) || name === "bash" || name.startsWith("mcp__")
}

export const SAFE_PLAN_DEV_REDIRECTS: ReadonlySet<string> = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "&1",
  "&2"
])

export const SAFE_STDOUT_STDERR_REDIRECT_OPS: ReadonlySet<string> = new Set([
  ">",
  ">>",
  ">|",
  "1>",
  "1>>",
  "1>|",
  "2>",
  "2>>",
  "2>|",
  "&>",
  "&>>"
])

function verifyNoExternalSymlinkUnderTmp(absTmpTarget: string): boolean {
  const realTmpRoot = fs.existsSync("/tmp") ? fs.realpathSync("/tmp") : "/tmp"
  const segments = absTmpTarget
    .slice("/tmp/".length)
    .split("/")
    .filter((s) => s.length > 0)
  if (segments.length === 0) return false
  let cur = realTmpRoot
  for (const seg of segments) {
    if (seg === "." || seg === "..") return false
    const next = path.join(cur, seg)
    let stat: fs.Stats | undefined
    try {
      stat = fs.lstatSync(next)
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "ELOOP") return false
      stat = undefined
    }
    if (!stat) {
      cur = next
      continue
    }
    if (stat.isSymbolicLink()) {
      try {
        const rawLink = fs.readlinkSync(next)
        const resolved = path.resolve(path.dirname(next), rawLink)
        const relToRealTmp = path.relative(realTmpRoot, resolved)
        const relToSlashTmp = path.relative("/tmp", resolved)
        const insideTmp =
          (relToRealTmp !== "" &&
            !relToRealTmp.startsWith("..") &&
            !path.isAbsolute(relToRealTmp)) ||
          (relToSlashTmp !== "" &&
            !relToSlashTmp.startsWith("..") &&
            !path.isAbsolute(relToSlashTmp))
        if (!insideTmp) return false
        cur = resolved
      } catch {
        return false
      }
      continue
    }
    cur = next
  }
  return true
}

export function isSafePlanRedirectTarget(target: string): boolean {
  const trimmed = target.trim()
  if (trimmed.length === 0 || trimmed.includes("\0")) return false
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
      ? trimmed.slice(1, -1)
      : trimmed
  if (SAFE_PLAN_DEV_REDIRECTS.has(unquoted)) return true
  if (!unquoted.startsWith("/tmp/") || /[\s$`*?[\]{}~\\;|&<>()]/.test(unquoted)) return false
  const rawParts = unquoted.split("/")
  if (rawParts.some((p) => p === "..")) return false
  const nonEmptyAfterTmp = rawParts.slice(2).filter((p) => p.length > 0 && p !== ".")
  return (
    nonEmptyAfterTmp.length > 0 &&
    verifyNoExternalSymlinkUnderTmp(`/tmp/${nonEmptyAfterTmp.join("/")}`)
  )
}

export const BUILD_CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  "package.json",
  "makefile",
  "gnumakefile",
  "justfile",
  "taskfile.yml",
  "taskfile.yaml",
  "cargo.toml",
  "build.rs",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "tox.ini",
  "noxfile.py",
  "pom.xml",
  "gradlew",
  "gradlew.bat",
  "mvnw",
  "mvnw.cmd",
  ".gitmodules",
  "cmakelists.txt",
  "workspace",
  "workspace.bazel",
  "build.bazel",
  "flake.nix",
  "shell.nix"
])

export function isBuildConfigFilePath(filePath: string): boolean {
  const trimmed = filePath.trim().replace(/\\/g, "/").replace(/\/+$/, "")
  if (trimmed.length === 0) return false
  const base = (trimmed.split("/").pop() ?? trimmed).toLowerCase()
  return (
    BUILD_CONFIG_BASENAMES.has(base) ||
    base.startsWith("build.gradle") ||
    base.startsWith("settings.gradle") ||
    /^\.github\/workflows\/.+\.ya?ml$/i.test(trimmed)
  )
}

export type ShellAutoApprovalEscapeKind =
  | "parse_error"
  | "command_substitution"
  | "backtick_substitution"
  | "process_substitution"
  | "subshell"
  | "eval"
  | "shell_c"
  | "unsafe_chaining"

export interface ShellAutoApprovalEscapeCheck {
  readonly escaped: boolean
  readonly kind?: ShellAutoApprovalEscapeKind | undefined
  readonly detail?: string | undefined
}

const SHELL_INTERPRETER_BINS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "ash",
  "csh",
  "tcsh"
])
const TRANSPARENT_EXEC_WRAPPERS: ReadonlySet<string> = new Set([
  "env",
  "command",
  "builtin",
  "nohup",
  "nice",
  "time",
  "exec"
])

export function scanQuoteAwareRawShellEscapes(
  src: string
): ShellAutoApprovalEscapeCheck | undefined {
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "'") {
      const close = src.indexOf("'", i + 1)
      if (close === -1) {
        return { escaped: true, kind: "parse_error", detail: "Unterminated single quote" }
      }
      i = close + 1
      continue
    }
    if (ch === "$" && src[i + 1] === "'") {
      i += 2
      let closed = false
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2
          continue
        }
        if (src[i] === "'") {
          i += 1
          closed = true
          break
        }
        i += 1
      }
      if (!closed) {
        return { escaped: true, kind: "parse_error", detail: "Unterminated ANSI-C quote" }
      }
      continue
    }
    if (ch === '"') {
      i += 1
      let closedDq = false
      while (i < src.length) {
        const dch = src[i]!
        if (dch === "\\") {
          i += 2
          continue
        }
        if (dch === "$" && src[i + 1] === "(") {
          return {
            escaped: true,
            kind: "command_substitution",
            detail: "Command substitution $(...) inside double quotes"
          }
        }
        if (dch === "`") {
          return {
            escaped: true,
            kind: "backtick_substitution",
            detail: "Backtick command substitution inside double quotes"
          }
        }
        if (dch === '"') {
          i += 1
          closedDq = true
          break
        }
        i += 1
      }
      if (!closedDq) {
        return { escaped: true, kind: "parse_error", detail: "Unterminated double quote" }
      }
      continue
    }
    if (
      ch === "#" &&
      (i === 0 || src[i - 1] === " " || src[i - 1] === "\t" || src[i - 1] === "\n")
    ) {
      const nl = src.indexOf("\n", i)
      i = nl === -1 ? src.length : nl + 1
      continue
    }
    if (ch === "$" && src[i + 1] === "(") {
      return {
        escaped: true,
        kind: "command_substitution",
        detail: "Command substitution $(...) cannot be auto-approved via prefix rules"
      }
    }
    if (ch === "`") {
      return {
        escaped: true,
        kind: "backtick_substitution",
        detail: "Backtick command substitution `...` cannot be auto-approved via prefix rules"
      }
    }
    if ((ch === "<" || ch === ">" || ch === "=") && src[i + 1] === "(") {
      if (ch !== "=" || i === 0 || /[\s=:]/.test(src[i - 1]!)) {
        return {
          escaped: true,
          kind: "process_substitution",
          detail: `Process substitution ${ch}(...) cannot be auto-approved via prefix rules`
        }
      }
    }
    i += 1
  }
  return undefined
}

export function unwrapSubcommandArgv(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0
  while (idx < argv.length) {
    const raw = argv[idx]!
    const base = (raw.includes("/") ? (raw.split("/").pop() ?? raw) : raw).toLowerCase()
    if (!TRANSPARENT_EXEC_WRAPPERS.has(base)) break
    idx += 1
    while (idx < argv.length) {
      const tok = argv[idx]!
      if (tok === "--") {
        idx += 1
        break
      }
      if (tok.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
        idx += 1
        continue
      }
      break
    }
  }
  return argv.slice(idx)
}

export function detectEvalOrShellDashC(sub: {
  readonly argv: ReadonlyArray<string>
}): ShellAutoApprovalEscapeCheck | undefined {
  const unwrapped = unwrapSubcommandArgv(sub.argv)
  if (unwrapped.length === 0) return undefined
  const rawExe = unwrapped[0]!
  const baseExe = (
    rawExe.includes("/") ? (rawExe.split("/").pop() ?? rawExe) : rawExe
  ).toLowerCase()
  if (baseExe === "eval") {
    return {
      escaped: true,
      kind: "eval",
      detail: "'eval' execution escape cannot be auto-approved via prefix rules"
    }
  }
  if (SHELL_INTERPRETER_BINS.has(baseExe)) {
    for (let i = 1; i < unwrapped.length; i += 1) {
      const arg = unwrapped[i]!
      if (arg === "--") break
      if (arg === "-c" || arg === "--command" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg)) {
        return {
          escaped: true,
          kind: "shell_c",
          detail: `'${baseExe} ${arg}' subshell execution cannot be auto-approved via prefix rules`
        }
      }
      if (!arg.startsWith("-")) break
    }
  }
  return undefined
}

export interface SealedPlanPermissionCeilingSpec {
  readonly planId?: string | undefined
  readonly planText?: string | undefined
  readonly allowedWriteGlobs: ReadonlyArray<string>
  readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>
  readonly allowReadOnlyTools?: boolean | undefined
}

export interface SealedPlanPermissionCeiling {
  readonly version: 1
  readonly planId: string
  readonly planContentSha256: string
  readonly envelopeSha256: string
  readonly sealedAtMs: number
  readonly allowedWriteGlobs: ReadonlyArray<string>
  readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>
  readonly allowReadOnlyTools: boolean
}

function sha256Hex(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex")
}

function normalizeFrozenStringList(items: ReadonlyArray<string>): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const raw of items) {
    const trimmed = raw.trim()
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return Object.freeze(out)
}

function computeCeilingEnvelopeDigest(fields: {
  readonly version: 1
  readonly planId: string
  readonly planContentSha256: string
  readonly sealedAtMs: number
  readonly allowedWriteGlobs: ReadonlyArray<string>
  readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>
  readonly allowReadOnlyTools: boolean
}): string {
  return sha256Hex(
    JSON.stringify({
      version: fields.version,
      planId: fields.planId,
      planContentSha256: fields.planContentSha256,
      sealedAtMs: fields.sealedAtMs,
      allowedWriteGlobs: [...fields.allowedWriteGlobs],
      allowedBashPrefixes: [...fields.allowedBashPrefixes],
      networkAllowlist: [...fields.networkAllowlist],
      allowReadOnlyTools: fields.allowReadOnlyTools
    })
  )
}

export function createSealedPlanPermissionCeiling(
  spec: SealedPlanPermissionCeilingSpec,
  nowMs: number = Date.now()
): SealedPlanPermissionCeiling {
  const planId = spec.planId?.trim() || `plan-${crypto.randomBytes(6).toString("hex")}`
  const planContentSha256 = sha256Hex(spec.planText ?? "")
  const allowedWriteGlobs = normalizeFrozenStringList(spec.allowedWriteGlobs)
  const allowedBashPrefixes = normalizeFrozenStringList(spec.allowedBashPrefixes)
  const networkAllowlist = normalizeFrozenStringList(
    spec.networkAllowlist.map((h) => h.trim().toLowerCase())
  )
  const allowReadOnlyTools = spec.allowReadOnlyTools !== false
  const sealedAtMs = Math.floor(nowMs)
  const envelopeSha256 = computeCeilingEnvelopeDigest({
    version: 1,
    planId,
    planContentSha256,
    sealedAtMs,
    allowedWriteGlobs,
    allowedBashPrefixes,
    networkAllowlist,
    allowReadOnlyTools
  })
  return Object.freeze({
    version: 1 as const,
    planId,
    planContentSha256,
    envelopeSha256,
    sealedAtMs,
    allowedWriteGlobs,
    allowedBashPrefixes,
    networkAllowlist,
    allowReadOnlyTools
  })
}

export function verifySealedPlanPermissionCeiling(
  ceiling: SealedPlanPermissionCeiling,
  expectedPlanText?: string
): boolean {
  if (
    !ceiling ||
    ceiling.version !== 1 ||
    typeof ceiling.envelopeSha256 !== "string" ||
    ceiling.envelopeSha256.length !== 64
  ) {
    return false
  }
  if (expectedPlanText !== undefined) {
    const aBuf = Buffer.from(sha256Hex(expectedPlanText), "utf8")
    const bBuf = Buffer.from(ceiling.planContentSha256, "utf8")
    if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) return false
  }
  const expectedBuf = Buffer.from(
    computeCeilingEnvelopeDigest({
      version: 1,
      planId: ceiling.planId,
      planContentSha256: ceiling.planContentSha256,
      sealedAtMs: ceiling.sealedAtMs,
      allowedWriteGlobs: ceiling.allowedWriteGlobs,
      allowedBashPrefixes: ceiling.allowedBashPrefixes,
      networkAllowlist: ceiling.networkAllowlist,
      allowReadOnlyTools: ceiling.allowReadOnlyTools
    }),
    "utf8"
  )
  const providedBuf = Buffer.from(ceiling.envelopeSha256, "utf8")
  return (
    expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)
  )
}

function compileCeilingPathGlob(globPattern: string): RegExp {
  const norm = globPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  let regexStr = "^"
  let i = 0
  while (i < norm.length) {
    const ch = norm[i]!
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        regexStr += "(?:.+/)?"
        i += 3
        continue
      }
      regexStr += ".*"
      i += 2
      continue
    }
    if (ch === "*") {
      regexStr += "[^/]*"
      i += 1
      continue
    }
    if (ch === "?") {
      regexStr += "[^/]"
      i += 1
      continue
    }
    regexStr += /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
    i += 1
  }
  return new RegExp(`${regexStr}$`)
}

export function matchesCeilingWriteGlobs(
  targetFilePath: string,
  cwd: string,
  allowedWriteGlobs: ReadonlyArray<string>
): boolean {
  if (allowedWriteGlobs.length === 0) return false
  let relPosix: string
  try {
    if (fs.existsSync(cwd)) {
      const confined = confineToAllowedRoots(cwd, targetFilePath)
      relPosix = path.relative(fs.realpathSync(cwd), confined).replace(/\\/g, "/")
    } else {
      const absCwd = path.resolve(cwd)
      const absTarget = path.isAbsolute(targetFilePath)
        ? path.resolve(targetFilePath)
        : path.resolve(absCwd, targetFilePath)
      relPosix = path.relative(absCwd, absTarget).replace(/\\/g, "/")
    }
  } catch {
    return false
  }
  if (relPosix.length === 0 || relPosix.startsWith("..") || path.isAbsolute(relPosix)) return false
  return allowedWriteGlobs.some((glob) => compileCeilingPathGlob(glob).test(relPosix))
}

export function matchesCeilingCommandPrefix(
  commandText: string,
  allowedPrefixes: ReadonlyArray<string>
): boolean {
  const cleanCmd = commandText.trim()
  if (cleanCmd.length === 0 || allowedPrefixes.length === 0) return false
  for (const rawPrefix of allowedPrefixes) {
    const prefix = rawPrefix.trim()
    if (prefix.length === 0) continue
    if (prefix.endsWith("*")) {
      const stem = prefix.slice(0, -1).trimEnd()
      if (stem.length === 0 || cleanCmd === stem || cleanCmd.startsWith(`${stem} `)) return true
    } else if (cleanCmd === prefix || cleanCmd.startsWith(`${prefix} `)) {
      return true
    }
  }
  return false
}

export function matchesCeilingNetworkAllowlist(
  rawUrlOrHost: string,
  networkAllowlist: ReadonlyArray<string>
): boolean {
  if (networkAllowlist.length === 0) return false
  let host: string
  try {
    host = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrlOrHost.trim())
      ? new URL(rawUrlOrHost.trim()).hostname.toLowerCase()
      : rawUrlOrHost.trim().toLowerCase().split("/")[0]!.split(":")[0]!
  } catch {
    return false
  }
  if (!host) return false
  for (const entry of networkAllowlist) {
    const clean = entry.trim().toLowerCase()
    if (!clean) continue
    if (clean === "*" || host === clean) return true
    if (clean.startsWith("*.")) {
      const domain = clean.slice(2)
      if (domain.length > 0 && host.endsWith(`.${domain}`)) return true
    }
  }
  return false
}

const URL_IN_TEXT_RE = /\b(?:https?|wss?):\/\/[^\s"'`<>)\]]+/gi
export function extractUrlsFromText(text: string): ReadonlyArray<string> {
  const urls: Array<string> = []
  URL_IN_TEXT_RE.lastIndex = 0
  let m = URL_IN_TEXT_RE.exec(text)
  while (m !== null) {
    urls.push(m[0]!)
    m = URL_IN_TEXT_RE.exec(text)
  }
  return urls
}

export function parsePermissionRuleSpec<
  TBehavior extends string = PersistedRuleBehavior,
  TSource extends string = PersistedRuleSource
>(
  spec: string,
  behavior: TBehavior,
  source: TSource
):
  | {
      readonly toolName: string
      readonly behavior: TBehavior
      readonly source: TSource
      readonly pattern?: string
    }
  | undefined {
  const trimmed = spec.trim()
  if (trimmed.length === 0) return undefined

  const parenMatch = /^([a-zA-Z0-9_*?/-]+)\(([\s\S]+)\)$/.exec(trimmed)
  if (parenMatch) {
    const toolName = parenMatch[1]!.trim()
    const pattern = parenMatch[2]!.trim()
    if (toolName.length === 0) return undefined
    return pattern.length > 0
      ? { toolName, behavior, source, pattern }
      : { toolName, behavior, source }
  }

  const colonIdx = trimmed.indexOf(":")
  if (colonIdx > 0) {
    const toolName = trimmed.slice(0, colonIdx).trim()
    const pattern = trimmed.slice(colonIdx + 1).trim()
    if (toolName.length > 0 && /^[a-zA-Z0-9_*?/-]+$/.test(toolName)) {
      return pattern.length > 0
        ? { toolName, behavior, source, pattern }
        : { toolName, behavior, source }
    }
  }
  return { toolName: trimmed, behavior, source }
}

const RawRuleObjectSchema = Schema.Struct({
  toolName: Schema.NonEmptyString,
  behavior: PersistedRuleBehaviorSchema,
  pattern: Schema.optionalKey(Schema.String)
})

const SettingsPermissionsSchema = Schema.Struct({
  permissions: Schema.optionalKey(
    Schema.Struct({
      rules: Schema.optionalKey(Schema.Array(RawRuleObjectSchema)),
      allow: Schema.optionalKey(Schema.Array(Schema.String)),
      ask: Schema.optionalKey(Schema.Array(Schema.String)),
      deny: Schema.optionalKey(Schema.Array(Schema.String)),
      additionalDirectories: Schema.optionalKey(Schema.Array(Schema.String))
    })
  )
})
const SettingsPermissionsFromJson = Schema.fromJsonString(SettingsPermissionsSchema)

export function parsePermissionRulesFromSettingsJson<TSource extends string = PersistedRuleSource>(
  rawJson: string,
  source: TSource
): ReadonlyArray<{
  readonly toolName: string
  readonly behavior: PersistedRuleBehavior
  readonly source: TSource
  readonly pattern?: string
}> {
  const decoded = Schema.decodeOption(SettingsPermissionsFromJson)(rawJson)
  if (Option.isNone(decoded)) return []
  const perms = decoded.value.permissions
  if (!perms) return []

  const rules: Array<{
    readonly toolName: string
    readonly behavior: PersistedRuleBehavior
    readonly source: TSource
    readonly pattern?: string
  }> = []
  if (perms.rules) {
    for (const r of perms.rules) {
      rules.push(
        r.pattern !== undefined
          ? { toolName: r.toolName, behavior: r.behavior, source, pattern: r.pattern }
          : { toolName: r.toolName, behavior: r.behavior, source }
      )
    }
  }
  const addShorthand = (
    list: ReadonlyArray<string> | undefined,
    behavior: PersistedRuleBehavior
  ): void => {
    if (!list) return
    for (const item of list) {
      const parsed = parsePermissionRuleSpec(item, behavior, source)
      if (parsed) rules.push(parsed)
    }
  }
  addShorthand(perms.deny, "deny")
  addShorthand(perms.ask, "ask")
  addShorthand(perms.allow, "allow")
  return rules
}

export function parseAdditionalDirectoriesFromSettingsJson(rawJson: string): ReadonlyArray<string> {
  const decoded = Schema.decodeOption(SettingsPermissionsFromJson)(rawJson)
  if (Option.isNone(decoded)) return []
  const dirs = decoded.value.permissions?.additionalDirectories
  return dirs ? dirs.map((d) => d.trim()).filter((d) => d.length > 0) : []
}

export function loadPersistedPermissionRules(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
}): ReadonlyArray<PersistedPermissionRuleShape> {
  const home = options.homeDir ?? os.homedir()
  const trustedWorkspace = options.trustedWorkspace !== false
  const managedPath =
    options.managedSettingsPath ??
    (process.platform === "darwin"
      ? "/Library/Application Support/OpenAgents/managed-settings.json"
      : "/etc/openagents/managed-settings.json")

  const sources: Array<{ readonly filePath: string; readonly source: PersistedRuleSource }> = [
    { filePath: managedPath, source: "policy" },
    {
      filePath: path.join(options.cwd, ".openagents", "settings.local.json"),
      source: "localSettings"
    },
    { filePath: path.join(options.cwd, ".psionic", "settings.local.json"), source: "localSettings" }
  ]
  if (trustedWorkspace) {
    sources.push(
      {
        filePath: path.join(options.cwd, ".openagents", "settings.json"),
        source: "projectSettings"
      },
      { filePath: path.join(options.cwd, ".psionic", "settings.json"), source: "projectSettings" }
    )
  }
  sources.push({
    filePath: path.join(home, ".openagents", "psionic-code", "settings.json"),
    source: "userSettings"
  })

  const collected: Array<PersistedPermissionRuleShape> = []
  for (const entry of sources) {
    try {
      if (!fs.existsSync(entry.filePath)) continue
      collected.push(
        ...parsePermissionRulesFromSettingsJson(
          fs.readFileSync(entry.filePath, "utf8"),
          entry.source
        )
      )
    } catch {
      /* Ignore unreadable settings file */
    }
  }
  return collected
}

export function formatPermissionRuleSpec(rule: {
  readonly toolName: string
  readonly pattern?: string | undefined
}): string {
  const pat = rule.pattern?.trim()
  return !pat || pat.length === 0 ? rule.toolName : `${rule.toolName}:${pat}`
}

export function resolvePermissionSettingsFilePath(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
}): string {
  if (options.scope === "localSettings") {
    return path.join(options.cwd, ".psionic", "settings.local.json")
  }
  if (options.scope === "projectSettings") {
    return path.join(options.cwd, ".psionic", "settings.json")
  }
  return path.join(options.homeDir ?? os.homedir(), ".openagents", "psionic-code", "settings.json")
}

export interface PersistPermissionRuleResult {
  readonly filePath: string
  readonly spec: string
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly added: boolean
}

export function persistPermissionRuleToSettings(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly rule: PersistedPermissionRuleShape
}): PersistPermissionRuleResult {
  const filePath = resolvePermissionSettingsFilePath({
    cwd: options.cwd,
    homeDir: options.homeDir,
    scope: options.scope
  })
  const spec = formatPermissionRuleSpec(options.rule)
  const bucket = options.rule.behavior

  let rootObj: Record<string, unknown> = {}
  if (fs.existsSync(filePath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        rootObj = { ...(parsed as Record<string, unknown>) }
      }
    } catch {
      rootObj = {}
    }
  }

  const existingPerms =
    typeof rootObj["permissions"] === "object" &&
    rootObj["permissions"] !== null &&
    !Array.isArray(rootObj["permissions"])
      ? { ...(rootObj["permissions"] as Record<string, unknown>) }
      : {}

  const existingList = Array.isArray(existingPerms[bucket])
    ? (existingPerms[bucket] as Array<unknown>).filter(
        (item): item is string => typeof item === "string"
      )
    : []

  const alreadyPresent = existingList.includes(spec)
  existingPerms[bucket] = alreadyPresent ? existingList : [...existingList, spec]
  rootObj["permissions"] = existingPerms

  if (!alreadyPresent) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(rootObj, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600
    })
    fs.renameSync(tmpPath, filePath)
  }

  return { filePath, spec, scope: options.scope, added: !alreadyPresent }
}

export function formatPermissionRulesSummary(
  rules: ReadonlyArray<PersistedPermissionRuleShape>
): string {
  if (rules.length === 0) return "Active rules: (none)"
  const lines = [`Active rules (${rules.length}):`]
  for (const r of rules.slice(0, 20)) {
    const pat = r.pattern ? `(${r.pattern})` : ""
    lines.push(`  • [${r.source}] ${r.behavior} ${r.toolName}${pat}`)
  }
  if (rules.length > 20) lines.push(`  … (+${rules.length - 20} more)`)
  return lines.join("\n")
}
