// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { Plugin, Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import type { DynamicNamespaceRegistration } from "../dynamicTools.ts"
import type { ClaudeDelegateManager } from "./claudeDelegateManager.ts"
import {
  CLAUDE_DELEGATE_DYNAMIC_NAMESPACE,
  CLAUDE_DELEGATE_TOOL_NAME,
  type ClaudeDelegatePermissionMode,
  type ClaudeDelegateRunOutcome,
  type ClaudeDelegateRunRequest
} from "./claudeDelegateTypes.ts"

const asRecord = (val: unknown): Record<string, unknown> =>
  val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

const DELEGATE_CLAUDE_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    description: {
      type: "string",
      description: "Short 3-8 word summary of the task delegated to Claude Code."
    },
    prompt: {
      type: "string",
      description: "Full self-contained instructions, acceptance criteria, and file pointers for Claude Code."
    },
    model: {
      type: "string",
      description: "Optional Claude model override (e.g. 'claude-sonnet-4-6' or 'claude-opus-4-6')."
    },
    worktree: {
      oneOf: [{ type: "boolean" }, { type: "string" }],
      description:
        "Set true (or a branch name) to isolate Claude's edits inside a dedicated git worktree."
    },
    sessionId: {
      type: "string",
      description:
        "Optional existing ext_claude_* subagent ID to resume an earlier Claude delegate session."
    },
    maxBudgetUsd: {
      type: "number",
      description: "Optional per-task USD spend cap override."
    },
    maxTurns: {
      type: "number",
      description: "Optional maximum agentic turn cap override."
    },
    permissionMode: {
      type: "string",
      enum: ["default", "acceptEdits", "plan"],
      description: "Optional permission mode override ('default', 'acceptEdits', or 'plan')."
    }
  },
  required: ["description", "prompt"],
  additionalProperties: false
}

const parsePermissionMode = (raw: unknown): ClaudeDelegatePermissionMode | undefined => {
  if (raw === "default" || raw === "acceptEdits" || raw === "plan") return raw
  return undefined
}

const formatOutcomeForToolResult = (outcome: ClaudeDelegateRunOutcome): string =>
  JSON.stringify(
    {
      ok: outcome.ok,
      subagentId: outcome.subagentId,
      claudeSessionId: outcome.claudeSessionId,
      status: outcome.status,
      cwd: outcome.cwd,
      ...(outcome.worktreePath ? { worktreePath: outcome.worktreePath } : {}),
      ...(outcome.costUsd !== undefined ? { costUsd: outcome.costUsd } : {}),
      ...(outcome.turns !== undefined ? { turns: outcome.turns } : {}),
      reply: outcome.reply,
      ...(outcome.errorText ? { error: outcome.errorText } : {})
    },
    null,
    2
  )

export function formatClaudeDelegateHandoffNote(
  outcome: ClaudeDelegateRunOutcome,
  req: ClaudeDelegateRunRequest
): string {
  const lines = [
    `<delegated_agent_result runtime="claude-sdk" subagent_id="${outcome.subagentId}" status="${outcome.status}">`,
    `Task: ${req.description || req.prompt.slice(0, 120)}`,
    `Working directory: ${outcome.cwd}`,
    ...(outcome.worktreePath ? [`Git worktree: ${outcome.worktreePath}`] : []),
    ...(outcome.turns !== undefined ? [`Turns: ${outcome.turns}`] : []),
    ...(outcome.costUsd !== undefined ? [`Cost USD: $${outcome.costUsd.toFixed(4)}`] : []),
    outcome.reply
      ? `Summary:\n${outcome.reply.slice(0, 4000)}`
      : outcome.errorText
        ? `Error:\n${outcome.errorText.slice(0, 1000)}`
        : "No text summary returned.",
    "</delegated_agent_result>"
  ]
  return lines.join("\n")
}

export function buildClaudeDelegateNamespaceRegistration(
  manager: ClaudeDelegateManager
): DynamicNamespaceRegistration {
  return {
    namespace: CLAUDE_DELEGATE_DYNAMIC_NAMESPACE,
    description:
      "Opt-in local external coding agent delegates (Claude Code via Anthropic Claude Agent SDK).",
    instructions:
      "Use external_agents.delegate_claude to delegate bounded coding, refactoring, or debugging tasks to the user's local Claude Code CLI. Pass a self-contained prompt and optional worktree: true for isolated mutations.",
    requireApprovalByDefault: false,
    tools: [
      {
        name: CLAUDE_DELEGATE_TOOL_NAME,
        description:
          "Delegate a scoped coding or analysis task to local Claude Code via the Claude Agent SDK. Streams live progress into Desktop's Subagent Drawer and bridges tool approvals to the user.",
        inputSchema: DELEGATE_CLAUDE_INPUT_SCHEMA,
        requiresApproval: false,
        execute: async (rawArgs, ctx) => {
          const args = asRecord(rawArgs)
          const description =
            typeof args["description"] === "string" && args["description"].trim().length > 0
              ? args["description"].trim()
              : "Claude Code delegate"
          const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : ""
          if (prompt.length === 0) {
            throw new Error("delegate_claude requires a non-empty `prompt`.")
          }
          const worktreeRaw = args["worktree"]
          const worktree =
            typeof worktreeRaw === "boolean" || typeof worktreeRaw === "string"
              ? worktreeRaw
              : undefined
          const outcome = await manager.runTask({
            parentSessionId: ctx.sessionID,
            cwd: ctx.cwd,
            description,
            prompt,
            model: typeof args["model"] === "string" ? args["model"] : undefined,
            worktree,
            sessionId: typeof args["sessionId"] === "string" ? args["sessionId"] : undefined,
            maxBudgetUsd:
              typeof args["maxBudgetUsd"] === "number" ? args["maxBudgetUsd"] : undefined,
            maxTurns: typeof args["maxTurns"] === "number" ? args["maxTurns"] : undefined,
            permissionMode: parsePermissionMode(args["permissionMode"])
          })
          return {
            text: formatOutcomeForToolResult(outcome),
            metadata: {
              subagentId: outcome.subagentId,
              status: outcome.status,
              runtime: "claude-sdk"
            }
          }
        }
      }
    ]
  }
}

/**
 * Synchronizes the Tier-2 `external_agents` dynamic namespace on `OpenAgentsEngine`
 * so disabled state adds zero prompt tokens and toggling Settings takes effect
 * immediately without restarting OpenCode (#14283, #14273 Laws 1 & 2).
 */
export interface DynamicNamespaceHost {
  readonly connectDynamicNamespace: (registration: DynamicNamespaceRegistration) => Promise<unknown> | unknown
  readonly disconnectDynamicNamespace: (namespace: string) => Promise<unknown> | unknown
}

export async function syncClaudeDelegateDynamicNamespace(
  engine: DynamicNamespaceHost,
  manager: ClaudeDelegateManager
): Promise<boolean> {
  if (manager.getConfig().enabled) {
    await engine.connectDynamicNamespace(buildClaudeDelegateNamespaceRegistration(manager))
    return true
  }
  await engine.disconnectDynamicNamespace(CLAUDE_DELEGATE_DYNAMIC_NAMESPACE)
  return false
}

export interface ClaudeDelegateOpenCodePluginOptions {
  readonly manager: ClaudeDelegateManager
  readonly resolveCwd: () => string
  /**
   * When true (default in Desktop where `syncClaudeDelegateDynamicNamespace` manages
   * Tier-2 registration), the plugin avoids duplicating the tool in `ctx.tool.transform`.
   */
  readonly managedByDynamicNamespace?: boolean | undefined
}

/**
 * OpenCode Effect plugin for Claude Agent SDK delegation passed via `extraPlugins` (#14283).
 */
export const createClaudeDelegatePlugin = (
  options: ClaudeDelegateOpenCodePluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.desktop.claude-delegate",
    effect: (ctx) =>
      Effect.gen(function* () {
        if (options.managedByDynamicNamespace === true) {
          return
        }
        yield* ctx.tool.transform((editor) => {
          if (!options.manager.getConfig().enabled) return
          if (editor.get(CLAUDE_DELEGATE_TOOL_NAME)) return
          const delegateTool: Tool.Info<any, any> = {
            name: CLAUDE_DELEGATE_TOOL_NAME,
            options: {
              namespace: CLAUDE_DELEGATE_DYNAMIC_NAMESPACE
            },
            description:
              "Delegate a scoped coding or analysis task to local Claude Code via the Claude Agent SDK.",
            input: Schema.Struct({
              description: Schema.String,
              prompt: Schema.String,
              model: Schema.optionalKey(Schema.String),
              worktree: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.String])),
              sessionId: Schema.optionalKey(Schema.String),
              maxBudgetUsd: Schema.optionalKey(Schema.Number),
              maxTurns: Schema.optionalKey(Schema.Number),
              permissionMode: Schema.optionalKey(
                Schema.Literals(["default", "acceptEdits", "plan"] as const)
              )
            }),
            execute: (input: {
              readonly description: string
              readonly prompt: string
              readonly model?: string | undefined
              readonly worktree?: boolean | string | undefined
              readonly sessionId?: string | undefined
              readonly maxBudgetUsd?: number | undefined
              readonly maxTurns?: number | undefined
              readonly permissionMode?: ClaudeDelegatePermissionMode | undefined
            }, toolCtx) =>
              Effect.tryPromise({
                try: async () => {
                  const outcome = await options.manager.runTask({
                    parentSessionId: String(toolCtx.sessionID),
                    cwd: options.resolveCwd(),
                    description: input.description,
                    prompt: input.prompt,
                    model: input.model,
                    worktree: input.worktree,
                    sessionId: input.sessionId,
                    maxBudgetUsd: input.maxBudgetUsd,
                    maxTurns: input.maxTurns,
                    permissionMode: input.permissionMode
                  })
                  return {
                    content: [{ type: "text" as const, text: formatOutcomeForToolResult(outcome) }]
                  }
                },
                catch: (err) =>
                  new Tool.Error({
                    message: err instanceof Error ? err.message : String(err)
                  })
              })
          }
          editor.add(delegateTool)
        })
      })
  })
