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

const buildIntrinsic = (tag: IntrinsicTag, props: Record<string, unknown>): JsxBlueprint => {
  switch (tag) {
    case "scene":
      return Scene(props as unknown as SceneProps)
    case "group":
      return Group(props as unknown as GroupProps)
    case "camera":
      return Camera(props as unknown as CameraProps)
    case "ambientLight":
      return AmbientLight(props as unknown as AmbientLightProps)
    case "directionalLight":
      return DirectionalLight(props as unknown as DirectionalLightProps)
    case "mesh":
      return Mesh(props as unknown as MeshProps)
    case "box":
      return Box(props as unknown as BoxProps)
    case "tensor-matrix":
      return TensorMatrix(props as unknown as TensorMatrixProps)
    case "expert-field":
      return ExpertField(props as unknown as ExpertFieldProps)
    case "attention-arcs":
      return AttentionArcs(props as unknown as AttentionArcsProps)
    case "ring-cylinder":
      return RingCylinder(props as unknown as RingCylinderProps)
    case "bar-spectrum":
      return BarSpectrum(props as unknown as BarSpectrumProps)
    case "grid-plane":
      return GridPlane(props as unknown as GridPlaneProps)
    case "monolith":
      return MonolithBox(props as unknown as MonolithBoxProps)
    case "pylon":
      return PylonMesh(props as unknown as PylonMeshProps)
    case "node-graph":
      return NodeGraph(props as unknown as NodeGraphProps)
    case "data-conduit":
      return DataConduit(props as unknown as DataConduitProps)
    case "hudOverlay":
      return HudOverlay(props as unknown as HudOverlayProps)
    case "hudFrame":
      return HudFrame(props as unknown as HudFrameProps)
    case "reticle":
      return Reticle(props as unknown as ReticleProps)
    case "telemetryTrace":
      return TelemetryTrace(props as unknown as TelemetryTraceProps)
    case "segmentedMeter":
      return SegmentedMeter(props as unknown as SegmentedMeterProps)
    case "leaderCallout":
      return LeaderCallout(props as unknown as LeaderCalloutProps)
    case "advisoryBanner":
      return AdvisoryBanner(props as unknown as AdvisoryBannerProps)
    case "msdfText":
      return MsdfText(props as unknown as MsdfTextProps)
  }
}

export const jsx = <T extends IntrinsicTag | ComponentFn<any>>(
  type: T,
  props: T extends IntrinsicTag
    ? IntrinsicElementsMap[T]
    : T extends ComponentFn<infer P>
      ? P
      : Record<string, unknown>,
  _key?: string | number
): JsxBlueprint => {
  if (typeof type === "function") {
    return type(props)
  }
  return buildIntrinsic(type as IntrinsicTag, (props ?? {}) as Record<string, unknown>)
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
