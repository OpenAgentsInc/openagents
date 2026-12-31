import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import { redactSecrets } from "@openagentsinc/shared/app";
import { normalizeHostBaseUrl } from "./shared.ts";

export const PUSH_FAIL_CLOSED_TITLE = "Agent update";
export const PUSH_FAIL_CLOSED_BODY = "Open OpenAgents to view update";
export const PUSH_CATEGORY_APPROVAL_REQUIRED = "APPROVAL_REQUIRED";
export const PUSH_CATEGORY_AGENT_UPDATE = "AGENT_UPDATE";
export const PUSH_ACTION_APPROVE = "APPROVE_ACTION";
export const PUSH_ACTION_DENY = "DENY_ACTION";
export const PUSH_HKDF_INFO_V2 = "Psionic mobile notifications v2";
export const PUSH_REGISTRATION_STORAGE_KEY = "openagents.push_registration.v1";
export const PUSH_REGISTER_TIMEOUT_MS = 10_000;

const PUSH_MAX_ENVELOPE_JSON_BYTES = 65_536;
const PUSH_MAX_STORAGE_JSON_BYTES = 262_144;
const PUSH_MAX_ENVELOPE_NESTING_DEPTH = 8;
const PUSH_MAX_ENVELOPE_ARRAY_LENGTH = 128;
const PUSH_MAX_ERROR_LENGTH = 500;
const FORBIDDEN_STORAGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type PushPermissionStatus =
  | "not_determined"
  | "denied"
  | "authorized"
  | "provisional"
  | "ephemeral";

export type PushPlatformKind = "apns" | "fcm";

/**
 * Native bridge interface matching the `OAPush` Nitrogen HybridObject (`Modules/OAPush`).
 */
export interface OAPushNativeBridge {
  getDevicePublicKeyBase64(): string;
  getPermissionStatus(): Promise<string>;
  requestPermission(): Promise<boolean>;
  getPushToken(): Promise<string>;
  registerNotificationCategories(): void;
  decryptTestEnvelope(envelopeJson: string): string;
}

export interface PushEnvelopeV2 {
  readonly v?: 2;
  readonly epk: string;
  readonly iv: string;
  readonly box: string;
  readonly silent?: boolean;
  readonly collapseId?: string;
}

export interface PushPayloadV2 {
  readonly v: 2;
  readonly kind: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly sessionId: string;
  readonly approvalId?: string;
  readonly approvalKind?: string;
  readonly collapseId?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly toolName?: string;
  readonly commandPreview?: string;
  readonly diffPreview?: string;
  readonly truncated: boolean;
  readonly createdAtMs: number;
}

export type DecryptedPushPresentation =
  | {
      readonly ok: true;
      readonly fallback: false;
      readonly payload: PushPayloadV2;
      readonly title: string;
      readonly body: string;
      readonly categoryIdentifier: typeof PUSH_CATEGORY_APPROVAL_REQUIRED | typeof PUSH_CATEGORY_AGENT_UPDATE;
      readonly canInlineApprove: boolean;
      readonly deepLink: string;
    }
  | {
      readonly ok: false;
      readonly fallback: true;
      readonly title: typeof PUSH_FAIL_CLOSED_TITLE;
      readonly body: typeof PUSH_FAIL_CLOSED_BODY;
      readonly categoryIdentifier: typeof PUSH_CATEGORY_AGENT_UPDATE;
      readonly canInlineApprove: false;
      readonly reason: string;
    };

export interface NotificationDeepLinkRoute {
  readonly route: "Chat";
  readonly sessionId: string;
  readonly hostId?: string;
  readonly approvalId?: string;
}

export interface PushHostTarget {
  readonly serverId: string;
  readonly hostName: string;
  readonly activeUrl: string;
  readonly sessionToken: string;
  readonly deviceId: string;
}

export interface HostPushRegistrationRecord {
  readonly token: string;
  readonly devicePublicKeyBase64: string;
  readonly platform: PushPlatformKind;
  readonly registeredAt: string;
}

export interface PushRegistrationState {
  readonly byHost: Readonly<Record<string, HostPushRegistrationRecord>>;
}

export interface PushHostRegistrationFailure {
  readonly serverId: string;
  readonly status?: number;
  readonly error: string;
}

export interface PushSyncReport {
  readonly token: string;
  readonly devicePublicKeyBase64: string;
  readonly registeredHostIds: ReadonlyArray<string>;
  readonly skippedHostIds: ReadonlyArray<string>;
  readonly failedHosts: ReadonlyArray<PushHostRegistrationFailure>;
  readonly rotated: boolean;
}

export interface PushStateStorage {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
}

// ASN.1 DER SubjectPublicKeyInfo prefix for uncompressed NIST P-256 (26 bytes + 65-byte point = 91 bytes)
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86,
  0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
  0x42, 0x00,
]);

/** Keys that MUST NEVER appear in plaintext inside a wire push envelope. */
const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  "title",
  "subtitle",
  "body",
  "summary",
  "message",
  "commandPreview",
  "diffPreview",
  "prompt",
  "text",
  "alert",
  "toolName",
  "sessionTitle",
]);

const FORBIDDEN_PLAINTEXT_KEYS_LOWER = new Set(
  Array.from(FORBIDDEN_PLAINTEXT_KEYS, (key) => key.toLowerCase()),
);

/**
 * Redacts embedded credentials, bearer/session tokens, and control characters
 * from push error or failure-reason strings before surfacing them.
 */
export function sanitizePushError(raw: unknown): string {
  const text =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : String(raw ?? "");
  const trimmed = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (trimmed.length === 0) return "Unknown push error";
  const scrubbed = redactSecrets(trimmed)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [REDACTED]")
    .replace(/\b(?:pss1\.[A-Za-z0-9._-]{8,}|oa_pair_[A-Za-z0-9._-]{8,})\b/g, "[REDACTED]");
  if (scrubbed.length <= PUSH_MAX_ERROR_LENGTH) {
    return scrubbed;
  }
  return `${scrubbed.slice(0, PUSH_MAX_ERROR_LENGTH - 1)}…`;
}

let registeredNativeBridge: OAPushNativeBridge | null = null;

export function setNativePushBridge(bridge: OAPushNativeBridge | null): void {
  registeredNativeBridge = bridge;
}

export function getNativePushBridge(): OAPushNativeBridge | null {
  if (registeredNativeBridge) return registeredNativeBridge;
  const globalCandidate = (globalThis as { __OAPush?: unknown }).__OAPush;
  if (
    globalCandidate &&
    typeof globalCandidate === "object" &&
    typeof (globalCandidate as OAPushNativeBridge).getDevicePublicKeyBase64 === "function"
  ) {
    return globalCandidate as OAPushNativeBridge;
  }
  return null;
}

export function decodeBase64Url(raw: string): Uint8Array | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  const rem = trimmed.length % 4;
  if (rem === 1) return null;
  const padded = rem === 0 ? trimmed : `${trimmed}${"=".repeat(4 - rem)}`;
  const std = padded.replace(/-/g, "+").replace(/_/g, "/");
  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(std, "base64"));
    }
    const binary = globalThis.atob(std);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function isValidP256SpkiBase64Url(spkiBase64Url: string): boolean {
  const der = decodeBase64Url(spkiBase64Url);
  if (!der || der.length !== P256_SPKI_PREFIX.length + 65) return false;
  for (let i = 0; i < P256_SPKI_PREFIX.length; i++) {
    if (der[i] !== P256_SPKI_PREFIX[i]) return false;
  }
  // Uncompressed SEC1 point starts with 0x04
  return der[P256_SPKI_PREFIX.length] === 0x04;
}

function findPlaintextLeakKey(node: unknown, depth = 0): string | null {
  if (depth > PUSH_MAX_ENVELOPE_NESTING_DEPTH) {
    return "<nesting-limit-exceeded>";
  }
  if (Array.isArray(node)) {
    if (node.length > PUSH_MAX_ENVELOPE_ARRAY_LENGTH) {
      return "<array-limit-exceeded>";
    }
    for (let i = 0; i < node.length; i++) {
      const nested = findPlaintextLeakKey(node[i], depth + 1);
      if (nested) return `[${i}].${nested}`;
    }
    return null;
  }
  if (!node || typeof node !== "object") {
    return null;
  }
  const obj = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    if (FORBIDDEN_PLAINTEXT_KEYS_LOWER.has(lowerKey)) {
      // Allow strictly generic APNs wake placeholder (`aps.alert` = "Agent update" or empty)
      if (
        lowerKey === "alert" &&
        typeof value === "string" &&
        (value === "" || value === PUSH_FAIL_CLOSED_TITLE)
      ) {
        continue;
      }
      if (
        lowerKey === "alert" &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        const alertObj = value as Record<string, unknown>;
        const title = alertObj.title;
        const body = alertObj.body;
        const titleSafe = title === undefined || title === "" || title === PUSH_FAIL_CLOSED_TITLE;
        const bodySafe = body === undefined || body === "" || body === PUSH_FAIL_CLOSED_BODY;
        const onlySafeKeys = Object.keys(alertObj).every((k) => k === "title" || k === "body");
        if (titleSafe && bodySafe && onlySafeKeys) {
          continue;
        }
      }
      return key;
    }
    if (value && typeof value === "object") {
      const nested = findPlaintextLeakKey(value, depth + 1);
      if (nested) return `${key}.${nested}`;
    }
  }
  return null;
}

/**
 * Validates that an incoming push payload is strictly an encrypted V2 envelope
 * (`{ epk, iv, box }`) with ZERO plaintext notification content leaked on the wire.
 */
export function validateZeroPlaintextEnvelope(
  raw: unknown,
): { readonly ok: true; readonly envelope: PushEnvelopeV2 } | { readonly ok: false; readonly reason: string } {
  let obj: Record<string, unknown>;
  if (typeof raw === "string") {
    if (raw.length > PUSH_MAX_ENVELOPE_JSON_BYTES) {
      return { ok: false, reason: "Envelope JSON exceeds maximum allowed size" };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, reason: "Envelope JSON must be an object" };
      }
      obj = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, reason: "Malformed envelope JSON" };
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else {
    return { ok: false, reason: "Envelope must be a JSON string or object" };
  }

  const leakedKey = findPlaintextLeakKey(obj);
  if (leakedKey) {
    return { ok: false, reason: `Plaintext push field rejected: ${leakedKey}` };
  }

  const nested =
    (obj.openagents && typeof obj.openagents === "object" && !Array.isArray(obj.openagents)
      ? (obj.openagents as Record<string, unknown>)
      : null) ??
    (obj.psionic && typeof obj.psionic === "object" && !Array.isArray(obj.psionic)
      ? (obj.psionic as Record<string, unknown>)
      : null) ??
    (obj.envelope && typeof obj.envelope === "object" && !Array.isArray(obj.envelope)
      ? (obj.envelope as Record<string, unknown>)
      : null) ??
    obj;

  if (nested.v !== undefined && nested.v !== 2) {
    return { ok: false, reason: "Unsupported push envelope version" };
  }

  const epk = typeof nested.epk === "string" ? nested.epk : "";
  const iv = typeof nested.iv === "string" ? nested.iv : "";
  const box = typeof nested.box === "string" ? nested.box : "";

  if (!epk || !iv || !box) {
    return { ok: false, reason: "Missing required E2EE envelope fields (epk, iv, box)" };
  }
  if (!isValidP256SpkiBase64Url(epk)) {
    return { ok: false, reason: "Invalid P-256 SPKI ephemeral public key" };
  }
  const ivBytes = decodeBase64Url(iv);
  if (!ivBytes || ivBytes.length !== 12) {
    return { ok: false, reason: "Invalid AES-GCM nonce length (expected 12 bytes)" };
  }
  const boxBytes = decodeBase64Url(box);
  if (!boxBytes || boxBytes.length < 17 || boxBytes.length > PUSH_MAX_ENVELOPE_JSON_BYTES) {
    return { ok: false, reason: "Invalid AES-GCM ciphertext/tag length" };
  }

  const collapseId =
    typeof nested.collapseId === "string" &&
    nested.collapseId.length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(nested.collapseId)
      ? nested.collapseId
      : undefined;

  return {
    ok: true,
    envelope: {
      v: 2,
      epk,
      iv,
      box,
      silent: nested.silent === true || nested.silent === "true",
      collapseId,
    },
  };
}

function failClosedPresentation(reason: string): DecryptedPushPresentation {
  return {
    ok: false,
    fallback: true,
    title: PUSH_FAIL_CLOSED_TITLE,
    body: PUSH_FAIL_CLOSED_BODY,
    categoryIdentifier: PUSH_CATEGORY_AGENT_UPDATE,
    canInlineApprove: false,
    reason: sanitizePushError(reason),
  };
}

function isApprovalKind(kind: string): boolean {
  return kind === "approval" || kind === "approval_required" || kind === "question";
}

function isSafeSessionIdentifier(sessionId: string): boolean {
  return (
    sessionId.length > 0 &&
    sessionId.length <= 256 &&
    !sessionId.includes("..") &&
    !sessionId.includes("/") &&
    !sessionId.includes("\\") &&
    !/[\u0000-\u001f\u007f]/.test(sessionId)
  );
}

function formatDecryptedPresentation(payload: PushPayloadV2): DecryptedPushPresentation {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return failClosedPresentation("Invalid decrypted V2 push payload");
  }
  if (
    payload.v !== 2 ||
    typeof payload.kind !== "string" ||
    payload.kind.trim().length === 0 ||
    typeof payload.hostId !== "string" ||
    payload.hostId.trim().length === 0 ||
    typeof payload.hostName !== "string" ||
    typeof payload.sessionId !== "string" ||
    typeof payload.truncated !== "boolean" ||
    typeof payload.createdAtMs !== "number" ||
    !Number.isFinite(payload.createdAtMs)
  ) {
    return failClosedPresentation("Invalid decrypted V2 push payload");
  }

  const sessionId = payload.sessionId.trim();
  if (!isSafeSessionIdentifier(sessionId)) {
    return failClosedPresentation("Invalid sessionId in decrypted V2 push payload");
  }

  if (
    (payload.title !== undefined && typeof payload.title !== "string") ||
    (payload.summary !== undefined && typeof payload.summary !== "string") ||
    (payload.commandPreview !== undefined && typeof payload.commandPreview !== "string") ||
    (payload.approvalId !== undefined && typeof payload.approvalId !== "string")
  ) {
    return failClosedPresentation("Malformed field types in decrypted V2 push payload");
  }

  const hostName = payload.hostName.trim() || "OpenAgents Host";
  const sessionTitle = (payload.title ?? "").trim();
  const title = sessionTitle ? `${hostName} · ${sessionTitle}` : hostName;
  const approvalId = (payload.approvalId ?? "").trim();
  const approval = isApprovalKind(payload.kind);

  if (approval && (approvalId.length === 0 || /[\u0000-\u001f\u007f]/.test(approvalId))) {
    return failClosedPresentation("Malformed approval push payload: missing approvalId");
  }

  const canInlineApprove = approval && !payload.truncated && approvalId.length > 0;

  const rawBody = (payload.summary ?? payload.commandPreview ?? "").trim();
  const body =
    payload.truncated && approval
      ? `${rawBody || "Command preview truncated."} — Open in OpenAgents`
      : rawBody || PUSH_FAIL_CLOSED_BODY;

  return {
    ok: true,
    fallback: false,
    payload,
    title,
    body,
    categoryIdentifier: canInlineApprove
      ? PUSH_CATEGORY_APPROVAL_REQUIRED
      : PUSH_CATEGORY_AGENT_UPDATE,
    canInlineApprove,
    deepLink: `openagents://session/${encodeURIComponent(sessionId)}`,
  };
}

/**
 * Validates and decrypts an E2EE V2 push envelope, strictly failing closed to generic
 * `"Agent update"` on any validation, authentication, or decryption error.
 */
export function decryptPushEnvelopeFailClosed(
  envelopeInput: string | Record<string, unknown>,
  options?: {
    readonly nativeBridge?: OAPushNativeBridge | null;
    readonly decryptPayload?: (envelope: PushEnvelopeV2) => PushPayloadV2 | null;
  },
): DecryptedPushPresentation {
  const validated = validateZeroPlaintextEnvelope(envelopeInput);
  if (!validated.ok) {
    return failClosedPresentation(validated.reason);
  }

  if (options?.decryptPayload) {
    try {
      const payload = options.decryptPayload(validated.envelope);
      if (!payload) {
        return failClosedPresentation("Decryption returned empty payload");
      }
      return formatDecryptedPresentation(payload);
    } catch {
      return failClosedPresentation("AES-GCM decryption or authentication failed");
    }
  }

  const bridge = options?.nativeBridge ?? getNativePushBridge();
  if (!bridge) {
    return failClosedPresentation("Native push decryptor unavailable");
  }

  try {
    const rawResult = bridge.decryptTestEnvelope(JSON.stringify(validated.envelope));
    const parsed = JSON.parse(rawResult) as {
      ok?: boolean;
      fallback?: boolean;
      payload?: PushPayloadV2;
    };
    if (parsed.ok !== true || parsed.fallback === true || !parsed.payload) {
      return failClosedPresentation("Native decryptor failed closed");
    }
    return formatDecryptedPresentation(parsed.payload);
  } catch {
    return failClosedPresentation("Native decryptor threw or returned invalid JSON");
  }
}

/**
 * Parses OpenAgents notification deep links into app navigation routes:
 * - `openagents://session/<id>` → `{ route: "Chat", sessionId: "<id>" }`
 * - `openagents://session/<id>?hostId=...&approvalId=...`
 * - `openagents://session?sessionId=<id>&hostId=...`
 * - `https://openagents.com/session/<id>` / `https://app.openagents.com/session/<id>`
 */
export function parseNotificationDeepLink(
  rawUrl: string | null | undefined,
): NotificationDeepLinkRoute | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Reject path traversal sequences before URL normalization can collapse `..` segments.
  if (/(^|[/?#&])(\.\.|%2e%2e)([/?#&]|$)/i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const scheme = parsed.protocol.toLowerCase();
  let rawSessionId = "";

  if (scheme === "openagents:") {
    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname
      .split("/")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    if (host === "session" || host === "sessions") {
      if (segments.length === 1) {
        rawSessionId = segments[0]!;
      } else if (segments.length === 0) {
        rawSessionId = parsed.searchParams.get("sessionId") ?? "";
      } else {
        return null;
      }
    } else if (host === "" && segments.length === 2 && (segments[0] === "session" || segments[0] === "sessions")) {
      rawSessionId = segments[1]!;
    } else {
      return null;
    }
  } else if (
    scheme === "https:" &&
    (parsed.hostname.toLowerCase() === "openagents.com" ||
      parsed.hostname.toLowerCase() === "app.openagents.com")
  ) {
    const segments = parsed.pathname
      .split("/")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (segments.length === 2 && (segments[0] === "session" || segments[0] === "sessions")) {
      rawSessionId = segments[1]!;
    } else {
      return null;
    }
  } else {
    return null;
  }

  let sessionId: string;
  try {
    sessionId = decodeURIComponent(rawSessionId).trim();
  } catch {
    return null;
  }

  if (
    !sessionId ||
    sessionId.length > 256 ||
    sessionId.includes("..") ||
    sessionId.includes("/") ||
    sessionId.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(sessionId)
  ) {
    return null;
  }

  const hostId = parsed.searchParams.get("hostId")?.trim() || undefined;
  const approvalId = parsed.searchParams.get("approvalId")?.trim() || undefined;

  return {
    route: "Chat",
    sessionId,
    ...(hostId ? { hostId } : {}),
    ...(approvalId ? { approvalId } : {}),
  };
}

export function createEmptyPushRegistrationState(): PushRegistrationState {
  return { byHost: {} };
}

function isValidPushPlatform(raw: unknown): raw is PushPlatformKind {
  return raw === "apns" || raw === "fcm";
}

function sanitizeHostPushRegistrationRecord(raw: unknown): HostPushRegistrationRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  const token = typeof candidate.token === "string" ? candidate.token.trim() : "";
  const devicePublicKeyBase64 =
    typeof candidate.devicePublicKeyBase64 === "string"
      ? candidate.devicePublicKeyBase64.trim()
      : "";
  const registeredAt =
    typeof candidate.registeredAt === "string" ? candidate.registeredAt.trim() : "";
  if (
    token.length === 0 ||
    !isValidP256SpkiBase64Url(devicePublicKeyBase64) ||
    !isValidPushPlatform(candidate.platform) ||
    registeredAt.length === 0
  ) {
    return null;
  }
  return {
    token,
    devicePublicKeyBase64,
    platform: candidate.platform,
    registeredAt,
  };
}

export function loadPushRegistrationState(storage: PushStateStorage): PushRegistrationState {
  try {
    if (!storage || typeof storage.getItem !== "function") {
      return createEmptyPushRegistrationState();
    }
    const raw = storage.getItem(PUSH_REGISTRATION_STORAGE_KEY);
    if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > PUSH_MAX_STORAGE_JSON_BYTES) {
      return createEmptyPushRegistrationState();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return createEmptyPushRegistrationState();
    }
    const rawByHost = (parsed as { byHost?: unknown }).byHost;
    if (!rawByHost || typeof rawByHost !== "object" || Array.isArray(rawByHost)) {
      return createEmptyPushRegistrationState();
    }
    const byHost: Record<string, HostPushRegistrationRecord> = {};
    for (const [hostId, entry] of Object.entries(rawByHost as Record<string, unknown>)) {
      if (hostId.trim().length === 0 || FORBIDDEN_STORAGE_KEYS.has(hostId)) {
        continue;
      }
      const sanitized = sanitizeHostPushRegistrationRecord(entry);
      if (sanitized) {
        byHost[hostId] = sanitized;
      }
    }
    return { byHost };
  } catch {
    return createEmptyPushRegistrationState();
  }
}

export function savePushRegistrationState(
  storage: PushStateStorage,
  state: PushRegistrationState,
): void {
  try {
    if (!storage || typeof storage.setItem !== "function") {
      return;
    }
    storage.setItem(PUSH_REGISTRATION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Non-fatal: storage may be temporarily locked or quota-constrained.
  }
}

function resolvePushTimeoutMs(timeoutMs: number | undefined): number {
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.floor(timeoutMs);
  }
  return PUSH_REGISTER_TIMEOUT_MS;
}

async function fetchPushWithTimeout(
  fetchFn: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        controller?.abort();
      } catch {
        // Ignore abort errors on non-standard runtimes.
      }
      reject(new Error(`Push registration request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    const fetchPromise = Promise.resolve().then(() =>
      fetchFn(url, {
        ...init,
        ...(controller ? { signal: controller.signal } : {}),
      }),
    );
    fetchPromise.catch(() => {
      // Prevent unhandled rejection if timeoutPromise settles first.
    });
    return await Promise.race([fetchPromise, timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      throw new Error(`Push registration request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Registers the device's APNs/FCM token and P-256 SPKI public key (`POST /api/push/register`)
 * across all paired hosts, tracking per-host token/key rotation so unchanged hosts are skipped
 * while rotated tokens or newly paired hosts are automatically updated.
 */
export async function registerPushForAllHosts(options: {
  readonly hosts: ReadonlyArray<PushHostTarget>;
  readonly platform: PushPlatformKind;
  readonly pushToken?: string;
  readonly devicePublicKeyBase64?: string;
  readonly state?: PushRegistrationState;
  readonly force?: boolean;
  readonly timeoutMs?: number;
  readonly nativeBridge?: OAPushNativeBridge | null;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly nowIso?: () => string;
}): Promise<{
  readonly report: PushSyncReport;
  readonly nextState: PushRegistrationState;
}> {
  const bridge = options.nativeBridge ?? getNativePushBridge();
  if (bridge) {
    try {
      bridge.registerNotificationCategories();
    } catch {
      // Non-fatal on simulators/emulators without notification center.
    }
  }

  let rawToken = options.pushToken;
  if (rawToken === undefined && bridge) {
    try {
      const bridgeToken = await bridge.getPushToken();
      rawToken = typeof bridgeToken === "string" ? bridgeToken : "";
    } catch {
      rawToken = "";
    }
  }
  const token = typeof rawToken === "string" ? rawToken.trim() : "";

  let rawPublicKey = options.devicePublicKeyBase64;
  if (rawPublicKey === undefined && bridge) {
    try {
      const bridgeKey = bridge.getDevicePublicKeyBase64();
      rawPublicKey = typeof bridgeKey === "string" ? bridgeKey : "";
    } catch {
      rawPublicKey = "";
    }
  }
  const devicePublicKeyBase64 = typeof rawPublicKey === "string" ? rawPublicKey.trim() : "";

  const priorState = options.state ?? createEmptyPushRegistrationState();
  const priorByHost =
    priorState.byHost && typeof priorState.byHost === "object" && !Array.isArray(priorState.byHost)
      ? priorState.byHost
      : {};
  const nextByHost: Record<string, HostPushRegistrationRecord> = { ...priorByHost };
  const registeredHostIds: string[] = [];
  const skippedHostIds: string[] = [];
  const failedHosts: PushHostRegistrationFailure[] = [];

  if (!token || !devicePublicKeyBase64 || !isValidP256SpkiBase64Url(devicePublicKeyBase64)) {
    const reason = !token
      ? "Push device token unavailable"
      : "Invalid P-256 device public key";
    for (const host of options.hosts) {
      failedHosts.push({ serverId: host.serverId, error: reason });
    }
    return {
      report: {
        token,
        devicePublicKeyBase64,
        registeredHostIds,
        skippedHostIds,
        failedHosts,
        rotated: false,
      },
      nextState: { byHost: nextByHost },
    };
  }

  const fetchFn = resolveRuntimeFetch(options.fetchImpl);
  const now = options.nowIso ?? (() => new Date().toISOString());
  const timeoutMs = resolvePushTimeoutMs(options.timeoutMs);
  let anyRotated = false;

  for (const host of options.hosts) {
    const prev = Object.prototype.hasOwnProperty.call(priorByHost, host.serverId)
      ? priorByHost[host.serverId]
      : undefined;
    const unchanged =
      !options.force &&
      prev !== undefined &&
      prev.token === token &&
      prev.devicePublicKeyBase64 === devicePublicKeyBase64 &&
      prev.platform === options.platform;

    if (unchanged) {
      skippedHostIds.push(host.serverId);
      continue;
    }

    const rotated =
      prev !== undefined &&
      (prev.token !== token || prev.devicePublicKeyBase64 !== devicePublicKeyBase64);
    if (rotated) anyRotated = true;

    const baseUrl = normalizeHostBaseUrl(host.activeUrl);
    if (!baseUrl) {
      failedHosts.push({ serverId: host.serverId, error: "Host activeUrl is empty" });
      continue;
    }

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (host.sessionToken) {
        headers.authorization = `Bearer ${host.sessionToken}`;
      }

      const response = await fetchPushWithTimeout(
        fetchFn,
        `${baseUrl}/api/push/register`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            deviceId: host.deviceId,
            platform: options.platform,
            pushToken: token,
            devicePublicKeyBase64,
            encryptionVersion: 2,
            categories: [PUSH_CATEGORY_APPROVAL_REQUIRED, PUSH_CATEGORY_AGENT_UPDATE],
            actions: [PUSH_ACTION_APPROVE, PUSH_ACTION_DENY],
            rotated,
          }),
        },
        timeoutMs,
      );

      if (!response.ok) {
        failedHosts.push({
          serverId: host.serverId,
          status: response.status,
          error: `HTTP ${response.status}`,
        });
        continue;
      }

      registeredHostIds.push(host.serverId);
      nextByHost[host.serverId] = {
        token,
        devicePublicKeyBase64,
        platform: options.platform,
        registeredAt: now(),
      };
    } catch (err) {
      failedHosts.push({
        serverId: host.serverId,
        error: sanitizePushError(err),
      });
    }
  }

  return {
    report: {
      token,
      devicePublicKeyBase64,
      registeredHostIds,
      skippedHostIds,
      failedHosts,
      rotated: anyRotated,
    },
    nextState: { byHost: nextByHost },
  };
}

/**
 * Full priming-to-registration flow: requests OS notification authorization, registers
 * Lock Screen / Watch categories, and syncs the device token + E2EE key across paired hosts.
 */
export async function enableNotificationsAndRegisterHosts(options: {
  readonly hosts: ReadonlyArray<PushHostTarget>;
  readonly platform: PushPlatformKind;
  readonly storage?: PushStateStorage;
  readonly timeoutMs?: number;
  readonly nativeBridge?: OAPushNativeBridge | null;
  readonly fetchImpl?: typeof globalThis.fetch;
}): Promise<{
  readonly granted: boolean;
  readonly status: PushPermissionStatus;
  readonly report: PushSyncReport | null;
}> {
  const bridge = options.nativeBridge ?? getNativePushBridge();
  if (!bridge) {
    return { granted: false, status: "not_determined", report: null };
  }

  try {
    bridge.registerNotificationCategories();
  } catch {
    // Non-fatal on simulators/emulators without notification center.
  }

  const granted = await bridge.requestPermission();
  const rawStatus = await bridge.getPermissionStatus();
  const status = normalizePermissionStatus(rawStatus);

  if (!granted) {
    return { granted: false, status, report: null };
  }

  const initialState = options.storage
    ? loadPushRegistrationState(options.storage)
    : createEmptyPushRegistrationState();

  const { report, nextState } = await registerPushForAllHosts({
    hosts: options.hosts,
    platform: options.platform,
    state: initialState,
    timeoutMs: options.timeoutMs,
    nativeBridge: bridge,
    fetchImpl: options.fetchImpl,
  });

  if (options.storage) {
    savePushRegistrationState(options.storage, nextState);
  }

  return { granted: true, status, report };
}

export function normalizePermissionStatus(raw: string): PushPermissionStatus {
  switch (raw) {
    case "authorized":
    case "denied":
    case "provisional":
    case "ephemeral":
    case "not_determined":
      return raw;
    default:
      return "not_determined";
  }
}
