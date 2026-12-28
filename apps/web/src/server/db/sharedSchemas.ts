/**
 * Self-contained Effect v4 Schemas for all 63 migrated domain tables (`apps/web/src/server/db/sharedSchemas.ts`).
 *
 * Kept strictly zero-dependency on `apps/web/confect/` so deleting `confect/` + `convex/`
 * in Milestone M5 breaks zero server/db modules while preserving 100% structural parity.
 */
import { Schema } from "effect"

export const BlobStorageIdSchema = Schema.String

// ---- D1 & D3 Shared Core Schemas ----

export const AccountPlanSchema = Schema.Literals(["local", "pro", "enterprise"])
export const OfflineSyncPreferenceSchema = Schema.Literals(["local_only", "selective", "all"])
export const EncryptionTierSchema = Schema.Literals(["e2ee_pq", "pro_cloud_cmek", "pro_tee"])
export const PromptCacheModeSchema = Schema.Literals(["passthrough", "on", "off", "require"])

export const ActivityLogDisplayModeSchema = Schema.Literals([
  "show_all",
  "hide_successful",
  "hide_all",
  "zen"
])

export const NotificationPreferencesSchema = Schema.Struct({
  notificationsEnabled: Schema.Boolean,
  liveActivitiesEnabled: Schema.Boolean,
  notifyOnApproval: Schema.Boolean,
  notifyOnQuestion: Schema.Boolean,
  notifyOnCompletion: Schema.Boolean,
  notifyOnFailure: Schema.Boolean,
  quietHoursEnabled: Schema.Boolean,
  quietHoursStartMinute: Schema.Number,
  quietHoursEndMinute: Schema.Number,
  utcOffsetMinutes: Schema.Number,
  timezone: Schema.optional(Schema.String)
})

export const AccountPreferencesSchema = Schema.Struct({
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String),
  theme: Schema.optional(Schema.String),
  notifications: Schema.optional(NotificationPreferencesSchema),
  activityLogMode: Schema.optional(ActivityLogDisplayModeSchema),
  autoSettleInactiveDays: Schema.optional(Schema.Number),
  keybindings: Schema.optional(Schema.Record(Schema.String, Schema.String))
})

export const BillingAddressSchema = Schema.Struct({
  line1: Schema.String,
  line2: Schema.optional(Schema.String),
  city: Schema.String,
  state: Schema.optional(Schema.String),
  postalCode: Schema.String,
  country: Schema.String
})

export const CreditLedgerEntryKindSchema = Schema.Literals(["grant", "debit"])
export const E2eeDeviceStatusSchema = Schema.Literals(["pending", "active", "revoked"])
export const E2eeBundleTargetKindSchema = Schema.Literals([
  "device",
  "passkey_prf",
  "recovery_kit"
])

export const TeamRoleSchema = Schema.Literals(["owner", "admin", "member", "viewer"])
export const TeamPlanSchema = Schema.Literals(["personal", "free", "pro", "enterprise"])
export const TeamStatusSchema = Schema.Literals(["active", "archived"])
export const TeamVisibilitySchema = Schema.Literals(["private", "public"])
export const TeamInvitationStatusSchema = Schema.Literals([
  "pending",
  "accepted",
  "revoked",
  "expired"
])

export const PublicLinkSchema = Schema.Struct({
  label: Schema.String,
  url: Schema.String
})

export const TeamSettingsSchema = Schema.Struct({
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String),
  allowGuestAccess: Schema.optional(Schema.Boolean),
  billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
  billingAddress: Schema.optional(Schema.NullOr(BillingAddressSchema)),
  monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  stripeCustomerId: Schema.optional(Schema.String),
  zdrPreferred: Schema.optional(Schema.Boolean)
})

// ---- D3 Conversations, Turns, Events, Snapshots & Shares ----

export const ConversationAccessSchema = Schema.Literals(["private", "people", "team"])
export const EffortLevelSchema = Schema.Literals(["low", "medium", "high", "max"])
export const ThreadRoleSchema = Schema.Literals([
  "standalone",
  "project_coordinator",
  "project_thread"
])
export const ThreadTriageStateSchema = Schema.Literals([
  "waiting_on_user",
  "ready_for_review",
  "working",
  "idle",
  "resolved"
])
export const ThreadExecutionTargetSchema = Schema.Literals(["cloud", "desktop"])
export const ProviderHarnessSchema = Schema.Literals([
  "oa-worker",
  "claude-code",
  "codex-app-server",
  "gemini-acp",
  "antigravity-acp",
  "acp"
])
export const ProviderPermissionModeSchema = Schema.Literals([
  "default",
  "auto-accept-edits",
  "plan",
  "auto",
  "bypass"
])

export const ProviderCapabilitiesSchema = Schema.Struct({
  nativeFork: Schema.Boolean,
  nativeRollback: Schema.Boolean,
  midTurnSteer: Schema.Boolean,
  planCard: Schema.Boolean,
  permissionModes: Schema.Array(ProviderPermissionModeSchema),
  supportsCloud: Schema.Boolean,
  supportsLocal: Schema.Boolean
})

export const ComputeKindSchema = Schema.Literals(["cloud", "local", "sandbox"])
export const CloudEventKindSchema = Schema.Literals([
  "started",
  "user_message",
  "text_delta",
  "thinking_delta",
  "tool_call",
  "tool_progress",
  "tool_result",
  "approval",
  "usage",
  "completed",
  "failed",
  "cancelled",
  "unknown"
])
export const ApprovalStatusKindSchema = Schema.Literals([
  "",
  "requested",
  "approved",
  "denied",
  "steered"
])
export const StreamDeltaKindSchema = Schema.Literals(["text_delta", "thinking_delta"])

export const CloudUsageSchema = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  reasoning: Schema.Number,
  ttftMs: Schema.optional(Schema.Number),
  decodeMs: Schema.optional(Schema.Number),
  costUsdMicros: Schema.optional(Schema.Number)
})

export const DurableTurnRepoSpecSchema = Schema.Struct({
  slug: Schema.String,
  ref: Schema.optional(Schema.String),
  dir: Schema.optional(Schema.String)
})

export const DurableTurnRequestSchema = Schema.Struct({
  task: Schema.String,
  cwd: Schema.String,
  gated: Schema.optional(Schema.Boolean),
  local: Schema.optional(Schema.Boolean),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  harness: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(DurableTurnRepoSpecSchema)),
  setupCommand: Schema.optional(Schema.String),
  callbackUrl: Schema.optional(Schema.String)
})

export const RepoUntrackedFileSchema = Schema.Struct({
  path: Schema.String,
  content: Schema.String
})

export const RepoWorkspaceCheckpointSchema = Schema.Struct({
  dir: Schema.String,
  branch: Schema.String,
  headSha: Schema.String,
  patch: Schema.String,
  untrackedFiles: Schema.Array(RepoUntrackedFileSchema),
  truncated: Schema.optional(Schema.Boolean)
})

export const WorkspaceCheckpointSchema = Schema.Struct({
  version: Schema.Literal(1),
  capturedAtMs: Schema.Number,
  reason: Schema.Literals(["periodic", "shutdown", "pre_exit"]),
  repos: Schema.Array(RepoWorkspaceCheckpointSchema)
})

export const TurnGitCheckpointRepoSchema = Schema.Struct({
  dir: Schema.String,
  ref: Schema.String,
  commitSha: Schema.String,
  headSha: Schema.String,
  branch: Schema.String,
  baselineRef: Schema.optional(Schema.String),
  fileCount: Schema.optional(Schema.Number),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number)
})

export const TurnGitCheckpointSchema = Schema.Struct({
  ref: Schema.String,
  baselineRef: Schema.optional(Schema.String),
  capturedAtMs: Schema.Number,
  status: Schema.Literals(["ready", "missing", "stale", "error"]),
  source: Schema.Literals(["local", "cloud_sandbox", "desktop_host"]),
  repos: Schema.Array(TurnGitCheckpointRepoSchema),
  error: Schema.optional(Schema.String)
})

export const TurnCheckpointSnapshotSchema = Schema.Struct({
  resumeAttempts: Schema.Number,
  lastResumeAtMs: Schema.optional(Schema.Number),
  lastResumeReason: Schema.optional(Schema.String),
  workspace: Schema.optional(WorkspaceCheckpointSchema),
  gitCheckpoint: Schema.optional(TurnGitCheckpointSchema)
})

export const PlaygroundCheckpointModelFamilySchema = Schema.Literals([
  "qwen4",
  "inkling2_mini",
  "inkling2_mini_base"
])
export const PlaygroundCheckpointModeSchema = Schema.Literals(["chat", "completions"])
export const PlaygroundCheckpointQuarantineStatusSchema = Schema.Literals([
  "verified",
  "quarantined",
  "pending"
])
export const PlaygroundCheckpointSourceSchema = Schema.Literals([
  "stock",
  "org_registered",
  "company_alignment",
  "surgery_marketplace"
])
export const SharedSessionVisibilitySchema = Schema.Literals(["e2ee", "public"])

// ---- D4 Desktop Fleet & Exec ----

export const DesktopHostRightSchema = Schema.Literals([
  "observe",
  "consult_read",
  "operate",
  "terminal"
])
export const DesktopRefusalCodeSchema = Schema.Literals([
  "forbidden",
  "revoked",
  "expired",
  "stale_epoch",
  "missing_right",
  "outside_workspace",
  "chats_read_disabled",
  "offline",
  "timeout",
  "malformed",
  "not_found",
  "draining"
])
export const DesktopHostDrainStateSchema = Schema.Literals(["active", "draining", "drained"])
export const DesktopHostUpdateStatusSchema = Schema.Literals([
  "idle",
  "staged",
  "draining",
  "pending_health",
  "rolled_back"
])
export const DesktopExecOpKindSchema = Schema.Literals([
  "start_exec",
  "poll_exec",
  "stream_exec",
  "kill_exec"
])
export const DesktopHostControlActionSchema = Schema.Literals([
  "drain",
  "resume",
  "upgrade_now",
  "rollback",
  "restart_daemon",
  "fetch_logs"
])
export const DesktopHostControlStatusSchema = Schema.Literals([
  "queued",
  "dispatched",
  "completed",
  "failed"
])
export const DesktopExecStatusSchema = Schema.Literals([
  "pending",
  "claimed",
  "completed",
  "failed",
  "refused",
  "timeout"
])

export const DesktopHostSwarmSourceMixSchema = Schema.Literals(["lan", "swarm", "swarm+hf", "hf"])
export const DesktopHostSwarmEditionSchema = Schema.Literals(["v1", "v2", "hybrid"])
export const DesktopHostSwarmTorrentStateSchema = Schema.Literals([
  "downloading",
  "seeding",
  "verifying",
  "paused",
  "error"
])

export const DesktopHostSwarmTorrentRowSchema = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  edition: DesktopHostSwarmEditionSchema,
  state: DesktopHostSwarmTorrentStateSchema,
  totalBytes: Schema.Number,
  verifiedBytes: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytes: Schema.Number,
  seeders: Schema.Number,
  connectedPeers: Schema.Number,
  sourceMix: DesktopHostSwarmSourceMixSchema,
  btmh: Schema.optional(Schema.String),
  btih: Schema.optional(Schema.String),
  piecesRoot: Schema.optional(Schema.String),
  pieceCount: Schema.optional(Schema.Number),
  merkleVerified: Schema.optional(Schema.Boolean)
})

export const PylonPooledProductIdSchema = Schema.Literals([
  "psionic.cluster.inference.pooled.remote_whole_request",
  "psionic.cluster.inference.pooled.replicated",
  "psionic.cluster.inference.pooled.dense_split",
  "psionic.cluster.inference.pooled.sparse_expert"
])
export const PylonAtLevelTelemetrySchema = Schema.Literals([
  "open",
  "hardened-os",
  "measured-bare-metal",
  "tee-gpu",
  "tee-cloud"
])

export const DesktopHostPylonSummarySchema = Schema.Struct({
  enabled: Schema.Boolean,
  atLevel: PylonAtLevelTelemetrySchema,
  verifiedPeers: Schema.Number,
  rejectedGossipCount: Schema.Number,
  passiveRouteAlpn: Schema.String,
  pooledProducts: Schema.Array(PylonPooledProductIdSchema),
  verifiedPylonXp: Schema.optional(Schema.Number),
  buyerFundedUsdMicros: Schema.optional(Schema.Number)
})

export const DesktopHostSwarmSummarySchema = Schema.Struct({
  enabled: Schema.Boolean,
  pausedOnBattery: Schema.Boolean,
  pausedAll: Schema.Boolean,
  activeTorrents: Schema.Number,
  downloadingCount: Schema.Number,
  seedingCount: Schema.Number,
  connectedPeers: Schema.Number,
  lanPeers: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytesTotal: Schema.Number,
  listenPort: Schema.Number,
  dhtNodes: Schema.Number,
  lsdPeerHits: Schema.Number,
  nipPylonPeerHits: Schema.optional(Schema.Number),
  trackersOk: Schema.Number,
  trackersTotal: Schema.Number,
  updatedAtMs: Schema.Number,
  torrents: Schema.Array(DesktopHostSwarmTorrentRowSchema),
  pylon: Schema.optional(DesktopHostPylonSummarySchema)
})

// ---- D5 Gateway, Mesh & Fleet ----

export const MeshMinTierSchema = Schema.Literals([
  "auto",
  "private",
  "hardened-os",
  "bare-metal",
  "tee"
])
export const MeshApiKeyScopeSchema = Schema.Literals([
  "mesh:inference",
  "mesh:forge",
  "mesh:read",
  "usage:read",
  "account:read"
])
export const SwarmPylonAtLevelSchema = Schema.Literals([1, 2, 3, 4])
export const SwarmPylonModeSchema = Schema.Literals(["S1_whole", "S2_split", "S3_moa"])
export const FleetBackendModelFamilySchema = Schema.Literals([
  "qwen4",
  "deepseek_v41",
  "deepseek_v41_maya",
  "deepseek_v41_uncensored",
  "inkling2_mini",
  "inkling2_mini_base"
])
export const FleetWakeupActionSchema = Schema.Literals(["disarmed", "armed_emit", "armed_hold"])
export const GatewayPlaneSchema = Schema.Literals([0, 1, 2, 3, 4])

// ---- D6 Explorer Ledger ----

export const ExplorerTxFamilySchema = Schema.Literals([
  "wallet_p2p",
  "sovereign_commerce",
  "earn_lanes",
  "modular_royalties",
  "cloud_credits"
])
export const ExplorerTxKindSchema = Schema.Literals([
  "p2p_spark_transfer",
  "lightning_deposit",
  "lightning_withdrawal",
  "bitcoin_l1_deposit_claim",
  "bitcoin_l1_exit",
  "sovereign_genesis_seed",
  "sovereign_peer_bounty",
  "x402_sovereign_compute",
  "legacy_nip90_dvm_compute",
  "earn_trace_sale",
  "earn_trace_refund",
  "earn_bug_report_bounty",
  "earn_validator_replay",
  "earn_zealot_rollout",
  "earn_swarm_seeding",
  "earn_diloco_gradient",
  "earn_github_bounty",
  "earn_psionic_optimization",
  "capability_x402_split",
  "author_royalty_sweep",
  "pylon_swarm_nleg_settlement",
  "cloud_credit_grant_or_topup",
  "cloud_inference_or_sponsored_turn"
])
export const ExplorerTxStatusSchema = Schema.Literals([
  "pending",
  "escrowed_k3_quarantine",
  "settled",
  "refunded",
  "slashed_strike"
])
export const ExplorerRailSchema = Schema.Literals([
  "spark_l2",
  "lightning_bolt11",
  "bitcoin_l1_taproot",
  "x402_dual_rail",
  "oa_usd_credits",
  "oa_promo_credits",
  "stripe_usd_topup",
  "oa_sponsorship_pool"
])
export const ExplorerPrimaryUnitSchema = Schema.Literals(["sats", "msat", "usd_micros"])
export const ExplorerVerificationTierSchema = Schema.Literals([
  "tier_3_rail_or_share2_verified",
  "tier_2_bilateral_or_gateway_verified",
  "tier_1_unilateral_signed_claim",
  "tier_0_quarantined"
])
export const ExplorerDisclosureLevelSchema = Schema.Literals([
  "L0_public_full",
  "L1_public_pseudonymous",
  "L2_public_redacted",
  "L3_aggregate_only"
])
export const ExplorerLegDirectionSchema = Schema.Literals([
  "debit",
  "credit",
  "fee",
  "refund",
  "withheld"
])
export const ExplorerLegStatusSchema = Schema.Literals([
  "pending",
  "escrowed",
  "settled",
  "refunded",
  "withheld_strike"
])
export const ExplorerLegRoleSchema = Schema.Literals([
  "payer",
  "peer_sender",
  "peer_recipient",
  "wallet_owner",
  "onchain_recipient",
  "seed_sponsor",
  "seed_grant",
  "bounty_poster",
  "bounty_executor",
  "security_auditor",
  "spec_author",
  "compute_buyer",
  "compute_broker",
  "dvm_worker",
  "trace_buyer",
  "trace_seller",
  "bug_reporter",
  "so09_validator",
  "rollout_worker",
  "rollout_validator",
  "swarm_seeder",
  "diloco_worker",
  "diloco_validator",
  "issue_triager",
  "patch_author",
  "bounty_verifier",
  "optimizer_author",
  "eval_verifier",
  "plugin_author",
  "cartridge_author",
  "dependency_author",
  "trace_contributor",
  "trunk_diloco_pool",
  "royalty_recipient",
  "worker",
  "coordinator",
  "validator",
  "lora_author",
  "referral_kickback",
  "credit_recipient",
  "inference_gateway",
  "sponsorship_pool",
  "platform",
  "network_fee",
  "routing_fee",
  "l1_claim_fee",
  "miner_fee",
  "buyer_refund",
  "carried_forward_dust"
])
export const ExplorerRollupGranularitySchema = Schema.Literals(["15m", "1h", "24h", "all_time"])
export const ExplorerActorKindSchema = Schema.Literals([
  "sovereign_agent",
  "developer_wallet",
  "openagents_account",
  "pylon_node",
  "system_pool",
  "external_btc",
  "pseudonymous_peer",
  "redacted_party"
])

// ---- D7 Agents, Projects, Environments, Providers & Vaults ----

export const AgentDeviceAuthStatusSchema = Schema.Literals([
  "pending",
  "approved",
  "denied",
  "consumed",
  "expired",
  "revoked"
])
export const AgentRegistrationStatusSchema = Schema.Literals([
  "pending_github",
  "completed",
  "claimed",
  "expired"
])
export const AgentCreditGrantStatusSchema = Schema.Literals([
  "granted",
  "already_claimed_for_github_user",
  "failed"
])

export const ProviderKindSchema = Schema.Literals(["anthropic", "openai", "google", "openagents"])
export const ProviderAuthKindSchema = Schema.Literals([
  "oauth_subscription",
  "api_key",
  "setup_token",
  "vertex_adc",
  "local_cli_discovered",
  "managed_credits"
])
export const ProviderBackendSchema = Schema.Literals(["first_party", "bedrock", "vertex"])
export const ProviderExecutionScopeSchema = Schema.Literals([
  "cloud_and_local",
  "local_only",
  "cloud_only"
])
export const ProviderAccountStatusSchema = Schema.Literals([
  "connected",
  "needs_reauth",
  "rate_limited",
  "error",
  "disconnected"
])

export const ProviderModelInfoSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  supportsEffort: Schema.Boolean,
  supportsPlan: Schema.Boolean,
  supportsVision: Schema.Boolean,
  contextWindow: Schema.Number
})

export const AgentRuntimeKindSchema = Schema.Literals([
  "native",
  "acp_registry",
  "acp_local",
  "acp_remote",
  "remote_api",
  "remote_ws",
  "openai_compat",
  "a2a"
])
export const AgentRuntimeHostScopeSchema = Schema.Literals(["cloud", "desktop", "remote"])
export const AgentRuntimeStatusSchema = Schema.Literals([
  "connected",
  "installing",
  "auth_required",
  "degraded",
  "offline",
  "disabled"
])
export const AcpDistributionKindSchema = Schema.Literals(["binary", "npx", "uvx"])
export const AcpReleaseChannelSchema = Schema.Literals(["stable", "preview"])

const RuntimeStringRecordSchema = Schema.Record(Schema.String, Schema.String)

export const AgentRuntimeTransportConfigSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("acp_stdio"),
    command: Schema.String,
    args: Schema.Array(Schema.String),
    cwd: Schema.optional(Schema.String),
    env: Schema.optional(RuntimeStringRecordSchema),
    envSecretKeys: Schema.optional(Schema.Array(Schema.String))
  }),
  Schema.Struct({
    kind: Schema.Literal("acp_registry"),
    registryAgentId: Schema.String,
    version: Schema.optional(Schema.String),
    channel: Schema.optional(AcpReleaseChannelSchema),
    distributionKind: Schema.optional(AcpDistributionKindSchema),
    args: Schema.optional(Schema.Array(Schema.String)),
    cwd: Schema.optional(Schema.String),
    env: Schema.optional(RuntimeStringRecordSchema),
    envSecretKeys: Schema.optional(Schema.Array(Schema.String)),
    profile: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("acp_http"),
    endpointUrl: Schema.String,
    headers: Schema.optional(RuntimeStringRecordSchema),
    authSecretRef: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("acp_ws"),
    endpointUrl: Schema.String,
    headers: Schema.optional(RuntimeStringRecordSchema),
    authSecretRef: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("remote_api"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema)
  }),
  Schema.Struct({
    kind: Schema.Literal("remote_ws"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema)
  }),
  Schema.Struct({
    kind: Schema.Literal("openai_compat"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema)
  }),
  Schema.Struct({
    kind: Schema.Literal("a2a"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema)
  }),
  Schema.Struct({
    kind: Schema.Literal("native"),
    provider: ProviderKindSchema,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(Schema.String)
  })
])

export const AgentRuntimeCapabilitiesSchema = Schema.Struct({
  nativeFork: Schema.Boolean,
  nativeRollback: Schema.Boolean,
  midTurnSteer: Schema.Boolean,
  planCard: Schema.Boolean,
  permissionModes: Schema.Array(ProviderPermissionModeSchema),
  supportsCloud: Schema.Boolean,
  supportsLocal: Schema.Boolean,
  supportsRemote: Schema.Boolean,
  supportsSessionList: Schema.Boolean,
  supportsSessionLoad: Schema.Boolean,
  supportsMcpOverAcp: Schema.Boolean,
  supportsElicitation: Schema.Boolean,
  supportsTerminalAuth: Schema.Boolean,
  hasWorkspaceFs: Schema.Boolean,
  hasTerminal: Schema.Boolean,
  hasDiffs: Schema.Boolean
})

export const ProjectVisibilitySchema = Schema.Literals(["private", "team", "public"])
export const CrossRepoIssueRefSchema = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  milestoneKey: Schema.optional(Schema.String)
})
export const ProjectIssueQuerySchema = Schema.Struct({
  repo: Schema.String,
  trackingIssueNumber: Schema.optional(Schema.Number),
  labels: Schema.optional(Schema.Array(Schema.String)),
  issueNumbers: Schema.optional(Schema.Array(Schema.Number)),
  crossRepoIssues: Schema.optional(Schema.Array(CrossRepoIssueRefSchema))
})
export const PublicProjectGitHubMilestoneSchema = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String
})
export const PublicProjectTelemetryStatSchema = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  detail: Schema.String,
  tone: Schema.Literals(["accent", "success", "warning", "neutral"])
})
export const ProjectDependencySchema = Schema.Struct({
  targetProjectSlug: Schema.String,
  targetLabel: Schema.String,
  milestoneKey: Schema.optional(Schema.String),
  reason: Schema.String
})
export const PublicProjectMilestoneStatusSchema = Schema.Literals([
  "completed",
  "active",
  "planned"
])
export const PublicProjectMilestoneSchema = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: PublicProjectMilestoneStatusSchema,
  issueNumber: Schema.optional(Schema.Number),
  summary: Schema.String,
  commitSha: Schema.optional(Schema.String),
  deliverables: Schema.optional(Schema.Array(Schema.String)),
  blockedBy: Schema.optional(Schema.Array(Schema.String)),
  needsProject: Schema.optional(Schema.String)
})

export const EnvironmentKindSchema = Schema.Literals(["cloud", "self_hosted"])
export const EnvironmentRepoSchema = Schema.Struct({
  slug: Schema.String,
  ref: Schema.optional(Schema.String),
  dir: Schema.optional(Schema.String)
})

export const McpCredentialKindSchema = Schema.Literals([
  "oauth_token",
  "client_registration",
  "pkce_state",
  "connector"
])
export const BrowserSessionStatusSchema = Schema.Literals([
  "awaiting_signin",
  "active",
  "revoked",
  "expired"
])
export const BrowserStorageModeSchema = Schema.Literals([
  "encrypted_vault",
  "ephemeral",
  "desktop_profile"
])
export const BrowserHostKindSchema = Schema.Literals(["cloud_cdp", "desktop_host"])

// ---- D8 Memory & ATIF Traces ----

export const MemoryScopeSchema = Schema.Literals(["session", "user", "project", "team"])
export const MemoryOpSchema = Schema.Literals(["remember", "revise", "forget"])
export const MemoryReasonSchema = Schema.Literals(["none", "correction", "update", "resolve"])
export const MemorySourceKindSchema = Schema.Literals(["event", "cite"])
export const MemoryFactStateSchema = Schema.Literals([
  "current",
  "conflict",
  "superseded",
  "forgotten"
])
export const AtifTraceSourceSchema = Schema.Literals([
  "antigravity",
  "claude",
  "codex",
  "openagents",
  "opencode",
  "custom"
])
export const AtifTraceStateSchema = Schema.Literals(["ended", "interrupted"])
