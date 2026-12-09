// Firm reason: 6 (Focused @effect/ui external delegate commands extracted from commands.ts #14344).
import { type ParsedTBenchSlashCommand } from "@openagentsinc/shared/composer.ts"
import { Effect, Schema } from "effect"
import { Command } from "effect/ui"
import {
  ensureNativeDispatchers,
  getAppIdeBridge,
  nextAppRequestId,
  pendingAcks,
  postNativeMessage
} from "./bridge.ts"
import { AppMsg } from "./msg.ts"
import {
  parseClaudeDelegatePrefs,
  parseClaudeDelegateStatus
} from "./schemas.ts"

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
      delegateId: Schema.optional(Schema.Literals(["claude", "antigravity"])),
      conversationId: Schema.optional(Schema.String),
      description: Schema.String,
      task: Schema.String,
      worktree: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])),
      model: Schema.optional(Schema.String),
      effort: Schema.optional(Schema.Literals(["low", "medium", "high", "xhigh", "max"])),
      permissionMode: Schema.optional(Schema.Literals(["default", "acceptEdits", "plan", "auto"]))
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
            ...(args.delegateId ? { delegateId: args.delegateId } : {}),
            ...(convId.length > 0 ? { conversationId: convId } : {}),
            description: args.description,
            task: args.task,
            ...(args.worktree !== undefined ? { worktree: args.worktree } : {}),
            ...(args.model ? { model: args.model } : {}),
            ...(args.effort ? { effort: args.effort } : {}),
            ...(args.permissionMode ? { permissionMode: args.permissionMode } : {})
          }
          if (!postNativeMessage(payload)) {
            pendingAcks.delete(id)
            resolve(AppMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
)

export const formatInitialTBenchStatus = (
  parsed: ParsedTBenchSlashCommand
): { readonly statusPhase: string; readonly statusDetail: string } => {
  switch (parsed.subcommand) {
    case "list":
      return {
        statusPhase: "Scanning Terminal-Bench catalog",
        statusDetail: parsed.filter ? `Filter: ${parsed.filter}` : "TB 4.1 & TB 2.0 tasks"
      }
    case "sync":
      return {
        statusPhase: "Syncing Terminal-Bench catalog",
        statusDetail: "~/.openagents/tbench/terminal-bench"
      }
    case "help":
      return {
        statusPhase: "Loading /tbench reference",
        statusDetail: "Agent Q · Terminal-Bench"
      }
    case "status":
      return {
        statusPhase: "Inspecting active Terminal-Bench container",
        statusDetail: "Agent Q · Container Status"
      }
    case "stop":
      return {
        statusPhase: "Stopping Terminal-Bench container",
        statusDetail: "Agent Q · Container Cleanup"
      }
    case "verify":
      return {
        statusPhase: "Running official Terminal-Bench verifier",
        statusDetail: "Clean snapshot verification"
      }
    case "reset":
      return {
        statusPhase: "Resetting Terminal-Bench container",
        statusDetail: parsed.taskQuery || "Fresh /app environment"
      }
    case "load":
      return {
        statusPhase: "Loading Terminal-Bench container",
        statusDetail: parsed.taskQuery || "Container-only mode"
      }
    case "random":
      return {
        statusPhase: "Selecting & loading Terminal-Bench task",
        statusDetail: parsed.filter ? `Random (${parsed.filter})` : "Agent Q · Practice Run"
      }
    case "run":
      return {
        statusPhase: "Loading Terminal-Bench container",
        statusDetail: parsed.taskQuery || "Agent Q · Practice Run"
      }
  }
}

export const runTBenchSlashCmd = Command.make(
  "openagents/RunTBenchSlash",
  {
    args: {
      conversationId: Schema.optional(Schema.String),
      commandText: Schema.String
    }
  },
  (args) =>
    Effect.promise<AppMsg>(
      () =>
        new Promise((resolve) => {
          const convId = args.conversationId?.trim() ?? ""
          const ackConv = convId.length > 0 ? { conversationId: convId } : {}
          ensureNativeDispatchers()
          const id = nextAppRequestId("tbench")
          pendingAcks.set(id, (accepted) => resolve(AppMsg.SubmitAck({ accepted, ...ackConv })))
          const payload: Record<string, unknown> = {
            id,
            method: "tbenchCommand",
            ...(convId.length > 0 ? { conversationId: convId } : {}),
            commandText: args.commandText
          }
          if (!postNativeMessage(payload)) {
            pendingAcks.delete(id)
            resolve(AppMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
)
