// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { ActivateDevicePage } from "../client/pages/ActivateDevicePage.ts"

const createDeferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe("ActivateDevicePage Play", () => {
  it.live("disables Approve during initial lookup, clarifies cross-workspace access, and shows loading spinner while approving", () =>
    Effect.gen(function*() {
      const calls: Array<{ url: string; method: string; body?: string }> = []
      const lookupDeferred = createDeferred<Response>()
      const approveDeferred = createDeferred<Response>()
      const origFetch = globalThis.fetch

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? "GET"
        calls.push({ url, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
        if (url.includes("/api/auth/device/lookup")) {
          return await lookupDeferred.promise
        }
        if (url.includes("/api/auth/device/approve")) {
          return await approveDeferred.promise
        }
        return new Response("{}", { status: 200 })
      }) as typeof fetch

      try {
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ActivateDevicePage, { initialCode: "B42L-63ZD" })

          // Before lookup finishes, Approve must stay disabled and Verify shows working spinner.
          yield* play.expect(Locator.testId("activate-approve-btn")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("activate-lookup-btn")).toHaveAttribute("data-loading", "")
          yield* play.expect(Locator.testId("activate-lookup-btn")).toHaveAttribute("aria-busy", "true")

          lookupDeferred.resolve(
            new Response(
              JSON.stringify({
                account: { accountId: "acct_1", email: "chris@openagents.com", label: "Chris" },
                device: {
                  found: true,
                  userCode: "B42L-63ZD",
                  status: "pending",
                  clientName: "OpenAgents Chunked Import Verifier",
                  requestedScopes: ["mcp:read", "mcp:write"],
                  accessHint: "private",
                  expired: false
                },
                teams: [
                  { id: "team_1", slug: "openagents", name: "OpenAgents", role: "owner", visibility: "private" }
                ],
                projects: [
                  { id: "proj_1", teamId: "team_1", slug: "core", name: "Core" }
                ]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          )

          yield* Effect.sleep("40 millis")

          yield* play.expect(Locator.testId("activate-account-badge")).toExist()
          yield* play.expect(Locator.testId("activate-device-summary")).toExist()
          yield* play
            .expect(Locator.testId("activate-workspace-scope-note"))
            .toHaveText(/can still access any team or project you belong to/)

          // Click Approve while the POST is still in-flight: button must disable and render spinner.
          yield* play.click(Locator.testId("activate-approve-btn"))
          yield* Effect.sleep("20 millis")

          yield* play.expect(Locator.testId("activate-approve-btn")).toHaveAttribute("data-loading", "")
          yield* play.expect(Locator.testId("activate-approve-btn")).toHaveAttribute("aria-busy", "true")
          yield* play.expect(Locator.testId("activate-approve-btn")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("activate-deny-btn")).toHaveAttribute("aria-disabled", "true")
          yield* play
            .expect(
              Locator.inside(
                Locator.testId("activate-approve-btn"),
                Locator.className("oa-btn-working")
              )
            )
            .toExist()
          yield* play
            .expect(
              Locator.inside(
                Locator.testId("activate-approve-btn"),
                Locator.attr("data-state", "working")
              )
            )
            .toExist()

          // Clicking Approve again while in-flight must be blocked because the button is disabled.
          const secondClick = yield* Effect.exit(play.click(Locator.testId("activate-approve-btn")))
          expect(secondClick._tag).toBe("Failure")
          expect(calls.filter((c) => c.url.includes("/api/auth/device/approve"))).toHaveLength(1)

          // Resolve approval request and confirm final notice.
          approveDeferred.resolve(
            new Response(
              JSON.stringify({ ok: true, userCode: "B42L-63ZD" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          )
          yield* Effect.sleep("40 millis")

          yield* play.expect(Locator.testId("activate-notice-alert")).toExist()
          yield* play
            .expect(Locator.testId("activate-notice-alert"))
            .toHaveText(/can access your personal workspace and any team or project you belong to/)
        }).pipe(Effect.provide(TestHost.layer()))

        const approveCall = calls.find((c) => c.url.includes("/api/auth/device/approve"))
        expect(approveCall).toBeDefined()
        const payload = JSON.parse(approveCall!.body ?? "{}") as {
          userCode?: string
          teamId?: string | null
        }
        expect(payload.userCode).toBe("B42L-63ZD")
        expect(payload.teamId).toBeNull()
      } finally {
        globalThis.fetch = origFetch
      }
    })
  )

  it.live("shows loading spinner on Deny button while denying", () =>
    Effect.gen(function*() {
      const denyDeferred = createDeferred<Response>()
      const origFetch = globalThis.fetch

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/api/auth/device/lookup")) {
          return new Response(
            JSON.stringify({
              account: { accountId: "acct_1", email: "chris@openagents.com", label: "Chris" },
              device: {
                found: true,
                userCode: "DENY-1234",
                status: "pending",
                clientName: "Test Agent",
                requestedScopes: ["mcp:read"],
                expired: false
              },
              teams: [],
              projects: []
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/api/auth/device/deny")) {
          return await denyDeferred.promise
        }
        return new Response("{}", { status: 200 })
      }) as typeof fetch

      try {
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ActivateDevicePage, { initialCode: "DENY-1234" })
          yield* Effect.sleep("40 millis")

          yield* play.click(Locator.testId("activate-deny-btn"))
          yield* Effect.sleep("20 millis")

          yield* play.expect(Locator.testId("activate-deny-btn")).toHaveAttribute("data-loading", "")
          yield* play.expect(Locator.testId("activate-deny-btn")).toHaveAttribute("aria-busy", "true")
          yield* play.expect(Locator.testId("activate-deny-btn")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("activate-approve-btn")).toHaveAttribute("aria-disabled", "true")

          denyDeferred.resolve(
            new Response(
              JSON.stringify({ ok: true, userCode: "DENY-1234" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          )
          yield* Effect.sleep("40 millis")
          yield* play.expect(Locator.testId("activate-notice-alert")).toExist()
          yield* play.expect(Locator.testId("activate-notice-alert")).toHaveText(/Request denied/)
        }).pipe(Effect.provide(TestHost.layer()))
      } finally {
        globalThis.fetch = origFetch
      }
    })
  )
})
