/**
 * Canonical OpenAgents Cloud origin resolution & strict HTTPS inference-host allowlist (`#15120`).
 *
 * Kept lightweight with zero heavy imports so CLI fast-paths and cloud capability
 * adapters can validate origins fail-closed before sending any `oa_at_*` / `oa_rt_*`
 * bearer credentials.
 */
export const DEFAULT_OPENAGENTS_ORIGIN = "https://openagents.com" as const
export const STAGING_OPENAGENTS_ORIGIN = "https://staging.openagents.com" as const
export const ALLOWED_OPENAGENTS_ORIGINS_SUMMARY =
  "https://openagents.com, https://staging.openagents.com, http://127.0.0.1:*, http://localhost:*" as const

export const ALLOWED_HTTPS_OPENAGENTS_HOSTS: readonly string[] = [
  "openagents.com",
  "staging.openagents.com"
] as const

export type ValidatedOpenAgentsOriginResult =
  | {
      readonly ok: true
      readonly origin: string
      readonly baseUrl: string
    }
  | {
      readonly ok: false
      readonly code: "invalid_origin_url" | "insecure_http_origin" | "untrusted_inference_host"
      readonly message: string
    }

let warnedRejectedOrigins: Set<string> | undefined

function parseValidPort(portStr: string): boolean {
  if (!/^\d+$/.test(portStr)) return false
  const num = Number(portStr)
  return Number.isInteger(num) && num >= 1 && num <= 65_535
}

export function isLoopbackDevOrigin(normalized: string): boolean {
  const clean = normalized.trim().replace(/\/+$/, "")
  let parsed: URL
  try {
    parsed = new URL(clean)
  } catch {
    return false
  }
  if (parsed.protocol !== "http:") return false
  if (parsed.username !== "" || parsed.password !== "") return false
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") return false
  if (!parseValidPort(parsed.port)) return false
  const host = parsed.hostname.toLowerCase()
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
}

export function isAllowedOpenAgentsOrigin(normalized: string): boolean {
  const clean = normalized.trim().replace(/\/+$/, "")
  if (clean === DEFAULT_OPENAGENTS_ORIGIN || clean === STAGING_OPENAGENTS_ORIGIN) {
    return true
  }
  return isLoopbackDevOrigin(clean)
}

/**
 * Strips control characters, credentials, query strings, and fragments so rejected
 * origins cannot inject terminal escape sequences or leak secrets on stderr/logs.
 */
export function sanitizeRejectedOriginForWarning(raw: string): string {
  const noCtrl = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim()
  let display = noCtrl
  try {
    const parsed = new URL(noCtrl)
    const cleanPath = parsed.pathname === "/" ? "" : parsed.pathname
    display = `${parsed.protocol}//${parsed.host}${cleanPath}`
  } catch {
    display = noCtrl.split(/[?#]/, 1)[0] ?? noCtrl
  }
  return display.length > 120 ? `${display.slice(0, 117)}...` : display
}

export function formatRejectedOpenAgentsOriginWarning(
  raw: string,
  envVarName: "OPENAGENTS_API_ORIGIN" | "OPENAGENTS_ORIGIN" = "OPENAGENTS_API_ORIGIN"
): string {
  const sanitized = sanitizeRejectedOriginForWarning(raw)
  return (
    `[psionic-code] Warning: ignoring rejected ${envVarName}="${sanitized}". ` +
    `Allowed values: ${ALLOWED_OPENAGENTS_ORIGINS_SUMMARY}. ` +
    `Falling back to ${DEFAULT_OPENAGENTS_ORIGIN}.\n`
  )
}

function readExplicitLoopbackOriginOptIn(
  env: Readonly<Record<string, string | undefined>> | undefined
): string | undefined {
  if (!env) return undefined
  const raw = (env["OPENAGENTS_API_ORIGIN"] ?? env["OPENAGENTS_ORIGIN"])?.trim().replace(/\/+$/, "")
  if (!raw) return undefined
  return isLoopbackDevOrigin(raw) ? raw.toLowerCase() : undefined
}

/**
 * Fail-closed validator for any login, refresh, device-code, or inference base URL.
 *
 * - Accepts `https://openagents.com` and `https://staging.openagents.com` (port 443 / default).
 * - Accepts `http://127.0.0.1:<port>` / `http://localhost:<port>` / `http://[::1]:<port>`
 *   ONLY when `OPENAGENTS_API_ORIGIN` or `OPENAGENTS_ORIGIN` explicitly opts into that origin.
 * - Rejects `http://` non-loopback, unopted-in loopback redirects, embedded credentials,
 *   and any non-allowlisted hostname before sending `oa_at_*` tokens.
 */
export function validateOpenAgentsInferenceOrigin(
  candidateUrlOrOrigin: string,
  env?: Readonly<Record<string, string | undefined>> | undefined
): ValidatedOpenAgentsOriginResult {
  const trimmed = candidateUrlOrOrigin.trim()
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: "invalid_origin_url",
      message: "Inference origin URL cannot be empty."
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      ok: false,
      code: "invalid_origin_url",
      message: `Malformed inference origin URL "${sanitizeRejectedOriginForWarning(trimmed)}".`
    }
  }

  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
    return {
      ok: false,
      code: "invalid_origin_url",
      message: `Inference origin "${sanitizeRejectedOriginForWarning(trimmed)}" must not include credentials, query parameters, or fragments.`
    }
  }

  const hostLower = parsed.hostname.toLowerCase()
  const cleanPathname = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")

  if (parsed.protocol === "https:") {
    if (parsed.port !== "" && parsed.port !== "443") {
      return {
        ok: false,
        code: "untrusted_inference_host",
        message: `Rejected non-standard HTTPS port on "${sanitizeRejectedOriginForWarning(trimmed)}".`
      }
    }
    if (!ALLOWED_HTTPS_OPENAGENTS_HOSTS.includes(hostLower)) {
      return {
        ok: false,
        code: "untrusted_inference_host",
        message: `Rejected untrusted inference host "${hostLower}". Allowed HTTPS hosts: openagents.com, staging.openagents.com.`
      }
    }
    const origin = `https://${hostLower}`
    return {
      ok: true,
      origin,
      baseUrl: `${origin}${cleanPathname}`
    }
  }

  if (parsed.protocol === "http:") {
    const candidateOrigin = `http://${parsed.host.toLowerCase()}`
    if (!isLoopbackDevOrigin(candidateOrigin)) {
      return {
        ok: false,
        code: "insecure_http_origin",
        message: `Rejected insecure plain-HTTP inference origin "${sanitizeRejectedOriginForWarning(trimmed)}". HTTPS is required.`
      }
    }
    const explicitLoopback = readExplicitLoopbackOriginOptIn(env)
    if (!explicitLoopback || explicitLoopback !== candidateOrigin) {
      return {
        ok: false,
        code: "insecure_http_origin",
        message: `Rejected loopback HTTP origin "${candidateOrigin}" without matching OPENAGENTS_API_ORIGIN / OPENAGENTS_ORIGIN opt-in.`
      }
    }
    return {
      ok: true,
      origin: candidateOrigin,
      baseUrl: `${candidateOrigin}${cleanPathname}`
    }
  }

  return {
    ok: false,
    code: "invalid_origin_url",
    message: `Unsupported inference protocol "${parsed.protocol}" in "${sanitizeRejectedOriginForWarning(trimmed)}".`
  }
}

export function resolveOpenAgentsOrigin(
  env?: Readonly<Record<string, string | undefined>> | undefined,
  options?: { readonly writeStderr?: ((chunk: string) => void) | undefined }
): string {
  const effectiveEnv = env ?? (typeof process === "object" ? process.env : {})
  const apiOriginRaw = effectiveEnv["OPENAGENTS_API_ORIGIN"]?.trim().replace(/\/+$/, "")
  const fallbackOriginRaw = effectiveEnv["OPENAGENTS_ORIGIN"]?.trim().replace(/\/+$/, "")
  const raw = apiOriginRaw || fallbackOriginRaw
  const envVarName = apiOriginRaw ? "OPENAGENTS_API_ORIGIN" : "OPENAGENTS_ORIGIN"
  if (!raw) return DEFAULT_OPENAGENTS_ORIGIN
  if (isAllowedOpenAgentsOrigin(raw)) return raw
  const warning = formatRejectedOpenAgentsOriginWarning(raw, envVarName)
  if (options?.writeStderr) {
    options.writeStderr(warning)
  } else {
    warnedRejectedOrigins ??= new Set<string>()
    if (!warnedRejectedOrigins.has(raw)) {
      warnedRejectedOrigins.add(raw)
      if (typeof process === "object" && process.stderr) {
        process.stderr.write(warning)
      }
    }
  }
  return DEFAULT_OPENAGENTS_ORIGIN
}

export function resetOpenAgentsOriginWarningsForTest(): void {
  warnedRejectedOrigins?.clear()
}
