/**
 * Zero-dependency minimal glTF 2.0 binary (`.glb`) static mesh parser & encoder
 * converting external / UE-exported GLB meshes straight into `@openagentsinc/effect-3d`'s
 * interleaved `GeometryData` (position + normal + color, 10 floats/vertex, Uint16 indices).
 */

import { Effect } from "effect"
import { AssetLoadError } from "../errors.ts"
import { VERTEX_FLOATS, type GeometryData } from "../geometry.ts"
import type { RgbaTuple } from "../math.ts"

const GLB_MAGIC = 0x46546c67 // "glTF"
const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a // "JSON"
const CHUNK_BIN = 0x004e4942 // "BIN\0"

const COMP_BYTE = 5120
const COMP_UNSIGNED_BYTE = 5121
const COMP_SHORT = 5122
const COMP_UNSIGNED_SHORT = 5123
const COMP_UNSIGNED_INT = 5125
const COMP_FLOAT = 5126

interface GltfBufferView {
  readonly buffer: number
  readonly byteOffset?: number | undefined
  readonly byteLength: number
  readonly byteStride?: number | undefined
}

interface GltfAccessor {
  readonly bufferView?: number | undefined
  readonly byteOffset?: number | undefined
  readonly componentType: number
  readonly count: number
  readonly type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4"
  readonly normalized?: boolean | undefined
}

interface GltfMaterial {
  readonly name?: string | undefined
  readonly pbrMetallicRoughness?: {
    readonly baseColorFactor?: readonly [number, number, number, number] | undefined
  } | undefined
}

interface GltfPrimitive {
  readonly attributes: Readonly<Record<string, number>>
  readonly indices?: number | undefined
  readonly material?: number | undefined
  readonly mode?: number | undefined
}

interface GltfMesh {
  readonly name?: string | undefined
  readonly primitives: ReadonlyArray<GltfPrimitive>
}

interface GltfNode {
  readonly name?: string | undefined
  readonly mesh?: number | undefined
  readonly children?: ReadonlyArray<number> | undefined
  readonly translation?: readonly [number, number, number] | undefined
  readonly rotation?: readonly [number, number, number, number] | undefined
  readonly scale?: readonly [number, number, number] | undefined
  readonly matrix?: ReadonlyArray<number> | undefined
}

interface GltfDocument {
  readonly asset?: { readonly version?: string | undefined; readonly generator?: string | undefined } | undefined
  readonly scene?: number | undefined
  readonly scenes?: ReadonlyArray<{ readonly nodes?: ReadonlyArray<number> | undefined }> | undefined
  readonly nodes?: ReadonlyArray<GltfNode> | undefined
  readonly meshes?: ReadonlyArray<GltfMesh> | undefined
  readonly materials?: ReadonlyArray<GltfMaterial> | undefined
  readonly accessors?: ReadonlyArray<GltfAccessor> | undefined
  readonly bufferViews?: ReadonlyArray<GltfBufferView> | undefined
}

export interface ParsedGlbResult {
  readonly label: string
  readonly generator: string
  readonly meshCount: number
  readonly vertexCount: number
  readonly triangleCount: number
  readonly geometry: GeometryData
  readonly boundsMin: readonly [number, number, number]
  readonly boundsMax: readonly [number, number, number]
}

const typeElementCount = (type: GltfAccessor["type"]): number => {
  switch (type) {
    case "SCALAR":
      return 1
    case "VEC2":
      return 2
    case "VEC3":
      return 3
    case "VEC4":
      return 4
    case "MAT4":
      return 16
  }
}

const componentByteSize = (compType: number): number => {
  switch (compType) {
    case COMP_BYTE:
    case COMP_UNSIGNED_BYTE:
      return 1
    case COMP_SHORT:
    case COMP_UNSIGNED_SHORT:
      return 2
    case COMP_UNSIGNED_INT:
    case COMP_FLOAT:
      return 4
    default:
      return 4
  }
}

const readComponent = (
  view: DataView,
  byteOffset: number,
  compType: number,
  normalized = false
): number => {
  switch (compType) {
    case COMP_FLOAT:
      return view.getFloat32(byteOffset, true)
    case COMP_UNSIGNED_SHORT: {
      const v = view.getUint16(byteOffset, true)
      return normalized ? v / 65535 : v
    }
    case COMP_UNSIGNED_INT:
      return view.getUint32(byteOffset, true)
    case COMP_UNSIGNED_BYTE: {
      const v = view.getUint8(byteOffset)
      return normalized ? v / 255 : v
    }
    case COMP_SHORT: {
      const v = view.getInt16(byteOffset, true)
      return normalized ? Math.max(-1, v / 32767) : v
    }
    case COMP_BYTE: {
      const v = view.getInt8(byteOffset)
      return normalized ? Math.max(-1, v / 127) : v
    }
    default:
      return 0
  }
}

const readAccessorFloats = (
  doc: GltfDocument,
  bin: Uint8Array,
  accessorIndex: number
): Float32Array | null => {
  const acc = doc.accessors?.[accessorIndex]
  if (!acc || acc.bufferView === undefined) return null
  const bv = doc.bufferViews?.[acc.bufferView]
  if (!bv) return null
  const elemCount = typeElementCount(acc.type)
  const compSize = componentByteSize(acc.componentType)
  const stride = bv.byteStride ?? elemCount * compSize
  const baseOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Float32Array(acc.count * elemCount)

  for (let i = 0; i < acc.count; i++) {
    const itemOff = baseOffset + i * stride
    for (let c = 0; c < elemCount; c++) {
      out[i * elemCount + c] = readComponent(
        view,
        itemOff + c * compSize,
        acc.componentType,
        acc.normalized
      )
    }
  }
  return out
}

const readAccessorIndices = (
  doc: GltfDocument,
  bin: Uint8Array,
  accessorIndex: number
): Uint32Array | null => {
  const acc = doc.accessors?.[accessorIndex]
  if (!acc || acc.bufferView === undefined) return null
  const bv = doc.bufferViews?.[acc.bufferView]
  if (!bv) return null
  const compSize = componentByteSize(acc.componentType)
  const stride = bv.byteStride ?? compSize
  const baseOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Uint32Array(acc.count)
  for (let i = 0; i < acc.count; i++) {
    out[i] = Math.trunc(readComponent(view, baseOffset + i * stride, acc.componentType, false)) >>> 0
  }
  return out
}

const mat4IdentityArr = (): Float32Array => {
  const m = new Float32Array(16)
  m[0] = 1
  m[5] = 1
  m[10] = 1
  m[15] = 1
  return m
}

const mat4Mul = (a: Float32Array, b: Float32Array): Float32Array => {
  const out = new Float32Array(16)
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4 + 0]!
    const b1 = b[col * 4 + 1]!
    const b2 = b[col * 4 + 2]!
    const b3 = b[col * 4 + 3]!
    out[col * 4 + 0] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3
  }
  return out
}

const mat4FromNode = (node: GltfNode): Float32Array => {
  if (node.matrix && node.matrix.length === 16) {
    return Float32Array.from(node.matrix)
  }
  const t = node.translation ?? [0, 0, 0]
  const q = node.rotation ?? [0, 0, 0, 1]
  const s = node.scale ?? [1, 1, 1]
  const [qx, qy, qz, qw] = q
  const x2 = qx + qx
  const y2 = qy + qy
  const z2 = qz + qz
  const xx = qx * x2
  const xy = qx * y2
  const xz = qx * z2
  const yy = qy * y2
  const yz = qy * z2
  const zz = qz * z2
  const wx = qw * x2
  const wy = qw * y2
  const wz = qw * z2

  const m = new Float32Array(16)
  m[0] = (1 - (yy + zz)) * s[0]
  m[1] = (xy + wz) * s[0]
  m[2] = (xz - wy) * s[0]
  m[3] = 0
  m[4] = (xy - wz) * s[1]
  m[5] = (1 - (xx + zz)) * s[1]
  m[6] = (yz + wx) * s[1]
  m[7] = 0
  m[8] = (xz + wy) * s[2]
  m[9] = (yz - wx) * s[2]
  m[10] = (1 - (xx + yy)) * s[2]
  m[11] = 0
  m[12] = t[0]
  m[13] = t[1]
  m[14] = t[2]
  m[15] = 1
  return m
}

const transformPos = (m: Float32Array, x: number, y: number, z: number): readonly [number, number, number] => [
  m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
  m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
  m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
]

const transformNormal = (m: Float32Array, nx: number, ny: number, nz: number): readonly [number, number, number] => {
  const rx = m[0]! * nx + m[4]! * ny + m[8]! * nz
  const ry = m[1]! * nx + m[5]! * ny + m[9]! * nz
  const rz = m[2]! * nx + m[6]! * ny + m[10]! * nz
  const len = Math.hypot(rx, ry, rz)
  if (len < 1e-7) return [0, 1, 0]
  return [rx / len, ry / len, rz / len]
}

/**
 * Synchronously parses a binary `.glb` buffer into `@openagentsinc/effect-3d` `GeometryData`.
 */
export const parseGlbSync = (
  input: ArrayBuffer | Uint8Array,
  label = "glb-mesh",
  fallbackColor: RgbaTuple = [0.85, 0.85, 0.88, 1.0]
): ParsedGlbResult => {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.byteLength < 20) {
    throw new AssetLoadError({ uri: label, reason: "GLB buffer shorter than 20-byte header" })
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, true)
  const version = view.getUint32(4, true)
  const declaredLength = view.getUint32(8, true)

  if (magic !== GLB_MAGIC) {
    throw new AssetLoadError({ uri: label, reason: `Invalid GLB magic 0x${magic.toString(16)}` })
  }
  if (version !== GLB_VERSION) {
    throw new AssetLoadError({ uri: label, reason: `Unsupported glTF version ${version}` })
  }
  if (declaredLength > bytes.byteLength) {
    throw new AssetLoadError({ uri: label, reason: "Truncated GLB payload" })
  }

  let cursor = 12
  let jsonText: string | null = null
  let binChunk: Uint8Array | null = null

  while (cursor + 8 <= declaredLength) {
    const chunkLength = view.getUint32(cursor, true)
    const chunkType = view.getUint32(cursor + 4, true)
    const dataStart = cursor + 8
    const dataEnd = dataStart + chunkLength
    if (dataEnd > declaredLength) {
      throw new AssetLoadError({ uri: label, reason: "GLB chunk exceeds declared file length" })
    }
    const slice = bytes.subarray(dataStart, dataEnd)
    if (chunkType === CHUNK_JSON) {
      jsonText = new TextDecoder().decode(slice)
    } else if (chunkType === CHUNK_BIN) {
      binChunk = slice
    }
    cursor = dataEnd
  }

  if (!jsonText) {
    throw new AssetLoadError({ uri: label, reason: "Missing JSON chunk in GLB" })
  }
  if (!binChunk) {
    throw new AssetLoadError({ uri: label, reason: "Missing BIN chunk in GLB" })
  }

  let doc: GltfDocument
  try {
    doc = JSON.parse(jsonText) as GltfDocument
  } catch (err) {
    throw new AssetLoadError({
      uri: label,
      reason: `Invalid GLB JSON chunk: ${err instanceof Error ? err.message : String(err)}`
    })
  }

  const meshes = doc.meshes ?? []
  if (meshes.length === 0) {
    throw new AssetLoadError({ uri: label, reason: "GLB contains zero meshes" })
  }

  // Collect mesh instances with world transforms from scene nodes (or all meshes at identity)
  const meshDrawList: Array<{ readonly meshIndex: number; readonly worldMatrix: Float32Array }> = []
  const nodes = doc.nodes ?? []

  const visitNode = (nodeIdx: number, parentMat: Float32Array) => {
    const node = nodes[nodeIdx]
    if (!node) return
    const worldMat = mat4Mul(parentMat, mat4FromNode(node))
    if (node.mesh !== undefined) {
      meshDrawList.push({ meshIndex: node.mesh, worldMatrix: worldMat })
    }
    if (node.children) {
      for (const childIdx of node.children) {
        visitNode(childIdx, worldMat)
      }
    }
  }

  const defaultScene = doc.scenes?.[doc.scene ?? 0]
  if (defaultScene?.nodes && defaultScene.nodes.length > 0) {
    const idMat = mat4IdentityArr()
    for (const rootIdx of defaultScene.nodes) {
      visitNode(rootIdx, idMat)
    }
  } else {
    const idMat = mat4IdentityArr()
    for (let i = 0; i < meshes.length; i++) {
      meshDrawList.push({ meshIndex: i, worldMatrix: idMat })
    }
  }

  const vertAccum: Array<number> = []
  const indexAccum: Array<number> = []
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  for (const item of meshDrawList) {
    const mesh = meshes[item.meshIndex]
    if (!mesh) continue
    for (const prim of mesh.primitives) {
      if (prim.mode !== undefined && prim.mode !== 4) continue // TRIANGLES only
      const posIdx = prim.attributes.POSITION
      if (posIdx === undefined) continue
      const positions = readAccessorFloats(doc, binChunk, posIdx)
      if (!positions) continue

      const vertCount = Math.floor(positions.length / 3)
      const normals =
        prim.attributes.NORMAL !== undefined
          ? readAccessorFloats(doc, binChunk, prim.attributes.NORMAL)
          : null
      const colors =
        prim.attributes.COLOR_0 !== undefined
          ? readAccessorFloats(doc, binChunk, prim.attributes.COLOR_0)
          : null
      const colorElemCount =
        prim.attributes.COLOR_0 !== undefined && doc.accessors?.[prim.attributes.COLOR_0]
          ? typeElementCount(doc.accessors[prim.attributes.COLOR_0]!.type)
          : 4

      const matColor =
        prim.material !== undefined
          ? doc.materials?.[prim.material]?.pbrMetallicRoughness?.baseColorFactor
          : undefined
      const baseColor: RgbaTuple = matColor ?? fallbackColor

      const rawIndices =
        prim.indices !== undefined
          ? readAccessorIndices(doc, binChunk, prim.indices)
          : (() => {
              const seq = new Uint32Array(vertCount)
              for (let i = 0; i < vertCount; i++) seq[i] = i
              return seq
            })()
      if (!rawIndices) continue

      const baseVertex = Math.floor(vertAccum.length / VERTEX_FLOATS)
      if (baseVertex + vertCount > 65535) {
        throw new AssetLoadError({
          uri: label,
          reason: "GLB exceeds Uint16 vertex budget (65,535 vertices)"
        })
      }

      // Compute fallback face normals per vertex if NORMAL attribute was omitted
      const computedNormals = normals ? null : new Float32Array(vertCount * 3)
      if (computedNormals) {
        for (let t = 0; t + 2 < rawIndices.length; t += 3) {
          const i0 = rawIndices[t]!
          const i1 = rawIndices[t + 1]!
          const i2 = rawIndices[t + 2]!
          const ax = positions[i0 * 3]!, ay = positions[i0 * 3 + 1]!, az = positions[i0 * 3 + 2]!
          const bx = positions[i1 * 3]!, by = positions[i1 * 3 + 1]!, bz = positions[i1 * 3 + 2]!
          const cx = positions[i2 * 3]!, cy = positions[i2 * 3 + 1]!, cz = positions[i2 * 3 + 2]!
          const e1x = bx - ax, e1y = by - ay, e1z = bz - az
          const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
          const fnx = e1y * e2z - e1z * e2y
          const fny = e1z * e2x - e1x * e2z
          const fnz = e1x * e2y - e1y * e2x
          for (const idx of [i0, i1, i2]) {
            computedNormals[idx * 3] = (computedNormals[idx * 3] ?? 0) + fnx
            computedNormals[idx * 3 + 1] = (computedNormals[idx * 3 + 1] ?? 0) + fny
            computedNormals[idx * 3 + 2] = (computedNormals[idx * 3 + 2] ?? 0) + fnz
          }
        }
      }

      for (let v = 0; v < vertCount; v++) {
        const [px, py, pz] = transformPos(
          item.worldMatrix,
          positions[v * 3]!,
          positions[v * 3 + 1]!,
          positions[v * 3 + 2]!
        )
        if (px < minX) minX = px
        if (py < minY) minY = py
        if (pz < minZ) minZ = pz
        if (px > maxX) maxX = px
        if (py > maxY) maxY = py
        if (pz > maxZ) maxZ = pz

        const nSrc = normals ?? computedNormals!
        const [nx, ny, nz] = transformNormal(
          item.worldMatrix,
          nSrc[v * 3]!,
          nSrc[v * 3 + 1]!,
          nSrc[v * 3 + 2]!
        )

        let r = baseColor[0]
        let g = baseColor[1]
        let b = baseColor[2]
        let a = baseColor[3]
        if (colors) {
          r *= colors[v * colorElemCount]!
          g *= colors[v * colorElemCount + 1]!
          b *= colors[v * colorElemCount + 2]!
          if (colorElemCount >= 4) a *= colors[v * colorElemCount + 3]!
        }

        vertAccum.push(px, py, pz, nx, ny, nz, r, g, b, a)
      }

      for (let i = 0; i < rawIndices.length; i++) {
        indexAccum.push(baseVertex + rawIndices[i]!)
      }
    }
  }

  const vertexCount = Math.floor(vertAccum.length / VERTEX_FLOATS)
  if (vertexCount === 0 || indexAccum.length === 0) {
    throw new AssetLoadError({ uri: label, reason: "GLB decoded zero renderable triangles" })
  }

  const geometry: GeometryData = {
    label,
    vertices: Float32Array.from(vertAccum),
    indices: Uint16Array.from(indexAccum)
  }

  return {
    label,
    generator: doc.asset?.generator ?? "unknown",
    meshCount: meshDrawList.length,
    vertexCount,
    triangleCount: Math.floor(indexAccum.length / 3),
    geometry,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ]
  }
}

/** Effect-wrapped GLB parser returning typed `AssetLoadError` on failure. */
export const parseGlbToGeometryData = (
  input: ArrayBuffer | Uint8Array,
  label = "glb-mesh",
  fallbackColor?: RgbaTuple
): Effect.Effect<ParsedGlbResult, AssetLoadError> =>
  Effect.try({
    try: () => parseGlbSync(input, label, fallbackColor),
    catch: (err) =>
      err instanceof AssetLoadError
        ? err
        : new AssetLoadError({
            uri: label,
            reason: err instanceof Error ? err.message : String(err)
          })
  })

/**
 * Encodes an `@openagentsinc/effect-3d` `GeometryData` mesh into a spec-compliant
 * glTF 2.0 binary (`.glb`) Uint8Array (POSITION + NORMAL + COLOR_0 + Uint16 indices).
 */
export const encodeGlbFromGeometryData = (
  geometry: GeometryData,
  generator = "@openagentsinc/effect-3d/gltf-lite"
): Uint8Array => {
  const vertexCount = Math.floor(geometry.vertices.length / VERTEX_FLOATS)
  const indexCount = geometry.indices.length

  const positions = new Float32Array(vertexCount * 3)
  const normals = new Float32Array(vertexCount * 3)
  const colors = new Float32Array(vertexCount * 4)

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  for (let v = 0; v < vertexCount; v++) {
    const base = v * VERTEX_FLOATS
    const px = geometry.vertices[base + 0]!
    const py = geometry.vertices[base + 1]!
    const pz = geometry.vertices[base + 2]!
    positions[v * 3 + 0] = px
    positions[v * 3 + 1] = py
    positions[v * 3 + 2] = pz
    if (px < minX) minX = px
    if (py < minY) minY = py
    if (pz < minZ) minZ = pz
    if (px > maxX) maxX = px
    if (py > maxY) maxY = py
    if (pz > maxZ) maxZ = pz

    normals[v * 3 + 0] = geometry.vertices[base + 3]!
    normals[v * 3 + 1] = geometry.vertices[base + 4]!
    normals[v * 3 + 2] = geometry.vertices[base + 5]!

    colors[v * 4 + 0] = geometry.vertices[base + 6]!
    colors[v * 4 + 1] = geometry.vertices[base + 7]!
    colors[v * 4 + 2] = geometry.vertices[base + 8]!
    colors[v * 4 + 3] = geometry.vertices[base + 9]!
  }

  const posBytes = new Uint8Array(positions.buffer)
  const normBytes = new Uint8Array(normals.buffer)
  const colBytes = new Uint8Array(colors.buffer)
  const idxBytes = new Uint8Array(geometry.indices.buffer, geometry.indices.byteOffset, geometry.indices.byteLength)

  const align4 = (n: number): number => (n + 3) & ~3
  const posOff = 0
  const normOff = align4(posOff + posBytes.byteLength)
  const colOff = align4(normOff + normBytes.byteLength)
  const idxOff = align4(colOff + colBytes.byteLength)
  const binLength = align4(idxOff + idxBytes.byteLength)

  const binBuf = new Uint8Array(binLength)
  binBuf.set(posBytes, posOff)
  binBuf.set(normBytes, normOff)
  binBuf.set(colBytes, colOff)
  binBuf.set(idxBytes, idxOff)

  const gltf = {
    asset: { version: "2.0", generator },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: geometry.label, mesh: 0 }],
    meshes: [
      {
        name: geometry.label,
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 },
            indices: 3,
            mode: 4
          }
        ]
      }
    ],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteOffset: posOff, byteLength: posBytes.byteLength, target: 34962 },
      { buffer: 0, byteOffset: normOff, byteLength: normBytes.byteLength, target: 34962 },
      { buffer: 0, byteOffset: colOff, byteLength: colBytes.byteLength, target: 34962 },
      { buffer: 0, byteOffset: idxOff, byteLength: idxBytes.byteLength, target: 34963 }
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: COMP_FLOAT,
        count: vertexCount,
        type: "VEC3",
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ]
      },
      { bufferView: 1, componentType: COMP_FLOAT, count: vertexCount, type: "VEC3" },
      { bufferView: 2, componentType: COMP_FLOAT, count: vertexCount, type: "VEC4" },
      { bufferView: 3, componentType: COMP_UNSIGNED_SHORT, count: indexCount, type: "SCALAR" }
    ]
  }

  const rawJson = new TextEncoder().encode(JSON.stringify(gltf))
  const jsonLength = align4(rawJson.byteLength)
  const totalLength = 12 + 8 + jsonLength + 8 + binLength
  const out = new Uint8Array(totalLength)
  const dv = new DataView(out.buffer)

  // Header
  dv.setUint32(0, GLB_MAGIC, true)
  dv.setUint32(4, GLB_VERSION, true)
  dv.setUint32(8, totalLength, true)

  // JSON chunk (space-padded to 4-byte boundary per glTF 2.0 spec)
  dv.setUint32(12, jsonLength, true)
  dv.setUint32(16, CHUNK_JSON, true)
  out.set(rawJson, 20)
  for (let i = rawJson.byteLength; i < jsonLength; i++) {
    out[20 + i] = 0x20
  }

  // BIN chunk (zero-padded to 4-byte boundary)
  const binChunkStart = 20 + jsonLength
  dv.setUint32(binChunkStart, binLength, true)
  dv.setUint32(binChunkStart + 4, CHUNK_BIN, true)
  out.set(binBuf, binChunkStart + 8)

  return out
}
