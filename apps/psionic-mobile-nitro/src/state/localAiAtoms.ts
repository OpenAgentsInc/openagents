import * as Atom from "effect/reactivity/Atom";
import {
  fenix,
  getFenixBuiltinSamplePayload,
  type FenixBuiltinCoreId,
  type FenixCartridgeEntry,
  type FenixCoreExecResult,
  type FenixStatus,
} from "../runtime/fenix.ts";
import {
  DEFAULT_MODEL_ADMISSION_ARGS,
  localAi,
  type AppleFmRecapResult,
  type BgFgDrainStressReceipt,
  type HardwareCapabilities,
  type LocalModelEntry,
  type ModelAdmissionReceipt,
  type ZealotBackendPreference,
} from "../runtime/localAi.ts";
import {
  INITIAL_VOICE_STATE,
  voiceCall,
  type VoiceRuntimeState,
} from "../runtime/voiceCall.ts";
import { waveN2Registry } from "./atoms.ts";
import { composerDraftAtom } from "./workbenchAtoms.ts";

// ---- Wave N4 Local AI, Fenix & Voice Atoms (shared waveN2Registry) ----

export const hwCapabilitiesAtom = Atom.keepAlive(
  Atom.make<HardwareCapabilities | null>(null),
);
export const modelAdmissionAtom = Atom.keepAlive(
  Atom.make<ModelAdmissionReceipt | null>(null),
);
export const drainStressResultAtom = Atom.keepAlive(
  Atom.make<BgFgDrainStressReceipt | null>(null),
);
export const localModelsAtom = Atom.keepAlive(
  Atom.make<ReadonlyArray<LocalModelEntry>>([]),
);
export const appleFmRecapAtom = Atom.keepAlive(
  Atom.make<AppleFmRecapResult | null>(null),
);
export const fenixStatusAtom = Atom.keepAlive(Atom.make<FenixStatus | null>(null));
export const fenixCartridgesAtom = Atom.keepAlive(
  Atom.make<ReadonlyArray<FenixCartridgeEntry>>([]),
);
export const fenixLastReceiptAtom = Atom.keepAlive(
  Atom.make<FenixCoreExecResult | null>(null),
);
export const voiceStateAtom = Atom.keepAlive(
  Atom.make<VoiceRuntimeState>(INITIAL_VOICE_STATE),
);
export const voiceTranscriptAtom = Atom.keepAlive(Atom.make<string>(""));
export const gymBusyAtom = Atom.keepAlive(Atom.make<boolean>(false));
export const gymErrorAtom = Atom.keepAlive(Atom.make<string | null>(null));

let voiceUnsubscribe: (() => void) | undefined;

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function ensureVoiceSubscription(): void {
  if (voiceUnsubscribe !== undefined) return;
  voiceUnsubscribe = voiceCall.subscribe((next) => {
    waveN2Registry.set(voiceStateAtom, next);
  });
}

function refreshHardwareAndModels(): HardwareCapabilities | null {
  try {
    const hw = localAi.getHardwareCapabilities();
    waveN2Registry.set(hwCapabilitiesAtom, hw);
    try {
      const inventory = localAi.getLocalModelsInventory(hw.expectedPins);
      waveN2Registry.set(localModelsAtom, inventory.models);
    } catch {
      // Keep previous model inventory if scan fails transiently
    }
    return hw;
  } catch (err) {
    waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
    return null;
  }
}

function refreshFenixInventory(): void {
  try {
    const status = fenix.getStatus();
    waveN2Registry.set(fenixStatusAtom, status);
  } catch (err) {
    if (!waveN2Registry.get(gymErrorAtom)) {
      waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
    }
  }
  try {
    const cartridges = fenix.listCartridges();
    waveN2Registry.set(fenixCartridgesAtom, cartridges);
  } catch {
    // Non-fatal if cartridge listing unavailable
  }
}

/**
 * Bootstraps or refreshes all Wave N4 on-device AI, Fenix WASI, and Voice capabilities.
 */
export async function bootstrapLocalAiState(): Promise<void> {
  ensureVoiceSubscription();
  waveN2Registry.set(gymErrorAtom, null);
  refreshHardwareAndModels();
  refreshFenixInventory();
  try {
    await voiceCall.checkCapabilities();
  } catch {
    // Voice capability errors are surfaced inside voiceStateAtom.lastError
  }
}

export function selectZealotBackend(backend: ZealotBackendPreference): void {
  waveN2Registry.set(gymErrorAtom, null);
  try {
    localAi.setPreferredBackend(backend);
    refreshHardwareAndModels();
  } catch (err) {
    waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
  }
}

export async function runDrainStressBenchmark(
  cycles: number = 8,
  maxWaitMs: number = 150,
): Promise<BgFgDrainStressReceipt | null> {
  waveN2Registry.set(gymBusyAtom, true);
  waveN2Registry.set(gymErrorAtom, null);
  try {
    const receipt = await localAi.runBgFgDrainStress(cycles, maxWaitMs);
    waveN2Registry.set(drainStressResultAtom, receipt);
    refreshHardwareAndModels();
    return receipt;
  } catch (err) {
    waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
    return null;
  } finally {
    waveN2Registry.set(gymBusyAtom, false);
  }
}

export function checkDefaultModelAdmission(): ModelAdmissionReceipt | null {
  waveN2Registry.set(gymErrorAtom, null);
  try {
    const receipt = localAi.admitModelLoad(
      DEFAULT_MODEL_ADMISSION_ARGS.workingSetBytes,
      DEFAULT_MODEL_ADMISSION_ARGS.kvBytesPerToken,
      DEFAULT_MODEL_ADMISSION_ARGS.requestedCtxTokens,
      DEFAULT_MODEL_ADMISSION_ARGS.reserveBytes,
    );
    waveN2Registry.set(modelAdmissionAtom, receipt);
    refreshHardwareAndModels();
    return receipt;
  } catch (err) {
    waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
    return null;
  }
}

export async function runAppleFmRecapDemo(): Promise<AppleFmRecapResult | null> {
  waveN2Registry.set(gymBusyAtom, true);
  waveN2Registry.set(gymErrorAtom, null);
  const samplePrompt = [
    "Session: Psionic Code Mobile Nitro UI Wave N4 verification.",
    "Changes: Wired PsiLocalAI Metal/NEON jetsam admission, 150 ms BG/FG GPU drain gate,",
    "Fenix Class-E deterministic WASI sandbox receipts, and 120 Hz duplex on-device dictation.",
    "Summarize the mobile runtime readiness in two concise sentences.",
  ].join(" ");
  try {
    const recap = await localAi.generateAppleFmRecap("session_recap", samplePrompt, 96);
    waveN2Registry.set(appleFmRecapAtom, recap);
    return recap;
  } catch (err) {
    waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
    return null;
  } finally {
    waveN2Registry.set(gymBusyAtom, false);
  }
}

export async function runFenixCoreDemo(
  coreId: FenixBuiltinCoreId,
): Promise<FenixCoreExecResult | null> {
  waveN2Registry.set(gymBusyAtom, true);
  waveN2Registry.set(gymErrorAtom, null);
  try {
    const payload = getFenixBuiltinSamplePayload(coreId);
    const result = await fenix.runBuiltinCore(coreId, payload);
    waveN2Registry.set(fenixLastReceiptAtom, result);
    refreshFenixInventory();
    return result;
  } catch (err) {
    waveN2Registry.set(gymErrorAtom, toErrorMessage(err));
    return null;
  } finally {
    waveN2Registry.set(gymBusyAtom, false);
  }
}

export async function toggleVoiceDictation(): Promise<void> {
  ensureVoiceSubscription();
  const current = waveN2Registry.get(voiceStateAtom);
  if (current.phase === "transcribing") {
    return;
  }
  if (current.phase === "listening" || current.phase === "preparing") {
    const result = await voiceCall.stopAndTranscribe();
    if (result.text.length > 0) {
      waveN2Registry.set(voiceTranscriptAtom, result.text);
    }
    return;
  }
  await voiceCall.startDictation({ allowBluetooth: true });
}

export async function cancelVoiceDictation(): Promise<void> {
  ensureVoiceSubscription();
  await voiceCall.cancelDictation();
}

export function sendVoiceTranscriptToComposer(overrideText?: string): boolean {
  const transcript = (overrideText ?? waveN2Registry.get(voiceTranscriptAtom)).trim();
  if (transcript.length === 0) return false;
  const existing = waveN2Registry.get(composerDraftAtom).trim();
  const nextDraft = existing.length > 0 ? `${existing}\n${transcript}` : transcript;
  waveN2Registry.set(composerDraftAtom, nextDraft);
  return true;
}
