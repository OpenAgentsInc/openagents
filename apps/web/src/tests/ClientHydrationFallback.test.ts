// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { Effect, Layer } from "effect"
import { App, AppModel } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { mountOrHydrateClientRoot, parseHydrationState } from "../client/entry.client.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"

const makeClientDomLayer = (url = "/ui") =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    SessionStream.layerSsr,
    WorkspaceQueriesSsr,
    SessionCommandsNoop
  )

describe("entry.client #state parsing and hydration fallback recovery", () => {
  it("validates empty, malformed JSON, non-object, and schema-skewed #state payloads", () => {
    expect(parseHydrationState(undefined, { modelSchema: AppModel })).toEqual({ kind: "empty" })
    expect(parseHydrationState("   ", { modelSchema: AppModel })).toEqual({ kind: "empty" })

    const brokenJson = parseHydrationState("{truncated", { modelSchema: AppModel })
    expect(brokenJson.kind).toBe("invalid")

    const primitiveJson = parseHydrationState("null", { modelSchema: AppModel })
    expect(primitiveJson.kind).toBe("invalid")

    const arrayJson = parseHydrationState("[]", { modelSchema: AppModel })
    expect(arrayJson.kind).toBe("invalid")

    const skewedDeferred = parseHydrationState(JSON.stringify({ "~deferred": "not-an-array" }), {
      modelSchema: AppModel
    })
    expect(skewedDeferred.kind).toBe("invalid")

    const schemaSkewed = parseHydrationState(
      JSON.stringify({
        "/App": {
          model: { route: "legacy-invalid-route-shape" },
          queries: {}
        }
      }),
      { rootPath: "/App", modelSchema: AppModel, hasQueries: true }
    )
    expect(schemaSkewed.kind).toBe("invalid")
  })

  it("hydrates cleanly when SSR #state is valid", async () => {
    const rendered = await Effect.runPromise(
      HtmlServer.renderToHtml(App, Router.props(AppRoute), { budget: 0 }).pipe(
        Effect.provide(makeClientDomLayer("/library"))
      )
    )
    const rawStateText = HtmlServer.serializeState(rendered.state)

    const rootEl = document.createElement("div")
    rootEl.id = "app"
    document.body.appendChild(rootEl)
    rootEl.innerHTML = rendered.html

    const warnings: Array<{ readonly message: string; readonly cause: unknown }> = []
    try {
      const mode = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const out = yield* mountOrHydrateClientRoot({
              component: App,
              props: Router.props(AppRoute),
              rootEl,
              rawStateText,
              modelSchema: AppModel,
              hasQueries: true,
              onWarn: (message, cause) => {
                warnings.push({ message, cause })
              }
            })
            expect(rootEl.textContent).toContain("Surface blueprints")
            return out
          })
        ).pipe(Effect.provide(makeClientDomLayer("/library")))
      )

      expect(mode).toBe("hydrated")
      expect(warnings).toEqual([])
    } finally {
      rootEl.remove()
    }
  })

  it("logs a warning and falls back to BrowserHost.mountEffect on malformed JSON, schema-skewed #state, or hydrateEffect defects", async () => {
    const rendered = await Effect.runPromise(
      HtmlServer.renderToHtml(App, Router.props(AppRoute), { budget: 0 }).pipe(
        Effect.provide(makeClientDomLayer("/library"))
      )
    )

    const cases: ReadonlyArray<{
      readonly label: string
      readonly rawStateText: string
      readonly forceHydrateDefect?: boolean | undefined
    }> = [
      {
        label: "malformed JSON",
        rawStateText: "{\"broken\": "
      },
      {
        label: "schema-skewed /App model",
        rawStateText: JSON.stringify({
          ...rendered.state,
          "/App": {
            model: { staleDeployFieldOnly: true },
            queries: {}
          }
        })
      },
      {
        label: "corrupted ~query table",
        rawStateText: JSON.stringify({
          ...rendered.state,
          "~query": "corrupted-non-iterable-query-cache"
        })
      },
      {
        label: "runtime hydrateEffect defect",
        rawStateText: HtmlServer.serializeState(rendered.state),
        forceHydrateDefect: true
      }
    ]

    for (const testCase of cases) {
      const rootEl = document.createElement("div")
      rootEl.id = "app"
      document.body.appendChild(rootEl)
      rootEl.innerHTML = "<div data-stale-ssr=\"1\">Stale SSR Fragment</div>"
      const warnings: Array<string> = []
      try {
        const mode = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const out = yield* mountOrHydrateClientRoot({
                component: App,
                props: Router.props(AppRoute),
                rootEl,
                rawStateText: testCase.rawStateText,
                modelSchema: AppModel,
                hasQueries: true,
                ...(testCase.forceHydrateDefect
                  ? {
                      hydrateImpl: () =>
                        Effect.die(new Error("Simulated HtmlHydrate.hydrateEffect DOM defect"))
                    }
                  : {}),
                onWarn: (message) => {
                  warnings.push(message)
                }
              })
              expect(rootEl.querySelector("[data-stale-ssr]"), testCase.label).toBeNull()
              expect(rootEl.textContent, testCase.label).toContain("Surface blueprints")
              return out
            })
          ).pipe(Effect.provide(makeClientDomLayer("/library")))
        )

        expect(mode, testCase.label).toBe("mounted")
        expect(warnings.length, testCase.label).toBe(1)
      } finally {
        rootEl.remove()
      }
    }
  })
})
