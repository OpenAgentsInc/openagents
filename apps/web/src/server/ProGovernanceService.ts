// Firm reason: 1 (Effect v4 control-plane service for Wave 3 Capabilities, Grants, DisclosurePolicy PII redaction, AES-256-GCM /v1/vaults, and cross-teammate ACP consultation).
import { randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import type { ProResourceOwnerScope } from "@openagentsinc/shared/pro-context.ts"
import {
  applyDisclosureRedaction,
  evaluateCapabilityInvocationPolicy,
  parseConsultSlashCommand,
  type AcpConsultCitation,
  type AcpConsultRequest,
  type AcpConsultResponse,
  type CreateVaultRequest,
  type DisclosurePolicyRecord,
  type InvokeScopedCapabilityRequest,
  type InvokeScopedCapabilityResponse,
  type IssueScopedGrantRequest,
  type PutDisclosurePolicyRequest,
  type ScopedCapabilityGrantRecord,
  type ScopedCapabilityRecord,
  type UpsertScopedCapabilityRequest,
  type UpsertVaultCredentialRequest,
  type VaultCredentialWire,
  type VaultWire
} from "@openagentsinc/shared/pro-governance.ts"
import type { CoordinatorMessageResponse } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { InteractionService, type InteractionServiceApi } from "./InteractionService.ts"
import { MemoryLedgerStore, type MemoryLedgerStoreApi } from "./MemoryLedgerStore.ts"
import { ProjectWorkspaceStore, type ProjectWorkspaceStoreApi } from "./ProjectWorkspaceStore.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  decryptProviderSecret,
  encryptProviderSecret
} from "./ProviderVaultCrypto.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class ProGovernanceError {
  readonly _tag = "ProGovernanceError"
  readonly status: number
  readonly code: string
  readonly message: string
  constructor(message: string, status = 500, code = "governance_error") {
    this.message = message
    this.status = status
    this.code = code
  }
}

interface StoredVaultDoc {
  readonly vaultId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly name: string
  readonly description?: string | undefined
  readonly status: "active" | "archived"
  readonly metadata: Readonly<Record<string, string>>
  readonly createdMs: number
  readonly updatedMs: number
  readonly archivedMs?: number | undefined
}

interface StoredVaultCredentialDoc {
  readonly credentialId: string
  readonly vaultId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly displayName: string
  readonly authType: VaultCredentialWire["auth_type"]
  readonly mcpServerUrl?: string | undefined
  readonly secretName?: string | undefined
  readonly networkingType: VaultCredentialWire["networking_type"]
  readonly allowedHosts: ReadonlyArray<string>
  readonly injectHeader: boolean
  readonly injectBody: boolean
  readonly secretEnc: string
  readonly keyVersion: string
  readonly status: "active" | "archived"
  readonly expiresAtMs?: number | undefined
  readonly lastValidatedMs?: number | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

const makePrefixedId = (prefix: string): string =>
  `${prefix}_${randomBytes(10).toString("hex")}`

const toIso = (ms: number): string => new Date(ms).toISOString()

const toVaultWire = (doc: StoredVaultDoc): VaultWire => ({
  id: doc.vaultId,
  type: "vault",
  owner_scope: doc.ownerScope,
  owner_id: doc.ownerId,
  project_id: doc.projectId ?? null,
  team_id: doc.teamId ?? null,
  name: doc.name,
  description: doc.description ?? null,
  status: doc.status,
  metadata: { ...doc.metadata },
  created_at: toIso(doc.createdMs),
  updated_at: toIso(doc.updatedMs),
  archived_at: doc.archivedMs !== undefined ? toIso(doc.archivedMs) : null
})

const toVaultCredentialWire = (doc: StoredVaultCredentialDoc): VaultCredentialWire => ({
  id: doc.credentialId,
  type: "vault_credential",
  vault_id: doc.vaultId,
  display_name: doc.displayName,
  auth_type: doc.authType,
  mcp_server_url: doc.mcpServerUrl ?? null,
  secret_name: doc.secretName ?? null,
  networking_type: doc.networkingType,
  allowed_hosts: [...doc.allowedHosts],
  inject_header: doc.injectHeader,
  inject_body: doc.injectBody,
  key_version: doc.keyVersion,
  status: doc.status,
  expires_at: doc.expiresAtMs !== undefined ? toIso(doc.expiresAtMs) : null,
  last_validated_at: doc.lastValidatedMs !== undefined ? toIso(doc.lastValidatedMs) : null,
  created_at: toIso(doc.createdMs),
  updated_at: toIso(doc.updatedMs)
})

export interface ProGovernanceServiceApi {
  readonly mode: "convex" | "memory"
  readonly listScopedCapabilities: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string
  ) => Effect.Effect<ReadonlyArray<ScopedCapabilityRecord>, ProGovernanceError>
  readonly upsertScopedCapability: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string,
    req: UpsertScopedCapabilityRequest
  ) => Effect.Effect<ScopedCapabilityRecord, ProGovernanceError>
  readonly invokeScopedCapability: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string,
    capabilityId: string,
    req: InvokeScopedCapabilityRequest
  ) => Effect.Effect<InvokeScopedCapabilityResponse, ProGovernanceError>
  readonly listScopedGrants: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string
  ) => Effect.Effect<ReadonlyArray<ScopedCapabilityGrantRecord>, ProGovernanceError>
  readonly issueScopedGrant: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string,
    req: IssueScopedGrantRequest
  ) => Effect.Effect<ScopedCapabilityGrantRecord, ProGovernanceError>
  readonly revokeScopedGrant: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string,
    grantId: string
  ) => Effect.Effect<ScopedCapabilityGrantRecord, ProGovernanceError>
  readonly getDisclosurePolicy: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string
  ) => Effect.Effect<DisclosurePolicyRecord, ProGovernanceError>
  readonly putDisclosurePolicy: (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string,
    req: PutDisclosurePolicyRequest
  ) => Effect.Effect<DisclosurePolicyRecord, ProGovernanceError>
  readonly consultProjectPeerAcp: (
    accountId: string,
    projectId: string,
    req: AcpConsultRequest
  ) => Effect.Effect<AcpConsultResponse, ProGovernanceError>
  // `/v1/vaults` & `/v1/vaults/:id/credentials`
  readonly createVault: (
    accountId: string,
    req: CreateVaultRequest
  ) => Effect.Effect<VaultWire, ProGovernanceError>
  readonly listVaults: (
    accountId: string,
    includeArchived?: boolean
  ) => Effect.Effect<ReadonlyArray<VaultWire>, ProGovernanceError>
  readonly getVault: (
    accountId: string,
    vaultId: string
  ) => Effect.Effect<VaultWire, ProGovernanceError>
  readonly updateVault: (
    accountId: string,
    vaultId: string,
    patch: { readonly name?: string | undefined; readonly description?: string | undefined; readonly metadata?: Record<string, string> | undefined }
  ) => Effect.Effect<VaultWire, ProGovernanceError>
  readonly archiveVault: (
    accountId: string,
    vaultId: string
  ) => Effect.Effect<VaultWire, ProGovernanceError>
  readonly upsertVaultCredential: (
    accountId: string,
    vaultId: string,
    req: UpsertVaultCredentialRequest,
    credentialId?: string | undefined
  ) => Effect.Effect<VaultCredentialWire, ProGovernanceError>
  readonly listVaultCredentials: (
    accountId: string,
    vaultId: string,
    includeArchived?: boolean
  ) => Effect.Effect<ReadonlyArray<VaultCredentialWire>, ProGovernanceError>
  readonly getVaultCredential: (
    accountId: string,
    vaultId: string,
    credentialId: string
  ) => Effect.Effect<VaultCredentialWire, ProGovernanceError>
  readonly archiveVaultCredential: (
    accountId: string,
    vaultId: string,
    credentialId: string
  ) => Effect.Effect<VaultCredentialWire, ProGovernanceError>
  readonly validateVaultCredentialOAuth: (
    accountId: string,
    vaultId: string,
    credentialId: string
  ) => Effect.Effect<{ readonly valid: boolean; readonly credential: VaultCredentialWire }, ProGovernanceError>
  readonly tryHandleCoordinatorConsultSlash: (
    accountId: string,
    projectId: string,
    rawText: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<CoordinatorMessageResponse | null, ProGovernanceError>
  readonly tryHandleSessionConsultSlash: (
    accountId: string,
    conversationId: string,
    payload: StartTurnRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot | null, ProGovernanceError>
}

interface MakeProGovernanceDeps {
  readonly interactionService: InteractionServiceApi
  readonly memoryLedger: MemoryLedgerStoreApi
  readonly teamProjectStore: TeamProjectStoreApi
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly hub: Context.Service.Shape<typeof SessionHub>
  readonly convexClient?: ConvexAdminClientApi | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export const makeProGovernanceServiceImpl = (deps: MakeProGovernanceDeps): ProGovernanceServiceApi => {
  const {
    interactionService,
    memoryLedger,
    teamProjectStore,
    workspaceStore,
    eventStore,
    hub,
    convexClient
  } = deps
  const fetchFn = deps.fetchImpl ?? fetch
  const keyRing = buildProviderVaultKeyRingFromEnv()

  const capabilities = new Map<string, ScopedCapabilityRecord>()
  const grants = new Map<string, ScopedCapabilityGrantRecord>()
  const policies = new Map<string, DisclosurePolicyRecord>()
  const vaults = new Map<string, StoredVaultDoc>()
  const vaultCredentials = new Map<string, StoredVaultCredentialDoc>()

  const resolveMemberships = (accountId: string) =>
    Effect.gen(function*() {
      const [personalProjects, teamsRes] = yield* Effect.all([
        teamProjectStore.listProjects(accountId, { includeArchived: false }).pipe(
          Effect.catch(() => Effect.succeed([]))
        ),
        teamProjectStore.listTeams(accountId).pipe(
          Effect.catch(() => Effect.succeed({ teams: [], pendingInvitations: [] }))
        )
      ])
      const teamProjectBatches = yield* Effect.all(
        teamsRes.teams.map((t) =>
          teamProjectStore
            .listProjects(accountId, { teamId: t.id, includeArchived: false })
            .pipe(Effect.catch(() => Effect.succeed([])))
        )
      )
      const byProjId = new Map<string, (typeof personalProjects)[number]>()
      for (const p of personalProjects) byProjId.set(p.id, p)
      for (const batch of teamProjectBatches) {
        for (const p of batch) byProjId.set(p.id, p)
      }
      const projects = [...byProjId.values()]
      const projectIds = new Set(projects.map((p) => p.id))
      const teamIds = new Set(teamsRes.teams.map((t) => t.id))
      for (const p of projects) {
        if (p.teamId) teamIds.add(p.teamId)
      }
      return { projects, projectIds, teamIds }
    })

  const assertOwnerScope = (
    accountId: string,
    scope: ProResourceOwnerScope,
    scopeId: string
  ): Effect.Effect<{ readonly resolvedId: string; readonly projectId?: string | undefined; readonly teamId?: string | undefined }, ProGovernanceError> =>
    Effect.gen(function*() {
      const cleanId = scopeId.trim()
      if (!cleanId) {
        return yield* Effect.fail(new ProGovernanceError("Scope ID is required.", 400, "invalid_scope"))
      }
      if (scope === "account") {
        const resolved = cleanId === "me" || cleanId === "self" ? accountId : cleanId
        if (resolved !== accountId) {
          return yield* Effect.fail(
            new ProGovernanceError("Account scope belongs to another principal.", 403, "forbidden")
          )
        }
        return { resolvedId: resolved }
      }
      const { projects, projectIds, teamIds } = yield* resolveMemberships(accountId)
      if (scope === "project") {
        if (!projectIds.has(cleanId)) {
          return yield* Effect.fail(
            new ProGovernanceError(`Project "${cleanId}" is not accessible.`, 403, "forbidden")
          )
        }
        const proj = projects.find((p) => p.id === cleanId)
        return { resolvedId: cleanId, projectId: cleanId, teamId: proj?.teamId ?? undefined }
      }
      if (!teamIds.has(cleanId)) {
        return yield* Effect.fail(
          new ProGovernanceError(`Team "${cleanId}" is not accessible.`, 403, "forbidden")
        )
      }
      return { resolvedId: cleanId, teamId: cleanId }
    })

  const listScopedCapabilities: ProGovernanceServiceApi["listScopedCapabilities"] = (
    accountId,
    scope,
    scopeId
  ) =>
    Effect.gen(function*() {
      const { resolvedId } = yield* assertOwnerScope(accountId, scope, scopeId)
      return Array.from(capabilities.values())
        .filter((c) => c.ownerScope === scope && c.ownerId === resolvedId)
        .sort((a, b) => b.updatedMs - a.updatedMs)
    })

  const upsertScopedCapability: ProGovernanceServiceApi["upsertScopedCapability"] = (
    accountId,
    scope,
    scopeId,
    req
  ) =>
    Effect.gen(function*() {
      const authMeta = yield* assertOwnerScope(accountId, scope, scopeId)
      const nowMs = Date.now()
      const capId = req.capabilityId?.trim() || makePrefixedId("cap")
      const existing = capabilities.get(capId)
      const doc: ScopedCapabilityRecord = {
        capabilityId: capId,
        ownerScope: scope,
        ownerId: authMeta.resolvedId,
        ...(authMeta.projectId ? { projectId: authMeta.projectId } : {}),
        ...(authMeta.teamId ? { teamId: authMeta.teamId } : {}),
        name: req.name.trim(),
        version: req.version?.trim() || existing?.version || "1.0.0",
        profile: req.profile ?? existing?.profile ?? "service",
        transport: req.transport ?? existing?.transport ?? "mcp",
        ...(req.endpoint ? { endpoint: req.endpoint.trim() } : {}),
        ...(req.connectionId ? { connectionId: req.connectionId.trim() } : {}),
        ...(req.vaultId ? { vaultId: req.vaultId.trim() } : {}),
        summary: req.summary.trim(),
        inputSchemaJson: req.inputSchemaJson ?? existing?.inputSchemaJson ?? "{}",
        ...(req.outputSchemaJson ? { outputSchemaJson: req.outputSchemaJson } : {}),
        declaredEffects: req.declaredEffects,
        redactedFields: req.redactedFields ? [...req.redactedFields] : existing?.redactedFields ?? [],
        writeApprovalPolicy: req.writeApprovalPolicy ?? existing?.writeApprovalPolicy ?? "conditional",
        implementationKind: req.implementationKind ?? existing?.implementationKind ?? "declarative_pipeline",
        implementationSource: req.implementationSource ?? existing?.implementationSource ?? "{}",
        status: req.status ?? existing?.status ?? "admitted",
        ...(existing?.activeGrantId ? { activeGrantId: existing.activeGrantId } : {}),
        createdMs: existing?.createdMs ?? nowMs,
        updatedMs: nowMs
      }
      capabilities.set(capId, doc)

      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:upsertCapabilityInternal", {
            capabilityId: doc.capabilityId,
            ownerScope: doc.ownerScope,
            ownerId: doc.ownerId,
            ...(doc.projectId ? { projectId: doc.projectId } : {}),
            ...(doc.teamId ? { teamId: doc.teamId } : {}),
            name: doc.name,
            version: doc.version,
            profile: doc.profile,
            transport: doc.transport,
            ...(doc.endpoint ? { endpoint: doc.endpoint } : {}),
            ...(doc.connectionId ? { connectionId: doc.connectionId } : {}),
            ...(doc.vaultId ? { vaultId: doc.vaultId } : {}),
            summary: doc.summary,
            inputSchemaJson: doc.inputSchemaJson,
            ...(doc.outputSchemaJson ? { outputSchemaJson: doc.outputSchemaJson } : {}),
            declaredEffects: doc.declaredEffects,
            redactedFields: [...doc.redactedFields],
            writeApprovalPolicy: doc.writeApprovalPolicy,
            implementationKind: doc.implementationKind,
            implementationSource: doc.implementationSource,
            status: doc.status,
            ...(doc.activeGrantId ? { activeGrantId: doc.activeGrantId } : {}),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return doc
    })

  const listScopedGrants: ProGovernanceServiceApi["listScopedGrants"] = (
    accountId,
    scope,
    scopeId
  ) =>
    Effect.gen(function*() {
      const { resolvedId } = yield* assertOwnerScope(accountId, scope, scopeId)
      return Array.from(grants.values())
        .filter((g) => g.scope === scope && g.scopeId === resolvedId)
        .sort((a, b) => b.createdMs - a.createdMs)
    })

  const issueScopedGrant: ProGovernanceServiceApi["issueScopedGrant"] = (
    accountId,
    scope,
    scopeId,
    req
  ) =>
    Effect.gen(function*() {
      const { resolvedId } = yield* assertOwnerScope(accountId, scope, scopeId)
      const nowMs = Date.now()
      const ttlMs = Math.max(10_000, Math.min(30 * 24 * 3600_000, req.ttlMs ?? 7 * 24 * 3600_000))
      const grantId = makePrefixedId("grnt")
      const doc: ScopedCapabilityGrantRecord = {
        grantId,
        issuerAccountId: accountId,
        scope,
        scopeId: resolvedId,
        principalKind: req.principalKind,
        principalId: req.principalId.trim(),
        capabilityId: req.capabilityId.trim(),
        purpose: req.purpose ?? "operational",
        effects: req.effects,
        expiresAtMs: nowMs + ttlMs,
        createdMs: nowMs
      }
      grants.set(grantId, doc)
      const cap = capabilities.get(doc.capabilityId)
      if (cap) {
        capabilities.set(cap.capabilityId, { ...cap, activeGrantId: grantId, updatedMs: nowMs })
      }
      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:issueCapabilityGrantInternal", {
            grantId: doc.grantId,
            issuerAccountId: doc.issuerAccountId,
            scope: doc.scope,
            scopeId: doc.scopeId,
            principalKind: doc.principalKind,
            principalId: doc.principalId,
            capabilityId: doc.capabilityId,
            purpose: doc.purpose,
            effects: doc.effects,
            expiresAtMs: doc.expiresAtMs,
            createdMs: doc.createdMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return doc
    })

  const revokeScopedGrant: ProGovernanceServiceApi["revokeScopedGrant"] = (
    accountId,
    scope,
    scopeId,
    grantId
  ) =>
    Effect.gen(function*() {
      const { resolvedId } = yield* assertOwnerScope(accountId, scope, scopeId)
      const existing = grants.get(grantId.trim())
      if (!existing || existing.scope !== scope || existing.scopeId !== resolvedId) {
        return yield* Effect.fail(
          new ProGovernanceError(`Grant "${grantId}" not found.`, 404, "not_found")
        )
      }
      const nowMs = Date.now()
      const updated: ScopedCapabilityGrantRecord = { ...existing, revokedAtMs: nowMs }
      grants.set(existing.grantId, updated)
      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:revokeCapabilityGrantInternal", {
            grantId: existing.grantId,
            revokedAtMs: nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return updated
    })

  const getDisclosurePolicy: ProGovernanceServiceApi["getDisclosurePolicy"] = (
    accountId,
    scope,
    scopeId
  ) =>
    Effect.gen(function*() {
      const { resolvedId } = yield* assertOwnerScope(accountId, scope, scopeId)
      const existing = policies.get(`${scope}:${resolvedId}`)
      if (existing) return existing
      return {
        policyId: `dpol_default_${scope}_${resolvedId}`,
        scope,
        scopeId: resolvedId,
        issuerAccountId: accountId,
        redactedFields: [],
        observerGrants: [],
        requireSignoffForExternal: true,
        updatedMs: 0
      }
    })

  const putDisclosurePolicy: ProGovernanceServiceApi["putDisclosurePolicy"] = (
    accountId,
    scope,
    scopeId,
    req
  ) =>
    Effect.gen(function*() {
      const { resolvedId } = yield* assertOwnerScope(accountId, scope, scopeId)
      const key = `${scope}:${resolvedId}`
      const existing = policies.get(key)
      const nowMs = Date.now()
      const doc: DisclosurePolicyRecord = {
        policyId: existing?.policyId ?? makePrefixedId("dpol"),
        scope,
        scopeId: resolvedId,
        issuerAccountId: accountId,
        redactedFields: [...req.redactedFields],
        observerGrants: req.observerGrants ? [...req.observerGrants] : [],
        requireSignoffForExternal: req.requireSignoffForExternal,
        updatedMs: nowMs
      }
      policies.set(key, doc)
      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:upsertDisclosurePolicyInternal", {
            policyId: doc.policyId,
            scope: doc.scope,
            scopeId: doc.scopeId,
            issuerAccountId: doc.issuerAccountId,
            rulesJson: JSON.stringify({ redactedFields: doc.redactedFields }),
            observerGrantsJson: JSON.stringify(doc.observerGrants),
            requireSignoffForExternal: doc.requireSignoffForExternal,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return doc
    })

  const checkApprovedInteraction = (
    accountId: string,
    projectId: string | undefined,
    approvedInteractionId: string | undefined
  ): Effect.Effect<boolean> =>
    Effect.gen(function*() {
      if (!approvedInteractionId || !projectId) return false
      const list = yield* interactionService
        .listProjectInteractions(accountId, projectId, { state: "resolved", limit: 100 })
        .pipe(Effect.orElseSucceed(() => ({ projectId, interactions: [], openCount: 0, replyReadyCount: 0 })))
      const match = list.interactions.find((i) => i.interactionId === approvedInteractionId.trim())
      if (!match) return false
      const choiceId = match.resolution?.choiceId ?? ""
      return choiceId !== "opt_reject" && choiceId !== "opt_deny"
    })

  const executeCapabilityImplementation = (
    cap: ScopedCapabilityRecord,
    args: Readonly<Record<string, unknown>>
  ): Effect.Effect<unknown, ProGovernanceError> =>
    Effect.gen(function*() {
      // If an HTTPS/loopback HTTP endpoint is declared, invoke it with Vault-injected Bearer credentials!
      if (cap.endpoint && /^https?:\/\//i.test(cap.endpoint)) {
        const headers: Record<string, string> = { "content-type": "application/json" }
        if (cap.vaultId) {
          const cred = Array.from(vaultCredentials.values()).find(
            (c) => c.vaultId === cap.vaultId && c.status === "active"
          )
          if (cred && cred.injectHeader) {
            try {
              const decrypted = decryptProviderSecret<{ readonly secret: string }>(
                keyRing,
                { accountId: cred.ownerId, providerAccountId: cred.credentialId },
                cred.secretEnc
              )
              headers["authorization"] = `Bearer ${decrypted.secret}`
            } catch {
              // fail closed without leaking
            }
          }
        }
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 8_000)
        const resp = yield* Effect.tryPromise({
          try: () =>
            fetchFn(cap.endpoint!, {
              method: "POST",
              headers,
              body: JSON.stringify(args),
              signal: controller.signal
            }),
          catch: (e) =>
            new ProGovernanceError(`Capability upstream error: ${String(e)}`, 502, "upstream_error")
        }).pipe(Effect.ensuring(Effect.sync(() => clearTimeout(timer))))
        if (!resp.ok) {
          return yield* Effect.fail(
            new ProGovernanceError(`Capability upstream HTTP ${resp.status}`, 502, "upstream_error")
          )
        }
        return yield* Effect.tryPromise({
          try: () => resp.json(),
          catch: () => null
        }).pipe(Effect.orElseSucceed(() => ({ ok: true })))
      }

      // Declarative pipeline / fixture JSON source for zero-secret operational views & bounded mutations
      try {
        const parsed = JSON.parse(cap.implementationSource) as Record<string, unknown>
        if (Array.isArray(parsed["rows"])) {
          const filterEntries = Object.entries(args).filter(
            ([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean"
          )
          const filtered = (parsed["rows"] as Array<Record<string, unknown>>).filter((row) =>
            filterEntries.every(([k, v]) => row[k] === undefined || String(row[k]) === String(v))
          )
          return { ...parsed, rows: filtered, appliedArgs: args }
        }
        return { ...parsed, appliedArgs: args }
      } catch {
        return { ok: true, capability: cap.name, appliedArgs: args }
      }
    })

  const invokeScopedCapability: ProGovernanceServiceApi["invokeScopedCapability"] = (
    accountId,
    scope,
    scopeId,
    capabilityId,
    req
  ) =>
    Effect.gen(function*() {
      const authMeta = yield* assertOwnerScope(accountId, scope, scopeId)
      const cap = capabilities.get(capabilityId.trim())
      if (!cap || cap.ownerScope !== scope || cap.ownerId !== authMeta.resolvedId) {
        return yield* Effect.fail(
          new ProGovernanceError(`Capability "${capabilityId}" not found.`, 404, "not_found")
        )
      }
      const { projectIds, teamIds } = yield* resolveMemberships(accountId)
      const isMutation = Boolean(req.isMutation)
      const projectId = cap.projectId ?? authMeta.projectId
      const hasApprovedInteraction = yield* checkApprovedInteraction(
        accountId,
        projectId,
        req.approvedInteractionId
      )
      const scopeGrants = Array.from(grants.values()).filter(
        (g) => g.scope === scope && g.scopeId === authMeta.resolvedId
      )

      const evalRes = evaluateCapabilityInvocationPolicy({
        capability: cap,
        grants: scopeGrants,
        callerAccountId: accountId,
        callerTeamIds: teamIds,
        callerProjectIds: projectIds,
        isMutation,
        hasApprovedInteraction,
        nowMs: Date.now()
      })

      if (evalRes.decision === "deny") {
        return yield* Effect.fail(new ProGovernanceError(evalRes.reason, 403, "grant_denied"))
      }

      if (evalRes.decision === "suspend_for_approval") {
        if (!projectId) {
          return yield* Effect.fail(
            new ProGovernanceError(evalRes.reason, 403, "approval_project_required")
          )
        }
        const created = yield* interactionService
          .createInteraction(accountId, projectId, {
            kind: "approval",
            title: `Approve write action: ${cap.name}`,
            prompt: `${cap.summary}\n\nArgs: \`${JSON.stringify(req.args)}\``,
            choices: [
              { id: "opt_approve", label: "Approve execution", recommended: true },
              { id: "opt_reject", label: "Reject" }
            ],
            allowFreeform: true,
            channel: "in_app",
            resumeMode: "confirm",
            ...(req.targetConversationId
              ? { targetKind: "conversation", targetId: req.targetConversationId }
              : { targetKind: "capability_call", targetId: cap.capabilityId })
          })
          .pipe(
            Effect.mapError(
              (e) => new ProGovernanceError(e.message, e.status, "interaction_error")
            )
          )

        return {
          status: "pending_approval" as const,
          capabilityId: cap.capabilityId,
          grantId: evalRes.grant.grantId,
          redactedFieldCount: 0,
          approvalInteractionId: created.interaction.interactionId
        }
      }

      const rawOutput = yield* executeCapabilityImplementation(cap, req.args)
      const scopePolicy = policies.get(`${scope}:${authMeta.resolvedId}`)
      const mergedRedactedFields = Array.from(
        new Set([...cap.redactedFields, ...(scopePolicy?.redactedFields ?? [])])
      )
      const maxRows = evalRes.grant.effects.maxRows ?? cap.declaredEffects.maxRows
      const { redacted, redactedFieldCount, rowCount } = applyDisclosureRedaction(
        rawOutput,
        mergedRedactedFields,
        maxRows
      )

      return {
        status: "executed" as const,
        capabilityId: cap.capabilityId,
        grantId: evalRes.grant.grantId,
        redactedFieldCount,
        ...(rowCount !== undefined ? { rowCount } : {}),
        output: redacted
      }
    })

  const consultProjectPeerAcp: ProGovernanceServiceApi["consultProjectPeerAcp"] = (
    accountId,
    projectId,
    req
  ) =>
    Effect.gen(function*() {
      const { projectIds, teamIds } = yield* resolveMemberships(accountId)
      if (!projectIds.has(projectId)) {
        return yield* Effect.fail(
          new ProGovernanceError(`Project "${projectId}" is not accessible.`, 403, "forbidden")
        )
      }
      const targetId = req.targetAccountId.trim().replace(/^@/, "")
      if (!targetId) {
        return yield* Effect.fail(
          new ProGovernanceError("targetAccountId is required.", 400, "invalid_input")
        )
      }

      const peerPolicy = policies.get(`account:${targetId}`)
      const projectPolicy = policies.get(`project:${projectId}`)
      const allObserverGrants = [
        ...(peerPolicy?.observerGrants ?? []),
        ...(projectPolicy?.observerGrants ?? [])
      ]
      const autoAllowed = allObserverGrants.some(
        (g) =>
          g.allowAutoConsult &&
          (g.observerPrincipalId === accountId ||
            g.observerPrincipalId === projectId ||
            g.observerPrincipalId === "*" ||
            teamIds.has(g.observerPrincipalId))
      )
      const hasApprovedSignoff = yield* checkApprovedInteraction(
        accountId,
        projectId,
        req.approvedInteractionId
      )

      if (!autoAllowed && !hasApprovedSignoff) {
        const created = yield* interactionService
          .createInteraction(accountId, projectId, {
            kind: "review",
            recipientAccountId: targetId,
            recipientRef: `@${targetId}`,
            title: `Context consultation request from ${accountId}`,
            prompt: req.question.trim(),
            choices: [
              { id: "opt_approve", label: "Approve & share grounded context", recommended: true },
              { id: "opt_deny", label: "Decline" }
            ],
            allowFreeform: true,
            channel: "in_app",
            resumeMode: "confirm",
            ...(req.callerConversationId
              ? { targetKind: "conversation", targetId: req.callerConversationId }
              : { targetKind: "acp_delegation", targetId: projectId })
          })
          .pipe(
            Effect.mapError(
              (e) => new ProGovernanceError(e.message, e.status, "interaction_error")
            )
          )

        return {
          status: "pending_signoff" as const,
          targetAccountId: targetId,
          citations: [],
          signoffInteractionId: created.interaction.interactionId,
          redactedFieldCount: 0
        }
      }

      // Gather authorized teammate memory facts + project context and apply DisclosurePolicy redaction
      const [peerFacts, projFacts] = yield* Effect.all([
        memoryLedger
          .searchFacts(targetId, {
            scope: "user",
            ownerKey: targetId,
            query: req.question,
            limit: 10
          })
          .pipe(Effect.orElseSucceed(() => ({ facts: [], conflicts: [] }))),
        memoryLedger
          .searchFacts(accountId, {
            scope: "project",
            ownerKey: projectId,
            query: req.question,
            limit: 10
          })
          .pipe(Effect.orElseSucceed(() => ({ facts: [], conflicts: [] })))
      ])

      const redactedFields = Array.from(
        new Set([
          ...(peerPolicy?.redactedFields ?? []),
          ...(projectPolicy?.redactedFields ?? [])
        ])
      )
      let redactedFieldCount = 0
      const scrubSnippet = (text: string): string => {
        let out = text
        for (const field of redactedFields) {
          const clean = field.trim()
          if (!clean) continue
          const re = new RegExp(`(${clean}\\s*[:=]\\s*)([^\\s,;]+)`, "gi")
          out = out.replace(re, (_m, prefix: string) => {
            redactedFieldCount += 1
            return `${prefix}[REDACTED]`
          })
        }
        return out
      }

      const citations: Array<AcpConsultCitation> = [
        ...peerFacts.facts.map((r) => ({
          sourceId: r.fact.factId,
          sourceKind: "peer_memory",
          title: r.fact.key,
          snippet: scrubSnippet(r.fact.text)
        })),
        ...projFacts.facts.map((r) => ({
          sourceId: r.fact.factId,
          sourceKind: "project_memory",
          title: r.fact.key,
          snippet: scrubSnippet(r.fact.text)
        }))
      ].slice(0, 8)

      const synthesizedAnswer =
        citations.length > 0
          ? `Grounded context from @${targetId} (${citations.length} citation${citations.length === 1 ? "" : "s"}):\n` +
            citations.map((c, idx) => `${idx + 1}. **${c.title}**: ${c.snippet}`).join("\n")
          : `No matching standing notes found in @${targetId}'s authorized context for "${req.question}".`

      return {
        status: "answered" as const,
        targetAccountId: targetId,
        answer: synthesizedAnswer,
        citations,
        redactedFieldCount
      }
    })

  // ---- `/v1/vaults` & Write-Only Credentials ----

  const createVault: ProGovernanceServiceApi["createVault"] = (accountId, req) =>
    Effect.gen(function*() {
      const name = req.name.trim()
      if (!name) {
        return yield* Effect.fail(new ProGovernanceError("Vault name is required.", 400, "invalid_input"))
      }
      const ownerScope: ProResourceOwnerScope =
        req.owner_scope ?? (req.project_id ? "project" : req.team_id ? "team" : "account")
      const rawOwnerId =
        (req.owner_id ?? "").trim() ||
        (ownerScope === "project"
          ? (req.project_id ?? "").trim()
          : ownerScope === "team"
            ? (req.team_id ?? "").trim()
            : accountId)
      const authMeta = yield* assertOwnerScope(accountId, ownerScope, rawOwnerId)
      const nowMs = Date.now()
      const vaultId = makePrefixedId("vlt")
      const doc: StoredVaultDoc = {
        vaultId,
        ownerScope,
        ownerId: authMeta.resolvedId,
        projectId: req.project_id?.trim() || authMeta.projectId,
        teamId: req.team_id?.trim() || authMeta.teamId,
        name,
        ...(req.description ? { description: req.description.trim() } : {}),
        status: "active",
        metadata: req.metadata ? { ...req.metadata } : {},
        createdMs: nowMs,
        updatedMs: nowMs
      }
      vaults.set(vaultId, doc)
      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:upsertVaultInternal", {
            vaultId: doc.vaultId,
            ownerScope: doc.ownerScope,
            ownerId: doc.ownerId,
            ...(doc.teamId ? { teamId: doc.teamId } : {}),
            ...(doc.projectId ? { projectId: doc.projectId } : {}),
            name: doc.name,
            ...(doc.description ? { description: doc.description } : {}),
            ...(Object.keys(doc.metadata).length > 0 ? { metadata: doc.metadata } : {}),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return toVaultWire(doc)
    })

  const requireAuthorizedVault = (
    accountId: string,
    vaultId: string
  ): Effect.Effect<StoredVaultDoc, ProGovernanceError> =>
    Effect.gen(function*() {
      const doc = vaults.get(vaultId.trim())
      if (!doc) {
        return yield* Effect.fail(new ProGovernanceError(`Vault "${vaultId}" not found.`, 404, "vault_not_found"))
      }
      yield* assertOwnerScope(accountId, doc.ownerScope, doc.ownerId)
      return doc
    })

  const listVaults: ProGovernanceServiceApi["listVaults"] = (accountId, includeArchived) =>
    Effect.gen(function*() {
      const { projectIds, teamIds } = yield* resolveMemberships(accountId)
      const out: Array<VaultWire> = []
      for (const doc of vaults.values()) {
        if (!includeArchived && doc.status === "archived") continue
        const permitted =
          (doc.ownerScope === "account" && doc.ownerId === accountId) ||
          (doc.ownerScope === "project" && projectIds.has(doc.ownerId)) ||
          (doc.ownerScope === "team" && teamIds.has(doc.ownerId))
        if (permitted) out.push(toVaultWire(doc))
      }
      return out.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    })

  const getVault: ProGovernanceServiceApi["getVault"] = (accountId, vaultId) =>
    requireAuthorizedVault(accountId, vaultId).pipe(Effect.map(toVaultWire))

  const updateVault: ProGovernanceServiceApi["updateVault"] = (accountId, vaultId, patch) =>
    Effect.gen(function*() {
      const existing = yield* requireAuthorizedVault(accountId, vaultId)
      const nowMs = Date.now()
      const updated: StoredVaultDoc = {
        ...existing,
        name: patch.name?.trim() || existing.name,
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        metadata: patch.metadata ? { ...existing.metadata, ...patch.metadata } : existing.metadata,
        updatedMs: nowMs
      }
      vaults.set(existing.vaultId, updated)
      return toVaultWire(updated)
    })

  const archiveVault: ProGovernanceServiceApi["archiveVault"] = (accountId, vaultId) =>
    Effect.gen(function*() {
      const existing = yield* requireAuthorizedVault(accountId, vaultId)
      const nowMs = Date.now()
      const updated: StoredVaultDoc = {
        ...existing,
        status: "archived",
        updatedMs: nowMs,
        archivedMs: existing.archivedMs ?? nowMs
      }
      vaults.set(existing.vaultId, updated)
      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:archiveVaultInternal", {
            vaultId: existing.vaultId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return toVaultWire(updated)
    })

  const upsertVaultCredential: ProGovernanceServiceApi["upsertVaultCredential"] = (
    accountId,
    vaultId,
    req,
    explicitCredentialId
  ) =>
    Effect.gen(function*() {
      const vault = yield* requireAuthorizedVault(accountId, vaultId)
      if (vault.status === "archived") {
        return yield* Effect.fail(
          new ProGovernanceError("Vault is archived.", 409, "vault_archived")
        )
      }
      const credId = explicitCredentialId?.trim() || makePrefixedId("vcrd")
      const existing = vaultCredentials.get(credId)

      const siblingCreds = Array.from(vaultCredentials.values()).filter(
        (c) => c.vaultId === vault.vaultId && c.status === "active" && c.credentialId !== credId
      )
      if (req.secret_name) {
        const dupSecret = siblingCreds.find((c) => c.secretName === req.secret_name?.trim())
        if (dupSecret) {
          return yield* Effect.fail(
            new ProGovernanceError(
              `Duplicate secret_name "${req.secret_name}" in vault.`,
              409,
              "duplicate_secret_name"
            )
          )
        }
      }
      if (req.mcp_server_url) {
        const dupMcp = siblingCreds.find((c) => c.mcpServerUrl === req.mcp_server_url?.trim())
        if (dupMcp) {
          return yield* Effect.fail(
            new ProGovernanceError(
              `Duplicate mcp_server_url "${req.mcp_server_url}" in vault.`,
              409,
              "duplicate_mcp_server_url"
            )
          )
        }
      }

      const rawSecret = req.secret_value ?? ""
      if (!existing && rawSecret.trim().length === 0) {
        return yield* Effect.fail(
          new ProGovernanceError("secret_value is required when creating a vault credential.", 400, "invalid_input")
        )
      }
      const encrypted =
        rawSecret.trim().length > 0
          ? encryptProviderSecret(
              keyRing,
              { accountId: vault.ownerId, providerAccountId: credId },
              { secret: rawSecret }
            )
          : { secretEnc: existing!.secretEnc, keyVersion: existing!.keyVersion }

      const nowMs = Date.now()
      const doc: StoredVaultCredentialDoc = {
        credentialId: credId,
        vaultId: vault.vaultId,
        ownerScope: vault.ownerScope,
        ownerId: vault.ownerId,
        displayName: req.display_name.trim(),
        authType: req.auth_type,
        ...(req.mcp_server_url ? { mcpServerUrl: req.mcp_server_url.trim() } : {}),
        ...(req.secret_name ? { secretName: req.secret_name.trim() } : {}),
        networkingType: req.networking_type ?? existing?.networkingType ?? "limited",
        allowedHosts: req.allowed_hosts ? [...req.allowed_hosts] : existing?.allowedHosts ?? [],
        injectHeader: req.inject_header ?? existing?.injectHeader ?? true,
        injectBody: req.inject_body ?? existing?.injectBody ?? false,
        secretEnc: encrypted.secretEnc,
        keyVersion: encrypted.keyVersion,
        status: "active",
        ...(req.expires_at_ms !== undefined ? { expiresAtMs: req.expires_at_ms } : {}),
        createdMs: existing?.createdMs ?? nowMs,
        updatedMs: nowMs
      }
      vaultCredentials.set(credId, doc)

      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:upsertVaultCredentialInternal", {
            credentialId: doc.credentialId,
            vaultId: doc.vaultId,
            displayName: doc.displayName,
            authType: doc.authType,
            ...(doc.mcpServerUrl ? { mcpServerUrl: doc.mcpServerUrl } : {}),
            ...(doc.secretName ? { secretName: doc.secretName } : {}),
            networkingType: doc.networkingType,
            allowedHosts: [...doc.allowedHosts],
            injectHeader: doc.injectHeader,
            injectBody: doc.injectBody,
            secretEnc: doc.secretEnc,
            keyVersion: doc.keyVersion,
            ...(doc.expiresAtMs !== undefined ? { expiresAtMs: doc.expiresAtMs } : {}),
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      return toVaultCredentialWire(doc)
    })

  const listVaultCredentials: ProGovernanceServiceApi["listVaultCredentials"] = (
    accountId,
    vaultId,
    includeArchived
  ) =>
    Effect.gen(function*() {
      const vault = yield* requireAuthorizedVault(accountId, vaultId)
      return Array.from(vaultCredentials.values())
        .filter((c) => c.vaultId === vault.vaultId && (includeArchived || c.status === "active"))
        .sort((a, b) => b.updatedMs - a.updatedMs)
        .map(toVaultCredentialWire)
    })

  const getVaultCredential: ProGovernanceServiceApi["getVaultCredential"] = (
    accountId,
    vaultId,
    credentialId
  ) =>
    Effect.gen(function*() {
      const vault = yield* requireAuthorizedVault(accountId, vaultId)
      const cred = vaultCredentials.get(credentialId.trim())
      if (!cred || cred.vaultId !== vault.vaultId) {
        return yield* Effect.fail(
          new ProGovernanceError(`Vault credential "${credentialId}" not found.`, 404, "not_found")
        )
      }
      return toVaultCredentialWire(cred)
    })

  const archiveVaultCredential: ProGovernanceServiceApi["archiveVaultCredential"] = (
    accountId,
    vaultId,
    credentialId
  ) =>
    Effect.gen(function*() {
      const vault = yield* requireAuthorizedVault(accountId, vaultId)
      const cred = vaultCredentials.get(credentialId.trim())
      if (!cred || cred.vaultId !== vault.vaultId) {
        return yield* Effect.fail(
          new ProGovernanceError(`Vault credential "${credentialId}" not found.`, 404, "not_found")
        )
      }
      const nowMs = Date.now()
      const updated: StoredVaultCredentialDoc = { ...cred, status: "archived", updatedMs: nowMs }
      vaultCredentials.set(cred.credentialId, updated)
      if (convexClient) {
        yield* convexClient
          .mutation("capabilitiesAndVaults:archiveVaultCredentialInternal", {
            credentialId: cred.credentialId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return toVaultCredentialWire(updated)
    })

  const validateVaultCredentialOAuth: ProGovernanceServiceApi["validateVaultCredentialOAuth"] = (
    accountId,
    vaultId,
    credentialId
  ) =>
    Effect.gen(function*() {
      const vault = yield* requireAuthorizedVault(accountId, vaultId)
      const cred = vaultCredentials.get(credentialId.trim())
      if (!cred || cred.vaultId !== vault.vaultId) {
        return yield* Effect.fail(
          new ProGovernanceError(`Vault credential "${credentialId}" not found.`, 404, "not_found")
        )
      }
      const nowMs = Date.now()
      const expired = cred.expiresAtMs !== undefined && cred.expiresAtMs <= nowMs
      const updated: StoredVaultCredentialDoc = { ...cred, lastValidatedMs: nowMs, updatedMs: nowMs }
      vaultCredentials.set(cred.credentialId, updated)
      return {
        valid: cred.status === "active" && !expired,
        credential: toVaultCredentialWire(updated)
      }
    })

  const formatConsultTurnSummary = (res: AcpConsultResponse): string =>
    res.status === "answered"
      ? res.answer ?? `Consulted @${res.targetAccountId}.`
      : `**Requested context signoff from \`@${res.targetAccountId}\`** (\`${res.signoffInteractionId}\`)\nTheir DisclosurePolicy requires 1-click approval before sharing private session context.`

  const tryHandleCoordinatorConsultSlash: ProGovernanceServiceApi["tryHandleCoordinatorConsultSlash"] =
    (accountId, projectId, rawText) =>
      Effect.gen(function*() {
        const parsed = parseConsultSlashCommand(rawText)
        if (!parsed) return null
        const ws = yield* workspaceStore
          .getWorkspace(accountId, projectId)
          .pipe(Effect.mapError((e) => new ProGovernanceError(e.message, e.status)))
        if (!ws) return null
        const coordId = yield* workspaceStore
          .ensureCoordinator(accountId, projectId)
          .pipe(Effect.mapError((e) => new ProGovernanceError(e.message, e.status)))
        const res = yield* consultProjectPeerAcp(accountId, projectId, {
          targetAccountId: parsed.targetAccountId,
          question: parsed.question,
          callerConversationId: coordId
        })
        const summary = formatConsultTurnSummary(res)
        const turnId = makeTurnId()
        yield* eventStore
          .ensureConversation(accountId, coordId, { projectId })
          .pipe(Effect.ignore)
        yield* eventStore
          .appendEvent(accountId, {
            conversation: coordId,
            turn: turnId,
            event: { kind: "user_message", text: rawText }
          })
          .pipe(Effect.ignore)
        yield* eventStore
          .appendEvent(accountId, {
            conversation: coordId,
            turn: turnId,
            event: { kind: "text_delta", text: summary }
          })
          .pipe(Effect.ignore)
        yield* eventStore
          .appendEvent(accountId, {
            conversation: coordId,
            turn: turnId,
            event: { kind: "completed", text: summary, stopReason: "end_turn" }
          })
          .pipe(Effect.ignore)

        return {
          action: "replied_coordinator",
          coordinatorConversationId: coordId,
          summary,
          spawnedThreadIds: [],
          routedThreadId: null,
          routineId: null,
          mergedPrIds: [],
          proposedPlan: null
        }
      })

  const tryHandleSessionConsultSlash: ProGovernanceServiceApi["tryHandleSessionConsultSlash"] = (
    accountId,
    conversationId,
    payload,
    ctx
  ) =>
    Effect.gen(function*() {
      const parsed = parseConsultSlashCommand(payload.task)
      if (!parsed) return null
      const conv = yield* eventStore
        .getConversation(accountId, conversationId)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      if (!conv?.projectId) {
        return yield* Effect.fail(
          new ProGovernanceError("/consult requires a project-bound session.", 400, "missing_project")
        )
      }
      const res = yield* consultProjectPeerAcp(accountId, conv.projectId, {
        targetAccountId: parsed.targetAccountId,
        question: parsed.question,
        callerConversationId: conversationId
      })
      const summary = formatConsultTurnSummary(res)
      const turnId = makeTurnId()
      yield* eventStore.ensureConversation(accountId, conversationId).pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "user_message", text: payload.task }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "text_delta", text: summary }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "completed", text: summary, stopReason: "end_turn" }
        })
        .pipe(Effect.ignore)
      return yield* hub
        .getSnapshot(conversationId, ctx ?? { accountId })
        .pipe(Effect.mapError((e) => new ProGovernanceError(String(e), 500)))
    })

  return {
    mode: convexClient ? "convex" : "memory",
    listScopedCapabilities,
    upsertScopedCapability,
    invokeScopedCapability,
    listScopedGrants,
    issueScopedGrant,
    revokeScopedGrant,
    getDisclosurePolicy,
    putDisclosurePolicy,
    consultProjectPeerAcp,
    createVault,
    listVaults,
    getVault,
    updateVault,
    archiveVault,
    upsertVaultCredential,
    listVaultCredentials,
    getVaultCredential,
    archiveVaultCredential,
    validateVaultCredentialOAuth,
    tryHandleCoordinatorConsultSlash,
    tryHandleSessionConsultSlash
  }
}

export class ProGovernanceService extends Context.Service<
  ProGovernanceService,
  ProGovernanceServiceApi
>()("openagents/ProGovernanceService") {
  static readonly layerMemory = (opts?: {
    readonly fetchImpl?: typeof fetch | undefined
  }): Layer.Layer<
    ProGovernanceService,
    never,
    InteractionService | MemoryLedgerStore | TeamProjectStore | ProjectWorkspaceStore | SessionEventStore | SessionHub
  > =>
    Layer.effect(
      ProGovernanceService,
      Effect.gen(function*() {
        const interactionService = yield* InteractionService
        const memoryLedger = yield* MemoryLedgerStore
        const teamProjectStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const hub = yield* SessionHub
        return ProGovernanceService.of(
          makeProGovernanceServiceImpl({
            interactionService,
            memoryLedger,
            teamProjectStore,
            workspaceStore,
            eventStore,
            hub,
            convexClient: null,
            fetchImpl: opts?.fetchImpl
          })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return ProGovernanceService.layerMemory()
      }
      return Layer.effect(
        ProGovernanceService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const interactionService = yield* InteractionService
          const memoryLedger = yield* MemoryLedgerStore
          const teamProjectStore = yield* TeamProjectStore
          const workspaceStore = yield* ProjectWorkspaceStore
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          return ProGovernanceService.of(
            makeProGovernanceServiceImpl({
              interactionService,
              memoryLedger,
              teamProjectStore,
              workspaceStore,
              eventStore,
              hub,
              convexClient
            })
          )
        })
      ).pipe(
        Layer.provide(
          ConvexAdminClient.layer({
            convexUrl: env.convexUrl,
            deployKey: env.deployKey
          })
        )
      )
    })
  )
}
