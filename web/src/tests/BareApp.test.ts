// @vitest-environment happy-dom
import { BrowserHost } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  __setInferenceHudLoaderForTests,
  ApplyBareUpdate,
  BareApp,
  type BareConversationItem,
  type BareLocalModelSnapshot,
  type BareMessage,
  BareMsg,
  CheckBareUpdate,
  dispatchBareInferenceTelemetry,
  dispatchBareLiveConversations,
  dispatchBareLiveSnapshot,
  dispatchBareNewChat,
  dispatchBareOpenModelPicker,
  dispatchBareToggleInferenceHud,
  dispatchBareWorkerEvent,
  HydrateBareConvex,
  InterruptBareTurn,
  LoadBareConversation,
  PickBareCwd,
  postNativeMessage,
  ProcessBareImages,
  resetBareNativeBridgeForTests,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  SetBareConversation,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "../client/BareApp.ts"
import {
  createIdleInferenceTelemetryFrame,
  type InferenceTelemetryFrame,
  type InferenceViewerPrefs
} from "../shared/inference-telemetry.ts"
import {
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  type ImageAttachment
} from "../shared/wire.ts"
import {
  BareConvexSyncClient,
  buildAssistantTurnSyncEvents,
  mapConvexEventsToBareMessages,
  mapConvexSnapshotToBareMessages,
  normalizeConvexConversations
} from "../client/services/BareConvexSync.ts"
import {
  advanceAssistantTextScan,
  ASSISTANT_DELIVERY_THROTTLE_MS,
  ASSISTANT_IDLE_FLUSH_MS,
  EMPTY_ASSISTANT_TEXT_SCAN,
  readyAssistantBoundary,
  splitBufferedAssistantText,
  splitMarkdownBlocks,
  STREAM_FADE_SETTLE_MS
} from "../ui/streamingMarkdown.ts"
import { formatWorkingDirLabel, formatWorkingDirPath } from "../ui/WorkingDirPicker.ts"

interface BareTestSpy {
  readonly savedUserMessages: Array<{
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly cwd: string
    readonly isFirstMessage: boolean
  }>
  readonly submittedPayloads?: Array<{
    readonly conversationId?: string | undefined
    readonly text: string
    readonly attachments: ReadonlyArray<ImageAttachment>
  }>
  readonly savedAssistantTurns: Array<{
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly ending: string
    readonly activityCount: number
  }>
  readonly magicStarts: Array<string>
  readonly magicVerifies: Array<{ readonly email: string; readonly code: string }>
  readonly oauthStarts: Array<string>
  readonly hydrateCalls: Array<string>
}

const makeBareTestLayer = (
  submitted: Array<string>,
  opts?: {
    readonly useBrowserHost?: boolean
    readonly onPickCwd?: () => void
    readonly onSetCwd?: (path: string) => void
    readonly onSetConversation?: (conversationId: string) => void
    readonly onInterrupt?: (conversationId: string) => void
    readonly onCheckUpdate?: () => void
    readonly onApplyUpdate?: () => void
    readonly spy?: BareTestSpy
    readonly hydratedConversation?: {
      readonly conversationId: string
      readonly conversations?: ReadonlyArray<BareConversationItem>
      readonly messages: ReadonlyArray<BareMessage>
    }
    readonly conversationsById?: Readonly<Record<string, ReadonlyArray<BareMessage>>>
  }
) =>
  Layer.mergeAll(
    opts?.useBrowserHost ? BrowserHost.layer() : TestHost.layer(),
    StartBareMagicAuth.toLayer(({ email }) =>
      Effect.sync(() => {
        opts?.spy?.magicStarts.push(email)
        return BareMsg.LoginMagicStartSettled({ result: { ok: true } })
      })
    ),
    VerifyBareMagicAuth.toLayer(({ email, code }) =>
      Effect.sync(() => {
        opts?.spy?.magicVerifies.push({ email, code })
        if (code !== "123456") {
          return BareMsg.LoginAuthSettled({
            result: { ok: false, message: "Invalid verification code." }
          })
        }
        return BareMsg.LoginAuthSettled({
          result: {
            ok: true,
            accountId: "wos_user_test",
            email,
            label: "Test User"
          }
        })
      })
    ),
    StartBareOAuth.toLayer(({ provider }) =>
      Effect.sync(() => {
        opts?.spy?.oauthStarts.push(provider)
        return BareMsg.LoginAuthSettled({
          result: {
            ok: true,
            accountId: "wos_user_oauth",
            email: "oauth@example.com",
            label: "OAuth User"
          }
        })
      })
    ),
    HydrateBareConvex.toLayer(({ accountId }) =>
      Effect.sync(() => {
        opts?.spy?.hydrateCalls.push(accountId)
        return BareMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: opts?.hydratedConversation?.conversationId ?? "",
            conversations: opts?.hydratedConversation?.conversations ?? [],
            messages: opts?.hydratedConversation?.messages ?? []
          }
        })
      })
    ),
    LoadBareConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.sync(() =>
        BareMsg.ConversationLoaded({
          result: {
            accountId,
            conversationId,
            gen,
            ok: true,
            messages: opts?.conversationsById?.[conversationId] ?? []
          }
        })
      )
    ),
    SetBareConversation.toLayer(({ conversationId }) =>
      Effect.sync(() => {
        opts?.onSetConversation?.(conversationId)
      })
    ),
    SaveBareUserMessage.toLayer((args) =>
      Effect.sync(() => {
        opts?.spy?.savedUserMessages.push(args)
      })
    ),
    SaveBareAssistantTurn.toLayer((args) =>
      Effect.sync(() => {
        opts?.spy?.savedAssistantTurns.push({
          conversationId: args.conversationId,
          turnId: args.turnId,
          text: args.text,
          ending: args.ending,
          activityCount: args.activity.length
        })
      })
    ),
    SubmitBarePrompt.toLayer(({ attachments, conversationId, text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        opts?.spy?.submittedPayloads?.push({
          conversationId,
          text: text.trim(),
          attachments: attachments ? [...attachments] : []
        })
        return BareMsg.SubmitAck({
          accepted: text.trim().length > 0 || (attachments?.length ?? 0) > 0,
          ...(conversationId ? { conversationId } : {})
        })
      })
    ),
    InterruptBareTurn.toLayer(({ conversationId }) =>
      Effect.sync(() => {
        opts?.onInterrupt?.(conversationId ?? "")
      })
    ),
    PickBareCwd.toLayer(() =>
      Effect.sync(() => {
        opts?.onPickCwd?.()
      })
    ),
    ProcessBareImages.layer,
    SetBareCwd.toLayer(({ path }) =>
      Effect.sync(() => {
        opts?.onSetCwd?.(path)
      })
    ),
    CheckBareUpdate.toLayer(() =>
      Effect.sync(() => {
        opts?.onCheckUpdate?.()
      })
    ),
    ApplyBareUpdate.toLayer(() =>
      Effect.sync(() => {
        opts?.onApplyUpdate?.()
      })
    ),
    ScheduleBareStreamFlush.layer,
    ScheduleBareFadeSettle.layer
  )

const signInTestAccount = () => {
  dispatchBareWorkerEvent({
    kind: "auth",
    state: "signed_in",
    accountId: "wos_user_test",
    email: "alice@example.com",
    label: "Alice"
  })
}

describe("streamingMarkdown (paragraph-buffered delivery & block splitting)", () => {
  it("keeps code fences, nested list fences, and inline triple-backticks intact", () => {
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n```ts\nx()\n\n"), {
      ready: "Intro\n\n",
      rest: "```ts\nx()\n\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("```ts\nx()\n```\nrest"), {
      ready: "```ts\nx()\n```\n",
      rest: "rest"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("```a``` is inline.\n\n```\ncode\n\nmore\n"), {
      ready: "```a``` is inline.\n\n",
      rest: "```\ncode\n\nmore\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  y()"), {
      ready: "Intro\n\n",
      rest: "- ```ts\n  x()\n\n  y()"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  ```\nrest"), {
      ready: "Intro\n\n- ```ts\n  x()\n\n  ```\n",
      rest: "rest"
    })
  })

  it("holds section headings until body content reaches a boundary and splits tight lists", () => {
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n## Results\n\n"), {
      ready: "Intro\n\n",
      rest: "## Results\n\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("**Results**\n\nBody\n\nNext"), {
      ready: "**Results**\n\nBody\n\n",
      rest: "Next"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Steps:\n\n- one\n- tw"), {
      ready: "Steps:\n\n- one\n",
      rest: "- tw"
    })
  })

  it("scans incrementally across appended chunks", () => {
    const s1 = advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, "First\n\n```ts\nconst a = 1;\n")
    assert.strictEqual(readyAssistantBoundary(s1), "First\n\n".length)
    const s2 = advanceAssistantTextScan(s1, "First\n\n```ts\nconst a = 1;\n```\nNext")
    assert.strictEqual(readyAssistantBoundary(s2), "First\n\n```ts\nconst a = 1;\n```\n".length)
  })

  it("splits closed markdown blocks while falling back to whole document for spanning syntax", () => {
    assert.deepStrictEqual(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf"), [
      "a\n\n",
      "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
      "f"
    ])
    assert.deepStrictEqual(splitMarkdownBlocks("## Step 1: Install\n\nNext paragraph."), [
      "## Step 1: Install\n\n",
      "Next paragraph."
    ])
    assert.strictEqual(splitMarkdownBlocks("[ref]\n\n[ref]: /later"), null)
    assert.strictEqual(splitMarkdownBlocks("a[^x]\n\n[^x]: note"), null)
    assert.strictEqual(splitMarkdownBlocks("$$\na\n\nb\n$$"), null)
    assert.strictEqual(splitMarkdownBlocks("# Setup\n\n# Setup\n"), null)
  })
})

describe("BareConvexSyncClient (Convex account persistence)", () => {
  it("saves user & assistant turns via sync:applySync, refreshes expired tokens on 401, and maps history back", async () => {
    const calls: Array<{ readonly url: string; readonly auth: string; readonly body: Record<string, unknown> }> = []
    let tokenCount = 0
    const syncClient = new BareConvexSyncClient({
      getSyncToken: async (forceRefresh) => {
        tokenCount += 1
        return {
          token: forceRefresh ? "jwt_fresh" : "jwt_initial",
          expiresAtMs: Date.now() + 300_000,
          accountId: "wos_user_1",
          convexUrl: "https://convex.openagents.com"
        }
      },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        calls.push({ url: String(url), auth: headers["authorization"] ?? "", body })
        if (calls.length === 1) {
          return new Response(
            JSON.stringify({ status: "error", errorData: { _tag: "UnauthenticatedError" } }),
            { status: 401 }
          )
        }
        return new Response(JSON.stringify({ status: "success", value: { ok: true } }), {
          status: 200
        })
      }) as typeof fetch
    })

    const savedUser = await syncClient.saveUserMessage({
      conversationId: "conv-1",
      turnId: "turn-1",
      text: "Hello Convex",
      cwd: "/work/app",
      isFirstMessage: true,
      model: "psionic/inkling-2-mini",
      sourceDevice: "desktop-macos"
    })
    assert.strictEqual(savedUser, true)
    assert.strictEqual(tokenCount, 2)
    assert.strictEqual(calls.length, 2)
    assert.strictEqual(calls[0]!.auth, "Bearer jwt_initial")
    assert.strictEqual(calls[1]!.auth, "Bearer jwt_fresh")
    assert.strictEqual(calls[1]!.url, "https://convex.openagents.com/api/mutation")
    assert.strictEqual(calls[1]!.body["path"], "sync:applySync")
    const userArgs = calls[1]!.body["args"] as Record<string, unknown>
    assert.strictEqual(userArgs["operation"], "bare-u:conv-1:turn-1")
    assert.strictEqual(userArgs["title"], "Hello Convex")
    assert.strictEqual(userArgs["compute"], "local")
    assert.strictEqual(userArgs["model"], "psionic/inkling-2-mini")
    assert.strictEqual(userArgs["costMsat"], 0)

    const savedAssistant = await syncClient.saveAssistantTurn({
      conversationId: "conv-1",
      turnId: "turn-1",
      text: "Done!",
      activity: [
        { id: "a1", kind: "thought", text: "Checking...", running: false },
        { id: "a2", kind: "command", command: "ls", output: "README.md", exit: 0, running: false }
      ],
      errorText: "",
      ending: "finished",
      cwd: "/work/app",
      model: "psionic/inkling-2-mini",
      sourceDevice: "desktop-macos"
    })
    assert.strictEqual(savedAssistant, true)
    assert.strictEqual(calls.length, 3)
    const assistantArgs = calls[2]!.body["args"] as Record<string, unknown>
    assert.strictEqual(assistantArgs["operation"], "bare-a:conv-1:turn-1")
    assert.strictEqual(assistantArgs["model"], "psionic/inkling-2-mini")
    assert.strictEqual(assistantArgs["output"], "Done!")

    const hydrated = mapConvexEventsToBareMessages([
      { sequence: 1, turnId: "t1", kind: "user_message", text: "Hello Convex", createdMs: 100 },
      { sequence: 2, turnId: "t1", kind: "thinking_delta", text: "Checking...", createdMs: 101 },
      { sequence: 3, turnId: "t1", kind: "tool_call", toolId: "cmd1", toolName: "Bash", toolArgs: "ls", createdMs: 102 },
      { sequence: 4, turnId: "t1", kind: "tool_result", toolId: "cmd1", toolName: "Bash", text: "README.md", failed: false, createdMs: 103 },
      { sequence: 5, turnId: "t1", kind: "completed", text: "Done!", createdMs: 104 }
    ])
    assert.strictEqual(hydrated.length, 2)
    assert.strictEqual(hydrated[0]!.role, "user")
    assert.strictEqual(hydrated[0]!.text, "Hello Convex")
    assert.strictEqual(hydrated[1]!.role, "assistant")
    assert.strictEqual(hydrated[1]!.text, "Done!")
    assert.strictEqual(hydrated[1]!.activity.length, 2)
  })
})

describe("BareApp (WorkOS login gate, Convex persistence, Neon chat & tool calls)", () => {
  it.effect("enforces WorkOS login gate before any messages, completes email magic auth, hydrates Convex, and locks on logout", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const spy: BareTestSpy = {
        savedUserMessages: [],
        savedAssistantTurns: [],
        magicStarts: [],
        magicVerifies: [],
        oauthStarts: [],
        hydrateCalls: []
      }
      const testLayer = makeBareTestLayer(submitted, {
        spy,
        hydratedConversation: {
          conversationId: "conv-saved-1",
          messages: [
            {
              id: "convex-u-1",
              role: "user",
              text: "Previously saved question",
              rawText: "Previously saved question",
              activity: [],
              errorText: "",
              startedAtMs: 100,
              durationMs: null,
              streaming: false,
              fadeActive: false
            },
            {
              id: "convex-a-1",
              role: "assistant",
              text: "Previously saved answer",
              rawText: "Previously saved answer",
              activity: [],
              errorText: "",
              startedAtMs: 101,
              durationMs: null,
              streaming: false,
              fadeActive: false
            }
          ]
        }
      })

      const win = window as unknown as Record<string, unknown>
      const prevOverride = win["__oaDesktopPostMessage"]
      const posted: Array<unknown> = []
      resetBareNativeBridgeForTests()
      win["__oaDesktopPostMessage"] = (payload: unknown) => {
        posted.push(payload)
      }

      try {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          // Starts checking auth and immediately requests getAuth from the native host — chat composer MUST NOT exist.
          yield* play.expect(Locator.testId("bare-auth-checking")).toExist()
          yield* play.expect(Locator.testId("bare-input")).toBeAbsent()
          assert.ok(
            posted.some(
              (p) =>
                typeof p === "object" &&
                p !== null &&
                (p as Record<string, unknown>)["method"] === "getAuth"
            ),
            "BareApp must request getAuth from the native host on mount"
          )

          // Signed out -> renders WorkOS Login/Sign-up Gate, ignores any rogue worker events.
          dispatchBareWorkerEvent({ kind: "auth", state: "signed_out", accountId: "", email: "", label: "" })
          dispatchBareWorkerEvent({ kind: "reply", text: "Unauthed leak should never render" })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-login-gate")).toExist()
          yield* play.expect(Locator.testId("login-oauth-google")).toExist()
          yield* play.expect(Locator.testId("login-oauth-apple")).toExist()
          yield* play.expect(Locator.testId("bare-input")).toBeAbsent()
          yield* play.expect(Locator.text("Unauthed leak")).toBeAbsent()

          // Complete WorkOS Magic Auth (email -> 6-digit code)
          yield* play.type(Locator.testId("login-email-input"), "chris@openagents.com")
          yield* play.click(Locator.testId("login-submit-email"))
          assert.deepStrictEqual(spy.magicStarts, ["chris@openagents.com"])
          yield* play.expect(Locator.testId("login-code-input")).toExist()

          yield* play.type(Locator.testId("login-code-input"), "123456")
          yield* play.click(Locator.testId("login-submit-code"))
          assert.deepStrictEqual(spy.magicVerifies, [{ email: "chris@openagents.com", code: "123456" }])

          // Unlocks chat and hydrates saved Convex conversation for this account
          yield* play.expect(Locator.testId("bare-login-gate")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-input")).toExist()
          assert.deepStrictEqual(spy.hydrateCalls, ["wos_user_test"])
          yield* play.expect(Locator.text("Previously saved question")).toExist()
          yield* play.expect(Locator.text("Previously saved answer")).toExist()

          // Logout immediately wipes messages and re-locks to the WorkOS Login Gate
          dispatchBareWorkerEvent({ kind: "auth", state: "signed_out", accountId: "", email: "", label: "" })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-login-gate")).toExist()
          yield* play.expect(Locator.testId("bare-input")).toBeAbsent()
          yield* play.expect(Locator.text("Previously saved question")).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      } finally {
        resetBareNativeBridgeForTests()
        if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
        else win["__oaDesktopPostMessage"] = prevOverride
      }
    })
  )

  it.effect("streams Neon thoughts, tool calls with expandable output, file reads, replies, and saves turns to Convex", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const spy: BareTestSpy = {
        savedUserMessages: [],
        savedAssistantTurns: [],
        magicStarts: [],
        magicVerifies: [],
        oauthStarts: [],
        hydrateCalls: []
      }
      const testLayer = makeBareTestLayer(submitted, { spy })

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BareApp, {})
        signInTestAccount()
        yield* TestHost.settle

        yield* play.expect(Locator.testId("bare-input")).toExist()
        yield* play.expect(Locator.testId("bare-input")).toHaveAttribute(
          "placeholder",
          "Message OpenAgents"
        )
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")

        // Type prompt and submit
        yield* play.type(Locator.testId("bare-input"), "Check git status")
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", false)
        yield* play.click(Locator.testId("bare-submit"))

        assert.deepStrictEqual(submitted, ["Check git status"])
        assert.strictEqual(spy.savedUserMessages.length, 1)
        assert.strictEqual(spy.savedUserMessages[0]!.text, "Check git status")
        assert.strictEqual(spy.savedUserMessages[0]!.isFirstMessage, true)

        yield* play.expect(Locator.testId("bare-input")).toHaveValue("")
        yield* play.expect(Locator.text("Check git status")).toExist()
        yield* play.expect(Locator.testId("bare-stop")).toExist()

        // Stream thought, running tool call, completed tool output, file view, and final reply
        dispatchBareWorkerEvent({ kind: "thought", text: "Checking repository status." }, 1000)
        yield* play.expect(Locator.testId("ai-activity-group")).toExist()
        yield* play.expect(Locator.text("Checking repository status.")).toExist()
        yield* play.expect(Locator.testId("working-row")).toExist()

        dispatchBareWorkerEvent({ kind: "ask", command: "git status --short", ticket: 1 }, 1010)
        yield* play.expect(Locator.text("Running")).toExist()
        yield* play.expect(Locator.text("git status --short")).toExist()

        dispatchBareWorkerEvent(
          {
            kind: "command",
            command: "git status --short",
            exit: 0,
            timed_out: false,
            output: "M apps/desktop/main.swift"
          },
          2200
        )
        yield* play.expect(Locator.text("Ran")).toExist()

        // Click the Desktop activity tool row trigger to expand its output
        yield* play.click(Locator.text("git status --short"))
        yield* play.expect(Locator.text("M apps/desktop/main.swift")).toExist()

        dispatchBareWorkerEvent({ kind: "view", path: "apps/desktop/core.coax", found: true }, 2300)
        yield* play.expect(Locator.text("core.coax")).toExist()

        dispatchBareWorkerEvent({ kind: "reply", text: "One modified file: `main.swift`." }, 2400)
        dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 4000)

        yield* play.expect(Locator.text("One modified file:")).toExist()
        yield* play.expect(Locator.testId("bare-submit")).toExist()
        yield* play.expect(Locator.testId("working-row")).toBeAbsent()
        yield* play.expect(Locator.testId("ai-activity-summary")).toHaveText(
          "Worked for 3s · ran 1 command · read 1 file"
        )

        // Completed assistant turn + activity is persisted to Convex with matching conversationId/turnId
        assert.strictEqual(spy.savedAssistantTurns.length, 1)
        assert.strictEqual(
          spy.savedAssistantTurns[0]!.conversationId,
          spy.savedUserMessages[0]!.conversationId
        )
        assert.strictEqual(spy.savedAssistantTurns[0]!.turnId, spy.savedUserMessages[0]!.turnId)
        assert.strictEqual(spy.savedAssistantTurns[0]!.text, "One modified file: `main.swift`.")
        assert.strictEqual(spy.savedAssistantTurns[0]!.activityCount, 3)

        const streamingReply = Locator.inside(
          Locator.testId("bare-reply"),
          Locator.attr("data-streaming", "")
        )
        yield* play.expect(streamingReply).toExist()

        yield* TestClock.adjust(`${STREAM_FADE_SETTLE_MS} millis`)
        yield* TestHost.settle
        yield* play.expect(streamingReply).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    })
  )

  it.effect(
    "buffers partial paragraphs, paces at 400ms, preserves existing block nodes, and idle-flushes at 800ms",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          signInTestAccount()
          yield* TestHost.settle

          yield* play.type(Locator.testId("bare-input"), "Explain streaming")
          yield* play.click(Locator.testId("bare-submit"))

          const streamingReply = Locator.inside(
            Locator.testId("bare-reply"),
            Locator.attr("data-streaming", "")
          )
          const replyParagraphs = Locator.inside(Locator.testId("bare-reply"), Locator.tag("p"))

          dispatchBareWorkerEvent({ kind: "reply", text: "First paragraph" }, 0)
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-reply")).toBeAbsent()

          dispatchBareWorkerEvent({ kind: "reply", text: " done.\n\nSecond paragraph" }, 50)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toExist()
          const paragraphsAfterFirst = play.root.all(replyParagraphs)
          assert.strictEqual(paragraphsAfterFirst.length, 1)
          const firstParagraphNode = paragraphsAfterFirst[0]!
          assert.strictEqual(Locator.textOf(firstParagraphNode), "First paragraph done.")

          dispatchBareWorkerEvent(
            { kind: "reply", text: " finished.\n\nThird partial" },
            50 + ASSISTANT_DELIVERY_THROTTLE_MS - 100
          )
          yield* TestHost.settle
          assert.strictEqual(play.root.all(replyParagraphs).length, 1)

          dispatchBareWorkerEvent(
            { kind: "reply", text: " still typing" },
            50 + ASSISTANT_DELIVERY_THROTTLE_MS
          )
          yield* TestHost.settle
          const paragraphsAfterSecond = play.root.all(replyParagraphs)
          assert.strictEqual(paragraphsAfterSecond.length, 2)
          assert.strictEqual(paragraphsAfterSecond[0], firstParagraphNode)
          assert.strictEqual(
            Locator.textOf(paragraphsAfterSecond[1]!),
            "Second paragraph finished."
          )

          yield* TestClock.adjust(`${ASSISTANT_IDLE_FLUSH_MS} millis`)
          yield* TestHost.settle
          assert.strictEqual(play.root.all(replyParagraphs).length, 2)
          yield* TestClock.adjust(`${50 + ASSISTANT_DELIVERY_THROTTLE_MS} millis`)
          yield* TestHost.settle
          const paragraphsAfterIdle = play.root.all(replyParagraphs)
          assert.strictEqual(paragraphsAfterIdle.length, 3)
          assert.strictEqual(paragraphsAfterIdle[0], firstParagraphNode)
          assert.strictEqual(Locator.textOf(paragraphsAfterIdle[2]!), "Third partial still typing")

          dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 2000)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toExist()
          yield* TestClock.adjust(`${STREAM_FADE_SETTLE_MS} millis`)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it("formats POSIX and Windows working directory labels and paths cleanly", () => {
    assert.strictEqual(formatWorkingDirLabel(""), "Choose folder")
    assert.strictEqual(formatWorkingDirLabel("/"), "/")
    assert.strictEqual(formatWorkingDirLabel("/Users/alice"), "~")
    assert.strictEqual(formatWorkingDirLabel("/home/alice"), "~")
    assert.strictEqual(formatWorkingDirLabel("/Users/alice/work/openagents"), "openagents")
    assert.strictEqual(formatWorkingDirLabel("/Users/alice/work/openagents/"), "openagents")
    assert.strictEqual(formatWorkingDirPath("/Users/alice"), "~")
    assert.strictEqual(formatWorkingDirPath("/home/alice/openagents"), "~/openagents")
    assert.strictEqual(formatWorkingDirPath("/Users/alice/work/openagents"), "~/work/openagents")
    assert.strictEqual(formatWorkingDirPath("/tmp/sandbox"), "/tmp/sandbox")
    assert.strictEqual(formatWorkingDirLabel("C:\\Users\\alice"), "~")
    assert.strictEqual(formatWorkingDirLabel("C:\\Users\\alice\\work\\openagents\\"), "openagents")
    assert.strictEqual(formatWorkingDirLabel("c:\\"), "C:\\")
    assert.strictEqual(formatWorkingDirPath("C:\\Users\\alice"), "~")
    assert.strictEqual(formatWorkingDirPath("C:\\Users\\alice\\work\\openagents"), "~/work/openagents")
    assert.strictEqual(formatWorkingDirPath("D:\\repos\\app"), "D:\\repos\\app")
  })

  it("bridges native messages across WebKit (macOS/Linux) and WebView2 (Windows)", () => {
    const win = window as unknown as Record<string, unknown>
    const prevWebkit = win["webkit"]
    const prevChrome = win["chrome"]
    const prevOverride = win["__oaDesktopPostMessage"]
    try {
      delete win["webkit"]
      delete win["chrome"]
      delete win["__oaDesktopPostMessage"]
      assert.strictEqual(postNativeMessage({ method: "getCwd" }), false)

      const wv2Sent: Array<unknown> = []
      win["chrome"] = { webview: { postMessage: (p: unknown) => wv2Sent.push(p) } }
      assert.strictEqual(postNativeMessage({ method: "getCwd" }), true)
      assert.deepStrictEqual(wv2Sent, [{ method: "getCwd" }])

      const wkSent: Array<unknown> = []
      win["webkit"] = { messageHandlers: { oaDesktop: { postMessage: (p: unknown) => wkSent.push(p) } } }
      assert.strictEqual(postNativeMessage({ method: "pickCwd" }), true)
      assert.deepStrictEqual(wkSent, [{ method: "pickCwd" }])
    } finally {
      if (prevWebkit === undefined) delete win["webkit"]
      else win["webkit"] = prevWebkit
      if (prevChrome === undefined) delete win["chrome"]
      else win["chrome"] = prevChrome
      if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
      else win["__oaDesktopPostMessage"] = prevOverride
    }
  })

  it.effect(
    "renders selectable working directory below the composer, switches recent dirs, and opens native folder picker",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const pickedCwdCalls: Array<string> = []
        let browseCount = 0
        const testLayer = makeBareTestLayer(submitted, {
          onPickCwd: () => {
            browseCount += 1
          },
          onSetCwd: (path) => {
            pickedCwdCalls.push(path)
          }
        })

        yield* Effect.gen(function* () {
          resetBareNativeBridgeForTests()
          const play = yield* HtmlPlay.make(BareApp, {})
          signInTestAccount()
          yield* TestHost.settle

          yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("Choose folder")

          dispatchBareWorkerEvent({
            kind: "cwd",
            cwd: "/Users/alice/work/openagents",
            recentCwds: ["/Users/alice/work/openagents", "/Users/alice/work/other-app"]
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("openagents")

          yield* play.click(Locator.testId("bare-cwd-trigger"))
          yield* play.expect(Locator.testId("working-dir-popup")).toExist()
          yield* play.click(Locator.text("other-app", { exact: true }))
          assert.deepStrictEqual(pickedCwdCalls, ["/Users/alice/work/other-app"])
          yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("other-app")

          yield* play.click(Locator.testId("bare-cwd-trigger"))
          yield* play.click(Locator.testId("working-dir-browse"))
          assert.strictEqual(browseCount, 1)
          resetBareNativeBridgeForTests()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "hydrates saved working directory synchronously from document-start bootstrap without flashing empty state",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)
        try {
          resetBareNativeBridgeForTests()
          win["__oaBareInitialCwd"] = {
            kind: "cwd",
            cwd: "/home/alice/repos/openagents",
            recentCwds: ["/home/alice/repos/openagents", "/home/alice/repos/sidecar"]
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("openagents")
            yield* play.click(Locator.testId("bare-cwd-trigger"))
            yield* play.expect(Locator.text("sidecar", { exact: true })).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "replays pre-mount native cwd events and receives synchronous getCwd replies after subscribing",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)
        try {
          resetBareNativeBridgeForTests()
          dispatchBareWorkerEvent({
            kind: "cwd",
            cwd: "/Users/alice/work/persisted-early",
            recentCwds: ["/Users/alice/work/persisted-early"]
          })
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("persisted-early")
          }).pipe(Effect.provide(testLayer))

          resetBareNativeBridgeForTests()
          const posted: Array<unknown> = []
          win["__oaDesktopPostMessage"] = (payload: unknown) => {
            posted.push(payload)
            if (
              typeof payload === "object" &&
              payload !== null &&
              (payload as Record<string, unknown>)["method"] === "getCwd"
            ) {
              dispatchBareWorkerEvent({
                kind: "cwd",
                cwd: "C:\\Users\\alice\\work\\win-project",
                recentCwds: ["C:\\Users\\alice\\work\\win-project"]
              })
            }
          }
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle
            assert.ok(
              posted.some(
                (p) =>
                  typeof p === "object" &&
                  p !== null &&
                  (p as Record<string, unknown>)["method"] === "getCwd"
              )
            )
            yield* play.expect(Locator.testId("bare-cwd-trigger")).toHaveText("win-project")
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "replays pre-mount auth events and never hangs on checking when no native bridge exists",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)
        try {
          // 1) Without a native bridge, mount immediately locks to the WorkOS login gate instead of spinning.
          delete win["__oaDesktopPostMessage"]
          resetBareNativeBridgeForTests()
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-auth-checking")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-login-gate")).toExist()
          }).pipe(Effect.provide(testLayer))

          // 2) Pre-mount auth event (e.g. native pushed signed_out before Effect mounted) replays immediately.
          resetBareNativeBridgeForTests()
          win["__oaDesktopPostMessage"] = () => {}
          dispatchBareWorkerEvent({
            kind: "auth",
            state: "signed_out",
            accountId: "",
            email: "",
            label: ""
          })
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-auth-checking")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-login-gate")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "disables email Continue without showing 'Sending code…' while Google OAuth is pending",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const pendingOAuthLayer = Layer.mergeAll(
          TestHost.layer(),
          StartBareMagicAuth.toLayer(() => Effect.never),
          VerifyBareMagicAuth.toLayer(() => Effect.never),
          StartBareOAuth.toLayer(() => Effect.never),
          HydrateBareConvex.toLayer(({ accountId }) =>
            Effect.succeed(
              BareMsg.ConvexHydrated({
                result: { accountId, conversationId: "", conversations: [], messages: [] }
              })
            )
          ),
          LoadBareConversation.toLayer(({ accountId, conversationId, gen }) =>
            Effect.succeed(
              BareMsg.ConversationLoaded({
                result: { accountId, conversationId, gen, ok: true, messages: [] }
              })
            )
          ),
          SetBareConversation.toLayer(() => Effect.void),
          SaveBareUserMessage.toLayer(() => Effect.void),
          SaveBareAssistantTurn.toLayer(() => Effect.void),
          SubmitBarePrompt.toLayer(({ text }) => {
            submitted.push(text)
            return Effect.succeed(BareMsg.SubmitAck({ accepted: true }))
          }),
          InterruptBareTurn.toLayer(() => Effect.void),
          PickBareCwd.toLayer(() => Effect.void),
          ProcessBareImages.layer,
          SetBareCwd.toLayer(() => Effect.void),
          CheckBareUpdate.toLayer(() => Effect.void),
          ApplyBareUpdate.toLayer(() => Effect.void),
          ScheduleBareStreamFlush.layer,
          ScheduleBareFadeSettle.layer
        )
        resetBareNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-login-gate")).toExist()
            yield* play.click(Locator.testId("login-oauth-google"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("login-submit-email")).toBeDisabled()
            yield* play.expect(Locator.testId("login-oauth-google")).toBeDisabled()
            yield* play.expect(Locator.testId("login-oauth-apple")).toBeDisabled()
            yield* play.expect(Locator.testId("login-submit-email")).toHaveText("Continue")
            yield* play.expect(Locator.text("Sending code…")).toBeAbsent()
          }).pipe(Effect.provide(pendingOAuthLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it("normalizes and sorts Convex conversations strictly chronologically descending", () => {
    const normalized = normalizeConvexConversations([
      { externalId: "conv-old", title: "Older chat", workspace: "/work/a", lastEventSeq: 4, updatedMs: 1_760_000_001_000 },
      { externalId: "conv-empty", title: "Empty", lastEventSeq: 0, updatedMs: 1_760_000_009_000 },
      { externalId: "conv-archived", title: "Archived", lastEventSeq: 3, archived: true, updatedMs: 1_760_000_008_000 },
      { externalId: "conv-side", title: "Side", lastEventSeq: 3, isSideChat: true, updatedMs: 1_760_000_007_000 },
      { externalId: "conv-newest", title: "Newest chat", workspace: "/work/openagents", lastEventSeq: 6, updatedMs: 1_760_000_005_000 },
      { externalId: "conv-mid", title: "Middle chat", workspace: "/work/b", lastEventSeq: 2, updatedMs: 1_760_000_003_000 }
    ])
    assert.deepStrictEqual(
      normalized.map((c) => c.id),
      ["conv-newest", "conv-mid", "conv-old"]
    )
    assert.strictEqual(normalized[0]!.title, "Newest chat")
    assert.strictEqual(normalized[0]!.workspace, "/work/openagents")
  })

  it.effect(
    "renders chronological Convex sidebar chats, rehydrates clicked chat, starts new chat, and toggles sidebar",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const switchedConversations: Array<string> = []
        const now = Date.now()
        const testLayer = makeBareTestLayer(submitted, {
          onSetConversation: (id) => switchedConversations.push(id),
          hydratedConversation: {
            conversationId: "conv-2",
            conversations: [
              // Deliberately unsorted input to verify BareApp enforces strict chronological ordering
              {
                id: "conv-1",
                title: "Earlier architecture thread",
                workspace: "/Users/alice/work/openagents",
                sourceDevice: "desktop-macos",
                updatedMs: now - 3_600_000
              },
              {
                id: "conv-2",
                title: "Latest debugging session",
                workspace: "/Users/alice/work/openagents",
                sourceDevice: "desktop-linux",
                updatedMs: now - 60_000
              }
            ],
            messages: [
              {
                id: "c2-u1",
                role: "user",
                text: "Debug latest issue",
                rawText: "Debug latest issue",
                activity: [],
                errorText: "",
                startedAtMs: now - 60_000,
                durationMs: null,
                streaming: false,
                fadeActive: false
              },
              {
                id: "c2-a1",
                role: "assistant",
                text: "Latest answer hydrated",
                rawText: "Latest answer hydrated",
                activity: [],
                errorText: "",
                startedAtMs: now - 59_000,
                durationMs: null,
                streaming: false,
                fadeActive: false
              }
            ]
          },
          conversationsById: {
            "conv-1": [
              {
                id: "c1-u1",
                role: "user",
                text: "Explain the architecture",
                rawText: "Explain the architecture",
                activity: [],
                errorText: "",
                startedAtMs: now - 3_600_000,
                durationMs: null,
                streaming: false,
                fadeActive: false
              },
              {
                id: "c1-a1",
                role: "assistant",
                text: "Rehydrated earlier architecture reply",
                rawText: "Rehydrated earlier architecture reply",
                activity: [
                  { id: "c1-t1", kind: "thought", text: "Reviewing modules", running: false }
                ],
                errorText: "",
                startedAtMs: now - 3_599_000,
                durationMs: null,
                streaming: false,
                fadeActive: false
              }
            ]
          }
        })

        resetBareNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Sidebar renders with both Convex conversations in chronological order (newest first).
            yield* play.expect(Locator.testId("bare-sidebar")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-2")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-1")).toExist()
            yield* play.expect(Locator.text("Latest answer hydrated")).toExist()

            // Click earlier chat -> switches native conversation and rehydrates its Convex messages.
            yield* play.click(Locator.testId("bare-sidebar-conv-conv-1-hit"))
            yield* TestHost.settle
            assert.deepStrictEqual(switchedConversations, ["conv-1"])
            yield* play.expect(Locator.text("Explain the architecture")).toExist()
            yield* play.expect(Locator.text("Rehydrated earlier architecture reply")).toExist()
            yield* play.expect(Locator.text("Latest answer hydrated")).toBeAbsent()

            // Click New chat -> clears thread and resets native conversation session.
            yield* play.click(Locator.testId("bare-new-chat"))
            yield* TestHost.settle
            assert.deepStrictEqual(switchedConversations, ["conv-1", ""])
            yield* play.expect(Locator.text("Rehydrated earlier architecture reply")).toBeAbsent()

            // Toggle sidebar closed and open cleanly using the fixed top-bar toggle button.
            yield* play.expect(Locator.testId("bare-header")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-toggle")).toExist()
            yield* play.click(Locator.testId("bare-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-sidebar")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-header")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-toggle")).toExist()

            yield* play.click(Locator.testId("bare-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-sidebar")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "attaches images via file picker/paste/drop, validates errors, sends with/without caption, opens lightbox, and clears on new chat",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const spy: BareTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeBareTestLayer(submitted, { spy })
        // 1x1 transparent PNG bytes
        const tinyPngBytes = Uint8Array.from([
          137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8,
          6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 255, 255,
          63, 0, 5, 254, 2, 254, 167, 53, 129, 132, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130
        ])

        resetBareNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Attach button & file input exist in the composer.
            yield* play.expect(Locator.testId("bare-attach-image-btn")).toExist()
            yield* play.expect(Locator.testId("bare-attach-image-input")).toExist()
            const fileInput = Locator.testId("bare-attach-image-input")

            // Unsupported file via file picker shows clear dismissible error.
            const badFile = new File(["hello"], "notes.txt", { type: "text/plain" })
            yield* play.change(fileInput, { files: [badFile] })
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-attachment-error")).toExist()
            yield* play.click(HtmlLocator.role("button", { name: "Dismiss attachment error" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-attachment-error")).toBeAbsent()

            // Stage a valid PNG image -> thumbnail strip appears and enables captionless submit.
            const png1 = new File([tinyPngBytes], "screenshot.png", { type: "image/png" })
            yield* play.change(fileInput, { files: [png1] })
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-composer-attachments")).toExist()
            yield* play.expect(Locator.testId("bare-composer-thumb")).toExist()

            // Submit with empty draft (captionless image send).
            yield* play.click(Locator.testId("bare-submit"))
            yield* TestHost.settle
            assert.strictEqual(spy.submittedPayloads?.length, 1)
            assert.strictEqual(spy.submittedPayloads?.[0]?.text, defaultImagePrompt(1))
            assert.strictEqual(spy.submittedPayloads?.[0]?.attachments.length, 1)
            assert.strictEqual(spy.submittedPayloads?.[0]?.attachments[0]?.mimeType, "image/png")
            assert.strictEqual(spy.savedUserMessages.length, 1)
            assert.strictEqual(spy.savedUserMessages[0]?.attachments?.length, 1)

            // Staged strip clears after submit, and user bubble renders attachment gallery.
            yield* play.expect(Locator.testId("bare-composer-attachments")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-user-msg")).toExist()
            yield* play.expect(HtmlLocator.role("button", { name: "View screenshot.png" })).toExist()

            // Clicking the message attachment thumbnail opens the full-screen lightbox.
            yield* play.click(HtmlLocator.role("button", { name: "View screenshot.png" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("attachment-lightbox")).toExist()
            yield* play.click(HtmlLocator.role("button", { name: "Close preview" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("attachment-lightbox")).toBeAbsent()

            // Finish turn, then stage another image via clipboard paste and verify removing it works.
            dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "Looks good!" })
            yield* TestHost.settle

            const png2 = new File([tinyPngBytes], "pasted.png", { type: "image/png" })
            const pasteEvt = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent
            Object.defineProperty(pasteEvt, "clipboardData", {
              value: {
                items: [{ kind: "file", type: "image/png", getAsFile: () => png2 }],
                files: [png2]
              }
            })
            window.dispatchEvent(pasteEvt)
            assert.strictEqual(pasteEvt.defaultPrevented, true)
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-composer-thumb")).toExist()
            yield* play.click(Locator.testId("bare-composer-thumb-remove"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-composer-thumb")).toBeAbsent()

            // Stage another image via drag-and-drop, then click New chat -> staged images are cleared.
            const png3 = new File([tinyPngBytes], "dropped.png", { type: "image/png" })
            const dropEvt = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent
            Object.defineProperty(dropEvt, "dataTransfer", {
              value: { types: ["Files"], files: [png3] }
            })
            window.dispatchEvent(dropEvt)
            assert.strictEqual(dropEvt.defaultPrevented, true)
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-composer-thumb")).toExist()
            yield* play.click(Locator.testId("bare-new-chat"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-composer-attachments")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it("persists and rehydrates user image attachments via Convex __oa_attachments without leaking into assistant activity", async () => {
    const sampleAtt: ImageAttachment = {
      id: "att_1",
      name: "diagram.png",
      mimeType: "image/png",
      data: "iVBORw0KGgo=",
      previewData: "abc123",
      width: 320,
      height: 240,
      sizeBytes: 1200
    }

    // Verify mapConvexEventsToBareMessages attaches decoded __oa_attachments to the user message
    // and excludes it from the assistant activity items.
    const persisted = buildPersistedAttachments([sampleAtt])
    const reconstructed = mapConvexEventsToBareMessages([
      {
        sequence: 1,
        turnId: "turn-img-1",
        kind: "user_message",
        text: "What is in this diagram?",
        createdMs: 1000
      },
      {
        sequence: 2,
        turnId: "turn-img-1",
        kind: "tool_call",
        toolId: "att-turn-img-1",
        toolName: ATTACHMENTS_TOOL_NAME,
        toolArgs: encodeAttachmentsToolArgs(persisted),
        createdMs: 1001
      },
      {
        sequence: 3,
        turnId: "turn-img-1",
        kind: "tool_result",
        toolId: "att-turn-img-1",
        text: "ok",
        createdMs: 1002
      },
      {
        sequence: 4,
        turnId: "turn-img-1",
        kind: "completed",
        text: "It is a system diagram.",
        createdMs: 1010
      }
    ])

    assert.strictEqual(reconstructed.length, 2)
    assert.strictEqual(reconstructed[0]?.role, "user")
    assert.strictEqual(reconstructed[0]?.attachments?.length, 1)
    assert.strictEqual(reconstructed[0]?.attachments?.[0]?.name, "diagram.png")
    assert.strictEqual(reconstructed[0]?.attachments?.[0]?.data, "abc123")
    assert.strictEqual(reconstructed[0]?.attachments?.[0]?.mimeType, "image/jpeg")
    assert.strictEqual(reconstructed[1]?.role, "assistant")
    assert.strictEqual(reconstructed[1]?.activity.length, 0)
    assert.strictEqual(reconstructed[1]?.text, "It is a system diagram.")

    // Verify saveUserMessage persists both user_message and __oa_attachments tool_call for captionless turns.
    const postedBodies: Array<Record<string, unknown>> = []
    const client = new BareConvexSyncClient({
      getSyncToken: async () => ({
        token: "tok_test",
        expiresAtMs: Date.now() + 60_000,
        accountId: "wos_user_test",
        convexUrl: "https://convex.example.test"
      }),
      fetchImpl: async (_url, init) => {
        postedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        return new Response(JSON.stringify({ status: "success", value: { ok: true } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
    })
    const ok = await client.saveUserMessage({
      conversationId: "conv-img",
      turnId: "turn-img-2",
      text: "",
      attachments: [sampleAtt],
      cwd: "/tmp",
      isFirstMessage: true
    })
    assert.strictEqual(ok, true)
    assert.strictEqual(postedBodies.length, 1)
    const args = postedBodies[0]?.["args"] as Record<string, unknown>
    const events = args["events"] as Array<Record<string, unknown>>
    assert.strictEqual(events.length, 2)
    assert.strictEqual(events[0]?.["kind"], "user_message")
    assert.strictEqual(events[0]?.["text"], defaultImagePrompt(1))
    assert.strictEqual(events[1]?.["kind"], "tool_call")
    assert.strictEqual(events[1]?.["toolName"], ATTACHMENTS_TOOL_NAME)
  })

  it.effect(
    "live-syncs remote assistant progress, final answers, new sidebar chats, and active-row refresh without clobbering local turns",
    () =>
      Effect.gen(function* () {
        resetBareNativeBridgeForTests()
        try {
          const submitted: Array<string> = []
          const setConversations: Array<string> = []
          let loadCount = 0
          const initialUserOnly: ReadonlyArray<BareMessage> = [
            {
              id: "convex-u-turn4",
              role: "user",
              text: "add ctrl+n new chat",
              rawText: "add ctrl+n new chat",
              activity: [],
              errorText: "",
              startedAtMs: 1_796_012_338_425,
              durationMs: null,
              streaming: false,
              fadeActive: false
            }
          ]
          const refreshedWithAnswer: ReadonlyArray<BareMessage> = [
            ...initialUserOnly,
            {
              id: "convex-a-turn4",
              role: "assistant",
              text: "Added Ctrl+N / Cmd+N New Chat support.",
              rawText: "Added Ctrl+N / Cmd+N New Chat support.",
              activity: [],
              errorText: "",
              startedAtMs: 1_796_012_810_047,
              durationMs: null,
              streaming: false,
              fadeActive: false
            }
          ]

          const baseLayer = makeBareTestLayer(submitted, {
            onSetConversation: (id) => setConversations.push(id),
            hydratedConversation: {
              conversationId: "conv-linux-1",
              conversations: [
                {
                  id: "conv-linux-1",
                  title: "Who are you",
                  workspace: "/home/user/openagents",
                  sourceDevice: "desktop-linux",
                  updatedMs: 1_796_012_338_425
                }
              ],
              messages: initialUserOnly
            }
          })
          const testLayer = Layer.merge(
            baseLayer,
            LoadBareConversation.toLayer(({ accountId, conversationId, gen }) =>
              Effect.sync(() => {
                loadCount += 1
                return BareMsg.ConversationLoaded({
                  result: {
                    accountId,
                    conversationId,
                    gen,
                    ok: true,
                    lastEventSeq: 301,
                    messages: refreshedWithAnswer
                  }
                })
              })
            )
          )

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_sync",
              email: "chris@openagents.com",
              label: "Chris"
            })
            yield* TestHost.settle

            // Initially Mac only sees the user's question from Linux (no answer yet).
            yield* play.expect(Locator.testId("bare-user-msg")).toExist()
            yield* play.expect(Locator.testId("bare-reply")).toBeAbsent()

            // 1. While Linux is running, a live Convex snapshot pushes remote streaming progress.
            dispatchBareLiveSnapshot({
              accountId: "wos_user_sync",
              conversationId: "conv-linux-1",
              lastEventSeq: 12,
              updatedMs: 1_796_012_500_000,
              remoteStreaming: true,
              messages: [
                ...initialUserOnly,
                {
                  id: "convex-a-turn4",
                  role: "assistant",
                  text: "Wiring Ctrl+N...",
                  rawText: "Wiring Ctrl+N...",
                  activity: [
                    {
                      id: "cx-stream-thought-turn4",
                      kind: "thought",
                      text: "Inspecting BareApp.ts",
                      running: false
                    }
                  ],
                  errorText: "",
                  startedAtMs: 1_796_012_400_000,
                  durationMs: null,
                  streaming: true,
                  fadeActive: false
                }
              ]
            })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-reply")).toExist()

            // 2. Linux finishes and Convex pushes the completed final answer + updated sidebar list.
            dispatchBareLiveSnapshot({
              accountId: "wos_user_sync",
              conversationId: "conv-linux-1",
              lastEventSeq: 301,
              updatedMs: 1_796_012_810_047,
              remoteStreaming: false,
              messages: refreshedWithAnswer
            })
            const freshNowMs = Date.now()
            dispatchBareLiveConversations("wos_user_sync", [
              {
                id: "conv-linux-new",
                title: "Fresh Linux chat",
                workspace: "/home/user/openagents",
                sourceDevice: "desktop-linux",
                updatedMs: freshNowMs
              },
              {
                id: "conv-linux-1",
                title: "Who are you",
                workspace: "/home/user/openagents",
                sourceDevice: "desktop-linux",
                updatedMs: freshNowMs - 10_000
              }
            ])
            yield* TestHost.settle

            yield* play.expect(Locator.text("Added Ctrl+N / Cmd+N New Chat support.")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-linux-new")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-linux-1")).toExist()
            yield* play.expect(Locator.text("Fresh Linux chat")).toExist()

            // 3. Stale lower-sequence snapshot must NEVER overwrite the newer final answer.
            dispatchBareLiveSnapshot({
              accountId: "wos_user_sync",
              conversationId: "conv-linux-1",
              lastEventSeq: 7,
              updatedMs: 1_796_012_338_425,
              remoteStreaming: false,
              messages: initialUserOnly
            })
            yield* TestHost.settle
            yield* play.expect(Locator.text("Added Ctrl+N / Cmd+N New Chat support.")).toExist()

            // 4. Clicking the ALREADY-selected conversation refreshes in place without resetting worker.
            const prevSetCount = setConversations.length
            yield* play.click(Locator.testId("bare-sidebar-conv-conv-linux-1-hit"))
            yield* TestHost.settle
            assert.strictEqual(loadCount, 1)
            assert.strictEqual(setConversations.length, prevSetCount)

            // 5. While Mac runs a local turn and right after it finishes, shorter/stale remote snapshots
            //    must NOT erase the locally-completed turn.
            yield* play.type(Locator.testId("bare-input"), "Follow-up from Mac")
            yield* play.click(Locator.testId("bare-submit"))
            yield* TestHost.settle
            dispatchBareWorkerEvent({ kind: "reply", text: "Local Mac answer." })
            dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "Local Mac answer." })
            yield* TestHost.settle

            dispatchBareLiveSnapshot({
              accountId: "wos_user_sync",
              conversationId: "conv-linux-1",
              lastEventSeq: 302,
              updatedMs: 1_796_012_950_000,
              remoteStreaming: true,
              messages: [
                ...refreshedWithAnswer,
                {
                  id: "convex-u-local",
                  role: "user",
                  text: "Follow-up from Mac",
                  rawText: "Follow-up from Mac",
                  activity: [],
                  errorText: "",
                  startedAtMs: 1_796_012_940_000,
                  durationMs: null,
                  streaming: false,
                  fadeActive: false
                },
                {
                  id: "convex-a-local",
                  role: "assistant",
                  text: "",
                  rawText: "",
                  activity: [],
                  errorText: "",
                  startedAtMs: 1_796_012_940_000,
                  durationMs: null,
                  streaming: true,
                  fadeActive: false
                }
              ]
            })
            yield* TestHost.settle
            yield* play.expect(Locator.text("Local Mac answer.")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it("folds live streamDeltas in mapConvexSnapshotToBareMessages and budgets large assistant turns", () => {
    const nowMs = 1_796_012_600_000
    const liveSnap = mapConvexSnapshotToBareMessages(
      {
        conversation: {
          externalId: "conv-1",
          lastEventSeq: 3,
          updatedMs: nowMs - 2_000
        },
        events: [
          { sequence: 1, turnId: "t1", kind: "user_message", text: "hello", createdMs: nowMs - 5_000 }
        ],
        latestTurn: {
          turnId: "t1",
          state: 1,
          createdMs: nowMs - 5_000,
          updatedMs: nowMs - 2_000
        },
        streamDeltas: [
          { turnId: "t1", deltaSeq: 1, kind: "thinking_delta", text: "Checking repo", createdMs: nowMs - 3_000 },
          { turnId: "t1", deltaSeq: 2, kind: "text_delta", text: "Working on it", createdMs: nowMs - 1_000 }
        ]
      },
      { nowMs }
    )
    assert.strictEqual(liveSnap.remoteStreaming, true)
    assert.strictEqual(liveSnap.messages.length, 2)
    assert.strictEqual(liveSnap.messages[1]?.streaming, true)
    assert.strictEqual(liveSnap.messages[1]?.text, "Working on it")
    assert.strictEqual(liveSnap.messages[1]?.activity[0]?.kind, "thought")
    assert.strictEqual(liveSnap.messages[1]?.activity[0]?.text, "Checking repo")

    // Huge turn with 60 large command outputs stays strictly under the payload budget and preserves the final answer.
    const hugeActivity = Array.from({ length: 60 }, (_, idx) => ({
      id: `cmd-${idx}`,
      kind: "command" as const,
      command: `run-step-${idx}`,
      output: "x".repeat(40_000),
      exit: 0,
      running: false
    }))
    const events = buildAssistantTurnSyncEvents({
      text: "Final answer preserved in full.",
      activity: hugeActivity,
      errorText: "",
      ending: "finished",
      createdMs: nowMs
    })
    const serializedBytes = new TextEncoder().encode(JSON.stringify(events)).byteLength
    assert.ok(serializedBytes <= 512 * 1024, `expected <= 512 KiB, got ${serializedBytes}`)
    const terminal = events[events.length - 1]
    assert.strictEqual(terminal?.kind, "completed")
    assert.strictEqual(terminal?.text, "Final answer preserved in full.")

    // #14238: failure/auth/limit endings classify as failed even when errorText is empty
    for (const ending of ["error", "auth_required", "usage_limit", "timeout", "dispatch_failed"]) {
      const failEvents = buildAssistantTurnSyncEvents({
        text: "",
        activity: [],
        errorText: "",
        ending,
        createdMs: nowMs
      })
      assert.strictEqual(failEvents[0]?.kind, "failed")
      assert.strictEqual(failEvents[0]?.failed, true)
      assert.strictEqual(failEvents[0]?.stopReason, ending)
    }
    const cancelEvents = buildAssistantTurnSyncEvents({
      text: "",
      activity: [],
      errorText: "",
      ending: "interrupted",
      createdMs: nowMs
    })
    assert.strictEqual(cancelEvents[0]?.kind, "cancelled")
  })

  it("serializes writes per conversation, retries transient errors, falls back to minimal reply, and paginates past 1250 events", async () => {
    const tokenGrant = {
      token: "tok_test",
      expiresAtMs: Date.now() + 600_000,
      accountId: "wos_user_test",
      convexUrl: "https://convex.example.test"
    }

    // 1. Write ordering + transient retry + minimal fallback
    const ops: Array<string> = []
    let releaseUserWrite!: () => void
    const userWriteGate = new Promise<void>((resolve) => {
      releaseUserWrite = resolve
    })
    let userWriteStarted!: () => void
    const userWriteStartedPromise = new Promise<void>((resolve) => {
      userWriteStarted = resolve
    })
    let assistantFullAttempts = 0

    const syncClient = new BareConvexSyncClient({
      getSyncToken: async () => tokenGrant,
      retryDelaysMs: [0, 0],
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly path: string
          readonly args: Record<string, unknown>
        }
        const op = String(body.args["operation"] ?? "")
        ops.push(op)
        if (op.startsWith("bare-u:")) {
          userWriteStarted()
          await userWriteGate
          return new Response(
            JSON.stringify({ status: "success", value: { lastEventSeq: 1 } }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (op.endsWith(":min")) {
          return new Response(
            JSON.stringify({ status: "success", value: { lastEventSeq: 2 } }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        assistantFullAttempts += 1
        if (assistantFullAttempts === 1) {
          return new Response("upstream timeout", { status: 503 })
        }
        // Reject full payload as non-transient 400 so fallback to `:min` triggers.
        return new Response(
          JSON.stringify({ status: "error", errorMessage: "Payload too large" }),
          { status: 400, headers: { "content-type": "application/json" } }
        )
      }
    })

    const userPromise = syncClient.saveUserMessage({
      conversationId: "conv-serial",
      turnId: "turn-1",
      text: "Question",
      cwd: "/tmp",
      isFirstMessage: true
    })
    await userWriteStartedPromise
    const assistantPromise = syncClient.saveAssistantTurn({
      conversationId: "conv-serial",
      turnId: "turn-1",
      text: "Final answer!",
      activity: [{ id: "t-1", kind: "thought", text: "thinking", running: false }],
      errorText: "",
      ending: "finished",
      cwd: "/tmp"
    })
    assert.strictEqual(syncClient.hasInFlightWrite("conv-serial"), true)
    releaseUserWrite()

    const [uOk, aOk] = await Promise.all([userPromise, assistantPromise])
    assert.strictEqual(uOk, true)
    assert.strictEqual(aOk, true)
    assert.strictEqual(syncClient.hasInFlightWrite("conv-serial"), false)
    assert.strictEqual(syncClient.getMinCommittedSeq("conv-serial"), 2)
    // User write must finish before assistant write starts, then retry 503, then fallback to `:min`.
    assert.strictEqual(ops[0], "bare-u:conv-serial:turn-1")
    assert.strictEqual(ops[1], "bare-a:conv-serial:turn-1")
    assert.strictEqual(ops[2], "bare-a:conv-serial:turn-1")
    assert.strictEqual(ops[3], "bare-a:conv-serial:turn-1:min")

    // 2. Snapshot tail pagination beyond 4096 events
    const snapClient = new BareConvexSyncClient({
      getSyncToken: async () => tokenGrant,
      retryDelaysMs: [0],
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly path: string
          readonly args: Record<string, unknown>
        }
        if (body.path === "snapshots:getSessionSnapshot") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: {
                conversation: { externalId: "conv-long", lastEventSeq: 4100, updatedMs: 5000 },
                events: [
                  { sequence: 4096, turnId: "t-long", kind: "user_message", text: "long question", createdMs: 4000 }
                ],
                streamDeltas: [],
                latestTurn: { turnId: "t-long", state: 3, createdMs: 4000, updatedMs: 5000 }
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (body.path === "events:listEvents" && body.args["afterSeq"] === 4096) {
          return new Response(
            JSON.stringify({
              status: "success",
              value: [
                { sequence: 4100, turnId: "t-long", kind: "completed", text: "Tail answer past 4096!", createdMs: 5000 }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ status: "success", value: [] }), { status: 200 })
      }
    })
    const loadedSnap = await snapClient.loadConversationSnapshot("conv-long")
    assert.ok(loadedSnap)
    assert.strictEqual(loadedSnap.lastEventSeq, 4100)
    assert.strictEqual(loadedSnap.messages.length, 2)
    assert.strictEqual(loadedSnap.messages[1]?.text, "Tail answer past 4096!")
  })

  it.effect("stays quiet when up_to_date and shows update action when update is available (#14189)", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      let applyClicks = 0
      let checkClicks = 0
      resetBareNativeBridgeForTests()
      try {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          signInTestAccount()
          yield* TestHost.settle

          // Up-to-date state must render zero update chrome.
          dispatchBareWorkerEvent({
            kind: "update",
            status: "up_to_date",
            channel: "dev",
            currentVersion: "1.0.0",
            currentBuild: 100,
            currentCommit: "abcdef1234",
            latestVersion: "1.0.0",
            latestBuild: 100,
            latestCommit: "abcdef1234",
            summary: "",
            canAutoApply: false,
            autoApplyMode: "none",
            detail: ""
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-update-banner")).toBeAbsent()

          // Available update appears quietly in sidebar footer and dispatches applyUpdate.
          dispatchBareWorkerEvent({
            kind: "update",
            status: "available",
            channel: "dev",
            currentVersion: "1.0.0",
            currentBuild: 100,
            currentCommit: "abcdef1234",
            latestVersion: "1.0.0",
            latestBuild: 101,
            latestCommit: "9988776655",
            summary: "feat(updater): unified auto-updater",
            canAutoApply: true,
            autoApplyMode: "rebuild",
            detail: ""
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-update-banner")).toExist()
          yield* play.expect(Locator.testId("bare-update-apply")).toHaveText("Update & Restart")

          yield* play.click(Locator.testId("bare-update-apply"))
          yield* TestHost.settle
          assert.strictEqual(applyClicks, 1)

          // Error without auto-apply triggers Retry -> CheckBareUpdate.
          dispatchBareWorkerEvent({
            kind: "update",
            status: "error",
            channel: "production",
            currentVersion: "1.0.0",
            currentBuild: 100,
            currentCommit: "abcdef1234",
            latestVersion: "1.1.0",
            latestBuild: 110,
            latestCommit: "1122334455",
            summary: "v1.1.0",
            canAutoApply: false,
            autoApplyMode: "none",
            detail: "Checksum mismatch"
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-update-retry")).toExist()
          yield* play.click(Locator.testId("bare-update-retry"))
          yield* TestHost.settle
          assert.strictEqual(checkClicks, 1)
        }).pipe(
          Effect.provide(
            makeBareTestLayer(submitted, {
              onApplyUpdate: () => {
                applyClicks += 1
              },
              onCheckUpdate: () => {
                checkClicks += 1
              }
            })
          )
        )
      } finally {
        resetBareNativeBridgeForTests()
      }
    })
  )

  it.effect(
    "renders credits only in the sidebar without expiry countdown, uses the account flyout menu, and reserves a header bar",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const posted: Array<Record<string, unknown>> = []
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)
        resetBareNativeBridgeForTests()
        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          if (typeof payload === "object" && payload !== null) {
            const msg = payload as Record<string, unknown>
            posted.push(msg)
            if (msg["method"] === "creditsStatus") {
              const id = String(msg["id"] ?? "")
              const onResponse = win["__oaBareRpc"] as
                | ((id: string, result: Record<string, unknown>) => void)
                | undefined
              onResponse?.(id, {
                ok: true,
                balanceUsdMicros: 50_000_000,
                starterClaimed: true,
                githubConnected: true,
                nearestExpiryMs: Date.now() + 3 * 86_400_000,
                expired: false
              })
            }
          }
        }
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_chris",
              email: "chris@openagents.com",
              label: "chris@openagents.com"
            })
            yield* TestHost.settle

            // Credits appear in the sidebar only, without any "3d left" expiry countdown.
            yield* play.expect(Locator.testId("bare-sidebar-credits")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-credits-amount")).toHaveText("$50.00")
            yield* play.expect(Locator.testId("bare-composer-credits")).toBeAbsent()
            yield* play.expect(Locator.text("3d left")).toBeAbsent()

            // Sidebar toggle lives in the fixed top header bar in both open and collapsed states.
            yield* play.expect(Locator.testId("bare-header")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-toggle")).toExist()
            yield* play.click(Locator.testId("bare-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-header")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-toggle")).toExist()
            yield* play.click(Locator.testId("bare-sidebar-toggle"))
            yield* TestHost.settle

            // Bottom-left account row opens the flyout popover, shows formatted version, and Sign out posts authLogout.
            dispatchBareWorkerEvent({
              kind: "update",
              status: "up_to_date",
              channel: "production",
              currentVersion: "1.0.0-rc5",
              currentBuild: 0,
              currentCommit: "68d411734ab44eb692342ab033e8a205c84b0261",
              latestVersion: "1.0.0-rc5",
              latestBuild: 0,
              latestCommit: "68d411734ab44eb692342ab033e8a205c84b0261",
              summary: "",
              canAutoApply: false,
              autoApplyMode: "none",
              detail: ""
            })
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-account-menu-trigger")).toExist()
            yield* play.expect(Locator.testId("bare-logout-btn")).toBeAbsent()
            yield* play.click(Locator.testId("bare-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("sidebar-account-menu-popup")).toExist()
            yield* play.expect(Locator.testId("account-menu-item-sign-out")).toExist()
            yield* play.expect(Locator.testId("sidebar-account-menu-version")).toHaveText("v1.0.0-rc5")

            // Dev builds append -dev.<shortHash> cleanly in the same expanded bottom-left slot.
            dispatchBareWorkerEvent({
              kind: "appVersion",
              version: "v1.0.0-rc5-dev.74efe16"
            })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("sidebar-account-menu-version")).toHaveText(
              "v1.0.0-rc5-dev.74efe16"
            )

            yield* play.click(Locator.testId("account-menu-item-sign-out"))
            yield* TestHost.settle
            assert.ok(posted.some((m) => m["method"] === "authLogout"))
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "opens full-pane Settings view with only Account, Credits, Model, and Approvals while parking IDE dock bloat",
    () =>
      Effect.gen(function* () {
        const testLayer = makeBareTestLayer([])
        resetBareNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const prevIdeBridge = win["__oaIdeBridge"]
        const idePrefsCalls: Array<Record<string, unknown>> = []
        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const msg = payload as Record<string, unknown>
          if (msg["method"] === "creditsStatus" && typeof msg["id"] === "string") {
            const rpcId = msg["id"]
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, result: unknown) => void) | undefined
              rpc?.(rpcId, {
                ok: true,
                balanceUsdMicros: 48_840_000,
                starterClaimed: true,
                eligibleToClaim: false,
                githubConnected: true,
                githubLogin: "chris",
                nearestExpiryMs: Date.now() + 2 * 24 * 60 * 60 * 1000
              })
            })
          }
        }
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            if (method === "ideSetPreferences" && params) {
              idePrefsCalls.push(params)
              return { ok: true }
            }
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/workspace/openagents",
                panelOpen: true, // stale persisted true must stay parked when ENABLE_IDE_WORKBENCH_UI is false
                panelWidth: 440,
                activePanelTab: "files",
                selectedModel: "google/gemini-4-neon",
                notificationsEnabled: true,
                interactiveApprovals: false,
                preferredEditor: "cursor",
                fontSize: 13,
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
                  { id: "google/gemini-4-carbon", name: "Gemini 4 Carbon", contextLimit: 1_000_000, outputLimit: 65_536 }
                ],
                git: { isGitRepo: true, branch: "main", totalAdditions: 0, totalDeletions: 0, files: [] }
              }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => {}
        }
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_chris",
              email: "chris@openagents.com",
              label: "Christopher David"
            })
            yield* TestHost.settle

            // Desktop has no corner model selector (it lives in Settings); right IDE dock, branch pill, /btw, ⌘K, and modal are parked
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-git-pill")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-btn-files")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-btn-review")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-btn-terminal")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-btn-btw")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-btn-palette")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-dock")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-settings")).toBeAbsent()

            // Open full-pane Settings via Account menu
            yield* play.click(Locator.testId("bare-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-settings-view")).toExist()
            yield* play.expect(Locator.testId("bare-settings-signout")).toExist()
            yield* play.expect(Locator.testId("bare-settings-credits-amount")).toHaveText("$48.84")
            yield* play.expect(Locator.testId("bare-settings-model-select")).toExist()
            yield* play.expect(Locator.testId("bare-settings-approvals-switch")).toExist()
            // No cramped modal or parked sections
            yield* play.expect(Locator.testId("desktop-ide-settings")).toBeAbsent()
            yield* play.expect(Locator.text("Preferred External Editor")).toBeAbsent()
            yield* play.expect(Locator.text("Code Font Size")).toBeAbsent()

            // Toggle Tool Approvals switch -> persists via ideSetPreferences
            yield* play.click(Locator.testId("bare-settings-approvals-switch"))
            yield* TestHost.settle
            assert.ok(idePrefsCalls.some((p) => p["interactiveApprovals"] === true))

            // Back to chat closes Settings cleanly
            yield* play.click(Locator.testId("bare-settings-back"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-settings-view")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()

            // 12-hour Recent chats cutoff + "Load 10 more" pagination
            const nowMs = Date.now()
            const olderConversations = Array.from({ length: 13 }, (_, idx) => ({
              id: `conv-old-${idx + 1}`,
              title: `Old chat #${idx + 1}`,
              workspace: "/workspace/openagents",
              sourceDevice: "desktop-mac",
              updatedMs: nowMs - (13 + idx) * 60 * 60 * 1000
            }))
            dispatchBareLiveConversations("wos_user_chris", [
              {
                id: "conv-fresh-1",
                title: "Recent chat today",
                workspace: "/workspace/openagents",
                sourceDevice: "desktop-mac",
                updatedMs: nowMs - 2 * 60 * 60 * 1000
              },
              ...olderConversations
            ])
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-fresh-1")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-old-1")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-load-more-btn")).toHaveText("Load 10 more (13 older)")

            yield* play.click(Locator.testId("bare-load-more-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-old-1")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-old-10")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-old-11")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-load-more-btn")).toHaveText("Load 3 older")

            yield* play.click(Locator.testId("bare-load-more-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-sidebar-conv-conv-old-13")).toExist()
            yield* play.expect(Locator.testId("bare-load-more-btn")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
        }
      })
  )

  it.effect(
    "allows clicking New chat and switching conversations while streaming without dropping or mixing background turns",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const switchedConversations: Array<string> = []
        const interruptedConversations: Array<string> = []
        const spy: BareTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeBareTestLayer(submitted, {
          onSetConversation: (id) => switchedConversations.push(id),
          onInterrupt: (id) => interruptedConversations.push(id),
          spy
        })

        resetBareNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // 1. Start Chat A and stream partial activity + reply.
            yield* play.type(Locator.testId("bare-input"), "Read all open Psionic issues")
            yield* play.click(Locator.testId("bare-submit"))
            yield* TestHost.settle

            const convA = spy.submittedPayloads?.[0]?.conversationId ?? ""
            assert.ok(convA.length > 0, "Submit must carry conversationId for Chat A")

            const t0 = Date.now()
            dispatchBareWorkerEvent(
              { kind: "thought", text: "Checking gh issue list", conversationId: convA },
              t0 + 10
            )
            dispatchBareWorkerEvent(
              { kind: "ask", command: "gh issue list", ticket: 1, conversationId: convA },
              t0 + 50
            )
            dispatchBareWorkerEvent(
              { kind: "reply", text: "Partial A reply.\n\n", conversationId: convA },
              t0 + 100
            )
            yield* TestHost.settle

            // New chat button MUST stay enabled while Chat A is streaming!
            yield* play.expect(Locator.testId("bare-new-chat")).toBeDisabled(false)
            yield* play.expect(Locator.testId("bare-stop")).toExist()

            // 2. Click New chat while Chat A is STILL streaming.
            yield* play.click(Locator.testId("bare-new-chat"))
            yield* TestHost.settle

            assert.deepStrictEqual(switchedConversations, [""])
            yield* play.expect(Locator.testId("bare-thread")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-stop")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-submit")).toExist()

            // Sidebar keeps Chat A marked as running in the background.
            yield* play
              .expect(
                Locator.inside(
                  Locator.testId(`bare-sidebar-conv-${convA}`),
                  Locator.attr("data-slot", "session-state-dot")
                )
              )
              .toHaveAttribute("data-state", "running")

            // 3. Start Chat B concurrently while Chat A is still running!
            yield* play.type(Locator.testId("bare-input"), "Summarize changelog")
            yield* play.click(Locator.testId("bare-submit"))
            yield* TestHost.settle

            const convB = spy.submittedPayloads?.[1]?.conversationId ?? ""
            assert.ok(convB.length > 0 && convB !== convA, "Chat B must have a distinct conversationId")

            // 4. Interleave events from Chat A (background) and Chat B (foreground): zero crosstalk.
            dispatchBareWorkerEvent(
              { kind: "command", command: "gh issue list", exit: 0, timedOut: false, output: "9 issues", conversationId: convA },
              t0 + 200
            )
            dispatchBareWorkerEvent(
              { kind: "reply", text: "All 9 Psionic issues summarized.", conversationId: convA },
              t0 + 250
            )
            dispatchBareWorkerEvent(
              { kind: "reply", text: "Changelog highlights ready.\n\n", conversationId: convB },
              t0 + 300
            )
            yield* TestHost.settle

            // Foreground shows ONLY Chat B, never Chat A's background tokens.
            yield* play.expect(Locator.text("Changelog highlights ready.")).toExist()
            yield* play.expect(Locator.text("All 9 Psionic issues summarized.")).toBeAbsent()

            // 5. Chat A finishes in the background -> persists to Convex and flips sidebar state to idle.
            dispatchBareWorkerEvent(
              { kind: "ended", ending: "finished", text: "", conversationId: convA },
              t0 + 400
            )
            yield* TestHost.settle

            assert.strictEqual(spy.savedAssistantTurns.length, 1)
            assert.strictEqual(spy.savedAssistantTurns[0]?.conversationId, convA)
            assert.strictEqual(spy.savedAssistantTurns[0]?.text, "All 9 Psionic issues summarized.")
            yield* play
              .expect(
                Locator.inside(
                  Locator.testId(`bare-sidebar-conv-${convA}`),
                  Locator.attr("data-slot", "session-state-dot")
                )
              )
              .toHaveAttribute("data-state", "idle")
            // Chat B is still streaming in the foreground.
            yield* play.expect(Locator.testId("bare-stop")).toExist()

            // 6. Click back on Chat A while Chat B is still streaming -> restores completed Chat A immediately,
            //    and Chat B keeps its running indicator in the sidebar!
            yield* play.click(Locator.testId(`bare-sidebar-conv-${convA}-hit`))
            yield* TestHost.settle

            yield* play.expect(Locator.text("All 9 Psionic issues summarized.")).toExist()
            yield* play.expect(Locator.testId("bare-stop")).toBeAbsent()
            yield* play
              .expect(
                Locator.inside(
                  Locator.testId(`bare-sidebar-conv-${convB}`),
                  Locator.attr("data-slot", "session-state-dot")
                )
              )
              .toHaveAttribute("data-state", "running")

            // 7. Click back on Chat B while it is still streaming -> restores live stream and stop targets ONLY Chat B.
            yield* play.click(Locator.testId(`bare-sidebar-conv-${convB}-hit`))
            yield* TestHost.settle

            yield* play.expect(Locator.text("Changelog highlights ready.")).toExist()
            yield* play.expect(Locator.testId("bare-stop")).toExist()

            yield* play.click(Locator.testId("bare-stop"))
            yield* TestHost.settle
            assert.deepStrictEqual(interruptedConversations, [convB])

            // 8. Keyboard/menu shortcut dispatchBareNewChat also works immediately while streaming.
            dispatchBareNewChat()
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-thread")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-submit")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "loads Teams & Projects via native cloudApi RPC, switches teams, creates a project, opens its workspace, and spawns a thread",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const submitted: Array<string> = []
        const switchedConversations: Array<string> = []
        const apiCalls: Array<{ readonly method: string; readonly path: string }> = []
        const projectsDb = [
          {
            id: "proj_core",
            teamId: "team_oa",
            name: "Core Product",
            description: "Desktop & mobile coding agent",
            goal: "Ship v1 everywhere",
            instructions: "Use @effect/ui",
            repos: [{ repo: "OpenAgentsInc/openagents" }],
            visibility: "team",
            pinned: true,
            archived: false,
            coordinatorConversationId: "conv_coord_core",
            updatedAtMs: Date.now()
          }
        ]
        const testLayer = makeBareTestLayer(submitted, {
          onSetConversation: (id) => switchedConversations.push(id)
        })
        try {
          resetBareNativeBridgeForTests()
          try {
            window.localStorage?.removeItem?.("oa_bare_active_team_id")
          } catch {
            // ignore in environments without localStorage
          }
          win["__oaDesktopPostMessage"] = (payload: unknown) => {
            if (typeof payload !== "object" || payload === null) return
            const rec = payload as Record<string, unknown>
            const rpcId = typeof rec["id"] === "string" ? rec["id"] : ""
            const reply = (result: unknown) => {
              const fn = win["__oaBareRpc"]
              if (typeof fn === "function") fn(rpcId, result)
            }
            if (rec["method"] === "creditsStatus") {
              reply({
                ok: true,
                balanceUsdMicros: 100_000_000,
                starterClaimed: true,
                eligibleToClaim: false,
                githubConnected: true
              })
              return
            }
            if (rec["method"] !== "cloudApi") return
            const httpMethod = String(rec["httpMethod"] ?? "GET").toUpperCase()
            const reqPath = String(rec["path"] ?? "")
            const reqPayload =
              typeof rec["payload"] === "object" && rec["payload"] !== null
                ? (rec["payload"] as Record<string, unknown>)
                : undefined
            apiCalls.push({ method: httpMethod, path: reqPath })

            if (httpMethod === "GET" && reqPath === "/api/teams") {
              reply({
                ok: true,
                status: 200,
                data: {
                  teams: [
                    {
                      id: "team_oa",
                      name: "OpenAgents",
                      slug: "openagents",
                      description: "Core org",
                      plan: "pro",
                      status: "active",
                      role: "owner",
                      memberCount: 3,
                      projectCount: projectsDb.length,
                      updatedAtMs: Date.now()
                    }
                  ],
                  pendingInvitations: []
                }
              })
              return
            }
            if (httpMethod === "GET" && reqPath === "/api/environments") {
              reply({
                ok: true,
                status: 200,
                data: { environments: [], cachedRepos: ["OpenAgentsInc/openagents"] }
              })
              return
            }
            if (httpMethod === "GET" && reqPath.startsWith("/api/projects?")) {
              const filtered = reqPath.includes("teamId=team_oa") ? projectsDb : []
              reply({ ok: true, status: 200, data: { projects: filtered } })
              return
            }
            if (httpMethod === "POST" && reqPath === "/api/projects") {
              const created = {
                id: "proj_psionic",
                teamId: "team_oa",
                name: String(reqPayload?.["name"] ?? "Psionic"),
                description: String(reqPayload?.["description"] ?? ""),
                goal: String(reqPayload?.["goal"] ?? ""),
                instructions: String(reqPayload?.["instructions"] ?? ""),
                repos: Array.isArray(reqPayload?.["repos"]) ? reqPayload["repos"] : [],
                visibility: String(reqPayload?.["visibility"] ?? "team"),
                pinned: Boolean(reqPayload?.["pinned"]),
                archived: false,
                coordinatorConversationId: "conv_coord_psionic",
                updatedAtMs: Date.now()
              }
              projectsDb.push(created as (typeof projectsDb)[number])
              reply({ ok: true, status: 200, data: { project: created } })
              return
            }
            if (httpMethod === "GET" && reqPath.startsWith("/api/projects/") && reqPath.endsWith("/workspace")) {
              const pid = reqPath.split("/")[3] ?? ""
              const proj = projectsDb.find((p) => p.id === pid) ?? projectsDb[0]!
              reply({
                ok: true,
                status: 200,
                data: {
                  workspace: {
                    project: proj,
                    coordinatorConversationId: proj.coordinatorConversationId,
                    threads: [
                      {
                        conversationId: "conv_thread_1",
                        title: "Existing mobile thread",
                        status: "idle",
                        triageState: "ready_for_review",
                        branchName: "feat/mobile",
                        model: "google/gemini-4-neon",
                        pendingQuestion: "",
                        updatedAtMs: Date.now()
                      }
                    ],
                    usage: { totalThreads: 1, workingThreads: 0, waitingThreads: 0, reviewThreads: 1 }
                  }
                }
              })
              return
            }
            if (httpMethod === "POST" && reqPath.endsWith("/threads")) {
              reply({
                ok: true,
                status: 200,
                data: { thread: { conversationId: "conv_spawned_99" } }
              })
              return
            }
            reply({ ok: true, status: 200, data: {} })
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // 1. Auto-selected OpenAgents team and rendered Core Product in sidebar Projects group!
            yield* play.expect(Locator.testId("bare-team-switcher")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-projects-btn")).toExist()
            yield* play.expect(Locator.testId("bare-sidebar-project-proj_core")).toExist()

            // 2. Open Teams view via sidebar icon button and verify team row renders.
            yield* play.click(Locator.testId("bare-sidebar-teams-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-teams-view")).toExist()
            yield* play.expect(Locator.testId("bare-team-row-team_oa")).toExist()

            // 3. Open Projects view and create a new project ("Psionic").
            yield* play.click(Locator.testId("bare-sidebar-projects-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-projects-view")).toExist()
            yield* play.expect(Locator.testId("bare-project-row-proj_core")).toExist()

            yield* play.click(Locator.testId("bare-projects-new-btn"))
            yield* TestHost.settle
            yield* play.type(Locator.testId("bare-project-name-input"), "Psionic")
            yield* play.type(Locator.testId("bare-project-goal-input"), "Ship Inkling 2 Mini")
            yield* play.click(Locator.testId("bare-project-save-btn"))
            yield* TestHost.settle

            // 4. Creating a project opens its Project Workspace immediately!
            yield* play.expect(Locator.testId("bare-project-workspace-view")).toExist()
            yield* play.expect(Locator.text("Psionic")).toExist()
            yield* play.expect(Locator.text("Ship Inkling 2 Mini")).toExist()

            // 5. Switch to Threads tab and spawn a new project thread -> jumps directly into BareApp chat!
            yield* play.click(Locator.testId("tab-threads"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-project-thread-conv_thread_1")).toExist()
            yield* play.type(Locator.testId("bare-project-thread-title"), "Wire GPU kernels")
            yield* play.type(Locator.testId("bare-project-thread-prompt"), "Add CUDA smoke check")
            yield* play.click(Locator.testId("bare-project-thread-spawn-btn"))
            yield* TestHost.settle

            assert.ok(switchedConversations.includes("conv_spawned_99"))
            assert.ok(apiCalls.some((c) => c.method === "POST" && c.path === "/api/projects"))
            assert.ok(apiCalls.some((c) => c.method === "POST" && c.path === "/api/projects/proj_psionic/threads"))
          }).pipe(Effect.provide(testLayer))
        } finally {
          try {
            window.localStorage?.removeItem?.("oa_bare_active_team_id")
          } catch {
            // ignore in environments without localStorage
          }
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "renders live subagents strip, activity rows, split-view transcript side pane, stop/steer controls, and autonomous wakeup turns",
    () =>
      Effect.gen(function* () {
        resetBareNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const stoppedIds: Array<string> = []
        const steeredMessages: Array<{ readonly subagentId: string; readonly text: string }> = []
        const detailRequests: Array<string> = []

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          const method = String(rec["method"] ?? "")
          const id = String(rec["id"] ?? "")
          if (method === "getAuth") {
            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_sub",
              email: "chris@openagents.com",
              label: "Christopher David"
            })
            return
          }
          if (method === "creditsStatus") {
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true, balanceUsdMicros: 91_290_000, starterClaimed: true })
            })
            return
          }
          if (method === "getSubagentDetail") {
            detailRequests.push(String(rec["subagentId"] ?? ""))
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: false, subagent: null })
            })
            return
          }
          if (method === "stopSubagent") {
            const subId = String(rec["subagentId"] ?? "")
            stoppedIds.push(subId)
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true })
            })
            return
          }
          if (method === "sendSubagentMessage") {
            steeredMessages.push({
              subagentId: String(rec["subagentId"] ?? ""),
              text: String(rec["text"] ?? "")
            })
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true })
            })
            return
          }
        }

        const spy: BareTestSpy = {
          savedUserMessages: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeBareTestLayer([], { spy })

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle

            // Submit parent prompt launching 2 parallel background subagents
            yield* play.type(Locator.testId("bare-input"), "Delegate Wave 1 to 2 parallel subagents")
            yield* play.click(Locator.testId("bare-submit"))
            yield* TestHost.settle

            dispatchBareWorkerEvent({
              kind: "subagent_spawned",
              ticket: 1,
              id: "ses_sub_alpha",
              parentSessionId: "ses_parent_1",
              agent: "general",
              description: "Implement #14194 probe-hw",
              prompt: "Implement --probe-hw in psionic/platform/",
              directory: "/worktrees/psionic-14194-probe-hw",
              status: "running",
              output: "The subagent is working in the background (sessionID: ses_sub_alpha)."
            }, 1000)
            dispatchBareWorkerEvent({
              kind: "subagent_spawned",
              ticket: 2,
              id: "ses_sub_beta",
              parentSessionId: "ses_parent_1",
              agent: "general",
              description: "Implement #14195 node-store",
              prompt: "Implement pure-Node store in apps/desktop/",
              directory: "/worktrees/psionic-14195-node-store",
              status: "running",
              output: "The subagent is working in the background (sessionID: ses_sub_beta)."
            }, 1050)
            dispatchBareWorkerEvent({ kind: "reply", text: "Launched Wave 1 across 2 parallel subagents." }, 1100)
            dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 1200)
            yield* TestHost.settle

            // Even after parent turn ended, BOTH subagents stay visible & running in ActivityGroup, header pill, and live strip!
            yield* play.expect(Locator.testId("bare-header-subagents-btn")).toHaveText("2 subagents running")
            yield* play.expect(Locator.testId("bare-subagents-strip")).toExist()
            yield* play.expect(Locator.testId("bare-subagent-card-ses_sub_alpha")).toExist()
            yield* play.expect(Locator.testId("bare-subagent-card-ses_sub_beta")).toExist()
            yield* play.expect(Locator.testId("act-subagent-ses_sub_alpha")).toExist()
            yield* play.expect(Locator.testId("act-subagent-ses_sub_beta")).toExist()
            // Because subagents are still running, ActivityGroup stays live-expanded with "Ran 2 subagents" header!
            yield* play.expect(Locator.testId("ai-activity-summary")).toHaveText("Ran 2 subagents")

            // Stream live thoughts + tools + worktree move + reply from subagent alpha
            dispatchBareWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "thought", text: "Inspecting inkling-metal.c for pm_open()." }
            }, 2000)
            dispatchBareWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "view", id: "read-1", path: "psionic/platform/inkling-metal.c", found: true }
            }, 2200)
            dispatchBareWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "ask", id: "cmd-1", command: "make probe-test", filePath: "" }
            }, 2400)
            dispatchBareWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "command", id: "cmd-1", command: "make probe-test", exit: 0, timedOut: false, output: "OK" }
            }, 2600)
            yield* TestHost.settle

            // Click subagent alpha card -> opens split-view Subagent Transcript Side Pane with live thoughts & tools
            yield* play.click(Locator.testId("bare-subagent-open-ses_sub_alpha"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-subagent-pane")).toExist()
            yield* play.expect(Locator.testId("bare-subagent-tabs")).toExist()
            yield* play.expect(Locator.testId("bare-subagent-prompt")).toHaveText(
              "Implement --probe-hw in psionic/platform/"
            )
            yield* play.expect(
              Locator.inside(Locator.testId("bare-subagent-scroll"), Locator.text("Inspecting inkling-metal.c"))
            ).toExist()
            yield* play.expect(
              Locator.inside(Locator.testId("bare-subagent-scroll"), Locator.text("make probe-test"))
            ).toExist()
            assert.ok(detailRequests.includes("ses_sub_alpha"))

            // Send a live steer message to subagent alpha
            yield* play.type(Locator.testId("bare-subagent-input"), "Also check CUDA fallback")
            yield* play.click(Locator.testId("bare-subagent-send"))
            yield* TestHost.settle
            assert.deepStrictEqual(steeredMessages, [
              { subagentId: "ses_sub_alpha", text: "Also check CUDA fallback" }
            ])

            // Switch to subagent beta tab and stop it
            yield* play.click(Locator.testId("bare-subagent-tab-ses_sub_beta"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-subagent-prompt")).toHaveText(
              "Implement pure-Node store in apps/desktop/"
            )
            yield* play.click(Locator.testId("bare-subagent-pane-stop"))
            yield* TestHost.settle
            assert.deepStrictEqual(stoppedIds, ["ses_sub_beta"])
            yield* play.expect(Locator.testId("bare-header-subagents-btn")).toHaveText("1 subagent running")

            // Complete subagent alpha, then simulate OpenCode autonomous parent wakeup (`turn_started`)
            dispatchBareWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "reply", text: "Finished #14194 with all checks passing." }
            }, 3000)
            dispatchBareWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "status", status: "completed" }
            }, 3100)
            dispatchBareWorkerEvent({
              kind: "turn_started",
              sessionId: "ses_parent_1",
              autonomous: true
            }, 3200)
            dispatchBareWorkerEvent({
              kind: "reply",
              text: "Subagent #14194 finished cleanly!"
            }, 3300)
            dispatchBareWorkerEvent({
              kind: "ended",
              ending: "finished",
              text: ""
            }, 3400)
            yield* TestHost.settle

            // Autonomous wakeup creates a distinct second assistant message AND persists it to Convex!
            // Also once both subagents finish, Turn 1's ActivityGroup collapses to its summary mentioning "2 subagents".
            yield* play.expect(
              Locator.inside(Locator.testId("ai-activity-summary"), Locator.text("2 subagents"))
            ).toExist()
            yield* play.expect(Locator.text("Launched Wave 1 across 2 parallel subagents.")).toExist()
            yield* play.expect(Locator.text("Subagent #14194 finished cleanly!")).toExist()
            assert.equal(spy.savedAssistantTurns.length, 2)
            assert.ok(spy.savedAssistantTurns[1]!.text.includes("Subagent #14194 finished cleanly!"))
            assert.notStrictEqual(spy.savedAssistantTurns[0]!.turnId, spy.savedAssistantTurns[1]!.turnId)

            // Reconciling local OpenCode wakeups deduplicates already-present messages and recovers missed wrap-up messages!
            dispatchBareWorkerEvent({
              kind: "session_wakeups_sync",
              conversationId: spy.savedAssistantTurns[0]!.conversationId,
              sessionId: "ses_parent_1",
              notify: false,
              wakeups: [
                {
                  id: "msg_wakeup_dup",
                  text: "Subagent #14194 finished cleanly!",
                  activity: [],
                  errorText: "",
                  ending: "finished",
                  createdMs: 3300,
                  durationMs: 100
                },
                {
                  id: "msg_wrapup_2",
                  text: "All Wave 1 subagents complete.",
                  activity: [{ id: "wt-1", kind: "thought", text: "Summarizing Wave 1", running: false }],
                  errorText: "",
                  ending: "finished",
                  createdMs: 4000,
                  durationMs: 500
                }
              ]
            }, 4100)
            yield* TestHost.settle

            yield* play.expect(Locator.text("All Wave 1 subagents complete.")).toExist()
            assert.equal(spy.savedAssistantTurns.length, 3)
            assert.strictEqual(spy.savedAssistantTurns[2]!.turnId, "oc-wakeup-msg_wrapup_2")
            assert.strictEqual(spy.savedAssistantTurns[2]!.text, "All Wave 1 subagents complete.")

            // Background wakeup for a DIFFERENT conversation persists to Convex without mutating current thread!
            dispatchBareWorkerEvent({
              kind: "session_wakeups_sync",
              conversationId: "conv_other_bg",
              sessionId: "ses_other_parent",
              notify: true,
              wakeups: [
                {
                  id: "msg_bg_other",
                  text: "Other chat finished in background.",
                  activity: [],
                  errorText: "",
                  ending: "finished",
                  createdMs: 4200,
                  durationMs: 200
                }
              ]
            }, 4300)
            yield* TestHost.settle

            yield* play.expect(Locator.text("Other chat finished in background.")).toBeAbsent()
            assert.equal(spy.savedAssistantTurns.length, 4)
            assert.strictEqual(spy.savedAssistantTurns[3]!.conversationId, "conv_other_bg")
            assert.strictEqual(spy.savedAssistantTurns[3]!.turnId, "oc-wakeup-msg_bg_other")

            // Close side pane cleanly
            yield* play.click(Locator.testId("bare-subagent-pane-close"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-subagent-pane")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "renders Electron-only Local Models (Psionic) Settings card, reacts to live progress/server events, selects psionic/inkling-2-mini, blocks image attach, suppresses $0 claim gate, and keeps corner model picker absent",
    () =>
      Effect.gen(function* () {
        const makeLocalSnapshot = (
          overrides: Partial<BareLocalModelSnapshot> = {}
        ): BareLocalModelSnapshot => ({
          hardware: {
            probed: true,
            supported: true,
            verdict: "LM_HW_OK",
            reason: "Apple Silicon Metal ready (128 GB unified memory).",
            backend: "metal",
            deviceName: "Apple M5 Max",
            unifiedMemory: true,
            systemRamGB: 128,
            gpuVramTotalGB: 0,
            appleFamily: 10,
            smMajor: 0,
            smMinor: 0,
            recommendedCtx: 32768,
            recommendedVariantId: "inkling-2-mini",
            freeDiskBytes: 250_000_000_000,
            binaryAvailable: true,
            probeError: null
          },
          activeVariantId: "inkling-2-mini",
          selectedVariantId: "",
          contextTokens: 0,
          effectiveContextTokens: 32768,
          reasoningEffort: "medium",
          prewarm: true,
          variants: [
            {
              id: "inkling-2-mini",
              name: "Inkling 2 Mini (IQ4_NL)",
              shortLabel: "IQ4_NL (32 GB Mac / 8 GB CUDA)",
              quantization: "IQ4_NL",
              fileName: "Inkling-2-Mini-IQ4_NL.gguf",
              expectedBytes: 17_627_940_768,
              minRamGB: 32,
              minVramGB: 8,
              isCustom: false,
              baseVariantId: null,
              requiresHFToken: false,
              overlayKind: null,
              state: "not_installed",
              installed: false,
              supportedOnHardware: true,
              hardwareReason: "Apple Silicon Metal ready (128 GB unified memory).",
              downloadedBytes: 0,
              totalBytes: 17_627_940_768,
              verifyPct: 0,
              error: null
            }
          ],
          download: {
            active: false,
            variantId: null,
            phase: "idle",
            downloadedBytes: 0,
            totalBytes: 0,
            pct: 0,
            bytesPerSec: 0,
            etaSeconds: null,
            verifyPct: 0
          },
          verifyPct: 0,
          dspark: {
            enabled: true,
            installed: false,
            fileName: "mtp.safetensors",
            description: "Optional DSpark MTP speculative draft head for Inkling 2 Mini"
          },
          server: {
            state: "idle",
            port: null,
            baseUrl: null,
            engine: null,
            ctx: null,
            modelId: null,
            modelFile: null,
            loraFile: "",
            error: null
          },
          logPath: "/tmp/psionic-inkling-serve.log",
          modelsRootDir: "/tmp/models",
          hfTokenConfigured: false,
          ...overrides
        })

        const testLayer = makeBareTestLayer([])
        resetBareNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")

        let currentSnap = makeLocalSnapshot()
        let simulateZeroUnclaimedCredits = false
        const ideCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> | undefined }> = []
        const ideListeners = new Set<(event: unknown) => void>()
        const emitIdeEvent = (ev: unknown) => {
          for (const listener of ideListeners) listener(ev)
        }

        document.documentElement.setAttribute("data-desktop-host", "electron")
        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const msg = payload as Record<string, unknown>
          if (msg["method"] === "creditsStatus" && typeof msg["id"] === "string") {
            const rpcId = msg["id"]
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, result: unknown) => void) | undefined
              if (simulateZeroUnclaimedCredits) {
                rpc?.(rpcId, {
                  ok: true,
                  balanceUsdMicros: 0,
                  starterClaimed: false,
                  eligibleToClaim: true,
                  starterCapReached: false,
                  githubConnected: false
                })
              } else {
                rpc?.(rpcId, {
                  ok: true,
                  balanceUsdMicros: 25_000_000,
                  starterClaimed: true,
                  eligibleToClaim: false,
                  starterCapReached: false,
                  githubConnected: true
                })
              }
            })
          }
        }
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, params })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/workspace/openagents",
                prefs: {
                  selectedModel: "google/gemini-4-neon",
                  panelOpen: false,
                  activePanelTab: "review",
                  panelWidth: 440,
                  notificationsEnabled: true,
                  interactiveApprovals: false
                },
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
                  {
                    id: "psionic/inkling-2-mini",
                    name: "Inkling 2 Mini (Local · $0)",
                    contextLimit: 32768,
                    outputLimit: 8192,
                    local: true,
                    ready: currentSnap.variants[0]?.installed ?? false
                  }
                ],
                localModel: currentSnap,
                git: { isGitRepo: true, branch: "main", totalAdditions: 0, totalDeletions: 0, files: [] }
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelStartDownload") {
              return { ok: true, started: true, snapshot: currentSnap }
            }
            if (method === "localModelSetHfToken") {
              currentSnap = { ...currentSnap, hfTokenConfigured: true }
              return { ok: true, snapshot: currentSnap }
            }
            return { ok: true, snapshot: currentSnap }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Corner model dropdown MUST remain absent on Electron (0d3319c192)
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()

            // Open Settings via Account menu
            yield* play.click(Locator.testId("bare-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            // Local Models (Psionic) card renders with Apple Silicon hardware row and $0.00 (Local) badge
            yield* play.expect(Locator.testId("bare-settings-local-models")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-hardware")).toHaveText(
              "Apple M5 Max · 128 GB unified · Psionic Metal · 250.00 GB freeSupported"
            )
            yield* play.expect(Locator.testId("bare-local-model-server-badge")).toHaveText("Idle")

            // Pick Inkling 2 Mini (Local · $0) in Default Model before weights are downloaded -> highlights card
            yield* play.click(Locator.testId("bare-settings-model-select"))
            yield* TestHost.settle
            yield* play.click(Locator.text("Inkling 2 Mini (Local · $0)"))
            yield* TestHost.settle

            yield* play
              .expect(Locator.testId("bare-settings-local-models"))
              .toHaveAttribute("data-highlighted", "true")
            yield* play.expect(Locator.testId("bare-local-model-download-callout")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-download-btn")).toExist()

            // Simulate $0.00 unclaimed credits refresh while local model is selected:
            // starter-credit claim gate MUST stay suppressed and Settings shows $0.00 (Local).
            simulateZeroUnclaimedCredits = true
            dispatchBareWorkerEvent({ kind: "creditsRefresh", autoClaim: false })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-claim-credits-gate")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-settings-credits-amount")).toHaveText("$0.00 (Local)")

            // Click Download -> calls localModelStartDownload
            yield* play.click(Locator.testId("bare-local-model-download-btn"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.method === "localModelStartDownload"))

            // Stream live download progress event via OA_IPC.IDE_EVENT
            currentSnap = makeLocalSnapshot({
              variants: [
                {
                  ...currentSnap.variants[0]!,
                  state: "downloading",
                  downloadedBytes: 8_420_000_000
                }
              ],
              download: {
                active: true,
                variantId: "inkling-2-mini",
                phase: "downloading",
                downloadedBytes: 8_420_000_000,
                totalBytes: 17_627_940_768,
                pct: 48,
                bytesPerSec: 68_400_000,
                etaSeconds: 134,
                verifyPct: 0
              }
            })
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-local-model-progress")).toExist()
            yield* play
              .expect(Locator.testId("bare-local-model-progress-text"))
              .toHaveText("8.42 GB / 17.63 GB · 68.4 MB/s · ETA 2m 14s")
            yield* play.expect(Locator.testId("bare-local-model-pause-btn")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-cancel-btn")).toExist()

            // Stream live SHA-256 verification progress event
            currentSnap = makeLocalSnapshot({
              variants: [
                {
                  ...currentSnap.variants[0]!,
                  state: "verifying",
                  downloadedBytes: 17_627_940_768,
                  verifyPct: 64
                }
              ],
              download: {
                active: true,
                variantId: "inkling-2-mini",
                phase: "verifying",
                downloadedBytes: 11_281_882_091,
                totalBytes: 17_627_940_768,
                pct: 64,
                bytesPerSec: 0,
                etaSeconds: null,
                verifyPct: 64
              },
              verifyPct: 64
            })
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("bare-local-model-progress-text"))
              .toHaveText("Verifying SHA-256… 64%")

            // Finish verification + server starting -> highlight clears, Verify/Delete show, server Loading model…
            currentSnap = makeLocalSnapshot({
              variants: [
                {
                  ...currentSnap.variants[0]!,
                  state: "ready",
                  installed: true,
                  downloadedBytes: 17_627_940_768,
                  verifyPct: 100
                }
              ],
              server: {
                state: "starting",
                port: 18794,
                baseUrl: "http://127.0.0.1:18794",
                engine: "psionic-metal",
                ctx: 32768,
                modelId: "inkling-2-mini",
                modelFile: "Inkling-2-Mini-IQ4_NL.gguf",
                loraFile: "",
                error: null
              }
            })
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("bare-settings-local-models"))
              .toHaveAttribute("data-highlighted", "false")
            yield* play.expect(Locator.testId("bare-local-model-verify-btn")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-delete-btn")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-server-badge")).toHaveText("Loading model…")

            // Open collapsible Advanced drawer and save HF token
            yield* play.click(Locator.testId("bare-local-model-advanced-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-local-model-advanced")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-ctx-select")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-effort-select")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-import-btn")).toExist()
            yield* play.expect(Locator.testId("bare-local-model-reveal-btn")).toExist()

            yield* play.type(Locator.testId("bare-local-model-hf-input"), "hf_demo_token")
            yield* play.click(Locator.testId("bare-local-model-hf-save"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) => c.method === "localModelSetHfToken" && c.params?.["token"] === "hf_demo_token"
              )
            )
            yield* play.expect(Locator.testId("bare-local-model-hf-saved-badge")).toExist()

            // Return to Chat: $0.00 credits claim gate is suppressed, sidebar shows $0.00 (Local),
            // warmup banner renders above composer, and image attach is disabled with text-only tooltip!
            yield* play.click(Locator.testId("bare-settings-back"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-claim-credits-gate")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-sidebar-credits-amount")).toHaveText("$0.00 (Local)")
            yield* play.expect(Locator.testId("bare-local-warmup-banner")).toHaveText(
              "Loading Inkling 2 Mini on Psionic Metal…"
            )
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()
            yield* play
              .expect(Locator.testId("bare-attach-image-btn"))
              .toHaveAttribute("data-disabled", "true")
            yield* play
              .expect(Locator.testId("bare-attach-image-btn"))
              .toHaveAttribute(
                "title",
                "Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images."
              )

            // Pasting an image while Inkling 2 Mini is active shows non-blocking notice without attaching
            const fakePng = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
              type: "image/png"
            })
            const pasteEvt = new Event("paste", { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>
            pasteEvt["clipboardData"] = {
              items: [{ kind: "file", type: "image/png", getAsFile: () => fakePng }],
              files: [fakePng]
            }
            window.dispatchEvent(pasteEvt as unknown as Event)
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-composer-thumb")).toBeAbsent()
            yield* play
              .expect(Locator.testId("bare-attachment-error"))
              .toHaveText("Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images.")

            // Transition server to ready -> warmup banner disappears cleanly
            currentSnap = {
              ...currentSnap,
              server: { ...currentSnap.server, state: "ready" }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-local-warmup-banner")).toBeAbsent()
          }).pipe(
            Effect.provide(testLayer),
            Effect.ensuring(
              Effect.sync(() => {
                resetBareNativeBridgeForTests()
                if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
                else win["__oaDesktopPostMessage"] = prevOverride
                if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
                else win["__oaIdeBridge"] = prevIdeBridge
                if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
                else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
              })
            )
          )
      })
  )

  it.effect(
    "renders honest hardware decline notice on unsupported Electron device and renders ZERO Psionic controls on Web, iOS, and Android hosts",
    () =>
      Effect.gen(function* () {
        const testLayer = makeBareTestLayer([])
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const prevMobileAttr = document.documentElement.getAttribute("data-mobile-os")

        yield* Effect.gen(function* () {
          // Part 1: Unsupported Electron device (e.g. Intel Mac / no NVIDIA GPU)
          resetBareNativeBridgeForTests()
          document.documentElement.setAttribute("data-desktop-host", "electron")
          document.documentElement.removeAttribute("data-mobile-os")
          win["__oaIdeBridge"] = {
            platform: "electron",
            invokeIde: async (method: string) => {
              if (method === "localModelGetState") {
                return {
                  ok: true,
                  snapshot: {
                    hardware: {
                      probed: true,
                      supported: false,
                      verdict: "LM_HW_NO_GPU",
                      reason: "No supported GPU detected.",
                      backend: "none",
                      deviceName: "",
                      unifiedMemory: false,
                      systemRamGB: 16,
                      gpuVramTotalGB: 0,
                      appleFamily: 0,
                      smMajor: 0,
                      smMinor: 0,
                      recommendedCtx: 8192,
                      recommendedVariantId: "inkling-2-mini",
                      freeDiskBytes: 0,
                      binaryAvailable: false,
                      probeError: "no NVIDIA GPU"
                    },
                    activeVariantId: "inkling-2-mini",
                    selectedVariantId: "",
                    contextTokens: 0,
                    effectiveContextTokens: 8192,
                    reasoningEffort: "medium",
                    prewarm: true,
                    variants: [
                      {
                        id: "inkling-2-mini",
                        name: "Inkling 2 Mini (IQ4_NL)",
                        shortLabel: "IQ4_NL",
                        quantization: "IQ4_NL",
                        fileName: "Inkling-2-Mini-IQ4_NL.gguf",
                        expectedBytes: 17_627_940_768,
                        minRamGB: 32,
                        minVramGB: 8,
                        isCustom: false,
                        baseVariantId: null,
                        requiresHFToken: false,
                        overlayKind: null,
                        state: "not_installed",
                        installed: false,
                        supportedOnHardware: false,
                        hardwareReason: "No supported GPU detected.",
                        downloadedBytes: 0,
                        totalBytes: 17_627_940_768,
                        verifyPct: 0,
                        error: null
                      }
                    ],
                    download: {
                      active: false,
                      variantId: null,
                      phase: "idle",
                      downloadedBytes: 0,
                      totalBytes: 0,
                      pct: 0,
                      bytesPerSec: 0,
                      etaSeconds: null,
                      verifyPct: 0
                    },
                    verifyPct: 0,
                    dspark: { enabled: true, installed: false, fileName: "mtp.safetensors", description: "" },
                    server: {
                      state: "idle",
                      port: null,
                      baseUrl: null,
                      engine: null,
                      ctx: null,
                      modelId: null,
                      modelFile: null,
                      loraFile: "",
                      error: null
                    },
                    logPath: "",
                    modelsRootDir: "",
                    hfTokenConfigured: false
                  }
                }
              }
              return { ok: true, platform: "electron", models: [], git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] } }
            },
            onIdeEvent: () => () => {}
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle
            yield* play.click(Locator.testId("bare-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-local-model-unsupported")).toExist()
            yield* play
              .expect(
                Locator.text(
                  "Requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM. OpenAgents Cloud remains available."
                )
              )
              .toExist()
            yield* play
              .expect(Locator.testId("bare-local-model-download-btn"))
              .toHaveAttribute("aria-disabled", "true")
          }).pipe(Effect.provide(testLayer))

          // Part 2: Web, iOS, and Android hosts render ZERO Psionic download/local-model controls
          for (const host of ["web", "ios", "android"] as const) {
            resetBareNativeBridgeForTests()
            document.documentElement.removeAttribute("data-desktop-host")
            if (host === "ios" || host === "android") {
              document.documentElement.setAttribute("data-mobile-os", host)
            } else {
              document.documentElement.removeAttribute("data-mobile-os")
            }
            const invokedMethods: Array<string> = []
            win["__oaIdeBridge"] = {
              platform: host,
              invokeIde: async (method: string) => {
                invokedMethods.push(method)
                return {
                  ok: true,
                  platform: host,
                  models: [
                    { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 }
                  ],
                  git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] }
                }
              },
              onIdeEvent: () => () => {}
            }

            yield* Effect.gen(function* () {
              const play = yield* HtmlPlay.make(BareApp, {})
              // Signed-out login screen on Web/iOS/Android MUST NEVER show Electron local-only button
              dispatchBareWorkerEvent({ kind: "auth", state: "signed_out" })
              yield* TestHost.settle
              yield* play.expect(Locator.testId("bare-login-gate")).toExist()
              yield* play.expect(Locator.testId("bare-local-only-btn")).toBeAbsent()

              signInTestAccount()
              yield* TestHost.settle
              // Ensure sidebar is open on mobile narrow mode before clicking account menu
              if (play.root.all(Locator.testId("bare-sidebar")).length === 0) {
                yield* play.click(Locator.testId("bare-sidebar-toggle"))
                yield* TestHost.settle
              }
              yield* play.click(Locator.testId("bare-account-menu-trigger"))
              yield* TestHost.settle
              yield* play.click(Locator.testId("account-menu-item-settings"))
              yield* TestHost.settle

              yield* play.expect(Locator.testId("bare-settings-view")).toExist()
              yield* play.expect(Locator.testId("bare-settings-local-models")).toBeAbsent()
              yield* play.expect(Locator.testId("bare-local-model-download-btn")).toBeAbsent()
              yield* play.expect(Locator.testId("bare-local-model-variant-select")).toBeAbsent()
              yield* play.expect(Locator.testId("bare-local-model-dspark")).toBeAbsent()
              yield* play.expect(Locator.text("Local Models (Psionic)")).toBeAbsent()
              yield* play.expect(Locator.testId("bare-settings-inference-viewer")).toBeAbsent()
              yield* play.expect(Locator.testId("bare-settings-inference-viewer-mode")).toBeAbsent()
              yield* play.click(Locator.testId("bare-settings-back"))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("bare-header-inference-btn")).toBeAbsent()
              dispatchBareToggleInferenceHud()
              yield* TestHost.settle
              yield* play.expect(Locator.testId("bare-inference-hud-pane")).toBeAbsent()
              assert.strictEqual(
                invokedMethods.some((m) => m.startsWith("localModel")),
                false,
                `Host "${host}" must never invoke localModel* IPC methods`
              )
              assert.strictEqual(
                invokedMethods.some((m) => m.startsWith("inferenceViewer")),
                false,
                `Host "${host}" must never invoke inferenceViewer* IPC methods`
              )
            }).pipe(Effect.provide(testLayer))
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              resetBareNativeBridgeForTests()
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
              if (prevMobileAttr === null) document.documentElement.removeAttribute("data-mobile-os")
              else document.documentElement.setAttribute("data-mobile-os", prevMobileAttr)
            })
          )
        )
      })
  )

  it.effect(
    "supports Electron signed-out local_only mode, DSpark 1-click install/toggle/remove UI, live telemetry readout, and Sign in for Cloud upgrade",
    () =>
      Effect.gen(function* () {
        const makeLocalSnap = (
          overrides: Partial<BareLocalModelSnapshot> = {}
        ): BareLocalModelSnapshot => ({
          hardware: {
            probed: true,
            supported: true,
            verdict: "LM_HW_OK",
            reason: "Apple Silicon Metal ready (128 GB unified memory).",
            backend: "metal",
            deviceName: "Apple M5 Max",
            unifiedMemory: true,
            systemRamGB: 128,
            gpuVramTotalGB: 0,
            appleFamily: 10,
            smMajor: 0,
            smMinor: 0,
            recommendedCtx: 32768,
            recommendedVariantId: "inkling-2-mini",
            freeDiskBytes: 250_000_000_000,
            binaryAvailable: true,
            probeError: null
          },
          activeVariantId: "inkling-2-mini",
          selectedVariantId: "inkling-2-mini",
          contextTokens: 0,
          effectiveContextTokens: 32768,
          reasoningEffort: "medium",
          prewarm: true,
          variants: [
            {
              id: "inkling-2-mini",
              name: "Inkling 2 Mini (IQ4_NL)",
              shortLabel: "IQ4_NL (32 GB Mac / 8 GB CUDA)",
              quantization: "IQ4_NL",
              fileName: "Inkling-2-Mini-IQ4_NL.gguf",
              expectedBytes: 17_627_940_768,
              minRamGB: 32,
              minVramGB: 8,
              isCustom: false,
              baseVariantId: null,
              requiresHFToken: false,
              overlayKind: null,
              state: "not_installed",
              installed: false,
              supportedOnHardware: true,
              hardwareReason: "Apple Silicon Metal ready.",
              downloadedBytes: 0,
              totalBytes: 17_627_940_768,
              verifyPct: 0,
              error: null
            }
          ],
          download: {
            active: false,
            variantId: null,
            phase: "idle",
            downloadedBytes: 0,
            totalBytes: 0,
            pct: 0,
            bytesPerSec: 0,
            etaSeconds: null,
            verifyPct: 0
          },
          verifyPct: 0,
          dspark: {
            enabled: false,
            installed: false,
            active: false,
            state: "not_installed",
            fileName: "mtp.safetensors",
            expectedBytes: 635_801_416,
            downloadedBytes: 0,
            verifyPct: 0,
            sha256: "7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2",
            description: "Optional DSpark MTP speculative draft head for Inkling 2 Mini",
            error: null
          },
          server: {
            state: "idle",
            port: null,
            baseUrl: null,
            engine: null,
            ctx: null,
            modelId: null,
            modelFile: null,
            loraFile: "",
            dsparkActive: false,
            error: null
          },
          telemetry: null,
          logPath: "/tmp/psionic-inkling-serve.log",
          modelsRootDir: "/tmp/models",
          hfTokenConfigured: false,
          ...overrides
        })

        const submitted: Array<string> = []
        const spy: BareTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeBareTestLayer(submitted, { spy })
        resetBareNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")

        let currentSnap = makeLocalSnap()
        const postedMessages: Array<Record<string, unknown>> = []
        const ideCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> | undefined }> = []
        const ideListeners = new Set<(event: unknown) => void>()
        const emitIdeEvent = (ev: unknown) => {
          for (const listener of ideListeners) listener(ev)
        }

        document.documentElement.setAttribute("data-desktop-host", "electron")
        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          if (typeof payload === "object" && payload !== null) {
            postedMessages.push(payload as Record<string, unknown>)
          }
        }
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, params })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/workspace/openagents",
                prefs: {
                  selectedModel: "google/gemini-4-neon",
                  panelOpen: false,
                  activePanelTab: "review",
                  panelWidth: 440,
                  notificationsEnabled: true,
                  interactiveApprovals: false
                },
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
                  {
                    id: "psionic/inkling-2-mini",
                    name: "Inkling 2 Mini (Local · $0)",
                    contextLimit: 32768,
                    outputLimit: 8192,
                    local: true,
                    ready: currentSnap.variants[0]?.installed ?? false
                  }
                ],
                localModel: currentSnap,
                git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] }
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelStartDownload") {
              currentSnap = makeLocalSnap({
                ...currentSnap,
                variants: [
                  {
                    ...currentSnap.variants[0]!,
                    state: "downloading",
                    installed: false,
                    downloadedBytes: 7_403_735_122,
                    verifyPct: 0
                  }
                ],
                download: {
                  active: true,
                  variantId: "inkling-2-mini",
                  phase: "downloading",
                  downloadedBytes: 7_403_735_122,
                  totalBytes: 17_627_940_768,
                  pct: 42,
                  bytesPerSec: 84_200_000,
                  etaSeconds: 121,
                  verifyPct: 0
                }
              })
              return { ok: true, started: true, snapshot: currentSnap }
            }
            if (method === "localModelPauseDownload") {
              currentSnap = makeLocalSnap({
                ...currentSnap,
                variants: [
                  {
                    ...currentSnap.variants[0]!,
                    state: "paused",
                    installed: false,
                    downloadedBytes: 7_403_735_122,
                    verifyPct: 0
                  }
                ],
                download: {
                  active: false,
                  variantId: "inkling-2-mini",
                  phase: "paused",
                  downloadedBytes: 7_403_735_122,
                  totalBytes: 17_627_940_768,
                  pct: 42,
                  bytesPerSec: 0,
                  etaSeconds: null,
                  verifyPct: 0
                }
              })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelCancelDownload") {
              currentSnap = makeLocalSnap({
                ...currentSnap,
                variants: [
                  {
                    ...currentSnap.variants[0]!,
                    state: "not_installed",
                    installed: false,
                    downloadedBytes: 0,
                    verifyPct: 0
                  }
                ],
                download: {
                  active: false,
                  variantId: null,
                  phase: "idle",
                  downloadedBytes: 0,
                  totalBytes: 0,
                  pct: 0,
                  bytesPerSec: 0,
                  etaSeconds: null,
                  verifyPct: 0
                }
              })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelDownloadDspark") {
              currentSnap = makeLocalSnap({
                ...currentSnap,
                dspark: {
                  ...currentSnap.dspark,
                  enabled: true,
                  installed: true,
                  active: true,
                  state: "ready",
                  downloadedBytes: 635_801_416,
                  verifyPct: 100
                },
                server: { ...currentSnap.server, state: "ready", engine: "psionic-metal", dsparkActive: true }
              })
              return { ok: true, started: true, snapshot: currentSnap }
            }
            if (method === "localModelToggleDspark") {
              const enabled = Boolean(params?.["enabled"])
              currentSnap = makeLocalSnap({
                ...currentSnap,
                dspark: {
                  ...currentSnap.dspark,
                  enabled,
                  active: enabled && currentSnap.dspark.installed
                },
                server: { ...currentSnap.server, dsparkActive: enabled && currentSnap.dspark.installed }
              })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelDeleteDspark") {
              currentSnap = makeLocalSnap({
                ...currentSnap,
                dspark: {
                  ...currentSnap.dspark,
                  installed: false,
                  active: false,
                  state: "not_installed",
                  downloadedBytes: 0,
                  verifyPct: 0
                },
                server: { ...currentSnap.server, dsparkActive: false }
              })
              return { ok: true, snapshot: currentSnap }
            }
            return { ok: true, snapshot: currentSnap }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          // Stay signed out on Electron -> bareLocalModelSubscription MUST still fetch localModelGetState
          dispatchBareWorkerEvent({ kind: "auth", state: "signed_out" })
          yield* TestHost.settle

          assert.ok(
            ideCalls.some((c) => c.method === "localModelGetState"),
            "Electron login screen must fetch localModelGetState before sign-in"
          )
          yield* play.expect(Locator.testId("bare-login-gate")).toExist()
          yield* play.expect(Locator.testId("bare-local-only-btn")).toExist()
          yield* play
            .expect(Locator.testId("bare-local-only-btn"))
            .toHaveText("Skip sign-in and use local only")

          // Click bottom skip text link before base weights are installed -> lands on Home screen with centered guided download widget (NOT Settings)
          yield* play.click(Locator.testId("bare-local-only-btn"))
          yield* TestHost.settle

          yield* play.expect(Locator.testId("bare-login-gate")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-settings-view")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-home-local-setup")).toExist()
          yield* play
            .expect(Locator.testId("bare-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "ready_to_download")
          yield* play.expect(Locator.testId("bare-home-local-steps")).toExist()
          yield* play
            .expect(Locator.testId("bare-home-local-hardware"))
            .toHaveText(/Apple M5 Max/)
          yield* play.expect(Locator.testId("bare-home-local-download-btn")).toExist()
          // Suppress duplicate base-model banner above composer while centered widget is showing
          yield* play.expect(Locator.testId("bare-local-download-banner")).toBeAbsent()
          assert.ok(
            postedMessages.some((m) => m["method"] === "setModel" && m["model"] === "psionic/inkling-2-mini"),
            "Entering local_only must select psionic/inkling-2-mini"
          )
          assert.ok(
            postedMessages.some((m) => m["method"] === "enterLocalOnly"),
            "Entering local_only must notify native host"
          )
          // Zero WorkOS/Convex hydration or credits RPCs in local_only mode
          assert.strictEqual(spy.hydrateCalls.length, 0)
          assert.strictEqual(
            postedMessages.some((m) => m["method"] === "creditsStatus" || m["method"] === "authSyncToken"),
            false
          )

          // Start download directly from the centered home widget -> shows guided live progress + Pause/Cancel
          yield* play.click(Locator.testId("bare-home-local-download-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelStartDownload"))
          yield* play
            .expect(Locator.testId("bare-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "downloading")
          yield* play.expect(Locator.testId("bare-home-local-progress-pct")).toHaveText("42%")
          yield* play.expect(Locator.testId("bare-home-local-pause-btn")).toExist()
          yield* play.expect(Locator.testId("bare-local-download-banner")).toBeAbsent()

          // Pause & Cancel inside the centered home widget
          yield* play.click(Locator.testId("bare-home-local-pause-btn"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("bare-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "paused")
          yield* play.expect(Locator.testId("bare-home-local-resume-btn")).toExist()
          yield* play.click(Locator.testId("bare-home-local-cancel-btn"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("bare-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "ready_to_download")

          // Unsupported hardware renders clear explanation + primary Sign in CTA inside the centered home widget
          emitIdeEvent({
            kind: "local_model",
            snapshot: makeLocalSnap({
              ...currentSnap,
              hardware: {
                ...currentSnap.hardware,
                supported: false,
                verdict: "LM_HW_UNSUPPORTED",
                reason: "Requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM."
              }
            })
          })
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("bare-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "unsupported")
          yield* play.expect(Locator.testId("bare-home-local-unsupported")).toExist()
          yield* play.expect(Locator.testId("bare-home-local-signin-primary-btn")).toExist()
          // Restore supported snapshot and open Local settings via footer link
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle
          yield* play.click(Locator.testId("bare-home-local-settings-link"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-settings-view")).toExist()
          yield* play.expect(Locator.testId("bare-settings-local-models")).toExist()

          // Settings -> Account shows "Sign in for Cloud Models & Sync" button in local_only mode
          yield* play.expect(Locator.testId("bare-settings-signin-btn")).toExist()
          yield* play
            .expect(Locator.testId("bare-settings-signin-btn"))
            .toHaveText("Sign in for Cloud Models & Sync")

          // Verify DSpark switch starts OFF while not installed (never falsely checked)
          yield* play.expect(Locator.testId("bare-local-model-dspark")).toExist()
          yield* play.expect(Locator.testId("bare-local-model-dspark-install-btn")).toExist()
          yield* play
            .expect(Locator.testId("bare-local-model-dspark-switch"))
            .toHaveAttribute("aria-checked", "false")

          // Verify DSpark download while base model is paused does NOT clobber Model Variant progress or Resume button
          emitIdeEvent({
            kind: "local_model",
            snapshot: makeLocalSnap({
              ...currentSnap,
              variants: [
                {
                  ...currentSnap.variants[0]!,
                  state: "paused",
                  installed: false,
                  downloadedBytes: 524_288_000,
                  verifyPct: 0
                }
              ],
              download: {
                active: true,
                variantId: "dspark-mtp",
                phase: "downloading",
                downloadedBytes: 47_600_000,
                totalBytes: 635_801_416,
                pct: 7,
                bytesPerSec: 12_000_000,
                etaSeconds: 49,
                verifyPct: 0
              },
              dspark: {
                ...currentSnap.dspark,
                installed: false,
                active: false,
                state: "downloading",
                downloadedBytes: 47_600_000,
                verifyPct: 0
              }
            })
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-local-model-resume-btn")).toExist()
          yield* play.expect(Locator.testId("bare-local-model-pause-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-local-model-dspark-progress")).toExist()
          yield* play.expect(Locator.text("Paused · 524.3 MB / 17.63 GB (3%)")).toExist()
          // Composer banner labels DSpark download explicitly instead of Inkling 2 Mini
          yield* play.click(Locator.testId("bare-settings-back"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("bare-local-download-banner"))
            .toHaveText(/Downloading Fast Decode \(DSpark\)…/)
          // Return to Settings and restore idle snapshot before 1-click Install DSpark
          yield* play.click(Locator.testId("bare-local-composer-settings-btn"))
          yield* TestHost.settle
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle

          // Verify DSpark 1-click Install -> Active badge -> live telemetry readout -> Switch OFF -> Remove DSpark
          yield* play.click(Locator.testId("bare-local-model-dspark-install-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelDownloadDspark"))
          yield* play.expect(Locator.testId("bare-local-model-dspark-badge")).toHaveText("Active")
          yield* play.expect(Locator.testId("bare-local-model-dspark-remove-btn")).toExist()

          // Push live Psionic turn telemetry via IDE_EVENT -> verify formatted readout
          currentSnap = makeLocalSnap({
            ...currentSnap,
            variants: [
              {
                ...currentSnap.variants[0]!,
                state: "ready",
                installed: true,
                downloadedBytes: 17_627_940_768,
                verifyPct: 100
              }
            ],
            telemetry: {
              decodeTokPerSec: 142.0,
              promptTokens: 2000,
              cachedTokens: 1880,
              cacheHitRate: 0.94,
              completionTokens: 180,
              reasoningTokens: 42,
              prefillMs: 120,
              decodeMs: 1267,
              elapsedMs: 1387,
              dsparkActive: true,
              costUsd: 0,
              atMs: 1_796_050_000_000
            }
          })
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("bare-local-model-telemetry"))
            .toHaveText("Last turn: 142.0 tok/s · 94% prefix cache hit · $0.00 · DSpark")

          // Toggle DSpark switch OFF -> invokes localModelToggleDspark({ enabled: false })
          yield* play.click(Locator.testId("bare-local-model-dspark-switch"))
          yield* TestHost.settle
          assert.ok(
            ideCalls.some(
              (c) => c.method === "localModelToggleDspark" && c.params?.["enabled"] === false
            )
          )
          yield* play.expect(Locator.testId("bare-local-model-dspark-badge")).toHaveText("Installed (Off)")

          // While server is restarting (starting), DSpark switch is disabled to avoid dropped toggles
          emitIdeEvent({
            kind: "local_model",
            snapshot: makeLocalSnap({
              ...currentSnap,
              server: { ...currentSnap.server, state: "starting" }
            })
          })
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("bare-local-model-dspark-switch"))
            .toHaveAttribute("disabled", "")
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle

          // Click Remove DSpark -> invokes localModelDeleteDspark
          yield* play.click(Locator.testId("bare-local-model-dspark-remove-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelDeleteDspark"))
          yield* play.expect(Locator.testId("bare-local-model-dspark-install-btn")).toExist()

          // Return to Chat in local_only mode -> installed weights clear the centered setup widget & chat works offline with zero cloud writes or $0 claim gate
          yield* play.click(Locator.testId("bare-settings-back"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-home-local-setup")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-claim-credits-gate")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-sidebar-credits-amount")).toHaveText("$0.00 (Local)")

          // Selecting a Cloud model in local_only mode displays inline sign-in / switch-to-local CTA and blocks black-holing
          yield* play.click(Locator.testId("bare-model-trigger"))
          yield* TestHost.settle
          yield* play.click(Locator.testId("model-picker-row-google/gemini-4-neon"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-local-cloud-auth-banner")).toExist()
          yield* play
            .expect(Locator.testId("bare-local-cloud-auth-banner"))
            .toHaveText(/Sign in to run Gemini 4 Neon on OpenAgents Cloud/)
          yield* play.type(Locator.testId("bare-input"), "Refactor foo.ts locally")
          yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")
          // Clicking "Use Inkling 2 Mini ($0)" switches back to local and preserves the user's draft
          yield* play.click(Locator.testId("bare-local-cloud-switch-local-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-local-cloud-auth-banner")).toBeAbsent()
          yield* play.click(Locator.testId("bare-submit"))
          yield* TestHost.settle
          assert.deepStrictEqual(submitted, ["Refactor foo.ts locally"])
          dispatchBareWorkerEvent({ kind: "reply", text: "Done offline with Inkling 2 Mini." })
          dispatchBareWorkerEvent({
            kind: "ended",
            ending: "finished",
            text: "Done offline with Inkling 2 Mini."
          })
          yield* TestHost.settle
          yield* play.expect(Locator.text("Done offline with Inkling 2 Mini.")).toExist()
          assert.strictEqual(spy.savedUserMessages.length, 0)
          assert.strictEqual(spy.savedAssistantTurns.length, 0)

          // Start New Chat and switch back to offline conversation via sidebar
          yield* play.click(Locator.testId("bare-new-chat"))
          yield* TestHost.settle
          yield* play.expect(Locator.text("Done offline with Inkling 2 Mini.")).toBeAbsent()
          yield* play.click(HtmlLocator.role("button", { name: "Refactor foo.ts locally" }))
          yield* TestHost.settle
          yield* play.expect(Locator.text("Done offline with Inkling 2 Mini.")).toExist()

          // Account menu in local_only mode exposes "Sign in for Cloud Models & Sync" -> returns to login gate
          yield* play.click(Locator.testId("bare-account-menu-trigger"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("account-menu-item-sign-in")).toExist()
          yield* play.click(Locator.testId("account-menu-item-sign-in"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-login-gate")).toExist()
          assert.ok(postedMessages.some((m) => m["method"] === "exitLocalOnly"))
        }).pipe(
          Effect.provide(testLayer),
          Effect.ensuring(
            Effect.sync(() => {
              resetBareNativeBridgeForTests()
              if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
              else win["__oaDesktopPostMessage"] = prevOverride
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
            })
          )
        )
      })
  )

  it.effect(
    "renders OpenCode-style composer model picker with search, favorites, /model command, shortcut, and inline local weights download banner",
    () =>
      Effect.gen(function* () {
        resetBareNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        document.documentElement.setAttribute("data-desktop-host", "electron")
        try {
          window.localStorage?.removeItem?.("oa.modelPicker.favorites.v1")
          window.localStorage?.removeItem?.("oa.modelPicker.recent.v1")
        } catch {
          // ignore
        }

        const postedMessages: Array<Record<string, unknown>> = []
        const ideCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> }> = []
        const ideListeners = new Set<(event: unknown) => void>()
        const emitIdeEvent = (event: unknown) => {
          for (const listener of ideListeners) listener(event)
        }

        let currentSnap: BareLocalModelSnapshot = {
          hardware: {
            probed: true,
            supported: true,
            verdict: "ok",
            reason: "Apple M5 Max unified memory ready.",
            backend: "metal",
            deviceName: "Apple M5 Max",
            unifiedMemory: true,
            systemRamGB: 128,
            gpuVramTotalGB: 0,
            appleFamily: 10,
            smMajor: 0,
            smMinor: 0,
            recommendedCtx: 32768,
            recommendedVariantId: "inkling-2-mini",
            freeDiskBytes: 250_000_000_000,
            binaryAvailable: true,
            probeError: null
          },
          activeVariantId: "inkling-2-mini",
          selectedVariantId: "inkling-2-mini",
          contextTokens: 0,
          effectiveContextTokens: 32768,
          reasoningEffort: "medium",
          prewarm: true,
          variants: [
            {
              id: "inkling-2-mini",
              name: "Inkling 2 Mini (IQ4_NL)",
              shortLabel: "IQ4_NL (32 GB Mac / 8 GB CUDA)",
              quantization: "IQ4_NL",
              fileName: "Inkling-2-Mini-IQ4_NL.gguf",
              expectedBytes: 17_627_940_768,
              minRamGB: 32,
              minVramGB: 8,
              isCustom: false,
              baseVariantId: null,
              requiresHFToken: false,
              overlayKind: null,
              state: "not_installed",
              installed: false,
              supportedOnHardware: true,
              hardwareReason: "Apple Silicon Metal ready.",
              downloadedBytes: 0,
              totalBytes: 17_627_940_768,
              verifyPct: 0,
              error: null
            }
          ],
          download: {
            active: false,
            variantId: null,
            phase: "idle",
            downloadedBytes: 0,
            totalBytes: 0,
            pct: 0,
            bytesPerSec: 0,
            etaSeconds: null,
            verifyPct: 0
          },
          verifyPct: 0,
          dspark: {
            enabled: true,
            installed: false,
            active: false,
            state: "not_installed",
            fileName: "mtp.safetensors",
            expectedBytes: 635_801_416,
            downloadedBytes: 0,
            verifyPct: 0,
            sha256: "7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2",
            description: "Optional DSpark MTP speculative draft head for Inkling 2 Mini",
            error: null
          },
          server: {
            state: "idle",
            port: null,
            baseUrl: null,
            engine: null,
            ctx: null,
            modelId: null,
            modelFile: null,
            loraFile: "",
            dsparkActive: false,
            error: null
          },
          telemetry: null,
          logPath: "/tmp/psionic-inkling-serve.log",
          modelsRootDir: "/tmp/psionic-models",
          hfTokenConfigured: false
        }

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                platform: "electron",
                cwd: "/Users/alice/work/openagents",
                prefs: {
                  selectedModel: "google/gemini-4-neon",
                  interactiveApprovals: false
                },
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
                  { id: "google/gemini-4-carbon", name: "Gemini 4 Carbon", contextLimit: 1_000_000, outputLimit: 65_536 },
                  {
                    id: "psionic/inkling-2-mini",
                    name: "Inkling 2 Mini (Local · $0)",
                    contextLimit: 32_768,
                    outputLimit: 8_192,
                    local: true,
                    ready: currentSnap.variants[0]!.installed
                  }
                ],
                localModel: currentSnap
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelStartDownload") {
              currentSnap = {
                ...currentSnap,
                download: {
                  active: true,
                  variantId: "inkling-2-mini",
                  phase: "downloading",
                  downloadedBytes: 7_403_735_122,
                  totalBytes: 17_627_940_768,
                  pct: 42,
                  bytesPerSec: 120_000_000,
                  etaSeconds: 85,
                  verifyPct: 0
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            return { ok: true, snapshot: currentSnap }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          postedMessages.push(rec)
          const method = String(rec["method"] ?? "")
          const id = String(rec["id"] ?? "")
          if (method === "getAuth") {
            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_picker",
              email: "chris@openagents.com",
              label: "Christopher David"
            })
            return
          }
          if (method === "creditsStatus") {
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true, balanceUsdMicros: 50_000_000, starterClaimed: true })
            })
          }
        }

        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          yield* TestHost.settle

          // 1. Composer shows the OpenCode-style model chip next to the working dir picker.
          yield* play.expect(Locator.testId("bare-model-trigger")).toExist()
          yield* play.expect(Locator.testId("bare-model-trigger")).toHaveText("Google/Gemini 4 Neon")

          // 2. Clicking the trigger opens the searchable grouped model picker dialog.
          yield* play.click(Locator.testId("bare-model-trigger"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toExist()
          yield* play.expect(Locator.testId("model-picker-section-provider:google")).toExist()
          yield* play.expect(Locator.testId("model-picker-section-provider:psionic")).toExist()

          // 3. Favoriting Inkling 2 Mini pins it into the Favorites section without closing the dialog.
          yield* play.click(Locator.testId("model-picker-fav-psionic/inkling-2-mini"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("model-picker-section-favorite")).toExist()
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toExist()

          // 4. Searching narrows to matching models (compact query works too).
          yield* play.type(Locator.testId("model-picker-search"), "2mini")
          yield* TestHost.settle
          yield* play.expect(Locator.testId("model-picker-row-psionic/inkling-2-mini")).toExist()
          yield* play.expect(Locator.testId("model-picker-row-google/gemini-4-neon")).toBeAbsent()
          yield* play.expect(Locator.testId("model-picker-details")).toHaveText(/Apple M5 Max/)
          yield* play.expect(Locator.testId("model-picker-download-local-btn")).toExist()

          // 5. Clicking Inkling 2 Mini selects it, syncs setModel, closes dialog, and shows inline download banner.
          yield* play.click(Locator.testId("model-picker-row-psionic/inkling-2-mini"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-model-trigger")).toHaveText(/Inkling 2 Mini/)
          assert.ok(
            postedMessages.some(
              (m) => m["method"] === "setModel" && m["model"] === "psionic/inkling-2-mini"
            )
          )
          yield* play.expect(Locator.testId("bare-local-download-banner")).toExist()
          yield* play.expect(Locator.testId("bare-local-composer-download-btn")).toExist()

          // 6. Clicking inline Download kicks off localModelStartDownload and shows live progress.
          yield* play.click(Locator.testId("bare-local-composer-download-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelStartDownload"))
          yield* play.expect(Locator.testId("bare-local-download-banner")).toHaveText(/42%/)
          yield* play.expect(Locator.testId("bare-local-composer-pause-btn")).toExist()

          // 7. Typing /model opens the picker without submitting a prompt.
          yield* play.type(Locator.testId("bare-input"), "/model")
          yield* play.click(Locator.testId("bare-submit"))
          yield* TestHost.settle
          assert.deepStrictEqual(submitted, [])
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toExist()

          // 8. Clicking the Manage (sliders) button opens Settings with Local Models visible.
          yield* play.click(Locator.testId("model-picker-manage-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-settings-view")).toExist()
          yield* play.expect(Locator.testId("bare-settings-local-models")).toExist()

          // 9. Returning to chat and dispatching Electron menu shortcut opens the picker.
          yield* play.click(Locator.testId("bare-settings-back"))
          yield* TestHost.settle
          dispatchBareOpenModelPicker()
          yield* TestHost.settle
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toExist()
        }).pipe(
          Effect.provide(testLayer),
          Effect.ensuring(
            Effect.sync(() => {
              resetBareNativeBridgeForTests()
              try {
                window.localStorage?.removeItem?.("oa.modelPicker.favorites.v1")
                window.localStorage?.removeItem?.("oa.modelPicker.recent.v1")
              } catch {
                // ignore
              }
              if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
              else win["__oaDesktopPostMessage"] = prevOverride
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
            })
          )
        )
      })
  )

  it.effect(
    "toggles Electron 3D Inference HUD via pill & Cmd/Ctrl+Shift+I, streams live micro-readout, subscribes on open, and disposes + unsubscribes on close, Settings, Teams, and mode=off (#14217)",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const proto = HTMLElement.prototype as unknown as {
          showPopover?: () => void
          hidePopover?: () => void
        }
        const hadShowPopover = "showPopover" in proto
        const hadHidePopover = "hidePopover" in proto
        if (!hadShowPopover) proto.showPopover = () => {}
        if (!hadHidePopover) proto.hidePopover = () => {}
        const ideListeners = new Set<(ev: unknown) => void>()
        const ideCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> }> = []
        let prefs: InferenceViewerPrefs = {
          mode: "manual",
          widthPx: 460,
          accentMode: "cyan",
          defaultTier: 1
        }
        let mountCount = 0
        let disposeCount = 0

        const flushDom = () =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                setTimeout(resolve, 30)
              })
          )

        const rootEl = document.createElement("div")
        document.body.appendChild(rootEl)
        const q = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
          rootEl.querySelector<T>(`[data-testid="${testId}"]`)

        document.documentElement.setAttribute("data-desktop-host", "electron")
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                inferenceViewer: prefs,
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ],
                git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] }
              }
            }
            if (method === "inferenceViewerSetSubscribed") {
              return {
                ok: true,
                subscribed: params?.["subscribed"] === true,
                wantTensorProbe: params?.["wantTensorProbe"] === true,
                frame: null
              }
            }
            if (method === "inferenceViewerSetPrefs") {
              prefs = {
                mode: (params?.["mode"] as InferenceViewerPrefs["mode"] | undefined) ?? prefs.mode,
                widthPx: typeof params?.["widthPx"] === "number" ? params["widthPx"] : prefs.widthPx,
                accentMode:
                  (params?.["accentMode"] as InferenceViewerPrefs["accentMode"] | undefined) ??
                  prefs.accentMode,
                defaultTier:
                  (params?.["defaultTier"] as InferenceViewerPrefs["defaultTier"] | undefined) ??
                  prefs.defaultTier
              }
              return { ok: true, inferenceViewer: prefs }
            }
            return { ok: true }
          },
          onIdeEvent: (listener: (ev: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        __setInferenceHudLoaderForTests(async () => {
          const real = await import("../client/inference-hud/index.ts")
          return {
            mountInferenceHud: async (container, bridge) => {
              mountCount += 1
              const mounted = await real.mountInferenceHud(container, bridge)
              return {
                ...mounted,
                dispose: async () => {
                  disposeCount += 1
                  await mounted.dispose()
                }
              }
            }
          }
        })

        const submitted: Array<string> = []
        const browserLayer = makeBareTestLayer(submitted, { useBrowserHost: true })

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
            signInTestAccount()
            yield* flushDom()

            // Header toggle pill renders on Electron; pane starts closed
            assert.ok(q("bare-header-inference-btn"))
            assert.strictEqual(q("bare-inference-hud-pane"), null)
            assert.strictEqual(mountCount, 0)

            // Click header toggle pill -> opens right pane in inference mode, subscribes, lazy-mounts HUD
            q("bare-header-inference-btn")!.click()
            yield* flushDom()

            assert.ok(q("bare-right-pane"))
            assert.ok(q("bare-inference-hud-pane"))
            assert.ok(q("inference-hud-host"))
            assert.ok(q("inference-hud-canvas"))
            assert.strictEqual(mountCount, 1)
            assert.strictEqual(disposeCount, 0)
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "inferenceViewerSetSubscribed" &&
                  c.params?.["subscribed"] === true &&
                  c.params?.["wantTensorProbe"] === true
              )
            )

            // Live telemetry frames drive header micro-readout (PREFILL -> THINKING -> 42.3 t/s) and HUD
            const prefillFrame: InferenceTelemetryFrame = createIdleInferenceTelemetryFrame({
              seq: 1,
              providerId: "psionic",
              modelId: "psionic/inkling-2-mini",
              phase: "prefill",
              provenance: "live_runtime_telemetry",
              runtime: { promptTokens: 4096, cachedTokens: 3200, cacheHitRate: 0.781, ctxLimit: 32768 }
            })
            dispatchBareInferenceTelemetry(prefillFrame)
            yield* flushDom()
            assert.strictEqual(q("bare-header-inference-readout")?.textContent, "PREFILL")
            assert.strictEqual(q("inference-hud-phase")?.textContent, "PREFILL")
            assert.strictEqual(q("inference-hud-provenance")?.textContent, "LIVE RUNTIME TELEMETRY")

            const thinkingFrame = createIdleInferenceTelemetryFrame({
              seq: 2,
              providerId: "psionic",
              modelId: "psionic/inkling-2-mini",
              phase: "reasoning",
              provenance: "live_runtime_telemetry",
              runtime: { promptTokens: 4096, cachedTokens: 3200, cacheHitRate: 0.781, instantTokPerSec: 0 }
            })
            dispatchBareInferenceTelemetry(thinkingFrame)
            yield* flushDom()
            assert.strictEqual(q("bare-header-inference-readout")?.textContent, "THINKING")

            const streamFrame = createIdleInferenceTelemetryFrame({
              seq: 3,
              providerId: "psionic",
              modelId: "psionic/inkling-2-mini",
              phase: "streaming",
              provenance: "live_runtime_telemetry",
              runtime: {
                promptTokens: 4096,
                cachedTokens: 3200,
                cacheHitRate: 0.781,
                instantTokPerSec: 42.3,
                lastItlMs: 23,
                dsparkActive: true
              }
            })
            dispatchBareInferenceTelemetry(streamFrame)
            yield* flushDom()
            assert.strictEqual(q("bare-header-inference-readout")?.textContent, "42.3 t/s")

            // Clicking Tier 3 inside HUD updates truthfulness badge to SCHEMATIC and persists defaultTier
            const tier3Btn = q<HTMLButtonElement>("inference-hud-tier-3")
            assert.ok(tier3Btn)
            tier3Btn.click()
            yield* flushDom()
            assert.strictEqual(
              q("inference-hud-provenance")?.textContent,
              "SCHEMATIC · TELEMETRY-DRIVEN"
            )
            assert.ok(
              ideCalls.some(
                (c) => c.method === "inferenceViewerSetPrefs" && c.params?.["defaultTier"] === 3
              )
            )

            // Cmd/Ctrl+Shift+I shortcut closes pane -> disposes host and unsubscribes immediately
            const unsubCountBefore = ideCalls.filter(
              (c) =>
                c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
            ).length
            dispatchBareToggleInferenceHud()
            yield* flushDom()
            assert.strictEqual(q("bare-inference-hud-pane"), null)
            assert.strictEqual(disposeCount, 1)
            const unsubCountAfterClose = ideCalls.filter(
              (c) =>
                c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
            ).length
            assert.strictEqual(unsubCountAfterClose, unsubCountBefore + 1)

            // Cmd/Ctrl+Shift+I reopens pane -> mounts again
            dispatchBareToggleInferenceHud()
            yield* flushDom()
            assert.ok(q("bare-inference-hud-pane"))
            assert.strictEqual(mountCount, 2)

            // Switching to Settings view immediately disposes HUD and unsubscribes telemetry
            q("bare-account-menu-trigger")!.click()
            yield* flushDom()
            q("account-menu-item-settings")!.click()
            yield* flushDom()
            assert.ok(q("bare-settings-view"))
            assert.ok(q("bare-settings-inference-viewer"))
            assert.ok(q("bare-settings-inference-viewer-mode"))
            assert.strictEqual(disposeCount, 2)
            assert.strictEqual(
              ideCalls.filter(
                (c) =>
                  c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
              ).length,
              unsubCountAfterClose + 1
            )

            // Selecting "Off" in Settings persists mode="off", hides header pill, and blocks Cmd+Shift+I
            q("bare-settings-inference-viewer-mode")!.click()
            yield* flushDom()
            const offOption = Array.from(rootEl.querySelectorAll<HTMLElement>('[role="option"]')).find(
              (el) => el.textContent?.trim() === "Off"
            )
            assert.ok(offOption)
            offOption.click()
            yield* flushDom()
            assert.ok(
              ideCalls.some(
                (c) => c.method === "inferenceViewerSetPrefs" && c.params?.["mode"] === "off"
              )
            )
            q("bare-settings-back")!.click()
            yield* flushDom()
            assert.strictEqual(q("bare-header-inference-btn"), null)
            assert.strictEqual(q("bare-inference-hud-pane"), null)
            dispatchBareToggleInferenceHud()
            yield* flushDom()
            assert.strictEqual(q("bare-inference-hud-pane"), null)

            // Live inference_viewer_prefs IDE event re-enabling manual mode restores header pill
            for (const listener of ideListeners) {
              listener({
                kind: "inference_viewer_prefs",
                inferenceViewer: { ...prefs, mode: "manual" }
              })
            }
            yield* flushDom()
            assert.ok(q("bare-header-inference-btn"))

            // Re-open HUD then switch to Projects view -> immediately disposes HUD and unsubscribes
            q("bare-header-inference-btn")!.click()
            yield* flushDom()
            assert.strictEqual(mountCount, 3)
            const unsubBeforeProjects = ideCalls.filter(
              (c) =>
                c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
            ).length
            q("bare-sidebar-projects-btn")!.click()
            yield* flushDom()
            assert.strictEqual(disposeCount, 3)
            assert.strictEqual(
              ideCalls.filter(
                (c) =>
                  c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
              ).length,
              unsubBeforeProjects + 1
            )

            // Return to chat, re-open HUD, then switch to Teams view -> immediately disposes HUD and unsubscribes
            q("bare-settings-back")!.click()
            yield* flushDom()
            assert.strictEqual(mountCount, 4)
            const unsubBeforeTeams = ideCalls.filter(
              (c) =>
                c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
            ).length
            q("bare-account-menu-trigger")!.click()
            yield* flushDom()
            q("account-menu-item-teams")!.click()
            yield* flushDom()
            assert.strictEqual(disposeCount, 4)
            assert.strictEqual(
              ideCalls.filter(
                (c) =>
                  c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
              ).length,
              unsubBeforeTeams + 1
            )
          })
        ).pipe(
          Effect.provide(browserLayer),
          Effect.ensuring(
            Effect.sync(() => {
              rootEl.remove()
              if (!hadShowPopover) delete proto.showPopover
              if (!hadHidePopover) delete proto.hidePopover
              resetBareNativeBridgeForTests()
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
            })
          )
        )
      })
  )

  it.effect(
    "supports auto_on_stream without stealing composer focus, respects per-turn dismissal until next turn, and never clobbers an open subagent pane (#14217)",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const flushDom = () =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                setTimeout(resolve, 30)
              })
          )

        const rootEl = document.createElement("div")
        document.body.appendChild(rootEl)
        const q = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
          rootEl.querySelector<T>(`[data-testid="${testId}"]`)

        document.documentElement.setAttribute("data-desktop-host", "electron")
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string) => {
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                inferenceViewer: {
                  mode: "auto_on_stream",
                  widthPx: 460,
                  accentMode: "cyan",
                  defaultTier: 1
                },
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ],
                git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] }
              }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => {}
        }

        const submitted: Array<string> = []
        const browserLayer = makeBareTestLayer(submitted, { useBrowserHost: true })

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
            signInTestAccount()
            yield* flushDom()

            // Starts closed in auto_on_stream mode until a turn begins
            assert.strictEqual(q("bare-inference-hud-pane"), null)

            const composerEl = q<HTMLTextAreaElement>("bare-input")
            assert.ok(composerEl)
            composerEl.focus()
            assert.strictEqual(document.activeElement, composerEl)

            // Turn 1: submitting a prompt auto-opens Inference HUD WITHOUT stealing composer focus
            composerEl.value = "Explain MoE routing"
            composerEl.dispatchEvent(new Event("input", { bubbles: true }))
            yield* flushDom()
            composerEl.focus()
            composerEl.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
            )
            yield* flushDom()

            assert.ok(q("bare-inference-hud-pane"))
            assert.ok(q("inference-hud-host"))
            assert.strictEqual(
              document.activeElement,
              q("bare-input"),
              "auto_on_stream must never steal focus from the chat composer"
            )

            // User manually dismisses Inference HUD mid-turn -> stays closed for remainder of turn 1
            q("bare-inference-pane-close")!.click()
            yield* flushDom()
            assert.strictEqual(q("bare-inference-hud-pane"), null)

            dispatchBareWorkerEvent({ kind: "turn_started" })
            dispatchBareWorkerEvent({ kind: "thought", text: "Routing across top-8 experts" })
            dispatchBareWorkerEvent({ kind: "reply", text: "Inkling 2 Mini routes 8 of 128 experts." })
            yield* flushDom()
            assert.strictEqual(q("bare-inference-hud-pane"), null)

            // End turn 1 -> dismissal resets on next turn
            dispatchBareWorkerEvent({
              kind: "ended",
              ending: "finished",
              text: "Inkling 2 Mini routes 8 of 128 experts."
            })
            yield* flushDom()

            // Turn 2: fresh worker turn_started re-opens Inference HUD cleanly without stealing focus
            const composerAfter = q<HTMLTextAreaElement>("bare-input")
            assert.ok(composerAfter)
            composerAfter.focus()
            dispatchBareWorkerEvent({ kind: "turn_started" })
            yield* flushDom()
            assert.ok(q("bare-inference-hud-pane"))
            assert.strictEqual(document.activeElement, q("bare-input"))

            dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "Done." })
            yield* flushDom()

            // If user has Subagents pane open, starting turn 3 MUST NOT clobber Subagents pane
            dispatchBareWorkerEvent({
              kind: "subagent_update",
              subagent: {
                id: "ses_sub_keep",
                parentSessionId: "conv-1",
                agent: "general",
                title: "Keep Subagent",
                description: "Running worker",
                prompt: "Check build",
                directory: "/workspace",
                status: "running",
                startedAtMs: Date.now() - 2000,
                endedAtMs: null,
                toolCount: 1,
                currentAction: "Running tests",
                waitingPermission: false,
                reply: "",
                errorText: ""
              }
            })
            yield* flushDom()
            q("bare-right-pane-tab-subagent")!.click()
            yield* flushDom()
            assert.ok(q("bare-subagent-pane"))
            assert.strictEqual(q("bare-inference-hud-pane"), null)

            dispatchBareWorkerEvent({ kind: "turn_started" })
            yield* flushDom()
            assert.ok(q("bare-subagent-pane"))
            assert.strictEqual(q("bare-inference-hud-pane"), null)
          })
        ).pipe(
          Effect.provide(browserLayer),
          Effect.ensuring(
            Effect.sync(() => {
              rootEl.remove()
              resetBareNativeBridgeForTests()
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
            })
          )
        )
      })
  )

  it.effect(
    "unifies Inference HUD and Subagents in .oa-right-pane without stacking, clamps splitter resize (340..60%), persists width, and expands to 75% without resetting chat scroll (#14217)",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const prevInnerWidth = window.innerWidth
        const ideCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> }> = []
        let disposeCount = 0
        const flushDom = () =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                setTimeout(resolve, 30)
              })
          )

        const rootEl = document.createElement("div")
        document.body.appendChild(rootEl)
        const q = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
          rootEl.querySelector<T>(`[data-testid="${testId}"]`)

        Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true, writable: true })
        document.documentElement.setAttribute("data-desktop-host", "electron")
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                inferenceViewer: { mode: "manual", widthPx: 460, accentMode: "cyan", defaultTier: 1 },
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ],
                git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] }
              }
            }
            if (method === "inferenceViewerSetPrefs") {
              return {
                ok: true,
                inferenceViewer: {
                  mode: "manual",
                  widthPx: typeof params?.["widthPx"] === "number" ? params["widthPx"] : 460,
                  accentMode: "cyan",
                  defaultTier: 1
                }
              }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => {}
        }

        __setInferenceHudLoaderForTests(async () => {
          const real = await import("../client/inference-hud/index.ts")
          return {
            mountInferenceHud: async (container, bridge) => {
              const mounted = await real.mountInferenceHud(container, bridge)
              return {
                ...mounted,
                dispose: async () => {
                  disposeCount += 1
                  await mounted.dispose()
                }
              }
            }
          }
        })

        const submitted: Array<string> = []
        const browserLayer = makeBareTestLayer(submitted, { useBrowserHost: true })

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
            signInTestAccount()
            yield* flushDom()

            // Seed a chat message so bare-thread exists for scroll preservation verification
            const input = q<HTMLTextAreaElement>("bare-input")!
            input.value = "Hello split pane"
            input.dispatchEvent(new Event("input", { bubbles: true }))
            yield* flushDom()
            q("bare-submit")!.click()
            yield* flushDom()
            dispatchBareWorkerEvent({ kind: "reply", text: "Split pane reply." })
            dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "Split pane reply." })
            yield* flushDom()

            // Spawn 2 subagents so mode strip appears when right pane opens
            dispatchBareWorkerEvent({
              kind: "subagent_update",
              subagent: {
                id: "ses_sub_one",
                parentSessionId: "conv-1",
                agent: "general",
                title: "Alpha",
                description: "Alpha worker",
                prompt: "Task A",
                directory: "/workspace",
                status: "running",
                startedAtMs: Date.now() - 4000,
                endedAtMs: null,
                toolCount: 2,
                currentAction: "Reading",
                waitingPermission: false,
                reply: "",
                errorText: ""
              }
            })
            dispatchBareWorkerEvent({
              kind: "subagent_update",
              subagent: {
                id: "ses_sub_two",
                parentSessionId: "conv-1",
                agent: "general",
                title: "Beta",
                description: "Beta worker",
                prompt: "Task B",
                directory: "/workspace",
                status: "completed",
                startedAtMs: Date.now() - 3000,
                endedAtMs: Date.now() - 1000,
                toolCount: 1,
                currentAction: "",
                waitingPermission: false,
                reply: "Done B",
                errorText: ""
              }
            })
            yield* flushDom()

            // Open Inference HUD -> mode strip displays both tabs, ONLY inference pane is mounted
            q("bare-header-inference-btn")!.click()
            yield* flushDom()

            assert.ok(q("bare-right-pane-mode-strip"))
            assert.ok(q("bare-right-pane-tab-inference")?.textContent?.includes("Inference HUD"))
            assert.ok(q("bare-right-pane-tab-subagent")?.textContent?.includes("Subagents (2)"))
            assert.ok(q("bare-inference-hud-pane"))
            assert.strictEqual(q("bare-subagent-pane"), null)
            assert.strictEqual(rootEl.querySelectorAll('[data-testid="bare-right-pane"]').length, 1)

            // Switch to Subagents via mode strip -> disposes HUD, unsubscribes, mounts subagent pane (never both!)
            q("bare-right-pane-tab-subagent")!.click()
            yield* flushDom()
            assert.ok(q("bare-subagent-pane"))
            assert.strictEqual(q("bare-inference-hud-pane"), null)
            assert.strictEqual(disposeCount, 1)
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "inferenceViewerSetSubscribed" && c.params?.["subscribed"] === false
              )
            )

            // Switch back to Inference HUD
            q("bare-right-pane-tab-inference")!.click()
            yield* flushDom()
            assert.ok(q("bare-inference-hud-pane"))
            assert.strictEqual(q("bare-subagent-pane"), null)

            // Drag splitter left past 60% of 1200px (720px) -> clamped to 720px & persisted via inferenceViewerSetPrefs
            const splitter = q("bare-right-pane-splitter")
            assert.ok(splitter)
            splitter.dispatchEvent(
              new PointerEvent("pointerdown", {
                clientX: 740,
                button: 0,
                pointerType: "mouse",
                bubbles: true
              })
            )
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 200, bubbles: true }))
            window.dispatchEvent(new PointerEvent("pointerup", { clientX: 200, bubbles: true }))
            yield* flushDom()

            const rightPaneAfterWide = q("bare-right-pane")
            assert.ok(rightPaneAfterWide)
            assert.strictEqual(rightPaneAfterWide.getAttribute("data-width-px"), "720")
            assert.ok(
              ideCalls.some(
                (c) => c.method === "inferenceViewerSetPrefs" && c.params?.["widthPx"] === 720
              )
            )

            // Drag splitter right below 340px -> clamped to 340px & persisted
            splitter.dispatchEvent(
              new PointerEvent("pointerdown", {
                clientX: 480,
                button: 0,
                pointerType: "mouse",
                bubbles: true
              })
            )
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 1100, bubbles: true }))
            window.dispatchEvent(new PointerEvent("pointerup", { clientX: 1100, bubbles: true }))
            yield* flushDom()

            assert.strictEqual(rightPaneAfterWide.getAttribute("data-width-px"), "340")
            assert.ok(
              ideCalls.some(
                (c) => c.method === "inferenceViewerSetPrefs" && c.params?.["widthPx"] === 340
              )
            )

            // Expand / Restore widens pane to 75% without remounting or resetting bare-thread scrollTop
            const threadElBefore = q("bare-thread")
            assert.ok(threadElBefore)
            threadElBefore.scrollTop = 180

            q("bare-right-pane-expand")!.click()
            yield* flushDom()
            const paneExpanded = q("bare-right-pane")
            assert.ok(paneExpanded)
            assert.strictEqual(paneExpanded.getAttribute("data-expanded"), "true")
            assert.strictEqual(paneExpanded.style.width, "75%")
            const threadElAfterExpand = q("bare-thread")
            assert.strictEqual(threadElAfterExpand, threadElBefore)
            assert.strictEqual(threadElAfterExpand?.scrollTop, 180)

            q("bare-right-pane-expand")!.click()
            yield* flushDom()
            assert.strictEqual(paneExpanded.getAttribute("data-expanded"), "false")
            assert.strictEqual(paneExpanded.style.width, "340px")
            assert.strictEqual(threadElAfterExpand?.scrollTop, 180)
          })
        ).pipe(
          Effect.provide(browserLayer),
          Effect.ensuring(
            Effect.sync(() => {
              rootEl.remove()
              resetBareNativeBridgeForTests()
              Object.defineProperty(window, "innerWidth", {
                value: prevInnerWidth,
                configurable: true,
                writable: true
              })
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
            })
          )
        )
      })
  )

  it.effect(
    "collapses docked 3D Inference HUD immediately on pop-out, suppresses auto-open duplicate canvas, and re-docks on demand (#14220)",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const prevIdeBridge = win["__oaIdeBridge"]

        const rootEl = document.createElement("div")
        document.body.appendChild(rootEl)
        const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
          rootEl.querySelector<T>(`[data-testid="${id}"]`)
        const flushDom = () =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                setTimeout(resolve, 30)
              })
          )

        document.documentElement.setAttribute("data-desktop-host", "electron")
        const ideCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> }> = []
        const ideListeners = new Set<(ev: unknown) => void>()
        let mountCount = 0
        let disposeCount = 0

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                inferenceViewer: {
                  mode: "auto_on_stream",
                  widthPx: 460,
                  accentMode: "cyan",
                  defaultTier: 1
                },
                inferenceHudPoppedOut: false
              }
            }
            if (method === "inferenceViewerSetPopout") {
              return {
                ok: true,
                poppedOut: params?.["poppedOut"] === true,
                redock: params?.["redock"] === true
              }
            }
            return { ok: true }
          },
          onIdeEvent: (listener: (ev: unknown) => void) => {
            ideListeners.add(listener)
            return () => {
              ideListeners.delete(listener)
            }
          }
        }

        __setInferenceHudLoaderForTests(async () => {
          const real = await import("../client/inference-hud/index.ts")
          return {
            mountInferenceHud: async (container, bridge) => {
              mountCount += 1
              const mounted = await real.mountInferenceHud(container, bridge)
              return {
                ...mounted,
                dispose: async () => {
                  disposeCount += 1
                  await mounted.dispose()
                }
              }
            }
          }
        })

        const submitted: Array<string> = []
        const browserLayer = makeBareTestLayer(submitted, { useBrowserHost: true })

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
            signInTestAccount()
            yield* flushDom()

            // Open docked HUD
            q("bare-header-inference-btn")!.click()
            yield* flushDom()
            assert.ok(q("bare-inference-hud-pane"))
            assert.ok(q("inference-hud-popout-toggle"))
            assert.ok(q("inference-hud-export-trace"))
            assert.strictEqual(mountCount, 1)

            // Main process pops out HUD -> docked pane immediately collapses & disposes (0 canvases left!)
            for (const listener of ideListeners) {
              listener({ kind: "inferenceHudPopout", poppedOut: true, redock: false })
            }
            yield* flushDom()
            assert.strictEqual(q("bare-inference-hud-pane"), null)
            assert.strictEqual(disposeCount, 1)
            assert.strictEqual(
              q("bare-header-inference-btn")?.getAttribute("data-popped-out"),
              "true"
            )
            assert.ok(
              q("bare-header-inference-btn")?.textContent?.includes("HUD Popped Out")
            )

            // Even with auto_on_stream, turn_started MUST NOT spawn a duplicate docked canvas while popped out
            dispatchBareWorkerEvent({
              kind: "turn_started",
              turnId: "turn-popout-1",
              conversationId: "conv-popout-1"
            })
            yield* flushDom()
            assert.strictEqual(q("bare-inference-hud-pane"), null)
            assert.strictEqual(mountCount, 1)

            // Main process re-docks HUD -> docked pane cleanly remounts
            for (const listener of ideListeners) {
              listener({ kind: "inferenceHudPopout", poppedOut: false, redock: true })
            }
            yield* flushDom()
            assert.ok(q("bare-inference-hud-pane"))
            assert.strictEqual(mountCount, 2)
            assert.strictEqual(
              q("bare-header-inference-btn")?.getAttribute("data-popped-out"),
              null
            )
          })
        ).pipe(
          Effect.provide(browserLayer),
          Effect.ensuring(
            Effect.sync(() => {
              rootEl.remove()
              resetBareNativeBridgeForTests()
              if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
              else win["__oaIdeBridge"] = prevIdeBridge
              if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
              else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
            })
          )
        )
      })
  )

  it.effect(
    "surfaces FireLoop halt replies after failed tool calls and preserves interrupted ending notices",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted)

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BareApp, {})
          signInTestAccount()
          yield* TestHost.settle

          yield* play.type(Locator.testId("bare-input"), "Write the spec")
          yield* play.click(Locator.testId("bare-submit"))
          yield* TestHost.settle

          const haltSummary =
            "[FireLoop] Stopped this turn automatically at the per-turn step cap.\n- Reason: Per-turn LLM step cap reached (80 steps without completing turn)."
          dispatchBareWorkerEvent({
            kind: "ask",
            command: "write docs/projects/spec.md",
            ticket: 1
          })
          dispatchBareWorkerEvent({
            kind: "fire_loop_halted",
            sessionId: "ses_test_cap",
            triggerKind: "step_cap",
            reason: "Per-turn LLM step cap reached (80 steps without completing turn).",
            summary: haltSummary
          })
          dispatchBareWorkerEvent({
            kind: "command",
            command: "write docs/projects/spec.md",
            exit: 1,
            timed_out: false,
            output: haltSummary
          })
          dispatchBareWorkerEvent({
            kind: "reply",
            text: haltSummary
          })
          dispatchBareWorkerEvent({
            kind: "ended",
            ending: "interrupted",
            text: haltSummary
          })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("bare-reply")).toExist()
          yield* play.expect(Locator.text("per-turn step cap")).toExist()
          yield* play.expect(Locator.testId("bare-error")).toBeAbsent()

          // Fallback: if an interrupted turn arrives with ended.text and no reply event,
          // BareApp still renders the explanation in bare-error and Convex sync persists it.
          yield* play.type(Locator.testId("bare-input"), "Second prompt")
          yield* play.click(Locator.testId("bare-submit"))
          yield* TestHost.settle

          dispatchBareWorkerEvent({
            kind: "ended",
            ending: "interrupted",
            text: "Stopped due to per-turn step cap."
          })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("bare-error")).toExist()
          yield* play.expect(Locator.text("Stopped due to per-turn step cap.")).toExist()

          const syncedEvents = buildAssistantTurnSyncEvents({
            text: "",
            activity: [],
            errorText: "Stopped due to per-turn step cap.",
            ending: "interrupted",
            createdMs: 1_700_000_000_000
          })
          const terminal = syncedEvents[syncedEvents.length - 1]
          assert.strictEqual(terminal?.kind, "cancelled")
          assert.strictEqual(terminal?.text, "Stopped due to per-turn step cap.")
          const reconstructed = mapConvexEventsToBareMessages(
            syncedEvents.map((ev, idx) => ({
              ...ev,
              turnId: "turn-1",
              sequence: idx + 1
            }))
          )
          assert.strictEqual(reconstructed[0]?.text, "Stopped due to per-turn step cap.")
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "renders background jobs header pill, live strip, split-pane log viewer, stop action, and mode tabs",
    () =>
      Effect.gen(function* () {
        resetBareNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const detailRequests: Array<string> = []
        const stoppedJobIds: Array<string> = []
        let detailCallCount = 0

        win["__oaDesktopPostMessage"] = (raw: unknown) => {
          if (typeof raw !== "object" || raw === null) return
          const rec = raw as Record<string, unknown>
          const id = typeof rec["id"] === "string" ? rec["id"] : ""
          const method = String(rec["method"] ?? "")
          const reply = (payload: unknown) => {
            queueMicrotask(() => {
              const rpc = win["__oaBareRpc"] as ((rpcId: string, res: unknown) => void) | undefined
              rpc?.(id, payload)
            })
          }
          if (method === "getAuth") {
            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "acc_bg_jobs",
              email: "chris@openagents.com",
              label: "Christopher David"
            })
            return
          }
          if (method === "creditsStatus") {
            reply({ ok: true, balanceUsdMicros: 50_750_000, starterClaimed: true })
            return
          }
          if (method === "getJobDetail") {
            const jobId = String(rec["jobId"] ?? "")
            detailRequests.push(jobId)
            detailCallCount += 1
            if (jobId === "sh_ergo_tp16") {
              reply({
                ok: true,
                job: {
                  id: "sh_ergo_tp16",
                  sessionId: "ses_parent_bg",
                  conversationId: "conv-bg-ui",
                  kind: "shell",
                  status: stoppedJobIds.includes(jobId) ? "stopped" : "running",
                  title: "gcloud compute ssh psionic-ergo-gpu -- ./ergo-tp16 --bench",
                  command: "gcloud compute ssh psionic-ergo-gpu -- ./ergo-tp16 --bench",
                  shellId: "sh_ergo_tp16",
                  cwd: "/work/openagents",
                  outputPath: "/tmp/opencode-shells/sh_ergo_tp16.log",
                  pid: 48210,
                  exitCode: null,
                  signal: stoppedJobIds.includes(jobId) ? "SIGTERM" : "",
                  path: "",
                  model: "",
                  startedAtMs: 1_700_000_000_000,
                  endedAtMs: stoppedJobIds.includes(jobId) ? 1_700_000_045_000 : null,
                  outputPreview:
                    detailCallCount >= 2
                      ? "[TP16] 120 tokens decoded: 284.4 tok/s"
                      : "[TP16] Loading 626 GB checkpoint shard 12/16...",
                  output:
                    detailCallCount >= 2
                      ? "[TP16] Loading 626 GB checkpoint shard 12/16...\n[TP16] 120 tokens decoded: 284.4 tok/s\n"
                      : "[TP16] Loading 626 GB checkpoint shard 12/16...\n",
                  outputBytes: 98_304,
                  outputTruncated: true
                }
              })
              return
            }
            if (jobId === "img_hero_1") {
              reply({
                ok: true,
                job: {
                  id: "img_hero_1",
                  sessionId: "ses_parent_bg",
                  conversationId: "conv-bg-ui",
                  kind: "image",
                  status: "completed",
                  title: "Render architecture diagram",
                  command: "",
                  shellId: "",
                  cwd: "/work/openagents",
                  outputPath: "",
                  pid: null,
                  exitCode: 0,
                  signal: "",
                  path: "assets/arch.png",
                  model: "imagen-4",
                  startedAtMs: 1_700_000_005_000,
                  endedAtMs: 1_700_000_012_000,
                  outputPreview: "",
                  output: "",
                  outputBytes: 0,
                  outputTruncated: false
                }
              })
              return
            }
            reply({ ok: false, job: null })
            return
          }
          if (method === "getSubagentDetail") {
            reply({ ok: false, subagent: null })
            return
          }
          if (method === "stopJob") {
            const jobId = String(rec["jobId"] ?? "")
            stoppedJobIds.push(jobId)
            reply({ ok: true })
          }
        }

        const testLayer = makeBareTestLayer([])

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            yield* TestHost.settle

            // Emit a running background shell job (as emitted when OpenCode backgrounds gcloud/bench).
            dispatchBareWorkerEvent({
              kind: "job_update",
              job: {
                id: "sh_ergo_tp16",
                sessionId: "ses_parent_bg",
                conversationId: "conv-bg-ui",
                kind: "shell",
                status: "running",
                title: "gcloud compute ssh psionic-ergo-gpu -- ./ergo-tp16 --bench",
                command: "gcloud compute ssh psionic-ergo-gpu -- ./ergo-tp16 --bench",
                shellId: "sh_ergo_tp16",
                cwd: "/work/openagents",
                outputPath: "/tmp/opencode-shells/sh_ergo_tp16.log",
                pid: 48210,
                exitCode: null,
                signal: "",
                path: "",
                model: "",
                startedAtMs: 1_700_000_000_000,
                endedAtMs: null,
                outputPreview: "[TP16] Loading 626 GB checkpoint shard 12/16..."
              }
            })
            yield* TestHost.settle

            // Header pill & auto-expanded live strip appear immediately.
            yield* play.expect(Locator.testId("bare-header-jobs-btn")).toHaveText("1 job running")
            yield* play.expect(Locator.testId("bare-jobs-strip")).toExist()
            yield* play.expect(Locator.testId("bare-job-card-sh_ergo_tp16")).toExist()
            yield* play.expect(Locator.testId("bare-job-stop-sh_ergo_tp16")).toExist()

            // Clicking the card opens the right split pane in "jobs" mode and loads live output.
            yield* play.click(Locator.testId("bare-job-open-sh_ergo_tp16"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-job-pane")).toExist()
            yield* play.expect(Locator.testId("bare-job-command")).toExist()
            yield* play.expect(Locator.testId("bare-job-truncated")).toExist()
            yield* play.expect(
              Locator.inside(
                Locator.testId("bare-job-scroll"),
                Locator.text("Loading 626 GB checkpoint shard 12/16")
              )
            ).toExist()
            assert.deepStrictEqual(detailRequests, ["sh_ergo_tp16"])

            // Clicking Refresh fetches updated live tail output.
            yield* play.click(Locator.testId("bare-job-pane-refresh"))
            yield* TestHost.settle
            yield* play.expect(
              Locator.inside(Locator.testId("bare-job-scroll"), Locator.text("284.4 tok/s"))
            ).toExist()

            // Add a second job + a subagent so both job tabs and right-pane mode tabs appear.
            dispatchBareWorkerEvent({
              kind: "job_update",
              job: {
                id: "img_hero_1",
                sessionId: "ses_parent_bg",
                conversationId: "conv-bg-ui",
                kind: "image",
                status: "completed",
                title: "Render architecture diagram",
                command: "",
                shellId: "",
                cwd: "/work/openagents",
                outputPath: "",
                pid: null,
                exitCode: 0,
                signal: "",
                path: "assets/arch.png",
                model: "imagen-4",
                startedAtMs: 1_700_000_005_000,
                endedAtMs: 1_700_000_012_000,
                outputPreview: ""
              }
            })
            dispatchBareWorkerEvent({
              kind: "subagent_update",
              subagent: {
                id: "ses_sub_alongside",
                parentSessionId: "ses_parent_bg",
                agent: "general",
                title: "Audit CUDA kernels",
                description: "Audit CUDA kernels",
                prompt: "Audit CUDA kernels",
                directory: "/work/openagents",
                status: "running",
                startedAtMs: 1_700_000_002_000,
                endedAtMs: null,
                toolCount: 1,
                currentAction: "Reading ergo-tp16.cu",
                waitingPermission: false,
                reply: "",
                errorText: ""
              }
            })
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-job-tabs")).toExist()
            yield* play.expect(Locator.testId("bare-right-pane-tab-jobs")).toExist()
            yield* play.expect(Locator.testId("bare-right-pane-tab-subagent")).toExist()

            // Switch to Subagents mode tab and back to Jobs mode tab.
            yield* play.click(Locator.testId("bare-right-pane-tab-subagent"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-subagent-pane")).toExist()

            yield* play.click(Locator.testId("bare-right-pane-tab-jobs"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-job-pane")).toExist()

            // Stop the running shell job from the right pane.
            yield* play.click(Locator.testId("bare-job-pane-stop"))
            yield* TestHost.settle
            assert.deepStrictEqual(stoppedJobIds, ["sh_ergo_tp16"])
            yield* play.expect(Locator.testId("bare-header-jobs-btn")).toHaveText("2 jobs")

            // Close the jobs pane cleanly.
            yield* play.click(Locator.testId("bare-job-pane-close"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-job-pane")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          if (prevOverride === undefined) {
            delete win["__oaDesktopPostMessage"]
          } else {
            win["__oaDesktopPostMessage"] = prevOverride
          }
          resetBareNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "renders per-message tok/s & TTFT footer under completed assistant turns and wires Amazon Ergo 1.1T server config in Settings & Model Picker",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const savedEndpoints: Array<string> = []
        document.documentElement.setAttribute("data-desktop-host", "electron")
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                ergoStatus: {
                  url: "",
                  configured: false,
                  reachable: false,
                  model: null,
                  backend: null,
                  gpus: null,
                  specK: null,
                  maxCtx: null,
                  latencyMs: null,
                  error: null,
                  hasApiKey: false,
                  checkedAtMs: 0
                },
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  },
                  {
                    id: "psionic/ergo-1.1t",
                    name: "Amazon Ergo 1.1T (Psionic)",
                    contextLimit: 131_072,
                    outputLimit: 16_384,
                    local: false,
                    ready: false
                  }
                ]
              }
            }
            if (method === "ergoSetEndpoint") {
              const url = String(params?.["url"] ?? "")
              savedEndpoints.push(url)
              return {
                ok: true,
                ergoStatus: {
                  url,
                  configured: true,
                  reachable: true,
                  model: "ergo-1.1t",
                  backend: "psionic-cuda-tp16-dspark",
                  gpus: 16,
                  specK: 7,
                  maxCtx: 32_768,
                  latencyMs: 14,
                  error: null,
                  hasApiKey: false,
                  checkedAtMs: Date.now()
                }
              }
            }
            if (method === "ergoGetStatus") {
              return {
                ok: true,
                ergoStatus: {
                  url: savedEndpoints[savedEndpoints.length - 1] ?? "",
                  configured: savedEndpoints.length > 0,
                  reachable: savedEndpoints.length > 0,
                  model: savedEndpoints.length > 0 ? "ergo-1.1t" : null,
                  backend: savedEndpoints.length > 0 ? "psionic-cuda-tp16-dspark" : null,
                  gpus: savedEndpoints.length > 0 ? 16 : null,
                  specK: savedEndpoints.length > 0 ? 7 : null,
                  maxCtx: savedEndpoints.length > 0 ? 32_768 : null,
                  latencyMs: savedEndpoints.length > 0 ? 14 : null,
                  error: null,
                  hasApiKey: false,
                  checkedAtMs: Date.now()
                }
              }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => {}
        }

        const submitted: Array<string> = []
        const testLayer = makeBareTestLayer(submitted, {
          hydratedConversation: {
            conversationId: "conv-ergo-live",
            messages: []
          }
        })

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(BareApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Open Settings -> configure Amazon Ergo 1.1T server URL
            yield* play.click(Locator.testId("bare-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-settings-ergo-server")).toExist()
            yield* play.type(Locator.testId("bare-ergo-url-input"), "http://127.0.0.1:8091/v1")
            yield* play.click(Locator.testId("bare-ergo-save-btn"))
            yield* TestHost.settle

            assert.deepStrictEqual(savedEndpoints, ["http://127.0.0.1:8091/v1"])
            yield* play.expect(Locator.testId("bare-ergo-status-badge")).toHaveText("Connected")
            yield* play.expect(Locator.testId("bare-ergo-meta")).toHaveText(
              "Ready: 16× GPU · psionic-cuda-tp16-dspark · DSpark K=7 · 32K ctx · 14ms"
            )

            // Close Settings, submit a prompt, and complete with exact Ergo tok/s & TTFT stats
            yield* play.click(Locator.testId("bare-settings-back"))
            yield* TestHost.settle
            yield* play.type(Locator.testId("bare-input"), "Explain Ergo MoE routing")
            yield* play.click(Locator.testId("bare-submit"))
            yield* TestHost.settle

            dispatchBareWorkerEvent(
              {
                kind: "reply",
                conversationId: "conv-ergo-live",
                text: "Ergo routes top-8 of 256 experts."
              },
              1000
            )
            dispatchBareWorkerEvent(
              {
                kind: "ended",
                conversationId: "conv-ergo-live",
                ending: "finished",
                text: "",
                stats: {
                  model: "psionic/ergo-1.1t",
                  ttftMs: 410,
                  decodeMs: 1180,
                  outputTokens: 150,
                  tokPerSec: 125.9,
                  dsparkActive: true,
                  avgAccept: 3.05
                }
              },
              2600
            )
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-msg-footer")).toExist()
            yield* play
              .expect(Locator.testId("bare-msg-metrics"))
              .toHaveText("Psionic · Ergo 1.1T · 125.9 tok/s · 410ms TTFT · DSpark")

            // Regression: Convex live snapshot arrives ~200ms after SaveBareAssistantTurn with
            // server-assigned Convex IDs and no wire stats. Metrics must stay visible immediately
            // without switching away and back (even if localStorage is unavailable/cleared).
            window.localStorage.clear()
            dispatchBareLiveSnapshot({
              accountId: "wos_user_test",
              conversationId: "conv-ergo-live",
              lastEventSeq: 4,
              updatedMs: 3000,
              remoteStreaming: false,
              messages: [
                {
                  id: "convex-u-ergo-1",
                  role: "user",
                  text: "Explain Ergo MoE routing",
                  rawText: "Explain Ergo MoE routing",
                  activity: [],
                  errorText: "",
                  startedAtMs: 900,
                  durationMs: null,
                  streaming: false,
                  fadeActive: false
                },
                {
                  id: "convex-a-ergo-1",
                  role: "assistant",
                  text: "Ergo routes top-8 of 256 experts.",
                  rawText: "Ergo routes top-8 of 256 experts.",
                  activity: [],
                  errorText: "",
                  startedAtMs: 1000,
                  durationMs: null,
                  streaming: false,
                  fadeActive: false
                }
              ]
            })
            yield* TestHost.settle

            yield* play.expect(Locator.testId("bare-msg-footer")).toExist()
            yield* play
              .expect(Locator.testId("bare-msg-metrics"))
              .toHaveText("Psionic · Ergo 1.1T · 125.9 tok/s · 410ms TTFT · DSpark")
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetBareNativeBridgeForTests()
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevHostAttr === null) document.documentElement.removeAttribute("data-desktop-host")
          else document.documentElement.setAttribute("data-desktop-host", prevHostAttr)
        }
      })
  )

  it.effect("drops tentative empty assistant bubbles when an autonomous wakeup ends with ending='acknowledged' (#14251)", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const spy: BareTestSpy = {
        savedUserMessages: [],
        savedAssistantTurns: [],
        magicStarts: [],
        magicVerifies: [],
        oauthStarts: [],
        hydrateCalls: []
      }
      const testLayer = makeBareTestLayer(submitted, { spy })

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BareApp, {})
        signInTestAccount()
        yield* TestHost.settle

        // 1. Complete a normal user turn
        yield* play.type(Locator.testId("bare-input"), "Start background task")
        yield* play.click(Locator.testId("bare-submit"))
        dispatchBareWorkerEvent({ kind: "reply", text: "Started task in background." }, 1000)
        dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 1200)
        yield* TestHost.settle

        assert.strictEqual(spy.savedAssistantTurns.length, 1)
        const assistantBubblesBefore = document.querySelectorAll('[data-testid="bare-assistant-msg"]').length

        // 2. Autonomous wakeup opens, thinks briefly, and acknowledges quietly (`ending: "acknowledged"`)
        dispatchBareWorkerEvent({ kind: "turn_started", sessionId: "ses_quiet_1", autonomous: true }, 2000)
        dispatchBareWorkerEvent({ kind: "thought", text: "Background task finished cleanly; nothing to report." }, 2050)
        yield* TestHost.settle
        dispatchBareWorkerEvent({ kind: "ended", ending: "acknowledged", text: "" }, 2150)
        yield* TestHost.settle

        // Zero spurious empty assistant bubbles in DOM and zero extra Convex assistant saves!
        assert.strictEqual(spy.savedAssistantTurns.length, 1)
        assert.strictEqual(
          document.querySelectorAll('[data-testid="bare-assistant-msg"]').length,
          assistantBubblesBefore
        )
        yield* play.expect(Locator.text("Background task finished cleanly; nothing to report.")).toBeAbsent()
        yield* play.expect(Locator.text("Started task in background.")).toExist()
      }).pipe(Effect.provide(testLayer))
    })
  )
})
