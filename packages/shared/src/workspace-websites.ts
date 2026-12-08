/**
 * Shared types, `#authority` policy mirror (`runtime/cloud/workspace-website-policy.coax`),
 * longest-prefix route matcher, and unbypassable public leak scanner for Foundation 8 (#14495).
 */

export type WebsiteAccessMode = "authenticated" | "access_code" | "public"
export type WebsiteRouteTargetKind = "static" | "function" | "machine_file"
export type WebsiteAccessDecision =
  | "allow"
  | "deny_auth"
  | "deny_code"
  | "block_leak"
  | "bad_mode"

export const WEBSITE_MAX_INLINE_BYTES = 2_097_152
export const WEBSITE_MAX_ROUTES = 64

export const isValidWebsiteSlug = (slug: string): boolean => {
  if (slug.length < 2 || slug.length > 48) return false
  return /^[a-z][a-z0-9-]*[a-z0-9]$/.test(slug)
}

export const isValidWebsiteRoutePrefix = (prefix: string): boolean => {
  if (prefix.length < 1 || prefix.length > 128) return false
  if (!prefix.startsWith("/")) return false
  if (prefix.length > 1 && prefix.endsWith("/")) return false
  for (let i = 0; i < prefix.length; i += 1) {
    const code = prefix.charCodeAt(i)
    const ch = prefix[i]!
    if (code <= 32 || ch === "?" || ch === "#" || ch === "\\") return false
    if (i + 1 < prefix.length && ch === "." && prefix[i + 1] === ".") return false
  }
  return true
}

export const admitWebsiteAccess = (params: {
  readonly accessMode: string
  readonly hasWorkspaceAuth: boolean
  readonly accessCodeValid: boolean
  readonly leakScanClean: boolean
}): WebsiteAccessDecision => {
  if (params.accessMode === "authenticated") {
    return params.hasWorkspaceAuth ? "allow" : "deny_auth"
  }
  if (params.accessMode === "access_code") {
    return params.hasWorkspaceAuth || params.accessCodeValid ? "allow" : "deny_code"
  }
  if (params.accessMode === "public") {
    return params.leakScanClean ? "allow" : "block_leak"
  }
  return "bad_mode"
}

export const isWebsitePublicNoindexRequired = (
  accessMode: WebsiteAccessMode,
  explicitAllowIndexing: boolean
): boolean => {
  if (accessMode !== "public") return true
  return !explicitAllowIndexing
}

export const isWebsitePayloadWithinBounds = (
  payloadBytes: number,
  routeCount: number
): boolean =>
  Number.isInteger(payloadBytes) &&
  payloadBytes >= 0 &&
  payloadBytes <= WEBSITE_MAX_INLINE_BYTES &&
  Number.isInteger(routeCount) &&
  routeCount >= 1 &&
  routeCount <= WEBSITE_MAX_ROUTES

export interface WebsiteLeakFinding {
  readonly rule: string
  readonly redacted_match: string
}

export interface WebsiteLeakScanResult {
  readonly clean: boolean
  readonly findings: ReadonlyArray<WebsiteLeakFinding>
}

const LEAK_RULES: ReadonlyArray<{ readonly rule: string; readonly pattern: RegExp }> = [
  { rule: "secret_api_key", pattern: /\bsk-[A-Za-z0-9_-]{12,}\b/g },
  { rule: "github_token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,})\b/g },
  { rule: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { rule: "collaborator_credential", pattern: /\boa_collab1\.[A-Za-z0-9._-]{8,}\b/g },
  { rule: "webhook_or_cloud_secret", pattern: /\b(?:whsec_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g },
  { rule: "pem_private_key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { rule: "bearer_header", pattern: /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  { rule: "internal_workspace_id", pattern: /\b(?:acct|ses|fnrun|salvage)_[A-Za-z0-9_-]{6,}\b/g }
]

const redactTokenSample = (raw: string): string => {
  if (raw.length <= 8) return "[REDACTED]"
  return `${raw.slice(0, 6)}...[REDACTED]`
}

export const lintPublicWebsitePayload = (text: string): WebsiteLeakScanResult => {
  const findings: Array<WebsiteLeakFinding> = []
  for (const { rule, pattern } of LEAK_RULES) {
    pattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      findings.push({
        rule,
        redacted_match: redactTokenSample(match[0])
      })
      if (findings.length >= 20) break
    }
    if (findings.length >= 20) break
  }
  return {
    clean: findings.length === 0,
    findings
  }
}

export const normalizeRequestSubpath = (rawSubpath: string): string => {
  const clean = (rawSubpath.split("?")[0] ?? "/").trim()
  if (!clean || clean === "/") return "/"
  const withSlash = clean.startsWith("/") ? clean : `/${clean}`
  const trimmed = withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : "/"
  return trimmed || "/"
}

export const matchWebsiteRouteByPrefix = <T extends { readonly path_prefix: string }>(
  routes: ReadonlyArray<T>,
  rawSubpath: string
): { readonly route: T; readonly remainderPath: string } | undefined => {
  const subpath = normalizeRequestSubpath(rawSubpath)
  let best: T | undefined
  for (const candidate of routes) {
    const pfx = candidate.path_prefix
    const matches =
      pfx === "/" || subpath === pfx || subpath.startsWith(`${pfx}/`)
    if (!matches) continue
    if (!best || pfx.length > best.path_prefix.length) {
      best = candidate
    }
  }
  if (!best) return undefined
  const remainder =
    best.path_prefix === "/"
      ? subpath.slice(1)
      : subpath === best.path_prefix
        ? ""
        : subpath.slice(best.path_prefix.length + 1)
  return { route: best, remainderPath: remainder }
}
