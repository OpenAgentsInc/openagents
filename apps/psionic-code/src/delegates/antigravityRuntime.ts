/**
 * Layer 2 — Official Google Antigravity CLI Runtime Discovery, Safe Probes & Env Sanitization
 * (Psionic Code v0.3+ ONLY — strictly behind `#capabilities/delegates`, 0 bytes in v0.2).
 *
 * Preserves battle-tested production invariants:
 *   - Safe probes ALWAYS set `SSH_CONNECTION=1` and `AGY_CLI_DISABLE_AUTO_UPDATE=true`
 *     so macOS `open` never hijacks the user's Chrome window.
 *   - Strips all 19 ambient `STRIPPED_ANTIGRAVITY_ENV_KEYS` unless explicitly required by
 *     the configured `AntigravityAuthMode`.
 *   - Verifies semver >= 1.5.1 (recommended >= 1.5.22).
 *   - Never triggers browser OAuth implicitly during an agent turn.
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"

const execFileAsync = promisify(execFile)

export const MIN_ANTIGRAVITY_ACP_VERSION = "1.5.1" as const
export const RECOMMENDED_ANTIGRAVITY_ACP_VERSION = "1.5.22" as const
export const ANTIGRAVITY_PROBE_TIMEOUT_MS = 5_000
export const ANTIGRAVITY_QUOTA_CACHE_TTL_MS = 5 * 60 * 1000

export type AntigravityAuthMode =
  | "oauth_personal"
  | "oauth_business"
  | "vertex_adc"
  | "api_key"

export type AntigravityProfileMode = "shared" | "isolated"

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

export interface AntigravityRuntimeOptions {
  readonly binaryPath?: string | undefined
  readonly authMode?: AntigravityAuthMode | undefined
  readonly profileMode?: AntigravityProfileMode | undefined
  readonly apiKey?: string | undefined
  readonly gcpProject?: string | undefined
  readonly gcpLocation?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly execFileImpl?: typeof execFileAsync | undefined
}

export interface AntigravityBinaryResolution {
  readonly found: boolean
  readonly binaryPath: string | null
  readonly source: "custom" | "system" | null
}

export interface AntigravityProbeResult {
  readonly installed: boolean
  readonly binaryPath: string | null
  readonly detectedVersion: string | null
  readonly minVersionMet: boolean
  readonly authenticated: boolean
  readonly authSummary: string
  readonly ready: boolean
  readonly unavailableReason?: string | undefined
}

export function extractSemver(raw: string): string | null {
  const match = raw.match(/\b(\d+\.\d+\.\d+)\b/)
  return match ? match[1]! : null
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveAntigravityBinary(
  options: Pick<AntigravityRuntimeOptions, "binaryPath" | "homeDir" | "env"> = {}
): AntigravityBinaryResolution {
  const explicit = options.binaryPath?.trim()
  if (explicit && explicit.length > 0) {
    if (isExecutableFile(explicit)) {
      return { found: true, binaryPath: explicit, source: "custom" }
    }
    return { found: false, binaryPath: null, source: null }
  }

  const env = options.env ?? process.env
  const envOverride = env["PSIONIC_AGY_BINARY"]?.trim()
  if (envOverride && isExecutableFile(envOverride)) {
    return { found: true, binaryPath: envOverride, source: "custom" }
  }

  const home = options.homeDir ?? os.homedir()
  const fixedCandidates = [
    path.join(home, ".local", "bin", "agy"),
    path.join(home, ".local", "bin", "antigravity"),
    "/opt/homebrew/bin/agy",
    "/opt/homebrew/bin/antigravity",
    "/usr/local/bin/agy",
    "/usr/local/bin/antigravity"
  ]

  for (const candidate of fixedCandidates) {
    if (isExecutableFile(candidate)) {
      return { found: true, binaryPath: candidate, source: "system" }
    }
  }

  const pathVar = env["PATH"] ?? ""
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    for (const binName of ["agy", "antigravity"]) {
      const full = path.join(dir, binName)
      if (isExecutableFile(full)) {
        return { found: true, binaryPath: full, source: "system" }
      }
    }
  }

  return { found: false, binaryPath: null, source: null }
}

export function buildSanitizedAntigravityEnv(
  options: AntigravityRuntimeOptions = {}
): Record<string, string> {
  const baseEnv = options.env ?? process.env
  const authMode: AntigravityAuthMode = options.authMode ?? "oauth_personal"
  const profileMode: AntigravityProfileMode = options.profileMode ?? "shared"
  const home = options.homeDir ?? os.homedir()

  const out: Record<string, string> = {}
  const stripped = new Set<string>(STRIPPED_ANTIGRAVITY_ENV_KEYS)

  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue
    if (stripped.has(k)) continue
    out[k] = v
  }

  // Always enforce safe probe & non-interactive hygiene
  out["SSH_CONNECTION"] = "1"
  out["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
  out["GIT_TERMINAL_PROMPT"] = "0"

  if (profileMode === "isolated") {
    const isolatedDir = path.join(home, ".openagents", "psionic-code", "antigravity-profile")
    fs.mkdirSync(isolatedDir, { recursive: true, mode: 0o700 })
    out["GEMINI_CLI_HOME"] = isolatedDir
  }

  if (authMode === "api_key" && options.apiKey?.trim()) {
    out["GEMINI_API_KEY"] = options.apiKey.trim()
  } else if (authMode === "vertex_adc") {
    out["GOOGLE_GENAI_USE_VERTEXAI"] = "true"
    out["AGY_ADC_AUTH"] = "true"
    if (options.gcpProject?.trim()) {
      out["GOOGLE_CLOUD_PROJECT"] = options.gcpProject.trim()
    }
    if (options.gcpLocation?.trim()) {
      out["GOOGLE_CLOUD_LOCATION"] = options.gcpLocation.trim()
    }
  }

  return out
}

function inspectLocalAntigravityAuth(
  options: AntigravityRuntimeOptions
): { readonly authenticated: boolean; readonly summary: string } {
  const authMode: AntigravityAuthMode = options.authMode ?? "oauth_personal"
  if (authMode === "api_key") {
    const hasKey = Boolean(options.apiKey?.trim())
    return {
      authenticated: hasKey,
      summary: hasKey ? "Antigravity API key configured" : "Antigravity API key missing"
    }
  }
  if (authMode === "vertex_adc") {
    const home = options.homeDir ?? os.homedir()
    const adcPath = path.join(home, ".config", "gcloud", "application_default_credentials.json")
    const hasAdc = fs.existsSync(adcPath)
    return {
      authenticated: hasAdc,
      summary: hasAdc
        ? `Vertex ADC${options.gcpProject ? ` (${options.gcpProject})` : ""}`
        : "Vertex ADC not logged in (run `gcloud auth application-default login`)"
    }
  }

  const home = options.homeDir ?? os.homedir()
  const geminiDir =
    options.profileMode === "isolated"
      ? path.join(home, ".openagents", "psionic-code", "antigravity-profile", ".gemini")
      : path.join(home, ".gemini")

  const tokenPath = path.join(geminiDir, "antigravity-acp", "acp_token.json")
  const settingsPath = path.join(geminiDir, "antigravity-acp", "settings.json")

  let authType = ""
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        readonly auth?: { readonly type?: unknown }
      }
      if (typeof parsed.auth?.type === "string") {
        authType = parsed.auth.type.trim()
      }
    } catch {
      // ignore malformed settings
    }
  }

  const hasToken = fs.existsSync(tokenPath)
  const authenticated = hasToken || (authType.length > 0 && authType.toLowerCase() !== "none")
  return {
    authenticated,
    summary: authenticated
      ? authType
        ? `Antigravity OAuth (${authType})`
        : "Antigravity CLI session"
      : "Antigravity CLI is not signed in. Run `agy login` to authenticate."
  }
}

export function probeAntigravityRuntime(
  options: AntigravityRuntimeOptions = {}
): Effect.Effect<AntigravityProbeResult> {
  return Effect.promise(async () => {
    const resolution = resolveAntigravityBinary(options)
    if (!resolution.found || !resolution.binaryPath) {
      return {
        installed: false,
        binaryPath: null,
        detectedVersion: null,
        minVersionMet: false,
        authenticated: false,
        authSummary: "Not installed",
        ready: false,
        unavailableReason:
          "Google Antigravity CLI (`agy`) not found on PATH. Install `agy >= 1.5.1` and run `agy login`, or use `psionic-cloud` Neon with OpenAgents credits."
      }
    }

    const execImpl = options.execFileImpl ?? execFileAsync
    const env = buildSanitizedAntigravityEnv(options)
    let detectedVersion: string | null = null
    try {
      const { stdout, stderr } = await execImpl(resolution.binaryPath, ["--version"], {
        timeout: ANTIGRAVITY_PROBE_TIMEOUT_MS,
        env
      })
      detectedVersion = extractSemver(`${stdout ?? ""}\n${stderr ?? ""}`)
    } catch (err) {
      return {
        installed: true,
        binaryPath: resolution.binaryPath,
        detectedVersion: null,
        minVersionMet: false,
        authenticated: false,
        authSummary: "Version probe failed",
        ready: false,
        unavailableReason: `Failed to probe '${resolution.binaryPath} --version': ${err instanceof Error ? err.message : String(err)}`
      }
    }

    const minVersionMet =
      detectedVersion !== null && compareSemver(detectedVersion, MIN_ANTIGRAVITY_ACP_VERSION) >= 0
    if (!minVersionMet) {
      return {
        installed: true,
        binaryPath: resolution.binaryPath,
        detectedVersion,
        minVersionMet: false,
        authenticated: false,
        authSummary: `Version ${detectedVersion ?? "unknown"} < ${MIN_ANTIGRAVITY_ACP_VERSION}`,
        ready: false,
        unavailableReason: `Antigravity CLI ${detectedVersion ?? "unknown"} is older than required minimum ${MIN_ANTIGRAVITY_ACP_VERSION} (recommended ${RECOMMENDED_ANTIGRAVITY_ACP_VERSION}).`
      }
    }

    const auth = inspectLocalAntigravityAuth(options)
    if (!auth.authenticated) {
      return {
        installed: true,
        binaryPath: resolution.binaryPath,
        detectedVersion,
        minVersionMet: true,
        authenticated: false,
        authSummary: auth.summary,
        ready: false,
        unavailableReason: auth.summary
      }
    }

    return {
      installed: true,
      binaryPath: resolution.binaryPath,
      detectedVersion,
      minVersionMet: true,
      authenticated: true,
      authSummary: auth.summary,
      ready: true
    }
  })
}

export function formatAntigravitySetupReport(probe: AntigravityProbeResult): string {
  const lines = [
    "Google Antigravity Harness (`antigravity-acp`) Diagnostics:",
    `  Binary:        ${probe.binaryPath ?? "(not found)"}`,
    `  Version:       ${probe.detectedVersion ?? "(unknown)"}${probe.minVersionMet ? " (OK)" : ` (requires >= ${MIN_ANTIGRAVITY_ACP_VERSION})`}`,
    `  Auth:          ${probe.authSummary}`,
    `  Status:        ${probe.ready ? "READY" : "NOT READY"}`
  ]
  if (!probe.ready && probe.unavailableReason) {
    lines.push("", `Next step: ${probe.unavailableReason}`)
  } else {
    lines.push(
      "",
      'Enable via: /delegation prefer antigravity-acp  (or tell the agent "use Antigravity for hard tasks")'
    )
  }
  return lines.join("\n")
}
