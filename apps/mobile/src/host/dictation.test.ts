import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_OPENAGENTS_STT_BASE_URL,
  DEFAULT_OPENAGENTS_STT_PATH,
  DictationController,
  encodePcmToBase64,
  mergeDictationTranscript,
  normalizeMeteringDb,
  type DictationMeteringSample,
  type OAVoiceBridge,
  type VoiceAudioInput,
  type VoiceRecordingSample,
} from "./dictation.ts";

interface MockVoiceState {
  permission: string;
  requestPermissionResult: boolean;
  inputs: VoiceAudioInput[];
  locales: string[];
  appleSpeechAvailable: boolean;
  hasOnDeviceSpeech: boolean;
  matchedLocale: string | undefined;
  onDeviceTranscript: string;
  pcmBytes: Uint8Array;
  sample: VoiceRecordingSample | undefined;
  recordingCounter: number;
  liveFiles: Set<string>;
  deletedFiles: string[];
  calls: string[];
  failOnStart?: Error;
  failOnStop?: Error;
  failOnTranscribe?: Error;
  failOnDecode?: Error;
  prepareDelayMs?: number;
}

function createMockVoice(overrides: Partial<MockVoiceState> = {}): {
  voice: OAVoiceBridge;
  state: MockVoiceState;
} {
  const state: MockVoiceState = {
    permission: "granted",
    requestPermissionResult: true,
    inputs: [{ uid: "builtin-mic", name: "iPhone Microphone", type: "MicrophoneBuiltIn" }],
    locales: ["en-US"],
    appleSpeechAvailable: true,
    hasOnDeviceSpeech: true,
    matchedLocale: "en-US",
    onDeviceTranscript: "Ship issue six cleanly",
    pcmBytes: new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]),
    sample: { durationMillis: 1250, metering: -31 },
    recordingCounter: 0,
    liveFiles: new Set<string>(),
    deletedFiles: [],
    calls: [],
    ...overrides,
  };

  const voice: OAVoiceBridge = {
    microphonePermission: () => {
      state.calls.push("microphonePermission");
      return state.permission;
    },
    requestMicrophonePermission: async () => {
      state.calls.push("requestMicrophonePermission");
      if (state.requestPermissionResult) {
        state.permission = "granted";
      } else {
        state.permission = "denied";
      }
      return state.requestPermissionResult;
    },
    configureRecordingSession: async (allowBluetooth: boolean) => {
      state.calls.push(`configureRecordingSession:${allowBluetooth}`);
    },
    availableInputs: () => {
      state.calls.push("availableInputs");
      return state.inputs;
    },
    setPreferredInput: async (uid: string) => {
      state.calls.push(`setPreferredInput:${uid}`);
    },
    setKeepAwake: (enabled: boolean) => {
      state.calls.push(`setKeepAwake:${enabled}`);
    },
    prepareRecording: async () => {
      state.calls.push("prepareRecording");
      if (state.prepareDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, state.prepareDelayMs));
      }
      state.recordingCounter += 1;
      const path = `/tmp/oa-dictation-${state.recordingCounter}.m4a`;
      state.liveFiles.add(path);
      return path;
    },
    startRecording: () => {
      state.calls.push("startRecording");
      if (state.failOnStart) throw state.failOnStart;
    },
    stopRecording: async () => {
      state.calls.push("stopRecording");
      if (state.failOnStop) throw state.failOnStop;
    },
    sampleRecording: () => {
      state.calls.push("sampleRecording");
      return state.sample;
    },
    releaseRecording: async () => {
      state.calls.push("releaseRecording");
    },
    deleteRecording: (path: string) => {
      state.calls.push(`deleteRecording:${path}`);
      state.liveFiles.delete(path);
      state.deletedFiles.push(path);
    },
    readRecording: async () => {
      state.calls.push("readRecording");
      return state.pcmBytes.slice().buffer;
    },
    decodeRecording: async (path: string) => {
      state.calls.push(`decodeRecording:${path}`);
      if (state.failOnDecode) throw state.failOnDecode;
      return state.pcmBytes.slice().buffer;
    },
    isAppleSpeechAvailable: () => {
      state.calls.push("isAppleSpeechAvailable");
      return state.appleSpeechAvailable;
    },
    hasOnDeviceSpeech: async () => {
      state.calls.push("hasOnDeviceSpeech");
      return state.hasOnDeviceSpeech;
    },
    preferredLocales: () => {
      state.calls.push("preferredLocales");
      return state.locales;
    },
    prepareAppleSpeech: async (locale: string) => {
      state.calls.push(`prepareAppleSpeech:${locale}`);
      return state.matchedLocale;
    },
    transcribeWithAppleSpeech: async (path: string, locale: string) => {
      state.calls.push(`transcribeWithAppleSpeech:${path}:${locale}`);
      if (state.failOnTranscribe) throw state.failOnTranscribe;
      return state.onDeviceTranscript;
    },
  };

  return { voice, state };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("dictation helpers", () => {
  it("normalizes dBFS metering smoothly into [0, 1]", () => {
    expect(normalizeMeteringDb(-160)).toBe(0);
    expect(normalizeMeteringDb(-60)).toBe(0);
    expect(normalizeMeteringDb(Number.NaN)).toBe(0);
    expect(normalizeMeteringDb(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(normalizeMeteringDb(-31)).toBeCloseTo(0.5, 5);
    expect(normalizeMeteringDb(-2)).toBe(1);
    expect(normalizeMeteringDb(0)).toBe(1);
  });

  it("encodes 16 kHz PCM ArrayBuffer bytes to standard base64", () => {
    const bytes = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xff]);
    const expected = Buffer.from(bytes).toString("base64");
    expect(encodePcmToBase64(bytes.buffer)).toBe(expected);
    expect(encodePcmToBase64(new ArrayBuffer(0))).toBe("");
  });

  it("merges dictated transcript while preserving existing draft text and cursor position", () => {
    expect(mergeDictationTranscript("", "  hello world  ")).toBe("hello world");
    expect(mergeDictationTranscript("   ", "hello")).toBe("hello");
    expect(mergeDictationTranscript("Check status", "   ")).toBe("Check status");
    expect(mergeDictationTranscript("Check status", "and run tests")).toBe(
      "Check status and run tests",
    );
    expect(mergeDictationTranscript("Check status ", "and run tests")).toBe(
      "Check status and run tests",
    );
    expect(mergeDictationTranscript("Line 1\n", "Line 2")).toBe("Line 1\nLine 2");
    expect(
      mergeDictationTranscript("Fix the bug now.", "critical", {
        selectionStart: 8,
        selectionEnd: 8,
      }),
    ).toBe("Fix the critical bug now.");
    expect(
      mergeDictationTranscript("Hello world!", "openagents", {
        selectionStart: 6,
        selectionEnd: 11,
      }),
    ).toBe("Hello openagents!");
  });
});

describe("DictationController", () => {
  it("completes hold-to-dictate fast path with on-device ASR, live metering, draft preservation, and temp cleanup", async () => {
    vi.useFakeTimers();
    const { voice, state } = createMockVoice({
      onDeviceTranscript: "please run pnpm test",
      sample: { durationMillis: 900, metering: -31 },
    });

    let draft = "Before pushing,";
    const meteringSamples: DictationMeteringSample[] = [];
    const phases: string[] = [];

    const controller = new DictationController({
      voice,
      meteringIntervalMs: 50,
      getDraft: () => draft,
      setDraft: (next) => {
        draft = next;
      },
      onMetering: (sample) => meteringSamples.push(sample),
    });
    controller.subscribe((s) => phases.push(s.phase));

    await controller.startHoldDictation({ allowBluetooth: true });
    expect(controller.getState().phase).toBe("recording");
    expect(controller.getState().mode).toBe("hold");

    vi.advanceTimersByTime(110);
    expect(meteringSamples.length).toBeGreaterThanOrEqual(2);
    expect(meteringSamples[0]!.level).toBeCloseTo(0.5, 5);
    expect(meteringSamples[0]!.meteringDb).toBe(-31);

    const result = await controller.releaseHoldDictation();
    expect(result.ok).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.source).toBe("on-device");
    expect(result.text).toBe("please run pnpm test");
    expect(result.mergedDraft).toBe("Before pushing, please run pnpm test");
    expect(draft).toBe("Before pushing, please run pnpm test");
    expect(controller.getState().phase).toBe("idle");
    expect(controller.getState().mode).toBeNull();
    expect(state.liveFiles.size).toBe(0);
    expect(state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(state.calls).toContain("releaseRecording");
    expect(state.calls).toContain("setKeepAwake:false");
    expect(phases).toContain("preparing");
    expect(phases).toContain("recording");
    expect(phases).toContain("transcribing");
    expect(phases[phases.length - 1]).toBe("idle");
  });

  it("handles hold release arriving while recording is still preparing", async () => {
    const { voice, state } = createMockVoice({
      prepareDelayMs: 30,
      onDeviceTranscript: "quick hold",
    });
    const controller = new DictationController({ voice });

    const startPromise = controller.startHoldDictation();
    // Release immediately while prepareRecording() is still pending.
    const releasePromise = controller.releaseHoldDictation();
    const [, result] = await Promise.all([startPromise, releasePromise]);

    expect(result.ok).toBe(true);
    expect(result.text).toBe("quick hold");
    expect(controller.getState().phase).toBe("idle");
    expect(state.liveFiles.size).toBe(0);
    expect(state.calls).toContain("releaseRecording");
  });

  it("supports tap-to-dictate start and stop toggle without clobbering hold mode", async () => {
    const { voice, state } = createMockVoice({
      onDeviceTranscript: "summarize the diff",
    });
    let draft = "Draft:";

    const controller = new DictationController({
      voice,
      getDraft: () => draft,
      setDraft: (next) => {
        draft = next;
      },
    });

    const firstTap = await controller.toggleTapDictation();
    expect(firstTap.action).toBe("started");
    expect(controller.getState().phase).toBe("recording");
    expect(controller.getState().mode).toBe("tap");

    // Calling releaseHoldDictation while in tap mode must be a safe no-op.
    const ignoredHoldRelease = await controller.releaseHoldDictation();
    expect(ignoredHoldRelease.cancelled).toBe(true);
    expect(controller.getState().phase).toBe("recording");

    const secondTap = await controller.toggleTapDictation();
    expect(secondTap.action).toBe("stopped");
    if (secondTap.action === "stopped") {
      expect(secondTap.result.ok).toBe(true);
      expect(secondTap.result.source).toBe("on-device");
      expect(secondTap.result.mergedDraft).toBe("Draft: summarize the diff");
    }
    expect(draft).toBe("Draft: summarize the diff");
    expect(controller.getState().phase).toBe("idle");
    expect(state.liveFiles.size).toBe(0);
    expect(state.calls).toContain("releaseRecording");
  });

  it("requests microphone permission when undetermined and blocks cleanly when denied", async () => {
    const grantedMock = createMockVoice({
      permission: "undetermined",
      requestPermissionResult: true,
      onDeviceTranscript: "granted speech",
    });
    const controllerGranted = new DictationController({ voice: grantedMock.voice });
    const startTap = await controllerGranted.toggleTapDictation();
    expect(startTap.action).toBe("started");
    expect(grantedMock.state.calls).toContain("requestMicrophonePermission");
    await controllerGranted.cancelDictation();

    const deniedMock = createMockVoice({
      permission: "denied",
    });
    const controllerDenied = new DictationController({ voice: deniedMock.voice });
    const deniedTap = await controllerDenied.toggleTapDictation();
    expect(deniedTap.action).toBe("error");
    expect(controllerDenied.getState().phase).toBe("error");
    expect(controllerDenied.getState().permission).toBe("denied");
    expect(controllerDenied.getState().lastError).toMatch(/OS Settings/i);
    expect(deniedMock.state.calls).not.toContain("prepareRecording");
    expect(deniedMock.state.calls).not.toContain("startRecording");
  });

  it("falls back to paired host 16 kHz PCM STT and then OpenAgents /api/v1/tools/audio/stt", async () => {
    const pcmBytes = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]);
    const { voice, state } = createMockVoice({
      hasOnDeviceSpeech: false,
      appleSpeechAvailable: false,
      pcmBytes,
    });

    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url, headers, body });

      if (url.startsWith("http://192.168.1.42:49375")) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(
        JSON.stringify({ ok: true, mode: "stt", transcript: "fallback from openagents cloud" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    let draft = "Existing note";
    const controller = new DictationController({
      voice,
      fetchImpl,
      getDraft: () => draft,
      setDraft: (next) => {
        draft = next;
      },
      sttFallback: {
        pairedHost: {
          activeUrl: "http://192.168.1.42:49375",
          sessionToken: "host-session-tok",
        },
        cloudStt: {
          authToken: "oa-cloud-tok",
          teamId: "team_123",
        },
      },
    });

    await controller.startHoldDictation();
    const result = await controller.releaseHoldDictation();

    expect(result.ok).toBe(true);
    expect(result.source).toBe("cloud-stt");
    expect(result.text).toBe("fallback from openagents cloud");
    expect(draft).toBe("Existing note fallback from openagents cloud");

    expect(requests.length).toBe(2);
    expect(requests[0]!.url).toBe(`http://192.168.1.42:49375${DEFAULT_OPENAGENTS_STT_PATH}`);
    expect(requests[0]!.headers["Authorization"]).toBe("Bearer host-session-tok");
    expect(requests[1]!.url).toBe(`${DEFAULT_OPENAGENTS_STT_BASE_URL}${DEFAULT_OPENAGENTS_STT_PATH}`);
    expect(requests[1]!.headers["Authorization"]).toBe("Bearer oa-cloud-tok");
    expect(requests[1]!.headers["x-openagents-team-id"]).toBe("team_123");
    expect(requests[1]!.body["audioBase64"]).toBe(encodePcmToBase64(pcmBytes.buffer));
    expect(requests[1]!.body["format"]).toBe("pcm_s16le");
    expect(requests[1]!.body["sampleRate"]).toBe(16_000);
    expect(requests[1]!.body["channels"]).toBe(1);

    expect(state.liveFiles.size).toBe(0);
    expect(state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(state.calls).toContain("releaseRecording");
  });

  it("falls back to paired host STT when on-device ASR throws at runtime", async () => {
    const { voice, state } = createMockVoice({
      hasOnDeviceSpeech: true,
      failOnTranscribe: new Error("SpeechAnalyzer interrupted"),
    });

    const fetchImpl: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ transcript: "rescued by paired host" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const controller = new DictationController({
      voice,
      fetchImpl,
      sttFallback: {
        pairedHost: {
          activeUrl: "http://127.0.0.1:49375",
          sessionToken: "tok",
        },
      },
    });

    await controller.toggleTapDictation();
    const stopTap = await controller.toggleTapDictation();
    expect(stopTap.action).toBe("stopped");
    if (stopTap.action === "stopped") {
      expect(stopTap.result.ok).toBe(true);
      expect(stopTap.result.source).toBe("paired-host");
      expect(stopTap.result.text).toBe("rescued by paired host");
    }
    expect(state.liveFiles.size).toBe(0);
    expect(state.calls).toContain("releaseRecording");
  });

  it("guarantees temp recording deletion and session release even when start, stop, decode, or STT fail", async () => {
    // 1. startRecording() throws after prepareRecording() created a temp file.
    const startFail = createMockVoice({
      failOnStart: new Error("AVAudioRecorder failed to start"),
    });
    const c1 = new DictationController({ voice: startFail.voice });
    const tapErr = await c1.toggleTapDictation();
    expect(tapErr.action).toBe("error");
    expect(startFail.state.liveFiles.size).toBe(0);
    expect(startFail.state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(startFail.state.calls).toContain("setKeepAwake:false");
    expect(startFail.state.calls).toContain("releaseRecording");

    // 2. stopRecording() throws.
    const stopFail = createMockVoice({
      failOnStop: new Error("Audio engine died on stop"),
    });
    const c2 = new DictationController({ voice: stopFail.voice });
    await c2.startHoldDictation();
    const stopRes = await c2.releaseHoldDictation();
    expect(stopRes.ok).toBe(false);
    expect(stopRes.error).toContain("Audio engine died on stop");
    expect(stopFail.state.liveFiles.size).toBe(0);
    expect(stopFail.state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(stopFail.state.calls).toContain("releaseRecording");

    // 3. On-device unavailable AND decodeRecording() throws.
    const decodeFail = createMockVoice({
      hasOnDeviceSpeech: false,
      appleSpeechAvailable: false,
      failOnDecode: new Error("ExtAudioFileRead failed"),
    });
    const c3 = new DictationController({
      voice: decodeFail.voice,
      sttFallback: { cloudStt: { authToken: "tok" } },
    });
    await c3.startHoldDictation();
    const decodeRes = await c3.releaseHoldDictation();
    expect(decodeRes.ok).toBe(false);
    expect(decodeRes.error).toContain("ExtAudioFileRead failed");
    expect(decodeFail.state.liveFiles.size).toBe(0);
    expect(decodeFail.state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(decodeFail.state.calls).toContain("releaseRecording");

    // 4. HTTP STT returns 500 error.
    const httpFail = createMockVoice({
      hasOnDeviceSpeech: false,
      appleSpeechAvailable: false,
    });
    const c4 = new DictationController({
      voice: httpFail.voice,
      fetchImpl: async () => new Response("gateway unavailable", { status: 500 }),
      sttFallback: { cloudStt: { authToken: "tok" } },
    });
    await c4.startHoldDictation();
    const httpRes = await c4.releaseHoldDictation();
    expect(httpRes.ok).toBe(false);
    expect(httpRes.error).toContain("HTTP 500");
    expect(httpFail.state.liveFiles.size).toBe(0);
    expect(httpFail.state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(httpFail.state.calls).toContain("releaseRecording");
  });

  it("cancels cleanly without modifying draft and deletes temp recording", async () => {
    const { voice, state } = createMockVoice();
    let draft = "Keep this exact draft";
    const controller = new DictationController({
      voice,
      getDraft: () => draft,
      setDraft: (next) => {
        draft = next;
      },
    });

    await controller.toggleTapDictation();
    expect(state.liveFiles.size).toBe(1);

    const cancelledState = await controller.cancelDictation();
    expect(cancelledState.phase).toBe("idle");
    expect(cancelledState.mode).toBeNull();
    expect(draft).toBe("Keep this exact draft");
    expect(state.liveFiles.size).toBe(0);
    expect(state.deletedFiles).toEqual(["/tmp/oa-dictation-1.m4a"]);
    expect(state.calls).toContain("releaseRecording");
  });
});
