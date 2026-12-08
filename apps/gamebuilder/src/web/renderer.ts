/**
 * Real `@openagentsinc/effect-3d` 3D viewport renderer (`BrowserCanvasLayer`:
 * WebGPU-first with automatic Canvas2D 3D fallback) + binary GLB import via `gltf-lite`.
 *
 * Refactored onto a single root `ManagedRuntime` + `Effect.fn` pipelines (#14500).
 */

import { Duration, Effect, Exit, Layer, ManagedRuntime, Scope } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  BoxGeometry,
  BrowserCanvasLayer,
  DEFAULT_LIT_WGSL,
  GpuBackend,
  World,
  parseGlbToGeometryData,
  type BrowserCanvasLike,
  type EntityHandle,
  type GeometryHandle,
  type GpuBackendKind,
  type GpuBackendService,
  type RgbaTuple,
  type ShaderHandle,
  type WorldService
} from "@openagentsinc/effect-3d"
import {
  DEFAULT_CONTENT_PACK,
  PIECE_KINDS,
  buildPieceGeometry,
  buildPlayerAvatarGeometry,
  buildScoutRoverGeometry,
  buildTerrainGeometry,
  buildUtilityBotGlbBytes,
  generateWorldLayout,
  getModPack,
  type PieceKind,
  type PlayerState,
  type WorldContentPack,
  type WorldSimState
} from "@openagentsinc/worlds"

export interface RendererStatus {
  readonly backend: GpuBackendKind
  readonly botGlbLoaded: boolean
  readonly botTriangles: number
  readonly drawCalls: number
  readonly triangles: number
}

interface ScopedEntityRecord {
  readonly scope: Scope.Closeable
  readonly handle: EntityHandle
  readonly kindKey: string
}

const roleColor = (role: PlayerState["role"], isSelf: boolean, inHold: boolean): RgbaTuple => {
  if (inHold) return [0.95, 0.72, 0.2, 1.0]
  if (isSelf) return [0.22, 0.88, 0.96, 1.0]
  if (role === "owner") return [0.18, 0.78, 0.96, 1.0]
  if (role === "co_owner") return [0.96, 0.78, 0.22, 1.0]
  if (role === "moderator") return [0.76, 0.45, 0.96, 1.0]
  return [0.24, 0.88, 0.56, 1.0]
}

export class GameBuilderViewportRenderer {
  private readonly canvas: HTMLCanvasElement
  private runtime: ManagedRuntime.ManagedRuntime<World | GpuBackend, unknown> | null = null
  private assetScope: Scope.Closeable | null = null
  private shader: ShaderHandle | null = null
  private cameraEntity: EntityHandle | null = null

  private terrainScope: Scope.Closeable | null = null
  private terrainKey = ""
  private botEntity: EntityHandle | null = null
  private roverEntity: EntityHandle | null = null
  private botGeo: GeometryHandle | null = null
  private roverGeo: GeometryHandle | null = null
  private boulderGeo: GeometryHandle | null = null
  private crystalGeo: GeometryHandle | null = null
  private pieceGeos = new Map<PieceKind, GeometryHandle>()
  private avatarGeo: GeometryHandle | null = null

  private pieceEntities = new Map<string, ScopedEntityRecord>()
  private playerEntities = new Map<string, ScopedEntityRecord>()
  private animTime = 0
  private botBaseY = 0

  status: RendererStatus = {
    backend: "canvas2d",
    botGlbLoaded: false,
    botTriangles: 0,
    drawCalls: 0,
    triangles: 0
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
  }

  private readonly initEffect = Effect.fn("GameBuilderViewportRenderer.init")(function* (
    this: GameBuilderViewportRenderer,
    botGlbPath: string
  ) {
    const world: WorldService = yield* World
    const gpu: GpuBackendService = yield* GpuBackend
    const scope = yield* Scope.make()
    this.assetScope = scope

    yield* world.setAmbientLight(0.42)
    yield* world.setDirectionalLight({
      direction: [0.58, 0.85, 0.48],
      color: [1.0, 0.94, 0.86, 1.0],
      intensity: 1.15
    })

    const scoped = <A, E>(eff: Effect.Effect<A, E, Scope.Scope>) => Scope.provide(scope)(eff)

    this.shader = yield* scoped(gpu.compileShader("world-lit", DEFAULT_LIT_WGSL))
    this.cameraEntity = yield* scoped(
      world.spawnScoped({
        camera: {
          position: [0, 7, 13],
          target: [0, 1, 0],
          fovYDegrees: 52,
          near: 0.2,
          far: 220
        }
      })
    )

    for (const kind of PIECE_KINDS) {
      const geo = yield* scoped(gpu.uploadGeometry(buildPieceGeometry(kind)))
      this.pieceGeos.set(kind, geo)
    }

    this.roverGeo = yield* scoped(gpu.uploadGeometry(buildScoutRoverGeometry()))

    const boulderColor: RgbaTuple = [0.64, 0.31, 0.2, 1.0]
    this.boulderGeo = yield* scoped(
      gpu.uploadGeometry(
        BoxGeometry.create(1.1, 0.85, 1.0, [
          boulderColor,
          boulderColor,
          boulderColor,
          boulderColor,
          boulderColor,
          boulderColor
        ])
      )
    )

    const crystalColor: RgbaTuple = [0.22, 0.88, 0.95, 1.0]
    this.crystalGeo = yield* scoped(
      gpu.uploadGeometry(
        BoxGeometry.create(0.45, 1.5, 0.45, [
          crystalColor,
          crystalColor,
          crystalColor,
          crystalColor,
          crystalColor,
          crystalColor
        ])
      )
    )

    this.avatarGeo = yield* scoped(
      gpu.uploadGeometry(buildPlayerAvatarGeometry([0.92, 0.94, 0.98, 1.0]))
    )

    const resolvedBotUrl = /^https?:\/\//i.test(botGlbPath)
      ? botGlbPath
      : typeof window !== "undefined" &&
          window.location?.origin &&
          window.location.origin !== "null"
        ? `${window.location.origin}${botGlbPath.startsWith("/") ? botGlbPath : `/${botGlbPath}`}`
        : `http://localhost${botGlbPath.startsWith("/") ? botGlbPath : `/${botGlbPath}`}`

    const glbBytes = yield* Effect.gen(function*() {
      const http = yield* HttpClient.HttpClient
      const res = yield* http.execute(HttpClientRequest.get(resolvedBotUrl)).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false)
      )
      if (res.status < 200 || res.status >= 300) {
        return yield* Effect.fail(`HTTP ${res.status}`)
      }
      const ab = yield* res.arrayBuffer
      return new Uint8Array(ab)
    }).pipe(
      Effect.timeout(Duration.millis(3500)),
      Effect.provide(FetchHttpClient.layer),
      Effect.catch(() => Effect.sync(() => buildUtilityBotGlbBytes()))
    )

    const parsedBot = yield* parseGlbToGeometryData(glbBytes, botGlbPath)
    this.botGeo = yield* scoped(gpu.uploadGeometry(parsedBot.geometry))

    this.status = {
      backend: gpu.kind,
      botGlbLoaded: true,
      botTriangles: parsedBot.triangleCount,
      drawCalls: 0,
      triangles: 0
    }
    return this.status
  })

  private readonly syncTerrainEffect = Effect.fn("GameBuilderViewportRenderer.syncTerrain")(
    function* (
      this: GameBuilderViewportRenderer,
      seed: string,
      nightMode: boolean,
      generatorVersion: number
    ) {
      if (!this.shader) return
      const world: WorldService = yield* World
      const gpu: GpuBackendService = yield* GpuBackend
      const key = `${seed}:v${generatorVersion}:${nightMode ? "night" : "day"}`
      if (this.terrainKey === key) return
      this.terrainKey = key

      if (this.terrainScope) {
        yield* Scope.close(this.terrainScope, Exit.void)
        this.terrainScope = null
        this.botEntity = null
        this.roverEntity = null
      }

      const tScope = yield* Scope.make()
      this.terrainScope = tScope
      const scoped = <A, E>(eff: Effect.Effect<A, E, Scope.Scope>) => Scope.provide(tScope)(eff)

      const terrainGeo = yield* scoped(
        gpu.uploadGeometry(buildTerrainGeometry(seed, 32, 2, nightMode, generatorVersion))
      )
      yield* scoped(
        world.spawnScoped({
          transform: { position: [0, 0, 0] },
          mesh: {
            geometryHandleId: terrainGeo.id,
            shaderHandleId: this.shader.id,
            tint: [1, 1, 1, 1]
          }
        })
      )

      const gen = generateWorldLayout(seed, generatorVersion)
      for (const lm of gen.landmarks) {
        const geo =
          lm.kind === "boulder"
            ? this.boulderGeo
            : lm.kind === "crystal"
              ? this.crystalGeo
              : this.pieceGeos.get("solar_panel")
        if (!geo) continue
        yield* scoped(
          world.spawnScoped({
            transform: {
              position: [lm.x, lm.y + (lm.kind === "boulder" ? 0.35 * lm.scale : 0), lm.z],
              rotation: [0, lm.rotY, 0],
              scale: [lm.scale, lm.scale, lm.scale]
            },
            mesh: {
              geometryHandleId: geo.id,
              shaderHandleId: this.shader.id,
              tint: lm.kind === "solar_row" ? [1, 1, 1, 1] : lm.color
            }
          })
        )
      }

      if (this.botGeo) {
        this.botBaseY = gen.botPose.y
        this.botEntity = yield* scoped(
          world.spawnScoped({
            transform: {
              position: [gen.botPose.x, gen.botPose.y, gen.botPose.z],
              rotation: [0, gen.botPose.rotY, 0],
              scale: [1.15, 1.15, 1.15]
            },
            mesh: {
              geometryHandleId: this.botGeo.id,
              shaderHandleId: this.shader.id,
              tint: [1, 1, 1, 1]
            }
          })
        )
      }

      if (this.roverGeo) {
        this.roverEntity = yield* scoped(
          world.spawnScoped({
            transform: {
              position: [gen.roverPose.x, gen.roverPose.y, gen.roverPose.z],
              rotation: [0, gen.roverPose.rotY, 0]
            },
            mesh: {
              geometryHandleId: this.roverGeo.id,
              shaderHandleId: this.shader.id,
              tint: [1, 1, 1, 1]
            }
          })
        )
      }
    }
  )

  private readonly renderWorldEffect = Effect.fn("GameBuilderViewportRenderer.renderWorld")(
    function* (
      this: GameBuilderViewportRenderer,
      sim: WorldSimState,
      selfActorId: string,
      cameraYaw: number,
      cameraPitch: number,
      targetedPieceId: string | null,
      dtSec: number,
      contentPack: WorldContentPack,
      optimisticPieceIds?: ReadonlySet<string>
    ) {
      if (!this.shader || !this.cameraEntity) return
      const world: WorldService = yield* World
      const gpu: GpuBackendService = yield* GpuBackend
      this.animTime += dtSec

      const mod = getModPack(sim.manifest.modPackId, contentPack, sim.manifest.customModPacks)
      const clearColor: RgbaTuple = sim.manifest.nightMode ? [0.02, 0.03, 0.08, 1.0] : mod.skyTint
      yield* world.setClearColor(clearColor)
      yield* world.setAmbientLight(sim.manifest.nightMode ? 0.22 : 0.44)

      yield* this.syncTerrainEffect(
        sim.manifest.seed,
        sim.manifest.nightMode,
        sim.manifest.generatorVersion
      )

      if (this.botEntity) {
        const p = this.botEntity.getPosition()
        this.botEntity.setPosition(p[0], this.botBaseY + Math.sin(this.animTime * 2.4) * 0.06, p[2])
      }
      if (this.roverEntity) {
        this.roverEntity.setTint(mod.roverTint[0], mod.roverTint[1], mod.roverTint[2], 1.0)
      }

      const activePieceIds = new Set(Object.keys(sim.pieces))
      for (const [id, rec] of this.pieceEntities.entries()) {
        if (!activePieceIds.has(id)) {
          yield* Scope.close(rec.scope, Exit.void)
          this.pieceEntities.delete(id)
        }
      }
      for (const piece of Object.values(sim.pieces)) {
        let rec = this.pieceEntities.get(piece.id)
        if (!rec) {
          const geo = this.pieceGeos.get(piece.kind)
          if (!geo) continue
          const eScope = yield* Scope.make()
          const handle = yield* Scope.provide(eScope)(
            world.spawnScoped({
              transform: {
                position: [piece.x, piece.y, piece.z],
                rotation: [0, piece.rotY, 0]
              },
              mesh: {
                geometryHandleId: geo.id,
                shaderHandleId: this.shader.id,
                tint: [1, 1, 1, 1]
              }
            })
          )
          rec = { scope: eScope, handle, kindKey: piece.kind }
          this.pieceEntities.set(piece.id, rec)
        }
        rec.handle.setPosition(piece.x, piece.y, piece.z)
        if (optimisticPieceIds?.has(piece.id)) {
          const pulse = 0.88 + 0.08 * Math.sin(this.animTime * 8)
          rec.handle.setTint(pulse, 1.05, 1.2, 0.85)
        } else if (piece.id === targetedPieceId) {
          const pulse = 1.15 + 0.15 * Math.sin(this.animTime * 6)
          rec.handle.setTint(pulse, pulse, 1.35, 1.0)
        } else {
          rec.handle.setTint(1, 1, 1, 1)
        }
      }

      const activePlayerIds = new Set<string>()
      for (const player of Object.values(sim.players)) {
        if (!player.connected && !player.inReconnectHold) continue
        activePlayerIds.add(player.actorId)
        let rec = this.playerEntities.get(player.actorId)
        if (!rec && this.avatarGeo) {
          const pScope = yield* Scope.make()
          const handle = yield* Scope.provide(pScope)(
            world.spawnScoped({
              transform: { position: [player.x, player.y, player.z] },
              mesh: {
                geometryHandleId: this.avatarGeo.id,
                shaderHandleId: this.shader.id,
                tint: roleColor(player.role, player.actorId === selfActorId, player.inReconnectHold)
              }
            })
          )
          rec = { scope: pScope, handle, kindKey: "player" }
          this.playerEntities.set(player.actorId, rec)
        }
        if (rec) {
          rec.handle.setPosition(player.x, player.y, player.z)
          rec.handle.setRotation(0, player.yaw, 0)
          const c = roleColor(player.role, player.actorId === selfActorId, player.inReconnectHold)
          rec.handle.setTint(c[0], c[1], c[2], c[3])
        }
      }
      for (const [pid, rec] of this.playerEntities.entries()) {
        if (!activePlayerIds.has(pid)) {
          yield* Scope.close(rec.scope, Exit.void)
          this.playerEntities.delete(pid)
        }
      }

      const me = sim.players[selfActorId] ?? Object.values(sim.players)[0]
      const tx = me?.x ?? 0
      const ty = (me?.y ?? 0) + 1.35
      const tz = me?.z ?? 3.2
      const camDist = 9.5
      const horiz = Math.cos(cameraPitch) * camDist
      const camX = tx + Math.sin(cameraYaw) * horiz
      const camY = ty + Math.sin(cameraPitch) * camDist + 1.4
      const camZ = tz + Math.cos(cameraYaw) * horiz

      world.updateCamera(this.cameraEntity.id, {
        position: [camX, camY, camZ],
        target: [tx, ty, tz],
        fovYDegrees: 52,
        near: 0.2,
        far: 220
      })

      const aspect = this.canvas.width / Math.max(1, this.canvas.height)
      const snapshot = yield* world.stepFrame(dtSec, aspect)
      const rendered = yield* gpu.renderFrame(snapshot)
      this.status = {
        ...this.status,
        drawCalls: rendered.drawCalls,
        triangles: rendered.triangles
      }
    }
  )

  private readonly disposeScopesEffect = Effect.fn("GameBuilderViewportRenderer.disposeScopes")(
    function* (this: GameBuilderViewportRenderer) {
      if (this.terrainScope) {
        yield* Scope.close(this.terrainScope, Exit.void)
        this.terrainScope = null
      }
      for (const rec of this.pieceEntities.values()) {
        yield* Scope.close(rec.scope, Exit.void)
      }
      this.pieceEntities.clear()
      for (const rec of this.playerEntities.values()) {
        yield* Scope.close(rec.scope, Exit.void)
      }
      this.playerEntities.clear()
      if (this.assetScope) {
        yield* Scope.close(this.assetScope, Exit.void)
        this.assetScope = null
      }
    }
  )

  async init(botGlbPath = "/assets/bot.glb"): Promise<RendererStatus> {
    const rect = this.canvas.getBoundingClientRect()
    const width = Math.max(320, Math.min(1280, Math.round(rect.width || window.innerWidth || 960)))
    const height = Math.max(240, Math.min(800, Math.round(rect.height || window.innerHeight || 600)))
    this.canvas.width = width
    this.canvas.height = height

    const layer = Layer.merge(
      World.layer({ maxEntities: 512, clearColor: [0.16, 0.08, 0.06, 1.0] }),
      BrowserCanvasLayer(this.canvas as unknown as BrowserCanvasLike, { width, height })
    )
    const rt = ManagedRuntime.make(layer)
    this.runtime = rt
    return await rt.runPromise(this.initEffect(botGlbPath))
  }

  async renderWorld(
    sim: WorldSimState,
    selfActorId: string,
    cameraYaw: number,
    cameraPitch: number,
    targetedPieceId: string | null,
    dtSec: number,
    contentPack: WorldContentPack = DEFAULT_CONTENT_PACK,
    optimisticPieceIds?: ReadonlySet<string>
  ): Promise<void> {
    if (!this.runtime) return
    await this.runtime.runPromise(
      this.renderWorldEffect(
        sim,
        selfActorId,
        cameraYaw,
        cameraPitch,
        targetedPieceId,
        dtSec,
        contentPack,
        optimisticPieceIds
      )
    )
  }

  dispose(): void {
    const rt = this.runtime
    this.runtime = null
    if (!rt) return
    void rt.runPromise(this.disposeScopesEffect()).finally(() => rt.dispose())
  }
}
