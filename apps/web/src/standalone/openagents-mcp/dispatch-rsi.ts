// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp RSI tool dispatch, #14619).
import { redactChatControlSecrets } from "@openagentsinc/shared/chat-control-tools.ts"
import { isRecord } from "../env-utils.ts"
import { normalizeRsiTemplateArg } from "../oa-pro-rsi.ts"
import { RSI_MCP_TOOL_NAMES, type RsiMcpToolName } from "./catalog-rsi.ts"
import { apiRequest, type McpConfig } from "./transport.ts"

export const isRsiMcpToolName = (name: string): name is RsiMcpToolName =>
  (RSI_MCP_TOOL_NAMES as ReadonlyArray<string>).includes(name)

const strArg = (
  args: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): string | undefined => {
  for (const k of keys) {
    const v = args[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

const numArg = (
  args: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): number | undefined => {
  for (const k of keys) {
    const v = args[k]
    if (typeof v === "number" && Number.isFinite(v)) return v
  }
  return undefined
}

const resolveCapMicros = (args: Readonly<Record<string, unknown>>): number | undefined => {
  const micros = numArg(args, "monthly_cap_usd_micros", "monthlyCapUsdMicros")
  if (micros !== undefined && micros > 0) return Math.round(micros)
  const usd = numArg(args, "monthly_cap_usd", "monthlyCapUsd", "usd", "capUsd")
  if (usd !== undefined && usd > 0) return Math.round(usd * 1_000_000)
  return undefined
}

const requireLoopId = (args: Readonly<Record<string, unknown>>, toolName: string): string => {
  const loopId = strArg(args, "loop_id", "loopId", "slug")
  if (!loopId) throw new Error(`${toolName}: loop_id is required`)
  return loopId
}

export const dispatchRsiMcpTool = async (
  name: RsiMcpToolName,
  args: Readonly<Record<string, unknown>>,
  cfg: McpConfig,
  signal?: AbortSignal | undefined
): Promise<Record<string, unknown>> => {
  const scope = strArg(args, "scope")
  const scopeId = strArg(args, "scope_id", "scopeId")

  let action: string
  let input: Record<string, unknown>

  switch (name) {
    case "rsi_onboard": {
      action = "openagents.rsi_chat.onboard"
      const goal = strArg(args, "goal_statement", "goalStatement", "goal")
      const slug = strArg(args, "slug")
      const title = strArg(args, "title", "targetTitle", "target_title")
      const template = normalizeRsiTemplateArg(strArg(args, "template"))
      const capMicros = resolveCapMicros(args)
      const workspaceDir = strArg(args, "workspace_dir", "workspaceDir")
      const conversationId = strArg(args, "conversation_id", "conversationId")
      const projectId = strArg(args, "project_id", "projectId")
      const benchmarkId = strArg(args, "benchmark_id", "benchmarkId")
      input = {
        ...args,
        ...(goal ? { goalStatement: goal } : {}),
        ...(slug ? { slug } : {}),
        ...(title ? { title } : {}),
        ...(template ? { template } : {}),
        ...(capMicros !== undefined ? { monthlyCapUsdMicros: capMicros } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(benchmarkId ? { benchmarkId } : {})
      }
      break
    }
    case "rsi_start": {
      action = "openagents.rsi_chat.start"
      const loopId = requireLoopId(args, name)
      const capMicros = resolveCapMicros(args)
      const rrule = strArg(args, "rrule")
      const conversationId = strArg(args, "conversation_id", "conversationId")
      input = {
        loopId,
        ...(capMicros !== undefined ? { monthlyCapUsdMicros: capMicros } : {}),
        ...(rrule ? { rrule } : {}),
        ...(conversationId ? { conversationId } : {})
      }
      break
    }
    case "rsi_run_shift": {
      action = "openagents.rsi.run_shift"
      const loopId = requireLoopId(args, name)
      const workspaceDir = strArg(args, "workspace_dir", "workspaceDir")
      const conversationId = strArg(args, "conversation_id", "conversationId")
      const timeoutMs = numArg(args, "timeout_ms", "timeoutMs")
      input = {
        ...args,
        loop_id: loopId,
        ...(workspaceDir ? { workspace_dir: workspaceDir } : {}),
        ...(conversationId ? { conversation_id: conversationId } : {}),
        ...(timeoutMs !== undefined ? { timeout_ms: Math.trunc(timeoutMs) } : {})
      }
      break
    }
    case "rsi_status": {
      action = "openagents.rsi_chat.status"
      const loopId = strArg(args, "loop_id", "loopId", "slug")
      input = { ...(loopId ? { loopId } : {}) }
      break
    }
    case "rsi_pause": {
      action = "openagents.rsi_chat.pause"
      input = { loopId: requireLoopId(args, name) }
      break
    }
    case "rsi_resume": {
      action = "openagents.rsi_chat.resume"
      const loopId = requireLoopId(args, name)
      const conversationId = strArg(args, "conversation_id", "conversationId")
      input = {
        loopId,
        ...(conversationId ? { conversationId } : {})
      }
      break
    }
    case "rsi_set_cap": {
      action = "openagents.rsi_chat.set_cap"
      const loopId = requireLoopId(args, name)
      const capMicros = resolveCapMicros(args)
      if (capMicros === undefined) {
        throw new Error("rsi_set_cap: monthly_cap_usd or monthly_cap_usd_micros is required")
      }
      const floorMicros = numArg(args, "reserve_floor_usd_micros", "reserveFloorUsdMicros")
      const autoResume =
        typeof args["auto_resume"] === "boolean"
          ? args["auto_resume"]
          : typeof args["autoResume"] === "boolean"
            ? args["autoResume"]
            : undefined
      input = {
        loopId,
        monthlyCapUsdMicros: capMicros,
        ...(floorMicros !== undefined ? { reserveFloorUsdMicros: Math.round(floorMicros) } : {}),
        ...(autoResume !== undefined ? { autoResume } : {})
      }
      break
    }
  }

  const res = await apiRequest(
    cfg,
    "POST",
    "/api/v1/invoke",
    {
      action,
      ...(scope ? { scope } : {}),
      ...(scopeId ? { scope_id: scopeId } : {}),
      input,
      options: { version: 1 }
    },
    120_000,
    signal
  )
  if (!res.ok) {
    throw new Error(`${name} failed (${res.status}): ${JSON.stringify(res.body)}`)
  }
  const unwrapped = isRecord(res.body["result"]) ? res.body["result"] : res.body
  return redactChatControlSecrets(unwrapped)
}
