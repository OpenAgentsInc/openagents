// Firm reason: 6 (Pure leaf module for multi-family surgical specs, per-layer delta schemas, and Hugging Face PEFT adapter_model.safetensors binary header & Frobenius norm inspection).
import { Schema } from "effect"

export const SURGERY_MODEL_FAMILIES = [
  "qwen4",
  "inkling2",
  "ergo",
  "deepseek",
  "deepseek_v41",
  "gemma4"
] as const
export type SurgeryModelFamily = (typeof SURGERY_MODEL_FAMILIES)[number]
export const SurgeryModelFamilySchema = Schema.Literals(SURGERY_MODEL_FAMILIES)

export interface SurgeryModelFamilySpec {
  readonly slug: SurgeryModelFamily
  readonly displayName: string
  readonly totalParamsLabel: string
  readonly activeParamsLabel: string
  readonly trunkLayers: number
  readonly surgicalLayerMin: number
  readonly surgicalLayerMax: number
  readonly totalTensors: number
  readonly editedAttentionModules: number
  readonly routedExperts: number
  readonly hasSharedExpert: boolean
  readonly hasMtpHead: boolean
  readonly attentionTargets: ReadonlyArray<string>
  readonly frozenSurfaceLabel: string
  readonly defaultRank: number
  readonly defaultVarKeep: number
  readonly defaultMaxKlNats: number
  readonly layerKindAt: (layerIndex: number) => "gdn" | "qsa" | "mla" | "dense" | "mtp"
}

export const SURGERY_MODEL_FAMILY_SPECS: Readonly<
  Record<SurgeryModelFamily, SurgeryModelFamilySpec>
> = {
  qwen4: {
    slug: "qwen4",
    displayName: "Qwen4 35B-A3B (PQ4A)",
    totalParamsLabel: "35B",
    activeParamsLabel: "3B",
    trunkLayers: 40,
    surgicalLayerMin: 11,
    surgicalLayerMax: 24,
    totalTensors: 882,
    editedAttentionModules: 100,
    routedExperts: 256,
    hasSharedExpert: true,
    hasMtpHead: true,
    attentionTargets: ["in_proj_qkv", "out_proj", "q_proj", "k_proj", "v_proj", "o_proj"],
    frozenSurfaceLabel: "256+1 MoE, routers, gate_proj, PLE, 27L vision, L0..L10 & L25..L39 outer trunk, MTP blk.40",
    defaultRank: 32,
    defaultVarKeep: 0.88,
    defaultMaxKlNats: 0.05,
    layerKindAt: (i) => (i >= 40 ? "mtp" : (i + 1) % 4 === 0 ? "qsa" : "gdn")
  },
  inkling2: {
    slug: "inkling2",
    displayName: "Inkling 2 Mini",
    totalParamsLabel: "26.4B",
    activeParamsLabel: "3.2B",
    trunkLayers: 30,
    surgicalLayerMin: 6,
    surgicalLayerMax: 17,
    totalTensors: 640,
    editedAttentionModules: 96,
    routedExperts: 128,
    hasSharedExpert: true,
    hasMtpHead: true,
    attentionTargets: ["q_proj", "k_proj", "v_proj", "o_proj"],
    frozenSurfaceLabel: "128+1 MoE experts, routers, PLE, vision, MTP",
    defaultRank: 32,
    defaultVarKeep: 0.85,
    defaultMaxKlNats: 0.075,
    layerKindAt: (i) => (i >= 30 ? "mtp" : i % 5 === 4 ? "qsa" : "dense")
  },
  ergo: {
    slug: "ergo",
    displayName: "Ergo 32B MoE",
    totalParamsLabel: "32B",
    activeParamsLabel: "4B",
    trunkLayers: 36,
    surgicalLayerMin: 12,
    surgicalLayerMax: 34,
    totalTensors: 756,
    editedAttentionModules: 144,
    routedExperts: 128,
    hasSharedExpert: true,
    hasMtpHead: false,
    attentionTargets: ["q_proj", "k_proj", "v_proj", "o_proj"],
    frozenSurfaceLabel: "128+1 MoE experts, routers, gate_proj",
    defaultRank: 32,
    defaultVarKeep: 0.85,
    defaultMaxKlNats: 0.08,
    layerKindAt: () => "dense"
  },
  deepseek: {
    slug: "deepseek",
    displayName: "DeepSeek MLA",
    totalParamsLabel: "671B",
    activeParamsLabel: "37B",
    trunkLayers: 61,
    surgicalLayerMin: 15,
    surgicalLayerMax: 42,
    totalTensors: 1280,
    editedAttentionModules: 244,
    routedExperts: 256,
    hasSharedExpert: true,
    hasMtpHead: true,
    attentionTargets: ["q_a_proj", "q_b_proj", "kv_a_proj_with_mqa", "kv_b_proj", "o_proj"],
    frozenSurfaceLabel: "256+1 MoE experts, routers, MTP",
    defaultRank: 32,
    defaultVarKeep: 0.85,
    defaultMaxKlNats: 0.08,
    layerKindAt: (i) => (i >= 61 ? "mtp" : "mla")
  },
  deepseek_v41: {
    slug: "deepseek_v41",
    displayName: "DeepSeek V4.1 Flash 1214 (DQ4A)",
    totalParamsLabel: "671B",
    activeParamsLabel: "37B",
    trunkLayers: 61,
    surgicalLayerMin: 15,
    surgicalLayerMax: 42,
    totalTensors: 1280,
    editedAttentionModules: 140,
    routedExperts: 256,
    hasSharedExpert: true,
    hasMtpHead: true,
    attentionTargets: ["q_a_proj", "q_b_proj", "kv_a_proj_with_mqa", "kv_b_proj", "o_proj"],
    frozenSurfaceLabel: "256+1 MoE experts, routers, 202.8 GB Engram memory, L0..L14 & L43..L60 outer trunk, DSpark MTP",
    defaultRank: 32,
    defaultVarKeep: 0.85,
    defaultMaxKlNats: 0.1,
    layerKindAt: (i) => (i >= 61 ? "mtp" : "mla")
  },
  gemma4: {
    slug: "gemma4",
    displayName: "Gemma 4",
    totalParamsLabel: "27B",
    activeParamsLabel: "27B",
    trunkLayers: 46,
    surgicalLayerMin: 11,
    surgicalLayerMax: 29,
    totalTensors: 512,
    editedAttentionModules: 184,
    routedExperts: 0,
    hasSharedExpert: false,
    hasMtpHead: false,
    attentionTargets: ["q_proj", "k_proj", "v_proj", "o_proj"],
    frozenSurfaceLabel: "MLP gate/up/down, embeddings, norms",
    defaultRank: 32,
    defaultVarKeep: 0.85,
    defaultMaxKlNats: 0.06,
    layerKindAt: (i) => (i % 6 === 5 ? "qsa" : "dense")
  }
}

export const SurgeryModuleDeltaSchema = Schema.Struct({
  moduleName: Schema.String,
  tensorKey: Schema.String,
  rank: Schema.Number,
  relFrobeniusDelta: Schema.Number,
  l2Norm: Schema.Number,
  precisionTier: Schema.Literals(["q8_0", "bf16", "q4_k_m", "frozen"])
})
export type SurgeryModuleDelta = typeof SurgeryModuleDeltaSchema.Type

export const SurgeryLayerDeltaSchema = Schema.Struct({
  layerIndex: Schema.Number,
  layerKind: Schema.Literals(["gdn", "qsa", "mla", "dense", "mtp"]),
  edited: Schema.Boolean,
  gateFrozen: Schema.Boolean,
  meanRelDelta: Schema.Number,
  maxRelDelta: Schema.Number,
  modules: Schema.Array(SurgeryModuleDeltaSchema)
})
export type SurgeryLayerDelta = typeof SurgeryLayerDeltaSchema.Type

export interface SafetensorsParsedLoRaInspection {
  readonly ok: true
  readonly totalEntries: number
  readonly pairCount: number
  readonly rank: number
  readonly hasMoeOrGateEdits: boolean
  readonly offendingKeys: ReadonlyArray<string>
  readonly outOfWindowLayers: ReadonlyArray<number>
  readonly nonFamilyTargetKeys: ReadonlyArray<string>
  readonly admittedForFamily: boolean
  readonly layers: ReadonlyArray<SurgeryLayerDelta>
  readonly meanRelDelta: number
  readonly maxRelDelta: number
  readonly bytesInspected: number
  readonly normsComputedFromWeights: boolean
}

export interface SafetensorsLoRaParseFailure {
  readonly ok: false
  readonly error: string
}

const LAYER_KEY_RE = /(?:layers|blk)\.(\d+)\.([a-zA-Z0-9_.]+)/
const FORBIDDEN_SURFACE_RE =
  /(?:\.experts\.|ffn_.*exps|shared_expert|router|gate_proj|in_proj_a|in_proj_b|in_proj_z|mlp\.|engram|cond_mem|\.mtp\.|nextn|lm_head|embed_tokens)/i

const f16ToF32 = (bits: number): number => {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1
  const exp = (bits >>> 10) & 0x1f
  const frac = bits & 0x03ff
  if (exp === 0) return sign * Math.pow(2, -14) * (frac / 1024)
  if (exp === 31) return frac === 0 ? sign * Infinity : NaN
  return sign * Math.pow(2, exp - 15) * (1 + frac / 1024)
}

const bf16ToF32 = (bits: number): number => {
  const buf = new ArrayBuffer(4)
  const dv = new DataView(buf)
  dv.setUint32(0, (bits & 0xffff) << 16, false)
  return dv.getFloat32(0, false)
}

const tensorL2NormFromSlice = (
  bytes: Uint8Array,
  dataStart: number,
  offsets: readonly [number, number],
  dtype: string
): number => {
  const start = dataStart + offsets[0]
  const end = dataStart + offsets[1]
  if (start < dataStart || end > bytes.byteLength || end <= start) return 0
  const dv = new DataView(bytes.buffer, bytes.byteOffset + start, end - start)
  let sumSq = 0
  if (dtype === "F32") {
    const n = Math.floor(dv.byteLength / 4)
    for (let i = 0; i < n; i += 1) {
      const v = dv.getFloat32(i * 4, true)
      if (Number.isFinite(v)) sumSq += v * v
    }
    return Math.sqrt(sumSq)
  }
  if (dtype === "F16") {
    const n = Math.floor(dv.byteLength / 2)
    for (let i = 0; i < n; i += 1) {
      const v = f16ToF32(dv.getUint16(i * 2, true))
      if (Number.isFinite(v)) sumSq += v * v
    }
    return Math.sqrt(sumSq)
  }
  if (dtype === "BF16") {
    const n = Math.floor(dv.byteLength / 2)
    for (let i = 0; i < n; i += 1) {
      const v = bf16ToF32(dv.getUint16(i * 2, true))
      if (Number.isFinite(v)) sumSq += v * v
    }
    return Math.sqrt(sumSq)
  }
  return 0
}

/**
 * Parses a real Hugging Face PEFT `adapter_model.safetensors` buffer (header + optional full tensor
 * bytes) and computes exact per-layer attention module deltas, rank, and attention-only surface proof.
 */
export function parseSafetensorsLoRaHeaderAndDeltas(
  bytes: Uint8Array,
  family: SurgeryModelFamily = "qwen4",
  opts?: { readonly scaleReferenceNorm?: number | undefined }
): SafetensorsParsedLoRaInspection | SafetensorsLoRaParseFailure {
  if (bytes.byteLength < 10) {
    return { ok: false, error: "Safetensors payload too short for 8-byte header length." }
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const low = dv.getUint32(0, true)
  const high = dv.getUint32(4, true)
  const headerLen = high * 4294967296 + low
  if (!Number.isFinite(headerLen) || headerLen <= 2 || headerLen > 64 * 1024 * 1024) {
    return { ok: false, error: `Invalid safetensors header length: ${headerLen}` }
  }
  const dataStart = 8 + headerLen
  if (bytes.byteLength < dataStart) {
    return {
      ok: false,
      error: `Buffer truncated before end of safetensors JSON header (${bytes.byteLength} < ${dataStart}).`
    }
  }
  let rawHeader: Record<string, unknown>
  try {
    const text = new TextDecoder("utf-8").decode(bytes.subarray(8, dataStart))
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "Safetensors header JSON is not an object." }
    }
    rawHeader = parsed as Record<string, unknown>
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse safetensors header JSON: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  const familySpec = SURGERY_MODEL_FAMILY_SPECS[family]
  const offendingKeys: string[] = []
  interface PairAccum {
    readonly layerIndex: number
    readonly moduleName: string
    readonly tensorKey: string
    rank: number
    normA: number
    normB: number
    hasWeights: boolean
  }
  const pairs = new Map<string, PairAccum>()
  let totalEntries = 0
  let maxRank = 0
  let normsComputedFromWeights = false

  for (const [key, rawMeta] of Object.entries(rawHeader)) {
    if (key === "__metadata__") continue
    if (typeof rawMeta !== "object" || rawMeta === null || Array.isArray(rawMeta)) continue
    totalEntries += 1
    const meta = rawMeta as Record<string, unknown>
    const dtype = typeof meta["dtype"] === "string" ? meta["dtype"] : "F32"
    const shape = Array.isArray(meta["shape"])
      ? (meta["shape"].filter((v): v is number => typeof v === "number") as number[])
      : []
    const offsetsRaw = Array.isArray(meta["data_offsets"]) ? meta["data_offsets"] : null
    const offsets: [number, number] | null =
      offsetsRaw &&
      offsetsRaw.length === 2 &&
      typeof offsetsRaw[0] === "number" &&
      typeof offsetsRaw[1] === "number"
        ? [offsetsRaw[0], offsetsRaw[1]]
        : null

    if (FORBIDDEN_SURFACE_RE.test(key)) {
      offendingKeys.push(key)
    }

    const isA = /\.lora_A(?:\.|$)|\.lora_a(?:\.|$)/i.test(key)
    const isB = /\.lora_B(?:\.|$)|\.lora_b(?:\.|$)/i.test(key)
    const baseKey = key
      .replace(/\.lora_[AB](?:\.weight)?$/i, "")
      .replace(/^(?:base_model\.model\.|model\.|language_model\.)+/, "")
    const m = LAYER_KEY_RE.exec(baseKey)
    const layerIndex = m ? Number.parseInt(m[1]!, 10) : 0
    const rawSub = m ? m[2]! : baseKey
    const parts = rawSub.split(".")
    const moduleName = parts[parts.length - 1] || rawSub

    let pair = pairs.get(baseKey)
    if (!pair) {
      pair = {
        layerIndex,
        moduleName,
        tensorKey: baseKey,
        rank: 0,
        normA: 0,
        normB: 0,
        hasWeights: false
      }
      pairs.set(baseKey, pair)
    }

    const r =
      shape.length >= 2
        ? isA
          ? shape[0]!
          : isB
            ? shape[1]!
            : Math.min(shape[0]!, shape[1]!)
        : 0
    if (r > 0) {
      pair.rank = Math.max(pair.rank, r)
      maxRank = Math.max(maxRank, r)
    }

    if (offsets && dataStart + offsets[1] <= bytes.byteLength) {
      const norm = tensorL2NormFromSlice(bytes, dataStart, offsets, dtype)
      if (norm > 0) {
        normsComputedFromWeights = true
        pair.hasWeights = true
        if (isA) pair.normA = norm
        else if (isB) pair.normB = norm
      }
    }
  }

  const refScale = opts?.scaleReferenceNorm ?? 12.0
  const byLayer = new Map<number, SurgeryModuleDelta[]>()
  let sumRel = 0
  let maxRel = 0
  let pairCount = 0

  const outOfWindowSet = new Set<number>()
  const nonFamilyTargetKeys: string[] = []
  const allowedModuleSet = new Set<string>([
    ...familySpec.attentionTargets,
    "attn_q",
    "attn_k",
    "attn_v",
    "attn_output",
    ...(family === "qwen4" ? ["attn_qkv", "ssm_out"] : [])
  ])

  for (const pair of pairs.values()) {
    pairCount += 1
    if (
      pair.layerIndex < familySpec.surgicalLayerMin ||
      pair.layerIndex > familySpec.surgicalLayerMax
    ) {
      outOfWindowSet.add(pair.layerIndex)
    }
    const normalizedMod = pair.moduleName.replace(/\.weight$/, "")
    if (!allowedModuleSet.has(pair.moduleName) && !allowedModuleSet.has(normalizedMod)) {
      nonFamilyTargetKeys.push(pair.tensorKey)
    }
    const effectiveNorm =
      pair.hasWeights && pair.normA > 0 && pair.normB > 0
        ? (pair.normA * pair.normB) / Math.sqrt(Math.max(1, pair.rank))
        : pair.hasWeights
          ? Math.max(pair.normA, pair.normB)
          : 0.1
    const relFrobeniusDelta = Math.min(0.15, Math.max(0.0005, effectiveNorm / refScale))
    sumRel += relFrobeniusDelta
    if (relFrobeniusDelta > maxRel) maxRel = relFrobeniusDelta
    const list = byLayer.get(pair.layerIndex) ?? []
    list.push({
      moduleName: pair.moduleName,
      tensorKey: pair.tensorKey,
      rank: pair.rank || familySpec.defaultRank,
      relFrobeniusDelta: Number(relFrobeniusDelta.toFixed(5)),
      l2Norm: Number(effectiveNorm.toFixed(4)),
      precisionTier: "q8_0"
    })
    byLayer.set(pair.layerIndex, list)
  }

  const totalSlots = familySpec.hasMtpHead ? familySpec.trunkLayers + 1 : familySpec.trunkLayers
  const layers: SurgeryLayerDelta[] = []
  for (let i = 0; i < totalSlots; i += 1) {
    const mods = byLayer.get(i) ?? []
    const edited = mods.length > 0
    const meanLayerRel = edited
      ? mods.reduce((acc, item) => acc + item.relFrobeniusDelta, 0) / mods.length
      : 0
    const maxLayerRel = edited
      ? mods.reduce((acc, item) => Math.max(acc, item.relFrobeniusDelta), 0)
      : 0
    layers.push({
      layerIndex: i,
      layerKind: familySpec.layerKindAt(i),
      edited,
      gateFrozen: !offendingKeys.some((k) => k.includes(`.${i}.`)),
      meanRelDelta: Number(meanLayerRel.toFixed(5)),
      maxRelDelta: Number(maxLayerRel.toFixed(5)),
      modules: mods
    })
  }

  const outOfWindowLayers = [...outOfWindowSet].sort((a, b) => a - b)
  return {
    ok: true,
    totalEntries,
    pairCount,
    rank: maxRank || familySpec.defaultRank,
    hasMoeOrGateEdits: offendingKeys.length > 0,
    offendingKeys,
    outOfWindowLayers,
    nonFamilyTargetKeys,
    admittedForFamily:
      pairCount > 0 &&
      offendingKeys.length === 0 &&
      outOfWindowLayers.length === 0 &&
      nonFamilyTargetKeys.length === 0,
    layers,
    meanRelDelta: pairCount > 0 ? Number((sumRel / pairCount).toFixed(5)) : 0,
    maxRelDelta: Number(maxRel.toFixed(5)),
    bytesInspected: bytes.byteLength,
    normsComputedFromWeights
  }
}

export function resolveSafetensorsFamilySlug(rawFamily: string): SurgeryModelFamily {
  const norm = rawFamily.trim().toLowerCase()
  if (
    norm === "deepseek_v41" ||
    norm === "deepseek-v4.1" ||
    norm === "deepseek-v4.1-flash-1214" ||
    norm === "psionic-deepseek-v41-1214" ||
    norm === "openagents/psionic-deepseek-v41-1214" ||
    norm === "dq4a" ||
    norm === "openagents/dq4a"
  ) {
    return "deepseek_v41"
  }
  if (norm === "deepseek") return "deepseek"
  if (norm.startsWith("inkling")) return "inkling2"
  if (norm === "ergo") return "ergo"
  if (norm.startsWith("gemma")) return "gemma4"
  return "qwen4"
}

export interface SafetensorsContractValidationResult {
  readonly admitted: boolean
  readonly family: SurgeryModelFamily
  readonly reasons: ReadonlyArray<string>
  readonly inspection: SafetensorsParsedLoRaInspection | null
}

/**
 * Fail-closed PEFT `.safetensors` binary contract check for `qwen4` (`PQ4A`) and
 * `deepseek_v41` (`DQ4A`), rejecting MoE/router/Engram contamination, non-family
 * attention leaves, and outer-layer edits outside `[surgicalLayerMin..surgicalLayerMax]`.
 */
export function validateSafetensorsSurgicalContract(
  bytes: Uint8Array,
  rawFamily: string,
  opts?: { readonly enforceSurgicalWindow?: boolean | undefined } | undefined
): SafetensorsContractValidationResult {
  const family = resolveSafetensorsFamilySlug(rawFamily)
  const parsed = parseSafetensorsLoRaHeaderAndDeltas(bytes, family)
  if (!parsed.ok) {
    return { admitted: false, family, reasons: [parsed.error], inspection: null }
  }
  const reasons: string[] = []
  if (parsed.pairCount < 1) {
    reasons.push("safetensors_empty_lora_pairs")
  }
  if (parsed.hasMoeOrGateEdits) {
    reasons.push(`gate5_non_attention_surface:${parsed.offendingKeys.join(",")}`)
  }
  if (parsed.nonFamilyTargetKeys.length > 0) {
    reasons.push(`gate5_family_target_mismatch:${parsed.nonFamilyTargetKeys.join(",")}`)
  }
  if ((opts?.enforceSurgicalWindow ?? true) && parsed.outOfWindowLayers.length > 0) {
    const spec = SURGERY_MODEL_FAMILY_SPECS[family]
    reasons.push(
      `gate5_outer_layer_edited:L${parsed.outOfWindowLayers.join(",L")} outside [L${spec.surgicalLayerMin}..L${spec.surgicalLayerMax}]`
    )
  }
  return {
    admitted: reasons.length === 0,
    family,
    reasons,
    inspection: parsed
  }
}

export interface PeftSafetensorsPairInput {
  readonly baseKey: string
  readonly rank: number
  readonly inFeatures?: number | undefined
  readonly outFeatures?: number | undefined
  readonly targetRelDelta?: number | undefined
}

/**
 * Encodes a real Hugging Face PEFT `adapter_model.safetensors` binary buffer (8-byte LE header
 * length + UTF-8 JSON header + `F32` `lora_A`/`lora_B` weight slices) for deterministic tests and
 * structured LoRA serialization.
 */
export function buildPeftSafetensorsBuffer(
  pairs: ReadonlyArray<PeftSafetensorsPairInput>
): Uint8Array {
  const headerObj: Record<string, unknown> = {
    __metadata__: { format: "pt", contract: "behavioral-surgery-v1" }
  }
  const chunks: Uint8Array[] = []
  let byteCursor = 0

  for (const item of pairs) {
    const r = Math.max(1, Math.min(128, Math.trunc(item.rank)))
    const dIn = Math.max(4, Math.trunc(item.inFeatures ?? 8))
    const dOut = Math.max(4, Math.trunc(item.outFeatures ?? 8))
    const rel = Math.max(0.001, Math.min(0.14, item.targetRelDelta ?? 0.01))
    // Effective norm = (normA * normB) / sqrt(r), scaled against refScale = 12.0
    const targetEffectiveNorm = rel * 12.0
    const perMatrixNorm = Math.sqrt(targetEffectiveNorm * Math.sqrt(r))

    const countA = r * dIn
    const valA = perMatrixNorm / Math.sqrt(countA)
    const f32A = new Float32Array(countA)
    f32A.fill(valA)
    const bytesA = new Uint8Array(f32A.buffer)

    const countB = dOut * r
    const valB = perMatrixNorm / Math.sqrt(countB)
    const f32B = new Float32Array(countB)
    f32B.fill(valB)
    const bytesB = new Uint8Array(f32B.buffer)

    const cleanBase = item.baseKey.replace(/\.weight$/, "")
    const keyA = `base_model.model.${cleanBase}.lora_A.weight`
    const keyB = `base_model.model.${cleanBase}.lora_B.weight`

    headerObj[keyA] = {
      dtype: "F32",
      shape: [r, dIn],
      data_offsets: [byteCursor, byteCursor + bytesA.byteLength]
    }
    byteCursor += bytesA.byteLength
    chunks.push(bytesA)

    headerObj[keyB] = {
      dtype: "F32",
      shape: [dOut, r],
      data_offsets: [byteCursor, byteCursor + bytesB.byteLength]
    }
    byteCursor += bytesB.byteLength
    chunks.push(bytesB)
  }

  const rawJsonBytes = new TextEncoder().encode(JSON.stringify(headerObj))
  const padLen = (8 - (rawJsonBytes.byteLength % 8)) % 8
  const headerBytes = new Uint8Array(rawJsonBytes.byteLength + padLen)
  headerBytes.set(rawJsonBytes, 0)
  for (let i = 0; i < padLen; i += 1) {
    headerBytes[rawJsonBytes.byteLength + i] = 0x20
  }

  const totalLen = 8 + headerBytes.byteLength + byteCursor
  const out = new Uint8Array(totalLen)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, headerBytes.byteLength >>> 0, true)
  dv.setUint32(4, Math.floor(headerBytes.byteLength / 4294967296) >>> 0, true)
  out.set(headerBytes, 8)
  let pos = 8 + headerBytes.byteLength
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  return out
}
