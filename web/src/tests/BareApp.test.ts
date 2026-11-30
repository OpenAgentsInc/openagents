// @vitest-environment happy-dom
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  BareApp,
  type BareConversationItem,
  type BareMessage,
  BareMsg,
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
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  type ImageAttachment
} from "../shared/wire.ts"
import {
  BareConvexSyncClient,
  mapConvexEventsToBareMessages,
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
    readonly onPickCwd?: () => void
    readonly onSetCwd?: (path: string) => void
    readonly onSetConversation?: (conversationId: string) => void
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
    TestHost.layer(),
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
    SubmitBarePrompt.toLayer(({ attachments, text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        opts?.spy?.submittedPayloads?.push({
          text: text.trim(),
          attachments: attachments ? [...attachments] : []
        })
        return BareMsg.SubmitAck({
          accepted: text.trim().length > 0 || (attachments?.length ?? 0) > 0
        })
      })
    ),
    InterruptBareTurn.toLayer(() => Effect.void),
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
      sourceDevice: "desktop-macos"
    })
    assert.strictEqual(savedAssistant, true)
    assert.strictEqual(calls.length, 3)
    const assistantArgs = calls[2]!.body["args"] as Record<string, unknown>
    assert.strictEqual(assistantArgs["operation"], "bare-a:conv-1:turn-1")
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

            // Toggle sidebar closed and open cleanly.
            yield* play.click(Locator.testId("bare-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-sidebar")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-sidebar-open-btn")).toExist()

            yield* play.click(Locator.testId("bare-sidebar-open-btn"))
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
})
