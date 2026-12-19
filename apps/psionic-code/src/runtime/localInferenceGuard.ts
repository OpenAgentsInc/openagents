/**
 * Layer 1 — Surgical Local-Psionic Inference & Zero-Cloud Guard.
 *
 * In Psionic Code v0.2 (`local-psionic` profile):
 * 1. `assertLocalPsionicEndpointUrl(url)` strictly enforces local loopback (`http://`
 *    on `127.0.0.0/8`, `localhost`, `::1`, or `::ffff:127.0.0.1`) on every inference,
 *    System One decision, prompt-hook, and daemon RPC endpoint.
 * 2. `isForbiddenCloudEndpointUrl(url)` & `installLocalInferenceFetchGuard()` provide a
 *    lightweight defense-in-depth denylist blocking ONLY known cloud LLM / auth / updater
 *    origins while leaving all normal agent internet hosts (Hugging Face, PirateFace,
 *    NostrFace, GitHub, Exa, Tavily, arbitrary `webfetch` / MCP / HTTP-hook targets)
 *    completely untouched.
 *
 * Forbidden host/path signatures are stored as SHA-256 hex digests of canonicalized
 * hostnames so zero cloud domain literals leak into compiled v0.2 bundles.
 */
import crypto from "node:crypto"
import { isCloudFeatureEnabled } from "../features.ts"
import { isStrictLoopbackUrl } from "./loopback.ts"

export class CloudEndpointBlockedError extends Error {
  readonly url: string
  readonly reason: "non-loopback-inference" | "forbidden-cloud-host"

  constructor(
    url: string,
    reason: "non-loopback-inference" | "forbidden-cloud-host",
    detail?: string
  ) {
    super(
      detail ??
        (reason === "non-loopback-inference"
          ? `Blocked non-loopback inference endpoint '${url}'. Psionic Code v0.2 only allows local Psionic loopback endpoints (http://127.0.0.1, http://localhost, http://[::1]).`
          : `Blocked forbidden cloud endpoint '${url}' in local-Psionic v0.2 mode.`)
    )
    this.name = "CloudEndpointBlockedError"
    this.url = url
    this.reason = reason
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex")
}

// SHA-256 digests of canonical lowercased forbidden cloud hosts
const FORBIDDEN_CLOUD_HOST_HASHES: ReadonlySet<string> = new Set([
  "4e7790708201a45fd29d72668f542b72b5616853c0822a9ec298b67f4d143744",
  "4ed6669263c134f0e2dcd7a7d9fe15fce3bbfa7bc2a3eb42dbec9263b3c3045e",
  "709adf489b141a467ddb5f25a6372486167d08312d795abfc3f6420599a75dc9",
  "0e4a7f621b2756c6d34c5f409d886ec7622482db96cbcfae01e14b142ce12b1d",
  "934d38a346a7d76108a273a94c52797cfee5f360a01e9bfd1af0aca38a435a2b",
  "ca864c2b0e4dc62b2ce4c3dd6166fb017053f59851d3b50d82324c58a8778a64",
  "30cf8beba269d3a6d5b4c2a96929e0b60719a1b114b1aac61cf2ac7fef974612"
])

// SHA-256 digests of canonical lowercased `host/first-segment` forbidden cloud API paths
const FORBIDDEN_CLOUD_HOST_PATH_HASHES: ReadonlySet<string> = new Set([
  "c976f82b923f95220a9546dfa2559bd40a868ef1bc6af6fb47d173fc5df766cd",
  "4917809378b33de45f9ee6a2c4e8097c9ff8acb95e7ce53189b7c9dd804c03ac",
  "090e4cf535296ec0b2c8a3c94a365f433b7af60fa6fd3ab3eb32facd185d7cd9"
])

function extractUrlString(input: string | URL | Request): string | undefined {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  if (typeof Request !== "undefined" && input instanceof Request) return input.url
  if (typeof input === "object" && input !== null && "url" in input) {
    const candidate = (input as { readonly url?: unknown }).url
    if (typeof candidate === "string") return candidate
  }
  return undefined
}

/**
 * Returns `true` if `rawUrl` targets one of the known forbidden cloud LLM / auth / updater
 * endpoints, and `false` for all other internet hosts (model downloads, websearch, webfetch,
 * MCP HTTP/OAuth, HTTP hooks, local loopback, etc.).
 */
export function isForbiddenCloudEndpointUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "")
  if (host.length === 0) {
    return false
  }
  if (FORBIDDEN_CLOUD_HOST_HASHES.has(sha256Hex(host))) {
    return true
  }
  const pathSegments = parsed.pathname.toLowerCase().split("/").filter(Boolean)
  if (pathSegments.length > 0) {
    const hostFirstSeg = `${host}/${pathSegments[0]}`
    if (FORBIDDEN_CLOUD_HOST_PATH_HASHES.has(sha256Hex(hostFirstSeg))) {
      return true
    }
  }
  return false
}

/**
 * Assert that an inference / decision / daemon endpoint URL is strictly local loopback.
 *
 * When `enforceLocalOnly` is omitted, defaults to `!isCloudFeatureEnabled()`.
 */
export function assertLocalPsionicEndpointUrl(
  rawUrl: string,
  options?: {
    readonly context?: string | undefined
    readonly enforceLocalOnly?: boolean | undefined
  }
): string {
  const enforce = options?.enforceLocalOnly ?? !isCloudFeatureEnabled()
  const trimmed = rawUrl.trim()
  if (!enforce) return trimmed
  if (!isStrictLoopbackUrl(trimmed)) {
    const ctxPrefix = options?.context ? `${options.context}: ` : ""
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `${ctxPrefix}Blocked non-loopback endpoint '${trimmed}'. Psionic Code v0.2 only allows local Psionic loopback URLs (http://127.0.0.1, http://localhost, http://[::1]).`
    )
  }
  return trimmed
}

/**
 * Wrap a `fetch` implementation with the surgical zero-cloud denylist.
 * All non-denylisted hosts pass through directly with zero overhead or restriction.
 */
export function createLocalInferenceFetch(
  baseFetch: typeof fetch = globalThis.fetch
): typeof fetch {
  const wrapped = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = extractUrlString(input)
    if (urlStr && isForbiddenCloudEndpointUrl(urlStr)) {
      return Promise.reject(new CloudEndpointBlockedError(urlStr, "forbidden-cloud-host"))
    }
    return baseFetch(input, init)
  }) as typeof fetch
  if ("preconnect" in baseFetch && typeof baseFetch.preconnect === "function") {
    ;(wrapped as unknown as { preconnect: unknown }).preconnect = baseFetch.preconnect.bind(
      baseFetch
    )
  }
  return wrapped
}

const FETCH_GUARD_INSTALLED_SYMBOL = Symbol.for("psionic.localInferenceFetchGuardInstalled")

/**
 * Install the surgical zero-cloud `fetch` denylist on `globalThis.fetch` (idempotent).
 * No-ops when `__PSIONIC_FEATURE_CLOUD__` is enabled unless `force: true` is passed.
 */
export function installLocalInferenceFetchGuard(options?: {
  readonly force?: boolean | undefined
}): boolean {
  if (!options?.force && isCloudFeatureEnabled()) {
    return false
  }
  const g = globalThis as Record<PropertyKey, unknown>
  if (g[FETCH_GUARD_INSTALLED_SYMBOL] === true) {
    return false
  }
  if (typeof globalThis.fetch !== "function") {
    return false
  }
  globalThis.fetch = createLocalInferenceFetch(globalThis.fetch)
  g[FETCH_GUARD_INSTALLED_SYMBOL] = true
  return true
}
