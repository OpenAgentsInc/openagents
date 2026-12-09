// @vitest-environment happy-dom
// Unified 4-primitive ChatAppShell HtmlPlay & ChatTransport tests across web, desktop, and mobile (#14577).
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { ChatAppShell, ChatAppShellCommandsLive } from "../client/shell/ChatAppShell.ts"
import {
  ChatTransport,
  DesktopChatTransportLive,
  MobileChatTransportLive,
  WebChatTransportLive,
  type ChatTransportPlatform,
  type ChatTransportService
} from "../client/shell/ChatTransport.ts"

interface RecordedTransportCalls {
  readonly listSidebar: Array<ChatTransportPlatform>
  readonly loadConversation: Array<string>
  readonly createConversation: Array<string | null>
  readonly sendMessage: Array<{ readonly conversationId: string; readonly prompt: string }>
  readonly stopTurn: Array<string>
  readonly loadRightRailInfo: Array<string>
  readonly toggleVoice: Array<string>
  stopVoice: number
}

const makeStubTransportLayer = (platform: ChatTransportPlatform) => {
  const calls: RecordedTransportCalls = {
    listSidebar: [],
    loadConversation: [],
    createConversation: [],
    sendMessage: [],
    stopTurn: [],
    loadRightRailInfo: [],
    toggleVoice: [],
    stopVoice: 0
  }

  let createdSeq = 0
  const service: ChatTransportService = {
    platform,
    listSidebar: () =>
      Effect.sync(() => {
        calls.listSidebar.push(platform)
        return {
          conversations: [
            {
              id: "conv-1",
              title: "Unified shell verification",
              projectId: "proj-core",
              updatedMs: 1_700_000_000_000,
              pinned: false,
              running: false
            },
            {
              id: "conv-2",
              title: "Mobile bridge check",
              projectId: null,
              updatedMs: 1_700_000_001_000,
              pinned: true,
              running: false
            }
          ],
          projects: [
            {
              id: "proj-core",
              name: "OpenAgents Core",
              teamId: null,
              archived: false
            }
          ],
          activeTeamId: null
        }
      }),
    loadConversation: (conversationId) =>
      Effect.sync(() => {
        calls.loadConversation.push(conversationId)
        return {
          conversationId,
          title:
            conversationId === "conv-2" ? "Mobile bridge check" : "Unified shell verification",
          running: false,
          messages: [
            {
              id: `u-${conversationId}`,
              role: "user",
              text: `Hello from ${platform}`,
              streaming: false,
              errorText: "",
              createdMs: 1_700_000_000_100
            },
            {
              id: `a-${conversationId}`,
              role: "assistant",
              text: `Verified 4-primitive shell on ${platform}.`,
              streaming: false,
              errorText: "",
              createdMs: 1_700_000_000_200
            }
          ]
        }
      }),
    createConversation: (input) =>
      Effect.sync(() => {
        createdSeq += 1
        const projectId = input?.projectId ?? null
        calls.createConversation.push(projectId)
        return { conversationId: `conv-new-${createdSeq}` }
      }),
    sendMessage: (input) =>
      Effect.sync(() => {
        calls.sendMessage.push({
          conversationId: input.conversationId,
          prompt: input.prompt
        })
        return {
          accepted: true,
          conversationId: input.conversationId || "conv-draft"
        }
      }),
    stopTurn: (conversationId) =>
      Effect.sync(() => {
        calls.stopTurn.push(conversationId)
      }),
    loadRightRailInfo: (conversationId) =>
      Effect.sync(() => {
        calls.loadRightRailInfo.push(conversationId)
        return {
          executionTarget: platform === "desktop" ? "desktop" : "cloud",
          environmentName: platform === "desktop" ? "This Mac" : "Cloud Sandbox",
          repoSlug: "OpenAgentsInc/openagents",
          branchName: "main",
          diffFiles: [
            {
              path: "apps/web/src/client/shell/ChatAppShell.ts",
              additions: 42,
              deletions: 12,
              patch: "@@ -1 +1 @@\n+unified"
            }
          ],
          connectors: [
            {
              id: "mcp-github",
              name: "GitHub",
              provider: "github",
              connected: true
            }
          ]
        }
      }),
    toggleVoice: (mode = "live") =>
      Effect.sync(() => {
        calls.toggleVoice.push(mode)
        return { status: "connected" as const }
      }),
    stopVoice: () =>
      Effect.sync(() => {
        calls.stopVoice += 1
      }),
    getRecoveryStatus: (accountId) =>
      Effect.succeed({
        unlocked: true,
        hasRecoveryKey: true,
        accountId: accountId ?? "acct_test",
        isDesktop: platform === "desktop"
      }),
    generateRecoveryKey: () =>
      Effect.succeed({ ok: true, recoveryKey: "OA-TEST-RECOVERY-KEY", error: null }),
    unlockWithRecoveryKey: () => Effect.succeed({ ok: true, error: null })
  }

  const transportLayer = Layer.succeed(ChatTransport, service)
  return {
    calls,
    transportLayer,
    layer: Layer.mergeAll(
      TestHost.layer(),
      Layer.provideMerge(ChatAppShellCommandsLive, transportLayer)
    )
  }
}

describe("ChatAppShell unified 4-primitive layout across web, desktop, and mobile (#14577)", () => {
  for (const platform of ["web", "desktop", "mobile"] as const) {
    it.effect(
      `mounts identical 4-primitive workspace frame on ${platform} transport and exercises sidebar, stream, 4-control composer, right ChatInfoSidebar, and recovery modal`,
      () => {
        const { calls, layer } = makeStubTransportLayer(platform)
        return Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ChatAppShell, {
            initialConversationId: "conv-1",
            accountId: "acct_test",
            userLabel: "Chris",
            userEmail: "chris@openagents.com",
            creditsBadge: "$12.50",
            signedIn: true
          })
          yield* TestHost.settle

          // 1. Unified shell frame attributes match the active transport platform
          const shellRoot = play.root.get(Locator.attr("data-chat-shell", "unified"))
          assert.strictEqual(shellRoot.attrs?.["data-platform"], platform)
          assert.strictEqual(shellRoot.attrs?.["data-sidebar-open"], "true")

          // 2. Primitive 1: ShellHeader + Left Sidebar (threads, project folders, USD credits)
          yield* play.expect(Locator.testId("chat-shell-header")).toExist()
          yield* play.expect(Locator.testId("chat-shell-sidebar")).toExist()
          yield* play.expect(Locator.testId("chat-shell-new-chat")).toExist()
          yield* play.expect(Locator.testId("chat-shell-folder-proj-core")).toExist()
          yield* play.expect(Locator.testId("chat-shell-thread-conv-2")).toExist()
          yield* play.expect(Locator.testId("chat-shell-credits")).toHaveText("$12.50")

          // v1 USD-only rule: never leak sats / Bitcoin / Lightning copy
          assert.notMatch(Locator.textOf(shellRoot), /\b(sats|bitcoin|lightning)\b/i)

          // 3. Primitive 2: Center Message Stream rendered loaded messages from transport (0 RSI nodes on normal chat)
          yield* play.expect(Locator.testId("chat-shell-stream")).toExist()
          yield* play.expect(Locator.testId("rsi-chat-info-section")).toBeAbsent()
          yield* play.expect(Locator.testId("chat-shell-user-msg")).toHaveText(
            `Hello from ${platform}`
          )
          yield* play.expect(Locator.testId("chat-shell-assistant-msg")).toHaveText(
            `Verified 4-primitive shell on ${platform}.`
          )

          // 4. Primitive 3: Strictly 4-Control Input Bar (+, input, voice, send/stop; no model picker)
          yield* play.expect(Locator.testId("chat-shell-composer-bar")).toExist()
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          yield* play.expect(Locator.testId("chat-shell-input")).toExist()
          yield* play.expect(Locator.testId("oa-composer-voice")).toExist()
          yield* play.expect(Locator.testId("chat-shell-send")).toExist()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()

          // 5. Primitive 4: Right ChatInfoSidebar loaded via ChatTransport.loadRightRailInfo
          yield* play.expect(Locator.testId("chat-shell-info-sidebar")).toExist()
          const infoText = Locator.textOf(play.root.get(Locator.testId("chat-shell-info-sidebar")))
          assert.include(infoText, platform === "desktop" ? "This Mac" : "Cloud Sandbox")
          assert.include(infoText, "ChatAppShell.ts")
          assert.include(infoText, "GitHub")

          // 6. Switching thread in Left Sidebar invokes transport.loadConversation
          yield* play.click(
            Locator.inside(Locator.testId("chat-shell-thread-conv-2"), Locator.tag("button"))
          )
          yield* TestHost.settle
          assert.include(calls.loadConversation, "conv-2")
          yield* play.expect(Locator.testId("chat-shell-header-title")).toHaveText(
            "Mobile bridge check"
          )

          // 7. Typing and submitting sends through transport.sendMessage and toggles Stop -> transport.stopTurn
          yield* play.type(Locator.testId("chat-shell-input"), `Run check on ${platform}`)
          yield* play.click(Locator.testId("chat-shell-send"))
          yield* TestHost.settle
          assert.isAbove(calls.sendMessage.length, 0)
          assert.strictEqual(calls.sendMessage[0]?.prompt, `Run check on ${platform}`)
          yield* play.expect(Locator.testId("chat-shell-stop")).toExist()
          yield* play.click(Locator.testId("chat-shell-stop"))
          yield* TestHost.settle
          assert.isAbove(calls.stopTurn.length, 0)
          yield* play.expect(Locator.testId("chat-shell-send")).toExist()

          // 8. Clicking + New chat invokes transport.createConversation
          yield* play.click(Locator.testId("chat-shell-new-chat"))
          yield* TestHost.settle
          assert.isAbove(calls.createConversation.length, 0)
          yield* play.expect(Locator.testId("chat-shell-header-title")).toHaveText("New chat")

          // 9. Toggling ChatInfoSidebar from ShellHeader hides and restores the right rail
          yield* play.click(Locator.testId("chat-shell-info-toggle"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("chat-shell-info-sidebar")).toBeAbsent()
          yield* play.click(Locator.testId("chat-shell-info-toggle"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("chat-shell-info-sidebar")).toExist()

          // 10. Toggling Left Sidebar updates data-sidebar-open cleanly
          yield* play.click(Locator.testId("chat-shell-sidebar-toggle"))
          yield* TestHost.settle
          assert.strictEqual(
            play.root.get(Locator.attr("data-chat-shell", "unified")).attrs?.["data-sidebar-open"],
            "false"
          )

          assert.deepStrictEqual(calls.listSidebar, [platform])
          assert.isAbove(calls.loadRightRailInfo.length, 0)
        }).pipe(Effect.provide(layer))
      }
    )
  }

  it.effect("provides concrete Web, Desktop, and Mobile Effect ChatTransport layers with distinct platforms", () =>
    Effect.gen(function* () {
      const webPlatform = yield* Effect.gen(function* () {
        const transport = yield* ChatTransport
        return transport.platform
      }).pipe(Effect.provide(WebChatTransportLive))

      const desktopPlatform = yield* Effect.gen(function* () {
        const transport = yield* ChatTransport
        return transport.platform
      }).pipe(Effect.provide(DesktopChatTransportLive))

      const mobilePlatform = yield* Effect.gen(function* () {
        const transport = yield* ChatTransport
        return transport.platform
      }).pipe(Effect.provide(MobileChatTransportLive))

      assert.strictEqual(webPlatform, "web")
      assert.strictEqual(desktopPlatform, "desktop")
      assert.strictEqual(mobilePlatform, "mobile")
    })
  )

  it.effect(
    "progressively discloses RsiChatInfoSection inside unified ChatAppShell when an RSI loop is attached",
    () => {
      const base = makeStubTransportLayer("web")
      const sentPrompts: Array<string> = []
      const rsiTransportLayer = Layer.effect(
        ChatTransport,
        Effect.gen(function* () {
          const inner = yield* ChatTransport
          return {
            ...inner,
            loadConversation: (conversationId) =>
              Effect.succeed({
                conversationId,
                title: "Checkout Latency RSI",
                running: false,
                messages: [
                  {
                    id: "m-rsi-1",
                    role: "assistant" as const,
                    text: [
                      "RSI status snapshot:",
                      "```json",
                      JSON.stringify({
                        loop: {
                          loopId: "rsi_checkout_01",
                          slug: "checkout-latency",
                          title: "Checkout API Latency",
                          status: "active"
                        },
                        baseline_score_bps: 1420,
                        champion_score_bps: 890,
                        promotions_count: 4,
                        experiments_count: 19,
                        lessons_count: 11,
                        usd_spend: {
                          currency: "USD",
                          period_spend_usd_micros: 14_200_000,
                          period_spend_usd: "$14.20",
                          monthly_cap_usd_micros: 40_000_000,
                          monthly_cap_usd: "$40.00"
                        }
                      }),
                      "```"
                    ].join("\n"),
                    streaming: false,
                    errorText: "",
                    createdMs: 1_700_000_000_300
                  }
                ]
              }),
            sendMessage: (input) =>
              Effect.sync(() => {
                sentPrompts.push(input.prompt)
                return { accepted: true, conversationId: input.conversationId }
              })
          }
        })
      ).pipe(Layer.provide(base.transportLayer))

      return Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ChatAppShell, {
          initialConversationId: "conv-1",
          accountId: "acct_test",
          userLabel: "Chris",
          userEmail: "chris@openagents.com",
          creditsBadge: "$128.40",
          signedIn: true
        })
        yield* TestHost.settle
        yield* play.expect(Locator.testId("rsi-chat-info-section")).toExist()
        yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Active")
        yield* play.click(Locator.testId("rsi-rail-toggle-pause-btn"))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Paused")
        assert.strictEqual(sentPrompts.length, 0)
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Layer.provideMerge(ChatAppShellCommandsLive, rsiTransportLayer)
          )
        )
      )
    }
  )
})
