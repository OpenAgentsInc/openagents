import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { SettingsConnectorsPanel } from "../client/components/SettingsConnectorsPanel.ts"

const originalFetch = globalThis.fetch
const originalWindow = globalThis.window

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalWindow === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.window
  } else {
    globalThis.window = originalWindow
  }
})

describe("SettingsConnectorsPanel live OAuth, scoping & Add API flow (#14683)", () => {
  it("loads scoped connectors, switches to Team scope, adds & removes an OpenAPI connector, and starts OAuth", async () => {
    // Ensure mount subscription activates in Node test host
    const assignedLocations: Array<string> = []
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        location: {
          origin: "http://localhost",
          assign: (href: string) => {
            assignedLocations.push(href)
          }
        }
      }
    })

    const calls: Array<{ method: string; url: string; body: unknown }> = []
    let teamOpenApis: Array<{
      mountId: string
      connectionId: string
      alias: string
      displayName: string
      targetScope: "team"
      targetId: string
      visibility: "team"
      accessMode: "read_only" | "approval_gated_write" | "read_write"
      enabled: boolean
      baseUrl: string
      authType: "none" | "bearer"
      hasCredential: boolean
      toolCount: number
    }> = []

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url
      const parsed = new URL(rawUrl, "http://localhost")
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
      let body: unknown = null
      if (typeof init?.body === "string") {
        body = JSON.parse(init.body)
      } else if (init?.body instanceof Uint8Array) {
        body = JSON.parse(new TextDecoder().decode(init.body))
      } else if (input instanceof Request && method !== "GET" && method !== "DELETE") {
        const text = await input.clone().text().catch(() => "")
        if (text) body = JSON.parse(text)
      }
      calls.push({ method, url: `${parsed.pathname}${parsed.search}`, body })

      if (method === "GET" && parsed.pathname === "/api/oauth-connections") {
        const scope = parsed.searchParams.get("ownerScope")
        return new Response(
          JSON.stringify({
            connections:
              scope === "account"
                ? [
                    {
                      connectionId: "conn_gd_1",
                      provider: "google_drive",
                      displayName: "Google Drive",
                      accountLabel: "alice@example.com",
                      status: "connected",
                      ownerScope: "account",
                      ownerId: "acct_1"
                    }
                  ]
                : []
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (method === "GET" && parsed.pathname.startsWith("/api/scopes/")) {
        return new Response(JSON.stringify({ mounts: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }

      if (method === "GET" && parsed.pathname === "/api/connectors/openapi") {
        return new Response(
          JSON.stringify({
            connectors: [...teamOpenApis],
            personal: [],
            team: [...teamOpenApis],
            project: []
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (method === "POST" && parsed.pathname === "/api/connectors/openapi") {
        const rec = (body ?? {}) as Record<string, unknown>
        const created = {
          mountId: "mnt_oapi_team_1",
          connectionId: "conn_oapi_team_1",
          alias: String(rec["alias"] ?? "acme-notes"),
          displayName: String(rec["alias"] ?? "acme-notes"),
          targetScope: "team" as const,
          targetId: String(rec["scopeId"] ?? "team_1"),
          visibility: "team" as const,
          accessMode: (rec["accessMode"] as "approval_gated_write") ?? "approval_gated_write",
          enabled: true,
          baseUrl: "https://notes.acme.example",
          authType: "none" as const,
          hasCredential: false,
          toolCount: 2
        }
        teamOpenApis = [created]
        return new Response(JSON.stringify({ connector: created }), {
          status: 201,
          headers: { "content-type": "application/json" }
        })
      }

      if (method === "DELETE" && parsed.pathname === "/api/connectors/openapi/mnt_oapi_team_1") {
        teamOpenApis = []
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }

      if (method === "POST" && parsed.pathname === "/api/oauth-connections/slack/start") {
        return new Response(
          JSON.stringify({ authorizeUrl: "https://slack.com/oauth/v2/authorize?state=test" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      return new Response(JSON.stringify({ error: `Unexpected ${method} ${parsed.pathname}` }), {
        status: 404,
        headers: { "content-type": "application/json" }
      })
    }) as typeof fetch

    const HarnessMsg = UiSchema.TaggedEnum({ Noop: {} })
    const Harness = Html.component({
      name: "SettingsConnectorsPanelTestHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: HarnessMsg,
      restore: false
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $ },
      view: (h) =>
        SettingsConnectorsPanel(h, {
          key: "panel",
          props: {
            accountId: "acct_1",
            activeTeamId: "team_1",
            teams: [{ id: "team_1", name: "Acme Eng" }],
            projects: [{ id: "proj_1", name: "API Gateway", teamId: "team_1" }],
            githubConnected: true,
            githubLogin: "alice"
          }
        })
    })

    const sampleSpec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Acme Notes", version: "1.0.0" },
      servers: [{ url: "https://notes.acme.example" }],
      paths: {
        "/notes": {
          get: { operationId: "listNotes", responses: { "200": { description: "ok" } } },
          post: { operationId: "createNote", responses: { "201": { description: "created" } } }
        }
      }
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        // Personal scope loads live Google Drive connection
        yield* play.expect(Locator.testId("connector-disconnect-conn_gd_1")).toHaveText("Disconnect")

        // Switch to Team scope
        yield* play.click(Locator.testId("settings-connectors-scope-team"))

        // Open Add API form, enter alias + spec JSON, save
        yield* play.click(Locator.testId("settings-openapi-add-toggle"))
        yield* play.type(Locator.testId("settings-openapi-alias"), "acme-notes")
        yield* play.type(Locator.testId("settings-openapi-spec"), sampleSpec)
        yield* play.click(Locator.testId("settings-openapi-submit"))

        // Newly persisted OpenAPI connector renders in Connected with Remove control
        yield* play.expect(Locator.testId("openapi-remove-mnt_oapi_team_1")).toHaveText("Remove")

        // Start Slack OAuth scoped to Team
        yield* play.click(Locator.testId("settings-connector-connect-slack"))
        yield* play.expect(Locator.testId("settings-connectors-oauth-link")).toHaveText("Open OAuth")

        // Remove the OpenAPI connector
        yield* play.click(Locator.testId("openapi-remove-mnt_oapi_team_1"))
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    const createCall = calls.find(
      (c) => c.method === "POST" && c.url === "/api/connectors/openapi"
    )
    expect(createCall?.body).toMatchObject({
      scope: "team",
      scopeId: "team_1",
      visibility: "team",
      alias: "acme-notes",
      accessMode: "approval_gated_write",
      authType: "none"
    })

    const slackCall = calls.find(
      (c) => c.method === "POST" && c.url === "/api/oauth-connections/slack/start"
    )
    expect(slackCall?.body).toMatchObject({
      ownerScope: "team",
      ownerId: "team_1",
      returnTo: "/settings/connectors"
    })

    const deleteCall = calls.find(
      (c) => c.method === "DELETE" && c.url === "/api/connectors/openapi/mnt_oapi_team_1"
    )
    expect(deleteCall).toBeDefined()
  })

  it("renders GitHub OAuth Connect link, hydrates connected @login, and disconnects cleanly in Personal scope", async () => {
    let assignedLocation: string | null = null
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        location: {
          origin: "http://localhost",
          assign: (href: string) => {
            assignedLocation = href
          }
        }
      }
    })

    const calls: Array<{ method: string; url: string; body: unknown }> = []
    let githubState: { connected: boolean; login: string | null; toolNames: string[] } = {
      connected: true,
      login: "octocat",
      toolNames: ["github_list_repos", "github_view_file"]
    }
    const jsonResp = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" }
      })

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url
      const parsed = new URL(rawUrl, "http://localhost")
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
      let parsedBody: unknown = null
      if (typeof init?.body === "string") {
        parsedBody = JSON.parse(init.body)
      } else if (init?.body instanceof Uint8Array) {
        parsedBody = JSON.parse(new TextDecoder().decode(init.body))
      } else if (input instanceof Request && method !== "GET" && method !== "DELETE") {
        const text = await input.clone().text().catch(() => "")
        if (text) parsedBody = JSON.parse(text)
      }
      const pathAndQuery = `${parsed.pathname}${parsed.search}`
      calls.push({ method, url: pathAndQuery, body: parsedBody })

      if (parsed.pathname === "/api/integrations/github/token" && method === "GET") {
        return jsonResp({
          ok: true,
          connected: githubState.connected,
          source: githubState.connected ? "oauth" : null,
          login: githubState.login,
          toolsEnabled: githubState.connected,
          toolNames: githubState.toolNames
        })
      }
      if (parsed.pathname === "/api/auth/github/disconnect" && method === "POST") {
        githubState = { connected: false, login: null, toolNames: [] }
        return jsonResp({ ok: true })
      }
      if (parsed.pathname === "/api/oauth-connections") {
        return jsonResp({ connections: [] })
      }
      if (parsed.pathname.startsWith("/api/scopes/")) {
        return jsonResp({ mounts: [] })
      }
      if (parsed.pathname === "/api/connectors/openapi") {
        return jsonResp({ personal: [], team: [], project: [] })
      }
      return jsonResp({ ok: true })
    }) as typeof fetch

    const Harness = Html.component({
      name: "GitHubOAuthConnectorsHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({ Noop: {} }),
      restore: false
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $ },
      view: (h) =>
        SettingsConnectorsPanel(h, {
          key: "panel",
          props: {
            accountId: "acct_local_dev",
            activeTeamId: null,
            teams: [],
            projects: [],
            githubConnected: false,
            githubLogin: null
          }
        })
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})

        // Hydrates connected OAuth status (@octocat) -> shows Reconnect button + Disconnect
        yield* play.expect(Locator.testId("settings-github-connect")).toHaveText("Reconnect")
        yield* play
          .expect(Locator.testId("settings-github-connect"))
          .toHaveAttribute(
            "data-oauth-href",
            "/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors"
          )
        yield* play.expect(Locator.testId("settings-github-disconnect")).toHaveText("Disconnect")

        // Disconnect -> reverts to Connect button with no raw token form
        yield* play.click(Locator.testId("settings-github-disconnect"))
        yield* play.expect(Locator.testId("settings-github-connect")).toHaveText("Connect")

        // Clicking Connect immediately disables the button, sets aria-busy=true, and shows Connecting… spinner
        yield* play.click(Locator.testId("settings-github-connect"))
        yield* play.expect(Locator.testId("settings-github-connect")).toHaveText("Connecting…")
        yield* play
          .expect(Locator.testId("settings-github-connect"))
          .toHaveAttribute("aria-busy", "true")
        yield* play
          .expect(Locator.testId("settings-github-connect"))
          .toHaveAttribute("aria-disabled", "true")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    expect(
      calls.some((c) => c.method === "POST" && c.url === "/api/auth/github/disconnect")
    ).toBe(true)
    expect(assignedLocation).toBe("/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors")
  })
})
