/**
 * Shared client for `PsionicDaemonServer` `/api/setup/*`, `/api/auth/*`, and `/api/local-models/*`
 * control planes (`#15122`). Pure `fetch` + Node `fs` (`0` cloud-only bundle imports, `0` root
 * Effect runner escapes).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface DaemonSetupEndpoint {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
}

export interface DaemonRuntimeCheckResult {
  readonly ok: boolean
  readonly provider: string
  readonly model: string
  readonly failure?: {
    readonly kind: string
    readonly message: string
    readonly rawDetail?: string | undefined
  } | undefined
}

export interface DaemonLocalJobState {
  readonly jobId: string
  readonly status: "queued" | "running" | "paused" | "completed" | "failed"
  readonly stage: "engine" | "models" | "ready"
  readonly percent: number
  readonly transferredBytes: number
  readonly totalBytes: number
  readonly speedBytesPerSec: number
  readonly etaSeconds?: number | undefined
  readonly message?: string | undefined
  readonly error?: string | undefined
}

export interface DaemonSetupStatusSnapshot {
  readonly configured: boolean
  readonly firstRunSkipped: boolean
  readonly cloudAuthenticated: boolean
  readonly localReady: boolean
  readonly activeProvider: string
  readonly activeModel: string
  readonly recommendedPath: string
  readonly activeJob?: DaemonLocalJobState | undefined
}

export interface DaemonCloudAttemptSnapshot {
  readonly attemptId: string
  readonly method: "pkce" | "device_code" | "magic_code"
  readonly status: "pending" | "completed" | "failed" | "expired"
  readonly authorizeUrl?: string | undefined
  readonly verificationUri?: string | undefined
  readonly userCode?: string | undefined
  readonly expiresInSeconds?: number | undefined
  readonly pollIntervalSeconds?: number | undefined
  readonly error?: string | undefined
  readonly email?: string | undefined
}

/**
 * Detects SSH or headless Linux environments where launching a local GUI browser
 * would hang or fail (`$SSH_CONNECTION`, `$SSH_TTY`, or Linux without `$DISPLAY`/`$WAYLAND_DISPLAY`).
 */
export function isHeadlessOrSshEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (env["SSH_CONNECTION"]?.trim() || env["SSH_TTY"]?.trim() || env["SSH_CLIENT"]?.trim()) {
    return true
  }
  if (platform === "linux" && !env["DISPLAY"]?.trim() && !env["WAYLAND_DISPLAY"]?.trim()) {
    return true
  }
  return false
}

export async function resolveActiveDaemonEndpoint(options: {
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly noDaemon?: boolean | undefined
  readonly bridgeUrl?: string | undefined
  readonly bridgeHeaders?: Readonly<Record<string, string>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
} = {}): Promise<DaemonSetupEndpoint | undefined> {
  if (options.noDaemon) return undefined
  const env = options.env ?? process.env
  if (env["PSIONIC_NO_DAEMON"] === "1") return undefined
  const fetchFn = options.fetchImpl ?? fetch

  if (options.bridgeUrl) {
    return {
      url: options.bridgeUrl.replace(/\/+$/, ""),
      headers: options.bridgeHeaders ?? {}
    }
  }

  const homeDir = options.homeDir ?? os.homedir()
  const baseDir =
    options.daemonDir?.trim() ||
    env["PSIONIC_DAEMON_DIR"]?.trim() ||
    path.join(homeDir, ".openagents", "psionic-code")
  const serviceJsonPath = path.join(baseDir, "service.json")

  let raw: string
  try {
    raw = fs.readFileSync(serviceJsonPath, "utf8")
  } catch {
    return undefined
  }

  let parsed: { readonly url?: unknown; readonly token?: unknown }
  try {
    parsed = JSON.parse(raw) as { readonly url?: unknown; readonly token?: unknown }
  } catch {
    return undefined
  }
  if (typeof parsed.url !== "string" || !parsed.url.trim() || typeof parsed.token !== "string" || !parsed.token.trim()) {
    return undefined
  }
  const cleanUrl = parsed.url.trim().replace(/\/+$/, "")
  const headers: Record<string, string> = {
    Authorization: `Bearer ${parsed.token.trim()}`
  }

  try {
    const res = await fetchFn(`${cleanUrl}/api/health`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(1_500)
    })
    if (!res.ok) return undefined
    return { url: cleanUrl, headers }
  } catch {
    return undefined
  }
}

async function daemonJsonRequest<T>(
  ep: DaemonSetupEndpoint,
  method: "GET" | "POST",
  routePath: string,
  body?: Record<string, unknown>,
  timeoutMs = 8_000,
  fetchImpl: typeof fetch = fetch
): Promise<{ readonly ok: boolean; readonly status: number; readonly data?: T; readonly error?: string }> {
  try {
    const headers: Record<string, string> = { ...ep.headers }
    let payload: string | undefined
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      payload = JSON.stringify(body)
    }
    const res = await fetchImpl(`${ep.url}${routePath}`, {
      method,
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const json = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
    if (!res.ok) {
      const msg =
        (typeof json?.["message"] === "string" && json["message"]) ||
        (typeof json?.["error"] === "string" && json["error"]) ||
        `HTTP ${res.status}`
      return { ok: false, status: res.status, error: msg }
    }
    return { ok: true, status: res.status, data: json as T }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function fetchDaemonSetupStatus(
  ep: DaemonSetupEndpoint,
  fetchImpl?: typeof fetch
): Promise<DaemonSetupStatusSnapshot | undefined> {
  const res = await daemonJsonRequest<DaemonSetupStatusSnapshot>(ep, "GET", "/api/setup/status", undefined, 6_000, fetchImpl)
  return res.ok ? res.data : undefined
}

export async function postDaemonRuntimeCheck(
  ep: DaemonSetupEndpoint,
  fetchImpl?: typeof fetch
): Promise<DaemonRuntimeCheckResult | undefined> {
  const res = await daemonJsonRequest<DaemonRuntimeCheckResult>(ep, "POST", "/api/setup/runtime-check", {}, 8_000, fetchImpl)
  return res.ok ? res.data : undefined
}

export async function postDaemonSetupSkip(
  ep: DaemonSetupEndpoint,
  skipped = true,
  fetchImpl?: typeof fetch
): Promise<boolean> {
  const res = await daemonJsonRequest<unknown>(ep, "POST", "/api/setup/skip", { skipped }, 6_000, fetchImpl)
  return res.ok
}

export async function startDaemonCloudAuth(
  ep: DaemonSetupEndpoint,
  options: {
    readonly method: "pkce" | "device_code"
    readonly provider?: string | undefined
    readonly openBrowser?: boolean | undefined
  },
  fetchImpl?: typeof fetch
): Promise<DaemonCloudAttemptSnapshot | undefined> {
  const res = await daemonJsonRequest<{ readonly attempt?: DaemonCloudAttemptSnapshot }>(
    ep,
    "POST",
    "/api/auth/cloud/start",
    {
      method: options.method,
      ...(options.provider ? { provider: options.provider } : {}),
      openBrowser: options.openBrowser ?? options.method === "pkce"
    },
    10_000,
    fetchImpl
  )
  return res.ok ? res.data?.attempt : undefined
}

export async function pollDaemonCloudAuthAttempt(
  ep: DaemonSetupEndpoint,
  attemptId: string,
  fetchImpl?: typeof fetch
): Promise<DaemonCloudAttemptSnapshot | undefined> {
  const res = await daemonJsonRequest<{ readonly attempt?: DaemonCloudAttemptSnapshot }>(
    ep,
    "GET",
    `/api/auth/cloud/attempts/${encodeURIComponent(attemptId)}`,
    undefined,
    8_000,
    fetchImpl
  )
  return res.ok ? res.data?.attempt : undefined
}

export async function saveDaemonCloudApiKey(
  ep: DaemonSetupEndpoint,
  apiKey: string,
  fetchImpl?: typeof fetch
): Promise<{ readonly ok: boolean; readonly error?: string | undefined }> {
  const res = await daemonJsonRequest<unknown>(ep, "POST", "/api/auth/cloud/key", { apiKey }, 8_000, fetchImpl)
  return { ok: res.ok, error: res.error }
}

export async function startDaemonLocalQuickstart(
  ep: DaemonSetupEndpoint,
  options: { readonly packId?: string | undefined; readonly sideloadGgufPath?: string | undefined } = {},
  fetchImpl?: typeof fetch
): Promise<{ readonly ok: boolean; readonly job?: DaemonLocalJobState | undefined; readonly error?: string | undefined }> {
  const body: Record<string, unknown> = {}
  if (options.packId) body["packId"] = options.packId
  if (options.sideloadGgufPath) body["sideloadGgufPath"] = options.sideloadGgufPath
  const res = await daemonJsonRequest<{ readonly job?: DaemonLocalJobState }>(
    ep,
    "POST",
    "/api/local-models/quickstart",
    body,
    15_000,
    fetchImpl
  )
  return { ok: res.ok, job: res.data?.job, error: res.error }
}

export async function controlDaemonLocalJob(
  ep: DaemonSetupEndpoint,
  jobId: string,
  action: "pause" | "resume",
  fetchImpl?: typeof fetch
): Promise<boolean> {
  const res = await daemonJsonRequest<unknown>(
    ep,
    "POST",
    `/api/local-models/jobs/${encodeURIComponent(jobId)}/${action}`,
    {},
    8_000,
    fetchImpl
  )
  return res.ok
}

export async function streamDaemonLocalJobEvents(
  ep: DaemonSetupEndpoint,
  jobId: string,
  onJob: (job: DaemonLocalJobState) => void,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<DaemonLocalJobState | undefined> {
  let latest: DaemonLocalJobState | undefined
  try {
    const res = await fetchImpl(
      `${ep.url}/api/local-models/jobs/stream?jobId=${encodeURIComponent(jobId)}`,
      {
        method: "GET",
        headers: { ...ep.headers, Accept: "text/event-stream" },
        ...(signal ? { signal } : {})
      }
    )
    if (!res.ok || !res.body) return undefined
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let nl = buf.indexOf("\n")
      while (nl >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "")
        buf = buf.slice(nl + 1)
        if (line.startsWith("data:")) {
          const rawJson = line.slice(5).trim()
          if (rawJson) {
            try {
              const parsed = JSON.parse(rawJson) as {
                readonly job?: DaemonLocalJobState
                readonly jobId?: string
              }
              const job = parsed.job ?? (parsed.jobId ? (parsed as unknown as DaemonLocalJobState) : undefined)
              if (job && (!jobId || job.jobId === jobId)) {
                latest = job
                onJob(job)
                if (job.status === "completed" || job.status === "failed") {
                  await reader.cancel().catch(() => {})
                  return latest
                }
              }
            } catch {
              // ignore heartbeat/non-JSON frame
            }
          }
        }
        nl = buf.indexOf("\n")
      }
    }
  } catch {
    // stream aborted or disconnected
  }
  return latest
}
