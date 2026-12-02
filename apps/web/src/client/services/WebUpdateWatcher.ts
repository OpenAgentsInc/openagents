/**
 * Web stale-tab auto-update watcher (#14189).
 *
 * Polls `GET /api/updates/manifest?app=web&channel=<dev|production>&platform=web&arch=noarch`:
 *   - `dev` builds monitor pushes to `origin/main` (commit SHA diff)
 *   - `production` builds monitor strictly newer SemVer + build bumps
 *
 * Skips execution inside native Desktop/iOS WebViews (those hosts own their
 * own native updater lifecycle).
 */
import {
  type AppUpdateChannel,
  type AppUpdateManifest,
  type AppUpdateState,
  evaluateAppUpdate
} from "@openagentsinc/shared/app-update.ts"

export interface WebUpdateBaseline {
  readonly channel: AppUpdateChannel
  readonly version: string
  readonly build: number
  readonly commit: string
}

export interface WebUpdateWatcherOptions {
  readonly channel?: AppUpdateChannel | undefined
  readonly baseline?: WebUpdateBaseline | undefined
  readonly origin?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly pollIntervalMs?: number | undefined
  readonly initialDelayMs?: number | undefined
}

const isNativeWebViewHost = (): boolean => {
  if (typeof window === "undefined") return true
  const env = (import.meta as unknown as { readonly env?: Record<string, unknown> }).env
  if (env?.["MODE"] === "test" || env?.["VITEST"] === true) return true
  if (window.location?.protocol === "about:" || window.location?.href === "about:blank") {
    return true
  }
  const w = window as unknown as Record<string, unknown>
  if (w["__OA_DESKTOP_INIT__"] !== undefined || w["__OA_MOBILE_INIT__"] !== undefined) {
    return true
  }
  const webkit = w["webkit"] as { messageHandlers?: Record<string, unknown> } | undefined
  if (webkit?.messageHandlers?.["oaDesktop"] || webkit?.messageHandlers?.["oaMobile"]) {
    return true
  }
  const chrome = w["chrome"] as { webview?: unknown } | undefined
  if (chrome?.webview) {
    return true
  }
  return false
}

export const detectWebUpdateChannel = (): AppUpdateChannel => {
  const env = (import.meta as unknown as { readonly env?: Record<string, unknown> }).env
  const raw = typeof env?.["VITE_OA_BUILD_CHANNEL"] === "string" ? env["VITE_OA_BUILD_CHANNEL"] : ""
  if (raw === "dev" || raw === "production") return raw
  if (env?.["DEV"] === true) return "dev"
  if (typeof window !== "undefined") {
    const host = window.location.hostname
    if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".local")) {
      return "dev"
    }
  }
  return "production"
}

const readBakedWebBaseline = (channel: AppUpdateChannel): WebUpdateBaseline | null => {
  const env = (import.meta as unknown as { readonly env?: Record<string, unknown> }).env
  const version = typeof env?.["VITE_OA_BUILD_VERSION"] === "string" ? env["VITE_OA_BUILD_VERSION"].trim() : ""
  const commit = typeof env?.["VITE_OA_BUILD_COMMIT"] === "string" ? env["VITE_OA_BUILD_COMMIT"].trim() : ""
  const rawBuild = typeof env?.["VITE_OA_BUILD_NUMBER"] === "string" ? Number(env["VITE_OA_BUILD_NUMBER"]) : 0
  const build = Number.isFinite(rawBuild) && rawBuild > 0 ? Math.floor(rawBuild) : 1
  if (channel === "dev" && commit.length >= 7) {
    return { channel, version: version || "1.0.0", build, commit: commit.toLowerCase() }
  }
  if (channel === "production" && version.length > 0) {
    return { channel, version, build, commit: commit.toLowerCase() }
  }
  return null
}

const isValidManifest = (raw: unknown): raw is AppUpdateManifest => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  if (obj["schema"] !== "openagents.update.v2") return false
  const latest = obj["latest"]
  return typeof latest === "object" && latest !== null && !Array.isArray(latest)
}

export interface WebUpdateWatcherHandle {
  readonly checkNow: () => Promise<AppUpdateState | null>
  readonly stop: () => void
}

export const startWebUpdateWatcher = (
  onUpdate: (state: AppUpdateState) => void,
  opts?: WebUpdateWatcherOptions
): WebUpdateWatcherHandle => {
  if (opts?.fetchImpl === undefined && isNativeWebViewHost()) {
    return {
      checkNow: async () => null,
      stop: () => {}
    }
  }

  const channel: AppUpdateChannel = opts?.channel ?? detectWebUpdateChannel()
  let baseline: WebUpdateBaseline | null = opts?.baseline ?? readBakedWebBaseline(channel)
  const fetchFn = opts?.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined)
  const origin = opts?.origin ?? ""
  let pollMs = opts?.pollIntervalMs ?? (channel === "dev" ? 60_000 : 300_000)
  let stopped = false
  let inFlight = false
  let lastCheckAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const scheduleNext = () => {
    if (stopped || typeof setTimeout !== "function") return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void checkNow()
    }, pollMs)
  }

  const checkNow = async (): Promise<AppUpdateState | null> => {
    if (stopped || inFlight || !fetchFn) return null
    inFlight = true
    lastCheckAt = Date.now()
    try {
      const url = `${origin}/api/updates/manifest?app=web&channel=${channel}&platform=web&arch=noarch`
      const resp = await fetchFn(url, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" }
      })
      if (!resp.ok) return null
      const json: unknown = await resp.json()
      if (!isValidManifest(json)) return null

      if (opts?.pollIntervalMs === undefined && typeof json.pollIntervalSec === "number") {
        const clamped = Math.min(3600, Math.max(15, Math.floor(json.pollIntervalSec)))
        pollMs = clamped * 1000
      }

      const latest = json.latest
      if (baseline === null) {
        baseline = {
          channel,
          version: latest.version,
          build: Math.max(1, Math.floor(latest.build || 1)),
          commit: latest.commit.toLowerCase()
        }
        return {
          status: "up_to_date",
          channel,
          currentVersion: baseline.version,
          currentBuild: baseline.build,
          currentCommit: baseline.commit.slice(0, 10),
          latestVersion: latest.version,
          latestBuild: latest.build,
          latestCommit: latest.shortCommit,
          summary: latest.summary,
          canAutoApply: false,
          autoApplyMode: "none",
          detail: ""
        }
      }

      const decision = evaluateAppUpdate({
        channel,
        currentVersion: baseline.version,
        currentBuild: baseline.build,
        currentCommit: baseline.commit,
        remoteVersion: latest.version,
        remoteBuild: latest.build,
        remoteCommit: latest.commit
      })
      const available = decision === "available"

      const state: AppUpdateState = {
        status: available ? "available" : "up_to_date",
        channel,
        currentVersion: baseline.version,
        currentBuild: baseline.build,
        currentCommit: baseline.commit.slice(0, 10),
        latestVersion: latest.version,
        latestBuild: latest.build,
        latestCommit: latest.shortCommit,
        summary: latest.summary,
        canAutoApply: available,
        autoApplyMode: available ? "reload" : "none",
        detail: ""
      }
      if (available) {
        onUpdate(state)
      }
      return state
    } catch {
      return null
    } finally {
      inFlight = false
      scheduleNext()
    }
  }

  const onVisibilityChange = () => {
    if (stopped) return
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      if (Date.now() - lastCheckAt >= 30_000) {
        void checkNow()
      }
    }
  }

  if (typeof document !== "undefined" && opts?.fetchImpl === undefined) {
    document.addEventListener("visibilitychange", onVisibilityChange)
  }

  const initialDelay = opts?.initialDelayMs ?? 3_000
  if (initialDelay >= 0 && typeof setTimeout === "function") {
    timer = setTimeout(() => {
      timer = null
      void checkNow()
    }, initialDelay)
  }

  return {
    checkNow,
    stop: () => {
      stopped = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (typeof document !== "undefined" && opts?.fetchImpl === undefined) {
        document.removeEventListener("visibilitychange", onVisibilityChange)
      }
    }
  }
}
