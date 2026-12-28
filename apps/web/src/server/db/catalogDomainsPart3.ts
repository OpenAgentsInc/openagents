/**
 * Domain Table Catalog Part 3 (`D7..D8`, 18 tables):
 *   - D7 Agents, Projects, Environments & Vaults (13 tables)
 *   - D8 Memory & ATIF Traces (5 tables)
 */
import { Schema } from "effect"
import * as S from "./sharedSchemas.ts"
import { col, defineTableCatalogEntry, idx, type TableCatalogEntry } from "./tableTypes.ts"

// ---- D7: Agents, Projects, Environments & Vaults (13 tables) ----

export const agentDeviceCodesTable = defineTableCatalogEntry({
  sqlName: "agent_device_codes",
  domain: "d7_agents_projects_vaults",
  idPrefix: "adcd",
  columns: [
    col.text("deviceCodeHash"),
    col.text("userCode"),
    col.text("clientName"),
    col.json("requestedScopes"),
    col.text("teamHint", { optional: true }),
    col.text("projectHint", { optional: true }),
    col.text("accessHint", { optional: true }),
    col.text("status"),
    col.text("approvedByAccountId", { optional: true }),
    col.text("approvedTeamId", { optional: true }),
    col.text("approvedProjectId", { optional: true }),
    col.text("approvedDefaultAccess", { optional: true }),
    col.json("approvedScopes", { optional: true }),
    col.text("tokenSessionId", { optional: true }),
    col.text("encryptedToken", { optional: true }),
    col.bigint("tokenExpiresAtMs", { optional: true }),
    col.bigint("approvedAtMs", { optional: true }),
    col.bigint("consumedAtMs", { optional: true }),
    col.bigint("revokedAtMs", { optional: true }),
    col.bigint("lastPolledAtMs", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("expiresAtMs")
  ],
  indexes: [
    idx("by_deviceCodeHash", ["deviceCodeHash"]),
    idx("by_userCode", ["userCode"]),
    idx("by_account_created", ["approvedByAccountId", "createdMs"]),
    idx("by_tokenSessionId", ["tokenSessionId"]),
    idx("by_expiresAt", ["expiresAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    deviceCodeHash: Schema.String,
    userCode: Schema.String,
    clientName: Schema.String,
    requestedScopes: Schema.Array(Schema.String),
    teamHint: Schema.optional(Schema.String),
    projectHint: Schema.optional(Schema.String),
    accessHint: Schema.optional(S.ConversationAccessSchema),
    status: S.AgentDeviceAuthStatusSchema,
    approvedByAccountId: Schema.optional(Schema.String),
    approvedTeamId: Schema.optional(Schema.String),
    approvedProjectId: Schema.optional(Schema.String),
    approvedDefaultAccess: Schema.optional(S.ConversationAccessSchema),
    approvedScopes: Schema.optional(Schema.Array(Schema.String)),
    tokenSessionId: Schema.optional(Schema.String),
    encryptedToken: Schema.optional(Schema.String),
    tokenExpiresAtMs: Schema.optional(Schema.Number),
    approvedAtMs: Schema.optional(Schema.Number),
    consumedAtMs: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number),
    lastPolledAtMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    expiresAtMs: Schema.Number
  })
})

export const agentRegistrationsTable = defineTableCatalogEntry({
  sqlName: "agent_registrations",
  domain: "d7_agents_projects_vaults",
  idPrefix: "areg",
  columns: [
    col.text("registrationId"),
    col.text("registrationTokenHash"),
    col.text("claimCode"),
    col.text("accountId"),
    col.text("agentName"),
    col.text("keyLabel"),
    col.text("minTier"),
    col.text("status"),
    col.text("githubUserId", { optional: true }),
    col.text("githubLogin", { optional: true }),
    col.text("githubName", { optional: true }),
    col.text("githubEmail", { optional: true }),
    col.text("apiKeyId", { optional: true }),
    col.text("apiKeyPrefix", { optional: true }),
    col.text("encryptedApiKey", { optional: true }),
    col.json("scopes", { optional: true }),
    col.text("creditGrantId", { optional: true }),
    col.bigint("creditGrantedMicros", { optional: true }),
    col.text("creditGrantStatus", { optional: true }),
    col.bigint("creditExpiresAtMs", { optional: true }),
    col.bigint("completedAtMs", { optional: true }),
    col.bigint("claimedAtMs", { optional: true }),
    col.bigint("lastPolledAtMs", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("expiresAtMs")
  ],
  indexes: [
    idx("by_registrationId", ["registrationId"]),
    idx("by_registrationTokenHash", ["registrationTokenHash"]),
    idx("by_claimCode", ["claimCode"]),
    idx("by_accountId", ["accountId"]),
    idx("by_githubUserId", ["githubUserId"]),
    idx("by_expiresAt", ["expiresAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    registrationId: Schema.String,
    registrationTokenHash: Schema.String,
    claimCode: Schema.String,
    accountId: Schema.String,
    agentName: Schema.String,
    keyLabel: Schema.String,
    minTier: Schema.String,
    status: S.AgentRegistrationStatusSchema,
    githubUserId: Schema.optional(Schema.String),
    githubLogin: Schema.optional(Schema.String),
    githubName: Schema.optional(Schema.String),
    githubEmail: Schema.optional(Schema.String),
    apiKeyId: Schema.optional(Schema.String),
    apiKeyPrefix: Schema.optional(Schema.String),
    encryptedApiKey: Schema.optional(Schema.String),
    scopes: Schema.optional(Schema.Array(Schema.String)),
    creditGrantId: Schema.optional(Schema.String),
    creditGrantedMicros: Schema.optional(Schema.Number),
    creditGrantStatus: Schema.optional(S.AgentCreditGrantStatusSchema),
    creditExpiresAtMs: Schema.optional(Schema.Number),
    completedAtMs: Schema.optional(Schema.Number),
    claimedAtMs: Schema.optional(Schema.Number),
    lastPolledAtMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    expiresAtMs: Schema.Number
  })
})

export const agentRuntimesTable = defineTableCatalogEntry({
  sqlName: "agent_runtimes",
  domain: "d7_agents_projects_vaults",
  idPrefix: "artm",
  columns: [
    col.text("runtimeId"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.text("displayName"),
    col.text("kind"),
    col.text("registryAgentId", { optional: true }),
    col.json("transportConfig"),
    col.text("hostScope"),
    col.text("desktopHostId", { optional: true }),
    col.json("capabilities"),
    col.text("status"),
    col.text("version", { optional: true }),
    col.bool("managedPolicyLocked"),
    col.text("providerAccountId", { optional: true }),
    col.bigint("lastCheckedAtMs", { optional: true }),
    col.text("lastError", { optional: true }),
    col.bigint("createdAtMs"),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_runtimeId", ["runtimeId"]),
    idx("by_accountId", ["accountId", "updatedAtMs"]),
    idx("by_account_runtimeId", ["accountId", "runtimeId"]),
    idx("by_teamId", ["teamId", "updatedAtMs"]),
    idx("by_account_desktopHostId", ["accountId", "desktopHostId"])
  ],
  fieldsSchema: Schema.Struct({
    runtimeId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    displayName: Schema.String,
    kind: S.AgentRuntimeKindSchema,
    registryAgentId: Schema.optional(Schema.String),
    transportConfig: S.AgentRuntimeTransportConfigSchema,
    hostScope: S.AgentRuntimeHostScopeSchema,
    desktopHostId: Schema.optional(Schema.String),
    capabilities: S.AgentRuntimeCapabilitiesSchema,
    status: S.AgentRuntimeStatusSchema,
    version: Schema.optional(Schema.String),
    managedPolicyLocked: Schema.Boolean,
    providerAccountId: Schema.optional(Schema.String),
    lastCheckedAtMs: Schema.optional(Schema.Number),
    lastError: Schema.optional(Schema.String),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const publicProjectsTable = defineTableCatalogEntry({
  sqlName: "public_projects",
  domain: "d7_agents_projects_vaults",
  idPrefix: "proj",
  columns: [
    col.text("projectId"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.text("parentProjectId", { optional: true }),
    col.text("slug"),
    col.text("name"),
    col.text("icon", { optional: true }),
    col.text("visibility"),
    col.text("statusLabel", { optional: true }),
    col.text("description", { optional: true }),
    col.text("publicSummary", { optional: true }),
    col.text("goal", { optional: true }),
    col.text("license", { optional: true }),
    col.text("githubRepo"),
    col.json("companionRepos", { optional: true }),
    col.json("githubMilestones", { optional: true }),
    col.json("trackedPaths", { optional: true }),
    col.json("issueQuery", { optional: true }),
    col.json("dependencies", { optional: true }),
    col.json("milestones", { optional: true }),
    col.json("telemetry", { optional: true }),
    col.text("planDocPath", { optional: true }),
    col.text("planMarkdown", { optional: true }),
    col.bool("pinned", { optional: true }),
    col.bool("archived", { optional: true }),
    col.text("createdByAccountId", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_projectId", ["projectId"]),
    idx("by_account", ["accountId", "updatedMs"]),
    idx("by_team", ["teamId", "updatedMs"]),
    idx("by_team_slug", ["teamId", "slug"]),
    idx("by_visibility", ["visibility", "updatedMs"])
  ],
  fieldsSchema: Schema.Struct({
    projectId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    parentProjectId: Schema.optional(Schema.String),
    slug: Schema.String,
    name: Schema.String,
    icon: Schema.optional(Schema.String),
    visibility: S.ProjectVisibilitySchema,
    statusLabel: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    publicSummary: Schema.optional(Schema.String),
    goal: Schema.optional(Schema.String),
    license: Schema.optional(Schema.String),
    githubRepo: Schema.String,
    companionRepos: Schema.optional(Schema.Array(Schema.String)),
    githubMilestones: Schema.optional(Schema.Array(S.PublicProjectGitHubMilestoneSchema)),
    trackedPaths: Schema.optional(Schema.Array(Schema.String)),
    issueQuery: Schema.optional(S.ProjectIssueQuerySchema),
    dependencies: Schema.optional(Schema.Array(S.ProjectDependencySchema)),
    milestones: Schema.optional(Schema.Array(S.PublicProjectMilestoneSchema)),
    telemetry: Schema.optional(Schema.Array(S.PublicProjectTelemetryStatSchema)),
    planDocPath: Schema.optional(Schema.String),
    planMarkdown: Schema.optional(Schema.String),
    pinned: Schema.optional(Schema.Boolean),
    archived: Schema.optional(Schema.Boolean),
    createdByAccountId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const environmentsTable = defineTableCatalogEntry({
  sqlName: "environments",
  domain: "d7_agents_projects_vaults",
  idPrefix: "envr",
  columns: [
    col.text("accountId"),
    col.text("envId"),
    col.text("teamId", { optional: true }),
    col.text("projectId", { optional: true }),
    col.text("envKind", { optional: true }),
    col.text("name"),
    col.text("description"),
    col.text("image"),
    col.json("repos"),
    col.text("setupCommand"),
    col.text("networkingJson", { optional: true }),
    col.text("packagesJson", { optional: true }),
    col.text("envKeyDigest", { optional: true }),
    col.bigint("archivedAtMs", { optional: true }),
    col.bool("isDefault"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_account_envId", ["accountId", "envId"]),
    idx("by_account_default", ["accountId", "isDefault"]),
    idx("by_team", ["teamId", "updatedMs"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    envId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    envKind: Schema.optional(S.EnvironmentKindSchema),
    name: Schema.String,
    description: Schema.String,
    image: Schema.String,
    repos: Schema.Array(S.EnvironmentRepoSchema),
    setupCommand: Schema.String,
    networkingJson: Schema.optional(Schema.String),
    packagesJson: Schema.optional(Schema.String),
    envKeyDigest: Schema.optional(Schema.String),
    archivedAtMs: Schema.optional(Schema.Number),
    isDefault: Schema.Boolean,
    updatedMs: Schema.Number
  })
})

export const providerAccountsTable = defineTableCatalogEntry({
  sqlName: "provider_accounts",
  domain: "d7_agents_projects_vaults",
  idPrefix: "pvac",
  columns: [
    col.text("providerAccountId"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.text("provider"),
    col.text("label"),
    col.text("authKind"),
    col.text("backend", { optional: true }),
    col.text("executionScope"),
    col.text("desktopHostId", { optional: true }),
    col.text("identitySummary"),
    col.json("availableModels"),
    col.text("status"),
    col.text("statusDetail", { optional: true }),
    col.bigint("resetAtMs", { optional: true }),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_accountId", ["accountId", "updatedMs"]),
    idx("by_providerAccountId", ["providerAccountId"]),
    idx("by_account_providerAccountId", ["accountId", "providerAccountId"]),
    idx("by_account_desktopHostId", ["accountId", "desktopHostId"]),
    idx("by_desktopHostId", ["desktopHostId"]),
    idx("by_teamId", ["teamId", "updatedMs"])
  ],
  fieldsSchema: Schema.Struct({
    providerAccountId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    provider: S.ProviderKindSchema,
    label: Schema.String,
    authKind: S.ProviderAuthKindSchema,
    backend: Schema.optional(S.ProviderBackendSchema),
    executionScope: S.ProviderExecutionScopeSchema,
    desktopHostId: Schema.optional(Schema.String),
    identitySummary: Schema.String,
    availableModels: Schema.Array(S.ProviderModelInfoSchema),
    status: S.ProviderAccountStatusSchema,
    statusDetail: Schema.optional(Schema.String),
    resetAtMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number
  })
})

export const providerAccountSecretsTable = defineTableCatalogEntry({
  sqlName: "provider_account_secrets",
  domain: "d7_agents_projects_vaults",
  idPrefix: "pvsc",
  columns: [
    col.text("providerAccountId"),
    col.text("accountId"),
    col.text("recordKind", { optional: true }),
    col.text("secretEnc"),
    col.text("keyVersion"),
    col.bigint("expiresAtMs", { optional: true }),
    col.bigint("refreshLockUntilMs", { optional: true }),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_providerAccountId", ["providerAccountId"]),
    idx("by_account_providerAccountId", ["accountId", "providerAccountId"]),
    idx("by_accountId", ["accountId"]),
    idx("by_expiresAtMs", ["expiresAtMs"]),
    idx("by_recordKind_expiresAtMs", ["recordKind", "expiresAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    providerAccountId: Schema.String,
    accountId: Schema.String,
    recordKind: Schema.optional(Schema.Literals(["credential", "pending_oauth"])),
    secretEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    refreshLockUntilMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number
  })
})

export const githubStatusTable = defineTableCatalogEntry({
  sqlName: "github_status",
  domain: "d7_agents_projects_vaults",
  idPrefix: "ghst",
  columns: [
    col.text("accountId"),
    col.bool("connected"),
    col.text("login", { optional: true }),
    col.json("scopes"),
    col.bool("needsReauth"),
    col.bigint("updatedMs")
  ],
  indexes: [idx("by_accountId", ["accountId"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    connected: Schema.Boolean,
    login: Schema.optional(Schema.String),
    scopes: Schema.Array(Schema.String),
    needsReauth: Schema.Boolean,
    updatedMs: Schema.Number
  })
})

export const githubTokensTable = defineTableCatalogEntry({
  sqlName: "github_tokens",
  domain: "d7_agents_projects_vaults",
  idPrefix: "ghtk",
  columns: [
    col.text("accountId"),
    col.text("tokenEnc"),
    col.text("keyVersion"),
    col.bigint("expiresAtMs", { optional: true }),
    col.bigint("updatedMs")
  ],
  indexes: [idx("by_accountId", ["accountId"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    tokenEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number
  })
})

export const mcpCredentialsTable = defineTableCatalogEntry({
  sqlName: "mcp_credentials",
  domain: "d7_agents_projects_vaults",
  idPrefix: "mcpc",
  columns: [
    col.text("lookupKey"),
    col.text("kind"),
    col.text("accountId"),
    col.text("projectId"),
    col.text("connectorId"),
    col.text("issuer"),
    col.text("resourceUri"),
    col.text("tokenEnc"),
    col.text("keyVersion"),
    col.bigint("expiresAtMs", { optional: true }),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_lookupKey", ["lookupKey"]),
    idx("by_account_project_kind", ["accountId", "projectId", "kind"]),
    idx("by_account_project_resource", ["accountId", "projectId", "resourceUri"]),
    idx("by_kind_expiresAt", ["kind", "expiresAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    lookupKey: Schema.String,
    kind: S.McpCredentialKindSchema,
    accountId: Schema.String,
    projectId: Schema.String,
    connectorId: Schema.String,
    issuer: Schema.String,
    resourceUri: Schema.String,
    tokenEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number
  })
})

export const browserSessionsTable = defineTableCatalogEntry({
  sqlName: "browser_sessions",
  domain: "d7_agents_projects_vaults",
  idPrefix: "brsn",
  columns: [
    col.text("sessionId"),
    col.text("accountId"),
    col.text("origin"),
    col.text("label"),
    col.text("status"),
    col.text("storageMode"),
    col.text("hostKind"),
    col.json("grantedOrigins"),
    col.text("previewSessionId", { optional: true }),
    col.bigint("cookieCount"),
    col.text("ciphertextEnc", { optional: true }),
    col.text("keyVersion", { optional: true }),
    col.bigint("lastUsedAtMs"),
    col.bigint("createdAtMs"),
    col.bigint("expiresAtMs", { optional: true }),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_sessionId", ["sessionId"]),
    idx("by_accountId", ["accountId", "lastUsedAtMs"]),
    idx("by_account_sessionId", ["accountId", "sessionId"]),
    idx("by_account_origin", ["accountId", "origin"])
  ],
  fieldsSchema: Schema.Struct({
    sessionId: Schema.String,
    accountId: Schema.String,
    origin: Schema.String,
    label: Schema.String,
    status: S.BrowserSessionStatusSchema,
    storageMode: S.BrowserStorageModeSchema,
    hostKind: S.BrowserHostKindSchema,
    grantedOrigins: Schema.Array(Schema.String),
    previewSessionId: Schema.optional(Schema.String),
    cookieCount: Schema.Number,
    ciphertextEnc: Schema.optional(Schema.String),
    keyVersion: Schema.optional(Schema.String),
    lastUsedAtMs: Schema.Number,
    createdAtMs: Schema.Number,
    expiresAtMs: Schema.optional(Schema.Number),
    updatedAtMs: Schema.Number
  })
})

export const webhookDeliveriesTable = defineTableCatalogEntry({
  sqlName: "webhook_deliveries",
  domain: "d7_agents_projects_vaults",
  idPrefix: "whdl",
  columns: [
    col.text("deliveryId"),
    col.text("eventName", { optional: true }),
    col.bigint("receivedMs"),
    col.bigint("expiresAtMs")
  ],
  indexes: [idx("by_deliveryId", ["deliveryId"]), idx("by_expiresAt", ["expiresAtMs"])],
  fieldsSchema: Schema.Struct({
    deliveryId: Schema.String,
    eventName: Schema.optional(Schema.String),
    receivedMs: Schema.Number,
    expiresAtMs: Schema.Number
  })
})

export const prFixIterationsTable = defineTableCatalogEntry({
  sqlName: "pr_fix_iterations",
  domain: "d7_agents_projects_vaults",
  idPrefix: "prfx",
  columns: [
    col.text("repoSlug"),
    col.bigint("prNumber"),
    col.bigint("iterations"),
    col.text("projectId", { optional: true }),
    col.text("lastReason", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  indexes: [idx("by_repo_pr", ["repoSlug", "prNumber"]), idx("by_updated", ["updatedMs"])],
  fieldsSchema: Schema.Struct({
    repoSlug: Schema.String,
    prNumber: Schema.Number,
    iterations: Schema.Number,
    projectId: Schema.optional(Schema.String),
    lastReason: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

// ---- D8: Memory & ATIF Traces (5 tables) ----

export const memoryFactsTable = defineTableCatalogEntry({
  sqlName: "memory_facts",
  domain: "d8_memory_traces",
  idPrefix: "mfac",
  columns: [
    col.text("factId"),
    col.text("accountId"),
    col.text("scope"),
    col.text("ownerKey"),
    col.text("key"),
    col.bigint("version"),
    col.text("text"),
    col.text("state"),
    col.text("reason"),
    col.bigint("eventSeq"),
    col.bigint("supersededBySeq", { optional: true }),
    col.text("sourceKind"),
    col.text("sourceRef"),
    col.text("sourceConversationId", { optional: true }),
    col.text("sourceTurnId", { optional: true }),
    col.text("citationRef", { optional: true }),
    col.bigint("validFromMs"),
    col.bigint("validUntilMs"),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_account_scope_owner_key", ["accountId", "scope", "ownerKey", "key"]),
    idx("by_account_scope_owner_state", ["accountId", "scope", "ownerKey", "state"]),
    idx("by_account_updated", ["accountId", "updatedMs"])
  ],
  fieldsSchema: Schema.Struct({
    factId: Schema.String,
    accountId: Schema.String,
    scope: S.MemoryScopeSchema,
    ownerKey: Schema.String,
    key: Schema.String,
    version: Schema.Number,
    text: Schema.String,
    state: S.MemoryFactStateSchema,
    reason: S.MemoryReasonSchema,
    eventSeq: Schema.Number,
    supersededBySeq: Schema.optional(Schema.Number),
    sourceKind: S.MemorySourceKindSchema,
    sourceRef: Schema.String,
    sourceConversationId: Schema.optional(Schema.String),
    sourceTurnId: Schema.optional(Schema.String),
    citationRef: Schema.optional(Schema.String),
    validFromMs: Schema.Number,
    validUntilMs: Schema.Number,
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const memoryEventsTable = defineTableCatalogEntry({
  sqlName: "memory_events",
  domain: "d8_memory_traces",
  idPrefix: "mevt",
  columns: [
    col.text("accountId"),
    col.bigint("sequence"),
    col.text("op"),
    col.text("scope"),
    col.text("ownerKey"),
    col.text("key"),
    col.text("text"),
    col.bool("redacted"),
    col.text("reason"),
    col.text("sourceKind"),
    col.text("sourceRef"),
    col.text("sourceConversationId", { optional: true }),
    col.text("sourceTurnId", { optional: true }),
    col.text("citationRef", { optional: true }),
    col.bigint("validFromMs"),
    col.bigint("validUntilMs"),
    col.text("contentDigest"),
    col.text("previousDigest"),
    col.text("digest"),
    col.bigint("createdMs")
  ],
  indexes: [
    idx("by_account_scope_owner_seq", ["accountId", "scope", "ownerKey", "sequence"]),
    idx("by_account_key", ["accountId", "key"]),
    idx("by_digest", ["digest"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    sequence: Schema.Number,
    op: S.MemoryOpSchema,
    scope: S.MemoryScopeSchema,
    ownerKey: Schema.String,
    key: Schema.String,
    text: Schema.String,
    redacted: Schema.Boolean,
    reason: S.MemoryReasonSchema,
    sourceKind: S.MemorySourceKindSchema,
    sourceRef: Schema.String,
    sourceConversationId: Schema.optional(Schema.String),
    sourceTurnId: Schema.optional(Schema.String),
    citationRef: Schema.optional(Schema.String),
    validFromMs: Schema.Number,
    validUntilMs: Schema.Number,
    contentDigest: Schema.String,
    previousDigest: Schema.String,
    digest: Schema.String,
    createdMs: Schema.Number
  })
})

export const atifTracesTable = defineTableCatalogEntry({
  sqlName: "atif_traces",
  domain: "d8_memory_traces",
  idPrefix: "atrc",
  columns: [
    col.text("traceId"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.text("access", { optional: true }),
    col.json("memberAccountIds", { optional: true }),
    col.text("schemaVersion"),
    col.text("trajectoryId"),
    col.text("externalSessionId"),
    col.text("sourceHarness"),
    col.text("title"),
    col.text("project"),
    col.text("cwd", { optional: true }),
    col.text("gitBranch", { optional: true }),
    col.text("agentName"),
    col.json("modelNames"),
    col.json("toolNames"),
    col.json("tags"),
    col.text("state"),
    col.bigint("stepCount"),
    col.bigint("turnCount"),
    col.bigint("toolCallCount"),
    col.bigint("failedToolCallCount"),
    col.bigint("promptTokens"),
    col.bigint("completionTokens"),
    col.bigint("cachedTokens"),
    col.bigint("costUsdMicros"),
    col.bigint("byteLength"),
    col.text("artifactSha256"),
    col.text("stepsDigest"),
    col.text("startedAt", { optional: true }),
    col.text("endedAt", { optional: true }),
    col.text("searchText"),
    col.text("rawAtif", { optional: true }),
    col.text("blobStorageId", { optional: true, blobRef: true }),
    col.bigint("uploadedMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_account_trace_id", ["accountId", "traceId"]),
    idx("by_account_digest", ["accountId", "artifactSha256"]),
    idx("by_account_uploaded", ["accountId", "uploadedMs"]),
    idx("by_account_source_uploaded", ["accountId", "sourceHarness", "uploadedMs"]),
    idx("by_account_external", ["accountId", "sourceHarness", "externalSessionId"]),
    idx("by_trace_id", ["traceId"]),
    idx("by_team_uploaded", ["teamId", "uploadedMs"])
  ],
  fieldsSchema: Schema.Struct({
    traceId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    access: Schema.optional(S.ConversationAccessSchema),
    memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
    schemaVersion: Schema.String,
    trajectoryId: Schema.String,
    externalSessionId: Schema.String,
    sourceHarness: S.AtifTraceSourceSchema,
    title: Schema.String,
    project: Schema.String,
    cwd: Schema.optional(Schema.String),
    gitBranch: Schema.optional(Schema.String),
    agentName: Schema.String,
    modelNames: Schema.Array(Schema.String),
    toolNames: Schema.Array(Schema.String),
    tags: Schema.Array(Schema.String),
    state: S.AtifTraceStateSchema,
    stepCount: Schema.Number,
    turnCount: Schema.Number,
    toolCallCount: Schema.Number,
    failedToolCallCount: Schema.Number,
    promptTokens: Schema.Number,
    completionTokens: Schema.Number,
    cachedTokens: Schema.Number,
    costUsdMicros: Schema.Number,
    byteLength: Schema.Number,
    artifactSha256: Schema.String,
    stepsDigest: Schema.String,
    startedAt: Schema.optional(Schema.String),
    endedAt: Schema.optional(Schema.String),
    searchText: Schema.String,
    rawAtif: Schema.optional(Schema.String),
    blobStorageId: Schema.optional(S.BlobStorageIdSchema),
    uploadedMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const atifTraceUploadsTable = defineTableCatalogEntry({
  sqlName: "atif_trace_uploads",
  domain: "d8_memory_traces",
  idPrefix: "atup",
  columns: [
    col.text("uploadId"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.text("access", { optional: true }),
    col.json("memberAccountIds", { optional: true }),
    col.text("sourceHarness", { optional: true }),
    col.text("externalSessionId", { optional: true }),
    col.text("project", { optional: true }),
    col.text("title", { optional: true }),
    col.json("tags"),
    col.bigint("totalChunks"),
    col.bigint("totalBytes"),
    col.text("expectedSha256"),
    col.bigint("createdMs"),
    col.bigint("expiresMs")
  ],
  uniqueConstraints: [["account_id", "upload_id"]],
  indexes: [
    idx("by_account_upload_id", ["accountId", "uploadId"], { unique: true }),
    idx("by_expires", ["expiresMs"])
  ],
  fieldsSchema: Schema.Struct({
    uploadId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    access: Schema.optional(S.ConversationAccessSchema),
    memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
    sourceHarness: Schema.optional(S.AtifTraceSourceSchema),
    externalSessionId: Schema.optional(Schema.String),
    project: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    tags: Schema.Array(Schema.String),
    totalChunks: Schema.Number,
    totalBytes: Schema.Number,
    expectedSha256: Schema.String,
    createdMs: Schema.Number,
    expiresMs: Schema.Number
  })
})

export const atifTraceUploadChunksTable = defineTableCatalogEntry({
  sqlName: "atif_trace_upload_chunks",
  domain: "d8_memory_traces",
  idPrefix: "atuc",
  columns: [
    col.text("uploadId"),
    col.text("accountId"),
    col.bigint("chunkIndex"),
    col.text("sha256"),
    col.text("data"),
    col.bigint("byteLength"),
    col.bigint("createdMs")
  ],
  foreignKeys: [
    {
      sqlColumns: ["account_id", "upload_id"],
      targetSqlTable: "atif_trace_uploads",
      targetSqlColumns: ["account_id", "upload_id"],
      onDelete: "CASCADE"
    }
  ],
  indexes: [
    idx("by_upload", ["uploadId"]),
    idx("by_account_upload_chunk", ["accountId", "uploadId", "chunkIndex"])
  ],
  fieldsSchema: Schema.Struct({
    uploadId: Schema.String,
    accountId: Schema.String,
    chunkIndex: Schema.Number,
    sha256: Schema.String,
    data: Schema.String,
    byteLength: Schema.Number,
    createdMs: Schema.Number
  })
})

export const earnBugReportsTable = defineTableCatalogEntry({
  sqlName: "earn_bug_reports",
  domain: "d8_memory_traces",
  idPrefix: "ebgr",
  columns: [
    col.text("reportId"),
    col.text("faultSignature"),
    col.text("errorCode"),
    col.text("subsystem"),
    col.json("normalizedStackTop3"),
    col.text("reporterAccountId"),
    col.text("reporterPubkeyHex", { optional: true }),
    col.text("psionicCodeVersion"),
    col.text("buildProfile"),
    col.text("osGpuFingerprint"),
    col.text("reproCommand"),
    col.text("scrubReceiptSha256"),
    col.text("stepsDigest"),
    col.text("atifSliceJson"),
    col.text("so09FrameJson", { optional: true }),
    col.text("hardNegativeJsonlLine", { optional: true }),
    col.bool("reproducedCleanRoom"),
    col.text("status"),
    col.bigint("awardedSats"),
    col.text("idempotencyUuidV5"),
    col.text("sparkTransferId", { optional: true }),
    col.bool("realBitcoinMoved"),
    col.bigint("createdAtMs"),
    col.bigint("settledAtMs", { optional: true })
  ],
  indexes: [
    idx("by_faultSignature", ["faultSignature"], { unique: true }),
    idx("by_reportId", ["reportId"]),
    idx("by_reporter_created", ["reporterAccountId", "createdAtMs"]),
    idx("by_status_created", ["status", "createdAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    reportId: Schema.String,
    faultSignature: Schema.String,
    errorCode: Schema.String,
    subsystem: Schema.String,
    normalizedStackTop3: Schema.Array(Schema.String),
    reporterAccountId: Schema.String,
    reporterPubkeyHex: Schema.optional(Schema.String),
    psionicCodeVersion: Schema.String,
    buildProfile: Schema.String,
    osGpuFingerprint: Schema.String,
    reproCommand: Schema.String,
    scrubReceiptSha256: Schema.String,
    stepsDigest: Schema.String,
    atifSliceJson: Schema.String,
    so09FrameJson: Schema.optional(Schema.String),
    hardNegativeJsonlLine: Schema.optional(Schema.String),
    reproducedCleanRoom: Schema.Boolean,
    status: Schema.Literals([
      "verified_settled",
      "verified_pending_spark",
      "duplicate_rejected",
      "unreproduced_rejected"
    ]),
    awardedSats: Schema.Number,
    idempotencyUuidV5: Schema.String,
    sparkTransferId: Schema.optional(Schema.String),
    realBitcoinMoved: Schema.Boolean,
    createdAtMs: Schema.Number,
    settledAtMs: Schema.optional(Schema.Number)
  })
})

export const DOMAIN_TABLES_PART3: ReadonlyArray<TableCatalogEntry> = [
  // D7 (13)
  agentDeviceCodesTable,
  agentRegistrationsTable,
  agentRuntimesTable,
  publicProjectsTable,
  environmentsTable,
  providerAccountsTable,
  providerAccountSecretsTable,
  githubStatusTable,
  githubTokensTable,
  mcpCredentialsTable,
  browserSessionsTable,
  webhookDeliveriesTable,
  prFixIterationsTable,
  // D8 (6)
  memoryFactsTable,
  memoryEventsTable,
  atifTracesTable,
  atifTraceUploadsTable,
  atifTraceUploadChunksTable,
  earnBugReportsTable
]
