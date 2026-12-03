import { Command } from "effect/ui"
import { Duration, Effect, Schema } from "effect"
import {
  ActivityItem,
  defaultImagePrompt,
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
  BareProjectItem,
  BareTeamInvitationItem,
  BareTeamItem,
  callBareCloudApi,
  parseBareInvitationItem,
  parseBareProjectItem,
  parseBareProjectWorkspace,
  parseBareTeamItem,
  parseBareTeamMemberItem
} from "../components/BareTeamsProjects.ts"
import {
  asString,
  type BareModelOption,
  BareOAuthProvider,
  parseBareBackgroundJobDetail,
  parseBareCreditsPayload,
  parseBareSubagentDetail,
  parseClaudeDelegatePrefs,
  parseClaudeDelegateStatus,
  parseErgoEndpointStatus,
  parseFireworksEndpointStatus,
  parseSubqEndpointStatus
} from "./schemas.ts"
import {
  mergeBareMessageClientMetadata,
  parseLocalModelSnapshot,
  toBareMessages
} from "./helpers.ts"
import { BareMsg } from "./msg.ts"
import {
  defaultConvexSync,
  ensureNativeDispatchers,
  getBareIdeBridge,
  invokeNativeRpc,
  isElectronLocalModelHost,
  nextBareRequestId,
  pendingAcks,
  postNativeMessage
} from "./bridge.ts"

export { mergeBareMessageClientMetadata, toBareMessages }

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

export const fetchBareSubagentDetailCmd = Command.make(
  "openagents/FetchBareSubagentDetail",
  { args: { subagentId: Schema.String } },
  ({ subagentId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "getSubagentDetail",
        { subagentId },
        15_000
      )
      const parsed = res?.["ok"] === true ? parseBareSubagentDetail(res["subagent"]) : null
      return BareMsg.SubagentDetailLoaded({ subagent: parsed })
    })
)

export const stopBareSubagentCmd = Command.make(
  "openagents/StopBareSubagent",
  { args: { subagentId: Schema.String } },
  ({ subagentId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "stopSubagent",
        { subagentId },
        15_000
      )
      return BareMsg.StopSubagentSettled({ id: subagentId, ok: res?.["ok"] === true })
    })
)

export const sendBareSubagentMessageCmd = Command.make(
  "openagents/SendBareSubagentMessage",
  { args: { subagentId: Schema.String, text: Schema.String } },
  ({ subagentId, text }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "sendSubagentMessage",
        { subagentId, text },
        15_000
      )
      return BareMsg.SubagentMessageSettled({ id: subagentId, ok: res?.["ok"] === true })
    })
)

export const fetchBareJobDetailCmd = Command.make(
  "openagents/FetchBareJobDetail",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "getJobDetail",
        { jobId },
        15_000
      )
      const parsed = res?.["ok"] === true ? parseBareBackgroundJobDetail(res["job"]) : null
      return BareMsg.JobDetailLoaded({ job: parsed, requestedId: jobId })
    })
)

export const stopBareJobCmd = Command.make(
  "openagents/StopBareJob",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "stopJob",
        { jobId },
        15_000
      )
      return BareMsg.StopJobSettled({ id: jobId, ok: res?.["ok"] === true })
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
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.ErgoActionSettled({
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
        const models: Array<BareModelOption> = []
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
        return BareMsg.ErgoActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.ErgoActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const probeErgoEndpointCmd = Command.make("openagents/ProbeErgoEndpoint", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.ErgoActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("ergoGetStatus")
      const status = parseErgoEndpointStatus(res?.["ergoStatus"])
      return BareMsg.ErgoActionSettled({
        ok: res?.["ok"] !== false,
        status,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.ErgoActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const parseBareModelOptionsArray = (raw: unknown): Array<BareModelOption> => {
  const rawModels = Array.isArray(raw) ? raw : []
  const models: Array<BareModelOption> = []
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
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.SubqActionSettled({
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
        const models = parseBareModelOptionsArray(res?.["models"])
        return BareMsg.SubqActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          error: status?.error ?? null,
          clearDraft: true
        })
      } catch (err) {
        return BareMsg.SubqActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const probeSubqEndpointCmd = Command.make("openagents/ProbeSubqEndpoint", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.SubqActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("subqGetStatus")
      const status = parseSubqEndpointStatus(res?.["subqStatus"])
      return BareMsg.SubqActionSettled({
        ok: res?.["ok"] !== false,
        status,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.SubqActionSettled({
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
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.FireworksActionSettled({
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
        const models = parseBareModelOptionsArray(res?.["models"])
        return BareMsg.FireworksActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          clearDraft: Boolean(status?.hasApiKey),
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.FireworksActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const clearFireworksApiKeyCmd = Command.make("openagents/ClearFireworksApiKey", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("fireworksClearApiKey")
      const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
      const models = parseBareModelOptionsArray(res?.["models"])
      return BareMsg.FireworksActionSettled({
        ok: res?.["ok"] !== false,
        status,
        ...(models.length > 0 ? { models } : {}),
        clearDraft: true,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const probeFireworksEndpointCmd = Command.make("openagents/ProbeFireworksEndpoint", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("fireworksGetStatus")
      const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
      const models = parseBareModelOptionsArray(res?.["models"])
      return BareMsg.FireworksActionSettled({
        ok: res?.["ok"] !== false,
        status,
        ...(models.length > 0 ? { models } : {}),
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.FireworksActionSettled({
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
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeSetConfig", params)
        const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
        const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
        return BareMsg.ClaudeDelegateActionSettled({
          ok: res?.["ok"] !== false,
          status,
          prefs,
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.ClaudeDelegateActionSettled({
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
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.ClaudeDelegateActionSettled({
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
        return BareMsg.ClaudeDelegateActionSettled({
          ok: res?.["ok"] !== false,
          status,
          prefs,
          clearApiKeyDraft: Boolean(status?.hasApiKey),
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.ClaudeDelegateActionSettled({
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
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeClearApiKey")
        const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
        const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
        return BareMsg.ClaudeDelegateActionSettled({
          ok: res?.["ok"] !== false,
          status,
          prefs,
          clearApiKeyDraft: true,
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.ClaudeDelegateActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const testClaudeDelegateCmd = Command.make("openagents/TestClaudeDelegate", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.ClaudeDelegateActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("delegateClaudeTest")
      const status = parseClaudeDelegateStatus(res?.["claudeDelegateStatus"])
      const prefs = parseClaudeDelegatePrefs(res?.["prefs"])
      return BareMsg.ClaudeDelegateActionSettled({
        ok: res?.["ok"] === true,
        status,
        prefs,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.ClaudeDelegateActionSettled({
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
    Effect.promise<BareMsg>(
      () =>
        new Promise((resolve) => {
          const convId = args.conversationId?.trim() ?? ""
          const ackConv = convId.length > 0 ? { conversationId: convId } : {}
          ensureNativeDispatchers()
          const id = nextBareRequestId("delegate")
          pendingAcks.set(id, (accepted) => resolve(BareMsg.SubmitAck({ accepted, ...ackConv })))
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
            resolve(BareMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
)

export const fetchLocalModelStateCmd = Command.make("openagents/FetchLocalModelState", {}, () =>
  Effect.promise<BareMsg>(async () => {
    if (!isElectronLocalModelHost()) {
      return BareMsg.LocalModelActionSettled({ ok: true, snapshot: null, error: null })
    }
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.LocalModelActionSettled({ ok: true, snapshot: null, error: null })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("localModelGetState")
      const direct = parseLocalModelSnapshot(res)
      if (direct) {
        return BareMsg.LocalModelActionSettled({ ok: true, snapshot: direct, error: null })
      }
      const ideRes = await bridge.invokeIde<Record<string, unknown>>("ideGetState")
      const fromIde = parseLocalModelSnapshot(ideRes?.["localModel"])
      return BareMsg.LocalModelActionSettled({ ok: true, snapshot: fromIde, error: null })
    } catch (err) {
      return BareMsg.LocalModelActionSettled({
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
    Effect.promise<BareMsg>(async () => {
      if (!isElectronLocalModelHost()) {
        return BareMsg.LocalModelActionSettled({ ok: false, snapshot: null, error: null })
      }
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.LocalModelActionSettled({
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
        return BareMsg.LocalModelActionSettled({
          ok: ok || canceled,
          snapshot,
          error,
          ...(clearHfDraft && ok ? { clearHfDraft: true } : {})
        })
      } catch (err) {
        return BareMsg.LocalModelActionSettled({
          ok: false,
          snapshot: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const fetchBareCreditsCmd = Command.make(
  "openagents/FetchBareCredits",
  { args: { autoClaim: Schema.Boolean } },
  ({ autoClaim }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("creditsStatus", {}, 15_000)
      const parsed = parseBareCreditsPayload(res)
      return BareMsg.CreditsStatusLoaded({ credits: parsed, autoClaim })
    })
)

export const claimBareCreditsCmd = Command.make(
  "openagents/ClaimBareCredits",
  {},
  () =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("creditsClaim", {}, 20_000)
      if (!res) {
        return BareMsg.CreditsClaimSettled({
          ok: false,
          error: "Could not reach OpenAgents credits service. Try again.",
          credits: null
        })
      }
      const credits = parseBareCreditsPayload(res)
      const ok = res["ok"] === true
      const error =
        !ok && typeof res["error"] === "string" && res["error"].trim().length > 0
          ? res["error"].trim()
          : !ok && typeof res["message"] === "string" && res["message"].trim().length > 0
            ? res["message"].trim()
            : !ok
              ? `Unable to claim $${STARTER_CREDIT_DOLLARS} starter credits.`
              : null
      return BareMsg.CreditsClaimSettled({ ok, error, credits })
    })
)

export const connectBareGitHubCmd = Command.make(
  "openagents/ConnectBareGitHub",
  {},
  () =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("connectGitHub", {}, 20_000)
      if (!res || res["ok"] !== true) {
        return BareMsg.CreditsGitHubConnectSettled({
          ok: false,
          message:
            typeof res?.["message"] === "string" && res["message"].trim().length > 0
              ? res["message"].trim()
              : "Could not start GitHub connection. Try again or visit openagents.com/claim."
        })
      }
      return BareMsg.CreditsGitHubConnectSettled({
        ok: true,
        message: "Finish connecting GitHub in your browser, then return here."
      })
    })
)

export const ACTIVE_TEAM_STORAGE_KEY = "oa_bare_active_team_id"

export const readStoredBareTeamId = (): string | null => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null
    const raw = window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY)
    return raw && raw.trim().length > 0 ? raw.trim() : null
  } catch {
    return null
  }
}

export const persistBareTeamId = (teamId: string | null): void => {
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

export const fetchBareTeamsProjectsCmd = Command.make(
  "openagents/FetchBareTeamsProjects",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      initialAutoPick: Schema.Boolean
    }
  },
  ({ initialAutoPick, teamId }) =>
    Effect.promise<BareMsg>(async () => {
      const [teamsRes, envsRes] = await Promise.all([
        callBareCloudApi(invokeNativeRpc, "GET", "/api/teams"),
        callBareCloudApi(invokeNativeRpc, "GET", "/api/environments")
      ])
      if (!teamsRes.ok) {
        return BareMsg.TpWorkspaceDataLoaded({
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
        .map(parseBareTeamItem)
        .filter((t): t is BareTeamItem => t !== null)
      const rawInvites = Array.isArray(teamsRes.data?.["pendingInvitations"])
        ? (teamsRes.data?.["pendingInvitations"] as ReadonlyArray<unknown>)
        : []
      const pendingInvitations = rawInvites
        .map(parseBareInvitationItem)
        .filter((i): i is BareTeamInvitationItem => i !== null)
      const rawCachedRepos = Array.isArray(envsRes.data?.["cachedRepos"])
        ? (envsRes.data?.["cachedRepos"] as ReadonlyArray<unknown>)
        : []
      const cachedRepos = rawCachedRepos.filter(
        (r): r is string => typeof r === "string" && r.trim().length > 0
      )

      const activeTeams = teams.filter((t) => t.status !== "archived")
      let resolvedTeamId = teamId
      if (initialAutoPick) {
        const stored = readStoredBareTeamId()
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
      const projRes = await callBareCloudApi(invokeNativeRpc, "GET", projQuery)
      const rawProjects = Array.isArray(projRes.data?.["projects"])
        ? (projRes.data?.["projects"] as ReadonlyArray<unknown>)
        : []
      const projects = rawProjects
        .map(parseBareProjectItem)
        .filter((p): p is BareProjectItem => p !== null)

      return BareMsg.TpWorkspaceDataLoaded({
        teams,
        pendingInvitations,
        projects,
        cachedRepos,
        activeTeamId: resolvedTeamId,
        error: projRes.ok ? null : projRes.error
      })
    })
)

export const fetchBareTeamDetailsCmd = Command.make(
  "openagents/FetchBareTeamDetails",
  { args: { teamId: Schema.String } },
  ({ teamId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "GET",
        `/api/teams/${encodeURIComponent(teamId)}`
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpTeamDetailsLoaded({ details: null, error: res.error })
      }
      const rawMembers = Array.isArray(res.data["members"])
        ? (res.data["members"] as ReadonlyArray<unknown>)
        : []
      const rawInvites = Array.isArray(res.data["invitations"])
        ? (res.data["invitations"] as ReadonlyArray<unknown>)
        : []
      return BareMsg.TpTeamDetailsLoaded({
        details: {
          teamId,
          members: rawMembers
            .map(parseBareTeamMemberItem)
            .filter((m): m is NonNullable<ReturnType<typeof parseBareTeamMemberItem>> => m !== null),
          invitations: rawInvites
            .map(parseBareInvitationItem)
            .filter((i): i is BareTeamInvitationItem => i !== null)
        },
        error: null
      })
    })
)

export const fetchBareProjectWorkspaceCmd = Command.make(
  "openagents/FetchBareProjectWorkspace",
  { args: { projectId: Schema.String } },
  ({ projectId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "GET",
        `/api/projects/${encodeURIComponent(projectId)}/workspace`
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpProjectWorkspaceLoaded({ workspace: null, error: res.error })
      }
      const workspace = parseBareProjectWorkspace(res.data)
      return BareMsg.TpProjectWorkspaceLoaded({
        workspace,
        error: workspace ? null : "Could not load project workspace."
      })
    })
)

export const runBareTeamMutationCmd = Command.make(
  "openagents/RunBareTeamMutation",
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
    Effect.promise<BareMsg>(async () => {
      const body =
        bodyJson.length > 0 ? (JSON.parse(bodyJson) as Record<string, unknown>) : undefined
      const res = await callBareCloudApi(invokeNativeRpc, method, path, body)
      if (!res.ok) {
        return BareMsg.TpTeamMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Team action failed."
        })
      }
      const createdTeam = parseBareTeamItem(res.data?.["team"])
      return BareMsg.TpTeamMutationSettled({
        ok: true,
        notice: successNotice,
        error: null,
        ...(selectCreatedTeam && createdTeam ? { selectTeamId: createdTeam.id } : {}),
        ...(reloadTeamId ? { reloadTeamId } : {})
      })
    })
)

export const runBareProjectMutationCmd = Command.make(
  "openagents/RunBareProjectMutation",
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
    Effect.promise<BareMsg>(async () => {
      const body =
        bodyJson.length > 0 ? (JSON.parse(bodyJson) as Record<string, unknown>) : undefined
      const res = await callBareCloudApi(invokeNativeRpc, method, path, body)
      if (!res.ok) {
        return BareMsg.TpProjectMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Project action failed."
        })
      }
      const savedProject = parseBareProjectItem(res.data?.["project"])
      return BareMsg.TpProjectMutationSettled({
        ok: true,
        notice: successNotice,
        error: null,
        ...(openReturnedProject && savedProject ? { openProjectId: savedProject.id } : {}),
        ...(closedProject ? { closedProject: true } : {})
      })
    })
)

export const sendBareCoordinatorMessageCmd = Command.make(
  "openagents/SendBareCoordinatorMessage",
  { args: { projectId: Schema.String, text: Schema.String } },
  ({ projectId, text }) =>
    Effect.promise<BareMsg>(async () => {
      const body: CoordinatorMessageRequest = { text }
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/coordinator/message`,
        body
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpCoordinatorMessageSettled({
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
      return BareMsg.TpCoordinatorMessageSettled({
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

export const spawnBareProjectThreadCmd = Command.make(
  "openagents/SpawnBareProjectThread",
  { args: { projectId: Schema.String, title: Schema.String, prompt: Schema.String } },
  ({ projectId, prompt, title }) =>
    Effect.promise<BareMsg>(async () => {
      const body: SpawnProjectThreadRequest = {
        title: title.trim() || prompt.trim().slice(0, 64) || "Project thread",
        prompt: prompt.trim() || title.trim()
      }
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/threads`,
        body
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpSpawnedThreadSettled({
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
      return BareMsg.TpSpawnedThreadSettled({
        ok: true,
        ...(convId.length > 0 ? { conversationId: convId } : {}),
        error: null
      })
    })
)

export class StartBareMagicAuth extends Command.Service<StartBareMagicAuth>()(
  "openagents/StartBareMagicAuth",
  {
    args: { email: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ email }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("authMagicStart", { email }, 30_000)
      if (!res) {
        return BareMsg.LoginMagicStartSettled({
          result: { ok: false, message: "Could not reach OpenAgents login service." }
        })
      }
      return BareMsg.LoginMagicStartSettled({
        result: {
          ok: res["ok"] === true,
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {})
        }
      })
    })
  )
}

export class VerifyBareMagicAuth extends Command.Service<VerifyBareMagicAuth>()(
  "openagents/VerifyBareMagicAuth",
  {
    args: { email: Schema.String, code: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ email, code }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "authMagicVerify",
        { email, code },
        30_000
      )
      if (!res) {
        return BareMsg.LoginAuthSettled({
          result: { ok: false, message: "Could not verify code. Try again." }
        })
      }
      return BareMsg.LoginAuthSettled({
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

export class StartBareOAuth extends Command.Service<StartBareOAuth>()(
  "openagents/StartBareOAuth",
  {
    args: { provider: BareOAuthProvider, emailHint: Schema.optional(Schema.String) },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ provider, emailHint }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "authOAuth",
        { provider, ...(emailHint ? { emailHint } : {}) },
        180_000
      )
      if (!res) {
        return BareMsg.LoginAuthSettled({
          result: { ok: false, message: "Sign-in did not finish. Try again." }
        })
      }
      return BareMsg.LoginAuthSettled({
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


export class HydrateBareConvex extends Command.Service<HydrateBareConvex>()(
  "openagents/HydrateBareConvex",
  {
    args: { accountId: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ accountId }) =>
    Effect.promise<BareMsg>(async () => {
      const loaded = await defaultConvexSync.loadLatestConversation()
      if (!loaded) {
        return BareMsg.ConvexHydrated({
          result: { accountId, conversationId: "", lastEventSeq: 0, conversations: [], messages: [] }
        })
      }
      const bareMessages = toBareMessages(loaded.messages, loaded.conversationId)
      if (loaded.conversationId.length > 0) {
        const knownChildIds = extractKnownSubagentIdsFromMessages(bareMessages)
        postNativeMessage({
          method: "setConversation",
          conversationId: loaded.conversationId,
          ...(knownChildIds.length > 0 ? { knownChildIds } : {})
        })
      }
      return BareMsg.ConvexHydrated({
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

export class LoadBareConversation extends Command.Service<LoadBareConversation>()(
  "openagents/LoadBareConversation",
  {
    args: {
      accountId: Schema.String,
      conversationId: Schema.String,
      gen: Schema.Number
    },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ accountId, conversationId, gen }) =>
    Effect.promise<BareMsg>(async () => {
      const loaded = await defaultConvexSync.loadConversationSnapshot(conversationId)
      if (loaded === null) {
        return BareMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: false, lastEventSeq: 0, messages: [] }
        })
      }
      return BareMsg.ConversationLoaded({
        result: {
          accountId,
          conversationId,
          gen,
          ok: true,
          lastEventSeq: loaded.lastEventSeq,
          messages: toBareMessages(loaded.messages, conversationId)
        }
      })
    })
  )
}

export class SetBareConversation extends Command.Service<SetBareConversation>()(
  "openagents/SetBareConversation",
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

export class SaveBareUserMessage extends Command.Service<SaveBareUserMessage>()(
  "openagents/SaveBareUserMessage",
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

export class ProcessBareImages extends Command.Service<ProcessBareImages>()(
  "openagents/ProcessBareImages",
  {
    args: {
      gen: Schema.Number,
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number
    },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ existingCount, files, gen }) =>
    Effect.promise<BareMsg>(async () => {
      const result = await processImageFiles(files, existingCount)
      return BareMsg.ProcessedImages({
        gen,
        attachments: [...result.attachments],
        error: result.error
      })
    })
  )
}

export class SaveBareAssistantTurn extends Command.Service<SaveBareAssistantTurn>()(
  "openagents/SaveBareAssistantTurn",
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

export class SubmitBarePrompt extends Command.Service<SubmitBarePrompt>()(
  "openagents/SubmitBarePrompt",
  {
    args: {
      conversationId: Schema.optional(Schema.String),
      text: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment))
    },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ attachments, conversationId, text }) =>
    Effect.promise<BareMsg>(
      () =>
        new Promise((resolve) => {
          const convId = conversationId?.trim() ?? ""
          const ackConv = convId.length > 0 ? { conversationId: convId } : {}
          const sanitizedAttachments =
            attachments && attachments.length > 0 ? sanitizeImageAttachments(attachments) : []
          const trimmed = text.trim()
          const effectiveText =
            trimmed.length > 0
              ? trimmed
              : sanitizedAttachments.length > 0
                ? defaultImagePrompt(sanitizedAttachments.length)
                : ""
          if (effectiveText.length === 0) {
            resolve(BareMsg.SubmitAck({ accepted: false, ...ackConv }))
            return
          }
          ensureNativeDispatchers()
          const id = nextBareRequestId("bare")
          pendingAcks.set(id, (accepted) => resolve(BareMsg.SubmitAck({ accepted, ...ackConv })))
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
          if (!postNativeMessage(payload)) {
            pendingAcks.delete(id)
            // Never process inference without an authenticated native host.
            resolve(BareMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
  )
}

export class InterruptBareTurn extends Command.Service<InterruptBareTurn>()(
  "openagents/InterruptBareTurn",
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

export class PickBareCwd extends Command.Service<PickBareCwd>()("openagents/PickBareCwd", {}) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "pickCwd" })
    })
  )
}

export class SetBareCwd extends Command.Service<SetBareCwd>()("openagents/SetBareCwd", {
  args: { path: Schema.String }
}) {
  static readonly layer = this.toLayer(({ path }) =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "setCwd", path })
    })
  )
}

export class CheckBareUpdate extends Command.Service<CheckBareUpdate>()(
  "openagents/CheckBareUpdate",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "checkForUpdate" })
    })
  )
}

export class ApplyBareUpdate extends Command.Service<ApplyBareUpdate>()(
  "openagents/ApplyBareUpdate",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "applyUpdate" })
    })
  )
}

export class ScheduleBareStreamFlush extends Command.Service<ScheduleBareStreamFlush>()(
  "openagents/ScheduleBareStreamFlush",
  {
    args: { gen: Schema.Number, delayMs: Schema.Number, wakeAt: Schema.Number },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ gen, delayMs, wakeAt }) =>
    Effect.sleep(Duration.millis(Math.max(0, delayMs))).pipe(
      Effect.as(BareMsg.IdleFlushElapsed({ gen, at: wakeAt }))
    )
  )
}

export class ScheduleBareFadeSettle extends Command.Service<ScheduleBareFadeSettle>()(
  "openagents/ScheduleBareFadeSettle",
  {
    args: { messageId: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ messageId }) =>
    Effect.sleep(Duration.millis(STREAM_FADE_SETTLE_MS)).pipe(
      Effect.as(BareMsg.FadeSettled({ messageId }))
    )
  )
}
