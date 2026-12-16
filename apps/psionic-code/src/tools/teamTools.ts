/**
 * Layer 3 — Multi-agent team messaging (`send_message`) and cross-session discovery
 * (`list_agents`) workspace tools for Psionic Code (#14766).
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  LIST_AGENTS_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  type ImplicitTeamManager,
  type TeammateTurnHooks
} from "../agents/team.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspaceTools.ts"

export { LIST_AGENTS_TOOL_NAME, SEND_MESSAGE_TOOL_NAME }

const SendMessageInputSchema = Schema.Struct({
  to: Schema.NonEmptyString,
  message: Schema.NonEmptyString,
  wait: Schema.optionalKey(Schema.Boolean),
  run_in_background: Schema.optionalKey(Schema.Boolean),
  resume: Schema.optionalKey(Schema.Boolean)
})
const SendMessageInputJson = Schema.fromJsonString(SendMessageInputSchema)

const ListAgentsScopeSchema = Schema.Literals(["all", "session", "cross_session"])
const ListAgentsInputSchema = Schema.Struct({
  scope: Schema.optionalKey(ListAgentsScopeSchema),
  include_stopped: Schema.optionalKey(Schema.Boolean),
  includeStopped: Schema.optionalKey(Schema.Boolean),
  include_stale: Schema.optionalKey(Schema.Boolean),
  includeStale: Schema.optionalKey(Schema.Boolean)
})
const ListAgentsInputJson = Schema.fromJsonString(ListAgentsInputSchema)

export interface SendMessageWorkspaceTool extends WorkspaceTool {
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: TeammateTurnHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function isSendMessageTool(tool: WorkspaceTool): tool is SendMessageWorkspaceTool {
  return tool.name === SEND_MESSAGE_TOOL_NAME && "executeWithHooks" in tool
}

export function createSendMessageTool(team: ImplicitTeamManager): SendMessageWorkspaceTool {
  const executeWithHooks = (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks: TeammateTurnHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.promise(async () => {
      const decoded = Schema.decodeOption(SendMessageInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `send_message` arguments. Required: `to` (agentId, teammate name, or '*') and `message` (non-empty string). Optional: `wait` (boolean), `run_in_background` (boolean), `resume` (boolean)."
        }
      }
      const args = decoded.value
      const wait =
        args.run_in_background === true
          ? false
          : args.wait !== undefined
            ? args.wait
            : true

      const result = await team.sendMessage(
        {
          to: args.to,
          message: args.message,
          from: context.agentId,
          wait,
          resume: args.resume
        },
        {
          ...hooks,
          signal: hooks.signal ?? context.signal
        }
      )

      const preview = !result.ok
        ? `failed (${result.mode})`
        : result.mode === "broadcast"
          ? `broadcast (${result.deliveredTo.length} agent${result.deliveredTo.length === 1 ? "" : "s"})`
          : result.mode === "cross_session_mailbox"
            ? `sent cross-session -> ${result.deliveredTo[0] ?? args.to}`
            : result.mode === "subagent_resumed"
              ? `resumed ${result.deliveredTo[0] ?? args.to}`
              : result.mode === "teammate_turn"
                ? `replied (${result.deliveredTo[0] ?? args.to})`
                : `queued -> ${result.deliveredTo[0] ?? args.to}`

      return {
        ok: result.ok,
        ...(result.mutated === true ? { mutated: true } : {}),
        preview,
        content: JSON.stringify(result, null, 2)
      }
    })

  return {
    name: SEND_MESSAGE_TOOL_NAME,
    description:
      "Send a message or follow-up instruction to a persistent in-session teammate, resume a stopped/completed subagent by `agentId` (rehydrating its sidechain JSONL transcript), broadcast to the session team (`to: '*'`), or deliver a file-locked mailbox message to an active agent in another local session.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description:
            "Target agentId, teammate name, 'sessionId:agentId' composite ID, or '*' to broadcast to all active team members."
        },
        message: {
          type: "string",
          description: "Instruction, follow-up prompt, or message body to deliver."
        },
        wait: {
          type: "boolean",
          description:
            "When targeting an in-session teammate or resumable subagent, wait for its reply (default: true). Set false to enqueue in the mailbox without blocking."
        },
        run_in_background: {
          type: "boolean",
          description: "Alias for wait=false: enqueue into the recipient's mailbox immediately."
        },
        resume: {
          type: "boolean",
          description:
            "Automatically rehydrate and resume a stopped/completed subagent from its saved sidechain JSONL transcript (default: true)."
        }
      },
      required: ["to", "message"]
    },
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(SendMessageInputSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `send_message` arguments: required non-empty strings `to` and `message`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(SendMessageInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const target = decoded.value.to.trim()
      const snippet = decoded.value.message.trim().replace(/\s+/g, " ").slice(0, 40)
      return snippet.length > 0 ? `${target}: ${snippet}` : target
    },
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}

export function createListAgentsTool(team: ImplicitTeamManager): WorkspaceTool {
  return {
    name: LIST_AGENTS_TOOL_NAME,
    description:
      "List active agents in this session's implicit team (leader, persistent teammates, subagents) and active agents registered by other local Psionic Code sessions via the file-locked cross-session registry.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["all", "session", "cross_session"],
          description:
            "Filter returned agents: 'all' (default: in-session + cross-session), 'session' (current session only), or 'cross_session' (other local sessions only)."
        },
        include_stopped: {
          type: "boolean",
          description: "Include stopped/completed agents (default: true)."
        },
        include_stale: {
          type: "boolean",
          description: "Include entries whose owning PID is no longer alive (default: false)."
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(ListAgentsInputSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `list_agents` arguments: optional `scope` ('all'|'session'|'cross_session'), `include_stopped` (boolean), `include_stale` (boolean)."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(ListAgentsInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return decoded.value.scope ?? "all"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(ListAgentsInputJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `list_agents` arguments."
          }
        }
        const args = decoded.value
        const agents = await team.listAgents({
          scope: args.scope ?? "all",
          includeStopped: args.include_stopped ?? args.includeStopped ?? true,
          includeStale: args.include_stale ?? args.includeStale ?? false
        })
        return {
          ok: true,
          preview: `${agents.length} agent${agents.length === 1 ? "" : "s"}`,
          content: JSON.stringify(
            {
              teamId: team.teamId,
              sessionId: team.sessionId,
              leaderId: team.leaderId,
              count: agents.length,
              agents
            },
            null,
            2
          )
        }
      })
  }
}

export function createTeamTools(team: ImplicitTeamManager): ReadonlyArray<WorkspaceTool> {
  return [createSendMessageTool(team), createListAgentsTool(team)]
}
