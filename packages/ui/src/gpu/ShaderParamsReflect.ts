/**
 * Workstream 9 (#15157): Shader-Struct Parameter Reflection, Storybook `InspectorCard`
 * Descriptor Bridge, Byte-Exact Little-Endian Uniform Packer, and Deterministic CPU
 * Reference Rasterizer + Golden PNG/FNV-1a Helper.
 *
 * Mirrors `#authority` Coax contracts in:
 *   - `runtime/local/ui/ui3d/shader_params.coax`
 *   - `runtime/local/ui/ui3d/cpu_raster.coax`
 *
 * 100% browser- and SSR-safe (zero `node:*` imports).
 */
import type { InspectorCardOptions } from "../InspectorCard.ts"

// ---- ShaderParamKind (matches `runtime/local/ui/ui3d/shader_params.coax`) ----
export const SHADER_PARAM_KIND = {
  FLOAT: 0,
  INT: 1,
  BOOL_U32: 2,
  COLOR_RGBA: 3,
  VEC2: 4
} as const

export type ShaderParamKind = (typeof SHADER_PARAM_KIND)[keyof typeof SHADER_PARAM_KIND]

export const SHADER_PARAM_FLAG_NONE = 0
export const SHADER_PARAM_FLAG_SNAP_STEP = 1

export const SHADER_PARAM_INT_MIN_F32 = -2147483520
export const SHADER_PARAM_INT_MAX_F32 = 2147483520

// ---- CPU Reference Rasterizer constants (matches `runtime/local/ui/ui3d/cpu_raster.coax`) ----
export const CPU_RASTER_MAX_ITERS = 256

export const CPU_RASTER_SCENE = {
  PRESENCE_ORB: 0,
  VOICE_WAVEFORM: 1,
  ROUNDED_SLAB: 2
} as const

export type CpuRasterSceneId = (typeof CPU_RASTER_SCENE)[keyof typeof CPU_RASTER_SCENE]

export const CPU_RASTER_THEME = {
  DARKLIT: 0,
  ARCADE: 1,
  PSIONIC: 2
} as const

export type CpuRasterThemeCode = (typeof CPU_RASTER_THEME)[keyof typeof CPU_RASTER_THEME]

export type ShaderControlType = "slider" | "integer" | "toggle" | "color" | "vec2"

export type ShaderParamValue =
  | number
  | boolean
  | readonly [number, number]
  | readonly [number, number, number, number]
  | readonly number[]

export interface ShaderParamEnumOption {
  readonly value: number
  readonly label: string
}

export interface ShaderParamDesc {
  readonly name: string
  readonly label: string
  readonly structName: string
  readonly fieldName: string
  readonly lane?: "x" | "y" | "z" | "w" | undefined
  readonly kind: ShaderParamKind
  readonly offsetBytes: number
  readonly byteSize: number
  readonly alignBytes: number
  readonly minVal: number
  readonly maxVal: number
  readonly stepVal: number
  readonly defaultVal: number
  readonly flags: number
  readonly enumOptions?: readonly ShaderParamEnumOption[] | undefined
}

export interface ShaderControlDescriptor {
  readonly id: string
  readonly name: string
  readonly label: string
  readonly controlType: ShaderControlType
  readonly kind: ShaderParamKind
  readonly offsetBytes: number
  readonly min: number
  readonly max: number
  readonly step: number
  readonly defaultValue:
    | number
    | boolean
    | readonly [number, number]
    | readonly [number, number, number, number]
  readonly options?: readonly ShaderParamEnumOption[] | undefined
  readonly desc: ShaderParamDesc
}

export interface ShaderParamSchema {
  readonly structName: string
  readonly byteLength: number
  readonly params: readonly ShaderParamDesc[]
  readonly controls: readonly ShaderControlDescriptor[]
}

export interface CpuRasterConfig {
  readonly sceneId: CpuRasterSceneId
  readonly width: number
  readonly height: number
  readonly maxIters?: number | undefined
  readonly timeSec?: number | undefined
  readonly energy?: number | undefined
  readonly reducedMotion?: boolean | undefined
  readonly themeCode?: CpuRasterThemeCode | undefined
}

export interface CpuRasterReceipt {
  readonly width: number
  readonly height: number
  readonly pixelsWritten: number
  readonly itersCapped: number
  readonly fnv1aHash: bigint
  readonly fnv1aHex: string
}

export interface CpuReferenceFrame extends CpuRasterReceipt {
  readonly rgba8: Uint8Array
}

export interface GoldenRasterSnapshot {
  readonly receipt: CpuRasterReceipt
  readonly rgba8: Uint8Array
  readonly pngBytes: Uint8Array
  readonly pixelHashHex: string
  readonly pngHashHex: string
}

// ---- Kind metadata (exact parity with `shader_params.coax`) ----

export const shaderParamByteSize = (kind: number): number => {
  if (
    kind === SHADER_PARAM_KIND.FLOAT ||
    kind === SHADER_PARAM_KIND.INT ||
    kind === SHADER_PARAM_KIND.BOOL_U32
  ) {
    return 4
  }
  if (kind === SHADER_PARAM_KIND.VEC2) return 8
  if (kind === SHADER_PARAM_KIND.COLOR_RGBA) return 16
  return 0
}

export const shaderParamAlignBytes = (kind: number): number => {
  if (
    kind === SHADER_PARAM_KIND.FLOAT ||
    kind === SHADER_PARAM_KIND.INT ||
    kind === SHADER_PARAM_KIND.BOOL_U32
  ) {
    return 4
  }
  if (kind === SHADER_PARAM_KIND.VEC2) return 8
  if (kind === SHADER_PARAM_KIND.COLOR_RGBA) return 16
  return 0
}

export const shaderParamLaneCount = (kind: number): number => {
  if (
    kind === SHADER_PARAM_KIND.FLOAT ||
    kind === SHADER_PARAM_KIND.INT ||
    kind === SHADER_PARAM_KIND.BOOL_U32
  ) {
    return 1
  }
  if (kind === SHADER_PARAM_KIND.VEC2) return 2
  if (kind === SHADER_PARAM_KIND.COLOR_RGBA) return 4
  return 0
}

const isFiniteF32 = (x: number): boolean => {
  const f = Math.fround(x)
  return Number.isFinite(f)
}

const clampF32 = (x: number, lo: number, hi: number): number => {
  const fx = Math.fround(x)
  const flo = Math.fround(lo)
  const fhi = Math.fround(hi)
  const m = fx > flo ? fx : flo
  return m < fhi ? m : fhi
}

export const validateShaderParamDesc = (d: ShaderParamDesc, dstLen: number): boolean => {
  const sz = shaderParamByteSize(d.kind)
  if (sz === 0) return false
  const al = shaderParamAlignBytes(d.kind)
  if (!Number.isInteger(d.offsetBytes) || d.offsetBytes < 0 || d.offsetBytes > 0xffffffff) {
    return false
  }
  if ((d.offsetBytes & (al - 1)) !== 0) return false
  if (d.offsetBytes > dstLen || sz > dstLen - d.offsetBytes) return false
  if (
    !isFiniteF32(d.minVal) ||
    !isFiniteF32(d.maxVal) ||
    !isFiniteF32(d.defaultVal) ||
    !isFiniteF32(d.stepVal)
  ) {
    return false
  }
  if (Math.fround(d.minVal) > Math.fround(d.maxVal) || Math.fround(d.stepVal) < 0) {
    return false
  }
  return true
}

/**
 * Mirrors `shader_param_sanitize_f32` in `shader_params.coax` using single-precision `Math.fround`:
 * NaN/±Inf -> clamped `defaultVal`, clamp `[minVal, maxVal]`, optional step snap, `-0.0` -> `+0.0`.
 */
export const sanitizeShaderParamF32 = (raw: number, d: ShaderParamDesc): number => {
  const minF = Math.fround(d.minVal)
  const maxF = Math.fround(d.maxVal)
  const stepF = Math.fround(d.stepVal)
  const defV = clampF32(d.defaultVal, minF, maxF)
  let v = isFiniteF32(raw) ? Math.fround(raw) : defV
  v = clampF32(v, minF, maxF)
  if ((d.flags & SHADER_PARAM_FLAG_SNAP_STEP) !== 0 && stepF > 0) {
    const steps = Math.fround(Math.floor(Math.fround(Math.fround(v - minF) / stepF) + 0.5))
    v = clampF32(Math.fround(minF + Math.fround(steps * stepF)), minF, maxF)
  }
  if (v === 0) return 0
  return v
}

const f32ToU32Bits = (v: number): number => {
  const buf = new ArrayBuffer(4)
  const dv = new DataView(buf)
  dv.setFloat32(0, Math.fround(v), true)
  return dv.getUint32(0, true)
}

const writeU32LE = (dst: Uint8Array, off: number, word: number): void => {
  const u = word >>> 0
  dst[off] = u & 0xff
  dst[off + 1] = (u >>> 8) & 0xff
  dst[off + 2] = (u >>> 16) & 0xff
  dst[off + 3] = (u >>> 24) & 0xff
}

const flattenParamValues = (
  descs: readonly ShaderParamDesc[],
  values: Readonly<Record<string, ShaderParamValue>> | readonly number[]
): readonly number[] => {
  if (Array.isArray(values)) {
    return values as readonly number[]
  }
  const map = values as Readonly<Record<string, ShaderParamValue>>
  const flat: number[] = []
  for (const d of descs) {
    const lanes = shaderParamLaneCount(d.kind)
    const entry = map[d.name]
    if (entry === undefined) {
      for (let i = 0; i < lanes; i++) {
        flat.push(d.defaultVal)
      }
    } else if (typeof entry === "boolean") {
      const num = entry ? 1 : 0
      for (let i = 0; i < lanes; i++) {
        flat.push(num)
      }
    } else if (typeof entry === "number") {
      for (let i = 0; i < lanes; i++) {
        flat.push(entry)
      }
    } else {
      for (let i = 0; i < lanes; i++) {
        const laneVal = entry[i]
        flat.push(laneVal === undefined ? d.defaultVal : laneVal)
      }
    }
  }
  return flat
}

/**
 * Atomic little-endian uniform packer into a caller-provided `Uint8Array`,
 * matching `shader_pack_params_le` in `runtime/local/ui/ui3d/shader_params.coax` byte-for-byte.
 * Returns high-water `bytesWritten`, or `0` (without mutating `dstBytes`) on invalid descriptor or overflow.
 */
export const packShaderParamsIntoLE = (
  descs: readonly ShaderParamDesc[],
  values: Readonly<Record<string, ShaderParamValue>> | readonly number[],
  dstBytes: Uint8Array
): number => {
  const flat = flattenParamValues(descs, values)
  const dstLen = dstBytes.byteLength
  const valCount = flat.length

  // Phase 1: Atomic validation pass
  let needLanes = 0
  let maxEnd = 0
  for (const d of descs) {
    if (!validateShaderParamDesc(d, dstLen)) {
      return 0
    }
    const lanes = shaderParamLaneCount(d.kind)
    if (lanes > valCount - needLanes) {
      return 0
    }
    needLanes += lanes
    const endB = d.offsetBytes + shaderParamByteSize(d.kind)
    if (endB > maxEnd) {
      maxEnd = endB
    }
  }

  // Phase 2: Deterministic little-endian packing pass
  let vi = 0
  for (const d of descs) {
    const off = d.offsetBytes
    if (d.kind === SHADER_PARAM_KIND.FLOAT) {
      const val = sanitizeShaderParamF32(flat[vi]!, d)
      writeU32LE(dstBytes, off, f32ToU32Bits(val))
      vi += 1
    } else if (d.kind === SHADER_PARAM_KIND.INT) {
      const val = sanitizeShaderParamF32(flat[vi]!, d)
      const rounded = clampF32(Math.floor(Math.fround(val + 0.5)), SHADER_PARAM_INT_MIN_F32, SHADER_PARAM_INT_MAX_F32)
      const iv = rounded | 0
      writeU32LE(dstBytes, off, iv >>> 0)
      vi += 1
    } else if (d.kind === SHADER_PARAM_KIND.BOOL_U32) {
      const defB = Math.fround(d.defaultVal) >= 0.5 ? 1 : 0
      const raw = flat[vi]!
      const b = isFiniteF32(raw) ? (Math.fround(raw) >= 0.5 ? 1 : 0) : defB
      writeU32LE(dstBytes, off, b)
      vi += 1
    } else if (d.kind === SHADER_PARAM_KIND.VEC2) {
      const vx = sanitizeShaderParamF32(flat[vi]!, d)
      const vy = sanitizeShaderParamF32(flat[vi + 1]!, d)
      writeU32LE(dstBytes, off, f32ToU32Bits(vx))
      writeU32LE(dstBytes, off + 4, f32ToU32Bits(vy))
      vi += 2
    } else {
      const c0 = sanitizeShaderParamF32(flat[vi]!, d)
      const c1 = sanitizeShaderParamF32(flat[vi + 1]!, d)
      const c2 = sanitizeShaderParamF32(flat[vi + 2]!, d)
      const c3 = sanitizeShaderParamF32(flat[vi + 3]!, d)
      writeU32LE(dstBytes, off, f32ToU32Bits(c0))
      writeU32LE(dstBytes, off + 4, f32ToU32Bits(c1))
      writeU32LE(dstBytes, off + 8, f32ToU32Bits(c2))
      writeU32LE(dstBytes, off + 12, f32ToU32Bits(c3))
      vi += 4
    }
  }

  return maxEnd
}

/**
 * Convenience uniform packer allocating a zero-initialized `Uint8Array` of the schema's aligned byte size.
 */
export const packShaderParamsLE = (
  schemaOrDescs: ShaderParamSchema | readonly ShaderParamDesc[],
  values: Readonly<Record<string, ShaderParamValue>> | readonly number[],
  byteLengthOverride?: number
): Uint8Array => {
  const descs = Array.isArray(schemaOrDescs)
    ? (schemaOrDescs as readonly ShaderParamDesc[])
    : (schemaOrDescs as ShaderParamSchema).params
  let size = byteLengthOverride ?? (Array.isArray(schemaOrDescs) ? 0 : (schemaOrDescs as ShaderParamSchema).byteLength)
  if (size <= 0) {
    for (const d of descs) {
      const end = d.offsetBytes + shaderParamByteSize(d.kind)
      if (end > size) size = end
    }
    if (size > 0) {
      size = (size + 15) & ~15
    }
  }
  const out = new Uint8Array(size)
  if (descs.length === 0) return out
  const written = packShaderParamsIntoLE(descs, values, out)
  if (written === 0) {
    throw new Error("packShaderParamsLE: invalid parameter descriptor, value lane count, or buffer overflow")
  }
  return out
}

// ---- Coax Shader Struct Reflection (`@shader_param(...)`, `// @param ...`, and V4 lane comments) ----

const titleCaseName = (raw: string): string =>
  raw
    .replace(/_(f32|u32|s32|px|css_px)$/i, "")
    .split(/[_\s-]+/)
    .filter((p) => p.length > 0)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ")

const parseKindToken = (raw: string | undefined, coaxType: string): ShaderParamKind => {
  const t = (raw ?? "").trim().toLowerCase()
  if (t === "float" || t === "f32" || t === "param_float" || t === "0") return SHADER_PARAM_KIND.FLOAT
  if (t === "int" || t === "s32" || t === "i32" || t === "param_int" || t === "1") return SHADER_PARAM_KIND.INT
  if (t === "bool" || t === "bool_u32" || t === "toggle" || t === "param_bool_u32" || t === "2") {
    return SHADER_PARAM_KIND.BOOL_U32
  }
  if (t === "color" || t === "color_rgba" || t === "rgba" || t === "param_color_rgba" || t === "3") {
    return SHADER_PARAM_KIND.COLOR_RGBA
  }
  if (t === "vec2" || t === "v2" || t === "param_vec2" || t === "4") return SHADER_PARAM_KIND.VEC2

  const ct = coaxType.trim()
  if (ct === "s32" || ct === "i32") return SHADER_PARAM_KIND.INT
  if (ct === "u32") return SHADER_PARAM_KIND.BOOL_U32
  if (ct === "V2") return SHADER_PARAM_KIND.VEC2
  if (ct === "V4") return SHADER_PARAM_KIND.COLOR_RGBA
  return SHADER_PARAM_KIND.FLOAT
}

const coaxTypeLayout = (coaxType: string): { readonly size: number; readonly align: number } => {
  const t = coaxType.trim()
  if (t === "V4") return { size: 16, align: 16 }
  if (t === "V3") return { size: 16, align: 16 }
  if (t === "V2") return { size: 8, align: 8 }
  return { size: 4, align: 4 }
}

interface ParsedAnnotation {
  readonly lane?: "x" | "y" | "z" | "w" | undefined
  readonly name?: string | undefined
  readonly label?: string | undefined
  readonly kind?: string | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly defaultVal?: number | undefined
  readonly flags?: number | undefined
  readonly enumOptions?: readonly ShaderParamEnumOption[] | undefined
}

const parseKeyValueAttrs = (body: string): ParsedAnnotation => {
  const kv: Record<string, string> = {}
  const re = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,)]+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) {
    const key = m[1]!.toLowerCase()
    const val = m[2] ?? m[3] ?? m[4] ?? ""
    kv[key] = val
  }
  const parseNum = (s: string | undefined): number | undefined => {
    if (s === undefined) return undefined
    const n = Number(s)
    return Number.isFinite(n) ? n : undefined
  }
  const laneRaw = kv["lane"]?.toLowerCase()
  const lane =
    laneRaw === "x" || laneRaw === "y" || laneRaw === "z" || laneRaw === "w" ? laneRaw : undefined

  let flags = parseNum(kv["flags"]) ?? SHADER_PARAM_FLAG_NONE
  if (kv["snap"] === "true" || kv["snap"] === "1") {
    flags |= SHADER_PARAM_FLAG_SNAP_STEP
  }

  return {
    lane,
    name: kv["name"],
    label: kv["label"],
    kind: kv["kind"] ?? kv["type"],
    min: parseNum(kv["min"]),
    max: parseNum(kv["max"]),
    step: parseNum(kv["step"]),
    defaultVal: parseNum(kv["default"] ?? kv["def"]),
    flags
  }
}

const parseEnumOptions = (inner: string): ShaderParamEnumOption[] | undefined => {
  const opts: ShaderParamEnumOption[] = []
  const re = /(\d+)\s*=\s*([^,)]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(inner)) !== null) {
    const value = Number(m[1])
    const label = m[2]!.trim()
    if (Number.isFinite(value) && label.length > 0) {
      opts.push({ value, label })
    }
  }
  return opts.length >= 2 ? opts : undefined
}

const parseLaneSpec = (
  lane: "x" | "y" | "z" | "w",
  specText: string
): ParsedAnnotation | undefined => {
  const trimmed = specText.trim()
  const nameMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)/.exec(trimmed)
  if (!nameMatch) return undefined
  const name = nameMatch[1]!
  const rest = trimmed.slice(name.length)

  let min: number | undefined
  let max: number | undefined
  let step: number | undefined
  let defaultVal: number | undefined
  let kind: string | undefined
  let enumOptions: readonly ShaderParamEnumOption[] | undefined

  // Range: `[0..1]` or `(8..128)`
  const rangeMatch = /[[(]\s*(-?\d+(?:\.\d+)?)\s*\.\.\s*(-?\d+(?:\.\d+)?)\s*[\])]/.exec(rest)
  if (rangeMatch) {
    min = Number(rangeMatch[1])
    max = Number(rangeMatch[2])
  }

  // Enum options: `(0=idle, 1=listening, ...)`
  const parenMatch = /\(([^)]+)\)/.exec(rest)
  if (parenMatch) {
    const inner = parenMatch[1]!
    const parsedEnums = parseEnumOptions(inner)
    if (parsedEnums) {
      enumOptions = parsedEnums
      min = parsedEnums[0]!.value
      max = parsedEnums[parsedEnums.length - 1]!.value
      step = 1
      defaultVal = parsedEnums[0]!.value
      kind = parsedEnums.length === 2 && min === 0 && max === 1 && /dimmed|active|enabled|flag/i.test(name)
        ? "bool_u32"
        : "int"
    }
    const defMatch = /default\s+(-?\d+(?:\.\d+)?)/i.exec(inner)
    if (defMatch) {
      defaultVal = Number(defMatch[1])
    }
  }

  if (kind === undefined) {
    if (/(?:^|_)(dimmed|active|enabled|reduced)(?:_|$)/i.test(name)) {
      kind = "bool_u32"
      min = min ?? 0
      max = max ?? 1
      step = step ?? 1
      defaultVal = defaultVal ?? 0
    } else if (/(?:^|_)(count|code|mode|index)(?:_|$)/i.test(name)) {
      kind = "int"
      step = step ?? 1
    } else {
      kind = "float"
    }
  }

  return {
    lane,
    name,
    label: titleCaseName(name),
    kind,
    min,
    max,
    step,
    defaultVal,
    enumOptions
  }
}

const parseV4LaneCommentLine = (commentText: string): ParsedAnnotation[] => {
  const results: ParsedAnnotation[] = []
  // Match `x = ...`, `y = ...`, `z = ...`, `w = ...` while respecting nested parentheses/brackets
  const laneRe = /\b([xyzw])\s*=\s*/g
  const hits: { lane: "x" | "y" | "z" | "w"; start: number; contentStart: number }[] = []
  let m: RegExpExecArray | null
  while ((m = laneRe.exec(commentText)) !== null) {
    hits.push({
      lane: m[1] as "x" | "y" | "z" | "w",
      start: m.index,
      contentStart: m.index + m[0].length
    })
  }
  for (let i = 0; i < hits.length; i++) {
    const cur = hits[i]!
    const end = i + 1 < hits.length ? hits[i + 1]!.start : commentText.length
    const slice = commentText.slice(cur.contentStart, end).replace(/,\s*$/, "").trim()
    const parsed = parseLaneSpec(cur.lane, slice)
    if (parsed) results.push(parsed)
  }
  return results
}

const laneOffsetOf = (lane: "x" | "y" | "z" | "w"): number => {
  if (lane === "y") return 4
  if (lane === "z") return 8
  if (lane === "w") return 12
  return 0
}

const toControlDescriptor = (desc: ShaderParamDesc): ShaderControlDescriptor => {
  if (desc.kind === SHADER_PARAM_KIND.INT) {
    return {
      id: `${desc.structName}.${desc.name}`,
      name: desc.name,
      label: desc.label,
      controlType: "integer",
      kind: desc.kind,
      offsetBytes: desc.offsetBytes,
      min: desc.minVal,
      max: desc.maxVal,
      step: desc.stepVal > 0 ? desc.stepVal : 1,
      defaultValue: Math.round(desc.defaultVal),
      options: desc.enumOptions,
      desc
    }
  }
  if (desc.kind === SHADER_PARAM_KIND.BOOL_U32) {
    return {
      id: `${desc.structName}.${desc.name}`,
      name: desc.name,
      label: desc.label,
      controlType: "toggle",
      kind: desc.kind,
      offsetBytes: desc.offsetBytes,
      min: 0,
      max: 1,
      step: 1,
      defaultValue: desc.defaultVal >= 0.5,
      options: desc.enumOptions,
      desc
    }
  }
  if (desc.kind === SHADER_PARAM_KIND.COLOR_RGBA) {
    const d = desc.defaultVal
    return {
      id: `${desc.structName}.${desc.name}`,
      name: desc.name,
      label: desc.label,
      controlType: "color",
      kind: desc.kind,
      offsetBytes: desc.offsetBytes,
      min: desc.minVal,
      max: desc.maxVal,
      step: desc.stepVal > 0 ? desc.stepVal : 0.01,
      defaultValue: [d, d, d, 1],
      desc
    }
  }
  if (desc.kind === SHADER_PARAM_KIND.VEC2) {
    const d = desc.defaultVal
    return {
      id: `${desc.structName}.${desc.name}`,
      name: desc.name,
      label: desc.label,
      controlType: "vec2",
      kind: desc.kind,
      offsetBytes: desc.offsetBytes,
      min: desc.minVal,
      max: desc.maxVal,
      step: desc.stepVal > 0 ? desc.stepVal : 0.01,
      defaultValue: [d, d],
      desc
    }
  }
  return {
    id: `${desc.structName}.${desc.name}`,
    name: desc.name,
    label: desc.label,
    controlType: "slider",
    kind: desc.kind,
    offsetBytes: desc.offsetBytes,
    min: desc.minVal,
    max: desc.maxVal,
    step: desc.stepVal > 0 ? desc.stepVal : 0.01,
    defaultValue: desc.defaultVal,
    options: desc.enumOptions,
    desc
  }
}

interface StructBlock {
  readonly name: string
  readonly body: string
}

const extractCoaxStructs = (source: string): StructBlock[] => {
  const blocks: StructBlock[] = []
  const re = /([A-Za-z_][A-Za-z0-9_]*)\s*::\s*struct\s*\{([\s\S]*?)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source)) !== null) {
    blocks.push({ name: m[1]!, body: m[2]! })
  }
  return blocks
}

const buildDescFromAnnotation = (
  structName: string,
  fieldName: string,
  coaxType: string,
  fieldOffset: number,
  ann: ParsedAnnotation
): ShaderParamDesc => {
  const lane = ann.lane
  const effectiveType = lane !== undefined && coaxType === "V4" ? "f32" : coaxType
  const kind = parseKindToken(ann.kind, effectiveType)
  const byteSize = shaderParamByteSize(kind)
  const alignBytes = shaderParamAlignBytes(kind)
  const offsetBytes = fieldOffset + (lane ? laneOffsetOf(lane) : 0)

  const defaultMin = kind === SHADER_PARAM_KIND.BOOL_U32 || kind === SHADER_PARAM_KIND.COLOR_RGBA ? 0 : 0
  const defaultMax =
    kind === SHADER_PARAM_KIND.BOOL_U32 || kind === SHADER_PARAM_KIND.COLOR_RGBA
      ? 1
      : kind === SHADER_PARAM_KIND.INT
        ? 100
        : 10
  const minVal = ann.min ?? defaultMin
  const maxVal = ann.max ?? Math.max(defaultMax, minVal)
  const stepVal =
    ann.step ??
    (kind === SHADER_PARAM_KIND.INT || kind === SHADER_PARAM_KIND.BOOL_U32 ? 1 : 0.01)
  const rawDefault = ann.defaultVal ?? minVal
  const defaultVal = clampF32(rawDefault, minVal, maxVal)
  const name = ann.name ?? (lane ? `${fieldName}_${lane}` : fieldName)
  const label = ann.label ?? titleCaseName(name)

  return {
    name,
    label,
    structName,
    fieldName,
    lane,
    kind,
    offsetBytes,
    byteSize,
    alignBytes,
    minVal,
    maxVal,
    stepVal,
    defaultVal,
    flags: ann.flags ?? SHADER_PARAM_FLAG_NONE,
    enumOptions: ann.enumOptions
  }
}

/**
 * Reflects Coax shader struct uniform parameters from `@shader_param(...)` attributes,
 * `// @param ...` annotations, and Coalesce `V4` lane doc comments (`// x = ..., y = ...`)
 * into a typed `ShaderParamSchema` with Storybook `InspectorCard` control descriptors.
 */
export const reflectCoaxShaderParams = (
  source: string,
  targetStructName?: string
): ShaderParamSchema => {
  const structs = extractCoaxStructs(source)
  if (structs.length === 0) {
    return { structName: targetStructName ?? "", byteLength: 0, params: [], controls: [] }
  }

  let chosen: StructBlock | undefined
  if (targetStructName) {
    chosen = structs.find((s) => s.name === targetStructName)
  } else {
    // Prefer structs containing explicit `@shader_param` / `@param` annotations, then `*Uniforms`
    chosen =
      structs.find((s) => /@shader_param\b|\/\/\s*@param\b/.test(s.body)) ??
      structs.find((s) => /Uniforms$/.test(s.name)) ??
      structs[0]
  }

  if (!chosen) {
    return { structName: targetStructName ?? "", byteLength: 0, params: [], controls: [] }
  }

  const lines = chosen.body.split(/\r?\n/)
  const params: ShaderParamDesc[] = []
  let cursor = 0
  let pendingExplicit: ParsedAnnotation[] = []
  let pendingLaneComments: ParsedAnnotation[] = []

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0) continue

    // 1. Explicit `// @param ...` doc annotation
    const docParamMatch = /^\/\/\s*@param\b(.*)$/.exec(line)
    if (docParamMatch) {
      const tail = docParamMatch[1]!.trim()
      const parsed = parseKeyValueAttrs(tail)
      // Optional leading positional tokens: `// @param [x|y|z|w] [name] key=val ...`
      const posTokens = tail.split(/\s+/).filter((tok) => !tok.includes("="))
      let lane = parsed.lane
      let name = parsed.name
      if (posTokens.length >= 1) {
        const first = posTokens[0]!.toLowerCase()
        if (!lane && (first === "x" || first === "y" || first === "z" || first === "w")) {
          lane = first
          if (!name && posTokens.length >= 2) name = posTokens[1]
        } else if (!name) {
          name = posTokens[0]
        }
      }
      pendingExplicit.push({ ...parsed, lane, name })
      continue
    }

    // 2. Plain comment line (may contain V4 lane specs `// x = ..., y = ...`)
    if (line.startsWith("//")) {
      const commentBody = line.slice(2).trim()
      const lanes = parseV4LaneCommentLine(commentBody)
      if (lanes.length > 0) {
        pendingLaneComments.push(...lanes)
      }
      continue
    }

    // 3. Explicit `@shader_param(...)` standalone or inline prefix
    let working = line
    const attrRe = /@shader_param\s*\(([^)]*)\)/g
    let attrMatch: RegExpExecArray | null
    while ((attrMatch = attrRe.exec(line)) !== null) {
      pendingExplicit.push(parseKeyValueAttrs(attrMatch[1]!))
      working = working.replace(attrMatch[0], "").trim()
    }
    if (working.length === 0) continue

    // 4. Struct field declaration: `field_name: Type;`
    const fieldMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\s*;/.exec(working)
    if (!fieldMatch) {
      pendingExplicit = []
      pendingLaneComments = []
      continue
    }

    const fieldName = fieldMatch[1]!
    const coaxType = fieldMatch[2]!
    const layout = coaxTypeLayout(coaxType)
    cursor = (cursor + layout.align - 1) & ~(layout.align - 1)
    const fieldOffset = cursor
    cursor += layout.size

    if (pendingExplicit.length > 0) {
      for (const ann of pendingExplicit) {
        params.push(buildDescFromAnnotation(chosen.name, fieldName, coaxType, fieldOffset, ann))
      }
    } else if (coaxType === "V4" && pendingLaneComments.length > 0) {
      for (const ann of pendingLaneComments) {
        params.push(buildDescFromAnnotation(chosen.name, fieldName, coaxType, fieldOffset, ann))
      }
    } else {
      params.push(buildDescFromAnnotation(chosen.name, fieldName, coaxType, fieldOffset, {}))
    }

    pendingExplicit = []
    pendingLaneComments = []
  }

  const alignedLength = cursor > 0 ? (cursor + 15) & ~15 : 0
  const controls = params.map(toControlDescriptor)
  return {
    structName: chosen.name,
    byteLength: alignedLength,
    params,
    controls
  }
}

/**
 * Builds a Darklit word-budget-compliant `InspectorCardOptions<Msg>` from a reflected
 * `ShaderParamSchema` (<= 3 word title, <= 4 bullets of <= 5 words, <= 12 word summary, <= 35 words total).
 */
export const buildShaderInspectorCardOptions = <Msg>(
  schema: ShaderParamSchema,
  values: Readonly<Record<string, ShaderParamValue>> = {},
  options?: {
    readonly actionLabel?: string | undefined
    readonly onReset?: Msg | undefined
    readonly testId?: string | undefined
  }
): InspectorCardOptions<Msg> => {
  const shortTitle = schema.structName.replace(/Uniforms$/i, "").trim() || "Shader"
  const topControls = schema.controls.slice(0, 4)
  const bulletList = topControls.map((ctrl) => {
    const raw = values[ctrl.name] ?? ctrl.defaultValue
    let formatted: string
    if (typeof raw === "boolean") {
      formatted = raw ? "on" : "off"
    } else if (typeof raw === "number") {
      formatted = Number.isInteger(raw) ? String(raw) : raw.toFixed(2)
    } else {
      formatted = `${raw.length}D`
    }
    const labelWords = ctrl.label.split(/\s+/).slice(0, 3).join(" ")
    return `${labelWords}: ${formatted}`
  })

  const toUpTo4 = (items: readonly string[]): InspectorCardOptions<Msg>["bullets"] => {
    if (items.length === 0) return []
    if (items.length === 1) return [items[0]!]
    if (items.length === 2) return [items[0]!, items[1]!]
    if (items.length === 3) return [items[0]!, items[1]!, items[2]!]
    return [items[0]!, items[1]!, items[2]!, items[3]!]
  }

  return {
    name: shortTitle.split(/\s+/).slice(0, 3).join(" "),
    bullets: toUpTo4(bulletList),
    summary: `${schema.params.length} uniforms, ${schema.byteLength}B LE buffer.`,
    action:
      options?.actionLabel !== undefined
        ? { label: options.actionLabel, onPress: options.onReset }
        : undefined,
    testId: options?.testId
  }
}

// ---- FNV-1a 64-bit Hash (matches `cpu_raster.coax` & `frame_emit.coax`) ----

const FNV1A_64_OFFSET = 0xcbf29ce484222325n
const FNV1A_64_PRIME = 0x00000100000001b3n
const U64_MASK = 0xffffffffffffffffn

export const fnv1a64 = (bytes: Uint8Array): bigint => {
  let h = FNV1A_64_OFFSET
  for (let i = 0; i < bytes.byteLength; i++) {
    h = ((h ^ BigInt(bytes[i]!)) * FNV1A_64_PRIME) & U64_MASK
  }
  return h
}

export const fnv1a64Hex = (bytes: Uint8Array): string =>
  fnv1a64(bytes).toString(16).padStart(16, "0")

// ---- Deterministic CPU Reference Rasterizer (mirrors `runtime/local/ui/ui3d/cpu_raster.coax`) ----

const f = Math.fround

const saturateF32 = (x: number): number => clampF32(x, 0, 1)

const lerpF32 = (a: number, b: number, t: number): number =>
  f(f(a) + f(f(f(b) - f(a)) * f(t)))

const smoothstepF32 = (e0: number, e1: number, x: number): number => {
  const denom = f(f(e1) - f(e0))
  const t = denom === 0 ? 0 : saturateF32(f(f(f(x) - f(e0)) / denom))
  return f(f(t * t) * f(3 - f(2 * t)))
}

const v2Len = (x: number, y: number): number => f(Math.sqrt(f(f(x * x) + f(y * y))))

const themeAccent = (code: number): readonly [number, number, number] => {
  if (code === CPU_RASTER_THEME.ARCADE) return [f(0.18), f(0.86), f(0.94)]
  if (code === CPU_RASTER_THEME.PSIONIC) return [f(0.42), f(0.76), f(0.85)]
  return [f(0.88), f(0.9), f(0.94)]
}

const themeGround = (code: number): readonly [number, number, number] => {
  if (code === CPU_RASTER_THEME.ARCADE) return [f(0.05), f(0.08), f(0.14)]
  if (code === CPU_RASTER_THEME.PSIONIC) return [f(0.06), f(0.08), f(0.1)]
  return [f(0.07), f(0.07), f(0.08)]
}

const quantizeU8 = (c: number): number => {
  const s = saturateF32(isFiniteF32(c) ? c : 0)
  return Math.trunc(clampF32(Math.floor(f(f(s * 255) + 0.5)), 0, 255))
}

const harmonicSum = (
  x: number,
  y: number,
  timeS: number,
  amp: number,
  reqIters: number
): { readonly val: number; readonly capped: number } => {
  const limit = reqIters <= 0 ? 1 : Math.trunc(reqIters)
  let acc = f(0)
  let capped = 0
  for (let k = 0; k < limit; k++) {
    if (k >= CPU_RASTER_MAX_ITERS) {
      capped = 1
      break
    }
    const kf = f(k + 1)
    const term = f(
      f(f(amp / kf) * f(Math.sin(f(f(f(x * 3) * kf) + f(timeS * f(1.4)))))) *
        f(Math.cos(f(f(f(y * 3) * kf) - f(timeS * f(1.1)))))
    )
    acc = f(acc + term)
  }
  return { val: acc, capped }
}

/**
 * Pure-TS deterministic CPU reference rasterizer mirroring `cpu_raster_frame_rgba8`
 * in `runtime/local/ui/ui3d/cpu_raster.coax` with exact `CPU_RASTER_MAX_ITERS = 256` per-pixel cap.
 */
export const renderCpuReferenceRgba8 = (config: CpuRasterConfig): CpuReferenceFrame => {
  const width = Math.trunc(config.width)
  const height = Math.trunc(config.height)
  const sceneId = config.sceneId
  if (width <= 0 || height <= 0 || sceneId < 0 || sceneId > CPU_RASTER_SCENE.ROUNDED_SLAB) {
    return {
      width: 0,
      height: 0,
      pixelsWritten: 0,
      itersCapped: 0,
      fnv1aHash: 0n,
      fnv1aHex: "0000000000000000",
      rgba8: new Uint8Array(0)
    }
  }

  const totalPx = width * height
  const rgba8 = new Uint8Array(totalPx * 4)
  const safeTime = isFiniteF32(config.timeSec ?? 0) ? f(config.timeSec ?? 0) : f(0)
  const safeEnergy = saturateF32(isFiniteF32(config.energy ?? 0.5) ? f(config.energy ?? 0.5) : f(0.5))
  const reducedMotion = config.reducedMotion === true
  const themeCode = config.themeCode ?? CPU_RASTER_THEME.PSIONIC
  const reqIters = config.maxIters ?? 4

  const accent = themeAccent(themeCode)
  const ground = themeGround(themeCode)
  const wf = f(width)
  const hf = f(height)

  let itersCapped = 0
  let byteIdx = 0
  let h = FNV1A_64_OFFSET

  for (let py = 0; py < height; py++) {
    const v = f(f(f(py) + 0.5) / hf)
    const ny = f(1 - f(v * 2))
    for (let px = 0; px < width; px++) {
      const u = f(f(f(px) + 0.5) / wf)
      const nx = f(f(u * 2) - 1)

      let r = 0
      let g = 0
      let b = 0
      let a = 0

      if (sceneId === CPU_RASTER_SCENE.PRESENCE_ORB) {
        const dist = v2Len(nx, ny)
        if (reducedMotion) {
          const ringSdf = f(Math.abs(f(dist - f(0.68))) - f(0.055))
          const ringCov = f(1 - smoothstepF32(f(-0.04), f(0.04), ringSdf))
          a = saturateF32(f(ringCov * f(f(0.55) + f(f(0.45) * safeEnergy))))
          r = f(accent[0] * a)
          g = f(accent[1] * a)
          b = f(accent[2] * a)
        } else {
          const hs = harmonicSum(nx, ny, safeTime, f(f(0.025) + f(f(0.055) * safeEnergy)), reqIters)
          itersCapped += hs.capped
          const radius = clampF32(f(f(0.72) + hs.val), f(0.45), f(0.92))
          const sdf = f(dist - radius)
          const cov = f(1 - smoothstepF32(f(-0.04), f(0.04), sdf))
          const normR = clampF32(f(dist / radius), 0, 1)
          const nz = f(Math.sqrt(Math.max(0, f(1 - f(normR * normR)))))
          const invNz = f(1 - nz)
          const rim = f(invNz * invNz)
          const mixT = saturateF32(f(f(f(0.22) + f(f(0.72) * rim)) + f(f(0.2) * safeEnergy)))
          r = f(lerpF32(ground[0], accent[0], mixT) * cov)
          g = f(lerpF32(ground[1], accent[1], mixT) * cov)
          b = f(lerpF32(ground[2], accent[2], mixT) * cov)
          a = cov
        }
      } else if (sceneId === CPU_RASTER_SCENE.VOICE_WAVEFORM) {
        const barsF = f(8)
        const cellU = f(u * barsF)
        const barIdx = f(Math.floor(clampF32(cellU, 0, f(barsF - 1))))
        const fracU = f(cellU - barIdx)
        const normPos = f(barIdx / f(barsF - 1))
        const centerW = f(1 - f(f(0.45) * Math.abs(f(f(normPos * 2) - 1))))
        let amp = clampF32(f(f(0.18) + f(f(f(0.68) * safeEnergy) * centerW)), f(0.12), f(0.9))
        if (!reducedMotion) {
          const hs = harmonicSum(normPos, f(0.25), safeTime, f(f(0.16) * f(f(0.35) + safeEnergy)), reqIters)
          amp = clampF32(f(amp + hs.val), f(0.12), f(0.94))
          itersCapped += hs.capped
        }
        const localX = Math.abs(f(fracU - 0.5))
        const localY = f(Math.abs(f(v - 0.5)) * 2)
        const boxSdf = Math.max(f(localX - f(0.3)), f(localY - amp))
        const cov = f(1 - smoothstepF32(f(-0.05), f(0.05), boxSdf))
        const mixT = saturateF32(f(f(0.35) + f(f(0.65) * amp)))
        r = f(lerpF32(ground[0], accent[0], mixT) * cov)
        g = f(lerpF32(ground[1], accent[1], mixT) * cov)
        b = f(lerpF32(ground[2], accent[2], mixT) * cov)
        a = cov
      } else {
        const rx = f(0.16)
        const qx = f(Math.abs(nx) - f(f(0.74) - rx))
        const qy = f(Math.abs(ny) - f(f(0.56) - rx))
        const sdf = f(f(v2Len(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0)) - rx)
        let sheen = f(f(0.18) + f(f(0.25) * safeEnergy))
        if (!reducedMotion) {
          const hs = harmonicSum(f(nx * 0.5), f(ny * 0.5), safeTime, f(0.08), reqIters)
          sheen = saturateF32(f(sheen + hs.val))
          itersCapped += hs.capped
        }
        const fillCov = f(1 - smoothstepF32(f(-0.03), f(0.03), sdf))
        const borderCov = f(1 - smoothstepF32(0, f(0.06), Math.abs(sdf)))
        const cov = Math.max(fillCov, borderCov)
        const topGrad = saturateF32(f(f(f(0.56) - ny) * f(0.75)))
        const mixT = saturateF32(f(f(sheen * topGrad) + f(borderCov * f(0.55))))
        r = f(lerpF32(ground[0], accent[0], mixT) * cov)
        g = f(lerpF32(ground[1], accent[1], mixT) * cov)
        b = f(lerpF32(ground[2], accent[2], mixT) * cov)
        a = cov
      }

      const r8 = quantizeU8(r)
      const g8 = quantizeU8(g)
      const b8 = quantizeU8(b)
      const a8 = quantizeU8(a)

      rgba8[byteIdx] = r8
      rgba8[byteIdx + 1] = g8
      rgba8[byteIdx + 2] = b8
      rgba8[byteIdx + 3] = a8

      h = ((h ^ BigInt(r8)) * FNV1A_64_PRIME) & U64_MASK
      h = ((h ^ BigInt(g8)) * FNV1A_64_PRIME) & U64_MASK
      h = ((h ^ BigInt(b8)) * FNV1A_64_PRIME) & U64_MASK
      h = ((h ^ BigInt(a8)) * FNV1A_64_PRIME) & U64_MASK
      byteIdx += 4
    }
  }

  return {
    width,
    height,
    pixelsWritten: totalPx,
    itersCapped,
    fnv1aHash: h,
    fnv1aHex: h.toString(16).padStart(16, "0"),
    rgba8
  }
}

// ---- Deterministic Zero-Dependency Golden PNG Encoder (PNG-8 RGBA, stored zlib blocks) ----

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

const crc32 = (bytes: Uint8Array, start = 0, end = bytes.byteLength): number => {
  let c = 0xffffffff
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const adler32 = (bytes: Uint8Array): number => {
  let s1 = 1
  let s2 = 0
  for (let i = 0; i < bytes.byteLength; i++) {
    s1 = (s1 + bytes[i]!) % 65521
    s2 = (s2 + s1) % 65521
  }
  return ((s2 << 16) | s1) >>> 0
}

const makePngChunk = (type4: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.byteLength)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.byteLength, false)
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type4.charCodeAt(i)
  }
  out.set(data, 8)
  dv.setUint32(8 + data.byteLength, crc32(out, 4, 8 + data.byteLength), false)
  return out
}

const encodeZlibStored = (raw: Uint8Array): Uint8Array => {
  const maxBlock = 65535
  const blockCount = Math.max(1, Math.ceil(raw.byteLength / maxBlock))
  const totalLen = 2 + raw.byteLength + blockCount * 5 + 4
  const out = new Uint8Array(totalLen)
  let off = 0
  // Standard zlib header (CM=8 deflate, CINFO=7 32K, FCHECK valid: 0x7801)
  out[off++] = 0x78
  out[off++] = 0x01

  let srcOff = 0
  for (let b = 0; b < blockCount; b++) {
    const remaining = raw.byteLength - srcOff
    const len = Math.min(maxBlock, remaining)
    const isFinal = b === blockCount - 1 ? 1 : 0
    out[off++] = isFinal // BFINAL=isFinal, BTYPE=00 (stored)
    out[off++] = len & 0xff
    out[off++] = (len >>> 8) & 0xff
    const nlen = ~len & 0xffff
    out[off++] = nlen & 0xff
    out[off++] = (nlen >>> 8) & 0xff
    out.set(raw.subarray(srcOff, srcOff + len), off)
    off += len
    srcOff += len
  }

  const adler = adler32(raw)
  new DataView(out.buffer).setUint32(off, adler, false)
  return out
}

/**
 * Encodes an RGBA8 pixel buffer into a deterministic, bit-identical valid PNG file
 * (PNG signature + IHDR + stored-DEFLATE IDAT + IEND) with zero native or Node dependencies.
 */
export const encodeRgba8ToPng = (
  width: number,
  height: number,
  rgba8: Uint8Array
): Uint8Array => {
  const w = Math.trunc(width)
  const h = Math.trunc(height)
  if (w <= 0 || h <= 0 || rgba8.byteLength < w * h * 4) {
    throw new Error("encodeRgba8ToPng: invalid dimensions or undersized RGBA8 buffer")
  }

  // Raw PNG scanlines: filter byte `0` (None) + `w * 4` RGBA bytes per row
  const stride = w * 4
  const raw = new Uint8Array((stride + 1) * h)
  for (let y = 0; y < h; y++) {
    const dstRow = y * (stride + 1)
    raw[dstRow] = 0
    raw.set(rgba8.subarray(y * stride, (y + 1) * stride), dstRow + 1)
  }

  const ihdrData = new Uint8Array(13)
  const ihdrView = new DataView(ihdrData.buffer)
  ihdrView.setUint32(0, w, false)
  ihdrView.setUint32(4, h, false)
  ihdrData[8] = 8 // bit depth
  ihdrData[9] = 6 // color type: Truecolor + Alpha (RGBA)
  ihdrData[10] = 0 // compression: deflate
  ihdrData[11] = 0 // filter: adaptive
  ihdrData[12] = 0 // interlace: none

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = makePngChunk("IHDR", ihdrData)
  const idat = makePngChunk("IDAT", encodeZlibStored(raw))
  const iend = makePngChunk("IEND", new Uint8Array(0))

  const png = new Uint8Array(sig.byteLength + ihdr.byteLength + idat.byteLength + iend.byteLength)
  let p = 0
  png.set(sig, p); p += sig.byteLength
  png.set(ihdr, p); p += ihdr.byteLength
  png.set(idat, p); p += idat.byteLength
  png.set(iend, p)
  return png
}

/**
 * Renders a deterministic CPU reference frame and returns both its RGBA8 FNV-1a digest
 * and its bit-exact golden PNG bytes + PNG digest.
 */
export const createGoldenRasterSnapshot = (config: CpuRasterConfig): GoldenRasterSnapshot => {
  const frame = renderCpuReferenceRgba8(config)
  if (frame.pixelsWritten === 0) {
    throw new Error("createGoldenRasterSnapshot: rasterization refused due to invalid config")
  }
  const pngBytes = encodeRgba8ToPng(frame.width, frame.height, frame.rgba8)
  const receipt: CpuRasterReceipt = {
    width: frame.width,
    height: frame.height,
    pixelsWritten: frame.pixelsWritten,
    itersCapped: frame.itersCapped,
    fnv1aHash: frame.fnv1aHash,
    fnv1aHex: frame.fnv1aHex
  }
  return {
    receipt,
    rgba8: frame.rgba8,
    pngBytes,
    pixelHashHex: frame.fnv1aHex,
    pngHashHex: fnv1a64Hex(pngBytes)
  }
}
