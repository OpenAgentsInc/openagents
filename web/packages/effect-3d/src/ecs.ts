import { Context, Effect, Layer, Scope } from "effect"
import {
  mat4ComposeEulerTRS,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  vec3Normalize,
  type RgbaTuple,
  type Vec3Tuple
} from "./math.ts"

export type EntityId = number

export interface TransformInit {
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
}

export interface MeshComponent {
  readonly geometryHandleId: number
  readonly shaderHandleId: number
  readonly tint: RgbaTuple
}

export interface CameraSpec {
  readonly fovYDegrees?: number | undefined
  readonly near?: number | undefined
  readonly far?: number | undefined
  readonly target?: Vec3Tuple | undefined
}

export interface FrameState {
  readonly frame: number
  readonly dt: number
  readonly elapsed: number
}

export type FrameCallback = (state: FrameState) => void

export interface EntityHandle {
  readonly id: EntityId
  readonly setPosition: (x: number, y: number, z: number) => void
  readonly setRotation: (rx: number, ry: number, rz: number) => void
  readonly rotateBy: (drx: number, dry: number, drz: number) => void
  readonly setScale: (sx: number, sy: number, sz: number) => void
  readonly setTint: (r: number, g: number, b: number, a?: number) => void
  readonly getPosition: () => Vec3Tuple
  readonly getRotation: () => Vec3Tuple
}

export interface DrawPacket {
  readonly entityId: EntityId
  readonly geometryHandleId: number
  readonly shaderHandleId: number
  readonly matrixOffset: number
  readonly tintOffset: number
}

export interface SceneSnapshot {
  readonly frame: number
  readonly elapsed: number
  readonly clearColor: RgbaTuple
  readonly ambientIntensity: number
  readonly lightDirection: Vec3Tuple
  readonly lightColor: RgbaTuple
  readonly viewProjMatrix: Float32Array
  readonly worldMatrices: Float32Array
  readonly tints: Float32Array
  readonly drawPackets: ReadonlyArray<DrawPacket>
}

export interface WorldConfig {
  readonly maxEntities?: number | undefined
  readonly clearColor?: RgbaTuple | undefined
}

export interface WorldService {
  readonly capacity: number
  readonly activeEntityCount: () => number
  readonly activeSystemCount: () => number
  readonly setClearColor: (color: RgbaTuple) => Effect.Effect<void>
  readonly setAmbientLight: (intensity: number) => Effect.Effect<void>
  readonly setDirectionalLight: (opts: {
    readonly direction: Vec3Tuple
    readonly color?: RgbaTuple | undefined
    readonly intensity?: number | undefined
  }) => Effect.Effect<void>
  readonly spawnScoped: (opts?: {
    readonly transform?: TransformInit | undefined
    readonly mesh?: MeshComponent | undefined
    readonly camera?: CameraSpec | undefined
  }) => Effect.Effect<EntityHandle, never, Scope.Scope>
  readonly onFrame: (callback: FrameCallback) => Effect.Effect<void, never, Scope.Scope>
  readonly stepFrame: (dt: number, aspect?: number) => Effect.Effect<SceneSnapshot>
}

/**
 * Structure-of-Arrays (SoA) ECS World with deterministic `Scope`-managed entity and system lifetimes.
 */
export class World extends Context.Service<World, WorldService>()(
  "@openagentsinc/effect-3d/World"
) {
  static readonly make = (config?: WorldConfig): WorldService => {
    const capacity = config?.maxEntities ?? 4096
    const alive = new Uint8Array(capacity)
    const parentIds = new Int32Array(capacity).fill(-1)

    // Contiguous SoA TypedArrays for zero-GC hot loops
    const positions = new Float32Array(capacity * 3)
    const rotations = new Float32Array(capacity * 3)
    const scales = new Float32Array(capacity * 3)
    const localMatrices = new Float32Array(capacity * 16)
    const worldMatrices = new Float32Array(capacity * 16)
    const tints = new Float32Array(capacity * 4)

    interface ResolvedCameraSpec {
      readonly fovYDegrees: number
      readonly near: number
      readonly far: number
      readonly target: Vec3Tuple
    }

    const meshGeomIds = new Int32Array(capacity).fill(-1)
    const meshShaderIds = new Int32Array(capacity).fill(-1)
    const cameras = new Map<EntityId, ResolvedCameraSpec>()

    const freeIds: Array<EntityId> = []
    let nextId = 0
    let activeCount = 0

    let frameCounter = 0
    let elapsedSeconds = 0

    let clearColor: RgbaTuple = config?.clearColor ?? [0.05, 0.07, 0.11, 1.0]
    let ambientIntensity = 0.28
    let lightDirection: Vec3Tuple = vec3Normalize([0.6, 0.85, 0.75])
    let lightColor: RgbaTuple = [1.0, 0.98, 0.94, 1.0]

    const frameSystems = new Set<FrameCallback>()

    const viewMatrix = mat4Create()
    const projMatrix = mat4Create()
    const viewProjMatrix = mat4Create()

    const allocateSlot = (): EntityId => {
      const recycled = freeIds.pop()
      const id = recycled !== undefined ? recycled : nextId++
      if (id >= capacity) {
        throw new RangeError(`World capacity (${capacity}) exceeded`)
      }
      alive[id] = 1
      activeCount++
      return id
    }

    const releaseSlot = (id: EntityId): void => {
      if (alive[id] === 0) return
      alive[id] = 0
      parentIds[id] = -1
      meshGeomIds[id] = -1
      meshShaderIds[id] = -1
      cameras.delete(id)
      activeCount--
      freeIds.push(id)
    }

    const createHandle = (id: EntityId): EntityHandle => {
      const base3 = id * 3
      const base4 = id * 4
      return {
        id,
        setPosition: (x, y, z) => {
          positions[base3 + 0] = x
          positions[base3 + 1] = y
          positions[base3 + 2] = z
        },
        setRotation: (rx, ry, rz) => {
          rotations[base3 + 0] = rx
          rotations[base3 + 1] = ry
          rotations[base3 + 2] = rz
        },
        rotateBy: (drx, dry, drz) => {
          rotations[base3 + 0] += drx
          rotations[base3 + 1] += dry
          rotations[base3 + 2] += drz
        },
        setScale: (sx, sy, sz) => {
          scales[base3 + 0] = sx
          scales[base3 + 1] = sy
          scales[base3 + 2] = sz
        },
        setTint: (r, g, b, a = 1) => {
          tints[base4 + 0] = r
          tints[base4 + 1] = g
          tints[base4 + 2] = b
          tints[base4 + 3] = a
        },
        getPosition: () => [
          positions[base3 + 0],
          positions[base3 + 1],
          positions[base3 + 2]
        ],
        getRotation: () => [
          rotations[base3 + 0],
          rotations[base3 + 1],
          rotations[base3 + 2]
        ]
      }
    }

    const spawnScoped: WorldService["spawnScoped"] = (opts) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = allocateSlot()
          const base3 = id * 3
          const base4 = id * 4
          const pos = opts?.transform?.position ?? [0, 0, 0]
          const rot = opts?.transform?.rotation ?? [0, 0, 0]
          const scl = opts?.transform?.scale ?? [1, 1, 1]

          positions[base3 + 0] = pos[0]
          positions[base3 + 1] = pos[1]
          positions[base3 + 2] = pos[2]

          rotations[base3 + 0] = rot[0]
          rotations[base3 + 1] = rot[1]
          rotations[base3 + 2] = rot[2]

          scales[base3 + 0] = scl[0]
          scales[base3 + 1] = scl[1]
          scales[base3 + 2] = scl[2]

          parentIds[id] = opts?.transform?.parent ?? -1

          if (opts?.mesh !== undefined) {
            meshGeomIds[id] = opts.mesh.geometryHandleId
            meshShaderIds[id] = opts.mesh.shaderHandleId
            tints[base4 + 0] = opts.mesh.tint[0]
            tints[base4 + 1] = opts.mesh.tint[1]
            tints[base4 + 2] = opts.mesh.tint[2]
            tints[base4 + 3] = opts.mesh.tint[3]
          } else {
            tints[base4 + 0] = 1
            tints[base4 + 1] = 1
            tints[base4 + 2] = 1
            tints[base4 + 3] = 1
          }

          if (opts?.camera !== undefined) {
            cameras.set(id, {
              fovYDegrees: opts.camera.fovYDegrees ?? 50,
              near: opts.camera.near ?? 0.1,
              far: opts.camera.far ?? 100,
              target: opts.camera.target ?? [0, 0, 0]
            })
          }

          return createHandle(id)
        }),
        (handle) =>
          Effect.sync(() => {
            releaseSlot(handle.id)
          })
      )

    const onFrame: WorldService["onFrame"] = (callback) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          frameSystems.add(callback)
        }),
        () =>
          Effect.sync(() => {
            frameSystems.delete(callback)
          })
      )

    const worldComputed = new Uint8Array(capacity)

    const resolveWorldMatrix = (id: EntityId, depth = 0): void => {
      if (worldComputed[id] === 1) return
      const matOffset = id * 16
      const parent = parentIds[id]
      if (parent >= 0 && parent !== id && alive[parent] === 1 && depth < 64) {
        resolveWorldMatrix(parent, depth + 1)
        mat4Multiply(
          worldMatrices,
          matOffset,
          worldMatrices,
          parent * 16,
          localMatrices,
          matOffset
        )
      } else {
        worldMatrices.set(
          localMatrices.subarray(matOffset, matOffset + 16),
          matOffset
        )
      }
      worldComputed[id] = 1
    }

    const computeSnapshot = (aspect: number): SceneSnapshot => {
      const highWater = nextId
      const drawPackets: Array<DrawPacket> = []
      const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
      worldComputed.fill(0, 0, highWater)

      for (let id = 0; id < highWater; id++) {
        if (alive[id] === 0) continue
        const base3 = id * 3
        const matOffset = id * 16
        mat4ComposeEulerTRS(
          localMatrices,
          matOffset,
          positions[base3 + 0],
          positions[base3 + 1],
          positions[base3 + 2],
          rotations[base3 + 0],
          rotations[base3 + 1],
          rotations[base3 + 2],
          scales[base3 + 0],
          scales[base3 + 1],
          scales[base3 + 2]
        )
      }

      for (let id = 0; id < highWater; id++) {
        if (alive[id] === 0) continue
        resolveWorldMatrix(id)
        const geomId = meshGeomIds[id]
        if (geomId >= 0) {
          drawPackets.push({
            entityId: id,
            geometryHandleId: geomId,
            shaderHandleId: meshShaderIds[id],
            matrixOffset: id * 16,
            tintOffset: id * 4
          })
        }
      }

      // Compute camera viewProj
      let cameraEntry: [EntityId, ResolvedCameraSpec] | undefined
      for (const entry of cameras.entries()) {
        if (alive[entry[0]] === 1) {
          cameraEntry = entry
          break
        }
      }

      if (cameraEntry !== undefined) {
        const [camId, cam] = cameraEntry
        const camMat = camId * 16
        const eye: Vec3Tuple = [
          worldMatrices[camMat + 12],
          worldMatrices[camMat + 13],
          worldMatrices[camMat + 14]
        ]
        mat4LookAt(viewMatrix, eye, cam.target, [0, 1, 0])
        mat4PerspectiveZO(
          projMatrix,
          (cam.fovYDegrees * Math.PI) / 180,
          safeAspect,
          cam.near,
          cam.far
        )
      } else {
        mat4LookAt(viewMatrix, [0, 1.8, 4.2], [0, 0, 0], [0, 1, 0])
        mat4PerspectiveZO(projMatrix, (50 * Math.PI) / 180, safeAspect, 0.1, 100)
      }
      mat4Multiply(viewProjMatrix, 0, projMatrix, 0, viewMatrix, 0)

      return {
        frame: frameCounter,
        elapsed: elapsedSeconds,
        clearColor,
        ambientIntensity,
        lightDirection,
        lightColor,
        viewProjMatrix,
        worldMatrices,
        tints,
        drawPackets
      }
    }

    const stepFrame: WorldService["stepFrame"] = (dt, aspect = 1) =>
      Effect.sync(() => {
        frameCounter += 1
        elapsedSeconds += dt
        const state: FrameState = {
          frame: frameCounter,
          dt,
          elapsed: elapsedSeconds
        }
        for (const cb of frameSystems) {
          cb(state)
        }
        return computeSnapshot(aspect)
      })

    return World.of({
      capacity,
      activeEntityCount: () => activeCount,
      activeSystemCount: () => frameSystems.size,
      setClearColor: (color) =>
        Effect.sync(() => {
          clearColor = color
        }),
      setAmbientLight: (intensity) =>
        Effect.sync(() => {
          ambientIntensity = intensity
        }),
      setDirectionalLight: (opts) =>
        Effect.sync(() => {
          const intensity = opts.intensity ?? 1.0
          const base = opts.color ?? [1.0, 0.98, 0.94, 1.0]
          lightDirection = vec3Normalize(opts.direction)
          lightColor = [
            base[0] * intensity,
            base[1] * intensity,
            base[2] * intensity,
            base[3]
          ]
        }),
      spawnScoped,
      onFrame,
      stepFrame
    })
  }

  static readonly layer = (config?: WorldConfig): Layer.Layer<World> =>
    Layer.sync(World, () => World.make(config))
}
