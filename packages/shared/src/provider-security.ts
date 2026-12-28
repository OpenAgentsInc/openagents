/**
 * Zero-dependency provider security, SSRF validation, secret redaction,
 * and child-process environment sanitization primitives (#27, #28).
 *
 * Kept strictly dependency-free (zero `effect`, zero `@effect/ui`) so
 * standalone Node 24 `--experimental-strip-types` runtimes (`Dockerfile.sandbox`,
 * `src/sandbox/bridge-server.ts`, `src/sandbox/providers.ts`) share the exact
 * same security implementation as Vercel control-plane code and unit tests.
 */

export interface ProviderModelInfoLike {
  readonly id: string
  readonly label: string
  readonly supportsEffort: boolean
  readonly supportsPlan: boolean
  readonly supportsVision: boolean
  readonly contextWindow: number
}

// ---- Strict SSRF-Safe Provider Base URL Validation (#27, #28) ----

export type ValidateProviderBaseUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly message: string }

const BASE_URL_CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/
const IPV4_LITERAL_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

const isBlockedIpv4Octets = (a: number, b: number, c: number, d: number): boolean => {
  if (a > 255 || b > 255 || c > 255 || d > 255) return true
  if (a === 0) return true // 0.0.0.0/8 unspecified
  if (a === 10) return true // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 shared/CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 168) return true // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmark
  if (a >= 224) return true // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false
}

const parseIpv4Octets = (host: string): readonly [number, number, number, number] | null => {
  const m = IPV4_LITERAL_RE.exec(host)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2])
  const c = Number(m[3])
  const d = Number(m[4])
  if (a > 255 || b > 255 || c > 255 || d > 255) return null
  return [a, b, c, d]
}

const parseIpv6Hextets = (rawHost: string): ReadonlyArray<number> | null => {
  const unbracketed =
    rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
  if (!unbracketed || unbracketed.includes("%")) return null

  let normalized = unbracketed.toLowerCase()
  if (normalized.includes(".")) {
    const lastColon = normalized.lastIndexOf(":")
    if (lastColon < 0) return null
    const ipv4Tail = parseIpv4Octets(normalized.slice(lastColon + 1))
    if (!ipv4Tail) return null
    const hi = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16)
    const lo = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16)
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`
  }

  const doubleSplit = normalized.split("::")
  if (doubleSplit.length > 2) return null

  let parts: Array<string>
  if (doubleSplit.length === 2) {
    const left = doubleSplit[0]!.length > 0 ? doubleSplit[0]!.split(":") : []
    const right = doubleSplit[1]!.length > 0 ? doubleSplit[1]!.split(":") : []
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return null
    parts = [...left, ...Array<string>(missing).fill("0"), ...right]
  } else {
    parts = normalized.split(":")
    if (parts.length !== 8) return null
  }

  const out: Array<number> = []
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null
    out.push(Number.parseInt(part, 16))
  }
  return out
}

const isBlockedIpv6Hextets = (h: ReadonlyArray<number>): boolean => {
  if (h.length !== 8) return true
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number
  ]
  // Unspecified `::`, loopback `::1`, IPv4-compatible `::/96`
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true
  // IPv4-mapped `::ffff:0:0/96` (covers ::ffff:127.0.0.1, ::ffff:169.254.169.254, etc.)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) return true
  // IPv4-translated `::ffff:0:0:0/96`
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) return true
  // Discard-Only `0100::/64` (RFC 6666)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true
  // NAT64 well-known prefix `64:ff9b::/96` (RFC 6052)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    if (isBlockedIpv4Octets(h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff)) return true
  }
  // NAT64 local-use prefix `64:ff9b:1::/48` (RFC 8215)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) return true
  // Teredo `2001:0000::/32` (RFC 4380)
  if (h0 === 0x2001 && h1 === 0x0000) return true
  // Benchmarking `2001:2::/48` (RFC 5180)
  if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0x0000) return true
  // Documentation `2001:db8::/32` (RFC 3849)
  if (h0 === 0x2001 && h1 === 0x0db8) return true
  // 6to4 `2002::/16`
  if (h0 === 0x2002) {
    if (isBlockedIpv4Octets(h1 >> 8, h1 & 0xff, h2 >> 8, h2 & 0xff)) return true
  }
  if ((h0 & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((h0 & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((h0 & 0xffc0) === 0xfec0) return true // fec0::/10 deprecated site-local
  if ((h0 & 0xff00) === 0xff00) return true // ff00::/8 multicast
  return false
}

const isBlockedHostname = (hostname: string): boolean => {
  const lower = hostname.toLowerCase().trim()
  if (lower.length === 0) return true

  // Bracketed or raw IPv6 literal
  if (lower.startsWith("[") || lower.includes(":")) {
    const hextets = parseIpv6Hextets(lower)
    return hextets === null ? true : isBlockedIpv6Hextets(hextets)
  }

  const host = lower.replace(/\.+$/, "")
  if (host.length === 0) return true

  // Block single-label hostnames (localhost, metadata, internal service names)
  if (!host.includes(".")) return true

  // Block internal/local/metadata DNS suffixes and well-known cloud metadata hosts
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "instance-data"
  ) {
    return true
  }

  // IPv4 literal (WHATWG URL already normalizes octal/hex/short IPv4 to dotted quad)
  const ipv4 = parseIpv4Octets(host)
  if (ipv4 !== null) {
    return isBlockedIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3])
  }

  return false
}

/**
 * Strict SSRF validator for user-supplied provider API `baseUrl` values (#27, #28).
 * Enforces `https:`, rejects credentials/query/hash/control characters, and blocks
 * loopback, RFC 1918 private, link-local, metadata, CGNAT, IPv6 private/mapped, and
 * internal DNS hostnames.
 */
export const validateProviderBaseUrl = (raw: string): ValidateProviderBaseUrlResult => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 2048 || BASE_URL_CONTROL_OR_SPACE_RE.test(trimmed)) {
    return { ok: false, message: "Base URL must be a valid public HTTPS URL." }
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, message: "Base URL must not contain a query string or fragment." }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: "Base URL must be a valid public HTTPS URL." }
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, message: "Base URL must use the https:// protocol." }
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: "Base URL must not contain embedded credentials." }
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, message: "Base URL must not contain a query string or fragment." }
  }
  if (isBlockedHostname(parsed.hostname)) {
    return {
      ok: false,
      message:
        "Base URL must target a public HTTPS host (private, loopback, and metadata addresses are not allowed)."
    }
  }

  return {
    ok: true,
    url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`
  }
}

export type ValidateProviderFieldResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string }

const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const GCP_LOCATION_RE = /^(?:global|us|eu|[a-z]{2,}(?:-[a-z0-9]+)+\d)$/
const GCP_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/

export const validateAwsRegion = (raw: string): ValidateProviderFieldResult => {
  const value = raw.trim()
  if (value.length === 0 || value.length > 32 || !AWS_REGION_RE.test(value)) {
    return {
      ok: false,
      message: 'AWS region must be a valid region identifier (for example "us-east-1" or "us-west-2").'
    }
  }
  return { ok: true, value }
}

export const validateGcpLocation = (raw: string): ValidateProviderFieldResult => {
  const value = raw.trim()
  if (value.length === 0 || value.length > 40 || !GCP_LOCATION_RE.test(value)) {
    return {
      ok: false,
      message: 'GCP location must be a valid Vertex AI location (for example "us-central1", "global", "us", or "eu").'
    }
  }
  return { ok: true, value }
}

export const validateGcpProject = (raw: string): ValidateProviderFieldResult => {
  const value = raw.trim()
  if (value.length < 6 || value.length > 30 || !GCP_PROJECT_RE.test(value)) {
    return {
      ok: false,
      message: 'GCP Project ID must be 6–30 lowercase letters, digits, or hyphens (for example "my-gcp-project").'
    }
  }
  return { ok: true, value }
}

const UPSTREAM_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/

export const validateUpstreamModelId = (raw: string): ValidateProviderFieldResult => {
  const value = raw.trim()
  if (
    value.length === 0 ||
    value.length > 128 ||
    value === "." ||
    value === ".." ||
    value.includes("..") ||
    !UPSTREAM_MODEL_ID_RE.test(value)
  ) {
    return {
      ok: false,
      message: "Invalid upstream model identifier."
    }
  }
  return { ok: true, value }
}

// ---- Shared Secret Redaction & Model Sanitization Helpers (#27, #28) ----

const SAFE_PROVIDER_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,96}$/
const SECRET_PROVIDER_MODEL_ID_RE =
  /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-|live-|test-|svcacct-|or-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{6,}|oa_(?:sess|lbp|ptk)_[A-Za-z0-9_-]{6,}|nsec1[A-Za-z0-9]{6,}|eyJ[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_|xox[baprs]-|\bbearer\b)/i

export const redactProviderSecrets = (input: string): string => {
  if (!input || input.length === 0) return input
  let out = input
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
    "[REDACTED_PEM_KEY]"
  )
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r|\\n|[\r\nA-Za-z0-9+/= :.-])*/gi,
    "[REDACTED_PEM_KEY]"
  )
  out = out.replace(/(authorization\s*:\s*(?:\\+"|["'])?)[^\r\n",}'\\]+/gi, "$1[REDACTED]")
  out = out.replace(/((?:set-)?cookie\s*:\s*(?:\\+"|["'])?)[^\r\n",}'\\]+/gi, "$1[REDACTED]")
  out = out.replace(
    /((?:x-(?:goog-)?api-key|x-oa-[a-z0-9-]+)\s*:\s*(?:\\+"|["'])?)[^\s\r\n",}'\\]+/gi,
    "$1[REDACTED]"
  )
  out = out.replace(/([?&]key=(?:\\+"|["'])?)[^\s&"';\r\n\\]+/gi, "$1[REDACTED]")
  out = out.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, "$1[REDACTED]")
  out = out.replace(
    /(?<![A-Za-z0-9_])(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|xox[baprs]-|nsec1|oa_(?:sess|lbp|ptk|gtw)_)[A-Za-z0-9._~+/=-]{6,}/gi,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g,
    "[REDACTED]"
  )
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret_key|secret_access_key|secret|private_key|privatekey|password|passwd|cookie|mnemonic|seed_phrase))\s*[=:]\s*)(\\+)"(?!\[REDACTED)(?:\\\\.|[^"\\])+?\\+"/gi,
    '$1$2"[REDACTED]$2"'
  )
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret_key|secret_access_key|secret|private_key|privatekey|password|passwd|cookie|mnemonic|seed_phrase))\s*[=:]\s*")(?!\[REDACTED)(?:\\.|[^"\\])+"/gi,
    '$1[REDACTED]"'
  )
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret_key|secret_access_key|secret|private_key|privatekey|password|passwd|cookie|mnemonic|seed_phrase))\s*[=:]\s*')(?!\[REDACTED)(?:\\.|[^'\\])+'/gi,
    "$1[REDACTED]'"
  )
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret_key|secret_access_key|secret|private_key|privatekey|password|passwd|cookie|mnemonic|seed_phrase))\s*=\s*)(?!\[REDACTED|["']|null\b|undefined\b|false\b|true\b)[^\s&"';\r\n\\]+/gi,
    "$1[REDACTED]"
  )
  out = out.replace(
    /(\\"(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token|mnemonic|seedPhrase|seed_phrase)\\"\s*:\s*\\")(?!\[REDACTED)((?:\\\\.|[^"\\])*)(\\")/gi,
    "$1[REDACTED]$3"
  )
  out = out.replace(
    /("(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token|mnemonic|seedPhrase|seed_phrase)"\s*:\s*")(?!\[REDACTED)((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3"
  )
  return out
}

export const sanitizeProviderShortText = (raw: string, maxLen: number): string =>
  redactProviderSecrets(raw.replace(/[\r\n\0]+/g, " ").trim()).slice(0, maxLen)

export const sanitizeProviderModels = <T extends ProviderModelInfoLike = ProviderModelInfoLike>(
  models: ReadonlyArray<T>,
  maxCount = 32
): Array<ProviderModelInfoLike> => {
  const out: Array<ProviderModelInfoLike> = []
  const seen = new Set<string>()
  for (const m of models) {
    const rawId = m.id.replace(/[\r\n\0]+/g, " ").trim()
    if (!rawId) continue
    const scrubbedId = redactProviderSecrets(rawId).slice(0, 96)
    if (
      !scrubbedId ||
      scrubbedId !== rawId ||
      !SAFE_PROVIDER_MODEL_ID_RE.test(scrubbedId) ||
      SECRET_PROVIDER_MODEL_ID_RE.test(scrubbedId) ||
      seen.has(scrubbedId)
    ) {
      continue
    }
    seen.add(scrubbedId)
    const rawLabel = m.label.replace(/[\r\n\0]+/g, " ").trim()
    const scrubbedLabel = redactProviderSecrets(rawLabel).slice(0, 96)
    const cleanLabel =
      scrubbedLabel.length > 0 &&
      !scrubbedLabel.includes("[REDACTED") &&
      !SECRET_PROVIDER_MODEL_ID_RE.test(scrubbedLabel)
        ? scrubbedLabel
        : scrubbedId
    const contextWindow =
      Number.isFinite(m.contextWindow) && m.contextWindow > 0
        ? Math.floor(m.contextWindow)
        : 200_000
    out.push({
      id: scrubbedId,
      label: cleanLabel,
      supportsEffort: Boolean(m.supportsEffort),
      supportsPlan: Boolean(m.supportsPlan),
      supportsVision: Boolean(m.supportsVision),
      contextWindow
    })
    if (out.length >= maxCount) break
  }
  return out
}

// ---- Exhaustive Child-Process Environment Secret Scrubber (#28) ----

/**
 * Exhaustive denylist of control-plane, vault, cloud, database, and provider
 * environment variables that MUST NEVER leak into child worker, native harness,
 * git, checkpoint, or shell tool processes.
 */
export const SENSITIVE_PROVIDER_ENV_KEYS: ReadonlyArray<string> = [
  "OA_SANDBOX_BRIDGE_TOKEN",
  "CONVEX_DEPLOY_KEY",
  "OA_CONVEX_INTERNAL_SECRET",
  "OA_GEMINI_DECISIONS_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_OAUTH_ACCESS_TOKEN",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "OA_GOOGLE_CLIENT_SECRET",
  "VERTEX_ACCESS_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "OPENAI_OAUTH_CLIENT_SECRET",
  "OA_OPENAI_CLIENT_SECRET",
  "CODEX_API_KEY",
  "OPENROUTER_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "OA_PROVIDER_VAULT_KEY",
  "OA_PROVIDER_VAULT_KEY_VERSION",
  "OA_PROVIDER_VAULT_KEYS_JSON",
  "OA_MCP_VAULT_SECRET",
  "OA_MCP_VAULT_PATH",
  "OA_SESSION_SECRET",
  "OA_SYNC_TOKEN_PRIVATE_KEY",
  "WORKOS_API_KEY",
  "WORKOS_CLIENT_SECRET",
  "WORKOS_COOKIE_PASSWORD",
  "OA_GITHUB_CLIENT_SECRET",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "EXA_API_KEY",
  "X_BEARER_TOKEN",
  "OA_CLOUD_TOKEN",
  "OA_CLOUD_AUTH_HEADER",
  "OA_DESKTOP_TOKEN",
  "OA_DESKTOP_COOKIE",
  "DATABASE_URL",
  "POSTGRES_URL"
] as const

const SENSITIVE_ENV_KEY_SET: ReadonlySet<string> = new Set(
  SENSITIVE_PROVIDER_ENV_KEYS.map((k) => k.toUpperCase())
)

/**
 * Defense-in-depth suffix denylist catching any newly added provider or server
 * secret keys even if not explicitly listed in `SENSITIVE_PROVIDER_ENV_KEYS`.
 */
export const SENSITIVE_PROVIDER_ENV_PATTERN =
  /(?:_API_KEY|_SECRET|_PRIVATE_KEY|_AUTH_TOKEN|_OAUTH_TOKEN|_BEARER_TOKEN|_REFRESH_TOKEN|_ACCESS_TOKEN|_TOKEN|_COOKIE_PASSWORD|_PASSWORD|_DEPLOY_KEY)$/i

export interface SanitizeChildEnvOptions {
  /**
   * When `true`, also strips `GOOGLE_APPLICATION_CREDENTIALS` so BYO/OAuth turns
   * cannot accidentally fall back to ambient GCE/Vertex metadata credentials.
   */
  readonly stripGoogleAppCredentials?: boolean | undefined
  /**
   * Optional explicit parent-env keys allowed to survive sanitization (e.g.
   * local dev auth vars when no BYO provider account is active).
   */
  readonly allowEnvKeys?: ReadonlyArray<string> | undefined
}

export const isSensitiveProviderEnvKey = (key: string): boolean => {
  const upper = key.toUpperCase()
  if (SENSITIVE_ENV_KEY_SET.has(upper)) return true
  return SENSITIVE_PROVIDER_ENV_PATTERN.test(key)
}

/**
 * Builds a sanitized child process environment by stripping all sensitive
 * control-plane, vault, cloud, and provider secrets from `parentEnv` before
 * applying explicit `overrides` (e.g. ephemeral session loopback tokens or
 * workspace-scoped git helper paths).
 */
export const buildSanitizedChildEnv = (
  parentEnv: Readonly<Record<string, string | undefined>>,
  overrides?: Readonly<Record<string, string | undefined>> | undefined,
  opts?: SanitizeChildEnvOptions | undefined
): Record<string, string | undefined> => {
  const allowed = new Set((opts?.allowEnvKeys ?? []).map((k) => k.toUpperCase()))
  const out: Record<string, string | undefined> = {}

  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (opts?.stripGoogleAppCredentials === true && upper === "GOOGLE_APPLICATION_CREDENTIALS") {
      continue
    }
    if (!allowed.has(upper) && isSensitiveProviderEnvKey(key)) {
      continue
    }
    out[key] = value
  }

  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) {
        delete out[key]
      } else {
        out[key] = value
      }
    }
  }

  return out
}

export const stripSensitiveProviderEnv = buildSanitizedChildEnv
