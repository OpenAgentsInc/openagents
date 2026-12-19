/**
 * CS-09 — Declarative Skill MCP Dependency Resolver, `skills.required` Pre-Flight,
 * Managed Policy Validator, and Interactive Onboarding Workflow.
 *
 * Inspects invoked skills' `sidecar?.dependencies?.tools` (`type: "mcp"`), diffs
 * against active session MCP servers, enforces enterprise managed MCP policy
 * (`allowedMcpServers`, `deniedMcpServers`, `allowUnlistedMcpServers`, `strictMcpConfig`,
 * `allowManagedMcpServersOnly`), and drives deterministic user-confirmed onboarding
 * (`Install & connect`, `Continue without MCP`, `Cancel`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type {
  SkillSidecarMetadata,
  SkillToolDependency
} from "@openagentsinc/agent/skills/index.ts"
import type {
  AskUserQuestionHandler,
  AskUserQuestionItem,
  AskUserQuestionRequest,
  AskUserQuestionResponse
} from "../tools/askUserQuestionTool.ts"

export const MCP_ONBOARDING_INSTALL_LABEL = "Install & connect" as const
export const MCP_ONBOARDING_CONTINUE_LABEL = "Continue without MCP" as const
export const MCP_ONBOARDING_CANCEL_LABEL = "Cancel" as const

// ---------------------------------------------------------------------------
// `skills.required` Pre-Flight Check
// ---------------------------------------------------------------------------

export interface RequiredSkillCandidate {
  readonly name: string
  readonly enabled?: boolean | undefined
}

export type RequiredSkillsPreflightResult =
  | {
      readonly ok: true
      readonly missing: ReadonlyArray<string>
      readonly disabled: ReadonlyArray<string>
    }
  | {
      readonly ok: false
      readonly missing: ReadonlyArray<string>
      readonly disabled: ReadonlyArray<string>
      readonly message: string
    }

/**
 * Verify that every skill name listed in `skills.required` is discovered AND
 * enabled (`enabled !== false`). Returns a structured failure with actionable
 * `/skill-installer` and `/skills` remediation steps when any required skill is
 * missing or disabled.
 */
export function checkRequiredSkillsPreflight(
  requiredNames: ReadonlyArray<string> | undefined,
  discoveredSkills: ReadonlyArray<RequiredSkillCandidate>
): RequiredSkillsPreflightResult {
  if (!requiredNames || requiredNames.length === 0) {
    return { ok: true, missing: [], disabled: [] }
  }

  const normalizedRequired: Array<{ readonly raw: string; readonly key: string }> = []
  const seenRequired = new Set<string>()
  for (const rawName of requiredNames) {
    if (typeof rawName !== "string") continue
    const trimmed = rawName.trim()
    if (trimmed.length === 0) continue
    const key = trimmed.toLowerCase()
    if (seenRequired.has(key)) continue
    seenRequired.add(key)
    normalizedRequired.push({ raw: trimmed, key })
  }

  if (normalizedRequired.length === 0) {
    return { ok: true, missing: [], disabled: [] }
  }

  const discoveredStateByKey = new Map<string, "enabled" | "disabled">()
  for (const entry of discoveredSkills) {
    const key = entry.name.trim().toLowerCase()
    if (key.length === 0) continue
    const isEnabled = entry.enabled !== false
    const prev = discoveredStateByKey.get(key)
    if (isEnabled || prev === undefined) {
      discoveredStateByKey.set(key, isEnabled ? "enabled" : "disabled")
    }
  }

  const missing: Array<string> = []
  const disabled: Array<string> = []

  for (const req of normalizedRequired) {
    const status = discoveredStateByKey.get(req.key)
    if (status === undefined) {
      missing.push(req.raw)
    } else if (status === "disabled") {
      disabled.push(req.raw)
    }
  }

  if (missing.length === 0 && disabled.length === 0) {
    return { ok: true, missing: [], disabled: [] }
  }

  const parts: Array<string> = []
  if (missing.length > 0) {
    parts.push(
      `Missing required skill${missing.length === 1 ? "" : "s"}: ${missing.map((n) => `'${n}'`).join(", ")}. Install via \`/skill-installer\` (or place SKILL.md in \`.agents/skills/\` or \`~/.agents/skills/\`).`
    )
  }
  if (disabled.length > 0) {
    parts.push(
      `Disabled required skill${disabled.length === 1 ? "" : "s"}: ${disabled.map((n) => `'${n}'`).join(", ")}. Enable via \`/skills\` or update \`skills.rules\` in settings.json.`
    )
  }

  return {
    ok: false,
    missing,
    disabled,
    message: `Required skills pre-flight failed. ${parts.join(" ")}`
  }
}

// ---------------------------------------------------------------------------
// Declarative Skill MCP Dependency Extraction & Diffing
// ---------------------------------------------------------------------------

export interface SkillWithSidecarDependencies {
  readonly name: string
  readonly skillPath?: string | undefined
  readonly sidecar?: SkillSidecarMetadata | undefined
}

export interface ResolvedSkillMcpDependency {
  /** Original MCP server name from the first declaring skill sidecar. */
  readonly serverName: string
  /** Normalized lowercase server key for case-insensitive matching and deduplication. */
  readonly serverKey: string
  readonly description?: string | undefined
  readonly transport?: string | undefined
  readonly command?: string | undefined
  readonly url?: string | undefined
  readonly oauth?: { readonly callbackPort?: number | undefined } | undefined
  /** Ordered deduplicated list of invoked skill names requiring this MCP server. */
  readonly requiredBySkills: ReadonlyArray<string>
}

interface MutableResolvedSkillMcpDependency {
  readonly serverName: string
  readonly serverKey: string
  description?: string | undefined
  transport?: string | undefined
  command?: string | undefined
  url?: string | undefined
  oauth?: { readonly callbackPort?: number | undefined } | undefined
  readonly requiredBySkills: Array<string>
  readonly seenSkillKeys: Set<string>
}

function isMcpToolDependency(dep: SkillToolDependency): boolean {
  return dep.type.trim().toLowerCase() === "mcp" && dep.value.trim().length > 0
}

/**
 * Extract and deduplicate all `type: "mcp"` tool dependencies declared across
 * the supplied invoked skills' `sidecar.dependencies.tools` metadata.
 */
export function extractSkillMcpDependencies(
  skills: ReadonlyArray<SkillWithSidecarDependencies>
): ReadonlyArray<ResolvedSkillMcpDependency> {
  const byKey = new Map<string, MutableResolvedSkillMcpDependency>()

  for (const skill of skills) {
    const skillName = skill.name.trim()
    const skillKey = skillName.toLowerCase()
    const tools = skill.sidecar?.dependencies?.tools
    if (!tools || tools.length === 0) continue

    for (const dep of tools) {
      if (!isMcpToolDependency(dep)) continue
      const serverName = dep.value.trim()
      const serverKey = serverName.toLowerCase()
      const existing = byKey.get(serverKey)
      if (!existing) {
        const seenSkillKeys = new Set<string>()
        const requiredBySkills: Array<string> = []
        if (skillName.length > 0) {
          seenSkillKeys.add(skillKey)
          requiredBySkills.push(skillName)
        }
        byKey.set(serverKey, {
          serverName,
          serverKey,
          ...(dep.description !== undefined ? { description: dep.description } : {}),
          ...(dep.transport !== undefined ? { transport: dep.transport } : {}),
          ...(dep.command !== undefined ? { command: dep.command } : {}),
          ...(dep.url !== undefined ? { url: dep.url } : {}),
          ...(dep.oauth !== undefined ? { oauth: dep.oauth } : {}),
          requiredBySkills,
          seenSkillKeys
        })
        continue
      }

      if (skillName.length > 0 && !existing.seenSkillKeys.has(skillKey)) {
        existing.seenSkillKeys.add(skillKey)
        existing.requiredBySkills.push(skillName)
      }
      if (existing.description === undefined && dep.description !== undefined) {
        existing.description = dep.description
      }
      if (existing.transport === undefined && dep.transport !== undefined) {
        existing.transport = dep.transport
      }
      if (existing.command === undefined && dep.command !== undefined) {
        existing.command = dep.command
      }
      if (existing.url === undefined && dep.url !== undefined) {
        existing.url = dep.url
      }
      if (existing.oauth === undefined && dep.oauth !== undefined) {
        existing.oauth = dep.oauth
      }
    }
  }

  const out: Array<ResolvedSkillMcpDependency> = []
  for (const entry of byKey.values()) {
    out.push({
      serverName: entry.serverName,
      serverKey: entry.serverKey,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...(entry.transport !== undefined ? { transport: entry.transport } : {}),
      ...(entry.command !== undefined ? { command: entry.command } : {}),
      ...(entry.url !== undefined ? { url: entry.url } : {}),
      ...(entry.oauth !== undefined ? { oauth: entry.oauth } : {}),
      requiredBySkills: entry.requiredBySkills
    })
  }
  return out
}

/**
 * Compute deduplicated MCP server dependencies required by `skills` that are NOT
 * currently present in `activeServerNames` (case-insensitive comparison).
 */
export function diffMissingSkillMcpDependencies(
  skills: ReadonlyArray<SkillWithSidecarDependencies>,
  activeServerNames: Iterable<string>
): ReadonlyArray<ResolvedSkillMcpDependency> {
  const activeKeys = new Set<string>()
  for (const name of activeServerNames) {
    if (typeof name !== "string") continue
    const normalized = name.trim().toLowerCase()
    if (normalized.length > 0) {
      activeKeys.add(normalized)
    }
  }

  return extractSkillMcpDependencies(skills).filter((dep) => !activeKeys.has(dep.serverKey))
}

// ---------------------------------------------------------------------------
// Managed Policy Enforcement (`validateSkillMcpDependencyPolicy`)
// ---------------------------------------------------------------------------

/**
 * Structural MCP policy shape compatible with both `EnterpriseManagedPolicy` and
 * standalone session/CLI MCP policy flags (`allowedMcpServers`, `deniedMcpServers`,
 * `allowUnlistedMcpServers`, `strictMcpConfig`).
 */
export interface SkillMcpManagedPolicyInput {
  readonly allowedMcpServers?: ReadonlyArray<string> | undefined
  readonly managedMcpServers?: ReadonlyArray<string> | undefined
  readonly mcpServers?:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | ReadonlyArray<Readonly<Record<string, unknown>>>
    | undefined
  readonly deniedMcpServers?: ReadonlyArray<string> | undefined
  readonly allowUnlistedMcpServers?: boolean | undefined
  readonly allowManagedMcpServersOnly?: boolean | undefined
  readonly strictMcpConfig?: boolean | undefined
}

export type McpPolicyBlockReasonCode =
  | "denied_by_policy"
  | "unlisted_server_blocked"
  | "managed_only_lockout"
  | "strict_mcp_config"

export interface PolicyBlockedMcpDependency {
  readonly dependency: ResolvedSkillMcpDependency
  readonly serverName: string
  readonly code: McpPolicyBlockReasonCode
  readonly diagnostic: string
}

export interface SkillMcpPolicyValidationResult {
  readonly allowed: ReadonlyArray<ResolvedSkillMcpDependency>
  readonly blockedByPolicy: ReadonlyArray<PolicyBlockedMcpDependency>
}

function matchesMcpPolicyPattern(candidate: string, pattern: string): boolean {
  const c = candidate.trim().toLowerCase()
  const p = pattern.trim().toLowerCase()
  if (p.length === 0) return false
  if (p === "*") return true
  if (!p.includes("*")) return c === p
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
  return new RegExp(`^${escaped}$`).test(c)
}

function collectAllowedPolicyPatterns(policy: SkillMcpManagedPolicyInput): ReadonlyArray<string> {
  const patterns: Array<string> = []
  const push = (raw: string | undefined): void => {
    if (!raw) return
    const trimmed = raw.trim()
    if (trimmed.length > 0 && !patterns.includes(trimmed)) {
      patterns.push(trimmed)
    }
  }

  for (const name of policy.allowedMcpServers ?? []) {
    push(name)
  }
  for (const name of policy.managedMcpServers ?? []) {
    push(name)
  }
  if (policy.mcpServers) {
    if (Array.isArray(policy.mcpServers)) {
      for (const entry of policy.mcpServers) {
        if (typeof entry["name"] === "string") {
          push(entry["name"])
        }
      }
    } else {
      for (const name of Object.keys(policy.mcpServers)) {
        push(name)
      }
    }
  }
  return patterns
}

/**
 * Check a single missing MCP dependency against active managed MCP policy.
 * Returns a `PolicyBlockedMcpDependency` when blocked, or `undefined` when permitted.
 */
export function checkSingleMcpDependencyPolicy(
  dependency: ResolvedSkillMcpDependency,
  policy?: SkillMcpManagedPolicyInput | undefined
): PolicyBlockedMcpDependency | undefined {
  if (!policy) return undefined

  const skillRef =
    dependency.requiredBySkills.length > 0
      ? ` (required by skill${dependency.requiredBySkills.length === 1 ? "" : "s"}: ${dependency.requiredBySkills.join(", ")})`
      : ""

  // 1. Explicit deny list always wins
  const deniedPatterns = policy.deniedMcpServers ?? []
  const matchedDeny = deniedPatterns.find((pat) =>
    matchesMcpPolicyPattern(dependency.serverName, pat)
  )
  if (matchedDeny !== undefined) {
    return {
      dependency,
      serverName: dependency.serverName,
      code: "denied_by_policy",
      diagnostic: `MCP server '${dependency.serverName}'${skillRef} is blocked by managed policy (deniedMcpServers: '${matchedDeny}').`
    }
  }

  // 2. Strict MCP config mode prohibits ad-hoc onboarding of unconfigured servers
  if (policy.strictMcpConfig === true) {
    return {
      dependency,
      serverName: dependency.serverName,
      code: "strict_mcp_config",
      diagnostic: `MCP server '${dependency.serverName}'${skillRef} cannot be installed dynamically because strictMcpConfig is enabled.`
    }
  }

  const allowPatterns = collectAllowedPolicyPatterns(policy)
  const isListed = allowPatterns.some((pat) => matchesMcpPolicyPattern(dependency.serverName, pat))

  // 3. Enterprise `allowManagedMcpServersOnly` lockout
  if (policy.allowManagedMcpServersOnly === true && !isListed) {
    return {
      dependency,
      serverName: dependency.serverName,
      code: "managed_only_lockout",
      diagnostic: `MCP server '${dependency.serverName}'${skillRef} is blocked by managed policy (allowManagedMcpServersOnly is enabled and server is not in managedMcpServers).`
    }
  }

  // 4. `allowUnlistedMcpServers === false` or explicit `allowedMcpServers` allowlist
  const enforceAllowlist =
    policy.allowUnlistedMcpServers === false ||
    (policy.allowedMcpServers !== undefined && policy.allowUnlistedMcpServers !== true)
  if (enforceAllowlist && !isListed) {
    return {
      dependency,
      serverName: dependency.serverName,
      code: "unlisted_server_blocked",
      diagnostic: `MCP server '${dependency.serverName}'${skillRef} is blocked by managed policy (unlisted MCP servers are not permitted).`
    }
  }

  return undefined
}

/**
 * Partition missing skill MCP dependencies into `allowed` vs `blockedByPolicy`.
 * Policy-blocked servers must NEVER be auto-installed or prompted for installation.
 */
export function validateSkillMcpDependencyPolicy(
  dependencies: ReadonlyArray<ResolvedSkillMcpDependency>,
  policy?: SkillMcpManagedPolicyInput | undefined
): SkillMcpPolicyValidationResult {
  const allowed: Array<ResolvedSkillMcpDependency> = []
  const blockedByPolicy: Array<PolicyBlockedMcpDependency> = []

  for (const dep of dependencies) {
    const blocked = checkSingleMcpDependencyPolicy(dep, policy)
    if (blocked) {
      blockedByPolicy.push(blocked)
    } else {
      allowed.push(dep)
    }
  }

  return { allowed, blockedByPolicy }
}

// ---------------------------------------------------------------------------
// Command / URL Safety Validation & Atomic Config Persistence
// ---------------------------------------------------------------------------

export type ValidatedSkillMcpTransport = "stdio" | "streamable_http" | "sse" | "http"

export interface ValidatedSkillMcpServerConfig {
  readonly serverName: string
  readonly serverKey: string
  readonly transport: ValidatedSkillMcpTransport
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly rawCommand?: string | undefined
  readonly url?: string | undefined
  readonly oauth?: { readonly callbackPort?: number | undefined } | undefined
  readonly requiresOAuth: boolean
}

export type ValidateSkillMcpServerSpecResult =
  | { readonly ok: true; readonly config: ValidatedSkillMcpServerConfig }
  | { readonly ok: false; readonly error: string }

function tokenizeCommandLine(
  raw: string
): { readonly ok: true; readonly argv: ReadonlyArray<string> } | { readonly ok: false; readonly error: string } {
  const tokens: Array<string> = []
  let current = ""
  let inSingle = false
  let inDouble = false

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && !inSingle) {
      if (i + 1 >= raw.length) {
        return { ok: false, error: "Trailing backslash escape in MCP server command." }
      }
      current += raw[i + 1]!
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }

  if (inSingle || inDouble) {
    return { ok: false, error: "Unterminated quote in MCP server command." }
  }
  if (current.length > 0) {
    tokens.push(current)
  }
  if (tokens.length === 0 || tokens[0]!.trim().length === 0) {
    return { ok: false, error: "MCP server command cannot be empty." }
  }
  return { ok: true, argv: tokens }
}

function normalizeDeclaredTransport(
  rawTransport: string | undefined,
  hasCommand: boolean,
  hasUrl: boolean
): { readonly ok: true; readonly transport: ValidatedSkillMcpTransport } | { readonly ok: false; readonly error: string } {
  if (rawTransport !== undefined) {
    const lower = rawTransport.trim().toLowerCase()
    if (lower.length > 0) {
      switch (lower) {
        case "stdio":
          return { ok: true, transport: "stdio" }
        case "streamable_http":
        case "streamable-http":
          return { ok: true, transport: "streamable_http" }
        case "sse":
          return { ok: true, transport: "sse" }
        case "http":
          return { ok: true, transport: "http" }
        default:
          return {
            ok: false,
            error: `Unsupported MCP transport '${rawTransport}'. Expected 'stdio', 'streamable_http', 'sse', or 'http'.`
          }
      }
    }
  }

  if (hasUrl && !hasCommand) {
    return { ok: true, transport: "streamable_http" }
  }
  if (hasCommand) {
    return { ok: true, transport: "stdio" }
  }
  return {
    ok: false,
    error: "MCP dependency must declare a non-empty 'command' (stdio) or 'url' (http/https)."
  }
}

function validateSafeHttpUrl(
  rawUrl: string,
  serverName: string
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: `MCP server '${serverName}' has an empty URL.` }
  }
  if (/[\0\r\n]/.test(trimmed)) {
    return { ok: false, error: `MCP server '${serverName}' URL contains control characters.` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: `MCP server '${serverName}' has an invalid URL '${trimmed}'.` }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: `MCP server '${serverName}' URL '${trimmed}' uses disallowed protocol '${parsed.protocol}' (only http: and https: are allowed).`
    }
  }
  if (!parsed.hostname || parsed.hostname.trim().length === 0) {
    return { ok: false, error: `MCP server '${serverName}' URL is missing a hostname.` }
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      error: `MCP server '${serverName}' URL must not embed inline credentials.`
    }
  }
  return { ok: true, url: parsed.toString() }
}

/**
 * Validate command/URL safety for a skill-declared MCP server dependency before
 * persisting configuration or connecting. Rejects empty commands/URLs, control
 * characters, malformed quotes, and non-`http`/`https` URL schemes.
 */
export function validateSkillMcpServerSpec(
  dependency: ResolvedSkillMcpDependency
): ValidateSkillMcpServerSpecResult {
  const serverName = dependency.serverName.trim()
  if (serverName.length === 0 || /[\0\r\n]/.test(serverName)) {
    return { ok: false, error: "MCP dependency has an empty or invalid server name." }
  }

  const rawCommand = dependency.command
  const rawUrl = dependency.url
  const hasCommandField = rawCommand !== undefined
  const hasUrlField = rawUrl !== undefined

  const transportRes = normalizeDeclaredTransport(
    dependency.transport,
    hasCommandField && rawCommand.trim().length > 0,
    hasUrlField && rawUrl.trim().length > 0
  )
  if (!transportRes.ok) {
    // Give specific diagnostic if empty command or URL was explicitly supplied
    if (hasUrlField && rawUrl.trim().length === 0) {
      return { ok: false, error: `MCP server '${serverName}' has an empty URL.` }
    }
    if (hasCommandField && rawCommand.trim().length === 0) {
      return { ok: false, error: `MCP server '${serverName}' has an empty command.` }
    }
    return transportRes
  }

  const transport = transportRes.transport

  if (transport === "stdio") {
    if (rawCommand === undefined || rawCommand.trim().length === 0) {
      return {
        ok: false,
        error: `MCP stdio server '${serverName}' requires a non-empty 'command'.`
      }
    }
    if (/[\0\r\n]/.test(rawCommand)) {
      return {
        ok: false,
        error: `MCP stdio server '${serverName}' command contains disallowed newline or NUL characters.`
      }
    }
    if (rawUrl !== undefined) {
      const extraUrlCheck = validateSafeHttpUrl(rawUrl, serverName)
      if (!extraUrlCheck.ok) return extraUrlCheck
    }
    const tokenized = tokenizeCommandLine(rawCommand.trim())
    if (!tokenized.ok) {
      return { ok: false, error: `MCP stdio server '${serverName}': ${tokenized.error}` }
    }
    const [executable, ...args] = tokenized.argv
    return {
      ok: true,
      config: {
        serverName,
        serverKey: dependency.serverKey,
        transport: "stdio",
        command: executable!,
        args,
        rawCommand: rawCommand.trim(),
        ...(dependency.oauth !== undefined ? { oauth: dependency.oauth } : {}),
        requiresOAuth: dependency.oauth !== undefined
      }
    }
  }

  // URL-based transports: `streamable_http`, `sse`, `http`
  if (rawUrl === undefined || rawUrl.trim().length === 0) {
    return {
      ok: false,
      error: `MCP ${transport} server '${serverName}' requires a non-empty http/https 'url'.`
    }
  }
  const urlCheck = validateSafeHttpUrl(rawUrl, serverName)
  if (!urlCheck.ok) {
    return urlCheck
  }

  return {
    ok: true,
    config: {
      serverName,
      serverKey: dependency.serverKey,
      transport,
      url: urlCheck.url,
      ...(dependency.oauth !== undefined ? { oauth: dependency.oauth } : {}),
      requiresOAuth:
        dependency.oauth !== undefined || transport === "streamable_http" || transport === "sse"
    }
  }
}

/**
 * Atomically persist a validated MCP server entry into a JSON config file
 * (`{ "mcpServers": { ... } }`), preserving existing servers and keys (`0o600`).
 */
export function persistSkillMcpServerToJsonFile(
  config: ValidatedSkillMcpServerConfig,
  configFilePath: string
): void {
  const resolvedPath = path.resolve(configFilePath)
  let rootObj: Record<string, unknown> = {}
  if (fs.existsSync(resolvedPath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(resolvedPath, "utf8"))
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        rootObj = { ...(parsed as Record<string, unknown>) }
      }
    } catch {
      rootObj = {}
    }
  }

  const existingServers =
    typeof rootObj["mcpServers"] === "object" &&
    rootObj["mcpServers"] !== null &&
    !Array.isArray(rootObj["mcpServers"])
      ? { ...(rootObj["mcpServers"] as Record<string, unknown>) }
      : {}

  if (config.transport === "stdio") {
    existingServers[config.serverName] = {
      type: "stdio",
      command: config.command,
      ...(config.args && config.args.length > 0 ? { args: [...config.args] } : {})
    }
  } else {
    existingServers[config.serverName] = {
      type: config.transport === "sse" ? "sse" : "http",
      url: config.url
    }
  }

  rootObj["mcpServers"] = existingServers
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 })
  const tmpPath = `${resolvedPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(rootObj, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, resolvedPath)
}

// ---------------------------------------------------------------------------
// Interactive Onboarding Workflow (`onboardMissingSkillMcpDependencies`)
// ---------------------------------------------------------------------------

export interface McpHotConnectResult {
  readonly requiresAuth?: boolean | undefined
}

export interface OnboardMissingSkillMcpDependenciesOptions {
  readonly skills: ReadonlyArray<SkillWithSidecarDependencies>
  readonly activeServerNames: Iterable<string>
  readonly policy?: SkillMcpManagedPolicyInput | undefined
  /**
   * User prompt callback compatible with `AskUserQuestionHandler`, presenting the
   * 3 structured choices `"Install & connect"`, `"Continue without MCP"`, and `"Cancel"`.
   * When omitted (non-interactive mode), missing servers are skipped without mutating config.
   */
  readonly promptUser?: AskUserQuestionHandler | undefined
  /** Atomically persist a validated MCP server configuration entry to user/local config. */
  readonly persistMcpServerConfig: (
    config: ValidatedSkillMcpServerConfig,
    dependency: ResolvedSkillMcpDependency
  ) => Promise<void> | void
  /** Optional OAuth PKCE login callback for `streamable_http` / `sse` / `oauth`-enabled servers. */
  readonly runOAuthLogin?:
    | ((
        config: ValidatedSkillMcpServerConfig,
        dependency: ResolvedSkillMcpDependency
      ) => Promise<void> | void)
    | undefined
  /** Hot-connect the configured MCP server into the live session. */
  readonly connectMcpServer: (
    config: ValidatedSkillMcpServerConfig,
    dependency: ResolvedSkillMcpDependency
  ) => Promise<McpHotConnectResult | void> | McpHotConnectResult | void
}

export type SkillMcpOnboardingOutcomeKind =
  | "none_missing"
  | "blocked_by_policy"
  | "installed"
  | "continued_without_mcp"
  | "cancelled"

export interface FailedSkillMcpServerOnboarding {
  readonly serverName: string
  readonly reason: string
}

export interface SkillMcpOnboardingResult {
  readonly outcome: SkillMcpOnboardingOutcomeKind
  readonly connectedServers: ReadonlyArray<string>
  readonly skippedServers: ReadonlyArray<string>
  readonly blockedByPolicy: ReadonlyArray<PolicyBlockedMcpDependency>
  readonly failedServers: ReadonlyArray<FailedSkillMcpServerOnboarding>
}

type NormalizedOnboardingChoice = "install_and_connect" | "continue_without_mcp" | "cancel"

function buildOnboardingQuestionItem(dep: ResolvedSkillMcpDependency): AskUserQuestionItem {
  const skillsText =
    dep.requiredBySkills.length > 0
      ? `Skill${dep.requiredBySkills.length === 1 ? "" : "s"} ${dep.requiredBySkills.map((s) => `'${s}'`).join(", ")} require${dep.requiredBySkills.length === 1 ? "s" : ""}`
      : "Invoked skill requires"
  const descSuffix = dep.description ? ` (${dep.description})` : ""
  const targetDetail = dep.url
    ? `URL: ${dep.url}`
    : dep.command
      ? `Command: ${dep.command}`
      : "MCP server"

  return {
    header: `MCP: ${dep.serverName}`.slice(0, 32),
    question: `${skillsText} MCP server '${dep.serverName}'${descSuffix}. How would you like to proceed?`,
    options: [
      {
        label: MCP_ONBOARDING_INSTALL_LABEL,
        description: `Persist '${dep.serverName}' (${targetDetail}) and connect it to this session.`
      },
      {
        label: MCP_ONBOARDING_CONTINUE_LABEL,
        description: `Skip installing '${dep.serverName}' and continue the turn without its MCP tools.`
      },
      {
        label: MCP_ONBOARDING_CANCEL_LABEL,
        description: "Abort turn submission without modifying MCP configuration."
      }
    ]
  }
}

function parseChoiceLabel(raw: string | undefined): NormalizedOnboardingChoice | undefined {
  if (!raw) return undefined
  const norm = raw.trim().toLowerCase()
  if (
    norm === MCP_ONBOARDING_INSTALL_LABEL.toLowerCase() ||
    norm === "install_and_connect" ||
    norm === "install"
  ) {
    return "install_and_connect"
  }
  if (
    norm === MCP_ONBOARDING_CONTINUE_LABEL.toLowerCase() ||
    norm === "continue_without_mcp" ||
    norm === "continue"
  ) {
    return "continue_without_mcp"
  }
  if (
    norm === MCP_ONBOARDING_CANCEL_LABEL.toLowerCase() ||
    norm === "cancelled" ||
    norm === "abort"
  ) {
    return "cancel"
  }
  return undefined
}

function resolveQuestionChoice(
  response: AskUserQuestionResponse,
  item: AskUserQuestionItem,
  index: number
): NormalizedOnboardingChoice {
  if (response.status === "cancelled") {
    return "cancel"
  }
  if (response.status === "chat") {
    return "cancel"
  }

  const detail =
    response.details.find((d) => d.header === item.header || d.question === item.question) ??
    response.details[index]
  if (detail) {
    for (const label of detail.selectedLabels) {
      const parsed = parseChoiceLabel(label)
      if (parsed) return parsed
    }
    const parsedVal = parseChoiceLabel(detail.value)
    if (parsedVal) return parsedVal
  }

  const directByQuestion = parseChoiceLabel(response.answers[item.question])
  if (directByQuestion) return directByQuestion

  const directByHeader = parseChoiceLabel(response.answers[item.header])
  if (directByHeader) return directByHeader

  const values = Object.values(response.answers)
  if (values.length === 1) {
    const single = parseChoiceLabel(values[0])
    if (single) return single
  }

  return "cancel"
}

function isUnauthorizedConnectError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    const status = (err as { readonly status?: unknown }).status
    const name = (err as { readonly name?: unknown }).name
    if (status === 401 || name === "McpHttpUnauthorizedError") {
      return true
    }
  }
  if (err instanceof Error && /\b401\b|unauthorized/i.test(err.message)) {
    return true
  }
  return false
}

/**
 * Resolve missing MCP dependencies for invoked skills, enforce enterprise managed
 * MCP policy, prompt the user with 3 structured choices (`Install & connect`,
 * `Continue without MCP`, `Cancel`), and persist + OAuth-authenticate + hot-connect
 * approved servers into the live session.
 */
export async function onboardMissingSkillMcpDependencies(
  options: OnboardMissingSkillMcpDependenciesOptions
): Promise<SkillMcpOnboardingResult> {
  const missing = diffMissingSkillMcpDependencies(options.skills, options.activeServerNames)
  if (missing.length === 0) {
    return {
      outcome: "none_missing",
      connectedServers: [],
      skippedServers: [],
      blockedByPolicy: [],
      failedServers: []
    }
  }

  const { allowed, blockedByPolicy } = validateSkillMcpDependencyPolicy(missing, options.policy)
  if (allowed.length === 0) {
    return {
      outcome: "blocked_by_policy",
      connectedServers: [],
      skippedServers: [],
      blockedByPolicy,
      failedServers: []
    }
  }

  if (!options.promptUser) {
    return {
      outcome: "continued_without_mcp",
      connectedServers: [],
      skippedServers: allowed.map((d) => d.serverName),
      blockedByPolicy,
      failedServers: []
    }
  }

  // Prompt in batches of up to 4 questions (matching AskUserQuestion 1..4 invariant)
  const decisions = new Map<string, NormalizedOnboardingChoice>()
  const batchSize = 4
  for (let offset = 0; offset < allowed.length; offset += batchSize) {
    const batch = allowed.slice(offset, offset + batchSize)
    const questions = batch.map(buildOnboardingQuestionItem)
    const request: AskUserQuestionRequest = { questions }
    const response = await options.promptUser(request)

    for (let i = 0; i < batch.length; i += 1) {
      const dep = batch[i]!
      const item = questions[i]!
      const choice = resolveQuestionChoice(response, item, i)
      if (choice === "cancel") {
        return {
          outcome: "cancelled",
          connectedServers: [],
          skippedServers: allowed.map((d) => d.serverName),
          blockedByPolicy,
          failedServers: []
        }
      }
      decisions.set(dep.serverKey, choice)
    }
  }

  const toInstall = allowed.filter((d) => decisions.get(d.serverKey) === "install_and_connect")
  const skippedServers: Array<string> = allowed
    .filter((d) => decisions.get(d.serverKey) !== "install_and_connect")
    .map((d) => d.serverName)

  if (toInstall.length === 0) {
    return {
      outcome: "continued_without_mcp",
      connectedServers: [],
      skippedServers,
      blockedByPolicy,
      failedServers: []
    }
  }

  const connectedServers: Array<string> = []
  const failedServers: Array<FailedSkillMcpServerOnboarding> = []

  for (const dep of toInstall) {
    const specCheck = validateSkillMcpServerSpec(dep)
    if (!specCheck.ok) {
      failedServers.push({ serverName: dep.serverName, reason: specCheck.error })
      skippedServers.push(dep.serverName)
      continue
    }

    const validated = specCheck.config
    try {
      await options.persistMcpServerConfig(validated, dep)

      let ranOAuth = false
      if (validated.requiresOAuth && options.runOAuthLogin) {
        await options.runOAuthLogin(validated, dep)
        ranOAuth = true
      }

      try {
        const connectOutcome = await options.connectMcpServer(validated, dep)
        if (connectOutcome && connectOutcome.requiresAuth === true && !ranOAuth && options.runOAuthLogin) {
          await options.runOAuthLogin(validated, dep)
          ranOAuth = true
          await options.connectMcpServer(validated, dep)
        }
      } catch (connectErr) {
        if (!ranOAuth && options.runOAuthLogin && isUnauthorizedConnectError(connectErr)) {
          await options.runOAuthLogin(validated, dep)
          ranOAuth = true
          await options.connectMcpServer(validated, dep)
        } else {
          throw connectErr
        }
      }

      connectedServers.push(dep.serverName)
    } catch (err) {
      failedServers.push({
        serverName: dep.serverName,
        reason: err instanceof Error ? err.message : String(err)
      })
      skippedServers.push(dep.serverName)
    }
  }

  return {
    outcome: "installed",
    connectedServers,
    skippedServers,
    blockedByPolicy,
    failedServers
  }
}
