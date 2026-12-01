export {
  AssetLoadError,
  GpuUnavailableError,
  OutOfVramError,
  ShaderCompileError,
  type Effect3dError
} from "./src/errors.ts"

export {
  mat4ComposeEulerTRS,
  mat4Create,
  mat4Identity,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  vec3Normalize,
  type RgbaTuple,
  type Vec3Tuple
} from "./src/math.ts"

export {
  BoxGeometry,
  DEFAULT_LIT_WGSL,
  VERTEX_FLOATS,
  VERTEX_STRIDE_BYTES,
  type GeometryData
} from "./src/geometry.ts"

export {
  World,
  type CameraSpec,
  type DrawPacket,
  type EntityHandle,
  type EntityId,
  type FrameCallback,
  type FrameState,
  type MeshComponent,
  type SceneSnapshot,
  type TransformInit,
  type WorldConfig,
  type WorldService
} from "./src/ecs.ts"

export {
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  GpuBackend,
  NativeHeadlessGpuLayer,
  NativeWgpuFfiLayer,
  encodePpm,
  renderAsciiPreview,
  validateWgslSource,
  type BrowserCanvasLike,
  type BrowserWebGpuOptions,
  type GeometryHandle,
  type GpuBackendConfig,
  type GpuBackendKind,
  type GpuBackendService,
  type NativeWgpuBinding,
  type RenderedFrame,
  type ShaderHandle,
  type WebGpuAdapterLike,
  type WebGpuBindGroupLayoutLike,
  type WebGpuBindGroupLike,
  type WebGpuBufferLike,
  type WebGpuCanvasContextLike,
  type WebGpuCommandEncoderLike,
  type WebGpuCompilationMessageLike,
  type WebGpuDeviceLike,
  type WebGpuNavigatorLike,
  type WebGpuQueueLike,
  type WebGpuRenderPassEncoderLike,
  type WebGpuRenderPipelineLike,
  type WebGpuShaderModuleLike,
  type WebGpuTextureLike,
  type WebGpuTextureViewLike
} from "./src/gpu.ts"

export {
  runFrames,
  startRenderLoop,
  stepAndRender,
  type LoopOptions
} from "./src/engine.ts"

export {
  AmbientLight,
  Box,
  Camera,
  DirectionalLight,
  Group,
  Mesh,
  ParentEntity,
  Scene,
  flattenChildren,
  onFrame,
  useFrame,
  type AmbientLightProps,
  type BlueprintChild,
  type BoxProps,
  type CameraProps,
  type DirectionalLightProps,
  type GroupProps,
  type MeshProps,
  type SceneBlueprint,
  type SceneProps
} from "./src/prefab.ts"
