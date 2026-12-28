/**
 * Domain Table Catalog Part 2 (`D5..D6`, 15 tables):
 *   - D5 Gateway v1, Mesh & Fleet Health (8 tables)
 *   - D6 Explorer Ledger (7 tables)
 */
import { Schema } from "effect"
import * as S from "./sharedSchemas.ts"
import { col, defineTableCatalogEntry, idx, type TableCatalogEntry } from "./tableTypes.ts"

// ---- D5: Gateway v1, Mesh & Fleet Health (8 tables) ----

export const meshApiKeysTable = defineTableCatalogEntry({
  sqlName: "mesh_api_keys",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "maky",
  columns: [
    col.text("keyId"),
    col.text("accountId"),
    col.text("teamId", { optional: true, nullable: true }),
    col.text("workspaceName", { optional: true }),
    col.text("createdByName", { optional: true }),
    col.text("label"),
    col.text("prefix"),
    col.text("keyHashSha256"),
    col.text("minTier"),
    col.json("scopes"),
    col.bool("whiteLabel", { optional: true }),
    col.text("promptCacheMode", { optional: true }),
    col.bigint("expiresAtMs", { optional: true, nullable: true }),
    col.bigint("createdAtMs"),
    col.bigint("lastUsedAtMs", { nullable: true }),
    col.bigint("revokedAtMs", { nullable: true })
  ],
  indexes: [
    idx("by_accountId", ["accountId"]),
    idx("by_keyHash", ["keyHashSha256"]),
    idx("by_keyId", ["keyId"])
  ],
  fieldsSchema: Schema.Struct({
    keyId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.NullOr(Schema.String)),
    workspaceName: Schema.optional(Schema.String),
    createdByName: Schema.optional(Schema.String),
    label: Schema.String,
    prefix: Schema.String,
    keyHashSha256: Schema.String,
    minTier: S.MeshMinTierSchema,
    scopes: Schema.Array(S.MeshApiKeyScopeSchema),
    whiteLabel: Schema.optional(Schema.Boolean),
    promptCacheMode: Schema.optional(S.PromptCacheModeSchema),
    expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
    createdAtMs: Schema.Number,
    lastUsedAtMs: Schema.NullOr(Schema.Number),
    revokedAtMs: Schema.NullOr(Schema.Number)
  })
})

export const meshCacheAffinitiesTable = defineTableCatalogEntry({
  sqlName: "mesh_cache_affinities",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "mcaf",
  columns: [
    col.text("peerId"),
    col.json("prefixHashes"),
    col.bigint("seq"),
    col.bigint("issuedAtMs"),
    col.bigint("ttlMs"),
    col.bool("signatureValid"),
    col.bigint("updatedAtMs"),
    col.bigint("expiresAtMs")
  ],
  indexes: [idx("by_peerId", ["peerId"]), idx("by_expiresAtMs", ["expiresAtMs"])],
  fieldsSchema: Schema.Struct({
    peerId: Schema.String,
    prefixHashes: Schema.Array(Schema.String),
    seq: Schema.Number,
    issuedAtMs: Schema.Number,
    ttlMs: Schema.Number,
    signatureValid: Schema.Boolean,
    updatedAtMs: Schema.Number,
    expiresAtMs: Schema.Number
  })
})

export const meshSwarmPylonsTable = defineTableCatalogEntry({
  sqlName: "mesh_swarm_pylons",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "mspy",
  columns: [
    col.text("pylonId"),
    col.text("ownerAccountId", { optional: true }),
    col.text("pylonPubkey", { optional: true }),
    col.text("label", { optional: true }),
    col.text("endpointUrl"),
    col.text("oaciKeysUrl", { optional: true }),
    col.bool("oaciEnabled", { optional: true }),
    col.text("token", { optional: true }),
    col.text("region"),
    col.bool("healthy"),
    col.bigint("atLevel"),
    col.bool("zdrCapable"),
    col.bigint("pylonXpLevel"),
    col.bigint("strikes"),
    col.bigint("maxCtxTokens"),
    col.bigint("productMask"),
    col.text("swarmMode", { optional: true }),
    col.float("rttMs", { optional: true }),
    col.float("estimatedTtftMs"),
    col.text("modelMerkleRoot"),
    col.text("loraSha256", { optional: true, nullable: true }),
    col.json("warmLoras", { optional: true }),
    col.text("modelFamily", { optional: true }),
    col.bool("supportsCompletions", { optional: true }),
    col.bool("supportsVision", { optional: true }),
    col.bool("supportsDynamicLora", { optional: true }),
    col.bigint("activeSlots", { optional: true }),
    col.bigint("maxSlots", { optional: true }),
    col.bigint("inflightPrefillTokens", { optional: true }),
    col.float("prefillTps", { optional: true }),
    col.bigint("queueDepth", { optional: true }),
    col.text("beaconEventJson", { optional: true }),
    col.bigint("updatedAtMs"),
    col.bigint("expiresAtMs")
  ],
  indexes: [
    idx("by_pylonId", ["pylonId"]),
    idx("by_ownerAccountId", ["ownerAccountId"]),
    idx("by_pylonPubkey", ["pylonPubkey"]),
    idx("by_expiresAtMs", ["expiresAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    pylonId: Schema.String,
    ownerAccountId: Schema.optional(Schema.String),
    pylonPubkey: Schema.optional(Schema.String),
    label: Schema.optional(Schema.String),
    endpointUrl: Schema.String,
    oaciKeysUrl: Schema.optional(Schema.String),
    oaciEnabled: Schema.optional(Schema.Boolean),
    token: Schema.optional(Schema.String),
    region: Schema.String,
    healthy: Schema.Boolean,
    atLevel: S.SwarmPylonAtLevelSchema,
    zdrCapable: Schema.Boolean,
    pylonXpLevel: Schema.Number,
    strikes: Schema.Number,
    maxCtxTokens: Schema.Number,
    productMask: Schema.Number,
    swarmMode: Schema.optional(S.SwarmPylonModeSchema),
    rttMs: Schema.optional(Schema.Number),
    estimatedTtftMs: Schema.Number,
    modelMerkleRoot: Schema.String,
    loraSha256: Schema.optional(Schema.NullOr(Schema.String)),
    warmLoras: Schema.optional(Schema.Array(Schema.String)),
    modelFamily: Schema.optional(S.FleetBackendModelFamilySchema),
    supportsCompletions: Schema.optional(Schema.Boolean),
    supportsVision: Schema.optional(Schema.Boolean),
    supportsDynamicLora: Schema.optional(Schema.Boolean),
    activeSlots: Schema.optional(Schema.Number),
    maxSlots: Schema.optional(Schema.Number),
    inflightPrefillTokens: Schema.optional(Schema.Number),
    prefillTps: Schema.optional(Schema.Number),
    queueDepth: Schema.optional(Schema.Number),
    beaconEventJson: Schema.optional(Schema.String),
    updatedAtMs: Schema.Number,
    expiresAtMs: Schema.Number
  })
})

export const fleetBackendHealthTable = defineTableCatalogEntry({
  sqlName: "fleet_backend_health",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "fbhl",
  columns: [
    col.text("backendId"),
    col.bool("healthy"),
    col.bigint("activeSlots", { optional: true }),
    col.bigint("maxSlots", { optional: true }),
    col.bigint("queueDepth", { optional: true }),
    col.float("p95TtftMs", { optional: true }),
    col.bool("wakingFromBackfill", { optional: true }),
    col.bool("asiaServeReady", { optional: true }),
    col.json("warmLoras", { optional: true }),
    col.text("modelFamily", { optional: true }),
    col.bool("supportsCompletions", { optional: true }),
    col.bool("supportsVision", { optional: true }),
    col.bool("supportsDynamicLora", { optional: true }),
    col.bigint("checkedAtMs")
  ],
  indexes: [idx("by_backendId", ["backendId"]), idx("by_checkedAtMs", ["checkedAtMs"])],
  fieldsSchema: Schema.Struct({
    backendId: Schema.String,
    healthy: Schema.Boolean,
    activeSlots: Schema.optional(Schema.Number),
    maxSlots: Schema.optional(Schema.Number),
    queueDepth: Schema.optional(Schema.Number),
    p95TtftMs: Schema.optional(Schema.Number),
    wakingFromBackfill: Schema.optional(Schema.Boolean),
    asiaServeReady: Schema.optional(Schema.Boolean),
    warmLoras: Schema.optional(Schema.Array(Schema.String)),
    modelFamily: Schema.optional(S.FleetBackendModelFamilySchema),
    supportsCompletions: Schema.optional(Schema.Boolean),
    supportsVision: Schema.optional(Schema.Boolean),
    supportsDynamicLora: Schema.optional(Schema.Boolean),
    checkedAtMs: Schema.Number
  })
})

export const fleetTcoWakeupStateTable = defineTableCatalogEntry({
  sqlName: "fleet_tco_wakeup_state",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "ftws",
  columns: [
    col.text("stateKey"),
    col.bool("armed"),
    col.bigint("armedAtMs", { nullable: true }),
    col.text("lastAction"),
    col.float("currentTpuOverflowPct"),
    col.bigint("beaconEmitCount"),
    col.bigint("flexStartTriggerCount"),
    col.text("latestBeaconJson", { nullable: true }),
    col.text("latestBeaconEventJson", { nullable: true }),
    col.text("lastEvaluationJson", { nullable: true }),
    col.bigint("updatedAtMs")
  ],
  indexes: [idx("by_stateKey", ["stateKey"])],
  fieldsSchema: Schema.Struct({
    stateKey: Schema.String,
    armed: Schema.Boolean,
    armedAtMs: Schema.NullOr(Schema.Number),
    lastAction: S.FleetWakeupActionSchema,
    currentTpuOverflowPct: Schema.Number,
    beaconEmitCount: Schema.Number,
    flexStartTriggerCount: Schema.Number,
    latestBeaconJson: Schema.NullOr(Schema.String),
    latestBeaconEventJson: Schema.NullOr(Schema.String),
    lastEvaluationJson: Schema.NullOr(Schema.String),
    updatedAtMs: Schema.Number
  })
})

export const gatewayAutoRechargeTable = defineTableCatalogEntry({
  sqlName: "gateway_auto_recharge",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "garc",
  columns: [
    col.text("accountId"),
    col.bool("enabled"),
    col.bigint("thresholdUsdMicros"),
    col.bigint("rechargeAmountUsdMicros"),
    col.bigint("updatedAtMs")
  ],
  indexes: [idx("by_accountId", ["accountId"])],
  fieldsSchema: Schema.Struct({
    accountId: Schema.String,
    enabled: Schema.Boolean,
    thresholdUsdMicros: Schema.Number,
    rechargeAmountUsdMicros: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const gatewayTaskBudgetsTable = defineTableCatalogEntry({
  sqlName: "gateway_task_budgets",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "gtbg",
  columns: [
    col.text("budgetId"),
    col.text("accountId"),
    col.text("keyId"),
    col.text("label"),
    col.bigint("capUsdMicros"),
    col.bigint("spentUsdMicros"),
    col.bigint("reservedUsdMicros"),
    col.text("status"),
    col.bigint("createdAtMs"),
    col.bigint("updatedAtMs"),
    col.bigint("closedAtMs", { nullable: true })
  ],
  indexes: [
    idx("by_budgetId", ["budgetId"]),
    idx("by_accountId", ["accountId"]),
    idx("by_accountId_keyId", ["accountId", "keyId"])
  ],
  fieldsSchema: Schema.Struct({
    budgetId: Schema.String,
    accountId: Schema.String,
    keyId: Schema.String,
    label: Schema.String,
    capUsdMicros: Schema.Number,
    spentUsdMicros: Schema.Number,
    reservedUsdMicros: Schema.Number,
    status: Schema.Literals(["open", "closed"]),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
    closedAtMs: Schema.NullOr(Schema.Number)
  })
})

export const gatewayUsageReceiptsTable = defineTableCatalogEntry({
  sqlName: "gateway_usage_receipts",
  domain: "d5_gateway_mesh_fleet",
  idPrefix: "gurc",
  columns: [
    col.text("requestId"),
    col.text("accountId"),
    col.text("teamId", { nullable: true }),
    col.text("apiKeyId", { nullable: true }),
    col.text("apiKeyLabel", { nullable: true }),
    col.text("model"),
    col.text("endpoint"),
    col.text("status"),
    col.bigint("promptTokens"),
    col.bigint("completionTokens"),
    col.bigint("cacheReadInputTokens"),
    col.bigint("cacheWriteInputTokens"),
    col.bool("cacheReported"),
    col.bigint("billedCostUsdMicros"),
    col.bigint("listCostUsdMicros"),
    col.bigint("savedUsdMicros"),
    col.bigint("plane", { nullable: true }),
    col.bigint("atLevel", { nullable: true }),
    col.text("modelMerkleRoot", { nullable: true }),
    col.float("totalLatencyMs"),
    col.float("timeToFirstTokenMs", { nullable: true }),
    col.float("routingOverheadMs", { nullable: true }),
    col.text("experimentSlug", { nullable: true }),
    col.text("experimentVariant", { nullable: true }),
    col.text("taskBudgetId", { nullable: true }),
    col.text("sellerAccountId", { nullable: true }),
    col.bigint("createdAtMs"),
    col.bigint("completedAtMs")
  ],
  indexes: [
    idx("by_accountId_createdAt", ["accountId", "createdAtMs"]),
    idx("by_requestId", ["requestId"])
  ],
  fieldsSchema: Schema.Struct({
    requestId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.NullOr(Schema.String),
    apiKeyId: Schema.NullOr(Schema.String),
    apiKeyLabel: Schema.NullOr(Schema.String),
    model: Schema.String,
    endpoint: Schema.String,
    status: Schema.Literals(["settled", "failed"]),
    promptTokens: Schema.Number,
    completionTokens: Schema.Number,
    cacheReadInputTokens: Schema.Number,
    cacheWriteInputTokens: Schema.Number,
    cacheReported: Schema.Boolean,
    billedCostUsdMicros: Schema.Number,
    listCostUsdMicros: Schema.Number,
    savedUsdMicros: Schema.Number,
    plane: Schema.NullOr(S.GatewayPlaneSchema),
    atLevel: Schema.NullOr(S.SwarmPylonAtLevelSchema),
    modelMerkleRoot: Schema.NullOr(Schema.String),
    totalLatencyMs: Schema.Number,
    timeToFirstTokenMs: Schema.NullOr(Schema.Number),
    routingOverheadMs: Schema.NullOr(Schema.Number),
    experimentSlug: Schema.NullOr(Schema.String),
    experimentVariant: Schema.NullOr(Schema.String),
    taskBudgetId: Schema.NullOr(Schema.String),
    sellerAccountId: Schema.NullOr(Schema.String),
    createdAtMs: Schema.Number,
    completedAtMs: Schema.Number
  })
})

// ---- D6: Explorer Ledger (7 tables) ----

export const explorerActorsTable = defineTableCatalogEntry({
  sqlName: "explorer_actors",
  domain: "d6_explorer_ledger",
  idPrefix: "xact",
  columns: [
    col.text("actorKey"),
    col.text("actorKind"),
    col.text("displayName"),
    col.text("slug", { nullable: true }),
    col.text("npub", { nullable: true }),
    col.text("pubkeyHex", { nullable: true }),
    col.text("taprootAddress", { nullable: true }),
    col.text("sparkAddressHash", { nullable: true }),
    col.text("sparkAddressPrefix", { nullable: true }),
    col.text("accountId", { nullable: true }),
    col.text("linkedGithubHandle", { nullable: true }),
    col.bigint("treasuryBalanceSats", { nullable: true }),
    col.text("latestKind38004EventId", { nullable: true }),
    col.bigint("totalSentSats"),
    col.bigint("totalReceivedSats"),
    col.bigint("totalEarnedSats"),
    col.bigint("totalSpentUsdMicros"),
    col.bigint("totalEarnedUsdMicros"),
    col.bigint("txCount"),
    col.text("authoredArtifactsJson", { nullable: true }),
    col.bigint("lastActiveMs"),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_actorKey", ["actorKey"]),
    idx("by_npub", ["npub"]),
    idx("by_pubkeyHex", ["pubkeyHex"]),
    idx("by_slug", ["slug"]),
    idx("by_taprootAddress", ["taprootAddress"]),
    idx("by_sparkAddressHash", ["sparkAddressHash"]),
    idx("by_accountId", ["accountId"]),
    idx("by_actorKind_lastActiveMs", ["actorKind", "lastActiveMs"])
  ],
  fieldsSchema: Schema.Struct({
    actorKey: Schema.String,
    actorKind: S.ExplorerActorKindSchema,
    displayName: Schema.String,
    slug: Schema.NullOr(Schema.String),
    npub: Schema.NullOr(Schema.String),
    pubkeyHex: Schema.NullOr(Schema.String),
    taprootAddress: Schema.NullOr(Schema.String),
    sparkAddressHash: Schema.NullOr(Schema.String),
    sparkAddressPrefix: Schema.NullOr(Schema.String),
    accountId: Schema.NullOr(Schema.String),
    linkedGithubHandle: Schema.NullOr(Schema.String),
    treasuryBalanceSats: Schema.NullOr(Schema.Number),
    latestKind38004EventId: Schema.NullOr(Schema.String),
    totalSentSats: Schema.Number,
    totalReceivedSats: Schema.Number,
    totalEarnedSats: Schema.Number,
    totalSpentUsdMicros: Schema.Number,
    totalEarnedUsdMicros: Schema.Number,
    txCount: Schema.Number,
    authoredArtifactsJson: Schema.NullOr(Schema.String),
    lastActiveMs: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const explorerTransactionsTable = defineTableCatalogEntry({
  sqlName: "explorer_transactions",
  domain: "d6_explorer_ledger",
  idPrefix: "xtx",
  columns: [
    col.text("txId"),
    col.text("settlementAnchorKey"),
    col.text("parentTxId", { nullable: true }),
    col.text("family"),
    col.text("txKind"),
    col.text("status"),
    col.text("rail"),
    col.text("primaryUnit"),
    col.bool("realBitcoinMoved"),
    col.text("verificationTier"),
    col.text("disclosureLevel"),
    col.bool("isPublicRowVisible"),
    col.text("primaryPayerActorKey"),
    col.text("primaryPayeeActorKey"),
    col.bigint("legCount"),
    col.text("primaryArtifactKey", { nullable: true }),
    col.text("artifactLabel", { nullable: true }),
    col.text("workKind"),
    col.text("summary"),
    col.text("amountBand", { nullable: true }),
    col.bigint("grossSats", { nullable: true }),
    col.bigint("grossMsat", { nullable: true }),
    col.bigint("feeSats", { nullable: true }),
    col.bigint("grossUsdMicros", { nullable: true }),
    col.bool("conservationVerified"),
    col.text("conservationJson", { nullable: true }),
    col.text("workMetricsJson", { nullable: true }),
    col.text("proofsJson"),
    col.json("ingestionSources"),
    col.bigint("createdAtMs"),
    col.bigint("settledAtMs"),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_txId", ["txId"]),
    idx("by_settlementAnchorKey", ["settlementAnchorKey"]),
    idx("by_public_settledAt", ["isPublicRowVisible", "settledAtMs"]),
    idx("by_family_settledAt", ["isPublicRowVisible", "family", "settledAtMs"]),
    idx("by_txKind_settledAt", ["isPublicRowVisible", "txKind", "settledAtMs"]),
    idx("by_rail_settledAt", ["isPublicRowVisible", "rail", "settledAtMs"]),
    idx("by_artifact_settledAt", ["primaryArtifactKey", "isPublicRowVisible", "settledAtMs"]),
    idx("by_parentTxId", ["parentTxId", "settledAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    txId: Schema.String,
    settlementAnchorKey: Schema.String,
    parentTxId: Schema.NullOr(Schema.String),
    family: S.ExplorerTxFamilySchema,
    txKind: S.ExplorerTxKindSchema,
    status: S.ExplorerTxStatusSchema,
    rail: S.ExplorerRailSchema,
    primaryUnit: S.ExplorerPrimaryUnitSchema,
    realBitcoinMoved: Schema.Boolean,
    verificationTier: S.ExplorerVerificationTierSchema,
    disclosureLevel: S.ExplorerDisclosureLevelSchema,
    isPublicRowVisible: Schema.Boolean,
    primaryPayerActorKey: Schema.String,
    primaryPayeeActorKey: Schema.String,
    legCount: Schema.Number,
    primaryArtifactKey: Schema.NullOr(Schema.String),
    artifactLabel: Schema.NullOr(Schema.String),
    workKind: Schema.String,
    summary: Schema.String,
    amountBand: Schema.NullOr(Schema.String),
    grossSats: Schema.NullOr(Schema.Number),
    grossMsat: Schema.NullOr(Schema.Number),
    feeSats: Schema.NullOr(Schema.Number),
    grossUsdMicros: Schema.NullOr(Schema.Number),
    conservationVerified: Schema.Boolean,
    conservationJson: Schema.NullOr(Schema.String),
    workMetricsJson: Schema.NullOr(Schema.String),
    proofsJson: Schema.String,
    ingestionSources: Schema.Array(Schema.String),
    createdAtMs: Schema.Number,
    settledAtMs: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const explorerTransactionLegsTable = defineTableCatalogEntry({
  sqlName: "explorer_transaction_legs",
  domain: "d6_explorer_ledger",
  idPrefix: "xleg",
  columns: [
    col.text("legId"),
    col.text("txId"),
    col.bigint("legIdx"),
    col.text("family"),
    col.text("txKind"),
    col.text("rail"),
    col.bool("realBitcoinMoved"),
    col.text("legDisclosureLevel"),
    col.bool("isPublicRowVisible"),
    col.text("direction"),
    col.text("actorKey"),
    col.text("counterpartyActorKey", { nullable: true }),
    col.text("pairKey", { nullable: true }),
    col.text("role"),
    col.bigint("shareBps"),
    col.text("amountBand", { nullable: true }),
    col.bigint("amountSats", { nullable: true }),
    col.bigint("amountMsat", { nullable: true }),
    col.bigint("amountUsdMicros", { nullable: true }),
    col.text("status"),
    col.text("workKind"),
    col.text("artifactKey", { nullable: true }),
    col.text("memo", { nullable: true }),
    col.bigint("settledAtMs")
  ],
  indexes: [
    idx("by_txId_legIdx", ["txId", "legIdx"]),
    idx("by_actor_settledAt", ["actorKey", "isPublicRowVisible", "settledAtMs"]),
    idx("by_actor_direction_settledAt", [
      "actorKey",
      "direction",
      "isPublicRowVisible",
      "settledAtMs"
    ]),
    idx("by_pair_settledAt", ["pairKey", "isPublicRowVisible", "settledAtMs"]),
    idx("by_artifact_settledAt", ["artifactKey", "isPublicRowVisible", "settledAtMs"]),
    idx("by_role_settledAt", ["role", "isPublicRowVisible", "settledAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    legId: Schema.String,
    txId: Schema.String,
    legIdx: Schema.Number,
    family: S.ExplorerTxFamilySchema,
    txKind: S.ExplorerTxKindSchema,
    rail: S.ExplorerRailSchema,
    realBitcoinMoved: Schema.Boolean,
    legDisclosureLevel: S.ExplorerDisclosureLevelSchema,
    isPublicRowVisible: Schema.Boolean,
    direction: S.ExplorerLegDirectionSchema,
    actorKey: Schema.String,
    counterpartyActorKey: Schema.NullOr(Schema.String),
    pairKey: Schema.NullOr(Schema.String),
    role: S.ExplorerLegRoleSchema,
    shareBps: Schema.Number,
    amountBand: Schema.NullOr(Schema.String),
    amountSats: Schema.NullOr(Schema.Number),
    amountMsat: Schema.NullOr(Schema.Number),
    amountUsdMicros: Schema.NullOr(Schema.Number),
    status: S.ExplorerLegStatusSchema,
    workKind: Schema.String,
    artifactKey: Schema.NullOr(Schema.String),
    memo: Schema.NullOr(Schema.String),
    settledAtMs: Schema.Number
  })
})

export const explorerSealedMetaTable = defineTableCatalogEntry({
  sqlName: "explorer_transaction_sealed_meta",
  domain: "d6_explorer_ledger",
  idPrefix: "xsmd",
  columns: [
    col.text("metaId"),
    col.text("txId"),
    col.text("settlementAnchorKey"),
    col.text("ownerActorKey"),
    col.text("ownerAccountId", { nullable: true }),
    col.text("ownerPubkeyHex", { nullable: true }),
    col.text("blindSaltHex"),
    col.text("sealedPayloadCiphertext"),
    col.bigint("createdAtMs"),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_metaId", ["metaId"]),
    idx("by_txId", ["txId"]),
    idx("by_ownerAccountId_createdAt", ["ownerAccountId", "createdAtMs"]),
    idx("by_ownerPubkeyHex_createdAt", ["ownerPubkeyHex", "createdAtMs"]),
    idx("by_ownerActorKey_createdAt", ["ownerActorKey", "createdAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    metaId: Schema.String,
    txId: Schema.String,
    settlementAnchorKey: Schema.String,
    ownerActorKey: Schema.String,
    ownerAccountId: Schema.NullOr(Schema.String),
    ownerPubkeyHex: Schema.NullOr(Schema.String),
    blindSaltHex: Schema.String,
    sealedPayloadCiphertext: Schema.String,
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const explorerAggregateRollupsTable = defineTableCatalogEntry({
  sqlName: "explorer_aggregate_rollups",
  domain: "d6_explorer_ledger",
  idPrefix: "xrol",
  columns: [
    col.text("bucketKey"),
    col.text("granularity"),
    col.bigint("windowStartMs"),
    col.bigint("windowEndMs"),
    col.text("family"),
    col.text("txKind"),
    col.text("rail"),
    col.bigint("itemizedTxCount"),
    col.bigint("itemizedSats"),
    col.bigint("itemizedMsat"),
    col.bigint("itemizedUsdMicros"),
    col.bigint("privateRollupTxCount"),
    col.bigint("privateRollupSats"),
    col.bigint("privateRollupMsat"),
    col.bigint("privateRollupUsdMicros"),
    col.bool("isPublished"),
    col.text("coalescedIntoBucketKey", { nullable: true }),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_bucketKey", ["bucketKey"]),
    idx("by_granularity_windowStart", ["granularity", "windowStartMs"]),
    idx("by_family_granularity_windowStart", ["family", "granularity", "windowStartMs"]),
    idx("by_rail_granularity_windowStart", ["rail", "granularity", "windowStartMs"]),
    idx("by_published_windowEnd", ["isPublished", "windowEndMs"])
  ],
  fieldsSchema: Schema.Struct({
    bucketKey: Schema.String,
    granularity: S.ExplorerRollupGranularitySchema,
    windowStartMs: Schema.Number,
    windowEndMs: Schema.Number,
    family: S.ExplorerTxFamilySchema,
    txKind: Schema.String,
    rail: S.ExplorerRailSchema,
    itemizedTxCount: Schema.Number,
    itemizedSats: Schema.Number,
    itemizedMsat: Schema.Number,
    itemizedUsdMicros: Schema.Number,
    privateRollupTxCount: Schema.Number,
    privateRollupSats: Schema.Number,
    privateRollupMsat: Schema.Number,
    privateRollupUsdMicros: Schema.Number,
    isPublished: Schema.Boolean,
    coalescedIntoBucketKey: Schema.NullOr(Schema.String),
    updatedAtMs: Schema.Number
  })
})

export const explorerIngestionCursorsTable = defineTableCatalogEntry({
  sqlName: "explorer_ingestion_cursors",
  domain: "d6_explorer_ledger",
  idPrefix: "xcur",
  columns: [
    col.text("sourceId"),
    col.bigint("lastEventCreatedAtSec"),
    col.text("lastEventId", { nullable: true }),
    col.text("ch103SetDigest", { nullable: true }),
    col.bigint("processedCount"),
    col.bigint("updatedAtMs")
  ],
  indexes: [idx("by_sourceId", ["sourceId"]), idx("by_updatedAtMs", ["updatedAtMs"])],
  fieldsSchema: Schema.Struct({
    sourceId: Schema.String,
    lastEventCreatedAtSec: Schema.Number,
    lastEventId: Schema.NullOr(Schema.String),
    ch103SetDigest: Schema.NullOr(Schema.String),
    processedCount: Schema.Number,
    updatedAtMs: Schema.Number
  })
})

export const explorerRoyaltyLedgerTable = defineTableCatalogEntry({
  sqlName: "explorer_royalty_ledger",
  domain: "d6_explorer_ledger",
  idPrefix: "xroy",
  columns: [
    col.text("authorPubkey"),
    col.text("actorKey"),
    col.bigint("heldMsat"),
    col.bigint("pendingSweepMsat"),
    col.bigint("lifetimeAccruedMsat"),
    col.bigint("lifetimeSweptSats"),
    col.text("sweptReplayKeysJson"),
    col.text("lastReceiptId", { nullable: true }),
    col.text("lastSweepTxId", { nullable: true }),
    col.bigint("updatedAtMs")
  ],
  indexes: [
    idx("by_authorPubkey", ["authorPubkey"]),
    idx("by_actorKey", ["actorKey"]),
    idx("by_heldMsat", ["heldMsat", "updatedAtMs"])
  ],
  fieldsSchema: Schema.Struct({
    authorPubkey: Schema.String,
    actorKey: Schema.String,
    heldMsat: Schema.Number,
    pendingSweepMsat: Schema.Number,
    lifetimeAccruedMsat: Schema.Number,
    lifetimeSweptSats: Schema.Number,
    sweptReplayKeysJson: Schema.String,
    lastReceiptId: Schema.NullOr(Schema.String),
    lastSweepTxId: Schema.NullOr(Schema.String),
    updatedAtMs: Schema.Number
  })
})

export const DOMAIN_TABLES_PART2: ReadonlyArray<TableCatalogEntry> = [
  // D5 (8)
  meshApiKeysTable,
  meshCacheAffinitiesTable,
  meshSwarmPylonsTable,
  fleetBackendHealthTable,
  fleetTcoWakeupStateTable,
  gatewayAutoRechargeTable,
  gatewayTaskBudgetsTable,
  gatewayUsageReceiptsTable,
  // D6 (7)
  explorerActorsTable,
  explorerTransactionsTable,
  explorerTransactionLegsTable,
  explorerSealedMetaTable,
  explorerAggregateRollupsTable,
  explorerIngestionCursorsTable,
  explorerRoyaltyLedgerTable
]
