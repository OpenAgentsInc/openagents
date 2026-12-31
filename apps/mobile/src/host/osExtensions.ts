export const APP_GROUP_ID = "group.com.openagents.app";
export const SHARE_EXTENSION_BUNDLE_ID = "com.openagents.app.ShareExtension";
export const LIVE_ACTIVITY_BUNDLE_ID = "com.openagents.app.LiveActivity";
export const SHARE_DEEP_LINK = "openagents://share";
export const DEFAULT_LIVE_TURN_THROTTLE_MS = 1500;

export interface OAExtensionsNativeBridge {
  startOrUpdateLiveTurnActivity(payloadJson: string): void;
  endLiveTurnActivity(sessionId: string): void;
  consumePendingSharePayload(): string;
  updateSiriAgentSnapshot(snapshotJson: string): void;
}

let registeredBridge: OAExtensionsNativeBridge | null = null;

function isNativeBridge(candidate: unknown): candidate is OAExtensionsNativeBridge {
  if (typeof candidate !== "object" && typeof candidate !== "function") return false;
  if (candidate === null) return false;
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj.startOrUpdateLiveTurnActivity === "function" &&
    typeof obj.endLiveTurnActivity === "function" &&
    typeof obj.consumePendingSharePayload === "function" &&
    typeof obj.updateSiriAgentSnapshot === "function"
  );
}

/** Registers the Nitro `OAExtensions` native module at app startup (or a mock in tests). */
export function setOAExtensionsBridge(bridge: OAExtensionsNativeBridge | null): void {
  registeredBridge = bridge;
}

/** Resolves the active native `OAExtensions` bridge, falling back to `globalThis.__OAExtensions`. */
export function getOAExtensionsBridge(): OAExtensionsNativeBridge | null {
  if (registeredBridge) return registeredBridge;
  const globalCandidate = (globalThis as Record<string, unknown>).__OAExtensions;
  return isNativeBridge(globalCandidate) ? globalCandidate : null;
}

// ---------------------------------------------------------------------------
// Share Extension Payload Parser
// ---------------------------------------------------------------------------

export type ShareItemKind =
  | "text"
  | "url"
  | "image"
  | "file"
  | "video"
  | "audio"
  | "too-large";

export interface ShareHandoffItem {
  readonly id?: string;
  readonly shareType: ShareItemKind;
  readonly value: string;
  readonly mimeType: string;
  readonly originalName: string;
  readonly sizeBytes: number;
  readonly gpsStripped: boolean;
  readonly subject?: string;
  readonly receivedAtMs?: number;
}

export interface ShareHandoffPayload {
  readonly id: string;
  readonly createdAtMs: number;
  readonly mode: "open_now" | "send_later";
  readonly note: string;
  readonly items: ReadonlyArray<ShareHandoffItem>;
  readonly hasStrippedImages: boolean;
  readonly strippedImageCount: number;
}

const VALID_SHARE_TYPES: ReadonlySet<string> = new Set<ShareItemKind>([
  "text",
  "url",
  "image",
  "file",
  "video",
  "audio",
  "too-large",
]);

function isSafeFileUri(value: string): boolean {
  if (!value.startsWith("file://")) return false;
  if (value.includes("\0")) return false;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  const pathPart = decoded.slice("file://".length);
  const segments = pathPart.split(/[\\/]/);
  return !segments.some((seg) => seg === "..");
}

function isSafeWebUrl(value: string): boolean {
  const lower = value.toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://");
}

function parseSingleShareItem(raw: unknown): ShareHandoffItem | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const rawType = typeof record.shareType === "string" ? record.shareType.trim().toLowerCase() : "";
  if (!VALID_SHARE_TYPES.has(rawType)) return null;
  const shareType = rawType as ShareItemKind;

  const value = typeof record.value === "string" ? record.value.trim() : "";
  if (shareType === "text") {
    if (!value) return null;
  } else if (shareType === "url") {
    if (!isSafeWebUrl(value)) return null;
  } else if (shareType === "too-large") {
    // Allowed to carry empty value when oversized file was rejected by receiver.
  } else {
    if (!isSafeFileUri(value)) return null;
  }

  const mimeType =
    typeof record.mimeType === "string" && record.mimeType.trim().length > 0
      ? record.mimeType.trim()
      : shareType === "text"
        ? "text/plain"
        : shareType === "url"
          ? "text/uri-list"
          : "application/octet-stream";

  const originalName =
    typeof record.originalName === "string" ? record.originalName.trim() : "";

  const rawSize = typeof record.sizeBytes === "number" && Number.isFinite(record.sizeBytes)
    ? Math.max(0, Math.floor(record.sizeBytes))
    : 0;

  const gpsStripped =
    record.gpsStripped === true || record.exifStripped === true;

  const id = typeof record.id === "string" && record.id.trim().length > 0
    ? record.id.trim()
    : undefined;
  const subject = typeof record.subject === "string" && record.subject.trim().length > 0
    ? record.subject.trim()
    : undefined;
  const receivedAtMs =
    typeof record.receivedAtMs === "number" && Number.isFinite(record.receivedAtMs) && record.receivedAtMs > 0
      ? Math.floor(record.receivedAtMs)
      : undefined;

  return {
    ...(id ? { id } : {}),
    shareType,
    value,
    mimeType,
    originalName,
    sizeBytes: rawSize,
    gpsStripped,
    ...(subject ? { subject } : {}),
    ...(receivedAtMs !== undefined ? { receivedAtMs } : {}),
  };
}

function isBatchObject(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).items));
}

/**
 * Parses staged JSON written by the iOS Share Extension (`ShareViewController.swift`) or
 * Android Share Receiver (`OAShareReceiverActivity.kt`).
 *
 * Accepts:
 * - Single batch object `{ id, createdAtMs, mode, note, items: [...] }`
 * - Array of queued batch objects `[{ id, items: [...] }, ...]`
 * - Flat array of share items `[{ shareType, value, ... }]`
 */
export function parseShareHandoffPayload(rawJson: string): ShareHandoffPayload | null {
  const trimmed = rawJson.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  let id = "share-batch";
  let createdAtMs = 0;
  let mode: "open_now" | "send_later" = "open_now";
  const notes: Array<string> = [];
  const rawItems: Array<unknown> = [];

  if (isBatchObject(parsed)) {
    if (typeof parsed.id === "string" && parsed.id.trim()) id = parsed.id.trim();
    if (typeof parsed.createdAtMs === "number" && Number.isFinite(parsed.createdAtMs)) {
      createdAtMs = Math.max(0, Math.floor(parsed.createdAtMs));
    }
    if (parsed.mode === "send_later") mode = "send_later";
    if (typeof parsed.note === "string" && parsed.note.trim()) notes.push(parsed.note.trim());
    rawItems.push(...(parsed.items as Array<unknown>));
  } else if (Array.isArray(parsed)) {
    if (parsed.length === 0) return null;
    if (parsed.every(isBatchObject)) {
      for (const batch of parsed) {
        if (typeof batch.id === "string" && batch.id.trim()) id = batch.id.trim();
        if (typeof batch.createdAtMs === "number" && Number.isFinite(batch.createdAtMs)) {
          createdAtMs = Math.max(createdAtMs, Math.floor(batch.createdAtMs));
        }
        if (batch.mode === "send_later") mode = "send_later";
        if (typeof batch.note === "string" && batch.note.trim()) notes.push(batch.note.trim());
        rawItems.push(...(batch.items as Array<unknown>));
      }
    } else {
      rawItems.push(...parsed);
    }
  } else {
    return null;
  }

  const items: Array<ShareHandoffItem> = [];
  for (const rawItem of rawItems) {
    const item = parseSingleShareItem(rawItem);
    if (item) items.push(item);
  }

  const note = notes.join("\n").trim();
  if (items.length === 0 && !note) return null;

  const strippedImageCount = items.filter((item) => item.shareType === "image" && item.gpsStripped).length;
  return {
    id,
    createdAtMs,
    mode,
    note,
    items,
    hasStrippedImages: strippedImageCount > 0,
    strippedImageCount,
  };
}

/** Builds a clean initial composer prompt draft from a parsed Share Extension payload. */
export function buildSharePromptDraft(payload: ShareHandoffPayload): string {
  const parts: Array<string> = [];
  const seenText = new Set<string>();

  if (payload.note) {
    parts.push(payload.note);
    seenText.add(payload.note);
  }

  for (const item of payload.items) {
    if (item.shareType === "text" || item.shareType === "url") {
      if (!seenText.has(item.value)) {
        parts.push(item.value);
        seenText.add(item.value);
      }
    }
  }

  return parts.join("\n\n").trim();
}

/** Consumes and parses any pending share payload from the native bridge. */
export function consumePendingShareHandoff(
  bridge?: OAExtensionsNativeBridge | null,
): ShareHandoffPayload | null {
  const resolved = bridge === undefined ? getOAExtensionsBridge() : bridge;
  if (!resolved) return null;
  const raw = resolved.consumePendingSharePayload();
  return parseShareHandoffPayload(raw);
}

// ---------------------------------------------------------------------------
// Live Activity / Android 16 Promoted Live Update Throttled Updater
// ---------------------------------------------------------------------------

export type LiveTurnPhase = "running" | "approval_needed" | "settled" | "error";

export interface LiveTurnProgressInput {
  readonly sessionId: string;
  readonly agentName: string;
  readonly hostName?: string;
  readonly title: string;
  readonly phase: LiveTurnPhase;
  readonly toolStep: string;
  readonly progress?: number;
  readonly pendingApprovals?: number;
  readonly startedAtMs: number;
  readonly updatedAtMs?: number;
}

export interface LiveTurnSyncOptions {
  readonly bridge?: OAExtensionsNativeBridge | null;
  readonly throttleMs?: number;
  readonly nowMs?: number;
  readonly force?: boolean;
}

export type LiveTurnSyncReason =
  | "started"
  | "phase_change"
  | "approval_change"
  | "interval"
  | "forced"
  | "throttled"
  | "deduplicated"
  | "no_bridge"
  | "invalid";

export interface LiveTurnSyncResult {
  readonly sent: boolean;
  readonly reason: LiveTurnSyncReason;
  readonly payloadJson?: string;
}

interface LiveTurnSessionRecord {
  lastSentAtMs: number;
  lastDigest: string;
  lastPhase: LiveTurnPhase;
  lastPendingApprovals: number;
}

interface NormalizedLiveTurnPayload {
  readonly sessionId: string;
  readonly agentName: string;
  readonly hostName: string;
  readonly title: string;
  readonly phase: LiveTurnPhase;
  readonly toolStep: string;
  readonly progress: number;
  readonly pendingApprovals: number;
  readonly startedAtMs: number;
  readonly updatedAtMs: number;
}

function normalizeLiveTurnPayload(
  input: LiveTurnProgressInput,
  nowMs: number,
): NormalizedLiveTurnPayload | null {
  const sessionId = input.sessionId.trim();
  if (!sessionId) return null;

  const pendingApprovals =
    typeof input.pendingApprovals === "number" && Number.isFinite(input.pendingApprovals)
      ? Math.max(0, Math.floor(input.pendingApprovals))
      : 0;

  const effectivePhase: LiveTurnPhase =
    pendingApprovals > 0 && input.phase === "running" ? "approval_needed" : input.phase;

  const rawProgress =
    typeof input.progress === "number" && Number.isFinite(input.progress)
      ? Math.max(0, Math.min(1, input.progress))
      : effectivePhase === "settled"
        ? 1
        : 0;

  const startedAtMs =
    Number.isFinite(input.startedAtMs) && input.startedAtMs > 0
      ? Math.floor(input.startedAtMs)
      : nowMs;
  const updatedAtMs =
    typeof input.updatedAtMs === "number" && Number.isFinite(input.updatedAtMs) && input.updatedAtMs > 0
      ? Math.floor(input.updatedAtMs)
      : nowMs;

  return {
    sessionId,
    agentName: input.agentName.trim() || "OpenAgents",
    hostName: (input.hostName ?? "").trim(),
    title: input.title.trim() || "Agent Turn",
    phase: effectivePhase,
    toolStep: input.toolStep.trim() || "Working...",
    progress: rawProgress,
    pendingApprovals,
    startedAtMs,
    updatedAtMs,
  };
}

function liveTurnSemanticDigest(payload: NormalizedLiveTurnPayload): string {
  return JSON.stringify([
    payload.sessionId,
    payload.agentName,
    payload.hostName,
    payload.title,
    payload.phase,
    payload.toolStep,
    Math.round(payload.progress * 100),
    payload.pendingApprovals,
  ]);
}

/**
 * Throttles live turn progress updates so rapid SSE tool deltas never overwhelm iOS
 * ActivityKit or Android 16 Promoted Live Update rate limits, while immediately
 * pushing phase changes (`approval_needed`, `settled`, `error`) and approval count shifts.
 */
export class LiveTurnActivityController {
  readonly #records = new Map<string, LiveTurnSessionRecord>();
  readonly #defaultThrottleMs: number;

  constructor(defaultThrottleMs: number = DEFAULT_LIVE_TURN_THROTTLE_MS) {
    this.#defaultThrottleMs = Math.max(0, defaultThrottleMs);
  }

  sync(input: LiveTurnProgressInput, options: LiveTurnSyncOptions = {}): LiveTurnSyncResult {
    const nowMs = options.nowMs ?? Date.now();
    const normalized = normalizeLiveTurnPayload(input, nowMs);
    if (!normalized) {
      return { sent: false, reason: "invalid" };
    }

    const bridge = options.bridge === undefined ? getOAExtensionsBridge() : options.bridge;
    if (!bridge) {
      return { sent: false, reason: "no_bridge" };
    }

    const throttleMs = Math.max(0, options.throttleMs ?? this.#defaultThrottleMs);
    const digest = liveTurnSemanticDigest(normalized);
    const prev = this.#records.get(normalized.sessionId);

    let reason: LiveTurnSyncReason;
    if (!prev) {
      reason = "started";
    } else if (options.force) {
      reason = "forced";
    } else if (prev.lastPhase !== normalized.phase) {
      reason = "phase_change";
    } else if (prev.lastPendingApprovals !== normalized.pendingApprovals) {
      reason = "approval_change";
    } else if (prev.lastDigest === digest) {
      return { sent: false, reason: "deduplicated" };
    } else if (nowMs - prev.lastSentAtMs < throttleMs) {
      return { sent: false, reason: "throttled" };
    } else {
      reason = "interval";
    }

    const payloadJson = JSON.stringify(normalized);
    bridge.startOrUpdateLiveTurnActivity(payloadJson);

    this.#records.set(normalized.sessionId, {
      lastSentAtMs: nowMs,
      lastDigest: digest,
      lastPhase: normalized.phase,
      lastPendingApprovals: normalized.pendingApprovals,
    });

    return { sent: true, reason, payloadJson };
  }

  end(sessionId: string, bridge?: OAExtensionsNativeBridge | null): void {
    const trimmed = sessionId.trim();
    if (!trimmed) {
      this.#records.clear();
    } else {
      this.#records.delete(trimmed);
    }
    const resolved = bridge === undefined ? getOAExtensionsBridge() : bridge;
    resolved?.endLiveTurnActivity(trimmed);
  }

  reset(): void {
    this.#records.clear();
  }
}

const defaultLiveTurnController = new LiveTurnActivityController();

export function syncLiveTurnProgress(
  input: LiveTurnProgressInput,
  options: LiveTurnSyncOptions = {},
): LiveTurnSyncResult {
  return defaultLiveTurnController.sync(input, options);
}

export function endLiveTurnProgress(
  sessionId: string,
  bridge?: OAExtensionsNativeBridge | null,
): void {
  defaultLiveTurnController.end(sessionId, bridge);
}

export function resetLiveTurnProgressState(): void {
  defaultLiveTurnController.reset();
}

// ---------------------------------------------------------------------------
// Siri & CoreSpotlight Snapshot Publisher
// ---------------------------------------------------------------------------

export interface SiriSessionInput {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly agentName?: string;
  readonly hostName?: string;
  readonly model?: string;
  readonly summary?: string;
  readonly updatedAt?: string;
  readonly updatedAtMs?: number;
  readonly archived?: boolean;
  readonly isPinned?: boolean;
  readonly pendingApprovals?: number;
  readonly hasForegroundTask?: boolean;
  readonly runningTaskCount?: number;
}

export type SiriAgentStatus = "running" | "waiting" | "settled" | "error";

export interface SiriAgentSnapshotItem {
  readonly id: string;
  readonly kind: "agent" | "thread";
  readonly title: string;
  readonly agentName: string;
  readonly hostName: string;
  readonly status: SiriAgentStatus;
  readonly summary: string;
  readonly isPinned: boolean;
  readonly updatedAtMs: number;
}

export interface SiriAgentSnapshot {
  readonly updatedAtMs: number;
  readonly activeCount: number;
  readonly waitingCount: number;
  readonly settledCount: number;
  readonly topWaitingTitle: string | null;
  readonly pinnedAgents: ReadonlyArray<SiriAgentSnapshotItem>;
  readonly recentThreads: ReadonlyArray<SiriAgentSnapshotItem>;
}

export interface PublishSiriSnapshotOptions {
  readonly bridge?: OAExtensionsNativeBridge | null;
  readonly defaultHostName?: string;
  readonly defaultAgentName?: string;
  readonly pinnedIds?: ReadonlySet<string>;
  readonly maxPinned?: number;
  readonly maxRecent?: number;
  readonly nowMs?: number;
  readonly force?: boolean;
}

export interface PublishSiriSnapshotResult {
  readonly published: boolean;
  readonly snapshot: SiriAgentSnapshot;
  readonly json: string;
}

function classifySiriStatus(session: SiriSessionInput): SiriAgentStatus {
  if ((session.pendingApprovals ?? 0) > 0) return "waiting";
  const normalized = session.status.trim().toLowerCase();
  if (
    normalized === "waiting" ||
    normalized === "needs_input" ||
    normalized === "approval" ||
    normalized === "approval_needed" ||
    normalized === "blocked"
  ) {
    return "waiting";
  }
  if (normalized === "error" || normalized === "failed") {
    return "error";
  }
  if (
    session.hasForegroundTask === true ||
    (session.runningTaskCount ?? 0) > 0 ||
    normalized === "running" ||
    normalized === "active" ||
    normalized === "streaming" ||
    normalized === "in_progress"
  ) {
    return "running";
  }
  return "settled";
}

function resolveUpdatedAtMs(session: SiriSessionInput): number {
  if (typeof session.updatedAtMs === "number" && Number.isFinite(session.updatedAtMs)) {
    return Math.max(0, Math.floor(session.updatedAtMs));
  }
  if (typeof session.updatedAt === "string" && session.updatedAt.trim()) {
    const parsed = Date.parse(session.updatedAt);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return 0;
}

function statusSortRank(status: SiriAgentStatus): number {
  switch (status) {
    case "waiting":
      return 0;
    case "running":
      return 1;
    case "error":
      return 2;
    case "settled":
      return 3;
  }
}

export function buildSiriAgentSnapshot(
  sessions: ReadonlyArray<SiriSessionInput>,
  options: Omit<PublishSiriSnapshotOptions, "bridge" | "force"> = {},
): SiriAgentSnapshot {
  const nowMs = options.nowMs ?? Date.now();
  const maxPinned = Math.max(1, options.maxPinned ?? 8);
  const maxRecent = Math.max(1, options.maxRecent ?? 16);
  const defaultHostName = (options.defaultHostName ?? "").trim();
  const defaultAgentName = (options.defaultAgentName ?? "OpenAgents").trim() || "OpenAgents";

  let activeCount = 0;
  let waitingCount = 0;
  let settledCount = 0;
  let topWaitingTitle: string | null = null;
  let topWaitingUpdatedAtMs = -1;

  const pinnedAgents: Array<SiriAgentSnapshotItem> = [];
  const recentThreads: Array<SiriAgentSnapshotItem> = [];

  for (const session of sessions) {
    if (session.archived) continue;
    const id = session.id.trim();
    if (!id) continue;

    const status = classifySiriStatus(session);
    const updatedAtMs = resolveUpdatedAtMs(session);
    const title = session.title.trim() || "Untitled Thread";
    const isPinned = Boolean(session.isPinned || options.pinnedIds?.has(id));

    if (status === "waiting") {
      waitingCount += 1;
      if (updatedAtMs >= topWaitingUpdatedAtMs) {
        topWaitingUpdatedAtMs = updatedAtMs;
        topWaitingTitle = title;
      }
    } else if (status === "running") {
      activeCount += 1;
    } else {
      settledCount += 1;
    }

    const item: SiriAgentSnapshotItem = {
      id,
      kind: isPinned ? "agent" : "thread",
      title,
      agentName: (session.agentName ?? session.model ?? defaultAgentName).trim() || defaultAgentName,
      hostName: (session.hostName ?? defaultHostName).trim(),
      status,
      summary: (session.summary ?? "").trim(),
      isPinned,
      updatedAtMs,
    };

    if (isPinned) {
      pinnedAgents.push(item);
    } else {
      recentThreads.push(item);
    }
  }

  const compareItems = (a: SiriAgentSnapshotItem, b: SiriAgentSnapshotItem): number => {
    const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
    return a.id.localeCompare(b.id);
  };

  pinnedAgents.sort(compareItems);
  recentThreads.sort(compareItems);

  return {
    updatedAtMs: nowMs,
    activeCount,
    waitingCount,
    settledCount,
    topWaitingTitle,
    pinnedAgents: pinnedAgents.slice(0, maxPinned),
    recentThreads: recentThreads.slice(0, maxRecent),
  };
}

let lastPublishedSiriDigest: string | null = null;

export function resetSiriSnapshotState(): void {
  lastPublishedSiriDigest = null;
}

/**
 * Publishes a deduplicated compact snapshot of pinned agents and recent threads to the
 * shared App Group container (`group.com.openagents.app`) for Siri `CheckAgentsIntent`,
 * `OpenAgentsWidgets`, and CoreSpotlight `IndexedEntity` indexing.
 */
export function publishSiriSnapshot(
  sessions: ReadonlyArray<SiriSessionInput>,
  options: PublishSiriSnapshotOptions = {},
): PublishSiriSnapshotResult {
  const snapshot = buildSiriAgentSnapshot(sessions, options);
  const json = JSON.stringify(snapshot);

  const semanticDigest = JSON.stringify({
    activeCount: snapshot.activeCount,
    waitingCount: snapshot.waitingCount,
    settledCount: snapshot.settledCount,
    topWaitingTitle: snapshot.topWaitingTitle,
    pinnedAgents: snapshot.pinnedAgents,
    recentThreads: snapshot.recentThreads,
  });

  const bridge = options.bridge === undefined ? getOAExtensionsBridge() : options.bridge;
  if (!bridge) {
    return { published: false, snapshot, json };
  }

  if (!options.force && lastPublishedSiriDigest === semanticDigest) {
    return { published: false, snapshot, json };
  }

  bridge.updateSiriAgentSnapshot(json);
  lastPublishedSiriDigest = semanticDigest;
  return { published: true, snapshot, json };
}
