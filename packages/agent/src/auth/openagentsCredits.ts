/**
 * OpenAgents Cloud USD credit balance & starter grant helpers (`#15120`).
 *
 * Extracted from `openagentsAuth.ts` so every module stays strictly `< 1,500` LOC.
 */
import os from "node:os"
import * as Effect from "effect/Effect"
import {
  fetchAuthText,
  loadValidOpenAgentsAuth,
  resolveDefaultAuthFetch,
  resolveOpenAgentsOrigin,
  type OpenAgentsStoredAuth
} from "./openagentsAuthCore.ts"

export interface OpenAgentsCreditStatusResult {
  readonly loggedIn: boolean
  readonly origin: string
  readonly balanceUsd: number
  readonly balanceFormatted: string
  readonly starterClaimed: boolean
  readonly eligibleToClaim: boolean
  readonly starterClaimsRemaining: number
  readonly starterClaimsCap: number
  readonly starterCapReached: boolean
  readonly githubConnected: boolean
  readonly githubLogin: string | null
  readonly githubAlreadyClaimedByOther: boolean
  readonly githubAccountTooNew: boolean
  readonly githubAccountAgeDays: number | null
  readonly error?: string | undefined
}

export interface OpenAgentsClaimCreditsResult {
  readonly ok: boolean
  readonly loggedIn: boolean
  readonly origin: string
  readonly claimed: boolean
  readonly alreadyClaimedBySelf: boolean
  readonly code?: string | undefined
  readonly error?: string | undefined
  readonly balanceUsd?: number | undefined
  readonly balanceFormatted?: string | undefined
}

function readDefaultEnv(): Readonly<Record<string, string | undefined>> {
  return typeof process === "object" ? process.env : {}
}

function parseCreditStatusObject(
  origin: string,
  raw: unknown
): OpenAgentsCreditStatusResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const src =
    rec["status"] && typeof rec["status"] === "object" && !Array.isArray(rec["status"])
      ? (rec["status"] as Record<string, unknown>)
      : rec
  if (typeof src["balanceUsdMicros"] !== "number") return null
  const balanceUsd = Math.max(0, src["balanceUsdMicros"]) / 1_000_000
  return {
    loggedIn: true,
    origin,
    balanceUsd,
    balanceFormatted:
      typeof src["balanceFormatted"] === "string" && src["balanceFormatted"].trim().length > 0
        ? src["balanceFormatted"].trim()
        : `$${balanceUsd.toFixed(2)}`,
    starterClaimed: src["starterClaimed"] === true,
    eligibleToClaim: src["eligibleToClaim"] === true,
    starterClaimsRemaining:
      typeof src["starterClaimsRemaining"] === "number"
        ? Math.max(0, Math.trunc(src["starterClaimsRemaining"]))
        : 0,
    starterClaimsCap:
      typeof src["starterClaimsCap"] === "number" && src["starterClaimsCap"] > 0
        ? Math.trunc(src["starterClaimsCap"])
        : 50,
    starterCapReached: src["starterCapReached"] === true,
    githubConnected: src["githubConnected"] === true,
    githubLogin: typeof src["githubLogin"] === "string" ? src["githubLogin"] : null,
    githubAlreadyClaimedByOther: src["githubAlreadyClaimedByOther"] === true,
    githubAccountTooNew: src["githubAccountTooNew"] === true,
    githubAccountAgeDays:
      typeof src["githubAccountAgeDays"] === "number" ? src["githubAccountAgeDays"] : null
  }
}

export async function fetchOpenAgentsCreditStatus(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<OpenAgentsCreditStatusResult> {
  const env = options.env ?? readDefaultEnv()
  const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
  const origin = resolveOpenAgentsOrigin(env)
  const auth = await loadValidOpenAgentsAuth({
    env,
    homeDir: options.homeDir ?? os.homedir(),
    fetchImpl
  })
  if (!auth) {
    return {
      loggedIn: false,
      origin,
      balanceUsd: 0,
      balanceFormatted: "$0.00",
      starterClaimed: false,
      eligibleToClaim: false,
      starterClaimsRemaining: 0,
      starterClaimsCap: 50,
      starterCapReached: false,
      githubConnected: false,
      githubLogin: null,
      githubAlreadyClaimedByOther: false,
      githubAccountTooNew: false,
      githubAccountAgeDays: null
    }
  }
  const res = await fetchAuthText(
    `${auth.origin}/api/credits/status`,
    {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${auth.accessToken}`
      }
    },
    fetchImpl,
    8000
  )
  let parsedJson: unknown = null
  try {
    parsedJson = JSON.parse(res.text)
  } catch (err) {
    void err
    parsedJson = null
  }
  const parsed = parseCreditStatusObject(auth.origin, parsedJson)
  if (res.status >= 200 && res.status < 300 && parsed) {
    return parsed
  }
  return {
    loggedIn: true,
    origin: auth.origin,
    balanceUsd: 0,
    balanceFormatted: "$0.00",
    starterClaimed: false,
    eligibleToClaim: false,
    starterClaimsRemaining: 0,
    starterClaimsCap: 50,
    starterCapReached: false,
    githubConnected: false,
    githubLogin: null,
    githubAlreadyClaimedByOther: false,
    githubAccountTooNew: false,
    githubAccountAgeDays: null,
    error:
      res.status === 0
        ? `${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."} from ${auth.origin}/api/credits/status`
        : `HTTP ${res.status} from ${auth.origin}/api/credits/status`
  }
}

export async function claimOpenAgentsCredits(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<OpenAgentsClaimCreditsResult> {
  const env = options.env ?? readDefaultEnv()
  const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
  const origin = resolveOpenAgentsOrigin(env)
  const auth = await loadValidOpenAgentsAuth({
    env,
    homeDir: options.homeDir ?? os.homedir(),
    fetchImpl
  })
  if (!auth) {
    return {
      ok: false,
      loggedIn: false,
      origin,
      claimed: false,
      alreadyClaimedBySelf: false,
      code: "unauthenticated",
      error: `Not logged in to ${origin}. Run /login first.`
    }
  }
  const res = await fetchAuthText(
    `${auth.origin}/api/credits/claim`,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${auth.accessToken}`
      }
    },
    fetchImpl,
    8000
  )
  let rec: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(res.text)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      rec = parsed as Record<string, unknown>
    }
  } catch (err) {
    void err
  }
  const statusParsed = parseCreditStatusObject(auth.origin, rec)
  if (res.status >= 200 && res.status < 300 && rec["ok"] === true) {
    return {
      ok: true,
      loggedIn: true,
      origin: auth.origin,
      claimed: rec["claimed"] === true,
      alreadyClaimedBySelf: rec["alreadyClaimedBySelf"] === true,
      balanceUsd: statusParsed?.balanceUsd,
      balanceFormatted: statusParsed?.balanceFormatted
    }
  }
  return {
    ok: false,
    loggedIn: true,
    origin: auth.origin,
    claimed: false,
    alreadyClaimedBySelf: false,
    code: typeof rec["code"] === "string" ? rec["code"] : `http_${res.status}`,
    error:
      typeof rec["error"] === "string"
        ? rec["error"]
        : res.status === 0
          ? `Claim failed: ${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
          : `Claim failed (HTTP ${res.status}).`,
    balanceUsd: statusParsed?.balanceUsd,
    balanceFormatted: statusParsed?.balanceFormatted
  }
}

export async function fetchOpenAgentsUsdBalance(
  auth: OpenAgentsStoredAuth,
  fetchImpl: typeof fetch
): Promise<
  | { readonly ok: true; readonly creditsUsd?: number | undefined }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  try {
    const res = await fetchImpl(`${auth.origin.replace(/\/+$/, "")}/api/auth/me`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(5_000)
    })
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        error:
          "OpenAgents Cloud session expired. Run /login (or `psi login`) to refresh credentials."
      }
    }
    if (!res.ok) {
      return { ok: true, creditsUsd: undefined }
    }
    const raw = (await res.json()) as {
      readonly usd_credits_micros?: unknown
      readonly credits?: { readonly balanceUsdMicros?: unknown } | undefined
      readonly authenticated?: unknown
    }
    if (raw.authenticated === false) {
      return {
        ok: false,
        status: 401,
        error: "OpenAgents Cloud credentials are no longer authenticated. Run /login."
      }
    }
    const rawMicros = raw.usd_credits_micros ?? raw.credits?.balanceUsdMicros
    const micros =
      typeof rawMicros === "number" && Number.isFinite(rawMicros) ? rawMicros : undefined
    return {
      ok: true,
      creditsUsd: micros !== undefined ? Math.max(0, micros / 1_000_000) : undefined
    }
  } catch (err) {
    void err
    return { ok: true, creditsUsd: undefined }
  }
}

export function createCachedOpenAgentsAuthAndBalanceController(options: {
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly resolveFetch: () => typeof fetch
  readonly isLiveNetworkFetch: () => boolean
  readonly nowMs: () => number
  readonly balanceCacheTtlMs: number
}) {
  let cachedBalance:
    | {
        readonly creditsUsd: number | undefined
        readonly fetchedAtMs: number
        readonly accountKey: string
      }
    | undefined
  let latestRefreshedAuth: OpenAgentsStoredAuth | undefined

  const accountKeyFor = (auth: OpenAgentsStoredAuth): string =>
    `${auth.origin}::${auth.accountId || auth.accessToken.slice(0, 12)}`

  const resolveFreshCloudAuth = async (): Promise<OpenAgentsStoredAuth | undefined> => {
    const base = options.getCloudAuth()
    if (!base) return undefined
    const candidate =
      latestRefreshedAuth && latestRefreshedAuth.accountId === base.accountId
        ? latestRefreshedAuth
        : base
    if (!options.isLiveNetworkFetch() || candidate.authKind !== "workos") {
      return candidate
    }
    if (
      candidate.expiresAtMs !== undefined &&
      Number.isFinite(candidate.expiresAtMs) &&
      candidate.expiresAtMs - options.nowMs() > 90_000
    ) {
      return candidate
    }
    try {
      const refreshed = await loadValidOpenAgentsAuth()
      if (refreshed) {
        latestRefreshedAuth = refreshed
        return refreshed
      }
    } catch (err) {
      void err
    }
    return candidate
  }

  const getUsdBalance = (auth: OpenAgentsStoredAuth) =>
    Effect.promise(async () => {
      const key = accountKeyFor(auth)
      const now = options.nowMs()
      if (
        cachedBalance &&
        cachedBalance.accountKey === key &&
        now - cachedBalance.fetchedAtMs < options.balanceCacheTtlMs
      ) {
        return { ok: true as const, creditsUsd: cachedBalance.creditsUsd }
      }
      let res = await fetchOpenAgentsUsdBalance(auth, options.resolveFetch())
      if (!res.ok && options.isLiveNetworkFetch() && auth.authKind === "workos") {
        try {
          const refreshed = await loadValidOpenAgentsAuth()
          if (refreshed && refreshed.accessToken !== auth.accessToken) {
            latestRefreshedAuth = refreshed
            res = await fetchOpenAgentsUsdBalance(refreshed, options.resolveFetch())
          }
        } catch (err) {
          void err
        }
      }
      if (res.ok) {
        cachedBalance = { creditsUsd: res.creditsUsd, fetchedAtMs: now, accountKey: key }
      }
      return res
    })

  const markZeroBalance = (auth: OpenAgentsStoredAuth): void => {
    cachedBalance = {
      creditsUsd: 0,
      fetchedAtMs: options.nowMs(),
      accountKey: accountKeyFor(auth)
    }
  }

  return { resolveFreshCloudAuth, getUsdBalance, markZeroBalance }
}
