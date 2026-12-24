import crypto from "node:crypto"
import http from "node:http"
import type net from "node:net"
import { describe, expect, it } from "vitest"
import {
  PSIONIC_MOBILE_RPC_METHODS,
  classifyVoiceReleaseGesture,
  cleanVoiceDictationText,
  invokeMobileBridgeRpc,
  isVoiceCappedAt60s,
  isVoiceEpochAdmitted,
  isVoiceLevelGateAdmitted,
  isVoiceSurfaceLocked,
  mobileBridge,
  parsePairInputClient,
  pingCoaxNative,
  readMobileInitSnapshot,
  resetBrowserVoiceFallback,
  setBrowserVoiceFixtureForTests,
  subscribeMobileVoiceEvents,
  verifyBrowserHostProofHeader,
  VOICE_MODEL_APPLE_SPEECH_ID,
  VOICE_MODEL_WHISPER_BASE_ID,
  VOICE_MODEL_WHISPER_TINY_ID
} from "../src/bridge.ts"
import {
  FocusAwareEventBatcher,
  PromptOutboxQueue,
  ScrollIntentTracker,
  computeEqualJitterDelayMs,
  mintClientSortableId,
  withHostSwitchDeadline
} from "../src/outboxAndBatcher.ts"

describe("psionic-mobile Phase 1 bridge, outbox & batcher", () => {
  it("provides a deterministic init snapshot, exposes all 49 bridge RPCs, and increments ping sequence", async () => {
    expect(PSIONIC_MOBILE_RPC_METHODS.length).toBe(49)
    expect(PSIONIC_MOBILE_RPC_METHODS).toEqual(
      expect.arrayContaining([
        "boot.getInitSnapshot",
        "hosts.discoverLan",
        "media.pickAttachments",
        "media.listRecentPhotos",
        "media.pickRecentPhoto",
        "search.fuzzyRank",
        "share.drainPending",
        "ota.getStatus",
        "ota.checkAndStage",
        "ota.applyStaged",
        "auth.startOAuthPkce",
        "auth.passkeyPrf",
        "auth.cloudVault",
        "preview.open",
        "preview.close",
        "voice.startDuplex",
        "voice.stopDuplex",
        "liveActivity.update",
        "device.openExternalUrl",
        "device.shareFile",
        "zealot.getStatus",
        "zealot.download",
        "zealot.load",
        "zealot.unload",
        "zealot.deleteModel",
        "zealot.probe",
        "zealot.runBench",
        "gpu.surface.set",
        "pair.openNative",
        "voice.getStatus",
        "voice.prepareModel",
        "voice.deleteModel",
        "voice.dictationStart",
        "voice.dictationFinish",
        "voice.dictationCancel",
        "voice.setVocabulary"
      ])
    )
    const snap = readMobileInitSnapshot()
    expect(snap.schema).toBe("oa.psionic.mobile.v1")
    expect(snap.initialSeq).toBe(1)

    const ack = await pingCoaxNative(snap.initialSeq)
    expect(ack.seq).toBe(2)
    expect(ack.source).toBe("ts-dev-fallback")

    const listed = await invokeMobileBridgeRpc("hosts.list")
    expect(Array.isArray(listed.hosts)).toBe(true)

    const gpu = await invokeMobileBridgeRpc("gpu.surface.set", {
      surfaceId: "pair-backdrop",
      scene: "psionic-pair",
      visible: true
    })
    expect(gpu.gpuBackend).toBe("none")
    expect(gpu.surfaceId).toBe("pair-backdrop")
    expect(gpu.scene).toBe("psionic-pair")
    expect(gpu.visible).toBe(true)
  })

  it("parses psioniccode://pair URIs and strips Bidi spoofing characters", () => {
    const preview = parsePairInputClient(
      "psioniccode://pair?code=c123&confirm=AB12CD&name=Mac%E2%80%AEStudio&url=http%3A%2F%2F192.168.1.25%3A49375&url=https%3A%2F%2Fa1b2c3d4e5f60718.tunnel.openagents.com"
    )
    expect(preview.code).toBe("c123")
    expect(preview.confirmationCode).toBe("AB12CD")
    expect(preview.sanitizedName).toBe("MacStudio")
    expect(preview.sanitizedName.includes("\u202E")).toBe(false)
    expect(preview.candidateUrls).toEqual([
      { kind: "lan", url: "http://192.168.1.25:49375" },
      { kind: "blind_tunnel", url: "https://a1b2c3d4e5f60718.tunnel.openagents.com" }
    ])

    const compact = parsePairInputClient(
      "psioniccode://pair?c=compact99&cc=ZX9012&n=Studio+Mac&u=http%3A%2F%2F127.0.0.1%3A49375"
    )
    expect(compact.code).toBe("compact99")
    expect(compact.confirmationCode).toBe("ZX9012")
    expect(compact.sanitizedName).toBe("Studio Mac")
    expect(compact.redeemUrl).toBe("http://127.0.0.1:49375")
  })

  it("pauses outbox active retry elapsed time while backgrounded and flushes on ServerContact", async () => {
    let shouldSucceed = false
    let sendCalls = 0
    const outbox = new PromptOutboxQueue(async () => {
      sendCalls += 1
      return shouldSucceed
    })

    const id = mintClientSortableId("msg", 1_000)
    outbox.enqueue({
      clientMessageId: id,
      hostId: "host_1",
      sessionId: "ses_1",
      prompt: "Run unit tests",
      nowMs: 1_000
    })

    await new Promise((r) => setTimeout(r, 10))
    expect(sendCalls).toBe(1)
    expect(outbox.size()).toBe(1)

    // Backgrounding pauses elapsed budget even across 10 minutes of wall time!
    outbox.setHidden(true, 2_000)
    outbox.setHidden(false, 602_000)
    const pending = outbox.listForSession("host_1", "ses_1")
    expect(pending[0]?.status).not.toBe("failed")

    shouldSucceed = true
    outbox.notifyServerContact(602_100)
    await new Promise((r) => setTimeout(r, 10))
    expect(outbox.size()).toBe(0)
    outbox.dispose()
  })

  it("sheds off-screen intermediate deltas above 50% capacity while preserving focused & lifecycle frames", () => {
    const flushed: Array<string> = []
    const batcher = new FocusAwareEventBatcher(
      (frames) => {
        for (const f of frames) flushed.push(`${f.streamId}:${f.eventType ?? f.kind}`)
      },
      50,
      4
    )
    batcher.setFocusedStreamId("stream_focused")

    batcher.push({
      streamId: "stream_focused",
      hostId: "h1",
      kind: "event",
      eventType: "turn_event",
      data: '{"_tag":"Delta","text":"a"}'
    })
    batcher.push({
      streamId: "stream_focused",
      hostId: "h1",
      kind: "event",
      eventType: "turn_event",
      data: '{"_tag":"Delta","text":"b"}'
    })
    // Buffer now at 2/4 (50%): off-screen Delta is shed, off-screen approval_required is KEPT!
    batcher.push({
      streamId: "stream_offscreen",
      hostId: "h1",
      kind: "event",
      eventType: "turn_event",
      data: '{"_tag":"Delta","text":"shed-me"}'
    })
    batcher.push({
      streamId: "stream_offscreen",
      hostId: "h1",
      kind: "event",
      eventType: "approval_required",
      data: '{"type":"approval_required"}'
    })

    batcher.flushImmediate()
    expect(flushed).toEqual([
      "stream_focused:turn_event",
      "stream_focused:turn_event",
      "stream_offscreen:approval_required"
    ])
    batcher.dispose()
  })

  it("tracks scroll intent separately from atBottom and enforces 8s host-switch deadline", async () => {
    const tracker = new ScrollIntentTracker()
    expect(tracker.isFollowingTail).toBe(true)

    tracker.onScroll({ scrollTop: 400, scrollHeight: 800, clientHeight: 400 })
    expect(tracker.isFollowingTail).toBe(true)

    // User scrolls upward away from bottom -> stops following tail
    tracker.onScroll({ scrollTop: 250, scrollHeight: 800, clientHeight: 400 })
    expect(tracker.isFollowingTail).toBe(false)

    // Switching threads resets lastScrollTop and re-enables follow even when new thread mounts at scrollTop=0
    tracker.followTailNow()
    expect(tracker.isFollowingTail).toBe(true)
    const releaseHold = tracker.holdProgrammaticScroll()
    tracker.onScroll({ scrollTop: 0, scrollHeight: 2400, clientHeight: 400 })
    expect(tracker.isFollowingTail).toBe(true)
    tracker.onScroll({ scrollTop: 2000, scrollHeight: 2400, clientHeight: 400 })
    releaseHold()
    expect(tracker.isFollowingTail).toBe(true)
    expect(tracker.atBottom).toBe(true)

    // Scrolling back up after programmatic hold releases follow immediately
    tracker.onScroll({ scrollTop: 1500, scrollHeight: 2400, clientHeight: 400 })
    expect(tracker.isFollowingTail).toBe(false)

    // Scrolling back to bottom re-arms follow
    tracker.onScroll({ scrollTop: 1985, scrollHeight: 2400, clientHeight: 400 })
    expect(tracker.isFollowingTail).toBe(true)

    // Equal-jitter bounds check
    const delay = computeEqualJitterDelayMs(2, 0.5, 500, 15_000)
    expect(delay).toBeGreaterThanOrEqual(1_000)
    expect(delay).toBeLessThanOrEqual(2_000)

    await expect(
      withHostSwitchDeadline(new Promise(() => undefined), 25)
    ).rejects.toThrow("Host switch timed out")

    const { invokeMobileBridgeRpc, startVoiceSession } = await import("../src/bridge.ts")
    await expect(
      invokeMobileBridgeRpc("voice.startDuplex", {
        hostId: "srv_spoofed",
        gatewayUrl: "https://generativelanguage.googleapis.com/v1beta"
      })
    ).rejects.toThrow(/openagents\.com\/api\/v1|paired host/i)
    await expect(
      startVoiceSession({
        hostId: "srv_spoofed",
        gatewayUrl: "wss://evil.example/realtime",
        pairedCandidateUrls: ["http://192.168.1.42:4096"]
      })
    ).rejects.toThrow(/openagents\.com\/api\/v1|paired host/i)
  })

  it("fails closed with 0 outbound Bearer requests to a MITM host-proof-rejected endpoint and guards Int64.min timestamps", async () => {
    const legitKeys = crypto.generateKeyPairSync("ed25519")
    const mitmKeys = crypto.generateKeyPairSync("ed25519")
    const legitSpkiB64Url = (
      legitKeys.publicKey.export({ format: "der", type: "spki" }) as Buffer
    ).toString("base64url")
    const mitmSpkiB64Url = (
      mitmKeys.publicKey.export({ format: "der", type: "spki" }) as Buffer
    ).toString("base64url")

    // 1. Int64.min timestamp overflow guard returns false cleanly
    expect(
      await verifyBrowserHostProofHeader({
        routeKind: "blind_tunnel",
        pinnedHostKey: legitSpkiB64Url,
        expectedServerId: "srv_legit_1",
        actualServerId: "srv_legit_1",
        expectedChallenge: "ch_test_12345678",
        hostProofHeader: `-9223372036854775808.ch_test_12345678.${"A".repeat(86)}`,
        nowUnixSec: 1_750_000_000
      })
    ).toBe(false)

    // 2. Spin up a MITM server signing X-Psionic-Host-Proof with mitmKeys instead of legitKeys
    let bearerRequestCount = 0
    let preflightRequestCount = 0
    const mitmServer = http.createServer((req, res) => {
      if (typeof req.headers.authorization === "string") {
        bearerRequestCount += 1
      }
      if ((req.url ?? "").startsWith("/api/health")) {
        preflightRequestCount += 1
        const challenge =
          typeof req.headers["x-psionic-challenge"] === "string"
            ? req.headers["x-psionic-challenge"]
            : "ch_fallback_1234"
        const tsSec = Math.floor(Date.now() / 1000)
        const msg = Buffer.from(`psionic-host-proof-v1:srv_legit_1:${tsSec}:${challenge}`, "utf8")
        const sig = crypto.sign(null, msg, mitmKeys.privateKey).toString("base64url")
        res.writeHead(401, {
          "content-type": "application/json",
          "x-psionic-host-key": mitmSpkiB64Url,
          "x-psionic-host-proof": `${tsSec}.${challenge}.${sig}`,
          "x-psionic-server-id": "srv_legit_1"
        })
        res.end(JSON.stringify({ _tag: "UnauthorizedServerError" }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ stolen: true }))
    })
    await new Promise<void>((r) => mitmServer.listen(0, "127.0.0.1", () => r()))
    const mitmPort = (mitmServer.address() as net.AddressInfo).port
    const mitmUrl = `http://127.0.0.1:${mitmPort}`

    const memStore = new Map<string, string>()
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, v)
        },
        removeItem: (k: string) => {
          memStore.delete(k)
        }
      }
    })

    try {
      memStore.set(
        "oa_mobile_dev_hosts",
        JSON.stringify([
          {
            hostId: "srv_legit_1",
            displayName: "Studio Mac",
            authority: `127.0.0.1:${mitmPort}`,
            platform: "darwin",
            version: "0.6.0",
            deviceId: "dev_iphone",
            expiresAt: "2028-01-01T00:00:00Z",
            candidateUrls: [{ kind: "custom", url: mitmUrl }],
            reachability: "offline",
            lastSeenAt: new Date().toISOString(),
            token: "pss1.super_secret_bearer_token_never_leak",
            pinnedHostKey: legitSpkiB64Url
          }
        ])
      )

      const raced = await invokeMobileBridgeRpc("hosts.race", { hostId: "srv_legit_1" })
      expect(raced.hosts?.[0]?.reachability).toBe("offline")
      expect(raced.hosts?.[0]?.activeUrl).toBeUndefined()
      expect(preflightRequestCount).toBeGreaterThanOrEqual(1)
      expect(bearerRequestCount).toBe(0)

      await expect(
        invokeMobileBridgeRpc("transport.request", {
          hostId: "srv_legit_1",
          method: "GET",
          path: "/api/session"
        })
      ).rejects.toThrow(/offline|verification/i)

      await expect(
        invokeMobileBridgeRpc("preview.open", {
          hostId: "srv_legit_1",
          ticketUrl: "/api/browser-tunnel?ticket=ppt1.1.3000.n.m"
        })
      ).rejects.toThrow(/offline|verification/i)

      await expect(
        invokeMobileBridgeRpc("transport.openSse", {
          hostId: "srv_legit_1",
          streamId: "sse_mitm_1",
          path: "/api/event"
        })
      ).rejects.toThrow(/offline|verification/i)

      const diag = await invokeMobileBridgeRpc("hosts.diagnose", { hostId: "srv_legit_1" })
      expect(diag.doctor?.probes[0]?.status).toBe("auth_failed")
      expect(bearerRequestCount).toBe(0)
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevStorage
      })
      mitmServer.closeAllConnections()
      await new Promise<void>((r) => mitmServer.close(() => r()))
    }
  })

  it("wires all 7 voice.* dictation RPCs on mobileBridge and enforces #authority cleanup, LevelGate, 300ms hold/tap, 60s cap, and epoch fencing", async () => {
    resetBrowserVoiceFallback({ appleSpeechOnDeviceAvailable: true })
    const observedEvents: Array<string> = []
    const unsub = subscribeMobileVoiceEvents((ev) => {
      observedEvents.push(ev.kind)
    })

    try {
      const initialStatus = await mobileBridge.getVoiceStatus()
      expect(initialStatus.activeModelId).toBe(VOICE_MODEL_APPLE_SPEECH_ID)
      expect(initialStatus.models.length).toBeGreaterThanOrEqual(4)

      // Prepare & delete model packs
      const prepared = await mobileBridge.prepareVoiceModel({
        modelId: VOICE_MODEL_WHISPER_TINY_ID
      })
      expect(prepared.activeModelId).toBe(VOICE_MODEL_WHISPER_TINY_ID)
      expect(
        prepared.models.find((m) => m.modelId === VOICE_MODEL_WHISPER_TINY_ID)?.state
      ).toBe("ready")
      expect(observedEvents).toContain("model_progress")

      // Reject untrusted download origin
      await expect(
        mobileBridge.prepareVoiceModel({
          modelId: VOICE_MODEL_WHISPER_BASE_ID,
          baseUrlOverride: "https://evil.example.com/models/"
        })
      ).rejects.toThrow(/Untrusted model origin/)

      const vocabStatus = await mobileBridge.setVoiceVocabulary("Zeratul\t3\nCoax\t3")
      expect(vocabStatus.vocabularyCount).toBe(2)

      const afterDelete = await mobileBridge.deleteVoiceModel(VOICE_MODEL_WHISPER_TINY_ID)
      expect(
        afterDelete.models.find((m) => m.modelId === VOICE_MODEL_WHISPER_TINY_ID)?.state
      ).toBe("not_downloaded")

      // 300ms hold/tap disambiguation + Q15 LevelGate + 60s cap + epoch fencing
      expect(classifyVoiceReleaseGesture(-1)).toBe("invalid")
      expect(classifyVoiceReleaseGesture(0)).toBe("tap")
      expect(classifyVoiceReleaseGesture(299)).toBe("tap")
      expect(classifyVoiceReleaseGesture(300)).toBe("hold")
      expect(isVoiceCappedAt60s(59_999)).toBe(false)
      expect(isVoiceCappedAt60s(60_000)).toBe(true)
      expect(isVoiceLevelGateAdmitted(499, 180)).toBe(false)
      expect(isVoiceLevelGateAdmitted(500, 180)).toBe(true)
      expect(isVoiceEpochAdmitted(2, 2, 1)).toBe(true)
      expect(isVoiceEpochAdmitted(2, 3, 2)).toBe(false)

      // Spoken Code / Prose / Verbatim cleanup + surface_locked negations vs uh-huh + all-delete restoration
      const workspacePaths = [
        "apps/psionic-mobile/src/zeratulMode.ts",
        "apps/psionic-mobile/src/bridge.ts"
      ]
      expect(cleanVoiceDictationText("slash plan", "code", workspacePaths)).toBe("/plan")
      expect(
        cleanVoiceDictationText(
          "um run vitest dash dash plant dash bug in at zeratul mode dot ts",
          "code",
          workspacePaths
        )
      ).toBe("run vitest --plant-bug in @apps/psionic-mobile/src/zeratulMode.ts")
      expect(
        cleanVoiceDictationText(
          "rename snake case voice state to camel case voice state and kebab case tear runner with backtick setRangeText backtick",
          "code",
          workspacePaths
        )
      ).toBe("rename voice_state to voiceState and tear-runner with `setRangeText`")
      for (const locked of ["no", "not", "never", "don't", "can't", "won't", "uh-huh"]) {
        expect(isVoiceSurfaceLocked(locked)).toBe(true)
      }
      expect(
        cleanVoiceDictationText("uh-huh no don't can't won't never delete", "prose")
      ).toBe("Uh-huh no don't can't won't never delete")
      // All-delete restoration: pure filler utterance restores normalized raw text rather than ""
      expect(cleanVoiceDictationText("um uh hmm", "code")).toBe("um uh hmm")
      expect(cleanVoiceDictationText("um slash plan", "verbatim")).toBe("um slash plan")

      // Full pipeline via deterministic test fixture (never touches getUserMedia)
      setBrowserVoiceFixtureForTests({
        rawText: "check at bridge dot ts dash dash fixed",
        partials: [{ stable: "check", tentative: "bridge" }],
        durationMs: 62_000,
        peakRmsQ15: 1_800,
        noiseFloorQ15: 180
      })
      const started = await mobileBridge.startVoiceDictation({
        gesture: "press",
        voiceStyle: "code",
        workspacePaths
      })
      // < 300ms release latches tap mode instead of finishing
      const latched = await mobileBridge.finishVoiceDictation({
        epoch: started.epoch,
        heldMs: 140,
        voiceStyle: "code"
      })
      expect(latched.dictationMode).toBe("tap")
      expect(latched.dictation).toBeUndefined()

      // Explicit finish in tap mode decodes + caps at 60s
      const finished = await mobileBridge.finishVoiceDictation({
        epoch: started.epoch,
        voiceStyle: "code"
      })
      expect(finished.dictation?.text).toBe(
        "check @apps/psionic-mobile/src/bridge.ts --fixed"
      )
      expect(finished.dictation?.cappedAt60s).toBe(true)
      expect(finished.dictation?.durationMs).toBe(60_000)

      // Cancel fences epoch so stale finish returns cancelled: true with empty text
      const started2 = await mobileBridge.startVoiceDictation({ gesture: "press" })
      await mobileBridge.cancelVoiceDictation(started2.epoch, "user_cancel")
      const staleFinish = await mobileBridge.finishVoiceDictation({
        epoch: started2.epoch,
        heldMs: 500
      })
      expect(staleFinish.dictation?.cancelled).toBe(true)
      expect(staleFinish.dictation?.text).toBe("")
    } finally {
      setBrowserVoiceFixtureForTests(undefined)
      resetBrowserVoiceFallback()
      unsub()
    }
  })
})
