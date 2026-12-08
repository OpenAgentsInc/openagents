import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import {
  evaluateOperatorIdentityPolicy,
  type OperatorActionBlastRadius,
  type OperatorExecutionPrincipal,
  type OperatorPolicyReasonCode,
  type OperatorTriggerKind
} from "@openagentsinc/shared/operator-identity-policy.ts"
import {
  decryptAndLazyRotateProviderSecret,
  encryptProviderSecret,
  type ProviderVaultKeyRing
} from "../ProviderVaultCrypto.ts"

export const HOST_MANAGED_CREDENTIAL_PLACEHOLDER = "host_managed_credential"
export const PRIVATE_OAUTH_CHALLENGE_TTL_MS = 10 * 60 * 1000
export const WORKLOAD_TOKEN_CACHE_TTL_MS = 55 * 60 * 1000

export type WorkloadIdentityConfig =
  | {
      readonly cloud: "gcp"
      readonly workloadIdentityProvider: string
      readonly serviceAccountEmail: string
      readonly tokenKind: "service-account-jwt" | "id-token" | "access-token"
      readonly audience?: string | undefined
      readonly scopes?: ReadonlyArray<string> | undefined
    }
  | {
      readonly cloud: "azure"
      readonly tenantId: string
      readonly clientId: string
      readonly scope: string
    }
  | {
      readonly cloud: "aws"
      readonly roleArn: string
      readonly sessionName: string
    }

export interface ProviderCredentialManifest {
  readonly pluginName: string
  readonly domains: ReadonlyArray<string>
  readonly headerName?: "Authorization" | "Proxy-Authorization" | "X-Serverless-Authorization" | string | undefined
  readonly headerPrefix?: string | undefined
  readonly authTokenPlaceholder?: string | undefined
  readonly toolsSendNoCredential?: boolean | undefined
  readonly staticApiHeaders?: Readonly<Record<string, string>> | undefined
  readonly userOAuthEnabled?: boolean | undefined // default true
  readonly serviceAccountAllowedTools?: ReadonlyArray<string> | undefined
  readonly serviceAccountAllowedOperations?: ReadonlyArray<string> | undefined
  readonly workloadIdentity?: WorkloadIdentityConfig | undefined
}

export interface ConnectedServiceAccountInfo {
  readonly pluginName: string
  readonly connectedByAdminEmail: string
  readonly keyVersion: string
  readonly connectedAtMs: number
  readonly updatedAtMs: number
}

export interface McpToolAuditEvent {
  readonly eventName: "mcp.tool_call.completed"
  readonly timestampMs: number
  readonly accountableActor: string
  readonly conversationKey: string
  readonly sourceKind: string
  readonly pluginName: string
  readonly toolName: string
  readonly accountKind: "service_account" | "actor"
  readonly policyDecision?: "admit" | "require_approval" | "deny" | undefined
  readonly policyReason?: OperatorPolicyReasonCode | undefined
}

export interface OperatorEgressIdentityContext {
  readonly triggerKind: OperatorTriggerKind
  readonly requesterAccountId?: string | null | undefined
  readonly tokenOwnerAccountId?: string | null | undefined
  readonly requestedPrincipal?: OperatorExecutionPrincipal | undefined
  readonly sessionTainted: boolean
  readonly allowPersonalConn: boolean
  readonly toolPreviouslyApprovedForOperator: boolean
  readonly actionBlastRadius: OperatorActionBlastRadius
}

export type ProxyEgressVerdict =
  | {
      readonly decision: "inject"
      readonly injectedHeaders: Readonly<Record<string, string>>
      readonly accountKind: "service_account" | "actor" | "workload_identity"
    }
  | {
      readonly decision: "passthrough"
      readonly forwardedHeaders: Readonly<Record<string, string>>
      readonly reason: string
    }
  | {
      readonly decision: "deny"
      readonly code:
        | "unregistered_domain"
        | "domain_collision"
        | "browser_credential_blocked"
        | "method_not_allowed"
        | "google_write_scope_denied"
        | "oidc_non_production_subject"
        | "service_account_collision"
        | "operation_unlisted"
        | "oauth_required"
        | "personal_oauth_forbidden_for_trigger_or_taint"
        | "first_use_tool_consent"
        | "tainted_session_requires_internal_human_signoff"
        | "mandatory_authorized_human_review"
      readonly message: string
      readonly privateAuthUrl?: string | undefined
      readonly auditEvent?: McpToolAuditEvent | undefined
    }

const hasReadonlySuffix = (scope: string): boolean =>
  scope.endsWith(".readonly") || scope.endsWith(".read-only") || scope.endsWith(".read_only")

const isGoogleApisHost = (host: string): boolean => {
  const clean = host.trim().toLowerCase()
  return clean === "googleapis.com" || clean.endsWith(".googleapis.com")
}

export const buildMcpPluginClientMetadataDocument = (opts: {
  readonly publicOrigin: string
  readonly pluginName: string
  readonly appName?: string | undefined
}): Record<string, unknown> => {
  const base = opts.publicOrigin.replace(/\/+$/, "")
  const slug = encodeURIComponent(opts.pluginName.trim().toLowerCase())
  return {
    client_id: `${base}/api/oauth/client-metadata/mcp/${slug}`,
    client_name: opts.appName ?? "OpenAgents",
    client_uri: base,
    redirect_uris: [`${base}/api/oauth/callback/mcp/${slug}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none"
  }
}

export interface PausedOAuthTurnCheckpoint {
  readonly challengeId: string
  readonly teamId: string
  readonly accountId: string
  readonly slackUserId: string
  readonly pluginName: string
  readonly conversationKey: string
  readonly resumePrompt: string
  readonly expiresAtMs: number
  readonly consumed: boolean
}

export interface SlackCredentialProxy {
  readonly registerProviderManifest: (manifest: ProviderCredentialManifest) => {
    readonly ok: boolean
    readonly error?: string | undefined
  }
  readonly connectServiceAccount: (opts: {
    readonly teamId: string
    readonly pluginName: string
    readonly connectedByAdminEmail: string
    readonly accessToken: string
    readonly refreshToken?: string | undefined
    readonly expiresAtMs?: number | undefined
  }) => ConnectedServiceAccountInfo
  readonly disconnectServiceAccount: (teamId: string, pluginName: string) => boolean
  readonly listServiceAccounts: (teamId: string) => ReadonlyArray<ConnectedServiceAccountInfo>
  readonly connectActorOAuthToken: (opts: {
    readonly teamId: string
    readonly accountId: string
    readonly pluginName: string
    readonly accessToken: string
  }) => void
  readonly unlinkActorOAuthToken: (teamId: string, accountId: string, pluginName: string) => boolean
  readonly listActorConnectedPlugins: (teamId: string, accountId: string) => ReadonlyArray<string>
  readonly createPrivateOAuthChallenge: (opts: {
    readonly teamId: string
    readonly accountId: string
    readonly slackUserId: string
    readonly pluginName: string
    readonly conversationKey: string
    readonly resumePrompt: string
    readonly publicOrigin: string
    readonly nowMs?: number | undefined
  }) => { readonly authorizationUrl: string; readonly state: string; readonly challenge: PausedOAuthTurnCheckpoint }
  readonly completePrivateOAuthCallback: (opts: {
    readonly state: string
    readonly expectedAccountId: string
    readonly expectedPluginName: string
    readonly accessToken: string
    readonly nowMs?: number | undefined
    readonly onResumeTurn?: ((checkpoint: PausedOAuthTurnCheckpoint) => Promise<void>) | undefined
  }) => Promise<{ readonly ok: boolean; readonly error?: string | undefined; readonly checkpoint?: PausedOAuthTurnCheckpoint | undefined }>
  readonly evaluateAndInjectEgress: (opts: {
    readonly teamId: string
    readonly accountId: string
    readonly slackUserId: string
    readonly conversationKey: string
    readonly publicOrigin: string
    readonly targetUrl: string
    readonly method: string
    readonly headers: Readonly<Record<string, string>>
    readonly operationName?: string | undefined
    readonly grantAllowsMutation?: boolean | undefined
    readonly isProductionOidcSubject?: boolean | undefined
    readonly operatorContext?: OperatorEgressIdentityContext | undefined
  }) => Promise<ProxyEgressVerdict>
  readonly resolveVisibleMcpCatalog: (
    teamId: string,
    accountId: string,
    pluginName: string,
    remoteTools: ReadonlyArray<string>
  ) => ReadonlyArray<string>
  readonly recordMcpToolCallCompleted: (opts: {
    readonly accountableActor: string
    readonly conversationKey: string
    readonly sourceKind: string
    readonly pluginName: string
    readonly toolName: string
    readonly accountKind: "service_account" | "actor"
    readonly policyDecision?: "admit" | "require_approval" | "deny" | undefined
    readonly policyReason?: OperatorPolicyReasonCode | undefined
  }) => McpToolAuditEvent
  readonly listMcpToolAuditEvents: (limit?: number) => ReadonlyArray<McpToolAuditEvent>
}

export const makeSlackCredentialProxy = (opts: {
  readonly keyRing: ProviderVaultKeyRing
  readonly signingSecret: string
  readonly workloadTokenMinter?:
    | ((cfg: WorkloadIdentityConfig, host: string) => Promise<string>)
    | undefined
}): SlackCredentialProxy => {
  const manifestsByPlugin = new Map<string, ProviderCredentialManifest>()
  const domainOwner = new Map<string, string>()
  const workloadIdentityOwners = new Map<string, string>()

  const serviceAccounts = new Map<
    string,
    {
      info: ConnectedServiceAccountInfo
      secretEnc: string
    }
  >()
  const actorTokens = new Map<string, string>() // `${teamId}:${accountId}:${plugin}` -> secretEnc
  const oauthChallenges = new Map<string, PausedOAuthTurnCheckpoint>()
  const workloadTokenCache = new Map<string, { token: string; expiresAtMs: number }>()
  const mcpAuditLog: Array<McpToolAuditEvent> = []

  const signState = (challengeId: string, accountId: string, pluginName: string, expMs: number): string => {
    const payload = Buffer.from(
      JSON.stringify({ cid: challengeId, uid: accountId, plg: pluginName, exp: expMs }),
      "utf8"
    ).toString("base64url")
    const sig = createHmac("sha256", opts.signingSecret).update(payload, "utf8").digest("base64url")
    return `${payload}.${sig}`
  }

  const verifyState = (
    state: string
  ): { cid: string; uid: string; plg: string; exp: number } | null => {
    const dot = state.indexOf(".")
    if (dot <= 0) return null
    const payload = state.slice(0, dot)
    const sig = state.slice(dot + 1)
    const want = createHmac("sha256", opts.signingSecret).update(payload, "utf8").digest()
    const got = Buffer.from(sig, "base64url")
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null
    try {
      return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        cid: string
        uid: string
        plg: string
        exp: number
      }
    } catch {
      return null
    }
  }

  const registerProviderManifest: SlackCredentialProxy["registerProviderManifest"] = (manifest) => {
    const pName = manifest.pluginName.trim().toLowerCase()
    if (!pName || manifest.domains.length === 0) {
      return { ok: false, error: "Plugin manifest requires pluginName and at least one domain." }
    }
    if (manifest.userOAuthEnabled === false && !manifest.serviceAccountAllowedTools && !manifest.serviceAccountAllowedOperations && !manifest.workloadIdentity) {
      return {
        ok: false,
        error: `Plugin "${pName}" sets userOAuthEnabled=false without declaring serviceAccount tools/operations or workloadIdentity.`
      }
    }
    const header = manifest.headerName ?? "Authorization"
    if (manifest.staticApiHeaders && Object.keys(manifest.staticApiHeaders).some((h) => h.toLowerCase() === header.toLowerCase())) {
      return {
        ok: false,
        error: `Plugin "${pName}" staticApiHeaders must not override credential header "${header}".`
      }
    }

    for (const rawDom of manifest.domains) {
      const dom = rawDom.trim().toLowerCase()
      const prev = domainOwner.get(dom)
      if (prev && prev !== pName) {
        return {
          ok: false,
          error: `Domain "${dom}" is already claimed by plugin "${prev}"; two plugins cannot share a credential domain.`
        }
      }
    }

    if (manifest.workloadIdentity) {
      const wi = manifest.workloadIdentity
      const principalKey =
        wi.cloud === "gcp"
          ? `gcp:${wi.serviceAccountEmail.toLowerCase()}`
          : wi.cloud === "azure"
            ? `azure:${wi.tenantId.toLowerCase()}:${wi.clientId.toLowerCase()}`
            : `aws:${wi.roleArn.toLowerCase()}`
      const prevOwner = workloadIdentityOwners.get(principalKey)
      if (prevOwner && prevOwner !== pName) {
        return {
          ok: false,
          error: `Workload identity "${principalKey}" is already used by plugin "${prevOwner}".`
        }
      }
      if (wi.cloud === "gcp") {
        if (wi.tokenKind === "access-token") {
          if (!manifest.domains.every(isGoogleApisHost)) {
            return {
              ok: false,
              error: `Google access-token credentials for "${pName}" require all domains to be *.googleapis.com.`
            }
          }
          if (!wi.scopes || wi.scopes.length === 0 || !wi.scopes.every(hasReadonlySuffix)) {
            return {
              ok: false,
              error: `Google access-token scopes for "${pName}" must end in .readonly, .read-only, or .read_only.`
            }
          }
        } else if (manifest.domains.length !== 1) {
          return {
            ok: false,
            error: `GCP ${wi.tokenKind} credentials for "${pName}" must target a single audience host.`
          }
        }
      }
      workloadIdentityOwners.set(principalKey, pName)
    }

    for (const rawDom of manifest.domains) {
      domainOwner.set(rawDom.trim().toLowerCase(), pName)
    }
    manifestsByPlugin.set(pName, { ...manifest, pluginName: pName })
    return { ok: true }
  }

  const readSecretWithRotation = (
    map: Map<string, string>,
    mapKey: string,
    aad: { accountId: string; providerAccountId: string }
  ): string | undefined => {
    const enc = map.get(mapKey)
    if (!enc) return undefined
    const res = decryptAndLazyRotateProviderSecret<{ accessToken: string }>(
      opts.keyRing,
      aad,
      enc
    )
    if (res.rotated) {
      map.set(mapKey, res.rotated.secretEnc)
    }
    return res.value.accessToken
  }

  const connectServiceAccount: SlackCredentialProxy["connectServiceAccount"] = (input) => {
    const pName = input.pluginName.trim().toLowerCase()
    const mapKey = `${input.teamId}:${pName}`
    const aad = { accountId: input.teamId, providerAccountId: `svc:${pName}` }
    const enc = encryptProviderSecret(opts.keyRing, aad, {
      accessToken: input.accessToken,
      refreshToken: input.refreshToken,
      expiresAtMs: input.expiresAtMs
    })
    const now = Date.now()
    const info: ConnectedServiceAccountInfo = {
      pluginName: pName,
      connectedByAdminEmail: input.connectedByAdminEmail,
      keyVersion: enc.keyVersion,
      connectedAtMs: now,
      updatedAtMs: now
    }
    serviceAccounts.set(mapKey, { info, secretEnc: enc.secretEnc })
    return info
  }

  const disconnectServiceAccount: SlackCredentialProxy["disconnectServiceAccount"] = (
    teamId,
    pluginName
  ) => serviceAccounts.delete(`${teamId}:${pluginName.trim().toLowerCase()}`)

  const listServiceAccounts: SlackCredentialProxy["listServiceAccounts"] = (teamId) =>
    [...serviceAccounts.entries()]
      .filter(([k]) => k.startsWith(`${teamId}:`))
      .map(([, v]) => v.info)

  const connectActorOAuthToken: SlackCredentialProxy["connectActorOAuthToken"] = (input) => {
    const pName = input.pluginName.trim().toLowerCase()
    const mapKey = `${input.teamId}:${input.accountId}:${pName}`
    const aad = { accountId: input.accountId, providerAccountId: `usr:${input.teamId}:${pName}` }
    const enc = encryptProviderSecret(opts.keyRing, aad, { accessToken: input.accessToken })
    actorTokens.set(mapKey, enc.secretEnc)
  }

  const unlinkActorOAuthToken: SlackCredentialProxy["unlinkActorOAuthToken"] = (
    teamId,
    accountId,
    pluginName
  ) => actorTokens.delete(`${teamId}:${accountId}:${pluginName.trim().toLowerCase()}`)

  const listActorConnectedPlugins: SlackCredentialProxy["listActorConnectedPlugins"] = (
    teamId,
    accountId
  ) => {
    const prefix = `${teamId}:${accountId}:`
    return [...actorTokens.keys()]
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length))
      .sort()
  }

  const createPrivateOAuthChallenge: SlackCredentialProxy["createPrivateOAuthChallenge"] = (
    input
  ) => {
    const now = input.nowMs ?? Date.now()
    const pName = input.pluginName.trim().toLowerCase()
    const challengeId = `oac_${randomUUID().slice(0, 12)}`
    const expiresAtMs = now + PRIVATE_OAUTH_CHALLENGE_TTL_MS
    const state = signState(challengeId, input.accountId, pName, expiresAtMs)
    const challenge: PausedOAuthTurnCheckpoint = {
      challengeId,
      teamId: input.teamId,
      accountId: input.accountId,
      slackUserId: input.slackUserId,
      pluginName: pName,
      conversationKey: input.conversationKey,
      resumePrompt: input.resumePrompt,
      expiresAtMs,
      consumed: false
    }
    oauthChallenges.set(challengeId, challenge)
    const base = input.publicOrigin.replace(/\/+$/, "")
    const authorizationUrl = `${base}/api/oauth/callback/mcp/${encodeURIComponent(pName)}?state=${encodeURIComponent(state)}`
    return { authorizationUrl, state, challenge }
  }

  const completePrivateOAuthCallback: SlackCredentialProxy["completePrivateOAuthCallback"] = async (
    input
  ) => {
    const now = input.nowMs ?? Date.now()
    const decoded = verifyState(input.state)
    if (!decoded) {
      return { ok: false, error: "Invalid or tampered OAuth callback state." }
    }
    if (now > decoded.exp) {
      return { ok: false, error: "This log-in link has expired." }
    }
    const pName = input.expectedPluginName.trim().toLowerCase()
    if (decoded.uid !== input.expectedAccountId || decoded.plg !== pName) {
      return { ok: false, error: "OAuth callback user or provider mismatch." }
    }
    const existing = oauthChallenges.get(decoded.cid)
    if (!existing || existing.consumed) {
      return { ok: false, error: "OAuth authorization link was already used." }
    }
    const consumed: PausedOAuthTurnCheckpoint = { ...existing, consumed: true }
    oauthChallenges.set(decoded.cid, consumed)

    connectActorOAuthToken({
      teamId: consumed.teamId,
      accountId: consumed.accountId,
      pluginName: pName,
      accessToken: input.accessToken
    })

    if (input.onResumeTurn) {
      await input.onResumeTurn(consumed)
    }
    return { ok: true, checkpoint: consumed }
  }

  const findManifestForHost = (host: string): ProviderCredentialManifest | undefined => {
    const clean = host.trim().toLowerCase()
    const exactOwner = domainOwner.get(clean)
    if (exactOwner) return manifestsByPlugin.get(exactOwner)
    for (const [pattern, owner] of domainOwner.entries()) {
      if (pattern.startsWith("*.") && clean.endsWith(pattern.slice(1)) && clean !== pattern.slice(2)) {
        return manifestsByPlugin.get(owner)
      }
    }
    return undefined
  }

  const evaluateAndInjectEgress: SlackCredentialProxy["evaluateAndInjectEgress"] = async (
    input
  ) => {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(input.targetUrl)
    } catch {
      return {
        decision: "deny",
        code: "unregistered_domain",
        message: "Malformed egress URL."
      }
    }

    const manifest = findManifestForHost(parsedUrl.hostname)
    if (!manifest) {
      return {
        decision: "deny",
        code: "unregistered_domain",
        message: `No registered provider owns domain "${parsedUrl.hostname}".`
      }
    }

    const headerMapLower = new Map<string, [string, string]>()
    for (const [k, v] of Object.entries(input.headers)) {
      headerMapLower.set(k.toLowerCase(), [k, v])
    }

    const hasSecFetchSite = headerMapLower.has("sec-fetch-site")
    const targetHeader = manifest.headerName ?? "Authorization"
    const placeholderToken = manifest.authTokenPlaceholder ?? HOST_MANAGED_CREDENTIAL_PLACEHOLDER
    const existingTargetHeaderVal = headerMapLower.get(targetHeader.toLowerCase())?.[1] ?? ""
    const existingAuthHeaderVal = headerMapLower.get("authorization")?.[1] ?? ""

    const hasPlaceholder =
      existingTargetHeaderVal.includes(HOST_MANAGED_CREDENTIAL_PLACEHOLDER) ||
      existingTargetHeaderVal.includes(placeholderToken)
    const hasCallerOwnCred =
      !hasPlaceholder &&
      (existingTargetHeaderVal.trim().length > 0 || existingAuthHeaderVal.trim().length > 0 || headerMapLower.has("cookie"))

    // Browser Sec-Fetch-Site guard (mirrors runtime/cloud/agent-proxy-policy.coax)
    if (hasSecFetchSite) {
      if (hasPlaceholder) {
        return {
          decision: "deny",
          code: "browser_credential_blocked",
          message: "Browser requests carrying Sec-Fetch-Site cannot request host-managed credentials."
        }
      }
      const cleanHeaders = { ...input.headers }
      return {
        decision: "passthrough",
        forwardedHeaders: cleanHeaders,
        reason: "browser_sec_fetch_site_passthrough_no_credentials"
      }
    }

    if (hasCallerOwnCred) {
      return {
        decision: "passthrough",
        forwardedHeaders: { ...input.headers },
        reason: "caller_supplied_own_credential"
      }
    }

    if (!hasPlaceholder && !manifest.toolsSendNoCredential) {
      return {
        decision: "passthrough",
        forwardedHeaders: { ...input.headers },
        reason: "no_placeholder_and_tools_send_no_credential_false"
      }
    }

    const methodUpper = input.method.trim().toUpperCase()
    const isMutating = methodUpper !== "GET" && methodUpper !== "HEAD" && methodUpper !== "OPTIONS"
    if (isMutating && input.grantAllowsMutation === false) {
      return {
        decision: "deny",
        code: "method_not_allowed",
        message: `Mutating method ${methodUpper} is blocked by this channel's read-only capability grant.`
      }
    }

    const buildInjectedHeaderRecord = (fullTokenValue: string): Record<string, string> => {
      const targetLower = targetHeader.toLowerCase()
      const cleaned: Record<string, string> = {}
      for (const [k, v] of Object.entries(input.headers)) {
        if (k.toLowerCase() !== targetLower) {
          cleaned[k] = v
        }
      }
      return {
        ...cleaned,
        ...(manifest.staticApiHeaders ?? {}),
        [targetHeader]: fullTokenValue
      }
    }

    // Tier 3: Workload Identity Federation
    if (manifest.workloadIdentity) {
      if (input.isProductionOidcSubject === false) {
        return {
          decision: "deny",
          code: "oidc_non_production_subject",
          message: `Workload identity for "${manifest.pluginName}" requires a production OIDC deployment subject.`
        }
      }
      const cacheKey = `${manifest.pluginName}:${parsedUrl.hostname}`
      const now = Date.now()
      let cached = workloadTokenCache.get(cacheKey)
      if (!cached || cached.expiresAtMs <= now) {
        const minted = opts.workloadTokenMinter
          ? await opts.workloadTokenMinter(manifest.workloadIdentity, parsedUrl.hostname)
          : `oidc_wi_${manifest.pluginName}_${randomUUID().slice(0, 8)}`
        cached = { token: minted, expiresAtMs: now + WORKLOAD_TOKEN_CACHE_TTL_MS }
        workloadTokenCache.set(cacheKey, cached)
      }
      const prefix = manifest.headerPrefix ?? "Bearer"
      return {
        decision: "inject",
        accountKind: "workload_identity",
        injectedHeaders: buildInjectedHeaderRecord(`${prefix} ${cached.token}`.trim())
      }
    }

    // Operator Dual-Identity #authority Gate (runtime/cloud/operator-identity-policy.coax I1-I5)
    let enforceServiceAccountOnly = false
    if (input.operatorContext) {
      const opCtx = input.operatorContext
      const requestedPrincipal: OperatorExecutionPrincipal =
        opCtx.requestedPrincipal ??
        (opCtx.triggerKind === "explicit_user_request" && manifest.userOAuthEnabled !== false
          ? "requester_personal_oauth"
          : "service_account")
      const policyVerdict = evaluateOperatorIdentityPolicy({
        triggerKind: opCtx.triggerKind,
        requesterAccountId: opCtx.requesterAccountId ?? (input.accountId || null),
        tokenOwnerAccountId: opCtx.tokenOwnerAccountId ?? (input.accountId || null),
        requestedPrincipal,
        sessionTainted: opCtx.sessionTainted,
        allowPersonalConn: opCtx.allowPersonalConn,
        toolPreviouslyApprovedForOperator: opCtx.toolPreviouslyApprovedForOperator,
        actionBlastRadius: opCtx.actionBlastRadius
      })
      if (policyVerdict.decision !== "admit") {
        const auditEvent = recordMcpToolCallCompleted({
          accountableActor: opCtx.requesterAccountId ?? (input.accountId || "operator"),
          conversationKey: input.conversationKey,
          sourceKind: opCtx.triggerKind,
          pluginName: manifest.pluginName,
          toolName: input.operationName ?? `${methodUpper} ${parsedUrl.pathname}`,
          accountKind:
            policyVerdict.effectivePrincipal === "requester_personal_oauth"
              ? "actor"
              : "service_account",
          policyDecision: policyVerdict.decision,
          policyReason: policyVerdict.reason
        })
        const denyCode =
          policyVerdict.reason === "admitted"
            ? "personal_oauth_forbidden_for_trigger_or_taint"
            : policyVerdict.reason
        return {
          decision: "deny",
          code: denyCode,
          message: `Operator dual-identity policy (${policyVerdict.decision}): ${policyVerdict.reason}.`,
          auditEvent
        }
      }
      if (policyVerdict.effectivePrincipal === "service_account") {
        enforceServiceAccountOnly = true
      }
    }

    // Tier 2 vs Tier 1: Actor OAuth wins when userOAuthEnabled !== false && not restricted to service_account; else Service Account
    const userOAuthAllowed = manifest.userOAuthEnabled !== false && !enforceServiceAccountOnly
    if (userOAuthAllowed) {
      const actorTok = readSecretWithRotation(
        actorTokens,
        `${input.teamId}:${input.accountId}:${manifest.pluginName}`,
        { accountId: input.accountId, providerAccountId: `usr:${input.teamId}:${manifest.pluginName}` }
      )
      if (actorTok) {
        if (input.operatorContext) {
          recordMcpToolCallCompleted({
            accountableActor: input.operatorContext.requesterAccountId ?? input.accountId,
            conversationKey: input.conversationKey,
            sourceKind: input.operatorContext.triggerKind,
            pluginName: manifest.pluginName,
            toolName: input.operationName ?? `${methodUpper} ${parsedUrl.pathname}`,
            accountKind: "actor",
            policyDecision: "admit",
            policyReason: "admitted"
          })
        }
        const prefix = manifest.headerPrefix ?? "Bearer"
        return {
          decision: "inject",
          accountKind: "actor",
          injectedHeaders: buildInjectedHeaderRecord(prefix ? `${prefix} ${actorTok}` : actorTok)
        }
      }
    }

    // Try Service Account fallback
    const svcEntry = serviceAccounts.get(`${input.teamId}:${manifest.pluginName}`)
    if (svcEntry) {
      const allowedOps = manifest.serviceAccountAllowedOperations
      const allowedTools = manifest.serviceAccountAllowedTools
      const opAllowed =
        allowedOps !== undefined
          ? Boolean(input.operationName && allowedOps.includes(input.operationName))
          : allowedTools !== undefined
            ? Boolean(input.operationName && allowedTools.includes(input.operationName))
            : false

      if (!opAllowed) {
        if (!userOAuthAllowed) {
          return {
            decision: "deny",
            code: "operation_unlisted",
            message: `Operation "${input.operationName ?? "sandbox"}" is not permitted for the "${manifest.pluginName}" shared service account.`
          }
        }
      } else {
        const aad = { accountId: input.teamId, providerAccountId: `svc:${manifest.pluginName}` }
        const res = decryptAndLazyRotateProviderSecret<{ accessToken: string }>(
          opts.keyRing,
          aad,
          svcEntry.secretEnc
        )
        if (res.rotated) {
          serviceAccounts.set(`${input.teamId}:${manifest.pluginName}`, {
            info: { ...svcEntry.info, keyVersion: res.rotated.keyVersion, updatedAtMs: Date.now() },
            secretEnc: res.rotated.secretEnc
          })
        }
        if (input.operatorContext) {
          recordMcpToolCallCompleted({
            accountableActor: input.operatorContext.requesterAccountId ?? (input.accountId || "operator"),
            conversationKey: input.conversationKey,
            sourceKind: input.operatorContext.triggerKind,
            pluginName: manifest.pluginName,
            toolName: input.operationName ?? `${methodUpper} ${parsedUrl.pathname}`,
            accountKind: "service_account",
            policyDecision: "admit",
            policyReason: "admitted"
          })
        }
        const prefix = manifest.headerPrefix ?? "Bearer"
        return {
          decision: "inject",
          accountKind: "service_account",
          injectedHeaders: buildInjectedHeaderRecord(
            prefix ? `${prefix} ${res.value.accessToken}` : res.value.accessToken
          )
        }
      }
    }

    if (!userOAuthAllowed) {
      return {
        decision: "deny",
        code: "oauth_required",
        message: `Plugin "${manifest.pluginName}" requires an administrator to connect its shared service account.`
      }
    }

    const challenge = createPrivateOAuthChallenge({
      teamId: input.teamId,
      accountId: input.accountId,
      slackUserId: input.slackUserId,
      pluginName: manifest.pluginName,
      conversationKey: input.conversationKey,
      resumePrompt: `Resume ${manifest.pluginName} request to ${parsedUrl.hostname}`,
      publicOrigin: input.publicOrigin
    })

    return {
      decision: "deny",
      code: "oauth_required",
      message: `Private OAuth authorization required for "${manifest.pluginName}".`,
      privateAuthUrl: challenge.authorizationUrl
    }
  }

  const resolveVisibleMcpCatalog: SlackCredentialProxy["resolveVisibleMcpCatalog"] = (
    teamId,
    accountId,
    pluginName,
    remoteTools
  ) => {
    const pName = pluginName.trim().toLowerCase()
    const manifest = manifestsByPlugin.get(pName)
    if (!manifest) return remoteTools
    if (manifest.userOAuthEnabled === false) {
      const svcConnected = serviceAccounts.has(`${teamId}:${pName}`)
      if (!svcConnected) return []
      const allowed = new Set(manifest.serviceAccountAllowedTools ?? [])
      return remoteTools.filter((t) => allowed.has(t))
    }
    const actorConnected = actorTokens.has(`${teamId}:${accountId}:${pName}`)
    if (actorConnected) return remoteTools
    const svcConnected = serviceAccounts.has(`${teamId}:${pName}`)
    if (svcConnected && manifest.serviceAccountAllowedTools) {
      return remoteTools
    }
    return remoteTools
  }

  const recordMcpToolCallCompleted: SlackCredentialProxy["recordMcpToolCallCompleted"] = (
    input
  ) => {
    // Deliberately excludes tool arguments from audit events per privacy spec.
    const ev: McpToolAuditEvent = {
      eventName: "mcp.tool_call.completed",
      timestampMs: Date.now(),
      accountableActor: input.accountableActor,
      conversationKey: input.conversationKey,
      sourceKind: input.sourceKind,
      pluginName: input.pluginName,
      toolName: input.toolName,
      accountKind: input.accountKind,
      ...(input.policyDecision ? { policyDecision: input.policyDecision } : {}),
      ...(input.policyReason ? { policyReason: input.policyReason } : {})
    }
    mcpAuditLog.unshift(ev)
    if (mcpAuditLog.length > 500) mcpAuditLog.length = 500
    return ev
  }

  const listMcpToolAuditEvents: SlackCredentialProxy["listMcpToolAuditEvents"] = (limit = 100) =>
    mcpAuditLog.slice(0, limit)

  return {
    registerProviderManifest,
    connectServiceAccount,
    disconnectServiceAccount,
    listServiceAccounts,
    connectActorOAuthToken,
    unlinkActorOAuthToken,
    listActorConnectedPlugins,
    createPrivateOAuthChallenge,
    completePrivateOAuthCallback,
    evaluateAndInjectEgress,
    resolveVisibleMcpCatalog,
    recordMcpToolCallCompleted,
    listMcpToolAuditEvents
  }
}
