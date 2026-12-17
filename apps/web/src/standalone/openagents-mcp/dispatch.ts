// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp tool/resource/prompt dispatch, #14322).
import { isRecord, parseJsonSafe } from "../env-utils.ts"
import { LATEST_PROTOCOL_VERSION } from "./catalog-core.ts"
import {
  type McpConfig,
  apiRequest,
  convexHttpRequest,
  mapConvexConvToMcp,
  mapConvexEventToMcp,
  mapConvexHostSummaryToMcp,
  mcpHttpRequest,
  resolveMcpConvexSession,
  sleepAbortable,
  summarizeEvents
} from "./transport.ts"

export type ProgressCallback = (
  progress: number,
  total?: number | undefined,
  message?: string | undefined
) => void

export interface CallMcpToolOptions {
  readonly signal?: AbortSignal | undefined
  readonly onProgress?: ProgressCallback | null | undefined
}

export const callMcpTool = async (
  name: string,
  rawArgs: unknown,
  cfg: McpConfig,
  opts: CallMcpToolOptions = {}
): Promise<Record<string, unknown>> => {
  const args: Readonly<Record<string, unknown>> = isRecord(rawArgs) ? rawArgs : {}
  const signal = opts.signal
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null
  const convexSession = await resolveMcpConvexSession(cfg)

  if (name === "list_conversations") {
    const limit = Number.isFinite(Number(args["limit"])) ? Number(args["limit"]) : 25
    const archivedBool = args["archived"] === true
    if (convexSession) {
      const cRes = await convexHttpRequest(
        convexSession,
        "query",
        "conversations:list",
        { archived: archivedBool, limit },
        30_000,
        signal
      )
      if (cRes.ok && Array.isArray(cRes.value)) {
        return { conversations: cRes.value.map(mapConvexConvToMcp), transport: "convex" }
      }
    }
    const archived = archivedBool ? "true" : "false"
    const res = await apiRequest(
      cfg,
      "GET",
      `/api/v1/conversations?limit=${limit}&archived=${archived}`,
      undefined,
      60_000,
      signal
    )
    if (!res.ok) {
      throw new Error(`list_conversations failed (${res.status}): ${JSON.stringify(res.body)}`)
    }
    return res.body
  }

  if (name === "create_conversation") {
    if (convexSession) {
      const cRes = await convexHttpRequest(
        convexSession,
        "mutation",
        "conversations:ensure",
        {
          ...(args["title"] ? { title: String(args["title"]) } : {}),
          sourceDevice: "openagents-mcp"
        },
        30_000,
        signal
      )
      if (cRes.ok && isRecord(cRes.value) && cRes.value["externalId"]) {
        const conversation = mapConvexConvToMcp(cRes.value)
        return {
          conversation,
          url: `${cfg.origin}/chat/${String(conversation["id"] ?? "")}`,
          transport: "convex"
        }
      }
    }
    const res = await apiRequest(
      cfg,
      "POST",
      "/api/v1/conversations",
      {
        ...(args["title"] ? { title: String(args["title"]) } : {}),
        ...(args["model"] ? { model: String(args["model"]) } : {})
      },
      60_000,
      signal
    )
    if (!res.ok) {
      throw new Error(`create_conversation failed (${res.status}): ${JSON.stringify(res.body)}`)
    }
    const conv = isRecord(res.body["conversation"]) ? res.body["conversation"] : {}
    return {
      ...res.body,
      url: conv["id"] ? `${cfg.origin}/chat/${String(conv["id"])}` : cfg.origin
    }
  }

  if (name === "send_message") {
    const message = String(args["message"] ?? "").trim()
    if (!message) throw new Error("message is required")
    let conversationId = String(args["conversation_id"] ?? "").trim()
    if (!conversationId) {
      const created = await apiRequest(
        cfg,
        "POST",
        "/api/v1/conversations",
        { ...(args["title"] ? { title: String(args["title"]) } : {}) },
        60_000,
        signal
      )
      const createdConv = isRecord(created.body["conversation"])
        ? created.body["conversation"]
        : null
      if (!created.ok || !createdConv || typeof createdConv["id"] !== "string") {
        throw new Error(
          `Failed to create conversation (${created.status}): ${JSON.stringify(created.body)}`
        )
      }
      conversationId = createdConv["id"]
    }

    let baselineEventId = 0
    const beforeEvs = await apiRequest(
      cfg,
      "GET",
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/events?limit=500`,
      undefined,
      60_000,
      signal
    )
    if (beforeEvs.ok && Array.isArray(beforeEvs.body["events"])) {
      for (const e of beforeEvs.body["events"]) {
        if (!isRecord(e)) continue
        const eid = Number(e["eventId"] || e["id"] || 0)
        if (eid > baselineEventId) baselineEventId = eid
      }
    }

    const turnRes = await apiRequest(
      cfg,
      "POST",
      `/api/sessions/${encodeURIComponent(conversationId)}/turn`,
      {
        task: message,
        model:
          typeof args["model"] === "string" && args["model"].trim()
            ? args["model"].trim()
            : "google/gemini-4-neon",
        mode: typeof args["mode"] === "string" ? args["mode"] : "auto",
        ...(args["environment_id"] ? { environmentId: String(args["environment_id"]) } : {})
      },
      190_000,
      signal
    )
    if (!turnRes.ok) {
      throw new Error(`send_message failed (${turnRes.status}): ${JSON.stringify(turnRes.body)}`)
    }

    const chatUrl = `${cfg.origin}/chat/${conversationId}`
    const taskId = `turn:${conversationId}`
    if (args["wait"] !== true) {
      return {
        ok: true,
        conversationId,
        taskId,
        url: chatUrl,
        status: "running",
        snapshot: turnRes.body
      }
    }

    const maxSec = Math.max(10, Math.min(600, Number(args["timeout_seconds"]) || 180))
    const deadline = Date.now() + maxSec * 1000
    let pollStep = 0
    while (Date.now() < deadline) {
      await sleepAbortable(2500, signal)
      pollStep += 1
      const evRes = await apiRequest(
        cfg,
        "GET",
        `/api/v1/conversations/${encodeURIComponent(conversationId)}/events?after_event_id=${baselineEventId}&limit=500`,
        undefined,
        60_000,
        signal
      )
      if (!evRes.ok) continue
      const evs = Array.isArray(evRes.body["events"]) ? evRes.body["events"] : []
      const sum = summarizeEvents(evs)
      if (onProgress) {
        onProgress(pollStep, undefined, `Running (${sum.eventCount} events)`)
      }
      if (sum.completed || sum.failed) {
        return {
          ok: !sum.failed,
          conversationId,
          taskId,
          url: chatUrl,
          status: sum.failed ? "failed" : "completed",
          assistantText: sum.assistantText,
          toolCalls: sum.toolCalls,
          eventCount: sum.eventCount
        }
      }
    }

    const partialRes = await apiRequest(
      cfg,
      "GET",
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/events?after_event_id=${baselineEventId}&limit=500`,
      undefined,
      60_000,
      signal
    )
    const partial = summarizeEvents(
      Array.isArray(partialRes.body["events"]) ? partialRes.body["events"] : []
    )
    return {
      ok: true,
      conversationId,
      taskId,
      url: chatUrl,
      status: "still_running",
      assistantText: partial.assistantText,
      toolCalls: partial.toolCalls,
      eventCount: partial.eventCount
    }
  }

  if (name === "get_conversation") {
    const cid = String(args["conversation_id"] ?? "").trim()
    if (!cid) throw new Error("conversation_id is required")
    const after = Number.isFinite(Number(args["after_event_id"]))
      ? Number(args["after_event_id"])
      : 0
    const limit = Number.isFinite(Number(args["limit"])) ? Number(args["limit"]) : 100
    if (convexSession) {
      const [cConv, cEvs] = await Promise.all([
        convexHttpRequest(
          convexSession,
          "query",
          "conversations:get",
          { externalId: cid },
          30_000,
          signal
        ),
        convexHttpRequest(
          convexSession,
          "query",
          "events:listEvents",
          { conversationId: cid, ...(after > 0 ? { afterSeq: after } : {}), limit },
          30_000,
          signal
        )
      ])
      if (cConv.ok && cConv.value) {
        const events =
          cEvs.ok && Array.isArray(cEvs.value) ? cEvs.value.map(mapConvexEventToMcp) : []
        return {
          conversation: mapConvexConvToMcp(cConv.value),
          url: `${cfg.origin}/chat/${cid}`,
          summary: summarizeEvents(events),
          events,
          transport: "convex"
        }
      }
    }
    const [convRes, evRes] = await Promise.all([
      apiRequest(
        cfg,
        "GET",
        `/api/v1/conversations/${encodeURIComponent(cid)}`,
        undefined,
        60_000,
        signal
      ),
      apiRequest(
        cfg,
        "GET",
        `/api/v1/conversations/${encodeURIComponent(cid)}/events?after_event_id=${after}&limit=${limit}`,
        undefined,
        60_000,
        signal
      )
    ])
    if (!convRes.ok) {
      throw new Error(`get_conversation failed (${convRes.status}): ${JSON.stringify(convRes.body)}`)
    }
    const events = evRes.ok && Array.isArray(evRes.body["events"]) ? evRes.body["events"] : []
    return {
      conversation: convRes.body["conversation"] ?? convRes.body,
      url: `${cfg.origin}/chat/${cid}`,
      summary: summarizeEvents(events),
      events
    }
  }

  if (name === "steer_or_stop") {
    const cid = String(args["conversation_id"] ?? "").trim()
    const action = String(args["action"] ?? "").trim()
    if (!cid || (action !== "steer" && action !== "stop")) {
      throw new Error("conversation_id and action ('steer' | 'stop') are required")
    }
    const res =
      action === "steer"
        ? await apiRequest(
            cfg,
            "POST",
            `/api/sessions/${encodeURIComponent(cid)}/steer`,
            { text: String(args["message"] ?? "") },
            60_000,
            signal
          )
        : await apiRequest(
            cfg,
            "POST",
            `/api/sessions/${encodeURIComponent(cid)}/stop`,
            {},
            60_000,
            signal
          )
    if (!res.ok) throw new Error(`${action} failed (${res.status}): ${JSON.stringify(res.body)}`)
    return { ok: true, conversationId: cid, action, response: res.body }
  }

  if (name === "list_desktop_hosts") {
    if (convexSession) {
      const cRes = await convexHttpRequest(
        convexSession,
        "query",
        "desktop:listHosts",
        {},
        30_000,
        signal
      )
      if (cRes.ok && Array.isArray(cRes.value)) {
        return { hosts: cRes.value.map(mapConvexHostSummaryToMcp), transport: "convex" }
      }
    }
    const res = await apiRequest(cfg, "GET", "/api/desktop/hosts", undefined, 60_000, signal)
    if (!res.ok) {
      throw new Error(`list_desktop_hosts failed (${res.status}): ${JSON.stringify(res.body)}`)
    }
    return res.body
  }

  if (name === "desktop_exec") {
    const command = String(args["command"] ?? "").trim()
    if (!command) throw new Error("command is required")
    const timeoutMs = Number.isFinite(Number(args["timeout_ms"]))
      ? Number(args["timeout_ms"])
      : 60_000
    const res = await apiRequest(
      cfg,
      "POST",
      "/api/internal/desktop/exec",
      {
        command,
        ...(args["host"] ? { hostId: String(args["host"]) } : {}),
        ...(args["cwd"] ? { cwd: String(args["cwd"]) } : {}),
        timeoutMs
      },
      Math.min(200_000, timeoutMs + 15_000),
      signal
    )
    if (!res.ok) {
      throw new Error(`desktop_exec refused (${res.status}): ${JSON.stringify(res.body)}`)
    }
    return res.body
  }

  if (name === "revoke_desktop_host") {
    const hostId = String(args["host_id"] ?? "").trim()
    if (!hostId) throw new Error("host_id is required")
    const reason = String(args["reason"] || "Revoked via openagents-mcp")
    if (convexSession) {
      const cRes = await convexHttpRequest(
        convexSession,
        "mutation",
        "desktop:revokeHost",
        { hostId, reason },
        30_000,
        signal
      )
      if (cRes.ok && isRecord(cRes.value)) {
        return { ...cRes.value, transport: "convex" }
      }
    }
    const res = await apiRequest(
      cfg,
      "POST",
      `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`,
      { reason },
      60_000,
      signal
    )
    if (!res.ok) {
      throw new Error(`revoke_desktop_host failed (${res.status}): ${JSON.stringify(res.body)}`)
    }
    return res.body
  }

  throw new Error(`Unknown tool: ${name}`)
}

const makeRpcError = (message: string, code: number): Error & { readonly code: number } =>
  Object.assign(new Error(message), { code })

export const readResourceByUri = async (
  uri: string,
  cfg: McpConfig,
  signal?: AbortSignal | undefined
): Promise<Record<string, unknown>> => {
  if (uri === "openagents://conversations") {
    const data = await callMcpTool("list_conversations", { limit: 50 }, cfg, { signal })
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) }],
      ttlMs: 0,
      cacheScope: "private"
    }
  }
  if (uri === "openagents://hosts") {
    const data = await callMcpTool("list_desktop_hosts", {}, cfg, { signal })
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) }],
      ttlMs: 0,
      cacheScope: "private"
    }
  }
  const convPrefix = "openagents://conversations/"
  if (uri.startsWith(convPrefix)) {
    const cid = decodeURIComponent(uri.slice(convPrefix.length)).trim()
    if (!cid) throw new Error("conversationId is required")
    const data = await callMcpTool(
      "get_conversation",
      { conversation_id: cid, limit: 200 },
      cfg,
      { signal }
    )
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) }],
      ttlMs: 0,
      cacheScope: "private"
    }
  }
  throw makeRpcError(`Resource not found: ${uri}`, -32002)
}

export const getPromptByName = (
  name: string,
  argsRaw: unknown = {}
): Record<string, unknown> => {
  const args: Readonly<Record<string, unknown>> = isRecord(argsRaw) ? argsRaw : {}
  if (name === "delegate_task") {
    const goal = String(args["goal"] ?? "").trim()
    if (!goal) throw makeRpcError("goal argument is required", -32602)
    const lines = [
      "Delegate the following engineering goal via OpenAgents MCP:",
      `Goal: ${goal}`,
      ...(args["repo"] ? [`Repository: ${String(args["repo"])}`] : []),
      ...(args["host"] ? [`Preferred desktop host: ${String(args["host"])}`] : []),
      "Steps: create or reuse a conversation with send_message, poll tasks/get until complete, and report verified changes."
    ]
    return {
      description: "Delegate an engineering task to OpenAgents",
      messages: [{ role: "user", content: { type: "text", text: lines.join("\n") } }]
    }
  }
  if (name === "debug_desktop_host") {
    const host = String(args["host"] ?? "").trim()
    if (!host) throw makeRpcError("host argument is required", -32602)
    const lines = [
      `Inspect connected desktop host '${host}' via OpenAgents MCP.`,
      ...(args["symptom"] ? [`Reported symptom: ${String(args["symptom"])}`] : []),
      "1. Call list_desktop_hosts to verify online status, active NIP-HOST grants, and admitted workspace roots.",
      "2. Run read-only diagnostic commands via desktop_exec strictly inside an admitted workspace root.",
      "3. Summarize findings and propose a fix before modifying files."
    ]
    return {
      description: "Diagnose a connected desktop host",
      messages: [{ role: "user", content: { type: "text", text: lines.join("\n") } }]
    }
  }
  throw makeRpcError(`Unknown prompt: ${name}`, -32602)
}

export const handleTaskProxy = async (
  method: string,
  params: unknown,
  cfg: McpConfig,
  signal?: AbortSignal | undefined
): Promise<unknown> => {
  const res = await mcpHttpRequest(`${cfg.origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "mcp-protocol-version": LATEST_PROTOCOL_VERSION,
      "mcp-method": method,
      ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {})
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params ?? {} }),
    ...(signal ? { signal } : {})
  })
  const parsedJson = parseJsonSafe(res.text)
  const parsed = parsedJson.ok && isRecord(parsedJson.value) ? parsedJson.value : null
  const parsedErr = parsed && isRecord(parsed["error"]) ? parsed["error"] : null
  const errCode = parsedErr && typeof parsedErr["code"] === "number" ? parsedErr["code"] : -32603
  if (!res.ok) {
    const desc =
      (parsed && typeof parsed["error_description"] === "string" && parsed["error_description"]) ||
      (parsedErr && typeof parsedErr["message"] === "string" && parsedErr["message"]) ||
      `HTTP ${res.status}`
    throw makeRpcError(desc, errCode)
  }
  if (parsedErr) {
    const msg = typeof parsedErr["message"] === "string" ? parsedErr["message"] : "Task error"
    throw makeRpcError(msg, errCode)
  }
  return parsed ? parsed["result"] : undefined
}
