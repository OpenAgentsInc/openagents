/**
 * `PsionicRunnerHost` — Pure TypeScript Effect v4 `ServerProcess` (`service.json`) host
 * replacing the retired CommonJS Unix-socket `openagents-runner-daemon.cjs` (`Wave 4B` / `#14810`).
 */
import { spawn, type ChildProcess } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  removeServiceRegistrationIfOwnedSync,
  start as startServerProcess,
  type StartedServerProcess
} from "../server/serverProcess.ts"
import type {
  RunnerHealthSnapshot,
  RunnerPendingRequest,
  RunnerSessionLiveState,
  SpawnRunnerSessionRequest
} from "./runnerTypes.ts"
import {
  denyStaleToolApprovalsOnRecovery,
  HandledMessagesLedger,
  mergeAdoptedOutboxes,
  SessionEventOutbox
} from "./sessionEventOutbox.ts"

interface LiveSubprocessSession {
  readonly sessionId: string
  readonly runtime: string
  readonly cwd: string
  readonly startedAtMs: number
  child: ChildProcess | null
  pid: number | null
  status: "running" | "idle" | "exited"
  lastActivityAtMs: number
  lastExitCode: number | null
}

export function runPsionicRunnerServiceHost(opts: {
  readonly stateRootDir: string
  readonly version: string
  readonly runnerId?: string | undefined
}): Effect.Effect<{
  readonly stopEffect: Effect.Effect<void>
  readonly awaitExitGateEffect: Effect.Effect<void>
}> {
  return Effect.gen(function* () {
    const stateRootDir = path.resolve(opts.stateRootDir)
    const serviceFile = path.join(stateRootDir, "service.json")
    const runnerId = opts.runnerId ?? `runner-${Date.now()}-${randomBytes(4).toString("hex")}`
    const outboxRoot = path.join(stateRootDir, "session-event-outbox")
    const outbox = new SessionEventOutbox({
      outboxRoot,
      runnerId,
      pid: process.pid,
      version: opts.version
    })
    const handled = new HandledMessagesLedger(path.join(stateRootDir, "handled-messages"))
    denyStaleToolApprovalsOnRecovery({ outboxRoot, ownRunnerId: runnerId, targetOutbox: outbox })
    mergeAdoptedOutboxes({ outboxRoot, ownRunnerId: runnerId, targetOutbox: outbox })

    const sessions = new Map<string, LiveSubprocessSession>()
    const startedAtMs = Date.now()
    let supersededAtMs: number | null = null
    let stoppingAtMs: number | null = null
    let startedRef: StartedServerProcess | null = null
    const scope = yield* Scope.make()
    const exitGate = yield* Deferred.make<void>()

    const emitOutboxEvent = (
      sessionId: string,
      kind: string,
      payload: Readonly<Record<string, unknown>>
    ) => {
      const appended = outbox.appendEvent({ sessionId, kind, payload })
      startedRef?.handle.feed.publishSync({
        type: "session.log",
        sessionID: sessionId,
        data: { runnerEvent: appended }
      })
      return appended
    }

    const checkSupersededDrainExit = () => {
      if (supersededAtMs === null) return
      const hasRunning = [...sessions.values()].some((s) => s.status === "running")
      if (!hasRunning) {
        outbox.markDrained()
        Deferred.doneUnsafe(exitGate, Exit.void)
      }
    }

    const dispatchCommand = async (
      cmd: string,
      args: Record<string, unknown>
    ): Promise<unknown> => {
      switch (cmd) {
        case "health": {
          const running = [...sessions.values()].filter((s) => s.status === "running").length
          return {
            ok: true,
            runnerId,
            pid: process.pid,
            version: opts.version,
            activeSessions: running,
            totalSessions: sessions.size,
            warmProcesses: sessions.size - running,
            supersededAtMs,
            stoppingAtMs
          } satisfies RunnerHealthSnapshot
        }
        case "mergeAdoptedOutboxes": {
          const adopted = mergeAdoptedOutboxes({
            outboxRoot,
            ownRunnerId: runnerId,
            targetOutbox: outbox
          })
          return { adoptedCount: adopted.length }
        }
        case "getUnackedEvents": {
          const sid = typeof args["sessionId"] === "string" ? args["sessionId"] : undefined
          return { events: outbox.getUnackedEvents(sid) }
        }
        case "ackEvents": {
          const seq = typeof args["seq"] === "number" ? args["seq"] : 0
          outbox.ackUpToSeq(seq)
          return { ok: true }
        }
        case "getSessionLiveStates": {
          const list: Array<RunnerSessionLiveState> = []
          const allIds = new Set<string>([
            ...sessions.keys(),
            ...outbox.getPendingRequests().map((r) => r.sessionId)
          ])
          for (const sid of allIds) {
            const live = sessions.get(sid)
            const pendingReqs = outbox.getPendingRequests(sid)
            list.push({
              sessionId: sid,
              runtime: live?.runtime ?? "psionic",
              cwd: live?.cwd ?? stateRootDir,
              status:
                live?.status === "exited"
                  ? live.lastExitCode === 0 || live.lastExitCode === null
                    ? "completed"
                    : "failed"
                  : (live?.status ?? "idle"),
              pid: live?.pid ?? null,
              startedAtMs: live?.startedAtMs ?? startedAtMs,
              updatedAtMs: live?.lastActivityAtMs ?? startedAtMs,
              acceptedMessageIds: handled.loaded(sid),
              pendingRequestIds: pendingReqs.map((r) => r.requestId),
              pendingRequests: pendingReqs
            })
          }
          return { sessions: list }
        }
        case "spawnSession": {
          const req = args as unknown as SpawnRunnerSessionRequest
          if (req.messageId && !handled.markHandled(req.sessionId, req.messageId)) {
            return { deduplicated: true, pid: sessions.get(req.sessionId)?.pid ?? null }
          }
          const prev = sessions.get(req.sessionId)
          if (prev?.child && prev.status === "running") {
            try {
              prev.child.kill("SIGTERM")
            } catch {
              // Ignore
            }
          }
          const child = spawn(req.command, [...(req.args ?? [])], {
            cwd: req.cwd,
            env: { ...process.env, ...(req.env ?? {}), SSH_CONNECTION: "1" },
            stdio: ["pipe", "pipe", "pipe"]
          })
          if (req.initialStdin) {
            child.stdin.write(req.initialStdin)
          }
          const nowMs = Date.now()
          const entry: LiveSubprocessSession = {
            sessionId: req.sessionId,
            runtime: req.runtime,
            cwd: req.cwd,
            startedAtMs: nowMs,
            child,
            pid: child.pid ?? null,
            status: "running",
            lastActivityAtMs: nowMs,
            lastExitCode: null
          }
          sessions.set(req.sessionId, entry)

          const attachLines = (
            stream: NodeJS.ReadableStream | null,
            kind: "stdout_line" | "stderr_line"
          ) => {
            if (!stream) return
            const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
            rl.on("line", (line) => {
              entry.lastActivityAtMs = Date.now()
              emitOutboxEvent(req.sessionId, kind, { line })
            })
          }
          attachLines(child.stdout, "stdout_line")
          attachLines(child.stderr, "stderr_line")
          child.once("exit", (code, sig) => {
            entry.status = "exited"
            entry.lastExitCode = code
            entry.lastActivityAtMs = Date.now()
            emitOutboxEvent(req.sessionId, "process_exit", { code, signal: sig })
            checkSupersededDrainExit()
          })
          return { deduplicated: false, pid: entry.pid }
        }
        case "sendSessionInput": {
          const sid = String(args["sessionId"] ?? "")
          const msgId = typeof args["messageId"] === "string" ? args["messageId"] : undefined
          if (msgId && !handled.markHandled(sid, msgId)) {
            return { deduplicated: true }
          }
          const entry = sessions.get(sid)
          if (entry?.child && entry.status === "running") {
            entry.child.stdin?.write(String(args["data"] ?? ""))
            if (args["markIdle"] === true) entry.status = "idle"
          }
          return { deduplicated: false }
        }
        case "registerPendingRequest": {
          const req: RunnerPendingRequest = {
            requestId:
              typeof args["requestId"] === "string" && args["requestId"].trim()
                ? args["requestId"].trim()
                : `req_${randomUUID().slice(0, 12)}`,
            sessionId: String(args["sessionId"] ?? ""),
            kind: args["kind"] === "question" ? "question" : "toolApproval",
            payload: (args["payload"] as Record<string, unknown>) ?? {},
            createdAtMs: Date.now()
          }
          outbox.recordPendingRequest(req)
          emitOutboxEvent(req.sessionId, "pending_request_registered", { request: req })
          return req
        }
        case "resolvePendingRequest": {
          const resolved = outbox.resolvePendingRequest(String(args["requestId"] ?? ""))
          if (!resolved) return { resolved: false }
          if (typeof args["stdinReply"] === "string") {
            sessions.get(resolved.sessionId)?.child?.stdin?.write(args["stdinReply"])
          }
          emitOutboxEvent(resolved.sessionId, "pending_request_resolved", {
            requestId: resolved.requestId,
            decision: String(args["decision"] ?? "")
          })
          return { resolved: true, sessionId: resolved.sessionId }
        }
        case "cancelSession": {
          const sid = String(args["sessionId"] ?? "")
          const entry = sessions.get(sid)
          if (!entry?.child || entry.status !== "running") return { cancelled: false }
          try {
            entry.child.kill("SIGTERM")
          } catch {
            // Ignore
          }
          return { cancelled: true }
        }
        default:
          throw new Error(`Unsupported runner command: ${cmd}`)
      }
    }

    startedRef = yield* startServerProcess({
      serverId: runnerId,
      version: opts.version,
      serviceFile,
      defaultDirectory: stateRootDir,
      sanitizeEnv: false,
      fallbackWebHandler: async (req) => {
        const url = new URL(req.url)
        if (url.pathname === "/v1/runner/invoke" && req.method === "POST") {
          const body = (await req.json()) as { cmd: string; args?: Record<string, unknown> }
          const result = await dispatchCommand(body.cmd, body.args ?? {})
          return Response.json({ ok: true, result })
        }
        if (url.pathname === "/v1/runner/supersede" && req.method === "POST") {
          supersededAtMs = Date.now()
          if (startedRef?.serviceFilePath) {
            removeServiceRegistrationIfOwnedSync(
              startedRef.serviceFilePath,
              startedRef.registration.token
            )
          }
          checkSupersededDrainExit()
          return Response.json({ ok: true, supersededAtMs })
        }
        if (url.pathname === "/v1/runner/shutdown" && req.method === "POST") {
          const body = (await req.json().catch(() => ({}))) as { scope?: string }
          if (body.scope === "quit") {
            stoppingAtMs = Date.now()
            for (const s of sessions.values()) {
              try {
                s.child?.kill("SIGTERM")
              } catch {
                // Ignore
              }
            }
            outbox.markDrained()
            Deferred.doneUnsafe(exitGate, Exit.void)
          }
          return Response.json({ ok: true })
        }
        return null
      }
    }).pipe(Scope.provide(scope), Effect.orDie)

    const stopEffect: Effect.Effect<void> = Effect.gen(function* () {
      if (startedRef) {
        yield* startedRef.stop.pipe(Effect.ignore)
        startedRef = null
      }
      yield* Scope.close(scope, Exit.void).pipe(Effect.ignore)
    })

    const awaitExitGateEffect: Effect.Effect<void> = Deferred.await(exitGate).pipe(
      Effect.flatMap(() => stopEffect)
    )

const isDirectRunnerHostEntry = (): boolean => {
  if ("parentPort" in process || !process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  if (path.resolve(process.argv[1]) !== selfPath) return false
  return path.basename(selfPath).toLowerCase().startsWith("psionicrunnerhost")
}

    if (!isDirectRunnerHostEntry()) {
      yield* Effect.forkIn(awaitExitGateEffect, scope)
    }

    return { stopEffect, awaitExitGateEffect }
  })
}

if (
  !("parentPort" in process) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
  path.basename(fileURLToPath(import.meta.url)).toLowerCase().startsWith("psionicrunnerhost")
) {
  const stateRootDir = process.argv[2] ?? process.cwd()
  const version = process.argv[3] ?? "1.0.0"
  void Effect.runPromise(
    runPsionicRunnerServiceHost({ stateRootDir, version }).pipe(
      Effect.flatMap((host) => host.awaitExitGateEffect),
      Effect.tap(() =>
        Effect.sync((): void => {
          process.exit(0)
        })
      )
    )
  )
}
