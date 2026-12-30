import { PsiLocalAI } from "psi-localai";

export type ZealotBackendPreference = 0 | 1 | 2;

export interface ExpectedModelPins {
  readonly zealotZq8Sha256: string;
  readonly dragoonDq8Sha256: string;
  readonly qwen3GgufSha256: string;
}

export interface HardwareCapabilities {
  readonly platform: string;
  readonly deviceName: string;
  readonly activeBackendId: string;
  readonly preferredBackend: ZealotBackendPreference;
  readonly metalAvailable: boolean;
  readonly vulkanAvailable: boolean;
  readonly vulkan16BitStorage: boolean;
  readonly appleFmAvailable: boolean;
  readonly gpuGateOpen: boolean;
  readonly bgDrainCount: number;
  readonly dirtyRssBytes: number;
  readonly availHeadroomBytes: number;
  readonly thermalState: number;
  readonly zealotLoaded: boolean;
  readonly dragoonLoaded: boolean;
  readonly mountedCartridgeCount: number;
  readonly expectedPins: ExpectedModelPins;
}

export type ModelAdmissionVerdict =
  | "admitted"
  | "refused_headroom"
  | "refused_thermal"
  | "bad_input"
  | string;

export interface ModelAdmissionReceipt {
  readonly verdictCode: number;
  readonly verdict: ModelAdmissionVerdict;
  readonly budgetBytes: number;
  readonly maxSafeCtx: number;
  readonly escalateTier: number;
  readonly maxBgDrainMs: number;
}

export interface BgFgDrainStressReceipt {
  readonly ok: boolean;
  readonly passed: boolean;
  readonly cycles: number;
  readonly maxWaitMs: number;
  readonly maxDrainMs: number;
  readonly bgDrainCount: number;
  readonly gpuGateOpen: boolean;
  readonly statusCode: number;
  readonly error?: string | undefined;
}

export interface LocalModelEntry {
  readonly id: string;
  readonly name: string;
  readonly format: string;
  readonly installed: boolean;
  readonly loaded: boolean;
  readonly pinned: boolean;
  readonly expectedSha256: string;
  readonly actualSha256?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly path?: string | undefined;
}

export interface LocalModelsInventory {
  readonly modelsDir: string;
  readonly models: ReadonlyArray<LocalModelEntry>;
}

export interface ZctCartridgeEntry {
  readonly id: string;
  readonly name: string;
  readonly sha256: string;
  readonly mounted: boolean;
  readonly kind?: string | undefined;
}

export interface AppleFmRecapResult {
  readonly ok: boolean;
  readonly engine: string;
  readonly kind: string;
  readonly text: string;
  readonly clampedTokens?: number | undefined;
  readonly elapsedMs?: number | undefined;
  readonly reason?: string | undefined;
}

export interface DragoonCompactResult {
  readonly ok: boolean;
  readonly text?: string | undefined;
  readonly reason?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly tokensPerSec?: number | undefined;
  readonly totalMs?: number | undefined;
}

export const DEFAULT_MODEL_ADMISSION_ARGS = {
  workingSetBytes: 112 * 1024 * 1024,
  kvBytesPerToken: 16 * 1024,
  requestedCtxTokens: 4096,
  reserveBytes: 128 * 1024 * 1024,
} as const;

let sharedLocalAi: PsiLocalAI | undefined;

export function getPsiLocalAI(): PsiLocalAI {
  if (sharedLocalAi === undefined) {
    sharedLocalAi = new PsiLocalAI();
  }
  return sharedLocalAi;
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

function parseJsonStrict<T>(raw: string, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `PsiLocalAI.${context} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function normalizePreferredBackend(value: unknown): ZealotBackendPreference {
  if (value === 1 || value === "metal") return 1;
  if (value === 2 || value === "neon") return 2;
  return 0;
}

function normalizeVerdictFromCode(code: number): string {
  switch (code) {
    case 0:
      return "admitted";
    case 1:
      return "refused_headroom";
    case 2:
      return "refused_thermal";
    default:
      return "bad_input";
  }
}

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB (${Math.round(mb)} MB)`;
  }
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function thermalStateLabel(state: number): string {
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
      return `State ${state}`;
  }
}

export function backendBadgeLabel(activeBackendId: string | undefined): "METAL" | "NEON" | "VULKAN" {
  const lower = (activeBackendId ?? "").toLowerCase();
  if (lower.includes("metal")) return "METAL";
  if (lower.includes("vulkan")) return "VULKAN";
  return "NEON";
}

function buildDefaultModels(pins?: ExpectedModelPins): ReadonlyArray<LocalModelEntry> {
  return [
    {
      id: "zealot-q8",
      name: "Zealot-Q8",
      format: "ZQ8V0001",
      installed: false,
      loaded: false,
      pinned: Boolean(pins?.zealotZq8Sha256),
      expectedSha256: pins?.zealotZq8Sha256 ?? "",
    },
    {
      id: "dragoon-compact-300m",
      name: "Dragoon-Compact-300M",
      format: "DQ8V0001",
      installed: false,
      loaded: false,
      pinned: Boolean(pins?.dragoonDq8Sha256),
      expectedSha256: pins?.dragoonDq8Sha256 ?? "",
    },
    {
      id: "qwen3-q8",
      name: "Qwen3-Q8",
      format: "GGUF",
      installed: false,
      loaded: false,
      pinned: Boolean(pins?.qwen3GgufSha256),
      expectedSha256: pins?.qwen3GgufSha256 ?? "",
    },
  ];
}

function normalizeModelEntry(raw: unknown, index: number): LocalModelEntry {
  const rec = asRecord(raw);
  const id = asString(rec.id, `model-${index}`);
  const name = asString(rec.name, id);
  const format = asString(rec.format, "BIN");
  const expectedSha256 = asString(rec.expectedSha256 ?? rec.pinSha256 ?? rec.sha256, "");
  const actualSha256 = typeof rec.actualSha256 === "string" ? rec.actualSha256 : undefined;
  const installed = asBoolean(rec.installed ?? rec.present, false);
  const loaded = asBoolean(rec.loaded, false);
  const pinned = asBoolean(
    rec.pinned ?? rec.pinVerified,
    expectedSha256.length > 0 && (!actualSha256 || actualSha256 === expectedSha256),
  );
  const sizeBytes = typeof rec.sizeBytes === "number" ? rec.sizeBytes : undefined;
  const path = typeof rec.path === "string" ? rec.path : undefined;
  return {
    id,
    name,
    format,
    installed,
    loaded,
    pinned,
    expectedSha256,
    actualSha256,
    sizeBytes,
    path,
  };
}

class LocalAiRuntime {
  getHardwareCapabilities(): HardwareCapabilities {
    const raw = parseJsonStrict<unknown>(
      getPsiLocalAI().getHardwareCapabilitiesJson(),
      "getHardwareCapabilitiesJson",
    );
    const rec = asRecord(raw);
    const pinsRec = asRecord(rec.expectedPins);
    return {
      platform: asString(rec.platform, "unknown"),
      deviceName: asString(rec.deviceName, "Mobile Device"),
      activeBackendId: asString(rec.activeBackendId, "neon"),
      preferredBackend: normalizePreferredBackend(rec.preferredBackend),
      metalAvailable: asBoolean(rec.metalAvailable, false),
      vulkanAvailable: asBoolean(rec.vulkanAvailable, false),
      vulkan16BitStorage: asBoolean(rec.vulkan16BitStorage, false),
      appleFmAvailable: asBoolean(rec.appleFmAvailable, false),
      gpuGateOpen: asBoolean(rec.gpuGateOpen, true),
      bgDrainCount: asNumber(rec.bgDrainCount, 0),
      dirtyRssBytes: asNumber(rec.dirtyRssBytes, 0),
      availHeadroomBytes: asNumber(rec.availHeadroomBytes, 0),
      thermalState: asNumber(rec.thermalState, 0),
      zealotLoaded: asBoolean(rec.zealotLoaded, false),
      dragoonLoaded: asBoolean(rec.dragoonLoaded, false),
      mountedCartridgeCount: asNumber(rec.mountedCartridgeCount, 0),
      expectedPins: {
        zealotZq8Sha256: asString(pinsRec.zealotZq8Sha256, ""),
        dragoonDq8Sha256: asString(pinsRec.dragoonDq8Sha256, ""),
        qwen3GgufSha256: asString(pinsRec.qwen3GgufSha256, ""),
      },
    };
  }

  admitModelLoad(
    workingSetBytes: number,
    kvBytesPerToken: number,
    requestedCtxTokens: number,
    reserveBytes: number,
  ): ModelAdmissionReceipt {
    const raw = parseJsonStrict<unknown>(
      getPsiLocalAI().admitModelLoadJson(
        workingSetBytes,
        kvBytesPerToken,
        requestedCtxTokens,
        reserveBytes,
      ),
      "admitModelLoadJson",
    );
    const rec = asRecord(raw);
    const verdictCode = asNumber(rec.verdictCode, 3);
    return {
      verdictCode,
      verdict: asString(rec.verdict, normalizeVerdictFromCode(verdictCode)),
      budgetBytes: asNumber(rec.budgetBytes, 0),
      maxSafeCtx: asNumber(rec.maxSafeCtx, 0),
      escalateTier: asNumber(rec.escalateTier, 0),
      maxBgDrainMs: asNumber(rec.maxBgDrainMs, 150),
    };
  }

  async runBgFgDrainStress(
    cycles: number = 8,
    maxWaitMs: number = 150,
  ): Promise<BgFgDrainStressReceipt> {
    const json = await getPsiLocalAI().runBgFgDrainStressJson(cycles, maxWaitMs);
    const rec = asRecord(parseJsonStrict<unknown>(json, "runBgFgDrainStressJson"));
    const maxDrainMs = asNumber(rec.maxDrainMs, 0);
    const statusCode = asNumber(rec.statusCode ?? rec.rc, rec.ok === false ? -1 : 0);
    const ok = asBoolean(rec.ok, statusCode === 0);
    const passed = asBoolean(rec.passed, ok && maxDrainMs <= maxWaitMs);
    return {
      ok,
      passed,
      cycles: asNumber(rec.cycles, cycles),
      maxWaitMs: asNumber(rec.maxWaitMs, maxWaitMs),
      maxDrainMs,
      bgDrainCount: asNumber(rec.bgDrainCount, 0),
      gpuGateOpen: asBoolean(rec.gpuGateOpen, true),
      statusCode,
      error: typeof rec.error === "string" ? rec.error : undefined,
    };
  }

  setPreferredBackend(backend: ZealotBackendPreference): void {
    getPsiLocalAI().setPreferredBackend(backend);
  }

  notifyBackgroundDrain(maxWaitMs: number = 150): number {
    return getPsiLocalAI().notifyBackgroundDrain(maxWaitMs);
  }

  notifyForegroundResume(): void {
    getPsiLocalAI().notifyForegroundResume();
  }

  getLocalModelsInventory(expectedPins?: ExpectedModelPins): LocalModelsInventory {
    const parsed = parseJsonStrict<unknown>(
      getPsiLocalAI().getLocalModelsInventoryJson(),
      "getLocalModelsInventoryJson",
    );
    if (Array.isArray(parsed)) {
      const models = parsed.map((item, idx) => normalizeModelEntry(item, idx));
      return {
        modelsDir: "Documents/models",
        models: models.length > 0 ? models : buildDefaultModels(expectedPins),
      };
    }
    const rec = asRecord(parsed);
    const rawList = Array.isArray(rec.models)
      ? rec.models
      : Array.isArray(rec.items)
        ? rec.items
        : [];
    const models = rawList.map((item, idx) => normalizeModelEntry(item, idx));
    return {
      modelsDir: asString(rec.modelsDir, "Documents/models"),
      models: models.length > 0 ? models : buildDefaultModels(expectedPins),
    };
  }

  listCartridges(): ReadonlyArray<ZctCartridgeEntry> {
    const parsed = parseJsonStrict<unknown>(
      getPsiLocalAI().listCartridgesJson(),
      "listCartridgesJson",
    );
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(asRecord(parsed).cartridges)
        ? (asRecord(parsed).cartridges as unknown[])
        : [];
    return list.map((item, idx) => {
      const rec = asRecord(item);
      return {
        id: asString(rec.id ?? rec.cartridgeId, `zct-${idx}`),
        name: asString(rec.name ?? rec.id, `Cartridge ${idx + 1}`),
        sha256: asString(rec.sha256, ""),
        mounted: asBoolean(rec.mounted, true),
        kind: typeof rec.kind === "string" ? rec.kind : undefined,
      };
    });
  }

  async generateAppleFmRecap(
    kind: string,
    prompt: string,
    maxTokens: number = 96,
  ): Promise<AppleFmRecapResult> {
    const json = await getPsiLocalAI().generateAppleFmRecapJson(kind, prompt, maxTokens);
    const rec = asRecord(parseJsonStrict<unknown>(json, "generateAppleFmRecapJson"));
    const ok = asBoolean(rec.ok, typeof rec.text === "string" && rec.text.length > 0);
    return {
      ok,
      engine: asString(rec.engine ?? rec.backend, ok ? "apple_foundation_models" : "refused"),
      kind: asString(rec.kind, kind),
      text: asString(rec.text ?? rec.recap ?? rec.output, ""),
      clampedTokens:
        typeof rec.clampedTokens === "number"
          ? rec.clampedTokens
          : typeof rec.maxTokens === "number"
            ? rec.maxTokens
            : undefined,
      elapsedMs: typeof rec.elapsedMs === "number" ? rec.elapsedMs : undefined,
      reason: typeof rec.reason === "string" ? rec.reason : typeof rec.error === "string" ? rec.error : undefined,
    };
  }

  async compactWithDragoon(
    goal: string,
    toolOutput: string,
    maxTokens: number = 96,
  ): Promise<DragoonCompactResult> {
    const json = await getPsiLocalAI().compactWithDragoonJson(goal, toolOutput, maxTokens);
    const rec = asRecord(parseJsonStrict<unknown>(json, "compactWithDragoonJson"));
    return {
      ok: asBoolean(rec.ok, false),
      text: typeof rec.text === "string" ? rec.text : undefined,
      reason: typeof rec.reason === "string" ? rec.reason : typeof rec.error === "string" ? rec.error : undefined,
      inputTokens: typeof rec.inputTokens === "number" ? rec.inputTokens : undefined,
      outputTokens: typeof rec.outputTokens === "number" ? rec.outputTokens : undefined,
      tokensPerSec: typeof rec.tokensPerSec === "number" ? rec.tokensPerSec : undefined,
      totalMs: typeof rec.totalMs === "number" ? rec.totalMs : undefined,
    };
  }
}

export const localAi = new LocalAiRuntime();
