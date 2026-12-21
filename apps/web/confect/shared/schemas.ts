import * as Schema from "effect/Schema";
import {
  DesktopHostSwarmEditionSchema,
  DesktopHostSwarmSourceMixSchema,
  DesktopHostSwarmSummarySchema,
  DesktopHostSwarmTorrentRowSchema,
  DesktopHostSwarmTorrentStateSchema,
  MAX_DESKTOP_HOST_SWARM_TORRENTS,
  sanitizeDesktopHostSwarmBasename,
  sanitizeDesktopHostSwarmSummary,
  type DesktopHostSwarmEdition,
  type DesktopHostSwarmSourceMix,
  type DesktopHostSwarmSummary,
  type DesktopHostSwarmTorrentRow,
  type DesktopHostSwarmTorrentState,
} from "./swarmTelemetry";

export {
  DesktopHostSwarmEditionSchema,
  DesktopHostSwarmSourceMixSchema,
  DesktopHostSwarmSummarySchema,
  DesktopHostSwarmTorrentRowSchema,
  DesktopHostSwarmTorrentStateSchema,
  MAX_DESKTOP_HOST_SWARM_TORRENTS,
  sanitizeDesktopHostSwarmBasename,
  sanitizeDesktopHostSwarmSummary,
  type DesktopHostSwarmEdition,
  type DesktopHostSwarmSourceMix,
  type DesktopHostSwarmSummary,
  type DesktopHostSwarmTorrentRow,
  type DesktopHostSwarmTorrentState,
};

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
  timezone: Schema.optional(Schema.String),
});
export type NotificationPreferences = typeof NotificationPreferencesSchema.Type;

// ---- Hard system limits & recovery constants (docs/v1 + Convex G2/G3 guardrails) ----

export const INLINE_PAYLOAD_CAP_BYTES = 128 * 1024; // 128 KiB inline turnEvent / delta cap
export const CHECKPOINT_INLINE_CAP_BYTES = 64 * 1024; // 64 KiB inline git checkpoint cap
export const DESKTOP_STDOUT_INLINE_CAP_BYTES = 256 * 1024; // 256 KiB inline desktop stdout cap
export const CASCADE_DELETE_BATCH_SIZE = 200; // Strictly <= 1,000 docs/tx
export const MAINTENANCE_DELETE_BATCH_SIZE = 500;

// ---- Wire-budget row caps (enforced by TransferBudget.test.ts) ----
export const SIDEBAR_DEFAULT_LIMIT = 200;
export const SIDEBAR_MAX_LIMIT = 500;
export const PROJECT_OVERVIEW_CONVERSATION_SCAN_LIMIT = 400;
export const PROJECT_OVERVIEW_MAX_THREADS = 120;
export const PROJECT_OVERVIEW_MAX_PULL_REQUESTS = 100;
export const PROJECT_OVERVIEW_MAX_LIBRARY_ITEMS = 100;
export const PROJECT_OVERVIEW_MAX_ROUTINES = 60;
export const PROJECT_OVERVIEW_MAX_CONNECTORS = 60;
export const PROJECT_OVERVIEW_MAX_ACTIVITY = 60;
export const PROJECT_OVERVIEW_TURN_SCAN_LIMIT = 200;
export const EVENTS_DEFAULT_PAGE_LIMIT = 500;
export const EVENTS_MAX_PAGE_LIMIT = 1000;
export const STREAM_DELTAS_MAX_ROWS = 1000;

export const CC_TIME_MAX = 9_007_199_254_740_991;

export const TURN_STATE_RUNNING = 1;
export const TURN_STATE_WAITING_APPROVAL = 2;
export const TURN_STATE_COMPLETED = 3;
export const TURN_STATE_FAILED = 4;
export const TURN_STATE_CANCELLED = 5;
export const TURN_STATE_ROLLED_BACK = 6;

export const resolveCompletedTurnState = (
  stopReason?: string | undefined,
): number => {
  const normalized = (stopReason ?? "").trim().toLowerCase();
  if (
    normalized === "error" ||
    normalized === "failed" ||
    normalized === "auth_required" ||
    normalized === "bad_replies" ||
    normalized === "no_capacity" ||
    normalized === "dispatch_failed" ||
    normalized === "usage_limit" ||
    normalized === "timeout"
  ) {
    return TURN_STATE_FAILED;
  }
  if (
    normalized === "cancelled" ||
    normalized === "stopped" ||
    normalized === "interrupted"
  ) {
    return TURN_STATE_CANCELLED;
  }
  return TURN_STATE_COMPLETED;
};

export const DEFAULT_MAX_RESUME_ATTEMPTS = 3;
export const DEFAULT_RESUME_COOLDOWN_MS = 10_000;
export const DEFAULT_RESUME_MAX_AGE_MS = 45 * 60_000;

export const DESKTOP_PRESENCE_TTL_MS = 90_000;
export const DESKTOP_DEFAULT_GRANT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DESKTOP_MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const DESKTOP_DEFAULT_TIMEOUT_MS = 60_000;
export const DESKTOP_MAX_TIMEOUT_MS = 180_000;

export const SYNC_OP_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const REVOKED_SESSION_RETENTION_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const ORPHAN_STREAM_DELTA_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const WEBHOOK_DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const PR_FIX_ITERATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEFAULT_MAX_FIX_ITERATIONS_PER_PR = 3;

export const DEFAULT_ROUTINE_MISFIRE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_ROUTINE_MISFIRE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DEFAULT_ROUTINE_OVERLAP_POLICY = "skip_if_running" as const;
export const DEFAULT_ROUTINE_MAX_RETRIES = 3;
export const MAX_ROUTINE_MAX_RETRIES = 10;
export const ROUTINE_EXECUTION_LEASE_MS = 10 * 60 * 1000; // 10 minutes
export const ROUTINE_RETRY_INITIAL_BACKOFF_MS = 2_000; // 2s -> 4s -> 8s

// ---- Shared Domain Schemas (1:1 parity with src/shared/*) ----

export const ComputeKind = Schema.Literals(["cloud", "local", "sandbox"]);

export const EncryptionTierSchema = Schema.Literals([
  "e2ee_pq",
  "pro_cloud_cmek",
  "pro_tee",
]);
export type EncryptionTier = typeof EncryptionTierSchema.Type;

export const ConversationAccessSchema = Schema.Literals([
  "private",
  "people",
  "team",
]);
export type ConversationAccess = typeof ConversationAccessSchema.Type;

export const AgentDeviceAuthStatusSchema = Schema.Literals([
  "pending",
  "approved",
  "denied",
  "consumed",
  "expired",
  "revoked",
]);
export type AgentDeviceAuthStatus = typeof AgentDeviceAuthStatusSchema.Type;

export const E2eeDeviceStatusSchema = Schema.Literals([
  "pending",
  "active",
  "revoked",
]);
export type E2eeDeviceStatus = typeof E2eeDeviceStatusSchema.Type;

export const E2eeBundleTargetKindSchema = Schema.Literals([
  "device",
  "passkey_prf",
  "recovery_kit",
]);
export type E2eeBundleTargetKind = typeof E2eeBundleTargetKindSchema.Type;
export type ComputeKind = typeof ComputeKind.Type;

export const CloudEventKind = Schema.Literals([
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
  "unknown",
]);
export type CloudEventKind = typeof CloudEventKind.Type;

export const ApprovalStatusKind = Schema.Literals([
  "",
  "requested",
  "approved",
  "denied",
  "steered",
]);
export type ApprovalStatusKind = typeof ApprovalStatusKind.Type;

export const StreamDeltaKind = Schema.Literals([
  "text_delta",
  "thinking_delta",
]);
export type StreamDeltaKind = typeof StreamDeltaKind.Type;

export const CloudUsageSchema = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  reasoning: Schema.Number,
  ttftMs: Schema.optional(Schema.Number),
  decodeMs: Schema.optional(Schema.Number),
  costUsdMicros: Schema.optional(Schema.Number),
});
export type CloudUsage = typeof CloudUsageSchema.Type;

export const ActivityLogDisplayModeSchema = Schema.Literals([
  "show_all",
  "hide_successful",
  "hide_all",
  "zen",
]);
export type ActivityLogDisplayMode = typeof ActivityLogDisplayModeSchema.Type;

export const AUTO_SETTLE_DEFAULT_INACTIVE_DAYS = 7;

export const AccountPreferencesSchema = Schema.Struct({
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String),
  theme: Schema.optional(Schema.String),
  notifications: Schema.optional(NotificationPreferencesSchema),
  activityLogMode: Schema.optional(ActivityLogDisplayModeSchema),
  autoSettleInactiveDays: Schema.optional(Schema.Number),
  keybindings: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type AccountPreferences = typeof AccountPreferencesSchema.Type;

export const DurableTurnRepoSpecSchema = Schema.Struct({
  slug: Schema.String,
  ref: Schema.optional(Schema.String),
  dir: Schema.optional(Schema.String),
});
export type DurableTurnRepoSpec = typeof DurableTurnRepoSpecSchema.Type;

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
  callbackUrl: Schema.optional(Schema.String),
});
export type DurableTurnRequest = typeof DurableTurnRequestSchema.Type;

export const RepoUntrackedFileSchema = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});
export type RepoUntrackedFile = typeof RepoUntrackedFileSchema.Type;

export const RepoWorkspaceCheckpointSchema = Schema.Struct({
  dir: Schema.String,
  branch: Schema.String,
  headSha: Schema.String,
  patch: Schema.String,
  untrackedFiles: Schema.Array(RepoUntrackedFileSchema),
  truncated: Schema.optional(Schema.Boolean),
});
export type RepoWorkspaceCheckpoint = typeof RepoWorkspaceCheckpointSchema.Type;

export const WorkspaceCheckpointSchema = Schema.Struct({
  version: Schema.Literal(1),
  capturedAtMs: Schema.Number,
  reason: Schema.Literals(["periodic", "shutdown", "pre_exit"]),
  repos: Schema.Array(RepoWorkspaceCheckpointSchema),
});
export type WorkspaceCheckpoint = typeof WorkspaceCheckpointSchema.Type;

export const TurnGitCheckpointRepoSchema = Schema.Struct({
  dir: Schema.String,
  ref: Schema.String,
  commitSha: Schema.String,
  headSha: Schema.String,
  branch: Schema.String,
  baselineRef: Schema.optional(Schema.String),
  fileCount: Schema.optional(Schema.Number),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
});
export type TurnGitCheckpointRepo = typeof TurnGitCheckpointRepoSchema.Type;

export const TurnGitCheckpointSchema = Schema.Struct({
  ref: Schema.String,
  baselineRef: Schema.optional(Schema.String),
  capturedAtMs: Schema.Number,
  status: Schema.Literals(["ready", "missing", "stale", "error"]),
  source: Schema.Literals(["local", "cloud_sandbox", "desktop_host"]),
  repos: Schema.Array(TurnGitCheckpointRepoSchema),
  error: Schema.optional(Schema.String),
});
export type TurnGitCheckpoint = typeof TurnGitCheckpointSchema.Type;

export const TurnCheckpointSnapshotSchema = Schema.Struct({
  resumeAttempts: Schema.Number,
  lastResumeAtMs: Schema.optional(Schema.Number),
  lastResumeReason: Schema.optional(Schema.String),
  workspace: Schema.optional(WorkspaceCheckpointSchema),
  gitCheckpoint: Schema.optional(TurnGitCheckpointSchema),
});
export type TurnCheckpointSnapshot = typeof TurnCheckpointSnapshotSchema.Type;

export const EnvironmentRepoSchema = Schema.Struct({
  slug: Schema.String,
  ref: Schema.optional(Schema.String),
  dir: Schema.optional(Schema.String),
});
export type EnvironmentRepo = typeof EnvironmentRepoSchema.Type;

export const DesktopHostRightSchema = Schema.Literals([
  "observe",
  "consult_read",
  "operate",
  "terminal",
]);
export type DesktopHostRight = typeof DesktopHostRightSchema.Type;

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
  "draining",
]);
export type DesktopRefusalCode = typeof DesktopRefusalCodeSchema.Type;

export const DesktopHostDrainStateSchema = Schema.Literals([
  "active",
  "draining",
  "drained",
]);
export type DesktopHostDrainState = typeof DesktopHostDrainStateSchema.Type;

export const DesktopHostUpdateStatusSchema = Schema.Literals([
  "idle",
  "staged",
  "draining",
  "pending_health",
  "rolled_back",
]);
export type DesktopHostUpdateStatus = typeof DesktopHostUpdateStatusSchema.Type;

export const DesktopExecOpKindSchema = Schema.Literals([
  "start_exec",
  "poll_exec",
  "stream_exec",
  "kill_exec",
]);
export type DesktopExecOpKind = typeof DesktopExecOpKindSchema.Type;

export const DesktopHostControlActionSchema = Schema.Literals([
  "drain",
  "resume",
  "upgrade_now",
  "rollback",
  "restart_daemon",
  "fetch_logs",
]);
export type DesktopHostControlAction =
  typeof DesktopHostControlActionSchema.Type;

export const DesktopHostControlStatusSchema = Schema.Literals([
  "queued",
  "dispatched",
  "completed",
  "failed",
]);
export type DesktopHostControlStatus =
  typeof DesktopHostControlStatusSchema.Type;

export const DESKTOP_CONTROL_LOGS_MAX_BYTES = 64 * 1024;

export const DesktopExecStatusSchema = Schema.Literals([
  "pending",
  "claimed",
  "completed",
  "failed",
  "refused",
  "timeout",
]);
export type DesktopExecStatus = typeof DesktopExecStatusSchema.Type;

// ---- Pure Deterministic Validation & Crypto Helpers (V8 isolate safe) ----

const textEncoder = new TextEncoder();

export const utf8ByteLength = (value: string): number =>
  textEncoder.encode(value).byteLength;

/**
 * Enforces OpenAgents compute/cost provenance invariant:
 * costMsat must be a finite non-negative integer, and `local` compute MUST strictly carry `costMsat === 0`.
 */
export const isComputeCostValid = (
  compute: ComputeKind,
  costMsat: number,
): boolean => {
  if (!Number.isInteger(costMsat) || costMsat < 0 || costMsat > CC_TIME_MAX) {
    return false;
  }
  if (compute === "local") {
    return costMsat === 0;
  }
  return compute === "cloud" || compute === "sandbox";
};

export const isRepoSlugValid = (repo: string): boolean => {
  if (repo.length < 3 || repo.length > 128) return false;
  const slash = repo.indexOf("/");
  if (
    slash < 1 ||
    slash >= repo.length - 1 ||
    repo.indexOf("/", slash + 1) !== -1
  ) {
    return false;
  }
  const owner = repo.slice(0, slash);
  const name = repo.slice(slash + 1);
  if (owner.startsWith(".") || name.startsWith(".")) return false;
  const seg = /^[a-zA-Z0-9._-]+$/;
  return seg.test(owner) && seg.test(name);
};

export const isGitRefValid = (ref: string): boolean => {
  if (ref.length === 0) return true;
  if (
    ref.length > 128 ||
    ref.startsWith("-") ||
    ref.startsWith("/") ||
    ref.endsWith("/")
  ) {
    return false;
  }
  if (ref.includes("..")) return false;
  return /^[a-zA-Z0-9._/-]+$/.test(ref);
};

export const repoDirName = (repo: EnvironmentRepo): string => {
  const candidate = (repo.dir ?? "").trim();
  if (
    candidate.length > 0 &&
    /^[a-zA-Z0-9._-]{1,64}$/.test(candidate) &&
    !candidate.startsWith(".")
  ) {
    return candidate;
  }
  const slash = repo.slug.indexOf("/");
  const tail = slash >= 0 ? repo.slug.slice(slash + 1) : repo.slug;
  const cleaned = tail.replace(/[^a-zA-Z0-9._-]/g, "_");
  return cleaned.length > 0 && !cleaned.startsWith(".") ? cleaned : "repo";
};

export const isValidHostId = (raw: string): boolean =>
  /^[a-zA-Z0-9._-]{6,128}$/.test(raw.trim());

export const normalizePosixPath = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    !trimmed.startsWith("/")
  ) {
    return null;
  }
  const parts: Array<string> = [];
  for (const seg of trimmed.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return "/" + parts.join("/");
};

export const normalizeWorkspaceRoots = (
  roots: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const r of roots) {
    const norm = normalizePosixPath(r);
    if (norm && norm !== "/" && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
    if (out.length >= 16) break;
  }
  return out;
};

export const isPathWithinWorkspaceRoots = (
  targetPath: string,
  workspaceRoots: ReadonlyArray<string>,
): boolean => {
  const normTarget = normalizePosixPath(targetPath);
  if (!normTarget || normTarget === "/") return false;
  for (const rawRoot of workspaceRoots) {
    const normRoot = normalizePosixPath(rawRoot);
    if (!normRoot || normRoot === "/") continue;
    if (normTarget === normRoot || normTarget.startsWith(`${normRoot}/`)) {
      return true;
    }
  }
  return false;
};

/**
 * Pure synchronous deterministic SHA-256 hex digest (FIPS 180-4).
 * Zero Node/WebCrypto dependency — safe inside Convex V8 deterministic queries & mutations.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export const sha256Hex = (input: string): string => {
  const bytes = textEncoder.encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^
        ((w2 >>> 19) | (w2 << 13)) ^
        (w2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
};

// ---- Teams & Projects Schemas (ported from v4 & v5 into Confect v1) ----

export const TEAM_INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export const TeamDocAccessSchema = Schema.Literals(["team", "people"]);
export type TeamDocAccess = typeof TeamDocAccessSchema.Type;

export const TeamRoleSchema = Schema.Literals([
  "owner",
  "admin",
  "member",
  "viewer",
]);
export type TeamRole = typeof TeamRoleSchema.Type;

export const AccountPlanSchema = Schema.Literals([
  "local",
  "pro",
  "enterprise",
]);
export type AccountPlan = typeof AccountPlanSchema.Type;

export const OfflineSyncPreferenceSchema = Schema.Literals([
  "local_only",
  "selective",
  "all",
]);
export type OfflineSyncPreference = typeof OfflineSyncPreferenceSchema.Type;

export const TeamPlanSchema = Schema.Literals([
  "personal",
  "free",
  "pro",
  "enterprise",
]);
export type TeamPlan = typeof TeamPlanSchema.Type;

export const TeamStatusSchema = Schema.Literals(["active", "archived"]);
export type TeamStatus = typeof TeamStatusSchema.Type;

export const TeamVisibilitySchema = Schema.Literals(["private", "public"]);
export type TeamVisibility = typeof TeamVisibilitySchema.Type;

export const PublicLinkSchema = Schema.Struct({
  label: Schema.String,
  url: Schema.String,
});
export type PublicLink = typeof PublicLinkSchema.Type;

export const CrossRepoIssueRefSchema = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  milestoneKey: Schema.optional(Schema.String),
});
export type CrossRepoIssueRef = typeof CrossRepoIssueRefSchema.Type;

export const ProjectIssueQuerySchema = Schema.Struct({
  repo: Schema.String,
  trackingIssueNumber: Schema.optional(Schema.Number),
  labels: Schema.optional(Schema.Array(Schema.String)),
  issueNumbers: Schema.optional(Schema.Array(Schema.Number)),
  crossRepoIssues: Schema.optional(Schema.Array(CrossRepoIssueRefSchema)),
});
export type ProjectIssueQuery = typeof ProjectIssueQuerySchema.Type;

export const PublicProjectGitHubMilestoneSchema = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
});
export type PublicProjectGitHubMilestone =
  typeof PublicProjectGitHubMilestoneSchema.Type;

export const PublicProjectTelemetryStatSchema = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  detail: Schema.String,
  tone: Schema.Literals(["accent", "success", "warning", "neutral"]),
});
export type PublicProjectTelemetryStat =
  typeof PublicProjectTelemetryStatSchema.Type;

export const ProjectDependencySchema = Schema.Struct({
  targetProjectSlug: Schema.String,
  targetLabel: Schema.String,
  milestoneKey: Schema.optional(Schema.String),
  reason: Schema.String,
});
export type ProjectDependency = typeof ProjectDependencySchema.Type;

export const PublicProjectMilestoneStatusSchema = Schema.Literals([
  "completed",
  "active",
  "planned",
]);
export type PublicProjectMilestoneStatus =
  typeof PublicProjectMilestoneStatusSchema.Type;

export const PublicProjectMilestoneSchema = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: PublicProjectMilestoneStatusSchema,
  issueNumber: Schema.optional(Schema.Number),
  summary: Schema.String,
  commitSha: Schema.optional(Schema.String),
  deliverables: Schema.optional(Schema.Array(Schema.String)),
  blockedBy: Schema.optional(Schema.Array(Schema.String)),
  needsProject: Schema.optional(Schema.String),
});
export type PublicProjectMilestone = typeof PublicProjectMilestoneSchema.Type;

export const TeamInvitationStatusSchema = Schema.Literals([
  "pending",
  "accepted",
  "revoked",
  "expired",
]);
export type TeamInvitationStatus = typeof TeamInvitationStatusSchema.Type;

export const ProjectVisibilitySchema = Schema.Literals([
  "private",
  "team",
  "public",
]);
export type ProjectVisibility = typeof ProjectVisibilitySchema.Type;

export const ProjectActivityActionSchema = Schema.Literals([
  "created",
  "updated",
  "archived",
  "unarchived",
  "member_added",
  "member_removed",
  "role_changed",
  "thread_spawned",
  "pr_opened",
  "pr_merged",
  "artifact_created",
  "routine_created",
  "routine_triggered",
  "routine_skipped",
  "routine_recovered",
  "routine_dead_letter",
  "memory_updated",
  "connector_updated",
]);
export type ProjectActivityAction = typeof ProjectActivityActionSchema.Type;

export const RoutineOverlapPolicySchema = Schema.Literals([
  "skip_if_running",
  "queue",
  "cancel_previous",
]);
export type RoutineOverlapPolicy = typeof RoutineOverlapPolicySchema.Type;

export const RoutineRunStateSchema = Schema.Literals([
  "scheduled",
  "queued",
  "running",
  "verifying",
  "succeeded",
  "failed",
  "skipped_overlap",
  "skipped_misfire",
  "dead_letter",
]);
export type RoutineRunState = typeof RoutineRunStateSchema.Type;

export const EffortLevelSchema = Schema.Literals(["low", "medium", "high", "max"]);
export type EffortLevel = typeof EffortLevelSchema.Type;

export const ThreadRoleSchema = Schema.Literals([
  "standalone",
  "project_coordinator",
  "project_thread",
]);
export type ThreadRole = typeof ThreadRoleSchema.Type;

export const ThreadTriageStateSchema = Schema.Literals([
  "waiting_on_user",
  "ready_for_review",
  "working",
  "idle",
  "resolved",
]);
export type ThreadTriageState = typeof ThreadTriageStateSchema.Type;

export const ThreadExecutionTargetSchema = Schema.Literals(["cloud", "desktop"]);
export type ThreadExecutionTarget = typeof ThreadExecutionTargetSchema.Type;

export const ProjectDefaultExecutionTargetSchema = Schema.Literals([
  "auto",
  "cloud",
  "desktop",
]);
export type ProjectDefaultExecutionTarget =
  typeof ProjectDefaultExecutionTargetSchema.Type;

export const ProviderHarnessSchema = Schema.Literals([
  "oa-worker",
  "claude-code",
  "codex-app-server",
  "gemini-acp",
  "antigravity-acp",
  "acp",
]);
export type ProviderHarness = typeof ProviderHarnessSchema.Type;

export const ProjectHarnessSettingSchema = Schema.Literals([
  "auto",
  "oa-worker",
  "claude-code",
  "codex-app-server",
  "gemini-acp",
  "antigravity-acp",
  "acp",
]);
export type ProjectHarnessSetting = typeof ProjectHarnessSettingSchema.Type;

export const ProviderPermissionModeSchema = Schema.Literals([
  "default",
  "auto-accept-edits",
  "plan",
  "auto",
  "bypass",
]);
export type ProviderPermissionMode = typeof ProviderPermissionModeSchema.Type;

export const ProviderCapabilitiesSchema = Schema.Struct({
  nativeFork: Schema.Boolean,
  nativeRollback: Schema.Boolean,
  midTurnSteer: Schema.Boolean,
  planCard: Schema.Boolean,
  permissionModes: Schema.Array(ProviderPermissionModeSchema),
  supportsCloud: Schema.Boolean,
  supportsLocal: Schema.Boolean,
});
export type ProviderCapabilities = typeof ProviderCapabilitiesSchema.Type;

export const PullRequestStatusSchema = Schema.Literals([
  "draft",
  "open",
  "approved",
  "merged",
  "closed",
]);
export type PullRequestStatus = typeof PullRequestStatusSchema.Type;

export const LibraryItemKindSchema = Schema.Literals(["upload", "artifact"]);
export type LibraryItemKind = typeof LibraryItemKindSchema.Type;

export const LibraryCommentSchema = Schema.Struct({
  id: Schema.String,
  authorLabel: Schema.String,
  text: Schema.String,
  createdAtMs: Schema.Number,
});
export type LibraryComment = typeof LibraryCommentSchema.Type;

export const BillingAddressSchema = Schema.Struct({
  line1: Schema.String,
  line2: Schema.optional(Schema.String),
  city: Schema.String,
  state: Schema.optional(Schema.String),
  postalCode: Schema.String,
  country: Schema.String,
});
export type BillingAddress = typeof BillingAddressSchema.Type;

export const TeamSettingsSchema = Schema.Struct({
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String),
  allowGuestAccess: Schema.optional(Schema.Boolean),
  billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
  billingAddress: Schema.optional(Schema.NullOr(BillingAddressSchema)),
  monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  stripeCustomerId: Schema.optional(Schema.String),
  zdrPreferred: Schema.optional(Schema.Boolean),
});
export type TeamSettings = typeof TeamSettingsSchema.Type;

export const canManageTeamRole = (role: TeamRole): boolean =>
  role === "owner" || role === "admin";

export const canWriteTeamRole = (role: TeamRole): boolean =>
  role === "owner" || role === "admin" || role === "member";

export const normalizeEmail = (email: string): string =>
  email.trim().toLowerCase();

export const isEmailValid = (email: string): boolean => {
  const norm = normalizeEmail(email);
  return norm.length >= 3 && norm.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(norm);
};

export const slugifyName = (name: string, fallbackPrefix = "item"): string => {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base.length > 0 ? base : fallbackPrefix;
};

const isFleetDrainState = (raw: string): raw is DesktopHostDrainState =>
  raw === "active" || raw === "draining" || raw === "drained";

const isFleetUpdateStatus = (raw: string): raw is DesktopHostUpdateStatus =>
  raw === "idle" ||
  raw === "staged" ||
  raw === "draining" ||
  raw === "pending_health" ||
  raw === "rolled_back";

export const redactFleetSecrets = (input: string): string => {
  if (!input || input.length === 0) return input;
  let out = input;
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
    "[REDACTED_PEM_KEY]",
  );
  out = out.replace(/(authorization\s*:\s*)[^\r\n",}]+/gi, "$1[REDACTED]");
  out = out.replace(/((?:set-)?cookie\s*:\s*)[^\r\n",}]+/gi, "$1[REDACTED]");
  out = out.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, "$1[REDACTED]");
  out = out.replace(
    /(?<![A-Za-z0-9_])(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|xox[baprs]-|nsec1|oa_sess_)[A-Za-z0-9._~+/=-]{6,}/gi,
    "[REDACTED]",
  );
  out = out.replace(/(?<![A-Za-z0-9_])pfct_[A-Za-z0-9._~+=-]{4,}/gi, "[REDACTED]");
  out = out.replace(/(:6970\/)[^\s/?#"']+(\/announce)/gi, "$1[REDACTED]$2");
  out = out.replace(
    /(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g,
    "[REDACTED]",
  );
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret|password|cookie))\s*=\s*)[^\s&"';\r\n]+/gi,
    "$1[REDACTED]",
  );
  out = out.replace(
    /("(?:token|secret|apiKey|api_key|password|cookie|authorization|accessToken|refreshToken)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3",
  );
  return out;
};

export interface FleetTelemetryPatchInput {
  readonly capabilities?: ReadonlyArray<string> | undefined;
  readonly daemonVersion?: string | undefined;
  readonly workerVersion?: string | undefined;
  readonly stagedVersion?: string | undefined;
  readonly drainState?: DesktopHostDrainState | undefined;
  readonly diskFreeGb?: number | undefined;
  readonly uptimeMs?: number | undefined;
  readonly lastCrashSummary?: string | undefined;
  readonly updateStatus?: DesktopHostUpdateStatus | undefined;
  readonly activeRuns?: number | undefined;
  readonly maxRuns?: number | undefined;
  readonly swarmSummary?: DesktopHostSwarmSummary | undefined;
}

export interface FleetTelemetryPatch {
  readonly daemonVersion?: string;
  readonly workerVersion?: string;
  readonly stagedVersion?: string;
  readonly drainState?: DesktopHostDrainState;
  readonly diskFreeGb?: number;
  readonly uptimeMs?: number;
  readonly lastCrashSummary?: string;
  readonly updateStatus?: DesktopHostUpdateStatus;
  readonly activeRuns?: number;
  readonly maxRuns?: number;
  readonly swarmSummary?: DesktopHostSwarmSummary;
}

export const resolveFleetTelemetryPatch = (
  input: FleetTelemetryPatchInput,
): FleetTelemetryPatch => {
  let fbDaemon: string | undefined;
  let fbWorker: string | undefined;
  let fbStaged: string | undefined;
  let fbDrain: DesktopHostDrainState | undefined;
  let fbDiskFreeGb: number | undefined;
  let fbUptimeMs: number | undefined;
  let fbUpdateStatus: DesktopHostUpdateStatus | undefined;
  let fbActiveRuns: number | undefined;
  let fbMaxRuns: number | undefined;

  for (const raw of input.capabilities ?? []) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim();
    if (tag.startsWith("fleet:v1:")) {
      const body = tag.slice("fleet:v1:".length);
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const k = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (k === "daemon" && val.length > 0) fbDaemon = val;
        else if (k === "worker" && val.length > 0) fbWorker = val;
        else if (k === "staged" && val.length > 0) fbStaged = val;
        else if (k === "drain" && isFleetDrainState(val)) fbDrain = val;
        else if (k === "updateStatus" && isFleetUpdateStatus(val))
          fbUpdateStatus = val;
        else if (k === "diskFreeGb" && val.length > 0) {
          const n = Number(val);
          if (Number.isFinite(n) && n >= 0) fbDiskFreeGb = n;
        } else if (k === "uptimeMs" && val.length > 0) {
          const n = Number(val);
          if (Number.isFinite(n) && n >= 0) fbUptimeMs = Math.floor(n);
        }
      }
    } else if (tag.startsWith("sys:v1:")) {
      const body = tag.slice("sys:v1:".length);
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const k = pair.slice(0, eq).trim();
        const n = Number(pair.slice(eq + 1).trim());
        if (!Number.isFinite(n)) continue;
        if (k === "activeRuns" && n >= 0) fbActiveRuns = Math.floor(n);
        else if (k === "maxRuns" && n >= 1) fbMaxRuns = Math.floor(n);
      }
    }
  }

  const daemonVersion =
    input.daemonVersion !== undefined
      ? input.daemonVersion.trim().slice(0, 64)
      : fbDaemon !== undefined
        ? fbDaemon.slice(0, 64)
        : undefined;
  const workerVersion =
    input.workerVersion !== undefined
      ? input.workerVersion.trim().slice(0, 64)
      : fbWorker !== undefined
        ? fbWorker.slice(0, 64)
        : undefined;
  const stagedVersion =
    input.stagedVersion !== undefined
      ? input.stagedVersion.trim().slice(0, 64)
      : fbStaged !== undefined
        ? fbStaged.slice(0, 64)
        : undefined;
  const drainState =
    input.drainState !== undefined ? input.drainState : fbDrain;
  const diskFreeGb =
    input.diskFreeGb !== undefined &&
    Number.isFinite(input.diskFreeGb) &&
    input.diskFreeGb >= 0
      ? input.diskFreeGb
      : fbDiskFreeGb;
  const uptimeMs =
    input.uptimeMs !== undefined &&
    Number.isFinite(input.uptimeMs) &&
    input.uptimeMs >= 0
      ? Math.floor(input.uptimeMs)
      : fbUptimeMs;
  const lastCrashSummary =
    input.lastCrashSummary !== undefined
      ? redactFleetSecrets(input.lastCrashSummary.trim()).slice(0, 2048)
      : undefined;
  const updateStatus =
    input.updateStatus !== undefined ? input.updateStatus : fbUpdateStatus;
  const activeRuns =
    input.activeRuns !== undefined &&
    Number.isFinite(input.activeRuns) &&
    input.activeRuns >= 0
      ? Math.floor(input.activeRuns)
      : fbActiveRuns;
  const maxRuns =
    input.maxRuns !== undefined &&
    Number.isFinite(input.maxRuns) &&
    input.maxRuns >= 1
      ? Math.floor(input.maxRuns)
      : fbMaxRuns;

  const swarmSummary = sanitizeDesktopHostSwarmSummary(input.swarmSummary);

  return {
    ...(daemonVersion !== undefined ? { daemonVersion } : {}),
    ...(workerVersion !== undefined ? { workerVersion } : {}),
    ...(stagedVersion !== undefined ? { stagedVersion } : {}),
    ...(drainState !== undefined ? { drainState } : {}),
    ...(diskFreeGb !== undefined ? { diskFreeGb } : {}),
    ...(uptimeMs !== undefined ? { uptimeMs } : {}),
    ...(lastCrashSummary !== undefined ? { lastCrashSummary } : {}),
    ...(updateStatus !== undefined ? { updateStatus } : {}),
    ...(activeRuns !== undefined ? { activeRuns } : {}),
    ...(maxRuns !== undefined ? { maxRuns } : {}),
    ...(swarmSummary !== undefined ? { swarmSummary } : {}),
  };
};

// ---- Connected Provider Accounts Vault Schemas (#27 / WP-1.1) ----

export const ProviderKindSchema = Schema.Literals([
  "anthropic",
  "openai",
  "google",
  "openagents",
]);
export type ProviderKind = typeof ProviderKindSchema.Type;

export const ProviderAuthKindSchema = Schema.Literals([
  "oauth_subscription",
  "api_key",
  "setup_token",
  "vertex_adc",
  "local_cli_discovered",
  "managed_credits",
]);
export type ProviderAuthKind = typeof ProviderAuthKindSchema.Type;

export const ProviderBackendSchema = Schema.Literals([
  "first_party",
  "bedrock",
  "vertex",
]);
export type ProviderBackend = typeof ProviderBackendSchema.Type;

export const ProviderExecutionScopeSchema = Schema.Literals([
  "cloud_and_local",
  "local_only",
  "cloud_only",
]);
export type ProviderExecutionScope = typeof ProviderExecutionScopeSchema.Type;

export const ProviderAccountStatusSchema = Schema.Literals([
  "connected",
  "needs_reauth",
  "rate_limited",
  "error",
  "disconnected",
]);
export type ProviderAccountStatus = typeof ProviderAccountStatusSchema.Type;

export const ProviderModelInfoSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  supportsEffort: Schema.Boolean,
  supportsPlan: Schema.Boolean,
  supportsVision: Schema.Boolean,
  contextWindow: Schema.Number,
});
export type ProviderModelInfo = typeof ProviderModelInfoSchema.Type;

export const LocalDiscoveredProviderAccountInputSchema = Schema.Struct({
  providerAccountId: Schema.String,
  provider: Schema.Literals(["anthropic", "openai", "google"]),
  label: Schema.String,
  identitySummary: Schema.String,
  availableModels: Schema.Array(ProviderModelInfoSchema),
  status: Schema.optional(ProviderAccountStatusSchema),
  statusDetail: Schema.optional(Schema.String),
});
export type LocalDiscoveredProviderAccountInput =
  typeof LocalDiscoveredProviderAccountInputSchema.Type;

export const MANAGED_PROVIDER_ACCOUNT_ID = "managed_openagents_default";
export const PENDING_OAUTH_SECRET_PREFIX = "oauth_pending:";
export const DEFAULT_REFRESH_LOCK_TTL_MS = 25_000;
export const MAX_REFRESH_LOCK_TTL_MS = 120_000;

const SAFE_PROVIDER_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,96}$/;
const SECRET_PROVIDER_MODEL_ID_RE =
  /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-|live-|test-|svcacct-|or-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{6,}|oa_sess_[A-Za-z0-9_-]{6,}|nsec1[A-Za-z0-9]{6,}|eyJ[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_|xox[baprs]-|\bbearer\b)/i;

export const sanitizeProviderModels = (
  models: ReadonlyArray<ProviderModelInfo>,
  maxCount = 32,
): Array<ProviderModelInfo> => {
  const out: Array<ProviderModelInfo> = [];
  const seen = new Set<string>();
  for (const m of models) {
    const rawId = m.id.replace(/[\r\n\0]+/g, " ").trim();
    if (!rawId) continue;
    const scrubbedId = redactFleetSecrets(rawId).slice(0, 96);
    if (
      !scrubbedId ||
      scrubbedId !== rawId ||
      !SAFE_PROVIDER_MODEL_ID_RE.test(scrubbedId) ||
      SECRET_PROVIDER_MODEL_ID_RE.test(scrubbedId) ||
      seen.has(scrubbedId)
    ) {
      continue;
    }
    seen.add(scrubbedId);
    const rawLabel = m.label.replace(/[\r\n\0]+/g, " ").trim();
    const scrubbedLabel = redactFleetSecrets(rawLabel).slice(0, 96);
    const cleanLabel =
      scrubbedLabel.length > 0 &&
      !scrubbedLabel.includes("[REDACTED") &&
      !SECRET_PROVIDER_MODEL_ID_RE.test(scrubbedLabel)
        ? scrubbedLabel
        : scrubbedId;
    const contextWindow =
      Number.isFinite(m.contextWindow) && m.contextWindow > 0
        ? Math.floor(m.contextWindow)
        : 200_000;
    out.push({
      id: scrubbedId,
      label: cleanLabel,
      supportsEffort: Boolean(m.supportsEffort),
      supportsPlan: Boolean(m.supportsPlan),
      supportsVision: Boolean(m.supportsVision),
      contextWindow,
    });
    if (out.length >= maxCount) break;
  }
  return out;
};

// ---- Durable Multi-Provider Workflows Schemas (#36 / WP-4.2) ----

export const WorkflowRunStatusSchema = Schema.Literals([
  "running",
  "waiting",
  "queued",
  "paused",
  "completed",
  "stopped",
  "skipped",
  "cancelled",
]);
export type WorkflowRunStatus = typeof WorkflowRunStatusSchema.Type;

export const WorkflowSignalStatusSchema = Schema.Literals([
  "buffered",
  "delivered",
  "expired",
]);
export type WorkflowSignalStatus = typeof WorkflowSignalStatusSchema.Type;

// ---- Pluggable AgentRuntime Registry Schemas (#44 / ACP-3) ----

export const AgentRuntimeKindSchema = Schema.Literals([
  "native",
  "acp_registry",
  "acp_local",
  "acp_remote",
  "remote_api",
  "remote_ws",
  "openai_compat",
  "a2a",
]);
export type AgentRuntimeKind = typeof AgentRuntimeKindSchema.Type;

export const AgentRuntimeHostScopeSchema = Schema.Literals([
  "cloud",
  "desktop",
  "remote",
]);
export type AgentRuntimeHostScope = typeof AgentRuntimeHostScopeSchema.Type;

export const AgentRuntimeStatusSchema = Schema.Literals([
  "connected",
  "installing",
  "auth_required",
  "degraded",
  "offline",
  "disabled",
]);
export type AgentRuntimeStatus = typeof AgentRuntimeStatusSchema.Type;

export const AcpDistributionKindSchema = Schema.Literals([
  "binary",
  "npx",
  "uvx",
]);
export type AcpDistributionKind = typeof AcpDistributionKindSchema.Type;

export const AcpReleaseChannelSchema = Schema.Literals(["stable", "preview"]);
export type AcpReleaseChannel = typeof AcpReleaseChannelSchema.Type;

const RuntimeStringRecordSchema = Schema.Record(Schema.String, Schema.String);

export const AgentRuntimeTransportConfigSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("acp_stdio"),
    command: Schema.String,
    args: Schema.Array(Schema.String),
    cwd: Schema.optional(Schema.String),
    env: Schema.optional(RuntimeStringRecordSchema),
    envSecretKeys: Schema.optional(Schema.Array(Schema.String)),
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
    profile: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("acp_http"),
    endpointUrl: Schema.String,
    headers: Schema.optional(RuntimeStringRecordSchema),
    authSecretRef: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("acp_ws"),
    endpointUrl: Schema.String,
    headers: Schema.optional(RuntimeStringRecordSchema),
    authSecretRef: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("remote_api"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("remote_ws"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("openai_compat"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("a2a"),
    baseUrl: Schema.String,
    model: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    webhookEnabled: Schema.optional(Schema.Boolean),
    extraHeaders: Schema.optional(RuntimeStringRecordSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("native"),
    provider: ProviderKindSchema,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(Schema.String),
  }),
]);
export type AgentRuntimeTransportConfig =
  typeof AgentRuntimeTransportConfigSchema.Type;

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
  hasDiffs: Schema.Boolean,
});
export type AgentRuntimeCapabilities =
  typeof AgentRuntimeCapabilitiesSchema.Type;

export const EnvironmentKindSchema = Schema.Literals(["cloud", "self_hosted"]);
export type EnvironmentKind = typeof EnvironmentKindSchema.Type;




