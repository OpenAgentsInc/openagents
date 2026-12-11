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
        sidebarOpen: true,
        conversations: [
          { id: "sess-1", title: "Fix build", workspace: "openagents" },
          { id: "sess-2", title: "Refactor router" }
        ],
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
            text: "All **tests** pass.\n```ts\nexport const ok = true\n```",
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
        todos: [
          { id: "td-1", content: "Run unit tests", status: "completed" },
          { id: "td-2", content: "Deploy build", status: "in_progress" }
        ],
        mentionFiles: ["apps/web/src/styles.css"],
        promptHistory: ["Run the tests"],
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
        gated: false,
        contextPct: 14,
        pendingPermit: {
          ticket: 7,
          kind: "permit",
          question: false,
          title: "Run command",
          command: "rm -rf dist",
          options: []
        },
        creditsBadge: "$10.00",
        userLabel: "chris@openagents.com",
        signedIn: true,
        fullChatCopyText: "User: Run the tests",
        showZeroCreditsBanner: false
      })
    )
    expect(html).toContain("Fix build")
    expect(html).toContain("Refactor router")
    expect(html).toContain("Run the tests")
    expect(html).toContain("Checking vitest output")
    expect(html).toContain("pnpm test")
    expect(html).toContain("<strong>tests</strong>")
    expect(html).toContain("export const ok = true")
    expect(html).toContain("Tasks (1/2)")
    expect(html).toContain("$10.00")
    expect(html).toContain("14% ctx")
    expect(html).toContain("Approve")
    expect(html).toContain("Deny")
  })
})
