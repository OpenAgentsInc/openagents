/**
 * Loopback session-scoped proxy endpoints (`/local/git-credential`, `/local/mcp/*`,
 * `/local/gateway/{skills,search,describe,call,execute,resource}`, `/local/memory/*`,
 * `/local/workspace/*`, and `/local/chats/*`) for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  buildSideEffectLedger,
  checkSideEffectDuplicate,
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  createSideEffectIntent,
  createSideEffectReceipt,
  isMcpToolMutating,
  makeDeterministicToolCallId
} from "@openagentsinc/shared/turn-recovery.ts"
import type { HydratedRepoSummary } from "@openagentsinc/shared/workspace-manifest.ts"
import {
  DEFAULT_REPOS,
  fetchLiveDesktopHosts,
  findGitAuthBySecret,
  hasSessionGitAuth,
  isSafeSlug,
  prepareSessionRepos,
  sessionGitEnv,
  writeWorkspaceManifest
} from "./bridge-git-hydration.ts"
import {
  extractExternalReceiptMeta,
  invokeProgressiveGatewayOp,
  persistSideEffectEventImmediately,
  sendSideEffectBlocked
} from "./bridge-local-gateway.ts"
import { emitPhase } from "./bridge-persistence.ts"
import {
  bridgeLogInfo,
  findWorkerByDesktopSecret,
  isLoopbackAddress,
  readBody,
  resolveControlPlaneOrigin,
  runExec,
  sendJson,
  sessionIsolation,
  TOKEN
} from "./bridge-state.ts"
import type { RepoSpec } from "./bridge-types.ts"
import type { LocalGatewayOp } from "./providers.ts"

export const handleLocalLoopbackProxies = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  pathname: string
): Promise<boolean> => {
  // In-memory per-session loopback GitHub credential broker for `/usr/local/bin/git-credential-oa`.
  // Keeps GitHub OAuth tokens strictly in bridge-server memory (never written to /tmp disk).
  if (pathname === "/local/git-credential") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return true
    }
    const secHeader = req.headers["x-oa-git-secret"]
    const gitAuth = findGitAuthBySecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!gitAuth || gitAuth.token.length === 0) {
      sendJson(res, 404, { error: "No GitHub credentials bound for this session" })
      return true
    }
    sendJson(res, 200, { token: gitAuth.token, login: gitAuth.login })
    return true
  }

  // Session-scoped loopback proxy for MCP project connectors (`/local/mcp/*`) inside oa-worker.
  // Third-party connector OAuth tokens remain strictly in the Control Plane vault and NEVER
  // touch sandbox disk or worker env vars; accountId is pinned from the live session.
  if (
    pathname === "/local/mcp/tools" ||
    pathname === "/local/mcp/skills" ||
    pathname === "/local/mcp/call"
  ) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-mcp-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session MCP secret" })
      return true
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return true
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return true
    }
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    try {
      const body = await readBody(req)
      const upstreamPath =
        pathname === "/local/mcp/tools"
          ? "/api/internal/mcp/tools"
          : pathname === "/local/mcp/skills"
            ? "/api/internal/mcp/skills"
            : "/api/internal/mcp/call"
      const effectiveProjectId =
        typeof body["projectId"] === "string" && body["projectId"].trim().length > 0
          ? body["projectId"].trim()
          : live.projectId

      if (pathname === "/local/mcp/call") {
        const connectorId =
          typeof body["connectorId"] === "string" ? body["connectorId"].trim() : ""
        const toolNameRaw = typeof body["toolName"] === "string" ? body["toolName"].trim() : ""
        const qualifiedRaw =
          typeof body["qualifiedName"] === "string" ? body["qualifiedName"].trim() : ""
        const canonicalToolName =
          qualifiedRaw.length > 0
            ? qualifiedRaw
            : connectorId.length > 0 && toolNameRaw.length > 0
              ? `${connectorId}__${toolNameRaw}`
              : toolNameRaw || "mcp_tool"
        const cacheKey = `${effectiveProjectId}\0${canonicalToolName}`
        const cachedReadOnly = live.toolReadOnlyCache.get(cacheKey)
        const mutating =
          body["readOnly"] === true
            ? false
            : body["annotations"] !== undefined
              ? isMcpToolMutating(body["annotations"])
              : cachedReadOnly === true
                ? false
                : true
        const argsObj =
          typeof body["arguments"] === "object" &&
          body["arguments"] !== null &&
          !Array.isArray(body["arguments"])
            ? body["arguments"]
            : {}
        const argsHash = computeSideEffectArgsHash(argsObj)
        const explicitToolCallId =
          typeof body["toolCallId"] === "string" && body["toolCallId"].trim().length > 0
            ? body["toolCallId"].trim()
            : ""
        const toolCallId =
          explicitToolCallId || makeDeterministicToolCallId("mcp", canonicalToolName, argsHash)
        const headerIdemKey =
          typeof req.headers["idempotency-key"] === "string" &&
          req.headers["idempotency-key"].trim().length > 0
            ? req.headers["idempotency-key"].trim()
            : ""
        const bodyIdemKey =
          typeof body["idempotencyKey"] === "string" && body["idempotencyKey"].trim().length > 0
            ? body["idempotencyKey"].trim()
            : ""
        const idempotencyKey =
          headerIdemKey ||
          bodyIdemKey ||
          computeSideEffectIdempotencyKey(live.currentTurnId, toolCallId)
        const verifiedRetry =
          body["verifiedRetry"] === true || req.headers["x-oa-verified-retry"] === "true"
        const confirmationToken =
          typeof body["confirmationToken"] === "string" &&
          body["confirmationToken"].trim().length > 0
            ? body["confirmationToken"].trim()
            : typeof req.headers["x-oa-confirmation-token"] === "string" &&
                req.headers["x-oa-confirmation-token"].trim().length > 0
              ? req.headers["x-oa-confirmation-token"].trim()
              : undefined

        if (mutating) {
          const dupDecision = checkSideEffectDuplicate(
            buildSideEffectLedger(live.sideEffectLedger),
            {
              idempotencyKey,
              target: "mcp",
              toolName: canonicalToolName,
              argsHash,
              verifiedRetry,
              confirmationToken
            }
          )
          if (!dupDecision.allowed) {
            sendSideEffectBlocked(res, dupDecision)
            return true
          }
          const intent = createSideEffectIntent({
            turnId: live.currentTurnId,
            toolCallId,
            idempotencyKey,
            target: "mcp",
            toolName: canonicalToolName,
            argsHash,
            summary: `MCP call ${canonicalToolName}`
          })
          const intentSaved = await persistSideEffectEventImmediately(live, intent)
          if (!intentSaved) {
            sendJson(res, 503, {
              code: "side_effect_outbox_unavailable",
              error: "Failed to persist side-effect intent before MCP tool dispatch."
            })
            return true
          }
        }

        try {
          const upRes = await defaultApiHttpBoundary.fetch(`${cpOrigin}${upstreamPath}`, {
            method: "POST",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
              "Idempotency-Key": idempotencyKey,
              ...(mutating ? { "x-oa-outbox-recorded": "1" } : {}),
              ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
            },
            body: JSON.stringify({
              ...body,
              ...(effectiveProjectId.length > 0 ? { projectId: effectiveProjectId } : {}),
              accountId: live.accountId,
              conversationId: live.sessionId,
              turnId: live.currentTurnId,
              toolCallId,
              idempotencyKey
            }),
            timeoutMs: 120_000
          })
          const text = await upRes.text()
          let parsed: unknown = { error: text }
          try {
            parsed = JSON.parse(text)
          } catch {
            // keep fallback
          }
          if (mutating) {
            const parsedRec =
              typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : null
            const outcomeStatus =
              typeof parsedRec?.["status"] === "string" ? parsedRec["status"] : ""
            const resultRec =
              parsedRec &&
              typeof parsedRec["result"] === "object" &&
              parsedRec["result"] !== null &&
              !Array.isArray(parsedRec["result"])
                ? (parsedRec["result"] as Record<string, unknown>)
                : null
            const isToolErr = resultRec?.["isError"] === true
            const committed =
              upRes.ok &&
              !isToolErr &&
              outcomeStatus !== "auth_required" &&
              outcomeStatus !== "input_required"
            const meta = extractExternalReceiptMeta(parsed)
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: committed ? "committed" : "failed",
                ...meta,
                httpStatus: upRes.status,
                ...(!committed
                  ? {
                      error:
                        typeof parsedRec?.["error"] === "string"
                          ? parsedRec["error"]
                          : isToolErr
                            ? "MCP tool returned isError=true"
                            : outcomeStatus || `HTTP ${upRes.status}`
                    }
                  : {})
              })
            )
          }
          sendJson(res, upRes.status, parsed)
        } catch (err) {
          if (mutating) {
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: "failed",
                httpStatus: 502,
                error: err instanceof Error ? err.message : String(err)
              })
            )
          }
          throw err
        }
        return true
      }

      const upRes = await defaultApiHttpBoundary.fetch(`${cpOrigin}${upstreamPath}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify({
          ...body,
          ...(effectiveProjectId.length > 0 ? { projectId: effectiveProjectId } : {}),
          accountId: live.accountId
        }),
        timeoutMs: 60_000
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      if (
        pathname === "/local/mcp/tools" &&
        upRes.ok &&
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        const tools = (parsed as Record<string, unknown>)["tools"]
        if (Array.isArray(tools)) {
          for (const item of tools) {
            if (typeof item !== "object" || item === null || Array.isArray(item)) continue
            const rec = item as Record<string, unknown>
            const qName =
              typeof rec["qualifiedName"] === "string" && rec["qualifiedName"].trim().length > 0
                ? rec["qualifiedName"].trim()
                : typeof rec["connectorId"] === "string" && typeof rec["name"] === "string"
                  ? `${rec["connectorId"].trim()}__${rec["name"].trim()}`
                  : ""
            if (qName.length > 0) {
              live.toolReadOnlyCache.set(
                `${effectiveProjectId}\0${qName}`,
                !isMcpToolMutating(rec["annotations"])
              )
            }
          }
        }
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane MCP gateway unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return true
  }

  // Session-scoped loopback proxy for Progressive MCP Tool Gateway (`/local/gateway/*`)
  // used by `/usr/local/bin/oa-mcp` inside oa-worker (#18 / #21).
  if (
    pathname === "/local/gateway/skills" ||
    pathname === "/local/gateway/search" ||
    pathname === "/local/gateway/describe" ||
    pathname === "/local/gateway/call" ||
    pathname === "/local/gateway/execute" ||
    pathname === "/local/gateway/resume" ||
    pathname === "/local/gateway/resource"
  ) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    const secHeader =
      req.headers["x-oa-session-secret"] ??
      req.headers["x-oa-gateway-secret"] ??
      req.headers["x-oa-mcp-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session gateway secret" })
      return true
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return true
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return true
    }
    const op = pathname.slice("/local/gateway/".length) as LocalGatewayOp
    try {
      const body = await readBody(req)
      const outcome = await invokeProgressiveGatewayOp(live, op, body, req.headers)
      sendJson(res, outcome.status, outcome.body)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane progressive gateway unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return true
  }

  // Session-scoped loopback proxy for Hash-Chained Memory Ledger (`/local/memory/*`) inside oa-worker.
  // WorkOS session cookies, Convex admin keys, and the global sandbox bridge token remain strictly
  // in the Control Plane / bridge process and NEVER touch sandbox disk or worker env vars; accountId
  // is pinned from the live session.
  if (pathname === "/local/memory/facts" || pathname === "/local/memory/verify") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-memory-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session memory secret" })
      return true
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return true
    }
    const method = (req.method || "GET").toUpperCase()
    if (pathname === "/local/memory/verify" && method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed; use GET" })
      return true
    }
    if (
      pathname === "/local/memory/facts" &&
      method !== "GET" &&
      method !== "POST" &&
      method !== "PATCH" &&
      method !== "DELETE"
    ) {
      sendJson(res, 405, { error: "Method not allowed; use GET, POST, PATCH, or DELETE" })
      return true
    }

    const sanitizeMemoryQuery = (source: URLSearchParams): URLSearchParams => {
      const params = new URLSearchParams(source)
      params.delete("accountId")
      params.delete("account_id")
      params.set("accountId", live.accountId)
      const scope = (params.get("scope") ?? "").trim()
      const rawOwner = (params.get("ownerKey") ?? params.get("owner_key") ?? "").trim()
      if (scope === "user") {
        params.delete("owner_key")
        params.set("ownerKey", live.accountId)
      } else if (scope === "project" && rawOwner.length === 0 && live.projectId.length > 0) {
        params.delete("owner_key")
        params.set("ownerKey", live.projectId)
      } else if (scope === "session" && rawOwner.length === 0) {
        params.delete("owner_key")
        params.set("ownerKey", live.sessionId)
      }
      return params
    }

    const sanitizeMemoryBody = (rawBody: Record<string, unknown>): Record<string, unknown> => {
      const next: Record<string, unknown> = { ...rawBody }
      delete next["account_id"]
      next["accountId"] = live.accountId
      const scope = typeof next["scope"] === "string" ? next["scope"].trim() : ""
      const rawOwner = typeof next["ownerKey"] === "string" ? next["ownerKey"].trim() : ""
      if (scope === "user") {
        next["ownerKey"] = live.accountId
      } else if (scope === "project" && rawOwner.length === 0 && live.projectId.length > 0) {
        next["ownerKey"] = live.projectId
      } else if (scope === "session" && rawOwner.length === 0) {
        next["ownerKey"] = live.sessionId
      }
      if (
        typeof next["sourceConversationId"] !== "string" ||
        next["sourceConversationId"].trim().length === 0
      ) {
        next["sourceConversationId"] = live.sessionId
      }
      if (
        (typeof next["sourceTurnId"] !== "string" || next["sourceTurnId"].trim().length === 0) &&
        live.currentTurnId.length > 0
      ) {
        next["sourceTurnId"] = live.currentTurnId
      }
      return next
    }

    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    const upstreamPath =
      pathname === "/local/memory/verify"
        ? "/api/internal/memory/verify"
        : "/api/internal/memory/facts"

    const deleteUsesQuery =
      method === "DELETE" && (url.searchParams.has("key") || url.searchParams.has("scope"))
    let upstreamUrl = `${cpOrigin}${upstreamPath}`
    let forwardBody: string | undefined = undefined

    if (method === "GET" || deleteUsesQuery) {
      const params = sanitizeMemoryQuery(url.searchParams)
      upstreamUrl = `${upstreamUrl}?${params.toString()}`
    } else {
      let body: Record<string, unknown>
      try {
        body = await readBody(req)
      } catch (err) {
        sendJson(res, 400, {
          error: `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`
        })
        return true
      }
      forwardBody = JSON.stringify(sanitizeMemoryBody(body))
    }

    try {
      const upRes = await defaultApiHttpBoundary.fetch(upstreamUrl, {
        method,
        headers: {
          accept: "application/json",
          "x-oa-account-id": live.accountId,
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {}),
          ...(forwardBody !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(forwardBody !== undefined ? { body: forwardBody } : {}),
        timeoutMs: 30_000
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane memory ledger unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return true
  }

  // Session-scoped loopback proxy for on-demand workspace hydration (`/local/workspace/*`)
  // used by `/usr/local/bin/oa-workspace` inside oa-worker. Never exposes bridge tokens or secrets.
  if (pathname === "/local/workspace/status" || pathname === "/local/workspace/boot") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    const secHeader = req.headers["x-oa-session-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session workspace secret" })
      return true
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return true
    }
    let body: Record<string, unknown> = {}
    try {
      body = await readBody(req)
    } catch {
      body = {}
    }

    const configuredRepos = live.activeRepos.length > 0 ? live.activeRepos : DEFAULT_REPOS
    const iso = sessionIsolation.getSession(live.sessionId)
    const buildStatusPayload = async () => {
      const env = sessionGitEnv(live.sessionId, live.lastGitAuth)
      const hydratedRepos: Array<HydratedRepoSummary> = []
      for (const repo of configuredRepos) {
        const dirPath = path.join(live.cwd, repo.dir)
        if (!fs.existsSync(path.join(dirPath, ".git"))) continue
        const [branchRes, headRes] = await Promise.all([
          runExec("git", ["-C", dirPath, "rev-parse", "--abbrev-ref", "HEAD"], {
            timeoutMs: 5_000,
            env,
            uid: iso?.uid,
            gid: iso?.gid
          }),
          runExec("git", ["-C", dirPath, "log", "-1", "--format=%h %s"], {
            timeoutMs: 5_000,
            env,
            uid: iso?.uid,
            gid: iso?.gid
          })
        ])
        hydratedRepos.push({
          dir: repo.dir,
          slug: repo.slug,
          branch: branchRes.ok ? branchRes.stdout.trim() : repo.ref || "main",
          head: headRes.ok ? headRes.stdout.trim().slice(0, 100) : ""
        })
      }
      return {
        ok: true,
        cwd: live.cwd,
        hydratedRepos,
        configuredRepos: configuredRepos.map((r) => ({ slug: r.slug, ref: r.ref, dir: r.dir })),
        githubAuthenticated: hasSessionGitAuth(live.sessionId)
      }
    }

    if (pathname === "/local/workspace/status") {
      sendJson(res, 200, await buildStatusPayload())
      return true
    }

    try {
      const requestedSlugs = Array.isArray(body["repos"])
        ? body["repos"]
            .map((s) => (typeof s === "string" ? s.trim().toLowerCase() : ""))
            .filter(Boolean)
        : []
      let targetRepos: ReadonlyArray<RepoSpec> = configuredRepos
      if (requestedSlugs.length > 0) {
        const wanted = new Set(requestedSlugs)
        const matched = configuredRepos.filter((r) => wanted.has(r.slug.toLowerCase()))
        const extras: Array<RepoSpec> = []
        for (const slug of requestedSlugs) {
          if (matched.some((m) => m.slug.toLowerCase() === slug)) continue
          if (!isSafeSlug(slug)) continue
          const baseDir = slug.split("/")[1] || "repo"
          extras.push({ slug, ref: "", dir: baseDir })
        }
        targetRepos = [...matched, ...extras]
      }
      if (targetRepos.length === 0) {
        sendJson(res, 200, await buildStatusPayload())
        return true
      }
      emitPhase(
        live,
        "cloning_repos",
        "Cloning repositories…",
        targetRepos.map((r) => r.dir).join(", ")
      )
      await prepareSessionRepos(live, targetRepos, live.configuredSetupCommand, live.lastGitAuth, {
        skipManifest: true,
        onPhase: (phase, label, detail) => emitPhase(live, phase, label, detail)
      })
      const liveDesktopHosts = await fetchLiveDesktopHosts(live).catch((err) => {
        recordNonFatalError("bridge-local-proxies", err, "onDemandBoot.fetchDesktopHosts")
        return undefined
      })
      await writeWorkspaceManifest(
        live.cwd,
        targetRepos,
        sessionGitEnv(live.sessionId, live.lastGitAuth),
        liveDesktopHosts,
        undefined,
        iso
      )
      bridgeLogInfo(
        `[bridge] on_demand_workspace_boot session=${live.sessionId} repos=${targetRepos.map((r) => r.slug).join(",")}`
      )
      sendJson(res, 200, await buildStatusPayload())
    } catch (err) {
      sendJson(res, 500, {
        error: `On-demand workspace boot failed: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return true
  }

  // Session-scoped loopback proxy for tenant-scoped cross-chat reading (`/local/chats/*`)
  // used by `/usr/local/bin/oa-chats` inside oa-worker. Never exposes `OA_SANDBOX_BRIDGE_TOKEN`
  // or Convex keys; pins `accountId: live.accountId` and defaults `projectId` to `live.projectId`.
  if (
    pathname === "/local/chats/list" ||
    pathname === "/local/chats/read" ||
    pathname === "/local/chats/search"
  ) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-chats-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session chats secret" })
      return true
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return true
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return true
    }

    let body: Record<string, unknown>
    try {
      body = await readBody(req)
    } catch (err) {
      sendJson(res, 400, {
        error: `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`
      })
      return true
    }

    const forwardPayload: Record<string, unknown> = { ...body }
    delete forwardPayload["account_id"]
    forwardPayload["accountId"] = live.accountId

    if (pathname === "/local/chats/list" || pathname === "/local/chats/search") {
      const requestedScope =
        typeof forwardPayload["scope"] === "string" ? forwardPayload["scope"].trim() : ""
      if (requestedScope === "account") {
        delete forwardPayload["projectId"]
      } else {
        const rawProjectId =
          typeof forwardPayload["projectId"] === "string" ? forwardPayload["projectId"].trim() : ""
        if (rawProjectId.length === 0 && live.projectId.length > 0) {
          forwardPayload["projectId"] = live.projectId
        }
        if (
          requestedScope.length === 0 &&
          typeof forwardPayload["projectId"] === "string" &&
          forwardPayload["projectId"].trim().length > 0
        ) {
          forwardPayload["scope"] = "project"
        }
      }
    }

    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    const upstreamPath =
      pathname === "/local/chats/list"
        ? "/api/internal/chats/list"
        : pathname === "/local/chats/read"
          ? "/api/internal/chats/read"
          : "/api/internal/chats/search"

    try {
      const upRes = await defaultApiHttpBoundary.fetch(`${cpOrigin}${upstreamPath}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-oa-account-id": live.accountId,
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify(forwardPayload),
        timeoutMs: 30_000
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane chats endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return true
  }

  // Session-scoped loopback outbound HTTPS credential proxy (`/local/egress-proxy`, #14469).
  // Sandbox processes hold only placeholder values (`GH_TOKEN=oa-proxy-injected`); real vault
  // secrets stay AES-256-GCM sealed in the Control Plane and are injected on the host hop only.
  if (pathname === "/local/egress-proxy") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return true
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-egress-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session egress secret" })
      return true
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return true
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return true
    }
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    try {
      const body = await readBody(req)
      const upRes = await defaultApiHttpBoundary.fetch(`${cpOrigin}/api/internal/sandbox/egress-proxy`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify({
          ...body,
          accountId: live.accountId,
          scope: live.projectId.length > 0 ? "project" : "account",
          scope_id: live.projectId.length > 0 ? live.projectId : live.accountId
        }),
        timeoutMs: 20_000
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // preserve fallback error wrapper
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane egress proxy unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return true
  }

  return false
}
