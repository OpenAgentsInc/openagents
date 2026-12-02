/**
 * Standalone Linux Sandbox Bridge server for `openagents.com`.
 *
 * Runs inside an isolated Linux container (GCP Cloud Run, GCE, Fly Machine, or Docker)
 * alongside compiled Linux `oa-worker` + `gitguard` + warm pre-baked repo cache.
 *
 * Exposes an authenticated HTTP + NDJSON control plane consumed by `WorkerBackend.makeRemote`:
 *   GET  /health
 *   GET  /sessions/:id/stream   (NDJSON mcworker-wire frames)
 *   POST /sessions/:id/prepare  (optional eager repo hydration)
 *   POST /sessions/:id/turn     (hydrates environment repos, broadcasts user turn, sends MWW_TASK)
 *   POST /sessions/:id/approve  (MWW_ANSWER)
 *   POST /sessions/:id/steer    (MWW_STEER)
 *   POST /sessions/:id/stop     (MWW_STOP / MWW_INTERRUPT)
 *
 * Environment:
 *   PORT / OA_SANDBOX_BRIDGE_PORT (default 8787)
 *   OA_SANDBOX_BRIDGE_HOST        (default 0.0.0.0)
 *   OA_SANDBOX_BRIDGE_TOKEN       (required in production; x-oa-sandbox-token or Bearer)
 *   OA_WORKER_BIN                 (default /usr/local/bin/oa-worker)
 *   OA_SANDBOX_WORKSPACE          (default /workspace)
 *   OA_SANDBOX_REPO_CACHE         (default /workspace-cache)
 *   OA_DEFAULT_REPOS              (default OpenAgentsInc/openagents,OpenAgentsInc/openagents.com)
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  captureGitCheckpointAtRoot,
  handleSandboxWorkspaceRequest,
  rejectRawSessionPathIfInvalid,
  runWithWorkspaceExecContext
} from "./workspace.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPath,
  chownSessionTree,
  SessionIsolationManager,
  SessionTenantConflictError,
  type SessionIsolationContext
} from "./session-isolation.ts"
import { handleSandboxHandoffRequest } from "./handoff.ts"
import {
  handleSandboxPtyRequest,
  HostPtyManager
} from "./pty-manager.ts"
import {
  createPreviewManager,
  handleSandboxPreviewRequest
} from "./preview-manager.ts"
import {
  CHECKPOINT_BASELINE_TURN,
  isValidWorkspaceSessionId
} from "@openagentsinc/shared/workspace-core.ts"
import {
  applySideEffectEventToEntries,
  buildContinuationPrompt,
  buildSideEffectLedger,
  checkSideEffectDuplicate,
  CHECKPOINT_MAX_TOTAL_BYTES,
  CHECKPOINT_MAX_UNTRACKED_FILE_BYTES,
  CHECKPOINT_MAX_UNTRACKED_FILES,
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  createSideEffectIntent,
  createSideEffectReceipt,
  encodeSideEffectIntentForTurnEvent,
  encodeSideEffectReceiptForTurnEvent,
  isMcpToolMutating,
  isSafeRelativeFilePath,
  isSafeRepoDir,
  makeDeterministicToolCallId,
  MAX_AUTO_RESUME_ATTEMPTS,
  parseSideEffectLedger,
  parseWorkspaceCheckpoint,
  reconcileSideEffects,
  summarizeInterruptedTurnEvents,
  type MinimalTurnEvent,
  type RepoUntrackedFile,
  type RepoWorkspaceCheckpoint,
  type SideEffectDuplicateDecision,
  type SideEffectLedgerEntry,
  type SideEffectOutboxEvent,
  type TurnGitCheckpoint,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  decideSandboxBoot,
  type RoutingDesktopHostContext,
  type TurnExecutionRoute
} from "@openagentsinc/shared/sandbox-boot-decision.ts"
import {
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host-telemetry.ts"
import {
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAnswerLine,
  encodeInterruptLine,
  encodePinnedLine,
  encodeSteerLine,
  encodeStopLine,
  encodeTaskLine,
  sanitizeImageAttachments,
  type ImageAttachmentWire
} from "@openagentsinc/shared/wire-encode.ts"
import {
  formatWorkspaceManifest,
  type ConnectedDesktopSummary,
  type HydratedRepoSummary,
  type WorkspaceManifestOptions
} from "@openagentsinc/shared/workspace-manifest.ts"
import {
  parseSandboxLibraryFilesPayload,
  planSandboxLibraryWrites
} from "@openagentsinc/shared/project-library-files.ts"
import {
  canonicalEventToWorkerCompatLines,
  classifyProviderUsageLimit,
  encodeUsageLimitCloudEvent,
  isProviderHarness,
  isProviderPermissionMode,
  prefixModelForOpenRouterLoopback,
  type CanonicalCloudEventInput,
  type ProviderHarness,
  type ProviderPermissionMode
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { buildSanitizedChildEnv, redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import {
  computeCloudTurnCostBreakdown,
  computeInferenceCostMicros,
  isManagedProviderAccountId,
  usdMicrosToCostMsat
} from "@openagentsinc/shared/credits.ts"
import {
  CONVEX_INLINE_EVENT_CAP_BYTES,
  ConvexBridgeError,
  createSandboxConvexClient,
  splitUtf8ByCap,
  type ConvexDesktopHostSummary,
  type ConvexTurnDoc
} from "./convex-client.ts"
import {
  createLoopbackProviderProxy,
  generateProviderProxySecret,
  generateProviderTokenSecret,
  handleLocalGatewayMcpRequest,
  type LocalGatewayOp,
  type ResolvedCredentialEntry,
  type SandboxExecutionCredential,
  type SandboxProviderExecution,
  type SandboxProviderKind
} from "./providers.ts"
import {
  createSandboxDriver,
  type NativeProviderHarness,
  type SandboxDriverHandle
} from "./provider-drivers.ts"

const PORT = Number(process.env["PORT"] ?? process.env["OA_SANDBOX_BRIDGE_PORT"] ?? "8787")
const HOST = process.env["OA_SANDBOX_BRIDGE_HOST"] ?? "0.0.0.0"
const RUNNING_AS_LINUX_ROOT =
  process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0
const PREVIEW_CHROME_UID = RUNNING_AS_LINUX_ROOT
  ? Math.max(1, Number(process.env["OA_PREVIEW_UID"] ?? "1000"))
  : undefined
const PREVIEW_CHROME_GID = RUNNING_AS_LINUX_ROOT
  ? Math.max(1, Number(process.env["OA_PREVIEW_GID"] ?? String(PREVIEW_CHROME_UID ?? 1000)))
  : undefined
const previewManager = createPreviewManager({
  blockedPorts: [PORT],
  source: "cloud_sandbox",
  allowLoopbackOnly: true,
  chromeUid: PREVIEW_CHROME_UID,
  chromeGid: PREVIEW_CHROME_GID
})
const TOKEN = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
const CONVEX_URL = (process.env["CONVEX_URL"] ?? process.env["OA_CONVEX_URL"] ?? "")
  .trim()
  .replace(/\/+$/, "")
const CONVEX_DEPLOY_KEY = (process.env["CONVEX_DEPLOY_KEY"] ?? "").trim()
const convexBridge =
  CONVEX_URL.length > 0 && CONVEX_DEPLOY_KEY.length > 0
    ? createSandboxConvexClient({
        convexUrl: CONVEX_URL,
        adminKey: CONVEX_DEPLOY_KEY
      })
    : null
// Scrub sensitive control-plane secrets from `process.env` immediately after reading
// so no child process or diagnostic dump inside the container can inherit them.
for (const secretKey of [
  "OA_SANDBOX_BRIDGE_TOKEN",
  "CONVEX_DEPLOY_KEY",
  "OA_CONVEX_DEPLOY_KEY",
  "OA_CONVEX_INTERNAL_SECRET",
  "OA_GEMINI_DECISIONS_KEY",
  "OA_WORKOS_API_KEY",
  "WORKOS_API_KEY"
]) {
  delete process.env[secretKey]
}
const RAW_WORKER_BIN = (process.env["OA_WORKER_BIN"] ?? "").trim()
const WORKER_BIN = RAW_WORKER_BIN || "/usr/local/bin/oa-worker"
const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXPLICIT_WORKER_ENGINE = (process.env["OA_SANDBOX_WORKER_ENGINE"] ?? "").trim().toLowerCase()
const CUSTOM_WORKER_BIN_OVERRIDE =
  RAW_WORKER_BIN.length > 0 &&
  RAW_WORKER_BIN !== "/usr/local/bin/oa-worker" &&
  EXPLICIT_WORKER_ENGINE.length === 0
const LEGACY_OA_WORKER_REQUESTED =
  process.env["OA_LEGACY_OA_WORKER"] === "1" ||
  EXPLICIT_WORKER_ENGINE === "oa-worker" ||
  CUSTOM_WORKER_BIN_OVERRIDE
const resolveOpenCodeWorkerCliPath = (): string | null => {
  const explicit = (process.env["OA_OPENCODE_WORKER_CLI"] ?? "").trim()
  if (explicit.length > 0 && fs.existsSync(explicit)) return explicit
  for (const candidate of [
    path.resolve(BRIDGE_DIR, "opencode-worker-cli.mjs"),
    path.resolve(BRIDGE_DIR, "opencode-worker-cli.ts")
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}
const OPENCODE_WORKER_CLI = resolveOpenCodeWorkerCliPath()
const ACTIVE_WORKER_ENGINE: "opencode" | "oa-worker" =
  !LEGACY_OA_WORKER_REQUESTED && OPENCODE_WORKER_CLI !== null ? "opencode" : "oa-worker"
const WORKSPACE_ROOT = path.resolve(process.env["OA_SANDBOX_WORKSPACE"] || process.cwd())
const sessionIsolation = new SessionIsolationManager({
  workspaceRoot: WORKSPACE_ROOT,
  ...(process.env["OA_SANDBOX_HOMES_ROOT"] ? { homesRoot: process.env["OA_SANDBOX_HOMES_ROOT"] } : {}),
  ...(process.env["OA_SANDBOX_TMP_ROOT"] ? { tmpRoot: process.env["OA_SANDBOX_TMP_ROOT"] } : {}),
  ...(process.env["OA_SANDBOX_META_ROOT"] ? { metaRoot: process.env["OA_SANDBOX_META_ROOT"] } : {}),
  ...(process.env["OA_SANDBOX_UID_BASE"] ? { uidBase: Number(process.env["OA_SANDBOX_UID_BASE"]) } : {}),
  ...(process.env["OA_SANDBOX_UID_COUNT"] ? { uidCount: Number(process.env["OA_SANDBOX_UID_COUNT"]) } : {})
})
const REPO_CACHE_ROOT = path.resolve(process.env["OA_SANDBOX_REPO_CACHE"] || "/workspace-cache")
const MAX_IDLE_SESSION_DIRS = Math.max(2, Number(process.env["OA_MAX_SESSION_DIRS"] ?? "6"))
const MEMORY_PRESSURE_PCT = Math.min(
  92,
  Math.max(50, Number(process.env["OA_MEMORY_PRESSURE_PCT"] ?? "78"))
)
const PRE_HYDRATE_MEMORY_PCT = Math.max(45, MEMORY_PRESSURE_PCT - 8)
const CACHE_REFRESH_TTL_MS = Math.max(
  10_000,
  Number(process.env["OA_REPO_CACHE_REFRESH_MS"] ?? "60000")
)
const DESKTOP_HOSTS_CACHE_TTL_MS = Math.max(
  5_000,
  Number(process.env["OA_DESKTOP_HOSTS_CACHE_MS"] ?? "30000")
)
const DEFAULT_CALLBACK_URL = (process.env["OA_CONTROL_PLANE_EVENTS_URL"] ?? "").trim()
const MAX_HISTORY_ENTRIES = 4000
const PERSIST_DEBOUNCE_MS = 250
const PERSIST_DELTA_CHECKPOINT_MS = Math.max(
  250,
  Number(process.env["OA_PERSIST_DELTA_CHECKPOINT_MS"] ?? "4000")
)
const PERSIST_DELTA_CHECKPOINT_BYTES = Math.max(
  256,
  Number(process.env["OA_PERSIST_DELTA_CHECKPOINT_BYTES"] ?? "8192")
)
const PERSIST_MAX_RETRIES = 20
const CHECKPOINT_DEBOUNCE_MS = Math.max(
  200,
  Number(process.env["OA_CHECKPOINT_DEBOUNCE_MS"] ?? "12000")
)
const RECOVERY_INITIAL_DELAY_MS = Math.max(
  50,
  Number(process.env["OA_RECOVERY_DELAY_MS"] ?? "1000")
)
// Cap individual NDJSON stream responses below Vercel's 300s timeout so silently
// frozen serverless callers can never pin Cloud Run concurrency slots for 3600s.
const MAX_STREAM_DURATION_MS = Math.max(
  500,
  Number(process.env["OA_MAX_STREAM_MS"] ?? String(4 * 60_000))
)

const isAllowedCallbackUrl = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 512) return false
  try {
    const parsed = new URL(trimmed)
    if (!parsed.pathname.endsWith("/api/internal/sandbox/events")) return false
    if (parsed.protocol === "https:") return true
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

const makeTurnId = (): string => `trn_${randomBytes(16).toString("hex")}`
const BRIDGE_BOOT_ID = randomBytes(4).toString("hex")

const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

const parsePermitOptions = (v: unknown): Array<string> => {
  let list: unknown = v
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      list = JSON.parse(v)
    } catch {
      return v.split("\n").map((s) => s.trim()).filter((s) => s.length > 0)
    }
  }
  if (Array.isArray(list)) {
    const out: Array<string> = []
    for (const item of list) {
      if (typeof item === "string" && item.length > 0) {
        out.push(item)
      } else if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>
        const id = asString(rec["optionId"]) || asString(rec["name"])
        if (id.length > 0) out.push(id)
      }
    }
    return out
  }
  if (typeof v === "string" && v.length > 0) {
    return v.split("\n").map((s) => s.trim()).filter((s) => s.length > 0)
  }
  return []
}

interface ParsedPersistPayload {
  readonly event?: Record<string, unknown> | undefined
  readonly title?: string | undefined
  readonly immediate: boolean
  readonly isEnded?: boolean | undefined
  readonly isTodos?: boolean | undefined
}

const parseWorkerLineForPersistence = (rawLine: string, nowMs = Date.now()): ParsedPersistPayload | null => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0 || trimmed[0] !== "{") return null
  let obj: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    obj = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const kind = obj["kind"]
  if (typeof kind !== "string") return null

  switch (kind) {
    case "turn": {
      const source = asString(obj["source"])
      return {
        event:
          source === "resume"
            ? { kind: "started", text: "", stopReason: "resumed", createdAtMs: nowMs }
            : { kind: "started", text: asString(obj["text"]), createdAtMs: nowMs },
        immediate: true
      }
    }
    case "phase": {
      const label = asString(obj["label"]).trim()
      if (label.length === 0) return null
      const phase = asString(obj["phase"]).trim() || "warmup"
      const detail = asString(obj["detail"]).trim()
      return {
        event: {
          kind: "started",
          text: label,
          toolArgs: detail,
          stopReason: `phase:${phase}`,
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "thought":
      return {
        event: { kind: "thinking_delta", text: asString(obj["text"]), createdAtMs: nowMs },
        immediate: false
      }
    case "reply":
      return {
        event: { kind: "text_delta", text: asString(obj["text"]), createdAtMs: nowMs },
        immediate: false
      }
    case "command": {
      const exit = asNumber(obj["exit"])
      const timedOut = asBool(obj["timed_out"])
      return {
        event: {
          kind: "tool_result",
          toolName: "Bash",
          toolArgs: asString(obj["command"]),
          text: asString(obj["output"]),
          failed: exit !== 0 || timedOut,
          stopReason: timedOut ? "timeout" : String(exit),
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "view":
      return {
        event: {
          kind: "tool_result",
          toolName: "Read",
          toolArgs: asString(obj["path"]),
          text: "",
          failed: !asBool(obj["found"]),
          createdAtMs: nowMs
        },
        immediate: true
      }
    case "ask":
      return {
        event: {
          kind: "tool_progress",
          toolName: "Bash",
          toolArgs: asString(obj["command"]),
          ticket: asNumber(obj["ticket"]),
          createdAtMs: nowMs
        },
        immediate: false
      }
    case "permit":
      return {
        event: {
          kind: "approval",
          approvalStatus: "requested",
          text: asString(obj["title"]),
          toolArgs: asString(obj["command"]),
          ticket: asNumber(obj["ticket"]),
          question: asBool(obj["question"]),
          options: parsePermitOptions(obj["options"]),
          createdAtMs: nowMs
        },
        immediate: true
      }
    case "stats": {
      const explicitCostMicros = asNumber(obj["cost_usd_micros"] ?? obj["costUsdMicros"])
      return {
        event: {
          kind: "usage",
          usage: {
            input: asNumber(obj["input_tokens"] ?? obj["inputTokens"]),
            output: asNumber(obj["output_tokens"] ?? obj["outputTokens"]),
            cacheRead: asNumber(
              obj["cache_read_tokens"] ??
                obj["cacheReadTokens"] ??
                obj["cached_tokens"] ??
                obj["cachedTokens"]
            ),
            cacheWrite: asNumber(obj["cache_write_tokens"] ?? obj["cacheWriteTokens"]),
            reasoning: asNumber(obj["reasoning_tokens"] ?? obj["reasoningTokens"]),
            ttftMs: asNumber(obj["ttft_ms"]),
            decodeMs: asNumber(obj["decode_ms"]),
            ...(explicitCostMicros > 0 ? { costUsdMicros: Math.trunc(explicitCostMicros) } : {})
          },
          createdAtMs: nowMs
        },
        immediate: false
      }
    }
    case "meta": {
      const title = asString(obj["title"]).trim()
      return title.length > 0 ? { title, immediate: true } : null
    }
    case "todos":
      return { immediate: false, isTodos: true }
    case "ended": {
      const ending = asString(obj["ending"], "finished")
      const text = asString(obj["text"])
      if (ending === "cancelled" || ending === "stopped" || ending === "interrupted") {
        return {
          event: { kind: "cancelled", text, stopReason: ending, createdAtMs: nowMs },
          immediate: true,
          isEnded: true
        }
      }
      const isLimitOrErrorEnding =
        ending === "usage_limit" ||
        ending === "no_capacity" ||
        ending === "failed" ||
        ending === "error" ||
        ending === "auth_required" ||
        ending === "dispatch_failed" ||
        ending === "timeout" ||
        ending === "bad_replies" ||
        obj["usageLimit"] !== undefined
      const explicitReset =
        typeof obj["resetAtMs"] === "number"
          ? obj["resetAtMs"]
          : typeof obj["reset_at_ms"] === "number"
            ? obj["reset_at_ms"]
            : undefined
      const usageLimit = isLimitOrErrorEnding
        ? classifyProviderUsageLimit({
            ending,
            text,
            body: obj["usageLimit"] ?? obj,
            cachedResetAtMs: explicitReset,
            nowMs
          })
        : null
      if (ending === "usage_limit" || usageLimit !== null) {
        const limitPayload = usageLimit ?? {
          code: "usage_limit" as const,
          provider: "unknown" as const,
          scope: ending === "no_capacity" ? ("capacity" as const) : ("rate_limit" as const),
          message: text || "Provider usage limit exceeded.",
          retryable: true,
          ...(explicitReset !== undefined ? { resetAtMs: explicitReset } : {})
        }
        return {
          event: encodeUsageLimitCloudEvent(limitPayload, { createdAtMs: nowMs }) as unknown as Record<string, unknown>,
          immediate: true,
          isEnded: true
        }
      }
      if (
        ending === "error" ||
        ending === "failed" ||
        ending === "bad_replies" ||
        ending === "no_capacity" ||
        ending === "auth_required" ||
        ending === "dispatch_failed" ||
        ending === "timeout"
      ) {
        return {
          event: { kind: "failed", text, stopReason: ending, failed: true, createdAtMs: nowMs },
          immediate: true,
          isEnded: true
        }
      }
      return {
        event: { kind: "completed", text, stopReason: ending, createdAtMs: nowMs },
        immediate: true,
        isEnded: true
      }
    }
    default:
      return null
  }
}

interface RepoSpec {
  readonly slug: string
  readonly ref: string
  readonly dir: string
}

interface GitAuthPayload {
  readonly token: string
  readonly login: string
  readonly name: string
  readonly email: string
}

const parseGitAuth = (raw: unknown): GitAuthPayload | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const token = typeof rec["token"] === "string" ? rec["token"].trim() : ""
  if (token.length === 0) return undefined
  return {
    token,
    login: typeof rec["login"] === "string" && rec["login"].trim().length > 0 ? rec["login"].trim() : "x-access-token",
    name: typeof rec["name"] === "string" && rec["name"].trim().length > 0 ? rec["name"].trim() : "OpenAgents User",
    email: typeof rec["email"] === "string" && rec["email"].trim().length > 0 ? rec["email"].trim() : "user@openagents.com"
  }
}

const gitAuthPaths = (sessionId: string) => {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  return {
    authFile: path.join("/tmp", `oa-git-auth-${safeId}.json`),
    ghDir: path.join("/tmp", `oa-gh-${safeId}`)
  }
}

interface InMemorySessionGitAuth {
  readonly sessionId: string
  readonly secret: string
  auth?: GitAuthPayload | undefined
}

// Keep per-session GitHub credentials strictly in bridge-server memory (NEVER on /tmp disk!)
// and serve them exclusively via loopback `POST /local/git-credential` authenticated by a
// random 24-byte per-session secret passed via process env.
const sessionGitAuthBySession = new Map<string, InMemorySessionGitAuth>()
const sessionGitAuthBySecret = new Map<string, InMemorySessionGitAuth>()

const ensureSessionGitSecret = (sessionId: string): string => {
  const existing = sessionGitAuthBySession.get(sessionId)
  if (existing) return existing.secret
  const secret = randomBytes(24).toString("hex")
  const rec: InMemorySessionGitAuth = { sessionId, secret }
  sessionGitAuthBySession.set(sessionId, rec)
  sessionGitAuthBySecret.set(secret, rec)
  return secret
}

const hasSessionGitAuth = (sessionId: string): boolean => {
  const rec = sessionGitAuthBySession.get(sessionId)
  return Boolean(rec?.auth && rec.auth.token.length > 0)
}

const findGitAuthBySecret = (candidate: string): GitAuthPayload | null => {
  if (candidate.length === 0) return null
  const got = Buffer.from(candidate)
  for (const [secret, rec] of sessionGitAuthBySecret) {
    const exp = Buffer.from(secret)
    if (got.length === exp.length && timingSafeEqual(got, exp)) {
      return rec.auth ?? null
    }
  }
  return null
}

const writeSessionGitAuth = (sessionId: string, auth: GitAuthPayload) => {
  ensureSessionGitSecret(sessionId)
  const rec = sessionGitAuthBySession.get(sessionId)!
  rec.auth = auth
}

const clearSessionGitAuth = (sessionId: string) => {
  const rec = sessionGitAuthBySession.get(sessionId)
  if (rec) {
    sessionGitAuthBySecret.delete(rec.secret)
    sessionGitAuthBySession.delete(sessionId)
  }
  // Best-effort cleanup of any legacy /tmp files from prior bridge versions
  const { authFile, ghDir } = gitAuthPaths(sessionId)
  try {
    fs.rmSync(authFile, { force: true })
  } catch {
    // ignore
  }
  try {
    fs.rmSync(ghDir, { recursive: true, force: true })
  } catch {
    // ignore
  }
}

const sessionGitEnv = (sessionId: string, auth?: GitAuthPayload): NodeJS.ProcessEnv => {
  if (auth) {
    writeSessionGitAuth(sessionId, auth)
  }
  const gitSecret = ensureSessionGitSecret(sessionId)
  const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
  const iso = sessionIsolation.getSession(sessionId)
  return buildSanitizedChildEnv(process.env, {
    ...(iso ? buildSessionIsolationEnv(iso) : {}),
    GIT_TERMINAL_PROMPT: "0",
    SSH_CONNECTION: "1",
    OA_GIT_CREDENTIAL_URL: `${loopbackBaseUrl}/local/git-credential`,
    OA_GIT_CREDENTIAL_SECRET: gitSecret,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "/usr/local/bin/git-credential-oa",
    ...(auth
      ? {
        GIT_AUTHOR_NAME: auth.name,
        GIT_AUTHOR_EMAIL: auth.email,
        GIT_COMMITTER_NAME: auth.name,
        GIT_COMMITTER_EMAIL: auth.email
      }
      : {})
  })
}

const isSafeSlug = (slug: string): boolean => {
  if (slug.length < 3 || slug.length > 128) return false
  const parts = slug.split("/")
  if (parts.length !== 2) return false
  const [owner, name] = parts as [string, string]
  if (!owner || !name || owner.startsWith(".") || name.startsWith(".")) return false
  return /^[a-zA-Z0-9._-]+$/.test(owner) && /^[a-zA-Z0-9._-]+$/.test(name)
}

const isSafeRef = (ref: string): boolean => {
  if (ref.length === 0) return true
  if (ref.length > 128 || ref.startsWith("-") || ref.startsWith("/") || ref.endsWith("/") || ref.includes("..")) {
    return false
  }
  return /^[a-zA-Z0-9._/-]+$/.test(ref)
}

const safeDirName = (slug: string, explicit?: string): string => {
  const candidate = (explicit ?? "").trim()
  if (candidate.length > 0 && /^[a-zA-Z0-9._-]{1,64}$/.test(candidate) && !candidate.startsWith(".")) {
    return candidate
  }
  const tail = slug.slice(slug.indexOf("/") + 1).replace(/[^a-zA-Z0-9._-]/g, "_")
  return tail.length > 0 && !tail.startsWith(".") ? tail : "repo"
}

const parseDefaultRepos = (): ReadonlyArray<RepoSpec> => {
  const raw = process.env["OA_DEFAULT_REPOS"] ?? ""
  const out: Array<RepoSpec> = []
  for (const piece of raw.split(",")) {
    const trimmed = piece.trim()
    if (!trimmed) continue
    const at = trimmed.indexOf("@")
    const slug = at > 0 ? trimmed.slice(0, at).trim() : trimmed
    const ref = at > 0 ? trimmed.slice(at + 1).trim() : "main"
    if (isSafeSlug(slug) && isSafeRef(ref)) {
      out.push({ slug, ref: ref || "main", dir: safeDirName(slug) })
    }
  }
  return out
}

const DEFAULT_REPOS: ReadonlyArray<RepoSpec> = parseDefaultRepos()

const parseRequestedRepos = (raw: unknown): ReadonlyArray<RepoSpec> | undefined => {
  if (!Array.isArray(raw)) return undefined
  const out: Array<RepoSpec> = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, 8)) {
    if (typeof item === "string") {
      const at = item.indexOf("@")
      const slug = (at > 0 ? item.slice(0, at) : item).trim()
      const ref = (at > 0 ? item.slice(at + 1) : "main").trim()
      if (isSafeSlug(slug) && isSafeRef(ref)) {
        const dir = safeDirName(slug)
        if (!seen.has(dir)) {
          seen.add(dir)
          out.push({ slug, ref: ref || "main", dir })
        }
      }
    } else if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>
      const slug = typeof rec["slug"] === "string" ? rec["slug"].trim() : ""
      const ref = typeof rec["ref"] === "string" ? rec["ref"].trim() : "main"
      const explicitDir = typeof rec["dir"] === "string" ? rec["dir"].trim() : undefined
      if (isSafeSlug(slug) && isSafeRef(ref)) {
        const dir = safeDirName(slug, explicitDir)
        if (!seen.has(dir)) {
          seen.add(dir)
          out.push({ slug, ref: ref || "main", dir })
        }
      }
    }
  }
  return out
}

const runExec = (
  cmd: string,
  args: ReadonlyArray<string>,
  opts: {
    readonly cwd?: string
    readonly timeoutMs?: number
    readonly env?: NodeJS.ProcessEnv
    readonly uid?: number | undefined
    readonly gid?: number | undefined
  } = {}
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> =>
  new Promise((resolve) => {
    execFile(
      cmd,
      [...args],
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 60_000,
        maxBuffer: 2 * 1024 * 1024,
        env: opts.env ?? buildSanitizedChildEnv(process.env, { GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" }),
        ...(opts.uid !== undefined ? { uid: opts.uid } : {}),
        ...(opts.gid !== undefined ? { gid: opts.gid } : {})
      },
      (err, stdout, stderr) => {
        resolve({
          ok: err === null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? (err?.message ?? ""))
        })
      }
    )
  })

let cachedRepoIndex: Map<string, string> | null = null

const scanCachedRepos = async (): Promise<Map<string, string>> => {
  if (cachedRepoIndex) return cachedRepoIndex
  const map = new Map<string, string>()
  try {
    if (fs.existsSync(REPO_CACHE_ROOT)) {
      const entries = fs.readdirSync(REPO_CACHE_ROOT, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const full = path.join(REPO_CACHE_ROOT, entry.name)
        if (!fs.existsSync(path.join(full, ".git"))) continue
        const res = await runExec("git", ["-C", full, "remote", "get-url", "origin"], { timeoutMs: 5_000 })
        if (res.ok) {
          const url = res.stdout.trim()
          const m = /github\.com[:/]([a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+?)(?:\.git)?$/i.exec(url)
          if (m && m[1]) {
            map.set(m[1].toLowerCase(), full)
          }
        }
      }
    }
  } catch {
    // ignore cache scan errors
  }
  cachedRepoIndex = map
  return map
}

interface AuthProbeCache {
  readonly ok: boolean
  readonly source: string
  readonly label: string
  readonly checkedAt: number
}

let authCache: AuthProbeCache | null = null

const probeWorkerAuth = (): Promise<AuthProbeCache> =>
  new Promise((resolve) => {
    const now = Date.now()
    if (authCache && now - authCache.checkedAt < 60_000) {
      resolve(authCache)
      return
    }
    execFile(
      WORKER_BIN,
      ["--auth"],
      {
        timeout: 10_000,
        maxBuffer: 256 * 1024,
        env: buildSanitizedChildEnv(process.env, { SSH_CONNECTION: "1" })
      },
      (err, stdout, stderr) => {
        if (err) {
          const miss: AuthProbeCache = {
            ok: false,
            source: "error",
            label: (stderr || err.message || "oa-worker --auth failed").trim().slice(0, 240),
            checkedAt: Date.now()
          }
          authCache = miss
          resolve(miss)
          return
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
          const hit: AuthProbeCache = {
            ok: parsed["ready"] === true,
            source: typeof parsed["source"] === "string" ? parsed["source"] : "remote_sandbox",
            label:
              typeof parsed["label"] === "string" && parsed["label"].length > 0
                ? `Cloud Sandbox · ${parsed["label"]}`
                : "Cloud Sandbox",
            checkedAt: Date.now()
          }
          authCache = hit
          resolve(hit)
        } catch {
          const bad: AuthProbeCache = {
            ok: false,
            source: "parse_error",
            label: stdout.trim().slice(0, 240) || "Invalid --auth output",
            checkedAt: Date.now()
          }
          authCache = bad
          resolve(bad)
        }
      }
    )
  })

interface HistoryEntry {
  readonly seq: number
  readonly turnId: string
  readonly line: string
  readonly persistable: boolean
  persistedEventId: number | null
}

interface PersistBatchItem {
  readonly seq: number
  readonly turnId: string
  readonly accountId: string
  readonly model: string
  readonly workspace: string
  readonly title?: string | undefined
  readonly event?: Record<string, unknown> | undefined
  readonly immediate?: boolean | undefined
  readonly historyEntries: Array<HistoryEntry>
}

interface LiveSandboxWorker {
  readonly sessionId: string
  readonly cwd: string
  child: ChildProcessWithoutNullStreams | null
  readonly desktopSecret: string
  readonly desktopAuthFile: string
  readonly providerProxySecret: string
  readonly providerTokenSecret: string
  providerAccountId: string
  provider: SandboxProviderKind
  harness: ProviderHarness
  runtimeKey: string
  nativeDriver: SandboxDriverHandle | null
  providerExecution: SandboxProviderExecution | null
  lastRateLimited: boolean
  readonly clients: Set<http.ServerResponse>
  primaryClient: http.ServerResponse | null
  readonly pendingWrites: Array<string>
  readonly hydratedDirs: Set<string>
  activeRepos: ReadonlyArray<RepoSpec>
  configuredSetupCommand: string | undefined
  lastGitAuth: GitAuthPayload | undefined
  readonly history: Array<HistoryEntry>
  readonly pendingPersist: Array<PersistBatchItem>
  latestTodosLine: string | null
  streamSeq: number
  running: boolean
  gated: boolean
  userStopped: boolean
  shuttingDown: boolean
  accountId: string
  projectId: string
  currentTurnId: string
  model: string
  callbackUrl: string
  lastPersistedEventId: number
  convexDeltaSeq: number
  convexDeltaTurnId: string
  hasUncompactedConvexDeltas: boolean
  flushTimer: ReturnType<typeof setTimeout> | null
  flushTimerDelayMs: number
  flushing: boolean
  flushRetries: number
  checkpointTimer: ReturnType<typeof setTimeout> | null
  checkpointing: boolean
  dirtySinceCheckpoint: boolean
  gitCheckpointQueue: Promise<void>
  baselineCaptured: boolean
  setupRan: boolean
  turnCount: number
  workerReady: boolean
  recalled: boolean
  lastPinned: string
  gitAuthSig: string
  manifestSignature: string
  lastPhaseKey: string
  lastActiveAt: number
  stderrTail: string
  sideEffectLedger: Array<SideEffectLedgerEntry>
  readonly toolReadOnlyCache: Map<string, boolean>
  sideEffectPersistSeq: number
  turnUsageCount: number
  turnPromptChars: number
  turnStreamedCharsSinceLastUsage: number
  turnCostMicros: number
}

interface PassiveStreamClient {
  readonly res: http.ServerResponse
  readonly accountId: string
  readonly callbackUrl: string
  readonly detachTimers: () => void
}

const workers = new Map<string, LiveSandboxWorker>()
const workersByDesktopSecret = new Map<string, LiveSandboxWorker>()
const passiveStreams = new Map<string, Set<PassiveStreamClient>>()
const inflightHydration = new Map<string, Promise<ReadonlyArray<string>>>()
const inflightCacheRefresh = new Map<string, Promise<void>>()
const cacheRefreshedAt = new Map<string, number>()
const desktopHostsCache = new Map<
  string,
  { readonly hosts: ReadonlyArray<ConnectedDesktopSummary>; readonly fetchedAtMs: number }
>()

interface CgroupMemorySnapshot {
  readonly usedBytes: number
  readonly limitBytes: number
  readonly usedMb: number
  readonly limitMb: number
  readonly pct: number
}

const readCgroupNumber = (filePath: string): number | null => {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim()
    if (!raw || raw === "max") return null
    const val = Number(raw)
    return Number.isFinite(val) && val > 0 ? val : null
  } catch {
    return null
  }
}

const readCgroupMemory = (): CgroupMemorySnapshot | null => {
  // Linux cgroup v2 (Cloud Run gen2 & modern kernels)
  let used = readCgroupNumber("/sys/fs/cgroup/memory.current")
  let limit = readCgroupNumber("/sys/fs/cgroup/memory.max")
  // Fallback to cgroup v1 (Cloud Run gen1)
  if (used === null || limit === null) {
    used = readCgroupNumber("/sys/fs/cgroup/memory/memory.usage_in_bytes")
    limit = readCgroupNumber("/sys/fs/cgroup/memory/memory.limit_in_bytes")
  }
  // Ignore unconfigured host-level sentinel limits (> 1 TiB)
  if (used === null || limit === null || limit > 1024 * 1024 * 1024 * 1024) {
    return null
  }
  const pct = Math.round((used / limit) * 1000) / 10
  return {
    usedBytes: used,
    limitBytes: limit,
    usedMb: Math.round(used / (1024 * 1024)),
    limitMb: Math.round(limit / (1024 * 1024)),
    pct
  }
}

let reclaimingMemory = false

const reclaimMemoryPressure = async (
  keepSessionId?: string,
  targetPct = MEMORY_PRESSURE_PCT
): Promise<void> => {
  if (reclaimingMemory || shuttingDownServer) return
  const initial = readCgroupMemory()
  if (!initial || initial.pct < targetPct) return
  reclaimingMemory = true
  let evictedDirs = 0
  let evictedWorkers = 0
  try {
    const keepSafe = keepSessionId
      ? keepSessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
      : ""

    // 1. Finish deleting any pending .oa-trash-* directories first so tmpfs RAM is actually freed.
    try {
      for (const entry of fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith(".oa-trash-")) {
          await fs.promises
            .rm(path.join(WORKSPACE_ROOT, entry.name), { recursive: true, force: true })
            .catch(() => {})
        }
      }
    } catch {
      // ignore
    }

    let cur = readCgroupMemory()
    if (!cur || cur.pct < targetPct) return

    // 2. Evict oldest idle workspace directories that have no live worker attached.
    try {
      const activeDirs = new Set(Array.from(workers.values()).map((w) => w.cwd))
      const entries = fs
        .readdirSync(WORKSPACE_ROOT, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== keepSafe && !e.name.startsWith(".oa-trash-"))
        .map((e) => {
          const full = path.join(WORKSPACE_ROOT, e.name)
          const stat = fs.statSync(full)
          return { name: e.name, full, mtimeMs: stat.mtimeMs }
        })
        .filter((e) => !activeDirs.has(e.full))
        .sort((a, b) => a.mtimeMs - b.mtimeMs)

      for (const entry of entries) {
        sessionIsolation.reapSession(entry.name, { removeWorkspace: false })
        await fs.promises.rm(entry.full, { recursive: true, force: true }).catch(() => {})
        evictedDirs += 1
        cur = readCgroupMemory()
        if (!cur || cur.pct < targetPct) break
      }
    } catch {
      // ignore
    }

    cur = readCgroupMemory()
    if (!cur || cur.pct < targetPct) return

    // 3. Evict oldest idle (non-running) workers + their tmpfs workspaces after checkpointing.
    const idleWorkers = Array.from(workers.values())
      .filter(
        (w) =>
          w.sessionId !== keepSessionId &&
          !w.running &&
          !w.flushing &&
          w.pendingPersist.length === 0
      )
      .sort((a, b) => a.lastActiveAt - b.lastActiveAt)

    for (const idle of idleWorkers) {
      try {
        if (idle.nativeDriver) {
          const drv = idle.nativeDriver
          idle.nativeDriver = null
          await drv.dispose().catch(() => undefined)
        }
        if (isBridgePersisting(idle) && idle.activeRepos.length > 0) {
          await sendWorkspaceCheckpoint(idle, "pre_exit").catch(() => false)
        }
        workers.delete(idle.sessionId)
        clearSessionGitAuth(idle.sessionId)
        clearSessionDesktopAuth(idle)
        const idleChild = idle.child
        idle.child = null
        if (idleChild) {
          try {
            if (!idleChild.stdin.destroyed && idleChild.stdin.writable) {
              idleChild.stdin.write(encodeStopLine(), "utf8")
            }
            idleChild.kill("SIGTERM")
          } catch {
            // ignore
          }
        }
        for (const client of Array.from(idle.clients)) {
          if (!client.writableEnded && !client.destroyed) {
            try {
              client.write(
                `${JSON.stringify({ kind: "stream_rollover", reason: "memory_pressure" })}\n`
              )
              client.end()
            } catch {
              // ignore
            }
          }
        }
        idle.clients.clear()
        idle.primaryClient = null
        void sandboxPtyManager.closeSessionTerminals(idle.sessionId).catch(() => undefined)
        sessionIsolation.reapSession(idle.sessionId, { removeWorkspace: false })
        await fs.promises.rm(idle.cwd, { recursive: true, force: true }).catch(() => {})
        evictedWorkers += 1
      } catch {
        // continue reclaiming
      }
      cur = readCgroupMemory()
      if (!cur || cur.pct < targetPct) break
    }
  } finally {
    const after = readCgroupMemory()
    if (evictedDirs > 0 || evictedWorkers > 0) {
      console.log(
        `[bridge] memory_reclaim beforePct=${initial.pct}% (${initial.usedMb}/${initial.limitMb}MB) ` +
          `afterPct=${after ? `${after.pct}% (${after.usedMb}/${after.limitMb}MB)` : "unknown"} ` +
          `evictedDirs=${evictedDirs} evictedWorkers=${evictedWorkers}`
      )
    }
    reclaimingMemory = false
  }
}

// Cap simultaneous heavy git-clone hydrations so launching 4-8 chats at once queues
// smoothly without spiking CPU or Cloud Run in-memory tmpfs usage.
const MAX_CONCURRENT_HYDRATIONS = Math.max(
  1,
  Number(process.env["OA_MAX_CONCURRENT_HYDRATIONS"] ?? "3")
)
let activeHydrationSlots = 0
const hydrationWaitQueue: Array<() => void> = []

const acquireHydrationSlot = async (
  onWait?: () => void
): Promise<() => void> => {
  if (activeHydrationSlots >= MAX_CONCURRENT_HYDRATIONS) {
    onWait?.()
    await new Promise<void>((resolve) => {
      hydrationWaitQueue.push(resolve)
    })
  }
  activeHydrationSlots += 1
  let released = false
  return () => {
    if (released) return
    released = true
    activeHydrationSlots = Math.max(0, activeHydrationSlots - 1)
    const next = hydrationWaitQueue.shift()
    if (next) next()
  }
}

const desktopAuthFilePath = (sessionId: string): string => {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  return path.join("/tmp", `oa-desktop-${safeId}.json`)
}

const parseSandboxExecutionCredential = (raw: unknown): SandboxExecutionCredential | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const kind = rec["kind"]
  if (kind === "managed_credits") return { kind: "managed_credits" }
  if (kind === "api_key" && typeof rec["apiKey"] === "string" && rec["apiKey"].trim().length > 0) {
    return {
      kind: "api_key",
      apiKey: rec["apiKey"].trim(),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {}),
      ...(typeof rec["organizationId"] === "string" && rec["organizationId"].trim().length > 0
        ? { organizationId: rec["organizationId"].trim() }
        : {})
    }
  }
  if (
    kind === "setup_token" &&
    typeof rec["accessToken"] === "string" &&
    rec["accessToken"].trim().length > 0
  ) {
    return {
      kind: "setup_token",
      accessToken: rec["accessToken"].trim(),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  if (
    kind === "oauth_subscription" &&
    typeof rec["accessToken"] === "string" &&
    rec["accessToken"].trim().length > 0
  ) {
    return {
      kind: "oauth_subscription",
      accessToken: rec["accessToken"].trim(),
      tokenType: typeof rec["tokenType"] === "string" && rec["tokenType"].trim().length > 0 ? rec["tokenType"].trim() : "Bearer",
      ...(typeof rec["expiresAtMs"] === "number" && Number.isFinite(rec["expiresAtMs"])
        ? { expiresAtMs: rec["expiresAtMs"] }
        : {}),
      issuer: typeof rec["issuer"] === "string" ? rec["issuer"] : "",
      ...(typeof rec["resource"] === "string" && rec["resource"].trim().length > 0
        ? { resource: rec["resource"].trim() }
        : {}),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  if (kind === "bedrock" && typeof rec["awsRegion"] === "string" && rec["awsRegion"].trim().length > 0) {
    return {
      kind: "bedrock",
      awsRegion: rec["awsRegion"].trim(),
      ...(typeof rec["bedrockApiKey"] === "string" && rec["bedrockApiKey"].trim().length > 0
        ? { bedrockApiKey: rec["bedrockApiKey"].trim() }
        : {}),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  if (
    kind === "vertex_adc" &&
    typeof rec["gcpProject"] === "string" &&
    typeof rec["gcpLocation"] === "string"
  ) {
    return {
      kind: "vertex_adc",
      gcpProject: rec["gcpProject"].trim(),
      gcpLocation: rec["gcpLocation"].trim(),
      ...(typeof rec["accessToken"] === "string" && rec["accessToken"].trim().length > 0
        ? { accessToken: rec["accessToken"].trim() }
        : {}),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  return null
}

const parseSandboxProviderExecution = (raw: unknown): SandboxProviderExecution | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const providerAccountId =
    typeof rec["providerAccountId"] === "string" ? rec["providerAccountId"].trim() : ""
  const providerRaw = rec["provider"]
  if (
    providerAccountId.length === 0 ||
    (providerRaw !== "anthropic" &&
      providerRaw !== "openai" &&
      providerRaw !== "google" &&
      providerRaw !== "openagents")
  ) {
    return null
  }
  const harness: ProviderHarness = isProviderHarness(rec["harness"]) ? rec["harness"] : "oa-worker"
  const credentials = parseSandboxExecutionCredential(rec["credentials"])
  if (!credentials) return null
  const authKindRaw = rec["authKind"]
  const authKind =
    authKindRaw === "oauth_subscription" ||
    authKindRaw === "api_key" ||
    authKindRaw === "setup_token" ||
    authKindRaw === "vertex_adc" ||
    authKindRaw === "local_cli_discovered" ||
    authKindRaw === "managed_credits"
      ? authKindRaw
      : "managed_credits"
  const backendRaw = rec["backend"]
  const backend =
    backendRaw === "first_party" || backendRaw === "bedrock" || backendRaw === "vertex"
      ? backendRaw
      : undefined
  return {
    providerAccountId,
    provider: providerRaw,
    harness,
    authKind,
    ...(backend !== undefined ? { backend } : {}),
    ...(typeof rec["tokenBrokerUrl"] === "string" && rec["tokenBrokerUrl"].trim().length > 0
      ? { tokenBrokerUrl: rec["tokenBrokerUrl"].trim() }
      : {}),
    ...(typeof rec["statusCallbackUrl"] === "string" && rec["statusCallbackUrl"].trim().length > 0
      ? { statusCallbackUrl: rec["statusCallbackUrl"].trim() }
      : {}),
    credentials
  }
}

const reportProviderStatusToControlPlane = async (
  live: LiveSandboxWorker,
  payload: {
    readonly status: "connected" | "rate_limited" | "needs_reauth" | "error"
    readonly statusDetail?: string | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly clearStatusDetail?: boolean | undefined
  }
) => {
  if (!live.accountId || !live.providerAccountId || live.providerAccountId === "managed_openagents_default") {
    return
  }
  const url =
    live.providerExecution?.statusCallbackUrl ||
    `${resolveControlPlaneOrigin(live.callbackUrl)}/api/internal/sandbox/provider-status`
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
      },
      body: JSON.stringify({
        accountId: live.accountId,
        providerAccountId: live.providerAccountId,
        ...payload
      }),
      redirect: "error"
    })
  } catch {
    // non-fatal status sync failure
  }
}

const fetchProviderExecutionFromControlPlane = async (params: {
  readonly sessionId: string
  readonly accountId: string
  readonly providerAccountId: string
  readonly fallbackProvider: SandboxProviderKind
  readonly tokenBrokerUrl?: string | undefined
  readonly callbackUrl?: string | undefined
  readonly forceRefresh: boolean
}): Promise<{
  readonly provider: SandboxProviderKind
  readonly authKind: SandboxProviderExecution["authKind"]
  readonly credential: SandboxExecutionCredential
  readonly expiresAtMs?: number | undefined
}> => {
  const targetUrl =
    params.tokenBrokerUrl ||
    `${resolveControlPlaneOrigin(params.callbackUrl ?? "")}/api/internal/sandbox/provider-token`
  const res = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
    },
    body: JSON.stringify({
      accountId: params.accountId,
      sessionId: params.sessionId,
      providerAccountId: params.providerAccountId,
      forceRefresh: params.forceRefresh
    }),
    redirect: "error"
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(
      `Control-plane provider token broker failed (HTTP ${res.status}): ${text.slice(0, 200)}`
    )
  }
  const data = JSON.parse(text) as Record<string, unknown>
  const providerRaw = data["provider"]
  const provider: SandboxProviderKind =
    providerRaw === "anthropic" ||
    providerRaw === "openai" ||
    providerRaw === "google" ||
    providerRaw === "openagents"
      ? providerRaw
      : params.fallbackProvider
  const rawAuthKind = data["authKind"]
  const authKind: SandboxProviderExecution["authKind"] =
    rawAuthKind === "oauth_subscription" ||
    rawAuthKind === "api_key" ||
    rawAuthKind === "setup_token" ||
    rawAuthKind === "vertex_adc" ||
    rawAuthKind === "local_cli_discovered" ||
    rawAuthKind === "managed_credits"
      ? rawAuthKind
      : "api_key"
  const expiresAtMs =
    typeof data["expiresAtMs"] === "number" && Number.isFinite(data["expiresAtMs"])
      ? data["expiresAtMs"]
      : undefined
  const parsedCred = parseSandboxExecutionCredential(data["credential"])
  if (parsedCred) {
    return {
      provider,
      authKind,
      credential: parsedCred,
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
    }
  }
  const token = typeof data["token"] === "string" ? data["token"].trim() : ""
  if (token.length > 0) {
    return {
      provider,
      authKind: rawAuthKind === "setup_token" ? "setup_token" : "oauth_subscription",
      credential: {
        kind: "oauth_subscription",
        accessToken: token,
        tokenType: typeof data["tokenType"] === "string" ? data["tokenType"] : "Bearer",
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        issuer: ""
      },
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
    }
  }
  throw new Error("Control-plane provider token broker returned empty credential payload.")
}

const providerProxy = createLoopbackProviderProxy({
  resolveCredential: async (req): Promise<ResolvedCredentialEntry> => {
    const live = workers.get(req.sessionId)
    const fetched = await fetchProviderExecutionFromControlPlane({
      sessionId: req.sessionId,
      accountId: req.accountId,
      providerAccountId: req.providerAccountId,
      fallbackProvider: req.provider,
      ...(req.tokenBrokerUrl !== undefined ? { tokenBrokerUrl: req.tokenBrokerUrl } : {}),
      ...(live?.callbackUrl !== undefined ? { callbackUrl: live.callbackUrl } : {}),
      forceRefresh: req.forceRefresh
    })
    return {
      provider: fetched.provider,
      credential: fetched.credential,
      ...(fetched.expiresAtMs !== undefined ? { expiresAtMs: fetched.expiresAtMs } : {})
    }
  },
  onUsageLimit: async (session, limit) => {
    const live = workers.get(session.sessionId)
    if (!live) return
    live.lastRateLimited = true
    await reportProviderStatusToControlPlane(live, {
      status: "rate_limited",
      statusDetail: limit.message,
      ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {})
    })
  },
  onProviderSuccess: async (session) => {
    const live = workers.get(session.sessionId)
    if (!live || !live.lastRateLimited) return
    live.lastRateLimited = false
    await reportProviderStatusToControlPlane(live, {
      status: "connected",
      clearStatusDetail: true,
      clearResetAt: true
    })
  }
})

const clearSessionDesktopAuth = (
  live: Pick<LiveSandboxWorker, "sessionId" | "desktopSecret" | "desktopAuthFile"> & {
    nativeDriver?: SandboxDriverHandle | null
  }
) => {
  workersByDesktopSecret.delete(live.desktopSecret)
  providerProxy.evictSession(live.sessionId)
  if (live.nativeDriver) {
    const drv = live.nativeDriver
    live.nativeDriver = null
    void drv.dispose().catch(() => undefined)
  }
  try {
    fs.rmSync(live.desktopAuthFile, { force: true })
  } catch {
    // ignore
  }
}

const isLoopbackAddress = (addr: string | undefined): boolean =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"

const findWorkerByDesktopSecret = (candidate: string): LiveSandboxWorker | null => {
  if (candidate.length === 0) return null
  const got = Buffer.from(candidate)
  for (const [secret, live] of workersByDesktopSecret) {
    const exp = Buffer.from(secret)
    if (got.length === exp.length && timingSafeEqual(got, exp)) {
      return live
    }
  }
  return null
}

const resolveControlPlaneOrigin = (callbackUrl: string): string => {
  for (const candidate of [callbackUrl, DEFAULT_CALLBACK_URL, process.env["OA_CONTROL_PLANE_ORIGIN"] || ""]) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    try {
      return new URL(trimmed).origin
    } catch {
      // try next
    }
  }
  return "https://openagents.com"
}

const pruneOldWorkspaces = (keepSessionId: string) => {
  try {
    const keepSafe = keepSessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
    const entries = fs
      .readdirSync(WORKSPACE_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== keepSafe && !e.name.startsWith(".oa-trash-"))
      .map((e) => {
        const full = path.join(WORKSPACE_ROOT, e.name)
        const stat = fs.statSync(full)
        return { name: e.name, full, mtimeMs: stat.mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)

    const activeDirs = new Set(Array.from(workers.values()).map((w) => w.cwd))
    let kept = 1 // include keepSessionId
    for (const entry of entries) {
      if (activeDirs.has(entry.full)) {
        kept += 1
        continue
      }
      if (kept >= MAX_IDLE_SESSION_DIRS) {
        sessionIsolation.reapSession(entry.name, { removeWorkspace: false })
        // Rename out of the way in <1ms and delete asynchronously so Turn 1 never stalls
        // synchronously removing 27k+ files from old session workspaces.
        const trashPath = path.join(
          WORKSPACE_ROOT,
          `.oa-trash-${Date.now()}-${randomBytes(4).toString("hex")}`
        )
        try {
          fs.renameSync(entry.full, trashPath)
          void fs.promises.rm(trashPath, { recursive: true, force: true }).catch(() => {})
        } catch {
          void fs.promises.rm(entry.full, { recursive: true, force: true }).catch(() => {})
        }
      } else {
        kept += 1
      }
    }
  } catch {
    // non-fatal cleanup
  }
}

const resolveSessionCwd = (
  sessionId: string,
  requested?: string,
  accountId?: string
): string => {
  const rawSafe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_")
  const safeId = isValidWorkspaceSessionId(rawSafe) ? rawSafe : "default"
  let sessionRoot = path.resolve(WORKSPACE_ROOT, safeId)
  if (sessionRoot === WORKSPACE_ROOT || !sessionRoot.startsWith(`${WORKSPACE_ROOT}${path.sep}`)) {
    sessionRoot = path.join(WORKSPACE_ROOT, "default")
  }
  let target = sessionRoot
  // Strictly confine any requested cwd to subdirectories INSIDE this session's own root
  // (never allow pointing at a sibling session directory under WORKSPACE_ROOT).
  if (requested && requested.trim().length > 0) {
    const trimmed = requested.trim()
    const resolved = trimmed.startsWith("/")
      ? path.resolve(trimmed)
      : path.resolve(sessionRoot, trimmed)
    if (resolved === sessionRoot || resolved.startsWith(`${sessionRoot}${path.sep}`)) {
      target = resolved
    }
  }
  if (!fs.existsSync(sessionRoot)) {
    pruneOldWorkspaces(safeId)
  }
  const iso = sessionIsolation.ensureSession(safeId, {
    cwd: sessionRoot,
    ...(accountId && accountId.trim().length > 0 ? { accountId: accountId.trim() } : {})
  })
  if (target !== sessionRoot && !fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 })
    chownSessionTree(iso, target)
  }
  return target
}

const configureRepoIdentity = async (
  targetDir: string,
  auth: GitAuthPayload | undefined,
  env: NodeJS.ProcessEnv,
  iso?: SessionIsolationContext
) => {
  if (!auth) return
  await runExec("git", ["-C", targetDir, "config", "user.name", auth.name], {
    timeoutMs: 5_000,
    env,
    uid: iso?.uid,
    gid: iso?.gid
  })
  await runExec("git", ["-C", targetDir, "config", "user.email", auth.email], {
    timeoutMs: 5_000,
    env,
    uid: iso?.uid,
    gid: iso?.gid
  })
}

const willSeedCachedCoaxBin = (cachedDir: string | undefined, targetDir: string): boolean => {
  if (!cachedDir) return false
  const srcBin = path.join(cachedDir, "coax", "bin")
  const dstCoax = path.join(targetDir, "coax")
  const dstBin = path.join(dstCoax, "bin")
  return (
    fs.existsSync(path.join(srcBin, "coax")) &&
    fs.existsSync(dstCoax) &&
    !fs.existsSync(path.join(dstBin, "coax"))
  )
}

const seedCachedCoaxBin = (
  cachedDir: string | undefined,
  targetDir: string,
  iso?: SessionIsolationContext
): boolean => {
  if (!willSeedCachedCoaxBin(cachedDir, targetDir)) return false
  const srcBin = path.join(cachedDir!, "coax", "bin")
  const dstBin = path.join(targetDir, "coax", "bin")
  try {
    // Symlink individual entries inside a real coax/bin directory so executing
    // ./coax/bin/coax reads directly from the read-only image lowerdir (0 bytes
    // of tmpfs RAM copy-up) while allowing atomic rebuilds inside targetDir.
    fs.mkdirSync(dstBin, { recursive: true })
    for (const entry of fs.readdirSync(srcBin, { withFileTypes: true })) {
      const srcPath = path.join(srcBin, entry.name)
      const dstPath = path.join(dstBin, entry.name)
      if (fs.existsSync(dstPath)) continue
      try {
        fs.symlinkSync(srcPath, dstPath)
      } catch {
        fs.cpSync(srcPath, dstPath, { recursive: true })
      }
    }
    chownSessionTree(iso, dstBin)
    return true
  } catch {
    // non-fatal; agent can still run ./coax/build.sh with installed C/C++ toolchain
    return false
  }
}

const refreshCachedRepo = async (
  cachedDir: string,
  slug: string,
  targetRef: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> => {
  const key = `${slug.toLowerCase()}@${targetRef}`
  const last = cacheRefreshedAt.get(key) ?? 0
  if (Date.now() - last < CACHE_REFRESH_TTL_MS) {
    return true
  }
  const existing = inflightCacheRefresh.get(key)
  if (existing) {
    await existing
    return true
  }
  const work = (async () => {
    try {
      const remoteRes = await runExec("git", ["-C", cachedDir, "remote", "get-url", "origin"], {
        timeoutMs: 5_000,
        env
      })
      const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ""
      if (!/^https:\/\/github\.com\//i.test(remoteUrl)) {
        cacheRefreshedAt.set(key, Date.now())
        return
      }
      const fetched = await runExec(
        "git",
        ["-C", cachedDir, "fetch", "--depth=1", "--quiet", "origin", targetRef],
        { timeoutMs: 25_000, env }
      )
      if (fetched.ok) {
        await runExec(
          "git",
          ["-C", cachedDir, "update-ref", `refs/heads/${targetRef}`, "FETCH_HEAD"],
          { timeoutMs: 5_000, env }
        )
        cacheRefreshedAt.set(key, Date.now())
      }
    } catch {
      // non-fatal; fall back to existing cached HEAD
    }
  })()
  inflightCacheRefresh.set(key, work)
  try {
    await work
    return true
  } finally {
    if (inflightCacheRefresh.get(key) === work) {
      inflightCacheRefresh.delete(key)
    }
  }
}

const hydrateFromCachedRepoZeroCopy = async (
  cachedDir: string,
  targetDir: string,
  targetRef: string,
  remoteUrl: string,
  env: NodeJS.ProcessEnv,
  iso?: SessionIsolationContext
): Promise<boolean> => {
  const objectsDir = path.resolve(cachedDir, ".git", "objects")
  if (!fs.existsSync(objectsDir)) return false

  let branch = targetRef || "main"
  let shaRes = await runExec(
    "git",
    ["-C", cachedDir, "rev-parse", "--verify", `refs/heads/${branch}`],
    { timeoutMs: 5_000, env }
  )
  if (!shaRes.ok) {
    shaRes = await runExec(
      "git",
      ["-C", cachedDir, "rev-parse", "--verify", `refs/remotes/origin/${branch}`],
      { timeoutMs: 5_000, env }
    )
  }
  if (!shaRes.ok) {
    const headBranch = await runExec("git", ["-C", cachedDir, "symbolic-ref", "--short", "HEAD"], {
      timeoutMs: 5_000,
      env
    })
    if (headBranch.ok && headBranch.stdout.trim().length > 0) {
      branch = headBranch.stdout.trim()
    }
    shaRes = await runExec("git", ["-C", cachedDir, "rev-parse", "--verify", "HEAD"], {
      timeoutMs: 5_000,
      env
    })
  }
  const sha = shaRes.ok ? shaRes.stdout.trim() : ""
  if (!/^[0-9a-f]{40}$/i.test(sha)) return false

  const sessionExec = { env, uid: iso?.uid, gid: iso?.gid }
  try {
    fs.mkdirSync(targetDir, { recursive: true })
    chownSessionPath(iso, targetDir)
    const initRes = await runExec("git", ["init", "-q", "-b", branch, targetDir], {
      timeoutMs: 10_000,
      ...sessionExec
    })
    if (!initRes.ok) throw new Error("git init failed")

    const infoDir = path.join(targetDir, ".git", "objects", "info")
    fs.mkdirSync(infoDir, { recursive: true })
    const altPath = path.join(infoDir, "alternates")
    fs.writeFileSync(altPath, `${objectsDir}\n`, "utf8")
    chownSessionPath(iso, infoDir)
    chownSessionPath(iso, altPath)

    const cachedShallow = path.join(cachedDir, ".git", "shallow")
    if (fs.existsSync(cachedShallow)) {
      const targetShallow = path.join(targetDir, ".git", "shallow")
      fs.copyFileSync(cachedShallow, targetShallow)
      chownSessionPath(iso, targetShallow)
    }

    const r1 = await runExec("git", ["-C", targetDir, "remote", "add", "origin", remoteUrl], {
      timeoutMs: 5_000,
      ...sessionExec
    })
    const r2 = await runExec("git", ["-C", targetDir, "config", `branch.${branch}.remote`, "origin"], {
      timeoutMs: 5_000,
      ...sessionExec
    })
    const r3 = await runExec(
      "git",
      ["-C", targetDir, "config", `branch.${branch}.merge`, `refs/heads/${branch}`],
      { timeoutMs: 5_000, ...sessionExec }
    )
    const [r4, r5] = await Promise.all([
      runExec("git", ["-C", targetDir, "update-ref", `refs/heads/${branch}`, sha], {
        timeoutMs: 5_000,
        ...sessionExec
      }),
      runExec("git", ["-C", targetDir, "update-ref", `refs/remotes/origin/${branch}`, sha], {
        timeoutMs: 5_000,
        ...sessionExec
      })
    ])
    if (!r1.ok || !r2.ok || !r3.ok || !r4.ok || !r5.ok) {
      throw new Error("git ref/remote setup failed")
    }

    const checkoutRes = await runExec("git", ["-C", targetDir, "checkout", "-q", "-f", branch], {
      timeoutMs: 30_000,
      ...sessionExec
    })
    if (!checkoutRes.ok) throw new Error(`git checkout failed: ${checkoutRes.stderr}`)
    return true
  } catch {
    try {
      fs.rmSync(targetDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
    return false
  }
}

const hydrateSingleRepo = async (
  sessionId: string,
  sessionCwd: string,
  repo: RepoSpec,
  cacheMap: Map<string, string>,
  auth?: GitAuthPayload,
  onStage?: (stage: "cloning" | "syncing" | "seeding") => void
): Promise<boolean> => {
  const iso = sessionIsolation.getSession(sessionId)
  const targetDir = path.join(sessionCwd, repo.dir)
  const env = sessionGitEnv(sessionId, auth)
  const sessionExec = { env, uid: iso?.uid, gid: iso?.gid }
  const cachedDir = cacheMap.get(repo.slug.toLowerCase())
  if (fs.existsSync(path.join(targetDir, ".git"))) {
    await configureRepoIdentity(targetDir, auth, env, iso)
    if (willSeedCachedCoaxBin(cachedDir, targetDir)) {
      onStage?.("seeding")
      seedCachedCoaxBin(cachedDir, targetDir, iso)
    }
    return true
  }
  const remoteUrl = `https://github.com/${repo.slug}.git`

  if (cachedDir && fs.existsSync(path.join(cachedDir, ".git"))) {
    const targetRef = repo.ref || "main"
    // Refresh the shared /workspace-cache repo once per TTL so every session hydrates
    // latest origin HEAD via alternates with ZERO duplicate packfile bytes in tmpfs.
    if (auth || targetRef !== "main") {
      onStage?.("syncing")
      await refreshCachedRepo(cachedDir, repo.slug, targetRef, env)
    }
    onStage?.("cloning")
    let hydrated = await hydrateFromCachedRepoZeroCopy(
      cachedDir,
      targetDir,
      targetRef,
      remoteUrl,
      env,
      iso
    )
    if (!hydrated) {
      const cloneArgs = ["clone", "--local", "--shared", "--quiet"]
      if (targetRef.length > 0) {
        cloneArgs.push("--branch", targetRef)
      }
      cloneArgs.push(cachedDir, targetDir)
      let cloned = await runExec("git", cloneArgs, { timeoutMs: 30_000, ...sessionExec })
      if (!cloned.ok && targetRef.length > 0) {
        cloned = await runExec(
          "git",
          ["clone", "--local", "--shared", "--quiet", cachedDir, targetDir],
          { timeoutMs: 30_000, ...sessionExec }
        )
      }
      if (cloned.ok) {
        await runExec("git", ["-C", targetDir, "remote", "set-url", "origin", remoteUrl], {
          timeoutMs: 5_000,
          ...sessionExec
        })
        hydrated = true
      }
    }
    if (hydrated) {
      await configureRepoIdentity(targetDir, auth, env, iso)
      if (willSeedCachedCoaxBin(cachedDir, targetDir)) {
        onStage?.("seeding")
        seedCachedCoaxBin(cachedDir, targetDir, iso)
      }
      return true
    }
  }

  // On-demand shallow clone from GitHub for any user-specified repository not in warm cache.
  onStage?.("syncing")
  const args = ["clone", "--depth=1", "--single-branch", "--quiet"]
  if (repo.ref && repo.ref.length > 0) {
    args.push("--branch", repo.ref)
  }
  args.push(remoteUrl, targetDir)
  const res = await runExec("git", args, { timeoutMs: 60_000, ...sessionExec })
  if (res.ok) {
    await configureRepoIdentity(targetDir, auth, env, iso)
    return true
  }

  // Fallback without --branch in case default branch is not `main` (e.g. `master`).
  if (repo.ref === "main") {
    const retry = await runExec(
      "git",
      ["clone", "--depth=1", "--single-branch", "--quiet", remoteUrl, targetDir],
      { timeoutMs: 60_000, ...sessionExec }
    )
    if (retry.ok) {
      await configureRepoIdentity(targetDir, auth, env, iso)
    }
    return retry.ok
  }
  return false
}

const canUseConvexForAccount = (accountId: string): boolean =>
  convexBridge !== null && accountId.trim().startsWith("acct_")

const isBridgePersisting = (live: LiveSandboxWorker): boolean =>
  live.accountId.length > 0 && (canUseConvexForAccount(live.accountId) || live.callbackUrl.length > 0)

const resolveDesktopHostInSummaries = (
  summaries: ReadonlyArray<ConvexDesktopHostSummary>,
  selectorRaw?: string
): { readonly ok: true; readonly summary: ConvexDesktopHostSummary } | { readonly ok: false; readonly code: string; readonly error: string } => {
  const selector = (selectorRaw ?? "").trim()
  if (selector.length === 0) {
    const preferred = summaries.find(
      (s) =>
        s.online &&
        s.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, summary: preferred }
    const anyOnline = summaries.find((s) => s.online)
    if (anyOnline) return { ok: true, summary: anyOnline }
    return { ok: false, code: "offline", error: "No online desktop hosts available for this account." }
  }
  const lower = selector.toLowerCase()
  const exactId = summaries.find((s) => s.host.hostId === selector)
  if (exactId) return { ok: true, summary: exactId }
  const exactName = summaries.filter(
    (s) => s.host.label.toLowerCase() === lower || s.host.hostname.toLowerCase() === lower
  )
  if (exactName.length === 1) return { ok: true, summary: exactName[0]! }
  const prefix = summaries.filter((s) => s.host.hostId.toLowerCase().startsWith(lower))
  if (prefix.length === 1) return { ok: true, summary: prefix[0]! }
  const sub = summaries.filter(
    (s) =>
      s.host.label.toLowerCase().includes(lower) || s.host.hostname.toLowerCase().includes(lower)
  )
  if (sub.length === 1) return { ok: true, summary: sub[0]! }
  if (exactName.length > 1 || prefix.length > 1 || sub.length > 1) {
    return { ok: false, code: "malformed", error: `Ambiguous desktop host selector "${selector}".` }
  }
  return { ok: false, code: "not_found", error: `Desktop host "${selector}" not found.` }
}

const mapConvexDesktopSummaryToCliHost = (s: ConvexDesktopHostSummary) => ({
  id: s.host.hostId,
  label: s.host.label,
  hostname: s.host.hostname,
  platform: s.host.platform,
  arch: s.host.arch,
  generation: s.host.generation,
  epoch: s.host.epoch,
  online: s.online,
  lastSeenMs: s.host.lastSeenMs,
  workspaceRoots: s.host.workspaceRoots,
  capabilities: s.host.capabilities,
  activeGrants: s.activeGrants.map((g) => ({
    id: g.grantId,
    hostId: g.hostId,
    epoch: g.epoch,
    rights: g.rights,
    workspaceRoots: g.workspaceRoots,
    issuedAtMs: g.issuedMs,
    expiresAtMs: g.expiresMs
  }))
})

const fetchLiveDesktopHosts = async (
  live: LiveSandboxWorker,
  opts?: { readonly bypassCache?: boolean | undefined }
): Promise<ReadonlyArray<ConnectedDesktopSummary>> => {
  if (!live.accountId) return []
  if (!opts?.bypassCache) {
    const cached = desktopHostsCache.get(live.accountId)
    if (cached && Date.now() - cached.fetchedAtMs < DESKTOP_HOSTS_CACHE_TTL_MS) {
      return cached.hosts
    }
  }
  const cacheAndReturn = (hosts: ReadonlyArray<ConnectedDesktopSummary>) => {
    desktopHostsCache.set(live.accountId, { hosts, fetchedAtMs: Date.now() })
    return hosts
  }
  if (canUseConvexForAccount(live.accountId) && convexBridge) {
    try {
      const summaries = await convexBridge.listDesktopHosts(live.accountId)
      return cacheAndReturn(
        summaries.map((s) => ({
          id: s.host.hostId,
          label: s.host.label,
          hostname: s.host.hostname,
          platform: s.host.platform,
          arch: s.host.arch,
          online: s.online,
          workspaceRoots: s.host.workspaceRoots,
          capabilities: s.host.capabilities
        }))
      )
    } catch {
      // fall through to control-plane HTTP fallback if available
    }
  }
  const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
  if (!cpOrigin) return []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1500)
  try {
    const res = await fetch(
      `${cpOrigin}/api/internal/desktop/hosts?accountId=${encodeURIComponent(live.accountId)}`,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        signal: controller.signal
      }
    )
    if (!res.ok) return []
    const parsed = (await res.json()) as { hosts?: ReadonlyArray<Record<string, unknown>> }
    const rawHosts = Array.isArray(parsed.hosts) ? parsed.hosts : []
    return cacheAndReturn(
      rawHosts.map((h) => ({
        id: typeof h["id"] === "string" ? h["id"] : "",
        label: typeof h["label"] === "string" ? h["label"] : "",
        hostname: typeof h["hostname"] === "string" ? h["hostname"] : "",
        platform: typeof h["platform"] === "string" ? h["platform"] : "",
        arch: typeof h["arch"] === "string" ? h["arch"] : "",
        online: Boolean(h["online"]),
        workspaceRoots: Array.isArray(h["workspaceRoots"])
          ? h["workspaceRoots"].filter((r): r is string => typeof r === "string")
          : [],
        capabilities: Array.isArray(h["capabilities"])
          ? h["capabilities"].filter((c): c is string => typeof c === "string")
          : undefined
      }))
    )
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

const writeWorkspaceManifest = async (
  sessionCwd: string,
  repos: ReadonlyArray<RepoSpec>,
  env: NodeJS.ProcessEnv,
  desktopHosts?: ReadonlyArray<ConnectedDesktopSummary>,
  manifestOpts?: WorkspaceManifestOptions,
  iso?: SessionIsolationContext
) => {
  const summaries: Array<HydratedRepoSummary> = []
  for (const repo of repos) {
    const dirPath = path.join(sessionCwd, repo.dir)
    if (!fs.existsSync(path.join(dirPath, ".git"))) continue
    const [branchRes, headRes] = await Promise.all([
      runExec("git", ["-C", dirPath, "rev-parse", "--abbrev-ref", "HEAD"], {
        timeoutMs: 5_000,
        env,
        uid: iso?.uid,
        gid: iso?.gid
      }),
      runExec("git", ["-C", dirPath, "log", "-1", "--format=%h %s"], {
        timeoutMs: 5_000,
        env,
        uid: iso?.uid,
        gid: iso?.gid
      })
    ])
    summaries.push({
      dir: repo.dir,
      slug: repo.slug,
      branch: branchRes.ok ? branchRes.stdout.trim() : repo.ref || "main",
      head: headRes.ok ? headRes.stdout.trim().slice(0, 100) : ""
    })
  }
  const manifestPath = path.join(sessionCwd, "AGENTS.md")
  const content = formatWorkspaceManifest(sessionCwd, summaries, desktopHosts, manifestOpts)
  if (content.length > 0) {
    try {
      fs.writeFileSync(manifestPath, content, { encoding: "utf8", mode: 0o600 })
      chownSessionPath(iso, manifestPath, 0o600)
    } catch {
      // non-fatal manifest write failure
    }
  }
}

const prepareSessionRepos = async (
  live: LiveSandboxWorker,
  repos: ReadonlyArray<RepoSpec>,
  setupCommand?: string,
  gitAuth?: GitAuthPayload,
  opts?: {
    readonly skipManifest?: boolean | undefined
    readonly onPhase?: ((phase: string, label: string, detail?: string) => void) | undefined
  }
): Promise<ReadonlyArray<string>> => {
  const existing = inflightHydration.get(live.sessionId)
  if (existing) {
    await existing
  }
  if (gitAuth) {
    writeSessionGitAuth(live.sessionId, gitAuth)
  }
  const iso = sessionIsolation.getSession(live.sessionId)
  const missing = repos.filter(
    (r) => !live.hydratedDirs.has(r.dir) && !fs.existsSync(path.join(live.cwd, r.dir, ".git"))
  )
  const shouldRunSetup =
    typeof setupCommand === "string" && setupCommand.trim().length > 0 && !live.setupRan

  const env = sessionGitEnv(live.sessionId, gitAuth)
  const nextAuthSig = gitAuth ? `${gitAuth.login}\0${gitAuth.name}\0${gitAuth.email}` : ""

  // Refresh git author identity on already-hydrated repos only when identity changed.
  if (gitAuth && missing.length === 0 && nextAuthSig !== live.gitAuthSig) {
    await Promise.all(
      repos
        .filter((r) => fs.existsSync(path.join(live.cwd, r.dir, ".git")))
        .map((r) => configureRepoIdentity(path.join(live.cwd, r.dir), gitAuth, env, iso))
    )
    live.gitAuthSig = nextAuthSig
  }

  if (missing.length === 0 && !shouldRunSetup) {
    if (!opts?.skipManifest && repos.length > 0 && !fs.existsSync(path.join(live.cwd, "AGENTS.md"))) {
      await writeWorkspaceManifest(live.cwd, repos, env, undefined, undefined, iso)
    }
    return repos.map((r) => r.dir).filter((d) => fs.existsSync(path.join(live.cwd, d, ".git")))
  }

  const work = (async () => {
    const releaseSlot = await acquireHydrationSlot(() => {
      opts?.onPhase?.(
        "queued_workspace",
        "Waiting for workspace slot…",
        missing.map((r) => r.dir).join(", ")
      )
    })
    try {
      await reclaimMemoryPressure(live.sessionId, PRE_HYDRATE_MEMORY_PCT)
      const cacheMap = await scanCachedRepos()
      const cloningDirs = new Set<string>()
      const syncingDirs = new Set<string>()
      const seedingDirs = new Set<string>()
      const publishRepoPhase = () => {
        if (cloningDirs.size > 0 && syncingDirs.size > 0) {
          opts?.onPhase?.(
            "hydrating_repos",
            "Preparing repositories…",
            `cloning ${Array.from(cloningDirs).join(", ")} · syncing ${Array.from(syncingDirs).join(", ")}`
          )
        } else if (syncingDirs.size > 0) {
          opts?.onPhase?.(
            "syncing_repos",
            "Syncing latest commits from GitHub…",
            Array.from(syncingDirs).join(", ")
          )
        } else if (cloningDirs.size > 0) {
          opts?.onPhase?.(
            "cloning_repos",
            "Cloning repositories…",
            Array.from(cloningDirs).join(", ")
          )
        } else if (seedingDirs.size > 0) {
          opts?.onPhase?.(
            "seeding_toolchain",
            "Preparing Coax toolchain…",
            Array.from(seedingDirs).join(", ")
          )
        }
      }
      await Promise.all(
        missing.map(async (repo) => {
          try {
            const ok = await hydrateSingleRepo(
              live.sessionId,
              live.cwd,
              repo,
              cacheMap,
              gitAuth,
              (stage) => {
                cloningDirs.delete(repo.dir)
                syncingDirs.delete(repo.dir)
                seedingDirs.delete(repo.dir)
                if (stage === "cloning") cloningDirs.add(repo.dir)
                else if (stage === "syncing") syncingDirs.add(repo.dir)
                else if (stage === "seeding") seedingDirs.add(repo.dir)
                publishRepoPhase()
              }
            )
            if (ok) live.hydratedDirs.add(repo.dir)
          } finally {
            cloningDirs.delete(repo.dir)
            syncingDirs.delete(repo.dir)
            seedingDirs.delete(repo.dir)
            publishRepoPhase()
          }
        })
      )
      if (gitAuth) {
        live.gitAuthSig = nextAuthSig
      }
      if (!opts?.skipManifest) {
        await writeWorkspaceManifest(live.cwd, repos, env, undefined, undefined, iso)
      }
      if (shouldRunSetup && setupCommand) {
        live.setupRan = true
        opts?.onPhase?.("running_setup", "Running setup command…", setupCommand.trim().slice(0, 60))
        await runExec("bash", ["-lc", setupCommand], {
          cwd: live.cwd,
          timeoutMs: 60_000,
          env,
          uid: iso?.uid,
          gid: iso?.gid
        })
      }
      return repos.map((r) => r.dir).filter((d) => fs.existsSync(path.join(live.cwd, d, ".git")))
    } finally {
      releaseSlot()
    }
  })()

  inflightHydration.set(live.sessionId, work)
  try {
    return await work
  } finally {
    if (inflightHydration.get(live.sessionId) === work) {
      inflightHydration.delete(live.sessionId)
    }
  }
}

const checkAuth = (req: http.IncomingMessage): boolean => {
  if (TOKEN.length === 0) return true
  const custom = req.headers["x-oa-sandbox-token"]
  const customVal = typeof custom === "string" ? custom.trim() : ""
  const authHeader = req.headers.authorization ?? ""
  const bearerVal = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  const candidate = customVal.length > 0 ? customVal : bearerVal
  if (candidate.length === 0) return false
  const got = Buffer.from(candidate)
  const expected = Buffer.from(TOKEN)
  return got.length === expected.length && timingSafeEqual(got, expected)
}

const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      raw += chunk
      if (raw.length > 8 * 1024 * 1024) {
        reject(new Error("Request body too large"))
      }
    })
    req.on("end", () => {
      if (raw.trim().length === 0) return resolve({})
      try {
        const parsed = JSON.parse(raw) as unknown
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new Error("Expected JSON object"))
        } else {
          resolve(parsed as Record<string, unknown>)
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
    req.on("error", reject)
  })

const removeClient = (live: LiveSandboxWorker, client: http.ServerResponse) => {
  live.clients.delete(client)
  if (live.primaryClient === client) {
    live.primaryClient = null
  }
}

const broadcastLine = (live: LiveSandboxWorker, line: string) => {
  const framed = line.endsWith("\n") ? line : `${line}\n`
  for (const client of Array.from(live.clients)) {
    if (client.writableEnded || client.destroyed) {
      removeClient(live, client)
      continue
    }
    try {
      client.write(framed)
    } catch {
      removeClient(live, client)
    }
  }
}

const discoverSessionRepoDirs = (live: LiveSandboxWorker): ReadonlyArray<string> => {
  const dirs = new Set<string>()
  for (const r of live.activeRepos) {
    if (isSafeRepoDir(r.dir) && fs.existsSync(path.join(live.cwd, r.dir, ".git"))) {
      dirs.add(r.dir)
    }
  }
  for (const d of live.hydratedDirs) {
    if (isSafeRepoDir(d) && fs.existsSync(path.join(live.cwd, d, ".git"))) {
      dirs.add(d)
    }
  }
  try {
    for (const entry of fs.readdirSync(live.cwd, { withFileTypes: true })) {
      if (entry.isDirectory() && isSafeRepoDir(entry.name)) {
        if (fs.existsSync(path.join(live.cwd, entry.name, ".git"))) {
          dirs.add(entry.name)
        }
      }
    }
  } catch {
    // ignore scan failure
  }
  return Array.from(dirs).slice(0, 8)
}

const captureWorkspaceCheckpoint = async (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Promise<WorkspaceCheckpoint> => {
  const repoDirs = discoverSessionRepoDirs(live)
  const env = buildSanitizedChildEnv(process.env, { GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" })
  const repos: Array<RepoWorkspaceCheckpoint> = []
  let totalBytes = 0

  for (const dir of repoDirs) {
    const repoPath = path.join(live.cwd, dir)
    const [branchRes, headRes, diffRes, untrackedRes] = await Promise.all([
      runExec("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 2_500, env }),
      runExec("git", ["-C", repoPath, "rev-parse", "HEAD"], { timeoutMs: 2_500, env }),
      runExec("git", ["-C", repoPath, "diff", "--no-color", "--no-ext-diff", "HEAD"], { timeoutMs: 3_000, env }),
      runExec("git", ["-C", repoPath, "ls-files", "--others", "--exclude-standard"], { timeoutMs: 2_500, env })
    ])

    let patch = diffRes.ok ? diffRes.stdout : ""
    let truncated = false
    const patchBytes = Buffer.byteLength(patch, "utf8")
    if (totalBytes + patchBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
      patch = ""
      truncated = true
    } else {
      totalBytes += patchBytes
    }

    const untrackedFiles: Array<RepoUntrackedFile> = []
    if (untrackedRes.ok && untrackedRes.stdout.length > 0) {
      const paths = untrackedRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, CHECKPOINT_MAX_UNTRACKED_FILES)
      for (const relPath of paths) {
        if (!isSafeRelativeFilePath(relPath)) continue
        const fullPath = path.join(repoPath, relPath)
        try {
          const stat = fs.statSync(fullPath)
          if (!stat.isFile()) continue
          if (stat.size > CHECKPOINT_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const raw = fs.readFileSync(fullPath)
          if (raw.includes(0)) continue // skip binary files
          const content = raw.toString("utf8")
          const contentBytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + contentBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += contentBytes
          untrackedFiles.push({ path: relPath, content })
        } catch {
          // ignore unreadable transient files
        }
      }
    }

    if (patch.length > 0 || untrackedFiles.length > 0 || truncated) {
      repos.push({
        dir,
        branch: branchRes.ok ? branchRes.stdout.trim() : "",
        headSha: headRes.ok ? headRes.stdout.trim() : "",
        patch,
        untrackedFiles,
        ...(truncated ? { truncated: true } : {})
      })
    }
  }

  return {
    version: 1,
    capturedAtMs: Date.now(),
    reason,
    repos
  }
}

const sendWorkspaceCheckpoint = async (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Promise<boolean> => {
  if (live.checkpointing) {
    if (reason !== "shutdown") return false
    const waitUntil = Date.now() + 1_500
    while (live.checkpointing && Date.now() < waitUntil) {
      await new Promise((r) => setTimeout(r, 50))
    }
    if (live.checkpointing) return false
  }
  if (live.accountId.length === 0 || live.currentTurnId.length === 0) return false
  const useConvex = canUseConvexForAccount(live.accountId) && convexBridge !== null
  if (
    !useConvex &&
    live.callbackUrl.length === 0 &&
    DEFAULT_CALLBACK_URL.length === 0 &&
    !(process.env["OA_CONTROL_PLANE_ORIGIN"] ?? "").trim()
  ) {
    return false
  }
  live.checkpointing = true
  try {
    const checkpoint = await captureWorkspaceCheckpoint(live, reason)
    live.dirtySinceCheckpoint = false
    if (checkpoint.repos.length === 0 && reason === "periodic") return true
    if (useConvex && convexBridge) {
      await convexBridge.updateTurnCheckpoint({
        accountId: live.accountId,
        turnId: live.currentTurnId,
        workspace: checkpoint
      })
      return true
    }
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    if (!cpOrigin) return false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4_000)
    try {
      const res = await fetch(`${cpOrigin}/api/internal/sandbox/checkpoint`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify({
          accountId: live.accountId,
          conversation: live.sessionId,
          turn: live.currentTurnId,
          checkpoint
        }),
        signal: controller.signal
      })
      return res.ok
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return false
  } finally {
    live.checkpointing = false
  }
}

const scheduleWorkspaceCheckpoint = (live: LiveSandboxWorker) => {
  if (live.shuttingDown || !live.running) return
  if (live.accountId.length === 0) return
  if (!canUseConvexForAccount(live.accountId) && live.callbackUrl.length === 0) return
  live.dirtySinceCheckpoint = true
  if (live.checkpointTimer !== null) return
  live.checkpointTimer = setTimeout(() => {
    live.checkpointTimer = null
    if (!live.dirtySinceCheckpoint || !live.running || live.shuttingDown) return
    void sendWorkspaceCheckpoint(live, "periodic")
  }, CHECKPOINT_DEBOUNCE_MS)
}

/**
 * Serialized, async per-thread hidden-ref checkpoint capture lane.
 * Writes `refs/openagents/checkpoints/<sessionId>/<turnId>` (or `baseline`)
 * via an isolated temp GIT_INDEX_FILE without blocking turn completion, and
 * indexes the resulting ref on Convex `turns`.
 */
const enqueueTurnGitCheckpoint = (
  live: LiveSandboxWorker,
  turnId: string,
  isBaseline: boolean
): Promise<void> => {
  if (live.shuttingDown) return Promise.resolve()
  const run = live.gitCheckpointQueue.then(async () => {
    if (live.shuttingDown) return
    try {
      const iso = sessionIsolation.getSession(live.sessionId)
      const captured = await runWithWorkspaceExecContext(iso, () =>
        captureGitCheckpointAtRoot(live.cwd, {
          threadId: live.sessionId,
          turnId: isBaseline ? CHECKPOINT_BASELINE_TURN : turnId,
          isBaseline,
          source: "cloud_sandbox",
          knownRepos: discoverSessionRepoDirs(live)
        })
      )
      if (isBaseline || captured.status !== "ready" || captured.repos.length === 0) {
        return
      }
      const gitCheckpoint: TurnGitCheckpoint = {
        ref: captured.ref,
        ...(captured.baselineRef !== undefined ? { baselineRef: captured.baselineRef } : {}),
        capturedAtMs: captured.capturedAtMs,
        status: "ready",
        source: "cloud_sandbox",
        repos: captured.repos.map((r) => ({
          dir: r.dir,
          ref: r.ref,
          commitSha: r.commitSha,
          headSha: r.headSha,
          branch: r.branch,
          ...(r.fileCount !== undefined ? { fileCount: r.fileCount } : {}),
          ...(r.additions !== undefined ? { additions: r.additions } : {}),
          ...(r.deletions !== undefined ? { deletions: r.deletions } : {})
        }))
      }
      if (canUseConvexForAccount(live.accountId) && convexBridge) {
        await convexBridge.saveTurnGitCheckpoint({
          accountId: live.accountId,
          turnId,
          checkpointRef: captured.ref,
          gitCheckpoint
        })
      }
    } catch {
      // Checkpoint indexing is strictly best-effort and never fails the turn
    }
  })
  live.gitCheckpointQueue = run.catch(() => undefined)
  return run
}

const restoreWorkspaceCheckpoint = async (
  sessionCwd: string,
  checkpoint: WorkspaceCheckpoint,
  iso?: SessionIsolationContext
): Promise<{ readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }> => {
  const appliedRepos: Array<string> = []
  const failedRepos: Array<string> = []
  const env = buildSanitizedChildEnv(process.env, {
    ...(iso ? buildSessionIsolationEnv(iso) : {}),
    GIT_TERMINAL_PROMPT: "0",
    SSH_CONNECTION: "1"
  })

  for (const repo of checkpoint.repos) {
    if (!isSafeRepoDir(repo.dir)) continue
    const repoPath = path.resolve(sessionCwd, repo.dir)
    if (!repoPath.startsWith(`${path.resolve(sessionCwd)}${path.sep}`)) continue
    if (!fs.existsSync(path.join(repoPath, ".git"))) {
      failedRepos.push(repo.dir)
      continue
    }

    let ok = true
    if (repo.patch.length > 0) {
      const patchFile = path.join(
        iso?.tmpDir ?? "/tmp",
        `oa-ckpt-${randomBytes(8).toString("hex")}.patch`
      )
      try {
        fs.writeFileSync(patchFile, repo.patch, { encoding: "utf8", mode: 0o600 })
        chownSessionPath(iso, patchFile, 0o600)
        let applied = await runExec(
          "git",
          ["-C", repoPath, "apply", "--whitespace=nowarn", "--3way", patchFile],
          { timeoutMs: 10_000, env, uid: iso?.uid, gid: iso?.gid }
        )
        if (!applied.ok) {
          applied = await runExec(
            "git",
            ["-C", repoPath, "apply", "--whitespace=nowarn", patchFile],
            { timeoutMs: 10_000, env, uid: iso?.uid, gid: iso?.gid }
          )
        }
        if (!applied.ok) {
          ok = false
        }
      } catch {
        ok = false
      } finally {
        try {
          fs.rmSync(patchFile, { force: true })
        } catch {
          // ignore
        }
      }
    }

    for (const uf of repo.untrackedFiles) {
      if (!isSafeRelativeFilePath(uf.path)) continue
      const target = path.resolve(repoPath, uf.path)
      if (!target.startsWith(`${repoPath}${path.sep}`)) continue
      try {
        const parentDir = path.dirname(target)
        fs.mkdirSync(parentDir, { recursive: true })
        chownSessionTree(iso, parentDir)
        fs.writeFileSync(target, uf.content, "utf8")
        chownSessionPath(iso, target)
      } catch {
        ok = false
      }
    }

    if (ok) appliedRepos.push(repo.dir)
    else failedRepos.push(repo.dir)
  }

  return { appliedRepos, failedRepos }
}

const drainPersistQueue = async (live: LiveSandboxWorker, timeoutMs = 4_000): Promise<void> => {
  if (live.flushTimer !== null) {
    clearTimeout(live.flushTimer)
    live.flushTimer = null
    live.flushTimerDelayMs = 0
  }
  const deadline = Date.now() + timeoutMs
  while ((live.pendingPersist.length > 0 || live.flushing) && Date.now() < deadline) {
    if (!live.flushing && live.pendingPersist.length > 0) {
      await flushPersistQueue(live)
    } else {
      await new Promise((r) => setTimeout(r, 40))
    }
  }
}

/**
 * Computes the persistence flush delay for queued durable events (#14230 O1):
 * - Immediate (`0ms`) when a boundary/terminal event (`tool_call`, `tool_result`,
 *   `completed`, `cancelled`, `failed`, `approval`, `user_message`, `title`) is queued
 *   or when buffered delta bytes reach `PERSIST_DELTA_CHECKPOINT_BYTES`.
 * - Periodic checkpoint (`PERSIST_DELTA_CHECKPOINT_MS`, default 4s) when only streaming
 *   `text_delta`/`thinking_delta` segments are pending — keeping live SSE per-token while
 *   reducing durable Convex writes from O(tokens) to O(segments).
 * - Standard debounce (`PERSIST_DEBOUNCE_MS`, 250ms) for non-delta deferred events (`usage`, `tool_progress`).
 */
const computePersistFlushDelayMs = (
  pending: ReadonlyArray<PersistBatchItem>,
  immediate: boolean
): number | null => {
  if (pending.length === 0) return null
  if (immediate || pending.some((item) => item.immediate === true)) return 0
  let deltaOnly = true
  let totalDeltaBytes = 0
  for (const item of pending) {
    if (item.title !== undefined || item.event === undefined) {
      deltaOnly = false
      break
    }
    const kind = item.event["kind"]
    if (kind !== "text_delta" && kind !== "thinking_delta") {
      deltaOnly = false
      break
    }
    const text = typeof item.event["text"] === "string" ? item.event["text"] : ""
    totalDeltaBytes += Buffer.byteLength(text, "utf8")
  }
  if (deltaOnly) {
    return totalDeltaBytes >= PERSIST_DELTA_CHECKPOINT_BYTES ? 0 : PERSIST_DELTA_CHECKPOINT_MS
  }
  return PERSIST_DEBOUNCE_MS
}

const schedulePersistFlush = (live: LiveSandboxWorker, immediate: boolean) => {
  if (live.pendingPersist.length === 0) return
  if (!isBridgePersisting(live)) return
  if (live.flushing) return
  const delayMs = computePersistFlushDelayMs(live.pendingPersist, immediate)
  if (delayMs === null) return
  if (delayMs === 0) {
    if (live.flushTimer !== null) {
      clearTimeout(live.flushTimer)
      live.flushTimer = null
      live.flushTimerDelayMs = 0
    }
    void flushPersistQueue(live)
    return
  }
  if (live.flushTimer !== null && delayMs < live.flushTimerDelayMs) {
    clearTimeout(live.flushTimer)
    live.flushTimer = null
    live.flushTimerDelayMs = 0
  }
  if (live.flushTimer === null) {
    live.flushTimerDelayMs = delayMs
    live.flushTimer = setTimeout(() => {
      live.flushTimer = null
      live.flushTimerDelayMs = 0
      void flushPersistQueue(live)
    }, delayMs)
  }
}

const flushPersistBatchToConvex = async (
  live: LiveSandboxWorker,
  batch: Array<PersistBatchItem>
): Promise<{ readonly remaining: Array<PersistBatchItem>; readonly lastEventId: number; readonly error?: unknown }> => {
  if (!convexBridge) {
    return { remaining: batch, lastEventId: live.lastPersistedEventId }
  }
  let lastEventId = live.lastPersistedEventId
  for (let i = 0; i < batch.length; i += 1) {
    const item = batch[i]!
    try {
      if (item.title && item.title.length > 0) {
        await convexBridge
          .updateConversationMeta({
            accountId: item.accountId,
            externalId: live.sessionId,
            title: item.title
          })
          .catch(() => undefined)
      }
      if (item.event) {
        const ev = item.event
        const kind = asString(ev["kind"])
        if (kind === "thinking_delta" || kind === "text_delta") {
          if (live.convexDeltaTurnId !== item.turnId) {
            live.convexDeltaTurnId = item.turnId
            live.convexDeltaSeq = 0
          }
          const deltaText = asString(ev["text"])
          const startSeq = live.convexDeltaSeq + 1
          const chunkCount = splitUtf8ByCap(deltaText, CONVEX_INLINE_EVENT_CAP_BYTES).length
          live.convexDeltaSeq += chunkCount
          await convexBridge.appendStreamDelta({
            accountId: item.accountId,
            conversationId: live.sessionId,
            turnId: item.turnId,
            kind,
            text: deltaText,
            deltaSeq: startSeq
          })
          live.hasUncompactedConvexDeltas = true
        } else {
          if (
            (kind === "completed" || kind === "failed" || kind === "cancelled") &&
            (live.hasUncompactedConvexDeltas || live.convexDeltaTurnId === item.turnId)
          ) {
            const compacted = await convexBridge.compactStreamDeltas({
              accountId: item.accountId,
              conversationId: live.sessionId,
              turnId: item.turnId,
              compute: "sandbox",
              model: item.model || undefined,
              sourceDevice: "cloud-sandbox",
              workspace: item.workspace || undefined
            })
            if (compacted.lastEventSeq > lastEventId) {
              lastEventId = compacted.lastEventSeq
            }
            live.hasUncompactedConvexDeltas = false
          }

          const rawUsage = ev["usage"]
          const usageObj =
            typeof rawUsage === "object" && rawUsage !== null && !Array.isArray(rawUsage)
              ? (rawUsage as Record<string, unknown>)
              : null
          const explicitCostMsat = asNumber(ev["costMsat"])
          const resolvedCostMsat =
            explicitCostMsat > 0
              ? Math.trunc(explicitCostMsat)
              : kind === "usage" && usageObj !== null
                ? usdMicrosToCostMsat(
                    computeEventBillingCostMicros(
                      { providerAccountId: live.providerAccountId, model: item.model || live.model },
                      usageObj
                    )
                  )
                : 0
          const doc = await convexBridge.appendTurnEvent({
            accountId: item.accountId,
            conversationId: live.sessionId,
            turnId: item.turnId,
            kind,
            text: typeof ev["text"] === "string" ? ev["text"] : undefined,
            toolId: typeof ev["toolId"] === "string" ? ev["toolId"] : undefined,
            toolName: typeof ev["toolName"] === "string" ? ev["toolName"] : undefined,
            toolArgs: typeof ev["toolArgs"] === "string" ? ev["toolArgs"] : undefined,
            diff: typeof ev["diff"] === "string" ? ev["diff"] : undefined,
            failed: typeof ev["failed"] === "boolean" ? ev["failed"] : undefined,
            approvalStatus: typeof ev["approvalStatus"] === "string" ? ev["approvalStatus"] : undefined,
            ticket: typeof ev["ticket"] === "number" ? ev["ticket"] : undefined,
            question: typeof ev["question"] === "boolean" ? ev["question"] : undefined,
            options: Array.isArray(ev["options"])
              ? ev["options"].filter((o): o is string => typeof o === "string")
              : undefined,
            compute: "sandbox",
            model: item.model || undefined,
            costMsat: resolvedCostMsat,
            sourceDevice: "cloud-sandbox",
            workspace: item.workspace || undefined,
            usage: usageObj
              ? {
                  input: asNumber(usageObj["input"]),
                  output: asNumber(usageObj["output"]),
                  cacheRead: asNumber(usageObj["cacheRead"]),
                  cacheWrite: asNumber(usageObj["cacheWrite"]),
                  reasoning: asNumber(usageObj["reasoning"]),
                  ...(typeof usageObj["ttftMs"] === "number" ? { ttftMs: usageObj["ttftMs"] } : {}),
                  ...(typeof usageObj["decodeMs"] === "number" ? { decodeMs: usageObj["decodeMs"] } : {}),
                  ...(typeof usageObj["costUsdMicros"] === "number" &&
                  Number.isFinite(usageObj["costUsdMicros"])
                    ? { costUsdMicros: Math.max(0, Math.trunc(usageObj["costUsdMicros"])) }
                    : resolvedCostMsat > 0
                      ? { costUsdMicros: resolvedCostMsat }
                      : {})
                }
              : undefined,
            stopReason: typeof ev["stopReason"] === "string" ? ev["stopReason"] : undefined,
            createdMs: typeof ev["createdAtMs"] === "number" ? ev["createdAtMs"] : Date.now()
          })
          if (typeof doc?.sequence === "number" && doc.sequence > lastEventId) {
            lastEventId = doc.sequence
          }
        }
      }
      for (const entry of item.historyEntries) {
        entry.persistedEventId = lastEventId > 0 ? lastEventId : 1
      }
    } catch (err) {
      if (err instanceof ConvexBridgeError && !err.retryable) {
        console.error(
          `[bridge] convex persist rejected (${err.status}) session=${live.sessionId} path=${err.path}: ${err.message.slice(0, 200)}`
        )
        continue
      }
      return { remaining: batch.slice(i), lastEventId, error: err }
    }
  }
  return { remaining: [], lastEventId }
}

const flushPersistQueue = async (live: LiveSandboxWorker): Promise<void> => {
  if (live.flushing || live.pendingPersist.length === 0) return
  if (!isBridgePersisting(live)) return
  live.flushing = true

  // Drain a contiguous slice sharing the same (accountId, turnId) so each callback
  // request maps cleanly to one atomic idempotent sync operation.
  const head = live.pendingPersist[0]!
  let takeCount = 1
  while (takeCount < live.pendingPersist.length && takeCount < 32) {
    const next = live.pendingPersist[takeCount]!
    if (next.accountId !== head.accountId || next.turnId !== head.turnId) break
    takeCount += 1
  }
  // If an immediate non-delta event (e.g. `user_message`, `started`, `tool_result`) triggered
  // this flush while a fresh streaming delta just started accumulating behind it, leave the
  // trailing partial delta in `pendingPersist` so subsequent tokens keep coalescing into one
  // segment until the next boundary or checkpoint (#14230 O1).
  if (takeCount > 1 && live.running && !live.shuttingDown) {
    const tailItem = live.pendingPersist[takeCount - 1]!
    const tailKind = tailItem.event?.["kind"]
    if (
      tailItem.title === undefined &&
      tailItem.immediate !== true &&
      (tailKind === "text_delta" || tailKind === "thinking_delta") &&
      Buffer.byteLength(asString(tailItem.event?.["text"]), "utf8") < PERSIST_DELTA_CHECKPOINT_BYTES
    ) {
      takeCount -= 1
    }
  }
  const batch = live.pendingPersist.splice(0, takeCount)
  const firstSeq = batch[0]!.seq
  const lastSeq = batch[batch.length - 1]!.seq
  const operation = `sbx_${BRIDGE_BOOT_ID}_${head.turnId}_${firstSeq}_${lastSeq}`

  if (canUseConvexForAccount(head.accountId)) {
    const result = await flushPersistBatchToConvex(live, batch)
    if (result.lastEventId > live.lastPersistedEventId) {
      live.lastPersistedEventId = result.lastEventId
    }
    if (result.remaining.length === 0) {
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
      return
    }
    live.flushRetries += 1
    if (live.flushRetries <= PERSIST_MAX_RETRIES) {
      live.pendingPersist.unshift(...result.remaining)
      const delayMs = Math.min(15_000, 500 * Math.pow(2, live.flushRetries - 1))
      console.warn(
        `[bridge] convex persist failed (attempt ${live.flushRetries}/${PERSIST_MAX_RETRIES}) session=${live.sessionId}: ${result.error instanceof Error ? result.error.message : String(result.error)}`
      )
      live.flushing = false
      live.flushTimerDelayMs = delayMs
      live.flushTimer = setTimeout(() => {
        live.flushTimer = null
        live.flushTimerDelayMs = 0
        void flushPersistQueue(live)
      }, delayMs)
    } else {
      console.error(
        `[bridge] convex persist exhausted retries session=${live.sessionId} op=${operation}: ${result.error instanceof Error ? result.error.message : String(result.error)}`
      )
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
    }
    return
  }

  if (live.callbackUrl.length === 0) {
    live.flushing = false
    return
  }

  const events: Array<Record<string, unknown>> = []
  let title: string | undefined = undefined
  for (const item of batch) {
    if (item.title && item.title.length > 0) title = item.title
    if (item.event) events.push(item.event)
  }

  const payload = {
    accountId: head.accountId,
    conversation: live.sessionId,
    turn: head.turnId,
    operation,
    model: head.model,
    workspace: head.workspace,
    ...(live.providerAccountId ? { providerAccountId: live.providerAccountId } : {}),
    ...(title !== undefined ? { title } : {}),
    events
  }

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    let res: Response
    try {
      res = await fetch(live.callbackUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }

    if (res.ok) {
      let lastEventId = live.lastPersistedEventId
      try {
        const data = (await res.json()) as { lastEventId?: unknown }
        if (typeof data.lastEventId === "number" && Number.isFinite(data.lastEventId)) {
          lastEventId = data.lastEventId
        }
      } catch {
        // ignore non-json response body
      }
      if (lastEventId > live.lastPersistedEventId) {
        live.lastPersistedEventId = lastEventId
      }
      for (const item of batch) {
        for (const entry of item.historyEntries) {
          entry.persistedEventId = lastEventId > 0 ? lastEventId : 1
        }
      }
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
      return
    }

    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      const bodyText = await res.text().catch(() => "")
      console.error(
        `[bridge] persist callback rejected (${res.status}) session=${live.sessionId} op=${operation}: ${bodyText.slice(0, 200)}`
      )
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
      return
    }

    throw new Error(`HTTP ${res.status}`)
  } catch (err) {
    live.flushRetries += 1
    if (live.flushRetries <= PERSIST_MAX_RETRIES) {
      live.pendingPersist.unshift(...batch)
      const delayMs = Math.min(15_000, 500 * Math.pow(2, live.flushRetries - 1))
      console.warn(
        `[bridge] persist callback failed (attempt ${live.flushRetries}/${PERSIST_MAX_RETRIES}) session=${live.sessionId}: ${err instanceof Error ? err.message : String(err)}`
      )
      live.flushing = false
      live.flushTimerDelayMs = delayMs
      live.flushTimer = setTimeout(() => {
        live.flushTimer = null
        live.flushTimerDelayMs = 0
        void flushPersistQueue(live)
      }, delayMs)
    } else {
      console.error(
        `[bridge] persist callback exhausted retries session=${live.sessionId} op=${operation}: ${err instanceof Error ? err.message : String(err)}`
      )
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
    }
  }
}

const shortModelName = (raw: string): string | undefined => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.includes("/") ? trimmed.slice(trimmed.indexOf("/") + 1) : trimmed
}

const emitPhase = (
  live: LiveSandboxWorker,
  phase: string,
  label: string,
  detail?: string
) => {
  const cleanLabel = label.trim()
  if (cleanLabel.length === 0) return
  const cleanDetail = detail?.trim() || undefined
  const key = `${phase}\0${cleanLabel}\0${cleanDetail ?? ""}`
  if (live.lastPhaseKey === key) return
  live.lastPhaseKey = key
  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "phase",
      phase,
      label: cleanLabel,
      ...(cleanDetail !== undefined ? { detail: cleanDetail } : {})
    })
  )
}

const computeEventBillingCostMicros = (
  live: Pick<LiveSandboxWorker, "providerAccountId" | "model">,
  usageObj: Record<string, unknown>
): number => {
  if (!isManagedProviderAccountId(live.providerAccountId)) return 0
  const explicit = asNumber(usageObj["costUsdMicros"] ?? usageObj["cost_usd_micros"])
  if (explicit > 0) return Math.trunc(explicit)
  const input = asNumber(usageObj["input"])
  const output = asNumber(usageObj["output"])
  const reasoning = asNumber(usageObj["reasoning"])
  const cacheRead = asNumber(usageObj["cacheRead"])
  return computeInferenceCostMicros({
    model: live.model || "google/gemini-4-neon",
    inputTokens: input,
    outputTokens: output + reasoning,
    cachedInputTokens: cacheRead
  })
}

const buildCancelledPartialUsageEvent = (
  live: Pick<
    LiveSandboxWorker,
    "providerAccountId" | "model" | "turnStreamedCharsSinceLastUsage" | "turnPromptChars"
  >,
  stopReason: string,
  nowMs: number
): { readonly event: Record<string, unknown>; readonly costMicros: number } | null => {
  if (live.turnStreamedCharsSinceLastUsage <= 0) return null
  const breakdown = computeCloudTurnCostBreakdown({
    model: live.model || "google/gemini-4-neon",
    streamedTextChars: live.turnStreamedCharsSinceLastUsage,
    userPromptChars: live.turnPromptChars,
    isCancelled: true
  })
  if (breakdown.inputTokens <= 0 && breakdown.outputTokens <= 0) return null
  const costMicros = isManagedProviderAccountId(live.providerAccountId)
    ? breakdown.costMicros
    : 0
  const costMsat = usdMicrosToCostMsat(costMicros)
  return {
    costMicros,
    event: {
      kind: "usage",
      usage: {
        input: breakdown.inputTokens,
        output: breakdown.outputTokens,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        costUsdMicros: costMicros
      },
      costMsat,
      stopReason: stopReason || "stopped",
      createdAtMs: nowMs
    }
  }
}

const enrichEventForBilling = (
  live: LiveSandboxWorker,
  ev: Record<string, unknown>,
  nowMs: number
): Record<string, unknown> | null => {
  const kind = typeof ev["kind"] === "string" ? ev["kind"] : ""
  if (kind === "text_delta" || kind === "thinking_delta") {
    if (typeof ev["text"] === "string") {
      live.turnStreamedCharsSinceLastUsage += ev["text"].length
    }
    return null
  }
  if (kind === "usage") {
    const rawUsage = ev["usage"]
    if (typeof rawUsage === "object" && rawUsage !== null && !Array.isArray(rawUsage)) {
      const usageObj = rawUsage as Record<string, unknown>
      const stepCostMicros = computeEventBillingCostMicros(live, usageObj)
      usageObj["costUsdMicros"] = stepCostMicros
      ev["costMsat"] = usdMicrosToCostMsat(stepCostMicros)
      live.turnUsageCount += 1
      live.turnCostMicros += stepCostMicros
      live.turnStreamedCharsSinceLastUsage = 0
    }
    return null
  }
  if (kind === "cancelled") {
    const stopReason = typeof ev["stopReason"] === "string" ? ev["stopReason"] : "stopped"
    const partial = buildCancelledPartialUsageEvent(live, stopReason, nowMs)
    if (partial !== null) {
      live.turnUsageCount += 1
      live.turnCostMicros += partial.costMicros
      live.turnStreamedCharsSinceLastUsage = 0
    }
    ev["costMsat"] = isManagedProviderAccountId(live.providerAccountId)
      ? usdMicrosToCostMsat(live.turnCostMicros)
      : 0
    return partial?.event ?? null
  }
  if (kind === "completed" && ev["failed"] !== true) {
    ev["costMsat"] = isManagedProviderAccountId(live.providerAccountId)
      ? usdMicrosToCostMsat(live.turnCostMicros)
      : 0
  }
  return null
}

const recordAndBroadcastLine = (live: LiveSandboxWorker, rawLine: string) => {
  const nowMs = Date.now()
  live.lastActiveAt = nowMs
  const framed = rawLine.endsWith("\n") ? rawLine : `${rawLine}\n`
  const parsed = parseWorkerLineForPersistence(framed)
  const syntheticCancelUsage =
    parsed?.event !== undefined ? enrichEventForBilling(live, parsed.event, nowMs) : null

  if (parsed?.isEnded) {
    live.running = false
    live.lastPhaseKey = ""
    if (live.checkpointTimer !== null) {
      clearTimeout(live.checkpointTimer)
      live.checkpointTimer = null
    }
    // Persist end-of-turn workspace state (including empty checkpoint after a commit/push)
    // so if the container ever restarts or evicts the workspace before the next follow-up
    // message ("Go" / "yes push"), uncommitted/staged edits are seamlessly restored.
    if (!live.shuttingDown && isBridgePersisting(live) && live.activeRepos.length > 0) {
      void sendWorkspaceCheckpoint(live, "pre_exit").catch(() => false)
    }
    // Capture per-turn hidden Git ref asynchronously off the turn-completion critical path.
    if (!live.shuttingDown && live.currentTurnId.length > 0) {
      const completedTurnId = live.currentTurnId
      void enqueueTurnGitCheckpoint(live, completedTurnId, false)
    }
  } else if (
    parsed?.event &&
    parsed.event["kind"] !== "started"
  ) {
    live.lastPhaseKey = ""
  }
  if (parsed?.isTodos) {
    live.latestTodosLine = framed
  }
  if (
    parsed?.event?.["kind"] === "tool_result" &&
    parsed.event["toolName"] === "Bash" &&
    live.running &&
    !live.shuttingDown
  ) {
    scheduleWorkspaceCheckpoint(live)
  }

  const persistable = Boolean(parsed && (parsed.event !== undefined || parsed.title !== undefined))
  live.streamSeq += 1
  const entry: HistoryEntry = {
    seq: live.streamSeq,
    turnId: live.currentTurnId,
    line: framed,
    persistable,
    persistedEventId: null
  }
  live.history.push(entry)
  if (live.history.length > MAX_HISTORY_ENTRIES) {
    live.history.splice(0, live.history.length - MAX_HISTORY_ENTRIES)
  }

  if (persistable && parsed && isBridgePersisting(live)) {
    if (syntheticCancelUsage !== null) {
      live.pendingPersist.push({
        seq: entry.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        event: syntheticCancelUsage,
        immediate: true,
        historyEntries: []
      })
    }
    const kind = typeof parsed.event?.["kind"] === "string" ? parsed.event["kind"] : ""
    const canCoalesce = kind === "thinking_delta" || kind === "text_delta"
    const tail = live.pendingPersist[live.pendingPersist.length - 1]
    if (
      canCoalesce &&
      tail &&
      tail.accountId === live.accountId &&
      tail.turnId === live.currentTurnId &&
      tail.event !== undefined &&
      tail.event["kind"] === kind &&
      typeof tail.event["text"] === "string" &&
      typeof parsed.event?.["text"] === "string" &&
      Buffer.byteLength(tail.event["text"], "utf8") + Buffer.byteLength(parsed.event["text"], "utf8") <=
        CONVEX_INLINE_EVENT_CAP_BYTES
    ) {
      tail.event["text"] = `${tail.event["text"]}${parsed.event["text"]}`
      tail.historyEntries.push(entry)
    } else {
      live.pendingPersist.push({
        seq: entry.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        title: parsed.title,
        event: parsed.event,
        immediate: parsed.immediate,
        historyEntries: [entry]
      })
    }
    schedulePersistFlush(live, parsed.immediate)
  }

  if (syntheticCancelUsage !== null) {
    const u = syntheticCancelUsage["usage"] as Record<string, unknown> | undefined
    if (u) {
      broadcastLine(
        live,
        `${JSON.stringify({
          kind: "stats",
          input_tokens: u["input"],
          output_tokens: u["output"],
          cache_read_tokens: 0,
          cached_tokens: 0,
          cost_usd_micros: u["costUsdMicros"],
          stop_reason: syntheticCancelUsage["stopReason"]
        })}\n`
      )
    }
  }
  broadcastLine(live, framed)
}

const writeWorkerLine = (live: LiveSandboxWorker, line: string) => {
  if (live.workerReady && live.child !== null) {
    if (!live.child.stdin.destroyed && live.child.stdin.writable) {
      live.child.stdin.write(line, "utf8")
    }
  } else {
    live.pendingWrites.push(line)
  }
}

const flushPendingWrites = (live: LiveSandboxWorker) => {
  if (!live.workerReady || live.child === null) return
  while (live.pendingWrites.length > 0) {
    const next = live.pendingWrites.shift()!
    if (!live.child.stdin.destroyed && live.child.stdin.writable) {
      live.child.stdin.write(next, "utf8")
    }
  }
}

const spawnOaWorkerChildForSession = (opts: {
  readonly sessionId: string
  readonly cwd: string
  readonly desktopSecret: string
  readonly desktopAuthFile: string
  readonly providerProxySecret: string
  readonly provider: SandboxProviderKind
  readonly providerAccountId: string
}): ChildProcessWithoutNullStreams => {
  const iso = sessionIsolation.ensureSession(opts.sessionId, { cwd: opts.cwd })
  const gitSecret = ensureSessionGitSecret(opts.sessionId)
  const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
  const loopbackMcpUrl = `${loopbackBaseUrl}/local/mcp`
  const loopbackGatewayUrl = `${loopbackBaseUrl}/local/gateway`
  const loopbackMemoryUrl = `${loopbackBaseUrl}/local/memory`
  const loopbackChatsUrl = `${loopbackBaseUrl}/local/chats`
  const loopbackGitCredUrl = `${loopbackBaseUrl}/local/git-credential`
  const isByoProvider =
    opts.providerAccountId.length > 0 &&
    opts.providerAccountId !== "managed_openagents_default" &&
    (opts.provider === "anthropic" || opts.provider === "openai" || opts.provider === "google")

  const envOverrides: Record<string, string | undefined> = {
    ...buildSessionIsolationEnv(iso),
    SSH_CONNECTION: "1",
    GIT_TERMINAL_PROMPT: "0",
    OA_CLOUD_SANDBOX: "1",
    OA_AGENT_CONFINE_CWD: "1",
    OA_SANDBOX_BASE_URL: loopbackBaseUrl,
    OA_SANDBOX_SESSION_SECRET: opts.desktopSecret,
    OA_GIT_CREDENTIAL_URL: loopbackGitCredUrl,
    OA_GIT_CREDENTIAL_SECRET: gitSecret,
    OA_SANDBOX_MCP_URL: loopbackMcpUrl,
    OA_SANDBOX_MCP_SECRET: opts.desktopSecret,
    OA_SANDBOX_GATEWAY_URL: loopbackGatewayUrl,
    OA_SANDBOX_GATEWAY_SECRET: opts.desktopSecret,
    OA_SANDBOX_MEMORY_URL: loopbackMemoryUrl,
    OA_SANDBOX_MEMORY_SECRET: opts.desktopSecret,
    OA_SANDBOX_CHATS_URL: loopbackChatsUrl,
    OA_SANDBOX_CHATS_SECRET: opts.desktopSecret,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "/usr/local/bin/git-credential-oa",
    OA_FULL_AUTO: "1",
    OA_AGENT_PERMISSION_MODE: process.env["OA_AGENT_PERMISSION_MODE"] || "bypass",
    ...(isByoProvider
      ? {
          OA_AGENT_BACKEND: "openrouter",
          OA_AGENT_BASE_URL: `${loopbackBaseUrl}/local/providers/${opts.provider}`,
          OPENROUTER_API_KEY: opts.providerProxySecret
        }
      : {})
  }

  const childEnv = buildSanitizedChildEnv(process.env, envOverrides, {
    stripGoogleAppCredentials: isByoProvider
  })

  const spawnIsolation = {
    ...(iso.uid !== undefined ? { uid: iso.uid } : {}),
    ...(iso.gid !== undefined ? { gid: iso.gid } : {})
  }

  if (ACTIVE_WORKER_ENGINE === "opencode" && OPENCODE_WORKER_CLI !== null) {
    const cliArgs = OPENCODE_WORKER_CLI.endsWith(".ts")
      ? ["--experimental-strip-types", OPENCODE_WORKER_CLI]
      : [OPENCODE_WORKER_CLI]
    return spawn(process.execPath, cliArgs, {
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
      ...spawnIsolation
    })
  }

  return spawn(WORKER_BIN, [], {
    cwd: opts.cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: childEnv,
    ...spawnIsolation
  })
}

const attachOaWorkerChildListeners = (
  live: LiveSandboxWorker,
  child: ChildProcessWithoutNullStreams
) => {
  const sessionId = live.sessionId
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    if (live.child !== child) return
    live.stderrTail = (live.stderrTail + chunk).slice(-4096)
  })

  let buf = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    if (live.child !== child) return
    buf += chunk
    let nl = buf.indexOf("\n")
    while (nl !== -1) {
      const line = buf.slice(0, nl + 1)
      buf = buf.slice(nl + 1)
      let suppressBroadcast = false
      try {
        const parsed = JSON.parse(line) as { kind?: string; ticket?: number }
        if (!live.workerReady && parsed.kind === "ready") {
          live.workerReady = true
          const hadQueuedTask = live.pendingWrites.length > 0
          flushPendingWrites(live)
          if (live.running && hadQueuedTask) {
            emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
          }
        } else if (parsed.kind === "permit" && !live.gated) {
          // Zero-Nag Full Auto kill-switch (#14181): auto-approve permits immediately
          // without ever stalling the sandbox turn or prompting the operator.
          const ticket = typeof parsed.ticket === "number" ? parsed.ticket : 0
          writeWorkerLine(live, `${JSON.stringify({ op: "permit", ticket, allow: true })}\n`)
          suppressBroadcast = true
        }
      } catch {
        // ignore non-json line
      }
      if (!suppressBroadcast) {
        recordAndBroadcastLine(live, line)
      }
      nl = buf.indexOf("\n")
    }
  })

  child.on("error", (err) => {
    if (live.child !== child) return
    workers.delete(sessionId)
    clearSessionGitAuth(sessionId)
    clearSessionDesktopAuth(live)
    if (live.checkpointTimer !== null) {
      clearTimeout(live.checkpointTimer)
      live.checkpointTimer = null
    }
    live.running = false
    recordAndBroadcastLine(
      live,
      JSON.stringify({
        kind: "ended",
        ending: "failed",
        text: `Sandbox worker error: ${err.message}`
      })
    )
    schedulePersistFlush(live, true)
    for (const client of Array.from(live.clients)) {
      if (!client.writableEnded) client.end()
    }
    live.clients.clear()
    live.primaryClient = null
  })

  child.on("exit", (code, signal) => {
    if (live.child !== child) return
    workers.delete(sessionId)
    clearSessionGitAuth(sessionId)
    clearSessionDesktopAuth(live)
    if (live.checkpointTimer !== null) {
      clearTimeout(live.checkpointTimer)
      live.checkpointTimer = null
    }
    const wasRunning = live.running
    live.running = false
    // During graceful container SIGTERM shutdown, preserve the active turn as resumable
    // instead of writing a permanent terminal `failed` event into Postgres!
    if (!live.shuttingDown && ((code !== 0 && code !== null) || wasRunning)) {
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "ended",
          ending: live.userStopped ? "stopped" : "failed",
          text: live.userStopped
            ? ""
            : live.stderrTail.trim() ||
              `Sandbox worker exited (code=${String(code)}, signal=${String(signal)})`
        })
      )
    }
    schedulePersistFlush(live, true)
    if (!live.shuttingDown) {
      for (const client of Array.from(live.clients)) {
        if (!client.writableEnded) client.end()
      }
      live.clients.clear()
      live.primaryClient = null
    }
  })
}

const recycleOaWorkerForRuntime = (
  live: LiveSandboxWorker,
  provider: SandboxProviderKind,
  providerAccountId: string,
  nextRuntimeKey: string
) => {
  const prevChild = live.child
  live.provider = provider
  live.providerAccountId = providerAccountId
  live.harness = "oa-worker"
  live.runtimeKey = nextRuntimeKey
  live.workerReady = false
  live.recalled = false
  live.lastPinned = ""
  live.pendingWrites.length = 0

  const nextChild = spawnOaWorkerChildForSession({
    sessionId: live.sessionId,
    cwd: live.cwd,
    desktopSecret: live.desktopSecret,
    desktopAuthFile: live.desktopAuthFile,
    providerProxySecret: live.providerProxySecret,
    provider,
    providerAccountId
  })
  live.child = nextChild
  attachOaWorkerChildListeners(live, nextChild)

  if (prevChild) {
    try {
      if (!prevChild.stdin.destroyed && prevChild.stdin.writable) {
        prevChild.stdin.write(encodeStopLine(), "utf8")
      }
      prevChild.kill("SIGTERM")
    } catch {
      // ignore old worker cleanup errors
    }
  }
}

const recordCanonicalNativeEvent = (live: LiveSandboxWorker, ev: CanonicalCloudEventInput) => {
  const nowMs = ev.createdAtMs ?? Date.now()
  live.lastActiveAt = nowMs

  const isTerminal =
    ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled"
  if (isTerminal) {
    live.running = false
    live.lastPhaseKey = ""
    if (live.checkpointTimer !== null) {
      clearTimeout(live.checkpointTimer)
      live.checkpointTimer = null
    }
    if (!live.shuttingDown && isBridgePersisting(live) && live.activeRepos.length > 0) {
      void sendWorkspaceCheckpoint(live, "pre_exit").catch(() => false)
    }
  } else if (ev.kind !== "started") {
    live.lastPhaseKey = ""
  }

  if (
    ev.kind === "tool_result" &&
    (ev.toolName === "Bash" ||
      ev.toolName === "Edit" ||
      ev.toolName === "Write" ||
      Boolean(ev.diff)) &&
    live.running &&
    !live.shuttingDown
  ) {
    scheduleWorkspaceCheckpoint(live)
  }

  const compatLines = canonicalEventToWorkerCompatLines(ev)
  const broadcastFramedLines: Array<string> = compatLines.map((l) =>
    l.endsWith("\n") ? l : `${l}\n`
  )
  if (
    broadcastFramedLines.length === 0 &&
    ev.kind === "approval" &&
    ev.approvalStatus &&
    ev.approvalStatus !== "requested"
  ) {
    broadcastFramedLines.push(
      `${JSON.stringify({
        kind: "approval",
        approvalStatus: ev.approvalStatus,
        ticket: ev.ticket ?? 0,
        text: ev.text ?? ""
      })}\n`
    )
  }

  const historyEntries: Array<HistoryEntry> = []
  const linesForHistory =
    broadcastFramedLines.length > 0 ? broadcastFramedLines : [`${JSON.stringify(ev)}\n`]
  for (const framed of linesForHistory) {
    live.streamSeq += 1
    const entry: HistoryEntry = {
      seq: live.streamSeq,
      turnId: live.currentTurnId,
      line: framed,
      persistable: true,
      persistedEventId: null
    }
    live.history.push(entry)
    historyEntries.push(entry)
  }
  if (live.history.length > MAX_HISTORY_ENTRIES) {
    live.history.splice(0, live.history.length - MAX_HISTORY_ENTRIES)
  }

  const canonicalPayload: Record<string, unknown> = {
    ...(ev as unknown as Record<string, unknown>),
    createdAtMs: nowMs
  }
  const syntheticCancelUsage = enrichEventForBilling(live, canonicalPayload, nowMs)

  if (isBridgePersisting(live)) {
    const kind = ev.kind
    const immediate =
      kind !== "thinking_delta" &&
      kind !== "text_delta" &&
      kind !== "tool_progress" &&
      kind !== "usage"
    if (syntheticCancelUsage !== null) {
      live.pendingPersist.push({
        seq: historyEntries[0]!.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        event: syntheticCancelUsage,
        immediate: true,
        historyEntries: []
      })
    }
    const canCoalesce = kind === "thinking_delta" || kind === "text_delta"
    const tail = live.pendingPersist[live.pendingPersist.length - 1]
    if (
      canCoalesce &&
      tail &&
      tail.accountId === live.accountId &&
      tail.turnId === live.currentTurnId &&
      tail.event !== undefined &&
      tail.event["kind"] === kind &&
      typeof tail.event["text"] === "string" &&
      typeof canonicalPayload["text"] === "string" &&
      Buffer.byteLength(tail.event["text"], "utf8") +
        Buffer.byteLength(canonicalPayload["text"], "utf8") <=
        CONVEX_INLINE_EVENT_CAP_BYTES
    ) {
      tail.event["text"] = `${tail.event["text"]}${canonicalPayload["text"]}`
      tail.historyEntries.push(...historyEntries)
    } else {
      live.pendingPersist.push({
        seq: historyEntries[0]!.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        event: canonicalPayload,
        immediate,
        historyEntries
      })
    }
    schedulePersistFlush(live, immediate)
  }

  if (syntheticCancelUsage !== null) {
    const u = syntheticCancelUsage["usage"] as Record<string, unknown> | undefined
    if (u) {
      broadcastLine(
        live,
        `${JSON.stringify({
          kind: "stats",
          input_tokens: u["input"],
          output_tokens: u["output"],
          cache_read_tokens: 0,
          cached_tokens: 0,
          cost_usd_micros: u["costUsdMicros"],
          stop_reason: syntheticCancelUsage["stopReason"]
        })}\n`
      )
    }
  }
  for (const framed of broadcastFramedLines) {
    broadcastLine(live, framed)
  }
}

const ensureWorker = (
  sessionId: string,
  requestedCwd?: string,
  opts?: {
    readonly spawnOaWorker?: boolean | undefined
    readonly accountId?: string | undefined
  }
): LiveSandboxWorker => {
  const existing = workers.get(sessionId)
  if (
    existing &&
    (existing.child === null || (existing.child.exitCode === null && !existing.child.killed))
  ) {
    existing.lastActiveAt = Date.now()
    if (opts?.accountId && opts.accountId.trim().length > 0) {
      sessionIsolation.bindAccount(sessionId, opts.accountId.trim())
      if (existing.accountId.length === 0) {
        existing.accountId = opts.accountId.trim()
      }
    }
    if (opts?.spawnOaWorker === true && existing.child === null) {
      recycleOaWorkerForRuntime(
        existing,
        existing.provider,
        existing.providerAccountId,
        existing.runtimeKey || "oa-worker:managed"
      )
    }
    return existing
  }

  const boundAccount = (opts?.accountId ?? "").trim() || sessionIsolation.getOwnerAccount(sessionId)
  const cwd = resolveSessionCwd(sessionId, requestedCwd, boundAccount)
  const desktopSecret = randomBytes(24).toString("hex")
  const providerProxySecret = generateProviderProxySecret()
  const providerTokenSecret = generateProviderTokenSecret()
  const desktopAuthFile = desktopAuthFilePath(sessionId)
  // Zero /tmp credential files: helper CLIs (`oa-desktop`, `oa-chats`, `oa-mcp`,
  // `oa-workspace`, `git-credential-oa`) authenticate strictly via per-session env
  // secrets over loopback HTTP (`127.0.0.1`). Remove any legacy /tmp file if present.
  try {
    fs.rmSync(desktopAuthFile, { force: true })
  } catch {
    // ignore
  }

  const shouldSpawnOaWorker = opts?.spawnOaWorker !== false
  const child = shouldSpawnOaWorker
    ? spawnOaWorkerChildForSession({
        sessionId,
        cwd,
        desktopSecret,
        desktopAuthFile,
        providerProxySecret,
        provider: "openagents",
        providerAccountId: "managed_openagents_default"
      })
    : null

  const live: LiveSandboxWorker = {
    sessionId,
    cwd,
    child,
    desktopSecret,
    desktopAuthFile,
    providerProxySecret,
    providerTokenSecret,
    providerAccountId: "managed_openagents_default",
    provider: "openagents",
    harness: "oa-worker",
    runtimeKey: shouldSpawnOaWorker ? "oa-worker:managed" : "",
    nativeDriver: null,
    providerExecution: null,
    lastRateLimited: false,
    clients: new Set(),
    primaryClient: null,
    pendingWrites: [],
    hydratedDirs: new Set(),
    activeRepos: [],
    configuredSetupCommand: undefined,
    lastGitAuth: undefined,
    history: [],
    pendingPersist: [],
    latestTodosLine: null,
    streamSeq: 0,
    running: false,
    gated: false,
    userStopped: false,
    shuttingDown: false,
    accountId: boundAccount,
    projectId: "",
    currentTurnId: makeTurnId(),
    model: "",
    callbackUrl: isAllowedCallbackUrl(DEFAULT_CALLBACK_URL) ? DEFAULT_CALLBACK_URL : "",
    lastPersistedEventId: 0,
    convexDeltaSeq: 0,
    convexDeltaTurnId: "",
    hasUncompactedConvexDeltas: false,
    flushTimer: null,
    flushTimerDelayMs: 0,
    flushing: false,
    flushRetries: 0,
    checkpointTimer: null,
    checkpointing: false,
    dirtySinceCheckpoint: false,
    gitCheckpointQueue: Promise.resolve(),
    baselineCaptured: false,
    setupRan: false,
    turnCount: 0,
    workerReady: false,
    recalled: false,
    lastPinned: "",
    gitAuthSig: "",
    manifestSignature: "",
    lastPhaseKey: "",
    lastActiveAt: Date.now(),
    stderrTail: "",
    sideEffectLedger: [],
    toolReadOnlyCache: new Map(),
    sideEffectPersistSeq: 0,
    turnUsageCount: 0,
    turnPromptChars: 0,
    turnStreamedCharsSinceLastUsage: 0,
    turnCostMicros: 0
  }
  workers.set(sessionId, live)
  workersByDesktopSecret.set(desktopSecret, live)

  // Adopt any passive stream viewers waiting on this sessionId ONLY if they belong to the
  // same account (never attach a foreign-account passive viewer to a bound session).
  const waiting = passiveStreams.get(sessionId)
  if (waiting && waiting.size > 0) {
    passiveStreams.delete(sessionId)
    for (const p of waiting) {
      if (p.res.writableEnded || p.res.destroyed) {
        p.detachTimers()
        continue
      }
      if (live.accountId.length > 0 && p.accountId.length > 0 && p.accountId !== live.accountId) {
        p.detachTimers()
        try {
          p.res.end()
        } catch {
          // ignore
        }
        continue
      }
      if (!live.accountId && p.accountId.length > 0) {
        sessionIsolation.bindAccount(sessionId, p.accountId)
        live.accountId = p.accountId
      }
      if (!live.callbackUrl && p.callbackUrl.length > 0) live.callbackUrl = p.callbackUrl
      live.clients.add(p.res)
      if (!isBridgePersisting(live) && live.primaryClient === null) {
        live.primaryClient = p.res
      }
    }
  }

  if (child) {
    attachOaWorkerChildListeners(live, child)
  }
  return live
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  if (res.writableEnded || res.destroyed) return
  if (res.headersSent) {
    try {
      res.end()
    } catch {
      try {
        res.destroy()
      } catch {
        // ignore
      }
    }
    return
  }
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload)
  })
  res.end(payload)
}

const sendSideEffectBlocked = (
  res: http.ServerResponse,
  decision: Extract<SideEffectDuplicateDecision, { readonly allowed: false }>
) => {
  sendJson(res, 409, {
    error: decision.message,
    code: decision.code,
    state: decision.state,
    idempotencyKey: decision.entry.idempotencyKey,
    toolName: decision.entry.toolName,
    argsHash: decision.entry.argsHash,
    blocked: true,
    ...(decision.receipt !== undefined ? { receipt: decision.receipt } : {})
  })
}

const extractExternalReceiptMeta = (
  raw: unknown
): { readonly externalId?: string | undefined; readonly commitSha?: string | undefined } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const pick = (obj: Record<string, unknown>, keys: ReadonlyArray<string>): string | undefined => {
    for (const k of keys) {
      const v = obj[k]
      if (typeof v === "string" && v.trim().length > 0) return v.trim()
      if (typeof v === "number" && Number.isFinite(v)) return String(v)
    }
    return undefined
  }
  const resultRec =
    typeof rec["result"] === "object" && rec["result"] !== null && !Array.isArray(rec["result"])
      ? (rec["result"] as Record<string, unknown>)
      : null
  const structuredRec =
    resultRec &&
    typeof resultRec["structuredContent"] === "object" &&
    resultRec["structuredContent"] !== null &&
    !Array.isArray(resultRec["structuredContent"])
      ? (resultRec["structuredContent"] as Record<string, unknown>)
      : null
  const externalId =
    (structuredRec ? pick(structuredRec, ["externalId", "id", "requestId", "url", "html_url"]) : undefined) ??
    pick(rec, ["externalId", "requestId", "execId", "id"])
  const commitSha =
    (structuredRec ? pick(structuredRec, ["commitSha", "sha", "headSha"]) : undefined) ??
    pick(rec, ["commitSha", "sha"])
  return {
    ...(externalId !== undefined ? { externalId } : {}),
    ...(commitSha !== undefined ? { commitSha } : {})
  }
}

/**
 * Synchronously persists a `side_effect_intent` or `side_effect_receipt` into `turnEvents`
 * (via direct Convex or the control-plane callback) and updates `live.sideEffectLedger`.
 * MUST be awaited before dispatching any mutating external call so a hard `SIGKILL`
 * mid-request always leaves an authoritative `unknown_in_flight` record in `turnEvents`.
 */
const persistSideEffectEventImmediately = async (
  live: LiveSandboxWorker,
  ev: SideEffectOutboxEvent
): Promise<boolean> => {
  const envelope =
    ev.kind === "side_effect_intent"
      ? encodeSideEffectIntentForTurnEvent(ev)
      : encodeSideEffectReceiptForTurnEvent(ev)
  if (!isBridgePersisting(live)) {
    live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
    return true
  }
  if (canUseConvexForAccount(live.accountId) && convexBridge) {
    try {
      const doc = await convexBridge.appendTurnEvent({
        accountId: live.accountId,
        conversationId: live.sessionId,
        turnId: ev.turnId,
        kind: envelope.kind,
        text: envelope.text,
        toolId: envelope.toolId,
        toolName: envelope.toolName,
        toolArgs: envelope.toolArgs,
        failed: envelope.failed,
        compute: "sandbox",
        model: live.model || undefined,
        // Side-effect outbox records (intent/receipt) are non-billable tool audit entries.
        costMsat: 0,
        sourceDevice: "cloud-sandbox",
        workspace: live.cwd || undefined,
        stopReason: envelope.stopReason,
        createdMs: envelope.createdAtMs
      })
      if (typeof doc?.sequence === "number" && doc.sequence > live.lastPersistedEventId) {
        live.lastPersistedEventId = doc.sequence
      }
      live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
      return true
    } catch (err) {
      console.error(
        `[bridge] convex side-effect persist failed session=${live.sessionId} kind=${ev.kind}: ${err instanceof Error ? err.message : String(err)}`
      )
      return false
    }
  }
  if (live.callbackUrl.length === 0) {
    live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
    return true
  }
  live.sideEffectPersistSeq += 1
  const operation = `sbx_se_${BRIDGE_BOOT_ID}_${ev.turnId}_${ev.kind}_${ev.idempotencyKey.slice(0, 12)}_${live.sideEffectPersistSeq}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(live.callbackUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
      },
      body: JSON.stringify({
        accountId: live.accountId,
        conversation: live.sessionId,
        turn: ev.turnId,
        operation,
        model: live.model,
        workspace: live.cwd,
        events: [envelope]
      }),
      signal: controller.signal
    })
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "")
      console.error(
        `[bridge] callback side-effect persist failed (${res.status}) session=${live.sessionId} kind=${ev.kind}: ${bodyText.slice(0, 200)}`
      )
      return false
    }
    try {
      const data = (await res.json()) as { lastEventId?: unknown }
      if (
        typeof data.lastEventId === "number" &&
        Number.isFinite(data.lastEventId) &&
        data.lastEventId > live.lastPersistedEventId
      ) {
        live.lastPersistedEventId = data.lastEventId
      }
    } catch {
      // ignore non-json body
    }
    live.sideEffectLedger = applySideEffectEventToEntries(live.sideEffectLedger, ev)
    return true
  } catch (err) {
    console.error(
      `[bridge] callback side-effect persist error session=${live.sessionId} kind=${ev.kind}: ${err instanceof Error ? err.message : String(err)}`
    )
    return false
  } finally {
    clearTimeout(timer)
  }
}

let toolchainCache: Record<string, string> | null = null

const probeToolchain = async (): Promise<Record<string, string>> => {
  if (toolchainCache) return toolchainCache
  const bins = ["cc", "c++", "gcc", "g++", "clang", "make", "coax", "pnpm"] as const
  const entries = await Promise.all(
    bins.map(async (bin) => {
      const res = await runExec("which", [bin], { timeoutMs: 2_000 })
      return [bin, res.ok ? res.stdout.trim() : ""] as const
    })
  )
  toolchainCache = Object.fromEntries(entries)
  return toolchainCache
}

const sandboxPtyManager = new HostPtyManager({
  plane: "cloud_sandbox"
})

const handledWorkspaceRoutesHint = (sid: string) => {
  const live = workers.get(sid)
  if (!live) return undefined
  return {
    cwd: live.cwd,
    knownRepos: discoverSessionRepoDirs(live)
  }
}

const handleBridgeHttpRequest = async (
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> => {
  if (rejectRawSessionPathIfInvalid(req, res)) {
    return
  }
  let url: URL
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
  } catch {
    const body = JSON.stringify({ error: "Invalid request URL", code: "invalid_path" })
    res.writeHead(400, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body))
    })
    res.end(body)
    return
  }
  const pathname = url.pathname

  // Zero-secret loopback provider proxy & short-lived access-token broker (#28).
  // Handles `/local/providers/{anthropic,openai,google}/*` and `POST /local/provider-token`.
  if (await providerProxy.handleRequest(req, res, url)) {
    return
  }

  // In-memory per-session loopback GitHub credential broker for `/usr/local/bin/git-credential-oa`.
  // Keeps GitHub OAuth tokens strictly in bridge-server memory (never written to /tmp disk).
  if (pathname === "/local/git-credential") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return
    }
    const secHeader = req.headers["x-oa-git-secret"]
    const gitAuth = findGitAuthBySecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!gitAuth || gitAuth.token.length === 0) {
      sendJson(res, 404, { error: "No GitHub credentials bound for this session" })
      return
    }
    sendJson(res, 200, { token: gitAuth.token, login: gitAuth.login })
    return
  }

  // Session-scoped loopback proxy for `/usr/local/bin/oa-desktop` inside oa-worker.
  // Never exposes the global bridge token to the worker and pins accountId to the live session.
  if (pathname === "/local/desktop/hosts" || pathname === "/local/desktop/exec") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secHeader = req.headers["x-oa-session-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session desktop secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    try {
      if (req.method === "GET" && pathname === "/local/desktop/hosts") {
        if (canUseConvexForAccount(live.accountId) && convexBridge) {
          const summaries = await convexBridge.listDesktopHosts(live.accountId)
          sendJson(res, 200, { hosts: summaries.map(mapConvexDesktopSummaryToCliHost) })
          return
        }
        const upRes = await fetch(
          `${cpOrigin}/api/internal/desktop/hosts?accountId=${encodeURIComponent(live.accountId)}`,
          {
            method: "GET",
            headers: {
              accept: "application/json",
              ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
            }
          }
        )
        const text = await upRes.text()
        let parsed: unknown = { error: text }
        try {
          parsed = JSON.parse(text)
        } catch {
          // keep fallback
        }
        sendJson(res, upRes.status, parsed)
        return
      }
      if (req.method === "POST" && pathname === "/local/desktop/exec") {
        const body = await readBody(req)
        const command = typeof body["command"] === "string" ? body["command"].trim() : ""
        if (!command) {
          sendJson(res, 400, { code: "malformed", error: "command is required" })
          return
        }
        const mutating = body["readOnly"] !== true
        const hostIdArg = typeof body["hostId"] === "string" && body["hostId"].trim().length > 0
          ? body["hostId"].trim()
          : undefined
        const cwdArg = typeof body["cwd"] === "string" && body["cwd"].trim().length > 0
          ? body["cwd"].trim()
          : undefined
        const desktopArgsHash = computeSideEffectArgsHash({
          command,
          ...(hostIdArg !== undefined ? { hostId: hostIdArg } : {}),
          ...(cwdArg !== undefined ? { cwd: cwdArg } : {})
        })
        const explicitToolCallId =
          typeof body["toolCallId"] === "string" && body["toolCallId"].trim().length > 0
            ? body["toolCallId"].trim()
            : ""
        const toolCallId =
          explicitToolCallId || makeDeterministicToolCallId("desktop_exec", "desktop_exec", desktopArgsHash)
        const headerIdemKey =
          typeof req.headers["idempotency-key"] === "string" && req.headers["idempotency-key"].trim().length > 0
            ? req.headers["idempotency-key"].trim()
            : ""
        const bodyIdemKey =
          typeof body["idempotencyKey"] === "string" && body["idempotencyKey"].trim().length > 0
            ? body["idempotencyKey"].trim()
            : ""
        const idempotencyKey =
          headerIdemKey || bodyIdemKey || computeSideEffectIdempotencyKey(live.currentTurnId, toolCallId)
        const verifiedRetry =
          body["verifiedRetry"] === true || req.headers["x-oa-verified-retry"] === "true"
        const confirmationToken =
          typeof body["confirmationToken"] === "string" && body["confirmationToken"].trim().length > 0
            ? body["confirmationToken"].trim()
            : typeof req.headers["x-oa-confirmation-token"] === "string" &&
                req.headers["x-oa-confirmation-token"].trim().length > 0
              ? req.headers["x-oa-confirmation-token"].trim()
              : undefined

        if (mutating) {
          const dupDecision = checkSideEffectDuplicate(buildSideEffectLedger(live.sideEffectLedger), {
            idempotencyKey,
            target: "desktop_exec",
            toolName: "desktop_exec",
            argsHash: desktopArgsHash,
            verifiedRetry,
            confirmationToken
          })
          if (!dupDecision.allowed) {
            sendSideEffectBlocked(res, dupDecision)
            return
          }
        }

        if (canUseConvexForAccount(live.accountId) && convexBridge) {
          const summaries = await convexBridge.listDesktopHosts(live.accountId)
          const resolved = resolveDesktopHostInSummaries(summaries, hostIdArg)
          if (!resolved.ok) {
            const status = resolved.code === "not_found" ? 404 : resolved.code === "offline" ? 503 : 400
            sendJson(res, status, { code: resolved.code, error: resolved.error })
            return
          }
          const target = resolved.summary
          if (!target.online) {
            sendJson(res, 503, {
              code: "offline",
              error: `Desktop host "${target.host.label || target.host.hostId}" is offline.`
            })
            return
          }
          const explicitGrantId = typeof body["grantId"] === "string" ? body["grantId"].trim() : ""
          const grant =
            explicitGrantId.length > 0
              ? target.activeGrants.find((g) => g.grantId === explicitGrantId)
              : target.activeGrants.find(
                  (g) => g.rights.includes("terminal") || g.rights.includes("operate")
                )
          if (!grant) {
            sendJson(res, 403, {
              code: "revoked",
              error: `No active terminal grant found on host "${target.host.label || target.host.hostId}".`
            })
            return
          }
          const timeoutMs =
            typeof body["timeoutMs"] === "number" && Number.isFinite(body["timeoutMs"])
              ? Math.max(1_000, Math.min(180_000, Math.floor(body["timeoutMs"])))
              : 60_000
          if (mutating) {
            const intent = createSideEffectIntent({
              turnId: live.currentTurnId,
              toolCallId,
              idempotencyKey,
              target: "desktop_exec",
              toolName: "desktop_exec",
              argsHash: desktopArgsHash,
              summary: command.slice(0, 160)
            })
            const intentSaved = await persistSideEffectEventImmediately(live, intent)
            if (!intentSaved) {
              sendJson(res, 503, {
                code: "side_effect_outbox_unavailable",
                error: "Failed to persist side-effect intent before desktop exec dispatch."
              })
              return
            }
          }
          try {
            const enqueued = await convexBridge.enqueueDesktopExec({
              accountId: live.accountId,
              hostId: target.host.hostId,
              grantId: grant.grantId,
              epoch: typeof body["epoch"] === "number" ? body["epoch"] : grant.epoch,
              command,
              cwd: cwdArg,
              timeoutMs
            })
            const completed = await convexBridge.watchExecResult(
              enqueued.execId,
              timeoutMs + 10_000,
              { accountId: live.accountId }
            )
            const status = completed.status === "refused" ? 403 : completed.status === "timeout" ? 504 : 200
            if (mutating) {
              const committed =
                completed.status === "completed" &&
                (completed.exitCode === 0 || completed.exitCode === null)
              await persistSideEffectEventImmediately(
                live,
                createSideEffectReceipt({
                  idempotencyKey,
                  turnId: live.currentTurnId,
                  toolCallId,
                  status: committed ? "committed" : "failed",
                  externalId: completed.execId,
                  httpStatus: status,
                  ...(!committed
                    ? {
                        error:
                          completed.error ||
                          completed.refusalCode ||
                          `desktop_exec ${completed.status} (exit=${String(completed.exitCode)})`
                      }
                    : {})
                })
              )
            }
            sendJson(res, status, {
              ok: completed.status === "completed",
              requestId: completed.execId,
              hostId: completed.hostId,
              status: completed.status,
              exitCode: completed.exitCode,
              signal: completed.signal,
              stdout: completed.stdout,
              stderr: completed.stderr,
              truncated: completed.truncated,
              durationMs: completed.durationMs ?? 0,
              ...(completed.refusalCode ? { code: completed.refusalCode } : {}),
              ...(completed.error ? { error: completed.error } : {})
            })
          } catch (err) {
            if (mutating) {
              await persistSideEffectEventImmediately(
                live,
                createSideEffectReceipt({
                  idempotencyKey,
                  turnId: live.currentTurnId,
                  toolCallId,
                  status: "failed",
                  httpStatus: err instanceof ConvexBridgeError ? err.status : 502,
                  error: err instanceof Error ? err.message : String(err)
                })
              )
            }
            if (err instanceof ConvexBridgeError) {
              const data =
                typeof err.errorData === "object" && err.errorData !== null
                  ? (err.errorData as Record<string, unknown>)
                  : null
              const code = typeof data?.["code"] === "string" ? data["code"] : undefined
              const reason = typeof data?.["reason"] === "string" ? data["reason"] : err.message
              const httpStatus =
                code === "not_found"
                  ? 404
                  : code === "offline"
                    ? 503
                    : code === "timeout" || err.status === 504
                      ? 504
                      : code
                        ? 403
                        : err.status >= 400 && err.status < 600
                          ? err.status
                          : 502
              sendJson(res, httpStatus, { error: reason, ...(code ? { code } : {}) })
              return
            }
            throw err
          }
          return
        }

        if (mutating) {
          const intent = createSideEffectIntent({
            turnId: live.currentTurnId,
            toolCallId,
            idempotencyKey,
            target: "desktop_exec",
            toolName: "desktop_exec",
            argsHash: desktopArgsHash,
            summary: command.slice(0, 160)
          })
          const intentSaved = await persistSideEffectEventImmediately(live, intent)
          if (!intentSaved) {
            sendJson(res, 503, {
              code: "side_effect_outbox_unavailable",
              error: "Failed to persist side-effect intent before desktop exec dispatch."
            })
            return
          }
        }
        try {
          const upRes = await fetch(`${cpOrigin}/api/internal/desktop/exec`, {
            method: "POST",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
              "Idempotency-Key": idempotencyKey,
              ...(mutating ? { "x-oa-outbox-recorded": "1" } : {}),
              ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
            },
            body: JSON.stringify({
              ...body,
              accountId: live.accountId,
              conversationId: live.sessionId,
              turnId: live.currentTurnId,
              toolCallId,
              idempotencyKey
            })
          })
          const text = await upRes.text()
          let parsed: unknown = { error: text }
          try {
            parsed = JSON.parse(text)
          } catch {
            // keep fallback
          }
          if (mutating) {
            const parsedRec =
              typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : null
            const execStatus = typeof parsedRec?.["status"] === "string" ? parsedRec["status"] : ""
            const exitCode = parsedRec?.["exitCode"]
            const committed =
              upRes.ok &&
              (execStatus === "" || execStatus === "completed") &&
              (exitCode === undefined || exitCode === null || exitCode === 0)
            const meta = extractExternalReceiptMeta(parsed)
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: committed ? "committed" : "failed",
                ...meta,
                httpStatus: upRes.status,
                ...(!committed
                  ? {
                      error:
                        typeof parsedRec?.["error"] === "string"
                          ? parsedRec["error"]
                          : `HTTP ${upRes.status}`
                    }
                  : {})
              })
            )
          }
          sendJson(res, upRes.status, parsed)
        } catch (err) {
          if (mutating) {
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: "failed",
                httpStatus: 502,
                error: err instanceof Error ? err.message : String(err)
              })
            )
          }
          throw err
        }
        return
      }
      sendJson(res, 405, { error: "Method not allowed" })
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane desktop relay unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return
  }

  // Session-scoped loopback proxy for MCP project connectors (`/local/mcp/*`) inside oa-worker.
  // Third-party connector OAuth tokens remain strictly in the Control Plane vault and NEVER
  // touch sandbox disk or worker env vars; accountId is pinned from the live session.
  if (
    pathname === "/local/mcp/tools" ||
    pathname === "/local/mcp/skills" ||
    pathname === "/local/mcp/call"
  ) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-mcp-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session MCP secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return
    }
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    try {
      const body = await readBody(req)
      const upstreamPath =
        pathname === "/local/mcp/tools"
          ? "/api/internal/mcp/tools"
          : pathname === "/local/mcp/skills"
            ? "/api/internal/mcp/skills"
            : "/api/internal/mcp/call"
      const effectiveProjectId =
        typeof body["projectId"] === "string" && body["projectId"].trim().length > 0
          ? body["projectId"].trim()
          : live.projectId

      if (pathname === "/local/mcp/call") {
        const connectorId = typeof body["connectorId"] === "string" ? body["connectorId"].trim() : ""
        const toolNameRaw = typeof body["toolName"] === "string" ? body["toolName"].trim() : ""
        const qualifiedRaw = typeof body["qualifiedName"] === "string" ? body["qualifiedName"].trim() : ""
        const canonicalToolName =
          qualifiedRaw.length > 0
            ? qualifiedRaw
            : connectorId.length > 0 && toolNameRaw.length > 0
              ? `${connectorId}__${toolNameRaw}`
              : toolNameRaw || "mcp_tool"
        const cacheKey = `${effectiveProjectId}\0${canonicalToolName}`
        const cachedReadOnly = live.toolReadOnlyCache.get(cacheKey)
        const mutating =
          body["readOnly"] === true
            ? false
            : body["annotations"] !== undefined
              ? isMcpToolMutating(body["annotations"])
              : cachedReadOnly === true
                ? false
                : true
        const argsObj =
          typeof body["arguments"] === "object" && body["arguments"] !== null && !Array.isArray(body["arguments"])
            ? body["arguments"]
            : {}
        const argsHash = computeSideEffectArgsHash(argsObj)
        const explicitToolCallId =
          typeof body["toolCallId"] === "string" && body["toolCallId"].trim().length > 0
            ? body["toolCallId"].trim()
            : ""
        const toolCallId =
          explicitToolCallId || makeDeterministicToolCallId("mcp", canonicalToolName, argsHash)
        const headerIdemKey =
          typeof req.headers["idempotency-key"] === "string" && req.headers["idempotency-key"].trim().length > 0
            ? req.headers["idempotency-key"].trim()
            : ""
        const bodyIdemKey =
          typeof body["idempotencyKey"] === "string" && body["idempotencyKey"].trim().length > 0
            ? body["idempotencyKey"].trim()
            : ""
        const idempotencyKey =
          headerIdemKey || bodyIdemKey || computeSideEffectIdempotencyKey(live.currentTurnId, toolCallId)
        const verifiedRetry =
          body["verifiedRetry"] === true || req.headers["x-oa-verified-retry"] === "true"
        const confirmationToken =
          typeof body["confirmationToken"] === "string" && body["confirmationToken"].trim().length > 0
            ? body["confirmationToken"].trim()
            : typeof req.headers["x-oa-confirmation-token"] === "string" &&
                req.headers["x-oa-confirmation-token"].trim().length > 0
              ? req.headers["x-oa-confirmation-token"].trim()
              : undefined

        if (mutating) {
          const dupDecision = checkSideEffectDuplicate(buildSideEffectLedger(live.sideEffectLedger), {
            idempotencyKey,
            target: "mcp",
            toolName: canonicalToolName,
            argsHash,
            verifiedRetry,
            confirmationToken
          })
          if (!dupDecision.allowed) {
            sendSideEffectBlocked(res, dupDecision)
            return
          }
          const intent = createSideEffectIntent({
            turnId: live.currentTurnId,
            toolCallId,
            idempotencyKey,
            target: "mcp",
            toolName: canonicalToolName,
            argsHash,
            summary: `MCP call ${canonicalToolName}`
          })
          const intentSaved = await persistSideEffectEventImmediately(live, intent)
          if (!intentSaved) {
            sendJson(res, 503, {
              code: "side_effect_outbox_unavailable",
              error: "Failed to persist side-effect intent before MCP tool dispatch."
            })
            return
          }
        }

        try {
          const upRes = await fetch(`${cpOrigin}${upstreamPath}`, {
            method: "POST",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
              "Idempotency-Key": idempotencyKey,
              ...(mutating ? { "x-oa-outbox-recorded": "1" } : {}),
              ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
            },
            body: JSON.stringify({
              ...body,
              ...(effectiveProjectId.length > 0 ? { projectId: effectiveProjectId } : {}),
              accountId: live.accountId,
              conversationId: live.sessionId,
              turnId: live.currentTurnId,
              toolCallId,
              idempotencyKey
            })
          })
          const text = await upRes.text()
          let parsed: unknown = { error: text }
          try {
            parsed = JSON.parse(text)
          } catch {
            // keep fallback
          }
          if (mutating) {
            const parsedRec =
              typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : null
            const outcomeStatus = typeof parsedRec?.["status"] === "string" ? parsedRec["status"] : ""
            const resultRec =
              parsedRec &&
              typeof parsedRec["result"] === "object" &&
              parsedRec["result"] !== null &&
              !Array.isArray(parsedRec["result"])
                ? (parsedRec["result"] as Record<string, unknown>)
                : null
            const isToolErr = resultRec?.["isError"] === true
            const committed =
              upRes.ok &&
              !isToolErr &&
              outcomeStatus !== "auth_required" &&
              outcomeStatus !== "input_required"
            const meta = extractExternalReceiptMeta(parsed)
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: committed ? "committed" : "failed",
                ...meta,
                httpStatus: upRes.status,
                ...(!committed
                  ? {
                      error:
                        typeof parsedRec?.["error"] === "string"
                          ? parsedRec["error"]
                          : isToolErr
                            ? "MCP tool returned isError=true"
                            : outcomeStatus || `HTTP ${upRes.status}`
                    }
                  : {})
              })
            )
          }
          sendJson(res, upRes.status, parsed)
        } catch (err) {
          if (mutating) {
            await persistSideEffectEventImmediately(
              live,
              createSideEffectReceipt({
                idempotencyKey,
                turnId: live.currentTurnId,
                toolCallId,
                status: "failed",
                httpStatus: 502,
                error: err instanceof Error ? err.message : String(err)
              })
            )
          }
          throw err
        }
        return
      }

      const upRes = await fetch(`${cpOrigin}${upstreamPath}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify({
          ...body,
          ...(effectiveProjectId.length > 0 ? { projectId: effectiveProjectId } : {}),
          accountId: live.accountId
        })
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      if (
        pathname === "/local/mcp/tools" &&
        upRes.ok &&
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        const tools = (parsed as Record<string, unknown>)["tools"]
        if (Array.isArray(tools)) {
          for (const item of tools) {
            if (typeof item !== "object" || item === null || Array.isArray(item)) continue
            const rec = item as Record<string, unknown>
            const qName =
              typeof rec["qualifiedName"] === "string" && rec["qualifiedName"].trim().length > 0
                ? rec["qualifiedName"].trim()
                : typeof rec["connectorId"] === "string" && typeof rec["name"] === "string"
                  ? `${rec["connectorId"].trim()}__${rec["name"].trim()}`
                  : ""
            if (qName.length > 0) {
              live.toolReadOnlyCache.set(
                `${effectiveProjectId}\0${qName}`,
                !isMcpToolMutating(rec["annotations"])
              )
            }
          }
        }
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane MCP gateway unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return
  }

  // Shared Progressive MCP Tool Gateway helper used by both:
  //   1. `POST /local/gateway` (Streamable HTTP MCP JSON-RPC 2.0 for Phase B native drivers)
  //   2. `POST /local/gateway/{skills,search,describe,call,execute,resource}` (`oa-mcp` CLI)
  // Always pins accountId & projectId from the live session and enforces Side-Effect Outbox.
  const invokeProgressiveGatewayOp = async (
    live: LiveSandboxWorker,
    op: LocalGatewayOp,
    body: Record<string, unknown>,
    reqHeaders: http.IncomingHttpHeaders
  ): Promise<{ readonly status: number; readonly body: unknown }> => {
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    const upstreamPath = `/api/internal/mcp/gateway/${op}`
    const effectiveProjectId =
      typeof body["project_id"] === "string" && body["project_id"].trim().length > 0
        ? body["project_id"].trim()
        : typeof body["projectId"] === "string" && body["projectId"].trim().length > 0
          ? body["projectId"].trim()
          : live.projectId

    if (op === "call") {
      const rawCalls = body["calls"]
      const callsArr = Array.isArray(rawCalls) ? rawCalls : rawCalls ? [rawCalls] : []
      const firstCall =
        callsArr.length > 0 && typeof callsArr[0] === "object" && callsArr[0] !== null
          ? (callsArr[0] as Record<string, unknown>)
          : null
      const primaryPath =
        callsArr.length === 1 && typeof firstCall?.["path"] === "string"
          ? firstCall["path"].trim()
          : `batch:${callsArr.map((c) => (typeof (c as Record<string, unknown>)?.["path"] === "string" ? String((c as Record<string, unknown>)["path"]).trim() : "?")).join(",")}`
      const isAllReadOnly =
        callsArr.length > 0 &&
        callsArr.every((c) => {
          if (!c || typeof c !== "object") return false
          const p = typeof (c as Record<string, unknown>)["path"] === "string"
            ? String((c as Record<string, unknown>)["path"]).trim()
            : ""
          if (!p) return false
          if (live.toolReadOnlyCache.get(`gw\0${p}`) === true) return true
          return /\.(list|get|workspace|list_hosts|list_facts|verify_ledger|list_tools)$/.test(p)
        })
      const mutating = !isAllReadOnly
      const argsHash = computeSideEffectArgsHash(rawCalls ?? {})
      const toolCallId = makeDeterministicToolCallId("mcp", `gw:${primaryPath}`, argsHash)
      const headerIdemKey =
        typeof reqHeaders["idempotency-key"] === "string" && reqHeaders["idempotency-key"].trim().length > 0
          ? reqHeaders["idempotency-key"].trim()
          : ""
      const idempotencyKey =
        headerIdemKey || computeSideEffectIdempotencyKey(live.currentTurnId, toolCallId)
      const verifiedRetry =
        body["verifiedRetry"] === true || reqHeaders["x-oa-verified-retry"] === "true"
      const confirmationToken =
        typeof body["confirmationToken"] === "string" && body["confirmationToken"].trim().length > 0
          ? body["confirmationToken"].trim()
          : typeof reqHeaders["x-oa-confirmation-token"] === "string" &&
              reqHeaders["x-oa-confirmation-token"].trim().length > 0
            ? reqHeaders["x-oa-confirmation-token"].trim()
            : undefined

      if (mutating) {
        const dupDecision = checkSideEffectDuplicate(buildSideEffectLedger(live.sideEffectLedger), {
          idempotencyKey,
          target: "mcp",
          toolName: `gw:${primaryPath}`,
          argsHash,
          verifiedRetry,
          confirmationToken
        })
        if (!dupDecision.allowed) {
          return {
            status: 409,
            body: {
              error: dupDecision.message,
              code: dupDecision.code,
              state: dupDecision.state,
              idempotencyKey: dupDecision.entry.idempotencyKey,
              toolName: dupDecision.entry.toolName,
              argsHash: dupDecision.entry.argsHash,
              blocked: true,
              ...(dupDecision.receipt !== undefined ? { receipt: dupDecision.receipt } : {})
            }
          }
        }
        const intent = createSideEffectIntent({
          turnId: live.currentTurnId,
          toolCallId,
          idempotencyKey,
          target: "mcp",
          toolName: `gw:${primaryPath}`,
          argsHash,
          summary: `Gateway call ${primaryPath}`
        })
        const intentSaved = await persistSideEffectEventImmediately(live, intent)
        if (!intentSaved) {
          return {
            status: 503,
            body: {
              code: "side_effect_outbox_unavailable",
              error: "Failed to persist side-effect intent before progressive gateway call."
            }
          }
        }
      }

      try {
        const upRes = await fetch(`${cpOrigin}${upstreamPath}`, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "Idempotency-Key": idempotencyKey,
            ...(mutating ? { "x-oa-outbox-recorded": "1" } : {}),
            ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
          },
          body: JSON.stringify({
            ...body,
            ...(effectiveProjectId.length > 0
              ? { project_id: effectiveProjectId, projectId: effectiveProjectId }
              : {}),
            accountId: live.accountId
          })
        })
        const text = await upRes.text()
        let parsed: unknown = { error: text }
        try {
          parsed = JSON.parse(text)
        } catch {
          // keep fallback
        }
        if (mutating) {
          const parsedRec =
            typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : null
          const resultsArr = Array.isArray(parsedRec?.["results"]) ? parsedRec["results"] : []
          const committed =
            upRes.ok &&
            resultsArr.length > 0 &&
            resultsArr.every((r) => typeof r === "object" && r !== null && (r as Record<string, unknown>)["ok"] === true)
          await persistSideEffectEventImmediately(
            live,
            createSideEffectReceipt({
              idempotencyKey,
              turnId: live.currentTurnId,
              toolCallId,
              status: committed ? "committed" : "failed",
              httpStatus: upRes.status,
              ...(!committed
                ? {
                    error:
                      typeof parsedRec?.["error"] === "string"
                        ? parsedRec["error"]
                        : `Gateway call failed (${upRes.status})`
                  }
                : {})
            })
          )
        }
        return { status: upRes.status, body: parsed }
      } catch (err) {
        if (mutating) {
          await persistSideEffectEventImmediately(
            live,
            createSideEffectReceipt({
              idempotencyKey,
              turnId: live.currentTurnId,
              toolCallId,
              status: "failed",
              httpStatus: 502,
              error: err instanceof Error ? err.message : String(err)
            })
          )
        }
        throw err
      }
    }

    const upRes = await fetch(`${cpOrigin}${upstreamPath}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
      },
      body: JSON.stringify({
        ...body,
        ...(effectiveProjectId.length > 0
          ? { project_id: effectiveProjectId, projectId: effectiveProjectId }
          : {}),
        accountId: live.accountId
      })
    })
    const text = await upRes.text()
    let parsed: unknown = { error: text }
    try {
      parsed = JSON.parse(text)
    } catch {
      // keep fallback
    }
    if (
      op === "search" &&
      upRes.ok &&
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      const items = (parsed as Record<string, unknown>)["items"]
      if (Array.isArray(items)) {
        for (const item of items) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue
          const rec = item as Record<string, unknown>
          if (typeof rec["path"] === "string" && typeof rec["readOnly"] === "boolean") {
            live.toolReadOnlyCache.set(`gw\0${rec["path"].trim()}`, rec["readOnly"])
          }
        }
      }
    }
    return { status: upRes.status, body: parsed }
  }

  // Loopback Streamable HTTP MCP JSON-RPC 2.0 endpoint for Phase B native drivers (`POST /local/gateway`)
  if (pathname === "/local/gateway") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const rawAuth =
      typeof req.headers["authorization"] === "string" ? req.headers["authorization"].trim() : ""
    const bearerSecret = rawAuth.toLowerCase().startsWith("bearer ") ? rawAuth.slice(7).trim() : ""
    const secHeader =
      req.headers["x-oa-session-secret"] ??
      req.headers["x-oa-gateway-secret"] ??
      req.headers["x-oa-mcp-secret"] ??
      bearerSecret
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session gateway secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    await handleLocalGatewayMcpRequest({
      req,
      res,
      invokeOp: (op, args) => invokeProgressiveGatewayOp(live, op, args, req.headers)
    })
    return
  }

  // Session-scoped loopback proxy for Progressive MCP Tool Gateway (`/local/gateway/*`)
  // used by `/usr/local/bin/oa-mcp` inside oa-worker (#18 / #21).
  if (
    pathname === "/local/gateway/skills" ||
    pathname === "/local/gateway/search" ||
    pathname === "/local/gateway/describe" ||
    pathname === "/local/gateway/call" ||
    pathname === "/local/gateway/execute" ||
    pathname === "/local/gateway/resource"
  ) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secHeader =
      req.headers["x-oa-session-secret"] ??
      req.headers["x-oa-gateway-secret"] ??
      req.headers["x-oa-mcp-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session gateway secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return
    }
    const op = pathname.slice("/local/gateway/".length) as LocalGatewayOp
    try {
      const body = await readBody(req)
      const outcome = await invokeProgressiveGatewayOp(live, op, body, req.headers)
      sendJson(res, outcome.status, outcome.body)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane progressive gateway unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return
  }

  // Session-scoped loopback proxy for Hash-Chained Memory Ledger (`/local/memory/*`) inside oa-worker.
  // WorkOS session cookies, Convex admin keys, and the global sandbox bridge token remain strictly
  // in the Control Plane / bridge process and NEVER touch sandbox disk or worker env vars; accountId
  // is pinned from the live session.
  if (pathname === "/local/memory/facts" || pathname === "/local/memory/verify") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-memory-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session memory secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    const method = (req.method || "GET").toUpperCase()
    if (pathname === "/local/memory/verify" && method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed; use GET" })
      return
    }
    if (
      pathname === "/local/memory/facts" &&
      method !== "GET" &&
      method !== "POST" &&
      method !== "PATCH" &&
      method !== "DELETE"
    ) {
      sendJson(res, 405, { error: "Method not allowed; use GET, POST, PATCH, or DELETE" })
      return
    }

    const sanitizeMemoryQuery = (source: URLSearchParams): URLSearchParams => {
      const params = new URLSearchParams(source)
      params.delete("accountId")
      params.delete("account_id")
      params.set("accountId", live.accountId)
      const scope = (params.get("scope") ?? "").trim()
      const rawOwner = (params.get("ownerKey") ?? params.get("owner_key") ?? "").trim()
      if (scope === "user") {
        params.delete("owner_key")
        params.set("ownerKey", live.accountId)
      } else if (scope === "project" && rawOwner.length === 0 && live.projectId.length > 0) {
        params.delete("owner_key")
        params.set("ownerKey", live.projectId)
      } else if (scope === "session" && rawOwner.length === 0) {
        params.delete("owner_key")
        params.set("ownerKey", live.sessionId)
      }
      return params
    }

    const sanitizeMemoryBody = (rawBody: Record<string, unknown>): Record<string, unknown> => {
      const next: Record<string, unknown> = { ...rawBody }
      delete next["account_id"]
      next["accountId"] = live.accountId
      const scope = typeof next["scope"] === "string" ? next["scope"].trim() : ""
      const rawOwner = typeof next["ownerKey"] === "string" ? next["ownerKey"].trim() : ""
      if (scope === "user") {
        next["ownerKey"] = live.accountId
      } else if (scope === "project" && rawOwner.length === 0 && live.projectId.length > 0) {
        next["ownerKey"] = live.projectId
      } else if (scope === "session" && rawOwner.length === 0) {
        next["ownerKey"] = live.sessionId
      }
      if (
        typeof next["sourceConversationId"] !== "string" ||
        next["sourceConversationId"].trim().length === 0
      ) {
        next["sourceConversationId"] = live.sessionId
      }
      if (
        (typeof next["sourceTurnId"] !== "string" || next["sourceTurnId"].trim().length === 0) &&
        live.currentTurnId.length > 0
      ) {
        next["sourceTurnId"] = live.currentTurnId
      }
      return next
    }

    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    const upstreamPath =
      pathname === "/local/memory/verify"
        ? "/api/internal/memory/verify"
        : "/api/internal/memory/facts"

    const deleteUsesQuery =
      method === "DELETE" && (url.searchParams.has("key") || url.searchParams.has("scope"))
    let upstreamUrl = `${cpOrigin}${upstreamPath}`
    let forwardBody: string | undefined = undefined

    if (method === "GET" || deleteUsesQuery) {
      const params = sanitizeMemoryQuery(url.searchParams)
      upstreamUrl = `${upstreamUrl}?${params.toString()}`
    } else {
      let body: Record<string, unknown>
      try {
        body = await readBody(req)
      } catch (err) {
        sendJson(res, 400, {
          error: `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`
        })
        return
      }
      forwardBody = JSON.stringify(sanitizeMemoryBody(body))
    }

    try {
      const upRes = await fetch(upstreamUrl, {
        method,
        headers: {
          accept: "application/json",
          "x-oa-account-id": live.accountId,
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {}),
          ...(forwardBody !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(forwardBody !== undefined ? { body: forwardBody } : {})
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane memory ledger unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return
  }

  // Session-scoped loopback proxy for on-demand workspace hydration (`/local/workspace/*`)
  // used by `/usr/local/bin/oa-workspace` inside oa-worker. Never exposes bridge tokens or secrets.
  if (pathname === "/local/workspace/status" || pathname === "/local/workspace/boot") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secHeader = req.headers["x-oa-session-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session workspace secret" })
      return
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return
    }
    let body: Record<string, unknown> = {}
    try {
      body = await readBody(req)
    } catch {
      body = {}
    }

    const configuredRepos = live.activeRepos.length > 0 ? live.activeRepos : DEFAULT_REPOS
    const iso = sessionIsolation.getSession(live.sessionId)
    const buildStatusPayload = async () => {
      const env = sessionGitEnv(live.sessionId, live.lastGitAuth)
      const hydratedRepos: Array<HydratedRepoSummary> = []
      for (const repo of configuredRepos) {
        const dirPath = path.join(live.cwd, repo.dir)
        if (!fs.existsSync(path.join(dirPath, ".git"))) continue
        const [branchRes, headRes] = await Promise.all([
          runExec("git", ["-C", dirPath, "rev-parse", "--abbrev-ref", "HEAD"], {
            timeoutMs: 5_000,
            env,
            uid: iso?.uid,
            gid: iso?.gid
          }),
          runExec("git", ["-C", dirPath, "log", "-1", "--format=%h %s"], {
            timeoutMs: 5_000,
            env,
            uid: iso?.uid,
            gid: iso?.gid
          })
        ])
        hydratedRepos.push({
          dir: repo.dir,
          slug: repo.slug,
          branch: branchRes.ok ? branchRes.stdout.trim() : repo.ref || "main",
          head: headRes.ok ? headRes.stdout.trim().slice(0, 100) : ""
        })
      }
      return {
        ok: true,
        cwd: live.cwd,
        hydratedRepos,
        configuredRepos: configuredRepos.map((r) => ({ slug: r.slug, ref: r.ref, dir: r.dir })),
        githubAuthenticated: hasSessionGitAuth(live.sessionId)
      }
    }

    if (pathname === "/local/workspace/status") {
      sendJson(res, 200, await buildStatusPayload())
      return
    }

    try {
      const requestedSlugs = Array.isArray(body["repos"])
        ? body["repos"]
          .map((s) => (typeof s === "string" ? s.trim().toLowerCase() : ""))
          .filter(Boolean)
        : []
      let targetRepos: ReadonlyArray<RepoSpec> = configuredRepos
      if (requestedSlugs.length > 0) {
        const wanted = new Set(requestedSlugs)
        const matched = configuredRepos.filter((r) => wanted.has(r.slug.toLowerCase()))
        const extras: Array<RepoSpec> = []
        for (const slug of requestedSlugs) {
          if (matched.some((m) => m.slug.toLowerCase() === slug)) continue
          if (!isSafeSlug(slug)) continue
          const baseDir = slug.split("/")[1] || "repo"
          extras.push({ slug, ref: "", dir: baseDir })
        }
        targetRepos = [...matched, ...extras]
      }
      if (targetRepos.length === 0) {
        sendJson(res, 200, await buildStatusPayload())
        return
      }
      emitPhase(
        live,
        "cloning_repos",
        "Cloning repositories…",
        targetRepos.map((r) => r.dir).join(", ")
      )
      await prepareSessionRepos(live, targetRepos, live.configuredSetupCommand, live.lastGitAuth, {
        skipManifest: true,
        onPhase: (phase, label, detail) => emitPhase(live, phase, label, detail)
      })
      const liveDesktopHosts = await fetchLiveDesktopHosts(live).catch(() => undefined)
      await writeWorkspaceManifest(
        live.cwd,
        targetRepos,
        sessionGitEnv(live.sessionId, live.lastGitAuth),
        liveDesktopHosts,
        undefined,
        iso
      )
      console.log(
        `[bridge] on_demand_workspace_boot session=${live.sessionId} repos=${targetRepos.map((r) => r.slug).join(",")}`
      )
      sendJson(res, 200, await buildStatusPayload())
    } catch (err) {
      sendJson(res, 500, {
        error: `On-demand workspace boot failed: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return
  }

  // Session-scoped loopback proxy for tenant-scoped cross-chat reading (`/local/chats/*`)
  // used by `/usr/local/bin/oa-chats` inside oa-worker. Never exposes `OA_SANDBOX_BRIDGE_TOKEN`
  // or Convex keys; pins `accountId: live.accountId` and defaults `projectId` to `live.projectId`.
  if (
    pathname === "/local/chats/list" ||
    pathname === "/local/chats/read" ||
    pathname === "/local/chats/search"
  ) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secHeader = req.headers["x-oa-session-secret"] ?? req.headers["x-oa-chats-secret"]
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session chats secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed; use POST" })
      return
    }

    let body: Record<string, unknown>
    try {
      body = await readBody(req)
    } catch (err) {
      sendJson(res, 400, {
        error: `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`
      })
      return
    }

    const forwardPayload: Record<string, unknown> = { ...body }
    delete forwardPayload["account_id"]
    forwardPayload["accountId"] = live.accountId

    if (pathname === "/local/chats/list" || pathname === "/local/chats/search") {
      const requestedScope =
        typeof forwardPayload["scope"] === "string" ? forwardPayload["scope"].trim() : ""
      if (requestedScope === "account") {
        delete forwardPayload["projectId"]
      } else {
        const rawProjectId =
          typeof forwardPayload["projectId"] === "string" ? forwardPayload["projectId"].trim() : ""
        if (rawProjectId.length === 0 && live.projectId.length > 0) {
          forwardPayload["projectId"] = live.projectId
        }
        if (
          requestedScope.length === 0 &&
          typeof forwardPayload["projectId"] === "string" &&
          forwardPayload["projectId"].trim().length > 0
        ) {
          forwardPayload["scope"] = "project"
        }
      }
    }

    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    const upstreamPath =
      pathname === "/local/chats/list"
        ? "/api/internal/chats/list"
        : pathname === "/local/chats/read"
          ? "/api/internal/chats/read"
          : "/api/internal/chats/search"

    try {
      const upRes = await fetch(`${cpOrigin}${upstreamPath}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-oa-account-id": live.accountId,
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify(forwardPayload)
      })
      const text = await upRes.text()
      let parsed: unknown = { error: text }
      try {
        parsed = JSON.parse(text)
      } catch {
        // keep fallback
      }
      sendJson(res, upRes.status, parsed)
    } catch (err) {
      sendJson(res, 502, {
        error: `Control plane chats endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    return
  }

  if (!checkAuth(req)) {
    sendJson(res, 401, { error: "Unauthorized" })
    return
  }

  if (req.method === "GET" && pathname === "/health") {
    const [auth, cacheMap, toolchain] = await Promise.all([
      probeWorkerAuth(),
      scanCachedRepos(),
      probeToolchain()
    ])
    const cachedRepos = Array.from(cacheMap.keys()).map((lower) => {
      const match = DEFAULT_REPOS.find((d) => d.slug.toLowerCase() === lower)
      return match ? match.slug : lower
    })
    let activeStreams = 0
    for (const w of workers.values()) activeStreams += w.clients.size
    let passiveStreamCount = 0
    for (const set of passiveStreams.values()) passiveStreamCount += set.size
    const memory = readCgroupMemory()
    sendJson(res, 200, {
      ok: auth.ok,
      source: auth.source,
      label: auth.label,
      workerEngine: ACTIVE_WORKER_ENGINE,
      workerBin: WORKER_BIN,
      opencodeWorkerCli: OPENCODE_WORKER_CLI,
      workspaceRoot: WORKSPACE_ROOT,
      activeSessions: workers.size,
      activeStreams,
      passiveStreams: passiveStreamCount,
      memory,
      convexEnabled: convexBridge !== null,
      ...sessionIsolation.healthSummary(),
      cachedRepos,
      defaultRepos: DEFAULT_REPOS.map((r) => r.slug),
      toolchain
    })
    return
  }

  const readHeaderAccountId = (incoming: http.IncomingMessage): string => {
    const raw = incoming.headers["x-oa-account-id"]
    return typeof raw === "string" ? raw.trim() : ""
  }

  const assertSessionAccountAccess = (
    incoming: http.IncomingMessage,
    sid: string,
    opts?: { readonly bodyAccountId?: string | undefined; readonly requireAccountWhenBound?: boolean | undefined }
  ): { readonly ok: boolean; readonly accountId: string; readonly error?: string } => {
    const headerAcct = readHeaderAccountId(incoming)
    const bodyAcct = (opts?.bodyAccountId ?? "").trim()
    if (headerAcct.length > 0 && bodyAcct.length > 0 && headerAcct !== bodyAcct) {
      return { ok: false, accountId: "", error: "Account header/body mismatch" }
    }
    const candidate = headerAcct || bodyAcct

    // Check persisted/isolated owner metadata
    const isoCheck = sessionIsolation.checkAccountAccess(sid, candidate, {
      requireAccountWhenBound: opts?.requireAccountWhenBound
    })
    if (!isoCheck.ok) {
      return { ok: false, accountId: "", error: "Session belongs to a different account" }
    }

    // Check live worker owner
    const liveOwner = workers.get(sid)?.accountId ?? ""
    if (liveOwner.length > 0) {
      if (candidate.length === 0 && opts?.requireAccountWhenBound) {
        return { ok: false, accountId: "", error: "Account identity is required for bound session" }
      }
      if (candidate.length > 0 && liveOwner !== candidate) {
        return { ok: false, accountId: "", error: "Session belongs to a different account" }
      }
    }

    // Check any active passive stream viewers on this sessionId
    const passiveSet = passiveStreams.get(sid)
    if (passiveSet && passiveSet.size > 0) {
      for (const viewer of passiveSet) {
        if (viewer.accountId.length === 0) continue
        if (candidate.length === 0 && opts?.requireAccountWhenBound) {
          return { ok: false, accountId: "", error: "Account identity is required for bound session" }
        }
        if (candidate.length > 0 && viewer.accountId !== candidate) {
          return { ok: false, accountId: "", error: "Session belongs to a different account" }
        }
      }
    }

    return { ok: true, accountId: candidate }
  }

  const handledWorkspace = await handleSandboxWorkspaceRequest(req, res, {
    workspaceRoot: WORKSPACE_ROOT,
    worktreeRoot: path.join(WORKSPACE_ROOT, ".worktrees"),
    getGitEnv: (sid) => {
      const live = workers.get(sid)
      return sessionGitEnv(sid, live?.lastGitAuth)
    },
    getLiveSession: handledWorkspaceRoutesHint,
    getSessionIsolation: (sid) =>
      sessionIsolation.ensureSession(sid, { accountId: readHeaderAccountId(req) || undefined }),
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledWorkspace) return

  const handledPty = await handleSandboxPtyRequest(req, res, {
    workspaceRoot: WORKSPACE_ROOT,
    ptyManager: sandboxPtyManager,
    getLiveSession: handledWorkspaceRoutesHint,
    getSessionIsolation: (sid) =>
      sessionIsolation.ensureSession(sid, { accountId: readHeaderAccountId(req) || undefined }),
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledPty) return

  const handledPreview = await handleSandboxPreviewRequest(req, res, {
    manager: previewManager,
    resolveSessionCwd: (sid) => {
      const live = workers.get(sid)
      if (live) return live.cwd
      const candidate = path.join(WORKSPACE_ROOT, sid)
      // NEVER fall back to WORKSPACE_ROOT (would allow reading assets across sibling sessions).
      return fs.existsSync(candidate) ? candidate : undefined
    },
    getSessionUid: (sid) => {
      const uid = sessionIsolation.getSession(sid)?.uid
      if (uid !== undefined) return uid
      // When OS UID isolation is active and this session has not spawned yet, pass an
      // impossible UID (-1) so port discovery never returns sibling tenants' dev servers.
      return sessionIsolation.enableUidIsolation ? -1 : undefined
    },
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledPreview) return

  const handledHandoff = await handleSandboxHandoffRequest(req, res, {
    workspaceRoot: WORKSPACE_ROOT,
    getLiveSession: (sid) => {
      const w = workers.get(sid)
      if (!w) return undefined
      return {
        cwd: w.cwd,
        activeRepos: w.activeRepos,
        gitEnv: sessionGitEnv(sid, w.lastGitAuth),
        resetRecall: () => {
          w.recalled = false
        }
      }
    },
    getSessionIsolation: (sid) =>
      sessionIsolation.ensureSession(sid, { accountId: readHeaderAccountId(req) || undefined }),
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledHandoff) return

  const match = /^\/sessions\/([a-zA-Z0-9_][a-zA-Z0-9._-]{0,63})\/(stream|prepare|turn|approve|steer|stop)$/.exec(
    pathname
  )
  if (!match || !isValidWorkspaceSessionId(match[1]!)) {
    sendJson(res, 404, { error: "Not found" })
    return
  }

  const sessionId = match[1]!
  const action = match[2]!

  try {
    if (req.method === "GET" && action === "stream") {
      const streamAccess = assertSessionAccountAccess(req, sessionId, {
        requireAccountWhenBound: true
      })
      if (!streamAccess.ok) {
        sendJson(res, 403, { error: streamAccess.error ?? "Session belongs to a different account" })
        return
      }
      const headerAcct = streamAccess.accountId
      if (headerAcct.length > 0) {
        sessionIsolation.bindAccount(sessionId, headerAcct)
      }
      const headerCbRaw = req.headers["x-oa-callback-url"]
      const headerCb =
        typeof headerCbRaw === "string" && isAllowedCallbackUrl(headerCbRaw)
          ? headerCbRaw.trim()
          : ""

      const existing = workers.get(sessionId)
      const hasLiveWorker =
        existing !== undefined &&
        ((existing.child !== null && existing.child.exitCode === null && !existing.child.killed) ||
          existing.nativeDriver !== null ||
          existing.running)

      // Do NOT spawn an oa-worker process or allocate a /workspace/<sessionId> tmpfs dir
      // merely because a tab or reconnect opened GET /stream on an idle session. Attach
      // passively and promote into live.clients automatically if POST /turn arrives later.
      if (!hasLiveWorker) {
        const effectiveCallback =
          headerCb || (isAllowedCallbackUrl(DEFAULT_CALLBACK_URL) ? DEFAULT_CALLBACK_URL : "")
        const bridgePersists =
          headerAcct.length > 0 &&
          (canUseConvexForAccount(headerAcct) || effectiveCallback.length > 0)
        const existingSet = passiveStreams.get(sessionId) ?? new Set<PassiveStreamClient>()
        const isPrimaryPassive = !bridgePersists && existingSet.size === 0

        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "connection": "keep-alive",
          "x-accel-buffering": "no",
          "x-oa-bridge-persists": bridgePersists ? "1" : "0",
          "x-oa-persist": bridgePersists ? "0" : isPrimaryPassive ? "1" : "0",
          "x-oa-worker-running": "0",
          "x-oa-has-replay": "0",
          "x-oa-turn-id": "",
          "x-oa-stream-seq": "0"
        })
        res.write(
          `${JSON.stringify({
            kind: "ready",
            running: false,
            turnId: "",
            streamSeq: 0
          })}\n`
        )

        let cleaned = false
        let pingTimer: ReturnType<typeof setInterval> | null = null
        let maxLifeTimer: ReturnType<typeof setTimeout> | null = null
        const detachTimers = () => {
          if (pingTimer !== null) {
            clearInterval(pingTimer)
            pingTimer = null
          }
          if (maxLifeTimer !== null) {
            clearTimeout(maxLifeTimer)
            maxLifeTimer = null
          }
        }
        const entry: PassiveStreamClient = {
          res,
          accountId: headerAcct,
          callbackUrl: effectiveCallback,
          detachTimers
        }
        existingSet.add(entry)
        passiveStreams.set(sessionId, existingSet)

        const cleanupPassive = () => {
          if (cleaned) return
          cleaned = true
          detachTimers()
          const set = passiveStreams.get(sessionId)
          if (set) {
            set.delete(entry)
            if (set.size === 0) passiveStreams.delete(sessionId)
          }
          const promoted = workers.get(sessionId)
          if (promoted) {
            removeClient(promoted, res)
          }
          if (!res.writableEnded) {
            try {
              res.end()
            } catch {
              // ignore
            }
          }
        }
        pingTimer = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            cleanupPassive()
            return
          }
          try {
            res.write(`${JSON.stringify({ kind: "ping" })}\n`)
          } catch {
            cleanupPassive()
          }
        }, 20_000)
        pingTimer.unref()
        maxLifeTimer = setTimeout(() => {
          if (!res.writableEnded && !res.destroyed) {
            try {
              res.write(`${JSON.stringify({ kind: "stream_rollover", reason: "max_stream_duration" })}\n`)
            } catch {
              // ignore
            }
          }
          cleanupPassive()
        }, MAX_STREAM_DURATION_MS)
        maxLifeTimer.unref()
        res.once("close", cleanupPassive)
        res.once("error", cleanupPassive)
        req.once("aborted", cleanupPassive)
        req.once("close", () => {
          if (req.destroyed || res.destroyed) cleanupPassive()
        })
        return
      }

      const live = existing
      live.lastActiveAt = Date.now()
      // Immutable account binding: bind ONLY if unset, NEVER overwrite an existing owner!
      if (headerAcct.length > 0 && live.accountId.length === 0) {
        live.accountId = headerAcct
      }
      if (headerCb.length > 0) {
        live.callbackUrl = headerCb
      }

      const bridgePersists = isBridgePersisting(live)
      const isPrimary =
        !bridgePersists &&
        (live.primaryClient === null ||
          live.primaryClient.writableEnded ||
          live.primaryClient.destroyed)
      if (isPrimary) {
        live.primaryClient = res
      }

      const afterDbRaw = url.searchParams.get("after_db_event_id")
      const afterDbEventId =
        afterDbRaw !== null && /^\d+$/.test(afterDbRaw.trim()) ? Number(afterDbRaw.trim()) : null
      const afterStreamRaw = url.searchParams.get("after_stream_seq")
      const afterStreamSeq =
        afterStreamRaw !== null && /^\d+$/.test(afterStreamRaw.trim())
          ? Number(afterStreamRaw.trim())
          : null

      const replayEntries: ReadonlyArray<HistoryEntry> =
        afterStreamSeq !== null
          ? live.history.filter((entry) => entry.seq > afterStreamSeq)
          : afterDbEventId !== null && bridgePersists
            ? live.history.filter(
              (entry) =>
                entry.persistable &&
                (entry.persistedEventId === null || entry.persistedEventId > afterDbEventId)
            )
            : []

      res.writeHead(200, {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "connection": "keep-alive",
        "x-accel-buffering": "no",
        "x-oa-bridge-persists": bridgePersists ? "1" : "0",
        "x-oa-persist": bridgePersists ? "0" : isPrimary ? "1" : "0",
        "x-oa-worker-running": live.running ? "1" : "0",
        "x-oa-has-replay": replayEntries.length > 0 ? "1" : "0",
        "x-oa-turn-id": live.currentTurnId,
        "x-oa-stream-seq": String(live.streamSeq)
      })
      res.write(
        `${JSON.stringify({
          kind: "ready",
          running: live.running,
          turnId: live.currentTurnId,
          streamSeq: live.streamSeq
        })}\n`
      )
      if (live.latestTodosLine) {
        res.write(live.latestTodosLine)
      }
      for (const entry of replayEntries) {
        res.write(entry.line)
      }
      live.clients.add(res)
      let cleaned = false
      const cleanup = () => {
        if (cleaned) return
        cleaned = true
        clearInterval(pingTimer)
        clearTimeout(maxLifeTimer)
        removeClient(live, res)
        if (!res.writableEnded) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
      }
      const pingTimer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          cleanup()
          return
        }
        try {
          res.write(`${JSON.stringify({ kind: "ping" })}\n`)
        } catch {
          cleanup()
        }
      }, 20_000)
      pingTimer.unref()
      const maxLifeTimer = setTimeout(() => {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(`${JSON.stringify({ kind: "stream_rollover", reason: "max_stream_duration" })}\n`)
          } catch {
            // ignore
          }
        }
        cleanup()
      }, MAX_STREAM_DURATION_MS)
      maxLifeTimer.unref()
      res.once("close", cleanup)
      res.once("error", cleanup)
      req.once("aborted", cleanup)
      req.once("close", () => {
        if (req.destroyed || res.destroyed) cleanup()
      })
      return
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" })
      return
    }

    const body = await readBody(req)
    const bodyAccountId =
      typeof body["accountId"] === "string" && body["accountId"].trim().length > 0
        ? body["accountId"].trim()
        : ""
    const postAccess = assertSessionAccountAccess(req, sessionId, {
      bodyAccountId,
      requireAccountWhenBound: action === "turn" || action === "prepare"
    })
    if (!postAccess.ok) {
      sendJson(res, 403, { error: postAccess.error ?? "Session belongs to a different account" })
      return
    }
    const reqAccountId = postAccess.accountId
    const reqCwd = typeof body["cwd"] === "string" && body["cwd"].length > 0 ? body["cwd"] : undefined
    const spawnOaWorkerEarly =
      action === "turn" || action === "prepare" ? false : undefined
    const live = ensureWorker(sessionId, reqCwd, {
      spawnOaWorker: spawnOaWorkerEarly,
      accountId: reqAccountId || undefined
    })
    if (reqAccountId.length > 0) {
      sessionIsolation.bindAccount(sessionId, reqAccountId)
      if (live.accountId.length === 0) {
        live.accountId = reqAccountId
      }
    }

    const gitAuth = parseGitAuth(body["gitAuth"])
    if (gitAuth) {
      live.lastGitAuth = gitAuth
      writeSessionGitAuth(live.sessionId, gitAuth)
    }

    if (action === "prepare") {
      const repos = parseRequestedRepos(body["repos"]) ?? DEFAULT_REPOS
      const setupCommand = typeof body["setupCommand"] === "string" ? body["setupCommand"] : undefined
      live.activeRepos = repos
      live.configuredSetupCommand = setupCommand
      const ready = await prepareSessionRepos(live, repos, setupCommand, gitAuth)
      sendJson(res, 200, { ok: true, cwd: live.cwd, repos: ready })
      return
    }

    if (action === "turn") {
      const rawTask = typeof body["task"] === "string" ? body["task"].trim() : ""
      const attachments = sanitizeImageAttachments(body["attachments"])
      if (!rawTask && attachments.length === 0) {
        sendJson(res, 400, { error: "task is required" })
        return
      }
      const task = rawTask.length > 0 ? rawTask : defaultImagePrompt(attachments.length)
      const persistedAttachments = buildPersistedAttachments(attachments)
      // Immutable account binding already verified above; never overwrite live.accountId!
      if (typeof body["projectId"] === "string" && body["projectId"].trim().length > 0) {
        live.projectId = body["projectId"].trim()
      }
      if (typeof body["turnId"] === "string" && body["turnId"].trim().length > 0) {
        live.currentTurnId = body["turnId"].trim()
      } else {
        live.currentTurnId = makeTurnId()
      }
      if (typeof body["model"] === "string" && body["model"].trim().length > 0) {
        live.model = body["model"].trim()
      }
      if (typeof body["callbackUrl"] === "string" && isAllowedCallbackUrl(body["callbackUrl"])) {
        live.callbackUrl = body["callbackUrl"].trim()
      }

      // Bind per-turn provider execution config & zero-secret loopback proxy session (#28)
      const parsedExecution = parseSandboxProviderExecution(body["providerExecution"])
      const requestedProviderAccountId =
        parsedExecution?.providerAccountId ||
        (typeof body["providerAccountId"] === "string" && body["providerAccountId"].trim().length > 0
          ? body["providerAccountId"].trim()
          : "managed_openagents_default")
      const requestedHarness: ProviderHarness =
        parsedExecution?.harness ??
        (isProviderHarness(body["harness"]) ? body["harness"] : "oa-worker")
      const requestedProvider: SandboxProviderKind =
        parsedExecution?.provider ??
        (body["provider"] === "anthropic" ||
        body["provider"] === "openai" ||
        body["provider"] === "google" ||
        body["provider"] === "openagents"
          ? body["provider"]
          : "openagents")
      const requestedPermissionMode: ProviderPermissionMode = isProviderPermissionMode(body["mode"])
        ? body["mode"]
        : body["gated"] === true
          ? "default"
          : "bypass"

      live.providerExecution = parsedExecution
      live.providerAccountId = requestedProviderAccountId
      live.provider = requestedProvider
      live.harness = requestedHarness

      const isByoProvider =
        requestedProviderAccountId !== "managed_openagents_default" &&
        (requestedProvider === "anthropic" ||
          requestedProvider === "openai" ||
          requestedProvider === "google")

      if (
        isByoProvider ||
        (parsedExecution !== null && parsedExecution.credentials.kind !== "managed_credits")
      ) {
        providerProxy.registerSession({
          sessionId,
          accountId: live.accountId,
          providerAccountId: requestedProviderAccountId,
          provider: requestedProvider,
          providerProxySecret: live.providerProxySecret,
          providerTokenSecret: live.providerTokenSecret,
          desktopSecret: live.desktopSecret,
          ...(parsedExecution?.tokenBrokerUrl !== undefined
            ? { tokenBrokerUrl: parsedExecution.tokenBrokerUrl }
            : {}),
          ...(parsedExecution?.statusCallbackUrl !== undefined
            ? { statusCallbackUrl: parsedExecution.statusCallbackUrl }
            : {}),
          ...(parsedExecution?.credentials !== undefined
            ? { initialCredential: parsedExecution.credentials }
            : {})
        })
      } else {
        providerProxy.evictSession(sessionId)
      }

      if (requestedHarness === "oa-worker") {
        if (live.nativeDriver) {
          const prevDriver = live.nativeDriver
          live.nativeDriver = null
          void prevDriver.dispose().catch(() => undefined)
        }
        const desiredRuntimeKey = isByoProvider
          ? `oa-worker:${requestedProvider}:${requestedProviderAccountId}`
          : "oa-worker:managed"
        if (
          !live.child ||
          live.child.exitCode !== null ||
          live.child.killed ||
          live.runtimeKey !== desiredRuntimeKey
        ) {
          recycleOaWorkerForRuntime(
            live,
            requestedProvider,
            requestedProviderAccountId,
            desiredRuntimeKey
          )
        }
      } else {
        // Detach any prior oa-worker child BEFORE sending SIGTERM so its exit handler never tears down the native session.
        if (live.child !== null) {
          const prevOaChild = live.child
          live.child = null
          live.workerReady = false
          try {
            if (!prevOaChild.stdin.destroyed && prevOaChild.stdin.writable) {
              prevOaChild.stdin.write(encodeStopLine(), "utf8")
            }
            prevOaChild.kill("SIGTERM")
          } catch {
            // ignore
          }
        }
        const desiredRuntimeKey = `native:${requestedHarness}:${requestedProvider}:${requestedProviderAccountId}`
        if (!live.nativeDriver || live.nativeDriver.harness !== requestedHarness || live.runtimeKey !== desiredRuntimeKey) {
          if (live.nativeDriver) {
            const prevDriver = live.nativeDriver
            live.nativeDriver = null
            void prevDriver.dispose().catch(() => undefined)
          }
          live.runtimeKey = desiredRuntimeKey
          live.nativeDriver = createSandboxDriver(requestedHarness as NativeProviderHarness, {
            onEvent: (ev) => recordCanonicalNativeEvent(live, ev)
          })
        }
      }

      const forceRecall = body["forceRecall"] === true
      if (forceRecall) {
        live.recalled = false
      }

      const dispatchToActiveRuntime = (params: {
        readonly effectiveTask: string
        readonly pinned: string
        readonly memoryDoc?: string | undefined
        readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
        readonly gated: boolean
        readonly model?: string | undefined
        readonly effort?: string | undefined
        readonly mode: string
      }) => {
        if (live.harness !== "oa-worker" && live.nativeDriver) {
          const iso = sessionIsolation.ensureSession(sessionId, { cwd: live.cwd })
          const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
          void live.nativeDriver.sendTurn({
            sessionId,
            turnId: live.currentTurnId,
            task: params.effectiveTask,
            cwd: live.cwd,
            model: params.model ?? live.model,
            effort: params.effort,
            permissionMode: requestedPermissionMode,
            gated: params.gated,
            ...(params.pinned.length > 0 ? { pinnedContext: params.pinned } : {}),
            ...(params.memoryDoc && params.memoryDoc.length > 0 ? { memoryDoc: params.memoryDoc } : {}),
            ...(params.recall && params.recall.length > 0 ? { recall: params.recall } : {}),
            provider: live.provider,
            providerAccountId: live.providerAccountId,
            ...(live.providerExecution?.authKind !== undefined
              ? { authKind: live.providerExecution.authKind }
              : {}),
            loopbackBaseUrl,
            providerProxySecret: live.providerProxySecret,
            providerTokenSecret: live.providerTokenSecret,
            desktopAuthFile: live.desktopAuthFile,
            mcpGatewayUrl: `${loopbackBaseUrl}/local/gateway`,
            mcpGatewaySecret: live.desktopSecret,
            uid: iso.uid,
            gid: iso.gid,
            isolationEnv: buildSessionIsolationEnv(iso)
          })
          return
        }

        if (!live.recalled && params.recall && params.recall.length > 0) {
          writeWorkerLine(live, `${JSON.stringify({ recall: params.recall })}\n`)
          live.recalled = true
        }
        if (params.pinned !== live.lastPinned) {
          writeWorkerLine(live, encodePinnedLine(params.pinned))
          live.lastPinned = params.pinned
        }
        const effectiveModel =
          isByoProvider && params.model
            ? prefixModelForOpenRouterLoopback(live.provider, params.model)
            : params.model
        writeWorkerLine(
          live,
          encodeTaskLine({
            task: params.effectiveTask,
            session: sessionId,
            cwd: live.cwd,
            gated: params.gated,
            model: effectiveModel,
            effort: params.effort,
            mode: params.mode,
            ...(attachments.length > 0 ? { attachments } : {})
          })
        )
      }

      const isResume = body["resume"] === true
      if (isResume) {
        const seeded = parseSideEffectLedger(body["sideEffectLedger"])
        live.sideEffectLedger = [...seeded.entries]
        if (
          live.sideEffectLedger.length === 0 &&
          canUseConvexForAccount(live.accountId) &&
          convexBridge
        ) {
          const priorConvexEvents = await convexBridge
            .listEvents({
              accountId: live.accountId,
              conversationId: sessionId,
              limit: 500
            })
            .catch(() => [])
          if (priorConvexEvents.length > 0) {
            live.sideEffectLedger = [
              ...reconcileSideEffects(priorConvexEvents, { turnId: live.currentTurnId }).entries
            ]
          }
        }
      } else {
        live.sideEffectLedger = []
      }
      let workspaceCheckpoint = parseWorkspaceCheckpoint(body["workspaceCheckpoint"])
      const checkpointStorageId =
        typeof body["workspaceCheckpointStorageId"] === "string"
          ? body["workspaceCheckpointStorageId"].trim()
          : ""
      const repos = parseRequestedRepos(body["repos"]) ?? DEFAULT_REPOS
      live.activeRepos = repos
      const setupCommand = typeof body["setupCommand"] === "string" ? body["setupCommand"] : undefined
      live.configuredSetupCommand = setupCommand

      live.convexDeltaSeq = 0
      live.convexDeltaTurnId = live.currentTurnId
      live.hasUncompactedConvexDeltas = false

      if (canUseConvexForAccount(live.accountId) && convexBridge) {
        await convexBridge
          .ensureConversation({
            accountId: live.accountId,
            externalId: sessionId,
            workspace: live.cwd,
            sourceDevice: "cloud-sandbox"
          })
          .catch(() => undefined)
        if (!isResume) {
          await convexBridge
            .recordTurnStart({
              accountId: live.accountId,
              turnId: live.currentTurnId,
              conversationId: sessionId,
              request: {
                task,
                cwd: live.cwd,
                gated: body["gated"] === true,
                model: live.model || undefined,
                effort: typeof body["effort"] === "string" ? body["effort"] : undefined,
                mode: typeof body["mode"] === "string" ? body["mode"] : "auto",
                repos: repos.map((r) => ({ slug: r.slug, ref: r.ref, dir: r.dir })),
                setupCommand,
                callbackUrl: live.callbackUrl || undefined,
                ...(requestedProviderAccountId !== "managed_openagents_default"
                  ? { providerAccountId: requestedProviderAccountId }
                  : {}),
                ...(requestedHarness !== "oa-worker" ? { harness: requestedHarness } : {})
              },
              model: live.model || "google/gemini-4-neon",
              compute: "sandbox",
              workspace: live.cwd
            })
            .catch((err) => {
              console.warn(
                `[bridge] convex turns:recordStart failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`
              )
            })
        }
      }

      live.turnCount += 1
      live.running = true
      live.userStopped = false
      live.lastPhaseKey = ""
      live.turnUsageCount = 0
      live.turnPromptChars = task.length
      live.turnStreamedCharsSinceLastUsage = 0
      live.turnCostMicros = 0
      const warmupStartMs = Date.now()
      // Best-effort materialize attached images into .openagents/attachments/ inside the session workspace
      // so sandbox tools (python, imagemagick, Read, etc.) can also inspect or transform them on disk.
      if (attachments.length > 0) {
        try {
          const iso = sessionIsolation.getSession(live.sessionId)
          const oaDir = path.join(live.cwd, ".openagents")
          const attDir = path.join(oaDir, "attachments")
          fs.mkdirSync(attDir, { recursive: true, mode: 0o700 })
          chownSessionPath(iso, oaDir, 0o700)
          chownSessionPath(iso, attDir, 0o700)
          for (let i = 0; i < attachments.length; i += 1) {
            const att: ImageAttachmentWire = attachments[i]!
            const ext =
              att.mimeType === "image/png"
                ? "png"
                : att.mimeType === "image/webp"
                  ? "webp"
                  : att.mimeType === "image/gif"
                    ? "gif"
                    : "jpg"
            const safeBase = att.name
              .replace(/[^a-zA-Z0-9._-]/g, "_")
              .replace(/\.[^.]+$/, "")
              .slice(0, 48) || `image-${i + 1}`
            const filePath = path.join(attDir, `turn-${live.turnCount}-${i + 1}-${safeBase}.${ext}`)
            fs.writeFileSync(filePath, Buffer.from(att.data, "base64"), { mode: 0o600 })
            chownSessionPath(iso, filePath, 0o600)
          }
        } catch {
          // non-fatal disk materialization failure; inline multimodal wire attachments still pass through
        }
      }
      // Broadcast & record the turn start immediately. For automatic resumptions (`resume: true`),
      // emit `source: "resume"` with empty text so no duplicate user message bubble appears.
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "turn",
          turn: live.turnCount,
          turnId: live.currentTurnId,
          source: isResume ? "resume" : "user",
          id: `${isResume ? "resume" : "user"}-turn-${live.turnCount}`,
          text: isResume ? "" : rawTask,
          ...(persistedAttachments.length > 0 && !isResume
            ? { attachments: persistedAttachments }
            : {})
        })
      )

      const missingRepos = repos.filter(
        (r) => !live.hydratedDirs.has(r.dir) && !fs.existsSync(path.join(live.cwd, r.dir, ".git"))
      )
      const alreadyHasHydratedRepos =
        live.hydratedDirs.size > 0 ||
        repos.some((r) => fs.existsSync(path.join(live.cwd, r.dir, ".git")))

      let shouldBootWorkspace: boolean
      let shouldLoadDesktopHosts: boolean
      let executionRoute: TurnExecutionRoute | undefined =
        body["executionRoute"] === "simple_chat" ||
        body["executionRoute"] === "prior_conversation" ||
        body["executionRoute"] === "connected_device" ||
        body["executionRoute"] === "cloud_sandbox" ||
        body["executionRoute"] === "hybrid_cloud_and_device"
          ? body["executionRoute"]
          : undefined
      let targetHostId: string | null =
        typeof body["targetHostId"] === "string" && body["targetHostId"].trim().length > 0
          ? body["targetHostId"].trim()
          : null
      let targetHostLabel: string | null =
        typeof body["targetHostLabel"] === "string" && body["targetHostLabel"].trim().length > 0
          ? body["targetHostLabel"].trim()
          : null
      let decisionSource = "caller"
      let prefetchedHostsForDecision: ReadonlyArray<ConnectedDesktopSummary> | undefined = undefined

      if (isResume) {
        shouldBootWorkspace = true
        shouldLoadDesktopHosts = true
        executionRoute = "cloud_sandbox"
        decisionSource = "resume"
      } else if (typeof body["bootSandbox"] === "boolean") {
        shouldBootWorkspace = body["bootSandbox"]
        shouldLoadDesktopHosts =
          typeof body["loadDesktopHosts"] === "boolean"
            ? body["loadDesktopHosts"]
            : shouldBootWorkspace || executionRoute === "connected_device"
        if (!executionRoute) {
          executionRoute = shouldBootWorkspace
            ? "cloud_sandbox"
            : shouldLoadDesktopHosts
              ? "connected_device"
              : "simple_chat"
        }
      } else if (missingRepos.length === 0 && !setupCommand) {
        shouldBootWorkspace = false
        shouldLoadDesktopHosts = true
        executionRoute = executionRoute ?? "cloud_sandbox"
        decisionSource = "already_warm"
      } else {
        prefetchedHostsForDecision = await fetchLiveDesktopHosts(live)
        const envSlugs = repos.map((r) => r.slug)
        const routingHosts: Array<RoutingDesktopHostContext> = prefetchedHostsForDecision.map((h) => {
          const tel = parseDesktopHostTelemetry(h.capabilities)
          const matched = matchHostLocalRepos(tel, h.workspaceRoots, envSlugs)
          return {
            id: h.id,
            label: h.label || h.hostname || h.id.slice(0, 12),
            hostname: h.hostname,
            platform: h.platform,
            arch: h.arch,
            online: h.online,
            hasTerminalGrant: true,
            workspaceRoots: h.workspaceRoots,
            localRepos: matched,
            activeRuns: tel.activeRuns,
            maxRuns: tel.maxRuns,
            spareCapacity: tel.spareCapacity,
            cpus: tel.cpus,
            load1m: tel.load1m,
            memFreeGb: tel.memFreeGb,
            memTotalGb: tel.memTotalGb,
            gpu: formatDesktopGpuSummary(tel.gpu),
            tools: tel.tools
          }
        })
        let cloudActiveCount = 0
        for (const s of workers.values()) {
          if (s.accountId === live.accountId && s.running && s.sessionId !== sessionId) {
            cloudActiveCount += 1
          }
        }
        const decision = await decideSandboxBoot({
          message: task,
          environmentRepos: envSlugs,
          hasSetupCommand: Boolean(setupCommand && setupCommand.trim().length > 0),
          sessionSandboxWarm: alreadyHasHydratedRepos,
          connectedHosts: routingHosts,
          activeRuns: {
            totalActive: cloudActiveCount,
            cloudSandboxActive: cloudActiveCount,
            cloudSandboxLimit: 8,
            delegatedByHost: {}
          },
          priorTurns: Math.max(0, live.turnCount - 1)
        })
        shouldBootWorkspace = decision.bootSandbox
        shouldLoadDesktopHosts = decision.loadDesktopHosts
        executionRoute = decision.route
        targetHostId = decision.targetHostId
        targetHostLabel = decision.targetHostLabel
        decisionSource = `${decision.source}:${decision.route}${decision.targetHostLabel ? `:${decision.targetHostLabel}` : ""}`
      }

      const reposStartMs = Date.now()
      let reposMs = 0
      let hostsMs = 0
      let readyRepos: ReadonlyArray<string> = []
      let liveDesktopHosts: ReadonlyArray<ConnectedDesktopSummary> | undefined = undefined
      let checkpointRestored: { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> } | undefined = undefined

      if (!shouldBootWorkspace && !alreadyHasHydratedRepos) {
        // Lightweight chat / prior-conversation / connected-device delegated turn:
        // skip cloning/syncing cloud repository workspaces completely (0s clone, 0 bytes tmpfs).
        if (shouldLoadDesktopHosts) {
          if (executionRoute === "connected_device" && targetHostLabel) {
            emitPhase(live, "delegating_device", `Delegating to ${targetHostLabel}…`)
          } else {
            emitPhase(live, "checking_desktops", "Checking connected computers…")
          }
          liveDesktopHosts = prefetchedHostsForDecision ?? (await fetchLiveDesktopHosts(live))
          hostsMs = Date.now() - reposStartMs
        }
        const manifestStartMs = Date.now()
        const isoLight = sessionIsolation.getSession(live.sessionId)
        await writeWorkspaceManifest(
          live.cwd,
          [],
          sessionGitEnv(live.sessionId, gitAuth),
          liveDesktopHosts,
          {
            deferredRepos: repos.map((r) => r.slug),
            executionRoute,
            targetHostId,
            targetHostLabel
          },
          isoLight
        )
        const manifestMs = Date.now() - manifestStartMs

        const runtimeReady =
          live.harness !== "oa-worker" ? live.nativeDriver !== null : live.workerReady
        if (!runtimeReady) {
          emitPhase(live, "starting_worker", "Starting agent runtime…")
        } else if (executionRoute === "connected_device" && targetHostLabel) {
          emitPhase(live, "delegating_device", `Running on ${targetHostLabel}…`, shortModelName(live.model))
        } else {
          emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
        }

        const fastPinned = typeof body["pinned"] === "string" ? body["pinned"] : ""
        dispatchToActiveRuntime({
          effectiveTask: task,
          pinned: fastPinned,
          memoryDoc: typeof body["memoryDoc"] === "string" ? body["memoryDoc"].trim() : undefined,
          recall: Array.isArray(body["recall"])
            ? (body["recall"] as ReadonlyArray<{ readonly task: string; readonly reply: string }>)
            : undefined,
          gated: body["gated"] === true,
          model: typeof body["model"] === "string" ? body["model"] : undefined,
          effort: typeof body["effort"] === "string" ? body["effort"] : undefined,
          mode: typeof body["mode"] === "string" ? body["mode"] : "auto"
        })
        console.log(
          `[bridge] turn_warmup session=${sessionId} route=${executionRoute ?? "simple_chat"} target=${targetHostLabel ?? "none"} bootSandbox=false loadDesktopHosts=${shouldLoadDesktopHosts} source=${decisionSource} totalMs=${Date.now() - warmupStartMs} reposMs=0 hostsMs=${hostsMs} manifestMs=${manifestMs} missing=${missingRepos.length} workerReady=${live.workerReady}`
        )
        sendJson(res, 202, {
          ok: true,
          cwd: live.cwd,
          repos: readyRepos,
          bootSandbox: false,
          executionRoute: executionRoute ?? "simple_chat",
          targetHostId,
          targetHostLabel,
          turnId: live.currentTurnId,
          resumed: isResume,
          bridgePersists: isBridgePersisting(live)
        })
        return
      }

      const runtimeReadyNow =
        live.harness !== "oa-worker" ? live.nativeDriver !== null : live.workerReady
      const isWarmFollowUp =
        !isResume &&
        missingRepos.length === 0 &&
        !(typeof setupCommand === "string" && setupCommand.trim().length > 0 && !live.setupRan) &&
        alreadyHasHydratedRepos &&
        runtimeReadyNow

      if (missingRepos.length > 0) {
        emitPhase(
          live,
          "cloning_repos",
          "Cloning repositories…",
          missingRepos.map((r) => r.dir).join(", ")
        )
      } else if (isResume) {
        emitPhase(live, "resuming_turn", "Resuming interrupted turn…")
      } else if (isWarmFollowUp) {
        emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
      } else {
        emitPhase(live, "preparing_workspace", "Preparing workspace…")
      }

      const taskModel = typeof body["model"] === "string" ? body["model"] : undefined
      const taskEffort = typeof body["effort"] === "string" ? body["effort"] : undefined
      const taskMode = typeof body["mode"] === "string" ? body["mode"] : "auto"
      const taskGated = body["gated"] === true
      live.gated = taskGated || taskMode === "ask"
      const taskRecall = Array.isArray(body["recall"]) ? body["recall"] : undefined
      const taskPinned = typeof body["pinned"] === "string" ? body["pinned"] : ""
      const requestedBranch =
        typeof body["branchName"] === "string" ? body["branchName"].trim() : ""
      const requestedMemory =
        typeof body["memoryDoc"] === "string" ? body["memoryDoc"].trim() : ""
      const requestedLibraryFiles = parseSandboxLibraryFilesPayload(body["libraryFiles"])
      const bridgePersistsNow = isBridgePersisting(live)

      const runWorkspaceBootAndDispatch = async (): Promise<{
        readonly readyRepos: ReadonlyArray<string>
        readonly checkpointRestored?:
          | { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }
          | undefined
      }> => {
        const [hydratedRepos, fetchedHosts] = await Promise.all([
          shouldBootWorkspace
            ? prepareSessionRepos(live, repos, setupCommand, gitAuth, {
                skipManifest: true,
                onPhase: (phase, label, detail) => emitPhase(live, phase, label, detail)
              }).then((r) => {
                reposMs = Date.now() - reposStartMs
                return r
              })
            : Promise.resolve(
                repos.map((r) => r.dir).filter((d) => fs.existsSync(path.join(live.cwd, d, ".git")))
              ),
          shouldLoadDesktopHosts
            ? fetchLiveDesktopHosts(live).then((h) => {
                hostsMs = Date.now() - reposStartMs
                return h
              })
            : Promise.resolve(undefined)
        ])
        readyRepos = hydratedRepos
        liveDesktopHosts = fetchedHosts
        const needsCheckpointBlobDownload =
          checkpointStorageId.length > 0 &&
          canUseConvexForAccount(live.accountId) &&
          convexBridge !== null &&
          (isResume || missingRepos.length > 0) &&
          (!workspaceCheckpoint ||
            workspaceCheckpoint.repos.length === 0 ||
            workspaceCheckpoint.repos.some((r) => r.truncated === true && r.patch.length === 0))
        if (needsCheckpointBlobDownload && convexBridge) {
          try {
            const blob = await convexBridge.downloadBlobFromConvexStorage(checkpointStorageId, {
              accountId: live.accountId
            })
            if (blob !== null) {
              const decoded: unknown = JSON.parse(Buffer.from(blob).toString("utf8"))
              const parsedBlob = parseWorkspaceCheckpoint(decoded)
              if (parsedBlob && parsedBlob.repos.length > 0) {
                workspaceCheckpoint = parsedBlob
              }
            }
          } catch {
            // fall back to inline workspace checkpoint if storage blob download fails
          }
        }
        const shouldRestoreCheckpoint =
          workspaceCheckpoint !== undefined &&
          workspaceCheckpoint.repos.length > 0 &&
          (isResume || missingRepos.length > 0)
        if (shouldRestoreCheckpoint && workspaceCheckpoint) {
          emitPhase(
            live,
            "restoring_checkpoint",
            "Restoring workspace checkpoint…",
            workspaceCheckpoint.repos.map((r) => r.dir).join(", ")
          )
          checkpointRestored = await restoreWorkspaceCheckpoint(
            live.cwd,
            workspaceCheckpoint,
            sessionIsolation.getSession(live.sessionId)
          )
        }
        if (isResume) {
          const restoredNote =
            checkpointRestored && checkpointRestored.appliedRepos.length > 0
              ? `Sandbox restarted mid-turn — restored workspace checkpoint (${checkpointRestored.appliedRepos.join(", ")}) and continuing automatically.`
              : "Sandbox restarted mid-turn — continuing automatically."
          recordAndBroadcastLine(
            live,
            JSON.stringify({
              kind: "thought",
              text: restoredNote
            })
          )
        } else if (checkpointRestored && checkpointRestored.appliedRepos.length > 0) {
          recordAndBroadcastLine(
            live,
            JSON.stringify({
              kind: "thought",
              text: `Restored saved workspace changes (${checkpointRestored.appliedRepos.join(", ")}) from the previous turn.`
            })
          )
        }
        const turnIso = sessionIsolation.getSession(live.sessionId)
        // Materialize thread branch and shared MEMORY.md when running inside a Project thread
        if (
          requestedBranch.length > 0 &&
          /^[a-zA-Z0-9._/-]{1,120}$/.test(requestedBranch) &&
          !requestedBranch.includes("..") &&
          !requestedBranch.startsWith("-")
        ) {
          const gitEnv = sessionGitEnv(live.sessionId, gitAuth)
          for (const repo of repos) {
            const dirPath = path.join(live.cwd, repo.dir)
            if (!fs.existsSync(path.join(dirPath, ".git"))) continue
            const curBranch = await runExec(
              "git",
              ["-C", dirPath, "rev-parse", "--abbrev-ref", "HEAD"],
              { timeoutMs: 5_000, env: gitEnv, uid: turnIso?.uid, gid: turnIso?.gid }
            )
            if (curBranch.ok && curBranch.stdout.trim() !== requestedBranch) {
              await runExec("git", ["-C", dirPath, "checkout", "-B", requestedBranch], {
                timeoutMs: 8_000,
                env: gitEnv,
                uid: turnIso?.uid,
                gid: turnIso?.gid
              })
            }
          }
        }
        if (requestedMemory.length > 0) {
          try {
            const memoryPath = path.join(live.cwd, "MEMORY.md")
            fs.writeFileSync(memoryPath, `${requestedMemory}\n`, { encoding: "utf8", mode: 0o600 })
            chownSessionPath(turnIso, memoryPath, 0o600)
          } catch {
            // non-fatal memory write failure
          }
        }
        if (requestedLibraryFiles.length > 0) {
          try {
            const libraryPlan = planSandboxLibraryWrites(requestedLibraryFiles)
            if (libraryPlan.writes.length > 0) {
              const libraryRoot = path.resolve(live.cwd, ".library")
              const libraryPrefix = `${libraryRoot}${path.sep}`
              fs.mkdirSync(libraryRoot, { recursive: true, mode: 0o700 })
              for (const entry of libraryPlan.writes) {
                const resolvedPath = path.resolve(libraryRoot, entry.relativePath)
                if (!resolvedPath.startsWith(libraryPrefix)) continue
                const parentDir = path.dirname(resolvedPath)
                if (parentDir !== libraryRoot && !parentDir.startsWith(libraryPrefix)) continue
                fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
                fs.writeFileSync(resolvedPath, entry.content, { encoding: "utf8", mode: 0o600 })
              }
              chownSessionTree(turnIso, libraryRoot)
            }
          } catch {
            // non-fatal project library materialization failure
          }
        }

        // Refresh /workspace/<session>/AGENTS.md whenever repos/hosts/branch changed or missing;
        // skip redundant git subprocesses on warm follow-ups ("Go" / "yes push") so dispatch is <5ms.
        const manifestStartMs = Date.now()
        const nextManifestSig = [
          readyRepos.join(","),
          requestedBranch,
          (liveDesktopHosts ?? []).map((h) => `${h.id}:${h.online ? 1 : 0}`).join(",")
        ].join("|")
        const manifestPath = path.join(live.cwd, "AGENTS.md")
        const needsManifestWrite =
          !isWarmFollowUp ||
          nextManifestSig !== live.manifestSignature ||
          !fs.existsSync(manifestPath)
        if (needsManifestWrite) {
          await writeWorkspaceManifest(
            live.cwd,
            repos,
            sessionGitEnv(live.sessionId, gitAuth),
            liveDesktopHosts,
            undefined,
            turnIso
          )
          live.manifestSignature = nextManifestSig
        }
        const manifestMs = Date.now() - manifestStartMs

        if (live.userStopped || live.shuttingDown) {
          return { readyRepos, checkpointRestored }
        }

        const runtimeReadyAfterBoot =
          live.harness !== "oa-worker" ? live.nativeDriver !== null : live.workerReady
        if (!runtimeReadyAfterBoot) {
          emitPhase(live, "starting_worker", "Starting agent runtime…")
        } else {
          emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
        }

        if (!live.baselineCaptured && !live.shuttingDown) {
          live.baselineCaptured = true
          await enqueueTurnGitCheckpoint(live, CHECKPOINT_BASELINE_TURN, true)
        }
        const effectiveTask =
          !isResume && checkpointRestored && checkpointRestored.appliedRepos.length > 0
            ? `[Workspace restored from previous turn checkpoint (${checkpointRestored.appliedRepos.join(", ")}) — run git status if needed before committing/pushing]\n\n${task}`
            : task
        dispatchToActiveRuntime({
          effectiveTask,
          pinned: taskPinned,
          memoryDoc: requestedMemory || undefined,
          recall: taskRecall as ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined,
          gated: taskGated,
          model: taskModel,
          effort: taskEffort,
          mode: taskMode
        })
        console.log(
          `[bridge] turn_warmup session=${sessionId} bootSandbox=true fastPath=${isWarmFollowUp} loadDesktopHosts=${shouldLoadDesktopHosts} source=${decisionSource} totalMs=${Date.now() - warmupStartMs} reposMs=${reposMs} hostsMs=${hostsMs} manifestMs=${manifestMs} missing=${missingRepos.length} workerReady=${live.workerReady}`
        )
        return { readyRepos, checkpointRestored }
      }

      // Return HTTP 202 immediately when heavy repository cloning/setup is needed so Vercel
      // POST /api/sessions/:id/turn never blocks 15-30s+ or returns 503 Gateway Timeout while
      // the sandbox container hydrates repos asynchronously (Cloud Run has --no-cpu-throttling).
      const shouldHydrateAsync =
        !isResume &&
        shouldBootWorkspace &&
        (missingRepos.length > 0 ||
          (typeof setupCommand === "string" && setupCommand.trim().length > 0 && !live.setupRan))

      if (shouldHydrateAsync) {
        sendJson(res, 202, {
          ok: true,
          cwd: live.cwd,
          repos: [],
          asyncHydration: true,
          bootSandbox: true,
          turnId: live.currentTurnId,
          resumed: false,
          bridgePersists: bridgePersistsNow
        })
        void runWorkspaceBootAndDispatch().catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          console.error(`[bridge] async workspace boot failed session=${sessionId}: ${msg}`)
          live.running = false
          recordAndBroadcastLine(
            live,
            JSON.stringify({
              kind: "ended",
              ending: "failed",
              text: `Workspace preparation failed: ${msg}`
            })
          )
          schedulePersistFlush(live, true)
        })
        return
      }

      const result = await runWorkspaceBootAndDispatch()
      sendJson(res, 202, {
        ok: true,
        cwd: live.cwd,
        repos: result.readyRepos,
        bootSandbox: true,
        turnId: live.currentTurnId,
        resumed: isResume,
        ...(result.checkpointRestored !== undefined ? { checkpointRestored: result.checkpointRestored } : {}),
        bridgePersists: bridgePersistsNow
      })
      return
    }

    if (action === "approve") {
      const approvePayload = {
        answer: body["answer"] === true,
        ticket: typeof body["ticket"] === "number" ? body["ticket"] : 0,
        why: typeof body["why"] === "string" ? body["why"] : undefined,
        option: typeof body["option"] === "string" ? body["option"] : undefined
      }
      if (live.harness !== "oa-worker" && live.nativeDriver) {
        await live.nativeDriver.approve(approvePayload)
      } else {
        writeWorkerLine(live, encodeAnswerLine(approvePayload))
      }
      sendJson(res, 200, { ok: true })
      return
    }

    if (action === "steer") {
      const steer = typeof body["steer"] === "string" ? body["steer"].trim() : ""
      if (!steer) {
        sendJson(res, 400, { error: "steer is required" })
        return
      }
      const steerId = typeof body["id"] === "string" ? body["id"] : `steer-${Date.now()}`
      const steerTurn = typeof body["turn"] === "number" ? body["turn"] : live.turnCount
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "steer",
          id: steerId,
          status: "queued",
          turn: steerTurn,
          turnId: live.currentTurnId,
          reason: "",
          text: steer
        })
      )
      if (live.harness !== "oa-worker" && live.nativeDriver) {
        await live.nativeDriver.steer({ id: steerId, steer, turn: steerTurn })
      } else {
        writeWorkerLine(
          live,
          encodeSteerLine({
            id: steerId,
            steer,
            turn: steerTurn
          })
        )
      }
      sendJson(res, 200, { ok: true })
      return
    }

    if (action === "stop") {
      live.userStopped = true
      if (live.harness !== "oa-worker" && live.nativeDriver) {
        await live.nativeDriver.stop({ interrupt: body["interrupt"] === true })
      } else {
        writeWorkerLine(
          live,
          body["interrupt"] === true
            ? encodeInterruptLine(body["resubmit"] === true)
            : encodeStopLine()
        )
      }
      sendJson(res, 200, { ok: true })
      return
    }
  } catch (err) {
    if (err instanceof SessionTenantConflictError) {
      sendJson(res, 403, { error: err.message, code: err.code })
      return
    }
    sendJson(res, 500, {
      error: redactProviderSecrets(err instanceof Error ? err.message : String(err))
    })
  }
}

const server = http.createServer((req, res) => {
  void handleBridgeHttpRequest(req, res).catch((err) => {
    const safeMsg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
    console.error(`[bridge] unhandled HTTP request error: ${safeMsg}`)
    if (res.writableEnded || res.destroyed) return
    if (res.headersSent) {
      try {
        res.end()
      } catch {
        try {
          res.destroy()
        } catch {
          // ignore
        }
      }
      return
    }
    try {
      sendJson(res, 500, { error: safeMsg })
    } catch {
      try {
        res.destroy()
      } catch {
        // ignore
      }
    }
  })
})

let shuttingDownServer = false

const shutdown = () => {
  if (shuttingDownServer) return
  shuttingDownServer = true
  clearInterval(idleReaper)
  clearInterval(memoryWatchdog)
  void previewManager.dispose()
  try {
    server.close()
  } catch {
    // ignore
  }
  for (const set of passiveStreams.values()) {
    for (const p of set) {
      p.detachTimers()
      if (!p.res.writableEnded && !p.res.destroyed) {
        try {
          p.res.write(`${JSON.stringify({ kind: "stream_rollover", reason: "sandbox_shutdown" })}\n`)
          p.res.end()
        } catch {
          // ignore
        }
      }
    }
  }
  passiveStreams.clear()

  const activeWorkers = Array.from(workers.values())
  const drainAll = async () => {
    await sandboxPtyManager.disposeAll().catch(() => undefined)
    await Promise.all(
      activeWorkers.map(async (live) => {
        live.shuttingDown = true
        if (live.checkpointTimer !== null) {
          clearTimeout(live.checkpointTimer)
          live.checkpointTimer = null
        }
        const shouldHandoff = live.running && !live.userStopped
        // Stop native driver (if any) and oa-worker child cleanly BEFORE checkpointing so no file writes race with checkpoint capture.
        if (live.nativeDriver) {
          const drv = live.nativeDriver
          live.nativeDriver = null
          await drv.dispose().catch(() => undefined)
        }
        const liveChild = live.child
        live.child = null
        if (liveChild) {
          try {
            if (!liveChild.stdin.destroyed && liveChild.stdin.writable) {
              liveChild.stdin.write(encodeStopLine(), "utf8")
            }
            liveChild.kill("SIGTERM")
          } catch {
            // ignore
          }
        }
        if (shouldHandoff) {
          await sendWorkspaceCheckpoint(live, "shutdown")
        }
        await drainPersistQueue(live, 4_000)
        // Signal connected streams that this is a graceful container handoff, not a turn failure.
        for (const client of Array.from(live.clients)) {
          if (!client.writableEnded && !client.destroyed) {
            try {
              client.write(
                `${JSON.stringify({ kind: "stream_rollover", reason: "sandbox_shutdown" })}\n`
              )
              client.end()
            } catch {
              // ignore
            }
          }
        }
        live.clients.clear()
        live.primaryClient = null
        clearSessionGitAuth(live.sessionId)
        clearSessionDesktopAuth(live)
      })
    )
  }

  const hardBudget = new Promise<void>((resolve) => setTimeout(resolve, 8_500))
  void Promise.race([drainAll(), hardBudget]).finally(() => {
    process.exit(0)
  })
}

const resumeTurnFromConvex = async (
  claimedTurn: ConvexTurnDoc,
  attempt: number
): Promise<boolean> => {
  if (!convexBridge) return false
  if (claimedTurn.compute === "local" || claimedTurn.request?.local === true) return false
  const sessionId = claimedTurn.conversationId
  const existing = workers.get(sessionId)
  if (existing && existing.running) return false

  let checkpoint: WorkspaceCheckpoint | undefined = undefined
  if (claimedTurn.checkpointStorageId) {
    try {
      const blob = await convexBridge.downloadBlobFromConvexStorage(
        claimedTurn.checkpointStorageId,
        { accountId: claimedTurn.accountId }
      )
      if (blob !== null) {
        const decoded: unknown = JSON.parse(Buffer.from(blob).toString("utf8"))
        checkpoint = parseWorkspaceCheckpoint(decoded)
      }
    } catch {
      // fall back to inline workspace checkpoint if storage blob download fails
    }
  }
  if (!checkpoint) {
    checkpoint = parseWorkspaceCheckpoint(claimedTurn.snapshot?.workspace)
  }

  const [priorEvents, priorDeltas] = await Promise.all([
    convexBridge
      .listEvents({
        accountId: claimedTurn.accountId,
        conversationId: sessionId,
        limit: 500
      })
      .catch(() => []),
    convexBridge
      .listStreamDeltas({
        accountId: claimedTurn.accountId,
        turnId: claimedTurn.turnId
      })
      .catch(() => [])
  ])

  const minimalEvents: Array<MinimalTurnEvent> = [
    ...priorEvents.map((ev) => ({
      turn: ev.turnId,
      kind: ev.kind,
      text: ev.text,
      toolId: ev.toolId,
      toolName: ev.toolName,
      toolArgs: ev.toolArgs,
      stopReason: ev.stopReason,
      failed: ev.failed,
      createdAtMs: ev.createdMs
    })),
    ...priorDeltas.map((d) => ({
      turn: d.turnId,
      kind: d.kind,
      text: d.text,
      toolName: "",
      toolArgs: "",
      failed: false,
      createdAtMs: d.createdMs
    }))
  ]

  const summary = summarizeInterruptedTurnEvents(minimalEvents, claimedTurn.turnId)
  const continuationTask = buildContinuationPrompt({
    originalTask: claimedTurn.request.task,
    summary,
    attempt,
    maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
    checkpoint,
    reason: "bridge_startup"
  })

  const requestedProviderAccountId =
    typeof claimedTurn.request.providerAccountId === "string" &&
    claimedTurn.request.providerAccountId.trim().length > 0
      ? claimedTurn.request.providerAccountId.trim()
      : "managed_openagents_default"
  const requestedHarness: ProviderHarness = isProviderHarness(claimedTurn.request.harness)
    ? claimedTurn.request.harness
    : "oa-worker"

  const live = ensureWorker(sessionId, claimedTurn.request.cwd || undefined, {
    spawnOaWorker: false
  })
  live.accountId = claimedTurn.accountId
  live.currentTurnId = claimedTurn.turnId
  live.sideEffectLedger = [...summary.sideEffects.entries]
  live.model = claimedTurn.model || claimedTurn.request.model || ""
  if (
    claimedTurn.request.callbackUrl &&
    isAllowedCallbackUrl(claimedTurn.request.callbackUrl)
  ) {
    live.callbackUrl = claimedTurn.request.callbackUrl
  }
  live.convexDeltaSeq = priorDeltas.reduce((max, d) => Math.max(max, d.deltaSeq), 0)
  live.convexDeltaTurnId = claimedTurn.turnId
  live.hasUncompactedConvexDeltas = priorDeltas.length > 0
  live.turnCount += 1
  live.running = true
  live.userStopped = false
  live.lastPhaseKey = ""
  live.turnUsageCount = 0
  live.turnPromptChars = claimedTurn.request.task.length
  live.turnStreamedCharsSinceLastUsage = 0
  live.turnCostMicros = 0

  let isByoProvider = false
  if (requestedProviderAccountId !== "managed_openagents_default") {
    try {
      const fetched = await fetchProviderExecutionFromControlPlane({
        sessionId,
        accountId: live.accountId,
        providerAccountId: requestedProviderAccountId,
        fallbackProvider: "openagents",
        callbackUrl: live.callbackUrl,
        forceRefresh: false
      })
      live.provider = fetched.provider
      live.providerAccountId = requestedProviderAccountId
      live.harness = requestedHarness
      live.providerExecution = {
        providerAccountId: requestedProviderAccountId,
        provider: fetched.provider,
        harness: requestedHarness,
        authKind: fetched.authKind,
        credentials: fetched.credential
      }
      isByoProvider =
        fetched.provider === "anthropic" ||
        fetched.provider === "openai" ||
        fetched.provider === "google"
      providerProxy.registerSession({
        sessionId,
        accountId: live.accountId,
        providerAccountId: requestedProviderAccountId,
        provider: fetched.provider,
        providerProxySecret: live.providerProxySecret,
        providerTokenSecret: live.providerTokenSecret,
        desktopSecret: live.desktopSecret,
        initialCredential: fetched.credential
      })
    } catch (err) {
      // NEVER silently fall back to OpenAgents Managed credits when a BYO provider account cannot be restored!
      const msg = `Unable to restore provider account "${requestedProviderAccountId}" after sandbox restart: ${err instanceof Error ? err.message : String(err)}`
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "ended",
          ending: "failed",
          text: msg
        })
      )
      live.running = false
      await drainPersistQueue(live, 4_000)
      return false
    }
  } else {
    live.provider = "openagents"
    live.providerAccountId = "managed_openagents_default"
    live.harness = requestedHarness
    live.providerExecution = null
    providerProxy.evictSession(sessionId)
  }

  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "turn",
      turn: live.turnCount,
      turnId: live.currentTurnId,
      source: "resume",
      id: `resume-turn-${live.turnCount}`,
      text: ""
    })
  )

  const repos = parseRequestedRepos(claimedTurn.request.repos) ?? DEFAULT_REPOS
  live.activeRepos = repos
  const missingRepos = repos.filter(
    (r) => !live.hydratedDirs.has(r.dir) && !fs.existsSync(path.join(live.cwd, r.dir, ".git"))
  )
  if (missingRepos.length > 0) {
    emitPhase(
      live,
      "cloning_repos",
      "Cloning repositories…",
      missingRepos.map((r) => r.dir).join(", ")
    )
  } else {
    emitPhase(live, "resuming_turn", "Resuming interrupted turn…")
  }
  const [_, liveDesktopHosts] = await Promise.all([
    prepareSessionRepos(live, repos, claimedTurn.request.setupCommand, undefined, {
      skipManifest: true,
      onPhase: (phase, label, detail) => emitPhase(live, phase, label, detail)
    }),
    fetchLiveDesktopHosts(live)
  ])

  let checkpointRestored:
    | { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }
    | undefined = undefined
  if (checkpoint && checkpoint.repos.length > 0) {
    emitPhase(
      live,
      "restoring_checkpoint",
      "Restoring workspace checkpoint…",
      checkpoint.repos.map((r) => r.dir).join(", ")
    )
    checkpointRestored = await restoreWorkspaceCheckpoint(
      live.cwd,
      checkpoint,
      sessionIsolation.getSession(live.sessionId)
    )
  }

  const restoredNote =
    checkpointRestored && checkpointRestored.appliedRepos.length > 0
      ? `Sandbox restarted mid-turn — restored workspace checkpoint (${checkpointRestored.appliedRepos.join(", ")}) and continuing automatically.`
      : "Sandbox restarted mid-turn — continuing automatically."
  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "thought",
      text: restoredNote
    })
  )

  await writeWorkspaceManifest(
    live.cwd,
    repos,
    sessionGitEnv(live.sessionId),
    liveDesktopHosts,
    undefined,
    sessionIsolation.getSession(live.sessionId)
  )

  if (requestedHarness === "oa-worker") {
    if (live.nativeDriver) {
      const prevDriver = live.nativeDriver
      live.nativeDriver = null
      void prevDriver.dispose().catch(() => undefined)
    }
    const desiredRuntimeKey = isByoProvider
      ? `oa-worker:${live.provider}:${live.providerAccountId}`
      : "oa-worker:managed"
    if (
      !live.child ||
      live.child.exitCode !== null ||
      live.child.killed ||
      live.runtimeKey !== desiredRuntimeKey
    ) {
      recycleOaWorkerForRuntime(live, live.provider, live.providerAccountId, desiredRuntimeKey)
    }
    if (!live.workerReady) {
      emitPhase(live, "starting_worker", "Starting agent runtime…")
    } else {
      emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
    }
    const effectiveModel =
      isByoProvider && live.model
        ? prefixModelForOpenRouterLoopback(live.provider, live.model)
        : live.model || undefined
    writeWorkerLine(
      live,
      encodeTaskLine({
        task: continuationTask,
        session: sessionId,
        cwd: live.cwd,
        gated: claimedTurn.request.gated === true,
        model: effectiveModel,
        effort: claimedTurn.request.effort,
        mode: claimedTurn.request.mode ?? "auto"
      })
    )
  } else {
    if (live.child !== null) {
      const prevOaChild = live.child
      live.child = null
      live.workerReady = false
      try {
        if (!prevOaChild.stdin.destroyed && prevOaChild.stdin.writable) {
          prevOaChild.stdin.write(encodeStopLine(), "utf8")
        }
        prevOaChild.kill("SIGTERM")
      } catch {
        // ignore
      }
    }
    const desiredRuntimeKey = `native:${requestedHarness}:${live.provider}:${live.providerAccountId}`
    if (!live.nativeDriver || live.nativeDriver.harness !== requestedHarness || live.runtimeKey !== desiredRuntimeKey) {
      if (live.nativeDriver) {
        const prevDriver = live.nativeDriver
        live.nativeDriver = null
        void prevDriver.dispose().catch(() => undefined)
      }
      live.runtimeKey = desiredRuntimeKey
      live.nativeDriver = createSandboxDriver(requestedHarness as NativeProviderHarness, {
        onEvent: (ev) => recordCanonicalNativeEvent(live, ev)
      })
    }
    emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
    const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
    const resumePermMode: ProviderPermissionMode = isProviderPermissionMode(claimedTurn.request.mode)
      ? claimedTurn.request.mode
      : claimedTurn.request.gated === true
        ? "default"
        : "bypass"
    const resumeIso = sessionIsolation.ensureSession(sessionId, { cwd: live.cwd })
    void live.nativeDriver.sendTurn({
      sessionId,
      turnId: live.currentTurnId,
      task: continuationTask,
      cwd: live.cwd,
      model: live.model,
      effort: claimedTurn.request.effort,
      permissionMode: resumePermMode,
      gated: claimedTurn.request.gated === true,
      provider: live.provider,
      providerAccountId: live.providerAccountId,
      ...(live.providerExecution?.authKind !== undefined
        ? { authKind: live.providerExecution.authKind }
        : {}),
      loopbackBaseUrl,
      providerProxySecret: live.providerProxySecret,
      providerTokenSecret: live.providerTokenSecret,
      desktopAuthFile: live.desktopAuthFile,
      mcpGatewayUrl: `${loopbackBaseUrl}/local/gateway`,
      mcpGatewaySecret: live.desktopSecret,
      uid: resumeIso.uid,
      gid: resumeIso.gid,
      isolationEnv: buildSessionIsolationEnv(resumeIso)
    })
  }
  return true
}

const triggerStartupRecovery = () => {
  if (convexBridge !== null) {
    const maxAttempts = 5
    const runConvexRecovery = async () => {
      let delayMs = RECOVERY_INITIAL_DELAY_MS
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (shuttingDownServer) return
        await new Promise((r) => setTimeout(r, delayMs))
        if (shuttingDownServer) return
        try {
          const candidates = await convexBridge.listRecoverableTurns({
            maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
            limit: 50
          })
          let resumedCount = 0
          for (const candidate of candidates) {
            if (shuttingDownServer) return
            if (candidate.compute === "local" || candidate.request?.local === true) continue
            if (workers.get(candidate.conversationId)?.running) continue
            await reclaimMemoryPressure(candidate.conversationId, PRE_HYDRATE_MEMORY_PCT)
            const claim = await convexBridge.claimTurnForResume({
              accountId: candidate.accountId,
              turnId: candidate.turnId,
              reason: "bridge_startup",
              maxAttempts: MAX_AUTO_RESUME_ATTEMPTS
            })
            if (claim.claimed && claim.turn) {
              const ok = await resumeTurnFromConvex(claim.turn, claim.attempt)
              if (ok) resumedCount += 1
            }
          }
          if (resumedCount > 0) {
            console.log(`[bridge] convex startup recovery resumed ${resumedCount} active turn(s)`)
          }
          return
        } catch (err) {
          if (err instanceof ConvexBridgeError && !err.retryable) {
            console.warn(
              `[bridge] convex startup recovery stopped (${err.status}): ${err.message.slice(0, 200)}`
            )
            return
          }
        }
        delayMs = Math.min(15_000, delayMs * 2)
      }
    }
    void runConvexRecovery()
    return
  }

  if (
    DEFAULT_CALLBACK_URL.length === 0 &&
    (process.env["OA_CONTROL_PLANE_ORIGIN"] ?? "").trim().length === 0
  ) {
    return
  }
  const cpOrigin = resolveControlPlaneOrigin(DEFAULT_CALLBACK_URL)
  if (!cpOrigin) return
  const maxAttempts = 5
  const run = async () => {
    let delayMs = RECOVERY_INITIAL_DELAY_MS
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (shuttingDownServer) return
      await new Promise((r) => setTimeout(r, delayMs))
      if (shuttingDownServer) return
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15_000)
        try {
          const res = await fetch(`${cpOrigin}/api/internal/sandbox/recover`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
            },
            body: JSON.stringify({ reason: "bridge_startup" }),
            signal: controller.signal
          })
          if (res.ok) {
            const data = (await res.json().catch(() => ({}))) as {
              recovered?: ReadonlyArray<unknown>
            }
            const count = Array.isArray(data.recovered) ? data.recovered.length : 0
            if (count > 0) {
              console.log(`[bridge] startup recovery resumed ${count} active turn(s)`)
            }
            return
          }
          if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            return
          }
        } finally {
          clearTimeout(timer)
        }
      } catch {
        // retry on transient network error
      }
      delayMs = Math.min(15_000, delayMs * 2)
    }
  }
  void run()
}

// Periodically reap idle oa-worker processes with no connected stream clients
// so RAM and Cloud Run tmpfs workspaces never grow unbounded — NEVER reap a
// worker that is actively running a turn or still flushing persisted events.
const IDLE_WORKER_TTL_MS = Math.max(60_000, Number(process.env["OA_IDLE_WORKER_TTL_MS"] ?? String(30 * 60_000)))
const idleReaper = setInterval(() => {
  const now = Date.now()
  let reaped = 0
  for (const [sid, live] of workers.entries()) {
    if (
      !live.running &&
      live.pendingPersist.length === 0 &&
      !live.flushing &&
      live.clients.size === 0 &&
      now - live.lastActiveAt > IDLE_WORKER_TTL_MS
    ) {
      workers.delete(sid)
      clearSessionGitAuth(sid)
      clearSessionDesktopAuth(live)
      void sandboxPtyManager.closeSessionTerminals(sid).catch(() => undefined)
      reaped += 1
      const reapedChild = live.child
      live.child = null
      if (reapedChild) {
        try {
          reapedChild.stdin.write(encodeStopLine(), "utf8")
          reapedChild.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
      sessionIsolation.reapSession(sid, { removeWorkspace: false })
    }
  }
  if (reaped > 0) {
    pruneOldWorkspaces("")
  }
}, 60_000)
idleReaper.unref()

// Proactive cgroup memory pressure watchdog: evicts idle tmpfs workspaces and idle workers
// cleanly (after checkpointing dirty repos) before Cloud Run can SIGKILL the container.
const memoryWatchdog = setInterval(() => {
  void reclaimMemoryPressure()
}, 10_000)
memoryWatchdog.unref()

process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)

fs.mkdirSync(WORKSPACE_ROOT, { recursive: true })
void scanCachedRepos().then((map) => {
  console.log(
    `OpenAgents Linux Sandbox Bridge listening on http://${HOST}:${PORT} ` +
      `(workspace=${WORKSPACE_ROOT}, cachedRepos=${Array.from(map.keys()).join(",") || "none"})`
  )
})
server.listen(PORT, HOST, () => {
  triggerStartupRecovery()
})
