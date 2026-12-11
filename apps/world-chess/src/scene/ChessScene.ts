/**
 * `@openagentsinc/effect-3d` 3D Chess World Scene Controller.
 *
 * Manages:
 *   - Effect v4 `ManagedRuntime` over `World` + `BrowserCanvasLayer` + `WebAudioLayer`
 *   - Procedural 8×8 board, 64 square tiles, ascension rails, and analytical `GridPlane`
 *   - Smooth piece animations (slide, parabolic Knight-leap, golden King Ascension)
 *   - 3D glowing stroke trajectories (cyan Queen rays + amber Knight leap arcs)
 *   - `CameraRig` damped spring orbit + 4 bookmarks + `screenPointToRay` square picking
 */

import { Effect, Exit, Layer, ManagedRuntime, Scope } from "effect"
import {
  AudioEngine,
  BrowserCanvasLayer,
  DEFAULT_LIT_WGSL,
  GpuBackend,
  GridPlane,
  WebAudioLayer,
  World,
  attachCameraControls,
  createCameraRig,
  screenPointToRay,
  startRenderLoop,
  stepCameraRig,
  type BrowserCanvasLike,
  type CameraBookmark,
  type CameraRigService,
  type EntityHandle,
  type GeometryHandle,
  type GpuBackendKind,
  type GridPlaneController,
  type RgbaTuple,
  type ShaderHandle,
  type StrokeBatch,
  type Vec3Tuple,
  type WorldService
} from "@openagentsinc/effect-3d"
import {
  fileOf,
  findRoyalSquare,
  getLegalReach,
  rankOf,
  squareOf,
  type ChessMove,
  type ChessPiece,
  type ChessState,
  type PieceColor,
  type PieceKind
} from "../chess/engine.ts"
import {
  buildBoardPedestalGeometry,
  buildChessPieceGeometry,
  buildHighlightPadGeometry,
  buildMonarchHaloGeometry,
  buildSquareTileGeometry
} from "./pieces.ts"

export const CAMERA_BOOKMARKS: ReadonlyArray<CameraBookmark> = [
  {
    id: "white",
    label: "White View",
    theta: 0.0,
    phi: 0.86,
    radius: 12.6,
    target: [1.1, 0.25, 0],
    fovYDegrees: 44
  },
  {
    id: "black",
    label: "Black View",
    theta: Math.PI,
    phi: 0.86,
    radius: 12.6,
    target: [-1.1, 0.25, 0],
    fovYDegrees: 44
  },
  {
    id: "overhead",
    label: "Tactical Top",
    theta: 0.0,
    phi: 0.24,
    radius: 13.8,
    target: [1.0, 0.0, 0],
    fovYDegrees: 42
  },
  {
    id: "hero",
    label: "Monarch Orbit",
    theta: 0.58,
    phi: 1.0,
    radius: 10.8,
    target: [0.8, 0.45, -0.8],
    fovYDegrees: 44
  }
]

const BOARD_SURFACE_Y = 0.05

/** Maps board square `(file 0..7, rank 0..7)` to 3D world `(x, y, z)`. */
export const squareToWorld = (sq: number, y = BOARD_SURFACE_Y): Vec3Tuple => {
  const f = fileOf(sq)
  const r = rankOf(sq)
  return [f - 3.5, y, 3.5 - r]
}

export const worldToSquare = (x: number, z: number): number | null => {
  const f = Math.floor(x + 4.0)
  const r = Math.floor(4.0 - z)
  if (f < 0 || f > 7 || r < 0 || r > 7) return null
  return squareOf(f, r)
}

interface PieceAnim {
  readonly from: Vec3Tuple
  readonly to: Vec3Tuple
  readonly isLeap: boolean
  readonly isAscension: boolean
  elapsed: number
  readonly duration: number
}

interface LivePieceEntity {
  readonly pieceId: string
  kind: PieceKind
  readonly color: PieceColor
  square: number
  readonly scope: Scope.Closeable
  readonly handle: EntityHandle
  haloScope?: Scope.Closeable | undefined
  haloHandle?: EntityHandle | undefined
  anim?: PieceAnim | undefined
}

export interface SceneTelemetry {
  readonly backend: GpuBackendKind
  readonly drawCalls: number
  readonly triangles: number
}

export interface ChessSceneOptions {
  readonly canvas: HTMLCanvasElement
  readonly onSquareClick: (sq: number) => void
  readonly onTelemetry?: ((telemetry: SceneTelemetry) => void) | undefined
}

type HighlightKind = "selected" | "slide" | "knight" | "capture" | "ascend" | "last"

const HIGHLIGHT_COLORS: Record<HighlightKind, RgbaTuple> = {
  selected: [0.18, 0.9, 1.0, 1.0],
  slide: [0.12, 0.68, 0.96, 1.0],
  knight: [0.98, 0.72, 0.16, 1.0],
  capture: [0.96, 0.26, 0.34, 1.0],
  ascend: [1.0, 0.88, 0.24, 1.0],
  last: [0.34, 0.52, 0.84, 1.0]
}

const CYAN_STROKE: RgbaTuple = [0.22, 0.88, 1.0, 0.95]
const AMBER_STROKE: RgbaTuple = [1.0, 0.74, 0.18, 0.98]
const GOLD_STROKE: RgbaTuple = [1.0, 0.9, 0.32, 1.0]
const CAPTURE_STROKE: RgbaTuple = [0.98, 0.32, 0.38, 0.95]

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3)

export class ChessSceneController {
  private readonly canvas: HTMLCanvasElement
  private readonly onSquareClick: (sq: number) => void
  private readonly onTelemetry: ((telemetry: SceneTelemetry) => void) | undefined

  private runtime: ManagedRuntime.ManagedRuntime<World | GpuBackend | AudioEngine, unknown> | null =
    null
  private world: WorldService | null = null
  private audio: AudioEngine["Service"] | null = null
  private rootScope: Scope.Closeable | null = null
  private shader: ShaderHandle | null = null
  private cameraRig: CameraRigService | null = null
  private gridPlane: GridPlaneController | null = null
  private strokeBatch: StrokeBatch | null = null

  private pieceGeos = new Map<string, GeometryHandle>()
  private haloGeos = new Map<PieceColor, GeometryHandle>()
  private highlightGeos = new Map<HighlightKind, GeometryHandle>()

  private livePieces = new Map<string, LivePieceEntity>()
  private highlightScopes: Array<Scope.Closeable> = []

  private currentState: ChessState | null = null
  private selectedSquare: number | null = null
  private showMonarchReach = false
  private animClock = 0
  private cleanupPointer: (() => void) | null = null
  private disposed = false

  constructor(options: ChessSceneOptions) {
    this.canvas = options.canvas
    this.onSquareClick = options.onSquareClick
    this.onTelemetry = options.onTelemetry
  }

  async init(): Promise<GpuBackendKind> {
    // Size canvas to crisp Retina resolution (capped at 2048px longest edge so HDR + bloom
    // targets stay well within GPU texture & VRAM limits even on ultra-wide 5K displays).
    const rect = this.canvas.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const rawW = Math.max(640, Math.round((rect.width || window.innerWidth) * dpr))
    const rawH = Math.max(400, Math.round((rect.height || window.innerHeight) * dpr))
    const maxEdge = 2048
    const scale = Math.min(1, maxEdge / Math.max(rawW, rawH))
    const initW = Math.max(320, Math.round(rawW * scale))
    const initH = Math.max(240, Math.round(rawH * scale))
    this.canvas.width = initW
    this.canvas.height = initH

    const appLayer = Layer.mergeAll(
      World.layer({ maxEntities: 512, clearColor: [0.02, 0.024, 0.036, 1.0] }),
      BrowserCanvasLayer(this.canvas as unknown as BrowserCanvasLike, {
        width: initW,
        height: initH,
        vramBudgetBytes: 256 * 1024 * 1024
      }),
      WebAudioLayer()
    )

    const runtime = ManagedRuntime.make(appLayer)
    this.runtime = runtime

    const { world, gpu, audio } = await runtime.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend
        const audio = yield* AudioEngine
        return { world, gpu, audio }
      })
    )

    this.world = world
    this.audio = audio

    const scope = await runtime.runPromise(Scope.make())
    this.rootScope = scope

    // Compile lit shader
    this.shader = await runtime.runPromise(
      gpu.compileShader("world-chess-lit", DEFAULT_LIT_WGSL).pipe(Scope.provide(scope))
    )

    // Configure lighting
    await runtime.runPromise(
      world.setDirectionalLight({
        direction: [0.48, 0.92, 0.56],
        color: [1.0, 0.98, 0.94, 1.0],
        intensity: 1.15
      })
    )
    await runtime.runPromise(world.setAmbientLight(0.45))

    // Spawn camera entity + damped spring rig
    const camHandle = await runtime.runPromise(
      world
        .spawnScoped({
          transform: { position: [0, 8.2, 9.4] },
          camera: {
            fovYDegrees: 44,
            near: 0.1,
            far: 180,
            target: [0, 0.25, 0]
          }
        })
        .pipe(Scope.provide(scope))
    )

    const rig = createCameraRig({
      theta: CAMERA_BOOKMARKS[0]!.theta,
      phi: CAMERA_BOOKMARKS[0]!.phi,
      radius: CAMERA_BOOKMARKS[0]!.radius,
      target: CAMERA_BOOKMARKS[0]!.target,
      fovYDegrees: 44,
      minRadius: 5.5,
      maxRadius: 24.0,
      minPhi: 0.14,
      maxPhi: 1.38,
      bookmarks: CAMERA_BOOKMARKS,
      world,
      cameraEntityId: camHandle.id
    })
    this.cameraRig = rig

    // Attach orbit/zoom/bookmark controls
    await runtime.runPromise(
      attachCameraControls(this.canvas, rig).pipe(Scope.provide(scope))
    )

    // Analytical GridPlane beneath the chess pedestal
    this.gridPlane = await runtime.runPromise(
      GridPlane({
        yOffset: -0.42,
        minorSpacing: 2.0,
        majorEvery: 4,
        minorLight: 0.14,
        majorLight: 0.32,
        fogStart: 8.0,
        fogEnd: 54.0,
        extent: 120.0,
        color: [0.24, 0.72, 0.88, 1.0]
      }).pipe(Scope.provide(scope))
    )

    // 3D Stroke batch for Queen rays, Knight parabolic leap arcs & Ascension beacons
    this.strokeBatch = await runtime.runPromise(
      world
        .createStrokeBatch({
          label: "chess-trajectories",
          maxSegments: 1024,
          space: "world3d"
        })
        .pipe(Scope.provide(scope))
    )

    // Build & upload static board pedestal + 64 square tiles
    const pedestalGeo = await runtime.runPromise(
      gpu.uploadGeometry(buildBoardPedestalGeometry()).pipe(Scope.provide(scope))
    )
    await runtime.runPromise(
      world
        .spawnScoped({
          transform: { position: [0, 0, 0] },
          mesh: { geometryHandleId: pedestalGeo.id, shaderHandleId: this.shader.id, tint: [1, 1, 1, 1] }
        })
        .pipe(Scope.provide(scope))
    )

    const lightTileGeo = await runtime.runPromise(
      gpu.uploadGeometry(buildSquareTileGeometry(true)).pipe(Scope.provide(scope))
    )
    const darkTileGeo = await runtime.runPromise(
      gpu.uploadGeometry(buildSquareTileGeometry(false)).pipe(Scope.provide(scope))
    )

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = squareOf(f, r)
        const isLight = (f + r) % 2 === 1
        const [wx, , wz] = squareToWorld(sq, 0)
        await runtime.runPromise(
          world
            .spawnScoped({
              transform: { position: [wx, 0.0, wz] },
              mesh: {
                geometryHandleId: isLight ? lightTileGeo.id : darkTileGeo.id,
                shaderHandleId: this.shader.id,
                tint: [1, 1, 1, 1]
              }
            })
            .pipe(Scope.provide(scope))
        )
      }
    }

    // Pre-upload all piece geometries & highlight pads
    const kinds: ReadonlyArray<PieceKind> = [
      "pawn",
      "knight",
      "bishop",
      "rook",
      "queen",
      "king",
      "monarch"
    ]
    for (const color of ["white", "black"] as const) {
      for (const kind of kinds) {
        const handle = await runtime.runPromise(
          gpu.uploadGeometry(buildChessPieceGeometry(kind, color)).pipe(Scope.provide(scope))
        )
        this.pieceGeos.set(`${color}:${kind}`, handle)
      }
      const haloHandle = await runtime.runPromise(
        gpu.uploadGeometry(buildMonarchHaloGeometry(color)).pipe(Scope.provide(scope))
      )
      this.haloGeos.set(color, haloHandle)
    }

    for (const kind of ["selected", "slide", "knight", "capture", "ascend", "last"] as const) {
      const handle = await runtime.runPromise(
        gpu.uploadGeometry(buildHighlightPadGeometry(HIGHLIGHT_COLORS[kind])).pipe(Scope.provide(scope))
      )
      this.highlightGeos.set(kind, handle)
    }

    // Register per-frame update callback (camera spring, piece animations, halo rotation, strokes)
    await runtime.runPromise(
      world
        .onFrame((frame) => {
          this.onFrame(frame.dt)
        })
        .pipe(Scope.provide(scope))
    )

    // Bind canvas click picking (distinguishing click vs orbit drag)
    this.bindSquarePicking()

    // Start scoped render loop
    let lastReport = -1000
    await runtime.runPromise(
      startRenderLoop({
        maxFps: 60,
        onFrameRendered: (rendered) => {
          const now = performance.now()
          if (this.onTelemetry && now - lastReport > 250) {
            lastReport = now
            this.onTelemetry({
              backend: rendered.backend,
              drawCalls: rendered.drawCalls,
              triangles: rendered.triangles
            })
          }
        }
      }).pipe(Scope.provide(scope))
    )

    return gpu.kind
  }

  private bindSquarePicking(): void {
    let downX = 0
    let downY = 0
    let pointerDown = false

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return
      pointerDown = true
      downX = ev.clientX
      downY = ev.clientY
    }

    const onPointerUp = (ev: PointerEvent) => {
      if (!pointerDown || ev.button !== 0) return
      pointerDown = false
      const dist = Math.hypot(ev.clientX - downX, ev.clientY - downY)
      if (dist > 6) return // Was a camera orbit drag

      const sq = this.pickSquareAtClientPoint(ev.clientX, ev.clientY)
      if (sq !== null) {
        this.onSquareClick(sq)
      }
    }

    this.canvas.addEventListener("pointerdown", onPointerDown)
    this.canvas.addEventListener("pointerup", onPointerUp)
    this.cleanupPointer = () => {
      this.canvas.removeEventListener("pointerdown", onPointerDown)
      this.canvas.removeEventListener("pointerup", onPointerUp)
    }
  }

  private pickSquareAtClientPoint(clientX: number, clientY: number): number | null {
    if (!this.world) return null
    const snap = this.world.getLastSnapshot()
    if (!snap) return null

    const rect = this.canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const localX = clientX - rect.left
    const localY = clientY - rect.top

    const ray = screenPointToRay(snap, localX, localY, rect.width, rect.height)
    if (!ray) return null

    // Intersect ray with board plane y = BOARD_SURFACE_Y
    if (Math.abs(ray.direction[1]) < 1e-5) return null
    const t = (BOARD_SURFACE_Y - ray.origin[1]) / ray.direction[1]
    if (t <= 0) return null

    const hitX = ray.origin[0] + ray.direction[0] * t
    const hitZ = ray.origin[2] + ray.direction[2] * t
    return worldToSquare(hitX, hitZ)
  }

  private onFrame(dt: number): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt))
    this.animClock += safeDt

    if (this.cameraRig) {
      stepCameraRig(this.cameraRig, safeDt)
    }

    // Animate moving pieces & Monarch floating halos
    for (const live of this.livePieces.values()) {
      if (live.anim) {
        live.anim.elapsed += safeDt
        const rawT = Math.min(1, live.anim.elapsed / live.anim.duration)
        const t = easeOutCubic(rawT)
        const x = live.anim.from[0] + (live.anim.to[0] - live.anim.from[0]) * t
        const z = live.anim.from[2] + (live.anim.to[2] - live.anim.from[2]) * t
        let y = live.anim.from[1] + (live.anim.to[1] - live.anim.from[1]) * t

        if (live.anim.isLeap) {
          // Parabolic Knight-leap arc over intervening pieces
          y += Math.sin(Math.PI * rawT) * 1.75
        } else if (live.anim.isAscension) {
          // Dramatic rising golden spiral on King -> Monarch Ascension
          y += Math.sin(Math.PI * rawT) * 1.2
          live.handle.setRotation(0, rawT * Math.PI * 2, 0)
        }

        live.handle.setPosition(x, y, z)
        if (live.haloHandle) {
          live.haloHandle.setPosition(x, y + 1.78 + Math.sin(this.animClock * 3.0) * 0.06, z)
        }

        if (rawT >= 1) {
          live.handle.setPosition(live.anim.to[0], live.anim.to[1], live.anim.to[2])
          live.handle.setRotation(0, 0, 0)
          live.anim = undefined
        }
      } else if (live.haloHandle) {
        const [wx, wy, wz] = squareToWorld(live.square)
        live.haloHandle.setPosition(wx, wy + 1.78 + Math.sin(this.animClock * 3.0) * 0.06, wz)
        live.haloHandle.setRotation(
          Math.PI * 0.5,
          this.animClock * 1.6,
          Math.sin(this.animClock * 1.1) * 0.22
        )
      }
    }

    // Rebuild 3D glowing stroke trajectories
    this.rebuildStrokes()
  }

  private rebuildStrokes(): void {
    if (!this.strokeBatch || !this.currentState) return
    const writer = this.strokeBatch.writer
    writer.reset()

    const pushArc = (
      fromSq: number,
      toSq: number,
      peakY: number,
      rgba: RgbaTuple,
      segments = 14,
      corePx = 2.0,
      glowPx = 6.0
    ) => {
      const a = squareToWorld(fromSq, BOARD_SURFACE_Y + 0.16)
      const b = squareToWorld(toSq, BOARD_SURFACE_Y + 0.16)
      let prev: Vec3Tuple = a
      for (let i = 1; i <= segments; i++) {
        const t = i / segments
        const cur: Vec3Tuple = [
          a[0] + (b[0] - a[0]) * t,
          BOARD_SURFACE_Y + 0.16 + Math.sin(Math.PI * t) * peakY,
          a[2] + (b[2] - a[2]) * t
        ]
        writer.push({
          ax: prev[0],
          ay: prev[1],
          az: prev[2],
          bx: cur[0],
          by: cur[1],
          bz: cur[2],
          rgba,
          corePx,
          glowPx,
          lightA: 1.2,
          lightB: 1.2,
          mode: "solid",
          space: "world3d"
        })
        prev = cur
      }
    }

    const pushRay = (
      fromSq: number,
      toSq: number,
      rgba: RgbaTuple,
      corePx = 1.8,
      glowPx = 5.5
    ) => {
      const a = squareToWorld(fromSq, BOARD_SURFACE_Y + 0.14)
      const b = squareToWorld(toSq, BOARD_SURFACE_Y + 0.14)
      writer.push({
        ax: a[0],
        ay: a[1],
        az: a[2],
        bx: b[0],
        by: b[1],
        bz: b[2],
        rgba,
        corePx,
        glowPx,
        lightA: 1.1,
        lightB: 1.3,
        mode: "pulse",
        pulsePhase: (this.animClock * 0.8) % 1,
        space: "world3d"
      })
    }

    // 1. Last move trajectory
    const last = this.currentState.lastMove
    if (last) {
      if (last.ascendsKing) {
        pushRay(last.from, last.to, GOLD_STROKE, 2.6, 8.5)
        // Vertical golden Ascension beacon
        const dest = squareToWorld(last.to, BOARD_SURFACE_Y)
        writer.push({
          ax: dest[0],
          ay: BOARD_SURFACE_Y + 0.1,
          az: dest[2],
          bx: dest[0],
          by: BOARD_SURFACE_Y + 3.4,
          bz: dest[2],
          rgba: GOLD_STROKE,
          corePx: 2.8,
          glowPx: 12.0,
          lightA: 1.5,
          lightB: 0.25,
          mode: "pulse",
          pulsePhase: (this.animClock * 1.2) % 1,
          space: "world3d"
        })
      } else if (last.moveStyle === "knight-leap") {
        pushArc(last.from, last.to, 1.85, AMBER_STROKE, 16, 2.4, 7.5)
      } else {
        pushRay(last.from, last.to, last.captured ? CAPTURE_STROKE : CYAN_STROKE, 2.2, 6.5)
      }
    }

    // 2. Selected piece reach OR Demo Monarch Reach overlay
    let reachSq: number | null = this.selectedSquare
    if (reachSq === null && this.showMonarchReach) {
      const whiteRoyal = findRoyalSquare(this.currentState.board, "white")
      if (whiteRoyal >= 0 && this.currentState.board[whiteRoyal]?.kind === "monarch") {
        reachSq = whiteRoyal
      } else {
        const blackRoyal = findRoyalSquare(this.currentState.board, "black")
        if (blackRoyal >= 0 && this.currentState.board[blackRoyal]?.kind === "monarch") {
          reachSq = blackRoyal
        }
      }
    }

    if (reachSq !== null) {
      const piece = this.currentState.board[reachSq]
      if (piece) {
        const tempState: ChessState =
          piece.color === this.currentState.turn
            ? this.currentState
            : { ...this.currentState, turn: piece.color }
        const reach = getLegalReach(tempState, reachSq)

        // Draw Knight-leap parabolic arcs in radiant amber
        for (const toSq of reach.knightSquares) {
          pushArc(reachSq, toSq, 1.35, AMBER_STROKE, 10, 1.5, 4.6)
        }

        // Draw Queen-ray beams in crisp cyan
        if (
          piece.kind === "monarch" ||
          piece.kind === "queen" ||
          piece.kind === "rook" ||
          piece.kind === "bishop"
        ) {
          for (const toSq of reach.slideSquares) {
            pushRay(reachSq, toSq, CYAN_STROKE, 1.2, 3.8)
          }
        }
      }
    }
  }

  async syncState(
    state: ChessState,
    selectedSquare: number | null,
    options?: { readonly animateMove?: ChessMove | null; readonly showMonarchReach?: boolean }
  ): Promise<void> {
    if (!this.runtime || !this.world || !this.shader) return
    this.currentState = state
    this.selectedSquare = selectedSquare
    if (options?.showMonarchReach !== undefined) {
      this.showMonarchReach = options.showMonarchReach
    }

    const animMove = options?.animateMove ?? null
    const seenIds = new Set<string>()

    // 1. Upsert all pieces currently on the board
    for (let sq = 0; sq < 64; sq++) {
      const piece = state.board[sq]
      if (!piece) continue
      seenIds.add(piece.id)

      const existing = this.livePieces.get(piece.id)
      const targetPos = squareToWorld(sq)

      if (existing) {
        const oldSq = existing.square
        const kindChanged = existing.kind !== piece.kind

        if (kindChanged) {
          await this.despawnPiece(piece.id)
          const spawned = await this.spawnPiece(piece, sq)
          if (animMove && animMove.pieceId === piece.id) {
            spawned.anim = {
              from: squareToWorld(animMove.from),
              to: targetPos,
              isLeap: false,
              isAscension: animMove.ascendsKing === true,
              elapsed: 0,
              duration: animMove.ascendsKing ? 0.85 : 0.36
            }
          }
        } else if (oldSq !== sq) {
          existing.square = sq
          if (animMove && animMove.pieceId === piece.id) {
            existing.anim = {
              from: squareToWorld(animMove.from),
              to: targetPos,
              isLeap: animMove.moveStyle === "knight-leap",
              isAscension: animMove.ascendsKing === true,
              elapsed: 0,
              duration: animMove.moveStyle === "knight-leap" ? 0.48 : 0.32
            }
          } else {
            existing.anim = undefined
            existing.handle.setPosition(targetPos[0], targetPos[1], targetPos[2])
            if (existing.haloHandle) {
              existing.haloHandle.setPosition(targetPos[0], targetPos[1] + 1.78, targetPos[2])
            }
          }
        }
      } else {
        await this.spawnPiece(piece, sq)
      }
    }

    // 2. Despawn captured / removed pieces
    for (const id of [...this.livePieces.keys()]) {
      if (!seenIds.has(id)) {
        await this.despawnPiece(id)
      }
    }

    // 3. Trigger GridPlane pulse rings & synth audio on move events
    if (animMove) {
      const dest = squareToWorld(animMove.to)
      if (animMove.ascendsKing) {
        this.gridPlane?.triggerPulseRing(dest[0], dest[2], GOLD_STROKE, {
          endRadius: 14,
          durationSec: 1.4
        })
        this.gridPlane?.triggerPulseRing(dest[0], dest[2], CYAN_STROKE, {
          endRadius: 8,
          durationSec: 0.9
        })
        this.playCue("achievement")
      } else if (state.status === "checkmate") {
        this.gridPlane?.triggerPulseRing(dest[0], dest[2], GOLD_STROKE, {
          endRadius: 16,
          durationSec: 1.5
        })
        this.playCue("achievement")
      } else if (animMove.captured) {
        this.gridPlane?.triggerPulseRing(dest[0], dest[2], CAPTURE_STROKE, {
          endRadius: 6,
          durationSec: 0.7
        })
        this.playCue("impact")
      } else if (animMove.moveStyle === "knight-leap") {
        this.playCue("jump")
      } else {
        this.playCue("ui_click")
      }
    }

    // 4. Rebuild square highlight pads
    await this.rebuildHighlights(state, selectedSquare)
  }

  private playCue(cue: "ui_click" | "jump" | "impact" | "achievement"): void {
    if (!this.runtime || !this.audio) return
    void this.runtime.runPromise(
      this.audio
        .play({
          cue,
          bus: "sfx",
          provenance: "procedural-synth",
          gain: cue === "achievement" ? 0.35 : 0.22
        })
        .pipe(Effect.ignore)
    )
  }

  private async spawnPiece(piece: ChessPiece, sq: number): Promise<LivePieceEntity> {
    const runtime = this.runtime!
    const world = this.world!
    const shader = this.shader!
    const geo = this.pieceGeos.get(`${piece.color}:${piece.kind}`)!
    const pos = squareToWorld(sq)

    const pieceScope = await runtime.runPromise(Scope.make())
    const handle = await runtime.runPromise(
      world
        .spawnScoped({
          transform: { position: pos },
          mesh: { geometryHandleId: geo.id, shaderHandleId: shader.id, tint: [1, 1, 1, 1] }
        })
        .pipe(Scope.provide(pieceScope))
    )

    const record: LivePieceEntity = {
      pieceId: piece.id,
      kind: piece.kind,
      color: piece.color,
      square: sq,
      scope: pieceScope,
      handle
    }

    if (piece.kind === "monarch") {
      const haloGeo = this.haloGeos.get(piece.color)!
      const haloScope = await runtime.runPromise(Scope.make())
      const haloHandle = await runtime.runPromise(
        world
          .spawnScoped({
            transform: {
              position: [pos[0], pos[1] + 1.78, pos[2]],
              rotation: [Math.PI * 0.5, 0, 0]
            },
            mesh: { geometryHandleId: haloGeo.id, shaderHandleId: shader.id, tint: [1, 1, 1, 1] }
          })
          .pipe(Scope.provide(haloScope))
      )
      record.haloScope = haloScope
      record.haloHandle = haloHandle
    }

    this.livePieces.set(piece.id, record)
    return record
  }

  private async despawnPiece(pieceId: string): Promise<void> {
    const existing = this.livePieces.get(pieceId)
    if (!existing || !this.runtime) return
    this.livePieces.delete(pieceId)
    await this.runtime.runPromise(Scope.close(existing.scope, Exit.void).pipe(Effect.ignore))
    if (existing.haloScope) {
      await this.runtime.runPromise(Scope.close(existing.haloScope, Exit.void).pipe(Effect.ignore))
    }
  }

  private async rebuildHighlights(state: ChessState, selectedSq: number | null): Promise<void> {
    if (!this.runtime || !this.world || !this.shader) return

    for (const sc of this.highlightScopes) {
      await this.runtime.runPromise(Scope.close(sc, Exit.void).pipe(Effect.ignore))
    }
    this.highlightScopes = []

    const pads = new Map<number, HighlightKind>()

    if (state.lastMove) {
      pads.set(state.lastMove.from, "last")
      pads.set(state.lastMove.to, state.lastMove.ascendsKing ? "ascend" : "last")
    }

    let reachSource = selectedSq
    if (reachSource === null && this.showMonarchReach) {
      const wRoyal = findRoyalSquare(state.board, "white")
      if (wRoyal >= 0 && state.board[wRoyal]?.kind === "monarch") reachSource = wRoyal
      else {
        const bRoyal = findRoyalSquare(state.board, "black")
        if (bRoyal >= 0 && state.board[bRoyal]?.kind === "monarch") reachSource = bRoyal
      }
    }

    if (reachSource !== null) {
      const piece = state.board[reachSource]
      if (piece) {
        const tempState: ChessState =
          piece.color === state.turn ? state : { ...state, turn: piece.color }
        const reach = getLegalReach(tempState, reachSource)
        for (const sq of reach.slideSquares) pads.set(sq, "slide")
        for (const sq of reach.knightSquares) pads.set(sq, "knight")
        for (const sq of reach.captureSquares) pads.set(sq, "capture")
        for (const sq of reach.ascendSquares) pads.set(sq, "ascend")
      }
      if (selectedSq !== null) {
        pads.set(selectedSq, "selected")
      }
    }

    for (const [sq, kind] of pads) {
      const geo = this.highlightGeos.get(kind)!
      const [wx, , wz] = squareToWorld(sq, 0.048)
      const sc = await this.runtime.runPromise(Scope.make())
      await this.runtime.runPromise(
        this.world
          .spawnScoped({
            transform: { position: [wx, 0.048, wz] },
            mesh: { geometryHandleId: geo.id, shaderHandleId: this.shader.id, tint: [1, 1, 1, 1] }
          })
          .pipe(Scope.provide(sc))
      )
      this.highlightScopes.push(sc)
    }
  }

  flyToBookmark(id: string): void {
    this.cameraRig?.flyTo(id, { durationMs: 520 })
  }

  setShowMonarchReach(show: boolean): void {
    this.showMonarchReach = show
    if (this.currentState) {
      void this.rebuildHighlights(this.currentState, this.selectedSquare)
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.cleanupPointer?.()
    if (this.runtime && this.rootScope) {
      await this.runtime.runPromise(Scope.close(this.rootScope, Exit.void).pipe(Effect.ignore))
      await this.runtime.dispose()
    }
  }
}
