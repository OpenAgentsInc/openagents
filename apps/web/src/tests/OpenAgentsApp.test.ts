// @vitest-environment happy-dom
import { BrowserHost } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  ApplyAppUpdate,
  OpenAgentsApp,
  type AppConversationItem,
  type AppLocalModelSnapshot,
  type AppMessage,
  AppMsg,
  CheckAppUpdate,
  dispatchAppLiveAccountProfile,
  dispatchAppLiveCachedRepos,
  dispatchAppLiveConversations,
  dispatchAppLiveCredits,
  dispatchAppLiveGitHubStatus,
  dispatchAppLiveProjects,
  dispatchAppLiveProjectWorkspace,
  dispatchAppLiveSnapshot,
  dispatchAppLiveTeamDetails,
  dispatchAppLiveTeams,
  dispatchAppNewChat,
  dispatchAppOpenModelPicker,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  PickAppCwd,
  postNativeMessage,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"
import {
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  type ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  AppConvexSyncClient,
  buildAssistantTurnSyncEvents,
  mapConvexEventsToAppMessages,
  mapConvexSnapshotToAppMessages,
  normalizeConvexConversations
} from "../client/services/AppConvexSync.ts"
import { advanceAssistantTextScan, ASSISTANT_DELIVERY_THROTTLE_MS, ASSISTANT_IDLE_FLUSH_MS, EMPTY_ASSISTANT_TEXT_SCAN, readyAssistantBoundary, splitBufferedAssistantText, splitMarkdownBlocks, STREAM_FADE_SETTLE_MS, streamableAssistantPrefix } from "@openagentsinc/ui/dom"
import { SpawnProjectThreadRequest, UpsertProjectRequest } from "@openagentsinc/shared/teams-projects.ts"
import { formatWorkingDirLabel, formatWorkingDirPath } from "@openagentsinc/ui/ai"

interface AppTestSpy {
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

const makeAppTestLayer = (
  submitted: Array<string>,
  opts?: {
    readonly useBrowserHost?: boolean
    readonly onPickCwd?: () => void
    readonly onSetCwd?: (path: string) => void
    readonly onSetConversation?: (conversationId: string) => void
    readonly onInterrupt?: (conversationId: string) => void
    readonly onCheckUpdate?: () => void
    readonly onApplyUpdate?: () => void
    readonly spy?: AppTestSpy
    readonly hydratedConversation?: {
      readonly conversationId: string
      readonly conversations?: ReadonlyArray<AppConversationItem>
      readonly messages: ReadonlyArray<AppMessage>
    }
    readonly conversationsById?: Readonly<Record<string, ReadonlyArray<AppMessage>>>
  }
) =>
  Layer.mergeAll(
    opts?.useBrowserHost ? BrowserHost.layer() : TestHost.layer(),
    StartAppMagicAuth.toLayer(({ email }) =>
      Effect.sync(() => {
        opts?.spy?.magicStarts.push(email)
        return AppMsg.LoginMagicStartSettled({ result: { ok: true } })
      })
    ),
    VerifyAppMagicAuth.toLayer(({ email, code }) =>
      Effect.sync(() => {
        opts?.spy?.magicVerifies.push({ email, code })
        if (code !== "123456") {
          return AppMsg.LoginAuthSettled({
            result: { ok: false, message: "Invalid verification code." }
          })
        }
        return AppMsg.LoginAuthSettled({
          result: {
            ok: true,
            accountId: "wos_user_test",
            email,
            label: "Test User"
          }
        })
      })
    ),
    StartAppOAuth.toLayer(({ provider }) =>
      Effect.sync(() => {
        opts?.spy?.oauthStarts.push(provider)
        return AppMsg.LoginAuthSettled({
          result: {
            ok: true,
            accountId: "wos_user_oauth",
            email: "oauth@example.com",
            label: "OAuth User"
          }
        })
      })
    ),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.sync(() => {
        opts?.spy?.hydrateCalls.push(accountId)
        return AppMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: opts?.hydratedConversation?.conversationId ?? "",
            conversations: opts?.hydratedConversation?.conversations ?? [],
            messages: opts?.hydratedConversation?.messages ?? []
          }
        })
      })
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.sync(() =>
        AppMsg.ConversationLoaded({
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
    SetAppConversation.toLayer(({ conversationId }) =>
      Effect.sync(() => {
        opts?.onSetConversation?.(conversationId)
      })
    ),
    SaveAppUserMessage.toLayer((args) =>
      Effect.sync(() => {
        opts?.spy?.savedUserMessages.push(args)
      })
    ),
    SaveAppAssistantTurn.toLayer((args) =>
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
    SubmitAppPrompt.toLayer(({ attachments, conversationId, text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        opts?.spy?.submittedPayloads?.push({
          conversationId,
          text: text.trim(),
          attachments: attachments ? [...attachments] : []
        })
        return AppMsg.SubmitAck({
          accepted: text.trim().length > 0 || (attachments?.length ?? 0) > 0,
          ...(conversationId ? { conversationId } : {})
        })
      })
    ),
    InterruptAppTurn.toLayer(({ conversationId }) =>
      Effect.sync(() => {
        opts?.onInterrupt?.(conversationId ?? "")
      })
    ),
    PickAppCwd.toLayer(() =>
      Effect.sync(() => {
        opts?.onPickCwd?.()
      })
    ),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(({ path }) =>
      Effect.sync(() => {
        opts?.onSetCwd?.(path)
      })
    ),
    CheckAppUpdate.toLayer(() =>
      Effect.sync(() => {
        opts?.onCheckUpdate?.()
      })
    ),
    ApplyAppUpdate.toLayer(() =>
      Effect.sync(() => {
        opts?.onApplyUpdate?.()
      })
    ),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

const signInTestAccount = () => {
  dispatchAppWorkerEvent({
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

describe("AppConvexSyncClient (Convex account persistence)", () => {
  it("saves user & assistant turns via sync:applySync, refreshes expired tokens on 401, and maps history back", async () => {
    const calls: Array<{ readonly url: string; readonly auth: string; readonly body: Record<string, unknown> }> = []
    let tokenCount = 0
    const syncClient = new AppConvexSyncClient({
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
    assert.strictEqual(userArgs["operation"], "app-u:conv-1:turn-1")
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
    assert.strictEqual(assistantArgs["operation"], "app-a:conv-1:turn-1")
    assert.strictEqual(assistantArgs["model"], "psionic/inkling-2-mini")
    assert.strictEqual(assistantArgs["output"], "Done!")

    const hydrated = mapConvexEventsToAppMessages([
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

describe("OpenAgentsApp (WorkOS login gate, Convex persistence, Neon chat & tool calls)", () => {
  it.effect("enforces WorkOS login gate before any messages, completes email magic auth, hydrates Convex, and locks on logout", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const spy: AppTestSpy = {
        savedUserMessages: [],
        savedAssistantTurns: [],
        magicStarts: [],
        magicVerifies: [],
        oauthStarts: [],
        hydrateCalls: []
      }
      const testLayer = makeAppTestLayer(submitted, {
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
      resetAppNativeBridgeForTests()
      win["__oaDesktopPostMessage"] = (payload: unknown) => {
        posted.push(payload)
      }

      try {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          // Starts checking auth and immediately requests getAuth from the native host — chat composer MUST NOT exist.
          yield* play.expect(Locator.testId("app-auth-checking")).toExist()
          yield* play.expect(Locator.testId("app-input")).toBeAbsent()
          assert.ok(
            posted.some(
              (p) =>
                typeof p === "object" &&
                p !== null &&
                (p as Record<string, unknown>)["method"] === "getAuth"
            ),
            "OpenAgentsApp must request getAuth from the native host on mount"
          )

          // Signed out -> renders WorkOS Login/Sign-up Gate, ignores any rogue worker events.
          dispatchAppWorkerEvent({ kind: "auth", state: "signed_out", accountId: "", email: "", label: "" })
          dispatchAppWorkerEvent({ kind: "reply", text: "Unauthed leak should never render" })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-login-gate")).toExist()
          yield* play.expect(Locator.testId("login-oauth-google")).toExist()
          yield* play.expect(Locator.testId("login-oauth-apple")).toExist()
          yield* play.expect(Locator.testId("app-input")).toBeAbsent()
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
          yield* play.expect(Locator.testId("app-login-gate")).toBeAbsent()
          yield* play.expect(Locator.testId("app-input")).toExist()
          assert.deepStrictEqual(spy.hydrateCalls, ["wos_user_test"])
          yield* play.expect(Locator.text("Previously saved question")).toExist()
          yield* play.expect(Locator.text("Previously saved answer")).toExist()

          // Logout immediately wipes messages and re-locks to the WorkOS Login Gate
          dispatchAppWorkerEvent({ kind: "auth", state: "signed_out", accountId: "", email: "", label: "" })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-login-gate")).toExist()
          yield* play.expect(Locator.testId("app-input")).toBeAbsent()
          yield* play.expect(Locator.text("Previously saved question")).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      } finally {
        resetAppNativeBridgeForTests()
        if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
        else win["__oaDesktopPostMessage"] = prevOverride
      }
    })
  )

  it.effect("streams Neon thoughts, tool calls with expandable output, file reads, replies, and saves turns to Convex", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const spy: AppTestSpy = {
        savedUserMessages: [],
        savedAssistantTurns: [],
        magicStarts: [],
        magicVerifies: [],
        oauthStarts: [],
        hydrateCalls: []
      }
      const testLayer = makeAppTestLayer(submitted, { spy })

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(OpenAgentsApp, {})
        signInTestAccount()
        yield* TestHost.settle

        yield* play.expect(Locator.testId("app-input")).toExist()
        yield* play.expect(Locator.testId("app-input")).toHaveAttribute(
          "placeholder",
          "Ask anything"
        )
        yield* play.expect(Locator.testId("app-submit")).toHaveAttribute("aria-disabled", "true")

        // Type prompt and submit
        yield* play.type(Locator.testId("app-input"), "Check git status")
        yield* play.expect(Locator.testId("app-submit")).toHaveAttribute("aria-disabled", false)
        yield* play.click(Locator.testId("app-submit"))

        assert.deepStrictEqual(submitted, ["Check git status"])
        assert.strictEqual(spy.savedUserMessages.length, 1)
        assert.strictEqual(spy.savedUserMessages[0]!.text, "Check git status")
        assert.strictEqual(spy.savedUserMessages[0]!.isFirstMessage, true)

        yield* play.expect(Locator.testId("app-input")).toHaveValue("")
        yield* play.expect(Locator.text("Check git status")).toExist()
        yield* play.expect(Locator.testId("app-stop")).toExist()

        // Stream thought, running tool call, completed tool output, file view, and final reply
        dispatchAppWorkerEvent({ kind: "thought", text: "Checking repository status." }, 1000)
        yield* play.expect(Locator.testId("ai-activity-group")).toExist()
        yield* play.expect(Locator.text("Checking repository status.")).toExist()
        yield* play.expect(Locator.testId("working-row")).toExist()

        dispatchAppWorkerEvent({ kind: "ask", command: "git status --short", ticket: 1 }, 1010)
        yield* play.expect(Locator.text("Running")).toExist()
        yield* play.expect(Locator.text("git status --short")).toExist()

        dispatchAppWorkerEvent(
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

        dispatchAppWorkerEvent({ kind: "view", path: "apps/desktop/core.coax", found: true }, 2300)
        yield* play.expect(Locator.text("core.coax")).toExist()

        dispatchAppWorkerEvent({ kind: "reply", text: "One modified file: `main.swift`." }, 2400)
        dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 4000)

        yield* play.expect(Locator.text("One modified file:")).toExist()
        yield* play.expect(Locator.testId("app-submit")).toExist()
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
          Locator.testId("app-reply"),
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
    "streams single-paragraph prose immediately, frame-paces rapid deltas, preserves block DOM nodes, and guards unfinished trailing markers",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(streamableAssistantPrefix("Hello! How can I help?"), "Hello! How can I help?")
        assert.strictEqual(streamableAssistantPrefix("First done.\n-"), "First done.\n")
        assert.strictEqual(streamableAssistantPrefix("First done.\n- item"), "First done.\n- item")
        const testLayer = makeAppTestLayer([])
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          signInTestAccount()
          yield* TestHost.settle
          yield* play.type(Locator.testId("app-input"), "Explain streaming")
          yield* play.click(Locator.testId("app-submit"))
          const streamingReply = Locator.inside(Locator.testId("app-reply"), Locator.attr("data-streaming", ""))
          const replyParagraphs = Locator.inside(Locator.testId("app-reply"), Locator.tag("p"))

          dispatchAppWorkerEvent({ kind: "reply", text: "First paragraph" }, 0)
          yield* TestHost.settle
          yield* play.expect(streamingReply).toExist()
          const firstParagraphNode = play.root.all(replyParagraphs)[0]!
          assert.strictEqual(Locator.textOf(firstParagraphNode), "First paragraph")

          dispatchAppWorkerEvent({ kind: "reply", text: " done." }, 15)
          yield* TestHost.settle
          assert.strictEqual(Locator.textOf(play.root.all(replyParagraphs)[0]!), "First paragraph")

          dispatchAppWorkerEvent({ kind: "reply", text: "\n\nSecond paragraph" }, ASSISTANT_DELIVERY_THROTTLE_MS + 10)
          yield* TestHost.settle
          const p2 = play.root.all(replyParagraphs)
          assert.strictEqual(p2.length, 2)
          assert.strictEqual(p2[0], firstParagraphNode)
          assert.strictEqual(Locator.textOf(p2[0]!), "First paragraph done.")
          assert.strictEqual(Locator.textOf(p2[1]!), "Second paragraph")

          dispatchAppWorkerEvent({ kind: "reply", text: " finished.\n-" }, ASSISTANT_DELIVERY_THROTTLE_MS * 2 + 20)
          yield* TestHost.settle
          assert.strictEqual(Locator.textOf(play.root.all(replyParagraphs)[1]!), "Second paragraph finished.")

          dispatchAppWorkerEvent({ kind: "reply", text: " live bullet" }, ASSISTANT_DELIVERY_THROTTLE_MS * 3 + 30)
          yield* TestHost.settle
          assert.strictEqual(Locator.textOf(play.root.all(Locator.inside(Locator.testId("app-reply"), Locator.tag("li")))[0]!), "live bullet")

          dispatchAppWorkerEvent({ kind: "reply", text: "\n\n---" }, ASSISTANT_DELIVERY_THROTTLE_MS * 4 + 40)
          yield* TestHost.settle
          yield* TestClock.adjust(`${ASSISTANT_IDLE_FLUSH_MS} millis`)
          yield* TestHost.settle

          dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 2000)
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

  it("bridges native messages across Electron OpenAgentsDesktop and iOS WebKit", () => {
    const win = window as unknown as Record<string, unknown>
    const prevWebkit = win["webkit"]
    const prevDesktop = win["OpenAgentsDesktop"]
    const prevOverride = win["__oaDesktopPostMessage"]
    try {
      delete win["webkit"]
      delete win["OpenAgentsDesktop"]
      delete win["__oaDesktopPostMessage"]
      assert.strictEqual(postNativeMessage({ method: "getCwd" }), false)

      const electronSent: Array<unknown> = []
      win["OpenAgentsDesktop"] = {
        agent: { postMessage: (p: unknown) => electronSent.push(p) }
      }
      assert.strictEqual(postNativeMessage({ method: "getCwd" }), true)
      assert.deepStrictEqual(electronSent, [{ method: "getCwd" }])
      delete win["OpenAgentsDesktop"]

      const wkSent: Array<unknown> = []
      win["webkit"] = { messageHandlers: { oaDesktop: { postMessage: (p: unknown) => wkSent.push(p) } } }
      assert.strictEqual(postNativeMessage({ method: "pickCwd" }), true)
      assert.deepStrictEqual(wkSent, [{ method: "pickCwd" }])
    } finally {
      if (prevWebkit === undefined) delete win["webkit"]
      else win["webkit"] = prevWebkit
      if (prevDesktop === undefined) delete win["OpenAgentsDesktop"]
      else win["OpenAgentsDesktop"] = prevDesktop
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
        const testLayer = makeAppTestLayer(submitted, {
          onPickCwd: () => {
            browseCount += 1
          },
          onSetCwd: (path) => {
            pickedCwdCalls.push(path)
          }
        })

        yield* Effect.gen(function* () {
          resetAppNativeBridgeForTests()
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          signInTestAccount()
          yield* TestHost.settle

          yield* play.expect(Locator.testId("app-cwd-trigger")).toHaveText("Choose folder")

          dispatchAppWorkerEvent({
            kind: "cwd",
            cwd: "/Users/alice/work/openagents",
            recentCwds: ["/Users/alice/work/openagents", "/Users/alice/work/other-app"]
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-cwd-trigger")).toHaveText("openagents")

          yield* play.click(Locator.testId("app-cwd-trigger"))
          yield* play.expect(Locator.testId("working-dir-popup")).toExist()
          yield* play.click(Locator.text("other-app", { exact: true }))
          assert.deepStrictEqual(pickedCwdCalls, ["/Users/alice/work/other-app"])
          yield* play.expect(Locator.testId("app-cwd-trigger")).toHaveText("other-app")

          yield* play.click(Locator.testId("app-cwd-trigger"))
          yield* play.click(Locator.testId("working-dir-browse"))
          assert.strictEqual(browseCount, 1)
          resetAppNativeBridgeForTests()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "hydrates saved working directory synchronously from document-start bootstrap without flashing empty state",
    () =>
      Effect.gen(function* () {
        const win = window as unknown as Record<string, unknown>
        const submitted: Array<string> = []
        const testLayer = makeAppTestLayer(submitted)
        try {
          resetAppNativeBridgeForTests()
          win["__oaAppInitialCwd"] = {
            kind: "cwd",
            cwd: "/home/alice/repos/openagents",
            recentCwds: ["/home/alice/repos/openagents", "/home/alice/repos/sidecar"]
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-cwd-trigger")).toHaveText("openagents")
            yield* play.click(Locator.testId("app-cwd-trigger"))
            yield* play.expect(Locator.text("sidecar", { exact: true })).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
        const testLayer = makeAppTestLayer(submitted)
        try {
          resetAppNativeBridgeForTests()
          dispatchAppWorkerEvent({
            kind: "cwd",
            cwd: "/Users/alice/work/persisted-early",
            recentCwds: ["/Users/alice/work/persisted-early"]
          })
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-cwd-trigger")).toHaveText("persisted-early")
          }).pipe(Effect.provide(testLayer))

          resetAppNativeBridgeForTests()
          const posted: Array<unknown> = []
          win["__oaDesktopPostMessage"] = (payload: unknown) => {
            posted.push(payload)
            if (
              typeof payload === "object" &&
              payload !== null &&
              (payload as Record<string, unknown>)["method"] === "getCwd"
            ) {
              dispatchAppWorkerEvent({
                kind: "cwd",
                cwd: "C:\\Users\\alice\\work\\win-project",
                recentCwds: ["C:\\Users\\alice\\work\\win-project"]
              })
            }
          }
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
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
            yield* play.expect(Locator.testId("app-cwd-trigger")).toHaveText("win-project")
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
        const testLayer = makeAppTestLayer(submitted)
        try {
          // 1) Without a native bridge, mount immediately locks to the WorkOS login gate instead of spinning.
          delete win["__oaDesktopPostMessage"]
          resetAppNativeBridgeForTests()
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-auth-checking")).toBeAbsent()
            yield* play.expect(Locator.testId("app-login-gate")).toExist()
          }).pipe(Effect.provide(testLayer))

          // 2) Pre-mount auth event (e.g. native pushed signed_out before Effect mounted) replays immediately.
          resetAppNativeBridgeForTests()
          win["__oaDesktopPostMessage"] = () => {}
          dispatchAppWorkerEvent({
            kind: "auth",
            state: "signed_out",
            accountId: "",
            email: "",
            label: ""
          })
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-auth-checking")).toBeAbsent()
            yield* play.expect(Locator.testId("app-login-gate")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
          StartAppMagicAuth.toLayer(() => Effect.never),
          VerifyAppMagicAuth.toLayer(() => Effect.never),
          StartAppOAuth.toLayer(() => Effect.never),
          HydrateAppConvex.toLayer(({ accountId }) =>
            Effect.succeed(
              AppMsg.ConvexHydrated({
                result: { accountId, conversationId: "", conversations: [], messages: [] }
              })
            )
          ),
          LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
            Effect.succeed(
              AppMsg.ConversationLoaded({
                result: { accountId, conversationId, gen, ok: true, messages: [] }
              })
            )
          ),
          SetAppConversation.toLayer(() => Effect.void),
          SaveAppUserMessage.toLayer(() => Effect.void),
          SaveAppAssistantTurn.toLayer(() => Effect.void),
          SubmitAppPrompt.toLayer(({ text }) => {
            submitted.push(text)
            return Effect.succeed(AppMsg.SubmitAck({ accepted: true }))
          }),
          InterruptAppTurn.toLayer(() => Effect.void),
          PickAppCwd.toLayer(() => Effect.void),
          ProcessAppImages.layer,
          SetAppCwd.toLayer(() => Effect.void),
          CheckAppUpdate.toLayer(() => Effect.void),
          ApplyAppUpdate.toLayer(() => Effect.void),
          ScheduleAppStreamFlush.layer,
          ScheduleAppFadeSettle.layer
        )
        resetAppNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-login-gate")).toExist()
            yield* play.click(Locator.testId("login-oauth-google"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("login-submit-email")).toBeDisabled()
            yield* play.expect(Locator.testId("login-oauth-google")).toBeDisabled()
            yield* play.expect(Locator.testId("login-oauth-apple")).toBeDisabled()
            yield* play.expect(Locator.testId("login-submit-email")).toHaveText("Continue")
            yield* play.expect(Locator.text("Sending code…")).toBeAbsent()
          }).pipe(Effect.provide(pendingOAuthLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
        const testLayer = makeAppTestLayer(submitted, {
          onSetConversation: (id) => switchedConversations.push(id),
          hydratedConversation: {
            conversationId: "conv-2",
            conversations: [
              // Deliberately unsorted input to verify OpenAgentsApp enforces strict chronological ordering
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

        resetAppNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Sidebar renders with both Convex conversations in chronological order (newest first).
            yield* play.expect(Locator.testId("app-sidebar")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-2")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-1")).toExist()
            yield* play.expect(Locator.text("Latest answer hydrated")).toExist()

            // Click earlier chat -> switches native conversation and rehydrates its Convex messages.
            yield* play.click(Locator.testId("app-sidebar-conv-conv-1-hit"))
            yield* TestHost.settle
            assert.deepStrictEqual(switchedConversations, ["conv-1"])
            yield* play.expect(Locator.text("Explain the architecture")).toExist()
            yield* play.expect(Locator.text("Rehydrated earlier architecture reply")).toExist()
            yield* play.expect(Locator.text("Latest answer hydrated")).toBeAbsent()

            // Click New chat -> clears thread and resets native conversation session.
            yield* play.click(Locator.testId("app-new-chat"))
            yield* TestHost.settle
            assert.deepStrictEqual(switchedConversations, ["conv-1", ""])
            yield* play.expect(Locator.text("Rehydrated earlier architecture reply")).toBeAbsent()

            // Toggle sidebar closed and open cleanly using the fixed top-bar toggle button.
            yield* play.expect(Locator.testId("app-header")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-toggle")).toExist()
            yield* play.click(Locator.testId("app-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-sidebar")).toBeAbsent()
            yield* play.expect(Locator.testId("app-header")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-toggle")).toExist()

            yield* play.click(Locator.testId("app-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-sidebar")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "attaches images via file picker/paste/drop, validates errors, sends with/without caption, opens lightbox, and clears on new chat",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const spy: AppTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeAppTestLayer(submitted, { spy })
        // 1x1 transparent PNG bytes
        const tinyPngBytes = Uint8Array.from([
          137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8,
          6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 255, 255,
          63, 0, 5, 254, 2, 254, 167, 53, 129, 132, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130
        ])

        resetAppNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Attach button & file input exist in the composer.
            yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
            yield* play.expect(Locator.testId("oa-attach-image-input")).toExist()
            const fileInput = Locator.testId("oa-attach-image-input")

            // Stage a valid PNG image -> thumbnail strip appears and enables captionless submit.
            const png1 = new File([tinyPngBytes], "screenshot.png", { type: "image/png" })
            yield* play.change(fileInput, { files: [png1] })
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle
            yield* play.expect(Locator.testId("oa-composer-attachments")).toExist()
            yield* play.expect(Locator.testId("oa-attachment-preview")).toExist()

            // Submit with empty draft (captionless image send).
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle
            assert.strictEqual(spy.submittedPayloads?.length, 1)
            assert.strictEqual(spy.submittedPayloads?.[0]?.text, defaultImagePrompt(1))
            assert.strictEqual(spy.submittedPayloads?.[0]?.attachments.length, 1)
            assert.strictEqual(spy.submittedPayloads?.[0]?.attachments[0]?.mimeType, "image/png")
            assert.strictEqual(spy.savedUserMessages.length, 1)
            assert.strictEqual(spy.savedUserMessages[0]?.attachments?.length, 1)

            // Staged strip clears after submit, and user bubble renders attachment gallery.
            yield* play.expect(Locator.testId("oa-composer-attachments")).toBeAbsent()
            yield* play.expect(Locator.testId("app-user-msg")).toExist()
            yield* play.expect(HtmlLocator.role("button", { name: "View screenshot.png" })).toExist()

            // Clicking the message attachment thumbnail opens the full-screen lightbox.
            yield* play.click(HtmlLocator.role("button", { name: "View screenshot.png" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("attachment-lightbox")).toExist()
            yield* play.click(HtmlLocator.role("button", { name: "Close preview" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("attachment-lightbox")).toBeAbsent()

            // Finish turn, then stage another image via clipboard paste and verify removing it works.
            dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "Looks good!" })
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
            yield* play.expect(Locator.testId("oa-attachment-preview")).toExist()
            yield* play.click(Locator.testId("oa-remove-attachment-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("oa-attachment-preview")).toBeAbsent()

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
            yield* play.expect(Locator.testId("oa-attachment-preview")).toExist()
            yield* play.click(Locator.testId("app-new-chat"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("oa-composer-attachments")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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

    // Verify mapConvexEventsToAppMessages attaches decoded __oa_attachments to the user message
    // and excludes it from the assistant activity items.
    const persisted = buildPersistedAttachments([sampleAtt])
    const reconstructed = mapConvexEventsToAppMessages([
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
    const client = new AppConvexSyncClient({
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
        resetAppNativeBridgeForTests()
        try {
          const submitted: Array<string> = []
          const setConversations: Array<string> = []
          let loadCount = 0
          const initialUserOnly: ReadonlyArray<AppMessage> = [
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
          const refreshedWithAnswer: ReadonlyArray<AppMessage> = [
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

          const baseLayer = makeAppTestLayer(submitted, {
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
            LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
              Effect.sync(() => {
                loadCount += 1
                return AppMsg.ConversationLoaded({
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
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_sync",
              email: "chris@openagents.com",
              label: "Chris"
            })
            yield* TestHost.settle

            // Initially Mac only sees the user's question from Linux (no answer yet).
            yield* play.expect(Locator.testId("app-user-msg")).toExist()
            yield* play.expect(Locator.testId("app-reply")).toBeAbsent()

            // 1. While Linux is running, a live Convex snapshot pushes remote streaming progress.
            dispatchAppLiveSnapshot({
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
                      text: "Inspecting OpenAgentsApp.ts",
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
            yield* play.expect(Locator.testId("app-reply")).toExist()

            // 2. Linux finishes and Convex pushes the completed final answer + updated sidebar list.
            dispatchAppLiveSnapshot({
              accountId: "wos_user_sync",
              conversationId: "conv-linux-1",
              lastEventSeq: 301,
              updatedMs: 1_796_012_810_047,
              remoteStreaming: false,
              messages: refreshedWithAnswer
            })
            const freshNowMs = Date.now()
            dispatchAppLiveConversations("wos_user_sync", [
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
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-linux-new")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-linux-1")).toExist()
            yield* play.expect(Locator.text("Fresh Linux chat")).toExist()

            // 3. Stale lower-sequence snapshot must NEVER overwrite the newer final answer.
            dispatchAppLiveSnapshot({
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
            yield* play.click(Locator.testId("app-sidebar-conv-conv-linux-1-hit"))
            yield* TestHost.settle
            assert.strictEqual(loadCount, 1)
            assert.strictEqual(setConversations.length, prevSetCount)

            // 5. While Mac runs a local turn and right after it finishes, shorter/stale remote snapshots
            //    must NOT erase the locally-completed turn.
            yield* play.type(Locator.testId("app-input"), "Follow-up from Mac")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle
            dispatchAppWorkerEvent({ kind: "reply", text: "Local Mac answer." })
            dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "Local Mac answer." })
            yield* TestHost.settle

            dispatchAppLiveSnapshot({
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
          resetAppNativeBridgeForTests()
        }
      })
  )

  it("folds live streamDeltas in mapConvexSnapshotToAppMessages and budgets large assistant turns", () => {
    const nowMs = 1_796_012_600_000
    const liveSnap = mapConvexSnapshotToAppMessages(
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

    const syncClient = new AppConvexSyncClient({
      getSyncToken: async () => tokenGrant,
      retryDelaysMs: [0, 0],
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly path: string
          readonly args: Record<string, unknown>
        }
        const op = String(body.args["operation"] ?? "")
        ops.push(op)
        if (op.startsWith("app-u:")) {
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
    assert.strictEqual(ops[0], "app-u:conv-serial:turn-1")
    assert.strictEqual(ops[1], "app-a:conv-serial:turn-1")
    assert.strictEqual(ops[2], "app-a:conv-serial:turn-1")
    assert.strictEqual(ops[3], "app-a:conv-serial:turn-1:min")

    // 2. Snapshot tail pagination beyond 4096 events
    const snapClient = new AppConvexSyncClient({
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
      resetAppNativeBridgeForTests()
      try {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          signInTestAccount()
          yield* TestHost.settle

          // Up-to-date state must render zero update chrome.
          dispatchAppWorkerEvent({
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
          yield* play.expect(Locator.testId("app-update-banner")).toBeAbsent()

          // Available update appears quietly in sidebar footer and dispatches applyUpdate.
          dispatchAppWorkerEvent({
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
          yield* play.expect(Locator.testId("app-update-banner")).toExist()
          yield* play.expect(Locator.testId("app-update-apply")).toHaveText("Update & Restart")

          yield* play.click(Locator.testId("app-update-apply"))
          yield* TestHost.settle
          assert.strictEqual(applyClicks, 1)

          // Error without auto-apply triggers Retry -> CheckAppUpdate.
          dispatchAppWorkerEvent({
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
          yield* play.expect(Locator.testId("app-update-retry")).toExist()
          yield* play.click(Locator.testId("app-update-retry"))
          yield* TestHost.settle
          assert.strictEqual(checkClicks, 1)
        }).pipe(
          Effect.provide(
            makeAppTestLayer(submitted, {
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
        resetAppNativeBridgeForTests()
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
        const testLayer = makeAppTestLayer(submitted)
        resetAppNativeBridgeForTests()
        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          if (typeof payload === "object" && payload !== null) {
            const msg = payload as Record<string, unknown>
            posted.push(msg)
            if (msg["method"] === "creditsStatus") {
              const id = String(msg["id"] ?? "")
              const onResponse = win["__oaAppRpc"] as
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
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_chris",
              email: "chris@openagents.com",
              label: "chris@openagents.com"
            })
            yield* TestHost.settle

            // Credits appear in the sidebar only, without any "3d left" expiry countdown.
            yield* play.expect(Locator.testId("app-sidebar-credits")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-credits-amount")).toHaveText("$50.00")
            yield* play.expect(Locator.testId("app-composer-credits")).toBeAbsent()
            yield* play.expect(Locator.text("3d left")).toBeAbsent()

            // Sidebar toggle lives in the fixed top header bar in both open and collapsed states.
            yield* play.expect(Locator.testId("app-header")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-toggle")).toExist()
            yield* play.click(Locator.testId("app-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-header")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-toggle")).toExist()
            yield* play.click(Locator.testId("app-sidebar-toggle"))
            yield* TestHost.settle

            // Bottom-left account row opens the flyout popover, shows formatted version, and Sign out posts authLogout.
            dispatchAppWorkerEvent({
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

            yield* play.expect(Locator.testId("app-account-menu-trigger")).toExist()
            yield* play.expect(Locator.testId("app-logout-btn")).toBeAbsent()
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("sidebar-account-menu-popup")).toExist()
            yield* play.expect(Locator.testId("account-menu-item-sign-out")).toExist()
            yield* play.expect(Locator.testId("sidebar-account-menu-version")).toHaveText("v1.0.0-rc5")

            // Dev builds append -dev.<shortHash> cleanly in the same expanded bottom-left slot.
            dispatchAppWorkerEvent({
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
          resetAppNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "opens full-pane Settings view with only Account, Credits, Model, and Approvals while parking IDE dock bloat",
    () =>
      Effect.gen(function* () {
        const testLayer = makeAppTestLayer([])
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevOverride = win["__oaDesktopPostMessage"]
        const prevIdeBridge = win["__oaIdeBridge"]
        const idePrefsCalls: Array<Record<string, unknown>> = []
        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const msg = payload as Record<string, unknown>
          if (msg["method"] === "creditsStatus" && typeof msg["id"] === "string") {
            const rpcId = msg["id"]
            queueMicrotask(() => {
              const rpc = win["__oaAppRpc"] as ((id: string, result: unknown) => void) | undefined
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
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_chris",
              email: "chris@openagents.com",
              label: "Christopher David"
            })
            yield* TestHost.settle

            // Desktop has no corner model selector (it lives in Settings); right IDE dock and modal are removed
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-dock")).toBeAbsent()
            yield* play.expect(Locator.testId("desktop-ide-settings")).toBeAbsent()

            // Open full-pane Settings via Account menu
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("app-settings-view")).toExist()
            yield* play.expect(Locator.testId("app-settings-signout")).toExist()
            yield* play.expect(Locator.testId("app-settings-credits-amount")).toHaveText("$48.84")
            yield* play.expect(Locator.testId("app-settings-model-select")).toExist()
            yield* play.expect(Locator.testId("app-settings-approvals-switch")).toExist()
            // No cramped modal or parked sections
            yield* play.expect(Locator.testId("desktop-ide-settings")).toBeAbsent()
            yield* play.expect(Locator.text("Preferred External Editor")).toBeAbsent()
            yield* play.expect(Locator.text("Code Font Size")).toBeAbsent()

            // Toggle Tool Approvals switch -> persists via ideSetPreferences
            yield* play.click(Locator.testId("app-settings-approvals-switch"))
            yield* TestHost.settle
            assert.ok(idePrefsCalls.some((p) => p["interactiveApprovals"] === true))

            // Back to chat closes Settings cleanly
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-settings-back"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-settings-view")).toBeAbsent()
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
            dispatchAppLiveConversations("wos_user_chris", [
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

            yield* play.expect(Locator.testId("app-sidebar-conv-conv-fresh-1")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-old-1")).toBeAbsent()
            yield* play.expect(Locator.testId("app-load-more-btn")).toHaveText("More")

            yield* play.click(Locator.testId("app-load-more-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-old-1")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-old-10")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-old-11")).toBeAbsent()
            yield* play.expect(Locator.testId("app-load-more-btn")).toHaveText("More")

            yield* play.click(Locator.testId("app-load-more-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-sidebar-conv-conv-old-13")).toExist()
            yield* play.expect(Locator.testId("app-load-more-btn")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
        const spy: AppTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeAppTestLayer(submitted, {
          onSetConversation: (id) => switchedConversations.push(id),
          onInterrupt: (id) => interruptedConversations.push(id),
          spy
        })

        resetAppNativeBridgeForTests()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // 1. Start Chat A and stream partial activity + reply.
            yield* play.type(Locator.testId("app-input"), "Read all open Psionic issues")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle

            const convA = spy.submittedPayloads?.[0]?.conversationId ?? ""
            assert.ok(convA.length > 0, "Submit must carry conversationId for Chat A")

            const t0 = Date.now()
            dispatchAppWorkerEvent(
              { kind: "thought", text: "Checking gh issue list", conversationId: convA },
              t0 + 10
            )
            dispatchAppWorkerEvent(
              { kind: "ask", command: "gh issue list", ticket: 1, conversationId: convA },
              t0 + 50
            )
            dispatchAppWorkerEvent(
              { kind: "reply", text: "Partial A reply.\n\n", conversationId: convA },
              t0 + 100
            )
            yield* TestHost.settle

            // New chat button MUST stay enabled while Chat A is streaming!
            yield* play.expect(Locator.testId("app-new-chat")).toBeDisabled(false)
            yield* play.expect(Locator.testId("app-stop")).toExist()

            // 2. Click New chat while Chat A is STILL streaming.
            yield* play.click(Locator.testId("app-new-chat"))
            yield* TestHost.settle

            assert.deepStrictEqual(switchedConversations, [""])
            yield* play.expect(Locator.testId("app-thread")).toBeAbsent()
            yield* play.expect(Locator.testId("app-stop")).toBeAbsent()
            yield* play.expect(Locator.testId("app-submit")).toExist()

            // Sidebar keeps Chat A marked as running in the background.
            yield* play
              .expect(
                Locator.inside(
                  Locator.testId(`app-sidebar-conv-${convA}`),
                  Locator.attr("data-state", "working")
                )
              )
              .toExist()

            // 3. Start Chat B concurrently while Chat A is still running!
            yield* play.type(Locator.testId("app-input"), "Summarize changelog")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle

            const convB = spy.submittedPayloads?.[1]?.conversationId ?? ""
            assert.ok(convB.length > 0 && convB !== convA, "Chat B must have a distinct conversationId")

            // 4. Interleave events from Chat A (background) and Chat B (foreground): zero crosstalk.
            dispatchAppWorkerEvent(
              { kind: "command", command: "gh issue list", exit: 0, timedOut: false, output: "9 issues", conversationId: convA },
              t0 + 200
            )
            dispatchAppWorkerEvent(
              { kind: "reply", text: "All 9 Psionic issues summarized.", conversationId: convA },
              t0 + 250
            )
            dispatchAppWorkerEvent(
              { kind: "reply", text: "Changelog highlights ready.\n\n", conversationId: convB },
              t0 + 300
            )
            yield* TestHost.settle

            // Foreground shows ONLY Chat B, never Chat A's background tokens.
            yield* play.expect(Locator.text("Changelog highlights ready.")).toExist()
            yield* play.expect(Locator.text("All 9 Psionic issues summarized.")).toBeAbsent()

            // 5. Chat A finishes in the background -> persists to Convex and flips sidebar state to idle.
            dispatchAppWorkerEvent(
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
                  Locator.testId(`app-sidebar-conv-${convA}`),
                  Locator.attr("data-state", "working")
                )
              )
              .toBeAbsent()
            // Chat B is still streaming in the foreground.
            yield* play.expect(Locator.testId("app-stop")).toExist()

            // 6. Click back on Chat A while Chat B is still streaming -> restores completed Chat A immediately,
            //    and Chat B keeps its running indicator in the sidebar!
            yield* play.click(Locator.testId(`app-sidebar-conv-${convA}-hit`))
            yield* TestHost.settle

            yield* play.expect(Locator.text("All 9 Psionic issues summarized.")).toExist()
            yield* play.expect(Locator.testId("app-stop")).toBeAbsent()
            yield* play
              .expect(
                Locator.inside(
                  Locator.testId(`app-sidebar-conv-${convB}`),
                  Locator.attr("data-state", "working")
                )
              )
              .toExist()

            // 7. Click back on Chat B while it is still streaming -> restores live stream and stop targets ONLY Chat B.
            yield* play.click(Locator.testId(`app-sidebar-conv-${convB}-hit`))
            yield* TestHost.settle

            yield* play.expect(Locator.text("Changelog highlights ready.")).toExist()
            yield* play.expect(Locator.testId("app-stop")).toExist()

            yield* play.click(Locator.testId("app-stop"))
            yield* TestHost.settle
            assert.deepStrictEqual(interruptedConversations, [convB])

            // 8. Keyboard/menu shortcut dispatchAppNewChat also works immediately while streaming.
            dispatchAppNewChat()
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-thread")).toBeAbsent()
            yield* play.expect(Locator.testId("app-submit")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
        const apiCalls: Array<{ readonly method: string; readonly path: string; readonly payload?: Record<string, unknown> | undefined }> = []
        const projectsDb = [
          {
            id: "proj_core",
            teamId: "team_oa",
            name: "Core Product",
            description: "Desktop & mobile coding agent",
            goal: "Ship v1 everywhere",
            instructions: "Use @effect/ui",
            githubRepo: "OpenAgentsInc/openagents",
            repos: [{ slug: "OpenAgentsInc/openagents" }],
            visibility: "team",
            pinned: true,
            archived: false,
            coordinatorConversationId: "conv_coord_core",
            updatedAtMs: Date.now()
          }
        ]
        const testLayer = makeAppTestLayer(submitted, {
          onSetConversation: (id) => switchedConversations.push(id)
        })
        try {
          resetAppNativeBridgeForTests()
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
              const fn = win["__oaAppRpc"]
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
            apiCalls.push({ method: httpMethod, path: reqPath, payload: reqPayload })
            const decode = <A, I>(s: Schema.Codec<A, I>): A | null => {
              try { return Schema.decodeUnknownSync(s)(reqPayload) } catch (err) { reply({ ok: false, status: 400, data: null, error: `Invalid payload: ${String(err)}` }); return null }
            }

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
              const decoded = decode(UpsertProjectRequest)
              if (!decoded) return
              const created = {
                id: "proj_psionic", teamId: decoded.teamId ?? "team_oa", name: decoded.name,
                description: decoded.description ?? "", goal: decoded.goal ?? "", instructions: decoded.instructions ?? "",
                githubRepo: decoded.githubRepo ?? decoded.repos?.[0]?.slug ?? "", repos: decoded.repos ? [...decoded.repos] : [],
                visibility: decoded.visibility ?? "team", pinned: Boolean(decoded.pinned), archived: false,
                coordinatorConversationId: "conv_coord_psionic", updatedAtMs: Date.now()
              }
              projectsDb.push(created)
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
              if (!decode(SpawnProjectThreadRequest)) return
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
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // 1. Auto-selected OpenAgents team and rendered Core Product in sidebar Projects group!
            // The team switcher lives in the Profile menu. Projects are one row, not a list.
            yield* play.expect(Locator.testId("account-menu-workspace-team_oa")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-projects-btn")).toExist()
            yield* play.expect(Locator.testId("app-sidebar-project-proj_core")).toBeAbsent()

            // 2. Sidebar Teams icon button is removed; open Teams view via account menu and verify team row renders.
            yield* play.expect(Locator.testId("app-sidebar-teams-btn")).toBeAbsent()
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-teams"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-teams-view")).toExist()
            yield* play.expect(Locator.testId("app-team-row-team_oa")).toExist()

            // 3. Open Projects view and create a new project ("Psionic").
            yield* play.click(Locator.testId("app-sidebar-projects-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-projects-view")).toExist()
            yield* play.expect(Locator.testId("app-project-row-proj_core")).toExist()

            yield* play.click(Locator.testId("app-projects-new-btn"))
            yield* TestHost.settle
            yield* play.type(Locator.testId("app-project-name-input"), "Psionic")
            yield* play.type(Locator.testId("app-project-goal-input"), "Ship Inkling 2 Mini")
            yield* play.type(Locator.testId("app-project-repo-input"), "OpenAgentsInc/pqc")
            yield* play.click(Locator.testId("app-project-add-repo-btn"))
            yield* play.click(Locator.testId("app-project-quick-repo-OpenAgentsInc/openagents"))
            yield* play.click(Locator.testId("app-project-save-btn"))
            yield* TestHost.settle

            // 4. Creating a project opens its workspace. Its linked repos are in Settings.
            yield* play.expect(Locator.testId("app-project-workspace-view")).toExist()
            yield* play.expect(Locator.text("Psionic")).toExist()
            yield* play.click(Locator.testId("app-project-tabs-settings"))
            yield* TestHost.settle
            yield* play.expect(Locator.text("OpenAgentsInc/pqc")).toExist()
            yield* play.expect(Locator.text("OpenAgentsInc/openagents")).toExist()

            // 5. Switch to Threads and start a new project thread -> jumps directly into OpenAgentsApp chat!
            yield* play.click(Locator.testId("app-project-tabs-threads"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-project-thread-conv_thread_1")).toExist()
            yield* play.type(Locator.testId("app-project-thread-title"), "Wire GPU kernels")
            yield* play.type(Locator.testId("app-project-thread-prompt"), "Add CUDA smoke check")
            yield* play.click(Locator.testId("app-project-thread-spawn-btn"))
            yield* TestHost.settle

            assert.ok(switchedConversations.includes("conv_spawned_99"))
            const createCall = apiCalls.find((c) => c.method === "POST" && c.path === "/api/projects")
            assert.deepStrictEqual(createCall?.payload?.["repos"], [{ slug: "OpenAgentsInc/pqc" }, { slug: "OpenAgentsInc/openagents" }])
            assert.ok(apiCalls.some((c) => c.method === "POST" && c.path === "/api/projects/proj_psionic/threads"))
          }).pipe(Effect.provide(testLayer))
        } finally {
          try {
            window.localStorage?.removeItem?.("oa_bare_active_team_id")
          } catch {
            // ignore in environments without localStorage
          }
          resetAppNativeBridgeForTests()
          if (prevOverride === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevOverride
        }
      })
  )

  it.effect(
    "renders live subagents strip, activity rows, split-view transcript side pane, stop/steer controls, and autonomous wakeup turns",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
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
            dispatchAppWorkerEvent({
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
              const rpc = win["__oaAppRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true, balanceUsdMicros: 91_290_000, starterClaimed: true })
            })
            return
          }
          if (method === "getSubagentDetail") {
            detailRequests.push(String(rec["subagentId"] ?? ""))
            queueMicrotask(() => {
              const rpc = win["__oaAppRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: false, subagent: null })
            })
            return
          }
          if (method === "stopSubagent") {
            const subId = String(rec["subagentId"] ?? "")
            stoppedIds.push(subId)
            queueMicrotask(() => {
              const rpc = win["__oaAppRpc"] as ((id: string, res: unknown) => void) | undefined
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
              const rpc = win["__oaAppRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true })
            })
            return
          }
        }

        const spy: AppTestSpy = {
          savedUserMessages: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeAppTestLayer([], { spy })

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle

            // Submit parent prompt launching 2 parallel background subagents
            yield* play.type(Locator.testId("app-input"), "Delegate Wave 1 to 2 parallel subagents")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle

            dispatchAppWorkerEvent({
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
            dispatchAppWorkerEvent({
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
            dispatchAppWorkerEvent({ kind: "reply", text: "Launched Wave 1 across 2 parallel subagents." }, 1100)
            dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 1200)
            yield* TestHost.settle

            // Even after parent turn ended, BOTH subagents stay visible & running in ActivityGroup, header pill, and live strip!
            yield* play.expect(Locator.testId("app-header-subagents-btn")).toHaveText(/Subagents\s*2/)
            yield* play.expect(Locator.testId("app-subagents-strip")).toExist()
            yield* play.expect(Locator.testId("app-subagent-card-ses_sub_alpha")).toExist()
            yield* play.expect(Locator.testId("app-subagent-card-ses_sub_beta")).toExist()
            yield* play.expect(Locator.testId("act-subagent-ses_sub_alpha")).toExist()
            yield* play.expect(Locator.testId("act-subagent-ses_sub_beta")).toExist()
            // Because subagents are still running, ActivityGroup stays live-expanded with "Ran 2 subagents" header!
            yield* play.expect(Locator.testId("ai-activity-summary")).toHaveText("Ran 2 subagents")

            // Stream live thoughts + tools + worktree move + reply from subagent alpha
            dispatchAppWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "thought", text: "Inspecting inkling-metal.c for pm_open()." }
            }, 2000)
            dispatchAppWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "view", id: "read-1", path: "psionic/platform/inkling-metal.c", found: true }
            }, 2200)
            dispatchAppWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "ask", id: "cmd-1", command: "make probe-test", filePath: "" }
            }, 2400)
            dispatchAppWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "command", id: "cmd-1", command: "make probe-test", exit: 0, timedOut: false, output: "OK" }
            }, 2600)
            yield* TestHost.settle

            // Click subagent alpha card -> opens split-view Subagent Transcript Side Pane with live thoughts & tools
            yield* play.click(Locator.testId("app-subagent-open-ses_sub_alpha"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-subagent-pane")).toExist()
            yield* play.expect(Locator.testId("app-subagent-tabs")).toExist()
            yield* play.expect(Locator.testId("app-subagent-prompt")).toHaveText(
              "Implement --probe-hw in psionic/platform/"
            )
            yield* play.expect(
              Locator.inside(Locator.testId("app-subagent-scroll"), Locator.text("Inspecting inkling-metal.c"))
            ).toExist()
            yield* play.expect(
              Locator.inside(Locator.testId("app-subagent-scroll"), Locator.text("make probe-test"))
            ).toExist()
            assert.ok(detailRequests.includes("ses_sub_alpha"))

            // Send a live steer message to subagent alpha
            yield* play.type(Locator.testId("app-subagent-input"), "Also check CUDA fallback")
            yield* play.click(Locator.testId("app-subagent-send"))
            yield* TestHost.settle
            assert.deepStrictEqual(steeredMessages, [
              { subagentId: "ses_sub_alpha", text: "Also check CUDA fallback" }
            ])

            // Switch to subagent beta tab and stop it
            yield* play.click(Locator.testId("app-subagent-tab-ses_sub_beta"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-subagent-prompt")).toHaveText(
              "Implement pure-Node store in apps/desktop/"
            )
            yield* play.click(Locator.testId("app-subagent-pane-stop"))
            yield* TestHost.settle
            assert.deepStrictEqual(stoppedIds, ["ses_sub_beta"])
            yield* play.expect(Locator.testId("app-header-subagents-btn")).toHaveText(/Subagents\s*1/)

            // Complete subagent alpha, then simulate OpenCode autonomous parent wakeup (`turn_started`)
            dispatchAppWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "reply", text: "Finished #14194 with all checks passing." }
            }, 3000)
            dispatchAppWorkerEvent({
              kind: "subagent_activity",
              subagentId: "ses_sub_alpha",
              delta: { kind: "status", status: "completed" }
            }, 3100)
            dispatchAppWorkerEvent({
              kind: "turn_started",
              sessionId: "ses_parent_1",
              autonomous: true
            }, 3200)
            dispatchAppWorkerEvent({
              kind: "reply",
              text: "Subagent #14194 finished cleanly!"
            }, 3300)
            dispatchAppWorkerEvent({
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
            dispatchAppWorkerEvent({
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
            dispatchAppWorkerEvent({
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
            yield* play.click(Locator.testId("app-subagent-pane-close"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-subagent-pane")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
          overrides: Partial<AppLocalModelSnapshot> = {}
        ): AppLocalModelSnapshot => ({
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

        const testLayer = makeAppTestLayer([])
        resetAppNativeBridgeForTests()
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
              const rpc = win["__oaAppRpc"] as ((id: string, result: unknown) => void) | undefined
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
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Corner model dropdown MUST remain absent on Electron (0d3319c192)
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()

            // Open Settings via Account menu
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            // Local Models (Psionic) card renders with Apple Silicon hardware row and $0.00 (Local) badge
            yield* play.expect(Locator.testId("app-settings-local-models")).toExist()
            yield* play.expect(Locator.testId("app-local-model-hardware")).toHaveText(
              "Apple M5 Max · 128 GB unified · Psionic Metal · 250.00 GB freeSupportedRe-probe"
            )
            yield* play.expect(Locator.testId("app-local-model-server-badge")).toHaveText("Idle")

            // Pick Inkling 2 Mini (Local · $0) in Default Model before weights are downloaded -> highlights card
            yield* play.click(Locator.testId("app-settings-model-select"))
            yield* TestHost.settle
            yield* play.click(Locator.text("Inkling 2 Mini (Local · $0)"))
            yield* TestHost.settle

            yield* play
              .expect(Locator.testId("app-settings-local-models"))
              .toHaveAttribute("data-highlighted", "true")
            yield* play.expect(Locator.testId("app-local-model-download-callout")).toExist()
            yield* play.expect(Locator.testId("app-local-model-download-btn")).toExist()

            // Simulate $0.00 unclaimed credits refresh while local model is selected:
            // starter-credit claim gate MUST stay suppressed and Settings shows $0.00 (Local).
            simulateZeroUnclaimedCredits = true
            dispatchAppWorkerEvent({ kind: "creditsRefresh", autoClaim: false })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-claim-credits-gate")).toBeAbsent()
            yield* play.expect(Locator.testId("app-settings-credits-amount")).toHaveText("$0.00")

            // Click Download -> calls localModelStartDownload
            yield* play.click(Locator.testId("app-local-model-download-btn"))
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

            yield* play.expect(Locator.testId("app-local-model-progress")).toExist()
            yield* play
              .expect(Locator.testId("app-local-model-progress-text"))
              .toHaveText("8.42 GB / 17.63 GB · 68.4 MB/s · ETA 2m 14s")
            yield* play.expect(Locator.testId("app-local-model-pause-btn")).toExist()
            yield* play.expect(Locator.testId("app-local-model-cancel-btn")).toExist()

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
              .expect(Locator.testId("app-local-model-progress-text"))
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
              .expect(Locator.testId("app-settings-local-models"))
              .toHaveAttribute("data-highlighted", "false")
            yield* play.expect(Locator.testId("app-local-model-verify-btn")).toExist()
            yield* play.expect(Locator.testId("app-local-model-delete-btn")).toExist()
            yield* play.expect(Locator.testId("app-local-model-server-badge")).toHaveText("Loading model…")

            // Open collapsible Advanced drawer and save HF token
            yield* play.click(Locator.testId("app-local-model-advanced-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-local-model-advanced")).toExist()
            yield* play.expect(Locator.testId("app-local-model-ctx-select")).toExist()
            yield* play.expect(Locator.testId("app-local-model-effort-select")).toExist()
            yield* play.expect(Locator.testId("app-local-model-import-btn")).toExist()
            yield* play.expect(Locator.testId("app-local-model-reveal-btn")).toExist()

            yield* play.type(Locator.testId("app-local-model-hf-input"), "hf_demo_token")
            yield* play.click(Locator.testId("app-local-model-hf-save"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) => c.method === "localModelSetHfToken" && c.params?.["token"] === "hf_demo_token"
              )
            )
            yield* play.expect(Locator.testId("app-local-model-hf-saved-badge")).toExist()

            // Return to Chat: $0.00 credits claim gate is suppressed, sidebar shows $0.00 (Local),
            // warmup banner renders above composer, and image attach is disabled with text-only tooltip!
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-settings-back"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("app-claim-credits-gate")).toBeAbsent()
            yield* play.expect(Locator.testId("app-sidebar-credits-amount")).toHaveText("$0.00")
            yield* play.expect(Locator.testId("app-local-warmup-banner")).toHaveText(
              "Loading Inkling 2 Mini on Psionic Metal…"
            )
            yield* play.expect(Locator.testId("desktop-ide-model-select")).toBeAbsent()
            yield* play
              .expect(Locator.testId("oa-attach-image-btn"))
              .toHaveAttribute("data-disabled", "true")
            yield* play
              .expect(Locator.testId("oa-attach-image-btn"))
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

            yield* play.expect(Locator.testId("oa-attachment-preview")).toBeAbsent()
            yield* play
              .expect(Locator.testId("app-attachment-error"))
              .toHaveText("Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images.")

            // Transition server to ready -> warmup banner disappears cleanly
            currentSnap = {
              ...currentSnap,
              server: { ...currentSnap.server, state: "ready" }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-local-warmup-banner")).toBeAbsent()
          }).pipe(
            Effect.provide(testLayer),
            Effect.ensuring(
              Effect.sync(() => {
                resetAppNativeBridgeForTests()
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
        const testLayer = makeAppTestLayer([])
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevHostAttr = document.documentElement.getAttribute("data-desktop-host")
        const prevMobileAttr = document.documentElement.getAttribute("data-mobile-os")

        yield* Effect.gen(function* () {
          // Part 1: Unsupported Electron device (e.g. Intel Mac / no NVIDIA GPU)
          resetAppNativeBridgeForTests()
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
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("app-local-model-unsupported")).toExist()
            yield* play
              .expect(
                Locator.text("No supported GPU detected.")
              )
              .toExist()
            yield* play
              .expect(Locator.testId("app-local-model-download-btn"))
              .toHaveAttribute("aria-disabled", "true")
          }).pipe(Effect.provide(testLayer))

          // Part 2: Web, iOS, and Android hosts render ZERO Psionic download/local-model controls
          for (const host of ["web", "ios", "android"] as const) {
            resetAppNativeBridgeForTests()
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
              const play = yield* HtmlPlay.make(OpenAgentsApp, {})
              // Signed-out login screen on Web/iOS/Android MUST NEVER show Electron local-only button
              dispatchAppWorkerEvent({ kind: "auth", state: "signed_out" })
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-login-gate")).toExist()
              yield* play.expect(Locator.testId("app-local-only-btn")).toBeAbsent()

              signInTestAccount()
              yield* TestHost.settle
              // Ensure sidebar is open on mobile narrow mode before clicking account menu
              if (play.root.all(Locator.testId("app-sidebar")).length === 0) {
                // On phone the mark opens the tree, and Threads > More opens the drawer.
                yield* play.click(Locator.testId("app-nav-mark"))
                yield* TestHost.settle
                if (play.root.all(Locator.testId("app-nav-row-threads:more")).length === 0) {
                  yield* play.click(Locator.testId("app-nav-row-threads"))
                  yield* TestHost.settle
                }
                yield* play.click(Locator.testId("app-nav-row-threads:more"))
                yield* TestHost.settle
              }
              yield* play.click(Locator.testId("app-account-menu-trigger"))
              yield* TestHost.settle
              yield* play.click(Locator.testId("account-menu-item-settings"))
              yield* TestHost.settle

              yield* play.expect(Locator.testId("app-settings-view")).toExist()
              yield* play.expect(Locator.testId("app-settings-local-models")).toBeAbsent()
              yield* play.expect(Locator.testId("app-local-model-download-btn")).toBeAbsent()
              yield* play.expect(Locator.testId("app-local-model-variant-select")).toBeAbsent()
              yield* play.expect(Locator.testId("app-local-model-dspark")).toBeAbsent()
              yield* play.expect(Locator.text("Local Models (Psionic)")).toBeAbsent()
              assert.strictEqual(
                invokedMethods.some((m) => m.startsWith("localModel")),
                false,
                `Host "${host}" must never invoke localModel* IPC methods`
              )
            }).pipe(Effect.provide(testLayer))
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              resetAppNativeBridgeForTests()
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
    "supports Electron logged out local_only mode, DSpark 1-click install/toggle/remove UI, live telemetry readout, and Log in for Cloud upgrade",
    () =>
      Effect.gen(function* () {
        const makeLocalSnap = (
          overrides: Partial<AppLocalModelSnapshot> = {}
        ): AppLocalModelSnapshot => ({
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
        const spy: AppTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeAppTestLayer(submitted, { spy })
        resetAppNativeBridgeForTests()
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
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          // Stay signed out on Electron -> bareLocalModelSubscription MUST still fetch localModelGetState
          dispatchAppWorkerEvent({ kind: "auth", state: "signed_out" })
          yield* TestHost.settle

          assert.ok(
            ideCalls.some((c) => c.method === "localModelGetState"),
            "Electron login screen must fetch localModelGetState before login"
          )
          yield* play.expect(Locator.testId("app-login-gate")).toExist()
          yield* play.expect(Locator.testId("app-local-only-btn")).toExist()
          yield* play
            .expect(Locator.testId("app-local-only-btn"))
            .toHaveText("Use local")

          // Click bottom skip text link before base weights are installed -> lands on Home screen with centered guided download widget (NOT Settings)
          yield* play.click(Locator.testId("app-local-only-btn"))
          yield* TestHost.settle

          yield* play.expect(Locator.testId("app-login-gate")).toBeAbsent()
          yield* play.expect(Locator.testId("app-settings-view")).toBeAbsent()
          yield* play.expect(Locator.testId("app-home-local-setup")).toExist()
          yield* play
            .expect(Locator.testId("app-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "ready_to_download")
          // One pair, one ring, one button: no step rail and no description.
          yield* play.expect(Locator.testId("app-home-local-steps")).toBeAbsent()
          yield* play.expect(Locator.testId("app-home-local-title")).toHaveText(/Local \$0/)
          yield* play
            .expect(Locator.testId("app-home-local-hardware"))
            .toHaveText(/Apple M5 Max/)
          yield* play.expect(Locator.testId("app-home-local-download-btn")).toExist()
          // Suppress duplicate base-model banner above composer while centered widget is showing
          yield* play.expect(Locator.testId("app-local-download-banner")).toBeAbsent()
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
          yield* play.click(Locator.testId("app-home-local-download-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelStartDownload"))
          yield* play
            .expect(Locator.testId("app-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "downloading")
          yield* play.expect(Locator.testId("app-home-local-progress-pct")).toHaveText("42%")
          yield* play.expect(Locator.testId("app-home-local-pause-btn")).toExist()
          yield* play.expect(Locator.testId("app-local-download-banner")).toBeAbsent()

          // Pause & Cancel inside the centered home widget
          yield* play.click(Locator.testId("app-home-local-pause-btn"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("app-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "paused")
          yield* play.expect(Locator.testId("app-home-local-resume-btn")).toExist()
          // Cancel sits behind the More menu.
          yield* play.click(Locator.testId("app-home-local-more"))
          yield* TestHost.settle
          yield* play.click(Locator.text("Cancel download"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("app-home-local-setup"))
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
            .expect(Locator.testId("app-home-local-setup"))
            .toHaveAttribute("data-setup-phase", "unsupported")
          yield* play.expect(Locator.testId("app-home-local-unsupported")).toExist()
          yield* play.expect(Locator.testId("app-home-local-signin-primary-btn")).toExist()
          // Restore supported snapshot and open Local settings via footer link
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle
          yield* play.click(Locator.testId("app-home-local-more"))
          yield* TestHost.settle
          yield* play.click(Locator.text("Local settings"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-settings-view")).toExist()
          yield* play.expect(Locator.testId("app-settings-local-models")).toExist()

          // Settings -> Account shows "Sign in for Cloud Models & Sync" button in local_only mode
          yield* play.expect(Locator.testId("app-settings-signin-btn")).toExist()
          yield* play
            .expect(Locator.testId("app-settings-signin-btn"))
            .toHaveText("Log in")

          // Verify DSpark switch starts OFF while not installed (never falsely checked)
          yield* play.expect(Locator.testId("app-local-model-dspark")).toExist()
          yield* play.expect(Locator.testId("app-local-model-dspark-install-btn")).toExist()
          yield* play
            .expect(Locator.testId("app-local-model-dspark-switch"))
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
          yield* play.expect(Locator.testId("app-local-model-resume-btn")).toExist()
          yield* play.expect(Locator.testId("app-local-model-pause-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("app-local-model-dspark-progress")).toExist()
          yield* play.expect(Locator.text("Paused · 524.3 MB / 17.63 GB (3%)")).toExist()
          // Composer banner labels DSpark download explicitly instead of Inkling 2 Mini
          yield* play.click(Locator.testId("app-header-menu"))
          yield* TestHost.settle
          yield* play.click(Locator.testId("app-settings-back"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("app-local-download-banner"))
            .toHaveText(/^Fast Decode \(DSpark\) \d+%/)
          // Return to Settings and restore idle snapshot before 1-click Install DSpark
          yield* play.click(Locator.testId("app-local-composer-more"))
          yield* TestHost.settle
          yield* play.click(Locator.text("Local models"))
          yield* TestHost.settle
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle

          // Verify DSpark 1-click Install -> Active badge -> live telemetry readout -> Switch OFF -> Remove DSpark
          yield* play.click(Locator.testId("app-local-model-dspark-install-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelDownloadDspark"))
          yield* play.expect(Locator.testId("app-local-model-dspark-badge")).toHaveText("Active")
          yield* play.expect(Locator.testId("app-local-model-dspark-remove-btn")).toExist()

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
            .expect(Locator.testId("app-local-model-telemetry"))
            .toHaveText("Last turn: 142.0 tok/s · 94% prefix cache hit · $0.00 · DSpark")

          // Toggle DSpark switch OFF -> invokes localModelToggleDspark({ enabled: false })
          yield* play.click(Locator.testId("app-local-model-dspark-switch"))
          yield* TestHost.settle
          assert.ok(
            ideCalls.some(
              (c) => c.method === "localModelToggleDspark" && c.params?.["enabled"] === false
            )
          )
          yield* play.expect(Locator.testId("app-local-model-dspark-badge")).toHaveText("Installed (Off)")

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
            .expect(Locator.testId("app-local-model-dspark-switch"))
            .toHaveAttribute("disabled", "")
          emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
          yield* TestHost.settle

          // Click Remove DSpark -> invokes localModelDeleteDspark
          yield* play.click(Locator.testId("app-local-model-dspark-remove-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelDeleteDspark"))
          yield* play.expect(Locator.testId("app-local-model-dspark-install-btn")).toExist()

          // Return to Chat in local_only mode -> installed weights clear the centered setup widget & chat works offline with zero cloud writes or $0 claim gate
          yield* play.click(Locator.testId("app-header-menu"))
          yield* TestHost.settle
          yield* play.click(Locator.testId("app-settings-back"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-home-local-setup")).toBeAbsent()
          yield* play.expect(Locator.testId("app-claim-credits-gate")).toBeAbsent()
          yield* play.expect(Locator.testId("app-sidebar-credits-amount")).toHaveText("$0.00")

          // Selecting a Cloud model in local_only mode displays inline sign-in / switch-to-local CTA and blocks black-holing
          yield* play.click(Locator.testId("app-model-trigger"))
          yield* TestHost.settle
          yield* play.click(Locator.testId("model-picker-row-google/gemini-4-neon"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-local-cloud-auth-banner")).toExist()
          yield* play
            .expect(Locator.testId("app-local-cloud-auth-banner"))
            .toHaveText(/^Gemini 4 Neon needs login/)
          yield* play.type(Locator.testId("app-input"), "Refactor foo.ts locally")
          yield* play.expect(Locator.testId("app-submit")).toHaveAttribute("aria-disabled", "true")
          // More -> "Use Inkling 2 Mini" switches back to local and preserves the user's draft
          yield* play.click(Locator.testId("app-local-cloud-more"))
          yield* TestHost.settle
          yield* play.click(Locator.text("Use Inkling 2 Mini"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-local-cloud-auth-banner")).toBeAbsent()
          yield* play.click(Locator.testId("app-submit"))
          yield* TestHost.settle
          assert.deepStrictEqual(submitted, ["Refactor foo.ts locally"])
          dispatchAppWorkerEvent({ kind: "reply", text: "Done offline with Inkling 2 Mini." })
          dispatchAppWorkerEvent({
            kind: "ended",
            ending: "finished",
            text: "Done offline with Inkling 2 Mini."
          })
          yield* TestHost.settle
          yield* play.expect(Locator.text("Done offline with Inkling 2 Mini.")).toExist()
          assert.strictEqual(spy.savedUserMessages.length, 0)
          assert.strictEqual(spy.savedAssistantTurns.length, 0)

          // Start New Chat and switch back to offline conversation via sidebar
          yield* play.click(Locator.testId("app-new-chat"))
          yield* TestHost.settle
          yield* play.expect(Locator.text("Done offline with Inkling 2 Mini.")).toBeAbsent()
          yield* play.click(HtmlLocator.role("button", { name: "Refactor foo.ts locally" }))
          yield* TestHost.settle
          yield* play.expect(Locator.text("Done offline with Inkling 2 Mini.")).toExist()

          // Account menu in local_only mode exposes "Sign in for Cloud Models & Sync" -> returns to login gate
          yield* play.click(Locator.testId("app-account-menu-trigger"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("account-menu-item-sign-in")).toExist()
          yield* play.click(Locator.testId("account-menu-item-sign-in"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-login-gate")).toExist()
          assert.ok(postedMessages.some((m) => m["method"] === "exitLocalOnly"))
        }).pipe(
          Effect.provide(testLayer),
          Effect.ensuring(
            Effect.sync(() => {
              resetAppNativeBridgeForTests()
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
        resetAppNativeBridgeForTests()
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

        let currentSnap: AppLocalModelSnapshot = {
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
            dispatchAppWorkerEvent({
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
              const rpc = win["__oaAppRpc"] as ((id: string, res: unknown) => void) | undefined
              rpc?.(id, { ok: true, balanceUsdMicros: 50_000_000, starterClaimed: true })
            })
          }
        }

        const submitted: Array<string> = []
        const testLayer = makeAppTestLayer(submitted)

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          yield* TestHost.settle

          // 1. Composer shows the OpenCode-style model chip next to the working dir picker.
          yield* play.expect(Locator.testId("app-model-trigger")).toExist()
          yield* play.expect(Locator.testId("app-model-trigger")).toHaveText("Google/Gemini 4 Neon")

          // 2. Clicking the trigger opens the searchable grouped model picker dialog.
          yield* play.click(Locator.testId("app-model-trigger"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toExist()
          yield* play.expect(Locator.testId("model-picker-section-provider:google")).toExist()
          yield* play.expect(Locator.testId("model-picker-section-provider:psionic")).toExist()

          // 3. Favoriting Inkling 2 Mini pins it into the Favorites section without closing the dialog.
          yield* play.click(Locator.testId("model-picker-fav-psionic/inkling-2-mini"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("model-picker-section-favorite")).toExist()
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toExist()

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
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toBeAbsent()
          yield* play.expect(Locator.testId("app-model-trigger")).toHaveText(/Inkling 2 Mini/)
          assert.ok(
            postedMessages.some(
              (m) => m["method"] === "setModel" && m["model"] === "psionic/inkling-2-mini"
            )
          )
          yield* play.expect(Locator.testId("app-local-download-banner")).toExist()
          yield* play.expect(Locator.testId("app-local-composer-download-btn")).toExist()

          // 6. Clicking inline Download kicks off localModelStartDownload and shows live progress.
          yield* play.click(Locator.testId("app-local-composer-download-btn"))
          yield* TestHost.settle
          assert.ok(ideCalls.some((c) => c.method === "localModelStartDownload"))
          yield* play.expect(Locator.testId("app-local-download-banner")).toHaveText(/42%/)
          yield* play.expect(Locator.testId("app-local-composer-pause-btn")).toExist()

          // 7. Typing /model opens the picker without submitting a prompt.
          yield* play.type(Locator.testId("app-input"), "/model")
          yield* play.click(Locator.testId("app-submit"))
          yield* TestHost.settle
          assert.deepStrictEqual(submitted, [])
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toExist()

          // 8. Clicking the Manage (sliders) button opens Settings with Local Models visible.
          yield* play.click(Locator.testId("model-picker-manage-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toBeAbsent()
          yield* play.expect(Locator.testId("app-settings-view")).toExist()
          yield* play.expect(Locator.testId("app-settings-local-models")).toExist()

          // 9. Returning to chat and dispatching Electron menu shortcut opens the picker.
          yield* play.click(Locator.testId("app-header-menu"))
          yield* TestHost.settle
          yield* play.click(Locator.testId("app-settings-back"))
          yield* TestHost.settle
          dispatchAppOpenModelPicker()
          yield* TestHost.settle
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toExist()
        }).pipe(
          Effect.provide(testLayer),
          Effect.ensuring(
            Effect.sync(() => {
              resetAppNativeBridgeForTests()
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
    "surfaces assistant replies after failed tool calls and preserves interrupted ending notices",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const testLayer = makeAppTestLayer(submitted)

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(OpenAgentsApp, {})
          signInTestAccount()
          yield* TestHost.settle

          yield* play.type(Locator.testId("app-input"), "Write the spec")
          yield* play.click(Locator.testId("app-submit"))
          yield* TestHost.settle

          const stepCapNotice =
            "Per-turn step cap reached (80 steps executed in this turn). Summarize your progress and reply concisely to the user, or ask to continue."
          dispatchAppWorkerEvent({
            kind: "ask",
            command: "write docs/projects/spec.md",
            ticket: 1
          })
          dispatchAppWorkerEvent({
            kind: "command",
            command: "write docs/projects/spec.md",
            exit: 1,
            timed_out: false,
            output: stepCapNotice
          })
          dispatchAppWorkerEvent({
            kind: "reply",
            text: stepCapNotice
          })
          dispatchAppWorkerEvent({
            kind: "ended",
            ending: "interrupted",
            text: stepCapNotice
          })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("app-reply")).toExist()
          yield* play.expect(Locator.text("Per-turn step cap reached")).toExist()
          yield* play.expect(Locator.testId("app-error")).toBeAbsent()

          // Fallback: if an interrupted turn arrives with ended.text and no reply event,
          // OpenAgentsApp still renders the explanation in app-error and Convex sync persists it.
          yield* play.type(Locator.testId("app-input"), "Second prompt")
          yield* play.click(Locator.testId("app-submit"))
          yield* TestHost.settle

          dispatchAppWorkerEvent({
            kind: "ended",
            ending: "interrupted",
            text: "Stopped due to per-turn step cap."
          })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("app-error")).toExist()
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
          const reconstructed = mapConvexEventsToAppMessages(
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
        resetAppNativeBridgeForTests()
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
              const rpc = win["__oaAppRpc"] as ((rpcId: string, res: unknown) => void) | undefined
              rpc?.(id, payload)
            })
          }
          if (method === "getAuth") {
            dispatchAppWorkerEvent({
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

        const testLayer = makeAppTestLayer([])

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle

            // Emit a running background shell job (as emitted when OpenCode backgrounds gcloud/bench).
            dispatchAppWorkerEvent({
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
            yield* play.expect(Locator.testId("app-header-jobs-btn")).toHaveText(/Jobs\s*1/)
            yield* play.expect(Locator.testId("app-jobs-strip")).toExist()
            yield* play.expect(Locator.testId("app-job-card-sh_ergo_tp16")).toExist()
            yield* play.expect(Locator.testId("app-job-stop-sh_ergo_tp16")).toExist()

            // Clicking the card opens the right split pane in "jobs" mode and loads live output.
            yield* play.click(Locator.testId("app-job-open-sh_ergo_tp16"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-job-pane")).toExist()
            yield* play.expect(Locator.testId("app-job-command")).toExist()
            yield* play.expect(Locator.testId("app-job-truncated")).toExist()
            yield* play.expect(
              Locator.inside(
                Locator.testId("app-job-scroll"),
                Locator.text("Loading 626 GB checkpoint shard 12/16")
              )
            ).toExist()
            assert.deepStrictEqual(detailRequests, ["sh_ergo_tp16"])

            // Clicking Refresh fetches updated live tail output.
            yield* play.click(Locator.testId("app-job-pane-refresh"))
            yield* TestHost.settle
            yield* play.expect(
              Locator.inside(Locator.testId("app-job-scroll"), Locator.text("284.4 tok/s"))
            ).toExist()

            // Add a second job + a subagent so both job tabs and right-pane mode tabs appear.
            dispatchAppWorkerEvent({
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
            dispatchAppWorkerEvent({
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

            yield* play.expect(Locator.testId("app-job-tabs")).toExist()
            yield* play.expect(Locator.testId("app-right-pane-tab-jobs")).toExist()
            yield* play.expect(Locator.testId("app-right-pane-tab-subagent")).toExist()

            // Switch to Subagents mode tab and back to Jobs mode tab.
            yield* play.click(Locator.testId("app-right-pane-tab-subagent"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-subagent-pane")).toExist()

            yield* play.click(Locator.testId("app-right-pane-tab-jobs"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-job-pane")).toExist()

            // Stop the running shell job from the right pane.
            yield* play.click(Locator.testId("app-job-pane-stop"))
            yield* TestHost.settle
            assert.deepStrictEqual(stoppedJobIds, ["sh_ergo_tp16"])
            yield* play.expect(Locator.testId("app-header-jobs-btn")).toHaveText(/Jobs\s*2/)

            // Close the jobs pane cleanly.
            yield* play.click(Locator.testId("app-job-pane-close"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-job-pane")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          if (prevOverride === undefined) {
            delete win["__oaDesktopPostMessage"]
          } else {
            win["__oaDesktopPostMessage"] = prevOverride
          }
          resetAppNativeBridgeForTests()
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
        const testLayer = makeAppTestLayer(submitted, {
          hydratedConversation: {
            conversationId: "conv-ergo-live",
            messages: []
          }
        })

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Open Settings -> configure Amazon Ergo 1.1T server URL
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-settings-ergo-server")).toExist()
            yield* play.type(Locator.testId("app-ergo-url-input"), "http://127.0.0.1:8091/v1")
            yield* play.click(Locator.testId("app-ergo-save-btn"))
            yield* TestHost.settle

            assert.deepStrictEqual(savedEndpoints, ["http://127.0.0.1:8091/v1"])
            yield* play.expect(Locator.testId("app-ergo-status-badge")).toHaveText("Connected")
            yield* play.expect(Locator.testId("app-ergo-meta")).toHaveText(
              "Ready: 16× GPU · psionic-cuda-tp16-dspark · DSpark K=7 · 32K ctx · 14ms"
            )

            // Close Settings, submit a prompt, and complete with exact Ergo tok/s & TTFT stats
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-settings-back"))
            yield* TestHost.settle
            yield* play.type(Locator.testId("app-input"), "Explain Ergo MoE routing")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle

            dispatchAppWorkerEvent(
              {
                kind: "reply",
                conversationId: "conv-ergo-live",
                text: "Ergo routes top-8 of 256 experts."
              },
              1000
            )
            dispatchAppWorkerEvent(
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

            yield* play.expect(Locator.testId("app-msg-footer")).toExist()
            yield* play
              .expect(Locator.testId("app-msg-metrics"))
              .toHaveText("Psionic · Ergo 1.1T · 125.9 tok/s · 410ms TTFT · DSpark")

            // Regression: Convex live snapshot arrives ~200ms after SaveAppAssistantTurn with
            // server-assigned Convex IDs and no wire stats. Metrics must stay visible immediately
            // without switching away and back (even if localStorage is unavailable/cleared).
            window.localStorage.clear()
            dispatchAppLiveSnapshot({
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

            yield* play.expect(Locator.testId("app-msg-footer")).toExist()
            yield* play
              .expect(Locator.testId("app-msg-metrics"))
              .toHaveText("Psionic · Ergo 1.1T · 125.9 tok/s · 410ms TTFT · DSpark")
          }).pipe(Effect.provide(testLayer))
        } finally {
          resetAppNativeBridgeForTests()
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
      const spy: AppTestSpy = {
        savedUserMessages: [],
        savedAssistantTurns: [],
        magicStarts: [],
        magicVerifies: [],
        oauthStarts: [],
        hydrateCalls: []
      }
      const testLayer = makeAppTestLayer(submitted, { spy })

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(OpenAgentsApp, {})
        signInTestAccount()
        yield* TestHost.settle

        // 1. Complete a normal user turn
        yield* play.type(Locator.testId("app-input"), "Start background task")
        yield* play.click(Locator.testId("app-submit"))
        dispatchAppWorkerEvent({ kind: "reply", text: "Started task in background." }, 1000)
        dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 1200)
        yield* TestHost.settle

        assert.strictEqual(spy.savedAssistantTurns.length, 1)
        const assistantBubblesBefore = document.querySelectorAll('[data-testid="app-assistant-msg"]').length

        // 2. Autonomous wakeup opens, thinks briefly, and acknowledges quietly (`ending: "acknowledged"`)
        dispatchAppWorkerEvent({ kind: "turn_started", sessionId: "ses_quiet_1", autonomous: true }, 2000)
        dispatchAppWorkerEvent({ kind: "thought", text: "Background task finished cleanly; nothing to report." }, 2050)
        yield* TestHost.settle
        dispatchAppWorkerEvent({ kind: "ended", ending: "acknowledged", text: "" }, 2150)
        yield* TestHost.settle

        // Zero spurious empty assistant bubbles in DOM and zero extra Convex assistant saves!
        assert.strictEqual(spy.savedAssistantTurns.length, 1)
        assert.strictEqual(
          document.querySelectorAll('[data-testid="app-assistant-msg"]').length,
          assistantBubblesBefore
        )
        yield* play.expect(Locator.text("Background task finished cleanly; nothing to report.")).toBeAbsent()
        yield* play.expect(Locator.text("Started task in background.")).toExist()
      }).pipe(Effect.provide(testLayer))
    })
  )

  it.effect(
    "boots on Darklit, the only theme, and shows no Appearance picker in Settings",
    () =>
      Effect.gen(function* () {
        const submitted: Array<string> = []
        const testLayer = makeAppTestLayer(submitted)
        const win = window as unknown as Record<string, unknown>
        const prevBridge = win["__oaIdeBridge"]
        const idePrefsCalls: Array<Record<string, unknown>> = []
        const idePreviewCalls: Array<string> = []

        window.localStorage.removeItem("oa.color.theme.v1")
        window.localStorage.removeItem("oa.theme.mode.v1")
        document.documentElement.setAttribute("data-theme", "dark")
        document.documentElement.removeAttribute("data-color-theme")

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            if (method === "ideSetPreferences" && params) {
              idePrefsCalls.push(params)
              return { ok: true }
            }
            if (method === "idePreviewTheme" && typeof params?.["colorTheme"] === "string") {
              idePreviewCalls.push(params["colorTheme"])
              return { ok: true }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => {}
        }

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Cold boot with empty storage applies Darklit, the only theme
            assert.strictEqual(
              document.documentElement.getAttribute("data-color-theme"),
              "darklit"
            )
            assert.strictEqual(document.documentElement.getAttribute("data-theme"), "dark")

            // Open Settings via Account menu
            yield* play.click(Locator.testId("app-account-menu-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("account-menu-item-settings"))
            yield* TestHost.settle

            // Settings has no theme picker, so nothing can preview or select another theme
            yield* play.expect(Locator.testId("app-settings-view")).toExist()
            yield* play.expect(Locator.testId("app-settings-appearance")).toBeAbsent()
            yield* play.expect(Locator.testId("appearance-theme-grid")).toBeAbsent()
            assert.deepStrictEqual(idePreviewCalls, [])
            assert.strictEqual(
              idePrefsCalls.some(
                (p) => typeof p["colorTheme"] === "string" && p["colorTheme"] !== "darklit"
              ),
              false
            )
          }).pipe(Effect.provide(testLayer))
        } finally {
          if (prevBridge === undefined) {
            delete win["__oaIdeBridge"]
          } else {
            win["__oaIdeBridge"] = prevBridge
          }
          window.localStorage.removeItem("oa.color.theme.v1")
          window.localStorage.removeItem("oa.theme.mode.v1")
          document.documentElement.setAttribute("data-theme", "dark")
          document.documentElement.setAttribute("data-color-theme", "darklit")
        }
      })
  )

  it.effect("syncs live Convex credit status updates directly into the sidebar balance", () => {
    const testLayer = makeAppTestLayer([])
    return Effect.gen(function* () {
      resetAppNativeBridgeForTests()
      const play = yield* HtmlPlay.make(OpenAgentsApp, {})
      yield* TestHost.settle

      dispatchAppWorkerEvent({
        kind: "auth",
        state: "signed_in",
        accountId: "acct_live_credits",
        email: "chris@openagents.com",
        label: "Christopher David"
      })
      yield* TestHost.settle

      // Initial live push shows $17.91
      dispatchAppLiveCredits("acct_live_credits", {
        balanceUsdMicros: 17_910_000,
        starterClaimed: true,
        starterClaimsUsed: 18,
        starterClaimsCap: 50,
        starterClaimsRemaining: 32,
        starterCapReached: false,
        nearestExpiryMs: Date.now() + 86_400_000,
        expired: false,
        githubLogin: "AtlantisPleb"
      })
      yield* TestHost.settle
      yield* play.expect(Locator.testId("app-sidebar-credits-amount")).toHaveText("$17.91")

      // Out-of-band Convex grant (+$500) pushes $517.91 immediately
      dispatchAppLiveCredits("acct_live_credits", {
        balanceUsdMicros: 517_910_000,
        starterClaimed: true,
        starterClaimsUsed: 18,
        starterClaimsCap: 50,
        starterClaimsRemaining: 32,
        starterCapReached: false,
        nearestExpiryMs: Date.now() + 86_400_000,
        expired: false,
        githubLogin: "AtlantisPleb"
      })
      yield* TestHost.settle
      yield* play.expect(Locator.testId("app-sidebar-credits-amount")).toHaveText("$517.91")

      // Updates for a different account are ignored
      dispatchAppLiveCredits("acct_other", {
        balanceUsdMicros: 1_000_000,
        starterClaimed: true,
        starterClaimsUsed: 18,
        starterClaimsCap: 50,
        starterClaimsRemaining: 32,
        starterCapReached: false,
        nearestExpiryMs: null,
        expired: false,
        githubLogin: null
      })
      yield* TestHost.settle
      yield* play.expect(Locator.testId("app-sidebar-credits-amount")).toHaveText("$517.91")
    }).pipe(Effect.provide(testLayer))
  })

  it.effect("claim gate is the mark, the amount, one status line and one button", () => {
    const testLayer = makeAppTestLayer([])
    return Effect.gen(function* () {
      resetAppNativeBridgeForTests()
      const win = window as unknown as Record<string, unknown>
      const prevOverride = win["__oaDesktopPostMessage"]
      const posted: Array<Record<string, unknown>> = []
      win["__oaDesktopPostMessage"] = (payload: unknown) => {
        if (typeof payload === "object" && payload !== null) {
          posted.push(payload as Record<string, unknown>)
        }
      }
      try {
        const play = yield* HtmlPlay.make(OpenAgentsApp, {})
        yield* TestHost.settle
        dispatchAppWorkerEvent({
          kind: "auth",
          state: "signed_in",
          accountId: "acct_claim_gate",
          email: "chris@openagents.com",
          label: "Christopher David"
        })
        yield* TestHost.settle

        // No credits and nothing claimed yet -> the gate.
        dispatchAppLiveCredits("acct_claim_gate", {
          balanceUsdMicros: 0,
          starterClaimed: false,
          starterClaimsUsed: 38,
          starterClaimsCap: 50,
          starterClaimsRemaining: 12,
          starterCapReached: false,
          nearestExpiryMs: null,
          expired: false,
          githubLogin: null
        })
        yield* TestHost.settle
        yield* play.expect(Locator.testId("app-claim-credits-gate")).toExist()
        yield* play.expect(Locator.testId("app-claim-heading")).toHaveText("$100 credits")
        yield* play.expect(Locator.testId("app-claim-spots-status")).toHaveText(/^12 of 50 left · expire in \d+ days$/)
        yield* play.expect(Locator.testId("app-claim-connect-github-btn")).toHaveText("Connect GitHub")
        // Refresh is an icon with a name. The terms are one press away.
        yield* play
          .expect(Locator.testId("app-claim-refresh-btn"))
          .toHaveAttribute("aria-label", "Refresh")
        yield* play.expect(Locator.testId("app-claim-terms")).toExist()
        yield* play.expect(Locator.text("batch per GitHub account")).toBeAbsent()
        yield* play.click(HtmlLocator.role("button", { name: "Terms" }))
        yield* TestHost.settle
        yield* play.expect(Locator.text("batch per GitHub account")).toExist()

        // At most 16 words at rest, the terms closed.
        yield* play.click(HtmlLocator.role("button", { name: "Terms" }))
        yield* TestHost.settle
        const leaves: Array<string> = []
        const walk = (node: Locator.Node): void => {
          if (node.tag === undefined && node.text !== undefined) leaves.push(node.text)
          for (const child of node.children ?? []) walk(child)
        }
        walk(play.root.get(Locator.testId("app-claim-credits-gate")))
        const words = leaves.join(" ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w))
        assert.isAbove(words.length, 0)
        assert.isAtMost(words.length, 16, words.join(" "))

        yield* play.click(Locator.testId("app-claim-connect-github-btn"))
        yield* TestHost.settle
        assert.ok(posted.some((m) => String(m["method"] ?? "").toLowerCase().includes("github")))

        // Skip closes the gate.
        yield* play.click(Locator.testId("app-claim-skip-btn"))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("app-claim-credits-gate")).toBeAbsent()
      } finally {
        win["__oaDesktopPostMessage"] = prevOverride
        resetAppNativeBridgeForTests()
      }
    }).pipe(Effect.provide(testLayer))
  })

  it("AppConvexLiveConnection.refreshNow fetches accounts:getCreditStatus and delivers onCreditsStatus", async () => {
    const { AppConvexLiveConnection, AppConvexSyncClient } = await import(
      "../client/services/AppConvexSync.ts"
    )
    const calledPaths: Array<string> = []
    const syncClient = new AppConvexSyncClient({
      getSyncToken: async () => ({
        token: "tok_test",
        expiresAtMs: Date.now() + 300_000,
        accountId: "acct_live_credits",
        convexUrl: "https://convex.example.test"
      }),
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string }
        calledPaths.push(String(body.path ?? ""))
        if (body.path === "accounts:getCreditStatus") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: {
                accountId: "acct_live_credits",
                balanceUsdMicros: 517_914_746,
                starterClaimed: true,
                starterClaimsUsed: 18,
                starterClaimsCap: 50,
                starterCapReached: false,
                nearestExpiryMs: 1_827_771_846_223,
                starterGrant: { expired: false, githubLogin: "AtlantisPleb" }
              }
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ status: "success", value: [] }), { status: 200 })
      }) as typeof fetch,
      retryDelaysMs: []
    })

    const received: Array<{ accountId: string; balanceUsdMicros: number; githubLogin: string | null }> = []
    const conn = new AppConvexLiveConnection({
      syncClient,
      onConversations: () => {},
      onSnapshot: () => {},
      onCreditsStatus: (accountId, credits) => {
        received.push({
          accountId,
          balanceUsdMicros: credits.balanceUsdMicros,
          githubLogin: credits.githubLogin
        })
      }
    })
    conn.start("acct_live_credits")
    await conn.refreshNow()
    conn.stop()

    assert.ok(calledPaths.includes("accounts:getCreditStatus"))
    assert.deepStrictEqual(received, [
      {
        accountId: "acct_live_credits",
        balanceUsdMicros: 517_914_746,
        githubLogin: "AtlantisPleb"
      }
    ])
  })

  it.effect(
    "live-syncs teams, projects, project workspace, team details, GitHub status, and account profile",
    () => {
      const testLayer = makeAppTestLayer([])
      return Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const play = yield* HtmlPlay.make(OpenAgentsApp, {})
        yield* TestHost.settle

        dispatchAppWorkerEvent({
          kind: "auth",
          state: "signed_in",
          accountId: "acct_live_all",
          email: "chris@openagents.com",
          label: "Chris"
        })
        yield* TestHost.settle

        // Live account profile update updates sidebar label
        dispatchAppLiveAccountProfile("acct_live_all", {
          accountId: "acct_live_all",
          email: "chris@openagents.com",
          displayName: "Christopher David"
        })
        yield* TestHost.settle
        yield* play.expect(Locator.text("Christopher David")).toExist()

        // Live teams + projects + cached repos update sidebar projects without HTTP fetch
        dispatchAppLiveTeams("acct_live_all", {
          teams: [
            {
              id: "team_core",
              name: "OpenAgents Core",
              slug: "openagents-core",
              description: "",
              plan: "pro",
              status: "active",
              role: "owner",
              memberCount: 3,
              projectCount: 1,
              updatedAtMs: 1_796_235_000_000
            }
          ],
          pendingInvitations: []
        })
        yield* TestHost.settle
        dispatchAppLiveProjects("acct_live_all", "team_core", [
          {
            projectId: "proj_live_1",
            teamId: "team_core",
            name: "Live Sync Project",
            githubRepo: "OpenAgentsInc/openagents",
            instructions: "",
            updatedMs: 1_796_235_100_000
          }
        ])
        dispatchAppLiveCachedRepos("acct_live_all", ["OpenAgentsInc/openagents"])
        yield* TestHost.settle
        // The sidebar holds one Projects row. Focus mode (⌘.) hides the sidebar and the
        // header menu, and the mark opens the tree, which lists the live project.
        yield* play.expect(Locator.testId("app-sidebar-projects-btn")).toExist()
        window.dispatchEvent(new KeyboardEvent("keydown", { key: ".", metaKey: true }))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("app-sidebar")).toBeAbsent()
        yield* play.expect(Locator.testId("app-header-menu")).toBeAbsent()
        yield* play.click(Locator.testId("app-nav-mark"))
        yield* TestHost.settle
        yield* play.click(Locator.testId("app-nav-row-projects"))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("app-nav-row-project:proj_live_1")).toHaveText("Live Sync Project")
        yield* play.click(Locator.testId("app-nav-tree-dismiss"))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("app-nav-tree")).toBeAbsent()
        window.dispatchEvent(new KeyboardEvent("keydown", { key: ".", metaKey: true }))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("app-sidebar")).toExist()
        yield* play.expect(Locator.testId("app-header-menu")).toExist()

        // Live GitHub status update flips connected state
        dispatchAppLiveGitHubStatus("acct_live_all", {
          connected: true,
          login: "AtlantisPleb",
          needsReauth: false
        })
        // Live team details & project workspace updates don't throw and respect account isolation
        dispatchAppLiveTeamDetails("acct_live_all", {
          teamId: "team_core",
          members: [
            {
              teamId: "team_core",
              accountId: "acct_live_all",
              role: "owner",
              email: "chris@openagents.com",
              displayName: "Christopher David",
              joinedAtMs: 1_796_000_000_000
            }
          ],
          invitations: []
        })
        dispatchAppLiveProjectWorkspace("acct_live_all", "proj_live_1", {
          project: {
            projectId: "proj_live_1",
            teamId: "team_core",
            name: "Live Sync Project",
            githubRepo: "OpenAgentsInc/openagents",
            instructions: "",
            updatedMs: 1_796_235_200_000
          },
          coordinatorConversationId: "conv_coord_1",
          threads: [
            {
              externalId: "conv_thread_1",
              title: "Sync thread",
              status: "running",
              triageState: "working",
              updatedMs: 1_796_235_200_000
            }
          ]
        })
        yield* TestHost.settle

        // Account isolation: profile update for another account is ignored
        dispatchAppLiveAccountProfile("acct_other", {
          accountId: "acct_other",
          email: "other@example.com",
          displayName: "Wrong User"
        })
        yield* TestHost.settle
        yield* play.expect(Locator.text("Christopher David")).toExist()
        yield* play.expect(Locator.text("Wrong User")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }
  )

  it("AppConvexLiveConnection.refreshNow fetches teams, projects, environments, workspace, team details, GitHub status, and profile", async () => {
    const { AppConvexLiveConnection, AppConvexSyncClient } = await import(
      "../client/services/AppConvexSync.ts"
    )
    const calledPaths: Array<string> = []
    const syncClient = new AppConvexSyncClient({
      getSyncToken: async () => ({
        token: "tok_test",
        expiresAtMs: Date.now() + 300_000,
        accountId: "acct_live_all",
        convexUrl: "https://convex.example.test"
      }),
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string }
        calledPaths.push(String(body.path ?? ""))
        switch (body.path) {
          case "teams:list":
            return new Response(
              JSON.stringify({
                status: "success",
                value: { teams: [{ id: "team_1", name: "Core" }], pendingInvitations: [] }
              }),
              { status: 200 }
            )
          case "teams:get":
            return new Response(
              JSON.stringify({
                status: "success",
                value: { members: [{ accountId: "acct_live_all" }], invitations: [] }
              }),
              { status: 200 }
            )
          case "projects:list":
            return new Response(
              JSON.stringify({
                status: "success",
                value: [{ projectId: "proj_1", name: "Core Product" }]
              }),
              { status: 200 }
            )
          case "environments:list":
            return new Response(
              JSON.stringify({
                status: "success",
                value: [{ repos: [{ repo: "OpenAgentsInc/openagents" }] }]
              }),
              { status: 200 }
            )
          case "projectWorkspace:getWorkspace":
            return new Response(
              JSON.stringify({
                status: "success",
                value: {
                  project: { projectId: "proj_1", name: "Core Product" },
                  coordinatorConversationId: "conv_c",
                  threads: []
                }
              }),
              { status: 200 }
            )
          case "github:getStatus":
            return new Response(
              JSON.stringify({
                status: "success",
                value: { connected: true, login: "AtlantisPleb", needsReauth: false }
              }),
              { status: 200 }
            )
          case "accounts:me":
            return new Response(
              JSON.stringify({
                status: "success",
                value: {
                  accountId: "acct_live_all",
                  email: "chris@openagents.com",
                  profile: { displayName: "Christopher David", email: "chris@openagents.com" }
                }
              }),
              { status: 200 }
            )
          default:
            return new Response(JSON.stringify({ status: "success", value: [] }), { status: 200 })
        }
      }) as typeof fetch,
      retryDelaysMs: []
    })

    let teamsCount = 0
    let teamMembersCount = 0
    let projectsCount = 0
    let reposOut: ReadonlyArray<string> = []
    let workspaceProjectId = ""
    let ghLogin: string | null = null
    let displayName: string | null = null

    const conn = new AppConvexLiveConnection({
      syncClient,
      onConversations: () => {},
      onSnapshot: () => {},
      onTeams: (_acct, bundle) => {
        teamsCount = bundle.teams.length
      },
      onTeamDetails: (_acct, details) => {
        teamMembersCount = details.members.length
      },
      onProjects: (_acct, _teamId, projects) => {
        projectsCount = projects.length
      },
      onCachedRepos: (_acct, repos) => {
        reposOut = repos
      },
      onProjectWorkspace: (_acct, projectId) => {
        workspaceProjectId = projectId
      },
      onGitHubStatus: (_acct, status) => {
        ghLogin = status.login
      },
      onAccountProfile: (_acct, profile) => {
        displayName = profile.displayName
      }
    })
    conn.start("acct_live_all")
    conn.watchProjectsTeam("team_1")
    conn.watchTeamDetails("team_1")
    conn.watchProjectWorkspace("proj_1")
    await conn.refreshNow()
    conn.stop()

    assert.ok(calledPaths.includes("teams:list"))
    assert.ok(calledPaths.includes("teams:get"))
    assert.ok(calledPaths.includes("projects:list"))
    assert.ok(calledPaths.includes("environments:list"))
    assert.ok(calledPaths.includes("projectWorkspace:getWorkspace"))
    assert.ok(calledPaths.includes("github:getStatus"))
    assert.ok(calledPaths.includes("accounts:me"))
    assert.strictEqual(teamsCount, 1)
    assert.strictEqual(teamMembersCount, 1)
    assert.strictEqual(projectsCount, 1)
    assert.deepStrictEqual(reposOut, ["OpenAgentsInc/openagents"])
    assert.strictEqual(workspaceProjectId, "proj_1")
    assert.strictEqual(ghLogin, "AtlantisPleb")
    assert.strictEqual(displayName, "Christopher David")
  })

  it.effect(
    "renders header voice button next to sidebar toggle and connects to Sarah (Sulafat) on Gemini 4 Live",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevPost = win["__oaDesktopPostMessage"]
        const prevElectron = win["electron"]
        const prevWebSocket = globalThis.WebSocket

        const mintedMethods: Array<string> = []
        const testLayer = makeAppTestLayer([])
        const sentWsPayloads: Array<Record<string, unknown>> = []
        let lastSocket: {
          readonly emitMessage: (payload: Record<string, unknown>) => void
        } | null = null

        class FakeLiveWebSocket {
          readyState = 0
          private readonly listeners = new Map<string, Array<(ev: unknown) => void>>()
          readonly url: string
          constructor(url: string) {
            this.url = url
            lastSocket = {
              emitMessage: (payload) => {
                for (const fn of this.listeners.get("message") ?? []) {
                  fn({ data: JSON.stringify(payload) })
                }
              }
            }
            queueMicrotask(() => {
              this.readyState = 1
              for (const fn of this.listeners.get("open") ?? []) fn({})
            })
          }
          addEventListener(type: string, fn: (ev: unknown) => void): void {
            const list = this.listeners.get(type) ?? []
            list.push(fn)
            this.listeners.set(type, list)
          }
          send(data: string): void {
            const parsed = JSON.parse(data) as Record<string, unknown>
            sentWsPayloads.push(parsed)
            if ("setup" in parsed) {
              queueMicrotask(() => {
                lastSocket?.emitMessage({ setupComplete: {} })
              })
            }
          }
          close(code = 1000, reason = ""): void {
            this.readyState = 3
            for (const fn of this.listeners.get("close") ?? []) fn({ code, reason })
          }
        }

        try {
          ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeLiveWebSocket
          win["electron"] = {
            platform: "darwin",
            invokeIde: async (method: string) => {
              mintedMethods.push(method)
              if (method === "voiceGetConfig") {
                return {
                  ok: true,
                  configured: true,
                  source: "opencode_auth",
                  model: "gemini-4-live",
                  voiceName: "Sulafat",
                  micPermission: "granted"
                }
              }
              if (method === "voiceMintSessionToken") {
                return {
                  ok: true,
                  authToken: "auth_tokens/test-sulafat-token",
                  expiresAt: "2026-12-02T20:00:00Z",
                  model: "gemini-4-live",
                  voiceName: "Sulafat",
                  source: "opencode_auth",
                  micPermission: "granted"
                }
              }
              if (method === "ideGitStatus") {
                return { ok: true, branch: "main", modified: ["packages/voice/src/client.ts"] }
              }
              return { ok: true }
            }
          }
          win["__oaDesktopPostMessage"] = (payload: unknown) => {
            const rec = payload as Record<string, unknown>
            if (rec["method"] === "getAuth") {
              dispatchAppWorkerEvent({
                kind: "auth",
                state: "signed_in",
                accountId: "wos_voice_user",
                email: "chris@openagents.com",
                label: "Christopher David"
              })
            }
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Voice sits in the header's one menu.
            yield* play.expect(Locator.testId("app-sidebar-toggle")).toExist()
            yield* play.expect(Locator.testId("app-header-menu")).toExist()
            yield* play.expect(Locator.testId("app-header-voice-btn")).toExist()

            // Clicking the voice button opens the voice screen and auto-connects to Sulafat.
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-header-voice-btn"))
            yield* TestHost.settle
            yield* TestHost.settle

            yield* play.expect(Locator.testId("app-voice-screen")).toExist()
            // At rest the stage shows the Orb and two tiles. The Orb announces its state.
            yield* play.expect(Locator.testId("app-voice-orb")).toExist()
            yield* play.expect(Locator.testId("app-voice-panel")).toBeAbsent()
            assert.ok(mintedMethods.includes("voiceMintSessionToken"))
            const setupPayload = sentWsPayloads.find((p) => "setup" in p)
            assert.ok(setupPayload !== undefined)
            const setup = setupPayload["setup"] as Record<string, unknown>
            assert.strictEqual(setup["model"], "models/gemini-4-live")
            const genCfg = setup["generationConfig"] as Record<string, unknown>
            const speechCfg = genCfg["speechConfig"] as Record<string, unknown>
            const voiceCfg = speechCfg["voiceConfig"] as Record<string, unknown>
            const prebuilt = voiceCfg["prebuiltVoiceConfig"] as Record<string, unknown>
            assert.strictEqual(prebuilt["voiceName"], "Sulafat")
            assert.ok(Array.isArray(setup["tools"]) && (setup["tools"] as unknown[]).length === 2)
            const sysText = String(
              (
                (setup["systemInstruction"] as { parts: Array<{ text: string }> }).parts[0]
                  ?.text ?? ""
              )
            )
            assert.ok(sysText.includes("OPENAGENTS LIVE ACCOUNT CONTEXT"))

            // Trigger a live NON_BLOCKING toolCall from Sarah and verify Action Card + toolResponse!
            lastSocket?.emitMessage({
              toolCall: {
                functionCalls: [
                  {
                    id: "tc_git_1",
                    name: "inspect_local_workspace",
                    args: { action: "git_status" }
                  }
                ]
              }
            })
            yield* TestHost.settle
            yield* TestHost.settle
            assert.ok(mintedMethods.includes("ideGitStatus"))
            // Actions, the transcript and the prompt live behind the More tile.
            yield* play.click(Locator.testId("app-voice-more-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-voice-panel")).toExist()
            yield* play.expect(Locator.testId("app-voice-actions")).toExist()
            yield* play.expect(Locator.testId("app-voice-action-tc_git_1")).toExist()
            assert.ok(sentWsPayloads.some((p) => "toolResponse" in p))

            // Send a live demo prompt and receive Sulafat transcript + audio.
            yield* play.click(Locator.testId("app-voice-demo-chip-0"))
            yield* TestHost.settle
            lastSocket?.emitMessage({
              serverContent: {
                outputTranscription: { text: "Hey! Sarah here on Sulafat." },
                modelTurn: {
                  parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AAAA" } }]
                },
                turnComplete: true
              }
            })
            yield* TestHost.settle

            yield* play.expect(Locator.text("Hey! Sarah here on Sulafat.")).toExist()
            // The first-reply time is a technical value: it sits under Advanced.
            yield* play.expect(Locator.testId("app-voice-ttfa-badge")).toBeAbsent()
            yield* play.click(Locator.className("oa-advanced-trigger"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-voice-ttfa-badge")).toExist()
            yield* play.expect(Locator.testId("app-voice-apikey-input")).toExist()

            // Navigate back to chat while connected -> floating header voice mini-pill stays live!
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-header-voice-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-voice-mini-pill")).toExist()
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-header-voice-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-voice-screen")).toExist()

            // Toggle mute & end session cleanly.
            yield* play.click(Locator.testId("app-voice-mute-btn"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-voice-disconnect-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-voice-connect-btn")).toExist()
          }).pipe(Effect.provide(testLayer))
        } finally {
          ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWebSocket
          if (prevElectron === undefined) delete win["electron"]
          else win["electron"] = prevElectron
          if (prevPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevPost
          resetAppNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "streams voice-dispatched coding chats in backgroundThreads, opens the exact coding chat via open_view, and notifies Sarah on completion",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevElectron = win["electron"]
        const prevPost = win["__oaDesktopPostMessage"]
        const prevWebSocket = globalThis.WebSocket

        const submitted: Array<string> = []
        const setConversations: Array<string> = []
        const spy: AppTestSpy = {
          savedUserMessages: [],
          submittedPayloads: [],
          savedAssistantTurns: [],
          magicStarts: [],
          magicVerifies: [],
          oauthStarts: [],
          hydrateCalls: []
        }
        const testLayer = makeAppTestLayer(submitted, {
          spy,
          onSetConversation: (convId) => {
            setConversations.push(convId)
          }
        })

        const sentWsPayloads: Array<Record<string, unknown>> = []
        let lastSocket: {
          emitMessage: (payload: unknown) => void
        } | null = null

        class FakeVoiceWebSocket {
          readyState = 0
          private readonly listeners = new Map<string, Array<(ev: unknown) => void>>()
          constructor(_url: string) {
            lastSocket = {
              emitMessage: (payload: unknown) => {
                const raw = typeof payload === "string" ? payload : JSON.stringify(payload)
                for (const fn of this.listeners.get("message") ?? []) {
                  fn({ data: raw })
                }
              }
            }
            queueMicrotask(() => {
              this.readyState = 1
              for (const fn of this.listeners.get("open") ?? []) fn({})
            })
          }
          addEventListener(type: string, fn: (ev: unknown) => void) {
            const list = this.listeners.get(type) ?? []
            list.push(fn)
            this.listeners.set(type, list)
          }
          send(raw: string) {
            try {
              const parsed = JSON.parse(raw) as Record<string, unknown>
              sentWsPayloads.push(parsed)
              if ("setup" in parsed) {
                queueMicrotask(() => {
                  lastSocket?.emitMessage({ setupComplete: {} })
                })
              }
            } catch {
              // ignore
            }
          }
          close() {
            this.readyState = 3
            for (const fn of this.listeners.get("close") ?? []) fn({ code: 1000, reason: "" })
          }
        }

        try {
          ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeVoiceWebSocket
          win["electron"] = {
            platform: "darwin",
            invokeIde: async (method: string) => {
              if (method === "voiceGetConfig") {
                return {
                  configured: true,
                  source: "opencode_auth",
                  model: "gemini-4-live",
                  voiceName: "Sulafat",
                  micPermission: "granted"
                }
              }
              if (method === "voiceMintSessionToken") {
                return {
                  ok: true,
                  authToken: "auth_tokens/test-sulafat-coding-chat",
                  expiresAt: "2026-12-02T20:00:00Z",
                  model: "gemini-4-live",
                  voiceName: "Sulafat",
                  source: "opencode_auth",
                  micPermission: "granted"
                }
              }
              return { ok: true }
            }
          }
          win["__oaDesktopPostMessage"] = (payload: unknown) => {
            const rec = payload as Record<string, unknown>
            if (rec["method"] === "getAuth") {
              dispatchAppWorkerEvent({
                kind: "auth",
                state: "signed_in",
                accountId: "wos_voice_user",
                email: "chris@openagents.com",
                label: "Christopher David"
              })
            }
          }

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            signInTestAccount()
            yield* TestHost.settle

            // Open Voice screen and connect to Sarah (Sulafat).
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-header-voice-btn"))
            yield* TestHost.settle
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-voice-screen")).toExist()

            // Phase 1: User speaks -> Sarah invokes start_coding_chat -> Gemini emits first turnComplete (no speech yet).
            lastSocket?.emitMessage({
              serverContent: { inputTranscription: { text: "Add a file upload feature to Studio Business." } }
            })
            lastSocket?.emitMessage({
              toolCall: {
                functionCalls: [
                  {
                    id: "tc_code_1",
                    name: "start_coding_chat",
                    args: { prompt: "Add a file upload feature to Studio Business" }
                  }
                ]
              }
            })
            lastSocket?.emitMessage({ serverContent: { turnComplete: true } })
            yield* TestHost.settle
            yield* TestHost.settle

            // Verify real SubmitAppPrompt + SaveAppUserMessage fired through OpenAgentsApp's state machine!
            const submitEntry = spy.submittedPayloads?.[0]
            assert.ok(submitEntry !== undefined)
            const spawnedConvId = String(submitEntry.conversationId ?? "")
            assert.ok(spawnedConvId.length > 0)
            assert.strictEqual(submitEntry.text, "Add a file upload feature to Studio Business")
            assert.ok(
              spy.savedUserMessages.some(
                (u) =>
                  u.conversationId === spawnedConvId &&
                  u.text === "Add a file upload feature to Studio Business" &&
                  u.isFirstMessage === true
              )
            )

            // Verify toolResponse returned the exact conversationId to Sarah.
            const codeToolRes = sentWsPayloads.find(
              (p) =>
                "toolResponse" in p &&
                JSON.stringify(p["toolResponse"]).includes("tc_code_1")
            )
            assert.ok(codeToolRes !== undefined)
            assert.ok(JSON.stringify(codeToolRes).includes(spawnedConvId))

            // Simulate coding agent streaming live into backgroundThreads[spawnedConvId]!
            dispatchAppWorkerEvent({
              kind: "reply",
              conversationId: spawnedConvId,
              text: "Implemented file upload component for Studio Business."
            })
            yield* TestHost.settle

            // While still on Voice screen, Sarah calls read_conversation by partial title and sees live streaming text!
            lastSocket?.emitMessage({
              toolCall: {
                functionCalls: [
                  {
                    id: "tc_read_1",
                    name: "read_conversation",
                    args: { conversation: "Add a file upload feature" }
                  }
                ]
              }
            })
            yield* TestHost.settle
            yield* TestHost.settle
            const readToolRes = sentWsPayloads.find(
              (p) =>
                "toolResponse" in p &&
                JSON.stringify(p["toolResponse"]).includes("tc_read_1")
            )
            assert.ok(readToolRes !== undefined)
            assert.ok(
              JSON.stringify(readToolRes).includes(
                "Implemented file upload component for Studio Business."
              )
            )
            assert.ok(JSON.stringify(readToolRes).includes('"status":"streaming"'))

            // Coding agent finishes -> OpenAgentsApp persists SaveAppAssistantTurn AND notifies Sarah via context update!
            dispatchAppWorkerEvent({
              kind: "ended",
              conversationId: spawnedConvId,
              ending: "finished",
              text: ""
            })
            yield* TestHost.settle
            assert.ok(
              spy.savedAssistantTurns.some(
                (t) =>
                  t.conversationId === spawnedConvId &&
                  t.text.includes("Implemented file upload component for Studio Business.")
              )
            )
            const ctxUpdate = sentWsPayloads.find(
              (p) =>
                "clientContent" in p &&
                JSON.stringify(p["clientContent"]).includes(spawnedConvId) &&
                JSON.stringify(p["clientContent"]).includes("Implemented file upload component")
            )
            assert.ok(ctxUpdate !== undefined)

            // User says "Open it on screen" -> even if Sarah calls open_view({ view: "chat" }) without target,
            // it MUST open the exact spawned coding chat (showing its prompt + reply) and keep the mini-pill live!
            lastSocket?.emitMessage({
              toolCall: {
                functionCalls: [
                  {
                    id: "tc_open_1",
                    name: "open_view",
                    args: { view: "chat" }
                  }
                ]
              }
            })
            yield* TestHost.settle
            yield* TestHost.settle

            // Now on chat view showing the exact spawned coding chat + floating voice mini-pill!
            yield* play.expect(Locator.testId("app-voice-mini-pill")).toExist()
            yield* play.expect(Locator.text("Add a file upload feature to Studio Business")).toExist()
            yield* play.expect(
              Locator.text("Implemented file upload component for Studio Business.")
            ).toExist()

            // Verify SetAppConversation was sent for the spawned coding chat!
            assert.ok(setConversations.includes(spawnedConvId))

            // Clean up voice session.
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-voice-mini-end"))
            yield* TestHost.settle
          }).pipe(Effect.provide(testLayer))
        } finally {
          ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWebSocket
          if (prevElectron === undefined) delete win["electron"]
          else win["electron"] = prevElectron
          if (prevPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevPost
          resetAppNativeBridgeForTests()
        }
      })
  )
})
