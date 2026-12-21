/**
 * Allowlist validation and warn-once stderr diagnostics for `OPENAGENTS_API_ORIGIN`.
 *
 * Kept lightweight with zero heavy imports so cloud CLI fast-paths can warn on rejected
 * values without pulling auth/network modules (and so v0.2 `local-psionic` builds
 * tree-shake this module completely when `__PSIONIC_FEATURE_CLOUD__=false`).
 */
export const DEFAULT_OPENAGENTS_ORIGIN = "https://openagents.com" as const
export const STAGING_OPENAGENTS_ORIGIN = "https://staging.openagents.com" as const
export const ALLOWED_OPENAGENTS_ORIGINS_SUMMARY =
  "https://openagents.com, https://staging.openagents.com, http://127.0.0.1:*, http://localhost:*" as const

let warnedRejectedOrigins: Set<string> | undefined

export function isAllowedOpenAgentsOrigin(normalized: string): boolean {
  return (
    normalized === DEFAULT_OPENAGENTS_ORIGIN ||
    normalized === STAGING_OPENAGENTS_ORIGIN ||
    normalized.startsWith("http://127.0.0.1:") ||
    normalized.startsWith("http://localhost:")
  )
}

/**
 * Strips control characters, credentials, query strings, and fragments so rejected
 * env values cannot inject terminal escape sequences or leak secrets on stderr.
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

export function formatRejectedOpenAgentsOriginWarning(raw: string): string {
  const sanitized = sanitizeRejectedOriginForWarning(raw)
  return (
    `[psionic-code] Warning: ignoring rejected OPENAGENTS_API_ORIGIN="${sanitized}". ` +
    `Allowed values: ${ALLOWED_OPENAGENTS_ORIGINS_SUMMARY}. ` +
    `Falling back to ${DEFAULT_OPENAGENTS_ORIGIN}.\n`
  )
}

export function resolveOpenAgentsOrigin(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options?: { readonly writeStderr?: ((chunk: string) => void) | undefined }
): string {
  const raw = env["OPENAGENTS_API_ORIGIN"]?.trim().replace(/\/+$/, "")
  if (!raw) return DEFAULT_OPENAGENTS_ORIGIN
  if (isAllowedOpenAgentsOrigin(raw)) return raw
  if (options?.writeStderr) {
    options.writeStderr(formatRejectedOpenAgentsOriginWarning(raw))
  } else {
    warnedRejectedOrigins ??= new Set<string>()
    if (!warnedRejectedOrigins.has(raw)) {
      warnedRejectedOrigins.add(raw)
      process.stderr.write(formatRejectedOpenAgentsOriginWarning(raw))
    }
  }
  return DEFAULT_OPENAGENTS_ORIGIN
}

export function resetOpenAgentsOriginWarningsForTest(): void {
  warnedRejectedOrigins?.clear()
}
