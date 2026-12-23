import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { PsionicMobileApp, type MobileModel } from "../src/App.ts"
import { setBrowserFallbackRecentPhotos } from "../src/bridge.ts"
import {
  buildCatchUpQueue,
  estimateThreadContextUsage,
  filterOnePickerModels,
  parseHumanErrorSummary
} from "../src/productionUx.ts"
import { findMobileScreenPreset } from "../src/screenAtlas.ts"

const NOW = 1_766_500_000_000

describe("Wave A Production Mobile UX (OpenCode + T3 synthesis)", () => {
  it("parses raw HTTP 400 / JSON / rate-limit / context errors into actionable summaries", () => {
    const imgErr = parseHumanErrorSummary(
      'psionic-glimmer returned HTTP 400: {"error":{"type":"invalid_request_error","message":"invalid base64 image payload"}}'
    )
    expect(imgErr.title).toBe("Image rejected by model")
    expect(imgErr.statusCode).toBe(400)
    expect(imgErr.retryable).toBe(true)
    expect(imgErr.rawDetail).toContain("invalid base64 image payload")

    const rateErr = parseHumanErrorSummary("HTTP 429 rate limit exceeded")
    expect(rateErr.title).toBe("Rate limit reached")
    expect(rateErr.statusCode).toBe(429)

    const ctxErr = parseHumanErrorSummary("HTTP 413 maximum context length exceeded")
    expect(ctxErr.title).toBe("Context window full")
    expect(ctxErr.retryable).toBe(false)
  })

  it("estimates thread context usage and resets cleanly after a compaction divider", () => {
    const bigText = "a".repeat(40_000)
    const before = estimateThreadContextUsage(
      [
        { kind: "user", text: bigText },
        { kind: "assistant", text: bigText }
      ],
      "anthropic/claude-opus-4-6"
    )
    expect(before.usedTokens).toBeGreaterThan(20_000)
    expect(before.percent).toBeGreaterThanOrEqual(10)

    const after = estimateThreadContextUsage(
      [
        { kind: "user", text: bigText },
        { kind: "system", systemKind: "compaction", text: "Context compacted" },
        { kind: "user", text: "tiny follow-up" }
      ],
      "anthropic/claude-opus-4-6"
    )
    expect(after.usedTokens).toBeLessThan(before.usedTokens)
    expect(after.turnCount).toBe(1)
  })

  it("builds Catch Up queue prioritized by Needs Input -> Error -> Ready -> Working", () => {
    const queue = buildCatchUpQueue([
      {
        hostId: "h1",
        hostName: "Studio Mac",
        sessionId: "s_ready",
        title: "Finished build",
        status: "idle",
        model: "google/gemini-4-neon",
        cwd: "/repo",
        updatedAt: new Date(NOW - 5_000).toISOString(),
        updatedAtMs: NOW - 5_000,
        turns: 3,
        latestSeq: 9,
        pendingApprovals: []
      },
      {
        hostId: "h1",
        hostName: "Studio Mac",
        sessionId: "s_err",
        title: "Broken turn",
        status: "error",
        model: "google/gemini-4-neon",
        cwd: "/repo",
        updatedAt: new Date(NOW - 20_000).toISOString(),
        updatedAtMs: NOW - 20_000,
        turns: 1,
        latestSeq: 2,
        pendingApprovals: []
      },
      {
        hostId: "h1",
        hostName: "Studio Mac",
        sessionId: "s_appr",
        title: "Needs shell permission",
        status: "waiting_approval",
        model: "google/gemini-4-neon",
        cwd: "/repo",
        updatedAt: new Date(NOW - 60_000).toISOString(),
        updatedAtMs: NOW - 60_000,
        turns: 2,
        latestSeq: 5,
        pendingApprovals: [{ approvalId: "a1", toolName: "bash", summary: "Run test suite" }]
      }
    ])
    expect(queue.map((c) => c.sessionId)).toEqual(["s_appr", "s_err", "s_ready"])
    expect(queue.map((c) => c.tag)).toEqual(["Approval", "Error", "Ready"])
  })

  it("ranks OnePicker models with selected -> favorites -> recents -> alphabetical", () => {
    const sorted = filterOnePickerModels(
      [
        { id: "z/model", name: "Zeta", ready: true, supported: true },
        { id: "a/model", name: "Alpha", ready: true, supported: true },
        { id: "b/model", name: "Beta", ready: true, supported: true }
      ],
      "",
      ["z/model"],
      ["b/model"],
      "a/model"
    )
    expect(sorted.map((m) => m.id)).toEqual(["a/model", "z/model", "b/model"])
  })

  it("opens unified OnePicker from composer Model · Effort pill and updates effort/model", async () => {
    const preset = findMobileScreenPreset("thread-streaming")
    expect(preset).toBeDefined()

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: preset!.model })
        yield* play.click(Locator.testId("composer-shell-model"))
        yield* play.expect(Locator.testId("one-picker-sheet")).toExist()
        yield* play.expect(Locator.testId("one-picker-effort-high")).toExist()
        yield* play.click(Locator.testId("one-picker-effort-high"))
        yield* play.click(Locator.testId("one-picker-model-google/gemini-4-neon"))
        yield* play.expect(Locator.testId("one-picker-sheet")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders inline deny-with-feedback input on permission approval cards", async () => {
    const preset = findMobileScreenPreset("thread-permission")
    expect(preset).toBeDefined()

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: preset!.model })
        const firstAppr = (preset!.model.activeApprovals as ReadonlyArray<{ approvalID: string }>)[0]!
        yield* play.expect(Locator.testId(`approve-deny-feedback-${firstAppr.approvalID}`)).toExist()
        yield* play.expect(Locator.testId(`approve-deny-${firstAppr.approvalID}`)).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders SessionContextRing in thread header and opens Context Breakdown drawer", async () => {
    const preset = findMobileScreenPreset("thread-tool-batch")
    expect(preset).toBeDefined()

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: preset!.model })
        yield* play.expect(Locator.testId("thread-context-ring")).toExist()
        yield* play.click(Locator.testId("thread-context-ring"))
        yield* play.expect(Locator.testId("context-breakdown-drawer")).toExist()
        yield* play.expect(Locator.testId("context-compact-now-btn")).toExist()
        yield* play.click(Locator.testId("context-close-btn"))
        yield* play.expect(Locator.testId("context-breakdown-drawer")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders actionable error cards with expandable details and Dismiss button", async () => {
    const preset = findMobileScreenPreset("thread-streaming")
    expect(preset).toBeDefined()
    const modelWithErr: MobileModel = {
      ...preset!.model,
      transcriptItems: [
        ...(preset!.model.transcriptItems as ReadonlyArray<unknown>),
        {
          id: "err_img_1",
          kind: "error",
          text: 'psionic-glimmer returned HTTP 400: {"error":{"type":"invalid_request_error","message":"invalid base64 image payload"}}'
        }
      ]
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: modelWithErr })
        yield* play.expect(Locator.testId("turn-error-card-err_img_1")).toHaveText(/Image rejected by model/)
        yield* play.click(Locator.testId("turn-error-card-err_img_1-details-btn"))
        yield* play.expect(Locator.testId("turn-error-card-err_img_1-raw")).toExist()
        yield* play.click(Locator.testId("turn-error-card-err_img_1-dismiss"))
        yield* play.expect(Locator.testId("turn-error-card-err_img_1")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("shows Catch Up pill on Inbox and triages cards via Keep and Archive", async () => {
    const preset = findMobileScreenPreset("inbox-populated")
    expect(preset).toBeDefined()

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: preset!.model })
        yield* play.expect(Locator.testId("inbox-catchup-btn")).toExist()
        yield* play.click(Locator.testId("inbox-catchup-btn"))
        yield* play.expect(Locator.testId("catchup-deck-modal")).toExist()
        yield* play.expect(Locator.testId("catchup-active-card")).toExist()
        yield* play.click(Locator.testId("catchup-keep-btn"))
        yield* play.click(Locator.testId("catchup-close-btn"))
        yield* play.expect(Locator.testId("catchup-deck-modal")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders unread count badge on Jump to latest pill when scrolled up", async () => {
    const preset = findMobileScreenPreset("thread-streaming")
    expect(preset).toBeDefined()
    const scrolledUp: MobileModel = {
      ...preset!.model,
      followingTail: false,
      unreadBelowCount: 3
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: scrolledUp })
        yield* play.expect(Locator.testId("jump-latest-btn")).toHaveText("↓ 3 new")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders RecentPhotoPeek inline strip inside + Attach and attaches photo in 1 tap", async () => {
    const preset = findMobileScreenPreset("thread-streaming")
    expect(preset).toBeDefined()
    setBrowserFallbackRecentPhotos({
      permission: "authorized",
      photos: [
        {
          assetId: "asset_recent_1",
          thumbDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=="
        }
      ],
      pickByAssetId: {
        asset_recent_1: {
          id: "att_recent_1",
          fileName: "IMG_9001.jpg",
          mediaType: "image/jpeg",
          base64Data: "/9j/4AAQ",
          byteLength: 6,
          exifStripped: true
        }
      }
    })
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: preset!.model })
          yield* play.click(Locator.testId("composer-attach-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.expect(Locator.testId("attach-recent-photos-strip")).toExist()
          yield* play.click(Locator.testId("attach-recent-photo-0"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.expect(Locator.testId("composer-attachment-chip-0")).toHaveText(/IMG_9001\.jpg/)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      setBrowserFallbackRecentPhotos(undefined)
    }
  })
})
