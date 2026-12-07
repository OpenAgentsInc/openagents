import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { AuthorProvenanceTier } from "@openagentsinc/shared/slack-action-review.ts"

export const MAX_INVOKED_SKILLS_PER_MESSAGE = 6

export interface StaticToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchemaJson: Record<string, unknown>
  readonly readOnlyHint?: boolean | undefined
  readonly destructiveHint?: boolean | undefined
  readonly parentOnly?: boolean | undefined
  readonly publicConversationOnly?: boolean | undefined
}

export interface SkillDefinition {
  readonly name: string
  readonly description: string
  readonly body: string
  readonly disableModelInvocation: boolean
  readonly referencedSkills: ReadonlyArray<string>
  readonly sourcePath?: string | undefined
}

export interface TurnToolContext {
  readonly conversationKey: string
  readonly visibility: "public" | "private" | "slack_connect" | "dm"
  readonly sourceKind: "human_message" | "automation" | "watch_event" | "child_agent"
  readonly serviceAccountOnlyTools?: ReadonlyArray<string> | undefined
  readonly customDisabledReasons?: Readonly<Record<string, string>> | undefined
}

export type BeforeToolDecision =
  | { readonly kind: "allow"; readonly replacedInput?: Record<string, unknown> | undefined; readonly envVars: Readonly<Record<string, string>> }
  | { readonly kind: "redirect"; readonly message: string }
  | { readonly kind: "deny"; readonly reason: string }

export type BeforeToolHook = (ctx: {
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly workspaceName?: string | undefined
  readonly redirect: (message: string) => void
  readonly deny: (reason: string) => void
  readonly replaceInput: (nextInput: unknown) => void
  readonly setEnv: (key: string, value: string) => void
}) => void | Promise<void>

export type AfterToolHook = (ctx: {
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly structuredOutput: unknown
  readonly workspaceName?: string | undefined
  readonly nudge: (message: string) => void
  readonly deny: (reason: string) => void
}) => void | Promise<void>

export interface AfterToolOutcome<T = unknown> {
  readonly denied: boolean
  readonly denyReason?: string | undefined
  readonly structuredOutput: T
  readonly nudges: ReadonlyArray<string>
}

export interface PersonaBundle {
  readonly soulMd: string
  readonly worldMd: string
  readonly descriptionMd: string
  readonly referenceDocs: Readonly<Record<string, string>>
}

export interface SlackAppValidationResult {
  readonly valid: boolean
  readonly errors: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
  readonly pluginCount: number
  readonly skillCount: number
}

const isPlainObject = (val: unknown): val is Record<string, unknown> =>
  val !== null && typeof val === "object" && !Array.isArray(val)

export const computeStaticToolsPromptCacheHash = (
  tools: ReadonlyArray<StaticToolDefinition>
): string => {
  const canonical = tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchemaJson: t.inputSchemaJson
  }))
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex")
}

/**
 * Computes turn-specific disabled tool reasons WITHOUT mutating the static tool array,
 * keeping provider KV / prompt caches 100% warm across turns.
 */
export const computeDisabledToolsForTurn = (
  tools: ReadonlyArray<StaticToolDefinition>,
  ctx: TurnToolContext
): Readonly<Record<string, string>> => {
  const disabled: Record<string, string> = {}
  for (const tool of tools) {
    if (ctx.customDisabledReasons?.[tool.name]) {
      disabled[tool.name] = ctx.customDisabledReasons[tool.name]!
      continue
    }
    if (ctx.sourceKind === "child_agent" && tool.parentOnly) {
      disabled[tool.name] = `Child agents cannot call ${tool.name}.`
      continue
    }
    if (ctx.visibility !== "public" && tool.publicConversationOnly) {
      disabled[tool.name] = `${tool.name} is disabled in private conversations and DMs.`
      continue
    }
    if (
      ctx.serviceAccountOnlyTools !== undefined &&
      !ctx.serviceAccountOnlyTools.includes(tool.name)
    ) {
      disabled[tool.name] = `${tool.name} is unavailable under the shared service-account policy.`
    }
  }
  return disabled
}

/**
 * Parses `$skill-name` (and `/skill-name` compatibility) invocations.
 * Only human messages and saved Automation instructions (`authorTier === "requester"`) may invoke skills.
 * Event payloads, child-agent outputs, and tool outputs return `[]`.
 */
export const resolveTurnSkills = (opts: {
  readonly text: string
  readonly authorTier: AuthorProvenanceTier
  readonly sourceKind: TurnToolContext["sourceKind"]
  readonly catalog: ReadonlyArray<SkillDefinition>
  readonly alreadyLoadedInConversation?: ReadonlySet<string> | undefined
  readonly allowImplicitModelMatch?: boolean | undefined
}): {
  readonly loadedSkills: ReadonlyArray<SkillDefinition>
  readonly newlyLoadedNames: ReadonlyArray<string>
} => {
  const byName = new Map(opts.catalog.map((s) => [s.name.toLowerCase(), s]))
  const activeNames = new Set<string>(
    opts.alreadyLoadedInConversation ? [...opts.alreadyLoadedInConversation] : []
  )
  const newlyLoaded: Array<string> = []

  const canInvokeExplicitly =
    opts.authorTier === "requester" &&
    (opts.sourceKind === "human_message" || opts.sourceKind === "automation")

  if (canInvokeExplicitly) {
    // Strip code spans before scanning for $skill-name or /skill-name tokens
    const stripped = opts.text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ")
    const tokenRe = /(?:^|\s)[$/]([a-z0-9][a-z0-9_-]{0,63})(?=\s|$|[.,!?;:])/gi
    let match: RegExpExecArray | null
    let count = 0
    while ((match = tokenRe.exec(stripped)) !== null && count < MAX_INVOKED_SKILLS_PER_MESSAGE) {
      const candidate = match[1]!.toLowerCase()
      const skill = byName.get(candidate)
      if (!skill) continue
      count += 1
      if (!activeNames.has(skill.name)) {
        activeNames.add(skill.name)
        newlyLoaded.push(skill.name)
      }
      // Transitive `$skill-name` references inside an explicitly loaded skill's SKILL.md
      for (const refName of skill.referencedSkills) {
        const refSkill = byName.get(refName.toLowerCase())
        if (refSkill && !activeNames.has(refSkill.name)) {
          activeNames.add(refSkill.name)
          newlyLoaded.push(refSkill.name)
        }
      }
    }
  }

  // Implicit model skill matching never loads `disableModelInvocation: true` skills
  if (opts.allowImplicitModelMatch && canInvokeExplicitly) {
    const lowerText = opts.text.toLowerCase()
    for (const skill of opts.catalog) {
      if (skill.disableModelInvocation || activeNames.has(skill.name)) continue
      if (lowerText.includes(skill.name.toLowerCase())) {
        activeNames.add(skill.name)
        newlyLoaded.push(skill.name)
        for (const refName of skill.referencedSkills) {
          const refSkill = byName.get(refName.toLowerCase())
          if (refSkill && !activeNames.has(refSkill.name)) {
            activeNames.add(refSkill.name)
            newlyLoaded.push(refSkill.name)
          }
        }
      }
    }
  }

  const loadedSkills = opts.catalog.filter((s) => activeNames.has(s.name))
  return { loadedSkills, newlyLoadedNames: newlyLoaded }
}

export const defaultGitCloneRedirectHook: BeforeToolHook = (ctx) => {
  if (ctx.toolName === "bash" || ctx.toolName === "shell") {
    const cmd = typeof ctx.input["command"] === "string" ? ctx.input["command"] : ""
    if (/\bgit\s+clone\b/.test(cmd)) {
      ctx.redirect(
        "Use `github_cloneRepository` instead of raw `git clone` so prewarmed Workspace checkouts and repository-scoped tokens are used."
      )
    }
  }
}

export const runBeforeToolExecuteHooks = async (opts: {
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly disabledTools?: Readonly<Record<string, string>> | undefined
  readonly workspaceName?: string | undefined
  readonly hooks?: ReadonlyArray<BeforeToolHook> | undefined
}): Promise<BeforeToolDecision> => {
  const disabledReason = opts.disabledTools?.[opts.toolName]
  if (disabledReason) {
    return { kind: "deny", reason: disabledReason }
  }

  let currentInput: Record<string, unknown> = { ...opts.input }
  const envVars: Record<string, string> = {}
  let redirectMessage: string | undefined
  let denyReason: string | undefined

  const hooks = [defaultGitCloneRedirectHook, ...(opts.hooks ?? [])]
  for (const hook of hooks) {
    try {
      await hook({
        toolName: opts.toolName,
        input: currentInput,
        workspaceName: opts.workspaceName,
        redirect: (msg) => {
          redirectMessage = msg
        },
        deny: (reason) => {
          denyReason = reason
        },
        replaceInput: (nextInput) => {
          if (!isPlainObject(nextInput)) {
            throw new TypeError("replaceInput requires a plain object-shaped tool input.")
          }
          currentInput = { ...nextInput }
        },
        setEnv: (k, v) => {
          envVars[k] = v
        }
      })
    } catch (err) {
      if (err instanceof TypeError && err.message.includes("replaceInput")) {
        return { kind: "deny", reason: err.message }
      }
      // Non-validation hook exceptions are logged and ignored so tool execution remains resilient.
    }
    if (denyReason) return { kind: "deny", reason: denyReason }
    if (redirectMessage) return { kind: "redirect", message: redirectMessage }
  }

  return {
    kind: "allow",
    replacedInput: currentInput,
    envVars
  }
}

/**
 * Runs post-tool hooks, keeping `structuredOutput` untouched so JSON and Code Mode scripts stay valid
 * while returning `nudges` out-of-band.
 */
export const runAfterToolExecuteHooks = async <T>(opts: {
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly structuredOutput: T
  readonly workspaceName?: string | undefined
  readonly hooks?: ReadonlyArray<AfterToolHook> | undefined
}): Promise<AfterToolOutcome<T>> => {
  const nudges: Array<string> = []
  let denyReason: string | undefined

  for (const hook of opts.hooks ?? []) {
    try {
      await hook({
        toolName: opts.toolName,
        input: opts.input,
        structuredOutput: opts.structuredOutput,
        workspaceName: opts.workspaceName,
        nudge: (msg) => {
          if (msg.trim().length > 0) nudges.push(msg.trim())
        },
        deny: (reason) => {
          denyReason = reason
        }
      })
    } catch {
      // Hook errors leave tool result unchanged
    }
    if (denyReason) {
      return {
        denied: true,
        denyReason,
        structuredOutput: opts.structuredOutput,
        nudges
      }
    }
  }

  return {
    denied: false,
    structuredOutput: opts.structuredOutput,
    nudges
  }
}

export const parseSkillMarkdownFile = (raw: string): {
  readonly frontmatter: Readonly<Record<string, string>>
  readonly body: string
  readonly referencedSkills: ReadonlyArray<string>
} => {
  const fm: Record<string, string> = {}
  let body = raw
  if (raw.startsWith("---\n") || raw.startsWith("---\r\n")) {
    const endIdx = raw.indexOf("\n---", 4)
    if (endIdx !== -1) {
      const fmBlock = raw.slice(4, endIdx)
      const afterDash = raw.indexOf("\n", endIdx + 4)
      body = afterDash === -1 ? "" : raw.slice(afterDash + 1)
      for (const line of fmBlock.split(/\r?\n/)) {
        const colon = line.indexOf(":")
        if (colon > 0) {
          const k = line.slice(0, colon).trim()
          const v = line.slice(colon + 1).trim().replace(/^["']|["']$/g, "")
          fm[k] = v
        }
      }
    }
  }
  const refs = new Set<string>()
  const refRe = /\$([a-z0-9][a-z0-9_-]{0,63})\b/gi
  let m: RegExpExecArray | null
  while ((m = refRe.exec(body)) !== null) {
    refs.add(m[1]!)
  }
  return {
    frontmatter: fm,
    body: body.trim(),
    referencedSkills: [...refs]
  }
}

export const loadPersonaBundleFromDir = (appDir: string): PersonaBundle => {
  const readOpt = (name: string): string => {
    const p = path.join(appDir, name)
    return fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, "utf8").trim() : ""
  }
  const referenceDocs: Record<string, string> = {}
  if (fs.existsSync(appDir) && fs.statSync(appDir).isDirectory()) {
    for (const entry of fs.readdirSync(appDir)) {
      if (
        entry.endsWith(".md") &&
        entry !== "SOUL.md" &&
        entry !== "WORLD.md" &&
        entry !== "DESCRIPTION.md"
      ) {
        const full = path.join(appDir, entry)
        if (fs.statSync(full).isFile()) {
          referenceDocs[entry] = fs.readFileSync(full, "utf8").trim()
        }
      }
    }
  }
  return {
    soulMd: readOpt("SOUL.md"),
    worldMd: readOpt("WORLD.md"),
    descriptionMd: readOpt("DESCRIPTION.md"),
    referenceDocs
  }
}

/**
 * Validates app-root `SOUL.md`, `WORLD.md`, `DESCRIPTION.md`, `skills/<name>/SKILL.md`,
 * and `plugins/<name>/plugin.yaml` before deploy (`oa:slack check`).
 */
export const validateSlackAppDirectory = (
  targetDir: string,
  configDefaultKeys: ReadonlyArray<string> = []
): SlackAppValidationResult => {
  const errors: Array<string> = []
  const warnings: Array<string> = []
  let pluginCount = 0
  let skillCount = 0

  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    return {
      valid: false,
      errors: [`Target directory does not exist: ${targetDir}`],
      warnings: [],
      pluginCount: 0,
      skillCount: 0
    }
  }

  const appSubdir = fs.existsSync(path.join(targetDir, "app"))
    ? path.join(targetDir, "app")
    : targetDir
  const hasMarkers =
    fs.existsSync(path.join(appSubdir, "SOUL.md")) ||
    fs.existsSync(path.join(appSubdir, "WORLD.md")) ||
    fs.existsSync(path.join(appSubdir, "DESCRIPTION.md")) ||
    fs.existsSync(path.join(appSubdir, "skills")) ||
    fs.existsSync(path.join(appSubdir, "plugins"))

  if (hasMarkers) {
    for (const marker of ["SOUL.md", "WORLD.md", "DESCRIPTION.md"]) {
      if (!fs.existsSync(path.join(appSubdir, marker))) {
        warnings.push(`Missing optional persona file: ${path.join(appSubdir, marker)}`)
      }
    }
  }

  const seenPluginNames = new Set<string>()
  const seenSkillNames = new Set<string>()
  const registeredConfigKeys = new Set<string>([
    "github.org",
    "github.repo",
    "linear.team",
    "linear.project",
    "sentry.org",
    "sentry.project",
    "datadog.env",
    "datadog.service",
    "cloudflare.account.id",
    "cloudflare.zone.id",
    "cloudflare.worker.name",
    "vercel.project",
    "vercel.team"
  ])

  const checkSkillsRoot = (skillsRoot: string): void => {
    if (!fs.existsSync(skillsRoot) || !fs.statSync(skillsRoot).isDirectory()) return
    for (const dirName of fs.readdirSync(skillsRoot)) {
      const skillDir = path.join(skillsRoot, dirName)
      if (!fs.statSync(skillDir).isDirectory()) continue
      const skillFile = path.join(skillDir, "SKILL.md")
      if (!fs.existsSync(skillFile)) continue
      skillCount += 1
      const parsed = parseSkillMarkdownFile(fs.readFileSync(skillFile, "utf8"))
      const declaredName = parsed.frontmatter["name"]
      if (!declaredName) {
        errors.push(`${skillFile}: missing required frontmatter field "name"`)
        continue
      }
      if (declaredName !== dirName) {
        errors.push(`${skillFile}: name "${declaredName}" must match directory "${dirName}"`)
      }
      if (seenSkillNames.has(declaredName)) {
        errors.push(`${skillFile}: duplicate skill name "${declaredName}"`)
      }
      seenSkillNames.add(declaredName)
      if (parsed.body.length === 0) {
        warnings.push(`${skillFile}: skill has frontmatter but empty instruction body`)
      }
    }
  }

  checkSkillsRoot(path.join(appSubdir, "skills"))

  const pluginsRoot = path.join(appSubdir, "plugins")
  if (fs.existsSync(pluginsRoot) && fs.statSync(pluginsRoot).isDirectory()) {
    for (const pDirName of fs.readdirSync(pluginsRoot)) {
      const pDir = path.join(pluginsRoot, pDirName)
      if (!fs.statSync(pDir).isDirectory()) continue
      const manifestFile = path.join(pDir, "plugin.yaml")
      if (fs.existsSync(manifestFile)) {
        pluginCount += 1
        const rawYaml = fs.readFileSync(manifestFile, "utf8")
        const nameMatch = /^name:\s*([^\s#]+)/m.exec(rawYaml)
        const pName = nameMatch?.[1]?.trim() ?? ""
        if (!pName) {
          errors.push(`${manifestFile}: missing required "name:" field`)
        } else {
          if (seenPluginNames.has(pName)) {
            errors.push(`${manifestFile}: duplicate plugin name "${pName}"`)
          }
          seenPluginNames.add(pName)
        }
      }
      checkSkillsRoot(path.join(pDir, "skills"))
    }
  }

  for (const key of configDefaultKeys) {
    if (!registeredConfigKeys.has(key)) {
      warnings.push(`Unknown configDefaults key "${key}" (not claimed by loaded plugins).`)
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    pluginCount,
    skillCount
  }
}
