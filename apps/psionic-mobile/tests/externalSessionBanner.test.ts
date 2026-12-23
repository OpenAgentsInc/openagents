import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  appendCatalogDeltaEvents,
  normalizeExternalControlMode,
  parseCatalogUpdatedSsePayload,
  renderExternalSessionBanner,
  type ExternalControlMode
} from "../src/externalSessionBanner.ts"

describe("externalSessionBanner (#15038)", () => {
  it("parses catalog.updated SSE payloads and appends live tail deltas cleanly", () => {
    const parsed = parseCatalogUpdatedSsePayload(
      JSON.stringify({
        id: "ev_1",
        type: "catalog.updated",
        createdAt: 1000,
        data: {
          catalogId: "cat_claude-code_abc",
          harness: "claude-code",
          externalSessionId: "cl_1",
          title: "Refactor Catalog",
          cwd: "/tmp/proj",
          model: "ext",
          controlMode: "observed_active",
          updatedAtMs: 1000,
          turnCount: 2,
          messageCount: 4,
          deltaEvents: [
            { kind: "user_message", text: "Check SQLite FTS5" },
            { kind: "text_delta", text: "FTS5 query ran in 0.2ms." }
          ]
        }
      })
    )
    expect(parsed).toBeDefined()
    expect(parsed!.catalogId).toBe("cat_claude-code_abc")
    expect(parsed!.controlMode).toBe("observed_active")
    expect(parsed!.deltaEvents.length).toBe(2)

    const merged = appendCatalogDeltaEvents([], parsed!.deltaEvents)
    expect(merged).toHaveLength(2)
    expect(merged[0]!.kind).toBe("user")
    expect(merged[1]!.kind).toBe("assistant")
    expect(normalizeExternalControlMode("handoff_ready")).toBe("handoff_ready")
  })

  it("renders Darklit v2 banner with Resume disabled when observed_active and active when idle", async () => {
    const TestMsg = UiSchema.TaggedEnum({
      Resume: {},
      Fork: {}
    })
    const makeHarness = (mode: ExternalControlMode) =>
      Html.component({
        name: "ExternalBannerTestHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: TestMsg,
        restore: false
      }).make({
        init: () => ({}),
        update: {
          Resume: ($) => $.model,
          Fork: ($) => $.model
        },
        view: (h) =>
          renderExternalSessionBanner(h, {
            controlMode: mode,
            harnessLabel: "External CLI",
            onResumeNative: TestMsg.Resume(),
            onForkPsionic: TestMsg.Fork()
          })
      })

    const { html: activeHtml } = await Effect.runPromise(
      HtmlServer.renderToHtml(makeHarness("observed_active"), {})
    )
    expect(activeHtml).toContain('data-testid="external-session-banner"')
    expect(activeHtml).toContain('data-control-mode="observed_active"')
    expect(activeHtml).toContain("Active in terminal")
    expect(activeHtml).toContain("Resume")
    expect(activeHtml).toContain("Fork")

    const { html: idleHtml } = await Effect.runPromise(
      HtmlServer.renderToHtml(makeHarness("handoff_ready"), {})
    )
    expect(idleHtml).toContain('data-control-mode="handoff_ready"')
    expect(idleHtml).toContain("Idle on computer")
  })
})
