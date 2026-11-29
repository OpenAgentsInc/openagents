import { LAUNCH_TARGET_MS, computeCountdown } from "../pages/HomePage.ts"

export interface WebMcpToolAnnotations {
  readonly readOnlyHint: boolean
  readonly consequentialHint: boolean
  readonly untrustedContentHint: boolean
  readonly destructiveHint: boolean
  readonly idempotentHint: boolean
}

export interface WebMcpToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly annotations: WebMcpToolAnnotations
  readonly execute: (
    input: unknown,
    client?: { readonly signal?: AbortSignal | undefined }
  ) => Promise<unknown>
}

export interface WebMcpModelContext {
  readonly registerTool: (
    tool: WebMcpToolDefinition,
    options?: { readonly signal?: AbortSignal | undefined }
  ) => unknown
  readonly waitForToolsUntil?: ((promise: Promise<unknown>) => void) | undefined
}

declare global {
  interface Document {
    readonly modelContext?: WebMcpModelContext | undefined
  }
  interface Navigator {
    readonly modelContext?: WebMcpModelContext | undefined
  }
}

const ALLOWED_NAV_PATHS = new Set([
  "/",
  "/docs",
  "/docs/mcp",
  "/docs/api",
  "/pricing",
  "/about",
  "/contact",
  "/privacy",
  "/terms",
  "/login",
  "/chat",
  "/projects",
  "/pull-requests",
  "/issues",
  "/environments",
  "/teams",
  "/settings"
])

/**
 * Registers OpenAgents WebMCP tools directly via `document.modelContext.registerTool({...})`
 * (with trailing `navigator.modelContext` compatibility fallback) so both live browser agents
 * and static WebMCP code analyzers inspect each tool's literal name, schema, and annotations.
 */
export const registerOpenAgentsWebMcp = (
  options?: {
    readonly context?: WebMcpModelContext | undefined
    readonly originResolver?: (() => string) | undefined
    readonly fetchFn?: typeof fetch | undefined
    readonly navigateFn?: ((path: string) => void) | undefined
  }
): (() => void) => {
  const originResolver =
    options?.originResolver ??
    (() => (typeof window !== "undefined" ? window.location.origin : "https://openagents.com"))
  const fetchFn = options?.fetchFn ?? fetch
  const navigateFn =
    options?.navigateFn ??
    ((targetPath: string) => {
      if (typeof window !== "undefined") {
        window.location.assign(targetPath)
      }
    })

  const controller = new AbortController()
  const regOptions = { signal: controller.signal }

  const registerOn = (target: WebMcpModelContext, useDirectDocument: boolean) => {
    const registrations: Array<Promise<unknown>> = []
    const track = (fn: () => unknown) => {
      try {
        registrations.push(Promise.resolve(fn()).catch(() => undefined))
      } catch {
        // Ignore synchronous registration errors so page boot never fails.
      }
    }

    if (useDirectDocument && typeof document !== "undefined" && document.modelContext) {
      track(() =>
        document.modelContext!.registerTool(
          {
            name: "openagents_get_product_info",
            description:
              "Return OpenAgents v1.0.0 product overview, live launch countdown remaining, and canonical machine-readable discovery endpoints (MCP, OpenAPI, ARD, llms.txt, pricing, and docs).",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              properties: {}
            },
            annotations: {
              readOnlyHint: true,
              consequentialHint: false,
              untrustedContentHint: false,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async () => {
              const origin = originResolver().replace(/\/+$/, "")
              return {
                product: "OpenAgents",
                tagline: "One agent workspace for web, mobile & desktop",
                version: "1.0.0",
                launchTargetIso: new Date(LAUNCH_TARGET_MS).toISOString(),
                countdown: computeCountdown(Date.now()),
                currentPath: typeof window !== "undefined" ? window.location.pathname : "/",
                endpoints: {
                  docs: `${origin}/docs`,
                  mcpDocs: `${origin}/docs/mcp`,
                  apiDocs: `${origin}/docs/api`,
                  pricing: `${origin}/pricing`,
                  llmsTxt: `${origin}/llms.txt`,
                  openApi: `${origin}/openapi.json`,
                  ardCatalog: `${origin}/.well-known/ard.json`,
                  aiCatalog: `${origin}/.well-known/ai-catalog.json`,
                  mcpServer: `${origin}/mcp`,
                  mcpGateway: `${origin}/mcp/gateway`,
                  mcpServerCard: `${origin}/mcp/server-card`,
                  authGuide: `${origin}/auth.md`,
                  nlWebAsk: `${origin}/ask`
                }
              }
            }
          },
          regOptions
        )
      )

      track(() =>
        document.modelContext!.registerTool(
          {
            name: "openagents_get_workspace_status",
            description:
              "Inspect live OpenAgents control-plane health (/api/health) and current browser session authentication status (/api/auth/me) without mutating workspace state.",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              properties: {}
            },
            annotations: {
              readOnlyHint: true,
              consequentialHint: false,
              untrustedContentHint: false,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async (_input, client) => {
              const origin = originResolver().replace(/\/+$/, "")
              const reqInit: RequestInit = {
                credentials: "same-origin",
                headers: { accept: "application/json" },
                ...(client?.signal ? { signal: client.signal } : {})
              }
              const [healthRes, authRes] = await Promise.all([
                fetchFn(`${origin}/api/health`, reqInit),
                fetchFn(`${origin}/api/auth/me`, reqInit)
              ])
              return {
                healthStatus: healthRes.status,
                health: healthRes.ok ? await healthRes.json().catch(() => null) : null,
                authStatus: authRes.status,
                auth: authRes.ok ? await authRes.json().catch(() => null) : null
              }
            }
          },
          regOptions
        )
      )

      track(() =>
        document.modelContext!.registerTool(
          {
            name: "openagents_list_conversations",
            description:
              "List conversations in the currently signed-in OpenAgents browser session via GET /api/v2/conversations, or report sign-in instructions when unauthenticated.",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              properties: {
                limit: {
                  type: "integer",
                  minimum: 1,
                  maximum: 100,
                  description: "Maximum number of conversations to return (default 20)."
                },
                archived: {
                  type: "boolean",
                  description: "Include archived conversations when true."
                }
              }
            },
            annotations: {
              readOnlyHint: true,
              consequentialHint: false,
              untrustedContentHint: true,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async (input, client) => {
              const origin = originResolver().replace(/\/+$/, "")
              const args = (typeof input === "object" && input !== null ? input : {}) as {
                readonly limit?: unknown
                readonly archived?: unknown
              }
              const params = new URLSearchParams()
              if (typeof args.limit === "number" && Number.isFinite(args.limit)) {
                params.set("limit", String(Math.max(1, Math.min(100, Math.floor(args.limit)))))
              } else {
                params.set("limit", "20")
              }
              if (typeof args.archived === "boolean") {
                params.set("archived", String(args.archived))
              }
              const res = await fetchFn(`${origin}/api/v2/conversations?${params.toString()}`, {
                credentials: "same-origin",
                headers: { accept: "application/json" },
                ...(client?.signal ? { signal: client.signal } : {})
              })
              if (res.status === 401 || res.status === 403) {
                return {
                  authenticated: false,
                  status: res.status,
                  signInUrl: `${origin}/login`,
                  authGuideUrl: `${origin}/auth.md`
                }
              }
              return {
                authenticated: true,
                status: res.status,
                data: await res.json().catch(() => ({}))
              }
            }
          },
          regOptions
        )
      )

      track(() =>
        document.modelContext!.registerTool(
          {
            name: "openagents_navigate",
            description:
              "Navigate the current OpenAgents browser tab to a canonical same-origin page (such as /docs, /docs/mcp, /docs/api, /pricing, /about, /contact, /login, /chat, /projects, or /settings).",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              required: ["path"],
              properties: {
                path: {
                  type: "string",
                  enum: [
                    "/",
                    "/docs",
                    "/docs/mcp",
                    "/docs/api",
                    "/pricing",
                    "/about",
                    "/contact",
                    "/privacy",
                    "/terms",
                    "/login",
                    "/chat",
                    "/projects",
                    "/environments",
                    "/teams",
                    "/settings"
                  ],
                  description: "Canonical OpenAgents path to open."
                }
              }
            },
            annotations: {
              readOnlyHint: false,
              consequentialHint: false,
              untrustedContentHint: false,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async (input) => {
              const args = (typeof input === "object" && input !== null ? input : {}) as {
                readonly path?: unknown
              }
              const targetPath = typeof args.path === "string" ? args.path.trim() : ""
              if (!ALLOWED_NAV_PATHS.has(targetPath)) {
                return { navigated: false, error: `Unsupported path "${targetPath}".` }
              }
              navigateFn(targetPath)
              return { navigated: true, path: targetPath }
            }
          },
          regOptions
        )
      )
    } else {
      track(() =>
        target.registerTool(
          {
            name: "openagents_get_product_info",
            description:
              "Return OpenAgents v1.0.0 product overview, live launch countdown remaining, and canonical machine-readable discovery endpoints (MCP, OpenAPI, ARD, llms.txt, pricing, and docs).",
            inputSchema: { type: "object", additionalProperties: false, properties: {} },
            annotations: {
              readOnlyHint: true,
              consequentialHint: false,
              untrustedContentHint: false,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async () => {
              const origin = originResolver().replace(/\/+$/, "")
              return {
                product: "OpenAgents",
                tagline: "One agent workspace for web, mobile & desktop",
                version: "1.0.0",
                launchTargetIso: new Date(LAUNCH_TARGET_MS).toISOString(),
                countdown: computeCountdown(Date.now()),
                endpoints: {
                  docs: `${origin}/docs`,
                  mcpDocs: `${origin}/docs/mcp`,
                  apiDocs: `${origin}/docs/api`,
                  pricing: `${origin}/pricing`,
                  llmsTxt: `${origin}/llms.txt`,
                  openApi: `${origin}/openapi.json`,
                  mcpServer: `${origin}/mcp`,
                  mcpGateway: `${origin}/mcp/gateway`
                }
              }
            }
          },
          regOptions
        )
      )
      track(() =>
        target.registerTool(
          {
            name: "openagents_get_workspace_status",
            description:
              "Inspect live OpenAgents control-plane health (/api/health) and current browser session authentication status (/api/auth/me) without mutating workspace state.",
            inputSchema: { type: "object", additionalProperties: false, properties: {} },
            annotations: {
              readOnlyHint: true,
              consequentialHint: false,
              untrustedContentHint: false,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async (_input, client) => {
              const origin = originResolver().replace(/\/+$/, "")
              const reqInit: RequestInit = {
                credentials: "same-origin",
                headers: { accept: "application/json" },
                ...(client?.signal ? { signal: client.signal } : {})
              }
              const [healthRes, authRes] = await Promise.all([
                fetchFn(`${origin}/api/health`, reqInit),
                fetchFn(`${origin}/api/auth/me`, reqInit)
              ])
              return {
                healthStatus: healthRes.status,
                health: healthRes.ok ? await healthRes.json().catch(() => null) : null,
                authStatus: authRes.status,
                auth: authRes.ok ? await authRes.json().catch(() => null) : null
              }
            }
          },
          regOptions
        )
      )
      track(() =>
        target.registerTool(
          {
            name: "openagents_list_conversations",
            description:
              "List conversations in the currently signed-in OpenAgents browser session via GET /api/v2/conversations, or report sign-in instructions when unauthenticated.",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              properties: {
                limit: { type: "integer", minimum: 1, maximum: 100 },
                archived: { type: "boolean" }
              }
            },
            annotations: {
              readOnlyHint: true,
              consequentialHint: false,
              untrustedContentHint: true,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async (input, client) => {
              const origin = originResolver().replace(/\/+$/, "")
              const args = (typeof input === "object" && input !== null ? input : {}) as {
                readonly limit?: unknown
                readonly archived?: unknown
              }
              const params = new URLSearchParams()
              params.set(
                "limit",
                typeof args.limit === "number" && Number.isFinite(args.limit)
                  ? String(Math.max(1, Math.min(100, Math.floor(args.limit))))
                  : "20"
              )
              if (typeof args.archived === "boolean") params.set("archived", String(args.archived))
              const res = await fetchFn(`${origin}/api/v2/conversations?${params.toString()}`, {
                credentials: "same-origin",
                headers: { accept: "application/json" },
                ...(client?.signal ? { signal: client.signal } : {})
              })
              if (res.status === 401 || res.status === 403) {
                return { authenticated: false, status: res.status, signInUrl: `${origin}/login` }
              }
              return { authenticated: true, status: res.status, data: await res.json().catch(() => ({})) }
            }
          },
          regOptions
        )
      )
      track(() =>
        target.registerTool(
          {
            name: "openagents_navigate",
            description:
              "Navigate the current OpenAgents browser tab to a canonical same-origin page (such as /docs, /docs/mcp, /docs/api, /pricing, /about, /contact, /login, /chat, /projects, or /settings).",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              required: ["path"],
              properties: {
                path: {
                  type: "string",
                  enum: Array.from(ALLOWED_NAV_PATHS)
                }
              }
            },
            annotations: {
              readOnlyHint: false,
              consequentialHint: false,
              untrustedContentHint: false,
              destructiveHint: false,
              idempotentHint: true
            },
            execute: async (input) => {
              const args = (typeof input === "object" && input !== null ? input : {}) as {
                readonly path?: unknown
              }
              const targetPath = typeof args.path === "string" ? args.path.trim() : ""
              if (!ALLOWED_NAV_PATHS.has(targetPath)) {
                return { navigated: false, error: `Unsupported path "${targetPath}".` }
              }
              navigateFn(targetPath)
              return { navigated: true, path: targetPath }
            }
          },
          regOptions
        )
      )
    }

    try {
      target.waitForToolsUntil?.(Promise.all(registrations))
    } catch {
      // Ignore optional waitForToolsUntil failures.
    }
  }

  if (options?.context) {
    registerOn(options.context, false)
    return () => {
      controller.abort()
    }
  }

  if (typeof document !== "undefined" && typeof document.modelContext?.registerTool === "function") {
    registerOn(document.modelContext, true)
    return () => {
      controller.abort()
    }
  }

  if (typeof navigator !== "undefined" && typeof navigator.modelContext?.registerTool === "function") {
    registerOn(navigator.modelContext, false)
    return () => {
      controller.abort()
    }
  }

  return () => undefined
}
