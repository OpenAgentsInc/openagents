import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import {
  buildOpenAgentsApiUrl,
  resolveOpenAgentsOrigin,
  type CloudAccountSession,
  type OnboardingRole,
} from "./cloudAccount.ts";
import type {
  PairedHostRecord,
  PromptImageAttachment,
  RemoteSessionSummary,
} from "./hostClient.ts";
import { parseRawSseEvents, type RawSseSessionEvent } from "./transcriptParser.ts";

export interface PairedHostExecutionTarget {
  readonly kind: "paired_host";
  readonly host: PairedHostRecord;
}

export interface CloudAgentExecutionTarget {
  readonly kind: "cloud_agent";
  readonly accessToken: string;
  readonly apiOrigin?: string;
}

export type ExecutionTarget = PairedHostExecutionTarget | CloudAgentExecutionTarget;

export function isCloudAgentTarget(target: ExecutionTarget): target is CloudAgentExecutionTarget {
  return target.kind === "cloud_agent";
}

export function isPairedHostTarget(target: ExecutionTarget): target is PairedHostExecutionTarget {
  return target.kind === "paired_host";
}

export function createCloudAgentTarget(
  accessToken: string,
  apiOrigin?: string,
): CloudAgentExecutionTarget {
  const cleanToken = accessToken.trim();
  if (!cleanToken) {
    throw new Error("Cloud agent execution target requires an OpenAgents access token.");
  }
  const verifiedOrigin = resolveOpenAgentsOrigin(apiOrigin);
  return {
    kind: "cloud_agent",
    accessToken: cleanToken,
    apiOrigin: verifiedOrigin,
  };
}

export type CloudAgentStatus = "running" | "sleeping" | "starting" | "stopped" | "error";

export interface CloudAgentSession {
  readonly id: string;
  readonly title: string;
  readonly status: CloudAgentStatus | string;
  readonly model: string;
  readonly role?: OnboardingRole;
  readonly cwd?: string;
  readonly turns: number;
  readonly updatedAt: string;
  readonly createdAt?: string;
  readonly containerState?: "awake" | "sleeping" | "provisioning";
  readonly handedOffFromHostId?: string;
  readonly handedOffFromSessionId?: string;
}

export interface CreateCloudAgentSessionOptions {
  readonly title?: string;
  readonly model?: string;
  readonly role?: OnboardingRole;
  readonly initialPrompt?: string;
  readonly connectorIds?: ReadonlyArray<string>;
  readonly handoff?: {
    readonly sourceHostId: string;
    readonly sourceHostName: string;
    readonly sourceSessionId: string;
    readonly cwd?: string;
    readonly summary: string;
    readonly recentMessages?: ReadonlyArray<HandoffMessageSummary>;
  };
}

export interface HandoffMessageSummary {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
}

export interface ContinueInCloudContext {
  readonly recentMessages: ReadonlyArray<HandoffMessageSummary>;
  readonly hostId?: string;
  readonly hostName?: string;
  readonly failureStatus?: number;
  readonly failureReason?: string;
  readonly pendingPrompt?: string;
}

/**
 * Determines whether a paired host error represents an offline / 503 state where
 * 1-tap "Continue in Cloud" can be offered (strictly opt-in).
 */
export function isOfflineHostError(statusOrError: number | string | null | undefined): boolean {
  if (typeof statusOrError === "number") {
    return statusOrError === 503 || statusOrError === 502 || statusOrError === 504;
  }
  if (typeof statusOrError === "string") {
    const lower = statusOrError.toLowerCase();
    return (
      lower.includes("503") ||
      lower.includes("502") ||
      lower.includes("504") ||
      lower.includes("offline") ||
      lower.includes("unreachable") ||
      lower.includes("timeout") ||
      lower.includes("timed out") ||
      lower.includes("could not reach") ||
      lower.includes("econnrefused")
    );
  }
  return false;
}

/**
 * "Continue in Cloud" is strictly opt-in: only available when an OpenAgents cloud account
 * is logged in and not pinned to local-only mode.
 */
export function canOfferContinueInCloud(account: CloudAccountSession | null): boolean {
  return Boolean(account && account.accessToken.trim().length > 0 && !account.localOnlyMode);
}

async function fetchCloudJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly data: T | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Cloud agent request timed out")), timeoutMs);
  });
  try {
    const res = await Promise.race([resolveRuntimeFetch()(url, init), timeoutPromise]);
    let data: T | null = null;
    try {
      const text = await res.text();
      if (text.trim().length > 0) {
        data = JSON.parse(text) as T;
      }
    } catch {
      data = null;
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCloudText(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly text: string; readonly contentType: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Cloud agent transcript request timed out")), timeoutMs);
  });
  try {
    const res = await Promise.race([resolveRuntimeFetch()(url, init), timeoutPromise]);
    const text = await res.text();
    const contentType = res.headers?.get("content-type") ?? "";
    return { status: res.status, text, contentType };
  } finally {
    clearTimeout(timer);
  }
}

function cloudHeaders(
  target: CloudAgentExecutionTarget,
  extra?: Record<string, string>,
): Record<string, string> {
  const token = target.accessToken.trim();
  if (!token) {
    throw new Error("Cloud agent access token is missing.");
  }
  return {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

function normalizeCloudSession(raw: Partial<CloudAgentSession>): CloudAgentSession | null {
  if (!raw || typeof raw.id !== "string" || raw.id.trim().length === 0) {
    return null;
  }
  return {
    id: raw.id.trim(),
    title: typeof raw.title === "string" && raw.title.trim().length > 0 ? raw.title.trim() : "Cloud Agent",
    status: typeof raw.status === "string" && raw.status.trim().length > 0 ? raw.status.trim() : "sleeping",
    model: typeof raw.model === "string" && raw.model.trim().length > 0 ? raw.model.trim() : "psionic/zeratul",
    role: raw.role,
    cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
    turns: typeof raw.turns === "number" && Number.isFinite(raw.turns) ? raw.turns : 0,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    containerState: raw.containerState,
    handedOffFromHostId: raw.handedOffFromHostId,
    handedOffFromSessionId: raw.handedOffFromSessionId,
  };
}

/**
 * Lists scale-to-zero Cloud Agent sessions from `GET https://openagents.com/api/v1/cloud-agents`.
 * Passing `background: true` sets `x-psionic-background: 1` so sleeping containers are not woken.
 */
export async function listCloudAgentSessions(
  target: CloudAgentExecutionTarget,
  options?: { readonly background?: boolean; readonly limit?: number; readonly timeoutMs?: number },
): Promise<{
  readonly ok: boolean;
  readonly sessions: ReadonlyArray<CloudAgentSession>;
  readonly status?: number;
  readonly error?: string;
}> {
  const query = options?.limit ? `?limit=${Math.max(1, Math.floor(options.limit))}` : "";
  const url = buildOpenAgentsApiUrl(`/api/v1/cloud-agents${query}`, target.apiOrigin);
  try {
    const headers = cloudHeaders(target, {
      "Cache-Control": "no-store",
      ...(options?.background ? { "x-psionic-background": "1" } : {}),
    });
    const { status, data } = await fetchCloudJson<{
      readonly sessions?: ReadonlyArray<Partial<CloudAgentSession>>;
      readonly agents?: ReadonlyArray<Partial<CloudAgentSession>>;
      readonly error?: string;
      readonly message?: string;
    }>(url, { method: "GET", headers }, options?.timeoutMs ?? 8000);

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        sessions: [],
        status,
        error: data?.message ?? data?.error ?? `Cloud agents list failed (HTTP ${status})`,
      };
    }

    const rawList = Array.isArray(data?.sessions)
      ? data.sessions
      : Array.isArray(data?.agents)
        ? data.agents
        : [];
    const sessions = rawList
      .map(normalizeCloudSession)
      .filter((s): s is CloudAgentSession => s !== null)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));

    return { ok: true, sessions, status };
  } catch (err) {
    return {
      ok: false,
      sessions: [],
      error: err instanceof Error ? err.message : "Failed to list cloud agent sessions.",
    };
  }
}

/**
 * Creates a new scale-to-zero Cloud Agent session via `POST https://openagents.com/api/v1/cloud-agents`.
 */
export async function createCloudAgentSession(
  target: CloudAgentExecutionTarget,
  opts: CreateCloudAgentSessionOptions = {},
  timeoutMs = 10000,
): Promise<{
  readonly ok: boolean;
  readonly session?: CloudAgentSession;
  readonly status?: number;
  readonly error?: string;
}> {
  const url = buildOpenAgentsApiUrl("/api/v1/cloud-agents", target.apiOrigin);
  try {
    const headers = cloudHeaders(target, { "Content-Type": "application/json" });
    const { status, data } = await fetchCloudJson<{
      readonly session?: Partial<CloudAgentSession>;
      readonly agent?: Partial<CloudAgentSession>;
      readonly id?: string;
      readonly title?: string;
      readonly status?: string;
      readonly model?: string;
      readonly turns?: number;
      readonly updatedAt?: string;
      readonly error?: string;
      readonly message?: string;
    }>(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...(opts.title ? { title: opts.title } : {}),
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.role ? { role: opts.role } : {}),
          ...(opts.initialPrompt ? { initialPrompt: opts.initialPrompt } : {}),
          ...(opts.connectorIds && opts.connectorIds.length > 0
            ? { connectorIds: opts.connectorIds }
            : {}),
          ...(opts.handoff ? { handoff: opts.handoff } : {}),
        }),
      },
      timeoutMs,
    );

    if (status < 200 || status >= 300 || !data) {
      return {
        ok: false,
        status,
        error: data?.message ?? data?.error ?? `Cloud agent creation failed (HTTP ${status})`,
      };
    }

    const session = normalizeCloudSession(data.session ?? data.agent ?? data);
    if (!session) {
      return { ok: false, status, error: "Cloud agent creation response missing session id." };
    }
    return { ok: true, session, status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to create cloud agent session.",
    };
  }
}

/**
 * Sends a prompt (with optional image attachments) to a Cloud Agent session via
 * `POST https://openagents.com/api/v1/cloud-agents/:id/prompt`.
 */
export async function sendCloudAgentPrompt(
  target: CloudAgentExecutionTarget,
  sessionId: string,
  prompt: string,
  images?: ReadonlyArray<PromptImageAttachment>,
  timeoutMs = 15000,
): Promise<{
  readonly ok: boolean;
  readonly turnNumber?: number;
  readonly startSeq?: number;
  readonly status?: number;
  readonly error?: string;
}> {
  const cleanSessionId = sessionId.trim();
  const cleanPrompt = prompt.trim();
  if (!cleanSessionId || !cleanPrompt) {
    return { ok: false, error: "Session ID and prompt text are required." };
  }
  const url = buildOpenAgentsApiUrl(
    `/api/v1/cloud-agents/${encodeURIComponent(cleanSessionId)}/prompt`,
    target.apiOrigin,
  );
  try {
    const headers = cloudHeaders(target, { "Content-Type": "application/json" });
    const { status, data } = await fetchCloudJson<{
      readonly turnNumber?: number;
      readonly startSeq?: number;
      readonly error?: string;
      readonly message?: string;
    }>(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          prompt: cleanPrompt,
          ...(images && images.length > 0
            ? {
                images: images.map((img) => ({
                  name: img.name,
                  mimeType: img.mimeType,
                  dataBase64: img.dataBase64,
                })),
              }
            : {}),
        }),
      },
      timeoutMs,
    );

    if (status >= 200 && status < 300) {
      return {
        ok: true,
        turnNumber: data?.turnNumber,
        startSeq: data?.startSeq,
        status,
      };
    }
    return {
      ok: false,
      status,
      error: data?.message ?? data?.error ?? `Cloud prompt rejected (HTTP ${status})`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not send prompt to cloud agent.",
    };
  }
}

/**
 * Fetches transcript SSE or JSON events for a Cloud Agent session from
 * `GET https://openagents.com/api/v1/cloud-agents/:id/log`.
 */
export async function fetchCloudAgentTranscript(
  target: CloudAgentExecutionTarget,
  sessionId: string,
  afterSeq = 0,
  options?: { readonly background?: boolean; readonly timeoutMs?: number },
): Promise<{
  readonly ok: boolean;
  readonly events: ReadonlyArray<RawSseSessionEvent>;
  readonly status?: number;
  readonly error?: string;
}> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return { ok: false, events: [], error: "Session ID is required." };
  }
  const query = afterSeq > 0 ? `?after=${Math.floor(afterSeq)}` : "";
  const url = buildOpenAgentsApiUrl(
    `/api/v1/cloud-agents/${encodeURIComponent(cleanSessionId)}/log${query}`,
    target.apiOrigin,
  );
  try {
    const headers = cloudHeaders(target, {
      Accept: "text/event-stream, application/json",
      "Cache-Control": "no-store",
      ...(options?.background ? { "x-psionic-background": "1" } : {}),
    });
    const { status, text, contentType } = await fetchCloudText(
      url,
      { method: "GET", headers },
      options?.timeoutMs ?? 10000,
    );

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        events: [],
        status,
        error: `Cloud transcript returned HTTP ${status}`,
      };
    }

    const trimmed = text.trim();
    if (!trimmed) {
      return { ok: true, events: [], status };
    }
    if (contentType.includes("application/json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const events = Array.isArray(parsed)
          ? (parsed as ReadonlyArray<RawSseSessionEvent>)
          : parsed &&
              typeof parsed === "object" &&
              "events" in parsed &&
              Array.isArray((parsed as { readonly events?: unknown }).events)
            ? ((parsed as { readonly events: ReadonlyArray<RawSseSessionEvent> }).events)
            : [];
        return { ok: true, events, status };
      } catch {
        // Fallback to SSE parser below.
      }
    }
    return { ok: true, events: parseRawSseEvents(text), status };
  } catch (err) {
    return {
      ok: false,
      events: [],
      error: err instanceof Error ? err.message : "Failed to fetch cloud agent transcript.",
    };
  }
}

const MAX_HANDOFF_MESSAGES = 10;
const MAX_HANDOFF_MESSAGE_CHARS = 800;

function buildHandoffSummary(
  localSession: RemoteSessionSummary,
  recentContext: ContinueInCloudContext,
): { readonly summary: string; readonly boundedMessages: ReadonlyArray<HandoffMessageSummary> } {
  const boundedMessages = recentContext.recentMessages
    .slice(-MAX_HANDOFF_MESSAGES)
    .map((m) => ({
      role: m.role,
      text:
        m.text.length > MAX_HANDOFF_MESSAGE_CHARS
          ? `${m.text.slice(0, MAX_HANDOFF_MESSAGE_CHARS)}...`
          : m.text,
    }));

  const hostLabel = recentContext.hostName ?? "paired computer";
  const reasonNote = recentContext.failureStatus
    ? `HTTP ${recentContext.failureStatus}`
    : (recentContext.failureReason ?? "offline");

  const lines = [
    `Continued in OpenAgents Cloud from ${hostLabel} (${reasonNote}).`,
    `Original session: "${localSession.title}" (${localSession.id})`,
    ...(localSession.cwd ? [`Workspace path: ${localSession.cwd}`] : []),
    `Recent turns carried over: ${boundedMessages.length}`,
  ];
  return { summary: lines.join("\n"), boundedMessages };
}

/**
 * Implements 1-tap "Continue in Cloud" when a paired computer returns 503/offline.
 * Strictly opt-in: requires an authenticated CloudAgentExecutionTarget.
 * Creates a Cloud Agent session hydrated with bounded recent context and optionally
 * dispatches the user's pending prompt immediately.
 */
export async function continueSessionInCloud(
  target: CloudAgentExecutionTarget,
  localSession: RemoteSessionSummary,
  recentContext: ContinueInCloudContext,
): Promise<{
  readonly ok: boolean;
  readonly session?: CloudAgentSession;
  readonly handoffPromptSent: boolean;
  readonly status?: number;
  readonly error?: string;
}> {
  if (!target.accessToken.trim()) {
    return {
      ok: false,
      handoffPromptSent: false,
      error: "Log in to your OpenAgents account to continue this session in Cloud.",
    };
  }

  const { summary, boundedMessages } = buildHandoffSummary(localSession, recentContext);
  const title = localSession.title.trim()
    ? `${localSession.title.trim()} (Cloud)`
    : "Continued in Cloud";

  const created = await createCloudAgentSession(target, {
    title,
    model: localSession.model,
    handoff: {
      sourceHostId: recentContext.hostId ?? "paired-host",
      sourceHostName: recentContext.hostName ?? "Paired Computer",
      sourceSessionId: localSession.id,
      cwd: localSession.cwd,
      summary,
      recentMessages: boundedMessages,
    },
  });

  if (!created.ok || !created.session) {
    return {
      ok: false,
      handoffPromptSent: false,
      status: created.status,
      error: created.error ?? "Failed to create cloud handoff session.",
    };
  }

  const pending = recentContext.pendingPrompt?.trim();
  if (pending && pending.length > 0) {
    const promptRes = await sendCloudAgentPrompt(target, created.session.id, pending);
    return {
      ok: promptRes.ok,
      session: created.session,
      handoffPromptSent: promptRes.ok,
      status: promptRes.status ?? created.status,
      error: promptRes.ok ? undefined : promptRes.error,
    };
  }

  return {
    ok: true,
    session: created.session,
    handoffPromptSent: false,
    status: created.status,
  };
}
