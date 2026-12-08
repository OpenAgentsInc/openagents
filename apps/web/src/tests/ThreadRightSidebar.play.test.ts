// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import {
  extractMessageOutputItems,
  inferOutputFileKind,
  ThreadRightSidebar,
  ThreadRightSidebarEvents
} from "../client/components/ThreadRightSidebar.ts"

describe("ThreadRightSidebar (Environment, Context, Connectors, Outputs, Changes)", () => {
  it("infers output file kinds and extracts deduplicated outputs from messages", () => {
    expect(inferOutputFileKind("verse/run-cycle.png")).toBe("image")
    expect(inferOutputFileKind("renders/run-everglade.mp4")).toBe("video")
    expect(inferOutputFileKind("verse/animlab/drawn/run-everglade.coax")).toBe("code")
    expect(inferOutputFileKind("docs/plan.md")).toBe("doc")

    const extracted = extractMessageOutputItems([
      {
        id: "m1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Rendered outputs.",
        tools: [
          {
            id: "t1",
            kind: "command",
            command: "write",
            path: "verse/animlab/drawn/run-everglade.coax",
            found: true,
            exit: 0,
            timedOut: false,
            output: ""
          }
        ],
        attachments: [
          {
            id: "a1",
            name: "run-cycle.png",
            mimeType: "image/png",
            data: "abc"
          }
        ],
        ending: null,
        streaming: false
      }
    ])

    expect(extracted.map((x) => x.name)).toEqual(["run-cycle.png", "run-everglade.coax"])
    expect(extracted.map((x) => x.kind)).toEqual(["image", "code"])
  })

  it.effect("renders Environment, Context, collapsible Connectors, 5-capped Outputs with Show more, and Changes + Create PR", () =>
    Effect.gen(function*() {
      const origFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const parsedUrl = new URL(rawUrl, "http://localhost")
        const url = `${parsedUrl.pathname}${parsedUrl.search}`
        if (url === "/api/oauth-connections") {
          return new Response(
            JSON.stringify({
              connections: [
                {
                  connectionId: "conn_gd",
                  provider: "google_drive",
                  displayName: "Google Drive",
                  status: "connected"
                }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/workspace/diff")) {
          return new Response(
            JSON.stringify({
              files: [
                { path: "renders/run-cycle.png", additions: 0, deletions: 0 },
                { path: "renders/run-everglade-90.png", additions: 0, deletions: 0 },
                { path: "renders/run-everglade.mp4", additions: 0, deletions: 0 },
                { path: "verse/run-everglade.coax", additions: 2198, deletions: 0 },
                { path: "renders/hairsheet.png", additions: 0, deletions: 0 },
                { path: "docs/notes.md", additions: 12, deletions: 4 }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/workspace/git/status")) {
          return new Response(
            JSON.stringify({
              branch: "oa/nifty-cray-nw4o5d",
              prUrl: null,
              prNumber: null
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("{}", { status: 404 })
      }) as typeof fetch

      try {
        const play = yield* HtmlPlay.make(ThreadRightSidebar, {
          sessionId: "sess_rail_1",
          signedIn: true,
          isEmptyChat: false,
          running: false,
          workerStatus: "ready",
          executionTarget: "cloud",
          environmentName: "Default",
          repoSlug: "OpenAgentsInc/openagents",
          branchName: null,
          contextPct: 24,
          outputTokens: 1450,
          messageCount: 2,
          projectId: null,
          projectName: null,
          messageOutputs: []
        })

        yield* TestClock.adjust("30 millis")

        // Environment
        yield* play.expect(Locator.testId("thread-right-sidebar")).toExist()
        yield* play.expect(Locator.text("Default")).toExist()
        yield* play.expect(Locator.text("OpenAgentsInc/openagents")).toExist()
        yield* play.expect(Locator.text("oa/nifty-cray-nw4o5d")).toExist()

        // Context
        yield* play.expect(Locator.testId("right-sidebar-context-pct")).toExist()
        yield* play.expect(Locator.text("24% context used")).toExist()

        // Connectors (collapsible)
        yield* play.expect(Locator.testId("right-sidebar-connector-conn_gd")).toExist()
        yield* play.click(Locator.testId("right-sidebar-connectors-toggle"))
        yield* TestClock.adjust("10 millis")
        yield* play.expect(Locator.testId("right-sidebar-connector-conn_gd")).toBeAbsent()

        // Outputs (capped at 5 with Show more)
        yield* play.expect(Locator.testId("right-sidebar-output-run-cycle.png")).toExist()
        yield* play.expect(Locator.testId("right-sidebar-output-notes.md")).toBeAbsent()
        yield* play.click(Locator.testId("right-sidebar-outputs-toggle"))
        yield* TestClock.adjust("10 millis")
        yield* play.expect(Locator.testId("right-sidebar-output-notes.md")).toExist()

        // Changes (+2,210 -4 & Create PR)
        yield* play.expect(Locator.text("+2,210")).toExist()
        yield* play.expect(Locator.text("-4")).toExist()
        yield* play.click(Locator.testId("right-sidebar-create-pr-btn"))
        yield* play.click(Locator.testId("right-sidebar-env-settings-btn"))
        yield* TestClock.adjust("10 millis")

        expect(play.root.emitted).toContainEqual(ThreadRightSidebarEvents.RequestedOpenChanges())
        expect(play.root.emitted).toContainEqual(
          ThreadRightSidebarEvents.RequestedOpenEnvironments()
        )
      } finally {
        globalThis.fetch = origFetch
      }
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("shows quiet Context placeholder on empty chats", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ThreadRightSidebar, {
        sessionId: "sess_empty_1",
        signedIn: false,
        isEmptyChat: true,
        running: false,
        workerStatus: "starting",
        executionTarget: "cloud",
        environmentName: "Default",
        repoSlug: "OpenAgentsInc/openagents",
        branchName: "main",
        contextPct: 0,
        outputTokens: null,
        messageCount: 0,
        projectId: null,
        projectName: null,
        messageOutputs: []
      })

      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("right-sidebar-context-empty")).toExist()
      yield* play.expect(Locator.text("Send a message to see context usage.")).toExist()
      yield* play.expect(Locator.text("Connecting")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
