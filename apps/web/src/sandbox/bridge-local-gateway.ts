/**
 * Side-Effect Outbox persistence helpers, `/local/desktop/*` loopback host relay,
 * and shared Progressive MCP Tool Gateway dispatcher (`invokeProgressiveGatewayOp`)
 * for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import type http from "node:http"
import { sandboxRuntime } from "./sandbox-runtime.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  applySideEffectEventToEntries,
  buildSideEffectLedger,
  checkSideEffectDuplicate,
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  createSideEffectIntent,
  createSideEffectReceipt,
  encodeSideEffectIntentForTurnEvent,
  encodeSideEffectReceiptForTurnEvent,
  makeDeterministicToolCallId,
  type SideEffectDuplicateDecision,
  type SideEffectOutboxEvent
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  mapConvexDesktopSummaryToCliHost,
  resolveDesktopHostInSummaries
} from "./bridge-git-hydration.ts"
import {
  BRIDGE_BOOT_ID,
  bridgeLogError,
  canUseCloudSyncForAccount,
  cloudSyncBridge,
  fetchBridgeWithTimeoutEffect,
  findWorkerByDesktopSecret,
  isBridgePersisting,
  isLoopbackAddress,
  readBody,
  resolveControlPlaneOrigin,
  sendJson,
  TOKEN
} from "./bridge-state.ts"
import type { LiveSandboxWorker } from "./bridge-types.ts"
import { CloudSyncBridgeError } from "./cloud-sync-client.ts"
import type { LocalGatewayOp } from "./providers.ts"

export const sendSideEffectBlocked = (
  res: http.ServerResponse,
  decision: Extract<SideEffectDuplicateDecision, { readonly allowed: false }>
) => {
  sendJson(res, 409, {
    error: decision.message,
    code: decision.code,
    state: decision.state,
    idempotencyKey: decision.entry.idempotencyKey,
    toolName: decision.entry.toolName,
    argsHash: decision.entry.argsHash,
    blocked: true,
    ...(decision.receipt !== undefined ? { receipt: decision.receipt } : {})
  })
}

export const extractExternalReceiptMeta = (
  raw: unknown
): { readonly externalId?: string | undefined; readonly commitSha?: string | undefined } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const pick = (obj: Record<string, unknown>, keys: ReadonlyArray<string>): string | undefined => {
    for (const k of keys) {
      const v = obj[k]
      if (typeof v === "string" && v.trim().length > 0) return v.trim()
      if (typeof v === "number" && Number.isFinite(v)) return String(v)
    }
    return undefined
  }
  const resultRec =
    typeof rec["result"] === "object" && rec["result"] !== null && !Array.isArray(rec["result"])
      ? (rec["result"] as Record<string, unknown>)
      : null
  const structuredRec =
    resultRec &&
    typeof resultRec["structuredContent"] === "object" &&
    resultRec["structuredContent"] !== null &&
    !Array.isArray(resultRec["structuredContent"])
      ? (resultRec["structuredContent"] as Record<string, unknown>)
      : null
  const externalId =
    (structuredRec
      ? pick(structuredRec, ["externalId", "id", "requestId", "url", "html_url"])
      : undefined) ?? pick(rec, ["externalId", "requestId", "execId", "id"])
  const commitSha =
    (structuredRec ? pick(structuredRec, ["commitSha", "sha", "headSha"]) : undefined) ??
    pick(rec, ["commitSha", "sha"])
  return {
    ...(externalId !== undefined ? { externalId } : {}),
    ...(commitSha !== undefined ? { commitSha } : {})
  }
}

/**
 * Synchronously persists a `side_effect_intent` or `side_effect_receipt` into `turnEvents`
 * (via direct Convex or the control-plane callback) and updates `live.sideEffectLedger`.
 * MUST be awaited before dispatching any mutating external call so a hard `SIGKILL`
 * mid-request always leaves an authoritative `unknown_in_flight` record in `turnEvents`.
 */
export const persistSideEffectEventImmediately = async (
  live: LiveSandboxWorker,
  ev: SideEffectOutboxEvent
): Promise<boolean> => {
  const envelope =
    ev.kind === "side_effect_intent"
      ? encodeSideEffectIntentForTurnEvent(ev)
      : encodeSideEffectReceiptForTurnEvent(ev)
  if (!isBridgePersisting(live)) {
    live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
    return true
  }
  if (canUseCloudSyncForAccount(live.accountId) && cloudSyncBridge) {
    try {
      const doc = await cloudSyncBridge.appendTurnEvent({
        accountId: live.accountId,
        conversationId: live.sessionId,
        turnId: ev.turnId,
        kind: envelope.kind,
        text: envelope.text,
        toolId: envelope.toolId,
        toolName: envelope.toolName,
        toolArgs: envelope.toolArgs,
        failed: envelope.failed,
        compute: "sandbox",
        model: live.model || undefined,
        // Side-effect outbox records (intent/receipt) are non-billable tool audit entries.
        costMsat: 0,
        sourceDevice: "cloud-sandbox",
        workspace: live.cwd || undefined,
        stopReason: envelope.stopReason,
        createdMs: envelope.createdAtMs
      })
      if (typeof doc?.sequence === "number" && doc.sequence > live.lastPersistedEventId) {
        live.lastPersistedEventId = doc.sequence
      }
      live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
      return true
    } catch (err) {
      bridgeLogError(
        `[bridge] convex side-effect persist failed session=${live.sessionId} kind=${ev.kind}: ${err instanceof Error ? err.message : String(err)}`
      )
      return false
    }
  }
  if (live.callbackUrl.length === 0) {
    live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
    return true
  }
  live.sideEffectPersistSeq += 1
  const operation = `sbx_se_${BRIDGE_BOOT_ID}_${ev.turnId}_${ev.kind}_${ev.idempotencyKey.slice(0, 12)}_${live.sideEffectPersistSeq}`
  try {
    const res = await sandboxRuntime.runPromise(
      fetchBridgeWithTimeoutEffect(
        live.callbackUrl,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
          },
          body: JSON.stringify({
            accountId: live.accountId,
            conversation: live.sessionId,
            turn: ev.turnId,
            operation,
            model: live.model,
            workspace: live.cwd,
            events: [envelope]
          })
        },
        10_000
      )
    )
    if (!res.ok) {
      const bodyText = await res.text().catch((textErr) => {
        recordNonFatalError("bridge-local-gateway", textErr, "sideEffect.readErrorBody")
        return ""
      })
      bridgeLogError(
        `[bridge] callback side-effect persist failed (${res.status}) session=${live.sessionId} kind=${ev.kind}: ${bodyText.slice(0, 200)}`
      )
      return false
    }
    try {
      const data = (await res.json()) as { lastEventId?: unknown }
      if (
        typeof data.lastEventId === "number" &&
        Number.isFinite(data.lastEventId) &&
        data.lastEventId > live.lastPersistedEventId
      ) {
        live.lastPersistedEventId = data.lastEventId
      }
    } catch (jsonErr) {
      recordNonFatalError("bridge-local-gateway", jsonErr, "sideEffect.parseJson")
    }
    live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
    return true
  } catch (err) {
    bridgeLogError(
      `[bridge] callback side-effect persist error session=${live.sessionId} kind=${ev.kind}: ${err instanceof Error ? err.message : String(err)}`
    )
    return false
  }
}

export const handleLocalDesktopRoute = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string
): Promise<boolean> => {
  // Session-scoped loopback proxy for `/usr/local/bin/oa-desktop` inside oa-worker.
  // Never exposes the global bridge token to the worker and pins accountId to the live session.
  if (pathname !== "/local/desktop/hosts" && pathname !== "/local/desktop/exec") {
    return false
  }
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    sendJson(res, 403, { error: "Loopback access only" })
    return true
  }
  const secHeader = req.headers["x-oa-session-secret"]
  const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
  if (!live) {
    sendJson(res, 401, { error: "Invalid session desktop secret" })
    return true
  }
  if (!live.accountId) {
    sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
    return true
  }
  const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
  try {
    if (req.method === "GET" && pathname === "/local/desktop/hosts") {
      if (canUseCloudSyncForAccount(live.accountId) && cloudSyncBridge) {
        const summaries = await cloudSyncBridge.listDesktopHosts(live.accountId)
        sendJson(res, 200, { hosts: summaries.map(mapConvexDesktopSummaryToCliHost) })
        return true
      }
      const upRes = await defaultApiHttpBoundary.fetch(
        `${cpOrigin}/api/internal/desktop/hosts?accountId=${encodeURIComponent(live.accountId)}`,
        {
          method: "GET",
          headers: {
            accept: "application/json",
            ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
          },
          timeoutMs: 15_000
        }
      )
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      sendJson(res, upRes.status, parsed)
      return true
    }
    if (req.method === "POST" && pathname === "/local/desktop/exec") {
      const body = await readBody(req)
      const command = typeof body["command"] === "string" ? body["command"].trim() : ""
      if (!command) {
        sendJson(res, 400, { code: "malformed", error: "command is required" })
        return true
      }
      const mutating = body["readOnly"] !== true
      const hostIdArg =
        typeof body["hostId"] === "string" && body["hostId"].trim().length > 0
          ? body["hostId"].trim()
          : undefined
      const cwdArg =
        typeof body["cwd"] === "string" && body["cwd"].trim().length > 0
          ? body["cwd"].trim()
          : undefined
      const desktopArgsHash = computeSideEffectArgsHash({
        command,
        ...(hostIdArg !== undefined ? { hostId: hostIdArg } : {}),
        ...(cwdArg !== undefined ? { cwd: cwdArg } : {})
      })
      const explicitToolCallId =
        typeof body["toolCallId"] === "string" && body["toolCallId"].trim().length > 0
          ? body["toolCallId"].trim()
          : ""
      const toolCallId =
        explicitToolCallId ||
        makeDeterministicToolCallId("desktop_exec", "desktop_exec", desktopArgsHash)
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
            target: "desktop_exec",
            toolName: "desktop_exec",
            argsHash: desktopArgsHash,
            verifiedRetry,
            confirmationToken
          }
        )
        if (!dupDecision.allowed) {
          sendSideEffectBlocked(res, dupDecision)
          return true
        }
      }

      if (canUseCloudSyncForAccount(live.accountId) && cloudSyncBridge) {
        const summaries = await cloudSyncBridge.listDesktopHosts(live.accountId)
        const resolved = resolveDesktopHostInSummaries(summaries, hostIdArg)
        if (!resolved.ok) {
          const status =
            resolved.code === "not_found" ? 404 : resolved.code === "offline" ? 503 : 400
          sendJson(res, status, { code: resolved.code, error: resolved.error })
          return true
        }
        const target = resolved.summary
        if (!target.online) {
          sendJson(res, 503, {
            code: "offline",
            error: `Desktop host "${target.host.label || target.host.hostId}" is offline.`
          })
          return true
        }
        const explicitGrantId = typeof body["grantId"] === "string" ? body["grantId"].trim() : ""
        const grant =
          explicitGrantId.length > 0
            ? target.activeGrants.find((g) => g.grantId === explicitGrantId)
            : target.activeGrants.find(
                (g) => g.rights.includes("terminal") || g.rights.includes("operate")
              )
        if (!grant) {
          sendJson(res, 403, {
            code: "revoked",
            error: `No active terminal grant found on host "${target.host.label || target.host.hostId}".`
          })
          return true
        }
        const timeoutMs =
          typeof body["timeoutMs"] === "number" && Number.isFinite(body["timeoutMs"])
            ? Math.max(1_000, Math.min(180_000, Math.floor(body["timeoutMs"])))
            : 60_000
        if (mutating) {
          const intent = createSideEffectIntent({
            turnId: live.currentTurnId,
            toolCallId,
            idempotencyKey,
            target: "desktop_exec",
            toolName: "desktop_exec",
            argsHash: desktopArgsHash,
            summary: command.slice(0, 160)
          })
          const intentSaved = await persistSideEffectEventImmediately(live, intent)
          if (!intentSaved) {
            sendJson(res, 503, {
              code: "side_effect_outbox_unavailable",
              error: "Failed to persist side-effect intent before desktop exec dispatch."
            })
            return true
          }
        }
        try {
          const enqueued = await cloudSyncBridge.enqueueDesktopExec({
            accountId: live.accountId,
            hostId: target.host.hostId,
            grantId: grant.grantId,
            epoch: typeof body["epoch"] === "number" ? body["epoch"] : grant.epoch,
            command,
            cwd: cwdArg,
            timeoutMs
          })
          const completed = await cloudSyncBridge.watchExecResult(
            enqueued.execId,
            timeoutMs + 10_000,
            { accountId: live.accountId }
          )
          const status =
            completed.status === "refused" ? 403 : completed.status === "timeout" ? 504 : 200
          if (mutating) {
            const committed =
              completed.status === "completed" &&
              (completed.exitCode === 0 || completed.exitCode === null)
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: committed ? "committed" : "failed",
                externalId: completed.execId,
                httpStatus: status,
                ...(!committed
                  ? {
                      error:
                        completed.error ||
                        completed.refusalCode ||
                        `desktop_exec ${completed.status} (exit=${String(completed.exitCode)})`
                    }
                  : {})
              })
            )
          }
          sendJson(res, status, {
            ok: completed.status === "completed",
            requestId: completed.execId,
            hostId: completed.hostId,
            status: completed.status,
            exitCode: completed.exitCode,
            signal: completed.signal,
            stdout: completed.stdout,
            stderr: completed.stderr,
            truncated: completed.truncated,
            durationMs: completed.durationMs ?? 0,
            ...(completed.refusalCode ? { code: completed.refusalCode } : {}),
            ...(completed.error ? { error: completed.error } : {})
          })
        } catch (err) {
          if (mutating) {
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: "failed",
                httpStatus: err instanceof CloudSyncBridgeError ? err.status : 502,
                error: err instanceof Error ? err.message : String(err)
              })
            )
          }
          if (err instanceof CloudSyncBridgeError) {
            const data =
              typeof err.errorData === "object" && err.errorData !== null
                ? (err.errorData as Record<string, unknown>)
                : null
            const code = typeof data?.["code"] === "string" ? data["code"] : undefined
            const reason = typeof data?.["reason"] === "string" ? data["reason"] : err.message
            const httpStatus =
              code === "not_found"
                ? 404
                : code === "offline"
                  ? 503
                  : code === "timeout" || err.status === 504
                    ? 504
                    : code
                      ? 403
                      : err.status >= 400 && err.status < 600
                        ? err.status
                        : 502
            sendJson(res, httpStatus, { error: reason, ...(code ? { code } : {}) })
            return true
          }
          throw err
        }
        return true
      }

      if (mutating) {
        const intent = createSideEffectIntent({
          turnId: live.currentTurnId,
          toolCallId,
          idempotencyKey,
          target: "desktop_exec",
          toolName: "desktop_exec",
          argsHash: desktopArgsHash,
          summary: command.slice(0, 160)
        })
        const intentSaved = await persistSideEffectEventImmediately(live, intent)
        if (!intentSaved) {
          sendJson(res, 503, {
            code: "side_effect_outbox_unavailable",
            error: "Failed to persist side-effect intent before desktop exec dispatch."
          })
          return true
        }
      }
      try {
        const upRes = await defaultApiHttpBoundary.fetch(`${cpOrigin}/api/internal/desktop/exec`, {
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
            accountId: live.accountId,
            conversationId: live.sessionId,
            turnId: live.currentTurnId,
            toolCallId,
            idempotencyKey
          }),
          timeoutMs: 190_000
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
          const execStatus = typeof parsedRec?.["status"] === "string" ? parsedRec["status"] : ""
          const exitCode = parsedRec?.["exitCode"]
          const committed =
            upRes.ok &&
            (execStatus === "" || execStatus === "completed") &&
            (exitCode === undefined || exitCode === null || exitCode === 0)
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
                        : `HTTP ${upRes.status}`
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
    sendJson(res, 405, { error: "Method not allowed" })
  } catch (err) {
    sendJson(res, 502, {
      error: `Control plane desktop relay unreachable: ${err instanceof Error ? err.message : String(err)}`
    })
  }
  return true
}

/**
 * Shared Progressive MCP Tool Gateway helper used by both:
 *   1. `POST /local/gateway` (Streamable HTTP MCP JSON-RPC 2.0 for Phase B native drivers)
 *   2. `POST /local/gateway/{skills,search,describe,call,execute,resource}` (`oa-mcp` CLI)
 * Always pins accountId & projectId from the live session and enforces Side-Effect Outbox.
 */
export const invokeProgressiveGatewayOp = async (
  live: LiveSandboxWorker,
  op: LocalGatewayOp,
  body: Record<string, unknown>,
  reqHeaders: http.IncomingHttpHeaders
): Promise<{ readonly status: number; readonly body: unknown }> => {
  const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
  const upstreamPath = `/api/internal/mcp/gateway/${op}`
  const effectiveProjectId =
    typeof body["project_id"] === "string" && body["project_id"].trim().length > 0
      ? body["project_id"].trim()
      : typeof body["projectId"] === "string" && body["projectId"].trim().length > 0
        ? body["projectId"].trim()
        : live.projectId

  if (op === "call") {
    const rawCalls = body["calls"]
    const callsArr = Array.isArray(rawCalls) ? rawCalls : rawCalls ? [rawCalls] : []
    const firstCall =
      callsArr.length > 0 && typeof callsArr[0] === "object" && callsArr[0] !== null
        ? (callsArr[0] as Record<string, unknown>)
        : null
    const primaryPath =
      callsArr.length === 1 && typeof firstCall?.["path"] === "string"
        ? firstCall["path"].trim()
        : `batch:${callsArr.map((c) => (typeof (c as Record<string, unknown>)?.["path"] === "string" ? String((c as Record<string, unknown>)["path"]).trim() : "?")).join(",")}`
    const isAllReadOnly =
      callsArr.length > 0 &&
      callsArr.every((c) => {
        if (!c || typeof c !== "object") return false
        const p =
          typeof (c as Record<string, unknown>)["path"] === "string"
            ? String((c as Record<string, unknown>)["path"]).trim()
            : ""
        if (!p) return false
        if (live.toolReadOnlyCache.get(`gw\0${p}`) === true) return true
        return /\.(list|get|workspace|list_hosts|list_facts|verify_ledger|list_tools)$/.test(p)
      })
    const mutating = !isAllReadOnly
    const argsHash = computeSideEffectArgsHash(rawCalls ?? {})
    const toolCallId = makeDeterministicToolCallId("mcp", `gw:${primaryPath}`, argsHash)
    const headerIdemKey =
      typeof reqHeaders["idempotency-key"] === "string" &&
      reqHeaders["idempotency-key"].trim().length > 0
        ? reqHeaders["idempotency-key"].trim()
        : ""
    const idempotencyKey =
      headerIdemKey || computeSideEffectIdempotencyKey(live.currentTurnId, toolCallId)
    const verifiedRetry =
      body["verifiedRetry"] === true || reqHeaders["x-oa-verified-retry"] === "true"
    const confirmationToken =
      typeof body["confirmationToken"] === "string" && body["confirmationToken"].trim().length > 0
        ? body["confirmationToken"].trim()
        : typeof reqHeaders["x-oa-confirmation-token"] === "string" &&
            reqHeaders["x-oa-confirmation-token"].trim().length > 0
          ? reqHeaders["x-oa-confirmation-token"].trim()
          : undefined

    if (mutating) {
      const dupDecision = checkSideEffectDuplicate(
        buildSideEffectLedger(live.sideEffectLedger),
        {
          idempotencyKey,
          target: "mcp",
          toolName: `gw:${primaryPath}`,
          argsHash,
          verifiedRetry,
          confirmationToken
        }
      )
      if (!dupDecision.allowed) {
        return {
          status: 409,
          body: {
            error: dupDecision.message,
            code: dupDecision.code,
            state: dupDecision.state,
            idempotencyKey: dupDecision.entry.idempotencyKey,
            toolName: dupDecision.entry.toolName,
            argsHash: dupDecision.entry.argsHash,
            blocked: true,
            ...(dupDecision.receipt !== undefined ? { receipt: dupDecision.receipt } : {})
          }
        }
      }
      const intent = createSideEffectIntent({
        turnId: live.currentTurnId,
        toolCallId,
        idempotencyKey,
        target: "mcp",
        toolName: `gw:${primaryPath}`,
        argsHash,
        summary: `Gateway call ${primaryPath}`
      })
      const intentSaved = await persistSideEffectEventImmediately(live, intent)
      if (!intentSaved) {
        return {
          status: 503,
          body: {
            code: "side_effect_outbox_unavailable",
            error: "Failed to persist side-effect intent before progressive gateway call."
          }
        }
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
          ...(effectiveProjectId.length > 0
            ? { project_id: effectiveProjectId, projectId: effectiveProjectId }
            : {}),
          accountId: live.accountId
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
        const resultsArr = Array.isArray(parsedRec?.["results"]) ? parsedRec["results"] : []
        const committed =
          upRes.ok &&
          resultsArr.length > 0 &&
          resultsArr.every(
            (r) =>
              typeof r === "object" &&
              r !== null &&
              (r as Record<string, unknown>)["ok"] === true
          )
        await persistSideEffectEventImmediately(
          live,
          createSideEffectReceipt({
            idempotencyKey,
            turnId: live.currentTurnId,
            toolCallId,
            status: committed ? "committed" : "failed",
            httpStatus: upRes.status,
            ...(!committed
              ? {
                  error:
                    typeof parsedRec?.["error"] === "string"
                      ? parsedRec["error"]
                      : `Gateway call failed (${upRes.status})`
                }
              : {})
          })
        )
      }
      return { status: upRes.status, body: parsed }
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
      ...(effectiveProjectId.length > 0
        ? { project_id: effectiveProjectId, projectId: effectiveProjectId }
        : {}),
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
    op === "search" &&
    upRes.ok &&
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed)
  ) {
    const items = (parsed as Record<string, unknown>)["items"]
    if (Array.isArray(items)) {
      for (const item of items) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue
        const rec = item as Record<string, unknown>
        if (typeof rec["path"] === "string" && typeof rec["readOnly"] === "boolean") {
          live.toolReadOnlyCache.set(`gw\0${rec["path"].trim()}`, rec["readOnly"])
        }
      }
    }
  }
  return { status: upRes.status, body: parsed }
}
