import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as LayerMap from "effect/LayerMap"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import { LayerNode, makeGlobalNode, makeLocationNode } from "../src/index.ts"

class Value extends Context.Service<Value, { readonly value: string }>()("test/LayerNodeValue") {}
class Greeting extends Context.Service<Greeting, { readonly value: string }>()(
  "test/LayerNodeGreeting"
) {}
class Actions extends Context.Service<
  Actions,
  {
    readonly label: string
    readonly run: (name: string) => Effect.Effect<string>
    readonly unused: () => Effect.Effect<void>
  }
>()("test/LayerNodeActions") {}
const FnService = Context.Service<{
  readonly ping: () => Effect.Effect<string>
  readonly pong: () => Effect.Effect<string>
}>("test/LayerNodeFnService")
class Left extends Context.Service<Left, { readonly value: string }>()("test/LayerNodeLeft") {}
class Right extends Context.Service<Right, { readonly value: string }>()("test/LayerNodeRight") {}
class Support extends Context.Service<Support, { readonly ready: boolean }>()(
  "test/LayerNodeSupport"
) {}
class Locations extends Context.Service<
  Locations,
  LayerMap.LayerMap<string, Value | Right, "failed location">
>()("test/LayerNodeLocations") {}

class LayerError {
  readonly _tag = "LayerError"
}
class OtherError {
  readonly _tag = "OtherError"
}

// Compile-time type contract verification (never executed at runtime).
const verifyTypeContracts = (tag: LayerNode.Tag<"app"> | LayerNode.Tag<"other">, flag: boolean) => {
  const tags = LayerNode.tags({ app: [] })
  const make = tags.make("app")
  const aLayer = Layer.succeed(Actions, {
    label: "a",
    run: (n) => Effect.succeed(n),
    unused: () => Effect.void
  })
  const vLayer = Layer.succeed(Value, Value.of({ value: "v" }))
  const gLayer = Layer.effect(Greeting, Effect.as(Value, Greeting.of({ value: "g" })))

  const v = make({ service: Value, layer: vLayer, deps: [] })
  const g = make({ service: Greeting, layer: gLayer, deps: [v] })
  const vg = make({
    name: "v-and-g",
    layer: Layer.mergeAll(vLayer, Layer.succeed(Greeting, { value: "g" })),
    deps: []
  })
  const failing = make({
    service: Value,
    layer: Layer.effect(Value, Effect.fail(new LayerError())),
    deps: []
  })
  const dependent = make({ service: Greeting, layer: gLayer, deps: [failing] })
  const unboundV = LayerNode.unbound(Value, tags.values.app)

  // @ts-expect-error A node must have a service or name
  make({ layer: vLayer, deps: [] })
  // @ts-expect-error Service and name are mutually exclusive
  make({ service: Value, name: "v", layer: vLayer, deps: [] })
  // @ts-expect-error Greeting requires Value
  make({ service: Greeting, layer: gLayer, deps: [] })

  LayerNode.compile(g) satisfies Layer.Layer<Greeting, never, never>
  LayerNode.compile(dependent) satisfies Layer.Layer<Greeting, LayerError, never>
  // @ts-expect-error Value is a private dependency, not a root output
  LayerNode.compile(g) satisfies Layer.Layer<Value | Greeting>
  // @ts-expect-error Replacement cannot introduce a new error
  v.replace(Layer.effect(Value, Effect.fail(new OtherError())))
  // @ts-expect-error Raw layers with inputs are not closed
  g.replace(gLayer)
  // @ts-expect-error Multi-service nodes cannot be mocked as a single service
  vg.mock({})

  const actionsNode = make({ service: Actions, layer: aLayer, deps: [] })
  actionsNode.mock({ label: "mock" })
  unboundV.mock({ value: "mock" })
  // @ts-expect-error Mock implementation must match service shape
  actionsNode.mock({ run: () => Effect.succeed(123) })

  const globalScopedV = makeGlobalNode({ service: Value, layer: vLayer, deps: [] })
  const locationScopedV = makeLocationNode({ service: Value, layer: vLayer, deps: [] })
  makeGlobalNode({ service: Greeting, layer: gLayer, deps: [globalScopedV] })
  makeLocationNode({ service: Greeting, layer: gLayer, deps: [globalScopedV] })
  makeLocationNode({ service: Greeting, layer: gLayer, deps: [locationScopedV] })
  // @ts-expect-error Global nodes cannot depend on location nodes
  makeGlobalNode({ service: Greeting, layer: gLayer, deps: [locationScopedV] })
  // @ts-expect-error Replacement targets must keep source tag
  globalScopedV.replace(locationScopedV)

  const unionTag = LayerNode.unbound(Value, tag)
  // @ts-expect-error Tag narrowing cannot forget a possible tag
  const narrowed: LayerNode.Node<Value, never, typeof tags.values.app> = unionTag
  void [flag, narrowed]
}

const tags = LayerNode.tags({ app: [] })
const make = tags.make("app")
const valueLayer = Layer.succeed(Value, Value.of({ value: "production" }))
const greetingLayer = Layer.effect(
  Greeting,
  Effect.map(Value, (v) => Greeting.of({ value: `hello ${v.value}` }))
)
const valueNode = make({ service: Value, layer: valueLayer, deps: [] })
const greetingNode = make({ service: Greeting, layer: greetingLayer, deps: [valueNode] })

describe("LayerNode scoped two-tier DI graph (#14798)", () => {
  it("preserves compile-time contract checks", () => {
    expect(typeof verifyTypeContracts).toBe("function")
  })

  it("builds untagged and tagged graphs while hiding transitive dependencies", async () => {
    const context = await Effect.runPromise(
      Effect.scoped(Layer.build(LayerNode.compile(LayerNode.group([greetingNode]))))
    )
    expect(Context.get(context, Greeting).value).toBe("hello production")
    expect(Option.isNone(Context.getOption(context, Value))).toBe(true)

    const untaggedValue = LayerNode.make({ service: Value, layer: valueLayer, deps: [] })
    const untaggedGreeting = LayerNode.make({
      service: Greeting,
      layer: greetingLayer,
      deps: [untaggedValue]
    })
    const res = await Effect.runPromise(
      Greeting.pipe(Effect.provide(LayerNode.compile(untaggedGreeting)))
    )
    expect(res.value).toBe("hello production")
  })

  it("mocks single-service and unbound nodes with partial implementations", async () => {
    const actions = make({
      service: Actions,
      layer: Layer.succeed(Actions, {
        label: "prod",
        run: (name) => Effect.succeed(`prod:${name}`),
        unused: () => Effect.void
      }),
      deps: []
    })
    const fnNode = LayerNode.unbound(FnService, tags.values.app)
    const layer = LayerNode.compile(LayerNode.group([actions, fnNode]), {
      replacements: [
        actions.mock({ label: "test", run: (name) => Effect.succeed(`mock:${name}`) }),
        fnNode.mock({ ping: () => Effect.succeed("pong") })
      ]
    })

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* Actions
        const fn = yield* FnService
        const unimplemented = yield* Effect.exit(svc.unused())
        return {
          label: svc.label,
          ran: yield* svc.run("ok"),
          ping: yield* fn.ping(),
          unimplementedFailed: Exit.isFailure(unimplemented)
        }
      }).pipe(Effect.provide(layer))
    )

    expect(result).toEqual({
      label: "test",
      ran: "mock:ok",
      ping: "pong",
      unimplementedFailed: true
    })
  })

  it("replaces exact declarations, prunes old dependencies, and supports mapLayer decoration", async () => {
    const acquired: Array<string> = []
    const expensiveDep = make({
      service: Value,
      layer: Layer.effect(
        Value,
        Effect.sync(() => {
          acquired.push("expensive-dep")
          return Value.of({ value: "expensive" })
        })
      ),
      deps: []
    })
    const sibling = make({ service: Value, layer: valueLayer, deps: [] })
    const left = make({
      service: Left,
      layer: Layer.effect(
        Left,
        Effect.map(Value, (item) => Left.of({ value: item.value }))
      ),
      deps: [expensiveDep]
    }).mapLayer((l) =>
      l.pipe(
        Layer.tap((ctx) =>
          Effect.sync(() => {
            acquired.push(`left:${Context.get(ctx, Left).value}`)
          })
        )
      )
    )
    const right = make({
      service: Right,
      layer: Layer.effect(
        Right,
        Effect.map(Value, (item) => Right.of({ value: item.value }))
      ),
      deps: [sibling]
    })

    const ctx = await Effect.runPromise(
      Effect.scoped(
        Layer.build(
          LayerNode.compile(LayerNode.group([left, right]), {
            replacements: [expensiveDep.replace(Layer.succeed(Value, { value: "overridden" }))]
          })
        )
      )
    )

    expect(Context.get(ctx, Left).value).toBe("overridden")
    expect(Context.get(ctx, Right).value).toBe("production")
    expect(acquired).toEqual(["left:overridden"])
  })

  it("rejects unbound nodes, dependency/replacement cycles, and conflicting layer reuse", () => {
    const unbound = LayerNode.unbound(Value, tags.values.app)
    const rootWithUnbound = make({ service: Greeting, layer: greetingLayer, deps: [unbound] })
    expect(() => LayerNode.compile(rootWithUnbound)).toThrow(
      "Unbound layer node: test/LayerNodeValue"
    )

    const other = make({ service: Value, layer: valueLayer, deps: [] })
    expect(() =>
      LayerNode.compile(greetingNode, {
        replacements: [valueNode.replace(other), other.replace(valueNode)]
      })
    ).toThrow("Cycle detected in layer graph")

    const cyclicDep = make({
      service: Value,
      layer: Layer.effect(
        Value,
        Effect.map(Greeting, (g) => Value.of({ value: g.value }))
      ),
      deps: [greetingNode]
    })
    expect(() =>
      LayerNode.compile(greetingNode, {
        replacements: [valueNode.replace(cyclicDep)]
      })
    ).toThrow("Cycle detected in layer graph")

    const distinctOther = make({
      service: Value,
      layer: Layer.succeed(Value, { value: "other" }),
      deps: []
    })
    const conflictingSibling = make({
      service: Greeting,
      layer: greetingLayer,
      deps: [distinctOther]
    })
    expect(() => LayerNode.compile(LayerNode.group([greetingNode, conflictingSibling]))).toThrow(
      "wired to different dependencies"
    )
  })

  it("starts node dependencies concurrently and group roots sequentially without sleeps", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const valStarted = yield* Deferred.make<void>()
          const greetStarted = yield* Deferred.make<void>()
          const firstStarted = yield* Deferred.make<void>()
          const releaseFirst = yield* Deferred.make<void>()
          const events: Array<string> = []

          const depA = make({
            service: Value,
            layer: Layer.effect(
              Value,
              Effect.gen(function* () {
                yield* Deferred.succeed(valStarted, undefined)
                yield* Deferred.await(greetStarted)
                return Value.of({ value: "a" })
              })
            ),
            deps: []
          })
          const depB = make({
            service: Greeting,
            layer: Layer.effect(
              Greeting,
              Effect.gen(function* () {
                yield* Deferred.succeed(greetStarted, undefined)
                yield* Deferred.await(valStarted)
                return Greeting.of({ value: "b" })
              })
            ),
            deps: []
          })
          const first = make({
            service: Left,
            layer: Layer.effect(
              Left,
              Effect.gen(function* () {
                yield* Value
                yield* Greeting
                events.push("first started")
                yield* Deferred.succeed(firstStarted, undefined)
                yield* Deferred.await(releaseFirst)
                events.push("first finished")
                return Left.of({ value: "first" })
              })
            ),
            deps: [depA, depB]
          })
          const second = make({
            service: Right,
            layer: Layer.effect(
              Right,
              Effect.sync(() => {
                events.push("second started")
                return Right.of({ value: "second" })
              })
            ),
            deps: []
          })

          const buildFiber = yield* Layer.build(
            LayerNode.compile(LayerNode.group([LayerNode.group([first]), second]))
          ).pipe(Effect.forkChild)

          yield* Deferred.await(firstStarted)
          expect(events).toEqual(["first started"])
          yield* Deferred.succeed(releaseFirst, undefined)
          const ctx = yield* Fiber.join(buildFiber)
          expect(events).toEqual(["first started", "first finished", "second started"])
          expect(Context.get(ctx, Left).value).toBe("first")
          expect(Context.get(ctx, Right).value).toBe("second")
        })
      )
    )
  })

  it("shares global subgraphs across LayerMap lookups while isolating per-location resources", async () => {
    const acquired = { global: 0, local: 0, support: 0 }
    const released: Array<string> = []

    await Effect.runPromise(
      Effect.gen(function* () {
        const memoMap = yield* Layer.makeMemoMap
        const support = LayerNode.make({
          service: Support,
          layer: Layer.effect(
            Support,
            Effect.acquireRelease(
              Effect.sync(() => {
                acquired.support += 1
                return Support.of({ ready: true })
              }),
              () =>
                Effect.sync(() => {
                  released.push("support")
                })
            )
          ),
          deps: []
        })
        const globalVal = makeGlobalNode({
          service: Value,
          layer: Layer.effect(
            Value,
            Effect.andThen(
              Support,
              Effect.acquireRelease(
                Effect.sync(() => Value.of({ value: `global-${++acquired.global}` })),
                (v) =>
                  Effect.sync(() => {
                    released.push(v.value)
                  })
              )
            )
          ),
          deps: [support]
        })
        const localGreet = makeLocationNode({
          service: Greeting,
          layer: Layer.effect(
            Greeting,
            Effect.gen(function* () {
              yield* Value
              return yield* Effect.acquireRelease(
                Effect.sync(() => Greeting.of({ value: `local-${++acquired.local}` })),
                (g) =>
                  Effect.sync(() => {
                    released.push(g.value)
                  })
              )
            })
          ),
          deps: [LayerNode.group([globalVal])]
        })
        const root = makeLocationNode({
          service: Right,
          layer: Layer.effect(
            Right,
            Effect.gen(function* () {
              const g = yield* Greeting
              if (g.value === "local-2") return yield* Effect.fail("failed location" as const)
              return Right.of(g)
            })
          ),
          deps: [localGreet]
        })
        const compiled = LayerNode.compile(LayerNode.group([globalVal, root]), {
          shared: LayerNode.appTags.values.global
        })
        const locations = makeLocationNode({
          service: Locations,
          layer: Layer.effect(
            Locations,
            LayerMap.make((_: string) => compiled, { idleTimeToLive: Duration.infinity })
          ),
          deps: []
        })
        const scope = yield* Effect.scope
        const ctx = yield* Layer.buildWithMemoMap(
          LayerNode.compile(LayerNode.group([locations, globalVal]), {
            shared: LayerNode.appTags.values.global
          }),
          memoMap,
          scope
        )
        const map = Context.get(ctx, Locations)
        const first = yield* map.contextEffect("ws-1").pipe(Effect.scoped)
        expect(Context.get(first, Right).value).toBe("local-1")

        expect(yield* map.contextEffect("ws-fail").pipe(Effect.scoped, Effect.flip)).toBe(
          "failed location"
        )
        expect(released).toEqual(["local-2"])

        const second = yield* map.contextEffect("ws-2").pipe(Effect.scoped)
        expect(Context.get(second, Value)).toBe(Context.get(first, Value))
        expect(Context.get(second, Right)).not.toBe(Context.get(first, Right))

        yield* map.invalidate("ws-1")
        expect(released).toEqual(["local-2", "local-1"])
        expect(acquired).toEqual({ global: 1, local: 3, support: 1 })
      }).pipe(Effect.scoped)
    )

    expect([...released].sort((a, b) => a.localeCompare(b))).toEqual([
      "global-1",
      "local-1",
      "local-2",
      "local-3",
      "support"
    ])
  })

  it("compileChild borrows host global services without re-acquiring or releasing them on child close", async () => {
    const acquired = { global: 0, local: 0 }
    const released: Array<string> = []
    const sharedTag = LayerNode.appTags.values.global

    const hostVal = makeGlobalNode({
      service: Value,
      layer: Layer.effect(
        Value,
        Effect.acquireRelease(
          Effect.sync(() => Value.of({ value: `host-${++acquired.global}` })),
          (v) =>
            Effect.sync(() => {
              released.push(v.value)
            })
        )
      ),
      deps: []
    })

    const childLocal = makeLocationNode({
      service: Greeting,
      layer: Layer.effect(
        Greeting,
        Effect.gen(function* () {
          const v = yield* Value
          return yield* Effect.acquireRelease(
            Effect.sync(() => Greeting.of({ value: `child-${++acquired.local}@${v.value}` })),
            (g) =>
              Effect.sync(() => {
                released.push(g.value)
              })
          )
        })
      ),
      deps: [hostVal]
    })

    expect(LayerNode.tagged(childLocal, sharedTag).map((n) => n.name)).toEqual([
      "test/LayerNodeValue"
    ])

    expect(() =>
      LayerNode.compileChild(childLocal, {
        host: { tag: sharedTag, context: Context.empty() }
      })
    ).toThrow("Host context is missing test/LayerNodeValue")

    expect(() =>
      LayerNode.compileChild(childLocal, {
        host: { tag: sharedTag, context: Context.empty() },
        replacements: [hostVal.replace(Layer.succeed(Value, Value.of({ value: "illegal" })))]
      })
    ).toThrow("Cannot replace test/LayerNodeValue in a child graph")

    await Effect.runPromise(
      Effect.gen(function* () {
        const hostScope = yield* Scope.make()
        const hostContext = yield* Layer.buildWithScope(
          LayerNode.compile(LayerNode.group([hostVal])),
          hostScope
        )
        expect(acquired).toEqual({ global: 1, local: 0 })

        const childLayer = LayerNode.compileChild(LayerNode.group([childLocal, hostVal]), {
          host: { tag: sharedTag, context: hostContext }
        })

        const firstOut = yield* Effect.scoped(
          Effect.gen(function* () {
            const c1 = yield* Layer.build(childLayer)
            expect(Context.get(c1, Value)).toBe(Context.get(hostContext, Value))
            return Context.get(c1, Greeting).value
          })
        )
        expect(firstOut).toBe("child-1@host-1")
        // Closing child 1 released only child-1, never host-1!
        expect(released).toEqual(["child-1@host-1"])

        const secondOut = yield* Effect.scoped(
          Effect.gen(function* () {
            const c2 = yield* Layer.build(childLayer)
            return Context.get(c2, Greeting).value
          })
        )
        expect(secondOut).toBe("child-2@host-1")
        expect(acquired).toEqual({ global: 1, local: 2 })
        expect(released).toEqual(["child-1@host-1", "child-2@host-1"])

        yield* Scope.close(hostScope, Exit.void)
        expect(released).toEqual(["child-1@host-1", "child-2@host-1", "host-1"])
      })
    )
  })

  propTest(
    "compile + compileChild never acquires global nodes more than once or releases globals during child teardown",
    property(
      gen.int({ min: 1, max: 4 }),
      gen.bool(),
      gen.bool(),
      async (childCount, overrideGlobal, overrideLocal) => {
        let globalAcquires = 0
        let globalReleases = 0
        let localAcquires = 0
        let localReleases = 0

        const gNode = makeGlobalNode({
          service: Value,
          layer: Layer.effect(
            Value,
            Effect.acquireRelease(
              Effect.sync(() => {
                globalAcquires += 1
                return Value.of({ value: "live-global" })
              }),
              () =>
                Effect.sync(() => {
                  globalReleases += 1
                })
            )
          ),
          deps: []
        })

        const lNode = makeLocationNode({
          service: Greeting,
          layer: Layer.effect(
            Greeting,
            Effect.gen(function* () {
              const v = yield* Value
              return yield* Effect.acquireRelease(
                Effect.sync(() => {
                  localAcquires += 1
                  return Greeting.of({ value: `live-local:${v.value}` })
                }),
                () =>
                  Effect.sync(() => {
                    localReleases += 1
                  })
              )
            })
          ),
          deps: [gNode]
        })

        const hostReplacements: LayerNode.Replacements = overrideGlobal
          ? [gNode.replace(Layer.succeed(Value, Value.of({ value: "replaced-global" })))]
          : []
        const childReplacements: LayerNode.Replacements = overrideLocal
          ? [lNode.replace(Layer.succeed(Greeting, Greeting.of({ value: "replaced-local" })))]
          : []

        await Effect.runPromise(
          Effect.gen(function* () {
            const hostScope = yield* Scope.make()
            const hostRoots = LayerNode.tagged(
              lNode,
              LayerNode.appTags.values.global,
              hostReplacements
            )
            const hostContext = yield* Layer.buildWithScope(
              LayerNode.compile(LayerNode.group(hostRoots), { replacements: hostReplacements }),
              hostScope
            )

            const childLayer = LayerNode.compileChild(lNode, {
              host: {
                tag: LayerNode.appTags.values.global,
                context: hostContext,
                replacements: hostReplacements
              },
              replacements: childReplacements
            })

            for (let i = 0; i < childCount; i += 1) {
              const greeting = yield* Greeting.pipe(Effect.provide(childLayer))
              expect(greeting.value).toBe(
                overrideLocal
                  ? "replaced-local"
                  : `live-local:${overrideGlobal ? "replaced-global" : "live-global"}`
              )
              expect(globalReleases).toBe(0)
            }

            expect(globalAcquires).toBe(overrideGlobal ? 0 : 1)
            expect(localAcquires).toBe(overrideLocal ? 0 : childCount)
            expect(localReleases).toBe(overrideLocal ? 0 : childCount)

            yield* Scope.close(hostScope, Exit.void)
            expect(globalReleases).toBe(overrideGlobal ? 0 : 1)
          })
        )
      }
    )
  )
})
