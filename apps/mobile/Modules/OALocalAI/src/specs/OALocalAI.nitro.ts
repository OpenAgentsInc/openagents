import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OALocalAI";

/**
 * Optional On-Device Local AI Nitro Module (`app-oalocalai`, HybridObject `OALocalAI`):
 * - Phase 1: Zero-download Apple `FoundationModels` on iOS 26+ strictly `#authority`-gated
 *   (`coax/apple-fm-inproc.coax`) to thread recap and session title generation (never routing
 *   or safety gates).
 * - Phase 2: `#authority` hardware Jetsam/thermal admission (`coax/mobile-hw-policy.coax`),
 *   opt-in weight inventory & SHA-256 verification under `Documents/models/`, FeZealotQ8
 *   (`pmc_zealot.c` + Metal/NEON/Vulkan) dictation cleanup, Dragoon-Compact-300M
 *   (`pmc_dragoon.c` + `dragoon_dq8.c`) tool-output compaction, and `<= 150 ms` background
 *   GPU drain (`0xdead10cc` safe).
 */
@iOS({ language: "swift", implementation: { className: "HybridOALocalAI" } })
@Android({ language: "kotlin", implementation: { className: "HybridOALocalAI" } })
export declare class OALocalAI extends HybridObject {
  public constructor();

  // MARK: - Phase 1: Zero-download Apple FoundationModels (iOS 26+)

  /** Returns true when Apple `FoundationModels` is admitted and available on-device (iOS 26+). */
  isAppleFoundationModelsAvailable(): boolean;

  /**
   * Generates a concise offline thread recap using `#authority`-gated Apple `FoundationModels`
   * on iOS 26+ (or deterministic extractive fallback). Never used for routing or safety gates.
   * Returns JSON `{ schema, ok, engine, kind, text, clampedTokens, elapsedMs, reason? }`.
   */
  summarizeThreadLocally(transcriptText: string): Promise<string>;

  /**
   * Generates a concise offline session title from `firstPrompt` using `#authority`-gated
   * Apple `FoundationModels` on iOS 26+ (or deterministic extractive fallback).
   * Returns JSON `{ schema, ok, engine, kind, text, clampedTokens, elapsedMs, reason? }`.
   */
  generateTitleLocally(firstPrompt: string): Promise<string>;

  /**
   * Direct `#authority apple-fm-inproc.coax` (`pmc_afmi_*`) recap endpoint with explicit kind
   * allowlist enforcement (refuses `safety-gate`, `routing`, `approval-gate`, etc.).
   */
  generateAppleFmRecapJson(kind: string, prompt: string, maxTokens: number): Promise<string>;

  // MARK: - Phase 2: Hardware Admission, Weight Verification, Zealot & Dragoon

  /**
   * Runs `#authority mobile-hw-policy.coax` (`pmc_mhp_admit_model_load`) using `modelBytes`,
   * `thermalState` (pass `-1` to sample OS thermal state), and `freeRamBytes` (pass `<= 0` to
   * sample OS Jetsam headroom). Returns JSON `{ admitted, verdictCode, verdict, budgetBytes,
   * maxSafeCtx, escalateTier, escalateTierLabel, maxBgDrainMs }`.
   */
  checkHardwareAdmission(
    modelBytes: number,
    thermalState: number,
    freeRamBytes: number,
  ): string;

  /**
   * Scans `Documents/models/` (iOS) / `filesDir/models/` (Android) for opt-in Zealot-Q8,
   * Dragoon-Compact-300M, and cartridge files. Returns JSON inventory.
   */
  getInstalledLocalModels(): string;

  /**
   * Streams SHA-256 of the file at `path` and verifies constant-time equality with
   * `expectedSha256`. Returns JSON `{ ok, verified, path, expectedSha256, actualSha256,
   * sizeBytes, reason? }`.
   */
  verifyModelWeightSha256(path: string, expectedSha256: string): Promise<string>;

  /**
   * Removes installed weight files for `packId` (`"zealot-q8"` | `"dragoon-compact-300m"`)
   * from `Documents/models/` and unloads active native handles. Returns JSON `{ ok, packId,
   * removedFiles, freedBytes, reason? }`.
   */
  removeLocalModel(packId: string): Promise<string>;

  /**
   * Cleans dictated voice text offline using FeZealotQ8 `dictation-clean` cartridge when loaded,
   * or deterministic filler/punctuation cleanup when weights are not loaded.
   * Returns JSON `{ ok, engine, text, changed, latencyMs, reason? }`.
   */
  cleanDictationLocally(rawText: string): Promise<string>;

  /**
   * Compacts verbose tool output offline using Dragoon-Compact-300M (`pmc_dragoon_compact`)
   * when loaded, or returns `{ ok: false, engine: "unloaded", reason: "dragoon_not_loaded" }`.
   */
  compactToolOutputLocally(rawOutput: string, maxChars: number): Promise<string>;

  /**
   * Drains in-flight Metal/Vulkan GPU submissions on app backgrounding, strictly clamped to
   * `<= 150 ms` (`pmc_mhp_max_bg_drain_ms()`) to prevent iOS `0xdead10cc` termination.
   * Returns cumulative drain count.
   */
  notifyBackgroundDrain(timeoutMs: number): number;

  /** Re-opens GPU submission gate after foreground resume. */
  notifyForegroundResume(): void;

  // MARK: - Supporting Hardware & Diagnostic APIs

  /** Returns JSON hardware capability snapshot (`platform`, `deviceName`, backends, RAM, pins). */
  getHardwareCapabilitiesJson(): string;

  /** Sets preferred Zealot backend (`0 = auto`, `1 = metal`, `2 = neon`). */
  setPreferredBackend(backend: number): void;

  /** Runs `cycles` native background-drain -> foreground-resume cycles verifying `<= 150 ms`. */
  runBgFgDrainStressJson(cycles: number, maxWaitMs: number): Promise<string>;

  /** Lists mounted `ZCT1 v2` cartridges via `pmc_zealot_list_cartridges_json`. */
  listCartridgesJson(): string;

  /** Runs Zealot multi-head inference (`pmc_zealot_probe_json`) when loaded. */
  probeZealotJson(requestJson: string): Promise<string>;
}
