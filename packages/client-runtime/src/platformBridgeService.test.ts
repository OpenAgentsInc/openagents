import { createMemoryPlatformBridge, registerPlatformBridge } from "@openagentsinc/app-contracts"
import * as Effect from "effect/Effect"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import { describe, expect, it } from "vitest"
import {
  activeThreadIdAtom,
  highContrastAtom,
  projectsAtom,
  sidebarWidthAtom,
  threadsAtom
} from "./acpAtoms.ts"
import { createProject, createThread, DEFAULT_SIDEBAR_CUSTOMIZE_PREFS } from "./acpThreadState.ts"
import {
  GlobalPlatformBridgeLive,
  hydrateAcpAtomsEffect,
  loadSavedProjectsEffect,
  loadSavedThreadsEffect,
  makeMemoryPlatformBridgeLayer,
  makePlatformBridgeLayer,
  persistProjectsEffect,
  persistSidebarPrefsEffect,
  persistThreadsEffect,
  PlatformBridgeService
} from "./platformBridgeService.ts"

describe("PlatformBridgeService & Effect Layer DI", () => {
  it("persists and hydrates threads, projects, and sidebar prefs through an injected Layer", async () => {
    const bridge = createMemoryPlatformBridge("Test Studio")
    const layer = makePlatformBridgeLayer(bridge)
    const thread = createThread("/Users/dev/openagents", "psionic-code", "psionic-v1", "high")
    const project = createProject("/Users/dev/openagents", true)
    const registry = AtomRegistry.make()

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PlatformBridgeService
        expect(svc.deviceName()).toBe("Test Studio")

        yield* persistThreadsEffect([thread])
        yield* persistProjectsEffect([project])
        yield* persistSidebarPrefsEffect({
          width: 312,
          collapsed: false,
          customize: { ...DEFAULT_SIDEBAR_CUSTOMIZE_PREFS, groupBy: "status" },
          highContrast: true
        })

        const loadedThreads = yield* loadSavedThreadsEffect
        const loadedProjects = yield* loadSavedProjectsEffect(loadedThreads)
        expect(loadedThreads).toHaveLength(1)
        expect(loadedThreads[0]?.id).toBe(thread.id)
        expect(loadedProjects[0]?.pinned).toBe(true)

        yield* hydrateAcpAtomsEffect(registry)
      }).pipe(Effect.provide(layer))
    )

    expect(registry.get(threadsAtom)[0]?.id).toBe(thread.id)
    expect(registry.get(activeThreadIdAtom)).toBe(thread.id)
    expect(registry.get(projectsAtom)[0]?.cwd).toBe("/Users/dev/openagents")
    expect(registry.get(sidebarWidthAtom)).toBe(312)
    expect(registry.get(highContrastAtom)).toBe(true)
  })

  it("isolates state per makeMemoryPlatformBridgeLayer without global singletons", async () => {
    const nameA = await Effect.runPromise(
      Effect.gen(function* () {
        const b = yield* PlatformBridgeService
        b.setSecureItem("k", "val-a")
        return `${b.deviceName()}:${b.getSecureItem("k")}`
      }).pipe(Effect.provide(makeMemoryPlatformBridgeLayer("Peer A")))
    )
    const valB = await Effect.runPromise(
      Effect.gen(function* () {
        const b = yield* PlatformBridgeService
        return b.getSecureItem("k")
      }).pipe(Effect.provide(makeMemoryPlatformBridgeLayer("Peer B")))
    )

    expect(nameA).toBe("Peer A:val-a")
    expect(valB).toBeUndefined()
  })

  it("fails cleanly with PlatformBridgeUnavailableError when no global bridge is registered", async () => {
    registerPlatformBridge(null)
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const b = yield* PlatformBridgeService
        return b.deviceName()
      }).pipe(Effect.provide(GlobalPlatformBridgeLive))
    )
    expect(exit._tag).toBe("Failure")
  })
})
