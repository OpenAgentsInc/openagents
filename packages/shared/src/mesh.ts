/**
 * Pure Effect Schema contracts and helpers for the OpenAgents Model Mesh (`/api/mesh/*`,
 * `POST /api/v1/chat/completions`, and `/mesh` workspace views — `#14625`).
 *
 * Strictly isomorphic (browser + WKWebView + Worker + Electron + Node safe; zero `node:*`).
 * Strictly USD-only for v1.0 (zero Bitcoin/Lightning/sats/Wallet fields).
 */
import * as Schema from "effect/Schema"

export const MESH_API_KEY_PREFIX = "oa_live_" as const

export const MESH_PRIVACY_TIERS = [
  "auto",
  "private",
  "hardened-os",
  "bare-metal",
  "tee"
] as const

export const MeshPrivacyTierSchema = Schema.Literals(MESH_PRIVACY_TIERS)
export type MeshPrivacyTier = typeof MeshPrivacyTierSchema.Type

export const MESH_PRIVACY_TIER_RANK: Readonly<Record<MeshPrivacyTier, number>> = {
  auto: 0,
  private: 1,
  "hardened-os": 2,
  "bare-metal": 3,
  tee: 4
}

export const isMeshPrivacyTier = (value: string): value is MeshPrivacyTier =>
  Object.prototype.hasOwnProperty.call(MESH_PRIVACY_TIER_RANK, value)

export const parseMeshPrivacyTier = (raw: string | undefined | null): MeshPrivacyTier | null => {
  if (typeof raw !== "string") return null
  const normalized = raw.trim().toLowerCase()
  if (normalized.length === 0) return null
  return isMeshPrivacyTier(normalized) ? normalized : null
}

export const resolveStrongerMeshPrivacyTier = (
  a: MeshPrivacyTier,
  b: MeshPrivacyTier
): MeshPrivacyTier => (MESH_PRIVACY_TIER_RANK[a] >= MESH_PRIVACY_TIER_RANK[b] ? a : b)

export const meshPrivacyTierSatisfies = (
  servedTier: MeshPrivacyTier,
  requiredMinTier: MeshPrivacyTier
): boolean => MESH_PRIVACY_TIER_RANK[servedTier] >= MESH_PRIVACY_TIER_RANK[requiredMinTier]

export interface ParsedModelPrivacyTier {
  readonly baseModel: string
  readonly modelTier: MeshPrivacyTier | null
  readonly headerTier: MeshPrivacyTier | null
  readonly keyMinTier: MeshPrivacyTier | null
  readonly effectiveMinTier: MeshPrivacyTier
}

export type ParseModelPrivacyTierResult =
  | { readonly ok: true; readonly value: ParsedModelPrivacyTier }
  | { readonly ok: false; readonly code: "invalid_privacy_tier"; readonly error: string }

/**
 * Parses an optional `@tier:<tier>` suffix on a Chat Completions `model` string,
 * combines it with optional `X-OpenAgents-Min-Tier` header and API-key pinned `minTier`,
 * and returns the strongest (most restrictive) `effectiveMinTier` so callers can never
 * downgrade a key's privacy floor.
 */
export const parseModelAndPrivacyTier = (input: {
  readonly rawModel: string
  readonly headerMinTier?: string | undefined
  readonly keyMinTier?: MeshPrivacyTier | undefined
}): ParseModelPrivacyTierResult => {
  const trimmedModel = input.rawModel.trim()
  let baseModel = trimmedModel
  let modelTier: MeshPrivacyTier | null = null

  const tierMarkerIdx = trimmedModel.toLowerCase().indexOf("@tier:")
  if (tierMarkerIdx !== -1) {
    baseModel = trimmedModel.slice(0, tierMarkerIdx).trim()
    const rawSuffix = trimmedModel.slice(tierMarkerIdx + "@tier:".length).trim()
    const parsedSuffix = parseMeshPrivacyTier(rawSuffix)
    if (parsedSuffix === null) {
      return {
        ok: false,
        code: "invalid_privacy_tier",
        error: `Unsupported privacy tier "${rawSuffix}". Expected one of: ${MESH_PRIVACY_TIERS.join(", ")}.`
      }
    }
    modelTier = parsedSuffix
  }

  let headerTier: MeshPrivacyTier | null = null
  if (typeof input.headerMinTier === "string" && input.headerMinTier.trim().length > 0) {
    const parsedHeader = parseMeshPrivacyTier(input.headerMinTier)
    if (parsedHeader === null) {
      return {
        ok: false,
        code: "invalid_privacy_tier",
        error: `Unsupported X-OpenAgents-Min-Tier header "${input.headerMinTier.trim()}". Expected one of: ${MESH_PRIVACY_TIERS.join(", ")}.`
      }
    }
    headerTier = parsedHeader
  }

  const keyMinTier = input.keyMinTier ?? null
  let effectiveMinTier: MeshPrivacyTier = "auto"
  if (modelTier !== null) {
    effectiveMinTier = resolveStrongerMeshPrivacyTier(effectiveMinTier, modelTier)
  }
  if (headerTier !== null) {
    effectiveMinTier = resolveStrongerMeshPrivacyTier(effectiveMinTier, headerTier)
  }
  if (keyMinTier !== null) {
    effectiveMinTier = resolveStrongerMeshPrivacyTier(effectiveMinTier, keyMinTier)
  }

  return {
    ok: true,
    value: {
      baseModel,
      modelTier,
      headerTier,
      keyMinTier,
      effectiveMinTier
    }
  }
}

// ---------------------------------------------------------------------------
// Earn Mode Preferences & Status Contracts
// ---------------------------------------------------------------------------

export const MESH_EARN_MODES = [
  "only_me",
  "both_me_first",
  "dedicated",
  "overnight_bare"
] as const

export const MeshEarnModeSchema = Schema.Literals(MESH_EARN_MODES)
export type MeshEarnMode = typeof MeshEarnModeSchema.Type

export const MESH_WORKLOAD_CLASSES = [
  "pirate",
  "pylon",
  "wizard",
  "rogue",
  "builder"
] as const

export const MeshWorkloadClassSchema = Schema.Literals(MESH_WORKLOAD_CLASSES)
export type MeshWorkloadClass = typeof MeshWorkloadClassSchema.Type

export const MeshEarnClassesSchema = Schema.Struct({
  pirate: Schema.Boolean,
  pylon: Schema.Boolean,
  wizard: Schema.Boolean,
  rogue: Schema.Boolean,
  builder: Schema.Boolean
})
export type MeshEarnClasses = typeof MeshEarnClassesSchema.Type

export const DEFAULT_MESH_EARN_CLASSES: MeshEarnClasses = {
  pirate: true,
  pylon: true,
  wizard: true,
  rogue: false,
  builder: true
}

export const MeshEarnPreferencesSchema = Schema.Struct({
  enabled: Schema.Boolean,
  mode: MeshEarnModeSchema,
  classes: MeshEarnClassesSchema,
  updatedAtMs: Schema.Number
})
export type MeshEarnPreferences = typeof MeshEarnPreferencesSchema.Type

export const UpdateMeshEarnPreferencesRequestSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  mode: Schema.optional(MeshEarnModeSchema),
  classes: Schema.optional(
    Schema.Struct({
      pirate: Schema.optional(Schema.Boolean),
      pylon: Schema.optional(Schema.Boolean),
      wizard: Schema.optional(Schema.Boolean),
      rogue: Schema.optional(Schema.Boolean),
      builder: Schema.optional(Schema.Boolean)
    })
  )
})
export type UpdateMeshEarnPreferencesRequest = typeof UpdateMeshEarnPreferencesRequestSchema.Type

export const MeshEarnPreferencesUpdateResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  preferences: MeshEarnPreferencesSchema,
  syncedHostIds: Schema.Array(Schema.String)
})
export type MeshEarnPreferencesUpdateResponse = typeof MeshEarnPreferencesUpdateResponseSchema.Type

export const MeshEarnClassSummarySchema = Schema.Struct({
  id: MeshWorkloadClassSchema,
  label: Schema.String,
  level: Schema.Number,
  xp: Schema.Number,
  metric: Schema.String,
  enabled: Schema.Boolean
})
export type MeshEarnClassSummary = typeof MeshEarnClassSummarySchema.Type

export const MeshActivityKindSchema = Schema.Literals([
  "xp_award",
  "credit_grant",
  "credit_debit",
  "forge_job"
])
export type MeshActivityKind = typeof MeshActivityKindSchema.Type

export const MeshActivityStateSchema = Schema.Literals([
  "done",
  "running",
  "waiting",
  "failed"
])
export type MeshActivityState = typeof MeshActivityStateSchema.Type

export const MeshActivityItemSchema = Schema.Struct({
  id: Schema.String,
  kind: MeshActivityKindSchema,
  title: Schema.String,
  summary: Schema.String,
  atMs: Schema.Number,
  state: MeshActivityStateSchema,
  amountCents: Schema.NullOr(Schema.Number),
  xpDelta: Schema.NullOr(Schema.Number),
  receipt: Schema.String
})
export type MeshActivityItem = typeof MeshActivityItemSchema.Type

export const MeshHostPostureSchema = Schema.Struct({
  hostId: Schema.String,
  label: Schema.String,
  online: Schema.Boolean,
  platform: Schema.String,
  hardware: Schema.String,
  lastHeartbeatMs: Schema.Number,
  seededCount: Schema.Number
})
export type MeshHostPosture = typeof MeshHostPostureSchema.Type

export const MeshEarnStatusSchema = Schema.Struct({
  accountId: Schema.String,
  preferences: MeshEarnPreferencesSchema,
  earning: Schema.Boolean,
  overallLevel: Schema.Number,
  totalXp: Schema.Number,
  weeklyXp: Schema.Number,
  progressRatio: Schema.Number,
  balanceUsdMicros: Schema.Number,
  balanceCents: Schema.Number,
  balanceFormatted: Schema.String,
  claimableRewardMicros: Schema.Number,
  claimableCents: Schema.Number,
  monthlyEarnedMicros: Schema.Number,
  monthlyCapMicros: Schema.Number,
  verifiedAwardsCount: Schema.Number,
  linkedSeederCount: Schema.Number,
  pairedHostsCount: Schema.Number,
  onlineHostsCount: Schema.Number,
  hosts: Schema.Array(MeshHostPostureSchema),
  classes: Schema.Array(MeshEarnClassSummarySchema),
  activity: Schema.Array(MeshActivityItemSchema)
})
export type MeshEarnStatus = typeof MeshEarnStatusSchema.Type

// ---------------------------------------------------------------------------
// Overview Contracts (`GET /api/mesh/overview`)
// ---------------------------------------------------------------------------

export const MeshSupportedModelSchema = Schema.Struct({
  id: Schema.String,
  upstreamModel: Schema.String,
  label: Schema.String,
  minTier: MeshPrivacyTierSchema,
  contextWindow: Schema.Number
})
export type MeshSupportedModel = typeof MeshSupportedModelSchema.Type

export const MeshAccountOverviewSummarySchema = Schema.Struct({
  accountId: Schema.String,
  balanceUsdMicros: Schema.Number,
  balanceCents: Schema.Number,
  balanceFormatted: Schema.String,
  claimableRewardMicros: Schema.Number,
  claimableCents: Schema.Number,
  earning: Schema.Boolean,
  overallLevel: Schema.Number,
  totalXp: Schema.Number,
  pairedHostsCount: Schema.Number,
  onlineHostsCount: Schema.Number,
  activeApiKeysCount: Schema.Number,
  activeForgeJobsCount: Schema.Number
})
export type MeshAccountOverviewSummary = typeof MeshAccountOverviewSummarySchema.Type

export const MeshOverviewSchema = Schema.Struct({
  authenticated: Schema.Boolean,
  onlineNodes: Schema.Number,
  hostedPylons: Schema.Number,
  seededModels: Schema.Number,
  supportedModels: Schema.Array(MeshSupportedModelSchema),
  account: Schema.NullOr(MeshAccountOverviewSummarySchema),
  updatedAtMs: Schema.Number
})
export type MeshOverview = typeof MeshOverviewSchema.Type

// ---------------------------------------------------------------------------
// Topology Contracts (`GET /api/mesh/topology`)
// ---------------------------------------------------------------------------

export const MeshTopologyRingSchema = Schema.Literals([
  "idle",
  "working",
  "ok",
  "alert",
  "warn",
  "info",
  "current"
])
export type MeshTopologyRing = typeof MeshTopologyRingSchema.Type

export const MeshTopologyNodeKindSchema = Schema.Literals(["person", "agent", "thing"])
export type MeshTopologyNodeKind = typeof MeshTopologyNodeKindSchema.Type

export const MeshTopologyNodeRoleSchema = Schema.Literals([
  "hub",
  "desktop_host",
  "hosted_pylon",
  "swarm_category",
  "fleet"
])
export type MeshTopologyNodeRole = typeof MeshTopologyNodeRoleSchema.Type

export const MeshComputePlaneSchema = Schema.Literals([0, 1, 2, 3])
export type MeshComputePlane = typeof MeshComputePlaneSchema.Type

export const MeshTopologyNodeSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  ring: Schema.optional(MeshTopologyRingSchema),
  kind: Schema.optional(MeshTopologyNodeKindSchema),
  group: Schema.optional(Schema.String),
  stateLabel: Schema.optional(Schema.String),
  quiet: Schema.optional(Schema.Boolean),
  role: MeshTopologyNodeRoleSchema,
  online: Schema.Boolean,
  plane: Schema.optional(MeshComputePlaneSchema),
  hardware: Schema.optional(Schema.String),
  privacyTier: Schema.optional(MeshPrivacyTierSchema),
  region: Schema.optional(Schema.String),
  seededCount: Schema.optional(Schema.Number),
  hostId: Schema.optional(Schema.String)
})
export type MeshTopologyNode = typeof MeshTopologyNodeSchema.Type

export const MeshTopologyEdgeSchema = Schema.Struct({
  from: Schema.String,
  to: Schema.String
})
export type MeshTopologyEdge = typeof MeshTopologyEdgeSchema.Type

export const MeshHostedPylonSchema = Schema.Struct({
  pylonId: Schema.String,
  label: Schema.String,
  region: Schema.String,
  hardware: Schema.String,
  privacyTier: MeshPrivacyTierSchema,
  plane: Schema.optional(MeshComputePlaneSchema),
  status: Schema.Literals(["online", "degraded", "offline"]),
  models: Schema.Array(Schema.String)
})
export type MeshHostedPylon = typeof MeshHostedPylonSchema.Type

export const MeshSwarmCategorySchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  modelsCount: Schema.Number,
  activeSeeders: Schema.Number,
  verifiedBep52: Schema.Boolean
})
export type MeshSwarmCategory = typeof MeshSwarmCategorySchema.Type

export const MeshSwarmModelSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  category: Schema.String,
  btmh: Schema.String,
  sizeLabel: Schema.String,
  expectedBytes: Schema.Number,
  seeders: Schema.Number,
  seeding: Schema.Boolean
})
export type MeshSwarmModel = typeof MeshSwarmModelSchema.Type

export const MeshFleetSummarySchema = Schema.Struct({
  fleetId: Schema.String,
  name: Schema.String,
  mode: Schema.Literals(["private_lan", "paired_workstations", "hosted_mesh"]),
  hostIds: Schema.Array(Schema.String),
  onlineHosts: Schema.Number,
  totalHosts: Schema.Number,
  airGapped: Schema.Boolean
})
export type MeshFleetSummary = typeof MeshFleetSummarySchema.Type

export const MeshTopologySchema = Schema.Struct({
  accountId: Schema.String,
  nodes: Schema.Array(MeshTopologyNodeSchema),
  edges: Schema.Array(MeshTopologyEdgeSchema),
  hosts: Schema.Array(MeshHostPostureSchema),
  hostedPylons: Schema.Array(MeshHostedPylonSchema),
  swarmCategories: Schema.Array(MeshSwarmCategorySchema),
  swarmModels: Schema.Array(MeshSwarmModelSchema),
  fleets: Schema.Array(MeshFleetSummarySchema),
  updatedAtMs: Schema.Number
})
export type MeshTopology = typeof MeshTopologySchema.Type

// ---------------------------------------------------------------------------
// Forge Job Contracts (`GET/POST /api/mesh/forge/jobs`, `GET /api/mesh/forge/jobs/:id`)
// ---------------------------------------------------------------------------

export const MESH_FORGE_JOB_MODES = ["surgical_lora", "jsonl_finetune"] as const
export const MeshForgeJobModeSchema = Schema.Literals(MESH_FORGE_JOB_MODES)
export type MeshForgeJobMode = typeof MeshForgeJobModeSchema.Type

export const MESH_FORGE_JOB_STATUSES = ["queued", "running", "done", "failed"] as const
export const MeshForgeJobStatusSchema = Schema.Literals(MESH_FORGE_JOB_STATUSES)
export type MeshForgeJobStatus = typeof MeshForgeJobStatusSchema.Type

export const MeshForgeEventStateSchema = Schema.Literals([
  "done",
  "running",
  "failed",
  "pending"
])
export type MeshForgeEventState = typeof MeshForgeEventStateSchema.Type

export const MeshForgeJobEventSchema = Schema.Struct({
  atMs: Schema.Number,
  stage: Schema.String,
  summary: Schema.String,
  state: MeshForgeEventStateSchema
})
export type MeshForgeJobEvent = typeof MeshForgeJobEventSchema.Type

export const MeshForgeJobSchema = Schema.Struct({
  jobId: Schema.String,
  accountId: Schema.String,
  name: Schema.String,
  baseModel: Schema.String,
  mode: MeshForgeJobModeSchema,
  status: MeshForgeJobStatusSchema,
  trainedTokens: Schema.Number,
  epochs: Schema.Number,
  manifestName: Schema.NullOr(Schema.String),
  adapterSha256: Schema.NullOr(Schema.String),
  surgeryJobId: Schema.NullOr(Schema.String),
  events: Schema.Array(MeshForgeJobEventSchema),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type MeshForgeJob = typeof MeshForgeJobSchema.Type

export const CreateMeshForgeJobRequestSchema = Schema.Struct({
  name: Schema.String,
  baseModel: Schema.String,
  mode: MeshForgeJobModeSchema,
  epochs: Schema.optional(Schema.Number),
  manifestName: Schema.optional(Schema.String),
  datasetJsonl: Schema.optional(Schema.String),
  targetBehavior: Schema.optional(Schema.String),
  baseModelSha256: Schema.optional(Schema.String)
})
export type CreateMeshForgeJobRequest = typeof CreateMeshForgeJobRequestSchema.Type

export const MeshForgeJobListResponseSchema = Schema.Struct({
  jobs: Schema.Array(MeshForgeJobSchema)
})
export type MeshForgeJobListResponse = typeof MeshForgeJobListResponseSchema.Type

// ---------------------------------------------------------------------------
// API Key Contracts (`/api/mesh/api-keys*`)
// ---------------------------------------------------------------------------

export const MESH_API_KEY_SCOPES = [
  "mesh:inference",
  "mesh:forge",
  "mesh:read",
  "usage:read",
  "account:read"
] as const

export const MeshApiKeyScopeSchema = Schema.Literals(MESH_API_KEY_SCOPES)
export type MeshApiKeyScope = typeof MeshApiKeyScopeSchema.Type

export const DEFAULT_MESH_API_KEY_SCOPES: ReadonlyArray<MeshApiKeyScope> = [
  "mesh:inference",
  "mesh:forge",
  "mesh:read",
  "usage:read",
  "account:read"
]

export const GATEWAY_PROMPT_CACHE_MODES = [
  "passthrough",
  "on",
  "off",
  "require"
] as const

export const GatewayPromptCacheModeSchema = Schema.Literals(GATEWAY_PROMPT_CACHE_MODES)
export type GatewayPromptCacheMode = typeof GatewayPromptCacheModeSchema.Type

export const MeshApiKeySummarySchema = Schema.Struct({
  keyId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceName: Schema.optional(Schema.String),
  createdByName: Schema.optional(Schema.String),
  label: Schema.String,
  prefix: Schema.String,
  minTier: MeshPrivacyTierSchema,
  scopes: Schema.Array(MeshApiKeyScopeSchema),
  whiteLabel: Schema.optional(Schema.Boolean),
  promptCacheMode: Schema.optional(GatewayPromptCacheModeSchema),
  expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  createdAtMs: Schema.Number,
  lastUsedAtMs: Schema.NullOr(Schema.Number),
  revokedAtMs: Schema.NullOr(Schema.Number)
})
export type MeshApiKeySummary = typeof MeshApiKeySummarySchema.Type

export const CreateMeshApiKeyRequestSchema = Schema.Struct({
  label: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceName: Schema.optional(Schema.String),
  minTier: Schema.optional(MeshPrivacyTierSchema),
  scopes: Schema.optional(Schema.Array(MeshApiKeyScopeSchema)),
  whiteLabel: Schema.optional(Schema.Boolean),
  promptCacheMode: Schema.optional(GatewayPromptCacheModeSchema),
  expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  rotateKeyId: Schema.optional(Schema.String)
})
export type CreateMeshApiKeyRequest = typeof CreateMeshApiKeyRequestSchema.Type

export const CreateMeshApiKeyResponseSchema = Schema.Struct({
  key: MeshApiKeySummarySchema,
  secret: Schema.String,
  rotatedKeyId: Schema.NullOr(Schema.String)
})
export type CreateMeshApiKeyResponse = typeof CreateMeshApiKeyResponseSchema.Type

export const UpdateMeshApiKeyRequestSchema = Schema.Struct({
  label: Schema.optional(Schema.String),
  minTier: Schema.optional(MeshPrivacyTierSchema),
  whiteLabel: Schema.optional(Schema.Boolean),
  promptCacheMode: Schema.optional(GatewayPromptCacheModeSchema),
  expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number))
})
export type UpdateMeshApiKeyRequest = typeof UpdateMeshApiKeyRequestSchema.Type

export const MeshApiKeyListResponseSchema = Schema.Struct({
  keys: Schema.Array(MeshApiKeySummarySchema)
})
export type MeshApiKeyListResponse = typeof MeshApiKeyListResponseSchema.Type

// ---------------------------------------------------------------------------
// PirateFace Passkey-Free Web Proxy Contracts (`SWUI-01` / `#14667`)
// ---------------------------------------------------------------------------

export const PIRATEFACE_BY_SHA256_WEB_MAX_HASHES = 32 as const

const IPV4_ADDRESS_RE =
  /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?\b/g
const IPV6_ADDRESS_RE =
  /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\b/g

/**
 * Redacts tracker passkeys, query tokens, userinfo, and malformed tracker URLs
 * matching the `#authority` invariants in `runtime/local/torrent-telemetry-policy.coax`.
 */
export const redactPirateFaceTrackerUrl = (rawUrl: string): string => {
  const url = rawUrl.trim()
  if (url.length === 0) return ""
  let schemeLen = 0
  if (url.startsWith("udp://")) schemeLen = 6
  else if (url.startsWith("http://")) schemeLen = 7
  else if (url.startsWith("https://")) schemeLen = 8
  else return "<redacted>"

  for (let i = schemeLen; i < url.length; i++) {
    const code = url.charCodeAt(i)
    if (code <= 32 || code >= 127 || code === 64 /* '@' */) {
      return "<redacted>"
    }
  }

  let qmark = url.length
  for (let i = schemeLen; i < url.length; i++) {
    const ch = url[i]
    if (ch === "?" || ch === "#") {
      qmark = i
      break
    }
  }

  let pathStart = qmark
  for (let i = schemeLen; i < qmark; i++) {
    if (url[i] === "/") {
      pathStart = i
      break
    }
  }
  if (pathStart === schemeLen) return "<redacted>"

  const origin = url.slice(0, pathStart)
  const path = url.slice(pathStart, qmark)
  const hasQuery = qmark < url.length

  if (path === "" || path === "/" || path === "/announce" || path === "/scrape") {
    return `${origin}${path}${hasQuery ? "?<redacted>" : ""}`
  }
  if (path.endsWith("/announce")) {
    return `${origin}/<redacted>/announce`
  }
  if (path.endsWith("/scrape")) {
    return `${origin}/<redacted>/scrape`
  }
  return `${origin}/<redacted>`
}

/**
 * Strips raw IPv4/IPv6 peer addresses and tracker passkeys from arbitrary text lines.
 */
export const redactPirateFaceText = (raw: string): string =>
  raw
    .replace(/https?:\/\/[^\s"'<>]+|udp:\/\/[^\s"'<>]+/gi, (match) =>
      redactPirateFaceTrackerUrl(match)
    )
    .replace(IPV4_ADDRESS_RE, "<redacted-ip>")
    .replace(IPV6_ADDRESS_RE, "<redacted-ip>")

/**
 * Sanitizes a BEP 52 magnet URI so every `tr=` tracker parameter is passkey-redacted
 * and any credentialed/non-standard query tokens are stripped.
 */
export const sanitizePirateFaceMagnet = (rawMagnet: string, fallbackBtmh?: string): string => {
  const trimmed = rawMagnet.trim()
  if (!trimmed.toLowerCase().startsWith("magnet:?")) {
    const cleanRoot = (fallbackBtmh ?? "").trim().toLowerCase().replace(/^urn:btmh:1220/, "")
    return cleanRoot.length === 64 ? `magnet:?xt=urn:btmh:1220${cleanRoot}` : ""
  }
  const params = new URLSearchParams(trimmed.slice("magnet:?".length))
  const out = new URLSearchParams()
  for (const [key, val] of params.entries()) {
    const lowerKey = key.toLowerCase()
    if (lowerKey === "xt" || lowerKey === "dn" || lowerKey === "xl") {
      out.append(lowerKey, redactPirateFaceText(val))
    } else if (lowerKey === "tr") {
      const redacted = redactPirateFaceTrackerUrl(val)
      if (redacted.length > 0 && redacted !== "<redacted>") {
        out.append("tr", redacted)
      }
    } else if (lowerKey === "ws") {
      const cleanWs = val.trim()
      if (cleanWs.startsWith("https://pirateface.co/api/ws/") && !cleanWs.includes("@")) {
        out.append("ws", cleanWs.split("?")[0] ?? cleanWs)
      }
    }
  }
  const qs = out.toString()
  if (qs.length > 0) return `magnet:?${qs}`
  const cleanRoot = (fallbackBtmh ?? "").trim().toLowerCase().replace(/^urn:btmh:1220/, "")
  return cleanRoot.length === 64 ? `magnet:?xt=urn:btmh:1220${cleanRoot}` : ""
}

export const MeshPirateFacePyramidGroupSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["tracker", "dht-band", "peer-state", "category"]),
  label: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  color: Schema.String,
  details: Schema.optional(
    Schema.Struct({
      lines: Schema.optional(Schema.Array(Schema.String)),
      topModels: Schema.optional(Schema.Array(Schema.String)),
      models: Schema.optional(Schema.Number)
    })
  )
})
export type MeshPirateFacePyramidGroup = typeof MeshPirateFacePyramidGroupSchema.Type

export const MeshPirateFacePyramidFlowSchema = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: Schema.Literals(["tracker", "dht", "swarm"]),
  count: Schema.Number,
  color: Schema.String
})
export type MeshPirateFacePyramidFlow = typeof MeshPirateFacePyramidFlowSchema.Type

export const MeshPirateFacePyramidLegendItemSchema = Schema.Struct({
  color: Schema.String,
  label: Schema.String
})
export type MeshPirateFacePyramidLegendItem = typeof MeshPirateFacePyramidLegendItemSchema.Type

export const MeshPirateFacePyramidResponseSchema = Schema.Struct({
  version: Schema.Number,
  generatedAt: Schema.String,
  hours: Schema.Number,
  totals: Schema.Struct({
    models: Schema.Number,
    peers: Schema.Number,
    categories: Schema.Number
  }),
  groups: Schema.Array(MeshPirateFacePyramidGroupSchema),
  flows: Schema.Array(MeshPirateFacePyramidFlowSchema),
  legend: Schema.Array(MeshPirateFacePyramidLegendItemSchema),
  source: Schema.Literals(["live", "fallback"]),
  cached: Schema.Boolean,
  stale: Schema.Boolean,
  updatedAtMs: Schema.Number,
  trackers: Schema.Array(Schema.String)
})
export type MeshPirateFacePyramidResponse = typeof MeshPirateFacePyramidResponseSchema.Type

export const MeshPirateFaceSearchItemSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  repoId: Schema.String,
  category: Schema.String,
  piecesRoot: Schema.String,
  btmh: Schema.String,
  magnet: Schema.String,
  sizeLabel: Schema.String,
  expectedBytes: Schema.Number,
  seeders: Schema.Number,
  leechers: Schema.Number,
  listed: Schema.optional(Schema.Boolean),
  quants: Schema.Array(Schema.String),
  psigVerified: Schema.Boolean,
  manifestKind: Schema.NullOr(Schema.String)
})
export type MeshPirateFaceSearchItem = typeof MeshPirateFaceSearchItemSchema.Type

export const MeshPirateFaceSearchResponseSchema = Schema.Struct({
  query: Schema.String,
  category: Schema.NullOr(Schema.String),
  source: Schema.Literals(["live", "fallback"]),
  cached: Schema.Boolean,
  stale: Schema.Boolean,
  updatedAtMs: Schema.Number,
  results: Schema.Array(MeshPirateFaceSearchItemSchema)
})
export type MeshPirateFaceSearchResponse = typeof MeshPirateFaceSearchResponseSchema.Type

export const MeshPirateFaceBySha256RequestSchema = Schema.Struct({
  hashes: Schema.Array(Schema.String)
})
export type MeshPirateFaceBySha256Request = typeof MeshPirateFaceBySha256RequestSchema.Type

export const MeshPirateFaceBySha256MatchSchema = Schema.Struct({
  repoId: Schema.String,
  path: Schema.String,
  length: Schema.Number,
  piecesRoot: Schema.String,
  btmh: Schema.String,
  sha256: Schema.String,
  seeders: Schema.Number,
  listed: Schema.optional(Schema.Boolean),
  psigVerified: Schema.Boolean
})
export type MeshPirateFaceBySha256Match = typeof MeshPirateFaceBySha256MatchSchema.Type

export const MeshPirateFaceBySha256ResponseSchema = Schema.Struct({
  source: Schema.Literals(["live", "fallback"]),
  cached: Schema.Boolean,
  stale: Schema.Boolean,
  updatedAtMs: Schema.Number,
  listedBySha256: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  results: Schema.Record(Schema.String, Schema.Array(MeshPirateFaceBySha256MatchSchema))
})
export type MeshPirateFaceBySha256Response = typeof MeshPirateFaceBySha256ResponseSchema.Type

// ---------------------------------------------------------------------------
// Remote Desktop Swarm Seeding Control & Forge PirateFace Publish (`SWUI-05`)
// ---------------------------------------------------------------------------

export const MeshRemoteSwarmControlOpSchema = Schema.Literals(["seed", "pause", "resume"])
export type MeshRemoteSwarmControlOp = typeof MeshRemoteSwarmControlOpSchema.Type

export const MeshRemoteSwarmControlRequestSchema = Schema.Struct({
  hostId: Schema.String,
  op: MeshRemoteSwarmControlOpSchema,
  torrentId: Schema.optional(Schema.String),
  btmh: Schema.optional(Schema.String),
  magnet: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String)
})
export type MeshRemoteSwarmControlRequest = typeof MeshRemoteSwarmControlRequestSchema.Type

export const MeshRemoteSwarmControlResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  hostId: Schema.String,
  commandId: Schema.String,
  op: MeshRemoteSwarmControlOpSchema,
  status: Schema.String,
  btmh: Schema.NullOr(Schema.String)
})
export type MeshRemoteSwarmControlResponse = typeof MeshRemoteSwarmControlResponseSchema.Type

export const MeshForgePublishResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  jobId: Schema.String,
  checkpointId: Schema.String,
  piecesRoot: Schema.String,
  btmh: Schema.String,
  magnet: Schema.String,
  manifestKind: Schema.String,
  psigSha256: Schema.String,
  royaltyMaxPct: Schema.Number,
  publishedAtMs: Schema.Number
})
export type MeshForgePublishResponse = typeof MeshForgePublishResponseSchema.Type
