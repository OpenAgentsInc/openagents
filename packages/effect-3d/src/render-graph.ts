import type { RgbaTuple } from "./math.ts"
import { smoothstep } from "./stroke.ts"

/**
 * Declarative multi-pass HDR WebGPU RenderGraph, quadratic-knee bloom, exponential tone mapping,
 * straight-alpha HUD overlay, and on-demand `r32uint` picking shaders for `@openagentsinc/effect-3d`.
 *
 * Bloom & display tone response formulas match `metaverse/engine/render/shade/post.coax` exactly:
 *   - `bloomShare(lum, threshold=0.85, knee=0.25)` (`metaverse_style_bloom_share`)
 *   - `bloomMix(c, bloom, amount=0.28)` (`metaverse_style_bloom_mix`)
 *   - `tonemapExponential(c, exposure=1.35)` (`metaverse_style_tone`: `1 - exp(-max(c, 0) * exposure)`)
 *   - `liftBlack(c, lift=0.015)` (`metaverse_style_lift`: `lift + (1 - lift) * c`)
 */

// ---- Instance & HUD Quad Binary Layouts ----

/**
 * Per-instance GPU storage stride (6 x vec4<f32> = 24 floats = 96 bytes):
 *   - floats  0..15: model mat4x4<f32> (column-major)
 *   - floats 16..19: rgba vec4<f32>
 *   - floats 20..23: meta vec4<f32> = (intensity, stateFlags, entityId, reserved)
 */
export const INSTANCE_STRIDE_FLOATS = 24
export const INSTANCE_STRIDE_BYTES = INSTANCE_STRIDE_FLOATS * 4

export const INSTANCE_FLAG_UNLIT = 1
export const INSTANCE_FLAG_HIGHLIGHT = 2
export const INSTANCE_FLAG_HIDDEN = 4

/**
 * Per-HUD-quad GPU storage stride (4 x vec4<f32> = 16 floats = 64 bytes):
 *   - floats  0..3 : rect   = (x, y, width, height) in logical CSS px
 *   - floats  4..7 : color  = (r, g, b, a) straight-alpha RGBA
 *   - floats  8..11: uvRect = (u0, v0, u1, v1)
 *   - floats 12..15: style  = (kind, cutOrRadiusPx, borderOrMsdfPxRange, borderAlpha)
 */
export const HUD_QUAD_FLOATS = 16
export const HUD_QUAD_BYTES = HUD_QUAD_FLOATS * 4
export const MAX_HUD_QUADS = 16384

export type HudQuadKind = "rect" | "cut-rect" | "rounded-rect" | "glyph"

export interface HudQuadInput {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly rgba: RgbaTuple
  readonly kind?: HudQuadKind | undefined
  /** Diagonal cut size (for `"cut-rect"`) or corner radius (for `"rounded-rect"`) in logical px. */
  readonly cutOrRadiusPx?: number | undefined
  readonly uvRect?: readonly [u0: number, v0: number, u1: number, v1: number] | undefined
  /** MSDF pixel range when `kind === "glyph"` (0 = alpha bitmap/SDF glyph), or border width for rects. */
  readonly msdfPxRange?: number | undefined
  readonly borderAlpha?: number | undefined
}

export const encodeHudQuadKind = (kind: HudQuadKind): number => {
  switch (kind) {
    case "rect":
      return 0
    case "cut-rect":
      return 1
    case "rounded-rect":
      return 2
    case "glyph":
      return 3
  }
}

export const decodeHudQuadKind = (code: number): HudQuadKind => {
  if (code > 2.5) return "glyph"
  if (code > 1.5) return "rounded-rect"
  if (code > 0.5) return "cut-rect"
  return "rect"
}

export const packHudQuad = (out: Float32Array, index: number, quad: HudQuadInput): void => {
  const o = index * HUD_QUAD_FLOATS
  const uv = quad.uvRect ?? [0, 0, 1, 1]
  out[o + 0] = quad.x
  out[o + 1] = quad.y
  out[o + 2] = quad.width
  out[o + 3] = quad.height
  out[o + 4] = quad.rgba[0]
  out[o + 5] = quad.rgba[1]
  out[o + 6] = quad.rgba[2]
  out[o + 7] = quad.rgba[3]
  out[o + 8] = uv[0]
  out[o + 9] = uv[1]
  out[o + 10] = uv[2]
  out[o + 11] = uv[3]
  out[o + 12] = encodeHudQuadKind(quad.kind ?? "rect")
  out[o + 13] = quad.cutOrRadiusPx ?? 0
  out[o + 14] = quad.msdfPxRange ?? 0
  out[o + 15] = quad.borderAlpha ?? 0
}

/**
 * Pure CPU coverage evaluation for `HudQuadInput` matching `HUD_QUAD_WGSL` (used by Canvas2D & software).
 */
export const evaluateHudQuadCoverage = (
  localX: number,
  localY: number,
  width: number,
  height: number,
  kind: HudQuadKind,
  cutOrRadiusPx: number
): number => {
  if (localX < 0 || localY < 0 || localX > width || localY > height) return 0
  if (kind === "cut-rect") {
    const side = Math.min(Math.min(localX, width - localX), Math.min(localY, height - localY))
    const corner = Math.min(width - localX + localY, localX + (height - localY)) - cutOrRadiusPx
    const inside = Math.min(side, corner * 0.70710678)
    return smoothstep(-0.5, 0.75, inside)
  }
  if (kind === "rounded-rect") {
    const r = Math.min(cutOrRadiusPx, Math.min(width, height) * 0.5)
    const qx = Math.abs(localX - width * 0.5) - (width * 0.5 - r)
    const qy = Math.abs(localY - height * 0.5) - (height * 0.5 - r)
    const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
    return 1.0 - smoothstep(-0.5, 0.75, dist)
  }
  return 1.0
}

// ---- Exact `metaverse/engine/render/shade/post.coax` Math Helpers ----

/** Rec.709 linear luminance matching `metaverse_style_luma`. */
export const luminanceRgb = (r: number, g: number, b: number): number =>
  0.2126 * r + 0.7152 * g + 0.0722 * b

/**
 * Quadratic-knee bloom share matching `metaverse_style_bloom_share` (`post.coax:20-25`):
 *   - 0 for `lum <= threshold - knee`
 *   - Smooth quadratic transition over `[threshold - knee, threshold + knee]`
 *   - `(lum - threshold) / lum` past `threshold + knee`
 *   - `bloomShare(0.75, 1, 0.5) === 1 / 24`
 */
export const bloomShare = (lum: number, threshold = 0.85, knee = 0.25): number => {
  if (lum <= 0) return 0
  const k = Math.max(knee, 0.00001)
  const q = Math.min(Math.max(lum - threshold + k, 0), 2.0 * k)
  return Math.min(Math.max((q * q) / (4.0 * k), lum - threshold) / lum, 1.0)
}

/**
 * Additive bloom mix matching `metaverse_style_bloom_mix` (`post.coax:27`): `c + bloom * amount`.
 */
export const bloomMix = (c: number, bloom: number, amount = 0.28): number => c + bloom * amount

/**
 * Exponential display tone curve matching `metaverse_style_tone` (`post.coax:12`):
 * `1 - exp(-max(c, 0) * exposure)`.
 */
export const tonemapExponential = (c: number, exposure = 1.35): number =>
  1.0 - Math.exp(-Math.max(c, 0) * exposure)

/**
 * Subtle black-floor lift matching `metaverse_style_lift` (`post.coax:16`):
 * `lift + (1 - lift) * c`.
 */
export const liftBlack = (c: number, lift = 0.015): number => lift + (1.0 - lift) * c

// ---- Declarative RenderGraph Configuration & Inspection ----

export type RenderQualityTier = "high" | "medium" | "low"

export interface BloomConfig {
  readonly enabled: boolean
  readonly threshold: number
  readonly knee: number
  readonly mix: number
  /** Number of Kawase mip levels (0..4; default 4 on high, 2 on medium, 0 on low). */
  readonly levels: number
}

export interface RenderGraphConfig {
  readonly quality: RenderQualityTier
  readonly reducedMotion: boolean
  readonly hdrEnabled: boolean
  readonly bloom: BloomConfig
  readonly exposure: number
  readonly blackLift: number
  readonly vignetteStrength: number
  readonly grainStrength: number
  readonly dpr: number
}

export interface RenderGraphConfigPatch {
  readonly quality?: RenderQualityTier | undefined
  readonly reducedMotion?: boolean | undefined
  readonly hdrEnabled?: boolean | undefined
  readonly bloom?: {
    readonly enabled?: boolean | undefined
    readonly threshold?: number | undefined
    readonly knee?: number | undefined
    readonly mix?: number | undefined
    readonly levels?: number | undefined
  } | undefined
  readonly exposure?: number | undefined
  readonly blackLift?: number | undefined
  readonly vignetteStrength?: number | undefined
  readonly grainStrength?: number | undefined
  readonly dpr?: number | undefined
}

export const DEFAULT_RENDER_GRAPH_CONFIG: RenderGraphConfig = {
  quality: "high",
  reducedMotion: false,
  hdrEnabled: true,
  bloom: {
    enabled: true,
    threshold: 0.85,
    knee: 0.25,
    mix: 0.28,
    levels: 4
  },
  exposure: 1.35,
  blackLift: 0.015,
  vignetteStrength: 0.14,
  grainStrength: 0.008,
  dpr: 1.0
}

export const resolveRenderGraphConfig = (
  patch?: RenderGraphConfigPatch,
  base: RenderGraphConfig = DEFAULT_RENDER_GRAPH_CONFIG
): RenderGraphConfig => {
  if (!patch) return base
  const quality = patch.quality ?? base.quality
  const reducedMotion = patch.reducedMotion ?? base.reducedMotion
  const defaultLevelsForQuality = quality === "high" ? 4 : quality === "medium" ? 2 : 0
  const requestedLevels =
    patch.bloom?.levels !== undefined
      ? patch.bloom.levels
      : patch.quality !== undefined
        ? defaultLevelsForQuality
        : base.bloom.levels
  const levels = Math.max(0, Math.min(4, Math.floor(requestedLevels)))
  const bloomEnabled =
    patch.bloom?.enabled !== undefined
      ? patch.bloom.enabled
      : patch.quality === "low"
        ? false
        : base.bloom.enabled
  const grainMax = reducedMotion ? 0 : 0.015
  const rawGrain = patch.grainStrength ?? base.grainStrength

  return {
    quality,
    reducedMotion,
    hdrEnabled: patch.hdrEnabled ?? base.hdrEnabled,
    bloom: {
      enabled: bloomEnabled,
      threshold: Math.max(0, patch.bloom?.threshold ?? base.bloom.threshold),
      knee: Math.max(0.00001, patch.bloom?.knee ?? base.bloom.knee),
      mix: Math.max(0, patch.bloom?.mix ?? base.bloom.mix),
      levels
    },
    exposure: Math.max(0.05, patch.exposure ?? base.exposure),
    blackLift: Math.max(0, Math.min(0.25, patch.blackLift ?? base.blackLift)),
    vignetteStrength: Math.max(0, Math.min(1, patch.vignetteStrength ?? base.vignetteStrength)),
    grainStrength: Math.max(0, Math.min(grainMax, rawGrain)),
    dpr: Math.max(0.5, Math.min(3.0, patch.dpr ?? base.dpr))
  }
}

export const isBloomActive = (config: RenderGraphConfig): boolean =>
  config.hdrEnabled &&
  config.bloom.enabled &&
  config.bloom.levels > 0 &&
  config.quality !== "low" &&
  !config.reducedMotion

/**
 * Pure CPU post-process combiner matching `TONEMAP_COMPOSITE_WGSL` & `post.coax`.
 */
export const applyPostProcessRgb = (
  r: number,
  g: number,
  b: number,
  bloomR: number,
  bloomG: number,
  bloomB: number,
  config: RenderGraphConfig = DEFAULT_RENDER_GRAPH_CONFIG
): readonly [r: number, g: number, b: number] => {
  const mixAmt = isBloomActive(config) ? config.bloom.mix : 0
  const cr = liftBlack(
    tonemapExponential(bloomMix(r, bloomR, mixAmt), config.exposure),
    config.blackLift
  )
  const cg = liftBlack(
    tonemapExponential(bloomMix(g, bloomG, mixAmt), config.exposure),
    config.blackLift
  )
  const cb = liftBlack(
    tonemapExponential(bloomMix(b, bloomB, mixAmt), config.exposure),
    config.blackLift
  )
  return [
    Math.min(1, Math.max(0, cr)),
    Math.min(1, Math.max(0, cg)),
    Math.min(1, Math.max(0, cb))
  ]
}

export type RenderPassId =
  | "GridAndOpaquePass"
  | "StrokeAndGlowPass"
  | "BloomPass"
  | "TonemapCompositePass"
  | "HudOverlayPass"
  | "PickPass"

export interface RenderPassDescriptor {
  readonly id: RenderPassId
  readonly enabled: boolean
  readonly targetFormat: "rgba16float" | "swapchain" | "r32uint"
  readonly blendMode: "opaque" | "additive" | "replace" | "straight-alpha" | "none"
  readonly depthMode: "write" | "read-only" | "none"
}

export interface BloomMipSpec {
  readonly level: number
  readonly width: number
  readonly height: number
  readonly bytes: number
}

export interface RenderGraphVramBreakdown {
  readonly depthBytes: number
  readonly hdrColorBytes: number
  readonly bloomPyramidBytes: number
  readonly pickTargetBytes: number
  readonly totalBytes: number
}

/**
 * Computes the half/quarter/eighth/sixteenth Kawase bloom mip chain dimensions and `rgba16float` sizes.
 */
export const computeBloomMipChain = (
  width: number,
  height: number,
  levels: number
): ReadonlyArray<BloomMipSpec> => {
  const clampedLevels = Math.max(0, Math.min(4, Math.floor(levels)))
  const out: Array<BloomMipSpec> = []
  let w = Math.max(1, Math.floor(width))
  let h = Math.max(1, Math.floor(height))
  for (let level = 0; level < clampedLevels; level++) {
    w = Math.max(1, Math.floor(w / 2))
    h = Math.max(1, Math.floor(h / 2))
    // rgba16float = 8 bytes/pixel
    out.push({ level, width: w, height: h, bytes: w * h * 8 })
  }
  return out
}

/**
 * Estimates exact GPU render target VRAM usage for a given viewport and `RenderGraphConfig`.
 * Accounts for `depth24plus` (4 B/px), `rgba16float` HDR color (8 B/px), dual downsample/upsample
 * Kawase bloom pyramid (8 B/px per mip), and optional `r32uint` pick texture (4 B/px + 256 B staging).
 */
export const estimateRenderGraphVramBytes = (
  width: number,
  height: number,
  config: RenderGraphConfig,
  includePickTarget = false
): RenderGraphVramBreakdown => {
  const w = Math.max(1, Math.floor(width))
  const h = Math.max(1, Math.floor(height))
  const depthBytes = w * h * 4
  const hdrColorBytes = config.hdrEnabled ? w * h * 8 : 0
  let bloomPyramidBytes = 0
  if (isBloomActive(config)) {
    const mips = computeBloomMipChain(w, h, config.bloom.levels)
    for (let i = 0; i < mips.length; i++) {
      // Single dual-filter Kawase mip pyramid (extract -> downsample -> in-place additive upsample)
      bloomPyramidBytes += mips[i]!.bytes
    }
  }
  const pickTargetBytes = includePickTarget ? w * h * 4 + 256 : 0
  return {
    depthBytes,
    hdrColorBytes,
    bloomPyramidBytes,
    pickTargetBytes,
    totalBytes: depthBytes + hdrColorBytes + bloomPyramidBytes + pickTargetBytes
  }
}

export const describeRenderGraph = (
  config: RenderGraphConfig
): ReadonlyArray<RenderPassDescriptor> => {
  const bloomOn = isBloomActive(config)
  const mainTarget = config.hdrEnabled ? "rgba16float" : "swapchain"
  return [
    {
      id: "GridAndOpaquePass",
      enabled: true,
      targetFormat: mainTarget,
      blendMode: "opaque",
      depthMode: "write"
    },
    {
      id: "StrokeAndGlowPass",
      enabled: true,
      targetFormat: mainTarget,
      blendMode: "additive",
      depthMode: "read-only"
    },
    {
      id: "BloomPass",
      enabled: bloomOn,
      targetFormat: "rgba16float",
      blendMode: "additive",
      depthMode: "none"
    },
    {
      id: "TonemapCompositePass",
      enabled: config.hdrEnabled,
      targetFormat: "swapchain",
      blendMode: "replace",
      depthMode: "none"
    },
    {
      id: "HudOverlayPass",
      enabled: true,
      targetFormat: "swapchain",
      blendMode: "straight-alpha",
      depthMode: "none"
    },
    {
      id: "PickPass",
      enabled: true,
      targetFormat: "r32uint",
      blendMode: "none",
      depthMode: "write"
    }
  ]
}

export interface RenderGraph {
  readonly getConfig: () => RenderGraphConfig
  readonly setConfig: (patch: RenderGraphConfigPatch) => RenderGraphConfig
  readonly passes: () => ReadonlyArray<RenderPassDescriptor>
  readonly isBloomActive: () => boolean
  readonly estimateVramBytes: (
    width: number,
    height: number,
    includePickTarget?: boolean
  ) => RenderGraphVramBreakdown
}

export const createRenderGraph = (initial?: RenderGraphConfigPatch): RenderGraph => {
  let config = resolveRenderGraphConfig(initial)
  return {
    getConfig: () => config,
    setConfig: (patch) => {
      config = resolveRenderGraphConfig(patch, config)
      return config
    },
    passes: () => describeRenderGraph(config),
    isBloomActive: () => isBloomActive(config),
    estimateVramBytes: (width, height, includePickTarget = false) =>
      estimateRenderGraphVramBytes(width, height, config, includePickTarget)
  }
}

// ---- WGSL Shaders (100% WebGPU / Tint compliant, zero unused bindings) ----

/**
 * Pass 1 (`GridAndOpaquePass`) — GPU-instanced lit/dark-core/HDR mesh shader.
 * Reads `INSTANCE_STRIDE_FLOATS = 24` storage records (`model: mat4x4f`, `color: vec4f`,
 * `meta: vec4f(intensity, stateFlags, entityId, reserved)`).
 */
export const INSTANCED_MESH_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  lightDirAndAmbient: vec4<f32>,
  lightColor: vec4<f32>,
}

struct InstanceUniforms {
  model: mat4x4<f32>,
  color: vec4<f32>,
  props: vec4<f32>, // intensity, stateFlags, entityId, reserved
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceUniforms>;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec4<f32>,
}

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) color: vec4<f32>,
  @location(2) props: vec2<f32>, // intensity, stateFlags
}

@vertex
fn vs_main(in: VertexInput, @builtin(instance_index) instanceIdx: u32) -> VertexOutput {
  let inst = instances[instanceIdx];
  let flags = u32(max(inst.props.y, 0.0));
  var out: VertexOutput;
  if ((flags & 4u) != 0u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.worldNormal = vec3<f32>(0.0, 1.0, 0.0);
    out.color = vec4<f32>(0.0);
    out.props = vec2<f32>(0.0, 0.0);
    return out;
  }
  let worldPos = inst.model * vec4<f32>(in.position, 1.0);
  out.clipPos = frame.viewProj * worldPos;
  out.worldNormal = normalize((inst.model * vec4<f32>(in.normal, 0.0)).xyz);
  out.color = in.color * inst.color;
  out.props = vec2<f32>(inst.props.x, inst.props.y);
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let flags = u32(max(in.props.y, 0.0));
  let intensity = max(in.props.x, 0.0);
  var rgb = vec3<f32>(0.0);
  if ((flags & 1u) != 0u) {
    // Unlit / dark-core monolith face or emissive HDR bar
    rgb = in.color.rgb * intensity;
  } else {
    let n = normalize(in.worldNormal);
    let l = normalize(frame.lightDirAndAmbient.xyz);
    let ambient = frame.lightDirAndAmbient.w;
    let ndotl = max(dot(n, l), 0.0);
    rgb = in.color.rgb * (vec3<f32>(ambient) + frame.lightColor.rgb * ndotl) * intensity;
  }
  if ((flags & 2u) != 0u) {
    // Sparse Grid Cyan selection rim tint
    rgb = rgb + vec3<f32>(0.075, 0.30, 0.30);
  }
  return vec4<f32>(max(rgb, vec3<f32>(0.0)), in.color.a);
}
`

/**
 * Pass 1 (`GridAndOpaquePass`) — Analytical `fwidth()` world-space architectural floor grid
 * (1 draw call, 2 procedural triangles, minor 4m + major 24m lines, radial fog + floor receipt pulse rings).
 */
export const GRID_PLANE_WGSL = /* wgsl */ `
struct GridPlaneUniforms {
  viewProj: mat4x4<f32>,
  cameraEyeAndY: vec4<f32>,     // eye.x, eye.y, eye.z, yOffset
  spacingAndFog: vec4<f32>,     // minorSpacing, majorSpacing, fogStart, fogEnd
  lightingAndExtent: vec4<f32>, // minorLight, majorLight, extent, faceShade
  color: vec4<f32>,             // r, g, b, a
  ringCountAndReach: vec4<f32>, // ringCount, fogReach, pad0, pad1
  rings: array<vec4<f32>, 8>,   // (x, z, radius, alpha)
}

@group(0) @binding(0) var<uniform> gridU: GridPlaneUniforms;

struct GridVertexOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldXZ: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> GridVertexOut {
  let ext = max(gridU.lightingAndExtent.z, 1.0);
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
    vec2<f32>( 1.0, -1.0)
  );
  let p = quad[vid % 6u] * ext;
  let worldPos = vec4<f32>(p.x, gridU.cameraEyeAndY.w, p.y, 1.0);
  var out: GridVertexOut;
  out.clipPos = gridU.viewProj * worldPos;
  out.worldXZ = p;
  return out;
}

@fragment
fn fs_main(in: GridVertexOut) -> @location(0) vec4<f32> {
  // Unconditional fwidth() in uniform control flow for grazing-angle AA
  let fw = max(fwidth(in.worldXZ), vec2<f32>(0.0002));
  let minorSpacing = max(gridU.spacingAndFog.x, 0.05);
  let majorSpacing = max(gridU.spacingAndFog.y, minorSpacing);

  let minorCoord = in.worldXZ / minorSpacing;
  let minorAA = fw / minorSpacing;
  let minorDist = abs(fract(minorCoord - 0.5) - 0.5) / max(minorAA, vec2<f32>(0.0001));
  let minorLine = 1.0 - min(min(minorDist.x, minorDist.y), 1.0);

  let majorCoord = in.worldXZ / majorSpacing;
  let majorAA = fw / majorSpacing;
  let majorDist = abs(fract(majorCoord - 0.5) - 0.5) / max(majorAA, vec2<f32>(0.0001));
  let majorLine = 1.0 - min(min(majorDist.x, majorDist.y), 1.0);

  let dCam = length(in.worldXZ - gridU.cameraEyeAndY.xz);
  let fogStart = gridU.spacingAndFog.z;
  let fogEnd = max(gridU.spacingAndFog.w + gridU.ringCountAndReach.y, fogStart + 1.0);
  let fog = 1.0 - smoothstep(fogStart, fogEnd, dCam);

  let lineLum = max(
    minorLine * gridU.lightingAndExtent.x,
    majorLine * gridU.lightingAndExtent.y
  ) * fog;

  var rgb = vec3<f32>(gridU.lightingAndExtent.w) + gridU.color.rgb * lineLum;

  // Expanding floor receipt pulse rings
  let ringCount = min(u32(max(gridU.ringCountAndReach.x, 0.0)), 8u);
  for (var i = 0u; i < ringCount; i = i + 1u) {
    let ring = gridU.rings[i];
    let ringDist = abs(length(in.worldXZ - ring.xy) - ring.z);
    let ringGlow = exp(-ringDist * ringDist * 14.0) * ring.w * fog;
    rgb = rgb + vec3<f32>(0.216, 0.851, 0.851) * ringGlow * 1.35;
  }

  return vec4<f32>(rgb, 1.0);
}
`

/**
 * Pass 3a (`BloomPass` extract) — Half-resolution 4-tap box downsample + exact
 * `metaverse_style_bloom_share` quadratic-knee bright extraction (`threshold=0.85, knee=0.25`).
 */
export const BLOOM_EXTRACT_WGSL = /* wgsl */ `
struct BloomExtractUniforms {
  params: vec4<f32>, // threshold, knee, invSrcWidth, invSrcHeight
  extra: vec4<f32>,  // clampMax, pad0, pad1, pad2
}

@group(0) @binding(0) var<uniform> u: BloomExtractUniforms;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var srcSampler: sampler;

struct FullscreenOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> FullscreenOut {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let p = pos[vid % 3u];
  var out: FullscreenOut;
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn bloom_share(lum: f32, threshold: f32, knee: f32) -> f32 {
  if (lum <= 0.0) {
    return 0.0;
  }
  let k = max(knee, 0.00001);
  let q = min(max(lum - threshold + k, 0.0), 2.0 * k);
  return min(max((q * q) / (4.0 * k), lum - threshold) / lum, 1.0);
}

@fragment
fn fs_main(in: FullscreenOut) -> @location(0) vec4<f32> {
  let halfTexel = u.params.zw * 0.5;
  let s0 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-halfTexel.x, -halfTexel.y)).rgb;
  let s1 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( halfTexel.x, -halfTexel.y)).rgb;
  let s2 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-halfTexel.x,  halfTexel.y)).rgb;
  let s3 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( halfTexel.x,  halfTexel.y)).rgb;
  let avg = clamp((s0 + s1 + s2 + s3) * 0.25, vec3<f32>(0.0), vec3<f32>(max(u.extra.x, 1.0)));
  let lum = dot(avg, vec3<f32>(0.2126, 0.7152, 0.0722));
  let share = bloom_share(lum, u.params.x, u.params.y);
  return vec4<f32>(avg * share, 1.0);
}
`

/**
 * Pass 3b (`BloomPass` Kawase dual-filter pyramid) — Separable downsample (`fs_main` / `fs_down`)
 * and 8-tap tent upsample (`fs_up`) across up to 4 mip levels.
 */
export const BLOOM_BLUR_WGSL = /* wgsl */ `
struct BloomBlurUniforms {
  params: vec4<f32>, // invWidth, invHeight, offsetScale, mode
}

@group(0) @binding(0) var<uniform> u: BloomBlurUniforms;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var srcSampler: sampler;

struct FullscreenOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> FullscreenOut {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let p = pos[vid % 3u];
  var out: FullscreenOut;
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@fragment
fn fs_main(in: FullscreenOut) -> @location(0) vec4<f32> {
  // Dual-filter Kawase 5-tap downsample
  let d = u.params.xy * max(u.params.z, 0.5);
  let mid = textureSample(srcTex, srcSampler, in.uv).rgb;
  let c0 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x, -d.y)).rgb;
  let c1 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x, -d.y)).rgb;
  let c2 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x,  d.y)).rgb;
  let c3 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x,  d.y)).rgb;
  let rgb = mid * 0.5 + (c0 + c1 + c2 + c3) * 0.125;
  return vec4<f32>(rgb, 1.0);
}

@fragment
fn fs_up(in: FullscreenOut) -> @location(0) vec4<f32> {
  // Dual-filter Kawase 8-tap tent upsample (weights sum to 1.0)
  let d = u.params.xy * max(u.params.z, 0.5);
  let s0 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x * 2.0, 0.0)).rgb;
  let s1 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x * 2.0, 0.0)).rgb;
  let s2 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(0.0, -d.y * 2.0)).rgb;
  let s3 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(0.0,  d.y * 2.0)).rgb;
  let d0 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x, -d.y)).rgb;
  let d1 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x, -d.y)).rgb;
  let d2 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x,  d.y)).rgb;
  let d3 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x,  d.y)).rgb;
  let rgb = (s0 + s1 + s2 + s3) * (1.0 / 12.0) + (d0 + d1 + d2 + d3) * (2.0 / 12.0);
  return vec4<f32>(rgb, 1.0);
}
`

/**
 * Pass 4 (`TonemapCompositePass`) — Combines `hdrColor + bloom * mix`, applies exact
 * `1 - exp(-c * exposure)` curve + black lift `lift + (1 - lift) * c` + optional subtle vignette/grain.
 */
export const TONEMAP_COMPOSITE_WGSL = /* wgsl */ `
struct TonemapUniforms {
  tone: vec4<f32>, // exposure, blackLift, bloomMix, vignetteStrength
  fx: vec4<f32>,   // grainStrength, timeSec, widthPx, heightPx
}

@group(0) @binding(0) var<uniform> u: TonemapUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var texSampler: sampler;

struct FullscreenOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> FullscreenOut {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let p = pos[vid % 3u];
  var out: FullscreenOut;
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@fragment
fn fs_main(in: FullscreenOut) -> @location(0) vec4<f32> {
  let hdr = textureSample(hdrTex, texSampler, in.uv).rgb;
  let bloom = textureSample(bloomTex, texSampler, in.uv).rgb;
  let combined = max(hdr + bloom * u.tone.z, vec3<f32>(0.0));

  // Exponential tone curve matching metaverse_style_tone
  var mapped = vec3<f32>(1.0) - exp(-combined * u.tone.x);

  // Subtle black lift matching metaverse_style_lift
  mapped = vec3<f32>(u.tone.y) + (1.0 - u.tone.y) * mapped;

  // Optional corner vignette
  let centered = in.uv * 2.0 - vec2<f32>(1.0);
  let vig = 1.0 - clamp(dot(centered, centered) * 0.28 * u.tone.w, 0.0, 0.42);
  mapped = mapped * vig;

  // Optional subtle scanline micro-grain (<= 0.015, 0 in reduced-motion)
  if (u.fx.x > 0.0001) {
    let px = in.uv * u.fx.zw;
    let h = fract(sin(dot(floor(px), vec2<f32>(127.1, 311.7)) + u.fx.y * 13.7) * 43758.5453);
    let scan = select(-0.15, 0.15, fract(px.y * 0.5) < 0.5);
    mapped = mapped + vec3<f32>(((h - 0.5) + scan) * u.fx.x);
  }

  return vec4<f32>(clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`

/**
 * Pass 5 (`HudOverlayPass`) — Post-tonemap straight-alpha 2D HUD quad shader supporting:
 *   - `kind = 0`: solid straight-alpha backing rect (e.g. `rgba(0, 0, 0, 0.72)`)
 *   - `kind = 1`: 45-degree top-right & bottom-left cut-corner sci-fi HUD frame
 *   - `kind = 2`: AA rounded rectangle
 *   - `kind = 3`: alpha SDF or RGB MSDF glyph atlas quad (`style.z = msdfPxRange`)
 */
export const HUD_QUAD_WGSL = /* wgsl */ `
struct HudUniforms {
  viewport: vec4<f32>, // widthPx, heightPx, dpr, timeSec
}

struct HudQuad {
  rect: vec4<f32>,   // x, y, width, height (logical CSS px)
  color: vec4<f32>,  // straight-alpha rgba
  uvRect: vec4<f32>, // u0, v0, u1, v1
  style: vec4<f32>,  // kind, cutOrRadiusPx, msdfPxRange, borderAlpha
}

@group(0) @binding(0) var<uniform> hudU: HudUniforms;
@group(0) @binding(1) var<storage, read> quads: array<HudQuad>;
@group(0) @binding(2) var glyphTex: texture_2d<f32>;
@group(0) @binding(3) var glyphSampler: sampler;

struct HudVertexOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) sizePx: vec2<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) color: vec4<f32>,
  @location(4) style: vec4<f32>,
}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32
) -> HudVertexOut {
  let q = quads[iid];
  let width = max(hudU.viewport.x, 1.0);
  let height = max(hudU.viewport.y, 1.0);
  let dpr = max(hudU.viewport.z, 1.0);

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
  );
  let c = corners[vid % 6u];
  let sizePx = max(q.rect.zw * dpr, vec2<f32>(0.0));
  let originPx = q.rect.xy * dpr;
  let localPx = c * sizePx;
  let posPx = originPx + localPx;

  let ndcX = (posPx.x / width) * 2.0 - 1.0;
  let ndcY = 1.0 - (posPx.y / height) * 2.0;

  var out: HudVertexOut;
  out.clipPos = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  out.localPx = localPx;
  out.sizePx = sizePx;
  out.uv = vec2<f32>(mix(q.uvRect.x, q.uvRect.z, c.x), mix(q.uvRect.y, q.uvRect.w, c.y));
  out.color = q.color;
  out.style = vec4<f32>(q.style.x, q.style.y * dpr, q.style.z, q.style.w);
  return out;
}

@fragment
fn fs_main(in: HudVertexOut) -> @location(0) vec4<f32> {
  // Sample glyph texture and UV derivatives unconditionally in uniform control flow
  let tex = textureSample(glyphTex, glyphSampler, in.uv);
  let uvFw = max(fwidth(in.uv), vec2<f32>(1e-5));
  let texDim = max(vec2<f32>(textureDimensions(glyphTex)), vec2<f32>(1.0));
  let px = in.localPx;
  let sz = max(in.sizePx, vec2<f32>(1.0));
  let kind = in.style.x;
  var coverage = 1.0;

  if (kind > 2.5) {
    // Glyph quad (MSDF/SDF if style.z > 0.5, else alpha glyph)
    if (in.style.z > 0.5) {
      let sd = max(min(tex.r, tex.g), min(max(tex.r, tex.g), tex.b));
      let unitRange = vec2<f32>(in.style.z) / texDim;
      let screenTexSize = vec2<f32>(1.0) / uvFw;
      let screenPxRange = max(0.5 * dot(unitRange, screenTexSize), 1.0);
      let screenPxDist = screenPxRange * (sd - 0.5);
      coverage = clamp(screenPxDist + 0.5, 0.0, 1.0);
    } else {
      coverage = tex.a;
    }
  } else if (kind > 1.5) {
    // Rounded rectangle
    let r = min(in.style.y, min(sz.x, sz.y) * 0.5);
    let q = abs(px - sz * 0.5) - (sz * 0.5 - vec2<f32>(r));
    let dist = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - r;
    coverage = 1.0 - smoothstep(-0.5, 0.75, dist);
  } else if (kind > 0.5) {
    // Cut-corner sci-fi panel (45-degree cuts at top-right and bottom-left)
    let side = min(min(px.x, sz.x - px.x), min(px.y, sz.y - px.y));
    let corner = min((sz.x - px.x) + px.y, px.x + (sz.y - px.y)) - in.style.y;
    let inside = min(side, corner * 0.70710678);
    coverage = smoothstep(-0.5, 0.75, inside);
  }

  let alpha = clamp(coverage * in.color.a, 0.0, 1.0);
  if (alpha <= 0.001) {
    discard;
  }
  return vec4<f32>(in.color.rgb, alpha);
}
`

/**
 * On-demand `PickPass` — Renders `entityId + 1` into an `r32uint` target (0 = empty background)
 * reusing standard mesh vertex buffers (`@location(0) position: vec3<f32>`, stride = 40 B).
 */
export const PICK_ID_WGSL = /* wgsl */ `
struct PickFrameUniforms {
  viewProj: mat4x4<f32>,
}

struct PickObjectUniforms {
  model: mat4x4<f32>,
  idAndFlags: vec4<u32>, // x = entityId + 1, y = flags, z = 0, w = 0
}

@group(0) @binding(0) var<uniform> pickFrame: PickFrameUniforms;
@group(0) @binding(1) var<storage, read> pickObjects: array<PickObjectUniforms>;

struct PickVertexIn {
  @location(0) position: vec3<f32>,
}

struct PickVertexOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat) encodedId: u32,
}

@vertex
fn vs_main(in: PickVertexIn, @builtin(instance_index) instanceIdx: u32) -> PickVertexOut {
  let obj = pickObjects[instanceIdx];
  var out: PickVertexOut;
  if ((obj.idAndFlags.y & 4u) != 0u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.encodedId = 0u;
    return out;
  }
  out.clipPos = pickFrame.viewProj * (obj.model * vec4<f32>(in.position, 1.0));
  out.encodedId = obj.idAndFlags.x;
  return out;
}

@fragment
fn fs_main(in: PickVertexOut) -> @location(0) u32 {
  return in.encodedId;
}
`
