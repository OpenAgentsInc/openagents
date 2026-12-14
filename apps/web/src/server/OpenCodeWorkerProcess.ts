/**
 * OpenCode v2 Effect SDK Worker adapter for OpenAgents Cloud Control Plane (`web/src/server/`).
 *
 * Implements the `OaWorkerHandle` interface consumed by `SandboxBridge` / `SessionHub`
 * (powering Web and iOS TestFlight Cloud Sessions) using our shared `OpenAgentsEngine`
 * (`@opencode/sdk/effect` + `@opencode/plugin/effect` + Gemini 4 Neon) with OpenCode's
 * native security and permission handling, replacing `oa-worker`.
 */
import os from "node:os"
import path from "node:path"
import { Config, Effect, Option, Scope } from "effect"
import type {
  EngineImageAttachment,
  OpenAgentsEngineEvent
} from "@openagentsinc/agent"
import type { WorkerAuthStatus } from "@openagentsinc/shared/api.ts"
import type { TaskWireOptions, WorkerEvent } from "@openagentsinc/shared/wire.ts"
import { serverFetchCompat } from "./http/effectHttp.ts"
import { WorkerProcessError, type OaWorkerHandle } from "./OaWorkerProcess.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"

export interface SpawnOpenCodeWorkerOptions {
  readonly cwd: string
  readonly sessionId?: string | undefined
  readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly onEvent: (event: WorkerEvent) => void
  readonly onExit: (code: number | null, signal: NodeJS.Signals | null, stderrTail: string) => void
}

export const resolveCloudAuthHeader = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string | null => {
  const hostEnv = buildChildProcessEnv()
  const env = (key: string): string =>
    (extraEnv?.[key] ?? hostEnv[key] ?? "").trim()

  const explicit = env("OA_CLOUD_AUTH_HEADER")
  if (explicit.length > 0) return explicit

  const token =
    env("OA_ACCOUNT_ACCESS_TOKEN") ||
    env("OA_CLOUD_TOKEN") ||
    env("OPENROUTER_API_KEY")
  if (token.length > 0) return `Bearer ${token}`
  return null
}

export const resolveCloudApiOrigin = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string => {
  const hostEnv = buildChildProcessEnv()
  const env = (key: string): string =>
    (extraEnv?.[key] ?? hostEnv[key] ?? "").trim()
  return (
    env("OA_CLOUD_ORIGIN") ||
    env("OPENAGENTS_API_ORIGIN") ||
    env("OA_AGENT_BASE_URL") ||
    "https://openagents.com"
  )
}

export const resolveCloudInferenceUrl = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string | undefined => {
  const hostEnv = buildChildProcessEnv()
  const env = (key: string): string =>
    (extraEnv?.[key] ?? hostEnv[key] ?? "").trim()
  const baseUrl = env("OA_AGENT_BASE_URL")
  if (baseUrl.length > 0) {
    return baseUrl.endsWith("/chat/completions") || baseUrl.endsWith("/api/v1/inference")
      ? baseUrl
      : `${baseUrl.replace(/\/+$/, "")}/chat/completions`
  }
  const explicit = env("OA_INFERENCE_URL")
  return explicit.length > 0 ? explicit : undefined
}

export const probeOpenCodeAuth = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): Effect.Effect<WorkerAuthStatus> =>
  Effect.sync(() => {
    const hostEnv = buildChildProcessEnv()
    const header = resolveCloudAuthHeader(extraEnv)
    const hasVertex =
      Boolean((hostEnv["OA_VERTEX_SERVICE_ACCOUNT_JSON"] ?? "").trim()) ||
      Boolean((hostEnv["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim())
    const ready = header !== null || hasVertex
    return {
      binary: "@opencode/sdk@2.4.3",
      source: header !== null ? "opencode_cloud_bearer" : hasVertex ? "opencode_vertex" : "unauthenticated",
      ready,
      label: ready
        ? "OpenCode v2 (Effect SDK) · Gemini 4 Neon"
        : "Log in to OpenAgents to run Gemini 4 Neon"
    }
  })

export const mapEngineEventToWorkerEvent = (ev: OpenAgentsEngineEvent): WorkerEvent | null => {
  switch (ev.kind) {
    case "ready":
      return { kind: "ready" }
    case "thought":
      return { kind: "thought", text: ev.text }
    case "ask":
      return {
        kind: "ask",
        ticket: ev.ticket,
        command: ev.command
      }
    case "command":
      return {
        kind: "command",
        command: ev.command,
        exit: ev.exit,
        timedOut: ev.timed_out,
        output: ev.output
      }
    case "view":
      return { kind: "view", path: ev.path, found: ev.found }
    case "reply":
      return { kind: "reply", text: ev.text }
    case "ended":
      return {
        kind: "ended",
        ending: ev.ending,
        text: ev.text
      }
    default:
      return null
  }
}

const resolveAgentQBaseUrls = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> => {
  const hostEnv = buildChildProcessEnv()
  const env = (key: string): string =>
    (extraEnv?.[key] ?? hostEnv[key] ?? "").trim()
  const explicit = env("OPENAGENTS_AGENT_Q_BASE_URL") || env("OA_QWEN4_BASE_URL")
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
    const authHeader = resolveCloudAuthHeader(opts.extraEnv)
    const apiOrigin = resolveCloudApiOrigin(opts.extraEnv)
    const inferenceUrl = resolveCloudInferenceUrl(opts.extraEnv)
    const cfgDir = path.join(os.tmpdir(), "openagents-opencode-cloud")

    const { OpenAgentsEngine } = yield* Effect.tryPromise({
      try: () => import("@openagentsinc/agent"),
      catch: (err) =>
        new WorkerProcessError(
          `Failed to load OpenCode v2 Effect engine: ${err instanceof Error ? err.message : String(err)}`
        )
    })

    const hostEnv = buildChildProcessEnv()
    const requestedAgentQMode = (
      opts.extraEnv?.["OPENAGENTS_AGENT_Q_MODE"] ??
      hostEnv["OPENAGENTS_AGENT_Q_MODE"] ??
      ""
    )
      .trim()
      .toLowerCase()
    const confQwen4Single = yield* Config.option(Config.String("OA_CONFIDENTIAL_QWEN4_URL")).pipe(
      Effect.orElseSucceed(() => Option.none<string>())
    )
    const confQwen4List = yield* Config.option(Config.String("OA_CONFIDENTIAL_QWEN4_URLS")).pipe(
      Effect.orElseSucceed(() => Option.none<string>())
    )
    const hasConfidentialQwen4 =
      Boolean(Option.getOrUndefined(confQwen4Single)?.trim()) ||
      Boolean(Option.getOrUndefined(confQwen4List)?.trim())
    const candidateQwen4Urls = resolveAgentQBaseUrls(opts.extraEnv)
    const probedQwen4 =
      requestedAgentQMode === "scaffold"
        ? { url: candidateQwen4Urls[0] ?? "http://127.0.0.1:8093/v1", reachable: false }
        : yield* Effect.promise(() => resolveReachableLocalQwen4Url(candidateQwen4Urls))
    const candidateQwen4Url = probedQwen4.url
    const useQwen4 = requestedAgentQMode === "psionic-qwen4" || probedQwen4.reachable

    const engine = new OpenAgentsEngine({
      cwd: opts.cwd,
      apiOrigin,
      inferenceUrl,
      databasePath: ":memory:",
      configDir: cfgDir,
      requireAuth: authHeader !== null,
      initialAuthHeader: authHeader,
      ...(useQwen4
        ? {
            agentQ: {
              mode: "psionic-qwen4" as const,
              ensureQwen4ServerBaseUrl: async () => candidateQwen4Url,
              enableClassEStream: true
            }
          }
        : {}),
      onEvent: (ev) => {
        const mapped = mapEngineEventToWorkerEvent(ev)
        if (mapped) opts.onEvent(mapped)
      }
    })

    yield* engine.startEffect.pipe(
      Effect.mapError((err) => new WorkerProcessError(`OpenCode v2 worker boot failed: ${err.message}`))
    )

    yield* Effect.addFinalizer(() => engine.closeEffect())

    const handle: OaWorkerHandle = {
      pid: process.pid,
      sendPinned: (pinned) =>
        Effect.sync(() => {
          engine.setPinnedContext(pinned)
        }),
      setApiOrigin: (origin) =>
        Effect.sync(() => {
          engine.setApiOrigin(origin)
        }),
      setGitAuth: (gitAuth) =>
        Effect.gen(function*() {
          const envApiBase = yield* Config.option(Config.String("GITHUB_API_BASE_URL")).pipe(
            Effect.orElseSucceed(() => Option.none<string>())
          )
          const resolvedApiBase = gitAuth?.apiBaseUrl ?? Option.getOrUndefined(envApiBase)
          engine.setGitHubToken(gitAuth?.token ?? null, {
            ...(gitAuth?.login ? { login: gitAuth.login } : {}),
            ...(resolvedApiBase ? { apiBaseUrl: resolvedApiBase } : {})
          })
        }),
      sendTask: (taskOpts: TaskWireOptions) =>
        Effect.gen(function* () {
          if (taskOpts.cwd && taskOpts.cwd.trim().length > 0) {
            engine.setCwd(taskOpts.cwd)
          }
          const attachments: Array<EngineImageAttachment> = [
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
            !useQwen4 && requestedAgentQMode !== "scaffold" && isAgentQRequested
              ? hasConfidentialQwen4
                ? "openagents/confidential/psionic-qwen4"
                : "openagents/google/gemini-4-neon"
              : taskOpts.model
          yield* engine.sendPromptEffect(taskOpts.task, {
            conversationId: taskOpts.session || opts.sessionId,
            model: effectiveModel,
            attachments
          })
        }),
      sendAnswer: () => Effect.void,
      sendSteer: (steerOpts) =>
        engine.steerEffect(steerOpts.steer).pipe(
          Effect.mapError(
            (err) =>
              new WorkerProcessError(
                `OpenCode steer failed: ${err instanceof Error ? err.message : String(err)}`
              )
          )
        ),
      sendStop: () =>
        Effect.gen(function* () {
          yield* engine.interruptEffect()
          yield* engine.closeEffect()
          opts.onExit(0, null, "")
        }),
      sendInterrupt: () => engine.interruptEffect(),
      stderrTail: () => ""
    }

    return handle
  })
