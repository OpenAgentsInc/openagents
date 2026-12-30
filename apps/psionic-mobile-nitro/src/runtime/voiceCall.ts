import { PsiVoice, type VoiceAudioInput, type VoiceRecordingSample } from "psi-voice";

export type VoicePermissionState = "granted" | "denied" | "undetermined";

export type VoicePhase = "idle" | "preparing" | "listening" | "transcribing" | "error";

export interface VoiceCapabilities {
  readonly microphonePermission: VoicePermissionState;
  readonly appleSpeechAvailable: boolean;
  readonly onDeviceSpeechAvailable: boolean;
  readonly preferredLocale: string;
  readonly preferredLocales: ReadonlyArray<string>;
  readonly availableInputs: ReadonlyArray<VoiceAudioInput>;
  readonly engineLabel: string;
  readonly duplexHardwareAecReady: boolean;
}

export interface VoiceMeteringSample extends VoiceRecordingSample {
  readonly normalizedLevel: number;
}

export interface VoiceRuntimeState {
  readonly phase: VoicePhase;
  readonly capabilities: VoiceCapabilities;
  readonly durationMillis: number;
  readonly meteringDb: number;
  readonly normalizedLevel: number;
  readonly activeLocale: string;
  readonly recordingPath: string | null;
  readonly lastError: string | null;
}

export interface StartDictationOptions {
  readonly allowBluetooth?: boolean | undefined;
  readonly locale?: string | undefined;
  readonly onMetering?: ((sample: VoiceMeteringSample) => void) | undefined;
}

export interface DictationTranscriptResult {
  readonly text: string;
  readonly locale: string;
  readonly durationMillis: number;
  readonly usedOnDeviceSpeech: boolean;
}

const DEFAULT_CAPABILITIES: VoiceCapabilities = {
  microphonePermission: "undetermined",
  appleSpeechAvailable: false,
  onDeviceSpeechAvailable: false,
  preferredLocale: "en-US",
  preferredLocales: ["en-US"],
  availableInputs: [],
  engineLabel: "Apple SpeechTranscriber / Android SpeechRecognizer",
  duplexHardwareAecReady: false,
};

export const INITIAL_VOICE_STATE: VoiceRuntimeState = {
  phase: "idle",
  capabilities: DEFAULT_CAPABILITIES,
  durationMillis: 0,
  meteringDb: -160,
  normalizedLevel: 0,
  activeLocale: "en-US",
  recordingPath: null,
  lastError: null,
};

let sharedVoice: PsiVoice | undefined;

export function getPsiVoice(): PsiVoice {
  if (sharedVoice === undefined) {
    sharedVoice = new PsiVoice();
  }
  return sharedVoice;
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function normalizePermission(raw: string): VoicePermissionState {
  if (raw === "granted" || raw === "denied") return raw;
  return "undetermined";
}

/** Maps dBFS metering (-60..-2 dBFS useful voice window) into [0, 1]. */
export function normalizeMeteringDb(db: number): number {
  if (!Number.isFinite(db) || db <= -60) return 0;
  if (db >= -2) return 1;
  return (db + 60) / 58;
}

function formatMicFailure(rawMessage: string): string {
  const lower = rawMessage.toLowerCase();
  if (
    lower.includes("prepare") ||
    lower.includes("microphone") ||
    lower.includes("input") ||
    lower.includes("audiorecord") ||
    lower.includes("session")
  ) {
    return `Microphone unavailable (simulator or missing audio input): ${rawMessage}`;
  }
  return rawMessage;
}

class VoiceCallRuntime {
  private state: VoiceRuntimeState = INITIAL_VOICE_STATE;
  private readonly listeners = new Set<(state: VoiceRuntimeState) => void>();
  private meteringTimer: ReturnType<typeof setInterval> | undefined;
  private activeMeteringCallback: ((sample: VoiceMeteringSample) => void) | undefined;

  getState(): VoiceRuntimeState {
    return this.state;
  }

  subscribe(listener: (state: VoiceRuntimeState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<VoiceRuntimeState>): VoiceRuntimeState {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors
      }
    }
    return this.state;
  }

  private stopMeteringTimer(): void {
    if (this.meteringTimer !== undefined) {
      clearInterval(this.meteringTimer);
      this.meteringTimer = undefined;
    }
    this.activeMeteringCallback = undefined;
  }

  private startMeteringTimer(onMetering?: (sample: VoiceMeteringSample) => void): void {
    this.stopMeteringTimer();
    this.activeMeteringCallback = onMetering;
    this.meteringTimer = setInterval(() => {
      if (this.state.phase !== "listening") return;
      try {
        const sample = getPsiVoice().sampleRecording();
        if (!sample) return;
        const normalizedLevel = normalizeMeteringDb(sample.metering);
        this.setState({
          durationMillis: sample.durationMillis,
          meteringDb: sample.metering,
          normalizedLevel,
        });
        this.activeMeteringCallback?.({
          durationMillis: sample.durationMillis,
          metering: sample.metering,
          normalizedLevel,
        });
      } catch {
        // Non-fatal metering poll error
      }
    }, 80);
  }

  async checkCapabilities(): Promise<VoiceCapabilities> {
    try {
      const voice = getPsiVoice();
      const permission = normalizePermission(voice.microphonePermission());
      const appleSpeechAvailable = Boolean(voice.isAppleSpeechAvailable());
      let onDeviceSpeechAvailable = appleSpeechAvailable;
      try {
        onDeviceSpeechAvailable = await voice.hasOnDeviceSpeech();
      } catch {
        onDeviceSpeechAvailable = appleSpeechAvailable;
      }
      let locales: string[] = ["en-US"];
      try {
        const nativeLocales = voice.preferredLocales();
        if (Array.isArray(nativeLocales) && nativeLocales.length > 0) {
          locales = nativeLocales;
        }
      } catch {
        locales = ["en-US"];
      }
      let inputs: VoiceAudioInput[] = [];
      try {
        const nativeInputs = voice.availableInputs();
        if (Array.isArray(nativeInputs)) {
          inputs = nativeInputs;
        }
      } catch {
        inputs = [];
      }

      const engineLabel = appleSpeechAvailable
        ? "Apple SpeechTranscriber"
        : onDeviceSpeechAvailable
          ? "Android SpeechRecognizer"
          : "Apple SpeechTranscriber / Android SpeechRecognizer";

      const capabilities: VoiceCapabilities = {
        microphonePermission: permission,
        appleSpeechAvailable,
        onDeviceSpeechAvailable,
        preferredLocale: locales[0] ?? "en-US",
        preferredLocales: locales,
        availableInputs: inputs,
        engineLabel,
        duplexHardwareAecReady: permission !== "denied" && (inputs.length > 0 || onDeviceSpeechAvailable),
      };

      this.setState({
        capabilities,
        activeLocale: capabilities.preferredLocale,
      });
      return capabilities;
    } catch (err) {
      const capabilities: VoiceCapabilities = {
        ...DEFAULT_CAPABILITIES,
        duplexHardwareAecReady: false,
      };
      this.setState({
        capabilities,
        lastError: toErrorMessage(err),
      });
      return capabilities;
    }
  }

  async startDictation(options: StartDictationOptions = {}): Promise<VoiceRuntimeState> {
    if (this.state.phase === "listening" || this.state.phase === "preparing") {
      return this.state;
    }

    const voice = getPsiVoice();
    this.setState({
      phase: "preparing",
      durationMillis: 0,
      meteringDb: -160,
      normalizedLevel: 0,
      lastError: null,
    });

    try {
      let permission = normalizePermission(voice.microphonePermission());
      if (permission === "undetermined") {
        const granted = await voice.requestMicrophonePermission();
        permission = granted ? "granted" : normalizePermission(voice.microphonePermission());
      }
      if (permission !== "granted") {
        const msg =
          permission === "denied"
            ? "Microphone permission denied. Enable microphone access in OS Settings."
            : "Microphone permission was not granted.";
        return this.setState({
          phase: "error",
          capabilities: { ...this.state.capabilities, microphonePermission: permission },
          lastError: msg,
        });
      }

      const allowBluetooth = options.allowBluetooth ?? true;
      await voice.configureRecordingSession(allowBluetooth);

      let inputs: ReadonlyArray<VoiceAudioInput> = this.state.capabilities.availableInputs;
      try {
        inputs = voice.availableInputs();
      } catch {
        // Keep previously sampled inputs
      }

      const locale = options.locale ?? this.state.capabilities.preferredLocale ?? "en-US";
      const recordingPath = await voice.prepareRecording();
      voice.setKeepAwake(true);
      voice.startRecording();

      const next = this.setState({
        phase: "listening",
        capabilities: {
          ...this.state.capabilities,
          microphonePermission: "granted",
          availableInputs: inputs,
          duplexHardwareAecReady: true,
        },
        activeLocale: locale,
        recordingPath,
        durationMillis: 0,
        meteringDb: -50,
        normalizedLevel: 0.15,
        lastError: null,
      });

      this.startMeteringTimer(options.onMetering);
      return next;
    } catch (err) {
      this.stopMeteringTimer();
      try {
        voice.setKeepAwake(false);
      } catch {
        // Ignore cleanup failure
      }
      try {
        await voice.releaseRecording();
      } catch {
        // Ignore cleanup failure
      }
      const message = formatMicFailure(toErrorMessage(err));
      return this.setState({
        phase: "error",
        recordingPath: null,
        durationMillis: 0,
        meteringDb: -160,
        normalizedLevel: 0,
        lastError: message,
      });
    }
  }

  async stopAndTranscribe(): Promise<DictationTranscriptResult> {
    const voice = getPsiVoice();
    const recordingPath = this.state.recordingPath;
    const durationMillis = this.state.durationMillis;
    const requestedLocale = this.state.activeLocale || this.state.capabilities.preferredLocale || "en-US";

    this.stopMeteringTimer();

    if (this.state.phase !== "listening" && this.state.phase !== "preparing") {
      return {
        text: "",
        locale: requestedLocale,
        durationMillis: 0,
        usedOnDeviceSpeech: false,
      };
    }

    this.setState({
      phase: "transcribing",
      meteringDb: -160,
      normalizedLevel: 0,
    });

    try {
      await voice.stopRecording();
      try {
        voice.setKeepAwake(false);
      } catch {
        // Ignore keep-awake reset error
      }

      if (!recordingPath) {
        this.setState({
          phase: "idle",
          recordingPath: null,
          lastError: "No audio capture file was produced.",
        });
        return {
          text: "",
          locale: requestedLocale,
          durationMillis,
          usedOnDeviceSpeech: false,
        };
      }

      let hasSpeech = false;
      try {
        hasSpeech = await voice.hasOnDeviceSpeech();
      } catch {
        hasSpeech = false;
      }

      if (!hasSpeech) {
        const msg =
          "On-device speech model unavailable on this simulator/device (requires iOS 26+ SpeechTranscriber or Android offline speech pack).";
        this.setState({
          phase: "error",
          recordingPath: null,
          lastError: msg,
        });
        return {
          text: "",
          locale: requestedLocale,
          durationMillis,
          usedOnDeviceSpeech: false,
        };
      }

      const matchedLocale = await voice.prepareAppleSpeech(requestedLocale);
      if (!matchedLocale) {
        const msg = `On-device speech locale "${requestedLocale}" is not installed or unsupported.`;
        this.setState({
          phase: "error",
          recordingPath: null,
          lastError: msg,
        });
        return {
          text: "",
          locale: requestedLocale,
          durationMillis,
          usedOnDeviceSpeech: false,
        };
      }

      const rawText = await voice.transcribeWithAppleSpeech(recordingPath, matchedLocale);
      const text = rawText.trim();
      this.setState({
        phase: "idle",
        activeLocale: matchedLocale,
        recordingPath: null,
        lastError: text.length === 0 ? "No speech detected in capture." : null,
      });

      return {
        text,
        locale: matchedLocale,
        durationMillis,
        usedOnDeviceSpeech: true,
      };
    } catch (err) {
      const msg = toErrorMessage(err);
      this.setState({
        phase: "error",
        recordingPath: null,
        lastError: msg,
      });
      return {
        text: "",
        locale: requestedLocale,
        durationMillis,
        usedOnDeviceSpeech: false,
      };
    } finally {
      if (recordingPath) {
        try {
          voice.deleteRecording(recordingPath);
        } catch {
          // Ignore file cleanup failure
        }
      }
      try {
        voice.setKeepAwake(false);
      } catch {
        // Ignore
      }
      try {
        await voice.releaseRecording();
      } catch {
        // Ignore
      }
    }
  }

  async cancelDictation(): Promise<void> {
    const voice = getPsiVoice();
    const recordingPath = this.state.recordingPath;
    this.stopMeteringTimer();
    try {
      await voice.stopRecording();
    } catch {
      // Ignore if not actively recording
    }
    if (recordingPath) {
      try {
        voice.deleteRecording(recordingPath);
      } catch {
        // Ignore
      }
    }
    try {
      voice.setKeepAwake(false);
    } catch {
      // Ignore
    }
    try {
      await voice.releaseRecording();
    } catch {
      // Ignore
    }
    this.setState({
      phase: "idle",
      recordingPath: null,
      durationMillis: 0,
      meteringDb: -160,
      normalizedLevel: 0,
      lastError: null,
    });
  }
}

export const voiceCall = new VoiceCallRuntime();
