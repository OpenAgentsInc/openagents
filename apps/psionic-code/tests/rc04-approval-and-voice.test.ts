import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  loadPersistedPermissionRules,
  persistPermissionRuleToSettings,
  type PermissionRule,
  type PermissionUpdateScope
} from "../src/chat/permissions.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import {
  ApprovalQueueController,
  DEFAULT_TYPING_GUARD_WINDOW_MS,
  TYPING_GUARD_HINT_TEXT
} from "../src/tui/approvalPanel.ts"
import {
  VOICE_SAMPLE_RATE,
  createLocalAudioCaptureAdapter,
  createMockAudioCaptureAdapter,
  decodeWavHeader,
  encodeWavFromPcm16,
  int16SamplesToBytes
} from "../src/voice/audioCapture.ts"
import {
  DEFAULT_AUTO_RELEASE_MS,
  PushToTalkController,
  applyVoiceDraftUpdate,
  stripTrailingWarmupSpaces,
  type VoiceTranscriptEvent
} from "../src/voice/pushToTalk.ts"
import {
  DEFAULT_LOCAL_STT_PROBE_TIMEOUT_MS,
  DEFAULT_LOCAL_STT_URLS,
  LocalMetalSttClient,
  discoverLocalSttBackend
} from "../src/voice/streamStt.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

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

  return {
    now: () => currentMs,
    timers,
    advance,
    activeTimerCount: () => tasks.filter((t) => !t.cancelled).length
  }
}

function createFakeChildProcess(options?: {
  readonly ignoreSigint?: boolean | undefined
}): {
  readonly proc: ChildProcessWithoutNullStreams
  readonly pushPcmTone: (durationMs?: number) => void
  readonly signalsReceived: Array<NodeJS.Signals | number | undefined>
} {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const signalsReceived: Array<NodeJS.Signals | number | undefined> = []

  let exitCode: number | null = null
  let signalCode: NodeJS.Signals | null = null
  let killed = false

  const proc = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, null, null] as unknown as ChildProcessWithoutNullStreams["stdio"],
    pid: 42424,
    connected: false,
    get exitCode() {
      return exitCode
    },
    get signalCode() {
      return signalCode
    },
    get killed() {
      return killed
    },
    spawnargs: [] as string[],
    spawnfile: "/mock/bin/rec",
    kill(signal?: NodeJS.Signals | number): boolean {
      signalsReceived.push(signal)
      killed = true
      if (options?.ignoreSigint && signal === "SIGINT") {
        return true
      }
      signalCode = typeof signal === "string" ? signal : "SIGTERM"
      exitCode = 0
      queueMicrotask(() => {
        stdout.end()
        stderr.end()
        emitter.emit("close", 0, signalCode)
      })
      return true
    },
    ref: () => proc,
    unref: () => proc,
    disconnect: () => {},
    send: () => false,
    [Symbol.dispose]: () => {}
  }) as unknown as ChildProcessWithoutNullStreams

  const pushPcmTone = (durationMs = 120): void => {
    const sampleCount = Math.floor((VOICE_SAMPLE_RATE * durationMs) / 1000)
    const samples = new Int16Array(sampleCount)
    for (let i = 0; i < sampleCount; i += 1) {
      samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / VOICE_SAMPLE_RATE) * 0.45 * 0x7fff)
    }
    stdout.write(Buffer.from(int16SamplesToBytes(samples)))
  }

  return { proc, pushPcmTone, signalsReceived }
}

describe("RC-04 — Approval Panel Typing-Guard Arbitration & 3x Rule Persistence Fix", () => {
  it("never triggers blind 1-4 or Enter allow/deny while the user is actively typing in the composer", async () => {
    let clock = 10_000
    const controller = new ApprovalQueueController({
      typingGuardWindowMs: DEFAULT_TYPING_GUARD_WINDOW_MS,
      passthroughComposerOnTypingGuard: true,
      now: () => clock
    })

    // User starts typing in composer; approval arrives 80ms later mid-sentence
    controller.recordComposerKeystroke(clock)
    clock = 10_080
    let settled = false
    const pending = controller
      .enqueueStructured({
        toolName: "bash",
        summary: "rm -rf build",
        rawArgs: JSON.stringify({ command: "rm -rf build" }),
        reason: "destructive shell command"
      })
      .then((d) => {
        settled = true
        return d
      })

    // Even on first character when composerText is still empty, passthrough yields `handled: false`
    for (const digit of ["1", "2", "3", "4"]) {
      const r = controller.handleKey({ name: digit, sequence: digit }, { nowMs: clock, composerText: "" })
      expect(r).toEqual({
        handled: false,
        blockedByTypingGuard: true,
        notice: TYPING_GUARD_HINT_TEXT
      })
    }
    const enterWhileEmptyGuard = controller.handleKey(
      { name: "return" },
      { nowMs: clock, composerText: "" }
    )
    expect(enterWhileEmptyGuard.handled).toBe(false)
    expect(enterWhileEmptyGuard.blockedByTypingGuard).toBe(true)

    // User continues typing `"fix step 1"` and hits Enter to queue prompt
    let composer = "fix step "
    controller.recordComposerKeystroke(clock)
    const digitMidSentence = controller.handleKey(
      { name: "1", sequence: "1" },
      { nowMs: clock + 50, composerText: composer }
    )
    expect(digitMidSentence.handled).toBe(false)
    expect(digitMidSentence.resolved).toBeUndefined()
    composer += "1"

    const enterMidSentence = controller.handleKey(
      { name: "return" },
      { nowMs: clock + 100, composerText: composer }
    )
    expect(enterMidSentence.handled).toBe(false)
    expect(enterMidSentence.resolved).toBeUndefined()
    expect(controller.hasPending()).toBe(true)
    expect(settled).toBe(false)

    // Also verify default (non-passthrough) controller blocks 1-4 and Enter when actively mid-sentence
    const defaultCtrl = new ApprovalQueueController({ now: () => clock })
    defaultCtrl.recordComposerKeystroke(clock)
    void defaultCtrl.enqueue({
      toolName: "bash",
      summary: "git push",
      rawArgs: JSON.stringify({ command: "git push" })
    })
    expect(
      defaultCtrl.handleKey({ name: "1", sequence: "1" }, { nowMs: clock + 50, composerText: "step " }).handled
    ).toBe(false)
    expect(
      defaultCtrl.handleKey({ name: "return" }, { nowMs: clock + 50, composerText: "step 1" }).handled
    ).toBe(false)
    expect(defaultCtrl.hasPending()).toBe(true)

    // Pressing `Tab` focuses the approval panel's internal feedback sub-input even while guard is active
    const tabRes = controller.handleKey({ name: "tab" }, { nowMs: clock + 120, composerText: composer })
    expect(tabRes.handled).toBe(true)
    expect(controller.isFeedbackMode()).toBe(true)
    for (const ch of "ok 1") {
      const subRes = controller.handleKey({ name: ch, sequence: ch }, { nowMs: clock + 130, composerText: composer })
      expect(subRes.handled).toBe(true)
    }
    const confirmSub = controller.handleKey(
      { name: "return" },
      { nowMs: clock + 140, composerText: composer }
    )
    expect(confirmSub.handled).toBe(true)
    expect(confirmSub.resolved?.decision).toBe("allow")
    expect(await pending).toEqual({ kind: "allow", feedback: "ok 1" })

    // Explicit `Esc` also denies immediately even while typing guard is active
    controller.recordComposerKeystroke(clock + 200)
    const p2 = controller.enqueue({
      toolName: "bash",
      summary: "npm publish",
      rawArgs: JSON.stringify({ command: "npm publish" })
    })
    const escRes = controller.handleKey(
      { name: "escape" },
      { nowMs: clock + 220, composerText: "still typing" }
    )
    expect(escRes.handled).toBe(true)
    expect(await p2).toBe("deny")
  })

  it("persists edited non-session pattern rules (`e`) exactly once and never adds a duplicate session rule", async () => {
    const root = makeTempDir("oa-rc04-rules-")
    const cwd = path.join(root, "repo")
    const homeDir = path.join(root, "home")
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })

    const writeSpy = vi.spyOn(fs, "writeFileSync")
    const sessionAllowCalls: Array<string> = []
    const persistHookCalls: Array<{ spec: string; scope: PermissionUpdateScope }> = []

    const mockEndpoint: ChatEndpoint = {
      provider: "openai",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "test-model"
    }

    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        permissionMode: "ask",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    const approvalQueue = new ApprovalQueueController({
      cwd,
      homeDir,
      persistRulesInternally: false,
      onAllowPatternRule: (_rule, spec) => {
        sessionAllowCalls.push(spec)
      },
      onPersistRule: (_rule: PermissionRule, scope: PermissionUpdateScope, spec: string) => {
        persistHookCalls.push({ spec, scope })
      }
    })

    let step = 0
    const fetchImpl: typeof fetch = async () => {
      step += 1
      if (step === 1) {
        const chunk = JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_write_1",
                    function: {
                      name: "write",
                      arguments: JSON.stringify({
                        filePath: "notes/rc04.txt",
                        content: "rc04-ok"
                      })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        })
        return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      const doneChunk = JSON.stringify({
        choices: [{ delta: { content: "Done." }, finish_reason: "stop" }]
      })
      return new Response(`data: ${doneChunk}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("write note", {
          fetchImpl,
          onApprovalRequest: (req) => {
            const p = approvalQueue.enqueueStructured(req)
            // Open `e` inline rule editor (defaults to `localSettings`), press Enter
            approvalQueue.handleKey({ name: "e", sequence: "e" })
            approvalQueue.handleKey({ name: "return" })
            return p
          }
        })
      )
    )

    // 1. Session-only `onAllowPatternRule` was NOT called for `localSettings` scope
    expect(sessionAllowCalls).toEqual([])
    expect(persistHookCalls).toEqual([{ spec: "write:notes/*", scope: "localSettings" }])

    // 2. Settings file was written ONCE (by ChatSession applying `permissionUpdates`)
    const settingsFileWrites = writeSpy.mock.calls.filter(([target]) =>
      String(target).includes("settings.local.json")
    )
    expect(settingsFileWrites).toHaveLength(1)

    const loaded = loadPersistedPermissionRules({ cwd, homeDir, trustedWorkspace: true })
    expect(loaded).toEqual([
      {
        toolName: "write",
        behavior: "allow",
        source: "localSettings",
        pattern: "notes/*"
      }
    ])

    // 3. Even when `persistRulesInternally: true` AND `onPersistRule` writes to disk, total writes === 1
    writeSpy.mockClear()
    const standaloneCtrl = new ApprovalQueueController({
      cwd,
      homeDir,
      persistRulesInternally: true,
      onPersistRule: (rule, scope) => {
        if (scope !== "session") {
          persistPermissionRuleToSettings({ cwd, homeDir, scope, rule })
        }
      }
    })
    const pStandalone = standaloneCtrl.enqueueStructured({
      toolName: "edit",
      summary: "src/index.ts",
      rawArgs: JSON.stringify({ filePath: "src/index.ts", oldString: "a", newString: "b" })
    })
    standaloneCtrl.handleKey({ name: "e", sequence: "e" })
    standaloneCtrl.handleKey({ name: "return" })
    await pStandalone

    const secondWrites = writeSpy.mock.calls.filter(([target]) =>
      String(target).includes("settings.local.json")
    )
    expect(secondWrites).toHaveLength(1)
  })
})

describe("RC-05 — Voice Capture Adapter Default, Hold-Spacebar Warmup & Local STT Discovery", () => {
  it("defaults PushToTalkController.captureAdapter to createLocalAudioCaptureAdapter() and captures 16kHz mono WAV frames", async () => {
    // 1. Zero-arg `captureAdapter` omission wires `local-subprocess` out of the box
    const defaultPtt = new PushToTalkController({ enabled: true })
    expect(defaultPtt.getCaptureAdapter().name).toBe("local-subprocess")
    expect(defaultPtt.getAutoReleaseMs()).toBe(DEFAULT_AUTO_RELEASE_MS)
    expect(DEFAULT_AUTO_RELEASE_MS).toBeGreaterThanOrEqual(650)
    defaultPtt.dispose()

    // 2. End-to-end recording with `captureAdapter` omitted (`undefined`), using `captureOptions` subprocess stub
    const fakeChild = createFakeChildProcess()
    let seenWavBytes = 0
    const sttClient = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:18795",
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = init?.body as Uint8Array | undefined
        seenWavBytes = body?.byteLength ?? 0
        return new Response(JSON.stringify({ text: "captured real wav frames", language: "en" }), {
          status: 200
        })
      }) as typeof fetch
    })

    const transcripts: Array<VoiceTranscriptEvent> = []
    const ptt = new PushToTalkController({
      enabled: true,
      sttClient,
      captureOptions: {
        platform: "darwin",
        resolveBinary: (name) => (name === "rec" ? "/mock/bin/rec" : undefined),
        spawnProcess: () => fakeChild.proc
      },
      onTranscript: (ev) => transcripts.push(ev)
    })

    await ptt.toggle()
    expect(ptt.getState()).toBe("recording")
    fakeChild.pushPcmTone(150)
    expect(ptt.getSnapshot().rms).toBeGreaterThan(0.3)

    await ptt.stop()
    expect(ptt.getState()).toBe("idle")
    const clip = ptt.getLastCapturedClip()
    expect(clip).toBeDefined()
    expect(clip!.wav.byteLength).toBeGreaterThan(44)
    expect(decodeWavHeader(clip!.wav)).toMatchObject({
      sampleRate: 16_000,
      channels: 1,
      bitsPerSample: 16
    })
    expect(seenWavBytes).toBe(clip!.wav.byteLength)
    expect(transcripts.map((t) => t.text)).toEqual(["captured real wav frames"])
    ptt.dispose()

    // 3. `audioCapture` escalates SIGINT -> SIGKILL after 500ms if recorder ignores SIGINT
    const stubbornChild = createFakeChildProcess({ ignoreSigint: true })
    const adapter = createLocalAudioCaptureAdapter({
      platform: "linux",
      resolveBinary: (name) => (name === "arecord" ? "/usr/bin/arecord" : undefined),
      spawnProcess: () => stubbornChild.proc
    })
    const handle = await adapter.start({})
    stubbornChild.pushPcmTone(40)
    const stoppedClip = await handle.stop()
    expect(stubbornChild.signalsReceived).toContain("SIGINT")
    expect(stubbornChild.signalsReceived).toContain("SIGKILL")
    expect(stoppedClip.wav.byteLength).toBeGreaterThan(44)
  })

  it("survives 450ms OS initial key-repeat delay, routes past warmup space #1, and strips warmup space cleanly", async () => {
    const clock = createFakeClock()
    const mockMic = createMockAudioCaptureAdapter({ now: clock.now })
    const sttClient = new LocalMetalSttClient({
      endpointUrl: "http://127.0.0.1:18795",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ text: "ship release candidate", language: "en" }), {
          status: 200
        })) as typeof fetch,
      now: clock.now
    })

    let composer = ""
    let cursor = 0
    const strippedCounts: Array<number> = []

    const ptt = new PushToTalkController({
      enabled: true,
      supportsKittyRelease: false,
      captureAdapter: mockMic.adapter,
      sttClient,
      now: clock.now,
      timers: clock.timers,
      onStripWarmupSpaces: (count) => {
        strippedCounts.push(count)
        const stripped = stripTrailingWarmupSpaces(composer, count, cursor)
        composer = stripped.text
        cursor = stripped.cursorOffset
      },
      onTranscript: (ev) => {
        if (ev.kind !== "final" || !ev.text.trim()) return
        const next = applyVoiceDraftUpdate(
          {
            baseBefore: composer.slice(0, cursor),
            baseAfter: composer.slice(cursor),
            active: true
          },
          ev.text
        )
        composer = next.text
        cursor = next.cursorOffset
      }
    })

    // Normal word-separator space when typing in non-empty idle composer is NOT routed to PTT
    expect(ptt.shouldRouteComposerKey("space", "git status")).toBe(false)

    // 1. Initial space press on empty composer -> warmup starts, unconsumed space enters composer (`" "`)
    expect(ptt.shouldRouteComposerKey("space", composer)).toBe(true)
    const press1 = ptt.handleKey({ name: "space", sequence: " " })
    expect(press1).toEqual({ consumed: false, action: "warmup-started", stripWarmupSpaces: 0 })
    composer = " "
    cursor = 1
    expect(ptt.getState()).toBe("warmup")
    expect(ptt.isHoldSpaceActive()).toBe(true)
    expect(ptt.getWarmupSpacesInserted()).toBe(1)

    // 2. Advance 450ms (typical macOS initial key-repeat delay; previously timed out at 200ms!)
    clock.advance(450)
    expect(ptt.getState()).toBe("warmup")
    // Composer currently has `" "` (length 1) — `shouldRouteComposerKey` MUST stay true!
    expect(ptt.shouldRouteComposerKey("space", composer)).toBe(true)

    // 3. Repeat #1 arrives at +450ms -> promotes to recording & strips warmup space `" "` -> `""`
    const rep1 = ptt.handleKey({ name: "space", sequence: " ", repeat: true })
    expect(rep1).toEqual({ consumed: true, action: "recording-started", stripWarmupSpaces: 1 })
    expect(strippedCounts).toEqual([1])
    expect(composer).toBe("")
    expect(cursor).toBe(0)
    expect(ptt.getState()).toBe("recording")

    await ptt.flushPending()
    mockMic.pushTone({ amplitude: 0.5, durationMs: 200 })

    // 4. Subsequent repeats while holding keep routing & resetting 650ms auto-release window
    clock.advance(400)
    expect(ptt.shouldRouteComposerKey("space", composer)).toBe(true)
    expect(ptt.handleKey({ name: "space", repeat: true }).action).toBe("hold-continued")

    // 5. Release spacebar -> after 650ms auto-release, transcribes cleanly with zero leading space
    clock.advance(DEFAULT_AUTO_RELEASE_MS)
    expect(ptt.getState()).toBe("processing")
    await ptt.flushPending()
    expect(ptt.getState()).toBe("idle")
    expect(composer).toBe("ship release candidate")
    expect(cursor).toBe("ship release candidate".length)

    // 6. Short tap (<650ms with no repeat) leaves `" "` untouched in composer
    composer = ""
    cursor = 0
    ptt.handleKey({ name: "space", sequence: " " })
    composer = " "
    cursor = 1
    clock.advance(DEFAULT_AUTO_RELEASE_MS)
    expect(ptt.getState()).toBe("idle")
    expect(composer).toBe(" ")
    expect(strippedCounts).toEqual([1])

    ptt.dispose()
  })

  it("probes DEFAULT_LOCAL_STT_URLS via global fetch (300ms timeout, loopback-only) when PSIONIC_TRANSCRIBE_URL is unset and falls back to CLI", async () => {
    expect(DEFAULT_LOCAL_STT_PROBE_TIMEOUT_MS).toBe(300)
    expect(DEFAULT_LOCAL_STT_URLS).toContain("http://127.0.0.1:18795/v1/audio/transcriptions")
    expect(DEFAULT_LOCAL_STT_URLS).toContain("http://127.0.0.1:8095/v1/audio/transcriptions")

    const probedUrls: Array<string> = []
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        probedUrls.push(url)
        if (url === "http://127.0.0.1:18795/health") {
          throw new TypeError("fetch failed: ECONNREFUSED")
        }
        if (url === "http://127.0.0.1:8095/health") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        if (url.startsWith("http://127.0.0.1:8095/v1/audio/transcriptions?")) {
          return new Response(JSON.stringify({ text: "discovered local stt", language: "en" }), {
            status: 200
          })
        }
        throw new Error(`Unexpected URL: ${url}`)
      }
    )

    const cleanEnv: NodeJS.ProcessEnv = {}

    // 1. Discover without custom `fetchImpl` and without `PSIONIC_TRANSCRIBE_URL` -> finds :8095 via global `fetch`
    const discovered = await discoverLocalSttBackend({
      env: cleanEnv,
      candidates: [
        "https://remote.example.com/v1/audio/transcriptions", // non-loopback MUST never be probed
        "http://192.168.1.99:18795/v1/audio/transcriptions", // LAN MUST never be probed
        ...DEFAULT_LOCAL_STT_URLS
      ],
      existsSync: () => false
    })
    expect(discovered.available).toBe(true)
    expect(discovered.transport).toBe("loopback-http")
    expect(discovered.endpointUrl).toBe("http://127.0.0.1:8095")
    expect(probedUrls).toEqual([
      "http://127.0.0.1:18795/health",
      "http://127.0.0.1:8095/health"
    ])

    // 2. `LocalMetalSttClient.transcribe()` (with no `endpointUrl`, no `PSIONIC_TRANSCRIBE_URL`, no `fetchImpl`)
    //    auto-discovers `:8095` and posts to `/v1/audio/transcriptions` without double path segments
    const client = new LocalMetalSttClient({
      env: cleanEnv,
      existsSync: () => false
    })
    const wav = encodeWavFromPcm16(new Int16Array(320))
    const tx = await client.transcribe({
      audioBytes: wav,
      contentType: "audio/wav",
      language: "en-US"
    })
    expect(tx.normalizedText).toBe("discovered local stt")
    expect(
      probedUrls.some((u) =>
        u.startsWith("http://127.0.0.1:8095/v1/audio/transcriptions?") &&
        !u.includes("/v1/audio/transcriptions/v1/audio/transcriptions")
      )
    ).toBe(true)

    // 3. Also normalizes explicit `PSIONIC_TRANSCRIBE_URL` that already includes `/v1/audio/transcriptions`
    const fullUrlClient = new LocalMetalSttClient({
      env: { PSIONIC_TRANSCRIBE_URL: "http://127.0.0.1:8095/v1/audio/transcriptions" },
      existsSync: () => false
    })
    const txFull = await fullUrlClient.transcribe({
      audioBytes: wav,
      contentType: "audio/wav"
    })
    expect(txFull.normalizedText).toBe("discovered local stt")

    // 4. When no loopback HTTP server is listening, falls back cleanly to local CLI (`psionic-transcribe` / `openagents-dictate`)
    fetchSpy.mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED"))
    let cliInvokedWith = ""
    const fallbackDiscovered = await discoverLocalSttBackend({
      env: { PATH: "/opt/local-voice/bin" },
      existsSync: (p) => p === "/opt/local-voice/bin/openagents-dictate"
    })
    expect(fallbackDiscovered).toMatchObject({
      available: true,
      transport: "local-cli",
      binaryPath: "/opt/local-voice/bin/openagents-dictate"
    })

    const cliFallbackClient = new LocalMetalSttClient({
      env: { PATH: "/opt/local-voice/bin" },
      existsSync: (p) => p === "/opt/local-voice/bin/psionic-transcribe",
      execCli: async (cmd) => {
        cliInvokedWith = cmd
        return {
          stdout: JSON.stringify({ text: "transcribed via local cli", language: "en" }),
          stderr: "",
          exitCode: 0
        }
      }
    })
    const cliResult = await cliFallbackClient.transcribe({
      audioBytes: wav,
      contentType: "audio/wav"
    })
    expect(cliInvokedWith).toBe("/opt/local-voice/bin/psionic-transcribe")
    expect(cliResult.normalizedText).toBe("transcribed via local cli")
  })
})
