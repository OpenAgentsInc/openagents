// Firm reason: 6 (OpenCode Effect plugin exposing all 7 OpenAgents RSI tools under dedicated 'rsi' dynamic namespace to every Local | Cloud | Desktop OpenAgentsEngine session, #14619).
import { Plugin, Tool } from "../engine/pluginContract.ts"
import { redactChatControlSecrets } from "@openagentsinc/shared/chat-control-tools.ts"
import { Duration, Effect, Option, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { type DynamicToolRegistry, RSI_DYNAMIC_NAMESPACE } from "../dynamicTools.ts"

export const RSI_OPENCODE_TOOL_NAMES = [
  "rsi_onboard",
  "rsi_start",
  "rsi_run_shift",
  "rsi_status",
  "rsi_pause",
  "rsi_resume",
  "rsi_set_cap"
] as const

export type RsiOpenCodeToolName = (typeof RSI_OPENCODE_TOOL_NAMES)[number]

export const RSI_NAMESPACE_DESCRIPTION =
  "Built-in OpenAgents RSI (`/rsi`) recursive self-improvement tools: synthesize sealed Dev/Confirm/Vault benchmarks (`T1-T6`) and run Day-Zero calibration (`rsi_onboard`), start/pause/resume autonomous hillclimbing shifts (`rsi_start`, `rsi_run_shift`, `rsi_pause`, `rsi_resume`), inspect Baseline -> Champion status (`rsi_status`), and configure monthly Cloud USD Credit caps (`rsi_set_cap`)."

export interface RsiActionDispatchParams {
  readonly action: string
  readonly scope?: string | undefined
  readonly scopeId?: string | undefined
  readonly input: Record<string, unknown>
}

export interface RsiOpenCodePluginOptions {
  readonly getApiOrigin?: (() => string) | undefined
  readonly getAuthHeader?: (() => string | null) | undefined
  readonly refreshAuthHeader?:
    | ((opts: { readonly force: boolean }) => Promise<string | null> | string | null)
    | undefined
  readonly resolveCwd?: ((sessionID?: string) => string) | undefined
  readonly resolveConversationId?: ((sessionId: string) => string | null) | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly invokeAction?:
    | ((
        params: RsiActionDispatchParams
      ) => Promise<Record<string, unknown>> | Record<string, unknown>)
    | undefined
  readonly dynamicToolRegistry?: DynamicToolRegistry | undefined
}

const TEMPLATE_SHORTHAND_MAP: Readonly<Record<string, string>> = {
  t1: "T1_repo_performance",
  t2: "T2_pr_replay_harbor",
  t3: "T3_support_ops",
  t4: "T4_company_operator",
  t5: "T5_browser_workflow",
  t6: "T6_custom_scorer"
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const pickStr = (
  obj: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): string | undefined => {
  for (const k of keys) {
    const val = obj[k]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return undefined
}

const pickNum = (
  obj: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): number | undefined => {
  for (const k of keys) {
    const val = obj[k]
    if (typeof val === "number" && Number.isFinite(val)) return val
  }
  return undefined
}

const resolveCapMicros = (obj: Readonly<Record<string, unknown>>): number | undefined => {
  const micros = pickNum(obj, "monthly_cap_usd_micros", "monthlyCapUsdMicros")
  if (micros !== undefined && micros > 0) return Math.round(micros)
  const usd = pickNum(obj, "monthly_cap_usd", "monthlyCapUsd", "usd", "capUsd")
  if (usd !== undefined && usd > 0) return Math.round(usd * 1_000_000)
  return undefined
}

const parseJsonObject = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : { raw }
  } catch {
    return { raw }
  }
}

const extractRpcErrorMessage = (body: Record<string, unknown>, status: number): string => {
  const errObj = body["error"]
  if (isRecord(errObj) && typeof errObj["message"] === "string") return errObj["message"]
  if (typeof errObj === "string") return errObj
  if (typeof body["message"] === "string") return body["message"]
  return `HTTP ${status}`
}

const buildRsiActionDispatch = (
  toolName: RsiOpenCodeToolName,
  rawArgs: Readonly<Record<string, unknown>>,
  defaultConversationId?: string | null | undefined
): Effect.Effect<RsiActionDispatchParams, Tool.Error> =>
  Effect.gen(function* () {
    const scope = pickStr(rawArgs, "scope")
    const scopeId = pickStr(rawArgs, "scope_id", "scopeId")
    const convId =
      pickStr(rawArgs, "conversation_id", "conversationId") ??
      (defaultConversationId && defaultConversationId.trim().length > 0
        ? defaultConversationId.trim()
        : undefined)

    const requireLoop = (): Effect.Effect<string, Tool.Error> => {
      const id = pickStr(rawArgs, "loop_id", "loopId", "slug")
      return id
        ? Effect.succeed(id)
        : Effect.fail(new Tool.Error({ message: `${toolName}: loop_id is required` }))
    }

    switch (toolName) {
      case "rsi_onboard": {
        const goal = pickStr(rawArgs, "goal_statement", "goalStatement", "goal")
        const slug = pickStr(rawArgs, "slug")
        const title = pickStr(rawArgs, "title", "targetTitle", "target_title")
        const rawTpl = pickStr(rawArgs, "template")
        const template = rawTpl ? (TEMPLATE_SHORTHAND_MAP[rawTpl.toLowerCase()] ?? rawTpl) : undefined
        const capMicros = resolveCapMicros(rawArgs)
        const workspaceDir = pickStr(rawArgs, "workspace_dir", "workspaceDir")
        const projectId = pickStr(rawArgs, "project_id", "projectId")
        const benchmarkId = pickStr(rawArgs, "benchmark_id", "benchmarkId")
        return {
          action: "openagents.rsi_chat.onboard",
          scope,
          scopeId,
          input: {
            ...rawArgs,
            ...(goal ? { goalStatement: goal } : {}),
            ...(slug ? { slug } : {}),
            ...(title ? { title } : {}),
            ...(template ? { template } : {}),
            ...(capMicros !== undefined ? { monthlyCapUsdMicros: capMicros } : {}),
            ...(workspaceDir ? { workspaceDir } : {}),
            ...(convId ? { conversationId: convId } : {}),
            ...(projectId ? { projectId } : {}),
            ...(benchmarkId ? { benchmarkId } : {})
          }
        }
      }
      case "rsi_start": {
        const loopId = yield* requireLoop()
        const capMicros = resolveCapMicros(rawArgs)
        const rrule = pickStr(rawArgs, "rrule")
        return {
          action: "openagents.rsi_chat.start",
          scope,
          scopeId,
          input: {
            loopId,
            ...(capMicros !== undefined ? { monthlyCapUsdMicros: capMicros } : {}),
            ...(rrule ? { rrule } : {}),
            ...(convId ? { conversationId: convId } : {})
          }
        }
      }
      case "rsi_run_shift": {
        const loopId = yield* requireLoop()
        const workspaceDir = pickStr(rawArgs, "workspace_dir", "workspaceDir")
        const timeoutMs = pickNum(rawArgs, "timeout_ms", "timeoutMs")
        return {
          action: "openagents.rsi.run_shift",
          scope,
          scopeId,
          input: {
            ...rawArgs,
            loop_id: loopId,
            ...(workspaceDir ? { workspace_dir: workspaceDir } : {}),
            ...(convId ? { conversation_id: convId } : {}),
            ...(timeoutMs !== undefined ? { timeout_ms: Math.trunc(timeoutMs) } : {})
          }
        }
      }
      case "rsi_status": {
        const loopId = pickStr(rawArgs, "loop_id", "loopId", "slug")
        return {
          action: "openagents.rsi_chat.status",
          scope,
          scopeId,
          input: { ...(loopId ? { loopId } : {}) }
        }
      }
      case "rsi_pause": {
        const loopId = yield* requireLoop()
        return {
          action: "openagents.rsi_chat.pause",
          scope,
          scopeId,
          input: { loopId }
        }
      }
      case "rsi_resume": {
        const loopId = yield* requireLoop()
        return {
          action: "openagents.rsi_chat.resume",
          scope,
          scopeId,
          input: {
            loopId,
            ...(convId ? { conversationId: convId } : {})
          }
        }
      }
      case "rsi_set_cap": {
        const loopId = yield* requireLoop()
        const capMicros = resolveCapMicros(rawArgs)
        if (capMicros === undefined) {
          return yield* new Tool.Error({
            message: "rsi_set_cap: monthly_cap_usd or monthly_cap_usd_micros is required"
          })
        }
        const floorMicros = pickNum(rawArgs, "reserve_floor_usd_micros", "reserveFloorUsdMicros")
        const autoResume =
          typeof rawArgs["auto_resume"] === "boolean"
            ? rawArgs["auto_resume"]
            : typeof rawArgs["autoResume"] === "boolean"
              ? rawArgs["autoResume"]
              : undefined
        return {
          action: "openagents.rsi_chat.set_cap",
          scope,
          scopeId,
          input: {
            loopId,
            monthlyCapUsdMicros: capMicros,
            ...(floorMicros !== undefined ? { reserveFloorUsdMicros: Math.round(floorMicros) } : {}),
            ...(autoResume !== undefined ? { autoResume } : {})
          }
        }
      }
    }
  })

const executeRsiTool = (
  options: RsiOpenCodePluginOptions,
  toolName: RsiOpenCodeToolName,
  rawInput: Record<string, unknown>,
  sessionId?: string | undefined
): Effect.Effect<{ readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }> }, Tool.Error> =>
  Effect.gen(function* () {
    const convId = sessionId ? options.resolveConversationId?.(sessionId) : null
    const dispatched = yield* buildRsiActionDispatch(toolName, rawInput, convId)

    if (options.invokeAction) {
      const customResult = yield* Effect.tryPromise({
        try: async () => await options.invokeAction!(dispatched),
        catch: (err) => new Tool.Error({ message: err instanceof Error ? err.message : String(err) })
      })
      const safe = redactChatControlSecrets(customResult)
      return { content: [{ type: "text" as const, text: JSON.stringify(safe, null, 2) }] }
    }

    const origin = (options.getApiOrigin?.() || "https://openagents.com").trim().replace(/\/+$/, "")
    let authHeader = (options.getAuthHeader?.() ?? "").trim()
    if (!authHeader && options.refreshAuthHeader) {
      const refreshed = yield* Effect.tryPromise({
        try: async () => await options.refreshAuthHeader!({ force: false }),
        catch: () => null
      }).pipe(Effect.orElseSucceed(() => null))
      if (typeof refreshed === "string" && refreshed.trim().length > 0) {
        authHeader = refreshed.trim()
      }
    }

    const timeoutMs = Math.max(1_000, options.timeoutMs ?? 60_000)
    const bodyJson = JSON.stringify({
      action: dispatched.action,
      ...(dispatched.scope ? { scope: dispatched.scope } : {}),
      ...(dispatched.scopeId ? { scope_id: dispatched.scopeId } : {}),
      input: dispatched.input,
      options: { version: 1 }
    })

    const httpEffect = Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      let req = HttpClientRequest.post(`${origin}/api/v1/invoke`)
      req = HttpClientRequest.setHeader(req, "accept", "application/json")
      if (authHeader.length > 0) {
        req = HttpClientRequest.setHeader(req, "authorization", authHeader)
      }
      req = HttpClientRequest.bodyText(req, bodyJson, "application/json")
      const res = yield* http.execute(req).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError((err) => new Tool.Error({ message: String(err) }))
      )
      const text = yield* res.text.pipe(
        Effect.mapError((err) => new Tool.Error({ message: String(err) }))
      )
      const parsed = parseJsonObject(text)
      if (res.status < 200 || res.status >= 300) {
        return yield* new Tool.Error({
          message: `${toolName} failed (${res.status}): ${extractRpcErrorMessage(parsed, res.status)}`
        })
      }
      const unwrapped = isRecord(parsed["result"]) ? parsed["result"] : parsed
      return redactChatControlSecrets(unwrapped)
    }).pipe(
      options.fetchImpl
        ? Effect.provideService(FetchHttpClient.Fetch, options.fetchImpl)
        : (eff) => eff,
      Effect.provide(FetchHttpClient.layer),
      Effect.timeoutOption(Duration.millis(timeoutMs))
    )

    const timed = yield* httpEffect
    if (Option.isNone(timed)) {
      return yield* new Tool.Error({ message: `${toolName} timed out after ${timeoutMs}ms` })
    }
    return { content: [{ type: "text" as const, text: JSON.stringify(timed.value, null, 2) }] }
  })

/**
 * OpenCode Effect plugin registering all 7 OpenAgents RSI tools under the dedicated `'rsi'`
 * dynamic namespace so Turn-1 `get_dynamic_tools` discovery finds `'rsi'` immediately.
 */
export const createRsiOpenCodePlugin = (
  options: RsiOpenCodePluginOptions = {}
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.rsi-tools",
    effect: (ctx) =>
      Effect.gen(function* () {
        yield* ctx.tool.transform((editor) => {
          editor.namespace({
            name: RSI_DYNAMIC_NAMESPACE,
            description: RSI_NAMESPACE_DESCRIPTION
          })
          const makeTool = (
            name: RsiOpenCodeToolName,
            description: string,
            input: Schema.Top
          ): Tool.Info<any, any> => ({
            name,
            description,
            input: input as unknown as Tool.Info["input"],
            execute: (raw: Record<string, unknown>, toolCtx) =>
              executeRsiTool(options, name, raw, String(toolCtx.sessionID ?? ""))
          })
          const optStr = Schema.optionalKey(Schema.String)
          const optNum = Schema.optionalKey(Schema.Number)
          const defs: ReadonlyArray<Tool.Info<any, any>> = [
            makeTool(
              "rsi_onboard",
              "Synthesize a sealed Dev/Confirm/Vault RSI benchmark (T1-T6), verify 403 holdout isolation, run Day-Zero Null/CV calibration, and configure a monthly Cloud USD Credit cap.",
              Schema.Struct({
                goal_statement: optStr,
                slug: optStr,
                title: optStr,
                template: optStr,
                monthly_cap_usd: optNum,
                monthly_cap_usd_micros: optNum,
                workspace_dir: optStr,
                conversation_id: optStr,
                project_id: optStr,
                scope: optStr,
                scope_id: optStr
              })
            ),
            makeTool(
              "rsi_start",
              "Apply an optional monthly Cloud USD Credit cap and start a calibrated RSI loop's autonomous RRULE shift schedule.",
              Schema.Struct({
                loop_id: Schema.String,
                monthly_cap_usd: optNum,
                monthly_cap_usd_micros: optNum,
                rrule: optStr,
                conversation_id: optStr,
                scope: optStr,
                scope_id: optStr
              })
            ),
            makeTool(
              "rsi_run_shift",
              "Execute one bounded 5-stage autonomous RSI shift (Budget Gate -> Explorer Autopsy -> Proposer Single-Causal Mutation -> Rung 0..3 Scorer/Judge -> Refinery Promote or Rollback).",
              Schema.Struct({
                loop_id: Schema.String,
                workspace_dir: optStr,
                conversation_id: optStr,
                timeout_ms: optNum,
                scope: optStr,
                scope_id: optStr
              })
            ),
            makeTool(
              "rsi_status",
              "Query live RSI loop Baseline -> Champion trajectory, Cloud USD Credit spend vs monthly cap, cutoff state, and verified promotion receipts.",
              Schema.Struct({ loop_id: optStr, scope: optStr, scope_id: optStr })
            ),
            makeTool(
              "rsi_pause",
              "Pause an active RSI loop's autonomous shift schedule.",
              Schema.Struct({ loop_id: Schema.String, scope: optStr, scope_id: optStr })
            ),
            makeTool(
              "rsi_resume",
              "Resume a paused RSI loop and return updated Cloud USD Credit telemetry.",
              Schema.Struct({ loop_id: Schema.String, conversation_id: optStr, scope: optStr, scope_id: optStr })
            ),
            makeTool(
              "rsi_set_cap",
              "Update an RSI loop's monthly Cloud USD Credit cap ($XX.XX) and optional reserve floor, auto-resuming if paused on monthly cutoff.",
              Schema.Struct({
                loop_id: Schema.String,
                monthly_cap_usd: optNum,
                monthly_cap_usd_micros: optNum,
                reserve_floor_usd_micros: optNum,
                auto_resume: Schema.optionalKey(Schema.Boolean),
                scope: optStr,
                scope_id: optStr
              })
            )
          ]

          for (const tool of defs) {
            if (!editor.get(tool.name)) {
              editor.add({
                ...tool,
                options: { ...tool.options, namespace: RSI_DYNAMIC_NAMESPACE }
              })
            }
          }
          if (options.dynamicToolRegistry) {
            options.dynamicToolRegistry.syncOpenCodeTools(editor.list())
          }
        })
      })
  })
