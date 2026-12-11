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
import { Effect, Scope } from "effect"
import type {
  EngineImageAttachment,
  OpenAgentsEngineEvent
} from "@openagentsinc/agent"
import type { WorkerAuthStatus } from "@openagentsinc/shared/api.ts"
import type { TaskWireOptions, WorkerEvent } from "@openagentsinc/shared/wire.ts"
import { WorkerProcessError, type OaWorkerHandle } from "./OaWorkerProcess.ts"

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
  const env = (key: string): string =>
    (extraEnv?.[key] ?? process.env[key] ?? "").trim()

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
  const env = (key: string): string =>
    (extraEnv?.[key] ?? process.env[key] ?? "").trim()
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
  const env = (key: string): string =>
    (extraEnv?.[key] ?? process.env[key] ?? "").trim()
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
    const header = resolveCloudAuthHeader(extraEnv)
    const hasVertex =
      Boolean((process.env["OA_VERTEX_SERVICE_ACCOUNT_JSON"] ?? "").trim()) ||
      Boolean((process.env["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim())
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

const resolveAgentQBaseUrl = (
  extraEnv?: Readonly<Record<string, string | undefined>>
): string => {
  const env = (key: string): string =>
    (extraEnv?.[key] ?? process.env[key] ?? "").trim()
  const raw = env("OPENAGENTS_AGENT_Q_BASE_URL") || env("OA_QWEN4_BASE_URL") || "http://127.0.0.1:8093/v1"
  return raw.replace(/\/+$/, "")
}

const probeLocalQwen4Endpoint = async (baseUrl: string): Promise<boolean> => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 1200)
  try {
    const res = await fetch(`${baseUrl}/models`, { method: "GET", signal: ctrl.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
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

    const requestedAgentQMode = (
      opts.extraEnv?.["OPENAGENTS_AGENT_Q_MODE"] ??
      process.env["OPENAGENTS_AGENT_Q_MODE"] ??
      ""
    )
      .trim()
      .toLowerCase()
    const candidateQwen4Url = resolveAgentQBaseUrl(opts.extraEnv)
    const qwen4Reachable =
      requestedAgentQMode === "scaffold"
        ? false
        : yield* Effect.promise(() => probeLocalQwen4Endpoint(candidateQwen4Url))
    const useQwen4 = requestedAgentQMode === "psionic-qwen4" || qwen4Reachable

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
          yield* engine.sendPromptEffect(taskOpts.task, {
            conversationId: taskOpts.session || opts.sessionId,
            model: taskOpts.model,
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
