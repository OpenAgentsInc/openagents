import { describe, expect, it } from "vitest"
import {
  PSIONIC_MOBILE_RPC_METHODS,
  invokeMobileBridgeRpc,
  parsePairInputClient,
  pingCoaxNative,
  readMobileInitSnapshot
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
  it("provides a deterministic init snapshot, exposes all 31 bridge RPCs, and increments ping sequence", async () => {
    expect(PSIONIC_MOBILE_RPC_METHODS.length).toBe(31)
    expect(PSIONIC_MOBILE_RPC_METHODS).toEqual(
      expect.arrayContaining([
        "boot.getInitSnapshot",
        "hosts.discoverLan",
        "media.pickAttachments",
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
        "device.shareFile"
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
})
