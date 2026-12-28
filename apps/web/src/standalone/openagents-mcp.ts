// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp stdio server, #14322).
/**
 * Zero-dependency dual-era stdio MCP server (`2026-07-28` + `2025-11-25` + `2024-11-05`)
 * for programmatic control of OpenAgents Cloud chats, durable tasks, and connected desktops.
 */
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { isRecord, parseJsonSafe } from "./env-utils.ts"
import {
  LATEST_PROTOCOL_VERSION,
  MCP_PROMPTS,
  MCP_RESOURCES,
  MCP_RESOURCE_TEMPLATES,
  MCP_TOOLS,
  SERVER_CAPABILITIES,
  SERVER_INFO,
  SERVER_INSTRUCTIONS,
  SUPPORTED_PROTOCOL_VERSIONS
} from "./openagents-mcp/catalog-core.ts"
import {
  type ProgressCallback,
  callMcpTool,
  getPromptByName,
  handleTaskProxy,
  readResourceByUri
} from "./openagents-mcp/dispatch.ts"
import {
  type McpConfig,
  resolveMcpConfig,
  resolveMcpConvexSession,
  resolveMcpSyncSession
} from "./openagents-mcp/transport.ts"

export {
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  resolveMcpConfig,
  resolveMcpSyncSession,
  resolveMcpConvexSession,
  MCP_TOOLS,
  MCP_RESOURCES,
  MCP_RESOURCE_TEMPLATES,
  MCP_PROMPTS,
  callMcpTool
}

const inFlightRequests = new Map<string, AbortController>()

const negotiateProtocolVersion = (requested: unknown): string => {
  if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested
  }
  return "2025-11-25"
}

export interface HandleJsonRpcOptions {
  readonly inFlight?: Map<string, AbortController> | undefined
  readonly notify?: ((msg: Record<string, unknown>) => void) | null | undefined
  readonly signal?: AbortSignal | undefined
}

const extractErrCode = (err: unknown, fallback: number): number =>
  isRecord(err) && typeof err["code"] === "number" ? err["code"] : fallback

export const handleJsonRpcMessage = async (
  msg: unknown,
  cfg: McpConfig,
  opts: HandleJsonRpcOptions = {}
): Promise<Record<string, unknown> | null> => {
  if (Array.isArray(msg)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request: JSON-RPC batch arrays are not supported" }
    }
  }
  if (!isRecord(msg)) return null

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id")
  const id = msg["id"]
  const method = msg["method"]
  const params = isRecord(msg["params"]) ? msg["params"] : undefined

  if (hasId && id === null) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request: request id must not be null" }
    }
  }
  if (hasId && typeof id !== "string" && (typeof id !== "number" || !Number.isFinite(id))) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: "Invalid Request: request id must be a string or finite number"
      }
    }
  }

  const isNotification = !hasId
  const registry = opts.inFlight ?? inFlightRequests
  const notify = typeof opts.notify === "function" ? opts.notify : null

  if (method === "notifications/initialized") {
    return null
  }
  if (method === "notifications/cancelled") {
    const reqId = params?.["requestId"]
    if (reqId !== undefined) {
      const ctrl = registry.get(String(reqId))
      if (ctrl) {
        ctrl.abort(new Error(String(params?.["reason"] || "Cancelled by client")))
        registry.delete(String(reqId))
      }
    }
    return null
  }

  if (method === "server/discover") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        _meta: {
          "io.modelcontextprotocol/serverInfo": SERVER_INFO
        },
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: SERVER_CAPABILITIES,
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
        ttlMs: 30_000,
        cacheScope: "private"
      }
    }
  }

  if (method === "initialize") {
    const negotiated = negotiateProtocolVersion(params?.["protocolVersion"])
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiated,
        capabilities: SERVER_CAPABILITIES,
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS
      }
    }
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} }
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: MCP_TOOLS,
        ttlMs: 30_000,
        cacheScope: "private"
      }
    }
  }

  if (method === "resources/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        resources: MCP_RESOURCES,
        ttlMs: 10_000,
        cacheScope: "private"
      }
    }
  }

  if (method === "resources/templates/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        resourceTemplates: MCP_RESOURCE_TEMPLATES,
        ttlMs: 30_000,
        cacheScope: "private"
      }
    }
  }

  if (method === "prompts/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        prompts: MCP_PROMPTS,
        ttlMs: 30_000,
        cacheScope: "private"
      }
    }
  }

  const reqController = new AbortController()
  const reqKey = hasId ? String(id) : null
  if (reqKey !== null) registry.set(reqKey, reqController)
  if (opts.signal) {
    const parentSig = opts.signal
    if (parentSig.aborted) reqController.abort(parentSig.reason)
    else {
      parentSig.addEventListener("abort", () => reqController.abort(parentSig.reason), {
        once: true
      })
    }
  }

  const meta = params && isRecord(params["_meta"]) ? params["_meta"] : undefined
  const progressToken = meta?.["progressToken"]
  const onProgress: ProgressCallback | null =
    notify && progressToken !== undefined
      ? (progress, total, message) => {
          notify({
            jsonrpc: "2.0",
            method: "notifications/progress",
            params: {
              progressToken,
              progress,
              ...(total !== undefined ? { total } : {}),
              ...(message !== undefined ? { message } : {})
            }
          })
        }
      : null

  try {
    if (method === "tools/call") {
      try {
        const toolName = String(params?.["name"] ?? "")
        const result = await callMcpTool(toolName, params?.["arguments"], cfg, {
          signal: reqController.signal,
          onProgress
        })
        return {
          jsonrpc: "2.0",
          id,
          result: {
            _meta: {
              "io.modelcontextprotocol/serverInfo": SERVER_INFO
            },
            resultType: "complete",
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
            isError: false
          }
        }
      } catch (err) {
        if (reqController.signal.aborted) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32800,
              message: err instanceof Error ? err.message : "Request cancelled"
            }
          }
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
            isError: true
          }
        }
      }
    }

    if (method === "resources/read") {
      try {
        const uri = String(params?.["uri"] ?? "").trim()
        if (!uri) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: "uri is required" } }
        }
        const result = await readResourceByUri(uri, cfg, reqController.signal)
        return { jsonrpc: "2.0", id, result }
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: extractErrCode(err, -32603),
            message: err instanceof Error ? err.message : String(err)
          }
        }
      }
    }

    if (method === "prompts/get") {
      try {
        const promptName = String(params?.["name"] ?? "").trim()
        const result = getPromptByName(promptName, params?.["arguments"] ?? {})
        return { jsonrpc: "2.0", id, result }
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: extractErrCode(err, -32602),
            message: err instanceof Error ? err.message : String(err)
          }
        }
      }
    }

    if (method === "tasks/get" || method === "tasks/update" || method === "tasks/cancel") {
      try {
        const result = await handleTaskProxy(method, params, cfg, reqController.signal)
        return { jsonrpc: "2.0", id, result }
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: extractErrCode(err, -32603),
            message: err instanceof Error ? err.message : String(err)
          }
        }
      }
    }

    if (isNotification) return null
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` }
    }
  } finally {
    if (reqKey !== null) registry.delete(reqKey)
  }
}

const resolveRealPath = (p: string): string => {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolveRealPath(process.argv[1] as string) === resolveRealPath(new URL(import.meta.url).pathname)

if (isDirectRun) {
  const cfg = resolveMcpConfig()
  const writeLine = (obj: unknown): void => {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
  }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    const parsed = parseJsonSafe(trimmed)
    if (!parsed.ok) {
      writeLine({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
      return
    }
    void handleJsonRpcMessage(parsed.value, cfg, { notify: writeLine }).then((response) => {
      if (response) writeLine(response)
    })
  })
}
