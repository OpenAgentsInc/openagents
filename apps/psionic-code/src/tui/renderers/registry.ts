/**
 * Per-tool renderer registry & default dispatch table.
 */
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
import { renderAskUserQuestionTool, renderPlanTool } from "./planAndQuestionRenderers.ts"
import {
  normalizeToolName,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderPlan,
  type ToolRendererFn
} from "./renderShared.ts"
import { renderBashTool, renderSearchTool } from "./shellRenderers.ts"
import {
  renderLspTool,
  renderMcpTool,
  renderWebFetchTool,
  renderWebSearchTool
} from "./webAndMcpRenderers.ts"

export class ToolRendererRegistry {
  private readonly exact = new Map<string, ToolRendererFn>()
  private readonly prefixMatchers: Array<{
    readonly prefix: string
    readonly renderer: ToolRendererFn
  }> = []
  private fallback: ToolRendererFn

  constructor(fallback: ToolRendererFn = renderGenericTool) {
    this.fallback = fallback
  }

  register(names: string | ReadonlyArray<string>, renderer: ToolRendererFn): this {
    const list = typeof names === "string" ? [names] : names
    for (const name of list) {
      this.exact.set(normalizeToolName(name), renderer)
    }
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
    return this
  }

  setFallback(renderer: ToolRendererFn): this {
    this.fallback = renderer
    return this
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

  render(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
    const renderer = this.resolve(input.name, input)
    return renderer(input, ctx)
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
    .register(["list_mcp_resources", "read_mcp_resource"], renderMcpTool)
    .registerPrefix("mcp__", renderMcpTool)
    .registerPrefix("mcp:", renderMcpTool)
    .register("lsp", renderLspTool)
    .registerPrefix("lsp_", renderLspTool)
    .register(["enter_plan_mode", "exit_plan_mode", "plan"], renderPlanTool)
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
