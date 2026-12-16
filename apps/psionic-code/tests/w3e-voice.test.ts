import { describe, expect, it } from "vitest"
import {
  AudioCaptureError,
  VOICE_CHANNELS,
  VOICE_SAMPLE_RATE,
  buildCaptureSpawnSpec,
  classifyCaptureStderr,
  computeFloat32RmsLevel,
  computePcm16RawRms,
  computePcm16RmsLevel,
  createMockAudioCaptureAdapter,
  decodeWavHeader,
  encodeWavFromPcm16,
  float32ToPcm16,
  hasVoiceActivity,
  pcm16ToFloat32,
  resampleLinear,
  runMicPreflight
} from "../src/voice/audioCapture.ts"
import {
  PushToTalkController,
  applyVoiceDraftUpdate,
  parseVoiceSlashArgs,
  type PushToTalkSnapshot,
  type VoiceTranscriptEvent
} from "../src/voice/pushToTalk.ts"
import {
  LocalMetalSttClient,
  LocalSttError,
  SUPPORTED_VOICE_LANGUAGES,
  assertLocalSttLoopbackUrl,
  discoverLocalSttBackend,
  joinDictatedTranscript,
  listSupportedVoiceLanguages,
  needsDictationSpaceBetween,
  normalizeTranscriptText,
  normalizeVoiceLanguage,
  type SttStreamEvent
} from "../src/voice/streamStt.ts"
import {
  VOICE_SPINNER_FRAMES,
  WAVEFORM_BLOCKS,
  VoiceWaveformHudController,
  WaveformMeter,
  formatVoiceElapsed,
  formatVoiceHudStyledText,
  formatVoiceHudText,
  levelToWaveformGlyph,
  renderWaveformString,
  resolvePrefersReducedMotion
} from "../src/voice/waveformHud.ts"

// ---------------------------------------------------------------------------
// Deterministic fake clock + timer scheduler for zero-flakiness timing tests
// ---------------------------------------------------------------------------

interface ScheduledTask {
  readonly id: number
  readonly runAt: number
  readonly fn: () => void
  cancelled: boolean
}

function createFakeClock(initialMs = 1_000) {
  let currentMs = initialMs
  let nextId = 1
  const tasks: Array<ScheduledTask> = []

  const timers = {
    setTimeout(fn: () => void, ms: number): number {
      const id = nextId
      nextId += 1
      tasks.push({ id, runAt: currentMs + Math.max(0, ms), fn, cancelled: false })
      return id
    },
    clearTimeout(handle: unknown): void {
      const id = Number(handle)
      for (const t of tasks) {
        if (t.id === id) t.cancelled = true
      }
    }
  }

  const advance = (deltaMs: number): void => {
    const target = currentMs + Math.max(0, deltaMs)
    while (true) {
      let earliestIdx = -1
      for (let i = 0; i < tasks.length; i += 1) {
        const t = tasks[i]!
        if (t.cancelled || t.runAt > target) continue
        if (earliestIdx === -1 || t.runAt < tasks[earliestIdx]!.runAt) {
          earliestIdx = i
        }
      }
      if (earliestIdx === -1) break
      const task = tasks.splice(earliestIdx, 1)[0]!
      if (task.cancelled) continue
      currentMs = task.runAt
      task.fn()
    }
    currentMs = target
  }

  const activeTimerCount = (): number => tasks.filter((t) => !t.cancelled).length

  return {
    now: () => currentMs,
    timers,
    advance,
    activeTimerCount
  }
}

function makeMockFetch(
  responder: (url: string, init?: RequestInit) => Response | Promise<Response>
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    return responder(url, init)
  }) as typeof fetch
}

// ===========================================================================
// 1. Local Audio Capture & Mic Preflight (`audioCapture.ts`)
// ===========================================================================

describe("w3e audioCapture — mic preflight, PCM/WAV & RMS metering", () => {
  it("selects platform-appropriate capture backends and builds valid 16kHz mono argv specs", async () => {
    const macPreflight = await runMicPreflight({
      platform: "darwin",
      resolveBinary: (name) => (name === "rec" ? "/opt/homebrew/bin/rec" : undefined)
    })
    expect(macPreflight.ok).toBe(true)
    expect(macPreflight.backend).toBe("rec")
    expect(macPreflight.commandPath).toBe("/opt/homebrew/bin/rec")

    const linuxPreflight = await runMicPreflight({
      platform: "linux",
      resolveBinary: (name) => (name === "arecord" ? "/usr/bin/arecord" : undefined)
    })
    expect(linuxPreflight.ok).toBe(true)
    expect(linuxPreflight.backend).toBe("arecord")

    const recSpec = buildCaptureSpawnSpec("rec", "/opt/homebrew/bin/rec", { platform: "darwin" })
    expect(recSpec.args).toContain("16000")
    expect(recSpec.args).toContain("signed-integer")

    const soxSpec = buildCaptureSpawnSpec("sox", "/opt/homebrew/bin/sox", { platform: "darwin" })
    expect(soxSpec.args).toContain("coreaudio")

    const ffmpegSpec = buildCaptureSpawnSpec("ffmpeg", "/opt/homebrew/bin/ffmpeg", {
      platform: "darwin"
    })
    expect(ffmpegSpec.args).toContain("avfoundation")
    expect(ffmpegSpec.args).toContain("pcm_s16le")

    const arecordSpec = buildCaptureSpawnSpec("arecord", "/usr/bin/arecord", {
      platform: "linux",
      device: "hw:1,0"
    })
    expect(arecordSpec.args).toContain("S16_LE")
    expect(arecordSpec.args).toContain("hw:1,0")
  })

  it("reports missing capture binaries and classifies macOS/Linux mic permission errors", async () => {
    const missing = await runMicPreflight({
      platform: "darwin",
      resolveBinary: () => undefined
    })
    expect(missing.ok).toBe(false)
    expect(missing.errorCode).toBe("NO_CAPTURE_BACKEND")
    expect(missing.permissionStatus).toBe("unavailable")
    expect(missing.remediation).toContain("brew install sox")

    const denied = await runMicPreflight({
      platform: "darwin",
      resolveBinary: (name) => (name === "ffmpeg" ? "/opt/homebrew/bin/ffmpeg" : undefined),
      probeDevice: async () => ({
        ok: false,
        stderr: "AVFoundation audio capture not authorized (TCC microphone access denied)"
      })
    })
    expect(denied.ok).toBe(false)
    expect(denied.errorCode).toBe("PERMISSION_DENIED")
    expect(denied.permissionStatus).toBe("denied")
    expect(denied.remediation).toContain("Privacy & Security > Microphone")

    const busy = classifyCaptureStderr("arecord: main:831: audio open error: Device or resource busy", "linux")
    expect(busy.code).toBe("DEVICE_BUSY")

    const noDev = classifyCaptureStderr("sox FAIL formats: can't open input `default': no default audio input", "darwin")
    expect(noDev.code).toBe("NO_INPUT_DEVICE")
  })

  it("encodes/decodes 16kHz mono WAV headers, resamples cleanly, and meters RMS in [0, 1]", () => {
    // 100ms of 440Hz sine at amplitude 0.4
    const n = 1600
    const tone = new Int16Array(n)
    for (let i = 0; i < n; i += 1) {
      tone[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / VOICE_SAMPLE_RATE) * 0.4 * 0x7fff)
    }
    const silence = new Int16Array(n)

    const silenceRms = computePcm16RmsLevel(silence)
    const toneRawRms = computePcm16RawRms(tone)
    const tonePerceptualRms = computePcm16RmsLevel(tone)

    expect(silenceRms).toBe(0)
    expect(toneRawRms).toBeGreaterThan(0.25)
    expect(toneRawRms).toBeLessThan(0.32)
    expect(tonePerceptualRms).toBeGreaterThan(toneRawRms)
    expect(tonePerceptualRms).toBeLessThanOrEqual(1)

    expect(hasVoiceActivity(silence)).toBe(false)
    expect(hasVoiceActivity(tone)).toBe(true)

    // Float32 <-> PCM16 + resampling
    const f32 = pcm16ToFloat32(tone)
    expect(computeFloat32RmsLevel(f32)).toBeCloseTo(tonePerceptualRms, 3)
    const downsampled = resampleLinear(f32, 48_000, 16_000)
    expect(downsampled.length).toBe(Math.round(f32.length / 3))
    const backToPcm = float32ToPcm16(f32)
    expect(backToPcm.length).toBe(tone.length)

    // WAV header round-trip
    const wav = encodeWavFromPcm16(tone, { sampleRate: VOICE_SAMPLE_RATE, channels: VOICE_CHANNELS })
    expect(wav.byteLength).toBe(44 + tone.byteLength)
    const parsed = decodeWavHeader(wav)
    expect(parsed).toEqual({
      sampleRate: 16_000,
      channels: 1,
      bitsPerSample: 16,
      dataOffset: 44,
      dataByteLength: tone.byteLength
    })
  })

  it("streams chunks & RMS levels through deterministic mock capture adapter without spawning", async () => {
    const mock = createMockAudioCaptureAdapter()
    const levels: Array<number> = []
    const seqs: Array<number> = []

    const preflight = await mock.adapter.preflight()
    expect(preflight.ok).toBe(true)
    expect(preflight.backend).toBe("mock")

    const handle = await mock.adapter.start({
      onChunk: (c) => seqs.push(c.seq),
      onLevel: (rms) => levels.push(rms)
    })
    expect(handle.isActive()).toBe(true)

    mock.pushSilence(100)
    mock.pushTone({ amplitude: 0.5, durationMs: 200 })

    expect(seqs).toEqual([1, 2])
    expect(levels[0]).toBe(0)
    expect(levels[1]).toBeGreaterThan(0.5)

    const clip = await handle.stop()
    expect(handle.isActive()).toBe(false)
    expect(clip.durationMs).toBe(300)
    expect(clip.speechDetected).toBe(true)
    expect(clip.chunkCount).toBe(2)
    expect(decodeWavHeader(clip.wav)?.sampleRate).toBe(16_000)
    expect(mock.getStartCount()).toBe(1)
    expect(mock.getStopCount()).toBe(1)
  })
})

// ===========================================================================
// 2. Local Metal Streaming STT + 23 Languages + Normalization (`streamStt.ts`)
// ===========================================================================

describe("w3e streamStt — loopback guard, local Metal STT, 23 languages & normalization", () => {
  it("strictly enforces loopback-only endpoints and blocks all remote/obfuscated URLs", () => {
    expect(assertLocalSttLoopbackUrl("http://127.0.0.1:8095")).toBe("http://127.0.0.1:8095")
    expect(assertLocalSttLoopbackUrl("http://localhost:18795/v1/audio/transcriptions")).toBe(
      "http://localhost:18795/v1/audio/transcriptions"
    )
    expect(assertLocalSttLoopbackUrl("http://[::1]:8095")).toBe("http://[::1]:8095")

    const forbiddenUrls = [
      "https://stt.example.com/v1/audio/transcriptions",
      "http://192.168.1.42:8095/v1/audio/transcriptions",
      "https://127.0.0.1:8095/v1/audio/transcriptions",
      "http://user:pass@127.0.0.1:8095/v1/audio/transcriptions",
      "http://0x7f000001:8095",
      "http://0177.0.0.1:8095",
      "http://127.1:8095",
      "http://0.0.0.0:8095"
    ]
    for (const bad of forbiddenUrls) {
      expect(() => assertLocalSttLoopbackUrl(bad)).toThrow(LocalSttError)
      expect(() => new LocalMetalSttClient({ endpointUrl: bad })).toThrow(LocalSttError)
    }
  })

  it("supports all 23 languages with accurate BCP-47 locale normalization", () => {
    const langs = listSupportedVoiceLanguages()
    expect(langs.length).toBe(23)
    expect(SUPPORTED_VOICE_LANGUAGES.length).toBe(23)

    const codes = new Set(langs.map((l) => l.code))
    expect(codes.size).toBe(23)

    expect(normalizeVoiceLanguage("auto")).toMatchObject({ code: "auto", bcp47: "auto", isAuto: true, supported: true })
    expect(normalizeVoiceLanguage("en_US.UTF-8")).toMatchObject({ code: "en", bcp47: "en-US", supported: true })
    expect(normalizeVoiceLanguage("en-gb")).toMatchObject({ code: "en", bcp47: "en-GB", supported: true })
    expect(normalizeVoiceLanguage("pt_br")).toMatchObject({ code: "pt", bcp47: "pt-BR", supported: true })
    expect(normalizeVoiceLanguage("zh-hant-tw")).toMatchObject({ code: "zh", bcp47: "zh-Hant-TW", isCjk: true, supported: true })
    expect(normalizeVoiceLanguage("nb-NO")).toMatchObject({ code: "no", bcp47: "nb-NO", supported: true })
    expect(normalizeVoiceLanguage("日本語")).toMatchObject({ code: "ja", bcp47: "ja-JP", isCjk: true, supported: true })
    expect(normalizeVoiceLanguage("Español")).toMatchObject({ code: "es", bcp47: "es-ES", supported: true })
    expect(normalizeVoiceLanguage("klingon-XX")).toMatchObject({ code: "auto", supported: false })
  })

  it("normalizes code/punctuation phrases and joins dictated text cleanly at cursor boundaries", () => {
    expect(
      normalizeTranscriptText("Open voice dot coax in src slash main dot ts .", { codeAware: true })
    ).toBe("Open voice.coax in src/main.ts.")

    expect(
      normalizeTranscriptText("Use snake case user id and camel case get user name", {
        codeAware: true
      })
    ).toBe("Use user_id and getUserName")

    expect(
      normalizeTranscriptText("Set all caps max size with kebab case dry run", { codeAware: true })
    ).toBe("Set MAX_SIZE with dry-run")

    expect(
      normalizeTranscriptText("Call open paren x close paren new line return x", {
        codeAware: true
      })
    ).toBe("Call (x)\nreturn x")

    // Digits stay protected from symbol/casing rewriting
    expect(
      normalizeTranscriptText("Version 3 dot 2 timeout 200", { codeAware: true })
    ).toBe("Version 3 dot 2 timeout 200")

    // Filler stripping transfers leading capital
    expect(
      normalizeTranscriptText("Um, open the file, uh, please.", { stripFillers: true })
    ).toBe("Open the file, please.")

    // Exact dj_gap boundary joining rules
    expect(needsDictationSpaceBetween("a", "b")).toBe(true)
    expect(needsDictationSpaceBetween("(", "x")).toBe(false)
    expect(needsDictationSpaceBetween("x", ".")).toBe(false)
    expect(needsDictationSpaceBetween(" ", "x")).toBe(false)

    expect(joinDictatedTranscript("Fix", "the bug", "now")).toMatchObject({
      text: "Fix the bug now",
      cursorOffset: 11
    })
    expect(joinDictatedTranscript("fn(", "arg", ")")).toMatchObject({
      text: "fn(arg)",
      cursorOffset: 6
    })
    expect(joinDictatedTranscript("Hello", "world", ".")).toMatchObject({
      text: "Hello world.",
      cursorOffset: 11
    })
  })

  it("streams partial & final events from local loopback HTTP SSE and gates cancelled tickets", async () => {
    let seenUrl = ""
    let seenAuth = ""
    const fetchImpl = makeMockFetch((url, init) => {
      seenUrl = url
      const headers = new Headers(init?.headers)
      seenAuth = headers.get("authorization") ?? ""
      const sseBody = [
        'data: {"text":"refactor","final":false}',
        'data: {"text":"refactor voice dot ts","final":false}',
        'data: {"text":"refactor voice dot ts","language":"en","final":true}',
        "data: [DONE]"
      ].join("\n")
      return new Response(sseBody, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" }
      })
    })

    const client = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:8095",
      authToken: "local-secret",
      engine: "parakeet",
      language: "en-US",
      codeAware: true,
      fetchImpl
    })

    const events: Array<SttStreamEvent> = []
    const session = client.startStream({
      onEvent: (ev) => events.push(ev)
    })

    const wav = encodeWavFromPcm16(new Int16Array(320))
    const finalEv = await session.finalize({
      pcm16: new Uint8Array(640),
      wav,
      sampleRate: 16_000,
      channels: 1,
      durationMs: 20,
      peakRms: 0.4,
      averageRms: 0.3,
      speechDetected: true,
      chunkCount: 1,
      truncated: false
    })

    expect(seenUrl).toContain("http://127.0.0.1:8095/v1/audio/transcriptions")
    expect(seenUrl).toContain("language=en")
    expect(seenAuth).toBe("Bearer local-secret")
    expect(finalEv?.normalizedText).toBe("refactor voice.ts")
    expect(finalEv?.engine).toBe("parakeet")
    expect(events.filter((e) => e.type === "partial").length).toBe(2)
    expect(events.filter((e) => e.type === "final").length).toBe(1)

    // Cancelled ticket must never emit late events
    let resolveSlow!: (res: Response) => void
    const slowClient = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:8095",
      fetchImpl: makeMockFetch(() => new Promise<Response>((r) => { resolveSlow = r }))
    })
    const lateEvents: Array<SttStreamEvent> = []
    const slowSession = slowClient.startStream({ onEvent: (e) => lateEvents.push(e) })
    const p = slowSession.finalize({
      pcm16: new Uint8Array(640),
      wav,
      sampleRate: 16_000,
      channels: 1,
      durationMs: 20,
      peakRms: 0.4,
      averageRms: 0.3,
      speechDetected: true,
      chunkCount: 1,
      truncated: false
    })
    slowSession.cancel()
    resolveSlow(new Response(JSON.stringify({ text: "stale transcript" }), { status: 200 }))
    expect(await p).toBeUndefined()
    expect(lateEvents).toHaveLength(0)
  })

  it("supports local CLI subprocess transport (`psionic-transcribe-serve`) and discovers backends", async () => {
    const seenArgs: Array<string> = []
    const client = new LocalMetalSttClient({
      binaryPath: "/mock/bin/psionic-transcribe-serve",
      modelDir: "/mock/models/cohere-transcribe-2/nano",
      engine: "whisper",
      existsSync: (p) => p.startsWith("/mock/"),
      execCli: async (_cmd, args) => {
        seenArgs.push(...args)
        return {
          stdout: JSON.stringify({ text: "hello local metal", language: "en" }),
          stderr: "",
          exitCode: 0
        }
      }
    })

    const backend = await discoverLocalSttBackend({
      binaryPath: "/mock/bin/psionic-transcribe-serve",
      modelDir: "/mock/models/cohere-transcribe-2/nano",
      existsSync: (p) => p.startsWith("/mock/")
    })
    expect(backend.available).toBe(true)
    expect(backend.transport).toBe("local-cli")

    const wav = encodeWavFromPcm16(new Int16Array(320))
    const result = await client.transcribe({
      audioBytes: wav,
      contentType: "audio/wav",
      language: "en-US"
    })
    expect(result.normalizedText).toBe("hello local metal")
    expect(result.engine).toBe("whisper")
    expect(seenArgs).toContain("--transcribe")
    expect(seenArgs).toContain("--model-dir")
    expect(seenArgs).toContain("--json")
  })
})

// ===========================================================================
// 3. Push-to-Talk State Machine (`pushToTalk.ts`)
// ===========================================================================

describe("w3e pushToTalk — hold/release, timeout fallback, toggle, cancel & dispose", () => {
  it("handles Kitty release mode: short tap stays idle, sustained hold records & commits", async () => {
    const clock = createFakeClock()
    const mockMic = createMockAudioCaptureAdapter({ now: clock.now })
    const sttClient = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:8095",
      fetchImpl: makeMockFetch(() =>
        new Response(JSON.stringify({ text: "commit from kitty hold", language: "en" }), {
          status: 200
        })
      ),
      now: clock.now
    })

    const transcripts: Array<VoiceTranscriptEvent> = []
    const states: Array<string> = []
    const ptt = new PushToTalkController({
      supportsKittyRelease: true,
      warmupMs: 250,
      captureAdapter: mockMic.adapter,
      sttClient,
      now: clock.now,
      timers: clock.timers,
      onStateChange: (s) => states.push(s.state),
      onTranscript: (ev) => transcripts.push(ev)
    })

    // 1. Short space tap (< 250ms) -> returns to idle, never starts capture
    expect(ptt.handleKey({ name: "space", eventType: "press" }).action).toBe("warmup-started")
    expect(ptt.getState()).toBe("warmup")
    clock.advance(100)
    const tapRel = ptt.handleKey({ name: "space", eventType: "release" })
    expect(tapRel).toEqual({ consumed: false, action: "released-tap", stripWarmupSpaces: 0 })
    expect(ptt.getState()).toBe("idle")
    expect(mockMic.getStartCount()).toBe(0)

    // 2. Sustained hold (>= 250ms) -> recording -> release -> processing -> idle + transcript
    ptt.handleKey({ name: "space", eventType: "press" })
    clock.advance(250)
    expect(ptt.getState()).toBe("recording")
    await ptt.flushPending()
    mockMic.pushTone({ amplitude: 0.45, durationMs: 200 })

    expect(ptt.getSnapshot().rms).toBeGreaterThan(0.4)
    expect(ptt.handleKey({ name: "space", eventType: "repeat" }).action).toBe("hold-continued")

    const rel = ptt.handleKey({ name: "space", eventType: "release" })
    expect(rel.action).toBe("released-commit")
    expect(ptt.getState()).toBe("processing")

    await ptt.flushPending()
    expect(ptt.getState()).toBe("idle")
    expect(transcripts).toHaveLength(1)
    expect(transcripts[0]?.text).toBe("commit from kitty hold")
    expect(states).toContain("warmup")
    expect(states).toContain("recording")
    expect(states).toContain("processing")

    ptt.dispose()
    expect(clock.activeTimerCount()).toBe(0)
  })

  it("handles non-Kitty auto-repeat fallback with warmup space stripping & 200ms auto-release", async () => {
    const clock = createFakeClock()
    const mockMic = createMockAudioCaptureAdapter({ now: clock.now })
    const sttClient = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:8095",
      fetchImpl: makeMockFetch(() =>
        new Response(JSON.stringify({ text: "auto release transcript", language: "en" }), {
          status: 200
        })
      ),
      now: clock.now
    })

    const transcripts: Array<VoiceTranscriptEvent> = []
    const ptt = new PushToTalkController({
      supportsKittyRelease: false,
      warmupMs: 250,
      autoReleaseMs: 200,
      minRepeatsForHold: 2,
      captureAdapter: mockMic.adapter,
      sttClient,
      now: clock.now,
      timers: clock.timers,
      onTranscript: (ev) => transcripts.push(ev)
    })

    // Single space tap without repeats -> returns to idle after 200ms
    const firstTap = ptt.handleKey({ name: "space" })
    expect(firstTap.consumed).toBe(false)
    expect(ptt.getState()).toBe("warmup")
    clock.advance(200)
    expect(ptt.getState()).toBe("idle")
    expect(mockMic.getStartCount()).toBe(0)

    // Hold via space repeats -> confirms on 2nd repeat & strips 1 warmup space
    ptt.handleKey({ name: "space" })
    clock.advance(80)
    const rep1 = ptt.handleKey({ name: "space", repeat: true })
    expect(rep1.consumed).toBe(true)
    expect(rep1.action).toBe("hold-continued")

    clock.advance(80)
    const rep2 = ptt.handleKey({ name: "space", repeat: true })
    expect(rep2).toEqual({ consumed: true, action: "recording-started", stripWarmupSpaces: 1 })
    expect(ptt.getState()).toBe("recording")
    await ptt.flushPending()
    mockMic.pushTone({ amplitude: 0.4, durationMs: 150 })

    // Another repeat resets the 200ms auto-release window
    clock.advance(150)
    expect(ptt.getState()).toBe("recording")
    ptt.handleKey({ name: "space", repeat: true })
    clock.advance(150)
    expect(ptt.getState()).toBe("recording")

    // Stop repeating for 200ms -> auto-release commits!
    clock.advance(50)
    expect(ptt.getState()).toBe("processing")
    await ptt.flushPending()
    expect(ptt.getState()).toBe("idle")
    expect(transcripts[0]?.text).toBe("auto release transcript")

    ptt.dispose()
  })

  it("supports /voice toggle mode, Esc cancellation during recording/processing, maxDuration & clean dispose", async () => {
    const clock = createFakeClock()
    const mockMic = createMockAudioCaptureAdapter({ now: clock.now })
    let resolvePendingStt: ((res: Response) => void) | undefined
    const sttClient = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:8095",
      fetchImpl: makeMockFetch(
        () =>
          new Promise<Response>((resolve) => {
            resolvePendingStt = resolve
          })
      ),
      now: clock.now
    })

    const transcripts: Array<VoiceTranscriptEvent> = []
    const ptt = new PushToTalkController({
      maxDurationMs: 5_000,
      captureAdapter: mockMic.adapter,
      sttClient,
      now: clock.now,
      timers: clock.timers,
      onTranscript: (ev) => transcripts.push(ev)
    })

    // Start via toggle()
    await ptt.toggle()
    expect(ptt.getState()).toBe("recording")
    expect(ptt.getMode()).toBe("toggle")
    mockMic.pushTone({ amplitude: 0.5, durationMs: 100 })

    // Esc cancels recording cleanly and aborts capture
    const escRes = ptt.handleKey({ name: "escape" })
    expect(escRes).toEqual({ consumed: true, action: "cancelled", stripWarmupSpaces: 0 })
    expect(ptt.getState()).toBe("idle")
    expect(mockMic.getAbortCount()).toBe(1)

    // Start again, hit maxDurationMs -> enters processing -> Esc cancels in-flight STT!
    await ptt.toggle()
    mockMic.pushTone({ amplitude: 0.5, durationMs: 100 })
    clock.advance(5_000)
    expect(ptt.getState()).toBe("processing")
    // Allow start/stop microtasks to issue fetch
    await Promise.resolve()
    await Promise.resolve()

    ptt.handleKey({ name: "escape" })
    expect(ptt.getState()).toBe("idle")
    resolvePendingStt?.(new Response(JSON.stringify({ text: "must be discarded" }), { status: 200 }))
    await ptt.flushPending()
    expect(transcripts).toHaveLength(0)

    // Clean idempotent dispose clears timers & marks disposed
    await ptt.toggle()
    ptt.dispose()
    ptt.dispose()
    expect(ptt.isDisposed()).toBe(true)
    expect(clock.activeTimerCount()).toBe(0)
    expect(ptt.handleKey({ name: "space" }).action).toBe("none")
  })

  it("transitions cleanly to error state on mic permission denial and parses /voice slash args", async () => {
    const deniedMic = createMockAudioCaptureAdapter({
      preflightResult: {
        ok: false,
        platform: "darwin",
        backend: "rec",
        commandPath: "/opt/homebrew/bin/rec",
        device: "default",
        permissionStatus: "denied",
        errorCode: "PERMISSION_DENIED",
        diagnostic: "Microphone permission was denied.",
        remediation: "Enable Microphone in System Settings."
      }
    })
    const errors: Array<string> = []
    const snapshots: Array<PushToTalkSnapshot> = []
    const ptt = new PushToTalkController({
      captureAdapter: deniedMic.adapter,
      onError: (msg) => errors.push(msg),
      onStateChange: (s) => snapshots.push(s)
    })

    await ptt.toggle()
    expect(ptt.getState()).toBe("error")
    expect(errors[0]).toContain("Microphone permission was denied")
    expect(snapshots[snapshots.length - 1]?.hud.text).toContain("! Voice:")

    // Slash command parser & cursor-anchored draft splice
    expect(parseVoiceSlashArgs("")).toEqual({ action: "toggle" })
    expect(parseVoiceSlashArgs("off")).toEqual({ action: "disable" })
    expect(parseVoiceSlashArgs("status")).toEqual({ action: "status" })
    expect(parseVoiceSlashArgs("languages")).toEqual({ action: "languages" })
    expect(parseVoiceSlashArgs("lang ja-JP")).toMatchObject({
      action: "set-language",
      language: { code: "ja", bcp47: "ja-JP" }
    })
    expect(parseVoiceSlashArgs("lang nonexistent")).toMatchObject({ action: "invalid" })

    const updated = applyVoiceDraftUpdate(
      { baseBefore: "Run", baseAfter: "tests", active: true },
      "all unit"
    )
    expect(updated).toEqual({ text: "Run all unit tests", cursorOffset: 12 })

    ptt.dispose()
  })

  it("handles mid-stream capture errors and terminal blur focus loss cleanly", async () => {
    const clock = createFakeClock()
    const mockMic = createMockAudioCaptureAdapter({ now: clock.now })
    const errors: Array<string> = []
    const ptt = new PushToTalkController({
      supportsKittyRelease: true,
      warmupMs: 200,
      captureAdapter: mockMic.adapter,
      now: clock.now,
      timers: clock.timers,
      onError: (msg) => errors.push(msg)
    })

    // Mid-stream capture error moves cleanly to `error`
    await ptt.toggle()
    expect(ptt.getState()).toBe("recording")
    mockMic.triggerError(
      new AudioCaptureError("DEVICE_BUSY", "Microphone device disconnected.", {
        remediation: "Reconnect microphone and retry."
      })
    )
    expect(ptt.getState()).toBe("error")
    expect(errors[0]).toContain("Microphone device disconnected.")
    expect(errors[0]).toContain("Reconnect microphone")

    // Recover via cancel -> warmup -> blur cancels warmup cleanly
    ptt.cancel()
    expect(ptt.getState()).toBe("idle")
    ptt.handleKey({ name: "space", eventType: "press" })
    expect(ptt.getState()).toBe("warmup")
    ptt.onBlur()
    expect(ptt.getState()).toBe("idle")

    ptt.dispose()
  })
})

// ===========================================================================
// 4. Animated 8-Level Waveform Cursor & HUD (`waveformHud.ts`)
// ===========================================================================

describe("w3e waveformHud — 8-level waveform blocks, timers, spinner & reduced-motion", () => {
  it("maps [0, 1] RMS levels across all 8 Unicode block glyphs and tracks rolling history", () => {
    expect(WAVEFORM_BLOCKS.join("")).toBe("▁▂▃▄▅▆▇█")
    expect(levelToWaveformGlyph(-0.5)).toBe("▁")
    expect(levelToWaveformGlyph(0)).toBe("▁")
    expect(levelToWaveformGlyph(0.15)).toBe("▂")
    expect(levelToWaveformGlyph(0.5)).toBe("▅")
    expect(levelToWaveformGlyph(0.99)).toBe("█")
    expect(levelToWaveformGlyph(1.5)).toBe("█")
    expect(levelToWaveformGlyph(Number.NaN)).toBe("▁")

    const meter = new WaveformMeter({ barCount: 8, emaAlpha: 1, noiseFloor: 0 })
    const samples = [0.0, 0.14, 0.28, 0.42, 0.56, 0.7, 0.84, 1.0]
    for (const s of samples) meter.pushRms(s)

    expect(meter.renderBars()).toBe("▁▂▃▄▅▆▇█")
    expect(meter.renderCursorGlyph({ phase: "recording" })).toBe("█")

    meter.decayTick()
    expect(meter.getCurrentLevel()).toBeLessThan(1)
    meter.reset()
    expect(meter.renderBars()).toBe("▁▁▁▁▁▁▁▁")
  })

  it("renders idle/warmup/recording/processing/error HUDs and honors prefersReducedMotion", () => {
    expect(formatVoiceElapsed(0)).toBe("0.0s")
    expect(formatVoiceElapsed(4_250)).toBe("4.3s")
    expect(formatVoiceElapsed(65_000)).toBe("1m 05s")

    expect(formatVoiceHudText({ phase: "idle" })).toBe("")
    expect(formatVoiceHudText({ phase: "warmup" })).toContain("keep holding…")

    const recText = formatVoiceHudText({
      phase: "recording",
      levels: [0, 0.2, 0.5, 0.8, 1.0, 0.6, 0.3, 0.1],
      elapsedMs: 3_400,
      language: "en",
      backendLabel: "local parakeet",
      mode: "hold"
    })
    expect(recText).toContain("listening…")
    expect(recText).toContain("3.4s")
    expect(recText).toContain("[en]")
    expect(recText).toContain("local parakeet")
    expect(recText).toContain("█")

    const procText = formatVoiceHudText({
      phase: "processing",
      spinnerIndex: 2,
      elapsedMs: 1_200
    })
    expect(procText).toContain(VOICE_SPINNER_FRAMES[2]!)
    expect(procText).toContain("Voice: processing…")

    // Reduced-motion static indicator fallback
    expect(resolvePrefersReducedMotion(undefined, { PSIONIC_REDUCED_MOTION: "1" })).toBe(true)
    expect(renderWaveformString([0.2, 0.9], { prefersReducedMotion: true })).toBe("●")

    const reducedRec = formatVoiceHudText({
      phase: "recording",
      levels: [0.9, 0.9, 0.9],
      elapsedMs: 2_000,
      prefersReducedMotion: true
    })
    expect(reducedRec).toContain("[REC]")
    expect(reducedRec).not.toContain("█")

    const reducedProc = formatVoiceHudText({
      phase: "processing",
      spinnerIndex: 3,
      elapsedMs: 500,
      prefersReducedMotion: true
    })
    expect(reducedProc.startsWith("… Voice: processing…")).toBe(true)

    // StyledText output works cleanly across phases
    const styled = formatVoiceHudStyledText({
      phase: "recording",
      levels: [0.1, 0.5, 0.9],
      elapsedMs: 1_500
    })
    expect(styled.chunks.length).toBeGreaterThan(0)
    expect(formatVoiceHudStyledText({ phase: "idle" }).chunks).toHaveLength(0)

    // Stateful HUD controller ticks & elapsed time
    const clock = createFakeClock(5_000)
    const hud = new VoiceWaveformHudController({ now: clock.now, prefersReducedMotion: false })
    expect(hud.getSnapshot().visible).toBe(false)

    hud.setPhase("recording", { language: "ja", mode: "toggle", backendLabel: "local whisper" })
    hud.pushRms(0.95)
    clock.advance(2_300)
    const snap = hud.getSnapshot()
    expect(snap.visible).toBe(true)
    expect(snap.elapsedLabel).toBe("2.3s")
    expect(snap.text).toContain("[ja]")
    expect(snap.text).toContain("/voice to stop")

    hud.setPhase("processing")
    const beforeTick = hud.getSnapshot().text
    hud.tick()
    const afterTick = hud.getSnapshot().text
    expect(afterTick).not.toBe(beforeTick)

    hud.setPrefersReducedMotion(true)
    expect(hud.getSnapshot().cursorGlyph).toBe("…")
    hud.dispose()
  })
})
