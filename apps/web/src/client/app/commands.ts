import { Command } from "effect/ui"
import { Duration, Effect, Schema } from "effect"
import {
  ActivityItem,
  defaultImagePrompt,
  FileAttachmentRef,
  ImageAttachment,
  sanitizeImageAttachments
} from "@openagentsinc/shared/wire.ts"
import { STARTER_CREDIT_DOLLARS } from "@openagentsinc/shared/credits.ts"
import type {
  CoordinatorMessageRequest,
  SpawnProjectThreadRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { processImageFiles } from "@openagentsinc/ui/ai"
import { STREAM_FADE_SETTLE_MS } from "@openagentsinc/ui/dom"
import {
  AppProjectItem,
  AppTeamInvitationItem,
  AppTeamItem,
  callAppCloudApi,
  parseAppInvitationItem,
  parseAppProjectItem,
  parseAppProjectWorkspace,
  parseAppTeamItem,
  parseAppTeamMemberItem
} from "../components/AppTeamsProjects.ts"
import {
  asString,
  type AppModelOption,
  AppOAuthProvider,
  parseAppBackgroundJobDetail,
  parseAppCreditsPayload,
  parseAppSubagentDetail,
  parseClaudeDelegatePrefs,
  parseClaudeDelegateStatus,
  parseErgoEndpointStatus,
  parseFireworksEndpointStatus,
  parseSubqEndpointStatus
} from "./schemas.ts"
import {
  mergeAppMessageClientMetadata,
  parseLocalModelSnapshot,
  toAppMessages
} from "./helpers.ts"
import { AppMsg } from "./msg.ts"
import {
  defaultConvexSync,
  ensureNativeDispatchers,
  getAppIdeBridge,
  invokeNativeRpc,
  isElectronLocalModelHost,
  nextAppRequestId,
  pendingAcks,
  postNativeMessage
} from "./bridge.ts"

export { mergeAppMessageClientMetadata, toAppMessages }

export const extractKnownSubagentIdsFromMessages = (
  messages: ReadonlyArray<{
    readonly text: string
    readonly activity: ReadonlyArray<ActivityItem>
  }>
): ReadonlyArray<string> => {
  const ids: Array<string> = []
  const seen = new Set<string>()
  const add = (raw: string) => {
    const clean = raw.trim()
    if (clean.startsWith("ses_") && !seen.has(clean)) {
      seen.add(clean)
      ids.push(clean)
    }
  }
  const sessionRe = /\bses_[a-zA-Z0-9_-]{8,}\b/g
  for (const msg of messages) {
    for (const item of msg.activity) {
      if (item.subagentId) add(item.subagentId)
      if (item.output) {
        for (const m of item.output.matchAll(sessionRe)) {
          if (m[0]) add(m[0])
        }
      }
    }
    if (msg.text) {
      for (const m of msg.text.matchAll(sessionRe)) {
        if (m[0]) add(m[0])
      }
    }
  }
  return ids
}

export const fetchAppSubagentDetailCmd = Command.make(
  "openagents/FetchAppSubagentDetail",
  { args: { subagentId: Schema.String } },
  ({ subagentId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "getSubagentDetail",
        { subagentId },
        15_000
      )
      const parsed = res?.["ok"] === true ? parseAppSubagentDetail(res["subagent"]) : null
      return AppMsg.SubagentDetailLoaded({ subagent: parsed })
    })
)

export const stopAppSubagentCmd = Command.make(
  "openagents/StopAppSubagent",
  { args: { subagentId: Schema.String } },
  ({ subagentId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "stopSubagent",
        { subagentId },
        15_000
      )
      return AppMsg.StopSubagentSettled({ id: subagentId, ok: res?.["ok"] === true })
    })
)

export const sendAppSubagentMessageCmd = Command.make(
  "openagents/SendAppSubagentMessage",
  { args: { subagentId: Schema.String, text: Schema.String } },
  ({ subagentId, text }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "sendSubagentMessage",
        { subagentId, text },
        15_000
      )
      return AppMsg.SubagentMessageSettled({ id: subagentId, ok: res?.["ok"] === true })
    })
)

export const fetchAppJobDetailCmd = Command.make(
  "openagents/FetchAppJobDetail",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "getJobDetail",
        { jobId },
        15_000
      )
      const parsed = res?.["ok"] === true ? parseAppBackgroundJobDetail(res["job"]) : null
      return AppMsg.JobDetailLoaded({ job: parsed, requestedId: jobId })
    })
)

export const stopAppJobCmd = Command.make(
  "openagents/StopAppJob",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "stopJob",
        { jobId },
        15_000
      )
      return AppMsg.StopJobSettled({ id: jobId, ok: res?.["ok"] === true })
    })
)

export const saveErgoEndpointCmd = Command.make(
  "openagents/SaveErgoEndpoint",
  {
    args: {
      url: Schema.String,
      apiKey: Schema.optional(Schema.String)
    }
  },
  ({ url, apiKey }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.ErgoActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("ergoSetEndpoint", {
          url,
          ...(apiKey !== undefined ? { apiKey } : {})
        })
        const status = parseErgoEndpointStatus(res?.["ergoStatus"])
        const rawModels = Array.isArray(res?.["models"]) ? res["models"] : []
        const models: Array<AppModelOption> = []
        for (const item of rawModels) {
          if (typeof item === "object" && item !== null && !Array.isArray(item)) {
            const m = item as Record<string, unknown>
            const id = asString(m["id"]).trim()
            if (id.length > 0) {
              models.push({
                id,
                name: asString(m["name"], id),
                ...(typeof m["contextLimit"] === "number" ? { contextLimit: m["contextLimit"] } : {}),
                ...(typeof m["outputLimit"] === "number" ? { outputLimit: m["outputLimit"] } : {}),
                ...(typeof m["local"] === "boolean" ? { local: m["local"] } : {}),
                ...(typeof m["ready"] === "boolean" ? { ready: m["ready"] } : {})
              })
            }
          }
        }
        return AppMsg.ErgoActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          error: status?.error ?? null
        })
      } catch (err) {
        return AppMsg.ErgoActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const probeErgoEndpointCmd = Command.make("openagents/ProbeErgoEndpoint", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return AppMsg.ErgoActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("ergoGetStatus")
      const status = parseErgoEndpointStatus(res?.["ergoStatus"])
      return AppMsg.ErgoActionSettled({
        ok: res?.["ok"] !== false,
        status,
        error: status?.error ?? null
      })
    } catch (err) {
      return AppMsg.ErgoActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const parseAppModelOptionsArray = (raw: unknown): Array<AppModelOption> => {
  const rawModels = Array.isArray(raw) ? raw : []
  const models: Array<AppModelOption> = []
  for (const item of rawModels) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const m = item as Record<string, unknown>
      const id = asString(m["id"]).trim()
      if (id.length > 0) {
        models.push({
          id,
          name: asString(m["name"], id),
          ...(typeof m["contextLimit"] === "number" ? { contextLimit: m["contextLimit"] } : {}),
          ...(typeof m["outputLimit"] === "number" ? { outputLimit: m["outputLimit"] } : {}),
          ...(typeof m["local"] === "boolean" ? { local: m["local"] } : {}),
          ...(typeof m["ready"] === "boolean" ? { ready: m["ready"] } : {})
        })
      }
    }
  }
  return models
}

export const saveSubqConfigCmd = Command.make(
  "openagents/SaveSubqConfig",
  {
    args: {
      apiKey: Schema.String
    }
  },
  ({ apiKey }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SubqActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("subqSetConfig", {
          apiKey
        })
        const status = parseSubqEndpointStatus(res?.["subqStatus"])
        const models = parseAppModelOptionsArray(res?.["models"])
        return AppMsg.SubqActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          error: status?.error ?? null,
          clearDraft: true
        })
      } catch (err) {
        return AppMsg.SubqActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const probeSubqEndpointCmd = Command.make("openagents/ProbeSubqEndpoint", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return AppMsg.SubqActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("subqGetStatus")
      const status = parseSubqEndpointStatus(res?.["subqStatus"])
      return AppMsg.SubqActionSettled({
        ok: res?.["ok"] !== false,
        status,
        error: status?.error ?? null
      })
    } catch (err) {
      return AppMsg.SubqActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const saveFireworksApiKeyCmd = Command.make(
  "openagents/SaveFireworksApiKey",
  {
    args: {
      apiKey: Schema.String
    }
  },
  ({ apiKey }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.FireworksActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("fireworksSetApiKey", {
          apiKey
        })
        const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
        const models = parseAppModelOptionsArray(res?.["models"])
        return AppMsg.FireworksActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          clearDraft: Boolean(status?.hasApiKey),
          error: status?.error ?? null
        })
      } catch (err) {
        return AppMsg.FireworksActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const clearFireworksApiKeyCmd = Command.make("openagents/ClearFireworksApiKey", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return AppMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("fireworksClearApiKey")
      const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
      const models = parseAppModelOptionsArray(res?.["models"])
      return AppMsg.FireworksActionSettled({
        ok: res?.["ok"] !== false,
        status,
        ...(models.length > 0 ? { models } : {}),
        clearDraft: true,
        error: status?.error ?? null
      })
    } catch (err) {
      return AppMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const probeFireworksEndpointCmd = Command.make("openagents/ProbeFireworksEndpoint", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return AppMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("fireworksGetStatus")
      const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
      const models = parseAppModelOptionsArray(res?.["models"])
      return AppMsg.FireworksActionSettled({
        ok: res?.["ok"] !== false,
        status,
        ...(models.length > 0 ? { models } : {}),
        error: status?.error ?? null
      })
    } catch (err) {
      return AppMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const saveClaudeDelegateConfigCmd = Command.make(
  "openagents/SaveClaudeDelegateConfig",
  {
    args: {
      enabled: Schema.optional(Schema.Boolean),
      binaryPath: Schema.optional(Schema.String),
      authMode: Schema.optional(Schema.Literals(["local_cli", "api_key"])),
      model: Schema.optional(Schema.String),
      permissionMode: Schema.optional(Schema.Literals(["default", "acceptEdits", "plan"])),
      maxBudgetUsd: Schema.optional(Schema.Number),
      worktreeByDefault: Schema.optional(Schema.Boolean)
    }
  },
  (params) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeSetConfig", params)
        const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
        const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
        return AppMsg.ClaudeDelegateActionSettled({
          ok: res?.["ok"] !== false,
          status,
          prefs,
          error: status?.error ?? null
        })
      } catch (err) {
        return AppMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const saveClaudeDelegateApiKeyCmd = Command.make(
  "openagents/SaveClaudeDelegateApiKey",
  {
    args: {
      apiKey: Schema.String
    }
  },
  ({ apiKey }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeSetApiKey", {
          apiKey
        })
        const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
        const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
        return AppMsg.ClaudeDelegateActionSettled({
          ok: res?.["ok"] !== false,
          status,
          prefs,
          clearApiKeyDraft: Boolean(status?.hasApiKey),
          error: status?.error ?? null
        })
      } catch (err) {
        return AppMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const clearClaudeDelegateApiKeyCmd = Command.make(
  "openagents/ClearClaudeDelegateApiKey",
  {},
  () =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeClearApiKey")
        const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
        const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
        return AppMsg.ClaudeDelegateActionSettled({
          ok: res?.["ok"] !== false,
          status,
          prefs,
          clearApiKeyDraft: true,
          error: status?.error ?? null
        })
      } catch (err) {
        return AppMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const testClaudeDelegateCmd = Command.make("openagents/TestClaudeDelegate", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return AppMsg.ClaudeDelegateActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeTest")
      const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
      const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
      return AppMsg.ClaudeDelegateActionSettled({
        ok: res?.["ok"] === true,
        status,
        prefs,
        error: status?.error ?? null
      })
    } catch (err) {
      return AppMsg.ClaudeDelegateActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const delegateDirectClaudeCmd = Command.make(
  "openagents/DelegateDirectClaude",
  {
    args: {
      conversationId: Schema.optional(Schema.String),
      description: Schema.String,
      task: Schema.String,
      worktree: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])),
      model: Schema.optional(Schema.String),
      permissionMode: Schema.optional(Schema.Literals(["default", "acceptEdits", "plan"]))
    }
  },
  (args) =>
    Effect.promise<AppMsg>(
      () =>
        new Promise((resolve) => {
          const convId = args.conversationId?.trim() ?? ""
          const ackConv = convId.length > 0 ? { conversationId: convId } : {}
          ensureNativeDispatchers()
          const id = nextAppRequestId("delegate")
          pendingAcks.set(id, (accepted) => resolve(AppMsg.SubmitAck({ accepted, ...ackConv })))
          const payload: Record<string, unknown> = {
            id,
            method: "delegateDirect",
            ...(convId.length > 0 ? { conversationId: convId } : {}),
            description: args.description,
            task: args.task,
            ...(args.worktree !== undefined ? { worktree: args.worktree } : {}),
            ...(args.model ? { model: args.model } : {}),
            ...(args.permissionMode ? { permissionMode: args.permissionMode } : {})
          }
          if (!postNativeMessage(payload)) {
            pendingAcks.delete(id)
            resolve(AppMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
)

export const fetchLocalModelStateCmd = Command.make("openagents/FetchLocalModelState", {}, () =>
  Effect.promise<AppMsg>(async () => {
    if (!isElectronLocalModelHost()) {
      return AppMsg.LocalModelActionSettled({ ok: true, snapshot: null, error: null })
    }
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return AppMsg.LocalModelActionSettled({ ok: true, snapshot: null, error: null })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("localModelGetState")
      const direct = parseLocalModelSnapshot(res)
      if (direct) {
        return AppMsg.LocalModelActionSettled({ ok: true, snapshot: direct, error: null })
      }
      const ideRes = await bridge.invokeIde<Record<string, unknown>>("ideGetState")
      const fromIde = parseLocalModelSnapshot(ideRes?.["localModel"])
      return AppMsg.LocalModelActionSettled({ ok: true, snapshot: fromIde, error: null })
    } catch (err) {
      return AppMsg.LocalModelActionSettled({
        ok: false,
        snapshot: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const runLocalModelActionCmd = Command.make(
  "openagents/RunLocalModelAction",
  {
    args: {
      method: Schema.String,
      paramsJson: Schema.String,
      clearHfDraft: Schema.optional(Schema.Boolean)
    }
  },
  ({ clearHfDraft, method, paramsJson }) =>
    Effect.promise<AppMsg>(async () => {
      if (!isElectronLocalModelHost()) {
        return AppMsg.LocalModelActionSettled({ ok: false, snapshot: null, error: null })
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.LocalModelActionSettled({
          ok: false,
          snapshot: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const parsedParams =
          paramsJson.trim().length > 0
            ? (JSON.parse(paramsJson) as Record<string, unknown>)
            : undefined
        const res = await bridge.invokeIde<Record<string, unknown>>(method, parsedParams)
        const snapshot =
          parseLocalModelSnapshot(res) ?? parseLocalModelSnapshot(res?.["localModel"])
        const ok = res?.["ok"] !== false
        const canceled = res?.["canceled"] === true
        const error =
          !ok && !canceled && typeof res?.["error"] === "string" && res["error"].trim().length > 0
            ? res["error"].trim()
            : !ok && !canceled
              ? `Local model action "${method}" failed.`
              : null
        return AppMsg.LocalModelActionSettled({
          ok: ok || canceled,
          snapshot,
          error,
          ...(clearHfDraft && ok ? { clearHfDraft: true } : {})
        })
      } catch (err) {
        return AppMsg.LocalModelActionSettled({
          ok: false,
          snapshot: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const fetchAppCreditsCmd = Command.make(
  "openagents/FetchAppCredits",
  { args: { autoClaim: Schema.Boolean } },
  ({ autoClaim }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("creditsStatus", {}, 15_000)
      const parsed = parseAppCreditsPayload(res)
      return AppMsg.CreditsStatusLoaded({ credits: parsed, autoClaim })
    })
)

export const claimAppCreditsCmd = Command.make(
  "openagents/ClaimAppCredits",
  {},
  () =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("creditsClaim", {}, 20_000)
      if (!res) {
        return AppMsg.CreditsClaimSettled({
          ok: false,
          error: "Could not reach OpenAgents credits service. Try again.",
          credits: null
        })
      }
      const credits = parseAppCreditsPayload(res)
      const ok = res["ok"] === true
      const error =
        !ok && typeof res["error"] === "string" && res["error"].trim().length > 0
          ? res["error"].trim()
          : !ok && typeof res["message"] === "string" && res["message"].trim().length > 0
            ? res["message"].trim()
            : !ok
              ? `Unable to claim $${STARTER_CREDIT_DOLLARS} starter credits.`
              : null
      return AppMsg.CreditsClaimSettled({ ok, error, credits })
    })
)

export const connectAppGitHubCmd = Command.make(
  "openagents/ConnectAppGitHub",
  {},
  () =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("connectGitHub", {}, 20_000)
      if (!res || res["ok"] !== true) {
        return AppMsg.CreditsGitHubConnectSettled({
          ok: false,
          message:
            typeof res?.["message"] === "string" && res["message"].trim().length > 0
              ? res["message"].trim()
              : "Could not start GitHub connection. Try again or visit openagents.com/claim."
        })
      }
      return AppMsg.CreditsGitHubConnectSettled({
        ok: true,
        message: "Finish connecting GitHub in your browser, then return here."
      })
    })
)

export const ACTIVE_TEAM_STORAGE_KEY = "oa_bare_active_team_id"

export const readStoredAppTeamId = (): string | null => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null
    const raw = window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY)
    return raw && raw.trim().length > 0 ? raw.trim() : null
  } catch {
    return null
  }
}

export const persistAppTeamId = (teamId: string | null): void => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    if (teamId && teamId.trim().length > 0) {
      window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, teamId.trim())
    } else {
      window.localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY)
    }
  } catch {
    // ignore storage failures
  }
}

export const fetchAppTeamsProjectsCmd = Command.make(
  "openagents/FetchAppTeamsProjects",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      initialAutoPick: Schema.Boolean
    }
  },
  ({ initialAutoPick, teamId }) =>
    Effect.promise<AppMsg>(async () => {
      const [teamsRes, envsRes] = await Promise.all([
        callAppCloudApi(invokeNativeRpc, "GET", "/api/teams"),
        callAppCloudApi(invokeNativeRpc, "GET", "/api/environments")
      ])
      if (!teamsRes.ok) {
        return AppMsg.TpWorkspaceDataLoaded({
          teams: [],
          pendingInvitations: [],
          projects: [],
          cachedRepos: [],
          activeTeamId: teamId,
          error: teamsRes.error
        })
      }
      const rawTeams = Array.isArray(teamsRes.data?.["teams"])
        ? (teamsRes.data?.["teams"] as ReadonlyArray<unknown>)
        : []
      const teams = rawTeams
        .map(parseAppTeamItem)
        .filter((t): t is AppTeamItem => t !== null)
      const rawInvites = Array.isArray(teamsRes.data?.["pendingInvitations"])
        ? (teamsRes.data?.["pendingInvitations"] as ReadonlyArray<unknown>)
        : []
      const pendingInvitations = rawInvites
        .map(parseAppInvitationItem)
        .filter((i): i is AppTeamInvitationItem => i !== null)
      const rawCachedRepos = Array.isArray(envsRes.data?.["cachedRepos"])
        ? (envsRes.data?.["cachedRepos"] as ReadonlyArray<unknown>)
        : []
      const cachedRepos = rawCachedRepos.filter(
        (r): r is string => typeof r === "string" && r.trim().length > 0
      )

      const activeTeams = teams.filter((t) => t.status !== "archived")
      let resolvedTeamId = teamId
      if (initialAutoPick) {
        const stored = readStoredAppTeamId()
        if (stored && activeTeams.some((t) => t.id === stored)) {
          resolvedTeamId = stored
        } else if (resolvedTeamId === null) {
          const teamWithProjects = activeTeams.find((t) => t.projectCount > 0)
          if (teamWithProjects) {
            resolvedTeamId = teamWithProjects.id
          }
        }
      } else if (resolvedTeamId !== null && !activeTeams.some((t) => t.id === resolvedTeamId)) {
        resolvedTeamId = null
      }

      const projQuery =
        resolvedTeamId !== null
          ? `/api/projects?teamId=${encodeURIComponent(resolvedTeamId)}&includeArchived=true`
          : "/api/projects?includeArchived=true"
      const projRes = await callAppCloudApi(invokeNativeRpc, "GET", projQuery)
      const rawProjects = Array.isArray(projRes.data?.["projects"])
        ? (projRes.data?.["projects"] as ReadonlyArray<unknown>)
        : []
      const projects = rawProjects
        .map(parseAppProjectItem)
        .filter((p): p is AppProjectItem => p !== null)

      return AppMsg.TpWorkspaceDataLoaded({
        teams,
        pendingInvitations,
        projects,
        cachedRepos,
        activeTeamId: resolvedTeamId,
        error: projRes.ok ? null : projRes.error
      })
    })
)

export const fetchAppTeamDetailsCmd = Command.make(
  "openagents/FetchAppTeamDetails",
  { args: { teamId: Schema.String } },
  ({ teamId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await callAppCloudApi(
        invokeNativeRpc,
        "GET",
        `/api/teams/${encodeURIComponent(teamId)}`
      )
      if (!res.ok || !res.data) {
        return AppMsg.TpTeamDetailsLoaded({ details: null, error: res.error })
      }
      const rawMembers = Array.isArray(res.data["members"])
        ? (res.data["members"] as ReadonlyArray<unknown>)
        : []
      const rawInvites = Array.isArray(res.data["invitations"])
        ? (res.data["invitations"] as ReadonlyArray<unknown>)
        : []
      return AppMsg.TpTeamDetailsLoaded({
        details: {
          teamId,
          members: rawMembers
            .map(parseAppTeamMemberItem)
            .filter((m): m is NonNullable<ReturnType<typeof parseAppTeamMemberItem>> => m !== null),
          invitations: rawInvites
            .map(parseAppInvitationItem)
            .filter((i): i is AppTeamInvitationItem => i !== null)
        },
        error: null
      })
    })
)

export const fetchAppProjectWorkspaceCmd = Command.make(
  "openagents/FetchAppProjectWorkspace",
  { args: { projectId: Schema.String } },
  ({ projectId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await callAppCloudApi(
        invokeNativeRpc,
        "GET",
        `/api/projects/${encodeURIComponent(projectId)}/workspace`
      )
      if (!res.ok || !res.data) {
        return AppMsg.TpProjectWorkspaceLoaded({ workspace: null, error: res.error })
      }
      const workspace = parseAppProjectWorkspace(res.data)
      return AppMsg.TpProjectWorkspaceLoaded({
        workspace,
        error: workspace ? null : "Could not load project workspace."
      })
    })
)

export const runAppTeamMutationCmd = Command.make(
  "openagents/RunAppTeamMutation",
  {
    args: {
      method: Schema.Literals(["POST", "PATCH", "DELETE"]),
      path: Schema.String,
      bodyJson: Schema.String,
      successNotice: Schema.String,
      selectCreatedTeam: Schema.Boolean,
      reloadTeamId: Schema.optional(Schema.String)
    }
  },
  ({ bodyJson, method, path, reloadTeamId, selectCreatedTeam, successNotice }) =>
    Effect.promise<AppMsg>(async () => {
      const body =
        bodyJson.length > 0 ? (JSON.parse(bodyJson) as Record<string, unknown>) : undefined
      const res = await callAppCloudApi(invokeNativeRpc, method, path, body)
      if (!res.ok) {
        return AppMsg.TpTeamMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Team action failed."
        })
      }
      const createdTeam = parseAppTeamItem(res.data?.["team"])
      return AppMsg.TpTeamMutationSettled({
        ok: true,
        notice: successNotice,
        error: null,
        ...(selectCreatedTeam && createdTeam ? { selectTeamId: createdTeam.id } : {}),
        ...(reloadTeamId ? { reloadTeamId } : {})
      })
    })
)

export const runAppProjectMutationCmd = Command.make(
  "openagents/RunAppProjectMutation",
  {
    args: {
      method: Schema.Literals(["POST", "PATCH", "DELETE"]),
      path: Schema.String,
      bodyJson: Schema.String,
      successNotice: Schema.String,
      openReturnedProject: Schema.Boolean,
      closedProject: Schema.Boolean
    }
  },
  ({ bodyJson, closedProject, method, openReturnedProject, path, successNotice }) =>
    Effect.promise<AppMsg>(async () => {
      const body =
        bodyJson.length > 0 ? (JSON.parse(bodyJson) as Record<string, unknown>) : undefined
      const res = await callAppCloudApi(invokeNativeRpc, method, path, body)
      if (!res.ok) {
        return AppMsg.TpProjectMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Project action failed."
        })
      }
      const savedProject = parseAppProjectItem(res.data?.["project"])
      return AppMsg.TpProjectMutationSettled({
        ok: true,
        notice: successNotice,
        error: null,
        ...(openReturnedProject && savedProject ? { openProjectId: savedProject.id } : {}),
        ...(closedProject ? { closedProject: true } : {})
      })
    })
)

export const sendAppCoordinatorMessageCmd = Command.make(
  "openagents/SendAppCoordinatorMessage",
  { args: { projectId: Schema.String, text: Schema.String } },
  ({ projectId, text }) =>
    Effect.promise<AppMsg>(async () => {
      const body: CoordinatorMessageRequest = { text }
      const res = await callAppCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/coordinator/message`,
        body
      )
      if (!res.ok || !res.data) {
        return AppMsg.TpCoordinatorMessageSettled({
          ok: false,
          summary: null,
          error: res.error ?? "Could not send message to coordinator."
        })
      }
      const summary =
        typeof res.data["summary"] === "string" && res.data["summary"].trim().length > 0
          ? res.data["summary"].trim()
          : "Coordinator processed your request."
      const spawned = Array.isArray(res.data["spawnedThreadIds"])
        ? (res.data["spawnedThreadIds"] as ReadonlyArray<unknown>).filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0
          )
        : []
      const coordId =
        typeof res.data["coordinatorConversationId"] === "string"
          ? res.data["coordinatorConversationId"].trim()
          : ""
      return AppMsg.TpCoordinatorMessageSettled({
        ok: true,
        summary,
        error: null,
        ...(spawned.length > 0
          ? { openConversationId: spawned[0] }
          : coordId.length > 0
            ? { openConversationId: coordId }
            : {})
      })
    })
)

export const spawnAppProjectThreadCmd = Command.make(
  "openagents/SpawnAppProjectThread",
  { args: { projectId: Schema.String, title: Schema.String, prompt: Schema.String } },
  ({ projectId, prompt, title }) =>
    Effect.promise<AppMsg>(async () => {
      const body: SpawnProjectThreadRequest = {
        title: title.trim() || prompt.trim().slice(0, 64) || "Project thread",
        prompt: prompt.trim() || title.trim()
      }
      const res = await callAppCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/threads`,
        body
      )
      if (!res.ok || !res.data) {
        return AppMsg.TpSpawnedThreadSettled({
          ok: false,
          error: res.error ?? "Could not start project thread."
        })
      }
      const threadObj =
        typeof res.data["thread"] === "object" && res.data["thread"] !== null
          ? (res.data["thread"] as Record<string, unknown>)
          : null
      const convId =
        (typeof threadObj?.["conversationId"] === "string"
          ? threadObj["conversationId"].trim()
          : "") ||
        (typeof res.data["conversationId"] === "string"
          ? res.data["conversationId"].trim()
          : "")
      return AppMsg.TpSpawnedThreadSettled({
        ok: true,
        ...(convId.length > 0 ? { conversationId: convId } : {}),
        error: null
      })
    })
)

export class StartAppMagicAuth extends Command.Service<StartAppMagicAuth>()(
  "openagents/StartAppMagicAuth",
  {
    args: { email: Schema.String },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ email }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("authMagicStart", { email }, 30_000)
      if (!res) {
        return AppMsg.LoginMagicStartSettled({
          result: { ok: false, message: "Could not reach OpenAgents login service." }
        })
      }
      return AppMsg.LoginMagicStartSettled({
        result: {
          ok: res["ok"] === true,
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {})
        }
      })
    })
  )
}

export class VerifyAppMagicAuth extends Command.Service<VerifyAppMagicAuth>()(
  "openagents/VerifyAppMagicAuth",
  {
    args: { email: Schema.String, code: Schema.String },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ email, code }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "authMagicVerify",
        { email, code },
        30_000
      )
      if (!res) {
        return AppMsg.LoginAuthSettled({
          result: { ok: false, message: "Could not verify code. Try again." }
        })
      }
      return AppMsg.LoginAuthSettled({
        result: {
          ok: res["ok"] === true,
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {}),
          ...(typeof res["accountId"] === "string" ? { accountId: res["accountId"] } : {}),
          ...(typeof res["email"] === "string" ? { email: res["email"] } : {}),
          ...(typeof res["label"] === "string" ? { label: res["label"] } : {})
        }
      })
    })
  )
}

export class StartAppOAuth extends Command.Service<StartAppOAuth>()(
  "openagents/StartAppOAuth",
  {
    args: { provider: AppOAuthProvider, emailHint: Schema.optional(Schema.String) },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ provider, emailHint }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "authOAuth",
        { provider, ...(emailHint ? { emailHint } : {}) },
        180_000
      )
      if (!res) {
        return AppMsg.LoginAuthSettled({
          result: { ok: false, message: "Sign-in did not finish. Try again." }
        })
      }
      return AppMsg.LoginAuthSettled({
        result: {
          ok: res["ok"] === true,
          ...(res["cancelled"] === true ? { cancelled: true } : {}),
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {}),
          ...(typeof res["accountId"] === "string" ? { accountId: res["accountId"] } : {}),
          ...(typeof res["email"] === "string" ? { email: res["email"] } : {}),
          ...(typeof res["label"] === "string" ? { label: res["label"] } : {})
        }
      })
    })
  )
}


export class HydrateAppConvex extends Command.Service<HydrateAppConvex>()(
  "openagents/HydrateAppConvex",
  {
    args: { accountId: Schema.String },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ accountId }) =>
    Effect.promise<AppMsg>(async () => {
      const loaded = await defaultConvexSync.loadLatestConversation()
      if (!loaded) {
        return AppMsg.ConvexHydrated({
          result: { accountId, conversationId: "", lastEventSeq: 0, conversations: [], messages: [] }
        })
      }
      const bareMessages = toAppMessages(loaded.messages, loaded.conversationId)
      if (loaded.conversationId.length > 0) {
        const knownChildIds = extractKnownSubagentIdsFromMessages(bareMessages)
        postNativeMessage({
          method: "setConversation",
          conversationId: loaded.conversationId,
          ...(knownChildIds.length > 0 ? { knownChildIds } : {})
        })
      }
      return AppMsg.ConvexHydrated({
        result: {
          accountId,
          conversationId: loaded.conversationId,
          lastEventSeq: loaded.lastEventSeq,
          conversations: [...loaded.conversations],
          messages: bareMessages
        }
      })
    })
  )
}

export class LoadAppConversation extends Command.Service<LoadAppConversation>()(
  "openagents/LoadAppConversation",
  {
    args: {
      accountId: Schema.String,
      conversationId: Schema.String,
      gen: Schema.Number
    },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ accountId, conversationId, gen }) =>
    Effect.promise<AppMsg>(async () => {
      const loaded = await defaultConvexSync.loadConversationSnapshot(conversationId)
      if (loaded === null) {
        return AppMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: false, lastEventSeq: 0, messages: [] }
        })
      }
      return AppMsg.ConversationLoaded({
        result: {
          accountId,
          conversationId,
          gen,
          ok: true,
          lastEventSeq: loaded.lastEventSeq,
          messages: toAppMessages(loaded.messages, conversationId)
        }
      })
    })
  )
}

export class SetAppConversation extends Command.Service<SetAppConversation>()(
  "openagents/SetAppConversation",
  {
    args: {
      conversationId: Schema.String,
      knownChildIds: Schema.optional(Schema.Array(Schema.String))
    }
  }
) {
  static readonly layer = this.toLayer(({ conversationId, knownChildIds }) =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({
        method: "setConversation",
        conversationId,
        ...(knownChildIds && knownChildIds.length > 0 ? { knownChildIds: [...knownChildIds] } : {})
      })
    })
  )
}

export class SaveAppUserMessage extends Command.Service<SaveAppUserMessage>()(
  "openagents/SaveAppUserMessage",
  {
    args: {
      conversationId: Schema.String,
      turnId: Schema.String,
      text: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      cwd: Schema.String,
      isFirstMessage: Schema.Boolean,
      model: Schema.optional(Schema.String)
    }
  }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.promise(async () => {
      await defaultConvexSync.saveUserMessage(args)
    })
  )
}

export class ProcessAppImages extends Command.Service<ProcessAppImages>()(
  "openagents/ProcessAppImages",
  {
    args: {
      gen: Schema.Number,
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number
    },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ existingCount, files, gen }) =>
    Effect.promise<AppMsg>(async () => {
      const result = await processImageFiles(files, existingCount)
      return AppMsg.ProcessedImages({
        gen,
        attachments: [...result.attachments],
        error: result.error
      })
    })
  )
}

export class SaveAppAssistantTurn extends Command.Service<SaveAppAssistantTurn>()(
  "openagents/SaveAppAssistantTurn",
  {
    args: {
      conversationId: Schema.String,
      turnId: Schema.String,
      text: Schema.String,
      activity: Schema.Array(ActivityItem),
      errorText: Schema.String,
      ending: Schema.String,
      cwd: Schema.String,
      model: Schema.optional(Schema.String)
    }
  }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.promise(async () => {
      await defaultConvexSync.saveAssistantTurn(args)
    })
  )
}

export class SubmitAppPrompt extends Command.Service<SubmitAppPrompt>()(
  "openagents/SubmitAppPrompt",
  {
    args: {
      conversationId: Schema.optional(Schema.String),
      text: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef))
    },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ attachments, conversationId, fileAttachments, text }) =>
    Effect.promise<AppMsg>(
      () =>
        new Promise((resolve) => {
          const convId = conversationId?.trim() ?? ""
          const ackConv = convId.length > 0 ? { conversationId: convId } : {}
          const sanitizedAttachments =
            attachments && attachments.length > 0 ? sanitizeImageAttachments(attachments) : []
          const validFiles = (fileAttachments ?? []).filter((f) => f.status !== "error")
          const trimmed = text.trim()
          const effectiveText =
            trimmed.length > 0
              ? trimmed
              : sanitizedAttachments.length > 0
                ? defaultImagePrompt(sanitizedAttachments.length)
                : validFiles.length > 0
                  ? "Analyze the attached files."
                  : ""
          if (effectiveText.length === 0) {
            resolve(AppMsg.SubmitAck({ accepted: false, ...ackConv }))
            return
          }
          ensureNativeDispatchers()
          const id = nextAppRequestId("bare")
          pendingAcks.set(id, (accepted) => resolve(AppMsg.SubmitAck({ accepted, ...ackConv })))
          const payload: Record<string, unknown> = {
            id,
            method: "submit",
            ...(convId.length > 0 ? { conversationId: convId } : {}),
            text: effectiveText
          }
          if (sanitizedAttachments.length > 0) {
            payload["attachments"] = sanitizedAttachments.map((att) => ({
              id: att.id,
              name: att.name,
              mimeType: att.mimeType,
              mime_type: att.mimeType,
              data: att.data
            }))
          }
          if (validFiles.length > 0) {
            payload["fileAttachments"] = validFiles.map((f) => ({
              id: f.id,
              name: f.name,
              mimeType: f.mimeType,
              sizeBytes: f.sizeBytes,
              category: f.category,
              ...(f.extractedText !== undefined ? { extractedText: f.extractedText } : {}),
              ...(f.dataBase64 !== undefined ? { dataBase64: f.dataBase64 } : {}),
              status: f.status
            }))
          }
          if (!postNativeMessage(payload)) {
            pendingAcks.delete(id)
            // Never process inference without an authenticated native host.
            resolve(AppMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
  )
}

export class InterruptAppTurn extends Command.Service<InterruptAppTurn>()(
  "openagents/InterruptAppTurn",
  {
    args: {
      conversationId: Schema.optional(Schema.String)
    }
  }
) {
  static readonly layer = this.toLayer(({ conversationId }) =>
    Effect.sync(() => {
      const convId = conversationId?.trim() ?? ""
      postNativeMessage({
        method: "interrupt",
        ...(convId.length > 0 ? { conversationId: convId } : {})
      })
    })
  )
}

export class PickAppCwd extends Command.Service<PickAppCwd>()("openagents/PickAppCwd", {}) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "pickCwd" })
    })
  )
}

export class SetAppCwd extends Command.Service<SetAppCwd>()("openagents/SetAppCwd", {
  args: { path: Schema.String }
}) {
  static readonly layer = this.toLayer(({ path }) =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "setCwd", path })
    })
  )
}

export class CheckAppUpdate extends Command.Service<CheckAppUpdate>()(
  "openagents/CheckAppUpdate",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "checkForUpdate" })
    })
  )
}

export class ApplyAppUpdate extends Command.Service<ApplyAppUpdate>()(
  "openagents/ApplyAppUpdate",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "applyUpdate" })
    })
  )
}

export class ScheduleAppStreamFlush extends Command.Service<ScheduleAppStreamFlush>()(
  "openagents/ScheduleAppStreamFlush",
  {
    args: { gen: Schema.Number, delayMs: Schema.Number, wakeAt: Schema.Number },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ gen, delayMs, wakeAt }) =>
    Effect.sleep(Duration.millis(Math.max(0, delayMs))).pipe(
      Effect.as(AppMsg.IdleFlushElapsed({ gen, at: wakeAt }))
    )
  )
}

export class ScheduleAppFadeSettle extends Command.Service<ScheduleAppFadeSettle>()(
  "openagents/ScheduleAppFadeSettle",
  {
    args: { messageId: Schema.String },
    success: AppMsg
  }
) {
  static readonly layer = this.toLayer(({ messageId }) =>
    Effect.sleep(Duration.millis(STREAM_FADE_SETTLE_MS)).pipe(
      Effect.as(AppMsg.FadeSettled({ messageId }))
    )
  )
}
