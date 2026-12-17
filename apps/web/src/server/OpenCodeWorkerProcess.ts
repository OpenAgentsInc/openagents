/**
 * `PsionicEngine` (`ServerFetch.make` + `WebCloudSandboxLayer`) Worker adapter for
 * OpenAgents Cloud Control Plane (`apps/web/src/server/OpenCodeWorkerProcess.ts`, Wave 4C `#14811`).
 *
 * Implements `OaWorkerHandle` consumed by `SandboxBridge` / `SessionHub` (powering Web and
 * iOS Cloud Sessions) using zero-TCP `ServerFetch.make` + `PsionicClient` + `WebCloudSandboxLayer`
 * inside the caller's `Scope` (`0` TCP sockets, `0` legacy SDK / `10.9 MB` `models-dev`),
 * streaming ALL rich `SessionEvent`s (`subagent`, `job`, `diff`, `context_usage`, `permit`,
 * `todos`, `stats`, `phase`, `thought`, `command`, `view`, `reply`, `ended`) losslessly.
 */
import { Config, Data, Effect, Option, Scope } from "effect"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import type { WorkerAuthStatus } from "@openagentsinc/shared/api.ts"
import type { TaskWireOptions, WorkerEvent } from "@openagentsinc/shared/wire.ts"
import {
  createWebCloudSandboxHost,
  resolveCloudApiOriginFromEnv,
  resolveCloudAuthHeaderFromEnv,
  resolveCloudInferenceUrlFromEnv,
  type WebCloudAttachment
} from "@openagentsinc/agent/psionic-engine/layers/webCloudSandbox.ts"
import { serverFetchCompat } from "./http/effectHttp.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"

export class WorkerProcessError extends Data.TaggedError("WorkerProcessError")<{
  readonly message: string
}> {
  constructor(message: string) {
    super({ message })
  }
}

export interface OaWorkerHandle {
  readonly pid: number | null
  readonly sendPinned: (pinned: string) => Effect.Effect<void, WorkerProcessError>
  readonly setApiOrigin?: ((origin: string) => Effect.Effect<void, WorkerProcessError>) | undefined
  readonly setGitAuth?:
    | ((
        gitAuth: {
          readonly token: string
          readonly login?: string | undefined
          readonly apiBaseUrl?: string | undefined
        } | null
      ) => Effect.Effect<void, WorkerProcessError>)
    | undefined
  readonly sendTask: (opts: TaskWireOptions) => Effect.Effect<void, WorkerProcessError>
  readonly sendAnswer: (opts: {
    readonly answer: boolean
    readonly ticket: number
    readonly why?: string | undefined
    readonly option?: string | undefined
  }) => Effect.Effect<void, WorkerProcessError>
  readonly sendSteer: (opts: {
    readonly id: string
    readonly steer: string
    readonly turn?: number | undefined
  }) => Effect.Effect<void, WorkerProcessError>
  readonly sendStop: () => Effect.Effect<void, WorkerProcessError>
  readonly sendInterrupt: (resubmit?: boolean) => Effect.Effect<void, WorkerProcessError>
  readonly stderrTail: () => string
}

export interface SpawnOpenCodeWorkerOptions {
  readonly cwd: string
  readonly sessionId?: string | undefined
  readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly onEvent: (event: WorkerEvent) => void
  readonly onExit: (code: number | null, signal: NodeJS.Signals | null, stderrTail: string) => void
}

const mergedWorkerEnv = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> => ({
  ...buildChildProcessEnv(),
  ...(extraEnv ?? {})
})

export const resolveCloudAuthHeader = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string | null => resolveCloudAuthHeaderFromEnv(mergedWorkerEnv(extraEnv))

export const resolveCloudApiOrigin = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string => resolveCloudApiOriginFromEnv(mergedWorkerEnv(extraEnv))

export const resolveCloudInferenceUrl = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string | undefined => resolveCloudInferenceUrlFromEnv(mergedWorkerEnv(extraEnv))

export const probeOpenCodeAuth = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): Effect.Effect<WorkerAuthStatus> =>
  Effect.sync(() => {
    const env = mergedWorkerEnv(extraEnv)
    const header = resolveCloudAuthHeaderFromEnv(env)
    const hasVertex =
      Boolean((env["OA_VERTEX_SERVICE_ACCOUNT_JSON"] ?? "").trim()) ||
      Boolean((env["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim()) ||
      Boolean((env["GOOGLE_CLOUD_PROJECT"] ?? "").trim()) ||
      Boolean((env["OA_VERTEX_PROJECT"] ?? "").trim())
    const ready = header !== null || hasVertex
    return {
      binary: "psionic-engine",
      source:
        header !== null ? "opencode_cloud_bearer" : hasVertex ? "opencode_vertex" : "unauthenticated",
      ready,
      label: ready
        ? "PsionicEngine · Gemini 4 Neon"
        : "Log in to OpenAgents to run Gemini 4 Neon"
    }
  })

const WORKER_EVENT_KINDS = new Set<string>([
  "ready",
  "journal",
  "turn",
  "thought",
  "reply",
  "command",
  "view",
  "ask",
  "permit",
  "todos",
  "stats",
  "meta",
  "steer",
  "phase",
  "ended",
  "stream_rollover",
  "subagent",
  "job",
  "diff",
  "context_usage"
])

/**
 * Lossless mapper from rich `PsionicEngine` / `SessionEvent` / `WorkerEvent` structures
 * onto `WorkerEvent` (replacing the former lossy 7-event truncation).
 */
export const mapEngineEventToWorkerEvent = (
  ev: Readonly<Record<string, unknown>> | WorkerEvent
): WorkerEvent | null => {
  const rec = ev as Readonly<Record<string, unknown>>
  const kind = typeof rec["kind"] === "string" ? rec["kind"] : ""
  if (kind.length === 0) return null

  switch (kind) {
    case "turn_status": {
      const phase = typeof rec["phase"] === "string" ? rec["phase"].trim() : ""
      if (phase.length === 0) return null
      const detail =
        typeof rec["detail"] === "string" && rec["detail"].trim().length > 0
          ? rec["detail"].trim()
          : undefined
      return {
        kind: "phase",
        phase,
        label: phase,
        ...(detail !== undefined ? { detail } : {})
      }
    }
    case "permission_asked": {
      const action = typeof rec["action"] === "string" ? rec["action"] : "permission"
      const message = typeof rec["message"] === "string" && rec["message"] ? rec["message"] : action
      const resources = Array.isArray(rec["resources"])
        ? rec["resources"].filter((x): x is string => typeof x === "string")
        : []
      return {
        kind: "permit",
        ticket: typeof rec["ticket"] === "number" ? rec["ticket"] : 1,
        question: false,
        title: message,
        command: resources.length > 0 ? `${action} ${resources.join(" ")}` : action,
        options: ["allow_once", "allow_session"]
      }
    }
    case "subagent_spawned":
      return {
        kind: "subagent",
        subagentId: String(rec["id"] ?? ""),
        agent: String(rec["agent"] ?? "general"),
        description: String(rec["description"] ?? ""),
        directory: typeof rec["directory"] === "string" ? rec["directory"] : undefined,
        status:
          rec["status"] === "completed" || rec["status"] === "failed" || rec["status"] === "stopped"
            ? rec["status"]
            : "running",
        ...(typeof rec["output"] === "string" ? { output: rec["output"] } : {})
      }
    case "subagent_update": {
      const sub =
        typeof rec["subagent"] === "object" && rec["subagent"] !== null
          ? (rec["subagent"] as Record<string, unknown>)
          : undefined
      if (!sub) return null
      return {
        kind: "subagent",
        subagentId: String(sub["id"] ?? ""),
        agent: String(sub["agent"] ?? "general"),
        description: String(sub["description"] ?? ""),
        directory: typeof sub["directory"] === "string" ? sub["directory"] : undefined,
        status:
          sub["status"] === "completed" || sub["status"] === "failed" || sub["status"] === "stopped"
            ? sub["status"]
            : "running",
        ...(typeof sub["toolCount"] === "number" ? { toolCount: sub["toolCount"] } : {}),
        ...(typeof sub["currentAction"] === "string"
          ? { currentAction: sub["currentAction"] }
          : {}),
        ...(typeof sub["waitingPermission"] === "boolean"
          ? { waitingPermission: sub["waitingPermission"] }
          : {}),
        ...(typeof sub["reply"] === "string" && sub["reply"].length > 0
          ? { output: sub["reply"] }
          : {}),
        ...(typeof sub["errorText"] === "string" && sub["errorText"].length > 0
          ? { errorText: sub["errorText"] }
          : {})
      }
    }
    case "job_update": {
      const job =
        typeof rec["job"] === "object" && rec["job"] !== null
          ? (rec["job"] as Record<string, unknown>)
          : undefined
      if (!job) return null
      const rawKind = job["kind"]
      const jobKind =
        rawKind === "image" || rawKind === "video" || rawKind === "codemode" ? rawKind : "shell"
      return {
        kind: "job",
        jobId: String(job["id"] ?? ""),
        jobKind,
        status:
          job["status"] === "completed" || job["status"] === "failed" || job["status"] === "stopped"
            ? job["status"]
            : "running",
        title: String(job["title"] ?? job["command"] ?? ""),
        command: String(job["command"] ?? ""),
        ...(typeof job["cwd"] === "string" ? { cwd: job["cwd"] } : {}),
        ...(typeof job["pid"] === "number" || job["pid"] === null ? { pid: job["pid"] } : {}),
        ...(typeof job["exitCode"] === "number" || job["exitCode"] === null
          ? { exitCode: job["exitCode"] }
          : {}),
        ...(typeof job["outputPreview"] === "string"
          ? { outputPreview: job["outputPreview"] }
          : {}),
        ...(typeof job["startedAtMs"] === "number" ? { startedAtMs: job["startedAtMs"] } : {}),
        ...(typeof job["endedAtMs"] === "number" || job["endedAtMs"] === null
          ? { endedAtMs: job["endedAtMs"] }
          : {})
      }
    }
    case "usage": {
      const inputTokens = typeof rec["inputTokens"] === "number" ? rec["inputTokens"] : 0
      const outputTokens = typeof rec["outputTokens"] === "number" ? rec["outputTokens"] : 0
      const cacheReadTokens = typeof rec["cacheReadTokens"] === "number" ? rec["cacheReadTokens"] : 0
      const cacheWriteTokens =
        typeof rec["cacheWriteTokens"] === "number" ? rec["cacheWriteTokens"] : 0
      const reasoningTokens =
        typeof rec["reasoningTokens"] === "number" ? rec["reasoningTokens"] : 0
      const model = typeof rec["model"] === "string" ? rec["model"] : "google/gemini-4-neon"
      const totalPrompt = inputTokens + cacheReadTokens + cacheWriteTokens
      const costUsdMicros = computeInferenceCostMicros({
        model,
        inputTokens: totalPrompt,
        outputTokens: outputTokens + reasoningTokens,
        cachedInputTokens: cacheReadTokens
      })
      return {
        kind: "stats",
        ttftMs: 0,
        decodeMs: 0,
        outputTokens,
        ...(totalPrompt > 0 ? { inputTokens: totalPrompt } : {}),
        ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
        ...(costUsdMicros > 0 ? { costUsdMicros } : {})
      }
    }
    case "command":
      return {
        kind: "command",
        command: String(rec["command"] ?? ""),
        exit: typeof rec["exit"] === "number" ? rec["exit"] : 0,
        timedOut: Boolean(rec["timedOut"] ?? rec["timed_out"]),
        output: String(rec["output"] ?? "")
      }
    default:
      if (WORKER_EVENT_KINDS.has(kind)) {
        return ev as WorkerEvent
      }
      return null
  }
}

const resolveAgentQBaseUrls = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> => {
  const env = mergedWorkerEnv(extraEnv)
  const explicit = (env["OPENAGENTS_AGENT_Q_BASE_URL"] ?? env["OA_QWEN4_BASE_URL"] ?? "").trim()
  if (explicit.length > 0) {
    return [explicit.replace(/\/+$/, "")]
  }
  return ["http://127.0.0.1:8093/v1", "http://127.0.0.1:18111/v1"]
}

const probeLocalQwen4Endpoint = async (baseUrl: string): Promise<boolean> => {
  try {
    const res = await serverFetchCompat(`${baseUrl}/models`, {
      method: "GET",
      signal: AbortSignal.timeout(1200)
    })
    return res.ok
  } catch {
    return false
  }
}

const resolveReachableLocalQwen4Url = async (
  candidates: ReadonlyArray<string>
): Promise<{ readonly url: string; readonly reachable: boolean }> => {
  for (const candidate of candidates) {
    if (await probeLocalQwen4Endpoint(candidate)) {
      return { url: candidate, reachable: true }
    }
  }
  return { url: candidates[0] ?? "http://127.0.0.1:8093/v1", reachable: false }
}

export const spawnOpenCodeWorker = (
  opts: SpawnOpenCodeWorkerOptions
): Effect.Effect<OaWorkerHandle, WorkerProcessError, Scope.Scope> =>
  Effect.gen(function* () {
    const env = mergedWorkerEnv(opts.extraEnv)
    const authHeader = resolveCloudAuthHeader(opts.extraEnv)
    const apiOrigin = resolveCloudApiOrigin(opts.extraEnv)
    const inferenceUrl = resolveCloudInferenceUrl(opts.extraEnv)

    const requestedAgentQMode = (env["OPENAGENTS_AGENT_Q_MODE"] ?? "").trim().toLowerCase()
    const confQwen4Single = yield* Config.option(Config.String("OA_CONFIDENTIAL_QWEN4_URL")).pipe(
      Effect.orElseSucceed(() => Option.none<string>())
    )
    const confQwen4List = yield* Config.option(Config.String("OA_CONFIDENTIAL_QWEN4_URLS")).pipe(
      Effect.orElseSucceed(() => Option.none<string>())
    )
    const hasConfidentialQwen4 =
      Boolean((env["OA_CONFIDENTIAL_QWEN4_URL"] ?? "").trim()) ||
      Boolean((env["OA_CONFIDENTIAL_QWEN4_URLS"] ?? "").trim()) ||
      Boolean(Option.getOrUndefined(confQwen4Single)?.trim()) ||
      Boolean(Option.getOrUndefined(confQwen4List)?.trim())

    const candidateQwen4Urls = resolveAgentQBaseUrls(opts.extraEnv)
    const probedQwen4 =
      requestedAgentQMode === "scaffold" || Boolean(inferenceUrl)
        ? { url: candidateQwen4Urls[0] ?? "http://127.0.0.1:8093/v1", reachable: false }
        : yield* Effect.promise(() => resolveReachableLocalQwen4Url(candidateQwen4Urls))
    const useLocalQwen4 = requestedAgentQMode === "psionic-qwen4" || probedQwen4.reachable
    const effectiveInferenceUrl = useLocalQwen4
      ? `${probedQwen4.url.replace(/\/+$/, "")}/chat/completions`
      : inferenceUrl

    const host = yield* createWebCloudSandboxHost({
      cwd: opts.cwd,
      defaultSessionId: opts.sessionId,
      env,
      apiOrigin,
      inferenceUrl: effectiveInferenceUrl,
      initialAuthHeader: authHeader,
      requireAuth: !useLocalQwen4 && authHeader !== null,
      onEvent: (ev) => {
        const mapped = mapEngineEventToWorkerEvent(ev)
        if (mapped) opts.onEvent(mapped)
      }
    })

    const handle: OaWorkerHandle = {
      pid: process.pid,
      sendPinned: (pinned) =>
        Effect.sync(() => {
          host.setPinnedContext(pinned)
        }),
      setApiOrigin: (origin) =>
        Effect.sync(() => {
          host.setApiOrigin(origin)
        }),
      setGitAuth: () => Effect.void,
      sendTask: (taskOpts: TaskWireOptions) =>
        Effect.gen(function* () {
          const attachments: Array<WebCloudAttachment> = [
            ...(taskOpts.attachments ?? []).map((att) => ({
              mimeType: att.mimeType,
              data: att.data,
              name: att.name
            })),
            ...(taskOpts.documentAttachments ?? []).map((doc) => ({
              mimeType: doc.mimeType,
              data: doc.data,
              name: doc.name
            }))
          ]
          const rawRequestedModel = (taskOpts.model ?? "").trim()
          const isAgentQRequested =
            rawRequestedModel === "agent-q" || rawRequestedModel === "agent-q/agent-q"
          const effectiveModel =
            !useLocalQwen4 && requestedAgentQMode !== "scaffold" && isAgentQRequested
              ? hasConfidentialQwen4
                ? "openagents/confidential/psionic-qwen4"
                : "openagents/google/gemini-4-neon"
              : taskOpts.model

          yield* host
            .sendPrompt({
              prompt: taskOpts.task,
              sessionId: taskOpts.session || opts.sessionId,
              cwd: taskOpts.cwd,
              model: effectiveModel,
              wait: false,
              ...(taskOpts.gated === true ? { permissionMode: "default" } : {}),
              attachments
            })
            .pipe(
              Effect.mapError(
                (err) => new WorkerProcessError(`PsionicEngine prompt failed: ${err.message}`)
              )
            )
        }),
      sendAnswer: (ans) =>
        host
          .settlePermit(ans.ticket, {
            allow: ans.answer,
            option: ans.option,
            feedback: ans.why
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError(
              (err) => new WorkerProcessError(`PsionicEngine permit settlement failed: ${err.message}`)
            )
          ),
      sendSteer: (steerOpts) =>
        host
          .steer(steerOpts.steer, opts.sessionId)
          .pipe(
            Effect.mapError(
              (err) => new WorkerProcessError(`PsionicEngine steer failed: ${err.message}`)
            )
          ),
      sendStop: () =>
        Effect.gen(function* () {
          yield* host.interrupt(opts.sessionId).pipe(Effect.ignore)
          opts.onExit(0, null, "")
        }),
      sendInterrupt: () =>
        host
          .interrupt(opts.sessionId)
          .pipe(
            Effect.mapError(
              (err) => new WorkerProcessError(`PsionicEngine interrupt failed: ${err.message}`)
            )
          ),
      stderrTail: () => ""
    }

    return handle
  })
