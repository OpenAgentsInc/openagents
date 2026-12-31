import { getPlatformBridge } from "@openagentsinc/app-contracts";
import type { TranscriptEntry } from "./transcriptParser.ts";

export const LOCAL_AI_PREFS_KEY = "openagents.local_ai_prefs.v1";
export const MAX_BACKGROUND_GPU_DRAIN_MS = 150;
export const APPLE_FM_MAX_PROMPT_BYTES = 16_384;
export const MANDATORY_RAM_RESERVE_BYTES = 268_435_456; // 256 MiB (Coalesce §3.4)
const DEFAULT_KV_BYTES_PER_TOKEN = 16_384; // 16 KiB/tok
const DEFAULT_MIN_CTX_TOKENS = 1_024;
const MAX_JETSAM_CAP_BYTES = 1_099_511_627_776; // 1 TiB
const MAX_MODEL_BYTES = 68_719_476_736; // 64 GiB

export type ZealotBackendPreference = 0 | 1 | 2;
export type LocalModelPackId = "zealot-q8" | "dragoon-compact-300m";

export interface LocalAiPrefs {
  readonly enabled: boolean;
  readonly useAppleFoundationModels: boolean;
  readonly allowCellularDownloads: boolean;
  readonly preferredBackend: ZealotBackendPreference;
}

export const DEFAULT_LOCAL_AI_PREFS: LocalAiPrefs = {
  enabled: false,
  useAppleFoundationModels: true,
  allowCellularDownloads: false,
  preferredBackend: 0,
};

export interface LocalModelPackSpec {
  readonly id: LocalModelPackId;
  readonly name: string;
  readonly shortName: string;
  readonly format: string;
  readonly role: string;
  readonly expectedBytes: number;
  readonly expectedSha256: string;
  readonly downloadUrl: string;
}

export const LOCAL_MODEL_PACKS: ReadonlyArray<LocalModelPackSpec> = [
  {
    id: "zealot-q8",
    name: "Zealot-Q8",
    shortName: "FeZealotQ8",
    format: "ZQ8V0001",
    role: "Offline dictation cleanup",
    expectedBytes: 95_171_520,
    expectedSha256: "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88",
    downloadUrl: "https://models.openagents.com/mobile/zealot-q8/zealot-gate-96m-q8-v1.zq8",
  },
  {
    id: "dragoon-compact-300m",
    name: "Dragoon-300M",
    shortName: "Dragoon-Compact-300M",
    format: "DQ8V0001",
    role: "Offline tool-output compaction",
    expectedBytes: 305_292_864,
    expectedSha256: "b26ae8ceb4103893818bb5c287adf9dd0f89f0046c737e3b416a42ad07843981",
    downloadUrl: "https://models.openagents.com/mobile/dragoon-300m/dragoon-compact-300m.dq8",
  },
];

export type HardwareAdmissionVerdict =
  | "admitted"
  | "refused_headroom"
  | "refused_thermal"
  | "bad_input";

export interface HardwareAdmissionResult {
  readonly admitted: boolean;
  readonly verdictCode: number;
  readonly verdict: HardwareAdmissionVerdict;
  readonly budgetBytes: number;
  readonly maxSafeCtx: number;
  readonly escalateTier: number;
  readonly escalateTierLabel: "LocalOnDevice" | "PairedHost" | "OpenAgentsCloud";
  readonly maxBgDrainMs: number;
  readonly thermalState: number;
  readonly freeRamBytes: number;
}

export interface InstalledLocalModelEntry {
  readonly id: string;
  readonly name: string;
  readonly format: string;
  readonly installed: boolean;
  readonly loaded: boolean;
  readonly pinned: boolean;
  readonly expectedSha256: string;
  readonly expectedBytes: number;
  readonly sizeBytes?: number;
  readonly path?: string;
}

export interface InstalledLocalModelsInventory {
  readonly modelsDir: string;
  readonly models: ReadonlyArray<InstalledLocalModelEntry>;
  readonly totalInstalledBytes: number;
}

export interface Sha256VerificationResult {
  readonly ok: boolean;
  readonly verified: boolean;
  readonly path: string;
  readonly expectedSha256: string;
  readonly actualSha256: string;
  readonly sizeBytes: number;
  readonly reason: string;
}

export interface OfflineRecapResult {
  readonly ok: boolean;
  readonly engine: string;
  readonly kind: string;
  readonly text: string;
  readonly clampedTokens?: number;
  readonly elapsedMs?: number;
  readonly reason?: string;
}

export interface OfflineTitleResult {
  readonly ok: boolean;
  readonly engine: string;
  readonly title: string;
  readonly elapsedMs?: number;
  readonly reason?: string;
}

export interface OfflineDictationResult {
  readonly ok: boolean;
  readonly engine: string;
  readonly text: string;
  readonly changed: boolean;
  readonly latencyMs?: number;
  readonly reason?: string;
}

export interface OfflineCompactionResult {
  readonly ok: boolean;
  readonly engine: string;
  readonly text: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalMs?: number;
  readonly reason?: string;
}

export interface BackgroundDrainResult {
  readonly drained: boolean;
  readonly drainCount: number;
  readonly timeoutMs: number;
  readonly elapsedMs: number;
}

export interface HardwareCapabilitiesSnapshot {
  readonly platform: string;
  readonly deviceName: string;
  readonly activeBackendId: string;
  readonly preferredBackend: ZealotBackendPreference;
  readonly metalAvailable: boolean;
  readonly vulkanAvailable: boolean;
  readonly appleFmAvailable: boolean;
  readonly gpuGateOpen: boolean;
  readonly bgDrainCount: number;
  readonly dirtyRssBytes: number;
  readonly availHeadroomBytes: number;
  readonly thermalState: number;
  readonly zealotLoaded: boolean;
  readonly dragoonLoaded: boolean;
  readonly maxBgDrainMs: number;
}

export interface LocalModelPackStatus {
  readonly spec: LocalModelPackSpec;
  readonly installed: boolean;
  readonly loaded: boolean;
  readonly sizeBytes?: number;
  readonly path?: string;
  readonly admission: HardwareAdmissionResult;
}

export interface LocalAiStatusSnapshot {
  readonly prefs: LocalAiPrefs;
  readonly nativeAvailable: boolean;
  readonly appleFmAvailable: boolean;
  readonly capabilities: HardwareCapabilitiesSnapshot | null;
  readonly modelsDir: string;
  readonly totalInstalledBytes: number;
  readonly packs: ReadonlyArray<LocalModelPackStatus>;
}

/**
 * Runtime contract matching `Modules/OALocalAI/src/specs/OALocalAI.nitro.ts`.
 */
export interface OALocalAINativeBridge {
  isAppleFoundationModelsAvailable(): boolean;
  summarizeThreadLocally(transcriptText: string): Promise<string>;
  generateTitleLocally(firstPrompt: string): Promise<string>;
  generateAppleFmRecapJson(kind: string, prompt: string, maxTokens: number): Promise<string>;
  checkHardwareAdmission(modelBytes: number, thermalState: number, freeRamBytes: number): string;
  getInstalledLocalModels(): string;
  verifyModelWeightSha256(path: string, expectedSha256: string): Promise<string>;
  removeLocalModel(packId: string): Promise<string>;
  cleanDictationLocally(rawText: string): Promise<string>;
  compactToolOutputLocally(rawOutput: string, maxChars: number): Promise<string>;
  notifyBackgroundDrain(timeoutMs: number): number;
  notifyForegroundResume(): void;
  getHardwareCapabilitiesJson(): string;
  setPreferredBackend(backend: number): void;
  runBgFgDrainStressJson(cycles: number, maxWaitMs: number): Promise<string>;
  listCartridgesJson(): string;
  probeZealotJson(requestJson: string): Promise<string>;
}

export interface LocalAiStorageAdapter {
  getItem(key: string): string | undefined;
  setItem(key: string, value: string): void;
  deleteItem(key: string): void;
}

interface NitroHybridProxyLike {
  getHybridClass?(name: string): unknown;
}

interface OABridgeStaticLike {
  getSecureItem?(key: string): string | undefined;
  setSecureItem?(key: string, value: string): void;
  deleteSecureItem?(key: string): void;
  haptic?(kind: string): void;
}

const memoryStorageFallback = new Map<string, string>();
let customStorage: LocalAiStorageAdapter | null = null;
let customBridge: OALocalAINativeBridge | null = null;
let cachedNativeBridge: OALocalAINativeBridge | null = null;
let nativeBridgeInstantiated = false;

function getNitroProxy(): NitroHybridProxyLike | null {
  const g = globalThis as unknown as { NitroModulesProxy?: NitroHybridProxyLike };
  return g.NitroModulesProxy ?? null;
}

function getOABridgeStatic(): OABridgeStaticLike | null {
  const registered = getPlatformBridge();
  if (registered) {
    return registered;
  }
  try {
    const proxy = getNitroProxy();
    const cls = proxy?.getHybridClass?.("oabridge.OABridge") as OABridgeStaticLike | undefined;
    return cls ?? null;
  } catch {
    return null;
  }
}

function getStorage(): LocalAiStorageAdapter {
  if (customStorage !== null) return customStorage;
  return {
    getItem(key: string): string | undefined {
      const oa = getOABridgeStatic();
      if (oa?.getSecureItem) {
        try {
          return oa.getSecureItem(key);
        } catch {
          // fall through to memory fallback
        }
      }
      return memoryStorageFallback.get(key);
    },
    setItem(key: string, value: string): void {
      const oa = getOABridgeStatic();
      if (oa?.setSecureItem) {
        try {
          oa.setSecureItem(key, value);
          return;
        } catch {
          // fall through to memory fallback
        }
      }
      memoryStorageFallback.set(key, value);
    },
    deleteItem(key: string): void {
      const oa = getOABridgeStatic();
      if (oa?.deleteSecureItem) {
        try {
          oa.deleteSecureItem(key);
          return;
        } catch {
          // fall through to memory fallback
        }
      }
      memoryStorageFallback.delete(key);
    },
  };
}

/**
 * Lazily instantiates `OALocalAI` only when explicitly invoked (never on module load),
 * keeping cold-start and RSS overhead at zero when the user keeps local AI opted out.
 */
function resolveNativeBridge(): OALocalAINativeBridge | null {
  if (customBridge !== null) {
    nativeBridgeInstantiated = true;
    return customBridge;
  }
  if (cachedNativeBridge !== null) return cachedNativeBridge;
  try {
    const proxy = getNitroProxy();
    const Ctor = proxy?.getHybridClass?.("oalocalai.OALocalAI") as
      | (new () => OALocalAINativeBridge)
      | undefined;
    if (typeof Ctor === "function") {
      cachedNativeBridge = new Ctor();
      nativeBridgeInstantiated = true;
      return cachedNativeBridge;
    }
  } catch {
    // Native OALocalAI module not registered in this runtime (e.g. Node tests or web).
  }
  return null;
}

export function registerOALocalAIBridge(bridge: OALocalAINativeBridge | null): void {
  customBridge = bridge;
  if (bridge === null) {
    cachedNativeBridge = null;
    nativeBridgeInstantiated = false;
  }
}

export function setLocalAiStorageForTests(storage: LocalAiStorageAdapter | null): void {
  customStorage = storage;
  if (storage === null) {
    memoryStorageFallback.clear();
  }
}

export function resetLocalAiStateForTests(): void {
  customBridge = null;
  cachedNativeBridge = null;
  nativeBridgeInstantiated = false;
  customStorage = null;
  memoryStorageFallback.clear();
}

export function triggerLocalAiHaptic(kind: "light" | "medium" | "success" | "warning"): void {
  try {
    getOABridgeStatic()?.haptic?.(kind);
  } catch {
    // ignore outside native UI
  }
}

// MARK: - Opt-in Preferences (`openagents.local_ai_prefs.v1`)

export function loadLocalAiPrefs(): LocalAiPrefs {
  try {
    const raw = getStorage().getItem(LOCAL_AI_PREFS_KEY);
    if (!raw) return DEFAULT_LOCAL_AI_PREFS;
    const parsed = JSON.parse(raw) as Partial<LocalAiPrefs>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_LOCAL_AI_PREFS;
    const backend: ZealotBackendPreference =
      parsed.preferredBackend === 1 || parsed.preferredBackend === 2 ? parsed.preferredBackend : 0;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : false,
      useAppleFoundationModels:
        typeof parsed.useAppleFoundationModels === "boolean"
          ? parsed.useAppleFoundationModels
          : DEFAULT_LOCAL_AI_PREFS.useAppleFoundationModels,
      allowCellularDownloads:
        typeof parsed.allowCellularDownloads === "boolean"
          ? parsed.allowCellularDownloads
          : DEFAULT_LOCAL_AI_PREFS.allowCellularDownloads,
      preferredBackend: backend,
    };
  } catch {
    return DEFAULT_LOCAL_AI_PREFS;
  }
}

export function saveLocalAiPrefs(prefs: LocalAiPrefs): void {
  try {
    getStorage().setItem(LOCAL_AI_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors outside native runtime.
  }
}

export function updateLocalAiPrefs(patch: Partial<LocalAiPrefs>): LocalAiPrefs {
  const next: LocalAiPrefs = { ...loadLocalAiPrefs(), ...patch };
  saveLocalAiPrefs(next);
  return next;
}

// MARK: - #authority Policy Mirrors (Exact Parity with Coax Specs)

const ADMITTED_APPLE_FM_KINDS = new Set([
  "",
  "recap",
  "thread_recap",
  "status_recap",
  "diff_recap",
  "notification_digest",
  "handoff_summary",
]);

/**
 * Exact TypeScript mirror of `#authority apple-fm-inproc.coax`.
 * Hard-refuses safety gates, routing, approval gates, calibration, oversized prompts,
 * and serious/critical thermal states (`thermalState >= 2`).
 */
export function admitAppleFmRequest(
  op: string,
  kind: string,
  promptBytes: number,
  thermalState: number,
): { readonly admitted: boolean; readonly reason?: string } {
  const normOp = op.trim().toLowerCase();
  const normKind = kind.trim().toLowerCase();
  if (normOp !== "generate" && normOp !== "availability") {
    return { admitted: false, reason: "non_gate_law_violation" };
  }
  if (!ADMITTED_APPLE_FM_KINDS.has(normKind)) {
    return { admitted: false, reason: "non_gate_law_violation" };
  }
  if (!Number.isFinite(thermalState) || thermalState < 0 || thermalState >= 2) {
    return { admitted: false, reason: "invalid_prompt_or_thermal" };
  }
  if (normOp === "availability") {
    return promptBytes === 0
      ? { admitted: true }
      : { admitted: false, reason: "invalid_prompt_or_thermal" };
  }
  if (!Number.isFinite(promptBytes) || promptBytes <= 0 || promptBytes > APPLE_FM_MAX_PROMPT_BYTES) {
    return { admitted: false, reason: "invalid_prompt_or_thermal" };
  }
  return { admitted: true };
}

/**
 * Exact TypeScript mirror of `#authority mobile-hw-policy.coax` (`mhp_admit_model_load`).
 * Enforces `budget = min(workingSetCeiling, floor(0.45 * freeRamBytes)) - max(reserve, 256 MiB)`.
 */
export function evaluateMobileHwAdmissionPolicy(
  modelBytes: number,
  thermalState: number,
  freeRamBytes: number,
  baseDirtyBytes = 0,
): HardwareAdmissionResult {
  const maxBgDrainMs = MAX_BACKGROUND_GPU_DRAIN_MS;
  if (
    !Number.isFinite(freeRamBytes) ||
    freeRamBytes <= 0 ||
    freeRamBytes > MAX_JETSAM_CAP_BYTES ||
    !Number.isFinite(modelBytes) ||
    modelBytes <= 0 ||
    modelBytes > MAX_MODEL_BYTES ||
    !Number.isFinite(baseDirtyBytes) ||
    baseDirtyBytes < 0 ||
    !Number.isFinite(thermalState) ||
    thermalState < 0 ||
    thermalState > 3
  ) {
    return {
      admitted: false,
      verdictCode: 3,
      verdict: "bad_input",
      budgetBytes: 0,
      maxSafeCtx: 0,
      escalateTier: 1,
      escalateTierLabel: "PairedHost",
      maxBgDrainMs,
      thermalState,
      freeRamBytes,
    };
  }

  if (thermalState >= 2) {
    return {
      admitted: false,
      verdictCode: 2,
      verdict: "refused_thermal",
      budgetBytes: 0,
      maxSafeCtx: 0,
      escalateTier: 1,
      escalateTierLabel: "PairedHost",
      maxBgDrainMs,
      thermalState,
      freeRamBytes,
    };
  }

  const workingSetCeiling =
    modelBytes + MANDATORY_RAM_RESERVE_BYTES + DEFAULT_KV_BYTES_PER_TOKEN * DEFAULT_MIN_CTX_TOKENS * 4;
  const jetsamCap = Math.floor((freeRamBytes * 45) / 100);
  const rawCeiling = Math.min(workingSetCeiling, jetsamCap);
  const budgetBytes = Math.max(0, rawCeiling - MANDATORY_RAM_RESERVE_BYTES);
  const plannedDirty = baseDirtyBytes + modelBytes;

  if (budgetBytes < plannedDirty) {
    return {
      admitted: false,
      verdictCode: 1,
      verdict: "refused_headroom",
      budgetBytes,
      maxSafeCtx: 0,
      escalateTier: 1,
      escalateTierLabel: "PairedHost",
      maxBgDrainMs,
      thermalState,
      freeRamBytes,
    };
  }

  const remainingKv = budgetBytes - plannedDirty;
  const maxSafeCtx = Math.floor(remainingKv / DEFAULT_KV_BYTES_PER_TOKEN);
  if (DEFAULT_MIN_CTX_TOKENS > maxSafeCtx) {
    return {
      admitted: false,
      verdictCode: 1,
      verdict: "refused_headroom",
      budgetBytes,
      maxSafeCtx,
      escalateTier: 1,
      escalateTierLabel: "PairedHost",
      maxBgDrainMs,
      thermalState,
      freeRamBytes,
    };
  }

  return {
    admitted: true,
    verdictCode: 0,
    verdict: "admitted",
    budgetBytes,
    maxSafeCtx,
    escalateTier: 0,
    escalateTierLabel: "LocalOnDevice",
    maxBgDrainMs,
    thermalState,
    freeRamBytes,
  };
}

export function clampBackgroundDrainTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return MAX_BACKGROUND_GPU_DRAIN_MS;
  return Math.max(1, Math.min(MAX_BACKGROUND_GPU_DRAIN_MS, Math.floor(timeoutMs)));
}

// MARK: - Formatting & Parsing Helpers

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function shortSha256(sha: string): string {
  const clean = sha.trim().toLowerCase();
  if (clean.length <= 14) return clean || "unpinned";
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

export function formatThermalLabel(state: number): string {
  switch (state) {
    case 0:
      return "Nominal";
    case 1:
      return "Fair";
    case 2:
      return "Serious";
    case 3:
      return "Critical";
    default:
      return "Unknown";
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return {};
  }
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo);
}

/**
 * Formats transcript entries into a concise UTF-8 bounded plain-text digest for offline recap.
 */
export function buildCompactTranscriptText(
  entries: ReadonlyArray<TranscriptEntry>,
  maxBytes = APPLE_FM_MAX_PROMPT_BYTES,
): string {
  const lines: Array<string> = [];
  for (const entry of entries) {
    if (entry.kind === "user") {
      const clean = entry.text.replace(/\s+/g, " ").trim();
      if (clean) lines.push(`User: ${clean}`);
    } else if (entry.kind === "assistant") {
      const clean = entry.text.replace(/\s+/g, " ").trim();
      if (clean) lines.push(`Assistant: ${clean}`);
    } else if (entry.kind === "work_group") {
      const clean = entry.summary.replace(/\s+/g, " ").trim();
      if (clean) lines.push(`Tools: ${clean}`);
    } else if (entry.kind === "error") {
      const clean = entry.message.replace(/\s+/g, " ").trim();
      if (clean) lines.push(`Error: ${clean}`);
    }
  }
  const joined = lines.join("\n").trim();
  if (!joined) return "";
  return truncateUtf8Bytes(joined, Math.min(maxBytes, APPLE_FM_MAX_PROMPT_BYTES));
}

function deterministicHeadTailCompact(rawOutput: string, maxChars: number): string {
  const clean = rawOutput.trim();
  const limit = Math.max(64, Math.floor(maxChars));
  if (clean.length <= limit) return clean;
  const marker = "\n... [compacted offline] ...\n";
  const budget = Math.max(24, limit - marker.length);
  const headLen = Math.ceil(budget * 0.6);
  const tailLen = Math.max(12, budget - headLen);
  return `${clean.slice(0, headLen)}${marker}${clean.slice(clean.length - tailLen)}`;
}

// MARK: - High-Level Offline Helpers

export function isAppleFoundationModelsReady(): boolean {
  const bridge = resolveNativeBridge();
  if (!bridge) return false;
  try {
    return bridge.isAppleFoundationModelsAvailable();
  } catch {
    return false;
  }
}

/**
 * Generates an offline 1-sentence recap of a coding thread via `#authority`-gated
 * Apple `FoundationModels` (iOS 26+) or deterministic extractive fallback.
 * Strictly zero-network and no-op when opt-in Local AI toggle is disabled.
 */
export async function generateOfflineThreadRecap(
  entries: ReadonlyArray<TranscriptEntry>,
): Promise<OfflineRecapResult> {
  const prefs = loadLocalAiPrefs();
  if (!prefs.enabled) {
    return {
      ok: false,
      engine: "disabled",
      kind: "thread_recap",
      text: "",
      reason: "local_ai_disabled",
    };
  }

  const transcriptText = buildCompactTranscriptText(entries, APPLE_FM_MAX_PROMPT_BYTES);
  if (!transcriptText) {
    return {
      ok: false,
      engine: "noop",
      kind: "thread_recap",
      text: "",
      reason: "empty_transcript",
    };
  }

  if (prefs.useAppleFoundationModels) {
    const bridge = resolveNativeBridge();
    if (bridge) {
      try {
        const raw = await bridge.summarizeThreadLocally(transcriptText);
        const rec = parseJsonSafe(raw);
        const ok = asBoolean(rec.ok, false);
        const text = asString(rec.text ?? rec.recap, "").trim();
        return {
          ok,
          engine: asString(rec.engine, ok ? "apple_foundation_models" : "refused"),
          kind: asString(rec.kind, "thread_recap"),
          text,
          clampedTokens: typeof rec.clampedTokens === "number" ? rec.clampedTokens : undefined,
          elapsedMs: typeof rec.elapsedMs === "number" ? rec.elapsedMs : undefined,
          reason: typeof rec.reason === "string" ? rec.reason : undefined,
        };
      } catch {
        // Fall through cleanly to deterministic extractive fallback.
      }
    }
  }

  const collapsed = transcriptText.replace(/\s+/g, " ").trim();
  const extractive = collapsed.length <= 160 ? collapsed : `${collapsed.slice(0, 159)}…`;
  return {
    ok: true,
    engine: "extractive_fallback",
    kind: "thread_recap",
    text: extractive,
  };
}

/**
 * Generates a concise offline session title from `firstPrompt` via `#authority`-gated
 * Apple `FoundationModels` (iOS 26+) or deterministic fallback.
 * Strictly zero-network and no-op when opt-in Local AI toggle is disabled.
 */
export async function generateOfflineSessionTitle(
  firstPrompt: string,
): Promise<OfflineTitleResult> {
  const prefs = loadLocalAiPrefs();
  if (!prefs.enabled) {
    return {
      ok: false,
      engine: "disabled",
      title: "",
      reason: "local_ai_disabled",
    };
  }

  const trimmed = truncateUtf8Bytes(firstPrompt.trim(), APPLE_FM_MAX_PROMPT_BYTES);
  if (!trimmed) {
    return {
      ok: false,
      engine: "noop",
      title: "",
      reason: "empty_prompt",
    };
  }

  if (prefs.useAppleFoundationModels) {
    const bridge = resolveNativeBridge();
    if (bridge) {
      try {
        const raw = await bridge.generateTitleLocally(trimmed);
        const rec = parseJsonSafe(raw);
        const ok = asBoolean(rec.ok, false);
        const title = asString(rec.text ?? rec.recap, "").trim();
        return {
          ok,
          engine: asString(rec.engine, ok ? "apple_foundation_models" : "refused"),
          title,
          elapsedMs: typeof rec.elapsedMs === "number" ? rec.elapsedMs : undefined,
          reason: typeof rec.reason === "string" ? rec.reason : undefined,
        };
      } catch {
        // Fall through cleanly to deterministic title extraction.
      }
    }
  }

  const collapsed = trimmed.replace(/\s+/g, " ");
  const words = collapsed.split(" ").slice(0, 6).join(" ");
  const title = words.length <= 48 ? words : `${words.slice(0, 47).trimEnd()}…`;
  return {
    ok: true,
    engine: "extractive_fallback",
    title,
  };
}

/**
 * Cleans dictated voice input offline via FeZealotQ8 (when loaded) or deterministic cleanup.
 * Returns `rawText` untouched with zero native calls when opt-in Local AI toggle is disabled.
 */
export async function cleanDictatedTextOffline(rawText: string): Promise<OfflineDictationResult> {
  const prefs = loadLocalAiPrefs();
  if (!prefs.enabled) {
    return {
      ok: true,
      engine: "disabled",
      text: rawText,
      changed: false,
      reason: "local_ai_disabled",
    };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: true,
      engine: "noop",
      text: "",
      changed: false,
    };
  }

  const bridge = resolveNativeBridge();
  if (bridge) {
    try {
      const raw = await bridge.cleanDictationLocally(trimmed);
      const rec = parseJsonSafe(raw);
      const text = asString(rec.text, trimmed);
      return {
        ok: asBoolean(rec.ok, true),
        engine: asString(rec.engine, "zealot_q8"),
        text,
        changed: asBoolean(rec.changed, text !== trimmed),
        latencyMs: typeof rec.latencyMs === "number" ? rec.latencyMs : undefined,
        reason: typeof rec.reason === "string" ? rec.reason : undefined,
      };
    } catch {
      // Fall through cleanly to deterministic cleanup.
    }
  }

  const fillers = new Set(["um", "uh", "erm", "hmm", "uhh", "umm"]);
  const words = trimmed.replace(/\s+/g, " ").split(" ");
  const kept: Array<string> = [];
  let prev = "";
  for (const w of words) {
    const bare = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
    if (fillers.has(bare)) continue;
    if (bare && bare === prev) continue;
    kept.push(w);
    prev = bare;
  }
  let cleaned = kept.join(" ");
  if (cleaned.length > 0) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    if (!/[.!?:;]$/.test(cleaned)) cleaned += ".";
  }
  return {
    ok: true,
    engine: "deterministic_fallback",
    text: cleaned,
    changed: cleaned !== trimmed,
  };
}

/**
 * Compacts verbose tool output offline using Dragoon-300M when loaded, or deterministic
 * head+tail fallback. No-op when opt-in Local AI toggle is disabled.
 */
export async function compactToolOutputOffline(
  rawOutput: string,
  maxChars = 1024,
): Promise<OfflineCompactionResult> {
  const prefs = loadLocalAiPrefs();
  if (!prefs.enabled) {
    return {
      ok: false,
      engine: "disabled",
      text: rawOutput,
      reason: "local_ai_disabled",
    };
  }

  const bridge = resolveNativeBridge();
  if (bridge) {
    try {
      const raw = await bridge.compactToolOutputLocally(rawOutput, maxChars);
      const rec = parseJsonSafe(raw);
      if (asBoolean(rec.ok, false) && typeof rec.text === "string" && rec.text.length > 0) {
        return {
          ok: true,
          engine: asString(rec.engine, "dragoon_300m"),
          text: rec.text,
          inputTokens: typeof rec.inputTokens === "number" ? rec.inputTokens : undefined,
          outputTokens: typeof rec.outputTokens === "number" ? rec.outputTokens : undefined,
          totalMs: typeof rec.totalMs === "number" ? rec.totalMs : undefined,
        };
      }
    } catch {
      // Fall through cleanly to deterministic head+tail compaction.
    }
  }

  return {
    ok: true,
    engine: "deterministic_fallback",
    text: deterministicHeadTailCompact(rawOutput, maxChars),
  };
}

/**
 * Evaluates `#authority mobile-hw-policy.coax` admission for a weight pack (`zealot-q8` or
 * `dragoon-compact-300m`), refusing load on insufficient RAM headroom or serious/critical thermal.
 */
export function checkModelLoadAdmission(
  packId: LocalModelPackId,
  overrides?: {
    readonly thermalState?: number;
    readonly freeRamBytes?: number;
  },
): HardwareAdmissionResult {
  const spec = LOCAL_MODEL_PACKS.find((p) => p.id === packId);
  if (!spec) {
    return evaluateMobileHwAdmissionPolicy(0, overrides?.thermalState ?? 0, overrides?.freeRamBytes ?? 0);
  }

  const thermalArg = overrides?.thermalState ?? -1;
  const freeRamArg = overrides?.freeRamBytes ?? 0;

  const bridge = resolveNativeBridge();
  if (bridge) {
    try {
      const raw = bridge.checkHardwareAdmission(spec.expectedBytes, thermalArg, freeRamArg);
      const rec = parseJsonSafe(raw);
      const verdictCode = asNumber(rec.verdictCode, 3);
      const verdict: HardwareAdmissionVerdict =
        verdictCode === 0
          ? "admitted"
          : verdictCode === 1
            ? "refused_headroom"
            : verdictCode === 2
              ? "refused_thermal"
              : "bad_input";
      const escalateTier = asNumber(rec.escalateTier, 1);
      const escalateTierLabel =
        escalateTier === 0
          ? "LocalOnDevice"
          : escalateTier === 1
            ? "PairedHost"
            : "OpenAgentsCloud";
      return {
        admitted: asBoolean(rec.admitted, verdictCode === 0),
        verdictCode,
        verdict,
        budgetBytes: asNumber(rec.budgetBytes, 0),
        maxSafeCtx: asNumber(rec.maxSafeCtx, 0),
        escalateTier,
        escalateTierLabel,
        maxBgDrainMs: Math.min(MAX_BACKGROUND_GPU_DRAIN_MS, asNumber(rec.maxBgDrainMs, 150)),
        thermalState: asNumber(rec.thermalState, Math.max(0, thermalArg)),
        freeRamBytes: asNumber(rec.freeRamBytes, Math.max(0, freeRamArg)),
      };
    } catch {
      // Fall through cleanly to pure-TS #authority mirror.
    }
  }

  return evaluateMobileHwAdmissionPolicy(
    spec.expectedBytes,
    thermalArg >= 0 ? thermalArg : 0,
    freeRamArg > 0 ? freeRamArg : 0,
  );
}

/**
 * Verifies an installed local model file's SHA-256 against its pinned digest.
 * Always fails closed on invalid pin format, missing file, or digest mismatch.
 */
export async function verifyInstalledModelWeight(
  path: string,
  expectedSha256: string,
): Promise<Sha256VerificationResult> {
  const cleanPath = path.trim();
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    return {
      ok: false,
      verified: false,
      path: cleanPath,
      expectedSha256: normalizedExpected,
      actualSha256: "",
      sizeBytes: 0,
      reason: "invalid_expected_sha256",
    };
  }

  const bridge = resolveNativeBridge();
  if (!bridge) {
    return {
      ok: false,
      verified: false,
      path: cleanPath,
      expectedSha256: normalizedExpected,
      actualSha256: "",
      sizeBytes: 0,
      reason: "native_bridge_unavailable",
    };
  }

  try {
    const raw = await bridge.verifyModelWeightSha256(cleanPath, normalizedExpected);
    const rec = parseJsonSafe(raw);
    const actualSha256 = asString(rec.actualSha256, "").trim().toLowerCase();
    const nativeVerified = asBoolean(rec.verified, false);
    const verified = nativeVerified && actualSha256 === normalizedExpected;
    return {
      ok: verified,
      verified,
      path: asString(rec.path, cleanPath),
      expectedSha256: normalizedExpected,
      actualSha256,
      sizeBytes: asNumber(rec.sizeBytes, 0),
      reason: verified ? "verified" : asString(rec.reason, "sha256_mismatch"),
    };
  } catch {
    return {
      ok: false,
      verified: false,
      path: cleanPath,
      expectedSha256: normalizedExpected,
      actualSha256: "",
      sizeBytes: 0,
      reason: "verify_error",
    };
  }
}

/**
 * Drains in-flight Metal/Vulkan GPU submissions on app backgrounding with a strict
 * `<= 150 ms` deadline to prevent iOS `0xdead10cc` termination.
 * Guaranteed zero side-effects when opt-in Local AI is disabled and never instantiated.
 */
export function drainLocalAiOnBackground(
  timeoutMs = MAX_BACKGROUND_GPU_DRAIN_MS,
): BackgroundDrainResult {
  const clampedMs = clampBackgroundDrainTimeoutMs(timeoutMs);
  const prefs = loadLocalAiPrefs();
  if (!prefs.enabled && !nativeBridgeInstantiated) {
    return {
      drained: false,
      drainCount: 0,
      timeoutMs: clampedMs,
      elapsedMs: 0,
    };
  }

  const bridge = resolveNativeBridge();
  if (!bridge) {
    return {
      drained: false,
      drainCount: 0,
      timeoutMs: clampedMs,
      elapsedMs: 0,
    };
  }

  const started = Date.now();
  try {
    const drainCount = bridge.notifyBackgroundDrain(clampedMs);
    return {
      drained: true,
      drainCount: Number.isFinite(drainCount) ? drainCount : 0,
      timeoutMs: clampedMs,
      elapsedMs: Math.max(0, Date.now() - started),
    };
  } catch {
    return {
      drained: false,
      drainCount: 0,
      timeoutMs: clampedMs,
      elapsedMs: Math.max(0, Date.now() - started),
    };
  }
}

export function resumeLocalAiOnForeground(): void {
  const prefs = loadLocalAiPrefs();
  if (!prefs.enabled && !nativeBridgeInstantiated) return;
  try {
    resolveNativeBridge()?.notifyForegroundResume();
  } catch {
    // ignore outside native runtime
  }
}

export function getInstalledLocalModelsInventory(): InstalledLocalModelsInventory {
  const bridge = resolveNativeBridge();
  if (!bridge) {
    return {
      modelsDir: "Documents/models",
      models: LOCAL_MODEL_PACKS.map((spec) => ({
        id: spec.id,
        name: spec.name,
        format: spec.format,
        installed: false,
        loaded: false,
        pinned: true,
        expectedSha256: spec.expectedSha256,
        expectedBytes: spec.expectedBytes,
      })),
      totalInstalledBytes: 0,
    };
  }

  try {
    const rec = parseJsonSafe(bridge.getInstalledLocalModels());
    const rawModels = Array.isArray(rec.models) ? rec.models : [];
    const models: Array<InstalledLocalModelEntry> = rawModels.map((item, idx) => {
      const m = asRecord(item);
      return {
        id: asString(m.id, `model-${idx}`),
        name: asString(m.name, `Model ${idx + 1}`),
        format: asString(m.format, "BIN"),
        installed: asBoolean(m.installed, false),
        loaded: asBoolean(m.loaded, false),
        pinned: asBoolean(m.pinned, true),
        expectedSha256: asString(m.expectedSha256, ""),
        expectedBytes: asNumber(m.expectedBytes, 0),
        sizeBytes: typeof m.sizeBytes === "number" ? m.sizeBytes : undefined,
        path: typeof m.path === "string" ? m.path : undefined,
      };
    });
    return {
      modelsDir: asString(rec.modelsDir, "Documents/models"),
      models,
      totalInstalledBytes: asNumber(rec.totalInstalledBytes, 0),
    };
  } catch {
    return {
      modelsDir: "Documents/models",
      models: [],
      totalInstalledBytes: 0,
    };
  }
}

export function getLocalAiStatusSnapshot(): LocalAiStatusSnapshot {
  const prefs = loadLocalAiPrefs();
  const bridge = resolveNativeBridge();
  if (!bridge) {
    return {
      prefs,
      nativeAvailable: false,
      appleFmAvailable: false,
      capabilities: null,
      modelsDir: "Documents/models",
      totalInstalledBytes: 0,
      packs: LOCAL_MODEL_PACKS.map((spec) => ({
        spec,
        installed: false,
        loaded: false,
        admission: evaluateMobileHwAdmissionPolicy(spec.expectedBytes, 0, 0),
      })),
    };
  }

  let capabilities: HardwareCapabilitiesSnapshot | null = null;
  try {
    const capRec = parseJsonSafe(bridge.getHardwareCapabilitiesJson());
    const pref = capRec.preferredBackend === 1 || capRec.preferredBackend === 2 ? capRec.preferredBackend : 0;
    capabilities = {
      platform: asString(capRec.platform, "unknown"),
      deviceName: asString(capRec.deviceName, "Mobile Device"),
      activeBackendId: asString(capRec.activeBackendId, "unloaded"),
      preferredBackend: pref,
      metalAvailable: asBoolean(capRec.metalAvailable, false),
      vulkanAvailable: asBoolean(capRec.vulkanAvailable, false),
      appleFmAvailable: asBoolean(capRec.appleFmAvailable, false),
      gpuGateOpen: asBoolean(capRec.gpuGateOpen, true),
      bgDrainCount: asNumber(capRec.bgDrainCount, 0),
      dirtyRssBytes: asNumber(capRec.dirtyRssBytes, 0),
      availHeadroomBytes: asNumber(capRec.availHeadroomBytes, 0),
      thermalState: asNumber(capRec.thermalState, 0),
      zealotLoaded: asBoolean(capRec.zealotLoaded, false),
      dragoonLoaded: asBoolean(capRec.dragoonLoaded, false),
      maxBgDrainMs: Math.min(MAX_BACKGROUND_GPU_DRAIN_MS, asNumber(capRec.maxBgDrainMs, 150)),
    };
  } catch {
    capabilities = null;
  }

  const appleFmAvailable = capabilities?.appleFmAvailable ?? isAppleFoundationModelsReady();
  const inventory = getInstalledLocalModelsInventory();
  const packs: Array<LocalModelPackStatus> = LOCAL_MODEL_PACKS.map((spec) => {
    const found = inventory.models.find((m) => m.id === spec.id);
    return {
      spec,
      installed: found?.installed ?? false,
      loaded: found?.loaded ?? false,
      sizeBytes: found?.sizeBytes,
      path: found?.path,
      admission: checkModelLoadAdmission(spec.id),
    };
  });

  return {
    prefs,
    nativeAvailable: true,
    appleFmAvailable,
    capabilities,
    modelsDir: inventory.modelsDir,
    totalInstalledBytes: inventory.totalInstalledBytes,
    packs,
  };
}

export async function removeLocalModelPack(
  packId: LocalModelPackId,
): Promise<{ readonly ok: boolean; readonly removedFiles: number; readonly freedBytes: number }> {
  const bridge = resolveNativeBridge();
  if (!bridge) {
    return { ok: false, removedFiles: 0, freedBytes: 0 };
  }
  try {
    const rec = parseJsonSafe(await bridge.removeLocalModel(packId));
    return {
      ok: asBoolean(rec.ok, false),
      removedFiles: asNumber(rec.removedFiles, 0),
      freedBytes: asNumber(rec.freedBytes, 0),
    };
  } catch {
    return { ok: false, removedFiles: 0, freedBytes: 0 };
  }
}
