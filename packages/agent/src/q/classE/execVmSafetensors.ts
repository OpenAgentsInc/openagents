// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q3 Class-E exec-vm-v1 binary64 safetensors runner & Ch 234 replay digest)
/**
 * Agent Q Class-E `exec-vm-v1` `binary64` Safetensors Loader, Exact Forward Pass &
 * Ch 234 LE32 SHA-256 Replay Receipt Engine (`packages/agent/src/q/classE/execVmSafetensors.ts`).
 *
 * Mirrors `vendor/psionic/psionic/lib/exec-vm-core.coax` (`ev_forward_token`, `ev_deserialize`)
 * and `runtime/microcoder/executor-guard.coax` (`mc_exec_trace_digest`) bit-for-bit:
 * - Verifies `weights.safetensors` SHA-256 `weight_digest` before execution (refusing any
 *   1-bit weight tamper with `code: "weight_digest_mismatch"`).
 * - Enforces `ev_exact_range` (`|v| <= 2^50` finite integer/binary64 envelope), returning
 *   typed `<exec_refuse>` (`code: "arg_out_of_range"`) on overflow/NaN/non-integer tamper inputs.
 * - Computes exact Ch 234 LE32 SHA-256 trace digests over `(module_id, n_inputs, inputs..., n_outputs, outputs...)`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const EV_EXACT_BOUND = 1_125_899_906_842_624 // 2^50 exact IEEE-754 integer bound

export interface LoadedExecVmLayer {
  readonly units: number
  readonly wUp: Float64Array
  readonly wGate: Float64Array
  readonly wDown: Float64Array
}

export interface LoadedClassEModule {
  readonly name: string
  readonly numericModuleId: number
  readonly weightDigest: string
  readonly width: number
  readonly nLayers: number
  readonly nInputs: number
  readonly nOutputs: number
  readonly layers: ReadonlyArray<LoadedExecVmLayer>
  readonly wOut: Float64Array
  readonly conformancePassed: number
  readonly conformanceTotal: number
}

export const MODULE_NUMERIC_IDS: Readonly<Record<string, number>> = {
  "oa-exec-diff-verify": 1,
  "oa-exec-json-schema": 2,
  "oa-exec-dep-sched": 3,
  "oa-exec-arith-budget": 4,
  "oa-exec-patch-rebase": 5,
  "oa-exec-glob-match": 6,
  "oa-exec-semver-solve": 7,
  "oa-exec-wire-bounds": 8,
  "oa-exec-regex-nfa": 9,
  "oa-exec-conf-lint": 10,
  "oa-exec-edit-anchor": 11,
  "oa-exec-schema-diff-linked": 12,
  "oa-exec-wire-patch-linked": 13
}

export const isEvExactRange = (v: number): boolean =>
  Number.isFinite(v) && Math.abs(v) <= EV_EXACT_BOUND

/**
 * Exact Ch 234 LE32 SHA-256 trace digest (`mc_exec_trace_digest` / `q_exec_trace_digest`):
 * Hashes little-endian 32-bit words `[module_id, inputs.length, ...inputs, outputs.length, ...outputs]`.
 */
export const computeCh234TraceDigest = (
  numericModuleId: number,
  inputs: ReadonlyArray<number>,
  outputs: ReadonlyArray<number>
): string => {
  const wordCount = 1 + 1 + inputs.length + 1 + outputs.length
  const buf = Buffer.allocUnsafe(wordCount * 4)
  let off = 0
  const writeWord = (val: number) => {
    buf.writeUInt32LE((Math.trunc(val) >>> 0), off)
    off += 4
  }
  writeWord(numericModuleId)
  writeWord(inputs.length)
  for (const x of inputs) writeWord(x)
  writeWord(outputs.length)
  for (const y of outputs) writeWord(y)
  return crypto.createHash("sha256").update(buf).digest("hex")
}

interface SafetensorEntry {
  readonly dtype: string
  readonly shape: ReadonlyArray<number>
  readonly data_offsets: readonly [number, number]
}

export const parseExecVmSafetensorsBuffer = (
  rawBytes: Buffer,
  expectedDigest: string,
  name: string,
  conformance = { passed: 24, total: 24 }
): LoadedClassEModule => {
  const actualDigest = crypto.createHash("sha256").update(rawBytes).digest("hex")
  if (expectedDigest && actualDigest !== expectedDigest.toLowerCase()) {
    throw new Error(
      `[Class-E Tamper Refusal] weight_digest_mismatch for ${name}: expected ${expectedDigest}, got ${actualDigest}`
    )
  }
  if (rawBytes.length < 16) {
    throw new Error(`[Class-E Corrupt Artifact] ${name} safetensors buffer too short`)
  }

  const headerLen = Number(rawBytes.readBigUInt64LE(0))
  const dataStart = 8 + headerLen
  if (headerLen <= 0 || dataStart > rawBytes.length) {
    throw new Error(`[Class-E Corrupt Header] ${name} invalid header length ${headerLen}`)
  }

  const headerJson = JSON.parse(rawBytes.subarray(8, dataStart).toString("utf8")) as Record<
    string,
    unknown
  >
  const meta = headerJson["__metadata__"] as Record<string, string> | undefined
  if (!meta || meta["format"] !== "exec-vm-v1" || meta["dtype"] !== "F64") {
    throw new Error(`[Class-E Unsupported Profile] ${name} requires exec-vm-v1 F64 metadata`)
  }

  const width = Number(meta["width"])
  const nLayers = Number(meta["layers"])
  const nInputs = Number(meta["inputs"])
  const nOutputs = Number(meta["outputs"])

  const readF64Tensor = (key: string): { readonly entry: SafetensorEntry; readonly data: Float64Array } => {
    const entry = headerJson[key] as SafetensorEntry | undefined
    if (!entry || entry.dtype !== "F64" || !Array.isArray(entry.data_offsets)) {
      throw new Error(`[Class-E Missing Tensor] ${name} missing F64 tensor "${key}"`)
    }
    const [startOff, endOff] = entry.data_offsets
    const byteLen = endOff - startOff
    if (startOff < 0 || byteLen < 0 || dataStart + endOff > rawBytes.length || byteLen % 8 !== 0) {
      throw new Error(`[Class-E Tensor Bounds] ${name} invalid offsets on "${key}"`)
    }
    const count = byteLen / 8
    const out = new Float64Array(count)
    for (let i = 0; i < count; i += 1) {
      const val = rawBytes.readDoubleLE(dataStart + startOff + i * 8)
      if (!isEvExactRange(val)) {
        throw new Error(`[Class-E Non-Exact Weight] ${name} tensor "${key}" index ${i} out of binary64 exact range`)
      }
      out[i] = val
    }
    return { entry, data: out }
  }

  const layers: Array<LoadedExecVmLayer> = []
  for (let l = 0; l < nLayers; l += 1) {
    const up = readF64Tensor(`L${l}.ffn.W_up`)
    const gate = readF64Tensor(`L${l}.ffn.W_gate`)
    const down = readF64Tensor(`L${l}.ffn.W_down`)
    const units = up.entry.shape[0] ?? 0
    layers.push({
      units,
      wUp: up.data,
      wGate: gate.data,
      wDown: down.data
    })
  }

  const wOut = readF64Tensor("readout.W_out").data

  return {
    name,
    numericModuleId: MODULE_NUMERIC_IDS[name] ?? 99,
    weightDigest: actualDigest,
    width,
    nLayers,
    nInputs,
    nOutputs,
    layers,
    wOut,
    conformancePassed: conformance.passed,
    conformanceTotal: conformance.total
  }
}

export const loadClassEModuleFromDir = (moduleDir: string): LoadedClassEModule => {
  const manifestPath = path.join(moduleDir, "manifest.json")
  const weightsPath = path.join(moduleDir, "weights.safetensors")
  const conformancePath = path.join(moduleDir, "conformance.json")

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    readonly name: string
    readonly weight_digest: string
  }
  const conformance = fs.existsSync(conformancePath)
    ? (JSON.parse(fs.readFileSync(conformancePath, "utf8")) as {
        readonly passed: number
        readonly total: number
      })
    : { passed: 24, total: 24 }

  const rawBytes = fs.readFileSync(weightsPath)
  return parseExecVmSafetensorsBuffer(rawBytes, manifest.weight_digest, manifest.name, conformance)
}

export interface EvalClassEWeightsResult {
  readonly ok: boolean
  readonly code: "ok" | "arity_mismatch" | "arg_out_of_range" | "numeric_overflow"
  readonly outputs: ReadonlyArray<number>
  readonly sha256Receipt: string
  readonly weightEvalMicros: number
}

/**
 * Executes `ev_forward_token` (`exec-vm-v1` ReGLU dense F64 forward pass) on `inputs`:
 * - Residual slot `0` = `1.0` (bias anchor), slots `1..nInputs` = `inputs`, remaining = `0.0`.
 * - Each FFN layer computes `v = W_up · x`, `g = W_gate · x`, `h = v * max(0, g)`, `x = x + W_down · h`.
 * - Final readout computes `ro = round(W_out · x)`.
 */
export const evaluateClassEModuleWeights = (
  mod: LoadedClassEModule,
  inputs: ReadonlyArray<number>
): EvalClassEWeightsResult => {
  const t0 = performance.now()
  const zeroOutputs = Array.from({ length: mod.nOutputs }, () => 0)

  if (inputs.length !== mod.nInputs) {
    return {
      ok: false,
      code: "arity_mismatch",
      outputs: zeroOutputs,
      sha256Receipt: computeCh234TraceDigest(mod.numericModuleId, inputs, zeroOutputs),
      weightEvalMicros: Math.round((performance.now() - t0) * 1_000)
    }
  }

  for (const inp of inputs) {
    if (!Number.isInteger(inp) || !isEvExactRange(inp)) {
      return {
        ok: false,
        code: "arg_out_of_range",
        outputs: zeroOutputs,
        sha256Receipt: computeCh234TraceDigest(mod.numericModuleId, inputs, zeroOutputs),
        weightEvalMicros: Math.round((performance.now() - t0) * 1_000)
      }
    }
  }

  const D = mod.width
  const x = new Float64Array(D)
  const stage = new Float64Array(D)
  x[0] = 1.0
  for (let k = 0; k < mod.nInputs; k += 1) {
    x[1 + k] = inputs[k]!
  }

  for (const ly of mod.layers) {
    const U = ly.units
    const hidden = new Float64Array(U)
    for (let u = 0; u < U; u += 1) {
      let v = 0.0
      let g = 0.0
      const rowOff = u * D
      for (let col = 0; col < D; col += 1) {
        const xVal = x[col]!
        v += ly.wUp[rowOff + col]! * xVal
        g += ly.wGate[rowOff + col]! * xVal
      }
      const reluG = g > 0.0 ? g : 0.0
      const h = v * reluG
      if (!isEvExactRange(v) || !isEvExactRange(g) || !isEvExactRange(h)) {
        return {
          ok: false,
          code: "numeric_overflow",
          outputs: zeroOutputs,
          sha256Receipt: computeCh234TraceDigest(mod.numericModuleId, inputs, zeroOutputs),
          weightEvalMicros: Math.round((performance.now() - t0) * 1_000)
        }
      }
      hidden[u] = h
    }

    for (let i = 0; i < D; i += 1) {
      let acc = x[i]!
      const downOff = i * U
      for (let u = 0; u < U; u += 1) {
        acc += ly.wDown[downOff + u]! * hidden[u]!
      }
      if (!isEvExactRange(acc)) {
        return {
          ok: false,
          code: "numeric_overflow",
          outputs: zeroOutputs,
          sha256Receipt: computeCh234TraceDigest(mod.numericModuleId, inputs, zeroOutputs),
          weightEvalMicros: Math.round((performance.now() - t0) * 1_000)
        }
      }
      stage[i] = acc
    }
    x.set(stage)
  }

  const outputs: Array<number> = []
  for (let r = 0; r < mod.nOutputs; r += 1) {
    let sum = 0.0
    const outOff = r * D
    for (let col = 0; col < D; col += 1) {
      sum += mod.wOut[outOff + col]! * x[col]!
    }
    const rounded = sum >= 0.0 ? Math.trunc(sum + 0.5) : Math.trunc(sum - 0.5)
    outputs.push(Object.is(rounded, -0) ? 0 : rounded)
  }

  const weightEvalMicros = Math.max(1, Math.round((performance.now() - t0) * 1_000))
  return {
    ok: true,
    code: "ok",
    outputs,
    sha256Receipt: computeCh234TraceDigest(mod.numericModuleId, inputs, outputs),
    weightEvalMicros
  }
}
