import { Effect, Scope } from "effect"
import type { EntityHandle, World } from "./ecs.ts"
import type { Effect3dError } from "./errors.ts"
import type { GpuBackend } from "./gpu.ts"
import {
  AdvisoryBanner,
  AmbientLight,
  Box,
  Camera,
  DirectionalLight,
  Group,
  HudFrame,
  HudOverlay,
  LeaderCallout,
  Mesh,
  MsdfText,
  Reticle,
  Scene,
  SegmentedMeter,
  TelemetryTrace,
  flattenChildren,
  type AdvisoryBannerProps,
  type AmbientLightProps,
  type BlueprintChild,
  type BoxProps,
  type CameraProps,
  type DirectionalLightProps,
  type GroupProps,
  type HudFrameProps,
  type HudOverlayProps,
  type LeaderCalloutProps,
  type MeshProps,
  type MsdfTextProps,
  type ReticleProps,
  type SceneBlueprint,
  type SceneProps,
  type SegmentedMeterProps,
  type TelemetryTraceProps
} from "./prefab.ts"
import {
  AttentionArcs,
  BarSpectrum,
  ExpertField,
  RingCylinder,
  TensorMatrix,
  type AttentionArcsProps,
  type BarSpectrumProps,
  type ExpertFieldProps,
  type RingCylinderProps,
  type TensorMatrixProps
} from "./prefabs/tensor-viz.ts"
import { GridPlane, type GridPlaneProps } from "./prefabs/grid-plane.ts"
import { MonolithBox, type MonolithBoxProps } from "./prefabs/monolith.ts"
import {
  DataConduit,
  NodeGraph,
  type DataConduitProps,
  type NodeGraphProps
} from "./prefabs/node-graph.ts"
import { PylonMesh, type PylonMeshProps } from "./prefabs/pylon.ts"

export type JsxBlueprint = SceneBlueprint<unknown, Effect3dError, World | GpuBackend | Scope.Scope>

export interface IntrinsicElementsMap {
  scene: SceneProps
  group: GroupProps
  camera: CameraProps
  ambientLight: AmbientLightProps
  directionalLight: DirectionalLightProps
  mesh: MeshProps
  box: BoxProps
  "tensor-matrix": TensorMatrixProps
  "expert-field": ExpertFieldProps
  "attention-arcs": AttentionArcsProps
  "ring-cylinder": RingCylinderProps
  "bar-spectrum": BarSpectrumProps
  "grid-plane": GridPlaneProps
  monolith: MonolithBoxProps
  pylon: PylonMeshProps
  "node-graph": NodeGraphProps
  "data-conduit": DataConduitProps
  hudOverlay: HudOverlayProps
  hudFrame: HudFrameProps
  reticle: ReticleProps
  telemetryTrace: TelemetryTraceProps
  segmentedMeter: SegmentedMeterProps
  leaderCallout: LeaderCalloutProps
  advisoryBanner: AdvisoryBannerProps
  msdfText: MsdfTextProps
}

export type IntrinsicTag = keyof IntrinsicElementsMap

export type ComponentFn<P = Record<string, unknown>> = (props: P) => JsxBlueprint

export const Fragment = (props: {
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}): JsxBlueprint =>
  Effect.gen(function* () {
    for (const child of flattenChildren(props.children)) {
      yield* child
    }
  })

type IntrinsicBuilderMap = {
  readonly [K in IntrinsicTag]: (props: IntrinsicElementsMap[K]) => JsxBlueprint
}

const INTRINSIC_BUILDERS: IntrinsicBuilderMap = {
  scene: Scene,
  group: Group,
  camera: Camera,
  ambientLight: AmbientLight,
  directionalLight: DirectionalLight,
  mesh: Mesh,
  box: Box,
  "tensor-matrix": TensorMatrix,
  "expert-field": ExpertField,
  "attention-arcs": AttentionArcs,
  "ring-cylinder": RingCylinder,
  "bar-spectrum": BarSpectrum,
  "grid-plane": GridPlane,
  monolith: MonolithBox,
  pylon: PylonMesh,
  "node-graph": NodeGraph,
  "data-conduit": DataConduit,
  hudOverlay: HudOverlay,
  hudFrame: HudFrame,
  reticle: Reticle,
  telemetryTrace: TelemetryTrace,
  segmentedMeter: SegmentedMeter,
  leaderCallout: LeaderCallout,
  advisoryBanner: AdvisoryBanner,
  msdfText: MsdfText
}

const buildIntrinsic = <K extends IntrinsicTag>(
  tag: K,
  props: IntrinsicElementsMap[K]
): JsxBlueprint => INTRINSIC_BUILDERS[tag](props)

export function jsx<K extends IntrinsicTag>(
  type: K,
  props: IntrinsicElementsMap[K],
  _key?: string | number
): JsxBlueprint
export function jsx<P>(
  type: ComponentFn<P>,
  props: P,
  _key?: string | number
): JsxBlueprint
export function jsx<K extends IntrinsicTag>(
  type: K | ComponentFn<IntrinsicElementsMap[K]>,
  props: IntrinsicElementsMap[K],
  _key?: string | number
): JsxBlueprint {
  if (typeof type === "function") {
    return type(props)
  }
  return buildIntrinsic(type, props)
}

export const jsxs = jsx
export const jsxDEV = jsx

export namespace JSX {
  export type Element = Effect.Effect<
    EntityHandle | void | unknown,
    Effect3dError,
    World | GpuBackend | Scope.Scope
  >
  export interface ElementChildrenAttribute {
    children: {}
  }
  export interface IntrinsicElements extends IntrinsicElementsMap {}
}
