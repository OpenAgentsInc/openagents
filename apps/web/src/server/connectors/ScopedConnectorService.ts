import { createSign, randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import { serverFetchCompat } from "../http/effectHttp.ts"
import {
  defaultAccessModeForVisibility,
  defaultScopesForProvider,
  defaultVisibilityForScope,
  isScopedOAuthProviderKind,
  sanitizeMountAlias,
  SCOPED_OAUTH_PROVIDERS,
  validateConnectorMountPolicy,
  type BrowsableResourceItem,
  type ConnectorAccessMode,
  type ConnectorMountRecord,
  type ConnectorScope,
  type DriveFileSummary,
  type DriveSyncSummary,
  type EffectiveProjectConnectorsResponse,
  type GoogleDriveResourceFilter,
  type OAuthConnectionPublicRecord,
  type PatchConnectorMountRequest,
  type RegisterServiceAccountRequest,
  type ScopedOAuthProviderKind,
  type StartScopedOAuthRequest,
  type UpsertConnectorMountRequest
} from "@openagentsinc/shared/scoped-connectors.ts"
import { extractExtension } from "@openagentsinc/shared/composer.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "../ConvexAdminClient.ts"
import { DocumentText, type DocumentTextServiceApi } from "../DocumentText.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  type ProviderVaultKeyRing
} from "../ProviderVaultCrypto.ts"
import {
  GoogleDriveError,
  makeGoogleDriveAdapter,
  type GoogleDriveAdapterApi,
  type GoogleDriveFetchFn
} from "./GoogleDriveAdapter.ts"
import { DropboxError, makeDropboxAdapter } from "./DropboxAdapter.ts"
import {
  computePkceChallengeS256,
  decryptOAuthBundle,
  decryptOAuthStateEnvelope,
  encryptOAuthBundle,
  encryptOAuthStateEnvelope,
  makeConvexScopedConnectorBackend,
  makeMemoryScopedConnectorBackend,
  parseOAuthTokenErrorBody,
  parseStoredResourceFilter,
  resolveOAuthClientId,
  resolveOAuthClientSecret,
  ScopedConnectorError,
  toPublicConnectionRecord,
  type ScopedConnectorBackend,
  type StoredConnectionRow,
  type StoredMountRow,
  type StoredSyncedFileRow,
  type StoredTokenBundle
} from "./ScopedConnectorStore.ts"

export { ScopedConnectorError, type StoredSyncedFileRow } from "./ScopedConnectorStore.ts"

interface PendingPkceTx {
  readonly state: string
  readonly accountId: string
  readonly ownerScope: ConnectorScope
  readonly ownerId: string
  readonly provider: ScopedOAuthProviderKind
  readonly codeVerifier: string
  readonly redirectUri: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly returnTo?: string | undefined
  readonly expiresAtMs: number
}

const mapDriveErr = (err: GoogleDriveError): ScopedConnectorError =>
  new ScopedConnectorError(
    err.message,
    err.status,
    err.code === "forbidden_outside_mount"
      ? "forbidden_outside_mount"
      : err.code === "not_found"
        ? "not_found"
        : err.code === "file_too_large"
          ? "file_too_large"
          : err.code === "sync_conflict"
            ? "sync_conflict"
            : err.code === "invalid_input"
              ? "invalid_input"
              : "upstream_error"
  )

export interface DriveReadFileExtractionMeta {
  readonly format: string
  readonly truncated: boolean
  readonly pageCount?: number | undefined
  readonly pagesReturned?: ReadonlyArray<number> | undefined
  readonly likelyVisualOrScanned?: boolean | undefined
  readonly title?: string | undefined
  readonly author?: string | undefined
  readonly hint?: string | undefined
  readonly error?: string | undefined
}

export interface ScopedConnectorServiceOptions {
  readonly backend?: ScopedConnectorBackend | undefined
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly fetchFn?: GoogleDriveFetchFn | undefined
  readonly driveAdapter?: GoogleDriveAdapterApi | undefined
  readonly documentText?: DocumentTextServiceApi | undefined
  readonly publicOrigin?: string | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface ScopedConnectorServiceApi {
  readonly listConnections: (
    ownerScope: ConnectorScope,
    ownerId: string
  ) => Effect.Effect<ReadonlyArray<OAuthConnectionPublicRecord>, ScopedConnectorError>
  readonly getConnection: (
    connectionId: string
  ) => Effect.Effect<OAuthConnectionPublicRecord | null, ScopedConnectorError>
  readonly startOAuth: (
    callerAccountId: string,
    provider: ScopedOAuthProviderKind,
    req: StartScopedOAuthRequest & { readonly publicOrigin?: string | undefined }
  ) => Effect.Effect<
    {
      readonly provider: ScopedOAuthProviderKind
      readonly displayName: string
      readonly authorizeUrl: string
      readonly state: string
      readonly expiresAtMs: number
      readonly scopes: ReadonlyArray<string>
      readonly clientConfigured: boolean
    },
    ScopedConnectorError
  >
  readonly completeOAuth: (input: {
    readonly state: string
    readonly code: string
  }) => Effect.Effect<
    { readonly connection: OAuthConnectionPublicRecord; readonly returnTo?: string | undefined },
    ScopedConnectorError
  >
  readonly completeOAuthUrl: (
    callerAccountId: string,
    callbackUrl: string
  ) => Effect.Effect<
    { readonly connection: OAuthConnectionPublicRecord; readonly returnTo?: string | undefined },
    ScopedConnectorError
  >
  readonly registerServiceAccount: (
    callerAccountId: string,
    provider: ScopedOAuthProviderKind,
    req: RegisterServiceAccountRequest
  ) => Effect.Effect<OAuthConnectionPublicRecord, ScopedConnectorError>
  readonly revokeConnection: (
    callerAccountId: string,
    connectionId: string
  ) => Effect.Effect<{ readonly revoked: boolean; readonly disabledMountCount: number }, ScopedConnectorError>
  readonly browseResources: (
    callerAccountId: string,
    connectionId: string,
    opts?: {
      readonly parentId?: string | undefined
      readonly driveId?: string | undefined
      readonly query?: string | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<ReadonlyArray<BrowsableResourceItem>, ScopedConnectorError>
  readonly listMounts: (
    targetScope: ConnectorScope,
    targetId: string
  ) => Effect.Effect<ReadonlyArray<ConnectorMountRecord>, ScopedConnectorError>
  readonly getMount: (mountId: string) => Effect.Effect<ConnectorMountRecord | null, ScopedConnectorError>
  readonly resolveMountAuth: (callerAccountId: string | "public", mountId: string, mode: "read" | "write") => Effect.Effect<{ readonly mount: ConnectorMountRecord; readonly accessToken: string }, ScopedConnectorError>
  readonly upsertMount: (
    callerAccountId: string,
    targetScope: ConnectorScope,
    targetId: string,
    req: UpsertConnectorMountRequest
  ) => Effect.Effect<ConnectorMountRecord, ScopedConnectorError>
  readonly patchMount: (
    callerAccountId: string,
    mountId: string,
    req: PatchConnectorMountRequest
  ) => Effect.Effect<ConnectorMountRecord, ScopedConnectorError>
  readonly deleteMount: (
    callerAccountId: string,
    mountId: string
  ) => Effect.Effect<{ readonly deleted: boolean; readonly purgedSyncedFiles: number }, ScopedConnectorError>
  readonly setProjectOverride: (
    callerAccountId: string,
    projectId: string,
    teamMountId: string,
    enabled: boolean
  ) => Effect.Effect<{ readonly projectId: string; readonly teamMountId: string; readonly enabled: boolean }, ScopedConnectorError>
  readonly resolveEffectiveProjectConnectors: (input: {
    readonly callerAccountId: string | "public"
    readonly projectId: string
    readonly teamId: string | null
    readonly teamName?: string | undefined
    readonly isTeamMember?: boolean | undefined
  }) => Effect.Effect<EffectiveProjectConnectorsResponse, ScopedConnectorError>
  readonly driveListFiles: (
    callerAccountId: string | "public",
    mountId: string,
    opts?: { readonly folderId?: string | undefined; readonly pageToken?: string | undefined; readonly limit?: number | undefined }
  ) => Effect.Effect<{ readonly files: ReadonlyArray<DriveFileSummary>; readonly nextPageToken?: string | undefined }, ScopedConnectorError>
  readonly driveSearchFiles: (
    callerAccountId: string | "public",
    mountId: string,
    opts: { readonly query: string; readonly mimeType?: string | undefined; readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<DriveFileSummary>, ScopedConnectorError>
  readonly driveGetFileMetadata: (
    callerAccountId: string | "public",
    mountId: string,
    fileId: string
  ) => Effect.Effect<DriveFileSummary, ScopedConnectorError>
  readonly driveReadFile: (
    callerAccountId: string | "public",
    mountId: string,
    fileId: string,
    opts?: {
      readonly exportFormat?: string | undefined
      readonly pages?: string | undefined
      readonly includeRawBase64?: boolean | undefined
    }
  ) => Effect.Effect<
    {
      readonly file: DriveFileSummary
      readonly content: string
      readonly encoding: "utf8" | "base64"
      readonly contentType: string
      readonly byteLength: number
      readonly extractedText?: string | undefined
      readonly extraction?: DriveReadFileExtractionMeta | undefined
    },
    ScopedConnectorError
  >
  readonly driveCreateOrUpdateFile: (
    callerAccountId: string,
    mountId: string,
    input: {
      readonly parentFolderId?: string | undefined
      readonly fileId?: string | undefined
      readonly name: string
      readonly content: string
      readonly mimeType?: string | undefined
      readonly expectedModifiedTime?: string | undefined
    }
  ) => Effect.Effect<DriveFileSummary, ScopedConnectorError>
  readonly driveCreateFolder: (
    callerAccountId: string,
    mountId: string,
    input: { readonly parentFolderId?: string | undefined; readonly name: string }
  ) => Effect.Effect<DriveFileSummary, ScopedConnectorError>
  readonly driveTrashFile: (
    callerAccountId: string,
    mountId: string,
    fileId: string
  ) => Effect.Effect<{ readonly fileId: string; readonly trashed: boolean }, ScopedConnectorError>
  readonly driveSyncNow: (
    callerAccountId: string,
    mountId: string
  ) => Effect.Effect<DriveSyncSummary, ScopedConnectorError>
  readonly listSyncedFiles: (
    mountId: string
  ) => Effect.Effect<ReadonlyArray<StoredSyncedFileRow>, ScopedConnectorError>
}

const EXTRACTABLE_DRIVE_EXTENSIONS = new Set([
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".epub",
  ".rtf"
])

const EXTRACTABLE_DRIVE_MIME_TO_EXT: Readonly<Record<string, string>> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/vnd.oasis.opendocument.presentation": ".odp",
  "application/epub+zip": ".epub",
  "application/rtf": ".rtf",
  "text/rtf": ".rtf"
}

export const makeScopedConnectorService = (
  opts?: ScopedConnectorServiceOptions
): ScopedConnectorServiceApi => {
  const backend = opts?.backend ?? makeMemoryScopedConnectorBackend()
  const keyRing = opts?.keyRing ?? buildProviderVaultKeyRingFromEnv(process.env)
  const fetchFn: GoogleDriveFetchFn = opts?.fetchFn ?? ((input, init) => serverFetchCompat(input, init))
  const driveAdapter = opts?.driveAdapter ?? makeGoogleDriveAdapter(fetchFn)
  const dropboxAdapter = makeDropboxAdapter(fetchFn)
  const mapDropboxErr = (err: DropboxError): ScopedConnectorError =>
    new ScopedConnectorError(err.message, err.status, err.code)
  const documentText = opts?.documentText ?? DocumentText.make()
  const nowMs = opts?.nowMs ?? (() => Date.now())
  const defaultOrigin = (
    opts?.publicOrigin ??
    process.env["OA_PUBLIC_ORIGIN"] ??
    "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")

  const pendingPkce = new Map<string, PendingPkceTx>()
  const consumedStates = new Set<string>()
  const refreshInflight = new Map<
    string,
    Promise<
      | { readonly _tag: "Success"; readonly success: string }
      | { readonly _tag: "Failure"; readonly failure: ScopedConnectorError }
    >
  >()

  const markStateConsumed = (stateKey: string): void => {
    consumedStates.add(stateKey)
    if (consumedStates.size > 1024) {
      const oldest = consumedStates.values().next().value
      if (oldest !== undefined) consumedStates.delete(oldest)
    }
  }

  const hydrateMount = (
    row: StoredMountRow,
    extra?: {
      readonly inheritedFromTeamId?: string | undefined
      readonly inheritedFromTeamName?: string | undefined
      readonly overriddenDisabled?: boolean | undefined
    }
  ): Effect.Effect<ConnectorMountRecord, ScopedConnectorError> =>
    Effect.gen(function*() {
      const conn = yield* backend.getConnection(row.connectionId)
      const isLive =
        row.enabled &&
        conn !== null &&
        conn.status === "connected" &&
        !(extra?.overriddenDisabled === true)
      return {
        mountId: row.mountId,
        targetScope: row.targetScope,
        targetId: row.targetId,
        connectionId: row.connectionId,
        provider: row.provider,
        alias: row.alias,
        displayName: row.displayName,
        visibility: row.visibility,
        accessMode: row.accessMode,
        enabled: row.enabled,
        liveToolsMounted: isLive,
        resourceFilter: parseStoredResourceFilter(row.resourceFilterJson),
        ...(row.syncStatus !== undefined ? { syncStatus: row.syncStatus } : {}),
        ...(row.lastSyncedMs !== undefined ? { lastSyncedMs: row.lastSyncedMs } : {}),
        ...(row.syncedFileCount !== undefined ? { syncedFileCount: row.syncedFileCount } : {}),
        ...(row.syncError !== undefined ? { syncError: row.syncError } : {}),
        ...(extra?.inheritedFromTeamId ? { inheritedFromTeamId: extra.inheritedFromTeamId } : {}),
        ...(extra?.inheritedFromTeamName ? { inheritedFromTeamName: extra.inheritedFromTeamName } : {}),
        ...(extra?.overriddenDisabled !== undefined
          ? { overriddenDisabled: extra.overriddenDisabled }
          : {}),
        ...(conn ? { accountLabel: conn.accountLabel, connectionStatus: conn.status } : {}),
        createdByAccountId: row.createdByAccountId,
        createdMs: row.createdMs,
        updatedMs: row.updatedMs
      }
    })

  const mintServiceAccountAccessToken = (
    bundle: StoredTokenBundle
  ): Effect.Effect<{ readonly accessToken: string; readonly expiresAtMs: number }, ScopedConnectorError> =>
    Effect.tryPromise({
      try: async () => {
        if (!bundle.serviceAccountEmail || !bundle.serviceAccountPrivateKey) {
          throw new ScopedConnectorError("Missing service account credentials.", 500, "not_connected")
        }
        const iat = Math.floor(nowMs() / 1000)
        const exp = iat + 3600
        const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
        const claim = Buffer.from(
          JSON.stringify({
            iss: bundle.serviceAccountEmail,
            scope: bundle.scope || "https://www.googleapis.com/auth/drive",
            aud: "https://oauth2.googleapis.com/token",
            exp,
            iat
          })
        ).toString("base64url")
        const signer = createSign("RSA-SHA256")
        signer.update(`${header}.${claim}`)
        const sig = signer.sign(bundle.serviceAccountPrivateKey, "base64url")
        const body = new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: `${header}.${claim}.${sig}`
        })
        const res = await fetchFn("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: body.toString()
        })
        if (!res.ok) {
          throw new ScopedConnectorError(
            `Google service account token exchange failed (HTTP ${res.status}).`,
            502,
            "oauth_exchange_failed"
          )
        }
        const json = (await res.json()) as Record<string, unknown>
        const accessToken = typeof json["access_token"] === "string" ? json["access_token"] : ""
        if (!accessToken) {
          throw new ScopedConnectorError("Google service account returned no access_token.", 502, "oauth_exchange_failed")
        }
        const expiresIn = typeof json["expires_in"] === "number" ? json["expires_in"] : 3600
        return { accessToken, expiresAtMs: nowMs() + expiresIn * 1000 }
      },
      catch: (err) =>
        err instanceof ScopedConnectorError
          ? err
          : new ScopedConnectorError(
              `Service account token exchange failed: ${err instanceof Error ? err.message : String(err)}`,
              502,
              "oauth_exchange_failed"
            )
    })

  const runAccessTokenRefresh = (
    conn: StoredConnectionRow
  ): Effect.Effect<string, ScopedConnectorError> =>
    Effect.gen(function*() {
      const latestConn = (yield* backend.getConnection(conn.connectionId)) ?? conn
      if (latestConn.status !== "connected" || latestConn.tokenEnc.length === 0) {
        return yield* Effect.fail(
          new ScopedConnectorError(
            `Connection "${latestConn.connectionId}" is not connected (status: ${latestConn.status}).`,
            401,
            "not_connected"
          )
        )
      }
      const bundle = yield* decryptOAuthBundle(keyRing, latestConn.tokenEnc, latestConn)
      const now = nowMs()
      const needsRefresh = bundle.expiresAtMs !== null && bundle.expiresAtMs - now < 120_000
      if (!needsRefresh && bundle.accessToken.length > 0) {
        return bundle.accessToken
      }
      if (bundle.authKind === "service_account") {
        const refreshed = yield* mintServiceAccountAccessToken(bundle)
        const enc = yield* encryptOAuthBundle(
          keyRing,
          { ...bundle, accessToken: refreshed.accessToken, obtainedAtMs: now, expiresAtMs: refreshed.expiresAtMs },
          latestConn
        )
        yield* backend.upsertConnection({
          ...latestConn,
          status: "connected",
          lastError: undefined,
          tokenEnc: enc.tokenEnc,
          keyVersion: enc.keyVersion,
          expiresAtMs: refreshed.expiresAtMs,
          updatedMs: now
        })
        return refreshed.accessToken
      }
      if (!bundle.refreshToken) return bundle.accessToken

      const desc = SCOPED_OAUTH_PROVIDERS[latestConn.provider]
      const clientId = resolveOAuthClientId(latestConn.provider)
      const clientSecret = resolveOAuthClientSecret(latestConn.provider)
      const refreshAttempt = yield* Effect.tryPromise({
        try: async () => {
          const form = new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: bundle.refreshToken!,
            ...(clientId ? { client_id: clientId } : {}),
            ...(clientSecret ? { client_secret: clientSecret } : {})
          })
          const res = await fetchFn(desc.tokenEndpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: form.toString()
          })
          if (!res.ok) {
            const rawErr = await res.text().catch(() => "")
            const parsedErr = parseOAuthTokenErrorBody(rawErr)
            const detailPart = parsedErr.detail ? `, ${parsedErr.detail}` : ""
            const message =
              `OAuth token refresh failed for ${desc.shortLabel} (HTTP ${res.status}${detailPart}). ` +
              `Reconnect ${desc.shortLabel} in Settings → Connectors.`
            return {
              ok: false as const,
              httpStatus: res.status,
              oauthError: parsedErr.oauthError,
              detail: parsedErr.detail,
              message
            }
          }
          return {
            ok: true as const,
            payload: (await res.json()) as Record<string, unknown>
          }
        },
        catch: (err) =>
          err instanceof ScopedConnectorError
            ? err
            : new ScopedConnectorError("OAuth refresh network error.", 502, "oauth_exchange_failed")
      })

      if (!refreshAttempt.ok) {
        yield* Effect.logError(
          `[scoped-connectors] OAuth token refresh failed connection=${latestConn.connectionId} provider=${latestConn.provider} status=${refreshAttempt.httpStatus}${refreshAttempt.detail ? ` detail=${refreshAttempt.detail}` : ""}`
        )
        const isPermanentAuthRejection =
          refreshAttempt.httpStatus === 400 ||
          refreshAttempt.httpStatus === 401 ||
          refreshAttempt.oauthError === "invalid_grant" ||
          refreshAttempt.oauthError === "invalid_client" ||
          refreshAttempt.oauthError === "unauthorized_client"
        if (isPermanentAuthRejection) {
          yield* backend
            .upsertConnection({
              ...latestConn,
              status: "expired",
              lastError: refreshAttempt.message,
              updatedMs: now
            })
            .pipe(Effect.ignore)
        }
        return yield* Effect.fail(
          new ScopedConnectorError(refreshAttempt.message, 401, "oauth_exchange_failed")
        )
      }

      const refreshed = refreshAttempt.payload
      const newAccess = typeof refreshed["access_token"] === "string" ? refreshed["access_token"].trim() : ""
      if (!newAccess) {
        return yield* Effect.fail(
          new ScopedConnectorError("OAuth refresh returned no access_token.", 401, "oauth_exchange_failed")
        )
      }
      const expiresIn =
        typeof refreshed["expires_in"] === "number" && Number.isFinite(refreshed["expires_in"])
          ? refreshed["expires_in"]
          : 3600
      const newExpiresAtMs = now + expiresIn * 1000
      const enc = yield* encryptOAuthBundle(
        keyRing,
        {
          ...bundle,
          accessToken: newAccess,
          refreshToken:
            typeof refreshed["refresh_token"] === "string" && refreshed["refresh_token"].trim().length > 0
              ? refreshed["refresh_token"].trim()
              : bundle.refreshToken,
          obtainedAtMs: now,
          expiresAtMs: newExpiresAtMs
        },
        latestConn
      )
      yield* backend.upsertConnection({
        ...latestConn,
        status: "connected",
        lastError: undefined,
        tokenEnc: enc.tokenEnc,
        keyVersion: enc.keyVersion,
        expiresAtMs: newExpiresAtMs,
        updatedMs: now
      })
      return newAccess
    })

  const resolveValidAccessToken = (
    conn: StoredConnectionRow
  ): Effect.Effect<string, ScopedConnectorError> =>
    Effect.gen(function*() {
      if (conn.status !== "connected" || conn.tokenEnc.length === 0) {
        return yield* Effect.fail(
          new ScopedConnectorError(
            `Connection "${conn.connectionId}" is not connected (status: ${conn.status}).`,
            401,
            "not_connected"
          )
        )
      }
      const bundle = yield* decryptOAuthBundle(keyRing, conn.tokenEnc, conn)
      const now = nowMs()
      const needsRefresh = bundle.expiresAtMs !== null && bundle.expiresAtMs - now < 120_000
      if (!needsRefresh && bundle.accessToken.length > 0) {
        return bundle.accessToken
      }
      const existing = refreshInflight.get(conn.connectionId)
      if (existing) {
        const res = yield* Effect.promise(() => existing)
        return res._tag === "Success" ? res.success : yield* Effect.fail(res.failure)
      }
      // arch-allow-effect-run: single-flight OAuth token refresh shared across concurrent requests
      const inflight = Effect.runPromise(runAccessTokenRefresh(conn).pipe(Effect.result))
      refreshInflight.set(conn.connectionId, inflight)
      try {
        const res = yield* Effect.promise(() => inflight)
        return res._tag === "Success" ? res.success : yield* Effect.fail(res.failure)
      } finally {
        if (refreshInflight.get(conn.connectionId) === inflight) {
          refreshInflight.delete(conn.connectionId)
        }
      }
    })

  const completeOAuthImpl = (state: string, code: string) =>
    Effect.gen(function*() {
      const cleanState = state.trim()
      const cleanCode = code.trim()
      if (cleanState.length === 0 || consumedStates.has(cleanState)) {
        return yield* Effect.fail(
          new ScopedConnectorError("OAuth state is invalid or already consumed.", 400, "oauth_state_mismatch")
        )
      }
      const memTx = pendingPkce.get(cleanState)
      pendingPkce.delete(cleanState)
      const tx = memTx ?? decryptOAuthStateEnvelope<PendingPkceTx>(keyRing, cleanState)
      if (!tx) {
        return yield* Effect.fail(
          new ScopedConnectorError("OAuth state is invalid or already consumed.", 400, "oauth_state_mismatch")
        )
      }
      markStateConsumed(cleanState)
      if (nowMs() > tx.expiresAtMs) {
        return yield* Effect.fail(
          new ScopedConnectorError("OAuth state expired. Please retry connecting.", 400, "oauth_state_expired")
        )
      }
      if (cleanCode.length === 0) {
        return yield* Effect.fail(
          new ScopedConnectorError("Authorization code is required.", 400, "invalid_input")
        )
      }
      const desc = SCOPED_OAUTH_PROVIDERS[tx.provider]
      const clientId = resolveOAuthClientId(tx.provider)
      const clientSecret = resolveOAuthClientSecret(tx.provider)
      const payload = yield* Effect.tryPromise({
        try: async () => {
          const form = new URLSearchParams({
            grant_type: "authorization_code",
            code: cleanCode,
            redirect_uri: tx.redirectUri,
            code_verifier: tx.codeVerifier,
            ...(clientId ? { client_id: clientId } : {}),
            ...(clientSecret ? { client_secret: clientSecret } : {})
          })
          const res = await fetchFn(desc.tokenEndpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: form.toString()
          })
          if (!res.ok) {
            const text = await res.text().catch(() => "")
            throw new ScopedConnectorError(
              `OAuth token exchange failed for ${desc.shortLabel} (HTTP ${res.status}). ${text.slice(0, 180)}`.trim(),
              502,
              "oauth_exchange_failed"
            )
          }
          return (await res.json()) as Record<string, unknown>
        },
        catch: (err) =>
          err instanceof ScopedConnectorError
            ? err
            : new ScopedConnectorError("OAuth token exchange network failure.", 502, "oauth_exchange_failed")
      })

      const accessToken = typeof payload["access_token"] === "string" ? payload["access_token"].trim() : ""
      if (!accessToken) {
        return yield* Effect.fail(
          new ScopedConnectorError("OAuth token exchange returned no access_token.", 502, "oauth_exchange_failed")
        )
      }
      const refreshToken =
        typeof payload["refresh_token"] === "string" && payload["refresh_token"].trim().length > 0
          ? payload["refresh_token"].trim()
          : undefined
      const now = nowMs()
      const expiresIn =
        typeof payload["expires_in"] === "number" && Number.isFinite(payload["expires_in"])
          ? payload["expires_in"]
          : null
      const expiresAtMs = expiresIn !== null ? now + expiresIn * 1000 : null
      const grantedScopes =
        typeof payload["scope"] === "string" && payload["scope"].trim().length > 0
          ? payload["scope"].trim().split(/\s+/)
          : [...tx.requestedScopes]

      let accountLabel =
        (typeof payload["email"] === "string" && payload["email"].trim()) ||
        (typeof payload["account_label"] === "string" && payload["account_label"].trim()) ||
        ""
      if (!accountLabel && (tx.provider === "google_drive" || tx.provider === "google_workspace")) {
        const email = yield* Effect.tryPromise({
          try: async () => {
            const res = await fetchFn("https://www.googleapis.com/oauth2/v2/userinfo", {
              headers: { authorization: `Bearer ${accessToken}` }
            })
            if (!res.ok) return ""
            const j = (await res.json()) as Record<string, unknown>
            return typeof j["email"] === "string" ? j["email"].trim() : ""
          },
          catch: () => ""
        }).pipe(Effect.catch(() => Effect.succeed("")))
        if (email) accountLabel = email
      }
      if (!accountLabel) accountLabel = desc.shortLabel

      const existingConns = yield* backend
        .listConnectionsByOwner(tx.ownerScope, tx.ownerId)
        .pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<StoredConnectionRow>)))
      const normalizedAccountLabel = accountLabel.trim().toLowerCase()
      const existingMatch = existingConns.find(
        (c) =>
          c.status !== "revoked" &&
          c.provider === tx.provider &&
          c.authKind === "oauth2_pkce" &&
          c.accountLabel.trim().toLowerCase() === normalizedAccountLabel
      )
      const connectionId = existingMatch?.connectionId ?? `conn_${randomBytes(10).toString("hex")}`
      const aadMeta = { ownerScope: tx.ownerScope, ownerId: tx.ownerId, provider: tx.provider, connectionId }
      const enc = yield* encryptOAuthBundle(
        keyRing,
        {
          version: 1,
          authKind: "oauth2_pkce",
          accessToken,
          ...(refreshToken ? { refreshToken } : {}),
          tokenType: typeof payload["token_type"] === "string" ? payload["token_type"] : "Bearer",
          scope: grantedScopes.join(" "),
          obtainedAtMs: now,
          expiresAtMs
        },
        aadMeta
      )
      const stored = yield* backend.upsertConnection({
        connectionId,
        ownerScope: tx.ownerScope,
        ownerId: tx.ownerId,
        createdByAccountId: existingMatch?.createdByAccountId ?? tx.accountId,
        provider: tx.provider,
        authKind: "oauth2_pkce",
        displayName: desc.displayName,
        accountLabel,
        grantedScopes,
        status: "connected",
        lastError: undefined,
        tokenEnc: enc.tokenEnc,
        keyVersion: enc.keyVersion,
        ...(expiresAtMs !== null ? { expiresAtMs } : {}),
        connectedMs: existingMatch?.connectedMs ?? now,
        updatedMs: now
      })
      const activeMounts = yield* backend
        .listMountsByConnection(connectionId)
        .pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<StoredMountRow>)))

      return {
        connection: toPublicConnectionRecord(stored, activeMounts.filter((m) => m.enabled).length),
        ...(tx.returnTo ? { returnTo: tx.returnTo } : {})
      }
    })

  const requireAuthorizedMount = (
    callerAccountId: string | "public",
    mountId: string,
    mode: "read" | "write"
  ): Effect.Effect<{ readonly mount: StoredMountRow; readonly accessToken: string }, ScopedConnectorError> =>
    Effect.gen(function*() {
      const mount = yield* backend.getMount(mountId.trim())
      if (!mount || !mount.enabled) {
        return yield* Effect.fail(new ScopedConnectorError(`Connector mount "${mountId}" not found or disabled.`, 404, "not_found"))
      }
      if (callerAccountId === "public") {
        if (mount.visibility !== "public" || mode === "write") {
          return yield* Effect.fail(new ScopedConnectorError("Public access is restricted to read-only public mounts.", 403, "forbidden"))
        }
      } else if (mount.visibility === "private" && mount.createdByAccountId !== callerAccountId) {
        return yield* Effect.fail(new ScopedConnectorError("This private mount is only accessible by its creator.", 403, "forbidden"))
      }
      if (mode === "write" && mount.accessMode === "read_only") {
        return yield* Effect.fail(new ScopedConnectorError(`Mount "${mount.alias}" is configured as read_only.`, 403, "read_only_mount"))
      }
      const conn = yield* backend.getConnection(mount.connectionId)
      if (!conn) {
        return yield* Effect.fail(new ScopedConnectorError("Underlying OAuth connection not found.", 404, "not_connected"))
      }
      return { mount, accessToken: yield* resolveValidAccessToken(conn) }
    })

  const requireDriveMountContext = (
    callerAccountId: string | "public",
    mountId: string,
    mode: "read" | "write"
  ): Effect.Effect<
    { readonly mount: StoredMountRow; readonly filter: GoogleDriveResourceFilter; readonly accessToken: string },
    ScopedConnectorError
  > =>
    Effect.gen(function*() {
      const { mount, accessToken } = yield* requireAuthorizedMount(callerAccountId, mountId, mode)
      const filter = parseStoredResourceFilter(mount.resourceFilterJson)
      if (filter.kind !== "google_drive") {
        return yield* Effect.fail(new ScopedConnectorError(`Mount "${mount.alias}" is not a Google Drive mount.`, 400, "invalid_input"))
      }
      return { mount, filter, accessToken }
    })

  return {
    listConnections: (ownerScope, ownerId) =>
      Effect.gen(function*() {
        const rows = yield* backend.listConnectionsByOwner(ownerScope, ownerId)
        const out: Array<OAuthConnectionPublicRecord> = []
        for (const row of rows) {
          if (row.status === "revoked") continue
          const mounts = yield* backend.listMountsByConnection(row.connectionId)
          out.push(toPublicConnectionRecord(row, mounts.filter((m) => m.enabled).length))
        }
        return out
      }),

    getConnection: (connectionId) =>
      Effect.gen(function*() {
        const row = yield* backend.getConnection(connectionId)
        if (!row) return null
        const mounts = yield* backend.listMountsByConnection(row.connectionId)
        return toPublicConnectionRecord(row, mounts.filter((m) => m.enabled).length)
      }),

    startOAuth: (callerAccountId, provider, req) =>
      Effect.gen(function*() {
        if (!isScopedOAuthProviderKind(provider)) {
          return yield* Effect.fail(
            new ScopedConnectorError(`Unsupported OAuth provider "${provider}".`, 400, "invalid_provider")
          )
        }
        const desc = SCOPED_OAUTH_PROVIDERS[provider]
        if (!desc.authorizeEndpoint) {
          return yield* Effect.fail(
            new ScopedConnectorError(`Provider "${provider}" does not use built-in OAuth.`, 400, "invalid_provider")
          )
        }
        const ownerScope: ConnectorScope = req.ownerScope ?? "account"
        const ownerId = (req.ownerId ?? callerAccountId).trim()
        const accessMode: ConnectorAccessMode = req.accessMode ?? "read_write"
        const requestedScopes =
          req.scopes && req.scopes.length > 0
            ? [...req.scopes]
            : [...defaultScopesForProvider(provider, accessMode)]
        const origin = (req.publicOrigin ?? defaultOrigin).replace(/\/+$/, "")
        const redirectUri = (req.redirectUri ?? `${origin}/api/oauth-connections/callback`).trim()
        const codeVerifier = randomBytes(32).toString("base64url")
        const codeChallenge = computePkceChallengeS256(codeVerifier)
        const expiresAtMs = nowMs() + 10 * 60 * 1000
        const txBase = {
          accountId: callerAccountId,
          ownerScope,
          ownerId,
          provider,
          codeVerifier,
          redirectUri,
          requestedScopes,
          ...(req.returnTo ? { returnTo: req.returnTo } : {}),
          expiresAtMs
        }
        const state =
          encryptOAuthStateEnvelope(keyRing, txBase) ?? `oa_sc_${randomBytes(24).toString("base64url")}`

        pendingPkce.set(state, {
          state,
          ...txBase
        })

        const clientId = resolveOAuthClientId(provider)
        const authUrl = new URL(desc.authorizeEndpoint)
        authUrl.searchParams.set("response_type", "code")
        authUrl.searchParams.set("client_id", clientId || `openagents-${provider}-unconfigured`)
        authUrl.searchParams.set("redirect_uri", redirectUri)
        authUrl.searchParams.set("scope", requestedScopes.join(" "))
        authUrl.searchParams.set("state", state)
        authUrl.searchParams.set("code_challenge", codeChallenge)
        authUrl.searchParams.set("code_challenge_method", "S256")
        if (provider === "google_drive" || provider === "google_workspace") {
          authUrl.searchParams.set("access_type", "offline")
          authUrl.searchParams.set("prompt", "consent")
          // Never request include_granted_scopes=true: merging unrelated previously-granted
          // scopes (especially cloud-platform) triggers Google Workspace GCP RAPT expiry
          // and kills Drive refresh tokens after ~16-24h.
          authUrl.searchParams.set("include_granted_scopes", "false")
          if (req.accountHint) authUrl.searchParams.set("login_hint", req.accountHint)
        }

        return {
          provider,
          displayName: desc.displayName,
          authorizeUrl: authUrl.toString(),
          state,
          expiresAtMs,
          scopes: requestedScopes,
          clientConfigured: clientId.length > 0
        }
      }),

    completeOAuth: ({ state, code }) => completeOAuthImpl(state, code),

    completeOAuthUrl: (_callerAccountId, callbackUrl) =>
      Effect.gen(function*() {
        let parsed: URL
        try {
          parsed = new URL(callbackUrl.trim())
        } catch {
          return yield* Effect.fail(new ScopedConnectorError("Invalid callback URL.", 400, "invalid_input"))
        }
        const err = parsed.searchParams.get("error")
        if (err) {
          return yield* Effect.fail(
            new ScopedConnectorError(
              parsed.searchParams.get("error_description") || err,
              400,
              "oauth_exchange_failed"
            )
          )
        }
        return yield* completeOAuthImpl(
          parsed.searchParams.get("state") ?? "",
          parsed.searchParams.get("code") ?? ""
        )
      }),

    registerServiceAccount: (callerAccountId, provider, req) =>
      Effect.gen(function*() {
        if (provider !== "google_drive" && provider !== "google_workspace") {
          return yield* Effect.fail(
            new ScopedConnectorError(`Service account auth is not supported for ${provider}.`, 400, "invalid_provider")
          )
        }
        let parsedSa: { readonly client_email?: string; readonly private_key?: string }
        try {
          parsedSa = JSON.parse(req.serviceAccountJson) as {
            readonly client_email?: string
            readonly private_key?: string
          }
        } catch {
          return yield* Effect.fail(new ScopedConnectorError("Invalid serviceAccountJson.", 400, "invalid_input"))
        }
        const email = (parsedSa.client_email ?? "").trim()
        const privateKey = (parsedSa.private_key ?? "").trim()
        if (!email || !privateKey) {
          return yield* Effect.fail(
            new ScopedConnectorError("serviceAccountJson must include client_email and private_key.", 400, "invalid_input")
          )
        }
        const scopes = defaultScopesForProvider(provider, req.accessMode ?? "read_write")
        const now = nowMs()
        const connectionId = `conn_sa_${randomBytes(10).toString("hex")}`
        const aadMeta = { ownerScope: req.ownerScope, ownerId: req.ownerId.trim(), provider, connectionId }
        const enc = yield* encryptOAuthBundle(
          keyRing,
          {
            version: 1,
            authKind: "service_account",
            accessToken: "",
            tokenType: "Bearer",
            scope: scopes.join(" "),
            obtainedAtMs: now,
            expiresAtMs: 0,
            serviceAccountEmail: email,
            serviceAccountPrivateKey: privateKey
          },
          aadMeta
        )
        const desc = SCOPED_OAUTH_PROVIDERS[provider]
        const stored = yield* backend.upsertConnection({
          connectionId,
          ownerScope: req.ownerScope,
          ownerId: req.ownerId.trim(),
          createdByAccountId: callerAccountId,
          provider,
          authKind: "service_account",
          displayName: req.displayName?.trim() || `${desc.displayName} (Service Account)`,
          accountLabel: req.accountLabel?.trim() || email,
          grantedScopes: [...scopes],
          status: "connected",
          tokenEnc: enc.tokenEnc,
          keyVersion: enc.keyVersion,
          connectedMs: now,
          updatedMs: now
        })
        return toPublicConnectionRecord(stored, 0)
      }),

    revokeConnection: (callerAccountId, connectionId) =>
      Effect.gen(function*() {
        const conn = yield* backend.getConnection(connectionId)
        if (!conn) return { revoked: false, disabledMountCount: 0 }
        if (conn.ownerScope === "account" && conn.ownerId !== callerAccountId) {
          return yield* Effect.fail(
            new ScopedConnectorError("Cannot revoke another user's personal OAuth connection.", 403, "forbidden")
          )
        }
        if (conn.tokenEnc.length > 0) {
          const bundle = yield* decryptOAuthBundle(keyRing, conn.tokenEnc, conn).pipe(
            Effect.catch(() => Effect.succeed(null))
          )
          const desc = SCOPED_OAUTH_PROVIDERS[conn.provider]
          if (bundle?.accessToken && desc.revokeEndpoint) {
            yield* Effect.tryPromise({
              try: async () => {
                await fetchFn(desc.revokeEndpoint, {
                  method: "POST",
                  headers: { "content-type": "application/x-www-form-urlencoded" },
                  body: new URLSearchParams({ token: bundle.accessToken }).toString()
                })
              },
              catch: () => undefined
            }).pipe(Effect.catch(() => Effect.void))
          }
        }
        return yield* backend.revokeConnectionCascade(connectionId, nowMs())
      }),

    browseResources: (callerAccountId, connectionId, browseOpts) =>
      Effect.gen(function*() {
        const conn = yield* backend.getConnection(connectionId)
        if (!conn || conn.status !== "connected") {
          return yield* Effect.fail(
            new ScopedConnectorError("OAuth connection not found or not connected.", 404, "not_connected")
          )
        }
        if (conn.ownerScope === "account" && conn.ownerId !== callerAccountId) {
          return yield* Effect.fail(
            new ScopedConnectorError("Forbidden to browse another user's personal connection.", 403, "forbidden")
          )
        }
        if (conn.provider === "dropbox") {
          const accessToken = yield* resolveValidAccessToken(conn)
          return yield* dropboxAdapter
            .browseFolders(accessToken, {
              ...(browseOpts?.parentId ? { parentPath: browseOpts.parentId } : {}),
              ...(browseOpts?.query ? { query: browseOpts.query } : {}),
              ...(browseOpts?.limit !== undefined ? { limit: browseOpts.limit } : {})
            })
            .pipe(Effect.mapError(mapDropboxErr))
        }
        if (conn.provider !== "google_drive" && conn.provider !== "google_workspace") return []
        const accessToken = yield* resolveValidAccessToken(conn)
        return yield* driveAdapter.browseFolders(accessToken, browseOpts).pipe(Effect.mapError(mapDriveErr))
      }),

    listMounts: (targetScope, targetId) =>
      Effect.gen(function*() {
        const rows = yield* backend.listMountsByTarget(targetScope, targetId)
        const out: Array<ConnectorMountRecord> = []
        for (const r of rows) out.push(yield* hydrateMount(r))
        return out
      }),

    getMount: (mountId) =>
      Effect.gen(function*() {
        const row = yield* backend.getMount(mountId)
        return row ? yield* hydrateMount(row) : null
      }),

    resolveMountAuth: (callerAccountId, mountId, mode) =>
      Effect.gen(function*() {
        const { mount, accessToken } = yield* requireAuthorizedMount(callerAccountId, mountId, mode)
        return { mount: yield* hydrateMount(mount), accessToken }
      }),

    upsertMount: (callerAccountId, targetScope, targetId, req) =>
      Effect.gen(function*() {
        const conn = yield* backend.getConnection(req.connectionId)
        if (!conn || conn.status !== "connected") {
          return yield* Effect.fail(
            new ScopedConnectorError(`Connection "${req.connectionId}" not found or not connected.`, 404, "not_connected")
          )
        }
        if (conn.ownerScope === "account" && conn.ownerId !== callerAccountId) {
          return yield* Effect.fail(
            new ScopedConnectorError("You can only mount your own personal OAuth connection.", 403, "forbidden")
          )
        }
        const visibility = req.visibility ?? defaultVisibilityForScope(targetScope)
        const accessMode = req.accessMode ?? defaultAccessModeForVisibility(visibility)
        const policy = validateConnectorMountPolicy({
          targetScope,
          visibility,
          accessMode,
          resourceFilter: req.resourceFilter
        })
        if (!policy.ok) {
          return yield* Effect.fail(new ScopedConnectorError(policy.error ?? "Invalid mount policy.", 400, "invalid_input"))
        }
        const now = nowMs()
        const existing = req.mountId ? yield* backend.getMount(req.mountId) : null
        const mountId = existing?.mountId ?? `mnt_${randomBytes(10).toString("hex")}`
        const alias = sanitizeMountAlias(req.alias, req.provider)
        const folderLabel =
          req.resourceFilter.kind === "google_drive" || req.resourceFilter.kind === "dropbox"
            ? req.resourceFilter.rootFolderName
            : req.resourceFilter.resourceName ?? alias
        const stored = yield* backend.upsertMount({
          mountId,
          targetScope,
          targetId,
          connectionId: req.connectionId,
          provider: req.provider,
          alias,
          displayName: req.displayName?.trim() || `${SCOPED_OAUTH_PROVIDERS[req.provider].shortLabel} — ${folderLabel}`,
          visibility,
          accessMode,
          enabled: req.enabled ?? true,
          resourceFilterJson: JSON.stringify(req.resourceFilter),
          ...(existing?.syncCursor ? { syncCursor: existing.syncCursor } : {}),
          syncStatus: existing?.syncStatus ?? "idle",
          ...(existing?.lastSyncedMs ? { lastSyncedMs: existing.lastSyncedMs } : {}),
          ...(existing?.syncedFileCount !== undefined ? { syncedFileCount: existing.syncedFileCount } : {}),
          createdByAccountId: existing?.createdByAccountId ?? callerAccountId,
          createdMs: existing?.createdMs ?? now,
          updatedMs: now
        })
        return yield* hydrateMount(stored)
      }),

    patchMount: (callerAccountId, mountId, req) =>
      Effect.gen(function*() {
        const existing = yield* backend.getMount(mountId)
        if (!existing) {
          return yield* Effect.fail(new ScopedConnectorError(`Connector mount "${mountId}" not found.`, 404, "not_found"))
        }
        if (existing.targetScope === "account" && existing.targetId !== callerAccountId) {
          return yield* Effect.fail(new ScopedConnectorError("Forbidden.", 403, "forbidden"))
        }
        const visibility = req.visibility ?? existing.visibility
        const accessMode = req.accessMode ?? existing.accessMode
        const resourceFilter = req.resourceFilter ?? parseStoredResourceFilter(existing.resourceFilterJson)
        const policy = validateConnectorMountPolicy({
          targetScope: existing.targetScope,
          visibility,
          accessMode,
          resourceFilter
        })
        if (!policy.ok) {
          return yield* Effect.fail(new ScopedConnectorError(policy.error ?? "Invalid mount policy.", 400, "invalid_input"))
        }
        const updated = yield* backend.upsertMount({
          ...existing,
          ...(req.alias !== undefined ? { alias: sanitizeMountAlias(req.alias, existing.alias) } : {}),
          ...(req.displayName !== undefined ? { displayName: req.displayName.trim() } : {}),
          visibility,
          accessMode,
          enabled: req.enabled ?? existing.enabled,
          resourceFilterJson: JSON.stringify(resourceFilter),
          updatedMs: nowMs()
        })
        return yield* hydrateMount(updated)
      }),

    deleteMount: (callerAccountId, mountId) =>
      Effect.gen(function*() {
        const existing = yield* backend.getMount(mountId)
        if (!existing) return { deleted: false, purgedSyncedFiles: 0 }
        if (existing.targetScope === "account" && existing.targetId !== callerAccountId) {
          return yield* Effect.fail(new ScopedConnectorError("Forbidden.", 403, "forbidden"))
        }
        return yield* backend.deleteMount(mountId)
      }),

    setProjectOverride: (callerAccountId, projectId, teamMountId, enabled) =>
      Effect.gen(function*() {
        yield* backend.upsertProjectOverride({
          projectId,
          teamMountId,
          enabled,
          updatedByAccountId: callerAccountId,
          updatedMs: nowMs()
        })
        return { projectId, teamMountId, enabled }
      }),

    resolveEffectiveProjectConnectors: ({
      callerAccountId,
      projectId,
      teamId,
      teamName,
      isTeamMember = true
    }) =>
      Effect.gen(function*() {
        const isAllowedForCaller = (m: ConnectorMountRecord): boolean => {
          if (callerAccountId === "public") return m.visibility === "public"
          if (m.visibility === "private") return m.createdByAccountId === callerAccountId
          if (m.visibility === "team") return isTeamMember
          return true
        }
        const projectMounts: Array<ConnectorMountRecord> = []
        for (const r of yield* backend.listMountsByTarget("project", projectId)) {
          const h = yield* hydrateMount(r)
          if (isAllowedForCaller(h)) projectMounts.push(h)
        }
        const inheritedTeamMounts: Array<ConnectorMountRecord> = []
        if (teamId) {
          const overrides = yield* backend.listProjectOverrides(projectId)
          const overrideByMount = new Map(overrides.map((o) => [o.teamMountId, o.enabled]))
          for (const r of yield* backend.listMountsByTarget("team", teamId)) {
            const h = yield* hydrateMount(r, {
              inheritedFromTeamId: teamId,
              ...(teamName ? { inheritedFromTeamName: teamName } : {}),
              overriddenDisabled: overrideByMount.get(r.mountId) === false
            })
            if (isAllowedForCaller(h)) inheritedTeamMounts.push(h)
          }
        }
        const personalMounts: Array<ConnectorMountRecord> = []
        if (callerAccountId !== "public") {
          for (const r of yield* backend.listMountsByTarget("account", callerAccountId)) {
            const h = yield* hydrateMount(r)
            if (isAllowedForCaller(h)) personalMounts.push(h)
          }
        }
        return {
          projectId,
          teamId,
          projectMounts,
          inheritedTeamMounts,
          personalMounts,
          effectiveMounts: [
            ...projectMounts.filter((m) => m.liveToolsMounted),
            ...inheritedTeamMounts.filter((m) => m.liveToolsMounted && !m.overriddenDisabled),
            ...personalMounts.filter((m) => m.liveToolsMounted)
          ]
        }
      }),

    driveListFiles: (callerAccountId, mountId, listOpts) =>
      Effect.gen(function*() {
        const { filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "read")
        return yield* driveAdapter.listFiles(accessToken, filter, listOpts).pipe(Effect.mapError(mapDriveErr))
      }),

    driveSearchFiles: (callerAccountId, mountId, searchOpts) =>
      Effect.gen(function*() {
        const { filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "read")
        return yield* driveAdapter.searchFiles(accessToken, filter, searchOpts).pipe(Effect.mapError(mapDriveErr))
      }),

    driveGetFileMetadata: (callerAccountId, mountId, fileId) =>
      Effect.gen(function*() {
        const { filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "read")
        return yield* driveAdapter.getFileMetadata(accessToken, filter, fileId).pipe(Effect.mapError(mapDriveErr))
      }),

    driveReadFile: (callerAccountId, mountId, fileId, readOpts) =>
      Effect.gen(function*() {
        const { filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "read")
        const raw = yield* driveAdapter
          .readFile(accessToken, filter, fileId, {
            ...(readOpts?.exportFormat ? { exportFormat: readOpts.exportFormat } : {})
          })
          .pipe(Effect.mapError(mapDriveErr))

        if (raw.encoding !== "base64") {
          return raw
        }

        const baseContentType = raw.contentType.split(";")[0]!.trim().toLowerCase()
        const nameExt = extractExtension(raw.file.name)
        const mimeExt = EXTRACTABLE_DRIVE_MIME_TO_EXT[baseContentType]
        const effectiveExt = EXTRACTABLE_DRIVE_EXTENSIONS.has(nameExt) ? nameExt : mimeExt
        if (!effectiveExt) {
          return raw
        }

        const effectiveFileName =
          nameExt === effectiveExt ? raw.file.name : `${raw.file.name}${effectiveExt}`
        const bytes = Buffer.from(raw.content, "base64")
        const extractedResult = yield* documentText
          .extractBuffer(bytes, effectiveFileName, {
            ...(readOpts?.pages ? { pages: readOpts.pages } : {})
          })
          .pipe(
            Effect.map((ok) => ({ ok: true as const, value: ok })),
            Effect.catch((err) => Effect.succeed({ ok: false as const, error: err.message }))
          )

        if (!extractedResult.ok) {
          return {
            ...raw,
            extraction: {
              format: effectiveExt.replace(/^\./, ""),
              truncated: false,
              error: extractedResult.error
            }
          }
        }

        const extracted = extractedResult.value
        const extraction: DriveReadFileExtractionMeta = {
          format: effectiveExt.replace(/^\./, ""),
          truncated: extracted.truncated,
          ...(extracted.pageCount !== undefined ? { pageCount: extracted.pageCount } : {}),
          ...(extracted.pagesReturned !== undefined
            ? { pagesReturned: extracted.pagesReturned }
            : {}),
          ...(extracted.likelyVisualOrScanned !== undefined
            ? { likelyVisualOrScanned: extracted.likelyVisualOrScanned }
            : {}),
          ...(extracted.metadata?.title ? { title: extracted.metadata.title } : {}),
          ...(extracted.metadata?.author ? { author: extracted.metadata.author } : {}),
          ...(extracted.likelyVisualOrScanned
            ? {
                hint:
                  'Visual/diagram or scanned PDF detected (e.g. Figma/Skia board). Pass include_raw_base64: true with `oa-mcp call ... --save-file <path.pdf>`, then inspect with `read` or `read_pdf` (`mode: "visual"`).'
              }
            : {})
        }

        if (readOpts?.includeRawBase64 === true) {
          return {
            ...raw,
            extractedText: extracted.text,
            extraction
          }
        }

        return {
          ...raw,
          content: extracted.text,
          encoding: "utf8" as const,
          extractedText: extracted.text,
          extraction
        }
      }),

    driveCreateOrUpdateFile: (callerAccountId, mountId, input) =>
      Effect.gen(function*() {
        const { mount, filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "write")
        const created = yield* driveAdapter.createOrUpdateFile(accessToken, filter, input).pipe(Effect.mapError(mapDriveErr))
        if (filter.syncMode !== "mcp_only") {
          yield* backend.upsertSyncedFilesBatch(mount.mountId, [
            {
              externalFileId: created.id,
              ...(created.parents[0] ? { parentExternalId: created.parents[0] } : {}),
              name: created.name,
              relativePath: created.name,
              mimeType: created.mimeType,
              ...(created.size !== undefined ? { sizeBytes: created.size } : {}),
              ...(created.modifiedTime ? { modifiedTime: created.modifiedTime } : {}),
              ...(created.md5Checksum ? { md5Checksum: created.md5Checksum } : {}),
              ...(created.webViewLink ? { webViewLink: created.webViewLink } : {}),
              isFolder: created.isFolder,
              contentPreview: input.content.slice(0, 2000),
              deleted: false,
              syncedMs: nowMs()
            }
          ])
        }
        return created
      }),

    driveCreateFolder: (callerAccountId, mountId, input) =>
      Effect.gen(function*() {
        const { filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "write")
        return yield* driveAdapter.createFolder(accessToken, filter, input).pipe(Effect.mapError(mapDriveErr))
      }),

    driveTrashFile: (callerAccountId, mountId, fileId) =>
      Effect.gen(function*() {
        const { mount, filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "write")
        const res = yield* driveAdapter.trashFile(accessToken, filter, fileId).pipe(Effect.mapError(mapDriveErr))
        if (filter.syncMode !== "mcp_only") {
          yield* backend.upsertSyncedFilesBatch(mount.mountId, [
            {
              externalFileId: res.fileId,
              name: res.fileId,
              relativePath: res.fileId,
              mimeType: "application/octet-stream",
              isFolder: false,
              deleted: true,
              syncedMs: nowMs()
            }
          ])
        }
        return res
      }),

    driveSyncNow: (callerAccountId, mountId) =>
      Effect.gen(function*() {
        const { mount, filter, accessToken } = yield* requireDriveMountContext(callerAccountId, mountId, "read")
        const now = nowMs()
        yield* backend.upsertMount({ ...mount, syncStatus: "syncing", updatedMs: now })
        const synced = yield* driveAdapter
          .syncFolder(accessToken, filter, { ...(mount.syncCursor ? { cursor: mount.syncCursor } : {}) })
          .pipe(
            Effect.mapError(mapDriveErr),
            Effect.tapError((err) =>
              backend
                .upsertMount({ ...mount, syncStatus: "error", syncError: err.message, updatedMs: nowMs() })
                .pipe(Effect.catch(() => Effect.void))
            )
          )
        const existingIds = new Set(
          (yield* backend.listSyncedFilesByMount(mount.mountId))
            .filter((f) => !f.deleted)
            .map((f) => f.externalFileId)
        )
        let addedCount = 0
        let updatedCount = 0
        let removedCount = 0
        const batch = synced.files.map((item) => {
          if (item.deleted) {
            if (existingIds.has(item.file.id)) removedCount += 1
          } else if (existingIds.has(item.file.id)) {
            updatedCount += 1
          } else {
            addedCount += 1
          }
          return {
            externalFileId: item.file.id,
            ...(item.file.parents[0] ? { parentExternalId: item.file.parents[0] } : {}),
            name: item.file.name,
            relativePath: item.relativePath,
            mimeType: item.file.mimeType,
            ...(item.file.size !== undefined ? { sizeBytes: item.file.size } : {}),
            ...(item.file.modifiedTime ? { modifiedTime: item.file.modifiedTime } : {}),
            ...(item.file.md5Checksum ? { md5Checksum: item.file.md5Checksum } : {}),
            ...(item.file.webViewLink ? { webViewLink: item.file.webViewLink } : {}),
            isFolder: item.file.isFolder,
            deleted: item.deleted,
            syncedMs: now
          }
        })
        if (batch.length > 0) yield* backend.upsertSyncedFilesBatch(mount.mountId, batch)
        const activeCount = (yield* backend.listSyncedFilesByMount(mount.mountId)).filter(
          (f) => !f.deleted && !f.isFolder
        ).length
        yield* backend.upsertMount({
          ...mount,
          syncCursor: synced.nextCursor,
          syncStatus: "synced",
          lastSyncedMs: now,
          syncedFileCount: activeCount,
          updatedMs: now
        })
        return {
          mountId: mount.mountId,
          syncedCount: activeCount,
          addedCount,
          updatedCount,
          removedCount,
          syncedAtMs: now,
          cursor: synced.nextCursor
        }
      }),

    listSyncedFiles: (mountId) =>
      backend.listSyncedFilesByMount(mountId).pipe(Effect.map((rows) => rows.filter((r) => !r.deleted)))
  }
}

export class ScopedConnectorService extends Context.Service<
  ScopedConnectorService,
  ScopedConnectorServiceApi
>()("openagents/ScopedConnectorService") {
  static readonly makeMemory = (opts?: ScopedConnectorServiceOptions) =>
    makeScopedConnectorService({ ...opts, backend: makeMemoryScopedConnectorBackend() })

  static readonly layerMemory = (
    opts?: ScopedConnectorServiceOptions
  ): Layer.Layer<ScopedConnectorService> =>
    Layer.sync(ScopedConnectorService, () => ScopedConnectorService.makeMemory(opts))

  static readonly layerFromEnv: Layer.Layer<ScopedConnectorService> = Layer.sync(
    ScopedConnectorService,
    () => {
      const convexEnv = resolveConvexAdminEnv()
      const backend = convexEnv
        ? makeConvexScopedConnectorBackend(ConvexAdminClient.make(convexEnv))
        : makeMemoryScopedConnectorBackend()
      return makeScopedConnectorService({ backend })
    }
  )
}
