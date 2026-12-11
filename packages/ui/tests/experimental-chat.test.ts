import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { ExperimentalChatPage, ExperimentalLiveChat } from "../src/experimental/index.ts"

describe("ExperimentalChatPage (@ui-sdk/web)", () => {
  it("renders composer, messages, reasoning collapsible, and tool accordion custom elements", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(ExperimentalChatPage))
    expect(html).toContain("Experimental Chat")
    expect(html).toContain("<ui-segmented-control")
    expect(html).toContain("<ui-collapsible")
    expect(html).toContain("<ui-accordion")
    expect(html).toContain("<ui-tabs")
    expect(html).toContain("<ui-textarea")
    expect(html).toContain("<ui-select")
    expect(html).toContain("<ui-toolbar")
    expect(html).toContain("<ui-button")
    expect(html).toContain("<ui-overlay-host")
    expect(html).toContain("read_file")
    expect(html).toContain("edit_file")
    expect(html).toContain("run_command")
    expect(html).toContain('aria-label="Message"')
    expect(html).toContain('aria-label="Agent mode"')
    expect(html).toContain('aria-label="Composer controls"')
  })

  it("renders live ChatMessage turns, tool activity, fenced code blocks, and pending permits", async () => {
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(ExperimentalLiveChat, {
        sessionId: "sess-1",
        sessionTitle: "Fix build",
        envName: "openagents",
        messages: [
          {
            id: "m-1",
            role: "user",
            turn: 1,
            thinking: "",
            text: "Run the tests",
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "m-2",
            role: "assistant",
            turn: 1,
            thinking: "Checking vitest output",
            text: "All tests pass.\n```ts\nexport const ok = true\n```",
            tools: [
              {
                id: "t-1",
                kind: "command",
                command: "pnpm test",
                path: "",
                found: true,
                exit: 0,
                timedOut: false,
                output: "10 passed"
              }
            ],
            ending: null,
            streaming: false
          }
        ],
        pendingPromptText: null,
        running: false,
        phaseLabel: null,
        lastError: null,
        modelId: "agent-q/agent-q",
        modelOptions: [
          {
            value: "agent-q/agent-q::openagents-managed::",
            modelId: "agent-q/agent-q",
            label: "Agent Q",
            provider: "OpenAgents",
            badge: "Default"
          }
        ],
        mode: "build",
        thinking: true,
        pendingPermit: {
          ticket: 7,
          kind: "permit",
          question: false,
          title: "Run command",
          command: "rm -rf dist",
          options: []
        }
      })
    )
    expect(html).toContain("Fix build")
    expect(html).toContain("Run the tests")
    expect(html).toContain("Checking vitest output")
    expect(html).toContain("pnpm test")
    expect(html).toContain("export const ok = true")
    expect(html).toContain("Approve")
    expect(html).toContain("Deny")
  })
})
