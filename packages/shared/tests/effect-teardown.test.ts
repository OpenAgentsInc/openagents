import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Scope from "effect/Scope"
import * as Tracer from "effect/Tracer"
import { describe, expect, it } from "vitest"
import { LayerNode, Teardown, withoutParentSpan } from "../src/index.ts"

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const effectSrcDir = path.join(pkgRoot, "src", "effect")

class SlowResource extends Context.Service<SlowResource, { readonly id: string }>()(
  "test/TeardownSlowResource"
) {}

describe("Teardown & withoutParentSpan primitives (#14798)", () => {
  it("tracks pending finalizers oldest-first, computes elapsed durations, and settles idempotently", () => {
    const settleFirst = Teardown.track("layer alpha releasing", 1_000)
    const settleSecond = Teardown.track("layer beta releasing", 1_250)

    try {
      const snapshot = Teardown.pending(2_000).filter(
        (entry) => entry.label === "layer alpha releasing" || entry.label === "layer beta releasing"
      )
      expect(snapshot).toEqual([
        { label: "layer alpha releasing", ms: 1_000 },
        { label: "layer beta releasing", ms: 750 }
      ])

      const formatted = Teardown.formatPending("shutdown did not finish within 10s", snapshot)
      expect(formatted).toContain("shutdown did not finish within 10s; exiting. Still pending:")
      expect(formatted).toContain("1.0s  layer alpha releasing")
      expect(formatted).toContain("0.8s  layer beta releasing")

      settleFirst()
      settleFirst()

      const remaining = Teardown.pending(2_500).filter(
        (entry) => entry.label === "layer alpha releasing" || entry.label === "layer beta releasing"
      )
      expect(remaining).toEqual([{ label: "layer beta releasing", ms: 1_250 }])
    } finally {
      settleFirst()
      settleSecond()
    }
  })

  it("brackets LayerNode scope release in Teardown.pending() until finalizers complete", async () => {
    const enteredRelease = Effect.runSync(Latch.make())
    const allowFinishRelease = Effect.runSync(Deferred.make<void>())
    const expectedLabel = "layer test/TeardownSlowResource releasing"

    const node = LayerNode.make({
      service: SlowResource,
      layer: Layer.effect(
        SlowResource,
        Effect.acquireRelease(Effect.succeed(SlowResource.of({ id: "live" })), () =>
          Effect.gen(function* () {
            yield* Latch.open(enteredRelease)
            yield* Deferred.await(allowFinishRelease)
          })
        )
      ),
      deps: []
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const ctx = yield* Layer.buildWithScope(LayerNode.compile(node), scope)
        expect(Context.get(ctx, SlowResource).id).toBe("live")
        expect(Teardown.pending().some((item) => item.label === expectedLabel)).toBe(false)

        const closeFiber = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild)
        yield* Latch.await(enteredRelease)
        expect(Teardown.pending().some((item) => item.label === expectedLabel)).toBe(true)

        yield* Deferred.succeed(allowFinishRelease, undefined)
        yield* Fiber.join(closeFiber)
        expect(Teardown.pending().some((item) => item.label === expectedLabel)).toBe(false)
      })
    )
  })

  it("clears Tracer.ParentSpan via withoutParentSpan so background fibers start fresh root spans", async () => {
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const inherited = yield* Effect.serviceOption(Tracer.ParentSpan)
        const isolated = yield* withoutParentSpan(Effect.serviceOption(Tracer.ParentSpan))
        const childSpanParent = yield* withoutParentSpan(
          Effect.gen(function* () {
            const span = yield* Effect.currentSpan.pipe(Effect.option)
            const isSpan = Predicate.isTagged("Span")
            return Option.flatMap(span, (s) => (isSpan(s) ? s.parent : Option.none()))
          }).pipe(Effect.withSpan("background-worker-turn"))
        )
        return {
          inheritedIsSome: Option.isSome(inherited),
          isolatedIsNone: Option.isNone(isolated),
          childSpanHasNoParent: Option.isNone(childSpanParent)
        }
      }).pipe(Effect.withSpan("cli-startup-root"))
    )

    expect(observed).toEqual({
      inheritedIsSome: true,
      isolatedIsNone: true,
      childSpanHasNoParent: true
    })
  })

  it("enforces MIT attribution and zero forbidden cloud/OTLP/Bun strings across packages/shared/src/effect", () => {
    const files = fs
      .readdirSync(effectSrcDir)
      .filter((name) => name.endsWith(".ts"))
      .sort()
    expect(files).toEqual(["flock.ts", "index.ts", "layerNode.ts", "teardown.ts", "tracing.ts"])

    const forbidden = [
      ["OTEL", "EXPORTER", "OTLP"].join("_"),
      ["opencode", "ai"].join("."),
      ["Bun", "."].join("")
    ]

    for (const file of files) {
      const content = fs.readFileSync(path.join(effectSrcDir, file), "utf8")
      expect(content, `${file} must include MIT license attribution`).toContain("MIT License")
      for (const token of forbidden) {
        expect(content, `${file} must not contain ${token}`).not.toContain(token)
      }
    }
  })

  propTest(
    "Teardown.track/pending preserves FIFO order, exact elapsed ms, and idempotent settlement",
    property(
      gen.array(
        gen.record({
          kind: gen.constantFrom("track" as const, "settle" as const),
          slot: gen.int({ min: 0, max: 5 }),
          deltaMs: gen.int({ min: 1, max: 50 })
        }),
        { minLength: 1, maxLength: 25 }
      ),
      (steps) => {
        const prefix = "pbt-teardown-"
        const active = new Map<
          number,
          { readonly settle: () => void; readonly since: number; readonly order: number }
        >()
        const settlesBySlot = new Map<number, () => void>()
        let clock = 10_000
        let seq = 0

        try {
          for (const step of steps) {
            clock += step.deltaMs
            if (step.kind === "track" && !active.has(step.slot)) {
              const label = `${prefix}${step.slot}`
              const settle = Teardown.track(label, clock)
              active.set(step.slot, { settle, since: clock, order: seq++ })
              settlesBySlot.set(step.slot, settle)
            } else if (step.kind === "settle") {
              const settle = settlesBySlot.get(step.slot)
              if (settle) {
                settle()
                settle()
              }
              active.delete(step.slot)
            }
          }

          const actual = Teardown.pending(clock).filter((e) => e.label.startsWith(prefix))
          const expected = [...active.entries()]
            .sort((a, b) => a[1].order - b[1].order)
            .map(([slot, meta]) => ({
              label: `${prefix}${slot}`,
              ms: clock - meta.since
            }))

          expect(actual).toEqual(expected)
        } finally {
          for (const meta of active.values()) {
            meta.settle()
          }
        }
      }
    )
  )
})
