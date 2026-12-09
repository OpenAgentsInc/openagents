import { describe, expect, it } from "vitest"
import {
  SURGERY_MODEL_FAMILIES,
  SURGERY_VIZ_MODES,
  buildSurgeryGatePillarsFromScorecard,
  buildSurgeryJobSpecFromDraft,
  makeDefaultSurgeryStudioSnapshot,
  parseSafetensorsLoRaHeaderAndDeltas
} from "./behavioral-surgery-viz.ts"
import { SURGERY_DEFAULT_OBJECTIVE_PROFILE } from "./behavioral-surgery.ts"

function buildTestSafetensors(
  tensors: ReadonlyArray<{
    readonly name: string
    readonly shape: readonly [number, number]
    readonly values: ReadonlyArray<number>
  }>
): Uint8Array {
  const headerObj: Record<string, unknown> = { __metadata__: { format: "pt" } }
  let offset = 0
  const chunks: Uint8Array[] = []
  for (const t of tensors) {
    const byteLen = t.values.length * 4
    headerObj[t.name] = {
      dtype: "F32",
      shape: [...t.shape],
      data_offsets: [offset, offset + byteLen]
    }
    const buf = new ArrayBuffer(byteLen)
    const dv = new DataView(buf)
    t.values.forEach((v, i) => dv.setFloat32(i * 4, v, true))
    chunks.push(new Uint8Array(buf))
    offset += byteLen
  }
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj))
  const totalLen = 8 + headerBytes.byteLength + offset
  const out = new Uint8Array(totalLen)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, headerBytes.byteLength, true)
  dv.setUint32(4, 0, true)
  out.set(headerBytes, 8)
  let pos = 8 + headerBytes.byteLength
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.byteLength
  }
  return out
}

describe("behavioral-surgery-viz", () => {
  it("builds a complete 5-mode Surgery Studio snapshot grounded in M5 Max baselines", () => {
    const snap = makeDefaultSurgeryStudioSnapshot({ modelFamily: "qwen4" })
    expect(SURGERY_VIZ_MODES).toEqual(["surface", "projection", "pipeline", "gates", "arms"])
    expect(SURGERY_MODEL_FAMILIES).toContain("qwen4")
    expect(snap.layers.length).toBe(41) // 40 trunk + 1 MTP
    expect(snap.layers[40]?.layerKind).toBe("mtp")
    expect(snap.layers[40]?.edited).toBe(false)
    expect(snap.editedTensorCount).toBe(100)
    expect(snap.frozenTensorCount).toBe(782)
    expect(snap.hasMoeOrGateEdits).toBe(false)
    expect(snap.arms.length).toBe(3)
    expect(snap.gates.length).toBe(6)
    expect(snap.admissionPassed).toBe(true)
    expect(snap.marketplace.every((m) => typeof m.usdCents === "number")).toBe(true)
  })

  it("trips Gate 6 pillar fail-closed when inspecting Arm 2 Spellbreaker", () => {
    const snap = makeDefaultSurgeryStudioSnapshot({
      modelFamily: "qwen4",
      selectedArmId: "arm2_spellbreaker"
    })
    expect(snap.admissionPassed).toBe(false)
    const gate6 = snap.gates.find((g) => g.gateNumber === 6)
    expect(gate6?.status).toBe("fail")
    expect(snap.pipeline.stages.find((s) => s.id === "qualify")?.status).toBe("failed")
  })

  it("parses real PEFT safetensors LoRA headers and computes per-layer Frobenius norms", () => {
    const bytes = buildTestSafetensors([
      {
        name: "base_model.model.model.layers.3.self_attn.q_proj.lora_A.weight",
        shape: [2, 4],
        values: [0.5, 0, 0, 0, 0, 0.5, 0, 0]
      },
      {
        name: "base_model.model.model.layers.3.self_attn.q_proj.lora_B.weight",
        shape: [4, 2],
        values: [1, 0, 0, 1, 0, 0, 0, 0]
      },
      {
        name: "base_model.model.model.layers.12.linear_attn.in_proj_qkv.lora_A.weight",
        shape: [2, 4],
        values: [0.25, 0, 0, 0, 0, 0.25, 0, 0]
      },
      {
        name: "base_model.model.model.layers.12.linear_attn.in_proj_qkv.lora_B.weight",
        shape: [4, 2],
        values: [0.5, 0, 0, 0.5, 0, 0, 0, 0]
      }
    ])

    const parsed = parseSafetensorsLoRaHeaderAndDeltas(bytes, "qwen4")
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.pairCount).toBe(2)
    expect(parsed.rank).toBe(2)
    expect(parsed.hasMoeOrGateEdits).toBe(false)
    expect(parsed.normsComputedFromWeights).toBe(true)
    expect(parsed.layers[3]?.edited).toBe(true)
    expect(parsed.layers[3]?.modules[0]?.moduleName).toBe("q_proj")
    expect(parsed.layers[12]?.edited).toBe(true)
    expect(parsed.layers[12]?.modules[0]?.moduleName).toBe("in_proj_qkv")
    expect(parsed.layers[40]?.edited).toBe(false)
  })

  it("flags forbidden MoE/gate edits in safetensors audit", () => {
    const bytes = buildTestSafetensors([
      {
        name: "model.layers.4.mlp.experts.0.gate_proj.lora_A.weight",
        shape: [2, 2],
        values: [1, 0, 0, 1]
      }
    ])
    const parsed = parseSafetensorsLoRaHeaderAndDeltas(bytes, "qwen4")
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.hasMoeOrGateEdits).toBe(true)
    expect(parsed.offendingKeys.length).toBe(1)
  })

  it("builds valid SurgeryJobSpec from USD-denominated UI draft and handles null scorecard", () => {
    const emptyGates = buildSurgeryGatePillarsFromScorecard(null)
    expect(emptyGates.length).toBe(6)
    expect(emptyGates.every((g) => g.status === "idle")).toBe(true)

    const { jobId, spec } = buildSurgeryJobSpecFromDraft({
      modelFamily: "qwen4",
      objectiveProfile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
      baseModelSha256: "a".repeat(64),
      varKeep: 0.85,
      maxRank: 32,
      maxKlNats: 0.05,
      usdCapCents: 1500
    })
    expect(jobId.startsWith("surg_qwen4_")).toBe(true)
    expect(spec.target_allowlist).toBe("attention-no-gate")
    expect(spec.var_keep).toBe(0.85)
    expect(spec.max_kl_nats).toBe(0.05)
  })
})
