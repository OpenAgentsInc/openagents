// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { TailnetInferenceSharingCard } from "../client/components/TailnetInferenceSharingCard.ts"
import { setDesktopBridgeTestAdapter } from "../client/services/DesktopBridge.ts"

const Host = Html.component({
  name: "TailnetSharingHost",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Noop: {} }),
  restore: false
}).make({
  init: () => ({}),
  update: { Noop: ($) => $.model },
  view: (h) => h.div.children(TailnetInferenceSharingCard(h, { key: "t", props: {} }))
})

const HOSTS = [
  {
    hostId: "h1",
    hostLabel: "studio",
    baseUrl: "http://100.1.1.1:1",
    online: true,
    state: "ready",
    backend: "cuda",
    gpuName: "RTX 4090",
    contextTokens: 262_144,
    rttMs: 4,
    tailnetIpv4: "100.1.1.1"
  },
  {
    hostId: "h2",
    hostLabel: "gpu-box",
    baseUrl: "http://100.1.1.2:1",
    online: true,
    state: "busy",
    backend: "cuda",
    gpuName: "RTX 5090",
    queueDepth: 2
  }
]

const settle = Effect.gen(function* () {
  yield* TestHost.settle
  yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)))
  yield* TestHost.settle
})

describe("Tailnet sharing settings (#14432)", () => {
  it.effect("shows one row per host and keeps every control wired through the Advanced fold", () =>
    Effect.gen(function* () {
      const calls: Array<string> = []
      setDesktopBridgeTestAdapter({
        invoke: async (method, params) => {
          calls.push(`${method}:${JSON.stringify(params)}`)
          return {
            routing: {
              shareInferenceOverTailnet: true,
              idleUnloadMin: 15,
              secretEgressPolicy: "scrub_secrets",
              failoverPolicy: "ask"
            },
            hosts: HOSTS,
            ok: true,
            revoked: "h2",
            hostLabel: "studio",
            rttMs: 4
          }
        },
        subscribe: () => () => undefined
      })
      try {
        const play = yield* HtmlPlay.make(Host, {})
        yield* settle

        // At rest: the switch and one flat row per host with a ring and one value.
        yield* play.expect(Locator.testId("tailnet-inference-sharing-card")).toExist()
        yield* play
          .expect(Locator.testId("settings-ts-host-gpu-box"))
          .toHaveText(/^gpu-box\s*Busy \(2 queued\)\s*Test$/)
        yield* play.expect(Locator.testId("settings-revoke-host-studio")).toBeAbsent()
        yield* play.expect(Locator.testId("tailnet-hosts-refresh-btn")).toBeAbsent()

        yield* play.click(Locator.testId("settings-qualify-host-studio"))
        yield* settle
        assert.ok(calls.some((c) => c.startsWith("splitRoutingQualifyHost")))

        // Technical controls live in the Advanced fold.
        yield* play.click(
          Locator.inside(
            Locator.testId("tailnet-sharing-advanced"),
            Locator.className("oa-advanced-trigger")
          )
        )
        yield* settle
        yield* play.click(Locator.testId("linux-gpu-setup-toggle"))
        yield* settle
        yield* play.expect(Locator.testId("linux-gpu-setup-drawer")).toExist()
        yield* play.click(Locator.testId("settings-revoke-host-gpu-box"))
        yield* settle
        assert.ok(calls.some((c) => c.startsWith("splitRoutingRevokeHost")))
        yield* play.click(Locator.testId("tailnet-hosts-refresh-btn"))
        yield* settle
        assert.ok(calls.some((c) => c === `splitRoutingListHosts:{"force":true}`))

        yield* play.click(Locator.testId("tailnet-share-toggle-btn"))
        yield* settle
        assert.ok(calls.some((c) => c.includes(`"shareInferenceOverTailnet":false`)))
      } finally {
        setDesktopBridgeTestAdapter(null)
      }
    }).pipe(Effect.provide(TestHost.layer())))
})
