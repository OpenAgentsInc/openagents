/**
 * Authenticated session control-plane HTTP routes (`/sessions/:id/stream`,
 * `/sessions/:id/prepare`, `/sessions/:id/turn`, `/sessions/:id/approve`,
 * `/sessions/:id/steer`, and `/sessions/:id/stop`) for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { Fiber } from "effect"
import type http from "node:http"
import { sandboxRuntime } from "./sandbox-runtime.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import {
  encodeAnswerLine,
  encodeInterruptLine,
  encodeSteerLine,
  encodeStopLine
} from "@openagentsinc/shared/wire-encode.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"
import {
  DEFAULT_REPOS,
  parseGitAuth,
  parseRequestedRepos,
  prepareSessionRepos,
  writeSessionGitAuth
} from "./bridge-git-hydration.ts"
import { recordAndBroadcastLine } from "./bridge-persistence.ts"
import {
  assertSessionAccountAccess,
  canUseCloudSyncForAccount,
  DEFAULT_CALLBACK_URL,
  isAllowedCallbackUrl,
  isBridgePersisting,
  MAX_STREAM_DURATION_MS,
  passiveStreams,
  readBody,
  removeClient,
  runBridgeStreamLifecycleEffect,
  sendJson,
  sessionIsolation,
  workers
} from "./bridge-state.ts"
import { handleSessionTurnAction, type BridgeDriverDeps } from "./bridge-turn-runner.ts"
import type { HistoryEntry, PassiveStreamClient } from "./bridge-types.ts"
import { ensureWorker, writeWorkerLine } from "./bridge-worker-proc.ts"
import { SessionTenantConflictError } from "./session-isolation.ts"

export const handleSessionControlRoute = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  pathname: string,
  deps: BridgeDriverDeps
): Promise<boolean> => {
  const match =
    /^\/sessions\/([a-zA-Z0-9_][a-zA-Z0-9._-]{0,63})\/(stream|prepare|turn|approve|steer|stop)$/.exec(
      pathname
    )
  if (!match || !isValidWorkspaceSessionId(match[1]!)) {
    return false
  }

  const sessionId = match[1]!
  const action = match[2]!

  try {
    if (req.method === "GET" && action === "stream") {
      const streamAccess = await assertSessionAccountAccess(req, sessionId, {
        requireAccountWhenBound: true
      })
      if (!streamAccess.ok) {
        sendJson(res, 403, { error: streamAccess.error ?? "Session belongs to a different account" })
        return true
      }
      const headerAcct = streamAccess.accountId
      if (headerAcct.length > 0) {
        await sessionIsolation.bindAccount(sessionId, headerAcct)
      }
      const headerCbRaw = req.headers["x-oa-callback-url"]
      const headerCb =
        typeof headerCbRaw === "string" && isAllowedCallbackUrl(headerCbRaw)
          ? headerCbRaw.trim()
          : ""

      const existing = workers.get(sessionId)
      const hasLiveWorker =
        existing !== undefined &&
        ((existing.child !== null && existing.child.exitCode === null && !existing.child.killed) ||
          existing.nativeDriver !== null ||
          existing.running)

      // Do NOT spawn an oa-worker process or allocate a /workspace/<sessionId> tmpfs dir
      // merely because a tab or reconnect opened GET /stream on an idle session. Attach
      // passively and promote into live.clients automatically if POST /turn arrives later.
      if (!hasLiveWorker) {
        const effectiveCallback =
          headerCb || (isAllowedCallbackUrl(DEFAULT_CALLBACK_URL) ? DEFAULT_CALLBACK_URL : "")
        const bridgePersists =
          headerAcct.length > 0 &&
          (canUseCloudSyncForAccount(headerAcct) || effectiveCallback.length > 0)
        const existingSet = passiveStreams.get(sessionId) ?? new Set<PassiveStreamClient>()
        const isPrimaryPassive = !bridgePersists && existingSet.size === 0

        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
          "x-oa-bridge-persists": bridgePersists ? "1" : "0",
          "x-oa-persist": bridgePersists ? "0" : isPrimaryPassive ? "1" : "0",
          "x-oa-worker-running": "0",
          "x-oa-has-replay": "0",
          "x-oa-turn-id": "",
          "x-oa-stream-seq": "0"
        })
        res.write(
          `${JSON.stringify({
            kind: "ready",
            running: false,
            turnId: "",
            streamSeq: 0
          })}\n`
        )

        let cleaned = false
        let lifecycleFiber: Fiber.Fiber<void, never> | null = null
        const detachTimers = () => {
          if (lifecycleFiber !== null) {
            const fiber = lifecycleFiber
            lifecycleFiber = null
            sandboxRuntime.runFork(Fiber.interrupt(fiber))
          }
        }
        const entry: PassiveStreamClient = {
          res,
          accountId: headerAcct,
          callbackUrl: effectiveCallback,
          detachTimers
        }
        existingSet.add(entry)
        passiveStreams.set(sessionId, existingSet)

        const cleanupPassive = () => {
          if (cleaned) return
          cleaned = true
          detachTimers()
          const set = passiveStreams.get(sessionId)
          if (set) {
            set.delete(entry)
            if (set.size === 0) passiveStreams.delete(sessionId)
          }
          const promoted = workers.get(sessionId)
          if (promoted) {
            removeClient(promoted, res)
          }
          if (!res.writableEnded) {
            try {
              res.end()
            } catch (err) {
              recordNonFatalError("bridge-session-routes", err, "passive.end")
            }
          }
        }
        lifecycleFiber = sandboxRuntime.runFork(
          runBridgeStreamLifecycleEffect({
            pingIntervalMs: 20_000,
            maxDurationMs: MAX_STREAM_DURATION_MS,
            onPing: () => {
              if (res.writableEnded || res.destroyed) {
                cleanupPassive()
                return false
              }
              try {
                res.write(`${JSON.stringify({ kind: "ping" })}\n`)
                return true
              } catch (err) {
                recordNonFatalError("bridge-session-routes", err, "passive.ping")
                cleanupPassive()
                return false
              }
            },
            onMaxDuration: () => {
              if (!res.writableEnded && !res.destroyed) {
                try {
                  res.write(
                    `${JSON.stringify({ kind: "stream_rollover", reason: "max_stream_duration" })}\n`
                  )
                } catch (err) {
                  recordNonFatalError("bridge-session-routes", err, "passive.rollover")
                }
              }
              cleanupPassive()
            }
          })
        )
        res.once("close", cleanupPassive)
        res.once("error", cleanupPassive)
        req.once("aborted", cleanupPassive)
        req.once("close", () => {
          if (req.destroyed || res.destroyed) cleanupPassive()
        })
        return true
      }

      const live = existing
      live.lastActiveAt = Date.now()
      // Immutable account binding: bind ONLY if unset, NEVER overwrite an existing owner!
      if (headerAcct.length > 0 && live.accountId.length === 0) {
        live.accountId = headerAcct
      }
      if (headerCb.length > 0) {
        live.callbackUrl = headerCb
      }

      const bridgePersists = isBridgePersisting(live)
      const isPrimary =
        !bridgePersists &&
        (live.primaryClient === null ||
          live.primaryClient.writableEnded ||
          live.primaryClient.destroyed)
      if (isPrimary) {
        live.primaryClient = res
      }

      const afterDbRaw = url.searchParams.get("after_db_event_id")
      const afterDbEventId =
        afterDbRaw !== null && /^\d+$/.test(afterDbRaw.trim()) ? Number(afterDbRaw.trim()) : null
      const afterStreamRaw = url.searchParams.get("after_stream_seq")
      const afterStreamSeq =
        afterStreamRaw !== null && /^\d+$/.test(afterStreamRaw.trim())
          ? Number(afterStreamRaw.trim())
          : null

      const replayEntries: ReadonlyArray<HistoryEntry> =
        afterStreamSeq !== null
          ? live.history.filter((entry) => entry.seq > afterStreamSeq)
          : afterDbEventId !== null && bridgePersists
            ? live.history.filter(
                (entry) =>
                  entry.persistable &&
                  (entry.persistedEventId === null || entry.persistedEventId > afterDbEventId)
              )
            : []

      res.writeHead(200, {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        "x-oa-bridge-persists": bridgePersists ? "1" : "0",
        "x-oa-persist": bridgePersists ? "0" : isPrimary ? "1" : "0",
        "x-oa-worker-running": live.running ? "1" : "0",
        "x-oa-has-replay": replayEntries.length > 0 ? "1" : "0",
        "x-oa-turn-id": live.currentTurnId,
        "x-oa-stream-seq": String(live.streamSeq)
      })
      res.write(
        `${JSON.stringify({
          kind: "ready",
          running: live.running,
          turnId: live.currentTurnId,
          streamSeq: live.streamSeq
        })}\n`
      )
      if (live.latestTodosLine) {
        res.write(live.latestTodosLine)
      }
      for (const entry of replayEntries) {
        res.write(entry.line)
      }
      live.clients.add(res)
      let cleaned = false
      let lifecycleFiber: Fiber.Fiber<void, never> | null = null
      const cleanup = () => {
        if (cleaned) return
        cleaned = true
        if (lifecycleFiber !== null) {
          const fiber = lifecycleFiber
          lifecycleFiber = null
          sandboxRuntime.runFork(Fiber.interrupt(fiber))
        }
        removeClient(live, res)
        if (!res.writableEnded) {
          try {
            res.end()
          } catch (err) {
            recordNonFatalError("bridge-session-routes", err, "active.end")
          }
        }
      }
      lifecycleFiber = sandboxRuntime.runFork(
        runBridgeStreamLifecycleEffect({
          pingIntervalMs: 20_000,
          maxDurationMs: MAX_STREAM_DURATION_MS,
          onPing: () => {
            if (res.writableEnded || res.destroyed) {
              cleanup()
              return false
            }
            try {
              res.write(`${JSON.stringify({ kind: "ping" })}\n`)
              return true
            } catch (err) {
              recordNonFatalError("bridge-session-routes", err, "active.ping")
              cleanup()
              return false
            }
          },
          onMaxDuration: () => {
            if (!res.writableEnded && !res.destroyed) {
              try {
                res.write(
                  `${JSON.stringify({ kind: "stream_rollover", reason: "max_stream_duration" })}\n`
                )
              } catch (err) {
                recordNonFatalError("bridge-session-routes", err, "active.rollover")
              }
            }
            cleanup()
          }
        })
      )
      res.once("close", cleanup)
      res.once("error", cleanup)
      req.once("aborted", cleanup)
      req.once("close", () => {
        if (req.destroyed || res.destroyed) cleanup()
      })
      return true
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" })
      return true
    }

    const body = await readBody(req)
    const bodyAccountId =
      typeof body["accountId"] === "string" && body["accountId"].trim().length > 0
        ? body["accountId"].trim()
        : ""
    const postAccess = await assertSessionAccountAccess(req, sessionId, {
      bodyAccountId,
      requireAccountWhenBound: action === "turn" || action === "prepare"
    })
    if (!postAccess.ok) {
      sendJson(res, 403, { error: postAccess.error ?? "Session belongs to a different account" })
      return true
    }
    const reqAccountId = postAccess.accountId
    const reqCwd = typeof body["cwd"] === "string" && body["cwd"].length > 0 ? body["cwd"] : undefined
    const spawnOaWorkerEarly = action === "turn" || action === "prepare" ? false : undefined
    const live = await ensureWorker(sessionId, reqCwd, {
      spawnOaWorker: spawnOaWorkerEarly,
      accountId: reqAccountId || undefined
    })
    if (reqAccountId.length > 0) {
      await sessionIsolation.bindAccount(sessionId, reqAccountId)
      if (live.accountId.length === 0) {
        live.accountId = reqAccountId
      }
    }

    const gitAuth = parseGitAuth(body["gitAuth"])
    if (gitAuth) {
      live.lastGitAuth = gitAuth
      writeSessionGitAuth(live.sessionId, gitAuth)
    }

    if (action === "prepare") {
      const repos = parseRequestedRepos(body["repos"]) ?? DEFAULT_REPOS
      const setupCommand = typeof body["setupCommand"] === "string" ? body["setupCommand"] : undefined
      live.activeRepos = repos
      live.configuredSetupCommand = setupCommand
      const ready = await prepareSessionRepos(live, repos, setupCommand, gitAuth)
      sendJson(res, 200, { ok: true, cwd: live.cwd, repos: ready })
      return true
    }

    if (action === "turn") {
      await handleSessionTurnAction(res, sessionId, live, body, gitAuth, deps)
      return true
    }

    if (action === "approve") {
      const approvePayload = {
        answer: body["answer"] === true,
        ticket: typeof body["ticket"] === "number" ? body["ticket"] : 0,
        why: typeof body["why"] === "string" ? body["why"] : undefined,
        option: typeof body["option"] === "string" ? body["option"] : undefined
      }
      if (live.harness !== "oa-worker" && live.nativeDriver) {
        await live.nativeDriver.approve(approvePayload)
      } else {
        writeWorkerLine(live, encodeAnswerLine(approvePayload))
      }
      sendJson(res, 200, { ok: true })
      return true
    }

    if (action === "steer") {
      const steer = typeof body["steer"] === "string" ? body["steer"].trim() : ""
      if (!steer) {
        sendJson(res, 400, { error: "steer is required" })
        return true
      }
      const steerId = typeof body["id"] === "string" ? body["id"] : `steer-${Date.now()}`
      const steerTurn = typeof body["turn"] === "number" ? body["turn"] : live.turnCount
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "steer",
          id: steerId,
          status: "queued",
          turn: steerTurn,
          turnId: live.currentTurnId,
          reason: "",
          text: steer
        })
      )
      if (live.harness !== "oa-worker" && live.nativeDriver) {
        await live.nativeDriver.steer({ id: steerId, steer, turn: steerTurn })
      } else {
        writeWorkerLine(
          live,
          encodeSteerLine({
            id: steerId,
            steer,
            turn: steerTurn
          })
        )
      }
      sendJson(res, 200, { ok: true })
      return true
    }

    if (action === "stop") {
      live.userStopped = true
      if (live.harness !== "oa-worker" && live.nativeDriver) {
        await live.nativeDriver.stop({ interrupt: body["interrupt"] === true })
      } else {
        writeWorkerLine(
          live,
          body["interrupt"] === true
            ? encodeInterruptLine(body["resubmit"] === true)
            : encodeStopLine()
        )
      }
      sendJson(res, 200, { ok: true })
      return true
    }
  } catch (err) {
    if (err instanceof SessionTenantConflictError) {
      sendJson(res, 403, { error: err.message, code: err.code })
      return true
    }
    sendJson(res, 500, {
      error: redactProviderSecrets(err instanceof Error ? err.message : String(err))
    })
    return true
  }

  return false
}
