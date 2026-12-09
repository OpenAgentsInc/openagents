// Firm reason: 6 (Shared Effect 3D types, camera bookmarks, and entity picking contracts for the 5-mode Behavioral Surgery 3D Studio).
import type {
  CameraBookmark,
  EntityId,
  GpuBackendKind,
  PickableBounds,
  RenderedFrame,
  Vec3Tuple
} from "@openagentsinc/effect-3d"
import type {
  SurgeryStudioSnapshot,
  SurgeryViewerAccent,
  SurgeryVizMode
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"

export interface SurgeryCalloutSummary {
  readonly subtitle: string
  readonly line1: string
  readonly line2: string
}

export interface SurgerySelectableEntity {
  readonly key: string
  readonly entityId: EntityId
  readonly mode: SurgeryVizMode
  readonly layerIndex?: number | undefined
  readonly armId?: "arm1_base" | "arm2_spellbreaker" | "arm3_psionic" | undefined
  readonly gateNumber?: number | undefined
  readonly stageId?: string | undefined
  readonly label: string
  readonly anchor: Vec3Tuple
  readonly bounds: PickableBounds
  readonly summarize: (snap: SurgeryStudioSnapshot) => SurgeryCalloutSummary
}

export const SURGERY_CAMERA_BOOKMARKS: ReadonlyArray<CameraBookmark> = [
  {
    id: "surface",
    label: "Surface",
    theta: 0.54,
    phi: 0.96,
    radius: 17.8,
    target: [1.6, 0.55, -0.3],
    fovYDegrees: 42
  },
  {
    id: "projection",
    label: "Projection",
    theta: -0.62,
    phi: 0.98,
    radius: 10.6,
    target: [-11.8, 0.9, -0.6],
    fovYDegrees: 40
  },
  {
    id: "pipeline",
    label: "Pipeline",
    theta: 0.14,
    phi: 0.94,
    radius: 14.2,
    target: [0.0, 0.7, -14.4],
    fovYDegrees: 42
  },
  {
    id: "gates",
    label: "Gates",
    theta: 0.64,
    phi: 0.92,
    radius: 11.4,
    target: [12.5, 0.85, 0.0],
    fovYDegrees: 40
  },
  {
    id: "arms",
    label: "Arms",
    theta: 0.22,
    phi: 1.0,
    radius: 13.6,
    target: [0.0, 1.05, 13.0],
    fovYDegrees: 42
  }
]

export const surgeryModeToBookmarkIndex = (mode: SurgeryVizMode): number => {
  switch (mode) {
    case "surface":
      return 0
    case "projection":
      return 1
    case "pipeline":
      return 2
    case "gates":
      return 3
    case "arms":
      return 4
  }
}

export const bookmarkIndexToSurgeryMode = (idx: number): SurgeryVizMode => {
  switch (idx) {
    case 1:
      return "projection"
    case 2:
      return "pipeline"
    case 3:
      return "gates"
    case 4:
      return "arms"
    default:
      return "surface"
  }
}

export interface SurgerySceneDiagnostics {
  readonly backend: "webgpu" | "canvas2d" | "headless"
  readonly rawBackendKind: GpuBackendKind
  readonly mode: SurgeryVizMode
  readonly accentMode: SurgeryViewerAccent
  readonly frozen: boolean
  readonly selectedLayer: number
  readonly selectedArmId: "arm1_base" | "arm2_spellbreaker" | "arm3_psionic"
  readonly drawCalls: number
  readonly triangles: number
  readonly strokeSegments: number
  readonly instanceCount: number
  readonly hudQuads: number
  readonly vramBytes: number
  readonly frameCount: number
}

export interface MountedSurgeryVizScene {
  readonly dispose: () => Promise<void>
  readonly setSnapshot: (snapshot: SurgeryStudioSnapshot) => void
  readonly setMode: (mode: SurgeryVizMode, instant?: boolean) => void
  readonly setSelectedLayer: (layerIndex: number) => void
  readonly setAccentMode: (accent: SurgeryViewerAccent) => void
  readonly setFrozen: (frozen: boolean) => void
  readonly setShowLabels: (show: boolean) => void
  readonly resizeNow: () => void
  readonly stepFrame: (dtSec?: number) => RenderedFrame | null
  readonly getDiagnostics: () => SurgerySceneDiagnostics
}
