import * as Schema from "effect/Schema"

export const PermissionMode = Schema.Literals([
  "manual",
  "acceptEdits",
  "dontAsk",
  "auto",
  "bypassPermissions"
])
export type PermissionMode = typeof PermissionMode.Type

export const PermissionBehavior = Schema.Literals(["allow", "deny", "ask"])
export type PermissionBehavior = typeof PermissionBehavior.Type

export const PermissionRuleSource = Schema.Literals([
  "policy",
  "cli",
  "localSettings",
  "projectSettings",
  "userSettings",
  "session"
])
export type PermissionRuleSource = typeof PermissionRuleSource.Type

export const PERMISSION_SOURCE_PRECEDENCE: Readonly<Record<PermissionRuleSource, number>> = {
  policy: 0,
  cli: 1,
  localSettings: 2,
  projectSettings: 3,
  userSettings: 4,
  session: 5
}

export const PermissionRule = Schema.Struct({
  toolName: Schema.NonEmptyString,
  behavior: PermissionBehavior,
  source: PermissionRuleSource,
  pattern: Schema.optionalKey(Schema.String)
})
export type PermissionRule = typeof PermissionRule.Type

export const PermissionDecisionReason = Schema.TaggedUnion({
  Rule: { rule: PermissionRule },
  Mode: { mode: PermissionMode },
  Hook: { hookName: Schema.String, detail: Schema.optionalKey(Schema.String) },
  Classifier: { verdict: Schema.String },
  WorkingDir: { path: Schema.String },
  SafetyCheck: { check: Schema.String },
  SubcommandResults: { summary: Schema.String },
  AsyncAgent: { agentId: Schema.String },
  PermissionPromptTool: { toolName: Schema.String },
  Other: { detail: Schema.String }
})
export type PermissionDecisionReason = typeof PermissionDecisionReason.Type

export const PermissionDecision = Schema.Struct({
  behavior: PermissionBehavior,
  reason: PermissionDecisionReason
})
export type PermissionDecision = typeof PermissionDecision.Type

export type TrustedSkillSource = "global" | "admin" | "bundled"

export interface TrustedSkillProvenance {
  readonly name: string
  readonly skillPath: string
  readonly canonicalDir: string
  readonly source: TrustedSkillSource
  readonly verifiedAt: number
}

export interface PermissionRequest {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly isFileEdit: boolean
  readonly mode: PermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
  readonly rawArgs?: string | undefined
  readonly input?: unknown
  readonly cwd?: string | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
}

export const URL_SCHEME_PREFIXES: ReadonlySet<string> = new Set([
  "http",
  "https",
  "file",
  "ftp",
  "ftps",
  "ssh",
  "ws",
  "wss",
  "mailto",
  "data"
])

export const PRIMARY_ARG_KEYS = [
  "command",
  "filePath",
  "path",
  "file_path",
  "notebook_path",
  "notebookPath",
  "url",
  "pattern",
  "query",
  "workdir",
  "description"
] as const

export const BENIGN_WRITE_REDIRECT_TARGETS: ReadonlySet<string> = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "&1",
  "&2",
  "-"
])

export type ShellOperator = "&&" | "||" | ";" | "|" | "|&" | "&" | "\n"

export interface ShellRedirect {
  readonly fd?: string | undefined
  readonly operator: string
  readonly target: string
  readonly isWrite: boolean
}

export interface ShellHeredoc {
  readonly delimiter: string
  readonly quoted: boolean
  readonly stripTabs: boolean
  readonly body: string
}

export type ShellCommandOrigin =
  | "top-level"
  | "subshell"
  | "substitution"
  | "process-substitution"
  | "heredoc"

export interface ParsedShellCommand {
  readonly raw: string
  readonly argv: ReadonlyArray<string>
  readonly command: string
  readonly envAssignments: ReadonlyArray<string>
  readonly redirects: ReadonlyArray<ShellRedirect>
  readonly heredocs: ReadonlyArray<ShellHeredoc>
  readonly origin: ShellCommandOrigin
  readonly precededBy?: ShellOperator | undefined
}

export interface ParsedShellAst {
  readonly raw: string
  readonly commands: ReadonlyArray<ParsedShellCommand>
  readonly isCompound: boolean
  readonly hasSubshell: boolean
  readonly hasSubstitution: boolean
  readonly hasRedirects: boolean
  readonly hasHeredoc: boolean
  readonly hasParseError: boolean
  readonly parseError?: string | undefined
}

export interface SubcommandPermissionResult {
  readonly subcommand: ParsedShellCommand
  readonly decision: PermissionBehavior | "unmatched"
  readonly matchedRule?: PermissionRule | undefined
}

export interface CompoundShellPermissionEvaluation {
  readonly ast: ParsedShellAst
  readonly subcommandResults: ReadonlyArray<SubcommandPermissionResult>
  readonly overallBehavior: PermissionBehavior | "unmatched"
  readonly decisiveRule?: PermissionRule | undefined
  readonly summary: string
}

export function normalizePermissionMode(raw: string): PermissionMode | undefined {
  const lower = raw.trim().toLowerCase()
  switch (lower) {
    case "ask":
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
    case "auto":
      return "auto"
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions":
      return "bypassPermissions"
    default:
      return undefined
  }
}
