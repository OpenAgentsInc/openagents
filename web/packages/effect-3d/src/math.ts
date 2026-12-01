/**
 * Zero-allocation Float32Array 3D math primitives for the `@openagentsinc/effect-3d` data plane.
 *
 * All matrix operations use column-major 4x4 layout matching WebGPU / WGSL `mat4x4<f32>`.
 */

export type Vec3Tuple = readonly [x: number, y: number, z: number]
export type MutableVec3 = [x: number, y: number, z: number] | Float32Array
export type RgbaTuple = readonly [r: number, g: number, b: number, a: number]

/** Sparse Grid Cyan focus accent `(0.216, 0.851, 0.851, 1.0)`. */
export const GRID_ACCENT_CYAN: RgbaTuple = [0.216, 0.851, 0.851, 1.0]

/** Clamps `x` into `[min, max]`, safely defaulting non-finite inputs to `min`. */
export const clamp = (x: number, min: number, max: number): number => {
  if (!Number.isFinite(x)) return min
  if (x < min) return min
  if (x > max) return max
  return x
}

/** Linear interpolation `a + (b - a) * t`. */
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** Cubic Hermite smoothstep over `[edge0, edge1]`. */
export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const denom = edge1 - edge0
  if (Math.abs(denom) < 1e-12) return x >= edge1 ? 1 : 0
  const t = clamp((x - edge0) / denom, 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * Exact frame-rate-independent exponential half-life decay toward `target`.
 * At `dtMs === halfLifeMs`, moves halfway from `current` to `target`.
 */
export const expDecay = (
  current: number,
  target: number,
  dtMs: number,
  halfLifeMs: number
): number => {
  if (!Number.isFinite(dtMs) || dtMs <= 0) return current
  if (!Number.isFinite(halfLifeMs) || halfLifeMs <= 0) return target
  const factor = Math.exp((-Math.LN2 * dtMs) / halfLifeMs)
  return target + (current - target) * factor
}

/**
 * Zero-allocation monochrome-first heat color mapper writing linear RGBA directly into `out[offset..offset+3]`.
 *
 * Maps `intensity` smoothly from matte dark core (`0.02`) to crisp Grid White (`0.94` at `1.0`)
 * and continues linearly into HDR bloom range for `intensity > 1.0`. Optional `accentMix` (`0..1`)
 * blends smoothly toward `accentColor` (default Grid Cyan) scaled proportionally to luminance so
 * idle (`intensity = 0`) elements stay dark.
 */
export const monochromeHeatRgba = (
  out: Float32Array,
  offset: number,
  intensity: number,
  accentMix = 0,
  alpha = 1.0,
  accentColor: RgbaTuple = GRID_ACCENT_CYAN
): void => {
  const safeIntensity = Number.isFinite(intensity) && intensity > 0 ? intensity : 0
  const lum = safeIntensity <= 1 ? 0.02 + 0.92 * safeIntensity : 0.94 * safeIntensity
  const mix = clamp(accentMix, 0, 1)
  if (mix <= 0) {
    out[offset + 0] = lum
    out[offset + 1] = lum
    out[offset + 2] = lum
    out[offset + 3] = clamp(alpha, 0, 1)
    return
  }
  const accentScale = lum / 0.94
  out[offset + 0] = lerp(lum, accentColor[0] * accentScale, mix)
  out[offset + 1] = lerp(lum, accentColor[1] * accentScale, mix)
  out[offset + 2] = lerp(lum, accentColor[2] * accentScale, mix)
  out[offset + 3] = clamp(alpha, 0, 1)
}

export const mat4Create = (): Float32Array => {
  const out = new Float32Array(16)
  out[0] = 1
  out[5] = 1
  out[10] = 1
  out[15] = 1
  return out
}

export const mat4Identity = (out: Float32Array, offset = 0): void => {
  out.fill(0, offset, offset + 16)
  out[offset + 0] = 1
  out[offset + 5] = 1
  out[offset + 10] = 1
  out[offset + 15] = 1
}

/**
 * Column-major 4x4 multiplication: `out[outOffset] = a[aOffset] * b[bOffset]`.
 */
export const mat4Multiply = (
  out: Float32Array,
  outOffset: number,
  a: Float32Array,
  aOffset: number,
  b: Float32Array,
  bOffset: number
): void => {
  const a00 = a[aOffset + 0]
  const a01 = a[aOffset + 1]
  const a02 = a[aOffset + 2]
  const a03 = a[aOffset + 3]
  const a10 = a[aOffset + 4]
  const a11 = a[aOffset + 5]
  const a12 = a[aOffset + 6]
  const a13 = a[aOffset + 7]
  const a20 = a[aOffset + 8]
  const a21 = a[aOffset + 9]
  const a22 = a[aOffset + 10]
  const a23 = a[aOffset + 11]
  const a30 = a[aOffset + 12]
  const a31 = a[aOffset + 13]
  const a32 = a[aOffset + 14]
  const a33 = a[aOffset + 15]

  for (let col = 0; col < 4; col++) {
    const base = bOffset + col * 4
    const b0 = b[base + 0]
    const b1 = b[base + 1]
    const b2 = b[base + 2]
    const b3 = b[base + 3]
    const dst = outOffset + col * 4
    out[dst + 0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30
    out[dst + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31
    out[dst + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32
    out[dst + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33
  }
}

/**
 * WebGPU zero-to-one (`[0, 1]` NDC depth) right-handed perspective projection matrix.
 */
export const mat4PerspectiveZO = (
  out: Float32Array,
  fovYRadians: number,
  aspect: number,
  near: number,
  far: number
): void => {
  const f = 1.0 / Math.tan(fovYRadians * 0.5)
  const nf = 1.0 / (near - far)
  out.fill(0, 0, 16)
  out[0] = f / aspect
  out[5] = f
  out[10] = far * nf
  out[11] = -1
  out[14] = near * far * nf
}

/**
 * Right-handed `lookAt` view matrix.
 */
export const mat4LookAt = (
  out: Float32Array,
  eye: Vec3Tuple,
  target: Vec3Tuple,
  up: Vec3Tuple = [0, 1, 0]
): void => {
  let zx = eye[0] - target[0]
  let zy = eye[1] - target[1]
  let zz = eye[2] - target[2]
  let zLen = Math.hypot(zx, zy, zz)
  if (zLen < 1e-8) {
    mat4Identity(out, 0)
    return
  }
  zLen = 1 / zLen
  zx *= zLen
  zy *= zLen
  zz *= zLen

  let xx = up[1] * zz - up[2] * zy
  let xy = up[2] * zx - up[0] * zz
  let xz = up[0] * zy - up[1] * zx
  let xLen = Math.hypot(xx, xy, xz)
  if (xLen < 1e-8) {
    xx = 1
    xy = 0
    xz = 0
  } else {
    xLen = 1 / xLen
    xx *= xLen
    xy *= xLen
    xz *= xLen
  }

  const yx = zy * xz - zz * xy
  const yy = zz * xx - zx * xz
  const yz = zx * xy - zy * xx

  out[0] = xx
  out[1] = yx
  out[2] = zx
  out[3] = 0

  out[4] = xy
  out[5] = yy
  out[6] = zy
  out[7] = 0

  out[8] = xz
  out[9] = yz
  out[10] = zz
  out[11] = 0

  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2])
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2])
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2])
  out[15] = 1
}

/**
 * Composes translation + XYZ Euler rotation (radians) + scale directly into a slice of a `Float32Array`.
 */
export const mat4ComposeEulerTRS = (
  out: Float32Array,
  offset: number,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  sx: number,
  sy: number,
  sz: number
): void => {
  const cx = Math.cos(rx)
  const sinX = Math.sin(rx)
  const cy = Math.cos(ry)
  const sinY = Math.sin(ry)
  const cz = Math.cos(rz)
  const sinZ = Math.sin(rz)

  // R = Rz * Ry * Rx
  const r00 = cy * cz
  const r01 = cy * sinZ
  const r02 = -sinY

  const r10 = sinX * sinY * cz - cx * sinZ
  const r11 = sinX * sinY * sinZ + cx * cz
  const r12 = sinX * cy

  const r20 = cx * sinY * cz + sinX * sinZ
  const r21 = cx * sinY * sinZ - sinX * cz
  const r22 = cx * cy

  out[offset + 0] = r00 * sx
  out[offset + 1] = r01 * sx
  out[offset + 2] = r02 * sx
  out[offset + 3] = 0

  out[offset + 4] = r10 * sy
  out[offset + 5] = r11 * sy
  out[offset + 6] = r12 * sy
  out[offset + 7] = 0

  out[offset + 8] = r20 * sz
  out[offset + 9] = r21 * sz
  out[offset + 10] = r22 * sz
  out[offset + 11] = 0

  out[offset + 12] = px
  out[offset + 13] = py
  out[offset + 14] = pz
  out[offset + 15] = 1
}

export const vec3Normalize = (v: Vec3Tuple): Vec3Tuple => {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-8) return [0, 1, 0]
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * Zero-allocation point transform `out[offset..offset+2] = m * (x, y, z, 1)`.
 */
export const mat4TransformPoint = (
  out: MutableVec3,
  offset: number,
  m: Float32Array,
  mOffset: number,
  x: number,
  y: number,
  z: number
): void => {
  out[offset + 0] =
    m[mOffset + 0]! * x + m[mOffset + 4]! * y + m[mOffset + 8]! * z + m[mOffset + 12]!
  out[offset + 1] =
    m[mOffset + 1]! * x + m[mOffset + 5]! * y + m[mOffset + 9]! * z + m[mOffset + 13]!
  out[offset + 2] =
    m[mOffset + 2]! * x + m[mOffset + 6]! * y + m[mOffset + 10]! * z + m[mOffset + 14]!
}
