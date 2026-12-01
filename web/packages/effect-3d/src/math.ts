/**
 * Zero-allocation Float32Array 3D math primitives for the `@openagentsinc/effect-3d` data plane.
 *
 * All matrix operations use column-major 4x4 layout matching WebGPU / WGSL `mat4x4<f32>`.
 */

export type Vec3Tuple = readonly [x: number, y: number, z: number]
export type RgbaTuple = readonly [r: number, g: number, b: number, a: number]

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
