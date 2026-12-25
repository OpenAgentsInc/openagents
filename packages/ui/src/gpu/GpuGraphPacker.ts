/**
 * Zero-GC instance packer, spatial hit-testing, and `@coax/gpu/{frame,registry}.coax`
 * upload admission for `250`–`50,000`-node `GpuGraphLayer` (`#15056`).
 */
import { sanitizeGpuF32, THEME_GPU_GLOBALS_BYTES } from "./ThemeUniforms.ts"

export const GPU_GRAPH_LAYER_THRESHOLD = 200
export const GPU_GRAPH_MAX_NODES = 50_000
export const GPU_GRAPH_MAX_INSTANCES = 350_016
export const GRAPH_INSTANCE_FLOATS = 12
export const GRAPH_INSTANCE_BYTES = 48
export const GRAPH_LAYER_UNIFORM_BYTES = 32

export type GraphToneName =
  | "faint"
  | "muted"
  | "primary"
  | "accent"
  | "ok"
  | "alert"
  | "warn"
  | "info"

export const graphToneToCode = (tone: GraphToneName | undefined): number => {
  switch (tone ?? "muted") {
    case "faint":
      return 0
    case "muted":
      return 1
    case "primary":
      return 2
    case "accent":
      return 3
    case "ok":
      return 4
    case "alert":
      return 5
    case "warn":
      return 6
    case "info":
      return 7
  }
}

export const shouldUseGpuGraphLayer = (nodeCount: number): boolean =>
  Number.isFinite(nodeCount) && nodeCount > GPU_GRAPH_LAYER_THRESHOLD

export interface GraphNodeInput {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly radius?: number | undefined
  readonly tone?: GraphToneName | undefined
  readonly kind?: "ring" | "dot" | "center" | "person" | "agent" | "thing" | undefined
  readonly working?: boolean | undefined
  readonly focused?: boolean | undefined
  readonly selected?: boolean | undefined
  readonly dimmed?: boolean | undefined
  readonly strokeWidth?: number | undefined
  readonly hitX?: number | undefined
  readonly hitY?: number | undefined
  readonly hitWidth?: number | undefined
  readonly hitHeight?: number | undefined
  readonly interactive?: boolean | undefined
}

export interface GraphEdgeInput {
  readonly id?: string | undefined
  readonly from?: string | number | undefined
  readonly to?: string | number | undefined
  readonly d?: string | undefined
  readonly x0?: number | undefined
  readonly y0?: number | undefined
  readonly cx0?: number | undefined
  readonly cy0?: number | undefined
  readonly cx1?: number | undefined
  readonly cy1?: number | undefined
  readonly x1?: number | undefined
  readonly y1?: number | undefined
  readonly tone?: GraphToneName | undefined
  readonly strokeWidth?: number | undefined
  readonly flowing?: boolean | undefined
  readonly dashed?: boolean | undefined
  readonly dimmed?: boolean | undefined
}

export interface GraphBoxInput {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly cornerRadius?: number | undefined
  readonly isContainer?: boolean | undefined
  readonly tone?: GraphToneName | undefined
  readonly strokeWidth?: number | undefined
  readonly dimmed?: boolean | undefined
}

export interface GraphHaloInput {
  readonly x: number
  readonly y: number
  readonly radius: number
}

export interface PackGraphInstancesInput {
  readonly nodes: ReadonlyArray<GraphNodeInput>
  readonly pins?: ReadonlyArray<GraphNodeInput> | undefined
  readonly edges?: ReadonlyArray<GraphEdgeInput> | undefined
  readonly boxes?: ReadonlyArray<GraphBoxInput> | undefined
  readonly halo?: GraphHaloInput | null | undefined
}

export interface PackedGraphInstances {
  readonly buffer: Float32Array
  readonly instanceCount: number
  readonly nodeCount: number
  readonly edgeSegmentCount: number
  readonly boxCount: number
  readonly animated: boolean
  readonly admitted: boolean
}

export interface GraphUploadAdmission {
  readonly accepted: boolean
  readonly reason?: string | undefined
  readonly totalWords: number
  readonly instanceCount: number
}

/**
 * Mirrors `@coax/gpu/frame.coax` (`rf_pass`) and `@coax/gpu/registry.coax` (`rr_buffer_words`)
 * range/alignment/capacity admission before uploading instance data to `GPUDevice.queue`.
 */
export const admitGraphUpload = (params: {
  readonly widthPx: number
  readonly heightPx: number
  readonly instanceCount: number
  readonly byteLength: number
  readonly byteAlignment?: number | undefined
  readonly maxNodes?: number | undefined
}): GraphUploadAdmission => {
  const maxInstances =
    params.maxNodes !== undefined ? params.maxNodes * 7 + 16 : GPU_GRAPH_MAX_INSTANCES
  if (
    !Number.isFinite(params.widthPx) ||
    !Number.isFinite(params.heightPx) ||
    params.widthPx < 1 ||
    params.widthPx > 65_536 ||
    params.heightPx < 1 ||
    params.heightPx > 65_536
  ) {
    return { accepted: false, reason: "bad_viewport", totalWords: 0, instanceCount: 0 }
  }
  if (
    !Number.isInteger(params.instanceCount) ||
    params.instanceCount < 0 ||
    params.instanceCount > maxInstances
  ) {
    return { accepted: false, reason: "capacity", totalWords: 0, instanceCount: params.instanceCount }
  }
  const align = params.byteAlignment ?? 16
  if (
    align !== 4 &&
    align !== 8 &&
    align !== 16 &&
    align !== 32 &&
    align !== 64 &&
    align !== 128 &&
    align !== 256
  ) {
    return { accepted: false, reason: "bad_alignment", totalWords: 0, instanceCount: params.instanceCount }
  }
  const requiredBytes = params.instanceCount * GRAPH_INSTANCE_BYTES
  if (params.byteLength < requiredBytes || params.byteLength % 4 !== 0 || params.byteLength > 268_435_456) {
    return { accepted: false, reason: "bad_upload", totalWords: 0, instanceCount: params.instanceCount }
  }
  return {
    accepted: true,
    totalWords:
      Math.ceil(requiredBytes / 4) + (THEME_GPU_GLOBALS_BYTES + GRAPH_LAYER_UNIFORM_BYTES) / 4,
    instanceCount: params.instanceCount
  }
}

const skipSeparators = (s: string, start: number): number => {
  let i = start
  const len = s.length
  while (i < len) {
    const c = s.charCodeAt(i)
    if (c === 32 || c === 44 || c === 9 || c === 10 || c === 13) {
      i += 1
    } else {
      break
    }
  }
  return i
}

const readSvgNumber = (s: string, start: number, outNext: { idx: number }): number => {
  const i0 = skipSeparators(s, start)
  let i = i0
  const len = s.length
  if (i < len && (s.charCodeAt(i) === 45 || s.charCodeAt(i) === 43)) i += 1
  while (i < len) {
    const c = s.charCodeAt(i)
    if ((c >= 48 && c <= 57) || c === 46 || c === 101 || c === 69) {
      i += 1
    } else if ((c === 45 || c === 43) && (s.charCodeAt(i - 1) === 101 || s.charCodeAt(i - 1) === 69)) {
      i += 1
    } else {
      break
    }
  }
  outNext.idx = i
  if (i === i0) return Number.NaN
  return Number.parseFloat(s.slice(i0, i))
}

export const writeGraphInstancePrim = (
  buf: Float32Array,
  instIndex: number,
  p0x: number,
  p0y: number,
  p0z: number,
  p0w: number,
  p1x: number,
  p1y: number,
  p1z: number,
  p1w: number,
  kind: number,
  toneCode: number,
  strokeAndStyle: number,
  dimFactor: number
): void => {
  const base = instIndex * GRAPH_INSTANCE_FLOATS
  buf[base + 0] = sanitizeGpuF32(p0x)
  buf[base + 1] = sanitizeGpuF32(p0y)
  buf[base + 2] = sanitizeGpuF32(p0z)
  buf[base + 3] = sanitizeGpuF32(p0w)
  buf[base + 4] = sanitizeGpuF32(p1x)
  buf[base + 5] = sanitizeGpuF32(p1y)
  buf[base + 6] = sanitizeGpuF32(p1z)
  buf[base + 7] = sanitizeGpuF32(p1w)
  buf[base + 8] = kind
  buf[base + 9] = toneCode
  buf[base + 10] = sanitizeGpuF32(strokeAndStyle)
  buf[base + 11] = sanitizeGpuF32(dimFactor)
}

const ensureFloatCapacity = (buf: Float32Array, nextInstCount: number): Float32Array => {
  const neededFloats = nextInstCount * GRAPH_INSTANCE_FLOATS
  if (buf.length >= neededFloats) return buf
  const grownFloats = Math.min(
    GPU_GRAPH_MAX_INSTANCES * GRAPH_INSTANCE_FLOATS,
    Math.max(neededFloats, buf.length * 2)
  )
  const nextBuf = new Float32Array(grownFloats)
  nextBuf.set(buf.subarray(0, Math.min(buf.length, grownFloats)))
  return nextBuf
}

/**
 * Packs up to `50,000` graph nodes, MIMO pins, cubic Bézier edges, `DataflowGraph` boxes,
 * and radial halos into a flat 16-byte-aligned `Float32Array` (`12 x f32` = `48` bytes per instance),
 * clamping total instances strictly within `admitGraphUpload` capacity (`GPU_GRAPH_MAX_INSTANCES`).
 */
export const packGraphInstances = (
  inputOrNodes: PackGraphInstancesInput | ReadonlyArray<GraphNodeInput>,
  maybeEdges?: ReadonlyArray<GraphEdgeInput>,
  reuseBuffer?: Float32Array
): PackedGraphInstances => {
  const input: PackGraphInstancesInput = Array.isArray(inputOrNodes)
    ? { nodes: inputOrNodes, edges: maybeEdges }
    : (inputOrNodes as PackGraphInstancesInput)

  const cappedNodes =
    input.nodes.length > GPU_GRAPH_MAX_NODES
      ? input.nodes.slice(0, GPU_GRAPH_MAX_NODES)
      : input.nodes
  const rawBoxes = input.boxes ?? []
  const cappedBoxes =
    rawBoxes.length > GPU_GRAPH_MAX_NODES ? rawBoxes.slice(0, GPU_GRAPH_MAX_NODES) : rawBoxes
  const rawEdges = input.edges ?? []
  const cappedEdges =
    rawEdges.length > GPU_GRAPH_MAX_NODES * 2
      ? rawEdges.slice(0, GPU_GRAPH_MAX_NODES * 2)
      : rawEdges
  const rawPins = input.pins ?? []
  const halo = input.halo ?? null

  // Reserve guaranteed instance budget for cappedNodes first so nodeCount stays exact
  const reservedNodeSlots = cappedNodes.length
  const maxNonNodeInstances = Math.max(0, GPU_GRAPH_MAX_INSTANCES - reservedNodeSlots)

  const initialEstInstances = Math.min(
    GPU_GRAPH_MAX_INSTANCES,
    Math.max(
      1,
      (halo ? 1 : 0) +
        cappedBoxes.length +
        cappedEdges.length * 2 +
        cappedNodes.length +
        rawPins.length
    )
  )
  const initialFloats = initialEstInstances * GRAPH_INSTANCE_FLOATS
  let buf =
    reuseBuffer !== undefined && reuseBuffer.length >= initialFloats
      ? reuseBuffer
      : new Float32Array(initialFloats)

  let cursor = 0
  let emittedBoxes = 0
  let edgeSegs = 0
  let animated = false
  const parseCursor = { idx: 0 }

  // 1. Optional radial center halo
  if (halo !== null && halo.radius > 0 && cursor < maxNonNodeInstances) {
    buf = ensureFloatCapacity(buf, cursor + 1)
    writeGraphInstancePrim(buf, cursor, halo.x, halo.y, halo.radius, 0, 0, 0, 0, 0, 3, 0, 1, 1)
    cursor += 1
  }

  // 2. Composite containers & leaf unit rounded boxes (`DataflowGraph`)
  for (let i = 0; i < cappedBoxes.length && cursor < maxNonNodeInstances; i += 1) {
    const b = cappedBoxes[i]!
    const tone = graphToneToCode(b.tone ?? (b.isContainer ? "faint" : "muted"))
    const sw = b.strokeWidth ?? 1.1
    const dim = b.dimmed ? 0.15 : 1.0
    buf = ensureFloatCapacity(buf, cursor + 1)
    writeGraphInstancePrim(
      buf,
      cursor,
      b.x,
      b.y,
      b.width,
      b.height,
      b.cornerRadius ?? (b.isContainer ? 12 : 8),
      b.isContainer ? 0 : 1,
      0,
      0,
      2,
      tone,
      sw,
      dim
    )
    cursor += 1
    emittedBoxes += 1
  }

  // 3. Analytic cubic Bézier edges (`SplineGraph` splines & `DataflowGraph` conduits)
  for (let i = 0; i < cappedEdges.length && cursor < maxNonNodeInstances; i += 1) {
    const e = cappedEdges[i]!
    const tone = graphToneToCode(e.tone ?? "faint")
    const baseSw = Math.max(0.75, Math.min(4.0, e.strokeWidth ?? 1.15))
    const styleOffset = e.dashed ? 20 : e.flowing ? 10 : 0
    if (e.flowing) animated = true
    const encodedSw = baseSw + styleOffset
    const dim = e.dimmed ? 0.15 : 1.0

    if (typeof e.d === "string" && e.d.length > 0) {
      const d = e.d
      let idx = skipSeparators(d, 0)
      if (idx < d.length && (d.charCodeAt(idx) === 77 || d.charCodeAt(idx) === 109)) {
        idx += 1
        let curX = readSvgNumber(d, idx, parseCursor)
        let curY = readSvgNumber(d, parseCursor.idx, parseCursor)
        idx = skipSeparators(d, parseCursor.idx)
        while (idx < d.length && cursor < maxNonNodeInstances) {
          const cmd = d.charCodeAt(idx)
          if (cmd === 67 || cmd === 99) {
            idx += 1
            while (idx < d.length && cursor < maxNonNodeInstances) {
              const nextChar = d.charCodeAt(skipSeparators(d, idx))
              if ((nextChar >= 65 && nextChar <= 90) || (nextChar >= 97 && nextChar <= 122)) {
                break
              }
              const cx0 = readSvgNumber(d, idx, parseCursor)
              const cy0 = readSvgNumber(d, parseCursor.idx, parseCursor)
              const cx1 = readSvgNumber(d, parseCursor.idx, parseCursor)
              const cy1 = readSvgNumber(d, parseCursor.idx, parseCursor)
              const x1 = readSvgNumber(d, parseCursor.idx, parseCursor)
              const y1 = readSvgNumber(d, parseCursor.idx, parseCursor)
              idx = skipSeparators(d, parseCursor.idx)
              if (Number.isFinite(cx0) && Number.isFinite(y1)) {
                buf = ensureFloatCapacity(buf, cursor + 1)
                writeGraphInstancePrim(
                  buf,
                  cursor,
                  curX,
                  curY,
                  cx0,
                  cy0,
                  cx1,
                  cy1,
                  x1,
                  y1,
                  0,
                  tone,
                  encodedSw,
                  dim
                )
                cursor += 1
                edgeSegs += 1
                curX = x1
                curY = y1
              } else {
                break
              }
            }
          } else {
            break
          }
        }
        continue
      }
    }

    const x0 = e.x0 ?? 0
    const y0 = e.y0 ?? 0
    const x1 = e.x1 ?? x0
    const y1 = e.y1 ?? y0
    const dx = (x1 - x0) * 0.45
    const cx0 = e.cx0 ?? x0 + dx
    const cy0 = e.cy0 ?? y0
    const cx1 = e.cx1 ?? x1 - dx
    const cy1 = e.cy1 ?? y1
    buf = ensureFloatCapacity(buf, cursor + 1)
    writeGraphInstancePrim(buf, cursor, x0, y0, cx0, cy0, cx1, cy1, x1, y1, 0, tone, encodedSw, dim)
    cursor += 1
    edgeSegs += 1
  }

  // 4. Optional MIMO input/output pin rings (`DataflowGraph`)
  for (let i = 0; i < rawPins.length && cursor < maxNonNodeInstances; i += 1) {
    const p = rawPins[i]!
    const radius = p.radius ?? 3.5
    const tone = graphToneToCode(p.tone ?? "muted")
    const sw = p.strokeWidth ?? 1.2
    const dim = p.dimmed ? 0.15 : 1.0
    buf = ensureFloatCapacity(buf, cursor + 1)
    writeGraphInstancePrim(buf, cursor, p.x, p.y, radius, 0, 0, 0, 0, 0, 1, tone, sw, dim)
    cursor += 1
  }

  // 5. Primary SDF RingGlyph nodes (drawn crisp above boxes/edges/pins)
  buf = ensureFloatCapacity(buf, cursor + cappedNodes.length)
  for (let i = 0; i < cappedNodes.length && cursor < GPU_GRAPH_MAX_INSTANCES; i += 1) {
    const n = cappedNodes[i]!
    const radius = n.radius ?? (n.kind === "center" ? 7 : 5)
    const innerMode =
      n.kind === "dot" || n.kind === "person" ? 1 : n.kind === "center" ? 2 : 0
    const arcMode = n.working ? 1 : 0
    if (n.working) animated = true
    const phase = (i % 16) * 0.3926991
    const tone = graphToneToCode(
      n.tone ?? (n.selected || n.focused ? "accent" : n.working ? "primary" : "muted")
    )
    const sw = n.strokeWidth ?? (n.selected || n.focused ? 1.8 : 1.45)
    const dim = n.dimmed ? 0.15 : 1.0
    writeGraphInstancePrim(buf, cursor, n.x, n.y, radius, innerMode, arcMode, phase, 0, 0, 1, tone, sw, dim)
    cursor += 1
  }

  const finalView = buf.subarray(0, Math.max(GRAPH_INSTANCE_FLOATS, cursor * GRAPH_INSTANCE_FLOATS))
  if (cursor === 0) {
    writeGraphInstancePrim(finalView, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0)
  }

  const admission = admitGraphUpload({
    widthPx: 1280,
    heightPx: 720,
    instanceCount: cursor,
    byteLength: finalView.byteLength
  })

  return {
    buffer: finalView,
    instanceCount: cursor,
    nodeCount: cappedNodes.length,
    edgeSegmentCount: edgeSegs,
    boxCount: emittedBoxes,
    animated,
    admitted: admission.accepted
  }
}

export const hitTestGraphNode = (
  nodes: ReadonlyArray<GraphNodeInput>,
  graphX: number,
  graphY: number,
  padPx = 10
): string | null => {
  let bestId: string | null = null
  let bestDist2 = Number.POSITIVE_INFINITY
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const n = nodes[i]!
    if (n.interactive === false) continue
    if (n.hitWidth !== undefined && n.hitHeight !== undefined) {
      const hx = n.hitX ?? n.x
      const hy = n.hitY ?? n.y
      if (
        graphX >= hx - 4 &&
        graphX <= hx + n.hitWidth + 4 &&
        graphY >= hy - 4 &&
        graphY <= hy + n.hitHeight + 4
      ) {
        return n.id
      }
      continue
    }
    const r = (n.radius ?? 6) + padPx
    const dx = graphX - n.x
    const dy = graphY - n.y
    const d2 = dx * dx + dy * dy
    if (d2 <= r * r && d2 < bestDist2) {
      bestDist2 = d2
      bestId = n.id
    }
  }
  return bestId
}
