import type { RgbaTuple } from "./math.ts"

/**
 * Interleaved vertex layout:
 *   - position: vec3<f32> (floats 0..2)
 *   - normal:   vec3<f32> (floats 3..5)
 *   - color:    vec4<f32> (floats 6..9)
 * Total stride = 10 floats (40 bytes), aligned cleanly for WebGPU vertex buffers.
 */
export const VERTEX_FLOATS = 10
export const VERTEX_STRIDE_BYTES = VERTEX_FLOATS * 4

export interface GeometryData {
  readonly label: string
  readonly vertices: Float32Array
  readonly indices: Uint16Array
}

export const BoxGeometry = {
  create(
    width = 1,
    height = 1,
    depth = 1,
    faceColors?: ReadonlyArray<RgbaTuple>
  ): GeometryData {
    const hx = width * 0.5
    const hy = height * 0.5
    const hz = depth * 0.5

    const defaultPalette: ReadonlyArray<RgbaTuple> = faceColors ?? [
      [0.32, 0.72, 1.0, 1.0], // +Z front (cyan-blue)
      [0.24, 0.52, 0.92, 1.0], // -Z back
      [0.45, 0.86, 0.68, 1.0], // +Y top (mint)
      [0.18, 0.34, 0.58, 1.0], // -Y bottom
      [0.98, 0.58, 0.32, 1.0], // +X right (warm orange)
      [0.86, 0.38, 0.58, 1.0] // -X left (coral)
    ]

    const faces: ReadonlyArray<{
      readonly normal: readonly [number, number, number]
      readonly corners: ReadonlyArray<readonly [number, number, number]>
    }> = [
      // +Z
      {
        normal: [0, 0, 1],
        corners: [
          [-hx, -hy, hz],
          [hx, -hy, hz],
          [hx, hy, hz],
          [-hx, hy, hz]
        ]
      },
      // -Z
      {
        normal: [0, 0, -1],
        corners: [
          [hx, -hy, -hz],
          [-hx, -hy, -hz],
          [-hx, hy, -hz],
          [hx, hy, -hz]
        ]
      },
      // +Y
      {
        normal: [0, 1, 0],
        corners: [
          [-hx, hy, hz],
          [hx, hy, hz],
          [hx, hy, -hz],
          [-hx, hy, -hz]
        ]
      },
      // -Y
      {
        normal: [0, -1, 0],
        corners: [
          [-hx, -hy, -hz],
          [hx, -hy, -hz],
          [hx, -hy, hz],
          [-hx, -hy, hz]
        ]
      },
      // +X
      {
        normal: [1, 0, 0],
        corners: [
          [hx, -hy, hz],
          [hx, -hy, -hz],
          [hx, hy, -hz],
          [hx, hy, hz]
        ]
      },
      // -X
      {
        normal: [-1, 0, 0],
        corners: [
          [-hx, -hy, -hz],
          [-hx, -hy, hz],
          [-hx, hy, hz],
          [-hx, hy, -hz]
        ]
      }
    ]

    const vertices = new Float32Array(24 * VERTEX_FLOATS)
    const indices = new Uint16Array(36)

    for (let f = 0; f < faces.length; f++) {
      const face = faces[f]!
      const color = defaultPalette[f % defaultPalette.length]!
      for (let c = 0; c < 4; c++) {
        const corner = face.corners[c]!
        const base = (f * 4 + c) * VERTEX_FLOATS
        vertices[base + 0] = corner[0]
        vertices[base + 1] = corner[1]
        vertices[base + 2] = corner[2]
        vertices[base + 3] = face.normal[0]
        vertices[base + 4] = face.normal[1]
        vertices[base + 5] = face.normal[2]
        vertices[base + 6] = color[0]
        vertices[base + 7] = color[1]
        vertices[base + 8] = color[2]
        vertices[base + 9] = color[3]
      }
      const v0 = f * 4
      const idxBase = f * 6
      indices[idxBase + 0] = v0 + 0
      indices[idxBase + 1] = v0 + 1
      indices[idxBase + 2] = v0 + 2
      indices[idxBase + 3] = v0 + 0
      indices[idxBase + 4] = v0 + 2
      indices[idxBase + 5] = v0 + 3
    }

    return {
      label: `BoxGeometry(${width}x${height}x${depth})`,
      vertices,
      indices
    }
  }
}

/**
 * Canonical WebGPU WGSL directional-lit shader shared across Browser WebGPU and Native `wgpu`.
 */
export const DEFAULT_LIT_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  lightDirAndAmbient: vec4<f32>,
  lightColor: vec4<f32>,
}

struct ObjectUniforms {
  model: mat4x4<f32>,
  tint: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> objects: array<ObjectUniforms>;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec4<f32>,
}

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) color: vec4<f32>,
}

@vertex
fn vs_main(in: VertexInput, @builtin(instance_index) instanceIdx: u32) -> VertexOutput {
  let obj = objects[instanceIdx];
  let worldPos = obj.model * vec4<f32>(in.position, 1.0);
  var out: VertexOutput;
  out.clipPos = frame.viewProj * worldPos;
  out.worldNormal = normalize((obj.model * vec4<f32>(in.normal, 0.0)).xyz);
  out.color = in.color * obj.tint;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(in.worldNormal);
  let l = normalize(frame.lightDirAndAmbient.xyz);
  let ambient = frame.lightDirAndAmbient.w;
  let ndotl = max(dot(n, l), 0.0);
  let lit = in.color.rgb * (vec3<f32>(ambient) + frame.lightColor.rgb * ndotl);
  return vec4<f32>(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.0)), in.color.a);
}
`
