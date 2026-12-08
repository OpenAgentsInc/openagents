// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Queue, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach } from "vitest"
import { App } from "../client/App.ts"
import {
  CommandAck,
  SessionCommandsNoop,
  StartTurnCommand
} from "../client/commands/SessionCommands.ts"
import { DesktopHostStateQuery } from "../client/queries/DesktopQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import {
  setDesktopBridgeTestAdapter,
  type DesktopBridgeEvent
} from "../client/services/DesktopBridge.ts"
import {
  setMobileBridgeTestAdapter,
  type MobileBridgeEvent
} from "../client/services/MobileBridge.ts"
import { setVoiceTestAdapter, voiceService } from "../client/services/VoiceService.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  StreamingSpeechChunker,
  extractCompleteSentences,
  sanitizeTextForSpeech
} from "@openagentsinc/shared/voice.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleSnapshot: SessionSnapshot = {
  sessionId: "voice-test-session",
  seq: 2,
  status: "ready",
  activeTurn: 1,
  title: "Voice test chat",
  cwd: "/workspace",
  model: "google/gemini-4-neon",
  messages: [
    {
      id: "m-user-1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Summarize the build.",
      tools: [],
      ending: null,
      streaming: false
    },
    {
      id: "m-asst-1",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "The build passed with **zero errors**.\n```ts\nconsole.log('secret')\n```\nAll tests are green!",
      tools: [],
      ending: "finished",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

afterEach(() => {
  setVoiceTestAdapter(null)
  setDesktopBridgeTestAdapter(null)
  setMobileBridgeTestAdapter(null)
  window.localStorage?.clear()
})

describe("Voice & Bi-Directional Duplex shared chunker", () => {
  it("sanitizes markdown, links, and fenced code blocks for natural speech", () => {
    const raw =
      "## Build Report\nCheck [the logs](https://example.com/logs) and `main.ts`.\n```swift\nlet x = 1\n```\nEverything **passed** cleanly."
    const out = sanitizeTextForSpeech(raw)
    expect(out).not.toContain("```")
    expect(out).not.toContain("let x = 1")
    expect(out).not.toContain("https://example.com")
    expect(out).toContain("Build Report")
    expect(out).toContain("the logs")
    expect(out).toContain("Code block omitted.")
    expect(out).toContain("Everything passed cleanly.")
  })

  it("extracts complete sentences incrementally without splitting abbreviations", () => {
    const step1 = extractCompleteSentences(
      "See e.g. the docs. Next sentence is ready! Trailing clause",
      false
    )
    expect(step1.sentences).toEqual(["See e.g. the docs.", "Next sentence is ready!"])
    expect(step1.remainder).toBe("Trailing clause")

    const step2 = extractCompleteSentences(step1.remainder, true)
    expect(step2.sentences).toEqual(["Trailing clause"])
    expect(step2.remainder).toBe("")
  })

  it("holds back unclosed fenced code blocks during streaming and speaks cleanly once closed", () => {
    const chunker = new StreamingSpeechChunker()
    const s1 = chunker.feedFullText(
      "asst-1",
      "First sentence is done. Here is code:\n```ts\nconst x = 1",
      false
    )
    expect(s1).toEqual(["First sentence is done.", "Here is code:"])

    const s2 = chunker.feedFullText(
      "asst-1",
      "First sentence is done. Here is code:\n```ts\nconst x = 1\n```\nNow we finish cleanly.",
      true
    )
    expect(s2).toEqual(["Code block omitted.", "Now we finish cleanly."])
  })
})

describe("Voice & Bi-Directional Duplex UI + Bridge flows", () => {
  it.effect(
    "toggles dictation, renders waveform bar, inserts final transcript, speaks replies, and auto-submits in Live Voice duplex",
    () =>
      Effect.gen(function* () {
        const startedTurns: Array<string> = []
        const voiceCalls: Array<string> = []
        const spokenTexts: Array<string> = []

        setVoiceTestAdapter({
          host: "desktop",
          supported: true,
          startDictation: () => {
            voiceCalls.push("startDictation")
          },
          stopDictation: () => {
            voiceCalls.push("stopDictation")
          },
          startDuplex: () => {
            voiceCalls.push("startDuplex")
          },
          stopDuplex: () => {
            voiceCalls.push("stopDuplex")
          },
          speakText: (text) => {
            spokenTexts.push(text)
          },
          stopSpeaking: () => {
            voiceCalls.push("stopSpeaking")
          }
        })

        const startTurnSpy = StartTurnCommand.toLayer(({ task }) =>
          Effect.sync(() => {
            startedTurns.push(task)
            return CommandAck.Ok()
          })
        )

        const sessionLayer = SessionStream.toLayer(() => Stream.succeed(sampleSnapshot))
        const desktopLayer = DesktopHostStateQuery.toLayer(() => Effect.succeed(null))

        const layer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/voice-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          sessionLayer,
          desktopLayer,
          startTurnSpy
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")

          // 1. Start dictation -> active waveform bar renders via voiceEventsSubscription
          yield* Effect.promise(() => voiceService.toggleDictation())
          yield* TestClock.adjust("50 millis")
          expect(voiceCalls).toContain("startDictation")
          yield* play.expect(Locator.testId("composer-voice-bar")).toExist()
          yield* play.expect(Locator.testId("composer-voice-status")).toHaveText("Dictating…")

          // 2. Partial transcript streams in voice bar, then final transcript prefills composer
          voiceService.emitTestEvent({ kind: "partial", text: "Check the GPU kernel" })
          yield* TestClock.adjust("20 millis")
          yield* play
            .expect(Locator.testId("composer-voice-partial"))
            .toHaveText("“Check the GPU kernel”")

          voiceService.emitTestEvent({ kind: "final", text: "Check the GPU kernel" })
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("composer-input")).toHaveValue("Check the GPU kernel")

          // 3. Click per-message Read Aloud button on assistant turn
          yield* play.click(Locator.testId("message-speak-m-asst-1"))
          yield* TestClock.adjust("50 millis")
          expect(spokenTexts.length).toBe(1)
          expect(spokenTexts[0]).toContain("The build passed with zero errors.")
          expect(spokenTexts[0]).toContain("Code block omitted.")

          // 4. Start Live Voice Duplex -> autoSubmit triggers a real turn immediately
          yield* Effect.promise(() => voiceService.toggleDuplex())
          yield* TestClock.adjust("50 millis")
          expect(voiceCalls).toContain("startDuplex")

          voiceService.emitTestEvent({ kind: "autoSubmit", text: "Run the Metal benchmark" })
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.text("Run the Metal benchmark")).toExist()
          expect(startedTurns).toEqual(["Run the Metal benchmark"])

          // 5. Stop voice cuts active duplex/TTS cleanly
          yield* play.click(Locator.testId("composer-voice-stop-btn"))
          yield* TestClock.adjust("50 millis")
          expect(voiceCalls).toContain("stopDuplex")
        }).pipe(Effect.provide(layer))
      })
  )

  it("routes native DesktopBridge and MobileBridge voice.* RPCs and push events identically", async () => {
    const desktopMethods: Array<string> = []
    const desktopListeners = new Set<(ev: DesktopBridgeEvent) => void>()
    setDesktopBridgeTestAdapter({
      invoke: async (method) => {
        desktopMethods.push(method)
        return { state: "listening", duplexActive: true }
      },
      subscribe: (listener) => {
        desktopListeners.add(listener)
        return () => {
          desktopListeners.delete(listener)
        }
      }
    })

    const received: Array<string> = []
    const unsub = voiceService.subscribe((ev) => {
      if (ev.kind === "autoSubmit") received.push(`auto:${ev.text}`)
      if (ev.kind === "bargeIn") received.push("bargeIn")
    })

    await voiceService.startDuplex()
    expect(desktopMethods).toContain("voice.startDuplex")

    for (const fn of desktopListeners) {
      fn({
        topic: "voice.autoSubmit",
        seq: 1,
        payload: { text: "Hello from Mac native bridge" }
      })
      fn({
        topic: "voice.bargeIn",
        seq: 2,
        payload: {}
      })
    }

    expect(received).toEqual(["auto:Hello from Mac native bridge", "bargeIn"])
    unsub()
    setDesktopBridgeTestAdapter(null)

    // Verify MobileBridge iOS parity
    const mobileMethods: Array<string> = []
    const mobileListeners = new Set<(ev: MobileBridgeEvent) => void>()
    setMobileBridgeTestAdapter({
      invoke: async (method) => {
        mobileMethods.push(method)
        return { state: "dictating", duplexActive: false }
      },
      subscribe: (listener) => {
        mobileListeners.add(listener)
        return () => {
          mobileListeners.delete(listener)
        }
      }
    })

    const mobileFinals: Array<string> = []
    const unsubMob = voiceService.subscribe((ev) => {
      if (ev.kind === "final") mobileFinals.push(ev.text)
    })

    await voiceService.startDictation()
    expect(mobileMethods).toContain("voice.startDictation")
    for (const fn of mobileListeners) {
      fn({
        topic: "voice.finalTranscript",
        seq: 1,
        payload: { text: "Ship iOS voice parity" }
      })
    }
    expect(mobileFinals).toEqual(["Ship iOS voice parity"])
    unsubMob()
  })

  it.effect(
    "streams assistant deltas into voiceService.feedAssistantStream via update/Command handlers while keeping SSR view() pure",
    () =>
      Effect.gen(function* () {
        const fedStreams: Array<{
          readonly itemId: string
          readonly fullText: string
          readonly complete: boolean
        }> = []

        setVoiceTestAdapter({
          host: "desktop",
          supported: true,
          feedAssistantStream: (itemId, fullText, complete) => {
            fedStreams.push({ itemId, fullText, complete })
          }
        })

        // 1. SSR render of a populated conversation must be 100% pure and never touch voiceService
        const ssrLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/voice-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null))
        )
        const ssrRes = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(ssrLayer))
        expect(ssrRes.html.length).toBeGreaterThan(0)
        expect(fedStreams).toEqual([])

        // 2. Client live stream: enabling Live Voice Duplex feeds existing & subsequent streaming deltas via Command
        let latestSnap: SessionSnapshot = {
          ...sampleSnapshot,
          seq: 1,
          status: "running",
          messages: [
            sampleSnapshot.messages[0]!,
            {
              id: "m-stream-1",
              role: "assistant",
              turn: 1,
              thinking: "",
              text: "First streaming sentence.",
              tools: [],
              ending: null,
              streaming: true
            }
          ]
        }
        const streamListeners = new Set<(snap: SessionSnapshot) => void>()
        const pushSnapshot = (next: SessionSnapshot) => {
          latestSnap = next
          for (const fn of streamListeners) {
            fn(next)
          }
        }

        const liveLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/voice-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() =>
            Stream.callback<SessionSnapshot>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  Queue.offerUnsafe(queue, latestSnap)
                  const onSnap = (snap: SessionSnapshot) => {
                    Queue.offerUnsafe(queue, snap)
                  }
                  streamListeners.add(onSnap)
                  return () => {
                    streamListeners.delete(onSnap)
                  }
                }),
                (cleanup) => Effect.sync(cleanup)
              )
            )
          ),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null))
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.text("First streaming sentence.")).toExist()
          expect(fedStreams).toEqual([])

          // Enable Live Voice Duplex -> initial in-flight assistant message is fed via Command
          yield* Effect.promise(() => voiceService.toggleDuplex())
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("composer-voice-bar")).toExist()
          expect(fedStreams).toEqual([
            { itemId: "m-stream-1", fullText: "First streaming sentence.", complete: false }
          ])

          // Push next assistant delta + completion -> queries.session.onChange triggers FeedVoiceAssistantStreamCommand
          pushSnapshot({
            ...sampleSnapshot,
            seq: 2,
            status: "ready",
            messages: [
              sampleSnapshot.messages[0]!,
              {
                id: "m-stream-1",
                role: "assistant",
                turn: 1,
                thinking: "",
                text: "First streaming sentence. Second sentence complete!",
                tools: [],
                ending: "finished",
                streaming: false
              }
            ]
          })
          yield* TestClock.adjust("50 millis")
          yield* play
            .expect(Locator.text("First streaming sentence. Second sentence complete!"))
            .toExist()
          expect(fedStreams).toEqual([
            { itemId: "m-stream-1", fullText: "First streaming sentence.", complete: false },
            {
              itemId: "m-stream-1",
              fullText: "First streaming sentence. Second sentence complete!",
              complete: true
            }
          ])
        }).pipe(Effect.provide(liveLayer))
      })
  )

  it.effect(
    "evaluates promo credit expiry deterministically via model.nowMs rather than wall-clock Date.now() in view()",
    () =>
      Effect.gen(function* () {
        const makeBalanceLayer = (promoNearestExpiryMs: number) =>
          Layer.mergeAll(
            Router.memory({ routes: AppRoute, url: "/chat" }),
            TestHost.layer(),
            WorkspaceQueriesSsr,
            SessionCommandsNoop,
            SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
            DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
            AuthStatusQuery.toLayer(() =>
              Effect.succeed({
                checked: true,
                authenticated: true,
                signedIn: true,
                isAdmin: false,
                authRequired: true,
                workosEnabled: true,
                label: "Voice User",
                email: "voice@openagents.com",
                githubConnected: true,
                githubNeedsReauth: false,
                githubLogin: "voice-user",
                githubScopes: ["repo"]
              })
            ),
            AccountBalancesQuery.toLayer(() =>
              Stream.succeed({
                balance: {
                  accountId: "wos_promo_test",
                  paidMsat: 0,
                  pendingMsat: 0,
                  promoMicros: 15_000_000,
                  promoNearestExpiryMs,
                  updatedAtMs: 1_700_000_000_000
                }
              })
            )
          )

        // Expired promo (expiry < hydrated model.nowMs) evaluates to $0.00
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$0.00")
        }).pipe(Effect.provide(makeBalanceLayer(Date.now() - 60_000)))

        // Unexpired promo (expiry > hydrated model.nowMs) evaluates to $15.00
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$15.00")
        }).pipe(Effect.provide(makeBalanceLayer(Date.now() + 86_400_000)))
      })
  )
})
