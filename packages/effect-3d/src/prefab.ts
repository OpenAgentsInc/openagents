import { Context, Effect, Scope } from "effect"
import {
  World,
  type CameraSpec,
  type EntityHandle,
  type EntityId,
  type FrameCallback,
  type FrameState
} from "./ecs.ts"
import type { Effect3dError } from "./errors.ts"
import { BoxGeometry, DEFAULT_LIT_WGSL, type GeometryData } from "./geometry.ts"
import { GpuBackend } from "./gpu.ts"
import type { RgbaTuple, Vec3Tuple } from "./math.ts"

/**
 * Ambient parent entity ID provided automatically by `<group>` / `Group` prefabs
 * so nested children inherit parent transforms without prop drilling.
 */
export class ParentEntity extends Context.Service<ParentEntity, EntityId>()(
  "@openagentsinc/effect-3d/ParentEntity"
) {}

export type SceneBlueprint<A = unknown, E = Effect3dError, R = World | GpuBackend | Scope.Scope> =
  Effect.Effect<A, E, R>

export type BlueprintChild =
  | SceneBlueprint<unknown, Effect3dError, World | GpuBackend | Scope.Scope>
  | ReadonlyArray<BlueprintChild>
  | null
  | undefined
  | false

export const flattenChildren = (
  input: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
): ReadonlyArray<SceneBlueprint<unknown, Effect3dError, World | GpuBackend | Scope.Scope>> => {
  if (!input) return []
  if (Array.isArray(input)) {
    const out: Array<SceneBlueprint<unknown, Effect3dError, World | GpuBackend | Scope.Scope>> = []
    for (const item of input) {
      out.push(...flattenChildren(item as BlueprintChild))
    }
    return out
  }
  return [input as SceneBlueprint<unknown, Effect3dError, World | GpuBackend | Scope.Scope>]
}

export const resolveParentId = (
  explicitParent?: EntityId | undefined
): Effect.Effect<EntityId | undefined> =>
  explicitParent !== undefined
    ? Effect.succeed(explicitParent)
    : Effect.serviceOption(ParentEntity).pipe(
        Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined))
      )

/**
 * Registers a per-frame callback tied to the current `Scope` (Effect equivalent of R3F `useFrame`).
 */
export const onFrame = (
  callback: FrameCallback
): Effect.Effect<void, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    yield* world.onFrame(callback)
  })

export const useFrame = onFrame

export interface SceneProps {
  readonly clearColor?: RgbaTuple | undefined
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}

export const Scene = (
  props: SceneProps
): Effect.Effect<void, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    if (props.clearColor !== undefined) {
      yield* world.setClearColor(props.clearColor)
    }
    for (const child of flattenChildren(props.children)) {
      yield* child
    }
  })

export interface AmbientLightProps {
  readonly intensity?: number | undefined
}

export const AmbientLight = (
  props: AmbientLightProps
): Effect.Effect<void, never, World> =>
  Effect.gen(function* () {
    const world = yield* World
    yield* world.setAmbientLight(props.intensity ?? 0.28)
  })

export interface DirectionalLightProps {
  readonly direction: Vec3Tuple
  readonly color?: RgbaTuple | undefined
  readonly intensity?: number | undefined
}

export const DirectionalLight = (
  props: DirectionalLightProps
): Effect.Effect<void, never, World> =>
  Effect.gen(function* () {
    const world = yield* World
    yield* world.setDirectionalLight({
      direction: props.direction,
      color: props.color,
      intensity: props.intensity
    })
  })

export interface CameraProps extends CameraSpec {
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly onFrame?: ((self: EntityHandle, frame: FrameState) => void) | undefined
}

export const Camera = (
  props: CameraProps
): Effect.Effect<EntityHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const parent = yield* resolveParentId(props.parent)
    const handle = yield* world.spawnScoped({
      transform: {
        position: props.position ?? [0, 1.8, 4.2],
        rotation: props.rotation,
        parent
      },
      camera: {
        fovYDegrees: props.fovYDegrees,
        near: props.near,
        far: props.far,
        target: props.target
      }
    })
    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((state) => cb(handle, state))
    }
    return handle
  })

export interface GroupProps {
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly onFrame?: ((self: EntityHandle, frame: FrameState) => void) | undefined
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}

export const Group = (
  props: GroupProps
): Effect.Effect<EntityHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const parent = yield* resolveParentId(props.parent)
    const handle = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })
    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((state) => cb(handle, state))
    }
    for (const child of flattenChildren(props.children)) {
      yield* child.pipe(Effect.provideService(ParentEntity, handle.id))
    }
    return handle
  })

export interface MeshProps {
  readonly geometry: GeometryData
  readonly wgsl?: string | undefined
  readonly shaderLabel?: string | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly tint?: RgbaTuple | undefined
  readonly parent?: EntityId | undefined
  readonly onFrame?: ((self: EntityHandle, frame: FrameState) => void) | undefined
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}

export const Mesh = (
  props: MeshProps
): Effect.Effect<EntityHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const geomHandle = yield* gpu.uploadGeometry(props.geometry)
    const shaderHandle = yield* gpu.compileShader(
      props.shaderLabel ?? `${props.geometry.label}.shader`,
      props.wgsl ?? DEFAULT_LIT_WGSL
    )

    const handle = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      },
      mesh: {
        geometryHandleId: geomHandle.id,
        shaderHandleId: shaderHandle.id,
        tint: props.tint ?? [1, 1, 1, 1]
      }
    })

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((state) => cb(handle, state))
    }

    for (const child of flattenChildren(props.children)) {
      yield* child.pipe(Effect.provideService(ParentEntity, handle.id))
    }
    return handle
  })

export interface BoxProps {
  readonly size?: Vec3Tuple | undefined
  readonly faceColors?: ReadonlyArray<RgbaTuple> | undefined
  readonly wgsl?: string | undefined
  readonly shaderLabel?: string | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly tint?: RgbaTuple | undefined
  readonly parent?: EntityId | undefined
  readonly onFrame?: ((self: EntityHandle, frame: FrameState) => void) | undefined
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}

export const Box = (
  props: BoxProps
): Effect.Effect<EntityHandle, Effect3dError, World | GpuBackend | Scope.Scope> => {
  const [w, h, d] = props.size ?? [1, 1, 1]
  return Mesh({
    geometry: BoxGeometry.create(w, h, d, props.faceColors),
    wgsl: props.wgsl,
    shaderLabel: props.shaderLabel,
    position: props.position,
    rotation: props.rotation,
    scale: props.scale,
    tint: props.tint,
    parent: props.parent,
    onFrame: props.onFrame,
    children: props.children
  })
}

export {
  AdvisoryBanner,
  HudFrame,
  HudOverlay,
  LeaderCallout,
  MsdfText,
  ParentHudDrawList,
  Reticle,
  SegmentedMeter,
  TelemetryTrace,
  type AdvisoryBannerProps,
  type HudFrameProps,
  type HudOverlayProps,
  type HudWidgetHandle,
  type LeaderCalloutProps,
  type MsdfTextProps,
  type ReticleProps,
  type SegmentedMeterProps,
  type TelemetryTraceProps
} from "./prefabs/hud-widgets.ts"
