import { Cause, Exit, Option } from "effect"
import type * as Schema from "effect/Schema"
import {
  type AuthenticatedPrincipal,
  createPrincipalAuthenticator
} from "./auth.ts"
import {
  decryptVaultPayload,
  encryptVaultPayload,
  extractAuthMetadataFromTokenJson,
  generateAgentId,
  generateRandomToken,
  timingSafeTokenEqual
} from "./crypto.ts"
import type { CloudSandboxController } from "./sandboxManager.ts"
import {
  CreateCloudAgentRequestSchema,
  decodeJsonRequestExit,
  LiftAuthRequestSchema,
  RunnerSyncPayloadSchema,
  SteerCloudAgentRequestSchema
} from "./schemas.ts"
import type { CloudAgentStore } from "./store.ts"
import {
  type CloudAgentAuthStatus,
  type CloudAgentMessage,
  type CloudAgentRecord,
  type CreateCloudAgentInput,
  type LiftedAgyAuthPayload,
  toCloudAgentDetail
} from "./types.ts"

export interface CloudAgentAppConfig {
  readonly apiToken: string
  readonly vaultKey: string
  readonly publicBaseUrl?: string | undefined
  readonly ownerEmail?: string | undefined
  readonly openAgentsOrigin?: string | undefined
  readonly authFetchImpl?: typeof fetch | undefined
}

const DEFAULT_MODEL = "gemini-4-neon-medium"

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type"
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS
    }
  })
}

function getBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? ""
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || null
}

function resolvePublicOrigin(request: Request, configuredBaseUrl?: string): string {
  if (configuredBaseUrl && configuredBaseUrl.trim()) {
    return configuredBaseUrl.trim().replace(/\/+$/, "")
  }
  const url = new URL(request.url)
  const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "")
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host
  return `${proto}://${host}`
}

/**
 * Normalizes both unified Vercel mount paths (`/api/cloud-agents/*`) and
 * direct legacy paths (`/api/*`) to a canonical `/api/*` route while preserving
 * the caller's prefix for generated `runner-sync` callback URLs.
 */
function normalizeCloudAgentPathname(rawPathname: string): {
  readonly canonicalPath: string
  readonly apiPrefix: string
} {
  const trimmed = rawPathname.replace(/\/+$/, "") || "/"
  if (trimmed === "/api/cloud-agents") {
    return { canonicalPath: "/api", apiPrefix: "/api/cloud-agents" }
  }
  if (trimmed.startsWith("/api/cloud-agents/")) {
    return {
      canonicalPath: `/api/${trimmed.slice("/api/cloud-agents/".length)}`,
      apiPrefix: "/api/cloud-agents"
    }
  }
  return { canonicalPath: trimmed, apiPrefix: "/api" }
}

function summarizePromptAsTitle(prompt: string): string {
  const collapsed = prompt
    .replace(/[`*_#>\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!collapsed) return ""
  const words = collapsed.split(" ").slice(0, 6).join(" ").replace(/[,:;.\-!?]+$/, "").trim()
  if (!words) return ""
  const capped = words.length <= 48 ? words : `${words.slice(0, 47).trimEnd()}…`
  return capped.charAt(0).toUpperCase() + capped.slice(1)
}

function deriveAgentName(input: CreateCloudAgentInput): string {
  if (input.name && input.name.trim()) {
    return input.name.trim().slice(0, 80)
  }
  const fromPrompt = summarizePromptAsTitle(input.prompt)
  if (fromPrompt) {
    return fromPrompt
  }
  if (input.repoUrl && input.repoUrl.trim()) {
    const clean = input.repoUrl.trim().replace(/\.git$/, "").replace(/\/+$/, "")
    const repoSlug = clean.split("/").pop()
    if (repoSlug) return repoSlug.slice(0, 60)
  }
  return "Cloud Agent"
}

function buildSandboxName(agentId: string): string {
  return `oa-${agentId.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}`.slice(0, 48)
}

async function decodeRequestBody<A, I>(
  request: Request,
  schema: Schema.Codec<A, I, never, never>
): Promise<{ readonly ok: true; readonly data: A } | { readonly ok: false; readonly response: Response }> {
  const text = await request.text()
  const exit = decodeJsonRequestExit(schema, text)
  if (Exit.isSuccess(exit)) {
    return { ok: true, data: exit.value }
  }
  const failure = Cause.findErrorOption(exit.cause)
  const message = Option.isSome(failure)
    ? failure.value.message
    : "Request body failed schema validation."
  const code = Option.isSome(failure) ? failure.value.code : "schema_mismatch"
  return {
    ok: false,
    response: jsonResponse({ error: message, code }, 400)
  }
}

export function createCloudAgentHandler(deps: {
  readonly store: CloudAgentStore
  readonly sandbox: CloudSandboxController
  readonly config: CloudAgentAppConfig
}) {
  const { store, sandbox, config } = deps
  const authenticate = createPrincipalAuthenticator({
    staticApiToken: config.apiToken,
    ownerEmail: config.ownerEmail,
    openAgentsOrigin: config.openAgentsOrigin,
    fetchImpl: config.authFetchImpl
  })

  async function requirePrincipal(
    request: Request
  ): Promise<{ readonly principal: AuthenticatedPrincipal } | { readonly response: Response }> {
    const token = getBearerToken(request)
    const principal = await authenticate(token)
    if (!principal) {
      return { response: jsonResponse({ error: "Unauthorized" }, 401) }
    }
    return { principal }
  }

  async function loadDecryptedAuth(scopeId: string): Promise<LiftedAgyAuthPayload | null> {
    const blob = await store.getEncryptedAuth(scopeId)
    if (!blob) return null
    const raw = decryptVaultPayload(blob, config.vaultKey)
    return JSON.parse(raw) as LiftedAgyAuthPayload
  }

  return async function handleRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    const url = new URL(request.url)
    const { canonicalPath: pathname, apiPrefix } = normalizeCloudAgentPathname(url.pathname)

    try {
      // GET /api/health (or /api/cloud-agents/health)
      if (request.method === "GET" && pathname === "/api/health") {
        const [vault, baseSnap] = await Promise.all([
          store.getEncryptedAuth(),
          store.getBaseSnapshot()
        ])
        return jsonResponse({
          ok: true,
          service: "openagents-cloud-agent",
          authConfigured: vault !== null,
          baseSnapshotReady: Boolean(baseSnap?.snapshotId),
          agyVersion: baseSnap?.agyVersion ?? null,
          timestamp: new Date().toISOString()
        })
      }

      // POST /api/agents/:id/runner-sync (authenticated via per-agent runnerToken)
      const runnerSyncMatch = pathname.match(/^\/api\/agents\/([^/]+)\/runner-sync$/)
      if (request.method === "POST" && runnerSyncMatch) {
        const agentId = decodeURIComponent(runnerSyncMatch[1]!)
        const scopeId = url.searchParams.get("scope")?.trim() || "default"
        const record = await store.getAgentRecord(agentId, scopeId)
        if (!record) return jsonResponse({ error: "Agent not found" }, 404)
        const bearer = getBearerToken(request)
        if (!bearer || !timingSafeTokenEqual(bearer, record.runnerToken)) {
          return jsonResponse({ error: "Unauthorized runner" }, 401)
        }

        const decoded = await decodeRequestBody(request, RunnerSyncPayloadSchema)
        if (!decoded.ok) return decoded.response
        const payload = decoded.data

        if (payload.action === "keepalive") {
          await sandbox.extendAgentSandbox(record)
          return jsonResponse({ ok: true, extended: true })
        }
        if (payload.action === "idle-sleep") {
          if (record.status !== "running") {
            await sandbox.sleepAgentSandbox(record)
          }
          return jsonResponse({ ok: true, slept: record.status !== "running" })
        }
        let lastEventSeq = record.lastEventSeq
        if (payload.events && payload.events.length > 0) {
          const res = await store.appendAgentEvents(agentId, payload.events, scopeId)
          lastEventSeq = res.lastSeq
        }

        const messages = [...record.messages]
        if (payload.assistantMessage) {
          const incoming = payload.assistantMessage
          const idx = messages.findIndex((m) => m.id === incoming.id)
          const nextMsg: CloudAgentMessage = {
            id: incoming.id,
            role: "assistant",
            content: incoming.content,
            createdAt: idx >= 0 ? messages[idx]!.createdAt : new Date().toISOString(),
            streaming: Boolean(incoming.streaming),
            model: incoming.model ?? record.model,
            ...(incoming.startedAt !== undefined ? { startedAt: incoming.startedAt } : {}),
            ...(incoming.durationSeconds !== undefined
              ? { durationSeconds: incoming.durationSeconds }
              : {}),
            ...(incoming.thought !== undefined ? { thought: incoming.thought } : {}),
            ...(incoming.focus !== undefined ? { focus: incoming.focus } : {}),
            ...(incoming.activity !== undefined ? { activity: incoming.activity } : {}),
            ...(incoming.toolCalls !== undefined ? { toolCalls: incoming.toolCalls } : {}),
            ...(incoming.planSteps !== undefined ? { planSteps: incoming.planSteps } : {}),
            ...(incoming.error !== undefined ? { error: incoming.error } : {})
          }
          if (idx >= 0) {
            messages[idx] = nextMsg
          } else {
            messages.push(nextMsg)
          }
        }

        const updated: CloudAgentRecord = {
          ...record,
          status: payload.status ?? record.status,
          agyConversationId:
            payload.agyConversationId !== undefined
              ? payload.agyConversationId
              : record.agyConversationId,
          activeActivity:
            payload.activeActivity !== undefined
              ? payload.activeActivity
              : record.activeActivity,
          lastError:
            payload.lastError !== undefined ? payload.lastError : record.lastError,
          gitSummary:
            payload.gitSummary !== undefined ? payload.gitSummary : record.gitSummary,
          messages,
          lastEventSeq,
          updatedAt: new Date().toISOString()
        }
        await store.saveAgentRecord(updated, scopeId)
        return jsonResponse({ ok: true, lastEventSeq })
      }

      // All remaining endpoints authenticate via OpenAgents Account Bearer OR static API token.
      const authResult = await requirePrincipal(request)
      if ("response" in authResult) return authResult.response
      const { scopeId } = authResult.principal

      // GET /api/auth/status
      if (request.method === "GET" && pathname === "/api/auth/status") {
        const blob = await store.getEncryptedAuth(scopeId)
        const status: CloudAgentAuthStatus = blob
          ? {
              configured: true,
              email: blob.metadata.email,
              projectId: blob.metadata.projectId,
              region: blob.metadata.region,
              authMethod: blob.metadata.authMethod,
              sourceHost: blob.metadata.sourceHost,
              githubConfigured: Boolean(blob.metadata.githubConfigured),
              githubUser: blob.metadata.githubUser ?? null,
              updatedAt: blob.metadata.updatedAt
            }
          : {
              configured: false,
              email: null,
              projectId: null,
              region: null,
              authMethod: null,
              sourceHost: null,
              githubConfigured: false,
              githubUser: null,
              updatedAt: null
            }
        return jsonResponse(status)
      }

      // POST /api/auth/lift
      if (request.method === "POST" && pathname === "/api/auth/lift") {
        const decoded = await decodeRequestBody(request, LiftAuthRequestSchema)
        if (!decoded.ok) return decoded.response
        const body = decoded.data

        let existingAuth: LiftedAgyAuthPayload | null = null
        try {
          existingAuth = await loadDecryptedAuth(scopeId)
        } catch (_decryptErr) {
          existingAuth = null
        }

        const incomingGithubToken =
          typeof body.githubToken === "string" && body.githubToken.trim()
            ? body.githubToken.trim()
            : null
        const githubToken = incomingGithubToken ?? existingAuth?.githubToken ?? null
        const githubUser =
          incomingGithubToken
            ? typeof body.githubUser === "string" && body.githubUser.trim()
              ? body.githubUser.trim()
              : null
            : typeof body.githubUser === "string" && body.githubUser.trim()
              ? body.githubUser.trim()
              : (existingAuth?.metadata.githubUser ?? null)
        const baseMetadata = extractAuthMetadataFromTokenJson(
          body.tokenPayloadJson,
          typeof body.sourceHost === "string" ? body.sourceHost : null
        )
        const metadata = {
          ...baseMetadata,
          githubConfigured: Boolean(githubToken),
          githubUser
        }
        const payload: LiftedAgyAuthPayload = {
          tokenPayloadJson: body.tokenPayloadJson,
          configJson: typeof body.configJson === "string" ? body.configJson : null,
          githubToken,
          metadata
        }
        const encrypted = encryptVaultPayload(
          JSON.stringify(payload),
          config.vaultKey,
          metadata
        )
        await store.saveEncryptedAuth(encrypted, scopeId)
        return jsonResponse({
          ok: true,
          configured: true,
          email: metadata.email,
          projectId: metadata.projectId,
          region: metadata.region,
          authMethod: metadata.authMethod,
          sourceHost: metadata.sourceHost,
          githubConfigured: metadata.githubConfigured,
          githubUser: metadata.githubUser,
          updatedAt: metadata.updatedAt
        })
      }

      // POST /api/sandbox/warm
      if (request.method === "POST" && pathname === "/api/sandbox/warm") {
        const meta = await sandbox.warmBaseSandbox()
        await store.saveBaseSnapshot(meta)
        return jsonResponse({ ok: true, ...meta })
      }

      // GET /api/agents
      if (request.method === "GET" && pathname === "/api/agents") {
        const agents = await store.listAgentSummaries(scopeId)
        return jsonResponse({ agents })
      }

      // POST /api/agents
      if (request.method === "POST" && pathname === "/api/agents") {
        const decoded = await decodeRequestBody(request, CreateCloudAgentRequestSchema)
        if (!decoded.ok) return decoded.response
        const body = decoded.data
        const prompt = body.prompt.trim()
        if (!prompt) {
          return jsonResponse({ error: "prompt is required.", code: "schema_mismatch" }, 400)
        }
        const auth = await loadDecryptedAuth(scopeId)
        if (!auth) {
          return jsonResponse(
            {
              error:
                "Antigravity credentials have not been lifted yet. Run 'Sync Antigravity Auth' on Desktop or 'pnpm run cloud-agent:lift-auth'."
            },
            412
          )
        }

        const now = new Date().toISOString()
        const id = generateAgentId()
        const model = body.model?.trim() ? body.model.trim() : DEFAULT_MODEL
        const repoUrl = body.repoUrl?.trim() ? body.repoUrl.trim() : null
        const userMsg: CloudAgentMessage = {
          id: `usr_${Date.now().toString(36)}`,
          role: "user",
          content: prompt,
          createdAt: now
        }
        const record: CloudAgentRecord = {
          id,
          name: deriveAgentName({
            name: body.name,
            prompt,
            repoUrl: repoUrl ?? undefined,
            model
          }),
          status: "creating",
          sandboxName: buildSandboxName(id),
          repoUrl,
          model,
          agyConversationId: null,
          activeActivity: "Starting sandbox...",
          lastError: null,
          runnerToken: generateRandomToken(32),
          createdAt: now,
          updatedAt: now,
          messages: [userMsg],
          lastEventSeq: 0,
          gitSummary: null
        }

        await store.saveAgentRecord(record, scopeId)
        const { lastSeq } = await store.appendAgentEvents(
          id,
          [
            {
              kind: "status",
              status: "creating",
              label: "Starting sandbox...",
              timestamp: now
            },
            {
              kind: "user_message",
              text: prompt,
              messageId: userMsg.id,
              timestamp: now
            }
          ],
          scopeId
        )

        const origin = resolvePublicOrigin(request, config.publicBaseUrl)
        const syncUrl = `${origin}${apiPrefix}/agents/${encodeURIComponent(id)}/runner-sync?scope=${encodeURIComponent(scopeId)}`
        const baseSnapshot = await store.getBaseSnapshot()

        try {
          await sandbox.provisionAgentSandbox({
            record,
            auth,
            syncUrl,
            initialPrompt: prompt,
            baseSnapshot
          })
          const runningRecord: CloudAgentRecord = {
            ...record,
            status: "running",
            activeActivity: "Running in sandbox...",
            lastEventSeq: lastSeq,
            updatedAt: new Date().toISOString()
          }
          await store.saveAgentRecord(runningRecord, scopeId)
          return jsonResponse({ agent: toCloudAgentDetail(runningRecord) }, 201)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const failedRecord: CloudAgentRecord = {
            ...record,
            status: "error",
            activeActivity: null,
            lastError: msg,
            lastEventSeq: lastSeq,
            updatedAt: new Date().toISOString()
          }
          await store.saveAgentRecord(failedRecord, scopeId)
          return jsonResponse(
            { error: msg, agent: toCloudAgentDetail(failedRecord) },
            502
          )
        }
      }

      // Agent-specific routes: /api/agents/:id[/action]
      const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)(?:\/([^/]+))?$/)
      if (agentMatch) {
        const agentId = decodeURIComponent(agentMatch[1]!)
        const action = agentMatch[2] ? decodeURIComponent(agentMatch[2]) : null
        const record = await store.getAgentRecord(agentId, scopeId)
        if (!record) return jsonResponse({ error: "Agent not found" }, 404)

        if (!action && request.method === "GET") {
          return jsonResponse({ agent: toCloudAgentDetail(record) })
        }

        if (!action && request.method === "DELETE") {
          await sandbox.deleteAgentSandbox(record)
          await store.deleteAgent(agentId, scopeId)
          return jsonResponse({ ok: true, id: agentId })
        }

        if (action === "events" && request.method === "GET") {
          const afterParam = Number.parseInt(url.searchParams.get("after") ?? "0", 10)
          const afterSeq = Number.isFinite(afterParam) && afterParam > 0 ? afterParam : 0
          const events = await store.getAgentEvents(agentId, afterSeq, scopeId)
          return jsonResponse({
            events,
            lastSeq: record.lastEventSeq,
            status: record.status,
            activeActivity: record.activeActivity,
            agent: toCloudAgentDetail(record)
          })
        }

        if (action === "steer" && request.method === "POST") {
          const decoded = await decodeRequestBody(request, SteerCloudAgentRequestSchema)
          if (!decoded.ok) return decoded.response
          const body = decoded.data
          const prompt = body.prompt.trim()
          if (!prompt) {
            return jsonResponse({ error: "prompt is required.", code: "schema_mismatch" }, 400)
          }
          const auth = await loadDecryptedAuth(scopeId)
          if (!auth) {
            return jsonResponse(
              { error: "Antigravity credentials are not configured in cloud vault." },
              412
            )
          }

          const now = new Date().toISOString()
          const userMsg: CloudAgentMessage = {
            id: `usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            role: "user",
            content: prompt,
            createdAt: now
          }
          const { lastSeq } = await store.appendAgentEvents(
            agentId,
            [
              {
                kind: "user_message",
                text: prompt,
                messageId: userMsg.id,
                timestamp: now
              }
            ],
            scopeId
          )
          const nextModel = body.model?.trim() ? body.model.trim() : record.model
          const updated: CloudAgentRecord = {
            ...record,
            model: nextModel,
            status: "running",
            activeActivity: body.interrupt
              ? "Interrupting and applying steer..."
              : "Delivering steer to sandbox...",
            lastError: null,
            messages: [...record.messages, userMsg],
            lastEventSeq: lastSeq,
            updatedAt: now
          }
          await store.saveAgentRecord(updated, scopeId)

          const origin = resolvePublicOrigin(request, config.publicBaseUrl)
          const syncUrl = `${origin}${apiPrefix}/agents/${encodeURIComponent(agentId)}/runner-sync?scope=${encodeURIComponent(scopeId)}`

          await sandbox.steerAgentSandbox({
            record: updated,
            auth,
            syncUrl,
            prompt,
            model: nextModel,
            interrupt: Boolean(body.interrupt)
          })
          return jsonResponse({ ok: true, agent: toCloudAgentDetail(updated) })
        }

        if (action === "stop" && request.method === "POST") {
          await sandbox.stopAgentSandbox(record)
          const now = new Date().toISOString()
          const { lastSeq } = await store.appendAgentEvents(
            agentId,
            [
              {
                kind: "status",
                status: "ready",
                label: "Stop requested",
                timestamp: now
              }
            ],
            scopeId
          )
          const updated: CloudAgentRecord = {
            ...record,
            status: "ready",
            activeActivity: null,
            lastEventSeq: lastSeq,
            updatedAt: now
          }
          await store.saveAgentRecord(updated, scopeId)
          return jsonResponse({ ok: true, agent: toCloudAgentDetail(updated) })
        }

        if (action === "diff" && request.method === "GET") {
          const diffResult = await sandbox.getAgentSandboxDiff(record)
          if (diffResult.gitSummary) {
            await store.saveAgentRecord(
              {
                ...record,
                gitSummary: diffResult.gitSummary,
                updatedAt: new Date().toISOString()
              },
              scopeId
            )
          }
          return jsonResponse(diffResult)
        }
      }

      return jsonResponse({ error: "Not found", path: pathname }, 404)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return jsonResponse({ error: msg }, 500)
    }
  }
}
