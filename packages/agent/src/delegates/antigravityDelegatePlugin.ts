// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 Antigravity delegate plugin & dynamic tool definition #14344).
import { Plugin, Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import type { DynamicNamespaceRegistration } from "../dynamicTools.ts"
import type { AntigravityDelegateManager } from "./antigravityDelegateManager.ts"
import {
  ANTIGRAVITY_DELEGATE_DYNAMIC_NAMESPACE,
  ANTIGRAVITY_DELEGATE_TOOL_NAME,
  type AntigravityDelegateRunOutcome,
  type AntigravityDelegateRunRequest,
  type AntigravityEffortLevel,
  type AntigravityExecutionMode
} from "./antigravityDelegateTypes.ts"

const asRecord = (val: unknown): Record<string, unknown> =>
  val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

export const DELEGATE_ANTIGRAVITY_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    description: {
      type: "string",
      description: "Short 3-8 word summary of the task delegated to Google Antigravity."
    },
    prompt: {
      type: "string",
      description: "Full self-contained instructions, acceptance criteria, and file pointers for Google Antigravity."
    },
    model: {
      type: "string",
      description: "Optional Antigravity model override (e.g. 'gemini-4-neon', 'gemini-4-carbon', 'orchestrator')."
    },
    effort: {
      type: "string",
      enum: ["low", "medium", "high", "xhigh", "max"],
      description: "Optional reasoning effort ('low', 'medium', 'high', 'xhigh', or 'max')."
    },
    executionMode: {
      type: "string",
      enum: ["default", "accept-edits", "auto", "plan"],
      description: "Optional execution mode override ('default', 'accept-edits', 'auto', or 'plan')."
    },
    worktree: {
      oneOf: [{ type: "boolean" }, { type: "string" }],
      description: "Set true (or a branch name) to isolate Antigravity's edits inside a dedicated git worktree."
    },
    sessionId: {
      type: "string",
      description: "Optional existing ext_agy_* subagent ID to resume an earlier Antigravity delegate session."
    }
  },
  required: ["description", "prompt"],
  additionalProperties: false
}

const parseEffort = (raw: unknown): AntigravityEffortLevel | undefined =>
  raw === "low" || raw === "medium" || raw === "high" || raw === "xhigh" || raw === "max"
    ? raw
    : undefined

const parseMode = (raw: unknown): AntigravityExecutionMode | undefined =>
  raw === "default" || raw === "accept-edits" || raw === "auto" || raw === "plan"
    ? raw
    : undefined

const formatOutcomeJson = (outcome: AntigravityDelegateRunOutcome): string =>
  JSON.stringify(
    {
      ok: outcome.ok,
      subagentId: outcome.subagentId,
      agySessionId: outcome.agySessionId,
      status: outcome.status,
      cwd: outcome.cwd,
      ...(outcome.worktreePath ? { worktreePath: outcome.worktreePath } : {}),
      ...(outcome.outputTokens !== undefined ? { outputTokens: outcome.outputTokens } : {}),
      ...(outcome.thoughtTokens !== undefined ? { thoughtTokens: outcome.thoughtTokens } : {}),
      reply: outcome.reply,
      ...(outcome.errorText ? { error: outcome.errorText } : {})
    },
    null,
    2
  )

export function formatAntigravityDelegateHandoffNote(
  outcome: AntigravityDelegateRunOutcome,
  req: AntigravityDelegateRunRequest
): string {
  const lines = [
    `<delegated_agent_result runtime="antigravity-acp" subagent_id="${outcome.subagentId}" status="${outcome.status}">`,
    `Task: ${req.description || req.prompt.slice(0, 120)}`,
    `Working directory: ${outcome.cwd}`,
    ...(outcome.worktreePath ? [`Git worktree: ${outcome.worktreePath}`] : []),
    outcome.reply
      ? `Summary:\n${outcome.reply.slice(0, 4000)}`
      : outcome.errorText
        ? `Error:\n${outcome.errorText.slice(0, 1000)}`
        : "No text summary returned.",
    "</delegated_agent_result>"
  ]
  return lines.join("\n")
}

export function buildAntigravityDelegateToolDefinition(
  manager: AntigravityDelegateManager
): DynamicNamespaceRegistration["tools"][number] {
  return {
    name: ANTIGRAVITY_DELEGATE_TOOL_NAME,
    description:
      "Delegate a scoped coding, verification, or debugging task to local Google Antigravity (`agy acp`). Streams live progress into Desktop's Subagent Drawer and bridges approvals and questions.",
    inputSchema: DELEGATE_ANTIGRAVITY_INPUT_SCHEMA,
    requiresApproval: false,
    execute: async (rawArgs, ctx) => {
      const args = asRecord(rawArgs)
      const description =
        typeof args["description"] === "string" && args["description"].trim().length > 0
          ? args["description"].trim()
          : "Antigravity delegate"
      const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : ""
      if (!prompt) {
        throw new Error("delegate_antigravity requires a non-empty `prompt`.")
      }
      const wt = args["worktree"]
      const worktree = typeof wt === "boolean" || typeof wt === "string" ? wt : undefined
      const outcome = await manager.runTask({
        parentSessionId: ctx.sessionID,
        cwd: ctx.cwd,
        description,
        prompt,
        model: typeof args["model"] === "string" ? args["model"] : undefined,
        effort: parseEffort(args["effort"]),
        executionMode: parseMode(args["executionMode"]),
        worktree,
        sessionId: typeof args["sessionId"] === "string" ? args["sessionId"] : undefined
      })
      return {
        text: formatOutcomeJson(outcome),
        metadata: {
          subagentId: outcome.subagentId,
          status: outcome.status,
          runtime: "antigravity-acp"
        }
      }
    }
  }
}

export interface AntigravityDelegateOpenCodePluginOptions {
  readonly manager: AntigravityDelegateManager
  readonly resolveCwd: () => string
  readonly managedByDynamicNamespace?: boolean | undefined
}

export const createAntigravityDelegatePlugin = (
  options: AntigravityDelegateOpenCodePluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.desktop.antigravity-delegate",
    effect: (ctx) =>
      Effect.gen(function* () {
        if (options.managedByDynamicNamespace === true) {
          return
        }
        yield* ctx.tool.transform((editor) => {
          if (!options.manager.getConfig().enabled) return
          if (editor.get(ANTIGRAVITY_DELEGATE_TOOL_NAME)) return
          const delegateTool: Tool.Info<any, any> = {
            name: ANTIGRAVITY_DELEGATE_TOOL_NAME,
            options: {
              namespace: ANTIGRAVITY_DELEGATE_DYNAMIC_NAMESPACE
            },
            description:
              "Delegate a scoped coding or analysis task to Google Antigravity (`agy acp`).",
            input: Schema.Struct({
              description: Schema.String,
              prompt: Schema.String,
              model: Schema.optionalKey(Schema.String),
              effort: Schema.optionalKey(
                Schema.Literals(["low", "medium", "high", "xhigh", "max"] as const)
              ),
              executionMode: Schema.optionalKey(
                Schema.Literals(["default", "accept-edits", "auto", "plan"] as const)
              ),
              worktree: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.String])),
              sessionId: Schema.optionalKey(Schema.String)
            }),
            execute: (input: {
              readonly description: string
              readonly prompt: string
              readonly model?: string | undefined
              readonly effort?: AntigravityEffortLevel | undefined
              readonly executionMode?: AntigravityExecutionMode | undefined
              readonly worktree?: boolean | string | undefined
              readonly sessionId?: string | undefined
            }, toolCtx) =>
              Effect.tryPromise({
                try: async () => {
                  const outcome = await options.manager.runTask({
                    parentSessionId: String(toolCtx.sessionID),
                    cwd: options.resolveCwd(),
                    description: input.description,
                    prompt: input.prompt,
                    model: input.model,
                    effort: input.effort,
                    executionMode: input.executionMode,
                    worktree: input.worktree,
                    sessionId: input.sessionId
                  })
                  return {
                    content: [{ type: "text" as const, text: formatOutcomeJson(outcome) }]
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
