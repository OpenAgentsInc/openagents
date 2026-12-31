import crypto from "node:crypto"
import { timingSafeTokenEqual } from "./crypto.ts"

export interface AuthenticatedPrincipal {
  /** Namespace key for Blob isolation: "default" for owner/legacy token, or "u_<hash>" per account. */
  readonly scopeId: string
  readonly accountId: string
  readonly email: string | null
  readonly authKind: "openagents-account" | "api-token"
}

export interface AccountAuthVerifierOptions {
  readonly staticApiToken: string
  readonly ownerEmail?: string | undefined
  readonly openAgentsOrigin?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

interface CachedPrincipal {
  readonly principal: AuthenticatedPrincipal
  readonly expiresAtMs: number
}

const CACHE_TTL_MS = 5 * 60 * 1000
const tokenCache = new Map<string, CachedPrincipal>()

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex")
}

function sanitizeScopeKey(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 48)
  return clean || "user"
}

export function clearAccountAuthCache(): void {
  tokenCache.clear()
}

export function createPrincipalAuthenticator(options: AccountAuthVerifierOptions) {
  const staticToken = options.staticApiToken.trim()
  const ownerEmail = (options.ownerEmail ?? "").trim().toLowerCase()
  const origin = (options.openAgentsOrigin ?? "https://openagents.com").replace(/\/+$/, "")
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  return async function authenticateBearer(
    bearer: string | null
  ): Promise<AuthenticatedPrincipal | null> {
    const token = bearer?.trim() ?? ""
    if (!token) return null

    // 1. Static owner API token (CLI lift script / headless automation)
    if (staticToken && timingSafeTokenEqual(token, staticToken)) {
      return {
        scopeId: "default",
        accountId: ownerEmail || "owner",
        email: ownerEmail || null,
        authKind: "api-token"
      }
    }

    // 2. Check 5-minute in-memory verification cache
    const cacheKey = hashToken(token)
    const cached = tokenCache.get(cacheKey)
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.principal
    }

    // 3. Verify OpenAgents WorkOS / account Bearer token via `openagents.com/api/auth/me`
    try {
      const res = await fetchImpl(`${origin}/api/auth/me`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`
        }
      })
      if (!res.ok) {
        return null
      }
      const me = (await res.json()) as {
        readonly email?: string | undefined
        readonly account?: string | undefined
        readonly accountId?: string | undefined
        readonly id?: string | undefined
        readonly principal?: {
          readonly accountId?: string | undefined
          readonly email?: string | undefined
          readonly id?: string | undefined
        } | undefined
        readonly user?: {
          readonly id?: string | undefined
          readonly email?: string | undefined
        } | undefined
      }
      const email = (
        me.principal?.email ??
        me.user?.email ??
        me.email ??
        ""
      )
        .trim()
        .toLowerCase()
      const accountId = (
        me.principal?.accountId ??
        me.principal?.id ??
        me.user?.id ??
        me.accountId ??
        me.account ??
        me.id ??
        email
      ).trim()

      if (!accountId && !email) {
        return null
      }

      const isOwner = Boolean(ownerEmail && email && email === ownerEmail)
      const scopeId = isOwner
        ? "default"
        : `u_${sanitizeScopeKey(accountId)}_${hashToken(accountId).slice(0, 8)}`

      const principal: AuthenticatedPrincipal = {
        scopeId,
        accountId: accountId || email,
        email: email || null,
        authKind: "openagents-account"
      }
      tokenCache.set(cacheKey, {
        principal,
        expiresAtMs: Date.now() + CACHE_TTL_MS
      })
      return principal
    } catch (_err) {
      return null
    }
  }
}
