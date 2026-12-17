/**
 * Standalone child-process CLI wrapper around `PsionicEngine` (`ServerFetch.make` +
 * `WebCloudSandboxLayer`, Wave 4C `#14811`) speaking the exact mcworker-wire NDJSON
 * stdin/stdout protocol used by `bridge-server.ts`.
 *
 * Why a dedicated child process?
 * `bridge-server.ts` isolates each session's worker via per-session UID/GID + `buildSanitizedChildEnv`
 * (stripping `CONVEX_DEPLOY_KEY`, `OA_SANDBOX_BRIDGE_TOKEN`, etc., and injecting per-session
 * git/MCP/gateway/memory/chats/desktop loopback credentials and `cwd`). Running `PsionicEngine`
 * (`ServerFetch.make` `0`-TCP in-process host + `WebCloudSandboxLayer`) inside this child process
 * preserves 100% of that Linux security boundary and `--zdr` / `confidential/*` guarantees while
 * streaming ALL rich `SessionEvent`s (`subagent`, `job`, `diff`, `context_usage`, `permit`,
 * `todos`, `stats`, `phase`, `thought`, `command`, `view`, `reply`, `ended`) losslessly.
 *
 * Auth / inference resolution order:
 *   1. BYO loopback proxy: `OA_AGENT_BASE_URL` (+ `OPENROUTER_API_KEY`)
 *   2. Explicit cloud inference: `OA_INFERENCE_URL` or `OA_CLOUD_AUTH_HEADER` / `OA_ACCOUNT_ACCESS_TOKEN` / `OA_CLOUD_TOKEN`
 *   3. Cloud Run Vertex AI ADC: `GOOGLE_CLOUD_PROJECT` (+ `GOOGLE_CLOUD_LOCATION`) via SA keyfile or GCE metadata server
 */

import fsp from "node:fs/promises"
import path from "node:path"
import readline from "node:readline"
import type { Readable, Writable } from "node:stream"
import { pathToFileURL } from "node:url"
import { Deferred, Effect, Exit, Layer, ManagedRuntime, Option, Scope } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import {
  buildVertexOpenAiChatCompletionsUrl,
  createWebCloudSandboxHost,
  decodeJsonRecordOption,
  makeHttpClientFromFetch,
  mintGcpAccessTokenEffect,
  resolveWebCloudInferenceConfig,
  VERTEX_PROACTIVE_REFRESH_MARGIN_MS,
  WebCloudSandboxError,
  type MintedGcpToken,
  type WebCloudAttachment,
  type WebCloudInferenceConfig,
  type WebCloudInferenceMode,
  type WebCloudRecallPair
} from "@openagentsinc/agent/psionic-engine/layers/webCloudSandbox.ts"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"

const WORKER_CLI_ENV: NodeJS.ProcessEnv = process.env

export type WorkerInferenceMode = WebCloudInferenceMode
export type WorkerInferenceConfig = WebCloudInferenceConfig

export {
  buildVertexOpenAiChatCompletionsUrl,
  VERTEX_PROACTIVE_REFRESH_MARGIN_MS,
  type MintedGcpToken
}

export const resolveWorkerInferenceConfig = (
  env: Readonly<Record<string, string | undefined>> = WORKER_CLI_ENV
): WorkerInferenceConfig => resolveWebCloudInferenceConfig(env)

export interface VertexTokenManager {
  readonly getAuthHeader: (opts?: { readonly force?: boolean | undefined }) => Promise<string>
  readonly getExpiresAtMs: () => number
}

/**
 * Single-flight Vertex ADC token cache with dynamic proactive refresh margin and
 * forced refresh support (used on every outgoing inference request and on HTTP 401).
 */
export const createVertexTokenManager = (opts: {
  readonly mint: () => Promise<MintedGcpToken>
  readonly now?: (() => number) | undefined
  readonly refreshMarginMs?: number | undefined
  readonly onRefreshed?: ((header: string, expiresAtMs: number) => void) | undefined
}): VertexTokenManager => {
  const nowFn = opts.now ?? Date.now
  const maxMarginMs = Math.max(60_000, opts.refreshMarginMs ?? VERTEX_PROACTIVE_REFRESH_MARGIN_MS)
  let cachedHeader: string | null = null
  let expiresAtMs = 0
  let refreshAtMs = 0
  let inFlight: Promise<string> | null = null

  const getAuthHeader = async (req?: { readonly force?: boolean | undefined }): Promise<string> => {
    const force = req?.force === true
    if (!force && cachedHeader !== null && nowFn() < refreshAtMs) {
      return cachedHeader
    }
    if (inFlight !== null) {
      return inFlight
    }
    const run = (async () => {
      const startedAt = nowFn()
      const minted = await opts.mint()
      const header = `Bearer ${minted.accessToken}`
      const ttlMs = Math.max(0, minted.expiresAtMs - startedAt)
      const effectiveMarginMs = Math.min(maxMarginMs, Math.max(60_000, Math.floor(ttlMs * 0.35)))
      cachedHeader = header
      expiresAtMs = minted.expiresAtMs
      refreshAtMs = Math.max(startedAt + 1_000, minted.expiresAtMs - effectiveMarginMs)
      opts.onRefreshed?.(header, minted.expiresAtMs)
      return header
    })().finally(() => {
      inFlight = null
    })
    inFlight = run
    return run
  }

  return {
    getAuthHeader,
    getExpiresAtMs: () => expiresAtMs
  }
}

export const mintGcpAccessToken = async (opts: {
  readonly credentialsPath?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly metadataUrl?: string | undefined
}): Promise<MintedGcpToken> => {
  const runtime = ManagedRuntime.make(FetchHttpClient.layer)
  try {
    return await runtime.runPromise(
      Effect.gen(function* () {
        const httpClient = opts.fetchImpl
          ? makeHttpClientFromFetch(opts.fetchImpl)
          : yield* HttpClient.HttpClient
        return yield* mintGcpAccessTokenEffect({
          credentialsPath: opts.credentialsPath,
          metadataUrl: opts.metadataUrl,
          httpClient
        })
      })
    )
  } finally {
    await runtime.dispose()
  }
}

export type InboundWireMessage =
  | { readonly kind: "pinned"; readonly pinned: string }
  | { readonly kind: "recall"; readonly recall: ReadonlyArray<WebCloudRecallPair> }
  | {
      readonly kind: "task"
      readonly task: string
      readonly cwd?: string | undefined
      readonly session?: string | undefined
      readonly model?: string | undefined
      readonly gated?: boolean | undefined
      readonly zdr?: boolean | undefined
      readonly permissionMode?: string | undefined
      readonly attachments: ReadonlyArray<WebCloudAttachment>
    }
  | { readonly kind: "steer"; readonly steer: string; readonly id?: string | undefined }
  | { readonly kind: "interrupt"; readonly resubmit: boolean }
  | { readonly kind: "stop" }
  | {
      readonly kind: "answer"
      readonly answer: boolean
      readonly ticket: number
      readonly option?: string | undefined
      readonly why?: string | undefined
    }
  | { readonly kind: "unknown" }

export const parseInboundWireLine = (rawLine: string): InboundWireMessage | null => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0 || trimmed[0] !== "{") return null
  const decoded = decodeJsonRecordOption(trimmed)
  if (Option.isNone(decoded)) return null
  const parsed = decoded.value

  if (parsed["stop"] === true) {
    return { kind: "stop" }
  }
  if (parsed["interrupt"] === true) {
    return { kind: "interrupt", resubmit: parsed["resubmit"] === true }
  }
  if (typeof parsed["pinned"] === "string") {
    return { kind: "pinned", pinned: parsed["pinned"] }
  }
  if (Array.isArray(parsed["recall"])) {
    const recall: Array<WebCloudRecallPair> = []
    for (const item of parsed["recall"]) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      const task = typeof rec["task"] === "string" ? rec["task"] : ""
      const reply = typeof rec["reply"] === "string" ? rec["reply"] : ""
      if (task.length > 0 || reply.length > 0) {
        recall.push({ task, reply })
      }
    }
    return { kind: "recall", recall }
  }
  if (typeof parsed["steer"] === "string") {
    return {
      kind: "steer",
      steer: parsed["steer"],
      id: typeof parsed["id"] === "string" ? parsed["id"] : undefined
    }
  }
  if (typeof parsed["answer"] === "boolean" && typeof parsed["ticket"] === "number") {
    return {
      kind: "answer",
      answer: parsed["answer"],
      ticket: parsed["ticket"],
      option: typeof parsed["option"] === "string" ? parsed["option"] : undefined,
      ...(typeof parsed["why"] === "string" ? { why: parsed["why"] } : {})
    }
  }
  if (
    parsed["op"] === "permit" &&
    typeof parsed["allow"] === "boolean" &&
    typeof parsed["ticket"] === "number"
  ) {
    return {
      kind: "answer",
      answer: parsed["allow"],
      ticket: parsed["ticket"],
      option: typeof parsed["option"] === "string" ? parsed["option"] : undefined,
      ...(typeof parsed["why"] === "string" ? { why: parsed["why"] } : {})
    }
  }
  if (typeof parsed["task"] === "string") {
    const rawAttachments = Array.isArray(parsed["attachments"]) ? parsed["attachments"] : []
    const attachments: Array<WebCloudAttachment> = []
    for (const item of rawAttachments) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      const mimeType =
        typeof rec["mimeType"] === "string"
          ? rec["mimeType"]
          : typeof rec["mime_type"] === "string"
            ? rec["mime_type"]
            : ""
      if (mimeType.length > 0 && typeof rec["data"] === "string") {
        attachments.push({
          mimeType,
          data: rec["data"],
          name: typeof rec["name"] === "string" ? rec["name"] : undefined
        })
      }
    }
    return {
      kind: "task",
      task: parsed["task"],
      cwd: typeof parsed["cwd"] === "string" ? parsed["cwd"] : undefined,
      session: typeof parsed["session"] === "string" ? parsed["session"] : undefined,
      model: typeof parsed["model"] === "string" ? parsed["model"] : undefined,
      ...(typeof parsed["gated"] === "boolean" ? { gated: parsed["gated"] } : {}),
      ...(typeof parsed["zdr"] === "boolean" ? { zdr: parsed["zdr"] } : {}),
      ...(typeof parsed["permissionMode"] === "string"
        ? { permissionMode: parsed["permissionMode"] }
        : {}),
      attachments
    }
  }
  return { kind: "unknown" }
}

export interface CumulativeUsageSample {
  readonly sessionId: string
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly reasoningTokens: number
  readonly costUsd: number
}

export interface StepUsageStatsEvent {
  readonly kind: "stats"
  readonly model: string
  readonly input_tokens: number
  readonly output_tokens: number
  readonly cache_read_tokens: number
  readonly cached_tokens: number
  readonly cache_write_tokens: number
  readonly reasoning_tokens: number
  readonly cost_usd_micros: number
}

/**
 * Converts cumulative session usage snapshots (where `inputTokens` is non-cached input count)
 * into exact per-step `stats` deltas (`input_tokens = nonCached + cacheRead + cacheWrite`)
 * so downstream billing (`computeInferenceCostMicros`) never double-counts prior steps/turns.
 */
export const createStepUsageTracker = () => {
  const highWaterBySession = new Map<
    string,
    {
      inputTokens: number
      outputTokens: number
      cacheReadTokens: number
      cacheWriteTokens: number
      reasoningTokens: number
    }
  >()

  return (sample: CumulativeUsageSample): StepUsageStatsEvent | null => {
    const key = sample.sessionId.trim() || "__default__"
    const prev = highWaterBySession.get(key) ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0
    }
    const safe = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0)
    const curInput = safe(sample.inputTokens)
    const curOutput = safe(sample.outputTokens)
    const curCacheRead = safe(sample.cacheReadTokens)
    const curCacheWrite = safe(sample.cacheWriteTokens)
    const curReasoning = safe(sample.reasoningTokens)

    const deltaNonCachedInput = Math.max(0, curInput - prev.inputTokens)
    const deltaOutput = Math.max(0, curOutput - prev.outputTokens)
    const deltaCacheRead = Math.max(0, curCacheRead - prev.cacheReadTokens)
    const deltaCacheWrite = Math.max(0, curCacheWrite - prev.cacheWriteTokens)
    const deltaReasoning = Math.max(0, curReasoning - prev.reasoningTokens)

    highWaterBySession.set(key, {
      inputTokens: Math.max(prev.inputTokens, curInput),
      outputTokens: Math.max(prev.outputTokens, curOutput),
      cacheReadTokens: Math.max(prev.cacheReadTokens, curCacheRead),
      cacheWriteTokens: Math.max(prev.cacheWriteTokens, curCacheWrite),
      reasoningTokens: Math.max(prev.reasoningTokens, curReasoning)
    })

    const totalPromptTokens = deltaNonCachedInput + deltaCacheRead + deltaCacheWrite
    if (
      totalPromptTokens === 0 &&
      deltaOutput === 0 &&
      deltaReasoning === 0 &&
      deltaCacheRead === 0 &&
      deltaCacheWrite === 0
    ) {
      return null
    }

    const stepCostMicros = computeInferenceCostMicros({
      model: sample.model,
      inputTokens: totalPromptTokens,
      outputTokens: deltaOutput + deltaReasoning,
      cachedInputTokens: deltaCacheRead
    })

    return {
      kind: "stats",
      model: sample.model,
      input_tokens: totalPromptTokens,
      output_tokens: deltaOutput,
      cache_read_tokens: deltaCacheRead,
      cached_tokens: deltaCacheRead,
      cache_write_tokens: deltaCacheWrite,
      reasoning_tokens: deltaReasoning,
      cost_usd_micros: stepCostMicros
    }
  }
}

export const buildWorkerCliAuthStatus = (
  env: Readonly<Record<string, string | undefined>> = WORKER_CLI_ENV
): {
  readonly ready: boolean
  readonly binary: string
  readonly source: string
  readonly label: string
} => {
  const cfg = resolveWorkerInferenceConfig(env)
  const ready =
    cfg.mode === "byo_proxy" || cfg.mode === "vertex_adc" || cfg.initialAuthHeader !== null
  const source =
    cfg.mode === "byo_proxy"
      ? "byo_proxy"
      : cfg.mode === "vertex_adc"
        ? "vertex_adc"
        : cfg.initialAuthHeader !== null
          ? "cloud_bearer"
          : "unauthenticated"
  return {
    ready,
    binary: "psionic-engine",
    source,
    label: ready ? "PsionicEngine · Gemini 4 Neon" : "Log in to OpenAgents to run Gemini 4 Neon"
  }
}

const serializeWorkerEventForNdjson = (ev: WorkerEvent): unknown => {
  switch (ev.kind) {
    case "ready":
      return { kind: "ready", engine: "psionic-engine", model: "google/gemini-4-neon" }
    case "command":
      return {
        kind: "command",
        command: ev.command,
        exit: ev.exit,
        timed_out: ev.timedOut,
        timedOut: ev.timedOut,
        output: ev.output
      }
    case "stats":
      return {
        kind: "stats",
        ttft_ms: ev.ttftMs,
        ttftMs: ev.ttftMs,
        decode_ms: ev.decodeMs,
        decodeMs: ev.decodeMs,
        output_tokens: ev.outputTokens,
        outputTokens: ev.outputTokens,
        ...(ev.inputTokens !== undefined
          ? { input_tokens: ev.inputTokens, inputTokens: ev.inputTokens }
          : {}),
        ...(ev.cacheReadTokens !== undefined
          ? {
              cache_read_tokens: ev.cacheReadTokens,
              cacheReadTokens: ev.cacheReadTokens,
              cached_tokens: ev.cacheReadTokens,
              cachedTokens: ev.cacheReadTokens
            }
          : {}),
        ...(ev.cacheWriteTokens !== undefined
          ? { cache_write_tokens: ev.cacheWriteTokens, cacheWriteTokens: ev.cacheWriteTokens }
          : {}),
        ...(ev.reasoningTokens !== undefined
          ? { reasoning_tokens: ev.reasoningTokens, reasoningTokens: ev.reasoningTokens }
          : {}),
        ...(ev.costUsdMicros !== undefined
          ? { cost_usd_micros: ev.costUsdMicros, costUsdMicros: ev.costUsdMicros }
          : {})
      }
    default:
      return ev
  }
}

export interface RunOpenCodeWorkerCliOptions {
  readonly argv?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly input?: Readable | undefined
  readonly output?: Writable | undefined
  readonly errorOutput?: Writable | undefined
  readonly httpClient?: HttpClient.HttpClient | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly onExit?: ((code: number) => void) | undefined
}

export const runOpenCodeWorkerCli = async (
  opts?: RunOpenCodeWorkerCliOptions
): Promise<void> => {
  const argv = opts?.argv ?? process.argv
  const env = opts?.env ?? WORKER_CLI_ENV
  const input = opts?.input ?? process.stdin
  const output = opts?.output ?? process.stdout
  const errorOutput = opts?.errorOutput ?? process.stderr
  const onExit = opts?.onExit

  const writeLine = (event: unknown): void => {
    try {
      output.write(`${JSON.stringify(event)}\n`)
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "writeEventLine")
    }
  }

  if (argv.includes("--auth")) {
    writeLine(buildWorkerCliAuthStatus(env))
    onExit?.(0)
    return
  }

  const cwd = opts?.cwd ?? process.cwd()
  const config = resolveWorkerInferenceConfig(env)
  const autoApprovePermissions =
    env["OA_FULL_AUTO"] === "1" ||
    (env["OA_AGENT_PERMISSION_MODE"] ?? "bypass").trim().toLowerCase() === "bypass"

  const workerRuntime = ManagedRuntime.make(Layer.empty)
  const doneDeferred = await workerRuntime.runPromise(Deferred.make<void>())
  const hostScope = await workerRuntime.runPromise(Scope.make())

  let readyEmitted = false
  const host = await workerRuntime.runPromise(
    createWebCloudSandboxHost({
      cwd,
      env,
      apiOrigin: config.apiOrigin,
      inferenceUrl: config.inferenceUrl,
      initialAuthHeader: config.initialAuthHeader,
      requireAuth: config.mode === "vertex_adc" || config.initialAuthHeader !== null,
      defaultPermissionMode: autoApprovePermissions ? "bypass" : "default",
      httpClient: opts?.httpClient,
      fetchImpl: opts?.fetchImpl,
      onEvent: (ev) => {
        if (ev.kind === "ready") {
          if (readyEmitted) return
          readyEmitted = true
        }
        writeLine(serializeWorkerEventForNdjson(ev))
      }
    }).pipe(Scope.provide(hostScope))
  )

  if (!readyEmitted) {
    readyEmitted = true
    writeLine({ kind: "ready", engine: "psionic-engine", model: "google/gemini-4-neon" })
  }

  let pendingRecall: ReadonlyArray<WebCloudRecallPair> | undefined
  let turnCounter = 0
  let shuttingDown = false
  const rl = readline.createInterface({
    input,
    crlfDelay: Number.POSITIVE_INFINITY
  })

  const onSigTerm = () => {
    void shutdown(0)
  }
  const onSigInt = () => {
    void shutdown(0)
  }

  const shutdown = async (code = 0): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    if (opts?.installSignalHandlers !== false) {
      process.off("SIGTERM", onSigTerm)
      process.off("SIGINT", onSigInt)
    }
    try {
      rl.close()
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-rl-close")
    }
    try {
      await workerRuntime.runPromise(host.interrupt().pipe(Effect.ignore))
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-interrupt")
    }
    try {
      await workerRuntime.runPromise(Scope.close(hostScope, Exit.void))
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-scope-close")
    }
    onExit?.(code)
    try {
      await workerRuntime.runPromise(Deferred.succeed(doneDeferred, undefined))
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-deferred")
    }
  }

  if (opts?.installSignalHandlers !== false) {
    process.on("SIGTERM", onSigTerm)
    process.on("SIGINT", onSigInt)
  }

  rl.on("line", (line) => {
    const msg = parseInboundWireLine(line)
    if (!msg) return
    switch (msg.kind) {
      case "pinned":
        host.setPinnedContext(msg.pinned)
        break
      case "recall":
        pendingRecall = msg.recall
        break
      case "task": {
        const recallToSeed = pendingRecall
        pendingRecall = undefined
        turnCounter += 1
        writeLine({
          kind: "turn",
          turn: turnCounter,
          source: "worker",
          id: `t-${turnCounter}`,
          text: ""
        })
        const effectivePermissionMode =
          msg.permissionMode ??
          (msg.gated === true ? "default" : autoApprovePermissions ? "bypass" : "default")
        void workerRuntime
          .runPromise(
            host.sendPrompt({
              prompt: msg.task,
              sessionId: msg.session,
              cwd: msg.cwd,
              model: msg.model,
              zdr: msg.zdr,
              permissionMode: effectivePermissionMode,
              attachments: msg.attachments,
              ...(recallToSeed && recallToSeed.length > 0 ? { recall: recallToSeed } : {})
            })
          )
          .catch((err) => {
            const detail = err instanceof Error ? err.message : String(err)
            errorOutput.write(`[opencode-worker-cli] task failed: ${detail}\n`)
            if (!(err instanceof WebCloudSandboxError && err.endedAlreadyEmitted === true)) {
              writeLine({ kind: "ended", ending: "error", text: detail })
            }
          })
        break
      }
      case "steer": {
        void workerRuntime.runPromise(host.steer(msg.steer, msg.id)).catch((err) => {
          errorOutput.write(
            `[opencode-worker-cli] steer failed: ${err instanceof Error ? err.message : String(err)}\n`
          )
        })
        break
      }
      case "interrupt": {
        void workerRuntime.runPromise(host.interrupt()).catch((err) => {
          recordNonFatalError("opencode-worker-cli", err, "interrupt")
        })
        break
      }
      case "stop": {
        void shutdown(0)
        break
      }
      case "answer": {
        void workerRuntime
          .runPromise(
            host.settlePermit(msg.ticket, {
              allow: msg.answer,
              option: msg.option,
              feedback: msg.why
            })
          )
          .catch((err) => {
            recordNonFatalError("opencode-worker-cli", err, "settlePermit")
          })
        break
      }
      case "unknown":
        break
    }
  })

  rl.on("close", () => {
    void shutdown(0)
  })

  try {
    await workerRuntime.runPromise(Deferred.await(doneDeferred)).catch((err) => {
      recordNonFatalError("opencode-worker-cli", err, "awaitShutdown")
    })
  } finally {
    await workerRuntime.dispose().catch((err) => {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-dispose")
    })
  }
}

// Run when executed directly (supports both `.ts` via Node strip-types and bundled `.mjs`,
// including symlinked paths such as `/tmp` -> `/private/tmp`).
void (async () => {
  const argv1 = process.argv[1]
  if (!argv1) return
  let isMain = false
  try {
    const resolved = path.resolve(argv1)
    if (import.meta.url === pathToFileURL(resolved).href) {
      isMain = true
    } else {
      const real = await fsp.realpath(resolved)
      isMain = import.meta.url === pathToFileURL(real).href
    }
  } catch (err) {
    recordNonFatalError("opencode-worker-cli", err, "checkIsMain")
    return
  }
  if (!isMain) return
  try {
    await runOpenCodeWorkerCli({
      onExit: (code) => {
        process.exit(code)
      }
    })
  } catch (err) {
    process.stderr.write(
      `[opencode-worker-cli] fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`
    )
    process.exit(1)
  }
})()
