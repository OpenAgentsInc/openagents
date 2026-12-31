import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OAVoice";

export interface VoiceRecordingSample {
  readonly durationMillis: number;
  /** Average power in dBFS, about -160 (silence) to 0. */
  readonly metering: number;
}

/** An audio input route reported by the OS. */
export interface VoiceAudioInput {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
}

/**
 * Composer voice dictation engine: microphone capture, 16 kHz mono s16le PCM decode,
 * audio route selection, and on-device speech recognition (Apple SpeechTranscriber on iOS 26+
 * and Android on-device SpeechRecognizer on Android 13+).
 */
@iOS({ language: "swift", implementation: { className: "HybridOAVoice" } })
@Android({ language: "kotlin", implementation: { className: "HybridOAVoice" } })
export declare class OAVoice extends HybridObject {
  public constructor();

  /** `granted`, `denied` (Settings only), or `undetermined`. */
  microphonePermission(): string;
  /** Asks once; resolves whether microphone access is granted. */
  requestMicrophonePermission(): Promise<boolean>;

  /** Activates the recording audio session so external/Bluetooth routes can be queried and selected. */
  configureRecordingSession(allowBluetooth: boolean): Promise<void>;
  /** Connected microphone inputs; on iOS, call after `configureRecordingSession` to include Bluetooth/wired routes. */
  availableInputs(): VoiceAudioInput[];
  /** Routes recording to `uid` (empty string resets to system default). */
  setPreferredInput(uid: string): Promise<void>;
  /** Keeps the display awake while dictating. */
  setKeepAwake(enabled: boolean): void;

  /** Prepares a new temporary recording file (`.m4a` on iOS, `.pcm` on Android); resolves its path. */
  prepareRecording(): Promise<string>;
  /** Starts capturing into the prepared file until `stopRecording`. */
  startRecording(): void;
  stopRecording(): Promise<void>;
  /** The live recording's elapsed duration and power level in dBFS, or `undefined` when not capturing. */
  sampleRecording(): VoiceRecordingSample | undefined;
  /** Cleans up abandoned temp recordings and deactivates the record session so background audio resumes. */
  releaseRecording(): Promise<void>;
  /** Deletes a temporary recording file at `path`. */
  deleteRecording(path: string): void;
  /** Reads the raw recording bytes at `path`. */
  readRecording(path: string): Promise<ArrayBuffer>;
  /** Decodes a finished recording file into 16 kHz mono signed 16-bit little-endian PCM bytes. */
  decodeRecording(path: string): Promise<ArrayBuffer>;

  /** Whether on-device speech recognition API is available on this OS version (iOS 26+ / Android 13+). */
  isAppleSpeechAvailable(): boolean;
  /**
   * Whether on-device transcription can run: `isAppleSpeechAvailable` on iOS; on Android the
   * recognizer must also report an installed or downloadable offline language pack.
   */
  hasOnDeviceSpeech(): Promise<boolean>;
  /** The user's preferred BCP-47 language tags, most preferred first. */
  preferredLocales(): string[];
  /** Prepares/installs the on-device speech model for `locale`; resolves matched locale or `undefined`. */
  prepareAppleSpeech(locale: string): Promise<string | undefined>;
  /** Transcribes a finished recording file on-device using the matched `locale`. */
  transcribeWithAppleSpeech(path: string, locale: string): Promise<string>;
}
