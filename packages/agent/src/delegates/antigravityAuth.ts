// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { promisify } from "node:util"
import {
  Cache,
  Clock,
  Context,
  Duration,
  Effect,
  FiberMap,
  Layer,
  ManagedRuntime,
  Option,
  Ref,
  Scope,
  Semaphore
} from "effect"
import {
  ANTIGRAVITY_AUTO_RESUME_PROMPT,
  RECOMMENDED_ANTIGRAVITY_ACP_VERSION,
  type AntigravityAuthMode,
  type AntigravityProfileMode,
  type AntigravityQuotaBucket,
  type AntigravityTierMetadata
} from "./antigravityDelegateTypes.ts"
import {
  compareAntigravitySemver,
  formatAntigravityMissingNodeError,
  isMissingNodeRuntimeError,
  resolveNodeExecutableOnPath
} from "./antigravityInstaller.ts"

const execFileAsync = promisify(execFile)

export const ANTIGRAVITY_QUOTA_TTL_MS = 5 * 60 * 1000 // 5 minutes
const USAGE_CLI_TIMEOUT_MS = 30_000
const LOGIN_URL_DISCOVERY_TIMEOUT_MS = 30_000

/**
 * All 19 ambient environment variables stripped unless explicitly configured for the
 * active `AntigravityAuthMode` so shell exports (such as a stray `GEMINI_API_KEY`) never
 * hijack Google OAuth sessions or leak across accounts.
 */
export const STRIPPED_ANTIGRAVITY_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "AGY_ADC_AUTH",
  "AGY_LLM_GATEWAY_URL",
  "AGY_LLM_GATEWAY_PROXY_URL",
  "AGY_LLM_GATEWAY_MODELS",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CSRF_TOKEN",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_PROJECT_ID",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT"
] as const

export interface PreparedAntigravityLaunchEnv {
  readonly env: Record<string, string>
  readonly extraCliArgs: ReadonlyArray<string>
  readonly isolatedGeminiDir: string | null
  readonly unsetEnvKeys: ReadonlyArray<string>
}

export function defaultAntigravityProfilesDir(): string {
  return path.join(os.homedir(), ".openagents", "profiles", "antigravity")
}

export function buildAntigravitySubprocessEnv(opts: {
  readonly baseEnv?: NodeJS.ProcessEnv | undefined
  readonly authMode: AntigravityAuthMode
  readonly profileMode: AntigravityProfileMode
  readonly profileId?: string | undefined
  readonly profilesRootDir?: string | undefined
  readonly apiKey?: string | null | undefined
  readonly geminiBaseUrl?: string | undefined
  readonly gcpProject?: string | undefined
  readonly gcpLocation?: string | undefined
}): PreparedAntigravityLaunchEnv {
  const base = opts.baseEnv ?? process.env
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "string") env[k] = v
  }

  for (const key of STRIPPED_ANTIGRAVITY_ENV_KEYS) {
    delete env[key]
  }

  // Mandatory non-interactive safety flags (`AGENTS.md` safe probes)
  env["SSH_CONNECTION"] = "1"
  env["GIT_TERMINAL_PROMPT"] = "0"
  env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
  env["NO_COLOR"] = "1"

  const extraCliArgs: Array<string> = ["--app-data-dir", "antigravity-acp"]
  let isolatedGeminiDir: string | null = null

  const needsIsolatedDir =
    opts.profileMode === "isolated" || opts.authMode === "api_key"

  if (needsIsolatedDir) {
    const root = path.resolve(opts.profilesRootDir ?? defaultAntigravityProfilesDir())
    const slug = (opts.profileId?.trim() || opts.authMode).replace(/[^a-zA-Z0-9._-]/g, "_")
    isolatedGeminiDir = path.join(root, slug)
    const cliSettingsDir = path.join(isolatedGeminiDir, "antigravity-cli")
    fs.mkdirSync(cliSettingsDir, { recursive: true, mode: 0o700 })

    const settingsPayload: Record<string, unknown> = {
      showTips: false,
      showFeedbackSurvey: false
    }
    if (opts.authMode === "api_key") {
      settingsPayload["modelProvider"] = "gemini"
    } else if (
      (opts.authMode === "oauth_business" || opts.authMode === "vertex_adc") &&
      opts.gcpProject?.trim()
    ) {
      settingsPayload["gcp"] = {
        project: opts.gcpProject.trim(),
        location: opts.gcpLocation?.trim() || "global"
      }
    }
    const settingsPath = path.join(cliSettingsDir, "settings.json")
    const tmpSettings = `${settingsPath}.tmp-${randomUUID().slice(0, 8)}`
    fs.writeFileSync(tmpSettings, `${JSON.stringify(settingsPayload, null, 2)}\n`, {
      mode: 0o600
    })
    fs.renameSync(tmpSettings, settingsPath)

    env["GEMINI_HOME"] = isolatedGeminiDir
    env["AGY_ACP_FORCE_FILE_STORAGE"] = "1"
    extraCliArgs.push("--gemini-dir", isolatedGeminiDir)
  }

  if (opts.authMode === "api_key") {
    if (opts.apiKey && opts.apiKey.trim().length > 0) {
      env["GEMINI_API_KEY"] = opts.apiKey.trim()
    }
    if (opts.geminiBaseUrl && opts.geminiBaseUrl.trim().length > 0) {
      env["GOOGLE_GEMINI_BASE_URL"] = opts.geminiBaseUrl.trim()
    }
  } else if (opts.authMode === "vertex_adc") {
    env["AGY_ADC_AUTH"] = "true"
    if (opts.gcpProject?.trim()) {
      env["GOOGLE_CLOUD_PROJECT"] = opts.gcpProject.trim()
    }
    if (opts.gcpLocation?.trim()) {
      env["GOOGLE_CLOUD_LOCATION"] = opts.gcpLocation.trim()
    }
  } else if (opts.authMode === "oauth_business") {
    if (opts.gcpProject?.trim()) {
      env["GOOGLE_CLOUD_PROJECT"] = opts.gcpProject.trim()
    }
    if (opts.gcpLocation?.trim()) {
      env["GOOGLE_CLOUD_LOCATION"] = opts.gcpLocation.trim()
    }
  }

  return {
    env,
    extraCliArgs,
    isolatedGeminiDir,
    unsetEnvKeys: [...STRIPPED_ANTIGRAVITY_ENV_KEYS]
  }
}

export function isAntigravityAuthRequiredRpcError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  if ("code" in err && (err as { code?: unknown }).code === -32000) return true
  if ("cause" in err && isAntigravityAuthRequiredRpcError((err as { cause?: unknown }).cause)) {
    return true
  }
  const msg = err instanceof Error ? err.message : String(err)
  return /-32000\b/.test(msg) || /authentication required/i.test(msg)
}

export function automaticAntigravityAuthMethod(opts: {
  readonly authMode: AntigravityAuthMode
  readonly env: Readonly<Record<string, string | undefined>>
}): "gemini-api-key" | "agent-platform" | null {
  if (opts.authMode === "api_key" && Boolean(opts.env["GEMINI_API_KEY"]?.trim())) {
    return "gemini-api-key"
  }
  if (opts.authMode === "vertex_adc" && opts.env["AGY_ADC_AUTH"] === "true") {
    return "agent-platform"
  }
  return null
}

/**
 * Executes an ACP session-open callback (`session/resume` -> `session/load` -> `session/new`),
 * lazily invoking `authenticate({ methodId })` and retrying once if `agy acp` returns `-32000`.
 */
export async function openAntigravitySessionWithLazyAuth<T>(opts: {
  readonly openSession: () => Promise<T>
  readonly authenticate: (methodId: "gemini-api-key" | "agent-platform") => Promise<unknown>
  readonly authMode: AntigravityAuthMode
  readonly env: Readonly<Record<string, string | undefined>>
}): Promise<T> {
  try {
    return await opts.openSession()
  } catch (err) {
    const autoMethod = automaticAntigravityAuthMethod({
      authMode: opts.authMode,
      env: opts.env
    })
    if (!autoMethod || !isAntigravityAuthRequiredRpcError(err)) {
      throw err
    }
    await opts.authenticate(autoMethod)
    return await opts.openSession()
  }
}

export function validateGoogleOAuthAuthorizeUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== "https:") return null
    if (parsed.hostname !== "accounts.google.com") return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function sanitizePastedOAuthCallbackInput(rawInput: string): string {
  const trimmed = rawInput.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error("Invalid authorization response input.")
  }
  if (trimmed.startsWith("http://localhost") || trimmed.startsWith("http://127.0.0.1")) {
    const parsed = new URL(trimmed)
    const code = parsed.searchParams.get("code")
    if (!code) {
      throw new Error("Redirect URL does not contain an OAuth 'code' parameter.")
    }
    return trimmed
  }
  return trimmed
}

export interface AntigravityOAuthLoginSession {
  readonly authorizeUrl: string | null
  readonly awaitingCodePaste: boolean
  readonly waitForCompletion: () => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>
  readonly submitAuthCode: (codeOrRedirectUrl: string) => void
  readonly cancel: () => void
}

export async function startAntigravityOAuthLogin(opts: {
  readonly binaryPath: string
  readonly launchEnv: PreparedAntigravityLaunchEnv
  readonly openExternalUrl?: ((url: string) => Promise<void> | void) | undefined
  readonly requireNodeOnPath?: boolean | undefined
}): Promise<AntigravityOAuthLoginSession> {
  if (opts.requireNodeOnPath === true && !resolveNodeExecutableOnPath(opts.launchEnv.env)) {
    throw new Error(formatAntigravityMissingNodeError("Antigravity login"))
  }
  const child: ChildProcessWithoutNullStreams = spawn(
    opts.binaryPath,
    ["acp", "--login", ...opts.launchEnv.extraCliArgs],
    {
      env: {
        ...opts.launchEnv.env,
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0"
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    }
  )

  let outputLog = ""
  let authorizeUrl: string | null = null
  let awaitingCodePaste = false

  const completionPromise = new Promise<{ readonly ok: boolean; readonly error?: string | undefined }>(
    (resolve) => {
      child.once("error", (err) => {
        resolve({
          ok: false,
          error: isMissingNodeRuntimeError(err)
            ? formatAntigravityMissingNodeError("Antigravity login")
            : err.message
        })
      })
      child.once("close", (code) => {
        if (code === 0) resolve({ ok: true })
        else {
          const tail = outputLog.trim().slice(-600)
          resolve({
            ok: false,
            error: isMissingNodeRuntimeError(tail)
              ? formatAntigravityMissingNodeError("Antigravity login")
              : tail || `Antigravity login exited with code ${code}`
          })
        }
      })
    }
  )

  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, LOGIN_URL_DISCOVERY_TIMEOUT_MS)
    const inspectLine = (line: string) => {
      outputLog += `${line}\n`
      if (/paste|authorization code|redirect url/i.test(line)) {
        awaitingCodePaste = true
      }
      const urlMatch = /(https:\/\/accounts\.google\.com\/\S+)/.exec(line)
      if (urlMatch && !authorizeUrl) {
        const valid = validateGoogleOAuthAuthorizeUrl(urlMatch[1]!)
        if (valid) {
          authorizeUrl = valid
          clearTimeout(timer)
          resolve()
        }
      }
    }

    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", inspectLine)
    readline.createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", inspectLine)
    child.once("close", () => {
      clearTimeout(timer)
      resolve()
    })
  })

  if (authorizeUrl && opts.openExternalUrl) {
    await opts.openExternalUrl(authorizeUrl)
  }

  return {
    authorizeUrl,
    awaitingCodePaste: awaitingCodePaste || authorizeUrl !== null,
    waitForCompletion: () => completionPromise,
    submitAuthCode: (raw) => {
      const clean = sanitizePastedOAuthCallbackInput(raw)
      if (!child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(`${clean}\n`)
      }
    },
    cancel: () => {
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Validates `_meta.antigravity.tier` from ACP session responses, keeping `upgradeUri`
 * strictly when it is `https:` on `*.google.com` or `*.google`.
 */
export function extractValidatedAntigravityTier(rawMeta: unknown): AntigravityTierMetadata | null {
  if (!rawMeta || typeof rawMeta !== "object") return null
  const meta = rawMeta as Record<string, unknown>
  const agy =
    meta["antigravity"] && typeof meta["antigravity"] === "object"
      ? (meta["antigravity"] as Record<string, unknown>)
      : meta
  const tier =
    agy["tier"] && typeof agy["tier"] === "object"
      ? (agy["tier"] as Record<string, unknown>)
      : null
  if (!tier) return null

  const name = typeof tier["name"] === "string" ? tier["name"].trim() : ""
  if (!name) return null
  const id = typeof tier["id"] === "string" && tier["id"].trim() ? tier["id"].trim() : null

  let upgradeUri: string | null = null
  if (typeof tier["upgradeUri"] === "string" && tier["upgradeUri"].trim()) {
    try {
      const u = new URL(tier["upgradeUri"].trim())
      const host = u.hostname.toLowerCase()
      const allowedHost =
        host === "google.com" ||
        host.endsWith(".google.com") ||
        host.endsWith(".google")
      if (u.protocol === "https:" && allowedHost) {
        upgradeUri = u.toString()
      }
    } catch {
      upgradeUri = null
    }
  }

  return { id, name, upgradeUri }
}

export function parseAntigravityUsageJsonOutput(rawJson: string): ReadonlyArray<AntigravityQuotaBucket> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== "object") return []
  const root = parsed as Record<string, unknown>
  if (root["status"] && root["status"] !== "SUCCESS") return []
  const cmd =
    root["command"] && typeof root["command"] === "object"
      ? (root["command"] as Record<string, unknown>)
      : root
  const data =
    cmd["data"] && typeof cmd["data"] === "object"
      ? (cmd["data"] as Record<string, unknown>)
      : cmd
  const groups = Array.isArray(data["groups"]) ? data["groups"] : []

  const bucketsOut: Array<AntigravityQuotaBucket> = []
  for (const grp of groups) {
    if (!grp || typeof grp !== "object") continue
    const g = grp as Record<string, unknown>
    const modelGroup = typeof g["name"] === "string" ? g["name"].trim().toLowerCase() : "default"
    const buckets = Array.isArray(g["buckets"]) ? g["buckets"] : []
    for (const bRaw of buckets) {
      if (!bRaw || typeof bRaw !== "object") continue
      const b = bRaw as Record<string, unknown>
      const windowRaw = typeof b["window"] === "string" ? b["window"].trim().toLowerCase() : ""
      if (windowRaw !== "5h" && windowRaw !== "weekly") continue
      const rem =
        typeof b["remaining_fraction"] === "number" && Number.isFinite(b["remaining_fraction"])
          ? Math.max(0, Math.min(1, b["remaining_fraction"]))
          : 1
      const resetIso = typeof b["reset_time"] === "string" ? b["reset_time"].trim() : ""
      const resetParsed = resetIso ? Date.parse(resetIso) : Number.NaN
      bucketsOut.push({
        modelGroup,
        bucketName: typeof b["name"] === "string" ? b["name"] : windowRaw,
        window: windowRaw,
        windowDurationMins: windowRaw === "5h" ? 300 : 10080,
        remainingFraction: rem,
        usedPercent: Math.round((1 - rem) * 100),
        resetsAtMs: Number.isFinite(resetParsed) ? resetParsed : null,
        disabled: b["disabled"] === true
      })
    }
  }
  return bucketsOut
}

export function isAntigravityQuotaAccessDeniedError(errOrText: unknown): boolean {
  if (!errOrText) return false
  if (isAntigravityAuthRequiredRpcError(errOrText)) return true
  const msg =
    errOrText instanceof Error
      ? `${errOrText.message}\n${String((errOrText as { stderr?: unknown; stdout?: unknown }).stderr ?? "")}\n${String((errOrText as { stdout?: unknown }).stdout ?? "")}`
      : typeof errOrText === "string"
        ? errOrText
        : JSON.stringify(errOrText)
  return (
    /\b(?:PERMISSION_DENIED|UNAUTHENTICATED|AUTH_REQUIRED)\b/i.test(msg) ||
    /\b(?:not\s+logged\s+in|not\s+signed\s+in|authentication\s+required|sign\s+in\s+required|access\s+denied|http\s*(?:401|403))\b/i.test(
      msg
    )
  )
}

/**
 * Sanctioned subscription quota prober (`<antigravity> usage --json`, `#43026`, `#47750`).
 * Runs ONLY when `authMode` is Google OAuth (`oauth_personal` or `oauth_business`),
 * neither `GEMINI_API_KEY` nor `AGY_ADC_AUTH` is set, `detectedVersion` (when known) is
 * `>= 1.5.22`, and auth/access has not been denied (`#48546`).
 */
export async function readAntigravityUsageQuota(opts: {
  readonly binaryPath: string
  readonly authMode: AntigravityAuthMode
  readonly launchEnv: PreparedAntigravityLaunchEnv
  readonly detectedVersion?: string | null | undefined
  readonly usageAccessAllowed?: boolean | (() => boolean) | undefined
  readonly onAccessDenied?: (() => void) | undefined
  readonly execUsageFn?:
    | ((
        binaryPath: string,
        args: ReadonlyArray<string>,
        env: Record<string, string>
      ) => Promise<{ readonly stdout: string; readonly stderr?: string | undefined }>)
    | undefined
}): Promise<ReadonlyArray<AntigravityQuotaBucket>> {
  if (opts.authMode !== "oauth_personal" && opts.authMode !== "oauth_business") {
    return []
  }
  if (opts.launchEnv.env["GEMINI_API_KEY"] || opts.launchEnv.env["AGY_ADC_AUTH"]) {
    return []
  }
  const accessAllowed =
    typeof opts.usageAccessAllowed === "function"
      ? opts.usageAccessAllowed()
      : opts.usageAccessAllowed !== false
  if (!accessAllowed) {
    return []
  }
  if (
    opts.detectedVersion &&
    !/^agy_acp_server_\d{8}_/.test(opts.detectedVersion.trim()) &&
    compareAntigravitySemver(opts.detectedVersion, RECOMMENDED_ANTIGRAVITY_ACP_VERSION) < 0
  ) {
    return []
  }
  const usageArgs = ["usage", "--json", ...opts.launchEnv.extraCliArgs]
  try {
    const res = opts.execUsageFn
      ? await opts.execUsageFn(opts.binaryPath, usageArgs, opts.launchEnv.env)
      : await execFileAsync(opts.binaryPath, usageArgs, {
          timeout: USAGE_CLI_TIMEOUT_MS,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          env: opts.launchEnv.env
        })
    const stdoutText = String(res.stdout ?? "")
    const stderrText = String(res.stderr ?? "")
    const parsedBuckets = parseAntigravityUsageJsonOutput(stdoutText)
    if (
      parsedBuckets.length === 0 &&
      isAntigravityQuotaAccessDeniedError(`${stdoutText}\n${stderrText}`)
    ) {
      opts.onAccessDenied?.()
    }
    return parsedBuckets
  } catch (err) {
    if (isAntigravityQuotaAccessDeniedError(err)) {
      opts.onAccessDenied?.()
    }
    return []
  }
}

export class AntigravityQuotaCache {
  private readonly ttlMs: number
  private readonly nowFn: () => number
  private cachedAtMs: number | null = null
  private latestBuckets: ReadonlyArray<AntigravityQuotaBucket> = []
  private generation = 0
  private inFlight: {
    readonly generation: number
    readonly promise: Promise<ReadonlyArray<AntigravityQuotaBucket>>
  } | null = null

  constructor(opts?: { readonly ttlMs?: number | undefined; readonly now?: (() => number) | undefined }) {
    this.ttlMs = opts?.ttlMs ?? ANTIGRAVITY_QUOTA_TTL_MS
    this.nowFn = opts?.now ?? Date.now
  }

  latest(): ReadonlyArray<AntigravityQuotaBucket> {
    return this.latestBuckets
  }

  invalidate(): void {
    this.generation += 1
    this.cachedAtMs = null
    this.inFlight = null
  }

  clear(): void {
    this.generation += 1
    this.cachedAtMs = null
    this.latestBuckets = []
    this.inFlight = null
  }

  private hasExpiredResetWindow(nowMs: number): boolean {
    return this.latestBuckets.some(
      (b) => b.resetsAtMs !== null && Number.isFinite(b.resetsAtMs) && b.resetsAtMs <= nowMs
    )
  }

  async getOrRefresh(
    reader: () => Promise<ReadonlyArray<AntigravityQuotaBucket>>,
    force = false
  ): Promise<ReadonlyArray<AntigravityQuotaBucket>> {
    const now = this.nowFn()
    const expiredWindow = this.hasExpiredResetWindow(now)
    if (
      !force &&
      !expiredWindow &&
      this.cachedAtMs !== null &&
      now - this.cachedAtMs < this.ttlMs
    ) {
      return this.latestBuckets
    }

    // When `force === true` or an existing bucket's `resetsAtMs <= now`, supersede any stale
    // in-flight probe so forced/post-reset refreshes are never skipped (#48745).
    if (!force && !expiredWindow && this.inFlight !== null) {
      return this.inFlight.promise
    }

    this.generation += 1
    const gen = this.generation
    const promise = reader()
      .then((buckets) => {
        if (gen === this.generation) {
          if (buckets.length > 0) {
            this.latestBuckets = buckets
            this.cachedAtMs = this.nowFn()
          } else {
            // Do not cache empty/denied responses for 5 minutes (#48745)
            this.cachedAtMs = null
          }
        }
        return buckets.length > 0 ? buckets : this.latestBuckets
      })
      .finally(() => {
        if (this.inFlight?.generation === gen) {
          this.inFlight = null
        }
      })

    this.inFlight = { generation: gen, promise }
    return promise
  }

  /** Effectful quota refresh using Effect `Clock.currentTimeMillis` (#14519). */
  getOrRefreshEffect(
    reader: Effect.Effect<ReadonlyArray<AntigravityQuotaBucket>>,
    force = false
  ): Effect.Effect<ReadonlyArray<AntigravityQuotaBucket>> {
    const self = this
    return Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const expiredWindow = self.hasExpiredResetWindow(now)
      if (!force && !expiredWindow && self.cachedAtMs !== null && now - self.cachedAtMs < self.ttlMs) {
        return self.latestBuckets
      }
      self.generation += 1
      const gen = self.generation
      const buckets = yield* reader
      if (gen === self.generation) {
        if (buckets.length > 0) {
          self.latestBuckets = buckets
          self.cachedAtMs = yield* Clock.currentTimeMillis
        } else {
          self.cachedAtMs = null
        }
      }
      return buckets.length > 0 ? buckets : self.latestBuckets
    })
  }
}

export interface AntigravityQuotaCacheApi {
  readonly getOrRefresh: (
    reader: Effect.Effect<ReadonlyArray<AntigravityQuotaBucket>>,
    force?: boolean
  ) => Effect.Effect<ReadonlyArray<AntigravityQuotaBucket>>
  readonly latest: Effect.Effect<ReadonlyArray<AntigravityQuotaBucket>>
  readonly invalidate: Effect.Effect<void>
  readonly clear: Effect.Effect<void>
}

export class AntigravityQuotaCacheService extends Context.Service<
  AntigravityQuotaCacheService,
  AntigravityQuotaCacheApi
>()("@openagentsinc/agent/AntigravityQuotaCacheService") {}

/**
 * Effect `Cache.make` + `Semaphore`-backed quota cache honoring Effect `Clock` / `TestClock` (#14519).
 */
export const makeAntigravityQuotaCacheLayer = (opts?: {
  readonly ttlMs?: number | undefined
}): Layer.Layer<AntigravityQuotaCacheService> =>
  Layer.effect(
    AntigravityQuotaCacheService,
    Effect.gen(function*() {
      const ttlMs = Math.max(1_000, opts?.ttlMs ?? ANTIGRAVITY_QUOTA_TTL_MS)
      const latestRef = yield* Ref.make<ReadonlyArray<AntigravityQuotaBucket>>([])
      const mutex = yield* Semaphore.make(1)
      const cache = yield* Cache.make<string, ReadonlyArray<AntigravityQuotaBucket>>({
        capacity: 1,
        timeToLive: Duration.millis(ttlMs),
        lookup: () => Effect.succeed([] as ReadonlyArray<AntigravityQuotaBucket>)
      })
      const CACHE_KEY = "quota"

      const hasExpiredResetWindow = (
        buckets: ReadonlyArray<AntigravityQuotaBucket>,
        nowMs: number
      ): boolean =>
        buckets.some(
          (b) => b.resetsAtMs !== null && Number.isFinite(b.resetsAtMs) && b.resetsAtMs <= nowMs
        )

      return {
        latest: Ref.get(latestRef),
        invalidate: Cache.invalidate(cache, CACHE_KEY),
        clear: Effect.all([Cache.invalidateAll(cache), Ref.set(latestRef, [])], { discard: true }),
        getOrRefresh: (reader, force = false) =>
          mutex.withPermits(1)(
            Effect.gen(function*() {
              const nowMs = yield* Clock.currentTimeMillis
              const latest = yield* Ref.get(latestRef)
              const expiredWindow = hasExpiredResetWindow(latest, nowMs)
              if (!force && !expiredWindow) {
                const hit = yield* Cache.getOption(cache, CACHE_KEY)
                if (Option.isSome(hit) && hit.value.length > 0) {
                  return hit.value
                }
              }
              const fresh = yield* reader
              if (fresh.length > 0) {
                yield* Ref.set(latestRef, fresh)
                yield* Cache.set(cache, CACHE_KEY, fresh)
                return fresh
              }
              yield* Cache.invalidate(cache, CACHE_KEY)
              return latest
            })
          )
      }
    })
  )

export class AutoResumeAfterUsageLimitScheduler {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly scope: Scope.Closeable
  private readonly fibers: FiberMap.FiberMap<string, void, never>
  private readonly scheduledKeys = new Set<string>()

  constructor() {
    this.scope = this.runtime.runSync(Scope.make())
    this.fibers = this.runtime.runSync(
      FiberMap.make<string, void, never>().pipe(Scope.provide(this.scope))
    )
  }

  /** Effectful fiber-backed schedule honoring Effect `Clock` / `TestClock` (#14519). */
  scheduleEffect(opts: {
    readonly sessionKey: string
    readonly resetsAtMs: number
    readonly nowMs?: number | undefined
    readonly onResume: (prompt: string) => Effect.Effect<void>
  }): Effect.Effect<boolean, never, Scope.Scope> {
    const self = this
    return Effect.gen(function*() {
      yield* self.cancelEffect(opts.sessionKey)
      const now = opts.nowMs ?? (yield* Clock.currentTimeMillis)
      const delayMs = Math.max(50, opts.resetsAtMs - now)
      if (!Number.isFinite(delayMs) || delayMs > 8 * 24 * 60 * 60 * 1000) {
        return false
      }
      self.scheduledKeys.add(opts.sessionKey)
      const task = Effect.sleep(Duration.millis(delayMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            self.scheduledKeys.delete(opts.sessionKey)
          })
        ),
        Effect.andThen(opts.onResume(ANTIGRAVITY_AUTO_RESUME_PROMPT)),
        Effect.ignore
      )
      yield* FiberMap.run(self.fibers, opts.sessionKey, task)
      return true
    })
  }

  schedule(opts: {
    readonly sessionKey: string
    readonly resetsAtMs: number
    readonly nowMs?: number | undefined
    readonly onResume: (prompt: string) => Promise<void> | void
  }): boolean {
    this.cancel(opts.sessionKey)
    const now = opts.nowMs ?? Date.now()
    const delayMs = Math.max(50, opts.resetsAtMs - now)
    if (!Number.isFinite(delayMs) || delayMs > 8 * 24 * 60 * 60 * 1000) {
      return false
    }
    this.scheduledKeys.add(opts.sessionKey)
    const task = Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(
        Effect.sync(() => {
          this.scheduledKeys.delete(opts.sessionKey)
        })
      ),
      Effect.andThen(
        Effect.promise(() =>
          Promise.resolve(opts.onResume(ANTIGRAVITY_AUTO_RESUME_PROMPT)).catch(() => undefined)
        )
      ),
      Effect.ignore
    )
    this.runtime.runSync(FiberMap.run(this.fibers, opts.sessionKey, task))
    return true
  }

  hasScheduled(sessionKey: string): boolean {
    return this.scheduledKeys.has(sessionKey)
  }

  cancelEffect(sessionKey: string): Effect.Effect<void> {
    this.scheduledKeys.delete(sessionKey)
    return FiberMap.remove(this.fibers, sessionKey)
  }

  cancel(sessionKey: string): void {
    this.scheduledKeys.delete(sessionKey)
    this.runtime.runFork(FiberMap.remove(this.fibers, sessionKey))
  }

  disposeAllEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function*() {
      self.scheduledKeys.clear()
      yield* FiberMap.clear(self.fibers)
    })
  }

  disposeAll(): void {
    this.scheduledKeys.clear()
    this.runtime.runFork(FiberMap.clear(this.fibers))
  }
}

export class AutoResumeSchedulerService extends Context.Service<
  AutoResumeSchedulerService,
  AutoResumeAfterUsageLimitScheduler
>()("@openagentsinc/agent/AutoResumeSchedulerService") {
  static readonly layer: Layer.Layer<AutoResumeSchedulerService> = Layer.effect(
    AutoResumeSchedulerService,
    Effect.acquireRelease(
      Effect.sync(() => new AutoResumeAfterUsageLimitScheduler()),
      (scheduler) => scheduler.disposeAllEffect()
    )
  )
}
