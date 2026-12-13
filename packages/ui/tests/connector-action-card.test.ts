import { Effect, Schema } from "effect"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import type { ConnectorActionCardData } from "@openagentsinc/shared/connector-chat-extract.ts"
import { ConnectorActionCard } from "@openagentsinc/ui/ai"
import {
  resetUiHttpTransportForTests,
  setUiHttpTransport
} from "../src/dom/httpTransport.ts"

const makeHarness = (action: ConnectorActionCardData) =>
  Html.component({
    name: "ConnectorActionCardTestHarness",
    props: Schema.Struct({}),
    model: Schema.Struct({}),
    restore: false
  }).make({
    init: () => ({}),
    update: {},
    view: (h) =>
      h.div.children(
        ConnectorActionCard(h, {
          key: action.key,
          props: { action }
        })
      )
  })

afterEach(() => {
  resetUiHttpTransportForTests()
})

describe("ConnectorActionCard inline approval & elicitation resume (#14682)", () => {
  it("submits Approve decision to POST /api/mcp/gateway/resume and settles to Approved", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = []
    setUiHttpTransport(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null
      requests.push({ url, method: init?.method ?? "GET", body })
      return new Response(JSON.stringify({ ok: true, status: "completed", result: { id: "note_1" } }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    })

    const Harness = makeHarness({
      key: "apr_0123456789abcdef01234567",
      provider: "notion",
      providerLabel: "Notion",
      actionKind: "approve_write",
      title: "Approve Notion write",
      detail: "Approve mutating tool call 'acme-notes.notes.create'?",
      statusLabel: "Approval needed",
      mountId: "mnt_oapi_1",
      requestId: "apr_0123456789abcdef01234567",
      toolPath: "acme-notes.notes.create",
      destinationHref: "/settings/connectors",
      destinationLabel: "Open Connectors",
      destinationPathHint: "Settings → Connectors",
      canStartOAuth: false
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("connector-action-status")).toHaveText("Approval needed")
        yield* play.click(Locator.testId("connector-action-approve-apr_0123456789abcdef01234567"))
        yield* play.expect(Locator.testId("connector-action-status")).toHaveText("Approved")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    expect(requests).toEqual([
      {
        url: "/api/mcp/gateway/resume",
        method: "POST",
        body: {
          request_id: "apr_0123456789abcdef01234567",
          decision: { action: "approve" }
        }
      }
    ])
  })

  it("collects elicitation input fields, submits accept payload, and surfaces expired errors cleanly", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = []
    let failNext = false
    setUiHttpTransport(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null
      requests.push({ url, method: init?.method ?? "GET", body })
      if (failNext) {
        return new Response(JSON.stringify({ ok: false, error: "Request expired" }), {
          status: 410,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ ok: true, status: "completed" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    })

    const action: ConnectorActionCardData = {
      key: "elc_fedcba9876543210fedcba98",
      provider: "jira",
      providerLabel: "Jira",
      actionKind: "input_required",
      title: "Input needed for Jira",
      detail: "Provide Jira project key",
      statusLabel: "Input needed",
      requestId: "elc_fedcba9876543210fedcba98",
      toolPath: "jira.issues.create",
      inputFields: [
        { name: "projectKey", label: "Project key", required: true, placeholder: "e.g. ENG" }
      ],
      destinationHref: "/settings/connectors",
      destinationLabel: "Open Connectors",
      destinationPathHint: "Settings → Connectors",
      canStartOAuth: false
    }

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(makeHarness(action), {})
        yield* play.type(Locator.testId("connector-action-input-projectKey"), "ENG")
        yield* play.click(Locator.testId("connector-action-submit-elc_fedcba9876543210fedcba98"))
        yield* play.expect(Locator.testId("connector-action-status")).toHaveText("Submitted")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    expect(requests[0]).toEqual({
      url: "/api/mcp/gateway/resume",
      method: "POST",
      body: {
        request_id: "elc_fedcba9876543210fedcba98",
        decision: { action: "accept", content: { projectKey: "ENG" } }
      }
    })

    failNext = true
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(makeHarness(action), {})
        yield* play.click(Locator.testId("connector-action-cancel-elc_fedcba9876543210fedcba98"))
        yield* play.expect(Locator.testId("connector-action-error")).toHaveText("Request expired")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
