/**
 * Per-tool renderer registry & default dispatch table.
 */
import type { PsionicThemeTokens } from "../theme.ts"
import {
  renderAgentTool,
  renderCronTool,
  renderGenericTool,
  renderSilentAtRestTool,
  renderSkillTool,
  renderWorktreeTool
} from "./agentAndTaskRenderers.ts"
import {
  renderEditTool,
  renderNotebookTool,
  renderReadTool,
  renderWriteTool
} from "./fileDiffRenderers.ts"
import { renderAskUserQuestionTool } from "./planAndQuestionRenderers.ts"
import {
  normalizeToolName,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderPlan,
  type ToolRendererFn
} from "./renderShared.ts"
import { renderBashTool, renderSearchTool } from "./shellRenderers.ts"
import {
  renderGenerateImageTool,
  renderLspTool,
  renderMcpTool,
  renderWebFetchTool,
  renderWebSearchTool
} from "./webAndMcpRenderers.ts"

export const MAX_CACHED_KEYS_PER_INPUT = 8

export class ToolRendererRegistry {
  private readonly exact = new Map<string, ToolRendererFn>()
  private readonly prefixMatchers: Array<{
    readonly prefix: string
    readonly renderer: ToolRendererFn
  }> = []
  private fallback: ToolRendererFn
  private planCache = new WeakMap<ToolRenderInput, Map<string, ToolRenderPlan>>()
  private readonly themeIds = new WeakMap<PsionicThemeTokens, number>()
  private nextThemeId = 1

  constructor(fallback: ToolRendererFn = renderGenericTool) {
    this.fallback = fallback
  }

  register(names: string | ReadonlyArray<string>, renderer: ToolRendererFn): this {
    const list = typeof names === "string" ? [names] : names
    for (const name of list) {
      this.exact.set(normalizeToolName(name), renderer)
    }
    this.planCache = new WeakMap()
    return this
  }

  registerPrefix(prefix: string, renderer: ToolRendererFn): this {
    const norm = normalizeToolName(prefix)
    const idx = this.prefixMatchers.findIndex((m) => m.prefix === norm)
    if (idx >= 0) {
      this.prefixMatchers[idx] = { prefix: norm, renderer }
    } else {
      this.prefixMatchers.push({ prefix: norm, renderer })
    }
    this.planCache = new WeakMap()
    return this
  }

  setFallback(renderer: ToolRendererFn): this {
    this.fallback = renderer
    this.planCache = new WeakMap()
    return this
  }

  clearCache(): void {
    this.planCache = new WeakMap()
  }

  has(name: string): boolean {
    const norm = normalizeToolName(name)
    if (this.exact.has(norm)) return true
    return this.prefixMatchers.some((m) => norm.startsWith(m.prefix))
  }

  resolve(name: string, input?: Pick<ToolRenderInput, "mcpInfo">): ToolRendererFn {
    const norm = normalizeToolName(name)
    const direct = this.exact.get(norm)
    if (direct) return direct
    for (const matcher of this.prefixMatchers) {
      if (norm.startsWith(matcher.prefix)) {
        return matcher.renderer
      }
    }
    if (input?.mcpInfo !== undefined) {
      return renderMcpTool
    }
    return this.fallback
  }

  private resolveThemeKey(theme: PsionicThemeTokens): string {
    let id = 0
    if (theme !== null && typeof theme === "object") {
      const existing = this.themeIds.get(theme)
      if (existing !== undefined) {
        id = existing
      } else {
        id = this.nextThemeId
        this.nextThemeId += 1
        this.themeIds.set(theme, id)
      }
    }
    const fingerprint = `${theme?.surface?.ground ?? ""}|${theme?.text?.primary ?? ""}|${theme?.tool?.settledHeaderFg ?? ""}|${theme?.diff?.addedText ?? ""}|${theme?.diff?.removedText ?? ""}`
    return `${id}:${fingerprint}`
  }

  private buildCacheKey(input: ToolRenderInput, ctx: ToolRenderContext): string {
    const isRunning = input.state === "running"
    const blinkKey = isRunning
      ? ctx.prefersReducedMotion
        ? "rm"
        : ctx.blinkOn === false
          ? "0"
          : "1"
      : "s"
    const themeKey = this.resolveThemeKey(ctx.theme)
    return `${ctx.maxWidth ?? ""}\0${ctx.verbose ? "1" : "0"}\0${ctx.expansionMode ?? ""}\0${themeKey}\0${ctx.cwd ?? ""}\0${ctx.enableLinks !== false ? "1" : "0"}\0${ctx.suppressDecorativeBg ? "1" : "0"}\0${blinkKey}`
  }

  render(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
    const key = this.buildCacheKey(input, ctx)
    const existingMap = this.planCache.get(input)
    if (existingMap !== undefined) {
      const cached = existingMap.get(key)
      if (cached !== undefined) {
        return cached
      }
    }

    const renderer = this.resolve(input.name, input)
    const plan = renderer(input, ctx)

    let perInput = this.planCache.get(input)
    if (perInput === undefined) {
      perInput = new Map<string, ToolRenderPlan>()
      this.planCache.set(input, perInput)
    } else if (!perInput.has(key) && perInput.size >= MAX_CACHED_KEYS_PER_INPUT) {
      const oldest = perInput.keys().next().value
      if (oldest !== undefined) {
        perInput.delete(oldest)
      }
    }
    perInput.set(key, plan)
    return plan
  }

  listRegisteredNames(): ReadonlyArray<string> {
    return Array.from(this.exact.keys()).sort()
  }
}

export function createDefaultToolRendererRegistry(): ToolRendererRegistry {
  return new ToolRendererRegistry(renderGenericTool)
    .register(["read", "read_file", "read_pdf"], renderReadTool)
    .register(["edit", "edit_file"], renderEditTool)
    .register(["write", "write_file"], renderWriteTool)
    .register(["bash", "shell", "run_command"], renderBashTool)
    .register(["glob", "grep", "search", "list", "ls"], renderSearchTool)
    .register(["agent", "subagent"], renderAgentTool)
    .register(["webfetch", "web_fetch"], renderWebFetchTool)
    .register(["websearch", "web_search"], renderWebSearchTool)
    .register(["generate_image", "generateimage"], renderGenerateImageTool)
    .register(["list_mcp_resources", "read_mcp_resource"], renderMcpTool)
    .registerPrefix("mcp__", renderMcpTool)
    .registerPrefix("mcp:", renderMcpTool)
    .register("lsp", renderLspTool)
    .registerPrefix("lsp_", renderLspTool)
    .register("ask_user_question", renderAskUserQuestionTool)
    .register(["notebook_read", "notebookread", "notebook_edit", "notebookedit"], renderNotebookTool)
    .register("skill", renderSkillTool)
    .register(
      ["cron_create", "croncreate", "cron_list", "cronlist", "cron_delete", "crondelete"],
      renderCronTool
    )
    .register(
      ["enter_worktree", "enterworktree", "exit_worktree", "exitworktree"],
      renderWorktreeTool
    )
    .register(
      ["todowrite", "todo_write", "todoread", "todo_read", "get_dynamic_tools", "tool_search"],
      renderSilentAtRestTool
    )
}

export const defaultToolRendererRegistry: ToolRendererRegistry =
  createDefaultToolRendererRegistry()

export function renderToolCall(
  input: ToolRenderInput,
  ctx: ToolRenderContext,
  registry: ToolRendererRegistry = defaultToolRendererRegistry
): ToolRenderPlan {
  return registry.render(input, ctx)
}

export const dispatchToolRenderer = renderToolCall
