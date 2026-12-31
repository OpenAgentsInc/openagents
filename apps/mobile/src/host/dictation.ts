import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";

/**
 * Composer voice dictation controller (`hold-to-dictate` & `tap-to-dictate`).
 *
 * Strictly composer speech-to-text dictation — NO live duplex voice calls.
 * Pipeline:
 *   1. Microphone permission check/request + audio session configuration
 *   2. Native capture via `OAVoice` (`app-oavoice`) with live dBFS -> [0, 1] metering
 *   3. On-device ASR fast path (Apple `SpeechTranscriber` on iOS 26+, Android offline `SpeechRecognizer`)
 *   4. Fallback 16 kHz mono s16le PCM upload to paired host or OpenAgents STT (`/api/v1/tools/audio/stt`)
 *   5. Draft insertion preserving existing composer draft text
 *   6. Guaranteed temp file cleanup & audio session deactivation in `finally`
 */

export type VoicePermissionState = "granted" | "denied" | "undetermined";

export type DictationMode = "hold" | "tap";

export type DictationPhase = "idle" | "preparing" | "recording" | "transcribing" | "error";

export type DictationTranscriptSource = "on-device" | "paired-host" | "cloud-stt" | "none";

export interface VoiceRecordingSample {
  readonly durationMillis: number;
  /** Average power in dBFS, about -160 (silence) to 0. */
  readonly metering: number;
}

export interface VoiceAudioInput {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
}

/** Structural interface matching `OAVoice` (`Modules/OAVoice/src/specs/OAVoice.nitro.ts`). */
export interface OAVoiceBridge {
  microphonePermission(): string;
  requestMicrophonePermission(): Promise<boolean>;
  configureRecordingSession(allowBluetooth: boolean): Promise<void>;
  availableInputs(): VoiceAudioInput[];
  setPreferredInput(uid: string): Promise<void>;
  setKeepAwake(enabled: boolean): void;
  prepareRecording(): Promise<string>;
  startRecording(): void;
  stopRecording(): Promise<void>;
  sampleRecording(): VoiceRecordingSample | undefined;
  releaseRecording(): Promise<void>;
  deleteRecording(path: string): void;
  readRecording(path: string): Promise<ArrayBuffer>;
  decodeRecording(path: string): Promise<ArrayBuffer>;
  isAppleSpeechAvailable(): boolean;
  hasOnDeviceSpeech(): Promise<boolean>;
  preferredLocales(): string[];
  prepareAppleSpeech(locale: string): Promise<string | undefined>;
  transcribeWithAppleSpeech(path: string, locale: string): Promise<string>;
}

export interface DictationMeteringSample {
  readonly durationMillis: number;
  /** Raw dBFS reading (about -160..0). */
  readonly meteringDb: number;
  /** Normalized visual level in `[0, 1]`. */
  readonly level: number;
}

export interface DictationState {
  readonly phase: DictationPhase;
  readonly mode: DictationMode | null;
  readonly permission: VoicePermissionState;
  readonly durationMillis: number;
  readonly meteringDb: number;
  /** Normalized audio level in `[0, 1]`. */
  readonly level: number;
  readonly locale: string;
  readonly availableInputs: ReadonlyArray<VoiceAudioInput>;
  readonly lastError: string | null;
}

export interface PairedHostSttTarget {
  readonly activeUrl: string;
  readonly sessionToken: string;
  /** Path on paired host; defaults to `/api/v1/tools/audio/stt`. */
  readonly sttPath?: string | undefined;
}

export interface CloudSttTarget {
  /** Base URL for OpenAgents API; defaults to `https://openagents.com`. */
  readonly baseUrl?: string | undefined;
  /** Bearer token (OpenAgents session/access token or API key). */
  readonly authToken?: string | undefined;
  /** Optional team scope header (`x-openagents-team-id`). */
  readonly teamId?: string | undefined;
  /** Endpoint path; defaults to `/api/v1/tools/audio/stt`. */
  readonly sttPath?: string | undefined;
}

export interface DictationSttFallbackConfig {
  readonly pairedHost?: PairedHostSttTarget | (() => PairedHostSttTarget | null) | undefined;
  readonly cloudStt?: CloudSttTarget | (() => CloudSttTarget | null) | undefined;
  /** Per-request timeout in ms; defaults to 30,000. */
  readonly timeoutMs?: number | undefined;
}

export interface DraftSelectionRange {
  readonly selectionStart?: number | undefined;
  readonly selectionEnd?: number | undefined;
}

export interface StartDictationOptions {
  readonly allowBluetooth?: boolean | undefined;
  readonly preferredInputUid?: string | undefined;
  readonly locale?: string | undefined;
  readonly onMetering?: ((sample: DictationMeteringSample) => void) | undefined;
}

export interface DictationResult {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly text: string;
  readonly mergedDraft: string;
  readonly source: DictationTranscriptSource;
  readonly locale: string;
  readonly durationMillis: number;
  readonly error: string | null;
}

export type TapDictationToggleResult =
  | { readonly action: "started"; readonly state: DictationState }
  | { readonly action: "stopped"; readonly state: DictationState; readonly result: DictationResult }
  | { readonly action: "error"; readonly state: DictationState; readonly error: string }
  | { readonly action: "busy"; readonly state: DictationState };

export interface DictationControllerOptions {
  /** Native `OAVoice` instance (or test double). If omitted, resolves Nitro `oavoice.OAVoice`. */
  readonly voice?: OAVoiceBridge | undefined;
  /** Fallback HTTP STT targets (paired host and/or OpenAgents `/api/v1/tools/audio/stt`). */
  readonly sttFallback?: DictationSttFallbackConfig | undefined;
  /** Custom fetch implementation (defaults to `globalThis.fetch`). */
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  /** Polling cadence for live metering samples in ms (defaults to 80 ms). */
  readonly meteringIntervalMs?: number | undefined;
  /** Default live metering callback (`level` in `0..1`). */
  readonly onMetering?: ((sample: DictationMeteringSample) => void) | undefined;
  /** Reads the current composer draft so dictation can preserve existing text. */
  readonly getDraft?: (() => string) | undefined;
  /** Optional cursor/selection range in the current composer draft. */
  readonly getDraftSelection?: (() => DraftSelectionRange | undefined) | undefined;
  /** Writes the merged draft back into the composer when non-empty speech is transcribed. */
  readonly setDraft?: ((nextDraft: string) => void) | undefined;
  /** Notified whenever a non-empty transcript is produced. */
  readonly onTranscript?: ((result: DictationResult) => void) | undefined;
}

export const DEFAULT_OPENAGENTS_STT_BASE_URL = "https://openagents.com";
export const DEFAULT_OPENAGENTS_STT_PATH = "/api/v1/tools/audio/stt";
const DEFAULT_METERING_INTERVAL_MS = 80;
const DEFAULT_STT_TIMEOUT_MS = 30_000;
const METERING_FLOOR_DB = -60;
const METERING_CEILING_DB = -2;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export const INITIAL_DICTATION_STATE: DictationState = {
  phase: "idle",
  mode: null,
  permission: "undetermined",
  durationMillis: 0,
  meteringDb: -160,
  level: 0,
  locale: "en-US",
  availableInputs: [],
  lastError: null,
};

/**
 * Maps raw dBFS power (typically `-160..0`) into a normalized `[0, 1]` level
 * across the useful voice window (`-60 dBFS` -> `0`, `-2 dBFS` -> `1`).
 */
export function normalizeMeteringDb(db: number): number {
  if (!Number.isFinite(db) || db <= METERING_FLOOR_DB) return 0;
  if (db >= METERING_CEILING_DB) return 1;
  return (db - METERING_FLOOR_DB) / (METERING_CEILING_DB - METERING_FLOOR_DB);
}

/**
 * Pure JS base64 encoder for `ArrayBuffer` (works identically on Hermes, JSC, Node, and browsers).
 */
export function encodePcmToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const length = bytes.length;
  if (length === 0) return "";
  let out = "";
  let i = 0;
  while (i + 2 < length) {
    const chunk = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64_ALPHABET[(chunk >> 18) & 0x3f]! +
      BASE64_ALPHABET[(chunk >> 12) & 0x3f]! +
      BASE64_ALPHABET[(chunk >> 6) & 0x3f]! +
      BASE64_ALPHABET[chunk & 0x3f]!;
    i += 3;
  }
  const remaining = length - i;
  if (remaining === 1) {
    const chunk = bytes[i]! << 16;
    out +=
      BASE64_ALPHABET[(chunk >> 18) & 0x3f]! +
      BASE64_ALPHABET[(chunk >> 12) & 0x3f]! +
      "==";
  } else if (remaining === 2) {
    const chunk = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      BASE64_ALPHABET[(chunk >> 18) & 0x3f]! +
      BASE64_ALPHABET[(chunk >> 12) & 0x3f]! +
      BASE64_ALPHABET[(chunk >> 6) & 0x3f]! +
      "=";
  }
  return out;
}

const NO_LEADING_SPACE_AFTER = /[\s(\[{"'\u2018\u201c]$/;
const NO_TRAILING_SPACE_BEFORE = /^[\s.,!?;:)\]}"'\u2019\u201d]/;

/**
 * Inserts transcribed speech into an existing composer draft without clobbering existing text.
 * Supports cursor/range insertion when `selection` is provided, otherwise appends cleanly.
 */
export function mergeDictationTranscript(
  existingDraft: string,
  transcript: string,
  selection?: DraftSelectionRange,
): string {
  const cleanTranscript = transcript.trim();
  if (cleanTranscript.length === 0) return existingDraft;
  if (existingDraft.trim().length === 0) return cleanTranscript;

  if (
    selection &&
    typeof selection.selectionStart === "number" &&
    Number.isFinite(selection.selectionStart)
  ) {
    const start = Math.max(0, Math.min(existingDraft.length, Math.floor(selection.selectionStart)));
    const rawEnd =
      typeof selection.selectionEnd === "number" && Number.isFinite(selection.selectionEnd)
        ? Math.floor(selection.selectionEnd)
        : start;
    const end = Math.max(start, Math.min(existingDraft.length, rawEnd));

    const before = existingDraft.slice(0, start);
    const after = existingDraft.slice(end);
    const padBefore = before.length > 0 && !NO_LEADING_SPACE_AFTER.test(before) ? " " : "";
    const padAfter = after.length > 0 && !NO_TRAILING_SPACE_BEFORE.test(after) ? " " : "";
    return `${before}${padBefore}${cleanTranscript}${padAfter}${after}`;
  }

  const separator = /\s$/.test(existingDraft) ? "" : " ";
  return `${existingDraft}${separator}${cleanTranscript}`;
}

function normalizePermission(raw: string): VoicePermissionState {
  if (raw === "granted" || raw === "denied") return raw;
  return "undetermined";
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function joinUrl(baseUrl: string, path: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

interface NitroProxyLike {
  getHybridClass(name: string): (new () => OAVoiceBridge) | undefined;
}

/**
 * Resolves the native `OAVoice` HybridObject registered by `Modules/OAVoice` inside Nitro runtime.
 */
export function createNativeOAVoice(): OAVoiceBridge {
  const proxy = (globalThis as unknown as { NitroModulesProxy?: NitroProxyLike }).NitroModulesProxy;
  const VoiceClass = proxy?.getHybridClass?.("oavoice.OAVoice");
  if (typeof VoiceClass !== "function") {
    throw new Error(
      "OAVoice native module is unavailable in this runtime. Pass a `voice` implementation or link `app-oavoice`.",
    );
  }
  return new VoiceClass();
}

export class DictationController {
  private readonly options: DictationControllerOptions;
  private voiceInstance: OAVoiceBridge | null;
  private state: DictationState = INITIAL_DICTATION_STATE;
  private readonly listeners = new Set<(state: DictationState) => void>();
  private meteringTimer: ReturnType<typeof setInterval> | null = null;
  private activeMeteringCallback: ((sample: DictationMeteringSample) => void) | undefined;
  private activeRecordingPath: string | null = null;
  private activeStartPromise: Promise<boolean> | null = null;
  private sessionSeq = 0;

  constructor(options: DictationControllerOptions = {}) {
    this.options = options;
    this.voiceInstance = options.voice ?? null;
  }

  private getVoice(): OAVoiceBridge {
    if (this.voiceInstance === null) {
      this.voiceInstance = createNativeOAVoice();
    }
    return this.voiceInstance;
  }

  getState(): DictationState {
    return this.state;
  }

  subscribe(listener: (state: DictationState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<DictationState>): DictationState {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors from audio lifecycle.
      }
    }
    return this.state;
  }

  private stopMeteringTimer(): void {
    if (this.meteringTimer !== null) {
      clearInterval(this.meteringTimer);
      this.meteringTimer = null;
    }
    this.activeMeteringCallback = undefined;
  }

  private startMeteringTimer(onMetering?: (sample: DictationMeteringSample) => void): void {
    this.stopMeteringTimer();
    this.activeMeteringCallback = onMetering ?? this.options.onMetering;
    const intervalMs = Math.max(20, this.options.meteringIntervalMs ?? DEFAULT_METERING_INTERVAL_MS);

    this.meteringTimer = setInterval(() => {
      if (this.state.phase !== "recording") return;
      try {
        const sample = this.getVoice().sampleRecording();
        if (!sample) return;
        const level = normalizeMeteringDb(sample.metering);
        const meteringSample: DictationMeteringSample = {
          durationMillis: sample.durationMillis,
          meteringDb: sample.metering,
          level,
        };
        this.setState({
          durationMillis: sample.durationMillis,
          meteringDb: sample.metering,
          level,
        });
        this.activeMeteringCallback?.(meteringSample);
      } catch {
        // Non-fatal metering sample error.
      }
    }, intervalMs);
  }

  private async cleanupResources(recordingPath: string | null): Promise<void> {
    this.stopMeteringTimer();
    let voice: OAVoiceBridge | null = null;
    try {
      voice = this.getVoice();
    } catch {
      return;
    }
    if (recordingPath) {
      try {
        voice.deleteRecording(recordingPath);
      } catch {
        // Best-effort temp deletion.
      }
    }
    try {
      voice.setKeepAwake(false);
    } catch {
      // Ignore keep-awake reset failure.
    }
    try {
      await voice.releaseRecording();
    } catch {
      // Ignore session release failure.
    }
  }

  private currentDraft(): string {
    try {
      return this.options.getDraft?.() ?? "";
    } catch {
      return "";
    }
  }

  /**
   * Starts hold-to-dictate capture. Pair with `releaseHoldDictation()` on press release.
   */
  async startHoldDictation(options: StartDictationOptions = {}): Promise<DictationState> {
    if (this.state.phase !== "idle" && this.state.phase !== "error") {
      return this.state;
    }
    const startPromise = this.beginCapture("hold", options);
    this.activeStartPromise = startPromise;
    try {
      await startPromise;
    } finally {
      if (this.activeStartPromise === startPromise) {
        this.activeStartPromise = null;
      }
    }
    return this.state;
  }

  /**
   * Releases hold-to-dictate capture, transcribes, inserts into draft, and cleans up temp files.
   */
  async releaseHoldDictation(): Promise<DictationResult> {
    if (this.state.mode !== "hold") {
      return {
        ok: false,
        cancelled: true,
        text: "",
        mergedDraft: this.currentDraft(),
        source: "none",
        locale: this.state.locale,
        durationMillis: 0,
        error: null,
      };
    }

    if (this.state.phase === "preparing" && this.activeStartPromise) {
      await this.activeStartPromise;
    }

    const phaseAfterWait: DictationPhase = this.state.phase;
    if (phaseAfterWait !== "recording") {
      return {
        ok: false,
        cancelled: true,
        text: "",
        mergedDraft: this.currentDraft(),
        source: "none",
        locale: this.state.locale,
        durationMillis: 0,
        error: this.state.lastError,
      };
    }

    return this.finishCaptureAndTranscribe();
  }

  /**
   * Toggles tap-to-dictate:
   *  - From `idle` / `error`: starts recording in `tap` mode.
   *  - From `recording` (`tap` mode): stops, transcribes, inserts into draft, and cleans up.
   *  - While `transcribing` / `preparing`: safely ignores duplicate taps (`action: "busy"`).
   */
  async toggleTapDictation(options: StartDictationOptions = {}): Promise<TapDictationToggleResult> {
    if (this.state.phase === "transcribing" || this.state.phase === "preparing") {
      return { action: "busy", state: this.state };
    }

    if (this.state.phase === "recording") {
      if (this.state.mode !== "tap") {
        return { action: "busy", state: this.state };
      }
      const result = await this.finishCaptureAndTranscribe();
      return { action: "stopped", state: this.state, result };
    }

    const started = await this.beginCapture("tap", options);
    if (!started) {
      return {
        action: "error",
        state: this.state,
        error: this.state.lastError ?? "Could not start dictation.",
      };
    }
    return { action: "started", state: this.state };
  }

  /**
   * Stops any active recording (hold or tap), runs transcription, and returns the result.
   */
  async stopDictation(): Promise<DictationResult> {
    if (this.state.phase === "preparing" && this.activeStartPromise) {
      await this.activeStartPromise;
    }
    const phaseAfterWait: DictationPhase = this.state.phase;
    if (phaseAfterWait !== "recording") {
      return {
        ok: false,
        cancelled: true,
        text: "",
        mergedDraft: this.currentDraft(),
        source: "none",
        locale: this.state.locale,
        durationMillis: 0,
        error: this.state.lastError,
      };
    }
    return this.finishCaptureAndTranscribe();
  }

  /**
   * Cancels an active or preparing dictation session without inserting any text.
   * Always deletes temporary recordings and deactivates the audio session.
   */
  async cancelDictation(): Promise<DictationState> {
    this.sessionSeq += 1;
    const pathToDelete = this.activeRecordingPath;
    this.activeRecordingPath = null;
    this.stopMeteringTimer();

    try {
      const voice = this.getVoice();
      if (this.state.phase === "recording") {
        try {
          await voice.stopRecording();
        } catch {
          // Proceed directly to cleanup.
        }
      }
    } catch {
      // Voice unavailable; continue resetting state.
    } finally {
      await this.cleanupResources(pathToDelete);
    }

    return this.setState({
      phase: "idle",
      mode: null,
      durationMillis: 0,
      meteringDb: -160,
      level: 0,
      lastError: null,
    });
  }

  /** Tears down timers, subscribers, and any active recording. */
  async dispose(): Promise<void> {
    await this.cancelDictation();
    this.listeners.clear();
  }

  private async beginCapture(mode: DictationMode, options: StartDictationOptions): Promise<boolean> {
    const seq = ++this.sessionSeq;
    let voice: OAVoiceBridge;
    try {
      voice = this.getVoice();
    } catch (err) {
      this.setState({
        phase: "error",
        mode: null,
        durationMillis: 0,
        meteringDb: -160,
        level: 0,
        lastError: toErrorMessage(err),
      });
      return false;
    }

    this.setState({
      phase: "preparing",
      mode,
      durationMillis: 0,
      meteringDb: -160,
      level: 0,
      lastError: null,
    });

    let preparedPath: string | null = null;
    let started = false;

    try {
      let permission = normalizePermission(voice.microphonePermission());
      if (permission === "undetermined") {
        const granted = await voice.requestMicrophonePermission();
        if (seq !== this.sessionSeq) return false;
        permission = granted ? "granted" : normalizePermission(voice.microphonePermission());
      }

      if (permission !== "granted") {
        const message =
          permission === "denied"
            ? "Microphone permission denied. Enable microphone access in OS Settings."
            : "Microphone permission was not granted.";
        this.setState({
          phase: "error",
          mode: null,
          permission,
          lastError: message,
        });
        return false;
      }

      const allowBluetooth = options.allowBluetooth ?? true;
      await voice.configureRecordingSession(allowBluetooth);
      if (seq !== this.sessionSeq) return false;

      if (options.preferredInputUid !== undefined) {
        await voice.setPreferredInput(options.preferredInputUid);
        if (seq !== this.sessionSeq) return false;
      }

      let inputs: ReadonlyArray<VoiceAudioInput> = [];
      try {
        const nativeInputs = voice.availableInputs();
        if (Array.isArray(nativeInputs)) inputs = nativeInputs;
      } catch {
        inputs = [];
      }

      let preferredLocale = options.locale?.trim() || "";
      if (!preferredLocale) {
        try {
          preferredLocale = voice.preferredLocales()[0]?.trim() || "en-US";
        } catch {
          preferredLocale = "en-US";
        }
      }

      preparedPath = await voice.prepareRecording();
      if (seq !== this.sessionSeq) {
        return false;
      }

      this.activeRecordingPath = preparedPath;
      voice.setKeepAwake(true);
      voice.startRecording();
      started = true;

      this.setState({
        phase: "recording",
        mode,
        permission: "granted",
        durationMillis: 0,
        meteringDb: METERING_FLOOR_DB,
        level: 0,
        locale: preferredLocale,
        availableInputs: inputs,
        lastError: null,
      });

      this.startMeteringTimer(options.onMetering);
      return true;
    } catch (err) {
      if (seq === this.sessionSeq) {
        this.setState({
          phase: "error",
          mode: null,
          durationMillis: 0,
          meteringDb: -160,
          level: 0,
          lastError: toErrorMessage(err),
        });
      }
      return false;
    } finally {
      if (!started) {
        const orphanPath = preparedPath ?? this.activeRecordingPath;
        if (this.activeRecordingPath === orphanPath) {
          this.activeRecordingPath = null;
        }
        await this.cleanupResources(orphanPath);
      }
    }
  }

  private async finishCaptureAndTranscribe(): Promise<DictationResult> {
    const seq = this.sessionSeq;
    const voice = this.getVoice();
    const recordingPath = this.activeRecordingPath;
    this.activeRecordingPath = null;

    const locale = this.state.locale || "en-US";
    let durationMillis = this.state.durationMillis;

    // Grab one final metering sample before stopping so durationMillis is up to date.
    try {
      const finalSample = voice.sampleRecording();
      if (finalSample && finalSample.durationMillis > durationMillis) {
        durationMillis = finalSample.durationMillis;
      }
    } catch {
      // Ignore final sample failure.
    }

    this.stopMeteringTimer();
    this.setState({
      phase: "transcribing",
      durationMillis,
      meteringDb: -160,
      level: 0,
    });

    try {
      await voice.stopRecording();

      if (!recordingPath) {
        const error = "No audio recording file was produced.";
        this.setState({ phase: "error", mode: null, lastError: error });
        return {
          ok: false,
          cancelled: false,
          text: "",
          mergedDraft: this.currentDraft(),
          source: "none",
          locale,
          durationMillis,
          error,
        };
      }

      const transcribed = await this.transcribeRecording(voice, recordingPath, locale);

      // If cancelDictation() ran while transcription was in flight, discard cleanly.
      if (seq !== this.sessionSeq) {
        return {
          ok: false,
          cancelled: true,
          text: "",
          mergedDraft: this.currentDraft(),
          source: "none",
          locale,
          durationMillis,
          error: null,
        };
      }

      const cleanText = transcribed.text.trim();
      const existingDraft = this.currentDraft();
      const selection = this.options.getDraftSelection?.();
      const mergedDraft =
        cleanText.length > 0
          ? mergeDictationTranscript(existingDraft, cleanText, selection)
          : existingDraft;

      if (cleanText.length > 0) {
        this.options.setDraft?.(mergedDraft);
      }

      this.setState({
        phase: "idle",
        mode: null,
        locale: transcribed.locale,
        durationMillis,
        meteringDb: -160,
        level: 0,
        lastError: null,
      });

      const result: DictationResult = {
        ok: true,
        cancelled: false,
        text: cleanText,
        mergedDraft,
        source: transcribed.source,
        locale: transcribed.locale,
        durationMillis,
        error: null,
      };
      if (cleanText.length > 0) {
        this.options.onTranscript?.(result);
      }
      return result;
    } catch (err) {
      const error = toErrorMessage(err);
      if (seq === this.sessionSeq) {
        this.setState({
          phase: "error",
          mode: null,
          durationMillis,
          meteringDb: -160,
          level: 0,
          lastError: error,
        });
      }
      return {
        ok: false,
        cancelled: false,
        text: "",
        mergedDraft: this.currentDraft(),
        source: "none",
        locale,
        durationMillis,
        error,
      };
    } finally {
      await this.cleanupResources(recordingPath);
    }
  }

  private async transcribeRecording(
    voice: OAVoiceBridge,
    recordingPath: string,
    requestedLocale: string,
  ): Promise<{
    readonly text: string;
    readonly locale: string;
    readonly source: DictationTranscriptSource;
  }> {
    let onDeviceError: string | null = null;

    // 1. Fast path: on-device Apple SpeechTranscriber (iOS 26+) or Android offline SpeechRecognizer.
    let onDeviceAvailable = false;
    try {
      onDeviceAvailable = await voice.hasOnDeviceSpeech();
    } catch {
      try {
        onDeviceAvailable = Boolean(voice.isAppleSpeechAvailable());
      } catch {
        onDeviceAvailable = false;
      }
    }

    if (onDeviceAvailable) {
      try {
        const matchedLocale = await voice.prepareAppleSpeech(requestedLocale);
        if (matchedLocale) {
          const text = await voice.transcribeWithAppleSpeech(recordingPath, matchedLocale);
          return {
            text: text.trim(),
            locale: matchedLocale,
            source: "on-device",
          };
        }
        onDeviceError = `On-device speech model unavailable for locale "${requestedLocale}".`;
      } catch (err) {
        onDeviceError = toErrorMessage(err);
      }
    }

    // 2. Fallback: decode 16 kHz mono s16le PCM and POST to paired host or OpenAgents STT endpoint.
    const fallback = this.options.sttFallback;
    const pairedHost =
      typeof fallback?.pairedHost === "function" ? fallback.pairedHost() : fallback?.pairedHost ?? null;
    const cloudStt =
      typeof fallback?.cloudStt === "function" ? fallback.cloudStt() : fallback?.cloudStt ?? null;

    if (!pairedHost && !cloudStt) {
      throw new Error(
        onDeviceError ??
          "On-device speech recognition is unavailable and no STT fallback endpoint is configured.",
      );
    }

    const pcmBuffer = await voice.decodeRecording(recordingPath);
    if (pcmBuffer.byteLength === 0) {
      throw new Error("Decoded PCM recording is empty.");
    }
    const audioBase64 = encodePcmToBase64(pcmBuffer);
    const timeoutMs = fallback?.timeoutMs ?? DEFAULT_STT_TIMEOUT_MS;

    const errors: Array<string> = [];

    if (pairedHost && pairedHost.activeUrl.trim().length > 0) {
      try {
        const url = joinUrl(pairedHost.activeUrl, pairedHost.sttPath ?? DEFAULT_OPENAGENTS_STT_PATH);
        const text = await this.postSttPayload({
          url,
          authToken: pairedHost.sessionToken,
          audioBase64,
          locale: requestedLocale,
          timeoutMs,
        });
        return { text, locale: requestedLocale, source: "paired-host" };
      } catch (err) {
        errors.push(`Paired host STT failed: ${toErrorMessage(err)}`);
      }
    }

    if (cloudStt) {
      try {
        const baseUrl = cloudStt.baseUrl?.trim() || DEFAULT_OPENAGENTS_STT_BASE_URL;
        const url = joinUrl(baseUrl, cloudStt.sttPath ?? DEFAULT_OPENAGENTS_STT_PATH);
        const text = await this.postSttPayload({
          url,
          authToken: cloudStt.authToken,
          teamId: cloudStt.teamId,
          audioBase64,
          locale: requestedLocale,
          timeoutMs,
        });
        return { text, locale: requestedLocale, source: "cloud-stt" };
      } catch (err) {
        errors.push(`OpenAgents STT failed: ${toErrorMessage(err)}`);
      }
    }

    throw new Error(errors.join("; ") || onDeviceError || "Speech transcription failed.");
  }

  private async postSttPayload(params: {
    readonly url: string;
    readonly authToken?: string | undefined;
    readonly teamId?: string | undefined;
    readonly audioBase64: string;
    readonly locale: string;
    readonly timeoutMs: number;
  }): Promise<string> {
    const fetchFn = resolveRuntimeFetch(this.options.fetchImpl);
    if (typeof fetchFn !== "function") {
      throw new Error("HTTP fetch is unavailable for STT fallback.");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (params.authToken && params.authToken.trim().length > 0) {
      headers["Authorization"] = `Bearer ${params.authToken.trim()}`;
    }
    if (params.teamId && params.teamId.trim().length > 0) {
      headers["x-openagents-team-id"] = params.teamId.trim();
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId =
      controller !== null
        ? setTimeout(() => {
            controller.abort();
          }, params.timeoutMs)
        : null;

    try {
      const response = await fetchFn(params.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          audioBase64: params.audioBase64,
          format: "pcm_s16le",
          sampleRate: 16_000,
          channels: 1,
          locale: params.locale,
        }),
        ...(controller ? { signal: controller.signal } : {}),
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, 160)}` : ""}`);
      }

      const payload = (await response.json()) as {
        readonly transcript?: unknown;
        readonly text?: unknown;
      };
      const raw =
        typeof payload?.transcript === "string"
          ? payload.transcript
          : typeof payload?.text === "string"
            ? payload.text
            : "";
      return raw.trim();
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }
}
