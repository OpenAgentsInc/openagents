import {
  BENIGN_WRITE_REDIRECT_TARGETS,
  PERMISSION_SOURCE_PRECEDENCE,
  PRIMARY_ARG_KEYS,
  URL_SCHEME_PREFIXES,
  type CompoundShellPermissionEvaluation,
  type ParsedShellCommand,
  type PermissionBehavior,
  type PermissionRequest,
  type PermissionRule,
  type ShellRedirect,
  type SubcommandPermissionResult
} from "./schemasAndTypes.ts"
import { parseShellCommandAst } from "./shellAstParser.ts"

export function globToRegExp(pattern: string): RegExp {
  let out = "^"
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === "*") {
      out += "[\\s\\S]*"
    } else if (ch === "?") {
      out += "."
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  out += "$"
  return new RegExp(out)
}

export function matchGlobOrExact(pattern: string, value: string): boolean {
  if (pattern === "*") return true
  if (pattern.includes("*") || pattern.includes("?")) {
    return globToRegExp(pattern).test(value)
  }
  return value === pattern
}

export function extractParsedInputRecord(
  input: unknown,
  rawArgs?: string
): Record<string, unknown> | undefined {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Raw non-JSON string; handled via rawArgs fallback
    }
  }
  return undefined
}

export function extractMatchCandidates(
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined,
  input: unknown
): ReadonlyArray<string> {
  const candidates: Array<string> = []
  const seen = new Set<string>()
  const push = (val: string): void => {
    const trimmed = val.trim()
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      candidates.push(trimmed)
    }
  }

  if (inputObj) {
    for (const key of PRIMARY_ARG_KEYS) {
      const val = inputObj[key]
      if (typeof val === "string") {
        push(val)
      }
    }
  }
  if (typeof rawArgs === "string") {
    push(rawArgs)
  } else if (input !== undefined) {
    try {
      push(typeof input === "string" ? input : JSON.stringify(input))
    } catch {
      // Ignore unserializable input
    }
  }
  return candidates
}

function isUnsafeWriteRedirect(redirect: ShellRedirect): boolean {
  if (!redirect.isWrite) return false
  return !BENIGN_WRITE_REDIRECT_TARGETS.has(redirect.target)
}

export function matchToolNamePattern(ruleToolName: string, actualToolName: string): boolean {
  return matchGlobOrExact(ruleToolName.toLowerCase(), actualToolName.toLowerCase())
}

function matchShellCommandPattern(pattern: string, value: string): boolean {
  const colonWildcard = /^([^:*?]+):\*$/.exec(pattern)
  if (colonWildcard) {
    const cmdPrefix = colonWildcard[1]!.trim()
    if (cmdPrefix.length > 0 && !URL_SCHEME_PREFIXES.has(cmdPrefix.toLowerCase())) {
      return (
        value === cmdPrefix ||
        value.startsWith(`${cmdPrefix} `) ||
        value.startsWith(`${cmdPrefix}\t`)
      )
    }
  }
  const colonArgGlob = /^([^:*?]+):(.+)$/.exec(pattern)
  if (colonArgGlob) {
    const cmdPrefix = colonArgGlob[1]!.trim()
    const restPat = colonArgGlob[2]!.trim()
    if (cmdPrefix.length > 0 && restPat.length > 0 && !URL_SCHEME_PREFIXES.has(cmdPrefix.toLowerCase())) {
      return (
        matchGlobOrExact(`${cmdPrefix} ${restPat}`, value) ||
        matchGlobOrExact(pattern, value)
      )
    }
  }
  return matchGlobOrExact(pattern, value)
}

export function extractEffectiveRulePattern(
  rule: PermissionRule,
  toolName: string
): { readonly matchedTool: boolean; readonly effectivePattern?: string | undefined } {
  if (!matchToolNamePattern(rule.toolName, toolName)) {
    return { matchedTool: false }
  }
  const rawPattern = rule.pattern?.trim()
  if (rawPattern === undefined || rawPattern.length === 0) {
    return { matchedTool: true, effectivePattern: undefined }
  }
  let effectivePattern = rawPattern
  const colonIdx = rawPattern.indexOf(":")
  if (colonIdx > 0) {
    const prefix = rawPattern.slice(0, colonIdx)
    const rest = rawPattern.slice(colonIdx + 1).trim()
    if (
      rest.length > 0 &&
      /^[a-zA-Z0-9_*?-]+$/.test(prefix) &&
      !URL_SCHEME_PREFIXES.has(prefix.toLowerCase())
    ) {
      if (rule.toolName.trim() === "*") {
        if (!matchToolNamePattern(prefix, toolName)) {
          return { matchedTool: false }
        }
        effectivePattern = rest
      } else if (matchToolNamePattern(prefix, toolName)) {
        effectivePattern = rest
      }
    }
  }
  return { matchedTool: true, effectivePattern }
}

export function matchSubcommandAgainstPattern(
  sub: ParsedShellCommand,
  pattern: string,
  behavior: PermissionBehavior
): boolean {
  if (pattern === "*") return true

  let effectivePat = pattern
  const paramMatch = /^command=(.+)$/.exec(pattern)
  if (paramMatch) {
    effectivePat = paramMatch[1]!.trim()
  }

  const normalizedArgvCommand = sub.argv.length > 0 ? sub.argv.join(" ") : sub.command
  const withEnvCommand =
    sub.envAssignments.length > 0
      ? `${sub.envAssignments.join(" ")} ${sub.command}`.trim()
      : sub.command
  const withEnvNormalizedCommand =
    sub.envAssignments.length > 0
      ? `${sub.envAssignments.join(" ")} ${normalizedArgvCommand}`.trim()
      : normalizedArgvCommand

  if (behavior === "allow") {
    const hasUnsafeWrite = sub.redirects.some(isUnsafeWriteRedirect)
    if (hasUnsafeWrite && !effectivePat.includes(">")) {
      return false
    }
    if (sub.envAssignments.length > 0) {
      return (
        matchShellCommandPattern(effectivePat, sub.raw) ||
        matchShellCommandPattern(effectivePat, withEnvCommand)
      )
    }
    return (
      matchShellCommandPattern(effectivePat, sub.raw) ||
      matchShellCommandPattern(effectivePat, sub.command)
    )
  }

  return (
    matchShellCommandPattern(effectivePat, sub.raw) ||
    matchShellCommandPattern(effectivePat, withEnvCommand) ||
    matchShellCommandPattern(effectivePat, sub.command) ||
    matchShellCommandPattern(effectivePat, normalizedArgvCommand) ||
    matchShellCommandPattern(effectivePat, withEnvNormalizedCommand)
  )
}

export function extractBashCommandFromRequest(
  toolName: string,
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined
): string | undefined {
  if (toolName.toLowerCase() !== "bash") return undefined
  if (inputObj && typeof inputObj["command"] === "string") {
    return inputObj["command"]
  }
  if (!inputObj && typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    const trimmed = rawArgs.trim()
    if (!trimmed.startsWith("{")) {
      return trimmed
    }
  }
  return undefined
}

export function evaluateShellCommandRules(
  command: string,
  rules: ReadonlyArray<PermissionRule>,
  toolName = "bash"
): CompoundShellPermissionEvaluation {
  const ast = parseShellCommandAst(command)
  const sortedRules = [...rules].sort(
    (a, b) => PERMISSION_SOURCE_PRECEDENCE[a.source] - PERMISSION_SOURCE_PRECEDENCE[b.source]
  )

  const applicableRules: Array<{
    readonly rule: PermissionRule
    readonly effectivePattern: string | undefined
  }> = []
  for (const rule of sortedRules) {
    const extracted = extractEffectiveRulePattern(rule, toolName)
    if (!extracted.matchedTool) continue
    if (
      extracted.effectivePattern !== undefined &&
      /^([a-zA-Z_][a-zA-Z0-9_]*)=(.+)$/.test(extracted.effectivePattern) &&
      !extracted.effectivePattern.startsWith("command=")
    ) {
      continue
    }
    applicableRules.push({ rule, effectivePattern: extracted.effectivePattern })
  }

  const evaluateSubcommand = (sub: ParsedShellCommand): SubcommandPermissionResult => {
    const matchesRule = (entry: {
      readonly rule: PermissionRule
      readonly effectivePattern: string | undefined
    }): boolean => {
      if (entry.effectivePattern === undefined || entry.effectivePattern === "*") {
        return true
      }
      return matchSubcommandAgainstPattern(sub, entry.effectivePattern, entry.rule.behavior)
    }

    const denyMatch = applicableRules.find((e) => e.rule.behavior === "deny" && matchesRule(e))
    if (denyMatch) {
      return { subcommand: sub, decision: "deny", matchedRule: denyMatch.rule }
    }
    const askMatch = applicableRules.find((e) => e.rule.behavior === "ask" && matchesRule(e))
    if (askMatch) {
      return { subcommand: sub, decision: "ask", matchedRule: askMatch.rule }
    }
    if (!ast.hasParseError) {
      const allowMatch = applicableRules.find((e) => e.rule.behavior === "allow" && matchesRule(e))
      if (allowMatch) {
        return { subcommand: sub, decision: "allow", matchedRule: allowMatch.rule }
      }
    }
    return { subcommand: sub, decision: "unmatched" }
  }

  const subcommandResults = ast.commands.map(evaluateSubcommand)

  const rawDeny = applicableRules.find((e) => {
    if (e.rule.behavior !== "deny") return false
    if (e.effectivePattern === undefined || e.effectivePattern === "*") return true
    const pat = e.effectivePattern.startsWith("command=")
      ? e.effectivePattern.slice("command=".length).trim()
      : e.effectivePattern
    return matchGlobOrExact(pat, command.trim())
  })
  const subDeny = subcommandResults
    .filter((r) => r.decision === "deny" && r.matchedRule !== undefined)
    .sort(
      (a, b) =>
        PERMISSION_SOURCE_PRECEDENCE[a.matchedRule!.source] -
        PERMISSION_SOURCE_PRECEDENCE[b.matchedRule!.source]
    )[0]

  if (subDeny || rawDeny) {
    const winner =
      subDeny && rawDeny
        ? PERMISSION_SOURCE_PRECEDENCE[subDeny.matchedRule!.source] <=
          PERMISSION_SOURCE_PRECEDENCE[rawDeny.rule.source]
          ? subDeny.matchedRule!
          : rawDeny.rule
        : (subDeny?.matchedRule ?? rawDeny!.rule)
    return {
      ast,
      subcommandResults,
      overallBehavior: "deny",
      decisiveRule: winner,
      summary: subDeny
        ? `Subcommand denied by rule (${winner.source}): ${subDeny.subcommand.command}`
        : `Command denied by rule (${winner.source})`
    }
  }

  const rawAsk = applicableRules.find((e) => {
    if (e.rule.behavior !== "ask") return false
    if (e.effectivePattern === undefined || e.effectivePattern === "*") return true
    const pat = e.effectivePattern.startsWith("command=")
      ? e.effectivePattern.slice("command=".length).trim()
      : e.effectivePattern
    return matchGlobOrExact(pat, command.trim())
  })
  const subAsk = subcommandResults
    .filter((r) => r.decision === "ask" && r.matchedRule !== undefined)
    .sort(
      (a, b) =>
        PERMISSION_SOURCE_PRECEDENCE[a.matchedRule!.source] -
        PERMISSION_SOURCE_PRECEDENCE[b.matchedRule!.source]
    )[0]

  if (subAsk || rawAsk) {
    const winner =
      subAsk && rawAsk
        ? PERMISSION_SOURCE_PRECEDENCE[subAsk.matchedRule!.source] <=
          PERMISSION_SOURCE_PRECEDENCE[rawAsk.rule.source]
          ? subAsk.matchedRule!
          : rawAsk.rule
        : (subAsk?.matchedRule ?? rawAsk!.rule)
    return {
      ast,
      subcommandResults,
      overallBehavior: "ask",
      decisiveRule: winner,
      summary: subAsk
        ? `Subcommand requires approval (${winner.source}): ${subAsk.subcommand.command}`
        : `Command requires approval (${winner.source})`
    }
  }

  const blanketAllow = applicableRules.find(
    (e) =>
      e.rule.behavior === "allow" &&
      (e.effectivePattern === undefined || e.effectivePattern === "*")
  )
  if (blanketAllow) {
    return {
      ast,
      subcommandResults,
      overallBehavior: "allow",
      decisiveRule: blanketAllow.rule,
      summary: `Allowed by blanket ${toolName} rule (${blanketAllow.rule.source})`
    }
  }

  if (ast.hasParseError) {
    return {
      ast,
      subcommandResults,
      overallBehavior: "unmatched",
      summary: `Shell parse error (fail-closed): ${ast.parseError ?? "malformed syntax"}`
    }
  }

  if (
    subcommandResults.length > 0 &&
    subcommandResults.every((r) => r.decision === "allow")
  ) {
    const decisiveRule = subcommandResults[0]!.matchedRule
    return {
      ast,
      subcommandResults,
      overallBehavior: "allow",
      ...(decisiveRule !== undefined ? { decisiveRule } : {}),
      summary:
        subcommandResults.length === 1
          ? `Allowed subcommand: ${subcommandResults[0]!.subcommand.command}`
          : `All ${subcommandResults.length} subcommands matched allow rules: ${subcommandResults.map((r) => r.subcommand.command).join("; ")}`
    }
  }

  const unmatchedCmds = subcommandResults
    .filter((r) => r.decision === "unmatched")
    .map((r) => r.subcommand.command)
  return {
    ast,
    subcommandResults,
    overallBehavior: "unmatched",
    summary:
      unmatchedCmds.length > 0
        ? `Unmatched subcommand(s): ${unmatchedCmds.join("; ")}`
        : "No rule matched command"
  }
}

export function isBlanketDenyRule(rule: PermissionRule): boolean {
  if (rule.behavior !== "deny") return false
  const pat = rule.pattern?.trim()
  return pat === undefined || pat.length === 0 || pat === "*"
}

export function extractBlanketDeniedToolNames(
  toolNames: ReadonlyArray<string>,
  rules: ReadonlyArray<PermissionRule>
): ReadonlySet<string> {
  const blanketRules = rules.filter(isBlanketDenyRule)
  if (blanketRules.length === 0) return new Set()
  const denied = new Set<string>()
  for (const name of toolNames) {
    if (blanketRules.some((rule) => matchGlobOrExact(rule.toolName, name))) {
      denied.add(name)
    }
  }
  return denied
}

export function ruleMatches(
  rule: PermissionRule,
  target: string | Pick<PermissionRequest, "toolName" | "rawArgs" | "input">
): boolean {
  const req =
    typeof target === "string" ? { toolName: target, rawArgs: undefined, input: undefined } : target

  const extracted = extractEffectiveRulePattern(rule, req.toolName)
  if (!extracted.matchedTool) {
    return false
  }

  const effectivePattern = extracted.effectivePattern
  if (effectivePattern === undefined || effectivePattern === "*") {
    return true
  }

  const inputObj = extractParsedInputRecord(req.input, req.rawArgs)

  const paramMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)=(.+)$/.exec(effectivePattern)
  const isNonCommandParamMatch = Boolean(paramMatch && paramMatch[1] !== "command")
  if (paramMatch && inputObj && isNonCommandParamMatch) {
    const key = paramMatch[1]!
    const valuePat = paramMatch[2]!.trim()
    if (key in inputObj && inputObj[key] !== undefined) {
      const actualVal =
        typeof inputObj[key] === "string" ? inputObj[key] : String(inputObj[key])
      if (matchGlobOrExact(valuePat, actualVal.trim())) {
        return true
      }
    }
    return false
  }

  const bashCommand = extractBashCommandFromRequest(req.toolName, inputObj, req.rawArgs)
  if (bashCommand !== undefined) {
    const ast = parseShellCommandAst(bashCommand)
    if (rule.behavior === "allow") {
      if (ast.hasParseError || ast.commands.length === 0) {
        return false
      }
      return ast.commands.every((sub) =>
        matchSubcommandAgainstPattern(sub, effectivePattern, "allow")
      )
    }
    if (
      ast.commands.some((sub) =>
        matchSubcommandAgainstPattern(sub, effectivePattern, rule.behavior)
      )
    ) {
      return true
    }
    const rawPat = effectivePattern.startsWith("command=")
      ? effectivePattern.slice("command=".length).trim()
      : effectivePattern
    return matchGlobOrExact(rawPat, bashCommand.trim())
  }

  if (paramMatch && inputObj) {
    const key = paramMatch[1]!
    const valuePat = paramMatch[2]!.trim()
    if (key in inputObj && inputObj[key] !== undefined) {
      const actualVal =
        typeof inputObj[key] === "string" ? inputObj[key] : String(inputObj[key])
      if (matchGlobOrExact(valuePat, actualVal.trim())) {
        return true
      }
    }
  }

  const candidates = extractMatchCandidates(inputObj, req.rawArgs, req.input)
  if (candidates.length === 0) {
    return false
  }

  for (const candidate of candidates) {
    if (matchGlobOrExact(effectivePattern, candidate)) {
      return true
    }
  }
  return false
}
