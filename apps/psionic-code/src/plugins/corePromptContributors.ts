/**
 * Tier-3 `first-party-effect` System Prompt & Per-Turn Injection Contributors (`ZC-04`, `#14971`).
 *
 * Decomposes `buildDefaultSystemPrompt`, `buildHeadlessSystemPrompt`, `buildSessionSystemPrompt`,
 * and per-turn `<system-reminder>` / `<context-delta>` / `<attached_file>` / `<hook_context>`
 * injections into plugin-owned contributors:
 *   - All 7 base prompt plugins enabled -> 100% byte-identical to baseline `buildDefaultSystemPrompt` / `buildHeadlessSystemPrompt`
 *   - Partial plugin enablement -> emits ONLY sections & tool names owned by enabled `psionic/*` plugins
 *   - Zero plugins enabled (`Disable All` / `bareModel`) -> `""` (`0` system prompt bytes & `0` synthetic tags)
 */
import { CORE_PLUGIN_IDS } from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  formatTurnAttachmentsBlock,
  type TurnStartAttachmentResult
} from "../chat/attachments.ts"
import {
  GIT_SAFETY_AND_REVERSIBILITY_RULES,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  buildDefaultSystemPrompt,
  type RuntimeIdentityContext
} from "../chat/provider.ts"
import { buildHeadlessSystemPrompt } from "../systemone/toolSurface.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import type { SessionActivePluginSnapshot } from "./corePluginContributors.ts"

const BASE_PROMPT_PLUGIN_IDS = [
  CORE_PLUGIN_IDS.persona,
  CORE_PLUGIN_IDS.environment,
  CORE_PLUGIN_IDS.projectInstructions,
  CORE_PLUGIN_IDS.filesystem,
  CORE_PLUGIN_IDS.search,
  CORE_PLUGIN_IDS.shell,
  CORE_PLUGIN_IDS.subagents
] as const

export function areAllBasePromptPluginsEnabled(
  pluginState: SessionActivePluginSnapshot | undefined
): boolean {
  if (!pluginState) return true
  return BASE_PROMPT_PLUGIN_IDS.every((id) => pluginState.isPluginEnabled(id))
}

/**
 * Builds the base system prompt from active `psionic/core-*` plugins.
 * Preserves exact byte-for-byte parity when all base prompt plugins are enabled,
 * and emits `""` when all base prompt plugins are disabled.
 */
export function buildPluginOwnedBaseSystemPrompt(input: {
  readonly cwd: string
  readonly headlessMode: boolean
  readonly identity?: RuntimeIdentityContext | undefined
  readonly pluginState?: SessionActivePluginSnapshot | undefined
}): string {
  const { cwd, headlessMode, identity, pluginState } = input
  if (!pluginState || areAllBasePromptPluginsEnabled(pluginState)) {
    return headlessMode
      ? buildHeadlessSystemPrompt(cwd, identity)
      : buildDefaultSystemPrompt(cwd, identity)
  }
  if (pluginState.bareModelMode) {
    return ""
  }

  const hasPersona = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.persona)
  const hasEnv = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.environment)
  const hasInstructions = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.projectInstructions)
  const hasFs = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.filesystem)
  const hasSearch = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.search)
  const hasShell = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.shell)
  const hasSubagents = pluginState.isPluginEnabled(CORE_PLUGIN_IDS.subagents)

  const preBoundary: Array<string> = []
  if (hasPersona) {
    preBoundary.push(
      headlessMode
        ? "You are Psionic Code (headless CLI mode), a concise, systems-minded coding agent built by OpenAgents."
        : "You are Psionic Code, a fast, concise, systems-minded terminal coding assistant built by OpenAgents."
    )
  }

  const activeToolLabels: Array<string> = []
  if (hasFs) activeToolLabels.push("`read`", "`list`", "`write`", "`edit`")
  if (hasSearch) activeToolLabels.push("`glob`", "`grep`")
  if (hasShell) activeToolLabels.push("`bash`", "`env_info`")
  if (hasSubagents) activeToolLabels.push("`agent`")

  if (activeToolLabels.length > 0) {
    preBoundary.push(`Available workspace tools: ${activeToolLabels.join(", ")}.`)
  }
  if (hasFs) {
    preBoundary.push(
      "When the user asks you to edit, remove, add, or fix files, apply the edits directly with `edit`/`write` right after reading the target file(s)."
    )
    preBoundary.push("Read files before editing them so `oldString` matches exact file content.")
  }
  if (hasFs || hasSearch) {
    preBoundary.push("Batch independent read-only tool calls in parallel in the same turn.")
  }
  if (hasInstructions) {
    preBoundary.push(
      "Obey `<workspace_instructions>` verbatim as project-level standing orders."
    )
  }
  if (hasSubagents && !headlessMode) {
    preBoundary.push(
      'Use the `agent` tool to delegate focused research (`subagent_type: "explore"`), planning (`subagent_type: "plan"`), or implementation (`subagent_type: "general"`) to isolated subagents.'
    )
  }
  if (hasShell) {
    preBoundary.push(GIT_SAFETY_AND_REVERSIBILITY_RULES)
  }
  if (hasPersona) {
    preBoundary.push(
      headlessMode
        ? "Return direct, verified engineering answers with no TUI chatter."
        : "Give direct, accurate engineering answers with clean markdown and code blocks."
    )
  }

  const postBoundary: Array<string> = []
  if (hasEnv) {
    postBoundary.push(
      headlessMode
        ? `Application: ${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION} (headless)`
        : `Application: ${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`
    )
    postBoundary.push(`Workspace root: ${cwd}`)
    if (identity) {
      const labelSuffix =
        !headlessMode && identity.label && identity.label !== identity.model
          ? ` — ${identity.label}`
          : ""
      postBoundary.push(`Active model: ${identity.model}${labelSuffix}`)
      postBoundary.push(
        `Provider: ${identity.provider}${identity.mode ? ` (mode: ${identity.mode})` : ""}${!headlessMode && identity.baseUrl ? ` · ${identity.baseUrl}` : ""}`
      )
      if (!headlessMode && identity.reasoningEffort !== undefined) {
        postBoundary.push(`Reasoning effort: ${identity.reasoningEffort}`)
      }
      if (!headlessMode && hasSubagents && identity.subagentModel) {
        postBoundary.push(`Default subagent model: ${identity.subagentModel}`)
      }
      if (!headlessMode && hasSubagents && identity.subagentEffort) {
        postBoundary.push(`Default subagent reasoning effort: ${identity.subagentEffort}`)
      }
    }
  }

  if (preBoundary.length === 0 && postBoundary.length === 0) {
    return ""
  }
  if (postBoundary.length === 0) {
    return preBoundary.join("\n")
  }
  if (preBoundary.length === 0) {
    return postBoundary.join("\n")
  }
  return [...preBoundary, PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY, ...postBoundary].join("\n")
}

/**
 * Filters per-turn `<system-reminder>` attachments (`external_file_modified`, `mcp_delta`,
 * `date_changed`, `todo_idle`) according to active `psionic/*` plugins.
 */
export function filterTurnAttachmentsByPlugins(
  result: TurnStartAttachmentResult,
  pluginState: SessionActivePluginSnapshot | undefined
): TurnStartAttachmentResult {
  if (!pluginState) return result
  if (pluginState.bareModelMode) {
    return { attachments: [], formattedBlock: "", modifiedFiles: [] }
  }
  const filtered = result.attachments.filter((att) => {
    switch (att.kind) {
      case "external_file_modified":
        return pluginState.isPluginEnabled(CORE_PLUGIN_IDS.filesystem)
      case "mcp_delta":
        return pluginState.isPluginEnabled(CORE_PLUGIN_IDS.mcp)
      case "date_changed":
        return pluginState.isPluginEnabled(CORE_PLUGIN_IDS.environment)
      case "todo_idle":
        return pluginState.isPluginEnabled(CORE_PLUGIN_IDS.tasksWorkflows)
      default:
        return true
    }
  })
  if (filtered.length === result.attachments.length) return result
  return {
    attachments: filtered,
    formattedBlock: formatTurnAttachmentsBlock(filtered),
    modifiedFiles: pluginState.isPluginEnabled(CORE_PLUGIN_IDS.filesystem)
      ? result.modifiedFiles
      : []
  }
}
