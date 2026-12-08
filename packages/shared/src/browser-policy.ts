/**
 * Shared Human-Supremacy Browser Policy & Authenticated Browser Session Vault Contracts (#50 / ADE-2).
 *
 * IMPORTANT: Strictly zero `effect` imports! Runs natively under Node 24
 * `--experimental-strip-types` (shared across `src/sandbox/preview-manager.ts`,
 * Desktop `oa_browser_host`, Vercel control-plane routes, and browser clients).
 *
 * Security invariants (mirroring `docs/browser/desktop-browser-pane-spec.md`):
 *  1. Loopback dev-server preview remains 100% separate and loopback-only (`src/shared/preview.ts`).
 *     Authenticated external browsing uses an explicit isolated mode (`mode: "authenticated_external"`).
 *  2. External browser sessions permit ONLY explicit user-granted `https://` public origins.
 *     Loopback (`127.0.0.1`, `localhost`, `::1`), RFC1918 private IPs, IPv6 ULA (`fc00::/7`),
 *     cloud metadata (`169.254.169.254`, `metadata.google.internal`), embedded credentials, and
 *     dangerous schemes (`http://`, `file://`, `chrome://`, `javascript:`, `data:`, `blob:`)
 *     are strictly blocked.
 *  3. Zero password capture: `BrowserSessionRecord` carries strictly non-secret metadata.
 *     Passwords are NEVER requested, stored, or emitted in transcripts, logs, or vault DTOs.
 *  4. Human Supremacy & Mandatory Approval Gate: every state-changing action (`click_submit`,
 *     `type_sensitive`, `fill_form`, `form_submit`, `submit`, `http_mutation`, `mutate`, `send`,
 *     `delete`, `purchase`, `download`, `upload`, `oauth_consent`, `cross_origin_nav`) classifies
 *     as `"write"` and MUST pause for explicit human approval (`ApprovalCard`) before executing.
 */

import { DEFAULT_BLOCKED_PREVIEW_PORTS } from "./preview.ts"
import { validateProviderBaseUrl } from "./provider-security.ts"

// ---- Session Metadata & Storage Types (Strictly Non-Secret Public DTOs) ----

export const BROWSER_SESSION_STATUSES = [
  "awaiting_signin",
  "active",
  "revoked",
  "expired"
] as const
export type BrowserSessionStatus = (typeof BROWSER_SESSION_STATUSES)[number]

export const BROWSER_STORAGE_MODES = [
  "encrypted_vault",
  "ephemeral",
  "desktop_profile"
] as const
export type BrowserStorageMode = (typeof BROWSER_STORAGE_MODES)[number]

export const BROWSER_HOST_KINDS = ["cloud_cdp", "desktop_host"] as const
export type BrowserHostKind = (typeof BROWSER_HOST_KINDS)[number]

export interface BrowserSessionOriginGrant {
  readonly origin: string
  readonly grantedAtMs: number
  readonly grantedBy: string
  readonly allowSubdomains?: boolean | undefined
  readonly note?: string | undefined
}

/**
 * Strictly non-secret metadata record for an Authenticated Browser Session.
 * NEVER contains cookies, storage values, passwords, tokens, or ciphertext.
 */
export interface BrowserSessionRecord {
  readonly sessionId: string
  readonly accountId: string
  readonly origin: string
  readonly label: string
  readonly status: BrowserSessionStatus
  readonly storageMode: BrowserStorageMode
  readonly hostKind: BrowserHostKind
  readonly lastUsedAtMs: number
  readonly createdAtMs: number
  readonly expiresAtMs: number | null
  readonly cookieCount: number
  readonly grantedOrigins?: ReadonlyArray<string> | undefined
  readonly previewSessionId?: string | undefined
}

export interface BrowserSessionsListResponse {
  readonly sessions: ReadonlyArray<BrowserSessionRecord>
  readonly policy: {
    readonly managed: boolean
    readonly allowExternalBrowserSessions: boolean
    readonly allowedBrowserOrigins: ReadonlyArray<string> | null
  }
  readonly checkedAtMs: number
}

export const EMPTY_BROWSER_SESSIONS_LIST_RESPONSE: BrowserSessionsListResponse = {
  sessions: [],
  policy: {
    managed: false,
    allowExternalBrowserSessions: true,
    allowedBrowserOrigins: null
  },
  checkedAtMs: 0
}

// ---- Encrypted Vault Payload Types (Server/CDP Internal Only — Never Returned in Public DTOs) ----

export interface BrowserSessionCookie {
  readonly name: string
  readonly value: string
  readonly domain: string
  readonly path: string
  readonly secure?: boolean | undefined
  readonly httpOnly?: boolean | undefined
  readonly sameSite?: "Strict" | "Lax" | "None" | undefined
  readonly expires?: number | undefined
}

export interface BrowserSessionStorageSnapshot {
  readonly version: 1
  readonly origin: string
  readonly cookies: ReadonlyArray<BrowserSessionCookie>
  readonly localStorage?: Readonly<Record<string, string>> | undefined
  readonly capturedAtMs: number
}

// ---- External Browser URL & Origin SSRF / Policy Guard ----

export interface ExternalBrowserPolicyOptions {
  readonly allowExternalBrowserSessions?: boolean | undefined
  readonly allowedBrowserOrigins?: ReadonlyArray<string> | null | undefined
  readonly organization?: string | null | undefined
  /**
   * Explicit non-production test/dev opt-in allowing exact `https://127.0.0.1:<port>` or
   * `https://localhost:<port>` origins for local TLS fixture servers. Strictly disabled by default.
   */
  readonly allowLoopbackHttpsForTest?: boolean | undefined
}

export type ExternalBrowserUrlErrorCode =
  | "invalid_url"
  | "scheme_blocked"
  | "credentials_blocked"
  | "ssrf_blocked"
  | "port_blocked"
  | "policy_blocked"
  | "origin_not_granted"

export type ExternalBrowserOriginResult =
  | {
      readonly ok: true
      readonly url: string
      readonly origin: string
      readonly hostname: string
      readonly port: number
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: ExternalBrowserUrlErrorCode
      readonly error: string
    }

const BROWSER_URL_MAX_LENGTH = 2048
const CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/

const BLOCKED_BROWSER_SCHEMES: ReadonlySet<string> = new Set([
  "http:",
  "file:",
  "chrome:",
  "chrome-extension:",
  "chrome-untrusted:",
  "edge:",
  "about:",
  "javascript:",
  "vbscript:",
  "data:",
  "blob:",
  "ftp:",
  "ftps:",
  "gopher:",
  "ws:",
  "wss:",
  "mailto:",
  "tel:",
  "sms:",
  "ssh:",
  "view-source:",
  "filesystem:"
])

const effectiveHttpsPort = (parsed: URL): number => {
  if (parsed.port.length > 0) {
    const n = Number.parseInt(parsed.port, 10)
    return Number.isInteger(n) ? n : -1
  }
  return 443
}

/**
 * Validates and normalizes an external `https://` URL for Authenticated Browser Sessions.
 *
 * Strictly enforces:
 *  - `https://` scheme ONLY (rejects `http://`, `file://`, `chrome://`, `javascript:`, `data:`, `blob:`, etc.)
 *  - Zero embedded credentials (`user:pass@host`)
 *  - Zero loopback (`127.0.0.1`, `localhost`, `::1`), RFC1918 private IPs (`10.0.0.0/8`,
 *    `172.16.0.0/12`, `192.168.0.0/16`), CGNAT (`100.64.0.0/10`), IPv6 ULA (`fc00::/7`),
 *    link-local (`fe80::/10`), cloud metadata (`169.254.169.254`, `metadata.google.internal`),
 *    IPv4-mapped IPv6 (`::ffff:127.0.0.1`), or obfuscated numeric/octal/hex IP literals
 *  - Zero control-plane / infrastructure ports
 */
export const normalizeExternalBrowserOrigin = (
  rawUrl: string,
  policy?: ExternalBrowserPolicyOptions | null | undefined
): ExternalBrowserOriginResult => {
  if (typeof rawUrl !== "string") {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Browser URL must be a string."
    }
  }

  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || trimmed.length > BROWSER_URL_MAX_LENGTH || CONTROL_OR_SPACE_RE.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Browser URL must be a valid public https:// URL without control characters or spaces."
    }
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed)
  if (!schemeMatch) {
    return {
      ok: false,
      status: 400,
      code: "scheme_blocked",
      error: "External browser URL must include an explicit https:// scheme."
    }
  }
  const proto = `${schemeMatch[1]!.toLowerCase()}:`
  if (BLOCKED_BROWSER_SCHEMES.has(proto) || proto !== "https:") {
    return {
      ok: false,
      status: 403,
      code: "scheme_blocked",
      error: `Protocol "${proto}" is blocked in Authenticated Browser Sessions. Only explicit https:// origins are permitted.`
    }
  }

  // Reject embedded credentials and obfuscated numeric/hex/octal host literals before URL normalization.
  const rawAuthMatch = /^https:\/\/([^/?#]+)/i.exec(trimmed)
  if (!rawAuthMatch || !rawAuthMatch[1]) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Browser URL must include a valid https:// host."
    }
  }
  const rawAuth = rawAuthMatch[1]
  if (rawAuth.includes("@")) {
    return {
      ok: false,
      status: 403,
      code: "credentials_blocked",
      error: "Embedded credentials in browser URLs are strictly forbidden."
    }
  }
  const rawHostOnly = rawAuth.startsWith("[")
    ? rawAuth.slice(0, rawAuth.indexOf("]") + 1)
    : rawAuth.replace(/:\d+$/, "")
  if (
    /^0x[0-9a-f]+$/i.test(rawHostOnly) ||
    /^\d+$/.test(rawHostOnly) ||
    /^0[0-7]+\./.test(rawHostOnly)
  ) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: "Obfuscated or numeric IP literals are blocked by browser SSRF policy."
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Invalid external browser URL syntax."
    }
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      status: 403,
      code: "scheme_blocked",
      error: `Protocol "${parsed.protocol}" is blocked. Only https:// is permitted.`
    }
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return {
      ok: false,
      status: 403,
      code: "credentials_blocked",
      error: "Embedded credentials in browser URLs are strictly forbidden."
    }
  }

  // Reuse the battle-tested SSRF validator from provider-security.ts on the origin.
  const isAllowedLoopbackTlsFixture =
    policy?.allowLoopbackHttpsForTest === true &&
    parsed.protocol === "https:" &&
    (parsed.hostname.toLowerCase() === "127.0.0.1" || parsed.hostname.toLowerCase() === "localhost")
  if (!isAllowedLoopbackTlsFixture) {
    const ssrfCheck = validateProviderBaseUrl(parsed.origin)
    if (!ssrfCheck.ok) {
      return {
        ok: false,
        status: 403,
        code: "ssrf_blocked",
        error: `Blocked target "${parsed.hostname}" by external browser SSRF policy (loopback, private RFC1918, IPv6 ULA, and cloud metadata addresses are forbidden).`
      }
    }
  }

  const port = effectiveHttpsPort(parsed)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Invalid port in browser URL."
    }
  }
  if (DEFAULT_BLOCKED_PREVIEW_PORTS.has(port)) {
    return {
      ok: false,
      status: 403,
      code: "port_blocked",
      error: `Port ${port} is reserved for infrastructure/control-plane services and cannot be targeted.`
    }
  }

  return {
    ok: true,
    url: parsed.href,
    origin: parsed.origin.toLowerCase(),
    hostname: parsed.hostname.toLowerCase(),
    port
  }
}

/**
 * Matches a normalized `https://host[:port]` origin against a policy/grant pattern.
 * Supports:
 *  - `"*"` (wildcard for enterprise allowlists only)
 *  - Full origin: `"https://notion.so"` or `"https://app.example.com:8443"`
 *  - Bare hostname: `"notion.so"` (matches `https://notion.so`)
 *  - Wildcard subdomain: `"*.notion.so"` or `"https://*.notion.so"` (matches `https://app.notion.so`, NOT `https://evil-notion.so`)
 */
export const matchesBrowserOriginPattern = (
  normalizedOrigin: string,
  rawPattern: string,
  opts?: { readonly allowWildcardAll?: boolean | undefined }
): boolean => {
  const pattern = rawPattern.trim().toLowerCase()
  if (pattern.length === 0) return false
  if (pattern === "*") return opts?.allowWildcardAll === true

  let originUrl: URL
  try {
    originUrl = new URL(normalizedOrigin)
  } catch {
    return false
  }
  const targetOrigin = originUrl.origin.toLowerCase()
  const targetHost = originUrl.hostname.toLowerCase()

  if (pattern.startsWith("https://*.")) {
    const suffix = pattern.slice("https://*.".length).replace(/\/+$/, "")
    return suffix.length > 0 && targetHost.endsWith(`.${suffix}`)
  }
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2).replace(/\/+$/, "")
    return suffix.length > 0 && targetHost.endsWith(`.${suffix}`)
  }
  if (pattern.startsWith("https://")) {
    try {
      const pUrl = new URL(pattern)
      return pUrl.origin.toLowerCase() === targetOrigin
    } catch {
      return false
    }
  }
  // Bare host[:port]
  if (!pattern.includes("://") && !pattern.includes("/")) {
    try {
      const pUrl = new URL(`https://${pattern}`)
      return pUrl.origin.toLowerCase() === targetOrigin
    } catch {
      return false
    }
  }
  return false
}

export const isBrowserOriginAllowedByManagedPolicy = (
  origin: string,
  policy: ExternalBrowserPolicyOptions | null | undefined
): { readonly allowed: true } | { readonly allowed: false; readonly reason: string } => {
  if (!policy) return { allowed: true }
  const orgLabel = policy.organization?.trim() || "organization"

  if (policy.allowExternalBrowserSessions === false) {
    return {
      allowed: false,
      reason: `Authenticated external browser sessions are disabled by ${orgLabel} policy.`
    }
  }

  const allowlist = policy.allowedBrowserOrigins
  if (allowlist !== undefined && allowlist !== null) {
    if (allowlist.length === 0) {
      return {
        allowed: false,
        reason: `No external browser origins are allowed by ${orgLabel} policy.`
      }
    }
    const matched = allowlist.some((entry) =>
      matchesBrowserOriginPattern(origin, entry, { allowWildcardAll: true })
    )
    if (!matched) {
      return {
        allowed: false,
        reason: `Origin "${origin}" is not in ${orgLabel}'s allowedBrowserOrigins policy.`
      }
    }
  }

  return { allowed: true }
}

const isOriginInGrantedList = (
  normalizedOrigin: string,
  grantedOrigins: ReadonlyArray<string | BrowserSessionOriginGrant>,
  policy?: ExternalBrowserPolicyOptions | null | undefined
): boolean => {
  let targetHost: string
  try {
    targetHost = new URL(normalizedOrigin).hostname.toLowerCase()
  } catch {
    return false
  }

  for (const grant of grantedOrigins) {
    if (typeof grant === "string") {
      if (matchesBrowserOriginPattern(normalizedOrigin, grant, { allowWildcardAll: false })) {
        return true
      }
      continue
    }
    const normGrant = normalizeExternalBrowserOrigin(grant.origin, policy)
    if (!normGrant.ok) continue
    if (normGrant.origin === normalizedOrigin) return true
    if (grant.allowSubdomains === true && targetHost.endsWith(`.${normGrant.hostname}`)) {
      return true
    }
  }
  return false
}

/**
 * Full policy + SSRF + explicit origin-grant validator for external authenticated browsing.
 *
 * Rejects:
 *  - Enterprise policy disables (`allowExternalBrowserSessions: false`) or origin restrictions
 *  - Non-`https://` schemes (`http://`, `file://`, `chrome://`, `javascript:`, `data:`)
 *  - Loopback (`127.0.0.1`, `localhost`, `::1`), RFC1918 private IPs, IPv6 ULA (`fc00::/7`),
 *    cloud metadata (`169.254.169.254`), embedded credentials, and blocked control ports
 *  - Any origin not explicitly granted by the user in `grantedOrigins`
 */
export const validateExternalBrowserUrl = (
  url: string,
  grantedOrigins: ReadonlyArray<string | BrowserSessionOriginGrant>,
  policy?: ExternalBrowserPolicyOptions | null | undefined
): ExternalBrowserOriginResult => {
  if (policy?.allowExternalBrowserSessions === false) {
    const orgLabel = policy.organization?.trim() || "organization"
    return {
      ok: false,
      status: 403,
      code: "policy_blocked",
      error: `Authenticated external browser sessions are disabled by ${orgLabel} policy.`
    }
  }

  const normalized = normalizeExternalBrowserOrigin(url, policy)
  if (!normalized.ok) {
    return normalized
  }

  const policyCheck = isBrowserOriginAllowedByManagedPolicy(normalized.origin, policy)
  if (!policyCheck.allowed) {
    return {
      ok: false,
      status: 403,
      code: "policy_blocked",
      error: policyCheck.reason
    }
  }

  if (!isOriginInGrantedList(normalized.origin, grantedOrigins, policy)) {
    return {
      ok: false,
      status: 403,
      code: "origin_not_granted",
      error: `Origin "${normalized.origin}" has not been granted for this authenticated browser session.`
    }
  }

  return normalized
}

// ---- Human-Supremacy Action Risk Classifier ----

export const BROWSER_READ_ACTION_KINDS = [
  "navigate_granted",
  "scroll",
  "screenshot",
  "extract_dom",
  "snapshot_a11y",
  "read_console",
  "wait"
] as const
export type BrowserReadActionKind = (typeof BROWSER_READ_ACTION_KINDS)[number]

export const BROWSER_WRITE_ACTION_KINDS = [
  "click_submit",
  "type_sensitive",
  "fill_form",
  "form_submit",
  "submit",
  "http_mutation",
  "mutate",
  "send",
  "delete",
  "purchase",
  "download",
  "upload",
  "oauth_consent",
  "cross_origin_nav",
  "type",
  "click"
] as const
export type BrowserWriteActionKind = (typeof BROWSER_WRITE_ACTION_KINDS)[number]

export const BROWSER_ACTION_KINDS = [
  ...BROWSER_READ_ACTION_KINDS,
  ...BROWSER_WRITE_ACTION_KINDS
] as const
export type BrowserActionKind = (typeof BROWSER_ACTION_KINDS)[number]

export type BrowserActionRisk = "read" | "write"

export interface BrowserActionDescriptor {
  readonly kind: string
  readonly summary?: string | undefined
  readonly targetUrl?: string | undefined
  readonly sessionOrigin?: string | undefined
  readonly selector?: string | undefined
  readonly label?: string | undefined
  readonly method?: string | undefined
  readonly isSubmit?: boolean | undefined
  readonly fieldType?: string | undefined
  readonly screenshotDataUrl?: string | undefined
}

export interface BrowserActionRiskClassification {
  readonly risk: BrowserActionRisk
  readonly requiresApproval: boolean
  readonly normalizedKind: string
  readonly category:
    | "navigation"
    | "observation"
    | "form_mutation"
    | "state_mutation"
    | "sensitive_input"
    | "destructive_or_financial"
    | "file_transfer"
    | "cross_origin"
  readonly summary: string
  readonly reason: string
}

const READ_ACTION_SET: ReadonlySet<string> = new Set(BROWSER_READ_ACTION_KINDS)

const DESTRUCTIVE_OR_FINANCIAL_RE =
  /\b(?:delete|destroy|remove|drop|purge|wipe|buy|purchase|checkout|pay|payment|charge|transfer|wire|refund|cancel\s+subscription|merge|publish|deploy|revoke)\b/i

const SENSITIVE_FIELD_RE =
  /\b(?:password|passwd|passcode|otp|totp|2fa|mfa|pin|cvv|cvc|ssn|credit[-_\s]?card|card[-_\s]?number|secret|private[-_\s]?key|api[-_\s]?key|token)\b/i

const SUBMIT_OR_SEND_RE =
  /\b(?:submit|send|post|create|save|update|confirm|authorize|approve|grant|invite|share|reply|comment|sign\s*in|log\s*in)\b/i

const MUTATING_HTTP_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE"
])

/**
 * Classifies a browser action into `"read"` (safe observation within granted origin)
 * vs `"write"` (state-changing, form-filling, sensitive, destructive, financial, or
 * cross-origin action that MUST pause for explicit human ApprovalCard confirmation).
 *
 * Fail-closed: any unrecognized action kind classifies as `"write"` (`requiresApproval: true`).
 */
export const classifyBrowserActionRisk = (
  action: BrowserActionDescriptor
): BrowserActionRiskClassification => {
  const kind = (action.kind ?? "").trim().toLowerCase()
  const summaryText = (action.summary ?? "").trim()
  const selectorText = (action.selector ?? "").trim()
  const labelText = (action.label ?? "").trim()
  const combinedHint = `${summaryText} ${selectorText} ${labelText} ${action.fieldType ?? ""}`

  // Check if navigation crosses outside the session's primary origin
  if (action.targetUrl && action.sessionOrigin) {
    try {
      const targetOrigin = new URL(action.targetUrl).origin.toLowerCase()
      const baseOrigin = new URL(action.sessionOrigin).origin.toLowerCase()
      if (targetOrigin !== baseOrigin) {
        return {
          risk: "write",
          requiresApproval: true,
          normalizedKind: "cross_origin_nav",
          category: "cross_origin",
          summary: summaryText || `Navigate cross-origin to ${targetOrigin}`,
          reason: `Cross-origin navigation from ${baseOrigin} to ${targetOrigin} requires explicit human approval.`
        }
      }
    } catch {
      return {
        risk: "write",
        requiresApproval: true,
        normalizedKind: "cross_origin_nav",
        category: "cross_origin",
        summary: summaryText || "Navigate to unverified URL",
        reason: "Navigation target could not be verified against the granted session origin."
      }
    }
  }

  // Mutating HTTP method always elevates to write
  if (action.method && MUTATING_HTTP_METHODS.has(action.method.trim().toUpperCase())) {
    return {
      risk: "write",
      requiresApproval: true,
      normalizedKind: "http_mutation",
      category: "state_mutation",
      summary: summaryText || `${action.method.trim().toUpperCase()} request on ${action.sessionOrigin ?? "page"}`,
      reason: `HTTP ${action.method.trim().toUpperCase()} mutation requires explicit human approval.`
    }
  }

  // Safe, strictly read-only observation actions inside the granted origin
  if (READ_ACTION_SET.has(kind)) {
    const defaultSummary =
      kind === "navigate_granted"
        ? `Navigate within ${action.sessionOrigin ?? "granted origin"}`
        : kind === "scroll"
          ? "Scroll viewport"
          : kind === "screenshot"
            ? "Capture viewport screenshot"
            : kind === "extract_dom"
              ? "Read page DOM / accessibility snapshot"
              : `Observe page (${kind})`
    return {
      risk: "read",
      requiresApproval: false,
      normalizedKind: kind,
      category: kind === "navigate_granted" ? "navigation" : "observation",
      summary: summaryText || defaultSummary,
      reason: "Read-only observation within a user-granted origin."
    }
  }

  // Explicit sensitive / credential input
  if (
    kind === "type_sensitive" ||
    action.fieldType?.toLowerCase() === "password" ||
    SENSITIVE_FIELD_RE.test(combinedHint)
  ) {
    return {
      risk: "write",
      requiresApproval: true,
      normalizedKind: kind || "type_sensitive",
      category: "sensitive_input",
      summary: summaryText || `Enter sensitive input${selectorText ? ` into ${selectorText}` : ""}`,
      reason: "Sensitive or credential-like input requires explicit human approval (or human Take Control)."
    }
  }

  // Destructive or financial actions
  if (
    kind === "delete" ||
    kind === "purchase" ||
    DESTRUCTIVE_OR_FINANCIAL_RE.test(combinedHint)
  ) {
    return {
      risk: "write",
      requiresApproval: true,
      normalizedKind: kind || "mutate",
      category: "destructive_or_financial",
      summary: summaryText || `${kind || "Action"}${labelText ? `: ${labelText}` : ""}`,
      reason: "Destructive or financial browser action requires explicit human approval."
    }
  }

  // File transfers
  if (kind === "download" || kind === "upload") {
    return {
      risk: "write",
      requiresApproval: true,
      normalizedKind: kind,
      category: "file_transfer",
      summary: summaryText || `${kind === "upload" ? "Upload" : "Download"} file`,
      reason: `Browser file ${kind} requires explicit human approval.`
    }
  }

  // Cross-origin navigation explicitly requested
  if (kind === "cross_origin_nav") {
    return {
      risk: "write",
      requiresApproval: true,
      normalizedKind: "cross_origin_nav",
      category: "cross_origin",
      summary: summaryText || `Navigate cross-origin${action.targetUrl ? ` to ${action.targetUrl}` : ""}`,
      reason: "Cross-origin navigation requires explicit human approval."
    }
  }

  // Form / submit / send / click_submit / fill_form / http_mutation / mutate / oauth_consent / type / click
  if (
    kind === "click_submit" ||
    kind === "form_submit" ||
    kind === "submit" ||
    kind === "fill_form" ||
    kind === "send" ||
    kind === "http_mutation" ||
    kind === "mutate" ||
    kind === "oauth_consent" ||
    kind === "type" ||
    kind === "click" ||
    action.isSubmit === true ||
    SUBMIT_OR_SEND_RE.test(combinedHint)
  ) {
    const isForm =
      kind === "fill_form" ||
      kind === "form_submit" ||
      kind === "submit" ||
      kind === "click_submit" ||
      kind === "type" ||
      action.isSubmit === true
    return {
      risk: "write",
      requiresApproval: true,
      normalizedKind: kind || "mutate",
      category: isForm ? "form_mutation" : "state_mutation",
      summary:
        summaryText ||
        `${kind || "Action"}${labelText ? ` (${labelText})` : selectorText ? ` on ${selectorText}` : ""}`,
      reason: "State-changing browser action requires explicit human approval before execution."
    }
  }

  // Fail-closed: unknown action kinds always require explicit human approval.
  return {
    risk: "write",
    requiresApproval: true,
    normalizedKind: kind || "unknown_mutation",
    category: "state_mutation",
    summary: summaryText || `Execute browser action "${kind || "unknown"}"`,
    reason: "Unclassified browser actions fail closed and require explicit human approval."
  }
}

/**
 * Checks if a cookie domain safely belongs to at least one explicitly granted origin.
 */
export const isCookieDomainAllowedForOrigins = (
  cookieDomain: string,
  grantedOrigins: ReadonlyArray<string>,
  policy?: ExternalBrowserPolicyOptions | null | undefined
): boolean => {
  const cleanDomain = cookieDomain.trim().toLowerCase().replace(/^\./, "")
  if (cleanDomain.length === 0) return false
  if (!cleanDomain.includes(".") && !(policy?.allowLoopbackHttpsForTest === true && cleanDomain === "localhost")) {
    return false
  }
  for (const rawOrigin of grantedOrigins) {
    const norm = normalizeExternalBrowserOrigin(rawOrigin, policy)
    if (!norm.ok) continue
    const host = norm.hostname
    if (host === cleanDomain || host.endsWith(`.${cleanDomain}`)) {
      return true
    }
  }
  return false
}

/**
 * Extracts a clean display label from an external `https://` origin (e.g. `https://notion.so` -> `notion.so`).
 */
export const displayHostForBrowserOrigin = (origin: string): string => {
  try {
    return new URL(origin).host.toLowerCase()
  } catch {
    return origin.trim()
  }
}
