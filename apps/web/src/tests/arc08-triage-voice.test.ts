// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import {
  SingleWinnerApprovalBroker,
  TRIAGE_LABELS,
  buildWorkspaceSidebarThreads,
  computeInboxTriageCounts,
  shouldSuppressRemoteNotification
} from "../client/app/Sidebar.ts"
import type { TriageConversationSummary } from "../client/app/sidebarHelpers.ts"
import { PsionicDesktopVoiceSession } from "../client/services/PsionicDesktopVoiceSession.ts"
import { encodePcm16Base64, float32ToPcm16, type AudioInputAdapter, type AudioOutputAdapter } from "@openagentsinc/voice"

function makePcmChunkB64(amplitude: number, samples = 2400): string {
  const arr = new Float32Array(samples)
  for (let i = 0; i < samples; i++) {
    arr[i] = Math.sin((2 * Math.PI * 440 * i) / 24_000) * amplitude
  }
  return encodePcm16Base64(float32ToPcm16(arr))
}

function makeConv(
  id: string,
  overrides: Partial<TriageConversationSummary> = {}
): TriageConversationSummary {
  return {
    id,
    account: "acct_1",
    revision: 3,
    title: `Thread ${id}`,
    sourceDevice: "desktop",
    workspace: "/Users/dev/work/oa",
    pinned: false,
    archived: false,
    lastEventId: 5,
    createdAtMs: 100_000,
    updatedAtMs: 120_000,
    ...overrides
  }
}

describe("ARC-08 — Mobile Triage Inbox, Single-Winner Quick Approval, Focus Suppression & Desktop Voice", () => {
  it("preserves ready_for_review as a distinct triage bucket with TRIAGE_LABELS and live counts", () => {
    expect(TRIAGE_LABELS["waiting_on_user"]).toBe("Needs input")
    expect(TRIAGE_LABELS["working"]).toBe("Working")
    expect(TRIAGE_LABELS["ready_for_review"]).toBe("Ready for review")

    type TestSidebarMsg =
      | { readonly type: "select" | "pin" | "snooze" | "settle"; readonly id: string }
      | { readonly type: "approve" | "reject"; readonly id: string; readonly token: string }
    const nowMs = 125_000
    const threads = buildWorkspaceSidebarThreads<TestSidebarMsg>({
      nowMs,
      projects: [{ id: "proj_1", name: "openagents" }],
      conversations: [
        makeConv("c_wait", { blockedQuestion: "Allow deploy?", pendingApprovalId: "p_1" }),
        makeConv("c_work", { running: true, activeTurnId: "t_1", updatedAtMs: 124_000 }),
        makeConv("c_review", { triageState: "ready_for_review", triageSummary: "PR checks green" }),
        makeConv("c_idle", { updatedAtMs: 110_000 })
      ],
      onSelect: (id) => ({ type: "select" as const, id }),
      onTogglePin: (id) => ({ type: "pin" as const, id }),
      onToggleSnooze: (id) => ({ type: "snooze" as const, id }),
      onToggleSettle: (id) => ({ type: "settle" as const, id }),
      onQuickApproveThread: (id, token) => ({
        type: "approve" as const,
        id,
        token
      }),
      onQuickRejectThread: (id, token) => ({
        type: "reject" as const,
        id,
        token
      })
    })

    const byId = new Map(threads.map((t) => [t.id, t]))
    expect(byId.get("c_wait")?.status).toBe("waiting")
    expect(byId.get("c_wait")?.triageBucket).toBe("needs_input")
    expect(byId.get("c_wait")?.statusLabel).toBe("Needs input")
    expect(byId.get("c_wait")?.onQuickApprove).toEqual({
      type: "approve",
      id: "c_wait",
      token: "apr:c_wait:p_1"
    })

    expect(byId.get("c_work")?.status).toBe("working")
    expect(byId.get("c_work")?.triageBucket).toBe("working")

    // ready_for_review stays distinct instead of collapsing into idle!
    expect(byId.get("c_review")?.status).toBe("ready_for_review")
    expect(byId.get("c_review")?.triageBucket).toBe("ready_for_review")
    expect(byId.get("c_review")?.statusLabel).toBe("Ready for review")
    expect(byId.get("c_review")?.onQuickApprove).toBeDefined()

    expect(byId.get("c_idle")?.status).toBe("idle")
    expect(byId.get("c_idle")?.triageBucket).toBe("idle")

    const counts = computeInboxTriageCounts(threads)
    expect(counts).toEqual({
      needs_input: 1,
      working: 1,
      ready_for_review: 1,
      idle: 1
    })
  })

  it("enforces race-safe SingleWinnerApprovalBroker idempotency and <=30s desktop focus suppression", () => {
    const broker = new SingleWinnerApprovalBroker()
    const token = broker.makeToken("c_wait", "p_1")

    const mobileWin = broker.claim({
      threadId: "c_wait",
      token,
      decision: "approve",
      source: "mobile",
      nowMs: 10_000
    })
    const desktopLate = broker.claim({
      threadId: "c_wait",
      token,
      decision: "reject",
      source: "desktop",
      nowMs: 10_050
    })

    expect(mobileWin.won).toBe(true)
    expect(mobileWin.winnerSource).toBe("mobile")
    expect(desktopLate).toEqual({
      won: false,
      token,
      threadId: "c_wait",
      decision: "approve",
      winnerSource: "mobile",
      reason: "already_resolved"
    })

    // Presence gating: <= 30s active desktop typing/focus suppresses duplicate mobile push alerts
    expect(
      shouldSuppressRemoteNotification({
        suppressIfComputerFocused: true,
        desktopFocused: true,
        lastDesktopInputAtMs: 100_000,
        nowMs: 129_500
      })
    ).toBe(true)
    expect(
      shouldSuppressRemoteNotification({
        suppressIfComputerFocused: true,
        desktopFocused: true,
        lastDesktopInputAtMs: 100_000,
        nowMs: 130_500
      })
    ).toBe(false)
    expect(
      shouldSuppressRemoteNotification({
        suppressIfComputerFocused: true,
        desktopFocused: false,
        lastDesktopInputAtMs: 100_000,
        nowMs: 105_000
      })
    ).toBe(false)
  })

  it("guards PsionicDesktopVoiceSession against open-speaker self-echo while cancelling queued TTS on real barge-in", async () => {
    let interruptCalls = 0
    const enqueuedChunks: Array<string> = []
    let flushedCount = 0

    const mockInput: AudioInputAdapter = {
      start: async () => {},
      setMuted: () => {},
      stop: async () => {}
    }
    const mockOutput: AudioOutputAdapter = {
      enqueuePcm16Base64: (b64) => {
        enqueuedChunks.push(b64)
      },
      flush: () => {
        flushedCount += 1
      },
      close: async () => {}
    }

    const session = new PsionicDesktopVoiceSession({
      bridge: {
        invokeIde: async <T>(method: string) => {
          if (method === "voiceInterruptTurn") interruptCalls += 1
          return { ok: true } as unknown as T
        }
      },
      model: "psionic/qwen4-35b-a3b",
      voiceName: "Sulafat",
      thinkingLevel: "MINIMAL",
      audioInput: mockInput,
      audioOutput: mockOutput
    })

    await session.connect()
    const chunkA = makePcmChunkB64(0.3)

    // Stream two sentences; sentence 1 plays immediately while sentence 2 waits on resolver
    let resolveSecond!: (v: { audioPcm24kBase64: string }) => void
    const streamPromise = session.streamAssistantDeltas(
      ["First streaming sentence is over twenty four chars. ", "Second streaming sentence will be cancelled by barge in."],
      (_sentence, idx) =>
        idx === 0
          ? Promise.resolve({ audioPcm24kBase64: chunkA })
          : new Promise((r) => {
              resolveSecond = r
            })
    )

    await new Promise((r) => setTimeout(r, 10))
    expect(enqueuedChunks).toHaveLength(1)
    expect(session.getSnapshot().activity).toBe("speaking")

    // Speaker echo bleed (0.12 RMS) is suppressed without interrupting
    const now = Date.now()
    session.bargeInGuard.recordPlaybackRms(0.22, now)
    const echo1 = session.processMicChunk(chunkA, 0.12, now + 150)
    const echo2 = session.processMicChunk(chunkA, 0.14, now + 200)
    expect(echo1?.suppressedAsEcho).toBe(true)
    expect(echo2?.shouldBargeIn).toBe(false)
    expect(interruptCalls).toBe(0)

    // Genuine human barge-in (0.48 RMS x 2) flushes output and cancels sentence 2
    session.processMicChunk(chunkA, 0.48, now + 210)
    const humanWin = session.processMicChunk(chunkA, 0.5, now + 240)
    expect(humanWin?.shouldBargeIn).toBe(true)
    expect(flushedCount).toBeGreaterThanOrEqual(1)
    expect(interruptCalls).toBe(1)

    resolveSecond({ audioPcm24kBase64: chunkA })
    await streamPromise
    expect(enqueuedChunks).toHaveLength(1)
    await session.disconnect()
  })
})
