// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay, HtmlScene } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, PubSub, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CallMcpAppToolCommand,
  CommandAck,
  RespondMcpElicitationCommand,
  SessionCommandsNoop,
  StartTurnCommand
} from "../client/commands/SessionCommands.ts"
import {
  renderMessageRow,
  type McpAppMessagePayload,
  type McpAppOpenLinkPayload,
  type McpAppToolCallPayload
} from "../client/components/MessageRow.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { OPENAGENTS_STATUS_APP_URI } from "../mcp/ext/Apps.ts"
import {
  extractMcpAppFromToolOutput,
  extractMcpElicitationsFromToolOutput,
  extractMessageMcpApps,
  extractMessageMcpElicitations
} from "@openagentsinc/shared/mcp-chat-extract.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { ChatMessage, SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  McpAppFrame,
  McpAppFrameEvents,
  McpAppFrameMessage
} from "@openagentsinc/ui/ai/McpAppFrame.ts"

const makeToolCall = (id: string, command: string, output: string): ChatMessage["tools"][number] => ({
  id,
  kind: "command",
  command,
  path: "",
  found: true,
  exit: 0,
  timedOut: false,
  output
})

const baseSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "sess-mcp-inline",
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: "MCP Inline Test",
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null,
  ...overrides
})

describe("MCP Chat Extractors (src/shared/mcp-chat-extract.ts)", () => {
  it("extracts form MRTR, URL consent, OAuth auth_required, and _meta.ui.resourceUri from tool outputs", () => {
    const formOutput = JSON.stringify({
      resultType: "input_required",
      requestState: "sealed_state_form_1",
      connectorId: "conn_deploy",
      serverName: "Deploy MCP",
      toolName: "deploy_release",
      arguments: { service: "web" },
      inputRequests: {
        deploy_params: {
          mode: "form",
          message: "Select release environment and tag.",
          requestedSchema: {
            type: "object",
            required: ["environment", "tag"],
            properties: {
              environment: {
                type: "string",
                title: "Environment",
                enum: ["staging", "production"],
                enumNames: ["Staging", "Production"]
              },
              tag: {
                type: "string",
                title: "Deploy tag"
              },
              dryRun: {
                type: "boolean",
                title: "Dry run",
                default: false
              }
            }
          }
        }
      }
    })

    const formItems = extractMcpElicitationsFromToolOutput(formOutput, {
      toolId: "tool-form-1",
      command: "deploy_release"
    })
    expect(formItems).toHaveLength(1)
    expect(formItems[0]!.mode).toBe("form")
    expect(formItems[0]!.requestKey).toBe("deploy_params")
    expect(formItems[0]!.requestState).toBe("sealed_state_form_1")
    expect(formItems[0]!.connectorId).toBe("conn_deploy")
    expect(formItems[0]!.fields).toHaveLength(3)
    expect(formItems[0]!.fields?.[0]).toMatchObject({
      name: "environment",
      enumValues: ["staging", "production"],
      enumLabels: ["Staging", "Production"],
      required: true
    })

    const oauthOutput = JSON.stringify({
      resultType: "auth_required",
      connectorId: "conn_linear",
      serverName: "Linear",
      message: "Sign in to Linear to read project issues.",
      authorizationUrl: "https://auth.linear.example/authorize?state=st_linear_1",
      scopes: ["read", "issues:write"]
    })
    const oauthItems = extractMcpElicitationsFromToolOutput(oauthOutput)
    expect(oauthItems).toHaveLength(1)
    expect(oauthItems[0]).toMatchObject({
      mode: "oauth",
      connectorId: "conn_linear",
      serverName: "Linear",
      url: "https://auth.linear.example/authorize?state=st_linear_1",
      scopes: ["read", "issues:write"]
    })

    const nestedAppOutput = JSON.stringify({
      result: {
        summary: "Control plane status healthy",
        _meta: {
          ui: {
            resourceUri: OPENAGENTS_STATUS_APP_URI,
            prefersBorder: true,
            csp: {
              connectDomains: ["https://api.openagents.com"]
            }
          }
        }
      },
      connectorId: "conn_status",
      serverName: "OpenAgents Status"
    })
    const app = extractMcpAppFromToolOutput(nestedAppOutput, {
      toolId: "tool-1",
      command: "openagents_status"
    })
    expect(app).not.toBeNull()
    expect(app!.resourceUri).toBe(OPENAGENTS_STATUS_APP_URI)
    expect(app!.connectorId).toBe("conn_status")
    expect(app!.csp?.connectDomains).toEqual(["https://api.openagents.com"])

    const msg: ChatMessage = {
      id: "asst-extract-1",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "Check the inline status widget and approve deployment.",
      tools: [
        makeToolCall("t-elicit", "deploy_release", formOutput),
        makeToolCall("t-app", "openagents_status", nestedAppOutput)
      ],
      ending: "stop",
      streaming: false
    }
    expect(extractMessageMcpElicitations(msg)).toHaveLength(1)
    expect(extractMessageMcpApps(msg)).toHaveLength(1)
  })
})

describe("Inline McpElicitationCard & McpAppFrame in MessageRow / App (HtmlPlay & Story)", () => {
  it.effect(
    "renders live Form MRTR McpElicitationCard inside MessageRow, validates required fields, dispatches RespondMcpElicitationCommand, and settles to Submitted",
    () =>
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
        const dispatchedResponses: Array<{
          readonly sessionId: string
          readonly projectId?: string | undefined
          readonly connectorId?: string | undefined
          readonly toolName?: string | undefined
          readonly requestKey: string
          readonly mode: "form" | "url" | "oauth"
          readonly action: "accept" | "decline" | "cancel"
          readonly contentJson?: string | undefined
          readonly requestState?: string | undefined
        }> = []

        const elicitToolOutput = JSON.stringify({
          resultType: "input_required",
          requestState: "sealed_mrtr_state_99",
          connectorId: "conn_release",
          serverName: "Release Manager",
          toolName: "ship_release",
          inputRequests: {
            release_form: {
              mode: "form",
              message: "Confirm target channel and release tag before shipping.",
              requestedSchema: {
                type: "object",
                required: ["channel", "tag"],
                properties: {
                  channel: {
                    type: "string",
                    title: "Channel",
                    enum: ["canary", "stable"],
                    enumNames: ["Canary", "Stable"]
                  },
                  tag: {
                    type: "string",
                    title: "Release tag"
                  }
                }
              }
            }
          }
        })

        const initialMsg: ChatMessage = {
          id: "asst-mrtr-1",
          role: "assistant",
          turn: 1,
          thinking: "",
          text: "Waiting for your deployment inputs.",
          tools: [makeToolCall("call_ship_1", "ship_release", elicitToolOutput)],
          ending: "stop",
          streaming: false
        }

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/c/sess-mcp-inline" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() =>
            Stream.concat(
              Stream.succeed(
                baseSnapshot({
                  seq: 2,
                  projectId: "prj_release_1",
                  messages: [
                    {
                      id: "user-1",
                      role: "user",
                      turn: 1,
                      thinking: "",
                      text: "Ship the latest build",
                      tools: [],
                      ending: null,
                      streaming: false
                    },
                    initialMsg
                  ]
                })
              ),
              Stream.fromPubSub(pubsub)
            )
          ),
          RespondMcpElicitationCommand.toLayer((args) =>
            Effect.sync(() => {
              dispatchedResponses.push({
                sessionId: args.sessionId,
                projectId: args.projectId,
                connectorId: args.connectorId,
                toolName: args.toolName,
                requestKey: args.requestKey,
                mode: args.mode,
                action: args.action,
                contentJson: args.contentJson,
                requestState: args.requestState
              })
              return CommandAck.Ok()
            })
          )
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId("message-mcp-elicitations-asst-mrtr-1")).toExist()
          yield* play.expect(Locator.testId("message-mcp-elicit-asst-mrtr-1-release_form")).toExist()
          yield* play
            .expect(Locator.text("Confirm target channel and release tag before shipping."))
            .toExist()

          // Empty required field blocks submission with inline validation error
          yield* play.click(Locator.testId("mcp-elicit-accept"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.text("Release tag is required.")).toExist()
          expect(dispatchedResponses).toHaveLength(0)

          // Select enum option "stable", fill tag, and submit
          yield* play.click(Locator.testId("mcp-elicit-option-channel-stable"))
          yield* play.type(Locator.testId("mcp-elicit-input-tag"), "v2.4.0")
          yield* play.click(Locator.testId("mcp-elicit-accept"))
          yield* TestClock.adjust("50 millis")

          expect(dispatchedResponses).toHaveLength(1)
          expect(dispatchedResponses[0]).toMatchObject({
            sessionId: "sess-mcp-inline",
            projectId: "prj_release_1",
            connectorId: "conn_release",
            toolName: "ship_release",
            requestKey: "release_form",
            mode: "form",
            action: "accept",
            requestState: "sealed_mrtr_state_99"
          })
          expect(JSON.parse(dispatchedResponses[0]!.contentJson ?? "{}")).toEqual({
            channel: "stable",
            tag: "v2.4.0"
          })

          // Card settles cleanly into monochrome "Submitted" view
          yield* play.expect(Locator.testId("mcp-elicit-resolved")).toExist()
          yield* play.expect(Locator.text("Submitted")).toExist()
        }).pipe(Effect.scoped, Effect.provide(testLayer))
      })
  )

  it.effect(
    "renders live MCP OAuth sign-in McpElicitationCard inside MessageRow, accepts pasted callback URL, and settles to Signed in",
    () =>
      Effect.gen(function* () {
        const dispatchedResponses: Array<{
          readonly mode: "form" | "url" | "oauth"
          readonly action: "accept" | "decline" | "cancel"
          readonly contentJson?: string | undefined
          readonly connectorId?: string | undefined
        }> = []

        const oauthToolOutput = JSON.stringify({
          resultType: "auth_required",
          connectorId: "conn_linear_oauth",
          serverName: "Linear",
          message: "Sign in to Linear to continue fetching workspace issues.",
          authorizationUrl: "https://auth.linear.example/oauth/authorize?state=st_abc",
          scopes: ["read", "write"]
        })

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/c/sess-mcp-oauth" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() =>
            Stream.succeed(
              baseSnapshot({
                sessionId: "sess-mcp-oauth",
                seq: 2,
                messages: [
                  {
                    id: "u-oauth",
                    role: "user",
                    turn: 1,
                    thinking: "",
                    text: "List open Linear issues",
                    tools: [],
                    ending: null,
                    streaming: false
                  },
                  {
                    id: "asst-oauth-1",
                    role: "assistant",
                    turn: 1,
                    thinking: "",
                    text: "Authentication is required before querying Linear.",
                    tools: [makeToolCall("t-linear-1", "linear_list_issues", oauthToolOutput)],
                    ending: "stop",
                    streaming: false
                  }
                ]
              })
            )
          ),
          RespondMcpElicitationCommand.toLayer((args) =>
            Effect.sync(() => {
              dispatchedResponses.push({
                mode: args.mode,
                action: args.action,
                contentJson: args.contentJson,
                connectorId: args.connectorId
              })
              return CommandAck.Ok()
            })
          )
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId("mcp-oauth-open-link")).toExist()
          yield* play.expect(Locator.testId("mcp-oauth-copy-link")).toExist()
          yield* play.expect(Locator.testId("mcp-oauth-callback-input")).toExist()
          yield* play.expect(Locator.text("Sign in to Linear")).toExist()

          const callbackUrl = "http://127.0.0.1:4321/api/mcp/oauth/callback?code=code_99&state=st_abc"
          yield* play.type(Locator.testId("mcp-oauth-callback-input"), callbackUrl)
          yield* play.click(Locator.testId("mcp-elicit-accept"))
          yield* TestClock.adjust("50 millis")

          expect(dispatchedResponses).toHaveLength(1)
          expect(dispatchedResponses[0]).toMatchObject({
            mode: "oauth",
            action: "accept",
            connectorId: "conn_linear_oauth"
          })
          expect(JSON.parse(dispatchedResponses[0]!.contentJson ?? "{}")).toEqual({
            callbackUrl
          })

          yield* play.expect(Locator.testId("mcp-elicit-resolved")).toExist()
          yield* play.expect(Locator.text("Signed in")).toExist()
        }).pipe(Effect.scoped, Effect.provide(testLayer))
      })
  )

  it.effect(
    "renders inline McpAppFrame inside MessageRow for _meta.ui.resourceUri with strict sandbox, fullscreen expand/exit, close/reopen, and tool-call confirmation gate",
    () =>
      Effect.gen(function* () {
        const toolCalls: Array<{
          readonly sessionId: string
          readonly projectId?: string | undefined
          readonly toolName: string
          readonly argumentsJson: string
          readonly connectorId?: string | undefined
        }> = []
        const sentTurns: Array<string> = []

        const appToolOutput = JSON.stringify({
          connectorId: "conn_status_1",
          serverName: "OpenAgents Control Plane",
          summary: "Live control plane widget ready.",
          _meta: {
            ui: {
              resourceUri: OPENAGENTS_STATUS_APP_URI,
              prefersBorder: true,
              csp: {
                connectDomains: ["https://api.openagents.com"]
              }
            }
          }
        })

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/c/sess-mcp-app" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() =>
            Stream.succeed(
              baseSnapshot({
                sessionId: "sess-mcp-app",
                seq: 2,
                projectId: "prj_demo_app",
                messages: [
                  {
                    id: "u-app",
                    role: "user",
                    turn: 1,
                    thinking: "",
                    text: "Open the control plane widget",
                    tools: [],
                    ending: null,
                    streaming: false
                  },
                  {
                    id: "asst-app-1",
                    role: "assistant",
                    turn: 1,
                    thinking: "",
                    text: "Here is the interactive control plane view.",
                    tools: [makeToolCall("t-app-1", "openagents_status", appToolOutput)],
                    ending: "stop",
                    streaming: false
                  }
                ]
              })
            )
          ),
          CallMcpAppToolCommand.toLayer((args) =>
            Effect.sync(() => {
              toolCalls.push({
                sessionId: args.sessionId,
                projectId: args.projectId,
                toolName: args.toolName,
                argumentsJson: args.argumentsJson,
                connectorId: args.connectorId
              })
              return CommandAck.Ok()
            })
          ),
          StartTurnCommand.toLayer((args) =>
            Effect.sync(() => {
              sentTurns.push(args.task)
              return CommandAck.Ok()
            })
          )
        )

        // 1. Full App HtmlPlay: inline frame renders inside MessageRow, fullscreen toggle + close/reopen work
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId("message-mcp-apps-asst-app-1")).toExist()
          yield* play.expect(Locator.testId("message-mcp-app-asst-app-1-0")).toExist()
          yield* play.expect(Locator.testId("mcp-app-iframe")).toExist()

          // Expand to fullscreen and exit back to inline
          yield* play.click(Locator.testId("mcp-app-expand-fullscreen"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("mcp-app-fullscreen-bar")).toExist()
          yield* play.expect(Locator.testId("mcp-app-exit-fullscreen")).toExist()

          yield* play.click(Locator.testId("mcp-app-exit-fullscreen"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("mcp-app-header")).toExist()

          // Close & reopen inline app frame
          yield* play.click(Locator.testId("mcp-app-close"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("mcp-app-reopen")).toExist()
          yield* play.expect(Locator.testId("mcp-app-iframe")).toBeAbsent()

          yield* play.click(Locator.testId("mcp-app-reopen"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("mcp-app-iframe")).toExist()
        }).pipe(Effect.scoped, Effect.provide(testLayer))

        // 2. Verify strict sandbox attributes & CSP on SSR of built-in resourceUri McpAppFrame
        const rendered = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Control Plane Status",
          resourceUri: OPENAGENTS_STATUS_APP_URI,
          csp: { connectDomains: ["https://api.openagents.com"] }
        })
        expect(rendered.html).toContain('sandbox="allow-scripts"')
        expect(rendered.html).toContain('referrerpolicy="no-referrer"')
        expect(rendered.html).not.toContain("allow-same-origin")
        expect(rendered.html).toContain("Content-Security-Policy")
        expect(rendered.html).toContain("https://api.openagents.com")

        // 3. HtmlScene on MessageRow: McpAppFrame child emissions forward tool calls, app messages, and links
        const forwardedCalls: Array<McpAppToolCallPayload> = []
        const forwardedMessages: Array<McpAppMessagePayload> = []
        const forwardedLinks: Array<McpAppOpenLinkPayload> = []
        const RowHarnessMessage = UiSchema.TaggedEnum({
          CalledTool: {
            messageId: Schema.String,
            appId: Schema.String,
            connectorId: Schema.optional(Schema.String),
            toolName: Schema.String,
            argumentsJson: Schema.String
          },
          SentMessage: {
            messageId: Schema.String,
            appId: Schema.String,
            text: Schema.String
          },
          OpenedLink: {
            messageId: Schema.String,
            appId: Schema.String,
            url: Schema.String
          }
        })
        const appMessage: ChatMessage = {
          id: "asst-app-1",
          role: "assistant",
          turn: 1,
          thinking: "",
          text: "Here is the interactive control plane view.",
          tools: [makeToolCall("t-app-1", "openagents_status", appToolOutput)],
          ending: "stop",
          streaming: false
        }
        const RowHarness = Html.component({
          name: "McpAppRowHarness",
          model: Schema.Struct({ count: Schema.Number }),
          message: RowHarnessMessage,
          restore: false
        }).make({
          init: () => ({ count: 0 }),
          update: {
            CalledTool: ($, payload) => {
              forwardedCalls.push(payload)
              return $.evolve({ count: (n) => n + 1 })
            },
            SentMessage: ($, payload) => {
              forwardedMessages.push(payload)
              return $.evolve({ count: (n) => n + 1 })
            },
            OpenedLink: ($, payload) => {
              forwardedLinks.push(payload)
              return $.evolve({ count: (n) => n + 1 })
            }
          },
          view: (h) =>
            renderMessageRow(h, appMessage, {
              projectId: "prj_demo_app",
              onMcpAppToolCall: (p) => RowHarnessMessage.CalledTool(p),
              onMcpAppMessage: (p) => RowHarnessMessage.SentMessage(p),
              onMcpAppOpenLink: (p) => RowHarnessMessage.OpenedLink(p)
            })
        })
        const expectedAppId = `t-app-1:${OPENAGENTS_STATUS_APP_URI}`
        const expectedChildKey = `mcp-app-asst-app-1-${expectedAppId}`
        const rowScene = yield* HtmlScene.make(RowHarness, {})
        rowScene
          .childEmit(
            McpAppFrame,
            expectedChildKey,
            McpAppFrameEvents.RequestedToolCall({
              name: "restart_worker",
              argumentsJson: JSON.stringify({ sessionId: "sess-1" })
            })
          )
          .childEmit(
            McpAppFrame,
            expectedChildKey,
            McpAppFrameEvents.SentAppMessage({ text: "Summarize worker health" })
          )
          .childEmit(
            McpAppFrame,
            expectedChildKey,
            McpAppFrameEvents.RequestedOpenLink({ url: "https://openagents.com/docs" })
          )
        expect(forwardedCalls).toMatchObject([
          {
            messageId: "asst-app-1",
            appId: expectedAppId,
            connectorId: "conn_status_1",
            toolName: "restart_worker",
            argumentsJson: JSON.stringify({ sessionId: "sess-1" })
          }
        ])
        expect(forwardedMessages).toMatchObject([
          {
            messageId: "asst-app-1",
            appId: expectedAppId,
            text: "Summarize worker health"
          }
        ])
        expect(forwardedLinks).toMatchObject([
          {
            messageId: "asst-app-1",
            appId: expectedAppId,
            url: "https://openagents.com/docs"
          }
        ])

        // 4. Story state-machine proof on McpAppFrame: fullscreen -> tools/call -> inline confirmation -> Decline / Allow
        yield* Effect.gen(function* () {
          const story = yield* Story.make(McpAppFrame, {
            title: "Control Plane Status",
            serverName: "OpenAgents Control Plane",
            resourceUri: OPENAGENTS_STATUS_APP_URI,
            confirmToolCalls: true
          })

          story.send(McpAppFrameMessage.ClickedToggleFullscreen())
          expect(story.model.displayMode).toBe("fullscreen")

          story.send(
            McpAppFrameMessage.ReceivedToolCallRequest({
              id: "req-1",
              name: "restart_worker",
              argumentsJson: JSON.stringify({ sessionId: "sess-1" })
            })
          )
          expect(story.model.displayMode).toBe("inline")
          expect(story.model.pendingToolCall?.name).toBe("restart_worker")

          story.send(McpAppFrameMessage.ClickedDeclineToolCall())
          expect(story.model.pendingToolCall).toBeNull()
          expect(story.current.emitted).toEqual([])

          story
            .send(
              McpAppFrameMessage.ReceivedToolCallRequest({
                id: "req-2",
                name: "restart_worker",
                argumentsJson: JSON.stringify({ sessionId: "sess-1" })
              })
            )
            .send(McpAppFrameMessage.ClickedAllowToolCall())
            .emitted(
              McpAppFrameEvents.RequestedToolCall({
                name: "restart_worker",
                argumentsJson: JSON.stringify({ sessionId: "sess-1" })
              })
            )
        }).pipe(Effect.scoped)

        expect(toolCalls).toEqual([])
        expect(sentTurns).toEqual([])
      })
  )
})
