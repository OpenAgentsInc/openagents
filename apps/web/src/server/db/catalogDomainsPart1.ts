/**
 * Domain Table Catalog Part 1 (`D1..D4`, 30 tables):
 *   - D1 Accounts, Billing & Teams (11 tables)
 *   - D2 E2EE, KMS & Cloud Mirror (6 tables)
 *   - D3 Conversations, Turns, Snapshots & Shares (7 tables)
 *   - D4 Desktop Fleet & Remote Execution (6 tables)
 */
import { Schema } from "effect"
import * as S from "./sharedSchemas.ts"
import { col, defineTableCatalogEntry, idx, type TableCatalogEntry } from "./tableTypes.ts"

// ---- D1: Accounts, Billing & Teams (11 tables) ----

export const accountsTable = defineTableCatalogEntry({
  sqlName: "accounts",
  domain: "d1_accounts_billing_teams",
  idPrefix: "acct",
  columns: [
    col.text("accountId"),
    col.text("email", { optional: true }),
    col.text("displayName", { optional: true }),
    col.text("avatarUrl", { optional: true }),
    col.text("workosOrgId", { optional: true }),
    col.text("plan", { optional: true }),
    col.text("offlineSyncPreference", { optional: true }),
    col.json("preferences", { optional: true }),
    col.text("billingEmail", { optional: true, nullable: true }),
    col.json("billingAddress", { optional: true, nullable: true }),
    col.text("stripeCustomerId", { optional: true }),
    col.bigint("monthlyBudgetUsdMicros", { optional: true, nullable: true }),
    col.bool("zdrPreferred", { optional: true }),
    col.text("encryptionTier", { optional: true }),
    col.text("promptCacheMode", { optional: true }),
    col.bigint("updatedMs")
  ],
  indexes: [idx("by_accountId", ["accountId"]), idx("by_email", ["email"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    email: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    avatarUrl: Schema.optional(Schema.String),
    workosOrgId: Schema.optional(Schema.String),
    plan: Schema.optional(S.AccountPlanSchema),
    offlineSyncPreference: Schema.optional(S.OfflineSyncPreferenceSchema),
    preferences: Schema.optional(S.AccountPreferencesSchema),
    billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
    billingAddress: Schema.optional(Schema.NullOr(S.BillingAddressSchema)),
    stripeCustomerId: Schema.optional(Schema.String),
    monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
    zdrPreferred: Schema.optional(Schema.Boolean),
    encryptionTier: Schema.optional(S.EncryptionTierSchema),
    promptCacheMode: Schema.optional(S.PromptCacheModeSchema),
    updatedMs: Schema.Number
  })
})

export const accountBalancesTable = defineTableCatalogEntry({
  sqlName: "account_balances",
  domain: "d1_accounts_billing_teams",
  idPrefix: "abal",
  columns: [
    col.text("accountId"),
    col.bigint("paidMsat"),
    col.bigint("promoMicros"),
    col.bigint("promoNearestExpiryMs", { nullable: true }),
    col.bigint("updatedMs")
  ],
  indexes: [idx("by_accountId", ["accountId"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    paidMsat: Schema.Number,
    promoMicros: Schema.Number,
    promoNearestExpiryMs: Schema.NullOr(Schema.Number),
    updatedMs: Schema.Number
  })
})

export const creditGrantsTable = defineTableCatalogEntry({
  sqlName: "credit_grants",
  domain: "d1_accounts_billing_teams",
  idPrefix: "cgrt",
  columns: [
    col.text("grantId"),
    col.text("grantType"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.json("allowedModels", { optional: true }),
    col.text("githubUserId"),
    col.text("githubLogin"),
    col.bigint("initialMicros"),
    col.bigint("remainingMicros"),
    col.bigint("grantedAtMs"),
    col.bigint("expiresAtMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_accountId", ["accountId"]),
    idx("by_teamId", ["teamId"]),
    idx("by_githubUserId", ["githubUserId"]),
    idx("by_grantId", ["grantId"]),
    idx("by_grantType", ["grantType"])
  ],
  fieldsSchema: Schema.Struct({
    grantId: Schema.String,
    grantType: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    allowedModels: Schema.optional(Schema.Array(Schema.String)),
    githubUserId: Schema.String,
    githubLogin: Schema.String,
    initialMicros: Schema.Number,
    remainingMicros: Schema.Number,
    grantedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const creditLedgerTable = defineTableCatalogEntry({
  sqlName: "credit_ledger",
  domain: "d1_accounts_billing_teams",
  idPrefix: "cled",
  columns: [
    col.text("entryId"),
    col.text("accountId"),
    col.text("teamId", { optional: true }),
    col.text("actorAccountId", { optional: true }),
    col.text("kind"),
    col.bigint("deltaMicros"),
    col.bigint("amountMicros"),
    col.bigint("balanceAfterMicros"),
    col.text("reason"),
    col.text("model", { optional: true }),
    col.text("conversationId", { optional: true }),
    col.text("turnId", { optional: true }),
    col.text("grantId", { optional: true }),
    col.text("stopReason", { optional: true }),
    col.bigint("inputTokens", { optional: true }),
    col.bigint("outputTokens", { optional: true }),
    col.bigint("cachedTokens", { optional: true }),
    col.bigint("reasoningTokens", { optional: true }),
    col.bigint("createdAtMs")
  ],
  indexes: [
    idx("by_account_created", ["accountId", "createdAtMs"]),
    idx("by_account_turn", ["accountId", "turnId"]),
    idx("by_entryId", ["entryId"])
  ],
  fieldsSchema: Schema.Struct({
    entryId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    actorAccountId: Schema.optional(Schema.String),
    kind: S.CreditLedgerEntryKindSchema,
    deltaMicros: Schema.Number,
    amountMicros: Schema.Number,
    balanceAfterMicros: Schema.Number,
    reason: Schema.String,
    model: Schema.optional(Schema.String),
    conversationId: Schema.optional(Schema.String),
    turnId: Schema.optional(Schema.String),
    grantId: Schema.optional(Schema.String),
    stopReason: Schema.optional(Schema.String),
    inputTokens: Schema.optional(Schema.Number),
    outputTokens: Schema.optional(Schema.Number),
    cachedTokens: Schema.optional(Schema.Number),
    reasoningTokens: Schema.optional(Schema.Number),
    createdAtMs: Schema.Number
  })
})

export const referralStatsTable = defineTableCatalogEntry({
  sqlName: "referral_stats",
  domain: "d1_accounts_billing_teams",
  idPrefix: "refs",
  columns: [
    col.text("accountId"),
    col.text("code"),
    col.text("vanityHandle", { optional: true }),
    col.bigint("pendingCount"),
    col.bigint("activatedCount"),
    col.bigint("earnedMicros"),
    col.bigint("kickbackMicros"),
    col.bigint("updatedMs")
  ],
  indexes: [idx("by_accountId", ["accountId"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    code: Schema.String,
    vanityHandle: Schema.optional(Schema.String),
    pendingCount: Schema.Number,
    activatedCount: Schema.Number,
    earnedMicros: Schema.Number,
    kickbackMicros: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const devicesTable = defineTableCatalogEntry({
  sqlName: "devices",
  domain: "d1_accounts_billing_teams",
  idPrefix: "dev",
  columns: [
    col.text("accountId"),
    col.text("deviceId"),
    col.text("name"),
    col.text("platform"),
    col.text("kemPublicKeyB64", { optional: true }),
    col.text("sigPublicKeyB64", { optional: true }),
    col.text("status", { optional: true }),
    col.text("approvedByDeviceId", { optional: true }),
    col.text("approvalSig", { optional: true }),
    col.bigint("lastCommittedDeviceOpSeq", { optional: true }),
    col.bigint("revokedAtMs", { optional: true }),
    col.bigint("lastSyncMs"),
    col.bigint("createdMs")
  ],
  indexes: [
    idx("by_account", ["accountId"]),
    idx("by_account_device", ["accountId", "deviceId"]),
    idx("by_account_status", ["accountId", "status"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    deviceId: Schema.String,
    name: Schema.String,
    platform: Schema.String,
    kemPublicKeyB64: Schema.optional(Schema.String),
    sigPublicKeyB64: Schema.optional(Schema.String),
    status: Schema.optional(S.E2eeDeviceStatusSchema),
    approvedByDeviceId: Schema.optional(Schema.String),
    approvalSig: Schema.optional(Schema.String),
    lastCommittedDeviceOpSeq: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number),
    lastSyncMs: Schema.Number,
    createdMs: Schema.Number
  })
})

export const revokedSessionsTable = defineTableCatalogEntry({
  sqlName: "revoked_sessions",
  domain: "d1_accounts_billing_teams",
  idPrefix: "revs",
  columns: [
    col.text("sid"),
    col.text("accountId"),
    col.bigint("revokedAtMs"),
    col.text("reason", { optional: true }),
    col.bigint("expiresAtMs", { optional: true })
  ],
  indexes: [
    idx("by_sid", ["sid"]),
    idx("by_account", ["accountId"]),
    idx("by_revokedAt", ["revokedAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    sid: Schema.String,
    accountId: Schema.String,
    revokedAtMs: Schema.Number,
    reason: Schema.optional(Schema.String),
    expiresAtMs: Schema.optional(Schema.Number)
  })
})

export const authRateLimitsTable = defineTableCatalogEntry({
  sqlName: "auth_rate_limits",
  domain: "d1_accounts_billing_teams",
  idPrefix: "arlm",
  columns: [
    col.text("bucketKey"),
    col.bigint("count"),
    col.bigint("windowStartMs"),
    col.bigint("windowMs"),
    col.bigint("updatedAtMs")
  ],
  indexes: [idx("by_bucketKey", ["bucketKey"]), idx("by_updatedAt", ["updatedAtMs"])],
  fieldsSchema: Schema.Struct({
    bucketKey: Schema.String,
    count: Schema.Number,
    windowStartMs: Schema.Number,
    windowMs: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const teamsTable = defineTableCatalogEntry({
  sqlName: "teams",
  domain: "d1_accounts_billing_teams",
  idPrefix: "team",
  columns: [
    col.text("teamId"),
    col.text("name"),
    col.text("slug"),
    col.text("description", { optional: true }),
    col.text("publicDescription", { optional: true }),
    col.json("publicLinks", { optional: true }),
    col.text("logoUrl", { optional: true }),
    col.text("plan"),
    col.text("status"),
    col.text("visibility", { optional: true }),
    col.text("ownerAccountId"),
    col.text("workosOrgId", { optional: true }),
    col.json("settings", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_teamId", ["teamId"]),
    idx("by_slug", ["slug"]),
    idx("by_visibility_slug", ["visibility", "slug"]),
    idx("by_owner", ["ownerAccountId", "updatedMs"])
  ],
  fieldsSchema: Schema.Struct({
    teamId: Schema.String,
    name: Schema.String,
    slug: Schema.String,
    description: Schema.optional(Schema.String),
    publicDescription: Schema.optional(Schema.String),
    publicLinks: Schema.optional(Schema.Array(S.PublicLinkSchema)),
    logoUrl: Schema.optional(Schema.String),
    plan: S.TeamPlanSchema,
    status: S.TeamStatusSchema,
    visibility: Schema.optional(S.TeamVisibilitySchema),
    ownerAccountId: Schema.String,
    workosOrgId: Schema.optional(Schema.String),
    settings: Schema.optional(S.TeamSettingsSchema),
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const teamMembersTable = defineTableCatalogEntry({
  sqlName: "team_members",
  domain: "d1_accounts_billing_teams",
  idPrefix: "tmbr",
  columns: [
    col.text("teamId"),
    col.text("accountId"),
    col.text("role"),
    col.text("email", { optional: true }),
    col.text("displayName", { optional: true }),
    col.bigint("joinedMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_team", ["teamId", "joinedMs"]),
    idx("by_account", ["accountId", "joinedMs"]),
    idx("by_team_account", ["teamId", "accountId"])
  ],
  fieldsSchema: Schema.Struct({
    teamId: Schema.String,
    accountId: Schema.String,
    role: S.TeamRoleSchema,
    email: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    joinedMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const teamInvitationsTable = defineTableCatalogEntry({
  sqlName: "team_invitations",
  domain: "d1_accounts_billing_teams",
  idPrefix: "tinv",
  columns: [
    col.text("inviteId"),
    col.text("teamId"),
    col.text("email"),
    col.text("role"),
    col.text("invitedByAccountId"),
    col.text("status"),
    col.bigint("createdMs"),
    col.bigint("expiresMs"),
    col.bigint("acceptedMs", { optional: true })
  ],
  indexes: [
    idx("by_inviteId", ["inviteId"]),
    idx("by_team_status", ["teamId", "status", "createdMs"]),
    idx("by_email_status", ["email", "status", "createdMs"])
  ],
  fieldsSchema: Schema.Struct({
    inviteId: Schema.String,
    teamId: Schema.String,
    email: Schema.String,
    role: S.TeamRoleSchema,
    invitedByAccountId: Schema.String,
    status: S.TeamInvitationStatusSchema,
    createdMs: Schema.Number,
    expiresMs: Schema.Number,
    acceptedMs: Schema.optional(Schema.Number)
  })
})

// ---- D2: E2EE, KMS & Cloud Mirror (6 tables) ----

export const accountKeyEpochsTable = defineTableCatalogEntry({
  sqlName: "account_key_epochs",
  domain: "d2_e2ee_kms_cloud_mirror",
  idPrefix: "akep",
  columns: [
    col.text("accountId"),
    col.bigint("epoch"),
    col.bigint("minWriteEpoch"),
    col.text("prevEpochHash"),
    col.text("epochDirectoryJson"),
    col.text("epochHistoryBoxEnc", { optional: true }),
    col.text("directorySig"),
    col.text("createdByDeviceId", { optional: true }),
    col.bigint("createdMs")
  ],
  indexes: [idx("by_account", ["accountId"]), idx("by_account_epoch", ["accountId", "epoch"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    epoch: Schema.Number,
    minWriteEpoch: Schema.Number,
    prevEpochHash: Schema.String,
    epochDirectoryJson: Schema.String,
    epochHistoryBoxEnc: Schema.optional(Schema.String),
    directorySig: Schema.String,
    createdByDeviceId: Schema.optional(Schema.String),
    createdMs: Schema.Number
  })
})

export const deviceKeyBundlesTable = defineTableCatalogEntry({
  sqlName: "device_key_bundles",
  domain: "d2_e2ee_kms_cloud_mirror",
  idPrefix: "dkbd",
  columns: [
    col.text("accountId"),
    col.bigint("epoch"),
    col.text("targetId"),
    col.text("targetKind", { optional: true }),
    col.text("wrappedKeyEnvelopeB64"),
    col.text("createdByDeviceId", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  indexes: [
    idx("by_account_epoch", ["accountId", "epoch"]),
    idx("by_account_epoch_target", ["accountId", "epoch", "targetId"]),
    idx("by_account_target", ["accountId", "targetId"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    epoch: Schema.Number,
    targetId: Schema.String,
    targetKind: Schema.optional(S.E2eeBundleTargetKindSchema),
    wrappedKeyEnvelopeB64: Schema.String,
    createdByDeviceId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const tenantEncryptionKeysTable = defineTableCatalogEntry({
  sqlName: "tenant_encryption_keys",
  domain: "d2_e2ee_kms_cloud_mirror",
  idPrefix: "tdek",
  columns: [
    col.text("tenantScope"),
    col.text("tenantId"),
    col.bigint("keyEpoch"),
    col.text("kmsProvider"),
    col.text("kmsKeyResource"),
    col.text("kmsKeyVersion"),
    col.text("hkdfSaltKeyVersion", { optional: true }),
    col.text("wrappedDekB64"),
    col.text("cmkConfigId", { optional: true }),
    col.text("status"),
    col.bigint("writeCountEstimate"),
    col.bigint("createdMs"),
    col.bigint("rotatedAtMs", { optional: true }),
    col.bigint("revokedAtMs", { optional: true })
  ],
  indexes: [
    idx("by_tenant_epoch", ["tenantScope", "tenantId", "keyEpoch"]),
    idx("by_tenant_status", ["tenantScope", "tenantId", "status"]),
    idx("by_kmsKeyVersion", ["kmsKeyVersion"]),
    idx("by_cmkConfigId", ["cmkConfigId"])
  ],
  fieldsSchema: Schema.Struct({
    tenantScope: Schema.Literals(["account", "team", "workspace"]),
    tenantId: Schema.String,
    keyEpoch: Schema.Number,
    kmsProvider: Schema.Literals(["gcp_kms", "aws_kms", "local_dev"]),
    kmsKeyResource: Schema.String,
    kmsKeyVersion: Schema.String,
    hkdfSaltKeyVersion: Schema.optional(Schema.String),
    wrappedDekB64: Schema.String,
    cmkConfigId: Schema.optional(Schema.String),
    status: Schema.Literals(["active", "decrypt_only", "revoked"]),
    writeCountEstimate: Schema.Number,
    createdMs: Schema.Number,
    rotatedAtMs: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number)
  })
})

export const cmkConfigurationsTable = defineTableCatalogEntry({
  sqlName: "cmk_configurations",
  domain: "d2_e2ee_kms_cloud_mirror",
  idPrefix: "cmkc",
  columns: [
    col.text("teamId"),
    col.text("cmkKeyId"),
    col.text("kmsProvider"),
    col.text("kmsKeyResource"),
    col.text("serviceAccountEmail"),
    col.text("status"),
    col.bigint("lastVerifiedMs"),
    col.bigint("createdMs")
  ],
  indexes: [
    idx("by_teamId", ["teamId"]),
    idx("by_cmkKeyId", ["cmkKeyId"]),
    idx("by_status", ["status"])
  ],
  fieldsSchema: Schema.Struct({
    teamId: Schema.String,
    cmkKeyId: Schema.String,
    kmsProvider: Schema.Literals(["gcp_kms", "aws_kms"]),
    kmsKeyResource: Schema.String,
    serviceAccountEmail: Schema.String,
    status: Schema.Literals(["pending_verify", "active", "key_unavailable", "revoked"]),
    lastVerifiedMs: Schema.Number,
    createdMs: Schema.Number
  })
})

export const cloudMirrorKeyRingsTable = defineTableCatalogEntry({
  sqlName: "cloud_mirror_key_rings",
  domain: "d2_e2ee_kms_cloud_mirror",
  idPrefix: "cmkr",
  columns: [
    col.text("ownerAccountId"),
    col.bigint("keyEpoch"),
    col.text("wrappedKeyBase64Url"),
    col.text("ivBase64Url"),
    col.text("prfSaltBase64Url"),
    col.text("credentialId", { optional: true }),
    col.bigint("updatedAtMs")
  ],
  indexes: [idx("by_owner", ["ownerAccountId"])],
  fieldsSchema: Schema.Struct({
    ownerAccountId: Schema.String,
    keyEpoch: Schema.Number,
    wrappedKeyBase64Url: Schema.String,
    ivBase64Url: Schema.String,
    prfSaltBase64Url: Schema.String,
    credentialId: Schema.optional(Schema.String),
    updatedAtMs: Schema.Number
  })
})

export const cloudMirroredSessionsTable = defineTableCatalogEntry({
  sqlName: "cloud_mirrored_sessions",
  domain: "d2_e2ee_kms_cloud_mirror",
  idPrefix: "cmsn",
  columns: [
    col.text("ownerAccountId"),
    col.text("originHostId"),
    col.text("originSessionId"),
    col.text("hostName"),
    col.text("platform"),
    col.text("harness"),
    col.bigint("keyEpoch"),
    col.bigint("latestSeq"),
    col.bigint("updatedAtMs"),
    col.text("oa3eSummaryWire"),
    col.text("inlineOa3eTranscriptWire", { optional: true }),
    col.text("transcriptBlobStorageId", { optional: true, blobRef: true }),
    col.text("handoffCheckpointJson", { optional: true }),
    col.text("continuedConversationId", { optional: true })
  ],
  indexes: [
    idx("by_owner_origin", ["ownerAccountId", "originHostId", "originSessionId"]),
    idx("by_owner_updated", ["ownerAccountId", "updatedAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    ownerAccountId: Schema.String,
    originHostId: Schema.String,
    originSessionId: Schema.String,
    hostName: Schema.String,
    platform: Schema.String,
    harness: Schema.String,
    keyEpoch: Schema.Number,
    latestSeq: Schema.Number,
    updatedAtMs: Schema.Number,
    oa3eSummaryWire: Schema.String,
    inlineOa3eTranscriptWire: Schema.optional(Schema.String),
    transcriptBlobStorageId: Schema.optional(S.BlobStorageIdSchema),
    handoffCheckpointJson: Schema.optional(Schema.String),
    continuedConversationId: Schema.optional(Schema.String)
  })
})

// ---- D3: Conversations, Turns, Snapshots & Shares (7 tables) ----

export const conversationsTable = defineTableCatalogEntry({
  sqlName: "conversations",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "conv",
  columns: [
    col.text("accountId"),
    col.text("externalId"),
    col.text("teamId", { optional: true }),
    col.text("projectId", { optional: true }),
    col.text("access", { optional: true }),
    col.json("memberAccountIds", { optional: true }),
    col.text("threadRole", { optional: true }),
    col.text("parentCoordinatorId", { optional: true }),
    col.text("branchName", { optional: true }),
    col.text("executionTarget", { optional: true }),
    col.text("desktopHostId", { optional: true }),
    col.text("triageState", { optional: true }),
    col.text("triageSummary", { optional: true }),
    col.text("blockedQuestion", { optional: true }),
    col.bigint("progressDone", { optional: true }),
    col.bigint("progressTotal", { optional: true }),
    col.text("threadModel", { optional: true }),
    col.text("threadEffort", { optional: true }),
    col.text("providerAccountId", { optional: true }),
    col.text("harness", { optional: true }),
    col.json("providerCapabilities", { optional: true }),
    col.bool("unread", { optional: true }),
    col.bigint("lastReadAtMs", { optional: true }),
    col.bigint("snoozedUntilMs", { optional: true }),
    col.bigint("settledAtMs", { optional: true }),
    col.bool("autoSettleOptOut", { optional: true }),
    col.text("forkedFromConversationId", { optional: true }),
    col.text("forkedAtTurnId", { optional: true }),
    col.bigint("archivedAtMs", { optional: true }),
    col.text("parentSessionId", { optional: true }),
    col.bool("isSideChat", { optional: true }),
    col.bool("isShared", { optional: true }),
    col.text("title"),
    col.bool("pinned"),
    col.bool("archived"),
    col.bigint("revision"),
    col.text("sourceDevice"),
    col.text("workspace"),
    col.bigint("lastEventSeq"),
    col.text("activeTurnId", { optional: true }),
    col.bigint("openInteractionCount", { optional: true }),
    col.json("activeInteractionIds", { optional: true }),
    col.bool("deleting", { optional: true }),
    col.text("encryptionTier", { optional: true }),
    col.bigint("keyEpoch", { optional: true }),
    col.text("ciphertextEnvelope", { optional: true }),
    col.text("deviceId", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  uniqueConstraints: [["account_id", "external_id"]],
  indexes: [
    idx("by_account_externalId", ["accountId", "externalId"], { unique: true }),
    idx("by_account_sidebar", ["accountId", "archived", "pinned", "updatedMs"]),
    idx("by_team_sidebar", ["teamId", "archived", "pinned", "updatedMs"]),
    idx("by_project", ["projectId", "updatedMs"]),
    idx("by_externalId", ["externalId"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    externalId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    access: Schema.optional(S.ConversationAccessSchema),
    memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
    threadRole: Schema.optional(S.ThreadRoleSchema),
    parentCoordinatorId: Schema.optional(Schema.String),
    branchName: Schema.optional(Schema.String),
    executionTarget: Schema.optional(S.ThreadExecutionTargetSchema),
    desktopHostId: Schema.optional(Schema.String),
    triageState: Schema.optional(S.ThreadTriageStateSchema),
    triageSummary: Schema.optional(Schema.String),
    blockedQuestion: Schema.optional(Schema.String),
    progressDone: Schema.optional(Schema.Number),
    progressTotal: Schema.optional(Schema.Number),
    threadModel: Schema.optional(Schema.String),
    threadEffort: Schema.optional(S.EffortLevelSchema),
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(S.ProviderHarnessSchema),
    providerCapabilities: Schema.optional(S.ProviderCapabilitiesSchema),
    unread: Schema.optional(Schema.Boolean),
    lastReadAtMs: Schema.optional(Schema.Number),
    snoozedUntilMs: Schema.optional(Schema.Number),
    settledAtMs: Schema.optional(Schema.Number),
    autoSettleOptOut: Schema.optional(Schema.Boolean),
    forkedFromConversationId: Schema.optional(Schema.String),
    forkedAtTurnId: Schema.optional(Schema.String),
    archivedAtMs: Schema.optional(Schema.Number),
    parentSessionId: Schema.optional(Schema.String),
    isSideChat: Schema.optional(Schema.Boolean),
    isShared: Schema.optional(Schema.Boolean),
    title: Schema.String,
    pinned: Schema.Boolean,
    archived: Schema.Boolean,
    revision: Schema.Number,
    sourceDevice: Schema.String,
    workspace: Schema.String,
    lastEventSeq: Schema.Number,
    activeTurnId: Schema.optional(Schema.String),
    openInteractionCount: Schema.optional(Schema.Number),
    activeInteractionIds: Schema.optional(Schema.Array(Schema.String)),
    deleting: Schema.optional(Schema.Boolean),
    encryptionTier: Schema.optional(S.EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const turnsTable = defineTableCatalogEntry({
  sqlName: "turns",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "turn",
  columns: [
    col.text("accountId"),
    col.text("turnId"),
    col.text("conversationId"),
    col.bigint("ordinal"),
    col.text("operation", { optional: true }),
    col.text("digest", { optional: true }),
    col.bigint("state"),
    col.bool("stopRequested"),
    col.json("request"),
    col.json("snapshot"),
    col.text("checkpointRef", { optional: true }),
    col.text("checkpointStorageId", { optional: true, blobRef: true }),
    col.text("model"),
    col.text("compute"),
    col.bigint("costMsat"),
    col.text("workspace"),
    col.text("stopReason"),
    col.text("error"),
    col.text("encryptionTier", { optional: true }),
    col.bigint("keyEpoch", { optional: true }),
    col.text("ciphertextEnvelope", { optional: true }),
    col.text("deviceId", { optional: true }),
    col.bigint("deviceOpSeq", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("updatedMs")
  ],
  foreignKeys: [
    {
      sqlColumns: ["account_id", "conversation_id"],
      targetSqlTable: "conversations",
      targetSqlColumns: ["account_id", "external_id"],
      onDelete: "CASCADE"
    }
  ],
  indexes: [
    idx("by_account_turnId", ["accountId", "turnId"]),
    idx("by_turnId", ["turnId"]),
    idx("by_conv_ordinal", ["accountId", "conversationId", "ordinal"]),
    idx("by_conv_checkpointRef", ["accountId", "conversationId", "checkpointRef"]),
    idx("by_recovery", ["state", "stopRequested", "updatedMs"]),
    idx("by_updatedMs", ["updatedMs"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    turnId: Schema.String,
    conversationId: Schema.String,
    ordinal: Schema.Number,
    operation: Schema.optional(Schema.String),
    digest: Schema.optional(Schema.String),
    state: Schema.Number,
    stopRequested: Schema.Boolean,
    request: S.DurableTurnRequestSchema,
    snapshot: S.TurnCheckpointSnapshotSchema,
    checkpointRef: Schema.optional(Schema.String),
    checkpointStorageId: Schema.optional(S.BlobStorageIdSchema),
    model: Schema.String,
    compute: S.ComputeKindSchema,
    costMsat: Schema.Number,
    workspace: Schema.String,
    stopReason: Schema.String,
    error: Schema.String,
    encryptionTier: Schema.optional(S.EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    deviceOpSeq: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    updatedMs: Schema.Number
  })
})

export const turnEventsTable = defineTableCatalogEntry({
  sqlName: "turn_events",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "tevt",
  columns: [
    col.text("accountId"),
    col.text("conversationId"),
    col.text("turnId"),
    col.bigint("sequence"),
    col.text("kind"),
    col.text("text"),
    col.text("blobStorageId", { optional: true, blobRef: true }),
    col.bigint("blobByteLength", { optional: true }),
    col.text("toolId"),
    col.text("toolName"),
    col.text("toolArgs"),
    col.text("diff"),
    col.bool("failed"),
    col.text("approvalStatus"),
    col.bigint("ticket", { optional: true }),
    col.bool("question", { optional: true }),
    col.json("options", { optional: true }),
    col.text("compute"),
    col.text("model"),
    col.bigint("costMsat"),
    col.text("sourceDevice"),
    col.text("workspace"),
    col.json("usage", { nullable: true }),
    col.text("stopReason"),
    col.text("encryptionTier", { optional: true }),
    col.bigint("keyEpoch", { optional: true }),
    col.text("ciphertextEnvelope", { optional: true }),
    col.text("deviceId", { optional: true }),
    col.bigint("deviceOpSeq", { optional: true }),
    col.bigint("createdMs")
  ],
  foreignKeys: [
    {
      sqlColumns: ["account_id", "conversation_id"],
      targetSqlTable: "conversations",
      targetSqlColumns: ["account_id", "external_id"],
      onDelete: "CASCADE"
    }
  ],
  indexes: [
    idx("by_conv_seq", ["accountId", "conversationId", "sequence"]),
    idx("by_turn_seq", ["accountId", "turnId", "sequence"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    conversationId: Schema.String,
    turnId: Schema.String,
    sequence: Schema.Number,
    kind: S.CloudEventKindSchema,
    text: Schema.String,
    blobStorageId: Schema.optional(S.BlobStorageIdSchema),
    blobByteLength: Schema.optional(Schema.Number),
    toolId: Schema.String,
    toolName: Schema.String,
    toolArgs: Schema.String,
    diff: Schema.String,
    failed: Schema.Boolean,
    approvalStatus: S.ApprovalStatusKindSchema,
    ticket: Schema.optional(Schema.Number),
    question: Schema.optional(Schema.Boolean),
    options: Schema.optional(Schema.Array(Schema.String)),
    compute: S.ComputeKindSchema,
    model: Schema.String,
    costMsat: Schema.Number,
    sourceDevice: Schema.String,
    workspace: Schema.String,
    usage: Schema.NullOr(S.CloudUsageSchema),
    stopReason: Schema.String,
    encryptionTier: Schema.optional(S.EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    deviceOpSeq: Schema.optional(Schema.Number),
    createdMs: Schema.Number
  })
})

export const streamDeltasTable = defineTableCatalogEntry({
  sqlName: "stream_deltas",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "sdel",
  columns: [
    col.text("accountId"),
    col.text("conversationId"),
    col.text("turnId"),
    col.bigint("deltaSeq"),
    col.text("kind"),
    col.text("text"),
    col.text("encryptionTier", { optional: true }),
    col.bigint("keyEpoch", { optional: true }),
    col.text("ciphertextEnvelope", { optional: true }),
    col.text("deviceId", { optional: true }),
    col.bigint("deviceOpSeq", { optional: true }),
    col.bigint("createdMs")
  ],
  foreignKeys: [
    {
      sqlColumns: ["account_id", "conversation_id"],
      targetSqlTable: "conversations",
      targetSqlColumns: ["account_id", "external_id"],
      onDelete: "CASCADE"
    }
  ],
  indexes: [
    idx("by_turn_deltaSeq", ["accountId", "turnId", "deltaSeq"]),
    idx("by_conv", ["accountId", "conversationId"]),
    idx("by_created", ["createdMs"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    conversationId: Schema.String,
    turnId: Schema.String,
    deltaSeq: Schema.Number,
    kind: S.StreamDeltaKindSchema,
    text: Schema.String,
    encryptionTier: Schema.optional(S.EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    deviceOpSeq: Schema.optional(Schema.Number),
    createdMs: Schema.Number
  })
})

export const syncOperationsTable = defineTableCatalogEntry({
  sqlName: "sync_operations",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "syop",
  columns: [
    col.text("accountId"),
    col.text("operation"),
    col.text("digest"),
    col.text("responseJson"),
    col.bigint("createdMs")
  ],
  indexes: [idx("by_account_op", ["accountId", "operation"]), idx("by_created", ["createdMs"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    operation: Schema.String,
    digest: Schema.String,
    responseJson: Schema.String,
    createdMs: Schema.Number
  })
})

export const playgroundCheckpointsTable = defineTableCatalogEntry({
  sqlName: "playground_checkpoints",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "pgcp",
  columns: [
    col.text("checkpointId"),
    col.text("displayId"),
    col.text("orgId"),
    col.text("name"),
    col.text("description", { optional: true }),
    col.text("baseModel"),
    col.text("modelFamily"),
    col.text("mode"),
    col.bigint("rank"),
    col.text("gcsUri"),
    col.text("sha256"),
    col.text("manifestSig", { optional: true }),
    col.text("quarantineStatus"),
    col.text("source"),
    col.bigint("createdAt"),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_org_checkpointId", ["orgId", "checkpointId"]),
    idx("by_org_created", ["orgId", "createdAt"]),
    idx("by_checkpointId", ["checkpointId"])
  ],
  fieldsSchema: Schema.Struct({
    checkpointId: Schema.String,
    displayId: Schema.String,
    orgId: Schema.String,
    name: Schema.String,
    description: Schema.optional(Schema.String),
    baseModel: Schema.String,
    modelFamily: S.PlaygroundCheckpointModelFamilySchema,
    mode: S.PlaygroundCheckpointModeSchema,
    rank: Schema.Number,
    gcsUri: Schema.String,
    sha256: Schema.String,
    manifestSig: Schema.optional(Schema.String),
    quarantineStatus: S.PlaygroundCheckpointQuarantineStatusSchema,
    source: S.PlaygroundCheckpointSourceSchema,
    createdAt: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const sharedSessionSnapshotsTable = defineTableCatalogEntry({
  sqlName: "shared_session_snapshots",
  domain: "d3_conversations_turns_snapshots_shares",
  idPrefix: "shsn",
  columns: [
    col.text("shareId"),
    col.text("ownerAccountId", { optional: true }),
    col.text("visibility"),
    col.text("encryptionAlg", { optional: true }),
    col.text("ivBase64Url", { optional: true }),
    col.text("inlineCiphertext", { optional: true }),
    col.text("inlinePlaintext", { optional: true }),
    col.text("blobStorageId", { optional: true, blobRef: true }),
    col.bigint("byteLength"),
    col.text("payloadSha256"),
    col.text("revokeSalt"),
    col.text("revokeTokenHash"),
    col.text("publicTitle", { optional: true }),
    col.text("publicProject", { optional: true }),
    col.bigint("publicStepCount", { optional: true }),
    col.bigint("publicTurnCount", { optional: true }),
    col.json("publicModelNames", { optional: true }),
    col.bigint("createdAtMs"),
    col.bigint("expiresAtMs", { optional: true }),
    col.bigint("revokedAtMs", { optional: true })
  ],
  indexes: [
    idx("by_share_id", ["shareId"]),
    idx("by_owner_created", ["ownerAccountId", "createdAtMs"]),
    idx("by_expires_at", ["expiresAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    shareId: Schema.String,
    ownerAccountId: Schema.optional(Schema.String),
    visibility: S.SharedSessionVisibilitySchema,
    encryptionAlg: Schema.optional(Schema.String),
    ivBase64Url: Schema.optional(Schema.String),
    inlineCiphertext: Schema.optional(Schema.String),
    inlinePlaintext: Schema.optional(Schema.String),
    blobStorageId: Schema.optional(S.BlobStorageIdSchema),
    byteLength: Schema.Number,
    payloadSha256: Schema.String,
    revokeSalt: Schema.String,
    revokeTokenHash: Schema.String,
    publicTitle: Schema.optional(Schema.String),
    publicProject: Schema.optional(Schema.String),
    publicStepCount: Schema.optional(Schema.Number),
    publicTurnCount: Schema.optional(Schema.Number),
    publicModelNames: Schema.optional(Schema.Array(Schema.String)),
    createdAtMs: Schema.Number,
    expiresAtMs: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number)
  })
})

// ---- D4: Desktop Fleet & Remote Execution (6 tables) ----

export const desktopHostsTable = defineTableCatalogEntry({
  sqlName: "desktop_hosts",
  domain: "d4_desktop_fleet_exec",
  idPrefix: "dhst",
  columns: [
    col.text("accountId"),
    col.text("hostId"),
    col.text("label"),
    col.text("hostname"),
    col.text("platform"),
    col.text("arch"),
    col.bigint("generation"),
    col.bigint("epoch"),
    col.json("workspaceRoots"),
    col.json("capabilities"),
    col.bigint("lastSeenMs"),
    col.bigint("updatedMs"),
    col.text("daemonVersion", { optional: true }),
    col.text("workerVersion", { optional: true }),
    col.text("stagedVersion", { optional: true }),
    col.text("drainState", { optional: true }),
    col.float("diskFreeGb", { optional: true }),
    col.bigint("uptimeMs", { optional: true }),
    col.text("lastCrashSummary", { optional: true }),
    col.text("updateStatus", { optional: true }),
    col.bigint("activeRuns", { optional: true }),
    col.bigint("maxRuns", { optional: true }),
    col.json("swarmSummary", { optional: true })
  ],
  indexes: [
    idx("by_account_hostId", ["accountId", "hostId"]),
    idx("by_account_seen", ["accountId", "lastSeenMs"]),
    idx("by_hostId", ["hostId"]),
    idx("by_lastSeenMs", ["lastSeenMs"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    label: Schema.String,
    hostname: Schema.String,
    platform: Schema.String,
    arch: Schema.String,
    generation: Schema.Number,
    epoch: Schema.Number,
    workspaceRoots: Schema.Array(Schema.String),
    capabilities: Schema.Array(Schema.String),
    lastSeenMs: Schema.Number,
    updatedMs: Schema.Number,
    daemonVersion: Schema.optional(Schema.String),
    workerVersion: Schema.optional(Schema.String),
    stagedVersion: Schema.optional(Schema.String),
    drainState: Schema.optional(S.DesktopHostDrainStateSchema),
    diskFreeGb: Schema.optional(Schema.Number),
    uptimeMs: Schema.optional(Schema.Number),
    lastCrashSummary: Schema.optional(Schema.String),
    updateStatus: Schema.optional(S.DesktopHostUpdateStatusSchema),
    activeRuns: Schema.optional(Schema.Number),
    maxRuns: Schema.optional(Schema.Number),
    swarmSummary: Schema.optional(S.DesktopHostSwarmSummarySchema)
  })
})

export const desktopGrantsTable = defineTableCatalogEntry({
  sqlName: "desktop_grants",
  domain: "d4_desktop_fleet_exec",
  idPrefix: "dgrt",
  columns: [
    col.text("accountId"),
    col.text("hostId"),
    col.text("grantId"),
    col.bigint("epoch"),
    col.json("rights"),
    col.json("workspaceRoots"),
    col.bigint("issuedMs"),
    col.bigint("expiresMs"),
    col.bigint("revokedMs", { optional: true })
  ],
  indexes: [
    idx("by_account_host_epoch", ["accountId", "hostId", "epoch"]),
    idx("by_grantId", ["grantId"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    grantId: Schema.String,
    epoch: Schema.Number,
    rights: Schema.Array(S.DesktopHostRightSchema),
    workspaceRoots: Schema.Array(Schema.String),
    issuedMs: Schema.Number,
    expiresMs: Schema.Number,
    revokedMs: Schema.optional(Schema.Number)
  })
})

export const desktopExecsTable = defineTableCatalogEntry({
  sqlName: "desktop_execs",
  domain: "d4_desktop_fleet_exec",
  idPrefix: "dexc",
  columns: [
    col.text("accountId"),
    col.text("hostId"),
    col.text("execId"),
    col.text("grantId"),
    col.bigint("epoch"),
    col.text("status"),
    col.text("command"),
    col.text("cwd"),
    col.bigint("timeoutMs"),
    col.text("claimedBy", { optional: true }),
    col.bigint("claimedMs", { optional: true }),
    col.bigint("exitCode", { nullable: true }),
    col.text("signal", { nullable: true }),
    col.text("stdout"),
    col.text("stdoutStorageId", { optional: true, blobRef: true }),
    col.text("stderr"),
    col.bool("truncated"),
    col.bigint("durationMs", { optional: true }),
    col.text("refusalCode", { optional: true }),
    col.text("error", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("completedMs", { optional: true })
  ],
  indexes: [
    idx("by_host_status", ["accountId", "hostId", "status", "createdMs"]),
    idx("by_execId", ["execId"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    execId: Schema.String,
    grantId: Schema.String,
    epoch: Schema.Number,
    status: S.DesktopExecStatusSchema,
    command: Schema.String,
    cwd: Schema.String,
    timeoutMs: Schema.Number,
    claimedBy: Schema.optional(Schema.String),
    claimedMs: Schema.optional(Schema.Number),
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    stdout: Schema.String,
    stdoutStorageId: Schema.optional(S.BlobStorageIdSchema),
    stderr: Schema.String,
    truncated: Schema.Boolean,
    durationMs: Schema.optional(Schema.Number),
    refusalCode: Schema.optional(S.DesktopRefusalCodeSchema),
    error: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    completedMs: Schema.optional(Schema.Number)
  })
})

export const desktopExecOpsTable = defineTableCatalogEntry({
  sqlName: "desktop_exec_ops",
  domain: "d4_desktop_fleet_exec",
  idPrefix: "dxop",
  columns: [
    col.text("accountId"),
    col.text("hostId"),
    col.text("requestId"),
    col.text("op"),
    col.text("grantId"),
    col.bigint("epoch"),
    col.text("status"),
    col.text("command", { optional: true }),
    col.text("cwd", { optional: true }),
    col.bigint("timeoutMs", { optional: true }),
    col.text("handle", { optional: true }),
    col.bigint("cursor", { optional: true }),
    col.bigint("stderrCursor", { optional: true }),
    col.bigint("maxBytes", { optional: true }),
    col.bigint("createdMs"),
    col.bigint("claimedMs", { optional: true }),
    col.bigint("completedMs", { optional: true }),
    col.bool("resultOk", { optional: true }),
    col.text("resultHandle", { optional: true }),
    col.text("resultStatus", { optional: true }),
    col.bool("resultRunning", { optional: true }),
    col.bigint("resultExitCode", { optional: true, nullable: true }),
    col.text("resultStdout", { optional: true }),
    col.text("resultStderr", { optional: true }),
    col.bigint("resultCursor", { optional: true }),
    col.bigint("resultStderrCursor", { optional: true }),
    col.bigint("resultLogHead", { optional: true }),
    col.bigint("resultStderrHead", { optional: true }),
    col.bool("resultHasMore", { optional: true }),
    col.bool("resultEof", { optional: true }),
    col.bool("resultReset", { optional: true }),
    col.bigint("resultPid", { optional: true }),
    col.bigint("resultStartedAtMs", { optional: true }),
    col.bigint("resultEndedAtMs", { optional: true }),
    col.bigint("resultDurationMs", { optional: true }),
    col.text("resultRefusalCode", { optional: true, nullable: true }),
    col.text("resultError", { optional: true, nullable: true })
  ],
  indexes: [
    idx("by_requestId", ["requestId"]),
    idx("by_host_status", ["accountId", "hostId", "status", "createdMs"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    requestId: Schema.String,
    op: S.DesktopExecOpKindSchema,
    grantId: Schema.String,
    epoch: Schema.Number,
    status: Schema.Literals(["pending", "claimed", "completed"]),
    command: Schema.optional(Schema.String),
    cwd: Schema.optional(Schema.String),
    timeoutMs: Schema.optional(Schema.Number),
    handle: Schema.optional(Schema.String),
    cursor: Schema.optional(Schema.Number),
    stderrCursor: Schema.optional(Schema.Number),
    maxBytes: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    claimedMs: Schema.optional(Schema.Number),
    completedMs: Schema.optional(Schema.Number),
    resultOk: Schema.optional(Schema.Boolean),
    resultHandle: Schema.optional(Schema.String),
    resultStatus: Schema.optional(Schema.String),
    resultRunning: Schema.optional(Schema.Boolean),
    resultExitCode: Schema.optional(Schema.NullOr(Schema.Number)),
    resultStdout: Schema.optional(Schema.String),
    resultStderr: Schema.optional(Schema.String),
    resultCursor: Schema.optional(Schema.Number),
    resultStderrCursor: Schema.optional(Schema.Number),
    resultLogHead: Schema.optional(Schema.Number),
    resultStderrHead: Schema.optional(Schema.Number),
    resultHasMore: Schema.optional(Schema.Boolean),
    resultEof: Schema.optional(Schema.Boolean),
    resultReset: Schema.optional(Schema.Boolean),
    resultPid: Schema.optional(Schema.Number),
    resultStartedAtMs: Schema.optional(Schema.Number),
    resultEndedAtMs: Schema.optional(Schema.Number),
    resultDurationMs: Schema.optional(Schema.Number),
    resultRefusalCode: Schema.optional(Schema.NullOr(Schema.String)),
    resultError: Schema.optional(Schema.NullOr(Schema.String))
  })
})

export const desktopControlCommandsTable = defineTableCatalogEntry({
  sqlName: "desktop_control_commands",
  domain: "d4_desktop_fleet_exec",
  idPrefix: "dccm",
  columns: [
    col.text("accountId"),
    col.text("hostId"),
    col.text("commandId"),
    col.text("actor"),
    col.text("action"),
    col.text("reason"),
    col.text("manifestJson", { optional: true }),
    col.bool("manifestIsString", { optional: true }),
    col.text("manifestUrl", { optional: true }),
    col.bigint("maxBytes", { optional: true }),
    col.bigint("drainTimeoutMs", { optional: true }),
    col.text("status"),
    col.bigint("requestedAt"),
    col.bigint("dispatchedAt", { optional: true }),
    col.bigint("completedAt", { optional: true }),
    col.bool("ok", { optional: true }),
    col.text("outcome", { optional: true }),
    col.text("daemonVersion", { optional: true }),
    col.text("stagedVersion", { optional: true }),
    col.text("drainState", { optional: true }),
    col.text("updateStatus", { optional: true }),
    col.text("lastCrashSummary", { optional: true }),
    col.text("logs", { optional: true }),
    col.text("error", { optional: true }),
    col.bigint("auditTs", { optional: true })
  ],
  indexes: [
    idx("by_commandId", ["commandId"]),
    idx("by_host_status", ["accountId", "hostId", "status", "requestedAt"]),
    idx("by_host_requestedAt", ["accountId", "hostId", "requestedAt"])
  ],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    commandId: Schema.String,
    actor: Schema.String,
    action: S.DesktopHostControlActionSchema,
    reason: Schema.String,
    manifestJson: Schema.optional(Schema.String),
    manifestIsString: Schema.optional(Schema.Boolean),
    manifestUrl: Schema.optional(Schema.String),
    maxBytes: Schema.optional(Schema.Number),
    drainTimeoutMs: Schema.optional(Schema.Number),
    status: S.DesktopHostControlStatusSchema,
    requestedAt: Schema.Number,
    dispatchedAt: Schema.optional(Schema.Number),
    completedAt: Schema.optional(Schema.Number),
    ok: Schema.optional(Schema.Boolean),
    outcome: Schema.optional(Schema.String),
    daemonVersion: Schema.optional(Schema.String),
    stagedVersion: Schema.optional(Schema.String),
    drainState: Schema.optional(S.DesktopHostDrainStateSchema),
    updateStatus: Schema.optional(S.DesktopHostUpdateStatusSchema),
    lastCrashSummary: Schema.optional(Schema.String),
    logs: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    auditTs: Schema.optional(Schema.Number)
  })
})

export const desktopAuditTable = defineTableCatalogEntry({
  sqlName: "desktop_audit",
  domain: "d4_desktop_fleet_exec",
  idPrefix: "daud",
  columns: [
    col.text("accountId"),
    col.text("hostId"),
    col.text("grantId"),
    col.text("execId"),
    col.text("action"),
    col.text("command"),
    col.text("cwd"),
    col.text("outcome"),
    col.text("refusalCode"),
    col.bigint("exitCode", { nullable: true }),
    col.bigint("durationMs", { nullable: true }),
    col.bigint("createdMs")
  ],
  indexes: [idx("by_account_time", ["accountId", "createdMs"]), idx("by_createdMs", ["createdMs"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    grantId: Schema.String,
    execId: Schema.String,
    action: Schema.String,
    command: Schema.String,
    cwd: Schema.String,
    outcome: Schema.String,
    refusalCode: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    durationMs: Schema.NullOr(Schema.Number),
    createdMs: Schema.Number
  })
})

export const DOMAIN_TABLES_PART1: ReadonlyArray<TableCatalogEntry> = [
  // D1 (11)
  accountsTable,
  accountBalancesTable,
  creditGrantsTable,
  creditLedgerTable,
  referralStatsTable,
  devicesTable,
  revokedSessionsTable,
  authRateLimitsTable,
  teamsTable,
  teamMembersTable,
  teamInvitationsTable,
  // D2 (6)
  accountKeyEpochsTable,
  deviceKeyBundlesTable,
  tenantEncryptionKeysTable,
  cmkConfigurationsTable,
  cloudMirrorKeyRingsTable,
  cloudMirroredSessionsTable,
  // D3 (7)
  conversationsTable,
  turnsTable,
  turnEventsTable,
  streamDeltasTable,
  syncOperationsTable,
  playgroundCheckpointsTable,
  sharedSessionSnapshotsTable,
  // D4 (6)
  desktopHostsTable,
  desktopGrantsTable,
  desktopExecsTable,
  desktopExecOpsTable,
  desktopControlCommandsTable,
  desktopAuditTable
]
