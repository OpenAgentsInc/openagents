import { resolveRuntimeFetch, type ToolStep } from "@openagentsinc/app-contracts";
import type {
  CandidateRoute,
  PairedHostRecord,
  RouteKind,
} from "./hostClient.ts";
import {
  formatShortCwd,
  formatShortModel,
  normalizeHostBaseUrl,
} from "./shared.ts";

// ---------------------------------------------------------------------------
// Constants & Protocol Metadata
// ---------------------------------------------------------------------------

export const MIN_ANTIGRAVITY_ACP_VERSION = "1.5.10" as const;
export const RECOMMENDED_ANTIGRAVITY_ACP_VERSION = "1.5.22" as const;
export const DEFAULT_ANTIGRAVITY_DIRECT_PORT = 49375;
export const DEFAULT_ANTIGRAVITY_LS_PORT = 5387;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
export const DEFAULT_PROBE_TIMEOUT_MS = 3_000;

/**
 * Matches Antigravity ACP soft quota notices emitted on `stopReason: "end_turn"`.
 */
const AGY_SOFT_QUOTA_HEAD_RE =
  /^\u26A0\uFE0F?\s*(?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model|You have reached your Antigravity quota)\b/iu;

const AGY_QUOTA_RESET_RE =
  /\b(?:resets?|retry)\s+in\s+((?:\d+\s*[dhms]\s*)+)/i;

const AGY_TOOL_HEADER_CREATED_RE =
  /^Created At: [^\n]*\nCompleted At: [^\n]*\n/u;

const AGY_TOOL_HEADER_EXIT0_RE =
  /^Command exited with code 0\.\n\nCommand output:\n/u;

const AGY_MCP_PREFIX_RE = /^run\s+mcp_([a-z0-9-]+)_/i;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Domain Types (Antigravity ACP 1.5.10–1.5.31)
// ---------------------------------------------------------------------------

export type AntigravityTransportKind =
  | "paired-acp-bridge"
  | "paired-catalog-fallback"
  | "direct-bridge";

export type AntigravityAuthMode =
  | "oauth_personal"
  | "oauth_business"
  | "vertex_adc"
  | "api_key";

export type AntigravityAuthStatus =
  | "authenticated"
  | "unauthenticated"
  | "signing_in"
  | "unavailable";

export type AntigravityExecutionMode =
  | "default"
  | "accept-edits"
  | "auto"
  | "plan";

export type AntigravityEffortLevel =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface AntigravityTierInfo {
  readonly id: string;
  readonly name: string;
  readonly upgradeUri: string | null;
}

export interface AntigravityQuotaBucket {
  readonly id: string;
  readonly modelGroup: string;
  readonly label: string;
  readonly window: "5h" | "weekly" | "other";
  readonly windowDurationMins?: number;
  readonly usedPercent: number;
  readonly remainingFraction: number;
  readonly resetsAt: string | null;
  readonly disabled?: boolean;
}

export interface AntigravityModelOption {
  readonly id: string;
  readonly name: string;
  readonly isDefault?: boolean;
  readonly supportsAudioInput?: boolean;
  readonly supportedEfforts: ReadonlyArray<AntigravityEffortLevel>;
  readonly defaultEffort?: AntigravityEffortLevel;
}

export interface AntigravitySlashCommand {
  readonly name: string;
  readonly description?: string;
  readonly hint?: string;
}

export interface AntigravityStatus {
  readonly available: boolean;
  readonly installed: boolean;
  readonly version: string | null;
  readonly minVersionMet: boolean;
  readonly binarySource: "managed" | "system" | "custom" | null;
  readonly authMode: AntigravityAuthMode;
  readonly authStatus: AntigravityAuthStatus;
  readonly accountEmail: string | null;
  readonly profileMode: "shared" | "isolated";
  readonly tier: AntigravityTierInfo | null;
  readonly availableModels: ReadonlyArray<AntigravityModelOption>;
  readonly availableModes: ReadonlyArray<AntigravityExecutionMode>;
  readonly defaultModel: string | null;
  readonly defaultMode: AntigravityExecutionMode;
  readonly quotaBuckets: ReadonlyArray<AntigravityQuotaBucket>;
  readonly quotaMessage: string | null;
  readonly activeSessionCount: number;
  readonly supportsRollback: boolean;
  readonly supportsCompact: boolean;
  readonly supportsSteer: boolean;
  readonly error: string | null;
  readonly checkedAt: string;
}

export interface AntigravityEndpoint {
  readonly baseUrl: string;
  readonly routeKind: RouteKind;
  readonly transport: AntigravityTransportKind;
  readonly authToken?: string;
  readonly csrfToken?: string;
  readonly hostName: string;
  readonly rttMs: number;
}

export interface AntigravityDiscoveryResult {
  readonly ok: boolean;
  readonly endpoint: AntigravityEndpoint | null;
  readonly status: AntigravityStatus | null;
  readonly attemptedUrls: ReadonlyArray<string>;
  readonly error: string | null;
}

export interface AntigravitySessionSummary {
  readonly sessionId: string;
  readonly catalogId?: string;
  readonly title: string;
  readonly cwd: string;
  readonly status: "idle" | "running" | "waiting_approval" | "waiting_input" | "error" | "paused";
  readonly model: string;
  readonly effort?: AntigravityEffortLevel;
  readonly mode: AntigravityExecutionMode;
  readonly updatedAt: string;
  readonly turns: number;
  readonly pendingApprovalCount: number;
  readonly activeSubagentCount: number;
  readonly contextUsedTokens?: number;
  readonly contextWindowSize?: number;
  readonly totalAdditions?: number;
  readonly totalDeletions?: number;
  readonly source: "acp" | "catalog" | "direct";
}

export interface AntigravityDiffBlock {
  readonly path: string;
  readonly oldText?: string;
  readonly newText?: string;
  readonly patchText?: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface AntigravityToolCallItem {
  readonly id: string;
  readonly kind: "read" | "search" | "fetch" | "edit" | "delete" | "move" | "execute" | "browser" | "mcp" | "other";
  readonly title: string;
  readonly target: string;
  readonly command?: string;
  readonly status: "pending" | "in_progress" | "completed" | "failed" | "cancelled";
  readonly startedAtMs?: number;
  readonly completedAtMs?: number;
  readonly durationLabel: string;
  readonly outputPreview?: string;
  readonly exitCode?: number;
  readonly diff?: AntigravityDiffBlock;
  readonly additions?: number;
  readonly deletions?: number;
}

export interface AntigravityPlanStep {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "in_progress" | "completed" | "failed" | "skipped";
  readonly priority?: "high" | "medium" | "low";
}

export interface AntigravityApprovalOption {
  readonly optionId: string;
  readonly label: string;
  readonly kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface AntigravityPendingApproval {
  readonly requestId: string;
  readonly toolCallId?: string;
  readonly kind: "command" | "edit" | "browser" | "mcp" | "read" | "other";
  readonly title: string;
  readonly commandOrTarget: string;
  readonly securityWarning?: string;
  readonly options: ReadonlyArray<AntigravityApprovalOption>;
  readonly decision?: "allow_once" | "allow_always" | "reject_once" | "reject_always";
  readonly createdAt?: string;
}

export interface AntigravityQuestionOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface AntigravityPendingQuestion {
  readonly requestId: string;
  readonly prompt: string;
  readonly options: ReadonlyArray<AntigravityQuestionOption>;
  readonly allowFreeform: boolean;
  readonly selectedOptionId?: string;
  readonly customAnswer?: string;
}

export interface AntigravitySubagentState {
  readonly id: string;
  readonly role: string;
  readonly typeName: string;
  readonly status: "running" | "completed" | "failed" | "killed";
  readonly currentAction?: string;
  readonly toolCount: number;
}

export interface AntigravityUsageSnapshot {
  readonly inputTokens: number;
  readonly cachedReadTokens: number;
  readonly thoughtTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly contextUsedTokens: number;
  readonly contextWindowSize: number;
}

export interface AntigravitySoftQuotaNotice {
  readonly message: string;
  readonly resetsAtMs: number | null;
  readonly resetsInLabel: string | null;
}

export type AntigravityTranscriptItem =
  | {
      readonly id: string;
      readonly kind: "user";
      readonly text: string;
      readonly timestamp?: string;
      readonly turnIndex?: number;
    }
  | {
      readonly id: string;
      readonly kind: "thought";
      readonly headline: string;
      readonly text: string;
      readonly timestamp?: string;
    }
  | {
      readonly id: string;
      readonly kind: "assistant";
      readonly text: string;
      readonly streaming?: boolean;
      readonly timestamp?: string;
    }
  | {
      readonly id: string;
      readonly kind: "tool_group";
      readonly summary: string;
      readonly totalDuration: string;
      readonly tools: ReadonlyArray<AntigravityToolCallItem>;
    }
  | {
      readonly id: string;
      readonly kind: "plan";
      readonly steps: ReadonlyArray<AntigravityPlanStep>;
    }
  | {
      readonly id: string;
      readonly kind: "approval";
      readonly approval: AntigravityPendingApproval;
    }
  | {
      readonly id: string;
      readonly kind: "question";
      readonly question: AntigravityPendingQuestion;
    }
  | {
      readonly id: string;
      readonly kind: "error";
      readonly message: string;
      readonly retryable: boolean;
      readonly timestamp?: string;
    };

export interface AntigravityThreadState {
  readonly sessionId: string;
  readonly title: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort?: AntigravityEffortLevel;
  readonly mode: AntigravityExecutionMode;
  readonly status: "idle" | "running" | "waiting_approval" | "waiting_input" | "error" | "paused";
  readonly currentAction: string | null;
  readonly items: ReadonlyArray<AntigravityTranscriptItem>;
  readonly pendingApprovals: ReadonlyArray<AntigravityPendingApproval>;
  readonly pendingQuestions: ReadonlyArray<AntigravityPendingQuestion>;
  readonly subagents: ReadonlyArray<AntigravitySubagentState>;
  readonly availableModels: ReadonlyArray<AntigravityModelOption>;
  readonly availableModes: ReadonlyArray<AntigravityExecutionMode>;
  readonly availableCommands: ReadonlyArray<AntigravitySlashCommand>;
  readonly usage: AntigravityUsageSnapshot | null;
  readonly softQuotaNotice: AntigravitySoftQuotaNotice | null;
  readonly compactionActive: boolean;
  readonly backgroundHoldActive: boolean;
  readonly lastCursor: number;
}

export interface AntigravityRawEvent {
  readonly seq?: number;
  readonly type?: string;
  readonly method?: string;
  readonly timestamp?: string;
  readonly params?: Record<string, unknown>;
  readonly payload?: Record<string, unknown>;
  readonly data?: Record<string, unknown>;
}

export interface AntigravityClientOptions {
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

export interface AntigravityOAuthLoginState {
  readonly ok: boolean;
  readonly authorizationUrl: string | null;
  readonly flowId: string | null;
  readonly requiresCodePaste: boolean;
  readonly message: string | null;
}

// ---------------------------------------------------------------------------
// Default Fallback Catalogs (used when bridge/catalog hasn't advertised yet)
// ---------------------------------------------------------------------------

export const DEFAULT_ANTIGRAVITY_MODELS: ReadonlyArray<AntigravityModelOption> = [
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    isDefault: true,
    supportsAudioInput: true,
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini 4 Carbon",
    supportsAudioInput: true,
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
  {
    id: "gemini-4-argon",
    name: "Gemini 4 Argon",
    supportsAudioInput: true,
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    supportsAudioInput: true,
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
  },
  {
    id: "gemini-pro-orchestrator-neon",
    name: "Orchestrator (Neon)",
    supportedEfforts: [],
  },
  {
    id: "gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    supportsAudioInput: true,
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
];

export const ALL_ANTIGRAVITY_MODES: ReadonlyArray<AntigravityExecutionMode> = [
  "default",
  "accept-edits",
  "auto",
  "plan",
];

export const ANTIGRAVITY_MODE_META: Record<
  AntigravityExecutionMode,
  { readonly label: string; readonly shortLabel: string; readonly description: string }
> = {
  default: {
    label: "Ask before edits",
    shortLabel: "Default",
    description: "Prompts inline before file edits and shell commands",
  },
  "accept-edits": {
    label: "Accept edits",
    shortLabel: "Accept Edits",
    description: "Auto-approves workspace edits; prompts on risky commands",
  },
  auto: {
    label: "Auto (Sandbox + Reviewer)",
    shortLabel: "Auto",
    description: "Sandboxed execution with AI safety reviewer escalating risky actions",
  },
  plan: {
    label: "Plan mode",
    shortLabel: "Plan",
    description: "Read-only exploration and reviewable implementation plan",
  },
};

export const ANTIGRAVITY_EFFORT_LABELS: Record<AntigravityEffortLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
  max: "Max",
};

// ---------------------------------------------------------------------------
// Pure Helpers: Semver, Security URL Validation, Sanitization, Quota & Diffs
// ---------------------------------------------------------------------------

export function compareAntigravitySemver(a: string, b: string): number {
  const parse = (v: string) =>
    (v.match(/\d+\.\d+\.\d+/)?.[0] ?? "0.0.0")
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isAntigravityVersionSupported(version: string | null | undefined): boolean {
  if (!version) return false;
  return compareAntigravitySemver(version, MIN_ANTIGRAVITY_ACP_VERSION) >= 0;
}

/**
 * Validates `_meta.antigravity.tier.upgradeUri` strictly against `https://*.google.com`
 * or `https://*.google` (OpenAgents Antigravity security boundary).
 */
export function sanitizeGoogleUpgradeUri(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "google.com" ||
      host.endsWith(".google.com") ||
      host === "antigravity.google" ||
      host.endsWith(".google")
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * UTF-8 / surrogate-pair safe command head truncation (preserves the command name/head
 * instead of slicing from the back).
 */
export function truncateCommandHeadSafe(command: string, maxChars = 220): string {
  const cleaned = command.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  const chars = Array.from(cleaned);
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

/**
 * Strips `agy`'s verbose execution metadata headers from raw tool output
 * (`Created At: ...\nCompleted At: ...\n` and `Command exited with code 0.\n\nCommand output:\n`).
 */
export function sanitizeAntigravityToolOutput(raw: string): string {
  let text = raw.replace(/\r\n/g, "\n");
  text = text.replace(AGY_TOOL_HEADER_CREATED_RE, "");
  text = text.replace(AGY_TOOL_HEADER_EXIT0_RE, "");
  return text.trim();
}

/**
 * Unwraps `"run mcp_<server>_<tool>"` prefixes into clean display labels.
 */
export function formatAntigravityToolTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  const mcpMatch = AGY_MCP_PREFIX_RE.exec(trimmed);
  if (mcpMatch) {
    const server = mcpMatch[1] ?? "mcp";
    const rest = trimmed.slice(mcpMatch[0].length).replace(/_/g, " ").trim();
    return rest ? `${server} · ${rest}` : `MCP · ${server}`;
  }
  return trimmed || "Tool call";
}

/**
 * Detects forwarded child-conversation tool call IDs (`<conversation-uuid>:<callId>`).
 */
export function extractAntigravityChildSessionId(
  toolCallId: string,
  parentSessionId: string,
): string | null {
  const sep = toolCallId.indexOf(":");
  if (sep <= 0) return null;
  const prefix = toolCallId.slice(0, sep);
  const suffix = toolCallId.slice(sep + 1).trim();
  if (!suffix || !UUID_RE.test(prefix)) return null;
  if (prefix.toLowerCase() === parentSessionId.trim().toLowerCase()) return null;
  return prefix;
}

/**
 * Parses compound Go/human duration strings such as `2h 14m`, `1d 3h 20m`, `45m 10s`
 * into milliseconds.
 */
export function parseCompoundDurationMs(raw: string): number | null {
  const tokenRe = /(\d+)\s*([dhms])/gi;
  let totalMs = 0;
  let matched = false;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(raw)) !== null) {
    const amount = Number.parseInt(match[1] ?? "0", 10);
    const unit = (match[2] ?? "").toLowerCase();
    if (!Number.isFinite(amount)) continue;
    matched = true;
    if (unit === "d") totalMs += amount * 86_400_000;
    else if (unit === "h") totalMs += amount * 3_600_000;
    else if (unit === "m") totalMs += amount * 60_000;
    else if (unit === "s") totalMs += amount * 1_000;
  }
  return matched && totalMs > 0 ? totalMs : null;
}

/**
 * Detects Antigravity's soft quota exhaustion warnings even when `stopReason === "end_turn"`.
 */
export function detectAntigravitySoftQuota(
  assistantText: string,
  nowMs = Date.now(),
): AntigravitySoftQuotaNotice | null {
  const trimmed = assistantText.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (!AGY_SOFT_QUOTA_HEAD_RE.test(trimmed)) return null;

  const resetMatch = AGY_QUOTA_RESET_RE.exec(trimmed);
  const rawDuration = resetMatch?.[1]?.trim() ?? null;
  const durationMs = rawDuration ? parseCompoundDurationMs(rawDuration) : null;
  return {
    message: trimmed,
    resetsAtMs: durationMs !== null ? nowMs + durationMs : null,
    resetsInLabel: rawDuration,
  };
}

/**
 * Synthesizes a compact unified diff snippet from ACP `{ path, oldText, newText }`
 * diff blocks when `patchText` isn't already provided.
 */
export function buildUnifiedDiffFromOldNew(
  path: string,
  oldText: string | undefined,
  newText: string | undefined,
): { readonly patchText: string; readonly additions: number; readonly deletions: number } {
  const oldLines = oldText ? oldText.replace(/\r\n/g, "\n").split("\n") : [];
  const newLines = newText ? newText.replace(/\r\n/g, "\n").split("\n") : [];

  // Trim shared prefix/suffix for crisp diff rendering.
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (
    oldEnd >= prefix &&
    newEnd >= prefix &&
    oldLines[oldEnd] === newLines[newEnd]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const deleted = oldLines.slice(prefix, oldEnd + 1);
  const added = newLines.slice(prefix, newEnd + 1);
  const contextBefore = oldLines.slice(Math.max(0, prefix - 2), prefix);
  const contextAfter = oldLines.slice(oldEnd + 1, Math.min(oldLines.length, oldEnd + 3));

  const lines: string[] = [
    `@@ -${prefix + 1},${deleted.length} +${prefix + 1},${added.length} @@ ${formatShortCwd(path)}`,
  ];
  for (const l of contextBefore) lines.push(` ${l}`);
  for (const l of deleted) lines.push(`-${l}`);
  for (const l of added) lines.push(`+${l}`);
  for (const l of contextAfter) lines.push(` ${l}`);

  return {
    patchText: lines.join("\n"),
    additions: added.length,
    deletions: deleted.length,
  };
}

/**
 * Formats relative quota reset countdowns (e.g. `in 2h 14m`, `in 3d 4h`, `Resetting soon`).
 */
export function formatQuotaResetCountdown(
  resetsAt: string | number | null | undefined,
  nowMs = Date.now(),
): string {
  if (resetsAt === null || resetsAt === undefined) return "Active window";
  const targetMs =
    typeof resetsAt === "number" ? resetsAt : Date.parse(resetsAt);
  if (!Number.isFinite(targetMs) || targetMs <= 0) return "Not started";
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return "Resetting soon";
  const mins = Math.floor(diffMs / 60_000);
  const days = Math.floor(mins / (60 * 24));
  const hours = Math.floor((mins % (60 * 24)) / 60);
  const remMins = mins % 60;
  if (days > 0) return `Resets in ${days}d ${hours}h`;
  if (hours > 0) return `Resets in ${hours}h ${remMins}m`;
  return `Resets in ${remMins}m`;
}

/**
 * Maps `AntigravityToolCallItem[]` directly into `ToolWorkGroupCard`'s `ToolStep[]`.
 */
export function toToolWorkSteps(
  tools: ReadonlyArray<AntigravityToolCallItem>,
): ReadonlyArray<ToolStep> {
  return tools.map((tool) => {
    const mappedKind: ToolStep["kind"] =
      tool.kind === "read"
        ? "read"
        : tool.kind === "search" || tool.kind === "fetch"
          ? "search"
          : tool.kind === "edit" || tool.kind === "delete" || tool.kind === "move"
            ? "edit"
            : "run";

    const preview =
      mappedKind === "edit" && tool.diff?.patchText
        ? tool.diff.patchText
        : tool.outputPreview;

    return {
      id: tool.id,
      kind: mappedKind,
      title: tool.title,
      target: tool.target || tool.command || tool.title,
      duration: tool.durationLabel,
      ...(tool.additions !== undefined ? { additions: tool.additions } : {}),
      ...(tool.deletions !== undefined ? { deletions: tool.deletions } : {}),
      ...(preview ? { outputPreview: preview } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Internal HTTP Helpers (strictly using resolveRuntimeFetch + normalizeHostBaseUrl)
// ---------------------------------------------------------------------------

function routePriority(kind: RouteKind): number {
  switch (kind) {
    case "loopback":
      return 0;
    case "lan":
      return 1;
    case "tailscale":
      return 2;
    case "public":
      return 3;
  }
}

function buildAuthHeaders(
  endpoint: Pick<AntigravityEndpoint, "authToken" | "csrfToken">,
  hasBody = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (hasBody) {
    headers["Content-Type"] = "application/json";
  }
  if (endpoint.authToken) {
    headers.Authorization = `Bearer ${endpoint.authToken}`;
  }
  if (endpoint.csrfToken) {
    headers["x-codeium-csrf-token"] = endpoint.csrfToken;
  }
  return headers;
}

async function fetchJson<T>(
  url: string,
  init: RequestInit,
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly status: number; readonly data: T | null; readonly rttMs: number; readonly errorText?: string }> {
  const fetchFn = resolveRuntimeFetch(options?.fetchImpl);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const startedAt = Date.now();
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const fetchPromise = fetchFn(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          controller?.abort();
        } catch {
          // ignore
        }
        reject(new Error(`Request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const response = await Promise.race([fetchPromise, timeoutPromise]);
    const rttMs = Math.max(1, Date.now() - startedAt);
    const rawText = await response.text();
    let parsed: T | null = null;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText) as T;
      } catch {
        parsed = null;
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      data: parsed,
      rttMs,
      ...(!response.ok ? { errorText: rawText.slice(0, 240) } : {}),
    };
  } catch (err) {
    const rttMs = Math.max(1, Date.now() - startedAt);
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      data: null,
      rttMs,
      errorText: message,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Response Normalizers
// ---------------------------------------------------------------------------

function normalizeExecutionMode(raw: unknown): AntigravityExecutionMode {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "accept-edits" || s === "auto_edit" || s === "accept_edits") return "accept-edits";
  if (s === "auto" || s === "yolo" || s === "bypasspermissions") return "auto";
  if (s === "plan") return "plan";
  return "default";
}

function normalizeEffortLevel(raw: unknown): AntigravityEffortLevel | undefined {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "low" || s === "medium" || s === "high" || s === "xhigh" || s === "max") {
    return s;
  }
  return undefined;
}

export function normalizeQuotaBuckets(raw: unknown): ReadonlyArray<AntigravityQuotaBucket> {
  if (!raw) return [];
  // Handle direct array of normalized buckets.
  if (Array.isArray(raw)) {
    const out: AntigravityQuotaBucket[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const remainingFraction =
        typeof obj.remainingFraction === "number"
          ? obj.remainingFraction
          : typeof obj.remaining_fraction === "number"
            ? obj.remaining_fraction
            : typeof obj.usedPercent === "number"
              ? Math.max(0, Math.min(1, 1 - obj.usedPercent / 100))
              : null;
      if (remainingFraction === null || !Number.isFinite(remainingFraction)) continue;
      const usedPercent =
        typeof obj.usedPercent === "number"
          ? Math.max(0, Math.min(100, Math.round(obj.usedPercent)))
          : Math.max(0, Math.min(100, Math.round((1 - remainingFraction) * 100)));
      const windowRaw = String(obj.window ?? obj.kind ?? "other").toLowerCase();
      const windowKind: AntigravityQuotaBucket["window"] =
        windowRaw === "5h" || windowRaw === "session"
          ? "5h"
          : windowRaw === "weekly"
            ? "weekly"
            : "other";
      out.push({
        id: String(obj.id ?? `${obj.modelGroup ?? "gemini"}-${windowKind}`),
        modelGroup: String(obj.modelGroup ?? obj.family ?? "Gemini"),
        label: String(
          obj.label ??
            obj.name ??
            (windowKind === "5h" ? "Session (5h)" : windowKind === "weekly" ? "Weekly" : "Quota"),
        ),
        window: windowKind,
        ...(typeof obj.windowDurationMins === "number"
          ? { windowDurationMins: obj.windowDurationMins }
          : windowKind === "5h"
            ? { windowDurationMins: 300 }
            : windowKind === "weekly"
              ? { windowDurationMins: 10_080 }
              : {}),
        usedPercent,
        remainingFraction,
        resetsAt:
          typeof obj.resetsAt === "string"
            ? obj.resetsAt
            : typeof obj.reset_time === "string"
              ? obj.reset_time
              : null,
        ...(typeof obj.disabled === "boolean" ? { disabled: obj.disabled } : {}),
      });
    }
    return out;
  }

  // Handle raw `agy usage --json` structure: `{ command: { name: "usage", data: { groups: [...] } } }`
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const command = obj.command as Record<string, unknown> | undefined;
    const data = (command?.data ?? obj.data ?? obj) as Record<string, unknown>;
    const groups = Array.isArray(data.groups) ? data.groups : [];
    const out: AntigravityQuotaBucket[] = [];
    for (const group of groups) {
      if (!group || typeof group !== "object") continue;
      const g = group as Record<string, unknown>;
      const groupName = String(g.name ?? "Gemini")
        .trim()
        .replace(/^(gemini|claude and gpt)\s+models$/i, "$1");
      const buckets = Array.isArray(g.buckets) ? g.buckets : [];
      for (const bucket of buckets) {
        if (!bucket || typeof bucket !== "object") continue;
        const b = bucket as Record<string, unknown>;
        const frac =
          typeof b.remaining_fraction === "number"
            ? b.remaining_fraction
            : typeof b.remainingFraction === "number"
              ? b.remainingFraction
              : null;
        if (frac === null || !Number.isFinite(frac)) continue;
        const winRaw = String(b.window ?? "").toLowerCase();
        const win: AntigravityQuotaBucket["window"] =
          winRaw === "5h" ? "5h" : winRaw === "weekly" ? "weekly" : "other";
        const resetTime = typeof b.reset_time === "string" ? b.reset_time : null;
        const parsedReset = resetTime ? Date.parse(resetTime) : Number.NaN;
        out.push({
          id: String(b.id ?? `${groupName}-${win}`),
          modelGroup: groupName,
          label:
            win === "5h"
              ? `${groupName} · 5h`
              : win === "weekly"
                ? `${groupName} · Weekly`
                : `${groupName} · ${String(b.name ?? "Quota")}`,
          window: win,
          ...(win === "5h"
            ? { windowDurationMins: 300 }
            : win === "weekly"
              ? { windowDurationMins: 10_080 }
              : {}),
          usedPercent: Math.max(0, Math.min(100, Math.round((1 - frac) * 100))),
          remainingFraction: frac,
          resetsAt: Number.isFinite(parsedReset) && parsedReset > 0 ? resetTime : null,
          ...(typeof b.disabled === "boolean" ? { disabled: b.disabled } : {}),
        });
      }
    }
    return out;
  }

  return [];
}

function normalizeModelsList(raw: unknown): ReadonlyArray<AntigravityModelOption> {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_ANTIGRAVITY_MODELS;
  const seen = new Set<string>();
  const models: AntigravityModelOption[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      const id = item.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      const fallback = DEFAULT_ANTIGRAVITY_MODELS.find((m) => m.id === id);
      models.push(
        fallback ?? {
          id,
          name: formatShortModel(id),
          supportedEfforts: ["low", "medium", "high"],
          defaultEffort: "medium",
        },
      );
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const id = String(m.id ?? m.slug ?? m.modelId ?? m.value ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const effortsRaw = Array.isArray(m.supportedEfforts)
      ? m.supportedEfforts
      : Array.isArray(m.efforts)
        ? m.efforts
        : null;
    const efforts: AntigravityEffortLevel[] = [];
    if (effortsRaw) {
      for (const e of effortsRaw) {
        const norm = normalizeEffortLevel(e);
        if (norm && !efforts.includes(norm)) efforts.push(norm);
      }
    } else if (!id.includes("orchestrator")) {
      const fallback = DEFAULT_ANTIGRAVITY_MODELS.find((d) => d.id === id);
      efforts.push(...(fallback?.supportedEfforts ?? ["low", "medium", "high"]));
    }
    models.push({
      id,
      name: String(m.name ?? m.label ?? formatShortModel(id)),
      ...(m.isDefault === true ? { isDefault: true } : {}),
      ...(m.supportsAudioInput === true ? { supportsAudioInput: true } : {}),
      supportedEfforts: efforts,
      ...(normalizeEffortLevel(m.defaultEffort)
        ? { defaultEffort: normalizeEffortLevel(m.defaultEffort) }
        : efforts.includes("medium")
          ? { defaultEffort: "medium" }
          : {}),
    });
  }
  return models.length > 0 ? models : DEFAULT_ANTIGRAVITY_MODELS;
}

export function normalizeStatusPayload(raw: Record<string, unknown>): AntigravityStatus {
  const version =
    typeof raw.version === "string"
      ? raw.version
      : typeof raw.detectedVersion === "string"
        ? raw.detectedVersion
        : null;
  const minVersionMet =
    typeof raw.minVersionMet === "boolean"
      ? raw.minVersionMet
      : isAntigravityVersionSupported(version);
  const authModeRaw = String(raw.authMode ?? "oauth_personal");
  const authMode: AntigravityAuthMode =
    authModeRaw === "oauth_business" ||
    authModeRaw === "vertex_adc" ||
    authModeRaw === "api_key"
      ? authModeRaw
      : "oauth_personal";
  const authStatusRaw = String(
    raw.authStatus ?? (raw.authenticated === true || raw.ready === true ? "authenticated" : "unauthenticated"),
  );
  const authStatus: AntigravityAuthStatus =
    authStatusRaw === "authenticated" ||
    authStatusRaw === "signing_in" ||
    authStatusRaw === "unavailable"
      ? authStatusRaw
      : "unauthenticated";

  const tierObj =
    raw.tier && typeof raw.tier === "object"
      ? (raw.tier as Record<string, unknown>)
      : raw.tierName
        ? { id: raw.tierId ?? "unknown", name: raw.tierName, upgradeUri: raw.tierUpgradeUri }
        : null;
  const tier: AntigravityTierInfo | null = tierObj
    ? {
        id: String(tierObj.id ?? "standard"),
        name: String(tierObj.name ?? "Antigravity"),
        upgradeUri: sanitizeGoogleUpgradeUri(tierObj.upgradeUri),
      }
    : null;

  const modesRaw = Array.isArray(raw.availableModes) ? raw.availableModes : ALL_ANTIGRAVITY_MODES;
  const modes = Array.from(new Set(modesRaw.map((m) => normalizeExecutionMode(m))));
  const models = normalizeModelsList(raw.availableModels ?? raw.models);
  const defaultModel =
    typeof raw.defaultModel === "string"
      ? raw.defaultModel
      : models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? "gemini-4-neon";

  const quotaBuckets = normalizeQuotaBuckets(
    raw.quotaBuckets ?? raw.usageLimits ?? raw.quota,
  );

  return {
    available: raw.available !== false && raw.installed !== false,
    installed: raw.installed !== false,
    version,
    minVersionMet,
    binarySource:
      raw.binarySource === "managed" ||
      raw.binarySource === "system" ||
      raw.binarySource === "custom"
        ? raw.binarySource
        : null,
    authMode,
    authStatus,
    accountEmail: typeof raw.accountEmail === "string" ? raw.accountEmail : typeof raw.email === "string" ? raw.email : null,
    profileMode: raw.profileMode === "isolated" ? "isolated" : "shared",
    tier,
    availableModels: models,
    availableModes: modes.length > 0 ? modes : ALL_ANTIGRAVITY_MODES,
    defaultModel,
    defaultMode: normalizeExecutionMode(raw.defaultMode ?? (modes.includes("auto") ? "auto" : "default")),
    quotaBuckets,
    quotaMessage: typeof raw.quotaMessage === "string" ? raw.quotaMessage : null,
    activeSessionCount:
      typeof raw.activeSessionCount === "number"
        ? raw.activeSessionCount
        : typeof raw.activeRuns === "number"
          ? raw.activeRuns
          : 0,
    supportsRollback: raw.supportsRollback !== false,
    supportsCompact: raw.supportsCompact !== false,
    supportsSteer: raw.supportsSteer !== false,
    error: typeof raw.error === "string" ? raw.error : null,
    checkedAt:
      typeof raw.checkedAt === "string" ? raw.checkedAt : new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Endpoint Discovery & Fallback Resolution (Loopback, LAN, Tailscale, Direct)
// ---------------------------------------------------------------------------

export function classifyAntigravityRouteKind(url: string): RouteKind {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "loopback";
    if (host.startsWith("100.") || host.endsWith(".ts.net")) return "tailscale";
    if (
      host.startsWith("192.168.") ||
      host.startsWith("10.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith(".local")
    ) {
      return "lan";
    }
    return "public";
  } catch {
    return "public";
  }
}

/**
 * Builds an ordered list of unique candidate base URLs from an optional direct bridge URL
 * and a `PairedHostRecord` (preferring activeUrl, then loopback -> LAN -> Tailscale -> public).
 */
export function buildCandidateBaseUrls(input: {
  readonly host?: PairedHostRecord | null;
  readonly directBridgeUrl?: string | null;
}): ReadonlyArray<{ readonly url: string; readonly routeKind: RouteKind; readonly isDirect: boolean }> {
  const seen = new Set<string>();
  const ordered: Array<{ readonly url: string; readonly routeKind: RouteKind; readonly isDirect: boolean }> = [];

  const push = (raw: string | null | undefined, isDirect: boolean, explicitKind?: RouteKind) => {
    if (!raw) return;
    const normalized = normalizeHostBaseUrl(raw);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    ordered.push({
      url: normalized,
      routeKind: explicitKind ?? classifyAntigravityRouteKind(normalized),
      isDirect,
    });
  };

  if (input.directBridgeUrl) {
    push(input.directBridgeUrl, true);
  }
  if (input.host) {
    push(input.host.activeUrl, false, input.host.activeKind);
    const sortedCandidates: CandidateRoute[] = [...(input.host.candidateUrls ?? [])].sort(
      (a, b) => routePriority(a.kind) - routePriority(b.kind),
    );
    for (const candidate of sortedCandidates) {
      push(candidate.url, false, candidate.kind);
    }
  }
  return ordered;
}

/**
 * Probes the paired Mac daemon (or direct Antigravity bridge) for Antigravity control.
 *
 * Resolution order per candidate URL:
 * 1. `GET <base>/api/antigravity/status` — Full ACP bridge (sessions, streaming,
 *    approvals, questions, model/effort/mode switching, quota, OAuth login, rollback, compact).
 * 2. Fallback (on HTTP 404 from a paired Psionic Code daemon): `GET <base>/api/catalog/session?harness=antigravity`
 *    — Uses Psionic Code's ALREADY-SHIPPED local Antigravity catalog + `/continue` into `SessionHost`!
 */
export async function discoverAntigravityEndpoint(
  input: {
    readonly host?: PairedHostRecord | null;
    readonly directBridgeUrl?: string | null;
    readonly directAuthToken?: string;
    readonly directCsrfToken?: string;
  },
  options?: AntigravityClientOptions,
): Promise<AntigravityDiscoveryResult> {
  const candidates = buildCandidateBaseUrls({
    host: input.host,
    directBridgeUrl: input.directBridgeUrl,
  });

  if (candidates.length === 0) {
    return {
      ok: false,
      endpoint: null,
      status: null,
      attemptedUrls: [],
      error: "No paired computer or Antigravity bridge URL configured.",
    };
  }

  const probeOptions: AntigravityClientOptions = {
    fetchImpl: options?.fetchImpl,
    timeoutMs: options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
  };
  const attemptedUrls: string[] = [];
  let lastError: string | null = null;

  for (const candidate of candidates) {
    attemptedUrls.push(candidate.url);
    const authToken = candidate.isDirect
      ? input.directAuthToken
      : input.host?.sessionToken;
    const csrfToken = candidate.isDirect ? input.directCsrfToken : undefined;
    const hostName = candidate.isDirect
      ? new URL(candidate.url).hostname
      : (input.host?.hostName ?? new URL(candidate.url).hostname);

    // Step 1: Probe full `/api/antigravity/status` ACP bridge.
    const statusRes = await fetchJson<Record<string, unknown>>(
      `${candidate.url}/api/antigravity/status`,
      {
        method: "GET",
        headers: buildAuthHeaders({ authToken, csrfToken }),
      },
      probeOptions,
    );

    if (statusRes.ok && statusRes.data) {
      const endpoint: AntigravityEndpoint = {
        baseUrl: candidate.url,
        routeKind: candidate.routeKind,
        transport: candidate.isDirect ? "direct-bridge" : "paired-acp-bridge",
        ...(authToken ? { authToken } : {}),
        ...(csrfToken ? { csrfToken } : {}),
        hostName,
        rttMs: statusRes.rttMs,
      };
      return {
        ok: true,
        endpoint,
        status: normalizeStatusPayload(statusRes.data),
        attemptedUrls,
        error: null,
      };
    }

    // Step 2: If this is a paired Psionic Code daemon returning 404 for `/api/antigravity/status`,
    // gracefully fall back to Psionic Code's existing `/api/catalog/session?harness=antigravity`
    // + `/api/session/*` endpoints so the user gets immediate Antigravity visibility & control!
    if (!candidate.isDirect && statusRes.status === 404) {
      const catalogRes = await fetchJson<{ readonly sessions?: ReadonlyArray<unknown> }>(
        `${candidate.url}/api/catalog/session?harness=antigravity&limit=50`,
        {
          method: "GET",
          headers: buildAuthHeaders({ authToken }),
        },
        probeOptions,
      );

      if (catalogRes.ok) {
        const endpoint: AntigravityEndpoint = {
          baseUrl: candidate.url,
          routeKind: candidate.routeKind,
          transport: "paired-catalog-fallback",
          ...(authToken ? { authToken } : {}),
          hostName,
          rttMs: catalogRes.rttMs,
        };
        const count = Array.isArray(catalogRes.data?.sessions)
          ? catalogRes.data.sessions.length
          : 0;
        const fallbackStatus: AntigravityStatus = {
          available: true,
          installed: true,
          version: null,
          minVersionMet: true,
          binarySource: "system",
          authMode: "oauth_personal",
          authStatus: "authenticated",
          accountEmail: null,
          profileMode: "shared",
          tier: null,
          availableModels: DEFAULT_ANTIGRAVITY_MODELS,
          availableModes: ALL_ANTIGRAVITY_MODES,
          defaultModel: "gemini-4-neon",
          defaultMode: "auto",
          quotaBuckets: [],
          quotaMessage:
            "Connected via Psionic catalog bridge. Upgrade daemon with /api/antigravity routes for live agy quota & OAuth controls.",
          activeSessionCount: count,
          supportsRollback: false,
          supportsCompact: true,
          supportsSteer: true,
          error: null,
          checkedAt: new Date().toISOString(),
        };
        return {
          ok: true,
          endpoint,
          status: fallbackStatus,
          attemptedUrls,
          error: null,
        };
      }
    }

    lastError =
      statusRes.status === 401 || statusRes.status === 403
        ? "Paired computer rejected credentials. Re-pair your device."
        : statusRes.errorText || `HTTP ${statusRes.status} from ${candidate.url}`;
  }

  return {
    ok: false,
    endpoint: null,
    status: null,
    attemptedUrls,
    error: lastError ?? "Unable to reach Antigravity on your paired computer.",
  };
}

// ---------------------------------------------------------------------------
// Live Session Listing, Creation, Prompting, Stop, Model/Mode, Approvals, Questions
// ---------------------------------------------------------------------------

function normalizeSessionSummary(
  raw: Record<string, unknown>,
  source: AntigravitySessionSummary["source"],
): AntigravitySessionSummary {
  const statusRaw = String(raw.status ?? "idle").toLowerCase();
  const status: AntigravitySessionSummary["status"] =
    statusRaw === "running" || statusRaw === "streaming" || statusRaw === "active"
      ? "running"
      : statusRaw === "waiting_approval" || statusRaw === "approval"
        ? "waiting_approval"
        : statusRaw === "waiting_input" || statusRaw === "question"
          ? "waiting_input"
          : statusRaw === "error" || statusRaw === "failed"
            ? "error"
            : statusRaw === "paused"
              ? "paused"
              : "idle";

  return {
    sessionId: String(
      raw.sessionId ?? raw.id ?? raw.externalSessionId ?? raw.catalogId ?? "",
    ),
    ...(typeof raw.catalogId === "string" ? { catalogId: raw.catalogId } : {}),
    title:
      typeof raw.title === "string" && raw.title.trim().length > 0
        ? raw.title.trim()
        : "Untitled Antigravity Task",
    cwd: typeof raw.cwd === "string" && raw.cwd.trim().length > 0 ? raw.cwd.trim() : "~",
    status,
    model:
      typeof raw.model === "string" && raw.model.trim().length > 0
        ? raw.model.trim()
        : "gemini-4-neon",
    ...(normalizeEffortLevel(raw.effort ?? raw.thoughtLevel ?? raw.reasoningEffort)
      ? { effort: normalizeEffortLevel(raw.effort ?? raw.thoughtLevel ?? raw.reasoningEffort) }
      : {}),
    mode: normalizeExecutionMode(raw.mode ?? raw.permissionMode ?? "auto"),
    updatedAt:
      typeof raw.updatedAt === "string"
        ? raw.updatedAt
        : typeof raw.updatedAtMs === "number"
          ? new Date(raw.updatedAtMs).toISOString()
          : new Date().toISOString(),
    turns:
      typeof raw.turns === "number"
        ? raw.turns
        : typeof raw.messageCount === "number"
          ? Math.max(1, Math.floor(raw.messageCount / 2))
          : 0,
    pendingApprovalCount:
      typeof raw.pendingApprovalCount === "number" ? raw.pendingApprovalCount : 0,
    activeSubagentCount:
      typeof raw.activeSubagentCount === "number" ? raw.activeSubagentCount : 0,
    ...(typeof raw.contextUsedTokens === "number"
      ? { contextUsedTokens: raw.contextUsedTokens }
      : {}),
    ...(typeof raw.contextWindowSize === "number"
      ? { contextWindowSize: raw.contextWindowSize }
      : {}),
    ...(typeof raw.totalAdditions === "number" ? { totalAdditions: raw.totalAdditions } : {}),
    ...(typeof raw.totalDeletions === "number" ? { totalDeletions: raw.totalDeletions } : {}),
    source,
  };
}

export async function listAntigravitySessions(
  endpoint: AntigravityEndpoint,
  query?: { readonly q?: string; readonly cwd?: string; readonly limit?: number },
  options?: AntigravityClientOptions,
): Promise<ReadonlyArray<AntigravitySessionSummary>> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const params = new URLSearchParams();
  if (query?.q?.trim()) params.set("q", query.q.trim());
  if (query?.cwd?.trim()) params.set("cwd", query.cwd.trim());
  if (query?.limit) params.set("limit", String(query.limit));

  if (endpoint.transport === "paired-catalog-fallback") {
    params.set("harness", "antigravity");
    const res = await fetchJson<{ readonly sessions?: ReadonlyArray<Record<string, unknown>> }>(
      `${base}/api/catalog/session?${params.toString()}`,
      { method: "GET", headers: buildAuthHeaders(endpoint) },
      options,
    );
    if (!res.ok || !Array.isArray(res.data?.sessions)) return [];
    return res.data.sessions
      .map((row) => normalizeSessionSummary(row, "catalog"))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await fetchJson<{ readonly sessions?: ReadonlyArray<Record<string, unknown>> }>(
    `${base}/api/antigravity/sessions${qs}`,
    { method: "GET", headers: buildAuthHeaders(endpoint) },
    options,
  );
  if (!res.ok || !Array.isArray(res.data?.sessions)) return [];
  const source = endpoint.transport === "direct-bridge" ? "direct" : "acp";
  return res.data.sessions
    .map((row) => normalizeSessionSummary(row, source))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export async function fetchAntigravityQuota(
  endpoint: AntigravityEndpoint,
  options?: AntigravityClientOptions,
): Promise<{
  readonly buckets: ReadonlyArray<AntigravityQuotaBucket>;
  readonly message: string | null;
  readonly checkedAt: string;
}> {
  if (endpoint.transport === "paired-catalog-fallback") {
    return {
      buckets: [],
      message: "Upgrade daemon with /api/antigravity/quota to inspect live agy usage windows.",
      checkedAt: new Date().toISOString(),
    };
  }
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/quota`,
    { method: "GET", headers: buildAuthHeaders(endpoint) },
    options,
  );
  if (!res.ok || !res.data) {
    return {
      buckets: [],
      message: res.errorText ?? "Could not read Antigravity quota.",
      checkedAt: new Date().toISOString(),
    };
  }
  return {
    buckets: normalizeQuotaBuckets(res.data.buckets ?? res.data.windows ?? res.data),
    message: typeof res.data.message === "string" ? res.data.message : null,
    checkedAt:
      typeof res.data.checkedAt === "string" ? res.data.checkedAt : new Date().toISOString(),
  };
}

export async function createAntigravitySession(
  endpoint: AntigravityEndpoint,
  input: {
    readonly cwd?: string;
    readonly model?: string;
    readonly effort?: AntigravityEffortLevel;
    readonly mode?: AntigravityExecutionMode;
    readonly title?: string;
    readonly prompt?: string;
    readonly additionalDirectories?: ReadonlyArray<string>;
  },
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly session: AntigravitySessionSummary | null; readonly error?: string }> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);

  if (endpoint.transport === "paired-catalog-fallback") {
    const res = await fetchJson<Record<string, unknown>>(
      `${base}/api/session`,
      {
        method: "POST",
        headers: buildAuthHeaders(endpoint, true),
        body: JSON.stringify({
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.title ? { title: input.title } : {}),
          permissionMode: input.mode === "default" ? "ask" : "bypassPermissions",
          ...(input.effort ? { reasoningEffort: input.effort } : {}),
        }),
      },
      options,
    );
    if (!res.ok || !res.data) {
      return { ok: false, session: null, error: res.errorText ?? `HTTP ${res.status}` };
    }
    const rawSession = (res.data.session ?? res.data) as Record<string, unknown>;
    const summary = normalizeSessionSummary(rawSession, "catalog");
    if (input.prompt?.trim()) {
      await sendAntigravityPrompt(
        endpoint,
        summary.sessionId,
        { text: input.prompt.trim() },
        options,
      );
    }
    return { ok: true, session: summary };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
        ...(input.additionalDirectories?.length
          ? { additionalDirectories: input.additionalDirectories }
          : {}),
      }),
    },
    options,
  );
  if (!res.ok || !res.data) {
    return { ok: false, session: null, error: res.errorText ?? `HTTP ${res.status}` };
  }
  const rawSession = (res.data.session ?? res.data) as Record<string, unknown>;
  const source = endpoint.transport === "direct-bridge" ? "direct" : "acp";
  return { ok: true, session: normalizeSessionSummary(rawSession, source) };
}

export async function fetchAntigravitySessionEvents(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  afterCursor = 0,
  options?: AntigravityClientOptions,
): Promise<{
  readonly ok: boolean;
  readonly events: ReadonlyArray<AntigravityRawEvent>;
  readonly nextCursor: number;
  readonly session?: Partial<AntigravitySessionSummary>;
  readonly error?: string;
}> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const encodedId = encodeURIComponent(sessionId);

  if (endpoint.transport === "paired-catalog-fallback") {
    const isCatalogId = sessionId.startsWith("cat_");
    const url = isCatalogId
      ? `${base}/api/catalog/session/${encodedId}`
      : `${base}/api/session/${encodedId}/log?after=${Math.max(0, afterCursor)}`;
    const res = await fetchJson<Record<string, unknown>>(
      url,
      { method: "GET", headers: buildAuthHeaders(endpoint) },
      options,
    );
    if (!res.ok || !res.data) {
      return {
        ok: false,
        events: [],
        nextCursor: afterCursor,
        error: res.errorText ?? `HTTP ${res.status}`,
      };
    }

    if (isCatalogId) {
      const messages = Array.isArray(res.data.messages) ? res.data.messages : [];
      const converted: AntigravityRawEvent[] = [];
      for (let i = 0; i < messages.length; i += 1) {
        const msg = messages[i] as Record<string, unknown>;
        const role = String(msg.role ?? "assistant").toLowerCase();
        const text = String(msg.text ?? msg.content ?? "");
        if (!text) continue;
        converted.push({
          seq: i + 1,
          type: role === "user" ? "user" : "text",
          timestamp: typeof msg.timestamp === "string" ? msg.timestamp : undefined,
          payload: { text },
        });
      }
      return {
        ok: true,
        events: converted.slice(afterCursor),
        nextCursor: converted.length,
        session: normalizeSessionSummary(res.data, "catalog"),
      };
    }

    const rawEvents = Array.isArray(res.data.events)
      ? (res.data.events as ReadonlyArray<AntigravityRawEvent>)
      : [];
    const nextCursor =
      typeof res.data.nextSeq === "number"
        ? res.data.nextSeq
        : afterCursor + rawEvents.length;
    return { ok: true, events: rawEvents, nextCursor };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodedId}/events?after=${Math.max(0, afterCursor)}`,
    { method: "GET", headers: buildAuthHeaders(endpoint) },
    options,
  );
  if (!res.ok || !res.data) {
    return {
      ok: false,
      events: [],
      nextCursor: afterCursor,
      error: res.errorText ?? `HTTP ${res.status}`,
    };
  }
  const events = Array.isArray(res.data.events)
    ? (res.data.events as ReadonlyArray<AntigravityRawEvent>)
    : [];
  const nextCursor =
    typeof res.data.nextCursor === "number"
      ? res.data.nextCursor
      : typeof res.data.nextSeq === "number"
        ? res.data.nextSeq
        : afterCursor + events.length;
  const rawMeta =
    res.data.session && typeof res.data.session === "object"
      ? normalizeSessionSummary(
          res.data.session as Record<string, unknown>,
          endpoint.transport === "direct-bridge" ? "direct" : "acp",
        )
      : undefined;
  return {
    ok: true,
    events,
    nextCursor,
    ...(rawMeta ? { session: rawMeta } : {}),
  };
}

export async function sendAntigravityPrompt(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  input: {
    readonly text: string;
    readonly steer?: boolean;
    readonly clientMessageId?: string;
    readonly model?: string;
    readonly effort?: AntigravityEffortLevel;
    readonly mode?: AntigravityExecutionMode;
  },
  options?: AntigravityClientOptions,
): Promise<{
  readonly ok: boolean;
  readonly sessionId: string;
  readonly steered?: boolean;
  readonly error?: string;
}> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const encodedId = encodeURIComponent(sessionId);

  if (endpoint.transport === "paired-catalog-fallback") {
    if (sessionId.startsWith("cat_")) {
      const res = await fetchJson<Record<string, unknown>>(
        `${base}/api/catalog/session/${encodedId}/continue`,
        {
          method: "POST",
          headers: buildAuthHeaders(endpoint, true),
          body: JSON.stringify({
            prompt: input.text,
            ...(input.model ? { model: input.model } : {}),
            ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
          }),
        },
        options,
      );
      if (!res.ok) {
        return {
          ok: false,
          sessionId,
          error: res.errorText ?? `HTTP ${res.status}`,
        };
      }
      const nextId =
        typeof res.data?.sessionId === "string"
          ? res.data.sessionId
          : typeof (res.data?.session as Record<string, unknown> | undefined)?.id === "string"
            ? String((res.data?.session as Record<string, unknown>).id)
            : sessionId;
      return { ok: true, sessionId: nextId };
    }

    const res = await fetchJson<Record<string, unknown>>(
      `${base}/api/session/${encodedId}/prompt`,
      {
        method: "POST",
        headers: buildAuthHeaders(endpoint, true),
        body: JSON.stringify({
          prompt: input.text,
          ...(input.steer ? { delivery: "steer" } : {}),
          ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
        }),
      },
      options,
    );
    return res.ok
      ? { ok: true, sessionId, steered: Boolean(input.steer) }
      : { ok: false, sessionId, error: res.errorText ?? `HTTP ${res.status}` };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodedId}/prompt`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        prompt: input.text,
        ...(input.steer ? { steer: true } : {}),
        ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
      }),
    },
    options,
  );
  return res.ok
    ? {
        ok: true,
        sessionId:
          typeof res.data?.sessionId === "string" ? res.data.sessionId : sessionId,
        steered: Boolean(res.data?.steered ?? input.steer),
      }
    : { ok: false, sessionId, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function cancelAntigravityTurn(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const encodedId = encodeURIComponent(sessionId);

  if (endpoint.transport === "paired-catalog-fallback") {
    const res = await fetchJson<Record<string, unknown>>(
      `${base}/api/session/${encodedId}/abort`,
      {
        method: "POST",
        headers: buildAuthHeaders(endpoint, true),
        body: JSON.stringify({ stopSession: false }),
      },
      options,
    );
    return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodedId}/cancel`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({}),
    },
    options,
  );
  return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function updateAntigravitySessionConfig(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  patch: {
    readonly model?: string;
    readonly effort?: AntigravityEffortLevel;
    readonly mode?: AntigravityExecutionMode;
  },
  options?: AntigravityClientOptions,
): Promise<{
  readonly ok: boolean;
  readonly model?: string;
  readonly effort?: AntigravityEffortLevel;
  readonly mode?: AntigravityExecutionMode;
  readonly error?: string;
}> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const encodedId = encodeURIComponent(sessionId);

  if (endpoint.transport === "paired-catalog-fallback") {
    const res = await fetchJson<Record<string, unknown>>(
      `${base}/api/session/${encodedId}/config`,
      {
        method: "POST",
        headers: buildAuthHeaders(endpoint, true),
        body: JSON.stringify({
          ...(patch.model ? { model: patch.model } : {}),
          ...(patch.effort ? { reasoningEffort: patch.effort } : {}),
          ...(patch.mode
            ? {
                permissionMode:
                  patch.mode === "default"
                    ? "ask"
                    : patch.mode === "plan"
                      ? "plan"
                      : "bypassPermissions",
              }
            : {}),
        }),
      },
      options,
    );
    return res.ok
      ? { ok: true, ...patch }
      : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodedId}/config`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        ...(patch.model ? { model: patch.model } : {}),
        ...(patch.effort ? { effort: patch.effort, thought_level: patch.effort } : {}),
        ...(patch.mode ? { mode: patch.mode } : {}),
      }),
    },
    options,
  );
  return res.ok
    ? {
        ok: true,
        model: typeof res.data?.model === "string" ? res.data.model : patch.model,
        effort: normalizeEffortLevel(res.data?.effort ?? res.data?.thought_level) ?? patch.effort,
        mode: res.data?.mode ? normalizeExecutionMode(res.data.mode) : patch.mode,
      }
    : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function settleAntigravityApproval(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  requestId: string,
  decision: {
    readonly optionId?: string;
    readonly kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
  },
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const encodedId = encodeURIComponent(sessionId);
  const encodedReq = encodeURIComponent(requestId);

  if (endpoint.transport === "paired-catalog-fallback") {
    const wire =
      decision.kind === "allow_always"
        ? "allow-session"
        : decision.kind === "allow_once"
          ? "allow"
          : "deny";
    const res = await fetchJson<Record<string, unknown>>(
      `${base}/api/session/${encodedId}/approval/${encodedReq}`,
      {
        method: "POST",
        headers: buildAuthHeaders(endpoint, true),
        body: JSON.stringify({ decision: wire }),
      },
      options,
    );
    return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodedId}/approval/${encodedReq}`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        kind: decision.kind,
        ...(decision.optionId ? { optionId: decision.optionId } : {}),
        outcome: {
          outcome: "selected",
          optionId: decision.optionId ?? decision.kind,
        },
      }),
    },
    options,
  );
  return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function answerAntigravityQuestion(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  requestId: string,
  answer: {
    readonly optionId?: string;
    readonly text?: string;
  },
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const encodedId = encodeURIComponent(sessionId);
  const encodedReq = encodeURIComponent(requestId);

  if (endpoint.transport === "paired-catalog-fallback") {
    const reply = answer.text?.trim() || answer.optionId || "";
    const res = await sendAntigravityPrompt(
      endpoint,
      sessionId,
      { text: reply },
      options,
    );
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodedId}/question/${encodedReq}`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        ...(answer.optionId ? { optionId: answer.optionId } : {}),
        ...(answer.text !== undefined ? { text: answer.text } : {}),
      }),
    },
    options,
  );
  return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function compactAntigravitySession(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (endpoint.transport === "paired-catalog-fallback") {
    const res = await sendAntigravityPrompt(endpoint, sessionId, { text: "/compact" }, options);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodeURIComponent(sessionId)}/compact`,
    { method: "POST", headers: buildAuthHeaders(endpoint, true), body: JSON.stringify({}) },
    options,
  );
  return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function rollbackAntigravitySession(
  endpoint: AntigravityEndpoint,
  sessionId: string,
  turnIndex: number,
  editedPrompt?: string,
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
  if (endpoint.transport === "paired-catalog-fallback") {
    return { ok: false, error: "Edit-from-here rollback requires the /api/antigravity ACP bridge." };
  }
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/sessions/${encodeURIComponent(sessionId)}/rollback`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        turnIndex,
        ...(editedPrompt?.trim() ? { prompt: editedPrompt.trim() } : {}),
      }),
    },
    options,
  );
  return res.ok
    ? {
        ok: true,
        sessionId: typeof res.data?.sessionId === "string" ? res.data.sessionId : sessionId,
      }
    : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

export async function startAntigravityOAuthLogin(
  endpoint: AntigravityEndpoint,
  options?: AntigravityClientOptions,
): Promise<AntigravityOAuthLoginState> {
  if (endpoint.transport === "paired-catalog-fallback") {
    return {
      ok: false,
      authorizationUrl: null,
      flowId: null,
      requiresCodePaste: false,
      message: "Remote Google sign-in requires the /api/antigravity ACP bridge on your Mac.",
    };
  }
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/auth/login`,
    { method: "POST", headers: buildAuthHeaders(endpoint, true), body: JSON.stringify({}) },
    options,
  );
  if (!res.ok || !res.data) {
    return {
      ok: false,
      authorizationUrl: null,
      flowId: null,
      requiresCodePaste: false,
      message: res.errorText ?? "Could not start Google sign-in.",
    };
  }
  return {
    ok: true,
    authorizationUrl:
      typeof res.data.authorizationUrl === "string" ? res.data.authorizationUrl : null,
    flowId: typeof res.data.flowId === "string" ? res.data.flowId : null,
    requiresCodePaste: res.data.requiresCodePaste === true,
    message: typeof res.data.message === "string" ? res.data.message : null,
  };
}

export async function submitAntigravityOAuthCode(
  endpoint: AntigravityEndpoint,
  codeOrRedirectUrl: string,
  flowId?: string | null,
  options?: AntigravityClientOptions,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const base = normalizeHostBaseUrl(endpoint.baseUrl);
  const res = await fetchJson<Record<string, unknown>>(
    `${base}/api/antigravity/auth/code`,
    {
      method: "POST",
      headers: buildAuthHeaders(endpoint, true),
      body: JSON.stringify({
        code: codeOrRedirectUrl.trim(),
        ...(flowId ? { flowId } : {}),
      }),
    },
    options,
  );
  return res.ok ? { ok: true } : { ok: false, error: res.errorText ?? `HTTP ${res.status}` };
}

// ---------------------------------------------------------------------------
// Live Event Parser & State Reducer (ACP JSON-RPC 2.0 + Bridge + Psionic SSE)
// ---------------------------------------------------------------------------

export function createInitialAntigravityThreadState(init: {
  readonly sessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly effort?: AntigravityEffortLevel;
  readonly mode?: AntigravityExecutionMode;
}): AntigravityThreadState {
  return {
    sessionId: init.sessionId,
    title: init.title?.trim() || "Antigravity Task",
    cwd: init.cwd?.trim() || "~",
    model: init.model?.trim() || "gemini-4-neon",
    ...(init.effort ? { effort: init.effort } : {}),
    mode: init.mode ?? "auto",
    status: "idle",
    currentAction: null,
    items: [],
    pendingApprovals: [],
    pendingQuestions: [],
    subagents: [],
    availableModels: DEFAULT_ANTIGRAVITY_MODELS,
    availableModes: ALL_ANTIGRAVITY_MODES,
    availableCommands: [
      { name: "plan", description: "Switch to read-only implementation planning" },
      { name: "compact", description: "Summarize conversation context" },
      { name: "goal", description: "Launch autonomous Antigravity goal", hint: "<objective>" },
      { name: "clear", description: "Start a fresh Antigravity session" },
    ],
    usage: null,
    softQuotaNotice: null,
    compactionActive: false,
    backgroundHoldActive: false,
    lastCursor: 0,
  };
}

function extractFirstString(
  obj: Record<string, unknown> | undefined,
  keys: ReadonlyArray<string>,
): string | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return undefined;
}

function normalizeToolKind(
  rawKind: unknown,
  title: string,
): AntigravityToolCallItem["kind"] {
  const k = typeof rawKind === "string" ? rawKind.trim().toLowerCase() : "";
  const t = title.toLowerCase();
  if (t.includes("browser") || k === "browser") return "browser";
  if (t.startsWith("run mcp_") || t.includes("mcp ·") || k === "mcp") return "mcp";
  if (k === "read" || t.includes("read_file") || t.includes("view_file")) return "read";
  if (k === "search" || t.includes("grep") || t.includes("find") || t.includes("search")) {
    return "search";
  }
  if (k === "fetch" || t.includes("fetch") || t.includes("web")) return "fetch";
  if (k === "edit" || t.includes("edit") || t.includes("write") || t.includes("replace")) {
    return "edit";
  }
  if (k === "delete" || t.includes("delete") || t.includes("remove")) return "delete";
  if (k === "move" || t.includes("move") || t.includes("rename")) return "move";
  if (k === "execute" || t.includes("command") || t.includes("shell") || t.includes("bash")) {
    return "execute";
  }
  return "other";
}

function extractApprovalKind(
  rawKind: unknown,
  title: string,
): AntigravityPendingApproval["kind"] {
  const toolKind = normalizeToolKind(rawKind, title);
  if (toolKind === "browser") return "browser";
  if (toolKind === "mcp") return "mcp";
  if (toolKind === "edit" || toolKind === "delete" || toolKind === "move") return "edit";
  if (toolKind === "execute") return "command";
  if (toolKind === "read") return "read";
  return "other";
}

function extractPlanSteps(raw: unknown): ReadonlyArray<AntigravityPlanStep> | null {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).steps)
      ? ((raw as Record<string, unknown>).steps as unknown[])
      : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).entries)
        ? ((raw as Record<string, unknown>).entries as unknown[])
        : null;
  if (!arr || arr.length === 0) return null;
  const steps: AntigravityPlanStep[] = [];
  for (let i = 0; i < arr.length; i += 1) {
    const entry = arr[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const title = String(obj.content ?? obj.title ?? obj.step ?? obj.text ?? "").trim();
    if (!title) continue;
    const statusRaw = String(obj.status ?? "pending").toLowerCase();
    const status: AntigravityPlanStep["status"] =
      statusRaw === "completed" || statusRaw === "done"
        ? "completed"
        : statusRaw === "in_progress" || statusRaw === "running" || statusRaw === "active"
          ? "in_progress"
          : statusRaw === "failed" || statusRaw === "error"
            ? "failed"
            : statusRaw === "skipped"
              ? "skipped"
              : "pending";
    const prioRaw = String(obj.priority ?? "").toLowerCase();
    const priority =
      prioRaw === "high" || prioRaw === "medium" || prioRaw === "low" ? prioRaw : undefined;
    steps.push({
      id: String(obj.id ?? `step_${i}`),
      title,
      status,
      ...(priority ? { priority } : {}),
    });
  }
  return steps.length > 0 ? steps : null;
}

function summarizeToolGroup(tools: ReadonlyArray<AntigravityToolCallItem>): string {
  let reads = 0;
  let searches = 0;
  let edits = 0;
  let runs = 0;
  for (const t of tools) {
    if (t.kind === "read") reads += 1;
    else if (t.kind === "search" || t.kind === "fetch") searches += 1;
    else if (t.kind === "edit" || t.kind === "delete" || t.kind === "move") edits += 1;
    else runs += 1;
  }
  const parts: string[] = [];
  if (reads > 0) parts.push(`${reads} ${reads === 1 ? "read" : "reads"}`);
  if (searches > 0) parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`);
  if (edits > 0) parts.push(`${edits} ${edits === 1 ? "edit" : "edits"}`);
  if (runs > 0) parts.push(`${runs} ${runs === 1 ? "run" : "runs"}`);
  return parts.length > 0 ? parts.join(" · ") : `${tools.length} actions`;
}

function parseDiffFromContentBlocks(
  content: unknown,
  fallbackPath: string,
): AntigravityDiffBlock | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type !== "diff") continue;
    const path = typeof b.path === "string" ? b.path : fallbackPath;
    const oldText = typeof b.oldText === "string" ? b.oldText : undefined;
    const newText = typeof b.newText === "string" ? b.newText : undefined;
    const patchObj = b.patch && typeof b.patch === "object" ? (b.patch as Record<string, unknown>) : null;
    const explicitPatch =
      typeof b.patch === "string"
        ? b.patch
        : typeof patchObj?.text === "string"
          ? patchObj.text
          : undefined;

    if (explicitPatch) {
      let additions = 0;
      let deletions = 0;
      for (const line of explicitPatch.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
        else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
      }
      return { path, oldText, newText, patchText: explicitPatch, additions, deletions };
    }

    const built = buildUnifiedDiffFromOldNew(path, oldText, newText);
    return {
      path,
      oldText,
      newText,
      patchText: built.patchText,
      additions: built.additions,
      deletions: built.deletions,
    };
  }
  return undefined;
}

function parseTextFromContentBlocks(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const chunks: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "content" && b.content && typeof b.content === "object") {
      const inner = b.content as Record<string, unknown>;
      if (typeof inner.text === "string") chunks.push(inner.text);
    } else if (b.type === "text" && typeof b.text === "string") {
      chunks.push(b.text);
    }
  }
  const joined = sanitizeAntigravityToolOutput(chunks.join("\n"));
  return joined.length > 0 ? joined : undefined;
}

function parseApprovalOptions(rawOptions: unknown): ReadonlyArray<AntigravityApprovalOption> {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
    return [
      { optionId: "allow_once", label: "Allow once", kind: "allow_once" },
      { optionId: "allow_always", label: "Always allow", kind: "allow_always" },
      { optionId: "reject_once", label: "Deny", kind: "reject_once" },
    ];
  }
  const out: AntigravityApprovalOption[] = [];
  for (const opt of rawOptions) {
    if (!opt || typeof opt !== "object") continue;
    const o = opt as Record<string, unknown>;
    const optionId = String(o.optionId ?? o.id ?? "");
    if (!optionId) continue;
    const kindRaw = String(o.kind ?? optionId).toLowerCase();
    const kind: AntigravityApprovalOption["kind"] =
      kindRaw === "allow_always" || kindRaw === "allow-session"
        ? "allow_always"
        : kindRaw === "reject_always"
          ? "reject_always"
          : kindRaw === "reject_once" || kindRaw === "deny" || kindRaw === "reject"
            ? "reject_once"
            : "allow_once";
    out.push({
      optionId,
      label: String(
        o.name ??
          o.label ??
          (kind === "allow_always"
            ? "Always allow"
            : kind === "reject_once"
              ? "Deny"
              : kind === "reject_always"
                ? "Always deny"
                : "Allow once"),
      ),
      kind,
    });
  }
  return out;
}

/**
 * Pure, deterministic event reducer converting a stream of Antigravity ACP JSON-RPC 2.0
 * notifications, bridge events, or Psionic fallback SSE events into an updated
 * `AntigravityThreadState`.
 */
export function reduceAntigravityEvents(
  previous: AntigravityThreadState,
  events: ReadonlyArray<AntigravityRawEvent>,
): AntigravityThreadState {
  if (events.length === 0) return previous;

  let title = previous.title;
  let cwd = previous.cwd;
  let model = previous.model;
  let effort = previous.effort;
  let mode = previous.mode;
  let status = previous.status;
  let currentAction = previous.currentAction;
  let availableModels = previous.availableModels;
  let availableModes = previous.availableModes;
  let availableCommands = previous.availableCommands;
  let usage = previous.usage;
  let softQuotaNotice = previous.softQuotaNotice;
  let compactionActive = previous.compactionActive;
  let backgroundHoldActive = previous.backgroundHoldActive;
  let lastCursor = previous.lastCursor;

  const items: AntigravityTranscriptItem[] = [...previous.items];
  const pendingApprovals: AntigravityPendingApproval[] = [...previous.pendingApprovals];
  const pendingQuestions: AntigravityPendingQuestion[] = [...previous.pendingQuestions];
  const subagents: AntigravitySubagentState[] = [...previous.subagents];

  let userTurnCount = items.filter((i) => i.kind === "user").length;

  const appendThought = (chunk: string, timestamp?: string) => {
    if (!chunk) return;
    const last = items[items.length - 1];
    if (last && last.kind === "thought") {
      const merged = last.text + chunk;
      const firstLine = merged.split("\n")[0]?.trim() || "Reasoning";
      items[items.length - 1] = {
        ...last,
        text: merged,
        headline: truncateCommandHeadSafe(firstLine, 64),
      };
    } else {
      const firstLine = chunk.split("\n")[0]?.trim() || "Reasoning";
      items.push({
        id: `thought_${items.length}_${lastCursor}`,
        kind: "thought",
        headline: truncateCommandHeadSafe(firstLine, 64),
        text: chunk,
        timestamp,
      });
    }
    status = "running";
    currentAction = "Thinking…";
  };

  const appendAssistantText = (chunk: string, streaming: boolean, timestamp?: string) => {
    if (!chunk) return;
    const last = items[items.length - 1];
    if (last && last.kind === "assistant") {
      items[items.length - 1] = {
        ...last,
        text: last.text + chunk,
        streaming,
      };
    } else {
      items.push({
        id: `asst_${items.length}_${lastCursor}`,
        kind: "assistant",
        text: chunk,
        streaming,
        timestamp,
      });
    }
    if (streaming) {
      status = "running";
      currentAction = "Responding…";
    }
  };

  const upsertToolCall = (tool: AntigravityToolCallItem) => {
    // Search existing tool_group items from newest to oldest.
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (!item || item.kind !== "tool_group") continue;
      const idx = item.tools.findIndex((t) => t.id === tool.id);
      if (idx >= 0) {
        const existing = item.tools[idx]!;
        const merged: AntigravityToolCallItem = {
          ...existing,
          ...tool,
          title: tool.title || existing.title,
          target: tool.target || existing.target,
          diff: tool.diff ?? existing.diff,
          outputPreview: tool.outputPreview ?? existing.outputPreview,
          additions: tool.additions ?? existing.additions,
          deletions: tool.deletions ?? existing.deletions,
        };
        const nextTools = [...item.tools];
        nextTools[idx] = merged;
        items[i] = {
          ...item,
          tools: nextTools,
          summary: summarizeToolGroup(nextTools),
        };
        return;
      }
    }

    const last = items[items.length - 1];
    if (last && last.kind === "tool_group") {
      const nextTools = [...last.tools, tool];
      items[items.length - 1] = {
        ...last,
        tools: nextTools,
        summary: summarizeToolGroup(nextTools),
      };
    } else {
      const nextTools = [tool];
      items.push({
        id: `tg_${items.length}_${tool.id}`,
        kind: "tool_group",
        summary: summarizeToolGroup(nextTools),
        totalDuration: tool.durationLabel,
        tools: nextTools,
      });
    }
  };

  const upsertPlan = (steps: ReadonlyArray<AntigravityPlanStep>) => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item && item.kind === "plan") {
        items[i] = { ...item, steps };
        return;
      }
    }
    items.push({
      id: `plan_${items.length}_${lastCursor}`,
      kind: "plan",
      steps,
    });
  };

  const upsertSubagent = (sub: AntigravitySubagentState) => {
    const idx = subagents.findIndex((s) => s.id === sub.id);
    if (idx >= 0) {
      subagents[idx] = { ...subagents[idx]!, ...sub };
    } else {
      subagents.push(sub);
    }
  };

  const finalizeStreamingAssistant = () => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item && item.kind === "assistant" && item.streaming) {
        items[i] = { ...item, streaming: false };
        const quota = detectAntigravitySoftQuota(item.text);
        if (quota) {
          softQuotaNotice = quota;
          status = "paused";
        }
      }
    }
  };

  for (const ev of events) {
    if (typeof ev.seq === "number" && ev.seq > lastCursor) {
      lastCursor = ev.seq;
    }

    const body = (ev.params ?? ev.payload ?? ev.data ?? {}) as Record<string, unknown>;
    const method = ev.method ?? "";
    const rawType = ev.type ?? "";

    // 1. Raw ACP `session/update` envelope
    if (method === "session/update" || body.update) {
      const update = (body.update ?? body) as Record<string, unknown>;
      const kind = String(update.sessionUpdate ?? "");

      if (kind === "agent_thought_chunk") {
        const content = update.content as Record<string, unknown> | undefined;
        const text = typeof content?.text === "string" ? content.text : String(update.text ?? "");
        appendThought(text, ev.timestamp);
        continue;
      }

      if (kind === "agent_message_chunk") {
        const content = update.content as Record<string, unknown> | undefined;
        const text = typeof content?.text === "string" ? content.text : String(update.text ?? "");
        appendAssistantText(text, true, ev.timestamp);
        continue;
      }

      if (kind === "user_message_chunk") {
        const content = update.content as Record<string, unknown> | undefined;
        const text = typeof content?.text === "string" ? content.text : String(update.text ?? "");
        if (text.trim()) {
          userTurnCount += 1;
          items.push({
            id: `user_${items.length}_${lastCursor}`,
            kind: "user",
            text,
            timestamp: ev.timestamp,
            turnIndex: userTurnCount,
          });
        }
        continue;
      }

      if (kind === "plan") {
        const steps = extractPlanSteps(update.entries ?? update.steps);
        if (steps) {
          upsertPlan(steps);
          const activeStep = steps.find((s) => s.status === "in_progress");
          if (activeStep) currentAction = `Plan · ${activeStep.title}`;
        }
        continue;
      }

      if (kind === "tool_call" || kind === "tool_call_update") {
        const toolCallId = String(update.toolCallId ?? `tc_${items.length}`);
        const rawTitle = String(update.title ?? "Tool call");

        // Forwarded child-conversation tool calls route into Subagent Work.
        const childSessionId = extractAntigravityChildSessionId(toolCallId, previous.sessionId);
        if (childSessionId) {
          const existing = subagents.find((s) => s.id === childSessionId);
          upsertSubagent({
            id: childSessionId,
            role: existing?.role ?? "Subagent",
            typeName: existing?.typeName ?? "antigravity",
            status:
              update.status === "failed"
                ? "failed"
                : update.status === "cancelled"
                  ? "killed"
                  : "running",
            currentAction: formatAntigravityToolTitle(rawTitle),
            toolCount: (existing?.toolCount ?? 0) + (kind === "tool_call" ? 1 : 0),
          });
          continue;
        }

        // Convert `Run update_steps` tool calls into structured Plan checklists (`AntigravityProtocol.ts`).
        if (rawTitle === "Run update_steps" && update.rawInput) {
          const steps = extractPlanSteps(update.rawInput);
          if (steps) {
            upsertPlan(steps);
            continue;
          }
        }

        const rawInput =
          update.rawInput && typeof update.rawInput === "object"
            ? (update.rawInput as Record<string, unknown>)
            : undefined;
        const rawOutput =
          update.rawOutput && typeof update.rawOutput === "object"
            ? (update.rawOutput as Record<string, unknown>)
            : undefined;

        const command = extractFirstString(rawInput, [
          "CommandLine",
          "command_line",
          "commandLine",
          "command",
        ]) ?? extractFirstString(rawOutput, ["commandLine", "command_line"]);

        const locations = Array.isArray(update.locations) ? update.locations : [];
        const locPath =
          locations[0] && typeof locations[0] === "object"
            ? String((locations[0] as Record<string, unknown>).path ?? "")
            : "";
        const filePath =
          locPath ||
          extractFirstString(rawInput, [
            "TargetFile",
            "target_file",
            "AbsolutePath",
            "absolute_path",
            "Path",
            "File",
            "DirectoryPath",
          ]) ||
          "";

        const toolKind = normalizeToolKind(update.kind, rawTitle);
        const titleLabel = formatAntigravityToolTitle(rawTitle);
        const target = filePath
          ? formatShortCwd(filePath)
          : command
            ? truncateCommandHeadSafe(command, 88)
            : titleLabel;

        const diff = parseDiffFromContentBlocks(update.content, filePath || target);
        const outputFromContent = parseTextFromContentBlocks(update.content);
        const rawCombined =
          typeof rawOutput?.combinedOutput === "string"
            ? sanitizeAntigravityToolOutput(rawOutput.combinedOutput)
            : typeof rawOutput?.combined_output === "string"
              ? sanitizeAntigravityToolOutput(rawOutput.combined_output)
              : typeof update.rawOutput === "string"
                ? sanitizeAntigravityToolOutput(update.rawOutput)
                : undefined;

        const exitCode =
          typeof rawOutput?.exitCode === "number"
            ? rawOutput.exitCode
            : typeof rawOutput?.exit_code === "number"
              ? rawOutput.exit_code
              : undefined;

        const toolStatusRaw = String(update.status ?? "in_progress").toLowerCase();
        const toolStatus: AntigravityToolCallItem["status"] =
          toolStatusRaw === "completed"
            ? "completed"
            : toolStatusRaw === "failed"
              ? "failed"
              : toolStatusRaw === "cancelled"
                ? "cancelled"
                : toolStatusRaw === "pending"
                  ? "pending"
                  : "in_progress";

        upsertToolCall({
          id: toolCallId,
          kind: toolKind,
          title: titleLabel,
          target,
          ...(command ? { command } : {}),
          status: toolStatus,
          durationLabel: toolStatus === "in_progress" ? "running" : "done",
          ...(diff ? { diff, additions: diff.additions, deletions: diff.deletions } : {}),
          ...(outputFromContent || rawCombined
            ? { outputPreview: (outputFromContent || rawCombined)?.slice(0, 2400) }
            : {}),
          ...(exitCode !== undefined ? { exitCode } : {}),
        });

        if (toolStatus === "in_progress" || toolStatus === "pending") {
          status = "running";
          currentAction = `${titleLabel} · ${target}`;
        }
        continue;
      }

      if (kind === "current_mode_update") {
        mode = normalizeExecutionMode(update.currentModeId ?? update.mode);
        continue;
      }

      if (kind === "config_option_update") {
        const opts = Array.isArray(update.configOptions) ? update.configOptions : [];
        for (const opt of opts) {
          if (!opt || typeof opt !== "object") continue;
          const o = opt as Record<string, unknown>;
          if ((o.id === "model" || o.category === "model") && typeof o.currentValue === "string") {
            model = o.currentValue;
            if (Array.isArray(o.options)) {
              availableModels = normalizeModelsList(o.options);
            }
          } else if (
            (o.id === "thought_level" || o.category === "thought_level") &&
            typeof o.currentValue === "string"
          ) {
            effort = normalizeEffortLevel(o.currentValue);
          } else if (
            (o.id === "mode" || o.category === "mode") &&
            typeof o.currentValue === "string"
          ) {
            mode = normalizeExecutionMode(o.currentValue);
          }
        }
        continue;
      }

      if (kind === "available_commands_update") {
        const rawCmds = Array.isArray(update.availableCommands) ? update.availableCommands : [];
        const cmds: AntigravitySlashCommand[] = [];
        for (const c of rawCmds) {
          if (!c || typeof c !== "object") continue;
          const obj = c as Record<string, unknown>;
          const name = String(obj.name ?? "").trim();
          if (!name) continue;
          const inputObj = obj.input as Record<string, unknown> | undefined;
          cmds.push({
            name,
            ...(typeof obj.description === "string" ? { description: obj.description } : {}),
            ...(typeof inputObj?.hint === "string" ? { hint: inputObj.hint } : {}),
          });
        }
        if (cmds.length > 0) availableCommands = cmds;
        continue;
      }

      if (kind === "session_info_update") {
        if (typeof update.title === "string" && update.title.trim()) title = update.title.trim();
        if (typeof update.cwd === "string" && update.cwd.trim()) cwd = update.cwd.trim();
        continue;
      }

      if (kind === "usage_update") {
        const used = typeof update.used === "number" ? update.used : usage?.contextUsedTokens ?? 0;
        const size = typeof update.size === "number" ? update.size : usage?.contextWindowSize ?? 512_000;
        usage = {
          inputTokens: usage?.inputTokens ?? 0,
          cachedReadTokens: usage?.cachedReadTokens ?? 0,
          thoughtTokens: usage?.thoughtTokens ?? 0,
          outputTokens: usage?.outputTokens ?? 0,
          totalTokens: usage?.totalTokens ?? used,
          contextUsedTokens: used,
          contextWindowSize: size,
        };
        continue;
      }

      // Unknown sessionUpdate discriminators are safely skipped (`agy` ships every ~1.4 days).
      continue;
    }

    // 2. Server -> Client Approval Request (`session/request_permission` or bridge `approval_request`)
    if (
      method === "session/request_permission" ||
      rawType === "approval_request" ||
      rawType === "permission_asked"
    ) {
      const requestId = String(body.requestId ?? body.id ?? `perm_${items.length}_${lastCursor}`);
      const toolCall = (body.toolCall ?? body) as Record<string, unknown>;
      const toolCallId = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : undefined;
      const rawTitle = formatAntigravityToolTitle(
        String(toolCall.title ?? body.title ?? body.action ?? "Action approval"),
      );
      const rawInput =
        toolCall.rawInput && typeof toolCall.rawInput === "object"
          ? (toolCall.rawInput as Record<string, unknown>)
          : undefined;
      const commandOrTarget =
        extractFirstString(rawInput, [
          "CommandLine",
          "command_line",
          "commandLine",
          "command",
          "TargetFile",
          "AbsolutePath",
          "url",
        ]) ??
        (typeof body.command === "string"
          ? body.command
          : typeof body.target === "string"
            ? body.target
            : rawTitle);

      const options = parseApprovalOptions(body.options);

      // Dual Question Synthesis: `interaction_*` OR `>= 2` allow options & `0` reject options.
      const allowCount = options.filter(
        (o) => o.kind === "allow_once" || o.kind === "allow_always",
      ).length;
      const rejectCount = options.filter(
        (o) => o.kind === "reject_once" || o.kind === "reject_always",
      ).length;

      if (
        (toolCallId && toolCallId.startsWith("interaction_")) ||
        (allowCount >= 2 && rejectCount === 0)
      ) {
        const question: AntigravityPendingQuestion = {
          requestId,
          prompt: commandOrTarget || rawTitle,
          options: options.map((o) => ({ id: o.optionId, label: o.label })),
          allowFreeform: true,
        };
        if (!pendingQuestions.some((q) => q.requestId === requestId)) {
          pendingQuestions.push(question);
          items.push({ id: `q_${requestId}`, kind: "question", question });
        }
        status = "waiting_input";
        currentAction = "Waiting for your answer";
        continue;
      }

      const meta = body._meta as Record<string, unknown> | undefined;
      const agyMeta = meta?.agy as Record<string, unknown> | undefined;
      const secMeta = agyMeta?.security as Record<string, unknown> | undefined;
      const securityWarning =
        typeof secMeta?.warning === "string"
          ? secMeta.warning
          : typeof body.securityWarning === "string"
            ? body.securityWarning
            : undefined;

      const approval: AntigravityPendingApproval = {
        requestId,
        ...(toolCallId ? { toolCallId } : {}),
        kind: extractApprovalKind(toolCall.kind ?? body.kind, rawTitle),
        title: rawTitle,
        commandOrTarget,
        ...(securityWarning ? { securityWarning } : {}),
        options,
        createdAt: ev.timestamp,
      };
      if (!pendingApprovals.some((a) => a.requestId === requestId)) {
        pendingApprovals.push(approval);
        items.push({ id: `apr_${requestId}`, kind: "approval", approval });
      }
      status = "waiting_approval";
      currentAction = `Approval needed · ${rawTitle}`;
      continue;
    }

    // 3. Server -> Client Interactive Question (`elicitation/create` or `question_request`)
    if (method === "elicitation/create" || rawType === "question_request") {
      const requestId = String(body.requestId ?? body.id ?? `q_${items.length}_${lastCursor}`);
      const prompt = String(body.message ?? body.prompt ?? body.question ?? "Antigravity has a question");
      const rawOptions = Array.isArray(body.options) ? body.options : [];
      const options: AntigravityQuestionOption[] = rawOptions
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
        .map((o, idx) => ({
          id: String(o.id ?? o.value ?? `opt_${idx}`),
          label: String(o.label ?? o.name ?? o.value ?? `Option ${idx + 1}`),
          ...(typeof o.description === "string" ? { description: o.description } : {}),
        }));
      const question: AntigravityPendingQuestion = {
        requestId,
        prompt,
        options,
        allowFreeform: body.allowFreeform !== false,
      };
      if (!pendingQuestions.some((q) => q.requestId === requestId)) {
        pendingQuestions.push(question);
        items.push({ id: `q_${requestId}`, kind: "question", question });
      }
      status = "waiting_input";
      currentAction = "Waiting for your answer";
      continue;
    }

    // 4. Normalized Bridge & Psionic Fallback Event Variants
    switch (rawType) {
      case "user":
      case "user_message": {
        const text = String(body.text ?? body.prompt ?? "");
        if (text.trim()) {
          userTurnCount += 1;
          items.push({
            id: `user_${items.length}_${lastCursor}`,
            kind: "user",
            text,
            timestamp: ev.timestamp,
            turnIndex: userTurnCount,
          });
        }
        break;
      }

      case "thought":
      case "reasoning":
      case "thought_delta": {
        appendThought(String(body.text ?? body.delta ?? ""), ev.timestamp);
        break;
      }

      case "text":
      case "text_delta":
      case "assistant_delta":
      case "assistant": {
        const text = String(body.text ?? body.delta ?? "");
        const streaming = rawType.includes("delta") || body.streaming === true;
        appendAssistantText(text, streaming, ev.timestamp);
        break;
      }

      case "tool_start":
      case "tool_update":
      case "tool_end":
      case "tool_call": {
        const id = String(body.toolCallId ?? body.id ?? `tool_${items.length}`);
        const rawTitle = String(body.title ?? body.name ?? "Tool call");
        const target = String(body.target ?? body.path ?? body.command ?? rawTitle);
        const toolStatus: AntigravityToolCallItem["status"] =
          rawType === "tool_end"
            ? body.error
              ? "failed"
              : "completed"
            : body.status === "completed"
              ? "completed"
              : body.status === "failed"
                ? "failed"
                : "in_progress";
        const diff =
          body.diff && typeof body.diff === "object"
            ? parseDiffFromContentBlocks([{ type: "diff", ...(body.diff as Record<string, unknown>) }], target)
            : undefined;
        upsertToolCall({
          id,
          kind: normalizeToolKind(body.kind, rawTitle),
          title: formatAntigravityToolTitle(rawTitle),
          target: target.includes("/") ? formatShortCwd(target) : truncateCommandHeadSafe(target, 88),
          ...(typeof body.command === "string" ? { command: body.command } : {}),
          status: toolStatus,
          durationLabel:
            typeof body.durationLabel === "string"
              ? body.durationLabel
              : toolStatus === "in_progress"
                ? "running"
                : "done",
          ...(diff ? { diff, additions: diff.additions, deletions: diff.deletions } : {}),
          ...(typeof body.output === "string"
            ? { outputPreview: sanitizeAntigravityToolOutput(body.output).slice(0, 2400) }
            : {}),
        });
        if (toolStatus === "in_progress") {
          status = "running";
          currentAction = `${formatAntigravityToolTitle(rawTitle)} · ${target}`;
        }
        break;
      }

      case "diff": {
        const path = String(body.path ?? "file");
        const diff = parseDiffFromContentBlocks(
          [{ type: "diff", ...body }],
          path,
        );
        if (diff) {
          upsertToolCall({
            id: String(body.toolCallId ?? `diff_${path}_${lastCursor}`),
            kind: "edit",
            title: "Edited file",
            target: formatShortCwd(path),
            status: "completed",
            durationLabel: "done",
            diff,
            additions: diff.additions,
            deletions: diff.deletions,
          });
        }
        break;
      }

      case "plan": {
        const steps = extractPlanSteps(body.steps ?? body.entries);
        if (steps) upsertPlan(steps);
        break;
      }

      case "approval_resolved": {
        const reqId = String(body.requestId ?? body.id ?? "");
        const decisionRaw = String(body.kind ?? body.decision ?? "allow_once");
        const decision: AntigravityPendingApproval["decision"] =
          decisionRaw === "allow_always" || decisionRaw === "allow-session"
            ? "allow_always"
            : decisionRaw === "reject_always"
              ? "reject_always"
              : decisionRaw === "reject_once" || decisionRaw === "deny"
                ? "reject_once"
                : "allow_once";
        const pIdx = pendingApprovals.findIndex((a) => a.requestId === reqId);
        if (pIdx >= 0) pendingApprovals.splice(pIdx, 1);
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (item && item.kind === "approval" && item.approval.requestId === reqId) {
            items[i] = { ...item, approval: { ...item.approval, decision } };
          }
        }
        if (pendingApprovals.length === 0 && status === "waiting_approval") {
          status = "running";
          currentAction = "Continuing…";
        }
        break;
      }

      case "question_resolved": {
        const reqId = String(body.requestId ?? body.id ?? "");
        const qIdx = pendingQuestions.findIndex((q) => q.requestId === reqId);
        if (qIdx >= 0) pendingQuestions.splice(qIdx, 1);
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (item && item.kind === "question" && item.question.requestId === reqId) {
            items[i] = {
              ...item,
              question: {
                ...item.question,
                selectedOptionId:
                  typeof body.optionId === "string" ? body.optionId : item.question.selectedOptionId,
                customAnswer:
                  typeof body.text === "string" ? body.text : item.question.customAnswer,
              },
            };
          }
        }
        if (pendingQuestions.length === 0 && status === "waiting_input") {
          status = "running";
          currentAction = "Continuing…";
        }
        break;
      }

      case "subagent_update": {
        const subStatusRaw = String(body.status ?? body.state ?? "running").toUpperCase();
        const subStatus: AntigravitySubagentState["status"] =
          subStatusRaw.includes("KILL") || subStatusRaw.includes("CANCEL")
            ? "killed"
            : subStatusRaw.includes("FAIL") || subStatusRaw.includes("ERROR")
              ? "failed"
              : subStatusRaw.includes("COMPLET") || subStatusRaw.includes("DONE")
                ? "completed"
                : "running";
        upsertSubagent({
          id: String(body.id ?? body.subagentId ?? `sub_${subagents.length}`),
          role: String(body.role ?? body.description ?? "Subagent"),
          typeName: String(body.typeName ?? body.subagent_type ?? "antigravity"),
          status: subStatus,
          currentAction:
            typeof body.currentAction === "string" ? body.currentAction : undefined,
          toolCount: typeof body.toolCount === "number" ? body.toolCount : 0,
        });
        break;
      }

      case "usage": {
        // Never double-count `thoughtTokens` inside `outputTokens`.
        const inputTokens = typeof body.inputTokens === "number" ? body.inputTokens : usage?.inputTokens ?? 0;
        const cachedReadTokens =
          typeof body.cachedReadTokens === "number"
            ? body.cachedReadTokens
            : usage?.cachedReadTokens ?? 0;
        const thoughtTokens =
          typeof body.thoughtTokens === "number"
            ? body.thoughtTokens
            : usage?.thoughtTokens ?? 0;
        const outputTokens =
          typeof body.outputTokens === "number"
            ? body.outputTokens
            : usage?.outputTokens ?? 0;
        const totalTokens =
          typeof body.totalTokens === "number"
            ? body.totalTokens
            : inputTokens + thoughtTokens + outputTokens;
        usage = {
          inputTokens,
          cachedReadTokens,
          thoughtTokens,
          outputTokens,
          totalTokens,
          contextUsedTokens:
            typeof body.contextUsedTokens === "number"
              ? body.contextUsedTokens
              : usage?.contextUsedTokens ?? totalTokens,
          contextWindowSize:
            typeof body.contextWindowSize === "number"
              ? body.contextWindowSize
              : usage?.contextWindowSize ?? 512_000,
        };
        break;
      }

      case "quota_exhausted": {
        const msg = String(body.message ?? "Antigravity quota reached for this window.");
        const resetsAtMs =
          typeof body.resetsAtMs === "number"
            ? body.resetsAtMs
            : typeof body.resetsAt === "string"
              ? Date.parse(body.resetsAt)
              : null;
        softQuotaNotice = {
          message: msg,
          resetsAtMs: resetsAtMs && Number.isFinite(resetsAtMs) ? resetsAtMs : null,
          resetsInLabel:
            typeof body.resetsInLabel === "string" ? body.resetsInLabel : null,
        };
        status = "paused";
        currentAction = null;
        break;
      }

      case "compaction": {
        compactionActive = body.active !== false && body.status !== "completed";
        currentAction = compactionActive ? "Compacting context…" : null;
        break;
      }

      case "background_hold": {
        backgroundHoldActive = body.active !== false;
        if (backgroundHoldActive) {
          currentAction = "Holding for background command…";
        }
        break;
      }

      case "config_changed": {
        if (typeof body.model === "string") model = body.model;
        if (body.effort !== undefined) effort = normalizeEffortLevel(body.effort);
        if (body.mode !== undefined) mode = normalizeExecutionMode(body.mode);
        break;
      }

      case "error":
      case "turn_error": {
        finalizeStreamingAssistant();
        const message = String(body.message ?? body.error ?? "Antigravity turn failed");
        items.push({
          id: `err_${items.length}_${lastCursor}`,
          kind: "error",
          message,
          retryable: body.retryable !== false,
          timestamp: ev.timestamp,
        });
        status = "error";
        currentAction = null;
        break;
      }

      case "turn_complete":
      case "turn_end":
      case "idle":
      case "cancelled": {
        finalizeStreamingAssistant();
        compactionActive = false;
        if (rawType === "cancelled") {
          pendingApprovals.length = 0;
          pendingQuestions.length = 0;
          backgroundHoldActive = false;
        }
        if (status !== "paused") {
          status = "idle";
        }
        currentAction = null;
        break;
      }

      default:
        break;
    }
  }

  return {
    sessionId: previous.sessionId,
    title,
    cwd,
    model,
    ...(effort ? { effort } : {}),
    mode,
    status,
    currentAction,
    items,
    pendingApprovals,
    pendingQuestions,
    subagents,
    availableModels,
    availableModes,
    availableCommands,
    usage,
    softQuotaNotice,
    compactionActive,
    backgroundHoldActive,
    lastCursor,
  };
}
