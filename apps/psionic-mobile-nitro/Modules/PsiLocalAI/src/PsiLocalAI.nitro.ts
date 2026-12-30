import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/PsiLocalAI";

/**
 * Native On-Device AI runtime exposing OpenAgents' C11 + Metal/NEON/Vulkan engines:
 * - FeZealotQ8 (`pmc_zealot.c` + `pmc_zealot_metal.m` + `#authority zealot_gym_bundle.c`)
 * - Hardware Jetsam & Thermal Admission (`pmc_mhp_admit_model_load`)
 * - Background GPU Drain Stress Verification (`pmc_zealot_run_bg_fg_stress`, <= 150 ms)
 * - Dragoon-Compact-300M (`pmc_dragoon.c` + `dragoon_dq8.c`)
 * - `#authority`-gated Apple `FoundationModels` Recap (`pmc_afmi_*`)
 */
@iOS({ language: "swift", implementation: { className: "HybridPsiLocalAI" } })
@Android({ language: "kotlin", implementation: { className: "HybridPsiLocalAI" } })
export declare class PsiLocalAI extends HybridObject {
  public constructor();

  /**
   * Returns JSON `{ platform, deviceName, activeBackendId, preferredBackend, metalAvailable,
   * vulkanAvailable, vulkan16BitStorage, appleFmAvailable, gpuGateOpen, bgDrainCount,
   * dirtyRssBytes, availHeadroomBytes, thermalState, zealotLoaded, dragoonLoaded,
   * mountedCartridgeCount, expectedPins: { zealotZq8Sha256, dragoonDq8Sha256, qwen3GgufSha256 } }`.
   */
  getHardwareCapabilitiesJson(): string;

  /**
   * Runs `#authority mobile-hw-policy.coax` (`pmc_mhp_admit_model_load`) and returns JSON
   * `{ verdictCode, verdict, budgetBytes, maxSafeCtx, escalateTier, maxBgDrainMs }`.
   */
  admitModelLoadJson(
    workingSetBytes: number,
    kvBytesPerToken: number,
    requestedCtxTokens: number,
    reserveBytes: number,
  ): string;

  /**
   * Executes `cycles` native C11/Metal background-drain -> foreground-resume cycles verifying
   * every GPU drain completes within `maxWaitMs` (default `150 ms`). Returns JSON receipt.
   */
  runBgFgDrainStressJson(cycles: number, maxWaitMs: number): Promise<string>;

  /** Sets preferred Zealot backend (`0 = auto`, `1 = metal`, `2 = neon`). */
  setPreferredBackend(backend: number): void;

  /** Drains in-flight GPU work for iOS/Android backgrounding (`0xdead10cc` safe). Returns drain count. */
  notifyBackgroundDrain(maxWaitMs: number): number;

  /** Re-opens GPU submission gate after foreground resume. */
  notifyForegroundResume(): void;

  /** Scans `Documents/models/` for installed Zealot/Dragoon/Qwen3 weights and returns JSON inventory. */
  getLocalModelsInventoryJson(): string;

  /** Lists mounted `ZCT1 v2` cartridges via `pmc_zealot_list_cartridges_json`. */
  listCartridgesJson(): string;

  /**
   * Runs Zealot multi-head inference (`pmc_zealot_probe_json`) when loaded, or returns a
   * structured `{ ok: false, reason: "weights_not_loaded" }` JSON response.
   */
  probeZealotJson(requestJson: string): Promise<string>;

  /**
   * Runs `#authority apple-fm-inproc.coax` (`pmc_afmi_*`) gated recap using Apple
   * `FoundationModels` on iOS 26+ (or deterministic extractive fallback). Strictly refuses
   * non-`generate` / safety-gate / routing ops.
   */
  generateAppleFmRecapJson(kind: string, prompt: string, maxTokens: number): Promise<string>;

  /**
   * Runs Dragoon-Compact-300M (`pmc_dragoon_compact`) on `toolOutput` when loaded, or returns a
   * structured `{ ok: false, reason: "dragoon_not_loaded" }` JSON response.
   */
  compactWithDragoonJson(goal: string, toolOutput: string, maxTokens: number): Promise<string>;
}
