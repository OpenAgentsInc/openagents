/**
 * Opt-in Mode-2 `CloudAccountSource` (`source.kind = "cloud_account"`) for Psionic Code Mobile (Issue 15046).
 *
 * Capabilities:
 * 1. WorkOS AuthKit PKCE (`auth.startOAuthPkce`) + Passkey `PRF` (`auth.passkeyPrf`) `OA3E v3`
 *    key-ring unwrap persisted in hardware Keychain / AndroidKeyStore (`auth.cloudVault`).
 * 2. Strict Mode-1 Isolation: when `cloudVault === null` (not logged in to Mode 2),
 *    ZERO network requests are ever sent to `https://openagents.com`.
 * 3. Decrypts `OA3E v3` mirrored `SessionHost` summaries & full transcripts when paired
 *    laptops are offline / lid-closed, deduplicating by `(originHostId, originSessionId)`.
 * 4. 1-tap `Continue in Cloud`: hydrates repo + transcript + optional `handoffCheckpoint`
 *    into `oa-sandbox:trixie-coax` and routes 100% of inference via `https://openagents.com/api/v1`.
 */
import {
  CLIENT_VAULT_SECRET_CREDENTIAL_ID,
  ContinueMirroredSessionInCloudResponse,
  decodeMirrorBase64Url,
  deriveKekFromPasskeyPrf,
  encodeMirrorBase64Url,
  formatClientSyncRecoveryCode,
  formatUsdCreditsFromMicros,
  makeCanonicalOriginKey,
  mergeHybridWorkspaceInbox,
  openOa3eV3Json,
  parseClientSyncRecoveryCode,
  unwrapMirrorKeyWithKek,
  type CloudMirrorKeyRingWire,
  type CloudMirroredSessionWire,
  type CloudMirrorSummaryPayload,
  type CloudMirrorTranscriptItem,
  type CloudMirrorTranscriptPayload,
  type CloudSandboxSessionInput,
  type DecryptedMirroredSessionView,
  type LivePairedSessionInput,
  type UnifiedHybridSessionRow
} from "@openagentsinc/shared/cloud-mirror.ts"
import {
  invokeMobileBridgeRpc,
  isNativeMobileBridgeAvailable,
  type MobileBridgeRpcMethod,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileCloudVaultRecord,
  type PairedHostSummary
} from "./bridge.ts"

export const DEFAULT_CLOUD_ORIGIN = "https://openagents.com" as const
export const DEFAULT_CLOUD_MODEL = "openagents/pq4a" as const
const WORKOS_AUTHORIZE_URL = "https://api.workos.com/user_management/authorize" as const

export {
  CLIENT_VAULT_SECRET_CREDENTIAL_ID,
  formatClientSyncRecoveryCode,
  formatUsdCreditsFromMicros,
  makeCanonicalOriginKey,
  mergeHybridWorkspaceInbox,
  parseClientSyncRecoveryCode,
  type CloudMirrorTranscriptItem,
  type CloudSandboxSessionInput,
  type DecryptedMirroredSessionView,
  type LivePairedSessionInput,
  type UnifiedHybridSessionRow
}

export interface CloudAccountSummaryView {
  readonly loggedIn: boolean
  readonly accountId?: string | undefined
  readonly email?: string | undefined
  readonly label?: string | undefined
  readonly origin: string
  readonly usdCreditsFormatted: string
  readonly balanceUsdMicros: number
  readonly e2eeVaultUnlocked: boolean
  readonly keyEpoch?: number | undefined
}

export interface CloudSourceDeps {
  readonly fetchImpl?: typeof fetch | undefined
  readonly invokeRpc?: (
    method: MobileBridgeRpcMethod,
    params?: MobileBridgeRpcParams
  ) => Promise<MobileBridgeRpcResult>
  readonly defaultOrigin?: string | undefined
}

export function resolveCloudSandboxModel(raw: string | undefined): string {
  const clean = (raw ?? "").trim()
  if (!clean || clean.startsWith("local/") || !clean.includes("/")) {
    return DEFAULT_CLOUD_MODEL
  }
  return clean
}

function normalizeOrigin(raw: string | undefined): string {
  const clean = (raw ?? DEFAULT_CLOUD_ORIGIN).trim().replace(/\/+$/, "")
  return clean.length > 0 ? clean : DEFAULT_CLOUD_ORIGIN
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer)
  return new Uint8Array(digest)
}

function randomBase64Url(byteLen: number): string {
  return encodeMirrorBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(byteLen)))
}

export class CloudAccountSource {
  private readonly fetchFn: typeof fetch
  private readonly rpc: (
    method: MobileBridgeRpcMethod,
    params?: MobileBridgeRpcParams
  ) => Promise<MobileBridgeRpcResult>
  private readonly defaultOrigin: string
  private cachedVault: MobileCloudVaultRecord | null = null
  private cachedMirroredByKey = new Map<string, DecryptedMirroredSessionView>()
  private cachedSandboxes: ReadonlyArray<CloudSandboxSessionInput> = []

  constructor(deps: CloudSourceDeps = {}) {
    this.rpc = deps.invokeRpc ?? invokeMobileBridgeRpc
    this.defaultOrigin = normalizeOrigin(deps.defaultOrigin)
    this.fetchFn =
      deps.fetchImpl ??
      (async (input, init) => {
        if (!isNativeMobileBridgeAvailable()) {
          return globalThis.fetch(input, init)
        }
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url
        const parsed = new URL(rawUrl)
        const headers = new Headers(init?.headers)
        const authHeader = headers.get("authorization") ?? ""
        const bearerOverride = authHeader.toLowerCase().startsWith("bearer ")
          ? authHeader.slice(7).trim()
          : undefined
        const queryObj: Record<string, string> = {}
        parsed.searchParams.forEach((v, k) => {
          queryObj[k] = v
        })
        if (bearerOverride) {
          queryObj["__bearerOverride"] = bearerOverride
        }
        const rawUpper = (init?.method ?? "GET").toUpperCase()
        const rpcMethod: "GET" | "POST" | "PUT" | "DELETE" =
          rawUpper === "POST" || rawUpper === "PUT" || rawUpper === "DELETE" ? rawUpper : "GET"
        const res = await this.rpc("transport.request", {
          hostId: "__cloud__",
          method: rpcMethod,
          path: parsed.pathname,
          ...(Object.keys(queryObj).length > 0 ? { query: queryObj } : {}),
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
          timeoutMs: 45_000
        })
        const rawStatus = res.status ?? 502
        const safeStatus = rawStatus >= 200 && rawStatus <= 599 ? rawStatus : 502
        const nullBodyStatus = safeStatus === 204 || safeStatus === 205 || safeStatus === 304
        return new Response(nullBodyStatus ? null : (res.body ?? ""), {
          status: safeStatus,
          headers: { "content-type": "application/json" }
        })
      })
  }

  getVaultSnapshot(): MobileCloudVaultRecord | null {
    return this.cachedVault
  }

  getAccountSummary(): CloudAccountSummaryView {
    const v = this.cachedVault
    if (!v) {
      return {
        loggedIn: false,
        origin: this.defaultOrigin,
        usdCreditsFormatted: "$0.00",
        balanceUsdMicros: 0,
        e2eeVaultUnlocked: false
      }
    }
    const micros =
      typeof v.balanceUsdMicros === "number" && Number.isFinite(v.balanceUsdMicros)
        ? Math.max(0, v.balanceUsdMicros)
        : 0
    return {
      loggedIn: true,
      accountId: v.accountId,
      email: v.email,
      label: v.label || v.email,
      origin: v.origin,
      usdCreditsFormatted: formatUsdCreditsFromMicros(micros),
      balanceUsdMicros: micros,
      e2eeVaultUnlocked: Boolean(v.mirrorKeyBase64Url),
      keyEpoch: v.keyEpoch
    }
  }

  getCachedMirroredSessions(): ReadonlyArray<DecryptedMirroredSessionView> {
    return [...this.cachedMirroredByKey.values()]
  }

  getCachedSandboxSessions(): ReadonlyArray<CloudSandboxSessionInput> {
    return this.cachedSandboxes
  }

  /**
   * Loads persisted Mode-2 session from Keychain / Keystore (`auth.cloudVault`).
   * Makes ZERO network calls when logged out (strict Mode-1 zero-cloud isolation).
   */
  async hydrateFromVault(): Promise<CloudAccountSummaryView> {
    const res = await this.rpc("auth.cloudVault", { vaultAction: "get" })
    this.cachedVault = res.cloudVault ?? null
    return this.getAccountSummary()
  }

  private async unwrapMirrorKeyForAccount(options: {
    readonly origin: string
    readonly accountId: string
    readonly accessToken: string
    readonly clientSyncSecretBase64Url?: string | undefined
  }): Promise<{ readonly mirrorKeyBase64Url?: string; readonly keyEpoch?: number }> {
    const ringRes = await this.fetchFn(`${options.origin}/api/v1/cloud-mirror/key-ring`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${options.accessToken}`
      }
    })
    if (!ringRes.ok) return {}
    const ringJson = JSON.parse(await ringRes.text()) as {
      readonly keyRing?: CloudMirrorKeyRingWire | null
    }
    const ring = ringJson.keyRing
    if (!ring) return {}

    const preferHardwarePasskey =
      ring.credentialId !== undefined &&
      ring.credentialId !== CLIENT_VAULT_SECRET_CREDENTIAL_ID &&
      ring.credentialId !== "account-hkdf-v1"
    const effectiveClientSecret =
      options.clientSyncSecretBase64Url ?? this.cachedVault?.clientSyncSecretBase64Url

    const prfRes = await this.rpc("auth.passkeyPrf", {
      rpId: new URL(options.origin).hostname,
      accountId: options.accountId,
      prfSaltBase64Url: ring.prfSaltBase64Url,
      credentialId: ring.credentialId,
      preferHardwarePasskey,
      ...(effectiveClientSecret ? { clientSyncSecretBase64Url: effectiveClientSecret } : {})
    })
    if (!prfRes.prfOutputBase64Url) return {}

    const prfBytes = decodeMirrorBase64Url(prfRes.prfOutputBase64Url)
    const saltBytes = decodeMirrorBase64Url(ring.prfSaltBase64Url)
    const kek32 = await deriveKekFromPasskeyPrf(prfBytes, saltBytes)
    const mirrorKey32 = await unwrapMirrorKeyWithKek({
      wrappedKeyBase64Url: ring.wrappedKeyBase64Url,
      ivBase64Url: ring.ivBase64Url,
      kek32,
      accountId: options.accountId
    })
    return {
      mirrorKeyBase64Url: encodeMirrorBase64Url(mirrorKey32),
      keyEpoch: ring.keyEpoch
    }
  }

  private async fetchAccountProfile(
    origin: string,
    accessToken: string
  ): Promise<{
    readonly accountId: string
    readonly email: string
    readonly label: string
    readonly balanceUsdMicros: number
  }> {
    const meRes = await this.fetchFn(`${origin}/api/auth/me`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`
      }
    })
    if (!meRes.ok) {
      throw new Error(`Authentication check failed (HTTP ${meRes.status})`)
    }
    const me = JSON.parse(await meRes.text()) as {
      readonly authenticated?: boolean | null
      readonly signedIn?: boolean | null
      readonly accountId?: string | null
      readonly account?: string | null
      readonly email?: string | null
      readonly label?: string | null
      readonly usd_credits_micros?: number | null
      readonly credits?: { readonly balanceUsdMicros?: number | null } | null
      readonly principal?: {
        readonly accountId?: string | null
        readonly email?: string | null
        readonly label?: string | null
      } | null
    }
    if (me.authenticated === false && me.signedIn === false) {
      throw new Error("OpenAgents Cloud token is not authenticated.")
    }
    const accountId = (
      me.accountId ??
      me.principal?.accountId ??
      me.account ??
      ""
    ).trim()
    if (!accountId) {
      throw new Error("Missing accountId in /api/auth/me response.")
    }
    const email = (me.email ?? me.principal?.email ?? "").trim()
    const label = (me.label ?? me.principal?.label ?? email ?? accountId).trim()
    const balanceUsdMicros =
      typeof me.credits?.balanceUsdMicros === "number"
        ? me.credits.balanceUsdMicros
        : typeof me.usd_credits_micros === "number"
          ? me.usd_credits_micros
          : 0
    return { accountId, email, label, balanceUsdMicros }
  }

  async loginWithWorkosPkce(options?: {
    readonly origin?: string | undefined
    readonly callbackScheme?: string | undefined
  }): Promise<CloudAccountSummaryView> {
    const origin = normalizeOrigin(options?.origin ?? this.defaultOrigin)
    const callbackScheme = (options?.callbackScheme ?? "psioniccode").trim() || "psioniccode"

    const cfgRes = await this.fetchFn(`${origin}/api/auth/workos/config`, {
      method: "GET",
      headers: { accept: "application/json" }
    })
    if (!cfgRes.ok) {
      throw new Error(`Unable to load WorkOS configuration (HTTP ${cfgRes.status})`)
    }
    const cfg = JSON.parse(await cfgRes.text()) as {
      readonly enabled?: boolean
      readonly client_id?: string
    }
    if (!cfg.enabled || !cfg.client_id) {
      throw new Error("WorkOS AuthKit is not enabled on this server.")
    }

    const codeVerifier = randomBase64Url(32)
    const codeChallenge = encodeMirrorBase64Url(
      await sha256Bytes(new TextEncoder().encode(codeVerifier))
    )
    const stateNonce = randomBase64Url(24)
    const expectedState = `oa_mobile:${callbackScheme}:${stateNonce}`
    const redirectUri = `${origin}/api/auth/workos/callback`

    const authUrl = new URL(WORKOS_AUTHORIZE_URL)
    authUrl.searchParams.set("client_id", cfg.client_id)
    authUrl.searchParams.set("redirect_uri", redirectUri)
    authUrl.searchParams.set("response_type", "code")
    authUrl.searchParams.set("provider", "authkit")
    authUrl.searchParams.set("state", expectedState)
    authUrl.searchParams.set("code_challenge", codeChallenge)
    authUrl.searchParams.set("code_challenge_method", "S256")

    const pkceRes = await this.rpc("auth.startOAuthPkce", {
      authorizeUrl: authUrl.toString(),
      callbackScheme
    })
    const callbackUrlStr = pkceRes.callbackUrl?.trim() ?? ""
    if (!callbackUrlStr) {
      throw new Error("Login did not return a callback URL.")
    }
    const callbackUrl = new URL(callbackUrlStr)
    const returnedError =
      callbackUrl.searchParams.get("error_description") ?? callbackUrl.searchParams.get("error")
    if (returnedError) {
      throw new Error(`Login failed: ${returnedError}`)
    }
    const returnedState = callbackUrl.searchParams.get("state") ?? ""
    if (returnedState !== expectedState) {
      throw new Error("OAuth state mismatch.")
    }
    const code = (callbackUrl.searchParams.get("code") ?? "").trim()
    if (!code) {
      throw new Error("Missing authorization code in callback.")
    }

    const exRes = await this.fetchFn(`${origin}/api/auth/workos/exchange`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        code,
        code_verifier: codeVerifier
      })
    })
    const exText = await exRes.text()
    if (!exRes.ok) {
      throw new Error(`Token exchange failed (HTTP ${exRes.status})`)
    }
    const ex = JSON.parse(exText) as {
      readonly access_token?: string
      readonly refresh_token?: string
      readonly expires_in?: number
    }
    if (!ex.access_token) {
      throw new Error("Missing access_token in WorkOS exchange response.")
    }

    return this.completeVaultLogin({
      origin,
      accessToken: ex.access_token,
      refreshToken: ex.refresh_token,
      expiresAtMs:
        typeof ex.expires_in === "number" ? Date.now() + ex.expires_in * 1000 : undefined
    })
  }

  async loginWithAccessToken(options: {
    readonly accessToken: string
    readonly origin?: string | undefined
    readonly refreshToken?: string | undefined
    readonly clientSyncSecretBase64Url?: string | undefined
  }): Promise<CloudAccountSummaryView> {
    const origin = normalizeOrigin(options.origin ?? this.defaultOrigin)
    return this.completeVaultLogin({
      origin,
      accessToken: options.accessToken.trim(),
      refreshToken: options.refreshToken,
      clientSyncSecretBase64Url: options.clientSyncSecretBase64Url
    })
  }

  /**
   * Imports a 256-bit client-only sync secret (`oasync1...` recovery code or
   * `psioniccode://sync-key?...` QR URI) into the hardware vault so paired devices
   * unwrap `OA3E v3` key-rings with zero server knowledge.
   */
  async importSyncRecoveryCode(rawCodeOrUri: string): Promise<boolean> {
    const parsed = parseClientSyncRecoveryCode(rawCodeOrUri)
    if (!parsed) return false
    const secretB64 = encodeMirrorBase64Url(parsed.clientSecret32)
    const mirrorB64 = parsed.mirrorKey32 ? encodeMirrorBase64Url(parsed.mirrorKey32) : undefined
    if (!this.cachedVault) return false

    let resolvedMirrorB64 = mirrorB64
    let resolvedEpoch = parsed.keyEpoch ?? this.cachedVault.keyEpoch
    if (!resolvedMirrorB64) {
      try {
        const unwrapped = await this.unwrapMirrorKeyForAccount({
          origin: this.cachedVault.origin,
          accountId: this.cachedVault.accountId,
          accessToken: this.cachedVault.accessToken,
          clientSyncSecretBase64Url: secretB64
        })
        resolvedMirrorB64 = unwrapped.mirrorKeyBase64Url
        if (unwrapped.keyEpoch !== undefined) resolvedEpoch = unwrapped.keyEpoch
      } catch {
        // Keep imported client secret for future key-ring unlock
      }
    }

    const updated: MobileCloudVaultRecord = {
      ...this.cachedVault,
      clientSyncSecretBase64Url: secretB64,
      ...(resolvedMirrorB64 ? { mirrorKeyBase64Url: resolvedMirrorB64 } : {}),
      ...(resolvedEpoch !== undefined ? { keyEpoch: resolvedEpoch } : {})
    }
    this.cachedVault = updated
    await this.rpc("auth.cloudVault", { vaultAction: "set", cloudVault: updated })
    return true
  }

  private async completeVaultLogin(input: {
    readonly origin: string
    readonly accessToken: string
    readonly refreshToken?: string | undefined
    readonly expiresAtMs?: number | undefined
    readonly clientSyncSecretBase64Url?: string | undefined
  }): Promise<CloudAccountSummaryView> {
    const profile = await this.fetchAccountProfile(input.origin, input.accessToken)
    const effectiveSecret =
      input.clientSyncSecretBase64Url ?? this.cachedVault?.clientSyncSecretBase64Url
    let mirrorKeyBase64Url: string | undefined
    let keyEpoch: number | undefined
    try {
      const unwrapped = await this.unwrapMirrorKeyForAccount({
        origin: input.origin,
        accountId: profile.accountId,
        accessToken: input.accessToken,
        clientSyncSecretBase64Url: effectiveSecret
      })
      mirrorKeyBase64Url = unwrapped.mirrorKeyBase64Url
      keyEpoch = unwrapped.keyEpoch
    } catch {
      // Account may not have any Mode-2 mirrored hosts yet; Cloud Sandboxes still work
    }

    const record: MobileCloudVaultRecord = {
      accountId: profile.accountId,
      email: profile.email,
      label: profile.label,
      origin: input.origin,
      accessToken: input.accessToken,
      ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}),
      ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
      ...(effectiveSecret ? { clientSyncSecretBase64Url: effectiveSecret } : {}),
      ...(mirrorKeyBase64Url ? { mirrorKeyBase64Url } : {}),
      ...(keyEpoch !== undefined ? { keyEpoch } : {}),
      balanceUsdMicros: profile.balanceUsdMicros
    }
    await this.rpc("auth.cloudVault", {
      vaultAction: "set",
      cloudVault: record
    })
    this.cachedVault = record
    return this.getAccountSummary()
  }

  async logout(): Promise<CloudAccountSummaryView> {
    const prev = this.cachedVault
    this.cachedVault = null
    this.cachedMirroredByKey.clear()
    this.cachedSandboxes = []
    await this.rpc("auth.cloudVault", { vaultAction: "clear" })
    if (prev?.accessToken) {
      try {
        await this.fetchFn(`${prev.origin}/api/auth/revoke`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${prev.accessToken}`
          },
          body: JSON.stringify({ token: prev.accessToken })
        })
      } catch {
        // Ignore network errors after local vault wipe
      }
    }
    return this.getAccountSummary()
  }

  private async ensureMirrorKeyBytes(vault: MobileCloudVaultRecord): Promise<Uint8Array | null> {
    if (vault.mirrorKeyBase64Url) {
      try {
        const bytes = decodeMirrorBase64Url(vault.mirrorKeyBase64Url)
        if (bytes.byteLength === 32) return bytes
      } catch {
        // Fall through to re-unwrap
      }
    }
    try {
      const unwrapped = await this.unwrapMirrorKeyForAccount({
        origin: vault.origin,
        accountId: vault.accountId,
        accessToken: vault.accessToken
      })
      if (unwrapped.mirrorKeyBase64Url) {
        const updated: MobileCloudVaultRecord = {
          ...vault,
          mirrorKeyBase64Url: unwrapped.mirrorKeyBase64Url,
          ...(unwrapped.keyEpoch !== undefined ? { keyEpoch: unwrapped.keyEpoch } : {})
        }
        this.cachedVault = updated
        await this.rpc("auth.cloudVault", { vaultAction: "set", cloudVault: updated })
        return decodeMirrorBase64Url(unwrapped.mirrorKeyBase64Url)
      }
    } catch {
      return null
    }
    return null
  }

  /**
   * Refreshes Mode-2 `OA3E v3` mirrored host sessions and Cloud Sandbox conversations.
   * When logged out (Mode 1), immediately returns empty arrays with ZERO network calls.
   */
  async refreshCloudSessions(): Promise<{
    readonly mirroredSessions: ReadonlyArray<DecryptedMirroredSessionView>
    readonly cloudSandboxSessions: ReadonlyArray<CloudSandboxSessionInput>
  }> {
    const vault = this.cachedVault
    if (!vault) {
      return { mirroredSessions: [], cloudSandboxSessions: [] }
    }

    const headers = {
      accept: "application/json",
      authorization: `Bearer ${vault.accessToken}`
    }

    const [mirrorRes, convRes, profileRes] = await Promise.all([
      this.fetchFn(`${vault.origin}/api/v1/cloud-mirror/sessions?limit=50`, {
        method: "GET",
        headers
      }),
      this.fetchFn(`${vault.origin}/api/v1/conversations?limit=30`, {
        method: "GET",
        headers
      }),
      this.fetchAccountProfile(vault.origin, vault.accessToken).catch(() => null)
    ])

    if (profileRes && profileRes.balanceUsdMicros !== vault.balanceUsdMicros) {
      const nextVault: MobileCloudVaultRecord = {
        ...vault,
        balanceUsdMicros: profileRes.balanceUsdMicros
      }
      this.cachedVault = nextVault
      await this.rpc("auth.cloudVault", { vaultAction: "set", cloudVault: nextVault })
    }

    const decryptedList: Array<DecryptedMirroredSessionView> = []
    if (mirrorRes.ok) {
      const mirrorJson = JSON.parse(await mirrorRes.text()) as {
        readonly sessions?: ReadonlyArray<CloudMirroredSessionWire>
      }
      const rawSessions = mirrorJson.sessions ?? []
      if (rawSessions.length > 0) {
        const key32 = await this.ensureMirrorKeyBytes(this.cachedVault ?? vault)
        if (key32) {
          for (const wire of rawSessions) {
            const canonicalKey = makeCanonicalOriginKey(wire.originHostId, wire.originSessionId)
            try {
              const summary = await openOa3eV3Json<CloudMirrorSummaryPayload>({
                wireBase64Url: wire.oa3eSummaryWire,
                sessionId: canonicalKey,
                sessionKey32: key32
              })
              const prevCached = this.cachedMirroredByKey.get(canonicalKey)
              const view: DecryptedMirroredSessionView = {
                originHostId: wire.originHostId,
                originSessionId: wire.originSessionId,
                hostName: wire.hostName,
                platform: wire.platform,
                harness: wire.harness,
                title: summary.title,
                cwd: summary.cwd,
                gitBranch: summary.gitBranch,
                gitRepoUrl: summary.gitRepoUrl,
                model: summary.model,
                status: summary.status,
                turns: summary.turns,
                latestSeq: summary.latestSeq,
                updatedAt: summary.updatedAt,
                updatedAtMs: wire.updatedAtMs,
                items: prevCached?.items ?? [],
                handoffCheckpoint: wire.handoffCheckpoint,
                continuedConversationId: wire.continuedConversationId
              }
              this.cachedMirroredByKey.set(canonicalKey, view)
              decryptedList.push(view)
            } catch {
              // Skip envelopes encrypted under an unknown key epoch
            }
          }
        }
      }
    }

    const sandboxes: Array<CloudSandboxSessionInput> = []
    if (convRes.ok) {
      const convJson = JSON.parse(await convRes.text()) as {
        readonly conversations?: ReadonlyArray<{
          readonly id?: string
          readonly title?: string
          readonly workspace?: string
          readonly updatedAtMs?: number
          readonly revision?: number
          readonly executionTarget?: string
        }>
      }
      for (const c of convJson.conversations ?? []) {
        if (!c.id) continue
        if (c.executionTarget && c.executionTarget !== "cloud") continue
        const updatedAt = new Date(c.updatedAtMs ?? Date.now()).toISOString()
        sandboxes.push({
          conversationId: c.id,
          title: (c.title ?? "").trim() || "Cloud Sandbox",
          status: "idle",
          model: DEFAULT_CLOUD_MODEL,
          cwd: (c.workspace ?? "").trim() || "cloud-sandbox",
          updatedAt,
          turns: c.revision ?? 0
        })
      }
    }
    this.cachedSandboxes = sandboxes

    return {
      mirroredSessions: decryptedList,
      cloudSandboxSessions: sandboxes
    }
  }

  async loadMirroredSessionDetail(
    originHostId: string,
    originSessionId: string
  ): Promise<DecryptedMirroredSessionView> {
    const expectedHostId = originHostId.trim()
    const expectedSessionId = originSessionId.trim()
    if (!expectedHostId || !expectedSessionId) {
      throw new Error("Missing originHostId or originSessionId.")
    }
    const vault = this.cachedVault
    if (!vault) {
      throw new Error("Log in to OpenAgents Cloud to view mirrored sessions.")
    }
    const key32 = await this.ensureMirrorKeyBytes(vault)
    if (!key32) {
      throw new Error("Unable to unlock OA3E v3 mirror key.")
    }
    const res = await this.fetchFn(
      `${vault.origin}/api/v1/cloud-mirror/sessions/${encodeURIComponent(expectedHostId)}/${encodeURIComponent(expectedSessionId)}`,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${vault.accessToken}`
        }
      }
    )
    if (!res.ok) {
      throw new Error(`Mirrored session fetch failed (HTTP ${res.status})`)
    }
    const body = JSON.parse(await res.text()) as {
      readonly session?: CloudMirroredSessionWire
    }
    const wire = body.session
    if (
      !wire ||
      typeof wire.originHostId !== "string" ||
      typeof wire.originSessionId !== "string" ||
      wire.originHostId.trim() !== expectedHostId ||
      wire.originSessionId.trim() !== expectedSessionId
    ) {
      throw new Error(
        `Cross-session replay rejected: expected (${expectedHostId}, ${expectedSessionId}) but received (${wire?.originHostId ?? "unknown"}, ${wire?.originSessionId ?? "unknown"}).`
      )
    }
    const canonicalKey = makeCanonicalOriginKey(expectedHostId, expectedSessionId)
    if (!wire.oa3eTranscriptWire) {
      throw new Error("Mirrored session has no encrypted transcript payload.")
    }
    const transcript = await openOa3eV3Json<CloudMirrorTranscriptPayload>({
      wireBase64Url: wire.oa3eTranscriptWire,
      sessionId: canonicalKey,
      sessionKey32: key32
    })
    if (
      (transcript.originHostId !== undefined && transcript.originHostId.trim() !== expectedHostId) ||
      (transcript.originSessionId !== undefined &&
        transcript.originSessionId.trim() !== expectedSessionId)
    ) {
      throw new Error("Cross-session transcript payload identity mismatch rejected.")
    }
    const view: DecryptedMirroredSessionView = {
      originHostId: expectedHostId,
      originSessionId: expectedSessionId,
      hostName: wire.hostName,
      platform: wire.platform,
      harness: wire.harness,
      title: transcript.summary.title,
      cwd: transcript.summary.cwd,
      gitBranch: transcript.summary.gitBranch,
      gitRepoUrl: transcript.summary.gitRepoUrl,
      model: transcript.summary.model,
      status: transcript.summary.status,
      turns: transcript.summary.turns,
      latestSeq: transcript.summary.latestSeq,
      updatedAt: transcript.summary.updatedAt,
      updatedAtMs: wire.updatedAtMs,
      items: transcript.items,
      handoffCheckpoint: wire.handoffCheckpoint,
      continuedConversationId: wire.continuedConversationId
    }
    this.cachedMirroredByKey.set(canonicalKey, view)
    return view
  }

  /**
   * 1-tap `Continue in Cloud`: hydrates a sleeping computer's mirrored session + optional
   * `handoffCheckpoint` into `oa-sandbox:trixie-coax` and, when `prompt` is provided, runs a
   * live turn routed 100% through `${origin}/api/v1/chat/completions`.
   */
  async continueInCloud(input: {
    readonly originHostId: string
    readonly originSessionId: string
    readonly prompt?: string | undefined
    readonly model?: string | undefined
  }): Promise<{
    readonly conversationId: string
    readonly sandboxImage: string
    readonly items: ReadonlyArray<CloudMirrorTranscriptItem>
    readonly assistantReply?: string | undefined
  }> {
    const vault = this.cachedVault
    if (!vault) {
      throw new Error("Log in to OpenAgents Cloud before continuing in Cloud.")
    }
    const canonicalKey = makeCanonicalOriginKey(input.originHostId, input.originSessionId)
    let detail = this.cachedMirroredByKey.get(canonicalKey)
    if (!detail || detail.items.length === 0) {
      detail = await this.loadMirroredSessionDetail(input.originHostId, input.originSessionId)
    }

    const model = resolveCloudSandboxModel(input.model)
    const contRes = await this.fetchFn(`${vault.origin}/api/v1/cloud-mirror/continue`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${vault.accessToken}`
      },
      body: JSON.stringify({
        originHostId: detail.originHostId,
        originSessionId: detail.originSessionId,
        title: detail.title,
        cwd: detail.cwd,
        model,
        decryptedItems: detail.items,
        ...(detail.handoffCheckpoint ? { handoffCheckpoint: detail.handoffCheckpoint } : {})
      })
    })
    const contRaw = await contRes.text()
    if (!contRes.ok) {
      throw new Error(`Continue in Cloud failed (HTTP ${contRes.status}): ${contRaw.slice(0, 200)}`)
    }
    const contParsed = JSON.parse(contRaw) as typeof ContinueMirroredSessionInCloudResponse.Type
    const updatedDetail: DecryptedMirroredSessionView = {
      ...detail,
      continuedConversationId: contParsed.conversationId
    }
    this.cachedMirroredByKey.set(canonicalKey, updatedDetail)

    let nextItems: Array<CloudMirrorTranscriptItem> = [...detail.items]
    let assistantReply: string | undefined
    const trimmedPrompt = (input.prompt ?? "").trim()
    if (trimmedPrompt.length > 0) {
      const turnRes = await this.sendCloudSandboxPrompt({
        conversationId: contParsed.conversationId,
        historyItems: nextItems,
        prompt: trimmedPrompt,
        model,
        cwd: detail.cwd
      })
      nextItems = [...turnRes.items]
      assistantReply = turnRes.assistantReply
    }

    return {
      conversationId: contParsed.conversationId,
      sandboxImage: contParsed.sandboxImage,
      items: nextItems,
      ...(assistantReply !== undefined ? { assistantReply } : {})
    }
  }

  /**
   * Executes a live turn on a Cloud Sandbox conversation strictly via `${origin}/api/v1/chat/completions`
   * (`https://openagents.com/api/v1`) and syncs the turn events to `/api/v1/sync`.
   */
  async sendCloudSandboxPrompt(input: {
    readonly conversationId: string
    readonly historyItems: ReadonlyArray<CloudMirrorTranscriptItem>
    readonly prompt: string
    readonly model?: string | undefined
    readonly cwd?: string | undefined
  }): Promise<{
    readonly assistantReply: string
    readonly items: ReadonlyArray<CloudMirrorTranscriptItem>
  }> {
    const vault = this.cachedVault
    if (!vault) {
      throw new Error("Log in to OpenAgents Cloud to send Cloud Sandbox prompts.")
    }
    let model = resolveCloudSandboxModel(input.model)
    const messages: Array<{ readonly role: "system" | "user" | "assistant"; readonly content: string }> = [
      {
        role: "system",
        content: `You are Psionic Code running inside OpenAgents Cloud Sandbox (oa-sandbox:trixie-coax, workspace ${input.cwd ?? "cloud-sandbox"}). Be concise and accurate.`
      }
    ]
    for (const item of input.historyItems) {
      if (item.kind === "user") {
        messages.push({ role: "user", content: item.text })
      } else if (item.kind === "assistant") {
        messages.push({ role: "assistant", content: item.text })
      }
    }
    messages.push({ role: "user", content: input.prompt })

    const postCompletion = (targetModel: string) =>
      this.fetchFn(`${vault.origin}/api/v1/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${vault.accessToken}`
        },
        body: JSON.stringify({
          model: targetModel,
          stream: false,
          messages
        })
      })

    let completionRes = await postCompletion(model)
    if (
      (completionRes.status === 400 || completionRes.status === 404) &&
      model !== DEFAULT_CLOUD_MODEL
    ) {
      model = DEFAULT_CLOUD_MODEL
      completionRes = await postCompletion(model)
    }
    const completionRaw = await completionRes.text()
    if (!completionRes.ok) {
      throw new Error(
        `Cloud /api/v1 inference failed (HTTP ${completionRes.status}): ${completionRaw.slice(0, 200)}`
      )
    }
    const completionJson = JSON.parse(completionRaw) as {
      readonly choices?: ReadonlyArray<{
        readonly message?: { readonly content?: string }
      }>
    }
    const assistantReply =
      (completionJson.choices?.[0]?.message?.content ?? "").trim() || "(No response)"

    const nowMs = Date.now()
    const turnId = `turn_${nowMs.toString(36)}`
    await this.fetchFn(`${vault.origin}/api/v1/sync`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${vault.accessToken}`
      },
      body: JSON.stringify({
        operation: `sync_${turnId}`,
        conversation: input.conversationId,
        turn: turnId,
        compute: "sandbox",
        model,
        workspace: input.cwd ?? "cloud-sandbox",
        sourceDevice: "psionic-mobile",
        events: [
          {
            turn: turnId,
            sequence: 1,
            kind: "user_message",
            text: input.prompt,
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model,
            costMsat: 0,
            createdAtMs: nowMs
          },
          {
            turn: turnId,
            sequence: 2,
            kind: "text_delta",
            text: assistantReply,
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model,
            costMsat: 0,
            createdAtMs: nowMs + 1
          },
          {
            turn: turnId,
            sequence: 3,
            kind: "completed",
            text: "",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model,
            costMsat: 0,
            stopReason: "end_turn",
            createdAtMs: nowMs + 2
          }
        ]
      })
    }).catch(() => undefined)

    const userItem: CloudMirrorTranscriptItem = {
      id: `u_${nowMs}`,
      kind: "user",
      text: input.prompt,
      createdAt: new Date(nowMs).toISOString()
    }
    const assistantItem: CloudMirrorTranscriptItem = {
      id: `a_${nowMs + 1}`,
      kind: "assistant",
      text: assistantReply,
      createdAt: new Date(nowMs + 1).toISOString()
    }
    return {
      assistantReply,
      items: [...input.historyItems, userItem, assistantItem]
    }
  }

  mergeInbox(input: {
    readonly pairedHosts: ReadonlyArray<PairedHostSummary>
    readonly liveSessions: ReadonlyArray<LivePairedSessionInput>
  }): ReadonlyArray<UnifiedHybridSessionRow> {
    return mergeHybridWorkspaceInbox({
      pairedHosts: input.pairedHosts,
      liveSessions: input.liveSessions,
      mirroredSessions: this.getCachedMirroredSessions(),
      cloudSandboxSessions: this.cachedSandboxes
    })
  }
}
