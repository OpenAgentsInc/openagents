import { randomUUID } from "node:crypto"
import { Context, Data, Effect, Layer, Schema } from "effect"
import {
  CHAT_CONTROL_TOOL_NAMES,
  ChatApprovalsMode,
  ChatSettingsSnapshot,
  ConnectorsStartOAuthInputSchema,
  DEFAULT_CHAT_SETTINGS,
  EnvironmentListInputSchema,
  EnvironmentSelectInputSchema,
  EnvironmentUpsertInputSchema,
  LocalModelDownloadInputSchema,
  LocalModelSelectInputSchema,
  LocalModelSharingInputSchema,
  LocalModelStatusInputSchema,
  ProjectArchiveInputSchema,
  ProjectCreateInputSchema,
  ProjectListInputSchema,
  ProjectUpdateInputSchema,
  SettingsGetInputSchema,
  SettingsSetInputSchema,
  TeamCreateInputSchema,
  TeamInviteInputSchema,
  TeamListInputSchema,
  TeamSwitchInputSchema,
  formatActionCardBlock,
  formatActivityLogModeLabel,
  formatApprovalsLabel,
  formatBooleanToggleLabel,
  formatSettingConfirmBlock,
  formatSettingsSummaryMarkdown,
  parseSettingsSlashCommand,
  redactChatControlSecrets,
  sanitizeActionCardHref,
  type ChatActionCardPayload,
  type ChatControlToolName,
  type ChatSettingChange,
  type SettingsSetInput
} from "@openagentsinc/shared/chat-control-tools.ts"
import {
  isScopedOAuthProviderKind,
  SCOPED_OAUTH_PROVIDERS,
  type ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionCallerContext,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { ScopedConnectorService, type ScopedConnectorServiceApi } from "./connectors/ScopedConnectorService.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"
import { EnvironmentStore, type EnvironmentStoreApi } from "./EnvironmentStore.ts"
import { RsiLoopService, type RsiLoopServiceApi } from "./RsiLoopService.ts"
import { buildRsiChatControlToolSpecs } from "./rsiChatControlTools.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"
import { PersistedMap } from "./substrateSqliteStore.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

/**
 * Chat-First Control Toolset Service (#14574 — UI Simplification S2A).
 *
 * Registers 18 schema-validated `openagents.*` tools onto `ActionInvokeService`
 * (covering settings, projects, teams, environments, OAuth connectors, and
 * local models) and handles `/settings` chat slash commands with inline
 * `SettingConfirmCard` and `ActionCard` receipts.
 */

export class ChatControlToolError extends Data.TaggedError("ChatControlToolError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {
  constructor(message: string, status = 400, code = "invalid_input") {
    super({ message, status, code })
  }
}

export interface LocalModelAccountState {
  readonly activeModelId: string | null
  readonly downloadedModels: ReadonlyArray<{
    readonly modelId: string
    readonly hostId: string
    readonly status: "queued" | "downloading" | "ready"
    readonly updatedAtMs: number
  }>
  readonly sharing: {
    readonly enabled: boolean
    readonly hostId: string
    readonly maxConcurrent: number
  }
}

export interface ChatControlToolServiceDeps {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly teamProjectStore?: TeamProjectStoreApi | undefined
  readonly environmentStore?: EnvironmentStoreApi | undefined
  readonly scopedConnectorService?: ScopedConnectorServiceApi | undefined
  readonly desktopHostHub?: DesktopHostHubApi | undefined
  readonly rsiLoopService?: RsiLoopServiceApi | undefined
  readonly sessionEventStore?: SessionEventStoreApi | undefined
  readonly sessionHub?: Context.Service.Shape<typeof SessionHub> | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface ChatControlToolServiceApi {
  readonly toolNames: ReadonlyArray<ChatControlToolName>
  readonly getSettings: (accountId: string) => Effect.Effect<ChatSettingsSnapshot>
  readonly updateSettings: (
    accountId: string,
    patch: SettingsSetInput
  ) => Effect.Effect<{
    readonly settings: ChatSettingsSnapshot
    readonly changes: ReadonlyArray<ChatSettingChange>
  }>
  readonly invokeTool: (
    caller: ActionCallerContext,
    toolName: ChatControlToolName,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<unknown, ActionInvokeError>
  readonly tryHandleSessionSettingsSlash: (
    accountId: string,
    conversationId: string,
    payload: StartTurnRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot | null, ChatControlToolError>
}

const decodeInput = <A, I>(
  schema: Schema.Codec<A, I>,
  input: Readonly<Record<string, unknown>>,
  toolName: string
): Effect.Effect<A, ActionInvokeError> =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(
      (err) =>
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: `Invalid input for ${toolName}: ${String(err)}`,
          outcome: "not_started"
        })
    )
  )

const mapStoreError = (err: { readonly status?: number; readonly message?: string }): ActionInvokeError =>
  new ActionInvokeError({
    status: typeof err.status === "number" ? err.status : 500,
    code: err.status === 404 ? "not_found" : err.status === 403 ? "permission_denied" : "request_failed",
    message: err.message ?? "Control plane operation failed.",
    outcome: "not_started"
  })

const normalizeOAuthProvider = (raw: string): ScopedOAuthProviderKind | null => {
  const clean = raw.trim().toLowerCase().replace(/[\s-]+/g, "_")
  if (isScopedOAuthProviderKind(clean)) return clean
  if (clean === "gdrive" || clean === "drive") return "google_drive"
  if (clean === "gworkspace") return "google_workspace"
  return null
}

const makeChangeId = (): string => `chg_${randomUUID().slice(0, 12)}`
const makeActionId = (): string => `act_${randomUUID().slice(0, 12)}`
const makeTurnId = (): string => `turn_settings_${randomUUID().slice(0, 10)}`

const objSchema = (required: ReadonlyArray<string> = [], properties: Record<string, unknown> = {}) => ({
  type: "object",
  ...(Object.keys(properties).length > 0 ? { properties } : {}),
  ...(required.length > 0 ? { required: [...required] } : {}),
  additionalProperties: true
})

const defaultLocalModelState = (): LocalModelAccountState => ({
  activeModelId: null,
  downloadedModels: [],
  sharing: {
    enabled: false,
    hostId: "local",
    maxConcurrent: 2
  }
})

export const makeChatControlToolServiceImpl = (
  deps: ChatControlToolServiceDeps
): ChatControlToolServiceApi => {
  const now = deps.nowMs ?? (() => Date.now())
  const settingsMap = new PersistedMap<ChatSettingsSnapshot>(
    deps.actionInvoke.persistence,
    "chat_control.settings"
  )
  const localModelsMap = new PersistedMap<LocalModelAccountState>(
    deps.actionInvoke.persistence,
    "chat_control.local_models"
  )

  const readSettingsSync = (accountId: string): ChatSettingsSnapshot => {
    const existing = settingsMap.get(accountId)
    if (existing) return existing
    const initial: ChatSettingsSnapshot = {
      ...DEFAULT_CHAT_SETTINGS,
      notifications: { ...DEFAULT_CHAT_SETTINGS.notifications },
      voice: { ...DEFAULT_CHAT_SETTINGS.voice },
      updatedAtMs: now()
    }
    settingsMap.set(accountId, initial)
    return initial
  }

  const readLocalModelsSync = (accountId: string): LocalModelAccountState => {
    const existing = localModelsMap.get(accountId)
    if (existing) return existing
    const initial = defaultLocalModelState()
    localModelsMap.set(accountId, initial)
    return initial
  }

  const applySettingsPatchSync = (
    accountId: string,
    patch: SettingsSetInput
  ): {
    readonly settings: ChatSettingsSnapshot
    readonly changes: ReadonlyArray<ChatSettingChange>
  } => {
    const prev = readSettingsSync(accountId)
    const changes: Array<ChatSettingChange> = []
    let next: ChatSettingsSnapshot = {
      ...prev,
      notifications: { ...prev.notifications },
      voice: { ...prev.voice },
      updatedAtMs: now()
    }

    if (patch.approvals !== undefined && patch.approvals !== prev.approvals) {
      changes.push({
        id: makeChangeId(),
        setting: "Approvals",
        key: "approvals",
        previousValue: formatApprovalsLabel(prev.approvals),
        nextValue: formatApprovalsLabel(patch.approvals),
        previousRaw: prev.approvals,
        undoable: true
      })
      next = { ...next, approvals: patch.approvals }
    }

    if (patch.activityLogMode !== undefined && patch.activityLogMode !== prev.activityLogMode) {
      changes.push({
        id: makeChangeId(),
        setting: "Activity log",
        key: "activityLogMode",
        previousValue: formatActivityLogModeLabel(prev.activityLogMode),
        nextValue: formatActivityLogModeLabel(patch.activityLogMode),
        previousRaw: prev.activityLogMode,
        undoable: true
      })
      next = { ...next, activityLogMode: patch.activityLogMode }
    }

    if (patch.defaultModel !== undefined) {
      const cleanModel = patch.defaultModel.trim()
      if (cleanModel.length > 0 && cleanModel !== prev.defaultModel) {
        changes.push({
          id: makeChangeId(),
          setting: "Default model",
          key: "defaultModel",
          previousValue: prev.defaultModel,
          nextValue: cleanModel,
          previousRaw: prev.defaultModel,
          undoable: true
        })
        next = { ...next, defaultModel: cleanModel }
      }
    }

    if (patch.defaultHost !== undefined) {
      const cleanHost = patch.defaultHost.trim()
      if (cleanHost.length > 0 && cleanHost !== prev.defaultHost) {
        changes.push({
          id: makeChangeId(),
          setting: "Default host",
          key: "defaultHost",
          previousValue: prev.defaultHost,
          nextValue: cleanHost,
          previousRaw: prev.defaultHost,
          undoable: true
        })
        next = { ...next, defaultHost: cleanHost }
      }
    }

    if (patch.notifications !== undefined) {
      const nextNotif = {
        desktop: patch.notifications.desktop ?? prev.notifications.desktop,
        sound: patch.notifications.sound ?? prev.notifications.sound,
        push: patch.notifications.push ?? prev.notifications.push
      }
      const changed =
        nextNotif.desktop !== prev.notifications.desktop ||
        nextNotif.sound !== prev.notifications.sound ||
        nextNotif.push !== prev.notifications.push
      if (changed) {
        const prevSummary =
          prev.notifications.desktop || prev.notifications.push ? "On" : "Off"
        const nextSummary =
          nextNotif.desktop || nextNotif.push ? "On" : "Off"
        changes.push({
          id: makeChangeId(),
          setting: "Notifications",
          key: "notifications",
          previousValue:
            prevSummary === nextSummary
              ? `desktop ${formatBooleanToggleLabel(prev.notifications.desktop)}, sound ${formatBooleanToggleLabel(prev.notifications.sound)}`
              : prevSummary,
          nextValue:
            prevSummary === nextSummary
              ? `desktop ${formatBooleanToggleLabel(nextNotif.desktop)}, sound ${formatBooleanToggleLabel(nextNotif.sound)}`
              : nextSummary,
          previousRaw: prev.notifications,
          undoable: true
        })
        next = { ...next, notifications: nextNotif }
      }
    }

    if (patch.voice !== undefined) {
      const nextVoice = {
        enabled: patch.voice.enabled ?? prev.voice.enabled,
        autoSpeak: patch.voice.autoSpeak ?? prev.voice.autoSpeak,
        ...(patch.voice.dictationShortcut !== undefined
          ? { dictationShortcut: patch.voice.dictationShortcut }
          : prev.voice.dictationShortcut !== undefined
            ? { dictationShortcut: prev.voice.dictationShortcut }
            : {})
      }
      const changed =
        nextVoice.enabled !== prev.voice.enabled ||
        nextVoice.autoSpeak !== prev.voice.autoSpeak ||
        nextVoice.dictationShortcut !== prev.voice.dictationShortcut
      if (changed) {
        changes.push({
          id: makeChangeId(),
          setting: "Voice",
          key: "voice",
          previousValue: formatBooleanToggleLabel(prev.voice.enabled),
          nextValue: formatBooleanToggleLabel(nextVoice.enabled),
          previousRaw: prev.voice,
          undoable: true
        })
        next = { ...next, voice: nextVoice }
      }
    }

    settingsMap.set(accountId, next)
    return { settings: next, changes }
  }

  const requireTeamProjectStore = (): Effect.Effect<TeamProjectStoreApi, ActionInvokeError> =>
    deps.teamProjectStore
      ? Effect.succeed(deps.teamProjectStore)
      : Effect.fail(
          new ActionInvokeError({
            status: 503,
            code: "service_unavailable",
            message: "Team and project store is not configured.",
            outcome: "not_started"
          })
        )

  const requireEnvironmentStore = (): Effect.Effect<EnvironmentStoreApi, ActionInvokeError> =>
    deps.environmentStore
      ? Effect.succeed(deps.environmentStore)
      : Effect.fail(
          new ActionInvokeError({
            status: 503,
            code: "service_unavailable",
            message: "Environment store is not configured.",
            outcome: "not_started"
          })
        )

  // ---- Action Handler Specs (18 tools) ----

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    // 1. openagents.settings.get
    {
      name: "openagents.settings.get",
      version: 1,
      description:
        "Read current OpenAgents chat settings (approvals mode, notifications, voice, activity log mode, default model/host, active team/environment).",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema([], {
        keys: { type: "array", items: { type: "string" } }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(SettingsGetInputSchema, input, "openagents.settings.get")
          const full = readSettingsSync(caller.accountId)
          if (!parsed.keys || parsed.keys.length === 0) {
            return redactChatControlSecrets({ settings: full })
          }
          const filtered: Record<string, unknown> = {}
          const record = full as unknown as Record<string, unknown>
          for (const key of parsed.keys) {
            if (Object.prototype.hasOwnProperty.call(record, key)) {
              filtered[key] = record[key]
            }
          }
          return redactChatControlSecrets({ settings: filtered })
        })
    },

    // 2. openagents.settings.set
    {
      name: "openagents.settings.set",
      version: 1,
      description:
        "Update OpenAgents chat settings (approvals ask|plan|auto, notifications, voice, activity log mode, default model/host) and return SettingConfirmCard payloads with Undo.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema([], {
        approvals: { type: "string", enum: ["ask", "plan", "auto"] },
        activityLogMode: { type: "string", enum: ["show_all", "hide_successful", "hide_all", "zen"] },
        defaultModel: { type: "string" },
        defaultHost: { type: "string" },
        notifications: { type: "object" },
        voice: { type: "object" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(SettingsSetInputSchema, input, "openagents.settings.set")
          const { settings, changes } = applySettingsPatchSync(caller.accountId, parsed)
          return redactChatControlSecrets({
            settings,
            changes,
            markdownBlocks: changes.map((c) => formatSettingConfirmBlock(c))
          })
        })
    },

    // 3. openagents.project.list
    {
      name: "openagents.project.list",
      version: 1,
      description: "List projects accessible to the current account.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema([], {
        teamId: { type: "string" },
        includeArchived: { type: "boolean" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(ProjectListInputSchema, input, "openagents.project.list")
          const store = yield* requireTeamProjectStore()
          const projects = yield* store
            .listProjects(caller.accountId, {
              ...(parsed.teamId !== undefined ? { teamId: parsed.teamId } : {}),
              ...(parsed.includeArchived !== undefined
                ? { includeArchived: parsed.includeArchived }
                : {})
            })
            .pipe(Effect.mapError(mapStoreError))
          return redactChatControlSecrets({ projects, count: projects.length })
        })
    },

    // 4. openagents.project.create
    {
      name: "openagents.project.create",
      version: 1,
      description: "Create a new OpenAgents project with optional instructions, repo, and defaults.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name"], {
        name: { type: "string" },
        teamId: { type: "string" },
        description: { type: "string" },
        goal: { type: "string" },
        instructions: { type: "string" },
        githubRepo: { type: "string" },
        defaultModel: { type: "string" },
        defaultEnvironmentId: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            ProjectCreateInputSchema,
            input,
            "openagents.project.create"
          )
          const name = parsed.name.trim()
          if (name.length === 0) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "Project name is required.",
                outcome: "not_started"
              })
            )
          }
          const store = yield* requireTeamProjectStore()
          const project = yield* store
            .upsertProject(caller.accountId, {
              name,
              ...(parsed.teamId !== undefined ? { teamId: parsed.teamId } : {}),
              ...(parsed.description !== undefined ? { description: parsed.description } : {}),
              ...(parsed.goal !== undefined ? { goal: parsed.goal } : {}),
              ...(parsed.instructions !== undefined ? { instructions: parsed.instructions } : {}),
              ...(parsed.githubRepo !== undefined ? { githubRepo: parsed.githubRepo } : {}),
              ...(parsed.defaultModel !== undefined ? { defaultModel: parsed.defaultModel } : {}),
              ...(parsed.defaultEnvironmentId !== undefined
                ? { defaultEnvironmentId: parsed.defaultEnvironmentId }
                : {})
            })
            .pipe(Effect.mapError(mapStoreError))
          return redactChatControlSecrets({ project })
        })
    },

    // 5. openagents.project.update
    {
      name: "openagents.project.update",
      version: 1,
      description: "Update an existing project's name, instructions, linked repo, or defaults.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["projectId"], {
        projectId: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        goal: { type: "string" },
        instructions: { type: "string" },
        githubRepo: { type: "string" },
        defaultModel: { type: "string" },
        defaultEnvironmentId: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            ProjectUpdateInputSchema,
            input,
            "openagents.project.update"
          )
          const store = yield* requireTeamProjectStore()
          const project = yield* store
            .patchProject(caller.accountId, parsed.projectId, {
              ...(parsed.name !== undefined ? { name: parsed.name } : {}),
              ...(parsed.description !== undefined ? { description: parsed.description } : {}),
              ...(parsed.goal !== undefined ? { goal: parsed.goal } : {}),
              ...(parsed.instructions !== undefined ? { instructions: parsed.instructions } : {}),
              ...(parsed.githubRepo !== undefined ? { githubRepo: parsed.githubRepo } : {}),
              ...(parsed.defaultModel !== undefined ? { defaultModel: parsed.defaultModel } : {}),
              ...(parsed.defaultEnvironmentId !== undefined
                ? { defaultEnvironmentId: parsed.defaultEnvironmentId }
                : {})
            })
            .pipe(Effect.mapError(mapStoreError))
          return redactChatControlSecrets({ project })
        })
    },

    // 6. openagents.project.archive
    {
      name: "openagents.project.archive",
      version: 1,
      description: "Archive or unarchive an OpenAgents project.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["projectId"], {
        projectId: { type: "string" },
        archived: { type: "boolean" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            ProjectArchiveInputSchema,
            input,
            "openagents.project.archive"
          )
          const store = yield* requireTeamProjectStore()
          const archived = parsed.archived ?? true
          const project = yield* store
            .setProjectArchived(caller.accountId, parsed.projectId, archived)
            .pipe(Effect.mapError(mapStoreError))
          const settingChange: ChatSettingChange = {
            id: makeChangeId(),
            setting: `Project ${project.name}`,
            key: `project:${project.id}:archived`,
            previousValue: archived ? "Active" : "Archived",
            nextValue: archived ? "Archived" : "Active",
            previousRaw: !archived,
            undoable: true
          }
          return redactChatControlSecrets({
            project,
            settingChange,
            markdownBlock: formatSettingConfirmBlock(settingChange)
          })
        })
    },

    // 7. openagents.team.list
    {
      name: "openagents.team.list",
      version: 1,
      description: "List teams and pending invitations for the current account.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          yield* decodeInput(TeamListInputSchema, input, "openagents.team.list")
          const store = yield* requireTeamProjectStore()
          const listed = yield* store
            .listTeams(caller.accountId, caller.email)
            .pipe(Effect.mapError(mapStoreError))
          const settings = readSettingsSync(caller.accountId)
          return redactChatControlSecrets({
            teams: listed.teams,
            invitations: listed.pendingInvitations,
            activeTeamId: settings.activeTeamId
          })
        })
    },

    // 8. openagents.team.create
    {
      name: "openagents.team.create",
      version: 1,
      description: "Create a new team workspace.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name"], {
        name: { type: "string" },
        description: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(TeamCreateInputSchema, input, "openagents.team.create")
          const store = yield* requireTeamProjectStore()
          const team = yield* store
            .createTeam(
              caller.accountId,
              {
                name: parsed.name,
                ...(parsed.description !== undefined ? { description: parsed.description } : {})
              },
              {
                email: caller.email,
                displayName: caller.label
              }
            )
            .pipe(Effect.mapError(mapStoreError))
          return redactChatControlSecrets({ team })
        })
    },

    // 9. openagents.team.invite
    {
      name: "openagents.team.invite",
      version: 1,
      description: "Invite a teammate to a team by email address.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["teamId", "email"], {
        teamId: { type: "string" },
        email: { type: "string" },
        role: { type: "string", enum: ["owner", "admin", "member", "viewer"] }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(TeamInviteInputSchema, input, "openagents.team.invite")
          const store = yield* requireTeamProjectStore()
          const result = yield* store
            .inviteMember(caller.accountId, parsed.teamId, {
              email: parsed.email,
              ...(parsed.role !== undefined ? { role: parsed.role } : {})
            })
            .pipe(Effect.mapError(mapStoreError))
          return redactChatControlSecrets({ result })
        })
    },

    // 10. openagents.team.switch
    {
      name: "openagents.team.switch",
      version: 1,
      description: "Switch the active team context for chat (or pass null for Personal).",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["teamId"], {
        teamId: { type: ["string", "null"] }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(TeamSwitchInputSchema, input, "openagents.team.switch")
          let nextLabel = "Personal"
          let team: unknown = null
          if (parsed.teamId !== null) {
            const store = yield* requireTeamProjectStore()
            const detail = yield* store
              .getTeam(caller.accountId, parsed.teamId)
              .pipe(Effect.mapError(mapStoreError))
            if (!detail) {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 404,
                  code: "not_found",
                  message: `Team '${parsed.teamId}' not found.`,
                  outcome: "not_started"
                })
              )
            }
            team = detail.team
            nextLabel = detail.team.name
          }
          const prev = readSettingsSync(caller.accountId)
          const updated: ChatSettingsSnapshot = {
            ...prev,
            activeTeamId: parsed.teamId,
            updatedAtMs: now()
          }
          settingsMap.set(caller.accountId, updated)
          const settingChange: ChatSettingChange = {
            id: makeChangeId(),
            setting: "Team",
            key: "activeTeamId",
            previousValue: prev.activeTeamId ?? "Personal",
            nextValue: nextLabel,
            previousRaw: prev.activeTeamId,
            undoable: true
          }
          return redactChatControlSecrets({
            activeTeamId: parsed.teamId,
            team,
            settingChange,
            markdownBlock: formatSettingConfirmBlock(settingChange)
          })
        })
    },

    // 11. openagents.environment.list
    {
      name: "openagents.environment.list",
      version: 1,
      description: "List available sandbox environments for the account or team.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema([], {
        teamId: { type: ["string", "null"] }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            EnvironmentListInputSchema,
            input,
            "openagents.environment.list"
          )
          const envStore = yield* requireEnvironmentStore()
          const environments = yield* envStore
            .list(caller.accountId, {
              ...(parsed.teamId !== undefined ? { teamId: parsed.teamId } : {})
            })
            .pipe(Effect.mapError(mapStoreError))
          const settings = readSettingsSync(caller.accountId)
          return redactChatControlSecrets({
            environments,
            activeEnvironmentId: settings.activeEnvironmentId
          })
        })
    },

    // 12. openagents.environment.upsert
    {
      name: "openagents.environment.upsert",
      version: 1,
      description: "Create or update a sandbox environment definition.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name"], {
        id: { type: "string" },
        teamId: { type: ["string", "null"] },
        name: { type: "string" },
        description: { type: "string" },
        image: { type: "string" },
        repos: { type: "array" },
        setupCommand: { type: "string" },
        isDefault: { type: "boolean" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            EnvironmentUpsertInputSchema,
            input,
            "openagents.environment.upsert"
          )
          const envStore = yield* requireEnvironmentStore()
          const environment = yield* envStore
            .upsert(caller.accountId, {
              ...(parsed.id !== undefined ? { id: parsed.id } : {}),
              ...(parsed.teamId !== undefined ? { teamId: parsed.teamId } : {}),
              name: parsed.name,
              ...(parsed.description !== undefined ? { description: parsed.description } : {}),
              ...(parsed.image !== undefined ? { image: parsed.image } : {}),
              repos: (parsed.repos ?? [])
                .map((r) => {
                  const slug = (r.slug ?? r.repo ?? "").trim()
                  const ref = (r.ref ?? r.branch)?.trim()
                  const dir = r.dir?.trim()
                  return {
                    slug,
                    ...(ref && ref.length > 0 ? { ref } : {}),
                    ...(dir && dir.length > 0 ? { dir } : {})
                  }
                })
                .filter((r) => r.slug.length > 0),
              ...(parsed.setupCommand !== undefined ? { setupCommand: parsed.setupCommand } : {}),
              ...(parsed.isDefault !== undefined ? { isDefault: parsed.isDefault } : {})
            })
            .pipe(Effect.mapError(mapStoreError))
          return redactChatControlSecrets({ environment })
        })
    },

    // 13. openagents.environment.select
    {
      name: "openagents.environment.select",
      version: 1,
      description: "Select the active default sandbox environment for new runs.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["environmentId"], {
        environmentId: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            EnvironmentSelectInputSchema,
            input,
            "openagents.environment.select"
          )
          const envStore = yield* requireEnvironmentStore()
          const environment = yield* envStore
            .get(caller.accountId, parsed.environmentId)
            .pipe(Effect.mapError(mapStoreError))
          if (!environment) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "not_found",
                message: `Environment '${parsed.environmentId}' not found.`,
                outcome: "not_started"
              })
            )
          }
          const prev = readSettingsSync(caller.accountId)
          const updated: ChatSettingsSnapshot = {
            ...prev,
            activeEnvironmentId: environment.id,
            updatedAtMs: now()
          }
          settingsMap.set(caller.accountId, updated)
          const settingChange: ChatSettingChange = {
            id: makeChangeId(),
            setting: "Environment",
            key: "activeEnvironmentId",
            previousValue: prev.activeEnvironmentId ?? "Default",
            nextValue: environment.name,
            previousRaw: prev.activeEnvironmentId,
            undoable: true
          }
          return redactChatControlSecrets({
            activeEnvironmentId: environment.id,
            environment,
            settingChange,
            markdownBlock: formatSettingConfirmBlock(settingChange)
          })
        })
    },

    // 14. openagents.connectors.start_oauth
    {
      name: "openagents.connectors.start_oauth",
      version: 1,
      description:
        "Generate an inline Darklit ActionCard payload to start OAuth authorization for a connector without ever exposing secrets or tokens.",
      effect: "use",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["provider"], {
        provider: { type: "string" },
        accessMode: { type: "string", enum: ["read_only", "read_write"] },
        accountHint: { type: "string" },
        returnTo: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            ConnectorsStartOAuthInputSchema,
            input,
            "openagents.connectors.start_oauth"
          )
          const provider = normalizeOAuthProvider(parsed.provider)
          if (!provider) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_provider",
                message: `Unsupported OAuth connector provider '${parsed.provider}'.`,
                outcome: "not_started"
              })
            )
          }
          const descriptor = SCOPED_OAUTH_PROVIDERS[provider]
          let safeAuthorizeHref: string | undefined
          let clientConfigured = false

          if (deps.scopedConnectorService) {
            const started = yield* deps.scopedConnectorService
              .startOAuth(caller.accountId, provider, {
                ownerScope: "account",
                accessMode: parsed.accessMode ?? "read_only",
                ...(parsed.accountHint !== undefined ? { accountHint: parsed.accountHint } : {}),
                ...(parsed.returnTo !== undefined ? { returnTo: parsed.returnTo } : {}),
                publicOrigin: caller.origin
              })
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (started) {
              clientConfigured = started.clientConfigured
              safeAuthorizeHref = sanitizeActionCardHref(started.authorizeUrl)
            }
          }

          const href = safeAuthorizeHref ?? `/teams?tab=connectors&connect=${encodeURIComponent(provider)}`
          const isExternal = href.startsWith("https://") || href.startsWith("http://")
          const actionCard: ChatActionCardPayload = {
            id: makeActionId(),
            kind: "oauth",
            icon: "plug",
            title: `Connect ${descriptor.displayName}`,
            detail: clientConfigured
              ? `Authorize ${descriptor.displayName} in your browser and return to this chat.`
              : `Open connector setup to connect ${descriptor.displayName}.`,
            actionLabel: `Connect ${descriptor.displayName}`,
            href,
            external: isExternal,
            provider
          }

          return redactChatControlSecrets({
            provider,
            displayName: descriptor.displayName,
            clientConfigured,
            actionCard,
            markdownBlock: formatActionCardBlock(actionCard)
          })
        })
    },

    // 15. openagents.local_model.status
    {
      name: "openagents.local_model.status",
      version: 1,
      description:
        "Inspect local model runtime status, connected desktop hosts, downloaded models, and LAN/Tailscale sharing settings.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema([], { hostId: { type: "string" } }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            LocalModelStatusInputSchema,
            input,
            "openagents.local_model.status"
          )
          const state = readLocalModelsSync(caller.accountId)
          const hostResp = deps.desktopHostHub
            ? yield* deps.desktopHostHub
                .listHosts(caller.accountId)
                .pipe(Effect.catch(() => Effect.succeed({ hosts: [], audit: [] })))
            : { hosts: [], audit: [] }
          const hosts = hostResp.hosts.map((h) => ({
            id: h.id,
            label: h.label || h.hostname || h.id,
            platform: h.platform || "",
            online: h.online
          }))
          const onlineHost =
            (parsed.hostId
              ? hosts.find((h) => h.id === parsed.hostId)
              : hosts.find((h) => h.online)) ?? null
          const pairCard: ChatActionCardPayload | undefined =
            onlineHost === null
              ? {
                  id: makeActionId(),
                  kind: "pair_device",
                  icon: "laptop",
                  title: "Pair device",
                  detail: "Connect OpenAgents Desktop to run local models on your own GPU.",
                  actionLabel: "Pair device",
                  href: "/environments"
                }
              : undefined
          return redactChatControlSecrets({
            hostId: parsed.hostId ?? onlineHost?.id ?? "local",
            online: onlineHost !== null,
            hosts,
            activeModelId: state.activeModelId,
            downloadedModels: state.downloadedModels,
            sharing: state.sharing,
            ...(pairCard !== undefined
              ? { actionCard: pairCard, markdownBlock: formatActionCardBlock(pairCard) }
              : {})
          })
        })
    },

    // 16. openagents.local_model.download
    {
      name: "openagents.local_model.download",
      version: 1,
      description: "Queue or start downloading a local model onto the active desktop host.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["modelId"], {
        modelId: { type: "string" },
        hostId: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            LocalModelDownloadInputSchema,
            input,
            "openagents.local_model.download"
          )
          const modelId = parsed.modelId.trim()
          if (modelId.length === 0) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "modelId is required.",
                outcome: "not_started"
              })
            )
          }
          const hostId = parsed.hostId?.trim() || "local"
          const prev = readLocalModelsSync(caller.accountId)
          const existing = prev.downloadedModels.find(
            (m) => m.modelId === modelId && m.hostId === hostId
          )
          const updatedList = existing
            ? prev.downloadedModels
            : [
                ...prev.downloadedModels,
                {
                  modelId,
                  hostId,
                  status: "queued" as const,
                  updatedAtMs: now()
                }
              ]
          const next: LocalModelAccountState = {
            ...prev,
            downloadedModels: updatedList
          }
          localModelsMap.set(caller.accountId, next)
          return redactChatControlSecrets({
            modelId,
            hostId,
            status: existing ? existing.status : "queued",
            downloadedModels: next.downloadedModels
          })
        })
    },

    // 17. openagents.local_model.select
    {
      name: "openagents.local_model.select",
      version: 1,
      description: "Select a local model as the active model for local inference.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["modelId"], {
        modelId: { type: "string" },
        hostId: { type: "string" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            LocalModelSelectInputSchema,
            input,
            "openagents.local_model.select"
          )
          const modelId = parsed.modelId.trim()
          if (modelId.length === 0) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "modelId is required.",
                outcome: "not_started"
              })
            )
          }
          const hostId = parsed.hostId?.trim() || "local"
          const prev = readLocalModelsSync(caller.accountId)
          const next: LocalModelAccountState = {
            ...prev,
            activeModelId: modelId
          }
          localModelsMap.set(caller.accountId, next)
          const settingChange: ChatSettingChange = {
            id: makeChangeId(),
            setting: "Local model",
            key: "localModel",
            previousValue: prev.activeModelId ?? "None",
            nextValue: modelId,
            previousRaw: prev.activeModelId,
            undoable: true
          }
          return redactChatControlSecrets({
            modelId,
            hostId,
            activeModelId: modelId,
            settingChange,
            markdownBlock: formatSettingConfirmBlock(settingChange)
          })
        })
    },

    // 18. openagents.local_model.sharing
    {
      name: "openagents.local_model.sharing",
      version: 1,
      description:
        "Enable or disable sharing local GPU model inference across your paired devices / Tailscale network.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["enabled"], {
        enabled: { type: "boolean" },
        hostId: { type: "string" },
        maxConcurrent: { type: "number" }
      }),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const parsed = yield* decodeInput(
            LocalModelSharingInputSchema,
            input,
            "openagents.local_model.sharing"
          )
          const prev = readLocalModelsSync(caller.accountId)
          const hostId = parsed.hostId?.trim() || prev.sharing.hostId || "local"
          const maxConcurrent =
            parsed.maxConcurrent !== undefined && Number.isFinite(parsed.maxConcurrent)
              ? Math.max(1, Math.min(32, Math.floor(parsed.maxConcurrent)))
              : prev.sharing.maxConcurrent
          const nextSharing = {
            enabled: parsed.enabled,
            hostId,
            maxConcurrent
          }
          localModelsMap.set(caller.accountId, {
            ...prev,
            sharing: nextSharing
          })
          const settingChange: ChatSettingChange = {
            id: makeChangeId(),
            setting: "Local model sharing",
            key: "localModelSharing",
            previousValue: formatBooleanToggleLabel(prev.sharing.enabled),
            nextValue: formatBooleanToggleLabel(parsed.enabled),
            previousRaw: prev.sharing.enabled,
            undoable: true
          }
          return redactChatControlSecrets({
            sharing: nextSharing,
            settingChange,
            markdownBlock: formatSettingConfirmBlock(settingChange)
          })
        })
    },
    ...buildRsiChatControlToolSpecs({
      actionInvoke: deps.actionInvoke,
      rsiLoopService: deps.rsiLoopService
    })
  ]

  deps.actionInvoke.registerActions(specs)

  const specByName = new Map<string, RegisteredActionHandlerSpec>()
  for (const spec of specs) {
    specByName.set(spec.name, spec)
  }

  const invokeTool: ChatControlToolServiceApi["invokeTool"] = (caller, toolName, input) => {
    const spec = specByName.get(toolName)
    if (!spec) {
      return Effect.fail(
        new ActionInvokeError({
          status: 404,
          code: "unknown_action",
          message: `Unknown chat control tool '${toolName}'.`,
          outcome: "not_started"
        })
      )
    }
    return spec.invoke({
      caller,
      input,
      scope: "account",
      scopeId: caller.accountId
    })
  }

  const tryHandleSessionSettingsSlash: ChatControlToolServiceApi["tryHandleSessionSettingsSlash"] = (
    accountId,
    conversationId,
    payload,
    ctx
  ) =>
    Effect.gen(function*() {
      const parsed = parseSettingsSlashCommand(payload.task)
      if (!parsed) return null

      let replyText: string
      if (parsed.kind === "summary") {
        const current = readSettingsSync(accountId)
        replyText = formatSettingsSummaryMarkdown(current, {
          actionCards: [
            {
              id: makeActionId(),
              kind: "credits",
              icon: "gauge",
              title: "Add credits",
              detail: "Manage USD credits and usage limits.",
              actionLabel: "Add credits",
              href: "/pricing"
            }
          ]
        })
      } else if (parsed.kind === "invalid") {
        replyText = parsed.message
      } else {
        const { changes } = applySettingsPatchSync(accountId, parsed.patch)
        if (changes.length === 0) {
          replyText = "No settings changed — already set to that value."
        } else {
          const blocks = changes.map((c) => formatSettingConfirmBlock(c))
          replyText = [`Updated ${changes.length === 1 ? "setting" : "settings"}.`, "", ...blocks].join("\n")
        }
      }

      if (!deps.sessionEventStore || !deps.sessionHub) {
        return null
      }

      const turnId = makeTurnId()
      yield* deps.sessionEventStore.ensureConversation(accountId, conversationId).pipe(Effect.ignore)
      yield* deps.sessionEventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "user_message", text: payload.task }
        })
        .pipe(Effect.ignore)
      yield* deps.sessionEventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "text_delta", text: replyText }
        })
        .pipe(Effect.ignore)
      yield* deps.sessionEventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "completed", text: replyText, stopReason: "end_turn" }
        })
        .pipe(Effect.ignore)
      return yield* deps.sessionHub
        .getSnapshot(conversationId, ctx ?? { accountId })
        .pipe(Effect.mapError((e) => new ChatControlToolError(String(e), 500, "snapshot_failed")))
    })

  return {
    toolNames: CHAT_CONTROL_TOOL_NAMES,
    getSettings: (accountId) => Effect.sync(() => readSettingsSync(accountId)),
    updateSettings: (accountId, patch) => Effect.sync(() => applySettingsPatchSync(accountId, patch)),
    invokeTool,
    tryHandleSessionSettingsSlash
  }
}

export class ChatControlToolService extends Context.Service<
  ChatControlToolService,
  ChatControlToolServiceApi
>()("openagents/server/ChatControlToolService") {
  static readonly makeMemory = makeChatControlToolServiceImpl

  static readonly layerFromEnv = Layer.effect(
    ChatControlToolService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const teamProjectOpt = yield* Effect.serviceOption(TeamProjectStore)
      const environmentOpt = yield* Effect.serviceOption(EnvironmentStore)
      const scopedConnectorOpt = yield* Effect.serviceOption(ScopedConnectorService)
      const desktopHostOpt = yield* Effect.serviceOption(DesktopHostHub)
      const rsiLoopOpt = yield* Effect.serviceOption(RsiLoopService)
      const sessionEventOpt = yield* Effect.serviceOption(SessionEventStore)
      const sessionHubOpt = yield* Effect.serviceOption(SessionHub)
      return makeChatControlToolServiceImpl({
        actionInvoke,
        teamProjectStore: teamProjectOpt._tag === "Some" ? teamProjectOpt.value : undefined,
        environmentStore: environmentOpt._tag === "Some" ? environmentOpt.value : undefined,
        scopedConnectorService:
          scopedConnectorOpt._tag === "Some" ? scopedConnectorOpt.value : undefined,
        desktopHostHub: desktopHostOpt._tag === "Some" ? desktopHostOpt.value : undefined,
        rsiLoopService: rsiLoopOpt._tag === "Some" ? rsiLoopOpt.value : undefined,
        sessionEventStore: sessionEventOpt._tag === "Some" ? sessionEventOpt.value : undefined,
        sessionHub: sessionHubOpt._tag === "Some" ? sessionHubOpt.value : undefined
      })
    })
  )
}

export { ChatApprovalsMode, ChatSettingsSnapshot }
