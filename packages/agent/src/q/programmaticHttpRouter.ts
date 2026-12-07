// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q loopback /v1/* HTTP, SSE, and OpenAI-compatible router)
/**
 * Loopback `/v1/*` HTTP, SSE & OpenAI-Compatible Router for Agent Q
 * (`packages/agent/src/q/programmaticHttpRouter.ts`).
 */
import { randomUUID } from "node:crypto"
import type http from "node:http"
import {
  AGENT_Q_MODEL_ID,
  AGENT_Q_MODEL_OPTION_ID
} from "../agentQProviderPlugin.ts"
import type {
  AgentQConnectedHostSummary,
  AgentQControlStatus,
  AgentQExternalDelegateRequest,
  AgentQExternalDelegateResponse,
  AgentQExternalDelegatesStatus,
  AgentQRoutingSnapshot,
  AgentQSessionDetail,
  AgentQSessionSummary,
  AgentQStreamEvent,
  AgentQTurnRequest,
  AgentQTurnResult,
  AgentQUiControlCommand
} from "./programmaticTypes.ts"
import type { QSymbolicStateLedger } from "./symbolicLedger.ts"

export interface ProgrammaticControlHttpSurface {
  readonly getStatus: () => AgentQControlStatus
  readonly listModels: () => Promise<ReadonlyArray<Record<string, unknown>>>
  readonly listConnectedHosts?:
    | ((opts?: { readonly force?: boolean | undefined }) => Promise<ReadonlyArray<AgentQConnectedHostSummary>>)
    | undefined
  readonly getRoutingSnapshot?: ((conversationId?: string | undefined) => AgentQRoutingSnapshot) | undefined
  readonly qualifyInferenceHost?: ((hostIdOrUrl?: string | undefined) => Promise<Record<string, unknown>>) | undefined
  readonly uiControl: (cmd: AgentQUiControlCommand) => Promise<Record<string, unknown>>
  readonly listSessions: () => ReadonlyArray<AgentQSessionSummary>
  readonly createSession: (opts?: {
    readonly id?: string | undefined
    readonly model?: string | undefined
    readonly cwd?: string | undefined
    readonly title?: string | undefined
    readonly syncUi?: boolean | undefined
  }) => AgentQSessionSummary
  readonly getSession: (conversationOrSessionId: string) => AgentQSessionDetail | null
  readonly getLedger: (conversationOrSessionId?: string) => {
    readonly sessionId: string | null
    readonly conversationId: string | null
    readonly ledgerPath: string | null
    readonly ledger: QSymbolicStateLedger | null
    readonly epochLedgerXml: string | null
  }
  readonly subscribeSessionEvents: (
    conversationId: string,
    listener: (ev: AgentQStreamEvent) => void
  ) => () => void
  readonly runTurn: (req: AgentQTurnRequest) => Promise<AgentQTurnResult>
  readonly steer: (input: {
    readonly conversationId?: string | undefined
    readonly message: string
    readonly model?: string | undefined
    readonly syncUi?: boolean | undefined
  }) => Promise<{ readonly ok: boolean; readonly conversationId: string }>
  readonly interrupt: (conversationId?: string) => Promise<{
    readonly ok: true
    readonly conversationId: string
  }>
  readonly replyPermission: (
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ) => Promise<boolean>
  readonly replyQuestion: (
    formId: string,
    answer: Record<string, string | number | boolean | ReadonlyArray<string>>,
    sessionId?: string
  ) => Promise<boolean>
  readonly synthesizeInteraction?: (input: {
    readonly conversationOrSessionId?: string | undefined
    readonly guidance?: string | undefined
    readonly channel?: "in_app" | "email" | "slack" | "sms" | "mcp_push" | undefined
    readonly sessionTainted?: boolean | undefined
    readonly confirmTaintedSend?: boolean | undefined
  }) => unknown
  readonly resolveInteraction?: (input: {
    readonly conversationOrSessionId: string
    readonly interaction: {
      readonly interactionId: string
      readonly title: string
      readonly prompt: string
      readonly choices: ReadonlyArray<{
        readonly id: string
        readonly label: string
        readonly description?: string | undefined
        readonly recommended?: boolean | undefined
        readonly requireReason?: boolean | undefined
      }>
    }
    readonly resolution: {
      readonly channel: "in_app" | "email" | "slack" | "sms" | "mcp_push"
      readonly respondentLabel: string
      readonly choiceId?: string | undefined
      readonly choiceLabel?: string | undefined
      readonly freeformText?: string | undefined
    }
    readonly resumeNow?: boolean | undefined
    readonly syncUi?: boolean | undefined
  }) => Promise<unknown>
  readonly inferControl?: {
    readonly connectInvite: (input: {
      readonly invite: string
      readonly sessionId?: string | undefined
    }) => Promise<Record<string, unknown>>
    readonly disconnect: (input?: {
      readonly sessionId?: string | undefined
    }) => Promise<Record<string, unknown>> | Record<string, unknown>
    readonly status: (input?: {
      readonly sessionId?: string | undefined
    }) => Promise<Record<string, unknown>> | Record<string, unknown>
  } | undefined
  readonly listFastPathRules?: (() => unknown) | undefined
  readonly registerFastPathRule?: ((rawRule: unknown) => unknown) | undefined
  readonly updateFastPathRule?: (
    id: string,
    patch: { readonly mode?: "disabled" | "shadow" | "active" | undefined; readonly priority?: number | undefined }
  ) => unknown
  readonly removeFastPathRule?: ((id: string) => unknown) | undefined
  readonly testFastPathPrompt?: ((input: {
    readonly prompt: string
    readonly cwd?: string | undefined
    readonly conversationId?: string | undefined
    readonly hasActiveSubgoals?: boolean | undefined
    readonly evalOrTbenchProfile?: boolean | undefined
  }) => Promise<unknown>) | undefined
  readonly getFastPathTelemetry?: (() => unknown) | undefined
  readonly verifyFastPathRules?: (() => unknown) | undefined
  readonly mineFastPathCandidates?: ((opts?: {
    readonly minTtftMs?: number | undefined
    readonly minCount?: number | undefined
  }) => unknown) | undefined
  readonly tbench?: {
    readonly listTasks: (opts?: {
      readonly suite?: "auto" | "tb4" | "tb2" | undefined
      readonly filter?: string | undefined
    }) => ReadonlyArray<unknown>
    readonly listActiveSessions: () => ReadonlyArray<{
      readonly trialId: string
      readonly conversationId: string
      readonly containerName: string
      readonly imageTag: string
      readonly containerWorkdir: string
      readonly startedAtMs: number
      readonly task: {
        readonly id: string
        readonly slug: string
        readonly suiteLabel: string
        readonly category: string
        readonly difficulty: string
      }
      readonly lastVerification: unknown
    }>
  } | undefined
  readonly getDelegatesStatus?: (() => Promise<AgentQExternalDelegatesStatus>) | undefined
  readonly delegate?: ((
    req: AgentQExternalDelegateRequest
  ) => Promise<AgentQExternalDelegateResponse>) | undefined
}

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

export async function dispatchProgrammaticHttpRequest(
  surface: ProgrammaticControlHttpSurface,
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<boolean> {
  const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1")
  const pathname = parsedUrl.pathname
  if (!pathname.startsWith("/v1/") && pathname !== "/v1") {
    return false
  }

  const sendJson = (status: number, body: unknown): void => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    })
    res.end(`${JSON.stringify(body)}\n`)
  }

  const readJsonBody = async (): Promise<Record<string, unknown>> => {
    const chunks: Array<Buffer> = []
    let total = 0
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += b.byteLength
      if (total > 8 * 1024 * 1024) {
        throw new Error("Payload Too Large")
      }
      chunks.push(b)
    }
    if (total === 0) return {}
    const raw = Buffer.concat(chunks).toString("utf8").trim()
    if (!raw) return {}
    return asObj(JSON.parse(raw)) ?? {}
  }

  try {
    if (req.method === "GET" && pathname === "/v1/status") {
      sendJson(200, surface.getStatus())
      return true
    }

    if (req.method === "GET" && pathname === "/v1/models") {
      const models = await surface.listModels()
      sendJson(200, {
        object: "list",
        data: models.map((m) => ({
          id: String(m["id"] ?? AGENT_Q_MODEL_OPTION_ID),
          object: "model",
          owned_by: "openagents",
          ...m
        })),
        models
      })
      return true
    }

    if (req.method === "POST" && pathname === "/v1/ui/control") {
      const body = await readJsonBody()
      const action = typeof body["action"] === "string" ? body["action"] : ""
      if (action === "select_model") {
        sendJson(
          200,
          await surface.uiControl({
            action: "select_model",
            model: typeof body["model"] === "string" ? body["model"] : AGENT_Q_MODEL_OPTION_ID
          })
        )
        return true
      }
      if (action === "select_conversation") {
        sendJson(
          200,
          await surface.uiControl({
            action: "select_conversation",
            conversationId: typeof body["conversationId"] === "string" ? body["conversationId"] : ""
          })
        )
        return true
      }
      if (action === "set_cwd") {
        sendJson(
          200,
          await surface.uiControl({
            action: "set_cwd",
            cwd: typeof body["cwd"] === "string" ? body["cwd"] : ""
          })
        )
        return true
      }
      if (action === "set_inference_target") {
        sendJson(
          200,
          await surface.uiControl({
            action: "set_inference_target",
            target: typeof body["target"] === "string" ? body["target"] : "local",
            ...(typeof body["conversationId"] === "string" ? { conversationId: body["conversationId"] } : {})
          })
        )
        return true
      }
      if (action === "set_execution_target") {
        sendJson(
          200,
          await surface.uiControl({
            action: "set_execution_target",
            target: typeof body["target"] === "string" ? body["target"] : "local",
            ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
            ...(typeof body["conversationId"] === "string" ? { conversationId: body["conversationId"] } : {})
          })
        )
        return true
      }
      if (action === "new_chat" || action === "focus_window") {
        sendJson(200, await surface.uiControl({ action }))
        return true
      }
      sendJson(400, { ok: false, error: `Unsupported ui control action: ${action}` })
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/hosts") {
      const force = parsedUrl.searchParams.get("refresh") === "1" || parsedUrl.searchParams.get("force") === "1"
      const convId = parsedUrl.searchParams.get("conversationId") ?? undefined
      const hosts = surface.listConnectedHosts ? await surface.listConnectedHosts({ force }) : []
      const routing = surface.getRoutingSnapshot ? surface.getRoutingSnapshot(convId) : null
      sendJson(200, { ok: true, hosts, routing })
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/hosts/qualify") {
      const body = await readJsonBody()
      const target = typeof body["host"] === "string" ? body["host"] : typeof body["hostId"] === "string" ? body["hostId"] : undefined
      if (!surface.qualifyInferenceHost) {
        sendJson(501, { ok: false, error: "Host qualification is unavailable on this surface." })
        return true
      }
      const result = await surface.qualifyInferenceHost(target)
      sendJson(result["ok"] === false ? 502 : 200, result)
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/sessions") {
      sendJson(200, { ok: true, sessions: surface.listSessions() })
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/sessions") {
      const body = await readJsonBody()
      const session = surface.createSession({
        ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
        ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
        ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
        ...(typeof body["title"] === "string" ? { title: body["title"] } : {}),
        ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {})
      })
      if (typeof body["prompt"] === "string" && body["prompt"].trim().length > 0) {
        const result = await surface.runTurn({
          conversationId: session.id,
          prompt: body["prompt"],
          ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
          ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
          ...(typeof body["title"] === "string" ? { title: body["title"] } : {}),
          ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {}),
          ...(typeof body["timeoutMs"] === "number" ? { timeoutMs: body["timeoutMs"] } : {})
        })
        sendJson(200, { ok: result.ok, session: surface.getSession(session.id), turn: result })
        return true
      }
      sendJson(200, { ok: true, session })
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/ledger") {
      const sessionId = parsedUrl.searchParams.get("sessionId") ?? undefined
      sendJson(200, { ok: true, ...surface.getLedger(sessionId) })
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/delegates") {
      if (!surface.getDelegatesStatus) {
        sendJson(200, { ok: true, enabledTargets: [], antigravity: null, claude: null })
        return true
      }
      sendJson(200, await surface.getDelegatesStatus())
      return true
    }

    const delegateRouteMatch =
      pathname === "/v1/agent-q/delegate"
        ? { sessionId: undefined as string | undefined }
        : (() => {
            const m = /^\/v1\/agent-q\/sessions\/([^/]+)\/delegate$/.exec(pathname)
            return m ? { sessionId: decodeURIComponent(m[1]!) } : null
          })()
    if (delegateRouteMatch && req.method === "POST") {
      if (!surface.delegate) {
        sendJson(501, { ok: false, error: "External delegation is not configured on this runtime." })
        return true
      }
      const body = await readJsonBody()
      const rawTarget = String(body["target"] ?? "").trim().toLowerCase()
      const target =
        rawTarget === "antigravity" || rawTarget === "agy"
          ? "antigravity"
          : rawTarget === "claude"
            ? "claude"
            : null
      const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : ""
      if (!target || !prompt) {
        sendJson(400, {
          ok: false,
          error: "POST /delegate requires target ('antigravity' | 'claude') and non-empty prompt."
        })
        return true
      }
      const rawMode = typeof body["mode"] === "string" ? body["mode"].trim() : undefined
      const mode =
        rawMode === "read_only" || rawMode === "worktree_patch" || rawMode === "in_place"
          ? rawMode
          : undefined
      const rawEffort = typeof body["effort"] === "string" ? body["effort"].trim() : undefined
      const effort =
        rawEffort === "low" || rawEffort === "medium" || rawEffort === "high" || rawEffort === "max"
          ? rawEffort
          : undefined
      const convId =
        delegateRouteMatch.sessionId ??
        (typeof body["conversationId"] === "string" ? body["conversationId"].trim() : undefined)
      const out = await surface.delegate({
        ...(convId ? { conversationId: convId } : {}),
        target,
        prompt,
        ...(typeof body["description"] === "string" ? { description: body["description"] } : {}),
        ...(mode ? { mode } : {}),
        ...(typeof body["verifyCommand"] === "string" ? { verifyCommand: body["verifyCommand"] } : {}),
        ...(typeof body["sessionId"] === "string" ? { sessionId: body["sessionId"] } : {}),
        ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
        ...(effort ? { effort } : {}),
        ...(typeof body["maxBudgetUsd"] === "number" ? { maxBudgetUsd: body["maxBudgetUsd"] } : {}),
        ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
        ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {})
      })
      sendJson(200, out)
      return true
    }

    const interactionMatch =
      /^\/v1\/agent-q\/sessions\/([^/]+)\/interactions\/(synthesize|resolve)$/.exec(pathname)
    if (interactionMatch && req.method === "POST") {
      const targetSessionId = decodeURIComponent(interactionMatch[1]!)
      const action = interactionMatch[2]!
      const body = await readJsonBody()

      if (action === "synthesize") {
        if (!surface.synthesizeInteraction) {
          sendJson(501, { ok: false, error: "Interaction synthesis is not supported on this surface." })
          return true
        }
        const channelRaw = typeof body["channel"] === "string" ? body["channel"] : undefined
        const channel =
          channelRaw === "in_app" ||
          channelRaw === "email" ||
          channelRaw === "slack" ||
          channelRaw === "sms" ||
          channelRaw === "mcp_push"
            ? channelRaw
            : undefined
        const out = surface.synthesizeInteraction({
          conversationOrSessionId: targetSessionId,
          ...(typeof body["guidance"] === "string" ? { guidance: body["guidance"] } : {}),
          ...(channel ? { channel } : {}),
          ...(typeof body["sessionTainted"] === "boolean"
            ? { sessionTainted: body["sessionTainted"] }
            : {}),
          ...(typeof body["confirmTaintedSend"] === "boolean"
            ? { confirmTaintedSend: body["confirmTaintedSend"] }
            : {})
        })
        sendJson(200, { ok: true, ...(asObj(out) ?? { result: out }) })
        return true
      }

      if (action === "resolve") {
        if (!surface.resolveInteraction) {
          sendJson(501, { ok: false, error: "Interaction resolution is not supported on this surface." })
          return true
        }
        const interactionObj = asObj(body["interaction"]) ?? {}
        const resolutionObj = asObj(body["resolution"]) ?? {}
        const rawChoices = Array.isArray(interactionObj["choices"]) ? interactionObj["choices"] : []
        const choices = rawChoices
          .map((c) => asObj(c))
          .filter((c): c is Record<string, unknown> => c !== null && typeof c["id"] === "string" && typeof c["label"] === "string")
          .map((c) => ({
            id: String(c["id"]),
            label: String(c["label"]),
            ...(typeof c["description"] === "string" ? { description: c["description"] } : {}),
            ...(typeof c["recommended"] === "boolean" ? { recommended: c["recommended"] } : {}),
            ...(typeof c["requireReason"] === "boolean" ? { requireReason: c["requireReason"] } : {})
          }))
        const rawChannel = typeof resolutionObj["channel"] === "string" ? resolutionObj["channel"] : "in_app"
        const channel =
          rawChannel === "email" ||
          rawChannel === "slack" ||
          rawChannel === "sms" ||
          rawChannel === "mcp_push"
            ? rawChannel
            : "in_app"

        const out = await surface.resolveInteraction({
          conversationOrSessionId: targetSessionId,
          interaction: {
            interactionId: String(interactionObj["interactionId"] ?? `ixn_${randomUUID().slice(0, 10)}`),
            title: String(interactionObj["title"] ?? "Decision"),
            prompt: String(interactionObj["prompt"] ?? ""),
            choices
          },
          resolution: {
            channel,
            respondentLabel: String(resolutionObj["respondentLabel"] ?? "Stakeholder"),
            ...(typeof resolutionObj["choiceId"] === "string"
              ? { choiceId: resolutionObj["choiceId"] }
              : {}),
            ...(typeof resolutionObj["choiceLabel"] === "string"
              ? { choiceLabel: resolutionObj["choiceLabel"] }
              : {}),
            ...(typeof resolutionObj["freeformText"] === "string"
              ? { freeformText: resolutionObj["freeformText"] }
              : {})
          },
          ...(typeof body["resumeNow"] === "boolean" ? { resumeNow: body["resumeNow"] } : {}),
          ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {})
        })
        sendJson(200, out)
        return true
      }
    }

    const sessionMatch = /^\/v1\/agent-q\/sessions\/([^/]+)(?:\/(ledger|events|turns|steer|interrupt))?$/.exec(
      pathname
    )
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]!)
      const sub = sessionMatch[2] ?? ""

      if (req.method === "GET" && sub === "") {
        const detail = surface.getSession(sessionId)
        if (!detail) {
          sendJson(404, { ok: false, error: `Session not found: ${sessionId}` })
          return true
        }
        sendJson(200, { ok: true, session: detail })
        return true
      }

      if (req.method === "GET" && sub === "ledger") {
        sendJson(200, { ok: true, ...surface.getLedger(sessionId) })
        return true
      }

      if (req.method === "GET" && sub === "events") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })
        res.write(`data: ${JSON.stringify({ type: "connected", conversationId: sessionId, atMs: Date.now() })}\n\n`)
        const unsub = surface.subscribeSessionEvents(sessionId, (ev) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`)
          }
        })
        req.on("close", () => {
          unsub()
        })
        return true
      }

      if (req.method === "POST" && sub === "turns") {
        const body = await readJsonBody()
        const prompt = typeof body["prompt"] === "string" ? body["prompt"] : ""
        const acceptHeader = String(req.headers["accept"] ?? "")
        const wantsStream = body["stream"] === true || acceptHeader.includes("text/event-stream")

        if (wantsStream) {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            connection: "keep-alive"
          })
          const result = await surface.runTurn({
            conversationId: sessionId,
            prompt,
            ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
            ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
            ...(typeof body["title"] === "string" ? { title: body["title"] } : {}),
            ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {}),
            ...(typeof body["timeoutMs"] === "number" ? { timeoutMs: body["timeoutMs"] } : {}),
            ...(typeof body["inferenceHost"] === "string" ? { inferenceHost: body["inferenceHost"] } : {}),
            ...(typeof body["executionHost"] === "string" ? { executionHost: body["executionHost"] } : {}),
            ...(typeof body["executionCwd"] === "string" ? { executionCwd: body["executionCwd"] } : {}),
            ...(body["bypassFastPath"] === true ? { bypassFastPath: true } : {}),
            onEvent: (ev) => {
              if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify(ev)}\n\n`)
              }
            }
          })
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: "turn_completed", conversationId: sessionId, result, atMs: Date.now() })}\n\n`)
            res.write("data: [DONE]\n\n")
            res.end()
          }
          return true
        }

        const result = await surface.runTurn({
          conversationId: sessionId,
          prompt,
          ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
          ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
          ...(typeof body["title"] === "string" ? { title: body["title"] } : {}),
          ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {}),
          ...(typeof body["timeoutMs"] === "number" ? { timeoutMs: body["timeoutMs"] } : {}),
          ...(typeof body["inferenceHost"] === "string" ? { inferenceHost: body["inferenceHost"] } : {}),
          ...(typeof body["executionHost"] === "string" ? { executionHost: body["executionHost"] } : {}),
          ...(typeof body["executionCwd"] === "string" ? { executionCwd: body["executionCwd"] } : {}),
          ...(body["bypassFastPath"] === true ? { bypassFastPath: true } : {})
        })
        sendJson(200, result)
        return true
      }

      if (req.method === "POST" && sub === "steer") {
        const body = await readJsonBody()
        const out = await surface.steer({
          conversationId: sessionId,
          message: typeof body["message"] === "string" ? body["message"] : String(body["text"] ?? ""),
          ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
          ...(typeof body["syncUi"] === "boolean" ? { syncUi: body["syncUi"] } : {})
        })
        sendJson(200, out)
        return true
      }

      if (req.method === "POST" && sub === "interrupt") {
        sendJson(200, await surface.interrupt(sessionId))
        return true
      }
    }

    const permMatch = /^\/v1\/agent-q\/permissions\/([^/]+)$/.exec(pathname)
    if (req.method === "POST" && permMatch) {
      const requestId = decodeURIComponent(permMatch[1]!)
      const body = await readJsonBody()
      const rawDecision = body["decision"]
      const decision: "once" | "always" | "reject" =
        rawDecision === "once" || rawDecision === "always" ? rawDecision : "reject"
      const ok = await surface.replyPermission(
        requestId,
        decision,
        typeof body["sessionId"] === "string" ? body["sessionId"] : undefined,
        typeof body["message"] === "string" ? body["message"] : undefined
      )
      sendJson(200, { ok })
      return true
    }

    const questionMatch = /^\/v1\/agent-q\/questions\/([^/]+)$/.exec(pathname)
    if (req.method === "POST" && questionMatch) {
      const formId = decodeURIComponent(questionMatch[1]!)
      const body = await readJsonBody()
      const answer = (asObj(body["answer"]) ?? {}) as Record<
        string,
        string | number | boolean | ReadonlyArray<string>
      >
      const ok = await surface.replyQuestion(
        formId,
        answer,
        typeof body["sessionId"] === "string" ? body["sessionId"] : undefined
      )
      sendJson(200, { ok })
      return true
    }

    if (req.method === "POST" && pathname === "/v1/chat/completions") {
      const body = await readJsonBody()
      const messages = Array.isArray(body["messages"]) ? body["messages"] : []
      let prompt = ""
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const item = asObj(messages[i])
        if (!item || item["role"] !== "user") continue
        if (typeof item["content"] === "string" && item["content"].trim().length > 0) {
          prompt = item["content"].trim()
          break
        }
        if (Array.isArray(item["content"])) {
          const parts = item["content"]
            .map((p) => {
              const rec = asObj(p)
              return rec && rec["type"] === "text" && typeof rec["text"] === "string"
                ? rec["text"]
                : ""
            })
            .filter(Boolean)
            .join("\n")
            .trim()
          if (parts.length > 0) {
            prompt = parts
            break
          }
        }
      }
      const model =
        typeof body["model"] === "string" && body["model"].trim().length > 0
          ? body["model"].trim()
          : AGENT_Q_MODEL_OPTION_ID
      const conversationId =
        typeof body["conversation_id"] === "string"
          ? body["conversation_id"]
          : typeof body["user"] === "string" && body["user"].startsWith("qconv_")
            ? body["user"]
            : undefined
      const syncUi = typeof body["sync_ui"] === "boolean" ? body["sync_ui"] : false
      const cwd = typeof body["cwd"] === "string" ? body["cwd"] : undefined
      const inferenceHostHeader =
        typeof req.headers["x-oa-inference-host"] === "string"
          ? req.headers["x-oa-inference-host"].trim()
          : typeof body["inference_host"] === "string"
            ? body["inference_host"].trim()
            : undefined
      const executionHostHeader =
        typeof req.headers["x-oa-execution-host"] === "string"
          ? req.headers["x-oa-execution-host"].trim()
          : typeof body["execution_host"] === "string"
            ? body["execution_host"].trim()
            : undefined
      const bypassFastPathHeader =
        req.headers["x-oa-bypass-fastpath"] === "1" ||
        req.headers["x-oa-bypass-fastpath"] === "true" ||
        body["bypass_fastpath"] === true
      const stream = body["stream"] === true
      const completionId = `chatcmpl-agent-q-${randomUUID().slice(0, 12)}`
      const created = Math.floor(Date.now() / 1000)

      if (stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })
        res.write(
          `data: ${JSON.stringify({
            id: completionId,
            object: "chat.completion.chunk",
            created,
            model: AGENT_Q_MODEL_ID,
            choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
          })}\n\n`
        )
        const result = await surface.runTurn({
          ...(conversationId ? { conversationId } : {}),
          prompt,
          model,
          ...(cwd ? { cwd } : {}),
          ...(inferenceHostHeader ? { inferenceHost: inferenceHostHeader } : {}),
          ...(executionHostHeader ? { executionHost: executionHostHeader } : {}),
          ...(bypassFastPathHeader ? { bypassFastPath: true } : {}),
          syncUi,
          onEvent: (ev) => {
            if (res.writableEnded || ev.type !== "engine_event") return
            if (ev.event.kind === "reply" && ev.event.text.length > 0) {
              res.write(
                `data: ${JSON.stringify({
                  id: completionId,
                  object: "chat.completion.chunk",
                  created,
                  model: AGENT_Q_MODEL_ID,
                  choices: [
                    { index: 0, delta: { content: ev.event.text }, finish_reason: null }
                  ]
                })}\n\n`
              )
            } else if (ev.event.kind === "thought" && ev.event.text.length > 0) {
              res.write(
                `data: ${JSON.stringify({
                  id: completionId,
                  object: "chat.completion.chunk",
                  created,
                  model: AGENT_Q_MODEL_ID,
                  choices: [
                    {
                      index: 0,
                      delta: { reasoning_content: ev.event.text },
                      finish_reason: null
                    }
                  ]
                })}\n\n`
              )
            }
          }
        })
        if (!res.writableEnded) {
          const promptTokens = result.stats?.promptTokens ?? Math.max(1, Math.ceil(prompt.length / 4))
          const completionTokens =
            result.stats?.outputTokens ?? Math.max(1, Math.ceil(result.reply.length / 4))
          res.write(
            `data: ${JSON.stringify({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: AGENT_Q_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: promptTokens + completionTokens
              },
              x_openagents_q: {
                conversationId: result.conversationId,
                sessionId: result.sessionId,
                activities: result.activities,
                ledgerEpochs: result.diagnostics.qEpochRecompiles,
                confirmedInvariantsCount: result.ledger?.confirmedInvariants.length ?? 0,
                durationMs: result.durationMs,
                ...(result.fastPath ? { fastPath: result.fastPath } : {})
              }
            })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
        }
        return true
      }

      const result = await surface.runTurn({
        ...(conversationId ? { conversationId } : {}),
        prompt,
        model,
        ...(cwd ? { cwd } : {}),
        ...(inferenceHostHeader ? { inferenceHost: inferenceHostHeader } : {}),
        ...(executionHostHeader ? { executionHost: executionHostHeader } : {}),
        ...(bypassFastPathHeader ? { bypassFastPath: true } : {}),
        syncUi
      })
      const promptTokens = result.stats?.promptTokens ?? Math.max(1, Math.ceil(prompt.length / 4))
      const completionTokens =
        result.stats?.outputTokens ?? Math.max(1, Math.ceil(result.reply.length / 4))
      sendJson(result.ok ? 200 : 500, {
        id: completionId,
        object: "chat.completion",
        created,
        model: AGENT_Q_MODEL_ID,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: result.reply || result.errorText,
              ...(result.thought ? { reasoning_content: result.thought } : {})
            },
            finish_reason: result.ok ? "stop" : "error"
          }
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens
        },
        x_openagents_q: {
          conversationId: result.conversationId,
          sessionId: result.sessionId,
          ok: result.ok,
          ending: result.ending,
          activities: result.activities,
          ledger: result.ledger,
          diagnostics: result.diagnostics,
          durationMs: result.durationMs,
          ...(result.fastPath ? { fastPath: result.fastPath } : {})
        }
      })
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/infer/status") {
      const sessionId = parsedUrl.searchParams.get("sessionId")?.trim() || undefined
      if (!surface.inferControl) {
        sendJson(200, { ok: true, mode: "local", cloud: null })
        return true
      }
      const status = await surface.inferControl.status(sessionId ? { sessionId } : undefined)
      sendJson(200, { ok: true, ...status })
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/infer/connect") {
      if (!surface.inferControl) {
        sendJson(501, { ok: false, error: "Cloud GPU inference control is not enabled on this host." })
        return true
      }
      const rawBody = await readJsonBody()
      const invite = typeof rawBody["invite"] === "string" ? rawBody["invite"].trim() : ""
      const sessionId =
        typeof rawBody["sessionId"] === "string" && rawBody["sessionId"].trim().length > 0
          ? rawBody["sessionId"].trim()
          : undefined
      if (!invite) {
        sendJson(400, { ok: false, error: "Missing oat1_ invite token." })
        return true
      }
      const connected = await surface.inferControl.connectInvite({
        invite,
        ...(sessionId ? { sessionId } : {})
      })
      sendJson(200, { ok: true, ...connected })
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/infer/disconnect") {
      if (!surface.inferControl) {
        sendJson(200, { ok: true, disconnected: false })
        return true
      }
      const rawBody = await readJsonBody()
      const sessionId =
        typeof rawBody["sessionId"] === "string" && rawBody["sessionId"].trim().length > 0
          ? rawBody["sessionId"].trim()
          : undefined
      const result = await surface.inferControl.disconnect(sessionId ? { sessionId } : undefined)
      sendJson(200, { ok: true, ...result })
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/tbench/tasks") {
      const rawSuite = parsedUrl.searchParams.get("suite") ?? "auto"
      const suite = rawSuite === "tb4" || rawSuite === "tb2" ? rawSuite : "auto"
      const filter = parsedUrl.searchParams.get("filter") ?? ""
      const tasks = surface.tbench?.listTasks({ suite, filter }) ?? []
      sendJson(200, { ok: true, count: tasks.length, tasks })
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/tbench/sessions") {
      const sessions = (surface.tbench?.listActiveSessions() ?? []).map((s) => ({
        trialId: s.trialId,
        conversationId: s.conversationId,
        containerName: s.containerName,
        imageTag: s.imageTag,
        containerWorkdir: s.containerWorkdir,
        startedAtMs: s.startedAtMs,
        task: s.task,
        lastVerification: s.lastVerification
      }))
      sendJson(200, { ok: true, sessions })
      return true
    }

    // ── Agent Q Fast-Path Control API (`/v1/agent-q/fastpath/*`, #14450 Wave F3) ──
    if (req.method === "GET" && pathname === "/v1/agent-q/fastpath/rules") {
      if (!surface.listFastPathRules) {
        sendJson(501, { ok: false, error: "Fast-path control is not configured on this host." })
        return true
      }
      sendJson(200, surface.listFastPathRules())
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/fastpath/rules") {
      if (!surface.registerFastPathRule) {
        sendJson(501, { ok: false, error: "Fast-path control is not configured on this host." })
        return true
      }
      const rawBody = await readJsonBody()
      const ruleInput =
        typeof rawBody["rule"] === "object" && rawBody["rule"] !== null ? rawBody["rule"] : rawBody
      sendJson(200, surface.registerFastPathRule(ruleInput))
      return true
    }

    const fpRuleMatch = /^\/v1\/agent-q\/fastpath\/rules\/([^/]+)$/.exec(pathname)
    if (fpRuleMatch) {
      const ruleId = decodeURIComponent(fpRuleMatch[1]!)
      if (req.method === "PATCH") {
        if (!surface.updateFastPathRule) {
          sendJson(501, { ok: false, error: "Fast-path control is not configured on this host." })
          return true
        }
        const rawBody = await readJsonBody()
        const rawMode = rawBody["mode"]
        const mode =
          rawMode === "disabled" || rawMode === "shadow" || rawMode === "active"
            ? rawMode
            : undefined
        const priority =
          typeof rawBody["priority"] === "number" && Number.isFinite(rawBody["priority"])
            ? rawBody["priority"]
            : undefined
        const updated = surface.updateFastPathRule(ruleId, {
          ...(mode !== undefined ? { mode } : {}),
          ...(priority !== undefined ? { priority } : {})
        })
        if (!updated) {
          sendJson(404, { ok: false, error: `Fast-path rule not found: ${ruleId}` })
          return true
        }
        sendJson(200, updated)
        return true
      }
      if (req.method === "DELETE") {
        if (!surface.removeFastPathRule) {
          sendJson(501, { ok: false, error: "Fast-path control is not configured on this host." })
          return true
        }
        sendJson(200, surface.removeFastPathRule(ruleId))
        return true
      }
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/fastpath/test") {
      if (!surface.testFastPathPrompt) {
        sendJson(501, { ok: false, error: "Fast-path control is not configured on this host." })
        return true
      }
      const rawBody = await readJsonBody()
      const promptText = typeof rawBody["prompt"] === "string" ? rawBody["prompt"] : ""
      if (!promptText.trim()) {
        sendJson(400, { ok: false, error: "Missing prompt string." })
        return true
      }
      const cwd = typeof rawBody["cwd"] === "string" ? rawBody["cwd"].trim() : undefined
      const conversationId =
        typeof rawBody["conversationId"] === "string" ? rawBody["conversationId"].trim() : undefined
      const hasActiveSubgoals = rawBody["hasActiveSubgoals"] === true
      const evalOrTbenchProfile = rawBody["evalOrTbenchProfile"] === true
      const testRes = await surface.testFastPathPrompt({
        prompt: promptText,
        ...(cwd ? { cwd } : {}),
        ...(conversationId ? { conversationId } : {}),
        hasActiveSubgoals,
        evalOrTbenchProfile
      })
      sendJson(200, testRes)
      return true
    }

    if (req.method === "GET" && pathname === "/v1/agent-q/fastpath/telemetry") {
      if (!surface.getFastPathTelemetry) {
        sendJson(501, { ok: false, error: "Fast-path telemetry is not configured on this host." })
        return true
      }
      sendJson(200, surface.getFastPathTelemetry())
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/fastpath/verify") {
      if (!surface.verifyFastPathRules) {
        sendJson(501, { ok: false, error: "Fast-path verification is not configured on this host." })
        return true
      }
      sendJson(200, surface.verifyFastPathRules())
      return true
    }

    if (req.method === "POST" && pathname === "/v1/agent-q/fastpath/mine") {
      if (!surface.mineFastPathCandidates) {
        sendJson(501, { ok: false, error: "Fast-path miner is not configured on this host." })
        return true
      }
      const rawBody = await readJsonBody()
      const minTtftMs =
        typeof rawBody["minTtftMs"] === "number" && Number.isFinite(rawBody["minTtftMs"])
          ? rawBody["minTtftMs"]
          : undefined
      const minCount =
        typeof rawBody["minCount"] === "number" && Number.isFinite(rawBody["minCount"])
          ? rawBody["minCount"]
          : undefined
      sendJson(
        200,
        surface.mineFastPathCandidates({
          ...(minTtftMs !== undefined ? { minTtftMs } : {}),
          ...(minCount !== undefined ? { minCount } : {})
        })
      )
      return true
    }

    sendJson(404, { ok: false, error: `Unknown control endpoint: ${req.method} ${pathname}` })
    return true
  } catch (err) {
    if (!res.headersSent) {
      sendJson(400, {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    } else if (!res.writableEnded) {
      res.end()
    }
    return true
  }
}
