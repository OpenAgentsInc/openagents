import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  admitAppleFmRequest,
  APPLE_FM_MAX_PROMPT_BYTES,
  buildCompactTranscriptText,
  checkModelLoadAdmission,
  clampBackgroundDrainTimeoutMs,
  cleanDictatedTextOffline,
  compactToolOutputOffline,
  DEFAULT_LOCAL_AI_PREFS,
  drainLocalAiOnBackground,
  evaluateMobileHwAdmissionPolicy,
  generateOfflineSessionTitle,
  generateOfflineThreadRecap,
  getLocalAiStatusSnapshot,
  LOCAL_AI_PREFS_KEY,
  LOCAL_MODEL_PACKS,
  loadLocalAiPrefs,
  MAX_BACKGROUND_GPU_DRAIN_MS,
  registerOALocalAIBridge,
  removeLocalModelPack,
  resetLocalAiStateForTests,
  setLocalAiStorageForTests,
  updateLocalAiPrefs,
  verifyInstalledModelWeight,
  type LocalAiStorageAdapter,
  type OALocalAINativeBridge,
} from "./localAi.ts";
import type { TranscriptEntry } from "./transcriptParser.ts";

function createMemoryStorage(): LocalAiStorageAdapter & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key),
    setItem: (key, value) => {
      map.set(key, value);
    },
    deleteItem: (key) => {
      map.delete(key);
    },
  };
}

function createMockNativeBridge(
  overrides: Partial<OALocalAINativeBridge> = {},
): OALocalAINativeBridge {
  return {
    isAppleFoundationModelsAvailable: vi.fn(() => true),
    summarizeThreadLocally: vi.fn(async (transcriptText: string) =>
      JSON.stringify({
        schema: "oa-apple-fm-recap",
        ok: true,
        engine: "apple_foundation_models",
        kind: "thread_recap",
        text: `Recap: ${transcriptText.slice(0, 48)}`,
        clampedTokens: 96,
        elapsedMs: 12.4,
      }),
    ),
    generateTitleLocally: vi.fn(async (firstPrompt: string) =>
      JSON.stringify({
        schema: "oa-apple-fm-recap",
        ok: true,
        engine: "apple_foundation_models",
        kind: "recap",
        text: `Fix ${firstPrompt.split(" ").slice(0, 3).join(" ")}`,
        clampedTokens: 24,
        elapsedMs: 8.1,
      }),
    ),
    generateAppleFmRecapJson: vi.fn(async (kind: string) =>
      JSON.stringify({
        ok: false,
        engine: "refused",
        reason: "non_gate_law_violation",
        kind,
      }),
    ),
    checkHardwareAdmission: vi.fn(
      (modelBytes: number, thermalState: number, freeRamBytes: number) => {
        const res = evaluateMobileHwAdmissionPolicy(
          modelBytes,
          thermalState >= 0 ? thermalState : 0,
          freeRamBytes > 0 ? freeRamBytes : 2 * 1024 * 1024 * 1024,
        );
        return JSON.stringify(res);
      },
    ),
    getInstalledLocalModels: vi.fn(() =>
      JSON.stringify({
        modelsDir: "/var/mobile/Documents/models",
        models: LOCAL_MODEL_PACKS.map((p) => ({
          id: p.id,
          name: p.name,
          format: p.format,
          installed: false,
          loaded: false,
          pinned: true,
          expectedSha256: p.expectedSha256,
          expectedBytes: p.expectedBytes,
        })),
        totalInstalledBytes: 0,
      }),
    ),
    verifyModelWeightSha256: vi.fn(async (path: string, expectedSha256: string) =>
      JSON.stringify({
        ok: true,
        verified: true,
        path,
        expectedSha256,
        actualSha256: expectedSha256,
        sizeBytes: 95_171_520,
        reason: "verified",
      }),
    ),
    removeLocalModel: vi.fn(async (packId: string) =>
      JSON.stringify({ ok: true, packId, removedFiles: 1, freedBytes: 95_171_520 }),
    ),
    cleanDictationLocally: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        engine: "zealot_q8",
        text: "Run pnpm test on the local AI module.",
        changed: true,
        latencyMs: 6.2,
      }),
    ),
    compactToolOutputLocally: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        engine: "dragoon_300m",
        text: "PASS localAi.test.ts (18 tests)",
        inputTokens: 420,
        outputTokens: 12,
        totalMs: 41.5,
      }),
    ),
    notifyBackgroundDrain: vi.fn(() => 1),
    notifyForegroundResume: vi.fn(() => undefined),
    getHardwareCapabilitiesJson: vi.fn(() =>
      JSON.stringify({
        platform: "ios",
        deviceName: "Apple A19 Pro GPU",
        activeBackendId: "metal",
        preferredBackend: 0,
        metalAvailable: true,
        vulkanAvailable: false,
        appleFmAvailable: true,
        gpuGateOpen: true,
        bgDrainCount: 0,
        dirtyRssBytes: 64 * 1024 * 1024,
        availHeadroomBytes: 2 * 1024 * 1024 * 1024,
        thermalState: 0,
        zealotLoaded: false,
        dragoonLoaded: false,
        maxBgDrainMs: 150,
      }),
    ),
    setPreferredBackend: vi.fn(() => undefined),
    runBgFgDrainStressJson: vi.fn(async () => JSON.stringify({ ok: true, passed: true })),
    listCartridgesJson: vi.fn(() => JSON.stringify({ ok: true, cartridges: [] })),
    probeZealotJson: vi.fn(async () => JSON.stringify({ ok: false, reason: "weights_not_loaded" })),
    ...overrides,
  };
}

const SAMPLE_ENTRIES: ReadonlyArray<TranscriptEntry> = [
  {
    kind: "user",
    id: "u1",
    turnNumber: 1,
    text: "Fix the iOS Metal background drain timeout so 0xdead10cc never fires.",
  },
  {
    kind: "work_group",
    id: "w1",
    turnNumber: 1,
    summary: "Edited HybridOALocalAI.swift and ran vitest",
    totalDuration: "420ms",
    steps: [],
    additions: 14,
    deletions: 3,
  },
  {
    kind: "assistant",
    id: "a1",
    turnNumber: 1,
    text: "Clamped notifyBackgroundDrain to 150 ms via #authority mobile-hw-policy.",
    blocks: [],
  },
];

describe("localAi host runtime (Issue #16)", () => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    resetLocalAiStateForTests();
    storage = createMemoryStorage();
    setLocalAiStorageForTests(storage);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetLocalAiStateForTests();
  });

  it("defaults opt-in preference to disabled with zero side-effects or native calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const bridge = createMockNativeBridge();
    registerOALocalAIBridge(bridge);
    // Reset instantiation flag so we prove disabled paths do not wake native bridge.
    resetLocalAiStateForTests();
    setLocalAiStorageForTests(storage);

    expect(loadLocalAiPrefs()).toEqual(DEFAULT_LOCAL_AI_PREFS);
    expect(loadLocalAiPrefs().enabled).toBe(false);

    const recap = await generateOfflineThreadRecap(SAMPLE_ENTRIES);
    expect(recap.ok).toBe(false);
    expect(recap.engine).toBe("disabled");
    expect(recap.reason).toBe("local_ai_disabled");

    const title = await generateOfflineSessionTitle("Refactor Metal swapchain");
    expect(title.ok).toBe(false);
    expect(title.engine).toBe("disabled");
    expect(title.reason).toBe("local_ai_disabled");

    const dict = await cleanDictatedTextOffline("um uh run pnpm test");
    expect(dict.ok).toBe(true);
    expect(dict.engine).toBe("disabled");
    expect(dict.text).toBe("um uh run pnpm test");
    expect(dict.changed).toBe(false);

    const compact = await compactToolOutputOffline("long output...", 128);
    expect(compact.ok).toBe(false);
    expect(compact.engine).toBe("disabled");

    const drain = drainLocalAiOnBackground(150);
    expect(drain.drained).toBe(false);
    expect(drain.drainCount).toBe(0);

    expect(bridge.summarizeThreadLocally).not.toHaveBeenCalled();
    expect(bridge.generateTitleLocally).not.toHaveBeenCalled();
    expect(bridge.cleanDictationLocally).not.toHaveBeenCalled();
    expect(bridge.compactToolOutputLocally).not.toHaveBeenCalled();
    expect(bridge.notifyBackgroundDrain).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("persists opt-in preferences under openagents.local_ai_prefs.v1", () => {
    const updated = updateLocalAiPrefs({
      enabled: true,
      useAppleFoundationModels: true,
      allowCellularDownloads: true,
      preferredBackend: 1,
    });
    expect(updated.enabled).toBe(true);
    expect(storage.map.has(LOCAL_AI_PREFS_KEY)).toBe(true);
    expect(loadLocalAiPrefs()).toEqual(updated);
  });

  it("runs zero-network Apple FoundationModels thread recap and session title generation", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const bridge = createMockNativeBridge();
    registerOALocalAIBridge(bridge);
    updateLocalAiPrefs({ enabled: true, useAppleFoundationModels: true });

    const recap = await generateOfflineThreadRecap(SAMPLE_ENTRIES);
    expect(recap.ok).toBe(true);
    expect(recap.engine).toBe("apple_foundation_models");
    expect(recap.kind).toBe("thread_recap");
    expect(recap.text).toContain("Recap:");
    expect(bridge.summarizeThreadLocally).toHaveBeenCalledTimes(1);

    const title = await generateOfflineSessionTitle("Add offline Zealot dictation cleanup");
    expect(title.ok).toBe(true);
    expect(title.engine).toBe("apple_foundation_models");
    expect(title.title).toContain("Add offline Zealot");
    expect(bridge.generateTitleLocally).toHaveBeenCalledTimes(1);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enforces #authority apple-fm-inproc.coax non-gate law (refuses routing & safety gates)", () => {
    expect(admitAppleFmRequest("generate", "thread_recap", 256, 0).admitted).toBe(true);
    expect(admitAppleFmRequest("generate", "recap", 128, 1).admitted).toBe(true);
    expect(admitAppleFmRequest("availability", "", 0, 0).admitted).toBe(true);

    // Non-gate law: routing, safety, approval, classification hard-refused
    expect(admitAppleFmRequest("safety_gate", "thread_recap", 128, 0)).toEqual({
      admitted: false,
      reason: "non_gate_law_violation",
    });
    expect(admitAppleFmRequest("route", "recap", 128, 0)).toEqual({
      admitted: false,
      reason: "non_gate_law_violation",
    });
    expect(admitAppleFmRequest("generate", "safety-gate", 128, 0)).toEqual({
      admitted: false,
      reason: "non_gate_law_violation",
    });
    expect(admitAppleFmRequest("generate", "routing", 128, 0)).toEqual({
      admitted: false,
      reason: "non_gate_law_violation",
    });
    expect(admitAppleFmRequest("generate", "approval-gate", 128, 0)).toEqual({
      admitted: false,
      reason: "non_gate_law_violation",
    });

    // Thermal & prompt size caps
    expect(admitAppleFmRequest("generate", "thread_recap", 128, 2).admitted).toBe(false);
    expect(admitAppleFmRequest("generate", "thread_recap", 128, 3).admitted).toBe(false);
    expect(
      admitAppleFmRequest("generate", "thread_recap", APPLE_FM_MAX_PROMPT_BYTES + 1, 0).admitted,
    ).toBe(false);
    expect(admitAppleFmRequest("generate", "thread_recap", 0, 0).admitted).toBe(false);
  });

  it("caps compact transcript digest to <= 16,384 UTF-8 bytes", () => {
    const hugeEntries: Array<TranscriptEntry> = Array.from({ length: 400 }, (_, i) => ({
      kind: "assistant" as const,
      id: `a-${i}`,
      turnNumber: i + 1,
      text: "x".repeat(120),
      blocks: [],
    }));
    const digest = buildCompactTranscriptText(hugeEntries);
    expect(new TextEncoder().encode(digest).length).toBeLessThanOrEqual(APPLE_FM_MAX_PROMPT_BYTES);
  });

  it("refuses hardware admission on low RAM or serious/critical thermal state", () => {
    const twoGiB = 2 * 1024 * 1024 * 1024;
    const oneGiB = 1024 * 1024 * 1024;
    const halfGiB = 512 * 1024 * 1024;

    // Healthy 2 GiB + nominal thermal admits both Zealot-Q8 and Dragoon-300M
    const zealotOk = checkModelLoadAdmission("zealot-q8", {
      thermalState: 0,
      freeRamBytes: twoGiB,
    });
    expect(zealotOk.admitted).toBe(true);
    expect(zealotOk.verdict).toBe("admitted");
    expect(zealotOk.escalateTier).toBe(0);
    expect(zealotOk.maxBgDrainMs).toBe(150);

    const dragoonOk = checkModelLoadAdmission("dragoon-compact-300m", {
      thermalState: 1,
      freeRamBytes: twoGiB,
    });
    expect(dragoonOk.admitted).toBe(true);
    expect(dragoonOk.verdict).toBe("admitted");

    // 512 MiB free RAM fails Jetsam 45% - 256 MiB floor for both packs
    const lowRamZealot = checkModelLoadAdmission("zealot-q8", {
      thermalState: 0,
      freeRamBytes: halfGiB,
    });
    expect(lowRamZealot.admitted).toBe(false);
    expect(lowRamZealot.verdict).toBe("refused_headroom");
    expect(lowRamZealot.escalateTierLabel).toBe("PairedHost");

    // 1 GiB free RAM admits Zealot-Q8 (~91 MB) but refuses Dragoon-300M (~291 MB)
    const oneGibZealot = checkModelLoadAdmission("zealot-q8", {
      thermalState: 0,
      freeRamBytes: oneGiB,
    });
    expect(oneGibZealot.admitted).toBe(true);

    const oneGibDragoon = checkModelLoadAdmission("dragoon-compact-300m", {
      thermalState: 0,
      freeRamBytes: oneGiB,
    });
    expect(oneGibDragoon.admitted).toBe(false);
    expect(oneGibDragoon.verdict).toBe("refused_headroom");

    // Serious (2) and critical (3) thermal states always refuse regardless of RAM
    const seriousThermal = checkModelLoadAdmission("zealot-q8", {
      thermalState: 2,
      freeRamBytes: twoGiB,
    });
    expect(seriousThermal.admitted).toBe(false);
    expect(seriousThermal.verdict).toBe("refused_thermal");
    expect(seriousThermal.budgetBytes).toBe(0);

    const criticalThermal = checkModelLoadAdmission("dragoon-compact-300m", {
      thermalState: 3,
      freeRamBytes: twoGiB,
    });
    expect(criticalThermal.admitted).toBe(false);
    expect(criticalThermal.verdict).toBe("refused_thermal");

    // Invalid inputs return bad_input
    const bad = evaluateMobileHwAdmissionPolicy(-1, 0, twoGiB);
    expect(bad.admitted).toBe(false);
    expect(bad.verdict).toBe("bad_input");
  });

  it("rejects SHA-256 verification mismatches and invalid pins", async () => {
    const validPin = LOCAL_MODEL_PACKS[0]!.expectedSha256;
    const wrongSha = "0".repeat(64);

    // 1. Rejects malformed expected SHA-256 before even touching native
    const bridge = createMockNativeBridge({
      verifyModelWeightSha256: vi.fn(async (path: string, expectedSha256: string) =>
        JSON.stringify({
          ok: false,
          verified: false,
          path,
          expectedSha256,
          actualSha256: wrongSha,
          sizeBytes: 1024,
          reason: "sha256_mismatch",
        }),
      ),
    });
    registerOALocalAIBridge(bridge);

    const invalidPinRes = await verifyInstalledModelWeight("/models/zealot.zq8", "not-a-sha");
    expect(invalidPinRes.verified).toBe(false);
    expect(invalidPinRes.reason).toBe("invalid_expected_sha256");
    expect(bridge.verifyModelWeightSha256).not.toHaveBeenCalled();

    // 2. Rejects digest mismatch cleanly
    const mismatchRes = await verifyInstalledModelWeight("/models/zealot.zq8", validPin);
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.verified).toBe(false);
    expect(mismatchRes.actualSha256).toBe(wrongSha);
    expect(mismatchRes.reason).toBe("sha256_mismatch");

    // 3. Defense-in-depth: rejects even if native claims verified=true with wrong actualSha256
    const lyingBridge = createMockNativeBridge({
      verifyModelWeightSha256: vi.fn(async (path: string, expectedSha256: string) =>
        JSON.stringify({
          ok: true,
          verified: true,
          path,
          expectedSha256,
          actualSha256: wrongSha,
          sizeBytes: 1024,
          reason: "verified",
        }),
      ),
    });
    registerOALocalAIBridge(lyingBridge);
    const defenseRes = await verifyInstalledModelWeight("/models/zealot.zq8", validPin);
    expect(defenseRes.verified).toBe(false);
    expect(defenseRes.ok).toBe(false);

    // 4. Accepts exact SHA-256 match
    const okBridge = createMockNativeBridge();
    registerOALocalAIBridge(okBridge);
    const okRes = await verifyInstalledModelWeight("/models/zealot.zq8", validPin);
    expect(okRes.ok).toBe(true);
    expect(okRes.verified).toBe(true);
    expect(okRes.actualSha256).toBe(validPin);
    expect(okRes.reason).toBe("verified");
  });

  it("enforces <= 150 ms background GPU drain budget (0xdead10cc protection)", () => {
    expect(clampBackgroundDrainTimeoutMs(500)).toBe(MAX_BACKGROUND_GPU_DRAIN_MS);
    expect(clampBackgroundDrainTimeoutMs(151)).toBe(150);
    expect(clampBackgroundDrainTimeoutMs(150)).toBe(150);
    expect(clampBackgroundDrainTimeoutMs(75)).toBe(75);
    expect(clampBackgroundDrainTimeoutMs(0)).toBe(150);
    expect(clampBackgroundDrainTimeoutMs(-20)).toBe(150);

    const bridge = createMockNativeBridge({
      notifyBackgroundDrain: vi.fn(() => 3),
    });
    registerOALocalAIBridge(bridge);
    updateLocalAiPrefs({ enabled: true });

    const drain = drainLocalAiOnBackground(999);
    expect(drain.drained).toBe(true);
    expect(drain.timeoutMs).toBeLessThanOrEqual(150);
    expect(drain.timeoutMs).toBe(150);
    expect(drain.drainCount).toBe(3);
    expect(drain.elapsedMs).toBeLessThanOrEqual(150);
    expect(bridge.notifyBackgroundDrain).toHaveBeenCalledWith(150);
  });

  it("runs Zealot dictation cleanup and Dragoon compaction with deterministic fallbacks", async () => {
    const bridge = createMockNativeBridge();
    registerOALocalAIBridge(bridge);
    updateLocalAiPrefs({ enabled: true });

    const dict = await cleanDictatedTextOffline("um uh run run pnpm test on the local AI module");
    expect(dict.ok).toBe(true);
    expect(dict.engine).toBe("zealot_q8");
    expect(dict.changed).toBe(true);

    const compact = await compactToolOutputOffline("verbose logs...", 256);
    expect(compact.ok).toBe(true);
    expect(compact.engine).toBe("dragoon_300m");
    expect(compact.text).toContain("PASS");

    // When native Dragoon reports unloaded, falls back to deterministic head+tail compaction
    const unloadedBridge = createMockNativeBridge({
      compactToolOutputLocally: vi.fn(async () =>
        JSON.stringify({ ok: false, engine: "unloaded", reason: "dragoon_not_loaded" }),
      ),
    });
    registerOALocalAIBridge(unloadedBridge);
    const longOutput = `${"HEAD_LINE\n".repeat(40)}TAIL_EXIT_CODE=1`;
    const fallbackCompact = await compactToolOutputOffline(longOutput, 140);
    expect(fallbackCompact.ok).toBe(true);
    expect(fallbackCompact.engine).toBe("deterministic_fallback");
    expect(fallbackCompact.text.startsWith("HEAD_LINE")).toBe(true);
    expect(fallbackCompact.text.endsWith("TAIL_EXIT_CODE=1")).toBe(true);

    // Deterministic dictation fallback without native bridge
    registerOALocalAIBridge(null);
    const fallbackDict = await cleanDictatedTextOffline("um uh check check git status");
    expect(fallbackDict.ok).toBe(true);
    expect(fallbackDict.engine).toBe("deterministic_fallback");
    expect(fallbackDict.text).toBe("Check git status.");
  });

  it("builds full status snapshot and supports 1-tap model removal", async () => {
    const bridge = createMockNativeBridge();
    registerOALocalAIBridge(bridge);
    updateLocalAiPrefs({ enabled: true });

    const snap = getLocalAiStatusSnapshot();
    expect(snap.nativeAvailable).toBe(true);
    expect(snap.appleFmAvailable).toBe(true);
    expect(snap.packs.length).toBe(2);
    expect(snap.packs[0]?.spec.id).toBe("zealot-q8");
    expect(snap.packs[0]?.admission.admitted).toBe(true);
    expect(snap.packs[1]?.spec.id).toBe("dragoon-compact-300m");
    expect(snap.packs[1]?.admission.admitted).toBe(true);

    const rm = await removeLocalModelPack("zealot-q8");
    expect(rm.ok).toBe(true);
    expect(rm.removedFiles).toBe(1);
    expect(rm.freedBytes).toBe(95_171_520);
  });
});
