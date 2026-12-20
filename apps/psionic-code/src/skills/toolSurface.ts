/**
 * Layer 3 — Cache-Stable `skill` Tool (with `resource` + `cursor` progressive disclosure)
 * and Deferred Paginated `skill_list` Tool (#14874 CS-05 + #14870 static description).
 */
import type {
  SkillContextMode,
  SkillScope,
  SkillSource
} from "@openagentsinc/agent/skills/index.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ToolApprovalHandler } from "../chat/permissions.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  DEFAULT_SKILL_LIST_BUDGET_CHARS,
  expandSkillPrompt,
  formatBudgetedSkillListing,
  readSkillBody,
  type DiscoveredSkillEntry
} from "./discovery.ts"
import {
  hasSkillSupportingResources,
  isBundledVirtualSkill,
  listSkillSupportingResources,
  readPaginatedSkillMarkdown,
  readSkillResource,
  type SkillSupportingResourceManifest
} from "./resourceReader.ts"

export const SKILL_TOOL_NAME = "skill" as const
export const SKILL_LIST_TOOL_NAME = "skill_list" as const

/**
 * 100% static, byte-identical description across all skill counts and toggle states
 * so installing, editing, or disabling skills never invalidates the LLM tool-schema KV prefix.
 */
export const STATIC_SKILL_TOOL_DESCRIPTION =
  "Load SKILL.md instructions or a supporting resource (`references/`, `scripts/`, `assets/`) for an installed or bundled skill. Skills marked `context: fork` execute in an isolated forked subagent on primary `SKILL.md` invocation; use `skill_list` to browse or search available skills."

export const STATIC_SKILL_LIST_TOOL_DESCRIPTION =
  "List and search enabled model-invocable skills across workspace, admin, global, plugin, and bundled scopes with cursor pagination. Invoke a returned skill via `skill({ name })`."

export const DEFAULT_SKILL_LIST_LIMIT = 20
export const MAX_SKILL_LIST_LIMIT = 50
export const DEFAULT_SKILL_LIST_RESPONSE_MAX_BYTES = 32 * 1024

const MAX_LIST_ITEM_DESCRIPTION_CHARS = 240

const SkillToolArgsJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.NonEmptyString,
    args: Schema.optionalKey(Schema.String),
    resource: Schema.optionalKey(Schema.String),
    cursor: Schema.optionalKey(Schema.String)
  })
)

const SkillListScopeSchema = Schema.Literals([
  "workspace",
  "admin",
  "global",
  "plugin",
  "bundled",
  "all"
])
export type SkillListScopeFilter = typeof SkillListScopeSchema.Type

const SkillListToolArgsJson = Schema.fromJsonString(
  Schema.Struct({
    scope: Schema.optionalKey(SkillListScopeSchema),
    query: Schema.optionalKey(Schema.String),
    cursor: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Number)
  })
)

export interface SkillForkInvocationInput {
  readonly skill: DiscoveredSkillEntry
  readonly args: string
  readonly expandedPrompt: string
  readonly body: string
  readonly context: WorkspaceToolContext
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
}

export interface SkillRuntimeHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
}

export interface SkillToolOptions {
  readonly onSkillInvoked?:
    | ((skill: DiscoveredSkillEntry, body: string, source: "tool" | "slash" | "paths") => void)
    | undefined
  readonly executeForkedSkill?:
    | ((input: SkillForkInvocationInput) => Effect.Effect<WorkspaceToolOutput>)
    | undefined
  readonly expandSkillPromptWithHooks?:
    | ((
        skill: DiscoveredSkillEntry,
        args: string,
        ctx: WorkspaceToolContext
      ) => Effect.Effect<string | undefined>)
    | undefined
  readonly expandSkillContentWithHooks?:
    | ((
        skill: DiscoveredSkillEntry,
        args: string,
        ctx: WorkspaceToolContext
      ) => Effect.Effect<string | undefined>)
    | undefined
  readonly budgetChars?: number | undefined
  readonly maxPageBytes?: number | undefined
  readonly trustedWorkspace?: boolean | (() => boolean) | undefined
}

export interface SkillWorkspaceTool extends WorkspaceTool {
  readonly skillListTool: WorkspaceTool
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: SkillRuntimeHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export interface SkillListToolOptions {
  readonly maxResponseBytes?: number | undefined
}

export interface SkillListItem {
  readonly name: string
  readonly displayName?: string | undefined
  readonly source: SkillSource
  readonly scope: SkillScope
  readonly description: string
  readonly shortDescription?: string | undefined
  readonly context: SkillContextMode
  readonly hasResources: boolean
  readonly skillPath: string
}

export interface SkillListResponse {
  readonly scope: SkillListScopeFilter
  readonly query?: string | undefined
  readonly totalMatching: number
  readonly count: number
  readonly hasMore: boolean
  readonly nextCursor?: string | undefined
  readonly skills: ReadonlyArray<SkillListItem>
}

export function isSkillTool(tool: WorkspaceTool): tool is SkillWorkspaceTool {
  return tool.name === SKILL_TOOL_NAME && "executeWithHooks" in tool
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('"', "&quot;")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
}

function unescapeXmlAttr(value: string): string {
  return value
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
}

function isModelInvocationDisabled(skill: DiscoveredSkillEntry): boolean {
  return (
    skill.disableModelInvocation === true ||
    skill.sidecar?.policy?.allowImplicitInvocation === false
  )
}

function resolveEffectiveSkillSource(skill: DiscoveredSkillEntry): SkillSource {
  if (skill.source !== undefined) return skill.source
  if (isBundledVirtualSkill(skill)) return "bundled"
  return skill.scope
}

export function formatSkillSupportingResourcesBlock(
  skillName: string,
  manifest: SkillSupportingResourceManifest
): string {
  if (manifest.entries.length === 0) return ""
  const truncatedAttr =
    manifest.truncatedCount > 0 ? ` truncated="${manifest.truncatedCount}"` : ""
  const lines: Array<string> = [
    `<skill_resources count="${manifest.totalCount}"${truncatedAttr} skill_root="${escapeXmlAttr(manifest.skillRoot)}">`
  ]
  for (const relPath of manifest.entries) {
    lines.push(`- ${relPath}`)
  }
  if (manifest.truncatedCount > 0) {
    lines.push(`- … (+${manifest.truncatedCount} more files omitted from manifest)`)
  }
  lines.push(
    `Load a supporting resource via \`skill({ name: "${skillName}", resource: "<path>" })\`.`
  )
  lines.push("</skill_resources>")
  return lines.join("\n")
}

export interface ExtractedSkillEnvelopePage {
  readonly content: string
  readonly byteOffset: number
  readonly pageByteLength: number
  readonly byteLength: number
  readonly hasMore: boolean
  readonly nextCursor?: string | undefined
  readonly skillRoot?: string | undefined
}

/**
 * Losslessly extracts the exact UTF-8 page payload and pagination metadata from a
 * `<skill ...>` or `<skill_resource ...>` tool response using `page_bytes`.
 */
export function extractSkillEnvelopePageContent(
  xmlOutput: string
): ExtractedSkillEnvelopePage | undefined {
  const openMatch = /^<(?:skill|skill_resource)\b([^>]*)>\n/.exec(xmlOutput)
  if (!openMatch) return undefined
  const attrsRaw = openMatch[1]!
  const readAttr = (attrName: string): string | undefined => {
    const m = new RegExp(`\\b${attrName}="([^"]*)"`).exec(attrsRaw)
    return m ? unescapeXmlAttr(m[1]!) : undefined
  }
  const pageBytesRaw = readAttr("page_bytes")
  if (pageBytesRaw === undefined) return undefined
  const pageBytes = Number.parseInt(pageBytesRaw, 10)
  if (!Number.isSafeInteger(pageBytes) || pageBytes < 0) return undefined

  const byteOffset = Number.parseInt(readAttr("byte_offset") ?? "0", 10)
  const byteLength = Number.parseInt(readAttr("byte_length") ?? String(pageBytes), 10)
  const hasMore = readAttr("has_more") === "true"
  const nextCursor = readAttr("next_cursor")
  const skillRoot = readAttr("skill_root")

  const bodyBuf = Buffer.from(xmlOutput.slice(openMatch[0].length), "utf8")
  const content = bodyBuf.subarray(0, Math.min(pageBytes, bodyBuf.byteLength)).toString("utf8")

  return {
    content,
    byteOffset: Number.isSafeInteger(byteOffset) ? byteOffset : 0,
    pageByteLength: pageBytes,
    byteLength: Number.isSafeInteger(byteLength) ? byteLength : pageBytes,
    hasMore,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(skillRoot !== undefined ? { skillRoot } : {})
  }
}

function clipSingleLineSummary(raw: string, maxChars: number): string {
  const normalized = raw.replace(/\s+/g, " ").trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, Math.max(16, maxChars - 1)).trimEnd()}…`
}

function parseListIndexCursor(
  rawCursor: string | undefined,
  totalCount: number
): { readonly ok: true; readonly index: number } | { readonly ok: false; readonly message: string } {
  if (rawCursor === undefined) return { ok: true, index: 0 }
  const trimmed = rawCursor.trim()
  if (trimmed.length === 0) return { ok: true, index: 0 }
  const match = /^(?:offset:)?(\d+)$/i.exec(trimmed)
  if (!match) {
    return {
      ok: false,
      message: `Invalid skill_list cursor '${rawCursor}'. Expected 'offset:<index>'.`
    }
  }
  const index = Number.parseInt(match[1]!, 10)
  if (!Number.isSafeInteger(index) || index < 0 || index > totalCount) {
    return {
      ok: false,
      message: `skill_list cursor '${rawCursor}' is out of range for ${totalCount} matching skill(s).`
    }
  }
  return { ok: true, index }
}

export function createSkillListTool(
  skillsOrGetter:
    | ReadonlyArray<DiscoveredSkillEntry>
    | (() => ReadonlyArray<DiscoveredSkillEntry>),
  options: SkillListToolOptions = {}
): WorkspaceTool {
  const resolveAllSkills = (): ReadonlyArray<DiscoveredSkillEntry> =>
    typeof skillsOrGetter === "function" ? skillsOrGetter() : skillsOrGetter

  const maxResponseBytes = Math.max(
    2_048,
    Math.floor(options.maxResponseBytes ?? DEFAULT_SKILL_LIST_RESPONSE_MAX_BYTES)
  )

  return {
    name: SKILL_LIST_TOOL_NAME,
    description: STATIC_SKILL_LIST_TOOL_DESCRIPTION,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["workspace", "admin", "global", "plugin", "bundled", "all"],
          description:
            "Optional skill source/scope filter ('workspace', 'admin', 'global', 'plugin', 'bundled', or 'all')."
        },
        query: {
          type: "string",
          description:
            "Optional case-insensitive filter matching skill name, displayName, shortDescription, or description."
        },
        cursor: {
          type: "string",
          description:
            "Optional pagination cursor ('offset:<index>') returned as nextCursor from a previous skill_list call."
        },
        limit: {
          type: "number",
          description: "Maximum skills to return per page (default: 20, max: 50)."
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(SkillListToolArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const parts: Array<string> = []
      if (decoded.value.scope && decoded.value.scope !== "all") {
        parts.push(`scope=${decoded.value.scope}`)
      }
      if (decoded.value.query && decoded.value.query.trim().length > 0) {
        parts.push(`q="${decoded.value.query.trim().slice(0, 24)}"`)
      }
      if (decoded.value.cursor && decoded.value.cursor.trim().length > 0) {
        parts.push(decoded.value.cursor.trim())
      }
      return parts.join(" ") || "all"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(SkillListToolArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid skill_list arguments",
            content:
              "Invalid `skill_list` arguments. Expected `{ scope?: 'workspace' | 'admin' | 'global' | 'plugin' | 'bundled' | 'all', query?: string, cursor?: string, limit?: number }`."
          }
        }

        const scopeFilter: SkillListScopeFilter = decoded.value.scope ?? "all"
        const queryTrimmed = (decoded.value.query ?? "").trim()
        const queryLower = queryTrimmed.toLowerCase()
        const limit = Math.max(
          1,
          Math.min(
            MAX_SKILL_LIST_LIMIT,
            Math.floor(decoded.value.limit ?? DEFAULT_SKILL_LIST_LIMIT)
          )
        )

        const eligible = resolveAllSkills().filter(
          (s) => s.enabled !== false && !isModelInvocationDisabled(s)
        )

        const filtered = eligible.filter((s) => {
          const effectiveSource = resolveEffectiveSkillSource(s)
          if (scopeFilter !== "all" && effectiveSource !== scopeFilter) {
            return false
          }
          if (queryLower.length === 0) {
            return true
          }
          const displayName = s.sidecar?.interface?.displayName ?? ""
          const shortDesc = s.sidecar?.interface?.shortDescription ?? ""
          const desc = s.description ?? ""
          return (
            s.name.toLowerCase().includes(queryLower) ||
            displayName.toLowerCase().includes(queryLower) ||
            shortDesc.toLowerCase().includes(queryLower) ||
            desc.toLowerCase().includes(queryLower)
          )
        })

        const parsedCursor = parseListIndexCursor(decoded.value.cursor, filtered.length)
        if (!parsedCursor.ok) {
          return {
            ok: false,
            preview: "invalid cursor",
            content: parsedCursor.message
          }
        }

        const startIdx = parsedCursor.index
        const pageItems: Array<SkillListItem> = []
        let approxBytes = 160

        for (
          let idx = startIdx;
          idx < filtered.length && pageItems.length < limit;
          idx += 1
        ) {
          const entry = filtered[idx]!
          const displayName = entry.sidecar?.interface?.displayName?.trim()
          const shortDescription = entry.sidecar?.interface?.shortDescription?.trim()
          const item: SkillListItem = {
            name: entry.name,
            ...(displayName ? { displayName } : {}),
            source: resolveEffectiveSkillSource(entry),
            scope: entry.scope,
            description: clipSingleLineSummary(
              entry.description ?? "",
              MAX_LIST_ITEM_DESCRIPTION_CHARS
            ),
            ...(shortDescription
              ? {
                  shortDescription: clipSingleLineSummary(
                    shortDescription,
                    MAX_LIST_ITEM_DESCRIPTION_CHARS
                  )
                }
              : {}),
            context: entry.context ?? "inline",
            hasResources: hasSkillSupportingResources(entry),
            skillPath: entry.skillPath
          }
          const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8") + 16
          if (pageItems.length > 0 && approxBytes + itemBytes > maxResponseBytes) {
            break
          }
          pageItems.push(item)
          approxBytes += itemBytes
        }

        const nextIdx = startIdx + pageItems.length
        const hasMore = nextIdx < filtered.length
        const payload: SkillListResponse = {
          scope: scopeFilter,
          ...(queryTrimmed.length > 0 ? { query: queryTrimmed } : {}),
          totalMatching: filtered.length,
          count: pageItems.length,
          hasMore,
          ...(hasMore ? { nextCursor: `offset:${nextIdx}` } : {}),
          skills: pageItems
        }

        return {
          ok: true,
          preview: `${pageItems.length}/${filtered.length} skill${filtered.length === 1 ? "" : "s"}`,
          content: JSON.stringify(payload, null, 2)
        }
      })
  }
}

export function createSkillTool(
  skillsOrGetter:
    | ReadonlyArray<DiscoveredSkillEntry>
    | (() => ReadonlyArray<DiscoveredSkillEntry>),
  options: SkillToolOptions = {}
): SkillWorkspaceTool {
  const resolveAllSkills = (): ReadonlyArray<DiscoveredSkillEntry> =>
    typeof skillsOrGetter === "function" ? skillsOrGetter() : skillsOrGetter

  const resolveEnabledSkills = (): ReadonlyArray<DiscoveredSkillEntry> =>
    resolveAllSkills().filter((s) => s.enabled !== false)

  const resolveTrustedWorkspace = (): boolean =>
    typeof options.trustedWorkspace === "function"
      ? options.trustedWorkspace()
      : options.trustedWorkspace === true

  const skillListTool = createSkillListTool(skillsOrGetter)

  const executeWithHooks = (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks: SkillRuntimeHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.suspend(() => {
      const decoded = Schema.decodeOption(SkillToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) {
        return Effect.succeed({
          ok: false,
          preview: "invalid skill name",
          content:
            "Invalid `skill` arguments. Expected `{ name: string, args?: string, resource?: string, cursor?: string }`."
        })
      }

      const requestedName = decoded.value.name.trim()
      const requestedNameLower = requestedName.toLowerCase()
      const allSkills = resolveAllSkills()
      const enabledSkills = allSkills.filter((s) => s.enabled !== false)

      const hit = enabledSkills.find((s) => s.name.toLowerCase() === requestedNameLower)
      if (!hit) {
        const disabledHit = allSkills.find(
          (s) => s.enabled === false && s.name.toLowerCase() === requestedNameLower
        )
        if (disabledHit) {
          return Effect.succeed({
            ok: false,
            preview: "skill disabled",
            content: `Skill '${disabledHit.name}' is disabled in settings.`
          })
        }

        const listing = formatBudgetedSkillListing(
          enabledSkills,
          options.budgetChars ?? DEFAULT_SKILL_LIST_BUDGET_CHARS
        )
        return Effect.succeed({
          ok: false,
          preview: "skill not found",
          content: `Skill '${requestedName}' not found. Available: ${listing.text}.`
        })
      }

      if (isModelInvocationDisabled(hit)) {
        return Effect.succeed({
          ok: false,
          preview: "model invocation disabled",
          content: `Skill '${hit.name}' has \`disable-model-invocation: true\` and cannot be invoked automatically by the model. Ask the user to run \`/${hit.name}\`.`
        })
      }

      // Supporting resource read (`references/`, `scripts/`, `assets/`)
      if (decoded.value.resource !== undefined) {
        const res = readSkillResource(hit, decoded.value.resource, {
          cursor: decoded.value.cursor,
          maxBytes: options.maxPageBytes
        })
        if (!res.ok) {
          const isSecurity = res.code === "path_traversal" || res.code === "symlink_escape"
          return Effect.succeed({
            ok: false,
            preview: isSecurity ? `security: ${res.code}` : res.code,
            content: `Error [${res.code}]: ${res.message}`
          })
        }

        if (res.isBinary) {
          return Effect.succeed({
            ok: true,
            preview: `binary (${res.mimeHint}, ${res.byteLength} B)`,
            content: [
              `<skill_resource skill="${escapeXmlAttr(hit.name)}" resource="${escapeXmlAttr(res.resourcePath)}" skill_root="${escapeXmlAttr(res.skillRoot)}" is_binary="true" mime_hint="${escapeXmlAttr(res.mimeHint)}" byte_length="${res.byteLength}" has_more="false">`,
              `Binary skill resource (mime_hint="${res.mimeHint}", byte_length=${res.byteLength}, resource="${res.resourcePath}", skill_root="${res.skillRoot}"). Raw binary bytes are omitted.`,
              "</skill_resource>"
            ].join("\n")
          })
        }

        const nextAttr =
          res.nextCursor !== undefined ? ` next_cursor="${escapeXmlAttr(res.nextCursor)}"` : ""
        const openTag = `<skill_resource skill="${escapeXmlAttr(hit.name)}" resource="${escapeXmlAttr(res.resourcePath)}" skill_root="${escapeXmlAttr(res.skillRoot)}" byte_offset="${res.byteOffset}" page_bytes="${res.pageByteLength}" byte_length="${res.byteLength}" has_more="${res.hasMore}"${nextAttr}>`
        const footerLines: Array<string> = []
        if (res.hasMore && res.nextCursor !== undefined) {
          footerLines.push(
            `[pagination: bytes ${res.byteOffset}..${res.byteOffset + res.pageByteLength} of ${res.byteLength} · has_more=true · next_cursor="${res.nextCursor}" — call skill({ name: "${hit.name}", resource: "${res.resourcePath}", cursor: "${res.nextCursor}" }) for next page]`
          )
        }
        footerLines.push("</skill_resource>")
        const separator = res.content.endsWith("\n") ? "" : "\n"
        return Effect.succeed({
          ok: true,
          preview: res.hasMore
            ? `${res.resourcePath} (${res.pageByteLength}/${res.byteLength} B, more)`
            : `${res.resourcePath} (${res.content.split("\n").length} lines)`,
          content: `${openTag}\n${res.content}${separator}${footerLines.join("\n")}`
        })
      }

      // Primary `SKILL.md` invocation: preserve `context: fork` subagent execution when cursor is omitted
      const userArgs = decoded.value.args?.trim() ?? ""
      if (decoded.value.cursor === undefined && hit.context === "fork" && options.executeForkedSkill) {
        const clipped = readSkillBody(hit)
        if (!clipped) {
          return Effect.succeed({
            ok: false,
            preview: "read failed",
            content: `Failed to read ${hit.skillPath}.`
          })
        }
        options.onSkillInvoked?.(hit, clipped, "tool")
        return Effect.gen(function* () {
          const gatedExpanded = options.expandSkillPromptWithHooks
            ? yield* options.expandSkillPromptWithHooks(hit, userArgs, context)
            : expandSkillPrompt(hit, userArgs, {
                trustedWorkspace: false,
                cwd: context.cwd
              })
          const expandedPrompt =
            gatedExpanded ??
            `<skill name="${escapeXmlAttr(hit.name)}" path="${escapeXmlAttr(hit.skillPath)}">\n${clipped}\n</skill>`
          return yield* options.executeForkedSkill!({
            skill: hit,
            args: userArgs,
            expandedPrompt,
            body: clipped,
            context,
            signal: hooks.signal,
            fetchImpl: hooks.fetchImpl,
            onApprovalRequest: hooks.onApprovalRequest,
            onProgress: hooks.onProgress
          })
        })
      }

      const md = readPaginatedSkillMarkdown(hit, {
        cursor: decoded.value.cursor,
        maxBytes: options.maxPageBytes
      })
      if (!md.ok) {
        return Effect.succeed({
          ok: false,
          preview: md.code === "invalid_cursor" ? "invalid cursor" : "read failed",
          content: md.message
        })
      }

      if (md.byteOffset === 0) {
        const compactionBody = readSkillBody(hit) ?? md.content.slice(0, 12_000)
        options.onSkillInvoked?.(hit, compactionBody, "tool")
      }

      const manifest = listSkillSupportingResources(hit)
      const resourcesBlock =
        md.byteOffset === 0 ? formatSkillSupportingResourcesBlock(hit.name, manifest) : ""
      const nextAttr =
        md.nextCursor !== undefined ? ` next_cursor="${escapeXmlAttr(md.nextCursor)}"` : ""
      const openTag = `<skill name="${escapeXmlAttr(hit.name)}" path="${escapeXmlAttr(hit.skillPath)}" skill_root="${escapeXmlAttr(md.skillRoot)}" byte_offset="${md.byteOffset}" page_bytes="${md.pageByteLength}" byte_length="${md.byteLength}" has_more="${md.hasMore}"${nextAttr}>`

      const trailingBlocks: Array<string> = []
      if (resourcesBlock.length > 0) {
        trailingBlocks.push(resourcesBlock)
      }
      if (md.hasMore && md.nextCursor !== undefined) {
        trailingBlocks.push(
          `[pagination: bytes ${md.byteOffset}..${md.byteOffset + md.pageByteLength} of ${md.byteLength} · has_more=true · next_cursor="${md.nextCursor}" — call skill({ name: "${hit.name}", cursor: "${md.nextCursor}" }) for next page]`
        )
      }
      trailingBlocks.push("</skill>")

      if (
        md.byteOffset === 0 &&
        !md.hasMore &&
        resolveTrustedWorkspace() &&
        md.content.includes("!`") &&
        options.expandSkillContentWithHooks
      ) {
        return Effect.gen(function* () {
          const expandedPage =
            (yield* options.expandSkillContentWithHooks!(hit, userArgs, context)) ?? md.content
          const sep = expandedPage.endsWith("\n") ? "" : "\n"
          return {
            ok: true,
            preview: `${expandedPage.split("\n").length} lines`,
            content: `${openTag}\n${expandedPage}${sep}${trailingBlocks.join("\n")}`
          }
        })
      }

      const separator = md.content.endsWith("\n") ? "" : "\n"
      return Effect.succeed({
        ok: true,
        preview: md.hasMore
          ? `${md.pageByteLength}/${md.byteLength} B (more)`
          : `${md.content.split("\n").length} lines`,
        content: `${openTag}\n${md.content}${separator}${trailingBlocks.join("\n")}`
      })
    })

  return {
    name: SKILL_TOOL_NAME,
    description: STATIC_SKILL_TOOL_DESCRIPTION,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Exact name of the skill to load (use skill_list or /skills to browse available skills)."
        },
        args: {
          type: "string",
          description:
            "Optional arguments or task prompt passed to the skill (especially useful for `context: fork` skills)."
        },
        resource: {
          type: "string",
          description:
            "Optional relative path under `references/`, `scripts/`, or `assets/` inside the skill directory (e.g. 'references/openai-yaml-schema.md')."
        },
        cursor: {
          type: "string",
          description:
            "Optional pagination cursor ('offset:<byteOffset>') returned as `next_cursor` for oversized SKILL.md or supporting resource files."
        }
      },
      required: ["name"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: (input) => {
      if (typeof input === "object" && input !== null && "name" in input) {
        const rawResource = (input as { readonly resource?: unknown }).resource
        if (typeof rawResource === "string" && rawResource.trim().length > 0) {
          return true
        }
        const rawCursor = (input as { readonly cursor?: unknown }).cursor
        if (typeof rawCursor === "string" && rawCursor.trim().length > 0) {
          return true
        }
        const rawName = (input as { readonly name?: unknown }).name
        if (typeof rawName === "string") {
          const hit = resolveEnabledSkills().find(
            (s) => s.name.toLowerCase() === rawName.trim().toLowerCase()
          )
          if (hit?.context === "fork") return false
        }
      }
      return true
    },
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(SkillToolArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const base = decoded.value.name
      if (decoded.value.resource && decoded.value.resource.trim().length > 0) {
        return `${base}:${decoded.value.resource.trim()}`
      }
      return base
    },
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks,
    skillListTool
  }
}
