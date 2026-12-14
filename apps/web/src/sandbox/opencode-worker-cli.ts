/**
 * Standalone child-process CLI wrapper around `OpenAgentsEngine` (OpenCode v2 Effect SDK)
 * speaking the exact mcworker-wire NDJSON stdin/stdout protocol used by `bridge-server.ts`.
 *
 * Why a dedicated child process?
 * `bridge-server.ts` isolates each session's worker via `buildSanitizedChildEnv` (stripping
 * `CONVEX_DEPLOY_KEY`, `OA_SANDBOX_BRIDGE_TOKEN`, etc., and injecting per-session git/MCP/
 * memory/chats/desktop loopback credentials and `cwd`). Running `OpenAgentsEngine` inside
 * this child process preserves 100% of that process-level security boundary while replacing
 * the legacy Coax `oa-worker` binary with the unified OpenCode v2 Effect engine.
 *
 * Auth / inference resolution order:
 *   1. BYO loopback proxy: `OA_AGENT_BASE_URL` (+ `OPENROUTER_API_KEY`)
 *   2. Explicit cloud inference: `OA_INFERENCE_URL` or `OA_CLOUD_AUTH_HEADER` / `OA_ACCOUNT_ACCESS_TOKEN` / `OA_CLOUD_TOKEN`
 *   3. Cloud Run Vertex AI ADC: `GOOGLE_CLOUD_PROJECT` (+ `GOOGLE_CLOUD_LOCATION`) via SA keyfile or GCE metadata server
 */

import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { pathToFileURL } from "node:url"
import { Layer, ManagedRuntime } from "effect"
import type { EngineImageAttachment, EngineRecallPair } from "@openagentsinc/agent"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  mapEngineEventToWorkerEvent,
  resolveCloudApiOrigin,
  resolveCloudAuthHeader,
  resolveCloudInferenceUrl
} from "../server/OpenCodeWorkerProcess.ts"

const WORKER_CLI_ENV: NodeJS.ProcessEnv = process.env

export type WorkerInferenceMode = "byo_proxy" | "cloud_bearer" | "vertex_adc"

export interface WorkerInferenceConfig {
  readonly mode: WorkerInferenceMode
  readonly apiOrigin: string
  readonly inferenceUrl: string | undefined
  readonly initialAuthHeader: string | null
  readonly gcpProject?: string | undefined
  readonly gcpLocation?: string | undefined
  readonly credentialsPath?: string | undefined
}

export const buildVertexOpenAiChatCompletionsUrl = (
  project: string,
  location: string
): string => {
  const encodedProject = encodeURIComponent(project.trim())
  const cleanLocation = location.trim() || "us"
  const encodedLocation = encodeURIComponent(cleanLocation)
  if (cleanLocation === "global") {
    return `https://aiplatform.googleapis.com/v1/projects/${encodedProject}/locations/global/endpoints/openapi/chat/completions`
  }
  return `https://aiplatform.${encodedLocation}.rep.googleapis.com/v1/projects/${encodedProject}/locations/${encodedLocation}/endpoints/openapi/chat/completions`
}

export const resolveWorkerInferenceConfig = (
  env: Readonly<Record<string, string | undefined>> = WORKER_CLI_ENV
): WorkerInferenceConfig => {
  const apiOrigin = resolveCloudApiOrigin(env)

  // 1. BYO provider loopback proxy injected by bridge-server.ts (`OA_AGENT_BASE_URL`)
  const agentBaseUrl = (env["OA_AGENT_BASE_URL"] ?? "").trim()
  if (agentBaseUrl.length > 0) {
    const cleanBase = agentBaseUrl.replace(/\/+$/, "")
    const inferenceUrl = cleanBase.endsWith("/chat/completions")
      ? cleanBase
      : `${cleanBase}/chat/completions`
    const proxyKey = (env["OPENROUTER_API_KEY"] ?? "").trim()
    return {
      mode: "byo_proxy",
      apiOrigin,
      inferenceUrl,
      initialAuthHeader: proxyKey.length > 0 ? `Bearer ${proxyKey}` : resolveCloudAuthHeader(env)
    }
  }

  // 2. Explicit cloud auth / inference endpoint
  const explicitAuth = resolveCloudAuthHeader(env)
  const explicitUrl = (env["OA_INFERENCE_URL"] ?? "").trim()
  if (explicitUrl.length > 0 || explicitAuth !== null) {
    return {
      mode: "cloud_bearer",
      apiOrigin,
      inferenceUrl: resolveCloudInferenceUrl(env),
      initialAuthHeader: explicitAuth
    }
  }

  // 3. Cloud Run / GCP Vertex AI ADC (Workload Identity metadata server or SA keyfile)
  const gcpProject = (env["OA_VERTEX_PROJECT"] ?? env["GOOGLE_CLOUD_PROJECT"] ?? "").trim()
  if (gcpProject.length > 0) {
    const gcpLocation = (env["GOOGLE_CLOUD_LOCATION"] ?? "us").trim() || "us"
    const credentialsPath = (env["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim() || undefined
    return {
      mode: "vertex_adc",
      apiOrigin,
      inferenceUrl: buildVertexOpenAiChatCompletionsUrl(gcpProject, gcpLocation),
      initialAuthHeader: null,
      gcpProject,
      gcpLocation,
      credentialsPath
    }
  }

  return {
    mode: "cloud_bearer",
    apiOrigin,
    inferenceUrl: resolveCloudInferenceUrl(env),
    initialAuthHeader: null
  }
}

interface ServiceAccountKey {
  readonly client_email: string
  readonly private_key: string
  readonly token_uri?: string | undefined
}

const readServiceAccountKey = (filePath: string | undefined): ServiceAccountKey | null => {
  if (!filePath) return null
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      typeof parsed["client_email"] === "string" &&
      parsed["client_email"].trim().length > 0 &&
      typeof parsed["private_key"] === "string" &&
      parsed["private_key"].includes("BEGIN")
    ) {
      return {
        client_email: parsed["client_email"].trim(),
        private_key: parsed["private_key"],
        token_uri:
          typeof parsed["token_uri"] === "string" && parsed["token_uri"].trim().length > 0
            ? parsed["token_uri"].trim()
            : undefined
      }
    }
  } catch (err) {
    recordNonFatalError("opencode-worker-cli", err, "readServiceAccountKey")
  }
  return null
}

const base64UrlEncode = (input: Buffer | string): string =>
  (typeof input === "string" ? Buffer.from(input, "utf8") : input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")

export interface MintedGcpToken {
  readonly accessToken: string
  readonly expiresAtMs: number
}

export interface VertexTokenManager {
  readonly getAuthHeader: (opts?: { readonly force?: boolean | undefined }) => Promise<string>
  readonly getExpiresAtMs: () => number
}

export const VERTEX_PROACTIVE_REFRESH_MARGIN_MS = 10 * 60_000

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
  const fetchImpl = opts.fetchImpl ?? fetch
  const nowSec = Math.floor(Date.now() / 1000)

  const sa = readServiceAccountKey(opts.credentialsPath)
  if (sa) {
    const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token"
    const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }))
    const claimSet = base64UrlEncode(
      JSON.stringify({
        iss: sa.client_email,
        scope: "https://www.googleapis.com/auth/cloud-platform",
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600
      })
    )
    const signingInput = `${header}.${claimSet}`
    const signer = crypto.createSign("RSA-SHA256")
    signer.update(signingInput)
    signer.end()
    const signature = base64UrlEncode(signer.sign(sa.private_key))
    const assertion = `${signingInput}.${signature}`

    const res = await fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      }).toString()
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      throw new Error(`GCP SA token exchange failed (${res.status}): ${detail.slice(0, 200)}`)
    }
    const body = (await res.json()) as { access_token?: string; expires_in?: number }
    if (typeof body.access_token !== "string" || body.access_token.length === 0) {
      throw new Error("GCP SA token exchange returned no access_token")
    }
    const expiresInSec = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600
    return {
      accessToken: body.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000
    }
  }

  // GCE / Cloud Run metadata server
  const metadataUrl =
    opts.metadataUrl ??
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
  const res = await fetchImpl(metadataUrl, {
    method: "GET",
    headers: { "Metadata-Flavor": "Google" }
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => "")
    throw new Error(`GCE metadata token fetch failed (${res.status}): ${detail.slice(0, 200)}`)
  }
  const body = (await res.json()) as { access_token?: string; expires_in?: number }
  if (typeof body.access_token !== "string" || body.access_token.length === 0) {
    throw new Error("GCE metadata token fetch returned no access_token")
  }
  const expiresInSec = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 1800
  return {
    accessToken: body.access_token,
    expiresAtMs: Date.now() + expiresInSec * 1000
  }
}

export type InboundWireMessage =
  | { readonly kind: "pinned"; readonly pinned: string }
  | { readonly kind: "recall"; readonly recall: ReadonlyArray<EngineRecallPair> }
  | {
      readonly kind: "task"
      readonly task: string
      readonly cwd?: string | undefined
      readonly session?: string | undefined
      readonly model?: string | undefined
      readonly attachments: ReadonlyArray<EngineImageAttachment>
    }
  | { readonly kind: "steer"; readonly steer: string; readonly id?: string | undefined }
  | { readonly kind: "interrupt"; readonly resubmit: boolean }
  | { readonly kind: "stop" }
  | {
      readonly kind: "answer"
      readonly answer: boolean
      readonly ticket: number
      readonly option?: string | undefined
    }
  | { readonly kind: "unknown" }

export const parseInboundWireLine = (rawLine: string): InboundWireMessage | null => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object") return null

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
    const recall: Array<EngineRecallPair> = []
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
      option: typeof parsed["option"] === "string" ? parsed["option"] : undefined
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
      option: typeof parsed["option"] === "string" ? parsed["option"] : undefined
    }
  }
  if (typeof parsed["task"] === "string") {
    const rawAttachments = Array.isArray(parsed["attachments"]) ? parsed["attachments"] : []
    const attachments: Array<EngineImageAttachment> = []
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
 * Converts OpenAgentsEngine's session-cumulative usage snapshot (where `inputTokens`
 * is `@opencode/core`'s non-cached input count) into an exact per-step `stats` event
 * whose `input_tokens` is total provider prompt tokens (`nonCached + cacheRead + cacheWrite`)
 * so downstream billing (`computeInferenceCostMicros`) never double-counts prior steps/turns
 * and accurately applies cached-input pricing.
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

const writeEventLine = (event: unknown): void => {
  try {
    process.stdout.write(`${JSON.stringify(event)}\n`)
  } catch (err) {
    recordNonFatalError("opencode-worker-cli", err, "writeEventLine")
  }
}

export const runOpenCodeWorkerCli = async (): Promise<void> => {
  const cwd = process.cwd()
  const config = resolveWorkerInferenceConfig(WORKER_CLI_ENV)
  const cfgDir = path.join(os.tmpdir(), `openagents-opencode-sandbox-${process.pid}`)

  let initialAuthHeader = config.initialAuthHeader
  let activeEngine: { setAuthHeader: (header: string | null) => void } | null = null

  const vertexTokenManager =
    config.mode === "vertex_adc"
      ? createVertexTokenManager({
          mint: () => mintGcpAccessToken({ credentialsPath: config.credentialsPath }),
          onRefreshed: (header) => {
            initialAuthHeader = header
            activeEngine?.setAuthHeader(header)
          }
        })
      : null

  const refreshVertexTokenIfNeeded = async (
    setHeader?: (header: string) => void,
    force = false
  ): Promise<string | null> => {
    if (!vertexTokenManager) return initialAuthHeader
    const header = await vertexTokenManager.getAuthHeader({ force })
    setHeader?.(header)
    return header
  }

  if (config.mode === "vertex_adc") {
    try {
      await refreshVertexTokenIfNeeded()
    } catch (err) {
      process.stderr.write(
        `[opencode-worker-cli] initial Vertex ADC token fetch warning: ${err instanceof Error ? err.message : String(err)}\n`
      )
    }
  }

  const { OpenAgentsEngine } = await import("@openagentsinc/agent")
  let readyEmitted = false
  const autoApprovePermissions =
    WORKER_CLI_ENV["OA_FULL_AUTO"] === "1" ||
    (WORKER_CLI_ENV["OA_AGENT_PERMISSION_MODE"] ?? "bypass").trim().toLowerCase() === "bypass"
  let nextPermitTicket = 1
  const pendingPermissions = new Map<number, { readonly id: string; readonly sessionId: string }>()
  let pendingRecall: ReadonlyArray<EngineRecallPair> | undefined
  const recordStepUsage = createStepUsageTracker()

  const engine = new OpenAgentsEngine({
    cwd,
    apiOrigin: config.apiOrigin,
    inferenceUrl: config.inferenceUrl,
    databasePath: ":memory:",
    configDir: cfgDir,
    requireAuth: config.mode === "vertex_adc" || initialAuthHeader !== null,
    initialAuthHeader,
    ...(vertexTokenManager
      ? {
          refreshAuthHeader: ({ force }: { readonly force: boolean }) =>
            vertexTokenManager.getAuthHeader({ force })
        }
      : {}),
    onEvent: (ev) => {
      if (ev.kind === "permission_asked") {
        if (autoApprovePermissions) {
          void engine.replyPermission(ev.id, "always", ev.sessionId)
          return
        }
        const ticket = nextPermitTicket++
        pendingPermissions.set(ticket, { id: ev.id, sessionId: ev.sessionId })
        writeEventLine({
          kind: "permit",
          ticket,
          title: ev.message || ev.action,
          command: ev.resources.length > 0 ? `${ev.action} ${ev.resources.join(" ")}` : ev.action,
          question: false,
          options: [
            { id: "allow_once", label: "Allow once" },
            { id: "allow_session", label: "Allow for session" }
          ]
        })
        return
      }
      if (ev.kind === "usage") {
        const stepStats = recordStepUsage(ev)
        if (stepStats !== null) {
          writeEventLine(stepStats)
        }
        return
      }
      const mapped = mapEngineEventToWorkerEvent(ev)
      if (!mapped) return
      if (mapped.kind === "ready") {
        if (readyEmitted) return
        readyEmitted = true
      }
      writeEventLine(mapped)
    }
  })

  const workerRuntime = ManagedRuntime.make(Layer.empty)
  activeEngine = engine
  await workerRuntime.runPromise(engine.startEffect)

  if (!readyEmitted) {
    readyEmitted = true
    writeEventLine({ kind: "ready", engine: "opencode", model: "google/gemini-4-neon" })
  }

  let shuttingDown = false
  const shutdown = async (code = 0) => {
    if (shuttingDown) return
    shuttingDown = true
    try {
      await workerRuntime.runPromise(engine.interruptEffect())
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-interrupt")
    }
    try {
      await workerRuntime.runPromise(engine.closeEffect())
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-close")
    }
    try {
      await workerRuntime.dispose()
    } catch (err) {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-dispose")
    }
    await fsp.rm(cfgDir, { recursive: true, force: true }).catch((err) => {
      recordNonFatalError("opencode-worker-cli", err, "shutdown-rm-cfgDir")
    })
    process.exit(code)
  }

  process.on("SIGTERM", () => {
    void shutdown(0)
  })
  process.on("SIGINT", () => {
    void shutdown(0)
  })

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Number.POSITIVE_INFINITY
  })

  rl.on("line", (line) => {
    const msg = parseInboundWireLine(line)
    if (!msg) return
    switch (msg.kind) {
      case "pinned":
        engine.setPinnedContext(msg.pinned)
        break
      case "recall":
        pendingRecall = msg.recall
        break
      case "task": {
        const recallToSeed = pendingRecall
        pendingRecall = undefined
        void (async () => {
          try {
            await refreshVertexTokenIfNeeded((h) => engine.setAuthHeader(h))
            if (msg.cwd && msg.cwd.trim().length > 0) {
              engine.setCwd(msg.cwd)
            }
            await workerRuntime.runPromise(
              engine.sendPromptEffect(msg.task, {
                conversationId: msg.session,
                model: msg.model,
                attachments: msg.attachments,
                ...(recallToSeed && recallToSeed.length > 0 ? { recall: recallToSeed } : {})
              })
            )
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err)
            process.stderr.write(`[opencode-worker-cli] task failed: ${detail}\n`)
            writeEventLine({ kind: "ended", ending: "error", text: detail })
          }
        })()
        break
      }
      case "steer": {
        void workerRuntime.runPromise(engine.steerEffect(msg.steer)).catch((err) => {
          process.stderr.write(
            `[opencode-worker-cli] steer failed: ${err instanceof Error ? err.message : String(err)}\n`
          )
        })
        break
      }
      case "interrupt": {
        void workerRuntime.runPromise(engine.interruptEffect()).catch((err) => {
          recordNonFatalError("opencode-worker-cli", err, "interruptEffect")
        })
        break
      }
      case "stop": {
        void shutdown(0)
        break
      }
      case "answer": {
        const pending = pendingPermissions.get(msg.ticket)
        if (pending) {
          pendingPermissions.delete(msg.ticket)
          const decision = msg.answer
            ? msg.option === "allow_session"
              ? "always"
              : "once"
            : "reject"
          void engine.replyPermission(pending.id, decision, pending.sessionId)
        }
        break
      }
      case "unknown":
        break
    }
  })

  rl.on("close", () => {
    void shutdown(0)
  })
}

// Run when executed directly (supports both `.ts` via Node strip-types and bundled `.mjs`,
// including symlinked paths such as `/tmp` -> `/private/tmp`).
const isMain = (() => {
  const argv1 = process.argv[1]
  if (!argv1) return false
  try {
    const resolved = path.resolve(argv1)
    if (import.meta.url === pathToFileURL(resolved).href) return true
    const real = fs.realpathSync(resolved)
    return import.meta.url === pathToFileURL(real).href
  } catch {
    return false
  }
})()

if (isMain) {
  void runOpenCodeWorkerCli().catch((err) => {
    process.stderr.write(
      `[opencode-worker-cli] fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`
    )
    process.exit(1)
  })
}
