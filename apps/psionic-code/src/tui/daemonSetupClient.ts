/**
 * Shared client for `PsionicDaemonServer` `/api/setup/*`, `/api/auth/*`, and `/api/local-models/*`
 * control planes (`#15122`). Pure `fetch` + Node `fs` (`0` cloud-only bundle imports, `0` root
 * Effect runner escapes), strictly matching `setupAuthSchemas.ts`, `localModelsSchemas.ts`, and
 * `EventFeed` (`PsionicServerEvent`).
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
  readonly provider: string | null
  readonly model: string | null
  readonly source: "cloud" | "local" | "byok" | "custom" | "none"
  readonly code: string
  readonly message: string
  readonly detail: string | null
  readonly suggestedActions?: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly target?: string | undefined
  }> | undefined
}

export type DaemonLocalJobStage =
  | "engine"
  | "models"
  | "ready"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"

export interface DaemonLocalJobState {
  readonly jobId: string
  readonly kind: "quickstart" | "pack" | "browsed"
  readonly stage: DaemonLocalJobStage
  readonly percent: number
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly reusedBytes: number
  readonly bytesPerSec: number | null
  readonly etaSec: number | null
  readonly packId: string
  readonly error: string | null
  readonly message?: string | undefined
}

export interface DaemonLocalJobsResponse {
  readonly activeJob: DaemonLocalJobState | null
  readonly recentJobs: ReadonlyArray<DaemonLocalJobState>
}

export interface DaemonSetupStatusSnapshot {
  readonly configured: boolean
  readonly firstRunSkipped: boolean
  readonly activeMode: "cloud" | "local" | "hybrid" | "byok" | "none"
  readonly pinnedProvider: string | null
  readonly pinnedModel: string | null
  readonly cloud: {
    readonly signedIn: boolean
    readonly email: string | null
    readonly balanceUsdMicros: number | null
    readonly starterCreditEligible: boolean
    readonly grantExpiresAtMs: number | null
    readonly grantExpiringSoon: boolean
  }
  readonly local: {
    readonly hardwareTier: "pq4a-ready" | "compact-only" | "cloud-only"
    readonly deviceSummary: string
    readonly recommendedPackId: string | null
    readonly recommendedPackName: string | null
    readonly recommendedDownloadBytes: number
    readonly reusableBlobSavedBytes: number
    readonly installedPackIds: ReadonlyArray<string>
  }
  readonly byokProviders: ReadonlyArray<string>
}

export type DaemonAuthAttemptStatus =
  | "idle"
  | "starting"
  | "awaiting_browser"
  | "polling_device"
  | "awaiting_magic_code"
  | "exchanging"
  | "verifying"
  | "confirming_model"
  | "success"
  | "error"
  | "cancelled"

export interface DaemonCloudStartResult {
  readonly attemptId: string
  readonly status: DaemonAuthAttemptStatus
  readonly authUrl: string
  readonly userCode?: string | undefined
  readonly verificationUri?: string | undefined
  readonly expiresAtMs: number
}

export interface DaemonCloudAttemptSnapshot {
  readonly attemptId: string
  readonly method: "browser_pkce" | "google" | "apple" | "device_code" | "magic_code"
  readonly status: DaemonAuthAttemptStatus
  readonly authUrl?: string | undefined
  readonly userCode?: string | undefined
  readonly verificationUri?: string | undefined
  readonly email?: string | null | undefined
  readonly error?: string | null | undefined
  readonly expiresAtMs: number
  readonly updatedAtMs: number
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
  if (
    typeof parsed.url !== "string" ||
    !parsed.url.trim() ||
    typeof parsed.token !== "string" ||
    !parsed.token.trim()
  ) {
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
  const res = await daemonJsonRequest<DaemonSetupStatusSnapshot>(
    ep,
    "GET",
    "/api/setup/status",
    undefined,
    6_000,
    fetchImpl
  )
  return res.ok ? res.data : undefined
}

export async function fetchDaemonLocalJobs(
  ep: DaemonSetupEndpoint,
  fetchImpl?: typeof fetch
): Promise<DaemonLocalJobsResponse | undefined> {
  const res = await daemonJsonRequest<DaemonLocalJobsResponse>(
    ep,
    "GET",
    "/api/local-models/jobs",
    undefined,
    6_000,
    fetchImpl
  )
  return res.ok ? res.data : undefined
}

export async function postDaemonRuntimeCheck(
  ep: DaemonSetupEndpoint,
  fetchImpl?: typeof fetch
): Promise<DaemonRuntimeCheckResult | undefined> {
  const res = await daemonJsonRequest<DaemonRuntimeCheckResult>(
    ep,
    "POST",
    "/api/setup/runtime-check",
    {},
    8_000,
    fetchImpl
  )
  return res.ok ? res.data : undefined
}

export async function postDaemonSetupSkip(
  ep: DaemonSetupEndpoint,
  skipped = true,
  fetchImpl?: typeof fetch
): Promise<boolean> {
  const res = await daemonJsonRequest<unknown>(
    ep,
    "POST",
    "/api/setup/skip",
    { skipped },
    6_000,
    fetchImpl
  )
  return res.ok
}

export async function startDaemonCloudAuth(
  ep: DaemonSetupEndpoint,
  options: {
    readonly method: "browser_pkce" | "google" | "apple" | "device_code"
    readonly keepExistingDefault?: boolean | undefined
  },
  fetchImpl?: typeof fetch
): Promise<DaemonCloudStartResult | undefined> {
  const res = await daemonJsonRequest<DaemonCloudStartResult>(
    ep,
    "POST",
    "/api/auth/cloud/start",
    {
      method: options.method,
      ...(options.keepExistingDefault !== undefined
        ? { keepExistingDefault: options.keepExistingDefault }
        : {})
    },
    10_000,
    fetchImpl
  )
  return res.ok && res.data?.attemptId ? res.data : undefined
}

export async function pollDaemonCloudAuthAttempt(
  ep: DaemonSetupEndpoint,
  attemptId: string,
  fetchImpl?: typeof fetch
): Promise<DaemonCloudAttemptSnapshot | undefined> {
  const res = await daemonJsonRequest<DaemonCloudAttemptSnapshot>(
    ep,
    "GET",
    `/api/auth/cloud/attempts/${encodeURIComponent(attemptId)}`,
    undefined,
    8_000,
    fetchImpl
  )
  return res.ok && res.data?.attemptId ? res.data : undefined
}

export async function saveDaemonCloudApiKey(
  ep: DaemonSetupEndpoint,
  apiKey: string,
  fetchImpl?: typeof fetch
): Promise<{ readonly ok: boolean; readonly error?: string | undefined }> {
  const res = await daemonJsonRequest<{
    readonly ok?: boolean
    readonly runtimeCheck?: DaemonRuntimeCheckResult
  }>(ep, "POST", "/api/auth/cloud/key", { apiKey }, 8_000, fetchImpl)
  if (!res.ok) {
    return { ok: false, error: res.error }
  }
  if (res.data?.ok === false) {
    return {
      ok: false,
      error: res.data.runtimeCheck?.message ?? "Cloud API key validation failed"
    }
  }
  return { ok: true }
}

export async function startDaemonLocalQuickstart(
  ep: DaemonSetupEndpoint,
  options: {
    readonly packId?: string | undefined
    readonly preferHighQuality?: boolean | undefined
  } = {},
  fetchImpl?: typeof fetch
): Promise<{
  readonly ok: boolean
  readonly job?: DaemonLocalJobState | undefined
  readonly error?: string | undefined
}> {
  const body: Record<string, unknown> = {}
  if (options.packId) body["packId"] = options.packId
  if (options.preferHighQuality !== undefined) body["preferHighQuality"] = options.preferHighQuality
  const res = await daemonJsonRequest<DaemonLocalJobState>(
    ep,
    "POST",
    "/api/local-models/quickstart",
    body,
    15_000,
    fetchImpl
  )
  return {
    ok: res.ok && Boolean(res.data?.jobId),
    job: res.data?.jobId ? res.data : undefined,
    error: res.error
  }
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

export function isTerminalLocalJobStage(stage: string | undefined): boolean {
  return stage === "completed" || stage === "failed" || stage === "cancelled"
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
                readonly type?: string
                readonly data?: DaemonLocalJobState
                readonly jobId?: string
              }
              const job =
                parsed.type === "local_models.job" && parsed.data?.jobId
                  ? parsed.data
                  : parsed.jobId
                    ? (parsed as unknown as DaemonLocalJobState)
                    : undefined
              if (job && (!jobId || job.jobId === jobId)) {
                latest = job
                onJob(job)
                if (isTerminalLocalJobStage(job.stage)) {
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
