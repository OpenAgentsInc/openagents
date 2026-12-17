/**
 * Layer 3 — Multi-agent team messaging (`send_message`) and cross-session discovery
 * (`list_agents`) workspace tools for Psionic Code (#14766).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { assertTeamsWriteAllowed } from "../agents/mailbox.ts"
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

export const TEAM_CREATE_TOOL_NAME = "team_create" as const
export const TEAM_DELETE_TOOL_NAME = "team_delete" as const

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

// --- Explicit Local Team Lifecycle (`team_create` & `team_delete`, R2-28) ---

const VALID_TEAM_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export const LocalTeamMemberStatusSchema = Schema.Literals([
  "active",
  "idle",
  "stopped",
  "completed"
])
export type LocalTeamMemberStatus = typeof LocalTeamMemberStatusSchema.Type

export const LocalTeamMemberSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  agentId: Schema.NonEmptyString,
  agentType: Schema.String,
  role: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  status: LocalTeamMemberStatusSchema,
  joinedAt: Schema.String
})
export type LocalTeamMember = typeof LocalTeamMemberSchema.Type

export const LocalTeamConfigSchema = Schema.Struct({
  version: Schema.Number,
  name: Schema.NonEmptyString,
  description: Schema.String,
  leadAgentId: Schema.String,
  leadSessionId: Schema.optionalKey(Schema.String),
  agentType: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  members: Schema.Array(LocalTeamMemberSchema)
})
export type LocalTeamConfig = typeof LocalTeamConfigSchema.Type
const LocalTeamConfigJson = Schema.fromJsonString(LocalTeamConfigSchema)

export interface LocalTeamPathsOptions {
  readonly homeDir?: string | undefined
  readonly teamsRootDir?: string | undefined
}

export function validateLocalTeamName(rawName: string): {
  readonly ok: boolean
  readonly name?: string | undefined
  readonly error?: string | undefined
} {
  const name = rawName.trim()
  if (name.length === 0) {
    return { ok: false, error: "Team name must be a non-empty string." }
  }
  if (name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    return { ok: false, error: `Invalid team name "${name}": path separators are not allowed.` }
  }
  if (!VALID_TEAM_NAME_RE.test(name)) {
    return {
      ok: false,
      error: `Invalid team name "${name}": use 1-64 alphanumeric, '.', '_', or '-' characters starting with an alphanumeric character.`
    }
  }
  return { ok: true, name }
}

export function resolveTeamsRootDir(options: LocalTeamPathsOptions = {}): string {
  if (options.teamsRootDir && options.teamsRootDir.trim().length > 0) {
    return path.resolve(options.teamsRootDir)
  }
  const homeDir = options.homeDir ?? os.homedir()
  return path.join(homeDir, ".openagents", "psionic-code", "teams")
}

export function resolveLocalTeamDir(
  teamName: string,
  options: LocalTeamPathsOptions = {}
): string {
  const checked = validateLocalTeamName(teamName)
  if (!checked.ok || !checked.name) {
    throw new Error(checked.error ?? "Invalid team name.")
  }
  const root = resolveTeamsRootDir(options)
  const resolved = path.resolve(root, checked.name)
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Resolved team directory escapes teams root: ${resolved}`)
  }
  return resolved
}

function writeLocalTeamConfigAtomic(teamDir: string, config: LocalTeamConfig): string {
  const configPath = path.join(teamDir, "config.json")
  assertTeamsWriteAllowed(configPath, "writeLocalTeamConfigAtomic")
  fs.mkdirSync(path.join(teamDir, "inboxes"), { recursive: true })
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, "utf8")
  fs.renameSync(tmpPath, configPath)
  return configPath
}

export function readLocalTeamConfig(
  teamName: string,
  options: LocalTeamPathsOptions = {}
): LocalTeamConfig | undefined {
  const checked = validateLocalTeamName(teamName)
  if (!checked.ok || !checked.name) return undefined
  const configPath = path.join(resolveLocalTeamDir(checked.name, options), "config.json")
  if (!fs.existsSync(configPath)) return undefined
  try {
    const raw = fs.readFileSync(configPath, "utf8")
    const decoded = Schema.decodeOption(LocalTeamConfigJson)(raw)
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

export function listLocalTeams(options: LocalTeamPathsOptions = {}): ReadonlyArray<LocalTeamConfig> {
  const root = resolveTeamsRootDir(options)
  if (!fs.existsSync(root)) return []
  const entries = fs.readdirSync(root, { withFileTypes: true })
  const teams: Array<LocalTeamConfig> = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const cfg = readLocalTeamConfig(entry.name, options)
    if (cfg) teams.push(cfg)
  }
  teams.sort((a, b) => a.name.localeCompare(b.name))
  return teams
}

export interface CreateLocalTeamInput {
  readonly name: string
  readonly description?: string | undefined
  readonly agentType?: string | undefined
  readonly leadAgentId?: string | undefined
  readonly leadSessionId?: string | undefined
  readonly members?: ReadonlyArray<{
    readonly name: string
    readonly agentId?: string | undefined
    readonly agentType?: string | undefined
    readonly role?: string | undefined
    readonly model?: string | undefined
    readonly status?: LocalTeamMemberStatus | undefined
  }> | undefined
  readonly allowExisting?: boolean | undefined
  readonly now?: (() => Date) | undefined
}

export function createLocalTeamConfig(
  input: CreateLocalTeamInput,
  options: LocalTeamPathsOptions = {}
): { readonly config: LocalTeamConfig; readonly teamDir: string; readonly configPath: string } {
  const checked = validateLocalTeamName(input.name)
  if (!checked.ok || !checked.name) {
    throw new Error(checked.error ?? "Invalid team name.")
  }
  const teamDir = resolveLocalTeamDir(checked.name, options)
  const existing = readLocalTeamConfig(checked.name, options)
  if (existing && !input.allowExisting) {
    throw new Error(`Team "${checked.name}" already exists at ${teamDir}.`)
  }
  const nowIso = (input.now ?? (() => new Date()))().toISOString()
  const members: Array<LocalTeamMember> = (input.members ?? []).map((member, idx) => ({
    name: member.name.trim() || `member-${idx + 1}`,
    agentId: member.agentId?.trim() || `${checked.name}-${member.name.trim() || idx + 1}`,
    agentType: member.agentType?.trim() || "general",
    ...(member.role?.trim() ? { role: member.role.trim() } : {}),
    ...(member.model?.trim() ? { model: member.model.trim() } : {}),
    status: member.status ?? "active",
    joinedAt: nowIso
  }))

  const config: LocalTeamConfig = {
    version: 1,
    name: checked.name,
    description: input.description?.trim() ?? "",
    leadAgentId: input.leadAgentId?.trim() || "leader",
    ...(input.leadSessionId?.trim() ? { leadSessionId: input.leadSessionId.trim() } : {}),
    agentType: input.agentType?.trim() || "coordinator",
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    members: existing ? existing.members : members
  }

  const configPath = writeLocalTeamConfigAtomic(teamDir, config)
  return { config, teamDir, configPath }
}

export function upsertLocalTeamMember(
  teamName: string,
  member: Omit<LocalTeamMember, "joinedAt"> & { readonly joinedAt?: string | undefined },
  options: LocalTeamPathsOptions = {}
): LocalTeamConfig {
  const existing = readLocalTeamConfig(teamName, options)
  if (!existing) {
    throw new Error(`Team "${teamName}" does not exist.`)
  }
  const nowIso = new Date().toISOString()
  const nextEntry: LocalTeamMember = {
    ...member,
    joinedAt: member.joinedAt ?? nowIso
  }
  const idx = existing.members.findIndex(
    (m) => m.agentId === nextEntry.agentId || m.name === nextEntry.name
  )
  const members =
    idx >= 0
      ? existing.members.map((m, i) => (i === idx ? nextEntry : m))
      : [...existing.members, nextEntry]
  const updated: LocalTeamConfig = {
    ...existing,
    updatedAt: nowIso,
    members
  }
  const teamDir = resolveLocalTeamDir(existing.name, options)
  writeLocalTeamConfigAtomic(teamDir, updated)
  return updated
}

export interface DeleteLocalTeamResult {
  readonly ok: boolean
  readonly teamName: string
  readonly deleted: boolean
  readonly teamDir: string
  readonly activeMembers: ReadonlyArray<string>
  readonly error?: string | undefined
}

export async function deleteLocalTeamConfig(
  teamName: string,
  options: LocalTeamPathsOptions & {
    readonly force?: boolean | undefined
    readonly teamManager?: ImplicitTeamManager | undefined
  } = {}
): Promise<DeleteLocalTeamResult> {
  const checked = validateLocalTeamName(teamName)
  if (!checked.ok || !checked.name) {
    return {
      ok: false,
      teamName,
      deleted: false,
      teamDir: "",
      activeMembers: [],
      error: checked.error ?? "Invalid team name."
    }
  }
  const teamDir = resolveLocalTeamDir(checked.name, options)
  if (!fs.existsSync(teamDir)) {
    return {
      ok: false,
      teamName: checked.name,
      deleted: false,
      teamDir,
      activeMembers: [],
      error: `Team "${checked.name}" does not exist.`
    }
  }

  const config = readLocalTeamConfig(checked.name, options)
  const activeSet = new Set<string>()
  if (config) {
    for (const member of config.members) {
      if (member.status === "active" || member.status === "idle") {
        activeSet.add(member.name)
      }
    }
  }
  if (options.teamManager) {
    try {
      const liveAgents = await options.teamManager.listAgents({
        scope: "session",
        includeStopped: false,
        includeStale: false
      })
      for (const agent of liveAgents) {
        if (
          agent.agentId !== options.teamManager.leaderId &&
          agent.teamId === checked.name
        ) {
          activeSet.add(agent.name || agent.agentId)
        }
      }
    } catch {
      // Ignore live roster lookup errors when checking persisted config
    }
  }

  const activeMembers = [...activeSet]
  if (activeMembers.length > 0 && !options.force) {
    return {
      ok: false,
      teamName: checked.name,
      deleted: false,
      teamDir,
      activeMembers,
      error: `Refusing to delete team "${checked.name}": ${activeMembers.length} active member(s) still present (${activeMembers.join(", ")}). Stop/shut down members first or pass \`force: true\`.`
    }
  }

  assertTeamsWriteAllowed(teamDir, "deleteLocalTeamConfig")
  fs.rmSync(teamDir, { recursive: true, force: true })
  return {
    ok: true,
    teamName: checked.name,
    deleted: true,
    teamDir,
    activeMembers
  }
}

const TeamCreateMemberInputSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  agent_id: Schema.optionalKey(Schema.String),
  agentId: Schema.optionalKey(Schema.String),
  agent_type: Schema.optionalKey(Schema.String),
  agentType: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(LocalTeamMemberStatusSchema)
})

const TeamCreateArgsSchema = Schema.Struct({
  team_name: Schema.optionalKey(Schema.NonEmptyString),
  name: Schema.optionalKey(Schema.NonEmptyString),
  description: Schema.optionalKey(Schema.String),
  agent_type: Schema.optionalKey(Schema.String),
  agentType: Schema.optionalKey(Schema.String),
  members: Schema.optionalKey(Schema.Array(TeamCreateMemberInputSchema)),
  allow_existing: Schema.optionalKey(Schema.Boolean),
  allowExisting: Schema.optionalKey(Schema.Boolean)
})
const TeamCreateArgsJson = Schema.fromJsonString(TeamCreateArgsSchema)

const TeamDeleteArgsSchema = Schema.Struct({
  team_name: Schema.optionalKey(Schema.NonEmptyString),
  name: Schema.optionalKey(Schema.NonEmptyString),
  force: Schema.optionalKey(Schema.Boolean)
})
const TeamDeleteArgsJson = Schema.fromJsonString(TeamDeleteArgsSchema)

export interface TeamLifecycleToolOptions extends LocalTeamPathsOptions {
  readonly teamManager?: ImplicitTeamManager | undefined
  readonly sessionId?: string | undefined
  readonly leadAgentId?: string | undefined
  readonly onTeamCreated?: ((config: LocalTeamConfig, teamDir: string) => void | Promise<void>) | undefined
  readonly onTeamDeleted?: ((teamName: string) => void | Promise<void>) | undefined
}

export function createTeamCreateTool(options: TeamLifecycleToolOptions = {}): WorkspaceTool {
  return {
    name: TEAM_CREATE_TOOL_NAME,
    description:
      "Create a named local multi-agent team and initialize its persistent config and inbox directory under `~/.openagents/psionic-code/teams/<name>/`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        team_name: {
          type: "string",
          description: "Unique team name (1-64 chars, alphanumeric/._-)."
        },
        description: {
          type: "string",
          description: "Purpose or scope of this multi-agent team."
        },
        agent_type: {
          type: "string",
          description: "Lead agent role/type (default: 'coordinator')."
        },
        members: {
          type: "array",
          description: "Optional initial team member roster entries.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              agent_type: { type: "string" },
              role: { type: "string" },
              model: { type: "string" },
              status: { type: "string", enum: ["active", "idle", "stopped", "completed"] }
            },
            required: ["name"]
          }
        },
        allow_existing: {
          type: "boolean",
          description: "If true, succeeds idempotently when the team already exists."
        }
      },
      required: ["team_name"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TeamCreateArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `team_create` arguments: `team_name` is required." }
      }
      const rawName = decoded.value.team_name ?? decoded.value.name
      if (!rawName) {
        return { ok: false, error: "Invalid `team_create` arguments: `team_name` is required." }
      }
      const nameCheck = validateLocalTeamName(rawName)
      return nameCheck.ok
        ? { ok: true }
        : { ok: false, error: nameCheck.error ?? "Invalid team name." }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TeamCreateArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return (decoded.value.team_name ?? decoded.value.name ?? "").trim()
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(TeamCreateArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `team_create` arguments. Required: `team_name` (non-empty string)."
          }
        }
        const args = decoded.value
        const rawName = args.team_name ?? args.name
        if (!rawName) {
          return {
            ok: false,
            preview: "missing team_name",
            content: "Invalid `team_create` arguments: `team_name` is required."
          }
        }
        try {
          const created = createLocalTeamConfig(
            {
              name: rawName,
              description: args.description,
              agentType: args.agent_type ?? args.agentType,
              leadAgentId: options.leadAgentId ?? context.agentId ?? options.teamManager?.leaderId,
              leadSessionId: options.sessionId ?? options.teamManager?.sessionId,
              members: args.members?.map((m) => ({
                name: m.name,
                agentId: m.agentId ?? m.agent_id,
                agentType: m.agentType ?? m.agent_type,
                role: m.role,
                model: m.model,
                status: m.status
              })),
              allowExisting: args.allow_existing ?? args.allowExisting ?? false
            },
            options
          )
          await options.onTeamCreated?.(created.config, created.teamDir)
          return {
            ok: true,
            mutated: true,
            preview: `created team '${created.config.name}'`,
            content: JSON.stringify(
              {
                ok: true,
                team: created.config,
                teamDir: created.teamDir,
                configPath: created.configPath
              },
              null,
              2
            )
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: message.slice(0, 80),
            content: JSON.stringify({ ok: false, error: message }, null, 2)
          }
        }
      })
  }
}

export function createTeamDeleteTool(options: TeamLifecycleToolOptions = {}): WorkspaceTool {
  return {
    name: TEAM_DELETE_TOOL_NAME,
    description:
      "Delete a named local multi-agent team and clean up its config/inbox directory under `~/.openagents/psionic-code/teams/<name>/`. Refuses to delete if active members remain unless `force: true`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        team_name: {
          type: "string",
          description: "Name of the team to delete."
        },
        force: {
          type: "boolean",
          description: "Force deletion even if active members are still recorded (default: false)."
        }
      },
      required: ["team_name"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: true,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => true,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TeamDeleteArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `team_delete` arguments: `team_name` is required." }
      }
      const rawName = decoded.value.team_name ?? decoded.value.name
      if (!rawName) {
        return { ok: false, error: "Invalid `team_delete` arguments: `team_name` is required." }
      }
      const nameCheck = validateLocalTeamName(rawName)
      return nameCheck.ok
        ? { ok: true }
        : { ok: false, error: nameCheck.error ?? "Invalid team name." }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TeamDeleteArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const name = (decoded.value.team_name ?? decoded.value.name ?? "").trim()
      return decoded.value.force ? `${name} (force)` : name
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(TeamDeleteArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `team_delete` arguments. Required: `team_name` (non-empty string)."
          }
        }
        const args = decoded.value
        const rawName = args.team_name ?? args.name
        if (!rawName) {
          return {
            ok: false,
            preview: "missing team_name",
            content: "Invalid `team_delete` arguments: `team_name` is required."
          }
        }
        const result = await deleteLocalTeamConfig(rawName, {
          ...options,
          force: args.force ?? false
        })
        if (result.ok) {
          await options.onTeamDeleted?.(result.teamName)
        }
        return {
          ok: result.ok,
          ...(result.deleted ? { mutated: true } : {}),
          preview: result.ok
            ? `deleted team '${result.teamName}'`
            : result.error?.slice(0, 80) ?? "team delete failed",
          content: JSON.stringify(result, null, 2)
        }
      })
  }
}

export function createTeamLifecycleTools(
  options: TeamLifecycleToolOptions = {}
): ReadonlyArray<WorkspaceTool> {
  return [createTeamCreateTool(options), createTeamDeleteTool(options)]
}

export function createAllTeamTools(
  team: ImplicitTeamManager,
  options: TeamLifecycleToolOptions = {}
): ReadonlyArray<WorkspaceTool> {
  return [
    ...createTeamTools(team),
    ...createTeamLifecycleTools({
      ...options,
      teamsRootDir: options.teamsRootDir ?? team.mailbox.teamsDir,
      teamManager: options.teamManager ?? team
    })
  ]
}
