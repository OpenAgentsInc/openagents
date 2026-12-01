/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Exit, Fiber, Layer, Queue, Scope, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  BloomShedMonitor,
  Box,
  Camera,
  CameraRig,
  GpuBackend,
  NativeHeadlessGpuLayer,
  PickService,
  ReplayController,
  Scene,
  TelemetryRingBuffer,
  World,
  attachCameraControls,
  bindStreamToWorld,
  cartesianToSpherical,
  computeAdaptiveFrameIntervalMs,
  computeEffectiveDpr,
  createCameraRig,
  createPickService,
  createReplayController,
  intersectRayAabb,
  mat4Invert,
  raycastAllWorldEntities,
  raycastWorldEntities,
  screenPointToRay,
  sphericalToCartesian,
  startRenderLoop,
  stepAndRender,
  stepCameraRig,
  stepSpringScalar,
  wrapAngleDelta,
  type CameraBookmark,
  type DomEventTargetLike,
  type FrameTimings,
  type GpuBackendService,
  type PickEvent
} from "./index.ts"

class MockEventTarget implements DomEventTargetLike {
  readonly listeners = new Map<string, Set<(event: any) => void>>()
  readonly clientWidth = 800
  readonly clientHeight = 600

  addEventListener(type: string, listener: (event: any) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: (event: any) => void): void {
    const set = this.listeners.get(type)
    if (set) {
      set.delete(listener)
      if (set.size === 0) this.listeners.delete(type)
    }
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type)
    if (!set) return
    for (const fn of Array.from(set)) {
      fn(event)
    }
  }

  totalListenerCount(): number {
    let sum = 0
    for (const set of this.listeners.values()) sum += set.size
    return sum
  }
}

describe("CameraRig & Critically-Damped Spring Controller", () => {
  const bookmarks: ReadonlyArray<CameraBookmark> = [
    { id: "overview", label: "OVERVIEW", theta: 0.4, phi: 1.0, radius: 18, target: [0, 1, 0], fovYDegrees: 46 },
    { id: "pylons", label: "PYLONS", theta: -0.8, phi: 1.15, radius: 9, target: [-5, 1.2, -1], fovYDegrees: 42 },
    { id: "tensor", label: "TENSOR", theta: 1.4, phi: 0.9, radius: 11, target: [6, 0.8, -2], fovYDegrees: 44 },
    { id: "pipe", label: "PIPE", theta: 0.0, phi: 1.2, radius: 12, target: [0, 1.0, 2], fovYDegrees: 48 },
    { id: "hud", label: "HUD", theta: 0.0, phi: 1.1, radius: 13, target: [0, 1.4, 0], fovYDegrees: 40 }
  ]

  it("converges identically across 30 / 60 / 120 / 144 Hz with zero frame-rate jitter or overshoot", () => {
    const rates = [30, 60, 120, 144] as const
    const samplesAtHalfSec: Array<{ theta: number; phi: number; radius: number; tx: number }> = []
    const samplesAtEnd: Array<{ theta: number; phi: number; radius: number; tx: number }> = []

    for (const hz of rates) {
      const rig = createCameraRig({ bookmarks, stiffness: 144 })
      rig.flyTo("tensor")
      const dt = 1 / hz
      // 0.5s is an exact integer number of frames at 30 (15), 60 (30), 120 (60), and 144 (72) Hz
      const halfSteps = Math.round(0.5 * hz)
      for (let i = 0; i < halfSteps; i++) {
        const st = stepCameraRig(rig, dt)
        // Critically-damped spring from 0.4 -> 1.4 never overshoots past target
        expect(st.theta).toBeLessThanOrEqual(1.4001)
      }
      const mid = rig.getState()
      samplesAtHalfSec.push({
        theta: mid.theta,
        phi: mid.phi,
        radius: mid.radius,
        tx: mid.target[0]
      })

      const restSteps = Math.round(1.5 * hz)
      for (let i = 0; i < restSteps; i++) {
        stepCameraRig(rig, dt)
      }
      const end = rig.getState()
      expect(end.isSettled).toBe(true)
      samplesAtEnd.push({
        theta: end.theta,
        phi: end.phi,
        radius: end.radius,
        tx: end.target[0]
      })
    }

    // Compare 30 Hz, 60 Hz, 120 Hz, 144 Hz trajectories at t = 0.3s
    const refMid = samplesAtHalfSec[0]!
    for (const s of samplesAtHalfSec) {
      expect(Math.abs(s.theta - refMid.theta)).toBeLessThan(1e-4)
      expect(Math.abs(s.phi - refMid.phi)).toBeLessThan(1e-4)
      expect(Math.abs(s.radius - refMid.radius)).toBeLessThan(1e-3)
      expect(Math.abs(s.tx - refMid.tx)).toBeLessThan(1e-3)
    }

    // All rates converge cleanly to exact bookmark target
    for (const s of samplesAtEnd) {
      expect(Math.abs(s.theta - 1.4)).toBeLessThan(1e-4)
      expect(Math.abs(s.phi - 0.9)).toBeLessThan(1e-4)
      expect(Math.abs(s.radius - 11)).toBeLessThan(1e-3)
      expect(Math.abs(s.tx - 6)).toBeLessThan(1e-3)
    }
  })

  it("wraps shortest angular path and supports spherical/cartesian round-trip", () => {
    expect(wrapAngleDelta(Math.PI * 1.9)).toBeCloseTo(-Math.PI * 0.1, 5)
    expect(wrapAngleDelta(-Math.PI * 1.9)).toBeCloseTo(Math.PI * 0.1, 5)

    const target: readonly [number, number, number] = [2, 1.5, -3]
    const eye = sphericalToCartesian(0.75, 1.05, 12.5, target)
    const back = cartesianToSpherical(eye, target)
    expect(back.theta).toBeCloseTo(0.75, 5)
    expect(back.phi).toBeCloseTo(1.05, 5)
    expect(back.radius).toBeCloseTo(12.5, 5)

    // Verify exact closed-form spring in underdamped & overdamped regimes too
    const under = stepSpringScalar(0, 0, 10, 0.2, 100, 4)
    expect(under.value).toBeGreaterThan(0)
    const over = stepSpringScalar(0, 0, 10, 0.2, 100, 40)
    expect(over.value).toBeGreaterThan(0)
    expect(over.value).toBeLessThan(10)
  })

  it("honors prefersReducedMotion with instant snaps and disabled idle orbit", () => {
    const rig = createCameraRig({
      bookmarks,
      prefersReducedMotion: true,
      idleOrbitRadPerSec: 0.5
    })
    const before = rig.getState()
    stepCameraRig(rig, 1.0)
    // Idle orbit disabled when prefersReducedMotion is true
    expect(rig.getState().theta).toBeCloseTo(before.theta, 6)

    rig.flyTo("pylons")
    // Snaps instantaneously without needing spring steps
    const after = rig.getState()
    expect(after.theta).toBeCloseTo(-0.8, 5)
    expect(after.phi).toBeCloseTo(1.15, 5)
    expect(after.radius).toBeCloseTo(9, 5)
    expect(after.target).toEqual([-5, 1.2, -1])
    expect(after.fovYDegrees).toBeCloseTo(42, 5)
    expect(after.isSettled).toBe(true)
  })

  it("writes camera position & target directly into World.updateCamera via stepCameraRig", async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const world = yield* World
        const rig = yield* CameraRig
        const cam = yield* Camera({ position: [0, 5, 10], target: [0, 0, 0], fovYDegrees: 50 })
        rig.bindCamera(world, cam.id)
        rig.flyTo("pylons", { instant: true })
        const st = stepCameraRig(rig, 1 / 60)
        const snap = yield* world.stepFrame(1 / 60, 16 / 9)
        return { st, snap }
      })
    ).pipe(Effect.provide(Layer.mergeAll(World.layer(), CameraRig.layer({ bookmarks }))))

    const { st, snap } = await Effect.runPromise(program)
    expect(snap.cameraEye[0]).toBeCloseTo(st.eye[0], 4)
    expect(snap.cameraEye[1]).toBeCloseTo(st.eye[1], 4)
    expect(snap.cameraEye[2]).toBeCloseTo(st.eye[2], 4)
    expect(snap.cameraTarget).toEqual([-5, 1.2, -1])
  })

  it("attaches DOM pointer/keyboard controls, guards editable inputs, and removes all listeners on Scope close", async () => {
    const canvas = new MockEventTarget()
    const kb = new MockEventTarget()
    const rig = createCameraRig({ bookmarks, prefersReducedMotion: true })

    let freezeToggles = 0
    let accentToggles = 0
    let resetCalls = 0
    const scrubDeltas: Array<number> = []
    const selectedBookmarks: Array<string> = []

    const scope = Effect.runSync(Scope.make())
    await Effect.runPromise(
      attachCameraControls(canvas, rig, {
        keyboardTarget: kb,
        onBookmarkSelect: (bm) => selectedBookmarks.push(bm.id),
        onReset: () => {
          resetCalls += 1
        },
        onToggleFreeze: () => {
          freezeToggles += 1
        },
        onToggleAccent: () => {
          accentToggles += 1
        },
        onScrubDelta: (d) => scrubDeltas.push(d)
      }).pipe(Effect.provideService(Scope.Scope, scope))
    )

    expect(canvas.totalListenerCount()).toBeGreaterThan(0)
    expect(kb.totalListenerCount()).toBe(1)

    // Left-drag orbit
    const initTheta = rig.getState().theta
    canvas.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    canvas.dispatch("pointermove", { pointerId: 1, clientX: 460, clientY: 280 })
    canvas.dispatch("pointerup", { pointerId: 1, clientX: 460, clientY: 280 })
    expect(rig.getState().theta).not.toBeCloseTo(initTheta, 3)

    // Shift-drag pan shifts target
    const beforePanTarget = rig.getState().target
    canvas.dispatch("pointerdown", { button: 0, shiftKey: true, pointerId: 2, clientX: 400, clientY: 300 })
    canvas.dispatch("pointermove", { shiftKey: true, pointerId: 2, clientX: 450, clientY: 300 })
    canvas.dispatch("pointerup", { pointerId: 2, clientX: 450, clientY: 300 })
    expect(rig.getState().target[0]).not.toBeCloseTo(beforePanTarget[0], 3)

    // Wheel zoom
    const beforeZoom = rig.getState().radius
    canvas.dispatch("wheel", { deltaY: -120, clientX: 420, clientY: 290, preventDefault: () => {} })
    expect(rig.getState().radius).toBeLessThan(beforeZoom)

    // Keys 1-5, M, Space, ArrowLeft/Right, R
    kb.dispatch("keydown", { key: "2", preventDefault: () => {} })
    kb.dispatch("keydown", { key: "3", preventDefault: () => {} })
    kb.dispatch("keydown", { key: "m", preventDefault: () => {} })
    kb.dispatch("keydown", { key: " ", code: "Space", preventDefault: () => {} })
    kb.dispatch("keydown", { key: "ArrowLeft", preventDefault: () => {} })
    kb.dispatch("keydown", { key: "ArrowRight", shiftKey: true, preventDefault: () => {} })
    kb.dispatch("keydown", { key: "r", preventDefault: () => {} })

    expect(selectedBookmarks).toEqual(["pylons", "tensor"])
    expect(accentToggles).toBe(1)
    expect(freezeToggles).toBe(1)
    expect(scrubDeltas).toEqual([-1, 10])
    expect(resetCalls).toBe(1)

    // Editable input guard blocks hotkeys!
    kb.dispatch("keydown", { key: " ", target: { tagName: "INPUT" } })
    kb.dispatch("keydown", { key: "m", target: { tagName: "TEXTAREA" } })
    kb.dispatch("keydown", { key: "2", target: { isContentEditable: true } })
    kb.dispatch("keydown", { key: "r", ctrlKey: true })
    expect(freezeToggles).toBe(1)
    expect(accentToggles).toBe(1)
    expect(selectedBookmarks).toEqual(["pylons", "tensor"])
    expect(resetCalls).toBe(1)

    // Scope close removes 100% of listeners deterministically
    await Effect.runPromise(Scope.close(scope, Exit.void))
    expect(canvas.totalListenerCount()).toBe(0)
    expect(kb.totalListenerCount()).toBe(0)
  })
})

describe("PickService & CPU Ray-AABB Picking", () => {
  it("inverts viewProj accurately and raycasts front-most world entity with exact worldPos", async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const world = yield* World
        yield* Scene({
          children: [Camera({ position: [0, 0, 8], target: [0, 0, 0], fovYDegrees: 45 })]
        })
        const nearBox = yield* Box({ position: [0, 0, 1], size: [1, 1, 1] })
        const farBox = yield* Box({ position: [0, 0, -2], size: [1, 1, 1] })
        const sideBox = yield* Box({ position: [2.8, 0, 0], size: [1, 1, 1] })
        const snap = yield* world.stepFrame(1 / 60, 4 / 3)

        // Verify matrix inverse accuracy
        const inv = new Float32Array(16)
        expect(mat4Invert(inv, snap.viewProjMatrix)).toBe(true)

        // Ray straight through viewport center hits nearBox first, then farBox
        const allHits = raycastAllWorldEntities(world, null, 320, 240, 640, 480)
        expect(allHits.length).toBe(2)
        expect(allHits[0]!.entityId).toBe(nearBox.id)
        expect(allHits[1]!.entityId).toBe(farBox.id)
        expect(allHits[0]!.worldPos[2]).toBeCloseTo(1.5, 3)

        // Ray at corner misses everything
        const miss = raycastWorldEntities(world, snap, 8, 8, 640, 480)
        expect(miss).toBeNull()

        // Explicit ray-AABB slab check
        const ray = screenPointToRay(snap, 320, 240, 640, 480)!
        expect(intersectRayAabb(ray, [-0.5, -0.5, 0.5], [0.5, 0.5, 1.5])).toBeCloseTo(6.5, 3)
        expect(sideBox.id).toBeGreaterThanOrEqual(0)
      })
    ).pipe(
      Effect.provide(
        Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 640, height: 480 }))
      )
    )

    await Effect.runPromise(program)
  })

  it("throttles hover picks <= 15 Hz, emits click/double-click stream events, and cleans up DOM listeners", async () => {
    let clockMs = 1000
    let gpuPickCount = 0

    const program = Effect.scoped(
      Effect.gen(function* () {
        const world = yield* World
        const baseGpu = yield* GpuBackend
        yield* Scene({
          children: [Camera({ position: [0, 0, 6], target: [0, 0, 0], fovYDegrees: 45 })]
        })
        const box = yield* Box({ position: [0, 0, 0], size: [1.4, 1.4, 1.4] })
        yield* stepAndRender(1 / 60)

        // Wrap gpu.pickEntityAt to count exact GPU invocations
        const countedGpu: GpuBackendService = {
          ...baseGpu,
          pickEntityAt: (x, y) =>
            Effect.suspend(() => {
              gpuPickCount += 1
              return baseGpu.pickEntityAt(x, y)
            })
        }

        const picker = yield* createPickService(world, countedGpu, {
          hoverThrottleMs: 67,
          nowMs: () => clockMs
        })

        const received: Array<PickEvent> = []
        const subFiber = yield* picker.events.pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              received.push(ev)
            })
          ),
          Effect.forkScoped
        )
        yield* Effect.yieldNow

        // Rapid 100 Hz hovers (10 ms apart for 150 ms) must throttle to <= 15 Hz (3 picks max)
        for (let i = 0; i < 15; i++) {
          yield* picker.pickHover(160, 120)
          clockMs += 10
        }
        expect(gpuPickCount).toBeLessThanOrEqual(3)
        expect(gpuPickCount).toBeGreaterThanOrEqual(2)

        // Click & double-click always run immediately and compute worldPos
        const clickEv = yield* picker.pickClick(160, 120)
        expect(clickEv.kind).toBe("select")
        expect(clickEv.entityId).toBe(box.id)
        expect(clickEv.worldPos).toBeDefined()

        const dblEv = yield* picker.pickDoubleClick(160, 120)
        expect(dblEv.kind).toBe("double_click")
        expect(dblEv.entityId).toBe(box.id)

        // Verify DOM listener attachment, drag filtering, and Scope cleanup
        const target = new MockEventTarget()
        const domScope = Effect.runSync(Scope.make())
        const domEvents: Array<PickEvent> = []
        yield* picker
          .attachDomPicking(target, {
            enableHover: false,
            onPickEvent: (ev) => domEvents.push(ev)
          })
          .pipe(Effect.provideService(Scope.Scope, domScope))
        expect(target.totalListenerCount()).toBe(4)

        // Dragging 40px must NOT trigger a click select
        const countBeforeDrag = gpuPickCount
        target.dispatch("pointerdown", { button: 0, clientX: 400, clientY: 300 })
        target.dispatch("pointerup", { button: 0, clientX: 440, clientY: 300 })
        expect(gpuPickCount).toBe(countBeforeDrag)

        // Clean click (< 5px travel) triggers select
        target.dispatch("pointerdown", { button: 0, clientX: 400, clientY: 300 })
        target.dispatch("pointerup", { button: 0, clientX: 401, clientY: 300 })
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 15)))
        expect(domEvents.length).toBe(1)
        expect(domEvents[0]!.entityId).toBe(box.id)

        yield* Scope.close(domScope, Exit.void)
        expect(target.totalListenerCount()).toBe(0)

        yield* Effect.yieldNow
        expect(received.some((e) => e.kind === "hover")).toBe(true)
        expect(received.some((e) => e.kind === "select")).toBe(true)
        expect(received.some((e) => e.kind === "double_click")).toBe(true)
        yield* Fiber.interrupt(subFiber)
      })
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          World.layer(),
          NativeHeadlessGpuLayer({ width: 320, height: 240 }),
          PickService.layer().pipe(
            Layer.provide(
              Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 320, height: 240 }))
            )
          )
        )
      )
    )

    await Effect.runPromise(program)
  })
})

describe("TelemetryRingBuffer, ReplayController, and bindStreamToWorld", () => {
  it("wraps fixed-capacity 600-frame ring buffer cleanly in O(1)", () => {
    const ring = new TelemetryRingBuffer<number>(600)
    expect(ring.capacity).toBe(600)
    expect(ring.length()).toBe(0)
    expect(ring.latest()).toBeUndefined()

    for (let i = 0; i < 1500; i++) {
      ring.push(i)
    }
    expect(ring.length()).toBe(600)
    expect(ring.isFull()).toBe(true)
    expect(ring.totalPushed()).toBe(1500)
    expect(ring.oldest()).toBe(900)
    expect(ring.get(0)).toBe(900)
    expect(ring.get(599)).toBe(1499)
    expect(ring.latest()).toBe(1499)
    expect(ring.get(-1)).toBeUndefined()
    expect(ring.get(600)).toBeUndefined()

    const arr = ring.toArray()
    expect(arr.length).toBe(600)
    expect(arr[0]).toBe(900)
    expect(arr[599]).toBe(1499)

    ring.clear()
    expect(ring.length()).toBe(0)
    expect(ring.latest()).toBeUndefined()
  })

  it("handles freeze, background recording, seekIndex, stepDelta, seekNormalized, and resume deterministically", () => {
    const replay = createReplayController<{ readonly seq: number }>({
      capacity: 600,
      recordWhileFrozen: true
    })

    for (let i = 0; i < 100; i++) replay.push({ seq: i })
    expect(replay.mode()).toBe("live")
    expect(replay.isFrozen()).toBe(false)
    expect(replay.currentFrame()?.seq).toBe(99)
    expect(replay.currentIndex()).toBe(99)

    // Freeze at seq 99, then push 50 new frames in background
    replay.freeze()
    expect(replay.mode()).toBe("frozen")
    expect(replay.isFrozen()).toBe(true)
    for (let i = 100; i < 150; i++) replay.push({ seq: i })
    expect(replay.frameCount()).toBe(150)
    // Frozen frame MUST stay deterministically at seq 99!
    expect(replay.currentFrame()?.seq).toBe(99)
    expect(replay.currentIndex()).toBe(99)

    // Seek and step through recorded history
    expect(replay.seekIndex(40)).toBe(40)
    expect(replay.mode()).toBe("scrub")
    expect(replay.currentFrame()?.seq).toBe(40)

    expect(replay.stepDelta(-10)).toBe(30)
    expect(replay.currentFrame()?.seq).toBe(30)

    expect(replay.stepDelta(5)).toBe(35)
    expect(replay.currentFrame()?.seq).toBe(35)

    expect(replay.seekNormalized(0)).toBe(0)
    expect(replay.currentFrame()?.seq).toBe(0)

    expect(replay.seekNormalized(1)).toBe(149)
    expect(replay.currentFrame()?.seq).toBe(149)

    // Resume snaps back to live latest
    replay.resume()
    expect(replay.mode()).toBe("live")
    expect(replay.isFrozen()).toBe(false)
    replay.push({ seq: 150 })
    expect(replay.currentFrame()?.seq).toBe(150)

    // Toggle freeze convenience + eviction safety (>600 pushes while frozen keeps fallback!)
    replay.toggleFreeze()
    expect(replay.currentFrame()?.seq).toBe(150)
    for (let i = 151; i < 900; i++) replay.push({ seq: i })
    expect(replay.frameCount()).toBe(600)
    expect(replay.currentFrame()?.seq).toBe(150)

    // Optional recordWhileFrozen: false ignores incoming pushes while frozen
    const paused = new ReplayController<number>({ capacity: 16, recordWhileFrozen: false })
    paused.push(1)
    paused.push(2)
    paused.freeze()
    paused.push(3)
    expect(paused.frameCount()).toBe(2)
    expect(paused.currentFrame()).toBe(2)
  })

  it("coalesces fast Effect.Stream bursts to latest value without backpressure and respects freeze", async () => {
    const applied: Array<number> = []
    const replay = createReplayController<number>({ capacity: 600 })

    const program = Effect.scoped(
      Effect.gen(function* () {
        const srcQueue = yield* Queue.unbounded<number>()
        const stream = Stream.fromQueue(srcQueue)

        const binding = yield* bindStreamToWorld(
          stream,
          (val) =>
            Effect.gen(function* () {
              // Simulate slow consumer work so fast bursts coalesce cleanly
              yield* Effect.promise(() => new Promise((r) => setTimeout(r, 8)))
              applied.push(val)
            }),
          { replay }
        )

        // Rapid burst of 120 frames with zero awaiting
        for (let i = 0; i < 120; i++) {
          Queue.offerUnsafe(srcQueue, i)
        }

        // Wait briefly for consumer to drain coalesced latest value
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 60)))

        expect(binding.receivedCount()).toBe(120)
        expect(replay.frameCount()).toBe(120)
        expect(binding.coalescedCount()).toBeGreaterThan(0)
        expect(applied.length).toBeLessThan(120)
        expect(applied[applied.length - 1]).toBe(119)

        // Freezing pauses live applyFrame while continuing to record into replay buffer
        const appliedBeforeFreeze = applied.length
        replay.freeze()
        for (let i = 120; i < 130; i++) {
          Queue.offerUnsafe(srcQueue, i)
        }
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
        expect(replay.frameCount()).toBe(130)
        expect(applied.length).toBe(appliedBeforeFreeze)
      })
    )

    await Effect.runPromise(program)
  })
})

describe("Adaptive rAF Loop & GPU Contention Guardrails", () => {
  it("computes exact 0 / 15 / 60 FPS pacing intervals, 1.5x busy DPR cap, and 10-frame auto-bloom shedding", () => {
    expect(computeAdaptiveFrameIntervalMs({ hidden: true, idle: false })).toBe(Number.POSITIVE_INFINITY)
    expect(computeAdaptiveFrameIntervalMs({ hidden: false, idle: true })).toBeCloseTo(1000 / 15, 4)
    expect(computeAdaptiveFrameIntervalMs({ hidden: false, idle: false })).toBeCloseTo(1000 / 60, 4)
    expect(computeAdaptiveFrameIntervalMs({ hidden: false, idle: false, maxFps: 30 })).toBeCloseTo(1000 / 30, 4)
    expect(computeAdaptiveFrameIntervalMs({ hidden: false, idle: true, idleFps: 0 })).toBe(
      Number.POSITIVE_INFINITY
    )

    expect(computeEffectiveDpr(2.0, true, 1.5)).toBe(1.5)
    expect(computeEffectiveDpr(1.25, true, 1.5)).toBe(1.25)
    expect(computeEffectiveDpr(2.0, false, 1.5)).toBe(2.0)

    const monitor = new BloomShedMonitor(4.0, 10)
    for (let i = 0; i < 9; i++) {
      expect(monitor.recordFrame(4.5)).toBe(false)
    }
    expect(monitor.consecutiveSlowFrames()).toBe(9)
    expect(monitor.isShed()).toBe(false)

    // One fast frame resets consecutive slow streak
    expect(monitor.recordFrame(3.2)).toBe(false)
    expect(monitor.consecutiveSlowFrames()).toBe(0)

    // 10 consecutive frames > 4.0 ms trips automatic bloom shedding on frame #10
    for (let i = 0; i < 9; i++) {
      expect(monitor.recordFrame(4.8)).toBe(false)
    }
    expect(monitor.recordFrame(4.8)).toBe(true)
    expect(monitor.isShed()).toBe(true)
    // Subsequent slow frames don't re-trigger
    expect(monitor.recordFrame(5.0)).toBe(false)
  })

  it("enforces hidden 0 FPS pause, idle 15 FPS throttle, busy 1.5x DPR clamp, and 10-frame auto-bloom shed in startRenderLoop", async () => {
    const g = globalThis as {
      requestAnimationFrame?: ((cb: (ts: number) => void) => number) | undefined
      cancelAnimationFrame?: ((id: number) => void) | undefined
    }
    const prevRaf = g.requestAnimationFrame
    const prevCancel = g.cancelAnimationFrame

    let nextRafId = 1
    const rafCallbacks = new Map<number, (ts: number) => void>()
    let cancelCount = 0
    g.requestAnimationFrame = (cb) => {
      const id = nextRafId++
      rafCallbacks.set(id, cb)
      return id
    }
    g.cancelAnimationFrame = (id) => {
      cancelCount += 1
      rafCallbacks.delete(id)
    }

    const driveRaf = (tsMs: number): void => {
      const pending = Array.from(rafCallbacks.entries())
      rafCallbacks.clear()
      for (const [, cb] of pending) cb(tsMs)
    }

    let hidden = false
    let idle = false
    let busy = false
    let syntheticGpuMs = 1.2
    let renderedCount = 0
    let bloomShedCount = 0

    try {
      const program = Effect.scoped(
        Effect.gen(function* () {
          const baseGpu = yield* GpuBackend
          yield* baseGpu.setRenderGraphConfig({ dpr: 2.0, bloom: { enabled: true } })

          const instrumentedGpu: GpuBackendService = {
            ...baseGpu,
            getFrameTimings: (): FrameTimings => ({
              ...baseGpu.getFrameTimings(),
              gpuPassMs: syntheticGpuMs
            })
          }

          yield* startRenderLoop({
            maxFps: 60,
            idleFps: 15,
            baseDpr: 2.0,
            dprCapWhenBusy: 1.5,
            isHidden: () => hidden,
            isIdle: () => idle,
            isBusy: () => busy,
            autoShedBloomMs: 4.0,
            autoShedBloomFrames: 10,
            onBloomShed: () => {
              bloomShedCount += 1
            },
            onFrameRendered: () => {
              renderedCount += 1
            }
          }).pipe(Effect.provideService(GpuBackend, instrumentedGpu))

          // 1. Active 60 FPS: frames at 16.7ms intervals all render
          driveRaf(100)
          driveRaf(117)
          driveRaf(134)
          expect(renderedCount).toBe(3)
          expect(baseGpu.getRenderGraphConfig().dpr).toBe(2.0)

          // 2. Hidden (0 FPS): renders zero frames
          hidden = true
          driveRaf(200)
          driveRaf(300)
          expect(renderedCount).toBe(3)

          // 3. Idle (15 FPS -> >= 66.7ms between renders)
          hidden = false
          idle = true
          driveRaf(320) // renders (elapsed > 66.7ms since 134)
          expect(renderedCount).toBe(4)
          driveRaf(340) // skipped (+20ms < 66.7ms)
          driveRaf(360) // skipped (+40ms < 66.7ms)
          expect(renderedCount).toBe(4)
          driveRaf(390) // renders (+70ms >= 66.7ms)
          expect(renderedCount).toBe(5)

          // 4. Busy clamps DPR to 1.5x, then restores 2.0x when idle ends
          idle = false
          busy = true
          driveRaf(420)
          expect(baseGpu.getRenderGraphConfig().dpr).toBe(1.5)
          busy = false
          driveRaf(440)
          expect(baseGpu.getRenderGraphConfig().dpr).toBe(2.0)

          // 5. 10 consecutive slow frames (> 4.0ms) automatically disable bloom!
          expect(baseGpu.getRenderGraphConfig().bloom.enabled).toBe(true)
          syntheticGpuMs = 5.4
          let ts = 500
          for (let i = 0; i < 10; i++) {
            driveRaf(ts)
            ts += 20
          }
          expect(bloomShedCount).toBe(1)
          expect(baseGpu.getRenderGraphConfig().bloom.enabled).toBe(false)
        })
      ).pipe(
        Effect.provide(
          Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 160, height: 120 }))
        )
      )

      await Effect.runPromise(program)
      expect(cancelCount).toBeGreaterThanOrEqual(1)
      expect(rafCallbacks.size).toBe(0)
    } finally {
      g.requestAnimationFrame = prevRaf
      g.cancelAnimationFrame = prevCancel
    }
  })
})
