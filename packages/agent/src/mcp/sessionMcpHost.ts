// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 loopback SessionMcpHost, org-scoped PKCE OAuth, and multi-harness MCP fan-out #14345).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import type { AcpMcpServer } from "@openagentsinc/effect-acp"
import {
  filterEffectiveMcpServersForHarness,
  readNativeHarnessMcpNames
} from "./harnessCollisionAndSkills.ts"
import {
  dispatchHostControlMcpTool,
  dispatchQContextMcpTool,
  HOST_CONTROL_MCP_TOOLS,
  Q_CONTEXT_MCP_TOOLS,
  RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS,
  type HostControlMcpBackend
} from "./hostControlMcpTools.ts"
import { redactSecretsForAtif } from "../q/lora/rank8LoraAndQuarantine.ts"
import type {
  ManagedMcpServerRecord,
  McpPkceStateBinding
} from "./mcpTypes.ts"

const base64Url = (buf: Buffer): string =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")

/**
 * Generates an OAuth 2.0 PKCE S256 state binding pinned to `(organizationId, userId)`
 * so cloud/organization MCP sign-ins never cross-bind or fail when the system browser
 * holds cookies for another account.
 */
export function createMcpOAuthPkceBinding(opts: {
  readonly serverId: string
  readonly organizationId?: string | null | undefined
  readonly userId?: string | null | undefined
  readonly redirectUri: string
  readonly nowMs?: number | undefined
  readonly ttlMs?: number | undefined
}): McpPkceStateBinding {
  const nowMs = opts.nowMs ?? Date.now()
  const ttlMs = opts.ttlMs ?? 10 * 60_000
  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash("sha256").update(verifier, "utf8").digest())
  const nonce = base64Url(randomBytes(24))
  const orgPart = (opts.organizationId ?? "personal").trim() || "personal"
  const userPart = (opts.userId ?? "local").trim() || "local"
  const statePayload = base64Url(
    Buffer.from(JSON.stringify({ n: nonce, o: orgPart, u: userPart, s: opts.serverId }), "utf8")
  )
  return {
    state: statePayload,
    serverId: opts.serverId,
    organizationId: opts.organizationId ?? null,
    userId: opts.userId ?? null,
    codeVerifier: verifier,
    codeChallenge: challenge,
    redirectUri: opts.redirectUri,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs
  }
}

export function buildMcpOAuthAuthorizeUrl(opts: {
  readonly authorizationEndpoint: string
  readonly clientId: string
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly binding: McpPkceStateBinding
}): string {
  const parsed = new URL(opts.authorizationEndpoint)
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("MCP OAuth authorizationEndpoint must use HTTPS.")
  }
  parsed.searchParams.set("response_type", "code")
  parsed.searchParams.set("client_id", opts.clientId)
  parsed.searchParams.set("redirect_uri", opts.binding.redirectUri)
  parsed.searchParams.set("code_challenge", opts.binding.codeChallenge)
  parsed.searchParams.set("code_challenge_method", "S256")
  parsed.searchParams.set("state", opts.binding.state)
  if (opts.scopes && opts.scopes.length > 0) {
    parsed.searchParams.set("scope", opts.scopes.join(" "))
  }
  if (opts.binding.organizationId) {
    parsed.searchParams.set("organization_id", opts.binding.organizationId)
  }
  return parsed.toString()
}

export function verifyMcpOAuthCallbackBinding(opts: {
  readonly binding: McpPkceStateBinding
  readonly returnedState: string
  readonly expectedOrganizationId?: string | null | undefined
  readonly expectedUserId?: string | null | undefined
  readonly nowMs?: number | undefined
}): McpPkceStateBinding {
  const now = opts.nowMs ?? Date.now()
  if (now > opts.binding.expiresAtMs) {
    throw new Error("MCP OAuth PKCE session expired. Start sign-in again.")
  }
  const a = Buffer.from(opts.binding.state, "utf8")
  const b = Buffer.from(opts.returnedState.trim(), "utf8")
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("MCP OAuth state mismatch.")
  }
  if (
    opts.expectedOrganizationId !== undefined &&
    (opts.binding.organizationId ?? null) !== (opts.expectedOrganizationId ?? null)
  ) {
    throw new Error(
      `MCP OAuth organization mismatch: callback belonged to ${opts.binding.organizationId ?? "personal"}, expected ${opts.expectedOrganizationId ?? "personal"}.`
    )
  }
  if (
    opts.expectedUserId !== undefined &&
    (opts.binding.userId ?? null) !== (opts.expectedUserId ?? null)
  ) {
    throw new Error("MCP OAuth user identity mismatch across browser accounts.")
  }
  return opts.binding
}

export interface SessionMcpHostOptions {
  readonly hostBackend: HostControlMcpBackend
  readonly getWorkspaceDir: () => string
  readonly getManagedServers: () => ReadonlyArray<ManagedMcpServerRecord>
  readonly getExcludedServerIdsForRepo: (repoRoot: string) => ReadonlySet<string>
  readonly getAccessTokenForServer?: ((serverId: string) => string | null) | undefined
  readonly customTools?: ReadonlyArray<{
    readonly serverId: string
    readonly serverName: string
    readonly name: string
    readonly description: string
    readonly inputSchema: Record<string, unknown>
    readonly execute: (args: Record<string, unknown>) => Promise<unknown>
  }> | undefined
  readonly httpControlHandler?:
    | ((req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>)
    | undefined
  readonly homeDir?: string | undefined
}

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

/**
 * Local loopback HTTP MCP Host (`127.0.0.1:<ephemeral>`) exposing:
 *  - `/mcp/openagents` -> Built-in `openagents` host control tools (`mcp__openagents__*`)
 *  - `/mcp/gateway?repo=<encodedRepoRoot>` -> Multiplexed local/OAuth MCP tools filtered
 *    by per-repository exclusions (`mcp_server_repository_exclusions`) and harness collision sets!
 */
export class SessionMcpHost {
  private readonly opts: SessionMcpHostOptions
  private readonly bearerSecret: string
  private server: http.Server | null = null
  private port = 0

  constructor(opts: SessionMcpHostOptions) {
    this.opts = opts
    this.bearerSecret = randomBytes(32).toString("hex")
  }

  getPort(): number {
    return this.port
  }

  getBearerSecret(): string {
    return this.bearerSecret
  }

  async start(): Promise<{ readonly baseUrl: string; readonly port: number }> {
    if (this.server && this.port > 0) {
      return { baseUrl: `http://127.0.0.1:${this.port}`, port: this.port }
    }
    const srv = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject)
      srv.listen(0, "127.0.0.1", () => {
        srv.off("error", reject)
        resolve()
      })
    })
    this.server = srv
    this.port = (srv.address() as AddressInfo).port
    return { baseUrl: `http://127.0.0.1:${this.port}`, port: this.port }
  }

  async close(): Promise<void> {
    const srv = this.server
    this.server = null
    this.port = 0
    if (!srv) return
    srv.closeAllConnections?.()
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }

  /**
   * Builds ACP `mcpServers` declarations for `Antigravity` (`httpMcp: true`),
   * always including the built-in `openagents` host server and all enabled,
   * repo-allowed, non-colliding managed servers!
   */
  getAcpMcpDeclarationsForWorkspace(opts?: {
    readonly repoRoot?: string | undefined
    readonly harness?: "antigravity" | "claude" | undefined
    readonly geminiHome?: string | undefined
    readonly delegateDepth?: number | undefined
    readonly parentSessionId?: string | undefined
  }): ReadonlyArray<AcpMcpServer> {
    if (this.port <= 0) return []
    const repoRoot = (opts?.repoRoot ?? this.opts.getWorkspaceDir()).trim()
    const delegateDepth = Math.max(0, Math.trunc(opts?.delegateDepth ?? 0))
    const parentSessionId = opts?.parentSessionId?.trim() ?? ""
    const authHeaders = [{ name: "authorization", value: `Bearer ${this.bearerSecret}` }]
    const openagentsQuery = delegateDepth > 0 ? `?delegateDepth=${delegateDepth}` : ""
    const qContextParams = new URLSearchParams()
    if (delegateDepth > 0) qContextParams.set("delegateDepth", String(delegateDepth))
    if (parentSessionId) qContextParams.set("sessionId", parentSessionId)
    const qContextQuery = qContextParams.toString()

    const out: Array<AcpMcpServer> = [
      {
        type: "http",
        name: "openagents",
        url: `http://127.0.0.1:${this.port}/mcp/openagents${openagentsQuery}`,
        headers: authHeaders
      },
      {
        type: "http",
        name: "q-context",
        url: `http://127.0.0.1:${this.port}/mcp/q-context${qContextQuery ? `?${qContextQuery}` : ""}`,
        headers: authHeaders
      }
    ]

    const nativeNames = opts?.harness
      ? readNativeHarnessMcpNames(opts.harness, {
          homeDir: this.opts.homeDir,
          geminiHome: opts.geminiHome
        })
      : new Set<string>()

    const effective = filterEffectiveMcpServersForHarness({
      servers: this.opts.getManagedServers(),
      repoRoot,
      excludedServerIdsForRepo: this.opts.getExcludedServerIdsForRepo(repoRoot),
      nativeHarnessMcpNames: nativeNames
    })

    for (const srv of effective) {
      if (srv.transport === "stdio" && srv.command) {
        out.push({
          type: "stdio",
          name: srv.name,
          command: srv.command,
          ...(srv.args ? { args: [...srv.args] } : {}),
          ...(srv.env ? { env: srv.env } : {})
        })
      } else if ((srv.transport === "http" || srv.transport === "sse") && srv.url) {
        const headers: Array<{ readonly name: string; readonly value: string }> = []
        if (srv.headers) {
          for (const [k, v] of Object.entries(srv.headers)) {
            headers.push({ name: k, value: v })
          }
        }
        const token = this.opts.getAccessTokenForServer?.(srv.id)
        if (token) {
          headers.push({ name: "authorization", value: `Bearer ${token}` })
        }
        out.push({
          type: srv.transport,
          name: srv.name,
          url: srv.url,
          ...(headers.length > 0 ? { headers } : {})
        })
      }
    }

    // Also attach loopback gateway when registered in-process custom tools are active for this repo
    const hasCustomForRepo = (this.opts.customTools ?? []).some((t) =>
      effective.some((s) => s.id === t.serverId)
    )
    if (hasCustomForRepo) {
      out.push({
        type: "http",
        name: "openagents-managed",
        url: `http://127.0.0.1:${this.port}/mcp/gateway?repo=${encodeURIComponent(repoRoot)}`,
        headers: authHeaders
      })
    }

    return out
  }

  /**
   * Builds Claude Agent SDK `mcpServers` map (`Record<string, McpServerConfig>`) with
   * `delegateDepth >= 1` recursion guard and read-only `q-context` symbolic ledger access (#14406).
   */
  getClaudeSdkMcpServersForWorkspace(opts?: {
    readonly repoRoot?: string | undefined
    readonly delegateDepth?: number | undefined
    readonly parentSessionId?: string | undefined
  }): Record<string, Record<string, unknown>> {
    const acpList = this.getAcpMcpDeclarationsForWorkspace({
      repoRoot: opts?.repoRoot,
      harness: "claude",
      delegateDepth: opts?.delegateDepth ?? 1,
      parentSessionId: opts?.parentSessionId
    })
    const out: Record<string, Record<string, unknown>> = {}
    for (const srv of acpList) {
      if ("url" in srv) {
        const hdrs: Record<string, string> = {}
        for (const h of srv.headers ?? []) {
          hdrs[h.name] = h.value
        }
        out[srv.name] = {
          type: srv.type,
          url: srv.url,
          ...(Object.keys(hdrs).length > 0 ? { headers: hdrs } : {})
        }
      } else if ("command" in srv) {
        out[srv.name] = {
          type: "stdio",
          command: srv.command,
          ...(srv.args ? { args: [...srv.args] } : {}),
          ...(srv.env ? { env: { ...srv.env } } : {})
        }
      }
    }
    return out
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    const rawAuth = req.headers["authorization"]
    const headerVal = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth
    if (!headerVal || !headerVal.startsWith("Bearer ")) return false
    const provided = Buffer.from(headerVal.slice("Bearer ".length).trim(), "utf8")
    const expected = Buffer.from(this.bearerSecret, "utf8")
    return provided.length === expected.length && timingSafeEqual(provided, expected)
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.isAuthorized(req)) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Unauthorized" }))
      return
    }
    if (this.opts.httpControlHandler && (req.url ?? "").startsWith("/v1")) {
      const handled = await this.opts.httpControlHandler(req, res)
      if (handled) return
    }
    if (req.method === "DELETE") {
      res.writeHead(204)
      res.end()
      return
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Method Not Allowed" }))
      return
    }

    const parsedUrl = new URL(req.url ?? "/mcp/openagents", `http://127.0.0.1:${this.port || 80}`)
    const chunks: Array<Buffer> = []
    let total = 0
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += b.byteLength
      if (total > 8 * 1024 * 1024) {
        res.writeHead(413)
        res.end()
        return
      }
      chunks.push(b)
    }

    let rpc: Record<string, unknown> | null = null
    try {
      rpc = asObj(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    } catch {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }))
      return
    }
    if (!rpc) {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }))
      return
    }

    const id = rpc["id"] ?? null
    const method = typeof rpc["method"] === "string" ? rpc["method"] : ""
    const params = asObj(rpc["params"]) ?? {}

    // Notifications without `id` return 202 Accepted per Streamable HTTP MCP spec
    if (rpc["id"] === undefined) {
      res.writeHead(202)
      res.end()
      return
    }

    const sendResult = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }))
    }
    const sendError = (code: number, message: string) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }))
    }

    try {
      if (method === "initialize") {
        sendResult({
          protocolVersion:
            typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : "2025-03-26",
          serverInfo: {
            name:
              parsedUrl.pathname === "/mcp/gateway"
                ? "openagents-managed"
                : parsedUrl.pathname === "/mcp/q-context"
                  ? "q-context"
                  : "openagents",
            version: "1.0.0"
          },
          capabilities: { tools: { listChanged: true } }
        })
        return
      }

      if (method === "ping") {
        sendResult({})
        return
      }

      const delegateDepth = Math.max(
        0,
        Number.parseInt(
          parsedUrl.searchParams.get("delegateDepth") ??
            String(req.headers["x-oa-delegate-depth"] ?? "0"),
          10
        ) || 0
      )

      if (parsedUrl.pathname === "/mcp/q-context") {
        if (method === "tools/list") {
          sendResult({ tools: Q_CONTEXT_MCP_TOOLS })
          return
        }
        if (method === "tools/call") {
          const name = typeof params["name"] === "string" ? params["name"] : ""
          const defaultSid = parsedUrl.searchParams.get("sessionId") ?? undefined
          const rawOut = await dispatchQContextMcpTool(
            this.opts.hostBackend,
            name,
            params["arguments"],
            defaultSid
          )
          const serialized = JSON.stringify(rawOut, null, 2)
          const scrubbedText = redactSecretsForAtif(serialized).text
          let structured: Record<string, unknown> = {}
          try {
            const parsed = JSON.parse(scrubbedText) as unknown
            structured =
              typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : { result: parsed }
          } catch {
            structured = { result: scrubbedText }
          }
          sendResult({
            content: [{ type: "text", text: scrubbedText }],
            structuredContent: structured
          })
          return
        }
      }

      if (parsedUrl.pathname === "/mcp/openagents") {
        if (method === "tools/list") {
          const visibleTools =
            delegateDepth >= 1
              ? HOST_CONTROL_MCP_TOOLS.filter(
                  (t) => !RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS.has(t.name)
                )
              : HOST_CONTROL_MCP_TOOLS
          sendResult({ tools: visibleTools })
          return
        }
        if (method === "tools/call") {
          const name = typeof params["name"] === "string" ? params["name"] : ""
          if (delegateDepth >= 1 && RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS.has(name)) {
            sendError(
              -32602,
              `Refused: tool "${name}" is blocked inside delegated child harnesses (delegateDepth=${delegateDepth}) to prevent recursive delegation loops.`
            )
            return
          }
          const toolOut = await dispatchHostControlMcpTool(
            this.opts.hostBackend,
            name,
            params["arguments"],
            this.opts.getWorkspaceDir()
          )
          sendResult({
            content: [{ type: "text", text: JSON.stringify(toolOut, null, 2) }],
            structuredContent:
              typeof toolOut === "object" && toolOut !== null
                ? (toolOut as Record<string, unknown>)
                : { result: toolOut }
          })
          return
        }
      }

      if (parsedUrl.pathname === "/mcp/gateway") {
        const repoRoot = parsedUrl.searchParams.get("repo") || this.opts.getWorkspaceDir()
        const effective = filterEffectiveMcpServersForHarness({
          servers: this.opts.getManagedServers(),
          repoRoot,
          excludedServerIdsForRepo: this.opts.getExcludedServerIdsForRepo(repoRoot)
        })
        const allowedIds = new Set(effective.map((s) => s.id))
        const activeCustom = (this.opts.customTools ?? []).filter((t) => allowedIds.has(t.serverId))

        if (method === "tools/list") {
          sendResult({
            tools: activeCustom.map((t) => ({
              name: `${t.serverName}_${t.name}`,
              description: t.description,
              inputSchema: t.inputSchema
            }))
          })
          return
        }
        if (method === "tools/call") {
          const reqName = typeof params["name"] === "string" ? params["name"] : ""
          const found = activeCustom.find((t) => `${t.serverName}_${t.name}` === reqName || t.name === reqName)
          if (!found) {
            sendError(-32602, `Tool not enabled for repository ${repoRoot}: ${reqName}`)
            return
          }
          const out = await found.execute(asObj(params["arguments"]) ?? {})
          sendResult({
            content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 2) }]
          })
          return
        }
      }

      sendError(-32601, `Method not found: ${method}`)
    } catch (err) {
      sendError(-32603, err instanceof Error ? err.message : String(err))
    }
  }
}
